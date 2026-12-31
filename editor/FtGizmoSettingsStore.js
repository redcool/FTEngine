// FtGizmoSettingsStore.js — 视口 Gizmos 显示/透明度/配色/8 类别独立覆色响应式 Store（直连 L0 FtGizmoSettingsSpec 唯一真源 · 零 DOM · <=150L · --release 0 B）。
// 对齐 DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001.md（$schema: "ft.editor.gizmo-settings/v1" · localStorage['ft.editor.gizmoSettings.v1']）。

import {
  FT_GIZMO_SETTINGS_SCHEMA,
  FT_GIZMO_CATEGORY_KEYS,
  FT_GIZMO_COLOR_MODES,
  FT_GIZMO_SETTINGS_LIMITS,
  createDefaultFtGizmoSettings,
  normalizeFtGizmoSettings,
  resolveFtGizmoCategoryStyle,
} from '../foundation/scene-graph/FtGizmoSettingsSpec.js';

export {
  FT_GIZMO_SETTINGS_SCHEMA,
  FT_GIZMO_CATEGORY_KEYS,
  FT_GIZMO_COLOR_MODES,
  FT_GIZMO_SETTINGS_LIMITS,
  createDefaultFtGizmoSettings,
  normalizeFtGizmoSettings,
  resolveFtGizmoCategoryStyle,
};

export const FT_GIZMO_SETTINGS_STORAGE_KEY = 'ft.editor.gizmoSettings.v1';

export const FT_GIZMO_CATEGORY_SPECS = Object.freeze([
  Object.freeze({ id: 'directionalLight', label: '平行光', icon: 'sun', defaultColor: '#D6A85E', defaultVisible: true }),
  Object.freeze({ id: 'pointLight', label: '点光源', icon: 'point', defaultColor: '#E2B46E', defaultVisible: true }),
  Object.freeze({ id: 'spotLight', label: '聚光灯', icon: 'spot', defaultColor: '#D8A25A', defaultVisible: true }),
  Object.freeze({ id: 'camera', label: '相机视锥', icon: 'camera', defaultColor: '#72A6B9', defaultVisible: true }),
  Object.freeze({ id: 'audio', label: '3D 声源范围', icon: 'audio', defaultColor: '#5A9478', defaultVisible: true }),
  Object.freeze({ id: 'giVolume', label: 'GI 探针体积', icon: 'volume', defaultColor: '#C49B5C', defaultVisible: true }),
  Object.freeze({ id: 'selectionBounds', label: '选中包围盒', icon: 'bounds', defaultColor: '#C49B5C', defaultVisible: true }),
  Object.freeze({ id: 'worldGrid', label: '世界参考网格', icon: 'grid', defaultColor: '#6D7A84', defaultVisible: true }),
]);

const SPEC_MAP = new Map(FT_GIZMO_CATEGORY_SPECS.map((s) => [s.id, s]));
const clamp = (v, lo, hi, fb) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : fb);

export function normalizeHexColor(raw, fallback = '#72A6B9') {
  const s = String(raw || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toUpperCase();
  return fallback;
}

export function hexToRgbaCss(hex, alpha = 1) {
  const h = normalizeHexColor(hex, '#72A6B9').slice(1);
  return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${clamp(alpha, 0, 1, 1).toFixed(3)})`;
}

function rgb01ToHexLocal(rgb, fallback = '#72A6B9') {
  if (!Array.isArray(rgb) || rgb.length < 3) return fallback;
  const toH = (v) => Math.max(0, Math.min(255, Math.round(clamp(v, 0, 1, 0) * 255))).toString(16).padStart(2, '0');
  return `#${toH(rgb[0])}${toH(rgb[1])}${toH(rgb[2])}`.toUpperCase();
}

function deepFreezeDefaults() {
  const base = createDefaultFtGizmoSettings();
  const frozenCats = {};
  for (const key of FT_GIZMO_CATEGORY_KEYS) frozenCats[key] = Object.freeze({ ...base.categories[key] });
  return Object.freeze({ ...base, categories: Object.freeze(frozenCats) });
}

export const DEFAULT_FT_GIZMO_SETTINGS = deepFreezeDefaults();

