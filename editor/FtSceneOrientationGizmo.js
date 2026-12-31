// FtSceneOrientationGizmo.js — Unity/UE 对标右上角场景视角球、透视/正交切换与右上角一键收缩胶囊（100% FtUiTokens · 0 旧深蓝 · <=260L）。
// 展开态 (88×104px) 右上角内嵌 18×18 极简收缩小图标；收缩态 (28×28px) 呈现 3D 坐标轴 SVG + 投影柔点，持久化至 localStorage。

import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { clearDomChildren, createSvgEl } from './ui-core/FtSafeDom.js';

const STYLE_ELEMENT_ID = 'ft-scene-orientation-gizmo-style-v2';
export const ORIENTATION_GIZMO_COLLAPSED_KEY = 'ft.editor.orientationGizmoCollapsed';

export const SCENE_VIEW_FACES = Object.freeze([
  Object.freeze({ id: 'right',  label: 'X',  direction: [ 1,  0,  0], color: '#C95B50', positive: true }),
  Object.freeze({ id: 'left',   label: '-X', direction: [-1,  0,  0], color: '#7A3832', positive: false }),
  Object.freeze({ id: 'top',    label: 'Y',  direction: [ 0,  1,  0], color: '#5A9A78', positive: true }),
  Object.freeze({ id: 'bottom', label: '-Y', direction: [ 0, -1,  0], color: '#375E49', positive: false }),
  Object.freeze({ id: 'front',  label: 'Z',  direction: [ 0,  0,  1], color: '#5A8FA3', positive: true }),
  Object.freeze({ id: 'back',   label: '-Z', direction: [ 0,  0, -1], color: '#375B69', positive: false }),
]);

function ensureOrientationStyles(documentObject) {
  if (!documentObject || typeof documentObject.createElement !== 'function') return;
  injectFtUiTokens(documentObject);
  if (documentObject.getElementById?.(STYLE_ELEMENT_ID)) return;
  const styleElement = documentObject.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = [
    '.ft-orient-wrap{position:fixed;top:48px;right:12px;z-index:19300;width:88px;min-height:100px;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;gap:3px;padding:5px 5px 4px;border-radius:10px;background:var(--ft-surface,rgba(23,25,28,.92));border:1px solid var(--ft-border,rgba(222,217,206,.16));box-shadow:0 8px 22px rgba(0,0,0,.44);backdrop-filter:blur(10px);user-select:none;pointer-events:auto;transition:width .15s ease,min-height .15s ease,padding .15s ease,border-radius .15s ease;}',
    '.ft-orient-wrap.is-collapsed{width:28px;min-height:28px;height:28px;padding:0;border-radius:8px;justify-content:center;}',
    '.ft-orient-wrap.is-collapsed .ft-orient-svg,.ft-orient-wrap.is-collapsed .ft-orient-mode,.ft-orient-wrap.is-collapsed .ft-orient-collapse{display:none;}',
    '.ft-orient-wrap:not(.is-collapsed) .ft-orient-expand{display:none;}',
    '.ft-orient-collapse{position:absolute;top:3px;right:3px;width:18px;height:18px;padding:0;border-radius:4px;border:1px solid transparent;background:transparent;color:var(--ft-text-2,#9A968D);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;z-index:2;transition:background .12s,color .12s,border-color .12s;}',
    '.ft-orient-collapse:hover{background:var(--ft-bg-3,#24282D);border-color:var(--ft-border,rgba(222,217,206,.18));color:var(--ft-text-1,#DED9CE);}',
    '.ft-orient-expand{position:relative;width:28px;height:28px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--ft-text-1,#DED9CE);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;}',
    '.ft-orient-expand:hover{background:var(--ft-accent-bg,rgba(90,143,163,.22));color:var(--ft-accent-hi,#72A6B9);}',
    '.ft-orient-dot{position:absolute;right:3px;bottom:3px;width:6px;height:6px;border-radius:999px;background:var(--ft-accent-hi,#72A6B9);border:1px solid var(--ft-bg-0,#111214);}',
    '.ft-orient-dot.ortho{background:var(--ft-gold,#C49B5C);}',
    '.ft-orient-svg{width:76px;height:76px;display:block;overflow:visible;}',
    '.ft-orient-axis{cursor:pointer;}.ft-orient-axis:hover circle{stroke:var(--ft-gold,#C49B5C);stroke-width:2;}',
    '.ft-orient-mode{cursor:pointer;width:100%;height:20px;padding:0 4px;border-radius:5px;border:1px solid var(--ft-border-focus,rgba(90,143,163,.55));background:var(--ft-bg-2,#1D2024);color:var(--ft-accent-hi,#72A6B9);font:600 10.2px/18px ui-monospace,Consolas,monospace;text-align:center;transition:background .12s,color .12s,border-color .12s;}',
    '.ft-orient-mode:hover{background:var(--ft-accent-bg,rgba(90,143,163,.24));color:var(--ft-text-1,#DED9CE);}',
    '.ft-orient-mode.ortho{border-color:rgba(196,155,92,.62);color:var(--ft-gold,#C49B5C);background:var(--ft-gold-bg,rgba(196,155,92,.18));}',
    '@media (prefers-reduced-motion:reduce){.ft-orient-wrap,.ft-orient-collapse,.ft-orient-mode{transition:none;}}',
  ].join('\n');
  (documentObject.head || documentObject.documentElement)?.appendChild?.(styleElement);
}

