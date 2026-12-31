// Decision156ShowcaseAndAsyncIdbQaE2E.test.mjs — 决策 #156 Wave 2 (T-20261230-026) 红军集成终验 E2E（<=340L）。
// 覆盖：1) 白盒审计 + 4 轮 AsyncLoader×JobSystem×IDB 销毁 +0/+0 + IDB 零拷贝 ArrayBuffer Transferable；
//       2) 隔离无锁 Chromium 实测新版 5 域 15 旗舰展示台零滚动/v1110独立剥离/搜索归档/深链兼容/域 05 自动收侧栏/uncapped=1透传/双视口 0 px² 重叠；
//       3) 隔离无锁 Chromium 实测 v1150 真 Web Worker + JobSystem 批处理 + 真浏览器 IndexedDB 真 Page.reload() 零网络热命中与清空重回冷加载 + --no-commercial 0-404；
//       4) 实拍并保留 FTEngine/tmp/d156-verify/ 2 张 1440×810 高清验真图。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SafeCdpClient, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';
import { createFtAsyncAssetLoader } from '../async-loader/index.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd156-verify');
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

test('D156-QA-01: 白盒行预算/卫生/IDB零拷贝移交审计 + 4 轮 AsyncLoader×JobSystem×IDB 销毁 +0/+0', async () => {
  const loaderSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'async-loader', 'FtAsyncAssetLoader.js'), 'utf8');
  assert.ok(loaderSrc.split(/\r?\n/).length <= 280, 'FtAsyncAssetLoader.js 超 280L');
  assert.ok(loaderSrc.includes('rawBytes: idbHit.buffer.slice(0)'), 'IDB 热命中须直传 ArrayBuffer 以启用 Worker Transferable 零拷贝');

  const rtSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'async-streaming', 'V1150StreamingDemoRuntime.js'), 'utf8');
  assert.ok(rtSrc.split(/\r?\n/).length <= 340, 'V1150StreamingDemoRuntime.js 超 340L');

  const fakeBuf = new ArrayBuffer(8192);
  new Uint8Array(fakeBuf).set([0x46, 0x54, 0x56, 0x4d]);
  new DataView(fakeBuf).setUint32(4, 2, true);
  for (let round = 0; round < 4; round += 1) {
    const loader = createFtAsyncAssetLoader({
      concurrency: 2, forceWorkerFallback: true,
      enableIndexedDbCache: true, enableIndexedDbMemoryFallback: true, indexedDbFactory: null,
      enableJobBatchBridge: true,
      fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => fakeBuf.slice(0) }),
    });
    const [res] = await loader.enqueueBatch([
      { id: `r${round}`, url: `http://local/r${round}.ftvm`, cacheKey: `k_${round}`, decodeType: 'ftvm_cluster', useJobBatch: true, awaitPersistentWrite: true },
    ]);
    assert.ok(res?.jobBatchMeta?.sliceCount >= 1);
    await loader.flushPersistentWrites();
    loader.dispose();
    const tel = loader.getTelemetry();
    assert.equal(tel.disposed, true);
    assert.equal(tel.activeCount, 0);
    assert.equal(tel.jobSystem.disposed, true);
    assert.equal(tel.indexedDb.disposed, true);
  }
});

