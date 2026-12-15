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
  normalAcquireRangeMeters: 24.0,
  normalBreakRangeMeters: 28.0,
  bossAcquireRangeMeters: 32.0,
  bossBreakRangeMeters: 38.0,
  bossHeightThresholdMeters: 2.4,
  occlusionGraceSeconds: 1.2,
  switchCooldownSeconds: 0.20,
  deathLingerSeconds: 0.30,
  defaultLockOnPitchPeekRad: 0.0,
  maxPlayerMicroYawRad: (22 * Math.PI) / 180,
  maxPlayerMicroPitchRad: (18 * Math.PI) / 180,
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
  const lockRatio = h > LOCK_ON_DEFAULTS.bossHeightThresholdMeters ? 0.62 : 0.65;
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
 * 解算锁怪双人同屏安全框（[-0.78, +0.78] / 竖屏 Y >= -0.55）与大 Boss 防戳地臂长/俯仰。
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

  // LookAt = lerp(P2, P1, w ∈ [0.38, 0.60])
  const w = clampScalar(0.38 + clampScalar((horizDist - 2.0) / 14.0, 0, 1) * 0.22, 0.38, 0.60);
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

  outFraming.desiredDistance = clampScalar(Math.max(baseDist + bossExtraDist, framingMinDist), 3.4, 13.5);
  const basePitch = isBoss ? 0.16 : 0.24;
  outFraming.pitchRad = clampScalar(basePitch + lockOnPitchPeekRad + microPitchRad, 0.04, 0.72);
  outFraming.horizDist = horizDist;
  outFraming.toBossX = toBossX;
  outFraming.toBossZ = toBossZ;
  return outFraming;
}
