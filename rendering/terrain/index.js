// index.js — FTEngine/terrain-system 统一聚合导出入口（决策 #44 大世界架构 Phase F1/F2 开放世界地形、深度水体与 3 层轻量化水花底座）。

export * from './SemanticTerrainGenerator.js';
export * from './TerrainMaterialSystem.js';
export * from './DeformableHeightField.js';
export * from './TerrainMeshletBuilder.js';
export * from './SplineWaterRenderer.js';
export * from './WaterSplashSystem.js';
export * from './TerrainWaterSplatConfig.js';
export * from './TerrainSurfaceMeshHelper.js';
export * from './TerrainDynamicWaterMountHelper.js';
export * from './ThreeTerrainAndWaterAdapter.js';
export * from '../water/OceanSequenceWaterSystem.js';
export * from './WebGl2CdlodTerrainAndVdmShaders.js';
export * from './ThreeCdlodTerrainAndVdmRenderer.js';
