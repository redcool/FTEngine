// Decision169MultiDirShadowsAndAtlas.test.mjs — 决策 #169 Wave 1 专项单测（4 平行光全实时阴影 + 4096² 自适应 2D Shadow Atlas + 5 类 3D 标准原语构建器 · <=260L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SHADOW_ATLAS_SIZE, FALLBACK_SHADOW_ATLAS_SIZE, MAX_SHADOW_ATLAS_TILES,
  selectPrimaryAndAdditionalDirLights, buildTexelSnappedDirOrthoMatrix, verifyShadowAtlasNoOverlap,
  allocateAdaptiveShadowAtlasTiles, WGSL_SHADOW_ATLAS_TILE_CLEAR_VERT, WGSL_SHADOW_ATLAS_SAMPLER_HELPER,
  buildPerspectiveLightViewProj, buildDualParaboloidLightMatrix, computeDualSpotAxes,
  createWebGpuAdditionalLightShadowPass, createWebGpuTileLightCuller,
  WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE, WGSL_UNIFIED_HYBRID_SHADER,
  FT_PRIMITIVE_TYPES, buildPrimitiveMesh,
} from '../foundation/virtual-mesh/index.js';
import { packAdditionalDirLightsToFloat32, writeVmResolveUniforms, buildVmRendererStats } from '../foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.GPUBufferUsage ??= { UNIFORM: 64, STORAGE: 128, INDIRECT: 256, COPY_DST: 8, COPY_SRC: 4 };
globalThis.GPUTextureUsage ??= { TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16, COPY_DST: 2 };

test('D169-01: 4096² 自适应 Atlas 无重叠分配 3 辅助平行光 + 24~48 局部阴影灯 + 2048² 降级 + 主太阳智能/手动指定', () => {
  assert.equal(DEFAULT_SHADOW_ATLAS_SIZE, 4096);
  assert.equal(FALLBACK_SHADOW_ATLAS_SIZE, 2048);
  assert.equal(MAX_SHADOW_ATLAS_TILES, 64);

  const allDirs = [
    { id: 'dir_fill', enabled: true, direction: [-0.6, 0.7, 0.4], color: [0.6, 0.8, 1], intensity: 1.4 },
    { id: 'dir_disabled', enabled: false, direction: [0, 1, 0], color: [1, 1, 1], intensity: 99.0 },
    { id: 'dir_sun', enabled: true, direction: [0.5, 0.8, 0.3], color: [1, 0.94, 0.82], intensity: 3.6 },
    { id: 'dir_rim', enabled: true, direction: [0.3, 0.5, -0.8], color: [1, 0.7, 0.4], intensity: 1.8 },
    { id: 'dir_bounce', enabled: true, direction: [-0.2, 0.9, -0.3], color: [0.8, 0.9, 1], intensity: 0.9 },
  ];
  const autoSel = selectPrimaryAndAdditionalDirLights(allDirs);
  assert.equal(autoSel.primary.id, 'dir_sun', '默认应自动选最亮启用平行光作为主太阳');
  assert.equal(autoSel.additional.length, 3, '应保留最多 3 盏辅助平行光（合计 4 盏）');
  const manSel = selectPrimaryAndAdditionalDirLights(allDirs, { manualPrimaryId: 'dir_rim' });
  assert.equal(manSel.primary.id, 'dir_rim', '手动指定主太阳 ID 必须立即生效');
  assert.ok(manSel.additional.length === 3 && manSel.additional.some((L) => L.id === 'dir_sun'));

  const local24 = [];
  for (let i = 0; i < 12; i += 1) local24.push({ id: `sp_${i}`, type: 'spot', enabled: true, castShadow: true, x: (i - 6) * 6, y: 9, z: (i % 4) * 8, radius: 24, intensity: 14, direction: [0, -1, 0], outerAngleDeg: 55 });
  for (let i = 0; i < 12; i += 1) local24.push({ id: `pt_${i}`, type: 'point', enabled: true, castShadow: true, x: (i - 6) * 7, y: 6, z: -12 - (i % 3) * 9, radius: 20, intensity: 12 });
  const plan = allocateAdaptiveShadowAtlasTiles({
    additionalDirLights: autoSel.additional, localLights: local24, camPos3: [0, 4, 0], camForward3: [0, 0, -1],
    atlasSize: 4096, buildSpotVp: buildPerspectiveLightViewProj, buildDpMat: buildDualParaboloidLightMatrix, computeDualAxes: computeDualSpotAxes,
  });
  assert.equal(plan.atlasSize, 4096);
  assert.equal(plan.dirShadowCount, 3);
  assert.equal(plan.localShadowCount, 24);
  assert.equal(plan.usedTiles, 39, '3 辅助平行光 + 12 聚光 + 12×2 点光 = 39 瓦片');
  assert.deepEqual([...plan.dirTileIndices], [0, 1, 2]);
  assert.equal(plan.tiles[0].size, 1024);
  assert.equal(verifyShadowAtlasNoOverlap(plan.tiles, 4096), 0, '4096² Atlas 瓦片严禁任何像素重叠或越界');

  const spot48 = Array.from({ length: 48 }, (_, i) => ({
    id: `s48_${i}`, type: 'spot', enabled: true, castShadow: true,
    x: (i % 8) * 10 - 35, y: 8, z: Math.floor(i / 8) * 10 - 25, radius: 22, intensity: 12, direction: [0, -1, 0], outerAngleDeg: 50,
  }));
  const plan48 = allocateAdaptiveShadowAtlasTiles({
    additionalDirLights: autoSel.additional, localLights: spot48, camPos3: [0, 4, 0],
    atlasSize: 4096, buildSpotVp: buildPerspectiveLightViewProj, buildDpMat: buildDualParaboloidLightMatrix, computeDualAxes: computeDualSpotAxes,
  });
  assert.ok(plan48.localShadowCount >= 32, `高密应支持 >=32 盏局部光阴影，实际=${plan48.localShadowCount}`);
  assert.equal(verifyShadowAtlasNoOverlap(plan48.tiles, 4096), 0);

  const plan2k = allocateAdaptiveShadowAtlasTiles({
    additionalDirLights: autoSel.additional, localLights: local24.slice(0, 10), camPos3: [0, 4, 0],
    atlasSize: 2048, buildSpotVp: buildPerspectiveLightViewProj, buildDpMat: buildDualParaboloidLightMatrix, computeDualAxes: computeDualSpotAxes,
  });
  assert.equal(plan2k.atlasSize, 2048);
  assert.ok(plan2k.usedTiles >= 10 && verifyShadowAtlasNoOverlap(plan2k.tiles, 2048) === 0);
});

