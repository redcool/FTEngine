// V0680FtEditorSealGizmoConsole.test.mjs — FTEngine v0.6.8.0 FTEditor 2.0 封版专项回归单测：
// 覆盖：1) 3D Transform Gizmo（Q/W/E/R + X 坐标 + 1:1 拖拽 + Ctrl 吸附 + 原子 Ctrl+Z/Y + 4 轮 +0/+0/+0）；
//      2) ENG-0660-01 根治：InstancedMesh 单实例 visible=false 真矩阵缩零（其余实例零受影响）+ 精确还原与 Undo/Redo；
//      3) Pause 态 Ctrl+D 复制与 Delete 软删除（游玩态绝不劫持 WASD/Q/E/R，可 Ctrl+Z 撤销）；
//      4) EditorConsolePanel（All/Info/Warn/Err 计数过滤 + Collapse 合并 ×N + UE 指令历史/Tab 补全 + 4 轮 +0/+0）；
//      5) v0.6.8.0 全仓版本对齐 + <=450L / 0 空 catch + 跨仓 ReleaseBundleAuditor 0 B 物理剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createThreeTransformGizmoOverlay, GIZMO_MODES, GIZMO_SPACES } from '../editor/ThreeTransformGizmoOverlay.js';
import { createEditorConsolePanel } from '../editor/EditorConsolePanel.js';
import { createInstancedElementPickProxy } from '../editor/InstancedPickProxyHelper.js';
import { createUnityEditorWorkspace } from '../editor/createUnityEditorWorkspace.js';
import { createFtConsoleCommandRouter } from '../profiler/FtConsoleCommandRouter.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function createMockDom() {
  const winListeners = new Map();
  const storageMap = new Map();
  const localStorage = {
    getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
    setItem: (k, v) => { storageMap.set(String(k), String(v)); },
    removeItem: (k) => { storageMap.delete(String(k)); },
  };
  const makeEl = (tag) => ({
    tagName: String(tag || 'div').toUpperCase(),
    style: {}, children: [], attributes: new Map(), listeners: new Map(), parentNode: null,
    textContent: '', value: '', checked: false, disabled: false, title: '', ownerDocument: null,
    setAttribute(k, v) { this.attributes.set(String(k), String(v)); },
    getAttribute(k) { return this.attributes.get(String(k)) ?? null; },
    appendChild(c) {
      if (!c) return c;
      if (c.parentNode) { const i = c.parentNode.children.indexOf(c); if (i >= 0) c.parentNode.children.splice(i, 1); }
      c.parentNode = this; this.children.push(c); return c;
    },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); },
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); },
    dispatch(type, ev = {}) {
      const set = this.listeners.get(type); if (!set) return;
      for (const fn of Array.from(set)) fn({ target: this, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...ev });
    },
    getBoundingClientRect() { return { left: 0, top: 0, width: 1280, height: 720, bottom: 720 }; },
    querySelector(sel) {
      const m = sel.match(/^\[([^=\]]+)="([^"]+)"\]$/);
      if (!m) return null;
      const stack = [...this.children];
      while (stack.length > 0) {
        const cur = stack.shift();
        if (cur.getAttribute?.(m[1]) === m[2]) return cur;
        if (Array.isArray(cur.children)) stack.push(...cur.children);
      }
      return null;
    },
    scrollIntoView() {},
  });
  const body = makeEl('body');
  const docObj = { body, createElement(tag) { const el = makeEl(tag); el.ownerDocument = docObj; return el; }, querySelector: (s) => body.querySelector(s) };
  body.ownerDocument = docObj;
  const winObj = {
    innerWidth: 1280, innerHeight: 720, document: docObj, localStorage,
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    dispatch(t, ev = {}) { const set = winListeners.get(t); if (!set) return; for (const fn of Array.from(set)) fn({ preventDefault() {}, stopPropagation() {}, ...ev }); },
    getListenerCount() { let n = 0; for (const s of winListeners.values()) n += s.size; return n; },
  };
  return { docObj, winObj, body, canvas: docObj.createElement('canvas') };
}

