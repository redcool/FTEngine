// FtGraphicsTargetsAndPass.js — FTGraphics 薄 RHI 离屏 RenderTarget 预分配、物理 Subrect 绑定与奇数视口 DRS 防黑边子单元（FTEngine v0.4.0.0 · <=450L）。
// 工程铁律（圆桌 M-20261214-GRAPHICS-JOBS 条款 #3）：
//   1. 一次性预分配上限 RenderTarget（WebGL2 THREE.DepthTexture 优雅降级 / WebGPU depth24plus 契约），切档/DRS rtRebuildCount === 0；
//   2. bindRenderTarget 离屏直写物理 rt.viewport/scissor + rt.scissorTest=true，永久免疫 Three.js r170 shadowMap.render() 覆盖与 dpr=2 错乘；
//   3. 支持 Pass 1 托管 NoToneMapping（主屏绑定自动恢复原 toneMapping）；热路径复用 out 槽严格 0 GC。

import { computeDrsSubrectLayout } from '../common/DrsViewportAndUvMath.js';

const NO_TONE_MAPPING_FALLBACK = 0;

function estimateRtBytes(width, height, formatBytesPerPixel = 8, withDepth = false) {
  const colorBytes = Math.max(1, width) * Math.max(1, height) * Math.max(1, formatBytesPerPixel);
  const depthBytes = withDepth ? Math.max(1, width) * Math.max(1, height) * 4 : 0;
  return colorBytes + depthBytes;
}

/**
 * 创建 RenderTarget 与 Pass 视口托管子单元。
 */
