// WebGpuVirtualMeshRendererHelpers.js — WebGpuVirtualMeshRenderer 的设备/缓冲/管线初始化、Uniform 打包、回读计数解析与统计快照纯辅助子模块（<=420L）。
// 独立于管线生命周期，便于单测与保持主渲染器文件严格 <=450L。

import { extractFrustumPlanes6Into } from './VirtualMeshDagSelector.js';
import { WGSL_VIRTUAL_MESH_INSTANCE_CULL_COMPUTE, WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE, WGSL_VIRTUAL_MESH_HIZ_PHASE2_COMPUTE, WGSL_VIRTUAL_MESH_VISBUFFER_VERT, WGSL_VIRTUAL_MESH_VISBUFFER_FRAG, WGSL_VIRTUAL_MESH_ALPHATEST_VIS } from './VirtualMeshWgslShaders.js';
import { computeCsmPenumbraScales, computeAdaptiveCsmBiases } from './WebGpuCsmMinMipPass.js';
import { FT_TSR_PRESETS } from './WebGpuFtTsrPass.js';
import { resolveInterruptedPassViewMode } from './VirtualMeshRenderGraph.js';
import { normalizeShadowColor } from '../shadows/FtShadowColorMath.js';

/** 分配 VirtualMesh 渲染管线所需的全部静态/动态 GPU Storage、Indirect 与 Uniform 缓冲。 */
export function createVmGpuBuffers({
  device, pagedMeta, materialRegistry, instData, maxTaskTiles, maxVisDraws, maxSwDraws, maxImpostors,
}) {
  const makeBuf = (typedOrBytes, usage) => {
    const raw = typedOrBytes instanceof Uint8Array ? typedOrBytes : new Uint8Array(typedOrBytes.buffer, typedOrBytes.byteOffset, typedOrBytes.byteLength);
    const buf = device.createBuffer({ size: Math.max(16, (raw.byteLength + 3) & ~3), usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, raw);
    return buf;
  };
  return {
    meshMetaGpu: makeBuf(pagedMeta.meshMetaBytes, GPUBufferUsage.STORAGE),
    clusterMetaGpu: makeBuf(pagedMeta.clusterMetaBytes, GPUBufferUsage.STORAGE),
    materialGpu: makeBuf(materialRegistry.packFloat32(), GPUBufferUsage.STORAGE),
    instanceGpu: makeBuf(new Uint8Array(instData), GPUBufferUsage.STORAGE),
    taskTilesGpu: device.createBuffer({ size: maxTaskTiles * 16, usage: GPUBufferUsage.STORAGE }),
    tileDispatchGpu: device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }),
    visibleDrawsGpu: device.createBuffer({ size: (maxVisDraws * 2 + maxSwDraws) * 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }),
    occludedCandGpu: device.createBuffer({ size: (maxVisDraws + maxImpostors) * 8, usage: GPUBufferUsage.STORAGE }),
    indirectArgsBGpu: device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }),
    readbackGpu: device.createBuffer({ size: 160, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
    cullUniformGpu: device.createBuffer({ size: 304, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    camUniformAGpu: device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    camUniformBGpu: device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    resolveUniformGpu: device.createBuffer({ size: 1456, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
  };
}

/** 根据 VP 矩阵与相机朝向计算正交右向量并判断是否存在快速位移/旋转。 */
export function computeVmCameraBasisAndFastMove({
  vp16, camPos3, camForward3, camFwdScratch, camRightScratch, prevCamPos, prevCamFwd, preserveHistory, hasPrevVp,
}) {
  if (camForward3) { camFwdScratch[0] = camForward3[0]; camFwdScratch[1] = camForward3[1]; camFwdScratch[2] = camForward3[2]; }
  else { const fl = Math.hypot(vp16[3], vp16[7], vp16[11]) || 1; camFwdScratch[0] = vp16[3] / fl; camFwdScratch[1] = vp16[7] / fl; camFwdScratch[2] = vp16[11] / fl; }
  const rx = -camFwdScratch[2], rz = camFwdScratch[0], rl = Math.hypot(rx, rz);
  if (rl > 1e-4) { camRightScratch[0] = rx / rl; camRightScratch[1] = 0; camRightScratch[2] = rz / rl; }
  else {
    const vx = vp16[0], vy = vp16[4], vz = vp16[8], vl = Math.hypot(vx, vy, vz);
    if (vl > 1e-4) { camRightScratch[0] = vx / vl; camRightScratch[1] = vy / vl; camRightScratch[2] = vz / vl; }
    else { camRightScratch[0] = 1; camRightScratch[1] = 0; camRightScratch[2] = 0; }
  }
  const camMovedFast = !preserveHistory || !hasPrevVp
    || Math.hypot(camPos3[0] - prevCamPos[0], camPos3[1] - prevCamPos[1], camPos3[2] - prevCamPos[2]) > 1.2
    || (camFwdScratch[0] * prevCamFwd[0] + camFwdScratch[1] * prevCamFwd[1] + camFwdScratch[2] * prevCamFwd[2]) < 0.996;
  if (preserveHistory) {
    prevCamPos[0] = camPos3[0]; prevCamPos[1] = camPos3[1]; prevCamPos[2] = camPos3[2];
    prevCamFwd[0] = camFwdScratch[0]; prevCamFwd[1] = camFwdScratch[1]; prevCamFwd[2] = camFwdScratch[2];
  }
  return camMovedFast;
}

/** 请求高性能 WebGPU Adapter/Device 并配置画布交换链上下文。 */
export async function initVmWebGpuDeviceAndContext({ canvas, navigatorObj, onDeviceLost }) {
  if (!navigatorObj?.gpu || !canvas) return { ok: false, reason: 'webgpu_unavailable' };
  const adapter = await navigatorObj.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return { ok: false, reason: 'no_webgpu_adapter' };
  const reqLimits = {};
  if (adapter.limits?.maxStorageBufferBindingSize) reqLimits.maxStorageBufferBindingSize = Math.min(adapter.limits.maxStorageBufferBindingSize, 512 * 1024 * 1024);
  if (adapter.limits?.maxBufferSize) reqLimits.maxBufferSize = Math.min(adapter.limits.maxBufferSize, 512 * 1024 * 1024);
  const reqFeatures = [];
  for (const feat of ['timestamp-query', 'texture-compression-bc', 'texture-compression-astc', 'subgroups']) {
    if (adapter.features?.has?.(feat)) reqFeatures.push(feat);
  }
  const devDesc = {};
  if (Object.keys(reqLimits).length) devDesc.requiredLimits = reqLimits;
  if (reqFeatures.length) devDesc.requiredFeatures = reqFeatures;
  const device = await adapter.requestDevice(Object.keys(devDesc).length ? devDesc : undefined);
  device.addEventListener?.('uncapturederror', (ev) => { console.error('[WebGpuVirtualMesh]', ev?.error?.message || ev); });
  const ctx = canvas.getContext('webgpu');
  if (!ctx) return { ok: false, reason: 'no_webgpu_canvas_context' };
  const format = navigatorObj.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });
  if (typeof onDeviceLost === 'function') device.lost?.then?.((info) => onDeviceLost(info));
  return { ok: true, device, ctx, format, supportsSubgroups: reqFeatures.includes('subgroups') };
}

/** 创建核心 Compute/VisBuffer 管线、哑元 Hi-Z 纹理及 VisBuffer 绑定组。 */
export function createVmCorePipelines({
  device, useAlphaTestVis, camUniformAGpu, camUniformBGpu, clusterMetaGpu, instanceGpu,
  visibleDrawsGpu, pagePool, materialGpu, skinning, pbrTexArrays,
}) {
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
  const dummyHiZTex = device.createTexture({ size: [1, 1, 1], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: dummyHiZTex }, new Float32Array([0.0]), { bytesPerRow: 4 }, [1, 1, 1]);
  const dummyHiZView = dummyHiZTex.createView();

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
  return {
    instanceCullPipeline, cullPipeline, phase2Pipeline, visPipeline,
    dummyHiZTex, dummyHiZView,
    visBindGroupA: makeVisBg(camUniformAGpu),
    visBindGroupB: makeVisBg(camUniformBGpu),
  };
}

/** 创建 Phase 1 / Phase 2 Hi-Z 剔除 BindGroup 对。 */
export function createVmHiZCullBindGroups({
  device, cullPipeline, phase2Pipeline, cullUniformGpu, clusterMetaGpu, instanceGpu,
  taskTilesGpu, visibleDrawsGpu, pagePool, hiZView, occludedCandGpu, indirectArgsBGpu, meshMetaGpu,
}) {
  return {
    cullBindGroup: device.createBindGroup({
      layout: cullPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: cullUniformGpu } }, { binding: 1, resource: { buffer: clusterMetaGpu } },
        { binding: 2, resource: { buffer: instanceGpu } }, { binding: 3, resource: { buffer: taskTilesGpu } },
        { binding: 4, resource: { buffer: visibleDrawsGpu } }, { binding: 5, resource: { buffer: pagePool.cullFeedbackGpu } },
        { binding: 6, resource: hiZView }, { binding: 7, resource: { buffer: occludedCandGpu } },
        { binding: 8, resource: { buffer: pagePool.pageTableGpu } },
      ],
    }),
    phase2BindGroup: device.createBindGroup({
      layout: phase2Pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: cullUniformGpu } }, { binding: 1, resource: { buffer: clusterMetaGpu } },
        { binding: 2, resource: { buffer: instanceGpu } }, { binding: 3, resource: { buffer: occludedCandGpu } },
        { binding: 4, resource: { buffer: pagePool.cullFeedbackGpu } }, { binding: 5, resource: hiZView },
        { binding: 6, resource: { buffer: visibleDrawsGpu } }, { binding: 7, resource: { buffer: indirectArgsBGpu } },
        { binding: 8, resource: { buffer: meshMetaGpu } }, { binding: 9, resource: { buffer: pagePool.pageTableGpu } },
      ],
    }),
  };
}

