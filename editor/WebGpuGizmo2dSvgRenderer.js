// WebGpuGizmo2dSvgRenderer.js — WebGPU 视口 3D 变换 Gizmo 与 Unity 对齐动态光源 SVG 矢量渲染原语（零 DOM 状态 · 消费 FtGizmoSettingsStore · <=380L）。
// 光源 Gizmo 全面对齐 Unity：平行光太阳图标 + 8 条平行射线与主箭头、点光 XY/YZ/XZ 三轴正交大圆 + 中心辐射符号、聚光内外双角锥 + 主轴箭头。

import { GIZMO_MODES } from './EditorCameraMath.js';
import { computeGizmoScreenScale, computeGizmoAxesWorld, projectWorldToScreenPx } from './GizmoAxisPicker.js';
import { UNIVERSAL_GIZMO_LAYOUT } from './UniversalGizmoMath.js';
import { hexToRgbaCss, resolveGizmoCategoryStyle } from './FtGizmoSettingsStore.js';

const DEG_TO_RAD = Math.PI / 180;
const AXIS_HEX = Object.freeze({ x: '#ef4444', y: '#22c55e', z: '#3b82f6', xy: '#60a5fa', xz: '#4ade80', yz: '#f87171', uniform: '#f8fafc', hover: '#fde047' });

const f1 = (v) => Number(v).toFixed(1);
const f2 = (v) => Number(v).toFixed(2);
const escXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function rgbCss(c = [1, 0.85, 0.45], alpha = 1) {
  const r = Math.round(Math.max(0, Math.min(1, c[0] ?? 1)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, c[1] ?? 0.85)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, c[2] ?? 0.45)) * 255);
  return `rgba(${r},${g},${b},${Math.max(0.02, Math.min(1, alpha)).toFixed(3)})`;
}

function resolveLightVisual(L, categoryId, gizmoSettings, themeAccent, fallbackRgb) {
  if (!gizmoSettings) {
    return {
      visible: true, useOriginalRgb: true, colorHex: null, opacity: 1, widthScale: 1, iconScale: 1, showLabels: true,
      rgba: (alpha) => rgbCss(L.color || fallbackRgb, alpha),
    };
  }
  const st = resolveGizmoCategoryStyle(gizmoSettings, categoryId, { originalColor: L.color || fallbackRgb, themeAccent });
  return {
    visible: st.visible, useOriginalRgb: false, colorHex: st.colorHex, opacity: st.lineOpacity,
    widthScale: st.widthScale, iconScale: st.iconScale, showLabels: st.showLabels,
    rgba: (alpha) => hexToRgbaCss(st.colorHex, Math.max(0.04, Math.min(1, alpha * st.lineOpacity))),
  };
}

function pushLine(out, a, b, color, width = 2.5, extra = '') {
  if (a && b) out.push(`<line x1="${f1(a.x)}" y1="${f1(a.y)}" x2="${f1(b.x)}" y2="${f1(b.y)}" stroke="${color}" stroke-width="${f2(width)}" stroke-linecap="round"${extra}/>`);
}

function pushArrow(out, a, b, color, sz = 11) {
  if (!a || !b) return;
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  const x1 = b.x - sz * Math.cos(ang - 0.42), y1 = b.y - sz * Math.sin(ang - 0.42);
  const x2 = b.x - sz * Math.cos(ang + 0.42), y2 = b.y - sz * Math.sin(ang + 0.42);
  out.push(`<polygon points="${f1(b.x)},${f1(b.y)} ${f1(x1)},${f1(y1)} ${f1(x2)},${f1(y2)}" fill="${color}"/>`);
}

function computeLightBasis(dir3 = [0, -1, 0]) {
  const dl = Math.hypot(dir3[0] || 0, dir3[1] || 0, dir3[2] || 0) || 1;
  const dx = (dir3[0] || 0) / dl, dy = (dir3[1] ?? -1) / dl, dz = (dir3[2] || 0) / dl;
  const up = Math.abs(dy) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const rx0 = up[1] * dz - up[2] * dy, ry0 = up[2] * dx - up[0] * dz, rz0 = up[0] * dy - up[1] * dx;
  const rl = Math.hypot(rx0, ry0, rz0) || 1;
  const ux = rx0 / rl, uy = ry0 / rl, uz = rz0 / rl;
  return { dx, dy, dz, ux, uy, uz, vx: dy * uz - dz * uy, vy: dz * ux - dx * uz, vz: dx * uy - dy * ux };
}

