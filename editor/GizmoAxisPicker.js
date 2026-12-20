// GizmoAxisPicker.js — FTEditor 3D 箭头直拖 Gizmo 纯数学拾取与 1:1 轴线/平面投影求解器（Phase H1 · v0.0.1.29）。
// 严守纯数学零 DOM / 零 Three.js，100% 支持 Node 单元测试：
//   1. 屏幕恒定像素缩放：clamp(dist * 0.14, 0.35, 25.0)；
//   2. 10px 屏幕空间像素距离命中判定（Translate 三轴圆锥箭头 + XY/XZ/YZ 双轴片、Rotate 32 段圆环、Scale 三轴方块 + 中心等比盒）；
//   3. 1:1 真实 3D 轴线投影与平面求交（任意视角不飘移），支持 World / Local 坐标系与 Ctrl 网格/角度吸附。

import {
  GIZMO_MODES,
  GIZMO_SPACES,
  snapTransformValues,
} from './EditorCameraMath.js';

export const GIZMO_HANDLES = Object.freeze({
  NONE: 'none',
  X: 'x',
  Y: 'y',
  Z: 'z',
  XY: 'xy',
  XZ: 'xz',
  YZ: 'yz',
  UNIFORM: 'uniform',
});

export const GIZMO_HANDLE_LABELS = Object.freeze({
  [GIZMO_HANDLES.NONE]: '',
  [GIZMO_HANDLES.X]: 'X 轴',
  [GIZMO_HANDLES.Y]: 'Y 轴',
  [GIZMO_HANDLES.Z]: 'Z 轴',
  [GIZMO_HANDLES.XY]: 'XY 平面',
  [GIZMO_HANDLES.XZ]: 'XZ 平面',
  [GIZMO_HANDLES.YZ]: 'YZ 平面',
  [GIZMO_HANDLES.UNIFORM]: '等比缩放',
});

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EPSILON = 1e-6;

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function toVec3(v) {
  if (Array.isArray(v)) {
    return { x: sanitizeFinite(v[0], 0), y: sanitizeFinite(v[1], 0), z: sanitizeFinite(v[2], 0) };
  }
  return { x: sanitizeFinite(v?.x, 0), y: sanitizeFinite(v?.y, 0), z: sanitizeFinite(v?.z, 0) };
}

function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function add(a, b) {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function sub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function scale(a, s) {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

function cross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize(a, fallback = { x: 1, y: 0, z: 0 }) {
  const len = Math.hypot(a.x, a.y, a.z);
  if (len <= EPSILON) return { ...fallback };
  return { x: a.x / len, y: a.y / len, z: a.z / len };
}

/**
 * 屏幕恒定像素缩放公式：保证任意远近视角下 3D Gizmo 在屏幕上尺寸始终舒适可点。
 */
export function computeGizmoScreenScale(cameraPos, gizmoCenter) {
  const c = toVec3(cameraPos);
  const g = toVec3(gizmoCenter);
  const dist = Math.hypot(c.x - g.x, c.y - g.y, c.z - g.z);
  return clamp(dist * 0.14, 0.35, 25.0);
}

/**
 * 计算 Gizmo 在世界空间中的正交三轴方向（支持 World / Local 坐标系）。
 */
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

  // Three.js 默认 Euler('XYZ') 旋转矩阵列向量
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

/**
 * 将世界坐标 3D 点投影到视口屏幕像素坐标（左上角为 (0, 0)）。
 */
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
  if (depth <= 1e-4) return null;

  const tanHalf = Math.tan((sanitizeFinite(cameraPose.fovDegrees, 55) * 0.5) * DEG_TO_RAD);
  const ndcX = dot(rel, right) / (depth * tanHalf * aspect);
  const ndcY = dot(rel, up) / (depth * tanHalf);

  return {
    x: (ndcX * 0.5 + 0.5) * w,
    y: (0.5 - ndcY * 0.5) * h,
    depth,
    visible: ndcX >= -1.2 && ndcX <= 1.2 && ndcY >= -1.2 && ndcY <= 1.2,
  };
}

/**
 * 由视口像素坐标反推世界拾取射线。
 */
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

  const dir = normalize(
    add(add(fwd, scale(right, ndcX * aspect * tanHalf)), scale(up, ndcY * tanHalf)),
    fwd
  );
  return {
    origin: toVec3(cameraPose.position),
    dir,
  };
}

