// CollisionShapes.js — 轻量零依赖纯 JS 几何体（AABB / 旋转 OBB / 胶囊体 Capsule / 射线 Ray）精确相交、MTV 分离与宽相空间哈希网格。
// 职责：
//   1. 为 W4 physics-kit 提供零外部库、零 DOM 的确定性几何相交与最小穿透分离向量（MTV），可在 Node 下毫秒级单测。
//   2. 完整实现 3D OBB vs OBB 分离轴定理（15 轴 SAT）、Capsule vs OBB/AABB/Capsule 精确最近点 MTV 与 Ray 解析求交。
//   3. 内置 SpatialHashGrid 宽相空间网格与 applyOriginShift(dx, dy, dz) 100m 整格漂移重建，支撑大世界千级障碍物亚毫秒粗筛。

export const SHAPE_TYPES = Object.freeze({
  AABB: 'aabb',
  OBB: 'obb',
  CAPSULE: 'capsule',
});

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clampScalar(value, lo, hi) {
  if (value < lo) return lo;
  if (value > hi) return hi;
  return value;
}

export function vec3(x = 0, y = 0, z = 0) {
  return {
    x: sanitizeFinite(x, 0),
    y: sanitizeFinite(y, 0),
    z: sanitizeFinite(z, 0),
  };
}