function pushProjectedCircle(out, { cx, cy, cz, u, v, radius, segs, camPose, w, h, stroke, width, dash = '', extra = '' }) {
  let dPath = '', started = false;
  for (let k = 0; k <= segs; k += 1) {
    const a = (k / segs) * Math.PI * 2, ca = Math.cos(a) * radius, sa = Math.sin(a) * radius;
    const p = projectWorldToScreenPx({ x: cx + u[0] * ca + v[0] * sa, y: cy + u[1] * ca + v[1] * sa, z: cz + u[2] * ca + v[2] * sa }, camPose, w, h);
    if (!p) { started = false; continue; }
    dPath += `${started ? 'L' : 'M'}${f1(p.x)} ${f1(p.y)} `;
    started = true;
  }
  if (dPath) out.push(`<path d="${dPath}" fill="none" stroke="${stroke}" stroke-width="${f2(width)}"${dash ? ` stroke-dasharray="${dash}"` : ''}${extra}/>`);
}

function renderDirectionalLightGizmo(out, { L, sp, i, isSel, isHov, camPose, w, h, vis }) {
  const { dx, dy, dz, ux, uy, uz, vx, vy, vz } = computeLightBasis(L.direction || [0.35, -0.82, -0.45]);
  const cW = { x: L.x, y: L.y, z: L.z };
  const gs = camPose.isOrthographic ? Math.max(0.5, Math.min(28, (camPose.orthoHalfHeight || 12) * 0.22)) : computeGizmoScreenScale(camPose.position, cW);
  const ringR = Math.max(0.45, (Number(L.ringRadius) || 0.56) * gs);
  const rayLen = Math.max(1.2, (Number(L.rayLength) || 2.25) * gs);
  const ws = vis.widthScale, isc = vis.iconScale;
  const col = isSel ? '#fde047' : vis.rgba(isHov ? 0.98 : 0.92);
  const rayCol = isSel ? hexToRgbaCss('#FDE047', 0.92 * vis.opacity) : vis.rgba(isHov ? 0.88 : 0.72);

  pushProjectedCircle(out, { cx: L.x, cy: L.y, cz: L.z, u: [ux, uy, uz], v: [vx, vy, vz], radius: ringR, segs: 20, camPose, w, h, stroke: rayCol, width: (isSel ? 1.8 : 1.3) * ws, extra: ' data-gizmo-light="directional" data-dir-ring="1"' });
  for (let k = 0; k < 8; k += 1) {
    const a = (k / 8) * Math.PI * 2, ca = Math.cos(a) * ringR, sa = Math.sin(a) * ringR;
    const ox = L.x + ux * ca + vx * sa, oy = L.y + uy * ca + vy * sa, oz = L.z + uz * ca + vz * sa;
    const p0 = projectWorldToScreenPx({ x: ox, y: oy, z: oz }, camPose, w, h);
    const p1 = projectWorldToScreenPx({ x: ox + dx * rayLen, y: oy + dy * rayLen, z: oz + dz * rayLen }, camPose, w, h);
    pushLine(out, p0, p1, rayCol, (isSel ? 1.7 : 1.25) * ws, ` data-gizmo-light="directional" data-dir-ray="${k}"`);
  }
  const mainTip = projectWorldToScreenPx({ x: L.x + dx * rayLen * 1.18, y: L.y + dy * rayLen * 1.18, z: L.z + dz * rayLen * 1.18 }, camPose, w, h);
  pushLine(out, sp, mainTip, col, (isSel ? 2.6 : 2.0) * ws, ' data-gizmo-light="directional" data-dir-main-ray="1"');
  pushArrow(out, sp, mainTip, col, (isSel ? 11 : 9.5) * isc);

  const rPx = (isSel ? 9 : (isHov ? 8 : 7)) * isc;
  out.push(`<circle cx="${f1(sp.x)}" cy="${f1(sp.y)}" r="${f1(rPx + 4 * isc)}" fill="${vis.rgba(isSel ? 0.34 : 0.20)}" data-gizmo-light="directional"/>`);
  out.push(`<circle cx="${f1(sp.x)}" cy="${f1(sp.y)}" r="${f1(rPx)}" fill="${col}" stroke="${isSel ? '#ffffff' : '#fef08a'}" stroke-width="${f2((isSel ? 2.0 : 1.4) * ws)}" data-gizmo-light="directional"/>`);
  for (let k = 0; k < 8; k += 1) {
    const a = (k / 8) * Math.PI * 2, s0 = rPx + 2.2 * isc, s1 = rPx + 5.4 * isc;
    out.push(`<line x1="${f1(sp.x + Math.cos(a) * s0)}" y1="${f1(sp.y + Math.sin(a) * s0)}" x2="${f1(sp.x + Math.cos(a) * s1)}" y2="${f1(sp.y + Math.sin(a) * s1)}" stroke="${col}" stroke-width="${f2(1.3 * ws)}" stroke-linecap="round"/>`);
  }
  if (vis.showLabels) {
    out.push(`<text x="${f1(sp.x + rPx + 7)}" y="${f1(sp.y + 3.5)}" fill="${isSel ? '#fde047' : '#fef9c3'}" font-size="${f1(10 * Math.max(0.8, isc))}" font-weight="700" font-family="ui-monospace,Consolas,monospace">${escXml(L.shortLabel || `D${i}`)}</text>`);
  }
}

