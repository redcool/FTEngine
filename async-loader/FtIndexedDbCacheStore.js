// FtIndexedDbCacheStore.js — 512MB 有界 LRU 持久化二进制 IndexedDB 缓存库（L1 零 DOM / 零 Three / 0 空 catch，<=260L）。
// 职责：按 cacheKey = url + range + etag/version 存取 ArrayBuffer，支持 schemaVersion 失效、lastAccessAt LRU 淘汰、QuotaExceededError/无 IDB 零崩降级。

export const FT_IDB_DEFAULT_DB_NAME = 'ftengine_asset_cache_v1';
export const FT_IDB_STORE_NAME = 'blobs';
export const FT_IDB_DEFAULT_MAX_BYTES = 512 * 1024 * 1024;

/** 规范化持久化缓存键（url + HTTP Range + etag/version）。 */
export function buildPersistentCacheKey(req = {}) {
  const base = req.cacheKey ? String(req.cacheKey) : String(req.url || req.id || '');
  const rangePart = req.range && Number.isFinite(Number(req.range.start))
    ? `#bytes=${Math.max(0, Math.trunc(Number(req.range.start)))}-${Number.isFinite(Number(req.range.end)) ? Math.trunc(Number(req.range.end)) : 'end'}`
    : '';
  const ver = req.etag ?? req.assetVersion ?? req.version;
  const verPart = ver !== undefined && ver !== null && String(ver) !== '' ? `@v=${String(ver)}` : '';
  return `${base}${rangePart}${verPart}`;
}

const reqP = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error || new Error('IDB request failed')); });
const txDone = (tx) => new Promise((res, rej) => {
  tx.oncomplete = () => res();
  tx.onabort = () => rej(tx.error || new Error('IDB tx aborted'));
  tx.onerror = () => rej(tx.error || new Error('IDB tx error'));
});
const isQuotaErr = (err) => String(err?.name || '') === 'QuotaExceededError' || /quota|storage.*full/i.test(String(err?.message || ''));

