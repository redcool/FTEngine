// PipelineSubsystemFactory.js — FtWorldRenderPipeline 全栈子系统装配、事件绑定与统一生命周期回收单元（SPEC-ENG-KISS-001）。

import { ENGINE_EVENTS, createEngineEventBus } from '../../core/EngineEventBus.js';
import { createUnifiedSceneSpatialIndex } from '../../core/scene-spatial/UnifiedSceneSpatialIndex.js';
import { createThreeRingStreamingController } from '../../core/streaming/ThreeRingStreamingController.js';
import { createFtProfiler } from '../../profiler/FtProfiler.js';
import { QUALITY_TIERS, createDynamicResolutionScaler, createQualityController } from '../../quality/index.js';
import { attachContextLossHandlers } from '../device/GraphicsCapabilityProbe.js';
import { createSphereFogSystem } from '../pbr/SphereFogSystem.js';
import { NORMAL_MRT_MODES, createHybridForwardNormalPass } from '../pbr/HybridForwardNormalPass.js';
import { createBoxSceneFog, BOX_SCENE_FOG_ALGORITHMS } from '../box-render/BoxSceneFog.js';
import { createSpotShadowAtlas } from '../shadows/SpotShadowAtlas.js';
import { createDualParaboloidPointShadowSystem } from '../shadows/DualParaboloidPointShadow.js';
import { TONE_MAP_PRESETS, createToneMappingController } from '../post-process/ToneMapping.js';
import { AA_MODES, createAntiAliasingController } from '../post-process/AntiAliasing.js';
import { createGtaoLitePass } from '../post-process/GtaoLitePass.js';
import { createSimpleBloomPass, SIMPLE_BLOOM_STAGE_PRESETS } from '../post-process/SimpleBloomPass.js';
import { createSimpleDofPass } from '../post-process/SimpleDofPass.js';
import { createThreePostProcessComposer } from '../post-process/ThreePostProcessComposer.js';
import { createSsprPlanarReflectionPass } from '../reflections/SsprPlanarReflectionPass.js';
import { createOceanSequenceWaterSystem } from '../water/OceanSequenceWaterSystem.js';
import { createFoliageWindAndGrassSystem } from '../foliage/FoliageWindAndGrassSystem.js';
import { createShellFurRenderer } from '../foliage/ShellFurRenderer.js';
import { createBoxScanVolume } from '../box-render/BoxScanVolume.js';
import { createBoxCloudShadowPass } from '../box-render/BoxCloudShadowPass.js';
import { createSixCoreVfxSystem } from '../vfx/DeclarativeVfxSixCore.js';
import { createExplorerLanternLightRig } from '../../animation/character-camera-rig/ExplorerLanternLightRig.js';
import { createThreeSkyAndProbeAdapter } from '../sky/ThreeSkyAndProbeAdapter.js';
import { TERRAIN_TEXTURE_MODES, createThreeTerrainAndWaterAdapter } from '../terrain/ThreeTerrainAndWaterAdapter.js';
import { createThreeDayTimeWeatherAdapter } from '../../world/weather-daytime/ThreeDayTimeWeatherAdapter.js';
import { createThreePhysicsAdapter } from '../../physics/ThreePhysicsAdapter.js';
import { createSdfTextRenderer } from '../../ui/SdfTextRenderer.js';

export const WEBGL2_MAX_TEXTURE_UNITS = 16;
export const PIPELINE_VERSION = '0.3.1.0';

