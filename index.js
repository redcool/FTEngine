// index.js — FTEngine 根级纯净运行期 12 域聚合导出入口（按需解耦导入，严禁静态引入 L4 开发期 editor/ 与按需扩展 Plugins/）。

// ─── 纯净 12 大运行期标准域 + L0 运行期基础库（13+1 Domain 架构；第 13 域 editor/ 与 Plugins/ 严禁静态导入） ───
export * as foundation from './foundation/index.js';
export * as backendAdapter from './backend-adapter/index.js';
export * as core from './core/index.js';
export * as asyncLoader from './async-loader/index.js';
export * as profiler from './profiler/index.js';
export * as quality from './quality/index.js';
export * as rendering from './rendering/index.js';
export * as physics from './physics/index.js';
export * as physicsGpu from './physics-gpu/index.js';
export * as animation from './animation/index.js';
export * as ai from './ai/index.js';
export * as world from './world/index.js';
export * as gameplay from './gameplay/index.js';
export * as audio from './audio/index.js';
export * as network from './network/index.js';
export * as input from './input/index.js';
export * as ui from './ui/index.js';

// ─── L3 顶层全栈统一门面与渲染管线 ───
export {
  createFtWorldRenderPipeline, PIPELINE_TEXTURE_UNIT_BUDGET, WEBGL2_MAX_TEXTURE_UNITS,
} from './rendering/pipeline/FtWorldRenderPipeline.js';
export { createShaderWarmupManager, WARMUP_MODES } from './rendering/pipeline/ShaderWarmupManager.js';
export {
  createPsoPrewarmRegistry, createProgramRecompileGuard, runPsoMicroDrawWarmup,
  BUILTIN_PSO_ARCHETYPES, STANDALONE_6_PSO_ARCHETYPES,
} from './rendering/pipeline/PsoPrewarmRegistry.js';
export {
  FT_SRP_PER_OBJECT_PAYLOAD_BYTES, FT_SRP_PER_OBJECT_PAYLOAD_FLOATS, FT_SRP_DEFAULT_ALIGN_BYTES,
  WGSL_FT_SRP_SINGLE_OBJECT_SHADER, computeSrpNormalMatrix3x4Into, resolveSrpShaderVariantKey,
  createFtSrpPerObjectBuffer, createFtSrpSingleObjectBatcher,
} from './rendering/pipeline/FtSrpSingleObjectBatcher.js';
export {
  FT_SRP_PER_MATERIAL_DEFAULT_BYTES, FT_SRP_PER_MATERIAL_MAX_BYTES, FT_SRP_FIELD_FLOATS,
  compileSrpMaterialSchema, createFtSrpPerMaterialBuffer,
} from './rendering/pipeline/FtSrpPerMaterialBuffer.js';
export {
  GPU_TEXTURE_FORMATS, FT_TEXTURE_SEMANTIC_PROFILES, UI_TEXTURE_ALLOWED_FORMATS, UI_TEXTURE_FORBIDDEN_FORMATS,
  DUAL_NORMAL_ALLOWED_FORMATS, DUAL_NORMAL_FORBIDDEN_FORMATS, probeGpuTextureFormatCapabilities,
  resolveDefaultCompressedTexturePolicy, resolveOptimalTextureFormat, validateUiTextureFormat, validateDualNormalFormat,
} from './rendering/common/GpuTextureAndBufferTools.js';
export {
  FT_UI_TEXTURE_FORMATS, FT_UI_FORBIDDEN_VK_FORMATS, resolveUiCompressedTarget,
  estimateUiTextureVramBytes, deriveUiKtx2CandidateUrl, createFtUiCompressedTextureLoader,
} from './ui/FtUiCompressedTextureLoader.js';
export {
  SCENE_RENDER_TRACKS, resolveAutoRenderTrack, createSceneRenderTrackDispatcher,
} from './rendering/pipeline/SceneRenderTrackDispatcher.js';
export { createFtSceneGraphRenderBridge } from './rendering/pipeline/FtSceneGraphRenderBridge.js';
export { createFtUnifiedSceneRenderer } from './rendering/pipeline/FtUnifiedSceneRenderer.js';
export { XRAY_VIEW_MODES, createSceneXRayViewModeController } from './rendering/common/SceneXRayViewModeController.js';
export { createFtEngineLite } from './rendering/pipeline/createFtEngineLite.js';
export {
  FT_RT_KEYS, FT_DRAW_TRACKS, FT_LOOP_MODES, FT_RENDER_STAGES, FT_RENDER_STAGE_NAMES, FT_RENDER_STAGE_ORDER,
  FT_RENDER_QUEUE, FT_RENDER_QUEUE_RANGES, FT_TRANSPARENT_MODES, DEFAULT_SFC_PIPELINE_RECIPE,
  normalizeRenderStage, getRenderStageName, normalizeQueueRange, matchesRenderQueue, isTransparentQueueRange,
  resolveTransparentMode, inferFeatureRenderStage, sortDrawItemsForQueue,
  createDefaultFtRenderPipeline, createFtGraphicsBootstrap, createFtUncappedFrameLoop, installFtUncappedRafBridge,
  FT_SENSOR_FORMATS, FT_LENS_PROJECTION_MODELS, clampLensScalar, resolveSensorDimensions,
  computePhysicalFovDegrees, computeThinLensCoCDiameter, projectPointWithLensModel,
  haltonSequence, mapUnitSquareToApertureDisk, computeApertureJitteredPose,
  FT_PHYSICAL_LENS_SCHEMA, FT_LOCAL_LENS_MODES, FT_PHYSICAL_LENS_PRESETS,
  packPhysicalLensUniforms, createFtPhysicalLensCamera, FTPhysicalLensCamera,
  FT_HIGH_FPS_QUALITY_SCHEMA, DEFAULT_HIGH_FPS_QUALITY_PRESET_ID, FT_HEAVY_EFFECT_FLAGS,
  FT_HIGH_FPS_PRESET_ORDER, FT_HIGH_FPS_QUALITY_PRESETS, resolveHighFpsQualityPreset,
  assertLowThermalDefaults, listHighFpsQualityPresets,
} from './foundation/render-pipeline/index.js';
export {
  FT_CLOUD_SHADOW_DEFAULTS, evaluateFtCloudShadowCpu, packFtCloudShadowUniforms,
  WGSL_FT_CLOUD_SHADOW_PROJECTION_SNIPPET, GLSL300_FT_CLOUD_SHADOW_PROJECTION_SNIPPET,
  createFtCloudShadowController,
  computeAtmosphereSkyRayCpu, buildAtmosphereSkyRayWgsl,
  evaluateSky1DualLayerCloudsCpu, buildSky1DualLayerCloudsWgsl,
} from './foundation/atmosphere/index.js';
export {
  DEFAULT_SHADOW_COLOR, normalizeShadowColor, hasEffectiveShadowColor, deriveLegacyShadowStrength,
  evaluateShadowColorFactorCpu, packShadowColorRgb24Float, unpackShadowColorRgb24Float,
  combineOpaqueAndTransmittanceShadow, WGSL_FT_SHADOW_COLOR_HELPER, GLSL300_FT_SHADOW_COLOR_HELPER,
  FT_SHADOW_TRANSMITTANCE_RESOLUTION, FT_SHADOW_TRANSMITTANCE_FORMAT, FT_SHADOW_TRANSMITTANCE_VRAM_BYTES,
  FT_SHADOW_TRANSMITTANCE_DEFAULTS, FT_SHADOW_CUTOFF_QUEUE_RANGE, FT_SHADOW_CUTOFF_DEFAULTS,
  buildShadowTransmittancePipelineConfig, evaluateTransmittanceStackCpu, shouldRunShadowCasterCutoff,
  WGSL_FT_SHADOW_TRANSMITTANCE_PASS, WGSL_FT_SHADOW_TRANSMITTANCE_SAMPLER_HELPER,
  GLSL300_FT_SHADOW_TRANSMITTANCE_VERT, GLSL300_FT_SHADOW_TRANSMITTANCE_FRAG,
  WGSL_FT_SHADOW_CASTER_CUTOFF_PASS, GLSL300_FT_SHADOW_CASTER_CUTOFF_VERT, GLSL300_FT_SHADOW_CASTER_CUTOFF_FRAG,
  createFtShadowTransmittanceAndCutoffPass,
} from './foundation/shadows/index.js';
export {
  FT_BOX_POST_EFFECT_PRESETS, WGSL_FT_BOX_POST_EFFECTS_COMPUTE, GLSL300_FT_BOX_POST_EFFECTS_VERT,
  GLSL300_FT_BOX_POST_EFFECTS_FRAG, evaluateBoxPostEffectPixelCpu, FT_BOX_POST_UNIFORM_BYTES,
  FT_BOX_POST_STORAGE_BUFFER_COUNT, createFtBoxPostEffectsPass,
} from './rendering/box-render/index.js';
export {
  WGSL_PHYSICAL_LENS_OPTICAL_COMPUTE, GLSL300_PHYSICAL_LENS_VERT, GLSL300_PHYSICAL_LENS_FRAG,
  linearizePhysicalLensDepthCpu, evaluatePhysicalLensPixelCpu, PHYSICAL_LENS_UNIFORM_BYTES,
  PHYSICAL_LENS_STORAGE_BUFFER_COUNT, createWebGpuPhysicalLensPass,
} from './rendering/post-process/index.js';
export {
  buildUnifiedWaterCubeGeometryData, evaluateUnifiedCubeVertexCpu, WGSL_FTWATER_UNIFIED_CUBE_SHADER,
  CREST_OCEAN_FFT_CASCADES, computeShallowWaterDispersion, computeFiniteDiffSharpNormalsCpu,
  createPersistentFoamState, stepPersistentFoamCascadeCpu, FT_WATER_FLOW_PRESETS, evaluateFlowMapDualPhaseCpu,
  createFtWaterFlowMapTexture, FT_WATER_KTX2_TIERS, resolveWaterKtx2CompressionProfile,
  computeWaterBakedVramComparison, tryLoadWaterKtx2FromManifest, FT_WATER2_TRACKS, FT_WATER2_BAKED_TIERS,
  createFtWater2DualTrackController, mountFtWater2ToThree,
  FT_WATER_BODY_PRESETS, evaluateWetnessPbrOverride, createFtWaterInteractionAndPhysics,
} from './rendering/water/index.js';
export { FT_ASYNC_PRIORITIES, FT_ASYNC_STRATEGY_IDS, createFtAsyncAssetLoader } from './async-loader/index.js';
export {
  LAYER_WORLD, LAYER_VIEWMODEL, LAYER_MINIMAP_ICON, LAYER_WATER, LAYER_VFX, LAYER_UI3D,
  FT_CAMERA_LAYERS, FT_CAMERA_TYPES, FT_SPLIT_PRESETS, createFtRenderCameraStack,
  createFtPipRenderTargetPool, computeSplitScreenLayout, computeCompensatedVerticalFov,
} from './rendering/camera-stack/index.js';

