// CameraLockOnMath.js — 锁怪 LOS 判定、选靶/切靶与双人同屏/4m Boss 构图纯算法子单元（FTEngine v0.5.1.0 · <= 200L）。
// 严格对齐 DESIGN-ENG-WORLD-CAMERA-002 v2.1 与圆桌 M-20261214-CAMERA-002 全部数值红线：
//   - 极近奇点死区 <0.85m 进 / >1.15m 出；
//   - 普通怪锁距/脱锁 24/28m，Boss（高度 >2.4m）32/38m；
//   - LookAt = lerp(P2, P1, w ∈ [0.38, 0.60])，小怪与 4m Boss 贴身双人同屏稳留安全框 [-0.78, +0.78]（竖屏 Y >= -0.55）。

import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';
import { classifyCameraColliderRole } from './CameraColliderClassificationMath.js';

export const LOCK_ON_DEFAULTS = Object.freeze({
  singularityEnterMeters: 0.85,
  singularityExitMeters: 1.15,
  closeRangeDampingRadiusMeters: 2.20,
  closeRangeMinRateScale: 0.25,
  maxYawRateRadPerSec: 3.20,
  switchMaxYawRateRadPerSec: 4.20,
  yawTrackingDamping: 7.5,
  // 决策 #86 相机最高铁律「宁不动旋转」：双目标软视野安全走廊（水平 ±15°、垂直 ±8° 内区严格 0 旋转）
  softCorridorHalfYawRad: (15 * Math.PI) / 180,
  softCorridorHalfPitchRad: (8 * Math.PI) / 180,
  closeRangeArmBoostMeters: 0.65,
  nudgeSwitchThreshold: 0.62,
  normalAcquireRangeMeters: 24.0,
  normalBreakRangeMeters: 28.0,
  bossAcquireRangeMeters: 32.0,
  bossBreakRangeMeters: 38.0,
  bossHeightThresholdMeters: 2.4,
  occlusionGraceSeconds: 1.2,
  switchCooldownSeconds: 0.20,
  deathLingerSeconds: 0.30,
  defaultLockOnPitchPeekRad: 0.0,
  maxPlayerMicroYawRad: (18 * Math.PI) / 180,
  maxPlayerMicroPitchRad: (16 * Math.PI) / 180,
});

export function wrapAngleRad(a) {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

export function resolveTargetLockPointInto(target, out) {
  const lp = target?.lockPoint;
  if (lp) {
    out.x = sanitizeFinite(Array.isArray(lp) ? lp[0] : lp.x, 0);
    out.y = sanitizeFinite(Array.isArray(lp) ? lp[1] : lp.y, 1.2);
    out.z = sanitizeFinite(Array.isArray(lp) ? lp[2] : lp.z, 0);
    return out;
  }
  const pos = target?.position;
  const h = Math.max(0.5, sanitizeFinite(target?.boundsHeightMeters, 1.8));
  const lockRatio = h > LOCK_ON_DEFAULTS.bossHeightThresholdMeters ? 0.58 : 0.62;
  out.x = sanitizeFinite(Array.isArray(pos) ? pos[0] : pos?.x, 0);
  out.y = sanitizeFinite(Array.isArray(pos) ? pos[1] : pos?.y, 0) + h * lockRatio;
  out.z = sanitizeFinite(Array.isArray(pos) ? pos[2] : pos?.z, 0);
  return out;
}

export function getLockOnRangesForTarget(target) {
  const isBoss = Boolean(target?.isBoss || sanitizeFinite(target?.boundsHeightMeters, 1.8) > LOCK_ON_DEFAULTS.bossHeightThresholdMeters);
  return isBoss
    ? { acquire: LOCK_ON_DEFAULTS.bossAcquireRangeMeters, breakDist: LOCK_ON_DEFAULTS.bossBreakRangeMeters, isBoss: true }
    : { acquire: LOCK_ON_DEFAULTS.normalAcquireRangeMeters, breakDist: LOCK_ON_DEFAULTS.normalBreakRangeMeters, isBoss: false };
}

export function checkLockOnLineOfSight(physicsWorld, collisionMask, pivotPos, targetLockPoint, scratchDir) {
  if (!physicsWorld || typeof physicsWorld.sphereCastAll !== 'function') return true;
  const dx = targetLockPoint.x - pivotPos.x;
  const dy = targetLockPoint.y - pivotPos.y;
  const dz = targetLockPoint.z - pivotPos.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist <= 0.2) return true;
  scratchDir.x = dx / dist; scratchDir.y = dy / dist; scratchDir.z = dz / dist;

  const hits = physicsWorld.sphereCastAll(pivotPos, scratchDir, 0.08, Math.max(0.05, dist - 0.15), {
    layerMask: collisionMask,
    includeDynamic: false,
  });
  if (!hits || hits.length === 0) return true;
  const getRec = typeof physicsWorld.getStaticCollider === 'function' ? (id) => physicsWorld.getStaticCollider(id) : null;
  for (let i = 0; i < hits.length; i += 1) {
    const rec = getRec ? getRec(hits[i].colliderId) : null;
    if (classifyCameraColliderRole(rec, hits[i]) === 'collision') return false;
  }
  return true;
}

