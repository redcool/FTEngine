// Decision155AsyncLoaderQaE2E.test.mjs — 决策 #155 Wave 3 (T-20261230-022) 独立异步流式加载组件红军终验 E2E（<=340L）。
// 覆盖：1) C1 白盒架构/卫生/0 逆向依赖 + V1150StreamingDemoRuntime 材质几何全释放 + 4 轮 +0/+0 & ImageBitmap.close()（含上传中取消/覆写/淘汰/销毁）；
//       2) C2 隔离无锁 Chromium 真机实测 v1150 (真 Web Worker + Transferable + 近景严格早于远景 + 转向取消 stalePrefetchCanceled>0 + LRU 淘汰)
//          + v0920 (Worker 零拷贝预取 0 报错) + v1120 (首帧瞬出 0 拉 .ftwater.bin + 按需 Worker 懒加载 + 二次切轨缓存命中 0 重复下载) + --no-commercial 0-404；
//       3) C3 实拍并保留 3 张 1440×810 高清图于 FTEngine/tmp/d155-async-loader-verify/。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SafeCdpClient, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';
import { createFtAsyncAssetLoader, createFtAsyncLoadCache, FT_ASYNC_PRIORITIES } from '../async-loader/index.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd155-async-loader-verify');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
    s.on('error', rej);
  });
}

function findBrowserExe() {
  const pf = process.env.PROGRAMFILES || '';
  const pf86 = process.env['PROGRAMFILES(X86)'] || '';
  const lad = process.env.LOCALAPPDATA || '';
  for (const p of [
    process.env.CHROME_PATH,
    pf && path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    lad && path.join(lad, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    pf && path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean)) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(url)).ok) return; } catch (err) { void err; }
    await sleep(120);
  }
  throw new Error(`HTTP timeout: ${url}`);
}