/** 将世界方向投影到视角球局部 2D 画布（center=38, radius=27）。 */
export function projectAxisToOrientationGizmo(direction3, cameraBasis, centerPx = 38, radiusPx = 27) {
  const r = cameraBasis?.right || [1, 0, 0], u = cameraBasis?.up || [0, 1, 0], f = cameraBasis?.forward || [0, 0, -1];
  const g = (v, i, k) => (Array.isArray(v) ? v[i] : v[k]);
  const camX = direction3[0] * g(r, 0, 'x') + direction3[1] * g(r, 1, 'y') + direction3[2] * g(r, 2, 'z');
  const camY = direction3[0] * g(u, 0, 'x') + direction3[1] * g(u, 1, 'y') + direction3[2] * g(u, 2, 'z');
  const camDepth = -(direction3[0] * g(f, 0, 'x') + direction3[1] * g(f, 1, 'y') + direction3[2] * g(f, 2, 'z'));
  return { x: Number((centerPx + camX * radiusPx).toFixed(1)), y: Number((centerPx - camY * radiusPx).toFixed(1)), depth: Number(camDepth.toFixed(4)) };
}

function readPersistedCollapsed(win, fallback) {
  try {
    const raw = win?.localStorage?.getItem?.(ORIENTATION_GIZMO_COLLAPSED_KEY);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
  } catch (err) { console.debug?.('[FtSceneOrientationGizmo] storage read:', err?.message || err); }
  return Boolean(fallback);
}

