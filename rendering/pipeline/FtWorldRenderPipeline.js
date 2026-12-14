// FtWorldRenderPipeline.js — FTEngine v0.3.5.0 全栈统一运行期门面主调度器（唯一渲染 L3 白名单 · SPEC-ENG-KISS-001 拆解重构）。
// 正交核心子单元（均位于 rendering/pipeline/）：
//   - PipelineSubsystemFactory.js：全栈子系统装配、画质/DRS/失上下文事件绑定与统一 dispose；
//   - PipelineFrameExecutor.js：预分配零 GC 热路径帧推进、ThreePostProcessComposer 出画与 ±100m 原点漂移同步；
//   - PipelineDiagnosticsCollector.js：WebGL2 <=16 纹理槽三本账、显存总账与全栈诊断快照采集。
// 绝对红线：activeTextureUnits <= 16 / 4 轮切档+DRS+失上下文显存 +0/+0 / 零 DOM 强依赖 / 零 editor 或 Plugins 静态依赖。

import {
  PIPELINE_TEXTURE_UNIT_BUDGET,
  WEBGL2_MAX_TEXTURE_UNITS,
  attachPipelineGraphics,
  createPipelineSubsystems,
  disposePipelineSubsystems,
} from './PipelineSubsystemFactory.js';
import {
  applyPipelineOriginShift,
  createPipelineFrameScratch,
  executePipelineFrameUpdate,
  executePipelineGpuRender,
} from './PipelineFrameExecutor.js';
import {
  buildPipelineDiagnosticsSnapshot,
  computePipelineActiveTextureUnits,
  computePipelineMemoryBytes,
  fillPipelinePassTextureUnits,
} from './PipelineDiagnosticsCollector.js';

export { WEBGL2_MAX_TEXTURE_UNITS, PIPELINE_TEXTURE_UNIT_BUDGET };

/**
 * 创建 FTEngine 全栈统一世界渲染与物理门面（主调度器：游戏项目 5~10 行即开即用）。
 */