/** 创建 512MB 有界 LRU IndexedDB 二进制持久化缓存实例（无 IDB / 隐私模式 / QuotaExceededError 自动降级不崩）。 */
export function createFtIndexedDbCacheStore({
  dbName = FT_IDB_DEFAULT_DB_NAME,
  storeName = FT_IDB_STORE_NAME,
  schemaVersion = 1,
  maxPersistentBytes = FT_IDB_DEFAULT_MAX_BYTES,
  indexedDbFactory = typeof globalThis !== 'undefined' ? (globalThis.indexedDB || null) : null,
  enableMemoryFallback = false,
  nowFn = () => Date.now(),
} = {}) {
  let activeSchemaVersion = Math.max(1, Math.trunc(Number(schemaVersion) || 1));
  let maxBytes = Math.max(1024, Math.trunc(Number(maxPersistentBytes) || FT_IDB_DEFAULT_MAX_BYTES));
  let enabled = true, degradedMode = false, degradedReason = null, db = null, openPromise = null, disposed = false;
  const knownIndex = new Map();
  const memFallback = enableMemoryFallback ? new Map() : null;
  let bytesUsed = 0, idbHits = 0, idbMisses = 0, idbWrites = 0, idbEvictions = 0;

  function markDegraded(reason, err = null) {
    degradedMode = true;
    degradedReason = String(reason || err?.name || err?.message || 'idb_unavailable');
    if (err) console.debug?.('[FtIndexedDbCacheStore] degraded:', degradedReason);
  }

  async function ensureDb() {
    if (disposed || !enabled || degradedMode) return null;
    if (db) return db;
    if (openPromise) return openPromise;
    if (!indexedDbFactory || typeof indexedDbFactory.open !== 'function') { markDegraded('no_indexeddb_api'); return null; }
    openPromise = (async () => {
      try {
        const req = indexedDbFactory.open(String(dbName), 1);
        req.onupgradeneeded = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains(storeName)) {
            const os = d.createObjectStore(storeName, { keyPath: 'key' });
            os.createIndex('by_lastAccessAt', 'lastAccessAt', { unique: false });
          }
        };
        const opened = await reqP(req);
        if (disposed) { opened?.close?.(); return null; }
        db = opened;
        await hydrateIndexAndPurgeStale(opened);
        return opened;
      } catch (err) { markDegraded(err?.name || 'idb_open_failed', err); return null; } finally { openPromise = null; }
    })();
    return openPromise;
  }

  async function hydrateIndexAndPurgeStale(database) {
    try {
      const tx = database.transaction(storeName, 'readwrite');
      const doneP = txDone(tx);
      const store = tx.objectStore(storeName);
      const all = await reqP(store.getAll());
      knownIndex.clear(); bytesUsed = 0;
      for (const rec of (Array.isArray(all) ? all : [])) {
        if (!rec?.key) continue;
        if (rec.schemaVersion !== activeSchemaVersion) { store.delete(rec.key); idbEvictions += 1; continue; }
        const bl = Math.max(1, Number(rec.byteLength) || Number(rec.buffer?.byteLength) || 1);
        knownIndex.set(rec.key, { byteLength: bl, lastAccessAt: Number(rec.lastAccessAt) || 0, schemaVersion: rec.schemaVersion, etag: rec.etag || '' });
        bytesUsed += bl;
      }
      await doneP;
      if (bytesUsed > maxBytes) await evictToBudget(maxBytes);
    } catch (err) { markDegraded('idb_hydrate_failed', err); }
  }

  async function evictToBudget(targetBytes) {
    if (bytesUsed <= targetBytes) return 0;
    const ordered = Array.from(knownIndex.entries()).sort((a, b) => a[1].lastAccessAt - b[1].lastAccessAt);
    const toDrop = [];
    let projected = bytesUsed;
    for (let i = 0; i < ordered.length && projected > targetBytes; i += 1) { toDrop.push(ordered[i][0]); projected -= ordered[i][1].byteLength; }
    if (toDrop.length === 0) return 0;
    if (db && !degradedMode) {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        for (let i = 0; i < toDrop.length; i += 1) store.delete(toDrop[i]);
        await txDone(tx);
      } catch (err) { markDegraded('idb_evict_failed', err); }
    }
    for (let i = 0; i < toDrop.length; i += 1) {
      const k = toDrop[i], meta = knownIndex.get(k);
      if (meta) { bytesUsed = Math.max(0, bytesUsed - meta.byteLength); knownIndex.delete(k); }
      memFallback?.delete(k); idbEvictions += 1;
    }
    return toDrop.length;
  }

  async function get(key, { etag = '' } = {}) {
    if (disposed || !enabled) return null;
    const k = String(key || '');
    if (!k) return null;
    const database = await ensureDb();
    if (!database) {
      const mem = memFallback?.get(k);
      if (mem && mem.schemaVersion === activeSchemaVersion && (!etag || mem.etag === etag)) {
        mem.lastAccessAt = nowFn(); idbHits += 1;
        return { key: k, buffer: mem.buffer.slice(0), decodeType: mem.decodeType, meta: mem.meta, byteLength: mem.byteLength, fromIndexedDb: true };
      }
      idbMisses += 1; return null;
    }
    try {
      const tx = database.transaction(storeName, 'readwrite');
      const doneP = txDone(tx);
      const store = tx.objectStore(storeName);
      const rec = await reqP(store.get(k));
      if (!rec || rec.schemaVersion !== activeSchemaVersion || (etag && rec.etag !== etag) || !(rec.buffer instanceof ArrayBuffer)) {
        if (rec && rec.schemaVersion !== activeSchemaVersion) {
          store.delete(k);
          const old = knownIndex.get(k);
          if (old) { bytesUsed = Math.max(0, bytesUsed - old.byteLength); knownIndex.delete(k); idbEvictions += 1; }
        }
        await doneP; idbMisses += 1; return null;
      }
      const ts = nowFn(); rec.lastAccessAt = ts; store.put(rec); await doneP;
      const idx = knownIndex.get(k); if (idx) idx.lastAccessAt = ts;
      idbHits += 1;
      return { key: k, buffer: rec.buffer, decodeType: rec.decodeType, meta: rec.meta || null, byteLength: rec.byteLength, fromIndexedDb: true };
    } catch (err) { markDegraded('idb_get_failed', err); idbMisses += 1; return null; }
  }

  async function put(key, buffer, { decodeType = 'arraybuffer', etag = '', meta = null } = {}) {
    if (disposed || !enabled || !(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) return false;
    const k = String(key || ''), bl = buffer.byteLength;
    if (!k || bl > maxBytes) return false;
    const database = await ensureDb();
    const prev = knownIndex.get(k);
    if (bytesUsed + (bl - (prev ? prev.byteLength : 0)) > maxBytes) await evictToBudget(Math.max(0, maxBytes - bl));
    const ts = nowFn();
    const record = { key: k, buffer: buffer.slice(0), decodeType, etag: String(etag || ''), meta, byteLength: bl, schemaVersion: activeSchemaVersion, createdAt: ts, lastAccessAt: ts };

    if (!database) {
      if (!memFallback) return false;
      if (prev) bytesUsed = Math.max(0, bytesUsed - prev.byteLength);
      memFallback.set(k, record); knownIndex.set(k, { byteLength: bl, lastAccessAt: ts, schemaVersion: activeSchemaVersion, etag: record.etag });
      bytesUsed += bl; idbWrites += 1; return true;
    }
    const writeOnce = async () => { const tx = database.transaction(storeName, 'readwrite'); tx.objectStore(storeName).put(record); await txDone(tx); };
    try { await writeOnce(); } catch (err) {
      if (isQuotaErr(err)) {
        await evictToBudget(Math.floor(maxBytes * 0.5));
        try { await writeOnce(); } catch (retryErr) { markDegraded('QuotaExceededError', retryErr); return false; }
      } else { markDegraded(err?.name || 'idb_put_failed', err); return false; }
    }
    if (prev) bytesUsed = Math.max(0, bytesUsed - prev.byteLength);
    knownIndex.set(k, { byteLength: bl, lastAccessAt: ts, schemaVersion: activeSchemaVersion, etag: record.etag });
    bytesUsed += bl; idbWrites += 1; return true;
  }

  async function clearPersistentCache() {
    knownIndex.clear(); memFallback?.clear(); bytesUsed = 0;
    const database = await ensureDb();
    if (database && !degradedMode) {
      try { const tx = database.transaction(storeName, 'readwrite'); tx.objectStore(storeName).clear(); await txDone(tx); }
      catch (err) { markDegraded('idb_clear_failed', err); }
    }
    return true;
  }

  async function invalidateBySchemaVersion(nextVersion) {
    const v = Math.max(1, Math.trunc(Number(nextVersion) || (activeSchemaVersion + 1)));
    if (v === activeSchemaVersion) return 0;
    activeSchemaVersion = v;
    const prevCount = knownIndex.size;
    await clearPersistentCache();
    idbEvictions += prevCount;
    return prevCount;
  }

  function getPersistentStats() {
    const lookups = idbHits + idbMisses;
    return {
      dbName: String(dbName), schemaVersion: activeSchemaVersion, maxPersistentBytes: maxBytes, enabled,
      entries: knownIndex.size, bytesUsed, idbHits, idbMisses, idbWrites, idbEvictions,
      hitRate: lookups > 0 ? Number((idbHits / lookups).toFixed(4)) : 0, degradedMode, degradedReason, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    try { db?.close?.(); } catch (err) { console.debug?.('[FtIndexedDbCacheStore] close:', err?.message || err); }
    db = null; knownIndex.clear(); memFallback?.clear(); bytesUsed = 0;
  }

  return {
    ready: ensureDb, hasKnownKey: (k) => enabled && knownIndex.has(String(k || '')),
    get, put, clearPersistentCache, invalidateBySchemaVersion,
    setEnabled: (v) => { enabled = Boolean(v); return enabled; }, isEnabled: () => enabled,
    setMaxBytes: async (b) => { maxBytes = Math.max(1024, Math.trunc(Number(b) || maxBytes)); return evictToBudget(maxBytes); },
    resetSessionCounters: () => { idbHits = 0; idbMisses = 0; }, getPersistentStats, dispose,
  };
}
