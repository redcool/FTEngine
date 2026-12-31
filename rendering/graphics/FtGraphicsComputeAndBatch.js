// FtGraphicsComputeAndBatch.js — FTGraphics 薄 RHI 统一 Compute 派发与 Instanced/Indirect 批量几何提交子单元（FTEngine v0.4.0.0 · <=450L）。
// 工程铁律（圆桌 M-20261214-GRAPHICS-JOBS 条款 #3）：
//   1. 统一收口 ComputeShaderTools：WebGPU 原生单 GPUComputePassEncoder 多核合批 + WebGL2 RTT / Worker / CPU 诚实降级；
//   2. 统一 createGeometryBatch / submitBatch：WebGL2 轨预分配 1-DC InstancedMesh 脏区间提交 vs WebGPU Indirect/StorageBuffer 契约；
//   3. 热路径零 GC（复用 scratch 槽），dispose() 释放全部内部几何体/缓冲保证 +0/+0。

import {
  COMPUTE_FALLBACK_REASONS,
  createComputeKernelRegistry,
  dispatchComputeOrFallback,
} from '../common/ComputeShaderTools.js';
import { resolveRenderingBackend, makeBackendInstancedMesh } from '../../backend-adapter/index.js';

export const COMPUTE_BACKENDS = Object.freeze({
  WEBGPU: 'webgpu',
  WEBGL2_RTT: 'webgl2_rtt',
  WORKER_FALLBACK: 'worker_fallback',
  CPU_FALLBACK: 'cpu_fallback',
});

function isUsableWebGpuDevice(dev) {
  return Boolean(
    dev &&
      typeof dev.createShaderModule === 'function' &&
      typeof dev.createComputePipeline === 'function'
  );
}

/**
 * 创建 FTGraphics 统一 Compute 路由与批量几何提交子单元。
 */