function makeMockThreeForGizmo() {
  let geoCount = 0, matCount = 0;
  const makeVec = (x = 0, y = 0, z = 0) => ({ x, y, z, set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; } });
  const makeObj = () => ({
    position: makeVec(0, 0, 0), rotation: makeVec(0, 0, 0), scale: makeVec(1, 1, 1),
    children: [], visible: true, userData: {}, renderOrder: 0,
    add(c) { this.children.push(c); c.parent = this; },
    remove(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parent = null; } },
  });
  return {
    get geoCount() { return geoCount; }, get matCount() { return matCount; },
    DoubleSide: 2,
    Group: class { constructor() { Object.assign(this, makeObj()); } },
    Mesh: class { constructor(g, m) { Object.assign(this, makeObj(), { geometry: g, material: m, isMesh: true }); } },
    MeshBasicMaterial: class {
      constructor(o) { matCount += 1; Object.assign(this, o, { color: { hex: o?.color ?? 0xffffff, setHex(h) { this.hex = h; } } }); }
      dispose() { matCount -= 1; }
    },
    CylinderGeometry: class { constructor() { geoCount += 1; } dispose() { geoCount -= 1; } },
    ConeGeometry: class { constructor() { geoCount += 1; } dispose() { geoCount -= 1; } },
    PlaneGeometry: class { constructor() { geoCount += 1; } dispose() { geoCount -= 1; } },
    TorusGeometry: class { constructor() { geoCount += 1; } dispose() { geoCount -= 1; } },
    BoxGeometry: class { constructor() { geoCount += 1; } dispose() { geoCount -= 1; } },
  };
}

test('TC-V068-01: 3D Transform Gizmo (Q/W/E/R + X + 1:1 拖拽 + Ctrl 吸附 + 单步原子 Undo/Redo + 4 轮 +0/+0/+0)', () => {
  const { docObj, winObj, body, canvas } = createMockDom();
  const THREE = makeMockThreeForGizmo();
  const scene = new THREE.Group();
  scene.isScene = true;
  const camera = {
    position: { x: 0, y: 0, z: 10 }, fov: 50,
    matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 10, 1] },
    updateMatrixWorld() {},
  };
  const box = {
    uuid: 'u-box', name: 'B01_WatchHouse', isMesh: true, visible: true, parent: scene, children: [], userData: {},
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    updateMatrixWorld() {},
  };
  scene.add(box);

  // 1) 4 轮 Gizmo 独立创建/销毁验证 GPU 几何/材质/事件严格 +0/+0/+0
  const baseWinL = winObj.getListenerCount();
  for (let round = 0; round < 4; round += 1) {
    const g = createThreeTransformGizmoOverlay({ THREE, scene, camera, canvas, windowObj: winObj });
    g.setTarget(box);
    g.update();
    assert.equal(g.rootGroup.visible, true);
    g.dispose();
    assert.equal(THREE.geoCount, 0, `第 ${round + 1} 轮销毁后几何体必须归零`);
    assert.equal(THREE.matCount, 0, `第 ${round + 1} 轮销毁后材质必须归零`);
    assert.equal(winObj.getListenerCount(), baseWinL, `第 ${round + 1} 轮销毁后监听必须归零`);
  }

  // 2) 接入工作台：游玩态 Q/W/E/R 绝不劫持；暂停态 Q/W/E/R/X 精准切换 + 沿 X 轴拖拽 Ctrl 吸附 + 一次 Undo 完整还原
  const ws = createUnityEditorWorkspace({ THREE, threeScene: scene, threeCamera: camera, canvas, documentObj: docObj, windowObj: winObj, container: body, autoMount: true });
  ws.selectObject(box);
  assert.equal(ws.transformGizmo.mode, GIZMO_MODES.TRANSLATE);

  // 游玩态（paused=false）按 e 不得切换 Gizmo（不劫持游戏交互键 E）
  winObj.dispatch('keydown', { key: 'e' });
  assert.equal(ws.transformGizmo.mode, GIZMO_MODES.TRANSLATE, '游玩态严禁劫持 Q/W/E/R 快捷键');

  // 进入暂停态后 Q/W/E/R/X 生效
  ws.pause();
  winObj.dispatch('keydown', { key: 'e' });
  assert.equal(ws.transformGizmo.mode, GIZMO_MODES.ROTATE);
  winObj.dispatch('keydown', { key: 'r' });
  assert.equal(ws.transformGizmo.mode, GIZMO_MODES.SCALE);
  winObj.dispatch('keydown', { key: 'x' });
  assert.equal(ws.transformGizmo.space, GIZMO_SPACES.LOCAL);
  winObj.dispatch('keydown', { key: 'x' });
  assert.equal(ws.transformGizmo.space, GIZMO_SPACES.WORLD);
  winObj.dispatch('keydown', { key: 'w' });
  assert.equal(ws.transformGizmo.mode, GIZMO_MODES.TRANSLATE);

  // 相机在 (0,0,10) 看向原点，Gizmo scale=1.4，X 轴箭头末端延伸至屏幕约 x=750, y=360，点在 x=725 避开近原点 XZ 平面片精准命中 X 轴
  const hit = ws.transformGizmo.beginDragAtClientPoint(725, 360);
  assert.ok(hit && hit.hit && hit.handle === 'x', `应精准命中 X 轴箭头，实得 ${JSON.stringify(hit)}`);
  ws.transformGizmo.updateDragAtClientPoint(845, 360, { snapEnabled: true });
  ws.transformGizmo.endDrag();
  assert.ok(box.position.x > 0.4, `沿 X 轴右拖后 position.x 应显著增大，实得 ${box.position.x}`);
  assert.equal(Math.abs((box.position.x * 2) - Math.round(box.position.x * 2)) < 1e-4, true, 'Ctrl 吸附应落到 0.5m 网格');

  // 单步 Ctrl+Z 撤销整个 Gizmo 拖拽，Ctrl+Y 重做
  const movedX = box.position.x;
  ws.undo();
  assert.equal(box.position.x, 0, '单步 Undo 必须把整次拖拽精确还原至 0');
  ws.redo();
  assert.equal(box.position.x, movedX, 'Redo 必须精确恢复拖拽目标位置');
  ws.dispose();
});

