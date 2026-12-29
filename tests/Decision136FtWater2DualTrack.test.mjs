// Decision136FtWater2DualTrack.test.mjs — 决策 #136 Wave 2 FTWater 2.0 双轨水体（Crest Clipmap + WebGPU 3级联 FFT ∥ Blender 64帧零发热烘焙 + 统一物理光学）专项单测（<=410L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildCrestClipmapGeometryData,
  createFtCrestClipmapGrid,
  evaluateCrestClipmapVertexCpu,
  DEFAULT_OCEAN_FFT_CASCADES,
  buildJonswapInitialSpectrumCpu,
  stockhamFft1dCpu,
  evaluateOceanFftCascadeCpu,
  createWebGpuOceanFftCompute,
  parseFtw2BinaryContainer,
  buildSyntheticFtw2Buffer,
  FT_WATER2_TRACKS,
  FT_WATER2_BAKED_TIERS,
  resolveRecommendedWater2Track,
  createFtWater2DualTrackController,
  evaluateFtWater2OpticsCpu,
  mountFtWater2ToThree,
} from '../rendering/water/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const SHARED_WATER_DIR = path.resolve(ENGINE_ROOT, '..', 'SharedAssets', 'water', 'blender-ocean-baked');

function createMockWebGpuDevice() {
  let liveBuffers = 0;
  let liveTextures = 0;
  let submitDispatches = 0;
  return {
    get liveBuffers() { return liveBuffers; },
    get liveTextures() { return liveTextures; },
    get submitDispatches() { return submitDispatches; },
    createBuffer({ size }) {
      liveBuffers += 1;
      let dead = false;
      return {
        size,
        destroy() { if (!dead) { dead = true; liveBuffers -= 1; } },
      };
    },
    createTexture({ size, format }) {
      liveTextures += 1;
      let dead = false;
      return {
        size,
        format,
        createView: () => ({ dimension: '2d-array' }),
        destroy() { if (!dead) { dead = true; liveTextures -= 1; } },
      };
    },
    createSampler: () => ({}),
    createShaderModule: ({ code }) => ({ code }),
    createBindGroupLayout: ({ entries }) => ({ entries }),
    createPipelineLayout: ({ bindGroupLayouts }) => ({ bindGroupLayouts }),
    createComputePipeline: ({ compute }) => ({ entryPoint: compute.entryPoint }),
    createBindGroup: ({ entries }) => ({ entries }),
    queue: {
      writeBuffer() {},
      writeTexture() {},
    },
    createCommandEncoder() {
      return {
        beginComputePass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() { submitDispatches += 1; },
            end() {},
          };
        },
      };
    },
  };
}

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
  class DepthTexture extends DataTexture {}
  class WebGLRenderTarget {
    constructor(w, h) {
      liveRt += 1;
      this.width = w;
      this.height = h;
      this._dead = false;
      this.texture = { isRenderTargetTex: true };
    }
    dispose() { if (!this._dead) { this._dead = true; liveRt -= 1; } }
  }
  class Mesh {
    constructor(g, m) { this.geometry = g; this.material = m; this.visible = true; this.position = { x: 0, y: 0, z: 0 }; }
  }
  return {
    THREE: {
      GLSL3: '300 es', FrontSide: 0, RGBAFormat: 1023, UnsignedByteType: 1009, UnsignedIntType: 1014,
      HalfFloatType: 1016, RepeatWrapping: 1000, LinearFilter: 1006, NormalBlending: 1,
      BufferAttribute, BufferGeometry, ShaderMaterial, DataTexture, DataArrayTexture, DepthTexture, WebGLRenderTarget, Mesh,
    },
    counts: () => ({ liveGeo, liveMat, liveTex, liveRt }),
  };
}

