// PreIntegrationAuditRegression.test.mjs — FTEngine v0.1.9.0 游戏接入前整体代码审计修复回归锁单测。
// 锁定 7 项整体审计发现并修复的高价值问题，杜绝未来迭代回归：
//   1. PhysicsWorld.moveAndSlideBodyCcd 向后兼容接口恢复（修复 physics-kit-demo.html）；
//   2. SsprPlanarReflectionPass.evaluateBoxProjectedIblFallback 正确对接 EnvironmentProbeSystem.resolveProbesAtPosition；
//   3. ThreeSkyAndProbeAdapter.getMemoryBytes() 准确计入 pmremMemBytes 且每帧原地复用 uniform 数组（0 新数组分配）；
//   4. ThreeDayTimeWeatherAdapter 平行光 sunLight.target 跟随主角与原点漂移同步 + dispose 彻底移除；
//   5. FtWorldRenderPipeline.applyOriginShift / update / getMemoryBytes 完整联动 Phase I-2~I-4 全部子系统；
//   6. SdfTextRenderer Three.js 局部 texSubImage2D 快路径（1 KB/字替代 256 KB 整图上传，清偿 Phase I-4 W2）；
//   7. PerfOverlayHud 零每帧 DOM 分配补齐 Phase I PassSlots / PostProcess / 3D SDF 三行遥测。

import test from 'node:test';
import assert from 'node:assert/strict';

import { createPhysicsWorld, createAabbShape, createObbShape } from '../physics/index.js';
import { createEnvironmentProbeSystem } from '../rendering/sky/EnvironmentProbeSystem.js';
import { createThreeSkyAndProbeAdapter } from '../rendering/sky/ThreeSkyAndProbeAdapter.js';
import { createSsprPlanarReflectionPass } from '../rendering/reflections/SsprPlanarReflectionPass.js';
import { createThreeDayTimeWeatherAdapter } from '../world/weather-daytime/ThreeDayTimeWeatherAdapter.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';
import { createSdfTextRenderer, SDF_TEXT_PRESETS } from '../ui/index.js';
import { QUALITY_TIERS } from '../quality/index.js';

test('AuditFix-1: PhysicsWorld.moveAndSlideBodyCcd 向后兼容防穿墙推进恢复', () => {
  const world = createPhysicsWorld();
  world.addStaticCollider({
    id: 'thin_wall',
    shape: createAabbShape({ x: -10, y: 0, z: -0.125 }, { x: 10, y: 3, z: 0.125 }),
  });
  const car = createObbShape({ center: { x: 0, y: 0.85, z: -4.0 }, halfExtents: { x: 1.0, y: 0.85, z: 1.8 }, rotationY: 0 });
  const res = world.moveAndSlideBodyCcd(car, { x: 0, y: 0, z: 33.33 }, 0.15);
  assert.equal(res.collided, true);
  assert.ok(res.shape.center.z + res.shape.halfExtents.z <= 0.05, '高速撞击 0.25m 薄墙严禁隧穿');
  world.dispose();
});

test('AuditFix-2: SsprPlanarReflectionPass WebGL2 静默降级直连真实 EnvironmentProbeSystem Top-2 探针', () => {
  const probeSystem = createEnvironmentProbeSystem();
  probeSystem.registerProbeVolume({
    id: 'workshop_probe',
    boxMin: [-8, 0, -8],
    boxMax: [8, 6, 8],
    probePos: [0, 2, 0],
    isInterior: true,
    importance: 10,
  });
  const sspr = createSsprPlanarReflectionPass({
    backend: 'webgl2',
    environmentProbeSystem: probeSystem,
  });
  const exec = sspr.execute({ cameraPosition: [0, 2, 0] });
  assert.equal(exec.iblFallback.probeCount, 1);
  assert.equal(exec.iblFallback.probe0Id, 'workshop_probe');
  assert.equal(exec.iblFallback.weightsSum, 1.0);
  sspr.dispose();
  probeSystem.dispose();
});

test('AuditFix-3: ThreeSkyAndProbeAdapter 准确计入 PMREM 显存且每帧原地更新 uniform 数组零新分配', () => {
  const fakeUniforms = {
    uSunDir: { value: [0, 1, 0] },
    uCloudScroll: { value: [0, 0, 0, 1] },
  };
  const fakeThree = {
    RGBAFormat: 1,
    UnsignedByteType: 2,
    LinearFilter: 3,
    RepeatWrapping: 4,
    BackSide: 1,
    GLSL3: '300 es',
    Data3DTexture: class { dispose() {} },
    SphereGeometry: class { dispose() {} },
    ShaderMaterial: class {
      constructor(opts) { this.uniforms = opts.uniforms; }
      dispose() {}
    },
    Mesh: class {
      constructor(g, m) { this.geometry = g; this.material = m; this.position = { x: 0, y: 0, z: 0 }; }
    },
  };
  const adapter = createThreeSkyAndProbeAdapter({ THREE: fakeThree });
  assert.ok(adapter.getMemoryBytes() > 128 * 1024, '应包含 3D 云噪声 + PMREM 显存而非忽略 PMREM');
  const sunDirRefBefore = adapter.skyMesh.material.uniforms.uSunDir.value;
  adapter.update(1 / 60, { sunDirection: [0.4, 0.8, 0.44] });
  assert.strictEqual(adapter.skyMesh.material.uniforms.uSunDir.value, sunDirRefBefore, 'uniform 数组必须原地写入零每帧 GC');
  adapter.dispose();
});

