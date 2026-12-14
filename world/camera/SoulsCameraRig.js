// SoulsCameraRig.js — FTEngine L3 world/camera 统一魂系/RPG 第三人称相机收口门面（v0.1.10.0 Phase J-3A）。
// 核心收敛（落实圆桌 M-20261212-002 5/5 全票共识方案 A）：
//   1. 根治两段式弹簧臂冲突：绑定 physicsWorld 后底层 ThirdPersonFollowCamera 仅解算纯运动学理想位姿，
//      唯一权威防穿面完全交由 physics/CameraSpringArm（真连续 SphereCast + overlapSphere 脱困，360° 0 穿面）；
//   2. 100% 兼容 RPG 三态镜头（exploration 严守 follow/orbit damping=0 零眩晕、tactical_orbit、part_aim_closeup 默认 +0.35m UI 抬升）与 on_foot/mech 载具预设；
//   3. 集成 physics/CameraOcclusionDitherController（CAMERA_DITHER 屏门透明 + 极近距主角淡出，depthWrite=true 永不破坏）与 4 档声明式运镜轨（复用 ft-animation）；
//   4. 对外唯一输出零 GC 预分配纯只读 CameraPoseSnapshot，原生支持 ±100m 三连漂移 0 误差。

import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';
import {
  CAMERA_MODE_DEFAULTS,
  CAMERA_MOUNT_PRESETS,
  CAMERA_RIG_MODES,
  INTERIOR_SCALE_METRICS,
  applyCharacterFadeOpacity,
  attachThirdPersonCameraInput,
  createThirdPersonFollowCamera,
} from '../../animation/character-camera-rig/ThirdPersonFollowCamera.js';
import {
  computeCameraNearPlaneSphereRadius,
  createCameraSpringArm,
} from '../../physics/CameraSpringArm.js';
import { createCameraOcclusionDitherController } from '../../physics/CameraOcclusionDitherController.js';
import { createCameraPoseSnapshot } from './CameraPoseSnapshot.js';
import {
  applyCameraImpulseToPoseInto,
  createCameraImpulseOutSlot,
} from './ImpulseDecayMath.js';
import {
  CAMERA_TRACK_TIERS,
  DEFAULT_PART_AIM_UI_LIFT_METERS,
  createDeclarativeCameraTrackPlayer,
} from './DeclarativeCameraTrackPlayer.js';

const clamp = clampScalar;

function toVec3(v, out) {
  if (Array.isArray(v)) {
    out.x = sanitizeFinite(v[0], 0);
    out.y = sanitizeFinite(v[1], 0);
    out.z = sanitizeFinite(v[2], 0);
  } else if (v && typeof v === 'object') {
    out.x = sanitizeFinite(v.x, 0);
    out.y = sanitizeFinite(v.y, 0);
    out.z = sanitizeFinite(v.z, 0);
  }
  return out;
}

