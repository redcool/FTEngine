// Decision100ZeroGhostOutlinerUndo.test.mjs — 决策 #100 Wave 1（FTEngine v0.6.6.0）全链路回归单测
// 覆盖：
//   D100-01 (交付1): ThreePostProcessComposer 硬件 MSAA 4× 自动旁路冗余线性 FXAA + 入口相机/场景矩阵同步 + 变视口全 RT 清屏 + 非 MSAA 感知伽马 FXAA
//   D100-02 (交付2): Outliner 9 大标准分类（显式标签优先 + 智能兜底 + 类级显隐 + 分类/树视图切换）+ 3D 点选普通深层节点 & InstancedElementPickProxy 自动展开并居中 scrollIntoView
//   D100-03 (交付3): createUnityEditorWorkspace 正式接入 EditorCommandStack：Inspector Transform（含 InstancedElementPickProxy setMatrixAt 写回）/ 材质 / Outliner 显隐 / 右键菜单显隐 + mergeKey 短时合并 + Ctrl+Z/Y/Ctrl+Shift+Z 快捷键（不抢占文本输入）+ 顶栏 ↶/↷ 按钮同步
//   D100-04 (门禁): v0.6.6.0 全仓版本对齐 + 改动/新增文件 <=450L + 0 空 catch + 跨仓 ReleaseBundleAuditor 实证新增 editor 子单元 --release 0 B 物理剥离

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createThreePostProcessComposer,
  THREE_GLSL3_POST_COMPOSITE_FRAG,
} from '../rendering/post-process/ThreePostProcessComposer.js';
import {
  OUTLINER_CATEGORIES,
  classifyOutlinerCategory,
  resolveOutlinerSelectionChain,
  buildCategorizedOutlinerModel,
} from '../editor/OutlinerCategoryClassifier.js';
import { createSceneGraphOutlinerPanel } from '../editor/SceneGraphOutlinerPanel.js';
import { createInstancedElementPickProxy } from '../editor/InstancedPickProxyHelper.js';
import { createUnityEditorWorkspace } from '../editor/createUnityEditorWorkspace.js';
import { isTextEditingInputTarget, matchUndoRedoShortcut } from '../editor/WorkspaceUndoCommands.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function createMockDom() {
  const listeners = new Map();
  const makeEl = (tag) => {
    const el = {
      tagName: String(tag).toUpperCase(),
      style: {},
      attributes: {},
      children: [],
      parentNode: null,
      textContent: '',
      value: '',
      type: '',
      checked: false,
      disabled: false,
      title: '',
      _handlers: new Map(),
      _scrollCalls: [],
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); child.parentNode = null; },
      addEventListener(ev, fn) { if (!this._handlers.has(ev)) this._handlers.set(ev, []); this._handlers.get(ev).push(fn); },
      removeEventListener(ev, fn) { const arr = this._handlers.get(ev); if (arr) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); } },
      click() { for (const fn of (this._handlers.get('click') || [])) fn({ stopPropagation() {}, preventDefault() {}, target: this }); },
      scrollIntoView(opts) { this._scrollCalls.push(opts || {}); },
    };
    return el;
  };
  const body = makeEl('body');
  const docObj = { body, createElement: (t) => makeEl(t) };
  const rafQueue = [];
  const winObj = {
    addEventListener(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); },
    removeEventListener(ev, fn) { const arr = listeners.get(ev); if (arr) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); } },
    requestAnimationFrame(cb) { rafQueue.push(cb); return rafQueue.length; },
    flushRaf() { while (rafQueue.length > 0) rafQueue.shift()(); },
    dispatchKey(key, extra = {}) {
      let prevented = false;
      const ev = { key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: body, preventDefault() { prevented = true; }, ...extra };
      for (const fn of (listeners.get('keydown') || [])) fn(ev);
      return prevented;
    },
  };
  const findAll = (root, pred, out = []) => {
    if (pred(root)) out.push(root);
    for (const c of (root.children || [])) findAll(c, pred, out);
    return out;
  };
  return { docObj, winObj, body, findAll };
}

