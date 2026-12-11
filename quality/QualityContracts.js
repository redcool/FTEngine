// QualityContracts.js — L1 全引擎画质与性能配置域 Stage R1 契约骨架（Stage R2 补全动态控制器与 DRS）。
// 严守圆桌 M-20261211-001 DRS 防泄漏硬红线：预分配最大物理 RT + 动态 gl.viewport/UV Scale，严禁切档反复 dispose+new RT。

export const QUALITY_TIERS = Object.freeze({
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  ULTRA: 'ultra',
  CUSTOM: 'custom',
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
    shMode: 'sh9_irradiance',
    aaMode: 'edge_luma',
    terrainTextureMode: 'splat4_orm',
    shadowResolution: 1024,
    pointShadowMode: 'wide_spot',
    maxActiveVoices: 16,
  }),
  [QUALITY_TIERS.MEDIUM]: Object.freeze({
    tier: QUALITY_TIERS.MEDIUM,
    resolutionScale: 0.85,
    normalMrtMode: 'half',
    boxFogAlgorithm: 'dual_tiling',
    shMode: 'sh9_irradiance',
    aaMode: 'edge_luma',
    terrainTextureMode: 'splat4_orm',
    shadowResolution: 1536,
    pointShadowMode: 'wide_spot',
    maxActiveVoices: 20,
  }),
  [QUALITY_TIERS.HIGH]: Object.freeze({
    tier: QUALITY_TIERS.HIGH,
    resolutionScale: 1.0,
    normalMrtMode: 'full',
    boxFogAlgorithm: 'hybrid_raymarch',
    shMode: 'sh16_radiance',
    aaMode: 'taa',
    terrainTextureMode: 'splat4_orm',
    shadowResolution: 2048,
    pointShadowMode: 'dual_paraboloid',
    maxActiveVoices: 24,
  }),
  [QUALITY_TIERS.ULTRA]: Object.freeze({
    tier: QUALITY_TIERS.ULTRA,
    resolutionScale: 1.0,
    normalMrtMode: 'full',
    boxFogAlgorithm: 'hybrid_raymarch',
    shMode: 'sh16_radiance',
    aaMode: 'taa',
    terrainTextureMode: 'rvt',
    shadowResolution: 2048,
    pointShadowMode: 'dual_paraboloid',
    maxActiveVoices: 24,
  }),
});

export function getDefaultQualityPreset(tier = QUALITY_TIERS.HIGH) {
  return DEFAULT_QUALITY_PRESET_MATRIX[tier] || DEFAULT_QUALITY_PRESET_MATRIX[QUALITY_TIERS.HIGH];
}
