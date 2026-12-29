// index.js — FTEngine L0 foundation/dynamic-gi 独立动态全局光子系统统一出口（决策 #141 四档漫射 GI + GIVolume + Soft-Reinhard ColorPyramid + DDGI + 微 Lumen）。

export {
  FT_GI_VOLUME_SH16_PRESETS,
  FT_GI_VOLUME_IBL_PRESETS,
  DEFAULT_GI_GLOBAL_BASELINE,
  createGiVolumeEvalResult,
  computeGiVolumeBoxWeight,
  evaluateGiVolumesAtPoint,
  evaluateSh16VolumeIrradianceCpu,
  evaluateGiVolumesFromEcsWorld,
} from './FtGiVolumeSystem.js';

export {
  COLOR_PYRAMID_MIP_COUNT,
  WGSL_COLOR_PYRAMID_MIP0_KARIS_COMPUTE,
  WGSL_COLOR_PYRAMID_DOWNSAMPLE_COMPUTE,
  softReinhardHuePreserveCpu,
  buildCpuColorPyramid6,
  createWebGpuColorPyramidPass,
} from './WebGpuColorPyramidPass.js';

export {
  DDGI_BLEND_MODES,
  DEFAULT_DDGI_CASCADES,
  updateClipmapCascadeScroll,
  octEncodeDdgiCpu,
  octDecodeDdgiCpu,
  resolveDdgiGutterSourceCoordCpu,
  mapDdgiProbeAtlasUvCpu,
  evaluateDdgi3CascadesCpu,
  WGSL_CLIPMAP_DDGI_SAMPLE_HELPER,
  WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE,
  createWebGpuClipmapDdgiSystem,
  createClipmapDdgiRenderGraphPass,
} from './ClipmapDdgiSystem.js';

export {
  WGSL_WEBGPU_SSGI_TRACE_COMPUTE,
  WGSL_WEBGPU_SSGI_TEMPORAL_COMPUTE,
  WGSL_WEBGPU_SSGI_BILATERAL_COMPOSITE_COMPUTE,
  WGSL_WEBGPU_SSGI_POST_COMPUTE,
  varianceClampTemporalGiCpu,
  bilateralFilterSsgiCpu,
  createWebGpuSsgiPostPass,
  createSsgiRenderGraphPass,
} from './WebGpuSsgiPostPass.js';

export {
  DEFAULT_SSRC_CASCADES,
  computeSsrcCascadeLayout,
  WGSL_SSRC_TRACE_AND_MERGE_COMPUTE,
  WGSL_SSRC_COMPOSITE_COMPUTE,
  createWebGpuRadianceCascadesPass,
  createRadianceCascadesRenderGraphPass,
} from './WebGpuRadianceCascadesPass.js';

export {
  COLOR_MIPMAP_GI_DEFAULTS,
  WGSL_COLOR_MIPMAP_DOWNSAMPLE_COMPUTE,
  WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER,
  WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE,
  WGSL_COLOR_MIPMAP_HALFRES_UPSAMPLE_COMPUTE,
  GLSL300_COLOR_MIPMAP_GI_HELPER,
  createColorMipmapGiTemporalSolver,
  createWebGpuColorMipmapGiPass,
} from './ColorMipmapDynamicGi.js';

export {
  WGSL_MICRO_LUMEN_COMPOSITE_COMPUTE,
  evaluateMicroLumenFusionCpu,
  createWebGpuMicroLumenPass,
} from './MicroLumenCompositePass.js';

export {
  DYNAMIC_GI_MODES,
  DIFFUSE_GI_QUALITY_TIERS,
  DIFFUSE_GI_TIER_SPECS,
  DYNAMIC_GI_MODE_OPTIONS,
  WGSL_DDGI_POST_COMPOSITE_COMPUTE,
  applyDiffuseGiQualityTier,
  createWebGpuDynamicGiSwitcher,
} from './DynamicGiPipelineSwitcher.js';
