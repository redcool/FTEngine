// PhysicsPhaseH3RagdollRapierTriggersDebug.test.mjs — Phase H3 收官（FTEngine v0.0.1.31）全量自动化硬门禁单测。
// 覆盖：
//   1. 10 具 13 骨布娃娃四态流转 + 静止 >1.5s 自动休眠烘焙（activeSolveCount === 0）+ 外力场唤醒 + 平滑起身；
//   2. Plugins/rapier3d 按需热插拔 + 无 WASM 优雅回退 + FTEngine 根入口/physics 0 静态导入审计（未启用 0 KB）；
//   3. TriggerVolumeManager（onEnter/onStay/onExit）+ JointConstraints（Fixed 断裂/Hinge/Spring/ConeTwist）+ SleepingBodyManager（0.5s 休眠 0 开销与唤醒）+ Shape-Matched 碎块四元数直出；
//   4. ±100m 三连原点漂移 0.000000m + 4 轮显存净增严格 +0/+0 + 6/6 SHA-256 跨仓零漂移复核；
//   5. PhysicsDebugDrawer + FTEditor 物理调试线框指令 + 跨仓只读 WebBundlePackager/ReleaseBundleAuditor 实证 ft-editor 0 KB 剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COLLISION_LAYERS,
  JOINT_TYPES,
  PHYSICS_DEBUG_LAYER_COLORS,
  RAGDOLL_STATES,
  STANDARD_13_BONE_TOPOLOGY,
  TRIGGER_SHAPES,
  createForceFieldSystem,
  createJointConstraintSystem,
  createPhysicsDebugDrawer,
  createPhysicsWorld,
  createRagdollController,
  createSleepingBodyManager,
  createSoftBodyMetaballSystem,
  createTriggerVolumeManager,
} from '../physics/index.js';
import {
  createFtEditorCommandBridge,
  createPhysicsDebugOverlayState,
} from '../ft-editor/index.js';
import {
  RAPIER3D_PLUGIN_MODES,
  createRapier3dPlugin,
} from '../Plugins/rapier3d/index.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const COMMON_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

test('PhaseH3-1: 10 具 13 骨布娃娃四态流转 + >1.5s 休眠烘焙 0 求解开销 + 力场唤醒 + 平滑起身', () => {
  assert.equal(STANDARD_13_BONE_TOPOLOGY.length, 13);
  const ff = createForceFieldSystem();
  const controller = createRagdollController({ forceFieldSystem: ff });

  // 创建 10 具标准 13 骨布娃娃
  const list = [];
  for (let i = 0; i < 10; i += 1) {
    const rd = controller.createRagdoll({
      id: `rd_${i}`,
      rootPosition: [(i - 4.5) * 1.6, 0, 0],
      groundY: 0,
      sleepDelaySeconds: 1.5,
    });
    assert.equal(rd.boneCount, 13);
    assert.equal(rd.state, RAGDOLL_STATES.ANIMATED);
    list.push(rd);
  }

  // 1. 第一具先体验 PARTIAL_HIT 受击晃动，再全部切入 FULL_RAGDOLL 倒地
  list[0].triggerPartialHit({ boneId: 'chest', impulse: [0, 0.4, -4.5], durationSeconds: 0.3 });
  assert.equal(list[0].state, RAGDOLL_STATES.PARTIAL_HIT);
  controller.step(1 / 60);
  assert.equal(list[0].lastStepSolveExecuted, true);

  for (let i = 0; i < 10; i += 1) {
    list[i].enterFullRagdoll({ impulse: [0.5, 0.4, -2.5], hitBoneId: 'chest' });
    assert.equal(list[i].state, RAGDOLL_STATES.FULL_RAGDOLL);
  }

  // 2. 推进模拟直到全部落地静止并超过 1.5s 自动进入 SLEEPING_BAKED
  let lastStep = null;
  for (let frame = 0; frame < 320; frame += 1) {
    lastStep = controller.step(1 / 60);
    if (lastStep.sleepingCount === 10) break;
  }
  assert.equal(lastStep.sleepingCount, 10, `10 具布娃娃应全部自动休眠烘焙，实际 ${lastStep.sleepingCount}`);

  // 3. 休眠态下再次步进：单步求解计数严格 === 0！
  const sleepStep = controller.step(1 / 60);
  assert.equal(sleepStep.activeSolveCount, 0, '10 具休眠布娃娃单步求解开销必须严格为 0');
  assert.equal(sleepStep.sleepingCount, 10);

  // 4. 在第 0 具附近触发径向爆炸力场，检验从 SLEEPING_BAKED 瞬时唤醒
  const p0 = list[0].getBonePosition('pelvis');
  ff.triggerRadialBlast({ id: 'wake_blast', position: [p0[0], p0[1], p0[2] + 0.5], radius: 3.0, strength: 28, durationSeconds: 0.25 });
  ff.step(1 / 60);
  const wakeStep = controller.step(1 / 60);
  assert.equal(list[0].state, RAGDOLL_STATES.FULL_RAGDOLL, '爆炸力场应瞬时唤醒处于休眠态的布娃娃');
  assert.ok(wakeStep.activeSolveCount >= 1);

  // 5. 平滑混合回起身动画
  list[0].blendBackToGetUp({ durationSeconds: 0.4 });
  assert.equal(list[0].state, RAGDOLL_STATES.ANIMATED);
  for (let i = 0; i < 30; i += 1) controller.step(1 / 60);
  const headStanding = list[0].getBonePosition('head');
  assert.ok(headStanding[1] > 1.55, `起身混合完成后头部应回到站立高度，实际 y=${headStanding[1]}`);

  controller.dispose();
  ff.dispose();
});