test('TC-D136-01: FtCrestClipmapGrid 7~8 层同心环跨环边界 0.000000m 零裂缝 Morph 与 ±1000m FP64 原点漂移 <= 1e-6m', () => {
  const gd8 = buildCrestClipmapGeometryData({ ringCount: 8, halfCells: 32, baseStepMeters: 0.35 });
  assert.equal(gd8.ringCount, 8);
  assert.ok(gd8.maxExtentMeters > 1400, '8 环 Clipmap 应覆盖 >1.4km 无限海面半径');

  const clip = createFtCrestClipmapGrid({ ringCount: 7, halfCells: 32, baseStepMeters: 0.35 });
  const cfg = clip.config;
  const H = cfg.halfCells;
  const M = H >> 1;

  for (const [camX, camZ] of [[0, 0], [13.73, -29.41], [-184.27, 412.89], [0.35, 0.35]]) {
    clip.updateCamera(camX, camZ);
    for (let ring = 0; ring < cfg.ringCount - 1; ring += 1) {
      // 遍历内环外边界 max(|u|,|v|) === H 的全部顶点，必须精确落到外环内边界 max(|p|,|q|) === M 对应顶点上！
      for (let t = -H; t <= H; t += 1) {
        const boundarySamples = [[t, H], [t, -H], [H, t], [-H, t]];
        for (const [u, v] of boundarySamples) {
          const innerOuter = evaluateCrestClipmapVertexCpu(u, v, ring, clip.ringCenters, camX, camZ, cfg);
          assert.equal(innerOuter.morphAlpha, 1.0, `Ring ${ring} 外边界 morphAlpha 必须严格为 1.0`);
          const coarseU = Math.floor(u * 0.5);
          const coarseV = Math.floor(v * 0.5);
          const outerInner = evaluateCrestClipmapVertexCpu(coarseU, coarseV, ring + 1, clip.ringCenters, camX, camZ, cfg);
          const seamErr = Math.hypot(innerOuter.localX - outerInner.localX, innerOuter.localZ - outerInner.localZ);
          assert.ok(seamErr <= 1e-6, `Ring ${ring}->${ring + 1} 接缝误差必须 <=1e-6m，实得 ${seamErr}`);
        }
      }
      assert.equal(M * 2, H);
    }
  }

  // ±1000m 大跨度连续原点漂移：世界全局顶点坐标漂移误差 <= 1e-6m
  clip.updateCamera(27.4, -19.8);
  const sampleIndices = [0, 317, 4224, 9500, 18400, clip.geometryData.vertexCount - 1];
  const beforeWorld = sampleIndices.map((idx) => clip.evaluateVertexIndexWorld(idx));
  clip.applyOriginShift(1000, 0, -1000);
  clip.applyOriginShift(-450, 0, 820);
  clip.applyOriginShift(12500, 0, -9400);
  const afterWorld = sampleIndices.map((idx) => clip.evaluateVertexIndexWorld(idx));
  for (let i = 0; i < sampleIndices.length; i += 1) {
    const drift = Math.hypot(afterWorld[i].globalX - beforeWorld[i].globalX, afterWorld[i].globalZ - beforeWorld[i].globalZ);
    assert.ok(drift <= 1e-6, `原点漂移误差必须 <= 1e-6m，实得 ${drift}`);
  }
  clip.dispose();
});

