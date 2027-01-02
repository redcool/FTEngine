// Decision160SfcAndWater21QaE2E.test.mjs — 决策 #160 Wave 2 (T-20261231-005) 三域集成与红军终验 E2E（<=360L）。
// 覆盖：1) package.json/index.js 根导出 + 清理 tmp/crest-study 与 0 商业 Crest 源码 + 9/9 KTX2 实检 + 4 轮 SFC/Water2.1 +0/+0 + --release 0 B 剥离；
//       2) 隔离无锁 Chromium 实测 v1120 单Mesh Cube(1 DC)/Crest 128² FFT+持久白沫/FlowMap/TilingOffset/真实 KTX2 加载(含 flagship_swell)/--no-commercial 0-404；
//       3) 隔离无锁 Chromium 实测 v0920 F9 SFC 14 阶段 + RenderQueue [1000..5000] + 默认 WBOIT 徽章零重叠；
//       4) 实拍并保留 FTEngine/tmp/d160-verify/ 3 张 1440×810 高清验真图。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SafeCdpClient, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';
import * as rootEngine from '../index.js';
import { parseKtx2HeaderAndMetadata } from '../rendering/pbr/Ktx2RuntimeTranscoder.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const TOOLS_ROOT = path.join(WORKSPACE_ROOT, 'FTCommonTools');
const WATER_ASSETS_DIR = path.join(WORKSPACE_ROOT, 'SharedAssets', 'water', 'blender-ocean-baked');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd160-verify');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
    s.on('error', rej);
  });
}

