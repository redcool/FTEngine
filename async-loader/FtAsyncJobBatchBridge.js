// FtAsyncJobBatchBridge.js — async-loader 与 core/WorkerJobSystem 分块分批并行处理桥（L1 零 DOM / 零 Three / Import Pure，<=240L）。
// 职责：将下载解码后的大资产分片（FTVM 簇包、LOD/包围盒/属性解包与大批量 chunk 队列）交由 WorkerJobSystem 并行分批调度与确定性有序汇合。

import { createWorkerJobSystem, WORKER_JOB_PRIORITIES, WORKER_MODES } from '../core/WorkerJobSystem.js';

const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

/** 解析 64B FTVM/FTVG 簇包头并推导 LOD 层级与包围盒，供批处理分块解包与主线程零拷贝上传复用。 */
export function unpackFtvmClusterChunkMeta(buffer, sliceIndex = 0) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 64) {
    return { validFtvm: false, sliceIndex, byteLength: buffer?.byteLength || 0, lodCount: 0, triCount: 0, aabb: null };
  }
  const u8 = new Uint8Array(buffer, 0, 4);
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  if (magic !== 'FTVM' && magic !== 'FTVG') {
    return { validFtvm: false, sliceIndex, byteLength: buffer.byteLength, lodCount: 0, triCount: 0, aabb: null };
  }
  const dv = new DataView(buffer, 0, 64);
  const version = dv.getUint32(4, true);
  const clusterCount = dv.getUint32(8, true);
  const groupCount = dv.getUint32(12, true);
  const pageCount = dv.getUint32(16, true);
  const maxLodLevel = dv.getUint32(20, true);
  const totalLod0Tris = dv.getUint32(24, true);
  const cx = dv.getFloat32(32, true), cy = dv.getFloat32(36, true), cz = dv.getFloat32(40, true);
  const r = Math.max(0.1, Number.isFinite(dv.getFloat32(44, true)) ? Math.abs(dv.getFloat32(44, true)) : 1.0);
  const aabb = {
    min: [Number.isFinite(cx) ? cx - r : -r, Number.isFinite(cy) ? cy - r : -r, Number.isFinite(cz) ? cz - r : -r],
    max: [Number.isFinite(cx) ? cx + r : r, Number.isFinite(cy) ? cy + r : r, Number.isFinite(cz) ? cz + r : r],
  };
  return {
    validFtvm: true, magic, version, sliceIndex, byteLength: buffer.byteLength,
    clusterCount, groupCount, pageCount, lodCount: maxLodLevel + 1, triCount: totalLod0Tris || groupCount, aabb,
  };
}

function combineChecksums(list) {
  let acc = 2166136261 >>> 0;
  for (let i = 0; i < list.length; i += 1) {
    acc ^= (list[i] >>> 0);
    acc = Math.imul(acc, 16777619) >>> 0;
  }
  return acc >>> 0;
}