/** 将本帧剔除参数（视锥 6 平面、上帧 Hi-Z 矩阵、正交标志、Layer 掩码）打包写入 cullUniform 视图。 */
export function writeVmCullUniforms({
  cullUniformCpu, cullUniformU32, frustumScratch,
  effVp, prevHiZVp, camPos3, effProjScale, effErrorPx, safeNearPlane,
  explicitInstCount, maxVisDraws, useHiZThisFrame, hiZDims,
  maxTaskTiles, curImpDist, effSwPx, orthoFlag, cullingMask,
}) {
  cullUniformCpu.set(effVp, 0); cullUniformCpu.set(prevHiZVp, 16);
  cullUniformCpu[32] = camPos3[0]; cullUniformCpu[33] = camPos3[1]; cullUniformCpu[34] = camPos3[2]; cullUniformCpu[35] = effProjScale;
  cullUniformCpu[36] = effErrorPx; cullUniformCpu[37] = safeNearPlane; cullUniformCpu[38] = explicitInstCount; cullUniformCpu[39] = maxVisDraws;
  extractFrustumPlanes6Into(effVp, frustumScratch); cullUniformCpu.set(frustumScratch, 40);
  cullUniformCpu[64] = useHiZThisFrame ? hiZDims.width : 0; cullUniformCpu[65] = useHiZThisFrame ? hiZDims.height : 0;
  cullUniformCpu[66] = useHiZThisFrame ? Math.max(0, hiZDims.mipCount - 1) : 0; cullUniformCpu[67] = maxTaskTiles;
  cullUniformCpu[68] = curImpDist; cullUniformCpu[69] = effSwPx; cullUniformCpu[70] = 0; cullUniformCpu[71] = orthoFlag ? 1.0 : 0.0;
  cullUniformU32[72] = cullingMask >>> 0; cullUniformU32[73] = 0; cullUniformU32[74] = 0; cullUniformU32[75] = 0;
}

