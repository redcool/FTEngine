// CollisionShapesSphereCast.js — L0 真连续球体扫掠解析求解（Triangle / AABB / OBB / Sphere / Capsule · 零 DOM/零框架 · <=290L）。
// 单一职责：解析求交球体扫掠的面、棱边圆柱与顶点球，彻底杜绝墙角、斜屋顶与薄隔板穿面，并消除逐三角临时边缘数组分配。

import {
  COLLISION_EPSILON,
  SHAPE_TYPES,
  add3,
  createAabbFromCenterHalfExtents,
  createAabbShape,
  createCapsuleShape,
  createSphereShape,
  cross3,
  dot3,
  length3,
  normalize3,
  scale3,
  sub3,
} from './CollisionShapesPrimitives.js';
import {
  closestPointOnAabb,
  closestPointOnSegment,
  closestPointOnTriangle,
  intersectRayAabb,
  intersectRayCapsule,
  intersectRaySphere,
} from './CollisionShapesClosestAndRay.js';
import { testSphereVsAabbMtv } from './CollisionShapesOverlapMtv.js';

const AABB_EDGE_PAIRS = Object.freeze([
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
]);

function pointInTriangle(p, a, b, c) {
  const v0 = sub3(c, a);
  const v1 = sub3(b, a);
  const v2 = sub3(p, a);
  const dot00 = dot3(v0, v0);
  const dot01 = dot3(v0, v1);
  const dot02 = dot3(v0, v2);
  const dot11 = dot3(v1, v1);
  const dot12 = dot3(v1, v2);
  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) <= 1e-12) return false;
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  return u >= -1e-5 && v >= -1e-5 && u + v <= 1 + 1e-5;
}

function sweepRayVsSegmentCylinder(origin, dir, radius, maxDist, e0, e1) {
  const edge = sub3(e1, e0);
  const edgeLenSq = dot3(edge, edge);
  if (edgeLenSq <= 1e-12) return null;
  const m = sub3(origin, e0);
  const md = dot3(m, edge);
  const nd = dot3(dir, edge);
  const mm = dot3(m, m);
  const mn = dot3(m, dir);

  const a = edgeLenSq - nd * nd;
  const b = edgeLenSq * mn - md * nd;
  const c = edgeLenSq * (mm - radius * radius) - md * md;
  if (Math.abs(a) <= 1e-10) return null;
  const disc = b * b - a * c;
  if (disc < 0) return null;

  const t = (-b - Math.sqrt(disc)) / a;
  if (t < 0 || t > maxDist) return null;
  const s = (md + t * nd) / edgeLenSq;
  if (s < 0 || s > 1) return null;

  const sphereCenterAtT = add3(origin, scale3(dir, t));
  const edgePoint = add3(e0, scale3(edge, s));
  const normal = normalize3(sub3(sphereCenterAtT, edgePoint), scale3(dir, -1));
  return { distance: t, point: edgePoint, normal };
}

function sweepRayVsVertexSphere(origin, dir, radius, maxDist, vertex) {
  const m = sub3(origin, vertex);
  const b = dot3(m, dir);
  const c = dot3(m, m) - radius * radius;
  if (c > 0 && b > 0) return null;
  const disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t < 0 || t > maxDist) return null;
  const sphereCenterAtT = add3(origin, scale3(dir, t));
  const normal = normalize3(sub3(sphereCenterAtT, vertex), scale3(dir, -1));
  return { distance: t, point: vertex, normal };
}

/**
 * 球体连续扫掠 vs 任意 3D 三角形（双面解析精确求解：初始重叠 + 三角形内面 + 3 条棱边 + 3 个顶点）。
 */
