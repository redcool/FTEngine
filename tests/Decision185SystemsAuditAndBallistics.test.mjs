// Decision185SystemsAuditAndBallistics.test.mjs — 决策 #185 Wave 1B 非图形系统瘦身回归 + 引擎级弹道与制导导弹 + 关节粒子桥专项单测（<=240L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createAabbShape, createPhysicsWorld, createForceFieldSystem, createJointConstraintSystem,
  FT_BALLISTICS_MODES, FT_BALLISTICS_STATS_SCHEMA, createFtBallisticsAndMissileSystem,
} from '../physics/index.js';
import { createFtParticlePhysicsStepper } from '../foundation/physics-core/FtParticlePhysicsStepper.js';
import {
  INPUT_DEVICE_TYPES, createInputManager, createFtAgentPlaytestInputProvider,
} from '../input/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D185-01: 制导导弹 3D 比例导引(PN)追踪移动靶、近炸引信、燃料衰减与爆炸力场/贴花/声学联动', () => {
  const forceFields = createForceFieldSystem();
  const detonations = [], decals = [], audioEvents = [];
  let targetPos = [95, 18, 22];
  const targetVel = [0, 0, 14]; // 侧向高速移动靶

  const ballistics = createFtBallisticsAndMissileSystem({
    capacity: 128, forceFieldSystem: forceFields,
    onDetonate: (ev) => detonations.push(ev),
    onDecalEvent: (ev) => decals.push(ev),
    onAudioEvent: (ev) => audioEvents.push(ev),
  });

  // 1. 发射 PN 制导导弹（N=4.2，带近炸引信 2.8m 与最大过载限制）追踪侧向移动靶
  const missileId = ballistics.spawnMissile({
    position: [0, 8, 0], velocity: [65, 4, 0], navigationConstant: 4.2,
    maxLateralAccel: 140, maxTurnRateRadPerSec: 4.0, thrust: 45, maxSpeedMps: 130,
    fuelSeconds: 3.0, proximityFuseRadius: 2.8, armingSeconds: 0.05,
    blastRadiusMeters: 10, blastStrengthValue: 65,
    target: () => ({ position: targetPos, velocity: targetVel }),
  });
  assert.ok(missileId >= 1);

  const dt = 1 / 60;
  let initialFuel = ballistics.getProjectileState(missileId).fuelRemaining;
  let midFuel = initialFuel;
  for (let i = 0; i < 180 && detonations.length === 0; i += 1) {
    targetPos = [targetPos[0] + targetVel[0] * dt, targetPos[1] + targetVel[1] * dt, targetPos[2] + targetVel[2] * dt];
    ballistics.step(dt);
    if (i === 15) midFuel = ballistics.getProjectileState(missileId)?.fuelRemaining ?? 0;
  }

  assert.equal(detonations.length, 1, 'PN 比例导引导弹应成功追击移动靶并由近炸引信起爆');
  assert.equal(detonations[0].reason, 'proximity_fuse');
  assert.ok(midFuel < initialFuel, '推进剂燃料应随步进真实衰减');
  assert.equal(forceFields.listFields().length, 1, '起爆应自动在 ForceFieldVolume 注册径向爆炸冲量力场');
  assert.equal(decals[0]?.type, 'scorch_decal');
  assert.equal(audioEvents[0]?.type, 'explosion');

  // 2. 燃料耗尽后验证导弹转入无动力弹道下坠
  const coastId = ballistics.spawnMissile({
    position: [0, 30, 0], velocity: [40, 0, 0], fuelSeconds: 0.08, thrust: 50, proximityFuseRadius: 0, target: null,
  });
  for (let i = 0; i < 20; i += 1) ballistics.step(dt);
  const coastState = ballistics.getProjectileState(coastId);
  assert.equal(coastState.fuelRemaining, 0, '短燃料导弹应耗尽燃料');
  assert.ok(coastState.velocity[1] < -1.0, '燃尽后应在重力作用下自然下坠');

  const stats = ballistics.getStatsSnapshot();
  assert.equal(stats.schema, FT_BALLISTICS_STATS_SCHEMA);
  assert.equal(stats.totalDetonations, 1);
  assert.equal(stats.totalProximityFuses, 1);
  assert.equal(stats.totalBlastFieldsTriggered, 1);
  ballistics.dispose();
  forceFields.dispose();
});

