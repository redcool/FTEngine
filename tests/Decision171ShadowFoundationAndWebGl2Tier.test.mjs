// Decision171ShadowFoundationAndWebGl2Tier.test.mjs — 决策 #171 Wave 1A 基础阴影封顶专项单测（WebGPU 4K/2K 自适应与真动静分离 + WebGL2 退化 1 级联与 8 局部切片 · <=260L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_SHADOW_TIER_POLICY,
  MAX_WEBGL2_LOCAL_SHADOW_SLICES,
  resolveAdaptiveShadowAtlasResolution,
  getShadowTierSpec,
  selectWebGl2LocalShadowLights,
  testCasterIntersectsShadowTile,
  createFtShadowStaticDynamicCache,
  allocateAdaptiveShadowAtlasTiles,
  verifyShadowAtlasNoOverlap,
  buildPerspectiveLightViewProj,
  buildDualParaboloidLightMatrix,
  computeDualSpotAxes,
  createWebGpuAdditionalLightShadowPass,
  createWebGpuTileLightCuller,
  createWebGpuTileMaterialResolve,
} from '../foundation/virtual-mesh/index.js';
import {
  createEventDrivenCsmShadowSystem,
  mountCsmShadowsToThree,
  createThreeAdditionalLightShadowAtlas,
} from '../rendering/shadows/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.GPUBufferUsage ??= { UNIFORM: 64, STORAGE: 128, INDIRECT: 256, COPY_DST: 8, COPY_SRC: 4 };
globalThis.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };

function makeTrackedMockDevice(maxTex2D = 8192) {
  let aliveTex = 0, aliveBuf = 0, createBg = 0;
  const mockPipe = { getBindGroupLayout: () => ({}) };
  const device = {
    limits: { maxTextureDimension2D: maxTex2D },
    createShaderModule: () => ({}),
    createComputePipeline: () => mockPipe,
    createRenderPipeline: () => mockPipe,
    createBuffer: (d) => { aliveBuf += 1; return { size: d.size, destroy: () => { aliveBuf -= 1; } }; },
    createTexture: (d) => { aliveTex += 1; return { size: d.size, format: d.format, createView: () => ({ texSize: d.size[0] }), destroy: () => { aliveTex -= 1; } }; },
    createBindGroup: () => { createBg += 1; return {}; },
    queue: { writeBuffer() {}, writeTexture() {} },
  };
  return { device, mockPipe, getCounts: () => ({ aliveTex, aliveBuf, createBg }) };
}

