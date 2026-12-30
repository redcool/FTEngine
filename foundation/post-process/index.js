// index.js — FTEngine L0 foundation/post-process PowerPost 风格 WebGPU 轻量 SimpleBloom / SimpleDoF 统一出口。

export {
  SIMPLE_POST_DEFAULTS,
  SIMPLE_BLOOM_PYRAMID_LEVELS,
  SIMPLE_BLOOM_DEFAULT_SCATTER,
  WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER,
  WGSL_WEBGPU_SIMPLE_BLOOM_DOWNSAMPLE,
  WGSL_WEBGPU_SIMPLE_BLOOM_UPSAMPLE_TENT,
  WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE,
  WGSL_WEBGPU_SIMPLE_BLOOM_INPLACE_ADD,
  WGSL_WEBGPU_SIMPLE_DOF_COMPUTE,
  WGSL_WEBGPU_SIMPLE_DOF_UPSAMPLE,
  computeSimpleBloomPyramidSizes,
  evaluateSimpleBloomPyramidCpu,
  reconstructLinearEyeDepthCpu,
  evaluatePowerSimpleDofRateCpu,
  evaluatePowerSimpleDofPixelCpu,
  createWebGpuSimpleBloomPass,
  createWebGpuSimpleDofPass,
} from './WebGpuSimplePostPasses.js';

export {
  SOFT_PARTICLES_DEFAULTS,
  WGSL_WEBGPU_SOFT_PARTICLES_RENDER,
  createWebGpuSoftParticlesPass,
} from './WebGpuSoftParticlesPass.js';
