// index.js — FTEngine L0 foundation/shadows 全光源统一 Shadow Color 与双模镂空/透光阴影统一出口。

export {
  DEFAULT_SHADOW_COLOR,
  normalizeShadowColor,
  hasEffectiveShadowColor,
  deriveLegacyShadowStrength,
  evaluateShadowColorFactorCpu,
  packShadowColorRgb24Float,
  unpackShadowColorRgb24Float,
  combineOpaqueAndTransmittanceShadow,
  WGSL_FT_SHADOW_COLOR_HELPER,
  GLSL300_FT_SHADOW_COLOR_HELPER,
} from './FtShadowColorMath.js';

export {
  FT_SHADOW_TRANSMITTANCE_RESOLUTION,
  FT_SHADOW_TRANSMITTANCE_FORMAT,
  FT_SHADOW_TRANSMITTANCE_VRAM_BYTES,
  FT_SHADOW_TRANSMITTANCE_DEFAULTS,
  FT_SHADOW_CUTOFF_QUEUE_RANGE,
  FT_SHADOW_CUTOFF_DEFAULTS,
  buildShadowTransmittancePipelineConfig,
  evaluateTransmittanceStackCpu,
  shouldRunShadowCasterCutoff,
  WGSL_FT_SHADOW_TRANSMITTANCE_PASS,
  WGSL_FT_SHADOW_TRANSMITTANCE_SAMPLER_HELPER,
  GLSL300_FT_SHADOW_TRANSMITTANCE_VERT,
  GLSL300_FT_SHADOW_TRANSMITTANCE_FRAG,
  WGSL_FT_SHADOW_CASTER_CUTOFF_PASS,
  GLSL300_FT_SHADOW_CASTER_CUTOFF_VERT,
  GLSL300_FT_SHADOW_CASTER_CUTOFF_FRAG,
  createFtShadowTransmittanceAndCutoffPass,
} from './FtShadowTransmittanceAndCutoff.js';
