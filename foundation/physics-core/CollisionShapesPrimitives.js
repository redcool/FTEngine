// CollisionShapesPrimitives.js — L0 纯数学碰撞原语、向量算子、形体构造器与世界包围盒变换（零 DOM/零框架/零跨模块导入 · <=260L）。
// 单一职责：提供 SHAPE_TYPES、基础 3D 向量运算、AABB/OBB/Capsule/Sphere/Ray 构造、世界 AABB 与平移变换。

export const SHAPE_TYPES = Object.freeze({
  AABB: 'aabb',
  OBB: 'obb',
  CAPSULE: 'capsule',
  SPHERE: 'sphere',
  RAY: 'ray',
});

export const COLLISION_EPSILON = 1e-6;

export function sanitizeCollisionFinite(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

export function clampCollisionScalar(value, minValue, maxValue) {
  return value < minValue ? minValue : value > maxValue ? maxValue : value;
}

export function vec3(x = 0, y = 0, z = 0) {
  return {
    x: sanitizeCollisionFinite(x, 0),
    y: sanitizeCollisionFinite(y, 0),
    z: sanitizeCollisionFinite(z, 0),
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
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

export function length3(v) {
  return Math.hypot(v.x, v.y, v.z);
}

export function normalize3(v, fallback = { x: 0, y: 1, z: 0 }) {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len <= COLLISION_EPSILON) return { x: fallback.x, y: fallback.y, z: fallback.z };
  const inv = 1 / len;
  return { x: v.x * inv, y: v.y * inv, z: v.z * inv };
}

function readStrictVec3(point, label) {
  const isArr = Array.isArray(point) || (ArrayBuffer.isView(point) && !(point instanceof DataView));
  if (!point || typeof point !== 'object' || (isArr && point.length < 3)) {
    throw new TypeError(`createAabbShape: ${label} must be {x,y,z} or [x,y,z]`);
  }
  const x = isArr ? point[0] : point.x;
  const y = isArr ? point[1] : point.y;
  const z = isArr ? point[2] : point.z;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') {
    throw new TypeError(`createAabbShape: ${label} coordinates must be numbers`);
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new RangeError(`createAabbShape: ${label} coordinates must be finite`);
  }
  return { x, y, z };
}

export function createAabbShape(minPos, maxPos) {
  const a = readStrictVec3(minPos, 'minPos');
  const b = readStrictVec3(maxPos, 'maxPos');
  return {
    type: SHAPE_TYPES.AABB,
    min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: Math.min(a.z, b.z) },
    max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: Math.max(a.z, b.z) },
  };
}

export function createAabbFromCenterHalfExtents(center, halfExtents) {
  const cx = sanitizeCollisionFinite(center?.x, 0);
  const cy = sanitizeCollisionFinite(center?.y, 0);
  const cz = sanitizeCollisionFinite(center?.z, 0);
  const hx = Math.max(COLLISION_EPSILON, Math.abs(sanitizeCollisionFinite(halfExtents?.x, 0.5)));
  const hy = Math.max(COLLISION_EPSILON, Math.abs(sanitizeCollisionFinite(halfExtents?.y, 0.5)));
  const hz = Math.max(COLLISION_EPSILON, Math.abs(sanitizeCollisionFinite(halfExtents?.z, 0.5)));
  return {
    type: SHAPE_TYPES.AABB,
    min: { x: cx - hx, y: cy - hy, z: cz - hz },
    max: { x: cx + hx, y: cy + hy, z: cz + hz },
  };
}

export function createObbShape({ center, halfExtents, rotationY = 0, axes = null } = {}) {
  const c = vec3(center?.x, center?.y, center?.z);
  const he = {
    x: Math.max(COLLISION_EPSILON, Math.abs(sanitizeCollisionFinite(halfExtents?.x, 0.5))),
    y: Math.max(COLLISION_EPSILON, Math.abs(sanitizeCollisionFinite(halfExtents?.y, 0.5))),
    z: Math.max(COLLISION_EPSILON, Math.abs(sanitizeCollisionFinite(halfExtents?.z, 0.5))),
  };
  let obbAxes;
  if (Array.isArray(axes) && axes.length === 3) {
    const ax0 = normalize3(axes[0], { x: 1, y: 0, z: 0 });
    const raw1 = sub3(axes[1], scale3(ax0, dot3(axes[1], ax0)));
    const ax1 = normalize3(raw1, { x: 0, y: 1, z: 0 });
    const ax2 = normalize3(cross3(ax0, ax1), { x: 0, y: 0, z: 1 });
    obbAxes = [ax0, ax1, ax2];
  } else {
    const yaw = sanitizeCollisionFinite(rotationY, 0);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    obbAxes = [
      { x: cosY, y: 0, z: -sinY },
      { x: 0, y: 1, z: 0 },
      { x: sinY, y: 0, z: cosY },
    ];
  }
  return { type: SHAPE_TYPES.OBB, center: c, halfExtents: he, axes: obbAxes };
}

