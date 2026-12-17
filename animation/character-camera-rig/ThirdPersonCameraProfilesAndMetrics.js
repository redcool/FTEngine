// ThirdPersonCameraProfilesAndMetrics.js — 第三人称相机预设档案、老头环室内尺度标准、角色近距半透明与基础阻尼纯数学单元（SPEC-ENG-KISS-001）。

const TWO_PI = Math.PI * 2;

export const INTERIOR_SCALE_METRICS = Object.freeze({
  heroHeightMeters: 1.75,
  standardRoomClearHeightMin: 3.6,
  standardRoomClearHeightRecommended: 4.0,
  standardRoomClearHeightMax: 4.2,
  mechHallClearHeightMin: 5.5,
  mechHallClearHeightRecommended: 6.0,
  mechHallClearHeightMax: 6.5,
  corridorWidthMin: 2.8,
  corridorWidthRecommended: 3.2,
  corridorWidthMax: 3.5,
  stairWidthMin: 2.8,
  stairWidthRecommended: 3.0,
  stairWidthMax: 3.5,
  doorWidthMin: 1.8,
  doorHeightMin: 2.6,
  stairHeadroomMin: 3.2,
  narrowSpaceCameraThresholdMeters: 1.8,
  playerFadeStartDistanceMeters: 0.9,
  playerFadeMinDistanceMeters: 0.35,
  playerFadeMinOpacity: 0.08,
});

export const CAMERA_RIG_MODES = Object.freeze({
  EXPLORATION: 'exploration',
  TACTICAL_ORBIT: 'tactical_orbit',
  PART_AIM_CLOSEUP: 'part_aim_closeup',
});

export const CAMERA_MOUNT_PRESETS = Object.freeze({
  on_foot: Object.freeze({
    pivotHeight: 1.28,
    shoulderOffset: 0.0,
    distance: 5.2,
    minDistance: 2.2,
    maxDistance: 12.0,
    defaultPitch: 0.24,
    fovDegrees: 54,
  }),
  mech: Object.freeze({
    pivotHeight: 3.35,
    shoulderOffset: 0.0,
    distance: 9.2,
    minDistance: 4.0,
    maxDistance: 18.0,
    defaultPitch: 0.28,
    fovDegrees: 58,
  }),
});

export const CAMERA_MODE_DEFAULTS = Object.freeze({
  [CAMERA_RIG_MODES.EXPLORATION]: Object.freeze({
    distanceScale: 1.0,
    pitchOffset: 0.0,
    shoulderScale: 1.0,
    extraShoulderOffset: 0.0,
    lookAheadMeters: 0.0,
    fovDelta: 0,
    followDamping: 0.0,
    orbitDamping: 0.0,
  }),
  [CAMERA_RIG_MODES.TACTICAL_ORBIT]: Object.freeze({
    distanceScale: 1.55,
    pitchOffset: 0.28,
    shoulderScale: 0.0,
    extraShoulderOffset: 0.0,
    lookAheadMeters: 0.0,
    fovDelta: -4,
    followDamping: 7.5,
    orbitDamping: 10.0,
  }),
  [CAMERA_RIG_MODES.PART_AIM_CLOSEUP]: Object.freeze({
    distanceScale: 0.48,
    pitchOffset: -0.06,
    shoulderScale: 1.0,
    extraShoulderOffset: 0.48,
    lookAheadMeters: 1.8,
    fovDelta: -16,
    followDamping: 13.0,
    orbitDamping: 16.0,
  }),
});

export function clampNumber(value, minimumValue, maximumValue) {
  if (value < minimumValue) return minimumValue;
  if (value > maximumValue) return maximumValue;
  return value;
}

