// index.js — FTEngine L0 foundation/decals WebGPU 1-DC Box-Volume 屏幕贴花与地形接缝软融合统一出口。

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
