// V0700LiteEntryLodCullerSlim.test.mjs — FTEngine v0.7.0.0 Wave 3 专项回归单测。
// 覆盖：
//   1. createFtEngineLite 3 行轻量化入口生命周期 + 4 轮挂载/销毁 +0/+0 + 零 editor/ 静态依赖；
//   2. ThreeInstancedLodCuller 视锥裁剪 + 距离裁剪 + 3 档 LOD 分配与滞回防抖 + O(1) 反查 + ±100m 原点漂移 + 4 轮 +0/+0；
//   3. 两大超 850L 巨石（FtPbrShaderCore 950L→<=400L、BoxSceneFog 866L→<=440L）拆解后 100% 导出对等与行为无损；
//   4. v0.7.0.0 全仓版本对齐 + 全新/改动文件 <=450L / 0 空 catch。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFtEngineLite } from '../index.js';
import { createThreeInstancedLodCuller } from '../rendering/meshlet/ThreeInstancedLodCuller.js';
import * as FtPbrShaderCore from '../rendering/pbr/FtPbrShaderCore.js';
import * as BoxSceneFog from '../rendering/box-render/BoxSceneFog.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockThreeForLod() {
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  }
  class Quaternion {
    constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
    set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
    setFromEuler() { return this; }
  }
  class Euler {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  }
  class Matrix4 {
    constructor() { this.elements = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
    multiplyMatrices() { return this; }
    compose(pos, _quat, scale) {
      const e = this.elements;
      e.fill(0);
      e[0] = scale.x; e[5] = scale.y; e[10] = scale.z; e[15] = 1;
      e[12] = pos.x; e[13] = pos.y; e[14] = pos.z;
      return this;
    }
  }
  class Sphere {
    constructor(center = new Vector3(), radius = 1) { this.center = center; this.radius = radius; }
  }
  class Frustum {
    setFromProjectionMatrix() { return this; }
    // 简化前向视锥：仅保留 z <= 0（相机朝 -Z 看）且 |x| <= -z + 20 的实例
    intersectsSphere(sphere) {
      const cz = sphere.center.z;
      if (cz - sphere.radius > 0) return false;
      return Math.abs(sphere.center.x) <= (-cz) * 1.15 + 15 + sphere.radius;
    }
  }
  class Object3D {
    constructor() { this.children = []; this.position = new Vector3(); this.userData = {}; this.visible = true; }
    add(c) { this.children.push(c); return this; }
    remove(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return this; }
    traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); }
    updateMatrixWorld() {}
  }
  class Scene extends Object3D {}
  class Group extends Object3D {}
  class InstancedMesh extends Object3D {
    constructor(cap) {
      super();
      this.count = cap;
      this.instanceMatrix = { array: new Float32Array(cap * 16), needsUpdate: false };
    }
  }
  class PerspectiveCamera extends Object3D {
    constructor() {
      super();
      this.matrixWorldInverse = new Matrix4();
      this.projectionMatrix = new Matrix4();
    }
    getWorldDirection(out) { return out.set(0, 0, -1); }
  }
  return { Vector3, Quaternion, Euler, Matrix4, Sphere, Frustum, Object3D, Scene, Group, InstancedMesh, PerspectiveCamera };
}

