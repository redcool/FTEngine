// Decision156AsyncLoaderJobSystemIdb.test.mjs — 决策 #156 WorkerJobSystem 批处理融合 + 512MB 有界 LRU IndexedDB 第 6 策略单测（<=280L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkerJobSystem } from '../core/WorkerJobSystem.js';
import {
  FT_ASYNC_PRIORITIES, FT_ASYNC_STRATEGY_IDS, IndexedDbPersistentCacheStrategy,
  FT_IDB_DEFAULT_MAX_BYTES, buildPersistentCacheKey, createFtIndexedDbCacheStore,
  unpackFtvmClusterChunkMeta, createFtAsyncJobBatchBridge, createFtAsyncAssetLoader,
} from '../async-loader/index.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dir, '..');

function makeFtvmBuffer(bytes = 64 * 1024, seed = 7) {
  const ab = new ArrayBuffer(bytes);
  const u8 = new Uint8Array(ab);
  u8[0] = 0x46; u8[1] = 0x54; u8[2] = 0x56; u8[3] = 0x4d;
  const dv = new DataView(ab);
  dv.setUint32(4, 2, true); dv.setUint32(8, 24, true); dv.setUint32(12, 12, true);
  dv.setUint32(16, 4, true); dv.setUint32(20, 3, true); dv.setUint32(24, 18432, true);
  dv.setFloat32(32, 10, true); dv.setFloat32(36, 4, true); dv.setFloat32(40, -12, true); dv.setFloat32(44, 6.5, true);
  for (let i = 64; i < bytes; i += 193) u8[i] = (seed * 17 + i) & 0xff;
  return ab;
}

