// index.js — FTEngine L0 foundation/atmosphere 物理大气天空 (PowerLit Sky1 / Sky-View LUT) + 双轨雾效 (PowerXXX SphereFog / 3D Froxel) 统一出口。

export {
  ATMOSPHERE_DEFAULTS,
  evaluateAtmosphereDayCycle,
  evaluateAtmosphereFromMainLight,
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
  FT_FOG_MODES,
  FT_SPHERE_FOG_DEFAULTS,
  unityGradientNoise2DCpu,
  calcSphereFogFactorsCpu,
  calcSphereFogNoiseCpu,
  evaluateFtSphereFogCpu,
  buildFtSphereFogWgsl,
  buildFtSphereFogGlsl300,
  WGSL_FT_SPHERE_FOG_SNIPPET,
  GLSL300_FT_SPHERE_FOG_SNIPPET,
} from './FtSphereFogMath.js';

export {
  FT_SKY_MODES,
  FT_SKY1_PROCEDURAL_DEFAULTS,
  normalizeMainDirectionalLight,
  chapmanScaleSky1Cpu,
  getRayleighPhaseSky1Cpu,
  henyeyGreensteinSky1Cpu,
  calcSky1SunAttenCpu,
  evaluatePowerSky1Cpu,
  deriveSky1EnvironmentFromMainLight,
  buildFtSky1ProceduralWgsl,
  WGSL_FT_SKY1_PROCEDURAL_SNIPPET,
} from './FtSky1ProceduralWgsl.js';

export {
  computeAtmosphereSkyRayCpu,
  buildAtmosphereSkyRayWgsl,
  evaluateSky1DualLayerCloudsCpu,
  buildSky1DualLayerCloudsWgsl,
} from './FtSky1DualCloudHelper.js';

export {
  FT_SKY_LUT_DETAIL_DEFAULTS,
  blendSky1WithLutDetailCpu,
  buildFtSkyLutDetailBlendWgsl,
  WGSL_FT_SKY_LUT_DETAIL_BLEND_SNIPPET,
} from './FtSkyLayerBlendMath.js';

export {
  FT_SKY1_DEFAULTS,
  projectSky1CloudShellUv,
  evaluateFtSky1CloudDomeCpu,
  THREE_GLSL3_FT_SKY1_VERT,
  THREE_GLSL3_FT_SKY1_FRAG,
  WGSL_FT_SKY1_CLOUD_DOME_SHADER,
  createFtSky1CloudDome,
} from './FtSky1CloudDome.js';

export {
  FT_CLOUD_SHADOW_DEFAULTS,
  evaluateFtCloudShadowCpu,
  packFtCloudShadowUniforms,
  WGSL_FT_CLOUD_SHADOW_PROJECTION_SNIPPET,
  GLSL300_FT_CLOUD_SHADOW_PROJECTION_SNIPPET,
  createFtCloudShadowController,
} from './FtCloudShadowProjection.js';
