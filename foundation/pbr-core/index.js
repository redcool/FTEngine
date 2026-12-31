// index.js — FTEngine L0 foundation/pbr-core 单一真源材质描述符、BoxLight 统一衰减与 WGSL/GLSL 双端 BRDF 生成器统一导出。

export {
  FT_PBR_SHADING_MODES,
  FT_MATERIAL_GPU_STRIDE_F32,
  FT_MATERIAL_GPU_STRIDE_BYTES,
  normalizeFtMaterialDescriptor,
  packFtMaterialToGpuFloat32,
  packFtMaterialTable,
} from './FtMaterialSchema.js';

export {
  FT_PBR_CONSTANTS,
  evalFtPbrSpecularAaRoughnessCpu,
  buildFtPbrCoreWgsl,
  buildFtPbrCoreGlsl300,
  evalFtPbrDirectCpu,
} from './FtPbrCoreMath.js';

export {
  FT_LIGHT_TYPES,
  FT_LOCAL_SHADOW_MODES,
  DEFAULT_BOX_LIGHT_FALLOFF,
  DEFAULT_SPOT_OUTER_ANGLE_DEG,
  DEFAULT_SPOT_INNER_ANGLE_DEG,
  POINT_LIGHT_OUTER_COS_SENTINEL,
  spotConeAnglesDegToCos,
  boxLinearSpotAnglesDegToCos,
  resolveLightSpotCosines,
  evalLisyarusFalloffCpu,
  evalLisyarusDistanceAttenCpu,
  evalBoxSpotAngleAttenCpu,
  evalUnifiedLocalLightAttenCpu,
  evalUnifiedLightSampleCpu,
  buildFtUnifiedLightWgsl,
  buildFtUnifiedLightGlsl300,
  WGSL_FT_UNIFIED_LIGHT_SNIPPET,
  GLSL300_FT_UNIFIED_LIGHT_SNIPPET,
} from './FtUnifiedLightMath.js';

export {
  DEPTH_ONLY_BOX_LIGHT_SHAPES,
  DEPTH_ONLY_BOX_LIGHT_STRIDE_F32,
  DEPTH_ONLY_BOX_LIGHT_STRIDE_BYTES,
  createDepthOnlyBoxLightSpec,
  packDepthOnlyBoxLightFloat32,
  evalDepthOnlyBoxLightCpu,
  WGSL_DEPTH_ONLY_BOX_LIGHT_OVERLAY,
  GLSL300_DEPTH_ONLY_BOX_LIGHT_OVERLAY,
} from './FtDepthOnlyBoxLightOverlay.js';

export {
  FT_REFRACTION_STORAGE_BUFFER_COUNT,
  FT_TRANSLUCENCY_PRESETS,
  computeSchlickFresnelFromIorCpu,
  computeRefractionScreenUvCpu,
  computeWboitWeightCpu,
  evalTranslucencyWboitCpu,
  WGSL_FT_TRANSLUCENCY_REFRACTION_WBOIT,
  GLSL300_FT_TRANSLUCENCY_REFRACTION_WBOIT,
} from './FtTranslucencyRefractionWgsl.js';
