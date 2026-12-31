// Decision160FtWater21CrestFlowKtx2.test.mjs — 决策 #160 FTWater 2.1 单Mesh密网格Cube + Crest FFT/持久白沫 + FlowMap + 烘焙TilingOffset与KTX2压缩分级专项单测（<=300L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildUnifiedWaterCubeGeometryData,
  evaluateUnifiedCubeVertexCpu,
  evaluateSharedWaterSurfaceCpu,
  buildWaterSideVolumeGeometryData,
  WGSL_FTWATER_UNIFIED_CUBE_SHADER,
} from '../foundation/water/index.js';

import {
  CREST_OCEAN_FFT_CASCADES,
  DEFAULT_OCEAN_FFT_CASCADES,
  computeShallowWaterDispersion,
  computeFiniteDiffSharpNormalsCpu,
  createPersistentFoamState,
  stepPersistentFoamCascadeCpu,
  buildJonswapInitialSpectrumCpu,
  evaluateOceanFftCascadeCpu,
  WGSL_OCEAN_PERSISTENT_FOAM_COMPUTE,
  FT_WATER_FLOW_PRESETS,
  evaluateFlowMapDualPhaseCpu,
  evaluateFlowFieldAtWorld,
  buildProceduralFlowMapBuffer,
  GLSL300_FTWATER_FLOWMAP_SNIPPET,
  WGSL_FTWATER_FLOWMAP_SNIPPET,
  FT_WATER_KTX2_TIERS,
  resolveWaterKtx2CompressionProfile,
  computeWaterBakedVramComparison,
  buildSyntheticWaterKtx2Pair,
  transcodeWaterKtx2PairBuffers,
  tryLoadWaterKtx2FromManifest,
  createOceanSequenceWaterSystem,
  createFtWater2DualTrackController,
  THREE_GLSL3_FTWATER2_VERT,
  THREE_GLSL3_FTWATER2_FRAG,
  mountFtWater2ToThree,
} from '../rendering/water/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockThreeTracker() {
  let liveGeo = 0, liveMat = 0, liveTex = 0;
  class BufferAttribute { constructor(a, s) { this.array = a; this.itemSize = s; this.count = a.length / s; } }
  class BufferGeometry { constructor() { liveGeo += 1; this.attributes = {}; this.index = null; this._d = false; } setAttribute(k, a) { this.attributes[k] = a; } setIndex(a) { this.index = a; } dispose() { if (!this._d) { this._d = true; liveGeo -= 1; } } }
  class ShaderMaterial { constructor(o) { liveMat += 1; Object.assign(this, o); this._d = false; } dispose() { if (!this._d) { this._d = true; liveMat -= 1; } } }
  class DataTexture { constructor(d, w, h) { liveTex += 1; this.data = d; this.width = w; this.height = h; this._d = false; } dispose() { if (!this._d) { this._d = true; liveTex -= 1; } } }
  class DataArrayTexture extends DataTexture { constructor(d, w, h, l) { super(d, w, h); this.depth = l; } }
  class Mesh { constructor(g, m) { this.geometry = g; this.material = m; this.visible = true; } }
  return {
    counts: () => ({ liveGeo, liveMat, liveTex }),
    THREE: {
      GLSL3: '300 es', FrontSide: 0, DoubleSide: 2, RGBAFormat: 1023, UnsignedByteType: 1009,
      RepeatWrapping: 1000, ClampToEdgeWrapping: 1001, LinearFilter: 1006, NormalBlending: 1,
      BufferAttribute, BufferGeometry, ShaderMaterial, DataTexture, DataArrayTexture, Mesh,
    },
  };
}

