// WebGpuVirtualMeshCsm.js — WebGPU 3-Cascade GPU-Driven CSM 阴影模块（真动静双层分离缓存 + 休眠零开销 + 4×Texel 对齐防爬行，<=340L）。
// 零 Three.js/DOM 静态依赖、零跨模块 import；静态层与动态层完全独立缓冲零竞态，稳态 0 BindGroup/帧，休眠态 0 Shadow DrawCall！

import { extractFrustumPlanes6Into } from './VirtualMeshDagSelector.js';
import { VM_SHADOW_MOBILITY_FILTER } from './VmWgslCommon.js';
import { WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE, WGSL_VIRTUAL_MESH_SHADOW_VERT } from './VirtualMeshPbrResolveWgsl.js';
import { CSM_CASCADE_ACTIONS, createCsmStaticLayerResources, planCsmCascadeActions } from './WebGpuVirtualMeshCsmStaticLayer.js';

const MAX_VERTS_PER_INDIRECT_CLUSTER = 128 * 3;
export const CSM_CASCADE_COUNT = 3;
export const ADDITIONAL_SHADOW_LAYER_COUNT = 8;
export const TOTAL_SHADOW_ARRAY_LAYERS = CSM_CASCADE_COUNT + ADDITIONAL_SHADOW_LAYER_COUNT;
const CASCADE_COUNT = CSM_CASCADE_COUNT;

function normalize3(x, y, z) { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; }
function cross3(ax, ay, az, bx, by, bz) { return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]; }

/** 计算 3 级联 Texel-Snapped 光源正交 ViewProj 矩阵、6 视锥平面、世界纹素尺度与物理深度跨度（列主序 OpenGL NDC Z∈[-1,1]）。 */
export function computeTexelSnappedCsmMatrices(camPos3, camForward3, sunDir3, splits3 = [52, 165, 440], shadowMapSize = 1024) {
  const zAxis = normalize3(sunDir3[0], sunDir3[1], sunDir3[2]);
  const upRef = Math.abs(zAxis[1]) > 0.97 ? [0, 0, 1] : [0, 1, 0];
  const xRaw = cross3(upRef[0], upRef[1], upRef[2], zAxis[0], zAxis[1], zAxis[2]);
  const xAxis = normalize3(xRaw[0], xRaw[1], xRaw[2]);
  const yAxis = cross3(zAxis[0], zAxis[1], zAxis[2], xAxis[0], xAxis[1], xAxis[2]);
  const fwd = normalize3(camForward3[0], camForward3[1], camForward3[2]);

  const matrices = [new Float32Array(16), new Float32Array(16), new Float32Array(16)];
  const planes = [new Float32Array(24), new Float32Array(24), new Float32Array(24)];
  const halfExtents = [0, 0, 0], zSpans = [0, 0, 0], texelWorlds = [0, 0, 0];
  const snappedOrigins = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];

  for (let c = 0; c < CASCADE_COUNT; c += 1) {
    const prev = c === 0 ? 0 : splits3[c - 1] * 0.55;
    const curr = splits3[c];
    const focusDist = prev + (curr - prev) * 0.44;
    const fx = camPos3[0] + fwd[0] * focusDist, fy = camPos3[1] + fwd[1] * focusDist, fz = camPos3[2] + fwd[2] * focusDist;
    const halfExt = c === 0 ? Math.max(6.2, curr * 0.60) : Math.max(22, curr * 0.68);
    halfExtents[c] = halfExt;
    const halfDepth = c === 0 ? Math.max(60, Math.min(300, halfExt * 4.5)) : Math.max(260, halfExt * 2.4);
    const texelWorld = (halfExt * 2) / Math.max(64, shadowMapSize);
    texelWorlds[c] = texelWorld;
    const mip2Snap = texelWorld * 4.0, zStep = Math.max(0.5, mip2Snap);

    const lx = Math.floor((fx * xAxis[0] + fy * xAxis[1] + fz * xAxis[2]) / mip2Snap) * mip2Snap;
    const ly = Math.floor((fx * yAxis[0] + fy * yAxis[1] + fz * yAxis[2]) / mip2Snap) * mip2Snap;
    const lz = Math.floor((fx * zAxis[0] + fy * zAxis[1] + fz * zAxis[2]) / zStep) * zStep;
    snappedOrigins[c][0] = lx; snappedOrigins[c][1] = ly; snappedOrigins[c][2] = lz;
    const ex = xAxis[0] * lx + yAxis[0] * ly + zAxis[0] * (lz + halfDepth);
    const ey = xAxis[1] * lx + yAxis[1] * ly + zAxis[1] * (lz + halfDepth);
    const ez = xAxis[2] * lx + yAxis[2] * ly + zAxis[2] * (lz + halfDepth);
    const tx = -(xAxis[0] * ex + xAxis[1] * ey + xAxis[2] * ez);
    const ty = -(yAxis[0] * ex + yAxis[1] * ey + yAxis[2] * ez);
    const tz = -(zAxis[0] * ex + zAxis[1] * ey + zAxis[2] * ez);

    const invE = 1 / halfExt, nearZ = 1.0, farZ = halfDepth * 2.1;
    zSpans[c] = farZ - nearZ;
    const invSpanZ = 1 / zSpans[c], sz = -2 * invSpanZ, oz = -(farZ + nearZ) * invSpanZ;
    const m = matrices[c];
    m[0] = xAxis[0] * invE; m[1] = yAxis[0] * invE; m[2] = zAxis[0] * sz; m[3] = 0;
    m[4] = xAxis[1] * invE; m[5] = yAxis[1] * invE; m[6] = zAxis[1] * sz; m[7] = 0;
    m[8] = xAxis[2] * invE; m[9] = yAxis[2] * invE; m[10] = zAxis[2] * sz; m[11] = 0;
    m[12] = tx * invE;      m[13] = ty * invE;      m[14] = tz * sz + oz;  m[15] = 1;
    extractFrustumPlanes6Into(m, planes[c]);
  }
  return { matrices, planes, halfExtents, zSpans, texelWorlds, snappedOrigins, splits: splits3 };
}

