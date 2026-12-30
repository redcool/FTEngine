// FtAsyncLoadCache.js — 在途请求去重/提权 + 有界字节 LRU 缓存（自动 close ImageBitmap）+ 指数退避 + --no-commercial 零 404（L1，<=180L）。

const COMMERCIAL_PATH_RE = /(?:^|\/)(?:shared-assets|SharedAssets|commercial|synty)\//i;

/** 规范化唯一缓存键（URL + HTTP Range 分片或显式 cacheKey）。 */
export function buildAsyncCacheKey(req = {}) {
  if (req.cacheKey) return String(req.cacheKey);
  const url = String(req.url || req.id || '');
  if (req.range && Number.isFinite(Number(req.range.start))) {
    const s = Math.max(0, Math.trunc(Number(req.range.start)));
    const e = Number.isFinite(Number(req.range.end)) ? Math.max(s, Math.trunc(Number(req.range.end))) : 'end';
    return `${url}#bytes=${s}-${e}`;
  }
  return url;
}

/** 判断请求是否指向商业资产路径。 */
export function isCommercialAssetRequest(req = {}) {
  if (req?.isCommercial === true) return true;
  return COMMERCIAL_PATH_RE.test(String(req?.url || ''));
}

/** 计算指数退避重试延迟（ms）。 */
export function computeRetryDelayMs(attempt, baseDelayMs = 120, maxDelayMs = 2400) {
  const n = Math.max(0, Math.trunc(Number(attempt) || 0));
  return Math.min(maxDelayMs, Math.round(baseDelayMs * (2 ** n)));
}

function disposeCachedPayload(entry) {
  if (!entry) return;
  try {
    if (typeof entry.onEvict === 'function') entry.onEvict(entry.value, entry.key);
    entry.value?.imageBitmap?.close?.();
    if (typeof entry.value?.close === 'function') entry.value.close();
    if (typeof entry.value?.dispose === 'function') entry.value.dispose();
  } catch (err) {
    console.debug?.('[FtAsyncLoadCache] dispose payload:', err?.message || err);
  }
}

/** 创建带在途去重/提权、有界内存 LRU 自动回收与 --no-commercial 零 404 回退的异步加载缓存。 */
export function createFtAsyncLoadCache({
  maxBytes = 64 * 1024 * 1024,
  noCommercialMode = false,
} = {}) {
  let maxBudgetBytes = Math.max(1024, Math.trunc(Number(maxBytes) || (64 * 1024 * 1024)));
  let noCommercial = Boolean(noCommercialMode);
  const cache = new Map();     // key -> { key, value, byteLength, refCount, onEvict }
  const inflight = new Map();  // key -> { key, task, waiters: Set, controller }

  let totalBytes = 0;
  let hits = 0;
  let misses = 0;
  let dedupHits = 0;
  let priorityElevations = 0;
  let evictions = 0;
  let closedBitmapCount = 0;
  let noCommercialFallbacks = 0;

  function touchLru(key, entry) {
    cache.delete(key);
    cache.set(key, entry);
  }

  function evictUntilWithinBudget(limit = maxBudgetBytes) {
    let evictedNow = 0;
    if (totalBytes <= limit) return 0;
    for (const [k, entry] of Array.from(cache.entries())) {
      if (totalBytes <= limit) break;
      if (entry.refCount > 0) continue;
      cache.delete(k);
      totalBytes = Math.max(0, totalBytes - entry.byteLength);
      if (entry.value?.imageBitmap && typeof entry.value.imageBitmap.close === 'function') closedBitmapCount += 1;
      disposeCachedPayload(entry);
      evictions += 1;
      evictedNow += 1;
    }
    return evictedNow;
  }

  function get(key) {
    const entry = cache.get(String(key));
    if (!entry) { misses += 1; return null; }
    hits += 1;
    touchLru(entry.key, entry);
    return entry;
  }

  function set(key, value, { byteLength = 0, pinned = false, onEvict = null } = {}) {
    const k = String(key);
    const bytes = Math.max(1, Math.trunc(Number(byteLength) || Number(value?.byteLength) || 64));
    const prev = cache.get(k);
    if (prev) {
      totalBytes = Math.max(0, totalBytes - prev.byteLength);
      if (prev.value !== value) {
        if (prev.value?.imageBitmap && typeof prev.value.imageBitmap.close === 'function') closedBitmapCount += 1;
        disposeCachedPayload(prev);
      }
      cache.delete(k);
    }
    const entry = { key: k, value, byteLength: bytes, refCount: pinned ? 1 : 0, onEvict };
    cache.set(k, entry);
    totalBytes += bytes;
    evictUntilWithinBudget(maxBudgetBytes);
    return entry;
  }

  function pin(key) { const e = cache.get(String(key)); if (!e) return false; e.refCount += 1; return true; }
  function unpin(key) { const e = cache.get(String(key)); if (!e) return false; e.refCount = Math.max(0, e.refCount - 1); return true; }

  function getInflight(key) { return inflight.get(String(key)) || null; }
  function registerInflight(key, record) { inflight.set(String(key), record); }
  function deleteInflight(key) { inflight.delete(String(key)); }
  function recordDedup(elevated = false) { dedupHits += 1; if (elevated) priorityElevations += 1; }

  /** 若启用 --no-commercial 且命中商业路径，直接产出零 404 程序化回退载荷。 */
  function resolveNoCommercialFallback(req) {
    if (!noCommercial || !isCommercialAssetRequest(req)) return null;
    noCommercialFallbacks += 1;
    const data = typeof req.proceduralFallbackFactory === 'function'
      ? req.proceduralFallbackFactory(req)
      : { kind: req.decodeType || 'procedural_fallback', url: req.url || '', usedProceduralFallback: true, networkFetched: false, byteLength: 64 };
    const value = (data && typeof data === 'object')
      ? { ...data, usedProceduralFallback: true, networkFetched: false }
      : { data, usedProceduralFallback: true, networkFetched: false, byteLength: 64 };
    return value;
  }

  function clear() {
    for (const entry of cache.values()) {
      if (entry.value?.imageBitmap && typeof entry.value.imageBitmap.close === 'function') closedBitmapCount += 1;
      disposeCachedPayload(entry);
    }
    cache.clear();
    inflight.clear();
    totalBytes = 0;
  }

  function getStats() {
    const totalLookups = hits + misses;
    return {
      entryCount: cache.size, inflightCount: inflight.size,
      totalBytes, maxBytes: maxBudgetBytes,
      hits, misses, hitRate: totalLookups > 0 ? Number((hits / totalLookups).toFixed(4)) : 0,
      dedupHits, priorityElevations, evictions, closedBitmapCount,
      noCommercialMode: noCommercial, noCommercialFallbacks,
    };
  }

  return {
    get, set, has: (k) => cache.has(String(k)), pin, unpin, evictUntilWithinBudget,
    getInflight, registerInflight, deleteInflight, recordDedup,
    resolveNoCommercialFallback,
    setNoCommercialMode: (v) => { noCommercial = Boolean(v); },
    setMaxBytes: (b) => { maxBudgetBytes = Math.max(1024, Math.trunc(Number(b) || maxBudgetBytes)); return evictUntilWithinBudget(maxBudgetBytes); },
    clear, getStats, dispose: clear,
  };
}
