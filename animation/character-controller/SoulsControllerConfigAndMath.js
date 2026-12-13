// SoulsControllerConfigAndMath.js — 魂系角色控制器常量、配置标准化与纯数学运动/跌落求值单元（SPEC-ENG-KISS-001，零 DOM/WebGL）。

import {
  createRollVelocityCurve,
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

export function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

export function wrapRadians(angle) {
  let wrapped = (angle + Math.PI) % TWO_PI;
  if (wrapped <= 0) wrapped += TWO_PI;
  return wrapped - Math.PI;
}

export function rotateAngleTowards(currentYaw, targetYaw, maxStepRadians) {
  const delta = wrapRadians(targetYaw - currentYaw);
  if (Math.abs(delta) <= maxStepRadians) return wrapRadians(targetYaw);
  return wrapRadians(currentYaw + Math.sign(delta) * maxStepRadians);
}

export function normalizeDirectionXZInto(dir, fallbackYaw, out) {
  const target = out || { x: 0, z: 1 };
  const x = sanitizeFinite(dir?.x, 0);
  const z = sanitizeFinite(dir?.z, 0);
  const len = Math.hypot(x, z);
  if (len > 1e-5) {
    target.x = x / len;
    target.z = z / len;
  } else {
    target.x = Math.sin(fallbackYaw);
    target.z = Math.cos(fallbackYaw);
  }
  return target;
}

/**
 * 将相机相对摇杆/键盘输入 (moveX, moveZ) 转为世界 XZ 平面期望移动方向与强度（写入预分配 out 零 GC）。
 */
export function resolveWorldMoveInputInto(input, currentYaw, out) {
  const res = out || { magnitude: 0, directionXZ: { x: 0, z: 1 } };
  if (input && input.worldMoveDirXZ) {
    const wx = sanitizeFinite(input.worldMoveDirXZ.x, 0);
    const wz = sanitizeFinite(input.worldMoveDirXZ.z, 0);
    const mag = Math.min(1, Math.hypot(wx, wz));
    res.magnitude = mag;
    if (mag > 1e-4) {
      res.directionXZ.x = wx / mag;
      res.directionXZ.z = wz / mag;
    } else {
      res.directionXZ.x = Math.sin(currentYaw);
      res.directionXZ.z = Math.cos(currentYaw);
    }
    return res;
  }

  const moveX = clampScalar(sanitizeFinite(input?.moveX, 0), -1, 1);
  const moveZ = clampScalar(sanitizeFinite(input?.moveZ, 0), -1, 1);
  const rawMag = Math.hypot(moveX, moveZ);
  if (rawMag <= 1e-4) {
    res.magnitude = 0;
    res.directionXZ.x = Math.sin(currentYaw);
    res.directionXZ.z = Math.cos(currentYaw);
    return res;
  }

  const invNorm = 1 / Math.max(1, rawMag);
  const normX = moveX * invNorm;
  const normZ = moveZ * invNorm;
  res.magnitude = Math.min(1, rawMag);

  const fx = sanitizeFinite(input?.cameraForwardXZ?.x, 0);
  const fz = sanitizeFinite(input?.cameraForwardXZ?.z, 1);
  const rx = input?.cameraRightXZ ? sanitizeFinite(input.cameraRightXZ.x, -fz) : -fz;
  const rz = input?.cameraRightXZ ? sanitizeFinite(input.cameraRightXZ.z, fx) : fx;
  const wx = fx * normZ + rx * normX;
  const wz = fz * normZ + rz * normX;
  const wLen = Math.hypot(wx, wz);
  if (wLen > 1e-5) {
    res.directionXZ.x = wx / wLen;
    res.directionXZ.z = wz / wLen;
  } else {
    res.directionXZ.x = Math.sin(currentYaw);
    res.directionXZ.z = Math.cos(currentYaw);
  }
  return res;
}

/**
 * 评估跌落触地分级（SOFT / MEDIUM / HEAVY / FATAL）、伤害倍率与硬直时长（写入 out 零 GC）。
 */
export function evaluateFallTouchdownSeverity(fallHeight, config, out = null) {
  const res = out || { severity: FALL_SEVERITY_LEVELS.SOFT, damageRatio: 0, landDuration: config.softLandDurationSeconds };
  const h = Math.max(0, sanitizeFinite(fallHeight, 0));
  if (h >= config.fatalFallHeightMeters) {
    res.severity = FALL_SEVERITY_LEVELS.FATAL;
    res.damageRatio = 1.0;
    res.landDuration = 0;
  } else if (h >= config.mediumLandMaxHeightMeters) {
    res.severity = FALL_SEVERITY_LEVELS.HEAVY;
    const ratio = clampScalar(
      (h - config.mediumLandMaxHeightMeters) / Math.max(0.5, config.fatalFallHeightMeters - config.mediumLandMaxHeightMeters),
      0,
      1
    );
    res.damageRatio = Number((0.25 + ratio * 0.6).toFixed(4));
    res.landDuration = config.heavyLandDurationSeconds;
  } else if (h >= config.softLandMaxHeightMeters) {
    res.severity = FALL_SEVERITY_LEVELS.MEDIUM;
    const ratio = clampScalar(
      (h - config.softLandMaxHeightMeters) / Math.max(0.5, config.mediumLandMaxHeightMeters - config.softLandMaxHeightMeters),
      0,
      1
    );
    res.damageRatio = Number((ratio * 0.25).toFixed(4));
    res.landDuration = config.mediumLandDurationSeconds;
  } else {
    res.severity = FALL_SEVERITY_LEVELS.SOFT;
    res.damageRatio = 0;
    res.landDuration = config.softLandDurationSeconds;
  }
  return res;
}

export function resolveSoulsControllerConfig(options = {}) {
  const d = DEFAULT_SOULS_CONTROLLER_CONFIG;
  const weightPreset = resolveRollWeightPreset(options.rollWeightClass || d.rollWeightClass);
  const rollCurve = createRollVelocityCurve(options.rollCurve || weightPreset.curve);

  return Object.freeze({
    characterRadiusMeters: Math.max(0.15, sanitizeFinite(options.characterRadiusMeters, d.characterRadiusMeters)),
    stepHeightMeters: Math.max(0.05, sanitizeFinite(options.stepHeightMeters, d.stepHeightMeters)),
    walkSpeedMetersPerSec: Math.max(0.5, sanitizeFinite(options.walkSpeedMetersPerSec, d.walkSpeedMetersPerSec)),
    runSpeedMetersPerSec: Math.max(1.0, sanitizeFinite(options.runSpeedMetersPerSec, d.runSpeedMetersPerSec)),
    turnSpeedRadiansPerSec: Math.max(1.0, sanitizeFinite(options.turnSpeedRadiansPerSec, d.turnSpeedRadiansPerSec)),
    inputBufferSeconds: clampScalar(sanitizeFinite(options.inputBufferSeconds, d.inputBufferSeconds), 0, 0.45),
    rollWeightClass: weightPreset.weightClass,
    rollDurationSeconds: Math.max(0.2, sanitizeFinite(options.rollDurationSeconds, weightPreset.durationSeconds)),
    rollPeakSpeedMetersPerSec: Math.max(1.5, sanitizeFinite(options.rollPeakSpeedMetersPerSec, weightPreset.peakSpeedMetersPerSec)),
    rollStaminaCost: Math.max(0, sanitizeFinite(options.rollStaminaCost, weightPreset.staminaCost)),
    rollCooldownSeconds: Math.max(0, sanitizeFinite(options.rollCooldownSeconds, weightPreset.cooldownSeconds)),
    rollInvulnerabilityStartSeconds: Math.max(0, sanitizeFinite(options.rollInvulnerabilityStartSeconds, weightPreset.invulnerabilityStartSeconds)),
    rollInvulnerabilityEndSeconds: Math.max(0.05, sanitizeFinite(options.rollInvulnerabilityEndSeconds, weightPreset.invulnerabilityEndSeconds)),
    rollPerfectDodgeWindowSeconds: Math.max(0.05, sanitizeFinite(options.rollPerfectDodgeWindowSeconds, weightPreset.perfectDodgeWindowSeconds)),
    rollCancelWindowNormalizedTime: clampScalar(sanitizeFinite(options.rollCancelWindowNormalizedTime, weightPreset.cancelWindowNormalizedTime), 0.6, 1.0),
    rollCurve,
    attackDurationSeconds: Math.max(0.18, sanitizeFinite(options.attackDurationSeconds, d.attackDurationSeconds)),
    attackCancelWindowNormalizedTime: clampScalar(sanitizeFinite(options.attackCancelWindowNormalizedTime, d.attackCancelWindowNormalizedTime), 0.45, 1.0),
    attackStaminaCost: Math.max(0, sanitizeFinite(options.attackStaminaCost, d.attackStaminaCost)),
    attackForwardLungeSpeedMetersPerSec: Math.max(0, sanitizeFinite(options.attackForwardLungeSpeedMetersPerSec, d.attackForwardLungeSpeedMetersPerSec)),
    attackLungeEndNormalizedTime: clampScalar(sanitizeFinite(options.attackLungeEndNormalizedTime, d.attackLungeEndNormalizedTime), 0.1, 0.8),
    gravityMetersPerSecSq: Math.max(5.0, sanitizeFinite(options.gravityMetersPerSecSq, d.gravityMetersPerSecSq)),
    terminalFallSpeedMetersPerSec: Math.max(8.0, sanitizeFinite(options.terminalFallSpeedMetersPerSec, d.terminalFallSpeedMetersPerSec)),
    airborneHeightThresholdMeters: clampScalar(sanitizeFinite(options.airborneHeightThresholdMeters, d.airborneHeightThresholdMeters), 0.1, 1.5),
    coyoteTimeSeconds: clampScalar(sanitizeFinite(options.coyoteTimeSeconds, d.coyoteTimeSeconds), 0, 0.25),
    airControlFactor: clampScalar(sanitizeFinite(options.airControlFactor, d.airControlFactor), 0, 1.0),
    softLandMaxHeightMeters: Math.max(0.6, sanitizeFinite(options.softLandMaxHeightMeters, d.softLandMaxHeightMeters)),
    mediumLandMaxHeightMeters: Math.max(1.5, sanitizeFinite(options.mediumLandMaxHeightMeters, d.mediumLandMaxHeightMeters)),
    fatalFallHeightMeters: Math.max(3.5, sanitizeFinite(options.fatalFallHeightMeters, d.fatalFallHeightMeters)),
    softLandDurationSeconds: Math.max(0.04, sanitizeFinite(options.softLandDurationSeconds, d.softLandDurationSeconds)),
    mediumLandDurationSeconds: Math.max(0.1, sanitizeFinite(options.mediumLandDurationSeconds, d.mediumLandDurationSeconds)),
    heavyLandDurationSeconds: Math.max(0.18, sanitizeFinite(options.heavyLandDurationSeconds, d.heavyLandDurationSeconds)),
    staggerDurationSeconds: Math.max(0.12, sanitizeFinite(options.staggerDurationSeconds, d.staggerDurationSeconds)),
    ladderReferenceClimbSpeedMetersPerSec: Math.max(0.5, sanitizeFinite(options.ladderReferenceClimbSpeedMetersPerSec, d.ladderReferenceClimbSpeedMetersPerSec)),
    baseGroundY: sanitizeFinite(options.baseGroundY, d.baseGroundY),
  });
}