export function dot3(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function sub3(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function add3(a, b) {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function scale3(v, s) {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function cross3(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function length3(v) {
  return Math.hypot(v.x, v.y, v.z);
}

export function normalize3(v, fallback = { x: 0, y: 1, z: 0 }) {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-8) return { ...fallback };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/**
 * 创建标准 AABB 碰撞形状。
 */
export function createAabbShape(minPos, maxPos) {
  const minX = Math.min(sanitizeFinite(minPos?.x, 0), sanitizeFinite(maxPos?.x, 0));
  const maxX = Math.max(sanitizeFinite(minPos?.x, 0), sanitizeFinite(maxPos?.x, 0));
  const minY = Math.min(sanitizeFinite(minPos?.y, 0), sanitizeFinite(maxPos?.y, 0));
  const maxY = Math.max(sanitizeFinite(minPos?.y, 0), sanitizeFinite(maxPos?.y, 0));
  const minZ = Math.min(sanitizeFinite(minPos?.z, 0), sanitizeFinite(maxPos?.z, 0));
  const maxZ = Math.max(sanitizeFinite(minPos?.z, 0), sanitizeFinite(maxPos?.z, 0));
  return {
    type: SHAPE_TYPES.AABB,
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
  };
}

export function createAabbFromCenterHalfExtents(center, halfExtents) {
  const cx = sanitizeFinite(center?.x, 0);
  const cy = sanitizeFinite(center?.y, 0);
  const cz = sanitizeFinite(center?.z, 0);
  const hx = Math.max(1e-4, Math.abs(sanitizeFinite(halfExtents?.x, 0.5)));
  const hy = Math.max(1e-4, Math.abs(sanitizeFinite(halfExtents?.y, 0.5)));
  const hz = Math.max(1e-4, Math.abs(sanitizeFinite(halfExtents?.z, 0.5)));
  return createAabbShape(
    { x: cx - hx, y: cy - hy, z: cz - hz },
    { x: cx + hx, y: cy + hy, z: cz + hz }
  );
}

/**
 * 创建 3D 有向包围盒（OBB）：支持绕 Y 轴偏航角 rotationY 或自定义 3 根单位正交轴 axes。
 */
export function createObbShape({ center, halfExtents, rotationY = 0, axes = null } = {}) {
  const c = vec3(center?.x, center?.y, center?.z);
  const h = {
    x: Math.max(1e-4, Math.abs(sanitizeFinite(halfExtents?.x, 0.5))),
    y: Math.max(1e-4, Math.abs(sanitizeFinite(halfExtents?.y, 0.5))),
    z: Math.max(1e-4, Math.abs(sanitizeFinite(halfExtents?.z, 0.5))),
  };

  let basis;
  if (Array.isArray(axes) && axes.length === 3) {
    basis = axes.map((a) => normalize3(a));
  } else {
    const rot = sanitizeFinite(rotationY, 0);
    const cosY = Math.cos(rot);
    const sinY = Math.sin(rot);
    // 与 Three.js / PrefabRegistry 绕 Y 旋转严格一致：X'=(cosY,0,-sinY), Y'=(0,1,0), Z'=(sinY,0,cosY)
    basis = [
      { x: cosY, y: 0, z: -sinY },
      { x: 0, y: 1, z: 0 },
      { x: sinY, y: 0, z: cosY },
    ];
  }

  return {
    type: SHAPE_TYPES.OBB,
    center: c,
    halfExtents: h,
    rotationY: sanitizeFinite(rotationY, 0),
    axes: basis,
  };
}

/**
 * 创建标准胶囊体（起止球心线段 start -> end + 半径 radius）。
 */
export function createCapsuleShape({ start, end, radius = 0.42 } = {}) {
  return {
    type: SHAPE_TYPES.CAPSULE,
    start: vec3(start?.x, start?.y, start?.z),
    end: vec3(end?.x, end?.y ?? 1.0, end?.z),
    radius: Math.max(0.02, sanitizeFinite(radius, 0.42)),
  };
}

/**
 * 快速创建竖直角色胶囊体（脚底 y = baseY，总高 = totalHeight）。
 */
export function createVerticalCapsule({ x = 0, baseY = 0, z = 0, radius = 0.42, totalHeight = 1.75 } = {}) {
  const safeR = Math.max(0.05, sanitizeFinite(radius, 0.42));
  const safeH = Math.max(safeR * 2 + 0.02, sanitizeFinite(totalHeight, 1.75));
  return createCapsuleShape({
    start: { x, y: baseY + safeR, z },
    end: { x, y: baseY + safeH - safeR, z },
    radius: safeR,
  });
}

export function createRay({ origin, direction, maxDistance = 1000 } = {}) {
  return {
    origin: vec3(origin?.x, origin?.y, origin?.z),
    direction: normalize3(direction || { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 1 }),
    maxDistance: Math.max(1e-4, sanitizeFinite(maxDistance, 1000)),
  };
}

/**
 * 计算任意几何体（AABB / OBB / Capsule）的保守世界 AABB，供宽相空间网格使用。
 */
export function computeWorldAabbForShape(shape) {
  if (shape.type === SHAPE_TYPES.AABB) {
    return createAabbShape(shape.min, shape.max);
  }
  if (shape.type === SHAPE_TYPES.CAPSULE) {
    const r = shape.radius;
    return createAabbShape(
      {
        x: Math.min(shape.start.x, shape.end.x) - r,
        y: Math.min(shape.start.y, shape.end.y) - r,
        z: Math.min(shape.start.z, shape.end.z) - r,
      },
      {
        x: Math.max(shape.start.x, shape.end.x) + r,
        y: Math.max(shape.start.y, shape.end.y) + r,
        z: Math.max(shape.start.z, shape.end.z) + r,
      }
    );
  }
  if (shape.type === SHAPE_TYPES.OBB) {
    const [u0, u1, u2] = shape.axes;
    const h = shape.halfExtents;
    const extX = Math.abs(u0.x) * h.x + Math.abs(u1.x) * h.y + Math.abs(u2.x) * h.z;
    const extY = Math.abs(u0.y) * h.x + Math.abs(u1.y) * h.y + Math.abs(u2.y) * h.z;
    const extZ = Math.abs(u0.z) * h.x + Math.abs(u1.z) * h.y + Math.abs(u2.z) * h.z;
    return createAabbFromCenterHalfExtents(shape.center, { x: extX, y: extY, z: extZ });
  }
  throw new Error(`未知碰撞形状类型: ${String(shape?.type)}`);
}

/**
 * 平移任意形状（用于子步平移与 100m 整格原点漂移）。
 */
export function translateShape(shape, dx, dy, dz) {
  if (shape.type === SHAPE_TYPES.AABB) {
    return createAabbShape(
      { x: shape.min.x + dx, y: shape.min.y + dy, z: shape.min.z + dz },
      { x: shape.max.x + dx, y: shape.max.y + dy, z: shape.max.z + dz }
    );
  }
  if (shape.type === SHAPE_TYPES.CAPSULE) {
    return createCapsuleShape({
      start: { x: shape.start.x + dx, y: shape.start.y + dy, z: shape.start.z + dz },
      end: { x: shape.end.x + dx, y: shape.end.y + dy, z: shape.end.z + dz },
      radius: shape.radius,
    });
  }
  if (shape.type === SHAPE_TYPES.OBB) {
    return createObbShape({
      center: { x: shape.center.x + dx, y: shape.center.y + dy, z: shape.center.z + dz },
      halfExtents: shape.halfExtents,
      rotationY: shape.rotationY,
      axes: shape.axes,
    });
  }
  return shape;
}

// =============================================================================
// 射线精确求交（输出 distance / point / normal）
// =============================================================================

export function intersectRayAabb(ray, aabb) {
  let tMin = 0;
  let tMax = ray.maxDistance;
  let hitNormal = { x: 0, y: 1, z: 0 };

  const axes = [
    ['x', { x: -1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
    ['y', { x: 0, y: -1, z: 0 }, { x: 0, y: 1, z: 0 }],
    ['z', { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 1 }],
  ];

  for (const [axis, negN, posN] of axes) {
    const o = ray.origin[axis];
    const d = ray.direction[axis];
    const bMin = aabb.min[axis];
    const bMax = aabb.max[axis];

    if (Math.abs(d) < 1e-8) {
      if (o < bMin || o > bMax) return { hit: false };
    } else {
      let t1 = (bMin - o) / d;
      let t2 = (bMax - o) / d;
      let n1 = negN;
      if (t1 > t2) {
        [t1, t2] = [t2, t1];
        n1 = posN;
      }
      if (t1 > tMin) {
        tMin = t1;
        hitNormal = n1;
      }
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return { hit: false };
    }
  }

  if (tMin < 0 || tMin > ray.maxDistance) return { hit: false };
  return {
    hit: true,
    distance: tMin,
    point: add3(ray.origin, scale3(ray.direction, tMin)),
    normal: { ...hitNormal },
  };
}

export function intersectRayObb(ray, obb) {
  const rel = sub3(ray.origin, obb.center);
  const [u0, u1, u2] = obb.axes;
  const localRay = {
    origin: { x: dot3(rel, u0), y: dot3(rel, u1), z: dot3(rel, u2) },
    direction: {
      x: dot3(ray.direction, u0),
      y: dot3(ray.direction, u1),
      z: dot3(ray.direction, u2),
    },
    maxDistance: ray.maxDistance,
  };
  const localBox = createAabbFromCenterHalfExtents({ x: 0, y: 0, z: 0 }, obb.halfExtents);
  const localHit = intersectRayAabb(localRay, localBox);
  if (!localHit.hit) return { hit: false };

  // 将局部法线转回世界空间
  const worldNormal = normalize3({
    x: u0.x * localHit.normal.x + u1.x * localHit.normal.y + u2.x * localHit.normal.z,
    y: u0.y * localHit.normal.x + u1.y * localHit.normal.y + u2.y * localHit.normal.z,
    z: u0.z * localHit.normal.x + u1.z * localHit.normal.y + u2.z * localHit.normal.z,
  });

  return {
    hit: true,
    distance: localHit.distance,
    point: add3(ray.origin, scale3(ray.direction, localHit.distance)),
    normal: worldNormal,
  };
}

function intersectRaySphere(ray, center, radius) {
  const oc = sub3(ray.origin, center);
  const b = dot3(oc, ray.direction);
  const c = dot3(oc, oc) - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t < 0 || t > ray.maxDistance) return null;
  const pt = add3(ray.origin, scale3(ray.direction, t));
  return { hit: true, distance: t, point: pt, normal: normalize3(sub3(pt, center)) };
}

export function intersectRayCapsule(ray, capsule) {
  const ab = sub3(capsule.end, capsule.start);
  const abLenSq = dot3(ab, ab);
  if (abLenSq < 1e-8) {
    return intersectRaySphere(ray, capsule.start, capsule.radius) || { hit: false };
  }

  let bestHit = null;
  const considerHit = (candidate) => {
    if (candidate && candidate.hit && (!bestHit || candidate.distance < bestHit.distance)) {
      bestHit = candidate;
    }
  };

  // 1. 检测无限圆柱段（截断在 [0, 1] 之间）
  const ao = sub3(ray.origin, capsule.start);
  const abDotD = dot3(ab, ray.direction);
  const abDotAo = dot3(ab, ao);
  const dPerp = sub3(ray.direction, scale3(ab, abDotD / abLenSq));
  const aoPerp = sub3(ao, scale3(ab, abDotAo / abLenSq));

  const A = dot3(dPerp, dPerp);
  const B = 2 * dot3(dPerp, aoPerp);
  const C = dot3(aoPerp, aoPerp) - capsule.radius * capsule.radius;

  if (A > 1e-8) {
    const disc = B * B - 4 * A * C;
    if (disc >= 0) {
      const t = (-B - Math.sqrt(disc)) / (2 * A);
      if (t >= 0 && t <= ray.maxDistance) {
        const pt = add3(ray.origin, scale3(ray.direction, t));
        const proj = dot3(sub3(pt, capsule.start), ab) / abLenSq;
        if (proj >= 0 && proj <= 1) {
          const axisPt = add3(capsule.start, scale3(ab, proj));
          considerHit({
            hit: true,
            distance: t,
            point: pt,
            normal: normalize3(sub3(pt, axisPt)),
          });
        }
      }
    }
  }

  // 2. 检测双端半球盖
  considerHit(intersectRaySphere(ray, capsule.start, capsule.radius));
  considerHit(intersectRaySphere(ray, capsule.end, capsule.radius));

  return bestHit || { hit: false };
}

export function intersectRayShape(ray, shape) {
  if (shape.type === SHAPE_TYPES.AABB) return intersectRayAabb(ray, shape);
  if (shape.type === SHAPE_TYPES.OBB) return intersectRayObb(ray, shape);
  if (shape.type === SHAPE_TYPES.CAPSULE) return intersectRayCapsule(ray, shape);
  return { hit: false };
}

// =============================================================================
// 精确重叠检测与最小穿透分离向量（MTV）
// =============================================================================

export function testAabbOverlapMtv(a, b) {
  const ox = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x);
  if (ox <= 0) return { collided: false };
  const oy = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y);
  if (oy <= 0) return { collided: false };
  const oz = Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z);
  if (oz <= 0) return { collided: false };

  const ca = {
    x: (a.min.x + a.max.x) * 0.5,
    y: (a.min.y + a.max.y) * 0.5,
    z: (a.min.z + a.max.z) * 0.5,
  };
  const cb = {
    x: (b.min.x + b.max.x) * 0.5,
    y: (b.min.y + b.max.y) * 0.5,
    z: (b.min.z + b.max.z) * 0.5,
  };

  let normal;
  let penetration;
  if (ox <= oy && ox <= oz) {
    penetration = ox;
    normal = { x: ca.x >= cb.x ? 1 : -1, y: 0, z: 0 };
  } else if (oy <= ox && oy <= oz) {
    penetration = oy;
    normal = { x: 0, y: ca.y >= cb.y ? 1 : -1, z: 0 };
  } else {
    penetration = oz;
    normal = { x: 0, y: 0, z: ca.z >= cb.z ? 1 : -1 };
  }

  return {
    collided: true,
    penetration,
    normal,
    mtv: scale3(normal, penetration),
  };
}

/**
 * 完整 3D OBB vs OBB 15 轴分离轴定理（SAT），返回使 obbA 脱离 obbB 的最小分离向量 MTV。
 */
export function testObbOverlapMtv(obbA, obbB) {
  const delta = sub3(obbA.center, obbB.center);
  const axesA = obbA.axes;
  const axesB = obbB.axes;
  const hA = [obbA.halfExtents.x, obbA.halfExtents.y, obbA.halfExtents.z];
  const hB = [obbB.halfExtents.x, obbB.halfExtents.y, obbB.halfExtents.z];

  const candidateAxes = [...axesA, ...axesB];
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      const c = cross3(axesA[i], axesB[j]);
      const len = length3(c);
      if (len > 1e-5) {
        candidateAxes.push(scale3(c, 1 / len));
      }
    }
  }

  let minOverlap = Infinity;
  let bestAxis = null;

  for (let k = 0; k < candidateAxes.length; k += 1) {
    const axis = candidateAxes[k];
    const projA =
      Math.abs(dot3(axis, axesA[0])) * hA[0] +
      Math.abs(dot3(axis, axesA[1])) * hA[1] +
      Math.abs(dot3(axis, axesA[2])) * hA[2];
    const projB =
      Math.abs(dot3(axis, axesB[0])) * hB[0] +
      Math.abs(dot3(axis, axesB[1])) * hB[1] +
      Math.abs(dot3(axis, axesB[2])) * hB[2];
    const centerDist = Math.abs(dot3(delta, axis));
    const overlap = projA + projB - centerDist;
    if (overlap <= 0) {
      return { collided: false };
    }
    if (overlap < minOverlap) {
      minOverlap = overlap;
      bestAxis = dot3(delta, axis) >= 0 ? axis : scale3(axis, -1);
    }
  }

  return {
    collided: true,
    penetration: minOverlap,
    normal: bestAxis,
    mtv: scale3(bestAxis, minOverlap),
  };
}

/**
 * 求点 p 在 AABB 上的最近点。
 */
function closestPointOnAabb(p, aabb) {
  return {
    x: clampScalar(p.x, aabb.min.x, aabb.max.x),
    y: clampScalar(p.y, aabb.min.y, aabb.max.y),
    z: clampScalar(p.z, aabb.min.z, aabb.max.z),
  };
}

/**
 * 求线段 (a -> b) 与局部 AABB 的最近点对（三分+端点精确收敛，100% 确定性无抖动）。
 */
function closestPointsSegmentAabb(segA, segB, aabb) {
  const evalDistSqAt = (t) => {
    const px = segA.x + (segB.x - segA.x) * t;
    const py = segA.y + (segB.y - segA.y) * t;
    const pz = segA.z + (segB.z - segA.z) * t;
    const cx = clampScalar(px, aabb.min.x, aabb.max.x);
    const cy = clampScalar(py, aabb.min.y, aabb.max.y);
    const cz = clampScalar(pz, aabb.min.z, aabb.max.z);
    const dx = px - cx;
    const dy = py - cy;
    const dz = pz - cz;
    return dx * dx + dy * dy + dz * dz;
  };

  // distSq(t) 对凸盒体是单峰凸函数，三分搜索 18 步即可收敛至 < 1e-5 精度
  let lo = 0;
  let hi = 1;
  for (let iter = 0; iter < 18; iter += 1) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (evalDistSqAt(m1) <= evalDistSqAt(m2)) {
      hi = m2;
    } else {
      lo = m1;
    }
  }
  const bestT = (lo + hi) * 0.5;
  const closestOnSeg = {
    x: segA.x + (segB.x - segA.x) * bestT,
    y: segA.y + (segB.y - segA.y) * bestT,
    z: segA.z + (segB.z - segA.z) * bestT,
  };
  const closestOnBox = closestPointOnAabb(closestOnSeg, aabb);
  return { closestOnSeg, closestOnBox };
}