export function selectBestLockOnCandidate(candidates, playerPivot, cameraForwardXZ, physicsWorld, collisionMask, scratchTargetPos, scratchDir) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const fx = sanitizeFinite(cameraForwardXZ?.x, 0);
  const fz = sanitizeFinite(cameraForwardXZ?.z, -1);
  const fLen = Math.hypot(fx, fz);
  const nfx = fLen > 1e-5 ? fx / fLen : 0;
  const nfz = fLen > 1e-5 ? fz / fLen : -1;

  let bestTarget = null;
  let bestScore = Infinity;
  for (let i = 0; i < candidates.length; i += 1) {
    const t = candidates[i];
    if (!t || t.alive === false) continue;
    resolveTargetLockPointInto(t, scratchTargetPos);
    const dx = scratchTargetPos.x - playerPivot.x;
    const dy = scratchTargetPos.y - playerPivot.y;
    const dz = scratchTargetPos.z - playerPivot.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > getLockOnRangesForTarget(t).acquire) continue;
    if (!checkLockOnLineOfSight(physicsWorld, collisionMask, playerPivot, scratchTargetPos, scratchDir)) continue;

    const hDist = Math.hypot(dx, dz);
    const dot = hDist > 1e-4 ? (dx / hDist) * nfx + (dz / hDist) * nfz : 1;
    if (dot < -0.2) continue;
    const score = dist * (1.35 - 0.55 * dot);
    if (score < bestScore) {
      bestScore = score;
      bestTarget = t;
    }
  }
  return bestTarget;
}

export function selectSwitchLockOnCandidate(directionSign, currentTarget, currentTargetId, candidates, playerPivot, cameraRightXZ, physicsWorld, collisionMask, scratchTargetPos, scratchDir) {
  if (!currentTarget || !Array.isArray(candidates)) return null;
  const dir = directionSign >= 0 ? 1 : -1;
  const rx = sanitizeFinite(cameraRightXZ?.x, 1);
  const rz = sanitizeFinite(cameraRightXZ?.z, 0);
  resolveTargetLockPointInto(currentTarget, scratchTargetPos);
  const curSide = (scratchTargetPos.x - playerPivot.x) * rx + (scratchTargetPos.z - playerPivot.z) * rz;

  let chosen = null;
  let bestDelta = Infinity;
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    if (!c || c.alive === false || String(c.id) === currentTargetId) continue;
    resolveTargetLockPointInto(c, scratchTargetPos);
    const dist = Math.hypot(scratchTargetPos.x - playerPivot.x, scratchTargetPos.y - playerPivot.y, scratchTargetPos.z - playerPivot.z);
    if (dist > getLockOnRangesForTarget(c).acquire) continue;
    if (!checkLockOnLineOfSight(physicsWorld, collisionMask, playerPivot, scratchTargetPos, scratchDir)) continue;
    const side = (scratchTargetPos.x - playerPivot.x) * rx + (scratchTargetPos.z - playerPivot.z) * rz;
    const delta = (side - curSide) * dir;
    if (delta > 0.15 && delta < bestDelta) {
      bestDelta = delta;
      chosen = c;
    }
  }
  return chosen;
}

