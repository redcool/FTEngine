import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  prepareInstancedMeshesForRaycast,
  createInstancedElementPickProxy,
  isNonSelectableEnvironmentNode,
  resolveInstancedOrSemanticPickTarget,
  createViewportObjectPicker,
  applyObjectInspectorEdit,
  DUAL_EDITOR_MSG_TYPES,
  createDualWindowEditorBridge,
  createUnityEditorWorkspace,
  createRenderDebugInspectorPanel,
} from '../editor/index.js';
import { createFtConsoleCommandRouter } from '../profiler/FtConsoleCommandRouter.js';
import { createThreeSkyAndProbeAdapter } from '../rendering/sky/index.js';
import {
  THREE_GLSL3_POST_COMPOSITE_FRAG,
  allocatePostProcessGpuResources,
  disposePostProcessGpuResources,
} from '../rendering/post-process/PostProcessShaderSources.js';
import { createThreePostProcessComposer } from '../rendering/post-process/ThreePostProcessComposer.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

function makeMockInstancedMesh(count = 20) {
  const mats = Array.from({ length: count }, (_, i) => {
    const arr = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i === 14 ? 54 : i * 3, 2.5, i === 14 ? -42 : -i * 2, 1]);
    return arr;
  });
  let bboxCalls = 0;
  let bsphereCalls = 0;
  return {
    uuid: 'inst_village_01',
    name: 'VillageInstancedBuildings',
    isInstancedMesh: true,
    visible: true,
    count,
    boundingBox: null,
    boundingSphere: null,
    instanceMatrix: { needsUpdate: false },
    geometry: {
      boundingBox: { min: { x: -2.1, y: -2.6, z: -2.1 }, max: { x: 2.1, y: 2.6, z: 2.1 } },
      boundingSphere: { radius: 4.0 },
    },
    material: { type: 'MeshStandardMaterial', visible: true, transparent: false, opacity: 1 },
    matrixWorld: { elements: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) },
    userData: { isBuilding: true, instanceLabels: Array.from({ length: count }, (_, i) => `Tower_${i}`) },
    getMatrixAt(idx, outMat) { outMat.elements.set(mats[idx]); },
    setMatrixAt(idx, inMat) { mats[idx].set(inMat.elements); },
    computeBoundingBox() { bboxCalls += 1; this.boundingBox = { min: { x: -80, y: 0, z: -80 }, max: { x: 80, y: 10, z: 80 } }; },
    computeBoundingSphere() { bsphereCalls += 1; this.boundingSphere = { center: { x: 0, y: 5, z: 0 }, radius: 110 }; },
    getCounters: () => ({ bboxCalls, bsphereCalls, mat14X: mats[14][12] }),
  };
}

test('D91-01 (模块A): 远离原点 InstancedMesh 自动补全包围球 + 单实例级 instanceId 独立代理/高亮与 Inspector setMatrixAt 实时写回', () => {
  const inst = makeMockInstancedMesh(20);
  const scene = { children: [inst] };

  assert.equal(isNonSelectableEnvironmentNode(inst), false, '合法 InstancedMesh 建筑绝不可被误过滤');
  const updated = prepareInstancedMeshesForRaycast(scene, isNonSelectableEnvironmentNode);
  assert.equal(updated, 1);
  assert.ok(inst.boundingSphere && inst.boundingBox, '射线前必须自动补全 InstancedMesh boundingBox/boundingSphere');

  // 单实例拾取代理与 Inspector 实时 setMatrixAt 写回
  const proxy = resolveInstancedOrSemanticPickTarget({ object: inst, instanceId: 14 });
  assert.equal(proxy.name, 'Tower_14');
  assert.equal(proxy.isInstancedElementProxy, true);
  assert.equal(proxy.position.x, 54);
  const bb = proxy.userData.ftInstanceWorldAabb;
  assert.ok(Math.abs((bb.max.x - bb.min.x) - 4.2) < 1e-4, '单实例 AABB 必须仅框选单栋建筑（4.2m），绝不框整村大盒');

  // Inspector 拖动 pos.x 后实时同步回 InstancedMesh 矩阵与包围球
  applyObjectInspectorEdit(proxy, 'pos.x', 58.5);
  assert.equal(inst.getCounters().mat14X, 58.5, 'Inspector 修改必须实时 setMatrixAt 写回原 InstancedMesh');
  assert.equal(inst.instanceMatrix.needsUpdate, true);
  assert.ok(inst.getCounters().bsphereCalls >= 2, '写回后必须刷新 boundingSphere 防二次漏选');
  assert.ok(Math.abs(((proxy.userData.ftInstanceWorldAabb.min.x + proxy.userData.ftInstanceWorldAabb.max.x) * 0.5) - 58.5) < 1e-4);

  // 若业务提供自定义 resolveInstancePickTarget，优先使用
  const customTarget = { uuid: 'custom_14', name: 'CustomTower14', position: { x: 54, y: 2.5, z: -42 } };
  inst.userData.resolveInstancePickTarget = (id) => (id === 14 ? customTarget : null);
  assert.equal(resolveInstancedOrSemanticPickTarget({ object: inst, instanceId: 14 }), customTarget);
});