export const PIPELINE_TEXTURE_UNIT_BUDGET = Object.freeze({
  SKY_AND_PROBES: 4,         // 1x Cloud3D + 1x GlobalIBL + 2x LocalIBL
  TERRAIN_AND_WATER: 4,      // BaseMap/RvtPage + Splat/RvtAtlas + HeightDelta + LocalInteractiveField2D
  CSM_SHADOW_ATLAS: 1,       // Event-driven Static/Dynamic CSM
  LOCAL_SHADOW_ATLAS: 1,     // 统一 2D Atlas（SpotShadowAtlas + DualParaboloidPointShadow 共用，0 Cubemap 槽）
  BOX_SCENE_FOG: 2,          // 共享 1x Depth/Noise + 1x Slim/Half-Res RG8 Normal（每帧单次 Depth/Color Copy）
  FT_PBR_MATERIAL: 3,        // Albedo + ORM + Normal（IGN ScreenDoorDither = 0 额外槽）
  TOTAL_ACTIVE: 15,          // 严格 <= 16 WebGL2 硬上限（留 1 槽余量；PostProcess 在独立全屏 Pass 复用槽位 0..3）
});

/**
 * 装配全栈渲染/物理/后效/流式/画质子系统并绑定 DRS 与失上下文自愈事件。
 */
