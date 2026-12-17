// ThirdPersonFollowCamera.js — 魂系 & Xeno 第三人称背后相机主调度器（FTEngine v0.2.6.0 · SPEC-ENG-KISS-001 拆解重构）。
// 正交核心子单元：
//   - ThirdPersonCameraProfilesAndMetrics.js：室内尺度硬标准、预设档案、配置标准化、角色渐隐复原与阻尼数学；
//   - ThirdPersonCameraCollisionMath.js：5 射线球体防穿墙拉近、狭小空间过肩偏置与近距半透明零 GC 求解；
//   - ThirdPersonCameraDomInput.js：可选 DOM 鼠标/滚轮/双指轨道输入绑定。

import {
  CAMERA_MODE_DEFAULTS,
  CAMERA_MOUNT_PRESETS,
  CAMERA_PITCH_LIMITS_RAD,
  CAMERA_RIG_MODES,
  INTERIOR_SCALE_METRICS,
  applyCharacterFadeOpacity,
  clampNumber,
  createThirdPersonCameraConfig,
  dampAngle,
  dampValue,
  moveTowardsLinear,
  sanitizeNumber,
  validateInteriorScaleMetrics,
  wrapRadians,
} from './ThirdPersonCameraProfilesAndMetrics.js';
import {
  computeCharacterOpacityHint,
  computePlayerFadeOpacity,
  createCameraCollisionScratch,
  evaluateIndoorShoulderBiasInto,
  resolveWallPullbackDistanceInto,
} from './ThirdPersonCameraCollisionMath.js';
import {
  attachCameraOrbitInput,
  attachThirdPersonCameraInput,
} from './ThirdPersonCameraDomInput.js';

export {
  INTERIOR_SCALE_METRICS,
  validateInteriorScaleMetrics,
  applyCharacterFadeOpacity,
  CAMERA_RIG_MODES,
  CAMERA_MOUNT_PRESETS,
  CAMERA_MODE_DEFAULTS,
  createThirdPersonCameraConfig,
  attachThirdPersonCameraInput,
  attachCameraOrbitInput,
};

/**
 * 创建第三人称背后跟随相机控制器（纯数学计算，零 DOM / WebGL 依赖）。
 */
