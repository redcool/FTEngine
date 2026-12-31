// index.js — FTEngine L0 foundation/water 顶/侧同源波浪位移核与侧面水体断面网格统一出口。

export {
  estimateSharedCoastalDepthCpu,
  evaluateSharedWaterSurfaceCpu,
  GLSL300_FTWATER_SHARED_WAVE_EVAL,
} from './FtWaterWaveEvalCommon.js';

export {
  DEFAULT_SIDE_VOLUME_BOUNDS,
  buildWaterSideVolumeGeometryData,
  evaluateSideVolumeVertexCpu,
  THREE_GLSL3_FTWATER_SIDE_VERT,
  THREE_GLSL3_FTWATER_SIDE_FRAG,
  WGSL_FTWATER_SIDE_VOLUME_SHADER,
  buildUnifiedWaterCubeGeometryData,
  evaluateUnifiedCubeVertexCpu,
  WGSL_FTWATER_UNIFIED_CUBE_SHADER,
} from './FtWaterSideVolumeMesh.js';
