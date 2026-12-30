// FtAsyncAssetLoader.js — 独立异步流式加载外观（6策略+Worker池+JobSystem批处理+512MB IDB热缓存+1.5ms上传闸门，L1 <=280L）。

import { FT_ASYNC_PRIORITIES, BUILTIN_ASYNC_STRATEGIES, createStrategyChain, createDefaultCameraStreamingStrategies, compareAsyncTasks } from './FtAsyncLoadStrategies.js';
import { createFtAsyncWorkerPool } from './FtAsyncWorkerPool.js';
import { createFtFrameBudgetQueue } from './FtFrameBudgetQueue.js';
import { buildAsyncCacheKey, computeRetryDelayMs, createFtAsyncLoadCache } from './FtAsyncLoadCache.js';
import { FT_IDB_DEFAULT_MAX_BYTES, buildPersistentCacheKey, createFtIndexedDbCacheStore } from './FtIndexedDbCacheStore.js';
import { createFtAsyncJobBatchBridge } from './FtAsyncJobBatchBridge.js';

const makeAbortErr = (reason = 'canceled') => { const e = new Error(`FtAsyncAssetLoader aborted: ${reason}`); e.name = 'AbortError'; e.aborted = true; return e; };
const attachHandle = (promise, extra) => Object.assign(promise, extra);

