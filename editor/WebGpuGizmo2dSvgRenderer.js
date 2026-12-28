// WebGpuGizmo2dSvgRenderer.js — WebGPU 视口 3D 变换 Gizmo 与动态光源 SVG 矢量渲染原语（纯字符串生成，零 DOM 状态，<=260L）。

import { GIZMO_MODES } from './EditorCameraMath.js';
import { computeGizmoScreenScale, computeGizmoAxesWorld, projectWorldToScreenPx } from './GizmoAxisPicker.js';
import { UNIVERSAL_GIZMO_LAYOUT } from './UniversalGizmoMath.js';

const DEG_TO_RAD = Math.PI / 180;
const AXIS_HEX = Object.freeze({ x: '#ef4444', y: '#22c55e', z: '#3b82f6', xy: '#60a5fa', xz: '#4ade80', yz: '#f87171', uniform: '#f8fafc', hover: '#fde047' });

const f1 = (v) => Number(v).toFixed(1);
const escXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function rgbCss(c = [1, 0.8, 0.4], alpha = 1) {
  const r = Math.round(Math.max(0, Math.min(1, c[0] ?? 1)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, c[1] ?? 0.8)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, c[2] ?? 0.4)) * 255);
  return `rgba(${r},${g},${b},${alpha})`;
}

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

function renderLightGizmos(out, { lights, selection, hoveredLightIdx, camPose, w, h }) {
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
}

function renderUniversalGizmo(out, { cW, c2, gs, axes, selection, activeHoverId, camPose, w, h }) {
  const lay = UNIVERSAL_GIZMO_LAYOUT;
  const p0 = lay.planeInnerRadius * gs, p1 = lay.planeOuterRadius * gs;
  for (const pl of [{ k: 'xy', u: axes.x, v: axes.y }, { k: 'xz', u: axes.x, v: axes.z }, { k: 'yz', u: axes.y, v: axes.z }]) {
    const isPlActive = activeHoverId === `translate_${pl.k}`;
    const q = [
      projectWorldToScreenPx({ x: cW.x + pl.u.x * p0 + pl.v.x * p0, y: cW.y + pl.u.y * p0 + pl.v.y * p0, z: cW.z + pl.u.z * p0 + pl.v.z * p0 }, camPose, w, h),
      projectWorldToScreenPx({ x: cW.x + pl.u.x * p1 + pl.v.x * p0, y: cW.y + pl.u.y * p1 + pl.v.y * p0, z: cW.z + pl.u.z * p1 + pl.v.z * p0 }, camPose, w, h),
      projectWorldToScreenPx({ x: cW.x + pl.u.x * p1 + pl.v.x * p1, y: cW.y + pl.u.y * p1 + pl.v.y * p1, z: cW.z + pl.u.z * p1 + pl.v.z * p1 }, camPose, w, h),
      projectWorldToScreenPx({ x: cW.x + pl.u.x * p0 + pl.v.x * p1, y: cW.y + pl.u.y * p0 + pl.v.y * p1, z: cW.z + pl.u.z * p0 + pl.v.z * p1 }, camPose, w, h),
    ];
    if (q.every(Boolean)) {
      const pts = q.map((p) => `${f1(p.x)},${f1(p.y)}`).join(' ');
      out.push(`<polygon points="${pts}" fill="${isPlActive ? 'rgba(253,224,71,0.48)' : 'rgba(148,163,184,0.18)'}" stroke="${isPlActive ? AXIS_HEX.hover : AXIS_HEX[pl.k]}" stroke-width="1.3"/>`);
    }
  }
  const arcRad = lay.rotateArcRadius * gs;
  for (const rg of [{ k: 'x', u: axes.y, v: axes.z }, { k: 'y', u: axes.x, v: axes.z }, { k: 'z', u: axes.x, v: axes.y }]) {
    const isArcActive = activeHoverId === `rotate_${rg.k}`;
    const col = isArcActive ? AXIS_HEX.hover : AXIS_HEX[rg.k];
    let dPath = '', started = false;
    for (let s = 0; s <= lay.rotateArcSegments; s += 1) {
      const a = lay.rotateArcStartRad + (s / lay.rotateArcSegments) * (lay.rotateArcEndRad - lay.rotateArcStartRad);
      const p = projectWorldToScreenPx({
        x: cW.x + (rg.u.x * Math.cos(a) + rg.v.x * Math.sin(a)) * arcRad,
        y: cW.y + (rg.u.y * Math.cos(a) + rg.v.y * Math.sin(a)) * arcRad,
        z: cW.z + (rg.u.z * Math.cos(a) + rg.v.z * Math.sin(a)) * arcRad,
      }, camPose, w, h);
      if (!p) { started = false; continue; }
      dPath += `${started ? 'L' : 'M'}${f1(p.x)} ${f1(p.y)} `;
      started = true;
    }
    if (dPath) out.push(`<path d="${dPath}" fill="none" stroke="${col}" stroke-width="${isArcActive ? 4.2 : 2.6}" stroke-linecap="round"/>`);
  }
  const arrowLen = lay.translateArrowLength * gs;
  const cubeLen = lay.scaleCubeRadius * gs;
  for (const k of ['x', 'y', 'z']) {
    const ax = axes[k];
    const tip2 = projectWorldToScreenPx({ x: cW.x + ax.x * arrowLen, y: cW.y + ax.y * arrowLen, z: cW.z + ax.z * arrowLen }, camPose, w, h);
    const isTActive = activeHoverId === `translate_${k}`;
    const tCol = isTActive ? AXIS_HEX.hover : AXIS_HEX[k];
    pushLine(out, c2, tip2, tCol, isTActive ? 4.0 : 2.8);
    if (tip2) pushArrow(out, c2, tip2, tCol);
    if (selection.canScale !== false) {
      const cube2 = projectWorldToScreenPx({ x: cW.x + ax.x * cubeLen, y: cW.y + ax.y * cubeLen, z: cW.z + ax.z * cubeLen }, camPose, w, h);
      const isSActive = activeHoverId === `scale_${k}`;
      const sCol = isSActive ? AXIS_HEX.hover : AXIS_HEX[k];
      if (tip2 && cube2) pushLine(out, tip2, cube2, sCol, 1.3);
      if (cube2) {
        out.push(`<rect x="${f1(cube2.x - 4.8)}" y="${f1(cube2.y - 4.8)}" width="9.6" height="9.6" rx="1.5" fill="${sCol}" stroke="#0f172a" stroke-width="1.1"/>`);
        out.push(`<text x="${f1(cube2.x + 8)}" y="${f1(cube2.y + 4)}" fill="${sCol}" font-size="10.5" font-weight="700" font-family="ui-monospace,Consolas,monospace">${k.toUpperCase()}</text>`);
      }
    }
  }
  if (selection.canScale !== false) {
    const isUActive = activeHoverId === 'scale_uniform';
    out.push(`<rect x="${f1(c2.x - 5.5)}" y="${f1(c2.y - 5.5)}" width="11" height="11" rx="2" fill="${isUActive ? AXIS_HEX.hover : AXIS_HEX.uniform}" stroke="#0f172a" stroke-width="1.3"/>`);
  }
}