test('TC-D136-02: WebGpuOceanFftCompute 2D Stockham Butterfly IFFT Parseval 能量守恒、厄米对称与 4 轮 +0/+0 显存归零', () => {
  assert.equal(DEFAULT_OCEAN_FFT_CASCADES.length, 3);
  for (const N of [128, 256]) {
    const xRe = new Float64Array(N);
    const xIm = new Float64Array(N);
    let spatialEnergy = 0;
    for (let i = 0; i < N; i += 1) {
      xRe[i] = Math.sin(i * 0.37) + 0.5 * Math.cos(i * 1.13);
      xIm[i] = 0.25 * Math.sin(i * 0.71);
      spatialEnergy += xRe[i] * xRe[i] + xIm[i] * xIm[i];
    }
    const fwd = stockhamFft1dCpu(xRe, xIm, false, false);
    let spectralEnergy = 0;
    for (let k = 0; k < N; k += 1) spectralEnergy += fwd.re[k] * fwd.re[k] + fwd.im[k] * fwd.im[k];
    // Parseval 定理: sum |X[k]|^2 / N === sum |x[n]|^2
    assert.ok(Math.abs(spectralEnergy / N - spatialEnergy) / spatialEnergy < 1e-9, `N=${N} Parseval 能量不守恒`);

    const inv = stockhamFft1dCpu(fwd.re, fwd.im, true, true);
    let maxRoundTripErr = 0;
    for (let i = 0; i < N; i += 1) {
      maxRoundTripErr = Math.max(maxRoundTripErr, Math.abs(inv.re[i] - xRe[i]), Math.abs(inv.im[i] - xIm[i]));
    }
    assert.ok(maxRoundTripErr < 1e-9, `N=${N} Stockham 往返重构误差过大: ${maxRoundTripErr}`);
  }

  // 2D 厄米共轭实数对称性 & 3 级联总波能随风速单调暴涨 & Jacobian 白沫生成
  const calmSpec = buildJonswapInitialSpectrumCpu({ resolution: 64, windSpeed: 6.5, seed: 42 });
  const galeSpec = buildJonswapInitialSpectrumCpu({ resolution: 64, windSpeed: 18.5, seed: 42 });
  const energy = (arr) => arr.reduce((acc, v) => acc + v * v, 0);
  let calmTotalEnergy = 0;
  let galeTotalEnergy = 0;
  let maxFoam = 0;
  for (let c = 0; c < 3; c += 1) {
    const cOut = evaluateOceanFftCascadeCpu(calmSpec, c, 2.35, 1.25, 0.85);
    const gOut = evaluateOceanFftCascadeCpu(galeSpec, c, 2.35, 1.35, 0.88);
    assert.ok(cOut.maxImagResidual < 1e-6, `Cascade ${c} 厄米虚部残差必须 < 1e-6，实得 ${cOut.maxImagResidual}`);
    assert.ok(gOut.maxImagResidual < 1e-6);
    calmTotalEnergy += energy(cOut.dispY);
    galeTotalEnergy += energy(gOut.dispY);
    maxFoam = gOut.jacobianFoam.reduce((m, v) => Math.max(m, v), maxFoam);
  }
  assert.ok(galeTotalEnergy > calmTotalEnergy * 5.0, `大风海况 3 级联总波能(${galeTotalEnergy})应显著高于微风(${calmTotalEnergy})`);
  assert.ok(maxFoam > 0.05, '陡峭涌浪必须产出正值 Jacobian 折浪白沫');

  // 4 轮 WebGPU 计算管线创建 / 128²->256² 变分辨率 / Dispatch / 销毁显存 +0/+0
  const dev = createMockWebGpuDevice();
  for (let r = 0; r < 4; r += 1) {
    const fft = createWebGpuOceanFftCompute(dev, { resolution: 128, windSpeed: 12 });
    assert.equal(dev.liveTextures, 2);
    assert.equal(dev.liveBuffers, 4);
    fft.dispatch(dev.createCommandEncoder(), 0.5 * r);
    fft.rebuildSpectrum({ resolution: 256, windSpeed: 16 });
    assert.equal(fft.getDiagnostics().resolution, 256);
    fft.dispatch(dev.createCommandEncoder(), 1.0);
    fft.dispose();
    assert.equal(dev.liveBuffers, 0, `第 ${r + 1} 轮销毁后 GPUBuffer 必须归零`);
    assert.equal(dev.liveTextures, 0, `第 ${r + 1} 轮销毁后 GPUTexture 必须归零`);
  }
  assert.equal(dev.submitDispatches, 4 * 2 * 4);
});