test('D169-02: 4 盏平行光全部实时阴影 + 子瓦片脏缓存 0 误清 + 稳态 0 BindGroup + Uniform/WGSL 与 getStats 契约', () => {
  const ortho = buildTexelSnappedDirOrthoMatrix([10, 5, -8], [0, 0, -1], [0.5, 0.7, 0.5], 72, 1024);
  assert.ok(ortho.vp16.length === 16 && ortho.planes24.length === 24 && ortho.vp16.every(Number.isFinite));

  const { data: dirF32 } = packAdditionalDirLightsToFloat32([
    { enabled: true, direction: [1, 2, 0], color: [0.5, 0.7, 1.0], intensity: 1.5 },
    { enabled: true, direction: [-1, 2, 1], color: [1.0, 0.8, 0.4], intensity: 1.2 },
    { enabled: true, direction: [0, 1, -1], color: [0.6, 1.0, 0.7], intensity: 0.9 },
  ]);
  const resolveBuf = new ArrayBuffer(1456), resolveF32 = new Float32Array(resolveBuf), resolveU32 = new Uint32Array(resolveBuf);
  let writtenBytes = 0;
  writeVmResolveUniforms({
    device: { queue: { writeBuffer(_g, _o, ab) { writtenBytes = ab.byteLength; } } },
    resolveUniformGpu: {}, resolveBuf, resolveF32, resolveU32, effVp: new Float32Array(16), csmMats: null,
    csm: { lastHalfExtents: [30, 100, 300], lastZSpans: [120, 400, 800], shadowMapSize: 1024, splits: [52, 165, 440] },
    rtW: 1280, rtH: 720, curViewMode: 0, csmEnabled: true, curShadowFilter: 2, camPos3: [0, 5, 10], curFog: 0.002,
    curSunDir: [0.5, 0.7, 0.5], curSunInt: 3.1, sunColor: [1, 0.93, 0.8], curPcfRad: 1.15, curTimeSec: 1.0,
    ssShadowEnabled: true, curPcssSoftness: 1.0, curPcssMaxPen: 6.0, camFwdScratch: [0, 0, -1], orthoFlag: false,
    addDirLights: dirF32, addDirShadowTiles: new Int32Array([0, 1, 2]),
  });
  assert.equal(writtenBytes, 1456);
  assert.deepEqual([resolveF32[355], resolveF32[359], resolveF32[363]], [1.0, 2.0, 3.0]);

  const createdTextures = [], passOps = [];
  let createBgCount = 0;
  const mockDevice = {
    limits: { maxTextureDimension2D: 4096 },
    createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }), createBuffer: (d) => ({ size: d.size, destroy() {} }),
    createTexture: (d) => { createdTextures.push(d); return { createView: () => ({}), destroy() {} }; },
    createBindGroup: () => { createBgCount += 1; return {}; }, queue: { writeBuffer() {}, writeTexture() {} },
  };
  const mockEnc = {
    beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {}, end() {} }),
    beginRenderPass: (desc) => {
      const rec = { loadOp: desc.depthStencilAttachment?.depthLoadOp, viewport: null, scissor: null, clearDraws: 0 };
      passOps.push(rec);
      return { setViewport(x, y, w, h) { rec.viewport = [x, y, w, h]; }, setScissorRect(x, y, w, h) { rec.scissor = [x, y, w, h]; }, setPipeline() {}, setBindGroup() {}, draw() { rec.clearDraws += 1; }, drawIndirect() {}, end() {} };
    },
  };
  const culler = createWebGpuTileLightCuller({ device: mockDevice });
  const locals = [
    { id: 'sp1', type: 'spot', enabled: true, castShadow: true, x: 2, y: 6, z: 1, radius: 26, intensity: 16, direction: [0, -1, 0], outerAngleDeg: 55 },
    { id: 'pt1', type: 'point', enabled: true, castShadow: true, x: -9, y: 6, z: -6, radius: 22, intensity: 14 },
  ];
  culler.setLights(locals);
  const addDirs = [
    { id: 'd2', enabled: true, direction: [-0.5, 0.8, 0.3], color: [0.5, 0.7, 1], intensity: 1.4 },
    { id: 'd3', enabled: true, direction: [0.2, 0.6, -0.7], color: [1, 0.7, 0.4], intensity: 1.1 },
    { id: 'd4', enabled: true, direction: [-0.3, 0.9, -0.3], color: [0.7, 1, 0.8], intensity: 0.9 },
  ];
  const fakeCsm = { shadowMapSize: 1024, shadowCullPipeline: { getBindGroupLayout: () => ({}) }, shadowRenderPipeline: { getBindGroupLayout: () => ({}) } };
  const addPass = createWebGpuAdditionalLightShadowPass({
    device: mockDevice, csm: fakeCsm, instanceCullPipeline: { getBindGroupLayout: () => ({}) },
    meshesGpu: {}, instancesGpu: {}, clustersGpu: {}, verticesGpu: {}, indicesGpu: {}, pageTableGpu: {}, boneTexView: {}, dummyHiZView: {},
  });
  const bgAtInit = createBgCount;
  assert.ok(createdTextures.some((t) => t.format === 'depth32float' && t.size[0] === 4096 && t.size[1] === 4096));
  assert.ok(createdTextures.some((t) => t.format === 'rgba32float' && t.size[0] === 6 && t.size[1] === 64));

  const r1 = addPass.encode(mockEnc, { tileLightCuller: culler, additionalDirLights: addDirs, camPos3: [0, 4, 0], instanceCount: 48 });
  assert.equal(r1.activeSlices, 6); assert.equal(r1.renderedSlices, 6);
  assert.deepEqual([...addPass.dirTileIndices], [0, 1, 2]);
  assert.equal(passOps[0].loadOp, 'clear'); assert.equal(passOps[1].loadOp, 'load'); assert.equal(passOps[1].clearDraws, 1);

  const r2 = addPass.encode(mockEnc, { tileLightCuller: culler, additionalDirLights: addDirs, camPos3: [0, 4, 0], instanceCount: 48 });
  assert.equal(r2.renderedSlices, 0, '静止帧 3 辅助平行光 + 局部光全部命中缓存 0 重绘');

  locals[0] = { ...locals[0], x: 3.2 };
  culler.setLights(locals);
  const r3 = addPass.encode(mockEnc, { tileLightCuller: culler, additionalDirLights: addDirs, camPos3: [0, 4, 0], instanceCount: 48 });
  assert.equal(r3.renderedSlices, 1, '仅重绘移动的 1 盏聚光灯瓦片，其余 5 块保留缓存');
  assert.equal(passOps[passOps.length - 1].loadOp, 'load'); assert.equal(passOps[passOps.length - 1].clearDraws, 1);
  assert.equal(createBgCount, bgAtInit, '稳态 0 createBindGroup/帧');

  const st = addPass.getAtlasStats();
  assert.deepEqual(Object.keys(st).sort(), ['atlasSize', 'dirShadowCount', 'localShadowCount', 'renderedTilesThisFrame', 'staticCacheHitRate', 'totalCapacity', 'usedTiles']);
  assert.equal(st.atlasSize, 4096); assert.equal(st.dirShadowCount, 3); assert.equal(st.localShadowCount, 2); assert.ok(st.staticCacheHitRate > 0.5);

  const vmStats = buildVmRendererStats({
    lastPhase1Visible: 0, lastPhase2Recovered: 0, lastSwClusters: 0, lastImpostors: 0, lastTaskTiles: 0, lastInFrustumInsts: 0,
    lastVisibleChunks: 0, lastChunkHiZCulled: 0, lastInstSurviving: 0, lastInstHiZCulled: 0, lastDagTestedClusters: 0, lastOverflowFlags: 0,
    lastRenderedHwTris: 0, lastRenderedSwTris: 0, avgInstLod0Tris: 100, pbrTexArrays: { size: 256, layerCount: 8, mipLevels: 1, compressed: false },
    gtaoPass: { isEnabled: false }, useAlphaTestVis: false, skinning: { clipFrameCount: 0 }, tileLightCuller: culler, waterPass: { isEnabled: false },
    supportsSubgroups: false, autoDrsEnabled: false, budgetGovernor: { getDrsScale: () => 1, getMultiplier: () => 1 }, dynamicPool: { getStats: () => ({}) },
    pagedMeta: { meshRanges: [] }, chunkData: { chunkCount: 0, mode: 'explicit', instanceCount: 0 }, totalPairs: 0, hiZEnabled: false, hiZ: null,
    csmEnabled: true, csm: { lastRenderedCascades: 1, isTimeSlicingEnabled: true, isStaticCacheEnabled: true, staticCacheHitRate: 0.9 },
    additionalShadowPass: addPass, impostorPass: { octGrid: 8 }, csmMinMipPass: { isEnabled: true }, ssShadowPass: { isEnabled: true, isHalfRes: false, isBilateralBlur: true },
    curPcssSoftness: 1, curShadowFilter: 2, sourceSceneLod0Tris: 0, curErrorPx: 1, inFlightFrames: 0, maxInFlight: 2, completedGpuFrames: 1,
    generatedGpuFrames: 0, curTsrMode: 'native', curFrameGen: false, rtPool: { rtWidth: 1280, rtHeight: 720, outWidth: 1280, outHeight: 720, rtGeneration: 1 },
    lastGpuLatencyMs: 1, backpressureSkips: 0, tsProf: { getStats: () => ({ supported: false }) }, pagePool: { getStats: () => ({}) }, deviceLost: false,
  });
  assert.equal(vmStats.shadowAtlasStats.atlasSize, 4096); assert.equal(vmStats.shadowAtlasStats.dirShadowCount, 3);

  const lowPass = createWebGpuAdditionalLightShadowPass({
    device: { ...mockDevice, limits: { maxTextureDimension2D: 2048 } }, csm: fakeCsm, instanceCullPipeline: { getBindGroupLayout: () => ({}) },
    meshesGpu: {}, instancesGpu: {}, clustersGpu: {}, verticesGpu: {}, indicesGpu: {}, pageTableGpu: {}, boneTexView: {}, dummyHiZView: {},
  });
  assert.equal(lowPass.getAtlasStats().atlasSize, 2048);
  lowPass.dispose(); addPass.dispose(); culler.dispose();

  assert.ok(WGSL_SHADOW_ATLAS_TILE_CLEAR_VERT.includes('var p = array<vec2<f32>, 3>'));
  assert.ok(WGSL_SHADOW_ATLAS_SAMPLER_HELPER.includes('fn ftSampleAtlasShadowTile4Tap'));
  for (const wgsl of [WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE, WGSL_UNIFIED_HYBRID_SHADER]) {
    assert.ok(wgsl.includes('shadowAtlasTex') && wgsl.includes('shadowMetaTex') && wgsl.includes('ftSampleAtlasShadowTile4Tap('));
  }
  assert.equal((WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.match(/var<storage,/g) || []).length, 8);
  assert.equal((WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.match(/ftEvalPbr1DirectLight\(/g) || []).length, 3);
});