function renderSpotLightGizmo(out, { L, sp, i, isSel, isHov, camPose, w, h, vis }) {
  const { dx, dy, dz, ux, uy, uz, vx, vy, vz } = computeLightBasis(L.direction || [0, -1, 0]);
  const coneLen = Math.min(8.5, Math.max(2.6, (L.radius || 12) * 0.35));
  const outerAng = Math.min(1.15, Math.max(0.12, Number(L.coneAngle) || 0.55));
  const innerAng = Math.min(outerAng * 0.92, Math.max(0.06, Number(L.innerConeAngle) || outerAng * 0.62));
  const outerRad = coneLen * Math.tan(outerAng), innerRad = coneLen * Math.tan(innerAng);
  const tip = { x: L.x + dx * coneLen, y: L.y + dy * coneLen, z: L.z + dz * coneLen };
  const tip2 = projectWorldToScreenPx(tip, camPose, w, h);
  const ws = vis.widthScale, isc = vis.iconScale;
  const col = vis.rgba(0.95), hiCol = isSel ? '#fde047' : col;

  pushLine(out, sp, tip2, hiCol, (isSel ? 2.4 : 1.7) * ws, ' data-gizmo-light="spot"');
  pushArrow(out, sp, tip2, hiCol, 10 * isc);
  pushProjectedCircle(out, { cx: tip.x, cy: tip.y, cz: tip.z, u: [ux, uy, uz], v: [vx, vy, vz], radius: outerRad, segs: 18, camPose, w, h, stroke: vis.rgba(isSel ? 0.92 : 0.56), width: (isSel ? 1.6 : 1.25) * ws, extra: ' data-gizmo-light="spot" data-spot-cone="outer"' });
  pushProjectedCircle(out, { cx: tip.x, cy: tip.y, cz: tip.z, u: [ux, uy, uz], v: [vx, vy, vz], radius: innerRad, segs: 16, camPose, w, h, stroke: vis.rgba(isSel ? 0.74 : 0.40), width: 1.1 * ws, dash: '3 3', extra: ' data-gizmo-light="spot" data-spot-cone="inner"' });
  for (let k = 0; k < 4; k += 1) {
    const a = (k / 4) * Math.PI * 2;
    const pOut = projectWorldToScreenPx({ x: tip.x + (ux * Math.cos(a) + vx * Math.sin(a)) * outerRad, y: tip.y + (uy * Math.cos(a) + vy * Math.sin(a)) * outerRad, z: tip.z + (uz * Math.cos(a) + vz * Math.sin(a)) * outerRad }, camPose, w, h);
    const pIn = projectWorldToScreenPx({ x: tip.x + (ux * Math.cos(a) + vx * Math.sin(a)) * innerRad, y: tip.y + (uy * Math.cos(a) + vy * Math.sin(a)) * innerRad, z: tip.z + (uz * Math.cos(a) + vz * Math.sin(a)) * innerRad }, camPose, w, h);
    pushLine(out, sp, pOut, vis.rgba(isSel ? 0.76 : 0.44), 1.2 * ws);
    pushLine(out, sp, pIn, vis.rgba(isSel ? 0.50 : 0.28), 1.0 * ws, ' stroke-dasharray="3 3"');
  }
  const rPx = (isSel ? 9 : (isHov ? 8 : 6.5)) * isc;
  out.push(`<circle cx="${f1(sp.x)}" cy="${f1(sp.y)}" r="${f1(rPx + 4 * isc)}" fill="${vis.rgba(isSel ? 0.35 : 0.22)}"/>`);
  out.push(`<circle cx="${f1(sp.x)}" cy="${f1(sp.y)}" r="${f1(rPx)}" fill="${col}" stroke="${isSel ? '#fde047' : '#ffffff'}" stroke-width="${f2((isSel ? 2.2 : 1.4) * ws)}"/>`);
  if (vis.showLabels) {
    out.push(`<text x="${f1(sp.x + rPx + 4)}" y="${f1(sp.y + 3)}" fill="${isSel ? '#fde047' : '#f8fafc'}" font-size="${f1(10 * Math.max(0.8, isc))}" font-weight="700" font-family="ui-monospace,Consolas,monospace">${escXml(L.shortLabel || `S${i}`)}</text>`);
  }
}