export function createThirdPersonFollowCamera(options = {}) {
  const config = createThirdPersonCameraConfig(options);
  let wallCollisionResolver = typeof options.wallCollisionResolver === 'function' ? options.wallCollisionResolver : null;

  let currentMode = config.initialMode;
  let activeMountPresetName = config.initialMountPreset;
  let targetMountProfile = { ...CAMERA_MOUNT_PRESETS[activeMountPresetName] };
  if (config.minDistanceOverride !== null) targetMountProfile.minDistance = config.minDistanceOverride;
  if (config.maxDistanceOverride !== null) {
    targetMountProfile.maxDistance = Math.max(targetMountProfile.minDistance + 0.5, config.maxDistanceOverride);
  }

  let currentPivotHeight = targetMountProfile.pivotHeight;
  let currentShoulderOffset = targetMountProfile.shoulderOffset;
  let desiredBaseDistance = clampNumber(
    config.initialDistanceOverride !== null ? config.initialDistanceOverride : targetMountProfile.distance,
    targetMountProfile.minDistance,
    targetMountProfile.maxDistance
  );
  let smoothedDesiredDistance = desiredBaseDistance;
  let currentFovDegrees = targetMountProfile.fovDegrees;

  let targetYawRadians = wrapRadians(config.initialYawRadians);
  let currentYawRadians = targetYawRadians;
  let targetPitchRadians = config.initialPitchRadians;
  let currentPitchRadians = targetPitchRadians;

  let currentDistance = desiredBaseDistance;
  let isWallPullbackActive = false;
  let wallPullbackHoldActive = false;
  let lastWallBlockedDistance = null;
  let wallClearElapsedSeconds = config.pullOutDelaySec;
  let currentIndoorBiasX = 0;
  let currentIndoorBiasY = 0;

  const currentPivotPosition = { x: 0, y: currentPivotHeight, z: 0 };
  const currentLookAtPosition = { x: 0, y: currentPivotHeight, z: 0 };
  const currentCameraPosition = { x: 0, y: currentPivotHeight + 2, z: -currentDistance };
  let isPivotInitialized = false;

  let modeFocusOverride = null;
  let modeDistanceOverride = null;
  let modePitchOverride = null;
  let modeYawOverride = null;

  let traumaLevel = 0;
  let shakeTimeAccumulator = 0;

  // 预分配每帧零 GC scratch 槽位
  const collisionScratch = createCameraCollisionScratch();
  const shoulderPivotScratch = { x: 0, y: 0, z: 0 };
  const desiredCamPosScratch = { x: 0, y: 0, z: 0 };

  function computeEffectiveTargetDistance() {
    const modeSpec = CAMERA_MODE_DEFAULTS[currentMode];
    if (Number.isFinite(modeDistanceOverride) && modeDistanceOverride > 0) {
      return clampNumber(modeDistanceOverride, config.minPullbackDistanceMeters, 40);
    }
    return clampNumber(
      desiredBaseDistance * modeSpec.distanceScale,
      config.minPullbackDistanceMeters,
      targetMountProfile.maxDistance * 2.0
    );
  }

  function setMountState(presetOrCustom) {
    if (typeof presetOrCustom === 'string') {
      const preset = CAMERA_MOUNT_PRESETS[presetOrCustom];
      if (!preset) throw new Error(`未知相机挂载预设: ${presetOrCustom}`);
      activeMountPresetName = presetOrCustom;
      targetMountProfile = { ...preset };
      desiredBaseDistance = clampNumber(preset.distance, preset.minDistance, preset.maxDistance);
      return;
    }
    if (presetOrCustom && typeof presetOrCustom === 'object') {
      activeMountPresetName = 'custom';
      targetMountProfile = { ...targetMountProfile, ...presetOrCustom };
      if (Number.isFinite(presetOrCustom.distance)) {
        desiredBaseDistance = clampNumber(presetOrCustom.distance, targetMountProfile.minDistance, targetMountProfile.maxDistance);
      }
    }
  }

  function setMode(nextMode, overrides = {}) {
    if (!Object.values(CAMERA_RIG_MODES).includes(nextMode)) {
      throw new Error(`非法相机模式: ${String(nextMode)}`);
    }
    currentMode = nextMode;
    modeFocusOverride = overrides.focusTarget
      ? {
          x: sanitizeNumber(overrides.focusTarget.x, 0),
          y: sanitizeNumber(overrides.focusTarget.y, 0),
          z: sanitizeNumber(overrides.focusTarget.z, 0),
        }
      : null;
    modeDistanceOverride = Number.isFinite(overrides.distance) ? Number(overrides.distance) : null;
    modePitchOverride = Number.isFinite(overrides.pitchRadians)
      ? clampNumber(Number(overrides.pitchRadians), config.minPitchRadians, config.maxPitchRadians)
      : null;
    modeYawOverride = Number.isFinite(overrides.yawRadians) ? wrapRadians(Number(overrides.yawRadians)) : null;
    if (modeYawOverride !== null) targetYawRadians = modeYawOverride;
  }

  function rotateByDelta(deltaYawRadians, deltaPitchRadians) {
    targetYawRadians = wrapRadians(targetYawRadians + sanitizeNumber(deltaYawRadians, 0));
    targetPitchRadians = clampNumber(targetPitchRadians + sanitizeNumber(deltaPitchRadians, 0), config.minPitchRadians, config.maxPitchRadians);
    modeYawOverride = null;
    modePitchOverride = null;
  }

  function zoomByDelta(deltaDistanceMeters) {
    desiredBaseDistance = clampNumber(desiredBaseDistance + sanitizeNumber(deltaDistanceMeters, 0), targetMountProfile.minDistance, targetMountProfile.maxDistance);
  }

  function setDesiredDistance(distanceMeters) {
    desiredBaseDistance = clampNumber(sanitizeNumber(distanceMeters, desiredBaseDistance), targetMountProfile.minDistance, targetMountProfile.maxDistance);
  }

  function setOrbitAngles(yawRadians, pitchRadians = targetPitchRadians, instant = false) {
    targetYawRadians = wrapRadians(sanitizeNumber(yawRadians, targetYawRadians));
    targetPitchRadians = clampNumber(sanitizeNumber(pitchRadians, targetPitchRadians), config.minPitchRadians, config.maxPitchRadians);
    if (instant) {
      currentYawRadians = targetYawRadians;
      currentPitchRadians = targetPitchRadians;
    }
  }

  function addTraumaShake(amount) {
    traumaLevel = clampNumber(traumaLevel + Math.max(0, sanitizeNumber(amount, 0)), 0, 1);
  }

  function applyOriginShift(offsetX, offsetY, offsetZ) {
    const dx = sanitizeNumber(offsetX, 0);
    const dy = sanitizeNumber(offsetY, 0);
    const dz = sanitizeNumber(offsetZ, 0);
    currentPivotPosition.x += dx; currentPivotPosition.y += dy; currentPivotPosition.z += dz;
    currentLookAtPosition.x += dx; currentLookAtPosition.y += dy; currentLookAtPosition.z += dz;
    currentCameraPosition.x += dx; currentCameraPosition.y += dy; currentCameraPosition.z += dz;
    if (modeFocusOverride) {
      modeFocusOverride.x += dx; modeFocusOverride.y += dy; modeFocusOverride.z += dz;
    }
  }

  function stepPullbackDistance(wallResult, desiredDistance, safeDelta) {
    if (wallResult.blocked) {
      wallPullbackHoldActive = true;
      wallClearElapsedSeconds = 0;
      const clampedTarget = Math.min(desiredDistance, wallResult.allowedDistance);
      currentDistance =
        config.pullInDamping <= 0
          ? clampedTarget
          : Math.min(clampedTarget, dampValue(currentDistance, clampedTarget, config.pullInDamping, safeDelta));
    } else if (desiredDistance < currentDistance) {
      wallPullbackHoldActive = false;
      wallClearElapsedSeconds = config.pullOutDelaySec;
      // 决策 #87：滚轮拉近严格走纯线性速度，0 指数缓动拖尾
      currentDistance = moveTowardsLinear(currentDistance, desiredDistance, config.linearZoomSpeedMps, safeDelta);
    } else if (wallPullbackHoldActive) {
      if (wallClearElapsedSeconds < config.pullOutDelaySec) {
        wallClearElapsedSeconds += safeDelta;
      } else {
        const maxStep = config.pullOutRecoverSpeed * safeDelta;
        currentDistance = Math.min(desiredDistance, currentDistance + maxStep);
        if (currentDistance >= desiredDistance - 1e-4) wallPullbackHoldActive = false;
      }
    } else {
      // 决策 #87：开阔态滚轮拉远严格走纯线性速度，0 指数缓动拖尾
      currentDistance = moveTowardsLinear(currentDistance, desiredDistance, config.linearZoomSpeedMps, safeDelta);
    }
  }

  /**
   * 推进相机一帧状态计算（主调度器入口：平滑过渡 → 轨道角与躯干枢轴 → 5 射线防穿墙 → 狭小空间偏置与微震 → 注视点）。
   */
  function update(deltaSeconds, targetState) {
    const safeDelta = clampNumber(sanitizeNumber(deltaSeconds, 1 / 60), 0, 0.1);
    const modeSpec = CAMERA_MODE_DEFAULTS[currentMode];

    currentPivotHeight = dampValue(currentPivotHeight, targetMountProfile.pivotHeight, config.mountTransitionDamping, safeDelta);
    const baseShoulder = config.shoulderOffsetOverride !== null ? config.shoulderOffsetOverride : targetMountProfile.shoulderOffset;
    currentShoulderOffset = dampValue(currentShoulderOffset, baseShoulder * modeSpec.shoulderScale + (modeSpec.extraShoulderOffset || 0), config.mountTransitionDamping, safeDelta);
    currentFovDegrees = dampValue(currentFovDegrees, clampNumber(targetMountProfile.fovDegrees + modeSpec.fovDelta, 28, 85), config.mountTransitionDamping, safeDelta);

    const effectiveFollowDamping = config.followDampingOverride !== null ? config.followDampingOverride : modeSpec.followDamping;
    const effectiveOrbitDamping = config.orbitDampingOverride !== null ? config.orbitDampingOverride : modeSpec.orbitDamping;
    const effectiveTargetPitch = modePitchOverride !== null ? modePitchOverride : clampNumber(targetPitchRadians + modeSpec.pitchOffset, config.minPitchRadians, config.maxPitchRadians);
    currentYawRadians = dampAngle(currentYawRadians, modeYawOverride !== null ? modeYawOverride : targetYawRadians, effectiveOrbitDamping, safeDelta);
    currentPitchRadians = dampValue(currentPitchRadians, effectiveTargetPitch, effectiveOrbitDamping, safeDelta);

    const anchor = targetState?.position;
    const desiredPivotX = sanitizeNumber(anchor?.x, 0);
    const desiredPivotY = sanitizeNumber(anchor?.y, 0) + currentPivotHeight;
    const desiredPivotZ = sanitizeNumber(anchor?.z, 0);
    if (!isPivotInitialized) {
      currentPivotPosition.x = desiredPivotX; currentPivotPosition.y = desiredPivotY; currentPivotPosition.z = desiredPivotZ;
      isPivotInitialized = true;
    } else {
      currentPivotPosition.x = dampValue(currentPivotPosition.x, desiredPivotX, effectiveFollowDamping, safeDelta);
      currentPivotPosition.y = dampValue(currentPivotPosition.y, desiredPivotY, effectiveFollowDamping, safeDelta);
      currentPivotPosition.z = dampValue(currentPivotPosition.z, desiredPivotZ, effectiveFollowDamping, safeDelta);
    }

    const forwardX = Math.sin(currentYawRadians);
    const forwardZ = Math.cos(currentYawRadians);
    const rightX = -Math.cos(currentYawRadians);
    const rightZ = Math.sin(currentYawRadians);
    shoulderPivotScratch.x = currentPivotPosition.x + rightX * currentShoulderOffset;
    shoulderPivotScratch.y = currentPivotPosition.y;
    shoulderPivotScratch.z = currentPivotPosition.z + rightZ * currentShoulderOffset;

    // 决策 #87：滚轮拉远拉近改为纯线性推进（0 指数缓动）
    smoothedDesiredDistance = moveTowardsLinear(smoothedDesiredDistance, computeEffectiveTargetDistance(), config.linearZoomSpeedMps, safeDelta);
    const desiredDistance = smoothedDesiredDistance;
    const cosPitch = Math.cos(currentPitchRadians);
    const offsetUnitX = -forwardX * cosPitch;
    const offsetUnitY = Math.sin(currentPitchRadians);
    const offsetUnitZ = -forwardZ * cosPitch;

    desiredCamPosScratch.x = shoulderPivotScratch.x + offsetUnitX * desiredDistance;
    desiredCamPosScratch.y = shoulderPivotScratch.y + offsetUnitY * desiredDistance;
    desiredCamPosScratch.z = shoulderPivotScratch.z + offsetUnitZ * desiredDistance;

    const rayDistance = Math.hypot(
      desiredCamPosScratch.x - currentPivotPosition.x,
      desiredCamPosScratch.y - currentPivotPosition.y,
      desiredCamPosScratch.z - currentPivotPosition.z
    );
    const wallResult = resolveWallPullbackDistanceInto(
      wallCollisionResolver, config, currentPivotPosition, desiredCamPosScratch,
      Math.max(desiredDistance, rayDistance), rightX, rightZ, currentYawRadians, currentPitchRadians, collisionScratch
    );
    isWallPullbackActive = wallResult.blocked;
    lastWallBlockedDistance = wallResult.hitDistance;
    stepPullbackDistance(wallResult, desiredDistance, safeDelta);

    const biasTarget = evaluateIndoorShoulderBiasInto(currentDistance, config, collisionScratch.indoorBiasTarget);
    currentIndoorBiasX = dampValue(currentIndoorBiasX, biasTarget.x, config.indoorShoulderBiasDamping, safeDelta);
    currentIndoorBiasY = dampValue(currentIndoorBiasY, biasTarget.y, config.indoorShoulderBiasDamping, safeDelta);
    if (Math.abs(currentIndoorBiasX) < 1e-4 && biasTarget.x === 0) currentIndoorBiasX = 0;
    if (Math.abs(currentIndoorBiasY) < 1e-4 && biasTarget.y === 0) currentIndoorBiasY = 0;

    let shakeOffsetX = 0;
    let shakeOffsetY = 0;
    if (traumaLevel > 0.0001) {
      shakeTimeAccumulator += safeDelta * 37.0;
      const shakePower = traumaLevel * traumaLevel * config.maxShakeOffsetMeters;
      shakeOffsetX = Math.sin(shakeTimeAccumulator * 1.7) * shakePower;
      shakeOffsetY = Math.cos(shakeTimeAccumulator * 2.3) * shakePower;
      traumaLevel = Math.max(0, traumaLevel - config.traumaDecayRate * safeDelta);
    }

    const effPivotX = shoulderPivotScratch.x + rightX * currentIndoorBiasX;
    const effPivotY = shoulderPivotScratch.y + currentIndoorBiasY;
    const effPivotZ = shoulderPivotScratch.z + rightZ * currentIndoorBiasX;
    currentCameraPosition.x = effPivotX + offsetUnitX * currentDistance + rightX * shakeOffsetX;
    currentCameraPosition.y = effPivotY + offsetUnitY * currentDistance + shakeOffsetY;
    currentCameraPosition.z = effPivotZ + offsetUnitZ * currentDistance + rightZ * shakeOffsetX;

    const activeFocus = targetState?.aimTarget || modeFocusOverride;
    const lookAhead = config.lookAheadMetersOverride !== null ? config.lookAheadMetersOverride : modeSpec.lookAheadMeters || 0;
    const lookAtDamping = effectiveFollowDamping <= 0 ? 0 : effectiveFollowDamping * 1.25;
    currentLookAtPosition.x = dampValue(currentLookAtPosition.x, activeFocus ? activeFocus.x : effPivotX + forwardX * lookAhead, lookAtDamping, safeDelta);
    currentLookAtPosition.y = dampValue(currentLookAtPosition.y, activeFocus ? activeFocus.y : effPivotY, lookAtDamping, safeDelta);
    currentLookAtPosition.z = dampValue(currentLookAtPosition.z, activeFocus ? activeFocus.z : effPivotZ + forwardZ * lookAhead, lookAtDamping, safeDelta);

    return getSnapshot(forwardX, forwardZ, rightX, rightZ);
  }

  function getSnapshot(
    forwardX = Math.sin(currentYawRadians),
    forwardZ = Math.cos(currentYawRadians),
    rightX = -Math.cos(currentYawRadians),
    rightZ = Math.sin(currentYawRadians)
  ) {
    return {
      mode: currentMode,
      mountPreset: activeMountPresetName,
      yawRadians: currentYawRadians,
      pitchRadians: currentPitchRadians,
      currentDistance,
      desiredDistance: computeEffectiveTargetDistance(),
      desiredBaseDistance,
      currentPivotHeight,
      currentShoulderOffset,
      indoorShoulderBias: {
        x: Number(currentIndoorBiasX.toFixed(4)),
        y: Number(currentIndoorBiasY.toFixed(4)),
        active: currentIndoorBiasX > 1e-3 || currentIndoorBiasY > 1e-3,
      },
      currentFovDegrees,
      isWallPullbackActive,
      wallBlockedDistance: lastWallBlockedDistance,
      characterOpacityHint: computeCharacterOpacityHint(currentDistance, config),
      playerFadeOpacity: computePlayerFadeOpacity(currentDistance, config),
      shouldHideCharacter: currentDistance < config.nearHideDistanceMeters,
      traumaLevel,
      cameraPosition: { ...currentCameraPosition },
      lookAtPosition: { ...currentLookAtPosition },
      forwardDirectionXZ: { x: forwardX, z: forwardZ },
      rightDirectionXZ: { x: rightX, z: rightZ },
    };
  }

  function applyToThreeCamera(threeCamera) {
    if (!threeCamera || !threeCamera.position) return;
    threeCamera.position.set(currentCameraPosition.x, currentCameraPosition.y, currentCameraPosition.z);
    if (typeof threeCamera.lookAt === 'function') {
      threeCamera.lookAt(currentLookAtPosition.x, currentLookAtPosition.y, currentLookAtPosition.z);
    }
    if (typeof threeCamera.fov === 'number' && Math.abs(threeCamera.fov - currentFovDegrees) > 0.05) {
      threeCamera.fov = currentFovDegrees;
      if (typeof threeCamera.updateProjectionMatrix === 'function') threeCamera.updateProjectionMatrix();
    }
  }

  return {
    config,
    setMountState,
    setMode,
    rotateByDelta,
    zoomByDelta,
    setDesiredDistance,
    getDesiredDistance: () => desiredBaseDistance,
    setOrbitAngles,
    addTraumaShake,
    setWallCollisionResolver: (resolver) => { wallCollisionResolver = typeof resolver === 'function' ? resolver : null; },
    applyOriginShift,
    update,
    getSnapshot,
    applyToThreeCamera,
  };
}