/** 轻量可注入故障的内存 IndexedDB 规范模拟器（支持 schema/LRU/QuotaExceededError 验证）。 */
function createMockIndexedDbFactory({ failPutQuotaTimes = 0, alwaysQuotaFail = false } = {}) {
  const dbs = new Map();
  let remainingQuotaFails = failPutQuotaTimes;
  const fire = (fn) => queueMicrotask(() => { if (typeof fn === 'function') fn(); });
  const mkReq = () => ({ result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null });
  return {
    dbs,
    open(name) {
      const req = mkReq();
      queueMicrotask(() => {
        const isNew = !dbs.has(name);
        let state = dbs.get(name);
        if (!state) { state = { stores: new Map() }; dbs.set(name, state); }
        req.result = {
          objectStoreNames: { contains: (s) => state.stores.has(s) },
          createObjectStore(s) { state.stores.set(s, new Map()); return { createIndex: () => ({}) }; },
          transaction(storeName) {
            const map = state.stores.get(storeName);
            const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
            let failed = false;
            tx.objectStore = () => ({
              get(k) { const r = mkReq(); fire(() => { const v = map.get(k); r.result = v ? { ...v, buffer: v.buffer.slice(0) } : undefined; r.onsuccess?.(); }); return r; },
              getAll() { const r = mkReq(); fire(() => { r.result = Array.from(map.values()).map((v) => ({ ...v, buffer: v.buffer.slice(0) })); r.onsuccess?.(); }); return r; },
              put(rec) {
                const r = mkReq();
                fire(() => {
                  if (alwaysQuotaFail || remainingQuotaFails > 0) {
                    if (remainingQuotaFails > 0) remainingQuotaFails -= 1;
                    failed = true;
                    const err = new Error('Storage quota exceeded'); err.name = 'QuotaExceededError';
                    r.error = err; tx.error = err; r.onerror?.(); tx.onerror?.();
                    return;
                  }
                  map.set(rec.key, { ...rec, buffer: rec.buffer.slice(0) });
                  r.result = rec.key; r.onsuccess?.();
                });
                return r;
              },
              delete(k) { const r = mkReq(); fire(() => { map.delete(k); r.onsuccess?.(); }); return r; },
              clear() { const r = mkReq(); fire(() => { map.clear(); r.onsuccess?.(); }); return r; },
            });
            setTimeout(() => { if (!failed) tx.oncomplete?.(); }, 0);
            return tx;
          },
          close() {},
        };
        if (isNew && typeof req.onupgradeneeded === 'function') req.onupgradeneeded();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

test('D156-01 [C1]: FtAsyncJobBatchBridge 深度融合 core/WorkerJobSystem 分块分批并行解包、确定性汇合与外部池隔离', async () => {
  const extSys = createWorkerJobSystem({ maxWorkers: 2, forceMainThreadFallback: true });
  const bridge = createFtAsyncJobBatchBridge({ jobSystem: extSys, chunkSliceBytes: 32 * 1024, maxSlicesPerAsset: 8, defaultBatchSize: 4 });

  const bigFtvm = makeFtvmBuffer(160 * 1024, 11);
  const meta = unpackFtvmClusterChunkMeta(bigFtvm);
  assert.equal(meta.validFtvm, true);
  assert.equal(meta.lodCount, 4);
  assert.equal(meta.triCount, 18432);
  assert.deepEqual(meta.aabb.min, [3.5, -2.5, -18.5]);

  const assetRes = await bridge.processDecodedAsset({ buffer: bigFtvm, byteLength: bigFtvm.byteLength }, { id: 'big_canyon' });
  assert.equal(assetRes.sliceCount, 5);
  assert.equal(assetRes.ftvmMeta.validFtvm, true);
  assert.ok(assetRes.checksum > 0);

  const items = Array.from({ length: 14 }, (_, i) => ({ id: `cluster_${i}`, buffer: makeFtvmBuffer(4096, i + 1) }));
  const batchRes = await bridge.dispatchChunkBatch(items, { batchSize: 4 });
  assert.equal(batchRes.batchCount, 4);
  assert.equal(batchRes.chunkCount, 14);
  assert.deepEqual(batchRes.results.map((r) => r.index), items.map((_, i) => i));
  assert.ok(batchRes.results.every((r) => r.ftvmMeta?.validFtvm && r.checksum > 0));

  const customRes = await bridge.dispatchChunkBatch([10, 20, 30, 40, 50], { batchSize: 2, processor: (v, idx) => v + idx });
  assert.deepEqual(customRes.results, [10, 21, 32, 43, 54]);

  const tel = bridge.getTelemetry();
  assert.equal(tel.jobBatchesDispatched, 3);
  assert.equal(tel.jobChunksProcessed, 24);
  assert.equal(typeof tel.jobWorkerAvgMs, 'number');
  assert.equal(tel.jobFallbackUsed, true);
  assert.equal(tel.ownsJobSystem, false);

  bridge.dispose();
  assert.equal(extSys.getDiagnostics().disposed, false, '外部传入的 WorkerJobSystem 不应被桥接器销毁');
  extSys.dispose();

  for (let r = 0; r < 4; r += 1) {
    const owned = createFtAsyncJobBatchBridge({ forceMainThreadFallback: true });
    await owned.dispatchChunkBatch([{ id: `r_${r}`, buffer: makeFtvmBuffer(2048, r) }]);
    owned.dispose();
    assert.equal(owned.getTelemetry().disposed, true);
    assert.equal(owned.getJobSystem().getDiagnostics().disposed, true);
  }
});

test('D156-02 [C2]: FtIndexedDbCacheStore 512MB 预算、LRU 淘汰、schemaVersion 失效与 QuotaExceededError/无 IDB 零崩降级', async () => {
  assert.equal(FT_IDB_DEFAULT_MAX_BYTES, 512 * 1024 * 1024);
  assert.equal(buildPersistentCacheKey({ url: '/a.ftvm', range: { start: 0, end: 63 }, etag: 'e1' }), '/a.ftvm#bytes=0-63@v=e1');

  let clock = 1000;
  const mockFactory = createMockIndexedDbFactory();
  const store = createFtIndexedDbCacheStore({
    dbName: 'd156_lru_db', schemaVersion: 1, maxPersistentBytes: 256 * 1024,
    indexedDbFactory: mockFactory, nowFn: () => (clock += 100),
  });
  await store.put('k1', makeFtvmBuffer(100 * 1024, 1), { etag: 'v1' });
  await store.put('k2', makeFtvmBuffer(100 * 1024, 2), { etag: 'v1' });
  const hit1 = await store.get('k1', { etag: 'v1' });
  assert.equal(hit1?.fromIndexedDb, true);
  assert.equal(hit1?.byteLength, 100 * 1024);
  assert.equal(await store.get('k1', { etag: 'wrong-etag' }), null);

  await store.put('k3', makeFtvmBuffer(100 * 1024, 3), { etag: 'v1' });
  assert.equal(await store.get('k2'), null, '最久未用的 k2 必须已被 LRU 淘汰');
  assert.ok(await store.get('k1'));
  assert.ok(await store.get('k3'));
  assert.ok(store.getPersistentStats().bytesUsed <= 256 * 1024 && store.getPersistentStats().idbEvictions >= 1);
  store.dispose();

  const storeV2 = createFtIndexedDbCacheStore({ dbName: 'd156_lru_db', schemaVersion: 2, indexedDbFactory: mockFactory });
  await storeV2.ready();
  assert.equal(storeV2.getPersistentStats().entries, 0, 'schemaVersion 升级必须清空旧版本记录');
  await storeV2.put('k_new', makeFtvmBuffer(4096, 9));
  assert.equal(await storeV2.invalidateBySchemaVersion(3), 1);
  assert.equal(storeV2.getPersistentStats().entries, 0);
  storeV2.dispose();

  const quotaRetry = createFtIndexedDbCacheStore({ dbName: 'd156_q1', maxPersistentBytes: 256 * 1024, indexedDbFactory: createMockIndexedDbFactory({ failPutQuotaTimes: 1 }) });
  assert.equal(await quotaRetry.put('q1', makeFtvmBuffer(16 * 1024, 5)), true);
  assert.equal(quotaRetry.getPersistentStats().degradedMode, false);
  quotaRetry.dispose();

  const quotaFail = createFtIndexedDbCacheStore({ dbName: 'd156_q2', maxPersistentBytes: 256 * 1024, indexedDbFactory: createMockIndexedDbFactory({ alwaysQuotaFail: true }) });
  assert.equal(await quotaFail.put('q2', makeFtvmBuffer(16 * 1024, 6)), false);
  assert.equal(quotaFail.getPersistentStats().degradedMode, true);
  assert.equal(quotaFail.getPersistentStats().degradedReason, 'QuotaExceededError');
  quotaFail.dispose();

  const noIdb = createFtIndexedDbCacheStore({ indexedDbFactory: null });
  assert.equal(await noIdb.get('x'), null);
  assert.equal(noIdb.getPersistentStats().degradedMode, true);
  assert.equal(noIdb.getPersistentStats().degradedReason, 'no_indexeddb_api');
  noIdb.dispose();
});

test('D156-03 [C2]: 第 6 策略 IndexedDbPersistentCacheStrategy 提权 + 二次冷启动 0 网络命中与 JobSystem 批解包闭环', async () => {
  assert.equal(FT_ASYNC_STRATEGY_IDS.INDEXEDDB_PERSISTENT_CACHE, 'indexeddb_persistent_cache');
  const warmScore = IndexedDbPersistentCacheStrategy.score({ persistentKey: 'k_hot' }, { hasPersistentCacheKey: (k) => k === 'k_hot' });
  const coldScore = IndexedDbPersistentCacheStrategy.score({ persistentKey: 'k_cold' }, { hasPersistentCacheKey: (k) => k === 'k_hot' });
  assert.ok(warmScore >= 180 && coldScore === 0);

  const sharedMockIdb = createMockIndexedDbFactory();
  const payloadA = makeFtvmBuffer(48 * 1024, 3), payloadB = makeFtvmBuffer(48 * 1024, 4);
  let netCalls = 0;
  const fakeFetch = async (url) => { netCalls += 1; return { ok: true, status: 200, arrayBuffer: async () => (url.includes('a.ftvm') ? payloadA : payloadB).slice(0) }; };

  const loader1 = createFtAsyncAssetLoader({
    forceWorkerFallback: true, fetchImpl: fakeFetch,
    enableIndexedDbCache: true, indexedDbName: 'd156_cold_boot', indexedDbFactory: sharedMockIdb,
  });
  const [r1a, r1b] = await loader1.enqueueBatch([
    { id: 'a', url: 'http://local/a.ftvm', cacheKey: 'asset://a', etag: 'e1', decodeType: 'ftvm_cluster', useJobBatch: true, awaitPersistentWrite: true },
    { id: 'b', url: 'http://local/b.ftvm', cacheKey: 'asset://b', etag: 'e1', decodeType: 'ftvm_cluster', useJobBatch: true, awaitPersistentWrite: true },
  ]);
  assert.equal(netCalls, 2);
  assert.equal(r1a.jobBatchMeta?.ftvmMeta?.validFtvm, true);
  assert.ok(r1b.jobBatchMeta?.sliceCount >= 1);
  assert.equal(loader1.getTelemetry().indexedDb.idbWrites, 2);
  assert.equal(loader1.getTelemetry().jobSystem.jobBatchesDispatched, 2);
  loader1.dispose();

  netCalls = 0;
  const loader2 = createFtAsyncAssetLoader({
    forceWorkerFallback: true, fetchImpl: fakeFetch,
    enableIndexedDbCache: true, indexedDbName: 'd156_cold_boot', indexedDbFactory: sharedMockIdb,
  });
  const [r2a, r2b] = await loader2.enqueueBatch([
    { id: 'a', url: 'http://local/a.ftvm', cacheKey: 'asset://a', etag: 'e1', decodeType: 'ftvm_cluster', priority: FT_ASYNC_PRIORITIES.HIGH, useJobBatch: true },
    { id: 'b', url: 'http://local/b.ftvm', cacheKey: 'asset://b', etag: 'e1', decodeType: 'ftvm_cluster', priority: FT_ASYNC_PRIORITIES.NORMAL, useJobBatch: true },
  ]);
  assert.equal(netCalls, 0, '二次冷启动命中 IDB 后网络请求次数必须严格为 0');
  assert.equal(r2a.fromIndexedDb, true);
  assert.equal(r2b.fromIndexedDb, true);
  assert.equal(loader2.getTelemetry().networkFetches, 0);
  assert.equal(loader2.getTelemetry().indexedDb.idbHits, 2);
  assert.equal(loader2.getTelemetry().indexedDb.hitRate, 1);
  loader2.dispose();
});

test('D156-04 [C3/C5]: v1150 集成校验、全新增/改动文件行数预算与零 DOM / 零 innerHTML / 零空 catch / 零盘符守门', () => {
  const v1150Html = fs.readFileSync(path.join(ROOT, 'examples/v1150-async-streaming-loader-demo.html'), 'utf8');
  for (const token of ['btn-idb-cold', 'btn-idb-toggle', 'btn-idb-clear', 'st-job', 'st-idb', 'simulateColdStartFromIdb']) {
    assert.ok(v1150Html.includes(token), `v1150 缺少 ${token}`);
  }
  const caps = [
    ['async-loader/FtAsyncJobBatchBridge.js', 240, true],
    ['async-loader/FtIndexedDbCacheStore.js', 260, true],
    ['async-loader/FtAsyncLoadStrategies.js', 240, true],
    ['async-loader/FtAsyncAssetLoader.js', 280, true],
    ['async-loader/index.js', 60, true],
    ['examples/async-streaming/V1150StreamingDemoRuntime.js', 340, false],
    ['examples/v1150-async-streaming-loader-demo.html', 400, false],
    ['tests/Decision156AsyncLoaderJobSystemIdb.test.mjs', 280, false],
  ];
  for (const [rel, maxL, isL1] of caps) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= maxL, `${rel} 超出预算 ${maxL}L`);
    assert.equal(/\.innerHTML\s*[+]?=/.test(src), false, `${rel} 严禁 .innerHTML`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 严禁空 catch`);
    assert.equal(/\b[A-Za-z]:[\\/]|file:\/\/\/[A-Za-z]:/i.test(src), false, `${rel} 严禁硬编码盘符`);
    if (isL1) assert.doesNotMatch(src, /\bdocument\.|from\s+['"]three['"]|from\s+['"][^'"]*(?:editor|build-deploy|remote-debugger)\//, `${rel} 严禁耦合 DOM/Three/L4`);
  }
});