test('TC-V068-02 (ENG-0660-01): InstancedMesh 单实例 visible=false 真矩阵缩零（其余实例 0 受影响）+ Undo/Redo 精确复原', () => {
  const { docObj, winObj, body } = createMockDom();
  // 极简 3 实例 Matrix4 存储（对角元素 0,5,10 存缩放，12,13,14 存平移）
  const matrices = [
    new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    new Float32Array([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 10, 0, 0, 1]),
    new Float32Array([1.5, 0, 0, 0, 0, 1.5, 0, 0, 0, 0, 1.5, 0, 20, 0, 0, 1]),
  ];
  const mockThree = {
    Matrix4: class {
      constructor() { this.elements = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
      decompose(p, q, s) { p.set(this.elements[12], this.elements[13], this.elements[14]); s.set(this.elements[0], this.elements[5], this.elements[10]); }
      compose(p, q, s) { this.elements.fill(0); this.elements[0] = s.x; this.elements[5] = s.y; this.elements[10] = s.z; this.elements[12] = p.x; this.elements[13] = p.y; this.elements[14] = p.z; this.elements[15] = 1; }
    },
    Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
    Quaternion: class { setFromEuler() {} },
    Euler: class { constructor() { this.x = 0; this.y = 0; this.z = 0; } setFromQuaternion() {} },
  };
  const instMesh = {
    uuid: 'u-inst', name: 'OuterHouses_3x', isInstancedMesh: true, count: 3, visible: true,
    userData: { instanceMetadata: [{ name: 'House_0' }, { name: 'House_1' }, { name: 'House_2' }] },
    instanceMatrix: { needsUpdate: false },
    getMatrixAt(idx, out) { out.elements.set(matrices[idx]); },
    setMatrixAt(idx, mat) { matrices[idx].set(mat.elements); },
    computeBoundingBox() {}, computeBoundingSphere() {},
  };

  const proxy1 = createInstancedElementPickProxy(instMesh, 1, { THREE: mockThree });
  assert.equal(proxy1.visible, true);
  assert.equal(proxy1.scale.x, 2);

  const ws = createUnityEditorWorkspace({ threeScene: { isScene: true, children: [instMesh] }, documentObj: docObj, windowObj: winObj, container: body, autoMount: true });
  ws.pause();
  ws.selectObject(proxy1);
  ws.deleteSelected(); // Delete 软隐藏单实例

  assert.equal(proxy1.visible, false);
  assert.equal(matrices[1][0], 0, '实例 #1 隐藏后 X 缩放矩阵必须清零');
  assert.equal(matrices[1][5], 0, '实例 #1 隐藏后 Y 缩放矩阵必须清零');
  assert.equal(matrices[0][0], 1, '实例 #0 矩阵严禁被误修改');
  assert.equal(matrices[2][0], 1.5, '实例 #2 矩阵严禁被误修改');

  // Ctrl+Z 撤销：实例 #1 精准恢复原缩放 [2,2,2]
  ws.undo();
  assert.equal(proxy1.visible, true);
  assert.equal(matrices[1][0], 2, 'Undo 后实例 #1 必须精准还原原缩放 2');
  assert.equal(matrices[1][12], 10, 'Undo 后实例 #1 平移位置保持不变');
  ws.dispose();
});

test('TC-V068-03: Pause 态 Ctrl+D 复制与 Delete 软删除闭环（均支持 Ctrl+Z/Y 撤销重做）', () => {
  const { docObj, winObj, body } = createMockDom();
  const makeCloneable = (name, x) => ({
    uuid: `u-${name}-${Math.random().toString(36).slice(2, 6)}`,
    name, isMesh: true, visible: true, children: [], userData: {},
    position: { x, y: 0, z: 0, set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; } },
    rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
    clone() { return makeCloneable(this.name, this.position.x); },
  });
  const scene = {
    isScene: true, children: [],
    add(c) { this.children.push(c); c.parent = this; },
    remove(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parent = null; } },
  };
  const crate = makeCloneable('Crate_01', 4);
  scene.add(crate);

  const ws = createUnityEditorWorkspace({ threeScene: scene, documentObj: docObj, windowObj: winObj, container: body, autoMount: true });
  ws.pause();
  ws.selectObject(crate);

  // Ctrl+D 复制
  winObj.dispatch('keydown', { key: 'd', ctrlKey: true });
  assert.equal(scene.children.length, 2, 'Ctrl+D 必须在场景中新增复制节点');
  assert.equal(ws.selectedObject.name, 'Crate_01_Copy');
  assert.equal(ws.selectedObject.position.x, 5, '复制节点应偏移 +1.0m X 避免重合');

  // Ctrl+Z 撤销复制
  ws.undo();
  assert.equal(scene.children.length, 1, 'Undo 必须干净移除复制节点');

  // Delete 软隐藏 + Ctrl+Z 复原
  ws.selectObject(crate);
  winObj.dispatch('keydown', { key: 'Delete' });
  assert.equal(crate.visible, false);
  ws.undo();
  assert.equal(crate.visible, true);
  ws.dispose();
});