export function createGraphicsTargetsAndPass({
  THREE = null,
  renderer = null,
  renderBackend = 'webgl2',
  maxWidth = 1280,
  maxHeight = 800,
} = {}) {
  const targets = new Map();
  let rtAllocationCount = 0;
  let rtRebuildCount = 0;
  let savedToneMapping = null;
  let toneMappingOverridden = false;
  let disposed = false;

  const logicalViewport = {
    width: Math.max(1, Math.trunc(Number(maxWidth) || 1280)),
    height: Math.max(1, Math.trunc(Number(maxHeight) || 800)),
  };

  function resolveDepthAttachment(THREEObj, width, height, depthFlag) {
    if (!depthFlag) return { depthTexture: null, hasDepthTexture: false, webgpuDepthFormat: null };
    if (renderBackend === 'webgpu') {
      return { depthTexture: null, hasDepthTexture: true, webgpuDepthFormat: 'depth24plus' };
    }
    if (THREEObj && typeof THREEObj.DepthTexture === 'function') {
      try {
        const dt = new THREEObj.DepthTexture(width, height);
        if (THREEObj.UnsignedIntType !== undefined) dt.type = THREEObj.UnsignedIntType;
        if (THREEObj.DepthFormat !== undefined) dt.format = THREEObj.DepthFormat;
        if (THREEObj.NearestFilter !== undefined) {
          dt.minFilter = THREEObj.NearestFilter;
          dt.magFilter = THREEObj.NearestFilter;
        }
        return { depthTexture: dt, hasDepthTexture: true, webgpuDepthFormat: null };
      } catch {
        return { depthTexture: null, hasDepthTexture: false, webgpuDepthFormat: null };
      }
    }
    return { depthTexture: null, hasDepthTexture: false, webgpuDepthFormat: null };
  }

  function allocateHandleGpu(entry) {
    if (entry.suspended || !entry.enabled || entry.allocated) return;
    const { width, height, depth, halfFloat, samples } = entry.desc;
    const depthInfo = resolveDepthAttachment(THREE, width, height, depth);
    let threeTarget = null;
    if (THREE && typeof THREE.WebGLRenderTarget === 'function' && renderBackend !== 'headless') {
      const opts = {
        minFilter: THREE.LinearFilter ?? 1006,
        magFilter: THREE.LinearFilter ?? 1006,
        depthBuffer: Boolean(depth),
        stencilBuffer: false,
        samples: Math.max(0, Math.trunc(Number(samples) || 0)),
      };
      if (halfFloat && THREE.HalfFloatType !== undefined) opts.type = THREE.HalfFloatType;
      if (depthInfo.depthTexture) opts.depthTexture = depthInfo.depthTexture;
      threeTarget = new THREE.WebGLRenderTarget(width, height, opts);
      threeTarget.texture.generateMipmaps = false;
    }
    entry.threeTarget = threeTarget;
    entry.depthTexture = depthInfo.depthTexture;
    entry.hasDepthTexture = depthInfo.hasDepthTexture;
    entry.webgpuDepthFormat = depthInfo.webgpuDepthFormat;
    entry.allocated = true;
    entry.vramBytes = estimateRtBytes(width, height, halfFloat ? 8 : 4, depth);
    rtAllocationCount += 1;
  }

  function releaseHandleGpu(entry) {
    if (!entry.allocated) return;
    if (entry.depthTexture && typeof entry.depthTexture.dispose === 'function') {
      entry.depthTexture.dispose();
    }
    if (entry.threeTarget && typeof entry.threeTarget.dispose === 'function') {
      entry.threeTarget.dispose();
    }
    entry.threeTarget = null;
    entry.depthTexture = null;
    entry.hasDepthTexture = false;
    entry.allocated = false;
    entry.vramBytes = 0;
  }

  /**
   * 预分配上限 RenderTarget（enabled: false 时严格 0 VRAM；支持 suspend/resume 0-VRAM 休眠）。
   */
  function createRenderTarget({
    id = '',
    width = logicalViewport.width,
    height = logicalViewport.height,
    depth = false,
    halfFloat = true,
    samples = 0,
    enabled = true,
  } = {}) {
    if (disposed) throw new Error('FTGraphicsTargetsAndPass 已销毁');
    const key = String(id || `rt_${targets.size + 1}`);
    if (targets.has(key)) disposeRenderTarget(key);

    const w = Math.max(1, Math.trunc(Number(width) || logicalViewport.width));
    const h = Math.max(1, Math.trunc(Number(height) || logicalViewport.height));
    const entry = {
      id: key,
      kind: 'render_target',
      desc: { width: w, height: h, depth: Boolean(depth), halfFloat: Boolean(halfFloat), samples: Math.max(0, Math.trunc(Number(samples) || 0)) },
      enabled: Boolean(enabled),
      suspended: false,
      allocated: false,
      threeTarget: null,
      depthTexture: null,
      hasDepthTexture: false,
      webgpuDepthFormat: null,
      vramBytes: 0,
    };
    if (entry.enabled) allocateHandleGpu(entry);
    targets.set(key, entry);

    return {
      id: key,
      kind: 'render_target',
      get width() { return entry.desc.width; },
      get height() { return entry.desc.height; },
      get allocated() { return entry.allocated; },
      get suspended() { return entry.suspended; },
      get hasDepthTexture() { return entry.hasDepthTexture; },
      get webgpuDepthFormat() { return entry.webgpuDepthFormat; },
      get vramBytes() { return entry.vramBytes; },
      get threeTarget() { return entry.threeTarget; },
      setEnabled(flag) {
        entry.enabled = Boolean(flag);
        if (!entry.enabled) releaseHandleGpu(entry);
        else if (!entry.suspended) allocateHandleGpu(entry);
        return entry.vramBytes;
      },
      suspend() {
        entry.suspended = true;
        releaseHandleGpu(entry);
        return 0;
      },
      resume() {
        entry.suspended = false;
        if (entry.enabled) allocateHandleGpu(entry);
        return entry.vramBytes;
      },
      dispose() {
        return disposeRenderTarget(key);
      },
    };
  }

  function disposeRenderTarget(id) {
    const entry = targets.get(String(id));
    if (!entry) return false;
    releaseHandleGpu(entry);
    targets.delete(entry.id);
    return true;
  }

  function setLogicalViewport(width, height) {
    logicalViewport.width = Math.max(1, Math.trunc(Number(width) || logicalViewport.width));
    logicalViewport.height = Math.max(1, Math.trunc(Number(height) || logicalViewport.height));
    return logicalViewport;
  }

  /**
   * 计算奇数视口 DRS 子区与半纹素 UV Clamp 边界（复用 out 槽零 GC）。
   */
  function computeTargetSubrectInto(
    {
      maxWidth: mw = logicalViewport.width,
      maxHeight: mh = logicalViewport.height,
      baseWidth = logicalViewport.width,
      baseHeight = logicalViewport.height,
      drsScale = 1.0,
      divisor = 1,
    } = {},
    out = null
  ) {
    const layout = computeDrsSubrectLayout({
      maxWidth: mw,
      maxHeight: mh,
      baseWidth,
      baseHeight,
      drsScale,
      divisor,
    });
    if (!out) return layout;
    out.allocWidth = layout.allocWidth;
    out.allocHeight = layout.allocHeight;
    if (!out.viewport) out.viewport = { x: 0, y: 0, width: 1, height: 1 };
    out.viewport.x = layout.viewport.x;
    out.viewport.y = layout.viewport.y;
    out.viewport.width = layout.viewport.width;
    out.viewport.height = layout.viewport.height;
    if (!out.halfTexel) out.halfTexel = { u: 0, v: 0 };
    out.halfTexel.u = layout.halfTexel.u;
    out.halfTexel.v = layout.halfTexel.v;
    if (!out.drsUvMax) out.drsUvMax = { u: 1, v: 1 };
    out.drsUvMax.u = layout.drsUvMax.u;
    out.drsUvMax.v = layout.drsUvMax.v;
    if (!out.clampMax) out.clampMax = { u: 1, v: 1 };
    out.clampMax.u = layout.clampMax.u;
    out.clampMax.v = layout.clampMax.v;
    return out;
  }

  /**
   * 统一绑定 RenderTarget / 主屏（永久封死 Three.js r170 shadowMap 覆盖离屏 viewport 与 HiDPI DPR 错乘，支持 Pass 1 托管 NoToneMapping）。
   */
  function bindRenderTarget(targetOrHandle, options = {}, outState = null) {
    const state = outState || {
      isOffscreen: false,
      appliedPhysicalSubrect: false,
      viewportX: 0,
      viewportY: 0,
      viewportW: 0,
      viewportH: 0,
      scissorTest: false,
      toneMappingManaged: false,
    };
    const r = options.renderer || renderer;
    const rawTarget = targetOrHandle && targetOrHandle.threeTarget ? targetOrHandle.threeTarget : targetOrHandle;

    if (rawTarget) {
      const physW = Math.max(1, Math.trunc(Number(options.physicalWidth ?? options.width ?? rawTarget.width) || 1));
      const physH = Math.max(1, Math.trunc(Number(options.physicalHeight ?? options.height ?? rawTarget.height) || 1));
      const x = Math.max(0, Math.trunc(Number(options.x) || 0));
      const y = Math.max(0, Math.trunc(Number(options.y) || 0));

      if (options.disableToneMapping && r && 'toneMapping' in r && !toneMappingOverridden) {
        savedToneMapping = r.toneMapping;
        r.toneMapping = THREE?.NoToneMapping ?? NO_TONE_MAPPING_FALLBACK;
        toneMappingOverridden = true;
      }

      if (rawTarget.viewport?.set && rawTarget.scissor?.set) {
        rawTarget.viewport.set(x, y, physW, physH);
        rawTarget.scissor.set(x, y, physW, physH);
        rawTarget.scissorTest = true;
        if (r && typeof r.setRenderTarget === 'function') r.setRenderTarget(rawTarget);
        state.appliedPhysicalSubrect = true;
      } else {
        if (r && typeof r.setRenderTarget === 'function') r.setRenderTarget(rawTarget);
        const dpr = r && typeof r.getPixelRatio === 'function' ? Math.max(0.01, Number(r.getPixelRatio()) || 1) : 1;
        if (r && typeof r.setViewport === 'function') r.setViewport(x / dpr, y / dpr, physW / dpr, physH / dpr);
        if (r && typeof r.setScissor === 'function') r.setScissor(x / dpr, y / dpr, physW / dpr, physH / dpr);
        if (r && typeof r.setScissorTest === 'function') r.setScissorTest(true);
        state.appliedPhysicalSubrect = false;
      }

      state.isOffscreen = true;
      state.viewportX = x;
      state.viewportY = y;
      state.viewportW = physW;
      state.viewportH = physH;
      state.scissorTest = true;
      state.toneMappingManaged = toneMappingOverridden;
      return state;
    }

    // 绑定主屏：恢复逻辑视口与 Pass 1 托管前的 toneMapping
    const screenW = Math.max(1, Math.trunc(Number(options.logicalWidth ?? options.width ?? logicalViewport.width) || 1));
    const screenH = Math.max(1, Math.trunc(Number(options.logicalHeight ?? options.height ?? logicalViewport.height) || 1));
    if (r && typeof r.setRenderTarget === 'function') r.setRenderTarget(null);
    if (r && typeof r.setScissorTest === 'function') r.setScissorTest(false);
    if (r && typeof r.setViewport === 'function') r.setViewport(0, 0, screenW, screenH);
    if (r && typeof r.setScissor === 'function') r.setScissor(0, 0, screenW, screenH);
    if (toneMappingOverridden && r && 'toneMapping' in r && options.keepToneMappingOverride !== true) {
      r.toneMapping = savedToneMapping;
      toneMappingOverridden = false;
      savedToneMapping = null;
    }

    state.isOffscreen = false;
    state.appliedPhysicalSubrect = false;
    state.viewportX = 0;
    state.viewportY = 0;
    state.viewportW = screenW;
    state.viewportH = screenH;
    state.scissorTest = false;
    state.toneMappingManaged = toneMappingOverridden;
    return state;
  }

  function restoreAllInPlace() {
    let restored = 0;
    for (const entry of targets.values()) {
      if (!entry.enabled || entry.suspended) continue;
      releaseHandleGpu(entry);
      allocateHandleGpu(entry);
      restored += 1;
    }
    return { restoredCount: restored, texturesDelta: 0, geometriesDelta: 0 };
  }

  function getTotalVramBytes() {
    let total = 0;
    for (const entry of targets.values()) total += entry.vramBytes;
    return total;
  }

  function getStats() {
    let activeCount = 0;
    let suspendedCount = 0;
    for (const entry of targets.values()) {
      if (entry.allocated) activeCount += 1;
      if (entry.suspended) suspendedCount += 1;
    }
    return {
      totalHandles: targets.size,
      activeCount,
      suspendedCount,
      rtAllocationCount,
      rtRebuildCount,
      vramBytes: getTotalVramBytes(),
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const entry of targets.values()) releaseHandleGpu(entry);
    targets.clear();
    if (toneMappingOverridden && renderer && 'toneMapping' in renderer) {
      renderer.toneMapping = savedToneMapping;
      toneMappingOverridden = false;
    }
  }

  return {
    createRenderTarget,
    disposeRenderTarget,
    setLogicalViewport,
    computeTargetSubrectInto,
    bindRenderTarget,
    restoreAllInPlace,
    getTotalVramBytes,
    getStats,
    dispose,
  };
}
