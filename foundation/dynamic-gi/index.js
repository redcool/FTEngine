// index.js — FTEngine L0 foundation/dynamic-gi 独立动态全局光子系统统一出口（Clipmap DDGI + SSRC 辐射级联 + ColorMipmap 低频动态 GI + 可开关 SSGI）。

export {
  DDGI_BLEND_MODES,
  DEFAULT_DDGI_CASCADES,
  updateClipmapCascadeScroll,
  WGSL_CLIPMAP_DDGI_SAMPLE_HELPER,
  WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE,
  createWebGpuClipmapDdgiSystem,
  createClipmapDdgiRenderGraphPass,
} from './ClipmapDdgiSystem.js';

export {
  WGSL_WEBGPU_SSGI_POST_COMPUTE,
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
  GLSL300_COLOR_MIPMAP_GI_HELPER,
  createColorMipmapGiTemporalSolver,
  createWebGpuColorMipmapGiPass,
} from './ColorMipmapDynamicGi.js';

export {
  DYNAMIC_GI_MODES,
  DYNAMIC_GI_MODE_OPTIONS,
  WGSL_DDGI_POST_COMPOSITE_COMPUTE,
  createWebGpuDynamicGiSwitcher,
} from './DynamicGiPipelineSwitcher.js';
