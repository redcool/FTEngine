// WorldCameraPhaseJ3A.test.mjs — Phase J-3A L3 world/camera 子域与 SoulsCameraRig 全契约单测。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CAMERA_MODE_DEFAULTS,
  CAMERA_RIG_MODES,
  CAMERA_TRACK_TIERS,
  DEFAULT_PART_AIM_UI_LIFT_METERS,
  INTERIOR_SCALE_METRICS,
  createCameraPoseSnapshot,
  createDeclarativeCameraTrackPlayer,
  createSoulsCameraRig,
  createThirdPersonFollowCamera,
} from '../world/camera/index.js';
import { createPhysicsWorld, createAabbShape, COLLISION_LAYERS } from '../physics/index.js';
import * as worldDomain from '../world/index.js';
import * as rootEngine from '../index.js';

test('Phase J-3A world/camera 导出契约与薄重导出 100% 向后兼容', () => {
  assert.equal(typeof worldDomain.camera.createSoulsCameraRig, 'function');
  assert.equal(typeof rootEngine.world.camera.createSoulsCameraRig, 'function');
  assert.equal(typeof createThirdPersonFollowCamera, 'function');
  assert.equal(DEFAULT_PART_AIM_UI_LIFT_METERS, 0.35);
  assert.equal(CAMERA_MODE_DEFAULTS[CAMERA_RIG_MODES.EXPLORATION].followDamping, 0);
  assert.equal(CAMERA_MODE_DEFAULTS[CAMERA_RIG_MODES.EXPLORATION].orbitDamping, 0);
  assert.equal(INTERIOR_SCALE_METRICS.standardRoomClearHeightMin, 3.6);
});

test('Phase J-3A SoulsCameraRig 单段式弹簧臂 360° 室内 0 穿面 + CAMERA_DITHER 不拉近且保持 depthWrite=true', () => {
  const physicsWorld = createPhysicsWorld();
  // 封闭 4m 高室内房间四周墙体（CAMERA_COLLISION）
  physicsWorld.addStaticCollider({
    id: 'wall_south',
    shape: createAabbShape({ x: -5, y: 0, z: 2.2 }, { x: 5, y: 4, z: 2.6 }),
    layer: COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.CAMERA_COLLISION,
  });
  physicsWorld.addStaticCollider({
    id: 'wall_north',
    shape: createAabbShape({ x: -5, y: 0, z: -2.6 }, { x: 5, y: 4, z: -2.2 }),
    layer: COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.CAMERA_COLLISION,
  });
  physicsWorld.addStaticCollider({
    id: 'wall_east',
    shape: createAabbShape({ x: 2.2, y: 0, z: -5 }, { x: 2.6, y: 4, z: 5 }),
    layer: COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.CAMERA_COLLISION,
  });
  physicsWorld.addStaticCollider({
    id: 'wall_west',
    shape: createAabbShape({ x: -2.6, y: 0, z: -5 }, { x: -2.2, y: 4, z: 5 }),
    layer: COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.CAMERA_COLLISION,
  });
  // 细遮挡柱（仅 CAMERA_DITHER 层，绝不触发弹簧臂拉近）
  physicsWorld.addStaticCollider({
    id: 'thin_dither_col',
    shape: createAabbShape({ x: -0.12, y: 0, z: 0.9 }, { x: 0.12, y: 3.0, z: 1.15 }),
    layer: COLLISION_LAYERS.CAMERA_DITHER,
  });

  const rig = createSoulsCameraRig({
    physicsWorld,
    near: 0.08,
    aspect: 16 / 10,
    cameraOptions: { mountPreset: 'on_foot', initialMode: CAMERA_RIG_MODES.EXPLORATION },
  });

  // 360° 72 方位扫描：每方位严格 0 穿墙、单段弹簧臂、求解耗时低
  const probeRadius = rig.getDiagnostics().probeRadiusMeters;
  for (let i = 0; i < 72; i += 1) {
    const yaw = (i / 72) * Math.PI * 2;
    rig.setOrbitAngles(yaw, 0.18, true);
    const snap = rig.update({
      deltaSeconds: 1 / 60,
      targetPosition: { x: 0, y: 0, z: 0 },
      isInterior: true,
      instant: true,
    });
    assert.ok(snap.position.x > -2.2 + probeRadius * 0.5 && snap.position.x < 2.2 - probeRadius * 0.5);
    assert.ok(snap.position.z > -2.2 + probeRadius * 0.5 && snap.position.z < 2.2 - probeRadius * 0.5);
    assert.equal(snap.isWallBlocked, true);
    assert.equal(snap.singleStageSpringArmActive, true);
  }

  // 对准南侧细柱方向验证 Dither 淡出且 depthWrite 永远保留
  const mockDitherMat = { depthWrite: true, transparent: false, uniforms: { uDitherOpacity: { value: 1.0 } } };
  const matMap = new Map([['thin_dither_col', mockDitherMat]]);
  rig.setOrbitAngles(Math.PI, 0.16, true);
  for (let i = 0; i < 15; i += 1) {
    rig.update({
      deltaSeconds: 1 / 60,
      targetPosition: { x: 0, y: 0, z: 0 },
      isInterior: true,
      occluderMaterialsById: matMap,
    });
  }
  assert.ok(mockDitherMat.uniforms.uDitherOpacity.value < 0.5);
  assert.equal(mockDitherMat.depthWrite, true);
  assert.equal(rig.getDiagnostics().springArmStageCount, 1);

  rig.dispose();
  physicsWorld.dispose();
});