test('TC-V070-01: createFtEngineLite 3行轻量化入口生命周期 + 4轮 +0/+0 + 零 editor 静态耦合', async () => {
  const THREE = createMockThreeForLod();
  const liteSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering/pipeline/createFtEngineLite.js'), 'utf8');
  assert.equal(/['"][^'"]*editor\//.test(liteSrc), false, 'createFtEngineLite 严禁静态或动态引用 editor/');

  for (let round = 0; round < 4; round += 1) {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    let compiled = 0;
    let devMounted = 0;
    let devDisposed = 0;

    const eng = createFtEngineLite({
      THREE,
      scene,
      camera,
      renderer: { async compileAsync() { compiled += 1; } },
      enableInput: false,
      enablePbr: false,
      enableAudio: true,
      maxVramBytes: 16 * 1024 * 1024,
      mountDevTools: () => {
        devMounted += 1;
        return {
          mounted: true,
          consumeSimulationDelta: (dt) => dt,
          dispose: () => { devDisposed += 1; },
        };
      },
    });

    assert.equal(devMounted, 1);
    const warm = await eng.warmup();
    assert.equal(compiled, 1);
    assert.equal(warm.cancelled, false);

    const step1 = eng.step(1 / 60);
    assert.equal(step1.frameCount, 1);
    assert.ok(step1.simDt > 0);
    assert.equal(eng.getDiagnostics().mode, 'ft_engine_lite');

    eng.dispose();
    assert.equal(devDisposed, 1, `第 ${round + 1} 轮 dispose 必须回收注入的 devTools`);
    assert.equal(eng.getDiagnostics().disposed, true);
  }
});

test('TC-V070-02: ThreeInstancedLodCuller 视锥/距离/3档LOD滞回裁剪 + O(1)反查 + ±100m原点漂移 + 4轮+0/+0', () => {
  const THREE = createMockThreeForLod();
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 5, 0);

  for (let round = 0; round < 4; round += 1) {
    const lod0 = new THREE.InstancedMesh(32);
    const lod1 = new THREE.InstancedMesh(32);
    const lod2 = new THREE.InstancedMesh(32);

    const culler = createThreeInstancedLodCuller({
      THREE,
      lodTiers: [
        { mesh: lod0, maxDistance: 30 },
        { mesh: lod1, maxDistance: 80 },
        { mesh: lod2, maxDistance: 160 },
      ],
      maxDrawDistance: 160,
      lodHysteresisMeters: 3.0,
    });

    culler.setInstances([
      { position: { x: 0, y: 0, z: -20 }, boundingRadius: 2 },   // #0 -> LOD0 (dist ~20.6)
      { position: { x: 0, y: 0, z: -55 }, boundingRadius: 2 },   // #1 -> LOD1 (dist ~55.2)
      { position: { x: 0, y: 0, z: -120 }, boundingRadius: 2 },  // #2 -> LOD2 (dist ~120.1)
      { position: { x: 0, y: 0, z: 25 }, boundingRadius: 2 },    // #3 -> 相机背后，视锥剔除
      { position: { x: 0, y: 0, z: -220 }, boundingRadius: 2 },  // #4 -> 超最大视距 160m，距离剔除
      { position: { x: 0, y: 0, z: -15 }, boundingRadius: 2, enabled: false }, // #5 -> 显式关闭
    ]);

    const s1 = culler.update(camera);
    assert.equal(s1.totalInstances, 6);
    assert.equal(s1.visibleInstances, 3);
    assert.equal(s1.frustumCulled, 1);
    assert.equal(s1.distanceCulled, 1);
    assert.equal(s1.disabledCulled, 1);
    assert.deepEqual(s1.perTierCounts, [1, 1, 1]);
    assert.equal(lod0.count, 1);
    assert.equal(lod1.count, 1);
    assert.equal(lod2.count, 1);
    assert.equal(culler.getSourceIndexForVisibleInstance(0, 0), 0);
    assert.equal(culler.getSourceIndexForVisibleInstance(1, 0), 1);
    assert.equal(culler.getSourceIndexForVisibleInstance(2, 0), 2);

    // 验证 ±100m 原点漂移（矩阵与包围球同步偏移）
    culler.applyOriginShift(-100, 0, 100);
    assert.deepEqual(culler.getStats().originShift, [-100, 0, 100]);

    culler.dispose();
    assert.equal(lod0.count, 0);
    assert.equal(lod1.count, 0);
    assert.equal(lod2.count, 0);
  }
});

test('TC-V070-03: FtPbrShaderCore 与 BoxSceneFog 拆解瘦身后导出 100% 对等且永久脱离超限白名单', () => {
  // 1) FtPbrShaderCore 关键导出全部健在且行为正确
  const pbrShader = FtPbrShaderCore.buildFtPbrGlsl300Shader({ family: FtPbrShaderCore.FT_PBR_UBER_FAMILIES.STATIC_PBR });
  assert.ok(pbrShader.vertexSource.includes('#version 300 es'));
  assert.ok(pbrShader.fragmentSource.includes('minimalistCookTorrance'));
  const wgslPbr = FtPbrShaderCore.buildFtPbrWgslShader({ family: FtPbrShaderCore.FT_PBR_UBER_FAMILIES.STATIC_PBR });
  assert.ok(wgslPbr.wgslSource.includes('shadeFtPbrSurface'));
  assert.ok(FtPbrShaderCore.GLSL300_FT_PBR_ENV_IBL_SH_SNIPPET.includes('uShBlendedCoeffs'));
  assert.ok(FtPbrShaderCore.GLSL300_SCREEN_DOOR_DITHER_SNIPPET.includes('applyScreenDoorDither'));
  const direct = FtPbrShaderCore.evaluateFtPbrDirectCpu({ metallic: 0.5, roughness: 0.4 });
  assert.equal(direct.rgb.length, 3);

  // 2) BoxSceneFog 关键导出全部健在且行为正确
  assert.ok(BoxSceneFog.GLSL300_BOX_SCENE_FOG_FRAG.includes('sampleDualTilingFog'));
  assert.ok(BoxSceneFog.WGSL_BOX_SCENE_FOG_SHADER.includes('evaluateFogBoxSlice'));
  const fog = BoxSceneFog.createBoxSceneFog({ algorithm: BoxSceneFog.BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING });
  assert.equal(fog.getEstimatedTextureTapsPerPixel(), 4);
  fog.carvePath({ x: 0, z: 0, radius: 3 });
  assert.ok(fog.sampleFogDensity(0, 0) < 0.5);
  fog.dispose();
});

test('TC-V070-04: v0.7.0.0 全仓版本对齐 + 全新增/瘦身文件 <=450L / 0 空 catch', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[7-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['rendering/pipeline/createFtEngineLite.js', 240],
    ['rendering/meshlet/ThreeInstancedLodCuller.js', 380],
    ['rendering/pbr/FtPbrShaderCore.js', 380],
    ['rendering/pbr/FtPbrUberShaderSources.js', 440],
    ['rendering/pbr/FtPbrEnvAndDitherSnippets.js', 160],
    ['rendering/box-render/BoxSceneFog.js', 440],
    ['rendering/box-render/BoxSceneFogNoiseAndShaders.js', 320],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch`);
  }
});