test('D160-C1: 单 Mesh 共享边界顶点密网格 Cube 物理共点 0.000000m 误差 + 1 DC + 4 轮 +0/+0 + 旧导出保兼容', () => {
  assert.equal(typeof buildWaterSideVolumeGeometryData, 'function', '须保留旧版 buildWaterSideVolumeGeometryData 导出');
  const cube = buildUnifiedWaterCubeGeometryData({ minX: -12, maxX: 12, minZ: -10, maxZ: 8, bottomY: -6.0, stepMeters: 1.0, verticalRows: 6 });
  assert.equal(cube.drawCalls, 1);
  assert.ok(cube.sharedPerimeterCount === 2 * (cube.gridCols + cube.gridRows));
  assert.equal(cube.waterMeta.length, cube.vertCount * 2);

  // 1) 验证侧壁顶行三角形直接引用顶面外圈物理顶点索引，且顶/侧波浪求值严格 0.000000m 误差
  const perimSet = new Set(cube.sharedPerimeterIndices);
  let sideTopEdgeRefsToTop = 0;
  const sideIdxStart = cube.topTriCount * 3;
  for (let i = sideIdxStart; i < cube.indices.length; i += 1) {
    const vi = cube.indices[i];
    if (vi < cube.topVertCount) {
      assert.equal(perimSet.has(vi), true, '侧壁引用顶面顶点必属外圈共享边界索引');
      sideTopEdgeRefsToTop += 1;
    }
  }
  assert.equal(sideTopEdgeRefsToTop, cube.sharedPerimeterCount * 3, '每段侧壁顶条必须精确共享顶面外圈索引');

  let maxErr = 0;
  for (const vi of cube.sharedPerimeterIndices) {
    const lx = cube.positions[vi * 3], wallV = cube.positions[vi * 3 + 1], lz = cube.positions[vi * 3 + 2];
    assert.equal(wallV, 1.0);
    assert.equal(cube.waterMeta[vi * 2], 1.0);
    const top = evaluateSharedWaterSurfaceCpu(lx, lz, { timeSeconds: 5.42, waveAmp: 0.92, choppiness: 1.3 });
    const unified = evaluateUnifiedCubeVertexCpu(lx, wallV, lz, { bottomY: -6.0, timeSeconds: 5.42, waveAmp: 0.92, choppiness: 1.3 });
    maxErr = Math.max(maxErr, Math.hypot(top.worldPos[0] - unified.worldPos[0], top.worldPos[1] - unified.worldPos[1], top.worldPos[2] - unified.worldPos[2]));
  }
  assert.equal(maxErr, 0, `共享边界顶点误差须严格 0.000000m，实得 ${maxErr}`);
  assert.ok(WGSL_FTWATER_UNIFIED_CUBE_SHADER.includes('vsUnifiedWaterCube') && THREE_GLSL3_FTWATER2_VERT.includes('uUnifiedCubeMode'));

  // 2) FtWater2ThreeMounter 启用 unifiedCube 时严格 1 Mesh / 1 DC，切换开放大洋保留 Clipmap 且 4 轮 +0/+0
  const tracker = createMockThreeTracker();
  const sceneSet = new Set();
  const mockScene = { add(o) { sceneSet.add(o); }, remove(o) { sceneSet.delete(o); } };
  for (let r = 0; r < 4; r += 1) {
    const m = mountFtWater2ToThree({
      THREE: tracker.THREE, scene: mockScene,
      cutawayBox: { enabled: true, unifiedCube: true, minX: -12, maxX: 12, minZ: -10, maxZ: 8, bottomY: -6.0, stepMeters: 1.0 },
      controllerOptions: { noCommercial: true, liveCpuFftBridgeResolution: 32 },
    });
    const d1 = m.getDiagnostics();
    assert.equal(sceneSet.size, 1, '单 Mesh Cube 模式场景仅挂载 1 个水体 Mesh');
    assert.equal(d1.unifiedCubeActive, true);
    assert.equal(d1.totalWaterDrawCalls, 1);
    assert.equal(d1.sideVolumeDrawCalls, 0);
    assert.equal(d1.sideVolumeEnabled, true);
    m.setCutawayBox({ enabled: false });
    assert.equal(m.getDiagnostics().unifiedCubeActive, false);
    assert.equal(sceneSet.size, 1, '切回开放大洋保留 1 个 Clipmap Mesh');
    m.dispose();
    assert.equal(sceneSet.size, 0);
    assert.deepEqual(tracker.counts(), { liveGeo: 0, liveMat: 0, liveTex: 0 });
  }
});