test('D169-03: FtPrimitiveMeshBuilder 5 类标准 3D 原语（cube/sphere/capsule/cylinder/plane）法线单位长、UV 与非退化三角形 100% 合法', () => {
  assert.deepEqual([...FT_PRIMITIVE_TYPES], ['cube', 'sphere', 'capsule', 'cylinder', 'plane']);
  for (const type of FT_PRIMITIVE_TYPES) {
    const m = buildPrimitiveMesh(type);
    assert.equal(m.type, type);
    assert.ok(m.vertexCount >= 4 && m.triangleCount >= 2);
    assert.equal(m.positions.length, m.vertexCount * 3); assert.equal(m.normals.length, m.vertexCount * 3);
    assert.equal(m.uvs.length, m.vertexCount * 2); assert.equal(m.indices.length, m.triangleCount * 3);
    for (let i = 0; i < m.vertexCount; i += 1) {
      const len = Math.hypot(m.normals[i * 3], m.normals[i * 3 + 1], m.normals[i * 3 + 2]);
      assert.ok(Math.abs(len - 1.0) < 1e-4, `${type} 顶点 #${i} 法线未单位化: ${len}`);
      assert.ok(m.uvs[i * 2] >= -1e-5 && m.uvs[i * 2] <= 1.00001 && m.uvs[i * 2 + 1] >= -1e-5 && m.uvs[i * 2 + 1] <= 1.00001);
    }
    for (let t = 0; t < m.triangleCount; t += 1) {
      const i0 = m.indices[t * 3], i1 = m.indices[t * 3 + 1], i2 = m.indices[t * 3 + 2];
      assert.ok(i0 < m.vertexCount && i1 < m.vertexCount && i2 < m.vertexCount);
      const ax = m.positions[i1 * 3] - m.positions[i0 * 3], ay = m.positions[i1 * 3 + 1] - m.positions[i0 * 3 + 1], az = m.positions[i1 * 3 + 2] - m.positions[i0 * 3 + 2];
      const bx = m.positions[i2 * 3] - m.positions[i0 * 3], by = m.positions[i2 * 3 + 1] - m.positions[i0 * 3 + 1], bz = m.positions[i2 * 3 + 2] - m.positions[i0 * 3 + 2];
      const area = 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
      assert.ok(Number.isFinite(area) && area > 1e-6, `${type} 三角形 #${t} 退化: area=${area}`);
    }
    assert.ok(m.bounds.radius > 0 && m.bounds.min.every((v, k) => Number.isFinite(v) && v <= m.bounds.max[k]));
  }
});

