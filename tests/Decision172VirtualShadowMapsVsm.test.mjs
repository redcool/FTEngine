// Decision172VirtualShadowMapsVsm.test.mjs — 决策 #172 Wave 1A UE5 风格虚拟阴影图 VSM 专项单测（16K² Clipmap 整数页滚动 + 4K/2K 稀疏池 LRU + 动静页隔离 + 4 轮切换 +0/+0 · <=260L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  VSM_SHADOW_MODES, VSM_VIRTUAL_RESOLUTION, VSM_PAGE_SIZE, VSM_VIRTUAL_PAGES_PER_SIDE, VSM_CLIPMAP_LEVELS,
  VSM_PAGE_DEBUG_STATES, normalizeVsmShadowMode, packVsmPageTableEntry, unpackVsmPageTableEntry,
  createFtVirtualShadowMapAllocator, createWebGpuVirtualShadowMapPass, createWebGpuTileMaterialResolve,
  createVirtualMeshRenderGraph, registerDefaultVirtualMeshPasses,
  WGSL_VSM_PAGE_REQUEST_COMPUTE, WGSL_VSM_PAGE_CLEAR_VERT, WGSL_VSM_PAGE_COPY_SHADER, WGSL_VSM_SHADOW_SAMPLER_HELPER,
  WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE,
} from '../foundation/virtual-mesh/index.js';
import { writeVmResolveUniforms, buildVmRendererStats } from '../foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128, INDIRECT: 256 };
globalThis.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };

function makeTrackedMockDevice(maxTex2D = 8192) {
  let aliveTex = 0, aliveBuf = 0, createBg = 0;
  const mockPipe = { getBindGroupLayout: () => ({}) };
  const device = {
    limits: { maxTextureDimension2D: maxTex2D },
    createShaderModule: () => ({}), createComputePipeline: () => mockPipe, createRenderPipeline: () => mockPipe,
    createBuffer: (d) => { aliveBuf += 1; return { size: d.size, destroy: () => { aliveBuf -= 1; } }; },
    createTexture: (d) => { aliveTex += 1; return { size: d.size, format: d.format, createView: () => ({ sz: d.size[0] }), destroy: () => { aliveTex -= 1; } }; },
    createBindGroup: () => { createBg += 1; return {}; }, queue: { writeBuffer() {}, writeTexture() {} },
  };
  return { device, mockPipe, getCounts: () => ({ aliveTex, aliveBuf, createBg }) };
}

test('D172-01: 16384×16384 四级 Clipmap 整数页平移缓存保留率 (>80%) + 页表位打包往返 + 辅助光共享物理池', () => {
  assert.equal(VSM_VIRTUAL_RESOLUTION, 16384); assert.equal(VSM_PAGE_SIZE, 128);
  assert.equal(VSM_VIRTUAL_PAGES_PER_SIDE, 128); assert.equal(VSM_CLIPMAP_LEVELS, 4);
  assert.equal(normalizeVsmShadowMode('vsm_virtual'), VSM_SHADOW_MODES.VSM_VIRTUAL);
  assert.equal(normalizeVsmShadowMode('other'), VSM_SHADOW_MODES.ATLAS_ADAPTIVE);

  const packed = packVsmPageTableEntry(27, 19, VSM_PAGE_DEBUG_STATES.DYNAMIC_DIRTY, true, 42);
  assert.deepEqual(unpackVsmPageTableEntry(packed), { valid: true, physX: 27, physY: 19, debugState: 3, hasDynamic: true, frameTag: 42 });

  const alloc = createFtVirtualShadowMapAllocator({ physicalPoolResolution: 4096, deviceMaxTextureDimension2D: 8192, maxPagesPerFrame: 256 });
  const sunDir = [0.5, 0.8, 0.3];
  alloc.updateClipmaps([0, 4, 0], sunDir);
  const makeGridReqs = (ox, oy) => {
    const reqs = [];
    for (let y = oy - 5; y < oy + 5; y += 1) for (let x = ox - 5; x < ox + 5; x += 1) reqs.push({ mapId: 0, vpx: x & 127, vpy: y & 127, wx: x, wy: y });
    return reqs;
  };
  const cm0 = alloc.clipmaps[0];
  assert.equal(alloc.processPageRequests(makeGridReqs(cm0.originPageX, cm0.originPageY), { budget: 256 }).renderedPages, 100);
  assert.equal(alloc.processPageRequests(makeGridReqs(cm0.originPageX, cm0.originPageY), { budget: 256 }).renderedPages, 0);
  assert.equal(alloc.getStats().cacheHitRatePct, 100);

  // 小幅相机平移 1.5m（1~2 整数页）：老页 100% 保留物理缓存，命中率严格 >= 80%！
  alloc.updateClipmaps([cm0.basis.xAxis[0] * 1.5, 4 + cm0.basis.xAxis[1] * 1.5, cm0.basis.xAxis[2] * 1.5], sunDir);
  const rScroll = alloc.processPageRequests(makeGridReqs(cm0.originPageX, cm0.originPageY), { budget: 256 });
  assert.ok(alloc.getStats().cacheHitRatePct >= 80, `整数页平移命中率应 >=80%: ${alloc.getStats().cacheHitRatePct}%`);
  assert.ok(rScroll.renderedPages > 0 && rScroll.renderedPages <= 20);

  // 额外光（mapId=4）共享同一套稀疏物理页池
  assert.equal(alloc.processPageRequests([{ mapId: 4, vpx: 3, vpy: 5, wx: 3, wy: 5 }], { lightKey: 'spot_aux_0', budget: 16 }).renderedPages, 1);
  assert.ok(alloc.getStats().allocatedPages > 100);
});

