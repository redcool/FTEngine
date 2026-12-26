// index.js — FTEngine L0 foundation/reflections 多角度 Hi-Z SSR 独立反射组件统一出口（与 SsprPlanarReflectionPass 互补）。

export {
  SSR_DEFAULTS,
  WGSL_BOX_PROJECTED_PROBE_HELPER,
  WGSL_WEBGPU_HIZ_SSR_COMPUTE,
  createWebGpuHiZSsrPass,
} from './WebGpuHiZSsrPass.js';