function makeMockThreeForComposer() {
  class Vec2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } }
  class Vec3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
  class DepthTexture { constructor(w, h) { this.image = { width: w, height: h }; } dispose() {} }
  class WebGLRenderTarget {
    constructor(w, h, opts = {}) {
      this.width = w; this.height = h; this.samples = opts.samples || 0;
      this.depthTexture = opts.depthTexture || null;
      this.resolveDepthBuffer = opts.resolveDepthBuffer !== false;
      this.resolveStencilBuffer = Boolean(opts.resolveStencilBuffer);
      this.texture = { wrapS: 0, wrapT: 0, anisotropy: 1 };
      this.viewport = { set() {} }; this.scissor = { set() {} }; this.scissorTest = false;
    }
    dispose() {}
  }
  class DataTexture { constructor(data) { this.image = { data }; } dispose() {} }
  class ShaderMaterial { constructor(opts) { this.uniforms = opts.uniforms || {}; } dispose() {} }
  class PlaneGeometry { dispose() {} }
  class Mesh { constructor(g, m) { this.geometry = g; this.material = m; } }
  class Scene { add() {} updateMatrixWorld() {} }
  class OrthographicCamera {}
  return {
    Vector2: Vec2, Vector3: Vec3, DepthTexture, WebGLRenderTarget, DataTexture, ShaderMaterial, PlaneGeometry, Mesh, Scene, OrthographicCamera,
    LinearFilter: 1006, NearestFilter: 1003, RGBAFormat: 1023, DepthFormat: 1026,
    UnsignedByteType: 1009, UnsignedIntType: 1014, HalfFloatType: 1016, ClampToEdgeWrapping: 1001, GLSL3: '300 es', NoBlending: 0,
  };
}

