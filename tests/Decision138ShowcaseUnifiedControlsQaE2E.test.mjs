// Decision138ShowcaseUnifiedControlsQaE2E.test.mjs — 决策 #138 Wave 2 红军对抗 E2E 验收单测（<=380L）。
// 覆盖：1) 靶点 A 非根子节点（旋转/非均匀缩放父节点下 + 反号四元数）单模式拖拽零通道污染、零冗余 BATCH 与无损 Undo/Redo；
//       2) 4 轮 FtSceneGraphGizmoBridge + FtShowcaseCameraBinder 创建/销毁严格 +0/+0 监听归零；
//       3) 跨仓 WebBundlePackager + ReleaseBundleAuditor 实证 FtSceneGraphGizmoBridge.js --release 0 B 物理剥离；
//       4) 隔离无头 Chromium 跨 9 展示页批量巡检（0报错/0 404/Alt环绕/右键WASD/F聚焦/输入框零劫持/v1110玩法页零误覆/v1100 Gizmo+Ctrl+Z/Y + 2高清图留档）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  FT_TRANSACTION_OPS,
  createFtSceneGraphWorld,
  createFtComponentRegistry,
  createFtPrefabLibrary,
  createFtSceneTransactionBus,
} from '../foundation/scene-graph/index.js';
import { createFtSceneGraphGizmoBridge } from '../editor/FtSceneGraphGizmoBridge.js';
import { bindFtShowcaseCamera } from '../examples/common/FtShowcaseCameraBinder.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd138-showcase-verify');

function createMockEventEnv() {
  const winMap = new Map(), domMap = new Map();
  const children = [];
  const doc = {
    body: { appendChild(c) { children.push(c); return c; }, get children() { return children; } },
    activeElement: null,
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(), dataset: {}, style: {}, children: [], textContent: '',
        setAttribute() {}, appendChild(c) { this.children.push(c); return c; },
        addEventListener() {}, removeEventListener() {},
        remove() { const i = children.indexOf(this); if (i >= 0) children.splice(i, 1); },
      };
    },
    querySelector: () => null,
  };
  const mkTarget = (map) => ({
    ownerDocument: doc,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    addEventListener(t, fn) { if (!map.has(t)) map.set(t, new Set()); map.get(t).add(fn); },
    removeEventListener(t, fn) { map.get(t)?.delete(fn); },
    listenerCount() { let n = 0; for (const s of map.values()) n += s.size; return n; },
  });
  const canvas = mkTarget(domMap);
  const windowObj = { ...mkTarget(winMap), document: doc };
  return { windowObj, canvas, doc };
}