test('D172-02: 4K(1024页)/2K(256页) 硬件自适应稀疏物理池 + 确定性 LRU 淘汰 + 单帧硬预算封顶', () => {
  const a4k = createFtVirtualShadowMapAllocator({ physicalPoolResolution: 'auto', deviceMaxTextureDimension2D: 8192 });
  assert.equal(a4k.physicalPoolResolution, 4096); assert.equal(a4k.totalPhysicalPages, 1024);

  const a2k = createFtVirtualShadowMapAllocator({ physicalPoolResolution: 4096, deviceMaxTextureDimension2D: 2048, maxPagesPerFrame: 32 });
  assert.equal(a2k.physicalPoolResolution, 2048); assert.equal(a2k.totalPhysicalPages, 256);
  a2k.updateClipmaps([0, 2, 0], [0.58, 0.72, 0.38]);

  const req96 = Array.from({ length: 96 }, (_, i) => ({ mapId: 0, vpx: i & 127, vpy: 0 }));
  assert.equal(a2k.processPageRequests(req96).renderedPages, 32, '单帧脏页光栅化必须受预算封顶');

  const batchA = Array.from({ length: 256 }, (_, i) => ({ mapId: 0, vpx: i % 16, vpy: Math.floor(i / 16) }));
  a2k.processPageRequests(batchA, { budget: 256 });
  assert.equal(a2k.getStats().allocatedPages, 256);
  a2k.processPageRequests(batchA.slice(0, 32), { budget: 256 }); // 刷新前 32 热页
  const batchB = Array.from({ length: 64 }, (_, i) => ({ mapId: 1, vpx: i % 16, vpy: Math.floor(i / 16) }));
  a2k.processPageRequests(batchB, { budget: 256 });
  assert.equal(a2k.getStats().allocatedPages, 256);
  assert.ok(a2k.getStats().evictedPagesTotal >= 64);
  assert.equal(a2k.processPageRequests(batchA.slice(0, 32), { budget: 256 }).renderedPages, 0, '热页不得被 LRU 误淘汰');

  const mask = new Uint32Array(65536 / 32), flat = 1 * 16384 + 17 * 128 + 23;
  mask[flat >>> 5] |= (1 << (flat & 31));
  const dec = a2k.decodeFeedbackBitmask(mask);
  assert.equal(dec.length, 1); assert.equal(dec[0].mapId, 1); assert.equal(dec[0].vpx, 23); assert.equal(dec[0].vpy, 17);
});