// ─── L0 GPU 粒子 VFX / OBB 延迟贴花、光照、阴影与场景图 ───
export {
  FT_VFX_WORKGROUP_SIZE, FT_VFX_CURVE_STOPS, FT_VFX_STORAGE_BUFFER_COUNT, FT_VFX_UNIFORM_FLOATS,
  WGSL_FT_GPU_VFX_SIM_COMPUTE, WGSL_FT_GPU_VFX_BILLBOARD_RENDER, packVfxSimUniformsToFloat32, createWebGpuVfxDispatcher,
  FT_VFX_MODULE_TYPES, FT_VFX_PRESET_GRAPHS, FT_VFX_DEFAULT_CAPACITY, FT_GPU_PARTICLE_ENGINE_NAME, compileVfxGraphSpec,
  resampleScalarCurve8, resampleColorCurve8, sampleCurlNoise3DCpu, createFtGpuVfxGraph, createFtGpuParticleGraph,
  FT_DECAL_DEFAULT_CAPACITY, FT_DECAL_GPU_STRIDE_F32, FT_DECAL_STORAGE_BUFFER_COUNT, FT_DECAL_KINDS,
  buildObbBasisFromQuaternion, buildQuaternionFromSurfaceNormal, computeObbDecalProjectionCpu,
  WGSL_FT_DEFERRED_DECAL_OBB_EVAL, GLSL_FT_DEFERRED_DECAL_OBB_EVAL, createFtDeferredDecalSystem,
} from './foundation/vfx/index.js';
export {
  FT_PARTICLE_PHYSICS_WORKGROUP_SIZE, FT_PARTICLE_PHYSICS_STORAGE_BUFFER_COUNT, FT_PARTICLE_PHYSICS_MAX_CAPSULES,
  FT_PARTICLE_PHYSICS_UNIFORM_FLOATS, WGSL_FT_PARTICLE_PHYSICS_XPBD_COMPUTE, packParticlePhysicsUniforms,
  createWebGpuParticlePhysicsDispatcher, FT_PARTICLE_BODY_TYPES, FT_PARTICLE_MAX_BODIES, FT_PARTICLE_BODY_STRIDE_FLOATS,
  FT_PARTICLE_EXTENDED_STORAGE_BUFFER_COUNT, WGSL_FT_PARTICLE_BODY_SOLVE_COMPUTE,
  FT_PARTICLE_FLAG_ACTIVE, FT_PARTICLE_FLAG_PINNED, FT_PARTICLE_FLAG_RIGID, FT_PARTICLE_FLAG_SOFT, FT_PARTICLE_FLAG_CLOTH, FT_PARTICLE_FLAG_BUOYANT,
  projectBoundsAndCapsulesCpu, compileDistanceAdjacencyLinks, stepParticlePhysicsSubstepCpu,
  runRigidAndSoftBodiesSlice, evaluateBreakableAdhesionBonds, writeParticleBodyStateSlot,
  buildRigidBoxIntoStepper, buildSoftBodyIntoStepper, buildClothGridIntoStepper,
  extractRotation3x3, solveDistancePairPos64, solveShapeClustersPos64,
  XPBD_HASH_TABLE_SIZE, hashXpbdCellCoords, rebuildXpbdSpatialHash, solvePbfFluidDensityKernel, solveXpbdCollisionsAndCapsules,
  FT_PARTICLE_STEPPER_STATS_SCHEMA, FT_PARTICLE_PHYSICS_JOB_TYPE, FT_PARTICLE_STEPPER_BACKENDS,
  createFtParticlePhysicsStepper, FT_PARTICLE_PHYSICS_BENCHMARK_SCHEMA, createDeterministicWebGpuComputeProbeDevice,
  populateStandardMixedParticleScene, measureMaxSoaPositionDrift, runFtParticlePhysicsDualBenchmark,
} from './foundation/physics-core/index.js';
export {
  FtGameObject, FtComponent, FtScriptBehavior, FtSceneGraphWorld, FtEcsComponentPool, FtEcsStorage,
  FT_FIELD_TYPES, FT_TRANSACTION_OPS, FT_SCENE_DOCUMENT_VERSION, createFtEcsComponentPool, createFtEcsStorage,
  defineComponentSchema, createFtComponentRegistry, createFtPrefabLibrary, createFtSceneTransactionBus,
  createFtSceneMigrationRegistry, serializeWorld, deserializeWorld, hotSwapScriptClass,
  FT_HIERARCHY_NODE_SCHEMA, FT_HIERARCHY_NODE_KINDS, inferFtHierarchyNodeKind, computeActiveInHierarchyMap,
  buildFtHierarchyTreeSnapshot, flattenFtHierarchySnapshot, FT_GIZMO_SETTINGS_SCHEMA, FT_GIZMO_CATEGORY_KEYS,
  FT_GIZMO_COLOR_MODES, FT_GIZMO_SETTINGS_LIMITS, createDefaultFtGizmoSettings, normalizeFtGizmoSettings, resolveFtGizmoCategoryStyle,
} from './foundation/scene-graph/index.js';
export {
  DEPTH_ONLY_BOX_LIGHT_SHAPES, DEPTH_ONLY_BOX_LIGHT_STRIDE_F32, DEPTH_ONLY_BOX_LIGHT_STRIDE_BYTES,
  createDepthOnlyBoxLightSpec, packDepthOnlyBoxLightFloat32, evalDepthOnlyBoxLightCpu,
  WGSL_DEPTH_ONLY_BOX_LIGHT_OVERLAY, GLSL300_DEPTH_ONLY_BOX_LIGHT_OVERLAY,
} from './foundation/pbr-core/FtDepthOnlyBoxLightOverlay.js';
export {
  FT_REFRACTION_STORAGE_BUFFER_COUNT, FT_TRANSLUCENCY_PRESETS, computeSchlickFresnelFromIorCpu,
  computeRefractionScreenUvCpu, computeWboitWeightCpu, evalTranslucencyWboitCpu,
  WGSL_FT_TRANSLUCENCY_REFRACTION_WBOIT, GLSL300_FT_TRANSLUCENCY_REFRACTION_WBOIT,
} from './foundation/pbr-core/FtTranslucencyRefractionWgsl.js';
export {
  FT_TEXTURE_PRIORITY, FT_VRAM_BUDGET_PRESETS_MB, computeMaxMipLevel,
  computeTextureMipChainBytes, computeDesiredMipLevel, createFtTextureMipmapBudgeter,
} from './foundation/streaming/index.js';
export {
  FT_TERRAIN_SCHEMA, FT_TERRAIN_SPLAT_CHANNELS, WGSL_FT_TERRAIN_SPLAT_TRIPLANAR, GLSL300_FT_TERRAIN_SPLAT_TRIPLANAR,
  normalizeSplatWeights4, computeTriplanarBlendWeights, computeCliffTriplanarFactor,
  buildProceduralHeightAndSplatField, createFtTerrainClipmapAndSplatSystem,
} from './foundation/terrain/index.js';
export {
  FT_FOLIAGE_SCHEMA, FT_FOLIAGE_MAX_INTERACTORS, FT_FOLIAGE_INSTANCE_STRIDE_FLOATS, FT_FOLIAGE_UNIFORM_FLOATS, FT_FOLIAGE_SPECIES,
  WGSL_FT_FOLIAGE_WIND_VERTEX, GLSL300_FT_FOLIAGE_WIND_VERTEX, computeSmoothDensityKeepRatio,
  evaluateFoliageVertexDisplacement, createFtInstancedFoliageAndWindSystem,
} from './foundation/foliage/index.js';
export {
  FT_THERMAL_SCALER_SCHEMA, FT_THERMAL_STATES, FT_THERMAL_SCALE_LADDER,
  resolveThermalRenderPolicy, createFtMobileThermalResolutionScaler,
} from './quality/FtMobileThermalResolutionScaler.js';
export {
  CLUSTER_GRID_X, CLUSTER_GRID_Y, CLUSTER_GRID_Z, CLUSTER_TOTAL_COUNT, CLUSTER_VRAM_BYTES, MAX_LIGHTS_PER_CLUSTER,
  computeClusterSliceDepthRangeCpu, computeClusterSliceIndexCpu, computeClusterTexelBaseCpu,
  computeClusterWorldAabbCpu, testLightIntersectsClusterAabbCpu,
  WGSL_FT_CLUSTERED_LIGHT_LOOKUP, WGSL_VM_DEPTH_MERGE_COMPUTE, WGSL_VM_CLUSTER_LIGHT_CULL_COMPUTE,
} from './foundation/virtual-mesh/FtClusteredLightWgsl.js';
export {
  DEFAULT_SHADOW_ATLAS_SIZE, FALLBACK_SHADOW_ATLAS_SIZE, MAX_SHADOW_ATLAS_TILES, SHADOW_ATLAS_META_STRIDE_F32,
  SHADOW_TILE_MODES, selectPrimaryAndAdditionalDirLights, buildTexelSnappedDirOrthoMatrix, verifyShadowAtlasNoOverlap,
  allocateAdaptiveShadowAtlasTiles, WGSL_SHADOW_ATLAS_TILE_CLEAR_VERT, WGSL_SHADOW_ATLAS_SAMPLER_HELPER,
} from './foundation/virtual-mesh/FtShadowAtlasAllocator.js';
export { WGSL_SHADOW_ATLAS_TILE_COPY_SHADER } from './foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js';
export {
  FT_SHADOW_BACKENDS, FT_SHADOW_RESOLUTION_MODES, MAX_WEBGL2_LOCAL_SHADOW_SLICES, FT_SHADOW_TIER_POLICY,
  resolveAdaptiveShadowAtlasResolution, getShadowTierSpec, selectWebGl2LocalShadowLights,
} from './foundation/virtual-mesh/FtShadowTierPolicy.js';
export { testCasterIntersectsShadowTile, createFtShadowStaticDynamicCache } from './foundation/virtual-mesh/FtShadowStaticDynamicCache.js';
export {
  FT_PRIMITIVE_TYPES, buildCubeMesh, buildSphereMesh, buildCapsuleMesh, buildCylinderMesh, buildPlaneMesh, buildPrimitiveMesh,
} from './foundation/virtual-mesh/FtPrimitiveMeshBuilder.js';
export {
  VSM_SHADOW_MODES, VSM_VIRTUAL_RESOLUTION, VSM_PAGE_SIZE, VSM_VIRTUAL_PAGES_PER_SIDE, VSM_CLIPMAP_LEVELS,
  VSM_CLIPMAP_PAGES_TOTAL, VSM_DEFAULT_CLIPMAP_HALF_EXTENTS, VSM_MAX_EXTRA_VIRTUAL_MAPS, VSM_PAGE_DEBUG_STATES,
  normalizeVsmShadowMode, buildVsmLightBasis, buildVsmOrthoMatrix, packVsmPageTableEntry, unpackVsmPageTableEntry,
  createFtVirtualShadowMapAllocator,
} from './foundation/virtual-mesh/FtVirtualShadowMapAllocator.js';
export {
  WGSL_VSM_PAGE_REQUEST_COMPUTE, WGSL_VSM_PAGE_CLEAR_VERT, WGSL_VSM_PAGE_COPY_SHADER, WGSL_VSM_SHADOW_SAMPLER_HELPER,
} from './foundation/virtual-mesh/FtVirtualShadowMapWgsl.js';
export { createWebGpuVirtualShadowMapPass } from './foundation/virtual-mesh/WebGpuVirtualShadowMapPass.js';
export { VM_INSTANCE_FLAG_DYNAMIC, VM_SHADOW_MOBILITY_FILTER } from './foundation/virtual-mesh/VmWgslCommon.js';
export {
  WGSL_CSM_STATIC_DEPTH_COPY_SHADER, CSM_CASCADE_ACTIONS, planCsmCascadeActions,
  createCsmStaticLayerResources, createCsmStaticLayerResources as createWebGpuVirtualMeshCsmStaticLayer,
} from './foundation/virtual-mesh/WebGpuVirtualMeshCsmStaticLayer.js';

