// Decision178DualBackendParityAndThreeSweep.test.mjs — 决策 #178 Wave 1A rendering/ THREE.* 解耦收尾与 WebGPU vs WebGL2 同场景双轨基准描述器单测（<=240L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFtMockWeb3dDriver, createFtThreeBackendDriver } from '../backend-adapter/index.js';
import {
  FT_DUAL_BACKEND_PARITY_SCHEMA, FT_DUAL_BACKEND_STACK_CONTRACTS,
  createFtDualBackendParitySceneDescriptor, validateParitySceneEquivalence, computeDualBackendParityReport,
} from '../rendering/parity/index.js';
import { createSceneXRayViewModeController } from '../rendering/common/SceneXRayViewModeController.js';
import { createStandaloneFtPbrMaterial, disposeSharedFallbackPbrTextures } from '../rendering/pbr/FtPbrStandaloneMaterial.js';
import { mountCsmShadowsToThree } from '../rendering/shadows/ThreeCsmShadowMounter.js';
import { createThreeAdditionalLightShadowAtlas } from '../rendering/shadows/ThreeAdditionalLightShadowAtlas.js';
import { createFtSrpSingleObjectBatcher } from '../rendering/pipeline/FtSrpSingleObjectBatcher.js';
import { createPsoPrewarmRegistry, runPsoMicroDrawWarmup } from '../rendering/pipeline/PsoPrewarmRegistry.js';
import { createFtPipRenderTargetPool } from '../rendering/camera-stack/FtPipRenderTargetPool.js';
import { applyDaylightDefaultToThree } from '../rendering/sky/DaylightLightingPreset.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createSimThree170() {
  let created = 0, disposed = 0;
  const track = (obj) => {
    created += 1;
    let done = false;
    obj.dispose = () => { if (!done) { done = true; disposed += 1; } };
    return obj;
  };
  const makeVec = (x = 0, y = 0, z = 0, w = 1) => ({
    x, y, z, w, set(nx, ny, nz = 0, nw = 1) { this.x = nx; this.y = ny; this.z = nz; this.w = nw; return this; },
    setScalar(s) { this.x = s; this.y = s; this.z = s; return this; },
  });
  const makeMat4 = () => ({
    elements: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    copy(m) { if (m?.elements) this.elements.set(m.elements); return this; },
    fromArray(a, o = 0) { for (let i = 0; i < 16; i += 1) this.elements[i] = a[o + i] || 0; return this; },
    multiplyMatrices() { return this; },
    decompose() { return this; },
  });
  return {
    REVISION: '170', SRGBColorSpace: 'srgb', LinearSRGBColorSpace: 'srgb-linear', NoColorSpace: '',
    NoToneMapping: 0, ACESFilmicToneMapping: 4, NearestFilter: 1003, LinearFilter: 1006,
    ClampToEdgeWrapping: 1001, RGBAFormat: 1023, DepthFormat: 1026, UnsignedByteType: 1009,
    UnsignedIntType: 1014, HalfFloatType: 1016, FloatType: 1015, FrontSide: 0, DoubleSide: 2, GLSL3: '300 es',
    ShaderChunk: { shadowmap_pars_fragment: '#elif defined( SHADOWMAP_TYPE_PCF_SOFT )\n#elif defined( SHADOWMAP_TYPE_VSM )', lights_fragment_begin: '' },
    Vector2: class { constructor(x = 0, y = 0) { Object.assign(this, makeVec(x, y)); } },
    Vector3: class { constructor(x = 0, y = 0, z = 0) { Object.assign(this, makeVec(x, y, z)); } },
    Vector4: class { constructor(x = 0, y = 0, z = 0, w = 1) { Object.assign(this, makeVec(x, y, z, w)); } },
    Matrix4: class { constructor() { Object.assign(this, makeMat4()); } },
    Color: class { constructor(v = 0xffffff) { this.value = v; } set(v) { this.value = v; } },
    BufferAttribute: class { constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = Math.floor(array.length / itemSize); } },
    BoxGeometry: class { constructor() { track(this); this.attributes = { position: { count: 24 } }; } setAttribute(k, v) { this.attributes[k] = v; } },
    DataTexture: class { constructor(d, w, h) { track(this); this.data = d; this.width = w; this.height = h; } },
    DepthTexture: class { constructor(w, h) { track(this); this.width = w; this.height = h; } },
    WebGLRenderTarget: class { constructor(w, h, o = {}) { track(this); this.width = w; this.height = h; this.texture = {}; this.depthTexture = o.depthTexture || null; } },
    ShaderMaterial: class { constructor(p = {}) { track(this); Object.assign(this, p); } },
    MeshStandardMaterial: class { constructor(p = {}) { track(this); Object.assign(this, p); } },
    MeshDepthMaterial: class { constructor() { track(this); } },
    Group: class { constructor() { this.children = []; this.userData = {}; } add(c) { this.children.push(c); } remove(c) { this.children = this.children.filter((x) => x !== c); } },
    Mesh: class { constructor(g, m) { this.geometry = g; this.material = m; this.position = makeVec(); this.scale = makeVec(1, 1, 1); this.rotation = { x: 0, y: 0, z: 0 }; this.userData = {}; } },
    InstancedMesh: class { constructor(g, m, c) { track(this); this.geometry = g; this.material = m; this.count = c; this.position = makeVec(); this.userData = {}; } },
    DirectionalLight: class { constructor(col, int) { track(this); this.color = { set() {} }; this.intensity = int; this.position = makeVec(); this.target = { position: makeVec(), updateMatrixWorld() {} }; this.shadow = { mapSize: { set() {} }, camera: { updateProjectionMatrix() {} } }; } updateMatrixWorld() {} },
    PerspectiveCamera: class { constructor(fov, aspect, near, far) { Object.assign(this, { fov, aspect, near, far, position: makeVec(), up: makeVec(0, 1, 0) }); } lookAt() {} updateProjectionMatrix() {} updateMatrixWorld() {} },
    __ledger: () => ({ created, disposed, active: created - disposed }),
  };
}