test('D171-01: WebGPU 4K/2K 可配置 + 2K 硬件上限自适应 (512/256/128 瓦片零重叠) + 4 轮热切换 +0/+0 与稳态 0-BindGroup', () => {
  const rAuto4k = resolveAdaptiveShadowAtlasResolution('auto', 8192);
  assert.equal(rAuto4k.effectiveResolution, 4096); assert.equal(rAuto4k.autoAdapted, false);
  const r2kReq = resolveAdaptiveShadowAtlasResolution(2048, 8192);
  assert.equal(r2kReq.requestedResolution, 2048); assert.equal(r2kReq.effectiveResolution, 2048);
  const rLowHw = resolveAdaptiveShadowAtlasResolution(4096, 2048);
  assert.equal(rLowHw.effectiveResolution, 2048); assert.equal(rLowHw.autoAdapted, true); assert.equal(rLowHw.minTileSize, 128);

  // 2048² 硬件上限下：3 辅助平行光 + 24 局部光（12 聚光 + 12 点光 = 39 瓦片）按比例降档 512/256/128 仍严格 0 重叠
  const dirs3 = [0, 1, 2].map((i) => ({ id: `d${i}`, enabled: true, direction: [i - 1, 1, 0.4], intensity: 1.2 }));
  const local24 = Array.from({ length: 24 }, (_, i) => ({
    id: `l${i}`, type: i < 12 ? 'spot' : 'point', enabled: true, castShadow: true,
    x: (i - 12) * 5, y: 7, z: (i % 4) * 6, radius: 20, intensity: 12, direction: [0, -1, 0], outerAngleDeg: 55,
  }));
  const plan2k = allocateAdaptiveShadowAtlasTiles({
    additionalDirLights: dirs3, localLights: local24, camPos3: [0, 3, 0], atlasSize: 2048,
    buildSpotVp: buildPerspectiveLightViewProj, buildDpMat: buildDualParaboloidLightMatrix, computeDualAxes: computeDualSpotAxes,
  });
  assert.equal(plan2k.atlasSize, 2048); assert.equal(plan2k.usedTiles, 39);
  assert.equal(verifyShadowAtlasNoOverlap(plan2k.tiles, 2048), 0);

  // 4 轮 4096↔2048 热切换严格 +0/+0 显存泄漏，且 TileResolve 稳态 0-BindGroup
  const { device, mockPipe, getCounts } = makeTrackedMockDevice(8192);
  const fakeCsm = { shadowMapSize: 1024, shadowCullPipeline: mockPipe, shadowRenderPipeline: mockPipe };
  const addPass = createWebGpuAdditionalLightShadowPass({
    device, csm: fakeCsm, instanceCullPipeline: mockPipe,
    meshesGpu: {}, instancesGpu: {}, clustersGpu: {}, verticesGpu: {}, indicesGpu: {}, pageTableGpu: {}, boneTexView: {}, dummyHiZView: {},
  });
  const tileResolve = createWebGpuTileMaterialResolve({
    device, resolveUniformGpu: {}, clusterMetaGpu: {}, instanceGpu: {}, visibleDrawsGpu: {}, vertexPoolGpu: {}, indexPoolGpu: {}, pageTableGpu: {}, materialGpu: {},
    csmArrayView: {}, shadowCmpSampler: {}, pbrTexArrays: { albedoArrayView: {}, ormArrayView: {}, normalArrayView: {}, pbrSampler: {} }, boneTexView: {},
    shadowAtlasView: () => addPass.atlasView, shadowMetaView: addPass.metaView,
  });
  const encStub = { beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }) };
  const views = { hwVisView: {}, swVisBuf: {}, hdrStorageView: {}, ssAoContactView: {}, lightsTexView: {}, tileLightView: {}, csmMinMipView: {}, ssShadowView: {} };
  const initTex = getCounts().aliveTex;
  for (let r = 0; r < 4; r += 1) {
    assert.equal(addPass.setAtlasResolution(2048).effectiveResolution, 2048);
    tileResolve.encode(encStub, 64, 64, views);
    const bgAfter2k = getCounts().createBg;
    tileResolve.encode(encStub, 64, 64, views);
    assert.equal(getCounts().createBg, bgAfter2k, '2048² 稳态 0 createBindGroup');
    assert.equal(addPass.setAtlasResolution(4096).effectiveResolution, 4096);
    tileResolve.encode(encStub, 64, 64, views);
    assert.equal(getCounts().aliveTex, initTex, `第 ${r + 1} 轮 4096↔2048 热切换不得残留旧纹理`);
  }
  tileResolve.dispose(); addPass.dispose();
  assert.equal(getCounts().aliveTex, 0); assert.equal(getCounts().aliveBuf, 0);

  // 硬件仅支持 2048 时请求 4096 自动降至 2048
  const low = makeTrackedMockDevice(2048);
  const lowPass = createWebGpuAdditionalLightShadowPass({
    device: low.device, csm: { shadowMapSize: 1024, shadowCullPipeline: low.mockPipe, shadowRenderPipeline: low.mockPipe }, instanceCullPipeline: low.mockPipe,
    meshesGpu: {}, instancesGpu: {}, clustersGpu: {}, verticesGpu: {}, indicesGpu: {}, pageTableGpu: {}, boneTexView: {}, dummyHiZView: {}, atlasSize: 4096,
  });
  assert.equal(lowPass.getShadowAtlasStats().effectiveResolution, 2048);
  assert.equal(lowPass.getShadowAtlasStats().deviceMaxTex2D, 2048);
  lowPass.dispose();
  assert.equal(low.getCounts().aliveTex, 0);
});

