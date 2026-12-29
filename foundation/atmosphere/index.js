// index.js — FTEngine L0 foundation/atmosphere 物理大气天空 LUT + 可选 Froxel 体积雾统一出口。

export {
  ATMOSPHERE_DEFAULTS,
  evaluateAtmosphereDayCycle,
  WGSL_ATMOSPHERE_SKY_VIEW_LUT_COMPUTE,
  WGSL_FROXEL_VOLUMETRIC_FOG_COMPUTE,
  GLSL300_ATMOSPHERE_AERIAL_HELPER,
  createWebGpuAtmosphericSkyLutSystem,
} from './AtmosphericSkyLutSystem.js';

export {
  WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE,
  createWebGpuAtmosphereCompositePass,
} from './WebGpuAtmosphereCompositePass.js';

export {
  FT_SKY1_DEFAULTS,
  projectSky1CloudShellUv,
  evaluateFtSky1CloudDomeCpu,
  THREE_GLSL3_FT_SKY1_VERT,
  THREE_GLSL3_FT_SKY1_FRAG,
  WGSL_FT_SKY1_CLOUD_DOME_SHADER,
  createFtSky1CloudDome,
} from './FtSky1CloudDome.js';