test('D169-04: 全新增/改动文件行预算与 L0 零 DOM/Three、0 空 catch、0 盘符、0 动态 HTML 门禁', () => {
  const budgets = [
    ['foundation/virtual-mesh/FtShadowAtlasAllocator.js', 200], ['foundation/virtual-mesh/FtShadowAtlasWgsl.js', 120],
    ['foundation/virtual-mesh/FtPrimitiveMeshBuilder.js', 220], ['foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js', 360],
    ['foundation/virtual-mesh/WebGpuTileMaterialResolve.js', 450], ['foundation/virtual-mesh/VirtualMeshRenderGraph.js', 350],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js', 450], ['foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js', 420],
    ['foundation/virtual-mesh/WebGpuUnifiedHybridShaders.js', 240], ['foundation/virtual-mesh/WebGpuUnifiedHybridPass.js', 380],
    ['tests/Decision169MultiDirShadowsAndAtlas.test.mjs', 260],
  ];
  const driveRe = new RegExp('(?:^|[\\s(\'"`])[A-Za-z]:[\\\\/]'), htmlRe = new RegExp('\\.inner' + 'HTML\\b');
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出预算 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 含硬编码盘符`);
    const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(htmlRe.test(noComments), false, `${rel} 含动态 innerHTML`);
    if (rel.startsWith('foundation/')) assert.equal(/\bfrom\s+['"]three['"]|\bdocument\./.test(noComments), false, `${rel} L0 违禁引用 DOM/Three`);
  }
});
