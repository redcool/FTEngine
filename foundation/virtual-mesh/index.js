// index.js — FTCommonTools/virtual-mesh 统一聚合导出入口（VirtualMesh 真 QEM Cluster DAG + 多核64m增量烘焙 + Range流式页池 + 软光栅 + WebGPU/WebGL2 真逐簇切割，v0.2.0.0）。

export {
  FTVM_MAGIC,
  FTVG_MAGIC,
  FTVM_VERSION,
  FTVG_VERSION,
  FTVM_HEADER_BYTES,
  FTVG_HEADER_BYTES,
  FTVM_PAGE_ENTRY_BYTES,
  FTVG_PAGE_ENTRY_BYTES,
  FTVM_CLUSTER_META_BYTES,
  FTVG_CLUSTER_META_BYTES,
  FTVM_CLUSTER_META_STRIDE,
  FTVM_ATTR_UV0,
  FTVM_ATTR_UV1,
  FTVM_ATTR_UV2,
  FTVM_ATTR_UV3,
  FTVM_ATTR_COLOR0,
  FTVM_ATTR_COLOR1,
  FTVM_ATTR_COLOR2,
  FTVM_ATTR_COLOR3,
  FTVM_ATTR_SKIN4,
  FTVM_ATTR_TANGENT,
  FTVM_ATTR_MAT_SLOT,
  FTVM_ATTR_SKIN_EX8,
  FTVM_FLAG_HAS_UV,
  computeExtendedAttrStride,
  synthesizeBoxUvs,
  decodeOctNormalI8,
  encodeOctNormalI8,
  parseFtvgHeaderAndTables,
  parseFtvgHeaderAndTables as parseFtvmHeaderAndTables,
  decodeClusterFromPageBytes,
  encodeDagClustersToFtvm,
  extractLodMeshFromFtvm,
  encodeMultiLodMeshesToFtvg,
  encodeMultiLodMeshesToFtvg as encodeMultiLodMeshesToFtvm,
} from './FtvmBinaryFormat.js';

export {
  mergeBoundingSpheres,
  simplifyGroupBoundaryLocked,
  buildVirtualMeshDagToFtvm,
} from './VirtualMeshDagBuilder.js';

export {
  extractFrustumPlanes6Into,
  evaluateProjectedErrorPx,
  createFtNaniteDagSelector,
  createFtNaniteDagSelector as createVirtualMeshDagSelector,
} from './VirtualMeshDagSelector.js';

export {
  createFtNanitePageArena,
  createFtNanitePageArena as createVirtualMeshPageArena,
} from './VirtualMeshPageArena.js';

export {
  VISBUFFER_EMPTY_PIXEL,
  createFtNaniteSoftwareRasterizer,
  createFtNaniteSoftwareRasterizer as createVirtualMeshSoftwareRasterizer,
} from './VirtualMeshSoftwareRasterizer.js';

export {
  WGSL_VIRTUAL_MESH_INSTANCE_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_HIZ_PHASE2_COMPUTE,
  WGSL_VIRTUAL_MESH_VISBUFFER_VERT,
  WGSL_VIRTUAL_MESH_VISBUFFER_FRAG,
  WGSL_VIRTUAL_MESH_ALPHATEST_VIS,
  WGSL_VIRTUAL_MESH_RESOLVE_VERT,
  WGSL_VIRTUAL_MESH_RESOLVE_FRAG,
  WGSL_VIRTUAL_MESH_FT_PBR_RESOLVE_FRAG,
  WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_SHADOW_VERT,
} from './VirtualMeshWgslShaders.js';

export {
  CSM_CASCADE_COUNT,
  ADDITIONAL_SHADOW_LAYER_COUNT,
  TOTAL_SHADOW_ARRAY_LAYERS,
  computeTexelSnappedCsmMatrices,
  createWebGpuVirtualMeshCsm,
} from './WebGpuVirtualMeshCsm.js';

export {
  WGSL_CSM_STATIC_DEPTH_COPY_SHADER,
  CSM_CASCADE_ACTIONS,
  planCsmCascadeActions,
  createCsmStaticLayerResources,
} from './WebGpuVirtualMeshCsmStaticLayer.js';

