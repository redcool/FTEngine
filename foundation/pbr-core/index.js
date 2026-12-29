// index.js — FTEngine L0 foundation/pbr-core 单一真源材质描述符与 WGSL/GLSL 双端 BRDF 生成器统一导出。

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