function renderPointLightGizmo(out, { L, sp, i, isSel, isHov, camPose, w, h, vis }) {
  const ws = vis.widthScale, isc = vis.iconScale;
  const col = vis.rgba(0.95);
  const rShow = Math.min(12, Math.max(1.8, (Number(L.radius) || 10) * 0.30));
  const ringAlpha = isSel ? 0.88 : (isHov ? 0.68 : 0.38);
  const ringW = (isSel ? 1.55 : (isHov ? 1.3 : 1.05)) * ws;
  const ringCol = isSel ? hexToRgbaCss('#FDE047', 0.88 * vis.opacity) : vis.rgba(ringAlpha);

  const rings = [
    { key: 'xz', u: [1, 0, 0], v: [0, 0, 1], dash: '' },
    { key: 'xy', u: [1, 0, 0], v: [0, 1, 0], dash: isSel ? '' : '4 3' },
    { key: 'yz', u: [0, 1, 0], v: [0, 0, 1], dash: isSel ? '' : '4 3' },
  ];
  for (const rg of rings) {
    pushProjectedCircle(out, {
      cx: L.x, cy: L.y, cz: L.z, u: rg.u, v: rg.v, radius: rShow, segs: 24, camPose, w, h,
      stroke: ringCol, width: ringW, dash: rg.dash, extra: ` data-gizmo-light="point" data-light-ring="${rg.key}"`,
    });
  }
  const rPx = (isSel ? 8.5 : (isHov ? 7.5 : 6.2)) * isc;
  out.push(`<circle cx="${f1(sp.x)}" cy="${f1(sp.y)}" r="${f1(rPx + 4 * isc)}" fill="${vis.rgba(isSel ? 0.34 : 0.20)}" data-gizmo-light="point"/>`);
  out.push(`<circle cx="${f1(sp.x)}" cy="${f1(sp.y)}" r="${f1(rPx)}" fill="${col}" stroke="${isSel ? '#fde047' : '#ffffff'}" stroke-width="${f2((isSel ? 2.1 : 1.35) * ws)}" data-gizmo-light="point" data-point-bulb="1"/>`);
  for (let k = 0; k < 6; k += 1) {
    const a = (k / 6) * Math.PI * 2;
    out.push(`<line x1="${f1(sp.x + Math.cos(a) * (rPx + 2 * isc))}" y1="${f1(sp.y + Math.sin(a) * (rPx + 2 * isc))}" x2="${f1(sp.x + Math.cos(a) * (rPx + 4.8 * isc))}" y2="${f1(sp.y + Math.sin(a) * (rPx + 4.8 * isc))}" stroke="${isSel ? '#fde047' : col}" stroke-width="${f2(1.15 * ws)}" stroke-linecap="round"/>`);
  }
  if (vis.showLabels) {
    out.push(`<text x="${f1(sp.x + rPx + 6)}" y="${f1(sp.y + 3)}" fill="${isSel ? '#fde047' : '#f8fafc'}" font-size="${f1(10 * Math.max(0.8, isc))}" font-weight="700" font-family="ui-monospace,Consolas,monospace">${escXml(L.shortLabel || `P${i}`)}</text>`);
  }
}

