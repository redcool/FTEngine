// SoulsCameraRig.js — FTEngine v0.5.1.0 Phase M2 Unity 组件化物理球体第三人称摄影机总控门面（<= 430L）。
// 核心架构（DESIGN-ENG-WORLD-CAMERA-002 v2.1 + SPEC-ENG-ROBUSTNESS-001 R1~R8）：
//   1. 挂载于 @ft/common/scene-graph CameraRigRoot(GameObject + Transform SSOT)，零拷贝组合 6 大单一职责组件；
//   2. 统一四目标（1 怪 / 2 角色 / 3 玩家支点 / 4.1 实墙球体滑移 + 4.2 细小物屏门透明），自由态与锁怪共用唯一底层物理管线；
//   3. 100% 向后兼容既有 createSoulsCameraRig、RPG 三态（exploration/tactical_orbit/part_aim_closeup +0.35m）与 4 档运镜轨；
//   4. 稳态 1,000 帧 0 GC、±100m FP64 原点漂移误差 <=1e-6m，原生暴露 FT Statistics 调试指令与真实零空壳遥测。

import { createSceneGraphWorld } from '@ft/common/scene-graph/index.js';
import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';
import {
  CAMERA_MOUNT_PRESETS,
  CAMERA_RIG_MODES,
  applyCharacterFadeOpacity,
  createThirdPersonFollowCamera,
} from '../../animation/character-camera-rig/ThirdPersonFollowCamera.js';
import { applyCameraImpulseToPoseInto, createCameraImpulseOutSlot } from './ImpulseDecayMath.js';
import { CAMERA_TRACK_TIERS, DEFAULT_PART_AIM_UI_LIFT_METERS, createDeclarativeCameraTrackPlayer } from './DeclarativeCameraTrackPlayer.js';
import { CameraComponent } from './CameraComponent.js';
import { CameraSphereColliderComponent } from './CameraSphereColliderComponent.js';
import { CameraTargetPipelineComponent } from './CameraTargetPipelineComponent.js';
import { CameraOcclusionDitherComponent } from './CameraOcclusionDitherComponent.js';
import { CameraInputFeelComponent } from './CameraInputFeelComponent.js';
import { CameraActionModifierComponent } from './CameraActionModifierComponent.js';
import { createCameraDebugVisualizer } from './CameraDebugVisualizer.js';
import { applyTrackOffsetsToArmVectorInto, updateCameraRigTelemetryInPlace, buildSoulsCameraRigDiagnostics } from './CameraRigTelemetryHelper.js';
import { createCameraAxisLagSolver } from './CameraAxisLagMath.js';
import { createCameraModeBlendStack, applyCameraModeOffsetsInto } from './CameraModeBlendStack.js';

function toVec3(v, out) {
  if (Array.isArray(v)) {
    out.x = sanitizeFinite(v[0], 0); out.y = sanitizeFinite(v[1], 0); out.z = sanitizeFinite(v[2], 0);
  } else if (v && typeof v === 'object') {
    out.x = sanitizeFinite(v.x, 0); out.y = sanitizeFinite(v.y, 0); out.z = sanitizeFinite(v.z, 0);
  }
  return out;
}

/**
 * 创建 Unity 风格组件化物理球体第三人称摄影机总控（100% 兼容旧 createSoulsCameraRig 契约）。
 */