function renderRotateGizmo(out, { cW, c2, gs, axes, activeH, dragState, camPose, w, h }) {
  const rad = 1.05 * gs;
  const outerEdge = projectWorldToScreenPx({ x: cW.x + camPose.right.x * rad * 1.12, y: cW.y + camPose.right.y * rad * 1.12, z: cW.z + camPose.right.z * rad * 1.12 }, camPose, w, h);
  if (outerEdge) {
    const rOuterPx = Math.hypot(outerEdge.x - c2.x, outerEdge.y - c2.y);
    if (Number.isFinite(rOuterPx) && rOuterPx > 2 && rOuterPx <= Math.max(w, h) * 1.5) {
      out.push(`<circle cx="${f1(c2.x)}" cy="${f1(c2.y)}" r="${f1(rOuterPx)}" fill="none" stroke="rgba(226,232,240,0.28)" stroke-width="1.2" stroke-dasharray="4 4"/>`);
    }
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
}

function renderTranslateOrScaleGizmo(out, { effMode, cW, c2, gs, axes, activeH, camPose, w, h }) {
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

/** 生成当前帧完整 3D 变换 Gizmo + 动态光源 SVG 片段字符串。 */
export function buildGizmoOverlaySvgMarkup({
  lights, selection, camPose, w, h, mode, space, activeH, activeHoverId, hoveredLabel, hoveredLightIdx, dragState,
}) {
  const out = [];
  renderLightGizmos(out, { lights, selection, hoveredLightIdx, camPose, w, h });
  if (selection) {
    const cW = { x: selection.position[0], y: selection.position[1], z: selection.position[2] };
    const c2 = projectWorldToScreenPx(cW, camPose, w, h);
    if (c2) {
      const gs = camPose.isOrthographic
        ? Math.max(0.35, Math.min(35.0, (camPose.orthoHalfHeight || 12) * 0.22))
        : computeGizmoScreenScale(camPose.position, cW);
      const axes = computeGizmoAxesWorld(selection.rotationDeg, space);
      const effMode = (mode === GIZMO_MODES.SCALE && selection.canScale === false) ? GIZMO_MODES.TRANSLATE : mode;
      if (effMode === GIZMO_MODES.UNIVERSAL) renderUniversalGizmo(out, { cW, c2, gs, axes, selection, activeHoverId, camPose, w, h });
      else if (effMode === GIZMO_MODES.ROTATE) renderRotateGizmo(out, { cW, c2, gs, axes, activeH, dragState, camPose, w, h });
      else renderTranslateOrScaleGizmo(out, { effMode, cW, c2, gs, axes, activeH, camPose, w, h });

      const hoverHint = (!dragState && hoveredLabel) ? ` · [${hoveredLabel}]` : '';
      const deltaHint = dragState?.liveDeltaText ? ` | ${dragState.liveDeltaText}` : hoverHint;
      const badge = `${selection.label} · (${selection.position.map((v) => v.toFixed(1)).join(', ')})${deltaHint}`;
      const tw = badge.length * 6.8 + 18;
      out.push(`<circle cx="${f1(c2.x)}" cy="${f1(c2.y)}" r="4.2" fill="#fde047"/>`);
      out.push(`<rect x="${f1(c2.x + 12)}" y="${f1(c2.y - 26)}" width="${f1(tw)}" height="18" rx="3" fill="rgba(10,15,26,0.88)" stroke="rgba(250,204,21,0.78)" stroke-width="1"/>`);
      out.push(`<text x="${f1(c2.x + 18)}" y="${f1(c2.y - 13)}" fill="#fde68a" font-size="11" font-weight="700" font-family="ui-monospace,Consolas,monospace">${escXml(badge)}</text>`);
    }
  }
  return out.join('');
}
