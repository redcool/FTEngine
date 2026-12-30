// QualityPresetMatrix.js — L1 全引擎四档画质协同矩阵与动态控制器（FTEngine v0.1.1.0 Stage R2）。
// 统一协同下发：阴影精度、CSM 级数、SH9/SH16、splat4_orm vs rvt、半分辨率开关、雾效算法与 interiorMinAmbientFloor 室内保底亮度。

import { ENGINE_EVENTS } from '../core/EngineEventBus.js';
import { detectRuntimeDeviceProfile } from '../core/DeviceDispatchTools.js';
import {
  ASTC_BLOCK_TARGETS,
  PARALLAX_MODES,
  QUALITY_TIERS,
  SKIN_SSS_TIERS,
  resolveAnisotropyForTextureUsage,
} from './QualityContracts.js';

export const QUALITY_PRESET_MATRIX = Object.freeze({
  [QUALITY_TIERS.LOW]: Object.freeze({
    tier: QUALITY_TIERS.LOW,
    resolutionScale: 0.75,
    shadowResolution: 1024,
    csmCascades: 2,
    pointShadowMode: 'wide_spot',
    shMode: 'sh9_irradiance',
    terrainTextureMode: 'splat4_orm',
    normalMrtMode: 'half',
    halfResBoxLight: true,
    boxFogAlgorithm: 'dual_tiling',
    skyBaseMode: 'sky1',
    enableSkyLutDetail: false,
    skyLutDetailStrength: 0.0,
    aaMode: 'edge_luma',
    interiorMinAmbientFloor: 0.28,
    maxActiveVoices: 16,
    assetStreamBudgetMb: 48,
    anisotropy: 1,
    astcDefaultBlock: ASTC_BLOCK_TARGETS.ASTC_8X8,
    astcHeroBlock: ASTC_BLOCK_TARGETS.ASTC_4X4,
    parallaxMode: PARALLAX_MODES.OFF,
    detailDualNormalEnabled: false,
    detailDualNormalFadeRange: Object.freeze([0, 0]),
    skinSssTier: SKIN_SSS_TIERS.LOW,
  }),
  [QUALITY_TIERS.MEDIUM]: Object.freeze({
    tier: QUALITY_TIERS.MEDIUM,
    resolutionScale: 0.85,
    shadowResolution: 1536,
    csmCascades: 2,
    pointShadowMode: 'wide_spot',
    shMode: 'sh9_irradiance',
    terrainTextureMode: 'splat4_orm',
    normalMrtMode: 'half',
    halfResBoxLight: true,
    boxFogAlgorithm: 'dual_tiling',
    skyBaseMode: 'sky1',
    enableSkyLutDetail: false,
    skyLutDetailStrength: 0.0,
    aaMode: 'edge_luma',
    interiorMinAmbientFloor: 0.27,
    maxActiveVoices: 20,
    assetStreamBudgetMb: 64,
    anisotropy: 4,
    astcDefaultBlock: ASTC_BLOCK_TARGETS.ASTC_8X8,
    astcHeroBlock: ASTC_BLOCK_TARGETS.ASTC_4X4,
    parallaxMode: PARALLAX_MODES.SIMPLE,
    detailDualNormalEnabled: true,
    detailDualNormalFadeRange: Object.freeze([6, 13]),
    skinSssTier: SKIN_SSS_TIERS.MEDIUM,
  }),
  [QUALITY_TIERS.HIGH]: Object.freeze({
    tier: QUALITY_TIERS.HIGH,
    resolutionScale: 1.0,
    shadowResolution: 2048,
    csmCascades: 3,
    pointShadowMode: 'dual_paraboloid',
    shMode: 'sh16_radiance',
    terrainTextureMode: 'splat4_orm',
    normalMrtMode: 'full',
    halfResBoxLight: false,
    boxFogAlgorithm: 'hybrid_raymarch',
    skyBaseMode: 'sky1',
    enableSkyLutDetail: true,
    skyLutDetailStrength: 0.45,
    aaMode: 'taa',
    interiorMinAmbientFloor: 0.26,
    maxActiveVoices: 24,
    assetStreamBudgetMb: 96,
    anisotropy: 8,
    astcDefaultBlock: ASTC_BLOCK_TARGETS.ASTC_6X6,
    astcHeroBlock: ASTC_BLOCK_TARGETS.ASTC_4X4,
    parallaxMode: PARALLAX_MODES.POM,
    detailDualNormalEnabled: true,
    detailDualNormalFadeRange: Object.freeze([8, 16]),
    skinSssTier: SKIN_SSS_TIERS.HIGH,
  }),
  [QUALITY_TIERS.ULTRA]: Object.freeze({
    tier: QUALITY_TIERS.ULTRA,
    resolutionScale: 1.0,
    shadowResolution: 2048,
    csmCascades: 3,
    pointShadowMode: 'dual_paraboloid',
    shMode: 'sh16_radiance',
    terrainTextureMode: 'rvt',
    normalMrtMode: 'full',
    halfResBoxLight: false,
    boxFogAlgorithm: 'hybrid_raymarch',
    skyBaseMode: 'sky1',
    enableSkyLutDetail: true,
    skyLutDetailStrength: 0.65,
    aaMode: 'taa',
    interiorMinAmbientFloor: 0.26,
    maxActiveVoices: 24,
    assetStreamBudgetMb: 128,
    anisotropy: 16,
    astcDefaultBlock: ASTC_BLOCK_TARGETS.ASTC_6X6,
    astcHeroBlock: ASTC_BLOCK_TARGETS.ASTC_4X4,
    parallaxMode: PARALLAX_MODES.POM,
    detailDualNormalEnabled: true,
    detailDualNormalFadeRange: Object.freeze([8, 16]),
    skinSssTier: SKIN_SSS_TIERS.HIGH,
  }),
});