test('D160-C2: Crest 3 级联非谐波波长 + 浅水色散 ω²=gk·tanh(kh) + 高锐度位移法线 + 持久化拖尾白沫平滑衰减', () => {
  assert.deepEqual(DEFAULT_OCEAN_FFT_CASCADES, [11.0, 47.0, 193.0]);
  assert.deepEqual(CREST_OCEAN_FFT_CASCADES, [11.0, 47.0, 193.0]);

  // 1) 浅水色散关系物理验证：浅水相速度严格慢于深水，且随水深增大收敛于 √(gk)
  const k = (Math.PI * 2) / 30.0;
  const deep = computeShallowWaterDispersion(k, 0);
  const mid = computeShallowWaterDispersion(k, 4.0);
  const shallow = computeShallowWaterDispersion(k, 1.2);
  assert.ok(shallow.omega < mid.omega && mid.omega < deep.omega, '浅水色散角频率须随水深减小而降低');
  assert.ok(Math.abs(shallow.omega - Math.sqrt(9.81 * k * Math.tanh(k * 1.2))) < 1e-9);

  // 2) 高锐度位移切线法线 + 128² 实时 FFT 桥接控制器
  const spec = buildJonswapInitialSpectrumCpu({ resolution: 64, windSpeed: 14.0, waterDepthMeters: 5.0 });
  const cas = evaluateOceanFftCascadeCpu(spec, 0, 2.2, 1.3, 0.78);
  assert.equal(cas.sharpSlopeX.length, 64 * 64);
  const sharpCheck = computeFiniteDiffSharpNormalsCpu(cas.dispX, cas.dispY, cas.dispZ, 64, spec.cascadeLengths[0]);
  let maxSharpDiff = 0;
  for (let i = 0; i < cas.sharpSlopeX.length; i += 1) maxSharpDiff = Math.max(maxSharpDiff, Math.abs(cas.sharpSlopeX[i] - sharpCheck.sharpSlopeX[i]));
  assert.ok(maxSharpDiff < 1e-6);

  // 3) 持久化拖尾白沫：破碎注入后，瞬时 Jacobian 归零时海沫按指数平滑拖尾衰减而非瞬时归零
  const foamState = createPersistentFoamState(16, 3);
  const peakJac = new Float32Array(16 * 16);
  peakJac[8 * 16 + 8] = 1.0;
  stepPersistentFoamCascadeCpu(foamState, 0, peakJac, 0.1, { fadeRate: 0.9, injectStrength: 4.0, diffusion: 0.2 });
  const fAfterBreak = foamState.current[8 * 16 + 8];
  assert.ok(fAfterBreak > 0.85, `浪尖破碎应立即累积高白沫，实得 ${fAfterBreak}`);
  const zeroJac = new Float32Array(16 * 16);
  stepPersistentFoamCascadeCpu(foamState, 0, zeroJac, 0.2, { fadeRate: 0.9, injectStrength: 4.0, diffusion: 0.2 });
  const fTrail1 = foamState.current[8 * 16 + 8];
  const fNeighbor = foamState.current[8 * 16 + 9];
  assert.ok(fTrail1 > 0.45 && fTrail1 < fAfterBreak, `海沫须平滑衰减而非瞬灭: ${fTrail1}`);
  assert.ok(fNeighbor > 0.01, `拖尾白沫应向邻域平滑扩散: ${fNeighbor}`);
  for (let kStep = 0; kStep < 40; kStep += 1) stepPersistentFoamCascadeCpu(foamState, 0, zeroJac, 0.2, { fadeRate: 0.9 });
  assert.ok(foamState.current[8 * 16 + 8] < 0.02, '长时间无新折浪后持久海沫应自然消散');

  const ctrl128 = createFtWater2DualTrackController({ noCommercial: true, preferredTrack: 'fft_webgpu', liveCpuFftBridgeResolution: 128 });
  assert.equal(ctrl128.getLiveFftBridgeBuffers().resolution, 128);
  ctrl128.update(1 / 60, 0, 0);
  assert.equal(ctrl128.getDiagnostics().persistentFoamEnabled, true);
  assert.ok(WGSL_OCEAN_PERSISTENT_FOAM_COMPUTE.includes('csUpdatePersistentFoam'));
  ctrl128.dispose();
});

