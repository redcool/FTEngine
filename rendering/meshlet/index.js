// index.js — FTEngine/rendering/meshlet 兼容聚合导出入口（历史 Phase 1~3 兼容层）。
// [架构收口指引] 新项目与主干渲染请优先使用权威主力入口：
//   - WebGPU/WebGL2 VirtualMesh 底层构件：@ft/common/virtual-mesh
//   - 引擎统一渲染与可插拔工具注册表：FTEngine/rendering/pipeline（FtUnifiedSceneRenderer / RenderPipelineContracts）

export * from './GpuDrivenContracts.js';
export * from './MeshletBuilder.js';
export * from './GpuDrivenSceneBufferPool.js';
export * from './MeshletCullingReference.js';
export * from './GpuDrivenShadersAndTSL.js';
export * from './HiZOcclusionPyramid.js';
export * from './MeshletWorkerBridge.js';
export * from './SkinnedMeshletCrowdPass.js';
export * from './GpuDrivenSceneRenderer.js';
export * from './PrefabGpuDrivenBridge.js';
export * from './SoftwareOccluderRasterizer.js';
export * from './TwoStageBvhMeshletCuller.js';
export * from './TerrainMeshletPass.js';
export * from './ThreeInstancedLodCuller.js';
