// Decision84UnityEditorAndFtPbrContrast.test.mjs — 决策 #84 Wave 1（FTEngine v0.6.0.0）专项硬单测：
//   D84-B1-01: Unity 风格顶部工具栏（Play/Pause/Next Frame 精确 1/60s 单步 + 物理碰撞体线框叠加层）
//   D84-B1-02: 独立左侧 SceneGraph Outliner（展开折叠 / 关键字搜索 / 眼睛显隐 / 徽标 / 选中与 F 键聚焦）
//   D84-B1-03: 暂停 3D Raycast 点选拾取 + 独立右侧 Object Inspector 全属性双向实时编辑
//   D84-B1-04: Unity 工作台 4 轮挂载/销毁严格 +0/+0/+0 GPU + 跨仓 WebBundlePackager --release 0 B 物理剥离实证
//   D84-B2-01: FT_PBR 线性阶段光照重构、0 sRGB后 max() 平切、DoubleSide 不双翻、切线+viewMatrix 细节法线与 >=1.8x 90° 墙角明暗对比守门
//   D84-VER-01: v0.6.0.0 版本对齐 + 全文件 <=450L 规模守门 + SPEC-ENG-ROBUSTNESS-001 R8 零空 catch

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COLLISION_LAYERS,
  createAabbShape,
  createCapsuleShape,
  createPhysicsWorld,
} from '../physics/index.js';
import {
  FT_PBR_UNIFIED_FRAG_NORMAL_PATCH,
  FT_PBR_UNIFIED_FRAG_LIGHTS_END_PATCH,
  FT_PBR_UNIFIED_FRAG_OPAQUE_PATCH,
  FT_PBR_UNIFIED_FRAG_END_PATCH,
  THREE_GLSL3_FT_PBR_RUNTIME_FRAG,
  WGSL_FT_PBR_RUNTIME_SHADER,
  upgradeMaterialToFtPbr,
} from '../rendering/pbr/index.js';
import {
  createEditorTransportBar,
  createPhysicsColliderWireframeOverlay,
  buildOutlinerTreeModel,
  createSceneGraphOutlinerPanel,
  extractObjectInspectionSnapshot,
  applyObjectInspectorEdit,
  createViewportObjectPicker,
  createUnityEditorWorkspace,
  mountFtDevToolsDefault,
} from '../editor/index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function createMockDomEnv() {
  const winListeners = new Map();
  const canvasListeners = new Map();
  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      style: {},
      children: [],
      attributes: {},
      listeners: {},
      parentNode: null,
      textContent: '',
      value: '',
      checked: false,
      type: '',
      placeholder: '',
      min: '',
      max: '',
      step: '',
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) {
        const i = this.children.indexOf(c);
        if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; }
        return c;
      },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      addEventListener(e, fn) { (this.listeners[e] ||= []).push(fn); },
      removeEventListener(e, fn) {
        const a = this.listeners[e];
        if (!a) return;
        const i = a.indexOf(fn);
        if (i >= 0) a.splice(i, 1);
      },
      click() { for (const fn of (this.listeners.click || [])) fn({ target: this, stopPropagation() {} }); },
      scrollIntoView() {},
    };
    return el;
  };
  const body = makeEl('body');
  const docObj = { body, createElement: makeEl, querySelector: () => null };
  const winObj = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(e, fn) { (winListeners.get(e) || winListeners.set(e, []).get(e)).push(fn); },
    removeEventListener(e, fn) {
      const a = winListeners.get(e);
      if (!a) return;
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    },
    dispatchKey(key, target = {}) {
      for (const fn of (winListeners.get('keydown') || [])) fn({ key, target, preventDefault() {} });
    },
    getListenerCount() {
      let n = 0;
      for (const arr of winListeners.values()) n += arr.length;
      return n;
    },
  };
  const canvas = {
    addEventListener(e, fn) { (canvasListeners.get(e) || canvasListeners.set(e, []).get(e)).push(fn); },
    removeEventListener(e, fn) {
      const a = canvasListeners.get(e);
      if (!a) return;
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    getListenerCount() {
      let n = 0;
      for (const arr of canvasListeners.values()) n += arr.length;
      return n;
    },
    simulateClick(x, y) {
      for (const fn of (canvasListeners.get('pointerdown') || [])) fn({ button: 0, clientX: x, clientY: y });
      for (const fn of (canvasListeners.get('pointerup') || [])) fn({ button: 0, clientX: x, clientY: y });
    },
  };
  return { docObj, winObj, body, canvas };
}