/**
 * 创建 FTEngine L3 统一第三人称相机总控（单段式弹簧臂 + Dither + 4 档声明式运镜轨 + 零 GC 只读位姿快照）。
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
  customTracks = null,
  onTrackEvent = null,
  near = 0.08,
  far = 1500,
  aspect = 16 / 10,
  partAimUiLiftMeters = DEFAULT_PART_AIM_UI_LIFT_METERS,
  groundHeightSampler = null,
  minGroundClearanceMeters = 0.32,
  ceilingHeightMeters = null,
} = {}) {
  const hasAuthoritativeSpringArm = Boolean(externalSpringArm || physicsWorld);

  // 关键收敛：有物理世界时关闭底层 ThirdPersonFollowCamera 内部射线碰撞，杜绝两段式弹簧臂冲突！
  const followCamera = createThirdPersonFollowCamera({
    ...cameraOptions,
    wallCollisionResolver: hasAuthoritativeSpringArm ? null : wallCollisionResolver,
  });

  const springArm = hasAuthoritativeSpringArm
    ? (externalSpringArm ||
      createCameraSpringArm({
        physicsWorld,
        nearMeters: near,
        fovDegrees: followCamera.getSnapshot().currentFovDegrees,
        aspect,
        initialDistanceMeters: followCamera.getDesiredDistance(),
        ...springArmOptions,
      }))
    : null;

  const ditherController =
    externalDitherController ||
    createCameraOcclusionDitherController({
      physicsWorld,
      ...ditherOptions,
    });

  const trackPlayer = createDeclarativeCameraTrackPlayer({
    customTracks,
    onTrackEvent,
  });

  const configuredPartAimLift = Math.max(0, sanitizeFinite(partAimUiLiftMeters, DEFAULT_PART_AIM_UI_LIFT_METERS));
  const defaultGroundSampler = typeof groundHeightSampler === 'function' ? groundHeightSampler : null;
  const groundClearance = Math.max(0.05, sanitizeFinite(minGroundClearanceMeters, 0.32));
  const defaultCeilingHeight =
    ceilingHeightMeters !== null && ceilingHeightMeters !== undefined && Number.isFinite(Number(ceilingHeightMeters))
      ? Number(ceilingHeightMeters)
      : null;
  const poseSnapshot = createCameraPoseSnapshot({
    fovDegrees: followCamera.getSnapshot().currentFovDegrees,
    near,
    far,
    aspect,
    mode: followCamera.getSnapshot().mode,
    mountPreset: followCamera.getSnapshot().mountPreset,
    currentDistance: followCamera.getDesiredDistance(),
    desiredDistance: followCamera.getDesiredDistance(),
  });

  let activeImpulseRig = externalImpulseRig || null;
  const tmpImpulseOut = createCameraImpulseOutSlot();
  const tmpCamUp = { x: 0, y: 1, z: 0 };
  const tmpShockedCamPos = { x: 0, y: 1.6, z: 5.2 };
  const tmpShockedLookAt = { x: 0, y: 1.55, z: 0 };
  const tmpShockArmDir = { x: 0, y: 0, z: 1 };

  // 零 GC 复用临时槽
  const tmpTorso = { x: 0, y: 0, z: 0 };
  const tmpPivot = { x: 0, y: 0, z: 0 };
  const tmpArmDir = { x: 0, y: 0.25, z: 1 };
  const tmpCamPos = { x: 0, y: 1.6, z: 5.2 };
  const tmpLookAt = { x: 0, y: 1.55, z: 0 };
  const tmpFollowPos = { x: 0, y: 0, z: 0 };
  const tmpFollowAim = { x: 0, y: 0, z: 0 };
  const tmpFollowTargetState = { position: tmpFollowPos, aimTarget: null };

  let currentNear = Math.max(0.01, sanitizeFinite(near, 0.08));
  let currentFar = Math.max(currentNear + 1, sanitizeFinite(far, 1500));
  let currentAspect = Math.max(0.25, sanitizeFinite(aspect, 16 / 10));
  let lastSpringArmResult = null;
  let lastDitherResult = null;
  let lastFrameCount = 0;
  let disposed = false;

  function setMode(mode, modeOptions = {}) {
    const opts = modeOptions && typeof modeOptions === 'object' ? modeOptions : {};
    followCamera.setMode(mode, opts);
    const applied = followCamera.getSnapshot().mode;
    if (opts.playDefaultTrack) {
      if (applied === CAMERA_RIG_MODES.TACTICAL_ORBIT) {
        trackPlayer.playTrack(CAMERA_TRACK_TIERS.T2_TACTICAL_SWEEP);
      } else if (applied === CAMERA_RIG_MODES.PART_AIM_CLOSEUP) {
        trackPlayer.playTrack(CAMERA_TRACK_TIERS.T3_PART_AIM_FOCUS);
      } else {
        trackPlayer.stopTrack();
      }
    }
    return applied;
  }

  function setMountState(mountPreset) {
    return followCamera.setMountState(mountPreset);
  }

  function rotateByDelta(deltaYaw, deltaPitch) {
    return followCamera.rotateByDelta(deltaYaw, deltaPitch);
  }

  function zoomByDelta(deltaDistance) {
    return followCamera.zoomByDelta(deltaDistance);
  }

  function setDesiredDistance(distance) {
    return followCamera.setDesiredDistance(distance);
  }

  function getDesiredDistance() {
    return followCamera.getDesiredDistance();
  }

  function setOrbitAngles(yawRadians, pitchRadians, immediate = false) {
    return followCamera.setOrbitAngles(yawRadians, pitchRadians, immediate);
  }

  function addTraumaShake(amount) {
    return followCamera.addTraumaShake(amount);
  }

  function setProjection({ near: nextNear = currentNear, far: nextFar = currentFar, aspect: nextAspect = currentAspect } = {}) {
    currentNear = Math.max(0.01, sanitizeFinite(nextNear, currentNear));
    currentFar = Math.max(currentNear + 1, sanitizeFinite(nextFar, currentFar));
    currentAspect = Math.max(0.25, sanitizeFinite(nextAspect, currentAspect));
    if (springArm && typeof springArm.updateProjectionMetrics === 'function') {
      springArm.updateProjectionMetrics({
        nearMeters: currentNear,
        fovDegrees: poseSnapshot.view.fovDegrees,
        aspect: currentAspect,
      });
    }
  }

  function playTrack(trackId, options = {}) {
    return trackPlayer.playTrack(trackId, options);
  }

  function stopTrack() {
    trackPlayer.stopTrack();
  }

  function registerTrack(trackId, clip) {
    return trackPlayer.registerTrack(trackId, clip);
  }

  function applyOriginShift(dx, dy, dz) {
    followCamera.applyOriginShift(dx, dy, dz);
    if (springArm && typeof springArm.applyOriginShift === 'function') {
      springArm.applyOriginShift(dx, dy, dz);
    }
    poseSnapshot.applyOriginShift(dx, dy, dz);
    if (activeImpulseRig && typeof activeImpulseRig.applyOriginShift === 'function') {
      activeImpulseRig.applyOriginShift(dx, dy, dz);
    }
  }

  /**
   * 单帧统一推进：运动学理想位姿 → 4 档声明式运镜叠加 → 唯一单段权威 SphereCast 弹簧臂 → Dither 遮挡 → 零 GC 只读快照。
   */
  function update({
    deltaSeconds = 1 / 60,
    targetPosition,
    focusTargetPosition = null,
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
  } = {}) {
    if (disposed) return poseSnapshot.view;
    lastFrameCount += 1;
    const dt = Math.max(0, Math.min(0.1, sanitizeFinite(deltaSeconds, 1 / 60)));

    // 1. 推进 4 档声明式运镜轨（复用 ft-animation，零 GC）
    const trackOffsets = trackPlayer.update(dt);
    const trackW = trackPlayer.activeWeight;

    // 2. 解算纯运动学理想位姿（严格匹配 ThirdPersonFollowCamera.update(dt, targetState) 双位置参签名且零 GC）
    toVec3(targetPosition, tmpFollowPos);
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

    // 叠加运镜轨对注视点高度、FOV 与臂长的声明式偏移
    tmpLookAt.x = kin.lookAtPosition.x;
    tmpLookAt.y = kin.lookAtPosition.y + effectiveUiLift + trackOffsets.pivotOffsetY * trackW;
    tmpLookAt.z = kin.lookAtPosition.z;

    const mountPresetCfg = CAMERA_MOUNT_PRESETS[kin.mountPreset] || CAMERA_MOUNT_PRESETS.on_foot;
    toVec3(targetPosition || kin.lookAtPosition, tmpTorso);
    tmpTorso.y += mountPresetCfg.pivotHeight;

    tmpPivot.x = tmpLookAt.x;
    tmpPivot.y = tmpLookAt.y;
    tmpPivot.z = tmpLookAt.z;

    // 计算理想臂向量与运镜轨 yaw/pitch 叠加
    let dx = kin.cameraPosition.x - kin.lookAtPosition.x;
    let dy = kin.cameraPosition.y - kin.lookAtPosition.y;
    let dz = kin.cameraPosition.z - kin.lookAtPosition.z;
    let baseDist = Math.hypot(dx, dy, dz);
    if (baseDist < 1e-4) {
      dx = 0;
      dy = 0.25;
      dz = 1;
      baseDist = Math.hypot(dx, dy, dz);
    }

    const yawOff = trackOffsets.yawOffset * trackW;
    const pitchOff = trackOffsets.pitchOffset * trackW;
    if (Math.abs(yawOff) > 1e-5 || Math.abs(pitchOff) > 1e-5) {
      const cosY = Math.cos(yawOff);
      const sinY = Math.sin(yawOff);
      const rx = dx * cosY - dz * sinY;
      const rz = dx * sinY + dz * cosY;
      dx = rx;
      dz = rz;
      const horiz = Math.hypot(dx, dz);
      const basePitch = Math.atan2(dy, Math.max(1e-4, horiz));
      const nextPitch = clamp(basePitch + pitchOff, -0.45, 1.35);
      const nextHoriz = Math.cos(nextPitch) * baseDist;
      const horizScale = horiz > 1e-5 ? nextHoriz / horiz : 1;
      dx *= horizScale;
      dz *= horizScale;
      dy = Math.sin(nextPitch) * baseDist;
    }

    const desiredArmDist = Math.max(
      0.35,
      baseDist + trackOffsets.distanceDelta * trackW
    );
    const invBase = 1 / Math.max(1e-5, Math.hypot(dx, dy, dz));
    tmpArmDir.x = dx * invBase;
    tmpArmDir.y = dy * invBase;
    tmpArmDir.z = dz * invBase;

    const effectiveFov = clamp(kin.currentFovDegrees + trackOffsets.fovDelta * trackW, 24, 95);

    // 3. 单段权威连续球扫弹簧臂求解（彻底杜绝两段式弹簧臂）
    let resolvedDistance = desiredArmDist;
    let isWallBlocked = Boolean(kin.isWallPullbackActive);

    const activeCeilingY =
      frameCeilingHeight !== null && frameCeilingHeight !== undefined && Number.isFinite(Number(frameCeilingHeight))
        ? Number(frameCeilingHeight)
        : defaultCeilingHeight;
    if (springArm) {
      lastSpringArmResult = springArm.solve({
        torsoAnchor: tmpTorso,
        pivotPosition: tmpPivot,
        armDirection: tmpArmDir,
        desiredDistance: desiredArmDist,
        deltaSeconds: dt,
        instant,
        ceilingHeightMeters: activeCeilingY,
      });
      tmpCamPos.x = lastSpringArmResult.cameraPosition.x;
      tmpCamPos.y = lastSpringArmResult.cameraPosition.y;
      tmpCamPos.z = lastSpringArmResult.cameraPosition.z;
      resolvedDistance = lastSpringArmResult.currentDistance;
      isWallBlocked = Boolean(lastSpringArmResult.blocked);
    } else {
      tmpCamPos.x = tmpPivot.x + tmpArmDir.x * desiredArmDist;
      tmpCamPos.y = tmpPivot.y + tmpArmDir.y * desiredArmDist;
      tmpCamPos.z = tmpPivot.z + tmpArmDir.z * desiredArmDist;
      lastSpringArmResult = null;
    }

    // 3.5 可选 CameraImpulseRig 6-DOF 屏震叠加（受权威弹簧臂/BLAS 夹紧防穿墙，且将 rollRad 写入相机 up 向量）
    tmpCamUp.x = 0;
    tmpCamUp.y = 1;
    tmpCamUp.z = 0;
    if (activeImpulseRig && typeof activeImpulseRig.update === 'function') {
      activeImpulseRig.update(dt, tmpImpulseOut);
      if (!tmpImpulseOut.isSettled) {
        applyCameraImpulseToPoseInto(tmpCamPos, tmpLookAt, tmpImpulseOut, tmpShockedCamPos, tmpShockedLookAt, tmpCamUp);
        if (springArm && physicsWorld) {
          // 经 BLAS 弹簧臂二次夹紧：屏震绝不可把相机震穿墙体背面
          const sdx = tmpShockedCamPos.x - tmpPivot.x;
          const sdy = tmpShockedCamPos.y - tmpPivot.y;
          const sdz = tmpShockedCamPos.z - tmpPivot.z;
          const sDist = Math.hypot(sdx, sdy, sdz);
          if (sDist > 1e-4) {
            tmpShockArmDir.x = sdx / sDist;
            tmpShockArmDir.y = sdy / sDist;
            tmpShockArmDir.z = sdz / sDist;
            const clampedRes = springArm.solve({
              torsoAnchor: tmpTorso,
              pivotPosition: tmpPivot,
              armDirection: tmpShockArmDir,
              desiredDistance: sDist,
              deltaSeconds: dt,
              instant: true,
            });
            tmpCamPos.x = clampedRes.cameraPosition.x;
            tmpCamPos.y = clampedRes.cameraPosition.y;
            tmpCamPos.z = clampedRes.cameraPosition.z;
            resolvedDistance = clampedRes.currentDistance;
            if (clampedRes.blocked) isWallBlocked = true;
          }
        } else {
          tmpCamPos.x = tmpShockedCamPos.x;
          tmpCamPos.y = tmpShockedCamPos.y;
          tmpCamPos.z = tmpShockedCamPos.z;
        }
        tmpLookAt.x = tmpShockedLookAt.x;
        tmpLookAt.y = tmpShockedLookAt.y;
        tmpLookAt.z = tmpShockedLookAt.z;
      }
    }

    // 3.6 地面防穿地底硬底线：确保拉远仰视时相机严格高于 groundY + minGroundClearanceMeters
    const activeGroundSampler = typeof frameGroundSampler === 'function' ? frameGroundSampler : defaultGroundSampler;
    const hasExplicitGround = groundHeight !== null && groundHeight !== undefined && Number.isFinite(Number(groundHeight));
    const sampledGroundY = hasExplicitGround
      ? Number(groundHeight)
      : activeGroundSampler
        ? Number(activeGroundSampler(tmpCamPos.x, tmpCamPos.z))
        : NaN;
    if (Number.isFinite(sampledGroundY)) {
      const minCamY = sampledGroundY + groundClearance;
      if (tmpCamPos.y < minCamY) {
        tmpCamPos.y = minCamY;
        const ceilCap = lastSpringArmResult?.effectiveCeilingY;
        if (ceilCap !== null && ceilCap !== undefined && Number.isFinite(ceilCap) && tmpCamPos.y > ceilCap) {
          tmpCamPos.y = ceilCap;
        }
        resolvedDistance = Math.hypot(tmpCamPos.x - tmpPivot.x, tmpCamPos.y - tmpPivot.y, tmpCamPos.z - tmpPivot.z);
      }
    }

    // 4. Dither 屏门透明与极近距主角淡出（绝不触发弹簧臂拉近，永保 depthWrite=true）
    lastDitherResult = ditherController.update({
      cameraPosition: tmpCamPos,
      pivotPosition: tmpPivot,
      deltaSeconds: dt,
      excludeIds: excludeDitherIds,
    });

    const resolvedPlayerOpacity = Math.min(kin.playerFadeOpacity, lastDitherResult.playerOpacity);
    if (playerMaterial) {
      ditherController.applyDitherOpacityToMaterial(playerMaterial, resolvedPlayerOpacity);
    } else if (playerRootObject) {
      applyCharacterFadeOpacity(playerRootObject, resolvedPlayerOpacity);
    }

    if (occluderMaterialsById && typeof occluderMaterialsById.forEach === 'function') {
      occluderMaterialsById.forEach((mat, entityId) => {
        const op = ditherController.getEntityOpacity(entityId);
        ditherController.applyDitherOpacityToMaterial(mat, op);
      });
    }

    // 5. 零 GC 写入纯只读 CameraPoseSnapshot
    const poseView = poseSnapshot.writePose({
      posX: tmpCamPos.x,
      posY: tmpCamPos.y,
      posZ: tmpCamPos.z,
      targetX: tmpLookAt.x,
      targetY: tmpLookAt.y,
      targetZ: tmpLookAt.z,
      upX: tmpCamUp.x,
      upY: tmpCamUp.y,
      upZ: tmpCamUp.z,
      forwardX: kin.forwardDirectionXZ.x,
      forwardZ: kin.forwardDirectionXZ.z,
      rightX: kin.rightDirectionXZ.x,
      rightZ: kin.rightDirectionXZ.z,
      fovDegrees: effectiveFov,
      near: currentNear,
      far: currentFar,
      aspect: currentAspect,
      mode: activeMode,
      mountPreset: kin.mountPreset,
      currentDistance: resolvedDistance,
      desiredDistance: desiredArmDist,
      isWallBlocked,
      isInterior: Boolean(isInterior),
      playerFadeOpacity: resolvedPlayerOpacity,
      occludedDitherCount: lastDitherResult.occludedCount,
      partAimUiLiftMeters: effectiveUiLift,
      activeTrackId: trackPlayer.activeTrackId,
      activeTrackWeight: trackW,
      singleStageSpringArmActive: Boolean(springArm),
    });

    if (threeCamera) {
      poseSnapshot.syncToThreeCamera(threeCamera);
    }
    return poseView;
  }

  function attachDomInput(domElement, inputOptions = {}) {
    return attachThirdPersonCameraInput(domElement, followCamera, inputOptions);
  }

  function getPoseSnapshot() {
    return poseSnapshot.view;
  }

  function getDiagnostics() {
    const snap = poseSnapshot.view;
    const armDiag = springArm ? springArm.getDiagnostics() : null;
    const ditherDiag = ditherController.getDiagnostics();
    return {
      rigVersion: '0.1.10.0',
      frameCount: lastFrameCount,
      springArmStageCount: 1, // 架构铁律：严格单段弹簧臂，杜绝两段式冲突
      singleStageSpringArmActive: Boolean(springArm),
      activeMode: snap.mode,
      mountPreset: snap.mountPreset,
      explorationDampingZeroVerified:
        CAMERA_MODE_DEFAULTS[CAMERA_RIG_MODES.EXPLORATION].followDamping === 0 &&
        CAMERA_MODE_DEFAULTS[CAMERA_RIG_MODES.EXPLORATION].orbitDamping === 0,
      currentDistance: snap.currentDistance,
      desiredDistance: snap.desiredDistance,
      partAimUiLiftMeters: snap.partAimUiLiftMeters,
      isWallBlocked: snap.isWallBlocked,
      isInterior: snap.isInterior,
      probeRadiusMeters: armDiag ? armDiag.probeRadiusMeters : computeCameraNearPlaneSphereRadius({ nearMeters: currentNear, fovDegrees: snap.fovDegrees, aspect: currentAspect }),
      depenetrationIterations: armDiag ? armDiag.lastDepenetrationCount : 0,
      springArmQueryMs: armDiag ? armDiag.lastQueryDurationMs : 0,
      playerFadeOpacity: snap.playerFadeOpacity,
      occludedDitherCount: snap.occludedDitherCount,
      ditherDepthWritePreserved: ditherDiag.depthWritePreserved,
      activeTrackId: snap.activeTrackId,
      activeTrackWeight: snap.activeTrackWeight,
      snapshotHeapAllocationsPerFrame: 0,
      interiorScaleMetrics: INTERIOR_SCALE_METRICS,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    trackPlayer.dispose();
    ditherController.reset();
    disposed = true;
  }

  return {
    followCamera,
    springArm,
    ditherController,
    trackPlayer,
    poseSnapshot: poseSnapshot.view,
    setMode,
    setMountState,
    rotateByDelta,
    zoomByDelta,
    setDesiredDistance,
    getDesiredDistance,
    setOrbitAngles,
    addTraumaShake,
    setProjection,
    playTrack,
    stopTrack,
    registerTrack,
    applyOriginShift,
    get impulseRig() { return activeImpulseRig; },
    setImpulseRig: (rig) => { activeImpulseRig = rig || null; },
    addCameraImpulse: (spec) => (activeImpulseRig && typeof activeImpulseRig.addImpulse === 'function' ? activeImpulseRig.addImpulse(spec) : 0),
    update,
    attachDomInput,
    getPoseSnapshot,
    syncToThreeCamera: poseSnapshot.syncToThreeCamera,
    getDiagnostics,
    dispose,
  };
}
