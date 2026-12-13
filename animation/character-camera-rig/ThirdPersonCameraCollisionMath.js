// ThirdPersonCameraCollisionMath.js — 5 射线球体防穿墙拉近、狭小空间过肩偏置与近距半透明纯计算单元（SPEC-ENG-KISS-001，零 GC）。

import { clampNumber } from './ThirdPersonCameraProfilesAndMetrics.js';

export function extractWallHitDistance(rawResult) {
  if (rawResult === null || rawResult === undefined || rawResult === false) return null;
  if (typeof rawResult === 'number') return Number.isFinite(rawResult) && rawResult >= 0 ? rawResult : null;
  if (typeof rawResult === 'object' && rawResult.hit && Number.isFinite(rawResult.hitDistance)) {
    return rawResult.hitDistance >= 0 ? rawResult.hitDistance : null;
  }
  return null;
}

export function createCameraCollisionScratch() {
  return {
    probeOrigin: { x: 0, y: 0, z: 0 },
    probeTarget: { x: 0, y: 0, z: 0 },
    wallResult: { blocked: false, allowedDistance: 0, hitDistance: null },
    indoorBiasTarget: { x: 0, y: 0 },
  };
}

/**
 * 5 射线球体近似防穿墙拉近计算（复用 scratch，热路径严格零堆分配）。
 */
export function resolveWallPullbackDistanceInto(
  wallCollisionResolver,
  config,
  pivotPosition,
  desiredCamPosition,
  desiredDistance,
  rightX,
  rightZ,
  yawRadians,
  pitchRadians,
  scratch
) {
  const out = scratch.wallResult;
  out.blocked = false;
  out.allowedDistance = desiredDistance;
  out.hitDistance = null;
  if (!wallCollisionResolver) return out;

  const probeRadius = config.collisionProbeRadiusMeters;
  const multiRay = config.enableMultiRaySphereApprox && probeRadius > 1e-4;
  const probeCount = multiRay ? 5 : 1;

  const fx = Math.sin(yawRadians);
  const fz = Math.cos(yawRadians);
  const sinP = Math.sin(pitchRadians);
  const cosP = Math.cos(pitchRadians);
  const ux = fx * sinP;
  const uy = cosP;
  const uz = fz * sinP;

  const probeOrigin = scratch.probeOrigin;
  const probeTarget = scratch.probeTarget;
  let closestHitDistance = null;

  for (let i = 0; i < probeCount; i += 1) {
    let offR = 0;
    let offU = 0;
    if (i === 1) offR = probeRadius;
    else if (i === 2) offR = -probeRadius;
    else if (i === 3) offU = probeRadius;
    else if (i === 4) offU = -probeRadius;

    const originR = offR * 0.35;
    const originU = offU * 0.35;
    probeOrigin.x = pivotPosition.x + rightX * originR + ux * originU;
    probeOrigin.y = pivotPosition.y + uy * originU;
    probeOrigin.z = pivotPosition.z + rightZ * originR + uz * originU;

    probeTarget.x = desiredCamPosition.x + rightX * offR + ux * offU;
    probeTarget.y = desiredCamPosition.y + uy * offU;
    probeTarget.z = desiredCamPosition.z + rightZ * offR + uz * offU;

    const probeLen = Math.hypot(
      probeTarget.x - probeOrigin.x,
      probeTarget.y - probeOrigin.y,
      probeTarget.z - probeOrigin.z
    );
    const hitDist = extractWallHitDistance(
      wallCollisionResolver(probeOrigin, probeTarget, Math.max(desiredDistance, probeLen))
    );
    if (hitDist !== null && hitDist < desiredDistance) {
      if (closestHitDistance === null || hitDist < closestHitDistance) {
        closestHitDistance = hitDist;
      }
    }
  }

  if (closestHitDistance !== null) {
    out.blocked = true;
    out.hitDistance = closestHitDistance;
    out.allowedDistance = clampNumber(
      closestHitDistance - config.collisionMarginMeters,
      config.minPullbackDistanceMeters,
      desiredDistance
    );
  }
  return out;
}

/**
 * 计算狭小空间（< narrowSpaceThreshold）轻过肩偏移目标（写入 out 零 GC）。
 */
export function evaluateIndoorShoulderBiasInto(currentDistance, config, out) {
  const target = out || { x: 0, y: 0 };
  if (config.enableIndoorShoulderBias && currentDistance < config.narrowSpaceThreshold) {
    const denom = Math.max(0.25, config.narrowSpaceThreshold - config.fadeStartDist);
    const t = clampNumber((config.narrowSpaceThreshold - currentDistance) / denom, 0, 1);
    const smoothW = t * t * (3 - 2 * t);
    target.x = config.indoorShoulderBiasX * smoothW;
    target.y = config.indoorShoulderBiasY * smoothW;
  } else {
    target.x = 0;
    target.y = 0;
  }
  return target;
}

export function computeCharacterOpacityHint(currentDistance, config) {
  if (currentDistance <= config.nearHideDistanceMeters) return 0;
  if (currentDistance >= config.nearFadeStartDistanceMeters) return 1;
  const span = Math.max(1e-4, config.nearFadeStartDistanceMeters - config.nearHideDistanceMeters);
  return Number(clampNumber((currentDistance - config.nearHideDistanceMeters) / span, 0, 1).toFixed(4));
}

export function computePlayerFadeOpacity(currentDistance, config) {
  if (currentDistance >= config.fadeStartDist) return 1.0;
  if (currentDistance <= config.fadeMinDist) return config.minOpacity;
  const span = Math.max(1e-4, config.fadeStartDist - config.fadeMinDist);
  const t = clampNumber((currentDistance - config.fadeMinDist) / span, 0, 1);
  return Number((config.minOpacity + (1.0 - config.minOpacity) * t).toFixed(4));
}
