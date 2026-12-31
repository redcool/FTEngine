// Decision157ThreeDomainQaE2E.test.mjs — 决策 #157 Wave 2 (T-20261230-030) 三域大合流红军集成终验 E2E（<=360L）。
// 覆盖：1) 根导出 package.json/index.js + 全量 editor/ .innerHTML===0 + 4 轮三域 +0/+0 + --release 0 B 剥离；
//       2) 隔离无锁 Chromium 实测 v1160 四大多相机模式(Overlay/30Hz PiP/2P/4P 共享 1 次 CSM/32-bit CullingMask) + --no-commercial 0-404；
//       3) 隔离无锁 Chromium 实测展示台域 04 纳入 v1160 零滚动溢出 + v1100 FtDetailsInspector/Ctrl+Space/Ctrl+K 零重叠；
//       4) 实拍并保留 FTEngine/tmp/d157-verify/ 3 张 1440×810 高清验真图。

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
import * as editorMod from '../editor/index.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd157-verify');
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

function collectJsFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) collectJsFiles(full, out);
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(full);
  }
  return out;
}

test('D157-QA-01: 三域根导出契约 + 全量 editor/ .innerHTML===0 + 4 轮三域 +0/+0 压测 + --release 0 B 物理剥离', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./camera-stack'], './rendering/camera-stack/index.js');
  assert.equal(pkg.exports['./rendering/camera-stack'], './rendering/camera-stack/index.js');
  assert.equal('editor' in rootEngine, false, 'FTEngine/index.js 严禁导出开发态 editor');

  for (const sym of [
    'createFtRenderCameraStack', 'createFtPipRenderTargetPool', 'computeSplitScreenLayout',
    'createFtAudioOcclusionSolver', 'createFtReverbZoneManager', 'createFtAudioMixerSnapshots',
    'createFtSoundCueLibrary', 'createFtAudioSourceSoaPool', 'createFtVehicleSuspensionSystem',
  ]) assert.equal(typeof rootEngine[sym], 'function', `FTEngine/index.js 缺少根导出: ${sym}`);
  assert.equal(typeof rootEngine.rendering?.cameraStack?.createFtRenderCameraStack, 'function');
  for (const sym of ['createFtDetailsInspector', 'createFtContentDrawer', 'createFtCommandPalette', 'mountFtEditorPhase2Kit', 'clearDomChildren', 'createDomEl']) {
    assert.equal(typeof editorMod[sym], 'function', `FTEngine/editor/index.js 缺少 Phase 2 导出: ${sym}`);
  }

  // 全量 editor/ 零动态 .innerHTML + 红军顺修项校验
  const badHtmlProp = new RegExp('\\.' + 'inner' + 'HTML\\b');
  const htmlHits = [];
  for (const fp of collectJsFiles(path.join(ENGINE_ROOT, 'editor'))) {
    const clean = fs.readFileSync(fp, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    if (badHtmlProp.test(clean)) htmlHits.push(path.relative(ENGINE_ROOT, fp));
  }
  assert.deepEqual(htmlHits, [], `FTEngine/editor/ 存在残留 innerHTML: ${htmlHits.join(', ')}`);

  const v1160RtSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'multi-camera', 'V1160MultiCameraRuntime.js'), 'utf8');
  assert.ok(v1160RtSrc.split(/\r?\n/).length <= 360, 'V1160MultiCameraRuntime.js 超 360L');
  assert.ok(v1160RtSrc.includes('[grid, vfxGroup, ui3dGroup, weaponGroup]'), 'V1160MultiCameraRuntime.dispose() 须释放全部辅助组');
  assert.ok(editorMod.fuzzyScoreCommand('slate', { title: 'Studio Slate', keywords: 'slate' }) > editorMod.fuzzyScoreCommand('slate', { title: 'Translate', keywords: 'translate' }), '词边界匹配须优先于 translate 子串');

  // 4 轮三域 +0/+0 压力与收敛验证
  for (let round = 0; round < 4; round += 1) {
    let shadowCalls = 0;
    const stack = rootEngine.createFtRenderCameraStack({ sharedShadowUpdater: () => { shadowCalls += 1; } });
    const pool = rootEngine.createFtPipRenderTargetPool();
    pool.acquire({ id: 'mirror', width: 256, height: 128, updateHz: 30, mirrorX: true });
    pool.acquire({ id: 'mini', width: 128, height: 128, updateHz: 20 });
    stack.addCamera({ id: 'p1', type: 'base', priority: 0, viewport: { x: 0, y: 0.5, w: 0.5, h: 0.5 } });
    stack.addCamera({ id: 'p2', type: 'base', priority: 1, viewport: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 } });
    stack.addCamera({ id: 'pip_m', type: 'base', priority: -10, pipTargetId: 'mirror' });
    stack.addCamera({ id: 'ov', type: 'overlay', priority: 10, clearColor: false, clearDepth: true });
    for (let f = 0; f < 10; f += 1) assert.equal(stack.renderFrame({ nowMs: f * 16.67, pipPool: pool }).csmPassesThisFrame, 1);
    assert.equal(shadowCalls, 10);
    stack.dispose(); pool.dispose();
    assert.equal(pool.getStats().liveDelta, 0);

    const occ = rootEngine.createFtAudioOcclusionSolver({ raycastFn: () => ({ hit: true, material: 'wall', distance: 5 }) });
    const rev = rootEngine.createFtReverbZoneManager(), mix = rootEngine.createFtAudioMixerSnapshots();
    const cue = rootEngine.createFtSoundCueLibrary(), soa = rootEngine.createFtAudioSourceSoaPool({ initialCapacity: 16 });
    const eid = soa.allocate({ x: 10, y: 0, z: 0, volume: 0.9 });
    rev.addZone({ id: 'canyon', shape: 'sphere', center: [0, 0, 0], radius: 20, profile: 'canyon_echo' });
    mix.transitionToSnapshot('combat_intense', 0.2); mix.triggerDucking('explosion');
    cue.registerCue('shot', { variants: ['a', 'b', 'c'], cooldownMs: 20, maxVoices: 2 });
    assert.equal(cue.trigger('shot', { nowMs: 100 }).played, true);
    for (let step = 0; step < 15; step += 1) { occ.stepSoaPool(soa, [0, 0, 0], 0.05); rev.update([0, 0, 0], 0.05); mix.update(0.05); }
    assert.ok(soa.lowpassHz[soa.getDenseIndex(eid)] < 2000 && rev.getState().wetGain > 0.2);
    occ.dispose(); rev.dispose(); mix.dispose(); cue.dispose(); soa.dispose();
    assert.equal(soa.count, 0);

    const vehSys = rootEngine.createFtVehicleSuspensionSystem({
      capacity: 32,
      sampleTerrain: (x, z, out) => { out.height = Math.sin(x * 0.08) * 0.35 + Math.cos(z * 0.08) * 0.25; out.nx = 0; out.ny = 1; out.nz = 0; out.surfaceType = 'sand'; return out; },
    });
    const vids = [];
    for (let v = 0; v < 32; v += 1) {
      const vid = vehSys.addVehicle({ position: [v * 4, 1.35, 0] });
      vehSys.setVehicleControls(vid, { throttle: 0.65, steer: (v % 3 - 1) * 0.25 });
      vids.push(vid);
    }
    vehSys.applyWindForce(220, 0, -80); vehSys.applyExplosionShockwave(10, 0.5, 0, 18, 2800);
    for (let f = 0; f < 120; f += 1) vehSys.stepVehicles(1 / 60);
    for (const vid of vids) {
      const st = vehSys.getVehicleState(vid);
      assert.ok(Number.isFinite(st.position[0]) && Number.isFinite(st.position[1]) && st.position[1] > -1.0);
    }
    vehSys.dispose();
    assert.equal(vehSys.getDiagnostics().activeCount, 0);
  }

  // 真打包验证：保留 camera-stack/audio/physics，严格 0 B 物理剥离 editor/
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d157-rel-'));
  try {
    const srcProj = path.join(tmpRoot, 'proj'), outDir = path.join(tmpRoot, 'dist');
    const cpRel = (rel) => { const dst = path.join(srcProj, 'FTEngine', rel); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(path.join(ENGINE_ROOT, rel), dst); };
    fs.mkdirSync(srcProj, { recursive: true });
    fs.writeFileSync(path.join(srcProj, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>', 'utf8');
    fs.writeFileSync(path.join(srcProj, 'main.js'), "console.log('d157');\n", 'utf8');
    for (const rel of ['rendering/camera-stack/FtCameraStack.js', 'audio/FtAudioMixerSnapshots.js', 'physics/FtVehicleSuspensionPhysics.js', 'editor/panels/FtDetailsInspector.js', 'editor/panels/FtContentDrawer.js', 'editor/panels/FtCommandPalette.js']) cpRel(rel);
    await packageReleaseWebBundle({
      projectRootDirectory: srcProj, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd157-qa-rel', productName: 'FTEngine D157 QA', appIdentifier: 'com.feitu.d157qa', version: '0.15.0.0', semverVersion: '0.15.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', 'rendering', 'camera-stack', 'FtCameraStack.js')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', 'audio', 'FtAudioMixerSnapshots.js')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', 'physics', 'FtVehicleSuspensionPhysics.js')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', 'editor')), false, 'Release 包必须 0 B 物理剥离 editor/');
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

test('D157-QA-02: 隔离无锁 Chromium 实测 v1160 多相机 4 模式 + 展示台域 04 + v1100 Phase 2 编辑器 + 3 张 1440×810 高清留档', { timeout: 150000 }, async () => {
  const browserExe = findBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行决策 #157 真机终验');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const commPort = await findFreePort(), ncPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d157-qa-'));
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

    // Part 1: v1160 多相机栈全 4 模式 + CullingMask + 高清图 #1 & #2
    const evV1160 = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/v1160-multi-camera-stack-pip-splitscreen-demo.html` });
    for (let i = 0; i < 60; i += 1) {
      if (await cdp.eval('Boolean(window.__FT_V1160_API__?.getState?.()?.stack?.frameIndex >= 2)')) break;
      await sleep(80);
    }
    const m1 = await cdp.eval('({ theme: document.documentElement.dataset.ftTheme, st: window.__FT_V1160_API__.getState() })');
    assert.equal(m1.theme, 'song_dunhuang');
    assert.equal(m1.st.mode, 'overlay_viewmodel');
    assert.equal(m1.st.stack.csmPassesThisFrame, 1);
    assert.equal(m1.st.stack.overlayCamerasRendered, 1);
    await cdp.eval('window.__FT_V1160_API__.setOverlayClearDepth(false)');
    await sleep(160);
    assert.equal(await cdp.eval('window.__FT_V1160_API__.getState().stack.overlayCamerasRendered'), 0);
    await cdp.eval('window.__FT_V1160_API__.setOverlayClearDepth(true)');

    await cdp.eval('window.__FT_V1160_API__.setMode("pip_dual_rt")');
    await sleep(750);
    const m2 = await cdp.eval('window.__FT_V1160_API__.getState()');
    assert.equal(m2.stack.csmPassesThisFrame, 1);
    assert.equal(m2.pip.activeRenderTargets, 2);
    assert.ok(m2.pip.totalRendered >= 4 && m2.pip.totalSkipped >= 2);
    const p1 = path.join(VERIFY_DIR, '01_v1160_multicam_pip_and_overlay.png');
    fs.writeFileSync(p1, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    await cdp.eval('window.__FT_V1160_API__.setMode("split_2p")');
    await sleep(220);
    const m3 = await cdp.eval('window.__FT_V1160_API__.getState()');
    assert.equal(m3.layout.slots.length, 2);
    assert.equal(m3.stack.csmPassesThisFrame, 1);
    assert.equal(m3.stack.savedShadowPassesThisFrame, 1);

    await cdp.eval('window.__FT_V1160_API__.setMode("split_4p")');
    await sleep(320);
    const m4 = await cdp.eval('window.__FT_V1160_API__.getState()');
    assert.equal(m4.layout.slots.length, 4);
    assert.equal(m4.stack.csmPassesThisFrame, 1);
    assert.equal(m4.stack.savedShadowPassesThisFrame, 3);
    assert.equal(m4.stack.camerasRenderedThisFrame, 4);
    const p2 = path.join(VERIFY_DIR, '02_v1160_4p_splitscreen_shared_csm.png');
    fs.writeFileSync(p2, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    assert.equal((await cdp.eval('window.__FT_V1160_API__.setLayerBit(1 << 4, false)') & (1 << 4)) === 0, true);
    assert.equal((await cdp.eval('window.__FT_V1160_API__.setLayerBit(1 << 4, true)') & (1 << 4)) !== 0, true);
    const diagV1160 = sliceDiag(evV1160);
    assert.deepEqual(diagV1160.errs, []); assert.deepEqual(diagV1160.httpBad, []);

    const evNc = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${ncPort}/examples/v1160-multi-camera-stack-pip-splitscreen-demo.html?mode=no-commercial` });
    await sleep(550);
    const diagNc = sliceDiag(evNc);
    assert.deepEqual(diagNc.urls.filter((u) => /\/shared-assets\//i.test(u)), []);
    assert.deepEqual(diagNc.httpBad, []); assert.deepEqual(diagNc.errs, []);

    // Part 2: 展示台域 04 纳入 v1160 零滚动溢出
    const evShow = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/showcase.html` });
    for (let i = 0; i < 50; i += 1) {
      if (await cdp.eval('Boolean(window.__ftShowcase && document.querySelector("#nav-tree [data-feat-id=\\"multi-camera-stack-pip-splitscreen\\"]"))')) break;
      await sleep(80);
    }
    const showInfo = await cdp.eval(`(() => { const n = document.getElementById('nav-tree'); return { flagships: document.querySelectorAll('#nav-tree .feat-btn').length, hasV1160: Boolean(document.querySelector('#nav-tree [data-feat-id="multi-camera-stack-pip-splitscreen"]')), navOverflowPx: n ? Math.max(0, n.scrollHeight - n.clientHeight) : 999 }; })()`);
    assert.equal(showInfo.flagships, 15);
    assert.equal(showInfo.hasV1160, true);
    assert.ok(showInfo.navOverflowPx <= 2, `1440×810 侧栏零滚动溢出，实测 ${showInfo.navOverflowPx}px`);
    assert.deepEqual(sliceDiag(evShow).errs, []);

    // Part 3: v1100 FTEditor 3.0 Phase 2 (FtDetailsInspector + Ctrl+Space + Ctrl+K + 高清图 #3)
    const evV1100 = events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${commPort}/examples/v1100-data-driven-gameobject-editor-demo.html` });
    for (let i = 0; i < 80; i += 1) {
      if (await cdp.eval('Boolean(window.__FT_V1100_API__?.inspector && window.__FT_V1100_API__?.drawer && window.__FT_V1100_API__?.commandPalette)')) break;
      await sleep(80);
    }
    await sleep(300);

    const edCheck = await cdp.eval(`(() => {
      const api = window.__FT_V1100_API__;
      const total = api.inspector.getVisibleFieldsSnapshot().length;
      const s = document.querySelector('[data-det-search]');
      s.value = 'spinSpeed'; s.dispatchEvent(new Event('input', { bubbles: true }));
      const searchCount = api.inspector.getVisibleFieldsSnapshot().length;
      s.value = ''; s.dispatchEvent(new Event('input', { bubbles: true }));
      const modBtn = document.querySelector('[data-det-modified-only]');
      modBtn.click();
      const modOnly = api.inspector.isModifiedOnly();
      const modFields = api.inspector.getVisibleFieldsSnapshot();
      const allMod = modFields.length > 0 && modFields.every((f) => f.modified);
      const t = modFields.find((f) => f.componentType !== 'Transform') || modFields[0];
      const beforeVal = JSON.stringify(t?.value);
      const resetRes = t ? api.inspector.resetField(t.componentType, t.field) : { ok: false };
      api.bus.undo();
      const afterUndoVal = JSON.stringify(api.inspector.getVisibleFieldsSnapshot().find((f) => f.componentType === t.componentType && f.field === t.field)?.value);
      modBtn.click();

      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true, bubbles: true, cancelable: true }));
      const drawerOpen1 = api.drawer.isOpen();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      const drawerClosed = !api.drawer.isOpen();

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }));
      const cmdOpen = api.commandPalette.isOpen();
      const slateHits = api.commandPalette.setQuery('slate');
      api.commandPalette.executeById(slateHits[0]?.id);
      const themeAfterSlate = document.documentElement.dataset.ftTheme;
      api.commandPalette.open();
      const songHits = api.commandPalette.setQuery('dunhuang');
      api.commandPalette.executeById(songHits[0]?.id);
      const themeRestored = document.documentElement.dataset.ftTheme;

      api.drawer.open(); api.commandPalette.open(); api.commandPalette.setQuery('主题');
      return { total, searchCount, modOnly, allMod, resetOk: resetRes.ok, undoRestored: beforeVal === afterUndoVal, drawerOpen1, drawerClosed, cmdOpen, themeAfterSlate, themeRestored };
    })()`);
    assert.ok(edCheck.total >= 10 && edCheck.searchCount >= 1 && edCheck.searchCount < edCheck.total);
    assert.equal(edCheck.modOnly, true); assert.equal(edCheck.allMod, true);
    assert.equal(edCheck.resetOk, true); assert.equal(edCheck.undoRestored, true);
    assert.equal(edCheck.drawerOpen1, true); assert.equal(edCheck.drawerClosed, true);
    assert.equal(edCheck.cmdOpen, true);
    assert.equal(edCheck.themeAfterSlate, 'studio_slate');
    assert.equal(edCheck.themeRestored, 'song_dunhuang');

    await sleep(200);
    const ovPx = await cdp.eval(`(() => { const a = document.querySelector('.ft-cmd-box')?.getBoundingClientRect(), b = document.querySelector('.ft-drawer-host')?.getBoundingClientRect(), hud = document.querySelector('[data-ft-showcase-control-bar]'), zHud = hud ? (Number(getComputedStyle(hud).zIndex) || 0) : 300, zD = Number(getComputedStyle(document.querySelector('.ft-drawer-host')).zIndex) || 0, zC = Number(getComputedStyle(document.querySelector('.ft-cmd-backdrop')).zIndex) || 0; if (!a || !b) return { ov: -1, zHud, zD, zC }; return { ov: Math.round(Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))), zHud, zD, zC }; })()`);
    assert.equal(ovPx.ov, 0, `Ctrl+K 命令面板与底部 Content Drawer 不得重叠，实测 ${ovPx.ov}px²`);
    assert.ok(ovPx.zD > ovPx.zHud && ovPx.zC > ovPx.zD, `Drawer(${ovPx.zD})/CmdPalette(${ovPx.zC}) 须严格压过底部 HUD(${ovPx.zHud})`);
    // 收起 Ctrl+K 模糊遮罩后拍下高清图 #3：清晰呈现右侧 FtDetailsInspector + 底部 Ctrl+Space Content Drawer + 顶栏 Ctrl+K 入口与 3D 视口
    await cdp.eval('window.__FT_V1100_API__.commandPalette.close()');
    await sleep(180);
    const p3 = path.join(VERIFY_DIR, '03_fteditor_phase2_details_drawer_cmdk.png');
    fs.writeFileSync(p3, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    const diagV1100 = sliceDiag(evV1100);
    assert.deepEqual(diagV1100.errs, []); assert.deepEqual(diagV1100.httpBad, []);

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
