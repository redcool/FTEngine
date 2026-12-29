// PhaseM2SphericalCameraRig.test.mjs — 决策 #70 Phase M2（FTEngine v0.5.1.0）TC-CAM-01~08 与 R1~R8 健壮度全覆盖单测。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import { createAabbShape } from '@ft/common/physics-core/CollisionShapes.js';
import { createPhysicsWorld } from '../physics/PhysicsWorld.js';
import {
  ACTION_MODIFIER_KINDS,
  CAMERA_DEBUG_COMMANDS,
  CAMERA_INPUT_DEFAULTS,
  CAMERA_INPUT_MODES,
  CAMERA_RIG_MODES,
  LOCK_ON_DEFAULTS,
  classifyCameraColliderRole,
  createSoulsCameraRig,
  evaluateGamepadStickCurveInto,
} from '../world/camera/index.js';
import { scanCrossRepoSourceCopies } from '../../FTCommonTools/qa-automation-toolkit/SourceCopyGuard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('TC-CAM-01: 4.1 实墙 vs 4.2 细栏杆/细柱分流（<=0.30m 绝不缩臂、RPG 0.36m 外墙严格阻塞、depthWrite=true）', () => {
  const world = createPhysicsWorld();
  // 连续细栏杆柱（0.12m 细杆，故意放在 CAMERA_COLLISION 层检验自动分流护栏）
  for (let i = 0; i < 4; i += 1) {
    world.addStaticCollider({
      id: `railing_post_${i}`,
      shape: createAabbShape({ x: -0.06, y: 0, z: 1.5 + i * 0.7 }, { x: 0.06, y: 1.25, z: 1.62 + i * 0.7 }),
      layer: COLLISION_LAYERS.CAMERA_COLLISION,
    });
  }
  // 细横栏杆（高 0.10m x 宽 0.08m，位于相机→角色胸肩视线高度 y=1.45..1.55m）
  world.addStaticCollider({
    id: 'railing_bar',
    shape: createAabbShape({ x: -2.0, y: 1.45, z: 2.0 }, { x: 2.0, y: 1.55, z: 2.08 }),
    layer: COLLISION_LAYERS.CAMERA_COLLISION,
  });
  // RPG 0.36m 薄建筑外墙（显式 isStructuralWall: true，严格归 4.1 实墙）
  const rpgWall = world.addStaticCollider({
    id: 'rpg_exterior_wall_36cm',
    shape: createAabbShape({ x: -4.0, y: 0, z: -2.36 }, { x: 4.0, y: 3.6, z: -2.0 }),
    layer: COLLISION_LAYERS.CAMERA_COLLISION,
    userData: { isStructuralWall: true },
  });
  assert.equal(classifyCameraColliderRole(rpgWall), 'collision');
  assert.equal(classifyCameraColliderRole(world.getStaticCollider('railing_post_0')), 'dither');
  assert.equal(classifyCameraColliderRole(world.getStaticCollider('railing_bar')), 'dither');

  const rig = createSoulsCameraRig({ physicsWorld: world });
  rig.setDesiredDistance(5.2);
  // ThirdPersonFollowCamera 约定 yaw=PI 面向 -Z、相机臂伸向 +Z（穿过全部细栏杆）
  rig.setOrbitAngles(Math.PI, 0.12, true);

  const ditherMats = new Map([
    ['railing_post_0', { depthWrite: true, transparent: false, userData: { ditherScreenDoor: true }, uniforms: { uDitherOpacity: { value: 1.0 } } }],
    ['railing_bar', { depthWrite: true, transparent: false, userData: { ditherScreenDoor: true }, uniforms: { uDitherOpacity: { value: 1.0 } } }],
  ]);

  let minDist = Infinity;
  let maxDist = -Infinity;
  for (let i = 0; i < 30; i += 1) {
    const snap = rig.update({
      deltaSeconds: 1 / 60,
      targetPosition: { x: (i - 15) * 0.05, y: 0, z: 0 },
      occluderMaterialsById: ditherMats,
    });
    minDist = Math.min(minDist, snap.currentDistance);
    maxDist = Math.max(maxDist, snap.currentDistance);
  }
  assert.ok(maxDist - minDist <= 0.10, `跑过细栏杆臂长变动应 <=0.10m，实测 ${(maxDist - minDist).toFixed(4)}m`);
  assert.ok(minDist >= 5.05, `细栏杆绝不应触发缩臂，实测 minDist=${minDist}`);
  assert.ok(ditherMats.get('railing_bar').uniforms.uDitherOpacity.value < 0.75, '细栏杆应进入 4.2 屏门透明');
  assert.equal(ditherMats.get('railing_bar').depthWrite, true);
  assert.equal(ditherMats.get('railing_bar').transparent, false);

  // 转向 yaw=0（面向 +Z、相机臂伸向 -Z 撞向 RPG 0.36m 外墙）：严格归 4.1 阻塞，相机不得穿透 z = -2.0
  rig.setOrbitAngles(0, 0.12, true);
  const wallSnap = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, instant: true });
  assert.equal(wallSnap.isWallBlocked, true);
  assert.ok(wallSnap.position.z > -2.0, `RPG 0.36m 外墙必须阻塞相机，实得 z=${wallSnap.position.z}`);

  rig.dispose();
  world.dispose();
});