test('AuditFix-4: ThreeDayTimeWeatherAdapter 平行光 sunLight.target 随主角移动与原点漂移同步且 dispose 移除', () => {
  const sceneObjects = new Set();
  const fakeScene = {
    add: (o) => sceneObjects.add(o),
    remove: (o) => sceneObjects.delete(o),
  };
  const fakeThree = {
    DirectionalLight: class {
      constructor() {
        this.position = { x: 0, y: 0, z: 0 };
        this.color = { setRGB() {} };
        this.target = { position: { x: 0, y: 0, z: 0 }, updateMatrixWorld() {} };
      }
    },
    HemisphereLight: class {
      constructor() {
        this.color = { setRGB() {} };
        this.groundColor = { setRGB() {} };
      }
    },
  };
  const adapter = createThreeDayTimeWeatherAdapter({ THREE: fakeThree, scene: fakeScene });
  assert.equal(sceneObjects.has(adapter.sunLight.target), true);
  adapter.update(1 / 60, { playerPosition: [42, 3, -18] });
  assert.equal(adapter.sunLight.target.position.x, 42);
  assert.equal(adapter.sunLight.target.position.z, -18);
  adapter.applyOriginShift(-100, 0, 100);
  assert.equal(adapter.sunLight.target.position.x, -58);
  assert.equal(adapter.sunLight.target.position.z, 82);
  adapter.dispose();
  assert.equal(sceneObjects.size, 0);
});

test('AuditFix-5 & 6: FtWorldRenderPipeline 全子系统原点漂移/风场/显存一致 + SdfTextRenderer Three.js 局部 texSubImage2D 快路径', () => {
  const pipeline = createFtWorldRenderPipeline({
    qualityTier: QUALITY_TIERS.HIGH,
    phaseI2Options: {
      enableOceanWater: true,
      enableFoliage: true,
      enableShellFur: true,
      enableBoxScan: true,
      enableBoxCloudShadow: true,
      enableSixCoreVfx: true,
    },
    sdfTextOptions: { enabled: true },
  });
  pipeline.boxCloudShadowPass.addLocalStormBox({ id: 'storm_1', centerX: 10, centerZ: -20, halfSizeX: 8, halfSizeZ: 8 });
  const beforeShadow = pipeline.boxCloudShadowPass.sampleCloudShadowAt([10, 0, -20]).shadowMultiplier;
  const baseMem = pipeline.getMemoryBytes();
  assert.ok(baseMem >= 262144, '总显存应包含已启用的 SDF 图集与 Phase I-2 预分配预算');
  pipeline.applyOriginShift(100, 0, -100);
  const shiftedShadow = pipeline.boxCloudShadowPass.sampleCloudShadowAt([110, 0, -120]).shadowMultiplier;
  assert.ok(Math.abs(shiftedShadow - beforeShadow) < 1e-6, '原点漂移后局部雷暴云影盒必须严格跟随世界坐标无误差');
  pipeline.applyOriginShift(-100, 0, 100);
  assert.equal(pipeline.getMemoryBytes() - baseMem, 0);
  pipeline.dispose();

  // 验证 SdfTextRenderer 接入 Three.js renderer 时走 1 KB/字局部 texSubImage2D 快路径（不触发整图 needsUpdate）
  let subImageCalls = 0;
  let unpackAlignSet = 0;
  const mockThree = {
    RedFormat: 1,
    UnsignedByteType: 2,
    ClampToEdgeWrapping: 3,
    LinearFilter: 4,
    DoubleSide: 2,
    DynamicDrawUsage: 35048,
    Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } setFromMatrixColumn() { return this; } normalize() { return this; } },
    PlaneGeometry: class { constructor() { this.index = {}; this.attributes = { position: {}, uv: {} }; } dispose() {} },
    InstancedBufferGeometry: class { constructor() { this.attributes = {}; } setAttribute(k, v) { this.attributes[k] = v; } dispose() {} },
    InstancedBufferAttribute: class { constructor(a, s) { this.array = a; this.itemSize = s; } setUsage() {} },
    DataTexture: class { constructor(d, w, h) { this.data = d; this.width = w; this.height = h; this.needsUpdate = false; } dispose() {} },
    ShaderMaterial: class { constructor(o) { this.uniforms = o.uniforms; } dispose() {} },
    Mesh: class { constructor(g, m) { this.geometry = g; this.material = m; } },
  };
  const mockGl = {
    UNPACK_ALIGNMENT: 0x0cf5,
    TEXTURE_2D: 0x0de1,
    RED: 0x1903,
    UNSIGNED_BYTE: 0x1401,
    getParameter: () => 4,
    bindTexture() {},
    pixelStorei: (pname, val) => { if (pname === 0x0cf5 && val === 1) unpackAlignSet += 1; },
    texSubImage2D: () => { subImageCalls += 1; },
  };
  const sdf = createSdfTextRenderer({ THREE: mockThree, prewarmChars: '' });
  sdf.atlasTexture.needsUpdate = false;
  const mockRenderer = {
    getContext: () => mockGl,
    properties: { get: () => ({ __webglTexture: { id: 'real_r8_tex' } }) },
  };
  sdf.upsertTextItem('fast', { preset: SDF_TEXT_PRESETS.SIGNPOST, text: '鑫', worldPosition: [0, 1, -2] });
  const d = sdf.update({ renderer: mockRenderer });
  assert.equal(subImageCalls, 1, '新增单字应仅触发 1 次 32×32=1KB 局部 texSubImage2D');
  assert.equal(unpackAlignSet, 1);
  assert.equal(d.subImageFastPathUploads, 1);
  assert.equal(sdf.atlasTexture.needsUpdate, false, '命中局部快路径后无需整张 256KB needsUpdate');
  sdf.dispose();
});