export function createFtWorldRenderPipeline(options = {}) {
  const sub = createPipelineSubsystems(options);
  const scratch = createPipelineFrameScratch(sub);
  const runtimeState = {
    disposed: false,
    frameCount: 0,
    totalOriginShift: [0, 0, 0],
  };

  function ensureActive() {
    if (runtimeState.disposed) throw new Error('FtWorldRenderPipeline 已销毁，不可继续调用');
  }

  function attachGraphics(nextGraphics) {
    ensureActive();
    const bound = attachPipelineGraphics(sub, nextGraphics);
    scratch.scratchRenderStatsArgs.backend = sub.resolvedBackend;
    return bound;
  }

  function setQualityTier(tier) {
    ensureActive();
    return sub.qualityController.setTier(tier);
  }

  function setDrsScale(scale) {
    ensureActive();
    const next = sub.drsScaler.setTargetScale(scale, { reason: 'pipeline_api' });
    sub.hybridNormalPass.setDrsScale(next);
    sub.antiAliasing.setDrsUvScale(sub.drsScaler.uvScale);
    sub.gtaoLitePass.setDrsScale(next);
    sub.simpleBloomPass.setDrsScale(next);
    sub.simpleDofPass.setDrsScale(next);
    sub.ssprPass.setDrsScale(next);
    sub.postProcessComposer.setDrsScale(next);
    return next;
  }

  function setViewportSize(width, height) {
    ensureActive();
    sub.drsScaler.setLogicalCssViewport(width, height);
    sub.gtaoLitePass.setViewportSize(width, height);
    sub.simpleBloomPass.setViewportSize(width, height);
    sub.ssprPass.setViewportSize(width, height);
    sub.postProcessComposer.setViewportSize(width, height);
  }

  function transitionLutPreset(lutPresetId, durationSeconds = 0.4) {
    ensureActive();
    return sub.toneMapping.transitionLutPreset(lutPresetId, durationSeconds);
  }

  function setBloomStagePreset(presetOrId) {
    ensureActive();
    return sub.simpleBloomPass.setStagePreset(presetOrId);
  }

  function setCombatState(inCombat) {
    ensureActive();
    return sub.simpleDofPass.setCombatState(inCombat);
  }

  function setTerrainTextureMode(mode) {
    ensureActive();
    return sub.terrainAndWater.setTerrainTextureMode(mode);
  }

  function setTimeOfDay(hour24) {
    ensureActive();
    return sub.dayTimeAndWeather.setTimeOfDay(hour24);
  }

  function setWeather(weatherType, transitionSeconds = 0.0) {
    ensureActive();
    return sub.dayTimeAndWeather.setWeather(weatherType, transitionSeconds);
  }

  function setFogAlgorithm(algorithm) {
    ensureActive();
    return typeof sub.boxSceneFog.setAlgorithm === 'function' ? sub.boxSceneFog.setAlgorithm(algorithm) : algorithm;
  }

  function setShMode(mode) {
    ensureActive();
    return sub.skyAndProbes.setShMode(mode);
  }

  function transitionTonePreset(presetOrId, durationSeconds = 0.6) {
    ensureActive();
    return sub.toneMapping.transitionToPreset(presetOrId, durationSeconds);
  }

  /**
   * 单帧统一推进全栈渲染、物理、后处理与 Profiler 遥测（热路径零 GC 复用预分配 scratch 容器）。
   */
  function update(deltaSeconds = 1 / 60, frameInput = {}) {
    ensureActive();
    if (sub.contextRecovery.submissionsPaused) return scratch.lastFrameSnapshot;
    runtimeState.frameCount += 1;
    return executePipelineFrameUpdate(sub, scratch, runtimeState.frameCount, deltaSeconds, frameInput);
  }

  /**
   * 真实 Three.js WebGL2 一键出画入口（无头 Node 态诚实返回 { executed: false, simulated: true }）。
   */
  function render(targetScene = sub.scene, targetCamera = null) {
    ensureActive();
    return executePipelineGpuRender(sub, scratch, targetScene, targetCamera);
  }

  /**
   * 全栈同步 ±100m 大世界整格原点漂移（零误差、零粒子虚假冲量）。
   */
  function applyOriginShift(dx, dy, dz) {
    ensureActive();
    const sx = Number(dx) || 0;
    const sy = Number(dy) || 0;
    const sz = Number(dz) || 0;
    runtimeState.totalOriginShift[0] += sx;
    runtimeState.totalOriginShift[1] += sy;
    runtimeState.totalOriginShift[2] += sz;
    applyPipelineOriginShift(sub, sx, sy, sz);
  }

  function getActiveTextureUnits() {
    return computePipelineActiveTextureUnits(sub);
  }

  function getPassTextureUnits() {
    return fillPipelinePassTextureUnits(sub, { forward: 0, water: 0, box: 0, post: 0 });
  }

  function getMemoryBytes() {
    return computePipelineMemoryBytes(sub);
  }

  function getDiagnostics() {
    return buildPipelineDiagnosticsSnapshot(sub, runtimeState);
  }

  function dispose() {
    if (runtimeState.disposed) return;
    disposePipelineSubsystems(sub);
    runtimeState.disposed = true;
  }

  return {
    get graphics() { return sub.graphics; },
    attachGraphics,
    eventBus: sub.eventBus,
    profiler: sub.profiler,
    qualityController: sub.qualityController,
    drsScaler: sub.drsScaler,
    contextRecovery: sub.contextRecovery,
    hybridNormalPass: sub.hybridNormalPass,
    spotShadowAtlas: sub.spotShadowAtlas,
    dualParaboloidShadow: sub.dualParaboloidShadow,
    toneMapping: sub.toneMapping,
    antiAliasing: sub.antiAliasing,
    gtaoLitePass: sub.gtaoLitePass,
    simpleBloomPass: sub.simpleBloomPass,
    simpleDofPass: sub.simpleDofPass,
    ssprPass: sub.ssprPass,
    postProcessComposer: sub.postProcessComposer,
    oceanWaterSystem: sub.oceanWaterSystem,
    foliageWindSystem: sub.foliageWindSystem,
    shellFurRenderer: sub.shellFurRenderer,
    boxScanVolume: sub.boxScanVolume,
    boxCloudShadowPass: sub.boxCloudShadowPass,
    sixCoreVfxSystem: sub.sixCoreVfxSystem,
    sdfTextRenderer: sub.sdfTextRenderer,
    spatialIndex: sub.spatialIndex,
    streamingController: sub.streamingController,
    sphereFog: sub.sphereFog,
    boxSceneFog: sub.boxSceneFog,
    lanternRig: sub.lanternRig,
    skyAndProbes: sub.skyAndProbes,
    terrainAndWater: sub.terrainAndWater,
    dayTimeAndWeather: sub.dayTimeAndWeather,
    physics: sub.physics,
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