export function sanitizeNumber(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

export function dampValue(currentValue, targetValue, dampingLambda, deltaSeconds) {
  // dampingLambda <= 0 表示零滞后直随（根治 3D 眩晕）
  if (dampingLambda <= 0) return targetValue;
  if (deltaSeconds <= 0) return currentValue;
  return currentValue + (targetValue - currentValue) * (1 - Math.exp(-dampingLambda * deltaSeconds));
}

/**
 * 纯线性恒速推进（0 指数缓动拖尾，用于相机滚轮缩放与干脆线性拉近拉远）。
 */
export function moveTowardsLinear(currentValue, targetValue, speedPerSec, deltaSeconds) {
  if (speedPerSec <= 0) return targetValue;
  const maxStep = Math.max(0, speedPerSec * Math.max(0, deltaSeconds));
  const diff = targetValue - currentValue;
  if (Math.abs(diff) <= maxStep) return targetValue;
  return currentValue + Math.sign(diff) * maxStep;
}

export function wrapRadians(angleRadians) {
  let wrapped = (angleRadians + Math.PI) % TWO_PI;
  if (wrapped <= 0) wrapped += TWO_PI;
  return wrapped - Math.PI;
}

export function dampAngle(currentAngle, targetAngle, dampingLambda, deltaSeconds) {
  if (dampingLambda <= 0) return wrapRadians(targetAngle);
  if (deltaSeconds <= 0) return wrapRadians(currentAngle);
  const delta = wrapRadians(targetAngle - currentAngle);
  return wrapRadians(currentAngle + delta * (1 - Math.exp(-dampingLambda * deltaSeconds)));
}

export function validateInteriorScaleMetrics(dimensions = {}, roomType = 'standard_room') {
  const violations = [];
  const minClearHeight =
    roomType === 'mech_hall'
      ? INTERIOR_SCALE_METRICS.mechHallClearHeightMin
      : INTERIOR_SCALE_METRICS.standardRoomClearHeightMin;

  if (dimensions.clearHeight !== undefined && Number(dimensions.clearHeight) < minClearHeight) {
    violations.push(`clearHeight=${dimensions.clearHeight}m < ${minClearHeight}m (${roomType} 最低净高)`);
  }
  if (dimensions.corridorWidth !== undefined && Number(dimensions.corridorWidth) < INTERIOR_SCALE_METRICS.corridorWidthMin) {
    violations.push(`corridorWidth=${dimensions.corridorWidth}m < ${INTERIOR_SCALE_METRICS.corridorWidthMin}m (走廊最低净宽)`);
  }
  if (dimensions.stairWidth !== undefined && Number(dimensions.stairWidth) < INTERIOR_SCALE_METRICS.stairWidthMin) {
    violations.push(`stairWidth=${dimensions.stairWidth}m < ${INTERIOR_SCALE_METRICS.stairWidthMin}m (楼梯最低净宽)`);
  }
  if (dimensions.stairHeadroom !== undefined && Number(dimensions.stairHeadroom) < INTERIOR_SCALE_METRICS.stairHeadroomMin) {
    violations.push(`stairHeadroom=${dimensions.stairHeadroom}m < ${INTERIOR_SCALE_METRICS.stairHeadroomMin}m (楼梯最低净空)`);
  }
  if (dimensions.doorWidth !== undefined && Number(dimensions.doorWidth) < INTERIOR_SCALE_METRICS.doorWidthMin) {
    violations.push(`doorWidth=${dimensions.doorWidth}m < ${INTERIOR_SCALE_METRICS.doorWidthMin}m (门洞最低净宽)`);
  }
  if (dimensions.doorHeight !== undefined && Number(dimensions.doorHeight) < INTERIOR_SCALE_METRICS.doorHeightMin) {
    violations.push(`doorHeight=${dimensions.doorHeight}m < ${INTERIOR_SCALE_METRICS.doorHeightMin}m (门洞最低净高)`);
  }
  return { valid: violations.length === 0, roomType, violations, metrics: INTERIOR_SCALE_METRICS };
}

export function applyCharacterFadeOpacity(rootObject, opacity) {
  const clampedOpacity = clampNumber(sanitizeNumber(opacity, 1), 0, 1);
  if (!rootObject || typeof rootObject !== 'object') {
    return { appliedOpacity: clampedOpacity, affectedMaterials: 0, restoredOpaque: clampedOpacity >= 0.999 };
  }

  const restoreOpaque = clampedOpacity >= 0.999;
  const visitedMaterials = new Set();

  const applyToMaterial = (mat) => {
    if (!mat || typeof mat !== 'object' || visitedMaterials.has(mat)) return;
    visitedMaterials.add(mat);
    if (!mat.userData || typeof mat.userData !== 'object') mat.userData = {};
    if (!mat.userData.__ftOrigFadeState) {
      mat.userData.__ftOrigFadeState = {
        transparent: Boolean(mat.transparent),
        opacity: Number.isFinite(mat.opacity) ? mat.opacity : 1.0,
        depthWrite: mat.depthWrite !== undefined ? Boolean(mat.depthWrite) : true,
      };
    }

    const orig = mat.userData.__ftOrigFadeState;
    if (restoreOpaque) {
      mat.transparent = orig.transparent;
      mat.opacity = orig.opacity;
      if (mat.depthWrite !== undefined) mat.depthWrite = orig.depthWrite;
      delete mat.userData.__ftOrigFadeState;
    } else {
      mat.transparent = true;
      mat.opacity = Number((orig.opacity * clampedOpacity).toFixed(4));
      if (mat.depthWrite !== undefined) mat.depthWrite = clampedOpacity >= 0.45 ? orig.depthWrite : false;
    }
    if ('needsUpdate' in mat) mat.needsUpdate = true;
  };

  const visitNode = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.material)) {
      for (let i = 0; i < node.material.length; i += 1) applyToMaterial(node.material[i]);
    } else if (node.material) {
      applyToMaterial(node.material);
    }
  };

  if (typeof rootObject.traverse === 'function') {
    rootObject.traverse(visitNode);
  } else {
    const stack = [rootObject];
    while (stack.length > 0) {
      const cur = stack.pop();
      visitNode(cur);
      if (Array.isArray(cur.children)) {
        for (let i = 0; i < cur.children.length; i += 1) stack.push(cur.children[i]);
      }
    }
  }

  return { appliedOpacity: clampedOpacity, affectedMaterials: visitedMaterials.size, restoredOpaque: restoreOpaque };
}

