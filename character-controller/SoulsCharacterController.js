// SoulsCharacterController.js — 魂系（艾尔登法环/黑魂级）通用角色控制器（纯逻辑零 DOM/WebGL 依赖）。
// 职责：
//   1. 统一管理 10 态完整状态机：IDLE / WALK / RUN / ATTACK / ROLL / LADDER_CLIMB / FALL / LAND / STAGGER / DEAD。
//   2. 内置魂系核心输入缓冲（Input Buffer ~0.18s），在动作恢复/硬直尾段预存翻滚或攻击指令，取消窗第 0 帧零延迟触发。
//   3. 集成 RollVelocityCurve 分段速度衰减曲线：前 0~52% 满速翻滚+无敌帧，后 52~100% 迅速归零对齐起身帧，根治翻滚滑步。
//   4. 复用 traversal-optics-kit/LadderClimbAndRollController 驱动梯子攀爬/速降，输出正向/倒放/冻结（playbackRate=0）精准动画意图。
//   5. 内置重力、离地高度阈值（>0.35m 切 FALL）、终端速度与分级触地缓冲（LAND）及高处跌落伤害回调。
//   6. 每帧输出标准化 animationIntent 直接驱动 HumanoidAnimationClipPlayer 或业务动画混合器，原生支持 100m 整格原点漂移。

import { ACTION_BITS, hasActionBit } from '../traversal-optics-kit/InputSourceAdapter.js';
import {
  TRAVERSAL_STATES,
  createLadderClimbAndRollController,
} from '../traversal-optics-kit/LadderClimbAndRollController.js';
import {
  createRollVelocityCurve,
  evaluateRollSpeedMultiplier,
  resolveRollWeightPreset,
} from './RollVelocityCurve.js';

export const SOULS_CHARACTER_STATES = Object.freeze({
  IDLE: 'idle',
  WALK: 'walk',
  RUN: 'run',
  ATTACK: 'attack',
  ROLL: 'roll',
  LADDER_CLIMB: 'ladder_climb',
  FALL: 'fall',
  LAND: 'land',
  STAGGER: 'stagger',
  DEAD: 'dead',
});

export const FALL_SEVERITY_LEVELS = Object.freeze({
  SOFT: 'soft',
  MEDIUM: 'medium',
  HEAVY: 'heavy',
  FATAL: 'fatal',
});

export const DEFAULT_SOULS_CONTROLLER_CONFIG = Object.freeze({
  characterRadiusMeters: 0.42,
  stepHeightMeters: 0.55,
  walkSpeedMetersPerSec: 2.6,
  runSpeedMetersPerSec: 5.4,
  turnSpeedRadiansPerSec: 12.0,
  inputBufferSeconds: 0.18,
  rollWeightClass: 'medium',
  attackDurationSeconds: 0.58,
  attackCancelWindowNormalizedTime: 0.72,
  attackStaminaCost: 16,
  attackForwardLungeSpeedMetersPerSec: 1.8,
  attackLungeEndNormalizedTime: 0.35,
  gravityMetersPerSecSq: 22.0,
  terminalFallSpeedMetersPerSec: 28.0,
  airborneHeightThresholdMeters: 0.35,
  coyoteTimeSeconds: 0.06,
  airControlFactor: 0.2,
  softLandMaxHeightMeters: 2.2,
  mediumLandMaxHeightMeters: 5.0,
  fatalFallHeightMeters: 9.0,
  softLandDurationSeconds: 0.14,
  mediumLandDurationSeconds: 0.3,
  heavyLandDurationSeconds: 0.52,
  staggerDurationSeconds: 0.48,
  ladderReferenceClimbSpeedMetersPerSec: 2.35,
  baseGroundY: 0,
});

const TWO_PI = Math.PI * 2;

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

function wrapRadians(angle) {
  let wrapped = (angle + Math.PI) % TWO_PI;
  if (wrapped <= 0) wrapped += TWO_PI;
  return wrapped - Math.PI;
}

function rotateAngleTowards(currentYaw, targetYaw, maxStepRadians) {
  const delta = wrapRadians(targetYaw - currentYaw);
  if (Math.abs(delta) <= maxStepRadians) {
    return wrapRadians(targetYaw);
  }
  return wrapRadians(currentYaw + Math.sign(delta) * maxStepRadians);
}

function normalizeDirectionXZ(dir, fallbackYaw = 0) {
  const x = sanitizeFinite(dir?.x, 0);
  const z = sanitizeFinite(dir?.z, 0);
  const len = Math.hypot(x, z);
  if (len > 1e-5) {
    return { x: x / len, z: z / len };
  }
  return { x: Math.sin(fallbackYaw), z: Math.cos(fallbackYaw) };
}

/**
 * 将角色相机相对摇杆/键盘输入 (moveX, moveZ) 转为世界 XZ 平面期望移动方向与强度。
 */
function resolveWorldMoveInput(input, currentYaw) {
  if (input.worldMoveDirXZ) {
    const wx = sanitizeFinite(input.worldMoveDirXZ.x, 0);
    const wz = sanitizeFinite(input.worldMoveDirXZ.z, 0);
    const mag = Math.min(1, Math.hypot(wx, wz));
    return {
      magnitude: mag,
      directionXZ: mag > 1e-4 ? { x: wx / mag, z: wz / mag } : { x: Math.sin(currentYaw), z: Math.cos(currentYaw) },
    };
  }

  const moveX = clampScalar(sanitizeFinite(input.moveX, 0), -1, 1);
  const moveZ = clampScalar(sanitizeFinite(input.moveZ, 0), -1, 1);
  const rawMag = Math.hypot(moveX, moveZ);
  if (rawMag <= 1e-4) {
    return {
      magnitude: 0,
      directionXZ: { x: Math.sin(currentYaw), z: Math.cos(currentYaw) },
    };
  }

  const normX = moveX / Math.max(1, rawMag);
  const normZ = moveZ / Math.max(1, rawMag);
  const magnitude = Math.min(1, rawMag);

  const forward = input.cameraForwardXZ || { x: 0, z: 1 };
  const right = input.cameraRightXZ || { x: -forward.z, z: forward.x };
  const worldX = forward.x * normZ + right.x * normX;
  const worldZ = forward.z * normZ + right.z * normX;
  return {
    magnitude,
    directionXZ: normalizeDirectionXZ({ x: worldX, z: worldZ }, currentYaw),
  };
}

/**
 * 创建魂系通用角色控制器（状态机 + 输入缓冲 + 翻滚防滑步 + 梯子同步 + 重力/下落/落地物理）。
 * @param {object} [options] - 配置、可选 WalkableSurfaceResolver、LadderClimbAndRollController 与事件回调。
 * @returns {object} SoulsCharacterController 实例。
 */
