// PhysicsPhaseH2XpbdMetaballClothAnim.test.mjs — Phase H2（v0.0.1.30）全维度硬门禁单测。
// 覆盖：
//   1. FTCommonTools/physics-core/ 与 FTEngine/physics/core/ 6 份核心文件 SHA-256 比特级一致门禁（偿还 Phase H1 技术债）+ 零 ft-editor/DOM/Three 依赖；
//   2. 1,000 粒子 XPBD < 1.2ms/step + 0 NaN + ±100m 三连漂移 0.000000m 且速度增量严格 === 0 + PhysicsWorld.stepAll 统一编排；
//   3. ClothSimulator（Pin 权重 / 天气风 / 胶囊防穿模 / 三档 LOD 降频 / 4 轮复位显存 +0/+0）；
//   4. SoftBodyMetaballSystem（死亡粘结细胞断裂与自愈 + 复用 ProxyVolumeBase 1-DC SDF Metaball 融球 + PBF 液滴 + Shape-Matched 碎块 + 4 轮显存 +0/+0）；
//   5. ForceFieldVolume（正反爆炸 / 漩涡 / 阵风联动粒子、布料、液滴及 VFX/草丛/滚动场广播）；
//   6. PhysicalAnimationBlender（次级骨骼 XPBD 链条 / 受击弹簧混合平滑回归 / 基于 PhysicsWorld.sphereCast 的斜坡双足 Foot IK）；
//   7. 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证 FTEngine/physics/ 全保留且 ft-editor/ 严格 0 KB 剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
  CLOTH_LOD_MODES,
  COLLISION_LAYERS,
  FORCE_FIELD_TYPES,
  GLSL300_METABALL_SDF_SNIPPET,
  MAX_METABALL_SPHERES,
  METABALL_RENDER_CONTRACT,
  WGSL_METABALL_SDF_SNIPPET,
  WGSL_XPBD_PARTICLE_COMPUTE_SNIPPET,
  XPBD_PARTICLE_STRIDE_BYTES,
  buildTriangleFlatBvh,
  createClothSimulator,
  createForceFieldSystem,
  createPhysicalAnimationBlender,
  createPhysicsWorld,
  createSoftBodyMetaballSystem,
  createXpbdParticleSolver,
} from '../physics/index.js';
import { PROXY_CULL_MODES, PROXY_VOLUME_SHAPES } from '../rendering/box-render/ProxyVolumeBase.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FTENGINE_ROOT = path.resolve(__dirname, '..');
const FTCOMMONTOOLS_ROOT = path.resolve(FTENGINE_ROOT, '..', 'FTCommonTools');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