export function sphereCastTriangle(origin, dir, radius, maxDistance, a, b, c) {
  const r = Math.max(COLLISION_EPSILON, radius);
  const initClosest = closestPointOnTriangle(origin, a, b, c);
  const initDiff = sub3(origin, initClosest);
  const initDistSq = dot3(initDiff, initDiff);
  if (initDistSq <= r * r) {
    let normal;
    if (initDistSq > 1e-12) {
      normal = scale3(initDiff, 1 / Math.sqrt(initDistSq));
    } else {
      const triN = normalize3(cross3(sub3(b, a), sub3(c, a)), scale3(dir, -1));
      normal = dot3(triN, dir) <= 0 ? triN : scale3(triN, -1);
    }
    return { hit: true, distance: 0, fraction: 0, point: initClosest, normal, startedOverlapping: true };
  }

  let bestDist = maxDistance + 1;
  let bestPoint = null;
  let bestNormal = null;

  // 1. 三角形内面解析求交（双面自动翻转法线，确保薄隔板两面严防穿透）
  const rawN = cross3(sub3(b, a), sub3(c, a));
  const rawNLen = length3(rawN);
  if (rawNLen > 1e-10) {
    let n = scale3(rawN, 1 / rawNLen);
    let signedDist = dot3(sub3(origin, a), n);
    if (signedDist < 0) {
      n = scale3(n, -1);
      signedDist = -signedDist;
    }
    const vn = dot3(dir, n);
    if (vn < -1e-8) {
      const tPlane = (signedDist - r) / -vn;
      if (tPlane >= 0 && tPlane <= maxDistance && tPlane < bestDist) {
        const contactPt = sub3(add3(origin, scale3(dir, tPlane)), scale3(n, r));
        if (pointInTriangle(contactPt, a, b, c)) {
          bestDist = tPlane;
          bestPoint = contactPt;
          bestNormal = n;
        }
      }
    }
  }

  // 2. 三条棱边圆柱解析扫掠（直接展开 3 次调用避免每三角形构造临时数组）
  const considerHit = (candidate) => {
    if (candidate && candidate.distance < bestDist) {
      bestDist = candidate.distance;
      bestPoint = candidate.point;
      bestNormal = candidate.normal;
    }
  };
  considerHit(sweepRayVsSegmentCylinder(origin, dir, r, Math.min(maxDistance, bestDist), a, b));
  considerHit(sweepRayVsSegmentCylinder(origin, dir, r, Math.min(maxDistance, bestDist), b, c));
  considerHit(sweepRayVsSegmentCylinder(origin, dir, r, Math.min(maxDistance, bestDist), c, a));

  // 3. 三个顶点球体解析扫掠
  considerHit(sweepRayVsVertexSphere(origin, dir, r, Math.min(maxDistance, bestDist), a));
  considerHit(sweepRayVsVertexSphere(origin, dir, r, Math.min(maxDistance, bestDist), b));
  considerHit(sweepRayVsVertexSphere(origin, dir, r, Math.min(maxDistance, bestDist), c));

  if (bestDist > maxDistance || !bestPoint) return null;
  return { hit: true, distance: bestDist, fraction: bestDist / maxDistance, point: bestPoint, normal: bestNormal, startedOverlapping: false };
}

/**
 * 球体连续扫掠 vs AABB（精确 Minkowski 膨胀圆角盒求解：6 面 + 12 棱边 + 8 顶点）。
 */
export function sphereCastAabb(origin, direction, radius, maxDistance, aabb) {
  const dir = normalize3(direction, { x: 0, y: 0, z: -1 });
  const r = Math.max(COLLISION_EPSILON, radius);

  const initMtv = testSphereVsAabbMtv({ type: SHAPE_TYPES.SPHERE, center: origin, radius: r }, aabb);
  if (initMtv && initMtv.collided) {
    return {
      hit: true,
      distance: 0,
      fraction: 0,
      point: initMtv.contactPoint || closestPointOnAabb(origin, aabb),
      normal: initMtv.normal,
      startedOverlapping: true,
    };
  }

  const expanded = createAabbShape(
    { x: aabb.min.x - r, y: aabb.min.y - r, z: aabb.min.z - r },
    { x: aabb.max.x + r, y: aabb.max.y + r, z: aabb.max.z + r }
  );
  const broadHit = intersectRayAabb({ type: SHAPE_TYPES.RAY, origin, direction: dir, maxDistance }, expanded);
  if (!broadHit) return null;

  const p = broadHit.point;
  const insideAxes =
    (p.x >= aabb.min.x && p.x <= aabb.max.x ? 1 : 0) +
    (p.y >= aabb.min.y && p.y <= aabb.max.y ? 1 : 0) +
    (p.z >= aabb.min.z && p.z <= aabb.max.z ? 1 : 0);
  if (insideAxes >= 2) {
    return {
      hit: true,
      distance: broadHit.distance,
      fraction: broadHit.distance / maxDistance,
      point: closestPointOnAabb(p, aabb),
      normal: broadHit.normal,
      startedOverlapping: false,
    };
  }

  const mn = aabb.min, mx = aabb.max;
  const corners = [
    { x: mn.x, y: mn.y, z: mn.z }, { x: mx.x, y: mn.y, z: mn.z },
    { x: mx.x, y: mx.y, z: mn.z }, { x: mn.x, y: mx.y, z: mn.z },
    { x: mn.x, y: mn.y, z: mx.z }, { x: mx.x, y: mn.y, z: mx.z },
    { x: mx.x, y: mx.y, z: mx.z }, { x: mn.x, y: mx.y, z: mx.z },
  ];
  let bestDist = maxDistance + 1;
  let bestPoint = null;
  let bestNormal = null;

  for (let i = 0; i < AABB_EDGE_PAIRS.length; i += 1) {
    const pair = AABB_EDGE_PAIRS[i];
    const eh = sweepRayVsSegmentCylinder(origin, dir, r, Math.min(maxDistance, bestDist), corners[pair[0]], corners[pair[1]]);
    if (eh && eh.distance < bestDist) { bestDist = eh.distance; bestPoint = eh.point; bestNormal = eh.normal; }
  }
  for (let i = 0; i < corners.length; i += 1) {
    const vh = sweepRayVsVertexSphere(origin, dir, r, Math.min(maxDistance, bestDist), corners[i]);
    if (vh && vh.distance < bestDist) { bestDist = vh.distance; bestPoint = vh.point; bestNormal = vh.normal; }
  }

  if (bestDist > maxDistance || !bestPoint) return null;
  return { hit: true, distance: bestDist, fraction: bestDist / maxDistance, point: bestPoint, normal: bestNormal, startedOverlapping: false };
}

