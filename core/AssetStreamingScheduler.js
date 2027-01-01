// AssetStreamingScheduler.js — L1 核心层分级资产流式调度器（FTEngine v0.1.1.0 Stage R2）。
// 强制落实圆桌 M-20261211-001 §4.2 全部流式硬红线：
//   1. P0~P3 四级优先级队列 + AbortToken 取消在途过期请求；
//   2. 严格切分「Worker 异步解码」与「主线程 GPU 上传硬时间片（<= 2.0ms/frame）」；
//   3. 原生支持清单 preferLod0Only 标记（保护 50 骨人形防 LOD1 破面回归）；
//   4. 原生支持 --no-commercial 零 404 预检兜底开关（商业资产路径零 fetch 零 404 直出程序化回退）；
//   5. ResourceRegistry 引用计数护航（refCount > 0 的共享公共图集严禁被 LRU 误卸载）。

import { ENGINE_EVENTS } from './EngineEventBus.js';
import { WORKER_JOB_PRIORITIES, createAbortToken, createWorkerJobSystem } from './WorkerJobSystem.js';

export const STREAM_PRIORITIES = Object.freeze({
  P0_CRITICAL: 0,
  P1_HIGH: 1,
  P2_NORMAL: 2,
  P3_BACKGROUND: 3,
});

const COMMERCIAL_PATH_PATTERN = /(?:^|\/)(?:shared-assets|SharedAssets|commercial|synty)\//i;

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * 创建大世界资产流式调度器（支持 P0~P3、AbortToken、<=2.0ms 主线程上传预算、preferLod0Only、--no-commercial 与 LRU 引用计数保护）。
 */
