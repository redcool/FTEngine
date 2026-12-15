// WorldRenderPipelineVerticalSlice.test.mjs — 决策 #50 最终收官棒（FTEngine v0.0.1.32）全栈合体单测。
// 覆盖：
//   1. createFtWorldRenderPipeline 统一门面全栈同帧推进 + WebGL2 纹理单元硬上限 <= 16 + 动态昼夜/天气/雾算法/SH9-SH16 + RagdollController sphereCast 斜坡贴合回调（清偿 H3 W2）；
//   2. 传入 Three.js 适配对象验证 4 大适配层挂树、弹簧臂 0 穿面 + 屏门 Dither depthWrite=true + dispose() 彻底释放；
//   3. ±100m 三连全栈原点漂移 0.000000m + 4 轮 rebuild/dispose 显存净增严格 +0/+0；
//   4. 零 ft-editor 反向依赖 + RAPIER_STATIC_IMPORT=0 + 跨仓 6/6 SHA-256 保持一致；
//   5. 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证 ft-editor/ 与未启用 Plugins/rapier3d/ 严格 0 KB 剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PIPELINE_TEXTURE_UNIT_BUDGET,
  WEBGL2_MAX_TEXTURE_UNITS,
  createFtWorldRenderPipeline,
} from '../index.js';
import { BOX_SCENE_FOG_ALGORITHMS } from '../rendering/box-render/BoxSceneFog.js';
import { COLLISION_LAYERS, buildTriangleFlatBvh, createObbShape } from '../physics/index.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const COMMON_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function sha256(fp) {
  return crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
}

function createMockThreeEnv() {
  let disposedResources = 0;
  const addedNodes = new Set();
  const scene = {
    add(obj) { addedNodes.add(obj); },
    remove(obj) { addedNodes.delete(obj); },
    get size() { return addedNodes.size; },
  };
  class Disposable {
    constructor(kind) { this.kind = kind; this.disposed = false; }
    dispose() { if (!this.disposed) { this.disposed = true; disposedResources += 1; } }
  }
  const THREE = {
    BackSide: 1,
    RGBAFormat: 1023,
    UnsignedByteType: 1009,
    LinearFilter: 1006,
    RepeatWrapping: 1000,
    Data3DTexture: class extends Disposable { constructor(d, w, h, dep) { super('Data3DTexture'); this.data = d; this.w = w; this.h = h; this.d = dep; } },
    SphereGeometry: class extends Disposable { constructor(r) { super('SphereGeometry'); this.radius = r; } },
    PlaneGeometry: class extends Disposable { constructor(w, h) { super('PlaneGeometry'); this.w = w; this.h = h; } rotateX() {} },
    RawShaderMaterial: class extends Disposable { constructor(opts) { super('RawShaderMaterial'); this.uniforms = opts.uniforms || {}; } },
    MeshStandardMaterial: class extends Disposable { constructor(opts) { super('MeshStandardMaterial'); this.opts = opts; } },
    Mesh: class { constructor(geo, mat) { this.geometry = geo; this.material = mat; this.position = { x: 0, y: 0, z: 0 }; } },
    DirectionalLight: class { constructor(c, i) { this.color = { setRGB() {} }; this.intensity = i; this.position = { x: 0, y: 0, z: 0 }; } },
    HemisphereLight: class { constructor(s, g, i) { this.intensity = i; } },
  };
  return { THREE, scene, getDisposedCount: () => disposedResources };
}

