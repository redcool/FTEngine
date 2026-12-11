// FtWorldRenderPipeline.js — FTEngine Phase A~H 全栈统一运行期门面（v0.0.1.32）。
// 践行人类《8 制作经验分享.txt》三大哲学：
//   1. 重构与精简：将 22 个底层模块收敛为 4 个正交适配层 + 1 个薄门面，彻底终结游戏项目重复手写胶水代码；
//   2. 架构级根治与见名知意：5~10 行即用配置，统一管理 WebGL2 <=16 纹理单元预算、±100m 原点漂移与显存零泄漏释放；
//   3. 问题规模分解：Sky/Probe、Terrain/Water/Field、DayTime/Weather/CSM、Physics/SpringArm/Dither 各司其职、互不纠缠。
//
// 绝对红线：零 DOM 强依赖、零开发期编辑器反向依赖、零可选插件静态导入！

import { createUnifiedSceneSpatialIndex } from '../../core/scene-spatial/UnifiedSceneSpatialIndex.js';
import { createThreeRingStreamingController } from '../../core/streaming/ThreeRingStreamingController.js';
import { createSphereFogSystem } from '../pbr/SphereFogSystem.js';
import { createBoxSceneFog, BOX_SCENE_FOG_ALGORITHMS } from '../box-render/BoxSceneFog.js';
import { createExplorerLanternLightRig } from '../../animation/character-camera-rig/ExplorerLanternLightRig.js';
import { createThreeSkyAndProbeAdapter } from '../sky/ThreeSkyAndProbeAdapter.js';
import { createThreeTerrainAndWaterAdapter } from '../terrain/ThreeTerrainAndWaterAdapter.js';
import { createThreeDayTimeWeatherAdapter } from '../../world/weather-daytime/ThreeDayTimeWeatherAdapter.js';
import { createThreePhysicsAdapter } from '../../physics/ThreePhysicsAdapter.js';

export const WEBGL2_MAX_TEXTURE_UNITS = 16;

export const PIPELINE_TEXTURE_UNIT_BUDGET = Object.freeze({
  SKY_AND_PROBES: 4,      // 1x Cloud3D + 1x GlobalIBL + 2x LocalIBL
  TERRAIN_AND_WATER: 4,   // BaseMap + Splat + HeightDelta + LocalInteractiveField2D
  CSM_SHADOW_ATLAS: 1,    // Event-driven Static/Dynamic CSM
  BOX_SCENE_FOG: 2,       // MainNoise128 + DetailNoise128 (or shared BlueNoise64)
  FT_PBR_MATERIAL: 3,     // Albedo + ORM + Normal (ScreenDoorDither = 0 extra slots)
  TOTAL_ACTIVE: 14,       // 严格 <= 16 WebGL2 硬上限，留出 2 个安全余量
});

/**
 * 创建 FTEngine 全栈统一世界渲染与物理门面（游戏项目 5~10 行即开即用）。
 *
 * @example
 * const pipeline = createFtWorldRenderPipeline({ THREE, scene, terrainRecipe: { worldSizeMeters: 128 } });
 * pipeline.update(dt, { camera, playerPosition: [0, 0, 0], pivotPosition: [0, 1.5, 0], desiredCameraPosition: [0, 2.5, 4.5] });
 */