test('D185-02: 高速 200m/s CCD 防穿隧薄墙、擦角跳弹、风阻偏流、水面飞溅、128 并发与 ±100m 原点漂移', () => {
  const world = createPhysicsWorld();
  // 0.05m 超薄装甲墙（x=10..10.05），200m/s 单帧移动 3.33m，若无 CCD 必然穿隧
  world.addStaticCollider({ id: 'thin_wall', shape: createAabbShape({ x: 10, y: 0, z: -10 }, { x: 10.05, y: 10, z: 10 }), materialId: 'metal' });
  world.addStaticCollider({ id: 'ground_plate', shape: createAabbShape({ x: -30, y: -0.5, z: -30 }, { x: 30, y: 0, z: 30 }), materialId: 'metal' });

  const impacts = [], ricochets = [], splashes = [];
  const ballistics = createFtBallisticsAndMissileSystem({
    capacity: 128, physicsWorld: world, wind: [0, 0, 12], waterSurfaceY: -2.0,
    onImpact: (ev) => impacts.push(ev),
    onRicochet: (ev) => ricochets.push(ev),
    onWaterSplash: (ev) => splashes.push(ev),
  });

  // 1. 200 m/s 高速垂直直射 0.05m 超薄墙：CCD 精确拦停绝不穿隧
  ballistics.spawnProjectile({ mode: FT_BALLISTICS_MODES.BALLISTIC, position: [5, 3, 0], velocity: [200, 0, 0], explosive: false, maxRicochets: 0 });
  for (let i = 0; i < 6; i += 1) ballistics.step(1 / 60);
  assert.ok(impacts.some((ev) => ev.targetId === 'thin_wall' && ev.reason === 'direct_hit'), '200m/s 弹丸必须命中 0.05m 薄墙不穿隧');

  // 2. 低掠角（入射角 ~81° >= 70°）射向地面钢板触发跳弹并减速保留速度
  const ricoId = ballistics.spawnProjectile({
    mode: FT_BALLISTICS_MODES.BALLISTIC, position: [-10, 0.5, 0], velocity: [60, -9, 0],
    explosive: false, ricochetThresholdDeg: 70, ricochetSpeedRetention: 0.65, maxRicochets: 1,
  });
  for (let i = 0; i < 12; i += 1) ballistics.step(1 / 60);
  assert.ok(ricochets.length >= 1, '小掠角弹丸应触发跳弹');
  assert.ok((ballistics.getProjectileState(ricoId)?.velocity[1] ?? 0) > 0, '跳弹后法向速度分量应向上反射');

  // 3. 穿越水面 y=-2.0 触发 FTWater 2.2 兼容水面飞溅回调 + 风场偏流
  const waterRound = ballistics.spawnProjectile({ mode: FT_BALLISTICS_MODES.BALLISTIC, position: [40, 1, 0], velocity: [10, -25, 0], drag: 0.01, explosive: false });
  for (let i = 0; i < 15; i += 1) ballistics.step(1 / 60);
  assert.equal(splashes.length, 1, '弹丸落水应触发水面飞溅回调');
  assert.ok((ballistics.getProjectileState(waterRound)?.position[2] ?? 0) > 0, '侧风应使弹丸沿 +Z 偏移');

  // 4. 128 枚并发弹丸池压测 + ±100m 原点漂移精确平移
  ballistics.dispose();
  const pool = createFtBallisticsAndMissileSystem({ capacity: 128, gravity: [0, 0, 0], drag: 0 });
  const spawnedIds = [];
  for (let i = 0; i < 128; i += 1) spawnedIds.push(pool.spawnProjectile({ position: [i, 2, 0], velocity: [0, 0, -20], drag: 0 }));
  assert.equal(pool.getStatsSnapshot().activeCount, 128);
  assert.equal(pool.spawnProjectile({ position: [0, 0, 0], velocity: [1, 0, 0] }), -1, '满池应安全返回 -1');
  const before = pool.getProjectileState(spawnedIds[0]).position;
  pool.applyOriginShift(100, 0, -100);
  const after = pool.getProjectileState(spawnedIds[0]).position;
  assert.ok(Math.abs(after[0] - (before[0] + 100)) < 1e-4 && Math.abs(after[2] - (before[2] - 100)) < 1e-4);
  pool.dispose();
  world.dispose();
});