export const MAX_VM_ADDITIONAL_DIR_LIGHTS = 3;

/** 将最多 3 盏附加平行光（配合主光共 4 盏）打包为 24×f32（并同步打包 12×f32 统一 shadowColor），自动跳过 enabled===false。 */
export function packAdditionalDirLightsToFloat32(dirLights = [], out24 = new Float32Array(24), outShadowColors12 = null) {
  out24.fill(0);
  if (outShadowColors12) {
    for (let k = 0; k < 3; k += 1) { outShadowColors12[k * 4] = 0; outShadowColors12[k * 4 + 1] = 0; outShadowColors12[k * 4 + 2] = 0; outShadowColors12[k * 4 + 3] = 1; }
  }
  const list = Array.isArray(dirLights) ? dirLights : [];
  let activeCount = 0;
  for (let i = 0; i < list.length && activeCount < MAX_VM_ADDITIONAL_DIR_LIGHTS; i += 1) {
    const L = list[i];
    if (!L || L.enabled === false) continue;
    const intensity = Math.max(0, Number(L.intensity ?? 1.0));
    if (!Number.isFinite(intensity) || intensity <= 1e-5) continue;
    let dx = Number(L.direction?.[0] ?? L.dx ?? 0.4), dy = Number(L.direction?.[1] ?? L.dy ?? 0.8), dz = Number(L.direction?.[2] ?? L.dz ?? 0.4);
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    const r = Math.max(0, Number(L.color?.[0] ?? L.r ?? 1)), g = Math.max(0, Number(L.color?.[1] ?? L.g ?? 1)), b = Math.max(0, Number(L.color?.[2] ?? L.b ?? 1));
    const o = activeCount * 4;
    out24[o] = dx; out24[o + 1] = dy; out24[o + 2] = dz; out24[o + 3] = intensity;
    out24[12 + o] = r; out24[13 + o] = g; out24[14 + o] = b; out24[15 + o] = 0.0;
    if (outShadowColors12) {
      const sc = normalizeShadowColor(L.shadowColor, L.shadowStrength);
      outShadowColors12[o] = sc[0]; outShadowColors12[o + 1] = sc[1]; outShadowColors12[o + 2] = sc[2]; outShadowColors12[o + 3] = 1.0;
    }
    activeCount += 1;
  }
  return { data: out24, shadowColors: outShadowColors12, activeCount };
}