/**
 * 评估当前锁怪朝向与目标的偏差是否处于内侧软视野安全走廊（±15° 内严格零旋转）。
 */
export function evaluateSoftCorridorHold(currentYawRad, targetYawRad, corridorHalfYawRad = LOCK_ON_DEFAULTS.softCorridorHalfYawRad) {
  const deltaYaw = wrapAngleRad(sanitizeFinite(targetYawRad, 0) - sanitizeFinite(currentYawRad, 0));
  const half = clampScalar(sanitizeFinite(corridorHalfYawRad, LOCK_ON_DEFAULTS.softCorridorHalfYawRad), 0, Math.PI * 0.45);
  const absDelta = Math.abs(deltaYaw);
  const inCorridor = absDelta <= half;
  const excessYawRad = inCorridor ? 0 : deltaYaw - Math.sign(deltaYaw) * half;
  return { inCorridor, yawErrorRad: deltaYaw, yawErrorDeg: (deltaYaw * 180) / Math.PI, excessYawRad };
}

/**
 * 《艾尔登法环》双目标软视野走廊水平角步进（决策 #86「宁不动旋转」）：
 *   1. 内侧舒适区（默认 ±15°）严格保持零旋转（Δyaw === 0），彻底根治微走位诱发的眩晕；
 *   2. 仅当目标逼近或离开舒适区边界时，对越界余量施加温和柔转；近身 <= 2.20m 渐进衰减至 0.25× 且严守 3.2 rad/s 角速上限。
 */
export function stepEldenRingLockOnYaw({
  currentYawRad,
  targetYawRad,
  horizDist,
  deltaSeconds,
  instant = false,
  isSwitchingTarget = false,
  softCorridorHalfYawRad = LOCK_ON_DEFAULTS.softCorridorHalfYawRad,
}) {
  if (instant) return wrapAngleRad(targetYawRad);
  const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.1);
  if (dt <= 0) return wrapAngleRad(currentYawRad);

  const deltaYaw = wrapAngleRad(targetYawRad - currentYawRad);
  const corridorHalf = isSwitchingTarget
    ? 0
    : clampScalar(sanitizeFinite(softCorridorHalfYawRad, LOCK_ON_DEFAULTS.softCorridorHalfYawRad), 0, Math.PI * 0.45);
  if (Math.abs(deltaYaw) <= corridorHalf) {
    return wrapAngleRad(currentYawRad);
  }
  const effectiveDelta = deltaYaw - Math.sign(deltaYaw) * corridorHalf;
  const closeSpan = Math.max(0.1, LOCK_ON_DEFAULTS.closeRangeDampingRadiusMeters - LOCK_ON_DEFAULTS.singularityEnterMeters);
  const closeT = clampScalar((sanitizeFinite(horizDist, 4.0) - LOCK_ON_DEFAULTS.singularityEnterMeters) / closeSpan, 0, 1);
  const closeScale = isSwitchingTarget ? 1.0 : (LOCK_ON_DEFAULTS.closeRangeMinRateScale + (1 - LOCK_ON_DEFAULTS.closeRangeMinRateScale) * closeT);

  const dampedStep = effectiveDelta * (1 - Math.exp(-LOCK_ON_DEFAULTS.yawTrackingDamping * closeScale * dt));
  const maxRate = (isSwitchingTarget ? LOCK_ON_DEFAULTS.switchMaxYawRateRadPerSec : LOCK_ON_DEFAULTS.maxYawRateRadPerSec) * closeScale;
  const clampedStep = clampScalar(dampedStep, -maxRate * dt, maxRate * dt);
  return wrapAngleRad(currentYawRad + clampedStep);
}