export function sphereCastObb(origin, direction, radius, maxDistance, obb) {
  const dir = normalize3(direction, { x: 0, y: 0, z: -1 });
  const rel = sub3(origin, obb.center);
  const localOrigin = { x: dot3(rel, obb.axes[0]), y: dot3(rel, obb.axes[1]), z: dot3(rel, obb.axes[2]) };
  const localDir = { x: dot3(dir, obb.axes[0]), y: dot3(dir, obb.axes[1]), z: dot3(dir, obb.axes[2]) };
  const localAabb = createAabbFromCenterHalfExtents({ x: 0, y: 0, z: 0 }, obb.halfExtents);
  const localHit = sphereCastAabb(localOrigin, localDir, radius, maxDistance, localAabb);
  if (!localHit) return null;

  const worldNormal = normalize3(
    add3(
      add3(scale3(obb.axes[0], localHit.normal.x), scale3(obb.axes[1], localHit.normal.y)),
      scale3(obb.axes[2], localHit.normal.z)
    )
  );
  const worldPoint = add3(
    obb.center,
    add3(
      add3(scale3(obb.axes[0], localHit.point.x), scale3(obb.axes[1], localHit.point.y)),
      scale3(obb.axes[2], localHit.point.z)
    )
  );
  return {
    hit: true,
    distance: localHit.distance,
    fraction: localHit.fraction,
    point: worldPoint,
    normal: worldNormal,
    startedOverlapping: localHit.startedOverlapping,
  };
}

export function sphereCastSphere(origin, direction, radius, maxDistance, targetSphere) {
  const dir = normalize3(direction, { x: 0, y: 0, z: -1 });
  const inflated = createSphereShape({ center: targetSphere.center, radius: targetSphere.radius + radius });
  const hit = intersectRaySphere({ type: SHAPE_TYPES.RAY, origin, direction: dir, maxDistance }, inflated);
  if (!hit) return null;
  const contactPt = add3(targetSphere.center, scale3(hit.normal, targetSphere.radius));
  return { hit: true, distance: hit.distance, fraction: hit.fraction, point: contactPt, normal: hit.normal, startedOverlapping: hit.distance === 0 };
}

export function sphereCastCapsule(origin, direction, radius, maxDistance, capsule) {
  const dir = normalize3(direction, { x: 0, y: 0, z: -1 });
  const inflated = createCapsuleShape({ start: capsule.start, end: capsule.end, radius: capsule.radius + radius });
  const hit = intersectRayCapsule({ type: SHAPE_TYPES.RAY, origin, direction: dir, maxDistance }, inflated);
  if (!hit) return null;
  const centerAtT = add3(origin, scale3(dir, hit.distance));
  const segPt = closestPointOnSegment(centerAtT, capsule.start, capsule.end);
  const contactPt = add3(segPt, scale3(hit.normal, capsule.radius));
  return { hit: true, distance: hit.distance, fraction: hit.fraction, point: contactPt, normal: hit.normal, startedOverlapping: hit.distance === 0 };
}

export function sphereCastShape(origin, direction, radius, maxDistance, shape) {
  if (shape.type === SHAPE_TYPES.AABB) return sphereCastAabb(origin, direction, radius, maxDistance, shape);
  if (shape.type === SHAPE_TYPES.OBB) return sphereCastObb(origin, direction, radius, maxDistance, shape);
  if (shape.type === SHAPE_TYPES.SPHERE) return sphereCastSphere(origin, direction, radius, maxDistance, shape);
  if (shape.type === SHAPE_TYPES.CAPSULE) return sphereCastCapsule(origin, direction, radius, maxDistance, shape);
  return null;
}