test('D185-03: JointConstraints 粒子步进器双向桥 + 瘦身后 PhysicsWorld/InputManager 零回归与 4 轮 +0/+0 卫生门禁', () => {
  // 1. JointConstraints.bindParticleStepper 双向读写 FtParticlePhysicsStepper 16B SoA 缓冲
  const stepper = createFtParticlePhysicsStepper({ capacity: 32, gravity: [0, 0, 0], groundY: -10 });
  const pAnchor = stepper.addParticle({ x: 0, y: 5, z: 0, pinned: true });
  const pBob = stepper.addParticle({ x: 0, y: 2.0, z: 0, mass: 1.0 }); // 拉伸 3m（restLength=1m）

  const jointSys = createJointConstraintSystem();
  jointSys.registerBody({ id: 'anchor', position: [0, 5, 0], isStatic: true });
  jointSys.registerBody({ id: 'bob', position: [0, 2.0, 0], mass: 1.0 });
  jointSys.addSpringJoint({ id: 'sp_bridge', bodyA: 'anchor', bodyB: 'bob', restLength: 1.0, stiffness: 80, damping: 2 });
  const bindRes = jointSys.bindParticleStepper(stepper, { anchor: pAnchor, bob: pBob });
  assert.equal(bindRes.bound, true); assert.equal(bindRes.boundCount, 2);

  jointSys.step(1 / 60, { gravity: [0, 0, 0] });
  const soaAfterSpring = stepper.getSoaBuffers();
  assert.ok(soaAfterSpring.velDamping[pBob * 4 + 1] > 1.0, 'SpringJoint 拉力应实时写回粒子步进器速度通道 (+Y)');

  // FixedJoint 同步纠偏写回粒子位置
  const pFixed = stepper.addParticle({ x: 5, y: 5, z: 0, mass: 1.0 });
  jointSys.registerBody({ id: 'weld', position: [1, 5, 0], mass: 1.0 });
  jointSys.addFixedJoint({ id: 'fix_bridge', bodyA: 'anchor', bodyB: 'weld', restOffset: [1, 0, 0] });
  jointSys.bindParticleStepper(stepper, { anchor: pAnchor, bob: pBob, weld: pFixed });
  jointSys.step(1 / 60, { gravity: [0, 0, 0] });
  assert.ok(Math.abs(stepper.getSoaBuffers().posInvMass[pFixed * 4] - 1.0) < 0.05, 'FixedJoint 应将偏离粒子拉回 restOffset 并写回 SoA');
  jointSys.dispose(); stepper.dispose();

  // 2. 4 轮创建/销毁 +0/+0 验证（瘦身后 PhysicsWorld + InputManager + Ballistics）
  for (let round = 0; round < 4; round += 1) {
    const w = createPhysicsWorld();
    const im = createInputManager({ deviceSwitchDebounceMs: 250 });
    const agent = createFtAgentPlaytestInputProvider();
    im.attachAgentPlaytestProvider(agent);
    agent.setMoveAxis(0.6, 0.2);
    assert.ok(Math.abs(im.poll(1).moveX - 0.6) < 0.05);
    im.handleKeyDown('KeyW');
    assert.equal(im.getActiveDevice(), INPUT_DEVICE_TYPES.KEYBOARD);
    const b = createFtBallisticsAndMissileSystem({ capacity: 32, physicsWorld: w });
    b.spawnMissile({ position: [0, 2, 0], velocity: [30, 0, 0] });
    b.step(1 / 60);
    b.dispose(); im.dispose(); w.dispose();
    assert.equal(b.getStatsSnapshot().disposed, true);
    assert.equal(im.getDiagnostics().disposed, true);
    assert.equal(w.getStats().disposed, true);
  }

  // 3. 瘦身行预算、零 DOM/Three、0 空 catch、0 盘符、0 外部商标词守门
  const budgets = [
    ['physics/PhysicsWorld.js', 340], ['physics/PhysicsWorldSpatialStore.js', 320], ['physics/PhysicsWorldSceneQueries.js', 320],
    ['physics/FtBallisticsAndMissilePhysics.js', 320], ['physics/JointConstraints.js', 360],
    ['input/InputManager.js', 340], ['input/InputBindingsAndPrompts.js', 300], ['input/InputDeviceSampler.js', 300],
    ['tests/Decision185SystemsAuditAndBallistics.test.mjs', 240],
  ];
  const forbiddenBrand = new RegExp(['Nia', 'gara'].join(''), 'i');
  for (const [rel, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} 行数超标: ${lines} > ${maxLines}`);
    if (rel.startsWith('physics/')) assert.equal(/\b(?:document|window|THREE)\b/.test(src), false, `${rel} 严禁引用 DOM/Three`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 存在空 catch`);
    assert.equal(/(?:^|[^\w-])(?:[A-Za-z]:\\|file:\/\/\/[A-Za-z]:)/i.test(src), false, `${rel} 存在硬编码盘符`);
    assert.equal(forbiddenBrand.test(src), false, `${rel} 含禁用外部商标词`);
  }
  for (const docRel of ['docs/plan/AUDIT_2027_SYSTEMS_OPTIMIZATION.md', 'docs/plan/PHYSICS_PARTICLE_ENGINE_PLAN.md']) {
    const docSrc = fs.readFileSync(path.join(ENGINE_ROOT, docRel), 'utf8');
    assert.equal(/(?:^|[^\w-])(?:[A-Za-z]:\\|file:\/\/\/[A-Za-z]:)/i.test(docSrc), false, `${docRel} 存在硬编码盘符`);
    assert.equal(forbiddenBrand.test(docSrc), false, `${docRel} 含禁用外部商标词`);
  }
});