export function createCapsuleShape({ start, end, radius = 0.42 } = {}) {
  return {
    type: SHAPE_TYPES.CAPSULE,
    start: vec3(start?.x, start?.y, start?.z),
    end: vec3(end?.x, end?.y, end?.z),
    radius: Math.max(COLLISION_EPSILON, Math.abs(sanitizeCollisionFinite(radius, 0.42))),
  };
}

export function createVerticalCapsule({ x = 0, baseY = 0, z = 0, radius = 0.42, totalHeight = 1.75 } = {}) {
  const safeRadius = Math.max(COLLISION_EPSILON, Math.abs(sanitizeCollisionFinite(radius, 0.42)));
  const safeHeight = Math.max(safeRadius * 2 + COLLISION_EPSILON, Math.abs(sanitizeCollisionFinite(totalHeight, 1.75)));
  return createCapsuleShape({
    start: { x, y: baseY + safeRadius, z },
    end: { x, y: baseY + safeHeight - safeRadius, z },
    radius: safeRadius,
  });
}

export function createSphereShape({ center, radius = 0.3 } = {}) {
  return {
    type: SHAPE_TYPES.SPHERE,
    center: vec3(center?.x, center?.y, center?.z),
    radius: Math.max(COLLISION_EPSILON, Math.abs(sanitizeCollisionFinite(radius, 0.3))),
  };
}

export function createRay({ origin, direction, maxDistance = 1000 } = {}) {
  return {
    type: SHAPE_TYPES.RAY,
    origin: vec3(origin?.x, origin?.y, origin?.z),
    direction: normalize3(vec3(direction?.x, direction?.y, direction?.z), { x: 0, y: 0, z: -1 }),
    maxDistance: Math.max(COLLISION_EPSILON, sanitizeCollisionFinite(maxDistance, 1000)),
  };
}

export function computeWorldAabbForShape(shape) {
  if (!shape) throw new Error('computeWorldAabbForShape 收到空形体');
  if (shape.type === SHAPE_TYPES.AABB) return createAabbShape(shape.min, shape.max);
  if (shape.type === SHAPE_TYPES.SPHERE) {
    const r = shape.radius;
    const c = shape.center;
    return createAabbShape({ x: c.x - r, y: c.y - r, z: c.z - r }, { x: c.x + r, y: c.y + r, z: c.z + r });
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
    const [ax, ay, az] = shape.axes;
    const he = shape.halfExtents;
    const ex = Math.abs(ax.x) * he.x + Math.abs(ay.x) * he.y + Math.abs(az.x) * he.z;
    const ey = Math.abs(ax.y) * he.x + Math.abs(ay.y) * he.y + Math.abs(az.y) * he.z;
    const ez = Math.abs(ax.z) * he.x + Math.abs(ay.z) * he.y + Math.abs(az.z) * he.z;
    return createAabbFromCenterHalfExtents(shape.center, { x: ex, y: ey, z: ez });
  }
  throw new Error(`不支持的碰撞形体类型: ${String(shape.type)}`);
}

export function translateShape(shape, dx, dy, dz) {
  const ox = sanitizeCollisionFinite(dx, 0);
  const oy = sanitizeCollisionFinite(dy, 0);
  const oz = sanitizeCollisionFinite(dz, 0);
  if (shape.type === SHAPE_TYPES.AABB) {
    return createAabbShape(
      { x: shape.min.x + ox, y: shape.min.y + oy, z: shape.min.z + oz },
      { x: shape.max.x + ox, y: shape.max.y + oy, z: shape.max.z + oz }
    );
  }
  if (shape.type === SHAPE_TYPES.SPHERE) {
    return createSphereShape({
      center: { x: shape.center.x + ox, y: shape.center.y + oy, z: shape.center.z + oz },
      radius: shape.radius,
    });
  }
  if (shape.type === SHAPE_TYPES.CAPSULE) {
    return createCapsuleShape({
      start: { x: shape.start.x + ox, y: shape.start.y + oy, z: shape.start.z + oz },
      end: { x: shape.end.x + ox, y: shape.end.y + oy, z: shape.end.z + oz },
      radius: shape.radius,
    });
  }
  if (shape.type === SHAPE_TYPES.OBB) {
    return createObbShape({
      center: { x: shape.center.x + ox, y: shape.center.y + oy, z: shape.center.z + oz },
      halfExtents: shape.halfExtents,
      axes: shape.axes,
    });
  }
  throw new Error(`translateShape 不支持的形体类型: ${String(shape?.type)}`);
}