test('D171-02: WebGPU 真正动静分离双缓存（动态体移动 30 帧 staticRedraws 增量 === 0、规范合规 scissored 深度恢复 + 动态叠加 + 0 非法 depth32float 拷贝）', () => {
  const { device, mockPipe, getCounts } = makeTrackedMockDevice(8192);
  let illegalDepthCopyCalls = 0, restorePassDraws = 0, dynDrawCalls = 0, staticRenderPasses = 0;
  const mockEnc = {
    beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {}, end() {} }),
    beginRenderPass: (desc) => {
      const isStatic = desc.depthStencilAttachment?.view === addPass.staticAtlasView;
      if (isStatic) staticRenderPasses += 1;
      return {
        setViewport() {}, setScissorRect() {}, setPipeline() {}, setBindGroup() {},
        draw() { if (!isStatic) restorePassDraws += 1; }, drawIndirect() {}, end() {},
      };
    },
    copyTextureToTexture() { illegalDepthCopyCalls += 1; },
  };
  const culler = createWebGpuTileLightCuller({ device });
  culler.setLights([
    { id: 'sp_stage', type: 'spot', enabled: true, castShadow: true, isStatic: true, x: 0, y: 12, z: 0, radius: 30, intensity: 18, direction: [0, -1, 0], outerAngleDeg: 60 },
    { id: 'pt_far', type: 'point', enabled: true, castShadow: true, isStatic: true, x: 80, y: 8, z: 80, radius: 18, intensity: 12 },
  ]);
  const addPass = createWebGpuAdditionalLightShadowPass({
    device, csm: { shadowMapSize: 1024, shadowCullPipeline: mockPipe, shadowRenderPipeline: mockPipe }, instanceCullPipeline: mockPipe,
    meshesGpu: {}, instancesGpu: {}, clustersGpu: {}, verticesGpu: {}, indicesGpu: {}, pageTableGpu: {}, boneTexView: {}, dummyHiZView: {},
  });
  const bgAtInit = getCounts().createBg;

  // Frame 1：首次烘焙 3 个静态瓦片（聚光 1 + 远点光 2）
  addPass.setDynamicShadowCasters([{ id: 'hero_mover', position: [0, 2, 0], radius: 1.5 }]);
  addPass.encode(mockEnc, { tileLightCuller: culler, camPos3: [0, 5, 10], instanceCount: 32, onDynamicShadowRaster: () => { dynDrawCalls += 1; } });
  const afterBake = addPass.getShadowAtlasStats();
  assert.equal(afterBake.staticRedraws, 3);
  const bakedStaticPasses = staticRenderPasses;

  // Frames 2..31（连续 30 帧移动动态体）：仅聚光瓦片走 copyTextureToTexture + 动态增量绘；staticRedraws 严格 +0，远点光 0 拷贝 0 绘制！
  for (let f = 1; f <= 30; f += 1) {
    addPass.setDynamicShadowCasters([{ id: 'hero_mover', position: [Math.sin(f * 0.2) * 2.5, 2, Math.cos(f * 0.2) * 2.5], radius: 1.5 }]);
    addPass.encode(mockEnc, { tileLightCuller: culler, camPos3: [0, 5, 10], instanceCount: 32, onDynamicShadowRaster: () => { dynDrawCalls += 1; } });
  }
  const st30 = addPass.getShadowAtlasStats();
  assert.equal(st30.staticRedraws, afterBake.staticRedraws, '动态体移动 30 帧期间静态重绘增量必须严格为 0');
  assert.equal(staticRenderPasses, bakedStaticPasses, '静态持久纹理 0 重绘');
  assert.ok(st30.staticCacheHits >= 90, `30 帧 × 3 瓦片均命中静态缓存: ${st30.staticCacheHits}`);
  assert.ok(st30.dynamicOverlayDraws >= 30 && dynDrawCalls >= 30, `动态体须每帧增量叠加: ${st30.dynamicOverlayDraws}`);
  assert.equal(illegalDepthCopyCalls, 0, '严禁对 depth32float 调用局部 copyTextureToTexture');
  assert.ok(restorePassDraws >= 33 && st30.staticTileRestorePasses >= 33, `仅以 scissored RenderPass 恢复脏瓦片静态深度: restore=${restorePassDraws}`);
  assert.equal(getCounts().createBg, bgAtInit, '30 帧动静分离运行期稳态 0 createBindGroup');
  for (const key of ['requestedResolution', 'effectiveResolution', 'deviceMaxTex2D', 'staticDynamicSplitEnabled', 'staticCacheHits', 'staticRedraws', 'dynamicOverlayDraws', 'activeTileCount']) {
    assert.ok(key in st30, `shadowAtlasStats 缺少必填遥测字段: ${key}`);
  }
  // 主动失效静态阴影后才允许重绘静态层
  addPass.invalidateStaticShadows();
  addPass.encode(mockEnc, { tileLightCuller: culler, camPos3: [0, 5, 10], instanceCount: 32 });
  assert.equal(addPass.getShadowAtlasStats().staticRedraws, afterBake.staticRedraws + 3);

  // 独立测试光锥相交判定与纯状态机
  const cache = createFtShadowStaticDynamicCache({ tileCapacity: 8 });
  assert.equal(testCasterIntersectsShadowTile({ x: 0, y: 2, z: 0, radius: 1 }, { isDualParaboloid: true, pos3: [0, 5, 0], dir3: [0, -1, 0], radius: 12 }), true);
  assert.equal(testCasterIntersectsShadowTile({ x: 90, y: 2, z: 90, radius: 1 }, { isDualParaboloid: true, pos3: [0, 5, 0], dir3: [0, -1, 0], radius: 12 }), false);
  assert.equal(cache.isEnabled, true);
  addPass.dispose(); culler.dispose();
});