export function createAssetStreamingScheduler({
  workerJobSystem = null,
  eventBus = null,
  maxMainThreadUploadMs = 2.0,
  maxCacheBytes = 64 * 1024 * 1024,
  noCommercialMode = false,
  fetcher = null,
  gpuUploader = null,
} = {}) {
  const ownsWorker = !workerJobSystem;
  const workerPool = workerJobSystem || createWorkerJobSystem({ forceMainThreadFallback: true });
  const uploadBudgetDefaultMs = Math.max(0.25, Number(maxMainThreadUploadMs) || 2.0);
  const cacheBudgetBytes = Math.max(1024, Number(maxCacheBytes) || 64 * 1024 * 1024);

  /** @type {Map<string, { assetId: string, byteLength: number, refCount: number, lastUsedAt: number, data: any, isSharedAtlas: boolean, lodLevel: number, usedProceduralFallback: boolean }>} */
  const cache = new Map();
  /** @type {Array<{ id: number, assetId: string, priority: number, decoded: any, byteLength: number, isSharedAtlas: boolean, lodLevel: number, abortToken: any, resolve: Function, reject: Function, onUploadCostMs?: number }>} */
  const pendingUploadQueue = [];

  let noCommercial = Boolean(noCommercialMode);
  let nextUploadSeq = 1;
  let totalCacheBytes = 0;
  let totalRequests = 0;
  let completedLoads = 0;
  let canceledJobs = 0;
  let noCommercialFallbacks = 0;
  let networkFetchCount = 0;
  let evictedCount = 0;
  let lruProtectedSkips = 0;
  let disposeErrorCount = 0;
  let lastDisposeError = null;
  let lastMainThreadUploadMs = 0;
  let activeChunks = 0;
  let disposed = false;

  function resolveEffectiveLod(request) {
    // 强保护 50 骨人形等不可降级资产：清单标记 preferLod0Only 时强制锁死 LOD0
    if (request?.preferLod0Only === true || request?.manifestEntry?.preferLod0Only === true) {
      return 0;
    }
    const requestedLod = Math.max(0, Math.trunc(Number(request?.lodLevel ?? 0)));
    return requestedLod;
  }

  function isCommercialUrl(url, request) {
    if (request?.isCommercial === true || request?.manifestEntry?.isCommercial === true) return true;
    return COMMERCIAL_PATH_PATTERN.test(String(url || ''));
  }

  function createAbortErr(reason) {
    const err = new Error(`AssetStream aborted: ${reason || 'aborted'}`);
    err.name = 'AbortError';
    err.aborted = true;
    return err;
  }

  function acquireCached(assetId) {
    const entry = cache.get(String(assetId));
    if (!entry) return null;
    entry.refCount += 1;
    entry.lastUsedAt = Date.now();
    return entry;
  }

  function releaseAsset(assetId) {
    const entry = cache.get(String(assetId));
    if (!entry) return false;
    entry.refCount = Math.max(0, entry.refCount - 1);
    entry.lastUsedAt = Date.now();
    return true;
  }

  function evictLru(targetMaxBytes = cacheBudgetBytes) {
    if (totalCacheBytes <= targetMaxBytes) return 0;
    const candidates = Array.from(cache.values()).sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    let evicted = 0;
    for (let i = 0; i < candidates.length && totalCacheBytes > targetMaxBytes; i += 1) {
      const entry = candidates[i];
      if (entry.refCount > 0) {
        lruProtectedSkips += 1;
        continue;
      }
      if (entry.data && typeof entry.data.dispose === 'function') {
        try {
          entry.data.dispose();
        } catch (err) {
          disposeErrorCount += 1;
          lastDisposeError = String(err?.message || err);
        }
      }
      cache.delete(entry.assetId);
      totalCacheBytes = Math.max(0, totalCacheBytes - entry.byteLength);
      evicted += 1;
      evictedCount += 1;
    }
    return evicted;
  }

  function enqueueUpload(uploadItem) {
    pendingUploadQueue.push(uploadItem);
    pendingUploadQueue.sort((a, b) => (a.priority - b.priority) || (a.id - b.id));
  }

  /**
   * 发起分级流式资产请求（自动区分 --no-commercial 零 404 回退、Worker 解码、以及等待主线程 <=2.0ms 上传切片）。
   */
  async function requestAsset(request = {}) {
    if (disposed) throw new Error('AssetStreamingScheduler 已销毁');
    const assetId = String(request.assetId || request.url || `asset_${totalRequests + 1}`);
    const url = String(request.url || '');
    const priority = Math.max(0, Math.min(3, Math.trunc(Number(request.priority ?? STREAM_PRIORITIES.P2_NORMAL))));
    const abortToken = request.abortToken || createAbortToken();
    const isSharedAtlas = Boolean(request.isSharedAtlas);
    const lodLevel = resolveEffectiveLod(request);
    totalRequests += 1;

    if (abortToken.aborted) {
      canceledJobs += 1;
      throw createAbortErr(abortToken.reason);
    }

    // 1. 缓存命中立即递增引用计数返回
    const hit = acquireCached(assetId);
    if (hit) {
      return {
        assetId,
        fromCache: true,
        lodLevel: hit.lodLevel,
        usedProceduralFallback: hit.usedProceduralFallback,
        refCount: hit.refCount,
        data: hit.data,
      };
    }

    // 2. --no-commercial 零 404 预检兜底：商业路径绝不触发任何网络 fetch
    if (noCommercial && isCommercialUrl(url, request)) {
      noCommercialFallbacks += 1;
      const fallbackData =
        typeof request.proceduralFallbackFactory === 'function'
          ? request.proceduralFallbackFactory({ assetId, lodLevel })
          : { kind: 'procedural_fallback', assetId, lodLevel };
      const byteLength = Math.max(64, Number(request.fallbackByteLength || 256));
      const entry = {
        assetId,
        byteLength,
        refCount: 1,
        lastUsedAt: Date.now(),
        data: fallbackData,
        isSharedAtlas,
        lodLevel,
        usedProceduralFallback: true,
      };
      cache.set(assetId, entry);
      totalCacheBytes += byteLength;
      evictLru(cacheBudgetBytes);
      completedLoads += 1;
      return {
        assetId,
        fromCache: false,
        lodLevel,
        usedProceduralFallback: true,
        networkFetched: false,
        refCount: entry.refCount,
        data: fallbackData,
      };
    }

    // 3. 拉取原始字节（或内存直供 bytes），投递 WorkerJobSystem 执行纯 Transferable 解码
    let rawBuffer = null;
    if (request.rawBytes instanceof ArrayBuffer) {
      rawBuffer = request.rawBytes;
    } else if (request.rawBytes && request.rawBytes.buffer instanceof ArrayBuffer) {
      rawBuffer = request.rawBytes.buffer.slice(
        request.rawBytes.byteOffset,
        request.rawBytes.byteOffset + request.rawBytes.byteLength
      );
    } else if (typeof fetcher === 'function') {
      networkFetchCount += 1;
      rawBuffer = await fetcher(url, { assetId, lodLevel, abortToken });
    } else {
      rawBuffer = workerPool.bufferPool.acquire(Math.max(64, Number(request.estimatedBytes || 256)));
    }

    if (abortToken.aborted) {
      canceledJobs += 1;
      throw createAbortErr(abortToken.reason);
    }

    const decoded = await workerPool.enqueue(
      'decode_asset_bytes',
      { assetId, buffer: rawBuffer },
      {
        priority: priority <= 1 ? WORKER_JOB_PRIORITIES.HIGH : WORKER_JOB_PRIORITIES.NORMAL,
        transferables: rawBuffer instanceof ArrayBuffer ? [rawBuffer] : [],
        abortToken,
      }
    );

    if (abortToken.aborted) {
      canceledJobs += 1;
      throw createAbortErr(abortToken.reason);
    }

    // 4. 入主线程 GPU 上传队列，严格服从 <= 2.0ms/frame 硬预算
    const byteLength = Math.max(64, Number(request.estimatedBytes || decoded?.byteLength || 256));
    return new Promise((resolve, reject) => {
      const item = {
        id: nextUploadSeq++,
        assetId,
        priority,
        decoded,
        byteLength,
        isSharedAtlas,
        lodLevel,
        abortToken,
        simulatedUploadMs: Number.isFinite(Number(request.simulatedUploadMs)) ? Number(request.simulatedUploadMs) : 0,
        resolve,
        reject,
      };
      enqueueUpload(item);
      if (abortToken && typeof abortToken.onAbort === 'function') {
        abortToken.onAbort((reason) => {
          const idx = pendingUploadQueue.indexOf(item);
          if (idx >= 0) {
            pendingUploadQueue.splice(idx, 1);
            canceledJobs += 1;
            reject(createAbortErr(reason));
          }
        });
      }
    });
  }

  /**
   * 主线程每帧调用：按优先级消费待上传队列，严格限制在 budgetMs（默认 <= 2.0ms）内防掉帧。
   */
  function processMainThreadUploadQueue(budgetMs = uploadBudgetDefaultMs) {
    if (disposed) return { uploadedCount: 0, elapsedMs: 0, remainingQueue: 0, budgetHit: false };
    const limit = Math.max(0.1, Number(budgetMs) || uploadBudgetDefaultMs);
    const t0 = nowMs();
    let uploadedCount = 0;
    let accumulatedSimMs = 0;
    let budgetHit = false;

    while (pendingUploadQueue.length > 0) {
      const next = pendingUploadQueue[0];
      const realElapsed = nowMs() - t0;
      const projectedMs = realElapsed + accumulatedSimMs + next.simulatedUploadMs;
      // 保证单帧预算不被后续项击穿（至少允许首个 <= limit 的项上传，若超预算则延后至下一帧）
      if (uploadedCount > 0 && projectedMs > limit) {
        budgetHit = true;
        break;
      }
      if (uploadedCount === 0 && next.simulatedUploadMs > limit) {
        // 单项模拟耗时超限仍做切片保护记录并推入，同时立即终止本帧后续项
        budgetHit = true;
      }

      pendingUploadQueue.shift();
      if (next.abortToken?.aborted) {
        canceledJobs += 1;
        next.reject(createAbortErr(next.abortToken.reason));
        continue;
      }

      const gpuHandle =
        typeof gpuUploader === 'function'
          ? gpuUploader(next.decoded, { assetId: next.assetId, lodLevel: next.lodLevel })
          : {
              kind: 'gpu_uploaded_asset',
              assetId: next.assetId,
              lodLevel: next.lodLevel,
              checksum: next.decoded?.checksum || 0,
              byteLength: next.byteLength,
            };

      // 归还解码用 Transferable 缓冲至缓冲池
      if (next.decoded?.decodedBuffer instanceof ArrayBuffer && next.decoded.decodedBuffer.byteLength > 0) {
        workerPool.bufferPool.release(next.decoded.decodedBuffer);
      }

      const entry = {
        assetId: next.assetId,
        byteLength: next.byteLength,
        refCount: 1,
        lastUsedAt: Date.now(),
        data: gpuHandle,
        isSharedAtlas: next.isSharedAtlas,
        lodLevel: next.lodLevel,
        usedProceduralFallback: false,
      };
      cache.set(next.assetId, entry);
      totalCacheBytes += next.byteLength;
      evictLru(cacheBudgetBytes);

      accumulatedSimMs += next.simulatedUploadMs;
      uploadedCount += 1;
      completedLoads += 1;

      if (eventBus && typeof eventBus.emit === 'function') {
        eventBus.emit(ENGINE_EVENTS.STREAMING_ASSET_READY, {
          assetId: next.assetId,
          lodLevel: next.lodLevel,
          byteLength: next.byteLength,
        });
      }

      next.resolve({
        assetId: next.assetId,
        fromCache: false,
        lodLevel: next.lodLevel,
        usedProceduralFallback: false,
        refCount: entry.refCount,
        data: gpuHandle,
      });

      if (budgetHit || (nowMs() - t0 + accumulatedSimMs) >= limit) {
        if (pendingUploadQueue.length > 0) budgetHit = true;
        break;
      }
    }

    const realEndMs = nowMs() - t0;
    lastMainThreadUploadMs = Number((realEndMs + accumulatedSimMs).toFixed(4));
    if (budgetHit && eventBus && typeof eventBus.emit === 'function') {
      eventBus.emit(ENGINE_EVENTS.STREAMING_BUDGET_HIT, {
        budgetMs: limit,
        elapsedMs: lastMainThreadUploadMs,
        remainingQueue: pendingUploadQueue.length,
      });
    }

    return {
      uploadedCount,
      elapsedMs: lastMainThreadUploadMs,
      remainingQueue: pendingUploadQueue.length,
      budgetHit,
    };
  }

  function setNoCommercialMode(enabled) {
    noCommercial = Boolean(enabled);
  }

  function setActiveChunkCount(count) {
    activeChunks = Math.max(0, Math.trunc(Number(count) || 0));
  }

  function getAssetEntry(assetId) {
    return cache.get(String(assetId)) || null;
  }

  function getDiagnostics() {
    const workerDiag = workerPool.getDiagnostics();
    return {
      mainThreadUploadMs: lastMainThreadUploadMs,
      maxMainThreadUploadMs: uploadBudgetDefaultMs,
      queuedJobs: pendingUploadQueue.length + workerDiag.queuedJobs,
      pendingUploadCount: pendingUploadQueue.length,
      canceledJobs: canceledJobs + workerDiag.canceledJobs,
      workerMode: workerDiag.workerMode,
      activeChunks,
      cachedAssetCount: cache.size,
      totalCacheBytes,
      cacheBudgetBytes,
      noCommercialMode: noCommercial,
      noCommercialFallbacks,
      networkFetchCount,
      completedLoads,
      evictedCount,
      lruProtectedSkips,
      disposeErrorCount,
      lastDisposeError,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    while (pendingUploadQueue.length > 0) {
      const item = pendingUploadQueue.shift();
      canceledJobs += 1;
      item.reject(createAbortErr('disposed'));
    }
    for (const entry of cache.values()) {
      if (entry.data && typeof entry.data.dispose === 'function') {
        try {
          entry.data.dispose();
        } catch (err) {
          disposeErrorCount += 1;
          lastDisposeError = String(err?.message || err);
        }
      }
    }
    cache.clear();
    totalCacheBytes = 0;
    if (ownsWorker) workerPool.dispose();
  }

  return {
    requestAsset,
    processMainThreadUploadQueue,
    acquireCached,
    releaseAsset,
    evictLru,
    getAssetEntry,
    setNoCommercialMode,
    setActiveChunkCount,
    getDiagnostics,
    dispose,
  };
}
