// PipelineDiagnosticsCollector.js — FtWorldRenderPipeline 纹理槽预算、显存总账与诊断快照采集纯计算单元（SPEC-ENG-KISS-001）。

import {
  PIPELINE_TEXTURE_UNIT_BUDGET,
  PIPELINE_VERSION,
  WEBGL2_MAX_TEXTURE_UNITS,
} from './PipelineSubsystemFactory.js';

export function computePipelineActiveTextureUnits(sub) {
  return (
    sub.skyAndProbes.getTextureUnitCount() +
    sub.terrainAndWater.getTextureUnitCount() +
    sub.dayTimeAndWeather.getTextureUnitCount() +
    sub.spotShadowAtlas.getDiagnostics().atlasTextureUnits +
    sub.physics.getTextureUnitCount() +
    PIPELINE_TEXTURE_UNIT_BUDGET.BOX_SCENE_FOG +
    PIPELINE_TEXTURE_UNIT_BUDGET.FT_PBR_MATERIAL
  );
}

export function fillPipelinePassTextureUnits(sub, out, activeForwardUnits = computePipelineActiveTextureUnits(sub)) {
  const toneState = sub.toneMapping.getState();
  const cg = toneState.colorGrading || {};
  const postUnits =
    2 +
    (cg.lutEnabled && cg.lutMemoryBytes > 0 ? 1 : 0) +
    (sub.simpleBloomPass.getDiagnostics().bloomEnabled ? 1 : 0) +
    (sub.gtaoLitePass.getDiagnostics().gtaoActive ? 1 : 0) +
    (sub.ssprPass.getDiagnostics().ssprMode === 'webgpu_arbitrary_plane' ? 1 : 0);
  out.forward = activeForwardUnits;
  out.water = sub.terrainAndWater.getTextureUnitCount();
  out.box = PIPELINE_TEXTURE_UNIT_BUDGET.BOX_SCENE_FOG + 1;
  out.post = postUnits;
  return out;
}

export function computePipelineTotalRtRebuilds(sub, composerRebuildCountOverride = null) {
  return (
    sub.drsScaler.getState().rtRebuildCount +
    sub.hybridNormalPass.getDiagnostics().rtRebuildCount +
    sub.antiAliasing.getState().rtRebuildCount +
    sub.gtaoLitePass.getDiagnostics().rtRebuildCount +
    sub.simpleBloomPass.getDiagnostics().rtRebuildCount +
    sub.simpleDofPass.getDiagnostics().rtRebuildCount +
    sub.ssprPass.getDiagnostics().rtRebuildCount +
    (composerRebuildCountOverride !== null
      ? composerRebuildCountOverride
      : sub.postProcessComposer.getDiagnostics().rtRebuildCount)
  );
}

export function computePipelineMemoryBytes(sub) {
  return (
    sub.skyAndProbes.getMemoryBytes() +
    sub.terrainAndWater.getMemoryBytes() +
    sub.dayTimeAndWeather.getMemoryBytes() +
    sub.physics.getMemoryBytes() +
    sub.hybridNormalPass.getDiagnostics().memoryBytes +
    sub.spotShadowAtlas.getDiagnostics().memoryBytes +
    (sub.toneMapping.getState().colorGrading?.lutMemoryBytes || 0) +
    sub.gtaoLitePass.getDiagnostics().memoryBytes +
    sub.simpleBloomPass.getDiagnostics().memoryBytes +
    sub.simpleDofPass.getDiagnostics().memoryBytes +
    sub.ssprPass.getDiagnostics().memoryBytes +
    sub.postProcessComposer.getMemoryBytes() +
    (sub.oceanWaterSystem && typeof sub.oceanWaterSystem.getMemoryBytes === 'function' ? sub.oceanWaterSystem.getMemoryBytes() : 0) +
    (sub.foliageWindSystem && typeof sub.foliageWindSystem.getMemoryBytes === 'function' ? sub.foliageWindSystem.getMemoryBytes() : 0) +
    (sub.shellFurRenderer && typeof sub.shellFurRenderer.getMemoryBytes === 'function' ? sub.shellFurRenderer.getMemoryBytes() : 0) +
    (sub.sixCoreVfxSystem && typeof sub.sixCoreVfxSystem.getMemoryBytes === 'function' ? sub.sixCoreVfxSystem.getMemoryBytes() : 0) +
    (sub.sdfTextRenderer ? sub.sdfTextRenderer.getDiagnostics().atlasBytes : 0)
  );
}

export function buildPipelineDiagnosticsSnapshot(sub, runtimeState) {
  const activeTextureUnits = computePipelineActiveTextureUnits(sub);
  const passTextureUnits = fillPipelinePassTextureUnits(sub, { forward: 0, water: 0, box: 0, post: 0 }, activeTextureUnits);
  const maxPassTextureUnits = Math.max(
    passTextureUnits.forward,
    passTextureUnits.water,
    passTextureUnits.box,
    passTextureUnits.post
  );
  const activePreset = sub.qualityController.getActivePreset();

  return {
    pipelineVersion: PIPELINE_VERSION,
    frameCount: runtimeState.frameCount,
    graphics: sub.graphics ? sub.graphics.getDiagnostics() : null,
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
    totalOriginShift: [...runtimeState.totalOriginShift],
    memoryBytes: computePipelineMemoryBytes(sub),
    qualityTier: sub.qualityController.getDiagnostics().activeTier,
    drsState: sub.drsScaler.getState(),
    hybridNormal: sub.hybridNormalPass.getDiagnostics(),
    spotShadowAtlas: sub.spotShadowAtlas.getDiagnostics(),
    dualParaboloidShadow: sub.dualParaboloidShadow.getDiagnostics(),
    toneMapping: sub.toneMapping.getState(),
    antiAliasing: sub.antiAliasing.getState(),
    gtaoLite: sub.gtaoLitePass.getDiagnostics(),
    simpleBloom: sub.simpleBloomPass.getDiagnostics(),
    simpleDof: sub.simpleDofPass.getDiagnostics(),
    ssprReflection: sub.ssprPass.getDiagnostics(),
    postProcessComposer: sub.postProcessComposer.getDiagnostics(),
    sdfText: sub.sdfTextRenderer ? sub.sdfTextRenderer.getDiagnostics() : null,
    phaseI2Modules: {
      oceanWaterEnabled: Boolean(sub.oceanWaterSystem),
      foliageEnabled: Boolean(sub.foliageWindSystem),
      shellFurEnabled: Boolean(sub.shellFurRenderer),
      boxScanEnabled: Boolean(sub.boxScanVolume),
      boxCloudShadowEnabled: Boolean(sub.boxCloudShadowPass),
      sixCoreVfxEnabled: Boolean(sub.sixCoreVfxSystem),
    },
    contextRecovery: sub.contextRecovery.getDiagnostics(),
    contextRestoredReloads: { ...sub.reloadCounters },
    adapters: {
      skyAndProbes: sub.skyAndProbes.getDiagnostics(),
      terrainAndWater: sub.terrainAndWater.getDiagnostics(),
      dayTimeAndWeather: sub.dayTimeAndWeather.getDiagnostics(),
      physics: sub.physics.getDiagnostics(),
    },
    boxFogAlgorithm: typeof sub.boxSceneFog.getDiagnostics === 'function' ? sub.boxSceneFog.getDiagnostics().algorithm : null,
    profilerSnapshot: sub.profiler.getSnapshot(),
    disposed: runtimeState.disposed,
  };
}
