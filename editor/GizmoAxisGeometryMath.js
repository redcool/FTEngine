// GizmoAxisGeometryMath.js — 3D Gizmo 纯几何与射线投影数学核（零 DOM / 零 Three.js，<=250L）。
// 供 GizmoAxisPicker.js 复用并 100% 向后兼容重导出，彻底保持每模块高内聚 <=450L。

import { GIZMO_SPACES } from './EditorCameraMath.js';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EPSILON = 1e-6;

export function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function toVec3(v) {
  if (Array.isArray(v)) {
    return { x: sanitizeFinite(v[0], 0), y: sanitizeFinite(v[1], 0), z: sanitizeFinite(v[2], 0) };
  }
  return { x: sanitizeFinite(v?.x, 0), y: sanitizeFinite(v?.y, 0), z: sanitizeFinite(v?.z, 0) };
}

export function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function add(a, b) {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale(a, s) {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

export function cross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function normalize(a, fallback = { x: 1, y: 0, z: 0 }) {
  const len = Math.hypot(a.x, a.y, a.z);
  if (len <= EPSILON) return { ...fallback };
  return { x: a.x / len, y: a.y / len, z: a.z / len };
}

/** 屏幕恒定像素缩放公式：保证任意远近视角下 3D Gizmo 在屏幕上尺寸始终舒适可点。 */
export function computeGizmoScreenScale(cameraPos, gizmoCenter) {
  const c = toVec3(cameraPos);
  const g = toVec3(gizmoCenter);
  const dist = Math.hypot(c.x - g.x, c.y - g.y, c.z - g.z);
  return clamp(dist * 0.14, 0.35, 25.0);
}

/** 计算 Gizmo 在世界空间中的正交三轴方向（支持 World / Local 坐标系）。 */
export function computeGizmoAxesWorld(rotationDeg = [0, 0, 0], space = GIZMO_SPACES.WORLD) {
  if (space !== GIZMO_SPACES.LOCAL) {
    return {
      x: { x: 1, y: 0, z: 0 },
      y: { x: 0, y: 1, z: 0 },
      z: { x: 0, y: 0, z: 1 },
    };
  }
  const rx = sanitizeFinite(rotationDeg?.[0], 0) * DEG_TO_RAD;
  const ry = sanitizeFinite(rotationDeg?.[1], 0) * DEG_TO_RAD;
  const rz = sanitizeFinite(rotationDeg?.[2], 0) * DEG_TO_RAD;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);

  const r00 = cy * cz;
  const r01 = -cy * sz;
  const r02 = sy;
  const r10 = cx * sz + sx * sy * cz;
  const r11 = cx * cz - sx * sy * sz;
  const r12 = -sx * cy;
  const r20 = sx * sz - cx * sy * cz;
  const r21 = sx * cz + cx * sy * sz;
  const r22 = cx * cy;

  return {
    x: normalize({ x: r00, y: r10, z: r20 }, { x: 1, y: 0, z: 0 }),
    y: normalize({ x: r01, y: r11, z: r21 }, { x: 0, y: 1, z: 0 }),
    z: normalize({ x: r02, y: r12, z: r22 }, { x: 0, y: 0, z: 1 }),
  };
}

/** 将世界坐标 3D 点投影到视口屏幕像素坐标（左上角为 (0, 0)）。 */
export function projectWorldToScreenPx(worldPoint, cameraPose, viewportWidth, viewportHeight) {
  const w = Math.max(1, sanitizeFinite(viewportWidth, 1280));
  const h = Math.max(1, sanitizeFinite(viewportHeight, 800));
  const aspect = w / h;
  const p = toVec3(worldPoint);
  const camPos = toVec3(cameraPose.position);
  const fwd = normalize(toVec3(cameraPose.forward), { x: 0, y: 0, z: -1 });
  const right = normalize(toVec3(cameraPose.right), { x: 1, y: 0, z: 0 });
  const up = normalize(toVec3(cameraPose.up), { x: 0, y: 1, z: 0 });

  const rel = sub(p, camPos);
  const depth = dot(rel, fwd);
  if (!cameraPose.isOrthographic && depth <= 1e-4) return null;

  let ndcX;
  let ndcY;
  if (cameraPose.isOrthographic) {
    const orthoHalfHeight = Math.max(0.1, sanitizeFinite(cameraPose.orthoHalfHeight, 12));
    ndcX = dot(rel, right) / (orthoHalfHeight * aspect);
    ndcY = dot(rel, up) / orthoHalfHeight;
  } else {
    const tanHalf = Math.tan((sanitizeFinite(cameraPose.fovDegrees, 55) * 0.5) * DEG_TO_RAD);
    ndcX = dot(rel, right) / (depth * tanHalf * aspect);
    ndcY = dot(rel, up) / (depth * tanHalf);
  }

  return {
    x: (ndcX * 0.5 + 0.5) * w,
    y: (0.5 - ndcY * 0.5) * h,
    depth,
    visible: ndcX >= -1.2 && ndcX <= 1.2 && ndcY >= -1.2 && ndcY <= 1.2,
  };
}

/** 由视口像素坐标反推世界拾取射线。 */
export function computePickRayFromPointerPx(pointerPx, viewportWidth, viewportHeight, cameraPose) {
  const w = Math.max(1, sanitizeFinite(viewportWidth, 1280));
  const h = Math.max(1, sanitizeFinite(viewportHeight, 800));
  const aspect = w / h;
  const ndcX = (sanitizeFinite(pointerPx?.x, 0) / w) * 2 - 1;
  const ndcY = 1 - (sanitizeFinite(pointerPx?.y, 0) / h) * 2;
  const tanHalf = Math.tan((sanitizeFinite(cameraPose.fovDegrees, 55) * 0.5) * DEG_TO_RAD);

  const fwd = normalize(toVec3(cameraPose.forward), { x: 0, y: 0, z: -1 });
  const right = normalize(toVec3(cameraPose.right), { x: 1, y: 0, z: 0 });
  const up = normalize(toVec3(cameraPose.up), { x: 0, y: 1, z: 0 });

  if (cameraPose.isOrthographic) {
    const orthoHalfHeight = Math.max(0.1, sanitizeFinite(cameraPose.orthoHalfHeight, 12));
    const camPos = toVec3(cameraPose.position);
    return {
      origin: add(add(camPos, scale(right, ndcX * aspect * orthoHalfHeight)), scale(up, ndcY * orthoHalfHeight)),
      dir: fwd,
    };
  }

  const dir = normalize(
    add(add(fwd, scale(right, ndcX * aspect * tanHalf)), scale(up, ndcY * tanHalf)),
    fwd
  );
  return { origin: toVec3(cameraPose.position), dir };
}

export function pointToSegmentDistance2D(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-6) return { dist: Math.hypot(px - ax, py - ay), t: 0 };
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / lenSq, 0, 1);
  return { dist: Math.hypot(px - (ax + abx * t), py - (ay + aby * t)), t };
}

