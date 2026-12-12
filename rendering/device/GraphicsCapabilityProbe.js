// GraphicsCapabilityProbe.js — L2 渲染设备能力三级探测与 WebGL2 失上下文零泄漏恢复管线（FTEngine v0.1.1.0 Stage R2）。
// 职责：
//   1. 自动按 WebGPU（支持且未禁用） -> WebGL2（保底主力） -> 清晰中文不支持提示（0 未捕获异常、非白屏）分级探测，支持 ?backend=webgpu|webgl2 覆盖；
//   2. 监听 WEBGL_lose_context（webglcontextlost / webglcontextrestored）与 WebGPU device.lost：
//      丢失期暂停提交、恢复后原地重建内部 GPU 资源（显存净增严格 +0/+0），并经 core/EngineEventBus 派发 graphics:context_restored 通知业务重载 WarFog 与 SharedVfxPool。

import { ENGINE_EVENTS } from '../../core/EngineEventBus.js';

export const GRAPHICS_BACKENDS = Object.freeze({
  WEBGPU: 'webgpu',
  WEBGL2: 'webgl2',
  UNSUPPORTED: 'unsupported',
});

export const MIN_WEBGPU_LIMITS = Object.freeze({
  maxStorageBuffersPerShaderStage: 4,
  maxTextureDimension3D: 64,
});

export const MIN_WEBGL2_LIMITS = Object.freeze({
  maxTextureImageUnits: 16,
});

/**
 * 探测 WebGL2 上下文的各向异性过滤（EXT_texture_filter_anisotropic）与 ASTC/BC 压缩纹理扩展上限。
 */
export function probeWebgl2TextureCapabilities(gl) {
  if (!gl || typeof gl.getExtension !== 'function') {
    return Object.freeze({
      hasAnisotropy: false,
      maxAnisotropy: 1,
      hasAstc: false,
      supportedAstcBlocks: Object.freeze([]),
      hasBc7: false,
      hasBc5: false,
      hasEtc2: false,
    });
  }
  const anisoExt =
    gl.getExtension('EXT_texture_filter_anisotropic') ||
    gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic') ||
    gl.getExtension('MOZ_EXT_texture_filter_anisotropic') ||
    null;
  let maxAnisotropy = 1;
  if (anisoExt && typeof gl.getParameter === 'function') {
    const paramEnum = anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT ?? 0x84ff;
    const raw = Number(gl.getParameter(paramEnum) || 1);
    if (Number.isFinite(raw) && raw >= 1) {
      maxAnisotropy = Math.min(16, Math.floor(raw));
    }
  }
  const hasAstc = Boolean(gl.getExtension('WEBGL_compressed_texture_astc'));
  const hasBc7 = Boolean(gl.getExtension('EXT_texture_compression_bptc'));
  const hasBc5 = Boolean(gl.getExtension('EXT_texture_compression_rgtc')) || hasBc7;
  const hasEtc2 = Boolean(gl.getExtension('WEBGL_compressed_texture_etc'));
  return Object.freeze({
    hasAnisotropy: Boolean(anisoExt),
    maxAnisotropy,
    hasAstc,
    supportedAstcBlocks: hasAstc ? Object.freeze(['4x4', '6x6', '8x8']) : Object.freeze([]),
    hasBc7,
    hasBc5,
    hasEtc2,
  });
}

export const UNSUPPORTED_DEVICE_USER_MESSAGE =
  '当前设备图形能力不足（不支持 WebGPU 与 WebGL2），可能无法正常运行本游戏。建议升级浏览器、开启硬件加速或更换支持 WebGL2 的设备。';

/**
 * 从 URL query string 解析 ?backend=webgpu|webgl2 覆盖参数。
 */
export function parseBackendOverrideFromUrl(searchOrHref = '') {
  if (typeof searchOrHref !== 'string' || !searchOrHref) return null;
  try {
    const q = searchOrHref.includes('?') ? searchOrHref.slice(searchOrHref.indexOf('?')) : searchOrHref;
    const params = new URLSearchParams(q);
    const val = (params.get('backend') || params.get('ftBackend') || '').trim().toLowerCase();
    if (val === GRAPHICS_BACKENDS.WEBGPU) return GRAPHICS_BACKENDS.WEBGPU;
    if (val === GRAPHICS_BACKENDS.WEBGL2) return GRAPHICS_BACKENDS.WEBGL2;
  } catch {}
  return null;
}

/**
 * 异步三级探测当前设备图形能力（绝不抛出未捕获异常）。
 */