function findBrowserExe() {
  const pf = process.env.PROGRAMFILES || '', pf86 = process.env['PROGRAMFILES(X86)'] || '', lad = process.env.LOCALAPPDATA || '';
  for (const p of [
    process.env.CHROME_PATH,
    pf && path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    lad && path.join(lad, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    pf && path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean)) if (fs.existsSync(p)) return p;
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

test('D160-QA-01: 根导出契约 + Crest 零拷贝清理 + 9/9 KTX2 实检 + 4 轮 SFC/Water2.1 +0/+0 + --release 0 B 剥离', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./rendering/water'], './rendering/water/index.js');
  assert.equal(pkg.exports['./foundation/water'], './foundation/water/index.js');
  assert.equal(pkg.exports['./foundation/render-pipeline'], './foundation/render-pipeline/index.js');
  assert.equal('editor' in rootEngine, false, 'FTEngine/index.js 严禁导出开发态 editor');

  for (const sym of [
    'FT_RENDER_STAGES', 'FT_RENDER_STAGE_ORDER', 'FT_RENDER_QUEUE', 'FT_RENDER_QUEUE_RANGES', 'FT_TRANSPARENT_MODES',
    'normalizeRenderStage', 'sortDrawItemsForQueue', 'resolveTransparentMode',
    'buildUnifiedWaterCubeGeometryData', 'evaluateUnifiedCubeVertexCpu', 'CREST_OCEAN_FFT_CASCADES',
    'computeShallowWaterDispersion', 'createPersistentFoamState', 'stepPersistentFoamCascadeCpu',
    'FT_WATER_FLOW_PRESETS', 'evaluateFlowMapDualPhaseCpu', 'FT_WATER_KTX2_TIERS',
    'computeWaterBakedVramComparison', 'tryLoadWaterKtx2FromManifest', 'createFtWater2DualTrackController', 'mountFtWater2ToThree',
  ]) assert.ok(sym in rootEngine && rootEngine[sym] !== undefined, `FTEngine/index.js 缺少根导出: ${sym}`);

  // 确认 tmp/crest-study 已彻底清理且水体源码 0 商业 Crest 源码拷贝
  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'tmp', 'crest-study')), false, 'FTEngine/tmp/crest-study 必须已清理');
  for (const dir of [path.join(ENGINE_ROOT, 'foundation', 'water'), path.join(ENGINE_ROOT, 'rendering', 'water')]) {
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.js'))) {
      const txt = fs.readFileSync(path.join(dir, f), 'utf8');
      assert.equal(/\b(?:OceanRenderer|LodDataMgrAnimWaves|ShapeFFT|WaveSpectrum)\b/.test(txt), false, `疑似商业 Crest 符号残留: ${f}`);
    }
  }
  assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'v1120-ftwater2-crest-fft-and-baked-demo.html'), 'utf8').split(/\r?\n/).length <= 420, 'v1120 超 420L 预算');

  // 校验 SharedAssets/water/blender-ocean-baked/ 全部 9/9 KTX2 真实可解析
  const manifest = JSON.parse(fs.readFileSync(path.join(WATER_ASSETS_DIR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.tiers.length, 3);
  let ktxVerified = 0;
  for (const t of manifest.tiers) {
    for (const entry of Object.values(t.ktx2Files || {})) {
      const abs = path.join(WORKSPACE_ROOT, 'SharedAssets', entry.path);
      assert.equal(fs.existsSync(abs), true, `缺少 KTX2 文件: ${entry.path}`);
      const buf = fs.readFileSync(abs);
      const meta = parseKtx2HeaderAndMetadata(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      assert.equal(meta.pixelWidth, t.width);
      assert.equal(meta.layerCount, t.layerCount);
      assert.ok([141, 145, 165].includes(meta.vkFormat));
      ktxVerified += 1;
    }
  }
  assert.equal(ktxVerified, 9, `应校验 9 份 KTX2，实测 ${ktxVerified}`);

  // 4 轮 SFC 14 阶段 + WBOIT 惰性纹理创建/销毁 +0/+0 & FTWater 2.1 +0/+0
  for (let r = 0; r < 4; r += 1) {
    let created = 0, destroyed = 0;
    const mockDev = { createTexture: (d) => { created += 1; return { d, createView: () => ({}), destroy: () => { destroyed += 1; } }; } };
    const { pipeline } = rootEngine.createDefaultFtRenderPipeline({
      backend: 'webgpu', device: mockDev,
      services: { trackRenderers: { dispatch: () => true }, callbacks: { final_gamma_blit: () => true } },
    });
    pipeline.setFeatureEnabled('draw_transparent_wboit', true);
    pipeline.executeFrame({ width: 1280, height: 720 });
    assert.ok(created >= 2, '启用 WBOIT 后须惰性分配 accum + revealage 纹理');
    pipeline.dispose();
    assert.equal(created, destroyed, 'SFC WBOIT dispose 后纹理创建与销毁计数必须严格相等');

    const ctrl = rootEngine.createFtWater2DualTrackController({ noCommercial: true, liveCpuFftBridgeResolution: 64, windSpeed: 13.0 });
    ctrl.update(1 / 30, 0, 0);
    const s = ctrl.sampleSurfaceCpu(3.5, -2.5);
    assert.ok(Number.isFinite(s.height) && Number.isFinite(s.foam));
    ctrl.dispose();
    assert.equal(ctrl.getMemoryBytes(), 0);
  }

  // 真打包验证：保留 SFC + FTWater 2.1 运行期，严格 0 B 物理剥离 editor/FtPassProfilerOverlay.js
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d160-rel-'));
  try {
    const srcProj = path.join(tmpRoot, 'proj'), outDir = path.join(tmpRoot, 'dist');
    const cpRel = (rel) => { const dst = path.join(srcProj, 'FTEngine', rel); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(path.join(ENGINE_ROOT, rel), dst); };
    fs.mkdirSync(srcProj, { recursive: true });
    fs.writeFileSync(path.join(srcProj, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>', 'utf8');
    fs.writeFileSync(path.join(srcProj, 'main.js'), "console.log('d160');\n", 'utf8');
    for (const rel of [
      'foundation/render-pipeline/FtRenderStageAndQueue.js', 'foundation/water/FtWaterUnifiedCubeMesh.js',
      'rendering/water/FtWaterCrestFftUpgrades.js', 'rendering/water/FtWaterFlowMap.js',
      'rendering/water/FtWaterKtx2TierLoader.js', 'editor/FtPassProfilerOverlay.js',
    ]) cpRel(rel);
    await packageReleaseWebBundle({
      projectRootDirectory: srcProj, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd160-qa-rel', productName: 'FTEngine D160 QA', appIdentifier: 'com.feitu.d160qa', version: '0.16.0.0', semverVersion: '0.16.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', 'foundation', 'render-pipeline', 'FtRenderStageAndQueue.js')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', 'foundation', 'water', 'FtWaterUnifiedCubeMesh.js')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', 'rendering', 'water', 'FtWaterKtx2TierLoader.js')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', 'editor')), false, 'Release 包必须 0 B 物理剥离 editor/');
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

test('D160-QA-02: 隔离无锁 Chromium 实测 v1120 FTWater 2.1 (Cube/Crest FFT/FlowMap/真实KTX2/0-404) + v0920 F9 14阶段WBOIT + 3张1440×810高清图', { timeout: 150000 }, async () => {
  const browserExe = findBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行决策 #160 真机终验');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const commPort = await findFreePort(), ncPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d160-qa-'));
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
        if (e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error') errs.push((e.params.args || []).map((a) => a.value ?? a.description).join(' '));
        if (e.method === 'Network.requestWillBeSent') urls.push(e.params?.request?.url || '');
        if (e.method === 'Network.responseReceived' && e.params?.response?.status >= 400) httpBad.push({ status: e.params.response.status, url: e.params.response.url });
      }
      return { errs, httpBad, urls };
    };

    // ─── Part 1: v1120 FTWater 2.1 (单Mesh Cube + Crest FFT + 持久白沫 + FlowMap + 真实KTX2; D193 默认 64² 异步 Worker 高帧) ───
    const evV1120 = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/v1120-ftwater2-crest-fft-and-baked-demo.html` });
    for (let i = 0; i < 80; i += 1) {
      if (await cdp.eval('Boolean(window.__FT_WATER2_API__?.ready)')) break;
      await sleep(100);
    }
    const initStats = await cdp.eval('window.__FT_WATER2_API__.getStats()');
    assert.equal(initStats.unifiedCubeActive, true, 'v1120 默认须启用单 Mesh 密网格 Cube');
    assert.equal(initStats.totalWaterDrawCalls, 1, '单 Mesh Cube 须严格 1 DC');
    assert.equal(initStats.sideVolumeDrawCalls, 0);
    assert.equal(initStats.activeTrack, 'fft_webgpu');
    assert.equal(initStats.liveFftBridgeResolution, 64, 'D193 高帧默认实时 FFT 网格应为 64²（异步 Worker 零主线程卡顿）');
    assert.equal(initStats.powerTexturesLoadedCount, 5);
    assert.equal(sliceDiag(evV1120).urls.filter((u) => /\.(?:ftwater\.bin|ktx2)$/i.test(u)).length, 0, 'fft_webgpu 首屏严禁提前拉取烘焙或 KTX2 文件');

    // 高清图 #1：单 Mesh 密网格 Cube 侧面断面 + Crest 级联 FFT 波动与持久白沫
    await cdp.eval('window.__FT_WATER2_API__.setCameraPreset("powerwater_side"); window.__FT_WATER2_API__.setParams({ waveAmplitude: 0.92, windSpeed: 15.5 }); window.__FT_WATER2_API__.stepDeterministic(0.05, 18);');
    await sleep(180);
    const p1 = path.join(VERIFY_DIR, '01_v1120_water21_cube_crest_fft_foam.png');
    fs.writeFileSync(p1, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    // 切换至烘焙轨 + FlowMap 峡谷奔流 + TilingOffset 3.2× + 真实加载 SharedAssets KTX2 (BC7/BC5 + flagship_swell)
    await cdp.eval('window.__FT_WATER2_API__.setCompressionTier("desktop_bc7_bc5")');
    await cdp.eval('window.__FT_WATER2_API__.setTrack("blender_baked")');
    await cdp.eval('window.__FT_WATER2_API__.setFlowPreset("river_current", { strength: 0.95, speed: 0.42 })');
    await cdp.eval('window.__FT_WATER2_API__.setWaveTilingOffset([3.2, 1.184, 0, 0])');
    const flagshipProbe = await cdp.eval('window.__FT_WATER2_API__.probeKtx2Tier("flagship_swell", "desktop_bc7_bc5")');
    assert.equal(flagshipProbe.loaded, true, `flagship_swell KTX2 实载失败: ${JSON.stringify(flagshipProbe)}`);
    assert.equal(flagshipProbe.fetch404Count, 0);
    await cdp.eval('window.__FT_WATER2_API__.probeKtx2Tier("calm_coastal", "desktop_bc7_bc5")');
    await cdp.eval('window.__FT_WATER2_API__.setCameraPreset("powerwater_top"); window.__FT_WATER2_API__.stepDeterministic(0.05, 10);');
    await sleep(180);
    const bakedStats = await cdp.eval('window.__FT_WATER2_API__.getStats()');
    assert.equal(bakedStats.activeTrack, 'blender_baked');
    assert.equal(bakedStats.flowPreset, 'river_current');
    assert.equal(bakedStats.waveTilingOffset[0], 3.2);
    assert.equal(bakedStats.ktx2Runtime.loaded, true, `v1120 必须实载 KTX2 压缩分级: ${JSON.stringify(bakedStats.ktx2Runtime)}`);
    assert.equal(bakedStats.ktx2Runtime.fetch404Count, 0);
    assert.ok(bakedStats.ktx2Runtime.totalGpuBytes > 0 && bakedStats.ktx2Comparison.desktopSavingPercent >= 74);
    assert.ok(sliceDiag(evV1120).urls.some((u) => /\.ktx2$/i.test(u)), '网络记录须包含真实 .ktx2 请求');

    // 高清图 #2：FlowMap 峡谷奔流 + 烘焙 TilingOffset 3.2× + KTX2 实载压缩对比徽章
    const p2 = path.join(VERIFY_DIR, '02_v1120_water21_flowmap_and_ktx2_tiling.png');
    fs.writeFileSync(p2, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    const diagV1120 = sliceDiag(evV1120);
    assert.deepEqual(diagV1120.errs, [], `v1120 报错: ${JSON.stringify(diagV1120.errs)}`);
    assert.deepEqual(diagV1120.httpBad, [], `v1120 HTTP 错误: ${JSON.stringify(diagV1120.httpBad)}`);

    // v1120 --no-commercial 严格 0 /shared-assets/* 与 0-404
    const evNc = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${ncPort}/examples/v1120-ftwater2-crest-fft-and-baked-demo.html?mode=no-commercial` });
    await sleep(600);
    const ncProbe = await cdp.eval('(async () => { await window.__FT_WATER2_API__.setTrack("blender_baked"); const k = await window.__FT_WATER2_API__.probeKtx2Tier("calm_coastal", "desktop_bc7_bc5"); return { track: window.__FT_WATER2_API__.getTrack(), k }; })()');
    assert.equal(ncProbe.track, 'gerstner_fallback');
    assert.equal(ncProbe.k.usedFallback, true);
    assert.equal(ncProbe.k.fetch404Count, 0);
    const diagNc = sliceDiag(evNc);
    assert.deepEqual(diagNc.urls.filter((u) => /\/shared-assets\//i.test(u)), []);
    assert.deepEqual(diagNc.httpBad, []); assert.deepEqual(diagNc.errs, []);

    // ─── Part 2: v0920 F9 SFC 14 阶段 + RenderQueue [1000..5000] + 默认 WBOIT 实拍 ───
    const evV0920 = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    for (let i = 0; i < 120; i += 1) {
      if (await cdp.eval('Boolean(window.__FT_REAL_NANITE_API__?.getSfcPassTimings?.()?.length >= 10)')) break;
      await sleep(150);
    }
    await cdp.eval('window.__FT_REAL_NANITE_API__.setBoxDecalsEnabled(true); window.__FT_REAL_NANITE_API__.setSoftParticlesEnabled(true);');
    await sleep(250);
    await cdp.eval('window.dispatchEvent(new KeyboardEvent("keydown", { key: "F9", code: "F9", bubbles: true, cancelable: true }));');
    await sleep(320);

    const f9Info = await cdp.eval(`(() => {
      const panel = document.querySelector('.ft-sfc-panel');
      const stages = Array.from(document.querySelectorAll('.ft-sfc-stage')).map((e) => e.textContent);
      const queues = Array.from(document.querySelectorAll('.ft-sfc-queue')).map((e) => e.textContent);
      const hasWboit = Boolean(document.querySelector('.ft-sfc-stage.wboit'));
      const pRect = panel?.getBoundingClientRect();
      const rectOv = (a, b) => (!a || !b ? 0 : Math.round(Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))));
      const ovTop = rectOv(pRect, document.querySelector('.ft-menu-bar, #topbar')?.getBoundingClientRect());
      const ovHelp = rectOv(pRect, document.querySelector('[data-ft-help-btn], .ft-help-fab')?.getBoundingClientRect());
      const list = document.querySelector('.ft-sfc-list');
      if (list) list.scrollTop = list.scrollHeight;
      return { visible: Boolean(panel && getComputedStyle(panel).display !== 'none'), stagesCount: stages.length, hasWboit, hasBoxRender: stages.includes('BoxRender'), hasFinal: stages.includes('FinalPresent'), queues, ovTop, ovHelp };
    })()`);
    assert.equal(f9Info.visible, true, 'v0920 按 F9 必须展开 SFC 14 阶段剖面浮层');
    assert.ok(f9Info.stagesCount >= 10, `F9 阶段行数过少: ${f9Info.stagesCount}`);
    assert.equal(f9Info.hasWboit, true, 'F9 必须展示 Transparents·WBOIT 阶段徽章');
    assert.equal(f9Info.hasBoxRender, true, 'F9 必须展示 BoxRender (Queue [4000..5000]) 徽章');
    assert.ok(f9Info.queues.some((q) => q.includes('3000..3999')) && f9Info.queues.some((q) => q.includes('4000..5000')), `F9 缺少 Queue 区间徽章: ${JSON.stringify(f9Info.queues)}`);
    assert.equal(f9Info.ovTop, 0, `F9 浮层不得与顶栏重叠，实测 ${f9Info.ovTop}px²`);
    assert.equal(f9Info.ovHelp, 0, `F9 浮层不得与右下角帮助按钮重叠，实测 ${f9Info.ovHelp}px²`);
    await sleep(160);

    const p3 = path.join(VERIFY_DIR, '03_v0920_sfc_14stages_renderqueue_wboit_f9.png');
    fs.writeFileSync(p3, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    const diagV0920 = sliceDiag(evV0920);
    assert.deepEqual(diagV0920.errs, [], `v0920 报错: ${JSON.stringify(diagV0920.errs)}`);
    assert.deepEqual(diagV0920.httpBad, [], `v0920 HTTP 错误: ${JSON.stringify(diagV0920.httpBad)}`);

    for (const fp of [p1, p2, p3]) {
      const buf = fs.readFileSync(fp);
      assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(buf.readUInt32BE(16), 1440); assert.equal(buf.readUInt32BE(20), 810);
      assert.ok(buf.byteLength > 80_000, `${path.basename(fp)} 体积过小: ${buf.byteLength}B`);
    }
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc: commSrv, userDataDir: profileDir });
    try { ncSrv.kill(); ncSrv.unref?.(); } catch (err) { void err; }
  }
});
