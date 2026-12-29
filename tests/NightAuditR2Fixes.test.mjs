// NightAuditR2Fixes.test.mjs — 决策 #64 夜班 R2 修复（FTEngine v0.3.4.0 · T-20261213-023）全量回归单测。
// 覆盖：R2-DEF-01 [P0] r170 离屏 RT 视口与 HiDPI DPR 修复、R2-DEF-02..07/09、ShellFur/SSPR 最后 2 项真 GPU 挂载、
//       FtPbrPhaseI1Extensions & ProceduralSkyAndClouds 拆解移出白名单、v0.3.4.0 版本对齐与只读 0 KB 剥离核验。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createThreePostProcessComposer,
  THREE_GLSL3_POST_COMPOSITE_FRAG,
} from '../rendering/post-process/ThreePostProcessComposer.js';
import {
  createToneMappingController,
  COLOR_GRADING_LUT_PRESETS,
} from '../rendering/post-process/ToneMapping.js';
import { createGtaoLitePass } from '../rendering/post-process/GtaoLitePass.js';
import { createSimpleBloomPass } from '../rendering/post-process/SimpleBloomPass.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { resolveWaterPlaneConfig } from '../rendering/terrain/TerrainWaterSplatConfig.js';
import { createThreeTerrainAndWaterAdapter } from '../rendering/terrain/ThreeTerrainAndWaterAdapter.js';
import { createSaveSystem } from '../world/SaveSystem.js';
import { createAnimationStateMachine, createAnimationStateMachineOutSlot } from '../animation/AnimationStateMachine.js';
import { createWorkbenchQaProbe } from '../editor/workbench/FtEditorWorkbenchQaProbe.js';
import { mountShellFurToThree } from '../rendering/foliage/index.js';
import { mountSsprReflectionToThree, SSPR_MODES } from '../rendering/reflections/index.js';
import { QUALITY_TIERS } from '../quality/QualityContracts.js';
import * as PbrI1 from '../rendering/pbr/FtPbrPhaseI1Extensions.js';
import * as SkyClouds from '../rendering/sky/ProceduralSkyAndClouds.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

function countLines(relPath) {
  return fs.readFileSync(path.join(ENGINE_ROOT, relPath), 'utf8').split(/\r?\n/).length;
}