/**
 * 解算《艾尔登法环》锁怪双人同屏安全框（[-0.78, +0.78] / 竖屏 Y >= -0.55）、目标身高自适应俯仰与近身扩臂。
 */
export function computeLockOnFramingInto({
  pivotPosition,
  targetLockPoint,
  target,
  desiredDistance,
  fovDegrees,
  aspect,
  lockOnPitchPeekRad,
  microPitchRad,
  outLookAt,
  outFraming,
}) {
  const toBossX = targetLockPoint.x - pivotPosition.x;
  const toBossY = targetLockPoint.y - pivotPosition.y;
  const toBossZ = targetLockPoint.z - pivotPosition.z;
  const horizDist = Math.hypot(toBossX, toBossZ);

  const bossHeight = Math.max(0.6, sanitizeFinite(target?.boundsHeightMeters, 1.8));
  const isBoss = Boolean(target?.isBoss || bossHeight > LOCK_ON_DEFAULTS.bossHeightThresholdMeters);

  // LookAt = lerp(P2, P1, w ∈ [0.36, 0.58])：贴身偏主角站位、中远距偏目标前摇
  const w = clampScalar(0.36 + clampScalar((horizDist - 1.8) / 14.0, 0, 1) * 0.22, 0.36, 0.58);
  outLookAt.x = pivotPosition.x + toBossX * w;
  outLookAt.y = pivotPosition.y + toBossY * w;
  outLookAt.z = pivotPosition.z + toBossZ * w;

  const safeAspect = clampScalar(sanitizeFinite(aspect, 16 / 10), 0.35, 3.5);
  const halfFovV = (clampScalar(sanitizeFinite(fovDegrees, 54), 25, 95) * Math.PI) / 360;
  const tanHalfV = Math.tan(halfFovV);
  const portraitBoost = safeAspect < 0.85 ? 1.35 : 1.0;
  const verticalSpanNeeded = Math.max(1.2, (bossHeight * 0.72 + Math.abs(toBossY) * 0.5)) * portraitBoost;
  const framingMinDist = verticalSpanNeeded / Math.max(0.25, tanHalfV * 0.62);
  const baseDist = Math.max(0.5, sanitizeFinite(desiredDistance, 5.2));
  const bossExtraDist = isBoss ? clampScalar((bossHeight - 2.2) * 1.15, 0, 4.2) : 0;
  // 近身格斗圈（<3.0m）温和扩臂防主角背影遮挡敌人起手
  const closeArmBoost = clampScalar((3.0 - horizDist) / 2.0, 0, 1) * LOCK_ON_DEFAULTS.closeRangeArmBoostMeters;

  outFraming.desiredDistance = clampScalar(Math.max(baseDist + bossExtraDist + closeArmBoost, framingMinDist), 3.4, 13.5);
  // 目标身高自适应俯仰：1.8m 人形轻俯视 0.22 rad，4.0m 高大 Boss 自动柔和抬平仰视至 ~0.07~0.14 rad
  const heightNorm = clampScalar((bossHeight - 1.8) / 2.2, 0, 1);
  const elevAngle = Math.atan2(Math.max(0, toBossY), Math.max(1.5, horizDist));
  const adaptivePitch = clampScalar(0.22 - heightNorm * 0.11 - elevAngle * 0.25, 0.05, 0.26);
  outFraming.pitchRad = clampScalar(adaptivePitch + lockOnPitchPeekRad + microPitchRad, 0.04, 0.68);
  outFraming.horizDist = horizDist;
  outFraming.toBossX = toBossX;
  outFraming.toBossZ = toBossZ;
  return outFraming;
}
