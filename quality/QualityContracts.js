// QualityContracts.js — L1 全引擎画质与性能配置域 Stage R1 契约骨架（Stage R2 补全动态控制器与 DRS）。
// 严守圆桌 M-20261211-001 DRS 防泄漏硬红线：预分配最大物理 RT + 动态 gl.viewport/UV Scale，严禁切档反复 dispose+new RT。

export const QUALITY_TIERS = Object.freeze({
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  ULTRA: 'ultra',
  CUSTOM: 'custom',
});

export const ANISOTROPY_TEXTURE_USAGES = Object.freeze({
  // 仅允许开启各向异性过滤的 3D 世界表面贴图
  SURFACE_PBR: 'surface_pbr',
  SURFACE_TERRAIN: 'surface_terrain',
  SURFACE_ROAD: 'surface_road',
  SURFACE_DECAL: 'surface_decal',
  // 严禁开启 AF（强制锁定 anisotropy === 1）的非表面纹理
  UI: 'ui',
  POST_PROCESS_RT: 'post_process_rt',
  RVT_PAGE_TABLE: 'rvt_page_table',
  SHADOW_MAP: 'shadow_map',
  CUBEMAP: 'cubemap',
  CLOUD_3D_NOISE: 'cloud_3d_noise',
  DATA_FIELD: 'data_field',
});

export const SURFACE_AF_ALLOWED_SET = Object.freeze(new Set([
  ANISOTROPY_TEXTURE_USAGES.SURFACE_PBR,
  ANISOTROPY_TEXTURE_USAGES.SURFACE_TERRAIN,
  ANISOTROPY_TEXTURE_USAGES.SURFACE_ROAD,
  ANISOTROPY_TEXTURE_USAGES.SURFACE_DECAL,
]));

export const PARALLAX_MODES = Object.freeze({
  OFF: 'off',
  SIMPLE: 'simple',
  POM: 'pom',
});

export const SKIN_SSS_TIERS = Object.freeze({
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
});

export const ASTC_BLOCK_TARGETS = Object.freeze({
  ASTC_4X4: '4x4',
  ASTC_6X6: '6x6',
  ASTC_8X8: '8x8',
});

export const DRS_CONSTRAINTS = Object.freeze({
  MIN_SCALE: 0.75,
  MAX_SCALE: 1.0,
  PREALLOCATE_MAX_RT: true,
  HUD_LOGICAL_VIEWPORT_SCALE: 1.0,
});

export const DEFAULT_QUALITY_PRESET_MATRIX = Object.freeze({
  [QUALITY_TIERS.LOW]: Object.freeze({
    tier: QUALITY_TIERS.LOW,
    resolutionScale: 0.75,
    normalMrtMode: 'half',
    boxFogAlgorithm: 'dual_tiling',
    skyBaseMode: 'sky1',
    enableSkyLutDetail: false,
    skyLutDetailStrength: 0.0,
    shMode: 'sh9_irradiance',
    aaMode: 'edge_luma',
    terrainTextureMode: 'splat4_orm',
    shadowResolution: 1024,
    pointShadowMode: 'wide_spot',
    maxActiveVoices: 16,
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
    normalMrtMode: 'half',
    boxFogAlgorithm: 'dual_tiling',
    skyBaseMode: 'sky1',
    enableSkyLutDetail: false,
    skyLutDetailStrength: 0.0,
    shMode: 'sh9_irradiance',
    aaMode: 'edge_luma',
    terrainTextureMode: 'splat4_orm',
    shadowResolution: 1536,
    pointShadowMode: 'wide_spot',
    maxActiveVoices: 20,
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
    normalMrtMode: 'full',
    boxFogAlgorithm: 'hybrid_raymarch',
    skyBaseMode: 'sky1',
    enableSkyLutDetail: true,
    skyLutDetailStrength: 0.45,
    shMode: 'sh16_radiance',
    aaMode: 'taa',
    terrainTextureMode: 'splat4_orm',
    shadowResolution: 2048,
    pointShadowMode: 'dual_paraboloid',
    maxActiveVoices: 24,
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
    normalMrtMode: 'full',
    boxFogAlgorithm: 'hybrid_raymarch',
    skyBaseMode: 'sky1',
    enableSkyLutDetail: true,
    skyLutDetailStrength: 0.65,
    shMode: 'sh16_radiance',
    aaMode: 'taa',
    terrainTextureMode: 'rvt',
    shadowResolution: 2048,
    pointShadowMode: 'dual_paraboloid',
    maxActiveVoices: 24,
    anisotropy: 16,
    astcDefaultBlock: ASTC_BLOCK_TARGETS.ASTC_6X6,
    astcHeroBlock: ASTC_BLOCK_TARGETS.ASTC_4X4,
    parallaxMode: PARALLAX_MODES.POM,
    detailDualNormalEnabled: true,
    detailDualNormalFadeRange: Object.freeze([8, 16]),
    skinSssTier: SKIN_SSS_TIERS.HIGH,
  }),
});

export function getDefaultQualityPreset(tier = QUALITY_TIERS.HIGH) {
  return DEFAULT_QUALITY_PRESET_MATRIX[tier] || DEFAULT_QUALITY_PRESET_MATRIX[QUALITY_TIERS.HIGH];
}

/**
 * 铁律：各向异性过滤（AF）仅作用于 3D 世界表面贴图（PBR / Terrain / Road / Decal）；
 * UI / 后处理 RT / RVT 页表 / 阴影图 / Cubemap / 3D 云噪声 / 数据场一律强制锁定 1。
 */
export function resolveAnisotropyForTextureUsage(
  usage,
  presetOrTier = QUALITY_TIERS.HIGH,
  hardwareMaxAnisotropy = 16
) {
  const normalizedUsage = String(usage || '').trim().toLowerCase();
  if (!SURFACE_AF_ALLOWED_SET.has(normalizedUsage)) {
    return 1;
  }
  const preset = typeof presetOrTier === 'string'
    ? getDefaultQualityPreset(presetOrTier)
    : (presetOrTier || getDefaultQualityPreset(QUALITY_TIERS.HIGH));
  const target = Math.max(1, Math.floor(Number(preset?.anisotropy ?? 1)));
  const hwCap = Math.max(1, Math.floor(Number(hardwareMaxAnisotropy ?? 1)));
  return Math.max(1, Math.min(target, hwCap));
}