test('PhaseH3-2: Plugins/rapier3d 热插拔 + 无 WASM 优雅回退 + 零静态强依赖审计（未启用 0 KB）', async () => {
  // 1. 静态审计：FTEngine/index.js 与 FTEngine/physics/**/*.js 严禁静态引入 Plugins/rapier3d
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const vp = String(pkg.version || '').split('.').map(Number);
  const isAtLeast = vp.length === 4 && (vp[0] > 0 || vp[1] > 0 || vp[2] > 1 || (vp[2] === 1 && vp[3] >= 31));
  assert.ok(isAtLeast, `FTEngine 版本应 >= 0.0.1.31，当前 ${pkg.version}`);
  assert.equal(pkg.exports['./plugins/rapier3d'], './Plugins/rapier3d/index.js');

  const checkedFiles = [
    path.join(ENGINE_ROOT, 'index.js'),
    ...fs.readdirSync(path.join(ENGINE_ROOT, 'physics')).filter((f) => f.endsWith('.js')).map((f) => path.join(ENGINE_ROOT, 'physics', f)),
    ...fs.readdirSync(path.join(ENGINE_ROOT, 'physics', 'core')).filter((f) => f.endsWith('.js')).map((f) => path.join(ENGINE_ROOT, 'physics', 'core', f)),
  ];
  for (const fp of checkedFiles) {
    const src = fs.readFileSync(fp, 'utf8');
    assert.equal(/^\s*(import|export)\b.*Plugins\/rapier3d/m.test(src), false, `${path.basename(fp)} 严禁静态导入 Plugins/rapier3d`);
    if (fp !== path.join(ENGINE_ROOT, 'index.js')) {
      assert.equal(/^\s*(import|export)\b.*ft-editor/m.test(src), false, `${path.basename(fp)} 严禁依赖 ft-editor`);
      assert.equal(/\b(document\.|window\.)/.test(src), false, `${path.basename(fp)} 严禁依赖 DOM`);
    }
  }

  // 2. 无 WASM 环境下优雅零崩溃回退至 fallback_core
  const world = createPhysicsWorld();
  const fallbackPlugin = createRapier3dPlugin();
  const initFallback = await fallbackPlugin.init(null);
  assert.equal(initFallback.ready, true);
  assert.equal(initFallback.wasmLoaded, false);
  assert.equal(initFallback.mode, RAPIER3D_PLUGIN_MODES.FALLBACK_CORE);
  const attachRes1 = world.attachPlugin(fallbackPlugin);
  assert.equal(attachRes1.backend, 'rapier:rapier3d');
  assert.equal(world.stepAll(1 / 60).subsystems.__plugin.fallbackToNativeCore, true);
  const detachRes1 = world.detachPlugin();
  assert.equal(detachRes1.backend, 'pure-js-unified-spatial');

  // 3. 注入 Mock Rapier WASM 模块验证双向同步与步进热插拔
  const mockRapier = {
    async init() {},
    World: class MockRapierWorld {
      constructor(g) { this.gravity = g; this.bodies = []; this.freed = false; }
      createRigidBody(spec) {
        const b = { id: spec.id, t: { x: spec.position[0], y: spec.position[1], z: spec.position[2] } };
        this.bodies.push(b);
        return {
          setTranslation(pos) { b.t = { ...pos }; },
          translation() { return b.t; },
        };
      }
      step(dt) {
        for (const b of this.bodies) b.t.y += this.gravity.y * dt * dt * 0.5;
      }
      free() { this.freed = true; }
    },
  };
  const wasmPlugin = createRapier3dPlugin({ gravity: [0, -9.81, 0] });
  const initWasm = await wasmPlugin.init(mockRapier);
  assert.equal(initWasm.wasmLoaded, true);
  assert.equal(initWasm.mode, RAPIER3D_PLUGIN_MODES.RAPIER_WASM);
  world.attachPlugin(wasmPlugin);
  wasmPlugin.syncRigidBodies([{ id: 'stack_box_1', position: [0, 5.0, 0], velocity: [0, 0, 0] }]);
  world.stepAll(1 / 30);
  const synced = wasmPlugin.getSyncedBodies();
  assert.equal(synced.length, 1);
  assert.ok(synced[0].position[1] < 5.0, 'Rapier WASM 步进后重型刚体应受重力下落');
  world.detachPlugin();
  assert.equal(world.getAttachedPlugin(), null);
  world.dispose();
});