/** 将本帧 Tile PBR Resolve 参数（VP、CSM 级联矩阵、PCSS、多平行光、全光源统一 Shadow Color）写入 resolveUniform 并上传 GPU。 */
export function writeVmResolveUniforms({
  device, resolveUniformGpu, resolveBuf, resolveF32, resolveU32,
  effVp, csmMats, csm, rtW, rtH, curViewMode, csmEnabled, curShadowFilter,
  camPos3, curFog, curSunDir, curSunInt, sunColor, curPcfRad, curTimeSec,
  ssShadowEnabled, curPcssSoftness, curPcssMaxPen, camFwdScratch, orthoFlag,
  bentNormalStrength = 1.0, specularAaStrength = 1.0, specularAaMaxVar = 0.18,
  giVolumeSkyVis = 1.0, giVolumeIblInt = 1.0, giVolumeIblRoughBias = 0.0, giVolumeActive = false,
  addShadowVPs = null, addShadowParams = null, addDirLights = null, addDirShadowTiles = null,
  sunShadowColor = [0, 0, 0], shadowTransmittanceEnabled = true, addDirShadowColors = null,
  clusterZNear = 0.5, clusterZFar = 600.0, vsmEnabled = false, vsmDebugOverlay = false, vsmPoolPagesPerSide = 32,
}) {
  const penScales = computeCsmPenumbraScales(csm.lastHalfExtents, csm.shadowMapSize, curPcssSoftness, csm.lastZSpans);
  const biases = computeAdaptiveCsmBiases(csm.lastHalfExtents, csm.shadowMapSize, csm.lastZSpans);
  resolveF32.set(effVp, 0);
  if (csmMats) { resolveF32.set(csmMats[0], 16); resolveF32.set(csmMats[1], 32); resolveF32.set(csmMats[2], 48); }
  resolveU32[64] = rtW; resolveU32[65] = rtH; resolveU32[66] = curViewMode; resolveU32[67] = csmEnabled ? curShadowFilter : 0;
  resolveF32[68] = camPos3[0]; resolveF32[69] = camPos3[1]; resolveF32[70] = camPos3[2]; resolveF32[71] = curFog;
  resolveF32[72] = curSunDir[0]; resolveF32[73] = curSunDir[1]; resolveF32[74] = curSunDir[2]; resolveF32[75] = curSunInt;
  resolveF32[76] = sunColor[0]; resolveF32[77] = sunColor[1]; resolveF32[78] = sunColor[2]; resolveF32[79] = curPcfRad;
  resolveF32[80] = csm.splits[0]; resolveF32[81] = csm.splits[1]; resolveF32[82] = csm.splits[2]; resolveF32[83] = csm.shadowMapSize;
  resolveF32[87] = curTimeSec; resolveF32[91] = ssShadowEnabled ? 1.0 : 0.0;
  resolveF32[95] = penScales[0]; resolveF32[99] = penScales[1]; resolveF32[103] = penScales[2]; resolveF32[107] = curPcssMaxPen;
  resolveF32[111] = biases.normalBias[0]; resolveF32[115] = biases.zBias[0];
  const safeCluNear = Math.max(0.1, Number(clusterZNear) || 0.5), safeCluFar = Math.max(safeCluNear + 10.0, Number(clusterZFar) || 600.0);
  resolveF32[119] = safeCluNear;
  resolveF32[123] = camFwdScratch[0]; resolveF32[127] = camFwdScratch[1]; resolveF32[131] = camFwdScratch[2]; resolveF32[135] = orthoFlag ? 1.0 : 0.0;
  resolveF32[139] = 1.0 / Math.log(safeCluFar / safeCluNear);
  resolveF32[143] = vsmEnabled ? 1.0 : 0.0; resolveF32[147] = vsmDebugOverlay ? 1.0 : 0.0; resolveF32[151] = Number(vsmPoolPagesPerSide) || 32.0;
  resolveF32[155] = bentNormalStrength; resolveF32[159] = specularAaStrength; resolveF32[163] = giVolumeSkyVis; resolveF32[167] = giVolumeIblInt;
  resolveF32[171] = giVolumeIblRoughBias; resolveF32[175] = specularAaMaxVar; resolveF32[179] = giVolumeActive ? 1.0 : 0.0;
  if (addShadowVPs && addShadowVPs.length >= 112) resolveF32.set(addShadowVPs.subarray(0, 112), 180); else resolveF32.fill(0, 180, 292);
  const sunSh = normalizeShadowColor(sunShadowColor);
  resolveF32[292] = sunSh[0]; resolveF32[293] = sunSh[1]; resolveF32[294] = sunSh[2]; resolveF32[295] = shadowTransmittanceEnabled ? 1.0 : 0.0;
  if (addDirShadowColors && addDirShadowColors.length >= 12) resolveF32.set(addDirShadowColors.subarray(0, 12), 296);
  else { resolveF32.fill(0, 296, 308); resolveF32[299] = 1; resolveF32[303] = 1; resolveF32[307] = 1; }
  if (addShadowParams && addShadowParams.length >= 32) resolveF32.set(addShadowParams.subarray(0, 32), 308); else resolveF32.fill(0, 308, 340);
  if (addDirLights && addDirLights.length >= 24) {
    resolveF32.set(addDirLights.subarray(0, 24), 340);
    for (let i = 0; i < 3; i += 1) { const ti = addDirShadowTiles ? addDirShadowTiles[i] : -1; resolveF32[355 + i * 4] = ti >= 0 ? ti + 1.0 : 0.0; }
  } else resolveF32.fill(0, 340, 364);
  device.queue.writeBuffer(resolveUniformGpu, 0, resolveBuf);
}

