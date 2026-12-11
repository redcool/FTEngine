// ThirdPersonFollowCamera.js — 魂系（艾尔登法环级）& Xeno 第三人称背后相机构件（纯数学无 DOM 依赖 + 可选 DOM 输入绑定）。
// 职责：
//   1. 紧盯角色躯干中心、默认 followDamping=0 / orbitDamping=0 / shoulderOffset=0 根治 3D 眩晕。
//   2. 鼠标滚轮平滑拉近拉远并记忆玩家 desiredDistance，支持徒步/机甲高度过渡及三态无缝切换。
//   3. 进建筑/洞穴/多层废楼狭小空间三件套（决策 #42 Phase E）：
//      - < 1.8m 狭小空间平滑引入轻过肩偏置（indoorShoulderBias），防主角后脑勺堵死视野，离开后归零；
//      - < 0.9m 极近距单调输出角色渐变半透明（playerFadeOpacity [0.08..1.0]）并附 applyCharacterFadeOpacity 辅助复原；
//      - 5 射线球体防穿墙遇阻 1 帧瞬切墙内碰撞点 + 离阻短滞回（0.12s）平滑回弹，杜绝门框/立柱抽搐。
//   4. 导出全工作室统一室内空间尺度硬标准 INTERIOR_SCALE_METRICS 及校验函数，原生支持 100m 原点漂移（applyOriginShift）。

const TWO_PI = Math.PI * 2;

/**
 * 全工作室老头环模式（保留实体屋顶 + 摄影机直接进墙内）室内/洞穴/多层废楼空间尺度硬标准。
 * 按主角身高 ~1.75m 定标，供 FTEditor、关卡校验器与各游戏项目统一引用。
 */
export const INTERIOR_SCALE_METRICS = Object.freeze({
  heroHeightMeters: 1.75,
  // 普通室内 / 洞穴净层高（米）
  standardRoomClearHeightMin: 3.6,
  standardRoomClearHeightRecommended: 4.0,
  standardRoomClearHeightMax: 4.2,
  // 机甲整备库 / 大型废楼大厅净层高（米）
  mechHallClearHeightMin: 5.5,
  mechHallClearHeightRecommended: 6.0,
  mechHallClearHeightMax: 6.5,
  // 走廊与楼梯间净宽（米）
  corridorWidthMin: 2.8,
  corridorWidthRecommended: 3.2,
  corridorWidthMax: 3.5,
  stairWidthMin: 2.8,
  stairWidthRecommended: 3.0,
  stairWidthMax: 3.5,
  // 门洞与楼梯净空（米）
  doorWidthMin: 1.8,
  doorHeightMin: 2.6,
  stairHeadroomMin: 3.2,
  // 狭小空间摄影机触发阈值与近距半透明区间（米）
  narrowSpaceCameraThresholdMeters: 1.8,
  playerFadeStartDistanceMeters: 0.9,
  playerFadeMinDistanceMeters: 0.35,
  playerFadeMinOpacity: 0.08,
});

/**
 * 校验单个室内空间/洞穴/走廊/门洞/楼梯是否符合 INTERIOR_SCALE_METRICS 硬标准。
 * @param {{ clearHeight?: number, corridorWidth?: number, doorWidth?: number, doorHeight?: number, stairWidth?: number, stairHeadroom?: number }} dimensions - 待检尺寸（米）。
 * @param {'standard_room' | 'mech_hall' | 'corridor' | 'stairwell'} [roomType='standard_room'] - 空间类型。
 * @returns {{ valid: boolean, roomType: string, violations: string[], metrics: typeof INTERIOR_SCALE_METRICS }}
 */
export function validateInteriorScaleMetrics(dimensions = {}, roomType = 'standard_room') {
  const violations = [];
  const minClearHeight =
    roomType === 'mech_hall'
      ? INTERIOR_SCALE_METRICS.mechHallClearHeightMin
      : INTERIOR_SCALE_METRICS.standardRoomClearHeightMin;

  if (dimensions.clearHeight !== undefined && Number(dimensions.clearHeight) < minClearHeight) {
    violations.push(
      `clearHeight=${dimensions.clearHeight}m < ${minClearHeight}m (${roomType} 最低净高)`
    );
  }
  if (
    dimensions.corridorWidth !== undefined &&
    Number(dimensions.corridorWidth) < INTERIOR_SCALE_METRICS.corridorWidthMin
  ) {
    violations.push(
      `corridorWidth=${dimensions.corridorWidth}m < ${INTERIOR_SCALE_METRICS.corridorWidthMin}m (走廊最低净宽)`
    );
  }
  if (
    dimensions.stairWidth !== undefined &&
    Number(dimensions.stairWidth) < INTERIOR_SCALE_METRICS.stairWidthMin
  ) {
    violations.push(
      `stairWidth=${dimensions.stairWidth}m < ${INTERIOR_SCALE_METRICS.stairWidthMin}m (楼梯最低净宽)`
    );
  }
  if (
    dimensions.stairHeadroom !== undefined &&
    Number(dimensions.stairHeadroom) < INTERIOR_SCALE_METRICS.stairHeadroomMin
  ) {
    violations.push(
      `stairHeadroom=${dimensions.stairHeadroom}m < ${INTERIOR_SCALE_METRICS.stairHeadroomMin}m (楼梯最低净空)`
    );
  }
  if (
    dimensions.doorWidth !== undefined &&
    Number(dimensions.doorWidth) < INTERIOR_SCALE_METRICS.doorWidthMin
  ) {
    violations.push(
      `doorWidth=${dimensions.doorWidth}m < ${INTERIOR_SCALE_METRICS.doorWidthMin}m (门洞最低净宽)`
    );
  }
  if (
    dimensions.doorHeight !== undefined &&
    Number(dimensions.doorHeight) < INTERIOR_SCALE_METRICS.doorHeightMin
  ) {
    violations.push(
      `doorHeight=${dimensions.doorHeight}m < ${INTERIOR_SCALE_METRICS.doorHeightMin}m (门洞最低净高)`
    );
  }

  return {
    valid: violations.length === 0,
    roomType,
    violations,
    metrics: INTERIOR_SCALE_METRICS,
  };
}