function renderLightGizmos(out, { lights, selection, hoveredLightIdx, camPose, w, h, gizmoSettings, themeAccent }) {
  if (gizmoSettings && gizmoSettings.enabled === false) return;
  const list = Array.isArray(lights) ? [...lights] : [];
  const hasDir = list.some((l) => l && l.type === 'directional');
  if (!hasDir && selection?.kind === 'directional_light' && Array.isArray(selection.position)) {
    const elev = Number(selection.elevationDeg ?? -(selection.rotationDeg?.[0] ?? -35)) * DEG_TO_RAD;
    const az = Number(selection.azimuthDeg ?? (selection.rotationDeg?.[1] ?? 35)) * DEG_TO_RAD;
    const dir = Array.isArray(selection.direction) ? selection.direction : [-Math.cos(elev) * Math.sin(az), -Math.sin(elev), -Math.cos(elev) * Math.cos(az)];
    list.push({ type: 'directional', x: selection.position[0], y: selection.position[1], z: selection.position[2], direction: dir, color: selection.color || [1, 0.9, 0.55], shortLabel: 'SUN', _syntheticSelected: true });
  }
  for (let i = 0; i < list.length; i += 1) {
    const L = list[i];
    if (!L) continue;
    const catId = L.type === 'directional' ? 'directionalLight' : (L.type === 'spot' ? 'spotLight' : 'pointLight');
    const vis = resolveLightVisual(L, catId, gizmoSettings, themeAccent, [1, 0.85, 0.45]);
    if (!vis.visible) continue;
    const sp = projectWorldToScreenPx({ x: L.x, y: L.y, z: L.z }, camPose, w, h);
    if (!sp || !sp.visible) continue;
    const isSel = Boolean(L._syntheticSelected) || (selection?.kind === 'light' && selection.id === i) || (L.type === 'directional' && selection?.kind === 'directional_light');
    const isHov = !L._syntheticSelected && hoveredLightIdx === i;
    if (L.type === 'directional') renderDirectionalLightGizmo(out, { L, sp, i, isSel, isHov, camPose, w, h, vis });
    else if (L.type === 'spot') renderSpotLightGizmo(out, { L, sp, i, isSel, isHov, camPose, w, h, vis });
    else renderPointLightGizmo(out, { L, sp, i, isSel, isHov, camPose, w, h, vis });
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
    const isArcActive = activeHoverId === `rotate_${rg.k}`, col = isArcActive ? AXIS_HEX.hover : AXIS_HEX[rg.k];
    let dPath = '', started = false;
    for (let s = 0; s <= lay.rotateArcSegments; s += 1) {
      const a = lay.rotateArcStartRad + (s / lay.rotateArcSegments) * (lay.rotateArcEndRad - lay.rotateArcStartRad);
      const p = projectWorldToScreenPx({ x: cW.x + (rg.u.x * Math.cos(a) + rg.v.x * Math.sin(a)) * arcRad, y: cW.y + (rg.u.y * Math.cos(a) + rg.v.y * Math.sin(a)) * arcRad, z: cW.z + (rg.u.z * Math.cos(a) + rg.v.z * Math.sin(a)) * arcRad }, camPose, w, h);
      if (!p) { started = false; continue; }
      dPath += `${started ? 'L' : 'M'}${f1(p.x)} ${f1(p.y)} `; started = true;
    }
    if (dPath) out.push(`<path d="${dPath}" fill="none" stroke="${col}" stroke-width="${isArcActive ? 4.2 : 2.6}" stroke-linecap="round"/>`);
  }
  const arrowLen = lay.translateArrowLength * gs, cubeLen = lay.scaleCubeRadius * gs;
  for (const k of ['x', 'y', 'z']) {
    const ax = axes[k], tip2 = projectWorldToScreenPx({ x: cW.x + ax.x * arrowLen, y: cW.y + ax.y * arrowLen, z: cW.z + ax.z * arrowLen }, camPose, w, h);
    const isTActive = activeHoverId === `translate_${k}`, tCol = isTActive ? AXIS_HEX.hover : AXIS_HEX[k];
    pushLine(out, c2, tip2, tCol, isTActive ? 4.0 : 2.8);
    if (tip2) pushArrow(out, c2, tip2, tCol);
    if (selection.canScale !== false) {
      const cube2 = projectWorldToScreenPx({ x: cW.x + ax.x * cubeLen, y: cW.y + ax.y * cubeLen, z: cW.z + ax.z * cubeLen }, camPose, w, h);
      const isSActive = activeHoverId === `scale_${k}`, sCol = isSActive ? AXIS_HEX.hover : AXIS_HEX[k];
      if (tip2 && cube2) pushLine(out, tip2, cube2, sCol, 1.3);
      if (cube2) {
        out.push(`<rect x="${f1(cube2.x - 4.8)}" y="${f1(cube2.y - 4.8)}" width="9.6" height="9.6" rx="1.5" fill="${sCol}" stroke="#111214" stroke-width="1.1"/>`);
        out.push(`<text x="${f1(cube2.x + 8)}" y="${f1(cube2.y + 4)}" fill="${sCol}" font-size="10.5" font-weight="700" font-family="ui-monospace,Consolas,monospace">${k.toUpperCase()}</text>`);
      }
    }
  }
  if (selection.canScale !== false) {
    out.push(`<rect x="${f1(c2.x - 5.5)}" y="${f1(c2.y - 5.5)}" width="11" height="11" rx="2" fill="${activeHoverId === 'scale_uniform' ? AXIS_HEX.hover : AXIS_HEX.uniform}" stroke="#111214" stroke-width="1.3"/>`);
  }
}

