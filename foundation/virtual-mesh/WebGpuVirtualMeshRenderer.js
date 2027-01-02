// WebGpuVirtualMeshRenderer.js — 真原生 WebGPU 两级 GPU-Driven VirtualMesh 渲染管线（4B/px VisBuffer + 统一 Shadow Color + 双模透光/镂空阴影，决策 #192 瘦身 <=360L）。
// 零 Three.js/DOM 静态依赖；光影/材质控制表面抽离至 WebGpuVirtualMeshRendererControls.js，保留全部原有公开 API 100% 兼容。

import { DEFAULT_FT_PBR_MATERIALS, DEFAULT_DAYLIGHT_SH9, packFtvmAssetsToGpuMegabuffer } from './VirtualMeshMegabufferPacker.js';
import { buildPagedAssetMetadata, createWebGpuVirtualMeshPagePool } from './WebGpuVirtualMeshPagePool.js';
import { createWebGpuVirtualMeshCsm } from './WebGpuVirtualMeshCsm.js';
import { createWebGpuAdditionalLightShadowPass } from './WebGpuAdditionalLightShadowPass.js';
import { VSM_SHADOW_MODES, normalizeVsmShadowMode, createWebGpuVirtualShadowMapPass } from './WebGpuVirtualShadowMapPass.js';
import { computeCsmPenumbraScales, computeAdaptiveCsmBiases, createWebGpuCsmMinMipPass } from './WebGpuCsmMinMipPass.js';
import { SHADOW_FILTER_MODE_IDS, createWebGpuScreenSpaceShadowPass } from './WebGpuScreenSpaceShadowPass.js';
import { createWebGpuVirtualMeshPbrTextureArrays } from './VirtualMeshPbrTextureArrayBuilder.js';
import { createWebGpuTimestampProfiler } from './WebGpuTimestampProfiler.js';
import { createWebGpuHdrGammaBlitPass } from './WebGpuHdrGammaBlitPass.js';
import { buildSpatialChunksFromInstances, buildHybridMegaContinentChunks, createWebGpuChunkCullSubsystem } from './WebGpuVirtualMeshChunkCull.js';
import { createWebGpuVirtualMeshSwRaster } from './WebGpuVirtualMeshSwRaster.js';
import { createWebGpuVirtualMeshImpostorPass } from './WebGpuVirtualMeshImpostorPass.js';
import { createWebGpuTileMaterialResolve } from './WebGpuTileMaterialResolve.js';
import { DEFAULT_VM_ENV_COLORS, writeVmEnvColorsToUniform, createVmGiVolumeAndSpecAaBridge } from './VirtualMeshTileResolveHelpersWgsl.js';
import { createWebGpuVirtualMeshSkinning } from './WebGpuVirtualMeshSkinning.js';
import { createWebGpuScreenSpaceGtaoPass } from './WebGpuScreenSpaceGtaoPass.js';
import { createWebGpuTileLightCuller } from './WebGpuTileLightCuller.js';
import { createWebGpuVirtualMeshWaterPass } from './WebGpuVirtualMeshWaterPass.js';
import { createWebGpuVirtualMeshPicker } from './WebGpuVirtualMeshPicker.js';
import { createVirtualMeshDynamicInstancePool } from './VirtualMeshDynamicInstancePool.js';
import { createVirtualMeshPageCache } from './VirtualMeshPageCache.js';
import { FT_TSR_PRESETS, getHaltonJitterPx, applyClipJitterToVp, invertMat4, mulMat4, createWebGpuFtTsrPass } from './WebGpuFtTsrPass.js';
import { createWebGpuFtFrameGenPass } from './WebGpuFtFrameGenPass.js';
import { createWebGpuClusterBvhSubsystem } from './VirtualMeshClusterBvh.js';
import { VM_FB_OFFSET, VM_INSTANCE_STRIDE_BYTES, VM_INSTANCE_STRIDE_F32 } from './VmWgslCommon.js';
import { createFrameBudgetGovernor } from './FrameBudgetGovernor.js';
import { createRenderTargetGenerationPool } from './RenderTargetGenerationPool.js';
import { createMaterialArrayRegistry } from './MaterialArrayRegistry.js';
import { createVirtualMeshRenderGraph, registerDefaultVirtualMeshPasses } from './VirtualMeshRenderGraph.js';
import { createFtShadowTransmittanceAndCutoffPass } from '../shadows/FtShadowTransmittanceAndCutoff.js';
import { normalizeShadowColor } from '../shadows/FtShadowColorMath.js';
import { createVmRendererControlSurface } from './WebGpuVirtualMeshRendererControls.js';
import { initVmWebGpuDeviceAndContext, createVmGpuBuffers, createVmCorePipelines, createVmHiZCullBindGroups, computeVmCameraBasisAndFastMove, writeVmCullUniforms, writeVmResolveUniforms, encodeVmInterruptedPresent, createVmReadbackCounters, applyVmReadbackBuffer, buildVmRendererStats } from './WebGpuVirtualMeshRendererHelpers.js';

export { DEFAULT_FT_PBR_MATERIALS, packFtvmAssetsToGpuMegabuffer };
const MAX_VERTS_PER_INDIRECT_CLUSTER = 128 * 3;