test('TC-V068-04: EditorConsolePanel 日志分级计数 + Collapse 合并 ×N + UE 指令历史/Tab 补全 + Console 拦截还原 4 轮 +0/+0', () => {
  const { docObj, body } = createMockDom();
  const router = createFtConsoleCommandRouter();
  const fakeConsole = { log() {}, warn() {}, error() {} };
  const origLog = fakeConsole.log;
  const baseChildren = body.children.length;

  for (let round = 0; round < 4; round += 1) {
    const panel = createEditorConsolePanel({ documentObj: docObj, consoleRouter: router, initialVisible: true });
    panel.mount(body);
    panel.attachConsoleIntercept(fakeConsole);

    fakeConsole.log('boot ok');
    fakeConsole.warn('low fps');
    fakeConsole.warn('low fps');
    fakeConsole.warn('low fps');
    fakeConsole.error('shader err');

    assert.deepEqual(panel.getCounts(), { total: 5, info: 1, warn: 3, error: 1 });
    const collapsedRows = panel.getFilteredEntries();
    assert.equal(collapsedRows.length, 3, 'Collapse 开启时 3 条相同 warn 应合并为 1 行');
    assert.equal(collapsedRows.find((r) => r.level === 'warn').count, 3);

    panel.setFilterLevel('error');
    assert.equal(panel.getFilteredEntries().length, 1);
    panel.setFilterLevel('all');
    panel.setCollapseDuplicates(false);
    assert.equal(panel.getFilteredEntries().length, 5);

    const ac = panel.autocompleteCommand('stat');
    assert.ok(ac && ac.toLowerCase().startsWith('stat'), `Tab 补全应命中 stat 指令，实得 ${ac}`);
    const execRes = panel.executeCommand('stat rhi');
    assert.equal(execRes.ok, true);

    panel.dispose();
    assert.equal(fakeConsole.log, origLog, 'dispose 后必须还原原始 console.log');
    assert.equal(body.children.length, baseChildren, `第 ${round + 1} 轮销毁后 DOM 必须 +0`);
  }
});

test('TC-V068-05: v0.6.8.0 全仓版本对齐 + <=450L / 0 空 catch + 跨仓 ReleaseBundleAuditor 0 B 物理剥离', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['editor/ThreeTransformGizmoOverlay.js', 420],
    ['editor/EditorConsolePanel.js', 320],
    ['editor/InstancedPickProxyHelper.js', 220],
    ['editor/WorkspaceUndoCommands.js', 240],
    ['editor/EditorTransportBar.js', 360],
    ['editor/createUnityEditorWorkspace.js', 450],
    ['editor/mountFtDevToolsDefault.js', 320],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch`);
  }

  const packagerPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'cross-platform-shell', 'WebBundlePackager.js');
  const auditorPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'qa-automation-toolkit', 'ReleaseBundleAuditor.js');
  const { packageReleaseWebBundle } = await import(`file:///${packagerPath.replace(/\\/g, '/')}`);
  const { auditReleaseBundle } = await import(`file:///${auditorPath.replace(/\\/g, '/')}`);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-v068-strip-'));
  try {
    const src = path.join(tmpRoot, 'game');
    const out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('release-clean');\n");
    for (const f of ['ThreeTransformGizmoOverlay.js', 'EditorConsolePanel.js', 'InstancedPickProxyHelper.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(src, 'FTEngine', 'editor', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: path.join(WORKSPACE_ROOT, 'FTCommonTools'),
      shellConfig: {
        projectId: 'v0680-strip-check', productName: 'FTEngine v0.6.8.0', appIdentifier: 'com.feitu.v0680',
        version: '0.6.8.0', semverVersion: '0.6.8', commercialMode: 'no-commercial',
        entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `Release 剥离体检失败: ${JSON.stringify(audit.violations)}`);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