test('D100-01 (交付1): MSAA 4× 自动旁路线性 FXAA + 入口相机/场景矩阵同步 + 变视口全清 + 非 MSAA 感知伽马 FXAA', () => {
  assert.match(THREE_GLSL3_POST_COMPOSITE_FRAG, /float\s+ftPerceptualEdgeLuma\s*\(/, '非 MSAA FXAA 必须采用感知伽马亮度防止 HDR 溢色');
  const THREE = makeMockThreeForComposer();
  let clearCalls = 0;
  const renderer = {
    capabilities: { isWebGL2: true, maxSamples: 4 },
    info: { autoReset: true, render: { calls: 12, triangles: 1200 } },
    setRenderTarget() {}, setViewport() {}, setScissor() {}, setScissorTest() {},
    clear() { clearCalls += 1; },
    render() {},
  };

  // 1) PC WebGL2 MSAA 4x：自动旁路冗余后效 FXAA，消除双抗锯齿残影
  const composerMsaa = createThreePostProcessComposer({ THREE, renderer, maxWidth: 1280, maxHeight: 720, msaaSamples: 4, aaEnabled: true, enabled: true });
  let camSynced = 0, sceneSynced = 0, invInverted = 0;
  const fakeCam = {
    near: 0.15, far: 250,
    matrixWorld: { id: 1 },
    matrixWorldInverse: { copy() { return { invert() { invInverted += 1; } }; } },
    updateMatrixWorld() { camSynced += 1; },
  };
  const fakeScene = { updateMatrixWorld() { sceneSynced += 1; } };

  const m1 = composerMsaa.render(fakeScene, fakeCam);
  const d1 = composerMsaa.getDiagnostics();
  assert.equal(camSynced, 1, 'Pass 1 前必须同步 camera.updateMatrixWorld()');
  assert.equal(invInverted, 1, 'Pass 1 前必须同步 matrixWorldInverse');
  assert.equal(sceneSynced, 1, 'Pass 1 前必须同步 scene.updateMatrixWorld()');
  assert.equal(m1.aaMode, 'msaa_4x');
  assert.equal(d1.postAaBypassedByMsaa, true, 'MSAA 4x 下应自动旁路冗余后效 FXAA');
  assert.equal(composerMsaa.materials.finalCompositeMat.uniforms.uAaEnabled.value, 0.0);
  assert.equal(d1.subrectFullClearCount, 1, '首次渲染应执行全 RT 清屏');

  // 视口尺寸或 DRS 变更时触发一次全 RT 清屏，杜绝子区外旧帧像素残留
  composerMsaa.setDrsScale(0.75);
  composerMsaa.render(fakeScene, fakeCam);
  assert.equal(composerMsaa.getDiagnostics().subrectFullClearCount, 2);
  composerMsaa.render(fakeScene, fakeCam);
  assert.equal(composerMsaa.getDiagnostics().subrectFullClearCount, 2, '稳态不重复全清');
  assert.ok(clearCalls > 0);
  composerMsaa.dispose();

  // 2) 非 MSAA 路径（msaaSamples=0，移动端/回退）：保留感知伽马 EdgeLumaAA
  const composerMobile = createThreePostProcessComposer({ THREE, renderer, maxWidth: 640, maxHeight: 480, msaaSamples: 0, aaEnabled: true, enabled: true });
  const m2 = composerMobile.render(fakeScene, fakeCam);
  assert.equal(m2.aaMode, 'edge_luma');
  assert.equal(composerMobile.getDiagnostics().postAaBypassedByMsaa, false);
  assert.equal(composerMobile.materials.finalCompositeMat.uniforms.uAaEnabled.value, 1.0);
  composerMobile.dispose();
});

test('D100-02 (交付2): Outliner 9 大标准分类 + 3D 点选普通深层节点 & InstancedElementPickProxy 自动展开居中 scrollIntoView', () => {
  assert.equal(OUTLINER_CATEGORIES.length, 9, '必须精确定义 9 大标准分类');
  const { docObj, winObj, body, findAll } = createMockDom();

  const hero = { uuid: 'u_hero', name: 'Hero_LinChuan', isSkinnedMesh: true, visible: true, children: [] };
  const deepWall = { uuid: 'u_deep_wall', name: 'B04_InnerClinicWall', isMesh: true, visible: true, children: [] };
  const b04Group = { uuid: 'u_b04', name: 'Building_B04_Clinic', visible: true, userData: { isBuilding: true }, children: [deepWall] };
  deepWall.parent = b04Group;
  const crate = { uuid: 'u_crate', name: 'Prop_WoodenCrate_01', isMesh: true, visible: true, children: [] };
  const sun = { uuid: 'u_sun', name: 'MainSunLight', isLight: true, visible: true, children: [] };
  const cam = { uuid: 'u_cam', name: 'CutsceneCamera', isCamera: true, visible: true, children: [] };
  const vfx = { uuid: 'u_vfx', name: 'Vfx_CampfireSparks', isPoints: true, visible: true, children: [] };
  const sign = { uuid: 'u_sign', name: 'SdfText_GateSign', isMesh: true, visible: true, children: [] };
  const col = { uuid: 'u_col', name: 'Trigger_EastGate', visible: true, userData: { physicsColliderId: 'trig_1' }, children: [] };
  const customAudio = { uuid: 'u_misc', name: 'AmbientZoneAudio', visible: true, children: [] };
  const explicitOverride = { uuid: 'u_exp', name: 'MysteryNode', visible: true, userData: { ftOutlinerCategory: 'vfx' }, children: [] };

  const mockInstanced = {
    uuid: 'u_inst_city', name: 'OuterHouses_M1_Instanced', isInstancedMesh: true, count: 3, visible: true, children: [],
    matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    geometry: { boundingBox: { min: { x: -2, y: 0, z: -2 }, max: { x: 2, y: 6, z: 2 } } },
    instanceMatrix: { needsUpdate: false },
    userData: { isBuilding: true, instanceLabels: ['H01_East', 'H02_North', 'H03_West'] },
    getMatrixAt(id, target) { target.elements = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, id * 20, 0, -30, 1]; },
    setMatrixAt() {}, computeBoundingBox() {}, computeBoundingSphere() {},
  };

  assert.equal(classifyOutlinerCategory(hero), 'characters');
  assert.equal(classifyOutlinerCategory(b04Group), 'buildings_terrain');
  assert.equal(classifyOutlinerCategory(crate), 'props');
  assert.equal(classifyOutlinerCategory(sun), 'lighting');
  assert.equal(classifyOutlinerCategory(cam), 'cameras');
  assert.equal(classifyOutlinerCategory(vfx), 'vfx');
  assert.equal(classifyOutlinerCategory(sign), 'ui_labels');
  assert.equal(classifyOutlinerCategory(col), 'colliders_ai');
  assert.equal(classifyOutlinerCategory(customAudio), 'other');
  assert.equal(classifyOutlinerCategory(explicitOverride), 'vfx', '显式 userData.ftOutlinerCategory 必须最高优先级');

  const scene = { children: [hero, b04Group, mockInstanced, crate, sun, cam, vfx, sign, col, customAudio, explicitOverride] };
  const catModel = buildCategorizedOutlinerModel(scene.children, {});
  assert.equal(catModel.categories.length, 9, '9 类均非空时应完整呈现全部 9 大分类');

  const outliner = createSceneGraphOutlinerPanel({ documentObj: docObj, windowObj: winObj, threeScene: scene });
  outliner.mount(body);

  // 折叠 buildings_terrain 后，模拟 3D 点选深层节点 deepWall -> 自动展开分类+父组并 RAF 居中 scrollIntoView！
  outliner.collapsedCategories.add('buildings_terrain');
  outliner.expandedIds.delete('u_b04');
  outliner.refresh();
  outliner.setSelectedObject(deepWall);
  winObj.flushRaf();
  assert.equal(outliner.collapsedCategories.has('buildings_terrain'), false, '3D 点选应自动展开被折叠的目标分类');
  assert.equal(outliner.expandedIds.has('u_b04'), true, '3D 点选应自动展开全部祖先');
  assert.ok(outliner.lastSelectedRowEl, '应定位到高亮行 DOM');
  assert.deepEqual(outliner.lastSelectedRowEl._scrollCalls[0], { block: 'center', behavior: 'smooth' });

  // 模拟 3D 点选 InstancedElementPickProxy (#2 H03_West) -> 自动展开宿主 InstancedMesh 并渲染高亮 #2 实例行 + 居中滚屏！
  const proxy = createInstancedElementPickProxy(mockInstanced, 2);
  const chain = resolveOutlinerSelectionChain(proxy);
  assert.equal(chain.isInstanceProxy, true);
  assert.equal(chain.categoryKey, 'buildings_terrain');
  outliner.collapsedCategories.add('buildings_terrain');
  outliner.setSelectedObject(proxy);
  winObj.flushRaf();
  assert.equal(outliner.collapsedCategories.has('buildings_terrain'), false);
  assert.equal(outliner.lastSelectedRowEl.getAttribute('data-ft-outliner-instance-id'), '2');
  assert.equal(outliner.lastSelectedRowEl.getAttribute('data-ft-outliner-selected'), '1');
  assert.deepEqual(outliner.lastSelectedRowEl._scrollCalls[0], { block: 'center', behavior: 'smooth' });

  // 分类视图 ↔ 树视图切换 + 类级显隐按钮
  const catEye = findAll(body, (el) => el.attributes?.['data-ft-outliner-cat-eye'] === 'props')[0];
  assert.ok(catEye);
  catEye.click();
  assert.equal(crate.visible, false);
  outliner.setViewMode('tree');
  assert.equal(outliner.viewMode, 'tree');
  outliner.dispose();
});

