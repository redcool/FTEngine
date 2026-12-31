// FtSceneCameraFrustumOverlay.js — Unity SceneView 风格 3D 相机图标与真实 8 角点视锥体线框覆盖层（独立零件 · <=220L）。
// 零渲染器耦合：纯投影数学 + 2D Cohen-Sutherland 视口裁剪 + SVG 线框渲染 + 点击命中检测（防近平面超大坐标虚线引发 Skia 光栅卡顿）。

import { computeCameraFrustumCornersWorld } from '../foundation/render-pipeline/FtCameraStack.js';
import { clearDomChildren, createSvgEl } from './ui-core/FtSafeDom.js';
import { hexToRgbaCss, resolveGizmoCategoryStyle } from './FtGizmoSettingsStore.js';

const FRUSTUM_EDGES = Object.freeze([
  [0, 1], [1, 2], [2, 3], [3, 0], // near quad
  [4, 5], [5, 6], [6, 7], [7, 4], // far quad
  [0, 4], [1, 5], [2, 6], [3, 7], // side rays
]);

function mulClip(vp16, p) {
  const x = p[0], y = p[1], z = p[2];
  return [
    vp16[0] * x + vp16[4] * y + vp16[8] * z + vp16[12],
    vp16[1] * x + vp16[5] * y + vp16[9] * z + vp16[13],
    vp16[2] * x + vp16[6] * y + vp16[10] * z + vp16[14],
    vp16[3] * x + vp16[7] * y + vp16[11] * z + vp16[15],
  ];
}

function clipToScreen(c, width, height) {
  const invW = 1 / c[3];
  return [(c[0] * invW * 0.5 + 0.5) * width, (0.5 - c[1] * invW * 0.5) * height];
}

function clip2dSegmentToRect(x0, y0, x1, y1, minX, minY, maxX, maxY) {
  const code = (x, y) => (x < minX ? 1 : (x > maxX ? 2 : 0)) | (y < minY ? 4 : (y > maxY ? 8 : 0));
  let c0 = code(x0, y0), c1 = code(x1, y1);
  for (let i = 0; i < 8; i += 1) {
    if ((c0 | c1) === 0) return [[x0, y0], [x1, y1]];
    if ((c0 & c1) !== 0) return null;
    const cOut = c0 !== 0 ? c0 : c1;
    let x = x0, y = y0;
    if (cOut & 8) { x = x0 + ((x1 - x0) * (maxY - y0)) / (y1 - y0); y = maxY; }
    else if (cOut & 4) { x = x0 + ((x1 - x0) * (minY - y0)) / (y1 - y0); y = minY; }
    else if (cOut & 2) { y = y0 + ((y1 - y0) * (maxX - x0)) / (x1 - x0); x = maxX; }
    else if (cOut & 1) { y = y0 + ((y1 - y0) * (minX - x0)) / (x1 - x0); x = minX; }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (cOut === c0) { x0 = x; y0 = y; c0 = code(x0, y0); }
    else { x1 = x; y1 = y; c1 = code(x1, y1); }
  }
  return null;
}

function clipSegmentToScreen(cA, cB, width, height, minW = 0.05) {
  let a = cA, b = cB;
  if (a[3] < minW && b[3] < minW) return null;
  if (a[3] < minW) {
    const t = (minW - a[3]) / (b[3] - a[3]);
    a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, minW];
  } else if (b[3] < minW) {
    const t = (minW - b[3]) / (a[3] - b[3]);
    b = [b[0] + (a[0] - b[0]) * t, b[1] + (a[1] - b[1]) * t, b[2] + (a[2] - b[2]) * t, minW];
  }
  const pA = clipToScreen(a, width, height);
  const pB = clipToScreen(b, width, height);
  return clip2dSegmentToRect(pA[0], pA[1], pB[0], pB[1], -24, -24, width + 24, height + 24);
}