test('TC-CAM-02: 门口 ±0.3m 来回踱步 10 秒零抽搐（Chatter Lock + 0.24s 迟滞 + <=5.0m/s 滑回 + 走 >=0.75m 释放）', () => {
  const world = createPhysicsWorld();
  // 左右门垛形成窄门洞（门宽 1.6m，门框位于 x=±0.8m，z=1.5..2.1m）
  world.addStaticCollider({
    id: 'door_left_jamb',
    shape: createAabbShape({ x: -5.0, y: 0, z: 1.5 }, { x: -0.8, y: 3.5, z: 2.1 }),
    layer: COLLISION_LAYERS.CAMERA_COLLISION,
    userData: { isStructuralWall: true },
  });
  world.addStaticCollider({
    id: 'door_right_jamb',
    shape: createAabbShape({ x: 0.8, y: 0, z: 1.5 }, { x: 5.0, y: 3.5, z: 2.1 }),
    layer: COLLISION_LAYERS.CAMERA_COLLISION,
    userData: { isStructuralWall: true },
  });

  const rig = createSoulsCameraRig({ physicsWorld: world });
  rig.setDesiredDistance(5.0);
  // yaw=PI 时相机臂伸向 +Z（穿越门洞 z=1.5..2.1）
  rig.setOrbitAngles(Math.PI, 0.15, true);
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, instant: true });

  let maxRecoverySpeed = 0;
  let chatterLockedObserved = false;
  let violentSlams = 0;
  let prevDist = rig.getPoseSnapshot().currentDistance;

  // 在门框边缘 x = 0.85 ± 0.3m 来回踱步 10 秒（600 帧）
  for (let f = 0; f < 600; f += 1) {
    const t = f / 60;
    const x = 0.85 + Math.sin(t * Math.PI * 2.2) * 0.30;
    const snap = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x, y: 0, z: 0 } });
    const diag = rig.getDiagnostics();
    if (diag.chatterLocked) chatterLockedObserved = true;
    if (diag.glideVelocityMps > maxRecoverySpeed) maxRecoverySpeed = diag.glideVelocityMps;
    if (f > 120 && snap.currentDistance - prevDist > 0.20) violentSlams += 1;
    prevDist = snap.currentDistance;
  }

  assert.equal(chatterLockedObserved, true, '门口频繁缩伸翻转必须触发 Chatter Lock 稳压窗');
  assert.ok(maxRecoverySpeed <= 5.05, `离障回伸速度必须 <=5.0 m/s，实测 ${maxRecoverySpeed.toFixed(3)} m/s`);
  assert.equal(violentSlams, 0, '门口往复稳态期严禁出现单帧暴力弹射抽搐');

  // 走出门框 >=0.75m（移至门洞正中开阔处 x=0.0），验证 Chatter Lock 自动释放并温和滑回 5.0m
  for (let f = 0; f < 120; f += 1) {
    rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0.0, y: 0, z: -2.0 } });
    assert.ok(rig.getDiagnostics().glideVelocityMps <= 5.05);
  }
  assert.equal(rig.getDiagnostics().chatterLocked, false, '走出门框 >=0.75m 后应释放 Chatter Lock');
  assert.ok(rig.getPoseSnapshot().currentDistance >= 4.9, '离障后应温和滑回理想臂长');

  rig.dispose();
  world.dispose();
});