test('D100-03 (交付3): createUnityEditorWorkspace Ctrl+Z/Y 撤销重做闭环（普通 Object3D + InstancedMesh 单实例 + 合并 + 文本焦点豁免）', () => {
  const { docObj, winObj, body, findAll } = createMockDom();
  const box = {
    uuid: 'u_box', name: 'TestPillar', isMesh: true, visible: true, children: [],
    position: { x: 10, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
    material: { type: 'MeshStandardMaterial', roughness: 0.8, metalness: 0.1, color: { set() {}, getHexString: () => '888888' } },
  };
  let savedMatrixX = 40;
  const instMesh = {
    uuid: 'u_inst', name: 'Houses_Instanced', isInstancedMesh: true, count: 1, visible: true, children: [],
    matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    geometry: { boundingBox: { min: { x: -1, y: 0, z: -1 }, max: { x: 1, y: 4, z: 1 } } },
    instanceMatrix: { needsUpdate: false },
    userData: { isBuilding: true, instanceLabels: ['H01_Alpha'] },
    getMatrixAt(_id, target) { target.elements.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, savedMatrixX, 0, -20, 1]); },
    setMatrixAt(_id, mat) { savedMatrixX = Number(mat.elements[12]); },
    computeBoundingBox() {}, computeBoundingSphere() {},
  };
  const proxy = createInstancedElementPickProxy(instMesh, 0);
  const scene = { children: [box, instMesh] };

  const ws = createUnityEditorWorkspace({ threeScene: scene, documentObj: docObj, windowObj: winObj, autoMount: true });
  ws.mount(body);

  // 1) 普通 Object3D 连续拖动 pos.x（mergeKey 合并为单条撤销）+ 材质 roughness 编辑
  ws.selectObject(box);
  ws.editObjectProperty(box, 'pos.x', 12);
  ws.editObjectProperty(box, 'pos.x', 15);
  assert.equal(box.position.x, 15);
  assert.equal(ws.getUndoRedoState().undoCount, 1, '短时同字段连续修改应自动合并为 1 条撤销');

  ws.editObjectProperty(box, 'mat.roughness', 0.25);
  assert.equal(ws.getUndoRedoState().undoCount, 2);

  // 2) InstancedElementPickProxy 单实例 Transform 编辑 + 撤销/重做验证 setMatrixAt 实时还原！
  ws.selectObject(proxy);
  ws.editObjectProperty(proxy, 'pos.x', 46.5);
  assert.equal(savedMatrixX, 46.5);
  assert.equal(ws.getUndoRedoState().undoCount, 3);

  // 3) 文本输入框聚焦时 Ctrl+Z 不抢占原生文本撤销；非输入焦点时 100% 触发场景撤销与重做！
  const fakeTextInput = { tagName: 'INPUT', type: 'text' };
  const fakeRangeSlider = { tagName: 'INPUT', type: 'range' };
  assert.equal(isTextEditingInputTarget(fakeTextInput), true);
  assert.equal(isTextEditingInputTarget(fakeRangeSlider), false);
  assert.equal(matchUndoRedoShortcut({ ctrlKey: true, key: 'z' }), 'undo');
  assert.equal(matchUndoRedoShortcut({ ctrlKey: true, key: 'y' }), 'redo');
  assert.equal(matchUndoRedoShortcut({ ctrlKey: true, shiftKey: true, key: 'Z' }), 'redo');

  winObj.dispatchKey('z', { ctrlKey: true, target: fakeTextInput });
  assert.equal(savedMatrixX, 46.5, '文本框内打字时严禁抢占浏览器原生文本撤销');

  winObj.dispatchKey('z', { ctrlKey: true, target: body });
  assert.equal(savedMatrixX, 40, 'Ctrl+Z 必须精准撤销 InstancedMesh 单实例 setMatrixAt');
  assert.equal(ws.getUndoRedoState().redoCount, 1);

  winObj.dispatchKey('y', { ctrlKey: true, target: body });
  assert.equal(savedMatrixX, 46.5, 'Ctrl+Y 必须精准重做 InstancedMesh 单实例 setMatrixAt');

  // 4) 顶栏撤销按钮点击 + Ctrl+Shift+Z 重做 + Outliner 眼睛显隐入栈撤销
  const undoBtn = findAll(body, (el) => el.attributes?.['data-ft-transport-btn'] === 'undo')[0];
  const redoBtn = findAll(body, (el) => el.attributes?.['data-ft-transport-btn'] === 'redo')[0];
  assert.ok(undoBtn && redoBtn);
  undoBtn.click(); // undo proxy pos.x -> 40
  undoBtn.click(); // undo box roughness -> 0.8
  undoBtn.click(); // undo box pos.x -> 10
  assert.equal(box.position.x, 10);
  assert.equal(box.material.roughness, 0.8);
  assert.equal(ws.getUndoRedoState().undoCount, 0);

  winObj.dispatchKey('Z', { ctrlKey: true, shiftKey: true, target: body }); // redo box pos.x -> 15
  assert.equal(box.position.x, 15);

  // Outliner 眼睛按钮切换显隐应自动入撤销栈
  const eyeBtn = findAll(body, (el) => el.attributes?.['data-ft-outliner-eye'] === 'TestPillar')[0];
  assert.ok(eyeBtn);
  eyeBtn.click();
  assert.equal(box.visible, false);
  ws.undo();
  assert.equal(box.visible, true);

  ws.dispose();
});