test('D172-03: VSM 动静脏页隔离 + 三段管线 + 4 轮 atlas_adaptive↔vsm_virtual (+0/+0) 与稳态 0-BindGroup + RenderGraph 互斥调度', () => {
  const { device, mockPipe, getCounts } = makeTrackedMockDevice(8192);
  const fakeCsm = { shadowMapSize: 1024, shadowCullPipeline: mockPipe, shadowRenderPipeline: mockPipe, renderCascades: () => [new Float32Array(16), new Float32Array(16), new Float32Array(16)], lastActiveMask: 7, lastHalfExtents: [30, 100, 300] };
  let staticPasses = 0, dynRestoreDraws = 0, dynOverlayCalls = 0, illegalCopyCalls = 0;

  const vsmPass = createWebGpuVirtualShadowMapPass({
    device, csm: fakeCsm, instanceCullPipeline: mockPipe,
    meshesGpu: {}, instancesGpu: {}, clustersGpu: {}, verticesGpu: {}, indicesGpu: {}, pageTableGpu: {}, boneTexView: {}, dummyHiZView: {},
    maxPagesPerFrame: 64, initialEnabled: false,
  });
  const tileResolve = createWebGpuTileMaterialResolve({
    device, resolveUniformGpu: {}, clusterMetaGpu: {}, instanceGpu: {}, visibleDrawsGpu: {}, vertexPoolGpu: {}, indexPoolGpu: {}, pageTableGpu: {}, materialGpu: {},
    csmArrayView: {}, shadowCmpSampler: {}, pbrTexArrays: { albedoArrayView: {}, ormArrayView: {}, normalArrayView: {}, pbrSampler: {} }, boneTexView: {},
    vsmPhysicalPoolView: () => vsmPass.physicalPoolView, vsmPageTableView: () => vsmPass.pageTableView, vsmClipmapMetaView: () => vsmPass.clipmapMetaView,
  });
  const mockEnc = {
    clearBuffer() {}, copyBufferToBuffer() {}, copyTextureToTexture() { illegalCopyCalls += 1; },
    beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {}, end() {} }),
    beginRenderPass: (desc) => {
      const isStatic = desc.depthStencilAttachment?.view === vsmPass.staticPoolView;
      if (isStatic) staticPasses += 1;
      return { setViewport() {}, setScissorRect() {}, setPipeline() {}, setBindGroup() {}, draw() { if (!isStatic) dynRestoreDraws += 1; }, drawIndirect() {}, end() {} };
    },
  };
  const resolveViews = { hwVisView: {}, swVisBuf: {}, hdrStorageView: {}, ssAoContactView: {}, lightsTexView: {}, tileLightView: {}, csmMinMipView: {}, ssShadowView: {} };
  const invVp = new Float32Array(16); invVp[0] = invVp[5] = invVp[10] = invVp[15] = 1;

  // 默认 atlas_adaptive 零 VSM 大池驻留；4 轮 atlas_adaptive ↔ vsm_virtual 严格 +0/+0
  const baseCounts = getCounts();
  assert.equal(vsmPass.isEnabled, false);
  for (let r = 0; r < 4; r += 1) {
    vsmPass.setEnabled(true);
    vsmPass.encode(mockEnc, { width: 1280, height: 720, invVp16: invVp, mergedDepthView: {}, camPos3: [0, 5, 10], camForward3: [0, 0, -1], instanceCount: 32 });
    tileResolve.encode(mockEnc, 64, 64, resolveViews);
    vsmPass.setEnabled(false);
    assert.equal(getCounts().aliveTex, baseCounts.aliveTex); assert.equal(getCounts().aliveBuf, baseCounts.aliveBuf);
  }

  // 进入 VSM 稳态 + 动静页隔离 + 稳态 0 createBindGroup/帧
  vsmPass.setEnabled(true); vsmPass.setDebugOverlay(true);
  const depthV = {};
  vsmPass.encode(mockEnc, { width: 1280, height: 720, invVp16: invVp, mergedDepthView: depthV, camPos3: [0, 5, 10], camForward3: [0, 0, -1], instanceCount: 32 });
  vsmPass.encode(mockEnc, { width: 1280, height: 720, invVp16: invVp, mergedDepthView: depthV, camPos3: [0, 5, 10], camForward3: [0, 0, -1], instanceCount: 32 });
  tileResolve.encode(mockEnc, 64, 64, resolveViews);
  const bgSteady = getCounts().createBg, staticAfterWarmup = staticPasses;

  const stIdle = vsmPass.encode(mockEnc, { width: 1280, height: 720, invVp16: invVp, mergedDepthView: depthV, camPos3: [0, 5, 10], camForward3: [0, 0, -1], instanceCount: 32 });
  tileResolve.encode(mockEnc, 64, 64, resolveViews);
  assert.equal(stIdle.renderedPages, 0); assert.equal(vsmPass.getStats().cacheHitRatePct, 100);
  assert.equal(getCounts().createBg, bgSteady, 'VSM 稳态必须严格 0 createBindGroup/帧');

  // 放入位于已缓存静态页 (0, 1.25, -2) 处的动态体并小幅摆动：仅极少数命中页走静态深度恢复+动态叠加，其余保持静态缓存命中且 0 静态重绘！
  for (let f = 0; f < 5; f += 1) {
    vsmPass.setDynamicCasters([{ id: 'dyn_knight', position: [Math.sin(f * 0.4) * 0.25, 1.25, -2], radius: 0.45 }]);
    vsmPass.encode(mockEnc, { width: 1280, height: 720, invVp16: invVp, mergedDepthView: depthV, camPos3: [0, 5, 10], camForward3: [0, 0, -1], instanceCount: 32, onDynamicShadowRaster: () => { dynOverlayCalls += 1; } });
  }
  const stDyn = vsmPass.getStats();
  assert.equal(staticPasses, staticAfterWarmup, '动态体移动期间已缓存静态基页重绘必须严格为 0');
  assert.ok(stDyn.dynamicDirtyPages >= 1 && stDyn.dynamicDirtyPages < stDyn.requestedPagesThisFrame * 0.25, `仅少数页标脏: ${stDyn.dynamicDirtyPages}/${stDyn.requestedPagesThisFrame}`);
  assert.ok(stDyn.cacheHitRatePct >= 80, `其余页保持静态缓存命中: ${stDyn.cacheHitRatePct}%`);
  assert.ok(dynRestoreDraws > 0 && dynOverlayCalls > 0 && illegalCopyCalls === 0);
  assert.equal(getCounts().createBg, bgSteady, '动态移动帧依然严格 0 createBindGroup');
  for (const k of ['enabled', 'virtualResolution', 'pageSize', 'physicalPoolResolution', 'totalPhysicalPages', 'allocatedPages', 'requestedPagesThisFrame', 'renderedPagesThisFrame', 'cacheHitRatePct', 'staticCachedPages', 'dynamicDirtyPages']) {
    assert.ok(k in stDyn, `vsmStats 缺少字段: ${k}`);
  }

  // 4 轮 4096↔2048 物理页池热切 +0 泄漏
  const vsmTexBase = getCounts().aliveTex;
  for (let r = 0; r < 4; r += 1) {
    assert.equal(vsmPass.setPhysicalPoolResolution(2048).effectiveResolution, 2048);
    assert.equal(vsmPass.setPhysicalPoolResolution(4096).effectiveResolution, 4096);
    assert.equal(getCounts().aliveTex, vsmTexBase);
  }

  const resBuf = new ArrayBuffer(1456), resF32 = new Float32Array(resBuf), resU32 = new Uint32Array(resBuf);
  writeVmResolveUniforms({
    device, resolveUniformGpu: {}, resolveBuf: resBuf, resolveF32: resF32, resolveU32: resU32, effVp: invVp, csmMats: null,
    csm: { lastHalfExtents: [30, 100, 300], lastZSpans: [120, 400, 800], shadowMapSize: 1024, splits: [52, 165, 440] },
    rtW: 1280, rtH: 720, curViewMode: 0, csmEnabled: true, curShadowFilter: 2, camPos3: [0, 5, 10], curFog: 0.002,
    curSunDir: [0.5, 0.7, 0.5], curSunInt: 3.1, sunColor: [1, 0.93, 0.8], curPcfRad: 1.15, curTimeSec: 1.0,
    ssShadowEnabled: true, curPcssSoftness: 1, curPcssMaxPen: 6, camFwdScratch: [0, 0, -1], orthoFlag: false,
    vsmEnabled: true, vsmDebugOverlay: true, vsmPoolPagesPerSide: 32,
  });
  assert.deepEqual([resF32[143], resF32[147], resF32[151]], [1, 1, 32]);
  const sSnap = buildVmRendererStats({
    lastPhase1Visible: 0, lastPhase2Recovered: 0, lastSwClusters: 0, lastImpostors: 0, lastTaskTiles: 0, lastInFrustumInsts: 0,
    lastVisibleChunks: 0, lastChunkHiZCulled: 0, lastInstSurviving: 0, lastInstHiZCulled: 0, lastDagTestedClusters: 0, lastOverflowFlags: 0,
    lastRenderedHwTris: 0, lastRenderedSwTris: 0, avgInstLod0Tris: 100, pbrTexArrays: { size: 256, layerCount: 8, mipLevels: 1, compressed: false },
    gtaoPass: { isEnabled: false }, useAlphaTestVis: false, skinning: { clipFrameCount: 0 }, tileLightCuller: { activeLightCount: 0 }, waterPass: { isEnabled: false },
    supportsSubgroups: false, autoDrsEnabled: false, budgetGovernor: { getDrsScale: () => 1, getMultiplier: () => 1 }, dynamicPool: { getStats: () => ({}) },
    pagedMeta: { meshRanges: [] }, chunkData: { chunkCount: 0, mode: 'explicit', instanceCount: 0 }, totalPairs: 0, hiZEnabled: false, hiZ: null,
    csmEnabled: true, csm: { lastRenderedCascades: 0, isTimeSlicingEnabled: true, isStaticCacheEnabled: true, staticCacheHitRate: 0 },
    additionalShadowPass: null, shadowMode: VSM_SHADOW_MODES.VSM_VIRTUAL, vsmPass, impostorPass: { octGrid: 8 }, csmMinMipPass: { isEnabled: true }, ssShadowPass: { isEnabled: true, isHalfRes: false, isBilateralBlur: true },
    curPcssSoftness: 1, curShadowFilter: 2, sourceSceneLod0Tris: 0, curErrorPx: 1, inFlightFrames: 0, maxInFlight: 2, completedGpuFrames: 1,
    generatedGpuFrames: 0, curTsrMode: 'native', curFrameGen: false, rtPool: { rtWidth: 1280, rtHeight: 720, outWidth: 1280, outHeight: 720, rtGeneration: 1 },
    lastGpuLatencyMs: 1, backpressureSkips: 0, tsProf: { getStats: () => ({ supported: false }) }, pagePool: { getStats: () => ({}) }, deviceLost: false,
  });
  assert.equal(sSnap.shadowMode, 'vsm_virtual'); assert.equal(sSnap.vsmStats.virtualResolution, 16384);

  const rg = createVirtualMeshRenderGraph({ backend: 'webgpu', device }), noop = () => {};
  registerDefaultVirtualMeshPasses(rg, {
    dynSlotCount: 0, explicitInstCount: 1, instanceGpu: {}, visibleDrawsGpu: {}, maxVisDraws: 16, maxSwDraws: 16,
    clusterBvh: { encodeResetRootQueue: noop, encodeTraverse: noop }, chunkCull: { encodePasses: noop }, cullPipeline: mockPipe, tileDispatchGpu: {}, visPipeline: mockPipe, visBindGroupA: {}, visBindGroupB: {},
    pagePool: { cullFeedbackGpu: {}, recordFeedbackCopy: () => false }, offsets: { PHASE1_DRAW: 0, SW_DISPATCH: 0, PHASE2_DISPATCH: 0, HEADER_BYTES: 0, IMPOSTOR_DRAW: 0 },
    swRaster: { encodeDepth: noop, encodeVis: noop, getSwDepthBuffer: () => ({}), getSwVisBuffer: () => ({}) }, hiZ: null, phase2Pipeline: mockPipe, indirectArgsBGpu: {},
    csm: fakeCsm, additionalShadowPass: null, vsmPass, csmMinMipPass: { isEnabled: true, encode: noop, getOutputView: () => ({}) },
    ssShadowPass: { isEnabled: true, encode: noop, getWhiteView: () => ({}) }, tileLightCuller: { activeLightCount: 0, encode: noop, lightsTexView: {}, tileLightView: {} },
    gtaoPass: { isEnabled: false, getWhiteView: () => ({}) }, readbackGpu: {}, tileResolve: { encode: noop },
    hdrGammaBlit: { resetPingPong: noop, getHdrView: () => ({}), getHdrTexture: () => ({}), encodeHdrToGamma: noop, encodeBlitToBackbuffer: noop },
    impostorPass: { encode: noop }, waterPass: { isEnabled: false }, tsrPass: { encode: noop }, ctx: { getCurrentTexture: () => ({ createView: () => ({}) }) },
  });
  rg.execute(mockEnc, { rtW: 64, rtH: 64, visView: {}, depthView: {}, mergedDepthView: depthV, effVp: invVp, invEffVp: invVp, camPos3: [0, 5, 10], camFwdScratch: [0, 0, -1], curSunDir: [0.5, 0.7, 0.5], csmEnabled: true, vsmEnabled: true, uploadResolveUniforms: noop, onFinalHdr: noop, presentToBackbuffer: false });
  const passMap = Object.fromEntries(rg.getPassSummary().map((p) => [p.name, p.runCount]));
  assert.equal(passMap.l5_vsm_shadow_pass, 1); assert.equal(passMap.l4_csm_shadow, 0); assert.equal(passMap.l5_ss_shadow_mask, 0);
  rg.dispose(); tileResolve.dispose(); vsmPass.dispose();
  assert.equal(getCounts().aliveTex, 0); assert.equal(getCounts().aliveBuf, 0);
});