// ─── L2 物理、音频、输入、动画、AI、联机、大世界、运行时 UI、剖析器与跨框架抽象层 ───
export {
  FT_VEHICLE_SURFACE_TYPES, FT_VEHICLE_SURFACE_PROFILES, FT_DEFAULT_VEHICLE_CONFIG,
  FtVehicleSuspensionSystem, createFtVehicleSuspensionSystem, createKccSweepFromColliders,
  createFtKinematicCharacterController, createFtPhysicsJobStepper,
  FT_MAX_COLLISION_LAYERS, FT_COLLISION_MATRIX_SCHEMA, FT_DEFAULT_COLLISION_LAYER_NAMES, FT_COLLISION_MATRIX_PRESETS,
  FtCollisionLayerMatrix, createFtCollisionLayerMatrix, FT_PHYSICS_MATERIAL_SCHEMA, FT_MATERIAL_COMBINE_MODES,
  FT_STANDARD_PHYSICS_MATERIALS, combinePhysicsScalar, FtPhysicsMaterialLibrary, createFtPhysicsMaterialLibrary,
  PARTIAL_RAGDOLL_PHASES, PARTIAL_RAGDOLL_CURVES, evaluateGetUpBlendCurve,
  FT_BALLISTICS_STATS_SCHEMA, FT_BALLISTICS_MODES, createFtBallisticsAndMissileSystem,
  FT_ROPE_STATS_SCHEMA, createFtRopeAndCableSystem,
  FT_FRACTURE_STATS_SCHEMA, FT_FRACTURE_STATES, createFtDestructibleFractureSystem,
  FT_RIGID_STACK_STATS_SCHEMA, createFtRigidBodyStackingSolver,
  FT_SHADOW_MOBILITY_SCHEMA, FT_SHADOW_MOBILITY, FtShadowMobilityTracker, createFtShadowMobilityTracker,
} from './physics/index.js';
export { evaluateObbEdgeEdgeSat, closestPointsOnTwoSegments } from './physics/FtRigidEdgeSatHelper.js';
export {
  FT_OCCLUSION_CURVE, FT_REVERB_ZONE_PROFILES, FT_MIXER_BUS_IDS, FT_AUDIO_MIXER_SNAPSHOTS,
  FT_DEFAULT_DUCKING_RULES, FT_AUDIO_SOURCE_FLAGS, FtAudioOcclusionSolver, createFtAudioOcclusionSolver,
  FtReverbZoneManager, createFtReverbZoneManager, FtAudioMixerSnapshots, createFtAudioMixerSnapshots,
  FtSoundCueLibrary, createFtSoundCueLibrary, FtAudioSourceSoaPool, createFtAudioSourceSoaPool,
  computeImpactAcousticParams, createFtImpactSurfaceAudioBridge,
} from './audio/index.js';
export {
  FT_GAMEPAD_PROFILES, detectGamepadProfile, applyRadialDeadzoneCurve, createFtGamepadAndHapticsAdapter,
  FT_INPUT_REBIND_STORAGE_KEY, DEFAULT_FT_REBIND_MAP, createFtInputBuffer, createFtInputRebindStore,
  DEFAULT_MIXED_DEVICE_DEBOUNCE_MS, DEFAULT_INPUT_ACCESSIBILITY_PROFILE, createMixedDevicePromptDebouncer, createInputAccessibilityProfile,
  FT_AGENT_PLAYTEST_RECORDING_SCHEMA, FT_AGENT_PLAYTEST_STATE_SCHEMA, FT_AGENT_ACTION_MAP,
  resolveAgentActionBit, createFtAgentPlaytestInputProvider,
} from './input/index.js';
export {
  FT_BLEND_TREE_2D_MODES, createFtBlendTreeOutSlot, createFtBlendTree1D, createFtBlendTree2D,
  FT_LAYER_BLEND_MODES, createFtAnimLayerMask, createFtAnimNotifyTrack, extractRootMotionDelta,
} from './animation/index.js';
export {
  FT_AI_CROWD_JOB_TYPE, createFtAiWorkerBatchScheduler, FT_AI_ALERT_LEVELS, FT_AUDIO_EVENT_PROFILES,
  computePerceivedAudioStimulus, createFtAudioPerceptionBridge, FT_AI_DEBUG_SNAPSHOT_SCHEMA,
  buildFtAiDebugSnapshot, validateFtAiDebugSnapshot,
} from './ai/index.js';
export {
  FT_NET_TRANSPORT_MODES, FT_NET_CHANNEL_STATES, FT_NET_FRAME_TYPES, FT_NET_DEBUG_SNAPSHOT_SCHEMA,
  FT_NET_FRAME_MAGIC, FT_NET_FRAME_HEADER_BYTES, computeReconnectBackoffMs, encodeNetFrame, decodeNetFrame,
  createFtNetTransportChannel, createFtLoopbackNetPair, FtLoopbackNetPair, defaultFtPredictionStep,
  createFtClientPredictionReconciler, createFtLagCompensationHistory, FT_LOBBY_STATES,
  FT_LOBBY_MIN_PLAYERS_CAP, FT_LOBBY_MAX_PLAYERS_CAP, createFtLobbyMatchmaker,
  FT_NET_REPLICATION_MAGIC, FT_NET_REPLICATION_VERSION, FT_NET_ROLES, DEFAULT_REPLICATED_CHARACTER_PROPS,
  resolveClientNetRole, createFtNetReplicationGraph, FT_NET_RPC_TYPES, FT_NET_RPC_RELIABILITY, createFtNetRpcRouter,
  encodeInputCommand16B, decodeInputCommand16B, FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA, FT_ROOM_WIRE_KINDS, createFtAuthoritativeRoomServer,
} from './network/index.js';
export {
  PACKET_HEADER_BYTES, ACTOR_ENTRY_HEADER_BYTES, ROLE_TO_CODE, CODE_TO_ROLE,
  encodeReplicationDeltaBinary, decodeReplicationDeltaBinary,
} from './network/FtNetDeltaCodec.js';
export { createFtNodeWebSocketServer } from './network/FtNodeWebSocketServer.js';
export {
  WS_GUID, DEFAULT_MAX_MESSAGE_BYTES, encodeWsTextBytes, encodeWsCloseCode,
  encodeWsServerFrame, createWsConnectionParser,
} from './network/FtWsFrameCodec.js';
export {
  FT_PARTITION_CELL_STATES, createFtWorldPartitionStreamer, FT_POOL_OVERFLOW_POLICIES,
  createFtRuntimeObjectPool, createFtRuntimeObjectPoolRegistry, FtRuntimeObjectPoolRegistry,
  FT_SEQUENCER_SCHEMA_VERSION, FT_SEQUENCER_SNAPSHOT_SCHEMA, FT_SEQUENCER_TRACK_TYPES, FT_SEQUENCER_INTERPOLATIONS,
  FT_SEQUENCER_PLAY_STATES, validateFtSequenceAsset, normalizeFtSequenceAsset, createFtSequenceAsset,
  serializeFtSequenceAsset, deserializeFtSequenceAsset, evaluateCatmullRomScalar, evaluateHermiteScalar,
  evaluateKeyframeTrackAtTime, evaluateFtSequenceAtTime, createFtSequencerPlayer,
  FT_SAVE_SLOT_ENVELOPE_MAGIC, FT_SAVE_SLOTS_SNAPSHOT_SCHEMA, computeCrc32Checksum,
  createIndexedDbSaveAdapter, createFtSaveGameSlotManager,
} from './world/index.js';
export {
  FT_LENS_ACCUM_MODES, FT_LENS_ACCUM_TRIGGERS, mapUnitSquareToConcentricDisk, sampleHaltonApertureDisk,
  createFtLensTemporalAccumController, FT_PHYSICAL_LENS_STATE_SCHEMA,
  FT_CAMERA_TYPES as FT_PHYSICAL_LENS_CAMERA_TYPES, FT_PHYSICAL_LENS_SENSOR_PRESETS,
  FT_PHYSICAL_LENS_PRESETS as FT_WORLD_PHYSICAL_LENS_PRESETS,
  FtPhysicalLensCameraComponent, createFtPhysicalLensCameraComponent,
} from './world/camera/index.js';
export {
  buildDefaultLocalLensParams, computeDerivedLensOptics, evaluateThinLensCoC,
} from './world/camera/FtPhysicalLensPresets.js';
export {
  readPoint3Into, applyPhysicalLensParamsPatch, syncPhysicalLensExternalBindings, buildPhysicalLensStateSnapshot,
} from './world/camera/FtPhysicalLensBindingHelper.js';
export {
  FT_HIGH_FPS_THERMAL_BUDGET_SCHEMA, FT_THERMAL_STATES as FT_HIGH_FPS_THERMAL_STATES,
  FT_THERMAL_BANDS, FT_BUDGET_STATUS, FT_THERMAL_LADDER_SPECS, createFtHighFpsThermalBudgetGovernor,
  FT_SPLIT_SCREEN_POLICY_SCHEMA, FT_SPLIT_SCREEN_LAYOUTS, computeSplitScreenBudgetPolicy,
  createFtSplitScreenBudgetPolicy,
} from './world/performance/index.js';
export {
  FT_TRANSACTION_SERVICE_SCHEMA, createFtTransactionService,
  FT_SCENE_ENTITY_KINDS, FT_SCENE_MUTATION_GATEWAY_SCHEMA, normalizeSceneEntityKind,
  createFtInMemorySceneStore, createFtSceneMutationGateway,
  FT_TRANSACTION_AUDIT_SCHEMA, assertGatewayCoversAllEntityKinds,
  createGuardedMutationHandlers, auditSourceForUntrackedDeletes,
} from './world/transaction/index.js';
export {
  FT_GAS_SNAPSHOT_SCHEMA, FT_EFFECT_STACK_POLICIES, FT_DEFAULT_GAS_ATTRIBUTES,
  createFtGameplayTagContainer, createFtGameplayAbilityAndTagSystem,
  FT_QUEST_DIALOGUE_SNAPSHOT_SCHEMA, FT_QUEST_STATES, createFtQuestAndDialogueGraph,
} from './gameplay/index.js';
export {
  FT_LOCALIZATION_SNAPSHOT_SCHEMA, interpolateLocalizedTemplate, createFtLocalizationTable,
} from './core/FtLocalizationTable.js';
export {
  FT_FOCUS_DIRECTIONS, computeSpatialCandidateScore, createFtGamepadSpatialFocusNavigator,
  FT_HUD_BADGE_CODES, createFtWorldSpaceHudCanvasBatcher, createFtRuntimeMinimapWidget,
  createFtRuntimeInventoryGridWidget, createFtRuntimeQuestTrackerWidget,
} from './ui/index.js';
export {
  FT_FLAME_PROCESS_IDS, FT_FLAME_CPU_THREADS, FT_FLAME_GPU_THREADS, createFtCpuGpuFlameGraphExporter,
} from './profiler/index.js';
export {
  FT_WEB3D_CONTRACT_VERSION, FT_COLOR_SPACES, FT_TONE_MAPPINGS, FT_SHADOW_MAP_TYPES,
  FT_TEXTURE_FILTERS, FT_TEXTURE_WRAPS, FT_TEXTURE_FORMATS, FT_TEXTURE_TYPES, FT_MATERIAL_SIDES,
  FT_DRIVER_REQUIRED_METHODS, FT_MATH_REQUIRED_METHODS, normalizeColorSpace, normalizeToneMapping,
  normalizeShadowMapType, validateWeb3dBackendDriver, assertValidWeb3dBackendDriver, isThreeNamespaceLike,
  createBackendRegistry, registerBackendDriver, unregisterBackendDriver, listRegisteredBackendDrivers,
  resolveBackendDriver, setActiveBackendDriver, getActiveBackendDriver, createBackendAdapter, resetBackendRegistry,
  createFtMockWeb3dDriver, createFtThreeBackendDriver, parseThreeRevision, createThreeCompatDiagnostics,
  resolveRenderingBackend, makeBackendVec2, makeBackendVec3, makeBackendVec4, makeBackendMat4,
  makeBackendColor, makeBackendQuat, makeBackendEuler, makeBackendFrustum, makeBackendSphere,
  makeBackendGroup, makeBackendMesh, makeBackendInstancedMesh, makeBackendShaderMaterial, makeBackendPbrMaterial,
  makeBackendPerspectiveCamera, makeBackendDataTexture, makeBackendRenderTarget, makeBackendStandaloneDepthTexture,
  makeBackendBoxGeometry, attachBackendBufferAttribute, makeBackendDirectionalLight, makeBackendDepthMaterial,
  getBackendShaderChunkTable, getBackendNoToneMappingConst, hasBackendHalfFloatSupport, canBackendAllocatePostProcessGpu,
  makeBackendBufferGeometry, makeBackendBufferAttribute, makeBackendPlaneGeometry, makeBackendSphereGeometry,
  makeBackendScene, makeBackendShaderMaterialWithBlending, configureBackendTextureSampling, makeBackendImageTexture,
  hasBackendImageTextureCtor, makeBackendManagedTexture, canBackendBakePmrem, makeBackendPmremGenerator,
  hasBackendInstancedMeshCtor, hasBackendDataArrayTextureCtor, hasBackendDepthRtCtors,
  canBackendMountTerrainOrWater, canBackendMountShellFur, resolveBackendNoBlending,
  makeBackendColorLinear, makeBackendObject3D, makeBackendOrthoCamera, makeBackendLightProbe,
  makeBackendInstancedBufferGeometry, makeBackendInstancedBufferAttribute, makeBackendData3DTexture,
  makeBackendRgbaArrayTexture, makeBackendDepthCaptureTarget, makeBackendTerrainSurfaceMaterial, makeBackendRawOrShaderMaterial,
} from './backend-adapter/index.js';
export {
  FT_WATER_FFT_WORKER_SCHEMA, buildWaterFftWorkerSource, createFtWaterFftWorkerClient,
} from './rendering/water/index.js';
export {
  FT_DUAL_BACKEND_PARITY_SCHEMA, FT_DUAL_BACKEND_STACK_CONTRACTS, computeCanonicalParityHash,
  createFtDualBackendParitySceneDescriptor, validateParitySceneEquivalence, computeDualBackendParityReport,
  FT_ENV_FX_BRIDGE_SCHEMA, FT_ENV_FX_MAX_STORAGE_BUFFERS, createFtEnvironmentAndFxRenderBridge,
  createFtWaterAndParticleBridgeExt, FT_PARITY_COLOR_CALIBRATION_SCHEMA, FT_PARITY_COLOR_CALIBRATION_DEFAULTS,
  FT_LEGACY_UNALIGNED_BACKEND_PRESETS, normalizeParityColorCalibration, evaluateAcesFilmicChannel,
  evaluateGtToneChannel, evaluateParityColorPipelineCpu, measureDualBackendColorDrift,
  FT_PARITY_IMAGE_DIFF_SCHEMA, FT_PARITY_IMAGE_DIFF_DEFAULTS, computeParitySsimAndDelta,
} from './rendering/parity/index.js';
export {
  FT_SYSTEMS_BACKEND_CONTRACT_VERSION, isSystemsBackendDriver, wrapLegacyThreeNamespaceAsDriver, resolveSystemsBackendAdapter,
} from './core/FtBackendAdapterBridge.js';
