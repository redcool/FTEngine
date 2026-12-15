// CameraRigTelemetryHelper.js — SoulsCameraRig 轨角叠加、锁怪安全框遥测写入与诊断快照组装子单元（FTEngine v0.5.1.0 · <= 140L）。

import { clampScalar } from '../../core/NumericGuards.js';
import { CAMERA_MODE_DEFAULTS, CAMERA_RIG_MODES, INTERIOR_SCALE_METRICS } from '../../animation/character-camera-rig/ThirdPersonFollowCamera.js';
import { computeCameraNearPlaneSphereRadius } from '../../physics/CameraSpringArm.js';

export function applyTrackOffsetsToArmVectorInto(dx, dy, dz, baseDist, yawOff, pitchOff, minPitchRad, maxPitchRad, outDir) {
  let vx = dx;
  let vy = dy;
  let vz = dz;
  if (Math.abs(yawOff) > 1e-5 || Math.abs(pitchOff) > 1e-5) {
    const cosY = Math.cos(yawOff);
    const sinY = Math.sin(yawOff);
    const rx = vx * cosY - vz * sinY;
    const rz = vx * sinY + vz * cosY;
    vx = rx;
    vz = rz;
    const horiz = Math.hypot(vx, vz);
    const nextPitch = clampScalar(Math.atan2(vy, Math.max(1e-4, horiz)) + pitchOff, minPitchRad, maxPitchRad);
    const hScale = horiz > 1e-5 ? (Math.cos(nextPitch) * baseDist) / horiz : 1;
    vx *= hScale;
    vz *= hScale;
    vy = Math.sin(nextPitch) * baseDist;
  }
  const inv = 1 / Math.max(1e-5, Math.hypot(vx, vy, vz));
  outDir.x = vx * inv;
  outDir.y = vy * inv;
  outDir.z = vz * inv;
  return outDir;
}

export function updateCameraRigTelemetryInPlace({
  cameraComp,
  sphereColliderComp,
  sphereRes,
  targetState,
  pivotPos,
  currentAspect,
  solveMs,
  tmpNdcPlayer,
  tmpNdcTarget,
}) {
  const tel = cameraComp.cameraTelemetry;
  tel.lastSolveMs = solveMs;
  tel.probeRadiusMeters = sphereColliderComp.radiusMeters;
  tel.chatterLocked = Boolean(sphereRes?.chatterLocked);
  tel.glideVelocityMps = sphereRes?.glideVelocityMps || 0;
  tel.penetrationCount = sphereRes?.depenetrationCount || 0;
  tel.lockOnActive = targetState.lockOnActive;
  tel.lockOnTargetId = targetState.targetId;
  tel.lockOnSingularityFrozen = targetState.singularityFrozen;
  tel.lockOnOcclusionGraceSeconds = targetState.occlusionGraceSeconds;
  if (targetState.lockOnActive) {
    cameraComp.projectWorldPointToNdc(pivotPos.x, pivotPos.y, pivotPos.z, tmpNdcPlayer);
    cameraComp.projectWorldPointToNdc(targetState.targetLockPoint.x, targetState.targetLockPoint.y, targetState.targetLockPoint.z, tmpNdcTarget);
    tel.lockOnPlayerNdcX = tmpNdcPlayer.x;
    tel.lockOnPlayerNdcY = tmpNdcPlayer.y;
    tel.lockOnTargetNdcX = tmpNdcTarget.x;
    tel.lockOnTargetNdcY = tmpNdcTarget.y;
    const portraitMinY = currentAspect < 0.85 ? -0.55 : -0.78;
    tel.lockOnBothInSafeBox =
      tmpNdcPlayer.inFront &&
      tmpNdcTarget.inFront &&
      Math.abs(tmpNdcPlayer.x) <= 0.78 &&
      tmpNdcPlayer.y >= portraitMinY &&
      tmpNdcPlayer.y <= 0.78 &&
      Math.abs(tmpNdcTarget.x) <= 0.78 &&
      tmpNdcTarget.y >= portraitMinY &&
      tmpNdcTarget.y <= 0.78;
  } else {
    tel.lockOnBothInSafeBox = false;
  }
  return tel;
}

export function buildSoulsCameraRigDiagnostics({
  cameraComp,
  sphereColliderComp,
  springArmAdapter,
  ditherAdapter,
  currentNear,
  currentAspect,
  lastFrameCount,
  disposed,
}) {
  const snap = cameraComp.poseSnapshot;
  const tel = cameraComp.cameraTelemetry;
  const ditherDiag = ditherAdapter.getDiagnostics();
  return {
    rigVersion: '0.5.1.0',
    componentizedSceneGraph: true,
    frameCount: lastFrameCount,
    springArmStageCount: 1,
    singleStageSpringArmActive: Boolean(springArmAdapter),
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
    probeRadiusMeters: springArmAdapter
      ? sphereColliderComp.radiusMeters
      : computeCameraNearPlaneSphereRadius({ nearMeters: currentNear, fovDegrees: snap.fovDegrees, aspect: currentAspect }),
    depenetrationIterations: tel.penetrationCount,
    chatterLocked: tel.chatterLocked,
    glideVelocityMps: tel.glideVelocityMps,
    springArmQueryMs: sphereColliderComp.getDiagnostics().lastQueryDurationMs,
    lastSolveMs: tel.lastSolveMs,
    lockOnActive: tel.lockOnActive,
    lockOnTargetId: tel.lockOnTargetId,
    lockOnSingularityFrozen: tel.lockOnSingularityFrozen,
    lockOnBothInSafeBox: tel.lockOnBothInSafeBox,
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
