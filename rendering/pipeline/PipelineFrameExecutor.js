// PipelineFrameExecutor.js — FtWorldRenderPipeline 热路径零 GC 帧推进、GPU 出画与原点漂移同步执行单元（SPEC-ENG-KISS-001）。

import { NORMAL_MRT_MODES } from '../pbr/HybridForwardNormalPass.js';
import { AA_MODES } from '../post-process/AntiAliasing.js';
import { TERRAIN_TEXTURE_MODES } from '../terrain/ThreeTerrainAndWaterAdapter.js';
import {
  computePipelineActiveTextureUnits,
  computePipelineTotalRtRebuilds,
  fillPipelinePassTextureUnits,
} from './PipelineDiagnosticsCollector.js';

const EMPTY_FROZEN_ARRAY = Object.freeze([]);
const DEFAULT_ZERO_VEC3 = Object.freeze([0, 0, 0]);

/**
 * 构造期预分配全部热路径 scratch 容器与快照外壳（稳态 1,000 帧严格 0 新对象分配）。
 */
export function createPipelineFrameScratch(sub) {
  const scratchPlayerPos = [0, 0, 0];
  const scratchCamPos = [0, 0, 0];
  const scratchPlayerPosObj = { x: 0, y: 0, z: 0 };
  const scratchCamPosObj = { x: 0, y: 0, z: 0 };
  const scratchPassTextureUnits = { forward: 0, water: 0, box: 0, post: 0 };

  return {
    scratchPlayerPos,
    scratchCamPos,
    scratchPlayerPosObj,
    scratchCamPosObj,
    scratchPassTextureUnits,
    scratchPhysicsArgs: {
      pivotPosition: null,
      desiredCameraPosition: null,
      camera: null,
      playerMaterial: null,
      occluderMaterialsById: null,
      externalForceTargets: { interactiveField: sub.terrainAndWater.interactiveField },
    },
    scratchWeatherArgs: {
      cameraPosition: scratchCamPos,
      playerPosition: scratchPlayerPos,
      targetPbrMaterials: EMPTY_FROZEN_ARRAY,
    },
    scratchSkyArgs: {
      cameraPosition: scratchCamPos,
      playerPosition: scratchPlayerPos,
      sunDirection: null,
      isInterior: false,
    },
    scratchTerrainArgs: {
      playerPosition: scratchPlayerPos,
      playerSpeedMetersPerSec: 0,
      isWading: false,
    },
    scratchLanternArgs: {
      deltaSeconds: 1 / 60,
      playerPosition: scratchPlayerPosObj,
      zoneType: 'exterior',
    },
    scratchFoliageWind: { dirX: 1, dirZ: 0, strength: 1 },
    scratchFurWind: { x: 0, y: 0, z: 0 },
    scratchSsprArgs: { cameraPosition: scratchCamPos },
    scratchAaArgs: {
      deltaSeconds: 1 / 60,
      cameraYawDeg: 0,
      cameraFovDeg: 60,
      isRolling: false,
      cameraCut: false,
      opticsZoomChanged: false,
    },
    scratchRenderStatsArgs: {
      backend: sub.resolvedBackend,
      qualityPreset: sub.qualityTier,
      drsScale: 1,
      resolutionScale: 1,
      activeTextureUnits: 0,
      passTextureUnits: scratchPassTextureUnits,
      normalMrtMode: NORMAL_MRT_MODES.FULL,
      aaMode: AA_MODES.EDGE_LUMA,
      terrainTextureMode: TERRAIN_TEXTURE_MODES.SPLAT4_ORM,
    },
    scratchPostProcessStatsArgs: {
      bloomLevels: 0,
      bloomMs: 0,
      gtaoActive: false,
      gtaoMs: 0,
      dofEnabled: false,
      ssprMode: 'webgl2_ibl_fallback',
      ssprMs: 0,
      rtRebuildCount: 0,
      drsUvClampActive: true,
    },
    scratchSdfArgs: { camera: null, cameraPosition: scratchCamPos, renderer: sub.renderer },
    scratchSdfStatsArgs: {
      atlasBytes: 0,
      atlasOccupancy: 0,
      activeGlyphCount: 0,
      lruEvictions: 0,
      drawCalls: 0,
      backpressureSkips: 0,
    },
    lastFrameSnapshot: {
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
      passTextureUnits: scratchPassTextureUnits,
      activeTextureUnits: 0,
    },
  };
}

function resolveFramePositions(scratch, playerPosition, cameraPosition, camera, physicsOut) {
  const { scratchPlayerPos, scratchPlayerPosObj, scratchCamPos, scratchCamPosObj } = scratch;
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
}