test('TC-CAM-03: 360° 贴墙 / 低矮天花板贴顶滑移 / 仰视地面底线严格 0 穿面', () => {
  const world = createPhysicsWorld();
  world.addStaticCollider({ id: 'room_n', shape: createAabbShape({ x: -3, y: 0, z: -2.5 }, { x: 3, y: 2.8, z: -2.1 }), layer: COLLISION_LAYERS.CAMERA_COLLISION, userData: { isStructuralWall: true } });
  world.addStaticCollider({ id: 'room_s', shape: createAabbShape({ x: -3, y: 0, z: 2.1 }, { x: 3, y: 2.8, z: 2.5 }), layer: COLLISION_LAYERS.CAMERA_COLLISION, userData: { isStructuralWall: true } });
  world.addStaticCollider({ id: 'room_e', shape: createAabbShape({ x: 2.1, y: 0, z: -3 }, { x: 2.5, y: 2.8, z: 3 }), layer: COLLISION_LAYERS.CAMERA_COLLISION, userData: { isStructuralWall: true } });
  world.addStaticCollider({ id: 'room_w', shape: createAabbShape({ x: -2.5, y: 0, z: -3 }, { x: -2.1, y: 2.8, z: 3 }), layer: COLLISION_LAYERS.CAMERA_COLLISION, userData: { isStructuralWall: true } });
  world.addStaticCollider({ id: 'room_ceil', shape: createAabbShape({ x: -3, y: 2.7, z: -3 }, { x: 3, y: 3.1, z: 3 }), layer: COLLISION_LAYERS.CAMERA_COLLISION, userData: { isStructuralWall: true } });

  const rig = createSoulsCameraRig({
    physicsWorld: world,
    groundHeightSampler: () => 0.0,
    minGroundClearanceMeters: 0.32,
    ceilingHeightMeters: 2.7,
  });

  const r = rig.components.sphereCollider.radiusMeters;
  assert.ok(r >= 0.24 && r <= 0.28, `物理外球半径须落在 [0.24, 0.28]m，实得 ${r}`);

  for (let i = 0; i < 72; i += 1) {
    const yaw = (i / 72) * Math.PI * 2;
    const pitch = i % 2 === 0 ? 0.65 : -0.45; // 交替强俯视顶板与强仰视地面
    rig.setOrbitAngles(yaw, pitch, true);
    const snap = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, isInterior: true, instant: true });
    assert.ok(snap.position.x > -2.1 + r * 0.5 && snap.position.x < 2.1 - r * 0.5);
    assert.ok(snap.position.z > -2.1 + r * 0.5 && snap.position.z < 2.1 - r * 0.5);
    assert.ok(snap.position.y < 2.7 - r * 0.5, `低矮屋顶绝不可推出天花板，y=${snap.position.y}`);
    assert.ok(snap.position.y >= 0.32 - 1e-5, `仰视绝不可穿地，y=${snap.position.y}`);
  }
  rig.dispose();
  world.dispose();
});

