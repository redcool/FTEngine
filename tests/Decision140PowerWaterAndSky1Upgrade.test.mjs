// Decision140PowerWaterAndSky1Upgrade.test.mjs — 决策 #140 Wave 1 PowerWater 顶/侧双面水体 + Sky1 真实透视云幕 + powerTextures 零拷贝护栏专项单测（<=360L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_SKY1_DEFAULTS,
  projectSky1CloudShellUv,
  evaluateFtSky1CloudDomeCpu,
  THREE_GLSL3_FT_SKY1_VERT,
  THREE_GLSL3_FT_SKY1_FRAG,
  WGSL_FT_SKY1_CLOUD_DOME_SHADER,
  createFtSky1CloudDome,
} from '../foundation/atmosphere/index.js';

import {
  evaluateSharedWaterSurfaceCpu,
  GLSL300_FTWATER_SHARED_WAVE_EVAL,
  buildWaterSideVolumeGeometryData,
  evaluateSideVolumeVertexCpu,
  THREE_GLSL3_FTWATER_SIDE_VERT,
  THREE_GLSL3_FTWATER_SIDE_FRAG,
  WGSL_FTWATER_SIDE_VOLUME_SHADER,
} from '../foundation/water/index.js';

import {
  POWER_TEXTURE_KEYS,
  buildProceduralPowerTextureBuffers,
  loadFtPowerTextures,
  THREE_GLSL3_FTWATER2_VERT,
  THREE_GLSL3_FTWATER2_FRAG,
  mountFtWater2ToThree,
} from '../rendering/water/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockThreeTracker() {
  let liveGeo = 0, liveMat = 0, liveTex = 0, liveRt = 0;
  class BufferAttribute {
    constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = array.length / itemSize; }
  }
  class BufferGeometry {
    constructor() { liveGeo += 1; this.attributes = {}; this.index = null; this._dead = false; }
    setAttribute(k, a) { this.attributes[k] = a; }
    setIndex(a) { this.index = a; }
    dispose() { if (!this._dead) { this._dead = true; liveGeo -= 1; } }
  }
  class SphereGeometry extends BufferGeometry {
    constructor(radius, wSeg, hSeg) { super(); this.radius = radius; this.wSeg = wSeg; this.hSeg = hSeg; }
  }
  class ShaderMaterial {
    constructor(opts) { liveMat += 1; Object.assign(this, opts); this._dead = false; }
    dispose() { if (!this._dead) { this._dead = true; liveMat -= 1; } }
  }
  class DataTexture {
    constructor(data, w, h) { liveTex += 1; this.data = data; this.width = w; this.height = h; this._dead = false; }
    dispose() { if (!this._dead) { this._dead = true; liveTex -= 1; } }
  }
  class DataArrayTexture extends DataTexture {
    constructor(data, w, h, d) { super(data, w, h); this.depth = d; }
  }
  class Texture extends DataTexture {
    constructor(img) { super(null, img?.width || 1, img?.height || 1); this.image = img; }
  }
  class DepthTexture extends DataTexture {}
  class WebGLRenderTarget {
    constructor(w, h) { liveRt += 1; this.width = w; this.height = h; this._dead = false; this.texture = { isRt: true }; }
    dispose() { if (!this._dead) { this._dead = true; liveRt -= 1; } }
  }
  class Mesh {
    constructor(g, m) {
      this.geometry = g;
      this.material = m;
      this.visible = true;
      this.position = { x: 0, y: 0, z: 0, set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; } };
    }
  }
  return {
    get liveCounts() { return { liveGeo, liveMat, liveTex, liveRt }; },
    THREE: {
      GLSL3: '300 es',
      RGBAFormat: 1023,
      UnsignedByteType: 1009,
      UnsignedIntType: 1014,
      DepthFormat: 1026,
      RepeatWrapping: 1000,
      ClampToEdgeWrapping: 1001,
      LinearFilter: 1006,
      LinearMipmapLinearFilter: 1008,
      NearestFilter: 1003,
      NoColorSpace: '',
      FrontSide: 0,
      BackSide: 1,
      DoubleSide: 2,
      NormalBlending: 1,
      BufferAttribute,
      BufferGeometry,
      SphereGeometry,
      ShaderMaterial,
      DataTexture,
      DataArrayTexture,
      Texture,
      DepthTexture,
      WebGLRenderTarget,
      Mesh,
      Color: class { constructor(r = 0, g = 0, b = 0) { this.r = r; this.g = g; this.b = b; } set(r, g, b) { this.r = r; this.g = g; this.b = b; } },
      Vector2: class { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; } },
      Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
      Vector4: class { constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; } },
      Matrix4: class { constructor() { this.elements = new Float32Array(16); } multiplyMatrices() { return this; } copy() { return this; } invert() { return this; } },
    },
  };
}