export function createFtWorldRenderPipeline({
  THREE = null,
  scene = null,
  spatialOptions = {},
  streamingOptions = {},
  skyOptions = {},
  probeOptions = {},
  terrainRecipe = {},
  waterOptions = {},
  interactiveFieldOptions = {},
  dayTimeOptions = {},
  weatherOptions = {},
  csmOptions = {},
  sphereFogOptions = {},
  boxFogOptions = {},
  lanternOptions = {},
  physicsOptions = {},
} = {}) {
  // 1. Phase A 统一空间底盘（渲染 + 物理 + 探针多方复用）
  const spatialIndex = createUnifiedSceneSpatialIndex(spatialOptions);
  const streamingController = createThreeRingStreamingController(streamingOptions);

  // 2. Phase F3 大气雾与可劈开浓雾 + Phase E 真室内随身提灯
  const sphereFog = createSphereFogSystem(sphereFogOptions);
  const boxSceneFog = createBoxSceneFog({
    algorithm: boxFogOptions.algorithm || BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING,
    ...boxFogOptions,
  });
  const lanternRig = createExplorerLanternLightRig(lanternOptions);

  // 3. 四大正交 Three.js 运行期适配层（红白机切块分解）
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

  const terrainAndWater = createThreeTerrainAndWaterAdapter({
    THREE,
    scene,
    terrainRecipe,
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

  let disposed = false;
  let frameCount = 0;
  let totalOriginShift = [0, 0, 0];
  let lastFrameSnapshot = null;

  function ensureActive() {
    if (disposed) throw new Error('FtWorldRenderPipeline 已销毁，不可继续调用');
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

  /**
   * 单帧统一推进 Phase A~H 全栈渲染与物理管线。
   */
  function update(deltaSeconds = 1 / 60, {
    camera = null,
    cameraPosition = null,
    playerPosition = [0, 0, 0],
    playerSpeedMetersPerSec = 0,
    pivotPosition = null,
    desiredCameraPosition = null,
    isInterior = false,
    isWading = false,
    targetPbrMaterials = [],
    playerMaterial = null,
    occluderMaterialsById = null,
  } = {}) {
    ensureActive();
    frameCount += 1;

    const pPos = Array.isArray(playerPosition)
      ? playerPosition
      : [playerPosition?.x || 0, playerPosition?.y || 0, playerPosition?.z || 0];

    // Step 1: 物理 + 弹簧臂 0 穿面 + 屏门 Dither
    const physicsOut = physics.update(deltaSeconds, {
      pivotPosition,
      desiredCameraPosition,
      camera,
      playerMaterial,
      occluderMaterialsById,
      externalForceTargets: {
        interactiveField: terrainAndWater.interactiveField,
      },
    });

    const resolvedCamPos = physicsOut?.springArm?.cameraPosition
      ? [physicsOut.springArm.cameraPosition.x, physicsOut.springArm.cameraPosition.y, physicsOut.springArm.cameraPosition.z]
      : (cameraPosition || (camera?.position ? [camera.position.x, camera.position.y, camera.position.z] : [pPos[0], pPos[1] + 2.2, pPos[2] + 4.5]));

    // Step 2: 昼夜天气 + 静动分离 CSM 阴影（太阳静止 0 DC）
    const weatherOut = dayTimeAndWeather.update(deltaSeconds, {
      cameraPosition: resolvedCamPos,
      playerPosition: pPos,
      targetPbrMaterials,
    });

    // Step 3: 天空云 + 环境探针 IBL/SH + SphereFog 地平线无缝对齐
    const skyOut = skyAndProbes.update(deltaSeconds, {
      cameraPosition: resolvedCamPos,
      playerPosition: pPos,
      sunDirection: weatherOut?.sunDirection,
      isInterior,
    });

    // Step 4: 地形 + 河道水花 + 局部滚动场 + 三环流式 + 随身提灯
    const terrainOut = terrainAndWater.update(deltaSeconds, {
      playerPosition: pPos,
      playerSpeedMetersPerSec,
      isWading,
    });

    const streamingOut = typeof streamingController.update === 'function'
      ? streamingController.update({ x: resolvedCamPos[0], y: resolvedCamPos[1], z: resolvedCamPos[2] })
      : null;

    const lanternOut = typeof lanternRig.update === 'function'
      ? lanternRig.update({
        deltaSeconds,
        playerPosition: { x: pPos[0], y: pPos[1], z: pPos[2] },
        zoneType: isInterior ? 'interior' : 'exterior',
      })
      : null;

    lastFrameSnapshot = {
      frameCount,
      cameraPosition: resolvedCamPos,
      isInterior: Boolean(isInterior),
      physics: physicsOut,
      weather: weatherOut,
      sky: skyOut,
      terrain: terrainOut,
      streaming: streamingOut,
      lantern: lanternOut,
      activeTextureUnits: getActiveTextureUnits(),
    };
    return lastFrameSnapshot;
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
    skyAndProbes.applyOriginShift(sx, sy, sz);
    terrainAndWater.applyOriginShift(sx, sy, sz);
    dayTimeAndWeather.applyOriginShift(sx, sy, sz);
    physics.applyOriginShift(sx, sy, sz);
  }

  function getActiveTextureUnits() {
    const sum =
      skyAndProbes.getTextureUnitCount() +
      terrainAndWater.getTextureUnitCount() +
      dayTimeAndWeather.getTextureUnitCount() +
      physics.getTextureUnitCount() +
      PIPELINE_TEXTURE_UNIT_BUDGET.BOX_SCENE_FOG +
      PIPELINE_TEXTURE_UNIT_BUDGET.FT_PBR_MATERIAL;
    return sum;
  }

  function getMemoryBytes() {
    return (
      skyAndProbes.getMemoryBytes() +
      terrainAndWater.getMemoryBytes() +
      dayTimeAndWeather.getMemoryBytes() +
      physics.getMemoryBytes()
    );
  }

  function getDiagnostics() {
    const activeTextureUnits = getActiveTextureUnits();
    return {
      pipelineVersion: '0.1.0.0',
      frameCount,
      activeTextureUnits,
      maxWebgl2TextureUnits: WEBGL2_MAX_TEXTURE_UNITS,
      textureBudgetPassed: activeTextureUnits <= WEBGL2_MAX_TEXTURE_UNITS,
      textureUnitBreakdown: { ...PIPELINE_TEXTURE_UNIT_BUDGET },
      totalOriginShift: [...totalOriginShift],
      memoryBytes: getMemoryBytes(),
      adapters: {
        skyAndProbes: skyAndProbes.getDiagnostics(),
        terrainAndWater: terrainAndWater.getDiagnostics(),
        dayTimeAndWeather: dayTimeAndWeather.getDiagnostics(),
        physics: physics.getDiagnostics(),
      },
      boxFogAlgorithm: typeof boxSceneFog.getDiagnostics === 'function' ? boxSceneFog.getDiagnostics().algorithm : null,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    skyAndProbes.dispose();
    terrainAndWater.dispose();
    dayTimeAndWeather.dispose();
    physics.dispose();
    if (typeof boxSceneFog.dispose === 'function') boxSceneFog.dispose();
    if (typeof sphereFog.dispose === 'function') sphereFog.dispose();
    if (typeof lanternRig.dispose === 'function') lanternRig.dispose();
    if (typeof spatialIndex.dispose === 'function') spatialIndex.dispose();
    disposed = true;
  }

  return {
    spatialIndex,
    streamingController,
    sphereFog,
    boxSceneFog,
    lanternRig,
    skyAndProbes,
    terrainAndWater,
    dayTimeAndWeather,
    physics,
    setTimeOfDay,
    setWeather,
    setFogAlgorithm,
    setShMode,
    update,
    applyOriginShift,
    getActiveTextureUnits,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}