function createR170MockThreeAndRenderer({ dpr = 2, enableShadowMap = true, sceneCalls = 37, sceneTris = 18420 } = {}) {
  const viewportLog = [];
  const listeners = new Map();
  let activeRt = null;
  let currentViewport = [0, 0, 0, 0];
  let currentScissor = [0, 0, 0, 0];
  let currentScissorTest = false;
  let pixelRatio = dpr;

  class MockVec2 {
    constructor(x = 0, y = 0) { this.x = x; this.y = y; }
    set(x, y) { this.x = x; this.y = y; return this; }
  }
  class MockVec3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    normalize() {
      const l = Math.hypot(this.x, this.y, this.z) || 1;
      this.x /= l; this.y /= l; this.z /= l;
      return this;
    }
  }
  class MockVec4 {
    constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; }
    set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
  }
  class MockMatrix4 {}
  class MockQuat { setFromUnitVectors() { return this; } }
  class MockTex {
    constructor(data, w, h) { this.image = { data, width: w, height: h }; this.needsUpdate = false; }
    dispose() {}
  }
  class MockRenderTarget {
    constructor(w, h) {
      this.width = w;
      this.height = h;
      this.viewport = new MockVec4(0, 0, w, h);
      this.scissor = new MockVec4(0, 0, w, h);
      this.scissorTest = false;
      this.texture = new MockTex(null, w, h);
      this.depthTexture = null;
    }
    dispose() { this.depthTexture?.dispose?.(); }
  }
  class MockGeo {
    constructor(w = 1, h = 1, sw = 2, sh = 2) {
      const count = (sw + 1) * (sh + 1);
      this.attributes = {
        position: {
          count,
          array: new Float32Array(count * 3),
          needsUpdate: false,
          getX(i) { return this.array[i * 3]; },
          getZ(i) { return this.array[i * 3 + 2]; },
          setY(i, y) { this.array[i * 3 + 1] = y; },
        },
      };
    }
    rotateX() {}
    setAttribute(k, attr) { this.attributes[k] = attr; }
    computeVertexNormals() {}
    dispose() {}
  }
  class MockBufferAttr {
    constructor(arr, itemSize) { this.array = arr; this.itemSize = itemSize; this.count = arr.length / itemSize; this.needsUpdate = false; }
    setXYZ(i, x, y, z) { this.array[i * 3] = x; this.array[i * 3 + 1] = y; this.array[i * 3 + 2] = z; }
  }
  class MockMat {
    constructor(opts = {}) { Object.assign(this, opts); }
    dispose() {}
  }
  class MockMesh {
    constructor(geo, mat) {
      this.geometry = geo;
      this.material = mat;
      this.position = new MockVec3();
      this.rotation = { x: 0, y: 0, z: 0 };
      this.quaternion = new MockQuat();
      this.visible = true;
    }
    dispose() {}
  }
  class MockInstancedMesh extends MockMesh {
    constructor(geo, mat, count) {
      super(geo, mat);
      this.count = count;
      this.instanceMatrix = { needsUpdate: false };
    }
    setMatrixAt() {}
  }
  class MockGroup {
    constructor() { this.children = []; this.position = new MockVec3(); }
    add(c) { this.children.push(c); }
    remove(c) { this.children = this.children.filter((x) => x !== c); }
  }

  const THREE = {
    GLSL3: '300 es',
    RGBAFormat: 1023,
    UnsignedByteType: 1009,
    DepthFormat: 1026,
    UnsignedIntType: 1012,
    LinearFilter: 1006,
    NearestFilter: 1003,
    ClampToEdgeWrapping: 1001,
    FrontSide: 0,
    DoubleSide: 2,
    NoBlending: 0,
    NormalBlending: 1,
    Vector2: MockVec2,
    Vector3: MockVec3,
    Vector4: MockVec4,
    Matrix4: MockMatrix4,
    Quaternion: MockQuat,
    DataTexture: MockTex,
    DepthTexture: MockTex,
    WebGLRenderTarget: MockRenderTarget,
    PlaneGeometry: MockGeo,
    SphereGeometry: MockGeo,
    BufferAttribute: MockBufferAttr,
    ShaderMaterial: MockMat,
    MeshStandardMaterial: MockMat,
    MeshBasicMaterial: MockMat,
    Mesh: MockMesh,
    InstancedMesh: MockInstancedMesh,
    Group: MockGroup,
    Scene: MockGroup,
    OrthographicCamera: class { constructor() {} },
  };

  const domElement = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(type) {
      for (const fn of listeners.get(type) || []) fn({ type });
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
  };

  const renderer = {
    domElement,
    info: { autoReset: true, render: { calls: 0, triangles: 0 } },
    getPixelRatio: () => pixelRatio,
    setPixelRatio: (v) => { pixelRatio = v; },
    setRenderTarget(rt) {
      activeRt = rt;
      // 精确模拟 Three.js r170 行为：setRenderTarget(rt) 直接读取 rt.viewport/scissor（物理像素，不乘 DPR）
      if (rt) {
        currentViewport = [rt.viewport.x, rt.viewport.y, rt.viewport.z, rt.viewport.w];
        currentScissor = [rt.scissor.x, rt.scissor.y, rt.scissor.z, rt.scissor.w];
        currentScissorTest = Boolean(rt.scissorTest);
      }
    },
    setViewport(x, y, w, h) {
      // 精确模拟 Three.js r170：renderer.setViewport 内部乘以 pixelRatio
      currentViewport = [x * pixelRatio, y * pixelRatio, w * pixelRatio, h * pixelRatio];
    },
    setScissor(x, y, w, h) {
      currentScissor = [x * pixelRatio, y * pixelRatio, w * pixelRatio, h * pixelRatio];
    },
    setScissorTest(flag) { currentScissorTest = Boolean(flag); },
    clear() {},
    render(sceneObj) {
      const isMainScene = sceneObj?.isMainScene === true;
      // 模拟 r170 shadowMap.render() 结束后恢复 setRenderTarget(activeRt) 覆盖 renderer 临时视口
      if (isMainScene && enableShadowMap && activeRt) {
        this.setRenderTarget(activeRt);
      }
      if (this.info.autoReset) {
        this.info.render.calls = isMainScene ? sceneCalls : 1;
        this.info.render.triangles = isMainScene ? sceneTris : 2;
      } else {
        this.info.render.calls += isMainScene ? sceneCalls : 1;
        this.info.render.triangles += isMainScene ? sceneTris : 2;
      }
      viewportLog.push({
        isMainScene,
        offscreen: Boolean(activeRt),
        viewport: [...currentViewport],
        scissor: [...currentScissor],
        scissorTest: currentScissorTest,
      });
    },
  };

  return { THREE, renderer, viewportLog, domElement };
}