/** 创建右上角 Unity/UE 风格视角球与透视/正交切换器（支持右上角 18×18 收缩至 28×28 胶囊、持久化与 4 轮 +0/+0）。 */
export function createFtSceneOrientationGizmo({
  container = typeof document !== 'undefined' ? document.body : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  initialOrthographic = false,
  initialCollapsed = null,
  persistCollapsed = true,
  onSnapView = null,
  onToggleProjection = null,
  onCollapsedChange = null,
} = {}) {
  let isOrthographic = Boolean(initialOrthographic);
  let collapsed = initialCollapsed !== null
    ? Boolean(initialCollapsed)
    : (persistCollapsed ? readPersistedCollapsed(windowObj, false) : false);
  let lastRenderKey = '';
  let lastCameraBasis = { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1] };
  let disposed = false;

  const documentObject = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let wrapperElement = null, svgElement = null, modeButton = null, collapseButton = null, expandButton = null, dotEl = null;

  function syncModeButton() {
    if (modeButton) {
      modeButton.classList?.toggle?.('ortho', isOrthographic);
      modeButton.textContent = isOrthographic ? '正交 Iso' : '透视 Persp';
      modeButton.title = isOrthographic ? '当前为正交投影，点击切回透视' : '当前为透视投影，点击切换正交';
    }
    if (dotEl) dotEl.classList?.toggle?.('ortho', isOrthographic);
    if (expandButton) expandButton.title = `展开相机视角小组件（当前：${isOrthographic ? '正交 Iso' : '透视 Persp'}）`;
  }

  function syncCollapsedUi() {
    if (!wrapperElement) return;
    wrapperElement.classList?.toggle?.('is-collapsed', collapsed);
    if (wrapperElement.dataset) wrapperElement.dataset.ftOrientCollapsed = collapsed ? '1' : '0';
  }

  function setCollapsed(flag, { notify = true, persist = persistCollapsed } = {}) {
    const next = Boolean(flag);
    collapsed = next;
    syncCollapsedUi();
    if (persist) {
      try { windowObj?.localStorage?.setItem?.(ORIENTATION_GIZMO_COLLAPSED_KEY, next ? '1' : '0'); }
      catch (err) { console.debug?.('[FtSceneOrientationGizmo] storage write:', err?.message || err); }
    }
    if (!collapsed) { lastRenderKey = ''; update(lastCameraBasis); }
    if (notify) onCollapsedChange?.(collapsed);
    return collapsed;
  }

  function toggleCollapsed() { return setCollapsed(!collapsed); }

  function setOrthographic(flag, { notify = true } = {}) {
    const next = Boolean(flag);
    if (next === isOrthographic) return isOrthographic;
    isOrthographic = next;
    syncModeButton();
    if (!collapsed) { lastRenderKey = ''; update(lastCameraBasis); }
    if (notify) onToggleProjection?.(isOrthographic);
    return isOrthographic;
  }

  function toggleProjection() { return setOrthographic(!isOrthographic, { notify: true }); }

  function snapToFace(faceId) {
    const face = SCENE_VIEW_FACES.find((item) => item.id === String(faceId));
    if (!face) return null;
    onSnapView?.({ face: face.id, label: face.label, direction: [...face.direction] });
    return face;
  }

  function update(cameraBasis) {
    if (disposed || !cameraBasis) return;
    lastCameraBasis = cameraBasis;
    if (!svgElement || collapsed) return;
    const right = cameraBasis.right || [1, 0, 0];
    const up = cameraBasis.up || [0, 1, 0];
    const forward = cameraBasis.forward || [0, 0, -1];
    const key = [
      (right[0] ?? right.x).toFixed(2), (right[1] ?? right.y).toFixed(2), (right[2] ?? right.z).toFixed(2),
      (up[0] ?? up.x).toFixed(2), (up[1] ?? up.y).toFixed(2), (up[2] ?? up.z).toFixed(2),
      (forward[0] ?? forward.x).toFixed(2), (forward[1] ?? forward.y).toFixed(2), (forward[2] ?? forward.z).toFixed(2),
      isOrthographic ? 'O' : 'P',
    ].join(',');
    if (key === lastRenderKey) return;
    lastRenderKey = key;

    const projected = SCENE_VIEW_FACES.map((face) => ({
      ...face, point: projectAxisToOrientationGizmo(face.direction, cameraBasis, 38, 27),
    })).sort((a, b) => a.point.depth - b.point.depth);

    clearDomChildren(svgElement);
    if (!documentObject || typeof documentObject.createElementNS !== 'function') return;
    const svg = (tag, attrs, ...children) => createSvgEl(tag, { _doc: documentObject, ...attrs }, ...children);
    const nodes = [
      svg('circle', { cx: 38, cy: 38, r: 33, fill: 'var(--ft-bg-0,#111214)', 'fill-opacity': 0.58, stroke: 'var(--ft-border,rgba(222,217,206,0.18))', 'stroke-width': 1 }),
    ];
    for (const item of projected) {
      if (item.positive) {
        nodes.push(svg('line', { x1: 38, y1: 38, x2: item.point.x, y2: item.point.y, stroke: item.color, 'stroke-width': 2.2, 'stroke-linecap': 'round' }));
      }
      nodes.push(svg(
        'g', { class: 'ft-orient-axis', 'data-face': item.id },
        svg('circle', { cx: item.point.x, cy: item.point.y, r: item.positive ? 8.5 : 5.2, fill: item.color, stroke: item.positive ? '#DED9CE' : 'rgba(222,217,206,0.38)', 'stroke-width': 1.1 }),
        item.positive ? svg('text', { x: item.point.x, y: (item.point.y + 3.4).toFixed(1), 'text-anchor': 'middle', fill: '#FFFFFF', 'font-size': 9.2, 'font-weight': 700, 'font-family': 'ui-monospace,Consolas,monospace' }, item.label) : null,
      ));
    }
    nodes.push(svg(
      'g', { class: 'ft-orient-axis', 'data-face': '__toggle_proj__' },
      svg('rect', { x: 31, y: 31, width: 14, height: 14, rx: 3, fill: isOrthographic ? 'var(--ft-gold,#C49B5C)' : 'var(--ft-accent,#5A8FA3)', stroke: 'var(--ft-bg-0,#111214)', 'stroke-width': 1.3 }),
    ));
    for (const n of nodes) if (n) svgElement.appendChild(n);
  }

  const onSvgClick = (event) => {
    const faceId = event.target?.closest?.('[data-face]')?.getAttribute?.('data-face');
    if (!faceId) return;
    if (faceId === '__toggle_proj__') toggleProjection();
    else snapToFace(faceId);
  };
  const onModeClick = () => toggleProjection();
  const onCollapseClick = (ev) => { ev?.stopPropagation?.(); setCollapsed(true); };
  const onExpandClick = (ev) => { ev?.stopPropagation?.(); setCollapsed(false); };

  if (documentObject && typeof documentObject.createElement === 'function' && container) {
    ensureOrientationStyles(documentObject);
    wrapperElement = documentObject.createElement('div');
    wrapperElement.className = 'ft-orient-wrap';
    wrapperElement.id = 'ft-scene-orientation-gizmo';

    collapseButton = documentObject.createElement('button');
    collapseButton.type = 'button';
    collapseButton.className = 'ft-orient-collapse';
    collapseButton.title = '收缩相机视角小组件';
    collapseButton.setAttribute?.('aria-label', '收缩相机视角小组件');
    collapseButton.setAttribute?.('data-action', 'collapse-orientation-gizmo');
    if (collapseButton.dataset) collapseButton.dataset.action = 'collapse-orientation-gizmo';
    const minIco = createFtIcon('minimize-2', { doc: documentObject, size: 12 });
    if (minIco) collapseButton.appendChild(minIco);
    collapseButton.addEventListener?.('click', onCollapseClick);

    expandButton = documentObject.createElement('button');
    expandButton.type = 'button';
    expandButton.className = 'ft-orient-expand';
    expandButton.setAttribute?.('aria-label', '展开相机视角小组件');
    expandButton.setAttribute?.('data-action', 'expand-orientation-gizmo');
    if (expandButton.dataset) expandButton.dataset.action = 'expand-orientation-gizmo';
    const axisIco = createFtIcon('axis-3d', { doc: documentObject, size: 14 });
    if (axisIco) expandButton.appendChild(axisIco);
    dotEl = documentObject.createElement('span');
    dotEl.className = 'ft-orient-dot';
    expandButton.appendChild(dotEl);
    expandButton.addEventListener?.('click', onExpandClick);

    svgElement = createSvgEl('svg', { _doc: documentObject, viewBox: '0 0 76 76', class: 'ft-orient-svg' });
    svgElement?.addEventListener?.('click', onSvgClick);

    modeButton = documentObject.createElement('button');
    modeButton.type = 'button';
    modeButton.className = 'ft-orient-mode';
    modeButton.addEventListener?.('click', onModeClick);

    wrapperElement.appendChild(collapseButton);
    wrapperElement.appendChild(expandButton);
    if (svgElement) wrapperElement.appendChild(svgElement);
    wrapperElement.appendChild(modeButton);
    container.appendChild(wrapperElement);
    syncModeButton();
    syncCollapsedUi();
    update(lastCameraBasis);
  }

  return {
    update, snapToFace, setOrthographic, toggleProjection,
    setCollapsed, toggleCollapsed, isCollapsed: () => collapsed,
    get isOrthographic() { return isOrthographic; },
    get element() { return wrapperElement; },
    dispose() {
      if (disposed) return;
      disposed = true;
      svgElement?.removeEventListener?.('click', onSvgClick);
      modeButton?.removeEventListener?.('click', onModeClick);
      collapseButton?.removeEventListener?.('click', onCollapseClick);
      expandButton?.removeEventListener?.('click', onExpandClick);
      if (wrapperElement?.remove) wrapperElement.remove();
      else wrapperElement?.parentNode?.removeChild?.(wrapperElement);
      wrapperElement = null; svgElement = null; modeButton = null; collapseButton = null; expandButton = null; dotEl = null;
    },
  };
}