test('PhaseH3-3: TriggerVolumeManager + JointConstraints（4 关节与断键）+ SleepingBodyManager + Shape-Matched 四元数', () => {
  // 1. TriggerVolumeManager 精确集合差分 onEnter / onStay / onExit
  const triggers = createTriggerVolumeManager();
  const log = [];
  triggers.addVolume({
    id: 'story_zone_1',
    shape: TRIGGER_SHAPES.BOX,
    position: [0, 1, 0],
    halfExtents: [1.5, 1.5, 1.5],
    onEnter: (e) => log.push(`enter:${e.actorId}`),
    onStay: (e) => log.push(`stay:${e.actorId}`),
    onExit: (e) => log.push(`exit:${e.actorId}`),
  });
  triggers.upsertActor({ id: 'player', position: [5, 1, 0], radius: 0.3 });
  triggers.step(1 / 60);
  assert.equal(log.length, 0);

  triggers.upsertActor({ id: 'player', position: [0.5, 1, 0], radius: 0.3 });
  triggers.step(1 / 60); // enter
  triggers.step(1 / 60); // stay
  triggers.upsertActor({ id: 'player', position: [5.0, 1, 0], radius: 0.3 });
  triggers.step(1 / 60); // exit
  assert.deepEqual(log, ['enter:player', 'stay:player', 'exit:player']);

  // 2. JointConstraints：FixedJoint 断裂 + HingeJoint 门扇限位 + SpringJoint + ConeTwistJoint
  const joints = createJointConstraintSystem();
  joints.registerBody({ id: 'wall', position: [0, 2, 0], isStatic: true });
  joints.registerBody({ id: 'sign', position: [1, 2, 0], mass: 2 });
  let breakEvent = null;
  joints.addFixedJoint({
    id: 'weld_sign',
    bodyA: 'wall',
    bodyB: 'sign',
    breakForce: 40,
    onBreak: (ev) => { breakEvent = ev; },
  });
  // 给牌匾施加巨大拉伸位移，超过 breakForce 触发断键
  joints.getBody('sign').position[0] = 2.6;
  const jRes = joints.step(1 / 60, { gravity: [0, 0, 0] });
  assert.equal(joints.getJoint('weld_sign').broken, true);
  assert.ok(breakEvent && jRes.newlyBroken.includes('weld_sign'));

  // HingeJoint 限位验证
  joints.registerBody({ id: 'door_frame', position: [0, 1, 0], isStatic: true });
  joints.registerBody({ id: 'door_leaf', position: [1, 1, 0], mass: 5, angle: 0, angularVelocity: 6.0 });
  joints.addHingeJoint({
    id: 'door_hinge',
    bodyA: 'door_frame',
    bodyB: 'door_leaf',
    anchor: [0, 1, 0],
    armLength: 1.0,
    minAngleRad: -0.2,
    maxAngleRad: 1.4,
    motorTargetVelocity: 4.0,
    motorStrength: 10.0,
  });
  for (let i = 0; i < 40; i += 1) joints.step(1 / 60, { gravity: [0, 0, 0] });
  assert.ok(joints.getBody('door_leaf').angle <= 1.4 + 1e-6 && joints.getBody('door_leaf').angle > 1.2);

  // SpringJoint & ConeTwistJoint
  joints.registerBody({ id: 'chassis', position: [0, 2, 0], isStatic: true });
  joints.registerBody({ id: 'wheel', position: [0, 0.4, 0], mass: 2 });
  joints.addSpringJoint({ id: 'susp', bodyA: 'chassis', bodyB: 'wheel', restLength: 1.0, stiffness: 80, damping: 8 });
  joints.registerBody({ id: 'shoulder', position: [4, 2, 0], isStatic: true });
  joints.registerBody({ id: 'arm', position: [4.8, 2.5, 0], mass: 1 });
  joints.addConeTwistJoint({ id: 'shoulder_cone', bodyA: 'shoulder', bodyB: 'arm', restLength: 0.5, coneAxis: [0, -1, 0], maxConeAngleRad: Math.PI / 4 });
  joints.step(1 / 60, { gravity: [0, 0, 0] });
  assert.ok(joints.getJoint('shoulder_cone').lastClampedAngleRad <= Math.PI / 4 + 1e-5);
  assert.ok(joints.getBody('wheel').velocity[1] > 0, '弹簧拉伸应将车轮向上拉回');

  // 3. SleepingBodyManager：0.5s 自动休眠 0 开销 + 力场瞬时唤醒
  const sleepMgr = createSleepingBodyManager({ sleepDelaySeconds: 0.5, groundY: 0 });
  const ff = createForceFieldSystem();
  sleepMgr.addBody({ id: 'crate_1', position: [0, 0.35, 0], velocity: [0, 0, 0], radius: 0.35 });
  for (let i = 0; i < 40; i += 1) sleepMgr.step(1 / 60);
  const slept = sleepMgr.step(1 / 60);
  assert.equal(slept.sleepingCount, 1);
  assert.equal(slept.solvedCount, 0, '休眠刚体在单步更新中求解开销必须为 0');

  ff.triggerRadialBlast({ id: 'wake_crate', position: [0.2, 0.35, 0], radius: 3, strength: 20, durationSeconds: 0.2 });
  ff.step(1 / 60);
  const woke = sleepMgr.step(1 / 60, { forceFieldSystem: ff });
  assert.equal(woke.sleepingCount, 0);
  assert.equal(woke.solvedCount, 1);

  // 4. 顺手检验 Shape-Matched 碎块标准单位四元数直出（H2 W2 清偿）
  const softSys = createSoftBodyMetaballSystem({ maxParticles: 64 });
  softSys.spawnShapeMatchedDebris({ id: 'brick_q', center: [0, 1.5, 0], halfSize: 0.25 });
  softSys.step(1 / 60);
  const tr = softSys.getDebrisTransform(0);
  assert.ok(tr && tr.quaternion.length === 4);
  const qNorm = Math.hypot(...tr.quaternion);
  assert.ok(Math.abs(qNorm - 1.0) < 1e-5, `四元数必须归一化，实际范数 ${qNorm}`);

  triggers.dispose();
  joints.dispose();
  sleepMgr.dispose();
  softSys.dispose();
  ff.dispose();
});

