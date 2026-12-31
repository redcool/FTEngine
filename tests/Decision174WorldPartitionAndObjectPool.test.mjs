// Decision174WorldPartitionAndObjectPool.test.mjs — 决策 #174 Wave 1A：大世界 FtWorldPartitionStreamer（8×8 4 轮漫游 +0/+0、滞回防抖、转向取消、IDB 缓存）+ 零 GC FtRuntimeObjectPool 单测（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FT_PARTITION_CELL_STATES, createFtWorldPartitionStreamer, FT_POOL_OVERFLOW_POLICIES, createFtRuntimeObjectPool, createFtRuntimeObjectPoolRegistry } from '../world/index.js';
import { createFtAsyncAssetLoader, IndexedDbPersistentCacheStrategy } from '../async-loader/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const flushMicrotasks = async (rounds = 4) => { for (let i = 0; i < rounds; i += 1) await new Promise((r) => setTimeout(r, 4)); };

test('D174-01: 8×8 大世界 WorldPartition 四态流式、滞回防抖、速度前向预取、转向取消、预算限流与 4 轮 +0/+0', async () => {
  const liveHandles = new Set();
  const abortSignals = new Map();
  let deferMode = false;
  const deferredResolvers = new Map();

  const streamer = createFtWorldPartitionStreamer({
    cellSizeM: 128,
    loadRadiusCells: 1,
    unloadRadiusCells: 2,
    minCellX: 0, maxCellX: 7, minCellZ: 0, maxCellZ: 7,
    maxActivationsPerFrame: 2,
    maxUnloadsPerFrame: 2,
    loadCell: (desc, signal) => {
      abortSignals.set(desc.key, signal);
      if (deferMode) {
        return new Promise((resolve, reject) => {
          signal?.addEventListener?.('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError', aborted: true })));
          deferredResolvers.set(desc.key, () => resolve({ key: desc.key, meshCount: 16 }));
        });
      }
      return Promise.resolve({ key: desc.key, meshCount: 16 });
    },
    activateCell: (desc) => {
      const handle = { key: desc.key, active: true };
      liveHandles.add(handle);
      return handle;
    },
    unloadCell: (_desc, _payload, handle) => {
      if (handle) { handle.active = false; liveHandles.delete(handle); }
    },
  });

  // 1. 初始位于 (0,0) 中心 [64, 0, 64]，验证每帧 maxActivationsPerFrame = 2 预算上限
  streamer.update({ position: [64, 0, 64], velocity: [0, 0, 0] });
  await flushMicrotasks();
  const frame1 = streamer.update({ position: [64, 0, 64], velocity: [0, 0, 0] });
  assert.ok(frame1.activatedThisFrame <= 2, `每帧激活不得超上限 2，实测 ${frame1.activatedThisFrame}`);
  for (let t = 0; t < 6; t += 1) streamer.update({ position: [64, 0, 64], velocity: [0, 0, 0] });
  assert.equal(streamer.getCellState(0, 0), FT_PARTITION_CELL_STATES.ACTIVE);
  assert.equal(streamer.getPartitionStats().activeCount, 4); // [0..1]×[0..1] 在 8×8 边界内共 4 格

  // 2. 边界滞回防抖：在 x=128m 细胞边界左右 ±6m（< 15.36m 滞回带）反复横跳 16 次 -> 0 新增装卸抖动！
  const snapBeforeJitter = streamer.getPartitionStats();
  for (let i = 0; i < 16; i += 1) {
    streamer.update({ position: [i % 2 === 0 ? 127.0 : 134.0, 0, 64], velocity: [0, 0, 0] });
  }
  const snapAfterJitter = streamer.getPartitionStats();
  assert.equal(snapAfterJitter.totalLoaded, snapBeforeJitter.totalLoaded, '滞回带内边界横跳严禁反复加载');
  assert.equal(snapAfterJitter.totalUnloaded, snapBeforeJitter.totalUnloaded, '滞回带内边界横跳严禁反复卸载');
  assert.ok(snapAfterJitter.jitterPreventedCount >= 8);

  // 3. 速度前向预取 + 玩家突然掉头立即取消过时加载（AbortController 生效）
  deferMode = true;
  streamer.update({ position: [64, 0, 64], velocity: [12, 0, 0] }); // 沿 +X 预取细胞 (2, 0)
  assert.equal(streamer.getCellState(2, 0), FT_PARTITION_CELL_STATES.LOADING);
  const prefetchSignal = abortSignals.get('2,0');
  assert.equal(prefetchSignal.aborted, false);
  const turnRes = streamer.update({ position: [64, 0, 64], velocity: [-12, 0, 0] }); // 立即转向 -X
  assert.equal(prefetchSignal.aborted, true, '转向后过时前向预取必须通过 AbortController 立即取消');
  assert.ok(turnRes.canceledThisFrame >= 1);
  assert.equal(streamer.getCellState(2, 0), FT_PARTITION_CELL_STATES.UNLOADED);

  // 4. 8×8 (64 细胞) 大世界 4 轮对角往返漫游 + 每轮 unloadAll 验证严格 +0/+0 无泄漏
  deferMode = false;
  for (let round = 0; round < 4; round += 1) {
    for (let step = 0; step <= 7; step += 1) {
      const worldCoord = step * 128 + 64;
      streamer.update({ position: [worldCoord, 0, worldCoord], velocity: [8, 0, 8] });
      await flushMicrotasks(2);
      for (let b = 0; b < 5; b += 1) streamer.update({ position: [worldCoord, 0, worldCoord], velocity: [8, 0, 8] });
    }
    for (let step = 7; step >= 0; step -= 1) {
      const worldCoord = step * 128 + 64;
      streamer.update({ position: [worldCoord, 0, worldCoord], velocity: [-8, 0, -8] });
      await flushMicrotasks(2);
      for (let b = 0; b < 5; b += 1) streamer.update({ position: [worldCoord, 0, worldCoord], velocity: [-8, 0, -8] });
    }
    streamer.unloadAll();
    const s = streamer.getPartitionStats();
    assert.equal(liveHandles.size, 0, `第 ${round + 1} 轮往返卸载后活跃句柄必须归零 (+0/+0)`);
    assert.equal(s.trackedCount, 0);
    assert.equal(s.activeCount, 0);
    assert.equal(s.loadingCount, 0);
  }
  streamer.dispose();
  assert.equal(streamer.getPartitionStats().disposed, true);
});

