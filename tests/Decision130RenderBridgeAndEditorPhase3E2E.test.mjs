// Decision130RenderBridgeAndEditorPhase3E2E.test.mjs — 决策 #130 Wave 2 (T-20261228-006) L3 SoA→四轨渲染直桥 + Inspector Rotation/58px/JSON持久化 + v1100 真实 SoA 联动双实拍 E2E。
// 严守：绝不触碰或关闭人类 Chrome！仅启动独立隔离 --user-data-dir 无头子进程并在 finally 先优雅 Browser.close 回收。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  FT_TRANSACTION_OPS,
  createFtSceneGraphWorld,
  createFtComponentRegistry,
  createFtPrefabLibrary,
  createFtSceneTransactionBus,
} from '../foundation/scene-graph/index.js';
import { createFtSceneGraphRenderBridge } from '../rendering/pipeline/FtSceneGraphRenderBridge.js';
import { createSceneRenderTrackDispatcher, SCENE_RENDER_TRACKS } from '../rendering/pipeline/SceneRenderTrackDispatcher.js';
import {
  createFtSchemaInspectorPanel,
  quatToEulerDeg,
  eulerDegToQuat,
} from '../editor/FtSchemaInspectorPanel.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'v1100-verify');

function createMockThree() {
  class Vec3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } setScalar(s) { this.x = s; this.y = s; this.z = s; return this; } }
  class Quat { constructor() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; } }
  class Mat4 {
    constructor() { this.elements = new Float32Array(16); }
    fromArray(arr) { this.elements.set(arr); return this; }
    decompose(p, _q, s) { const e = this.elements; p.set(e[12], e[13], e[14]); s.set(Math.hypot(e[0], e[1], e[2]) || 1, Math.hypot(e[4], e[5], e[6]) || 1, Math.hypot(e[8], e[9], e[10]) || 1); return this; }
  }
  class Group { constructor() { this.name = ''; this.children = []; this.parent = null; } add(o) { o.parent = this; this.children.push(o); } remove(o) { const i = this.children.indexOf(o); if (i >= 0) this.children.splice(i, 1); o.parent = null; } }
  class Mesh { constructor(geo, mat) { this.geometry = geo; this.material = mat; this.position = new Vec3(); this.quaternion = new Quat(); this.scale = new Vec3(1, 1, 1); this.rotation = new Vec3(); this.visible = true; this.userData = {}; } }
  return { Vector3: Vec3, Quaternion: Quat, Matrix4: Mat4, Group, Mesh };
}

function createMockEl(tag) {
  return {
    tagName: String(tag || 'DIV').toUpperCase(), className: '', id: '', value: '', title: '', type: '', disabled: false, checked: false, selected: false,
    dataset: {}, style: { cssText: '' }, children: [], listeners: new Map(), _text: '',
    get textContent() { return this._text; }, set textContent(v) { this._text = String(v ?? ''); },
    appendChild(c) { this.children.push(c); return c; }, append(...ns) { for (const n of ns) this.children.push(n); },
    replaceChildren(...ns) { this.children = [...ns]; }, remove() {},
    addEventListener(ev, fn) { if (!this.listeners.has(ev)) this.listeners.set(ev, []); this.listeners.get(ev).push(fn); },
    trigger(ev, payload = {}) { for (const fn of (this.listeners.get(ev) || [])) fn(payload); },
  };
}

function walkNodes(node, out = []) { if (!node) return out; out.push(node); for (const ch of (node.children || [])) walkNodes(ch, out); return out; }
function findFreePort() { return new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); }); }

