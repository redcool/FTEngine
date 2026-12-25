// WebGpuVirtualMeshRenderer.js — 真原生 WebGPU 两级 GPU-Driven VirtualMesh 渲染管线（纯 4B/px r32uint VisBuffer + 解析 ddx/ddy + 3×Texture2DArray FT_PBR + Demand-Paged GPU 页池 + Power 3/5/9-Tap CSM + 整栋 Hi-Z，FTCommonTools v0.2.5.0 · <=440L）。
// 零 Three.js/DOM 静态依赖、零跨模块 import；同时兼容内存 .ftvm[] 与 HTTP/2 Range 206 流式资产清单！

import { extractFrustumPlanes6Into } from './VirtualMeshDagSelector.js';
import { DEFAULT_FT_PBR_MATERIALS, DEFAULT_DAYLIGHT_SH9, packMaterialsToFloat32, packFtvmAssetsToGpuMegabuffer } from './VirtualMeshMegabufferPacker.js';
import { WGSL_VIRTUAL_MESH_INSTANCE_CULL_COMPUTE, WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE, WGSL_VIRTUAL_MESH_HIZ_PHASE2_COMPUTE, WGSL_VIRTUAL_MESH_VISBUFFER_VERT, WGSL_VIRTUAL_MESH_VISBUFFER_FRAG, WGSL_VIRTUAL_MESH_ALPHATEST_VIS } from './VirtualMeshWgslShaders.js';
import { buildPagedAssetMetadata, createWebGpuVirtualMeshPagePool } from './WebGpuVirtualMeshPagePool.js';
import { createWebGpuVirtualMeshCsm } from './WebGpuVirtualMeshCsm.js';
import { computeCsmPenumbraScales, computeAdaptiveCsmBiases, createWebGpuCsmMinMipPass } from './WebGpuCsmMinMipPass.js';
import { SHADOW_FILTER_MODE_IDS, createWebGpuScreenSpaceShadowPass } from './WebGpuScreenSpaceShadowPass.js';
import { createWebGpuVirtualMeshPbrTextureArrays } from './VirtualMeshPbrTextureArrayBuilder.js';
import { createWebGpuTimestampProfiler } from './WebGpuTimestampProfiler.js';
import { createWebGpuHdrGammaBlitPass } from './WebGpuHdrGammaBlitPass.js';
import { buildSpatialChunksFromInstances, buildHybridMegaContinentChunks, createWebGpuChunkCullSubsystem } from './WebGpuVirtualMeshChunkCull.js';
import { createWebGpuVirtualMeshSwRaster } from './WebGpuVirtualMeshSwRaster.js';
import { createWebGpuVirtualMeshImpostorPass } from './WebGpuVirtualMeshImpostorPass.js';
import { createWebGpuTileMaterialResolve } from './WebGpuTileMaterialResolve.js';
import { DEFAULT_VM_ENV_COLORS, writeVmEnvColorsToUniform } from './VirtualMeshTileResolveHelpersWgsl.js';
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
import { VM_GRAPH_STAGES, createVirtualMeshRenderGraph, registerDefaultVirtualMeshPasses } from './VirtualMeshRenderGraph.js';

export { DEFAULT_FT_PBR_MATERIALS, packFtvmAssetsToGpuMegabuffer };

const MAX_VERTS_PER_INDIRECT_CLUSTER = 128 * 3;
const SHADOW_FILTER_MAP = SHADOW_FILTER_MODE_IDS;

