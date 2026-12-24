// VirtualMeshPageCache.js — .ftvm 流式页持久化缓存（浏览器 IndexedDB 持久化 + Node/隐私模式内存 LRU 自动降级，<=135L）。
// 价值：HTTP Range 206 拉取的高精细页按 assetKey:pageId 本地落盘，二次进游戏 0 网络等待秒显高精几何！

export function createVirtualMeshPageCache({
  dbName = 'ftvm-page-cache-v1',
  storeName = 'pages',
  maxMemoryEntries = 256,
  indexedDBImpl = globalThis.indexedDB || null,
} = {}) {
  const mem = new Map(); // key -> Uint8Array (LRU order)
  const cap = Math.max(8, Math.trunc(maxMemoryEntries));
  let dbPromise = null;
  let hits = 0, misses = 0, writes = 0, evictions = 0;

  function makeKey(assetKey, pageId) {
    return `${String(assetKey || 'default')}:${Math.trunc(Number(pageId) || 0)}`;
  }

  function touchMem(key, bytes) {
    if (mem.has(key)) mem.delete(key);
    mem.set(key, bytes);
    while (mem.size > cap) {
      const oldest = mem.keys().next().value;
      mem.delete(oldest);
      evictions += 1;
    }
  }

  function openDb() {
    if (!indexedDBImpl) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDBImpl.open(dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (err) {
        console.warn('[VirtualMeshPageCache] IndexedDB unavailable, falling back to memory LRU:', err?.message || err);
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function getPage(assetKey, pageId) {
    const k = makeKey(assetKey, pageId);
    if (mem.has(k)) {
      const b = mem.get(k);
      touchMem(k, b);
      hits += 1;
      return b;
    }
    const db = await openDb();
    if (!db) { misses += 1; return null; }
    const val = await new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(k);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (err) {
        console.warn('[VirtualMeshPageCache] IndexedDB read error:', err?.message || err);
        resolve(null);
      }
    });
    if (val) {
      const bytes = val instanceof Uint8Array ? val : new Uint8Array(val);
      touchMem(k, bytes);
      hits += 1;
      return bytes;
    }
    misses += 1;
    return null;
  }

  async function putPage(assetKey, pageId, rawBytes) {
    const k = makeKey(assetKey, pageId);
    const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
    touchMem(k, bytes);
    writes += 1;
    const db = await openDb();
    if (!db) return true;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(bytes, k);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (err) {
        console.warn('[VirtualMeshPageCache] IndexedDB write error:', err?.message || err);
        resolve(false);
      }
    });
  }

  async function clear() {
    mem.clear();
    const db = await openDb();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (err) {
        console.warn('[VirtualMeshPageCache] IndexedDB clear error:', err?.message || err);
        resolve();
      }
    });
  }

  return {
    getPage,
    putPage,
    clear,
    getStats: () => ({
      backend: indexedDBImpl ? 'indexeddb_with_lru' : 'memory_lru',
      memoryEntries: mem.size,
      maxMemoryEntries: cap,
      hits,
      misses,
      writes,
      evictions,
    }),
  };
}
