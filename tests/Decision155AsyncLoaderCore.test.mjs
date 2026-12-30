// Decision155AsyncLoaderCore.test.mjs — 决策 #155 Wave 1 (T-20261230-020) 独立异步流式加载核心组件专项单测（<=280L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as engineRoot from '../index.js';
import {
  FT_ASYNC_PRIORITIES,
  FT_ASYNC_STRATEGY_IDS,
  FifoBaselineStrategy,
  TieredLazyStrategy,
  createFtAsyncAssetLoader,
  createFtFrameBudgetQueue,
  decodeBufferByKind,
} from '../async-loader/index.js';
import { createFtLoadingFlowChannel, FT_LOADING_STATE_SCHEMA, FT_LOADING_PRESENTATIONS } from '../foundation/loading/index.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function buildMockFtvmHeaderBytes(clusterCount = 12) {
  const ab = new ArrayBuffer(128);
  const u8 = new Uint8Array(ab);
  u8[0] = 0x46; u8[1] = 0x54; u8[2] = 0x56; u8[3] = 0x4d; // "FTVM"
  const dv = new DataView(ab);
  dv.setUint32(4, 2, true); dv.setUint32(8, clusterCount, true); dv.setUint32(16, 2, true); dv.setUint32(56, 64, true);
  return ab;
}

function buildMockFtw2Bytes() {
  const payload = 2 * 2 * 2 * 4; // 32B
  const ab = new ArrayBuffer(64 + payload);
  const dv = new DataView(ab);
  dv.setUint32(0, 0x32575446, true); dv.setUint32(4, 1, true);
  dv.setUint32(8, 2, true); dv.setUint32(12, 2, true); dv.setUint32(16, 2, true);
  dv.setUint32(56, 64, true); dv.setUint32(60, payload, true);
  return ab;
}

test('TC-D155-01 [P0]: 相机周围+视锥 2.5~3× 加权动态重排严格优于 FIFO 基线，且分层懒加载正确降权非激活轨', async () => {
  let gateResolve = null;
  const completedOrder = [];
  const fetchImpl = async (url) => {
    if (url.includes('gate')) await new Promise((r) => { gateResolve = r; });
    await new Promise((r) => setTimeout(r, 4));
    completedOrder.push(url);
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(`{"u":"${url}"}`).buffer };
  };

  const loader = createFtAsyncAssetLoader({ concurrency: 1, forceWorkerFallback: true, fetchImpl });
  loader.updateCameraState({ eye: [0, 0, 0], forward: [0, 0, -1], velocity: [0, 0, 0], fovDeg: 60 });
  const pGate = loader.enqueue({ id: 'gate', url: '/gate.json', decodeType: 'json', priority: FT_ASYNC_PRIORITIES.CRITICAL });
  // 故意按最差顺序入队（远背后 -> 远前方 -> 近背后 -> 近正前方视锥中心）
  const pFarBack = loader.enqueue({ id: 'far_back', url: '/far_back.json', decodeType: 'json', boundsCenter: [0, 0, 120], boundsRadius: 2 });
  const pFarFront = loader.enqueue({ id: 'far_front', url: '/far_front.json', decodeType: 'json', boundsCenter: [0, 0, -120], boundsRadius: 2 });
  const pNearBack = loader.enqueue({ id: 'near_back', url: '/near_back.json', decodeType: 'json', boundsCenter: [0, 0, 10], boundsRadius: 2 });
  const pNearFront = loader.enqueue({ id: 'near_front', url: '/near_front.json', decodeType: 'json', boundsCenter: [0, 0, -10], boundsRadius: 3 });

  await new Promise((r) => setTimeout(r, 10));
  gateResolve();
  await Promise.all([pGate, pFarBack, pFarFront, pNearBack, pNearFront]);
  const idx = (k) => completedOrder.indexOf(k);
  assert.ok(idx('/near_front.json') < idx('/near_back.json'), `近景视锥内必须先于近景背后: ${completedOrder}`);
  assert.ok(idx('/near_front.json') < idx('/far_back.json'), `近景视锥内必须严格先于远景背后: ${completedOrder}`);
  assert.ok(idx('/far_front.json') < idx('/far_back.json'), `同距离视锥前方(2.5~3×)必须先于背后: ${completedOrder}`);

  // FIFO 对照基线按入队顺序完成
  completedOrder.length = 0;
  loader.setStrategy(FifoBaselineStrategy);
  const fGate = loader.enqueue({ id: 'fg', url: '/gate2.json', decodeType: 'json', bypassCache: true });
  const fA = loader.enqueue({ id: 'fa', url: '/a.json', decodeType: 'json', boundsCenter: [0, 0, 200] });
  const fB = loader.enqueue({ id: 'fb', url: '/b.json', decodeType: 'json', boundsCenter: [0, 0, -2] });
  await new Promise((r) => setTimeout(r, 10));
  gateResolve();
  await Promise.all([fGate, fA, fB]);
  assert.ok(completedOrder.indexOf('/a.json') < completedOrder.indexOf('/b.json'), 'FIFO 基线必须保持严格入队顺序');
  assert.ok(TieredLazyStrategy.score({ tier: 'boot' }) > TieredLazyStrategy.score({ tier: 'inactive_track' }));
  loader.dispose();
});