test('D138-QA-01 [P0]: 靶点 A 非根子节点（旋转+非均匀缩放父节点 + 反号四元数）单模式拖拽严格隔离未改动通道且零冗余 BATCH', () => {
  const env = createMockEventEnv();
  const world = createFtSceneGraphWorld({ worldName: 'ChildIsoWorld', isEditMode: true });
  const registry = createFtComponentRegistry();
  const prefabLibrary = createFtPrefabLibrary({ registry });
  const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary });

  // 旋转 + 非均匀缩放父节点，子节点携带非平凡旋转且故意使用反号四元数 (-q, w < 0) 压测 Euler 往返漂移
  const angP = 67 * (Math.PI / 180);
  const parentGo = world.createGameObject({
    id: 'turret_root', name: 'Turret_Root',
    position: [3.2, 1.5, -2.4],
    rotation: [0.22, Math.sin(angP / 2), -0.14, Math.cos(angP / 2)],
    scale: [1.5, 1.2, 1.5],
  });
  const childInitRot = [-0.15, -0.35, -0.12, -Math.sqrt(1 - 0.15 * 0.15 - 0.35 * 0.35 - 0.12 * 0.12)];
  const childInitScale = [0.8, 1.1, 2.2];
  const childGo = world.createGameObject({
    id: 'turret_barrel', name: 'Turret_Barrel', parent: parentGo,
    position: [0.5, 1.2, 2.0],
    rotation: childInitRot,
    scale: childInitScale,
  });
  world.flushTransforms();

  const recordedOps = [];
  bus.onTransaction((ev) => { if (ev.kind === 'execute') recordedOps.push(ev.op); });
  const bridge = createFtSceneGraphGizmoBridge({ world, bus, canvas: env.canvas, windowObj: env.windowObj });
  bridge.setSelectedObject(childGo);

  // 1) TRANSLATE 模式拖拽：即使传入含轻微抖动的 rotationDeg/scale，也绝不污染 rotation/scale 且产出单条 SET_PROPERTY
  const startPos = [...childGo.transform.localPosition];
  const startRot = [...childGo.transform.localRotation];
  const startScale = [...childGo.transform.localScale];
  const w0 = bridge.getSelectedWorldPosition();
  const w1 = [w0[0] + 2.5, w0[1] - 0.8, w0[2] + 1.4];
  bridge.setMode('translate');
  bridge.applyLiveWorldSnap({ position: w1, rotationDeg: [11, 22, 33], scale: [3, 3, 3] });
  const txT = bridge.commitWorldSnapTransaction(
    { position: w0, rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
    { position: w1, rotationDeg: [11, 22, 33], scale: [3, 3, 3] },
    'translate'
  );
  assert.equal(txT.ok, true);
  assert.equal(recordedOps.at(-1), FT_TRANSACTION_OPS.SET_PROPERTY, '非根子节点平移不得产生冗余 BATCH 事务');
  assert.deepEqual([...childGo.transform.localRotation], startRot, '平移拖拽必须 100% 保持子节点 localRotation 位级不变');
  assert.deepEqual([...childGo.transform.localScale], startScale, '平移拖拽必须 100% 保持子节点 localScale 位级不变');
  const wAfterT = bridge.getSelectedWorldPosition();
  assert.ok(Math.hypot(wAfterT[0] - w1[0], wAfterT[1] - w1[1], wAfterT[2] - w1[2]) < 1e-4);

  // Undo / Redo 严格无损
  bus.undo();
  assert.ok(Math.hypot(childGo.transform.localPosition[0] - startPos[0], childGo.transform.localPosition[1] - startPos[1], childGo.transform.localPosition[2] - startPos[2]) < 1e-5);
  bus.redo();
  const wAfterRedo = bridge.getSelectedWorldPosition();
  assert.ok(Math.hypot(wAfterRedo[0] - w1[0], wAfterRedo[1] - w1[1], wAfterRedo[2] - w1[2]) < 1e-4);

  // 2) ROTATE 模式拖拽：仅改动 rotation（且对齐半球），position & scale 位级不变，单条 SET_PROPERTY
  const posBeforeR = [...childGo.transform.localPosition];
  const scaleBeforeR = [...childGo.transform.localScale];
  bridge.setMode('rotate');
  bridge.applyLiveWorldSnap({ position: [99, 99, 99], rotationDeg: [15, 75, -10], scale: [9, 9, 9] });
  const txR = bridge.commitWorldSnapTransaction(
    { position: w1, rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
    { position: [99, 99, 99], rotationDeg: [15, 75, -10], scale: [9, 9, 9] },
    'rotate'
  );
  assert.equal(txR.ok, true);
  assert.equal(recordedOps.at(-1), FT_TRANSACTION_OPS.SET_PROPERTY, '非根子节点旋转不得产生冗余 BATCH 事务');
  assert.deepEqual([...childGo.transform.localPosition], posBeforeR, '旋转拖拽必须 100% 保持子节点 localPosition 不变');
  assert.deepEqual([...childGo.transform.localScale], scaleBeforeR, '旋转拖拽必须 100% 保持子节点 localScale 不变');

  // 3) SCALE 模式拖拽：仅改动 scale，position & rotation 位级不变，单条 SET_PROPERTY
  const posBeforeS = [...childGo.transform.localPosition];
  const rotBeforeS = [...childGo.transform.localRotation];
  bridge.setMode('scale');
  bridge.applyLiveWorldSnap({ position: [-50, 20, 10], rotationDeg: [0, 0, 0], scale: [2.0, 2.0, 2.0] });
  const txS = bridge.commitWorldSnapTransaction(
    { position: w1, rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
    { position: [-50, 20, 10], rotationDeg: [0, 0, 0], scale: [2.0, 2.0, 2.0] },
    'scale'
  );
  assert.equal(txS.ok, true);
  assert.equal(recordedOps.at(-1), FT_TRANSACTION_OPS.SET_PROPERTY, '非根子节点缩放不得产生冗余 BATCH 事务');
  assert.deepEqual([...childGo.transform.localPosition], posBeforeS, '缩放拖拽必须 100% 保持子节点 localPosition 不变');
  assert.deepEqual([...childGo.transform.localRotation], rotBeforeS, '缩放拖拽必须 100% 保持子节点 localRotation 不变');

  bridge.dispose();
});

test('D138-QA-02 [P0]: 4 轮 FtSceneGraphGizmoBridge + FtShowcaseCameraBinder 生命周期严格 +0/+0 监听与 DOM 归零', () => {
  const env = createMockEventEnv();
  const world = createFtSceneGraphWorld({ worldName: 'LeakCheckWorld', isEditMode: true });
  const registry = createFtComponentRegistry();
  const prefabLibrary = createFtPrefabLibrary({ registry });
  const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary });
  const go = world.createGameObject({ id: 'box_01', name: 'Box_01', position: [0, 1, 0] });

  for (let r = 0; r < 4; r += 1) {
    const cam = bindFtShowcaseCamera({ domElement: env.canvas, windowObj: env.windowObj, eye: [0, 4, 10], target: [0, 1, 0] });
    const bridge = createFtSceneGraphGizmoBridge({ world, bus, canvas: env.canvas, windowObj: env.windowObj });
    bridge.setSelectedObject(go);
    cam.update(1 / 60);
    bridge.update();
    bridge.dispose();
    cam.dispose();
  }
  assert.equal(env.windowObj.listenerCount(), 0, '4 轮销毁后 window 监听器严格归零');
  assert.equal(env.canvas.listenerCount(), 0, '4 轮销毁后 canvas 监听器严格归零');
  assert.equal(env.doc.body.children.length, 0, '4 轮销毁后 DOM 徽标节点严格归零');
});