function stepOptionalPhaseI2Modules(sub, scratch, weatherOut, deltaSeconds) {
  const windVec = weatherOut?.weather?.windVector;
  if (Array.isArray(windVec)) {
    const wx = windVec[0] || 0;
    const wy = windVec[1] || 0;
    const wz = windVec[2] || 0;
    const windSpeed = Math.hypot(wx, wz) || 1.0;
    if (sub.foliageWindSystem && typeof sub.foliageWindSystem.setWind === 'function') {
      scratch.scratchFoliageWind.dirX = windVec[0] || 1;
      scratch.scratchFoliageWind.dirZ = wz;
      scratch.scratchFoliageWind.strength = windSpeed;
      sub.foliageWindSystem.setWind(scratch.scratchFoliageWind);
    }
    if (sub.shellFurRenderer && typeof sub.shellFurRenderer.setWind === 'function') {
      scratch.scratchFurWind.x = wx;
      scratch.scratchFurWind.y = wy;
      scratch.scratchFurWind.z = wz;
      sub.shellFurRenderer.setWind(scratch.scratchFurWind);
    }
  }
  if (sub.oceanWaterSystem && typeof sub.oceanWaterSystem.update === 'function') sub.oceanWaterSystem.update(deltaSeconds);
  if (sub.foliageWindSystem && typeof sub.foliageWindSystem.update === 'function') sub.foliageWindSystem.update(deltaSeconds);
  if (sub.boxScanVolume && typeof sub.boxScanVolume.update === 'function') sub.boxScanVolume.update(deltaSeconds);
  if (sub.boxCloudShadowPass && typeof sub.boxCloudShadowPass.update === 'function') sub.boxCloudShadowPass.update(deltaSeconds);
  if (sub.sixCoreVfxSystem && typeof sub.sixCoreVfxSystem.update === 'function') sub.sixCoreVfxSystem.update(deltaSeconds);
}

/**
 * 热路径零 GC 执行全栈单帧更新并原地覆写 scratch.lastFrameSnapshot。
 */