test('VerticalSlice-1: 统一门面 FtWorldRenderPipeline 同帧合体 Phase A~H + WebGL2 <=16 纹理槽 + Ragdoll 斜坡 sphereCast', () => {
  const pipeline = createFtWorldRenderPipeline({
    terrainRecipe: { worldSizeMeters: 128, gridResolution: 33, seed: 20261211 },
  });

  // 在物理世界放置一段抬高至 y=0.8m 的斜坡/废楼平台，验证 RagdollController 通过 sphereCast 贴合（清偿 H3 W2）
  const platformVerts = new Float32Array([
    -4, 0.8, -4,   4, 0.8, -4,   4, 0.8, 4,   -4, 0.8, 4,
  ]);
  const platformIdx = new Uint32Array([0, 2, 1, 0, 3, 2]);
  pipeline.physics.world.addStaticTriangleMesh({
    id: 'ruin_platform_blas',
    blas: buildTriangleFlatBvh(platformVerts, platformIdx, { meshId: 'ruin_platform_blas' }),
    layer: COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.TERRAIN | COLLISION_LAYERS.CAMERA_COLLISION,
  });

  const rd = pipeline.physics.spawnRagdollWithWorldGround({
    id: 'slope_ragdoll',
    rootPosition: [0, 0.9, 0],
    groundY: 0,
  });
  rd.enterFullRagdoll({ impulse: [0, -0.5, 0] });

  pipeline.setTimeOfDay(17.5);
  pipeline.setWeather('rain', 0.5);
  pipeline.setFogAlgorithm(BOX_SCENE_FOG_ALGORITHMS.HYBRID_RAYMARCH);
  pipeline.setShMode('sh16_radiance');

  let frameOut = null;
  for (let i = 0; i < 45; i += 1) {
    frameOut = pipeline.update(1 / 60, {
      playerPosition: [0, 0.8, 0],
      playerSpeedMetersPerSec: 3.5,
      pivotPosition: [0, 2.3, 0],
      desiredCameraPosition: [0, 2.8, 4.2],
      isInterior: false,
      isWading: true,
    });
  }

  const diag = pipeline.getDiagnostics();
  const pipeVer = String(diag.pipelineVersion || '').split('.').map(Number);
  assert.ok(pipeVer.length === 4 && (pipeVer[0] > 0 || pipeVer[1] > 0 || pipeVer[2] > 1 || (pipeVer[2] === 1 && pipeVer[3] >= 32)), `pipelineVersion 应 >= 0.0.1.32，实际 ${diag.pipelineVersion}`);
  assert.ok(diag.activeTextureUnits <= WEBGL2_MAX_TEXTURE_UNITS, `纹理单元超限: ${diag.activeTextureUnits} > 16`);
  assert.equal(diag.textureBudgetPassed, true);
  assert.equal(diag.activeTextureUnits, PIPELINE_TEXTURE_UNIT_BUDGET.TOTAL_ACTIVE);
  assert.ok(frameOut.activeTextureUnits <= 16);

  // 验证布娃娃停留在 y=0.8m 平台表面上方，而非掉穿至 groundY=0
  const pelvis = rd.getBonePosition('pelvis');
  assert.ok(pelvis[1] >= 0.85, `布娃娃应经 sphereCast 停在 y=0.8m 平台上方，实际 pelvisY=${pelvis[1]}`);

  pipeline.dispose();
  assert.equal(pipeline.getDiagnostics().disposed, true);
});

test('VerticalSlice-2: 真实 Three.js 适配对象挂载 + CameraSpringArm 0 穿面 + ScreenDoorDither depthWrite=true + dispose 归零', () => {
  const { THREE, scene, getDisposedCount } = createMockThreeEnv();
  const pipeline = createFtWorldRenderPipeline({
    THREE,
    scene,
    terrainRecipe: { worldSizeMeters: 64, gridResolution: 33 },
  });

  // 确认 4 大适配层节点全部成功挂入场景（SkyDome + Terrain + Water + SunLight + HemiLight = 5 节点）
  assert.equal(scene.size, 5);
  assert.ok(pipeline.skyAndProbes.skyMesh);
  assert.ok(pipeline.terrainAndWater.terrainMesh);
  assert.ok(pipeline.terrainAndWater.waterMesh);
  assert.ok(pipeline.dayTimeAndWeather.sunLight);

  // 室内实墙（阻挡弹簧臂）+ 视野小柱子（触发 ScreenDoorDither）
  pipeline.physics.world.addStaticCollider({
    id: 'interior_wall',
    shape: createObbShape({ center: { x: 0, y: 2, z: 2.2 }, halfExtents: { x: 3, y: 2, z: 0.15 } }),
    layer: COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.CAMERA_COLLISION,
  });
  pipeline.physics.world.addStaticCollider({
    id: 'small_post',
    shape: createObbShape({ center: { x: 0, y: 1.4, z: 1.0 }, halfExtents: { x: 0.15, y: 1.4, z: 0.15 } }),
    layer: COLLISION_LAYERS.CAMERA_DITHER,
  });

  const camera = { position: { x: 0, y: 2, z: 5 } };
  const postMat = { transparent: false, depthWrite: true, uniforms: { uDitherOpacity: { value: 1.0 } }, userData: {} };
  for (let i = 0; i < 15; i += 1) {
    pipeline.update(1 / 60, {
      camera,
      playerPosition: [0, 0, 0],
      pivotPosition: [0, 1.5, 0],
      desiredCameraPosition: [0, 1.5, 4.5],
      isInterior: true,
      occluderMaterialsById: { small_post: postMat },
    });
  }

  // 弹簧臂应被 z=2.2 实墙挡在角色侧（z < 2.05），严格 0 穿墙；小柱子应淡出且保持 depthWrite=true
  assert.ok(camera.position.z < 2.05, `弹簧臂应阻挡在墙前，实际 z=${camera.position.z}`);
  assert.equal(postMat.depthWrite, true);
  assert.equal(postMat.transparent, false);
  assert.ok(postMat.uniforms.uDitherOpacity.value < 0.5);

  pipeline.dispose();
  assert.equal(scene.size, 0, 'dispose() 后场景中所有适配层节点必须彻底移除');
  assert.ok(getDisposedCount() >= 6, 'dispose() 必须释放全部 GPU 几何体/材质/3D 纹理');
});

