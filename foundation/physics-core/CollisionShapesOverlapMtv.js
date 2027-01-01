// CollisionShapesOverlapMtv.js — L0 窄相重叠检测与最小分离向量 MTV（AABB / 15 轴 SAT OBB / Sphere / Capsule · 零 DOM/零框架 · <=315L）。
// 单一职责：求解各类基础几何体之间的重叠穿透深度、分离法线与 MTV，避免在内部热点构造排序数组。

import {
  COLLISION_EPSILON,
  SHAPE_TYPES,
  add3,
  clampCollisionScalar,
  createAabbFromCenterHalfExtents,
  createCapsuleShape,
  createObbShape,
  createSphereShape,
  dot3,
  length3,
  normalize3,
  scale3,
  sub3,
} from './CollisionShapesPrimitives.js';
import { closestPointOnAabb, closestPointOnObb, closestPointOnSegment } from './CollisionShapesClosestAndRay.js';

export const NO_COLLISION_RESULT = Object.freeze({
  collided: false,
  hit: false,
  penetration: 0,
  depth: 0,
  normal: null,
  mtv: null,
});

function buildCollisionHit(depth, normal, contactPoint = undefined) {
  const hit = { collided: true, hit: true, penetration: depth, depth, normal, mtv: scale3(normal, depth) };
  if (contactPoint !== undefined) hit.contactPoint = contactPoint;
  return hit;
}

function resolveInsideAabbExit(point, aabb, radius, contactPoint) {
  let bestDist = point.x - aabb.min.x;
  let nx = -1, ny = 0, nz = 0;
  const dxMax = aabb.max.x - point.x;
  if (dxMax < bestDist) { bestDist = dxMax; nx = 1; ny = 0; nz = 0; }
  const dyMin = point.y - aabb.min.y;
  if (dyMin < bestDist) { bestDist = dyMin; nx = 0; ny = -1; nz = 0; }
  const dyMax = aabb.max.y - point.y;
  if (dyMax < bestDist) { bestDist = dyMax; nx = 0; ny = 1; nz = 0; }
  const dzMin = point.z - aabb.min.z;
  if (dzMin < bestDist) { bestDist = dzMin; nx = 0; ny = 0; nz = -1; }
  const dzMax = aabb.max.z - point.z;
  if (dzMax < bestDist) { bestDist = dzMax; nx = 0; ny = 0; nz = 1; }
  return buildCollisionHit(bestDist + radius, { x: nx, y: ny, z: nz }, contactPoint);
}

function obbLocalNormalToWorld(obb, localNormal) {
  return normalize3(
    add3(
      add3(scale3(obb.axes[0], localNormal.x), scale3(obb.axes[1], localNormal.y)),
      scale3(obb.axes[2], localNormal.z)
    )
  );
}

export function testAabbOverlapMtv(a, b) {
  const overlapX = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x);
  if (overlapX <= 0) return NO_COLLISION_RESULT;
  const overlapY = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y);
  if (overlapY <= 0) return NO_COLLISION_RESULT;
  const overlapZ = Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z);
  if (overlapZ <= 0) return NO_COLLISION_RESULT;

  if (overlapX <= overlapY && overlapX <= overlapZ) {
    return buildCollisionHit(overlapX, { x: (a.min.x + a.max.x) >= (b.min.x + b.max.x) ? 1 : -1, y: 0, z: 0 });
  }
  if (overlapY <= overlapZ) {
    return buildCollisionHit(overlapY, { x: 0, y: (a.min.y + a.max.y) >= (b.min.y + b.max.y) ? 1 : -1, z: 0 });
  }
  return buildCollisionHit(overlapZ, { x: 0, y: 0, z: (a.min.z + a.max.z) >= (b.min.z + b.max.z) ? 1 : -1 });
}

function obbRadiusOnAxis(obb, ax, ay, az) {
  const u = obb.axes[0], v = obb.axes[1], w = obb.axes[2];
  return (
    Math.abs(u.x * ax + u.y * ay + u.z * az) * obb.halfExtents.x +
    Math.abs(v.x * ax + v.y * ay + v.z * az) * obb.halfExtents.y +
    Math.abs(w.x * ax + w.y * ay + w.z * az) * obb.halfExtents.z
  );
}