test('D172-04: WGSL 8/8 StorageBuffer 铁律 + 3×ftEvalPbr1DirectLight + 全文件行预算与 L0 纪律门禁', () => {
  assert.equal((WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.match(/var<storage,/g) || []).length, 8);
  assert.equal((WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.match(/ftEvalPbr1DirectLight\(/g) || []).length, 3);
  for (const sym of ['vsmPhysicalPoolTex', 'vsmPageTableTex', 'vsmClipmapMetaTex', 'ftSampleVsmVirtualShadow', 'ftApplyVsmDebugOverlay']) {
    assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes(sym), `缺少 ${sym}`);
  }
  assert.ok(WGSL_VSM_PAGE_REQUEST_COMPUTE.includes('atomicOr(&requestBitmask'));
  assert.ok(WGSL_VSM_PAGE_CLEAR_VERT.includes('var p = array<vec2<f32>, 3>'));
  assert.ok(WGSL_VSM_PAGE_COPY_SHADER.includes('@builtin(frag_depth)'));
  assert.ok(WGSL_VSM_SHADOW_SAMPLER_HELPER.includes('fn ftSampleVsmVirtualShadow'));

  const budgets = [
    ['foundation/virtual-mesh/FtVirtualShadowMapAllocator.js', 280], ['foundation/virtual-mesh/FtVirtualShadowMapWgsl.js', 260],
    ['foundation/virtual-mesh/WebGpuVirtualShadowMapPass.js', 360], ['foundation/virtual-mesh/WebGpuTileMaterialResolve.js', 450],
    ['foundation/virtual-mesh/VirtualMeshRenderGraph.js', 350], ['foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js', 450],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js', 420], ['tests/Decision172VirtualShadowMapsVsm.test.mjs', 260],
  ];
  const driveRe = new RegExp('(?:^|[\\s(\'"`])[A-Za-z]:[\\\\/]'), htmlRe = new RegExp('\\.inner' + 'HTML\\b');
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= cap, `${rel} 行数 ${src.split(/\r?\n/).length} 超出预算 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 含硬编码盘符`);
    const noC = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(htmlRe.test(noC), false, `${rel} 含动态 innerHTML`);
    if (rel.startsWith('foundation/')) assert.equal(/\bfrom\s+['"]three['"]|\bdocument\./.test(noC), false, `${rel} L0 违禁引用 DOM/Three`);
  }
});
