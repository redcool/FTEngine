// AssetManager.js — L1 统一运行期资产管理器（FTEngine v0.3.0.0 · 决策 #63 Phase L3A）。
// 核心职责：
//   1. 统一资产句柄注册表 + 并发请求 Promise 去重（同 assetKey 并发 load 共享单次加载，失败不留脏缓存）；
//   2. 确定性引用计数（acquire / release）+ 按场景/区块 Tag 一键批量卸载（releaseByTag，4 轮重载+卸载显存净增 +0/+0）；
//   3. --no-commercial 优雅回退策略（可插拔 fallbackFactory，记录 fallbackCount，零未捕获网络异常）；
//   4. 接入 core/GpuResourceLifecycleContract.js 失上下文确定性原地重建总账；
//   5. 严格位于 L1 core/：零 DOM / 零 Three.js 硬依赖，严守 SPEC-ENG-KISS-001 <= 450L。

import { createManagedGpuResourceRegistry } from './GpuResourceLifecycleContract.js';
import {
  accumulateDisposeStats,
  createDisposeStatsSlot,
  disposeAssetResource,
  estimateResourceVramBytes,
  normalizeAssetTags,
} from './asset-manager/AssetResourceDisposer.js';
import { createAssetVramLruBudget } from './asset-manager/AssetVramLruBudget.js';

export const ASSET_LOAD_STATES = Object.freeze({ LOADING: 'loading', READY: 'ready', FALLBACK: 'fallback', DISPOSED: 'disposed' });
export const COMMERCIAL_MODES = Object.freeze({ COMMERCIAL: 'commercial', NO_COMMERCIAL: 'no-commercial' });