test('TC-CAM-04: 自由态 0 多余强制自动化 + PC 双模防尖峰 + 手柄死区曲线 + 主动回正可打断 + 4 轮销毁 0 泄漏', () => {
  // 1. 自由态横移/上坡/静止 180 帧：yaw & pitch 严格 0 漂移
  const rig = createSoulsCameraRig();
  rig.setOrbitAngles(0.75, 0.26, true);
  const s0 = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, instant: true });
  const initFwdX = s0.forwardXZ.x;
  const initFwdZ = s0.forwardXZ.z;
  for (let i = 1; i <= 180; i += 1) {
    const snap = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: i * 0.08, y: i * 0.015, z: -i * 0.03 } });
    assert.ok(Math.hypot(snap.forwardXZ.x - initFwdX, snap.forwardXZ.z - initFwdZ) < 1e-5, '自由态严禁任何自动转镜');
  }

  // 2. PointerLock 首帧忽略 + maxMouseDeltaPx=120 尖峰截断
  rig.setInputMode(CAMERA_INPUT_MODES.POINTER_LOCK);
  assert.equal(rig.feedMouseDeltaPixels(900, 900, { isPointerLock: true }), false);
  assert.equal(rig.feedMouseDeltaPixels(600, 0, { isPointerLock: true }), true);
  const inpOut = rig.components.inputFeel.consumeFrameInput(1 / 60);
  assert.ok(Math.abs(inpOut.deltaYawRad) <= 120 * CAMERA_INPUT_DEFAULTS.mouseSensitivityRadPerPx + 1e-6);

  // 3. 手柄径向死区 0.12 + 幂次曲线 1.65（松手 0 惯性）
  const stick = { x: 0, y: 0 };
  evaluateGamepadStickCurveInto(0.08, 0.06, 0.12, 1.65, stick);
  assert.equal(stick.x, 0);
  assert.equal(stick.y, 0);
  evaluateGamepadStickCurveInto(0.56, 0, 0.12, 1.65, stick);
  assert.ok(stick.x > 0 && stick.x < 0.56);

  // 4. 主动 R3/C 回正 ~0.22s，且手动输入当帧立刻打断
  rig.requestActiveRecenter(Math.PI);
  rig.update({ deltaSeconds: 0.06, targetPosition: { x: 0, y: 0, z: 0 } });
  assert.equal(rig.components.inputFeel.getDiagnostics().recenterActive, true);
  rig.feedMouseDeltaPixels(15, 0);
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 } });
  assert.equal(rig.components.inputFeel.getDiagnostics().recenterActive, false);
  rig.dispose();

  // 5. 4 轮创建/挂载 DOM 监听/销毁严格 0 监听泄漏
  const listeners = new Map();
  const mockDom = {
    addEventListener(type, fn) { listeners.set(type, (listeners.get(type) || 0) + 1); },
    removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) || 0) - 1); },
    ownerDocument: { defaultView: { addEventListener(t) { listeners.set(`w:${t}`, (listeners.get(`w:${t}`) || 0) + 1); }, removeEventListener(t) { listeners.set(`w:${t}`, (listeners.get(`w:${t}`) || 0) - 1); } } },
  };
  for (let round = 0; round < 4; round += 1) {
    const r = createSoulsCameraRig();
    r.attachDomInput(mockDom);
    r.dispose();
  }
  for (const [k, count] of listeners.entries()) {
    assert.equal(count, 0, `监听 ${k} 泄漏 count=${count}`);
  }
});

test('TC-CAM-05: 锁怪 1-2 连线 + 小怪贴身 & 4m Boss 贴身（横屏+竖屏 Y>=-0.55）双人 100% 落入安全框且不戳地', () => {
  const world = createPhysicsWorld();
  const smallMob = { id: 'mob_small', position: { x: 0, y: 0, z: -2.4 }, boundsHeightMeters: 1.1, alive: true };
  const tallBoss = { id: 'boss_4m', position: { x: 0, y: 0, z: -3.2 }, boundsHeightMeters: 4.0, isBoss: true, alive: true };

  // 横屏 16:10 + 竖屏 390/844 双视口验证
  for (const [label, aspect] of [['landscape', 16 / 10], ['portrait', 390 / 844]]) {
    for (const enemy of [smallMob, tallBoss]) {
      const rig = createSoulsCameraRig({
        physicsWorld: world,
        aspect,
        groundHeightSampler: () => 0.0,
        minGroundClearanceMeters: 0.32,
      });
      rig.setOrbitAngles(Math.PI, 0.22, true); // 面向 -Z 怪物所在方向
      rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, instant: true });
      const locked = rig.acquireLockOn([enemy]);
      assert.equal(locked?.id, enemy.id);
      const snap = rig.update({
        deltaSeconds: 1 / 60,
        targetPosition: { x: 0, y: 0, z: 0 },
        lockOnCandidates: [enemy],
        instant: true,
      });
      const tel = rig.getCameraTelemetry();
      assert.equal(tel.lockOnActive, true);
      assert.equal(tel.lockOnBothInSafeBox, true, `${label} ${enemy.id} 必须双人稳留安全框: p=(${tel.lockOnPlayerNdcX.toFixed(2)},${tel.lockOnPlayerNdcY.toFixed(2)}) t=(${tel.lockOnTargetNdcX.toFixed(2)},${tel.lockOnTargetNdcY.toFixed(2)})`);
      if (aspect < 0.85) {
        assert.ok(tel.lockOnPlayerNdcY >= -0.55 && tel.lockOnTargetNdcY >= -0.55, '竖屏安全框 Y 须 >= -0.55');
      }
      assert.ok(snap.position.y >= 0.32, `${label} ${enemy.id} 相机绝不可戳入地底`);
      rig.dispose();
    }
  }
  world.dispose();
});

