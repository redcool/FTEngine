// ComputeShaderTools.js — L2 渲染域宿主层 WebGPU Compute 统一门面与 WebGL2/CPU 透明降级工具（FTEngine v0.2.1.0 · 决策 #61 Phase K1）。
// 职责：
//   1. 统一工作组向上取整与防 dispatchWorkgroups(0) 拦截（热路径支持 out 原地写入，严格 0 GC）；
//   2. 按 kernelId + definesHash 缓存 GPUShaderModule / GPUComputePipeline 与 BindGroup 复用；
//   3. dispatchComputeOrFallback 消除各 Pass 分散手写的 if (activeBackend === 'webgpu') 逻辑；
//   4. createPingPongStorageBuffer 统一双缓冲读写交换与非 WebGPU 优雅回退。

import { ceilDiv, sanitizeFinite } from '../../core/NumericGuards.js';

export const DEFAULT_MAX_COMPUTE_WORKGROUPS_PER_DIM = 65535;

/**
 * 计算 Compute Shader 工作组派发维度（严格防 dispatchWorkgroups(0) 异常，支持 out 零 GC 复用）。
 * @param {number} countX - X 维有效工作项数。
 * @param {number} [countY=1] - Y 维有效工作项数。
 * @param {number} [countZ=1] - Z 维有效工作项数。
 * @param {number | [number, number?, number?]} [workgroupSize=64] - 工作组尺寸（如 64 或 [8, 8, 1]）。
 * @param {object | null} [out=null] - 可选复用输出对象（热路径严格 0 GC）。
 */
export function computeDispatchDimensions(
  countX,
  countY = 1,
  countZ = 1,
  workgroupSize = 64,
  out = null
) {
  const target = out || { skipped: false, x: 0, y: 0, z: 0, totalWorkgroups: 0 };

  const cx = Math.trunc(sanitizeFinite(countX, 0));
  const cy = Math.trunc(sanitizeFinite(countY, 1));
  const cz = Math.trunc(sanitizeFinite(countZ, 1));

  if (cx <= 0 || cy <= 0 || cz <= 0) {
    target.skipped = true;
    target.x = 0;
    target.y = 0;
    target.z = 0;
    target.totalWorkgroups = 0;
    return target;
  }

  let gx = 64;
  let gy = 1;
  let gz = 1;
  if (Array.isArray(workgroupSize)) {
    gx = Math.max(1, Math.trunc(sanitizeFinite(workgroupSize[0], 64)));
    gy = Math.max(1, Math.trunc(sanitizeFinite(workgroupSize[1], 1)));
    gz = Math.max(1, Math.trunc(sanitizeFinite(workgroupSize[2], 1)));
  } else {
    gx = Math.max(1, Math.trunc(sanitizeFinite(workgroupSize, 64)));
  }

  const wx = Math.min(DEFAULT_MAX_COMPUTE_WORKGROUPS_PER_DIM, ceilDiv(cx, gx));
  const wy = Math.min(DEFAULT_MAX_COMPUTE_WORKGROUPS_PER_DIM, ceilDiv(cy, gy));
  const wz = Math.min(DEFAULT_MAX_COMPUTE_WORKGROUPS_PER_DIM, ceilDiv(cz, gz));

  target.skipped = wx <= 0 || wy <= 0 || wz <= 0;
  target.x = target.skipped ? 0 : wx;
  target.y = target.skipped ? 0 : wy;
  target.z = target.skipped ? 0 : wz;
  target.totalWorkgroups = target.skipped ? 0 : target.x * target.y * target.z;
  return target;
}

/**
 * 创建 WebGPU Compute 管线与 BindGroup 复用缓存注册表（无 GPUDevice 时自动标记为非 WebGPU 降级态）。
 * @param {object | null} [gpuDeviceOrNull=null] - 原生 GPUDevice 或可测试 mock（支持 createShaderModule / createComputePipeline）。
 * @param {{ backend?: 'webgpu' | 'webgl2', labelPrefix?: string }} [options]
 */