test('D156-QA-02: 隔离无锁 Chromium 实测新版 5 域 15 旗舰展示台 + v1150 真 Worker/JobSystem/IndexedDB 真 reload 热命中与清空 + 2 张 1440×810 高清留档', { timeout: 150000 }, async () => {
  const browserExe = findBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行决策 #156 真机终验');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const commPort = await findFreePort(), ncPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d156-qa-'));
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

    // ─── Part 1: 新版 5 域 15 旗舰展示台实机终验 + 高清图 #1 ───
    const evShow = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/showcase.html` });
    for (let i = 0; i < 60; i += 1) {
      if (await cdp.eval('Boolean(window.__ftShowcase && document.querySelectorAll(".dom-card").length === 5)')) break;
      await sleep(80);
    }
    const ovInfo = await cdp.eval(`(() => {
      const nav = document.getElementById('nav-tree');
      const helpBtn = document.querySelector('.ft-help-fab, [data-ft-help-btn]');
      const topbar = document.querySelector('.ft-slim-topbar');
      const cards = Array.from(document.querySelectorAll('.dom-card, .bnd-card'));
      const rectOverlap = (a, b) => {
        if (!a || !b) return 0;
        const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        return x * y;
      };
      const tRect = topbar?.getBoundingClientRect();
      const hRect = helpBtn?.getBoundingClientRect();
      const maxTopOv = cards.reduce((m, el) => Math.max(m, rectOverlap(tRect, el.getBoundingClientRect())), 0);
      return {
        theme: document.documentElement.dataset.ftTheme,
        domainGroups: document.querySelectorAll('#nav-tree .domain-group').length,
        flagshipBtns: document.querySelectorAll('#nav-tree .feat-btn').length,
        hasV1110InNav: Boolean(document.querySelector('#nav-tree [data-feat-id="souls-dark-fantasy-slice"]')),
        hasSliceCard: Boolean(document.querySelector('.bnd-card .slice-row')),
        navOverflowPx: nav ? Math.max(0, nav.scrollHeight - nav.clientHeight) : 999,
        maxTopOv,
        helpVisible: Boolean(hRect && hRect.width > 0),
        apiCount: window.__ftShowcase.featureCount,
        archiveCount: window.__ftShowcase.archiveCount,
      };
    })()`);
    assert.equal(ovInfo.theme, 'song_dunhuang', '展示台默认必须为宋韵敦煌主题');
    assert.equal(ovInfo.domainGroups, 5, '左侧目录必须严格为 5 大引擎域');
    assert.equal(ovInfo.flagshipBtns, 15, '左侧目录必须严格为 15 王牌旗舰');
    assert.equal(ovInfo.apiCount, 15);
    assert.ok(ovInfo.archiveCount >= 22, `历史归档数量应 >=22，实测 ${ovInfo.archiveCount}`);
    assert.equal(ovInfo.hasV1110InNav, false, 'v1110 必须已剥离出左侧 5 大引擎域');
    assert.equal(ovInfo.hasSliceCard, true, '总览边界卡必须展示独立切片入口');
    assert.ok(ovInfo.navOverflowPx <= 2, `1440×810 下左侧 15 旗舰目录须零滚动溢出，实测溢出 ${ovInfo.navOverflowPx}px`);
    assert.equal(ovInfo.maxTopOv, 0, '顶栏与总览卡片必须严格 0 px² 重叠');

    // 实拍 #1：新版 5 域 15 旗舰宋韵敦煌总览
    const p1 = path.join(VERIFY_DIR, '01_showcase_curated_15_flagships_live.png');
    fs.writeFileSync(p1, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    // 1280×720 双视口零顶栏验证（决策 #165 已彻底移除 40px 顶部黑条，总览直顶 0px）
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await sleep(120);
    const ov1280 = await cdp.eval(`(() => {
      const tb = document.querySelector('.ft-slim-topbar')?.getBoundingClientRect();
      const op = document.getElementById('overview-pane')?.getBoundingClientRect();
      return { tbH: tb ? Math.round(tb.height) : 0, opTop: op ? Math.round(op.top) : -1 };
    })()`);
    assert.equal(ov1280.tbH, 0);
    assert.ok(ov1280.opTop >= 0 && ov1280.opTop <= 2, '1280×720 下极简无顶栏总览区应紧贴顶部 0px');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });

    // 搜索召回 22 个归档 + 归档抽屉展开
    const arcCheck = await cdp.eval(`(() => {
      const inp = document.getElementById('search-input');
      inp.value = 'ftwater-powerwater';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const recallTxt = document.querySelector('#nav-tree .arc-trigger')?.textContent || '';
      window.__ftShowcase.openArchiveModal('');
      const open = document.getElementById('archive-modal').classList.contains('open');
      const items = document.querySelectorAll('#archive-body .arc-item').length;
      document.getElementById('btn-close-archive').click();
      return { recallTxt, open, items };
    })()`);
    assert.ok(arcCheck.recallTxt.includes(String(ovInfo.archiveCount)) && arcCheck.recallTxt.includes('1'), `搜索应召回历史归档: ${arcCheck.recallTxt}`);
    assert.equal(arcCheck.open, true);
    assert.equal(arcCheck.items, ovInfo.archiveCount);

    // 深链 ?feature=ftwater-powerwater 兼容直达（决策 #165 移除顶栏后通过 activeFeatureId 与 iframe src 直验）
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/showcase.html?feature=ftwater-powerwater` });
    for (let i = 0; i < 60; i += 1) {
      if (await cdp.eval('Boolean(document.getElementById("demo-frame")?.contentDocument?.querySelector("canvas"))')) break;
      await sleep(100);
    }
    const legacyInfo = await cdp.eval(`({
      activeId: window.__ftShowcase?.getActiveFeatureId?.() || '',
      src: document.getElementById('demo-frame')?.src || '',
      reloadShown: document.getElementById('btn-reload')?.style?.display !== 'none',
    })`);
    assert.equal(legacyInfo.activeId, 'ftwater-powerwater', `历史归档深链应激活 ftwater-powerwater，实得: ${legacyInfo.activeId}`);
    assert.ok(legacyInfo.src.includes('v0880-ftwater-powerwater-refraction-demo.html'));
    assert.equal(legacyInfo.reloadShown, true, '加载归档页面后左侧栏底部重载按钮应可见');

    // 进入域 05 (v1100) 自动折叠左侧栏 + uncapped=1 透传至域 03 (v1150)
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/showcase.html?feature=gom-data-driven-editor` });
    for (let i = 0; i < 60; i += 1) {
      if (await cdp.eval('Boolean(window.__ftShowcase?.getActiveFeatureId?.() === "gom-data-driven-editor")')) break;
      await sleep(80);
    }
    assert.equal(await cdp.eval('window.__ftShowcase.isSidebarCollapsed()'), true, '进入域 05 v1100 必须自动折叠左侧栏');

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/showcase.html?feature=async-streaming-loader&uncapped=1` });
    for (let i = 0; i < 60; i += 1) {
      if (await cdp.eval('Boolean(document.getElementById("demo-frame")?.src?.includes("v1150"))')) break;
      await sleep(80);
    }
    assert.ok((await cdp.eval('document.getElementById("demo-frame")?.src || ""')).includes('uncapped=1'), '展示台必须透传 uncapped=1 至 v1150 iframe');
    const diagShow = sliceDiag(evShow);
    assert.deepEqual(diagShow.errs, [], `展示台报错: ${JSON.stringify(diagShow.errs)}`);
    assert.deepEqual(diagShow.httpBad, [], `展示台 HTTP 错误: ${JSON.stringify(diagShow.httpBad)}`);

    // ─── Part 2: 卸载前序 showcase iframe 并清空同源 IndexedDB，根除并发竞争后实测 v1150 冷加载→reload 热命中 ───
    await cdp.eval(`(async () => {
      const fr = document.getElementById('demo-frame'); if (fr) fr.src = 'about:blank';
      await new Promise((r) => setTimeout(r, 120));
      await new Promise((res) => { const req = indexedDB.deleteDatabase('ftengine_v1150_stream_cache_v1'); req.onsuccess = req.onerror = req.onblocked = () => res(true); });
    })()`);
    const evV1150 = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/v1150-async-streaming-loader-demo.html` });
    let telCold = null;
    for (let i = 0; i < 140; i += 1) {
      telCold = await cdp.eval('window.__FT_V1150_API__?.getTelemetry?.() || null');
      if ((telCold?.chunkCounts?.ready || 0) >= 64 && (telCold?.indexedDb?.idbWrites || 0) >= 64) break;
      await sleep(100);
    }
    assert.equal(telCold?.chunkCounts?.ready, 64, 'v1150 首次冷加载 64 块必须全就绪');
    assert.equal(telCold.workerPool.mode, 'worker', 'v1150 必须启用真 Web Worker');
    assert.ok(telCold.jobSystem.jobBatchesDispatched >= 64, `JobSystem 批处理次数应 >=64，实得 ${telCold.jobSystem.jobBatchesDispatched}`);
    assert.ok(telCold.jobSystem.jobChunksProcessed >= 128, `JobSystem 分块处理数应 >=128，实得 ${telCold.jobSystem.jobChunksProcessed}`);
    assert.equal(telCold.indexedDb.degradedMode, false, `真浏览器 IndexedDB 不得降级: ${telCold.indexedDb.degradedReason}`);
    assert.ok(telCold.indexedDb.idbWrites >= 64, `首次冷启动必须持久化写入 >=64 块至 IndexedDB，实得 ${telCold.indexedDb.idbWrites}`);

    // 真正 Page.reload() 检验跨刷新真实 IndexedDB 零网络热命中！
    await cdp.send('Page.reload', { ignoreCache: true });
    let telWarm = null;
    for (let i = 0; i < 140; i += 1) {
      telWarm = await cdp.eval('window.__FT_V1150_API__?.getTelemetry?.() || null');
      if ((telWarm?.chunkCounts?.ready || 0) >= 64) break;
      await sleep(100);
    }
    await sleep(250);
    telWarm = await cdp.eval('window.__FT_V1150_API__.getTelemetry()');
    assert.equal(telWarm.chunkCounts.ready, 64, 'reload 后 64 块必须全部就绪');
    assert.equal(telWarm.indexedDb.degradedMode, false);
    assert.equal(telWarm.indexedDb.idbHits, 64, `真 Page.reload() 后必须 64/64 命中真实 IndexedDB，实得 ${telWarm.indexedDb.idbHits}`);
    assert.equal(telWarm.indexedDb.hitRate, 1, '真 Page.reload() 后 IDB 命中率必须为 100%');
    assert.equal(telWarm.networkFetches, 0, `真 Page.reload() 命中 IDB 后网络拉取数必须严格为 0，实得 ${telWarm.networkFetches}`);
    assert.ok(telWarm.jobSystem.jobBatchesDispatched >= 64, 'IDB 热命中后仍应经过 JobSystem 分块解包');

    // 实拍 #2：滚动左侧遥测栏完整露出 JobSystem 批遥测与 IDB 100% 零网络热命中读数
    await cdp.eval('const p = document.getElementById("panel"); if (p) p.scrollTop = 160;');
    await sleep(100);
    const p2 = path.join(VERIFY_DIR, '02_v1150_jobsystem_indexeddb_warm_hit.png');
    fs.writeFileSync(p2, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    // 清空 IndexedDB 后再次真 Page.reload() 必须重回冷加载（idbHits === 0, networkFetches === 64）
    await cdp.eval('window.__FT_V1150_API__.clearIndexedDbCache()');
    await cdp.send('Page.reload', { ignoreCache: true });
    let telAfterClear = null;
    for (let i = 0; i < 140; i += 1) {
      telAfterClear = await cdp.eval('window.__FT_V1150_API__?.getTelemetry?.() || null');
      if ((telAfterClear?.chunkCounts?.ready || 0) >= 64) break;
      await sleep(100);
    }
    assert.equal(telAfterClear.chunkCounts.ready, 64);
    assert.equal(telAfterClear.indexedDb.idbHits, 0, '清空 IDB 后 reload 应重回冷加载（idbHits === 0）');
    assert.equal(telAfterClear.networkFetches, 64, '清空 IDB 后 reload 应重新拉取全部 64 块');

    const diagV1150 = sliceDiag(evV1150);
    assert.deepEqual(diagV1150.errs, [], `v1150 报错: ${JSON.stringify(diagV1150.errs)}`);
    assert.deepEqual(diagV1150.httpBad, [], `v1150 HTTP 错误: ${JSON.stringify(diagV1150.httpBad)}`);

    // ─── Part 3: --no-commercial 零 404 (v1150) & 双图 PNG 校验 ───
    const evNc = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${ncPort}/examples/v1150-async-streaming-loader-demo.html?mode=no-commercial` });
    await sleep(900);
    const diagNc = sliceDiag(evNc);
    assert.deepEqual(diagNc.urls.filter((u) => /\/shared-assets\//i.test(u)), [], '--no-commercial 严禁请求 /shared-assets/*');
    assert.deepEqual(diagNc.httpBad, [], `--no-commercial HTTP 错误: ${JSON.stringify(diagNc.httpBad)}`);
    assert.deepEqual(diagNc.errs, [], `--no-commercial 报错: ${JSON.stringify(diagNc.errs)}`);

    for (const fp of [p1, p2]) {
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