function pointToSegmentDistance2D(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-6) {
    return { dist: Math.hypot(px - ax, py - ay), t: 0 };
  }
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / lenSq, 0, 1);
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  return { dist: Math.hypot(px - cx, py - cy), t };
}

function pointInConvexQuad2D(px, py, pts) {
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

/**
 * 10px 屏幕空间像素距离 Gizmo 轴柄/双轴片/圆环精确拾取（零 DOM）。
 */
export function pickGizmoHandle({
  pointerPx,
  viewportWidth = 1280,
  viewportHeight = 800,
  cameraPose,
  gizmoCenter,
  gizmoRotationDeg = [0, 0, 0],
  mode = GIZMO_MODES.TRANSLATE,
  space = GIZMO_SPACES.WORLD,
  hitThresholdPx = 10,
}) {
  if (!cameraPose || mode === GIZMO_MODES.VIEW) {
    return { hit: false, handle: GIZMO_HANDLES.NONE, label: '', pixelDistance: Infinity };
  }

  const px = sanitizeFinite(pointerPx?.x, -9999);
  const py = sanitizeFinite(pointerPx?.y, -9999);
  const center = toVec3(gizmoCenter);
  const gizmoScale = computeGizmoScreenScale(cameraPose.position, center);
  const axes = computeGizmoAxesWorld(gizmoRotationDeg, space);
  const threshold = Math.max(3, sanitizeFinite(hitThresholdPx, 10));

  const center2D = projectWorldToScreenPx(center, cameraPose, viewportWidth, viewportHeight);
  if (!center2D) {
    return { hit: false, handle: GIZMO_HANDLES.NONE, label: '', pixelDistance: Infinity };
  }

  // Scale 模式：优先命中中心等比白盒
  if (mode === GIZMO_MODES.SCALE) {
    const centerDist = Math.hypot(px - center2D.x, py - center2D.y);
    if (centerDist <= threshold * 1.25) {
      return {
        hit: true,
        handle: GIZMO_HANDLES.UNIFORM,
        label: GIZMO_HANDLE_LABELS[GIZMO_HANDLES.UNIFORM],
        pixelDistance: centerDist,
        gizmoScale,
        axisVec: null,
        planeNormal: normalize(toVec3(cameraPose.forward)),
      };
    }
  }

  // Translate 模式：检测 XY / XZ / YZ 半透明双轴平移片（内偏 0.24..0.52 * gizmoScale）
  if (mode === GIZMO_MODES.TRANSLATE) {
    const pMin = 0.24 * gizmoScale;
    const pMax = 0.54 * gizmoScale;
    const planes = [
      { handle: GIZMO_HANDLES.XY, u: axes.x, v: axes.y, normal: axes.z },
      { handle: GIZMO_HANDLES.XZ, u: axes.x, v: axes.z, normal: axes.y },
      { handle: GIZMO_HANDLES.YZ, u: axes.y, v: axes.z, normal: axes.x },
    ];
    for (let i = 0; i < planes.length; i += 1) {
      const pl = planes[i];
      const q0 = projectWorldToScreenPx(add(center, add(scale(pl.u, pMin), scale(pl.v, pMin))), cameraPose, viewportWidth, viewportHeight);
      const q1 = projectWorldToScreenPx(add(center, add(scale(pl.u, pMax), scale(pl.v, pMin))), cameraPose, viewportWidth, viewportHeight);
      const q2 = projectWorldToScreenPx(add(center, add(scale(pl.u, pMax), scale(pl.v, pMax))), cameraPose, viewportWidth, viewportHeight);
      const q3 = projectWorldToScreenPx(add(center, add(scale(pl.u, pMin), scale(pl.v, pMax))), cameraPose, viewportWidth, viewportHeight);
      if (q0 && q1 && q2 && q3 && pointInConvexQuad2D(px, py, [q0, q1, q2, q3])) {
        const midX = (q0.x + q1.x + q2.x + q3.x) * 0.25;
        const midY = (q0.y + q1.y + q2.y + q3.y) * 0.25;
        return {
          hit: true,
          handle: pl.handle,
          label: GIZMO_HANDLE_LABELS[pl.handle],
          pixelDistance: Math.hypot(px - midX, py - midY),
          gizmoScale,
          axisVec: null,
          planeNormal: pl.normal,
          planeU: pl.u,
          planeV: pl.v,
        };
      }
    }
  }

  let best = null;

  if (mode === GIZMO_MODES.ROTATE) {
    // Rotate 模式：32 段正交圆环屏幕空间线段距离命中
    const segs = 32;
    const rad = 1.05 * gizmoScale;
    const rings = [
      { handle: GIZMO_HANDLES.X, axis: axes.x, u: axes.y, v: axes.z },
      { handle: GIZMO_HANDLES.Y, axis: axes.y, u: axes.x, v: axes.z },
      { handle: GIZMO_HANDLES.Z, axis: axes.z, u: axes.x, v: axes.y },
    ];
    for (let r = 0; r < rings.length; r += 1) {
      const ring = rings[r];
      let ringBestDist = Infinity;
      for (let i = 0; i < segs; i += 1) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        const w0 = add(center, add(scale(ring.u, Math.cos(a0) * rad), scale(ring.v, Math.sin(a0) * rad)));
        const w1 = add(center, add(scale(ring.u, Math.cos(a1) * rad), scale(ring.v, Math.sin(a1) * rad)));
        const s0 = projectWorldToScreenPx(w0, cameraPose, viewportWidth, viewportHeight);
        const s1 = projectWorldToScreenPx(w1, cameraPose, viewportWidth, viewportHeight);
        if (!s0 || !s1) continue;
        const { dist } = pointToSegmentDistance2D(px, py, s0.x, s0.y, s1.x, s1.y);
        if (dist < ringBestDist) ringBestDist = dist;
      }
      if (ringBestDist <= threshold && (!best || ringBestDist < best.pixelDistance)) {
        best = {
          hit: true,
          handle: ring.handle,
          label: GIZMO_HANDLE_LABELS[ring.handle],
          pixelDistance: ringBestDist,
          gizmoScale,
          axisVec: ring.axis,
          planeNormal: ring.axis,
        };
      }
    }
  } else {
    // Translate / Scale 模式：三轴细杆 + 圆锥箭头/方块端头（总长 1.32 * gizmoScale）
    const totalLen = (mode === GIZMO_MODES.TRANSLATE ? 1.34 : 1.18) * gizmoScale;
    const axisList = [
      { handle: GIZMO_HANDLES.X, axis: axes.x },
      { handle: GIZMO_HANDLES.Y, axis: axes.y },
      { handle: GIZMO_HANDLES.Z, axis: axes.z },
    ];
    for (let i = 0; i < axisList.length; i += 1) {
      const item = axisList[i];
      const endWorld = add(center, scale(item.axis, totalLen));
      const end2D = projectWorldToScreenPx(endWorld, cameraPose, viewportWidth, viewportHeight);
      if (!end2D) continue;
      const { dist } = pointToSegmentDistance2D(px, py, center2D.x, center2D.y, end2D.x, end2D.y);
      if (dist <= threshold && (!best || dist < best.pixelDistance)) {
        best = {
          hit: true,
          handle: item.handle,
          label: GIZMO_HANDLE_LABELS[item.handle],
          pixelDistance: dist,
          gizmoScale,
          axisVec: item.axis,
          planeNormal: null,
        };
      }
    }
  }

  return best || { hit: false, handle: GIZMO_HANDLES.NONE, label: '', pixelDistance: Infinity, gizmoScale };
}