test('PhaseH2-1: FTCommonTools/physics-core 与 FTEngine/physics/core 6 文件 SHA-256 严格一致 + 零 ft-editor/DOM/Three 反向依赖', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(FTENGINE_ROOT, 'package.json'), 'utf8'));
  const vp = String(pkg.version || '').split('.').map(Number);
  const isAtLeast = vp.length === 4 && (vp[0] > 0 || vp[1] > 0 || vp[2] > 1 || (vp[2] === 1 && vp[3] >= 30));
  assert.ok(isAtLeast, `FTEngine 版本应 >= 0.0.1.30，当前 ${pkg.version}`);

  const coreFiles = [
    'PhysicsCoreContracts.js',
    'CollisionShapes.js',
    'TriangleFlatBvh.js',
    'ContinuousCollisionSweeper.js',
    'ForceFieldMath.js',
    'XpbdParticleSolver.js',
  ];

  for (const fileName of coreFiles) {
    const commonPath = path.join(FTCOMMONTOOLS_ROOT, 'physics-core', fileName);
    const enginePath = path.join(FTENGINE_ROOT, 'physics', 'core', fileName);
    assert.equal(fs.existsSync(commonPath), true, `缺少母本文件: ${commonPath}`);
    assert.equal(fs.existsSync(enginePath), true, `缺少镜像文件: ${enginePath}`);
    const hashCommon = sha256File(commonPath);
    const hashEngine = sha256File(enginePath);
    assert.equal(
      hashEngine,
      hashCommon,
      `双端物理内核漂移！${fileName} SHA-256 不一致: engine=${hashEngine} vs common=${hashCommon}`
    );
  }

  // 校验 FTEngine/physics/ 全部运行期文件绝不静态依赖 ft-editor/ 或 DOM / Three.js
  const physicsDir = path.join(FTENGINE_ROOT, 'physics');
  const allJsFiles = [
    ...fs.readdirSync(physicsDir).filter((f) => f.endsWith('.js')).map((f) => path.join(physicsDir, f)),
    ...fs.readdirSync(path.join(physicsDir, 'core')).filter((f) => f.endsWith('.js')).map((f) => path.join(physicsDir, 'core', f)),
  ];
  assert.ok(allJsFiles.length >= 13);
  for (const fp of allJsFiles) {
    const src = fs.readFileSync(fp, 'utf8');
    assert.equal(/^\s*(import|export)\b.*ft-editor/m.test(src), false, `${path.basename(fp)} 严禁依赖 ft-editor`);
    assert.equal(/^\s*import\b.*['"]three['"]/m.test(src), false, `${path.basename(fp)} 严禁静态绑定 three`);
    assert.equal(/\b(document\.|window\.)/.test(src), false, `${path.basename(fp)} 严禁依赖浏览器 DOM`);
  }
});

test('PhaseH2-2: 1,000 粒子 XPBD < 1.2ms/step + 0 NaN + ±100m 三连漂移 0.000000m 且零虚假速度脉冲 + PhysicsWorld.stepAll', () => {
  assert.equal(XPBD_PARTICLE_STRIDE_BYTES, 16);
  assert.ok(WGSL_XPBD_PARTICLE_COMPUTE_SNIPPET.includes('@compute @workgroup_size(64)'));

  const solver = createXpbdParticleSolver({
    maxParticles: 1024,
    substeps: 2,
    gravity: [0, -9.81, 0],
    groundY: 0,
    enableParticleCollisions: false,
  });

  // 构造 1,000 粒子布网（25 × 40）+ 900+ 距离约束
  const ids = [];
  for (let r = 0; r < 25; r += 1) {
    for (let c = 0; c < 40; c += 1) {
      ids.push(
        solver.addParticle({
          x: c * 0.14,
          y: 4.5 - r * 0.12,
          z: 0,
          invMass: r === 0 ? 0 : 1,
          radius: 0.05,
          phaseId: 1,
        })
      );
      if (c > 0) solver.addDistanceConstraint(ids[ids.length - 2], ids[ids.length - 1], 0.14, 0.0004);
      if (r > 0) solver.addDistanceConstraint(ids[ids.length - 41], ids[ids.length - 1], 0.12, 0.0004);
    }
  }
  assert.equal(solver.particleCount, 1000);

  // 预热 5 帧
  for (let i = 0; i < 5; i += 1) solver.step(1 / 60);

  // 测量 25 帧均值，强约束 < 1.2ms/step
  const t0 = performance.now();
  const N = 25;
  for (let i = 0; i < N; i += 1) solver.step(1 / 60);
  const avgMs = (performance.now() - t0) / N;
  assert.ok(avgMs < 1.2, `1,000 粒子 XPBD 步进超时：实测 ${avgMs.toFixed(3)}ms（上限 1.200ms）`);

  // 校验零 NaN
  for (let i = 0; i < 1000; i += 1) {
    const p = solver.getParticlePosition(i);
    assert.ok(Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]), `粒子 ${i} 出现 NaN`);
  }

  // ±100m 三连原点漂移：位置精度 < 1e-6 且粒子速度变化严格 === 0
  const world = createPhysicsWorld();
  world.registerSubsystem('xpbd', solver, { order: 1 });

  const sampleIdx = 517;
  const pBefore = solver.getParticlePosition(sampleIdx);
  const vBefore = solver.getParticleVelocity(sampleIdx);

  world.applyOriginShift(-100, 0, 100);
  world.applyOriginShift(100, 0, -100);
  world.applyOriginShift(-100, 0, 0);

  const pAfter = solver.getParticlePosition(sampleIdx);
  const vAfter = solver.getParticleVelocity(sampleIdx);

  assert.ok(Math.abs((pAfter[0] + 100) - pBefore[0]) < 1e-6, `X 漂移误差超标: ${pAfter[0]} vs ${pBefore[0]}`);
  assert.ok(Math.abs(pAfter[1] - pBefore[1]) < 1e-6);
  assert.ok(Math.abs(pAfter[2] - pBefore[2]) < 1e-6);
  assert.equal(vAfter[0] - vBefore[0], 0, '原点漂移绝不能产生虚假 X 速度脉冲');
  assert.equal(vAfter[1] - vBefore[1], 0, '原点漂移绝不能产生虚假 Y 速度脉冲');
  assert.equal(vAfter[2] - vBefore[2], 0, '原点漂移绝不能产生虚假 Z 速度脉冲');

  const stepRes = world.stepAll(1 / 30);
  assert.ok(stepRes.subSteps >= 1);
  assert.equal(stepRes.subsystemCount, 1);
  assert.ok(world.getStats().registeredSubsystems.includes('xpbd'));
  world.dispose();
});