function makeFakeScene(meshList = []) {
  const children = [...meshList];
  return {
    children,
    add(c) { children.push(c); },
    remove(c) { const idx = children.indexOf(c); if (idx >= 0) children.splice(idx, 1); },
    traverse(cb) { for (const c of children) cb(c); },
  };
}

test('D178-01: FtDualBackendParityScene 同场景唯一蓝图、双轨契约、防作弊拦截与同口径指标报告', () => {
  const gpuDesc = createFtDualBackendParitySceneDescriptor({ backend: 'webgpu' });
  const glDesc = createFtDualBackendParitySceneDescriptor({ backend: 'webgl2' });
  assert.equal(gpuDesc.schema, FT_DUAL_BACKEND_PARITY_SCHEMA);
  assert.equal(gpuDesc.cameras.length, 3);
  assert.equal(gpuDesc.lights.length, 4);
  assert.equal(gpuDesc.materials.length, 12);
  assert.ok(gpuDesc.entities.pillars.length >= 400);
  assert.equal(gpuDesc.entitiesSummary.totalEntities, 436);
  assert.deepEqual([...gpuDesc.renderStack.requiredTracks], [...FT_DUAL_BACKEND_STACK_CONTRACTS.webgpu.requiredTracks]);
  assert.deepEqual([...glDesc.renderStack.requiredTracks], [...FT_DUAL_BACKEND_STACK_CONTRACTS.webgl2.requiredTracks]);
  assert.equal(glDesc.renderStack.usesVirtualMesh, false);
  assert.equal(glDesc.renderStack.shadowPolicy.maxLocalShadowSlices, 8);

  const okCheck = validateParitySceneEquivalence(gpuDesc, glDesc);
  assert.equal(okCheck.equivalent, true);
  assert.equal(okCheck.violations.length, 0);
  assert.equal(okCheck.summary.webgpuSceneHash, okCheck.summary.webgl2SceneHash);

  // 防作弊：篡改相机、光源、材质或删减实体必须被严格拦截
  const badCam = createFtDualBackendParitySceneDescriptor({ backend: 'webgl2' });
  badCam.cameras[0].position[0] += 1.5;
  const camRes = validateParitySceneEquivalence(gpuDesc, badCam);
  assert.equal(camRes.equivalent, false);
  assert.ok(camRes.violations.includes('cameras_mismatch'));

  const badLight = createFtDualBackendParitySceneDescriptor({ backend: 'webgl2' });
  badLight.lights[0].intensity = 9.0;
  assert.ok(validateParitySceneEquivalence(gpuDesc, badLight).violations.includes('lights_mismatch'));

  const badMat = createFtDualBackendParitySceneDescriptor({ backend: 'webgl2' });
  badMat.materials[0].roughness = 0.99;
  assert.ok(validateParitySceneEquivalence(gpuDesc, badMat).violations.includes('materials_mismatch'));

  const badEnt = createFtDualBackendParitySceneDescriptor({ backend: 'webgl2' });
  badEnt.entities.pillars.pop();
  const entRes = validateParitySceneEquivalence(gpuDesc, badEnt);
  assert.equal(entRes.equivalent, false);
  assert.ok(entRes.violations.includes('entities_mismatch'));

  // 同口径报告：PASS / WARN / FAIL
  const passReport = computeDualBackendParityReport(
    { fps: 120, drawCalls: 14, triangles: 240000, sceneParityHash: gpuDesc.parityHashes.sceneParityHash },
    { fps: 60, drawCalls: 42, triangles: 240000, sceneParityHash: glDesc.parityHashes.sceneParityHash },
    { pixelDiffPct: 3.4, ssim: 0.96 }
  );
  assert.equal(passReport.verdict, 'PASS');
  assert.equal(passReport.comparison.fpsSpeedupRatio, 2);
  assert.ok(passReport.comparison.drawCallReductionPct > 60);

  const warnReport = computeDualBackendParityReport({ fps: 90, drawCalls: 20 }, { fps: 60, drawCalls: 40 }, { pixelDiffPct: 18.5 });
  assert.equal(warnReport.verdict, 'WARN');

  const failReport = computeDualBackendParityReport(
    { fps: 120, sceneParityHash: 'aaaa1111' },
    { fps: 60, sceneParityHash: 'bbbb2222' }
  );
  assert.equal(failReport.verdict, 'FAIL');
});

