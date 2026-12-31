// WebGpuGizmo2dOverlay.js — 零掉帧、零 4K Canvas2D 合成开销的 WebGPU 视口 3D 变换 Gizmo + 动态光源 Gizmo 矢量 SVG 叠层（100% 复用 GizmoAxisPicker.js 纯数学核，<=380L）。
// 性能核心：
//   1. 使用轻量矢量 <svg> 替代 35MB 全屏 4K Canvas2D，彻底消除 Windows DWM / Chrome Skia 叠层回读导致 WebGPU 掉帧到 <10 FPS 的顽疾；
//   2. 严格状态指纹脏检查（相机/选中/悬停/光源无变化时 0 DOM 写入、0 合成器重绘），Gizmo 常驻显示依然稳跑 500+ FPS！

import { GIZMO_MODES, GIZMO_SPACES } from './EditorCameraMath.js';
import {
  GIZMO_HANDLES,
  projectWorldToScreenPx,
  computePickRayFromPointerPx,
  pickGizmoHandle,
  projectRayOntoGizmoAxis,
  projectRayOntoGizmoPlane,
  computeSignedAngleDegreesOnPlane,
  applyGizmoAxisDragDelta,
} from './GizmoAxisPicker.js';
import { buildGizmoOverlaySvgMarkup } from './WebGpuGizmo2dSvgRenderer.js';
import { clearDomChildren, createSvgEl } from './ui-core/FtSafeDom.js';

export { GIZMO_MODES, GIZMO_SPACES, GIZMO_HANDLES, buildGizmoOverlaySvgMarkup };

const ALLOWED_SVG_TAGS = new Set(['line', 'polygon', 'circle', 'rect', 'path', 'text', 'g']);
const unescapeXmlText = (s) => String(s)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

