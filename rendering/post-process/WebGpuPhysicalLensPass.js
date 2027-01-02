// WebGpuPhysicalLensPass.js — 双端（WebGPU Compute + WebGL2 Uniform 契约）电影物理透镜后效 Pass 编排器（<=280L）。
// 职责：0 StorageBuffer、统一经 ComputeShaderTools 派发（0 裸 dispatchWorkgroups）、按纹理视图弱 ID 缓存 BindGroup（稳态 0 BindGroup/帧）、4 轮 +0/+0。

import { createComputeKernelRegistry, dispatchComputeOrFallback } from '../common/ComputeShaderTools.js';
import { FT_PHYSICAL_LENS_PRESETS, createFtPhysicalLensCamera, packPhysicalLensUniforms } from '../../foundation/render-pipeline/index.js';
import {
  GLSL300_PHYSICAL_LENS_FRAG,
  GLSL300_PHYSICAL_LENS_VERT,
  WGSL_PHYSICAL_LENS_OPTICAL_COMPUTE,
  evaluatePhysicalLensPixelCpu,
} from './PhysicalLensWgslAndGlsl.js';

export const PHYSICAL_LENS_UNIFORM_BYTES = 80;
export const PHYSICAL_LENS_STORAGE_BUFFER_COUNT = 0;

