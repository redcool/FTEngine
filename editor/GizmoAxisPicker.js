// GizmoAxisPicker.js — FTEditor 3D 箭头直拖 Gizmo 纯数学拾取与 1:1 轴线/平面投影求解器（Phase H1 · <=340L）。
// 严守纯数学零 DOM / 零 Three.js，100% 支持 Node 单元测试；底层几何数学拆入 GizmoAxisGeometryMath.js 并保持 100% 向后兼容重导出。

import {
  GIZMO_MODES,
  GIZMO_SPACES,
  snapTransformValues,
} from './EditorCameraMath.js';
import { pickUniversalGizmoHandle } from './UniversalGizmoMath.js';
import {
  sanitizeFinite,
  clamp,
  toVec3,
  add,
  scale,
  normalize,
  computeGizmoScreenScale,
  computeGizmoAxesWorld,
  projectWorldToScreenPx,
  computePickRayFromPointerPx,
  pointToSegmentDistance2D,
  pointInConvexQuad2D,
  projectRayOntoGizmoAxis,
  projectRayOntoGizmoPlane,
  computeSignedAngleDegreesOnPlane,
} from './GizmoAxisGeometryMath.js';

export {
  computeGizmoScreenScale,
  computeGizmoAxesWorld,
  projectWorldToScreenPx,
  computePickRayFromPointerPx,
  projectRayOntoGizmoAxis,
  projectRayOntoGizmoPlane,
  computeSignedAngleDegreesOnPlane,
};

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
  canScale = true,
}) {
  if (!cameraPose || mode === GIZMO_MODES.VIEW) {
    return { hit: false, handle: GIZMO_HANDLES.NONE, label: '', pixelDistance: Infinity };
  }

  const px = sanitizeFinite(pointerPx?.x, -9999);
  const py = sanitizeFinite(pointerPx?.y, -9999);
  const center = toVec3(gizmoCenter);
  const gizmoScale = cameraPose.isOrthographic
    ? clamp(sanitizeFinite(cameraPose.orthoHalfHeight, 12) * 0.22, 0.35, 35.0)
    : computeGizmoScreenScale(cameraPose.position, center);
  const axes = computeGizmoAxesWorld(gizmoRotationDeg, space);
  const threshold = Math.max(3, sanitizeFinite(hitThresholdPx, 10));

  const center2D = projectWorldToScreenPx(center, cameraPose, viewportWidth, viewportHeight);
  if (!center2D) {
    return { hit: false, handle: GIZMO_HANDLES.NONE, label: '', pixelDistance: Infinity };
  }

  if (mode === GIZMO_MODES.UNIVERSAL) {
    return pickUniversalGizmoHandle({
      pointerX: px,
      pointerY: py,
      center,
      center2D,
      axes,
      gizmoScale,
      cameraPose,
      viewportWidth,
      viewportHeight,
      hitThresholdPx: threshold,
      canScale,
      projectWorldToScreenPx,
    });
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