test('TC-D155-02 [P0]: 相机速度 1.5s 预测 + VM 簇邻域预取 + 转向自动 Abort + FTVM/FTW2/ImageBitmap 解码校验', async () => {
  let abortedSignals = 0;
  const fetchImpl = (url, { signal }) => new Promise((resolve, reject) => {
    const onAbort = () => { abortedSignals += 1; const e = new Error('aborted'); e.name = 'AbortError'; reject(e); };
    signal.addEventListener('abort', onAbort, { once: true });
    if (url.includes('keep')) {
      setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve({ ok: true, status: 200, arrayBuffer: async () => buildMockFtvmHeaderBytes(24) }); }, 8);
    }
  });

  const loader = createFtAsyncAssetLoader({ concurrency: 2, forceWorkerFallback: true, fetchImpl });
  loader.updateCameraState({ eye: [0, 0, 0], forward: [0, 0, -1], velocity: [0, 0, -20], fovDeg: 60 });
  const pref = loader.prefetchVmClusters([
    { id: 'c_north_stale', url: '/c_north.ftvm', boundsCenter: [0, 0, -60], boundsRadius: 4, lodLevel: 1, neighborCluster: true },
    { id: 'c_keep', url: '/keep.ftvm', boundsCenter: [0, 0, -5], boundsRadius: 4, lodLevel: 0 },
  ]);
  await new Promise((r) => setTimeout(r, 4));
  // 相机急转 180° 朝 +Z 高速移动 -> c_north_stale 落在背后且远离，应被自动取消
  const res = loader.updateCameraState({ eye: [0, 0, 0], forward: [0, 0, 1], velocity: [0, 0, 25], fovDeg: 60 });
  assert.ok(res.staleCanceled >= 1, '转向远离后应立即取消过时 P3 VM 预取');
  const settled = await Promise.allSettled(pref.tasks);
  assert.equal(settled[0].status, 'rejected');
  assert.equal(settled[0].reason.name, 'AbortError');
  assert.equal(settled[1].status, 'fulfilled');
  assert.equal(settled[1].value.header.clusterCount, 24);
  assert.ok(abortedSignals >= 1);

  // FTW2 64B 头 + ImageBitmap 零拷贝解码路径校验
  const ftw2 = await decodeBufferByKind(buildMockFtw2Bytes(), 'ftwater_bin');
  assert.equal(ftw2.value.header.magic, 'FTW2');
  assert.equal(ftw2.value.header.layerCount, 2);
  assert.equal(ftw2.transferables.length, 1);

  let closed = false;
  const bmpDec = await decodeBufferByKind(new ArrayBuffer(64), 'image_bitmap', {}, {
    createImageBitmapImpl: async () => ({ width: 32, height: 32, close() { closed = true; } }),
  });
  assert.equal(bmpDec.value.width, 32);
  assert.equal(bmpDec.transferables.length, 1);
  assert.equal(Object.values(bmpDec.value).some((v) => typeof v === 'function'), false, 'image_bitmap 返回体严禁含函数属性以防 Worker DataCloneError');
  bmpDec.value.imageBitmap.close();
  assert.equal(closed, true);
  loader.dispose();
});