/**
 * 1:1 真实 3D 轴线投影：构造包含 axisDir 且最面向相机的辅助平面，求射线交点并投影到 axisDir。
 */
export function projectRayOntoGizmoAxis({ ray, gizmoOrigin, axisDir, cameraForward }) {
  const o = toVec3(gizmoOrigin);
  const a = normalize(toVec3(axisDir), { x: 1, y: 0, z: 0 });
  const camFwd = normalize(toVec3(cameraForward), { x: 0, y: 0, z: -1 });
  const rOrig = toVec3(ray.origin);
  const rDir = normalize(toVec3(ray.dir || ray.direction), camFwd);

  // 辅助平面法线 = normalize(cross(axis, cross(camFwd, axis)))，确保平面包含 axis 且最大程度正对相机
  let side = cross(camFwd, a);
  if (Math.hypot(side.x, side.y, side.z) < 1e-4) {
    // 视线几乎与轴平行时退化到垂直于轴的任意参考向量
    const alt = Math.abs(a.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    side = cross(alt, a);
  }
  const planeNormal = normalize(cross(a, side), camFwd);
  const denom = dot(rDir, planeNormal);
  if (Math.abs(denom) <= 1e-6) {
    return { hit: false, scalarDistance: 0, worldPoint: o };
  }
  const t = dot(sub(o, rOrig), planeNormal) / denom;
  const hitPt = add(rOrig, scale(rDir, t));
  const scalarDistance = dot(sub(hitPt, o), a);
  return {
    hit: true,
    scalarDistance,
    worldPoint: add(o, scale(a, scalarDistance)),
  };
}

/**
 * 1:1 真实 3D 平面求交（供 XY/XZ/YZ 双轴平移与 Rotate 圆环角度计算）。
 */
export function projectRayOntoGizmoPlane({ ray, gizmoOrigin, planeNormal }) {
  const o = toVec3(gizmoOrigin);
  const n = normalize(toVec3(planeNormal), { x: 0, y: 1, z: 0 });
  const rOrig = toVec3(ray.origin);
  const rDir = normalize(toVec3(ray.dir || ray.direction), { x: 0, y: 0, z: -1 });
  const denom = dot(rDir, n);
  if (Math.abs(denom) <= 1e-6) {
    return { hit: false, worldPoint: o, offset: { x: 0, y: 0, z: 0 } };
  }
  const t = dot(sub(o, rOrig), n) / denom;
  const hitPt = add(rOrig, scale(rDir, t));
  return {
    hit: true,
    worldPoint: hitPt,
    offset: sub(hitPt, o),
  };
}

/**
 * 计算绕指定 3D 旋转轴从起始平面向量到当前平面向量的有符号角度增量（度）。
 */
export function computeSignedAngleDegreesOnPlane(startOffset, currentOffset, axisNormal) {
  const a = normalize(toVec3(startOffset), { x: 1, y: 0, z: 0 });
  const b = normalize(toVec3(currentOffset), { x: 1, y: 0, z: 0 });
  const n = normalize(toVec3(axisNormal), { x: 0, y: 1, z: 0 });
  const sinVal = dot(cross(a, b), n);
  const cosVal = clamp(dot(a, b), -1, 1);
  return Math.atan2(sinVal, cosVal) * RAD_TO_DEG;
}

/**
 * 纯数学应用 Gizmo 轴向拖拽增量（支持 World/Local、Translate/Rotate/Scale、Ctrl 吸附，供视口与 window.__ftEditor 共用）。
 */
export function applyGizmoAxisDragDelta({
  startTransform,
  mode = GIZMO_MODES.TRANSLATE,
  handle = GIZMO_HANDLES.X,
  delta = 0,
  planeOffset = null,
  space = GIZMO_SPACES.WORLD,
  snapEnabled = false,
  gridStepMeters = 0.25,
  angleStepDegrees = 15,
  scaleStep = 0.1,
}) {
  const basePos = [...(startTransform?.position || [0, 0, 0])];
  const baseRot = [...(startTransform?.rotationDeg || [0, 0, 0])];
  const baseScale = [...(startTransform?.scale || [1, 1, 1])];
  const axes = computeGizmoAxesWorld(baseRot, space);
  const cleanHandle = String(handle || GIZMO_HANDLES.X).toLowerCase();

  if (mode === GIZMO_MODES.TRANSLATE) {
    let rawPos;
    if (planeOffset && (cleanHandle === GIZMO_HANDLES.XY || cleanHandle === GIZMO_HANDLES.XZ || cleanHandle === GIZMO_HANDLES.YZ)) {
      const off = toVec3(planeOffset);
      rawPos = [basePos[0] + off.x, basePos[1] + off.y, basePos[2] + off.z];
    } else {
      const axis = cleanHandle === GIZMO_HANDLES.Y ? axes.y : (cleanHandle === GIZMO_HANDLES.Z ? axes.z : axes.x);
      const d = sanitizeFinite(delta, 0);
      rawPos = [
        basePos[0] + axis.x * d,
        basePos[1] + axis.y * d,
        basePos[2] + axis.z * d,
      ];
    }
    const nextPos = snapTransformValues({
      mode: GIZMO_MODES.TRANSLATE,
      values: rawPos,
      snapEnabled,
      gridStepMeters,
    });
    return {
      position: nextPos.map((v) => Number(v.toFixed(4))),
      rotationDeg: baseRot,
      scale: baseScale,
    };
  }

  if (mode === GIZMO_MODES.ROTATE) {
    const deg = sanitizeFinite(delta, 0);
    const rawRot = [...baseRot];
    if (cleanHandle === GIZMO_HANDLES.X) rawRot[0] += deg;
    else if (cleanHandle === GIZMO_HANDLES.Z) rawRot[2] += deg;
    else rawRot[1] += deg;
    const nextRot = snapTransformValues({
      mode: GIZMO_MODES.ROTATE,
      values: rawRot,
      snapEnabled,
      angleStepDegrees,
    });
    return {
      position: basePos,
      rotationDeg: nextRot.map((v) => Number(v.toFixed(4))),
      scale: baseScale,
    };
  }

  if (mode === GIZMO_MODES.SCALE) {
    const d = sanitizeFinite(delta, 0);
    const rawScale = [...baseScale];
    if (cleanHandle === GIZMO_HANDLES.UNIFORM) {
      const factor = Math.max(0.05, 1 + d);
      rawScale[0] = Math.max(0.05, baseScale[0] * factor);
      rawScale[1] = Math.max(0.05, baseScale[1] * factor);
      rawScale[2] = Math.max(0.05, baseScale[2] * factor);
    } else if (cleanHandle === GIZMO_HANDLES.X) {
      rawScale[0] = Math.max(0.05, baseScale[0] + d);
    } else if (cleanHandle === GIZMO_HANDLES.Y) {
      rawScale[1] = Math.max(0.05, baseScale[1] + d);
    } else if (cleanHandle === GIZMO_HANDLES.Z) {
      rawScale[2] = Math.max(0.05, baseScale[2] + d);
    }
    const nextScale = snapTransformValues({
      mode: GIZMO_MODES.SCALE,
      values: rawScale,
      snapEnabled,
      scaleStep,
    });
    return {
      position: basePos,
      rotationDeg: baseRot,
      scale: nextScale.map((v) => Number(v.toFixed(4))),
    };
  }

  return { position: basePos, rotationDeg: baseRot, scale: baseScale };
}