export function createSoulsCameraRig({
  physicsWorld = null,
  springArm: externalSpringArm = null,
  ditherController: externalDitherController = null,
  impulseRig: externalImpulseRig = null,
  wallCollisionResolver = null,
  cameraOptions = {},
  springArmOptions = {},
  ditherOptions = {},
  targetPipelineOptions = {},
  inputFeelOptions = {},
  actionModifierOptions = {},
  debugThree = null,
  debugScene = null,
  customTracks = null,
  onTrackEvent = null,
  near = 0.08,
  far = 1500,
  aspect = 16 / 10,
  partAimUiLiftMeters = DEFAULT_PART_AIM_UI_LIFT_METERS,
  groundHeightSampler = null,
  minGroundClearanceMeters = 0.32,
  ceilingHeightMeters = null,
  enableUe5Feel = false, feelPreset = null,
  enableAutoFollowYaw = false, enableAutoRecenter = false,
} = {}) {
  const hasAuthoritativeSphere = Boolean(externalSpringArm || physicsWorld);
  const followCamera = createThirdPersonFollowCamera({ ...cameraOptions, wallCollisionResolver: hasAuthoritativeSphere ? null : wallCollisionResolver });
  const initSnap = followCamera.getSnapshot();

  // Unity 风格 SceneGraphRoot（R4 单一主权）
  const sceneGraphWorld = createSceneGraphWorld({ worldName: 'SoulsCameraRigWorld' });
  const rigObject = sceneGraphWorld.createGameObject({ name: 'CameraRigRoot', tag: 'MainCamera', editorFolderPath: 'World/Camera' });

  const cameraComp = rigObject.addComponent(new CameraComponent({
    fovDegrees: initSnap.currentFovDegrees, near, far, aspect,
    mode: initSnap.mode, mountPreset: initSnap.mountPreset, initialDistance: followCamera.getDesiredDistance(),
  }));
  const sphereColliderComp = rigObject.addComponent(new CameraSphereColliderComponent({
    physicsWorld, nearMeters: near, fovDegrees: initSnap.currentFovDegrees, aspect,
    initialDistanceMeters: followCamera.getDesiredDistance(), minGroundClearanceMeters, ...springArmOptions,
  }));
  const targetPipelineComp = rigObject.addComponent(new CameraTargetPipelineComponent({
    physicsWorld, ...targetPipelineOptions,
  }));
  const occlusionDitherComp = rigObject.addComponent(new CameraOcclusionDitherComponent({
    physicsWorld, ...ditherOptions,
  }));
  const inputFeelComp = rigObject.addComponent(new CameraInputFeelComponent({ enableAutoFollowYaw: enableAutoFollowYaw === true, enableAutoRecenter: enableAutoRecenter === true, ...inputFeelOptions }));
  const actionModifierComp = rigObject.addComponent(new CameraActionModifierComponent({
    impulseRig: externalImpulseRig, ...actionModifierOptions,
  }));

  const ditherAdapter = externalDitherController || {
    update: (args) => occlusionDitherComp.updateOcclusion(args),
    applyDitherOpacityToMaterial: (m, o) => occlusionDitherComp.applyDitherOpacityToMaterial(m, o),
    getEntityOpacity: (id) => occlusionDitherComp.getEntityOpacity(id),
    reset: () => occlusionDitherComp.reset(),
    getDiagnostics: () => occlusionDitherComp.getDiagnostics(),
  };
  const springArmAdapter = externalSpringArm || (physicsWorld ? sphereColliderComp : null);
  const trackPlayer = createDeclarativeCameraTrackPlayer({ customTracks, onTrackEvent });
  const debugVisualizer = createCameraDebugVisualizer({ THREE: debugThree, scene: debugScene });
  let ue5FeelEnabled = Boolean(enableUe5Feel || feelPreset);
  const modeBlendStack = createCameraModeBlendStack(feelPreset ? (typeof feelPreset === 'string' ? { presetId: feelPreset } : { preset: feelPreset }) : {});
  const axisLagSolver = createCameraAxisLagSolver({ ...modeBlendStack.applyPreset(feelPreset || 'tactical_lyra'), enabled: ue5FeelEnabled });
  if (ue5FeelEnabled) sphereColliderComp.setPenetrationResponse(modeBlendStack.out);

  const configuredPartAimLift = Math.max(0, sanitizeFinite(partAimUiLiftMeters, DEFAULT_PART_AIM_UI_LIFT_METERS));
  const defaultGroundSampler = typeof groundHeightSampler === 'function' ? groundHeightSampler : null;
  const groundClearance = Math.max(0.05, sanitizeFinite(minGroundClearanceMeters, 0.32));
  const defaultCeilingHeight = ceilingHeightMeters !== null && ceilingHeightMeters !== undefined && Number.isFinite(Number(ceilingHeightMeters))
    ? Number(ceilingHeightMeters) : null;

  let activeImpulseRig = externalImpulseRig || null, lastFrameCount = 0, disposed = false;
  let currentNear = Math.max(0.01, sanitizeFinite(near, 0.08));
  let currentFar = Math.max(currentNear + 1, sanitizeFinite(far, 1500));
  let currentAspect = clampScalar(sanitizeFinite(aspect, 16 / 10), 0.35, 3.5);

  // 零 GC 预分配复用槽
  const tmpImpulseOut = createCameraImpulseOutSlot();
  const tmpCamUp = { x: 0, y: 1, z: 0 }, tmpShockedCamPos = { x: 0, y: 1.6, z: 5.2 }, tmpShockedLookAt = { x: 0, y: 1.55, z: 0 };
  const tmpShockArmDir = { x: 0, y: 0, z: 1 }, tmpTorso = { x: 0, y: 0, z: 0 }, tmpPivot = { x: 0, y: 0, z: 0 };
  const tmpArmDir = { x: 0, y: 0.25, z: 1 }, tmpCamPos = { x: 0, y: 1.6, z: 5.2 }, tmpLookAt = { x: 0, y: 1.55, z: 0 };
  const tmpFollowPos = { x: 0, y: 0, z: 0 }, tmpFollowAim = { x: 0, y: 0, z: 0 }, tmpFollowTargetState = { position: tmpFollowPos, aimTarget: null };
  const tmpNdcPlayer = { x: 0, y: 0, z: 0, clipW: 1, inFront: true, inSafeBox: true };
  const tmpNdcTarget = { x: 0, y: 0, z: 0, clipW: 1, inFront: true, inSafeBox: true };
  const tmpDebugState = {
    cameraPosition: tmpCamPos, pivotPosition: tmpPivot, safePoint: tmpCamPos, idealPoint: tmpCamPos,
    sphereRadius: sphereColliderComp.radiusMeters, lockOnActive: false, lockOnTargetPoint: null, activeDitherEntities: null,
  };

  function setMode(mode, modeOptions = {}) {
    const opts = modeOptions && typeof modeOptions === 'object' ? modeOptions : {};
    followCamera.setMode(mode, opts);
    const applied = followCamera.getSnapshot().mode;
    if (opts.playDefaultTrack) {
      if (applied === CAMERA_RIG_MODES.TACTICAL_ORBIT) trackPlayer.playTrack(CAMERA_TRACK_TIERS.T2_TACTICAL_SWEEP);
      else if (applied === CAMERA_RIG_MODES.PART_AIM_CLOSEUP) trackPlayer.playTrack(CAMERA_TRACK_TIERS.T3_PART_AIM_FOCUS);
      else trackPlayer.stopTrack();
    }
    return applied;
  }

  function rotateByDelta(deltaYaw, deltaPitch) {
    if (targetPipelineComp.isLockedOn) {
      targetPipelineComp.applyLockOnMicroInput(deltaYaw, deltaPitch);
      return;
    }
    inputFeelComp.cancelRecenter();
    followCamera.rotateByDelta(deltaYaw, deltaPitch);
  }

  function setProjection({ near: n = currentNear, far: f = currentFar, aspect: a = currentAspect } = {}) {
    currentNear = Math.max(0.01, sanitizeFinite(n, currentNear));
    currentFar = Math.max(currentNear + 1, sanitizeFinite(f, currentFar));
    currentAspect = clampScalar(sanitizeFinite(a, currentAspect), 0.35, 3.5);
    cameraComp.setProjection({ near: currentNear, far: currentFar, aspect: currentAspect });
    sphereColliderComp.updateProjectionMetrics({ nearMeters: currentNear, fovDegrees: cameraComp.fovDegrees, aspect: currentAspect });
    if (externalSpringArm && typeof externalSpringArm.updateProjectionMetrics === 'function') {
      externalSpringArm.updateProjectionMetrics({ nearMeters: currentNear, fovDegrees: cameraComp.fovDegrees, aspect: currentAspect });
    }
  }

  function applyOriginShift(dx, dy, dz) {
    sceneGraphWorld.applyOriginShift(dx, dy, dz);
    followCamera.applyOriginShift(dx, dy, dz);
    sphereColliderComp.applyOriginShift(dx, dy, dz);
    axisLagSolver.applyOriginShift(dx, dy, dz);
    if (externalSpringArm && typeof externalSpringArm.applyOriginShift === 'function') externalSpringArm.applyOriginShift(dx, dy, dz);
    cameraComp.applyOriginShift(dx, dy, dz);
    actionModifierComp.applyOriginShift(dx, dy, dz);
    if (activeImpulseRig && typeof activeImpulseRig.applyOriginShift === 'function') activeImpulseRig.applyOriginShift(dx, dy, dz);
  }

  function setFeelPreset(presetOrId) {
    ue5FeelEnabled = true; axisLagSolver.enabled = true;
    const applied = modeBlendStack.applyPreset(presetOrId);
    axisLagSolver.applyPresetParams(applied);
    sphereColliderComp.setPenetrationResponse(applied);
    return applied;
  }
  function setCameraFeelMode(modeId, opts = {}) { ue5FeelEnabled = true; axisLagSolver.enabled = true; return modeBlendStack.setMode(modeId, opts); }
  function resetLagToTarget(pos) { toVec3(pos, tmpFollowPos); return axisLagSolver.resetLagToTarget(tmpFollowPos.x, tmpFollowPos.y, tmpFollowPos.z); }

  function acquireLockOn(candidates) {
    const snap = cameraComp.poseSnapshot;
    return targetPipelineComp.acquireLockOn(candidates, tmpPivot, snap.forwardXZ);
  }

  function releaseLockOn(reason = 'manual') {
    const rel = targetPipelineComp.releaseLockOn(reason);
    // ThirdPersonFollowCamera 的 yaw 定义为 forward=(sin,cos)、armDir=(-sin,-cos)，故须 +PI 对齐零甩镜！
    if (rel) followCamera.setOrbitAngles(rel.yawRad + Math.PI, rel.pitchRad, true);
    return rel;
  }

  function toggleLockOn(candidates, characterBehindYawRad = null) {
    if (targetPipelineComp.isLockedOn) return { action: 'released', detail: releaseLockOn('manual') };
    const acquired = acquireLockOn(candidates);
    if (acquired) return { action: 'acquired', target: acquired };
    if (inputFeelComp.enableAutoRecenter && characterBehindYawRad !== null && characterBehindYawRad !== undefined && Number.isFinite(Number(characterBehindYawRad))) {
      const kin = followCamera.getSnapshot();
      inputFeelComp.requestActiveRecenter(kin.yaw ?? 0, kin.pitch ?? 0.28, Number(characterBehindYawRad));
      return { action: 'recenter', target: null };
    }
    return { action: 'none', target: null };
  }
  function feedLockOnNudgeSwitch(nudgeX, candidates) { return targetPipelineComp.feedLockOnNudgeSwitch(nudgeX, candidates, tmpPivot, cameraComp.poseSnapshot.rightXZ); }

  function switchLockOnTarget(directionSign, candidates) {
    return targetPipelineComp.switchLockOnTarget(directionSign, candidates, tmpPivot, cameraComp.poseSnapshot.rightXZ);
  }

  /**
   * 单帧统一推进：输入 → 4 档运镜轨 → 动作修饰 → 四目标统一解算 → 唯一物理外球体约束 → 4.2 屏门透明 → 零 GC 快照与调试可视化。
   */
  function update({
    deltaSeconds = 1 / 60,
    targetPosition,
    focusTargetPosition = null,
    lockOnCandidates = null,
    autoRelockOnDeath = false,
    customPivotHeight = null,
    isInterior = false,
    instant = false,
    excludeDitherIds = null,
    playerMaterial = null,
    playerRootObject = null,
    occluderMaterialsById = null,
    threeCamera = null,
    groundHeight = null,
    groundHeightSampler: frameGroundSampler = null,
    ceilingHeightMeters: frameCeilingHeight = null,
    cameraFeelMode = null,
  } = {}) {
    if (disposed) return cameraComp.poseSnapshot;
    const tStart = typeof performance !== 'undefined' ? performance.now() : 0;
    lastFrameCount += 1;
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.1);

    // 1. 消费玩家手动输入与显式回正（自由态 0 强制自动化）
    const inp = inputFeelComp.consumeFrameInput(dt);
    if (inp.deltaDistanceMeters !== 0) followCamera.zoomByDelta(inp.deltaDistanceMeters);
    if (inp.manualInputActive) {
      rotateByDelta(inp.deltaYawRad, inp.deltaPitchRad);
    } else if (inp.recenterActive && !targetPipelineComp.isLockedOn) {
      followCamera.setOrbitAngles(inp.recenterYawRad, inp.recenterPitchRad, true);
    }

    // 2. 4 档声明式运镜轨 + 运动学基线（可选 UE5 分轴 Lag，旋转始终 0ms 直通）
    const trackOffsets = trackPlayer.update(dt);
    const trackW = trackPlayer.activeWeight;
    toVec3(targetPosition, tmpFollowPos);
    if (ue5FeelEnabled) {
      const lagPos = axisLagSolver.step(tmpFollowPos.x, tmpFollowPos.y, tmpFollowPos.z, dt, instant);
      tmpFollowPos.x = lagPos.x; tmpFollowPos.y = lagPos.y; tmpFollowPos.z = lagPos.z;
    }
    if (focusTargetPosition) {
      toVec3(focusTargetPosition, tmpFollowAim);
      tmpFollowTargetState.aimTarget = tmpFollowAim;
    } else {
      tmpFollowTargetState.aimTarget = null;
    }
    const kin = followCamera.update(dt, tmpFollowTargetState);
    const activeMode = kin.mode;
    const modePartAimLift = activeMode === CAMERA_RIG_MODES.PART_AIM_CLOSEUP ? configuredPartAimLift : 0.0;
    const effectiveUiLift = Math.max(modePartAimLift, trackOffsets.uiLiftMeters * trackW);

    // 3. 动作修饰器（翻滚防点头/冲刺 FOV/爬梯钳制）
    const mountPresetCfg = CAMERA_MOUNT_PRESETS[kin.mountPreset] || CAMERA_MOUNT_PRESETS.on_foot;
    const hasCustomPivot = customPivotHeight !== null && customPivotHeight !== undefined && Number.isFinite(Number(customPivotHeight));
    const rawBasePivotY = tmpFollowPos.y + (hasCustomPivot ? Number(customPivotHeight) : mountPresetCfg.pivotHeight);
    const actionMod = actionModifierComp.evaluateModifiers({ rawPivotY: rawBasePivotY, deltaSeconds: dt, instant });

    // 4. 四目标统一管线（不锁怪保留 RPG 兼容位姿；锁怪走 1→2 水平连线与双人安全框）
    let dx = kin.cameraPosition.x - kin.lookAtPosition.x;
    let dy = kin.cameraPosition.y - kin.lookAtPosition.y;
    let dz = kin.cameraPosition.z - kin.lookAtPosition.z;
    let baseDist = Math.hypot(dx, dy, dz);
    if (baseDist < 1e-4) { dx = 0; dy = 0.25; dz = 1; baseDist = Math.hypot(dx, dy, dz); }
    const kinYaw = Math.atan2(dx, dz);
    const kinPitch = clampScalar(Math.atan2(dy, Math.max(1e-4, Math.hypot(dx, dz))), actionMod.minPitchRad, actionMod.maxPitchRad);

    const targetState = targetPipelineComp.solveTargets({
      deltaSeconds: dt, playerPosition: tmpFollowPos, mountPreset: kin.mountPreset,
      customPivotHeight, freeYawRad: kinYaw, freePitchRad: kinPitch,
      desiredDistance: baseDist + actionMod.distanceDeltaMeters, fovDegrees: kin.currentFovDegrees + actionMod.fovDeltaDegrees,
      aspect: currentAspect, lockOnCandidates, autoRelockOnDeath, instant,
    });
    if (targetState.unlockEvent && targetState.unlockedHeadingYawRad !== null) {
      // 优雅脱锁原地保留当前朝向，绝不猛甩回背（+PI 对齐 ThirdPersonFollowCamera forward 约定）
      followCamera.setOrbitAngles(targetState.unlockedHeadingYawRad + Math.PI, targetState.unlockedHeadingPitchRad, true);
    }

    tmpTorso.x = tmpFollowPos.x; tmpTorso.y = actionMod.pivotY; tmpTorso.z = tmpFollowPos.z;
    if (targetState.lockOnActive) {
      tmpPivot.x = targetState.pivotPosition.x;
      tmpPivot.y = actionMod.pivotY;
      tmpPivot.z = targetState.pivotPosition.z;
      tmpLookAt.x = targetState.lookAtPosition.x;
      tmpLookAt.y = targetState.lookAtPosition.y + effectiveUiLift + trackOffsets.pivotOffsetY * trackW;
      tmpLookAt.z = targetState.lookAtPosition.z;
      tmpArmDir.x = targetState.armDirection.x;
      tmpArmDir.y = targetState.armDirection.y;
      tmpArmDir.z = targetState.armDirection.z;
      baseDist = targetState.desiredDistance;
    } else {
      tmpLookAt.x = kin.lookAtPosition.x;
      tmpLookAt.y = kin.lookAtPosition.y + effectiveUiLift + trackOffsets.pivotOffsetY * trackW;
      tmpLookAt.z = kin.lookAtPosition.z;
      tmpPivot.x = tmpLookAt.x; tmpPivot.y = tmpLookAt.y; tmpPivot.z = tmpLookAt.z;
      applyTrackOffsetsToArmVectorInto(
        dx, dy, dz, baseDist, trackOffsets.yawOffset * trackW, trackOffsets.pitchOffset * trackW,
        actionMod.minPitchRad, actionMod.maxPitchRad, tmpArmDir,
      );
      baseDist += actionMod.distanceDeltaMeters;
    }

    const feelModeOut = ue5FeelEnabled
      ? modeBlendStack.step({ deltaSeconds: dt, desiredMode: cameraFeelMode, pitchRad: kinPitch, isInterior: Boolean(isInterior), isLockedOn: targetState.lockOnActive, instant })
      : null;
    if (feelModeOut) applyCameraModeOffsetsInto(feelModeOut, tmpArmDir, tmpPivot, tmpLookAt);
    const desiredArmDist = Math.max(0.35, baseDist + trackOffsets.distanceDelta * trackW + (feelModeOut ? feelModeOut.armLengthDeltaMeters : 0));
    const effectiveFov = clampScalar(kin.currentFovDegrees + actionMod.fovDeltaDegrees + trackOffsets.fovDelta * trackW + (feelModeOut ? feelModeOut.fovDeltaDegrees : 0), 24, 95);
    const activeCeilingY = frameCeilingHeight !== null && frameCeilingHeight !== undefined && Number.isFinite(Number(frameCeilingHeight))
      ? Number(frameCeilingHeight) : defaultCeilingHeight;
    const activeGroundSampler = typeof frameGroundSampler === 'function' ? frameGroundSampler : defaultGroundSampler;

    // 5. 唯一权威物理外球体碰撞与切面滑移约束（4.1）
    let resolvedDistance = desiredArmDist;
    let isWallBlocked = Boolean(kin.isWallPullbackActive);
    let sphereRes = null;
    if (springArmAdapter) {
      sphereRes = springArmAdapter.solve({
        torsoAnchor: tmpTorso, pivotPosition: tmpPivot, armDirection: tmpArmDir,
        desiredDistance: desiredArmDist, deltaSeconds: dt, instant,
        ceilingHeightMeters: activeCeilingY, groundHeight, groundHeightSampler: activeGroundSampler,
        orbitYawRad: targetState.resolvedYawRad,
      });
      tmpCamPos.x = sphereRes.cameraPosition.x; tmpCamPos.y = sphereRes.cameraPosition.y; tmpCamPos.z = sphereRes.cameraPosition.z;
      resolvedDistance = sphereRes.currentDistance;
      isWallBlocked = Boolean(sphereRes.blocked);
    } else {
      tmpCamPos.x = tmpPivot.x + tmpArmDir.x * desiredArmDist;
      tmpCamPos.y = tmpPivot.y + tmpArmDir.y * desiredArmDist;
      tmpCamPos.z = tmpPivot.z + tmpArmDir.z * desiredArmDist;
      const explicitG = groundHeight !== null && groundHeight !== undefined && Number.isFinite(Number(groundHeight));
      const gY = explicitG ? Number(groundHeight) : activeGroundSampler ? Number(activeGroundSampler(tmpCamPos.x, tmpCamPos.z)) : NaN;
      if (Number.isFinite(gY) && tmpCamPos.y < gY + groundClearance) {
        tmpCamPos.y = gY + groundClearance;
        resolvedDistance = Math.hypot(tmpCamPos.x - tmpPivot.x, tmpCamPos.y - tmpPivot.y, tmpCamPos.z - tmpPivot.z);
      }
    }

    // 6. 可选 6-DOF 屏震（经物理球体二次夹紧防震穿墙）
    tmpCamUp.x = 0; tmpCamUp.y = 1; tmpCamUp.z = 0;
    if (activeImpulseRig && typeof activeImpulseRig.update === 'function') {
      activeImpulseRig.update(dt, tmpImpulseOut);
      if (!tmpImpulseOut.isSettled) {
        applyCameraImpulseToPoseInto(tmpCamPos, tmpLookAt, tmpImpulseOut, tmpShockedCamPos, tmpShockedLookAt, tmpCamUp);
        if (springArmAdapter && physicsWorld) {
          const sdx = tmpShockedCamPos.x - tmpPivot.x; const sdy = tmpShockedCamPos.y - tmpPivot.y; const sdz = tmpShockedCamPos.z - tmpPivot.z;
          const sDist = Math.hypot(sdx, sdy, sdz);
          if (sDist > 1e-4) {
            tmpShockArmDir.x = sdx / sDist; tmpShockArmDir.y = sdy / sDist; tmpShockArmDir.z = sdz / sDist;
            const cRes = springArmAdapter.solve({ torsoAnchor: tmpTorso, pivotPosition: tmpPivot, armDirection: tmpShockArmDir, desiredDistance: sDist, deltaSeconds: dt, instant: true });
            tmpCamPos.x = cRes.cameraPosition.x; tmpCamPos.y = cRes.cameraPosition.y; tmpCamPos.z = cRes.cameraPosition.z;
            resolvedDistance = cRes.currentDistance;
            if (cRes.blocked) isWallBlocked = true;
          }
        } else {
          tmpCamPos.x = tmpShockedCamPos.x; tmpCamPos.y = tmpShockedCamPos.y; tmpCamPos.z = tmpShockedCamPos.z;
        }
        tmpLookAt.x = tmpShockedLookAt.x; tmpLookAt.y = tmpShockedLookAt.y; tmpLookAt.z = tmpShockedLookAt.z;
      }
    }

    // 7. 4.2 小型物与极近距角色屏门透明（depthWrite=true）
    const ditherRes = ditherAdapter.update({
      cameraPosition: tmpCamPos, pivotPosition: tmpPivot, deltaSeconds: dt,
      excludeIds: excludeDitherIds, extraDitherIds: sphereRes?.skippedThinPropIds || null,
    });
    const resolvedPlayerOpacity = Math.min(kin.playerFadeOpacity, ditherRes.playerOpacity);
    if (playerMaterial) ditherAdapter.applyDitherOpacityToMaterial(playerMaterial, resolvedPlayerOpacity);
    else if (playerRootObject) applyCharacterFadeOpacity(playerRootObject, resolvedPlayerOpacity);
    if (occluderMaterialsById && typeof occluderMaterialsById.forEach === 'function') {
      occluderMaterialsById.forEach((mat, id) => ditherAdapter.applyDitherOpacityToMaterial(mat, ditherAdapter.getEntityOpacity(id)));
    }

    // 8. 计算前/右 XZ 方向并提交零 GC 快照 + 遥测 + 调试可视化
    const lookDx = tmpLookAt.x - tmpCamPos.x;
    const lookDz = tmpLookAt.z - tmpCamPos.z;
    const lookH = Math.hypot(lookDx, lookDz);
    const fwdX = lookH > 0.22 ? lookDx / lookH : kin.forwardDirectionXZ.x;
    const fwdZ = lookH > 0.22 ? lookDz / lookH : kin.forwardDirectionXZ.z;
    const rightX = -fwdZ;
    const rightZ = fwdX;

    const poseView = cameraComp.commitPose({
      posX: tmpCamPos.x, posY: tmpCamPos.y, posZ: tmpCamPos.z,
      targetX: tmpLookAt.x, targetY: tmpLookAt.y, targetZ: tmpLookAt.z,
      upX: tmpCamUp.x, upY: tmpCamUp.y, upZ: tmpCamUp.z,
      forwardX: fwdX, forwardZ: fwdZ, rightX, rightZ,
      fovDegrees: effectiveFov, near: currentNear, far: currentFar, aspect: currentAspect,
      mode: activeMode, mountPreset: kin.mountPreset,
      currentDistance: resolvedDistance, desiredDistance: desiredArmDist,
      isWallBlocked, isInterior: Boolean(isInterior),
      playerFadeOpacity: resolvedPlayerOpacity, occludedDitherCount: ditherRes.occludedCount,
      partAimUiLiftMeters: effectiveUiLift, activeTrackId: trackPlayer.activeTrackId,
      activeTrackWeight: trackW, singleStageSpringArmActive: Boolean(springArmAdapter),
    }, threeCamera);

    // 实时更新零 GC 遥测槽与锁怪双人安全框验证
    updateCameraRigTelemetryInPlace({
      cameraComp, sphereColliderComp, sphereRes, targetState, pivotPos: tmpPivot, currentAspect,
      solveMs: typeof performance !== 'undefined' ? performance.now() - tStart : 0,
      tmpNdcPlayer, tmpNdcTarget,
    });

    actionModifierComp.writeCharacterContract({
      forwardX: fwdX, forwardZ: fwdZ, rightX, rightZ,
      lockOnActive: targetState.lockOnActive, targetId: targetState.targetId,
      toTargetX: targetState.toTargetXZ.x, toTargetZ: targetState.toTargetXZ.z,
    });

    tmpDebugState.safePoint = sphereRes?.safePoint || tmpCamPos;
    tmpDebugState.idealPoint = sphereRes?.idealPoint || tmpCamPos;
    tmpDebugState.sphereRadius = sphereColliderComp.radiusMeters;
    tmpDebugState.lockOnActive = targetState.lockOnActive;
    tmpDebugState.lockOnTargetPoint = targetState.lockOnActive ? targetState.targetLockPoint : null;
    tmpDebugState.activeDitherEntities = ditherRes.activeDitherEntities;
    debugVisualizer.syncFromRigState(tmpDebugState, occluderMaterialsById);
    return poseView;
  }

  function getDiagnostics() {
    return buildSoulsCameraRigDiagnostics({
      cameraComp, sphereColliderComp, springArmAdapter, ditherAdapter,
      currentNear, currentAspect, lastFrameCount, disposed,
    });
  }

  function dispose() {
    if (disposed) return;
    trackPlayer.dispose();
    debugVisualizer.dispose();
    ditherAdapter.reset();
    sceneGraphWorld.dispose();
    disposed = true;
  }

  return {
    sceneGraphWorld, rigObject, transform: rigObject.transform,
    components: Object.freeze({
      camera: cameraComp, sphereCollider: sphereColliderComp, targetPipeline: targetPipelineComp,
      occlusionDither: occlusionDitherComp, inputFeel: inputFeelComp, actionModifier: actionModifierComp,
    }),
    debugVisualizer, followCamera, springArm: springArmAdapter, ditherController: ditherAdapter, trackPlayer,
    poseSnapshot: cameraComp.poseSnapshot,
    setMode, setMountState: (p) => followCamera.setMountState(p), rotateByDelta,
    zoomByDelta: (d) => followCamera.zoomByDelta(d), setDesiredDistance: (d) => followCamera.setDesiredDistance(d),
    getDesiredDistance: () => followCamera.getDesiredDistance(), setOrbitAngles: (y, p, imm = false) => followCamera.setOrbitAngles(y, p, imm),
    addTraumaShake: (a) => followCamera.addTraumaShake(a), setProjection,
    playTrack: (id, opts) => trackPlayer.playTrack(id, opts), stopTrack: () => trackPlayer.stopTrack(),
    registerTrack: (id, clip) => trackPlayer.registerTrack(id, clip),
    applyOriginShift, setFeelPreset, setCameraFeelMode, resetLagToTarget,
    getFeelState: () => ({ enabled: ue5FeelEnabled, modeStack: modeBlendStack.out, axisLag: axisLagSolver.out }),
    acquireLockOn, releaseLockOn, toggleLockOn, switchLockOnTarget, feedLockOnNudgeSwitch,
    setLockOnPitchPeek: (r) => targetPipelineComp.setLockOnPitchPeek(r), setInputMode: (m) => inputFeelComp.setInputMode(m),
    feedMouseDeltaPixels: (dx, dy, opts) => inputFeelComp.feedMouseDeltaPixels(dx, dy, opts),
    feedGamepadStick: (x, y, dt) => inputFeelComp.feedGamepadStick(x, y, dt),
    requestActiveRecenter: (behindYaw, targetPitch = 0.28) => {
      const kin = followCamera.getSnapshot();
      return inputFeelComp.requestActiveRecenter(kin.yaw ?? 0, kin.pitch ?? 0.28, behindYaw, targetPitch);
    },
    setActionState: (k) => actionModifierComp.setActionState(k), setMotionSicknessSafeMode: (e) => actionModifierComp.setMotionSicknessSafeMode(e),
    getCharacterContract: () => actionModifierComp.getCharacterContract(), executeDebugCommand: (cmd) => debugVisualizer.executeCommand(cmd),
    getCameraTelemetry: () => cameraComp.cameraTelemetry, get impulseRig() { return activeImpulseRig; },
    setImpulseRig: (rig) => { activeImpulseRig = rig || null; actionModifierComp.setImpulseRig(rig); },
    addCameraImpulse: (spec) => actionModifierComp.triggerDirectionalImpulse(spec), update,
    attachDomInput: (domEl, opts = {}) => inputFeelComp.attachDomElement(domEl, opts),
    getPoseSnapshot: () => cameraComp.poseSnapshot, syncToThreeCamera: (tc) => cameraComp.syncToThreeCamera(tc),
    getDiagnostics, dispose,
  };
}