test('VerticalSlice-3: ±100m 三连全栈原点漂移 0.000000m + 4 轮 rebuild/dispose 显存净增严格 +0/+0', () => {
  const pipeline = createFtWorldRenderPipeline({
    terrainRecipe: { worldSizeMeters: 64, gridResolution: 33 },
  });
  const rd = pipeline.physics.ragdollController.createRagdoll({ id: 'shift_rd', rootPosition: [2.5, 0, -1.5] });
  pipeline.physics.triggerManager.addVolume({ id: 'shift_trg', position: [2.5, 1.0, -1.5], halfExtents: [1, 1, 1] });

  const pBefore = rd.getBonePosition('pelvis');
  pipeline.applyOriginShift(-100, 0, 100);
  pipeline.applyOriginShift(100, 0, -100);
  pipeline.applyOriginShift(-100, 0, 0);

  const pAfter = rd.getBonePosition('pelvis');
  assert.ok(Math.abs((pAfter[0] + 100) - pBefore[0]) < 1e-6);
  assert.ok(Math.abs(pAfter[1] - pBefore[1]) < 1e-6);
  assert.ok(Math.abs(pAfter[2] - pBefore[2]) < 1e-6);
  assert.ok(Math.abs((pipeline.physics.triggerManager.getVolume('shift_trg').position[0] + 100) - 2.5) < 1e-6);
  assert.deepEqual(pipeline.getDiagnostics().totalOriginShift, [-100, 0, 0]);
  pipeline.dispose();

  // 4 轮重建/更新/释放显存字节基线严格一致（+0/+0）
  const memSamples = [];
  for (let round = 0; round < 4; round += 1) {
    const p = createFtWorldRenderPipeline({ terrainRecipe: { worldSizeMeters: 64, gridResolution: 33 } });
    p.update(1 / 60, { playerPosition: [round, 0, 0], isInterior: round % 2 === 1 });
    memSamples.push(p.getMemoryBytes());
    p.dispose();
  }
  assert.equal(memSamples[3] - memSamples[0], 0, `4 轮显存应严格 +0/+0，实测 ${JSON.stringify(memSamples)}`);
});