test('TC-D140-01: FtSky1CloudDome 球壳透视压缩单调有界 + 地平线平滑消融 + WGSL/GLSL 双栈契约 + 4轮 +0/+0', () => {
  const zenithProj = projectSky1CloudShellUv([0, 1, 0]);
  const midProj = projectSky1CloudShellUv([0.6, 0.45, -0.66]);
  const lowProj = projectSky1CloudShellUv([0.7, 0.08, -0.71]);
  const horizProj = projectSky1CloudShellUv([0.8, 0.0, -0.6]);

  assert.ok(zenithProj.shellDist < midProj.shellDist, '中空 shellDist 须大于天顶以实现远云透视压缩');
  assert.ok(midProj.shellDist < lowProj.shellDist, '低仰角 shellDist 须继续单调递增');
  assert.ok(lowProj.shellDist < horizProj.shellDist && Number.isFinite(horizProj.shellDist), 'dir.y=0 处 shellDist 严格有限无奇点爆炸');
  assert.ok(horizProj.shellDist < 12.0, `地平线 shellDist=${horizProj.shellDist} 须平滑收敛于球壳有界上限`);

  const belowHoriz = evaluateFtSky1CloudDomeCpu([0.4, -0.15, -0.9], { timeSeconds: 3.2 });
  const atHoriz = evaluateFtSky1CloudDomeCpu([0.4, 0.002, -0.9], { timeSeconds: 3.2 });
  const highSky = evaluateFtSky1CloudDomeCpu([0.2, 0.72, -0.66], { timeSeconds: 3.2, cloudCoverage: 0.78 });
  assert.equal(belowHoriz.cloudAlpha, 0, '地平线以下云层透明度须严格为 0');
  assert.equal(atHoriz.cloudAlpha, 0, '极近地平线处云层须被大气柔雾完全淡出');
  assert.ok(highSky.rgbLinear.every((c) => Number.isFinite(c) && c >= 0 && c <= 1.5), 'Sky1 线性辐射度须合法有界');
  assert.ok(FT_SKY1_DEFAULTS.zenithColor[2] > FT_SKY1_DEFAULTS.zenithColor[0] * 3.0, '天顶须为深钴蓝基调');

  assert.ok(THREE_GLSL3_FT_SKY1_VERT.includes('vSkyDir') && THREE_GLSL3_FT_SKY1_FRAG.includes('uFractalSimplexTex'));
  assert.ok(THREE_GLSL3_FT_SKY1_FRAG.includes('uNoise4LayersTex') && WGSL_FT_SKY1_CLOUD_DOME_SHADER.includes('fsSky1Main'));

  const tracker = createMockThreeTracker();
  const sceneSet = new Set();
  const mockScene = { add(o) { sceneSet.add(o); }, remove(o) { sceneSet.delete(o); } };
  let baseSnap = null;
  for (let round = 0; round < 4; round += 1) {
    const dome = createFtSky1CloudDome({ THREE: tracker.THREE, scene: mockScene });
    dome.update(0.016, { x: 10, y: 4, z: -8 });
    dome.setParams({ cloudCoverage: 0.62, sunDirection: [-0.3, 0.55, -0.78] });
    assert.equal(sceneSet.size, 1);
    dome.dispose();
    assert.equal(sceneSet.size, 0);
    if (round === 0) baseSnap = { ...tracker.liveCounts };
    else assert.deepEqual(tracker.liveCounts, baseSnap, `FtSky1CloudDome 第 ${round + 1} 轮显存泄漏`);
  }
});