test('D100-04 (门禁): v0.6.6.0 版本对齐 + 全改动/新增文件 <=450L / 0空catch + 跨仓 ReleaseBundleAuditor 0 B 物理剥离', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['rendering/post-process/PostProcessShaderSources.js', 450],
    ['rendering/post-process/ThreePostProcessComposer.js', 450],
    ['editor/OutlinerCategoryClassifier.js', 240],
    ['editor/SceneGraphOutlinerPanel.js', 360],
    ['editor/WorkspaceUndoCommands.js', 240],
    ['editor/EditorTransportBar.js', 360],
    ['editor/ObjectInspectorPanel.js', 400],
    ['editor/createUnityEditorWorkspace.js', 450],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁存在空 catch {} (R8)`);
  }

  // 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证新增 editor 子单元 --release 0 B 物理剥离
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d100-release-'));
  try {
    const srcRoot = path.join(tmpDir, 'src_game');
    const outRoot = path.join(tmpDir, 'dist_release');
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(srcRoot, 'main.js'), 'export const ok = true;\n');
    for (const f of ['OutlinerCategoryClassifier.js', 'WorkspaceUndoCommands.js', 'SceneGraphOutlinerPanel.js', 'createUnityEditorWorkspace.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(srcRoot, 'FTEngine', 'editor', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: path.join(WORKSPACE_ROOT, 'FTCommonTools'),
      shellConfig: {
        projectId: 'v0660-strip-check', productName: 'FTEngine v0.6.6.0', appIdentifier: 'com.feitu.v0660',
        version: '0.6.6.0', semverVersion: '0.6.6', commercialMode: 'no-commercial',
        entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false, '新增 editor 模块在 --release 必须 0 B 物理剥离');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