export const QUALITY_TIER_ORDER = Object.freeze([
  QUALITY_TIERS.LOW,
  QUALITY_TIERS.MEDIUM,
  QUALITY_TIERS.HIGH,
  QUALITY_TIERS.ULTRA,
]);

/**
 * 根据硬件能力与统一 DeviceDispatchTools 设备画像自动推荐默认画质档位。
 */
export function recommendQualityTier({
  deviceProfile = null,
  isMobile = undefined,
  isSteamDeck = undefined,
  backend = 'webgl2',
  hardwareConcurrency = undefined,
  maxTextureSize = 4096,
} = {}) {
  const profile =
    deviceProfile ||
    detectRuntimeDeviceProfile({
      ...(isMobile !== undefined ? { isMobile: Boolean(isMobile) } : {}),
      ...(isSteamDeck !== undefined ? { isSteamDeck: Boolean(isSteamDeck) } : {}),
      ...(hardwareConcurrency !== undefined ? { hardwareConcurrency } : {}),
    });
  const effMobile = isMobile !== undefined ? Boolean(isMobile) : profile.isMobile;
  const effSteamDeck = isSteamDeck !== undefined ? Boolean(isSteamDeck) : profile.isSteamDeck;
  const effCores = hardwareConcurrency !== undefined ? hardwareConcurrency : profile.hardwareConcurrency;

  if (effMobile) {
    return maxTextureSize >= 4096 && effCores >= 6 ? QUALITY_TIERS.MEDIUM : QUALITY_TIERS.LOW;
  }
  if (effSteamDeck) {
    return QUALITY_TIERS.MEDIUM;
  }
  if (backend === 'webgpu' && effCores >= 8 && maxTextureSize >= 8192) {
    return QUALITY_TIERS.ULTRA;
  }
  return QUALITY_TIERS.HIGH;
}

/**
 * 创建全引擎画质控制器（切档不重建 GPU RenderTarget，仅下发参数矩阵并通过 core/EngineEventBus 广播）。
 */
export function createQualityController({
  initialTier = QUALITY_TIERS.HIGH,
  eventBus = null,
  drsScaler = null,
  onPresetApplied = null,
} = {}) {
  const resolveBase = (tier) => QUALITY_PRESET_MATRIX[tier] || QUALITY_PRESET_MATRIX[QUALITY_TIERS.HIGH];

  let activeTier = QUALITY_PRESET_MATRIX[initialTier] ? initialTier : QUALITY_TIERS.HIGH;
  let activePreset = { ...resolveBase(activeTier) };
  let switchCount = 0;
  const listeners = new Set();

  function applyAndNotify(reason = 'set_tier') {
    // 严格保护 Phase E / Phase I-3 室内保底可读亮度下限 >= 0.26
    activePreset.interiorMinAmbientFloor = Math.max(0.26, Number(activePreset.interiorMinAmbientFloor) || 0.26);
    if (drsScaler && typeof drsScaler.setTargetScale === 'function') {
      drsScaler.setTargetScale(activePreset.resolutionScale, { reason: `quality_${activeTier}` });
    }
    const snap = getActivePreset();
    if (typeof onPresetApplied === 'function') onPresetApplied(snap, reason);
    for (const fn of listeners) fn(snap, reason);
    if (eventBus && typeof eventBus.emit === 'function') {
      eventBus.emit(ENGINE_EVENTS.QUALITY_PRESET_CHANGED, {
        tier: activeTier,
        preset: snap,
        reason,
        switchCount,
      });
    }
    return snap;
  }

  function setTier(nextTier) {
    const base = resolveBase(nextTier);
    activeTier = base.tier;
    activePreset = { ...base };
    switchCount += 1;
    return applyAndNotify('set_tier');
  }

  function applyCustomOverrides(patch = {}) {
    if (!patch || typeof patch !== 'object') return getActivePreset();
    activeTier = QUALITY_TIERS.CUSTOM;
    activePreset = {
      ...activePreset,
      ...patch,
      tier: QUALITY_TIERS.CUSTOM,
    };
    switchCount += 1;
    return applyAndNotify('custom_override');
  }

  function cycleTier() {
    const idx = QUALITY_TIER_ORDER.indexOf(activeTier);
    const next = QUALITY_TIER_ORDER[(idx + 1) % QUALITY_TIER_ORDER.length];
    return setTier(next);
  }

  function getActivePreset() {
    return { ...activePreset };
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function getDiagnostics() {
    return {
      activeTier,
      switchCount,
      preset: getActivePreset(),
    };
  }

  function dispose() {
    listeners.clear();
  }

  // 初始化同步一次 DRS 缩放系数（不触发 RT 重建）
  if (drsScaler && typeof drsScaler.setTargetScale === 'function') {
    drsScaler.setTargetScale(activePreset.resolutionScale, { reason: 'init' });
  }

  return {
    setTier,
    applyCustomOverrides,
    cycleTier,
    getActivePreset,
    resolveAnisotropy: (usage, hardwareMaxAnisotropy = 16) =>
      resolveAnisotropyForTextureUsage(usage, activePreset, hardwareMaxAnisotropy),
    subscribe,
    getDiagnostics,
    dispose,
  };
}