test('D91-02 (模块A): DualWindowEditorBridge 选中快照 + FOCUS_OBJECT 双向联动 + 2 条 P2（hemiIntensity 初值同步 & r.IblIntensity auto）', () => {
  assert.equal(DUAL_EDITOR_MSG_TYPES.FOCUS_OBJECT, 'focus_object');

  const delivered = [];
  class FakeBroadcastChannel {
    static peers = new Set();
    constructor(name) { this.name = name; FakeBroadcastChannel.peers.add(this); }
    postMessage(data) {
      for (const p of FakeBroadcastChannel.peers) if (p !== this && p.name === this.name && p.onmessage) p.onmessage({ data });
    }
    close() { FakeBroadcastChannel.peers.delete(this); }
  }

  const gameBridge = createDualWindowEditorBridge({ role: 'game', channelName: 'd91-test', BroadcastChannelCtor: FakeBroadcastChannel });
  const editorBridge = createDualWindowEditorBridge({
    role: 'editor', channelName: 'd91-test', BroadcastChannelCtor: FakeBroadcastChannel,
    onMessage: (m) => delivered.push(m),
  });

  let focusedTarget = null;
  const mockBuilding = { uuid: 'bld_tower_1', name: 'RelayTower1', position: { x: 20, y: 3, z: -15 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
  const ws = createUnityEditorWorkspace({
    threeScene: { children: [mockBuilding] },
    dualWindowBridge: gameBridge,
    autoMount: false,
    onFocusObject: (obj) => { focusedTarget = obj; },
  });

  ws.selectObject(mockBuilding);
  const selMsg = delivered.find((m) => m.type === DUAL_EDITOR_MSG_TYPES.SELECT_OBJECT);
  assert.ok(selMsg && selMsg.payload.inspection?.transform?.position?.[0] === 20, '选中时必须广播含 Transform 的完整快照至副屏');

  editorBridge.sendFocusObject('bld_tower_1', 'RelayTower1');
  assert.equal(focusedTarget, mockBuilding, '副屏下发 FOCUS_OBJECT 必须让主工作台聚焦对应建筑');

  ws.dispose();
  gameBridge.dispose();
  editorBridge.dispose();

  // P2-1: RenderDebugInspectorPanel 初值同步真实 hemiLight.intensity (0.0)
  const hemiLight = { intensity: 0.0 };
  const panel = createRenderDebugInspectorPanel({ hemiLight });
  assert.equal(panel.getState().hemiIntensity, 0.0, 'P2-1: 面板初值必须同步真实 hemiLight.intensity=0.0');
  panel.dispose();

  // P2-2: FtConsoleCommandRouter 支持 r.IblIntensity auto 恢复昼夜自动驱动
  const mockScene = { environment: null, environmentIntensity: 1.0 };
  const sky = createThreeSkyAndProbeAdapter({ scene: mockScene, initialHour: 11.0 });
  const router = createFtConsoleCommandRouter({ skyAndProbes: sky });
  router.exec('r.IblIntensity 0.30');
  assert.equal(mockScene.environmentIntensity, 0.30);
  const autoRes = router.exec('r.IblIntensity auto');
  assert.equal(autoRes.ok, true);
  assert.equal(autoRes.value, 'auto');
  assert.equal(mockScene.environmentIntensity, 1.20, 'P2-2: r.IblIntensity auto 必须恢复昼夜自动驱动(1.20)');
  sky.dispose();
});

test('D91-03 (模块B): MSAA 4x 同步 resolveDepthBuffer + 对称配对接触 GTAO 前景大深度跳变截断（零 NPC 残影/暗晕）+ 紧致 FXAA', () => {
  assert.ok(THREE_GLSL3_POST_COMPOSITE_FRAG.includes('silhouetteFade'), 'GTAO 必须包含轮廓断崖软衰减防前景 NPC 暗晕残影');
  assert.ok(THREE_GLSL3_POST_COMPOSITE_FRAG.includes('concavity = 0.5 * (diffP + diffM)'), 'GTAO 必须采用对称配对斜率抵消消除旋镜噪点拖影');
  assert.ok(/vec2\(-(?:1\.25|2\.0)\),\s*vec2\((?:1\.25|2\.0)\)/.test(THREE_GLSL3_POST_COMPOSITE_FRAG), 'FXAA 跨度应紧致限幅 <= ±2px 防轮廓糊影');

  const createdRts = [];
  const mockThree = {
    HalfFloatType: 1016, UnsignedByteType: 1009, UnsignedIntType: 1012, DepthFormat: 1026,
    LinearFilter: 1006, NearestFilter: 1003, RGBAFormat: 1023, ClampToEdgeWrapping: 1001,
    NoBlending: 0, GLSL3: '300 es',
    Vector2: class { constructor(x, y) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; } },
    Vector3: class { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    DepthTexture: class { constructor(w, h, t) { this.width = w; this.height = h; this.type = t; } dispose() {} },
    DataTexture: class { constructor(d, w, h) { this.image = { data: d, width: w, height: h }; } dispose() {} },
    WebGLRenderTarget: class {
      constructor(w, h, opts) { Object.assign(this, { width: w, height: h, texture: {}, ...opts }); createdRts.push(this); }
      dispose() {}
    },
    ShaderMaterial: class { constructor(o) { Object.assign(this, o); } dispose() {} },
    Scene: class { add() {} },
    OrthographicCamera: class {},
    PlaneGeometry: class { dispose() {} },
    Mesh: class {},
  };
  const mockRenderer = { capabilities: { isWebGL2: true, maxSamples: 4 }, render() {}, setRenderTarget() {} };
  const gpu = allocatePostProcessGpuResources({
    THREE: mockThree, renderer: mockRenderer, allocMaxW: 640, allocMaxH: 360,
    toneMapping: null, blendDecision: { blending: 0 }, interiorBlend: 0, interiorPreviewRect: false,
    lutIntensity: 0.9, msaaSamples: 4, aaEnabled: true,
  });
  assert.equal(gpu.msaaSamples, 4);
  assert.equal(gpu.sceneRt.resolveDepthBuffer, true, 'MSAA sceneRt 必须显式启用 resolveDepthBuffer=true 保证同帧深度同步解析');
  assert.equal(gpu.sceneRt.resolveStencilBuffer, false);
  disposePostProcessGpuResources(gpu);

  const composer = createThreePostProcessComposer();
  assert.equal(composer.getDiagnostics().gtaoSymmetricContactMode, true);
  composer.dispose();
});

test('D91-04 (模块C): v0.6.5.0 版本对齐 + 全部新增/改动文件 <=450L 与 R8 0 空 catch 守门', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['editor/InstancedPickProxyHelper.js', 210],
    ['editor/ViewportPickFilterAndColliderRay.js', 200],
    ['editor/ViewportObjectPicker.js', 240],
    ['editor/ObjectInspectionModel.js', 200],
    ['editor/DualWindowEditorBridge.js', 260],
    ['editor/createUnityEditorWorkspace.js', 450],
    ['editor/EditorSceneCamera.js', 300],
    ['editor/RenderDebugInspectorPanel.js', 400],
    ['editor/mountFtDevToolsDefault.js', 450],
    ['profiler/FtConsoleCommandRouter.js', 330],
    ['rendering/post-process/PostProcessShaderSources.js', 450],
    ['rendering/post-process/ThreePostProcessComposer.js', 450],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁存在空 catch {} (R8)`);
  }
});