/** 创建真原生 WebGPU 三级 GPU-Driven VirtualMesh 渲染器（含 4K Hi-Z + FT-TSR + FT-FrameGen + 全光源 Shadow Color + 双模透光/镂空阴影）。 */
export async function createWebGpuVirtualMeshRenderer({
  canvas, ftvmBuffers, instances = [], materials = null, errorThresholdPx = 0.75, maxVisibleClusters = 1024 * 1024,
  vramPagePoolBytes = 64 * 1024 * 1024, streamingMode = 'auto', createHiZPyramid = null, enableHiZ = true,
  enableCsm = true, csmTimeSlicing = true, shadowFilterMode = 'power3', shadowMode = VSM_SHADOW_MODES.ATLAS_ADAPTIVE, vsmPhysicalPoolResolution = 'auto', vsmMaxPagesPerFrame = 32, csmShadowMapSize = 1024, csmSplits = [52, 165, 440],
  enableScreenSpaceShadow = true, ssShadowHalfRes = false, ssShadowBilateral = true, pcssSoftness = 1.0, pcssMaxRadiusTexels = 6.0,
  sunDirection = [0.58, 0.72, 0.38], sunIntensity = 3.1, sunColor = [1.0, 0.93, 0.80], sunShadowColor = [0.0, 0.0, 0.0],
  shadowTransmittanceEnabled = true, fogDensity = 0.0022, environmentColors = null,
  impostorDist = 3000, swThresholdPx = 18.0, pcfRadiusTexels = 1.15, pbrTextureSize = 256, customPbrTextures = null,
  maxFramesInFlight = 3, onGpuFrameDone = null, targetSourceTris = 0, chunkSize = 128,
  enableGtao = true, maxSkinBones = 128, maxSkinFrames = 128, dynamicLights = null, waterConfig = null,
  dynamicPoolSlots = 512, enablePageCache = false, autoDrs = false, targetGpuFrameMs = 14.0, configRegistry = null,
  tsrMode = 'native', blitAaMode = 'half_pixel', enableFrameGen = false, fetchImpl = null, onDeviceLost = null, navigatorObj = globalThis.navigator,
} = {}) {
  if (!Array.isArray(ftvmBuffers) || ftvmBuffers.length === 0) return { supported: false, reason: 'empty_ftvm_assets' };
  let deviceLost = false;
  const gpuInit = await initVmWebGpuDeviceAndContext({ canvas, navigatorObj, onDeviceLost: (info) => { deviceLost = true; onDeviceLost?.(info); } });
  if (!gpuInit.ok) return { supported: false, reason: gpuInit.reason };
  const { device, ctx, format, supportsSubgroups } = gpuInit, tsProf = createWebGpuTimestampProfiler(device);
  const pagedMeta = buildPagedAssetMetadata(ftvmBuffers), pageCache = enablePageCache ? createVirtualMeshPageCache() : null;
  const pagePool = createWebGpuVirtualMeshPagePool({ device, meta: pagedMeta, vramBudgetBytes: vramPagePoolBytes, streamingMode, fetchImpl, pageCache });
  const materialRegistry = createMaterialArrayRegistry({ materials }), safeDynPool = Math.max(0, Math.trunc(Number(dynamicPoolSlots) || 0));
  const chunkData = Number(targetSourceTris) > 0
    ? buildHybridMegaContinentChunks({ explicitInstances: instances, meshRanges: pagedMeta.meshRanges, targetSourceTris: Number(targetSourceTris), chunkSize: Math.max(128, chunkSize), defaultMaterialCount: DEFAULT_FT_PBR_MATERIALS.length, dynamicPoolSlots: safeDynPool })
    : buildSpatialChunksFromInstances(instances, pagedMeta.meshRanges, { chunkSize, defaultMaterialCount: DEFAULT_FT_PBR_MATERIALS.length, dynamicPoolSlots: safeDynPool });
  const explicitInstCount = chunkData.explicitInstanceCount ?? chunkData.instanceCount, staticExplicitCount = chunkData.staticExplicitCount ?? explicitInstCount;
  const dynSlotCount = chunkData.mode === 'hybrid_continent' ? 1048576 : 0, instData = new ArrayBuffer(Math.max(1, explicitInstCount + dynSlotCount) * VM_INSTANCE_STRIDE_BYTES);
  new Uint8Array(instData).set(chunkData.instanceBytes, 0);
  const instF32 = new Float32Array(instData), instU32 = new Uint32Array(instData);
  const dynamicPool = createVirtualMeshDynamicInstancePool({ instData, baseSlot: chunkData.dynamicPoolBaseSlot ?? staticExplicitCount, capacity: chunkData.dynamicPoolSlots ?? 0, meshCount: pagedMeta.meshRanges.length, defaultMaterialCount: DEFAULT_FT_PBR_MATERIALS.length });
  const totalPairs = chunkData.totalPairs, sourceSceneLod0Tris = chunkData.sourceSceneLod0Tris, avgInstLod0Tris = chunkData.avgLod0Tris || (sourceSceneLod0Tris / Math.max(1, chunkData.instanceCount));

  const maxTaskTiles = 1048576, maxVisDraws = Math.min(Math.max(256, totalPairs), Math.max(1024, Math.trunc(maxVisibleClusters))), maxSwDraws = 1048560, maxImpostors = 589824;
  const { meshMetaGpu, clusterMetaGpu, materialGpu, instanceGpu, taskTilesGpu, tileDispatchGpu, visibleDrawsGpu, occludedCandGpu, indirectArgsBGpu, readbackGpu, cullUniformGpu, camUniformAGpu, camUniformBGpu, resolveUniformGpu } = createVmGpuBuffers({ device, pagedMeta, materialRegistry, instData, maxTaskTiles, maxVisDraws, maxSwDraws, maxImpostors });
  const yieldSlice = () => new Promise((r) => setTimeout(r, 0));
  const pbrTexArrays = createWebGpuVirtualMeshPbrTextureArrays(device, { size: pbrTextureSize, layerCount: materialRegistry.layerCount, customTextures: customPbrTextures });
  materialRegistry.validateTextureArrays(pbrTexArrays); await yieldSlice();
  const hdrGammaBlit = createWebGpuHdrGammaBlitPass(device, format, { aaMode: blitAaMode });
  const clusterBvh = createWebGpuClusterBvhSubsystem({ device, bvhNodeBytes: pagedMeta.bvhNodeBytes, cullUniformGpu, instanceGpu, pageTableGpu: pagePool.pageTableGpu, leafTaskTilesGpu: taskTilesGpu, leafDispatchGpu: tileDispatchGpu, cullFeedbackGpu: pagePool.cullFeedbackGpu, maxQueueItems: maxTaskTiles, maxLeafTiles: maxTaskTiles, maxPasses: Math.max(5, Math.min(8, pagedMeta.bvhMaxDepth || 5)) });
  const chunkCull = createWebGpuChunkCullSubsystem({ device, chunkData, cullUniformGpu, meshMetaGpu, instanceGpu, taskTilesGpu: clusterBvh.rootQueueGpu, tileDispatchGpu: clusterBvh.rootDispatchGpu, occludedCandGpu, cullFeedbackGpu: pagePool.cullFeedbackGpu });

  const skinning = createWebGpuVirtualMeshSkinning({ device, maxBones: maxSkinBones, maxFrames: maxSkinFrames });
  const gtaoPass = createWebGpuScreenSpaceGtaoPass({ device, configRegistry }); gtaoPass.setEnabled(enableGtao);
  const tileLightCuller = createWebGpuTileLightCuller({ device }); if (Array.isArray(dynamicLights) && dynamicLights.length) tileLightCuller.setLights(dynamicLights);
  const waterPass = createWebGpuVirtualMeshWaterPass({ device, ...(waterConfig || {}) }), picker = createWebGpuVirtualMeshPicker({ device, visibleDrawsGpu, instanceGpu });
  const useAlphaTestVis = Array.isArray(materials) && materials.some((m) => Number(m?.alphaCutoff) > 0.001);
  const { instanceCullPipeline, cullPipeline, phase2Pipeline, visPipeline, dummyHiZTex, dummyHiZView, visBindGroupA, visBindGroupB } = createVmCorePipelines({ device, useAlphaTestVis, camUniformAGpu, camUniformBGpu, clusterMetaGpu, instanceGpu, visibleDrawsGpu, pagePool, materialGpu, skinning, pbrTexArrays });
  await yieldSlice();

  const hiZ = typeof createHiZPyramid === 'function' ? createHiZPyramid({ device, reverseZ: true, maxBaseWidth: 1024, maxBaseHeight: 512 }) : null;
  const csm = createWebGpuVirtualMeshCsm({ device, instanceCullPipeline, meshesGpu: meshMetaGpu, instancesGpu: instanceGpu, clustersGpu: clusterMetaGpu, verticesGpu: pagePool.vertexPoolGpu, indicesGpu: pagePool.indexPoolGpu, pageTableGpu: pagePool.pageTableGpu, boneTexView: skinning.boneTexView, dummyHiZView, maxTaskTiles, maxShadowDraws: Math.min(maxVisDraws, 1048576), shadowMapSize: csmShadowMapSize, splits: csmSplits, enableTimeSlicing: csmTimeSlicing }); await yieldSlice();
  const additionalShadowPass = createWebGpuAdditionalLightShadowPass({ device, csm, instanceCullPipeline, meshesGpu: meshMetaGpu, instancesGpu: instanceGpu, clustersGpu: clusterMetaGpu, verticesGpu: pagePool.vertexPoolGpu, indicesGpu: pagePool.indexPoolGpu, pageTableGpu: pagePool.pageTableGpu, boneTexView: skinning.boneTexView, dummyHiZView, maxTaskTiles: Math.min(maxTaskTiles, 131072), maxShadowDraws: Math.min(maxVisDraws, 262144) }); await yieldSlice();
  const initShadowMode = normalizeVsmShadowMode(shadowMode);
  const vsmPass = createWebGpuVirtualShadowMapPass({ device, csm, instanceCullPipeline, meshesGpu: meshMetaGpu, instancesGpu: instanceGpu, clustersGpu: clusterMetaGpu, verticesGpu: pagePool.vertexPoolGpu, indicesGpu: pagePool.indexPoolGpu, pageTableGpu: pagePool.pageTableGpu, boneTexView: skinning.boneTexView, dummyHiZView, maxPagesPerFrame: vsmMaxPagesPerFrame, physicalPoolResolution: vsmPhysicalPoolResolution, initialEnabled: initShadowMode === VSM_SHADOW_MODES.VSM_VIRTUAL });
  const shadowTransmittancePass = createFtShadowTransmittanceAndCutoffPass({ device, transmittanceEnabled: shadowTransmittanceEnabled });
  const csmMinMipPass = createWebGpuCsmMinMipPass({ device, csmArrayView: csm.csmArrayView, shadowMapSize: csm.shadowMapSize, enabled: true });
  const ssShadowPass = createWebGpuScreenSpaceShadowPass({ device, csmArrayView: csm.csmArrayView, shadowCmpSampler: csm.shadowCmpSampler, enabled: enableScreenSpaceShadow, halfRes: ssShadowHalfRes, bilateralBlur: ssShadowBilateral, maxPenumbraTexels: pcssMaxRadiusTexels }); await yieldSlice();
  const swRaster = createWebGpuVirtualMeshSwRaster({ device, clusterMetaGpu, instanceGpu, visibleDrawsGpu, cullFeedbackGpu: pagePool.cullFeedbackGpu, boneTexView: skinning.boneTexView, swDrawOffset: maxVisDraws * 2, vertexPoolGpu: pagePool.vertexPoolGpu, indexPoolGpu: pagePool.indexPoolGpu, pageTableGpu: pagePool.pageTableGpu, maxSwDraws }); await yieldSlice();
  const impostorPass = createWebGpuVirtualMeshImpostorPass({ device, hdrFormat: hdrGammaBlit.hdrFormat, meshMetaGpu, instanceGpu, occludedCandGpu, materialGpu, impPairOffset: maxVisDraws, archetypeCount: pagedMeta.meshRanges.length, materials: materials || DEFAULT_FT_PBR_MATERIALS, maxImpostors }); await yieldSlice();
  const tileResolve = createWebGpuTileMaterialResolve({ device, resolveUniformGpu, clusterMetaGpu, instanceGpu, visibleDrawsGpu, vertexPoolGpu: pagePool.vertexPoolGpu, indexPoolGpu: pagePool.indexPoolGpu, pageTableGpu: pagePool.pageTableGpu, materialGpu, csmArrayView: csm.csmArrayView, shadowCmpSampler: csm.shadowCmpSampler, pbrTexArrays, boneTexView: skinning.boneTexView, shadowAtlasView: () => additionalShadowPass.atlasView, shadowMetaView: additionalShadowPass.metaView, vsmPhysicalPoolView: () => vsmPass.physicalPoolView, vsmPageTableView: () => vsmPass.pageTableView, vsmClipmapMetaView: () => vsmPass.clipmapMetaView }); await yieldSlice();

  const tsrPass = createWebGpuFtTsrPass({ device }), frameGenPass = createWebGpuFtFrameGenPass({ device }), renderGraph = createVirtualMeshRenderGraph(), rtPool = createRenderTargetGenerationPool({ device });
  let cullBindGroup = null, phase2BindGroup = null, boundHiZView = null;
  function rebuildHiZBindGroups(hiZView) {
    if (boundHiZView === hiZView && cullBindGroup) return;
    boundHiZView = hiZView;
    ({ cullBindGroup, phase2BindGroup } = createVmHiZCullBindGroups({ device, cullPipeline, phase2Pipeline, cullUniformGpu, clusterMetaGpu, instanceGpu, taskTilesGpu, visibleDrawsGpu, pagePool, hiZView, occludedCandGpu, indirectArgsBGpu, meshMetaGpu }));
  }
  function ensureTargets(rw, rh, ow = rw, oh = rh) {
    const { rtChanged, outChanged } = rtPool.ensureSize(rw, rh, ow, oh);
    if (outChanged) { tsrPass.ensureSize(rtPool.outWidth, rtPool.outHeight); frameGenPass.ensureSize(rtPool.outWidth, rtPool.outHeight); }
    if (rtChanged) {
      swRaster.ensureSize(rtPool.rtWidth, rtPool.rtHeight, rtPool.depthView);
      if (hiZ) { hiZ.ensureSize(rtPool.rtWidth, rtPool.rtHeight); const clrEnc = device.createCommandEncoder(); hiZ.clearToFar(clrEnc); device.queue.submit([clrEnc.finish()]); }
      rebuildHiZBindGroups(hiZ?.getTextureView() || dummyHiZView); hasPrevVp = false; tsrPass.resetHistory(); frameGenPass.reset();
    }
    hdrGammaBlit.ensureSize(rtPool.rtWidth, rtPool.rtHeight, rtPool.outWidth, rtPool.outHeight);
  }

  const cullUniformBuf = new ArrayBuffer(304), cullUniformCpu = new Float32Array(cullUniformBuf), cullUniformU32 = new Uint32Array(cullUniformBuf);
  const prevVpCpu = new Float32Array(16), prevHiZVpCpu = new Float32Array(16), jitterVpScratch = new Float32Array(16), invVpScratch = new Float32Array(16), invEffVpScratch = new Float32Array(16), currToPrevScratch = new Float32Array(16);
  const frustumScratch = new Float32Array(24), camFwdScratch = new Float32Array(3), camRightScratch = new Float32Array(3), prevCamPos = new Float32Array(3), prevCamFwd = new Float32Array(3);
  const camUniformABuf = new ArrayBuffer(80), camUniformAF32 = new Float32Array(camUniformABuf), camUniformAU32 = new Uint32Array(camUniformABuf);
  const camUniformBBuf = new ArrayBuffer(80), camUniformBF32 = new Float32Array(camUniformBBuf), camUniformBU32 = new Uint32Array(camUniformBBuf);
  camUniformAU32[16] = 0; camUniformAU32[17] = maxVisDraws; camUniformBU32[16] = maxVisDraws; camUniformBU32[17] = maxVisDraws;
  const resetIndirectCpu = new Uint32Array([MAX_VERTS_PER_INDIRECT_CLUSTER, 0, 0, 0]);
  const resetCullFbHeadCpu = new Uint32Array([MAX_VERTS_PER_INDIRECT_CLUSTER, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const resetDispCpu = new Uint32Array([0, 1, 1, 0]);
  const resolveBuf = new ArrayBuffer(1456), resolveF32 = new Float32Array(resolveBuf), resolveU32 = new Uint32Array(resolveBuf);
  const addDirLightsF32 = new Float32Array(24), addDirShadowColorsF32 = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  resolveF32.set(DEFAULT_DAYLIGHT_SH9, 84);
  const curEnvColors = { ...DEFAULT_VM_ENV_COLORS, ...(environmentColors || {}) };
  writeVmEnvColorsToUniform(resolveF32, curEnvColors, 120);
  const giAaBridge = createVmGiVolumeAndSpecAaBridge({ resolveF32, curEnvColors, defaultSh9: DEFAULT_DAYLIGHT_SH9, configRegistry });

  const baseSunInt0 = Number.isFinite(Number(sunIntensity)) ? Math.max(0, Number(sunIntensity)) : 3.1;
  const state = {
    autoDrsEnabled: Boolean(autoDrs), curErrorPx: Math.max(0.25, Number(errorThresholdPx) || 1.0),
    curViewMode: 0, hiZEnabled: Boolean(enableHiZ && hiZ), csmEnabled: Boolean(enableCsm), curShadowMode: initShadowMode,
    curShadowFilter: SHADOW_FILTER_MODE_IDS[shadowFilterMode] ?? 2, curTsrMode: FT_TSR_PRESETS[tsrMode] ? tsrMode : 'native',
    curFrameGen: Boolean(enableFrameGen), hasPendingInterp: false,
    curSunDir: [sunDirection[0], sunDirection[1], sunDirection[2]], curSunColor: [sunColor[0], sunColor[1], sunColor[2]],
    curSunShadowColor: normalizeShadowColor(sunShadowColor), baseSunInt: baseSunInt0, mainSunEnabled: baseSunInt0 > 1e-5,
    curSunInt: baseSunInt0 > 1e-5 ? baseSunInt0 : 0, addDirLightsSnap: [], curFog: Math.max(0, Number(fogDensity ?? 0.0022)),
    curPcfRad: Number(pcfRadiusTexels) || 1.15, curPcssSoftness: Math.max(0.1, Math.min(4.0, Number(pcssSoftness) || 1.0)),
    curPcssMaxPen: Math.max(1.5, Math.min(12, Number(pcssMaxRadiusTexels) || 6.0)),
    curImpDist: Math.max(200, Number(impostorDist) || 3000), curSwPx: Math.max(4, Number(swThresholdPx) || 18.0),
  };
  const budgetGovernor = createFrameBudgetGovernor({ triggerPressure: 0.78, relaxPressure: 0.54, rampUpFactor: 1.18, relaxDownFactor: 0.96, maxMultiplier: 6.0 });
  const rb = createVmReadbackCounters();
  let hasPrevVp = false, lastOrthoFlag = false, generatedGpuFrames = 0, lastFinalHdrView = null;
  let readbackInFlight = false, frameCounter = 0, disposed = false;
  const maxInFlight = Math.max(1, Math.min(4, Math.trunc(Number(maxFramesInFlight) || 2)));
  let inFlightFrames = 0, completedGpuFrames = 0, backpressureSkips = 0, lastGpuLatencyMs = 0;

  registerDefaultVirtualMeshPasses(renderGraph, {
    dynSlotCount, explicitInstCount, instanceGpu, visibleDrawsGpu, maxVisDraws, maxSwDraws,
    clusterBvh, chunkCull, cullPipeline, tileDispatchGpu, visPipeline, visBindGroupA, visBindGroupB,
    pagePool, offsets: VM_FB_OFFSET, swRaster, hiZ, phase2Pipeline, indirectArgsBGpu,
    csm, additionalShadowPass, vsmPass, shadowTransmittancePass, csmMinMipPass, ssShadowPass,
    tileLightCuller, gtaoPass, readbackGpu, tileResolve, hdrGammaBlit, impostorPass, waterPass, tsrPass, ctx,
  });

  function renderFrame({ vp16, camPos3, camForward3 = null, csmFocusPos3 = null, projScale, nearPlane = 0.5, isOrthographic = null, cullingMask = 0xffffffff, preserveHistory = true, forceSubmit = false, width = canvas.width, height = canvas.height, timeSec = null, presentToBackbuffer = true, hasDynamicMoving = false, transmittanceCasters = undefined, onTransmittanceRaster = null, onAdditionalShadowRaster = null, onDynamicShadowRaster = null, onHybridDepthPrepass = null, onHybridOpaqueShade = null, onTransparentOverlay = null, onGammaOverlay = null }) {
    if (disposed || deviceLost) return { submitted: false, reason: 'disposed', inFlightFrames };
    if (!forceSubmit && inFlightFrames >= maxInFlight) { backpressureSkips += 1; return { submitted: false, reason: 'gpu_backpressure', inFlightFrames }; }
    const orthoFlag = typeof isOrthographic === 'boolean' ? isOrthographic
      : (Math.abs(vp16[3]) < 1e-5 && Math.abs(vp16[7]) < 1e-5 && Math.abs(vp16[11]) < 1e-5 && Math.abs(vp16[15] - 1.0) < 1e-3);
    if (preserveHistory && orthoFlag !== lastOrthoFlag) { lastOrthoFlag = orthoFlag; hasPrevVp = false; tsrPass.resetHistory(); frameGenPass.reset(); }
    const safeNearPlane = Math.max(0.05, Number.isFinite(nearPlane) ? nearPlane : 0.5);
    const safeProjScale = Number.isFinite(projScale) && projScale > 0 ? projScale : (orthoFlag ? Math.max(1, height * 0.02) : Math.max(1, height * 0.9));
    dynamicPool.flushToGpu(device, instanceGpu);
    if (preserveHistory && state.autoDrsEnabled && (frameCounter % 15 === 0)) {
      const ts = tsProf.getStats();
      if (ts?.supported && ts.totalGpuMs > 0) budgetGovernor.onGpuFrameTimeMs(ts.totalGpuMs, targetGpuFrameMs);
    }
    const drsMul = state.autoDrsEnabled ? budgetGovernor.getDrsScale() : 1.0;
    const scale = (FT_TSR_PRESETS[state.curTsrMode] ?? 1.0) * drsMul, tsrOn = preserveHistory && scale < 0.99;
    const reqOw = Math.max(1, Math.trunc(width)), reqOh = Math.max(1, Math.trunc(height));
    ensureTargets(tsrOn ? Math.max(64, Math.round(reqOw * scale)) : reqOw, tsrOn ? Math.max(64, Math.round(reqOh * scale)) : reqOh, reqOw, reqOh);
    const rtW = rtPool.rtWidth, rtH = rtPool.rtHeight, outW = rtPool.outWidth, outH = rtPool.outHeight;
    const visView = rtPool.visView, depthView = rtPool.depthView, mergedDepthView = rtPool.mergedDepthView;
    if (preserveHistory) frameCounter += 1;
    const curTimeSec = Number.isFinite(timeSec) ? timeSec : ((typeof performance !== 'undefined' ? performance.now() : frameCounter * 16) * 0.001);
    const effProjScale = safeProjScale * (rtH / Math.max(1, outH)), jitterPx = tsrOn ? getHaltonJitterPx(frameCounter) : [0, 0];
    const effVp = tsrOn ? applyClipJitterToVp(vp16, (jitterPx[0] * 2) / rtW, (-jitterPx[1] * 2) / rtH, jitterVpScratch) : vp16;
    const invVp = invertMat4(vp16, invVpScratch), invEffVp = tsrOn ? invertMat4(effVp, invEffVpScratch) : (invEffVpScratch.set(invVp), invEffVpScratch);
    mulMat4(preserveHistory && hasPrevVp ? prevVpCpu : vp16, invVp, currToPrevScratch);
    const camMovedFast = computeVmCameraBasisAndFastMove({ vp16, camPos3, camForward3, camFwdScratch, camRightScratch, prevCamPos, prevCamFwd, preserveHistory, hasPrevVp });
    const hiZDims = hiZ?.getDims(), useHiZThisFrame = Boolean(preserveHistory && state.hiZEnabled && hiZ && hiZDims?.hasValidDepth && hasPrevVp);
    writeVmCullUniforms({
      cullUniformCpu, cullUniformU32, frustumScratch, effVp, prevHiZVp: preserveHistory && hasPrevVp ? prevHiZVpCpu : effVp,
      camPos3, effProjScale, effErrorPx: budgetGovernor.getEffectiveErrorPx(state.curErrorPx), safeNearPlane, explicitInstCount, maxVisDraws,
      useHiZThisFrame, hiZDims, maxTaskTiles, curImpDist: state.curImpDist, effSwPx: rtH >= 1800 ? Math.min(state.curSwPx, 12.0) : state.curSwPx, orthoFlag, cullingMask,
    });
    if (preserveHistory) { prevVpCpu.set(vp16, 0); prevHiZVpCpu.set(effVp, 0); hasPrevVp = true; }

    device.queue.writeBuffer(cullUniformGpu, 0, cullUniformBuf);
    camUniformAF32.set(effVp, 0); camUniformAF32[18] = curTimeSec; camUniformBF32.set(effVp, 0); camUniformBF32[18] = curTimeSec;
    device.queue.writeBuffer(camUniformAGpu, 0, camUniformABuf); device.queue.writeBuffer(camUniformBGpu, 0, camUniformBBuf);
    device.queue.writeBuffer(tileDispatchGpu, 0, resetDispCpu); device.queue.writeBuffer(pagePool.cullFeedbackGpu, 0, resetCullFbHeadCpu); device.queue.writeBuffer(indirectArgsBGpu, 0, resetIndirectCpu);

    const enc = device.createCommandEncoder(), tsFrame = preserveHistory ? tsProf.beginFrame(frameCounter) : null;
    const rbInterval = (rb.lastOverflowFlags !== 0 || budgetGovernor.getMultiplier() > 1.01) ? 6 : 20;
    const doReadback = preserveHistory && !readbackInFlight && (frameCounter % rbInterval === 2);
    const impostorPassActive = dynSlotCount > 0 || rb.lastImpostors > 0 || Math.hypot(camPos3[0] || 0, camPos3[1] || 0, camPos3[2] || 0) > state.curImpDist * 0.65;
    const csmBiases = computeAdaptiveCsmBiases(csm.lastHalfExtents, csm.shadowMapSize, csm.lastZSpans);
    const effCsmOn = Boolean(state.csmEnabled && state.mainSunEnabled && state.curSunInt > 1e-4);
    const effVsmOn = Boolean(effCsmOn && state.curShadowMode === VSM_SHADOW_MODES.VSM_VIRTUAL);
    const frameCtx = {
      rtW, rtH, visView, depthView, mergedDepthView, effVp, prevVp16: cullUniformCpu.subarray(16, 32), invEffVp, frustumPlanes24: frustumScratch, hiZDims, effProjScale, nearPlane: safeNearPlane, isOrthographic: orthoFlag, cullingMask: (cullingMask >>> 0), camPos3, csmFocusPos3: csmFocusPos3 || camPos3, camFwdScratch, curSunDir: state.curSunDir,
      sunColor3: state.curSunColor, curSunInt: state.curSunInt, curFog: state.curFog, curPcfRad: state.curPcfRad, curShadowFilter: state.curShadowFilter, curViewMode: state.curViewMode, timeSec: curTimeSec, impostorPassActive,
      camMovedFast, hiZEnabled: preserveHistory && state.hiZEnabled, useHiZThisFrame, csmEnabled: effCsmOn, vsmEnabled: effVsmOn, needPcssMinMip: (state.curShadowFilter === 5 || state.curShadowFilter === 6) && csmMinMipPass.isEnabled,
      penumbraScales3: computeCsmPenumbraScales(csm.lastHalfExtents, csm.shadowMapSize, state.curPcssSoftness, csm.lastZSpans), csmBiases, tsrOn, jitterPx, currToPrevScratch, tsFrame,
      frameCounter, doReadback, presentToBackbuffer, hasDynamicMoving, additionalDirLights: state.addDirLightsSnap,
      transmittanceCasters, onTransmittanceRaster, onAdditionalShadowRaster, onDynamicShadowRaster, onHybridDepthPrepass, onHybridOpaqueShade, onTransparentOverlay, onGammaOverlay,
      boundHiZView: boundHiZView || dummyHiZView, cullBindGroup, phase2BindGroup, csmMats: null, csmActiveMask: 7, csmHalfExtents: csm.lastHalfExtents, csmMinMipView: null, ssShadowView: null, shadowTransView: null, didFeedbackCopy: false, didVsmFeedbackCopy: false,
      uploadResolveUniforms: (csmMats) => writeVmResolveUniforms({
        device, resolveUniformGpu, resolveBuf, resolveF32, resolveU32, effVp, csmMats, csm, rtW, rtH, curViewMode: state.curViewMode, csmEnabled: effCsmOn, curShadowFilter: state.curShadowFilter,
        camPos3, curFog: state.curFog, curSunDir: state.curSunDir, curSunInt: state.curSunInt, sunColor: state.curSunColor, curPcfRad: state.curPcfRad, curTimeSec, ssShadowEnabled: ssShadowPass.isEnabled,
        curPcssSoftness: state.curPcssSoftness, curPcssMaxPen: state.curPcssMaxPen, camFwdScratch, orthoFlag, bentNormalStrength: gtaoPass.getEffectiveBentNormalStrength(),
        specularAaStrength: giAaBridge.state.specAaEnabled ? giAaBridge.state.specAaStr : 0.0, specularAaMaxVar: giAaBridge.state.specAaMaxVar,
        giVolumeSkyVis: giAaBridge.state.skyVis, giVolumeIblInt: giAaBridge.state.iblInt, giVolumeIblRoughBias: giAaBridge.state.iblRoughBias, giVolumeActive: giAaBridge.state.active,
        addShadowVPs: additionalShadowPass.vpFloat32, addShadowParams: additionalShadowPass.paramsFloat32, addDirLights: addDirLightsF32, addDirShadowTiles: additionalShadowPass.dirTileIndices,
        sunShadowColor: state.curSunShadowColor, shadowTransmittanceEnabled: shadowTransmittancePass.isTransmittanceEnabled(), addDirShadowColors: addDirShadowColorsF32,
        clusterZNear: tileLightCuller.zNear, clusterZFar: tileLightCuller.zFar, vsmEnabled: effVsmOn, vsmDebugOverlay: vsmPass.isDebugOverlayEnabled, vsmPoolPagesPerSide: vsmPass.allocator.pagesPerSide,
      }),
      impostorParams: { vp16: effVp, camPos3, camRight3: camRightScratch, sunDir3: state.curSunDir, sunColor3: state.curSunColor, sunIntensity: state.curSunInt, fogDensity: state.curFog, impostorDist: state.curImpDist, viewMode: state.curViewMode, swDepthBuf: swRaster.getSwDepthBuffer(), width: rtW },
      onFinalHdr: (finalHdrView, finalHdrTex, e2) => {
        if (!preserveHistory) return;
        lastFinalHdrView = finalHdrView;
        if (state.curFrameGen) {
          if (frameGenPass.hasPrevFrame) {
            const fgView = frameGenPass.encodeInterpolate(e2, { renderW: rtW, renderH: rtH, currHdrView: finalHdrView, hwDepthView: depthView, swDepthBuf: swRaster.getSwDepthBuffer(), currToPrevMat: currToPrevScratch, t: 0.5 });
            if (fgView) { generatedGpuFrames += 1; state.hasPendingInterp = true; }
          }
          frameGenPass.captureCurrentAsPrev(e2, finalHdrTex);
        }
      },
      gpuTimingsByPassId: (() => { const g = tsProf.getStats(); return g.supported ? { l3_chunk_bvh_dag_cull: g.cullMs, l4_hw_sw_hiz_raster: g.visPassMs, l5_tile_pbr_resolve: g.resolveMs, ...(g.byBucket || {}) } : null; })(),
      onInterruptedPresent: (e2, interruptedAtId) => {
        lastFinalHdrView = encodeVmInterruptedPresent({
          encoder: e2, interruptedAtId, curViewMode: state.curViewMode, setViewModeTemp: (m, fn) => { const prev = state.curViewMode; state.curViewMode = m; fn(); state.curViewMode = prev; },
          frameCtx, tileResolve, rtW, rtH, visView, swRaster, hdrGammaBlit, gtaoPass, tileLightCuller, csmMinMipPass, ssShadowPass, onGammaOverlay, presentToBackbuffer, ctx,
        });
      },
    };
    if (hasDynamicMoving) csm.markDynamicDirty();
    renderGraph.execute(enc, frameCtx);
    const didFeedbackCopy = frameCtx.didFeedbackCopy, didTsResolve = tsFrame ? tsFrame.resolve(enc) : false;
    device.queue.submit([enc.finish()]);
    tsFrame?.pollAfterSubmit(didTsResolve); inFlightFrames += 1;
    const submitTs = typeof performance !== 'undefined' ? performance.now() : 0;
    device.queue.onSubmittedWorkDone?.().then(() => { inFlightFrames = Math.max(0, inFlightFrames - 1); completedGpuFrames += 1; if (submitTs > 0) lastGpuLatencyMs = Math.max(0, performance.now() - submitTs); onGpuFrameDone?.(); }, () => { inFlightFrames = Math.max(0, inFlightFrames - 1); onGpuFrameDone?.(); });
    pagePool.pollFeedbackAfterSubmit(didFeedbackCopy); vsmPass.pollFeedbackAfterSubmit(frameCtx.didVsmFeedbackCopy);
    if (doReadback) {
      readbackInFlight = true;
      readbackGpu.mapAsync(GPUMapMode.READ).then(() => { if (!disposed) { applyVmReadbackBuffer(rb, new Uint32Array(readbackGpu.getMappedRange()), { maxSwDraws, maxImpostors, maxTaskTiles, maxVisDraws, budgetGovernor }); readbackGpu.unmap(); } readbackInFlight = false; }).catch(() => { readbackInFlight = false; });
    }
    return { submitted: true, inFlightFrames, completedGpuFrames };
  }

  function presentLastFrameToBackbuffer() {
    if (disposed || deviceLost || !hdrGammaBlit.getGammaView()) return false;
    const enc = device.createCommandEncoder();
    if (state.curFrameGen && state.hasPendingInterp && frameGenPass.getInterpView()) { state.hasPendingInterp = false; hdrGammaBlit.encodeHdrToGamma(enc, null, undefined, frameGenPass.getInterpView()); }
    else if (state.curFrameGen && lastFinalHdrView) hdrGammaBlit.encodeHdrToGamma(enc, null, undefined, lastFinalHdrView);
    hdrGammaBlit.encodeBlitToBackbuffer(enc, ctx.getCurrentTexture().createView());
    device.queue.submit([enc.finish()]); return true;
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed || deviceLost) return;
    const sx = Number(dx) || 0, sy = Number(dy) || 0, sz = Number(dz) || 0;
    for (let i = 0; i < staticExplicitCount; i += 1) { const o = i * VM_INSTANCE_STRIDE_F32; instF32[o] += sx; instF32[o + 1] += sy; instF32[o + 2] += sz; }
    device.queue.writeBuffer(instanceGpu, 0, new Uint8Array(instData, 0, staticExplicitCount * VM_INSTANCE_STRIDE_BYTES));
    dynamicPool.applyOriginShift(sx, sy, sz); dynamicPool.flushToGpu(device, instanceGpu); chunkCull.applyOriginShift(sx, sy, sz);
    csm.invalidateStaticShadows(); hasPrevVp = false; tsrPass.resetHistory(); frameGenPass.reset();
  }

  function updateExplicitAnimRows(rowOrFn) {
    if (disposed || deviceLost || explicitInstCount <= 0) return;
    const isFn = typeof rowOrFn === 'function';
    for (let i = 0; i < explicitInstCount; i += 1) {
      const o = i * VM_INSTANCE_STRIDE_F32;
      if (instF32[o + 3] <= 0.0001) continue;
      const r = isFn ? Number(rowOrFn(i, instU32[o + 12], instU32[o + 13])) : Number(rowOrFn);
      instF32[o + 11] = Number.isFinite(r) ? r : -1.0;
    }
    device.queue.writeBuffer(instanceGpu, 0, new Uint8Array(instData, 0, explicitInstCount * VM_INSTANCE_STRIDE_BYTES));
    csm.markDynamicDirty();
  }

  const markAllDynamicShadowsDirty = () => { csm.markDynamicDirty(); additionalShadowPass.markDynamicDirty(); vsmPass.markDynamicDirty(); };
  const invalidateStaticShadows = () => { csm.invalidateStaticShadows(); additionalShadowPass.invalidateStaticShadows(); vsmPass.invalidateStaticPages(); };
  const setShadowStaticDynamicSplit = (f) => { const on = Boolean(f); csm.setStaticDynamicSplit(on); additionalShadowPass.setStaticDynamicSplit(on); vsmPass.setStaticDynamicSplit(on); };
  const getInstanceTransform = (id) => dynamicPool.getAnyInstanceTransform(id, explicitInstCount);
  const updateInstanceTransform = (slot, patch) => { if (disposed || deviceLost) return false; const ok = dynamicPool.updateInstanceTransform(slot, patch); if (ok) { markAllDynamicShadowsDirty(); dynamicPool.flushToGpu(device, instanceGpu); } return ok; };
  const setInstanceStaticFlag = (id, isStatic) => { if (disposed || deviceLost) return false; const ok = dynamicPool.setInstanceStaticFlag(id, isStatic, device, instanceGpu, explicitInstCount); if (ok) invalidateStaticShadows(); return ok; };
  const updateAnyInstanceTransform = (id, patch) => {
    if (disposed || deviceLost) return false;
    const prev = dynamicPool.getAnyInstanceTransform(id, explicitInstCount);
    const ok = dynamicPool.updateAnyInstanceTransform(device, instanceGpu, id, patch, explicitInstCount);
    if (!ok) return false;
    if (prev?.isStatic || patch?.isStatic !== undefined || patch?.isDynamic !== undefined) invalidateStaticShadows(); else markAllDynamicShadowsDirty();
    return true;
  };

  const controls = createVmRendererControlSurface({
    state, device, isAlive: () => !disposed && !deviceLost,
    hiZ, csm, additionalShadowPass, vsmPass, csmMinMipPass, ssShadowPass, shadowTransmittancePass,
    gtaoPass, tileLightCuller, waterPass, picker, dynamicPool, materialRegistry, materialGpu,
    hdrGammaBlit, swRaster, tileResolve, tsrPass, frameGenPass, rtPool, budgetGovernor, giAaBridge,
    resolveF32, curEnvColors, addDirLightsF32, addDirShadowColorsF32, invEffVpScratch,
    markAllDynamicShadowsDirty, invalidateStaticShadows,
  });

  const getStats = () => buildVmRendererStats({
    ...rb, avgInstLod0Tris, pbrTexArrays, gtaoPass, specularAaEnabled: giAaBridge.state.specAaEnabled, useAlphaTestVis, skinning, tileLightCuller, waterPass,
    supportsSubgroups, autoDrsEnabled: state.autoDrsEnabled, budgetGovernor, dynamicPool, pagedMeta, chunkData, totalPairs, hiZEnabled: state.hiZEnabled, hiZ,
    csmEnabled: state.csmEnabled, csm, additionalShadowPass, shadowMode: state.curShadowMode, vsmPass, sunShadowColor: state.curSunShadowColor, shadowTransmittancePass,
    impostorPass, csmMinMipPass, ssShadowPass, curPcssSoftness: state.curPcssSoftness, curShadowFilter: state.curShadowFilter, sourceSceneLod0Tris,
    curErrorPx: state.curErrorPx, inFlightFrames, maxInFlight, completedGpuFrames, generatedGpuFrames, curTsrMode: state.curTsrMode, curFrameGen: state.curFrameGen,
    rtPool, lastGpuLatencyMs, backpressureSkips, tsProf, pagePool, deviceLost,
  });

  function dispose() {
    if (disposed) return; disposed = true; giAaBridge.dispose(); renderGraph.dispose();
    [hiZ, csm, additionalShadowPass, vsmPass, shadowTransmittancePass, csmMinMipPass, ssShadowPass, skinning, tileLightCuller, gtaoPass, waterPass, picker, pagePool, pbrTexArrays, tsProf, hdrGammaBlit, chunkCull, clusterBvh, swRaster, impostorPass, tileResolve, tsrPass, frameGenPass, rtPool].forEach((s) => s?.dispose());
    dummyHiZTex?.destroy();
    [meshMetaGpu, clusterMetaGpu, materialGpu, instanceGpu, taskTilesGpu, tileDispatchGpu, visibleDrawsGpu, occludedCandGpu, indirectArgsBGpu, readbackGpu, cullUniformGpu, camUniformAGpu, camUniformBGpu, resolveUniformGpu].forEach((b) => b?.destroy());
    device?.destroy?.();
  }

  return {
    supported: true, device, hdrFormat: hdrGammaBlit.hdrFormat, renderFrame, presentLastFrameToBackbuffer, applyOriginShift, updateExplicitAnimRows,
    ...controls, updateInstanceTransform, getInstanceTransform, updateAnyInstanceTransform, setInstanceStaticFlag,
    setShadowStaticDynamicSplit, invalidateStaticShadows, markCsmDynamicDirty: () => csm.markDynamicDirty(), getCsmStats: () => csm.getStats(),
    uploadBoneFrameMatrices: skinning.uploadBoneFrameMatrices, uploadFromAnimTextureClip: skinning.uploadFromAnimTextureClip,
    setPassEnabled: renderGraph.setPassEnabled, getPassSummary: renderGraph.getPassSummary, getSfcPipelineControl: renderGraph.getSfcPipelineControl,
    getMaterialRegistry: () => materialRegistry, getStreamingStats: () => pagePool.getStats(), getStats, dispose,
    get isDisposed() { return disposed; }, get isDeviceLost() { return deviceLost; },
  };
}
