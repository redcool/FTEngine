// FtGizmoSettingsSpec.js — L0 ft.editor.gizmo-settings/v1 JSON Schema 契约与纯样式解析器（0 DOM / 0 Three · <=220L）。

import { isForbiddenPropertyKey } from './FtComponentSchema.js';

export const FT_GIZMO_SETTINGS_SCHEMA = 'ft.editor.gizmo-settings/v1';

export const FT_GIZMO_CATEGORY_KEYS = Object.freeze([
  'directionalLight',
  'pointLight',
  'spotLight',
  'camera',
  'audio',
  'giVolume',
  'selectionBounds',
  'worldGrid',
]);

export const FT_GIZMO_COLOR_MODES = Object.freeze(['original', 'theme', 'custom']);

export const FT_GIZMO_SETTINGS_LIMITS = Object.freeze({
  lineOpacity: Object.freeze({ min: 0.05, max: 1.0, default: 0.78 }),
  lineWidthPx: Object.freeze({ min: 0.5, max: 4.0, default: 1.5 }),
  iconScale: Object.freeze({ min: 0.5, max: 2.0, default: 1.0 }),
});

const DEFAULT_CATEGORIES = Object.freeze({
  directionalLight: Object.freeze({ visible: true, colorOverride: null }),
  pointLight: Object.freeze({ visible: true, colorOverride: null }),
  spotLight: Object.freeze({ visible: true, colorOverride: null }),
  camera: Object.freeze({ visible: true, colorOverride: '#72A6B9' }),
  audio: Object.freeze({ visible: true, colorOverride: '#5A9478' }),
  giVolume: Object.freeze({ visible: true, colorOverride: '#C49B5C' }),
  selectionBounds: Object.freeze({ visible: true, colorOverride: null }),
  worldGrid: Object.freeze({ visible: true, colorOverride: null }),
});

const VALID_COLOR_MODES = new Set(FT_GIZMO_COLOR_MODES);
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function clampStrictNumber(raw, min, max, fallback) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeHexColor(raw, fallback) {
  if (typeof raw !== 'string') return fallback;
  const s = raw.trim();
  return HEX_COLOR_RE.test(s) ? s.toUpperCase() : fallback;
}

function normalizeOptionalColorOverride(raw, fallback) {
  if (raw === null || raw === '') return null;
  if (raw === undefined) return fallback;
  return normalizeHexColor(raw, fallback);
}

function hasOwnSafe(obj, key) {
  return Boolean(obj && typeof obj === 'object' && !isForbiddenPropertyKey(key) && Object.prototype.hasOwnProperty.call(obj, key));
}

/** 生成标准 ft.editor.gizmo-settings/v1 默认配置对象（每次返回独立深拷贝）。 */
export function createDefaultFtGizmoSettings() {
  const categories = {};
  for (let i = 0; i < FT_GIZMO_CATEGORY_KEYS.length; i += 1) {
    const key = FT_GIZMO_CATEGORY_KEYS[i];
    const def = DEFAULT_CATEGORIES[key];
    categories[key] = { visible: def.visible, colorOverride: def.colorOverride };
  }
  return {
    $schema: FT_GIZMO_SETTINGS_SCHEMA,
    enabled: true,
    lineOpacity: FT_GIZMO_SETTINGS_LIMITS.lineOpacity.default,
    colorMode: 'original',
    customColor: '#72A6B9',
    lineWidthPx: FT_GIZMO_SETTINGS_LIMITS.lineWidthPx.default,
    iconScale: FT_GIZMO_SETTINGS_LIMITS.iconScale.default,
    xrayThroughGeometry: true,
    showLabels: true,
    categories,
  };
}

/**
 * 归一化并安全合并 Gizmo 设置补丁（防原型污染、数值越界钳位、非法 colorMode 回退、8 类别完整保底）。
 */
export function normalizeFtGizmoSettings(patch = null, base = null) {
  const seed = base && typeof base === 'object' ? normalizeSingleBase(base) : createDefaultFtGizmoSettings();
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return seed;

  const out = {
    $schema: FT_GIZMO_SETTINGS_SCHEMA,
    enabled: hasOwnSafe(patch, 'enabled') ? Boolean(patch.enabled) : seed.enabled,
    lineOpacity: hasOwnSafe(patch, 'lineOpacity')
      ? clampStrictNumber(patch.lineOpacity, FT_GIZMO_SETTINGS_LIMITS.lineOpacity.min, FT_GIZMO_SETTINGS_LIMITS.lineOpacity.max, seed.lineOpacity)
      : seed.lineOpacity,
    colorMode: hasOwnSafe(patch, 'colorMode') && typeof patch.colorMode === 'string' && VALID_COLOR_MODES.has(patch.colorMode)
      ? patch.colorMode
      : seed.colorMode,
    customColor: hasOwnSafe(patch, 'customColor') ? normalizeHexColor(patch.customColor, seed.customColor) : seed.customColor,
    lineWidthPx: hasOwnSafe(patch, 'lineWidthPx')
      ? clampStrictNumber(patch.lineWidthPx, FT_GIZMO_SETTINGS_LIMITS.lineWidthPx.min, FT_GIZMO_SETTINGS_LIMITS.lineWidthPx.max, seed.lineWidthPx)
      : seed.lineWidthPx,
    iconScale: hasOwnSafe(patch, 'iconScale')
      ? clampStrictNumber(patch.iconScale, FT_GIZMO_SETTINGS_LIMITS.iconScale.min, FT_GIZMO_SETTINGS_LIMITS.iconScale.max, seed.iconScale)
      : seed.iconScale,
    xrayThroughGeometry: hasOwnSafe(patch, 'xrayThroughGeometry') ? Boolean(patch.xrayThroughGeometry) : seed.xrayThroughGeometry,
    showLabels: hasOwnSafe(patch, 'showLabels') ? Boolean(patch.showLabels) : seed.showLabels,
    categories: {},
  };

  const patchCats = hasOwnSafe(patch, 'categories') && patch.categories && typeof patch.categories === 'object' && !Array.isArray(patch.categories)
    ? patch.categories
    : null;
  for (let i = 0; i < FT_GIZMO_CATEGORY_KEYS.length; i += 1) {
    const key = FT_GIZMO_CATEGORY_KEYS[i];
    const baseCat = seed.categories[key] || DEFAULT_CATEGORIES[key];
    const rawCat = patchCats && hasOwnSafe(patchCats, key) && patchCats[key] && typeof patchCats[key] === 'object'
      ? patchCats[key]
      : null;
    out.categories[key] = {
      visible: rawCat && hasOwnSafe(rawCat, 'visible') ? Boolean(rawCat.visible) : Boolean(baseCat.visible),
      colorOverride: rawCat && hasOwnSafe(rawCat, 'colorOverride')
        ? normalizeOptionalColorOverride(rawCat.colorOverride, baseCat.colorOverride)
        : baseCat.colorOverride,
    };
  }
  return out;
}