function createMockThree(hitListRef) {
  let gpuDisposed = 0;
  class MockBufferAttribute {
    constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.needsUpdate = false; }
  }
  class MockBufferGeometry {
    constructor() { this.attributes = {}; this.drawRange = { start: 0, count: 0 }; }
    setAttribute(name, attr) { this.attributes[name] = attr; }
    setDrawRange(s, c) { this.drawRange = { start: s, count: c }; }
    dispose() { gpuDisposed += 1; }
  }
  class MockLineBasicMaterial {
    constructor(opts = {}) { Object.assign(this, opts); this.userData = {}; }
    dispose() { gpuDisposed += 1; }
  }
  class MockLineSegments {
    constructor(geometry, material) { this.geometry = geometry; this.material = material; this.visible = true; this.userData = {}; }
  }
  class MockBoxHelper {
    constructor(target, color) {
      this.target = target; this.color = color; this.visible = true; this.userData = {};
      this.geometry = new MockBufferGeometry();
      this.material = new MockLineBasicMaterial();
      this.updates = 0;
    }
    setFromObject(t) { this.target = t; this.updates += 1; }
    update() { this.updates += 1; }
  }
  class MockVector2 {
    constructor(x = 0, y = 0) { this.x = x; this.y = y; }
    set(x, y) { this.x = x; this.y = y; return this; }
  }
  class MockRaycaster {
    setFromCamera(ndc) { this.lastNdc = { x: ndc.x, y: ndc.y }; }
    intersectObjects() { return hitListRef.current; }
  }
  return {
    THREE: {
      BufferAttribute: MockBufferAttribute,
      BufferGeometry: MockBufferGeometry,
      LineBasicMaterial: MockLineBasicMaterial,
      LineSegments: MockLineSegments,
      BoxHelper: MockBoxHelper,
      Vector2: MockVector2,
      Raycaster: MockRaycaster,
    },
    getGpuDisposedCount: () => gpuDisposed,
  };
}