/** 创建 FTEngine 独立核心异步流式加载器（严守 L1 零 DOM / 零 Three / 4 轮 dispose +0/+0）。 */
export function createFtAsyncAssetLoader({
  concurrency = 2, forceWorkerFallback = false, workerFactory = null, fetchImpl = null, createImageBitmapImpl = null, baseUrl = '',
  strategy = null, uploadBudgetMs = 1.5, maxUploadBytesPerFrame = 4 * 1024 * 1024, nowMs = null,
  maxCacheBytes = 64 * 1024 * 1024, noCommercialMode = false, maxRetries = 1, retryBaseDelayMs = 80,
  enableIndexedDbCache = true, indexedDbMaxBytes = FT_IDB_DEFAULT_MAX_BYTES, indexedDbName = undefined,
  indexedDbSchemaVersion = 1, indexedDbFactory = undefined, indexedDbStore = null, enableIndexedDbMemoryFallback = false,
  jobSystem = null, enableJobBatchBridge = true, jobBatchOptions = null,
  loadingChannel = null, loadingTaskId = 'async_assets', loadingLabel = '流式资产加载', autoCompleteLoadingChannel = false, onTaskStateChange = null,
} = {}) {
  const pool = createFtAsyncWorkerPool({ concurrency, forceFallback: forceWorkerFallback, workerFactory, fetchImpl, createImageBitmapImpl, baseUrl });
  const uploadQueue = createFtFrameBudgetQueue({ budgetMs: uploadBudgetMs, maxBytesPerFrame: maxUploadBytesPerFrame, ...(typeof nowMs === 'function' ? { nowMs } : {}) });
  const cache = createFtAsyncLoadCache({ maxBytes: maxCacheBytes, noCommercialMode });
  const ownsIdbStore = !indexedDbStore && Boolean(enableIndexedDbCache);
  const idbStore = indexedDbStore || (enableIndexedDbCache ? createFtIndexedDbCacheStore({
    ...(indexedDbName ? { dbName: indexedDbName } : {}), schemaVersion: indexedDbSchemaVersion, maxPersistentBytes: indexedDbMaxBytes,
    ...(indexedDbFactory !== undefined ? { indexedDbFactory } : {}), enableMemoryFallback: enableIndexedDbMemoryFallback,
  }) : null);
  const jobBridge = enableJobBatchBridge ? createFtAsyncJobBatchBridge({ jobSystem, forceMainThreadFallback: forceWorkerFallback, ...(jobBatchOptions || {}) }) : null;

  let activeStrategy = resolveStrategy(strategy);
  const cameraState = { eye: [0, 0, 0], forward: [0, 0, -1], velocity: [0, 0, 0], fovDeg: 60, hasPersistentCacheKey: (k) => Boolean(idbStore?.hasKnownKey?.(k)) };
  const pendingTasks = [], activeRecords = new Map(), retryTimers = new Set(), pendingIdbWrites = new Set();
  const maxInflight = Math.max(1, pool.getStats().concurrency);
  let seqCounter = 1, sessionTotal = 0, sessionDone = 0, completedCount = 0, canceledCount = 0, stalePrefetchCanceled = 0, failedCount = 0;
  let networkFetches = 0, totalBytesLoaded = 0, startTimeMs = Date.now(), batchDepth = 0, disposed = false;

  function resolveStrategy(spec) {
    if (!spec) return createDefaultCameraStreamingStrategies();
    if (typeof spec === 'string') return createStrategyChain([BUILTIN_ASYNC_STRATEGIES[spec] || createDefaultCameraStreamingStrategies()], { name: spec });
    if (Array.isArray(spec)) return createStrategyChain(spec, { name: 'custom_chain' });
    return typeof spec.score === 'function' ? spec : createDefaultCameraStreamingStrategies();
  }
  function emitState(id, state, meta = {}) {
    if (typeof onTaskStateChange === 'function') { try { onTaskStateChange({ id, state, ...meta }); } catch (err) { console.debug?.('[FtAsyncAssetLoader] stateCb:', err?.message || err); } }
  }
  function syncChannel(lastLabel = '') {
    if (!loadingChannel || typeof loadingChannel.updateSubTask !== 'function' || loadingChannel.isDisposed) return;
    const rem = Math.max(0, sessionTotal - sessionDone);
    const mbps = (totalBytesLoaded / (1024 * 1024) / Math.max(0.05, (Date.now() - startTimeMs) / 1000)).toFixed(2);
    loadingChannel.updateSubTask(loadingTaskId, {
      label: loadingLabel, done: sessionDone, total: sessionTotal, stage: 3,
      status: sessionTotal > 0 && sessionDone >= sessionTotal ? 'done' : 'running',
      message: rem > 0 ? `${lastLabel || loadingLabel} · 剩余 ${rem} 项 (${mbps} MB/s)` : `${loadingLabel} 就绪 (${mbps} MB/s)`,
    });
    if (autoCompleteLoadingChannel && sessionTotal > 0 && sessionDone >= sessionTotal) loadingChannel.complete(`${loadingLabel} 全部就绪`);
  }
  function rescorePending() {
    for (let i = 0; i < pendingTasks.length; i += 1) pendingTasks[i].score = activeStrategy.score(pendingTasks[i], cameraState);
    pendingTasks.sort((a, b) => compareAsyncTasks(a, b, Boolean(activeStrategy.ignorePriorityBuckets)));
  }
  const trackIdbWrite = (p) => { pendingIdbWrites.add(p); p.finally(() => pendingIdbWrites.delete(p)); return p; };

  function settleRecord(rec, ok, valueOrErr) {
    if (rec.settled) return;
    rec.settled = true; activeRecords.delete(rec.id); cache.deleteInflight(rec.cacheKey);
    const waiters = Array.from(rec.waiters); rec.waiters.clear(); sessionDone += 1;
    if (ok) {
      completedCount += 1; totalBytesLoaded += Number(valueOrErr?.byteLength || rec.byteLength || 0);
      emitState(rec.id, 'ready', { cacheKey: rec.cacheKey, tag: rec.tag, byteLength: valueOrErr?.byteLength || 0, fromIndexedDb: rec.fromIndexedDb });
      syncChannel(rec.label || rec.id);
      for (const w of waiters) if (!w.canceled) w.resolve(valueOrErr);
    } else {
      const isAbort = Boolean(valueOrErr?.aborted || valueOrErr?.name === 'AbortError');
      if (isAbort) canceledCount += 1; else failedCount += 1;
      emitState(rec.id, isAbort ? 'canceled' : 'failed', { cacheKey: rec.cacheKey, tag: rec.tag, error: String(valueOrErr?.message || valueOrErr) });
      syncChannel(rec.label || rec.id);
      for (const w of waiters) if (!w.canceled) w.reject(valueOrErr);
    }
    dispatchPending();
  }

  function runRecordPipeline(rec) {
    if (rec.settled || disposed) return;
    rec.stage = 'worker'; emitState(rec.id, 'decoding', { cacheKey: rec.cacheKey, tag: rec.tag });
    const runAttempt = async (attempt) => {
      if (rec.settled || rec.controller.signal.aborted || disposed) { settleRecord(rec, false, makeAbortErr('canceled')); return; }
      let effectiveTask = rec.workerTask;
      const useIdb = Boolean(idbStore && idbStore.isEnabled() && !rec.req.bypassCache && !rec.req.bypassIndexedDb && !rec.workerTask.rawBytes && rec.persistentKey);
      if (attempt === 0 && useIdb) {
        const idbHit = await idbStore.get(rec.persistentKey, { etag: rec.req.etag || '' });
        if (rec.settled || rec.controller.signal.aborted || disposed) { settleRecord(rec, false, makeAbortErr('canceled-idb')); return; }
        if (idbHit?.buffer instanceof ArrayBuffer) { rec.fromIndexedDb = true; effectiveTask = { ...rec.workerTask, rawBytes: idbHit.buffer.slice(0) }; }
      }
      if (!rec.fromIndexedDb && !effectiveTask.rawBytes && effectiveTask.url) networkFetches += 1;
      const submitted = pool.submit(effectiveTask, { signal: rec.controller.signal });
      rec.workerJob = submitted;
      submitted.promise.then(async (decoded) => {
        if (rec.settled || rec.controller.signal.aborted || disposed) { decoded?.imageBitmap?.close?.(); settleRecord(rec, false, makeAbortErr('canceled-post-decode')); return; }
        rec.byteLength = Number(decoded?.byteLength || 0);
        if (useIdb && !rec.fromIndexedDb && decoded?.buffer instanceof ArrayBuffer && decoded.buffer.byteLength > 0) {
          const wp = trackIdbWrite(idbStore.put(rec.persistentKey, decoded.buffer, { decodeType: rec.decodeType, etag: rec.req.etag || '' }));
          if (rec.req.awaitPersistentWrite) await wp;
        }
        if (jobBridge && rec.req.useJobBatch && decoded?.buffer instanceof ArrayBuffer) decoded.jobBatchMeta = await jobBridge.processDecodedAsset(decoded, rec.req);
        if (rec.fromIndexedDb && decoded && typeof decoded === 'object') decoded.fromIndexedDb = true;
        const finalize = (payload) => {
          if (rec.settled || rec.controller.signal.aborted || disposed) { payload?.imageBitmap?.close?.(); settleRecord(rec, false, makeAbortErr('canceled-post-upload')); return; }
          if (!rec.req.bypassCache) cache.set(rec.cacheKey, payload, { byteLength: rec.byteLength, pinned: Boolean(rec.req.pinned), onEvict: rec.req.onEvict });
          settleRecord(rec, true, payload);
        };
        if (typeof rec.req.onUpload === 'function') {
          rec.stage = 'upload'; emitState(rec.id, 'uploading', { cacheKey: rec.cacheKey, tag: rec.tag, byteLength: rec.byteLength, fromIndexedDb: rec.fromIndexedDb });
          uploadQueue.enqueue({
            id: rec.id, priority: rec.priority, score: rec.score, byteLength: rec.byteLength,
            estimatedMs: Number(rec.req.estimatedUploadMs || 0), signal: rec.controller.signal, uploadFn: () => rec.req.onUpload(decoded, rec.req),
          }).then((up) => finalize(up !== undefined ? up : decoded), (err) => { decoded?.imageBitmap?.close?.(); settleRecord(rec, false, err); });
        } else finalize(decoded);
      }, (err) => {
        const isAbort = Boolean(err?.aborted || err?.name === 'AbortError' || rec.controller.signal.aborted);
        if (isAbort || Number(err?.status) === 404 || attempt >= maxRetries || disposed) { settleRecord(rec, false, err); return; }
        const tid = setTimeout(() => { retryTimers.delete(tid); runAttempt(attempt + 1); }, computeRetryDelayMs(attempt, retryBaseDelayMs));
        retryTimers.add(tid);
      });
    };
    runAttempt(0);
  }

  function dispatchPending() {
    if (disposed || batchDepth > 0) return;
    let running = 0;
    for (const r of activeRecords.values()) if (r.stage === 'worker') running += 1;
    while (running < maxInflight && pendingTasks.length > 0) {
      const rec = pendingTasks.shift();
      if (!rec.settled && !rec.controller.signal.aborted) { running += 1; runRecordPipeline(rec); }
    }
  }

  function cancelRecord(rec, reason = 'canceled') {
    if (!rec || rec.settled) return false;
    const pIdx = pendingTasks.indexOf(rec);
    if (pIdx >= 0) pendingTasks.splice(pIdx, 1);
    rec.controller.abort(); rec.workerJob?.cancel?.(); uploadQueue.cancel(rec.id);
    settleRecord(rec, false, makeAbortErr(reason));
    return true;
  }

  function enqueue(req = {}) {
    if (disposed) return attachHandle(Promise.reject(new Error('FtAsyncAssetLoader is disposed')), { taskId: '', cacheKey: '', cancel: () => false });
    const seq = seqCounter++, id = String(req.id || `asset_${seq}`), cacheKey = buildAsyncCacheKey(req), persistentKey = buildPersistentCacheKey(req);
    const priority = Math.max(0, Math.min(3, Math.trunc(Number(req.priority ?? FT_ASYNC_PRIORITIES.NORMAL))));

    if (!req.bypassCache) {
      const hit = cache.get(cacheKey);
      if (hit) { emitState(id, 'ready', { cacheKey, fromCache: true, tag: req.tag || '' }); return attachHandle(Promise.resolve(hit.value), { taskId: id, cacheKey, cancel: () => false }); }
    }
    const ncVal = cache.resolveNoCommercialFallback(req);
    if (ncVal) {
      if (!req.bypassCache) cache.set(cacheKey, ncVal, { byteLength: ncVal.byteLength || 64, pinned: Boolean(req.pinned) });
      emitState(id, 'ready', { cacheKey, usedProceduralFallback: true, tag: req.tag || '' });
      return attachHandle(Promise.resolve(ncVal), { taskId: id, cacheKey, cancel: () => false });
    }
    const existing = cache.getInflight(cacheKey);
    if (existing && !existing.settled) {
      const newScore = activeStrategy.score({ ...req, seq, priority, cacheKey, persistentKey }, cameraState);
      const elevated = priority < existing.priority || (priority === existing.priority && newScore > existing.score);
      if (elevated) { existing.priority = Math.min(existing.priority, priority); existing.score = Math.max(existing.score, newScore); rescorePending(); uploadQueue.reprioritize(existing.id, existing.priority, existing.score); }
      cache.recordDedup(elevated);
      let waiter;
      const p = new Promise((resolve, reject) => { waiter = { resolve, reject, canceled: false }; existing.waiters.add(waiter); });
      return attachHandle(p, {
        taskId: existing.id, cacheKey,
        cancel: () => {
          if (waiter.canceled || existing.settled) return false;
          waiter.canceled = true; existing.waiters.delete(waiter); waiter.reject(makeAbortErr('waiter-canceled'));
          if (existing.waiters.size === 0) cancelRecord(existing, 'all-waiters-canceled');
          return true;
        },
      });
    }

    const controller = new AbortController();
    const rec = {
      id, seq, cacheKey, persistentKey, priority, tag: String(req.tag || ''), label: String(req.label || id),
      boundsCenter: req.boundsCenter || null, boundsRadius: req.boundsRadius || 1,
      isVmCluster: Boolean(req.isVmCluster || req.decodeType === 'ftvm_cluster'), lodLevel: req.lodLevel ?? 0,
      neighborCluster: Boolean(req.neighborCluster), tier: req.tier || 'active', decodeType: req.decodeType || 'arraybuffer',
      bypassIndexedDb: Boolean(req.bypassIndexedDb), preferPersistentCache: req.preferPersistentCache, fromIndexedDb: false,
      score: 0, stage: 'queued', byteLength: 0, req, controller, workerJob: null, settled: false, waiters: new Set(),
      workerTask: { url: req.url || '', decodeType: req.decodeType || 'arraybuffer', range: req.range || null, headers: req.headers || null, rawBytes: req.rawBytes || null, mimeType: req.mimeType || 'image/png', bitmapOptions: req.bitmapOptions || null, strictMagic: Boolean(req.strictMagic) },
    };
    rec.score = activeStrategy.score(rec, cameraState);
    if (sessionTotal === sessionDone) startTimeMs = Date.now();
    sessionTotal += 1;
    let waiter;
    const p = new Promise((resolve, reject) => { waiter = { resolve, reject, canceled: false }; rec.waiters.add(waiter); });
    activeRecords.set(id, rec); cache.registerInflight(cacheKey, rec); pendingTasks.push(rec);
    rescorePending(); emitState(id, 'queued', { cacheKey, tag: rec.tag, priority: rec.priority, score: rec.score }); syncChannel(rec.label); dispatchPending();
    return attachHandle(p, { taskId: id, cacheKey, cancel: () => cancelRecord(rec, 'canceled') });
  }

  function enqueueBatch(reqs = []) {
    batchDepth += 1; let h = [];
    try { h = (Array.isArray(reqs) ? reqs : []).map((r) => enqueue(r)); } finally { batchDepth = Math.max(0, batchDepth - 1); dispatchPending(); }
    return attachHandle(Promise.all(h), { tasks: h, cancelAll: () => h.map((x) => x.cancel()) });
  }
  function prefetchVmClusters(reqs = []) {
    batchDepth += 1; let h = [];
    try { h = (Array.isArray(reqs) ? reqs : []).map((r, i) => enqueue({ priority: FT_ASYNC_PRIORITIES.PREFETCH, decodeType: 'ftvm_cluster', isVmCluster: true, tag: r.tag || 'vm_cluster_prefetch', id: r.id || `vm_cluster_${i}_${seqCounter}`, ...r })); }
    finally { batchDepth = Math.max(0, batchDepth - 1); dispatchPending(); }
    return attachHandle(Promise.allSettled(h), { tasks: h, cancelAll: () => h.map((x) => x.cancel()) });
  }

  function updateCameraState({ eye, forward, velocity, fovDeg } = {}) {
    if (Array.isArray(eye)) cameraState.eye = [Number(eye[0]) || 0, Number(eye[1]) || 0, Number(eye[2]) || 0];
    if (Array.isArray(forward)) cameraState.forward = [Number(forward[0]) || 0, Number(forward[1]) || 0, Number(forward[2]) || -1];
    if (Array.isArray(velocity)) cameraState.velocity = [Number(velocity[0]) || 0, Number(velocity[1]) || 0, Number(velocity[2]) || 0];
    if (Number.isFinite(Number(fovDeg))) cameraState.fovDeg = Number(fovDeg);
    let staleCanceled = 0;
    if (typeof activeStrategy.shouldCancelStalePrefetch === 'function') {
      for (const rec of Array.from(activeRecords.values())) {
        if (!rec.settled && activeStrategy.shouldCancelStalePrefetch(rec, cameraState) && cancelRecord(rec, 'stale-prefetch')) { stalePrefetchCanceled += 1; staleCanceled += 1; }
      }
    }
    rescorePending();
    for (const rec of activeRecords.values()) if (rec.stage === 'upload') { rec.score = activeStrategy.score(rec, cameraState); uploadQueue.reprioritize(rec.id, rec.priority, rec.score); }
    return { pendingCount: pendingTasks.length, staleCanceled };
  }

  function cancel(idOrTag) {
    const targets = new Set(Array.isArray(idOrTag) ? idOrTag.map(String) : [String(idOrTag || '')]);
    let count = 0;
    for (const rec of Array.from(activeRecords.values())) if ((targets.has(rec.id) || (rec.tag && targets.has(rec.tag)) || targets.has(rec.cacheKey)) && cancelRecord(rec, 'canceled')) count += 1;
    return count;
  }

  function getTelemetry() {
    const elapsedSec = Math.max(0.001, (Date.now() - startTimeMs) / 1000);
    return {
      strategyId: activeStrategy.id || 'custom', queuedCount: pendingTasks.length, activeCount: activeRecords.size,
      completedCount, canceledCount, stalePrefetchCanceled, failedCount, networkFetches, sessionTotal, sessionDone,
      totalBytesLoaded, bytesPerSec: Math.round(totalBytesLoaded / elapsedSec),
      cameraState: { eye: [...cameraState.eye], forward: [...cameraState.forward], velocity: [...cameraState.velocity], fovDeg: cameraState.fovDeg },
      workerPool: pool.getStats(), uploadQueue: uploadQueue.getStats(), cache: cache.getStats(),
      indexedDb: idbStore ? idbStore.getPersistentStats() : null, jobSystem: jobBridge ? jobBridge.getTelemetry() : null, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const tid of retryTimers) clearTimeout(tid);
    retryTimers.clear();
    for (const rec of Array.from(activeRecords.values())) cancelRecord(rec, 'disposed');
    pendingTasks.length = 0; activeRecords.clear();
    pool.dispose(); uploadQueue.dispose(); cache.dispose(); jobBridge?.dispose?.();
    if (ownsIdbStore) idbStore?.dispose?.();
  }

  return {
    enqueue, enqueueBatch, prefetchVmClusters, updateCameraState, cancel,
    pumpMainThreadUploads: (budgetMs, maxBytes) => uploadQueue.pump(budgetMs, maxBytes),
    setStrategy: (s) => { activeStrategy = resolveStrategy(s); rescorePending(); return activeStrategy.id || 'custom'; },
    getStrategyId: () => activeStrategy.id || 'custom', setUploadBudget: (opts) => uploadQueue.setBudget(opts),
    setNoCommercialMode: (v) => cache.setNoCommercialMode(v), clearCache: () => cache.clear(),
    setIndexedDbEnabled: (v) => (idbStore ? idbStore.setEnabled(v) : false),
    clearPersistentCache: () => (idbStore ? idbStore.clearPersistentCache() : Promise.resolve(false)),
    flushPersistentWrites: () => Promise.allSettled(Array.from(pendingIdbWrites)),
    resetNetworkFetchCounter: () => { networkFetches = 0; idbStore?.resetSessionCounters?.(); },
    processJobBatch: (items, opts) => (jobBridge ? jobBridge.dispatchChunkBatch(items, opts) : Promise.resolve({ results: [], batchCount: 0, chunkCount: 0, elapsedMs: 0 })),
    getCache: () => cache, getIndexedDbStore: () => idbStore, getJobBridge: () => jobBridge,
    getUploadQueue: () => uploadQueue, getWorkerPool: () => pool, getTelemetry, dispose,
  };
}