function findIsolatedBrowserExe() {
  const envPath = process.env.CHROME_PATH ? String(process.env.CHROME_PATH).trim() : '';
  if (envPath && fs.existsSync(envPath)) return envPath;
  const pf = process.env.PROGRAMFILES || path.resolve(path.sep, 'Program Files');
  const pf86 = process.env['PROGRAMFILES(X86)'] || path.resolve(path.sep, 'Program Files (x86)');
  for (const p of [path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')]) if (fs.existsSync(p)) return p;
  return null;
}

async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now(); let lastErr = null;
  while (Date.now() - t0 < timeoutMs) { try { if ((await fetch(url)).ok) return; } catch (err) { lastErr = err; } await new Promise((r) => setTimeout(r, 150)); }
  throw new Error(`HTTP timeout: ${url} (${lastErr?.message || 'no response'})`);
}

class MiniCdp {
  constructor(wsUrl) {
    this.id = 1; this.pending = new Map(); this.consoleErrors = []; this.pageErrors = []; this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) { const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id); if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error))); else res(m.result); }
      else if (m.method === 'Runtime.exceptionThrown') this.pageErrors.push(m.params?.exceptionDetails?.text || 'exception');
      else if (m.method === 'Console.messageAdded' && m.params?.message?.level === 'error') this.consoleErrors.push(m.params.message.text || 'console.error');
    });
  }
  send(method, params = {}) { const id = this.id++; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error'); return r.result?.value; }
  close() { try { this.ws.close(); } catch (err) { console.debug?.('[d130w2-cdp] close:', err?.message || err); } }
}