test('D171-03: 跨后端策略契约 + WebGL2 CSM 实时 3→1→3 退化恢复 + WebGL2 严格 <= 8 局部阴影切片上限', () => {
  assert.equal(FT_SHADOW_TIER_POLICY.webgpu.maxDirectionalLightsWithShadows, 4);
  assert.equal(FT_SHADOW_TIER_POLICY.webgl2.maxDirectionalLightsWithShadows, 1);
  assert.equal(MAX_WEBGL2_LOCAL_SHADOW_SLICES, 8);
  assert.equal(getShadowTierSpec('webgpu', { maxTextureDimension2D: 2048 }).effectiveResolution, 2048);
  assert.equal(getShadowTierSpec('webgl2').maxLocalShadowSlices, 8);

  // 1. EventDrivenCsmShadowSystem 实时 3 -> 1 -> 3 级联退化与恢复
  const csm = createEventDrivenCsmShadowSystem({ cascadeCount: 3 });
  assert.equal(csm.getCsmStats().activeCascadeCount, 3);
  assert.equal(csm.getCsmStats().isDegradedToSingleCascade, false);
  const d1 = csm.setCsmCascadeCount(1);
  assert.equal(d1.activeCascadeCount, 1); assert.equal(d1.isDegradedToSingleCascade, true); assert.equal(d1.cascadeSplits.length, 2);
  assert.equal(csm.getCsmStats().activeCascadeCount, 1); assert.equal(csm.getCsmStats().isDegradedToSingleCascade, true);
  assert.equal(csm.updateFrame({ cameraPos: { x: 0, y: 2, z: 0 } }).refreshedStaticCascades.length, 1);
  csm.setCsmCascadeCount(3);
  assert.equal(csm.getCsmStats().activeCascadeCount, 3); assert.equal(csm.getCsmStats().isDegradedToSingleCascade, false);

  // 2. ThreeCsmShadowMounter 实时 3 -> 1 -> 3 退化：能量守恒且零新建光源
  class MockVec3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; } }
  const mockThree = {
    Vector3: MockVec3,
    Group: class { constructor() { this.children = []; this.userData = {}; this.visible = true; } add(o) { this.children.push(o); } remove(o) { this.children = this.children.filter((x) => x !== o); } },
    DirectionalLight: class { constructor(_c, i) { this.intensity = i; this.visible = true; this.castShadow = true; this.position = new MockVec3(); this.target = { position: new MockVec3(), updateMatrixWorld() {} }; this.shadow = { mapSize: { set() {} }, camera: { updateProjectionMatrix() {} } }; } updateMatrixWorld() {} dispose() {} },
  };
  const scene = new mockThree.Group();
  const rig = mountCsmShadowsToThree({ THREE: mockThree, scene, cascadeCount: 3, intensity: 3.0, shadowFilterMode: 'none' });
  assert.equal(rig.getCsmStats().activeCascadeCount, 3); assert.equal(rig.getCsmStats().activeIntensitySum, 3.0);
  rig.setCsmCascadeCount(1);
  assert.equal(rig.getCsmStats().activeCascadeCount, 1); assert.equal(rig.getCsmStats().isDegradedToSingleCascade, true);
  assert.equal(rig.getCsmStats().activeIntensitySum, 3.0, '退化 1 级联后总光强严格能量守恒');
  assert.equal(rig.lights[0].castShadow, true); assert.equal(rig.lights[1].castShadow, false); assert.equal(rig.lights[2].castShadow, false);
  rig.setCsmCascadeCount(3);
  assert.equal(rig.getCsmStats().activeCascadeCount, 3); assert.equal(rig.lights[2].castShadow, true);
  rig.dispose();

  // 3. WebGL2 ThreeAdditionalLightShadowAtlas 严格 8 切片上限（4 点光=8 / 8 聚光=8 / 2 点+4 聚=8 / 溢出按距离+强度稳选 <=8）
  const testMix = (specs, expSlices, expDropped = 0) => {
    const a = createThreeAdditionalLightShadowAtlas({ maxAtlasResolution: 2048 });
    specs.forEach((s) => a.upsertLight(s));
    const r = a.renderShadowAtlas({ camPos3: [0, 2, 0] });
    assert.equal(r.usedSlices, expSlices); assert.equal(r.droppedShadowLights, expDropped);
    assert.ok(a.getDiagnostics().usedShadowSlices <= 8);
    a.dispose();
  };
  testMix(Array.from({ length: 4 }, (_, i) => ({ id: `p${i}`, type: 'point', x: i * 4, y: 4, z: 0, intensity: 12, castShadow: true })), 8, 0);
  testMix(Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, type: 'spot', x: i * 3, y: 6, z: 0, intensity: 12, castShadow: true })), 8, 0);
  testMix([...Array.from({ length: 2 }, (_, i) => ({ id: `mp${i}`, type: 'point', x: i * 4, y: 4, z: 0, intensity: 12, castShadow: true })), ...Array.from({ length: 4 }, (_, i) => ({ id: `ms${i}`, type: 'spot', x: i * 3, y: 6, z: 4, intensity: 12, castShadow: true }))], 8, 0);
  testMix(Array.from({ length: 6 }, (_, i) => ({ id: `op${i}`, type: 'point', x: i * 10, y: 4, z: 0, intensity: 12, castShadow: true })), 8, 2);
  assert.equal(selectWebGl2LocalShadowLights(Array.from({ length: 12 }, (_, i) => ({ id: `os${i}`, type: 'spot', x: i * 5, y: 4, z: 0, intensity: 10 })), [0, 2, 0]).usedSlices, 8);
});

test('D171-04: 全新增/改动文件行预算、L0 零 DOM/Three、0 空 catch、0 盘符与 0 动态 HTML 门禁', () => {
  const budgets = [
    ['foundation/virtual-mesh/FtShadowTierPolicy.js', 150], ['foundation/virtual-mesh/FtShadowStaticDynamicCache.js', 240],
    ['foundation/virtual-mesh/FtShadowAtlasAllocator.js', 200], ['foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js', 360],
    ['foundation/virtual-mesh/WebGpuTileMaterialResolve.js', 450], ['foundation/virtual-mesh/VirtualMeshRenderGraph.js', 350],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js', 450], ['foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js', 420],
    ['rendering/shadows/EventDrivenCsmShadowSystem.js', 420], ['rendering/shadows/ThreeCsmShadowMounter.js', 340],
    ['rendering/shadows/ThreeAdditionalLightShadowAtlas.js', 330], ['tests/Decision171ShadowFoundationAndWebGl2Tier.test.mjs', 260],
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
