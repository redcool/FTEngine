// CollisionShapesClosestAndRay.js — L0 精确最近点查询（线段/AABB/OBB/三角形/组合形体）与射线解析求交（零 DOM/零框架/零跨模块导入 · <=280L）。
// 单一职责：承接 Ericson 最近点算法与 AABB/OBB/Sphere/Capsule 精确射线求交，供窄相重叠、连续扫掠与 BVH 共用。

import {
  COLLISION_EPSILON,
  SHAPE_TYPES,
  add3,
  clampCollisionScalar,
  createAabbFromCenterHalfExtents,
  dot3,
  length3,
  normalize3,
  scale3,
  sub3,
} from './CollisionShapesPrimitives.js';

export function closestPointOnSegment(point, a, b) {
  const ab = sub3(b, a);
  const abLenSq = dot3(ab, ab);
  if (abLenSq <= 1e-12) return { x: a.x, y: a.y, z: a.z, t: 0 };
  const t = clampCollisionScalar(dot3(sub3(point, a), ab) / abLenSq, 0, 1);
  return { x: a.x + ab.x * t, y: a.y + ab.y * t, z: a.z + ab.z * t, t };
}

export function closestPointOnAabb(point, aabb) {
  return {
    x: clampCollisionScalar(point.x, aabb.min.x, aabb.max.x),
    y: clampCollisionScalar(point.y, aabb.min.y, aabb.max.y),
    z: clampCollisionScalar(point.z, aabb.min.z, aabb.max.z),
  };
}

export function closestPointOnObb(point, obb) {
  const d = sub3(point, obb.center);
  const qx = clampCollisionScalar(dot3(d, obb.axes[0]), -obb.halfExtents.x, obb.halfExtents.x);
  const qy = clampCollisionScalar(dot3(d, obb.axes[1]), -obb.halfExtents.y, obb.halfExtents.y);
  const qz = clampCollisionScalar(dot3(d, obb.axes[2]), -obb.halfExtents.z, obb.halfExtents.z);
  return {
    x: obb.center.x + obb.axes[0].x * qx + obb.axes[1].x * qy + obb.axes[2].x * qz,
    y: obb.center.y + obb.axes[0].y * qx + obb.axes[1].y * qy + obb.axes[2].y * qz,
    z: obb.center.z + obb.axes[0].z * qx + obb.axes[1].z * qy + obb.axes[2].z * qz,
  };
}

/**
 * Ericson Real-Time Collision Detection 标准点到三角形精确最近点算法（无额外堆容器，分支清晰）。
 */
export function closestPointOnTriangle(p, a, b, c) {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const acx = c.x - a.x, acy = c.y - a.y, acz = c.z - a.z;
  const apx = p.x - a.x, apy = p.y - a.y, apz = p.z - a.z;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return { x: a.x, y: a.y, z: a.z };

  const bpx = p.x - b.x, bpy = p.y - b.y, bpz = p.z - b.z;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return { x: b.x, y: b.y, z: b.z };

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return { x: a.x + v * abx, y: a.y + v * aby, z: a.z + v * abz };
  }

  const cpx = p.x - c.x, cpy = p.y - c.y, cpz = p.z - c.z;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return { x: c.x, y: c.y, z: c.z };

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return { x: a.x + w * acx, y: a.y + w * acy, z: a.z + w * acz };
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return { x: b.x + w * (c.x - b.x), y: b.y + w * (c.y - b.y), z: b.z + w * (c.z - b.z) };
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return { x: a.x + abx * v + acx * w, y: a.y + aby * v + acy * w, z: a.z + abz * v + acz * w };
}

export function closestPointOnShape(point, shape) {
  if (shape.type === SHAPE_TYPES.AABB) return closestPointOnAabb(point, shape);
  if (shape.type === SHAPE_TYPES.OBB) return closestPointOnObb(point, shape);
  if (shape.type === SHAPE_TYPES.SPHERE) {
    const d = sub3(point, shape.center);
    const len = length3(d);
    if (len <= shape.radius) return { x: point.x, y: point.y, z: point.z };
    const s = shape.radius / len;
    return { x: shape.center.x + d.x * s, y: shape.center.y + d.y * s, z: shape.center.z + d.z * s };
  }
  if (shape.type === SHAPE_TYPES.CAPSULE) {
    const segPt = closestPointOnSegment(point, shape.start, shape.end);
    const d = sub3(point, segPt);
    const len = length3(d);
    if (len <= shape.radius) return { x: point.x, y: point.y, z: point.z };
    const s = shape.radius / len;
    return { x: segPt.x + d.x * s, y: segPt.y + d.y * s, z: segPt.z + d.z * s };
  }
  throw new Error(`closestPointOnShape 不支持的形体: ${String(shape?.type)}`);
}

const RAY_AXES = Object.freeze(['x', 'y', 'z']);