export function createPipelineSubsystems({
  THREE = null,
  scene = null,
  canvas = null,
  gl = null,
  renderer = null,
  eventBus: externalEventBus = null,
  profiler: externalProfiler = null,
  attachProfilerToWindow = false,
  backend = 'webgl2',
  qualityTier = QUALITY_TIERS.HIGH,
  viewportWidth = null,
  viewportHeight = null,
  drsOptions = {},
  spatialOptions = {},
  streamingOptions = {},
  skyOptions = {},
  probeOptions = {},
  terrainRecipe = {},
  terrainTextureMode = TERRAIN_TEXTURE_MODES.SPLAT4_ORM,
  waterOptions = {},
  interactiveFieldOptions = {},
  dayTimeOptions = {},
  weatherOptions = {},
  csmOptions = {},
  sphereFogOptions = {},
  boxFogOptions = {},
  lanternOptions = {},
  physicsOptions = {},
  toneMapOptions = {},
  aaOptions = {},
  gtaoOptions = {},
  bloomOptions = {},
  dofOptions = {},
  ssprOptions = {},
  postProcessOptions = {},
  phaseI2Options = {},
  sdfTextOptions = null,
  sharedVfxPool = null,
} = {}) {
  const ownsEventBus = !externalEventBus;
  const ownsProfiler = !externalProfiler;
  const eventBus = externalEventBus || createEngineEventBus();
  const profiler = externalProfiler || createFtProfiler({ canvas, renderer, attachWindow: attachProfilerToWindow });
  const resolvedBackend = backend === 'webgpu' ? 'webgpu' : 'webgl2';

  // v0.3.1.0 友好别名兜底：若顶层传入 viewportWidth/viewportHeight 且 drsOptions 未显式指定宽高，自动回填至 drsOptions
  const mergedDrsOptions = { ...(drsOptions || {}) };
  const vpW = Number(viewportWidth);
  const vpH = Number(viewportHeight);
  if (Number.isFinite(vpW) && vpW >= 1) {
    if (mergedDrsOptions.maxWidth === undefined) mergedDrsOptions.maxWidth = Math.trunc(vpW);
    if (mergedDrsOptions.cssWidth === undefined) mergedDrsOptions.cssWidth = Math.trunc(vpW);
    if (mergedDrsOptions.baseWidth === undefined) mergedDrsOptions.baseWidth = Math.trunc(vpW);
  }
  if (Number.isFinite(vpH) && vpH >= 1) {
    if (mergedDrsOptions.maxHeight === undefined) mergedDrsOptions.maxHeight = Math.trunc(vpH);
    if (mergedDrsOptions.cssHeight === undefined) mergedDrsOptions.cssHeight = Math.trunc(vpH);
    if (mergedDrsOptions.baseHeight === undefined) mergedDrsOptions.baseHeight = Math.trunc(vpH);
  }

  const drsScaler = createDynamicResolutionScaler({ eventBus, ...mergedDrsOptions });
  const maxWidth = drsScaler.getState().maxWidth;
  const maxHeight = drsScaler.getState().maxHeight;

  const spatialIndex = createUnifiedSceneSpatialIndex(spatialOptions);
  const streamingController = createThreeRingStreamingController(streamingOptions);

  const hybridNormalPass = createHybridForwardNormalPass({ maxWidth, maxHeight, mode: NORMAL_MRT_MODES.FULL });
  const spotShadowAtlas = createSpotShadowAtlas({ maxAtlasResolution: 2048, activeResolution: 2048 });
  const dualParaboloidShadow = createDualParaboloidPointShadowSystem({ shadowAtlas: spotShadowAtlas });
  const toneMapping = createToneMappingController({
    initialPreset: toneMapOptions.initialPreset || TONE_MAP_PRESETS.STEEL_VILLAGE_DAWN,
    ...toneMapOptions,
  });
  const antiAliasing = createAntiAliasingController({
    mode: aaOptions.mode || AA_MODES.EDGE_LUMA,
    maxWidth,
    maxHeight,
    ...aaOptions,
  });

  const gtaoLitePass = createGtaoLitePass({ maxWidth, maxHeight, qualityTier, drsScale: drsScaler.currentScale, ...gtaoOptions });
  const simpleBloomPass = createSimpleBloomPass({
    maxWidth,
    maxHeight,
    qualityTier,
    stagePreset: bloomOptions.stagePreset || SIMPLE_BLOOM_STAGE_PRESETS.STEELBONE_MORNING,
    drsScale: drsScaler.currentScale,
    ...bloomOptions,
  });
  const simpleDofPass = createSimpleDofPass({ qualityTier, drsScale: drsScaler.currentScale, ...dofOptions });
  const ssprPass = createSsprPlanarReflectionPass({
    backend: resolvedBackend,
    qualityTier,
    maxWidth,
    maxHeight,
    drsScale: drsScaler.currentScale,
    ...ssprOptions,
  });
  const postProcessComposer = createThreePostProcessComposer({
    THREE,
    renderer,
    maxWidth,
    maxHeight,
    simpleBloomPass,
    gtaoLitePass,
    simpleDofPass,
    toneMapping,
    antiAliasing,
    drsScaler,
    enabled: postProcessOptions.enabled !== false,
    ...postProcessOptions,
  });

  const oceanWaterSystem = phaseI2Options.enableOceanWater
    ? createOceanSequenceWaterSystem({ enabled: true, ...(phaseI2Options.oceanWaterOptions || {}) })
    : null;
  const foliageWindSystem = phaseI2Options.enableFoliage
    ? createFoliageWindAndGrassSystem(phaseI2Options.foliageOptions || {})
    : null;
  const shellFurRenderer = phaseI2Options.enableShellFur
    ? createShellFurRenderer({ qualityTier, ...(phaseI2Options.shellFurOptions || {}) })
    : null;
  const boxScanVolume = phaseI2Options.enableBoxScan
    ? createBoxScanVolume(phaseI2Options.boxScanOptions || {})
    : null;
  const boxCloudShadowPass = phaseI2Options.enableBoxCloudShadow
    ? createBoxCloudShadowPass(phaseI2Options.boxCloudShadowOptions || {})
    : null;
  const sixCoreVfxSystem = phaseI2Options.enableSixCoreVfx
    ? createSixCoreVfxSystem(phaseI2Options.sixCoreVfxOptions || {})
    : null;
  const sdfTextRenderer =
    sdfTextOptions && sdfTextOptions.enabled !== false
      ? createSdfTextRenderer({ THREE, scene, eventBus, ...sdfTextOptions })
      : null;

  const sphereFog = createSphereFogSystem(sphereFogOptions);
  const boxSceneFog = createBoxSceneFog({
    algorithm: boxFogOptions.algorithm || BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING,
    ...boxFogOptions,
  });
  const lanternRig = createExplorerLanternLightRig(lanternOptions);

  const physics = createThreePhysicsAdapter({ spatialIndex, ...physicsOptions });
  const skyAndProbes = createThreeSkyAndProbeAdapter({
    THREE,
    scene,
    skyOptions,
    probeOptions: { spatialIndex, ...probeOptions },
    sphereFogSystem: sphereFog,
  });
  ssprPass.bindEnvironmentProbeSystem(skyAndProbes.probeSystem || null);

  const terrainAndWater = createThreeTerrainAndWaterAdapter({
    THREE,
    scene,
    terrainRecipe,
    terrainTextureMode,
    waterOptions,
    interactiveFieldOptions,
  });

  const dayTimeAndWeather = createThreeDayTimeWeatherAdapter({
    THREE,
    scene,
    dayTimeOptions,
    weatherOptions,
    csmOptions,
    skyAndClouds: skyAndProbes.skySystem,
    sphereFog,
    forceFieldSystem: physics.forceFieldSystem,
  });

  const qualityController = createQualityController({
    initialTier: qualityTier,
    eventBus,
    drsScaler,
    onPresetApplied(preset) {
      hybridNormalPass.setMode(preset.normalMrtMode === 'half' ? NORMAL_MRT_MODES.HALF : NORMAL_MRT_MODES.FULL);
      spotShadowAtlas.setActiveResolution(preset.shadowResolution);
      skyAndProbes.setShMode(preset.shMode);
      terrainAndWater.setTerrainTextureMode(preset.terrainTextureMode);
      toneMapping.setInteriorMinAmbientFloor(preset.interiorMinAmbientFloor);
      antiAliasing.setMode(preset.aaMode);
      gtaoLitePass.setQualityTier(preset.tier);
      simpleBloomPass.setQualityTier(preset.tier);
      simpleDofPass.setQualityTier(preset.tier);
      ssprPass.setQualityTier(preset.tier);
      if (shellFurRenderer && typeof shellFurRenderer.setQualityTier === 'function') shellFurRenderer.setQualityTier(preset.tier);
      if (typeof boxSceneFog.setAlgorithm === 'function') boxSceneFog.setAlgorithm(preset.boxFogAlgorithm);
    },
  });

  const unsubDrs = eventBus.on(ENGINE_EVENTS.DRS_SCALE_CHANGED, ({ drsScale, uvScale }) => {
    hybridNormalPass.setDrsScale(drsScale);
    antiAliasing.setDrsUvScale(uvScale);
    gtaoLitePass.setDrsScale(drsScale);
    simpleBloomPass.setDrsScale(drsScale);
    simpleDofPass.setDrsScale(drsScale);
    ssprPass.setDrsScale(drsScale);
    postProcessComposer.setDrsScale(drsScale);
  });

  const reloadCounters = { warFogReloadCount: 0, vfxPoolReloadCount: 0, resourceRebuildCount: 0 };
  const unsubCtxRestored = eventBus.on(ENGINE_EVENTS.GRAPHICS_CONTEXT_RESTORED, () => {
    if (typeof boxSceneFog.update === 'function') boxSceneFog.update(0);
    reloadCounters.warFogReloadCount += 1;
    if (sharedVfxPool && typeof sharedVfxPool.reset === 'function') sharedVfxPool.reset();
    gtaoLitePass.onContextRestored();
    simpleBloomPass.onContextRestored();
    simpleDofPass.onContextRestored();
    ssprPass.onContextRestored();
    reloadCounters.vfxPoolReloadCount += 1;
  });

  const contextRecovery = attachContextLossHandlers({
    canvas,
    gl,
    eventBus,
    profiler,
    onRebuildResources: () => {
      reloadCounters.resourceRebuildCount += 1;
      const composerRestore = postProcessComposer.onContextRestored();
      const terrainRestore =
        typeof terrainAndWater.onContextRestored === 'function'
          ? terrainAndWater.onContextRestored()
          : { geometriesDelta: 0, texturesDelta: 0 };
      return {
        geometriesDelta: (composerRestore.geometriesDelta || 0) + (terrainRestore.geometriesDelta || 0),
        texturesDelta: (composerRestore.texturesDelta || 0) + (terrainRestore.texturesDelta || 0),
        resourceRebuildCount: reloadCounters.resourceRebuildCount,
        rebuiltSubsystems: [
          'postProcessComposer',
          'terrainAndWater',
          ...(sdfTextRenderer ? ['sdfTextRenderer(eventBus)'] : []),
        ],
      };
    },
  });

  return {
    scene,
    renderer,
    resolvedBackend,
    qualityTier,
    ownsEventBus,
    ownsProfiler,
    eventBus,
    profiler,
    qualityController,
    drsScaler,
    contextRecovery,
    reloadCounters,
    unsubDrs,
    unsubCtxRestored,
    hybridNormalPass,
    spotShadowAtlas,
    dualParaboloidShadow,
    toneMapping,
    antiAliasing,
    gtaoLitePass,
    simpleBloomPass,
    simpleDofPass,
    ssprPass,
    postProcessComposer,
    oceanWaterSystem,
    foliageWindSystem,
    shellFurRenderer,
    boxScanVolume,
    boxCloudShadowPass,
    sixCoreVfxSystem,
    sdfTextRenderer,
    spatialIndex,
    streamingController,
    sphereFog,
    boxSceneFog,
    lanternRig,
    skyAndProbes,
    terrainAndWater,
    dayTimeAndWeather,
    physics,
  };
}