test('R2-DEF-01 [P0] & R2-DEF-02 [P1]: r170 离屏 RT 视口免疫 shadowMap/DPR=2 裁切并采集真实 sceneDrawCalls', () => {
  const { THREE, renderer, viewportLog } = createR170MockThreeAndRenderer({
    dpr: 2,
    enableShadowMap: true,
    sceneCalls: 42,
    sceneTris: 26800,
  });
  const bloom = createSimpleBloomPass({ qualityTier: QUALITY_TIERS.HIGH });
  const gtao = createGtaoLitePass({ qualityTier: QUALITY_TIERS.HIGH });
  const composer = createThreePostProcessComposer({
    THREE,
    renderer,
    maxWidth: 1280,
    maxHeight: 844,
    simpleBloomPass: bloom,
    gtaoLitePass: gtao,
  });

  const mainScene = { isMainScene: true };
  const mainCam = { near: 0.1, far: 180 };

  // 1) 1280x800 dpr=2 + shadowMap
  composer.setViewportSize(1280, 800);
  composer.setDrsScale(1.0);
  const mDesktop = composer.render(mainScene, mainCam);
  assert.equal(mDesktop.executed, true);
  assert.equal(mDesktop.rtRebuildCount, 0);
  assert.equal(mDesktop.sceneDrawCalls, 42);
  assert.equal(mDesktop.sceneTriangles, 26800);
  assert.ok(mDesktop.totalDrawCalls > 42);

  const pass1Desktop = viewportLog[0];
  assert.equal(pass1Desktop.isMainScene, true);
  assert.deepEqual(pass1Desktop.viewport, [0, 0, 1280, 800], 'Pass 1 物理视口不得被 dpr=2 错乘为 2560x1600');
  const pass4Desktop = viewportLog[viewportLog.length - 1];
  assert.equal(pass4Desktop.offscreen, false);
  assert.equal(pass4Desktop.scissorTest, false);
  assert.deepEqual(pass4Desktop.viewport, [0, 0, 2560, 1600], 'Pass 4 最终输出主屏物理视口须满屏 1280*2 x 800*2');

  // 2) 390x844 x DRS 0.75x (292x633) + dpr=2 + shadowMap
  viewportLog.length = 0;
  composer.setViewportSize(390, 844);
  composer.setDrsScale(0.75);
  const mMobile = composer.render(mainScene, mainCam);
  assert.equal(mMobile.rtRebuildCount, 0);
  assert.deepEqual(viewportLog[0].viewport, [0, 0, 292, 633], '390x844 DRS 0.75x 物理子区须精确为 292x633，零被 shadowMap/DPR 裁切');
  assert.deepEqual(viewportLog[viewportLog.length - 1].viewport, [0, 0, 780, 1688], '移动端主屏输出须完整铺满 390*2 x 844*2');

  // 验证 pipeline 并轨透传 sceneDrawCalls 至 FtProfiler
  const pipe = createFtWorldRenderPipeline({
    THREE,
    scene: new THREE.Scene(),
    renderer,
    qualityTier: QUALITY_TIERS.HIGH,
    terrainRecipe: { autoMountMesh: false },
    waterOptions: { autoMountMesh: false },
  });
  pipe.render(mainScene, mainCam);
  const snap = pipe.profiler.getSnapshot();
  assert.equal(snap.drawCalls, 42);
  assert.equal(snap.triangles, 26800);
  pipe.dispose();
  composer.dispose();
});