test('PhaseH2-3: ClothSimulator（Pin 权重 / 天气风吹摆 / 胶囊防穿模 / 3 档 LOD 降频 / 4 轮复位显存 +0/+0）', () => {
  const forceFields = createForceFieldSystem();
  forceFields.syncWeatherWind({ windDirection: [0, 0, 1], windStrength: 14, gustAmplitude: 3 });

  const cloth = createClothSimulator({
    cols: 8,
    rows: 8,
    widthMeters: 1.2,
    heightMeters: 1.2,
    origin: [0, 2.2, 0],
    pinMode: 'top_edge',
    forceFieldSystem: forceFields,
  });
  assert.equal(cloth.vertexCount, 64);

  // 放置角色躯干胶囊阻挡在布料后方（z = 0.36），检验风吹裹身且抗穿模
  const bodyCapsule = { id: 'torso', start: [0, 1.0, 0.36], end: [0, 2.0, 0.36], radius: 0.26 };
  cloth.setCharacterCapsules([bodyCapsule]);

  const topLeftBefore = [cloth.positions[0], cloth.positions[1], cloth.positions[2]];
  for (let i = 0; i < 45; i += 1) {
    forceFields.step(1 / 60);
    cloth.step(1 / 60, { cameraDistanceMeters: 6 });
  }
  const topLeftAfter = [cloth.positions[0], cloth.positions[1], cloth.positions[2]];
  const bottomEdgeIdx = 7 * 8 + 0;
  const bottomEdgeZ = cloth.positions[bottomEdgeIdx * 3 + 2];

  // 顶边 Pin 钉死不动，外缘被 Z 向阵风吹出明显摆动（中段被角色胶囊稳健挡住不穿模）
  assert.ok(
    Math.hypot(topLeftAfter[0] - topLeftBefore[0], topLeftAfter[1] - topLeftBefore[1], topLeftAfter[2] - topLeftBefore[2]) < 1e-6
  );
  assert.ok(bottomEdgeZ > 0.2, `阵风应吹动披风底边，实际 z=${bottomEdgeZ}`);

  // 确认未穿透角色躯干胶囊
  for (let r = 1; r < 7; r += 1) {
    for (let c = 2; c <= 5; c += 1) {
      const idx = r * 8 + c;
      const px = cloth.positions[idx * 3];
      const py = cloth.positions[idx * 3 + 1];
      const pz = cloth.positions[idx * 3 + 2];
      const clampedY = Math.max(bodyCapsule.start[1], Math.min(bodyCapsule.end[1], py));
      const dist = Math.hypot(px - bodyCapsule.start[0], py - clampedY, pz - bodyCapsule.start[2]);
      assert.ok(dist >= bodyCapsule.radius - 0.035, `布料顶点(${c},${r})穿入角色胶囊: dist=${dist.toFixed(4)}`);
    }
  }

  // 三档距离 LOD 切换验证
  const lodMid = cloth.step(1 / 60, { cameraDistanceMeters: 35 });
  assert.equal(lodMid.lodMode, CLOTH_LOD_MODES.REDUCED_RATE);
  const lodFar = cloth.step(1 / 60, { cameraDistanceMeters: 65 });
  assert.equal(lodFar.lodMode, CLOTH_LOD_MODES.WIND_WAVE_FALLBACK);
  assert.equal(lodFar.xpbdExecuted, false);

  // 4 轮 reset 显存净增严格 +0/+0（缓冲引用复用）
  const posRef = cloth.positions;
  const mem0 = cloth.getMemoryBytes();
  for (let round = 0; round < 4; round += 1) {
    cloth.reset();
    cloth.step(1 / 60, { cameraDistanceMeters: 8 });
  }
  assert.strictEqual(cloth.positions, posRef);
  assert.equal(cloth.getMemoryBytes() - mem0, 0);
  cloth.dispose();
});

