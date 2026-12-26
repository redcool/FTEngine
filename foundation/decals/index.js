// index.js — FTEngine L0 foundation/decals 跨平台统一 BoxDecal 调度器（WebGPU/WebGL2 + FT Shader Compiler）与地形接缝软融合统一出口。

export {
  BOX_DECAL_INSTANCE_STRIDE_F32,
  BOX_DECAL_EXTRA_STRIDE_F32,
  createBoxDecalRingPool,
  evaluateTerrainSeamBlendCpu,
  WGSL_TERRAIN_SEAM_BLEND_HELPER,
  GLSL300_TERRAIN_SEAM_BLEND_HELPER,
  WGSL_WEBGPU_BOX_DECAL_RENDER,
  createWebGpuBoxDecalPass,
} from './WebGpuBoxDecalAndSeamSystem.js';

export {
  BOX_DECAL_KINDS,
  DEFAULT_BOX_UP_CLIP_THRESHOLD,
  computeBoxUpClipFactor,
  evaluateBoxDecalProjectionCpu,
  FT_BOX_DECAL_SHADER_SCHEMA,
  compileUnifiedBoxDecalShaders,
  WGSL_UNIFIED_BOX_DECAL_FRAG,
  GLSL300_UNIFIED_BOX_DECAL_FRAG,
  createUnifiedBoxDecalSystem,
} from './UnifiedBoxDecalSystem.js';