/** 创建真原生 WebGPU 三级 GPU-Driven VirtualMesh 渲染器（含 4K 瘦身 Hi-Z + FT-TSR 时域超分 + FT-FrameGen ×2 帧生成）。 */
export async function createWebGpuVirtualMeshRenderer({
  canvas, ftvmBuffers, instances = [], materials = null, errorThresholdPx = 0.75, maxVisibleClusters = 1024 * 1024,
  vramPagePoolBytes = 64 * 1024 * 1024, streamingMode = 'auto', createHiZPyramid = null, enableHiZ = true,
  enableCsm = true, csmTimeSlicing = true, shadowFilterMode = 'power3', csmShadowMapSize = 1024, csmSplits = [52, 165, 440],
  enableScreenSpaceShadow = true, ssShadowHalfRes = false, ssShadowBilateral = true, pcssSoftness = 1.0, pcssMaxRadiusTexels = 6.0,
  sunDirection = [0.58, 0.72, 0.38], sunIntensity = 3.1, sunColor = [1.0, 0.93, 0.80], fogDensity = 0.0022, environmentColors = null,
  impostorDist = 3000, swThresholdPx = 18.0, pcfRadiusTexels = 1.15, pbrTextureSize = 256, customPbrTextures = null,
  maxFramesInFlight = 3, onGpuFrameDone = null, targetSourceTris = 0, chunkSize = 128,
  enableGtao = true, maxSkinBones = 128, maxSkinFrames = 128, dynamicLights = null, waterConfig = null,
  dynamicPoolSlots = 512, enablePageCache = false, autoDrs = false, targetGpuFrameMs = 14.0,
  tsrMode = 'native', blitAaMode = 'half_pixel', enableFrameGen = false, fetchImpl = null, onDeviceLost = null, navigatorObj = globalThis.navigator,
} = {}) {
  if (!navigatorObj?.gpu || !canvas) return { supported: false, reason: 'webgpu_unavailable' };
  if (!Array.isArray(ftvmBuffers) || ftvmBuffers.length === 0) return { supported: false, reason: 'empty_ftvm_assets' };
  const adapter = await navigatorObj.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return { supported: false, reason: 'no_webgpu_adapter' };
  const reqLimits = {};
  if (adapter.limits?.maxStorageBufferBindingSize) reqLimits.maxStorageBufferBindingSize = Math.min(adapter.limits.maxStorageBufferBindingSize, 512 * 1024 * 1024);
  if (adapter.limits?.maxBufferSize) reqLimits.maxBufferSize = Math.min(adapter.limits.maxBufferSize, 512 * 1024 * 1024);
  const reqFeatures = [];
  for (const feat of ['timestamp-query', 'texture-compression-bc', 'texture-compression-astc', 'subgroups']) {
    if (adapter.features?.has?.(feat)) reqFeatures.push(feat);
  }
  const supportsSubgroups = reqFeatures.includes('subgroups');
  const devDesc = {};
  if (Object.keys(reqLimits).length) devDesc.requiredLimits = reqLimits;
  if (reqFeatures.length) devDesc.requiredFeatures = reqFeatures;
  const device = await adapter.requestDevice(Object.keys(devDesc).length ? devDesc : undefined);
  const tsProf = createWebGpuTimestampProfiler(device);
  let deviceLost = false;
  device.lost?.then?.((info) => { deviceLost = true; onDeviceLost?.(info); });
  device.addEventListener?.('uncapturederror', (ev) => { console.error('[WebGpuVirtualMesh]', ev?.error?.message || ev); });
  const ctx = canvas.getContext('webgpu');
  if (!ctx) return { supported: false, reason: 'no_webgpu_canvas_context' };

  const format = navigatorObj.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });

  // 1. 解析多资产元数据并建立固定显存 Demand-Paged GPU Page Pool（根页永驻 0 破洞）
  const pagedMeta = buildPagedAssetMetadata(ftvmBuffers);
  const pageCache = enablePageCache ? createVirtualMeshPageCache() : null;
  const pagePool = createWebGpuVirtualMeshPagePool({
    device, meta: pagedMeta, vramBudgetBytes: vramPagePoolBytes, streamingMode, fetchImpl, pageCache,
  });

  const makeBuf = (typedOrBytes, usage) => {
    const raw = typedOrBytes instanceof Uint8Array ? typedOrBytes : new Uint8Array(typedOrBytes.buffer, typedOrBytes.byteOffset, typedOrBytes.byteLength);
    const buf = device.createBuffer({ size: Math.max(16, (raw.byteLength + 3) & ~3), usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, raw);
    return buf;
  };

  const meshMetaGpu = makeBuf(pagedMeta.meshMetaBytes, GPUBufferUsage.STORAGE);
  const clusterMetaGpu = makeBuf(pagedMeta.clusterMetaBytes, GPUBufferUsage.STORAGE);
  const materialRegistry = createMaterialArrayRegistry({ materials });
  const materialGpu = makeBuf(materialRegistry.packFloat32(), GPUBufferUsage.STORAGE);

  // 2. 三级 GPU 空间格子分桶（Pass -1 Chunk → Pass 0 仅展开可见 Chunk 实例 → Pass 1 Cluster DAG）
  const safeDynPool = Math.max(0, Math.trunc(Number(dynamicPoolSlots) || 0));
  const chunkData = Number(targetSourceTris) > 0
    ? buildHybridMegaContinentChunks({ explicitInstances: instances, meshRanges: pagedMeta.meshRanges, targetSourceTris: Number(targetSourceTris), chunkSize: Math.max(128, chunkSize), defaultMaterialCount: DEFAULT_FT_PBR_MATERIALS.length, dynamicPoolSlots: safeDynPool })
    : buildSpatialChunksFromInstances(instances, pagedMeta.meshRanges, { chunkSize, defaultMaterialCount: DEFAULT_FT_PBR_MATERIALS.length, dynamicPoolSlots: safeDynPool });
  const explicitInstCount = chunkData.explicitInstanceCount ?? chunkData.instanceCount;
  const staticExplicitCount = chunkData.staticExplicitCount ?? explicitInstCount;
  const dynSlotCount = chunkData.mode === 'hybrid_continent' ? 1048576 : 0; // 65k近CSM + 393k中3D(3km实模) + 589k远牌
  const totalInstSlots = Math.max(1, explicitInstCount + dynSlotCount);
  const instData = new ArrayBuffer(totalInstSlots * VM_INSTANCE_STRIDE_BYTES);
  new Uint8Array(instData).set(chunkData.instanceBytes, 0);
  const instF32 = new Float32Array(instData);
  const instU32 = new Uint32Array(instData);
  const dynamicPool = createVirtualMeshDynamicInstancePool({
    instData, baseSlot: chunkData.dynamicPoolBaseSlot ?? staticExplicitCount,
    capacity: chunkData.dynamicPoolSlots ?? 0, meshCount: pagedMeta.meshRanges.length,
    defaultMaterialCount: DEFAULT_FT_PBR_MATERIALS.length,
  });
  const totalPairs = chunkData.totalPairs, sourceSceneLod0Tris = chunkData.sourceSceneLod0Tris;
  const avgInstLod0Tris = chunkData.avgLod0Tris || (sourceSceneLod0Tris / Math.max(1, chunkData.instanceCount));

  const maxTaskTiles = 1048576;
  const maxVisDraws = Math.min(Math.max(256, totalPairs), Math.max(1024, Math.trunc(maxVisibleClusters)));
  const maxSwDraws = 1048560, maxImpostors = 589824;
  const instanceGpu = makeBuf(new Uint8Array(instData), GPUBufferUsage.STORAGE);
  const taskTilesGpu = device.createBuffer({ size: maxTaskTiles * 16, usage: GPUBufferUsage.STORAGE });
  const tileDispatchGpu = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  const visibleDrawsGpu = device.createBuffer({ size: (maxVisDraws * 2 + maxSwDraws) * 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const occludedCandGpu = device.createBuffer({ size: (maxVisDraws + maxImpostors) * 8, usage: GPUBufferUsage.STORAGE });
  const indirectArgsBGpu = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  const readbackGpu = device.createBuffer({ size: 160, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const cullUniformGpu = device.createBuffer({ size: 288, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const camUniformAGpu = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const camUniformBGpu = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const resolveUniformGpu = device.createBuffer({ size: 608, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const pbrTexArrays = createWebGpuVirtualMeshPbrTextureArrays(device, { size: pbrTextureSize, layerCount: materialRegistry.layerCount, customTextures: customPbrTextures });
  materialRegistry.validateTextureArrays(pbrTexArrays);
  const hdrGammaBlit = createWebGpuHdrGammaBlitPass(device, format, { aaMode: blitAaMode });
  const clusterBvh = createWebGpuClusterBvhSubsystem({ device, bvhNodeBytes: pagedMeta.bvhNodeBytes, cullUniformGpu, instanceGpu, pageTableGpu: pagePool.pageTableGpu, leafTaskTilesGpu: taskTilesGpu, leafDispatchGpu: tileDispatchGpu, cullFeedbackGpu: pagePool.cullFeedbackGpu, maxQueueItems: maxTaskTiles, maxLeafTiles: maxTaskTiles, maxPasses: Math.max(5, Math.min(8, pagedMeta.bvhMaxDepth || 5)) });
  const chunkCull = createWebGpuChunkCullSubsystem({ device, chunkData, cullUniformGpu, meshMetaGpu, instanceGpu, taskTilesGpu: clusterBvh.rootQueueGpu, tileDispatchGpu: clusterBvh.rootDispatchGpu, occludedCandGpu, cullFeedbackGpu: pagePool.cullFeedbackGpu });

  const skinning = createWebGpuVirtualMeshSkinning({ device, maxBones: maxSkinBones, maxFrames: maxSkinFrames });
  const gtaoPass = createWebGpuScreenSpaceGtaoPass({ device });
  gtaoPass.setEnabled(enableGtao);
  const tileLightCuller = createWebGpuTileLightCuller({ device });
  if (Array.isArray(dynamicLights) && dynamicLights.length) tileLightCuller.setLights(dynamicLights);
  const waterPass = createWebGpuVirtualMeshWaterPass({ device, ...(waterConfig || {}) });
  const picker = createWebGpuVirtualMeshPicker({ device, visibleDrawsGpu, instanceGpu });
  let autoDrsEnabled = Boolean(autoDrs);
  const useAlphaTestVis = Array.isArray(materials) && materials.some((m) => Number(m?.alphaCutoff) > 0.001);

  const instanceCullPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_VIRTUAL_MESH_INSTANCE_CULL_COMPUTE }), entryPoint: 'main' } });
  const cullPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE }), entryPoint: 'main' } });
  const phase2Pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_VIRTUAL_MESH_HIZ_PHASE2_COMPUTE }), entryPoint: 'main' } });
  const alphaVisMod = useAlphaTestVis ? device.createShaderModule({ code: WGSL_VIRTUAL_MESH_ALPHATEST_VIS }) : null;
  const visPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: useAlphaTestVis
      ? { module: alphaVisMod, entryPoint: 'vsMain' }
      : { module: device.createShaderModule({ code: WGSL_VIRTUAL_MESH_VISBUFFER_VERT }), entryPoint: 'main' },
    fragment: useAlphaTestVis
      ? { module: alphaVisMod, entryPoint: 'fsMain', targets: [{ format: 'r32uint' }] }
      : { module: device.createShaderModule({ code: WGSL_VIRTUAL_MESH_VISBUFFER_FRAG }), entryPoint: 'main', targets: [{ format: 'r32uint' }] },
    primitive: { topology: 'triangle-list', cullMode: useAlphaTestVis ? 'none' : 'back' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
  });

  const hiZ = typeof createHiZPyramid === 'function' ? createHiZPyramid({ device, reverseZ: true, maxBaseWidth: 1024, maxBaseHeight: 512 }) : null;
  const dummyHiZTex = device.createTexture({ size: [1, 1, 1], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: dummyHiZTex }, new Float32Array([0.0]), { bytesPerRow: 4 }, [1, 1, 1]);
  const dummyHiZView = dummyHiZTex.createView();

  const csm = createWebGpuVirtualMeshCsm({ device, instanceCullPipeline, meshesGpu: meshMetaGpu, instancesGpu: instanceGpu, clustersGpu: clusterMetaGpu, verticesGpu: pagePool.vertexPoolGpu, indicesGpu: pagePool.indexPoolGpu, pageTableGpu: pagePool.pageTableGpu, boneTexView: skinning.boneTexView, dummyHiZView, maxTaskTiles, maxShadowDraws: Math.min(maxVisDraws, 1048576), shadowMapSize: csmShadowMapSize, splits: csmSplits, enableTimeSlicing: csmTimeSlicing });
  const csmMinMipPass = createWebGpuCsmMinMipPass({ device, csmArrayView: csm.csmArrayView, shadowMapSize: csm.shadowMapSize, enabled: true });
  const ssShadowPass = createWebGpuScreenSpaceShadowPass({ device, csmArrayView: csm.csmArrayView, shadowCmpSampler: csm.shadowCmpSampler, enabled: enableScreenSpaceShadow, halfRes: ssShadowHalfRes, bilateralBlur: ssShadowBilateral, maxPenumbraTexels: pcssMaxRadiusTexels });
  const swRaster = createWebGpuVirtualMeshSwRaster({ device, clusterMetaGpu, instanceGpu, visibleDrawsGpu, cullFeedbackGpu: pagePool.cullFeedbackGpu, boneTexView: skinning.boneTexView, swDrawOffset: maxVisDraws * 2, vertexPoolGpu: pagePool.vertexPoolGpu, indexPoolGpu: pagePool.indexPoolGpu, pageTableGpu: pagePool.pageTableGpu, maxSwDraws });
  const impostorPass = createWebGpuVirtualMeshImpostorPass({ device, hdrFormat: hdrGammaBlit.hdrFormat, meshMetaGpu, instanceGpu, occludedCandGpu, materialGpu, impPairOffset: maxVisDraws, archetypeCount: pagedMeta.meshRanges.length, materials: materials || DEFAULT_FT_PBR_MATERIALS, maxImpostors });
  const tileResolve = createWebGpuTileMaterialResolve({ device, resolveUniformGpu, clusterMetaGpu, instanceGpu, visibleDrawsGpu, vertexPoolGpu: pagePool.vertexPoolGpu, indexPoolGpu: pagePool.indexPoolGpu, pageTableGpu: pagePool.pageTableGpu, materialGpu, csmArrayView: csm.csmArrayView, shadowCmpSampler: csm.shadowCmpSampler, pbrTexArrays, boneTexView: skinning.boneTexView });

  const tsrPass = createWebGpuFtTsrPass({ device });
  const frameGenPass = createWebGpuFtFrameGenPass({ device });
  const renderGraph = createVirtualMeshRenderGraph();
  const makeVisBg = (camBuf) => device.createBindGroup({
    layout: visPipeline.getBindGroupLayout(0),
    entries: useAlphaTestVis
      ? [
        { binding: 0, resource: { buffer: camBuf } }, { binding: 1, resource: { buffer: clusterMetaGpu } },
        { binding: 2, resource: { buffer: instanceGpu } }, { binding: 3, resource: { buffer: visibleDrawsGpu } },
        { binding: 4, resource: { buffer: pagePool.vertexPoolGpu } }, { binding: 5, resource: { buffer: pagePool.indexPoolGpu } },
        { binding: 6, resource: { buffer: pagePool.pageTableGpu } }, { binding: 7, resource: { buffer: materialGpu } },
        { binding: 8, resource: skinning.boneTexView }, { binding: 9, resource: pbrTexArrays.albedoArrayView },
        { binding: 10, resource: pbrTexArrays.pbrSampler },
      ]
      : [
        { binding: 0, resource: { buffer: camBuf } }, { binding: 1, resource: { buffer: clusterMetaGpu } },
        { binding: 2, resource: { buffer: instanceGpu } }, { binding: 3, resource: { buffer: visibleDrawsGpu } },
        { binding: 4, resource: { buffer: pagePool.vertexPoolGpu } }, { binding: 5, resource: { buffer: pagePool.indexPoolGpu } },
        { binding: 6, resource: { buffer: pagePool.pageTableGpu } }, { binding: 7, resource: skinning.boneTexView },
      ],
  });
  const visBindGroupA = makeVisBg(camUniformAGpu);
  const visBindGroupB = makeVisBg(camUniformBGpu);

  const rtPool = createRenderTargetGenerationPool({ device });
  let cullBindGroup = null, phase2BindGroup = null, boundHiZView = null;

  function rebuildHiZBindGroups(hiZView) {
    if (boundHiZView === hiZView && cullBindGroup) return;
    boundHiZView = hiZView;
    cullBindGroup = device.createBindGroup({
      layout: cullPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: cullUniformGpu } }, { binding: 1, resource: { buffer: clusterMetaGpu } },
        { binding: 2, resource: { buffer: instanceGpu } }, { binding: 3, resource: { buffer: taskTilesGpu } },
        { binding: 4, resource: { buffer: visibleDrawsGpu } }, { binding: 5, resource: { buffer: pagePool.cullFeedbackGpu } },
        { binding: 6, resource: hiZView }, { binding: 7, resource: { buffer: occludedCandGpu } },
        { binding: 8, resource: { buffer: pagePool.pageTableGpu } },
      ],
    });
    phase2BindGroup = device.createBindGroup({
      layout: phase2Pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: cullUniformGpu } }, { binding: 1, resource: { buffer: clusterMetaGpu } },
        { binding: 2, resource: { buffer: instanceGpu } }, { binding: 3, resource: { buffer: occludedCandGpu } },
        { binding: 4, resource: { buffer: pagePool.cullFeedbackGpu } }, { binding: 5, resource: hiZView },
        { binding: 6, resource: { buffer: visibleDrawsGpu } }, { binding: 7, resource: { buffer: indirectArgsBGpu } },
        { binding: 8, resource: { buffer: meshMetaGpu } }, { binding: 9, resource: { buffer: pagePool.pageTableGpu } },
      ],
    });
  }

  function ensureTargets(rw, rh, ow = rw, oh = rh) {
    const { rtChanged, outChanged } = rtPool.ensureSize(rw, rh, ow, oh);
    if (outChanged) { tsrPass.ensureSize(rtPool.outWidth, rtPool.outHeight); frameGenPass.ensureSize(rtPool.outWidth, rtPool.outHeight); }
    if (rtChanged) {
      swRaster.ensureSize(rtPool.rtWidth, rtPool.rtHeight, rtPool.depthView);
      if (hiZ) { hiZ.ensureSize(rtPool.rtWidth, rtPool.rtHeight); const clrEnc = device.createCommandEncoder(); hiZ.clearToFar(clrEnc); device.queue.submit([clrEnc.finish()]); }
      rebuildHiZBindGroups(hiZ?.getTextureView() || dummyHiZView);
      hasPrevVp = false; tsrPass.resetHistory(); frameGenPass.reset();
    }
    hdrGammaBlit.ensureSize(rtPool.rtWidth, rtPool.rtHeight, rtPool.outWidth, rtPool.outHeight);
  }

  const cullUniformCpu = new Float32Array(72), prevVpCpu = new Float32Array(16), prevHiZVpCpu = new Float32Array(16), jitterVpScratch = new Float32Array(16), invVpScratch = new Float32Array(16), invEffVpScratch = new Float32Array(16), currToPrevScratch = new Float32Array(16);
  const frustumScratch = new Float32Array(24), camFwdScratch = new Float32Array(3), camRightScratch = new Float32Array(3), prevCamPos = new Float32Array(3), prevCamFwd = new Float32Array(3);
  let hasPrevVp = false, curTsrMode = FT_TSR_PRESETS[tsrMode] ? tsrMode : 'native', curFrameGen = Boolean(enableFrameGen);
  let generatedGpuFrames = 0, hasPendingInterp = false, lastFinalHdrView = null;
  const camUniformABuf = new ArrayBuffer(80), camUniformAF32 = new Float32Array(camUniformABuf), camUniformAU32 = new Uint32Array(camUniformABuf);
  const camUniformBBuf = new ArrayBuffer(80), camUniformBF32 = new Float32Array(camUniformBBuf), camUniformBU32 = new Uint32Array(camUniformBBuf);
  camUniformAU32[16] = 0; camUniformAU32[17] = maxVisDraws; camUniformBU32[16] = maxVisDraws; camUniformBU32[17] = maxVisDraws;
  const resetIndirectCpu = new Uint32Array([MAX_VERTS_PER_INDIRECT_CLUSTER, 0, 0, 0]);
  const resetCullFbHeadCpu = new Uint32Array([MAX_VERTS_PER_INDIRECT_CLUSTER, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const resetDispCpu = new Uint32Array([0, 1, 1, 0]);
  const resolveBuf = new ArrayBuffer(608);
  const resolveF32 = new Float32Array(resolveBuf), resolveU32 = new Uint32Array(resolveBuf);
  resolveF32.set(DEFAULT_DAYLIGHT_SH9, 84);
  const curEnvColors = { ...DEFAULT_VM_ENV_COLORS, ...(environmentColors || {}) };
  writeVmEnvColorsToUniform(resolveF32, curEnvColors, 120);

  let curErrorPx = Math.max(0.25, Number(errorThresholdPx) || 1.0);
  const budgetGovernor = createFrameBudgetGovernor();
  let readbackSeq = 0;
  let curViewMode = 0, hiZEnabled = Boolean(enableHiZ && hiZ), csmEnabled = Boolean(enableCsm);
  let curShadowFilter = SHADOW_FILTER_MAP[shadowFilterMode] ?? 2; // 默认 Power 3-Tap
  let curSunDir = [sunDirection[0], sunDirection[1], sunDirection[2]];
  let curSunInt = Number(sunIntensity) || 3.1, curFog = Math.max(0, Number(fogDensity ?? 0.0022)), curPcfRad = Number(pcfRadiusTexels) || 1.15;
  let curPcssSoftness = Math.max(0.1, Math.min(4.0, Number(pcssSoftness) || 1.0)), curPcssMaxPen = Math.max(1.5, Math.min(12, Number(pcssMaxRadiusTexels) || 6.0));
  let curImpDist = Math.max(200, Number(impostorDist) || 3000), curSwPx = Math.max(4, Number(swThresholdPx) || 18.0);
  let lastPhase1Visible = 0, lastPhase1Occluded = 0, lastPhase2Recovered = 0, lastTaskTiles = 0, lastSwClusters = 0, lastImpostors = 0;
  let lastInFrustumInsts = 0, lastRenderedHwTris = 0, lastRenderedSwTris = 0, lastVisibleChunks = 0, lastChunkHiZCulled = 0;
  let lastInstSurviving = 0, lastInstHiZCulled = 0, lastDagTestedClusters = 0, lastNearDynInsts = 0, lastOverflowFlags = 0;
  let readbackInFlight = false, frameCounter = 0, disposed = false;
  const maxInFlight = Math.max(1, Math.min(4, Math.trunc(Number(maxFramesInFlight) || 2)));
  let inFlightFrames = 0, completedGpuFrames = 0, backpressureSkips = 0, lastGpuLatencyMs = 0;

  registerDefaultVirtualMeshPasses(renderGraph, {
    dynSlotCount, explicitInstCount, instanceGpu, visibleDrawsGpu, maxVisDraws, maxSwDraws,
    clusterBvh, chunkCull, cullPipeline, tileDispatchGpu, visPipeline, visBindGroupA, visBindGroupB,
    pagePool, offsets: VM_FB_OFFSET, swRaster, hiZ, phase2Pipeline, indirectArgsBGpu, csm, csmMinMipPass, ssShadowPass, tileLightCuller, gtaoPass,
    readbackGpu, tileResolve, hdrGammaBlit, impostorPass, waterPass, tsrPass, ctx,
  });

  function renderFrame({ vp16, camPos3, camForward3 = null, projScale, nearPlane = 0.5, width = canvas.width, height = canvas.height, timeSec = null, presentToBackbuffer = true, onHybridDepthPrepass = null, onHybridOpaqueShade = null, onTransparentOverlay = null, onGammaOverlay = null }) {
    if (disposed || deviceLost) return { submitted: false, reason: 'disposed', inFlightFrames };
    if (inFlightFrames >= maxInFlight) { backpressureSkips += 1; return { submitted: false, reason: 'gpu_backpressure', inFlightFrames }; }
    dynamicPool.flushToGpu(device, instanceGpu);
    if (autoDrsEnabled && (frameCounter % 15 === 0)) {
      const ts = tsProf.getStats();
      if (ts?.supported && ts.totalGpuMs > 0) budgetGovernor.onGpuFrameTimeMs(ts.totalGpuMs, targetGpuFrameMs);
    }
    const drsMul = autoDrsEnabled ? budgetGovernor.getDrsScale() : 1.0;
    const scale = (FT_TSR_PRESETS[curTsrMode] ?? 1.0) * drsMul, tsrOn = scale < 0.99;
    const reqOw = Math.max(1, Math.trunc(width)), reqOh = Math.max(1, Math.trunc(height));
    const reqRw = tsrOn ? Math.max(64, Math.round(reqOw * scale)) : reqOw;
    const reqRh = tsrOn ? Math.max(64, Math.round(reqOh * scale)) : reqOh;
    ensureTargets(reqRw, reqRh, reqOw, reqOh);
    const rtW = rtPool.rtWidth, rtH = rtPool.rtHeight, outW = rtPool.outWidth, outH = rtPool.outHeight;
    const visView = rtPool.visView, depthView = rtPool.depthView, mergedDepthView = rtPool.mergedDepthView;
    frameCounter += 1;
    const curTimeSec = Number.isFinite(timeSec) ? timeSec : ((typeof performance !== 'undefined' ? performance.now() : frameCounter * 16) * 0.001);
    const effProjScale = projScale * (rtH / Math.max(1, outH));
    const jitterPx = tsrOn ? getHaltonJitterPx(frameCounter) : [0, 0];
    const effVp = tsrOn ? applyClipJitterToVp(vp16, (jitterPx[0] * 2) / rtW, (-jitterPx[1] * 2) / rtH, jitterVpScratch) : vp16;
    const invVp = invertMat4(vp16, invVpScratch);
    const invEffVp = tsrOn ? invertMat4(effVp, invEffVpScratch) : (invEffVpScratch.set(invVp), invEffVpScratch);
    mulMat4(hasPrevVp ? prevVpCpu : vp16, invVp, currToPrevScratch);

    if (camForward3) { camFwdScratch[0] = camForward3[0]; camFwdScratch[1] = camForward3[1]; camFwdScratch[2] = camForward3[2]; }
    else { const fl = Math.hypot(vp16[3], vp16[7], vp16[11]) || 1; camFwdScratch[0] = vp16[3] / fl; camFwdScratch[1] = vp16[7] / fl; camFwdScratch[2] = vp16[11] / fl; }
    const rx = -camFwdScratch[2], rz = camFwdScratch[0], rl = Math.hypot(rx, rz);
    if (rl > 1e-4) { camRightScratch[0] = rx / rl; camRightScratch[1] = 0; camRightScratch[2] = rz / rl; }
    else { const vx = vp16[0], vy = vp16[4], vz = vp16[8], vl = Math.hypot(vx, vy, vz); if (vl > 1e-4) { camRightScratch[0] = vx / vl; camRightScratch[1] = vy / vl; camRightScratch[2] = vz / vl; } else { camRightScratch[0] = 1; camRightScratch[1] = 0; camRightScratch[2] = 0; } }
    const camMovedFast = !hasPrevVp || Math.hypot(camPos3[0] - prevCamPos[0], camPos3[1] - prevCamPos[1], camPos3[2] - prevCamPos[2]) > 1.2 || (camFwdScratch[0] * prevCamFwd[0] + camFwdScratch[1] * prevCamFwd[1] + camFwdScratch[2] * prevCamFwd[2]) < 0.996;
    prevCamPos[0] = camPos3[0]; prevCamPos[1] = camPos3[1]; prevCamPos[2] = camPos3[2];
    prevCamFwd[0] = camFwdScratch[0]; prevCamFwd[1] = camFwdScratch[1]; prevCamFwd[2] = camFwdScratch[2];

    const hiZDims = hiZ?.getDims();
    const useHiZThisFrame = Boolean(hiZEnabled && hiZ && hiZDims?.hasValidDepth && hasPrevVp);
    const effErrorPx = budgetGovernor.getEffectiveErrorPx(curErrorPx);
    const effSwPx = rtH >= 1800 ? Math.min(curSwPx, 12.0) : curSwPx;
    cullUniformCpu.set(effVp, 0);
    cullUniformCpu.set(hasPrevVp ? prevHiZVpCpu : effVp, 16);
    cullUniformCpu[32] = camPos3[0]; cullUniformCpu[33] = camPos3[1]; cullUniformCpu[34] = camPos3[2]; cullUniformCpu[35] = effProjScale;
    cullUniformCpu[36] = effErrorPx; cullUniformCpu[37] = nearPlane; cullUniformCpu[38] = explicitInstCount; cullUniformCpu[39] = maxVisDraws;
    extractFrustumPlanes6Into(effVp, frustumScratch);
    cullUniformCpu.set(frustumScratch, 40);
    cullUniformCpu[64] = useHiZThisFrame ? hiZDims.width : 0; cullUniformCpu[65] = useHiZThisFrame ? hiZDims.height : 0;
    cullUniformCpu[66] = useHiZThisFrame ? Math.max(0, hiZDims.mipCount - 1) : 0; cullUniformCpu[67] = maxTaskTiles;
    cullUniformCpu[68] = curImpDist; cullUniformCpu[69] = effSwPx; cullUniformCpu[70] = 0; cullUniformCpu[71] = 0;
    prevVpCpu.set(vp16, 0); prevHiZVpCpu.set(effVp, 0); hasPrevVp = true;

    device.queue.writeBuffer(cullUniformGpu, 0, cullUniformCpu);
    camUniformAF32.set(effVp, 0); camUniformAF32[18] = curTimeSec;
    camUniformBF32.set(effVp, 0); camUniformBF32[18] = curTimeSec;
    device.queue.writeBuffer(camUniformAGpu, 0, camUniformABuf);
    device.queue.writeBuffer(camUniformBGpu, 0, camUniformBBuf);
    device.queue.writeBuffer(tileDispatchGpu, 0, resetDispCpu);
    device.queue.writeBuffer(pagePool.cullFeedbackGpu, 0, resetCullFbHeadCpu);
    device.queue.writeBuffer(indirectArgsBGpu, 0, resetIndirectCpu);

    const enc = device.createCommandEncoder();
    const tsFrame = tsProf.beginFrame(frameCounter);
    const doReadback = !readbackInFlight && (frameCounter % 20 === 2);
    const csmBiases = computeAdaptiveCsmBiases(csm.lastHalfExtents, csm.shadowMapSize, csm.lastZSpans);
    const frameCtx = {
      rtW, rtH, visView, depthView, mergedDepthView, effVp, prevVp16: cullUniformCpu.subarray(16, 32), invEffVp, frustumPlanes24: frustumScratch, hiZDims, effProjScale, nearPlane, camPos3, camFwdScratch, curSunDir,
      sunColor3: sunColor, curSunInt, curFog, curPcfRad, curShadowFilter, curViewMode, timeSec: curTimeSec,
      camMovedFast, hiZEnabled, useHiZThisFrame, csmEnabled, needPcssMinMip: (curShadowFilter === 5 || curShadowFilter === 6) && csmMinMipPass.isEnabled,
      penumbraScales3: computeCsmPenumbraScales(csm.lastHalfExtents, csm.shadowMapSize, curPcssSoftness, csm.lastZSpans),
      csmBiases,
      tsrOn, jitterPx, currToPrevScratch, tsFrame,
      frameCounter, doReadback, presentToBackbuffer, onHybridDepthPrepass, onHybridOpaqueShade, onTransparentOverlay, onGammaOverlay,
      boundHiZView: boundHiZView || dummyHiZView, cullBindGroup, phase2BindGroup,
      csmMats: null, csmActiveMask: 7, csmHalfExtents: csm.lastHalfExtents, csmMinMipView: null, ssShadowView: null, didFeedbackCopy: false,
      uploadResolveUniforms: (csmMats) => {
        const penScales = computeCsmPenumbraScales(csm.lastHalfExtents, csm.shadowMapSize, curPcssSoftness, csm.lastZSpans);
        const biases = computeAdaptiveCsmBiases(csm.lastHalfExtents, csm.shadowMapSize, csm.lastZSpans);
        resolveF32.set(effVp, 0);
        if (csmMats) { resolveF32.set(csmMats[0], 16); resolveF32.set(csmMats[1], 32); resolveF32.set(csmMats[2], 48); }
        resolveU32[64] = rtW; resolveU32[65] = rtH; resolveU32[66] = curViewMode; resolveU32[67] = csmEnabled ? curShadowFilter : 0;
        resolveF32[68] = camPos3[0]; resolveF32[69] = camPos3[1]; resolveF32[70] = camPos3[2]; resolveF32[71] = curFog;
        resolveF32[72] = curSunDir[0]; resolveF32[73] = curSunDir[1]; resolveF32[74] = curSunDir[2]; resolveF32[75] = curSunInt;
        resolveF32[76] = sunColor[0]; resolveF32[77] = sunColor[1]; resolveF32[78] = sunColor[2]; resolveF32[79] = curPcfRad;
        resolveF32[80] = csm.splits[0]; resolveF32[81] = csm.splits[1]; resolveF32[82] = csm.splits[2]; resolveF32[83] = csm.shadowMapSize;
        resolveF32[87] = curTimeSec; // shCoeffs[0].w = 全局时间
        resolveF32[91] = ssShadowPass.isEnabled ? 1.0 : 0.0; // shCoeffs[1].w = 屏幕阴影图快捷开关
        resolveF32[95] = penScales[0]; resolveF32[99] = penScales[1]; resolveF32[103] = penScales[2]; // shCoeffs[2..4].w = PCSS 级联半影系数
        resolveF32[107] = curPcssMaxPen; // shCoeffs[5].w = PCSS 最大半影纹素
        resolveF32[111] = biases.normalBias[0]; resolveF32[115] = biases.zBias[0]; // shCoeffs[6..7].w = 近景级联自适应阴影偏移
        device.queue.writeBuffer(resolveUniformGpu, 0, resolveBuf);
      },
      impostorParams: { vp16: effVp, camPos3, camRight3: camRightScratch, sunDir3: curSunDir, sunColor3: sunColor, sunIntensity: curSunInt, fogDensity: curFog, impostorDist: curImpDist, viewMode: curViewMode, swVisBuf: swRaster.getSwVisBuffer(), width: rtW },
      onFinalHdr: (finalHdrView, finalHdrTex, e2) => {
        lastFinalHdrView = finalHdrView;
        if (curFrameGen) {
          if (frameGenPass.hasPrevFrame) {
            const fgView = frameGenPass.encodeInterpolate(e2, { renderW: rtW, renderH: rtH, currHdrView: finalHdrView, hwDepthView: depthView, swDepthBuf: swRaster.getSwDepthBuffer(), currToPrevMat: currToPrevScratch, t: 0.5 });
            if (fgView) { generatedGpuFrames += 1; hasPendingInterp = true; }
          }
          frameGenPass.captureCurrentAsPrev(e2, finalHdrTex);
        }
      },
    };
    renderGraph.execute(enc, frameCtx);
    const didFeedbackCopy = frameCtx.didFeedbackCopy;
    const didTsResolve = tsFrame ? tsFrame.resolve(enc) : false;
    device.queue.submit([enc.finish()]);
    tsFrame?.pollAfterSubmit(didTsResolve);
    inFlightFrames += 1;
    const submitTs = typeof performance !== 'undefined' ? performance.now() : 0;
    device.queue.onSubmittedWorkDone?.().then(() => {
      inFlightFrames = Math.max(0, inFlightFrames - 1); completedGpuFrames += 1;
      if (submitTs > 0) lastGpuLatencyMs = Math.max(0, performance.now() - submitTs);
      onGpuFrameDone?.();
    }, () => { inFlightFrames = Math.max(0, inFlightFrames - 1); onGpuFrameDone?.(); });
    pagePool.pollFeedbackAfterSubmit(didFeedbackCopy);
    if (doReadback) {
      readbackInFlight = true;
      readbackGpu.mapAsync(GPUMapMode.READ).then(() => {
        if (!disposed) {
          const u = new Uint32Array(readbackGpu.getMappedRange());
          lastPhase1Visible = u[1]; lastPhase1Occluded = u[7]; lastSwClusters = Math.min(u[11], maxSwDraws); lastImpostors = Math.min(u[13], maxImpostors);
          lastInFrustumInsts = u[16]; lastRenderedHwTris = u[17]; lastRenderedSwTris = u[18];
          lastVisibleChunks = u[19] & 0xffff; lastChunkHiZCulled = u[19] >>> 16;
          lastNearDynInsts = Math.min(65536, u[20]); lastInstSurviving = u[22]; lastInstHiZCulled = u[23];
          lastDagTestedClusters = u[24]; lastOverflowFlags = u[25]; lastPhase2Recovered = u[33]; lastTaskTiles = u[39];
          readbackSeq += 1;
          budgetGovernor.onReadback({
            overflowFlags: lastOverflowFlags,
            taskTiles: lastTaskTiles, maxTaskTiles,
            swClusters: lastSwClusters, maxSwDraws,
            hwClusters: lastPhase1Visible + lastPhase2Recovered, maxVisDraws,
          }, readbackSeq);
          readbackGpu.unmap();
        }
        readbackInFlight = false;
      }).catch(() => { readbackInFlight = false; });
    }
    return { submitted: true, inFlightFrames, completedGpuFrames };
  }

  function presentLastFrameToBackbuffer() {
    if (disposed || deviceLost || !hdrGammaBlit.getGammaView()) return false;
    const enc = device.createCommandEncoder();
    if (curFrameGen && hasPendingInterp && frameGenPass.getInterpView()) {
      hasPendingInterp = false;
      hdrGammaBlit.encodeHdrToGamma(enc, null, undefined, frameGenPass.getInterpView());
    } else if (curFrameGen && lastFinalHdrView) {
      hdrGammaBlit.encodeHdrToGamma(enc, null, undefined, lastFinalHdrView);
    }
    hdrGammaBlit.encodeBlitToBackbuffer(enc, ctx.getCurrentTexture().createView());
    device.queue.submit([enc.finish()]);
    return true;
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed || deviceLost) return;
    const sx = Number(dx) || 0, sy = Number(dy) || 0, sz = Number(dz) || 0;
    for (let i = 0; i < staticExplicitCount; i += 1) { const o = i * VM_INSTANCE_STRIDE_F32; instF32[o] += sx; instF32[o + 1] += sy; instF32[o + 2] += sz; }
    device.queue.writeBuffer(instanceGpu, 0, new Uint8Array(instData, 0, staticExplicitCount * VM_INSTANCE_STRIDE_BYTES));
    dynamicPool.applyOriginShift(sx, sy, sz);
    dynamicPool.flushToGpu(device, instanceGpu);
    chunkCull.applyOriginShift(sx, sy, sz);
    hasPrevVp = false; tsrPass.resetHistory(); frameGenPass.reset();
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
  }

  const getInstanceTransform = (id) => dynamicPool.getAnyInstanceTransform(id, explicitInstCount);
  const updateAnyInstanceTransform = (id, patch) => (!disposed && !deviceLost ? dynamicPool.updateAnyInstanceTransform(device, instanceGpu, id, patch, explicitInstCount) : false);

  function pickAtPixel(px, py) {
    return picker.pickAtPixel({
      px, py, width: rtPool.rtWidth, height: rtPool.rtHeight,
      invVp16: invEffVpScratch, hwVisView: rtPool.visView,
      swVisBuf: swRaster.getSwVisBuffer(), mergedDepthView: rtPool.mergedDepthView,
    });
  }
  function pickAtNormalizedUv(u, v) {
    return pickAtPixel(Math.max(0, Math.min(1, Number(u) || 0)) * rtPool.rtWidth, Math.max(0, Math.min(1, Number(v) || 0)) * rtPool.rtHeight);
  }
  function setAutoDrsEnabled(flag) { autoDrsEnabled = Boolean(flag); if (!autoDrsEnabled) budgetGovernor.reset(); }

  function setGtaoEnabled(flag) { gtaoPass.setEnabled(Boolean(flag)); }
  function setScreenSpaceShadowEnabled(flag) { ssShadowPass.setEnabled(Boolean(flag)); }
  function setScreenSpaceShadowHalfRes(flag) { ssShadowPass.setHalfRes(Boolean(flag)); }
  function setScreenSpaceShadowBilateral(flag) { ssShadowPass.setBilateralBlur(Boolean(flag)); }
  function setPcssMinMipEnabled(flag) { csmMinMipPass.setEnabled(Boolean(flag)); }
  function setPcssSoftness(v) { curPcssSoftness = Math.max(0.1, Math.min(4.0, Number(v) || 1.0)); }
  function setPcssMaxPenumbraTexels(v) { curPcssMaxPen = Math.max(1.5, Math.min(12, Number(v) || 6.0)); ssShadowPass.setMaxPenumbraTexels(curPcssMaxPen); }
  function setCsmSplits(s3) { csm.setSplits(s3); }
  function setDynamicLights(lights) { return tileLightCuller.setLights(lights); }
  function setWaterConfig(patch) { waterPass.setConfig(patch); }
  function setWaterEnabled(flag) { waterPass.setEnabled(Boolean(flag)); }
  function setTsrMode(mode) { const m = FT_TSR_PRESETS[mode] ? mode : 'native'; if (m !== curTsrMode) { curTsrMode = m; tsrPass.resetHistory(); frameGenPass.reset(); } }
  function setBlitAaMode(mode, strength) { hdrGammaBlit.setAaMode(mode, strength); }
  function setFrameGenEnabled(flag) { curFrameGen = Boolean(flag); hasPendingInterp = false; frameGenPass.reset(); }

  function setErrorThresholdPx(px) { curErrorPx = Math.max(0.25, Math.min(16, Number(px) || 1.0)); budgetGovernor.reset(); }
  function setHiZEnabled(flag) { hiZEnabled = Boolean(flag && hiZ); }
  function setCsmEnabled(flag) { csmEnabled = Boolean(flag); }
  function setCsmTimeSlicing(flag) { csm.setTimeSlicingEnabled(Boolean(flag)); }
  function setCsmStaticCache(flag) { csm.setStaticCacheEnabled(Boolean(flag)); }
  function setShadowFilterMode(name) { curShadowFilter = typeof name === 'number' ? name : (SHADOW_FILTER_MAP[name] ?? 2); }
  function setSunDirection(x, y, z) { const l = Math.hypot(x, y, z) || 1; curSunDir = [x / l, y / l, z / l]; }
  function setEnvironmentColors(patch = {}) {
    if (!patch || typeof patch !== 'object') return;
    Object.assign(curEnvColors, patch);
    writeVmEnvColorsToUniform(resolveF32, curEnvColors, 120);
  }
  function setFogDensity(d) { curFog = Math.max(0, Math.min(0.05, Number(d) || 0)); }
  function setImpostorDistance(m) { curImpDist = Math.max(200, Math.min(10000, Number(m) || 3000)); }
  function setSwThresholdPx(px) { curSwPx = Math.max(4, Math.min(40, Number(px) || 18)); }
  function setPcfRadius(px) { curPcfRad = Math.max(0.5, Math.min(6, Number(px) || 1.15)); }
  function setShCoeffs9(f32) { if (f32 && f32.length >= 36) resolveF32.set(f32.subarray(0, 36), 84); }
  function resetHiZ() { if (!hiZ || disposed || deviceLost) return; const enc = device.createCommandEncoder(); hiZ.clearToFar(enc); device.queue.submit([enc.finish()]); }
  function setViewMode(modeName) { const map = { lit: 0, meshlet: 1, lod: 2, normals: 3, csm: 4, uv: 5, hybrid: 6, material: 7, albedo: 8, normal_map: 9, metallic: 10, roughness: 11, occlusion: 12, vertex_color: 13, ss_shadow: 14, contact_shadow: 15 }; curViewMode = typeof modeName === 'number' ? modeName : (map[modeName] ?? 0); }

  function getStats() {
    const totalRendered = lastPhase1Visible + lastPhase2Recovered + lastSwClusters;
    const shadowDc = csmEnabled ? csm.lastRenderedCascades : 0;
    const mainDc = (hiZEnabled && hiZ) ? 3 : 2;
    return {
      backend: 'webgpu_3level_chunk_hw_sw_tile_impostor_hdr_gamma', visBufferBytesPerPixel: 4,
      pbrTextureArray: { size: pbrTexArrays.size, layers: pbrTexArrays.layerCount, mipLevels: pbrTexArrays.mipLevels, compressedFormat: pbrTexArrays.compressed ? pbrTexArrays.format : null },
      gtaoEnabled: gtaoPass.isEnabled, alphaTestEnabled: useAlphaTestVis, skinClipFrames: skinning.clipFrameCount,
      dynamicLightCount: tileLightCuller.activeLightCount, waterEnabled: waterPass.isEnabled,
      supportsSubgroups, autoDrsEnabled, drsScale: budgetGovernor.getDrsScale(), dynamicPool: dynamicPool.getStats(),
      uniqueAssetCount: pagedMeta.meshRanges.length, chunkCount: chunkData.chunkCount, chunkMode: chunkData.mode,
      instanceCount: chunkData.instanceCount, totalWorkPairs: totalPairs, emittedTaskTiles: lastTaskTiles,
      gpuVisibleClusters: totalRendered, hwVisibleClusters: lastPhase1Visible + lastPhase2Recovered,
      swRasterClusters: lastSwClusters, impostorCount: lastImpostors,
      phase1VisibleClusters: lastPhase1Visible, phase1OccludedClusters: lastPhase1Occluded, phase2RecoveredClusters: lastPhase2Recovered,
      visibleChunks: lastVisibleChunks, chunkHiZCulled: lastChunkHiZCulled,
      frustumInstances: lastInFrustumInsts, instSurviving: lastInstSurviving, instHiZCulled: lastInstHiZCulled,
      dagTestedClusters: lastDagTestedClusters, overflowFlags: lastOverflowFlags, frustumSourceTris: Math.round(lastInFrustumInsts * avgInstLod0Tris),
      renderedHwTris: lastRenderedHwTris, renderedSwTris: lastRenderedSwTris,
      renderedImpostorTris: lastImpostors * 2, renderedTotalTris: lastRenderedHwTris + lastRenderedSwTris + lastImpostors * 2,
      hiZEnabled, hiZSupported: Boolean(hiZ), csmEnabled, csmTimeSlicing: csm.isTimeSlicingEnabled, csmStaticCache: csm.isStaticCacheEnabled, csmStaticCacheHitRate: csm.staticCacheHitRate,
      impostorOctGrid: impostorPass.octGrid,
      csmMinMipEnabled: csmMinMipPass.isEnabled, screenSpaceShadowEnabled: ssShadowPass.isEnabled,
      ssShadowHalfRes: ssShadowPass.isHalfRes, ssShadowBilateral: ssShadowPass.isBilateralBlur, pcssSoftness: curPcssSoftness,
      shadowFilterMode: curShadowFilter, shadowDrawCalls: shadowDc, drawCalls: mainDc + shadowDc,
      sourceSceneLod0Tris, errorThresholdPx: curErrorPx, autoTauMul: Number(budgetGovernor.getMultiplier().toFixed(3)), inFlightFrames, maxFramesInFlight: maxInFlight,
      completedGpuFrames, generatedGpuFrames, tsrMode: curTsrMode, renderScale: FT_TSR_PRESETS[curTsrMode] ?? 1.0,
      frameGenEnabled: curFrameGen, renderWidth: rtPool.rtWidth, renderHeight: rtPool.rtHeight, outputWidth: rtPool.outWidth, outputHeight: rtPool.outHeight, rtGeneration: rtPool.rtGeneration,
      gpuLatencyMs: Number(lastGpuLatencyMs.toFixed(2)), backpressureSkips,
      gpuTiming: tsProf.getStats(), streaming: pagePool.getStats(), deviceLost,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    renderGraph.dispose();
    hiZ?.dispose(); csm?.dispose(); csmMinMipPass?.dispose(); ssShadowPass?.dispose(); skinning?.dispose(); tileLightCuller?.dispose(); gtaoPass?.dispose(); waterPass?.dispose(); picker?.dispose(); pagePool?.dispose(); pbrTexArrays?.dispose(); tsProf?.dispose(); hdrGammaBlit?.dispose(); chunkCull?.dispose(); clusterBvh?.dispose(); swRaster?.dispose(); impostorPass?.dispose(); tileResolve?.dispose(); tsrPass?.dispose(); frameGenPass?.dispose(); rtPool?.dispose();
    dummyHiZTex?.destroy();
    [meshMetaGpu, clusterMetaGpu, materialGpu, instanceGpu, taskTilesGpu, tileDispatchGpu, visibleDrawsGpu, occludedCandGpu, indirectArgsBGpu, readbackGpu, cullUniformGpu, camUniformAGpu, camUniformBGpu, resolveUniformGpu].forEach((b) => b?.destroy());
    device?.destroy?.();
  }
  return {
    supported: true, device, hdrFormat: hdrGammaBlit.hdrFormat, renderFrame, presentLastFrameToBackbuffer, applyOriginShift, updateExplicitAnimRows, setErrorThresholdPx, setHiZEnabled, setCsmEnabled, setCsmTimeSlicing, setCsmStaticCache, setCsmSplits, setGtaoEnabled,
    setScreenSpaceShadowEnabled, setScreenSpaceShadowHalfRes, setScreenSpaceShadowBilateral, setPcssMinMipEnabled, setPcssSoftness, setPcssMaxPenumbraTexels,
    setDynamicLights, setWaterConfig, setWaterEnabled, setAutoDrsEnabled, pickAtPixel, pickAtNormalizedUv,
    spawnInstance: dynamicPool.spawnInstance, despawnInstance: dynamicPool.despawnInstance, updateInstanceTransform: dynamicPool.updateInstanceTransform, updateInstanceAnimRow: dynamicPool.updateInstanceAnimRow, clearDynamicInstances: dynamicPool.clearAll, getDynamicPoolStats: dynamicPool.getStats,
    getInstanceTransform, updateAnyInstanceTransform,
    setShadowFilterMode, setSunDirection, setEnvironmentColors, setFogDensity, setImpostorDistance, setSwThresholdPx, setPcfRadius, setShCoeffs9, resetHiZ, setViewMode,
    setTsrMode, setBlitAaMode, setFrameGenEnabled, uploadBoneFrameMatrices: skinning.uploadBoneFrameMatrices, uploadFromAnimTextureClip: skinning.uploadFromAnimTextureClip,
    getSceneBuffers: () => ({ hdrView: hdrGammaBlit.getHdrView(), scratchHdrView: hdrGammaBlit.getScratchHdrView(), mergedDepthView: rtPool.mergedDepthView, depthView: rtPool.depthView, ssShadowView: ssShadowPass.getOutputView(), ssShadowEnabled: ssShadowPass.isEnabled, csmMinMipView: csmMinMipPass.getOutputView() }),
    setPassEnabled: renderGraph.setPassEnabled, getPassSummary: renderGraph.getPassSummary, getMaterialRegistry: () => materialRegistry, getStreamingStats: () => pagePool.getStats(), getStats, dispose,
    get isDisposed() { return disposed; }, get isDeviceLost() { return deviceLost; },
  };
}
