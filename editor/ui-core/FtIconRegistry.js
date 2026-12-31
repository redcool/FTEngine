// FtIconRegistry.js — FTEditor 3.0 统一 16px / 1.5px stroke 线性 SVG 符号工厂（<=180L · 0 Emoji · 0 动态 HTML 拼接 · --release 0 B 物理剥离）。
// 纯 document.createElementNS 安全构造，兼容无完整 SVG DOM 的 Node 轻量单测环境。

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 标准 16×16 线性图标图元声明表（纯数据，支持按需扩展）。 */
export const FT_ICON_SPECS = Object.freeze({
  ft: [['path', { d: 'M2.5 3.5h11M2.5 8h6.5M2.5 3.5v9M10.5 3.5v9' }]],
  palette: [['path', { d: 'M8 2a6 6 0 100 12h1.2a1.4 1.4 0 001.1-2.3 1.4 1.4 0 011.1-2.3H12a2 2 0 002-2A5.4 5.4 0 008 2z' }], ['circle', { cx: '5.5', cy: '6.5', r: '0.8', fill: 'currentColor', stroke: 'none' }], ['circle', { cx: '8', cy: '5', r: '0.8', fill: 'currentColor', stroke: 'none' }], ['circle', { cx: '10.5', cy: '6.5', r: '0.8', fill: 'currentColor', stroke: 'none' }]],
  sun: [['circle', { cx: '8', cy: '8', r: '3' }], ['path', { d: 'M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1' }]],
  point: [['circle', { cx: '8', cy: '8', r: '2.4' }], ['path', { d: 'M8 2.2v1.8M8 12v1.8M2.2 8H4M12 8h1.8' }]],
  spot: [['path', { d: 'M8 2.5L3 11.5h10L8 2.5z' }], ['path', { d: 'M5.5 13.5h5' }]],
  volume: [['path', { d: 'M8 2l5.5 3v6L8 14 2.5 11V5L8 2z' }], ['path', { d: 'M2.5 5L8 8l5.5-3M8 8v6', 'stroke-dasharray': '1.8 1.8' }]],
  post: [['circle', { cx: '6.2', cy: '8', r: '3.6' }], ['circle', { cx: '9.8', cy: '8', r: '3.6' }]],
  camera: [['rect', { x: '1.8', y: '4.5', width: '8.6', height: '7', rx: '1.4' }], ['path', { d: 'M10.4 7l3.8-2v6l-3.8-2' }]],
  audio: [['path', { d: 'M2.5 6.2h2.6l3.4-2.8v9.2L5.1 9.8H2.5V6.2z' }], ['path', { d: 'M11.2 5.7a3.2 3.2 0 010 4.6M13 4a5.6 5.6 0 010 8' }]],
  mesh: [['path', { d: 'M8 2l5.2 3v6L8 14 2.8 11V5L8 2z' }], ['path', { d: 'M2.8 5L8 8l5.2-3M8 8v6' }]],
  prefab: [['path', { d: 'M8 1.8L14.2 8 8 14.2 1.8 8 8 1.8z' }], ['path', { d: 'M8 5.2L10.8 8 8 10.8 5.2 8 8 5.2z' }]],
  folder: [['path', { d: 'M2 4.2a1 1 0 011-1h3.2l1.4 1.6H13a1 1 0 011 1v6a1 1 0 01-1 1H3a1 1 0 01-1-1V4.2z' }]],
  search: [['circle', { cx: '7', cy: '7', r: '4.4' }], ['path', { d: 'M10.4 10.4L13.8 13.8' }]],
  eye: [['path', { d: 'M1.6 8s2.4-4 6.4-4 6.4 4 6.4 4-2.4 4-6.4 4-6.4-4-6.4-4z' }], ['circle', { cx: '8', cy: '8', r: '1.7' }]],
  'eye-off': [['path', { d: 'M2.2 2.2l11.6 11.6M6.4 4.3A6.5 6.5 0 018 4c4 0 6.4 4 6.4 4a10.4 10.4 0 01-2.2 2.6M4.2 5.7A10.2 10.2 0 001.6 8s2.4 4 6.4 4a6.4 6.4 0 002.1-.3' }]],
  lock: [['rect', { x: '3.5', y: '7.2', width: '9', height: '6.3', rx: '1.2' }], ['path', { d: 'M5.5 7.2V5.3a2.5 2.5 0 015 0v1.9' }]],
  unlock: [['rect', { x: '3.5', y: '7.5', width: '9', height: '6', rx: '1.2' }], ['path', { d: 'M5.5 7.5V5.4a2.5 2.5 0 014.6-1.3' }]],
  gear: [['circle', { cx: '8', cy: '8', r: '2.2' }], ['path', { d: 'M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1' }]],
  play: [['path', { d: 'M4.5 3.2l8.5 4.8-8.5 4.8V3.2z', fill: 'currentColor', stroke: 'none' }]],
  pause: [['rect', { x: '4', y: '3.2', width: '2.8', height: '9.6', rx: '0.6', fill: 'currentColor', stroke: 'none' }], ['rect', { x: '9.2', y: '3.2', width: '2.8', height: '9.6', rx: '0.6', fill: 'currentColor', stroke: 'none' }]],
  step: [['path', { d: 'M3.5 3.4l6.8 4.6-6.8 4.6V3.4z', fill: 'currentColor', stroke: 'none' }], ['rect', { x: '11', y: '3.4', width: '2', height: '9.2', rx: '0.5', fill: 'currentColor', stroke: 'none' }]],
  move: [['path', { d: 'M8 2v12M2 8h12M6 4l2-2 2 2M6 12l2 2 2-2M4 6L2 8l2 2M12 6l2 2-2 2' }]],
  rotate: [['path', { d: 'M13 8a5 5 0 10-1.5 3.6' }], ['path', { d: 'M13 4.5V8H9.5' }]],
  scale: [['path', { d: 'M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5l-4.2 4.2M2.5 13.5l4.2-4.2' }]],
  focus: [['circle', { cx: '8', cy: '8', r: '3.4' }], ['path', { d: 'M8 1.8v2.2M8 12v2.2M1.8 8H4M12 8h2.2' }]],
  edit: [['path', { d: 'M10.8 2.6l2.6 2.6-7.6 7.6H3.2v-2.6l7.6-7.6z' }]],
  trash: [['path', { d: 'M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5' }]],
  copy: [['rect', { x: '5.5', y: '5.5', width: '8', height: '8', rx: '1.2' }], ['path', { d: 'M10.5 5.5V3.7a1.2 1.2 0 00-1.2-1.2H3.7a1.2 1.2 0 00-1.2 1.2v5.6a1.2 1.2 0 001.2 1.2h1.8' }]],
  sidebar: [['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.4' }], ['path', { d: 'M6 2.5v11' }]],
  reload: [['path', { d: 'M13 8a5 5 0 11-1.3-3.4' }], ['path', { d: 'M13 2.6v2.8h-2.8' }]],
  help: [['circle', { cx: '8', cy: '8', r: '6' }], ['path', { d: 'M6.3 6.2a1.8 1.8 0 013.4.7c0 1.2-1.7 1.5-1.7 2.6' }], ['circle', { cx: '8', cy: '11.6', r: '0.6', fill: 'currentColor', stroke: 'none' }]],
  package: [['path', { d: 'M8 2l5.5 3v6L8 14 2.5 11V5L8 2z' }], ['path', { d: 'M5.2 3.5l5.5 3M2.5 5L8 8l5.5-3M8 8v6' }]],
  radio: [['circle', { cx: '8', cy: '8', r: '1.6' }], ['path', { d: 'M5.2 5.2a4 4 0 000 5.6M10.8 5.2a4 4 0 010 5.6M3.1 3.1a7 7 0 000 9.8M12.9 3.1a7 7 0 010 9.8' }]],
  drawer: [['rect', { x: '2', y: '3', width: '12', height: '10', rx: '1.4' }], ['path', { d: 'M2 8.8h12M6.2 10.9h3.6' }]],
  warn: [['path', { d: 'M8 2.2l6 10.8H2L8 2.2zM8 6.4v3' }], ['circle', { cx: '8', cy: '11.1', r: '0.6', fill: 'currentColor', stroke: 'none' }]],
  check: [['path', { d: 'M3.2 8.4l3.1 3.1 6.5-6.8' }]],
  close: [['path', { d: 'M4 4l8 8M12 4l-8 8' }]],
  plus: [['path', { d: 'M8 3v10M3 8h10' }]],
  sliders: [['path', { d: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11' }], ['circle', { cx: '5.5', cy: '4.5', r: '1.3', fill: 'currentColor' }], ['circle', { cx: '10.5', cy: '8', r: '1.3', fill: 'currentColor' }], ['circle', { cx: '6.5', cy: '11.5', r: '1.3', fill: 'currentColor' }]],
  spark: [['path', { d: 'M8 2v3.2M8 10.8V14M2 8h3.2M10.8 8H14M4 4l2 2M10 10l2 2M12 4l-2 2M6 10l-2 2' }]],
  filter: [['path', { d: 'M2.2 3.2h11.6L9.4 8.2v4.1l-2.8 1.2V8.2L2.2 3.2z' }]],
  save: [['path', { d: 'M3 2.5h8.2l2.3 2.3v8.7a1 1 0 01-1 1h-9a1 1 0 01-1-1v-10a1 1 0 011-1z' }], ['path', { d: 'M5 2.5v3.5h5.5V2.5M5 13.5V9.5h6v4' }]],
  refresh: [['path', { d: 'M13.2 8a5.2 5.2 0 11-1.5-3.7' }], ['path', { d: 'M13.2 2.4v2.9h-2.9' }]],
  undo: [['path', { d: 'M4.5 6.2H10a3.2 3.2 0 110 6.4H7.2' }], ['path', { d: 'M6.6 3.8L4.2 6.2l2.4 2.4' }]],
  redo: [['path', { d: 'M11.5 6.2H6a3.2 3.2 0 100 6.4h2.8' }], ['path', { d: 'M9.4 3.8l2.4 2.4-2.4 2.4' }]],
  stop: [['rect', { x: '3.8', y: '3.8', width: '8.4', height: '8.4', rx: '1.2', fill: 'currentColor', stroke: 'none' }]],
  command: [['path', { d: 'M5.5 5.5v5M10.5 5.5v5M5.5 5.5h5M5.5 10.5h5' }], ['circle', { cx: '4.1', cy: '4.1', r: '1.4' }], ['circle', { cx: '11.9', cy: '4.1', r: '1.4' }], ['circle', { cx: '4.1', cy: '11.9', r: '1.4' }], ['circle', { cx: '11.9', cy: '11.9', r: '1.4' }]],
  bug: [['rect', { x: '5.2', y: '5.4', width: '5.6', height: '7.4', rx: '2.8' }], ['path', { d: 'M6.3 5.4V4a1.7 1.7 0 013.4 0v1.4M2.8 7.5h2.4M10.8 7.5h2.4M2.8 10.5h2.4M10.8 10.5h2.4' }]],
  cube: [['path', { d: 'M8 2l5.2 3v6L8 14 2.8 11V5L8 2z' }], ['path', { d: 'M2.8 5L8 8l5.2-3M8 8v6' }]],
  box: [['rect', { x: '2.5', y: '3.2', width: '11', height: '9.6', rx: '1.4' }], ['path', { d: 'M2.5 6.4h11' }]],
  code: [['path', { d: 'M5.8 4.8L2.6 8l3.2 3.2M10.2 4.8L13.4 8l-3.2 3.2M8.8 3.6l-1.6 8.8' }]],
  layout: [['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.4' }], ['path', { d: 'M5.8 2.5v11M10.4 2.5v11' }]],
  keyboard: [['rect', { x: '1.8', y: '4', width: '12.4', height: '8', rx: '1.4' }], ['path', { d: 'M4.2 6.8h1.2M6.8 6.8h1.2M9.4 6.8h1.2M4.8 9.4h6.4' }]],
  sphere: [['circle', { cx: '8', cy: '8', r: '5.8' }], ['path', { d: 'M4.5 5.4a4.2 4.2 0 014.4-1.2' }]],
  history: [['path', { d: 'M2.8 8a5.2 5.2 0 101.4-3.6L2.5 6' }], ['path', { d: 'M2.5 3.1V6h2.9M8 5v3.2l2.1 1.4' }]],
  'chevron-right': [['path', { d: 'M6 3.5L10.5 8 6 12.5' }]],
  terminal: [['rect', { x: '2', y: '3', width: '12', height: '10', rx: '1.5' }], ['path', { d: 'M4.8 6.2L7 8 4.8 9.8M8.4 9.8h2.8' }]],
  'minimize-2': [['path', { d: 'M10 2.5V6h3.5M6 13.5V10H2.5M13.5 2.5L10 6M2.5 13.5L6 10' }]],
  'axis-3d': [['path', { d: 'M8 8V2.5M8 8l4.8 2.8M8 8l-4.8 2.8' }], ['circle', { cx: '8', cy: '2.5', r: '1.1', fill: 'currentColor', stroke: 'none' }], ['circle', { cx: '12.8', cy: '10.8', r: '1.1', fill: 'currentColor', stroke: 'none' }], ['circle', { cx: '3.2', cy: '10.8', r: '1.1', fill: 'currentColor', stroke: 'none' }]],
  gizmo: [['circle', { cx: '8', cy: '8', r: '5.5' }], ['path', { d: 'M8 2.5v11M2.5 8h11' }], ['circle', { cx: '8', cy: '8', r: '1.4', fill: 'currentColor', stroke: 'none' }]],
  bounds: [['path', { d: 'M2.5 5.5V2.5h3M13.5 5.5V2.5h-3M2.5 10.5v3h3M13.5 10.5v3h-3' }]],
  grid: [['rect', { x: '2.2', y: '2.2', width: '11.6', height: '11.6', rx: '1.2' }], ['path', { d: 'M2.2 6.1h11.6M2.2 9.9h11.6M6.1 2.2v11.6M9.9 2.2v11.6' }]],
});

const ENTITY_KIND_TO_ICON = Object.freeze({
  directional_light: 'sun',
  directional_light_missing: 'sun',
  light: 'spot',
  point_light: 'point',
  spot_light: 'spot',
  audio: 'audio',
  gi_volume: 'volume',
  postprocess: 'post',
  camera: 'camera',
  prefab: 'prefab',
  mesh: 'mesh',
});

/** 返回全部内置线性 SVG 图标名称清单。 */
export function listFtIconNames() {
  return Object.keys(FT_ICON_SPECS);
}

/** 根据实体类型解析对应 SVG 图标名。 */
export function resolveEntityIconName(kind, { isPrefab = false } = {}) {
  if (isPrefab) return 'prefab';
  return ENTITY_KIND_TO_ICON[String(kind || '').toLowerCase()] || 'mesh';
}

/** 纯 createElementNS 构造 16px / 1.5px stroke 线性 SVG 图标节点（无 SVG 能力的 Mock DOM 自动降级）。 */
export function createFtIcon(name, {
  doc = typeof document !== 'undefined' ? document : null,
  size = 15,
  strokeWidth = 1.5,
  className = '',
  color = '',
  title = '',
} = {}) {
  if (!doc) return null;
  const key = Object.prototype.hasOwnProperty.call(FT_ICON_SPECS, name) ? name : 'mesh';
  const primitives = FT_ICON_SPECS[key];
  const px = Math.max(10, Math.round(Number(size) || 15));

  if (typeof doc.createElementNS !== 'function') {
    const fallback = doc.createElement('span');
    fallback.className = className ? `ft-ico ${className}` : 'ft-ico';
    if (fallback.dataset) fallback.dataset.ftIcon = key;
    else fallback.setAttribute?.('data-ft-icon', key);
    if (title) fallback.title = String(title);
    if (color && fallback.style) fallback.style.color = color;
    return fallback;
  }

  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(px));
  svg.setAttribute('height', String(px));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(strokeWidth));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('data-ft-icon', key);
  if (className) svg.setAttribute('class', `ft-ico ${className}`);
  else svg.setAttribute('class', 'ft-ico');
  svg.style.display = 'inline-block';
  svg.style.flexShrink = '0';
  svg.style.verticalAlign = 'middle';
  if (color) svg.style.color = color;
  if (title) svg.setAttribute('title', String(title));

  for (let i = 0; i < primitives.length; i += 1) {
    const [tag, attrs] = primitives[i];
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    svg.appendChild(node);
  }
  return svg;
}