/**
 * 15 轴分离轴定理（SAT）：6 面法线 + 9 棱边叉乘轴，直接标量求值消除临时轴数组分配。
 */
export function testObbOverlapMtv(obbA, obbB) {
  const dcx = obbA.center.x - obbB.center.x;
  const dcy = obbA.center.y - obbB.center.y;
  const dcz = obbA.center.z - obbB.center.z;
  let minOverlap = Infinity;
  let bestNx = 0, bestNy = 1, bestNz = 0;
  let hasBest = false;

  const testAxis = (ax, ay, az) => {
    const centerProj = dcx * ax + dcy * ay + dcz * az;
    const overlap = obbRadiusOnAxis(obbA, ax, ay, az) + obbRadiusOnAxis(obbB, ax, ay, az) - Math.abs(centerProj);
    if (overlap <= 0) return false;
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sign = centerProj >= 0 ? 1 : -1;
      bestNx = ax * sign; bestNy = ay * sign; bestNz = az * sign;
      hasBest = true;
    }
    return true;
  };

  for (let i = 0; i < 3; i += 1) if (!testAxis(obbA.axes[i].x, obbA.axes[i].y, obbA.axes[i].z)) return NO_COLLISION_RESULT;
  for (let j = 0; j < 3; j += 1) if (!testAxis(obbB.axes[j].x, obbB.axes[j].y, obbB.axes[j].z)) return NO_COLLISION_RESULT;
  for (let i = 0; i < 3; i += 1) {
    const a = obbA.axes[i];
    for (let j = 0; j < 3; j += 1) {
      const b = obbB.axes[j];
      const cx = a.y * b.z - a.z * b.y, cy = a.z * b.x - a.x * b.z, cz = a.x * b.y - a.y * b.x;
      const cLen = Math.hypot(cx, cy, cz);
      if (cLen > 1e-5) {
        const inv = 1 / cLen;
        if (!testAxis(cx * inv, cy * inv, cz * inv)) return NO_COLLISION_RESULT;
      }
    }
  }
  return hasBest && Number.isFinite(minOverlap) ? buildCollisionHit(minOverlap, { x: bestNx, y: bestNy, z: bestNz }) : NO_COLLISION_RESULT;
}

export function testSphereVsSphereMtv(sphereA, sphereB) {
  const diff = sub3(sphereA.center, sphereB.center);
  const dist = length3(diff);
  const sumR = sphereA.radius + sphereB.radius;
  if (dist >= sumR) return NO_COLLISION_RESULT;
  const normal = dist > COLLISION_EPSILON ? scale3(diff, 1 / dist) : { x: 0, y: 1, z: 0 };
  return buildCollisionHit(sumR - dist, normal);
}

export function testSphereVsAabbMtv(sphere, aabb) {
  const closest = closestPointOnAabb(sphere.center, aabb);
  const diff = sub3(sphere.center, closest);
  const distSq = dot3(diff, diff);
  if (distSq >= sphere.radius * sphere.radius) return NO_COLLISION_RESULT;
  if (distSq > 1e-12) {
    const dist = Math.sqrt(distSq);
    return buildCollisionHit(sphere.radius - dist, scale3(diff, 1 / dist), closest);
  }
  return resolveInsideAabbExit(sphere.center, aabb, sphere.radius, closest);
}

export function testSphereVsObbMtv(sphere, obb) {
  const rel = sub3(sphere.center, obb.center);
  const localSphere = createSphereShape({
    center: { x: dot3(rel, obb.axes[0]), y: dot3(rel, obb.axes[1]), z: dot3(rel, obb.axes[2]) },
    radius: sphere.radius,
  });
  const localHit = testSphereVsAabbMtv(localSphere, createAabbFromCenterHalfExtents({ x: 0, y: 0, z: 0 }, obb.halfExtents));
  if (!localHit.collided) return NO_COLLISION_RESULT;
  return buildCollisionHit(localHit.depth, obbLocalNormalToWorld(obb, localHit.normal), closestPointOnObb(sphere.center, obb));
}

export function testSphereVsCapsuleMtv(sphere, capsule) {
  const segPt = closestPointOnSegment(sphere.center, capsule.start, capsule.end);
  const diff = sub3(sphere.center, segPt);
  const dist = length3(diff);
  const sumR = sphere.radius + capsule.radius;
  if (dist >= sumR) return NO_COLLISION_RESULT;
  const normal = dist > COLLISION_EPSILON ? scale3(diff, 1 / dist) : { x: 0, y: 1, z: 0 };
  return buildCollisionHit(sumR - dist, normal, add3(segPt, scale3(normal, capsule.radius)));
}