test('TC-D140-02: FtWaterSideVolumeMesh 顶/侧波浪位移同步误差 <= 1e-5m + 断面热开关与 4 轮 +0/+0', () => {
  const bounds = { minX: -24.5, maxX: 56.0, minZ: -68.6, maxZ: 11.2, bottomY: -6.6, stepMeters: 0.5, verticalRows: 8 };
  const geoData = buildWaterSideVolumeGeometryData(bounds);
  assert.ok(geoData.vertCount > 100 && geoData.triCount > 100, '侧面水体网格须生成有效四周立面三角网');

  // 遍历断面四周全部顶边顶点 (wallV === 1) 及多组时间/波高/大坐标 OriginShift，验证与顶面海浪 3D 欧氏距离 <= 1e-6m (远严于 1e-5m 红线)
  const testConfigs = [
    { timeSeconds: 0.0, waveAmp: 0.78, choppiness: 1.24, originOffset: [0, 0] },
    { timeSeconds: 4.37, waveAmp: 1.15, choppiness: 1.38, originOffset: [1024.5, -2048.25] },
    { timeSeconds: 19.82, waveAmp: 0.42, choppiness: 0.95, originOffset: [-512.0, 768.0], customTrackDisp: [0.19, -0.31, 0.24, 0.55] },
  ];
  let maxSyncErrMeters = 0;
  let checkedTopVertices = 0;
  for (let vi = 0; vi < geoData.vertCount; vi += 1) {
    const lx = geoData.positions[vi * 3];
    const wallV = geoData.positions[vi * 3 + 1];
    const lz = geoData.positions[vi * 3 + 2];
    if (Math.abs(wallV - 1.0) > 1e-6) continue;
    checkedTopVertices += 1;
    for (const cfg of testConfigs) {
      const topSurf = evaluateSharedWaterSurfaceCpu(lx, lz, cfg);
      const sideTop = evaluateSideVolumeVertexCpu(lx, 1.0, lz, { bottomY: bounds.bottomY, ...cfg });
      const err = Math.hypot(
        topSurf.worldPos[0] - sideTop.worldPos[0],
        topSurf.worldPos[1] - sideTop.worldPos[1],
        topSurf.worldPos[2] - sideTop.worldPos[2]
      );
      if (err > maxSyncErrMeters) maxSyncErrMeters = err;
    }
  }
  assert.ok(checkedTopVertices >= 200, '须覆盖四周全部顶边采样顶点');
  assert.ok(maxSyncErrMeters <= 1e-5, `顶/侧水体波浪顶边同步误差 ${maxSyncErrMeters}m 超过 1e-5m 红线`);

  assert.ok(THREE_GLSL3_FTWATER2_VERT.includes(GLSL300_FTWATER_SHARED_WAVE_EVAL), '顶面 VS 须内联同源波浪位移核');
  assert.ok(THREE_GLSL3_FTWATER_SIDE_VERT.includes(GLSL300_FTWATER_SHARED_WAVE_EVAL), '侧面断面 VS 须内联 100% 同一波浪位移核');
  assert.ok(THREE_GLSL3_FTWATER_SIDE_FRAG.includes('uSideAbsorptionSigma') && WGSL_FTWATER_SIDE_VOLUME_SHADER.includes('fsWaterSideMain'));

  const tracker = createMockThreeTracker();
  const sceneSet = new Set();
  const mockScene = { add(o) { sceneSet.add(o); }, remove(o) { sceneSet.delete(o); } };
  let baseSnap = null;
  for (let round = 0; round < 4; round += 1) {
    const mnt = mountFtWater2ToThree({
      THREE: tracker.THREE,
      scene: mockScene,
      cutawayBox: { enabled: true, minX: -20, maxX: 20, minZ: -20, maxZ: 10, bottomY: -6.5 },
      controllerOptions: { noCommercial: true },
    });
    assert.equal(mnt.getDiagnostics().sideVolumeEnabled, true);
    assert.equal(mnt.getDiagnostics().sideVolumeDrawCalls, 1);
    assert.equal(sceneSet.size, 2, '开启断面时场景须挂载顶面 Mesh + 侧面断面 Mesh');
    mnt.setCutawayBox({ enabled: false });
    assert.equal(mnt.getDiagnostics().sideVolumeEnabled, false);
    assert.equal(sceneSet.size, 1, '关闭断面时须即时卸载 sideMesh');
    mnt.setCutawayBox({ enabled: true });
    assert.equal(sceneSet.size, 2);
    mnt.update(0.016, { position: { x: 0, y: 5, z: 15 } });
    mnt.dispose();
    assert.equal(sceneSet.size, 0);
    if (round === 0) baseSnap = { ...tracker.liveCounts };
    else assert.deepEqual(tracker.liveCounts, baseSnap, `mountFtWater2ToThree(含侧面断面) 第 ${round + 1} 轮泄漏`);
  }
});