export {
  DEFAULT_SHADOW_ATLAS_SIZE,
  FALLBACK_SHADOW_ATLAS_SIZE,
  MAX_SHADOW_ATLAS_TILES,
  SHADOW_ATLAS_META_STRIDE_F32,
  SHADOW_TILE_MODES,
  selectPrimaryAndAdditionalDirLights,
  buildTexelSnappedDirOrthoMatrix,
  verifyShadowAtlasNoOverlap,
  allocateAdaptiveShadowAtlasTiles,
  WGSL_SHADOW_ATLAS_TILE_CLEAR_VERT,
  WGSL_SHADOW_ATLAS_TILE_COPY_SHADER,
  WGSL_SHADOW_ATLAS_SAMPLER_HELPER,
  CSM_BASE_SHADOW_LAYERS,
  MAX_ADDITIONAL_SHADOW_SLICES,
  DEFAULT_DUAL_SPOT_FOV_DEG,
  buildPerspectiveLightViewProj,
  buildDualParaboloidLightMatrix,
  buildHemisphereBoundsPlanes6,
  computeDualSpotAxes,
  evalDualParaboloidCoverageCpu,
  allocateAdditionalLightShadowSlices,
  WGSL_ADDITIONAL_LIGHT_SHADOW_HELPER,
  createWebGpuAdditionalLightShadowPass,
} from './WebGpuAdditionalLightShadowPass.js';

export {
  FT_PRIMITIVE_TYPES,
  buildCubeMesh,
  buildSphereMesh,
  buildCapsuleMesh,
  buildCylinderMesh,
  buildPlaneMesh,
  buildPrimitiveMesh,
} from './FtPrimitiveMeshBuilder.js';

export {
  FT_SHADOW_BACKENDS,
  FT_SHADOW_RESOLUTION_MODES,
  MAX_WEBGL2_LOCAL_SHADOW_SLICES,
  FT_SHADOW_TIER_POLICY,
  resolveAdaptiveShadowAtlasResolution,
  getShadowTierSpec,
  selectWebGl2LocalShadowLights,
} from './FtShadowTierPolicy.js';

export {
  testCasterIntersectsShadowTile,
  createFtShadowStaticDynamicCache,
} from './FtShadowStaticDynamicCache.js';

export {
  VSM_SHADOW_MODES,
  VSM_VIRTUAL_RESOLUTION,
  VSM_PAGE_SIZE,
  VSM_VIRTUAL_PAGES_PER_SIDE,
  VSM_CLIPMAP_LEVELS,
  VSM_CLIPMAP_PAGES_TOTAL,
  VSM_DEFAULT_CLIPMAP_HALF_EXTENTS,
  VSM_MAX_EXTRA_VIRTUAL_MAPS,
  VSM_PAGE_DEBUG_STATES,
  normalizeVsmShadowMode,
  buildVsmLightBasis,
  buildVsmOrthoMatrix,
  packVsmPageTableEntry,
  unpackVsmPageTableEntry,
  createFtVirtualShadowMapAllocator,
} from './FtVirtualShadowMapAllocator.js';

export {
  WGSL_VSM_PAGE_REQUEST_COMPUTE,
  WGSL_VSM_PAGE_CLEAR_VERT,
  WGSL_VSM_PAGE_COPY_SHADER,
  WGSL_VSM_SHADOW_SAMPLER_HELPER,
} from './FtVirtualShadowMapWgsl.js';

export {
  createWebGpuVirtualShadowMapPass,
} from './WebGpuVirtualShadowMapPass.js';

export {
  WGSL_CSM_MIN_MIP_FROM_DEPTH_COMPUTE,
  WGSL_CSM_MIN_MIP_DOWNSAMPLE_COMPUTE,
  WGSL_VM_PCSS_SHADOW_HELPER,
  computeCsmPenumbraScales,
  computeAdaptiveCsmBiases,
  createWebGpuCsmMinMipPass,
} from './WebGpuCsmMinMipPass.js';

export {
  FTAN_MAGIC,
  FTAN_HEADER_BYTES,
  encodeFtvmAnimClipBuffer,
  parseFtvmAnimClipBuffer,
  parseGlbChunks,
  bakeGlbSkinAnimationToFtan,
} from './GlbSkinAnimBaker.js';

export {
  SHADOW_FILTER_MODE_IDS,
  WGSL_VM_SAMPLE_SCREEN_SPACE_SHADOW_HELPER,
  WGSL_VM_SCREEN_SPACE_SHADOW_COMPUTE,
  WGSL_VM_SCREEN_SPACE_SHADOW_BILATERAL_COMPUTE,
  createWebGpuScreenSpaceShadowPass,
} from './WebGpuScreenSpaceShadowPass.js';

export {
  buildPagedAssetMetadata,
  createWebGpuVirtualMeshPagePool,
} from './WebGpuVirtualMeshPagePool.js';

export {
  fetchFtvmHeaderAndRootRange,
  loadVirtualMeshSceneFromManifest,
} from './WebGpuVirtualMeshSceneStreamer.js';