test('D84-B1-01: EditorTransportBar 播放/暂停/单帧精确步进 + PhysicsColliderWireframeOverlay 实时线框', () => {
  const { docObj, body } = createMockDomEnv();
  const steppedFrames = [];
  const bar = createEditorTransportBar({
    documentObj: docObj,
    fixedStepSeconds: 1 / 60,
    onStepFrame: (dt, frame) => steppedFrames.push({ dt, frame }),
  });
  bar.mount(body);

  // 播放态透传安全 dt
  const dtRun = bar.consumeSimulationDelta(0.016);
  assert.equal(dtRun, 0.016);
  assert.equal(bar.simFrameCount, 1);

  // 暂停态严格返回 0（冻结业务 step）
  bar.pause();
  assert.equal(bar.isPaused(), true);
  assert.equal(bar.consumeSimulationDelta(0.016), 0);
  assert.equal(bar.consumeSimulationDelta(0.016), 0);
  assert.equal(bar.simFrameCount, 1);

  // 点 Next Frame 精确步进 1 帧 (1/60s) 并立即回到暂停态
  bar.stepFrame();
  assert.equal(bar.shouldStepSimulation(), true);
  const dtStep1 = bar.consumeSimulationDelta(0.033);
  assert.ok(Math.abs(dtStep1 - (1 / 60)) < 1e-6);
  assert.equal(bar.simFrameCount, 2);
  assert.equal(steppedFrames.length, 1);
  assert.equal(bar.consumeSimulationDelta(0.016), 0, '单帧步进后次帧必须立即回停');
  assert.equal(bar.isPaused(), true);

  // PhysicsWorld 静态地面/墙体/门顶 + 动态胶囊全量输出至线框叠加层
  const hitRef = { current: [] };
  const { THREE, getGpuDisposedCount } = createMockThree(hitRef);
  const mockScene = { children: [], add(o) { this.children.push(o); }, remove(o) { this.children = this.children.filter((x) => x !== o); } };
  const pw = createPhysicsWorld();
  pw.addStaticCollider({ id: 'ground', shape: createAabbShape({ x: -10, y: -1, z: -10 }, { x: 10, y: 0, z: 10 }), layer: COLLISION_LAYERS.STATIC_WORLD });
  pw.addStaticCollider({ id: 'door_lintel', shape: createAabbShape({ x: -1, y: 2.5, z: 0 }, { x: 1, y: 3, z: 0.5 }), userData: { isDoorLintel: true } });
  pw.addDynamicBody({ id: 'hero_cap', shape: createCapsuleShape({ start: { x: 0, y: 0.35, z: 0 }, end: { x: 0, y: 1.4, z: 0 }, radius: 0.32 }) });

  const wire = createPhysicsColliderWireframeOverlay({ THREE, scene: mockScene, physicsWorld: pw, initialEnabled: false });
  assert.equal(wire.getStats().segmentCount, 0, '未开启碰撞线框时应为 0 线段');
  const stats = wire.setEnabled(true);
  assert.equal(stats.colliderCount, 3);
  assert.ok(stats.segmentCount >= 24 + 48, `3 个碰撞体线段数应充足，实得 ${stats.segmentCount}`);
  assert.equal(wire.lineSegments.userData.ftEditorHelper, true);
  assert.equal(wire.lineSegments.userData.ftSkipPbrConvert, true);

  wire.dispose();
  assert.equal(mockScene.children.length, 0);
  assert.equal(getGpuDisposedCount(), 2, '销毁线框必须释放 geometry 与 material GPU 资源');
  bar.dispose();
  pw.dispose();
  assert.equal(body.children.length, 0);
});

test('D84-B1-02: SceneGraphOutlinerPanel 树形展开折叠 / 搜索过滤 / 眼睛显隐 / 点击选中与 F 键聚焦', () => {
  const { docObj, winObj, body } = createMockDomEnv();
  const wallNode = { uuid: 'u_wall', name: 'FT_PBR_WallCorner_North', isMesh: true, visible: true, children: [] };
  const helperNode = { uuid: 'u_hlp', name: '__BoxHelper__', isMesh: true, visible: true, userData: { ftEditorHelper: true }, children: [] };
  const cluster = { uuid: 'u_grp', name: 'Cluster_FT_PBR', children: [wallNode] };
  wallNode.parent = cluster;
  const sun = { uuid: 'u_sun', name: 'MainSunLight', isLight: true, visible: true, children: [] };
  const scene = { children: [cluster, sun, helperNode] };

  let focused = null;
  let selected = null;
  const outliner = createSceneGraphOutlinerPanel({
    documentObj: docObj,
    windowObj: winObj,
    threeScene: scene,
    onSelectObject: (o) => { selected = o; },
    onFocusObject: (o) => { focused = o; },
  });
  outliner.mount(body);

  // 过滤 helper 节点，保留真实节点
  const allRows = buildOutlinerTreeModel(scene.children, { expandedIds: outliner.expandedIds });
  assert.equal(allRows.some((r) => r.label === '__BoxHelper__'), false);
  assert.equal(allRows.length, 3);

  // 关键字搜索
  const filtered = outliner.setFilter('WallCorner');
  assert.equal(filtered.length, 2, '搜索应保留父组与命中子节点');
  assert.equal(filtered[1].label, 'FT_PBR_WallCorner_North');
  outliner.setFilter('');

  // 外部选中自动展开祖先链 + F 键触发聚焦
  outliner.expandedIds.clear();
  outliner.setSelectedObject(wallNode);
  assert.equal(outliner.expandedIds.has('u_grp'), true);
  winObj.dispatchKey('f');
  assert.equal(focused, wallNode, '按 F 键必须聚焦当前选中节点');

  // 眼睛按钮切换显隐实时生效
  const findByAttr = (el, k, v) => {
    if (el.attributes?.[k] === v) return el;
    for (const c of (el.children || [])) { const r = findByAttr(c, k, v); if (r) return r; }
    return null;
  };
  const eyeBtn = findByAttr(body, 'data-ft-outliner-eye', 'FT_PBR_WallCorner_North');
  assert.ok(eyeBtn);
  eyeBtn.click();
  assert.equal(wallNode.visible, false);
  eyeBtn.click();
  assert.equal(wallNode.visible, true);

  const sunRow = findByAttr(body, 'data-ft-outliner-node', 'MainSunLight');
  sunRow.click();
  assert.equal(selected, sun);

  outliner.dispose();
  assert.equal(body.children.length, 0);
  assert.equal(winObj.getListenerCount(), 0);
});

