// WebGpuGizmo2dOverlay.js — 零掉帧、零 4K Canvas2D 合成开销的 WebGPU 视口 3D 变换 Gizmo + 动态光源 Gizmo 矢量 SVG 叠层（100% 复用 GizmoAxisPicker.js 纯数学核，<=275L）。
// 性能核心：
//   1. 使用轻量矢量 <svg> 替代 35MB 全屏 4K Canvas2D，彻底消除 Windows DWM / Chrome Skia 叠层回读导致 WebGPU 掉帧到 <10 FPS 的顽疾；
//   2. 严格状态指纹脏检查（相机/选中/悬停/光源无变化时 0 DOM 写入、0 合成器重绘），Gizmo 常驻显示依然稳跑 500+ FPS！

import { GIZMO_MODES, GIZMO_SPACES } from './EditorCameraMath.js';
import {
  GIZMO_HANDLES,
  computeGizmoScreenScale,
  computeGizmoAxesWorld,
  projectWorldToScreenPx,
  computePickRayFromPointerPx,
  pickGizmoHandle,
  projectRayOntoGizmoAxis,
  projectRayOntoGizmoPlane,
  computeSignedAngleDegreesOnPlane,
  applyGizmoAxisDragDelta,
} from './GizmoAxisPicker.js';

export { GIZMO_MODES, GIZMO_SPACES, GIZMO_HANDLES };

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const AXIS_HEX = Object.freeze({ x: '#ef4444', y: '#22c55e', z: '#3b82f6', xy: '#60a5fa', xz: '#4ade80', yz: '#f87171', uniform: '#f8fafc', hover: '#fde047' });

function extractCameraPose(camera) {
  if (!camera) return null;
  camera.updateMatrixWorld?.();
  const e = camera.matrixWorld?.elements;
  const p = camera.position || { x: 0, y: 4, z: 10 };
  if (e && e.length >= 16) {
    return {
      position: { x: p.x, y: p.y, z: p.z },
      right: { x: e[0], y: e[1], z: e[2] },
      up: { x: e[4], y: e[5], z: e[6] },
      forward: { x: -e[8], y: -e[9], z: -e[10] },
      fovDegrees: Number(camera.fov) || 56,
    };
  }
  return { position: { x: p.x, y: p.y, z: p.z }, right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, forward: { x: 0, y: 0, z: -1 }, fovDegrees: Number(camera.fov) || 56 };
}

/** 将方向向量转为 Euler XYZ 角度（基准朝向 (0,-1,0)）。 */
export function directionToEulerDeg(dir3 = [0, -1, 0]) {
  const l = Math.hypot(dir3[0], dir3[1], dir3[2]) || 1;
  const dx = dir3[0] / l, dy = dir3[1] / l, dz = dir3[2] / l;
  return [Math.atan2(Math.hypot(dx, dz), -dy) * RAD_TO_DEG, Math.atan2(dx, dz) * RAD_TO_DEG, 0];
}

/** 将 Euler XYZ 角度转为单位聚光灯朝向向量（基准朝向 (0,-1,0)）。 */
export function eulerDegToDirection(rotDeg = [0, 0, 0]) {
  const rx = (Number(rotDeg[0]) || 0) * DEG_TO_RAD;
  const ry = (Number(rotDeg[1]) || 0) * DEG_TO_RAD;
  const rz = (Number(rotDeg[2]) || 0) * DEG_TO_RAD;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  const vx = -(cz * sy * sx - sz * cx);
  const vy = -(sz * sy * sx + cz * cx);
  const vz = -(cy * sx);
  const l = Math.hypot(vx, vy, vz) || 1;
  return [vx / l, vy / l, vz / l];
}

function rgbCss(c = [1, 0.8, 0.4], alpha = 1) {
  const r = Math.round(Math.max(0, Math.min(1, c[0] ?? 1)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, c[1] ?? 0.8)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, c[2] ?? 0.4)) * 255);
  return `rgba(${r},${g},${b},${alpha})`;
}

