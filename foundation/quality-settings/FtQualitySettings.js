// FtQualitySettings.js — 对标 Unity QualitySettings 的全引擎统一画质配置管家（由 FTEngine/foundation/config-system/defaults/quality.json 驱动，L0 foundation/quality-settings · <=165L）。
// 零 Three.js / 零 DOM 依赖，支持项目 JSON 覆盖、越界钳回与 FTEditor 热修改即时生效！

import { getDefaultFtConfigRegistry } from '../config-system/index.js';

export const FT_QUALITY_LEVELS = Object.freeze({
  MOBILE_ECO: 0,
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  ULTRA: 4,
});

export const FT_QUALITY_LEVEL_NAMES = Object.freeze([
  'mobile_eco',
  'low',
  'medium',
  'high',
  'ultra',
]);

function buildPresetsFromConfig(configRegistry) {
  const rawPresets = configRegistry.getDomain('quality').presets;
  const out = {};
  for (const name of FT_QUALITY_LEVEL_NAMES) {
    out[name] = Object.freeze({ name, ...rawPresets[name] });
  }
  return Object.freeze(out);
}

/** 从 FTEngine/foundation/config-system/defaults/quality.json 动态读取的 5 档画质预设矩阵（零代码内硬编码魔数）。 */
export const FT_QUALITY_PRESETS = buildPresetsFromConfig(getDefaultFtConfigRegistry());

/** 按运行硬件画像自动推荐 Unity 风格画质档位（低端移动机自动落 MOBILE_ECO/LOW 避免重后效发热）。 */
export function autoDetectQualityLevel({
  isWebGpu = false,
  isMobile = false,
  hasSubgroups = false,
  hasTimestampQuery = false,
  maxTextureSize = 4096,
  deviceMemoryGb = 8,
  screenPixels = 1920 * 1080,
} = {}) {
  if (isMobile) {
    if (!isWebGpu || deviceMemoryGb <= 4 || maxTextureSize <= 4096) return FT_QUALITY_LEVELS.MOBILE_ECO;
    return FT_QUALITY_LEVELS.LOW;
  }
  if (!isWebGpu) return maxTextureSize >= 8192 ? FT_QUALITY_LEVELS.MEDIUM : FT_QUALITY_LEVELS.LOW;
  if (hasSubgroups && hasTimestampQuery && deviceMemoryGb >= 8 && screenPixels <= 3840 * 2160) {
    return screenPixels >= 3840 * 2160 ? FT_QUALITY_LEVELS.HIGH : FT_QUALITY_LEVELS.ULTRA;
  }
  return FT_QUALITY_LEVELS.HIGH;
}

function normalizeLevelName(levelOrName) {
  if (typeof levelOrName === 'number') {
    const idx = Math.max(0, Math.min(FT_QUALITY_LEVEL_NAMES.length - 1, Math.round(levelOrName)));
    return FT_QUALITY_LEVEL_NAMES[idx];
  }
  const key = String(levelOrName || '').toLowerCase().trim();
  return FT_QUALITY_PRESETS[key] ? key : 'high';
}

/** 创建对标 Unity QualitySettings 的运行期全引擎画质控制器（自动接入 JSON 配置中心并支持 FTEditor 热更新）。 */
export function createFtQualitySettings({
  initialLevel = null,
  overrides = null,
  configRegistry = getDefaultFtConfigRegistry(),
} = {}) {
  const defaultLvl = initialLevel !== null && initialLevel !== undefined
    ? initialLevel
    : configRegistry.getDomain('quality').defaultLevel;
  let curName = normalizeLevelName(defaultLvl);
  let customOverrides = overrides && typeof overrides === 'object' ? { ...overrides } : {};
  const listeners = new Set();

  function getActivePresets() {
    return buildPresetsFromConfig(configRegistry);
  }

  function getSettings() {
    const presets = getActivePresets();
    return Object.freeze({ ...presets[curName], ...customOverrides });
  }

  function emit(reason) {
    const snap = getSettings();
    for (const fn of listeners) fn(snap, reason);
    return snap;
  }

  // 当 FTEditor 或项目热更新修改 quality.json 时自动广播生效
  const unsubscribeConfig = configRegistry.onChange(({ domain, changedPath }) => {
    if (domain === 'quality') emit(`config:${changedPath}`);
  });

  /** 将当前画质档位一键同步到 FTEngine WebGPU 四轨及各独立子系统（缺省模块自动安全跳过）。 */
  function applyToWebGpuPipeline({
    vmRenderer = null,
    giSwitcher = null,
    ssrPass = null,
    atmosphere = null,
    atmosphereComposite = null,
    bloomPass = null,
    dofPass = null,
    streamingScheduler = null,
  } = {}) {
    const q = getSettings();
    if (vmRenderer) {
      vmRenderer.setErrorThresholdPx?.(q.lodErrorPx);
      vmRenderer.setShadowFilterMode?.(q.shadowFilter);
      vmRenderer.setCsmStaticCache?.(q.csmStaticCache);
      vmRenderer.setCsmTimeSlicing?.(q.csmTimeSlicing);
      vmRenderer.setScreenSpaceShadowEnabled?.(q.screenSpaceShadow);
      vmRenderer.setGtaoEnabled?.(q.gtaoEnabled);
      vmRenderer.setBlitAaMode?.(q.antiAliasing);
      vmRenderer.setTsrMode?.(q.tsrMode);
      vmRenderer.setFrameGenEnabled?.(q.frameGen);
    }
    giSwitcher?.setMode?.(q.giMode);
    ssrPass?.setEnabled?.(q.reflectionMode === 'hiz_ssr');
    atmosphere?.setFroxelEnabled?.(q.atmosphereMode === 'lut_plus_froxel');
    atmosphereComposite?.setSkyLutDetailEnabled?.(Boolean(q.enableSkyLutDetail));
    atmosphereComposite?.setSkyLutDetailStrength?.(Number(q.skyLutDetailStrength ?? 0.45));
    bloomPass?.setEnabled?.(q.simpleBloomLevel > 0);
    dofPass?.setEnabled?.(q.simpleDofTaps > 0);
    streamingScheduler?.setThermalThrottle?.(q.streamingProfile === 'mobile_thermal');
    return q;
  }

  return {
    get names() { return FT_QUALITY_LEVEL_NAMES; },
    getQualityLevel: () => FT_QUALITY_PRESETS[curName].level,
    getQualityName: () => curName,
    getSettings,
    setQualityLevel(levelOrName, { resetOverrides = false } = {}) {
      curName = normalizeLevelName(levelOrName);
      if (resetOverrides) customOverrides = {};
      return emit('setQualityLevel');
    },
    increaseLevel() { return this.setQualityLevel(this.getQualityLevel() + 1); },
    decreaseLevel() { return this.setQualityLevel(this.getQualityLevel() - 1); },
    overrideSetting(key, value) {
      if (key in FT_QUALITY_PRESETS.high) {
        customOverrides[key] = value;
        return emit(`override:${key}`);
      }
      return getSettings();
    },
    clearOverrides() { customOverrides = {}; return emit('clearOverrides'); },
    onQualityChanged(cb) {
      if (typeof cb === 'function') listeners.add(cb);
      return () => listeners.delete(cb);
    },
    applyToWebGpuPipeline,
    dispose() { unsubscribeConfig(); listeners.clear(); },
  };
}