test('TC-D136-03: FTW2 (.ftwater.bin) 64B 零拷贝解析、Wave 1 真烘焙包对接、双非整数去重与 --no-commercial 零 404', async () => {
  // 1) 合成容器 + 本地 SharedAssets Wave 1 真实 Blender 5.2 .ftwater.bin 零拷贝校验
  const synDisp = buildSyntheticFtw2Buffer({ width: 16, height: 16, layerCount: 64, channelPackId: 1 });
  const synNorm = buildSyntheticFtw2Buffer({ width: 16, height: 16, layerCount: 64, channelPackId: 2 });
  const parsedSyn = parseFtw2BinaryContainer(synDisp);
  assert.equal(parsedSyn.magic, 'FTW2');
  assert.equal(parsedSyn.headerBytes, 64);
  assert.equal(parsedSyn.pixels.buffer, synDisp, 'FTW2 像素视图必须与源 ArrayBuffer 零拷贝共享内存');

  const realDispPath = path.join(SHARED_WATER_DIR, 'calm_coastal_128x64_disp_foam.ftwater.bin');
  const realNormPath = path.join(SHARED_WATER_DIR, 'calm_coastal_128x64_normal_height.ftwater.bin');
  const useReal = fs.existsSync(realDispPath) && fs.existsSync(realNormPath);
  const dispBuf = useReal ? fs.readFileSync(realDispPath) : synDisp;
  const normBuf = useReal ? fs.readFileSync(realNormPath) : synNorm;
  if (useReal) {
    const realMeta = parseFtw2BinaryContainer(dispBuf);
    assert.equal(realMeta.width, 128);
    assert.equal(realMeta.layerCount, 64);
    assert.equal(realMeta.payloadBytes, 4194304);
    assert.ok(Math.abs(realMeta.tileMeters - 32.0) < 1e-3);
  }

  // 2) 双轨控制器：硬件推荐选轨 + 热切 + 双非整数 1.0x + 0.37x@37° 消除周期重复 + 63->0 帧闭环
  assert.equal(resolveRecommendedWater2Track({ hasWebGpuCompute: true, isMobileOrIntegrated: false }), FT_WATER2_TRACKS.FFT_WEBGPU);
  assert.equal(resolveRecommendedWater2Track({ hasWebGpuCompute: true, isMobileOrIntegrated: true }), FT_WATER2_TRACKS.BLENDER_BAKED);
  assert.equal(resolveRecommendedWater2Track({ hasWebGpuCompute: false, noCommercial: true }), FT_WATER2_TRACKS.GERSTNER_FALLBACK);

  const ctrl = createFtWater2DualTrackController({ preferredTrack: FT_WATER2_TRACKS.BLENDER_BAKED, isMobileOrIntegrated: true });
  assert.equal(ctrl.activeBakedTier, FT_WATER2_BAKED_TIERS.CALM_COASTAL, '移动端保底轨必须默认优先 calm_coastal (8MB)');
  ctrl.loadBakedBuffersDirect(dispBuf, normBuf, FT_WATER2_BAKED_TIERS.CALM_COASTAL);
  ctrl.update(7.998, 0, 0);
  const sWrapEnd = ctrl.sampleSurfaceCpu(11.3, -8.7);
  ctrl.update(0.004, 0, 0); // 跨越 8.000s 周期首尾帧 63 -> 0
  const sWrapStart = ctrl.sampleSurfaceCpu(11.3, -8.7);
  assert.ok(Math.abs(sWrapEnd.height - sWrapStart.height) < 0.06, '64 帧烘焙循环跨越 63->0 边界必须平滑无跳变');

  // 验证 1.0x + 0.37x@37° 去重：偏移整 1 个主平铺周期 32m 后波高严格不重复
  const sTile0 = ctrl.sampleSurfaceCpu(5.5, 5.5);
  const sTile32 = ctrl.sampleSurfaceCpu(37.5, 5.5);
  assert.ok(Math.abs(sTile0.height - sTile32.height) > 1e-4, '1.0x + 0.37x@37° 双非整数采样必须打破 32m 整周期重复');

  await ctrl.setTrack(FT_WATER2_TRACKS.FFT_WEBGPU);
  assert.equal(ctrl.activeTrack, FT_WATER2_TRACKS.FFT_WEBGPU);
  await ctrl.setTrack(FT_WATER2_TRACKS.GERSTNER_FALLBACK);
  assert.equal(ctrl.activeTrack, FT_WATER2_TRACKS.GERSTNER_FALLBACK);
  ctrl.dispose();

  // 3) --no-commercial 零请求、零 404 平滑回退
  let sharedFetchCount = 0;
  const ncCtrl = createFtWater2DualTrackController({
    preferredTrack: FT_WATER2_TRACKS.BLENDER_BAKED,
    noCommercial: false,
    fetchImpl: async (url) => {
      if (String(url).includes('/__demo-capabilities.json')) {
        return { ok: true, status: 200, json: async () => ({ noCommercialMode: true, water2BakedAvailable: false }) };
      }
      sharedFetchCount += 1;
      return { ok: false, status: 404 };
    },
  });
  const capRes = await ncCtrl.probeCapabilitiesAndLoadBaked();
  assert.equal(sharedFetchCount, 0, '--no-commercial 探测到能力关闭后严禁再请求 /shared-assets/* 产生 404');
  assert.equal(capRes.track, FT_WATER2_TRACKS.GERSTNER_FALLBACK);
  assert.equal(ncCtrl.getDiagnostics().oceanSeq.fetch404Count, 0);
  ncCtrl.dispose();
});