function normalizeSingleBase(base) {
  const def = createDefaultFtGizmoSettings();
  const out = {
    $schema: FT_GIZMO_SETTINGS_SCHEMA,
    enabled: hasOwnSafe(base, 'enabled') ? Boolean(base.enabled) : def.enabled,
    lineOpacity: clampStrictNumber(hasOwnSafe(base, 'lineOpacity') ? base.lineOpacity : undefined, FT_GIZMO_SETTINGS_LIMITS.lineOpacity.min, FT_GIZMO_SETTINGS_LIMITS.lineOpacity.max, def.lineOpacity),
    colorMode: hasOwnSafe(base, 'colorMode') && typeof base.colorMode === 'string' && VALID_COLOR_MODES.has(base.colorMode) ? base.colorMode : def.colorMode,
    customColor: hasOwnSafe(base, 'customColor') ? normalizeHexColor(base.customColor, def.customColor) : def.customColor,
    lineWidthPx: clampStrictNumber(hasOwnSafe(base, 'lineWidthPx') ? base.lineWidthPx : undefined, FT_GIZMO_SETTINGS_LIMITS.lineWidthPx.min, FT_GIZMO_SETTINGS_LIMITS.lineWidthPx.max, def.lineWidthPx),
    iconScale: clampStrictNumber(hasOwnSafe(base, 'iconScale') ? base.iconScale : undefined, FT_GIZMO_SETTINGS_LIMITS.iconScale.min, FT_GIZMO_SETTINGS_LIMITS.iconScale.max, def.iconScale),
    xrayThroughGeometry: hasOwnSafe(base, 'xrayThroughGeometry') ? Boolean(base.xrayThroughGeometry) : def.xrayThroughGeometry,
    showLabels: hasOwnSafe(base, 'showLabels') ? Boolean(base.showLabels) : def.showLabels,
    categories: {},
  };
  const cats = hasOwnSafe(base, 'categories') && base.categories && typeof base.categories === 'object' ? base.categories : null;
  for (let i = 0; i < FT_GIZMO_CATEGORY_KEYS.length; i += 1) {
    const key = FT_GIZMO_CATEGORY_KEYS[i];
    const d = DEFAULT_CATEGORIES[key];
    const c = cats && hasOwnSafe(cats, key) && cats[key] && typeof cats[key] === 'object' ? cats[key] : null;
    out.categories[key] = {
      visible: c && hasOwnSafe(c, 'visible') ? Boolean(c.visible) : d.visible,
      colorOverride: c && hasOwnSafe(c, 'colorOverride') ? normalizeOptionalColorOverride(c.colorOverride, d.colorOverride) : d.colorOverride,
    };
  }
  return out;
}

/**
 * 纯渲染样式查询：按「全局总开关 → 类别显隐 → 单类 colorOverride 优先于 colorMode(original/theme/custom)」解析最终绘制参数。
 */
export function resolveFtGizmoCategoryStyle(settings, categoryKey, originalColor = '#E2C98F', themeAccentColor = '#72A6B9') {
  const s = normalizeFtGizmoSettings(settings);
  const key = typeof categoryKey === 'string' && Object.prototype.hasOwnProperty.call(s.categories, categoryKey) ? categoryKey : '';
  const cat = key ? s.categories[key] : null;
  const visible = Boolean(s.enabled && (cat ? cat.visible : true));
  const safeOriginal = typeof originalColor === 'string' && originalColor.trim() ? originalColor.trim() : '#E2C98F';
  const safeTheme = typeof themeAccentColor === 'string' && themeAccentColor.trim() ? themeAccentColor.trim() : '#72A6B9';

  let color = safeOriginal;
  if (cat && cat.colorOverride) {
    color = cat.colorOverride;
  } else if (s.colorMode === 'theme') {
    color = safeTheme;
  } else if (s.colorMode === 'custom') {
    color = s.customColor;
  }

  return {
    visible,
    color,
    opacity: s.lineOpacity,
    lineWidthPx: s.lineWidthPx,
    iconScale: s.iconScale,
    xrayThroughGeometry: s.xrayThroughGeometry,
    showLabels: s.showLabels,
  };
}