test('PhaseH2-4: SoftBodyMetaballSystem（死亡粘结细胞断裂+自愈 + ProxyVolumeBase 1-DC SDF 融球 + PBF 液滴 + Shape-Matched 碎块 + 4 轮 +0/+0）', () => {
  assert.equal(MAX_METABALL_SPHERES, 32);
  assert.equal(METABALL_RENDER_CONTRACT.proxyShape, PROXY_VOLUME_SHAPES.BOX);
  assert.equal(METABALL_RENDER_CONTRACT.cullMode, PROXY_CULL_MODES.BACK);
  assert.equal(METABALL_RENDER_CONTRACT.drawCallCount, 1);
  assert.equal(METABALL_RENDER_CONTRACT.extraTextureSlots, 0);
  assert.ok(GLSL300_METABALL_SDF_SNIPPET.includes('sminPoly'));
  assert.ok(WGSL_METABALL_SDF_SNIPPET.includes('sminPoly'));

  const softSys = createSoftBodyMetaballSystem({
    maxParticles: 512,
    smoothK: 0.35,
    groundY: 0,
  });

  // 1. 生成死亡粘结细胞团
  const cellGroup = softSys.spawnStickyCellCluster({
    center: [0, 0.9, 0],
    count: 14,
    clusterRadius: 0.48,
    cellRadius: 0.16,
    breakStrain: 1.45,
    healRadius: 0.55,
  });
  assert.equal(cellGroup.indices.length, 14);
  assert.ok(softSys.solver.getActiveAdhesionBondCount() >= 14);

  // 2. 强力冲击撕裂粘结键，随后拉近触发自愈重连
  const affected = softSys.applyCellImpactTear({ center: [0, 0.9, 0], radius: 2.2, impulseStrength: 10.5 });
  assert.ok(affected > 0);
  for (let i = 0; i < 16; i += 1) softSys.step(1 / 60);
  assert.ok(softSys.solver.getDiagnostics().brokenBondEvents >= 1, '强冲击应撕裂至少 1 根粘结键');

  // 将一对细胞重新聚拢至 healRadius 内检验自愈重连
  const pA = cellGroup.indices[0];
  const pB = cellGroup.indices[1];
  const posA = softSys.solver.getParticlePosition(pA);
  softSys.solver.setParticlePosition(pB, posA[0] + 0.2, posA[1], posA[2], true);
  softSys.solver.setParticleVelocity(pA, 0, 0, 0);
  softSys.solver.setParticleVelocity(pB, 0, 0, 0);
  for (let i = 0; i < 6; i += 1) softSys.step(1 / 60);
  assert.ok(softSys.solver.getDiagnostics().healedBondEvents >= 1, '细胞聚拢后应触发自愈重连');

  // 3. 验证 ProxyVolumeBase 复用与 1 DC SDF Metaball UBO 打包 + Smooth-Min 颈部融合
  const uboPack = softSys.packMetaballUbo();
  assert.equal(uboPack.count, 14);
  assert.equal(uboPack.contract.drawCallCount, 1);
  assert.equal(uboPack.contract.extraTextureSlots, 0);
  assert.equal(uboPack.proxyBoxGeometry.positions.length, 24);
  assert.equal(softSys.metaballUbo.length, 128);

  const posA2 = softSys.solver.getParticlePosition(pA);
  const posB2 = softSys.solver.getParticlePosition(pB);
  const midSdf = softSys.evaluateMetaballSdfCpu(
    (posA2[0] + posB2[0]) * 0.5,
    (posA2[1] + posB2[1]) * 0.5,
    (posA2[2] + posB2[2]) * 0.5
  );
  assert.ok(midSdf < 0, `相邻粘结细胞中点 SDF 应光滑融合成实体内部(<0)，实际 ${midSdf}`);

  // 4. PBF 局部液滴与 Shape-Matched 轻型碎块同求解器共生
  const droplets = softSys.spawnFluidDroplets({ center: [2.2, 1.0, 0], count: 24, radius: 0.11 });
  const debris = softSys.spawnShapeMatchedDebris({ center: [-2.2, 1.2, 0], halfSize: 0.25, stiffness: 0.9 });
  assert.equal(droplets.length, 24);
  assert.equal(debris.indices.length, 8);
  for (let i = 0; i < 15; i += 1) softSys.step(1 / 60);

  // 5. 4 轮复位 + 爆发生成，显存缓冲严格复用（+0/+0）
  const uboRef = softSys.metaballUbo;
  const memStart = softSys.getMemoryBytes();
  for (let r = 0; r < 4; r += 1) {
    softSys.reset();
    softSys.spawnStickyCellCluster({ center: [0, 0.9, 0], count: 12 });
    softSys.spawnFluidDroplets({ center: [2, 1, 0], count: 20 });
    softSys.spawnShapeMatchedDebris({ center: [-2, 1.2, 0] });
    softSys.step(1 / 60);
  }
  assert.strictEqual(softSys.metaballUbo, uboRef);
  assert.equal(softSys.getMemoryBytes() - memStart, 0);
  softSys.dispose();
});

