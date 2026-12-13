// VfxRuntime.test.mjs — FTEngine/vfx-runtime（W3 共享池化 VFX 与四参废土做旧材质）全量 Node 单元测试。
// 覆盖：
//   1. SharedVfxPool 5 池预分配高频 10 轮发射与自动回收、0 伤冷铁跳弹（零火球/零环）、黑烟每锚点上限 <=10、100m 原点漂移与减动效限幅。
//   2. mountSharedVfxPoolToThree 10 轮循环发射+同步显存净增严格 +0/+0/+0 与 dispose() 全回收。
//   3. WastelandMechWeathering 四参校验、WebGL2 onBeforeCompile GLSL 注入、WebGPU TSL 对等契约，
//      以及共享图集材质双单位独立受击闪白（零串闪 + 160ms 衰减归零 + textures +0）。

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_VFX_POOL_CAPACITIES,
  VFX_AMMO_TYPES,
  WEATHERING_PROGRAM_CACHE_KEY,
  WGSL_WASTELAND_WEATHERING_SNIPPET,
  applyWastelandMechWeathering,
  createIsolatedUnitWeatheringMaterial,
  createSharedVfxPool,
  createWastelandWeatheringConfig,
  createWastelandWeatheringTslUniforms,
  mountSharedVfxPoolToThree,
} from '../rendering/vfx/index.js';

function createMockThreeNamespace() {
  let geometryCreations = 0;
  let materialCreations = 0;
  let geometryDisposes = 0;
  let materialDisposes = 0;

  class MockGeometry {
    constructor() { geometryCreations += 1; }
    dispose() { geometryDisposes += 1; }
  }
  class MockMaterial {
    constructor(opts = {}) {
      materialCreations += 1;
      Object.assign(this, opts);
      this.color = { r: 1, g: 1, b: 1, setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; } };
      this.userData = {};
    }
    clone() {
      const copy = new MockMaterial({
        map: this.map,
        normalMap: this.normalMap,
        emissiveMap: this.emissiveMap,
        roughness: this.roughness,
        metalness: this.metalness,
      });
      return copy;
    }
    dispose() { materialDisposes += 1; }
  }
  class MockMatrix4 {
    makeScale() { return this; }
    setPosition() { return this; }
  }
  class MockColor {
    constructor(r = 1, g = 1, b = 1) { this.r = r; this.g = g; this.b = b; }
    setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; }
  }
  class MockGroup {
    constructor() { this.children = []; }
    add(c) { this.children.push(c); }
    remove(c) { this.children = this.children.filter((x) => x !== c); }
  }
  class MockMesh {
    constructor(g, m) {
      this.geometry = g;
      this.material = m;
      this.visible = true;
      this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
      this.scale = { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    }
  }
  class MockInstancedMesh extends MockMesh {
    constructor(g, m, count) {
      super(g, m);
      this.count = count;
      this.instanceMatrix = { needsUpdate: false };
      this.instanceColor = { needsUpdate: false };
      this.matrixWrites = 0;
    }
    setMatrixAt() { this.matrixWrites += 1; }
    setColorAt() {}
  }

  return {
    AdditiveBlending: 2,
    NormalBlending: 1,
    DoubleSide: 2,
    BoxGeometry: MockGeometry,
    IcosahedronGeometry: MockGeometry,
    CylinderGeometry: MockGeometry,
    RingGeometry: MockGeometry,
    MeshBasicMaterial: MockMaterial,
    MeshStandardMaterial: MockMaterial,
    Matrix4: MockMatrix4,
    Color: MockColor,
    Group: MockGroup,
    Mesh: MockMesh,
    InstancedMesh: MockInstancedMesh,
    getCounts: () => ({
      geometryCreations,
      materialCreations,
      geometryDisposes,
      materialDisposes,
    }),
  };
}

