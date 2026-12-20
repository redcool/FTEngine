// AssetVramLruBudget.js — 资产显存预算水位线与 LRU 自动淘汰子单元（FTEngine v0.6.9.0 · <=170L）。
// 职责：
//   1. 为 L1 AssetManager 提供无时钟抖动的单调逻辑时钟 LRU 追踪；
//   2. 当活跃总显存超出 maxVramBytes 水位线时，确定性挑选最久未使用的零引用(refCount===0 且 !pinned)空闲资产淘汰；
//   3. 严格保护活跃资产(refCount > 0)与常驻资产(pinned === true)，绝不误杀在用纹理/几何体。

function sanitizeBudgetBytes(value) {
  if (value === null || value === undefined || value === Infinity) return Infinity;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return Infinity;
  return Math.trunc(n);
}

/**
 * 创建显存预算水位线与 LRU 淘汰策略追踪器。
 * @param {object} [options]
 */
export function createAssetVramLruBudget(options = {}) {
  let maxVramBytes = sanitizeBudgetBytes(options.maxVramBytes);
  let logicalTick = 0;
  let evictedCount = 0;
  let evictedBytes = 0;

  /** @type {Map<string, number>} key -> lastUsedTick */
  const lastUsedTicks = new Map();

  function touch(key) {
    const k = String(key || '');
    if (!k) return 0;
    logicalTick += 1;
    lastUsedTicks.set(k, logicalTick);
    return logicalTick;
  }

  function remove(key) {
    return lastUsedTicks.delete(String(key || ''));
  }

  function getLastUsedTick(key) {
    return lastUsedTicks.get(String(key || '')) || 0;
  }

  function setMaxVramBytes(nextMaxBytes) {
    maxVramBytes = sanitizeBudgetBytes(nextMaxBytes);
    return maxVramBytes;
  }

  function getMaxVramBytes() {
    return maxVramBytes;
  }

  /**
   * 计算为压回 targetBytes 水位线以下需要淘汰的空闲资产 Key 列表（按最久未使用升序）。
   * 仅淘汰 `refCount === 0 && !pinned && state !== 'disposed'` 的条目。
   */
  function selectEvictionKeys(entriesMap, targetBytes = maxVramBytes) {
    const limit = sanitizeBudgetBytes(targetBytes);
    if (!Number.isFinite(limit) || !entriesMap || entriesMap.size === 0) {
      return [];
    }

    let totalActiveBytes = 0;
    const idleCandidates = [];

    for (const entry of entriesMap.values()) {
      if (!entry || entry.state === 'disposed') continue;
      const bytes = Math.max(0, Number(entry.vramBytes) || 0);
      totalActiveBytes += bytes;
      if (entry.refCount === 0 && !entry.pinned) {
        idleCandidates.push({
          key: entry.key,
          bytes,
          tick: lastUsedTicks.get(entry.key) || 0,
        });
      }
    }

    if (totalActiveBytes <= limit || idleCandidates.length === 0) {
      return [];
    }

    // 最久未使用优先淘汰；若同 tick 按 key 字典序稳定破平
    idleCandidates.sort((a, b) => {
      if (a.tick !== b.tick) return a.tick - b.tick;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });

    const selected = [];
    let projectedBytes = totalActiveBytes;
    for (let i = 0; i < idleCandidates.length; i += 1) {
      if (projectedBytes <= limit) break;
      const c = idleCandidates[i];
      selected.push(c.key);
      projectedBytes -= c.bytes;
    }
    return selected;
  }

  function recordEvicted(bytes) {
    evictedCount += 1;
    evictedBytes += Math.max(0, Math.trunc(Number(bytes) || 0));
  }

  function getStats(entriesMap) {
    let usedVramBytes = 0;
    let idleCachedBytes = 0;
    let idleCachedCount = 0;

    if (entriesMap) {
      for (const entry of entriesMap.values()) {
        if (!entry || entry.state === 'disposed') continue;
        const b = Math.max(0, Number(entry.vramBytes) || 0);
        usedVramBytes += b;
        if (entry.refCount === 0 && !entry.pinned) {
          idleCachedBytes += b;
          idleCachedCount += 1;
        }
      }
    }

    const bounded = Number.isFinite(maxVramBytes);
    return {
      maxVramBytes,
      bounded,
      usedVramBytes,
      idleCachedBytes,
      idleCachedCount,
      utilizationRatio: bounded && maxVramBytes > 0 ? Number((usedVramBytes / maxVramBytes).toFixed(4)) : 0,
      overBudget: bounded ? usedVramBytes > maxVramBytes : false,
      evictedCount,
      evictedBytes,
      logicalTick,
    };
  }

  function clear() {
    lastUsedTicks.clear();
  }

  return {
    touch,
    remove,
    getLastUsedTick,
    setMaxVramBytes,
    getMaxVramBytes,
    selectEvictionKeys,
    recordEvicted,
    getStats,
    clear,
  };
}