test('PhaseH2-5: ForceFieldVolume（正反爆炸 / 漩涡 / 阵风联动粒子与 VFX/草丛/滚动场广播）', () => {
  const solver = createXpbdParticleSolver({
    maxParticles: 256,
    substeps: 2,
    gravity: [0, 0, 0],
    groundY: -10,
    enableParticleCollisions: false,
  });
  const vfxCalls = [];
  const foliageCalls = [];
  const fieldStamps = [];
  const externalTargets = {
    vfxSystem: { setGlobalWind: (w) => vfxCalls.push(w) },
    foliageScatterer: { setWindVector: (wx, wz) => foliageCalls.push([wx, wz]) },
    interactiveField: { injectStamp: (st) => fieldStamps.push(st) },
  };

  const ff = createForceFieldSystem();
  ff.bindParticleSolver(solver);

  // 正向爆炸外推
  const pPush = solver.addParticle({ x: 1.5, y: 1.0, z: 0, invMass: 1, phaseId: 5 });
  ff.triggerRadialBlast({ id: 'blast_push', position: [0, 1.0, 0], radius: 6, strength: 30, durationSeconds: 0.25 });
  const rPush = ff.step(1 / 60, externalTargets);
  solver.step(1 / 60);
  assert.ok(solver.getParticleVelocity(pPush)[0] > 0.2, '正向爆炸应向外推开粒子');
  assert.ok(rPush.interactiveFieldApplied >= 1 && fieldStamps.length >= 1, '爆炸应同步向 LocalInteractiveField2D 注入冲击波');

  // 反向爆炸（内吸黑洞手雷）
  solver.setParticlePosition(pPush, 2.0, 1.0, 0, true);
  solver.setParticleVelocity(pPush, 0, 0, 0);
  ff.removeField('blast_push');
  ff.triggerRadialBlast({ id: 'blast_pull', position: [0, 1.0, 0], radius: 6, strength: -35, durationSeconds: 0.25 });
  ff.step(1 / 60, externalTargets);
  solver.step(1 / 60);
  assert.ok(solver.getParticleVelocity(pPush)[0] < -0.2, '反向爆炸应强力向心吸附粒子');

  // 漩涡 + 天气阵风双向联动 VFX 与草丛
  ff.removeField('blast_pull');
  ff.addField({
    id: 'vortex_1',
    type: FORCE_FIELD_TYPES.VORTEX,
    position: [0, 1, 0],
    radius: 8,
    strength: 18,
    inwardPull: 3,
  });
  ff.syncWeatherWind({ windDirection: [1, 0, 0.5], windStrength: 9 });
  const rWind = ff.step(1 / 60, externalTargets);
  assert.ok(rWind.vfxApplied >= 1 && vfxCalls.length >= 1);
  assert.ok(rWind.foliageApplied >= 1 && foliageCalls.length >= 1);
  assert.ok(Math.hypot(vfxCalls[vfxCalls.length - 1][0], vfxCalls[vfxCalls.length - 1][2]) > 1);
  ff.dispose();
});