function closestPointsBetweenSegments(p1, q1, p2, q2) {
  const d1 = sub3(q1, p1), d2 = sub3(q2, p2), r = sub3(p1, p2);
  const a = dot3(d1, d1), e = dot3(d2, d2), f = dot3(d2, r);
  let s = 0, t = 0;
  if (a <= 1e-10 && e <= 1e-10) return { c1: p1, c2: p2 };
  if (a <= 1e-10) {
    t = clampCollisionScalar(f / e, 0, 1);
  } else {
    const c = dot3(d1, r);
    if (e <= 1e-10) {
      s = clampCollisionScalar(-c / a, 0, 1);
    } else {
      const b = dot3(d1, d2);
      const denom = a * e - b * b;
      s = denom !== 0 ? clampCollisionScalar((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clampCollisionScalar(-c / a, 0, 1); }
      else if (t > 1) { t = 1; s = clampCollisionScalar((b - c) / a, 0, 1); }
    }
  }
  return { c1: add3(p1, scale3(d1, s)), c2: add3(p2, scale3(d2, t)) };
}

function segmentToAabbDistSqAtT(a, b, t, aabb) {
  const px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t, pz = a.z + (b.z - a.z) * t;
  const dx = px - clampCollisionScalar(px, aabb.min.x, aabb.max.x);
  const dy = py - clampCollisionScalar(py, aabb.min.y, aabb.max.y);
  const dz = pz - clampCollisionScalar(pz, aabb.min.z, aabb.max.z);
  return dx * dx + dy * dy + dz * dz;
}

function closestPointOnSegmentToAabb(a, b, aabb) {
  let bestT = 0.5, bestDistSq = Infinity;
  for (let i = 0; i <= 8; i += 1) {
    const t = i / 8;
    const distSq = segmentToAabbDistSqAtT(a, b, t, aabb);
    if (distSq < bestDistSq) { bestDistSq = distSq; bestT = t; }
  }
  let left = Math.max(0, bestT - 0.125), right = Math.min(1, bestT + 0.125);
  for (let iter = 0; iter < 12; iter += 1) {
    const m1 = left + (right - left) / 3;
    const m2 = right - (right - left) / 3;
    if (segmentToAabbDistSqAtT(a, b, m1, aabb) < segmentToAabbDistSqAtT(a, b, m2, aabb)) right = m2;
    else left = m1;
  }
  const finalT = (left + right) * 0.5;
  const segPt = { x: a.x + (b.x - a.x) * finalT, y: a.y + (b.y - a.y) * finalT, z: a.z + (b.z - a.z) * finalT };
  return { segPt, boxPt: closestPointOnAabb(segPt, aabb) };
}

export function testCapsuleVsAabbMtv(capsule, aabb) {
  const { segPt, boxPt } = closestPointOnSegmentToAabb(capsule.start, capsule.end, aabb);
  const diff = sub3(segPt, boxPt);
  const distSq = dot3(diff, diff);
  if (distSq >= capsule.radius * capsule.radius) return NO_COLLISION_RESULT;
  if (distSq > 1e-10) {
    const dist = Math.sqrt(distSq);
    return buildCollisionHit(capsule.radius - dist, scale3(diff, 1 / dist), boxPt);
  }
  return resolveInsideAabbExit(segPt, aabb, capsule.radius, boxPt);
}

export function testCapsuleVsObbMtv(capsule, obb) {
  const relStart = sub3(capsule.start, obb.center);
  const relEnd = sub3(capsule.end, obb.center);
  const localCapsule = createCapsuleShape({
    start: { x: dot3(relStart, obb.axes[0]), y: dot3(relStart, obb.axes[1]), z: dot3(relStart, obb.axes[2]) },
    end: { x: dot3(relEnd, obb.axes[0]), y: dot3(relEnd, obb.axes[1]), z: dot3(relEnd, obb.axes[2]) },
    radius: capsule.radius,
  });
  const localHit = testCapsuleVsAabbMtv(localCapsule, createAabbFromCenterHalfExtents({ x: 0, y: 0, z: 0 }, obb.halfExtents));
  return localHit.collided ? buildCollisionHit(localHit.depth, obbLocalNormalToWorld(obb, localHit.normal)) : NO_COLLISION_RESULT;
}

export function testCapsuleVsCapsuleMtv(capA, capB) {
  const { c1, c2 } = closestPointsBetweenSegments(capA.start, capA.end, capB.start, capB.end);
  const diff = sub3(c1, c2);
  const dist = length3(diff);
  const sumR = capA.radius + capB.radius;
  if (dist >= sumR) return NO_COLLISION_RESULT;
  const normal = dist > COLLISION_EPSILON ? scale3(diff, 1 / dist) : { x: 0, y: 1, z: 0 };
  return buildCollisionHit(sumR - dist, normal);
}

export function testShapeOverlapMtv(shapeA, shapeB) {
  const flip = (hit) => (hit && hit.collided ? { ...hit, normal: scale3(hit.normal, -1), mtv: scale3(hit.mtv, -1) } : NO_COLLISION_RESULT);
  const aType = shapeA.type, bType = shapeB.type;
  if (aType === SHAPE_TYPES.AABB && bType === SHAPE_TYPES.AABB) return testAabbOverlapMtv(shapeA, shapeB);
  if (aType === SHAPE_TYPES.SPHERE && bType === SHAPE_TYPES.SPHERE) return testSphereVsSphereMtv(shapeA, shapeB);
  if (aType === SHAPE_TYPES.SPHERE && bType === SHAPE_TYPES.AABB) return testSphereVsAabbMtv(shapeA, shapeB);
  if (aType === SHAPE_TYPES.AABB && bType === SHAPE_TYPES.SPHERE) return flip(testSphereVsAabbMtv(shapeB, shapeA));
  if (aType === SHAPE_TYPES.SPHERE && bType === SHAPE_TYPES.OBB) return testSphereVsObbMtv(shapeA, shapeB);
  if (aType === SHAPE_TYPES.OBB && bType === SHAPE_TYPES.SPHERE) return flip(testSphereVsObbMtv(shapeB, shapeA));
  if (aType === SHAPE_TYPES.SPHERE && bType === SHAPE_TYPES.CAPSULE) return testSphereVsCapsuleMtv(shapeA, shapeB);
  if (aType === SHAPE_TYPES.CAPSULE && bType === SHAPE_TYPES.SPHERE) return flip(testSphereVsCapsuleMtv(shapeB, shapeA));
  if (aType === SHAPE_TYPES.OBB && bType === SHAPE_TYPES.OBB) return testObbOverlapMtv(shapeA, shapeB);
  if (aType === SHAPE_TYPES.OBB && bType === SHAPE_TYPES.AABB) {
    return testObbOverlapMtv(shapeA, createObbShape({ center: scale3(add3(shapeB.min, shapeB.max), 0.5), halfExtents: scale3(sub3(shapeB.max, shapeB.min), 0.5) }));
  }
  if (aType === SHAPE_TYPES.AABB && bType === SHAPE_TYPES.OBB) {
    return testObbOverlapMtv(createObbShape({ center: scale3(add3(shapeA.min, shapeA.max), 0.5), halfExtents: scale3(sub3(shapeA.max, shapeA.min), 0.5) }), shapeB);
  }
  if (aType === SHAPE_TYPES.CAPSULE && bType === SHAPE_TYPES.AABB) return testCapsuleVsAabbMtv(shapeA, shapeB);
  if (aType === SHAPE_TYPES.AABB && bType === SHAPE_TYPES.CAPSULE) return flip(testCapsuleVsAabbMtv(shapeB, shapeA));
  if (aType === SHAPE_TYPES.CAPSULE && bType === SHAPE_TYPES.OBB) return testCapsuleVsObbMtv(shapeA, shapeB);
  if (aType === SHAPE_TYPES.OBB && bType === SHAPE_TYPES.CAPSULE) return flip(testCapsuleVsObbMtv(shapeB, shapeA));
  if (aType === SHAPE_TYPES.CAPSULE && bType === SHAPE_TYPES.CAPSULE) return testCapsuleVsCapsuleMtv(shapeA, shapeB);
  return NO_COLLISION_RESULT;
}
