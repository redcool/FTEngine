// FtQualitySettings.js — 对标 Unity QualitySettings 的全引擎统一画质配置管家（L0 foundation/quality-settings · <=245L）。
// 零 Three.js / 零 DOM 依赖，同时覆盖 WebGPU v1.0.0 四轨管线 + WebGL2 保底管线 + 移动端热控档位：
//   - 5 档标准画质：MOBILE_ECO (0) / LOW (1) / MEDIUM (2) / HIGH (3) / ULTRA (4)；
//   - 一键统筹：分辨率缩放、AA/TSR、CSM 级数与缓存、阴影滤波(PCSS/Power)、GTAO、GI 策略(SH16/ColorMipmap/DDGI/SSRC)、
//     反射策略(None/IBL/SSPR/Hi-Z SSR)、大气/Froxel 雾、PowerPost SimpleBloom/SimpleDoF 与 Box 后效、VM 页池显存与流控档位；
//   - 支持硬件画像自动定档 autoDetectQualityLevel()、单键覆写 overrideSetting()、事件监听 onQualityChanged() 与一键下发 applyToWebGpuPipeline()。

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

export const FT_QUALITY_PRESETS = Object.freeze({
  mobile_eco: Object.freeze({
    level: 0,
    name: 'mobile_eco',
    renderScale: 0.70,
    antiAliasing: 'half_pixel',
    tsrMode: 'native',
    frameGen: false,
    shadowCascades: 2,
    shadowResolution: 512,
    shadowFilter: 'power3',
    csmStaticCache: true,
    csmTimeSlicing: true,
    screenSpaceShadow: false,
    gtaoEnabled: false,
    giMode: 'color_mipmap',
    reflectionMode: 'ibl_probe',
    atmosphereMode: 'lut_only',
    boxPostEffects: false,
    simpleBloomLevel: 0,
    simpleDofTaps: 0,
    vramPagePoolMB: 48,
    streamingProfile: 'mobile_thermal',
    maxAnisotropy: 1,
    lodErrorPx: 1.8,
  }),
  low: Object.freeze({
    level: 1,
    name: 'low',
    renderScale: 0.80,
    antiAliasing: 'half_pixel',
    tsrMode: 'native',
    frameGen: false,
    shadowCascades: 2,
    shadowResolution: 1024,
    shadowFilter: 'power3',
    csmStaticCache: true,
    csmTimeSlicing: true,
    screenSpaceShadow: true,
    gtaoEnabled: false,
    giMode: 'sh16',
    reflectionMode: 'ibl_probe',
    atmosphereMode: 'lut_only',
    boxPostEffects: true,
    simpleBloomLevel: 0,
    simpleDofTaps: 0,
    vramPagePoolMB: 96,
    streamingProfile: 'mobile_thermal',
    maxAnisotropy: 2,
    lodErrorPx: 1.4,
  }),
  medium: Object.freeze({
    level: 2,
    name: 'medium',
    renderScale: 0.90,
    antiAliasing: 'half_pixel',
    tsrMode: 'native',
    frameGen: false,
    shadowCascades: 3,
    shadowResolution: 1024,
    shadowFilter: 'power5',
    csmStaticCache: true,
    csmTimeSlicing: true,
    screenSpaceShadow: true,
    gtaoEnabled: true,
    giMode: 'sh16',
    reflectionMode: 'sspr',
    atmosphereMode: 'lut_only',
    boxPostEffects: true,
    simpleBloomLevel: 3,
    simpleDofTaps: 4,
    vramPagePoolMB: 192,
    streamingProfile: 'desktop',
    maxAnisotropy: 4,
    lodErrorPx: 1.0,
  }),
  high: Object.freeze({
    level: 3,
    name: 'high',
    renderScale: 1.0,
    antiAliasing: 'half_pixel',
    tsrMode: 'native',
    frameGen: false,
    shadowCascades: 3,
    shadowResolution: 2048,
    shadowFilter: 'pcss_fast3',
    csmStaticCache: true,
    csmTimeSlicing: true,
    screenSpaceShadow: true,
    gtaoEnabled: true,
    giMode: 'clipmap_ddgi',
    reflectionMode: 'sspr',
    atmosphereMode: 'lut_plus_froxel',
    boxPostEffects: true,
    simpleBloomLevel: 4,
    simpleDofTaps: 6,
    vramPagePoolMB: 256,
    streamingProfile: 'desktop',
    maxAnisotropy: 8,
    lodErrorPx: 0.85,
  }),
  ultra: Object.freeze({
    level: 4,
    name: 'ultra',
    renderScale: 1.0,
    antiAliasing: 'half_pixel',
    tsrMode: 'quality',
    frameGen: false,
    shadowCascades: 3,
    shadowResolution: 2048,
    shadowFilter: 'pcss',
    csmStaticCache: true,
    csmTimeSlicing: false,
    screenSpaceShadow: true,
    gtaoEnabled: true,
    giMode: 'ssrc',
    reflectionMode: 'hiz_ssr',
    atmosphereMode: 'lut_plus_froxel',
    boxPostEffects: true,
    simpleBloomLevel: 4,
    simpleDofTaps: 8,
    vramPagePoolMB: 384,
    streamingProfile: 'desktop',
    maxAnisotropy: 16,
    lodErrorPx: 0.65,
  }),
});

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

/** 创建对标 Unity QualitySettings 的运行期全引擎画质控制器（支持全局单例或按场景多实例）。 */
export function createFtQualitySettings({ initialLevel = FT_QUALITY_LEVELS.HIGH, overrides = null } = {}) {
  let curName = normalizeLevelName(initialLevel);
  let customOverrides = overrides && typeof overrides === 'object' ? { ...overrides } : {};
  const listeners = new Set();

  function getSettings() {
    return Object.freeze({ ...FT_QUALITY_PRESETS[curName], ...customOverrides });
  }

  function emit(reason) {
    const snap = getSettings();
    for (const fn of listeners) fn(snap, reason);
    return snap;
  }

  /** 将当前画质档位一键同步到 FTEngine WebGPU 四轨及各独立子系统（缺省模块自动安全跳过）。 */
  function applyToWebGpuPipeline({
    vmRenderer = null,
    giSwitcher = null,
    ssrPass = null,
    atmosphere = null,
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
  };
}