test('PhaseH2-6: PhysicalAnimationBlender（次级骨骼 XPBD 链条 + 受击物理混合回归 + PhysicsWorld.sphereCast 斜坡双足 Foot IK）', () => {
  const world = createPhysicsWorld();
  // 构造一段从 x=-4..4 抬升的斜坡三角网（左侧 y=0.0，右侧 y=0.6，法线略向左倾斜）
  const slopePositions = new Float32Array([
    -4, 0.0, -4,
     4, 0.6, -4,
     4, 0.6,  4,
    -4, 0.0,  4,
  ]);
  const slopeIndices = new Uint32Array([0, 2, 1, 0, 3, 2]);
  const slopeBlas = buildTriangleFlatBvh(slopePositions, slopeIndices, { meshId: 'slope_floor' });
  world.addStaticTriangleMesh({
    id: 'slope_floor',
    blas: slopeBlas,
    layer: COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.TERRAIN,
  });

  const blender = createPhysicalAnimationBlender({ physicsWorld: world, groundY: -10 });

  // 1. 次级骨骼链条（背包天线/围巾）随角色加速产生自然滞后惯性
  blender.registerBoneChain({
    chainId: 'antenna',
    rootPosition: [0, 1.8, 0],
    segmentCount: 5,
    segmentLength: 0.14,
    direction: [0, -1, 0],
  });
  let stepOut = null;
  for (let i = 0; i < 15; i += 1) {
    blender.updateChainRoot('antenna', [i * 0.08, 1.8, 0]);
    stepOut = blender.step(1 / 60);
  }
  const chainPos = stepOut.chains.antenna;
  assert.equal(chainPos.length, 5);
  assert.ok(chainPos[4][0] < chainPos[0][0] - 0.02, `天线尖端应自然向后滞后弯曲: tipX=${chainPos[4][0]} rootX=${chainPos[0][0]}`);

  // 2. 受击物理脉冲混合与平滑衰减归零
  blender.triggerHitReaction({ boneId: 'Spine2', impulse: [0, 0, -8], durationSeconds: 0.45 });
  const hitStep1 = blender.step(0.05);
  assert.ok(hitStep1.hitReactions.Spine2 && Math.abs(hitStep1.hitReactions.Spine2.blendedOffset[2]) > 0.05, '受击瞬间应偏离关键帧姿态');
  let hitFinal = hitStep1;
  for (let i = 0; i < 30; i += 1) hitFinal = blender.step(0.05);
  assert.equal(Object.keys(hitFinal.hitReactions).length, 0, '恢复期后应平滑归零交还关键帧动画');

  // 3. 斜坡双足 Foot IK：左脚在 x=-0.35（地面略低），右脚在 x=+0.35（地面略高），左右脚精确贴合斜坡且骨盆自适应微调
  const ik = blender.solveBipedFootIk({
    pelvisY: 1.0,
    leftFootPos: [-0.35, 0.3, 0],
    rightFootPos: [0.35, 0.3, 0],
    footRadius: 0.08,
    probeStartOffsetY: 0.8,
    maxProbeDistance: 1.6,
  });
  assert.equal(ik.left.grounded, true);
  assert.equal(ik.right.grounded, true);
  assert.ok(ik.right.targetY > ik.left.targetY + 0.03, `右脚应比左脚高出斜坡差: R=${ik.right.targetY} L=${ik.left.targetY}`);
  assert.ok(Math.abs(ik.left.ankleRollRad) > 0.03, '脚踝应贴合斜坡倾角');
  assert.ok(Number.isFinite(ik.pelvisOffsetY));
  blender.dispose();
  world.dispose();
});