export function createComputeKernelRegistry(gpuDeviceOrNull = null, options = {}) {
  const labelPrefix = String(options.labelPrefix || 'ft_compute');
  let gpuDevice = gpuDeviceOrNull || null;
  let activeBackend =
    options.backend === 'webgpu' || (options.backend !== 'webgl2' && Boolean(gpuDevice))
      ? 'webgpu'
      : 'webgl2';

  const moduleCache = new Map();
  const pipelineCache = new Map();
  const bindGroupCache = new Map();
  const scratchDims = { skipped: false, x: 0, y: 0, z: 0, totalWorkgroups: 0 };

  let compiledCount = 0;
  let cacheHits = 0;
  let cacheMisses = 0;
  let dispatchCount = 0;
  let skippedZeroDispatches = 0;
  let fallbackCount = 0;
  let totalComputeMs = 0;
  let disposed = false;

  function isWebGpuReady() {
    if (disposed || activeBackend !== 'webgpu') return false;
    return true;
  }

  function setBackend(nextBackend, nextDevice = undefined) {
    if (nextDevice !== undefined) {
      if (nextDevice !== gpuDevice) {
        moduleCache.clear();
        pipelineCache.clear();
        bindGroupCache.clear();
      }
      gpuDevice = nextDevice || null;
    }
    activeBackend = nextBackend === 'webgpu' ? 'webgpu' : 'webgl2';
    return activeBackend;
  }

  function makePipelineKey(kernelId, entryPoint, definesHash) {
    return `${String(kernelId)}::${String(entryPoint || 'main')}::${String(definesHash || '')}`;
  }

  function getOrCreatePipeline({ kernelId, wgsl, entryPoint = 'main', definesHash = '', layout = 'auto' }) {
    const key = makePipelineKey(kernelId, entryPoint, definesHash);
    const cached = pipelineCache.get(key);
    if (cached) {
      cacheHits += 1;
      return cached;
    }
    cacheMisses += 1;
    compiledCount += 1;

    let pipeline = null;
    if (gpuDevice && typeof gpuDevice.createShaderModule === 'function' && typeof gpuDevice.createComputePipeline === 'function') {
      let shaderModule = moduleCache.get(wgsl);
      if (!shaderModule) {
        shaderModule = gpuDevice.createShaderModule({
          label: `${labelPrefix}_mod_${kernelId}`,
          code: String(wgsl || ''),
        });
        moduleCache.set(wgsl, shaderModule);
      }
      pipeline = gpuDevice.createComputePipeline({
        label: `${labelPrefix}_pipe_${kernelId}`,
        layout,
        compute: {
          module: shaderModule,
          entryPoint,
        },
      });
    } else {
      // 无原生 GPUDevice 时的确定性轻量 WebGPU 管线占位（供无头契约测试与虚拟统计）
      pipeline = {
        label: `${labelPrefix}_virtual_${kernelId}`,
        entryPoint,
        virtual: true,
        getBindGroupLayout: () => ({ virtualLayout: true }),
      };
    }

    pipelineCache.set(key, pipeline);
    return pipeline;
  }

  function getOrCreateBindGroup(bindGroupKey, pipeline, entries, groupIndex = 0) {
    if (!bindGroupKey) return null;
    const cached = bindGroupCache.get(bindGroupKey);
    if (cached) return cached;
    if (gpuDevice && typeof gpuDevice.createBindGroup === 'function' && Array.isArray(entries)) {
      const layout =
        pipeline && typeof pipeline.getBindGroupLayout === 'function'
          ? pipeline.getBindGroupLayout(groupIndex)
          : undefined;
      const bg = gpuDevice.createBindGroup({
        label: `${labelPrefix}_bg_${bindGroupKey}`,
        layout,
        entries,
      });
      bindGroupCache.set(bindGroupKey, bg);
      return bg;
    }
    return null;
  }

  function invalidateBindGroup(bindGroupKey) {
    if (bindGroupKey === undefined) {
      bindGroupCache.clear();
    } else {
      bindGroupCache.delete(bindGroupKey);
    }
  }

  function recordDispatchStats({ skipped = false, fallback = false, durationMs = 0 }) {
    if (skipped) {
      skippedZeroDispatches += 1;
      return;
    }
    if (fallback) {
      fallbackCount += 1;
    } else {
      dispatchCount += 1;
    }
    totalComputeMs += Math.max(0, Number(durationMs) || 0);
  }

  function getStats() {
    return {
      backend: activeBackend,
      hasNativeGpuDevice: Boolean(gpuDevice),
      isWebGpuActive: isWebGpuReady(),
      compiledCount,
      cachedPipelineCount: pipelineCache.size,
      cachedBindGroupCount: bindGroupCache.size,
      cacheHits,
      cacheMisses,
      dispatchCount,
      skippedZeroDispatches,
      fallbackCount,
      totalComputeMs: Number(totalComputeMs.toFixed(4)),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    moduleCache.clear();
    pipelineCache.clear();
    bindGroupCache.clear();
    gpuDevice = null;
  }

  return {
    get isWebGpuActive() {
      return isWebGpuReady();
    },
    get backend() {
      return activeBackend;
    },
    scratchDims,
    setBackend,
    getOrCreatePipeline,
    getOrCreateBindGroup,
    invalidateBindGroup,
    recordDispatchStats,
    getStats,
    dispose,
  };
}

/**
 * 宿主层统一 Compute 派发与透明降级入口（调用方零 if (activeBackend === 'webgpu') 污染）。
 * @param {object | null} registry - createComputeKernelRegistry 实例。
 * @param {{ kernelId: string, wgsl?: string, entryPoint?: string, definesHash?: string, workgroupSize?: number | number[], dispatchCount: number | [number, number?, number?], commandEncoder?: object | null, bindGroupKey?: string | null, bindGroupEntries?: Array<object> | null, bindGroup?: object | null, cpuFallback?: Function | null, forceCpuFallback?: boolean }} descriptor
 * @param {object | null} [outResult=null] - 可选零 GC 复用输出槽。
 */
export function dispatchComputeOrFallback(registry, descriptor, outResult = null) {
  const result = outResult || {
    mode: 'skipped',
    skipped: false,
    workgroupsX: 0,
    workgroupsY: 0,
    workgroupsZ: 0,
    durationMs: 0,
    fallbackResult: null,
  };

  const count = descriptor?.dispatchCount;
  let cx = 0;
  let cy = 1;
  let cz = 1;
  if (Array.isArray(count)) {
    cx = count[0] ?? 0;
    cy = count[1] ?? 1;
    cz = count[2] ?? 1;
  } else {
    cx = count ?? 0;
  }

  const dims = computeDispatchDimensions(
    cx,
    cy,
    cz,
    descriptor?.workgroupSize ?? 64,
    registry ? registry.scratchDims : null
  );

  if (dims.skipped) {
    if (registry) registry.recordDispatchStats({ skipped: true });
    result.mode = 'skipped';
    result.skipped = true;
    result.workgroupsX = 0;
    result.workgroupsY = 0;
    result.workgroupsZ = 0;
    result.durationMs = 0;
    result.fallbackResult = null;
    return result;
  }

  const useWebGpu = Boolean(registry && registry.isWebGpuActive && !descriptor?.forceCpuFallback);
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  if (useWebGpu) {
    const pipeline = registry.getOrCreatePipeline({
      kernelId: descriptor.kernelId,
      wgsl: descriptor.wgsl,
      entryPoint: descriptor.entryPoint || 'main',
      definesHash: descriptor.definesHash || '',
    });

    const encoder = descriptor.commandEncoder || null;
    if (encoder && typeof encoder.beginComputePass === 'function') {
      const pass = encoder.beginComputePass({ label: `ft_cpass_${descriptor.kernelId}` });
      pass.setPipeline(pipeline);
      const bg =
        descriptor.bindGroup ||
        (descriptor.bindGroupKey
          ? registry.getOrCreateBindGroup(descriptor.bindGroupKey, pipeline, descriptor.bindGroupEntries)
          : null);
      if (bg && typeof pass.setBindGroup === 'function') {
        pass.setBindGroup(0, bg);
      }
      pass.dispatchWorkgroups(dims.x, dims.y, dims.z);
      if (typeof pass.end === 'function') pass.end();
    }

    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const durationMs = Math.max(0, t1 - t0);
    registry.recordDispatchStats({ skipped: false, fallback: false, durationMs });

    result.mode = 'webgpu';
    result.skipped = false;
    result.workgroupsX = dims.x;
    result.workgroupsY = dims.y;
    result.workgroupsZ = dims.z;
    result.durationMs = durationMs;
    result.fallbackResult = null;
    return result;
  }

  // WebGL2 / Headless / CPU 透明回退路径
  let fallbackResult = null;
  if (typeof descriptor?.cpuFallback === 'function') {
    fallbackResult = descriptor.cpuFallback(dims);
  }
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const durationMs = Math.max(0, t1 - t0);
  if (registry) registry.recordDispatchStats({ skipped: false, fallback: true, durationMs });

  result.mode = 'cpu_fallback';
  result.skipped = false;
  result.workgroupsX = dims.x;
  result.workgroupsY = dims.y;
  result.workgroupsZ = dims.z;
  result.durationMs = durationMs;
  result.fallbackResult = fallbackResult;
  return result;
}

/**
 * 创建统一双缓冲（Ping-Pong）存储缓冲封装：WebGPU 走原生 GPUBuffer，非 WebGPU 透明回退为预分配 ArrayBuffer。
 * @param {object | null} gpuDeviceOrNull - GPUDevice 或 null。
 * @param {number} byteLength - 单侧缓冲字节数（自动 16B 向上对齐）。
 * @param {string} [label='ft_ping_pong']
 */
export function createPingPongStorageBuffer(gpuDeviceOrNull, byteLength, label = 'ft_ping_pong') {
  const alignedBytes = Math.max(16, Math.ceil((Number(byteLength) || 16) / 16) * 16);
  const hasGpuCreate = Boolean(gpuDeviceOrNull && typeof gpuDeviceOrNull.createBuffer === 'function');
  const usage =
    (typeof GPUBufferUsage !== 'undefined'
      ? GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
      : 0x008c);

  const allocOne = (suffix) =>
    hasGpuCreate
      ? gpuDeviceOrNull.createBuffer({
          label: `${label}_${suffix}`,
          size: alignedBytes,
          usage,
        })
      : new ArrayBuffer(alignedBytes);

  let bufA = allocOne('a');
  let bufB = allocOne('b');
  let readIsA = true;
  let swapCount = 0;
  let disposed = false;

  return {
    byteLengthPerBuffer: alignedBytes,
    isGpuBacked: hasGpuCreate,
    getReadBuffer: () => (disposed ? null : readIsA ? bufA : bufB),
    getWriteBuffer: () => (disposed ? null : readIsA ? bufB : bufA),
    swap() {
      if (disposed) return false;
      readIsA = !readIsA;
      swapCount += 1;
      return true;
    },
    getVramBytes: () => (disposed ? 0 : alignedBytes * 2),
    getSwapCount: () => swapCount,
    get isDisposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (bufA && typeof bufA.destroy === 'function') bufA.destroy();
      if (bufB && typeof bufB.destroy === 'function') bufB.destroy();
      bufA = null;
      bufB = null;
    },
  };
}