export function createSoulsCharacterController(options = {}) {
  const weightPreset = resolveRollWeightPreset(
    options.rollWeightClass || DEFAULT_SOULS_CONTROLLER_CONFIG.rollWeightClass
  );
  const rollCurve = createRollVelocityCurve(options.rollCurve || weightPreset.curve);

  const config = Object.freeze({
    characterRadiusMeters: Math.max(
      0.15,
      sanitizeFinite(options.characterRadiusMeters, DEFAULT_SOULS_CONTROLLER_CONFIG.characterRadiusMeters)
    ),
    stepHeightMeters: Math.max(
      0.05,
      sanitizeFinite(options.stepHeightMeters, DEFAULT_SOULS_CONTROLLER_CONFIG.stepHeightMeters)
    ),
    walkSpeedMetersPerSec: Math.max(
      0.5,
      sanitizeFinite(options.walkSpeedMetersPerSec, DEFAULT_SOULS_CONTROLLER_CONFIG.walkSpeedMetersPerSec)
    ),
    runSpeedMetersPerSec: Math.max(
      1.0,
      sanitizeFinite(options.runSpeedMetersPerSec, DEFAULT_SOULS_CONTROLLER_CONFIG.runSpeedMetersPerSec)
    ),
    turnSpeedRadiansPerSec: Math.max(
      1.0,
      sanitizeFinite(options.turnSpeedRadiansPerSec, DEFAULT_SOULS_CONTROLLER_CONFIG.turnSpeedRadiansPerSec)
    ),
    inputBufferSeconds: clampScalar(
      sanitizeFinite(options.inputBufferSeconds, DEFAULT_SOULS_CONTROLLER_CONFIG.inputBufferSeconds),
      0,
      0.45
    ),
    rollWeightClass: weightPreset.weightClass,
    rollDurationSeconds: Math.max(
      0.2,
      sanitizeFinite(options.rollDurationSeconds, weightPreset.durationSeconds)
    ),
    rollPeakSpeedMetersPerSec: Math.max(
      1.5,
      sanitizeFinite(options.rollPeakSpeedMetersPerSec, weightPreset.peakSpeedMetersPerSec)
    ),
    rollStaminaCost: Math.max(0, sanitizeFinite(options.rollStaminaCost, weightPreset.staminaCost)),
    rollCooldownSeconds: Math.max(
      0,
      sanitizeFinite(options.rollCooldownSeconds, weightPreset.cooldownSeconds)
    ),
    rollInvulnerabilityStartSeconds: Math.max(
      0,
      sanitizeFinite(options.rollInvulnerabilityStartSeconds, weightPreset.invulnerabilityStartSeconds)
    ),
    rollInvulnerabilityEndSeconds: Math.max(
      0.05,
      sanitizeFinite(options.rollInvulnerabilityEndSeconds, weightPreset.invulnerabilityEndSeconds)
    ),
    rollPerfectDodgeWindowSeconds: Math.max(
      0.05,
      sanitizeFinite(options.rollPerfectDodgeWindowSeconds, weightPreset.perfectDodgeWindowSeconds)
    ),
    rollCancelWindowNormalizedTime: clampScalar(
      sanitizeFinite(options.rollCancelWindowNormalizedTime, weightPreset.cancelWindowNormalizedTime),
      0.6,
      1.0
    ),
    rollCurve,
    attackDurationSeconds: Math.max(
      0.18,
      sanitizeFinite(options.attackDurationSeconds, DEFAULT_SOULS_CONTROLLER_CONFIG.attackDurationSeconds)
    ),
    attackCancelWindowNormalizedTime: clampScalar(
      sanitizeFinite(
        options.attackCancelWindowNormalizedTime,
        DEFAULT_SOULS_CONTROLLER_CONFIG.attackCancelWindowNormalizedTime
      ),
      0.45,
      1.0
    ),
    attackStaminaCost: Math.max(
      0,
      sanitizeFinite(options.attackStaminaCost, DEFAULT_SOULS_CONTROLLER_CONFIG.attackStaminaCost)
    ),
    attackForwardLungeSpeedMetersPerSec: Math.max(
      0,
      sanitizeFinite(
        options.attackForwardLungeSpeedMetersPerSec,
        DEFAULT_SOULS_CONTROLLER_CONFIG.attackForwardLungeSpeedMetersPerSec
      )
    ),
    attackLungeEndNormalizedTime: clampScalar(
      sanitizeFinite(
        options.attackLungeEndNormalizedTime,
        DEFAULT_SOULS_CONTROLLER_CONFIG.attackLungeEndNormalizedTime
      ),
      0.1,
      0.8
    ),
    gravityMetersPerSecSq: Math.max(
      5.0,
      sanitizeFinite(options.gravityMetersPerSecSq, DEFAULT_SOULS_CONTROLLER_CONFIG.gravityMetersPerSecSq)
    ),
    terminalFallSpeedMetersPerSec: Math.max(
      8.0,
      sanitizeFinite(
        options.terminalFallSpeedMetersPerSec,
        DEFAULT_SOULS_CONTROLLER_CONFIG.terminalFallSpeedMetersPerSec
      )
    ),
    airborneHeightThresholdMeters: clampScalar(
      sanitizeFinite(
        options.airborneHeightThresholdMeters,
        DEFAULT_SOULS_CONTROLLER_CONFIG.airborneHeightThresholdMeters
      ),
      0.1,
      1.5
    ),
    coyoteTimeSeconds: clampScalar(
      sanitizeFinite(options.coyoteTimeSeconds, DEFAULT_SOULS_CONTROLLER_CONFIG.coyoteTimeSeconds),
      0,
      0.25
    ),
    airControlFactor: clampScalar(
      sanitizeFinite(options.airControlFactor, DEFAULT_SOULS_CONTROLLER_CONFIG.airControlFactor),
      0,
      1.0
    ),
    softLandMaxHeightMeters: Math.max(
      0.6,
      sanitizeFinite(options.softLandMaxHeightMeters, DEFAULT_SOULS_CONTROLLER_CONFIG.softLandMaxHeightMeters)
    ),
    mediumLandMaxHeightMeters: Math.max(
      1.5,
      sanitizeFinite(
        options.mediumLandMaxHeightMeters,
        DEFAULT_SOULS_CONTROLLER_CONFIG.mediumLandMaxHeightMeters
      )
    ),
    fatalFallHeightMeters: Math.max(
      3.5,
      sanitizeFinite(options.fatalFallHeightMeters, DEFAULT_SOULS_CONTROLLER_CONFIG.fatalFallHeightMeters)
    ),
    softLandDurationSeconds: Math.max(
      0.04,
      sanitizeFinite(options.softLandDurationSeconds, DEFAULT_SOULS_CONTROLLER_CONFIG.softLandDurationSeconds)
    ),
    mediumLandDurationSeconds: Math.max(
      0.1,
      sanitizeFinite(
        options.mediumLandDurationSeconds,
        DEFAULT_SOULS_CONTROLLER_CONFIG.mediumLandDurationSeconds
      )
    ),
    heavyLandDurationSeconds: Math.max(
      0.18,
      sanitizeFinite(options.heavyLandDurationSeconds, DEFAULT_SOULS_CONTROLLER_CONFIG.heavyLandDurationSeconds)
    ),
    staggerDurationSeconds: Math.max(
      0.12,
      sanitizeFinite(options.staggerDurationSeconds, DEFAULT_SOULS_CONTROLLER_CONFIG.staggerDurationSeconds)
    ),
    ladderReferenceClimbSpeedMetersPerSec: Math.max(
      0.5,
      sanitizeFinite(
        options.ladderReferenceClimbSpeedMetersPerSec,
        DEFAULT_SOULS_CONTROLLER_CONFIG.ladderReferenceClimbSpeedMetersPerSec
      )
    ),
    baseGroundY: sanitizeFinite(options.baseGroundY, DEFAULT_SOULS_CONTROLLER_CONFIG.baseGroundY),
  });

  let surfaceResolver = options.surfaceResolver || null;
  let floorHeightResolver =
    typeof options.floorHeightResolver === 'function' ? options.floorHeightResolver : null;

  const ladderController =
    options.ladderController ||
    createLadderClimbAndRollController({
      defaultClimbSpeedMetersPerSec: config.ladderReferenceClimbSpeedMetersPerSec,
    });

  const onStateChanged = typeof options.onStateChanged === 'function' ? options.onStateChanged : null;
  const onFallImpact = typeof options.onFallImpact === 'function' ? options.onFallImpact : null;
  const onPerfectDodge = typeof options.onPerfectDodge === 'function' ? options.onPerfectDodge : null;

  const position = {
    x: sanitizeFinite(options.initialPosition?.x, 0),
    y: sanitizeFinite(options.initialPosition?.y, config.baseGroundY),
    z: sanitizeFinite(options.initialPosition?.z, 0),
  };
  const velocity = { x: 0, y: 0, z: 0 };
  let yawRadians = wrapRadians(sanitizeFinite(options.initialYawRadians, 0));

  let state = SOULS_CHARACTER_STATES.IDLE;
  let stateElapsedSeconds = 0;
  let stateDurationSeconds = 0;
  let isGrounded = true;
  let currentFloorY = position.y;
  let currentSurfaceType = 'ground';
  let currentSurfaceId = null;
  let insideZoneId = null;
  let collidedWallIds = [];

  // 翻滚态专用状态
  let rollDirectionXZ = { x: 0, z: 1 };
  let rollCooldownRemaining = 0;
  let lastRollSpeedMultiplier = 0;
  const evadedAttackIdsInRoll = new Set();

  // 攻击态专用状态
  let attackDirectionXZ = { x: 0, z: 1 };
  let attackComboIndex = 0;

  // 空中/落地态专用状态
  let ungroundedElapsedSeconds = 0;
  let fallPeakY = position.y;
  let lastFallHeightMeters = 0;
  let lastImpactSpeedMetersPerSec = 0;
  let activeLandingSeverity = null;
  let lastFallImpactEvent = null;

  // 梯子动画同步状态
  let ladderAnimPhase = 0;
  let lastClimbPlaybackRate = 0;
  let isFastSlidingLadder = false;
  let activeLadderId = null;
  let climbProgress = 0;

  // 魂系输入缓冲（单槽优先级覆盖 + TTL 计时）
  let bufferedAction = null;

  // 最近一次标准化动画意图快照
  let lastAnimationIntent = {
    state: SOULS_CHARACTER_STATES.IDLE,
    locomotionState: 'idle',
    normalizedTime: 0,
    playbackRate: 1,
    blendSeconds: 0.18,
    loop: true,
    moveSpeed: 0,
    landingSeverity: null,
  };

  function transitionState(nextState, reason = '', durationSeconds = 0) {
    const previousState = state;
    if (previousState === nextState && reason !== 'restart') return;
    state = nextState;
    stateElapsedSeconds = 0;
    stateDurationSeconds = Math.max(0, sanitizeFinite(durationSeconds, 0));
    if (onStateChanged && previousState !== nextState) {
      onStateChanged({ previousState, nextState, reason });
    }
  }

  function queryFloorAt(x, z, referenceY) {
    if (surfaceResolver && typeof surfaceResolver.resolveWalkableFloorAt === 'function') {
      return surfaceResolver.resolveWalkableFloorAt(x, z, referenceY, config.stepHeightMeters);
    }
    if (floorHeightResolver) {
      const y = sanitizeFinite(floorHeightResolver(x, z, referenceY), config.baseGroundY);
      return { y, surfaceType: 'ground', surfaceId: null };
    }
    return { y: config.baseGroundY, surfaceType: 'ground', surfaceId: null };
  }

  function resolveHorizontalMoveAndFloor(prevPos, desiredX, desiredZ) {
    if (surfaceResolver && typeof surfaceResolver.resolveCharacterMove === 'function') {
      const result = surfaceResolver.resolveCharacterMove(
        prevPos,
        { x: desiredX, y: prevPos.y, z: desiredZ },
        config.characterRadiusMeters,
        config.stepHeightMeters
      );
      return {
        x: result.position.x,
        z: result.position.z,
        floorY: result.position.y,
        surfaceType: result.surfaceType,
        surfaceId: result.surfaceId,
        insideZoneId: result.insideZoneId,
        collidedWallIds: result.collidedWallIds || [],
      };
    }
    const floor = queryFloorAt(desiredX, desiredZ, prevPos.y);
    return {
      x: desiredX,
      z: desiredZ,
      floorY: floor.y,
      surfaceType: floor.surfaceType,
      surfaceId: floor.surfaceId,
      insideZoneId: null,
      collidedWallIds: [],
    };
  }

  function queueInputBuffer(actionType, directionXZ) {
    if (config.inputBufferSeconds <= 0) return;
    bufferedAction = {
      type: actionType,
      directionXZ: normalizeDirectionXZ(directionXZ, yawRadians),
      remainingSeconds: config.inputBufferSeconds,
    };
  }

  function tickInputBuffer(dt) {
    if (!bufferedAction) return;
    bufferedAction.remainingSeconds -= dt;
    if (bufferedAction.remainingSeconds <= 0) {
      bufferedAction = null;
    }
  }

  function isCurrentlyInvulnerable() {
    return (
      state === SOULS_CHARACTER_STATES.ROLL &&
      stateElapsedSeconds >= config.rollInvulnerabilityStartSeconds &&
      stateElapsedSeconds <= config.rollInvulnerabilityEndSeconds
    );
  }

  function startRoll(directionXZ, staminaBalance = Infinity) {
    if (rollCooldownRemaining > 0) {
      return { started: false, staminaConsumed: 0, reason: 'cooldown' };
    }
    const availableStamina = sanitizeFinite(staminaBalance, Infinity);
    if (availableStamina < config.rollStaminaCost) {
      return { started: false, staminaConsumed: 0, reason: 'insufficient_stamina' };
    }

    rollDirectionXZ = normalizeDirectionXZ(directionXZ, yawRadians);
    yawRadians = Math.atan2(rollDirectionXZ.x, rollDirectionXZ.z);
    lastRollSpeedMultiplier = evaluateRollSpeedMultiplier(0, config.rollCurve);
    evadedAttackIdsInRoll.clear();
    bufferedAction = null;
    transitionState(SOULS_CHARACTER_STATES.ROLL, 'restart', config.rollDurationSeconds);
    return { started: true, staminaConsumed: config.rollStaminaCost, reason: '' };
  }

  function startAttack(directionXZ, staminaBalance = Infinity) {
    const availableStamina = sanitizeFinite(staminaBalance, Infinity);
    if (availableStamina < config.attackStaminaCost) {
      return { started: false, staminaConsumed: 0, reason: 'insufficient_stamina' };
    }

    attackDirectionXZ = normalizeDirectionXZ(directionXZ, yawRadians);
    yawRadians = Math.atan2(attackDirectionXZ.x, attackDirectionXZ.z);
    attackComboIndex = (attackComboIndex % 3) + 1;
    bufferedAction = null;
    transitionState(SOULS_CHARACTER_STATES.ATTACK, 'restart', config.attackDurationSeconds);
    return { started: true, staminaConsumed: config.attackStaminaCost, reason: '' };
  }

  function tryConsumeBufferedAction(staminaBalance) {
    if (!bufferedAction) return { consumed: false, staminaConsumed: 0 };
    const candidate = bufferedAction;
    if (candidate.type === 'roll') {
      const res = startRoll(candidate.directionXZ, staminaBalance);
      if (res.started) return { consumed: true, staminaConsumed: res.staminaConsumed };
    } else if (candidate.type === 'attack') {
      const res = startAttack(candidate.directionXZ, staminaBalance);
      if (res.started) return { consumed: true, staminaConsumed: res.staminaConsumed };
    }
    return { consumed: false, staminaConsumed: 0 };
  }

  function enterFallState(reason) {
    isGrounded = false;
    fallPeakY = Math.max(fallPeakY, position.y);
    ungroundedElapsedSeconds = 0;
    bufferedAction = null;
    transitionState(SOULS_CHARACTER_STATES.FALL, reason, 0);
  }

  function handleTouchdown(floorY) {
    position.y = floorY;
    const impactSpeed = Math.abs(velocity.y);
    const fallHeight = Math.max(0, fallPeakY - floorY);
    velocity.y = 0;
    isGrounded = true;
    ungroundedElapsedSeconds = 0;
    lastFallHeightMeters = Number(fallHeight.toFixed(4));
    lastImpactSpeedMetersPerSec = Number(impactSpeed.toFixed(4));

    let severity = FALL_SEVERITY_LEVELS.SOFT;
    let damageRatio = 0;
    let landDuration = config.softLandDurationSeconds;

    if (fallHeight >= config.fatalFallHeightMeters) {
      severity = FALL_SEVERITY_LEVELS.FATAL;
      damageRatio = 1.0;
      landDuration = 0;
    } else if (fallHeight >= config.mediumLandMaxHeightMeters) {
      severity = FALL_SEVERITY_LEVELS.HEAVY;
      const ratio = clampScalar(
        (fallHeight - config.mediumLandMaxHeightMeters) /
          Math.max(0.5, config.fatalFallHeightMeters - config.mediumLandMaxHeightMeters),
        0,
        1
      );
      damageRatio = Number((0.25 + ratio * 0.6).toFixed(4));
      landDuration = config.heavyLandDurationSeconds;
    } else if (fallHeight >= config.softLandMaxHeightMeters) {
      severity = FALL_SEVERITY_LEVELS.MEDIUM;
      const ratio = clampScalar(
        (fallHeight - config.softLandMaxHeightMeters) /
          Math.max(0.5, config.mediumLandMaxHeightMeters - config.softLandMaxHeightMeters),
        0,
        1
      );
      damageRatio = Number((ratio * 0.25).toFixed(4));
      landDuration = config.mediumLandDurationSeconds;
    }

    activeLandingSeverity = severity;
    lastFallImpactEvent = {
      fallHeightMeters: lastFallHeightMeters,
      impactSpeedMetersPerSec: lastImpactSpeedMetersPerSec,
      severity,
      damageRatio,
      position: { ...position },
    };

    if (onFallImpact) {
      onFallImpact(lastFallImpactEvent);
    }

    if (severity === FALL_SEVERITY_LEVELS.FATAL) {
      transitionState(SOULS_CHARACTER_STATES.DEAD, 'fatal_fall', 0);
    } else {
      transitionState(SOULS_CHARACTER_STATES.LAND, `land_${severity}`, landDuration);
    }
  }

  function applyHorizontalAndVerticalPhysics(desiredVx, desiredVz, dt, allowEnterFall = true) {
    const prevPos = { x: position.x, y: position.y, z: position.z };
    const nextTargetX = position.x + desiredVx * dt;
    const nextTargetZ = position.z + desiredVz * dt;

    const resolved = resolveHorizontalMoveAndFloor(prevPos, nextTargetX, nextTargetZ);
    position.x = resolved.x;
    position.z = resolved.z;
    currentFloorY = resolved.floorY;
    currentSurfaceType = resolved.surfaceType;
    currentSurfaceId = resolved.surfaceId;
    insideZoneId = resolved.insideZoneId;
    collidedWallIds = resolved.collidedWallIds;

    velocity.x = dt > 1e-6 ? (position.x - prevPos.x) / dt : 0;
    velocity.z = dt > 1e-6 ? (position.z - prevPos.z) / dt : 0;

    if (state === SOULS_CHARACTER_STATES.FALL) {
      // 空中重力积分
      velocity.y = Math.max(
        velocity.y - config.gravityMetersPerSecSq * dt,
        -config.terminalFallSpeedMetersPerSec
      );
      position.y += velocity.y * dt;
      fallPeakY = Math.max(fallPeakY, position.y);

      if (position.y <= currentFloorY + 0.02 && velocity.y <= 0) {
        handleTouchdown(currentFloorY);
      }
      return;
    }

    const gapToFloor = position.y - currentFloorY;
    if (gapToFloor > config.airborneHeightThresholdMeters) {
      // 走出高台/楼顶边缘：经过极短郊狼容错窗后切入真实重力下落
      ungroundedElapsedSeconds += dt;
      if (allowEnterFall && ungroundedElapsedSeconds >= config.coyoteTimeSeconds) {
        fallPeakY = position.y;
        velocity.y = Math.min(velocity.y, 0);
        enterFallState('stepped_off_ledge');
        // 立刻推进当前帧下落步长，避免首帧悬停滞空
        velocity.y = Math.max(
          velocity.y - config.gravityMetersPerSecSq * dt,
          -config.terminalFallSpeedMetersPerSec
        );
        position.y = Math.max(currentFloorY, position.y + velocity.y * dt);
        if (position.y <= currentFloorY + 0.02 && velocity.y <= 0) {
          handleTouchdown(currentFloorY);
        }
      }
    } else {
      // 坡道与平地平滑贴地（绝不误切 FALL 闪烁）
      position.y = currentFloorY;
      velocity.y = 0;
      isGrounded = true;
      ungroundedElapsedSeconds = 0;
      fallPeakY = currentFloorY;
    }
  }

  function buildAnimationIntent() {
    const horizontalSpeed = Math.hypot(velocity.x, velocity.z);

    if (state === SOULS_CHARACTER_STATES.LADDER_CLIMB) {
      return {
        state: isFastSlidingLadder ? 'ladder_slide' : SOULS_CHARACTER_STATES.LADDER_CLIMB,
        locomotionState: 'idle',
        normalizedTime: Number(ladderAnimPhase.toFixed(4)),
        playbackRate: Number(lastClimbPlaybackRate.toFixed(4)),
        blendSeconds: 0.12,
        loop: true,
        moveSpeed: Math.abs(velocity.y),
        landingSeverity: null,
      };
    }

    if (state === SOULS_CHARACTER_STATES.ROLL) {
      const normT = clampScalar(
        stateDurationSeconds > 1e-6 ? stateElapsedSeconds / stateDurationSeconds : 1,
        0,
        1
      );
      return {
        state: SOULS_CHARACTER_STATES.ROLL,
        locomotionState: 'roll',
        normalizedTime: Number(normT.toFixed(4)),
        playbackRate: 1.0,
        blendSeconds: 0.08,
        loop: false,
        moveSpeed: Number(horizontalSpeed.toFixed(4)),
        landingSeverity: null,
      };
    }

    if (state === SOULS_CHARACTER_STATES.ATTACK) {
      const normT = clampScalar(
        stateDurationSeconds > 1e-6 ? stateElapsedSeconds / stateDurationSeconds : 1,
        0,
        1
      );
      return {
        state: SOULS_CHARACTER_STATES.ATTACK,
        locomotionState: 'combatIdle',
        normalizedTime: Number(normT.toFixed(4)),
        playbackRate: 1.0,
        blendSeconds: 0.08,
        loop: false,
        moveSpeed: Number(horizontalSpeed.toFixed(4)),
        landingSeverity: null,
      };
    }

    if (state === SOULS_CHARACTER_STATES.FALL) {
      return {
        state: SOULS_CHARACTER_STATES.FALL,
        locomotionState: 'fall',
        normalizedTime: Number(((stateElapsedSeconds * 1.4) % 1).toFixed(4)),
        playbackRate: 1.0,
        blendSeconds: 0.12,
        loop: true,
        moveSpeed: Number(Math.abs(velocity.y).toFixed(4)),
        landingSeverity: null,
      };
    }

    if (state === SOULS_CHARACTER_STATES.LAND) {
      const normT = clampScalar(
        stateDurationSeconds > 1e-6 ? stateElapsedSeconds / stateDurationSeconds : 1,
        0,
        1
      );
      return {
        state: SOULS_CHARACTER_STATES.LAND,
        locomotionState: 'idle',
        normalizedTime: Number(normT.toFixed(4)),
        playbackRate: 1.0,
        blendSeconds: 0.08,
        loop: false,
        moveSpeed: Number(horizontalSpeed.toFixed(4)),
        landingSeverity: activeLandingSeverity,
      };
    }

    if (state === SOULS_CHARACTER_STATES.STAGGER || state === SOULS_CHARACTER_STATES.DEAD) {
      const normT =
        stateDurationSeconds > 1e-6
          ? clampScalar(stateElapsedSeconds / stateDurationSeconds, 0, 1)
          : 1;
      return {
        state,
        locomotionState: 'idle',
        normalizedTime: Number(normT.toFixed(4)),
        playbackRate: 1.0,
        blendSeconds: 0.08,
        loop: false,
        moveSpeed: 0,
        landingSeverity: null,
      };
    }

    if (state === SOULS_CHARACTER_STATES.RUN) {
      return {
        state: SOULS_CHARACTER_STATES.RUN,
        locomotionState: 'run',
        normalizedTime: Number(((stateElapsedSeconds * 1.6) % 1).toFixed(4)),
        playbackRate: Number(
          clampScalar(horizontalSpeed / config.runSpeedMetersPerSec, 0.75, 1.5).toFixed(4)
        ),
        blendSeconds: 0.18,
        loop: true,
        moveSpeed: Number(horizontalSpeed.toFixed(4)),
        landingSeverity: null,
      };
    }

    if (state === SOULS_CHARACTER_STATES.WALK) {
      return {
        state: SOULS_CHARACTER_STATES.WALK,
        locomotionState: 'walk',
        normalizedTime: Number(((stateElapsedSeconds * 1.1) % 1).toFixed(4)),
        playbackRate: Number(
          clampScalar(horizontalSpeed / config.walkSpeedMetersPerSec, 0.6, 1.45).toFixed(4)
        ),
        blendSeconds: 0.18,
        loop: true,
        moveSpeed: Number(horizontalSpeed.toFixed(4)),
        landingSeverity: null,
      };
    }

    return {
      state: SOULS_CHARACTER_STATES.IDLE,
      locomotionState: 'idle',
      normalizedTime: Number(((stateElapsedSeconds * 0.5) % 1).toFixed(4)),
      playbackRate: 1.0,
      blendSeconds: 0.2,
      loop: true,
      moveSpeed: 0,
      landingSeverity: null,
    };
  }

  /**
   * 推进控制器一帧计算（纯数学确定性演进）。
   * @param {number} deltaSeconds - 帧步长（秒）。
   * @param {object} [input] - 移动/动作输入与可选 cameraForwardXZ / cameraRightXZ / staminaBalance。
   * @returns {object} 本帧完整控制器状态快照（含 animationIntent）。
   */
  function update(deltaSeconds, input = {}) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.05);
    const staminaBalance = sanitizeFinite(input.staminaBalance, Infinity);
    let staminaConsumed = 0;
    lastFallImpactEvent = null;

    if (rollCooldownRemaining > 0) {
      rollCooldownRemaining = Math.max(0, rollCooldownRemaining - dt);
    }

    tickInputBuffer(dt);

    const actionBits = sanitizeFinite(input.actionBits, 0);
    const rollPressed = Boolean(input.rollPressed) || hasActionBit({ actionBits }, ACTION_BITS.ROLL);
    const attackPressed =
      Boolean(input.attackPressed) || hasActionBit({ actionBits }, ACTION_BITS.FIRE_OR_ATTACK);
    const interactPressed =
      Boolean(input.interactPressed) || hasActionBit({ actionBits }, ACTION_BITS.INTERACT_CLIMB);
    const sprintHeld = Boolean(input.sprintHeld) || hasActionBit({ actionBits }, ACTION_BITS.SPRINT);
    const fastSlideHeld =
      Boolean(input.fastSlide) || hasActionBit({ actionBits }, ACTION_BITS.FAST_SLIDE);

    const moveInput = resolveWorldMoveInput(input, yawRadians);
    const preferredActionDir =
      moveInput.magnitude > 0.08
        ? moveInput.directionXZ
        : { x: Math.sin(yawRadians), z: Math.cos(yawRadians) };

    // 在不可立即响应的承诺态/硬直态记录魂系输入缓冲（仅保留最新有效按键，TTL ~0.18s）
    if (
      state === SOULS_CHARACTER_STATES.ROLL ||
      state === SOULS_CHARACTER_STATES.ATTACK ||
      state === SOULS_CHARACTER_STATES.LAND ||
      state === SOULS_CHARACTER_STATES.STAGGER
    ) {
      if (rollPressed) queueInputBuffer('roll', preferredActionDir);
      else if (attackPressed) queueInputBuffer('attack', preferredActionDir);
    }

    if (state === SOULS_CHARACTER_STATES.DEAD) {
      stateElapsedSeconds += dt;
      velocity.x = 0;
      velocity.y = 0;
      velocity.z = 0;
      lastAnimationIntent = buildAnimationIntent();
      return getSnapshot({ staminaConsumed });
    }

    // 1. 梯子攀爬态（委托复用 LadderClimbAndRollController 并计算精准动画播放速率）
    if (state === SOULS_CHARACTER_STATES.LADDER_CLIMB) {
      stateElapsedSeconds += dt;
      const prevY = position.y;
      const climbAxis = clampScalar(
        sanitizeFinite(input.climbAxis, sanitizeFinite(input.moveZ, 0)),
        -1,
        1
      );
      const ladderSnap = ladderController.update(
        dt,
        { position, yawRadians, staminaBalance },
        {
          climbAxis,
          fastSlide: fastSlideHeld,
          rollPressed,
        }
      );

      position.x = ladderSnap.position.x;
      position.y = ladderSnap.position.y;
      position.z = ladderSnap.position.z;
      yawRadians = ladderSnap.yawRadians;
      velocity.x = 0;
      velocity.z = 0;
      velocity.y = dt > 1e-6 ? (position.y - prevY) / dt : 0;

      activeLadderId = ladderSnap.activeLadderId;
      climbProgress = ladderSnap.climbProgress;
      isFastSlidingLadder = ladderSnap.state === TRAVERSAL_STATES.FAST_SLIDE;

      if (ladderSnap.isClimbing) {
        isGrounded = false;
        if (isFastSlidingLadder) {
          lastClimbPlaybackRate = 1.0;
        } else if (Math.abs(climbAxis) <= 0.05 || Math.abs(velocity.y) < 1e-3) {
          // 停在梯子上必须严格冻结在当前帧（playbackRate === 0）
          lastClimbPlaybackRate = 0;
        } else {
          // 上爬正播（+），下爬倒播（-）
          lastClimbPlaybackRate = velocity.y / config.ladderReferenceClimbSpeedMetersPerSec;
        }
        ladderAnimPhase = ((ladderAnimPhase + lastClimbPlaybackRate * dt) % 1 + 1) % 1;
      } else {
        // 下梯完成或梯上主动取消脱离
        activeLadderId = null;
        climbProgress = 0;
        isFastSlidingLadder = false;
        lastClimbPlaybackRate = 0;
        const floor = queryFloorAt(position.x, position.z, position.y);
        currentFloorY = floor.y;
        if (position.y - currentFloorY > config.airborneHeightThresholdMeters) {
          fallPeakY = position.y;
          enterFallState('ladder_cancel_airborne');
        } else {
          position.y = currentFloorY;
          isGrounded = true;
          transitionState(SOULS_CHARACTER_STATES.IDLE, `ladder_exit_${ladderSnap.dismountedEnd || 'ground'}`);
        }
      }

      lastAnimationIntent = buildAnimationIntent();
      return getSnapshot({ staminaConsumed });
    }

    // 2. 受击硬直态
    if (state === SOULS_CHARACTER_STATES.STAGGER) {
      stateElapsedSeconds += dt;
      applyHorizontalAndVerticalPhysics(0, 0, dt, true);
      if (state === SOULS_CHARACTER_STATES.STAGGER && stateElapsedSeconds >= stateDurationSeconds) {
        const consumed = tryConsumeBufferedAction(staminaBalance);
        staminaConsumed += consumed.staminaConsumed;
        if (!consumed.consumed) {
          transitionState(SOULS_CHARACTER_STATES.IDLE, 'stagger_recovered');
        }
      }
      lastAnimationIntent = buildAnimationIntent();
      return getSnapshot({ staminaConsumed });
    }

    // 3. 空中下落态
    if (state === SOULS_CHARACTER_STATES.FALL) {
      stateElapsedSeconds += dt;
      const airSpeed = config.walkSpeedMetersPerSec * config.airControlFactor * moveInput.magnitude;
      const targetVx = velocity.x * (1 - config.airControlFactor) + moveInput.directionXZ.x * airSpeed;
      const targetVz = velocity.z * (1 - config.airControlFactor) + moveInput.directionXZ.z * airSpeed;
      applyHorizontalAndVerticalPhysics(targetVx, targetVz, dt, true);
      lastAnimationIntent = buildAnimationIntent();
      return getSnapshot({ staminaConsumed });
    }

    // 4. 触地缓冲硬直态
    if (state === SOULS_CHARACTER_STATES.LAND) {
      stateElapsedSeconds += dt;
      const normT = stateDurationSeconds > 1e-6 ? stateElapsedSeconds / stateDurationSeconds : 1;
      const cancelThreshold =
        activeLandingSeverity === FALL_SEVERITY_LEVELS.SOFT
          ? 0.35
          : activeLandingSeverity === FALL_SEVERITY_LEVELS.MEDIUM
          ? 0.65
          : 0.85;

      // 落地瞬间水平速度迅速衰减停稳
      applyHorizontalAndVerticalPhysics(0, 0, dt, true);

      if (state === SOULS_CHARACTER_STATES.LAND) {
        if (normT >= cancelThreshold && bufferedAction) {
          const consumed = tryConsumeBufferedAction(staminaBalance);
          staminaConsumed += consumed.staminaConsumed;
        } else if (stateElapsedSeconds >= stateDurationSeconds) {
          activeLandingSeverity = null;
          transitionState(SOULS_CHARACTER_STATES.IDLE, 'land_complete');
        }
      }
      lastAnimationIntent = buildAnimationIntent();
      return getSnapshot({ staminaConsumed });
    }

    // 5. 翻滚态（使用 RollVelocityCurve 分段速度衰减曲线根治起身滑步）
    if (state === SOULS_CHARACTER_STATES.ROLL) {
      stateElapsedSeconds += dt;
      const progress = clampScalar(
        stateDurationSeconds > 1e-6 ? stateElapsedSeconds / stateDurationSeconds : 1,
        0,
        1
      );
      lastRollSpeedMultiplier = evaluateRollSpeedMultiplier(progress, config.rollCurve);
      const rollSpeed = config.rollPeakSpeedMetersPerSec * lastRollSpeedMultiplier;

      applyHorizontalAndVerticalPhysics(
        rollDirectionXZ.x * rollSpeed,
        rollDirectionXZ.z * rollSpeed,
        dt,
        true
      );

      if (state === SOULS_CHARACTER_STATES.ROLL) {
        if (progress >= config.rollCancelWindowNormalizedTime && bufferedAction) {
          rollCooldownRemaining = 0;
          evadedAttackIdsInRoll.clear();
          const consumed = tryConsumeBufferedAction(staminaBalance);
          staminaConsumed += consumed.staminaConsumed;
        } else if (stateElapsedSeconds >= stateDurationSeconds) {
          rollCooldownRemaining = config.rollCooldownSeconds;
          lastRollSpeedMultiplier = 0;
          evadedAttackIdsInRoll.clear();
          const consumed = tryConsumeBufferedAction(staminaBalance);
          staminaConsumed += consumed.staminaConsumed;
          if (!consumed.consumed) {
            transitionState(SOULS_CHARACTER_STATES.IDLE, 'roll_complete');
          }
        }
      }

      lastAnimationIntent = buildAnimationIntent();
      return getSnapshot({ staminaConsumed });
    }

    // 6. 攻击态（前期轻微垫步，后摇归零，取消窗内支持缓冲连击或翻滚闪避）
    if (state === SOULS_CHARACTER_STATES.ATTACK) {
      stateElapsedSeconds += dt;
      const progress = clampScalar(
        stateDurationSeconds > 1e-6 ? stateElapsedSeconds / stateDurationSeconds : 1,
        0,
        1
      );
      const lungeFactor =
        progress < config.attackLungeEndNormalizedTime
          ? 1 - progress / config.attackLungeEndNormalizedTime
          : 0;
      const lungeSpeed = config.attackForwardLungeSpeedMetersPerSec * lungeFactor;

      applyHorizontalAndVerticalPhysics(
        attackDirectionXZ.x * lungeSpeed,
        attackDirectionXZ.z * lungeSpeed,
        dt,
        true
      );

      if (state === SOULS_CHARACTER_STATES.ATTACK) {
        if (progress >= config.attackCancelWindowNormalizedTime && bufferedAction) {
          const consumed = tryConsumeBufferedAction(staminaBalance);
          staminaConsumed += consumed.staminaConsumed;
        } else if (stateElapsedSeconds >= stateDurationSeconds) {
          const consumed = tryConsumeBufferedAction(staminaBalance);
          staminaConsumed += consumed.staminaConsumed;
          if (!consumed.consumed) {
            transitionState(SOULS_CHARACTER_STATES.IDLE, 'attack_complete');
          }
        }
      }

      lastAnimationIntent = buildAnimationIntent();
      return getSnapshot({ staminaConsumed });
    }

    // 7. 常规地面态（IDLE / WALK / RUN）：先检查交互攀爬、缓冲/即时翻滚与攻击
    stateElapsedSeconds += dt;
    if (interactPressed) {
      const enterResult = ladderController.tryEnterLadder(position);
      if (enterResult.entered) {
        position.x = enterResult.position.x;
        position.y = enterResult.position.y;
        position.z = enterResult.position.z;
        const snap = ladderController.getSnapshot();
        yawRadians = snap.yawRadians;
        activeLadderId = enterResult.ladderId;
        climbProgress = snap.climbProgress;
        lastClimbPlaybackRate = 0;
        isFastSlidingLadder = false;
        isGrounded = false;
        velocity.x = 0;
        velocity.y = 0;
        velocity.z = 0;
        transitionState(SOULS_CHARACTER_STATES.LADDER_CLIMB, `enter_ladder_${enterResult.end}`);
        lastAnimationIntent = buildAnimationIntent();
        return getSnapshot({ staminaConsumed });
      }
    }

    if (rollPressed) {
      const rollRes = startRoll(preferredActionDir, staminaBalance);
      staminaConsumed += rollRes.staminaConsumed;
      if (rollRes.started) {
        // 翻滚触发首帧即刻推进位移，避免 1 帧空档
        const mult = evaluateRollSpeedMultiplier(0, config.rollCurve);
        const speed = config.rollPeakSpeedMetersPerSec * mult;
        applyHorizontalAndVerticalPhysics(
          rollDirectionXZ.x * speed,
          rollDirectionXZ.z * speed,
          dt,
          true
        );
        lastAnimationIntent = buildAnimationIntent();
        return getSnapshot({ staminaConsumed });
      }
    } else if (attackPressed) {
      const atkRes = startAttack(preferredActionDir, staminaBalance);
      staminaConsumed += atkRes.staminaConsumed;
      if (atkRes.started) {
        lastAnimationIntent = buildAnimationIntent();
        return getSnapshot({ staminaConsumed });
      }
    } else if (bufferedAction) {
      const consumed = tryConsumeBufferedAction(staminaBalance);
      staminaConsumed += consumed.staminaConsumed;
      if (consumed.consumed) {
        lastAnimationIntent = buildAnimationIntent();
        return getSnapshot({ staminaConsumed });
      }
    }

    // 常规地面移动与转向
    if (moveInput.magnitude > 0.08) {
      const targetYaw = Math.atan2(moveInput.directionXZ.x, moveInput.directionXZ.z);
      yawRadians = rotateAngleTowards(yawRadians, targetYaw, config.turnSpeedRadiansPerSec * dt);
      const isRunning = sprintHeld || moveInput.magnitude >= 0.85 && Boolean(input.autoRunOnFullStick);
      const targetSpeed =
        (isRunning ? config.runSpeedMetersPerSec : config.walkSpeedMetersPerSec) *
        moveInput.magnitude;

      transitionState(
        isRunning ? SOULS_CHARACTER_STATES.RUN : SOULS_CHARACTER_STATES.WALK,
        'locomotion'
      );
      applyHorizontalAndVerticalPhysics(
        moveInput.directionXZ.x * targetSpeed,
        moveInput.directionXZ.z * targetSpeed,
        dt,
        true
      );
    } else {
      transitionState(SOULS_CHARACTER_STATES.IDLE, 'stop_moving');
      applyHorizontalAndVerticalPhysics(0, 0, dt, true);
    }

    lastAnimationIntent = buildAnimationIntent();
    return getSnapshot({ staminaConsumed });
  }

  /**
   * 评估外部攻击命中：若在翻滚无敌帧内判定闪避（含精准闪避回调）；否则按韧性参数触发 STAGGER 或 DEAD。
   */
  function evaluateIncomingAttack({
    attackId = '',
    damage = 0,
    breaksPoise = false,
    lethal = false,
    staggerDurationSeconds = config.staggerDurationSeconds,
  } = {}) {
    if (state === SOULS_CHARACTER_STATES.DEAD) {
      return { evaded: false, isPerfectDodge: false, damageTaken: 0, triggeredState: state };
    }

    if (isCurrentlyInvulnerable()) {
      const dedupeKey = String(attackId || `roll_${Math.round(stateElapsedSeconds * 1000)}`);
      const seen = evadedAttackIdsInRoll.has(dedupeKey);
      evadedAttackIdsInRoll.add(dedupeKey);
      const isPerfectDodge = !seen && stateElapsedSeconds <= config.rollPerfectDodgeWindowSeconds;
      if (isPerfectDodge && onPerfectDodge) {
        onPerfectDodge({
          attackId: dedupeKey,
          rollElapsedSeconds: stateElapsedSeconds,
          position: { ...position },
        });
      }
      return {
        evaded: true,
        isPerfectDodge,
        damageTaken: 0,
        triggeredState: state,
      };
    }

    const appliedDamage = Math.max(0, sanitizeFinite(damage, 0));
    if (lethal) {
      transitionState(SOULS_CHARACTER_STATES.DEAD, 'lethal_hit', 0);
    } else if (breaksPoise) {
      bufferedAction = null;
      transitionState(
        SOULS_CHARACTER_STATES.STAGGER,
        'poise_broken',
        Math.max(0.1, sanitizeFinite(staggerDurationSeconds, config.staggerDurationSeconds))
      );
    }

    return {
      evaded: false,
      isPerfectDodge: false,
      damageTaken: appliedDamage,
      triggeredState: state,
    };
  }

  function triggerStagger(durationSeconds = config.staggerDurationSeconds) {
    if (state === SOULS_CHARACTER_STATES.DEAD) return false;
    bufferedAction = null;
    transitionState(SOULS_CHARACTER_STATES.STAGGER, 'manual_stagger', durationSeconds);
    return true;
  }

  function kill(reason = 'manual_kill') {
    bufferedAction = null;
    transitionState(SOULS_CHARACTER_STATES.DEAD, reason, 0);
  }

  function revive(spawnPos = null) {
    if (spawnPos) {
      position.x = sanitizeFinite(spawnPos.x, position.x);
      position.y = sanitizeFinite(spawnPos.y, position.y);
      position.z = sanitizeFinite(spawnPos.z, position.z);
    }
    velocity.x = 0;
    velocity.y = 0;
    velocity.z = 0;
    isGrounded = true;
    fallPeakY = position.y;
    activeLandingSeverity = null;
    bufferedAction = null;
    transitionState(SOULS_CHARACTER_STATES.IDLE, 'revive', 0);
  }

  function setPosition(nextPos, nextYawRadians = null) {
    position.x = sanitizeFinite(nextPos?.x, position.x);
    position.y = sanitizeFinite(nextPos?.y, position.y);
    position.z = sanitizeFinite(nextPos?.z, position.z);
    if (Number.isFinite(nextYawRadians)) {
      yawRadians = wrapRadians(nextYawRadians);
    }
    fallPeakY = position.y;
  }

  function setSurfaceResolver(nextResolver) {
    surfaceResolver = nextResolver || null;
  }

  function registerLadder(ladderSpec) {
    return ladderController.registerLadder(ladderSpec);
  }

  function unregisterLadder(ladderId) {
    return ladderController.unregisterLadder(ladderId);
  }

  /**
   * 同步 world-streaming 100m 整格原点漂移，平移当前位置与内置梯子锚点，零闪烁。
   */
  function applyOriginShift(deltaX, deltaZ) {
    const dx = sanitizeFinite(deltaX, 0);
    const dz = sanitizeFinite(deltaZ, 0);
    if (dx === 0 && dz === 0) return;
    position.x += dx;
    position.z += dz;
    ladderController.applyOriginShift(dx, dz);
  }

  function getSnapshot(extras = {}) {
    const horizontalSpeed = Math.hypot(velocity.x, velocity.z);
    return {
      state,
      stateElapsedSeconds: Number(stateElapsedSeconds.toFixed(4)),
      stateDurationSeconds: Number(stateDurationSeconds.toFixed(4)),
      stateNormalizedTime: Number(
        clampScalar(
          stateDurationSeconds > 1e-6 ? stateElapsedSeconds / stateDurationSeconds : 0,
          0,
          1
        ).toFixed(4)
      ),
      position: { ...position },
      velocity: { ...velocity },
      horizontalSpeedMetersPerSec: Number(horizontalSpeed.toFixed(4)),
      yawRadians,
      isGrounded,
      currentFloorY: Number(currentFloorY.toFixed(4)),
      surfaceType: currentSurfaceType,
      surfaceId: currentSurfaceId,
      insideZoneId,
      collidedWallIds: [...collidedWallIds],
      isRolling: state === SOULS_CHARACTER_STATES.ROLL,
      isInvulnerable: isCurrentlyInvulnerable(),
      rollSpeedMultiplier: Number(lastRollSpeedMultiplier.toFixed(4)),
      rollCooldownRemaining: Number(rollCooldownRemaining.toFixed(4)),
      isClimbingLadder: state === SOULS_CHARACTER_STATES.LADDER_CLIMB,
      isFastSlidingLadder,
      activeLadderId,
      climbProgress: Number(climbProgress.toFixed(4)),
      isAirborne: state === SOULS_CHARACTER_STATES.FALL,
      landingSeverity: activeLandingSeverity,
      lastFallHeightMeters,
      lastImpactSpeedMetersPerSec,
      lastFallImpactEvent,
      bufferedAction: bufferedAction
        ? {
            type: bufferedAction.type,
            remainingSeconds: Number(bufferedAction.remainingSeconds.toFixed(4)),
          }
        : null,
      staminaConsumed: extras.staminaConsumed || 0,
      animationIntent: { ...lastAnimationIntent },
    };
  }

  return {
    config,
    ladderController,
    registerLadder,
    unregisterLadder,
    setSurfaceResolver,
    setPosition,
    update,
    evaluateIncomingAttack,
    triggerStagger,
    kill,
    revive,
    applyOriginShift,
    getSnapshot,
  };
}