/** FrameDebugger 断点中断某 Pass 时，将已生成的缓冲按对应视图模式渲染并呈递到屏幕。 */
export function encodeVmInterruptedPresent({
  encoder, interruptedAtId, curViewMode, setViewModeTemp, frameCtx,
  tileResolve, rtW, rtH, visView, swRaster, hdrGammaBlit,
  gtaoPass, tileLightCuller, csmMinMipPass, ssShadowPass,
  onGammaOverlay, presentToBackbuffer, ctx,
}) {
  const previewMode = resolveInterruptedPassViewMode(interruptedAtId, curViewMode);
  if (previewMode !== null) {
    setViewModeTemp(previewMode, () => frameCtx.uploadResolveUniforms(frameCtx.csmMats));
    tileResolve.encode(encoder, rtW, rtH, {
      hwVisView: visView,
      swVisBuf: swRaster.getSwVisBuffer(),
      hdrStorageView: hdrGammaBlit.getHdrView(),
      ssAoContactView: frameCtx.ssAoContactView || gtaoPass?.getWhiteView(),
      lightsTexView: tileLightCuller?.lightsTexView,
      tileLightView: tileLightCuller?.tileLightView,
      csmMinMipView: frameCtx.csmMinMipView || csmMinMipPass?.getOutputView(),
      ssShadowView: frameCtx.ssShadowView || ssShadowPass?.getWhiteView(),
    }, null);
  }
  const curHdr = hdrGammaBlit.getHdrView();
  hdrGammaBlit.encodeHdrToGamma(encoder, onGammaOverlay, undefined, curHdr, 0);
  if (presentToBackbuffer) hdrGammaBlit.encodeBlitToBackbuffer(encoder, ctx.getCurrentTexture().createView());
  return curHdr;
}