/**
 * 将极近距渐变半透明因子安全应用至主角层级（支持 Three.js Object3D 或任意鸭子类型节点树）。
 * 当 opacity >= 0.999 时自动还原每个材质原始 transparent/opacity/depthWrite，零永久污染。
 * @param {object} rootObject - 主角根节点（支持 traverse 或 children 遍历）。
 * @param {number} opacity - 目标不透明度（[0.08..1.0]）。
 * @returns {{ appliedOpacity: number, affectedMaterials: number, restoredOpaque: boolean }}
 */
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
    if (!mat.userData || typeof mat.userData !== 'object') {
      mat.userData = {};
    }
    if (!mat.userData.__ftOrigFadeState) {
      mat.userData.__ftOrigFadeState = {
        transparent: Boolean(mat.transparent),
        opacity: Number.isFinite(mat.opacity) ? mat.opacity : 1.0,
        depthWrite: mat.depthWrite !== undefined ? Boolean(mat.depthWrite) : true,
      };
    }

    if (restoreOpaque) {
      const orig = mat.userData.__ftOrigFadeState;
      mat.transparent = orig.transparent;
      mat.opacity = orig.opacity;
      if (mat.depthWrite !== undefined) {
        mat.depthWrite = orig.depthWrite;
      }
      delete mat.userData.__ftOrigFadeState;
    } else {
      const orig = mat.userData.__ftOrigFadeState;
      mat.transparent = true;
      mat.opacity = Number((orig.opacity * clampedOpacity).toFixed(4));
      if (mat.depthWrite !== undefined) {
        mat.depthWrite = clampedOpacity >= 0.45 ? orig.depthWrite : false;
      }
    }
    if ('needsUpdate' in mat) {
      mat.needsUpdate = true;
    }
  };

  const visitNode = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.material)) {
      for (let i = 0; i < node.material.length; i += 1) {
        applyToMaterial(node.material[i]);
      }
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
        for (let i = 0; i < cur.children.length; i += 1) {
          stack.push(cur.children[i]);
        }
      }
    }
  }

  return {
    appliedOpacity: clampedOpacity,
    affectedMaterials: visitedMaterials.size,
    restoredOpaque: restoreOpaque,
  };
}

export const CAMERA_RIG_MODES = Object.freeze({
  EXPLORATION: 'exploration',
  TACTICAL_ORBIT: 'tactical_orbit',
  PART_AIM_CLOSEUP: 'part_aim_closeup',
});