test('PhaseH3-4: ±100m 三连原点漂移 0.000000m + 4 轮显存 +0/+0 + 跨仓 6/6 SHA-256 保持一致', () => {
  // 1. 复核 6/6 SHA-256 零漂移（确保未触碰 FTCommonTools）
  const coreFiles = [
    'PhysicsCoreContracts.js',
    'CollisionShapes.js',
    'TriangleFlatBvh.js',
    'ContinuousCollisionSweeper.js',
    'ForceFieldMath.js',
    'XpbdParticleSolver.js',
  ];
  for (const name of coreFiles) {
    assert.equal(
      sha256(path.join(ENGINE_ROOT, 'physics', 'core', name)),
      sha256(path.join(COMMON_ROOT, 'physics-core', name)),
      `核心文件漂移: ${name}`
    );
  }

  // 2. 全套 Phase H3 子系统注册入 PhysicsWorld，执行 ±100m 三连原点漂移
  const world = createPhysicsWorld();
  const ragdolls = createRagdollController();
  const triggers = createTriggerVolumeManager();
  const joints = createJointConstraintSystem();
  const sleepers = createSleepingBodyManager();
  const drawer = createPhysicsDebugDrawer({ maxSegments: 1024 });

  world.registerSubsystem('ragdolls', ragdolls, { order: 1 });
  world.registerSubsystem('triggers', triggers, { order: 2 });
  world.registerSubsystem('joints', joints, { order: 3 });
  world.registerSubsystem('sleepers', sleepers, { order: 4 });

  const rd = ragdolls.createRagdoll({ id: 'hero_rd', rootPosition: [3.25, 0, -2.5] });
  triggers.addVolume({ id: 't1', position: [3.25, 1.0, -2.5], halfExtents: [1, 1, 1] });
  joints.registerBody({ id: 'jb1', position: [3.25, 2.0, -2.5], isStatic: true });
  sleepers.addBody({ id: 'sb1', position: [3.25, 0.35, -2.5] });

  const pBefore = rd.getBonePosition('pelvis');
  world.applyOriginShift(-100, 0, 100);
  world.applyOriginShift(100, 0, -100);
  world.applyOriginShift(-100, 0, 0);

  const pAfter = rd.getBonePosition('pelvis');
  assert.ok(Math.abs((pAfter[0] + 100) - pBefore[0]) < 1e-6);
  assert.ok(Math.abs(pAfter[1] - pBefore[1]) < 1e-6);
  assert.ok(Math.abs(pAfter[2] - pBefore[2]) < 1e-6);
  assert.ok(Math.abs((triggers.getVolume('t1').position[0] + 100) - 3.25) < 1e-6);
  assert.ok(Math.abs((joints.getBody('jb1').position[0] + 100) - 3.25) < 1e-6);
  assert.ok(Math.abs((sleepers.getBody('sb1').position[0] + 100) - 3.25) < 1e-6);

  // 3. 4 轮复位/重绘显存净增严格 +0/+0
  const memStart = ragdolls.getMemoryBytes() + drawer.getMemoryBytes();
  const posRef = drawer.positions;
  for (let round = 0; round < 4; round += 1) {
    rd.resetToAnimatedPose([round, 0, 0]);
    rd.enterFullRagdoll({ impulse: [1, 1, 0] });
    ragdolls.step(1 / 60);
    drawer.collect({ ragdollController: ragdolls, triggerManager: triggers, jointSystem: joints });
  }
  assert.strictEqual(drawer.positions, posRef);
  assert.equal((ragdolls.getMemoryBytes() + drawer.getMemoryBytes()) - memStart, 0);
  world.dispose();
});