export function executePipelineFrameUpdate(sub, scratch, frameCount, deltaSeconds, input = {}) {
  const {
    camera = null,
    cameraPosition = null,
    cameraYawDeg = 0,
    cameraFovDeg = 60,
    isRolling = false,
    cameraCut = false,
    opticsZoomChanged = false,
    playerPosition = DEFAULT_ZERO_VEC3,
    playerYaw = 0,
    playerSpeedMetersPerSec = 0,
    wadingActors = null,
    pivotPosition = null,
    desiredCameraPosition = null,
    isInterior = false,
    isWading = false,
    targetPbrMaterials = EMPTY_FROZEN_ARRAY,
    playerMaterial = null,
    occluderMaterialsById = null,
  } = input;

  // Step 1: 物理 + 弹簧臂 0 穿面 + 屏门 Dither
  scratch.scratchPhysicsArgs.pivotPosition = pivotPosition;
  scratch.scratchPhysicsArgs.desiredCameraPosition = desiredCameraPosition;
  scratch.scratchPhysicsArgs.camera = camera;
  scratch.scratchPhysicsArgs.playerMaterial = playerMaterial;
  scratch.scratchPhysicsArgs.occluderMaterialsById = occluderMaterialsById;
  const physicsOut = sub.physics.update(deltaSeconds, scratch.scratchPhysicsArgs);
  resolveFramePositions(scratch, playerPosition, cameraPosition, camera, physicsOut);

  // Step 2: 昼夜天气 + 静动分离 CSM + 局部阴影调度
  scratch.scratchWeatherArgs.targetPbrMaterials = targetPbrMaterials;
  const weatherOut = sub.dayTimeAndWeather.update(deltaSeconds, scratch.scratchWeatherArgs);
  const spotTasks = sub.spotShadowAtlas.collectRenderTasks();
  const dpPasses = sub.dualParaboloidShadow.collectRenderPasses();

  // Step 3: 天空云 + 环境探针 IBL/SH + SphereFog + 浓雾更新
  scratch.scratchSkyArgs.sunDirection = weatherOut?.sunDirection;
  scratch.scratchSkyArgs.isInterior = isInterior;
  const skyOut = sub.skyAndProbes.update(deltaSeconds, scratch.scratchSkyArgs);
  if (typeof sub.boxSceneFog.update === 'function') sub.boxSceneFog.update(deltaSeconds);

  // Step 4: 地形水体 + 三环流式 + 随身提灯 + 可选 Phase I-2 模块
  scratch.scratchTerrainArgs.playerSpeedMetersPerSec = playerSpeedMetersPerSec;
  scratch.scratchTerrainArgs.isWading = isWading;
  scratch.scratchTerrainArgs.wadingActors = wadingActors;
  const terrainOut = sub.terrainAndWater.update(deltaSeconds, scratch.scratchTerrainArgs);
  const streamingOut = typeof sub.streamingController.update === 'function' ? sub.streamingController.update(scratch.scratchCamPosObj) : null;
  if (typeof sub.lanternRig.setZoneContext === 'function') {
    sub.lanternRig.setZoneContext({ isIndoor: Boolean(isInterior), zoneType: isInterior ? 'indoor' : 'outdoor' });
  }
  const lanternOut =
    typeof sub.lanternRig.update === 'function'
      ? sub.lanternRig.update(deltaSeconds, scratch.scratchPlayerPosObj, playerYaw)
      : null;
  stepOptionalPhaseI2Modules(sub, scratch, weatherOut, deltaSeconds);

  // Step 5: 后处理全家桶（GTAO + SimpleBloom + SimpleDOF + SSPR/IBL + GTTone + AA + 室内全屏均匀底光联动）
  if (typeof sub.postProcessComposer.setInteriorBlend === 'function') {
    sub.postProcessComposer.setInteriorBlend(isInterior ? 1.0 : 0.0);
  }
  const gtaoOut = sub.gtaoLitePass.execute();
  const bloomOut = sub.simpleBloomPass.execute();
  const dofOut = sub.simpleDofPass.execute();
  const ssprOut = sub.ssprPass.execute(scratch.scratchSsprArgs);
  const toneState = sub.toneMapping.update(deltaSeconds);
  scratch.scratchAaArgs.deltaSeconds = deltaSeconds;
  scratch.scratchAaArgs.cameraYawDeg = cameraYawDeg;
  scratch.scratchAaArgs.cameraFovDeg = cameraFovDeg;
  scratch.scratchAaArgs.isRolling = isRolling;
  scratch.scratchAaArgs.cameraCut = cameraCut;
  scratch.scratchAaArgs.opticsZoomChanged = opticsZoomChanged;
  const aaState = sub.antiAliasing.updateFrame(scratch.scratchAaArgs);

  // Step 6: 零 GC 写入 FtProfiler 与复用 lastFrameSnapshot
  const activePreset = sub.qualityController.getActivePreset();
  const activeTextureUnits = computePipelineActiveTextureUnits(sub);
  fillPipelinePassTextureUnits(sub, scratch.scratchPassTextureUnits, activeTextureUnits);
  const totalRtRebuilds = computePipelineTotalRtRebuilds(sub);

  scratch.scratchRenderStatsArgs.qualityPreset = activePreset.tier;
  scratch.scratchRenderStatsArgs.drsScale = sub.drsScaler.currentScale;
  scratch.scratchRenderStatsArgs.resolutionScale = activePreset.resolutionScale;
  scratch.scratchRenderStatsArgs.activeTextureUnits = activeTextureUnits;
  scratch.scratchRenderStatsArgs.normalMrtMode = sub.hybridNormalPass.getDiagnostics().mode;
  scratch.scratchRenderStatsArgs.aaMode = aaState.mode;
  scratch.scratchRenderStatsArgs.terrainTextureMode = sub.terrainAndWater.getTerrainTextureMode();
  sub.profiler.recordRenderStats(scratch.scratchRenderStatsArgs);

  scratch.scratchPostProcessStatsArgs.bloomLevels = bloomOut.bloomLevels;
  scratch.scratchPostProcessStatsArgs.bloomMs = bloomOut.bloomMs;
  scratch.scratchPostProcessStatsArgs.gtaoActive = gtaoOut.gtaoActive;
  scratch.scratchPostProcessStatsArgs.gtaoMs = gtaoOut.gtaoMs;
  scratch.scratchPostProcessStatsArgs.dofEnabled = dofOut.dofEnabled;
  scratch.scratchPostProcessStatsArgs.ssprMode = ssprOut.ssprMode;
  scratch.scratchPostProcessStatsArgs.ssprMs = ssprOut.ssprMs;
  scratch.scratchPostProcessStatsArgs.rtRebuildCount = totalRtRebuilds;
  sub.profiler.recordPostProcess(scratch.scratchPostProcessStatsArgs);

  if (sub.sdfTextRenderer) {
    scratch.scratchSdfArgs.camera = camera;
    const sdfDiag = sub.sdfTextRenderer.update(scratch.scratchSdfArgs);
    scratch.scratchSdfStatsArgs.atlasBytes = sdfDiag.atlasBytes;
    scratch.scratchSdfStatsArgs.atlasOccupancy = sdfDiag.atlasOccupancy;
    scratch.scratchSdfStatsArgs.activeGlyphCount = sdfDiag.activeGlyphCount;
    scratch.scratchSdfStatsArgs.lruEvictions = sdfDiag.lruEvictions;
    scratch.scratchSdfStatsArgs.drawCalls = sdfDiag.drawCalls;
    scratch.scratchSdfStatsArgs.backpressureSkips = sdfDiag.backpressureSkips;
    sub.profiler.recordSdfText(scratch.scratchSdfStatsArgs);
  }
  sub.profiler.recordFrame(Math.max(1, Number(deltaSeconds) * 1000));

  const snap = scratch.lastFrameSnapshot;
  snap.frameCount = frameCount;
  snap.isInterior = Boolean(isInterior);
  snap.physics = physicsOut;
  snap.weather = weatherOut;
  snap.sky = skyOut;
  snap.terrain = terrainOut;
  snap.streaming = streamingOut;
  snap.lantern = lanternOut;
  snap.shadows.spotTasksCount = spotTasks.length;
  snap.shadows.dualParaboloidPassCount = dpPasses.length;
  snap.postProcess.gtaoOut = gtaoOut;
  snap.postProcess.bloomOut = bloomOut;
  snap.postProcess.dofOut = dofOut;
  snap.postProcess.ssprOut = ssprOut;
  snap.postProcess.toneState = toneState;
  snap.postProcess.aaState = aaState;
  snap.activeTextureUnits = activeTextureUnits;
  return snap;
}

