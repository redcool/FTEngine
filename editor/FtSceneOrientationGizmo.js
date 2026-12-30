// FtSceneOrientationGizmo.js — 对标 Unity SceneView 右上角场景视角球与透视/正交切换控件（零 Three.js / 纯矢量 SVG 零掉帧 · <=235L）。
// 职责单一（KISS）：
//   - 实时同步相机旋转姿态绘制 X(红)/Y(绿)/Z(蓝) 正负六向轴球，严格状态指纹脏检查（静止 0 DOM 写入）；
//   - 点击任意轴一键对齐六向标准视角（右/左/顶/底/前/后）；点击中心方块或底部徽标一键切换「透视 Persp ↔ 正交 Iso」。

import { clearDomChildren, createSvgEl } from './ui-core/FtSafeDom.js';

const STYLE_ELEMENT_ID = 'ft-scene-orientation-gizmo-style';

export const SCENE_VIEW_FACES = Object.freeze([
  Object.freeze({ id: 'right',  label: 'X',  direction: [ 1,  0,  0], color: '#ef4444', positive: true }),
  Object.freeze({ id: 'left',   label: '-X', direction: [-1,  0,  0], color: '#991b1b', positive: false }),
  Object.freeze({ id: 'top',    label: 'Y',  direction: [ 0,  1,  0], color: '#22c55e', positive: true }),
  Object.freeze({ id: 'bottom', label: '-Y', direction: [ 0, -1,  0], color: '#166534', positive: false }),
  Object.freeze({ id: 'front',  label: 'Z',  direction: [ 0,  0,  1], color: '#3b82f6', positive: true }),
  Object.freeze({ id: 'back',   label: '-Z', direction: [ 0,  0, -1], color: '#1e3a8a', positive: false }),
]);

function ensureOrientationStyles(documentObject) {
  if (!documentObject || documentObject.getElementById(STYLE_ELEMENT_ID)) return;
  const styleElement = documentObject.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = `
.ft-orient-wrap{position:fixed;top:52px;right:12px;z-index:19300;width:86px;display:flex;flex-direction:column;align-items:center;gap:4px;padding:6px 5px 5px;border-radius:10px;background:rgba(9,15,28,0.82);border:1px solid rgba(148,163,184,0.3);backdrop-filter:blur(8px);user-select:none;pointer-events:auto;}
.ft-orient-svg{width:76px;height:76px;display:block;overflow:visible;}
.ft-orient-axis{cursor:pointer;}
.ft-orient-axis:hover circle{stroke:#fde047;stroke-width:2;}
.ft-orient-mode{cursor:pointer;width:100%;padding:2px 4px;border-radius:5px;border:1px solid rgba(56,189,248,0.42);background:rgba(15,23,42,0.92);color:#7dd3fc;font-family:ui-monospace,Consolas,monospace;font-size:10.3px;font-weight:600;text-align:center;}
.ft-orient-mode:hover{background:rgba(14,165,233,0.25);color:#fff;}
.ft-orient-mode.ortho{border-color:rgba(251,191,36,0.65);color:#fde68a;background:rgba(180,83,9,0.28);}
`;
  documentObject.head.appendChild(styleElement);
}

/** 将世界方向投影到视角球局部 2D 画布（center=38, radius=27）。 */
export function projectAxisToOrientationGizmo(direction3, cameraBasis, centerPx = 38, radiusPx = 27) {
  const right = cameraBasis?.right || [1, 0, 0];
  const up = cameraBasis?.up || [0, 1, 0];
  const forward = cameraBasis?.forward || [0, 0, -1];
  const rx = Array.isArray(right) ? right[0] : right.x;
  const ry = Array.isArray(right) ? right[1] : right.y;
  const rz = Array.isArray(right) ? right[2] : right.z;
  const ux = Array.isArray(up) ? up[0] : up.x;
  const uy = Array.isArray(up) ? up[1] : up.y;
  const uz = Array.isArray(up) ? up[2] : up.z;
  const fx = Array.isArray(forward) ? forward[0] : forward.x;
  const fy = Array.isArray(forward) ? forward[1] : forward.y;
  const fz = Array.isArray(forward) ? forward[2] : forward.z;

  const camX = direction3[0] * rx + direction3[1] * ry + direction3[2] * rz;
  const camY = direction3[0] * ux + direction3[1] * uy + direction3[2] * uz;
  const camDepth = -(direction3[0] * fx + direction3[1] * fy + direction3[2] * fz);
  return {
    x: Number((centerPx + camX * radiusPx).toFixed(1)),
    y: Number((centerPx - camY * radiusPx).toFixed(1)),
    depth: Number(camDepth.toFixed(4)),
  };
}

