// UniversalGizmoMath.js — 全能合一 3D 变换 Gizmo（T 箭头+双轴面 + R 1/4 旋转弧 + S 外端单轴方块+中心整体缩放方块）纯数学布局与精确拾取核（零 DOM / 零 Three.js · <=190L）。
// 严格单一真源：渲染叠层（WebGpuGizmo2dOverlay）与命中判定共用同一套 UNIVERSAL_GIZMO_LAYOUT 半径参数，确保视觉与鼠标拾取 100% 重合。

import { GIZMO_MODES } from './EditorCameraMath.js';

export const UNIVERSAL_GIZMO_LAYOUT = Object.freeze({
  planeInnerRadius: 0.22,
  planeOuterRadius: 0.46,
  translateArrowLength: 0.98,
  rotateArcRadius: 1.12,
  rotateArcStartRad: 0.16 * (Math.PI * 0.5),
  rotateArcEndRad: 0.84 * (Math.PI * 0.5),
  rotateArcSegments: 14,
  scaleCubeRadius: 1.28,
});

function addVec(a, b) {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function scaleVec(a, factor) {
  return { x: a.x * factor, y: a.y * factor, z: a.z * factor };
}

function pointToSegmentDistance2D(pointerX, pointerY, startX, startY, endX, endY) {
  const deltaX = endX - startX;
  const deltaY = endY - startY;
  const lengthSq = deltaX * deltaX + deltaY * deltaY;
  if (lengthSq <= 1e-6) return Math.hypot(pointerX - startX, pointerY - startY);
  const ratio = Math.max(0, Math.min(1, ((pointerX - startX) * deltaX + (pointerY - startY) * deltaY) / lengthSq));
  return Math.hypot(pointerX - (startX + deltaX * ratio), pointerY - (startY + deltaY * ratio));
}

function pointInConvexQuad2D(pointerX, pointerY, points) {
  if (!points || points.length < 4) return false;
  let positiveCount = 0;
  let negativeCount = 0;
  for (let index = 0; index < 4; index += 1) {
    const first = points[index];
    const second = points[(index + 1) % 4];
    const crossValue = (second.x - first.x) * (pointerY - first.y) - (second.y - first.y) * (pointerX - first.x);
    if (crossValue > 1e-4) positiveCount += 1;
    else if (crossValue < -1e-4) negativeCount += 1;
  }
  return (positiveCount > 0 || negativeCount > 0) && (positiveCount === 0 || negativeCount === 0);
}

/**
 * 全能 Gizmo 精确分层拾取（严格优先级防误触）：
 *   1. 中心整体缩放方块 -> 2. 末端单轴缩放小方块 -> 3. 三轴箭头平移 -> 4. 1/4 旋转弧线 -> 5. 内侧双轴平面平移。
 */
export function pickUniversalGizmoHandle({
  pointerX,
  pointerY,
  center,
  center2D,
  axes,
  gizmoScale,
  cameraPose,
  viewportWidth,
  viewportHeight,
  hitThresholdPx,
  canScale = true,
  projectWorldToScreenPx,
}) {
  const layout = UNIVERSAL_GIZMO_LAYOUT;
  const axisList = [
    { key: 'x', axis: axes.x, labelSuffix: 'X' },
    { key: 'y', axis: axes.y, labelSuffix: 'Y' },
    { key: 'z', axis: axes.z, labelSuffix: 'Z' },
  ];

  // 1. 中心整体缩放小方块（优先判定，半径克制防挡轴线）
  if (canScale) {
    const centerDist = Math.hypot(pointerX - center2D.x, pointerY - center2D.y);
    if (centerDist <= Math.max(8, hitThresholdPx * 0.85)) {
      return {
        hit: true,
        handle: 'uniform',
        effectiveMode: GIZMO_MODES.SCALE,
        hoverId: 'scale_uniform',
        label: '整体缩放',
        pixelDistance: centerDist,
        gizmoScale,
        axisVec: null,
        planeNormal: cameraPose.forward,
      };
    }

    // 2. 轴末端单轴缩放小方块（位于平移箭头更远处）
    let bestScaleHit = null;
    for (const item of axisList) {
      const cubeWorld = addVec(center, scaleVec(item.axis, layout.scaleCubeRadius * gizmoScale));
      const cubeScreen = projectWorldToScreenPx(cubeWorld, cameraPose, viewportWidth, viewportHeight);
      if (!cubeScreen) continue;
      const distance = Math.hypot(pointerX - cubeScreen.x, pointerY - cubeScreen.y);
      if (distance <= hitThresholdPx * 1.05 && (!bestScaleHit || distance < bestScaleHit.pixelDistance)) {
        bestScaleHit = {
          hit: true,
          handle: item.key,
          effectiveMode: GIZMO_MODES.SCALE,
          hoverId: `scale_${item.key}`,
          label: `缩放 ${item.labelSuffix}`,
          pixelDistance: distance,
          gizmoScale,
          axisVec: item.axis,
          planeNormal: null,
        };
      }
    }
    if (bestScaleHit) return bestScaleHit;
  }

  // 3. 三轴线与箭头平移
  let bestTranslateHit = null;
  for (const item of axisList) {
    const tipWorld = addVec(center, scaleVec(item.axis, layout.translateArrowLength * gizmoScale));
    const tipScreen = projectWorldToScreenPx(tipWorld, cameraPose, viewportWidth, viewportHeight);
    if (!tipScreen) continue;
    const distance = pointToSegmentDistance2D(pointerX, pointerY, center2D.x, center2D.y, tipScreen.x, tipScreen.y);
    if (distance <= hitThresholdPx && (!bestTranslateHit || distance < bestTranslateHit.pixelDistance)) {
      bestTranslateHit = {
        hit: true,
        handle: item.key,
        effectiveMode: GIZMO_MODES.TRANSLATE,
        hoverId: `translate_${item.key}`,
        label: `平移 ${item.labelSuffix}`,
        pixelDistance: distance,
        gizmoScale,
        axisVec: item.axis,
        planeNormal: null,
      };
    }
  }
  if (bestTranslateHit) return bestTranslateHit;

  // 4. 三组 1/4 旋转弧线（位于箭头外侧与缩放方块之间）
  let bestRotateHit = null;
  const rotateArcs = [
    { key: 'x', axis: axes.x, uAxis: axes.y, vAxis: axes.z, label: '旋转 X' },
    { key: 'y', axis: axes.y, uAxis: axes.x, vAxis: axes.z, label: '旋转 Y' },
    { key: 'z', axis: axes.z, uAxis: axes.x, vAxis: axes.y, label: '旋转 Z' },
  ];
  const arcRadius = layout.rotateArcRadius * gizmoScale;
  for (const arc of rotateArcs) {
    let minArcDistance = Infinity;
    for (let step = 0; step < layout.rotateArcSegments; step += 1) {
      const a0 = layout.rotateArcStartRad + (step / layout.rotateArcSegments) * (layout.rotateArcEndRad - layout.rotateArcStartRad);
      const a1 = layout.rotateArcStartRad + ((step + 1) / layout.rotateArcSegments) * (layout.rotateArcEndRad - layout.rotateArcStartRad);
      const w0 = addVec(center, addVec(scaleVec(arc.uAxis, Math.cos(a0) * arcRadius), scaleVec(arc.vAxis, Math.sin(a0) * arcRadius)));
      const w1 = addVec(center, addVec(scaleVec(arc.uAxis, Math.cos(a1) * arcRadius), scaleVec(arc.vAxis, Math.sin(a1) * arcRadius)));
      const s0 = projectWorldToScreenPx(w0, cameraPose, viewportWidth, viewportHeight);
      const s1 = projectWorldToScreenPx(w1, cameraPose, viewportWidth, viewportHeight);
      if (!s0 || !s1) continue;
      const dist = pointToSegmentDistance2D(pointerX, pointerY, s0.x, s0.y, s1.x, s1.y);
      if (dist < minArcDistance) minArcDistance = dist;
    }
    if (minArcDistance <= hitThresholdPx && (!bestRotateHit || minArcDistance < bestRotateHit.pixelDistance)) {
      bestRotateHit = {
        hit: true,
        handle: arc.key,
        effectiveMode: GIZMO_MODES.ROTATE,
        hoverId: `rotate_${arc.key}`,
        label: arc.label,
        pixelDistance: minArcDistance,
        gizmoScale,
        axisVec: arc.axis,
        planeNormal: arc.axis,
      };
    }
  }
  if (bestRotateHit) return bestRotateHit;

  // 5. 内侧双轴平面平移片（XY / XZ / YZ）
  const inner = layout.planeInnerRadius * gizmoScale;
  const outer = layout.planeOuterRadius * gizmoScale;
  const planeDefs = [
    { key: 'xy', uAxis: axes.x, vAxis: axes.y, normal: axes.z, label: '平移 XY' },
    { key: 'xz', uAxis: axes.x, vAxis: axes.z, normal: axes.y, label: '平移 XZ' },
    { key: 'yz', uAxis: axes.y, vAxis: axes.z, normal: axes.x, label: '平移 YZ' },
  ];
  for (const plane of planeDefs) {
    const quad = [
      projectWorldToScreenPx(addVec(center, addVec(scaleVec(plane.uAxis, inner), scaleVec(plane.vAxis, inner))), cameraPose, viewportWidth, viewportHeight),
      projectWorldToScreenPx(addVec(center, addVec(scaleVec(plane.uAxis, outer), scaleVec(plane.vAxis, inner))), cameraPose, viewportWidth, viewportHeight),
      projectWorldToScreenPx(addVec(center, addVec(scaleVec(plane.uAxis, outer), scaleVec(plane.vAxis, outer))), cameraPose, viewportWidth, viewportHeight),
      projectWorldToScreenPx(addVec(center, addVec(scaleVec(plane.uAxis, inner), scaleVec(plane.vAxis, outer))), cameraPose, viewportWidth, viewportHeight),
    ];
    if (quad.every(Boolean) && pointInConvexQuad2D(pointerX, pointerY, quad)) {
      const midX = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) * 0.25;
      const midY = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) * 0.25;
      return {
        hit: true,
        handle: plane.key,
        effectiveMode: GIZMO_MODES.TRANSLATE,
        hoverId: `translate_${plane.key}`,
        label: plane.label,
        pixelDistance: Math.hypot(pointerX - midX, pointerY - midY),
        gizmoScale,
        axisVec: null,
        planeNormal: plane.normal,
        planeU: plane.uAxis,
        planeV: plane.vAxis,
      };
    }
  }

  return { hit: false, handle: 'none', effectiveMode: GIZMO_MODES.UNIVERSAL, hoverId: 'none', label: '', pixelDistance: Infinity, gizmoScale };
}