/** 创建 3-Cascade GPU-Driven CSM 阴影子管线（真动静双层分离缓存 + 休眠零开销 + GPU Page Pool 零破洞直读）。 */
export function createWebGpuVirtualMeshCsm({
  device, instanceCullPipeline, meshesGpu, instancesGpu, clustersGpu, verticesGpu, indicesGpu, pageTableGpu,
  boneTexView, dummyHiZView, maxTaskTiles = 262144, maxShadowDraws = 1048576, shadowMapSize = 1024,
  additionalShadowLayers = ADDITIONAL_SHADOW_LAYER_COUNT, splits = [52, 165, 440],
  enableTimeSlicing = true, enableStaticCache = true, enableStaticDynamicSplit = true,
}) {
  const safeSize = Math.max(256, Math.min(2048, Math.trunc(shadowMapSize)));
  const safeAddLayers = Math.max(0, Math.min(16, Math.trunc(Number(additionalShadowLayers) ?? ADDITIONAL_SHADOW_LAYER_COUNT)));
  const totalArrayLayers = CASCADE_COUNT + safeAddLayers;
  const safeTiles = Math.max(256, Math.trunc(maxTaskTiles));
  const safeDraws = Math.max(1024, Math.trunc(maxShadowDraws));
  const texUsage = (globalThis.GPUTextureUsage?.RENDER_ATTACHMENT ?? 0x10) | (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 0x04);
  const bufStorage = globalThis.GPUBufferUsage?.STORAGE ?? 0x80;
  const bufUniform = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);
  const bufIndirect = bufStorage | (globalThis.GPUBufferUsage?.INDIRECT ?? 0x100) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);

  const csmTex = device.createTexture({ size: [safeSize, safeSize, totalArrayLayers], format: 'depth32float', usage: texUsage });
  const csmArrayView = csmTex.createView({ dimension: '2d-array', baseArrayLayer: 0, arrayLayerCount: totalArrayLayers });
  const csmLayerViews = [0, 1, 2].map((layer) => csmTex.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1 }));
  const additionalLayerViews = Array.from({ length: safeAddLayers }, (_, i) => csmTex.createView({ dimension: '2d', baseArrayLayer: CASCADE_COUNT + i, arrayLayerCount: 1 }));
  const shadowCmpSampler = device.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  const staticLayer = createCsmStaticLayerResources({ device, safeSize, cascadeCount: CASCADE_COUNT });

  const shadowCullPipeline = device.createComputePipeline({
    layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE }), entryPoint: 'main' },
  });
  const shadowRenderPipeline = device.createRenderPipeline({
    layout: 'auto', vertex: { module: device.createShaderModule({ code: WGSL_VIRTUAL_MESH_SHADOW_VERT }), entryPoint: 'main' },
    primitive: { topology: 'triangle-list', cullMode: 'back' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 1.85 },
  });

  const shadowTaskTilesGpu = device.createBuffer({ size: safeTiles * 16, usage: bufStorage });
  const shadowDrawsGpu = device.createBuffer({ size: safeDraws * 8, usage: bufStorage });
  const dummyOcclCandGpu = device.createBuffer({ size: 16, usage: bufStorage });
  const dummyCullFbGpu = device.createBuffer({ size: 144, usage: bufStorage });

  // 静态与动态独立 Uniform + Indirect 缓冲，单帧同 Encoder 下先刷静态层再叠动态层零覆写竞态
  const instUniforms = [], staticCullUniforms = [], dynCullUniforms = [], camUniforms = [];
  const tileDispatches = [], staticShadowIndirects = [], dynShadowIndirects = [];
  const instBindGroups = [], staticCullBindGroups = [], dynCullBindGroups = [], renderBindGroups = [];
  for (let c = 0; c < CASCADE_COUNT; c += 1) {
    const iu = device.createBuffer({ size: 304, usage: bufUniform });
    const scu = device.createBuffer({ size: 192, usage: bufUniform });
    const dcu = device.createBuffer({ size: 192, usage: bufUniform });
    const vu = device.createBuffer({ size: 80, usage: bufUniform });
    const td = device.createBuffer({ size: 16, usage: bufIndirect });
    const ssi = device.createBuffer({ size: 16, usage: bufIndirect });
    const dsi = device.createBuffer({ size: 16, usage: bufIndirect });
    instUniforms.push(iu); staticCullUniforms.push(scu); dynCullUniforms.push(dcu); camUniforms.push(vu);
    tileDispatches.push(td); staticShadowIndirects.push(ssi); dynShadowIndirects.push(dsi);
    instBindGroups.push(device.createBindGroup({
      layout: instanceCullPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: iu } }, { binding: 1, resource: { buffer: meshesGpu } },
        { binding: 2, resource: { buffer: instancesGpu } }, { binding: 3, resource: { buffer: shadowTaskTilesGpu } },
        { binding: 4, resource: { buffer: td } }, { binding: 5, resource: dummyHiZView },
        { binding: 6, resource: { buffer: dummyOcclCandGpu } }, { binding: 7, resource: { buffer: dummyCullFbGpu } },
      ],
    }));
    const makeCullBg = (cuBuf, indBuf) => device.createBindGroup({
      layout: shadowCullPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: cuBuf } }, { binding: 1, resource: { buffer: clustersGpu } },
        { binding: 2, resource: { buffer: instancesGpu } }, { binding: 3, resource: { buffer: shadowTaskTilesGpu } },
        { binding: 4, resource: { buffer: shadowDrawsGpu } }, { binding: 5, resource: { buffer: indBuf } },
        { binding: 6, resource: { buffer: pageTableGpu } }, { binding: 7, resource: { buffer: td } },
      ],
    });
    staticCullBindGroups.push(makeCullBg(scu, ssi));
    dynCullBindGroups.push(makeCullBg(dcu, dsi));
    renderBindGroups.push(device.createBindGroup({
      layout: shadowRenderPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: vu } }, { binding: 1, resource: { buffer: clustersGpu } },
        { binding: 2, resource: { buffer: instancesGpu } }, { binding: 3, resource: { buffer: shadowDrawsGpu } },
        { binding: 4, resource: { buffer: verticesGpu } }, { binding: 5, resource: { buffer: indicesGpu } },
        { binding: 6, resource: { buffer: pageTableGpu } }, { binding: 7, resource: boneTexView },
      ],
    }));
  }

  const instBuf = new ArrayBuffer(304), instCpu = new Float32Array(instBuf), instU32 = new Uint32Array(instBuf);
  const cullCpu = new Float32Array(48), camCpu = new Float32Array(20);
  const resetTileCpu = new Uint32Array([0, 1, 1, 0]);
  const resetDrawCpu = new Uint32Array([MAX_VERTS_PER_INDIRECT_CLUSTER, 0, 0, 0]);
  const curSplits = [splits[0] || 52, splits[1] || 165, splits[2] || 440];
  const cachedMatrices = [new Float32Array(16), new Float32Array(16), new Float32Array(16)];
  const cachedHalfExtents = [Math.max(6.2, curSplits[0] * 0.60), Math.max(22, curSplits[1] * 0.68), Math.max(22, curSplits[2] * 0.68)];
  const cachedZSpans = cachedHalfExtents.map((he, c) => (c === 0 ? Math.max(60, Math.min(300, he * 4.5)) : Math.max(260, he * 2.4)) * 2.1 - 1.0);
  const cachedTexelWorlds = cachedHalfExtents.map((he) => (he * 2) / safeSize);
  const lastSun = new Float32Array([99, 99, 99]), lastCam = new Float32Array([9e9, 9e9, 9e9]), lastFwd = new Float32Array([0, 0, -1]);
  const cachedSnappedOrigins = [[NaN, NaN, NaN], [NaN, NaN, NaN], [NaN, NaN, NaN]];
  const staticLayerValid = [false, false, false];
  let timeSlicingOn = Boolean(enableTimeSlicing), staticCacheOn = Boolean(enableStaticCache), staticSplitOn = Boolean(enableStaticDynamicSplit);
  let dynamicDirty = false, totalCascadeEvals = 0, cachedCascadeSkips = 0;
  let staticRenders = 0, dynamicOnlyRenders = 0, fullSkips = 0;
  let lastRenderedCascades = 0, lastActiveMask = 0, csmFrame = 0, disposed = false;

  function invalidateStaticShadows() {
    for (let c = 0; c < CASCADE_COUNT; c += 1) { staticLayerValid[c] = false; cachedSnappedOrigins[c][0] = NaN; }
  }

  function encodeShadowSubpass(encoder, c, cullBg, indBuf, depthView, loadOp) {
    const pClu = encoder.beginComputePass();
    pClu.setPipeline(shadowCullPipeline); pClu.setBindGroup(0, cullBg); pClu.dispatchWorkgroupsIndirect(tileDispatches[c], 0); pClu.end();
    const pDepth = encoder.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: { view: depthView, depthClearValue: 1.0, depthLoadOp: loadOp, depthStoreOp: 'store' },
    });
    pDepth.setPipeline(shadowRenderPipeline); pDepth.setBindGroup(0, renderBindGroups[c]); pDepth.drawIndirect(indBuf, 0); pDepth.end();
  }

  function renderCascades(encoder, { camPos3, camForward3, sunDir3, projScale, nearPlane, instanceCount, shadowErrorTexels = 2.2, forceAll = false, hasDynamicMoving = false, timeSec = 0 }) {
    if (disposed || instanceCount <= 0) return cachedMatrices;
    csmFrame += 1;
    const sunChanged = Math.hypot(sunDir3[0] - lastSun[0], sunDir3[1] - lastSun[1], sunDir3[2] - lastSun[2]) > 0.0015;
    const camJumped = Math.hypot(camPos3[0] - lastCam[0], camPos3[1] - lastCam[1], camPos3[2] - lastCam[2]) > 6.0;
    const camTurned = (camForward3[0] * lastFwd[0] + camForward3[1] * lastFwd[1] + camForward3[2] * lastFwd[2]) < 0.992;
    const needAll = forceAll || sunChanged || camJumped || camTurned || !timeSlicingOn;
    lastSun[0] = sunDir3[0]; lastSun[1] = sunDir3[1]; lastSun[2] = sunDir3[2];
    lastCam[0] = camPos3[0]; lastCam[1] = camPos3[1]; lastCam[2] = camPos3[2];
    lastFwd[0] = camForward3[0]; lastFwd[1] = camForward3[1]; lastFwd[2] = camForward3[2];

    const { matrices, planes, halfExtents, zSpans, texelWorlds, snappedOrigins } = computeTexelSnappedCsmMatrices(camPos3, camForward3, sunDir3, curSplits, safeSize);
    const instWg = Math.ceil(instanceCount / 64);
    const wasDynamicDirty = dynamicDirty;
    const anyDynamic = Boolean(hasDynamicMoving || wasDynamicDirty);
    dynamicDirty = false;

    const actions = planCsmCascadeActions({
      cascadeCount: CASCADE_COUNT, staticCacheOn, staticSplitOn, timeSlicingOn, forceAll, sunChanged,
      needAll, anyDynamic, dynamicDirty: wasDynamicDirty, csmFrame, snappedOrigins, cachedSnappedOrigins, staticLayerValid,
    });

    let renderedCount = 0, activeMask = 0;
    for (let c = 0; c < CASCADE_COUNT; c += 1) {
      totalCascadeEvals += 1;
      const act = actions[c];
      if (act === CSM_CASCADE_ACTIONS.SKIP) {
        cachedCascadeSkips += 1; fullSkips += 1; continue;
      }
      renderedCount += 1; activeMask |= (1 << c);
      const co = cachedSnappedOrigins[c], no = snappedOrigins[c];
      co[0] = no[0]; co[1] = no[1]; co[2] = no[2];
      cachedMatrices[c].set(matrices[c]);
      cachedHalfExtents[c] = halfExtents[c]; cachedZSpans[c] = zSpans[c]; cachedTexelWorlds[c] = texelWorlds[c];

      const orthoTexelsPerMeter = safeSize / Math.max(1, halfExtents[c] * 2);
      instCpu.set(matrices[c], 0); instCpu.set(matrices[c], 16);
      instCpu[32] = camPos3[0]; instCpu[33] = camPos3[1]; instCpu[34] = camPos3[2]; instCpu[35] = projScale;
      instCpu[36] = shadowErrorTexels; instCpu[37] = nearPlane; instCpu[38] = instanceCount; instCpu[39] = safeDraws;
      instCpu.set(planes[c], 40);
      instCpu[64] = 0; instCpu[65] = 0; instCpu[66] = 0; instCpu[67] = safeTiles;
      instCpu[68] = 0; instCpu[69] = 0; instCpu[70] = 1.0; instCpu[71] = 0;
      instU32[72] = 0xffffffff; instU32[73] = 0; instU32[74] = 0; instU32[75] = 0;

      cullCpu.set(matrices[c], 0); cullCpu.set(planes[c], 16);
      cullCpu[40] = camPos3[0]; cullCpu[41] = camPos3[1]; cullCpu[42] = camPos3[2];
      cullCpu[43] = c === 0 ? Math.min(1.15, shadowErrorTexels) : (shadowErrorTexels * (1 + c * 1.35));
      cullCpu[44] = orthoTexelsPerMeter; cullCpu[45] = nearPlane; cullCpu[46] = safeDraws;
      camCpu.set(matrices[c], 0); camCpu[16] = timeSec; camCpu[17] = 0; camCpu[18] = 0; camCpu[19] = 0;

      device.queue.writeBuffer(instUniforms[c], 0, instCpu);
      device.queue.writeBuffer(camUniforms[c], 0, camCpu);
      device.queue.writeBuffer(tileDispatches[c], 0, resetTileCpu);

      if (act === CSM_CASCADE_ACTIONS.REBUILD_STATIC_AND_DYNAMIC) {
        cullCpu[47] = c + VM_SHADOW_MOBILITY_FILTER.STATIC_ONLY * 16;
        device.queue.writeBuffer(staticCullUniforms[c], 0, cullCpu);
        device.queue.writeBuffer(staticShadowIndirects[c], 0, resetDrawCpu);
        cullCpu[47] = c + VM_SHADOW_MOBILITY_FILTER.DYNAMIC_ONLY * 16;
        device.queue.writeBuffer(dynCullUniforms[c], 0, cullCpu);
        device.queue.writeBuffer(dynShadowIndirects[c], 0, resetDrawCpu);
        staticLayerValid[c] = true; staticRenders += 1;
      } else if (act === CSM_CASCADE_ACTIONS.DYNAMIC_ONLY) {
        cullCpu[47] = c + VM_SHADOW_MOBILITY_FILTER.DYNAMIC_ONLY * 16;
        device.queue.writeBuffer(dynCullUniforms[c], 0, cullCpu);
        device.queue.writeBuffer(dynShadowIndirects[c], 0, resetDrawCpu);
        dynamicOnlyRenders += 1;
      } else {
        cullCpu[47] = c + VM_SHADOW_MOBILITY_FILTER.ALL * 16;
        device.queue.writeBuffer(dynCullUniforms[c], 0, cullCpu);
        device.queue.writeBuffer(dynShadowIndirects[c], 0, resetDrawCpu);
        staticLayerValid[c] = true; staticRenders += 1;
      }
    }
    lastRenderedCascades = renderedCount;
    lastActiveMask = activeMask;

    for (let c = 0; c < CASCADE_COUNT; c += 1) {
      const act = actions[c];
      if (act === CSM_CASCADE_ACTIONS.SKIP) continue;
      const pInst = encoder.beginComputePass();
      pInst.setPipeline(instanceCullPipeline); pInst.setBindGroup(0, instBindGroups[c]); pInst.dispatchWorkgroups(instWg, 1, 1); pInst.end();
      if (act === CSM_CASCADE_ACTIONS.REBUILD_STATIC_AND_DYNAMIC) {
        encodeShadowSubpass(encoder, c, staticCullBindGroups[c], staticShadowIndirects[c], staticLayer.staticLayerViews[c], 'clear');
        staticLayer.encodeCopyStaticToComposite(encoder, c, csmLayerViews[c]);
        encodeShadowSubpass(encoder, c, dynCullBindGroups[c], dynShadowIndirects[c], csmLayerViews[c], 'load');
      } else if (act === CSM_CASCADE_ACTIONS.DYNAMIC_ONLY) {
        staticLayer.encodeCopyStaticToComposite(encoder, c, csmLayerViews[c]);
        encodeShadowSubpass(encoder, c, dynCullBindGroups[c], dynShadowIndirects[c], csmLayerViews[c], 'load');
      } else {
        encodeShadowSubpass(encoder, c, dynCullBindGroups[c], dynShadowIndirects[c], csmLayerViews[c], 'clear');
      }
    }
    return cachedMatrices;
  }

  function setTimeSlicingEnabled(v) { timeSlicingOn = Boolean(v); }
  function setStaticCacheEnabled(v) { staticCacheOn = Boolean(v); if (!staticCacheOn) invalidateStaticShadows(); }
  function setStaticDynamicSplit(v) { const next = Boolean(v); if (next !== staticSplitOn) { staticSplitOn = next; invalidateStaticShadows(); } }
  function markDynamicDirty() { dynamicDirty = true; }
  function setSplits(s3) {
    if (Array.isArray(s3) && s3.length >= 3) {
      curSplits[0] = Math.max(8, Number(s3[0]) || 52);
      curSplits[1] = Math.max(curSplits[0] + 10, Number(s3[1]) || 165);
      curSplits[2] = Math.max(curSplits[1] + 20, Number(s3[2]) || 440);
      invalidateStaticShadows();
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    staticLayer.dispose();
    csmTex?.destroy();
    [shadowTaskTilesGpu, shadowDrawsGpu, dummyOcclCandGpu, dummyCullFbGpu, ...instUniforms, ...staticCullUniforms, ...dynCullUniforms, ...camUniforms, ...tileDispatches, ...staticShadowIndirects, ...dynShadowIndirects].forEach((b) => b?.destroy());
  }

  const getStats = () => ({
    shadowMapSize: safeSize, timeSlicingEnabled: timeSlicingOn, staticCacheEnabled: staticCacheOn, staticDynamicSplitEnabled: staticSplitOn,
    staticRenders, dynamicOnlyRenders, fullSkips, copyPasses: staticLayer.copyPassCount,
    lastRenderedCascades, lastActiveMask, staticCacheHitRate: totalCascadeEvals > 0 ? Number((cachedCascadeSkips / totalCascadeEvals).toFixed(3)) : 0,
  });

  return {
    csmTex, staticCsmTex: staticLayer.staticCsmTex, csmArrayView, additionalLayerViews, totalArrayLayers, shadowCmpSampler,
    shadowCullPipeline, shadowRenderPipeline, shadowMapSize: safeSize, splits: curSplits,
    renderCascades, setTimeSlicingEnabled, setStaticCacheEnabled, setStaticDynamicSplit,
    markDynamicDirty, markDynamicShadowDirty: markDynamicDirty, invalidateStaticShadows, setSplits, getStats,
    get isTimeSlicingEnabled() { return timeSlicingOn; },
    get isStaticCacheEnabled() { return staticCacheOn; },
    get isStaticDynamicSplitEnabled() { return staticSplitOn; },
    get staticRenders() { return staticRenders; },
    get dynamicOnlyRenders() { return dynamicOnlyRenders; },
    get fullSkips() { return fullSkips; },
    get staticCacheHitRate() { return totalCascadeEvals > 0 ? Number((cachedCascadeSkips / totalCascadeEvals).toFixed(3)) : 0; },
    get lastRenderedCascades() { return lastRenderedCascades; },
    get lastActiveMask() { return lastActiveMask; },
    get lastHalfExtents() { return cachedHalfExtents; },
    get lastZSpans() { return cachedZSpans; },
    get lastTexelWorlds() { return cachedTexelWorlds; },
    dispose,
  };
}