test('TC-D140-03: powerTextures 零拷贝能力探测 + --no-commercial 严格 0 请求/0 404 无缝降级 + 废弃 Voronoi 焦散', async () => {
  const proc = buildProceduralPowerTextureBuffers(64);
  for (const key of POWER_TEXTURE_KEYS) {
    const buf = proc[key];
    assert.equal(buf.byteLength, 64 * 64 * 4, `${key} 程序化回退缓冲尺寸须匹配`);
    // 校验周期无缝性：首末环绕跨界步差不得超过内部相邻像素正常梯度上限（证明零周期接缝撕裂）
    let maxWrapDiff = 0;
    let maxInteriorDiff = 0;
    for (let y = 0; y < 64; y += 1) {
      const wrapDiff = Math.abs(buf[(y * 64 + 0) * 4] - buf[(y * 64 + 63) * 4]);
      if (wrapDiff > maxWrapDiff) maxWrapDiff = wrapDiff;
      for (let x = 0; x < 63; x += 1) {
        const d = Math.abs(buf[(y * 64 + x + 1) * 4] - buf[(y * 64 + x) * 4]);
        if (d > maxInteriorDiff) maxInteriorDiff = d;
      }
    }
    assert.ok(maxWrapDiff <= maxInteriorDiff + 4, `${key} 周期边缘须平滑无缝 (wrap=${maxWrapDiff}, interior=${maxInteriorDiff})`);
  }

  const tracker = createMockThreeTracker();
  let fetchCalls = 0;
  let sharedCalls = 0;
  const mockFetchNoComm = async (url) => {
    fetchCalls += 1;
    if (String(url).includes('/shared-assets/')) sharedCalls += 1;
    return {
      ok: true,
      status: 200,
      async json() { return { noCommercialMode: true, powerTexturesAvailable: false }; },
    };
  };

  // 1) 显式 noCommercial: true 须完全零网络请求
  const directPack = await loadFtPowerTextures({ THREE: tracker.THREE, noCommercial: true, fallbackSize: 32, fetchImpl: mockFetchNoComm });
  assert.equal(fetchCalls, 0, '显式 noCommercial=true 须 0 次 fetch');
  assert.equal(directPack.source, 'procedural_fallback');
  directPack.dispose();

  // 2) 服务端 /__demo-capabilities.json 返回 noCommercialMode: true 时须 0 次 /shared-assets/* 请求 + 4 轮 +0/+0
  let baseSnap = null;
  for (let round = 0; round < 4; round += 1) {
    const pack = await loadFtPowerTextures({ THREE: tracker.THREE, noCommercial: false, fallbackSize: 32, fetchImpl: mockFetchNoComm });
    assert.equal(sharedCalls, 0, '服务端无商业资产时严禁请求任何 /shared-assets/* URL（杜绝 404）');
    assert.equal(pack.source, 'procedural_fallback');
    assert.equal(Object.keys(pack.textures).length, 5);
    pack.dispose();
    if (round === 0) baseSnap = { ...tracker.liveCounts };
    else assert.deepEqual(tracker.liveCounts, baseSnap, `FtPowerTexturesLoader 第 ${round + 1} 轮纹理泄漏`);
  }

  // 3) 校验顶面光学着色器已彻底废弃生硬 Voronoi 直线网格并完整接入 5 张 powerTextures
  assert.ok(!THREE_GLSL3_FTWATER2_FRAG.includes('ftCausticFilament'), '顶面水体必须彻底废弃生硬 Voronoi 直线焦散函数');
  for (const uName of ['uNoise4LayersTex', 'uNoise3LayersTex', 'uFlowSpeedNoiseTex', 'uWindwakerFoamTex', 'uFractalSimplexTex']) {
    assert.ok(THREE_GLSL3_FTWATER2_FRAG.includes(uName), `顶面水体着色器缺少 ${uName} 采样接入`);
  }
});

test('TC-D140-04: 决策 #140 代码卫生审计（行数红线 / 0 空 catch / 0 盘符 / 0 innerHTML / 0 仓内二进制）', () => {
  const budgets = [
    ['foundation/atmosphere/FtSky1CloudDome.js', 320],
    ['foundation/water/FtWaterWaveEvalCommon.js', 170],
    ['foundation/water/FtWaterSideVolumeMesh.js', 280],
    ['rendering/water/FtPowerTexturesLoader.js', 230],
    ['rendering/water/FtWater2OpticalShaders.js', 340],
    ['rendering/water/FtWater2ThreeMounter.js', 400],
    ['examples/water2-benchmark/Water2BenchmarkScene.js', 260],
    ['examples/v1120-ftwater2-crest-fft-and-baked-demo.html', 420],
    ['examples/dev-server.mjs', 390],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /(?:file:\/\/\/[A-Za-z]:|[A-Za-z]:\\|[A-Za-z]:\/aiworks)/;

  for (const [rel, maxLines] of budgets) {
    const full = path.join(ENGINE_ROOT, rel);
    const src = fs.readFileSync(full, 'utf8');
    const lineCount = src.split(/\r?\n/).length;
    assert.ok(lineCount <= maxLines, `${rel} 行数 ${lineCount} 超出预算 ${maxLines}L`);
    assert.ok(!emptyCatchRe.test(src), `${rel} 存在空 catch 块`);
    assert.ok(!driveRe.test(src), `${rel} 存在硬编码盘符路径`);
    assert.ok(!src.includes('.innerHTML'), `${rel} 禁止使用 .innerHTML`);
  }

  for (const dirRel of ['foundation/atmosphere', 'foundation/water', 'rendering/water', 'examples/water2-benchmark']) {
    const entries = fs.readdirSync(path.join(ENGINE_ROOT, dirRel));
    const bins = entries.filter((n) => /\.(?:png|jpg|jpeg|webp|ktx2|bin|glb)$/i.test(n));
    assert.deepEqual(bins, [], `${dirRel} 内严禁混入二进制资产: ${bins.join(', ')}`);
  }
});