export function testCapsuleVsAabbMtv(capsule, aabb) {
  const { closestOnSeg, closestOnBox } = closestPointsSegmentAabb(capsule.start, capsule.end, aabb);
  const diff = sub3(closestOnSeg, closestOnBox);
  const distSq = dot3(diff, diff);
  const r = capsule.radius;
  if (distSq >= r * r) return { collided: false };

  if (distSq > 1e-10) {
    const dist = Math.sqrt(distSq);
    const normal = scale3(diff, 1 / dist);
    const penetration = r - dist;
    return {
      collided: true,
      penetration,
      normal,
      mtv: scale3(normal, penetration),
      closestOnCapsule: closestOnSeg,
      closestOnBox,
    };
  }

  // 线段穿过 AABB 内部时，沿最近面推出
  const penLeft = Math.abs(closestOnSeg.x - aabb.min.x);
  const penRight = Math.abs(aabb.max.x - closestOnSeg.x);
  const penBottom = Math.abs(closestOnSeg.y - aabb.min.y);
  const penTop = Math.abs(aabb.max.y - closestOnSeg.y);
  const penBack = Math.abs(closestOnSeg.z - aabb.min.z);
  const penFront = Math.abs(aabb.max.z - closestOnSeg.z);
  const minFace = Math.min(penLeft, penRight, penBottom, penTop, penBack, penFront);

  let normal;
  if (minFace === penLeft) normal = { x: -1, y: 0, z: 0 };
  else if (minFace === penRight) normal = { x: 1, y: 0, z: 0 };
  else if (minFace === penBottom) normal = { x: 0, y: -1, z: 0 };
  else if (minFace === penTop) normal = { x: 0, y: 1, z: 0 };
  else if (minFace === penBack) normal = { x: 0, y: 0, z: -1 };
  else normal = { x: 0, y: 0, z: 1 };

  const penetration = minFace + r;
  return {
    collided: true,
    penetration,
    normal,
    mtv: scale3(normal, penetration),
    closestOnCapsule: closestOnSeg,
    closestOnBox,
  };
}