test('D178-02: rendering/ 迁移模块在 MockDriver + ThreeDriver + Legacy THREE 全通路通过且 4 轮 +0/+0 无泄漏', () => {
  const runSuite = (label, backendAdapter, legacyThree, getActiveCount) => {
    const baseActive = getActiveCount();
    const fakeRenderer = { render() {}, setRenderTarget() {}, getRenderTarget: () => null, shadowMap: { enabled: true } };
    for (let round = 0; round < 4; round += 1) {
      const dummyMat = { wireframe: false };
      const scene = makeFakeScene([{ isMesh: true, name: 'TestMesh', material: dummyMat, userData: {} }]);
      const xray = createSceneXRayViewModeController({ backendAdapter, THREE: legacyThree, scene });
      assert.equal(xray.setMode('meshlet').affectedCount, 1);
      xray.dispose();

      const pbr = createStandaloneFtPbrMaterial({ backendAdapter, THREE: legacyThree, color: 0xccaa66 });
      pbr.setLocalLightSlot(0, { type: 'spot', position: [0, 5, 0], intensity: 8, radius: 16 });
      pbr.dispose();
      disposeSharedFallbackPbrTextures(backendAdapter || legacyThree);

      const csm = mountCsmShadowsToThree({ backendAdapter, THREE: legacyThree, scene, cascadeCount: 2, shadowFilterMode: 'none' });
      csm.update({ position: { x: 0, y: 4, z: 10 }, forward: { x: 0, y: 0, z: -1 } });
      csm.dispose();

      const atlas = createThreeAdditionalLightShadowAtlas({ backendAdapter, THREE: legacyThree, maxAtlasResolution: 1024 });
      atlas.upsertLight({ id: 'sp1', type: 'spot', position: [0, 6, 0], direction: [0, -1, 0], intensity: 10, radius: 20 });
      atlas.renderShadowAtlas();
      atlas.dispose();

      const srp = createFtSrpSingleObjectBatcher({ backendAdapter, THREE: legacyThree, scene });
      srp.registerObject({ itemId: 'statue_0', x: 1, y: 2, z: 3 });
      srp.update();
      srp.dispose();

      const pso = createPsoPrewarmRegistry({ preset: 'standalone_6_variants' });
      const proxies = pso.mountWarmupProxies(scene, backendAdapter || legacyThree);
      assert.equal(proxies.mountedCount, 6);
      const warmup = runPsoMicroDrawWarmup({ renderer: fakeRenderer, scene, camera: {}, backendAdapter, THREE: legacyThree });
      assert.equal(warmup.executed, true);
      proxies.dispose();
      pso.dispose();
      disposeSharedFallbackPbrTextures(backendAdapter || legacyThree);

      const pip = createFtPipRenderTargetPool({ backendAdapter, THREE: legacyThree });
      pip.acquire({ id: 'mirror', width: 128, height: 128, updateHz: 30 });
      pip.dispose();

      const day = applyDaylightDefaultToThree({ backendAdapter, THREE: legacyThree, scene });
      assert.equal(day.presetId, 'daylight_default');
    }
    assert.equal(getActiveCount(), baseActive, `${label}: 4 轮重建/销毁后活跃 GPU 资源必须严格 +0/+0`);
  };

  const mockDriver = createFtMockWeb3dDriver();
  runSuite('MockDriver', mockDriver, null, () => mockDriver.getResourceLedger().active);

  const simThreeA = createSimThree170();
  const threeDriver = createFtThreeBackendDriver(simThreeA);
  runSuite('ThreeDriver', threeDriver, null, () => simThreeA.__ledger().active);

  const simThreeB = createSimThree170();
  runSuite('LegacyTHREE', null, simThreeB, () => simThreeB.__ledger().active);
});