/** 创建 async-loader 与 core/WorkerJobSystem 融合批处理调度桥（支持外部注入或自托管惰性池，4 轮 dispose +0/+0）。 */
export function createFtAsyncJobBatchBridge({
  jobSystem = null,
  maxWorkers = 2,
  chunkSliceBytes = 32 * 1024,
  maxSlicesPerAsset = 8,
  defaultBatchSize = 8,
  forceMainThreadFallback = false,
  priority = WORKER_JOB_PRIORITIES.NORMAL,
} = {}) {
  const ownsJobSystem = !jobSystem;
  const sys = jobSystem || createWorkerJobSystem({
    maxWorkers: Math.max(1, Math.min(4, Math.trunc(Number(maxWorkers) || 2))),
    lazyStart: true,
    forceMainThreadFallback: Boolean(forceMainThreadFallback),
  });
  const sliceBytes = Math.max(1024, Math.trunc(Number(chunkSliceBytes) || (32 * 1024)));
  const maxSlices = Math.max(1, Math.min(32, Math.trunc(Number(maxSlicesPerAsset) || 8)));
  const batchCap = Math.max(1, Math.trunc(Number(defaultBatchSize) || 8));

  let jobBatchesDispatched = 0;
  let jobChunksProcessed = 0;
  let totalBatchElapsedMs = 0;
  let jobFallbackUsed = sys.getDiagnostics().workerMode === WORKER_MODES.MAIN_FALLBACK;
  let customSeq = 1;
  let disposed = false;

  function recordBatchTiming(chunkCount, elapsedMs) {
    jobBatchesDispatched += 1;
    jobChunksProcessed += chunkCount;
    totalBatchElapsedMs += Math.max(0, elapsedMs);
    if (sys.getDiagnostics().workerMode === WORKER_MODES.MAIN_FALLBACK) jobFallbackUsed = true;
  }

  /** 将单个解码后的大资产按块切片并经 WorkerJobSystem Transferable 池并行解包/校验，返回合并摘要。 */
  async function processDecodedAsset(decoded, req = {}) {
    if (disposed || !decoded) return null;
    const ab = decoded.buffer instanceof ArrayBuffer ? decoded.buffer : null;
    if (!ab || ab.byteLength === 0) return null;

    const t0 = nowMs();
    const totalLen = ab.byteLength;
    const effectiveSlice = Math.max(sliceBytes, Math.ceil(totalLen / maxSlices));
    const sliceCount = Math.max(1, Math.ceil(totalLen / effectiveSlice));
    const assetId = String(req.id || req.cacheKey || req.url || 'asset');
    const srcU8 = new Uint8Array(ab);
    const jobPriority = Number.isFinite(Number(req.jobPriority)) ? Number(req.jobPriority) : priority;

    const sliceJobs = [];
    for (let i = 0; i < sliceCount; i += 1) {
      const start = i * effectiveSlice;
      const end = Math.min(totalLen, start + effectiveSlice);
      const len = end - start;
      const pooled = sys.bufferPool.acquire(len);
      new Uint8Array(pooled, 0, len).set(srcU8.subarray(start, end));
      const p = sys.enqueue(
        'decode_asset_bytes',
        { assetId: `${assetId}#s${i}`, buffer: pooled },
        { priority: jobPriority, transferables: [pooled], abortToken: req.abortToken || null },
      ).then((res) => {
        const out = { sliceIndex: i, byteLength: len, checksum: res?.checksum >>> 0 };
        if (res?.decodedBuffer instanceof ArrayBuffer) sys.bufferPool.release(res.decodedBuffer);
        return out;
      });
      sliceJobs.push(p);
    }

    const slices = await Promise.all(sliceJobs);
    const meta = unpackFtvmClusterChunkMeta(ab, 0);
    const checksum = combineChecksums(slices.map((s) => s.checksum));
    recordBatchTiming(sliceCount, nowMs() - t0);
    return {
      assetId, byteLength: totalLen, sliceCount, checksum,
      ftvmMeta: meta.validFtvm ? meta : null,
      slices,
    };
  }

  /** 通用分块/分批并行调度器：将 items 切分后并行派发至 WorkerJobSystem，按输入顺序确定性汇合。 */
  async function dispatchChunkBatch(items = [], {
    batchSize = batchCap,
    processor = null,
    priority: jobPriority = priority,
    abortToken = null,
  } = {}) {
    if (disposed) throw new Error('FtAsyncJobBatchBridge 已销毁');
    const list = Array.isArray(items) ? items : [];
    if (list.length === 0) return { results: [], batchCount: 0, chunkCount: 0, elapsedMs: 0 };

    const t0 = nowMs();
    const step = Math.max(1, Math.trunc(Number(batchSize) || batchCap));
    const batches = [];
    for (let i = 0; i < list.length; i += step) batches.push({ index: batches.length, offset: i, slice: list.slice(i, i + step) });

    let batchPromises;
    if (typeof processor === 'function') {
      const taskType = `async_batch_custom_${customSeq++}`;
      sys.registerMainFallbackHandler(taskType, (payload, tok) => payload.slice.map((item, j) => processor(item, payload.offset + j, tok)));
      batchPromises = batches.map((b) => sys.enqueue(taskType, b, { priority: jobPriority, abortToken }));
    } else {
      batchPromises = batches.map((b) => Promise.all(b.slice.map(async (item, j) => {
        const idx = b.offset + j;
        const ab = item instanceof ArrayBuffer ? item : (item?.buffer instanceof ArrayBuffer ? item.buffer : null);
        if (!ab || ab.byteLength === 0) return { index: idx, id: item?.id || `item_${idx}`, byteLength: 0, checksum: 0, ftvmMeta: null };
        const pooled = sys.bufferPool.acquire(ab.byteLength);
        new Uint8Array(pooled, 0, ab.byteLength).set(new Uint8Array(ab));
        const res = await sys.enqueue(
          'decode_asset_bytes',
          { assetId: String(item?.id || `chunk_${idx}`), buffer: pooled },
          { priority: jobPriority, transferables: [pooled], abortToken },
        );
        if (res?.decodedBuffer instanceof ArrayBuffer) sys.bufferPool.release(res.decodedBuffer);
        const ftvmMeta = unpackFtvmClusterChunkMeta(ab, idx);
        return {
          index: idx, id: item?.id || `chunk_${idx}`, byteLength: ab.byteLength,
          checksum: res?.checksum >>> 0, ftvmMeta: ftvmMeta.validFtvm ? ftvmMeta : null,
        };
      })));
    }

    const nested = await Promise.all(batchPromises);
    const results = [];
    for (let i = 0; i < nested.length; i += 1) {
      const part = nested[i];
      if (Array.isArray(part)) for (let j = 0; j < part.length; j += 1) results.push(part[j]);
      else results.push(part);
    }
    const elapsedMs = nowMs() - t0;
    recordBatchTiming(list.length, elapsedMs);
    return { results, batchCount: batches.length, chunkCount: list.length, elapsedMs: Number(elapsedMs.toFixed(3)) };
  }

  function getTelemetry() {
    const diag = sys.getDiagnostics();
    return {
      jobBatchesDispatched,
      jobChunksProcessed,
      jobWorkerAvgMs: jobBatchesDispatched > 0 ? Number((totalBatchElapsedMs / jobBatchesDispatched).toFixed(3)) : 0,
      jobFallbackUsed: Boolean(jobFallbackUsed || diag.workerMode === WORKER_MODES.MAIN_FALLBACK),
      workerMode: diag.workerMode,
      ownsJobSystem,
      completedJobs: diag.completedJobs,
      bufferPool: diag.bufferPool,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (ownsJobSystem) sys.dispose();
  }

  return { processDecodedAsset, dispatchChunkBatch, getJobSystem: () => sys, getTelemetry, dispose };
}
