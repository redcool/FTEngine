// FtRuntimeObjectPool.js — 面向高频弹道/VFX/敌人/拾取物的零 GC 通用运行时对象池与注册表（Double-Release 防护 · <=220L · 决策 #174）。

import { sanitizeFinite } from '../core/NumericGuards.js';

export const FT_POOL_OVERFLOW_POLICIES = Object.freeze({ EXPAND: 'expand', RECYCLE_OLDEST: 'recycle_oldest', DROP: 'drop' });

/** 创建零 GC 通用对象池（支持 prewarm、3 档上限回退策略、O(1) Double-Release 防护与复用率遥测）。 */
export function createFtRuntimeObjectPool({
  name = 'default_pool', create = null, reset = null, onAcquire = null, onRelease = null, onDispose = null,
  initialCapacity = 0, maxCapacity = 1024, overflowPolicy = FT_POOL_OVERFLOW_POLICIES.EXPAND, strictDoubleRelease = false,
} = {}) {
  if (typeof create !== 'function') throw new TypeError(`FtRuntimeObjectPool(${name}) 必须提供 create 工厂函数`);
  const poolName = String(name || 'default_pool');
  const maxCap = Math.max(1, Math.trunc(sanitizeFinite(maxCapacity, 1024)));
  const policy = (overflowPolicy === FT_POOL_OVERFLOW_POLICIES.RECYCLE_OLDEST || overflowPolicy === FT_POOL_OVERFLOW_POLICIES.DROP)
    ? overflowPolicy : FT_POOL_OVERFLOW_POLICIES.EXPAND;

  // freeList 栈 + Set 保序活跃集：实现 O(1) Double-Release 防护与 O(1) 最老实例回收
  const freeList = [], activeSet = new Set(), ownedSet = new Set();
  let totalCreated = 0, peakActiveCount = 0, acquireCount = 0, releaseCount = 0, reuseHits = 0;
  let droppedCount = 0, recycledOldestCount = 0, expandedCount = 0, doubleReleaseBlockedCount = 0, disposed = false;

  function allocateFresh() { const item = create(totalCreated); totalCreated += 1; ownedSet.add(item); return item; }

  function prewarm(count = 0) {
    if (disposed) return 0;
    const allowed = Math.min(Math.max(0, Math.trunc(sanitizeFinite(count, 0))), Math.max(0, maxCap - totalCreated));
    for (let index = 0; index < allowed; index += 1) freeList.push(allocateFresh());
    return allowed;
  }
  if (initialCapacity > 0) prewarm(initialCapacity);

  function acquire(initArg = undefined) {
    if (disposed) return null;
    acquireCount += 1;
    let item = null;

    if (freeList.length > 0) {
      item = freeList.pop();
      reuseHits += 1;
    } else if (totalCreated < maxCap) {
      item = allocateFresh();
    } else if (policy === FT_POOL_OVERFLOW_POLICIES.EXPAND) {
      item = allocateFresh();
      expandedCount += 1;
    } else if (policy === FT_POOL_OVERFLOW_POLICIES.RECYCLE_OLDEST) {
      const oldest = activeSet.values().next().value;
      if (oldest === undefined) {
        droppedCount += 1;
        return null;
      }
      activeSet.delete(oldest);
      if (typeof onRelease === 'function') onRelease(oldest);
      if (typeof reset === 'function') reset(oldest);
      item = oldest;
      recycledOldestCount += 1;
      reuseHits += 1;
    } else {
      droppedCount += 1;
      return null;
    }

    activeSet.add(item);
    if (activeSet.size > peakActiveCount) peakActiveCount = activeSet.size;
    if (typeof onAcquire === 'function') onAcquire(item, initArg);
    return item;
  }

  function release(item) {
    if (disposed || item === null || item === undefined) return false;
    // Double-Release 防护：仅允许当前活跃且归属本池的实例释放一次，严禁重复压入 freeList 引发双发冲突
    if (!activeSet.has(item)) {
      doubleReleaseBlockedCount += 1;
      if (strictDoubleRelease) {
        throw new Error(`FtRuntimeObjectPool(${poolName}) 拦截到非法重复释放或非本池实例`);
      }
      return false;
    }
    activeSet.delete(item);
    if (typeof onRelease === 'function') onRelease(item);
    if (typeof reset === 'function') reset(item);
    freeList.push(item);
    releaseCount += 1;
    return true;
  }

  function releaseAll() {
    if (disposed || activeSet.size === 0) return 0;
    const snapshot = Array.from(activeSet);
    let released = 0;
    for (let index = 0; index < snapshot.length; index += 1) {
      if (release(snapshot[index])) released += 1;
    }
    return released;
  }

  function forEachActive(callback) {
    if (typeof callback !== 'function') return;
    for (const item of activeSet) callback(item);
  }

  function getStats() {
    const reuseRatePct = acquireCount > 0 ? Number(((reuseHits / acquireCount) * 100).toFixed(2)) : 0;
    return {
      name: poolName, activeCount: activeSet.size, freeCount: freeList.length, totalCreated, maxCapacity: maxCap,
      peakActiveCount, acquireCount, releaseCount, reuseHits, reuseRatePct, droppedCount, recycledOldestCount,
      expandedCount, doubleReleaseBlockedCount, overflowPolicy: policy, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    releaseAll(); disposed = true;
    if (typeof onDispose === 'function') for (const item of ownedSet) onDispose(item);
    freeList.length = 0; activeSet.clear(); ownedSet.clear();
  }

  return {
    name: poolName, prewarm, acquire, release, releaseAll,
    isActive: (item) => activeSet.has(item), isOwned: (item) => ownedSet.has(item),
    forEachActive, getStats, dispose,
  };
}

/** 创建多类型运行时对象池统一注册表（集中管理弹道 / VFX / 敌人 / 拾取物等零 GC 组件池）。 */
export function createFtRuntimeObjectPoolRegistry() {
  const pools = new Map();
  let disposed = false;

  function registerPool(name, poolOptions = {}) {
    if (disposed) throw new Error('FtRuntimeObjectPoolRegistry 已销毁');
    const key = String(name || '').trim();
    if (!key) throw new TypeError('Pool 名称不得为空');
    if (pools.has(key)) throw new Error(`对象池 ${key} 已注册`);
    const pool = createFtRuntimeObjectPool({ ...poolOptions, name: key });
    pools.set(key, pool);
    return pool;
  }

  function getPool(name) { return pools.get(String(name)) || null; }
  function hasPool(name) { return pools.has(String(name)); }
  function acquire(name, initArg) { return getPool(name)?.acquire(initArg) ?? null; }
  function release(name, item) { return getPool(name)?.release(item) ?? false; }

  function prewarmAll(countsMap = {}) {
    const warmed = {};
    for (const [key, count] of Object.entries(countsMap || {})) {
      const pool = pools.get(key);
      if (pool) warmed[key] = pool.prewarm(count);
    }
    return warmed;
  }

  function releaseAll() {
    let total = 0;
    for (const pool of pools.values()) total += pool.releaseAll();
    return total;
  }

  function getAllStats() {
    const out = {};
    for (const [key, pool] of pools.entries()) out[key] = pool.getStats();
    return out;
  }

  function disposePool(name) {
    const key = String(name);
    const pool = pools.get(key);
    if (!pool) return false;
    pool.dispose();
    pools.delete(key);
    return true;
  }

  function disposeAll() {
    disposed = true;
    for (const pool of pools.values()) pool.dispose();
    pools.clear();
  }

  return {
    registerPool, getPool, hasPool, acquire, release, prewarmAll, releaseAll, getAllStats, disposePool, disposeAll,
    get poolCount() { return pools.size; },
  };
}

export const FtRuntimeObjectPoolRegistry = createFtRuntimeObjectPoolRegistry;