test('TC-CAM-06: 极近奇点 <0.85m 进 / >1.15m 出滞回死区防 180° 暴转 + lockOnPitchPeekRad 默认 0 可配 + 机甲 2.25m 枢轴', () => {
  const rig = createSoulsCameraRig({ targetPipelineOptions: { mechPivotHeight: 2.25 } });
  assert.equal(rig.components.targetPipeline.lockOnPitchPeekRad, LOCK_ON_DEFAULTS.defaultLockOnPitchPeekRad);
  assert.equal(rig.setLockOnPitchPeek(0.12), 0.12);

  const boss = { id: 'boss_close', position: { x: 0, y: 0, z: -2.0 }, boundsHeightMeters: 3.6, isBoss: true, alive: true };
  rig.setOrbitAngles(Math.PI, 0.22, true);
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, instant: true });
  rig.acquireLockOn([boss]);
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, lockOnCandidates: [boss], instant: true });
  const yawBeforeUnderfoot = rig.components.targetPipeline._lockedLineYawRad;

  // 钻入怪脚下 0.45m (< 0.85m) 并左右横穿：必须冻结水平角禁止 180° 暴转
  boss.position.z = -0.45;
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, lockOnCandidates: [boss] });
  assert.equal(rig.components.targetPipeline.singularityFrozen, true);

  boss.position.x = 0.35; boss.position.z = 0.35; // 跨过怪中心（距 0.49m）
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, lockOnCandidates: [boss] });
  assert.equal(rig.components.targetPipeline.singularityFrozen, true);
  assert.ok(Math.abs(rig.components.targetPipeline._lockedLineYawRad - yawBeforeUnderfoot) < 1e-5, '奇点死区内水平连线角必须冻结');

  // 处于迟滞带 1.00m（0.85 < 1.00 < 1.15）：仍保持冻结不抖动
  boss.position.x = 0; boss.position.z = -1.00;
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, lockOnCandidates: [boss] });
  assert.equal(rig.components.targetPipeline.singularityFrozen, true);

  // 拉开至 1.30m (> 1.15m)：解除冻结恢复追踪
  boss.position.z = -1.30;
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, lockOnCandidates: [boss] });
  assert.equal(rig.components.targetPipeline.singularityFrozen, false);

  // 机甲胸肩枢轴 2.25m 平滑插值
  rig.setMountState('mech');
  for (let i = 0; i < 40; i += 1) rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 } });
  assert.ok(Math.abs(rig.components.targetPipeline.getDiagnostics().currentPivotHeight - 2.25) < 0.05);
  rig.dispose();
});