/** 创建右上角 Unity SceneView 风格视角球与透视/正交切换器（兼容 Node 无头单测）。 */
export function createFtSceneOrientationGizmo({
  container = typeof document !== 'undefined' ? document.body : null,
  initialOrthographic = false,
  onSnapView = null,
  onToggleProjection = null,
} = {}) {
  let isOrthographic = Boolean(initialOrthographic);
  let lastRenderKey = '';
  let lastCameraBasis = { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1] };
  let disposed = false;

  const documentObject = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let wrapperElement = null;
  let svgElement = null;
  let modeButton = null;

  function syncModeButton() {
    if (!modeButton) return;
    modeButton.classList.toggle('ortho', isOrthographic);
    modeButton.textContent = isOrthographic ? '正交 Iso' : '透视 Persp';
    modeButton.title = isOrthographic ? '当前为正交投影，点击切回透视' : '当前为透视投影，点击切换正交';
  }

  function setOrthographic(flag, { notify = true } = {}) {
    const next = Boolean(flag);
    if (next === isOrthographic) return isOrthographic;
    isOrthographic = next;
    syncModeButton();
    if (notify) onToggleProjection?.(isOrthographic);
    return isOrthographic;
  }

  function toggleProjection() {
    return setOrthographic(!isOrthographic, { notify: true });
  }

  function snapToFace(faceId) {
    const face = SCENE_VIEW_FACES.find((item) => item.id === String(faceId));
    if (!face) return null;
    onSnapView?.({ face: face.id, label: face.label, direction: [...face.direction] });
    return face;
  }

  function update(cameraBasis) {
    if (disposed || !cameraBasis) return;
    lastCameraBasis = cameraBasis;
    if (!svgElement) return;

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
      ...face,
      point: projectAxisToOrientationGizmo(face.direction, cameraBasis, 38, 27),
    })).sort((a, b) => a.point.depth - b.point.depth);

    clearDomChildren(svgElement);
    if (!documentObject || typeof documentObject.createElementNS !== 'function') return;
    const svg = (tag, attrs, ...children) => createSvgEl(tag, { _doc: documentObject, ...attrs }, ...children);
    const nodes = [
      svg('circle', { cx: 38, cy: 38, r: 34, fill: 'rgba(15,23,42,0.55)', stroke: 'rgba(148,163,184,0.22)', 'stroke-width': 1 }),
    ];
    for (const item of projected) {
      if (item.positive) {
        nodes.push(svg('line', {
          x1: 38, y1: 38, x2: item.point.x, y2: item.point.y,
          stroke: item.color, 'stroke-width': 2.2, 'stroke-linecap': 'round',
        }));
      }
      const radius = item.positive ? 8.5 : 5.2;
      nodes.push(svg(
        'g',
        { class: 'ft-orient-axis', 'data-face': item.id },
        svg('circle', {
          cx: item.point.x, cy: item.point.y, r: radius, fill: item.color,
          stroke: item.positive ? '#f8fafc' : 'rgba(226,232,240,0.45)', 'stroke-width': 1.1,
        }),
        item.positive
          ? svg('text', {
            x: item.point.x, y: (item.point.y + 3.4).toFixed(1), 'text-anchor': 'middle',
            fill: '#fff', 'font-size': 9.2, 'font-weight': 700, 'font-family': 'ui-monospace,Consolas,monospace',
          }, item.label)
          : null,
      ));
    }
    nodes.push(svg(
      'g',
      { class: 'ft-orient-axis', 'data-face': '__toggle_proj__' },
      svg('rect', {
        x: 31, y: 31, width: 14, height: 14, rx: 3,
        fill: isOrthographic ? '#f59e0b' : '#38bdf8', stroke: '#0f172a', 'stroke-width': 1.3,
      }),
    ));
    for (const n of nodes) { if (n) svgElement.appendChild(n); }
  }

  if (documentObject && typeof documentObject.createElement === 'function' && container) {
    ensureOrientationStyles(documentObject);
    wrapperElement = documentObject.createElement('div');
    wrapperElement.className = 'ft-orient-wrap';
    wrapperElement.id = 'ft-scene-orientation-gizmo';

    svgElement = createSvgEl('svg', { _doc: documentObject, viewBox: '0 0 76 76', class: 'ft-orient-svg' });
    svgElement?.addEventListener?.('click', (event) => {
      const group = event.target?.closest?.('[data-face]');
      const faceId = group?.getAttribute?.('data-face');
      if (!faceId) return;
      if (faceId === '__toggle_proj__') toggleProjection();
      else snapToFace(faceId);
    });

    modeButton = documentObject.createElement('button');
    modeButton.type = 'button';
    modeButton.className = 'ft-orient-mode';
    modeButton.addEventListener('click', () => toggleProjection());

    if (svgElement) wrapperElement.appendChild(svgElement);
    wrapperElement.appendChild(modeButton);
    container.appendChild(wrapperElement);
    syncModeButton();
    update(lastCameraBasis);
  }

  return {
    update,
    snapToFace,
    setOrthographic,
    toggleProjection,
    get isOrthographic() { return isOrthographic; },
    get element() { return wrapperElement; },
    dispose() {
      if (disposed) return;
      disposed = true;
      wrapperElement?.remove?.();
      wrapperElement = null;
      svgElement = null;
      modeButton = null;
    },
  };
}