test('D155-QA-01 [C1]: 白盒架构/卫生/V1150全量dispose审计 + 4轮+0/+0 + ImageBitmap.close()全路径防泄漏', async () => {
  const loaderDir = path.join(ENGINE_ROOT, 'async-loader');
  const files = fs.readdirSync(loaderDir).filter((f) => f.endsWith('.js')).sort();
  assert.ok(files.length >= 7, 'async-loader 应包含全部 7 份独立核心模块');

  const forbidImportRe = /\bfrom\s+['"][^'"]*(?:editor|build-deploy|remote-debugger|three)['"]/i;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /\b[A-Za-z]:[\\/]|file:\/\/\/[A-Za-z]:/i;

  for (const f of files) {
    const raw = fs.readFileSync(path.join(loaderDir, f), 'utf8');
    assert.ok(raw.split(/\r?\n/).length <= 360, `async-loader/${f} 超 360L`);
    assert.equal(forbidImportRe.test(raw), false, `async-loader/${f} 严禁逆向导入 editor/build-deploy/remote-debugger/three`);
    assert.equal(emptyCatchRe.test(raw), false, `async-loader/${f} 严禁空 catch`);
    assert.equal(driveRe.test(raw), false, `async-loader/${f} 严禁盘符`);
    assert.equal(/\.innerHTML\b/.test(raw), false, `async-loader/${f} 严禁 .innerHTML`);
  }

  const workerSrc = fs.readFileSync(path.join(loaderDir, 'FtAsyncDecodeWorker.js'), 'utf8');
  assert.ok(workerSrc.includes('self.postMessage(') && workerSrc.includes('transferables'), 'Worker 必须使用 Transferable List 零拷贝移交');

  // PM_Ops 白盒靶点：V1150StreamingDemoRuntime.js:dispose() 必须释放 64 块双材质与全部辅助网格几何/材质
  const rtSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'async-streaming', 'V1150StreamingDemoRuntime.js'), 'utf8');
  assert.ok(rtSrc.split(/\r?\n/).length <= 340, 'V1150StreamingDemoRuntime.js 超 340L');
  assert.ok(rtSrc.includes('chunks[i].mat.dispose()') && rtSrc.includes('chunks[i].cap.material.dispose()'), 'V1150 dispose 必须释放全部 64 块材质');
  assert.ok(rtSrc.includes('[ground, gridHelper, proxRing, frustumMesh, predMarker, velLine]'), 'V1150 dispose 必须释放地面与全部辅助几何材质');

  // 4 轮构建/销毁 + ImageBitmap.close() 全路径（缓存覆写 + LRU 淘汰 + 上传队列取消 + dispose）
  let createdBitmaps = 0, closedBitmaps = 0;
  const mockCreateBitmap = async () => {
    createdBitmaps += 1;
    let closed = false;
    return { width: 32, height: 32, close() { if (!closed) { closed = true; closedBitmaps += 1; } } };
  };
  for (let round = 0; round < 4; round += 1) {
    const loader = createFtAsyncAssetLoader({
      concurrency: 2, forceWorkerFallback: true, maxCacheBytes: 6000,
      createImageBitmapImpl: mockCreateBitmap,
      fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array(256).buffer }),
    });
    // 1) 写入 3 张触发 LRU 淘汰
    for (let k = 0; k < 3; k += 1) {
      await loader.enqueue({ id: `bmp_${k}`, url: `/mock/t${k}.png`, decodeType: 'image_bitmap', priority: FT_ASYNC_PRIORITIES.HIGH });
    }
    // 2) 上传队列排期中取消，验证不会泄漏未关闭 ImageBitmap
    const hCancel = loader.enqueue({
      id: 'bmp_mid_cancel', url: '/mock/cancel.png', decodeType: 'image_bitmap',
      priority: FT_ASYNC_PRIORITIES.NORMAL, bypassCache: true,
      onUpload: (d) => d,
    });
    await sleep(15);
    hCancel.cancel();
    await hCancel.catch(() => {});
    // 3) Cache 覆写释放旧 bitmap
    const cache = createFtAsyncLoadCache({ maxBytes: 16384 });
    const b1 = await mockCreateBitmap(), b2 = await mockCreateBitmap();
    cache.set('dup', { imageBitmap: b1, byteLength: 4096 }, { byteLength: 4096 });
    cache.set('dup', { imageBitmap: b2, byteLength: 4096 }, { byteLength: 4096 });
    assert.equal(cache.getStats().closedBitmapCount, 1, 'Cache 覆写必须关闭旧 ImageBitmap 并计数');
    cache.dispose();
    loader.dispose();
    assert.equal(loader.getTelemetry().disposed, true);
    assert.equal(loader.getTelemetry().activeCount, 0);
  }
  assert.equal(closedBitmaps, createdBitmaps, `4 轮后 ImageBitmap 未全部关闭: created=${createdBitmaps} closed=${closedBitmaps}`);
});