test('TC-CAM-07: 实墙 LOS 禁盲锁 + 柱子 1.2s 不断锁 + 24/28m & 32/38m + 0.20s 切靶 + 手动解锁不甩镜 + 死亡 0.30s 滞留', () => {
  const world = createPhysicsWorld();
  world.addStaticCollider({
    id: 'solid_blocker',
    shape: createAabbShape({ x: -1.5, y: 0, z: -4.4 }, { x: 1.5, y: 3.5, z: -3.8 }),
    layer: COLLISION_LAYERS.CAMERA_COLLISION,
    userData: { isStructuralWall: true },
  });
  const rig = createSoulsCameraRig({ physicsWorld: world });
  rig.setOrbitAngles(Math.PI, 0.20, true); // 面向 -Z 敌人区
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, instant: true });

  // 1. 墙后目标严禁盲锁
  const hiddenMob = { id: 'behind_wall', position: { x: 0, y: 0, z: -7.0 }, boundsHeightMeters: 1.8, alive: true };
  assert.equal(rig.acquireLockOn([hiddenMob]), null, '4.1 实墙后严禁隔墙盲锁');

  // 2. 28.6m 处普通怪超 24m 锁不上，28.6m 处 Boss (<32m) 且视线避开墙柱可锁
  const farMob = { id: 'far_mob', position: { x: 12, y: 0, z: -26 }, boundsHeightMeters: 1.8, alive: true };
  const farBoss = { id: 'far_boss', position: { x: 12, y: 0, z: -26 }, boundsHeightMeters: 4.0, isBoss: true, alive: true };
  assert.equal(rig.acquireLockOn([farMob]), null);
  assert.equal(rig.acquireLockOn([farBoss])?.id, 'far_boss');
  rig.releaseLockOn('manual');

  // 3. 左右切靶 + 0.20s 防连跳冷却（在开阔东区避开 solid_blocker）
  const leftMob = { id: 'mob_L', position: { x: 4.0, y: 0, z: -6.0 }, boundsHeightMeters: 1.8, alive: true };
  const midMob = { id: 'mob_M', position: { x: 8.0, y: 0, z: -6.0 }, boundsHeightMeters: 1.8, alive: true };
  const rightMob = { id: 'mob_R', position: { x: 12.0, y: 0, z: -6.0 }, boundsHeightMeters: 1.8, alive: true };
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 12.0, y: 0, z: 0 }, instant: true });
  rig.acquireLockOn([leftMob, midMob, rightMob]);
  assert.equal(rig.components.targetPipeline.lockedTargetId, 'mob_R');
  const switched = rig.switchLockOnTarget(-1, [leftMob, midMob, rightMob]);
  assert.equal(switched?.id, 'mob_M');
  assert.equal(rig.switchLockOnTarget(-1, [leftMob, midMob, rightMob]), null, '0.20s 冷却内禁止连跳');
  for (let i = 0; i < 15; i += 1) rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 12.0, y: 0, z: 0 }, lockOnCandidates: [leftMob, midMob, rightMob] });
  assert.equal(rig.switchLockOnTarget(-1, [leftMob, midMob, rightMob])?.id, 'mob_L');

  // 4. 手动解锁原地保留当前朝向绝不甩镜
  const snapBeforeUnlock = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 12.0, y: 0, z: 0 }, lockOnCandidates: [leftMob] });
  const fwdBeforeX = snapBeforeUnlock.forwardXZ.x;
  const fwdBeforeZ = snapBeforeUnlock.forwardXZ.z;
  rig.releaseLockOn('manual');
  const snapAfterUnlock = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 12.0, y: 0, z: 0 }, lockOnCandidates: [leftMob] });
  const cosDiff = fwdBeforeX * snapAfterUnlock.forwardXZ.x + fwdBeforeZ * snapAfterUnlock.forwardXZ.z;
  assert.ok(cosDiff > 0.98, `手动解锁必须保留朝向绝不甩回背，cosDiff=${cosDiff}`);

  // 5. 跑过柱子 1.2s 遮挡宽限（0.9s 不断锁，1.3s 释放）
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 12.0, y: 0, z: 0 }, instant: true });
  rig.acquireLockOn([rightMob]);
  rightMob.position.x = 0; rightMob.position.z = -7.0; // 移到 solid_blocker 实墙后
  for (let i = 0; i < 54; i += 1) rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, lockOnCandidates: [rightMob] });
  assert.equal(rig.components.targetPipeline.isLockedOn, true, '遮挡 0.9s (<1.2s) 必须不断锁');
  for (let i = 0; i < 24; i += 1) rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, lockOnCandidates: [rightMob] });
  assert.equal(rig.components.targetPipeline.isLockedOn, false, '遮挡超时 (>1.2s) 应平滑释放');

  // 6. 目标死亡滞留 0.30s
  const dyingMob = { id: 'mob_die', position: { x: 12.0, y: 0, z: -5.0 }, boundsHeightMeters: 1.8, alive: true };
  rig.setOrbitAngles(Math.PI, 0.20, true);
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 12.0, y: 0, z: 0 }, instant: true });
  rig.acquireLockOn([dyingMob]);
  dyingMob.alive = false;
  for (let i = 0; i < 12; i += 1) rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 12.0, y: 0, z: 0 }, lockOnCandidates: [dyingMob] });
  assert.equal(rig.components.targetPipeline.isLockedOn, true, '死亡 0.20s 内滞留');
  for (let i = 0; i < 10; i += 1) rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 12.0, y: 0, z: 0 }, lockOnCandidates: [dyingMob] });
  assert.equal(rig.components.targetPipeline.isLockedOn, false, '死亡 0.30s 后应释放');

  rig.dispose();
  world.dispose();
});