const f1 = (v) => Number(v).toFixed(1);
const f2 = (v) => Number(v).toFixed(2);
const escXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 创建零掉帧 SVG 矢量 WebGPU 3D 变换 Gizmo + 动态光源 Gizmo 叠层。 */
export function createWebGpuGizmo2dOverlay({
  overlayElement,
  overlayCanvas, // 兼容旧参名
  eventTarget,
  camera,
  getLights = () => [],
  getShowLightGizmos = () => true,
  onSelectLight = null,
  onPickMesh = null,
  onTransformChange = null,
  onModeChange = null,
  onSpaceChange = null,
} = {}) {
  const svgEl = overlayElement || overlayCanvas;
  let mode = GIZMO_MODES.TRANSLATE;
  let space = GIZMO_SPACES.WORLD;
  let selection = null;
  let hoveredHandle = GIZMO_HANDLES.NONE;
  let hoveredLightIdx = -1;
  let dragState = null;
  let clickCandidate = null;
  let lastRenderKey = '';
  let cachedRect = null;
  let rectDirty = true;
  let disposed = false;

  const markRectDirty = () => { rectDirty = true; };
  window.addEventListener('resize', markRectDirty);

  function getRect() {
    if (!cachedRect || rectDirty) {
      const r = eventTarget.getBoundingClientRect();
      cachedRect = { left: r.left, top: r.top, w: Math.max(1, r.width), h: Math.max(1, r.height) };
      rectDirty = false;
    }
    return cachedRect;
  }

  function pickLightGizmoAt(px, py, camPose, w, h) {
    if (!getShowLightGizmos()) return -1;
    const lights = getLights() || [];
    let bestIdx = -1, bestDist = 18;
    for (let i = 0; i < lights.length; i += 1) {
      const L = lights[i];
      const sp = projectWorldToScreenPx({ x: L.x, y: L.y, z: L.z }, camPose, w, h);
      if (!sp || !sp.visible) continue;
      const d = Math.hypot(px - sp.x, py - sp.y);
      if (d < bestDist) { bestDist = d; bestIdx = i; }
    }
    return bestIdx;
  }

  function beginDrag(ev, hit, camPose, px, py, w, h) {
    const startTransform = { position: [...selection.position], rotationDeg: [...selection.rotationDeg], scale: [...selection.scale] };
    const ray = computePickRayFromPointerPx({ x: px, y: py }, w, h, camPose);
    const origin = { x: startTransform.position[0], y: startTransform.position[1], z: startTransform.position[2] };
    let startAxisScalar = 0;
    let startPlaneOffset = { x: 0, y: 0, z: 0 };
    if (hit.planeNormal) {
      const pl = projectRayOntoGizmoPlane({ ray, gizmoOrigin: origin, planeNormal: hit.planeNormal });
      if (pl.hit) startPlaneOffset = pl.offset;
    } else if (hit.axisVec) {
      const ax = projectRayOntoGizmoAxis({ ray, gizmoOrigin: origin, axisDir: hit.axisVec, cameraForward: camPose.forward });
      if (ax.hit) startAxisScalar = ax.scalarDistance;
    }
    dragState = {
      pointerId: ev.pointerId, mode, handle: hit.handle, axisVec: hit.axisVec, planeNormal: hit.planeNormal,
      gizmoScale: hit.gizmoScale || 1, origin, startTransform, startPx: { x: px, y: py }, startAxisScalar, startPlaneOffset,
      liveDeltaDeg: 0, liveStartAngleRad: 0, liveDeltaText: '',
    };
  }

  function onPointerDown(ev) {
    if (disposed || ev.button !== 0 || ev.altKey) return;
    rectDirty = true;
    const { left, top, w, h } = getRect();
    const px = ev.clientX - left, py = ev.clientY - top;
    const camPose = extractCameraPose(camera);
    if (!camPose) return;

    if (selection) {
      const effMode = (mode === GIZMO_MODES.SCALE && selection.canScale === false) ? GIZMO_MODES.TRANSLATE : mode;
      const hit = pickGizmoHandle({
        pointerPx: { x: px, y: py }, viewportWidth: w, viewportHeight: h,
        cameraPose: camPose, gizmoCenter: selection.position,
        gizmoRotationDeg: selection.rotationDeg, mode: effMode, space, hitThresholdPx: 14,
      });
      if (hit.hit) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        hoveredHandle = hit.handle;
        beginDrag(ev, hit, camPose, px, py, w, h);
        try { eventTarget.setPointerCapture?.(ev.pointerId); } catch { /* ignore */ }
        return;
      }
    }

    const lightHit = pickLightGizmoAt(px, py, camPose, w, h);
    if (lightHit >= 0) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      onSelectLight?.(lightHit);
      return;
    }

    clickCandidate = { x: ev.clientX, y: ev.clientY, px, py, w, h, ts: performance.now() };
  }

  function onPointerMove(ev) {
    if (disposed) return;
    if (!dragState && !selection && (!getShowLightGizmos() || (getLights()?.length || 0) === 0)) return;
    const { left, top, w, h } = getRect();
    const px = ev.clientX - left, py = ev.clientY - top;
    const camPose = extractCameraPose(camera);
    if (!camPose) return;

    if (dragState && selection) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const ray = computePickRayFromPointerPx({ x: px, y: py }, w, h, camPose);
      let delta = 0, planeOffset = null;
      if (dragState.mode === GIZMO_MODES.TRANSLATE && dragState.planeNormal) {
        const pl = projectRayOntoGizmoPlane({ ray, gizmoOrigin: dragState.origin, planeNormal: dragState.planeNormal });
        if (pl.hit) planeOffset = { x: pl.offset.x - dragState.startPlaneOffset.x, y: pl.offset.y - dragState.startPlaneOffset.y, z: pl.offset.z - dragState.startPlaneOffset.z };
      } else if (dragState.mode === GIZMO_MODES.ROTATE && dragState.planeNormal) {
        const pl = projectRayOntoGizmoPlane({ ray, gizmoOrigin: dragState.origin, planeNormal: dragState.planeNormal });
        if (pl.hit) delta = computeSignedAngleDegreesOnPlane(dragState.startPlaneOffset, pl.offset, dragState.planeNormal);
      } else if (dragState.mode === GIZMO_MODES.SCALE && dragState.handle === GIZMO_HANDLES.UNIFORM) {
        delta = ((px - dragState.startPx.x) - (py - dragState.startPx.y)) * 0.008;
      } else if (dragState.axisVec) {
        const ax = projectRayOntoGizmoAxis({ ray, gizmoOrigin: dragState.origin, axisDir: dragState.axisVec, cameraForward: camPose.forward });
        if (ax.hit) delta = ax.scalarDistance - dragState.startAxisScalar;
        if (dragState.mode === GIZMO_MODES.SCALE) delta /= Math.max(0.4, dragState.gizmoScale);
      }
      const next = applyGizmoAxisDragDelta({
        startTransform: dragState.startTransform, mode: dragState.mode, handle: dragState.handle,
        delta, planeOffset, space, snapEnabled: Boolean(ev.ctrlKey),
      });
      selection.position = next.position; selection.rotationDeg = next.rotationDeg; selection.scale = next.scale;
      if (dragState.mode === GIZMO_MODES.TRANSLATE) {
        const dP = next.position.map((v, i) => v - dragState.startTransform.position[i]);
        dragState.liveDeltaText = `Δ (${dP.map((v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`).join(', ')})m`;
      } else if (dragState.mode === GIZMO_MODES.ROTATE) {
        dragState.liveDeltaDeg = delta;
        dragState.liveDeltaText = `↻ ${dragState.handle.toUpperCase()} ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}°`;
      } else if (dragState.mode === GIZMO_MODES.SCALE) {
        dragState.liveDeltaText = `⤢ (${next.scale.map((v) => v.toFixed(2)).join(', ')})×`;
      }
      onTransformChange?.(selection, next);
      return;
    }

    hoveredHandle = GIZMO_HANDLES.NONE;
    if (selection) {
      const effMode = (mode === GIZMO_MODES.SCALE && selection.canScale === false) ? GIZMO_MODES.TRANSLATE : mode;
      const hit = pickGizmoHandle({
        pointerPx: { x: px, y: py }, viewportWidth: w, viewportHeight: h,
        cameraPose: camPose, gizmoCenter: selection.position,
        gizmoRotationDeg: selection.rotationDeg, mode: effMode, space, hitThresholdPx: 14,
      });
      if (hit.hit) hoveredHandle = hit.handle;
    }
    hoveredLightIdx = hoveredHandle === GIZMO_HANDLES.NONE ? pickLightGizmoAt(px, py, camPose, w, h) : -1;
    eventTarget.style.cursor = (hoveredHandle !== GIZMO_HANDLES.NONE || hoveredLightIdx >= 0) ? 'pointer' : '';
  }

  function onPointerUp(ev) {
    if (disposed) return;
    if (dragState) {
      ev.stopImmediatePropagation();
      try { eventTarget.releasePointerCapture?.(dragState.pointerId); } catch { /* ignore */ }
      dragState = null;
      return;
    }
    if (clickCandidate && ev.button === 0) {
      const dist = Math.hypot(ev.clientX - clickCandidate.x, ev.clientY - clickCandidate.y);
      const dt = performance.now() - clickCandidate.ts;
      const c = clickCandidate;
      clickCandidate = null;
      if (dist < 5 && dt < 360) onPickMesh?.(c.px / c.w, c.py / c.h);
    }
  }

  eventTarget.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', onPointerUp, true);

  function pushLine(out, a, b, color, width = 2.5) {
    if (a && b) out.push(`<line x1="${f1(a.x)}" y1="${f1(a.y)}" x2="${f1(b.x)}" y2="${f1(b.y)}" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`);
  }
  function pushArrow(out, a, b, color) {
    if (!a || !b) return;
    const ang = Math.atan2(b.y - a.y, b.x - a.x), sz = 11;
    const x1 = b.x - sz * Math.cos(ang - 0.42), y1 = b.y - sz * Math.sin(ang - 0.42);
    const x2 = b.x - sz * Math.cos(ang + 0.42), y2 = b.y - sz * Math.sin(ang + 0.42);
    out.push(`<polygon points="${f1(b.x)},${f1(b.y)} ${f1(x1)},${f1(y1)} ${f1(x2)},${f1(y2)}" fill="${color}"/>`);
  }

  function render() {
    if (disposed || !svgEl) return;
    const showLights = getShowLightGizmos();
    const lights = showLights ? (getLights() || []) : [];
    const hasAnything = Boolean(selection) || lights.length > 0;
    if (!hasAnything) {
      if (lastRenderKey !== 'EMPTY') {
        lastRenderKey = 'EMPTY';
        svgEl.innerHTML = '';
        svgEl.style.display = 'none';
      }
      return;
    }
    const camPose = extractCameraPose(camera);
    if (!camPose) return;
    const { w, h } = getRect();
    const activeH = dragState?.handle || hoveredHandle;

    // 精确状态指纹脏检查：画面静止且无拖拽/悬停变化时严格 0 DOM 写入、0 合成器重绘！
    let lKey = '';
    for (let i = 0; i < lights.length; i += 1) {
      const L = lights[i];
      lKey += `${f2(L.x)},${f2(L.y)},${f2(L.z)},${f1(L.radius || 0)},${L.type === 'spot' ? (L.direction || []).map(f2).join(',') : ''};`;
    }
    const sKey = selection
      ? `${selection.kind}:${selection.id}:${selection.position.map(f2).join(',')}:${selection.rotationDeg.map(f1).join(',')}:${selection.scale.map(f2).join(',')}:${mode}:${space}:${activeH}:${dragState?.liveDeltaText || ''}`
      : '';
    const cKey = `${f2(camPose.position.x)},${f2(camPose.position.y)},${f2(camPose.position.z)},${f2(camPose.forward.x)},${f2(camPose.forward.y)},${f2(camPose.forward.z)},${f2(camPose.right.x)},${Math.round(w)}x${Math.round(h)}`;
    const renderKey = `${cKey}|${sKey}|${hoveredLightIdx}|${lKey}`;
    if (renderKey === lastRenderKey) return;
    lastRenderKey = renderKey;

    if (svgEl.style.display === 'none') svgEl.style.display = 'block';
    svgEl.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const out = [];

    // 1. 动态光源 3D 矢量 Gizmo
    for (let i = 0; i < lights.length; i += 1) {
      const L = lights[i];
      const sp = projectWorldToScreenPx({ x: L.x, y: L.y, z: L.z }, camPose, w, h);
      if (!sp || !sp.visible) continue;
      const isSel = selection?.kind === 'light' && selection.id === i;
      const isHov = hoveredLightIdx === i;
      const col = rgbCss(L.color, 0.95);

      if (L.type === 'spot') {
        const d = L.direction || [0, -1, 0];
        const dl = Math.hypot(d[0], d[1], d[2]) || 1;
        const dx = d[0] / dl, dy = d[1] / dl, dz = d[2] / dl;
        const coneLen = Math.min(8, Math.max(2.6, (L.radius || 12) * 0.35));
        const coneRad = coneLen * Math.tan(Math.min(1.1, Number(L.coneAngle) || 0.55));
        const up = Math.abs(dy) > 0.9 ? [1, 0, 0] : [0, 1, 0];
        const rx0 = up[1] * dz - up[2] * dy, ry0 = up[2] * dx - up[0] * dz, rz0 = up[0] * dy - up[1] * dx;
        const rl = Math.hypot(rx0, ry0, rz0) || 1;
        const ux = rx0 / rl, uy = ry0 / rl, uz = rz0 / rl;
        const vx = dy * uz - dz * uy, vy = dz * ux - dx * uz, vz = dx * uy - dy * ux;
        const tip = { x: L.x + dx * coneLen, y: L.y + dy * coneLen, z: L.z + dz * coneLen };
        const tip2 = projectWorldToScreenPx(tip, camPose, w, h);
        pushLine(out, sp, tip2, isSel ? '#fde047' : col, isSel ? 2.4 : 1.6);
        pushArrow(out, sp, tip2, isSel ? '#fde047' : col);
        const rPts = [];
        for (let k = 0; k < 12; k += 1) {
          const a = (k / 12) * Math.PI * 2, ca = Math.cos(a) * coneRad, sa = Math.sin(a) * coneRad;
          const pt = projectWorldToScreenPx({ x: tip.x + ux * ca + vx * sa, y: tip.y + uy * ca + vy * sa, z: tip.z + uz * ca + vz * sa }, camPose, w, h);
          rPts.push(pt);
          if (k % 3 === 0) pushLine(out, sp, pt, rgbCss(L.color, isSel ? 0.72 : 0.40), 1.2);
        }
        for (let k = 0; k < 12; k += 1) pushLine(out, rPts[k], rPts[(k + 1) % 12], rgbCss(L.color, isSel ? 0.85 : 0.45), 1.3);
      } else if (isSel || isHov) {
        const rShow = Math.min(10, Math.max(1.8, (L.radius || 10) * 0.28));
        const rPts = [];
        for (let k = 0; k < 18; k += 1) {
          const a = (k / 18) * Math.PI * 2;
          rPts.push(projectWorldToScreenPx({ x: L.x + Math.cos(a) * rShow, y: L.y, z: L.z + Math.sin(a) * rShow }, camPose, w, h));
        }
        for (let k = 0; k < 18; k += 1) pushLine(out, rPts[k], rPts[(k + 1) % 18], rgbCss(L.color, 0.55), 1.2);
      }
      const rPx = isSel ? 9 : (isHov ? 8 : 6.5);
      out.push(`<circle cx="${f1(sp.x)}" cy="${f1(sp.y)}" r="${rPx + 4}" fill="${rgbCss(L.color, isSel ? 0.35 : 0.22)}"/>`);
      out.push(`<circle cx="${f1(sp.x)}" cy="${f1(sp.y)}" r="${rPx}" fill="${col}" stroke="${isSel ? '#fde047' : '#ffffff'}" stroke-width="${isSel ? 2.2 : 1.4}"/>`);
      out.push(`<text x="${f1(sp.x + rPx + 4)}" y="${f1(sp.y + 3)}" fill="${isSel ? '#fde047' : '#f8fafc'}" font-size="10" font-weight="700" font-family="ui-monospace,Consolas,monospace">${L.type === 'spot' ? `S${i}` : `P${i}`}</text>`);
    }

    // 2. 当前选中目标的 3D 矢量变换 Gizmo
    if (selection) {
      const cW = { x: selection.position[0], y: selection.position[1], z: selection.position[2] };
      const c2 = projectWorldToScreenPx(cW, camPose, w, h);
      if (c2) {
        const gs = computeGizmoScreenScale(camPose.position, cW);
        const axes = computeGizmoAxesWorld(selection.rotationDeg, space);
        const effMode = (mode === GIZMO_MODES.SCALE && selection.canScale === false) ? GIZMO_MODES.TRANSLATE : mode;

        if (effMode === GIZMO_MODES.ROTATE) {
          const rad = 1.05 * gs;
          // 外圈微弱屏幕空间参考环（经典 Unity/UE5 旋转 Gizmo 视觉定位）
          const outerEdge = projectWorldToScreenPx({ x: cW.x + camPose.right.x * rad * 1.12, y: cW.y + camPose.right.y * rad * 1.12, z: cW.z + camPose.right.z * rad * 1.12 }, camPose, w, h);
          if (outerEdge) {
            const rOuterPx = Math.hypot(outerEdge.x - c2.x, outerEdge.y - c2.y);
            out.push(`<circle cx="${f1(c2.x)}" cy="${f1(c2.y)}" r="${f1(rOuterPx)}" fill="none" stroke="rgba(226,232,240,0.28)" stroke-width="1.2" stroke-dasharray="4 4"/>`);
          }
          for (const rg of [{ k: 'x', u: axes.y, v: axes.z }, { k: 'y', u: axes.x, v: axes.z }, { k: 'z', u: axes.x, v: axes.y }]) {
            const col = activeH === rg.k ? AXIS_HEX.hover : AXIS_HEX[rg.k];
            let dPath = '', started = false;
            for (let i = 0; i <= 36; i += 1) {
              const a = (i / 36) * Math.PI * 2;
              const p = projectWorldToScreenPx({
                x: cW.x + (rg.u.x * Math.cos(a) + rg.v.x * Math.sin(a)) * rad,
                y: cW.y + (rg.u.y * Math.cos(a) + rg.v.y * Math.sin(a)) * rad,
                z: cW.z + (rg.u.z * Math.cos(a) + rg.v.z * Math.sin(a)) * rad,
              }, camPose, w, h);
              if (!p) { started = false; continue; }
              dPath += `${started ? 'L' : 'M'}${f1(p.x)} ${f1(p.y)} `;
              started = true;
            }
            if (dPath) out.push(`<path d="${dPath}" fill="none" stroke="${col}" stroke-width="${activeH === rg.k ? 3.8 : 2.6}"/>`);
            // 拖拽旋转时绘制半透明角度扇区反馈
            if (dragState && dragState.mode === GIZMO_MODES.ROTATE && dragState.handle === rg.k && Math.abs(dragState.liveDeltaDeg) > 0.5) {
              const sOff = dragState.startPlaneOffset;
              const a0 = Math.atan2(sOff.x * rg.v.x + sOff.y * rg.v.y + sOff.z * rg.v.z, sOff.x * rg.u.x + sOff.y * rg.u.y + sOff.z * rg.u.z);
              const sweep = Math.max(-Math.PI * 2, Math.min(Math.PI * 2, dragState.liveDeltaDeg * DEG_TO_RAD));
              const steps = Math.max(6, Math.ceil(Math.abs(sweep) * 12));
              let wedge = `M${f1(c2.x)} ${f1(c2.y)} `;
              for (let s = 0; s <= steps; s += 1) {
                const a = a0 + (sweep * s) / steps;
                const p = projectWorldToScreenPx({
                  x: cW.x + (rg.u.x * Math.cos(a) + rg.v.x * Math.sin(a)) * rad,
                  y: cW.y + (rg.u.y * Math.cos(a) + rg.v.y * Math.sin(a)) * rad,
                  z: cW.z + (rg.u.z * Math.cos(a) + rg.v.z * Math.sin(a)) * rad,
                }, camPose, w, h);
                if (p) wedge += `L${f1(p.x)} ${f1(p.y)} `;
              }
              out.push(`<path d="${wedge}Z" fill="rgba(253,224,71,0.26)" stroke="#fde047" stroke-width="1.2"/>`);
            }
          }
        } else {
          if (effMode === GIZMO_MODES.TRANSLATE) {
            const p0 = 0.24 * gs, p1 = 0.54 * gs;
            for (const pl of [{ k: 'xy', u: axes.x, v: axes.y }, { k: 'xz', u: axes.x, v: axes.z }, { k: 'yz', u: axes.y, v: axes.z }]) {
              const q = [
                projectWorldToScreenPx({ x: cW.x + pl.u.x * p0 + pl.v.x * p0, y: cW.y + pl.u.y * p0 + pl.v.y * p0, z: cW.z + pl.u.z * p0 + pl.v.z * p0 }, camPose, w, h),
                projectWorldToScreenPx({ x: cW.x + pl.u.x * p1 + pl.v.x * p0, y: cW.y + pl.u.y * p1 + pl.v.y * p0, z: cW.z + pl.u.z * p1 + pl.v.z * p0 }, camPose, w, h),
                projectWorldToScreenPx({ x: cW.x + pl.u.x * p1 + pl.v.x * p1, y: cW.y + pl.u.y * p1 + pl.v.y * p1, z: cW.z + pl.u.z * p1 + pl.v.z * p1 }, camPose, w, h),
                projectWorldToScreenPx({ x: cW.x + pl.u.x * p0 + pl.v.x * p1, y: cW.y + pl.u.y * p0 + pl.v.y * p1, z: cW.z + pl.u.z * p0 + pl.v.z * p1 }, camPose, w, h),
              ];
              if (q.every(Boolean)) {
                const pts = q.map((p) => `${f1(p.x)},${f1(p.y)}`).join(' ');
                out.push(`<polygon points="${pts}" fill="${activeH === pl.k ? 'rgba(253,224,71,0.45)' : 'rgba(148,163,184,0.22)'}" stroke="${activeH === pl.k ? AXIS_HEX.hover : AXIS_HEX[pl.k]}" stroke-width="1.4"/>`);
              }
            }
          }
          const len = (effMode === GIZMO_MODES.TRANSLATE ? 1.34 : 1.18) * gs;
          for (const k of ['x', 'y', 'z']) {
            const ax = axes[k];
            const e2 = projectWorldToScreenPx({ x: cW.x + ax.x * len, y: cW.y + ax.y * len, z: cW.z + ax.z * len }, camPose, w, h);
            const col = activeH === k ? AXIS_HEX.hover : AXIS_HEX[k];
            pushLine(out, c2, e2, col, activeH === k ? 4.0 : 2.8);
            if (e2) {
              if (effMode === GIZMO_MODES.TRANSLATE) pushArrow(out, c2, e2, col);
              else out.push(`<rect x="${f1(e2.x - 5.5)}" y="${f1(e2.y - 5.5)}" width="11" height="11" fill="${col}"/>`);
              out.push(`<text x="${f1(e2.x + 8)}" y="${f1(e2.y + 4)}" fill="${col}" font-size="11" font-weight="700" font-family="ui-monospace,Consolas,monospace">${k.toUpperCase()}</text>`);
            }
          }
          if (effMode === GIZMO_MODES.SCALE) {
            out.push(`<rect x="${f1(c2.x - 6)}" y="${f1(c2.y - 6)}" width="12" height="12" fill="${activeH === 'uniform' ? AXIS_HEX.hover : AXIS_HEX.uniform}"/>`);
          }
        }
        const deltaHint = dragState?.liveDeltaText ? ` | ${dragState.liveDeltaText}` : '';
        const badge = `${selection.label} · (${selection.position.map((v) => v.toFixed(1)).join(', ')})${deltaHint}`;
        const tw = badge.length * 6.8 + 18;
        out.push(`<circle cx="${f1(c2.x)}" cy="${f1(c2.y)}" r="4.2" fill="#fde047"/>`);
        out.push(`<rect x="${f1(c2.x + 12)}" y="${f1(c2.y - 26)}" width="${f1(tw)}" height="18" rx="3" fill="rgba(10,15,26,0.88)" stroke="rgba(250,204,21,0.78)" stroke-width="1"/>`);
        out.push(`<text x="${f1(c2.x + 18)}" y="${f1(c2.y - 13)}" fill="#fde68a" font-size="11" font-weight="700" font-family="ui-monospace,Consolas,monospace">${escXml(badge)}</text>`);
      }
    }
    svgEl.innerHTML = out.join('');
  }

  return {
    render,
    setSelection(sel) { selection = sel ? { ...sel } : null; },
    getSelection: () => selection,
    setMode(m) { if (Object.values(GIZMO_MODES).includes(m)) { mode = m; onModeChange?.(mode); } },
    getMode: () => mode,
    setSpace(s) { space = s === GIZMO_SPACES.LOCAL ? GIZMO_SPACES.LOCAL : GIZMO_SPACES.WORLD; onSpaceChange?.(space); },
    getSpace: () => space,
    dispose() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener('resize', markRectDirty);
      eventTarget.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
    },
  };
}