test('PhaseH3-5: PhysicsDebugDrawer + FTEditor 调试线框指令 + 跨仓只读实证 ft-editor 0 KB 剥离与未启用 Plugins 0 KB', async () => {
  const ragdolls = createRagdollController();
  ragdolls.createRagdoll({ id: 'dbg_rd', rootPosition: [0, 0, 0] });
  const triggers = createTriggerVolumeManager();
  triggers.addVolume({ id: 'dbg_trg', position: [2, 1, 0], halfExtents: [1, 1, 1] });
  const ff = createForceFieldSystem();
  ff.triggerRadialBlast({ id: 'dbg_ff', position: [-2, 1, 0], radius: 2.5, strength: 20, durationSeconds: 1.0 });

  const debugState = createPhysicsDebugOverlayState({ maxSegments: 2048 });
  const bridge = createFtEditorCommandBridge({ physicsDebugState: debugState });

  const snapOn = debugState.update({
    staticAabbs: [{ min: [-3, 0, -3], max: [3, 0.2, 3], layerMask: COLLISION_LAYERS.STATIC_WORLD }],
    ragdollController: ragdolls,
    triggerManager: triggers,
    forceFieldSystem: ff,
    springArmSamples: [{ pivot: [0, 1.5, 0], camera: [0, 2.0, 3.5], probeRadius: 0.25 }],
  });
  assert.ok(snapOn.segmentCount > 60);
  assert.equal(snapOn.categoryCounts.ragdolls, 1);
  assert.equal(snapOn.categoryCounts.triggers, 1);
  assert.equal(snapOn.categoryCounts.forceFields, 1);
  assert.equal(snapOn.categoryCounts.springArms, 1);

  const stats1 = bridge.getPhysicsDebugStats();
  assert.equal(stats1.enabled, true);
  assert.deepEqual(stats1.layerColors.TRIGGER, PHYSICS_DEBUG_LAYER_COLORS.TRIGGER);

  bridge.setPhysicsDebugOverlay(false);
  const snapOff = debugState.update({ ragdollController: ragdolls });
  assert.equal(snapOff.segmentCount, 0);
  assert.equal(bridge.getPhysicsDebugStats().enabled, false);

  // 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor：验证 FTEngine/physics 保留、ft-editor 0 KB 剥离、未选装 Plugins 0 KB
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-phase-h3-strip-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist-web');
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'physics'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'ft-editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'content', 'data', 'scenes'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'content', 'data', 'editor-layouts'), { recursive: true });

    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body><script type="module" src="./FTEngine/physics/index.js"></script></body></html>');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'physics', 'index.js'), 'export const PHASE_H3 = true;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'physics', 'RagdollController.js'), 'export const RAGDOLL_13 = true;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'ft-editor', 'PhysicsDebugOverlayPanel.js'), 'export const devOnly = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'content', 'data', 'scenes', 's1.scene.json'), '{"sceneId":"s1"}\n');
    fs.writeFileSync(path.join(srcRoot, 'content', 'data', 'editor-layouts', 'human.layout.json'), '{"preset":"human"}\n');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'phase-h3-strip-audit',
        productName: 'Phase H3 Release',
        appIdentifier: 'com.feitu.phaseh3',
        version: '0.0.1.31',
        semverVersion: '0.0.31',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'content', 'FTEngine'],
      },
    });
    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    const errCount = audit.issues.filter((i) => i.severity === 'ERROR').length;
    assert.equal(audit.passed, true, `正式包审计失败: ${JSON.stringify(audit.issues)}`);
    assert.equal(errCount, 0);
    assert.equal(fs.readFileSync(path.join(outRoot, 'FTEngine', 'physics', 'RagdollController.js'), 'utf8').includes('RAGDOLL_13'), true);
    assert.throws(() => fs.readFileSync(path.join(outRoot, 'FTEngine', 'ft-editor', 'PhysicsDebugOverlayPanel.js')));
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins', 'rapier3d')), false, '未启用插件项目正式包中 Plugins/rapier3d 增量应严格为 0 KB');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