test('D130W2-01: FtSceneGraphRenderBridge 零 OOP 散射直读 SoA 同步 SceneRenderTrackDispatcher + 显隐/漂移 + 4 轮 +0/+0', () => {
  // 源码级契约：严禁在 FtSceneGraphRenderBridge.js 内调用 listAllGameObjects 或 getComponent OOP 散射
  const bridgeSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering', 'pipeline', 'FtSceneGraphRenderBridge.js'), 'utf8');
  assert.doesNotMatch(bridgeSrc, /listAllGameObjects\s*\(|\.getComponent\s*\(/, 'FtSceneGraphRenderBridge 严禁 OOP 散射');
  assert.doesNotMatch(bridgeSrc, /from\s+['"][^'"]*(?:editor|mcp)\//, 'L3 Bridge 严禁反向导入 editor/ 或 mcp/');

  const THREE = createMockThree();
  const registry = createFtComponentRegistry();

  for (let round = 0; round < 4; round += 1) {
    const world = createFtSceneGraphWorld({ worldName: `BridgeRound_${round}` });
    const scene = new THREE.Group();
    const dispatcher = createSceneRenderTrackDispatcher({
      THREE, scene, geometries: [{}], materials: [{}], preferredTrack: SCENE_RENDER_TRACKS.SINGLE_OBJECT,
    });
    const lightsSeen = [];
    const tracksSeen = [];
    const bridge = createFtSceneGraphRenderBridge({
      world,
      dispatcher,
      onLightEntry: (l) => lightsSeen.push({ id: l.entityId, intensity: l.intensity, hex: l.colorHex }),
      onTrackBridgeEntry: (b) => tracksSeen.push({ id: b.entityId, track: b.track, count: b.instanceCount }),
    });

    const g1 = world.createGameObject({ name: 'Rock_A', position: [10, 0, -4] });
    g1.addComponent(registry.instantiate('FtMeshRenderer', { color: '#cc7733', materialId: 2, roughness: 0.4 }).component);
    const g2 = world.createGameObject({ name: 'Lamp_B', position: [0, 5, 0] });
    g2.addComponent(registry.instantiate('FtMeshRenderer', { color: '#38bdf8', materialId: 1 }).component);
    g2.addComponent(registry.instantiate('FtLightComponent', { lightType: 'point', color: '#38bdf8', intensity: 18, radius: 24 }).component);
    g2.addComponent(registry.instantiate('FtRenderTrackBridgeComponent', { track: 'ft_instance', instanceCount: 1200 }).component);

    const s1 = bridge.sync({ position: new THREE.Vector3(0, 5, 10) });
    assert.equal(s1.meshCount, 2);
    assert.equal(s1.lightCount, 1);
    assert.equal(s1.trackBridgeCount, 1);
    assert.equal(s1.dispatcherUpdated, true);
    assert.equal(dispatcher.instanceCount, 2);
    assert.equal(lightsSeen[0].intensity, 18);
    assert.equal(tracksSeen[0].track, 'ft_instance');
    assert.equal(tracksSeen[0].count, 1200);

    // 静态帧跳过冗余 setInstances 重建
    const sStatic = bridge.sync();
    assert.equal(sStatic.dispatcherUpdated, false, '稳态未变动帧不应重复 rebuildActiveTrack');

    // 回归断言（决策#132 Wave 3）：不动 Transform，仅改 color / metallic / castShadow / assetUrl 必须自动触发 dispatcherUpdated === true
    const g1Mesh = g1.getComponent('FtMeshRenderer');
    g1Mesh.props.color = '#e11d48';
    const sColor = bridge.sync();
    assert.equal(sColor.dispatcherUpdated, true, '仅修改 FtMeshRenderer.color 应自动触发 dispatcherUpdated === true');
    assert.equal(bridge.getActiveEntries()[0].colorHex, '#e11d48');
    assert.equal(bridge.sync().dispatcherUpdated, false, 'color 稳定后下一帧应恢复 false');

    g1Mesh.props.metallic = 0.88;
    assert.equal(bridge.sync().dispatcherUpdated, true, '仅修改 FtMeshRenderer.metallic 应自动触发 dispatcherUpdated === true');

    g1Mesh.props.castShadow = false;
    assert.equal(bridge.sync().dispatcherUpdated, true, '仅修改 FtMeshRenderer.castShadow 应自动触发 dispatcherUpdated === true');

    g1Mesh.props.assetUrl = 'shared-assets/glb/souls-dark-slice/souls_hero_knight.glb';
    assert.equal(bridge.sync().dispatcherUpdated, true, '仅修改 FtMeshRenderer.assetUrl 应自动触发 dispatcherUpdated === true');
    assert.equal(bridge.sync().dispatcherUpdated, false, '所有字段稳定后下一帧应恢复 false');

    // 隐藏 g1 后重新同步：dispatcher 实例数立刻减为 1
    g1.setActive(false);
    const sHidden = bridge.sync();
    assert.equal(sHidden.meshCount, 1);
    assert.equal(sHidden.dispatcherUpdated, true);
    assert.equal(dispatcher.instanceCount, 1);

    // 恢复 g1 并执行 FP64 原点漂移
    g1.setActive(true);
    bridge.applyOriginShift(100, 0, -50);
    const sShift = bridge.sync();
    assert.equal(sShift.meshCount, 2);
    assert.equal(sShift.dispatcherUpdated, true);
    assert.ok(Math.abs(g1.transform.localPosition[0] - 110) < 1e-4);

    bridge.dispose();
    dispatcher.dispose();
    world.dispose();
    assert.equal(bridge.getStats().disposed, true);
    assert.equal(bridge.getActiveEntries().length, 0);
    assert.equal(world.transformStore.count, 0);
  }
});

test('D130W2-02: FtSchemaInspectorPanel Euler Rotation 双向换算/事务撤销 + 58px 数值框 + JSON 导出与载入无损闭环', async () => {
  // 1) Euler <-> Quaternion 精度往返校验
  for (const [rx, ry, rz] of [[0, 90, 0], [15, 45, -30], [-25, 0, 60]]) {
    const q = eulerDegToQuat(rx, ry, rz);
    const back = quatToEulerDeg(q);
    assert.ok(Math.abs(back[0] - rx) < 1e-3 && Math.abs(back[1] - ry) < 1e-3 && Math.abs(back[2] - rz) < 1e-3, `Euler (${rx},${ry},${rz}) 往返偏差过大: ${back}`);
  }

  const prevDoc = globalThis.document;
  const fakeHead = createMockEl('head');
  globalThis.document = {
    head: fakeHead,
    getElementById: () => null,
    createElement: (tag) => createMockEl(tag),
  };

  try {
    const registry = createFtComponentRegistry();
    const prefabLibrary = createFtPrefabLibrary({ registry });
    const world = createFtSceneGraphWorld({ worldName: 'InspectorPhase3World' });
    const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary });
    const go = world.createGameObject({ id: 'go_turret_1', name: 'TestTurret', position: [2, 1, -3] });
    go.addComponent(registry.instantiate('FtMeshRenderer', { roughness: 0.42, metallic: 0.55 }).component);

    let savedPath = null;
    let savedDoc = null;
    const container = createMockEl('div');
    const inspector = createFtSchemaInspectorPanel({
      container,
      world,
      registry,
      prefabLibrary,
      bus,
      saveBridge: { saveJson: async (p, d) => { savedPath = p; savedDoc = d; return { ok: true }; } },
      savePath: 'content/data/scenes/test-v1100.json',
    });
    inspector.setSelection(go.id);

    const nodes = walkNodes(container);
    // 验证 Transform 三行（Position / Rotation (°) / Scale）均存在
    const tfRows = nodes.filter((n) => n.dataset?.transformField);
    assert.deepEqual(tfRows.map((r) => r.dataset.transformField), ['position', 'rotation', 'scale']);

    // 验证 range 旁数值框宽度为 58px
    const numBoxes = nodes.filter((n) => n.tagName === 'INPUT' && n.type === 'number' && String(n.style.cssText).includes('58px'));
    assert.ok(numBoxes.length >= 2, 'Roughness / Metallic 等范围滑块数值框必须加宽至 58px');

    // 通过 Rotation (°) 行修改 Y=90° 并验证写入 TransformSoAStore + Undo/Redo
    const rotRow = tfRows.find((r) => r.dataset.transformField === 'rotation');
    const rotInputs = walkNodes(rotRow).filter((n) => n.tagName === 'INPUT');
    assert.equal(rotInputs.length, 3);
    rotInputs[1].value = '90';
    rotInputs[1].trigger('change');
    const degAfter = quatToEulerDeg(go.transform.localRotation);
    assert.ok(Math.abs(degAfter[1] - 90) < 0.1, `Rotation Y 应更新为 90°，实际 ${degAfter[1]}`);

    assert.equal(bus.undo().ok, true);
    assert.ok(Math.abs(quatToEulerDeg(go.transform.localRotation)[1]) < 0.1, '撤销后 Rotation Y 应恢复 0°');
    assert.equal(bus.redo().ok, true);
    assert.ok(Math.abs(quatToEulerDeg(go.transform.localRotation)[1] - 90) < 0.1, '重做后 Rotation Y 应恢复 90°');

    // 导出 JSON（走 saveBridge）→ 清空/修改世界 → 载入 JSON 完整复原！
    const exportedJson = await inspector.exportSceneJson();
    assert.equal(savedPath, 'content/data/scenes/test-v1100.json');
    assert.equal(savedDoc.worldName, 'InspectorPhase3World');

    go.destroy();
    assert.equal(world.objectCount, 0);
    const loadRes = inspector.importSceneJson(exportedJson);
    assert.equal(loadRes.ok, true);
    assert.equal(world.objectCount, 1);
    const restored = world.findById('go_turret_1');
    assert.ok(restored);
    assert.ok(Math.abs(quatToEulerDeg(restored.transform.localRotation)[1] - 90) < 0.1, 'JSON 载入后必须无损恢复 90° 旋转');
    assert.equal(restored.getComponent('FtMeshRenderer').props.roughness, 0.42);

    inspector.dispose();
    world.dispose();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('D130W2-03: ReleaseBundleAuditor 实证 L3 FtSceneGraphRenderBridge 留存运行期且 L4 editor/mcp 严格 0 B 剥离 + 静态卫生', async () => {
  const caps = [
    ['rendering/pipeline/FtSceneGraphRenderBridge.js', 320],
    ['editor/FtSchemaInspectorPanel.js', 420],
    ['editor/FtHierarchyTreePanel.js', 420],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
  const driveRe = /(?:^|[\s"'`(,=])[A-Za-z]:[/\\]/;
  for (const [rel, cap] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines}L 超出上限 ${cap}L`);
    assert.equal((src.match(emptyCatchRe) || []).length, 0, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在 Windows 盘符`);
    if (rel.startsWith('editor/')) assert.doesNotMatch(src, /\.innerHTML\b/, `${rel} 严禁任何 .innerHTML`);
  }

  const packagerPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'cross-platform-shell', 'WebBundlePackager.js');
  const auditorPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'qa-automation-toolkit', 'ReleaseBundleAuditor.js');
  const { packageReleaseWebBundle } = await import(`file:///${packagerPath.replace(/\\/g, '/')}`);
  const { auditReleaseBundle } = await import(`file:///${auditorPath.replace(/\\/g, '/')}`);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d130w2-strip-'));
  try {
    const src = path.join(tmpRoot, 'game');
    const out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'rendering', 'pipeline'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "export const ok = true;\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'rendering', 'pipeline', 'FtSceneGraphRenderBridge.js'), path.join(src, 'FTEngine', 'rendering', 'pipeline', 'FtSceneGraphRenderBridge.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtSchemaInspectorPanel.js'), path.join(src, 'FTEngine', 'editor', 'FtSchemaInspectorPanel.js'));

    await packageReleaseWebBundle({
      projectRootDirectory: src,
      outputDirectory: out,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: path.join(WORKSPACE_ROOT, 'FTCommonTools'),
      shellConfig: {
        projectId: 'd130w2-release-check',
        productName: 'FTEngine D130 Wave 2',
        appIdentifier: 'com.feitu.d130w2',
        version: '0.9.8.0',
        semverVersion: '0.9.8',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'rendering', 'pipeline', 'FtSceneGraphRenderBridge.js')), true, 'L3 RenderBridge 必须保留在运行期包');
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, 'L4 editor/ 必须 0 B 物理剥离');
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'mcp')), false, 'L4 mcp/ 必须 0 B 物理剥离');
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 未通过: ${JSON.stringify(audit.violations || audit.errors)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('D130W2-04: 隔离无头 Chromium 实拍升级版 v1100 Demo（Rotation 行 + 58px 框 + ECS SoA 徽章 + 炮管真联动旋转 + 浏览器端 5 项 MCP）', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行真实无头实拍验证');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const devPort = await findFreePort();
  const cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d130w2-e2e-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], {
    cwd: ENGINE_ROOT, stdio: 'ignore',
  });
  let browserProc = null;
  let cdp = null;
  try {
    const url = `http://127.0.0.1:${devPort}/examples/v1100-data-driven-gameobject-editor-demo.html`;
    await waitHttpOk(url);
    browserProc = spawn(browserExe, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1440,900', '--enable-webgl', '--ignore-gpu-blocklist', '--no-first-run', '--no-default-browser-check', url,
    ], { stdio: 'ignore' });

    let wsUrl = null;
    for (let i = 0; i < 40; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const page = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
      } catch (err) { console.debug?.('[d130w2-e2e] wait cdp:', err?.message || err); }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(wsUrl, '无法连接隔离无头浏览器 CDP');

    cdp = new MiniCdp(wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Console.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

    for (let i = 0; i < 40; i += 1) {
      const ok = await cdp.eval(`Boolean(window.__FT_V1100_API__ && window.__FT_V1100_API__.renderBridge && document.querySelectorAll('.ft-hier-row').length >= 4)`);
      if (ok) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    // 采样炮管初始世界坐标 → 等待 650ms 旋转 → 再次采样验证 Turret_Barrel 真随父节点 TransformSoAStore 联动旋转！
    const beforeSpin = await cdp.eval(`(() => {
      const api = window.__FT_V1100_API__;
      const barrel = api.world.findByName('Turret_Barrel');
      const p = barrel.transform.getWorldPosition();
      return { x: p.x, z: p.z, ecsText: document.getElementById('st-ecs').textContent, tfRows: document.querySelectorAll('[data-transform-field]').length };
    })()`);
    await new Promise((r) => setTimeout(r, 650));
    const afterSpin = await cdp.eval(`(() => {
      const api = window.__FT_V1100_API__;
      const barrel = api.world.findByName('Turret_Barrel');
      const p = barrel.transform.getWorldPosition();
      const mcpSnap = api.mcpHandlers.execute('ftengine.gom.snapshot', { maxObjects: 12 });
      const mcpSchemas = api.mcpHandlers.execute('ftengine.gom.schema_list', {});
      return { x: p.x, z: p.z, ecsText: document.getElementById('st-ecs').textContent, mcpOk: Boolean(mcpSnap.ok && mcpSchemas.ok), objCount: mcpSnap.snapshot.objectCount };
    })()`);

    assert.equal(beforeSpin.tfRows, 3, 'Schema Inspector 必须展示 Position / Rotation (°) / Scale 三行');
    assert.match(afterSpin.ecsText, /ECS SoA:\s*TF=\d+/, '顶栏必须实时显示 ECS SoA 池计数');
    assert.equal(afterSpin.mcpOk, true, '浏览器端 mcpHandlers 必须成功路由 ftengine.gom.* 工具');
    const barrelMoved = Math.hypot(afterSpin.x - beforeSpin.x, afterSpin.z - beforeSpin.z);
    assert.ok(barrelMoved > 0.05, `Turret_Barrel 必须随父炮塔 TransformSoAStore 联动旋转（实测位移 ${barrelMoved.toFixed(4)}m）`);

    // 覆盖实拍图 1
    const shot1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const shot1Path = path.join(VERIFY_DIR, '01-v1100-human-ui-schema-inspector.png');
    fs.writeFileSync(shot1Path, Buffer.from(shot1.data, 'base64'));
    assert.ok(fs.statSync(shot1Path).size > 15000);

    // 触发模拟 AI Agent 共编按钮 + 刷新检查
    const afterAgent = await cdp.eval(`(() => {
      document.getElementById('btn-agent-demo').click();
      return {
        objects: window.__FT_V1100_API__.world.objectCount,
        variant: window.__FT_V1100_API__.getActiveScriptVariant(),
        ecsStats: window.__FT_V1100_API__.renderBridge.getStats(),
      };
    })()`);
    await new Promise((r) => setTimeout(r, 500));
    assert.ok(afterAgent.objects >= 7);
    assert.equal(afterAgent.variant, 'TurboSpinV2');
    assert.ok(afterAgent.ecsStats.meshCount >= 7);

    // 覆盖实拍图 2
    const shot2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const shot2Path = path.join(VERIFY_DIR, '02-v1100-agent-transact-live-sync.png');
    fs.writeFileSync(shot2Path, Buffer.from(shot2.data, 'base64'));
    assert.ok(fs.statSync(shot2Path).size > 15000);

    assert.deepEqual(cdp.consoleErrors, [], `页面存在 console.error: ${cdp.consoleErrors.join('; ')}`);
    assert.deepEqual(cdp.pageErrors, [], `页面存在异常: ${cdp.pageErrors.join('; ')}`);
  } finally {
    try { if (cdp) await Promise.race([cdp.send('Browser.close'), new Promise((r) => setTimeout(r, 1500))]); } catch (err) { console.debug?.('[d130w2-e2e] Browser.close:', err?.message || err); }
    cdp?.close();
    try { browserProc?.kill(); } catch (err) { console.debug?.('[d130w2-e2e] browser kill:', err?.message || err); }
    try { devProc?.kill(); } catch (err) { console.debug?.('[d130w2-e2e] dev kill:', err?.message || err); }
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 }); } catch (err) { console.debug?.('[d130w2-e2e] rm profile:', err?.message || err); }
  }
});