/** 创建 GPU 反馈回读计数器容器（供主渲染器与 buildVmRendererStats 共享）。 */
export function createVmReadbackCounters() {
  return {
    lastPhase1Visible: 0, lastPhase1Occluded: 0, lastPhase2Recovered: 0, lastTaskTiles: 0,
    lastSwClusters: 0, lastImpostors: 0, lastInFrustumInsts: 0, lastRenderedHwTris: 0,
    lastRenderedSwTris: 0, lastVisibleChunks: 0, lastChunkHiZCulled: 0, lastInstSurviving: 0,
    lastInstHiZCulled: 0, lastDagTestedClusters: 0, lastNearDynInsts: 0, lastOverflowFlags: 0,
    readbackSeq: 0,
  };
}

/** 将 GPU readback Uint32Array 解析到计数器并驱动 FrameBudgetGovernor。 */
export function applyVmReadbackBuffer(rb, u, { maxSwDraws, maxImpostors, maxTaskTiles, maxVisDraws, budgetGovernor }) {
  rb.lastPhase1Visible = u[1];
  rb.lastPhase1Occluded = u[7];
  rb.lastSwClusters = Math.min(u[11], maxSwDraws);
  rb.lastImpostors = Math.min(u[13], maxImpostors);
  rb.lastInFrustumInsts = u[16];
  rb.lastRenderedHwTris = u[17];
  rb.lastRenderedSwTris = u[18];
  rb.lastVisibleChunks = u[19] & 0xffff;
  rb.lastChunkHiZCulled = u[19] >>> 16;
  rb.lastNearDynInsts = Math.min(65536, u[20]);
  rb.lastInstSurviving = u[22];
  rb.lastInstHiZCulled = u[23];
  rb.lastDagTestedClusters = u[24];
  rb.lastOverflowFlags = u[25];
  rb.lastPhase2Recovered = u[33];
  rb.lastTaskTiles = u[39];
  rb.readbackSeq += 1;
  budgetGovernor.onReadback({
    overflowFlags: rb.lastOverflowFlags,
    taskTiles: rb.lastTaskTiles, maxTaskTiles,
    swClusters: rb.lastSwClusters, maxSwDraws,
    hwClusters: rb.lastPhase1Visible + rb.lastPhase2Recovered, maxVisDraws,
  }, rb.readbackSeq);
}