test('D160-C3: FlowMap 双相位交叉混合权重连续性 + 三预设程序化流场绕石与漩涡特性', () => {
  // 1) 全周期扫描验证 w0 + w1 === 1，且 phase0 / phase1 跳变点对应分支权重严格归零（0 脉冲跳变）
  for (let i = 0; i <= 200; i += 1) {
    const t = i * 0.025;
    const r = evaluateFlowMapDualPhaseCpu(t, [0.8, 0.3], 0.17, { flowSpeed: 0.5, flowStrength: 0.8 });
    assert.ok(Math.abs(r.weight0 + r.weight1 - 1.0) < 1e-9);
    assert.ok(r.weight0 >= 0 && r.weight0 <= 1 && r.weight1 >= 0 && r.weight1 <= 1);
  }
  const atWrap0 = evaluateFlowMapDualPhaseCpu(0.0, [1, 0], 0.0, { flowSpeed: 1.0 });
  const atWrap1 = evaluateFlowMapDualPhaseCpu(0.5, [1, 0], 0.0, { flowSpeed: 1.0 });
  assert.ok(atWrap0.weight0 < 1e-6, 'phase0=0 跳变点处 weight0 必须归零以消除脉冲');
  assert.ok(atWrap1.weight1 < 1e-6, 'phase1=0 跳变点处 weight1 必须归零以消除脉冲');

  // 2) 三预设流场几何特性断言
  const still = evaluateFlowFieldAtWorld(FT_WATER_FLOW_PRESETS.STILL_OCEAN, 0, 0);
  const riverOpen = evaluateFlowFieldAtWorld(FT_WATER_FLOW_PRESETS.RIVER_CURRENT, -10, -20);
  const riverNearRock = evaluateFlowFieldAtWorld(FT_WATER_FLOW_PRESETS.RIVER_CURRENT, 2.3, 2.5);
  assert.ok(Math.hypot(riverOpen.u, riverOpen.v) > Math.hypot(still.u, still.v) * 3.0);
  assert.ok(Math.abs(riverNearRock.v - riverOpen.v) > 0.02, '奔流绕石预设在礁石附近须产生侧向绕流偏转');

  const eddyRight = evaluateFlowFieldAtWorld(FT_WATER_FLOW_PRESETS.WHIRLPOOL_EDDY, 4.5, -1.8);
  const eddyLeft = evaluateFlowFieldAtWorld(FT_WATER_FLOW_PRESETS.WHIRLPOOL_EDDY, -5.5, -1.8);
  assert.ok(eddyRight.v * eddyLeft.v < 0, '漩涡回流左右对称点切向流速须反向旋转');
  const buf = buildProceduralFlowMapBuffer({ preset: FT_WATER_FLOW_PRESETS.WHIRLPOOL_EDDY, size: 64 });
  assert.equal(buf.data.byteLength, 64 * 64 * 4);
  assert.ok(GLSL300_FTWATER_FLOWMAP_SNIPPET.includes('ftEvalFlowDualPhase') && WGSL_FTWATER_FLOWMAP_SNIPPET.includes('ftEvalFlowDualPhase'));
  assert.ok(THREE_GLSL3_FTWATER2_FRAG.includes('uFlowMapTex') && THREE_GLSL3_FTWATER2_FRAG.includes('uWaveTilingOffset'));
});