export function executePipelineGpuRender(sub, scratch, targetScene, targetCamera) {
  const res = sub.postProcessComposer.render(targetScene, targetCamera);
  if (res.executed) {
    const rs = scratch.scratchRenderStatsArgs;
    rs.drawCalls = res.sceneDrawCalls || res.totalDrawCalls || 1;
    rs.triangles = res.sceneTriangles || 0;
    sub.profiler.recordRenderStats(rs);

    const pp = scratch.scratchPostProcessStatsArgs;
    pp.bloomLevels = res.bloomLevels;
    pp.bloomMs = res.bloomMs;
    pp.gtaoActive = res.gtaoActive;
    pp.gtaoMs = res.gtaoActive ? res.compositeMs : 0;
    pp.dofEnabled = res.dofEnabled;
    pp.ssprMode = sub.ssprPass.getDiagnostics().ssprMode;
    pp.ssprMs = sub.ssprPass.getDiagnostics().lastPassMs || 0;
    pp.rtRebuildCount = computePipelineTotalRtRebuilds(sub, res.rtRebuildCount);
    sub.profiler.recordPostProcess(pp);
  }
  return res;
}

export function applyPipelineOriginShift(sub, sx, sy, sz) {
  sub.spatialIndex.applyOriginShift(sx, sy, sz);
  if (typeof sub.streamingController.applyOriginShift === 'function') sub.streamingController.applyOriginShift(sx, sy, sz);
  if (typeof sub.sphereFog.applyOriginShift === 'function') sub.sphereFog.applyOriginShift(sx, sy, sz);
  if (typeof sub.boxSceneFog.applyOriginShift === 'function') sub.boxSceneFog.applyOriginShift(sx, sy, sz);
  sub.spotShadowAtlas.applyOriginShift(sx, sy, sz);
  sub.dualParaboloidShadow.applyOriginShift(sx, sy, sz);
  sub.skyAndProbes.applyOriginShift(sx, sy, sz);
  sub.terrainAndWater.applyOriginShift(sx, sy, sz);
  sub.dayTimeAndWeather.applyOriginShift(sx, sy, sz);
  sub.physics.applyOriginShift(sx, sy, sz);
  sub.ssprPass.applyOriginShift(sx, sy, sz);
  if (sub.oceanWaterSystem && typeof sub.oceanWaterSystem.applyOriginShift === 'function') sub.oceanWaterSystem.applyOriginShift(sx, sy, sz);
  if (sub.foliageWindSystem && typeof sub.foliageWindSystem.applyOriginShift === 'function') sub.foliageWindSystem.applyOriginShift(sx, sy, sz);
  if (sub.shellFurRenderer && typeof sub.shellFurRenderer.applyOriginShift === 'function') sub.shellFurRenderer.applyOriginShift(sx, sy, sz);
  if (sub.boxScanVolume && typeof sub.boxScanVolume.applyOriginShift === 'function') sub.boxScanVolume.applyOriginShift(sx, sy, sz);
  if (sub.boxCloudShadowPass && typeof sub.boxCloudShadowPass.applyOriginShift === 'function') sub.boxCloudShadowPass.applyOriginShift(sx, sy, sz);
  if (sub.sixCoreVfxSystem && typeof sub.sixCoreVfxSystem.applyOriginShift === 'function') sub.sixCoreVfxSystem.applyOriginShift(sx, sy, sz);
  if (sub.sdfTextRenderer && typeof sub.sdfTextRenderer.applyOriginShift === 'function') sub.sdfTextRenderer.applyOriginShift(sx, sy, sz);
  sub.profiler.recordOriginShift(1);
}
