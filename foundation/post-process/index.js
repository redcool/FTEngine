// index.js — FTEngine L0 foundation/post-process PowerPost 风格 WebGPU 轻量 SimpleBloom / SimpleDoF 统一出口。

export {
  SIMPLE_POST_DEFAULTS,
  WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER,
  WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE,
  WGSL_WEBGPU_SIMPLE_DOF_COMPUTE,
  createWebGpuSimpleBloomPass,
  createWebGpuSimpleDofPass,
} from './WebGpuSimplePostPasses.js';