export function intersectRayAabb(ray, aabb) {
  let tMin = 0;
  let tMax = ray.maxDistance;
  let hitNx = 0;
  let hitNy = 1;
  let hitNz = 0;

  for (let i = 0; i < 3; i += 1) {
    const axis = RAY_AXES[i];
    const originVal = ray.origin[axis];
    const dirVal = ray.direction[axis];
    const minVal = aabb.min[axis];
    const maxVal = aabb.max[axis];

    if (Math.abs(dirVal) < 1e-8) {
      if (originVal < minVal || originVal > maxVal) return null;
      continue;
    }

    const invD = 1 / dirVal;
    let t1 = (minVal - originVal) * invD;
    let t2 = (maxVal - originVal) * invD;
    let normalSign = -1;
    if (t1 > t2) {
      const swap = t1;
      t1 = t2;
      t2 = swap;
      normalSign = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitNx = i === 0 ? normalSign : 0;
      hitNy = i === 1 ? normalSign : 0;
      hitNz = i === 2 ? normalSign : 0;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  if (tMin < 0 || tMin > ray.maxDistance) return null;
  return {
    hit: true,
    distance: tMin,
    fraction: tMin / ray.maxDistance,
    point: add3(ray.origin, scale3(ray.direction, tMin)),
    normal: { x: hitNx, y: hitNy, z: hitNz },
  };
}

export function intersectRayObb(ray, obb) {
  const relOrigin = sub3(ray.origin, obb.center);
  const localRay = {
    type: SHAPE_TYPES.RAY,
    origin: { x: dot3(relOrigin, obb.axes[0]), y: dot3(relOrigin, obb.axes[1]), z: dot3(relOrigin, obb.axes[2]) },
    direction: { x: dot3(ray.direction, obb.axes[0]), y: dot3(ray.direction, obb.axes[1]), z: dot3(ray.direction, obb.axes[2]) },
    maxDistance: ray.maxDistance,
  };
  const localAabb = createAabbFromCenterHalfExtents({ x: 0, y: 0, z: 0 }, obb.halfExtents);
  const localHit = intersectRayAabb(localRay, localAabb);
  if (!localHit) return null;

  const worldNormal = normalize3(
    add3(
      add3(scale3(obb.axes[0], localHit.normal.x), scale3(obb.axes[1], localHit.normal.y)),
      scale3(obb.axes[2], localHit.normal.z)
    )
  );
  return {
    hit: true,
    distance: localHit.distance,
    fraction: localHit.fraction,
    point: add3(ray.origin, scale3(ray.direction, localHit.distance)),
    normal: worldNormal,
  };
}

export function intersectRaySphere(ray, sphere) {
  const offset = sub3(ray.origin, sphere.center);
  const proj = dot3(offset, ray.direction);
  const distSqMinusR = dot3(offset, offset) - sphere.radius * sphere.radius;
  if (distSqMinusR > 0 && proj > 0) return null;
  const discr = proj * proj - distSqMinusR;
  if (discr < 0) return null;
  let t = -proj - Math.sqrt(discr);
  if (t < 0) t = 0;
  if (t > ray.maxDistance) return null;
  const point = add3(ray.origin, scale3(ray.direction, t));
  const normal = normalize3(sub3(point, sphere.center), scale3(ray.direction, -1));
  return { hit: true, distance: t, fraction: t / ray.maxDistance, point, normal };
}

export function intersectRayCapsule(ray, capsule) {
  const ba = sub3(capsule.end, capsule.start);
  const oa = sub3(ray.origin, capsule.start);
  const baba = dot3(ba, ba);
  const bard = dot3(ba, ray.direction);
  const baoa = dot3(ba, oa);
  const rdoa = dot3(ray.direction, oa);
  const oaoa = dot3(oa, oa);
  const radius = capsule.radius;

  let bestT = Infinity;
  let bestAxisPoint = null;

  if (baba > COLLISION_EPSILON) {
    const a = baba - bard * bard;
    const b = baba * rdoa - baoa * bard;
    const c = baba * oaoa - baoa * baoa - radius * radius * baba;
    const disc = b * b - a * c;
    if (disc >= 0 && Math.abs(a) > 1e-10) {
      const t = (-b - Math.sqrt(disc)) / a;
      if (t >= 0 && t <= ray.maxDistance) {
        const y = baoa + t * bard;
        if (y >= 0 && y <= baba) {
          bestT = t;
          bestAxisPoint = add3(capsule.start, scale3(ba, y / baba));
        }
      }
    }
  }

  for (let capIndex = 0; capIndex < 2; capIndex += 1) {
    const capCenter = capIndex === 0 ? capsule.start : capsule.end;
    const oc = sub3(ray.origin, capCenter);
    const b = dot3(oc, ray.direction);
    const c = dot3(oc, oc) - radius * radius;
    const disc = b * b - c;
    if (disc >= 0) {
      const t = -b - Math.sqrt(disc);
      if (t >= 0 && t <= ray.maxDistance && t < bestT) {
        bestT = t;
        bestAxisPoint = capCenter;
      }
    }
  }

  if (!Number.isFinite(bestT)) return null;
  const hitPoint = add3(ray.origin, scale3(ray.direction, bestT));
  const normal = normalize3(sub3(hitPoint, bestAxisPoint), { x: 0, y: 1, z: 0 });
  return { hit: true, distance: bestT, fraction: bestT / ray.maxDistance, point: hitPoint, normal };
}

export function intersectRayShape(ray, shape) {
  if (shape.type === SHAPE_TYPES.AABB) return intersectRayAabb(ray, shape);
  if (shape.type === SHAPE_TYPES.OBB) return intersectRayObb(ray, shape);
  if (shape.type === SHAPE_TYPES.CAPSULE) return intersectRayCapsule(ray, shape);
  if (shape.type === SHAPE_TYPES.SPHERE) return intersectRaySphere(ray, shape);
  return null;
}