test('PhaseH2-7: 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证 FTEngine/physics 全保留且 ft-editor/ 严格 0 KB 剥离', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-phase-h2-strip-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist-web');
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'physics', 'core'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'ft-editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'content', 'data', 'scenes'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'content', 'data', 'editor-layouts'), { recursive: true });

    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body><script type="module" src="./FTEngine/physics/index.js"></script></body></html>');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'physics', 'index.js'), 'export * from "./SoftBodyMetaballSystem.js";\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'physics', 'SoftBodyMetaballSystem.js'), 'export const METABALL_1DC = true;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'physics', 'core', 'XpbdParticleSolver.js'), 'export const XPBD_SOA = true;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'ft-editor', 'GizmoAxisPicker.js'), 'export const devOnly = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'content', 'data', 'scenes', 's1.scene.json'), '{"sceneId":"s1"}\n');
    fs.writeFileSync(path.join(srcRoot, 'content', 'data', 'editor-layouts', 'agent.layout.json'), '{"preset":"agent"}\n');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'phase-h2-strip-audit',
        productName: 'Phase H2 Release',
        appIdentifier: 'com.feitu.phaseh2',
        version: '0.0.1.30',
        semverVersion: '0.0.30',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'content', 'FTEngine'],
      },
    });
    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    const errCount = audit.issues.filter((i) => i.severity === 'ERROR').length;
    assert.equal(audit.passed, true, `正式包审计失败: ${JSON.stringify(audit.issues)}`);
    assert.equal(errCount, 0);
    assert.equal(fs.readFileSync(path.join(outRoot, 'FTEngine', 'physics', 'SoftBodyMetaballSystem.js'), 'utf8').includes('METABALL_1DC'), true);
    assert.equal(fs.readFileSync(path.join(outRoot, 'FTEngine', 'physics', 'core', 'XpbdParticleSolver.js'), 'utf8').includes('XPBD_SOA'), true);
    assert.throws(() => fs.readFileSync(path.join(outRoot, 'FTEngine', 'ft-editor', 'GizmoAxisPicker.js')));
    assert.throws(() => fs.readFileSync(path.join(outRoot, 'content', 'data', 'editor-layouts', 'agent.layout.json')));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