test('D160-C4/C5: 烘焙 TilingOffset + KTX2 (BC7/BC5/ASTC6x6) 显存对比与 0-404 回退 + v1120 卫生预算', async () => {
  // 1) 256²×64 双图集显存对比精确断言：RGBA8 32MB vs BC7+BC5 8MB (-75%) vs ASTC 6×6 ~3.7MB (-88%)
  const cmp256 = computeWaterBakedVramComparison({ width: 256, height: 256, layerCount: 64, capabilities: { bc7: true, bc5: true } });
  assert.equal(cmp256.rgba8Mb, 32);
  assert.equal(cmp256.desktopBc7Bc5Mb, 8);
  assert.equal(cmp256.desktopSavingPercent, 75);
  assert.ok(cmp256.mobileAstc6x6Mb < 4.0 && cmp256.mobileSavingPercent > 88);
  assert.equal(resolveWaterKtx2CompressionProfile({ astc: true, bc7: false }).tier, FT_WATER_KTX2_TIERS.MOBILE_ASTC_6X6);
  assert.equal(resolveWaterKtx2CompressionProfile({ bc7: true, bc5: true }).tier, FT_WATER_KTX2_TIERS.DESKTOP_BC7_BC5);

  // 2) 合成 KTX2 2DArray 双包转码 + manifest KTX2 探测与 --no-commercial 0-404 平滑回退
  const { dispKtx2, normKtx2 } = buildSyntheticWaterKtx2Pair({ width: 16, height: 16, layerCount: 8, astcBlockSize: '6x6' });
  const dec = await transcodeWaterKtx2PairBuffers(dispKtx2, normKtx2, { capabilities: { bc7: true, bc5: true } });
  assert.equal(dec.loaded, true);
  assert.equal(dec.profile.tier, FT_WATER_KTX2_TIERS.DESKTOP_BC7_BC5);

  let fetchCalls = 0;
  const mockFetch = async () => { fetchCalls += 1; return { ok: false, status: 404 }; };
  const ncRes = await tryLoadWaterKtx2FromManifest({ tiers: [{ id: 'open_ocean', width: 256, layerCount: 64, ktx2Files: { dispFoamBc7: { url: '/shared-assets/x.ktx2' } } }] }, { tier: 'open_ocean', noCommercial: true, capabilities: { bc7: true, bc5: true }, fetchImpl: mockFetch });
  assert.equal(fetchCalls, 0, '--no-commercial 严禁发起 KTX2 请求');
  assert.equal(ncRes.usedFallback, true);
  assert.equal(ncRes.fetch404Count, 0);

  // 兼容 AssetDev 生产 manifest.json 的 ktx2Files.{dispFoamBc7, normalXyBc5, dispFoamAstc6x6} 直联加载
  const realManifestPath = path.resolve(ENGINE_ROOT, '..', 'SharedAssets', 'water', 'blender-ocean-baked', 'manifest.json');
  if (fs.existsSync(realManifestPath)) {
    const realMan = JSON.parse(fs.readFileSync(realManifestPath, 'utf8'));
    const realKtxRes = await tryLoadWaterKtx2FromManifest(realMan, {
      tier: 'calm_coastal', capabilities: { bc7: true, bc5: true },
      fetchImpl: async (u) => {
        const rel = String(u).replace(/^\/shared-assets\//, '');
        const buf = fs.readFileSync(path.resolve(ENGINE_ROOT, '..', 'SharedAssets', rel));
        return { ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
      },
    });
    assert.equal(realKtxRes.loaded, true, '须直联解析 AssetDev 实产 BC7+BC5 KTX2 2DArray');
    assert.equal(realKtxRes.comparison.desktopSavingPercent, 75);
  }

  const seq = createOceanSequenceWaterSystem({ noCommercial: true, capabilities: { astc: true } });
  assert.equal(seq.setCompressionTier(FT_WATER_KTX2_TIERS.MOBILE_ASTC_6X6).activeTier, FT_WATER_KTX2_TIERS.MOBILE_ASTC_6X6);
  seq.dispose();

  // 3) 静态工程卫生守门（含 v1120 <= 420L / 0 .innerHTML / 0 Emoji / 0 空 catch / 0 盘符）
  const budgets = [
    ['foundation/water/FtWaterUnifiedCubeMesh.js', 220],
    ['rendering/water/FtWaterFlowMap.js', 220],
    ['rendering/water/FtWaterCrestFftUpgrades.js', 220],
    ['rendering/water/FtWaterKtx2TierLoader.js', 220],
    ['examples/v1120-ftwater2-crest-fft-and-baked-demo.html', 420],
    ['tests/Decision160FtWater21CrestFlowKtx2.test.mjs', 300],
  ];
  for (const [rel, maxL] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxL, `${rel} 超出行预算: ${lines} > ${maxL}`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}/.test(src), false, `${rel} 存在空 catch`);
    assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} 存在硬编码盘符`);
    if (!rel.startsWith('tests/')) assert.equal(src.includes('.innerHTML'), false, `${rel} 禁止使用 .innerHTML`);
  }
  const v1120Src = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1120-ftwater2-crest-fft-and-baked-demo.html'), 'utf8');
  assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(v1120Src), false, 'v1120 禁止 Emoji 结构图标');
  assert.ok(v1120Src.includes('sel-flow') && v1120Src.includes('rng-tile') && v1120Src.includes('sel-ktx2') && v1120Src.includes('unifiedCube: true'));
});