test('D155-QA-02 [C2/C3]: 隔离无锁 Chromium 实测 v1150(真Worker/近景优先/转向取消/LRU) + v0920 + v1120(懒加载+二次命中) + --no-commercial + 3高清留档', { timeout: 150000 }, async () => {
  const browserExe = findBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行真机多页终验');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const commPort = await findFreePort(), ncPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d155-qa-'));
  const commSrv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(commPort)], { cwd: ENGINE_ROOT, stdio: 'pipe' });
  const ncSrv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(ncPort), '--no-commercial'], { cwd: ENGINE_ROOT, stdio: 'pipe' });
  const chromeProc = spawn(browserExe, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-frame-rate-limit', '--disable-gpu-vsync', '--enable-webgl', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
    '--window-size=1440,810', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`, 'about:blank',
  ], { stdio: 'pipe' });

  let cdp = null;
  try {
    await Promise.all([
      waitHttpOk(`http://127.0.0.1:${commPort}/__ft_health`, 15000),
      waitHttpOk(`http://127.0.0.1:${ncPort}/__ft_health`, 15000),
      waitHttpOk(`http://127.0.0.1:${cdpPort}/json/version`, 15000),
    ]);
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || list[0];
    const events = [];
    cdp = new SafeCdpClient(page.webSocketDebuggerUrl, { defaultTimeoutMs: 30000, onEvent: (m) => { if (m.method) events.push(m); } });
    await cdp.ready;
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Network.enable'); await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });

    const sliceDiag = (from) => {
      const errs = [], httpBad = [], urls = [];
      for (let i = from; i < events.length; i += 1) {
        const e = events[i];
        if (e.method === 'Runtime.exceptionThrown') errs.push(e.params?.exceptionDetails?.text || 'exception');
        if (e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error') {
          errs.push((e.params.args || []).map((a) => a.value ?? a.description).join(' '));
        }
        if (e.method === 'Network.requestWillBeSent') urls.push(e.params?.request?.url || '');
        if (e.method === 'Network.responseReceived' && e.params?.response?.status >= 400) {
          httpBad.push({ status: e.params.response.status, url: e.params.response.url });
        }
      }
      return { errs, httpBad, urls };
    };

    // ─── Stage A: v1150 真 Web Worker + 相机周围优先 + 转向取消 + LRU + 高清图 #1 ───
    const evA = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/v1150-async-streaming-loader-demo.html` });
    for (let i = 0; i < 80; i += 1) {
      if (await cdp.eval('Boolean(window.__FT_V1150_API__)')) break;
      await sleep(80);
    }
    // 等所有 64 块就绪核验近景严格早于远景顺序 + 真 Worker Transferable
    let t1150 = null;
    for (let i = 0; i < 120; i += 1) {
      t1150 = await cdp.eval('window.__FT_V1150_API__.getTelemetry()');
      if ((t1150?.chunkCounts?.ready || 0) >= 64) break;
      await sleep(100);
    }
    assert.equal(t1150?.chunkCounts?.ready, 64, 'v1150 64 块 VM 簇必须全部就绪');
    assert.equal(t1150.workerPool.mode, 'worker', 'v1150 必须运行在真实浏览器 Web Worker 模式');
    assert.ok(t1150.workerPool.spawnedWorkers >= 2, `Worker 池应至少启动 2 线程，实得 ${t1150.workerPool.spawnedWorkers}`);
    assert.ok(t1150.workerPool.zeroCopyTransferCount >= 64, `Transferable 零拷贝次数应 >=64，实得 ${t1150.workerPool.zeroCopyTransferCount}`);

    const orderList = await cdp.eval('window.__FT_V1150_API__.getChunkReadyOrder()');
    const nearFrustum = orderList.filter((c) => c.row >= 4 && c.row <= 6 && c.col >= 2 && c.col <= 5);
    const farEdge = orderList.filter((c) => c.row <= 1);
    const avgNear = nearFrustum.reduce((s, c) => s + c.readyOrder, 0) / nearFrustum.length;
    const avgFar = farEdge.reduce((s, c) => s + c.readyOrder, 0) / farEdge.length;
    assert.ok(avgNear < avgFar, `视锥近景平均就绪序号(${avgNear.toFixed(1)})必须严格早于远景(${avgFar.toFixed(1)})`);

    // 实拍 #1：重放并在流式波纹扩散中抓拍（近景天青就绪 + 视锥前方泥金解码中）
    await cdp.eval('window.__FT_V1150_API__.resetAndReplay({ keepCache: false })');
    for (let i = 0; i < 40; i += 1) {
      const cc = await cdp.eval('window.__FT_V1150_API__.getStateCounts()');
      if ((cc?.ready || 0) >= 18 && (cc?.ready || 0) <= 52) break;
      await sleep(35);
    }
    const p1 = path.join(VERIFY_DIR, '01_v1150_camera_proximity_streaming_wave.png');
    fs.writeFileSync(p1, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    // 等待全部就绪后实测转向取消 & LRU 淘汰
    for (let i = 0; i < 100; i += 1) {
      if ((await cdp.eval('window.__FT_V1150_API__.getStateCounts().ready')) >= 64) break;
      await sleep(80);
    }
    const evictedNow = await cdp.eval('window.__FT_V1150_API__.triggerLruEvict()');
    assert.ok(evictedNow > 0, `触发有界 LRU 应淘汰区块，实得 ${evictedNow}`);
    await cdp.eval('window.__FT_V1150_API__.runFlyTurnDemo()');
    await sleep(750);
    const tAfterFly = await cdp.eval('window.__FT_V1150_API__.getTelemetry()');
    assert.ok(tAfterFly.stalePrefetchCanceled > 0, `180° 急转后必须产生 stalePrefetchCanceled > 0，实得 ${tAfterFly.stalePrefetchCanceled}`);
    assert.ok(tAfterFly.canceledCount > 0);
    const diagA = sliceDiag(evA);
    assert.deepEqual(diagA.errs, [], `v1150 报错: ${JSON.stringify(diagA.errs)}`);
    assert.deepEqual(diagA.httpBad, [], `v1150 HTTP 错误: ${JSON.stringify(diagA.httpBad)}`);

    // ─── Stage B: v0920 FT-VM 真机接入 Worker 流式加载 + 高清图 #2 ───
    const evB = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    let vmReady = false;
    for (let i = 0; i < 200; i += 1) {
      vmReady = await cdp.eval(`Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`);
      if (vmReady) break;
      await sleep(150);
    }
    assert.equal(vmReady, true, 'v0920 FT-VM 未在预期时间内就绪');
    await sleep(1350);
    const vmTel = await cdp.eval('window.__FT_REAL_NANITE_API__.getAsyncLoaderTelemetry()');
    assert.equal(vmTel.workerPool.mode, 'worker', 'v0920 必须走真实 Web Worker 解码');
    assert.ok(vmTel.completedCount >= 8, `v0920 Worker 已完成资产数应 >=8，实得 ${vmTel.completedCount}`);
    assert.ok(vmTel.workerPool.zeroCopyTransferCount >= 8, 'v0920 必须产生 Transferable 零拷贝移交');
    const p2 = path.join(VERIFY_DIR, '02_v0920_ftvm_worker_cluster_prefetch.png');
    fs.writeFileSync(p2, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    const diagB = sliceDiag(evB);
    assert.deepEqual(diagB.errs, [], `v0920 报错: ${JSON.stringify(diagB.errs)}`);
    assert.deepEqual(diagB.httpBad, [], `v0920 HTTP 错误: ${JSON.stringify(diagB.httpBad)}`);

    // ─── Stage C: v1120 FTWater 2.0 瞬出 + 0 拉 .ftwater.bin + 按需 Worker 加载 + 二次切轨 LRU 零重拉 + 高清图 #3 ───
    const evC0 = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/v1120-ftwater2-crest-fft-and-baked-demo.html` });
    let wReady = false;
    for (let i = 0; i < 120; i += 1) {
      if (await cdp.eval('Boolean(window.__FT_WATER2_API__?.ready)')) { wReady = true; break; }
      await sleep(80);
    }
    assert.equal(wReady, true, 'v1120 未在预期时间内就绪');
    const wStats0 = await cdp.eval('window.__FT_WATER2_API__.getStats()');
    const wTel0 = await cdp.eval('window.__FT_WATER2_API__.getAsyncLoaderTelemetry()');
    assert.equal(wStats0.powerTexturesLoadedCount, 5);
    assert.equal(wTel0.workerPool.mode, 'worker', 'v1120 贴图解码必须走真实 Web Worker');
    assert.deepEqual(sliceDiag(evC0).urls.filter((u) => /\.ftwater\.bin/i.test(u)), [], 'v1120 首屏严禁拉取 .ftwater.bin');

    await cdp.eval('window.__FT_WATER2_API__.setCameraPreset("vista"); window.__FT_WATER2_API__.stepDeterministic(0.08, 6);');
    await sleep(180);
    const p3 = path.join(VERIFY_DIR, '03_v1120_ftwater2_async_instant_frame.png');
    fs.writeFileSync(p3, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    // 首次切 blender_baked -> 经真实 Web Worker 按需下载+解码 calm_coastal (8MB+)；切 open_ocean 再切回 calm_coastal -> 命中 LRU，Worker 0 重复解码/下载
    const telPreBake = await cdp.eval('window.__FT_WATER2_API__.getAsyncLoaderTelemetry()');
    await cdp.eval('window.__FT_WATER2_API__.setTrack("blender_baked")');
    const stBake1 = await cdp.eval('window.__FT_WATER2_API__.getStats()');
    const telBake1 = await cdp.eval('window.__FT_WATER2_API__.getAsyncLoaderTelemetry()');
    assert.equal(stBake1.activeTrack, 'blender_baked');
    assert.equal(stBake1.hasBakedGpuTextures, true);
    assert.ok(telBake1.totalBytesLoaded - telPreBake.totalBytesLoaded >= 8 * 1024 * 1024, '首次切 blender_baked 必须经 Worker 按需下载 calm_coastal (>=8MB)');
    assert.ok(telBake1.workerPool.completedJobs >= telPreBake.workerPool.completedJobs + 2, '首次切 blender_baked 必须由真 Worker 完成 FTW2 解码');

    await cdp.eval('window.__FT_WATER2_API__.setBakedTier("open_ocean")');
    const telPreHit = await cdp.eval('window.__FT_WATER2_API__.getAsyncLoaderTelemetry()');
    await cdp.eval('window.__FT_WATER2_API__.setBakedTier("calm_coastal")');
    const telAfterHit = await cdp.eval('window.__FT_WATER2_API__.getAsyncLoaderTelemetry()');
    assert.equal(telAfterHit.workerPool.completedJobs, telPreHit.workerPool.completedJobs, '二次切回 calm_coastal 必须 100% 命中 LRU 缓存、0 重复 Worker 网络拉取');
    assert.ok(telAfterHit.cache.hits >= telPreHit.cache.hits + 2, `二次切回 calm_coastal LRU 缓存命中增量应 >=2，实得 ${telAfterHit.cache.hits - telPreHit.cache.hits}`);
    const diagC = sliceDiag(evC0);
    assert.deepEqual(diagC.errs, [], `v1120 报错: ${JSON.stringify(diagC.errs)}`);
    assert.deepEqual(diagC.httpBad, [], `v1120 HTTP 错误: ${JSON.stringify(diagC.httpBad)}`);

    // ─── Stage D: --no-commercial 零 404 (v1150 + v1120) ───
    const evNc = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${ncPort}/examples/v1150-async-streaming-loader-demo.html?mode=no-commercial` });
    await sleep(900);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${ncPort}/examples/v1120-ftwater2-crest-fft-and-baked-demo.html` });
    for (let i = 0; i < 80; i += 1) { if (await cdp.eval('Boolean(window.__FT_WATER2_API__?.ready)')) break; await sleep(80); }
    const diagNc = sliceDiag(evNc);
    assert.deepEqual(diagNc.urls.filter((u) => /\/shared-assets\//i.test(u)), [], '--no-commercial 严禁请求 /shared-assets/*');
    assert.deepEqual(diagNc.httpBad, [], `--no-commercial HTTP 错误: ${JSON.stringify(diagNc.httpBad)}`);
    assert.deepEqual(diagNc.errs, [], `--no-commercial 报错: ${JSON.stringify(diagNc.errs)}`);

    // ─── Stage E: 3 张 1440×810 高清留档图校验 ───
    for (const fp of [p1, p2, p3]) {
      const buf = fs.readFileSync(fp);
      assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(buf.readUInt32BE(16), 1440);
      assert.equal(buf.readUInt32BE(20), 810);
      assert.ok(buf.byteLength > 80_000, `${path.basename(fp)} 体积过小: ${buf.byteLength}B`);
    }
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc: commSrv, userDataDir: profileDir });
    try { ncSrv.kill(); ncSrv.unref?.(); } catch (err) { void err; }
  }
});