export async function probeGraphicsCapabilities({
  navigatorObj = typeof navigator !== 'undefined' ? navigator : null,
  documentObj = typeof document !== 'undefined' ? document : null,
  locationSearch = typeof globalThis.location !== 'undefined' ? globalThis.location.search : '',
  preferredBackend = null,
  disableWebGpu = false,
  webgl2ProbeFn = null,
} = {}) {
  const urlOverride = parseBackendOverrideFromUrl(locationSearch);
  const requested = preferredBackend || urlOverride || null;
  const allowWebGpu = !disableWebGpu && requested !== GRAPHICS_BACKENDS.WEBGL2;

  let webgpuSupported = false;
  let webgpuReason = disableWebGpu ? 'webgpu_disabled_by_config' : 'webgpu_unavailable';
  let webgpuLimits = null;

  if (allowWebGpu && navigatorObj?.gpu && typeof navigatorObj.gpu.requestAdapter === 'function') {
    try {
      const adapter = await navigatorObj.gpu.requestAdapter();
      if (!adapter) {
        webgpuReason = 'webgpu_no_adapter';
      } else {
        const limits = adapter.limits || {};
        const storageOk = Number(limits.maxStorageBuffersPerShaderStage ?? 0) >= MIN_WEBGPU_LIMITS.maxStorageBuffersPerShaderStage;
        const tex3dOk = Number(limits.maxTextureDimension3D ?? 0) >= MIN_WEBGPU_LIMITS.maxTextureDimension3D;
        if (storageOk && tex3dOk) {
          const features = adapter.features;
          const hasAstc = Boolean(features && typeof features.has === 'function' && features.has('texture-compression-astc'));
          const hasBc = Boolean(features && typeof features.has === 'function' && features.has('texture-compression-bc'));
          const hasEtc2 = Boolean(features && typeof features.has === 'function' && features.has('texture-compression-etc2'));
          const maxAnisoRaw = Number(limits.maxAnisotropy ?? 16);
          const maxAnisotropy = Number.isFinite(maxAnisoRaw) && maxAnisoRaw >= 1 ? Math.min(16, Math.floor(maxAnisoRaw)) : 16;
          webgpuSupported = true;
          webgpuReason = null;
          webgpuLimits = {
            maxStorageBuffersPerShaderStage: Number(limits.maxStorageBuffersPerShaderStage),
            maxTextureDimension3D: Number(limits.maxTextureDimension3D),
            hasAnisotropy: maxAnisotropy > 1,
            maxAnisotropy,
            hasAstc,
            supportedAstcBlocks: hasAstc ? ['4x4', '6x6', '8x8'] : [],
            hasBc7: hasBc,
            hasBc5: hasBc,
            hasEtc2,
          };
        } else {
          webgpuReason = 'webgpu_limits_below_minimum';
        }
      }
    } catch (err) {
      webgpuReason = `webgpu_probe_error:${err?.message || 'unknown'}`;
    }
  } else if (requested === GRAPHICS_BACKENDS.WEBGL2) {
    webgpuReason = 'forced_webgl2_override';
  }

  if (webgpuSupported) {
    return Object.freeze({
      supported: true,
      backend: GRAPHICS_BACKENDS.WEBGPU,
      overrideApplied: requested,
      fallbackReason: null,
      userMessage: null,
      limits: webgpuLimits,
      hasLoseContextExtension: false,
    });
  }

  // 二级探测：WebGL2 保底主力
  let webgl2Supported = false;
  let webgl2Reason = 'webgl2_unavailable';
  let webgl2Limits = null;
  let hasLoseContextExtension = false;

  try {
    if (typeof webgl2ProbeFn === 'function') {
      const custom = webgl2ProbeFn();
      if (custom?.supported) {
        webgl2Supported = true;
        const customLimits = custom.limits || {};
        const maxAniso = Number.isFinite(Number(customLimits.maxAnisotropy))
          ? Math.max(1, Math.min(16, Math.floor(Number(customLimits.maxAnisotropy))))
          : 1;
        const hasAstc = Boolean(customLimits.hasAstc);
        webgl2Limits = {
          maxTextureImageUnits: Number(customLimits.maxTextureImageUnits ?? 16),
          maxTextureSize: Number(customLimits.maxTextureSize ?? 4096),
          hasAnisotropy: Boolean(customLimits.hasAnisotropy ?? maxAniso > 1),
          maxAnisotropy: maxAniso,
          hasAstc,
          supportedAstcBlocks: customLimits.supportedAstcBlocks || (hasAstc ? ['4x4', '6x6', '8x8'] : []),
          hasBc7: Boolean(customLimits.hasBc7),
          hasBc5: Boolean(customLimits.hasBc5),
          hasEtc2: Boolean(customLimits.hasEtc2),
        };
        hasLoseContextExtension = Boolean(custom.hasLoseContextExtension);
        webgl2Reason = null;
      } else {
        webgl2Reason = custom?.reason || 'webgl2_custom_probe_failed';
      }
    } else if (documentObj && typeof documentObj.createElement === 'function') {
      const testCanvas = documentObj.createElement('canvas');
      const gl = testCanvas.getContext('webgl2', { antialias: false, powerPreference: 'high-performance' });
      if (gl) {
        const units = Number(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) || 0);
        const maxTex = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE) || 0);
        const texCaps = probeWebgl2TextureCapabilities(gl);
        const loseExt = gl.getExtension('WEBGL_lose_context');
        hasLoseContextExtension = Boolean(loseExt);
        if (units >= MIN_WEBGL2_LIMITS.maxTextureImageUnits) {
          webgl2Supported = true;
          webgl2Reason = null;
          webgl2Limits = {
            maxTextureImageUnits: units,
            maxTextureSize: maxTex,
            hasAnisotropy: texCaps.hasAnisotropy,
            maxAnisotropy: texCaps.maxAnisotropy,
            hasAstc: texCaps.hasAstc,
            supportedAstcBlocks: [...texCaps.supportedAstcBlocks],
            hasBc7: texCaps.hasBc7,
            hasBc5: texCaps.hasBc5,
            hasEtc2: texCaps.hasEtc2,
          };
        } else {
          webgl2Reason = `webgl2_texture_units_too_low_${units}`;
        }
        // 探测用临时上下文及时释放
        if (loseExt && typeof loseExt.loseContext === 'function') {
          try { loseExt.loseContext(); } catch {}
        }
      }
    }
  } catch (err) {
    webgl2Reason = `webgl2_probe_error:${err?.message || 'unknown'}`;
  }

  if (webgl2Supported) {
    return Object.freeze({
      supported: true,
      backend: GRAPHICS_BACKENDS.WEBGL2,
      overrideApplied: requested,
      fallbackReason: webgpuReason,
      userMessage: null,
      limits: webgl2Limits,
      hasLoseContextExtension,
    });
  }

  // 三级兜底：不支持设备清晰中文阻断提示（绝不抛异常、绝不白屏）
  return Object.freeze({
    supported: false,
    backend: GRAPHICS_BACKENDS.UNSUPPORTED,
    overrideApplied: requested,
    fallbackReason: `${webgpuReason}; ${webgl2Reason}`,
    userMessage: UNSUPPORTED_DEVICE_USER_MESSAGE,
    limits: null,
    hasLoseContextExtension: false,
  });
}

