// FtBoxPostEffectsPass.js — Depth-Only 单 Pass 局部体积多合一后效控制器（无活跃盒 0ms 跳过 / 0 StorageBuffer / 稳态 0 BindGroup · <=260L）。
// 职责：管理场景内局部后效盒（水下/毒雾/传送门/眨眼暗角），经 ComputeShaderTools 统一派发（0 裸 dispatchWorkgroups）并支持 WebGL2 Uniform 导出与 4 轮 +0/+0。

import { createComputeKernelRegistry, dispatchComputeOrFallback } from '../common/ComputeShaderTools.js';
import {
  FT_BOX_POST_EFFECT_PRESETS,
  GLSL300_FT_BOX_POST_EFFECTS_FRAG,
  GLSL300_FT_BOX_POST_EFFECTS_VERT,
  WGSL_FT_BOX_POST_EFFECTS_COMPUTE,
  evaluateBoxPostEffectPixelCpu,
} from './FtBoxPostEffectsShaders.js';

export const FT_BOX_POST_UNIFORM_BYTES = 112; // 7 × vec4<f32>
export const FT_BOX_POST_STORAGE_BUFFER_COUNT = 0;

function clampScalar(v, lo, hi, fb = lo) {
  const n = Number(v);
  return Number.isFinite(n) ? (n < lo ? lo : (n > hi ? hi : n)) : fb;
}