test('R2-DEF-03 [P1] & R2-DEF-09 [P2]: ToneMapping 真实 colorGrading 字段联动 + 默认 fetch + webglcontextrestored + IGN GTAO', async () => {
  const { THREE, renderer, domElement } = createR170MockThreeAndRenderer({ dpr: 1 });
  const toneMapping = createToneMappingController({ initialPreset: 'steel_village_dawn' });
  const composer = createThreePostProcessComposer({
    THREE,
    renderer,
    maxWidth: 640,
    maxHeight: 360,
    toneMapping,
  });

  // 自动监听 webglcontextrestored
  assert.equal(domElement.listenerCount('webglcontextrestored'), 1);
  domElement.dispatchEvent('webglcontextrestored');
  assert.equal(composer.getDiagnostics().contextRestoreCount, 1);

  // 首次渲染并切舞台 LUT 预设 -> 触发真实 lutUploadCount 增长
  const scene = { isMainScene: true };
  const cam = { near: 0.1, far: 100 };
  composer.render(scene, cam);
  const uploadsBefore = composer.getDiagnostics().lutUploadCount;
  toneMapping.transitionLutPreset(COLOR_GRADING_LUT_PRESETS.WASTELAND_DUSK_BATTLE.id, 0);
  composer.render(scene, cam);
  assert.ok(composer.getDiagnostics().lutUploadCount > uploadsBefore, '切 colorGrading.activeLutId 须自动刷新 lutTex');

  // 关闭 LUT（lutIntensity=0）时 uLutIntensity 归零
  toneMapping.setLutIntensity(0);
  composer.render(scene, cam);
  assert.equal(composer.materials.finalCompositeMat.uniforms.uLutIntensity.value, 0);

  // loadLutForPreset 省略 fetcher 时默认兜底调用 globalThis.fetch（此处临时拦截核验不发真实外网）
  const origFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    return { ok: false, status: 404 };
  };
  try {
    const lutRes = await composer.loadLutForPreset(COLOR_GRADING_LUT_PRESETS.BAIHE_ACID_MIST.id);
    assert.equal(fetchCalled, true, 'loadLutForPreset 未传 fetcher 时须默认使用 globalThis.fetch');
    assert.equal(lutRes.source, 'procedural_fallback');
    assert.equal(composer.getDiagnostics().lastUploadedLutKey, `${COLOR_GRADING_LUT_PRESETS.BAIHE_ACID_MIST.id}:1.000`);
  } finally {
    globalThis.fetch = origFetch;
  }

  // 验证 IGN 旋转核已注入真深度 GTAO 片元着色器
  assert.match(THREE_GLSL3_POST_COMPOSITE_FRAG, /ftIgnNoise\s*\(\s*gl_FragCoord\.xy\s*\)/);

  // dispose() 严格移除监听器
  composer.dispose();
  assert.equal(domElement.listenerCount('webglcontextrestored'), 0);
});