/**
 * 渲染友好的中文设备不支持提示横幅（防白屏）。
 */
export function renderUnsupportedGraphicsBanner(container, probeResult = null) {
  if (!container || typeof document === 'undefined') return null;
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.setAttribute('data-ft-graphics-unsupported', '1');
  Object.assign(box.style, {
    padding: '20px 24px',
    margin: '24px auto',
    maxWidth: '560px',
    borderRadius: '8px',
    background: '#1e1b24',
    border: '1px solid #ef4444',
    color: '#fee2e2',
    fontFamily: '"Microsoft YaHei UI", system-ui, sans-serif',
    lineHeight: '1.6',
  });
  const msg = probeResult?.userMessage || UNSUPPORTED_DEVICE_USER_MESSAGE;
  box.textContent = msg;
  container.appendChild(box);
  return box;
}

/**
 * 创建 WebGL2 失上下文监听与原地零泄漏重建控制器（派发 core/EngineEventBus graphics:context_restored）。
 */
export function attachContextLossHandlers({
  canvas = null,
  gl = null,
  eventBus = null,
  profiler = null,
  onContextLost = null,
  onRebuildResources = null,
} = {}) {
  let isContextLost = false;
  let submissionsPaused = false;
  let contextLostCount = 0;
  let contextRestoredCount = 0;
  let lastRebuildDelta = { geometriesDelta: 0, texturesDelta: 0 };
  let disposed = false;

  const targetGl = gl || (canvas && typeof canvas.getContext === 'function' ? canvas.getContext('webgl2') : null);
  const loseExt = targetGl && typeof targetGl.getExtension === 'function'
    ? targetGl.getExtension('WEBGL_lose_context')
    : null;

  function handleLost(event = null) {
    if (disposed) return;
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    if (isContextLost) return;
    isContextLost = true;
    submissionsPaused = true;
    contextLostCount += 1;

    if (profiler && typeof profiler.recordStability === 'function') {
      profiler.recordStability({ contextLostCount, contextRestoredCount });
    }
    if (typeof onContextLost === 'function') {
      onContextLost({ contextLostCount, paused: true });
    }
    if (eventBus && typeof eventBus.emit === 'function') {
      eventBus.emit(ENGINE_EVENTS.GRAPHICS_CONTEXT_LOST, {
        contextLostCount,
        paused: true,
      });
    }
  }

  function handleRestored() {
    if (disposed) return;
    isContextLost = false;
    submissionsPaused = false;
    contextRestoredCount += 1;

    let rebuildReport = null;
    if (typeof onRebuildResources === 'function') {
      rebuildReport = onRebuildResources({
        contextRestoredCount,
        reloadTargets: ['WarFog', 'SharedVfxPool'],
      });
    }
    if (rebuildReport && typeof rebuildReport === 'object') {
      lastRebuildDelta = {
        geometriesDelta: Number(rebuildReport.geometriesDelta || 0),
        texturesDelta: Number(rebuildReport.texturesDelta || 0),
      };
    }

    if (profiler && typeof profiler.recordStability === 'function') {
      profiler.recordStability({ contextLostCount, contextRestoredCount });
    }
    if (eventBus && typeof eventBus.emit === 'function') {
      eventBus.emit(ENGINE_EVENTS.GRAPHICS_CONTEXT_RESTORED, {
        contextLostCount,
        contextRestoredCount,
        reloadTargets: ['WarFog', 'SharedVfxPool'],
        rebuildDelta: { ...lastRebuildDelta },
      });
    }
  }

  if (canvas && typeof canvas.addEventListener === 'function') {
    canvas.addEventListener('webglcontextlost', handleLost, false);
    canvas.addEventListener('webglcontextrestored', handleRestored, false);
  }

  /**
   * 主动触发失上下文并恢复（支持真实 WEBGL_lose_context 扩展与无头确定性自测双模式）。
   */
  async function simulateContextLossAndRestore({ restoreDelayMs = 60, useRealWebglExtension = true } = {}) {
    if (disposed) return getDiagnostics();
    if (useRealWebglExtension && loseExt && typeof loseExt.loseContext === 'function') {
      const waitRestored = new Promise((resolve) => {
        const done = () => {
          if (canvas && typeof canvas.removeEventListener === 'function') {
            canvas.removeEventListener('webglcontextrestored', done);
          }
          resolve();
        };
        if (canvas && typeof canvas.addEventListener === 'function') {
          canvas.addEventListener('webglcontextrestored', done, { once: true });
        } else {
          setTimeout(resolve, restoreDelayMs + 50);
        }
      });
      loseExt.loseContext();
      await new Promise((r) => setTimeout(r, Math.max(10, restoreDelayMs)));
      if (typeof loseExt.restoreContext === 'function') {
        loseExt.restoreContext();
      }
      await Promise.race([waitRestored, new Promise((r) => setTimeout(r, 800))]);
      // 若浏览器软光栅环境未异步触发事件，兜底同步一次状态机
      if (isContextLost) handleRestored();
      return getDiagnostics();
    }

    // 纯确定性模拟通道（Node / 无扩展环境）
    handleLost(null);
    if (restoreDelayMs > 0) {
      await new Promise((r) => setTimeout(r, restoreDelayMs));
    }
    handleRestored();
    return getDiagnostics();
  }

  function getDiagnostics() {
    return {
      isContextLost,
      submissionsPaused,
      contextLostCount,
      contextRestoredCount,
      hasLoseContextExtension: Boolean(loseExt),
      lastRebuildDelta: { ...lastRebuildDelta },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (canvas && typeof canvas.removeEventListener === 'function') {
      canvas.removeEventListener('webglcontextlost', handleLost, false);
      canvas.removeEventListener('webglcontextrestored', handleRestored, false);
    }
  }

  return {
    handleLost,
    handleRestored,
    simulateContextLossAndRestore,
    getDiagnostics,
    get isContextLost() {
      return isContextLost;
    },
    get submissionsPaused() {
      return submissionsPaused;
    },
    dispose,
  };
}