/** 纯函数：将指定相机实体及其视锥体（可选限制远近视觉长度）投影为 2D 线段与图标坐标，便于单测验证。 */
export function projectCameraFrustum2d(camera, sceneVp16, width, height, { visualFarMax = 65, visualNearMin = 3.2 } = {}) {
  if (!camera || !sceneVp16 || width <= 0 || height <= 0) return null;
  const visualFar = Math.min(Number(camera.far) || 65, visualFarMax);
  // 真实近裁面常为 0.1~0.25m，在大场景中会缩成相机图标下 1px 不可见；按视锥比例保底视觉近裁面（仍严格沿真实 FOV 射线共面）
  const rawNear = Math.max(0.05, Number(camera.near) || 0.25);
  const visualNear = Math.min(visualFar * 0.25, Math.max(rawNear, visualNearMin));
  const visualCam = { ...camera, near: visualNear, far: visualFar };
  const corners = computeCameraFrustumCornersWorld(visualCam);
  const clipCorners = corners.map((p) => mulClip(sceneVp16, p));
  const posClip = mulClip(sceneVp16, camera.position || [0, 0, 0]);
  const iconScreen = posClip[3] > 0.05 ? clipToScreen(posClip, width, height) : null;

  const segments = [];
  // 相机原点到近裁面 4 角连线（使视锥从机身自然张开至近裁平面）
  for (let i = 0; i < 4; i += 1) {
    const seg = clipSegmentToScreen(posClip, clipCorners[i], width, height);
    if (seg) segments.push({ a: seg[0], b: seg[1], kind: 'apex', isNear: false });
  }
  for (let i = 0; i < FRUSTUM_EDGES.length; i += 1) {
    const [ia, ib] = FRUSTUM_EDGES[i];
    const seg = clipSegmentToScreen(clipCorners[ia], clipCorners[ib], width, height);
    const kind = i < 4 ? 'near' : (i < 8 ? 'far' : 'side');
    if (seg) segments.push({ a: seg[0], b: seg[1], kind, isNear: i < 4 });
  }
  // 顶部「上方向」小三角标记（与 Unity 相机视锥顶角一致）
  const ntl = corners[0], ntr = corners[1], nbr = corners[2];
  const upVec = [ntr[0] - nbr[0], ntr[1] - nbr[1], ntr[2] - nbr[2]];
  const topMid = [
    (ntl[0] + ntr[0]) * 0.5 + upVec[0] * 0.32,
    (ntl[1] + ntr[1]) * 0.5 + upVec[1] * 0.32,
    (ntl[2] + ntr[2]) * 0.5 + upVec[2] * 0.32,
  ];
  const topClip = mulClip(sceneVp16, topMid);
  const upTriA = clipSegmentToScreen(clipCorners[0], topClip, width, height);
  const upTriB = clipSegmentToScreen(clipCorners[1], topClip, width, height);
  if (upTriA) segments.push({ a: upTriA[0], b: upTriA[1], kind: 'near', isNear: true });
  if (upTriB) segments.push({ a: upTriB[0], b: upTriB[1], kind: 'near', isNear: true });

  return { id: camera.id, name: camera.name || camera.id, iconScreen, segments };
}