test('D178-03: audit:three 严格 PASS 且成功清零 >=12 处 rendering/ 热点文件，纪律红线全绿', () => {
  const audit = runThreeUsageAudit(ENGINE_ROOT);
  assert.equal(audit.passed, true);
  assert.ok(Object.keys(audit.scan.files).length <= 33, `预期新低水位 <=33 文件，实际=${Object.keys(audit.scan.files).length}`);
  for (const cleared of [
    'rendering/common/SceneXRayViewModeController.js',
    'rendering/pbr/FtPbrLocalLightsSnippet.js',
    'rendering/pbr/FtPbrStandaloneMaterial.js',
    'rendering/shadows/ThreePowerShadowFilterPatch.js',
    'rendering/shadows/ThreeCsmShadowMounter.js',
    'rendering/shadows/ThreeAdditionalLightShadowAtlas.js',
    'rendering/pipeline/FtSrpSingleObjectBatcher.js',
    'rendering/pipeline/PsoPrewarmRegistry.js',
  ]) {
    assert.equal(Boolean(audit.scan.files[cleared]), false, `期望已彻底清零: ${cleared}`);
  }

  const budgets = [
    ['backend-adapter/three-driver/FtThreeRenderHelpers.js', 180],
    ['rendering/parity/FtDualBackendParityScene.js', 280],
    ['tests/Decision178DualBackendParityAndThreeSweep.test.mjs', 240],
  ];
  for (const [rel, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} 行数超预算: ${lines} > ${maxLines}`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(/\b[A-Za-z]:\\/.test(src), false, `${rel} 含硬编码盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 含动态 .innerHTML`);
  }
});