export function disposePipelineSubsystems(sub) {
  sub.unsubDrs();
  sub.unsubCtxRestored();
  sub.contextRecovery.dispose();
  sub.qualityController.dispose();
  sub.drsScaler.dispose();
  sub.hybridNormalPass.dispose();
  sub.dualParaboloidShadow.dispose();
  sub.spotShadowAtlas.dispose();
  sub.antiAliasing.dispose();
  sub.gtaoLitePass.dispose();
  sub.simpleBloomPass.dispose();
  sub.simpleDofPass.dispose();
  sub.ssprPass.dispose();
  sub.postProcessComposer.dispose();
  if (sub.oceanWaterSystem && typeof sub.oceanWaterSystem.dispose === 'function') sub.oceanWaterSystem.dispose();
  if (sub.foliageWindSystem && typeof sub.foliageWindSystem.dispose === 'function') sub.foliageWindSystem.dispose();
  if (sub.shellFurRenderer && typeof sub.shellFurRenderer.dispose === 'function') sub.shellFurRenderer.dispose();
  if (sub.boxScanVolume && typeof sub.boxScanVolume.dispose === 'function') sub.boxScanVolume.dispose();
  if (sub.boxCloudShadowPass && typeof sub.boxCloudShadowPass.dispose === 'function') sub.boxCloudShadowPass.dispose();
  if (sub.sixCoreVfxSystem && typeof sub.sixCoreVfxSystem.dispose === 'function') sub.sixCoreVfxSystem.dispose();
  if (sub.sdfTextRenderer && typeof sub.sdfTextRenderer.dispose === 'function') sub.sdfTextRenderer.dispose();
  sub.skyAndProbes.dispose();
  sub.terrainAndWater.dispose();
  sub.dayTimeAndWeather.dispose();
  sub.physics.dispose();
  if (typeof sub.boxSceneFog.dispose === 'function') sub.boxSceneFog.dispose();
  if (typeof sub.sphereFog.dispose === 'function') sub.sphereFog.dispose();
  if (typeof sub.lanternRig.dispose === 'function') sub.lanternRig.dispose();
  if (typeof sub.spatialIndex.dispose === 'function') sub.spatialIndex.dispose();
  if (sub.ownsProfiler) sub.profiler.dispose();
  if (sub.ownsEventBus) sub.eventBus.dispose();
}