test('D174-01B: FtWorldPartitionStreamer 直连 FtAsyncAssetLoader + IndexedDB 持久化二开秒进命中缓存', async () => {
  let fetchCount = 0;
  const mockFetch = async (url) => {
    fetchCount += 1;
    const payload = new TextEncoder().encode(JSON.stringify({ url, version: 1 }));
    return { ok: true, status: 200, arrayBuffer: async () => payload.buffer };
  };
  const loader = createFtAsyncAssetLoader({
    concurrency: 2, forceWorkerFallback: true, fetchImpl: mockFetch,
    strategy: [IndexedDbPersistentCacheStrategy], enableIndexedDbCache: true, enableIndexedDbMemoryFallback: true,
  });
  const makeStreamer = () => createFtWorldPartitionStreamer({
    cellSizeM: 128, loadRadiusCells: 0, unloadRadiusCells: 1, minCellX: 0, maxCellX: 3, minCellZ: 0, maxCellZ: 3,
    asyncLoader: loader,
    resolveCellAssetRequest: (desc) => ({ url: `/subscenes/cell_${desc.cx}_${desc.cz}.json`, decodeType: 'arraybuffer' }),
  });

  // 首开：网络拉取并写入 IndexedDB 持久缓存
  const s1 = makeStreamer();
  s1.update({ position: [64, 0, 64] });
  await flushMicrotasks(6);
  s1.update({ position: [64, 0, 64] });
  assert.equal(s1.getCellState(0, 0), FT_PARTITION_CELL_STATES.ACTIVE);
  await loader.flushPersistentWrites();
  const fetchesAfterFirst = fetchCount;
  assert.equal(fetchesAfterFirst, 1);
  s1.dispose();

  // 清空内存缓存模拟二开重启：再次流式加载同一细胞应直击 IndexedDB（0 新增网络拉取！）
  loader.clearCache();
  const s2 = makeStreamer();
  s2.update({ position: [64, 0, 64] });
  await flushMicrotasks(6);
  s2.update({ position: [64, 0, 64] });
  assert.equal(s2.getCellState(0, 0), FT_PARTITION_CELL_STATES.ACTIVE);
  assert.equal(fetchCount, fetchesAfterFirst, '二开应命中 IndexedDB 持久化缓存，网络请求增量为 0');
  s2.dispose();
  loader.dispose();
});