test('TC-D155-03 [P0]: FtFrameBudgetQueue 严格遵守 1.5ms/帧 + 字节上限分帧消化，绝不冻结主线程', async () => {
  let simClock = 0;
  const q = createFtFrameBudgetQueue({ budgetMs: 1.5, maxBytesPerFrame: 1024 * 1024, nowMs: () => simClock });
  const uploaded = [];
  const jobs = [];
  for (let i = 0; i < 10; i += 1) {
    jobs.push(q.enqueue({
      id: `tex_${i}`, priority: i < 2 ? 0 : 2, byteLength: 100 * 1024, estimatedMs: 0.5,
      uploadFn: () => { simClock += 0.5; uploaded.push(i); return i; },
    }));
  }
  const f1 = q.pump(); // 3 × 0.5ms = 1.5ms
  const f2 = q.pump();
  const f3 = q.pump();
  const f4 = q.pump();
  assert.equal(f1.uploadedCount, 3);
  assert.ok(f1.elapsedMs <= 1.5, `单帧上传不得超出 1.5ms 预算: ${f1.elapsedMs}`);
  assert.equal(f2.uploadedCount, 3);
  assert.equal(f3.uploadedCount, 3);
  assert.equal(f4.uploadedCount, 1);
  assert.equal(f4.remainingCount, 0);
  await Promise.all(jobs);
  assert.equal(uploaded.length, 10);
  assert.ok(q.getStats().maxFrameUploadMs <= 1.5);
  q.dispose();
});

test('TC-D155-04 [P0]: 去重与动态提权 + HTTP Range 头 + 有界 LRU 自动 close ImageBitmap + 退避重试 + --no-commercial 零 404', async () => {
  let fetchCalls = 0, transientFails = 0;
  const seenRanges = [];
  const fetchImpl = async (url, { headers }) => {
    fetchCalls += 1;
    if (headers?.Range) seenRanges.push(headers.Range);
    if (url.includes('flaky') && transientFails === 0) {
      transientFails += 1;
      return { ok: false, status: 503, arrayBuffer: async () => new ArrayBuffer(0) };
    }
    await new Promise((r) => setTimeout(r, 8));
    return { ok: true, status: headers?.Range ? 206 : 200, arrayBuffer: async () => new ArrayBuffer(512) };
  };
  let bmpCloseCount = 0;
  const createImageBitmapImpl = async () => ({ width: 16, height: 16, close() { bmpCloseCount += 1; } });

  const loader = createFtAsyncAssetLoader({
    concurrency: 2, forceWorkerFallback: true, fetchImpl, createImageBitmapImpl,
    maxCacheBytes: 1500, noCommercialMode: true, maxRetries: 2, retryBaseDelayMs: 10,
  });

  // 1) --no-commercial 零 fetch 零 404 回退
  const nc = await loader.enqueue({ url: '/shared-assets/powerTextures/noise4layers.png', decodeType: 'image_bitmap' });
  assert.equal(nc.usedProceduralFallback, true);
  assert.equal(fetchCalls, 0, '--no-commercial 严禁发起商业资产网络请求');

  // 2) 在途 URL+Range 去重与优先级动态提升 (P3 -> P0)
  const pLow = loader.enqueue({ url: '/scene.ftvm', range: { start: 64, end: 575 }, priority: FT_ASYNC_PRIORITIES.PREFETCH });
  const pHigh = loader.enqueue({ url: '/scene.ftvm', range: { start: 64, end: 575 }, priority: FT_ASYNC_PRIORITIES.CRITICAL });
  const [r1, r2] = await Promise.all([pLow, pHigh]);
  assert.equal(r1.byteLength, 512);
  assert.equal(r2.byteLength, 512);
  assert.equal(fetchCalls, 1, '同 URL+Range 在途并发请求必须合并去重为 1 次 fetch');
  assert.equal(seenRanges[0], 'bytes=64-575');
  assert.equal(loader.getTelemetry().cache.priorityElevations, 1);

  // 3) 瞬时 503 自动指数退避重试成功
  const okRetry = await loader.enqueue({ url: '/flaky.bin' });
  assert.equal(okRetry.byteLength, 512);
  assert.equal(transientFails, 1);

  // 4) 有界 LRU 缓存超限自动淘汰并调用 ImageBitmap.close()
  await loader.enqueue({ url: '/img1.png', decodeType: 'image_bitmap' });
  await loader.enqueue({ url: '/img2.png', decodeType: 'image_bitmap' });
  await loader.enqueue({ url: '/img3.png', decodeType: 'image_bitmap' });
  assert.ok(loader.getTelemetry().cache.evictions >= 1, '超出 maxCacheBytes 必须触发 LRU 淘汰');
  assert.ok(bmpCloseCount >= 1, 'LRU 淘汰 ImageBitmap 必须自动 close() 防显存泄漏');
  loader.dispose();
});