test('SharedVfxPool 5 池配方、0 伤冷铁跳弹隔离、黑烟每部位上限 <=10、100m 原点漂移与 prefersReducedMotion 限幅', () => {
  const pool = createSharedVfxPool({ seed: 42 });

  // 1. 0 伤冷铁跳弹：仅发射 deflectDebrisPool，严禁产生火球/火花或冲击波环！
  const deflect = pool.emitDeflectZeroDamage({
    position: { x: 2, y: 1.5, z: -3 },
    normal: { x: 0, y: 0.3, z: 1 },
  });
  let stats = pool.getStats();
  assert.equal(stats.activeDebris, 12);
  assert.equal(stats.activeSparks, 0, '0 伤跳弹严禁混入橙红火花');
  assert.equal(stats.activeRings, 0, '0 伤跳弹严禁产生膨胀冲击环');
  assert.ok(deflect.traumaHint <= 0.08);

  // 2. 破损部位黑烟每锚点上限严格 <= 10 颗
  for (let i = 0; i < 20; i += 1) {
    pool.emitDamageSmoke({ position: { x: 0, y: 2, z: 0 }, anchorKey: 'lmg_turret' });
  }
  stats = pool.getStats();
  assert.equal(
    stats.activeSmoke,
    DEFAULT_VFX_POOL_CAPACITIES.maxSmokePerAnchor,
    '单锚点破损黑烟必须严格限流 <= 10 颗防遮挡'
  );

  // 3. 100m 整格原点漂移同步平移全部活跃粒子/光束/光环
  pool.emitOverworldPreemptiveShot({
    origin: { x: 10, y: 1.5, z: 20 },
    target: { x: 10, y: 1.5, z: 32 },
    isMech: true,
  });
  const beamBeforeX = pool.pools.beamMeshPool[0].sx;
  const beamBeforeZ = pool.pools.beamMeshPool[0].sz;
  pool.applyOriginShift(-100, 0, 100);
  assert.equal(pool.pools.beamMeshPool[0].sx, beamBeforeX - 100);
  assert.equal(pool.pools.beamMeshPool[0].sz, beamBeforeZ + 100);

  // 4. 推进足够时间后全部自动归零回收
  for (let i = 0; i < 90; i += 1) {
    pool.update(1 / 60);
  }
  stats = pool.getStats();
  assert.equal(stats.totalActive, 0, '寿命结束后全部 5 池必须归零回收');
  assert.ok(stats.totalRecycledCount >= stats.totalEmittedCount);

  // 5. prefersReducedMotion 减动效限幅校验
  pool.setPrefersReducedMotion(true);
  const heReduced = pool.emitAmmoHit({
    ammoType: VFX_AMMO_TYPES.HE,
    origin: { x: 0, y: 1, z: 0 },
    target: { x: 0, y: 1, z: 6 },
  });
  assert.ok(heReduced.traumaHint <= 0.08, '减动效模式下震屏建议必须压至 <= 0.08');
  assert.ok(pool.getStats().activeSparks <= 12, '减动效模式下 HE 火花数量应减半限幅');
});

test('mountSharedVfxPoolToThree 10 轮高频全弹种连发显存净增严格 +0/+0 且 dispose 100% 回收', () => {
  const mockThree = createMockThreeNamespace();
  const sceneRoot = new mockThree.Group();
  const pool = createSharedVfxPool();
  const mounted = mountSharedVfxPoolToThree(mockThree, pool, sceneRoot);

  const baselineCounts = mockThree.getCounts();
  assert.equal(baselineCounts.geometryCreations, 5, '仅预建 5 份共享几何体');

  // 连发 10 轮全套弹种 + 跳弹 + 机甲光柱 + 部位击破 + 斩击弧，每轮推进 30 帧
  const ammoList = [
    VFX_AMMO_TYPES.STD,
    VFX_AMMO_TYPES.AP,
    VFX_AMMO_TYPES.HE,
    VFX_AMMO_TYPES.EMP,
    VFX_AMMO_TYPES.HEAT,
  ];
  for (let round = 0; round < 10; round += 1) {
    pool.emitAmmoHit({
      ammoType: ammoList[round % ammoList.length],
      origin: { x: 0, y: 1.4, z: 0 },
      target: { x: round - 5, y: 1.6, z: -8 },
      isWeakHit: round % 2 === 0,
    });
    pool.emitDeflectZeroDamage({ position: { x: 1, y: 1.5, z: -6 } });
    pool.emitMechDeployPillar({ position: { x: -3, y: 0, z: -2 }, isMount: round % 2 === 0 });
    pool.emitPartBreakBurst({ position: { x: 2, y: 2, z: -8 } });
    pool.emitSlashArc({ position: { x: 0, y: 1.2, z: -2 }, isRedBlade: round % 2 === 1 });

    for (let f = 0; f < 30; f += 1) {
      pool.update(1 / 60);
      mounted.sync();
    }
  }

  const after10Rounds = mockThree.getCounts();
  assert.equal(
    after10Rounds.geometryCreations - baselineCounts.geometryCreations,
    0,
    '10 轮高频连发运行期 Geometry 净增必须严格 +0'
  );
  assert.equal(
    after10Rounds.materialCreations - baselineCounts.materialCreations,
    0,
    '10 轮高频连发运行期 Material 净增必须严格 +0'
  );
  assert.equal(mounted.getMemoryAudit().zeroRuntimeLeakVerified, true);

  mounted.dispose();
  const afterDispose = mockThree.getCounts();
  assert.equal(afterDispose.geometryDisposes, baselineCounts.geometryCreations);
  assert.equal(afterDispose.materialDisposes, baselineCounts.materialCreations);
  assert.equal(sceneRoot.children.length, 0);
});