export {
  createThreeFtNaniteRenderer,
  createThreeFtNaniteRenderer as createThreeVirtualMeshRenderer,
} from './ThreeVirtualMeshAdapter.js';

export {
  selectPreferredCompressedPbrFormat,
  parseKtx2MipContainer,
  estimatePbrTextureArrayVramBytes,
  generateDefaultWastelandPbrTextureArrayData,
  createWebGpuVirtualMeshPbrTextureArrays,
} from './VirtualMeshPbrTextureArrayBuilder.js';

export {
  DEFAULT_FT_PBR_MATERIALS,
  packFtvmAssetsToGpuMegabuffer,
  createWebGpuVirtualMeshRenderer,
} from './WebGpuVirtualMeshRenderer.js';

export {
  WGSL_HDR_TO_GAMMA_PASS,
  WGSL_GAMMA_TO_BACKBUFFER_BLIT,
  createWebGpuHdrGammaBlitPass,
} from './WebGpuHdrGammaBlitPass.js';

export {
  FT_TSR_PRESETS,
  getHaltonJitterPx,
  applyClipJitterToVp,
  invertMat4,
  mulMat4,
  WGSL_FT_TSR_RECONSTRUCT_COMPUTE,
  createWebGpuFtTsrPass,
} from './WebGpuFtTsrPass.js';

export {
  WGSL_FT_FRAMEGEN_COMPUTE,
  createWebGpuFtFrameGenPass,
} from './WebGpuFtFrameGenPass.js';

export {
  CHUNK_META_STRIDE_BYTES,
  buildSpatialChunksFromInstances,
  buildHybridMegaContinentChunks,
  WGSL_VIRTUAL_MESH_CHUNK_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_CHUNK_INST_CULL_COMPUTE,
  createWebGpuChunkCullSubsystem,
} from './WebGpuVirtualMeshChunkCull.js';

export { createWebGpuTimestampProfiler } from './WebGpuTimestampProfiler.js';

export {
  WGSL_SW_RASTER_CLEAR_COMPUTE,
  WGSL_SW_RASTER_DEPTH_COMPUTE,
  WGSL_SW_RASTER_VIS_COMPUTE,
  createWebGpuVirtualMeshSwRaster,
} from './WebGpuVirtualMeshSwRaster.js';

export {
  IMPOSTOR_OCT_GRID,
  hemiOctEncode,
  hemiOctDecode,
  bakeProceduralHemiOctImpostorData,
  WGSL_VIRTUAL_MESH_IMPOSTOR_PASS,
  createWebGpuVirtualMeshImpostorPass,
} from './WebGpuVirtualMeshImpostorPass.js';

export {
  VM_SOA_BASE_STRIDE_BYTES,
  VM_AOS_STANDARD_STRIDE_BYTES,
  float32ToHalfBits,
  halfBitsToFloat32,
  encodeOctNormalU16,
  decodeOctNormalU16,
  encodeClusterVerticesSoa,
  decodeClusterVerticesSoa,
  WGSL_VM_SOA_VERTEX_DECODE,
} from './VmVertexSoaCodec.js';

export {
  VM_MATERIAL_BIN_COUNT,
  WGSL_VM_TILE_MATERIAL_BIN_COMPUTE,
  createWebGpuTileMaterialBinner,
} from './WebGpuTileMaterialBinner.js';

export {
  WGSL_UNIFIED_HYBRID_SHADER,
  WGSL_UNIFIED_HYBRID_LOCAL_SHADOW_SHADER,
  createWebGpuUnifiedHybridPass,
} from './WebGpuUnifiedHybridPass.js';

export {
  DEFAULT_VM_ENV_COLORS,
  writeVmEnvColorsToUniform,
  getVmTileCsmFallbackWgsl,
  WGSL_VM_TILE_PBR1_HELPERS,
} from './VirtualMeshTileResolveHelpersWgsl.js';

export {
  VIRTUAL_MESH_MATERIAL_ID_COLORS,
  WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE,
  createWebGpuTileMaterialResolve,
} from './WebGpuTileMaterialResolve.js';

export {
  BVH8_NODE_STRIDE_BYTES,
  BVH8_LEAF_CLUSTER_CAP,
  BVH8_BRANCH_FACTOR,
  buildClusterBvh8ForAssets,
  WGSL_VIRTUAL_MESH_BVH8_TRAVERSE_COMPUTE,
  createWebGpuClusterBvhSubsystem,
} from './VirtualMeshClusterBvh.js';