/** 创建双端电影级物理透镜后效 Pass（支持挂载 FTPhysicalLensCamera 实时同步，无相机时独立持有内置实例）。 */
export function createWebGpuPhysicalLensPass({
  backend = 'webgpu',
  gpuDevice = null,
  enabled = true,
  lensCamera = null,
  preset = '24mm_wide_panini',
  reversedZ = false,
} = {}) {
  let activeBackend = backend === 'webgl2' ? 'webgl2' : 'webgpu';
  let device = gpuDevice || null;
  let passEnabled = Boolean(enabled);
  let useReversedZ = Boolean(reversedZ);
  let disposed = false;

  let ownsCamera = !lensCamera;
  let camera = lensCamera || createFtPhysicalLensCamera({ id: 'physical_lens_pass_cam', preset });
  let unsubCamera = null;
  let cachedSnapshot = camera.getSnapshot();

  const registry = createComputeKernelRegistry(device, { labelPrefix: 'ft_physical_lens', backend: activeBackend });
  const uniformF32 = new Float32Array(20);
  const viewIds = new WeakMap();
  let nextViewId = 1, uniformBuffer = null, linearSampler = null;
  let allocatedGpuResources = 0, bindGroupCreations = 0, steadyStateBindGroupCreations = 0, executeFrames = 0;
  let lastBindGroupKey = '';
  const dispatchScratch = {
    mode: 'skipped', skipped: false, fallbackReason: null, batched: false,
    workgroupsX: 0, workgroupsY: 0, workgroupsZ: 0, durationMs: 0, fallbackResult: null,
  };

  function bindCameraSubscription() {
    if (unsubCamera) { unsubCamera(); unsubCamera = null; }
    if (camera && typeof camera.onChange === 'function') {
      unsubCamera = camera.onChange(({ snapshot }) => { if (snapshot) cachedSnapshot = snapshot; });
    }
    cachedSnapshot = camera.getSnapshot();
  }
  bindCameraSubscription();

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
      uniformBuffer = device.createBuffer({ label: 'ft_physical_lens_uniform_80b', size: PHYSICAL_LENS_UNIFORM_BYTES, usage });
      allocatedGpuResources += 1;
    }
    if (!linearSampler && typeof device.createSampler === 'function') {
      linearSampler = device.createSampler({
        label: 'ft_physical_lens_linear_sampler', magFilter: 'linear', minFilter: 'linear',
        addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
      });
      allocatedGpuResources += 1;
    }
    return Boolean(uniformBuffer && linearSampler);
  }

  function attachLensCamera(nextCamera) {
    if (disposed || !nextCamera || nextCamera === camera) return cachedSnapshot;
    if (ownsCamera && typeof camera.dispose === 'function') camera.dispose();
    camera = nextCamera;
    ownsCamera = false;
    bindCameraSubscription();
    return cachedSnapshot;
  }

  function setBackend(nextBackend, nextDevice = undefined) {
    if (disposed) return getDiagnostics();
    activeBackend = nextBackend === 'webgl2' ? 'webgl2' : 'webgpu';
    if (nextDevice !== undefined && nextDevice !== device) { releaseGpuResources(); device = nextDevice || null; }
    registry.setBackend(activeBackend, device);
    return getDiagnostics();
  }

  function packUniforms(width = 1280, height = 720) {
    cachedSnapshot = camera.getSnapshot();
    const packed = packPhysicalLensUniforms(cachedSnapshot, width, height, uniformF32);
    packed[15] = useReversedZ ? -Math.abs(packed[15]) : Math.abs(packed[15]);
    return packed;
  }

  /** 返回 WebGL2 GLSL 300 es 1:1 对应的 Uniform 值包（零 Three.js 硬依赖）。 */
  function getWebGl2Uniforms(width = 1280, height = 720) {
    const u = packUniforms(width, height);
    return {
      uLensDimsAndMode: [u[0], u[1], u[2], u[3]],
      uLensOptics: [u[4], u[5], u[6], u[7]],
      uLensBokeh: [u[8], u[9], u[10], u[11]],
      uLensAberration: [u[12], u[13], u[14], u[15]],
      uLensLocal: [u[16], u[17], u[18], u[19]],
    };
  }

  /** 执行单帧物理透镜光学后效（WebGPU Compute 稳态 0 BindGroup 缓存；WebGL2 / 无设备诚实降级）。 */
  function execute({
    commandEncoder = null, computePass = null, hdrSrcView = null, depthView = null, hdrOutView = null, width = 1280, height = 720,
  } = {}) {
    const safeW = Math.max(1, Math.trunc(Number(width) || 1280));
    const safeH = Math.max(1, Math.trunc(Number(height) || 720));
    if (disposed || !passEnabled) {
      return { executed: false, mode: 'disabled', width: safeW, height: safeH, bindGroupCreatedThisFrame: false };
    }

    const packed = packUniforms(safeW, safeH);
    const canBind = Boolean(ensureGpuResources() && hdrSrcView && depthView && hdrOutView);
    if (canBind && device?.queue && typeof device.queue.writeBuffer === 'function') {
      device.queue.writeBuffer(uniformBuffer, 0, packed);
    }

    const bgKey = canBind ? `lens_bg_${getViewId(hdrSrcView)}_${getViewId(depthView)}_${getViewId(hdrOutView)}` : '';
    const prevCachedCount = registry.getStats().cachedBindGroupCount;

    const dispatchRes = dispatchComputeOrFallback(registry, {
      kernelId: 'ft_physical_lens_optical_post',
      wgsl: WGSL_PHYSICAL_LENS_OPTICAL_COMPUTE,
      entryPoint: 'csPhysicalLensPost',
      workgroupSize: [8, 8, 1],
      dispatchCount: [safeW, safeH, 1],
      commandEncoder,
      computePass,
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
        webgl2Uniforms: getWebGl2Uniforms(safeW, safeH),
        centerSample: evaluatePhysicalLensPixelCpu({
          uv: [0.5, 0.5], aspect: safeW / safeH, distortionK1: packed[13], paniniCompression: packed[11],
          chromaticAberration: packed[12], catsEyeVignette: packed[10],
          localLensMode: Math.round(packed[3]), localLensRadius: packed[16], eyeboxParallax: [packed[17], packed[18]],
        }),
      }),
    }, dispatchScratch);

    const createdNow = registry.getStats().cachedBindGroupCount > prevCachedCount;
    if (createdNow) {
      bindGroupCreations += 1;
      if (executeFrames > 0 && bgKey === lastBindGroupKey) steadyStateBindGroupCreations += 1;
    }
    if (bgKey) lastBindGroupKey = bgKey;
    executeFrames += 1;

    return {
      executed: !dispatchRes.skipped, mode: dispatchRes.mode, fallbackReason: dispatchRes.fallbackReason,
      width: safeW, height: safeH, workgroupsX: dispatchRes.workgroupsX, workgroupsY: dispatchRes.workgroupsY,
      bindGroupCreatedThisFrame: createdNow, fallbackResult: dispatchRes.fallbackResult,
    };
  }

  function getDiagnostics() {
    const regStats = registry.getStats();
    return {
      backend: activeBackend, enabled: passEnabled, reversedZ: useReversedZ, presetId: cachedSnapshot.presetId,
      storageBufferCount: PHYSICAL_LENS_STORAGE_BUFFER_COUNT, uniformBufferBytes: PHYSICAL_LENS_UNIFORM_BYTES,
      allocatedGpuResources, bindGroupCreations, steadyStateBindGroupCreations,
      cachedBindGroupCount: regStats.cachedBindGroupCount, dispatchCount: regStats.dispatchCount,
      fallbackCount: regStats.fallbackCount, executeFrames, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (unsubCamera) { unsubCamera(); unsubCamera = null; }
    if (ownsCamera && typeof camera.dispose === 'function') camera.dispose();
    releaseGpuResources();
    registry.dispose();
    device = null;
  }

  return {
    get lensCamera() { return camera; },
    attachLensCamera,
    setEnabled: (flag) => { passEnabled = Boolean(flag); return getDiagnostics(); },
    setReversedZ: (flag) => { useReversedZ = Boolean(flag); return getDiagnostics(); },
    setPreset: (presetId) => (disposed ? cachedSnapshot : (cachedSnapshot = camera.setPreset(presetId))),
    setParams: (patch) => (disposed ? cachedSnapshot : (cachedSnapshot = camera.updateParams(patch))),
    setBackend, packUniforms, getWebGl2Uniforms, execute, getDiagnostics, dispose,
    presets: FT_PHYSICAL_LENS_PRESETS,
    shaders: { wgslCompute: WGSL_PHYSICAL_LENS_OPTICAL_COMPUTE, glsl300Vert: GLSL300_PHYSICAL_LENS_VERT, glsl300Frag: GLSL300_PHYSICAL_LENS_FRAG },
  };
}