/** 组装 VirtualMesh 渲染器完整运行期统计快照（供 HUD、Bench 与单测断言使用）。 */
export function buildVmRendererStats(s) {
  const totalRendered = s.lastPhase1Visible + s.lastPhase2Recovered + s.lastSwClusters;
  const shadowDc = s.csmEnabled ? s.csm.lastRenderedCascades : 0;
  const mainDc = (s.hiZEnabled && s.hiZ) ? 3 : 2;
  return {
    backend: 'webgpu_3level_chunk_hw_sw_tile_impostor_hdr_gamma',
    visBufferBytesPerPixel: 4,
    pbrTextureArray: {
      size: s.pbrTexArrays.size,
      layers: s.pbrTexArrays.layerCount,
      mipLevels: s.pbrTexArrays.mipLevels,
      compressedFormat: s.pbrTexArrays.compressed ? s.pbrTexArrays.format : null,
    },
    gtaoEnabled: s.gtaoPass.isEnabled,
    bentNormalEnabled: Boolean(s.gtaoPass.isBentNormalEnabled),
    specularAaEnabled: s.specularAaEnabled !== false,
    alphaTestEnabled: s.useAlphaTestVis,
    skinClipFrames: s.skinning.clipFrameCount,
    dynamicLightCount: s.tileLightCuller.activeLightCount,
    clusteredLightStats: s.tileLightCuller?.getClusteredStats?.() || null,
    additionalShadowStats: s.additionalShadowPass ? s.additionalShadowPass.getStats() : null,
    shadowAtlasStats: s.additionalShadowPass ? (s.additionalShadowPass.getShadowAtlasStats ? s.additionalShadowPass.getShadowAtlasStats() : s.additionalShadowPass.getAtlasStats()) : null,
    shadowMode: s.shadowMode || 'atlas_adaptive',
    vsmStats: s.vsmPass ? s.vsmPass.getStats() : null,
    sunShadowColor: s.sunShadowColor ? [...s.sunShadowColor] : [0, 0, 0],
    shadowTransmittanceStats: s.shadowTransmittancePass ? s.shadowTransmittancePass.getStats() : null,
    waterEnabled: s.waterPass.isEnabled,
    supportsSubgroups: s.supportsSubgroups,
    autoDrsEnabled: s.autoDrsEnabled,
    drsScale: s.budgetGovernor.getDrsScale(),
    dynamicPool: s.dynamicPool.getStats(),
    uniqueAssetCount: s.pagedMeta.meshRanges.length,
    chunkCount: s.chunkData.chunkCount,
    chunkMode: s.chunkData.mode,
    instanceCount: s.chunkData.instanceCount,
    totalWorkPairs: s.totalPairs,
    emittedTaskTiles: s.lastTaskTiles,
    gpuVisibleClusters: totalRendered,
    hwVisibleClusters: s.lastPhase1Visible + s.lastPhase2Recovered,
    swRasterClusters: s.lastSwClusters,
    impostorCount: s.lastImpostors,
    phase1VisibleClusters: s.lastPhase1Visible,
    phase1OccludedClusters: s.lastPhase1Occluded,
    phase2RecoveredClusters: s.lastPhase2Recovered,
    visibleChunks: s.lastVisibleChunks,
    chunkHiZCulled: s.lastChunkHiZCulled,
    frustumInstances: s.lastInFrustumInsts,
    instSurviving: s.lastInstSurviving,
    instHiZCulled: s.lastInstHiZCulled,
    dagTestedClusters: s.lastDagTestedClusters,
    overflowFlags: s.lastOverflowFlags,
    frustumSourceTris: Math.round(s.lastInFrustumInsts * s.avgInstLod0Tris),
    renderedHwTris: s.lastRenderedHwTris,
    renderedSwTris: s.lastRenderedSwTris,
    renderedImpostorTris: s.lastImpostors * 2,
    renderedTotalTris: s.lastRenderedHwTris + s.lastRenderedSwTris + s.lastImpostors * 2,
    hiZEnabled: s.hiZEnabled,
    hiZSupported: Boolean(s.hiZ),
    csmEnabled: s.csmEnabled,
    csmTimeSlicing: s.csm.isTimeSlicingEnabled,
    csmStaticCache: s.csm.isStaticCacheEnabled,
    csmStaticCacheHitRate: s.csm.staticCacheHitRate,
    impostorOctGrid: s.impostorPass.octGrid,
    csmMinMipEnabled: s.csmMinMipPass.isEnabled,
    screenSpaceShadowEnabled: s.ssShadowPass.isEnabled,
    ssShadowHalfRes: s.ssShadowPass.isHalfRes,
    ssShadowBilateral: s.ssShadowPass.isBilateralBlur,
    pcssSoftness: s.curPcssSoftness,
    shadowFilterMode: s.curShadowFilter,
    shadowDrawCalls: shadowDc,
    drawCalls: mainDc + shadowDc,
    sourceSceneLod0Tris: s.sourceSceneLod0Tris,
    errorThresholdPx: s.curErrorPx,
    autoTauMul: Number(s.budgetGovernor.getMultiplier().toFixed(3)),
    inFlightFrames: s.inFlightFrames,
    maxFramesInFlight: s.maxInFlight,
    completedGpuFrames: s.completedGpuFrames,
    generatedGpuFrames: s.generatedGpuFrames,
    tsrMode: s.curTsrMode,
    renderScale: FT_TSR_PRESETS[s.curTsrMode] ?? 1.0,
    frameGenEnabled: s.curFrameGen,
    renderWidth: s.rtPool.rtWidth,
    renderHeight: s.rtPool.rtHeight,
    outputWidth: s.rtPool.outWidth,
    outputHeight: s.rtPool.outHeight,
    rtGeneration: s.rtPool.rtGeneration,
    gpuLatencyMs: Number(s.lastGpuLatencyMs.toFixed(2)),
    backpressureSkips: s.backpressureSkips,
    gpuTiming: s.tsProf.getStats(),
    streaming: s.pagePool.getStats(),
    deviceLost: s.deviceLost,
  };
}
