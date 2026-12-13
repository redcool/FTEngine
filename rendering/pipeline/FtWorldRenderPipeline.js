// FtWorldRenderPipeline.js — FTEngine v0.2.5.0 全栈统一运行期门面（唯一渲染 L3 白名单）。
// Stage R3A 正式全量并轨：
//   - Stage R2 底座：EngineEventBus + FtProfiler (6 组零 GC) + QualityController / DynamicResolutionScaler (预分配 0 重建) + GraphicsCapabilityProbe 失上下文自愈（自动重载 WarFog & SharedVfxPool）；
//   - Stage R3A 渲染增强：HybridForwardNormalPass (Slim/Half-Res RG8) + SpotShadowAtlas + DualParaboloidPointShadow + ToneMapping (GTTone/ACES/Lottes) + AntiAliasing (EdgeLumaAA/TAA + DRS 满屏上采样) + terrainTextureMode(splat4_orm/rvt)。
// 绝对红线：
//   1. activeTextureUnits <= 16（WebGL2 硬上限，全栈开启仅占 15/16）；
//   2. 4 轮切档 + DRS 波动 + 失上下文恢复显存净增严格 +0/+0（rtRebuildCount === 0）；
//   3. 零 DOM 强依赖、零开发期编辑器反向依赖、零可选插件静态导入！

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

const EMPTY_FROZEN_ARRAY = Object.freeze([]);
const DEFAULT_ZERO_VEC3 = Object.freeze([0, 0, 0]);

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
 * 创建 FTEngine 全栈统一世界渲染与物理门面（游戏项目 5~10 行即开即用）。
 */