export const CAMERA_MOUNT_PRESETS = Object.freeze({
  on_foot: Object.freeze({
    pivotHeight: 1.55,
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

function clampNumber(value, minimumValue, maximumValue) {
  if (value < minimumValue) return minimumValue;
  if (value > maximumValue) return maximumValue;
  return value;
}

function sanitizeNumber(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function dampValue(currentValue, targetValue, dampingLambda, deltaSeconds) {
  // dampingLambda <= 0 表示零滞后直随（根治 3D 眩晕；绝不能返回 currentValue 导致相机冻结！）
  if (dampingLambda <= 0) return targetValue;
  if (deltaSeconds <= 0) return currentValue;
  const factor = 1 - Math.exp(-dampingLambda * deltaSeconds);
  return currentValue + (targetValue - currentValue) * factor;
}

function wrapRadians(angleRadians) {
  let wrapped = (angleRadians + Math.PI) % TWO_PI;
  if (wrapped <= 0) wrapped += TWO_PI;
  return wrapped - Math.PI;
}

function dampAngle(currentAngle, targetAngle, dampingLambda, deltaSeconds) {
  // dampingLambda <= 0 表示零滞后直随，直接贴合目标轨道角
  if (dampingLambda <= 0) return wrapRadians(targetAngle);
  if (deltaSeconds <= 0) return wrapRadians(currentAngle);
  const delta = wrapRadians(targetAngle - currentAngle);
  const factor = 1 - Math.exp(-dampingLambda * deltaSeconds);
  return wrapRadians(currentAngle + delta * factor);
}

/**
 * 构建并标准化第三人称背后相机配置。
 * @param {object} [options] - 初始配置。
 * @returns {object} 冻结配置对象。
 */
export function createThirdPersonCameraConfig(options = {}) {
  const mountPresetKey = options.mountPreset === 'mech' ? 'mech' : 'on_foot';
  const baseMount = CAMERA_MOUNT_PRESETS[mountPresetKey];

  const minPitchRadians = clampNumber(sanitizeNumber(options.minPitchRadians, -0.35), -1.35, 0.2);
  const maxPitchRadians = clampNumber(
    sanitizeNumber(options.maxPitchRadians, 1.18),
    minPitchRadians + 0.1,
    1.45
  );

  const rawWallMargin =
    options.collisionMarginMeters !== undefined
      ? options.collisionMarginMeters
      : options.wallMarginMeters;
  const wallMarginMeters = clampNumber(sanitizeNumber(rawWallMargin, 0.25), 0.05, 2.0);
  const rawPullIn =
    options.pullInDamping !== undefined ? options.pullInDamping : options.pullbackInDamping;
  const pullInDamping = rawPullIn !== undefined ? Math.max(0, sanitizeNumber(rawPullIn, 0)) : 0;
  const rawPullOut =
    options.pullOutDamping !== undefined ? options.pullOutDamping : options.pullbackOutDamping;
  const pullOutDamping = Math.max(0, sanitizeNumber(rawPullOut, 6.0));
  const nearHideDistanceMeters = clampNumber(
    sanitizeNumber(options.nearHideDistanceMeters, 0.85),
    0.3,
    2.2
  );
  const nearFadeStartDistanceMeters = clampNumber(
    sanitizeNumber(options.nearFadeStartDistanceMeters, Math.max(1.15, nearHideDistanceMeters + 0.3)),
    nearHideDistanceMeters + 0.05,
    3.5
  );

  const rawPullOutDelay =
    options.pullOutDelaySec !== undefined
      ? options.pullOutDelaySec
      : options.wallRecoveryDelaySeconds;
  const pullOutDelaySec = clampNumber(sanitizeNumber(rawPullOutDelay, 0.12), 0, 1.0);
  const pullOutRecoverSpeed = Math.max(
    0.5,
    sanitizeNumber(options.pullOutRecoverSpeed, 10.0)
  );
  const narrowSpaceThreshold = clampNumber(
    sanitizeNumber(options.narrowSpaceThreshold, INTERIOR_SCALE_METRICS.narrowSpaceCameraThresholdMeters),
    0.6,
    4.0
  );
  const fadeStartDist = clampNumber(
    sanitizeNumber(options.fadeStartDist, INTERIOR_SCALE_METRICS.playerFadeStartDistanceMeters),
    0.4,
    2.5
  );
  const fadeMinDist = clampNumber(
    sanitizeNumber(options.fadeMinDist, INTERIOR_SCALE_METRICS.playerFadeMinDistanceMeters),
    0.15,
    Math.max(0.2, fadeStartDist - 0.1)
  );
  const minOpacity = clampNumber(
    sanitizeNumber(options.minOpacity, INTERIOR_SCALE_METRICS.playerFadeMinOpacity),
    0.0,
    0.5
  );

  return Object.freeze({
    initialMode: Object.values(CAMERA_RIG_MODES).includes(options.initialMode)
      ? options.initialMode
      : CAMERA_RIG_MODES.EXPLORATION,
    initialMountPreset: mountPresetKey,
    minPitchRadians,
    maxPitchRadians,
    wallMarginMeters,
    collisionMarginMeters: wallMarginMeters,
    collisionProbeRadiusMeters: clampNumber(
      sanitizeNumber(options.collisionProbeRadiusMeters, 0.22),
      0,
      0.75
    ),
    enableMultiRaySphereApprox: options.enableMultiRaySphereApprox !== false,
    minPullbackDistanceMeters: clampNumber(
      sanitizeNumber(options.minPullbackDistanceMeters, fadeMinDist),
      0.2,
      3.0
    ),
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
    zoomDamping: Math.max(0, sanitizeNumber(options.zoomDamping, 0)),
    nearFadeStartDistanceMeters,
    nearHideDistanceMeters,
    mountTransitionDamping: Math.max(0, sanitizeNumber(options.mountTransitionDamping, 7.0)),
    followDampingOverride:
      options.followDamping !== undefined ? Math.max(0, sanitizeNumber(options.followDamping, 0)) : null,
    orbitDampingOverride:
      options.orbitDamping !== undefined ? Math.max(0, sanitizeNumber(options.orbitDamping, 0)) : null,
    shoulderOffsetOverride:
      options.shoulderOffset !== undefined ? sanitizeNumber(options.shoulderOffset, 0) : null,
    lookAheadMetersOverride:
      options.lookAheadMeters !== undefined ? sanitizeNumber(options.lookAheadMeters, 0) : null,
    minDistanceOverride:
      options.minDistance !== undefined ? Math.max(0.5, sanitizeNumber(options.minDistance, baseMount.minDistance)) : null,
    maxDistanceOverride:
      options.maxDistance !== undefined ? Math.max(1.0, sanitizeNumber(options.maxDistance, baseMount.maxDistance)) : null,
    initialDistanceOverride:
      options.distance !== undefined ? Math.max(0.5, sanitizeNumber(options.distance, baseMount.distance)) : null,
    traumaDecayRate: Math.max(0.2, sanitizeNumber(options.traumaDecayRate, 2.6)),
    maxShakeOffsetMeters: clampNumber(sanitizeNumber(options.maxShakeOffsetMeters, 0.22), 0, 1.0),
    initialYawRadians: sanitizeNumber(options.initialYawRadians, 0),
    initialPitchRadians: clampNumber(
      sanitizeNumber(options.initialPitchRadians, baseMount.defaultPitch),
      minPitchRadians,
      maxPitchRadians
    ),
  });
}

/**
 * 创建第三人称背后跟随相机控制器（纯数学计算，零 DOM / WebGL 依赖）。
 * @param {object} [options] - 配置与可选障碍物防穿墙回调 wallCollisionResolver。
 * @returns {object} ThirdPersonFollowCamera 控制器实例。
 */
export function createThirdPersonFollowCamera(options = {}) {
  const config = createThirdPersonCameraConfig(options);
  let wallCollisionResolver =
    typeof options.wallCollisionResolver === 'function' ? options.wallCollisionResolver : null;

  let currentMode = config.initialMode;
  let activeMountPresetName = config.initialMountPreset;
  let targetMountProfile = { ...CAMERA_MOUNT_PRESETS[activeMountPresetName] };
  if (config.minDistanceOverride !== null) {
    targetMountProfile.minDistance = config.minDistanceOverride;
  }
  if (config.maxDistanceOverride !== null) {
    targetMountProfile.maxDistance = Math.max(
      targetMountProfile.minDistance + 0.5,
      config.maxDistanceOverride
    );
  }

  let currentPivotHeight = targetMountProfile.pivotHeight;
  let currentShoulderOffset = targetMountProfile.shoulderOffset;
  let desiredBaseDistance = clampNumber(
    config.initialDistanceOverride !== null
      ? config.initialDistanceOverride
      : targetMountProfile.distance,
    targetMountProfile.minDistance,
    targetMountProfile.maxDistance
  );
  let smoothedDesiredDistance = desiredBaseDistance;
  let currentFovDegrees = targetMountProfile.fovDegrees;

  let targetYawRadians = wrapRadians(config.initialYawRadians);
  let currentYawRadians = targetYawRadians;
  let targetPitchRadians = config.initialPitchRadians;
  let currentPitchRadians = targetPitchRadians;

  // 实际渲染视距（受墙体防穿墙拉近影响）与遮挡防抖计时器
  let currentDistance = desiredBaseDistance;
  let isWallPullbackActive = false;
  let lastWallBlockedDistance = null;
  let wallClearElapsedSeconds = config.pullOutDelaySec;
  let currentIndoorBiasX = 0;
  let currentIndoorBiasY = 0;

  const currentPivotPosition = { x: 0, y: currentPivotHeight, z: 0 };
  const currentLookAtPosition = { x: 0, y: currentPivotHeight, z: 0 };
  const currentCameraPosition = { x: 0, y: currentPivotHeight + 2, z: -currentDistance };
  let isPivotInitialized = false;

  // 模式覆盖目标（用于 tactical_orbit 战场焦点或 part_aim_closeup 部位锁定点）
  let modeFocusOverride = null;
  let modeDistanceOverride = null;
  let modePitchOverride = null;
  let modeYawOverride = null;

  // 零漂移创伤微震状态
  let traumaLevel = 0;
  let shakeTimeAccumulator = 0;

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

  function extractHitDistance(rawResult) {
    if (rawResult === null || rawResult === undefined || rawResult === false) {
      return null;
    }
    if (typeof rawResult === 'number') {
      return Number.isFinite(rawResult) && rawResult >= 0 ? rawResult : null;
    }
    if (typeof rawResult === 'object' && rawResult.hit && Number.isFinite(rawResult.hitDistance)) {
      return rawResult.hitDistance >= 0 ? rawResult.hitDistance : null;
    }
    return null;
  }

  function resolveWallPullbackDistance(
    pivotPosition,
    desiredCamPosition,
    desiredDistance,
    rightAxisXZ,
    pitchRadians
  ) {
    if (!wallCollisionResolver) {
      return { blocked: false, allowedDistance: desiredDistance, hitDistance: null };
    }

    // 构造与视线正交的球体近似探针基底（中心 + ±right + ±up 共 5 条圆锥射线，防止门框/墙角擦边穿模）
    const probeOffsets = [{ r: 0, u: 0 }];
    const probeRadius = config.collisionProbeRadiusMeters;
    if (config.enableMultiRaySphereApprox && probeRadius > 1e-4) {
      probeOffsets.push(
        { r: probeRadius, u: 0 },
        { r: -probeRadius, u: 0 },
        { r: 0, u: probeRadius },
        { r: 0, u: -probeRadius }
      );
    }

    const rx = rightAxisXZ ? rightAxisXZ.x : 1;
    const rz = rightAxisXZ ? rightAxisXZ.z : 0;
    const fx = Math.sin(currentYawRadians);
    const fz = Math.cos(currentYawRadians);
    const sinP = Math.sin(pitchRadians);
    const cosP = Math.cos(pitchRadians);
    // 与视线方向 (-fx*cosP, sinP, -fz*cosP) 正交的相机上轴
    const ux = fx * sinP;
    const uy = cosP;
    const uz = fz * sinP;

    let closestHitDistance = null;
    for (const offset of probeOffsets) {
      // 起点用 0.35 倍半径偏移防胸口嵌墙误报，终点用 1.0 倍半径覆盖近裁剪面球体体积
      const originOffsetR = offset.r * 0.35;
      const originOffsetU = offset.u * 0.35;
      const probeOrigin = {
        x: pivotPosition.x + rx * originOffsetR + ux * originOffsetU,
        y: pivotPosition.y + uy * originOffsetU,
        z: pivotPosition.z + rz * originOffsetR + uz * originOffsetU,
      };
      const probeTarget = {
        x: desiredCamPosition.x + rx * offset.r + ux * offset.u,
        y: desiredCamPosition.y + uy * offset.u,
        z: desiredCamPosition.z + rz * offset.r + uz * offset.u,
      };
      const probeLen = Math.hypot(
        probeTarget.x - probeOrigin.x,
        probeTarget.y - probeOrigin.y,
        probeTarget.z - probeOrigin.z
      );
      const rawResult = wallCollisionResolver(
        probeOrigin,
        probeTarget,
        Math.max(desiredDistance, probeLen)
      );
      const hitDist = extractHitDistance(rawResult);
      if (hitDist !== null && hitDist < desiredDistance) {
        if (closestHitDistance === null || hitDist < closestHitDistance) {
          closestHitDistance = hitDist;
        }
      }
    }

    if (closestHitDistance === null) {
      return { blocked: false, allowedDistance: desiredDistance, hitDistance: null };
    }

    return {
      blocked: true,
      hitDistance: closestHitDistance,
      allowedDistance: clampNumber(
        closestHitDistance - config.collisionMarginMeters,
        config.minPullbackDistanceMeters,
        desiredDistance
      ),
    };
  }

  /**
   * 切换徒步 / 机甲高度档案或传入自定义挂载参数（高度与视距自动平滑过渡）。
   * @param {'on_foot' | 'mech' | object} presetOrCustom - 预设名或自定义参数对象。
   */
  function setMountState(presetOrCustom) {
    if (typeof presetOrCustom === 'string') {
      const preset = CAMERA_MOUNT_PRESETS[presetOrCustom];
      if (!preset) {
        throw new Error(`未知相机挂载预设: ${presetOrCustom}`);
      }
      activeMountPresetName = presetOrCustom;
      targetMountProfile = { ...preset };
      desiredBaseDistance = clampNumber(
        preset.distance,
        preset.minDistance,
        preset.maxDistance
      );
      return;
    }
    if (presetOrCustom && typeof presetOrCustom === 'object') {
      activeMountPresetName = 'custom';
      targetMountProfile = {
        ...targetMountProfile,
        ...presetOrCustom,
      };
      if (Number.isFinite(presetOrCustom.distance)) {
        desiredBaseDistance = clampNumber(
          presetOrCustom.distance,
          targetMountProfile.minDistance,
          targetMountProfile.maxDistance
        );
      }
    }
  }

  /**
   * 切换相机状态机模式（exploration / tactical_orbit / part_aim_closeup）。
   * @param {string} nextMode - 目标模式。
   * @param {{ focusTarget?: { x: number, y: number, z: number } | null, distance?: number | null, yawRadians?: number | null, pitchRadians?: number | null }} [overrides] - 可选模式焦点与轨道覆盖。
   */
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
    modeYawOverride = Number.isFinite(overrides.yawRadians)
      ? wrapRadians(Number(overrides.yawRadians))
      : null;
    if (modeYawOverride !== null) {
      targetYawRadians = modeYawOverride;
    }
  }

  /**
   * 按增量旋转轨道偏航角与俯仰角（用于鼠标拖拽/触屏旋转）。
   * @param {number} deltaYawRadians - 水平偏航增量（弧度）。
   * @param {number} deltaPitchRadians - 垂直俯仰增量（弧度）。
   */
  function rotateByDelta(deltaYawRadians, deltaPitchRadians) {
    targetYawRadians = wrapRadians(targetYawRadians + sanitizeNumber(deltaYawRadians, 0));
    targetPitchRadians = clampNumber(
      targetPitchRadians + sanitizeNumber(deltaPitchRadians, 0),
      config.minPitchRadians,
      config.maxPitchRadians
    );
    modeYawOverride = null;
    modePitchOverride = null;
  }

  /**
   * 按增量缩放探索视距（正值拉远，负值拉近），并记忆玩家期望距离 desiredDistance。
   * @param {number} deltaDistanceMeters - 视距增量（米）。
   */
  function zoomByDelta(deltaDistanceMeters) {
    desiredBaseDistance = clampNumber(
      desiredBaseDistance + sanitizeNumber(deltaDistanceMeters, 0),
      targetMountProfile.minDistance,
      targetMountProfile.maxDistance
    );
  }

  /**
   * 直接设定玩家期望视距（自动限幅到当前挂载档案 [minDistance, maxDistance]）。
   * @param {number} distanceMeters - 目标视距（米）。
   */
  function setDesiredDistance(distanceMeters) {
    desiredBaseDistance = clampNumber(
      sanitizeNumber(distanceMeters, desiredBaseDistance),
      targetMountProfile.minDistance,
      targetMountProfile.maxDistance
    );
  }

  function getDesiredDistance() {
    return desiredBaseDistance;
  }

  /**
   * 立即设置轨道角度（可选 instant 跳过阻尼）。
   * @param {number} yawRadians - 目标偏航角。
   * @param {number} [pitchRadians] - 目标俯仰角。
   * @param {boolean} [instant=false] - 是否立即生效。
   */
  function setOrbitAngles(yawRadians, pitchRadians = targetPitchRadians, instant = false) {
    targetYawRadians = wrapRadians(sanitizeNumber(yawRadians, targetYawRadians));
    targetPitchRadians = clampNumber(
      sanitizeNumber(pitchRadians, targetPitchRadians),
      config.minPitchRadians,
      config.maxPitchRadians
    );
    if (instant) {
      currentYawRadians = targetYawRadians;
      currentPitchRadians = targetPitchRadians;
    }
  }

  /**
   * 叠加零漂移创伤微震（用于开火后坐力或受击反馈）。
   * @param {number} amount - 创伤强度（建议 0.1~1.0）。
   */
  function addTraumaShake(amount) {
    traumaLevel = clampNumber(traumaLevel + Math.max(0, sanitizeNumber(amount, 0)), 0, 1);
  }

  /**
   * 注入或替换障碍防穿墙检测回调。
   * @param {Function | null} resolver - 碰撞解析函数。
   */
  function setWallCollisionResolver(resolver) {
    wallCollisionResolver = typeof resolver === 'function' ? resolver : null;
  }

  /**
   * 配合大世界原点漂移同步平移相机历史坐标，零闪烁跳动。
   * @param {number} offsetX - X 偏移。
   * @param {number} offsetY - Y 偏移。
   * @param {number} offsetZ - Z 偏移。
   */
  function applyOriginShift(offsetX, offsetY, offsetZ) {
    const dx = sanitizeNumber(offsetX, 0);
    const dy = sanitizeNumber(offsetY, 0);
    const dz = sanitizeNumber(offsetZ, 0);
    currentPivotPosition.x += dx;
    currentPivotPosition.y += dy;
    currentPivotPosition.z += dz;
    currentLookAtPosition.x += dx;
    currentLookAtPosition.y += dy;
    currentLookAtPosition.z += dz;
    currentCameraPosition.x += dx;
    currentCameraPosition.y += dy;
    currentCameraPosition.z += dz;
    if (modeFocusOverride) {
      modeFocusOverride.x += dx;
      modeFocusOverride.y += dy;
      modeFocusOverride.z += dz;
    }
  }

  /**
   * 推进相机一帧状态计算（纯数学，返回可直接喂给任意渲染后端的状态快照）。
   * @param {number} deltaSeconds - 帧步长（秒）。
   * @param {{ position: { x: number, y: number, z: number }, aimTarget?: { x: number, y: number, z: number } | null }} targetState - 跟随目标位置与可选特写瞄准点。
   * @returns {object} 当前帧相机输出快照。
   */
  function update(deltaSeconds, targetState) {
    const safeDelta = clampNumber(sanitizeNumber(deltaSeconds, 1 / 60), 0, 0.1);
    const modeSpec = CAMERA_MODE_DEFAULTS[currentMode];

    currentPivotHeight = dampValue(
      currentPivotHeight,
      targetMountProfile.pivotHeight,
      config.mountTransitionDamping,
      safeDelta
    );
    const baseShoulder =
      config.shoulderOffsetOverride !== null
        ? config.shoulderOffsetOverride
        : targetMountProfile.shoulderOffset;
    const targetShoulder =
      baseShoulder * modeSpec.shoulderScale + (modeSpec.extraShoulderOffset || 0);
    currentShoulderOffset = dampValue(
      currentShoulderOffset,
      targetShoulder,
      config.mountTransitionDamping,
      safeDelta
    );
    const targetFov = clampNumber(targetMountProfile.fovDegrees + modeSpec.fovDelta, 28, 85);
    currentFovDegrees = dampValue(
      currentFovDegrees,
      targetFov,
      config.mountTransitionDamping,
      safeDelta
    );

    const effectiveFollowDamping =
      config.followDampingOverride !== null ? config.followDampingOverride : modeSpec.followDamping;
    const effectiveOrbitDamping =
      config.orbitDampingOverride !== null ? config.orbitDampingOverride : modeSpec.orbitDamping;

    const effectiveTargetPitch =
      modePitchOverride !== null
        ? modePitchOverride
        : clampNumber(
            targetPitchRadians + modeSpec.pitchOffset,
            config.minPitchRadians,
            config.maxPitchRadians
          );
    const effectiveTargetYaw = modeYawOverride !== null ? modeYawOverride : targetYawRadians;

    currentYawRadians = dampAngle(
      currentYawRadians,
      effectiveTargetYaw,
      effectiveOrbitDamping,
      safeDelta
    );
    currentPitchRadians = dampValue(
      currentPitchRadians,
      effectiveTargetPitch,
      effectiveOrbitDamping,
      safeDelta
    );

    const anchorSource = targetState?.position || { x: 0, y: 0, z: 0 };
    const desiredPivotX = sanitizeNumber(anchorSource.x, 0);
    const desiredPivotY = sanitizeNumber(anchorSource.y, 0) + currentPivotHeight;
    const desiredPivotZ = sanitizeNumber(anchorSource.z, 0);

    if (!isPivotInitialized) {
      currentPivotPosition.x = desiredPivotX;
      currentPivotPosition.y = desiredPivotY;
      currentPivotPosition.z = desiredPivotZ;
      isPivotInitialized = true;
    } else {
      currentPivotPosition.x = dampValue(
        currentPivotPosition.x,
        desiredPivotX,
        effectiveFollowDamping,
        safeDelta
      );
      currentPivotPosition.y = dampValue(
        currentPivotPosition.y,
        desiredPivotY,
        effectiveFollowDamping,
        safeDelta
      );
      currentPivotPosition.z = dampValue(
        currentPivotPosition.z,
        desiredPivotZ,
        effectiveFollowDamping,
        safeDelta
      );
    }

    // 背后视角坐标约定：yaw = 0 时相机在角色背后 (-Z)，面朝 +Z（与 Synty 71 骨机甲正前方 +Z 严格对齐）
    const forwardX = Math.sin(currentYawRadians);
    const forwardZ = Math.cos(currentYawRadians);
    // 右手系中屏幕向右轴 = cross(forward, +Y) = (-cos(yaw), 0, sin(yaw))
    const rightX = -Math.cos(currentYawRadians);
    const rightZ = Math.sin(currentYawRadians);

    const shoulderPivot = {
      x: currentPivotPosition.x + rightX * currentShoulderOffset,
      y: currentPivotPosition.y,
      z: currentPivotPosition.z + rightZ * currentShoulderOffset,
    };

    const rawTargetDistance = computeEffectiveTargetDistance();
    smoothedDesiredDistance = dampValue(
      smoothedDesiredDistance,
      rawTargetDistance,
      config.zoomDamping,
      safeDelta
    );
    const desiredDistance = smoothedDesiredDistance;
    const cosPitch = Math.cos(currentPitchRadians);
    const sinPitch = Math.sin(currentPitchRadians);

    const offsetUnitX = -forwardX * cosPitch;
    const offsetUnitY = sinPitch;
    const offsetUnitZ = -forwardZ * cosPitch;

    const desiredCameraPosition = {
      x: shoulderPivot.x + offsetUnitX * desiredDistance,
      y: shoulderPivot.y + offsetUnitY * desiredDistance,
      z: shoulderPivot.z + offsetUnitZ * desiredDistance,
    };

    // 障碍检测始终从主角躯干中心 currentPivotPosition 发起，采用 5 射线球体近似确保遇墙 1 帧立刻停在阻挡物角色一侧（零穿墙）
    const rayDistance = Math.hypot(
      desiredCameraPosition.x - currentPivotPosition.x,
      desiredCameraPosition.y - currentPivotPosition.y,
      desiredCameraPosition.z - currentPivotPosition.z
    );
    const wallResult = resolveWallPullbackDistance(
      currentPivotPosition,
      desiredCameraPosition,
      Math.max(desiredDistance, rayDistance),
      { x: rightX, z: rightZ },
      currentPitchRadians
    );
    isWallPullbackActive = wallResult.blocked;
    lastWallBlockedDistance = wallResult.hitDistance;

    // 遇墙 1 帧瞬切到阻挡物靠近主角的一侧（绝不允许残留穿墙帧）；离开墙体后经 pullOutDelaySec 短滞回，再按 pullOutRecoverSpeed 限速平滑回弹
    if (wallResult.blocked) {
      wallClearElapsedSeconds = 0;
      const clampedTarget = Math.min(desiredDistance, wallResult.allowedDistance);
      currentDistance =
        config.pullInDamping <= 0
          ? clampedTarget
          : Math.min(
              clampedTarget,
              dampValue(currentDistance, clampedTarget, config.pullInDamping, safeDelta)
            );
    } else if (desiredDistance < currentDistance) {
      // 玩家滚轮主动拉近或切换特写时立即响应，不受遮挡恢复延迟阻滞
      wallClearElapsedSeconds = config.pullOutDelaySec;
      currentDistance = dampValue(
        currentDistance,
        desiredDistance,
        config.zoomDamping > 0 ? config.zoomDamping : config.pullOutDamping,
        safeDelta
      );
    } else {
      wallClearElapsedSeconds += safeDelta;
      if (wallClearElapsedSeconds >= config.pullOutDelaySec) {
        const dampedDist = dampValue(
          currentDistance,
          desiredDistance,
          config.pullOutDamping,
          safeDelta
        );
        const maxAllowedStep = config.pullOutRecoverSpeed * safeDelta;
        currentDistance = Math.min(desiredDistance, currentDistance + Math.min(maxAllowedStep, Math.max(0, dampedDist - currentDistance)));
      }
    }

    // 狭小空间（< narrowSpaceThreshold）平滑引入轻度右肩上方偏置（在 1.8m→fadeStartDist 区间快速过渡到位，防止主角后脑勺堵死全部视野；离开后平滑归零）
    let targetIndoorBiasX = 0;
    let targetIndoorBiasY = 0;
    if (config.enableIndoorShoulderBias && currentDistance < config.narrowSpaceThreshold) {
      const denom = Math.max(0.25, config.narrowSpaceThreshold - config.fadeStartDist);
      const t = clampNumber((config.narrowSpaceThreshold - currentDistance) / denom, 0, 1);
      const smoothW = t * t * (3 - 2 * t);
      targetIndoorBiasX = config.indoorShoulderBiasX * smoothW;
      targetIndoorBiasY = config.indoorShoulderBiasY * smoothW;
    }
    currentIndoorBiasX = dampValue(
      currentIndoorBiasX,
      targetIndoorBiasX,
      config.indoorShoulderBiasDamping,
      safeDelta
    );
    currentIndoorBiasY = dampValue(
      currentIndoorBiasY,
      targetIndoorBiasY,
      config.indoorShoulderBiasDamping,
      safeDelta
    );
    if (Math.abs(currentIndoorBiasX) < 1e-4 && targetIndoorBiasX === 0) currentIndoorBiasX = 0;
    if (Math.abs(currentIndoorBiasY) < 1e-4 && targetIndoorBiasY === 0) currentIndoorBiasY = 0;

    // 计算零漂移创伤微震偏移
    let shakeOffsetX = 0;
    let shakeOffsetY = 0;
    if (traumaLevel > 0.0001) {
      shakeTimeAccumulator += safeDelta * 37.0;
      const shakePower = traumaLevel * traumaLevel * config.maxShakeOffsetMeters;
      shakeOffsetX = Math.sin(shakeTimeAccumulator * 1.7) * shakePower;
      shakeOffsetY = Math.cos(shakeTimeAccumulator * 2.3) * shakePower;
      traumaLevel = Math.max(0, traumaLevel - config.traumaDecayRate * safeDelta);
    }

    const effectivePivotX = shoulderPivot.x + rightX * currentIndoorBiasX;
    const effectivePivotY = shoulderPivot.y + currentIndoorBiasY;
    const effectivePivotZ = shoulderPivot.z + rightZ * currentIndoorBiasX;

    currentCameraPosition.x =
      effectivePivotX + offsetUnitX * currentDistance + rightX * shakeOffsetX;
    currentCameraPosition.y = effectivePivotY + offsetUnitY * currentDistance + shakeOffsetY;
    currentCameraPosition.z =
      effectivePivotZ + offsetUnitZ * currentDistance + rightZ * shakeOffsetX;

    // 计算注视点：默认严格盯紧主角躯干中心（狭小空间叠加轻过肩偏移避免堵死视野）
    const activeFocus = targetState?.aimTarget || modeFocusOverride;
    const effectiveLookAhead =
      config.lookAheadMetersOverride !== null
        ? config.lookAheadMetersOverride
        : modeSpec.lookAheadMeters || 0;
    const desiredLookAtX = activeFocus
      ? activeFocus.x
      : effectivePivotX + forwardX * effectiveLookAhead;
    const desiredLookAtY = activeFocus ? activeFocus.y : effectivePivotY;
    const desiredLookAtZ = activeFocus
      ? activeFocus.z
      : effectivePivotZ + forwardZ * effectiveLookAhead;

    const lookAtDamping = effectiveFollowDamping <= 0 ? 0 : effectiveFollowDamping * 1.25;
    currentLookAtPosition.x = dampValue(
      currentLookAtPosition.x,
      desiredLookAtX,
      lookAtDamping,
      safeDelta
    );
    currentLookAtPosition.y = dampValue(
      currentLookAtPosition.y,
      desiredLookAtY,
      lookAtDamping,
      safeDelta
    );
    currentLookAtPosition.z = dampValue(
      currentLookAtPosition.z,
      desiredLookAtZ,
      lookAtDamping,
      safeDelta
    );

    return getSnapshot(forwardX, forwardZ, rightX, rightZ);
  }

  function computeCharacterOpacityHint() {
    if (currentDistance <= config.nearHideDistanceMeters) return 0;
    if (currentDistance >= config.nearFadeStartDistanceMeters) return 1;
    const span = Math.max(1e-4, config.nearFadeStartDistanceMeters - config.nearHideDistanceMeters);
    return Number(
      clampNumber((currentDistance - config.nearHideDistanceMeters) / span, 0, 1).toFixed(4)
    );
  }

  function computePlayerFadeOpacity() {
    if (currentDistance >= config.fadeStartDist) return 1.0;
    if (currentDistance <= config.fadeMinDist) return config.minOpacity;
    const span = Math.max(1e-4, config.fadeStartDist - config.fadeMinDist);
    const t = clampNumber((currentDistance - config.fadeMinDist) / span, 0, 1);
    return Number((config.minOpacity + (1.0 - config.minOpacity) * t).toFixed(4));
  }

  function getSnapshot(
    forwardX = Math.sin(currentYawRadians),
    forwardZ = Math.cos(currentYawRadians),
    rightX = -Math.cos(currentYawRadians),
    rightZ = Math.sin(currentYawRadians)
  ) {
    const characterOpacityHint = computeCharacterOpacityHint();
    const playerFadeOpacity = computePlayerFadeOpacity();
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
      characterOpacityHint,
      playerFadeOpacity,
      shouldHideCharacter: currentDistance < config.nearHideDistanceMeters,
      traumaLevel,
      cameraPosition: { ...currentCameraPosition },
      lookAtPosition: { ...currentLookAtPosition },
      forwardDirectionXZ: { x: forwardX, z: forwardZ },
      rightDirectionXZ: { x: rightX, z: rightZ },
    };
  }

  /**
   * 将当前帧相机数学状态同步到 Three.js PerspectiveCamera。
   * @param {object} threeCamera - Three.js PerspectiveCamera 实例。
   */
  function applyToThreeCamera(threeCamera) {
    if (!threeCamera || !threeCamera.position) return;
    threeCamera.position.set(
      currentCameraPosition.x,
      currentCameraPosition.y,
      currentCameraPosition.z
    );
    if (typeof threeCamera.lookAt === 'function') {
      threeCamera.lookAt(
        currentLookAtPosition.x,
        currentLookAtPosition.y,
        currentLookAtPosition.z
      );
    }
    if (
      typeof threeCamera.fov === 'number' &&
      Math.abs(threeCamera.fov - currentFovDegrees) > 0.05
    ) {
      threeCamera.fov = currentFovDegrees;
      if (typeof threeCamera.updateProjectionMatrix === 'function') {
        threeCamera.updateProjectionMatrix();
      }
    }
  }

  return {
    config,
    setMountState,
    setMode,
    rotateByDelta,
    zoomByDelta,
    setDesiredDistance,
    getDesiredDistance,
    setOrbitAngles,
    addTraumaShake,
    setWallCollisionResolver,
    applyOriginShift,
    update,
    getSnapshot,
    applyToThreeCamera,
  };
}

/**
 * 可选浏览器 DOM 轨道输入绑定器（支持鼠标拖拽/右键旋转、滚轮平滑缩放 desiredDistance、触屏单指旋转/双指捏合缩放与失焦防卡键，默认零右键弹窗）。
 * @param {HTMLElement} domElement - 目标渲染画布元素。
 * @param {object} cameraController - 由 createThirdPersonFollowCamera 创建的控制器。
 * @param {{ yawSensitivity?: number, pitchSensitivity?: number, zoomSensitivity?: number, requireRightButton?: boolean, allowContextMenu?: boolean }} [options] - 灵敏度配置。
 * @returns {{ dispose: () => void }} 销毁解绑句柄。
 */
export function attachThirdPersonCameraInput(domElement, cameraController, options = {}) {
  const yawSensitivity = sanitizeNumber(options.yawSensitivity, 0.0055);
  const pitchSensitivity = sanitizeNumber(options.pitchSensitivity, 0.0042);
  const zoomSensitivity = sanitizeNumber(options.zoomSensitivity, 0.006);
  const requireRightButton = Boolean(options.requireRightButton ?? false);
  // 默认一律屏蔽画布原生右键菜单（避免左/右键自由拖拽旋转时误弹浏览器菜单），仅在显式 allowContextMenu: true 时放行
  const allowContextMenu = Boolean(options.allowContextMenu ?? false);

  const activePointers = new Map();
  let previousPinchDistance = 0;

  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && requireRightButton && event.button !== 2) {
      return;
    }
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 2) {
      return;
    }
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (activePointers.size === 2) {
      const points = Array.from(activePointers.values());
      previousPinchDistance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
    }
  }

  function onPointerMove(event) {
    const previous = activePointers.get(event.pointerId);
    if (!previous) return;
    const deltaX = event.clientX - previous.x;
    const deltaY = event.clientY - previous.y;
    previous.x = event.clientX;
    previous.y = event.clientY;

    if (activePointers.size === 1) {
      cameraController.rotateByDelta(-deltaX * yawSensitivity, deltaY * pitchSensitivity);
    } else if (activePointers.size === 2) {
      const points = Array.from(activePointers.values());
      const currentPinch = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      if (previousPinchDistance > 0) {
        cameraController.zoomByDelta((previousPinchDistance - currentPinch) * 0.025);
      }
      previousPinchDistance = currentPinch;
    }
  }

  function clearPointer(event) {
    activePointers.delete(event.pointerId);
    if (activePointers.size < 2) {
      previousPinchDistance = 0;
    }
  }

  function onWheel(event) {
    event.preventDefault();
    cameraController.zoomByDelta(event.deltaY * zoomSensitivity);
  }

  function onContextMenu(event) {
    if (!allowContextMenu) {
      event.preventDefault();
    }
  }

  function onWindowBlur() {
    activePointers.clear();
    previousPinchDistance = 0;
  }

  domElement.addEventListener('pointerdown', onPointerDown);
  domElement.addEventListener('pointermove', onPointerMove);
  domElement.addEventListener('pointerup', clearPointer);
  domElement.addEventListener('pointercancel', clearPointer);
  domElement.addEventListener('wheel', onWheel, { passive: false });
  domElement.addEventListener('contextmenu', onContextMenu);
  if (typeof window !== 'undefined') {
    window.addEventListener('blur', onWindowBlur);
  }

  return {
    dispose() {
      domElement.removeEventListener('pointerdown', onPointerDown);
      domElement.removeEventListener('pointermove', onPointerMove);
      domElement.removeEventListener('pointerup', clearPointer);
      domElement.removeEventListener('pointercancel', clearPointer);
      domElement.removeEventListener('wheel', onWheel);
      domElement.removeEventListener('contextmenu', onContextMenu);
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', onWindowBlur);
      }
      activePointers.clear();
    },
  };
}

/**
 * 向后兼容旧版导出名（完全等价于 attachThirdPersonCameraInput）。
 */
export const attachCameraOrbitInput = attachThirdPersonCameraInput;