test('TC-D155-05 [P0]: 自动联动 FtLoadingFlowChannel + 真 Worker Transferable 协议 + 4 轮 +0/+0 + 代码卫生与 L1 零 DOM 审计', async () => {
  assert.equal(typeof engineRoot.createFtAsyncAssetLoader, 'function');
  assert.equal(typeof engineRoot.asyncLoader.createFtAsyncAssetLoader, 'function');

  // 4 轮 create -> load -> pump -> dispose (+0/+0) + FtLoadingFlowChannel 联动
  for (let round = 0; round < 4; round += 1) {
    let terminated = 0, xferPassed = 0;
    const postedUrls = [];
    const mockWorkerFactory = () => ({
      onmessage: null, onerror: null,
      postMessage(msg) {
        if (msg.cmd !== 'run') return;
        postedUrls.push(msg.task.url);
        const ab = new ArrayBuffer(128);
        xferPassed += 1;
        setTimeout(() => this.onmessage?.({ data: { jobId: msg.jobId, ok: true, value: { kind: 'arraybuffer', buffer: ab, byteLength: 128 }, transferredCount: 1 } }), 2);
      },
      terminate() { terminated += 1; },
    });

    const ch = createFtLoadingFlowChannel({ flowId: `d155_${round}` });
    const snaps = [];
    const unsub = ch.subscribe((s) => snaps.push(s));
    let uploaded = 0;
    const loader = createFtAsyncAssetLoader({
      concurrency: 2, workerFactory: mockWorkerFactory, baseUrl: 'http://127.0.0.1:4181/examples/v1120.html', loadingChannel: ch, autoCompleteLoadingChannel: true,
    });
    assert.equal(loader.getTelemetry().workerPool.mode, 'worker');
    const p = loader.enqueueBatch([
      { id: 'w1', url: './w1.bin', onUpload: (d) => { uploaded += 1; return d; } },
      { id: 'w2', url: '/w2.bin', onUpload: (d) => { uploaded += 1; return d; } },
    ]);
    await new Promise((r) => setTimeout(r, 15));
    loader.pumpMainThreadUploads(2.0);
    await p;
    assert.equal(uploaded, 2);
    assert.equal(xferPassed, 2);
    assert.ok(postedUrls.includes('http://127.0.0.1:4181/examples/w1.bin'), `相对 URL 必须按页面 baseUrl 归一化: ${postedUrls}`);
    assert.ok(postedUrls.includes('http://127.0.0.1:4181/w2.bin'), `根相对 URL 必须按页面 origin 归一化: ${postedUrls}`);
    assert.equal(ch.getSnapshot().$schema, FT_LOADING_STATE_SCHEMA);
    assert.equal(ch.getSnapshot().presentation, FT_LOADING_PRESENTATIONS.HIDDEN);
    assert.ok(snaps.some((s) => s.presentation === FT_LOADING_PRESENTATIONS.CORNER_PILL));
    loader.dispose();
    assert.equal(terminated, 2, 'dispose() 必须终止全部 Worker 线程');
    unsub(); ch.dispose();
    assert.equal(ch.listenerCount, 0);
  }

  // 静态卫生与 L1 纯度红线审计
  const caps = [
    ['async-loader/FtAsyncLoadStrategies.js', 240],
    ['async-loader/FtAsyncDecodeWorker.js', 180],
    ['async-loader/FtAsyncWorkerPool.js', 240],
    ['async-loader/FtFrameBudgetQueue.js', 150],
    ['async-loader/FtAsyncLoadCache.js', 180],
    ['async-loader/FtAsyncAssetLoader.js', 280],
    ['async-loader/index.js', 60],
    ['tests/Decision155AsyncLoaderCore.test.mjs', 280],
  ];
  for (const [rel, maxL] of caps) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxL, `${rel}: ${lines}L 超出 ${maxL}L`);
    assert.equal(/\.innerHTML\s*[+]?=/.test(src), false, `${rel}: 禁止 .innerHTML`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel}: 禁止空 catch`);
    assert.equal(/(?<![a-zA-Z0-9_])[C-Zc-z]:[/\\]/.test(src), false, `${rel}: 禁止硬编码盘符`);
    if (rel.startsWith('async-loader/')) {
      assert.doesNotMatch(src, /\bdocument\.|from\s+['"]three['"]|from\s+['"][^'"]*(?:editor|build-deploy|remote-debugger)\//, `${rel}: 严禁依赖 DOM / Three / L4 开发期模块`);
    }
  }
  const workerSrc = fs.readFileSync(path.join(ROOT, 'async-loader/FtAsyncDecodeWorker.js'), 'utf8');
  assert.equal(/^\s*import\s+.*from\s+['"][^.\/]/m.test(workerSrc), false, 'FtAsyncDecodeWorker.js 严禁使用 bare specifier');
});
