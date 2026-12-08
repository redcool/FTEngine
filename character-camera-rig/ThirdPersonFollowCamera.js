// ThirdPersonFollowCamera.js — Switch《重装机兵 Xeno：重生》风格第三人称背后相机构件（纯数学无 DOM 依赖 + 可选 DOM 输入绑定）。
// 职责：
//   1. 支持 exploration（背后探索：徒步 / 3.35m 机甲高度平滑插值）、tactical_orbit（回合战术环绕）、part_aim_closeup（军迷部位瞄准特写）三态无缝切换。
//   2. 支持可注入障碍防穿墙拉近回调（Wall Pullback）：遇墙瞬间平滑拉近、离开后缓动回弹，严禁卡死或穿透墙体。
//   3. 输出与相机朝向对齐的平面前后/左右单位向量，便于业务层直接实现背后视角相对镜头移动。

const TWO_PI = Math.PI * 2;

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
    minDistance: 2.0,
    maxDistance: 10.5,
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

  return Object.freeze({
    initialMode: Object.values(CAMERA_RIG_MODES).includes(options.initialMode)
      ? options.initialMode
      : CAMERA_RIG_MODES.EXPLORATION,
    initialMountPreset: mountPresetKey,
    minPitchRadians,
    maxPitchRadians,
    wallMarginMeters: clampNumber(sanitizeNumber(options.wallMarginMeters, 0.35), 0.05, 2.0),
    minPullbackDistanceMeters: clampNumber(
      sanitizeNumber(options.minPullbackDistanceMeters, 0.85),
      0.25,
      3.0
    ),
    pullbackInDamping:
      options.pullbackInDamping !== undefined
        ? Math.max(0, sanitizeNumber(options.pullbackInDamping, 0))
        : 0,
    pullbackOutDamping: Math.max(0, sanitizeNumber(options.pullbackOutDamping, 6.0)),
    mountTransitionDamping: Math.max(0, sanitizeNumber(options.mountTransitionDamping, 7.0)),
    followDampingOverride:
      options.followDamping !== undefined ? Math.max(0, sanitizeNumber(options.followDamping, 0)) : null,
    orbitDampingOverride:
      options.orbitDamping !== undefined ? Math.max(0, sanitizeNumber(options.orbitDamping, 0)) : null,
    shoulderOffsetOverride:
      options.shoulderOffset !== undefined ? sanitizeNumber(options.shoulderOffset, 0) : null,
    lookAheadMetersOverride:
      options.lookAheadMeters !== undefined ? sanitizeNumber(options.lookAheadMeters, 0) : null,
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

  let currentPivotHeight = targetMountProfile.pivotHeight;
  let currentShoulderOffset = targetMountProfile.shoulderOffset;
  let desiredBaseDistance = targetMountProfile.distance;
  let currentFovDegrees = targetMountProfile.fovDegrees;

  let targetYawRadians = wrapRadians(config.initialYawRadians);
  let currentYawRadians = targetYawRadians;
  let targetPitchRadians = config.initialPitchRadians;
  let currentPitchRadians = targetPitchRadians;

  // 实际渲染视距（受墙体防穿墙拉近影响）
  let currentDistance = desiredBaseDistance;
  let isWallPullbackActive = false;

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

  function resolveWallPullbackDistance(pivotPosition, desiredCamPosition, desiredDistance) {
    if (!wallCollisionResolver) {
      return { blocked: false, allowedDistance: desiredDistance };
    }
    const rawResult = wallCollisionResolver(pivotPosition, desiredCamPosition, desiredDistance);
    if (rawResult === null || rawResult === undefined || rawResult === false) {
      return { blocked: false, allowedDistance: desiredDistance };
    }
    if (typeof rawResult === 'number') {
      if (!Number.isFinite(rawResult) || rawResult >= desiredDistance) {
        return { blocked: false, allowedDistance: desiredDistance };
      }
      return {
        blocked: true,
        allowedDistance: clampNumber(
          rawResult - config.wallMarginMeters,
          config.minPullbackDistanceMeters,
          desiredDistance
        ),
      };
    }
    if (typeof rawResult === 'object' && rawResult.hit && Number.isFinite(rawResult.hitDistance)) {
      if (rawResult.hitDistance >= desiredDistance) {
        return { blocked: false, allowedDistance: desiredDistance };
      }
      return {
        blocked: true,
        allowedDistance: clampNumber(
          rawResult.hitDistance - config.wallMarginMeters,
          config.minPullbackDistanceMeters,
          desiredDistance
        ),
      };
    }
    return { blocked: false, allowedDistance: desiredDistance };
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
   * 按增量缩放探索视距（正值拉远，负值拉近）。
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

    const desiredDistance = computeEffectiveTargetDistance();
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

    // 障碍检测始终从主角躯干中心 currentPivotPosition 发起，确保遇墙立刻停在阻挡物靠近主角的一侧（零穿墙）
    const rayDistance = Math.hypot(
      desiredCameraPosition.x - currentPivotPosition.x,
      desiredCameraPosition.y - currentPivotPosition.y,
      desiredCameraPosition.z - currentPivotPosition.z
    );
    const wallResult = resolveWallPullbackDistance(
      currentPivotPosition,
      desiredCameraPosition,
      Math.max(desiredDistance, rayDistance)
    );
    isWallPullbackActive = wallResult.blocked;

    // 遇墙立即钳制到阻挡物靠近主角的一侧（绝不允许残留穿墙帧）；离开墙体后按 pullbackOutDamping 平滑恢复视距
    if (wallResult.blocked) {
      const clampedTarget = Math.min(desiredDistance, wallResult.allowedDistance);
      currentDistance =
        config.pullbackInDamping <= 0
          ? clampedTarget
          : Math.min(
              clampedTarget,
              dampValue(currentDistance, clampedTarget, config.pullbackInDamping, safeDelta)
            );
    } else {
      currentDistance = dampValue(
        currentDistance,
        desiredDistance,
        config.pullbackOutDamping,
        safeDelta
      );
    }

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

    currentCameraPosition.x =
      shoulderPivot.x + offsetUnitX * currentDistance + rightX * shakeOffsetX;
    currentCameraPosition.y = shoulderPivot.y + offsetUnitY * currentDistance + shakeOffsetY;
    currentCameraPosition.z =
      shoulderPivot.z + offsetUnitZ * currentDistance + rightZ * shakeOffsetX;

    // 计算注视点：默认严格盯紧主角躯干中心（零偏心旋转眩晕），战术/部位特写模式支持覆盖焦点或前眺
    const activeFocus = targetState?.aimTarget || modeFocusOverride;
    const effectiveLookAhead =
      config.lookAheadMetersOverride !== null
        ? config.lookAheadMetersOverride
        : modeSpec.lookAheadMeters || 0;
    const desiredLookAtX = activeFocus
      ? activeFocus.x
      : shoulderPivot.x + forwardX * effectiveLookAhead;
    const desiredLookAtY = activeFocus ? activeFocus.y : shoulderPivot.y;
    const desiredLookAtZ = activeFocus
      ? activeFocus.z
      : shoulderPivot.z + forwardZ * effectiveLookAhead;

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
      desiredBaseDistance,
      currentPivotHeight,
      currentShoulderOffset,
      currentFovDegrees,
      isWallPullbackActive,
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
 * 可选浏览器 DOM 轨道输入绑定器（支持鼠标拖拽/右键旋转、滚轮缩放、触屏单指旋转/双指捏合缩放与失焦防卡键）。
 * @param {HTMLElement} domElement - 目标渲染画布元素。
 * @param {object} cameraController - 由 createThirdPersonFollowCamera 创建的控制器。
 * @param {{ yawSensitivity?: number, pitchSensitivity?: number, zoomSensitivity?: number, requireRightButton?: boolean }} [options] - 灵敏度配置。
 * @returns {{ dispose: () => void }} 销毁解绑句柄。
 */
export function attachCameraOrbitInput(domElement, cameraController, options = {}) {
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