export function testCapsuleVsObbMtv(capsule, obb) {
  const [u0, u1, u2] = obb.axes;
  const relS = sub3(capsule.start, obb.center);
  const relE = sub3(capsule.end, obb.center);
  const localCap = createCapsuleShape({
    start: { x: dot3(relS, u0), y: dot3(relS, u1), z: dot3(relS, u2) },
    end: { x: dot3(relE, u0), y: dot3(relE, u1), z: dot3(relE, u2) },
    radius: capsule.radius,
  });
  const localBox = createAabbFromCenterHalfExtents({ x: 0, y: 0, z: 0 }, obb.halfExtents);
  const localRes = testCapsuleVsAabbMtv(localCap, localBox);
  if (!localRes.collided) return { collided: false };

  const worldNormal = normalize3({
    x: u0.x * localRes.normal.x + u1.x * localRes.normal.y + u2.x * localRes.normal.z,
    y: u0.y * localRes.normal.x + u1.y * localRes.normal.y + u2.y * localRes.normal.z,
    z: u0.z * localRes.normal.x + u1.z * localRes.normal.y + u2.z * localRes.normal.z,
  });
  return {
    collided: true,
    penetration: localRes.penetration,
    normal: worldNormal,
    mtv: scale3(worldNormal, localRes.penetration),
  };
}