export function createFtWorldRenderPipeline({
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

  // 1. Stage R2 画质与预分配零重建 DRS（4 轮切档与波动显存严格 +0/+0）
  const drsScaler = createDynamicResolutionScaler({
    eventBus,
    ...drsOptions,
  });

  // 2. Phase A 统一空间底盘
  const spatialIndex = createUnifiedSceneSpatialIndex(spatialOptions);
  const streamingController = createThreeRingStreamingController(streamingOptions);

  // 3. Stage R3A 渲染增强子系统（全部预分配、零重建、<=16 纹理槽）
  const hybridNormalPass = createHybridForwardNormalPass({
    maxWidth: drsScaler.getState().maxWidth,
    maxHeight: drsScaler.getState().maxHeight,
    mode: NORMAL_MRT_MODES.FULL,
  });
  const spotShadowAtlas = createSpotShadowAtlas({ maxAtlasResolution: 2048, activeResolution: 2048 });
  const dualParaboloidShadow = createDualParaboloidPointShadowSystem({ shadowAtlas: spotShadowAtlas });
  const toneMapping = createToneMappingController({
    initialPreset: toneMapOptions.initialPreset || TONE_MAP_PRESETS.STEEL_VILLAGE_DAWN,
    ...toneMapOptions,
  });
  const antiAliasing = createAntiAliasingController({
    mode: aaOptions.mode || AA_MODES.EDGE_LUMA,
    maxWidth: drsScaler.getState().maxWidth,
    maxHeight: drsScaler.getState().maxHeight,
    ...aaOptions,
  });

  // 3B. Phase I-3 后效全家桶与任意平面 SSPR（严格上限 RT 预分配、0 重建、0 前向槽）
  const resolvedBackend = backend === 'webgpu' ? 'webgpu' : 'webgl2';
  const gtaoLitePass = createGtaoLitePass({
    maxWidth: drsScaler.getState().maxWidth,
    maxHeight: drsScaler.getState().maxHeight,
    qualityTier,
    drsScale: drsScaler.currentScale,
    ...gtaoOptions,
  });
  const simpleBloomPass = createSimpleBloomPass({
    maxWidth: drsScaler.getState().maxWidth,
    maxHeight: drsScaler.getState().maxHeight,
    qualityTier,
    stagePreset: bloomOptions.stagePreset || SIMPLE_BLOOM_STAGE_PRESETS.STEELBONE_MORNING,
    drsScale: drsScaler.currentScale,
    ...bloomOptions,
  });
  const simpleDofPass = createSimpleDofPass({
    qualityTier,
    drsScale: drsScaler.currentScale,
    ...dofOptions,
  });
  const ssprPass = createSsprPlanarReflectionPass({
    backend: resolvedBackend,
    qualityTier,
    maxWidth: drsScaler.getState().maxWidth,
    maxHeight: drsScaler.getState().maxHeight,
    drsScale: drsScaler.currentScale,
    ...ssprOptions,
  });
  const postProcessComposer = createThreePostProcessComposer({
    THREE,
    renderer,
    maxWidth: drsScaler.getState().maxWidth,
    maxHeight: drsScaler.getState().maxHeight,
    simpleBloomPass,
    gtaoLitePass,
    simpleDofPass,
    toneMapping,
    antiAliasing,
    drsScaler,
    enabled: postProcessOptions.enabled !== false,
    ...postProcessOptions,
  });

  // 3C. Phase I-2 便捷开关接入（按需实例化，清偿 Phase I-2 W2）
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
  // 3D. Phase I-4 3D 动态按需 SDF 文字实例化渲染器（按需开启，0 商业字体、1 DC、自动订阅失上下文重建）
  const sdfTextRenderer =
    sdfTextOptions && sdfTextOptions.enabled !== false
      ? createSdfTextRenderer({ THREE, scene, eventBus, ...sdfTextOptions })
      : null;

  // 4. Phase F3 大气雾与可劈开浓雾 + Phase E 室内提灯
  const sphereFog = createSphereFogSystem(sphereFogOptions);
  const boxSceneFog = createBoxSceneFog({
    algorithm: boxFogOptions.algorithm || BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING,
    ...boxFogOptions,
  });
  const lanternRig = createExplorerLanternLightRig(lanternOptions);

  // 5. 四大正交 Three.js 运行期适配层
  const physics = createThreePhysicsAdapter({
    spatialIndex,
    ...physicsOptions,
  });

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

  // 6. QualityController 协同全管线（无 RT 重建）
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
      if (shellFurRenderer && typeof shellFurRenderer.setQualityTier === 'function') {
        shellFurRenderer.setQualityTier(preset.tier);
      }
      if (typeof boxSceneFog.setAlgorithm === 'function') {
        boxSceneFog.setAlgorithm(preset.boxFogAlgorithm);
      }
    },
  });

  // DRS 缩放变化同步至半分辨率法线、后处理全家桶与 SSPR（0 RT 重建）
  const unsubDrs = eventBus.on(ENGINE_EVENTS.DRS_SCALE_CHANGED, ({ drsScale, uvScale }) => {
    hybridNormalPass.setDrsScale(drsScale);
    antiAliasing.setDrsUvScale(uvScale);
    gtaoLitePass.setDrsScale(drsScale);
    simpleBloomPass.setDrsScale(drsScale);
    simpleDofPass.setDrsScale(drsScale);
    ssprPass.setDrsScale(drsScale);
    postProcessComposer.setDrsScale(drsScale);
  });

  // 7. 失上下文恢复管线：onRebuildResources 统一执行原地恢复，eventBus 负责同步通知 WarFog / SharedVfxPool / sdfTextRenderer（各子系统严格 1 次，显存 +0/+0）
  let warFogReloadCount = 0;
  let vfxPoolReloadCount = 0;
  let resourceRebuildCount = 0;
  const unsubCtxRestored = eventBus.on(ENGINE_EVENTS.GRAPHICS_CONTEXT_RESTORED, () => {
    // 刷新 WarFog 与 SharedVfxPool 实例状态（原地复用缓冲 +0/+0）
    if (typeof boxSceneFog.update === 'function') {
      boxSceneFog.update(0);
    }
    warFogReloadCount += 1;
    if (sharedVfxPool && typeof sharedVfxPool.reset === 'function') {
      sharedVfxPool.reset();
    }
    gtaoLitePass.onContextRestored();
    simpleBloomPass.onContextRestored();
    simpleDofPass.onContextRestored();
    ssprPass.onContextRestored();
    vfxPoolReloadCount += 1;
  });

  const contextRecovery = attachContextLossHandlers({
    canvas,
    gl,
    eventBus,
    profiler,
    onRebuildResources: () => {
      resourceRebuildCount += 1;
      const composerRestore = postProcessComposer.onContextRestored();
      const terrainRestore =
        typeof terrainAndWater.onContextRestored === 'function'
          ? terrainAndWater.onContextRestored()
          : { geometriesDelta: 0, texturesDelta: 0 };
      return {
        geometriesDelta:
          (composerRestore.geometriesDelta || 0) +
          (terrainRestore.geometriesDelta || 0),
        texturesDelta:
          (composerRestore.texturesDelta || 0) +
          (terrainRestore.texturesDelta || 0),
        resourceRebuildCount,
        rebuiltSubsystems: [
          'postProcessComposer',
          'terrainAndWater',
          ...(sdfTextRenderer ? ['sdfTextRenderer(eventBus)'] : []),
        ],
      };
    },
  });

  let disposed = false;
  let frameCount = 0;
  let totalOriginShift = [0, 0, 0];

  // Phase L2B 热路径零 GC 预分配复用容器（update() 稳态 0 每帧临时数组/参数壳/快照壳分配）
  const scratchPlayerPos = [0, 0, 0];
  const scratchCamPos = [0, 0, 0];
  const scratchPlayerPosObj = { x: 0, y: 0, z: 0 };
  const scratchCamPosObj = { x: 0, y: 0, z: 0 };
  const scratchExternalForceTargets = { interactiveField: terrainAndWater.interactiveField };
  const scratchPhysicsArgs = {
    pivotPosition: null,
    desiredCameraPosition: null,
    camera: null,
    playerMaterial: null,
    occluderMaterialsById: null,
    externalForceTargets: scratchExternalForceTargets,
  };
  const scratchWeatherArgs = {
    cameraPosition: scratchCamPos,
    playerPosition: scratchPlayerPos,
    targetPbrMaterials: EMPTY_FROZEN_ARRAY,
  };
  const scratchSkyArgs = {
    cameraPosition: scratchCamPos,
    playerPosition: scratchPlayerPos,
    sunDirection: null,
    isInterior: false,
  };
  const scratchTerrainArgs = {
    playerPosition: scratchPlayerPos,
    playerSpeedMetersPerSec: 0,
    isWading: false,
  };
  const scratchLanternArgs = {
    deltaSeconds: 1 / 60,
    playerPosition: scratchPlayerPosObj,
    zoneType: 'exterior',
  };
  const scratchFoliageWind = { dirX: 1, dirZ: 0, strength: 1 };
  const scratchFurWind = { x: 0, y: 0, z: 0 };
  const scratchSsprArgs = { cameraPosition: scratchCamPos };
  const scratchAaArgs = {
    deltaSeconds: 1 / 60,
    cameraYawDeg: 0,
    cameraFovDeg: 60,
    isRolling: false,
    cameraCut: false,
    opticsZoomChanged: false,
  };
  const scratchPassTextureUnits = { forward: 0, water: 0, box: 0, post: 0 };
  const scratchRenderStatsArgs = {
    backend: resolvedBackend,
    qualityPreset: qualityTier,
    drsScale: 1,
    resolutionScale: 1,
    activeTextureUnits: 0,
    passTextureUnits: scratchPassTextureUnits,
    normalMrtMode: NORMAL_MRT_MODES.FULL,
    aaMode: AA_MODES.EDGE_LUMA,
    terrainTextureMode: TERRAIN_TEXTURE_MODES.SPLAT4_ORM,
  };
  const scratchPostProcessStatsArgs = {
    bloomLevels: 0,
    bloomMs: 0,
    gtaoActive: false,
    gtaoMs: 0,
    dofEnabled: false,
    ssprMode: 'webgl2_ibl_fallback',
    ssprMs: 0,
    rtRebuildCount: 0,
    drsUvClampActive: true,
  };
  const scratchSdfArgs = { camera: null, cameraPosition: scratchCamPos, renderer };
  const scratchSdfStatsArgs = {
    atlasBytes: 0,
    atlasOccupancy: 0,
    activeGlyphCount: 0,
    lruEvictions: 0,
    drawCalls: 0,
    backpressureSkips: 0,
  };
  const lastFrameSnapshot = {
    frameCount: 0,
    cameraPosition: scratchCamPos,
    isInterior: false,
    physics: null,
    weather: null,
    sky: null,
    terrain: null,
    streaming: null,
    lantern: null,
    shadows: { spotTasksCount: 0, dualParaboloidPassCount: 0 },
    postProcess: { gtaoOut: null, bloomOut: null, dofOut: null, ssprOut: null, toneState: null, aaState: null },
    activeTextureUnits: 0,
  };

  function ensureActive() {
    if (disposed) throw new Error('FtWorldRenderPipeline 已销毁，不可继续调用');
  }

  function setQualityTier(tier) {
    ensureActive();
    return qualityController.setTier(tier);
  }

  function setDrsScale(scale) {
    ensureActive();
    const next = drsScaler.setTargetScale(scale, { reason: 'pipeline_api' });
    hybridNormalPass.setDrsScale(next);
    antiAliasing.setDrsUvScale(drsScaler.uvScale);
    gtaoLitePass.setDrsScale(next);
    simpleBloomPass.setDrsScale(next);
    simpleDofPass.setDrsScale(next);
    ssprPass.setDrsScale(next);
    postProcessComposer.setDrsScale(next);
    return next;
  }

  function setViewportSize(width, height) {
    ensureActive();
    drsScaler.setLogicalCssViewport(width, height);
    gtaoLitePass.setViewportSize(width, height);
    simpleBloomPass.setViewportSize(width, height);
    ssprPass.setViewportSize(width, height);
    postProcessComposer.setViewportSize(width, height);
  }

  function transitionLutPreset(lutPresetId, durationSeconds = 0.4) {
    ensureActive();
    return toneMapping.transitionLutPreset(lutPresetId, durationSeconds);
  }

  function setBloomStagePreset(presetOrId) {
    ensureActive();
    return simpleBloomPass.setStagePreset(presetOrId);
  }

  function setCombatState(inCombat) {
    ensureActive();
    return simpleDofPass.setCombatState(inCombat);
  }

  function setTerrainTextureMode(mode) {
    ensureActive();
    return terrainAndWater.setTerrainTextureMode(mode);
  }

  function setTimeOfDay(hour24) {
    ensureActive();
    return dayTimeAndWeather.setTimeOfDay(hour24);
  }

  function setWeather(weatherType, transitionSeconds = 0.0) {
    ensureActive();
    return dayTimeAndWeather.setWeather(weatherType, transitionSeconds);
  }

  function setFogAlgorithm(algorithm) {
    ensureActive();
    if (typeof boxSceneFog.setAlgorithm === 'function') {
      return boxSceneFog.setAlgorithm(algorithm);
    }
    return algorithm;
  }

  function setShMode(mode) {
    ensureActive();
    return skyAndProbes.setShMode(mode);
  }

  function transitionTonePreset(presetOrId, durationSeconds = 0.6) {
    ensureActive();
    return toneMapping.transitionToPreset(presetOrId, durationSeconds);
  }

  /**
   * 单帧统一推进全栈渲染、物理、后处理与 Profiler 遥测（热路径零 GC 复用预分配 scratch 容器）。
   */
  function update(deltaSeconds = 1 / 60, {
    camera = null,
    cameraPosition = null,
    cameraYawDeg = 0,
    cameraFovDeg = 60,
    isRolling = false,
    cameraCut = false,
    opticsZoomChanged = false,
    playerPosition = DEFAULT_ZERO_VEC3,
    playerSpeedMetersPerSec = 0,
    pivotPosition = null,
    desiredCameraPosition = null,
    isInterior = false,
    isWading = false,
    targetPbrMaterials = EMPTY_FROZEN_ARRAY,
    playerMaterial = null,
    occluderMaterialsById = null,
  } = {}) {
    ensureActive();
    if (contextRecovery.submissionsPaused) {
      return lastFrameSnapshot;
    }
    frameCount += 1;

    if (Array.isArray(playerPosition)) {
      scratchPlayerPos[0] = playerPosition[0] || 0;
      scratchPlayerPos[1] = playerPosition[1] || 0;
      scratchPlayerPos[2] = playerPosition[2] || 0;
    } else {
      scratchPlayerPos[0] = playerPosition?.x || 0;
      scratchPlayerPos[1] = playerPosition?.y || 0;
      scratchPlayerPos[2] = playerPosition?.z || 0;
    }
    scratchPlayerPosObj.x = scratchPlayerPos[0];
    scratchPlayerPosObj.y = scratchPlayerPos[1];
    scratchPlayerPosObj.z = scratchPlayerPos[2];

    // Step 1: 物理 + 弹簧臂 0 穿面 + 屏门 Dither
    scratchPhysicsArgs.pivotPosition = pivotPosition;
    scratchPhysicsArgs.desiredCameraPosition = desiredCameraPosition;
    scratchPhysicsArgs.camera = camera;
    scratchPhysicsArgs.playerMaterial = playerMaterial;
    scratchPhysicsArgs.occluderMaterialsById = occluderMaterialsById;
    const physicsOut = physics.update(deltaSeconds, scratchPhysicsArgs);

    const springCam = physicsOut?.springArm?.cameraPosition;
    if (springCam) {
      scratchCamPos[0] = springCam.x;
      scratchCamPos[1] = springCam.y;
      scratchCamPos[2] = springCam.z;
    } else if (Array.isArray(cameraPosition)) {
      scratchCamPos[0] = cameraPosition[0] || 0;
      scratchCamPos[1] = cameraPosition[1] || 0;
      scratchCamPos[2] = cameraPosition[2] || 0;
    } else if (cameraPosition) {
      scratchCamPos[0] = cameraPosition.x || 0;
      scratchCamPos[1] = cameraPosition.y || 0;
      scratchCamPos[2] = cameraPosition.z || 0;
    } else if (camera?.position) {
      scratchCamPos[0] = camera.position.x || 0;
      scratchCamPos[1] = camera.position.y || 0;
      scratchCamPos[2] = camera.position.z || 0;
    } else {
      scratchCamPos[0] = scratchPlayerPos[0];
      scratchCamPos[1] = scratchPlayerPos[1] + 2.2;
      scratchCamPos[2] = scratchPlayerPos[2] + 4.5;
    }
    scratchCamPosObj.x = scratchCamPos[0];
    scratchCamPosObj.y = scratchCamPos[1];
    scratchCamPosObj.z = scratchCamPos[2];

    // Step 2: 昼夜天气 + 静动分离 CSM + 聚光/双抛物面局部阴影调度
    scratchWeatherArgs.targetPbrMaterials = targetPbrMaterials;
    const weatherOut = dayTimeAndWeather.update(deltaSeconds, scratchWeatherArgs);
    const spotTasks = spotShadowAtlas.collectRenderTasks();
    const dpPasses = dualParaboloidShadow.collectRenderPasses();

    // Step 3: 天空云 + 环境探针 IBL/SH + SphereFog + 浓雾更新
    scratchSkyArgs.sunDirection = weatherOut?.sunDirection;
    scratchSkyArgs.isInterior = isInterior;
    const skyOut = skyAndProbes.update(deltaSeconds, scratchSkyArgs);
    if (typeof boxSceneFog.update === 'function') {
      boxSceneFog.update(deltaSeconds);
    }

    // Step 4: 地形 + 河道水花 + 局部滚动场 + 三环流式 + 随身提灯
    scratchTerrainArgs.playerSpeedMetersPerSec = playerSpeedMetersPerSec;
    scratchTerrainArgs.isWading = isWading;
    const terrainOut = terrainAndWater.update(deltaSeconds, scratchTerrainArgs);

    const streamingOut = typeof streamingController.update === 'function'
      ? streamingController.update(scratchCamPosObj)
      : null;

    scratchLanternArgs.deltaSeconds = deltaSeconds;
    scratchLanternArgs.zoneType = isInterior ? 'interior' : 'exterior';
    const lanternOut = typeof lanternRig.update === 'function'
      ? lanternRig.update(scratchLanternArgs)
      : null;

    // Step 5: 后处理全家桶（GTAO-lite + SimpleBloom + SimpleDOF + SSPR/IBL + GTTone/ColorGrading + EdgeLumaAA/TAA）
    const windVec = weatherOut?.weather?.windVector;
    if (Array.isArray(windVec)) {
      const wx = windVec[0] || 0;
      const wy = windVec[1] || 0;
      const wz = windVec[2] || 0;
      const windSpeed = Math.hypot(wx, wz) || 1.0;
      if (foliageWindSystem && typeof foliageWindSystem.setWind === 'function') {
        scratchFoliageWind.dirX = windVec[0] || 1;
        scratchFoliageWind.dirZ = wz;
        scratchFoliageWind.strength = windSpeed;
        foliageWindSystem.setWind(scratchFoliageWind);
      }
      if (shellFurRenderer && typeof shellFurRenderer.setWind === 'function') {
        scratchFurWind.x = wx;
        scratchFurWind.y = wy;
        scratchFurWind.z = wz;
        shellFurRenderer.setWind(scratchFurWind);
      }
    }
    if (oceanWaterSystem && typeof oceanWaterSystem.update === 'function') oceanWaterSystem.update(deltaSeconds);
    if (foliageWindSystem && typeof foliageWindSystem.update === 'function') foliageWindSystem.update(deltaSeconds);
    if (boxScanVolume && typeof boxScanVolume.update === 'function') boxScanVolume.update(deltaSeconds);
    if (boxCloudShadowPass && typeof boxCloudShadowPass.update === 'function') boxCloudShadowPass.update(deltaSeconds);
    if (sixCoreVfxSystem && typeof sixCoreVfxSystem.update === 'function') sixCoreVfxSystem.update(deltaSeconds);

    const gtaoOut = gtaoLitePass.execute();
    const bloomOut = simpleBloomPass.execute();
    const dofOut = simpleDofPass.execute();
    const ssprOut = ssprPass.execute(scratchSsprArgs);
    const toneState = toneMapping.update(deltaSeconds);
    scratchAaArgs.deltaSeconds = deltaSeconds;
    scratchAaArgs.cameraYawDeg = cameraYawDeg;
    scratchAaArgs.cameraFovDeg = cameraFovDeg;
    scratchAaArgs.isRolling = isRolling;
    scratchAaArgs.cameraCut = cameraCut;
    scratchAaArgs.opticsZoomChanged = opticsZoomChanged;
    const aaState = antiAliasing.updateFrame(scratchAaArgs);

    // Step 6: 零 GC 写入统一 FtProfiler（含分 Pass 纹理槽三本账 + postProcess 扩展槽）
    const activePreset = qualityController.getActivePreset();
    const activeTextureUnits = getActiveTextureUnits();
    fillPassTextureUnits(scratchPassTextureUnits, activeTextureUnits);
    const totalRtRebuilds =
      drsScaler.getState().rtRebuildCount +
      hybridNormalPass.getDiagnostics().rtRebuildCount +
      antiAliasing.getState().rtRebuildCount +
      gtaoLitePass.getDiagnostics().rtRebuildCount +
      simpleBloomPass.getDiagnostics().rtRebuildCount +
      simpleDofPass.getDiagnostics().rtRebuildCount +
      ssprPass.getDiagnostics().rtRebuildCount +
      postProcessComposer.getDiagnostics().rtRebuildCount;
    scratchRenderStatsArgs.qualityPreset = activePreset.tier;
    scratchRenderStatsArgs.drsScale = drsScaler.currentScale;
    scratchRenderStatsArgs.resolutionScale = activePreset.resolutionScale;
    scratchRenderStatsArgs.activeTextureUnits = activeTextureUnits;
    scratchRenderStatsArgs.normalMrtMode = hybridNormalPass.getDiagnostics().mode;
    scratchRenderStatsArgs.aaMode = aaState.mode;
    scratchRenderStatsArgs.terrainTextureMode = terrainAndWater.getTerrainTextureMode();
    profiler.recordRenderStats(scratchRenderStatsArgs);

    scratchPostProcessStatsArgs.bloomLevels = bloomOut.bloomLevels;
    scratchPostProcessStatsArgs.bloomMs = bloomOut.bloomMs;
    scratchPostProcessStatsArgs.gtaoActive = gtaoOut.gtaoActive;
    scratchPostProcessStatsArgs.gtaoMs = gtaoOut.gtaoMs;
    scratchPostProcessStatsArgs.dofEnabled = dofOut.dofEnabled;
    scratchPostProcessStatsArgs.ssprMode = ssprOut.ssprMode;
    scratchPostProcessStatsArgs.ssprMs = ssprOut.ssprMs;
    scratchPostProcessStatsArgs.rtRebuildCount = totalRtRebuilds;
    profiler.recordPostProcess(scratchPostProcessStatsArgs);

    if (sdfTextRenderer) {
      scratchSdfArgs.camera = camera;
      const sdfDiag = sdfTextRenderer.update(scratchSdfArgs);
      scratchSdfStatsArgs.atlasBytes = sdfDiag.atlasBytes;
      scratchSdfStatsArgs.atlasOccupancy = sdfDiag.atlasOccupancy;
      scratchSdfStatsArgs.activeGlyphCount = sdfDiag.activeGlyphCount;
      scratchSdfStatsArgs.lruEvictions = sdfDiag.lruEvictions;
      scratchSdfStatsArgs.drawCalls = sdfDiag.drawCalls;
      scratchSdfStatsArgs.backpressureSkips = sdfDiag.backpressureSkips;
      profiler.recordSdfText(scratchSdfStatsArgs);
    }
    profiler.recordFrame(Math.max(1, Number(deltaSeconds) * 1000));

    lastFrameSnapshot.frameCount = frameCount;
    lastFrameSnapshot.isInterior = Boolean(isInterior);
    lastFrameSnapshot.physics = physicsOut;
    lastFrameSnapshot.weather = weatherOut;
    lastFrameSnapshot.sky = skyOut;
    lastFrameSnapshot.terrain = terrainOut;
    lastFrameSnapshot.streaming = streamingOut;
    lastFrameSnapshot.lantern = lanternOut;
    lastFrameSnapshot.shadows.spotTasksCount = spotTasks.length;
    lastFrameSnapshot.shadows.dualParaboloidPassCount = dpPasses.length;
    lastFrameSnapshot.postProcess.gtaoOut = gtaoOut;
    lastFrameSnapshot.postProcess.bloomOut = bloomOut;
    lastFrameSnapshot.postProcess.dofOut = dofOut;
    lastFrameSnapshot.postProcess.ssprOut = ssprOut;
    lastFrameSnapshot.postProcess.toneState = toneState;
    lastFrameSnapshot.postProcess.aaState = aaState;
    lastFrameSnapshot.activeTextureUnits = activeTextureUnits;
    return lastFrameSnapshot;
  }

  /**
   * 真实 Three.js WebGL2 一键出画入口：经 ThreePostProcessComposer 执行真实预分配 RT 多 Pass 后效合成，
   * 并将真实耗时与显存同步写入 FtProfiler；无头 Node 态诚实返回 { executed: false, simulated: true }。
   */
  function render(targetScene = scene, targetCamera = null) {
    ensureActive();
    const res = postProcessComposer.render(targetScene, targetCamera);
    if (res.executed) {
      const totalRtRebuilds =
        drsScaler.getState().rtRebuildCount +
        hybridNormalPass.getDiagnostics().rtRebuildCount +
        antiAliasing.getState().rtRebuildCount +
        gtaoLitePass.getDiagnostics().rtRebuildCount +
        simpleBloomPass.getDiagnostics().rtRebuildCount +
        simpleDofPass.getDiagnostics().rtRebuildCount +
        ssprPass.getDiagnostics().rtRebuildCount +
        res.rtRebuildCount;
      profiler.recordPostProcess({
        bloomLevels: res.bloomLevels,
        bloomMs: res.bloomMs,
        gtaoActive: res.gtaoActive,
        gtaoMs: res.gtaoActive ? res.compositeMs : 0,
        dofEnabled: res.dofEnabled,
        ssprMode: ssprPass.getDiagnostics().ssprMode,
        ssprMs: ssprPass.getDiagnostics().lastPassMs || 0,
        rtRebuildCount: totalRtRebuilds,
        drsUvClampActive: true,
      });
    }
    return res;
  }

  /**
   * 全栈同步 ±100m 大世界整格原点漂移（零误差、零粒子虚假冲量）。
   */
  function applyOriginShift(dx, dy, dz) {
    ensureActive();
    const sx = Number(dx) || 0;
    const sy = Number(dy) || 0;
    const sz = Number(dz) || 0;
    totalOriginShift[0] += sx;
    totalOriginShift[1] += sy;
    totalOriginShift[2] += sz;

    spatialIndex.applyOriginShift(sx, sy, sz);
    if (typeof streamingController.applyOriginShift === 'function') streamingController.applyOriginShift(sx, sy, sz);
    if (typeof sphereFog.applyOriginShift === 'function') sphereFog.applyOriginShift(sx, sy, sz);
    if (typeof boxSceneFog.applyOriginShift === 'function') boxSceneFog.applyOriginShift(sx, sy, sz);
    spotShadowAtlas.applyOriginShift(sx, sy, sz);
    dualParaboloidShadow.applyOriginShift(sx, sy, sz);
    skyAndProbes.applyOriginShift(sx, sy, sz);
    terrainAndWater.applyOriginShift(sx, sy, sz);
    dayTimeAndWeather.applyOriginShift(sx, sy, sz);
    physics.applyOriginShift(sx, sy, sz);
    ssprPass.applyOriginShift(sx, sy, sz);
    if (oceanWaterSystem && typeof oceanWaterSystem.applyOriginShift === 'function') oceanWaterSystem.applyOriginShift(sx, sy, sz);
    if (foliageWindSystem && typeof foliageWindSystem.applyOriginShift === 'function') foliageWindSystem.applyOriginShift(sx, sy, sz);
    if (shellFurRenderer && typeof shellFurRenderer.applyOriginShift === 'function') shellFurRenderer.applyOriginShift(sx, sy, sz);
    if (boxScanVolume && typeof boxScanVolume.applyOriginShift === 'function') boxScanVolume.applyOriginShift(sx, sy, sz);
    if (boxCloudShadowPass && typeof boxCloudShadowPass.applyOriginShift === 'function') boxCloudShadowPass.applyOriginShift(sx, sy, sz);
    if (sixCoreVfxSystem && typeof sixCoreVfxSystem.applyOriginShift === 'function') sixCoreVfxSystem.applyOriginShift(sx, sy, sz);
    if (sdfTextRenderer && typeof sdfTextRenderer.applyOriginShift === 'function') sdfTextRenderer.applyOriginShift(sx, sy, sz);
    profiler.recordOriginShift(1);
  }

  function getActiveTextureUnits() {
    const sum =
      skyAndProbes.getTextureUnitCount() +
      terrainAndWater.getTextureUnitCount() +
      dayTimeAndWeather.getTextureUnitCount() +
      spotShadowAtlas.getDiagnostics().atlasTextureUnits +
      physics.getTextureUnitCount() +
      PIPELINE_TEXTURE_UNIT_BUDGET.BOX_SCENE_FOG +
      PIPELINE_TEXTURE_UNIT_BUDGET.FT_PBR_MATERIAL;
    return sum;
  }

  function fillPassTextureUnits(out, activeForwardUnits = getActiveTextureUnits()) {
    // Post Pass 复用独立全屏槽位：SceneColor + Depth + 可选 256x16 Strip LUT (+ Optional Bloom/GTAO/SSPR) <= 6 <= 16
    const toneState = toneMapping.getState();
    const cg = toneState.colorGrading || {};
    const postUnits =
      2 + // SceneColor + Depth
      (cg.lutEnabled && cg.lutMemoryBytes > 0 ? 1 : 0) +
      (simpleBloomPass.getDiagnostics().bloomEnabled ? 1 : 0) +
      (gtaoLitePass.getDiagnostics().gtaoActive ? 1 : 0) +
      (ssprPass.getDiagnostics().ssprMode === 'webgpu_arbitrary_plane' ? 1 : 0);
    out.forward = activeForwardUnits;
    out.water = terrainAndWater.getTextureUnitCount();
    out.box = PIPELINE_TEXTURE_UNIT_BUDGET.BOX_SCENE_FOG + 1;
    out.post = postUnits;
    return out;
  }

  function getPassTextureUnits() {
    return fillPassTextureUnits({ forward: 0, water: 0, box: 0, post: 0 });
  }

  function getMemoryBytes() {
    return (
      skyAndProbes.getMemoryBytes() +
      terrainAndWater.getMemoryBytes() +
      dayTimeAndWeather.getMemoryBytes() +
      physics.getMemoryBytes() +
      hybridNormalPass.getDiagnostics().memoryBytes +
      spotShadowAtlas.getDiagnostics().memoryBytes +
      (toneMapping.getState().colorGrading?.lutMemoryBytes || 0) +
      gtaoLitePass.getDiagnostics().memoryBytes +
      simpleBloomPass.getDiagnostics().memoryBytes +
      simpleDofPass.getDiagnostics().memoryBytes +
      ssprPass.getDiagnostics().memoryBytes +
      postProcessComposer.getMemoryBytes() +
      (oceanWaterSystem && typeof oceanWaterSystem.getMemoryBytes === 'function' ? oceanWaterSystem.getMemoryBytes() : 0) +
      (foliageWindSystem && typeof foliageWindSystem.getMemoryBytes === 'function' ? foliageWindSystem.getMemoryBytes() : 0) +
      (shellFurRenderer && typeof shellFurRenderer.getMemoryBytes === 'function' ? shellFurRenderer.getMemoryBytes() : 0) +
      (sixCoreVfxSystem && typeof sixCoreVfxSystem.getMemoryBytes === 'function' ? sixCoreVfxSystem.getMemoryBytes() : 0) +
      (sdfTextRenderer ? sdfTextRenderer.getDiagnostics().atlasBytes : 0)
    );
  }

  function getDiagnostics() {
    const activeTextureUnits = getActiveTextureUnits();
    const passTextureUnits = getPassTextureUnits();
    const maxPassTextureUnits = Math.max(
      passTextureUnits.forward,
      passTextureUnits.water,
      passTextureUnits.box,
      passTextureUnits.post
    );
    const activePreset = qualityController.getActivePreset();
    return {
      pipelineVersion: '0.2.5.0',
      frameCount,
      activeTextureUnits,
      passTextureUnits,
      maxPassTextureUnits,
      maxWebgl2TextureUnits: WEBGL2_MAX_TEXTURE_UNITS,
      textureBudgetPassed: maxPassTextureUnits <= WEBGL2_MAX_TEXTURE_UNITS,
      textureUnitBreakdown: { ...PIPELINE_TEXTURE_UNIT_BUDGET },
      phaseI1Settings: {
        anisotropy: activePreset.anisotropy,
        astcDefaultBlock: activePreset.astcDefaultBlock,
        parallaxMode: activePreset.parallaxMode,
        detailDualNormalEnabled: activePreset.detailDualNormalEnabled,
        detailDualNormalFadeRange: activePreset.detailDualNormalFadeRange,
        skinSssTier: activePreset.skinSssTier,
      },
      totalOriginShift: [...totalOriginShift],
      memoryBytes: getMemoryBytes(),
      qualityTier: qualityController.getDiagnostics().activeTier,
      drsState: drsScaler.getState(),
      hybridNormal: hybridNormalPass.getDiagnostics(),
      spotShadowAtlas: spotShadowAtlas.getDiagnostics(),
      dualParaboloidShadow: dualParaboloidShadow.getDiagnostics(),
      toneMapping: toneMapping.getState(),
      antiAliasing: antiAliasing.getState(),
      gtaoLite: gtaoLitePass.getDiagnostics(),
      simpleBloom: simpleBloomPass.getDiagnostics(),
      simpleDof: simpleDofPass.getDiagnostics(),
      ssprReflection: ssprPass.getDiagnostics(),
      postProcessComposer: postProcessComposer.getDiagnostics(),
      sdfText: sdfTextRenderer ? sdfTextRenderer.getDiagnostics() : null,
      phaseI2Modules: {
        oceanWaterEnabled: Boolean(oceanWaterSystem),
        foliageEnabled: Boolean(foliageWindSystem),
        shellFurEnabled: Boolean(shellFurRenderer),
        boxScanEnabled: Boolean(boxScanVolume),
        boxCloudShadowEnabled: Boolean(boxCloudShadowPass),
        sixCoreVfxEnabled: Boolean(sixCoreVfxSystem),
      },
      contextRecovery: contextRecovery.getDiagnostics(),
      contextRestoredReloads: { warFogReloadCount, vfxPoolReloadCount, resourceRebuildCount },
      adapters: {
        skyAndProbes: skyAndProbes.getDiagnostics(),
        terrainAndWater: terrainAndWater.getDiagnostics(),
        dayTimeAndWeather: dayTimeAndWeather.getDiagnostics(),
        physics: physics.getDiagnostics(),
      },
      boxFogAlgorithm: typeof boxSceneFog.getDiagnostics === 'function' ? boxSceneFog.getDiagnostics().algorithm : null,
      profilerSnapshot: profiler.getSnapshot(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    unsubDrs();
    unsubCtxRestored();
    contextRecovery.dispose();
    qualityController.dispose();
    drsScaler.dispose();
    hybridNormalPass.dispose();
    dualParaboloidShadow.dispose();
    spotShadowAtlas.dispose();
    antiAliasing.dispose();
    gtaoLitePass.dispose();
    simpleBloomPass.dispose();
    simpleDofPass.dispose();
    ssprPass.dispose();
    postProcessComposer.dispose();
    if (oceanWaterSystem && typeof oceanWaterSystem.dispose === 'function') oceanWaterSystem.dispose();
    if (foliageWindSystem && typeof foliageWindSystem.dispose === 'function') foliageWindSystem.dispose();
    if (shellFurRenderer && typeof shellFurRenderer.dispose === 'function') shellFurRenderer.dispose();
    if (boxScanVolume && typeof boxScanVolume.dispose === 'function') boxScanVolume.dispose();
    if (boxCloudShadowPass && typeof boxCloudShadowPass.dispose === 'function') boxCloudShadowPass.dispose();
    if (sixCoreVfxSystem && typeof sixCoreVfxSystem.dispose === 'function') sixCoreVfxSystem.dispose();
    if (sdfTextRenderer && typeof sdfTextRenderer.dispose === 'function') sdfTextRenderer.dispose();
    skyAndProbes.dispose();
    terrainAndWater.dispose();
    dayTimeAndWeather.dispose();
    physics.dispose();
    if (typeof boxSceneFog.dispose === 'function') boxSceneFog.dispose();
    if (typeof sphereFog.dispose === 'function') sphereFog.dispose();
    if (typeof lanternRig.dispose === 'function') lanternRig.dispose();
    if (typeof spatialIndex.dispose === 'function') spatialIndex.dispose();
    if (ownsProfiler) profiler.dispose();
    if (ownsEventBus) eventBus.dispose();
    disposed = true;
  }

  return {
    eventBus,
    profiler,
    qualityController,
    drsScaler,
    contextRecovery,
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
    setQualityTier,
    setDrsScale,
    setViewportSize,
    setTerrainTextureMode,
    setTimeOfDay,
    setWeather,
    setFogAlgorithm,
    setShMode,
    transitionTonePreset,
    transitionLutPreset,
    setBloomStagePreset,
    setCombatState,
    update,
    render,
    applyOriginShift,
    getActiveTextureUnits,
    getPassTextureUnits,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}