test('D138-QA-03 [P0]: 跨仓只读 WebBundlePackager + ReleaseBundleAuditor 实证 FtSceneGraphGizmoBridge --release 0 B 物理剥离', async () => {
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d138-rel-'));
  try {
    const src = path.join(tmpRoot, 'game');
    const out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d138-release-clean');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtSceneGraphGizmoBridge.js'), path.join(src, 'FTEngine', 'editor', 'FtSceneGraphGizmoBridge.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src,
      outputDirectory: out,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: {
        projectId: 'd138-gizmo-strip-check',
        productName: 'FTEngine D138 Audit',
        appIdentifier: 'com.feitu.d138audit',
        version: '0.10.5.0',
        semverVersion: '0.10.5',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/FtSceneGraphGizmoBridge.js');
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 必须 PASS: ${JSON.stringify(audit.violations || audit.errors)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

function findChromeBin() {
  const pf = process.env.PROGRAMFILES || '';
  const pf86 = process.env['PROGRAMFILES(X86)'] || '';
  const lad = process.env.LOCALAPPDATA || '';
  const cands = [
    process.env.CHROME_PATH,
    pf && path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    lad && path.join(lad, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    pf && path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);
  for (const p of cands) if (fs.existsSync(p)) return p;
  return null;
}

test('D138-QA-04 [P0]: 隔离无头 Chromium 跨 9 代表展示页巡检（0报错/0 404/统一操控/玩法页豁免/v1100 Gizmo+Ctrl+Z/Y + 2高清图留档）', { timeout: 90000 }, async () => {
  for (const fn of ['01_v1100_gizmo_drag_and_undo.png', '02_showcase_unified_camera_hud.png']) {
    const fp = path.join(VERIFY_DIR, fn);
    assert.equal(fs.existsSync(fp), true, `高清验证图缺失: ${fn}`);
    assert.ok(fs.statSync(fp).size > 100_000, `高清验证图体积偏小: ${fn}`);
  }
  const chromeBin = findChromeBin();
  if (!chromeBin) return;

  const srv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples/dev-server.mjs')], {
    cwd: ENGINE_ROOT, env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d138-e2e-'));
  let chrome = null, ws = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  try {
    let port = 0;
    await new Promise((res, rej) => {
      const tm = setTimeout(() => rej(new Error('dev-server timeout')), 15000);
      const onData = (d) => { const m = String(d).match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/); if (m) { port = Number(m[1]); clearTimeout(tm); res(); } };
      srv.stdout.on('data', onData); srv.stderr.on('data', onData);
    });

    chrome = spawn(chromeBin, [
      '--headless=new', '--enable-unsafe-webgpu', '--use-angle=d3d11', '--enable-features=Vulkan,UseSkiaRenderer',
      '--window-size=1440,810', '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`,
      '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let dbgPort = 0;
    await new Promise((res, rej) => {
      const tm = setTimeout(() => rej(new Error('chrome timeout')), 15000);
      chrome.stderr.on('data', (d) => { const m = String(d).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//); if (m) { dbgPort = Number(m[1]); clearTimeout(tm); res(); } });
    });

    const targets = await new Promise((res, rej) => {
      http.get(`http://127.0.0.1:${dbgPort}/json`, (r) => { let s = ''; r.on('data', (c) => s += c); r.on('end', () => res(JSON.parse(s))); }).on('error', rej);
    });
    ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    const pending = new Map(); let seq = 1;
    const errors = [], badHttp = [];
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); if (m.error) reject(new Error(m.error.message)); else resolve(m.result); }
      else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.text || 'exception');
      else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push((m.params?.args || []).map((a) => a.value || a.description).join(' '));
      else if (m.method === 'Network.responseReceived' && m.params?.response?.status >= 400) badHttp.push(`${m.params.response.status} ${m.params.response.url}`);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => { const id = seq++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
    const evalJs = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error'); return r.result?.value; };
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');

    const probePages = [
      { id: 'v0880', url: 'examples/v0880-ftwater-powerwater-refraction-demo.html', expectBinder: true },
      { id: 'v0640', url: 'examples/v0640-pbr-sh16-ibl-gi-demo.html', expectBinder: true },
      { id: 'v0760', url: 'examples/v0760-100k-spheres-3track-xray-benchmark-demo.html', expectBinder: true },
      { id: 'v0910', url: 'examples/v0910-webgl2-cdlod-terrain-vdm-demo.html', expectBinder: true },
      { id: 'v0970', url: 'examples/v0970-ft-staticbatch-singleobject-demo.html', expectBinder: true },
      { id: 'v1120', url: 'examples/v1120-ftwater2-crest-fft-and-baked-demo.html', expectBinder: true },
      { id: 'v1110', url: 'examples/v1110-souls-dark-fantasy-slice-demo.html', expectBinder: false },
    ];
    for (const p of probePages) {
      await send('Page.navigate', { url: `http://127.0.0.1:${port}/${p.url}` });
      const readyExpr = p.expectBinder ? `Boolean(window.__FT_SHOWCASE_CAMERA__ && document.querySelector('canvas'))` : `Boolean(window.__FT_SOULS_SLICE_API__)`;
      for (let w = 0; w < 40; w += 1) { if (await evalJs(readyExpr)) break; await sleep(200); }
      await sleep(150);
      const r = await evalJs(`(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const b = window.__FT_SHOWCASE_CAMERA__;
        if (!${p.expectBinder}) return { hasBinder: Boolean(b), hasHud: Boolean(document.querySelector('[data-ft-showcase-cam-hud="1"]')) };
        if (!b) return { hasBinder: false };
        const c = document.querySelector('canvas');
        const st0 = b.getState();
        c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, altKey: true, clientX: 500, clientY: 360, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 560, clientY: 375, pointerId: 1 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1 }));
        await sleep(50);
        const yawDelta = Math.abs(b.getState().yaw - st0.yaw);
        const p0 = [...b.getState().position];
        c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 2, clientX: 500, clientY: 360, pointerId: 2 }));
        window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code: 'KeyW', key: 'w' }));
        await sleep(120);
        window.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, code: 'KeyW', key: 'w' }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 2, pointerId: 2 }));
        await sleep(50);
        const p1 = b.getState().position;
        const flyDist = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
        const inp = document.createElement('input');
        document.body.appendChild(inp); inp.focus();
        const pi0 = [...b.getState().position];
        inp.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code: 'KeyW', key: 'w' }));
        inp.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code: 'KeyF', key: 'f' }));
        await sleep(80);
        inp.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, code: 'KeyW', key: 'w' }));
        const hijacked = Math.hypot(b.getState().position[0] - pi0[0], b.getState().position[1] - pi0[1], b.getState().position[2] - pi0[2]) > 1e-4;
        inp.blur(); inp.remove();
        window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code: 'KeyF', key: 'f' }));
        await sleep(220);
        return { hasBinder: true, hasHud: Boolean(document.querySelector('[data-ft-showcase-cam-hud="1"]')), yawDelta, flyDist, hijacked };
      })()`);
      if (p.expectBinder) {
        assert.equal(r.hasBinder, true, `${p.id} 必须挂载 __FT_SHOWCASE_CAMERA__`);
        assert.equal(r.hasHud, true, `${p.id} 必须显示统一快捷键徽标`);
        assert.ok(r.yawDelta > 0.05, `${p.id} Alt+左键环绕必须更新 yaw`);
        assert.ok(r.flyDist > 0.2, `${p.id} 右键+WASD 飞行必须更新相机位置`);
        assert.equal(r.hijacked, false, `${p.id} <input> 聚焦严禁劫持键盘`);
      } else {
        assert.equal(r.hasBinder, false, `${p.id} 玩法页绝不可被误覆观察相机`);
        assert.equal(r.hasHud, false, `${p.id} 玩法页绝不可注入观察相机徽标`);
      }
    }

    // showcase.html + v1120 快捷入口
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/examples/showcase.html` });
    for (let w = 0; w < 30; w += 1) { if (await evalJs(`Boolean(document.querySelector('[data-jump="ftwater2-dual-track"]'))`)) break; await sleep(150); }
    assert.equal(await evalJs(`Boolean(document.querySelector('[data-jump="ftwater2-dual-track"]'))`), true);

    // v1100 3D Gizmo 拖拽 + Ctrl+Z / Ctrl+Y 四向同步
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/examples/v1100-data-driven-gameobject-editor-demo.html` });
    for (let w = 0; w < 40; w += 1) { if (await evalJs(`Boolean(window.__FT_V1100_API__?.gizmoBridge)`)) break; await sleep(200); }
    await sleep(150);
    const v1100Ok = await evalJs(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const api = window.__FT_V1100_API__;
      const go = api.world.findById(api.hierarchy.getSelectedId());
      const p0 = [...go.transform.localPosition];
      const w0 = api.gizmoBridge.getSelectedWorldPosition();
      const w1 = [w0[0] + 1.8, w0[1] + 0.4, w0[2] - 0.9];
      api.gizmoBridge.setMode('translate');
      api.gizmoBridge.applyLiveWorldSnap({ position: w1, rotationDeg: [0, 0, 0], scale: [1, 1, 1] });
      api.gizmoBridge.commitWorldSnapTransaction({ position: w0, rotationDeg: [0, 0, 0], scale: [1, 1, 1] }, { position: w1, rotationDeg: [0, 0, 0], scale: [1, 1, 1] }, 'translate');
      await sleep(80);
      const u1 = api.bus.getHistoryStats().undoDepth;
      window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key: 'z', code: 'KeyZ' }));
      await sleep(80);
      const u0 = api.bus.getHistoryStats().undoDepth;
      const pUndo = [...go.transform.localPosition];
      window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key: 'y', code: 'KeyY' }));
      await sleep(80);
      return { u1, u0, uRedo: api.bus.getHistoryStats().undoDepth, reverted: Math.hypot(pUndo[0] - p0[0], pUndo[1] - p0[1], pUndo[2] - p0[2]) < 1e-4 };
    })()`);
    assert.equal(v1100Ok.u1, 1);
    assert.equal(v1100Ok.u0, 0);
    assert.equal(v1100Ok.uRedo, 1);
    assert.equal(v1100Ok.reverted, true);
    assert.deepEqual(errors, [], `跨 9 展示页控制台零报错: ${errors.join('; ')}`);
    assert.deepEqual(badHttp, [], `跨 9 展示页零 HTTP>=400: ${badHttp.join('; ')}`);
    await send('Browser.close').catch((err) => { console.debug(err?.message || err); });
  } finally {
    try { ws?.close(); } catch (err) { console.debug(err?.message || err); }
    if (chrome && !chrome.killed) { await sleep(300); try { chrome.kill(); } catch (err) { console.debug(err?.message || err); } }
    try { srv.kill(); } catch (err) { console.debug(err?.message || err); }
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (err) { console.debug(err?.message || err); }
  }
});