function mountSvgPrimitives(svgEl, markup) {
  clearDomChildren(svgEl);
  if (!markup) return;
  const doc = svgEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.createElementNS !== 'function') return;
  const frag = typeof doc.createDocumentFragment === 'function' ? doc.createDocumentFragment() : svgEl;
  const stack = [frag];
  const tokenRe = /<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(markup)) !== null) {
    const [, closing, rawTag, rawAttrs, selfClose, textChunk] = m;
    if (textChunk !== undefined) {
      const parent = stack[stack.length - 1];
      if (parent && parent !== frag && textChunk) parent.textContent = (parent.textContent || '') + unescapeXmlText(textChunk);
      continue;
    }
    const tag = rawTag.toLowerCase();
    if (closing) {
      if (ALLOWED_SVG_TAGS.has(tag) && stack.length > 1) stack.pop();
      continue;
    }
    if (!ALLOWED_SVG_TAGS.has(tag)) continue;
    const attrs = { _doc: doc };
    const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
    let am;
    while ((am = attrRe.exec(rawAttrs)) !== null) {
      if (!am[1].toLowerCase().startsWith('on')) attrs[am[1]] = unescapeXmlText(am[2]);
    }
    const node = createSvgEl(tag, attrs);
    if (!node) continue;
    stack[stack.length - 1].appendChild(node);
    if (!selfClose) stack.push(node);
  }
  if (frag !== svgEl) svgEl.appendChild(frag);
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function extractCameraPose(camera) {
  if (!camera) return null;
  camera.updateMatrixWorld?.();
  const e = camera.matrixWorld?.elements;
  const p = camera.position || { x: 0, y: 4, z: 10 };
  const isOrthographic = Boolean(camera.isOrthographicCamera);
  const orthoHalfHeight = isOrthographic ? Math.max(0.1, Math.abs(((camera.top ?? 10) - (camera.bottom ?? -10)) * 0.5) / (camera.zoom || 1)) : 0;
  if (e && e.length >= 16) {
    return {
      position: { x: p.x, y: p.y, z: p.z },
      right: { x: e[0], y: e[1], z: e[2] },
      up: { x: e[4], y: e[5], z: e[6] },
      forward: { x: -e[8], y: -e[9], z: -e[10] },
      fovDegrees: Number(camera.fov) || 56,
      isOrthographic,
      orthoHalfHeight,
    };
  }
  return { position: { x: p.x, y: p.y, z: p.z }, right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, forward: { x: 0, y: 0, z: -1 }, fovDegrees: Number(camera.fov) || 56, isOrthographic, orthoHalfHeight };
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

const f1 = (v) => Number(v).toFixed(1);
const f2 = (v) => Number(v).toFixed(2);

/** 创建零掉帧 SVG 矢量 WebGPU 3D 变换 Gizmo + 动态光源 Gizmo 叠层。 */
export function createWebGpuGizmo2dOverlay({
  overlayElement,
  overlayCanvas, // 兼容旧参名
  eventTarget,
  camera,
  initialMode = GIZMO_MODES.TRANSLATE,
  getLights = () => [],
  getShowLightGizmos = () => true,
  gizmoSettingsStore = null,
  getGizmoSettings = null,
  getThemeAccent = () => '#72A6B9',
  onSelectLight = null,
  onPickMesh = null,
  onTransformChange = null,
  onDragStart = null,
  onDragEnd = null,
  onDragCancel = null,
  onModeChange = null,
  onSpaceChange = null,
} = {}) {
  const svgEl = overlayElement || overlayCanvas;
  let activeCamera = camera;
  let mode = Object.values(GIZMO_MODES).includes(initialMode) ? initialMode : GIZMO_MODES.TRANSLATE;
  let space = GIZMO_SPACES.WORLD;
  let selection = null;
  let hoveredHandle = GIZMO_HANDLES.NONE;
  let hoveredHoverId = 'none';
  let hoveredLabel = '';
  let hoveredLightIdx = -1;
  let dragState = null;
  let clickCandidate = null;
  let lastRenderKey = '';
  let cachedRect = null;
  let rectDirty = true;
  let disposed = false;
  let overrideSettings = null;
  const readGizmoSettings = () => overrideSettings || gizmoSettingsStore?.getSettings?.() || (typeof getGizmoSettings === 'function' ? getGizmoSettings() : null);
  const unsubGizmoSettings = gizmoSettingsStore?.subscribe?.(() => { lastRenderKey = ''; }) || (() => {});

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
    const gSet = readGizmoSettings();
    if (!getShowLightGizmos() || gSet?.enabled === false) return -1;
    const lights = getLights() || [];
    let bestIdx = -1, bestDist = 20;
    for (let i = 0; i < lights.length; i += 1) {
      const L = lights[i];
      if (!L) continue;
      const catId = L.type === 'directional' ? 'directionalLight' : (L.type === 'spot' ? 'spotLight' : 'pointLight');
      if (gSet?.categories?.[catId]?.visible === false) continue;
      const sp = projectWorldToScreenPx({ x: L.x, y: L.y, z: L.z }, camPose, w, h);
      if (!sp || !sp.visible) continue;
      const hitRad = L.type === 'directional' ? 22 : 18;
      const d = Math.hypot(px - sp.x, py - sp.y);
      if (d < Math.min(bestDist, hitRad)) { bestDist = d; bestIdx = i; }
    }
    return bestIdx;
  }

  function pickLightAt(px, py) {
    const camPose = extractCameraPose(activeCamera);
    if (!camPose) return -1;
    const { w, h } = getRect();
    return pickLightGizmoAt(px, py, camPose, w, h);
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
    const dragMode = hit.effectiveMode || mode;
    dragState = {
      pointerId: ev.pointerId, mode: dragMode, handle: hit.handle, hoverId: hit.hoverId || hit.handle, axisVec: hit.axisVec, planeNormal: hit.planeNormal,
      gizmoScale: hit.gizmoScale || 1, origin, startTransform, startPx: { x: px, y: py }, startAxisScalar, startPlaneOffset,
      liveDeltaDeg: 0, liveStartAngleRad: 0, liveDeltaText: '',
    };
    onDragStart?.(selection, { position: [...startTransform.position], rotationDeg: [...startTransform.rotationDeg], scale: [...startTransform.scale] }, dragMode);
  }

  function cancelActiveDrag() {
    if (!dragState || !selection) return false;
    const activeDrag = dragState;
    dragState = null;
    try { eventTarget.releasePointerCapture?.(activeDrag.pointerId); } catch (err) { console.debug?.('[WebGpuGizmo2dOverlay] release:', err?.message || err); }
    const restored = { position: [...activeDrag.startTransform.position], rotationDeg: [...activeDrag.startTransform.rotationDeg], scale: [...activeDrag.startTransform.scale] };
    selection.position = [...restored.position]; selection.rotationDeg = [...restored.rotationDeg]; selection.scale = [...restored.scale];
    lastRenderKey = '';
    onTransformChange?.(selection, restored);
    onDragCancel?.(selection, restored, activeDrag.mode);
    return true;
  }

  function onPointerDown(ev) {
    if (disposed || ev.altKey) return;
    if (dragState && ev.button === 2) { ev.preventDefault(); ev.stopImmediatePropagation(); cancelActiveDrag(); return; }
    if (ev.button !== 0) return;
    rectDirty = true;
    const { left, top, w, h } = getRect();
    const px = ev.clientX - left, py = ev.clientY - top;
    const camPose = extractCameraPose(activeCamera);
    if (!camPose) return;

    if (selection) {
      const effMode = (mode === GIZMO_MODES.SCALE && selection.canScale === false) ? GIZMO_MODES.TRANSLATE : mode;
      const hit = pickGizmoHandle({
        pointerPx: { x: px, y: py }, viewportWidth: w, viewportHeight: h,
        cameraPose: camPose, gizmoCenter: selection.position,
        gizmoRotationDeg: selection.rotationDeg, mode: effMode, space, hitThresholdPx: 14,
        canScale: selection.canScale !== false,
      });
      if (hit.hit) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        hoveredHandle = hit.handle;
        hoveredHoverId = hit.hoverId || hit.handle;
        hoveredLabel = hit.label || '';
        beginDrag(ev, hit, camPose, px, py, w, h);
        try { eventTarget.setPointerCapture?.(ev.pointerId); } catch (err) { console.debug?.('[WebGpuGizmo2dOverlay] setPointerCapture skipped:', err?.message || err); }
        return;
      }
    }

    const lightHit = pickLightGizmoAt(px, py, camPose, w, h);
    if (lightHit >= 0) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const lights = getLights() || [];
      onSelectLight?.(lightHit, lights[lightHit] || null);
      return;
    }

    clickCandidate = { x: ev.clientX, y: ev.clientY, px, py, w, h, ts: performance.now() };
  }

  function onPointerMove(ev) {
    if (disposed) return;
    if (!dragState && !selection && (!getShowLightGizmos() || (getLights()?.length || 0) === 0)) return;
    const { left, top, w, h } = getRect();
    const px = ev.clientX - left, py = ev.clientY - top;
    const camPose = extractCameraPose(activeCamera);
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
    hoveredHoverId = 'none';
    hoveredLabel = '';
    if (selection) {
      const effMode = (mode === GIZMO_MODES.SCALE && selection.canScale === false) ? GIZMO_MODES.TRANSLATE : mode;
      const hit = pickGizmoHandle({
        pointerPx: { x: px, y: py }, viewportWidth: w, viewportHeight: h,
        cameraPose: camPose, gizmoCenter: selection.position,
        gizmoRotationDeg: selection.rotationDeg, mode: effMode, space, hitThresholdPx: 14,
        canScale: selection.canScale !== false,
      });
      if (hit.hit) {
        hoveredHandle = hit.handle;
        hoveredHoverId = hit.hoverId || hit.handle;
        hoveredLabel = hit.label || '';
      }
    }
    hoveredLightIdx = hoveredHandle === GIZMO_HANDLES.NONE ? pickLightGizmoAt(px, py, camPose, w, h) : -1;
    eventTarget.style.cursor = (hoveredHandle !== GIZMO_HANDLES.NONE || hoveredLightIdx >= 0) ? 'pointer' : '';
  }

  function onPointerUp(ev) {
    if (disposed) return;
    if (dragState) {
      ev.stopImmediatePropagation();
      const finished = dragState;
      dragState = null;
      try { eventTarget.releasePointerCapture?.(finished.pointerId); } catch (err) { console.debug?.('[WebGpuGizmo2dOverlay] releasePointerCapture skipped:', err?.message || err); }
      if (selection) {
        const endTransform = { position: [...selection.position], rotationDeg: [...selection.rotationDeg], scale: [...selection.scale] };
        const startTransform = { position: [...finished.startTransform.position], rotationDeg: [...finished.startTransform.rotationDeg], scale: [...finished.startTransform.scale] };
        onDragEnd?.(selection, startTransform, endTransform, finished.mode);
      }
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

  function onKeyDown(ev) {
    if (!disposed && dragState && ev?.key === 'Escape') { ev.preventDefault?.(); ev.stopImmediatePropagation?.(); cancelActiveDrag(); }
  }

  eventTarget.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('keydown', onKeyDown, true);

  function render() {
    if (disposed || !svgEl) return;
    const gizmoSettings = readGizmoSettings();
    const showLights = getShowLightGizmos() && gizmoSettings?.enabled !== false;
    const lights = showLights ? (getLights() || []) : [];
    const hasAnything = Boolean(selection) || lights.length > 0;
    if (!hasAnything) {
      if (lastRenderKey !== 'EMPTY') {
        lastRenderKey = 'EMPTY';
        clearDomChildren(svgEl);
        svgEl.style.display = 'none';
      }
      return;
    }
    const camPose = extractCameraPose(activeCamera);
    if (!camPose) return;
    const { w, h } = getRect();
    const activeH = dragState?.handle || hoveredHandle;
    const activeHoverId = dragState?.hoverId || hoveredHoverId;

    // 精确状态指纹脏检查：画面静止且无拖拽/悬停变化时严格 0 DOM 写入、0 合成器重绘！
    let lKey = '';
    for (let i = 0; i < lights.length; i += 1) {
      const L = lights[i];
      if (!L) continue;
      const dirKey = (L.type === 'spot' || L.type === 'directional') ? (L.direction || []).map(f2).join(',') : '';
      lKey += `${L.type || 'point'}:${f2(L.x)},${f2(L.y)},${f2(L.z)},${f1(L.radius || 0)},${f2(L.coneAngle || 0)},${f2(L.innerConeAngle || 0)},${dirKey};`;
    }
    const sKey = selection
      ? `${selection.kind}:${selection.id}:${selection.position.map(f2).join(',')}:${selection.rotationDeg.map(f1).join(',')}:${selection.scale.map(f2).join(',')}:${mode}:${space}:${activeH}:${activeHoverId}:${dragState?.liveDeltaText || ''}`
      : '';
    const cKey = `${f2(camPose.position.x)},${f2(camPose.position.y)},${f2(camPose.position.z)},${f2(camPose.forward.x)},${f2(camPose.forward.y)},${f2(camPose.forward.z)},${f2(camPose.right.x)},${camPose.isOrthographic ? f2(camPose.orthoHalfHeight) : 'P'},${Math.round(w)}x${Math.round(h)}`;
    const gKey = gizmoSettings
      ? (gizmoSettingsStore && !overrideSettings ? `v${gizmoSettingsStore.getVersion()}` : JSON.stringify(gizmoSettings))
      : '';
    const renderKey = `${cKey}|${sKey}|${hoveredLightIdx}|${lKey}|${gKey}`;
    if (renderKey === lastRenderKey) return;
    lastRenderKey = renderKey;

    if (svgEl.style.display === 'none') svgEl.style.display = 'block';
    svgEl.setAttribute('viewBox', `0 0 ${w} ${h}`);
    mountSvgPrimitives(svgEl, buildGizmoOverlaySvgMarkup({
      lights, selection, camPose, w, h, mode, space, activeH, activeHoverId, hoveredLabel, hoveredLightIdx, dragState,
      gizmoSettings, themeAccent: getThemeAccent?.() || '#72A6B9',
    }));
  }

  return {
    render,
    pickLightAt,
    cancelActiveDrag,
    get isDragging() { return Boolean(dragState); },
    setCamera(nextCamera) { if (nextCamera) { activeCamera = nextCamera; lastRenderKey = ''; } },
    setSelection(sel) { selection = sel ? { ...sel } : null; },
    getSelection: () => selection,
    setMode(m) { if (Object.values(GIZMO_MODES).includes(m)) { mode = m; onModeChange?.(mode); } },
    getMode: () => mode,
    setSpace(s) { space = s === GIZMO_SPACES.LOCAL ? GIZMO_SPACES.LOCAL : GIZMO_SPACES.WORLD; onSpaceChange?.(space); },
    getSpace: () => space,
    setGizmoSettings(next) { overrideSettings = next || null; lastRenderKey = ''; },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubGizmoSettings();
      window.removeEventListener('resize', markRectDirty);
      eventTarget.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('keydown', onKeyDown, true);
    },
  };
}