export const CAMERA_PITCH_LIMITS_RAD = Object.freeze({
  MIN: (-65 * Math.PI) / 180,
  MAX: (75 * Math.PI) / 180,
});

export function createThirdPersonCameraConfig(options = {}) {
  const mountPresetKey = options.mountPreset === 'mech' ? 'mech' : 'on_foot';
  const baseMount = CAMERA_MOUNT_PRESETS[mountPresetKey];
  // 决策 #87：严格钳制俯仰角于 [-65°, +75°] 远离 ±90° 万向节奇点，根治室内大幅上下移鼠突变翻转
  const minPitchRadians = clampNumber(sanitizeNumber(options.minPitchRadians, CAMERA_PITCH_LIMITS_RAD.MIN), CAMERA_PITCH_LIMITS_RAD.MIN, 0.2);
  const maxPitchRadians = clampNumber(sanitizeNumber(options.maxPitchRadians, CAMERA_PITCH_LIMITS_RAD.MAX), minPitchRadians + 0.1, CAMERA_PITCH_LIMITS_RAD.MAX);
  const rawWallMargin = options.collisionMarginMeters !== undefined ? options.collisionMarginMeters : options.wallMarginMeters;
  const wallMarginMeters = clampNumber(sanitizeNumber(rawWallMargin, 0.25), 0.05, 2.0);
  const rawPullIn = options.pullInDamping !== undefined ? options.pullInDamping : options.pullbackInDamping;
  const pullInDamping = rawPullIn !== undefined ? Math.max(0, sanitizeNumber(rawPullIn, 0)) : 0;
  const rawPullOut = options.pullOutDamping !== undefined ? options.pullOutDamping : options.pullbackOutDamping;
  const pullOutDamping = Math.max(0, sanitizeNumber(rawPullOut, 6.0));
  const nearHideDistanceMeters = clampNumber(sanitizeNumber(options.nearHideDistanceMeters, 0.85), 0.3, 2.2);
  const nearFadeStartDistanceMeters = clampNumber(
    sanitizeNumber(options.nearFadeStartDistanceMeters, Math.max(1.15, nearHideDistanceMeters + 0.3)),
    nearHideDistanceMeters + 0.05,
    3.5
  );
  const rawPullOutDelay = options.pullOutDelaySec !== undefined ? options.pullOutDelaySec : options.wallRecoveryDelaySeconds;
  const pullOutDelaySec = clampNumber(sanitizeNumber(rawPullOutDelay, 0.12), 0, 1.0);
  const pullOutRecoverSpeed = Math.max(0.5, sanitizeNumber(options.pullOutRecoverSpeed, 10.0));
  const narrowSpaceThreshold = clampNumber(sanitizeNumber(options.narrowSpaceThreshold, INTERIOR_SCALE_METRICS.narrowSpaceCameraThresholdMeters), 0.6, 4.0);
  const fadeStartDist = clampNumber(sanitizeNumber(options.fadeStartDist, INTERIOR_SCALE_METRICS.playerFadeStartDistanceMeters), 0.4, 2.5);
  const fadeMinDist = clampNumber(sanitizeNumber(options.fadeMinDist, INTERIOR_SCALE_METRICS.playerFadeMinDistanceMeters), 0.15, Math.max(0.2, fadeStartDist - 0.1));
  const minOpacity = clampNumber(sanitizeNumber(options.minOpacity, INTERIOR_SCALE_METRICS.playerFadeMinOpacity), 0.0, 0.5);

  return Object.freeze({
    initialMode: Object.values(CAMERA_RIG_MODES).includes(options.initialMode) ? options.initialMode : CAMERA_RIG_MODES.EXPLORATION,
    initialMountPreset: mountPresetKey,
    minPitchRadians,
    maxPitchRadians,
    wallMarginMeters,
    collisionMarginMeters: wallMarginMeters,
    collisionProbeRadiusMeters: clampNumber(sanitizeNumber(options.collisionProbeRadiusMeters, 0.22), 0, 0.75),
    enableMultiRaySphereApprox: options.enableMultiRaySphereApprox !== false,
    minPullbackDistanceMeters: clampNumber(sanitizeNumber(options.minPullbackDistanceMeters, fadeMinDist), 0.2, 3.0),
    pullbackInDamping: pullInDamping,
    pullInDamping,
    pullbackOutDamping: pullOutDamping,
    pullOutDamping,
    wallRecoveryDelaySeconds: pullOutDelaySec,
    pullOutDelaySec,
    pullOutRecoverSpeed,
    enableIndoorShoulderBias: options.enableIndoorShoulderBias !== false,
    narrowSpaceThreshold,
    indoorShoulderBiasX: clampNumber(sanitizeNumber(options.indoorShoulderBiasX, 0.32), -0.8, 0.8),
    indoorShoulderBiasY: clampNumber(sanitizeNumber(options.indoorShoulderBiasY, 0.12), -0.4, 0.5),
    indoorShoulderBiasDamping: Math.max(0, sanitizeNumber(options.indoorShoulderBiasDamping, 10.0)),
    fadeStartDist,
    fadeMinDist,
    minOpacity,
    zoomDamping: 0,
    linearZoomSpeedMps: Math.max(0, sanitizeNumber(options.linearZoomSpeedMps, 0)),
    nearFadeStartDistanceMeters,
    nearHideDistanceMeters,
    mountTransitionDamping: Math.max(0, sanitizeNumber(options.mountTransitionDamping, 7.0)),
    followDampingOverride: options.followDamping !== undefined ? Math.max(0, sanitizeNumber(options.followDamping, 0)) : null,
    orbitDampingOverride: options.orbitDamping !== undefined ? Math.max(0, sanitizeNumber(options.orbitDamping, 0)) : null,
    shoulderOffsetOverride: options.shoulderOffset !== undefined ? sanitizeNumber(options.shoulderOffset, 0) : null,
    lookAheadMetersOverride: options.lookAheadMeters !== undefined ? sanitizeNumber(options.lookAheadMeters, 0) : null,
    minDistanceOverride: options.minDistance !== undefined ? Math.max(0.5, sanitizeNumber(options.minDistance, baseMount.minDistance)) : null,
    maxDistanceOverride: options.maxDistance !== undefined ? Math.max(1.0, sanitizeNumber(options.maxDistance, baseMount.maxDistance)) : null,
    initialDistanceOverride: options.distance !== undefined ? Math.max(0.5, sanitizeNumber(options.distance, baseMount.distance)) : null,
    traumaDecayRate: Math.max(0.2, sanitizeNumber(options.traumaDecayRate, 2.6)),
    maxShakeOffsetMeters: clampNumber(sanitizeNumber(options.maxShakeOffsetMeters, 0.22), 0, 1.0),
    initialYawRadians: sanitizeNumber(options.initialYawRadians, 0),
    initialPitchRadians: clampNumber(sanitizeNumber(options.initialPitchRadians, baseMount.defaultPitch), minPitchRadians, maxPitchRadians),
  });
}