test('TC-CAM-08: Unity SceneGraph SSOT + 调试指令 + 动作修饰 + ±100m 零漂移 + 1,000 帧 <0.12ms + v0.5.1.0 & 0 拷贝', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(/^0\.(?:5\.[1-9]\d*|(?:[6-9]|[1-9]\d+)\.\d+)\.\d+$/.test(pkg.version), `FTEngine 版本应 >= 0.5.1.0，实际 ${pkg.version}`);

  // 健壮度 R1：SourceCopyGuard 严格 0 ERROR / 0 WARNING
  const copyReport = scanCrossRepoSourceCopies(ENGINE_ROOT);
  assert.equal(copyReport.errorCount, 0);
  assert.equal(copyReport.warningCount, 0);

  const world = createPhysicsWorld();
  const rig = createSoulsCameraRig({ physicsWorld: world });
  assert.equal(rig.rigObject.name, 'CameraRigRoot');
  assert.equal(rig.rigObject.components.length, 6);

  // 调试指令契约 cam.DebugSphere / cam.LockOnDebug / cam.DitherDebug
  assert.equal(rig.executeDebugCommand(`${CAMERA_DEBUG_COMMANDS.DEBUG_SPHERE} 1`).enabled, true);
  assert.equal(rig.executeDebugCommand(`${CAMERA_DEBUG_COMMANDS.LOCK_ON_DEBUG} 1`).enabled, true);
  assert.equal(rig.executeDebugCommand(`${CAMERA_DEBUG_COMMANDS.DITHER_DEBUG} 1`).enabled, true);

  // 动作修饰器与防晕安全模式
  rig.setActionState(ACTION_MODIFIER_KINDS.SPRINT);
  for (let i = 0; i < 20; i += 1) rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 } });
  const sprintFov = rig.getPoseSnapshot().fovDegrees;
  rig.setMotionSicknessSafeMode(true);
  for (let i = 0; i < 30; i += 1) rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 } });
  assert.ok(rig.getPoseSnapshot().fovDegrees < sprintFov, '防晕安全模式必须收敛冲刺 FOV');
  rig.setActionState(ACTION_MODIFIER_KINDS.IDLE);

  // ±100m 三连原点漂移误差 <= 1e-6m
  const snapRef = rig.getPoseSnapshot();
  const p0 = { x: snapRef.position.x, y: snapRef.position.y, z: snapRef.position.z };
  rig.applyOriginShift(100, 0, -100);
  rig.applyOriginShift(-100, 0, 100);
  rig.applyOriginShift(100, 25, 100);
  rig.applyOriginShift(-100, -25, -100);
  const drift = Math.hypot(snapRef.position.x - p0.x, snapRef.position.y - p0.y, snapRef.position.z - p0.z);
  assert.ok(drift <= 1e-6, `±100m 原点漂移误差超标: ${drift}`);

  // 稳态 1,000 帧 0 GC 快照引用恒定且单帧平均耗时 < 0.12ms
  const posArg = { x: 0, y: 0, z: 0 };
  const t0 = performance.now();
  for (let i = 0; i < 1000; i += 1) {
    posArg.x = Math.sin(i * 0.01) * 2.0;
    const ref = rig.update({ deltaSeconds: 1 / 60, targetPosition: posArg });
    assert.strictEqual(ref, snapRef);
  }
  const avgMs = (performance.now() - t0) / 1000;
  assert.ok(avgMs < 0.12, `稳态 1,000 帧单帧均值须 <0.12ms，实测 ${avgMs.toFixed(4)}ms`);

  rig.dispose();
  world.dispose();
});