function renderRotateGizmo(out, { cW, c2, gs, axes, activeH, dragState, camPose, w, h }) {
  const rad = 1.05 * gs;
  const outerEdge = projectWorldToScreenPx({ x: cW.x + camPose.right.x * rad * 1.12, y: cW.y + camPose.right.y * rad * 1.12, z: cW.z + camPose.right.z * rad * 1.12 }, camPose, w, h);
  if (outerEdge) {
    const rOuterPx = Math.hypot(outerEdge.x - c2.x, outerEdge.y - c2.y);
    if (Number.isFinite(rOuterPx) && rOuterPx > 2 && rOuterPx <= Math.max(w, h) * 1.5) out.push(`<circle cx="${f1(c2.x)}" cy="${f1(c2.y)}" r="${f1(rOuterPx)}" fill="none" stroke="rgba(226,232,240,0.28)" stroke-width="1.2" stroke-dasharray="4 4"/>`);
  }
  for (const rg of [{ k: 'x', u: axes.y, v: axes.z }, { k: 'y', u: axes.x, v: axes.z }, { k: 'z', u: axes.x, v: axes.y }]) {
    const col = activeH === rg.k ? AXIS_HEX.hover : AXIS_HEX[rg.k];
    pushProjectedCircle(out, { cx: cW.x, cy: cW.y, cz: cW.z, u: [rg.u.x, rg.u.y, rg.u.z], v: [rg.v.x, rg.v.y, rg.v.z], radius: rad, segs: 36, camPose, w, h, stroke: col, width: activeH === rg.k ? 3.8 : 2.6 });
    if (dragState && dragState.mode === GIZMO_MODES.ROTATE && dragState.handle === rg.k && Math.abs(dragState.liveDeltaDeg) > 0.5) {
      const sOff = dragState.startPlaneOffset, a0 = Math.atan2(sOff.x * rg.v.x + sOff.y * rg.v.y + sOff.z * rg.v.z, sOff.x * rg.u.x + sOff.y * rg.u.y + sOff.z * rg.u.z);
      const sweep = Math.max(-Math.PI * 2, Math.min(Math.PI * 2, dragState.liveDeltaDeg * DEG_TO_RAD)), steps = Math.max(6, Math.ceil(Math.abs(sweep) * 12));
      let wedge = `M${f1(c2.x)} ${f1(c2.y)} `;
      for (let s = 0; s <= steps; s += 1) {
        const a = a0 + (sweep * s) / steps;
        const p = projectWorldToScreenPx({ x: cW.x + (rg.u.x * Math.cos(a) + rg.v.x * Math.sin(a)) * rad, y: cW.y + (rg.u.y * Math.cos(a) + rg.v.y * Math.sin(a)) * rad, z: cW.z + (rg.u.z * Math.cos(a) + rg.v.z * Math.sin(a)) * rad }, camPose, w, h);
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
      if (q.every(Boolean)) out.push(`<polygon points="${q.map((p) => `${f1(p.x)},${f1(p.y)}`).join(' ')}" fill="${activeH === pl.k ? 'rgba(253,224,71,0.45)' : 'rgba(148,163,184,0.22)'}" stroke="${activeH === pl.k ? AXIS_HEX.hover : AXIS_HEX[pl.k]}" stroke-width="1.4"/>`);
    }
  }
  const len = (effMode === GIZMO_MODES.TRANSLATE ? 1.34 : 1.18) * gs;
  for (const k of ['x', 'y', 'z']) {
    const ax = axes[k], e2 = projectWorldToScreenPx({ x: cW.x + ax.x * len, y: cW.y + ax.y * len, z: cW.z + ax.z * len }, camPose, w, h);
    const col = activeH === k ? AXIS_HEX.hover : AXIS_HEX[k];
    pushLine(out, c2, e2, col, activeH === k ? 4.0 : 2.8);
    if (e2) {
      if (effMode === GIZMO_MODES.TRANSLATE) pushArrow(out, c2, e2, col);
      else out.push(`<rect x="${f1(e2.x - 5.5)}" y="${f1(e2.y - 5.5)}" width="11" height="11" fill="${col}"/>`);
      out.push(`<text x="${f1(e2.x + 8)}" y="${f1(e2.y + 4)}" fill="${col}" font-size="11" font-weight="700" font-family="ui-monospace,Consolas,monospace">${k.toUpperCase()}</text>`);
    }
  }
  if (effMode === GIZMO_MODES.SCALE) out.push(`<rect x="${f1(c2.x - 6)}" y="${f1(c2.y - 6)}" width="12" height="12" fill="${activeH === 'uniform' ? AXIS_HEX.hover : AXIS_HEX.uniform}"/>`);
}

/** 生成当前帧完整 3D 变换 Gizmo + Unity 对齐动态光源 SVG 片段字符串（支持 gizmoSettings 实时过滤、透明、着色与缩放）。 */
export function buildGizmoOverlaySvgMarkup({
  lights, selection, camPose, w, h, mode, space, activeH, activeHoverId, hoveredLabel, hoveredLightIdx, dragState,
  gizmoSettings = null, themeAccent = '#72A6B9',
}) {
  const out = [];
  renderLightGizmos(out, { lights, selection, hoveredLightIdx, camPose, w, h, gizmoSettings, themeAccent });
  if (selection) {
    const cW = { x: selection.position[0], y: selection.position[1], z: selection.position[2] };
    const c2 = projectWorldToScreenPx(cW, camPose, w, h);
    if (c2) {
      const gs = camPose.isOrthographic ? Math.max(0.35, Math.min(35.0, (camPose.orthoHalfHeight || 12) * 0.22)) : computeGizmoScreenScale(camPose.position, cW);
      const axes = computeGizmoAxesWorld(selection.rotationDeg, space);
      const effMode = (mode === GIZMO_MODES.SCALE && selection.canScale === false) ? GIZMO_MODES.TRANSLATE : mode;
      if (effMode === GIZMO_MODES.UNIVERSAL) renderUniversalGizmo(out, { cW, c2, gs, axes, selection, activeHoverId, camPose, w, h });
      else if (effMode === GIZMO_MODES.ROTATE) renderRotateGizmo(out, { cW, c2, gs, axes, activeH, dragState, camPose, w, h });
      else renderTranslateOrScaleGizmo(out, { effMode, cW, c2, gs, axes, activeH, camPose, w, h });

      if (!gizmoSettings || (gizmoSettings.enabled !== false && gizmoSettings.showLabels !== false)) {
        const hoverHint = (!dragState && hoveredLabel) ? ` · [${hoveredLabel}]` : '';
        const deltaHint = dragState?.liveDeltaText ? ` | ${dragState.liveDeltaText}` : hoverHint;
        const badge = `${selection.label} · (${selection.position.map((v) => v.toFixed(1)).join(', ')})${deltaHint}`;
        const tw = badge.length * 6.8 + 18;
        out.push(`<circle cx="${f1(c2.x)}" cy="${f1(c2.y)}" r="4.2" fill="#C49B5C"/>`);
        out.push(`<rect x="${f1(c2.x + 12)}" y="${f1(c2.y - 26)}" width="${f1(tw)}" height="18" rx="3" fill="rgba(17,18,20,0.90)" stroke="rgba(196,155,92,0.72)" stroke-width="1"/>`);
        out.push(`<text x="${f1(c2.x + 18)}" y="${f1(c2.y - 13)}" fill="#DED9CE" font-size="11" font-weight="700" font-family="ui-monospace,Consolas,monospace">${escXml(badge)}</text>`);
      }
    }
  }
  return out.join('');
}