test('TC-D136-04: 统一光学四大特性（波峰翡翠 SSS / 光谱吸收 / 防穿帮折射 / 浅水消波）、Three 挂载 4 轮 +0/+0 与代码卫生门禁', () => {
  const backlitCrest = evaluateFtWater2OpticsCpu({
    waterSurfaceY: 0, bedWorldY: -4.5, refractedBedWorldY: -4.6,
    crestHeight: 0.85, normalWS: [0, 0.92, 0.39], viewDirWS: [0, 0.25, 0.968], sunDirWS: [0, 0.26, -0.965],
  });
  const backSideTrough = evaluateFtWater2OpticsCpu({
    waterSurfaceY: 0, bedWorldY: -4.5, refractedBedWorldY: -4.6,
    crestHeight: -0.05, normalWS: [0, 0.98, -0.18], viewDirWS: [0, 0.25, 0.968], sunDirWS: [0, 0.26, 0.965],
  });
  assert.ok(backlitCrest.sssFactor > backSideTrough.sssFactor * 5.0, '迎光高浪尖 SSS 强度必须显著高于顺光波谷');
  assert.ok(backlitCrest.sssRadiance[1] > backlitCrest.sssRadiance[0] * 4.0, '翡翠波峰 SSS 绿/青通道应强于红通道');
  assert.ok(
    backlitCrest.transmittanceRgb[0] < backlitCrest.transmittanceRgb[1] &&
    backlitCrest.transmittanceRgb[1] < backlitCrest.transmittanceRgb[2],
    'Beer-Lambert 光谱水深吸收必须满足 T_R < T_G < T_B'
  );

  // 前景礁柱防穿帮守卫 + 浅滩消波
  const pillarGuard = evaluateFtWater2OpticsCpu({
    waterSurfaceY: 0.0, bedWorldY: -1.6, refractedBedWorldY: 1.25, refractionOffsetUv: [0.03, -0.02],
  });
  assert.equal(pillarGuard.foregroundOccluded, true, '出水礁柱高于水面时必须触发防穿帮守卫');
  assert.deepEqual(pillarGuard.appliedRefractionUv, [0, 0]);

  const veryShallow = evaluateFtWater2OpticsCpu({ waterSurfaceY: 0, bedWorldY: -0.15, shallowDampDepth: 2.2 });
  assert.ok(veryShallow.shallowWaveScale < 0.02, '极浅滩波高衰减系数应趋近 0，防止巨浪硬插干沙滩');

  // Three.js 挂载器 4 轮创建/切换/销毁显存 +0/+0
  const mock = createMockThreeTracker();
  const mockRenderer = {
    getDrawingBufferSize: () => ({ x: 640, y: 360 }),
    getRenderTarget: () => null,
    setRenderTarget() {},
    render() {},
  };
  for (let r = 0; r < 4; r += 1) {
    const m = mountFtWater2ToThree({
      THREE: mock.THREE,
      controllerOptions: { noCommercial: true, preferredTrack: FT_WATER2_TRACKS.FFT_WEBGPU, liveCpuFftBridgeResolution: 32 },
    });
    m.update(0.016, { position: { x: 4, y: 3, z: 12 } });
    m.renderWithRefraction(mockRenderer, {}, { position: { x: 4, y: 3, z: 12 }, near: 0.25, far: 1000 });
    m.setEnabled(false);
    assert.deepEqual(mock.counts(), { liveGeo: 0, liveMat: 0, liveTex: 0, liveRt: 0 });
    m.setEnabled(true);
    m.dispose();
    assert.deepEqual(mock.counts(), { liveGeo: 0, liveMat: 0, liveTex: 0, liveRt: 0 });
  }

  // 全量水体代码卫生门禁（<=420L + 头部预算对齐 + 0 空 catch + 0 盘符 + 0 外网 CDN）
  const auditedFiles = [
    'rendering/water/FtCrestClipmapGrid.js',
    'rendering/water/OceanJonswapStockhamMath.js',
    'rendering/water/WebGpuOceanFftCompute.js',
    'rendering/water/OceanSequenceWaterSystem.js',
    'rendering/water/FtWater2DualTrackController.js',
    'rendering/water/FtWater2OpticsMath.js',
    'rendering/water/FtWater2OpticalShaders.js',
    'rendering/water/FtWater2ThreeMounter.js',
    'rendering/water/index.js',
    'examples/dev-server.mjs',
    'examples/showcase-catalog.js',
  ];
  for (const rel of auditedFiles) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;
    assert.ok(lines <= 420, `${rel} 行数 ${lines} 超出 420L 红线`);
    const budgetMatch = /<=(\d+)L/.exec(txt.split('\n')[0] || '');
    if (budgetMatch) {
      assert.ok(lines <= Number(budgetMatch[1]), `${rel} 行数 ${lines} 超出文件头声明预算 <=${budgetMatch[1]}L`);
    }
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁存在空 catch`);
    assert.equal(/(?:[A-Za-z]:\\|file:\/\/\/[A-Za-z]:)/i.test(txt), false, `${rel} 严禁包含盘符路径`);
    assert.equal(/https?:\/\/(?:cdn\.|unpkg\.|esm\.sh|jsdelivr)/i.test(txt), false, `${rel} 严禁引用外网 CDN`);
  }
});