/** 创建 SceneView 3D 相机视锥体 SVG 覆盖层。 */
export function createFtSceneCameraFrustumOverlay({
  container = typeof document !== 'undefined' ? document.body : null,
  visualFarMax = 65,
  visualNearMin = 3.2,
  hitRadiusPx = 22,
} = {}) {
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let svg = null;
  let visible = true;
  let lastIcons = [];
  let lastRenderKey = '';

  if (container && doc && typeof doc.createElementNS === 'function') {
    svg = createSvgEl('svg', { _doc: doc, 'data-ft-camera-frustum-overlay': '1' });
    svg.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:1100;overflow:hidden;';
    container.appendChild(svg);
  }

  function render({ cameras = [], selectedCameraId = null, sceneVp16 = null, width = 0, height = 0, gizmoSettings = null, themeAccent = '#72A6B9' } = {}) {
    lastIcons = [];
    if (!svg) return;
    const camStyle = gizmoSettings ? resolveGizmoCategoryStyle(gizmoSettings, 'camera', { themeAccent }) : null;
    if (!visible || (camStyle && !camStyle.visible) || !sceneVp16 || width <= 0 || height <= 0 || !cameras.length) {
      if (lastRenderKey !== '') { clearDomChildren(svg); lastRenderKey = ''; }
      return;
    }

    const drawList = [];
    const keyParts = [];
    for (const cam of cameras) {
      if (!cam || cam.enabled === false || cam.showFrustum === false) continue;
      const proj = projectCameraFrustum2d(cam, sceneVp16, width, height, { visualFarMax, visualNearMin });
      if (!proj) continue;
      const isSel = selectedCameraId != null && cam.id === selectedCameraId;
      let icon = null;
      if (proj.iconScreen) {
        const [ix, iy] = proj.iconScreen;
        if (ix >= -40 && ix <= width + 40 && iy >= -40 && iy <= height + 40) {
          lastIcons.push({ id: cam.id, x: ix, y: iy, camera: cam });
          icon = { ix, iy };
        }
      }
      const segKey = proj.segments.map((s) => `${s.a[0].toFixed(1)},${s.a[1].toFixed(1)},${s.b[0].toFixed(1)},${s.b[1].toFixed(1)},${s.kind}`).join(';');
      keyParts.push(`${cam.id}|${proj.name}|${isSel ? 1 : 0}|${icon ? `${icon.ix.toFixed(1)},${icon.iy.toFixed(1)}` : ''}|${segKey}`);
      drawList.push({ cam, proj, isSel, icon });
    }

    const styleKey = camStyle ? `${camStyle.colorHex}|${camStyle.lineOpacity}|${camStyle.lineWidthPx}|${camStyle.iconScale}|${camStyle.showLabels ? 1 : 0}` : '';
    const renderKey = `${keyParts.join('#')}@${styleKey}`;
    if (renderKey === lastRenderKey) return;
    lastRenderKey = renderKey;
    clearDomChildren(svg);
    if (!doc || typeof doc.createElementNS !== 'function') return;

    const elSvg = (tag, attrs, ...children) => createSvgEl(tag, { _doc: doc, ...attrs }, ...children);
    const frag = typeof doc.createDocumentFragment === 'function' ? doc.createDocumentFragment() : svg;
    const ws = camStyle ? camStyle.widthScale : 1;
    const isc = camStyle ? camStyle.iconScale : 1;
    const showLbl = !camStyle || camStyle.showLabels;
    for (const { cam, proj, isSel, icon } of drawList) {
      const baseHex = camStyle ? camStyle.colorHex : '#72A6B9';
      const op = camStyle ? camStyle.lineOpacity : 0.85;
      const stroke = isSel ? hexToRgbaCss(baseHex, Math.min(1, op * 1.15)) : hexToRgbaCss(baseHex, op * 0.56);
      const apexStroke = isSel ? hexToRgbaCss(baseHex, op * 0.85) : hexToRgbaCss(baseHex, op * 0.42);
      const nearStroke = isSel ? hexToRgbaCss('#C49B5C', Math.min(1, op * 1.2)) : hexToRgbaCss('#DED9CE', op * 0.92);
      const swNear = ((isSel ? 2.2 : 1.6) * ws).toFixed(2);
      const swFar = ((isSel ? 1.5 : 1.0) * ws).toFixed(2);
      const children = [];
      for (const seg of proj.segments) {
        const col = seg.isNear ? nearStroke : (seg.kind === 'apex' ? apexStroke : stroke);
        children.push(elSvg('line', {
          x1: seg.a[0].toFixed(1), y1: seg.a[1].toFixed(1),
          x2: seg.b[0].toFixed(1), y2: seg.b[1].toFixed(1),
          stroke: col, 'stroke-width': seg.isNear ? swNear : swFar,
        }));
      }
      if (icon) {
        const { ix, iy } = icon;
        const fill = isSel ? hexToRgbaCss(baseHex, 0.92) : 'rgba(23,25,28,0.88)';
        const stCol = isSel ? '#C49B5C' : '#DED9CE';
        const triFill = isSel ? baseHex : '#9A968D';
        const txt = isSel ? `${proj.name} [选中]` : proj.name;
        children.push(
          elSvg('rect', { x: (ix - 11 * isc).toFixed(1), y: (iy - 8 * isc).toFixed(1), width: (16 * isc).toFixed(1), height: (14 * isc).toFixed(1), rx: '3', fill, stroke: stCol, 'stroke-width': ((isSel ? 1.8 : 1.2) * ws).toFixed(2) }),
          elSvg('polygon', { points: `${(ix + 5 * isc).toFixed(1)},${(iy - 4 * isc).toFixed(1)} ${(ix + 12 * isc).toFixed(1)},${(iy - 7 * isc).toFixed(1)} ${(ix + 12 * isc).toFixed(1)},${(iy + 5 * isc).toFixed(1)} ${(ix + 5 * isc).toFixed(1)},${(iy + 2 * isc).toFixed(1)}`, fill: triFill, stroke: stCol, 'stroke-width': (1 * ws).toFixed(2) }),
        );
        if (showLbl) {
          children.push(elSvg('text', { x: ix.toFixed(1), y: (iy - 13 * isc).toFixed(1), 'text-anchor': 'middle', 'font-size': (11 * Math.max(0.8, isc)).toFixed(1), 'font-family': 'system-ui,sans-serif', 'font-weight': isSel ? '700' : '500', fill: isSel ? '#C49B5C' : '#DED9CE', stroke: 'rgba(17,18,20,0.9)', 'stroke-width': '3', 'paint-order': 'stroke' }, txt));
        }
      }
      const g = elSvg('g', { 'data-camera-id': cam.id }, children);
      if (g) frag.appendChild(g);
    }
    if (frag !== svg) svg.appendChild(frag);
  }

  /** 检测屏幕像素坐标是否点中任意相机图标（用于 SceneView 直接点选 MainCamera）。 */
  function pickCameraAt(px, py) {
    if (!visible) return null;
    let best = null;
    let bestDist = hitRadiusPx;
    for (const item of lastIcons) {
      const d = Math.hypot(item.x - px, item.y - py);
      if (d <= bestDist) { bestDist = d; best = item; }
    }
    return best ? best.camera : null;
  }

  function setVisible(flag) {
    visible = Boolean(flag);
    if (svg) svg.style.display = visible ? '' : 'none';
    if (!visible) lastIcons = [];
  }

  function dispose() {
    svg?.remove?.();
    svg = null;
    lastIcons = [];
  }

  return {
    render,
    pickCameraAt,
    setVisible,
    isVisible: () => visible,
    getLastIcons: () => lastIcons.slice(),
    dispose,
  };
}