export function normalizeAssetKey(rawKey) {
  return String(rawKey ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/');
}

function resolveNoCommercialFlag(options) {
  if (options?.noCommercial === true) return true;
  const mode = String(options?.commercialMode || COMMERCIAL_MODES.COMMERCIAL).trim().toLowerCase();
  return mode === COMMERCIAL_MODES.NO_COMMERCIAL || mode === 'nocommercial' || mode === 'procedural';
}

function normalizeLoadArgs(loaderOrOptions, extraOptions) {
  if (typeof loaderOrOptions === 'function') return { ...(extraOptions || {}), loader: loaderOrOptions };
  if (loaderOrOptions && typeof loaderOrOptions === 'object') return { ...loaderOrOptions, ...(extraOptions || {}) };
  return { ...(extraOptions || {}) };
}

/**
 * 创建 FTEngine L1 统一运行期资产管理器。
 * @param {object} [options]
 */
export function createAssetManager(options = {}) {
  let isNoCommercial = resolveNoCommercialFlag(options);
  let fallbackFactory = typeof options.fallbackFactory === 'function' ? options.fallbackFactory : null;
  const defaultLoader = typeof options.defaultLoader === 'function' ? options.defaultLoader : null;
  const autoRegisterGpuHooks = options.autoRegisterGpuHooks !== false;
  const ownsGpuRegistry = !options.gpuRegistry;
  const gpuRegistry = options.gpuRegistry || createManagedGpuResourceRegistry(options.eventBus || null);

  /** @type {Map<string, object>} */
  const entries = new Map();
  /** @type {Map<string, { promise: Promise<any>, tags: Set<string>, pendingAcquires: number }>} */
  const inFlight = new Map();

  const tempDisposeSlot = createDisposeStatsSlot();
  const lifetimeDisposeTotals = createDisposeStatsSlot();
  const vramBudget = createAssetVramLruBudget({ maxVramBytes: options.maxVramBytes });
  const autoEvictOnLoad = options.autoEvictOnLoad !== false;

  let totalLoadRequests = 0;
  let dedupedRequestCount = 0;
  let actualLoaderInvocations = 0;
  let fallbackCount = 0;
  let failedCount = 0;
  let disposedEntryCount = 0;
  let disposed = false;

  function registerGpuHookForEntry(entry) {
    if (!autoRegisterGpuHooks || !gpuRegistry) return;
    const rebuildFn =
      typeof entry.rebuildInPlace === 'function'
        ? entry.rebuildInPlace
        : typeof entry.resource?.rebuildInPlace === 'function'
          ? (payload) => entry.resource.rebuildInPlace(payload)
          : null;
    if (!rebuildFn && entry.vramBytes <= 0) return;
    gpuRegistry.register(`asset:${entry.key}`, {
      rebuildInPlace: rebuildFn || undefined,
      getVramBytes: () => (entry.state === ASSET_LOAD_STATES.DISPOSED ? 0 : entry.vramBytes),
    });
    entry.gpuRegistered = true;
  }

  function finalizeEntry(key, resource, meta) {
    const vramBytes =
      typeof meta.vramBytes === 'number' && Number.isFinite(meta.vramBytes) && meta.vramBytes >= 0
        ? Math.trunc(meta.vramBytes)
        : estimateResourceVramBytes(resource);
    const entry = {
      key,
      resource,
      state: meta.isFallback ? ASSET_LOAD_STATES.FALLBACK : ASSET_LOAD_STATES.READY,
      isFallback: Boolean(meta.isFallback),
      fallbackReason: meta.fallbackReason || null,
      refCount: Math.max(0, Math.trunc(meta.initialRefCount ?? 1)),
      pinned: Boolean(meta.pinned),
      tags: new Set(normalizeAssetTags(meta.tags)),
      vramBytes,
      rebuildInPlace: typeof meta.rebuildInPlace === 'function' ? meta.rebuildInPlace : null,
      customDisposer: typeof meta.disposer === 'function' ? meta.disposer : null,
      gpuRegistered: false,
      loadedAtMs: Date.now(),
    };
    entries.set(key, entry);
    vramBudget.touch(key);
    registerGpuHookForEntry(entry);
    if (autoEvictOnLoad && Number.isFinite(vramBudget.getMaxVramBytes())) evictToBudget();
    return entry;
  }

  function evictToBudget(targetBytes = vramBudget.getMaxVramBytes()) {
    const keys = vramBudget.selectEvictionKeys(entries, targetBytes);
    let evictedNow = 0;
    for (let i = 0; i < keys.length; i += 1) {
      const targetEntry = entries.get(keys[i]);
      if (!targetEntry || targetEntry.refCount > 0 || targetEntry.pinned) continue;
      const bytes = targetEntry.vramBytes;
      disposeEntryInternal(targetEntry);
      vramBudget.recordEvicted(bytes);
      evictedNow += 1;
    }
    return { evictedCount: evictedNow, budget: vramBudget.getStats(entries) };
  }

  function disposeEntryInternal(entry, outAggregate = null) {
    if (!entry || entry.state === ASSET_LOAD_STATES.DISPOSED) return createDisposeStatsSlot();
    if (entry.gpuRegistered && gpuRegistry) {
      gpuRegistry.unregister(`asset:${entry.key}`);
      entry.gpuRegistered = false;
    }
    entries.delete(entry.key);
    vramBudget.remove(entry.key);
    entry.state = ASSET_LOAD_STATES.DISPOSED;

    let stats;
    if (entry.customDisposer) {
      entry.customDisposer(entry.resource);
      tempDisposeSlot.disposedCount = 1;
      tempDisposeSlot.geometriesDisposed = 0;
      tempDisposeSlot.materialsDisposed = 0;
      tempDisposeSlot.texturesDisposed = 0;
      tempDisposeSlot.audioDisposed = 0;
      tempDisposeSlot.customDisposed = 1;
      stats = tempDisposeSlot;
    } else {
      stats = disposeAssetResource(entry.resource, tempDisposeSlot);
    }

    entry.resource = null;
    entry.tags.clear();
    entry.refCount = 0;
    disposedEntryCount += 1;
    accumulateDisposeStats(lifetimeDisposeTotals, stats);
    if (outAggregate) accumulateDisposeStats(outAggregate, stats);
    return stats;
  }

  function resolveWithFallback(key, activeFallback, reason, error, flightRecord, opts) {
    const produce =
      typeof activeFallback === 'function'
        ? Promise.resolve(
            activeFallback(key, { reason, error, tags: Array.from(flightRecord.tags), options: opts })
          )
        : Promise.resolve({ __noCommercialPlaceholder: true, assetKey: key, reason });
    return produce.then((fallbackResource) => {
      // R1-DEF-10：异步等待期间若管理器已 disposeAll()，立即释放并严禁复活僵尸条目
      if (disposed) {
        disposeAssetResource(fallbackResource, tempDisposeSlot);
        return null;
      }
      fallbackCount += 1;
      return finalizeEntry(key, fallbackResource, {
        isFallback: true,
        fallbackReason: error?.message || reason,
        tags: flightRecord.tags,
        initialRefCount: flightRecord.pendingAcquires,
        pinned: opts.pinned,
        vramBytes: opts.vramBytes,
        rebuildInPlace: opts.rebuildInPlace,
        disposer: opts.disposer,
      }).resource;
    });
  }

  /**
   * 异步加载或复用已加载资产（并发去重，失败不留脏缓存，支持 --no-commercial 硬短路零 404）。
   */
  async function load(assetKey, loaderOrOptions = null, extraOptions = {}) {
    if (disposed) throw new Error(`AssetManager 已销毁，拒绝加载资产: ${assetKey}`);
    const key = normalizeAssetKey(assetKey);
    if (!key) throw new Error('AssetManager.load 需要非空 assetKey');

    const opts = normalizeLoadArgs(loaderOrOptions, extraOptions);
    const reqTags = normalizeAssetTags(opts.tags);
    const shouldAcquire = opts.acquire !== false;
    totalLoadRequests += 1;

    const existing = entries.get(key);
    if (existing && existing.state !== ASSET_LOAD_STATES.DISPOSED) {
      dedupedRequestCount += 1;
      vramBudget.touch(key);
      if (shouldAcquire) existing.refCount += 1;
      for (let i = 0; i < reqTags.length; i += 1) existing.tags.add(reqTags[i]);
      if (opts.pinned === true) existing.pinned = true;
      return existing.resource;
    }

    const activeFlight = inFlight.get(key);
    if (activeFlight) {
      dedupedRequestCount += 1;
      if (shouldAcquire) activeFlight.pendingAcquires += 1;
      for (let i = 0; i < reqTags.length; i += 1) activeFlight.tags.add(reqTags[i]);
      return activeFlight.promise;
    }

    const activeFallback =
      typeof opts.fallbackFactory === 'function' ? opts.fallbackFactory : fallbackFactory;
    const isCommercialAsset = opts.commercialAsset !== false;
    const loaderFn = typeof opts.loader === 'function' ? opts.loader : defaultLoader;
    const flightRecord = { promise: null, tags: new Set(reqTags), pendingAcquires: shouldAcquire ? 1 : 0 };

    const runLoad = async () => {
      try {
        // R1-DEF-10：--no-commercial 即使未传 fallbackFactory 也硬短路绝不发起商业网络请求（零 404）
        if (isNoCommercial && isCommercialAsset) {
          return await resolveWithFallback(key, activeFallback, 'no-commercial', null, flightRecord, opts);
        }
        if (!loaderFn) throw new Error(`AssetManager 未提供 loader（assetKey=${key}）`);
        actualLoaderInvocations += 1;
        const loadedResource = await loaderFn(key, opts);
        if (disposed) {
          disposeAssetResource(loadedResource, tempDisposeSlot);
          return null;
        }
        return finalizeEntry(key, loadedResource, {
          isFallback: false,
          tags: flightRecord.tags,
          initialRefCount: flightRecord.pendingAcquires,
          pinned: opts.pinned,
          vramBytes: opts.vramBytes,
          rebuildInPlace: opts.rebuildInPlace,
          disposer: opts.disposer,
        }).resource;
      } catch (err) {
        if (activeFallback && opts.fallbackOnError !== false) {
          return await resolveWithFallback(key, activeFallback, 'loader-error', err, flightRecord, opts);
        }
        failedCount += 1;
        throw err;
      } finally {
        inFlight.delete(key);
      }
    };

    flightRecord.promise = runLoad();
    inFlight.set(key, flightRecord);
    return flightRecord.promise;
  }

  function register(assetKey, resource, opts = {}) {
    if (disposed) return null;
    const key = normalizeAssetKey(assetKey);
    if (!key) throw new Error('AssetManager.register 需要非空 assetKey');
    const existing = entries.get(key);
    if (existing) disposeEntryInternal(existing);
    return finalizeEntry(key, resource, {
      isFallback: Boolean(opts.isFallback),
      fallbackReason: opts.fallbackReason || null,
      tags: opts.tags,
      initialRefCount: opts.refCount ?? 1,
      pinned: opts.pinned,
      vramBytes: opts.vramBytes,
      rebuildInPlace: opts.rebuildInPlace,
      disposer: opts.disposer,
    }).resource;
  }

  function acquire(assetKey, opts = {}) {
    const entry = entries.get(normalizeAssetKey(assetKey));
    if (!entry || entry.state === ASSET_LOAD_STATES.DISPOSED) return null;
    entry.refCount += 1;
    vramBudget.touch(entry.key);
    const extraTags = normalizeAssetTags(opts.tags);
    for (let i = 0; i < extraTags.length; i += 1) entry.tags.add(extraTags[i]);
    return entry.resource;
  }

  function release(assetKey, opts = {}) {
    const entry = entries.get(normalizeAssetKey(assetKey));
    if (!entry || entry.state === ASSET_LOAD_STATES.DISPOSED) {
      return { released: false, disposed: false, refCount: 0, disposeStats: createDisposeStatsSlot() };
    }
    const decrement = Math.max(1, Math.trunc(Number(opts.count) || 1));
    entry.refCount = Math.max(0, entry.refCount - decrement);
    const shouldDispose =
      (entry.refCount === 0 || opts.force === true) &&
      (!entry.pinned || opts.force === true) &&
      opts.keepCached !== true;
    if (!shouldDispose) {
      if (entry.refCount === 0 && autoEvictOnLoad && Number.isFinite(vramBudget.getMaxVramBytes())) evictToBudget();
      return { released: true, disposed: false, refCount: entry.refCount, disposeStats: createDisposeStatsSlot() };
    }
    const aggregate = createDisposeStatsSlot();
    disposeEntryInternal(entry, aggregate);
    return { released: true, disposed: true, refCount: 0, disposeStats: aggregate };
  }

  function addTags(assetKey, tags) {
    const entry = entries.get(String(assetKey || ''));
    if (!entry) return false;
    const normalized = normalizeAssetTags(tags);
    for (let i = 0; i < normalized.length; i += 1) entry.tags.add(normalized[i]);
    return true;
  }

  function getKeysByTag(tag) {
    const target = String(tag || '').trim();
    if (!target) return [];
    const matched = [];
    for (const entry of entries.values()) {
      if (entry.tags.has(target)) matched.push(entry.key);
    }
    return matched;
  }

  /**
   * 按场景/区块 Tag 一键批量卸载资产（引用计数归零即深度 dispose，严保 4 轮重载+卸载显存净增 +0/+0）。
   */
  function releaseByTag(tag, opts = {}) {
    const target = String(tag || '').trim();
    const aggregate = createDisposeStatsSlot();
    const keys = getKeysByTag(target);
    let disposedCountNow = 0;
    let retainedCountNow = 0;
    for (let i = 0; i < keys.length; i += 1) {
      const entry = entries.get(keys[i]);
      if (!entry) continue;
      entry.tags.delete(target);
      entry.refCount = Math.max(0, entry.refCount - 1);
      const mustDispose =
        ((entry.refCount === 0 && entry.tags.size === 0) || opts.force === true) &&
        (!entry.pinned || opts.force === true);
      if (mustDispose) {
        disposeEntryInternal(entry, aggregate);
        disposedCountNow += 1;
      } else {
        retainedCountNow += 1;
      }
    }
    return {
      tag: target,
      matchedCount: keys.length,
      disposedEntryCount: disposedCountNow,
      retainedEntryCount: retainedCountNow,
      ...aggregate,
      activeEntryCount: entries.size,
    };
  }

  async function preloadBatch(items = [], { concurrency = 4, onProgress = null } = {}) {
    const list = Array.isArray(items) ? items : [];
    const total = list.length;
    if (total === 0) return [];
    const limit = Math.max(1, Math.min(total, Math.trunc(Number(concurrency) || 4)));
    const results = new Array(total);
    let nextIdx = 0;
    let completed = 0;

    async function worker() {
      while (nextIdx < total) {
        const idx = nextIdx++;
        const item = list[idx];
        const key = typeof item === 'string' ? item : item.assetKey || item.key;
        results[idx] = typeof item === 'string' ? await load(item) : await load(key, item.loader || null, item);
        completed += 1;
        if (typeof onProgress === 'function') {
          try {
            onProgress({ completed, total, assetKey: normalizeAssetKey(key), ratio: completed / total });
          } catch (progressErr) {
            if (typeof options.onProgressError === 'function') options.onProgressError(progressErr);
          }
        }
      }
    }

    const workers = [];
    for (let i = 0; i < limit; i += 1) workers.push(worker());
    await Promise.all(workers);
    return results;
  }

  function onContextRestored(payload = null) {
    return gpuRegistry
      ? gpuRegistry.restoreAll(payload)
      : { restoredCount: 0, geometriesDelta: 0, texturesDelta: 0, totalVramBytes: 0 };
  }

  function getHandle(assetKey) {
    const entry = entries.get(String(assetKey || ''));
    if (!entry) return null;
    return {
      key: entry.key,
      state: entry.state,
      isFallback: entry.isFallback,
      fallbackReason: entry.fallbackReason,
      refCount: entry.refCount,
      pinned: entry.pinned,
      tags: Array.from(entry.tags),
      vramBytes: entry.vramBytes,
      gpuRegistered: entry.gpuRegistered,
    };
  }

  function getDiagnostics() {
    let totalActiveVramBytes = 0;
    for (const entry of entries.values()) totalActiveVramBytes += entry.vramBytes;
    return {
      commercialMode: isNoCommercial ? COMMERCIAL_MODES.NO_COMMERCIAL : COMMERCIAL_MODES.COMMERCIAL,
      activeEntryCount: entries.size, inFlightCount: inFlight.size,
      totalLoadRequests, dedupedRequestCount, actualLoaderInvocations, fallbackCount, failedCount, disposedEntryCount,
      totalActiveVramBytes, vramBudget: vramBudget.getStats(entries),
      lifetimeDisposeTotals: { ...lifetimeDisposeTotals },
      gpuRegistry: gpuRegistry ? gpuRegistry.getDiagnostics() : null, disposed,
    };
  }

  function disposeAll() {
    if (disposed) return createDisposeStatsSlot();
    const aggregate = createDisposeStatsSlot();
    for (const entry of Array.from(entries.values())) disposeEntryInternal(entry, aggregate);
    inFlight.clear();
    vramBudget.clear();
    if (ownsGpuRegistry && gpuRegistry) gpuRegistry.disposeAll();
    disposed = true;
    return aggregate;
  }

  return {
    load, register, acquire, release, addTags, getKeysByTag, releaseByTag, preloadBatch, onContextRestored,
    evictToBudget, setMaxVramBytes: (b) => { vramBudget.setMaxVramBytes(b); if (autoEvictOnLoad && Number.isFinite(vramBudget.getMaxVramBytes())) evictToBudget(); },
    getVramBudgetStats: () => vramBudget.getStats(entries),
    setCommercialMode: (mode) => { isNoCommercial = resolveNoCommercialFlag({ commercialMode: mode }); },
    setFallbackFactory: (fn) => { fallbackFactory = typeof fn === 'function' ? fn : null; },
    has: (key) => entries.has(normalizeAssetKey(key)),
    get: (key) => { const k = normalizeAssetKey(key); const e = entries.get(k); if (e) vramBudget.touch(k); return e?.resource ?? null; },
    getHandle: (key) => getHandle(normalizeAssetKey(key)),
    getStats: getDiagnostics, getDiagnostics, disposeAll, dispose: disposeAll,
  };
}