test('D174-02: FtRuntimeObjectPool 10,000 次 acquire/release 零新分配、3 档溢出策略与 Double-Release 防护', () => {
  const registry = createFtRuntimeObjectPoolRegistry();
  const bulletPool = registry.registerPool('projectiles', {
    create: (id) => ({ id, x: 0, y: 0, z: 0, alive: false }),
    onAcquire: (item, pos) => { item.alive = true; item.x = pos?.x || 0; },
    reset: (item) => { item.alive = false; item.x = 0; },
    initialCapacity: 64,
    maxCapacity: 64,
    overflowPolicy: FT_POOL_OVERFLOW_POLICIES.DROP,
  });

  // 10,000 次高频借还：严格复用预热对象、0 新增分配、100% 复用率
  const batch = new Array(32);
  let totalCycles = 0;
  while (totalCycles < 10000) {
    const step = Math.min(32, 10000 - totalCycles);
    for (let i = 0; i < step; i += 1) batch[i] = bulletPool.acquire({ x: totalCycles + i });
    for (let i = 0; i < step; i += 1) assert.equal(bulletPool.release(batch[i]), true);
    totalCycles += step;
  }
  const bStats = bulletPool.getStats();
  assert.equal(bStats.totalCreated, 64); assert.equal(bStats.acquireCount, 10000);
  assert.equal(bStats.reuseHits, 10000); assert.equal(bStats.reuseRatePct, 100);
  assert.equal(bStats.activeCount, 0); assert.equal(bStats.freeCount, 64); assert.equal(bStats.peakActiveCount, 32);

  // Double-Release 防护（非严格模式返回 false 不污染空闲栈 + 严格模式抛错）
  const one = bulletPool.acquire({ x: 99 });
  assert.equal(bulletPool.release(one), true);
  assert.equal(bulletPool.release(one), false);
  assert.equal(bulletPool.getStats().doubleReleaseBlockedCount, 1);
  assert.equal(bulletPool.getStats().freeCount, 64);

  const strictPool = createFtRuntimeObjectPool({ create: (i) => ({ i }), strictDoubleRelease: true });
  const itemS = strictPool.acquire();
  strictPool.release(itemS);
  assert.throws(() => strictPool.release(itemS), /非法重复释放/);

  // 3 档上限回退策略：expand / recycle_oldest / drop
  const dropPool = createFtRuntimeObjectPool({ create: (i) => ({ i }), maxCapacity: 2, overflowPolicy: FT_POOL_OVERFLOW_POLICIES.DROP });
  assert.ok(dropPool.acquire() && dropPool.acquire());
  assert.equal(dropPool.acquire(), null);
  assert.equal(dropPool.getStats().droppedCount, 1);

  const recyclePool = createFtRuntimeObjectPool({ create: (i) => ({ i, tag: '' }), onAcquire: (o, t) => { o.tag = t; }, maxCapacity: 2, overflowPolicy: FT_POOL_OVERFLOW_POLICIES.RECYCLE_OLDEST });
  const r0 = recyclePool.acquire('first');
  recyclePool.acquire('second');
  const r2 = recyclePool.acquire('third');
  assert.equal(r2, r0, 'recycle_oldest 必须原地复用最老活跃对象');
  assert.equal(r2.tag, 'third');
  assert.equal(recyclePool.getStats().recycledOldestCount, 1);

  const expandPool = createFtRuntimeObjectPool({ create: (i) => ({ i }), maxCapacity: 2, overflowPolicy: FT_POOL_OVERFLOW_POLICIES.EXPAND });
  expandPool.acquire(); expandPool.acquire(); expandPool.acquire();
  assert.equal(expandPool.getStats().totalCreated, 3);
  assert.equal(expandPool.getStats().expandedCount, 1);

  registry.disposeAll(); strictPool.dispose(); dropPool.dispose(); recyclePool.dispose(); expandPool.dispose();
});

test('D174-03: 行数预算、零 DOM/Three 依赖、零越域导入与代码卫生红线', () => {
  const budgets = [
    ['world/FtWorldPartitionStreamer.js', 320],
    ['world/FtRuntimeObjectPool.js', 220],
    ['tests/Decision174WorldPartitionAndObjectPool.test.mjs', 240],
  ];
  const driveRe = /\b[A-Za-z]:\\/;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const innerHtmlRe = new RegExp('\\.inner' + 'HTML\\s*=');
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const forbiddenImportRe = /from\s+['"]\.\.\/(?:ui|profiler|build-deploy|editor|examples)\//;
  for (const [rel, maxL] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxL, `${rel} 行数 ${lines} 超出上限 ${maxL}`);
    assert.equal(emptyCatchRe.test(src), false, `${rel} 不得含空 catch`);
    assert.equal(innerHtmlRe.test(src), false, `${rel} 不得含动态 HTML 注入`);
    assert.equal(driveRe.test(src), false, `${rel} 不得含 Windows 盘符`);
    assert.equal(emojiRe.test(src), false, `${rel} 不得含 Emoji`);
    if (rel.startsWith('world/')) {
      assert.equal(forbiddenImportRe.test(src), false, `${rel} 严禁越域导入`);
      assert.equal(/\b(?:document|window|THREE)\b/.test(src), false, `${rel} 严禁强依赖 DOM 或 Three`);
    }
  }
});