test('WastelandMechWeathering 四参注入、WebGPU TSL 对等契约与共享图集双单位独立受击闪白零串闪', () => {
  const mockThree = createMockThreeNamespace();
  const sharedAlbedoTex = { id: 'PolygonMech_Texture_01_C_1024.webp' };
  const sharedNormalTex = { id: 'PolygonMech_Normal_512.webp' };
  const sharedAtlasMat = new mockThree.MeshStandardMaterial({
    map: sharedAlbedoTex,
    normalMap: sharedNormalTex,
    roughness: 0.54,
    metalness: 0.52,
  });

  // 1. 为两个同图集机甲单位派生独立做旧+受击闪白材质
  const unitA = createIsolatedUnitWeatheringMaterial(sharedAtlasMat, {
    threeNamespace: mockThree,
    desatStrength: 0.45,
    grimeHeight: 0.85,
    rimIntensity: 0.28,
  });
  const unitB = createIsolatedUnitWeatheringMaterial(sharedAtlasMat, {
    threeNamespace: mockThree,
    prefersReducedMotion: true,
  });

  assert.equal(unitA.sharedTexturesPreserved, true, '必须复用同一张底层贴图引用（textures +0）');
  assert.equal(unitB.sharedTexturesPreserved, true);
  assert.equal(unitA.material.customProgramCacheKey(), WEATHERING_PROGRAM_CACHE_KEY);
  assert.equal(unitB.material.customProgramCacheKey(), WEATHERING_PROGRAM_CACHE_KEY);

  // 2. 验证 WebGL2 onBeforeCompile 真实改写顶点与片元着色器
  const mockShader = {
    uniforms: {},
    vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
    fragmentShader:
      '#include <common>\nvoid main() {\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <dithering_fragment>\n}',
  };
  unitA.material.onBeforeCompile(mockShader, null);
  assert.ok('uDesatStrength' in mockShader.uniforms);
  assert.ok('uGrimeHeight' in mockShader.uniforms);
  assert.ok('uRimIntensity' in mockShader.uniforms);
  assert.ok('uHitFlash' in mockShader.uniforms);
  assert.match(mockShader.vertexShader, /vWeatherLocalPos = position/);
  assert.match(mockShader.fragmentShader, /ftDesatMask/);
  assert.match(mockShader.fragmentShader, /uHitFlashColor/);

  // 3. 孤立受击闪白校验：单位 A 触发闪白 1.0 时，单位 B 严格保持 0.0 绝不串闪！
  unitA.triggerHitFlash(1.0);
  assert.equal(unitA.getHitFlash(), 1.0);
  assert.equal(unitB.getHitFlash(), 0.0, '同图集单位 B 严禁被单位 A 串闪');

  // 4. 单位 B 开启 prefersReducedMotion 时受击闪白峰值必须限幅 <= 0.45
  unitB.triggerHitFlash(1.0);
  assert.equal(unitB.getHitFlash(), 0.45, 'prefersReducedMotion 下闪白峰值必须限幅 0.45');

  // 5. 推进 160ms 后受击闪白自动衰减归 0
  for (let i = 0; i < 12; i += 1) {
    unitA.update(1 / 60);
    unitB.update(1 / 60);
  }
  assert.equal(unitA.getHitFlash(), 0);
  assert.equal(unitB.getHitFlash(), 0);

  // 6. WebGPU TSL 对等四参 Uniform 工厂与 WGSL 校验
  const tslUniforms = createWastelandWeatheringTslUniforms(
    { uniform: (val) => ({ isTslUniform: true, value: val }) },
    createWastelandWeatheringConfig({ desatStrength: 0.5 })
  );
  assert.equal(tslUniforms.uDesatStrength.value, 0.5);
  assert.equal(tslUniforms.uHitFlash.value, 0);
  assert.match(WGSL_WASTELAND_WEATHERING_SNIPPET, /fn applyWastelandWeathering/);

  // 直接注入已有材质校验
  const plainMat = new mockThree.MeshStandardMaterial();
  const applied = applyWastelandMechWeathering(plainMat);
  applied.setParams({ grimeHeight: 1.2 });
  assert.equal(applied.uniforms.uGrimeHeight.value, 1.2);

  unitA.dispose();
  unitB.dispose();
});