/** 创建 Depth-Only 单 Pass 局部后效盒合批 Pass（无活跃盒体时严格 0 GPU 派发、0 缓冲上传）。 */
export function createFtBoxPostEffectsPass({ backend = 'webgpu', gpuDevice = null, enabled = true } = {}) {
  let activeBackend = backend === 'webgl2' ? 'webgl2' : 'webgpu';
  let device = gpuDevice || null;
  let passEnabled = Boolean(enabled);
  let disposed = false;

  const volumes = new Map();
  const registry = createComputeKernelRegistry(device, { labelPrefix: 'ft_box_post', backend: activeBackend });
  const uniformF32 = new Float32Array(28);
  const viewIds = new WeakMap();
  let nextViewId = 1, uniformBuffer = null, linearSampler = null;
  let allocatedGpuResources = 0, bindGroupCreations = 0, steadyStateBindGroupCreations = 0;
  let zeroCostSkips = 0, executedFrames = 0, lastBindGroupKey = '';
  const dispatchScratch = {
    mode: 'skipped', skipped: false, fallbackReason: null, batched: false,
    workgroupsX: 0, workgroupsY: 0, workgroupsZ: 0, durationMs: 0, fallbackResult: null,
  };

  function getViewId(view) {
    if (!view || typeof view !== 'object') return 0;
    let vid = viewIds.get(view);
    if (!vid) { vid = nextViewId; nextViewId += 1; viewIds.set(view, vid); }
    return vid;
  }

  function releaseGpuResources() {
    if (uniformBuffer && typeof uniformBuffer.destroy === 'function') uniformBuffer.destroy();
    if (uniformBuffer) allocatedGpuResources = Math.max(0, allocatedGpuResources - 1);
    uniformBuffer = null;
    if (linearSampler) allocatedGpuResources = Math.max(0, allocatedGpuResources - 1);
    linearSampler = null;
    registry.invalidateBindGroup();
    lastBindGroupKey = '';
  }

  function ensureGpuResources() {
    if (disposed || activeBackend !== 'webgpu' || !device) return false;
    if (!uniformBuffer && typeof device.createBuffer === 'function') {
      const usage = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);
      uniformBuffer = device.createBuffer({ label: 'ft_box_post_uniform_112b', size: FT_BOX_POST_UNIFORM_BYTES, usage });
      allocatedGpuResources += 1;
    }
    if (!linearSampler && typeof device.createSampler === 'function') {
      linearSampler = device.createSampler({
        label: 'ft_box_post_linear_sampler', magFilter: 'linear', minFilter: 'linear',
        addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
      });
      allocatedGpuResources += 1;
    }
    return Boolean(uniformBuffer && linearSampler);
  }

  /** 注册或覆盖一个局部后效体积盒（支持 4 套内置预设与屏幕裁剪区 screenRect）。 */
  function addVolume({
    id, preset = 'underwater', center = [0, 0, 0], halfExtents = [8, 4, 8],
    screenRect = [0, 0, 1, 1], weight = 1.0, priority = 0, enabled: volOn = true, params = null,
  } = {}) {
    if (disposed) return null;
    const key = String(id || `box_post_${volumes.size}`);
    const base = FT_BOX_POST_EFFECT_PRESETS[String(preset)] || FT_BOX_POST_EFFECT_PRESETS.underwater;
    const entry = {
      id: key,
      presetId: base.id,
      center: [Number(center?.[0]) || 0, Number(center?.[1]) || 0, Number(center?.[2]) || 0],
      halfExtents: [Math.max(0.1, Number(halfExtents?.[0]) || 8), Math.max(0.1, Number(halfExtents?.[1]) || 4), Math.max(0.1, Number(halfExtents?.[2]) || 8)],
      screenRect: [
        clampScalar(screenRect?.[0], 0, 0.99, 0), clampScalar(screenRect?.[1], 0, 0.99, 0),
        clampScalar(screenRect?.[2], 0.01, 1, 1), clampScalar(screenRect?.[3], 0.01, 1, 1),
      ],
      weight: clampScalar(weight, 0, 1, 1),
      priority: Number(priority) || 0,
      enabled: Boolean(volOn),
      params: { ...base, ...(params || {}) },
    };
    volumes.set(key, entry);
    return entry;
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = Number(dx) || 0, sy = Number(dy) || 0, sz = Number(dz) || 0;
    for (const v of volumes.values()) { v.center[0] += sx; v.center[1] += sy; v.center[2] += sz; }
  }

  /** 根据相机位置解析当前生效的最高优先级局部盒及其边缘平滑混合权重（盒外平滑降为 0）。 */
  function resolveActiveVolume(cameraPos3 = null) {
    let best = null, bestWeight = 0;
    for (const v of volumes.values()) {
      if (!v.enabled || v.weight <= 0.0005) continue;
      let w = v.weight;
      if (cameraPos3) {
        const dx = Math.abs((Number(cameraPos3[0]) || 0) - v.center[0]) / v.halfExtents[0];
        const dy = Math.abs((Number(cameraPos3[1]) || 0) - v.center[1]) / v.halfExtents[1];
        const dz = Math.abs((Number(cameraPos3[2]) || 0) - v.center[2]) / v.halfExtents[2];
        const dMax = Math.max(dx, dy, dz);
        if (dMax >= 1.15) continue;
        if (dMax > 0.85) w *= Math.max(0, 1.0 - (dMax - 0.85) / 0.30);
      }
      if (w > 0.0005 && (!best || v.priority > best.priority || (v.priority === best.priority && w > bestWeight))) {
        best = v; bestWeight = w;
      }
    }
    return best ? { volume: best, effectiveWeight: bestWeight } : null;
  }

  function packUniforms(active, width, height, timeSec = 0) {
    const p = active.volume.params, r = active.volume.screenRect;
    uniformF32[0] = width; uniformF32[1] = height; uniformF32[2] = active.effectiveWeight; uniformF32[3] = Number(timeSec) || 0;
    uniformF32[4] = r[0]; uniformF32[5] = r[1]; uniformF32[6] = r[2]; uniformF32[7] = r[3];
    uniformF32[8] = Number(p.blurSize) || 0; uniformF32[9] = Number(p.radialBlurStrength) || 0;
    uniformF32[10] = Number(p.chromaticScale) || 0; uniformF32[11] = Number(p.distortionAmp) || 0;
    uniformF32[12] = Number(p.vignetteIntensity) || 0; uniformF32[13] = Number(p.vignetteRange?.[0] ?? 0.25);
    uniformF32[14] = Number(p.vignetteRange?.[1] ?? 0.92); uniformF32[15] = Number(p.ovalScale?.[1] ?? 1.0);
    uniformF32[16] = Number(p.vignetteColor?.[0] ?? 0); uniformF32[17] = Number(p.vignetteColor?.[1] ?? 0);
    uniformF32[18] = Number(p.vignetteColor?.[2] ?? 0); uniformF32[19] = Number(p.ovalScale?.[0] ?? 1.0);
    uniformF32[20] = Number(p.tintColor?.[0] ?? 0); uniformF32[21] = Number(p.tintColor?.[1] ?? 0);
    uniformF32[22] = Number(p.tintColor?.[2] ?? 0); uniformF32[23] = Number(p.localFogDensity) || 0;
    uniformF32[24] = Number(p.desaturation) || 0; uniformF32[25] = Number(p.scanlineIntensity) || 0;
    uniformF32[26] = 0.02; uniformF32[27] = 0.98;
    return uniformF32;
  }

  function getWebGl2Uniforms(width = 1280, height = 720, cameraPos3 = null, timeSec = 0) {
    const active = resolveActiveVolume(cameraPos3);
    if (!active) return null;
    const u = packUniforms(active, width, height, timeSec);
    return {
      uDimsWeightTime: [u[0], u[1], u[2], u[3]], uScreenRect: [u[4], u[5], u[6], u[7]],
      uBlurCaDistort: [u[8], u[9], u[10], u[11]], uVignetteParams: [u[12], u[13], u[14], u[15]],
      uVignetteColor: [u[16], u[17], u[18], u[19]], uFogDesatScan: [u[20], u[21], u[22], u[23]],
      uExtraDepth: [u[24], u[25], u[26], u[27]],
    };
  }

  /** 执行单帧局部后效盒 Pass：无活跃盒体或停用时严格 0 GPU 派发、0ms 跳过。 */
  function execute({
    commandEncoder = null, computePass = null, hdrSrcView = null, depthView = null, hdrOutView = null,
    cameraPos3 = null, width = 1280, height = 720, timeSec = 0,
  } = {}) {
    const safeW = Math.max(1, Math.trunc(Number(width) || 1280));
    const safeH = Math.max(1, Math.trunc(Number(height) || 720));
    const active = (disposed || !passEnabled) ? null : resolveActiveVolume(cameraPos3);
    if (!active) {
      zeroCostSkips += 1;
      return { executed: false, skippedZeroCost: true, mode: 'skipped_no_active_box', gpuMs: 0, bindGroupCreatedThisFrame: false };
    }

    const packed = packUniforms(active, safeW, safeH, timeSec);
    const canBind = Boolean(ensureGpuResources() && hdrSrcView && depthView && hdrOutView);
    if (canBind && device?.queue && typeof device.queue.writeBuffer === 'function') {
      device.queue.writeBuffer(uniformBuffer, 0, packed);
    }

    const bgKey = canBind ? `boxpost_bg_${getViewId(hdrSrcView)}_${getViewId(depthView)}_${getViewId(hdrOutView)}` : '';
    const prevCached = registry.getStats().cachedBindGroupCount;

    const res = dispatchComputeOrFallback(registry, {
      kernelId: 'ft_box_post_effects_single_pass',
      wgsl: WGSL_FT_BOX_POST_EFFECTS_COMPUTE,
      entryPoint: 'csBoxPostEffects',
      workgroupSize: [8, 8, 1],
      dispatchCount: [safeW, safeH, 1],
      commandEncoder, computePass,
      forceCpuFallback: activeBackend !== 'webgpu' || !canBind,
      bindGroupKey: bgKey || undefined,
      bindGroupEntries: canBind ? [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: depthView },
        { binding: 3, resource: linearSampler },
        { binding: 4, resource: hdrOutView },
      ] : undefined,
      cpuFallback: () => ({
        volumeId: active.volume.id,
        webgl2Uniforms: getWebGl2Uniforms(safeW, safeH, cameraPos3, timeSec),
        centerEval: evaluateBoxPostEffectPixelCpu({ uv: [0.5, 0.5], screenRect: active.volume.screenRect, preset: active.volume.params, masterWeight: active.effectiveWeight }),
      }),
    }, dispatchScratch);

    const createdNow = registry.getStats().cachedBindGroupCount > prevCached;
    if (createdNow) {
      bindGroupCreations += 1;
      if (executedFrames > 0 && bgKey === lastBindGroupKey) steadyStateBindGroupCreations += 1;
    }
    if (bgKey) lastBindGroupKey = bgKey;
    executedFrames += 1;

    return {
      executed: !res.skipped, skippedZeroCost: false, mode: res.mode, activeVolumeId: active.volume.id,
      effectiveWeight: active.effectiveWeight, workgroupsX: res.workgroupsX, workgroupsY: res.workgroupsY,
      bindGroupCreatedThisFrame: createdNow, fallbackResult: res.fallbackResult,
    };
  }

  function getDiagnostics() {
    const rs = registry.getStats();
    return {
      backend: activeBackend, enabled: passEnabled, volumeCount: volumes.size,
      storageBufferCount: FT_BOX_POST_STORAGE_BUFFER_COUNT, uniformBufferBytes: FT_BOX_POST_UNIFORM_BYTES,
      allocatedGpuResources, bindGroupCreations, steadyStateBindGroupCreations,
      zeroCostSkips, executedFrames, dispatchCount: rs.dispatchCount, fallbackCount: rs.fallbackCount, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    volumes.clear();
    releaseGpuResources();
    registry.dispose();
    device = null;
  }

  return {
    addVolume,
    removeVolume: (id) => volumes.delete(String(id)),
    setVolumeEnabled: (id, flag) => { const v = volumes.get(String(id)); if (!v) return false; v.enabled = Boolean(flag); return true; },
    clearVolumes: () => volumes.clear(),
    applyOriginShift, resolveActiveVolume, getWebGl2Uniforms, execute, getDiagnostics, dispose,
    setEnabled: (flag) => { passEnabled = Boolean(flag); return getDiagnostics(); },
    setBackend: (nextBackend, nextDevice = undefined) => {
      activeBackend = nextBackend === 'webgl2' ? 'webgl2' : 'webgpu';
      if (nextDevice !== undefined && nextDevice !== device) { releaseGpuResources(); device = nextDevice || null; }
      registry.setBackend(activeBackend, device);
      return getDiagnostics();
    },
    presets: FT_BOX_POST_EFFECT_PRESETS,
    shaders: { wgslCompute: WGSL_FT_BOX_POST_EFFECTS_COMPUTE, glsl300Vert: GLSL300_FT_BOX_POST_EFFECTS_VERT, glsl300Frag: GLSL300_FT_BOX_POST_EFFECTS_FRAG },
  };
}