/** 委托 L0 resolveFtGizmoCategoryStyle 解析最终绘制样式，并补充 SVG/CSS 绘制所需的 rgba 辅助方法。 */
export function resolveGizmoCategoryStyle(settings, categoryId, { originalColor = null, themeAccent = '#72A6B9', alphaScale = 1.0 } = {}) {
  const spec = SPEC_MAP.get(categoryId) || { defaultColor: '#72A6B9', defaultVisible: true };
  let origHex = spec.defaultColor;
  if (typeof originalColor === 'string' && originalColor.startsWith('#')) origHex = normalizeHexColor(originalColor, spec.defaultColor);
  else if (Array.isArray(originalColor)) origHex = rgb01ToHexLocal(originalColor, spec.defaultColor);

  const st = resolveFtGizmoCategoryStyle(settings || DEFAULT_FT_GIZMO_SETTINGS, categoryId, origHex, normalizeHexColor(themeAccent, '#72A6B9'));
  const colorHex = normalizeHexColor(st.color, spec.defaultColor);
  const lineOpacity = Number(st.opacity.toFixed(2));
  return {
    visible: st.visible,
    colorHex,
    strokeCss: hexToRgbaCss(colorHex, clamp(lineOpacity * alphaScale, 0.04, 1.0, lineOpacity)),
    fillCss: (alpha = 0.25) => hexToRgbaCss(colorHex, clamp(lineOpacity * alpha, 0.02, 1.0, alpha)),
    lineOpacity,
    lineWidthPx: st.lineWidthPx,
    widthScale: st.lineWidthPx / 1.5,
    iconScale: st.iconScale,
    showLabels: st.showLabels,
    xrayThroughGeometry: st.xrayThroughGeometry,
  };
}

/** 创建 Gizmos 设置响应式 Store（直连 L0 normalizeFtGizmoSettings，支持 localStorage 持久化、订阅通知与重置）。 */
export function createFtGizmoSettingsStore({
  windowObj = typeof window !== 'undefined' ? window : null,
  storage = null,
  initialSettings = null,
  persist = true,
  storageKey = FT_GIZMO_SETTINGS_STORAGE_KEY,
} = {}) {
  const kv = storage || windowObj?.localStorage || null;
  let state = normalizeFtGizmoSettings(initialSettings);
  if (!initialSettings && persist && kv) {
    try { const saved = kv.getItem?.(storageKey); if (saved) state = normalizeFtGizmoSettings(JSON.parse(saved)); }
    catch (err) { console.debug?.('[FtGizmoSettingsStore] load:', err?.message || err); }
  }
  let version = 1;
  const listeners = new Set();

  function commit(patchOrFull, reason = 'update', baseState = state) {
    state = normalizeFtGizmoSettings(patchOrFull, baseState);
    version += 1;
    if (persist && kv) {
      try { kv.setItem?.(storageKey, JSON.stringify(state)); }
      catch (err) { console.debug?.('[FtGizmoSettingsStore] save:', err?.message || err); }
    }
    const snap = normalizeFtGizmoSettings(null, state);
    for (const fn of [...listeners]) {
      try { fn(snap, reason); } catch (err) { console.debug?.('[FtGizmoSettingsStore] listener:', err?.message || err); }
    }
    return snap;
  }

  return {
    getVersion: () => version,
    getSettings: () => normalizeFtGizmoSettings(null, state),
    updateSettings(patch = {}) {
      if (!patch || typeof patch !== 'object') return normalizeFtGizmoSettings(null, state);
      return commit(patch, 'updateSettings', state);
    },
    setCategoryVisible(catId, visible) {
      if (!SPEC_MAP.has(catId)) return normalizeFtGizmoSettings(null, state);
      return commit({ categories: { [catId]: { visible: Boolean(visible) } } }, 'setCategoryVisible', state);
    },
    setCategoryColor(catId, hexOrNull) {
      if (!SPEC_MAP.has(catId)) return normalizeFtGizmoSettings(null, state);
      const nextColor = hexOrNull ? normalizeHexColor(hexOrNull, SPEC_MAP.get(catId).defaultColor) : null;
      return commit({ categories: { [catId]: { colorOverride: nextColor } } }, 'setCategoryColor', state);
    },
    resetDefaults: () => commit(createDefaultFtGizmoSettings(), 'resetDefaults', null),
    resolveCategoryStyle: (catId, opts = {}) => resolveGizmoCategoryStyle(state, catId, opts),
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() { listeners.clear(); },
  };
}