export function pointInConvexQuad2D(px, py, pts) {
  if (!pts || pts.length < 4) return false;
  let pos = 0;
  let neg = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const crossVal = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
    if (crossVal > 1e-4) pos += 1;
    else if (crossVal < -1e-4) neg += 1;
  }
  return (pos > 0 || neg > 0) && (pos === 0 || neg === 0);
}

/** 1:1 真实 3D 轴线投影：构造包含 axisDir 且最面向相机的辅助平面，求射线交点并投影到 axisDir。 */
export function projectRayOntoGizmoAxis({ ray, gizmoOrigin, axisDir, cameraForward }) {
  const o = toVec3(gizmoOrigin);
  const a = normalize(toVec3(axisDir), { x: 1, y: 0, z: 0 });
  const camFwd = normalize(toVec3(cameraForward), { x: 0, y: 0, z: -1 });
  const rOrig = toVec3(ray.origin);
  const rDir = normalize(toVec3(ray.dir || ray.direction), camFwd);

  let side = cross(camFwd, a);
  if (Math.hypot(side.x, side.y, side.z) < 1e-4) {
    const alt = Math.abs(a.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    side = cross(alt, a);
  }
  const planeNormal = normalize(cross(a, side), camFwd);
  const denom = dot(rDir, planeNormal);
  if (Math.abs(denom) <= 1e-6) return { hit: false, scalarDistance: 0, worldPoint: o };
  const t = dot(sub(o, rOrig), planeNormal) / denom;
  const hitPt = add(rOrig, scale(rDir, t));
  const scalarDistance = dot(sub(hitPt, o), a);
  return { hit: true, scalarDistance, worldPoint: add(o, scale(a, scalarDistance)) };
}

/** 1:1 真实 3D 平面求交（供 XY/XZ/YZ 双轴平移与 Rotate 圆环角度计算）。 */
export function projectRayOntoGizmoPlane({ ray, gizmoOrigin, planeNormal }) {
  const o = toVec3(gizmoOrigin);
  const n = normalize(toVec3(planeNormal), { x: 0, y: 1, z: 0 });
  const rOrig = toVec3(ray.origin);
  const rDir = normalize(toVec3(ray.dir || ray.direction), { x: 0, y: 0, z: -1 });
  const denom = dot(rDir, n);
  if (Math.abs(denom) <= 1e-6) return { hit: false, worldPoint: o, offset: { x: 0, y: 0, z: 0 } };
  const t = dot(sub(o, rOrig), n) / denom;
  const hitPt = add(rOrig, scale(rDir, t));
  return { hit: true, worldPoint: hitPt, offset: sub(hitPt, o) };
}

/** 计算绕指定 3D 旋转轴从起始平面向量到当前平面向量的有符号角度增量（度）。 */
export function computeSignedAngleDegreesOnPlane(startOffset, currentOffset, axisNormal) {
  const a = normalize(toVec3(startOffset), { x: 1, y: 0, z: 0 });
  const b = normalize(toVec3(currentOffset), { x: 1, y: 0, z: 0 });
  const n = normalize(toVec3(axisNormal), { x: 0, y: 1, z: 0 });
  const sinVal = dot(cross(a, b), n);
  const cosVal = clamp(dot(a, b), -1, 1);
  return Math.atan2(sinVal, cosVal) * RAD_TO_DEG;
}