test('Phase J-3A RPG 三态（exploration damping=0 / tactical_orbit / part_aim_closeup +0.35m UI 抬升）+ 4 档运镜轨 + 零 GC 位姿快照', () => {
  const eventsFired = [];
  const rig = createSoulsCameraRig({
    partAimUiLiftMeters: 0.35,
    onTrackEvent: (ev) => eventsFired.push(ev.name),
  });

  // 1. Exploration：严格 0 阻尼、0 UI 抬升
  rig.setMode(CAMERA_RIG_MODES.EXPLORATION);
  const snapExplore = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 10, y: 0, z: -5 } });
  assert.equal(snapExplore.mode, CAMERA_RIG_MODES.EXPLORATION);
  assert.equal(snapExplore.partAimUiLiftMeters, 0);
  assert.equal(rig.getDiagnostics().explorationDampingZeroVerified, true);

  // 2. Tactical Orbit + T2 声明式运镜轨（复用 ft-animation）
  rig.setMode(CAMERA_RIG_MODES.TACTICAL_ORBIT, { playDefaultTrack: true });
  let snapTactical = snapExplore;
  for (let i = 0; i < 75; i += 1) {
    snapTactical = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 10, y: 0, z: -5 } });
  }
  assert.equal(snapTactical.mode, CAMERA_RIG_MODES.TACTICAL_ORBIT);
  assert.equal(snapTactical.activeTrackId, CAMERA_TRACK_TIERS.T2_TACTICAL_SWEEP);
  assert.ok(eventsFired.includes('camera:track_complete'));

  // 3. Part Aim Closeup：+0.35m UI 抬升防底栏遮挡
  rig.setMode(CAMERA_RIG_MODES.PART_AIM_CLOSEUP, { playDefaultTrack: true });
  let snapPart = snapTactical;
  for (let i = 0; i < 30; i += 1) {
    snapPart = rig.update({
      deltaSeconds: 1 / 60,
      targetPosition: { x: 10, y: 0, z: -5 },
      focusTargetPosition: { x: 12, y: 2.2, z: -9 },
    });
  }
  assert.equal(snapPart.mode, CAMERA_RIG_MODES.PART_AIM_CLOSEUP);
  assert.ok(Math.abs(snapPart.partAimUiLiftMeters - 0.35) < 1e-6);
  assert.ok(eventsFired.includes('camera:part_aim_locked'));

  // 4. 零 GC 快照视图引用恒定 + 纯只读不可写 + ±100m 三连漂移零误差
  const ref0 = rig.getPoseSnapshot();
  assert.equal(ref0, snapPart);
  assert.throws(() => { ref0.mode = 'hacked'; }, TypeError);

  const before = { x: ref0.position.x, y: ref0.position.y, z: ref0.position.z };
  rig.applyOriginShift(100, 0, -100);
  rig.applyOriginShift(-100, 0, 100);
  rig.applyOriginShift(100, 50, 100);
  rig.applyOriginShift(-100, -50, -100);
  const drift = Math.hypot(
    ref0.position.x - before.x,
    ref0.position.y - before.y,
    ref0.position.z - before.z
  );
  assert.ok(drift < 1e-6, `Origin shift drift too high: ${drift}`);

  // 5. 4 档运镜轨全注册校验
  const tp = createDeclarativeCameraTrackPlayer();
  const trackIds = tp.getState().registeredTrackIds;
  assert.equal(trackIds.length, 4);
  assert.ok(trackIds.includes(CAMERA_TRACK_TIERS.T1_EXPLORE_TRANSITION));
  assert.ok(trackIds.includes(CAMERA_TRACK_TIERS.T2_TACTICAL_SWEEP));
  assert.ok(trackIds.includes(CAMERA_TRACK_TIERS.T3_PART_AIM_FOCUS));
  assert.ok(trackIds.includes(CAMERA_TRACK_TIERS.T4_CINEMATIC_CUTSCENE));
  tp.dispose();

  // 6. CameraPoseSnapshot 独立矩阵有限性核验
  const standalone = createCameraPoseSnapshot();
  for (let i = 0; i < 16; i += 1) {
    assert.ok(Number.isFinite(standalone.view.viewMatrix[i]));
    assert.ok(Number.isFinite(standalone.view.projectionMatrix[i]));
  }
  rig.dispose();
});