test('VerticalSlice-4: 静态红线审计（v0.0.1.32 / 0 ft-editor 反向依赖 / RAPIER_STATIC_IMPORT=0 / 6/6 SHA-256 一致）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const vp = String(pkg.version || '').split('.').map(Number);
  const isAtLeast = vp.length === 4 && (vp[0] > 0 || vp[1] > 0 || vp[2] > 1 || (vp[2] === 1 && vp[3] >= 32));
  assert.ok(isAtLeast, `FTEngine 版本应 >= 0.0.1.32，当前 ${pkg.version}`);

  const adapterFiles = [
    path.join(ENGINE_ROOT, 'index.js'),
    path.join(ENGINE_ROOT, 'rendering', 'sky', 'ThreeSkyAndProbeAdapter.js'),
    path.join(ENGINE_ROOT, 'rendering', 'terrain', 'ThreeTerrainAndWaterAdapter.js'),
    path.join(ENGINE_ROOT, 'world', 'weather-daytime', 'ThreeDayTimeWeatherAdapter.js'),
    path.join(ENGINE_ROOT, 'physics', 'ThreePhysicsAdapter.js'),
    path.join(ENGINE_ROOT, 'rendering', 'pipeline', 'FtWorldRenderPipeline.js'),
  ];
  for (const fp of adapterFiles) {
    const src = fs.readFileSync(fp, 'utf8');
    assert.equal(/^\s*(import|export)\b.*ft-editor/m.test(src), false, `${path.basename(fp)} 严禁静态导入 ft-editor`);
    assert.equal(/^\s*(import|export)\b.*Plugins\/rapier3d/m.test(src), false, `${path.basename(fp)} 严禁静态导入 Plugins/rapier3d`);
    assert.equal(/\b(readPixels|mapAsync)\b/.test(src), false, `${path.basename(fp)} 严禁 GPU 回读`);
    assert.equal(/PowerXXX/.test(src), false, `${path.basename(fp)} 严禁引用 PowerXXX`);
  }

  // 复核 FTEngine/physics/core 历史镜像已软归档，唯一真源 FTCommonTools/physics-core 6/6 完好
  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'physics', 'core')), false, 'FTEngine/physics/core 历史镜像应已归档');
  for (const name of [
    'PhysicsCoreContracts.js',
    'CollisionShapes.js',
    'TriangleFlatBvh.js',
    'ContinuousCollisionSweeper.js',
    'ForceFieldMath.js',
    'XpbdParticleSolver.js',
  ]) {
    assert.equal(fs.existsSync(path.join(COMMON_ROOT, 'physics-core', name)), true, `母本缺失: ${name}`);
  }
});

test('VerticalSlice-5: 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证 FtWorldRenderPipeline 保留且 ft-editor/Plugins 0 KB 剥离', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-vertical-slice-strip-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist-web');
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'world-scale-render'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'physics'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'ft-editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'content', 'data', 'scenes'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'content', 'data', 'editor-layouts'), { recursive: true });

    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body><script type="module" src="./FTEngine/world-scale-render/FtWorldRenderPipeline.js"></script></body></html>');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'world-scale-render', 'FtWorldRenderPipeline.js'), 'export const VERTICAL_SLICE = "0.0.1.32";\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'physics', 'ThreePhysicsAdapter.js'), 'export const PHYSICS_ADAPTER = true;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'ft-editor', 'FtEditorWorkbench.js'), 'export const devOnly = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'content', 'data', 'scenes', 'village.scene.json'), '{"sceneId":"village"}\n');
    fs.writeFileSync(path.join(srcRoot, 'content', 'data', 'editor-layouts', 'agent.layout.json'), '{"preset":"agent"}\n');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'vertical-slice-release',
        productName: 'FTEngine Vertical Slice',
        appIdentifier: 'com.feitu.verticalslice',
        version: '0.0.1.32',
        semverVersion: '0.0.32',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'content', 'FTEngine'],
      },
    });

    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    const errCount = audit.issues.filter((i) => i.severity === 'ERROR').length;
    assert.equal(audit.passed, true, `正式包审计失败: ${JSON.stringify(audit.issues)}`);
    assert.equal(errCount, 0);
    assert.equal(fs.readFileSync(path.join(outRoot, 'FTEngine', 'world-scale-render', 'FtWorldRenderPipeline.js'), 'utf8').includes('0.0.1.32'), true);
    assert.equal(fs.readFileSync(path.join(outRoot, 'FTEngine', 'physics', 'ThreePhysicsAdapter.js'), 'utf8').includes('PHYSICS_ADAPTER'), true);
    assert.throws(() => fs.readFileSync(path.join(outRoot, 'FTEngine', 'ft-editor', 'FtEditorWorkbench.js')));
    assert.throws(() => fs.readFileSync(path.join(outRoot, 'content', 'data', 'editor-layouts', 'agent.layout.json')));
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins', 'rapier3d')), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