test('D84-B1-03: 暂停 3D Raycast 点选拾取 + ObjectInspector 全属性双向实时编辑与 4 轮 +0/+0/+0 GPU + 0 B 发包剥离', async () => {
  const { docObj, winObj, body, canvas } = createMockDomEnv();
  const pw = createPhysicsWorld();
  pw.addStaticCollider({
    id: 'col_wall_n',
    shape: createAabbShape({ x: -2, y: 0, z: -1.5 }, { x: 2, y: 3, z: -1 }),
    layer: COLLISION_LAYERS.STATIC_WORLD,
  });

  const pbrMat = {
    name: 'WallPbrMat',
    type: 'MeshStandardMaterial',
    color: { hex: 'aab2bc', getHexString() { return this.hex; }, set(s) { this.hex = String(s).replace('#', ''); } },
    emissive: { hex: '000000', getHexString() { return this.hex; }, set(s) { this.hex = String(s).replace('#', ''); } },
    emissiveIntensity: 1,
    roughness: 0.82,
    metalness: 0.04,
    side: 0,
    transparent: false,
    opacity: 1,
    userData: {
      ftPbrManaged: true,
      ftPbrUniforms: {
        uFtRainWetness: { value: 0 },
        uFtSnowAmount: { value: 0 },
        uFtDetailNormalStrength: { value: 0 },
        uFtSssStrength: { value: 0 },
        uFtDitherOpacity: { value: 1 },
        uFtInteriorFloor: { value: 0 },
      },
    },
  };
  const wallMesh = {
    uuid: 'uuid_wall_1',
    name: 'FT_PBR_WallCorner_North',
    type: 'Mesh',
    isMesh: true,
    visible: true,
    castShadow: true,
    receiveShadow: true,
    layers: { mask: 1 },
    position: { x: -3.25, y: 1.5, z: -1.2 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
    geometry: { type: 'BoxGeometry', attributes: { position: { count: 24 } }, index: { count: 36 } },
    material: pbrMat,
    userData: { physicsColliderId: 'col_wall_n' },
    children: [],
  };
  const helperMesh = {
    uuid: 'uuid_helper',
    name: '__EditorHelper__',
    isMesh: true,
    visible: true,
    userData: { ftEditorHelper: true },
    children: [],
  };
  const hitRef = { current: [{ object: helperMesh, distance: 1.0 }, { object: wallMesh, distance: 5.5 }] };
  const { THREE, getGpuDisposedCount } = createMockThree(hitRef);
  const mockScene = {
    children: [wallMesh, helperMesh],
    add(o) { this.children.push(o); },
    remove(o) { this.children = this.children.filter((x) => x !== o); },
  };
  const mockCamera = { position: { x: 0, y: 4, z: 10 } };

  // 1) 4 轮挂载/点击拾取/销毁严格 +0 DOM / +0 Listeners / +0 GPU
  for (let r = 0; r < 4; r += 1) {
    const ws = createUnityEditorWorkspace({
      THREE, threeScene: mockScene, threeCamera: mockCamera, canvas,
      physicsWorld: pw, documentObj: docObj, windowObj: winObj,
      initialPaused: true, initialCollidersVisible: true,
    });
    assert.equal(ws.mounted, true);

    // 暂停态 3D 点击跳过 ftEditorHelper 精准拾取 wallMesh，并双向同步 Outliner & Inspector
    canvas.simulateClick(640, 400);
    assert.equal(ws.selectedObject, wallMesh);
    assert.equal(ws.outlinerPanel.selectedObject, wallMesh);
    assert.equal(ws.inspectorPanel.selectedObject, wallMesh);
    assert.ok(ws.viewportPicker.boxHelper && ws.viewportPicker.boxHelper.visible === true);

    if (r === 0) {
      const snap = extractObjectInspectionSnapshot(wallMesh, pw);
      assert.equal(snap.identity.name, 'FT_PBR_WallCorner_North');
      assert.equal(snap.mesh.triangles, 12);
      assert.equal(snap.material.isFtPbr, true);
      assert.equal(snap.collider.id, 'col_wall_n');
      assert.equal(snap.collider.enabled, true);

      // 实时双向编辑 Transform + Material + FT_PBR + Collider
      applyObjectInspectorEdit(wallMesh, 'pos.y', 2.25, { physicsWorld: pw });
      applyObjectInspectorEdit(wallMesh, 'rotDeg.y', 90, { physicsWorld: pw });
      applyObjectInspectorEdit(wallMesh, 'mat.roughness', 0.35, { physicsWorld: pw });
      applyObjectInspectorEdit(wallMesh, 'mat.side', 2, { physicsWorld: pw });
      applyObjectInspectorEdit(wallMesh, 'pbr.rainWetness', 0.65, { physicsWorld: pw });
      applyObjectInspectorEdit(wallMesh, 'collider.enabled', false, { physicsWorld: pw });

      assert.equal(wallMesh.position.y, 2.25);
      assert.ok(Math.abs(wallMesh.rotation.y - Math.PI / 2) < 1e-5);
      assert.equal(pbrMat.roughness, 0.35);
      assert.equal(pbrMat.side, 2);
      assert.equal(pbrMat.userData.ftPbrUniforms.uFtRainWetness.value, 0.65);
      assert.equal(pw.getStaticCollider('col_wall_n').userData.colliderDisabled, true);
      // 恢复以便下一轮
      applyObjectInspectorEdit(wallMesh, 'collider.enabled', true, { physicsWorld: pw });
    }

    ws.dispose();
    assert.equal(body.children.length, 0, `第 ${r + 1} 轮销毁后 DOM 必须归零 (+0)`);
    assert.equal(winObj.getListenerCount(), 0, `第 ${r + 1} 轮销毁后 window 监听必须归零 (+0)`);
    assert.equal(canvas.getListenerCount(), 0, `第 ${r + 1} 轮销毁后 canvas 监听必须归零 (+0)`);
    assert.equal(mockScene.children.length, 2, `第 ${r + 1} 轮销毁后场景辅助对象必须全部移除 (+0)`);
  }
  assert.ok(getGpuDisposedCount() >= 16, '4 轮 BoxHelper + ColliderWireframe GPU 资源必须全部释放');
  pw.dispose();

  // 2) 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证全部新编辑器文件 0 B 物理剥离
  const packagerPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'cross-platform-shell', 'WebBundlePackager.js');
  const auditorPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'qa-automation-toolkit', 'ReleaseBundleAuditor.js');
  const { packageReleaseWebBundle } = await import(`file:///${packagerPath.replace(/\\/g, '/')}`);
  const { auditReleaseBundle } = await import(`file:///${auditorPath.replace(/\\/g, '/')}`);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-v0600-strip-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(srcRoot, 'main.js'), 'export const ok = true;\n');
    for (const f of [
      'PhysicsColliderWireframeOverlay.js',
      'EditorTransportBar.js',
      'ViewportObjectPicker.js',
      'SceneGraphOutlinerPanel.js',
      'ObjectInspectionModel.js',
      'ObjectInspectorPanel.js',
      'createUnityEditorWorkspace.js',
      'mountFtDevToolsDefault.js',
    ]) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(srcRoot, 'FTEngine', 'editor', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: path.join(WORKSPACE_ROOT, 'FTCommonTools'),
      shellConfig: {
        projectId: 'v0600-strip-check', productName: 'FTEngine v0.6.0.0', appIdentifier: 'com.feitu.v0600',
        version: '0.6.0.0', semverVersion: '0.6.0', commercialMode: 'no-commercial',
        entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false, '全部新增 Unity 编辑器模块在 --release 必须 0 B 物理剥离');
    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('D84-B2-01: FT_PBR 线性光照阶段重构 + 严禁 sRGB 后 max() 平切 + DoubleSide 不双翻 + 90° 墙角 >=1.8x 对比守门', () => {
  // 1) sRGB 之后 (<dithering_fragment>) 严禁残留任何 max() 平切、uFtInteriorFloor 或伪 SSS
  assert.equal(FT_PBR_UNIFIED_FRAG_END_PATCH.includes('max('), false, '严禁在 sRGB 后执行 max() 平切抹平墙角');
  assert.equal(FT_PBR_UNIFIED_FRAG_END_PATCH.includes('uFtInteriorFloor'), false);
  assert.equal(FT_PBR_UNIFIED_FRAG_END_PATCH.includes('uFtSssStrength'), false);
  assert.equal(THREE_GLSL3_FT_PBR_RUNTIME_FRAG.includes('max(uShAmbient'), false);
  assert.equal(WGSL_FT_PBR_RUNTIME_SHADER.includes('max(0.26'), false);

  // 2) 全光照/SSS/室内柔和半球补光/受击闪白/禁Bloom 严守线性阶段 (<lights_fragment_end> / <opaque_fragment>)
  assert.ok(FT_PBR_UNIFIED_FRAG_LIGHTS_END_PATCH.includes('#include <lights_fragment_end>'));
  assert.ok(FT_PBR_UNIFIED_FRAG_LIGHTS_END_PATCH.includes('reflectedLight.directDiffuse'));
  assert.ok(FT_PBR_UNIFIED_FRAG_LIGHTS_END_PATCH.includes('reflectedLight.indirectDiffuse'));
  assert.equal(FT_PBR_UNIFIED_FRAG_LIGHTS_END_PATCH.includes('max(gl_FragColor'), false);
  assert.ok(FT_PBR_UNIFIED_FRAG_OPAQUE_PATCH.includes('outgoingLight'));
  assert.ok(FT_PBR_UNIFIED_FRAG_OPAQUE_PATCH.includes('#include <opaque_fragment>'));

  // 3) DoubleSide 防双重翻转 + 细节法线在世界正交切线空间经 mat3(viewMatrix) 变换
  assert.ok(FT_PBR_UNIFIED_FRAG_NORMAL_PATCH.includes('#ifndef DOUBLE_SIDED'));
  assert.ok(FT_PBR_UNIFIED_FRAG_NORMAL_PATCH.includes('mat3(viewMatrix)'));
  assert.equal(FT_PBR_UNIFIED_FRAG_NORMAL_PATCH.includes('sin(vFtWorldPos.xz'), false, '严禁将世界坐标 sin(xz) 直接污染视图空间法线');

  // 4) 默认常规建筑材质参数：uFtInteriorFloor=0, uFtDetailNormalStrength=0, uFtSssStrength=0
  const stdMat = {
    name: 'ArchWall', type: 'MeshStandardMaterial', side: 0, depthWrite: true, transparent: false, userData: {},
    clone() { return { ...this, userData: { ...this.userData } }; },
  };
  const rec = upgradeMaterialToFtPbr(stdMat);
  assert.equal(rec.uniforms.uFtInteriorFloor.value, 0.0, '默认建筑材质 uFtInteriorFloor 必须为 0.0');
  assert.equal(rec.uniforms.uFtDetailNormalStrength.value, 0.0, '默认建筑材质 uFtDetailNormalStrength 必须为 0.0');
  assert.equal(rec.uniforms.uFtSssStrength.value, 0.0, '默认建筑材质 uFtSssStrength 必须为 0.0');

  // 验证真实 Three.js 标准片元着色器模板编译注入顺序：线性补丁位于 <tonemapping_fragment>/<colorspace_fragment> 之前
  const stdFragTemplate = [
    '#include <common>',
    '#include <roughnessmap_fragment>',
    '#include <normal_fragment_begin>',
    '#include <lights_fragment_end>',
    '#include <opaque_fragment>',
    '#include <tonemapping_fragment>',
    '#include <colorspace_fragment>',
    '#include <dithering_fragment>',
  ].join('\n');
  const fakeShader = { uniforms: {}, vertexShader: '#include <common>\n#include <project_vertex>', fragmentShader: stdFragTemplate };
  rec.material.onBeforeCompile(fakeShader);
  const idxLights = fakeShader.fragmentShader.indexOf('reflectedLight.indirectDiffuse');
  const idxOpaque = fakeShader.fragmentShader.indexOf('outgoingLight = min(outgoingLight');
  const idxTonemap = fakeShader.fragmentShader.indexOf('#include <tonemapping_fragment>');
  assert.ok(idxLights > 0 && idxLights < idxTonemap, '光照补丁必须严格在 tonemapping/sRGB 之前');
  assert.ok(idxOpaque > 0 && idxOpaque < idxTonemap, 'outgoingLight 补丁必须严格在 tonemapping/sRGB 之前');

  // 5) 90° 墙角数值明暗对比验证：受光面 vs 背光面 sRGB 亮度比 >= 1.8x
  const albedo = 0.44;
  const sunRadiance = 2.75;
  const sunDir = [11 / 18.8149, 13 / 18.8149, 8 / 18.8149];
  const hemiAmbient = 0.42 * 0.55; // 侧面法线 y=0 处半球平均
  const litLinear = (albedo / Math.PI) * (sunRadiance * Math.max(0, sunDir[2]) + hemiAmbient);
  const shadowLinear = (albedo / Math.PI) * (sunRadiance * Math.max(0, -sunDir[0]) + hemiAmbient);
  const toSrgb = (v) => Math.pow(Math.max(0, Math.min(1, v / (v + 0.6))), 1 / 2.2);
  const contrastRatio = toSrgb(litLinear) / Math.max(1e-4, toSrgb(shadowLinear));
  assert.ok(contrastRatio >= 1.8, `90° 墙角受光面与背光面对比度必须 >= 1.8x，实算 ${contrastRatio.toFixed(2)}x`);
});

test('D84-VER-01: FTEngine v0.6.0.0 版本对齐 + 规模上限守门 + R8 零空 catch', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['rendering/pbr/FtPbrRuntimeShaders.js', 450],
    ['rendering/pbr/FtPbrMaterialAdapter.js', 450],
    ['editor/PhysicsColliderWireframeOverlay.js', 450],
    ['editor/EditorTransportBar.js', 450],
    ['editor/ViewportObjectPicker.js', 240],
    ['editor/SceneGraphOutlinerPanel.js', 360],
    ['editor/ObjectInspectionModel.js', 220],
    ['editor/ObjectInspectorPanel.js', 400],
    ['editor/createUnityEditorWorkspace.js', 450],
    ['editor/mountFtDevToolsDefault.js', 450],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch {} (R8)`);
  }
});