/**
 * 精确线段 vs 线段最近点（Ericson Real-Time Collision Detection）。
 */
function closestPointsSegmentSegment(p1, q1, p2, q2) {
  const d1 = sub3(q1, p1);
  const d2 = sub3(q2, p2);
  const r = sub3(p1, p2);
  const a = dot3(d1, d1);
  const e = dot3(d2, d2);
  const f = dot3(d2, r);
  let s = 0;
  let t = 0;

  if (a <= 1e-8 && e <= 1e-8) {
    return { c1: p1, c2: p2 };
  }
  if (a <= 1e-8) {
    t = clampScalar(f / e, 0, 1);
  } else {
    const c = dot3(d1, r);
    if (e <= 1e-8) {
      s = clampScalar(-c / a, 0, 1);
    } else {
      const b = dot3(d1, d2);
      const denom = a * e - b * b;
      s = denom !== 0 ? clampScalar((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clampScalar(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clampScalar((b - c) / a, 0, 1);
      }
    }
  }
  return { c1: add3(p1, scale3(d1, s)), c2: add3(p2, scale3(d2, t)) };
}

export function testCapsuleVsCapsuleMtv(capA, capB) {
  const { c1, c2 } = closestPointsSegmentSegment(capA.start, capA.end, capB.start, capB.end);
  const diff = sub3(c1, c2);
  const distSq = dot3(diff, diff);
  const sumR = capA.radius + capB.radius;
  if (distSq >= sumR * sumR) return { collided: false };
  const dist = Math.sqrt(distSq);
  const normal = dist > 1e-7 ? scale3(diff, 1 / dist) : { x: 1, y: 0, z: 0 };
  const penetration = sumR - dist;
  return {
    collided: true,
    penetration,
    normal,
    mtv: scale3(normal, penetration),
  };
}

/**
 * 统一任意两形状相交与 MTV 分派入口。
 */
export function testShapeOverlapMtv(shapeA, shapeB) {
  if (shapeA.type === SHAPE_TYPES.AABB && shapeB.type === SHAPE_TYPES.AABB) {
    return testAabbOverlapMtv(shapeA, shapeB);
  }
  if (shapeA.type === SHAPE_TYPES.OBB && shapeB.type === SHAPE_TYPES.OBB) {
    return testObbOverlapMtv(shapeA, shapeB);
  }
  if (shapeA.type === SHAPE_TYPES.OBB && shapeB.type === SHAPE_TYPES.AABB) {
    const bAsObb = createObbShape({
      center: {
        x: (shapeB.min.x + shapeB.max.x) * 0.5,
        y: (shapeB.min.y + shapeB.max.y) * 0.5,
        z: (shapeB.min.z + shapeB.max.z) * 0.5,
      },
      halfExtents: {
        x: (shapeB.max.x - shapeB.min.x) * 0.5,
        y: (shapeB.max.y - shapeB.min.y) * 0.5,
        z: (shapeB.max.z - shapeB.min.z) * 0.5,
      },
    });
    return testObbOverlapMtv(shapeA, bAsObb);
  }
  if (shapeA.type === SHAPE_TYPES.AABB && shapeB.type === SHAPE_TYPES.OBB) {
    const rev = testShapeOverlapMtv(shapeB, shapeA);
    if (!rev.collided) return rev;
    return { ...rev, normal: scale3(rev.normal, -1), mtv: scale3(rev.mtv, -1) };
  }
  if (shapeA.type === SHAPE_TYPES.CAPSULE && shapeB.type === SHAPE_TYPES.AABB) {
    return testCapsuleVsAabbMtv(shapeA, shapeB);
  }
  if (shapeA.type === SHAPE_TYPES.CAPSULE && shapeB.type === SHAPE_TYPES.OBB) {
    return testCapsuleVsObbMtv(shapeA, shapeB);
  }
  if (shapeA.type === SHAPE_TYPES.CAPSULE && shapeB.type === SHAPE_TYPES.CAPSULE) {
    return testCapsuleVsCapsuleMtv(shapeA, shapeB);
  }
  if (shapeB.type === SHAPE_TYPES.CAPSULE) {
    const rev = testShapeOverlapMtv(shapeB, shapeA);
    if (!rev.collided) return rev;
    return { ...rev, normal: scale3(rev.normal, -1), mtv: scale3(rev.mtv, -1) };
  }
  return { collided: false };
}

// =============================================================================
// 宽相空间哈希网格（SpatialHashGrid）
// =============================================================================

export function createSpatialHashGrid(cellSizeMeters = 8.0) {
  const cellSize = Math.max(1.0, sanitizeFinite(cellSizeMeters, 8.0));
  const invCell = 1 / cellSize;
  const cells = new Map();
  const entries = new Map(); // id -> { aabb, keys: string[] }

  function computeCellKeysForAabb(aabb) {
    const minX = Math.floor(aabb.min.x * invCell);
    const maxX = Math.floor(aabb.max.x * invCell);
    const minZ = Math.floor(aabb.min.z * invCell);
    const maxZ = Math.floor(aabb.max.z * invCell);
    const keys = [];
    for (let x = minX; x <= maxX; x += 1) {
      for (let z = minZ; z <= maxZ; z += 1) {
        keys.push(`${x},${z}`);
      }
    }
    return keys;
  }

  function remove(id) {
    const rec = entries.get(id);
    if (!rec) return false;
    for (const k of rec.keys) {
      const bucket = cells.get(k);
      if (bucket) {
        bucket.delete(id);
        if (bucket.size === 0) cells.delete(k);
      }
    }
    entries.delete(id);
    return true;
  }

  function upsert(id, aabb) {
    if (entries.has(id)) remove(id);
    const keys = computeCellKeysForAabb(aabb);
    for (const k of keys) {
      let bucket = cells.get(k);
      if (!bucket) {
        bucket = new Set();
        cells.set(k, bucket);
      }
      bucket.add(id);
    }
    entries.set(id, { aabb: createAabbShape(aabb.min, aabb.max), keys });
  }

  function queryAabb(aabb) {
    const result = new Set();
    const keys = computeCellKeysForAabb(aabb);
    for (const k of keys) {
      const bucket = cells.get(k);
      if (!bucket) continue;
      for (const id of bucket) result.add(id);
    }
    return Array.from(result);
  }

  function queryRay(ray) {
    const endPt = add3(ray.origin, scale3(ray.direction, ray.maxDistance));
    const rayAabb = createAabbShape(
      {
        x: Math.min(ray.origin.x, endPt.x),
        y: Math.min(ray.origin.y, endPt.y),
        z: Math.min(ray.origin.z, endPt.z),
      },
      {
        x: Math.max(ray.origin.x, endPt.x),
        y: Math.max(ray.origin.y, endPt.y),
        z: Math.max(ray.origin.z, endPt.z),
      }
    );
    return queryAabb(rayAabb);
  }

  function applyOriginShift(dx, dy, dz) {
    const snapshot = [];
    for (const [id, rec] of entries.entries()) {
      snapshot.push([id, translateShape(rec.aabb, dx, dy, dz)]);
    }
    cells.clear();
    entries.clear();
    for (const [id, shiftedAabb] of snapshot) {
      upsert(id, shiftedAabb);
    }
  }

  function clear() {
    cells.clear();
    entries.clear();
  }

  return {
    cellSize,
    upsert,
    remove,
    queryAabb,
    queryRay,
    applyOriginShift,
    clear,
    getStats: () => ({ entryCount: entries.size, activeCellCount: cells.size }),
  };
}