test('R2-DEF-04 [P1] & R2-DEF-05 [P1] & R2-DEF-06 [P1]: 切断向上 ../ 导出 + waterLevelMeters=0 + 懒挂载漂移与弹坑键名', () => {
  // R2-DEF-04
  const saveSubIdx = fs.readFileSync(path.join(ENGINE_ROOT, 'world/save-system/index.js'), 'utf8');
  const fsmSubIdx = fs.readFileSync(path.join(ENGINE_ROOT, 'animation/state-machine/index.js'), 'utf8');
  assert.doesNotMatch(saveSubIdx, /\.\.\//, 'world/save-system/index.js 严禁包含向上 ../ 重导出');
  assert.doesNotMatch(fsmSubIdx, /\.\.\//, 'animation/state-machine/index.js 严禁包含向上 ../ 重导出');

  // R2-DEF-05
  const cfgZero = resolveWaterPlaneConfig({ waterLevelMeters: 0 }, 128, [0, 0, 0]);
  assert.equal(cfgZero.waterY, 0, 'waterLevelMeters=0 不得被 || -0.15 误覆盖');
  const cfgBoundsZero = resolveWaterPlaneConfig({ bounds: { y: 0 } }, 128, [0, 2, 0]);
  assert.equal(cfgBoundsZero.waterY, 2, 'bounds.y=0 + worldOrigin.y=2 须精确为 2');

  // R2-DEF-06
  const { THREE } = createR170MockThreeAndRenderer();
  const scene = new THREE.Scene();
  const adapter = createThreeTerrainAndWaterAdapter({
    THREE,
    scene,
    terrainRecipe: { worldSizeMeters: 64, gridResolution: 33 },
    waterOptions: { enabled: false, waterLevelMeters: 0 },
  });
  assert.equal(adapter.waterMesh, null);
  adapter.applyOriginShift(100, -5, -80);
  adapter.setWaterEnabled(true);
  assert.ok(adapter.waterMesh, 'setWaterEnabled(true) 须懒挂载 waterMesh');
  assert.equal(adapter.waterMesh.position.x, 100);
  assert.equal(adapter.waterMesh.position.y, -5);
  assert.equal(adapter.waterMesh.position.z, -80);

  // 同时支持旧键名 worldX/worldZ/radiusMeters/depthMeters 与新键名 x/z/radius/depth（在当前地形域内非原点处压印）
  const orig = adapter.terrainData.getOrigin();
  const tx1 = orig.x + 22;
  const tz1 = orig.z + 18;
  const hBeforeLegacy = adapter.sampleTerrainHeight(tx1, tz1);
  const resLegacy = adapter.stampCrater({ worldX: tx1, worldZ: tz1, radiusMeters: 4, depthMeters: 1.4 });
  assert.equal(resLegacy.applied, true);
  assert.ok(adapter.sampleTerrainHeight(tx1, tz1) < hBeforeLegacy - 0.5, '旧键名 worldX/worldZ 须在目标点真实凹陷而非落回 (0,0)');

  const tx2 = orig.x + 42;
  const tz2 = orig.z + 44;
  const hBeforeCanon = adapter.sampleTerrainHeight(tx2, tz2);
  const resCanon = adapter.stampCrater({ x: tx2, z: tz2, radius: 4, depth: 1.2 });
  assert.equal(resCanon.applied, true);
  assert.ok(adapter.sampleTerrainHeight(tx2, tz2) < hBeforeCanon - 0.4, '新键名 x/z/radius/depth 须在目标点真实凹陷');
  adapter.dispose();
});

test('R2-DEF-07 [P2] & R2-DEF-09 [P2]: SaveSystem rawSchemaVersion + FSM eq/neq/params/trigger + QaProbe commandBridge', async () => {
  // SaveSystem 保留原始字符串 rawSchemaVersion
  const saveSys = createSaveSystem({ namespace: 'r2_test', latestVersion: 2, migrations: { 1: (d) => ({ ...d, migratedV2: true }) } });
  const imp = await saveSys.importLegacyRawPayload('slot_0', { version: '0.2.1.0', credits: 500 });
  assert.equal(imp.ok, true);
  assert.equal(imp.rawSchemaVersion, '0.2.1.0');
  const loaded = await saveSys.loadSlot('slot_0');
  assert.equal(loaded.meta.rawSchemaVersion, '0.2.1.0');
  assert.equal(loaded.data.migratedV2, true);

  // AnimationStateMachine 支持 params 别名 + eq/neq + 顶层 trigger 简写
  const fsm = createAnimationStateMachine({
    initialState: 'IDLE',
    params: { mode: 'walk', locked: false },
    states: [
      { id: 'IDLE', clip: 'idle', duration: 1.0, loop: true },
      { id: 'MOVE', clip: 'walk', duration: 1.0, loop: true },
      { id: 'ATTACK', clip: 'slash', duration: 0.5, loop: false },
    ],
    transitions: [
      { from: 'IDLE', to: 'MOVE', conditions: [{ param: 'mode', op: 'eq', value: 'walk' }, { param: 'locked', op: 'neq', value: true }] },
      { from: 'MOVE', to: 'ATTACK', trigger: 'slash' },
    ],
  });
  const out = createAnimationStateMachineOutSlot();
  fsm.evaluate(0.016, out);
  assert.equal(out.stateId, 'MOVE');
  fsm.setTrigger('slash');
  fsm.evaluate(0.016, out);
  assert.equal(out.stateId, 'ATTACK');

  // FtEditorWorkbenchQaProbe 无 hostCommandBridge 时也恒定暴露 commandBridge
  const stub = {
    versionLabel: '0.3.4.0',
    sceneObjects: [],
    hostCommandBridge: null,
    preserveHostBridge: false,
    layoutManager: { getState: () => ({}), setPreset: (p) => ({ preset: p }), togglePreset: () => ({ preset: 'agent' }) },
    viewport: { focusSelected: () => {}, stepAndRender: () => {} },
    flags: { gizmoMode: 'translate' },
    prefabStagesById: new Map(),
    commandStack: { undo: () => null, redo: () => null, getHistorySummary: () => ({}) },
    storyStage: { getSelection: () => ({}), getActiveStory: () => null, validateActiveStory: () => ({ ok: true }) },
    storyRunner: { getSnapshot: () => ({}) },
    storyWorldAdapter: { getActivePaths: () => [] },
    getSelectedObject: () => null,
    getSelectedObjectId: () => null,
    setSelectedObjectId: () => {},
    renderPanels: () => {},
    getRealViewportMetrics: () => ({}),
    applyLayoutToDom: () => {},
    setTab: () => {},
    getActiveTab: () => 'scene',
    setGizmoMode: () => {},
    getActivePrefabStage: () => null,
    getActivePrefabId: () => null,
    setActivePrefabId: () => {},
    getVisible: () => true,
    getStoryPickModeActive: () => false,
    setStoryPickModeActive: () => {},
    startStoryRehearsal: () => ({}),
    stopStoryRehearsal: () => {},
    getLastStoryRunnerSnapshot: () => ({}),
    setLastStoryRunnerSnapshot: () => {},
    renderStoryStreamAndSubtitle: () => {},
    renderTopbar: () => {},
    getStoryActors: () => [],
  };
  const { mergedEditorProbe } = createWorkbenchQaProbe(stub);
  assert.ok(mergedEditorProbe.commandBridge && typeof mergedEditorProbe.commandBridge.getDiagnostics === 'function');
});

test('最后 2 项真 GPU 挂载：mountShellFurToThree & mountSsprReflectionToThree（0 VRAM 关闭 + 4 轮 +0/+0 + ±100m 漂移）', () => {
  const { THREE } = createR170MockThreeAndRenderer();
  const scene = new THREE.Scene();

  // ShellFur
  const furOff = mountShellFurToThree({ THREE, scene, enabled: false });
  assert.equal(furOff.getMemoryBytes(), 0);
  assert.equal(furOff.getDiagnostics().mounted, false);
  furOff.dispose();

  for (let round = 0; round < 4; round += 1) {
    const fur = mountShellFurToThree({ THREE, scene, enabled: true, qualityTier: QUALITY_TIERS.HIGH, shellLayers: 4 });
    assert.equal(fur.getDiagnostics().activeLayerCount, 4);
    assert.equal(fur.getDiagnostics().extraDrawCalls, 1);
    fur.setQualityTier(QUALITY_TIERS.LOW);
    assert.equal(fur.getDiagnostics().activeLayerCount, 0);
    assert.equal(fur.getDiagnostics().usesCharlieFallback, true);
    fur.applyOriginShift(100, 0, -100);
    assert.deepEqual(fur.getDiagnostics().originShiftTotal, [100, 0, -100]);
    fur.update(0.016);
    fur.dispose();
    assert.equal(fur.getMemoryBytes(), 0);
  }

  // SSPR
  const ssprOff = mountSsprReflectionToThree({ THREE, scene, enabled: false });
  assert.equal(ssprOff.getMemoryBytes(), 0);
  assert.equal(ssprOff.getDiagnostics().mounted, false);
  ssprOff.dispose();

  for (let round = 0; round < 4; round += 1) {
    const ssprGl = mountSsprReflectionToThree({ THREE, scene, enabled: true, backend: 'webgl2' });
    assert.equal(ssprGl.getDiagnostics().mode, SSPR_MODES.WEBGL2_IBL_FALLBACK);
    ssprGl.applyOriginShift(100, 2, -50);
    assert.deepEqual(ssprGl.getDiagnostics().originShiftTotal, [100, 2, -50]);
    ssprGl.update(0.016);
    ssprGl.dispose();
    assert.equal(ssprGl.getMemoryBytes(), 0);
  }
  const ssprGpu = mountSsprReflectionToThree({ THREE, scene, enabled: true, backend: 'webgpu', plane: [0, 0, 1, -4] });
  assert.equal(ssprGpu.getDiagnostics().mode, SSPR_MODES.WEBGPU_ARBITRARY_PLANE);
  ssprGpu.dispose();
});

test('拆解 FtPbrPhaseI1Extensions & ProceduralSkyAndClouds 移出白名单 + v0.3.4.0 版本对齐', () => {
  // 100% 公开导出完整保留
  assert.equal(typeof PbrI1.evaluateBicubic5TapCpu, 'function');
  assert.equal(typeof PbrI1.evaluateMinimalist3Layer4SCpu, 'function');
  assert.equal(typeof PbrI1.computePassTextureUnitLedger, 'function');
  assert.equal(typeof SkyClouds.createProceduralSkyAndClouds, 'function');
  assert.equal(typeof SkyClouds.buildProceduralCloudNoise3D, 'function');
  assert.equal(typeof SkyClouds.GLSL300_PROCEDURAL_SKY_VERT, 'string');

  // 所有新拆与重构文件严格 <= 480L
  for (const rel of [
    'rendering/pbr/FtPbrPhaseI1Extensions.js',
    'rendering/pbr/FtPbrPhaseI1Shaders.js',
    'rendering/pbr/FtPbrMaterialFamilies.js',
    'rendering/sky/ProceduralSkyAndClouds.js',
    'rendering/sky/ProceduralSkyShaders.js',
    'rendering/sky/ProceduralSkyMathAndNoise.js',
    'rendering/foliage/ThreeShellFurMounter.js',
    'rendering/reflections/ThreeSsprMounter.js',
  ]) {
    const lines = countLines(rel);
    assert.ok(lines <= 480, `${rel} 超出 480L 瘦身红线：实际 ${lines}L`);
  }

  // 确认已移出 LEGACY_LINE_CEILINGS
  const guardSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'tests/ModuleSizeAndUnitIsolationGuard.test.mjs'), 'utf8');
  assert.doesNotMatch(guardSrc, /'rendering\/pbr\/FtPbrPhaseI1Extensions\.js'/);
  assert.doesNotMatch(guardSrc, /'rendering\/sky\/ProceduralSkyAndClouds\.js'/);

  // 核心文件护栏与版本对齐
  assert.ok(countLines('rendering/post-process/ThreePostProcessComposer.js') <= 500);
  assert.ok(countLines('rendering/post-process/PostProcessShaderSources.js') <= 450);
  assert.ok(countLines('world/SaveSystem.js') <= 450);
  assert.ok(countLines('animation/AnimationStateMachine.js') <= 450);

  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.match(pkg.version, /^0\.(?:3\.[4-9]\d*|(?:[4-9]|[1-9]\d+)\.\d+)\.\d+$/);
});