export {
  VM_FB_OFFSET,
  VM_INSTANCE_STRIDE_BYTES,
  VM_INSTANCE_STRIDE_F32,
  VM_INSTANCE_FLAG_SKINNED,
  VM_INSTANCE_FLAG_ALPHA_TEST,
  VM_INSTANCE_FLAG_WIND_SWAY,
  VM_INSTANCE_FLAG_DYNAMIC,
  VM_SHADOW_MOBILITY_FILTER,
  packVmInstanceTrsInto,
  WGSL_VM_CULL_UNIFORMS_STRUCT,
  WGSL_VM_CORE_DATA_STRUCTS,
  WGSL_VM_FEEDBACK_STRUCT,
  WGSL_VM_MATH_AND_HIZ_FUNCS,
  WGSL_VM_SKINNING_HELPER,
  WGSL_VM_DEBUG_PALETTES,
} from './VmWgslCommon.js';

export {
  DEFAULT_MAX_SKIN_BONES,
  DEFAULT_MAX_SKIN_FRAMES,
  computeDistanceLodAnimRow,
  packBoneMatricesRow,
  buildProceduralHumanoidSkinFrames,
  createWebGpuVirtualMeshSkinning,
} from './WebGpuVirtualMeshSkinning.js';

export {
  WGSL_GTAO_BENT_NORMAL_DECODE_HELPER,
  GLSL300_GTAO_BENT_NORMAL_DECODE_HELPER,
  evaluateHorizonGtaoBentNormalCpu,
  packGtaoBentNormalRgba8Cpu,
  unpackGtaoBentNormalRgba8Cpu,
  WGSL_VM_SS_GTAO_CONTACT_COMPUTE,
  WGSL_VM_SS_GTAO_BLUR_COMPUTE,
  createWebGpuScreenSpaceGtaoPass,
} from './WebGpuScreenSpaceGtaoPass.js';

export {
  MAX_VM_DYNAMIC_LIGHTS,
  MAX_LIGHTS_PER_TILE,
  DYNAMIC_LIGHT_STRIDE_F32,
  WGSL_VM_TILE_LIGHT_CULL_COMPUTE,
  packDynamicLightsToFloat32,
  createWebGpuTileLightCuller,
} from './WebGpuTileLightCuller.js';

export {
  CLUSTER_GRID_X,
  CLUSTER_GRID_Y,
  CLUSTER_GRID_Z,
  CLUSTER_TOTAL_COUNT,
  CLUSTER_TEXELS_PER_CELL,
  CLUSTER_TEX_WIDTH,
  CLUSTER_TEX_HEIGHT,
  CLUSTER_BYTES_PER_CELL,
  CLUSTER_VRAM_BYTES,
  MAX_LIGHTS_PER_CLUSTER,
  DEFAULT_CLUSTER_Z_NEAR,
  DEFAULT_CLUSTER_Z_FAR,
  computeClusterSliceDepthRangeCpu,
  computeClusterSliceIndexCpu,
  computeClusterTexelBaseCpu,
  computeClusterWorldAabbCpu,
  testLightIntersectsClusterAabbCpu,
  WGSL_FT_CLUSTERED_LIGHT_LOOKUP,
  WGSL_VM_DEPTH_MERGE_COMPUTE,
  WGSL_VM_CLUSTER_LIGHT_CULL_COMPUTE,
} from './FtClusteredLightWgsl.js';

export {
  WGSL_VM_WATER_PINGPONG_COMPUTE,
  createWebGpuVirtualMeshWaterPass,
} from './WebGpuVirtualMeshWaterPass.js';

export {
  VM_PICK_RESULT_BYTES,
  WGSL_VM_VIS_PICK_COMPUTE,
  decodeVmPickResult,
  createWebGpuVirtualMeshPicker,
} from './WebGpuVirtualMeshPicker.js';

export { createVirtualMeshDynamicInstancePool } from './VirtualMeshDynamicInstancePool.js';
export { createVirtualMeshPageCache } from './VirtualMeshPageCache.js';
export {
  VM_STREAMING_PROFILES,
  coalescePageRangeRequests,
  predictPrefetchPages,
  createVmStreamingScheduler,
} from './VmStreamingScheduler.js';

export { createFrameBudgetGovernor } from './FrameBudgetGovernor.js';
export { createRenderTargetGenerationPool } from './RenderTargetGenerationPool.js';
export { DEFAULT_WASTELAND_MATERIAL_NAMES, createMaterialArrayRegistry } from './MaterialArrayRegistry.js';
export { WGSL_PROCEDURAL_CONTINENT_EXPAND_FN, appendProceduralContinentChunks } from './ProceduralContinentSource.js';
export { VM_GRAPH_STAGES, assertValidVirtualMeshPass, createVirtualMeshRenderGraph, registerDefaultVirtualMeshPasses } from './VirtualMeshRenderGraph.js';