export function createGraphicsComputeAndBatch({
  THREE = null,
  backendAdapter = null,
  renderBackend = 'webgl2',
  gpuDevice = null,
  hasWebgl2Rtt = false,
  workerDispatcher = null,
  labelPrefix = 'ft_gfx',
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  const hasNativeWebGpu = isUsableWebGpuDevice(gpuDevice);
  const kernelRegistry = createComputeKernelRegistry(hasNativeWebGpu ? gpuDevice : null, {
    backend: hasNativeWebGpu ? 'webgpu' : 'webgl2',
    labelPrefix,
  });

  let computeBackend = hasNativeWebGpu
    ? COMPUTE_BACKENDS.WEBGPU
    : hasWebgl2Rtt
      ? COMPUTE_BACKENDS.WEBGL2_RTT
      : typeof workerDispatcher === 'function'
        ? COMPUTE_BACKENDS.WORKER_FALLBACK
        : COMPUTE_BACKENDS.CPU_FALLBACK;

  const batches = new Map();
  const computePsoCache = new Map();
  let computePsoCacheHits = 0;
  let computePsoAsyncBuilt = 0;
  let nextBatchId = 1;
  let rttDispatchCount = 0;
  let workerDispatchCount = 0;
  let totalBatchSubmits = 0;
  let lastSubmittedDrawCalls = 0;
  let disposed = false;

  const scratchComputeResult = {
    mode: 'skipped',
    computeBackend,
    skipped: false,
    fallbackReason: null,
    batched: false,
    workgroupsX: 0,
    workgroupsY: 0,
    workgroupsZ: 0,
    durationMs: 0,
    fallbackResult: null,
  };

  function setGpuDevice(nextDevice) {
    const usable = isUsableWebGpuDevice(nextDevice);
    kernelRegistry.setBackend(usable ? 'webgpu' : 'webgl2', usable ? nextDevice : null);
    computeBackend = usable
      ? COMPUTE_BACKENDS.WEBGPU
      : hasWebgl2Rtt
        ? COMPUTE_BACKENDS.WEBGL2_RTT
        : typeof workerDispatcher === 'function'
          ? COMPUTE_BACKENDS.WORKER_FALLBACK
          : COMPUTE_BACKENDS.CPU_FALLBACK;
    return computeBackend;
  }

  function beginComputeBatch(commandEncoder, batchLabel = `${labelPrefix}_compute_batch`) {
    return kernelRegistry.beginComputeBatch(commandEncoder, batchLabel);
  }

  function endComputeBatch() {
    return kernelRegistry.endComputeBatch();
  }

  /**
   * 统一 Compute 派发：WebGPU 原生执行 → WebGL2 RTT 回调 → Worker 回调 → CPU 诚实降级（绝不假报 webgpu）。
   */
  function dispatchCompute(descriptor = {}, outResult = null) {
    const out = outResult || scratchComputeResult;
    if (disposed) {
      out.mode = 'skipped';
      out.computeBackend = computeBackend;
      out.skipped = true;
      out.fallbackReason = 'disposed';
      return out;
    }

    // 1. 若存在可用 WebGPU 设备且非强制降级，走 ComputeShaderTools 原生路径（无 encoder 时仍诚实降级）
    if (computeBackend === COMPUTE_BACKENDS.WEBGPU && !descriptor.forceCpuFallback) {
      const res = dispatchComputeOrFallback(kernelRegistry, descriptor, out);
      res.computeBackend = res.mode === 'webgpu' ? COMPUTE_BACKENDS.WEBGPU : COMPUTE_BACKENDS.CPU_FALLBACK;
      return res;
    }

    // 2. WebGL2 RTT 通用计算路径（若调用方提供 webgl2RttPass）
    if (typeof descriptor.webgl2RttPass === 'function' && !descriptor.forceCpuFallback && (hasWebgl2Rtt || renderBackend === 'webgl2')) {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const rttResult = descriptor.webgl2RttPass();
      const durationMs = Math.max(0, (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
      rttDispatchCount += 1;
      out.mode = COMPUTE_BACKENDS.WEBGL2_RTT;
      out.computeBackend = COMPUTE_BACKENDS.WEBGL2_RTT;
      out.skipped = false;
      out.fallbackReason = COMPUTE_FALLBACK_REASONS.NON_WEBGPU_BACKEND;
      out.batched = false;
      out.workgroupsX = 0;
      out.workgroupsY = 0;
      out.workgroupsZ = 0;
      out.durationMs = durationMs;
      out.fallbackResult = rttResult;
      return out;
    }

    // 3. Worker 零拷贝异步回退（若注入 workerDispatcher 且描述符提供 workerPayload）
    if (typeof workerDispatcher === 'function' && descriptor.workerTaskType && !descriptor.forceCpuFallback) {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const workerPromise = workerDispatcher(descriptor.workerTaskType, descriptor.workerPayload, descriptor.workerOptions);
      const durationMs = Math.max(0, (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
      workerDispatchCount += 1;
      out.mode = COMPUTE_BACKENDS.WORKER_FALLBACK;
      out.computeBackend = COMPUTE_BACKENDS.WORKER_FALLBACK;
      out.skipped = false;
      out.fallbackReason = COMPUTE_FALLBACK_REASONS.NON_WEBGPU_BACKEND;
      out.batched = false;
      out.workgroupsX = 0;
      out.workgroupsY = 0;
      out.workgroupsZ = 0;
      out.durationMs = durationMs;
      out.fallbackResult = workerPromise;
      return out;
    }

    // 4. 兜底诚实走 ComputeShaderTools cpuFallback
    const res = dispatchComputeOrFallback(kernelRegistry, descriptor, out);
    res.computeBackend = COMPUTE_BACKENDS.CPU_FALLBACK;
    return res;
  }

  /**
   * 统一批量几何提交容器：WebGL2 轨预分配 1-DC InstancedMesh 脏区间 vs WebGPU Indirect/StorageBuffer 契约。
   */
  function createGeometryBatch({
    id = '',
    geometry = null,
    material = null,
    maxInstances = 256,
    enabled = true,
  } = {}) {
    if (disposed) throw new Error('FTGraphicsComputeAndBatch 已销毁');
    const key = String(id || `batch_${nextBatchId++}`);
    if (batches.has(key)) disposeBatch(key);

    const capacity = Math.max(1, Math.trunc(Number(maxInstances) || 256));
    const matrixFloats = new Float32Array(capacity * 16);
    const indirectArgs = new Uint32Array(5); // indexCount, instanceCount, firstIndex, baseVertex, firstInstance
    const isWebGpuIndirect = renderBackend === 'webgpu' && computeBackend === COMPUTE_BACKENDS.WEBGPU;

    let instancedMesh = null;
    if (!isWebGpuIndirect && backendCtx.hasBackend && geometry && material && enabled) {
      instancedMesh = makeBackendInstancedMesh(backendCtx, geometry, material, capacity, '', { dynamicDraw: true });
      if (instancedMesh) instancedMesh.count = 0;
    }

    const entry = {
      id: key,
      capacity,
      activeCount: 0,
      dirtyStart: capacity,
      dirtyEnd: -1,
      enabled: Boolean(enabled),
      suspended: false,
      mode: isWebGpuIndirect ? 'webgpu_indirect' : 'webgl2_instanced',
      matrixFloats,
      indirectArgs,
      instancedMesh,
      geometry,
      material,
      vramBytes: enabled ? capacity * 64 : 0,
    };
    batches.set(key, entry);

    return {
      id: key,
      get mode() { return entry.mode; },
      get capacity() { return entry.capacity; },
      get activeCount() { return entry.activeCount; },
      get vramBytes() { return entry.vramBytes; },
      get instancedMesh() { return entry.instancedMesh; },
      get matrixBuffer() { return entry.matrixFloats; },
      get indirectArgsBuffer() { return entry.indirectArgs; },
      setInstanceMatrixRaw(index, m16) {
        const idx = Math.trunc(Number(index));
        if (idx < 0 || idx >= entry.capacity || !m16 || m16.length < 16) return false;
        const off = idx * 16;
        for (let k = 0; k < 16; k += 1) entry.matrixFloats[off + k] = m16[k];
        if (idx < entry.dirtyStart) entry.dirtyStart = idx;
        if (idx > entry.dirtyEnd) entry.dirtyEnd = idx;
        if (idx + 1 > entry.activeCount) entry.activeCount = idx + 1;
        return true;
      },
      setCount(count) {
        entry.activeCount = Math.max(0, Math.min(entry.capacity, Math.trunc(Number(count) || 0)));
        return entry.activeCount;
      },
      suspend() {
        entry.suspended = true;
        entry.vramBytes = 0;
        if (entry.instancedMesh) entry.instancedMesh.visible = false;
        return 0;
      },
      resume() {
        entry.suspended = false;
        entry.vramBytes = entry.enabled ? entry.capacity * 64 : 0;
        if (entry.instancedMesh) entry.instancedMesh.visible = true;
        return entry.vramBytes;
      },
      dispose() { return disposeBatch(key); },
    };
  }

  /**
   * 提交批量几何脏区间（WebGL2 仅刷脏偏移区间、1 DrawCall；WebGPU 刷新 indirectArgs）。
   */
  function submitBatch(batchOrId, { indexCount = 0 } = {}, outSummary = null) {
    const entry = batches.get(typeof batchOrId === 'string' ? batchOrId : batchOrId?.id);
    const summary = outSummary || {
      submitted: false,
      mode: 'none',
      drawCalls: 0,
      instanceCount: 0,
      dirtyOffset: 0,
      dirtyCount: 0,
    };
    if (!entry || !entry.enabled || entry.suspended || entry.activeCount <= 0) {
      summary.submitted = false;
      summary.mode = entry?.mode || 'none';
      summary.drawCalls = 0;
      summary.instanceCount = 0;
      summary.dirtyOffset = 0;
      summary.dirtyCount = 0;
      return summary;
    }

    const hasDirty = entry.dirtyEnd >= entry.dirtyStart;
    const dirtyOffset = hasDirty ? entry.dirtyStart : 0;
    const dirtyCount = hasDirty ? entry.dirtyEnd - entry.dirtyStart + 1 : 0;

    if (entry.instancedMesh) {
      entry.instancedMesh.count = entry.activeCount;
      if (hasDirty && entry.instancedMesh.instanceMatrix?.array) {
        entry.instancedMesh.instanceMatrix.array.set(
          entry.matrixFloats.subarray(dirtyOffset * 16, (dirtyOffset + dirtyCount) * 16),
          dirtyOffset * 16
        );
        if (entry.instancedMesh.instanceMatrix.addUpdateRange) {
          entry.instancedMesh.instanceMatrix.clearUpdateRanges?.();
          entry.instancedMesh.instanceMatrix.addUpdateRange(dirtyOffset * 16, dirtyCount * 16);
        }
        entry.instancedMesh.instanceMatrix.needsUpdate = true;
      }
    } else {
      entry.indirectArgs[0] = Math.max(0, Math.trunc(Number(indexCount) || 0));
      entry.indirectArgs[1] = entry.activeCount;
      entry.indirectArgs[2] = 0;
      entry.indirectArgs[3] = 0;
      entry.indirectArgs[4] = 0;
    }

    entry.dirtyStart = entry.capacity;
    entry.dirtyEnd = -1;
    totalBatchSubmits += 1;
    lastSubmittedDrawCalls = 1;

    summary.submitted = true;
    summary.mode = entry.mode;
    summary.drawCalls = 1;
    summary.instanceCount = entry.activeCount;
    summary.dirtyOffset = dirtyOffset;
    summary.dirtyCount = dirtyCount;
    return summary;
  }

  function disposeBatch(id) {
    const entry = batches.get(String(id));
    if (!entry) return false;
    if (entry.instancedMesh && typeof entry.instancedMesh.dispose === 'function') {
      entry.instancedMesh.dispose();
    }
    entry.instancedMesh = null;
    entry.vramBytes = 0;
    batches.delete(entry.id);
    return true;
  }

  function hashWgslKey(wgslCode, entryPoint = 'main') {
    const str = `${String(entryPoint || 'main')}|${String(wgslCode || '')}`;
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return `pso_${h.toString(16)}_${str.length}`;
  }

  /** WebGPU 原生异步 Compute PSO 并行预热与去重缓存（WebGL2 无开销跳过）。 */
  async function prewarmComputePipelinesAsync(descriptors = []) {
    const list = Array.isArray(descriptors) ? descriptors : [];
    if (disposed || list.length === 0) {
      return { mode: 'skipped', total: list.length, builtCount: 0, cacheHits: 0 };
    }
    const dev = kernelRegistry.getDevice?.() || (hasNativeWebGpu ? gpuDevice : null);
    if (!dev || typeof dev.createShaderModule !== 'function') {
      return { mode: 'webgl2_skipped', total: list.length, builtCount: 0, cacheHits: 0 };
    }
    const useAsync = typeof dev.createComputePipelineAsync === 'function';
    let builtCount = 0;
    let cacheHits = 0;

    await Promise.all(list.map(async (desc) => {
      const entryPoint = String(desc?.entryPoint || 'main');
      const wgsl = String(desc?.wgsl || desc?.code || '');
      if (!wgsl) return;
      const cacheKey = desc?.cacheKey ? String(desc.cacheKey) : hashWgslKey(wgsl, entryPoint);
      if (computePsoCache.has(cacheKey)) {
        cacheHits += 1;
        computePsoCacheHits += 1;
        return;
      }
      const mod = dev.createShaderModule({ label: desc?.label || `${labelPrefix}_${cacheKey}`, code: wgsl });
      const pipeDesc = { label: desc?.label || `${labelPrefix}_pipe_${cacheKey}`, layout: desc?.layout || 'auto', compute: { module: mod, entryPoint } };
      const pipeline = useAsync ? await dev.createComputePipelineAsync(pipeDesc) : dev.createComputePipeline(pipeDesc);
      computePsoCache.set(cacheKey, pipeline);
      builtCount += 1;
      if (useAsync) computePsoAsyncBuilt += 1;
    }));

    return { mode: useAsync ? 'webgpu_async' : 'webgpu_sync', total: list.length, builtCount, cacheHits, cacheSize: computePsoCache.size };
  }

  function getCachedComputePipeline(cacheKey) {
    return computePsoCache.get(String(cacheKey || '')) || null;
  }

  function getStats() {
    let batchVramBytes = 0;
    for (const entry of batches.values()) batchVramBytes += entry.vramBytes;
    return {
      computeBackend,
      kernelRegistry: kernelRegistry.getStats(),
      rttDispatchCount,
      workerDispatchCount,
      computePsoCacheSize: computePsoCache.size,
      computePsoCacheHits,
      computePsoAsyncBuilt,
      activeBatches: batches.size,
      totalBatchSubmits,
      lastSubmittedDrawCalls,
      batchVramBytes,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    computePsoCache.clear();
    kernelRegistry.dispose();
    for (const id of [...batches.keys()]) disposeBatch(id);
  }

  return {
    get computeBackend() { return computeBackend; },
    kernelRegistry,
    setGpuDevice,
    beginComputeBatch,
    endComputeBatch,
    dispatchCompute,
    prewarmComputePipelinesAsync,
    getCachedComputePipeline,
    createGeometryBatch,
    submitBatch,
    disposeBatch,
    getStats,
    dispose,
  };
}
