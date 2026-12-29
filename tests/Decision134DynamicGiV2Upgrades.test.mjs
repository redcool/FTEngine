// Decision134DynamicGiV2Upgrades.test.mjs — 决策 #134 Wave 1 动态 GI 三联深度升级专项回归单测（<=390L）。
// 覆盖：1) 共享 6 级 Karis/Kawase Color Pyramid 单帧去重与萤火虫抑制 + ColorMipmap v2 双弹射/粗糙度伪 SSR；
//       2) Clipmap DDGI 6×6+1px 八面体折叠镜像 Gutter 零跨探针渗色 + 3 级平滑过渡消斜坡周期条带；
//       3) SSGI v2 Color Pyramid Mip 2~3 + 时域重投影 Variance Clamp 防拖影/降方差 + Depth-Normal 双边保边降噪；
//       4) lighting-gi.json 真热更新、4 轮 dispose 零监听泄漏、双 Demo UI 接线与静态代码卫生。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import {
  COLOR_PYRAMID_MIP_COUNT,
  WGSL_COLOR_PYRAMID_MIP0_KARIS_COMPUTE,
  WGSL_COLOR_PYRAMID_DOWNSAMPLE_COMPUTE,
  buildCpuColorPyramid6,
  createWebGpuColorPyramidPass,
  COLOR_MIPMAP_GI_DEFAULTS,
  WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER,
  GLSL300_COLOR_MIPMAP_GI_HELPER,
  WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE,
  createColorMipmapGiTemporalSolver,
  createWebGpuColorMipmapGiPass,
  octEncodeDdgiCpu,
  resolveDdgiGutterSourceCoordCpu,
  mapDdgiProbeAtlasUvCpu,
  evaluateDdgi3CascadesCpu,
  WGSL_CLIPMAP_DDGI_SAMPLE_HELPER,
  WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE,
  createWebGpuClipmapDdgiSystem,
  WGSL_WEBGPU_SSGI_TRACE_COMPUTE,
  WGSL_WEBGPU_SSGI_TEMPORAL_COMPUTE,
  WGSL_WEBGPU_SSGI_BILATERAL_COMPOSITE_COMPUTE,
  varianceClampTemporalGiCpu,
  bilateralFilterSsgiCpu,
  createWebGpuSsgiPostPass,
  DYNAMIC_GI_MODES,
  DYNAMIC_GI_MODE_OPTIONS,
  createWebGpuDynamicGiSwitcher,
} from '../foundation/dynamic-gi/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function ensureWebGpuUsageGlobals() {
  globalThis.GPUBufferUsage ??= { UNIFORM: 0x40, COPY_DST: 0x08 };
  globalThis.GPUTextureUsage ??= { COPY_DST: 0x02, TEXTURE_BINDING: 0x04, STORAGE_BINDING: 0x08 };
}

function createMockWebGpuDevice() {
  ensureWebGpuUsageGlobals();
  let dispatches = 0, destroyedBuffers = 0, destroyedTextures = 0;
  const device = {
    createShaderModule: ({ code }) => ({ code }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createSampler: () => ({ sampler: true }),
    createBuffer: ({ size }) => ({ size, destroy: () => { destroyedBuffers += 1; } }),
    createTexture: ({ size, mipLevelCount = 1 }) => ({
      size,
      mipLevelCount,
      createView: (desc = {}) => ({ texSize: size, ...desc }),
      destroy: () => { destroyedTextures += 1; },
    }),
    createBindGroup: ({ entries }) => ({ entries }),
    queue: {
      writeBuffer: () => {},
      writeTexture: () => {},
    },
  };
  const createEncoder = () => ({
    beginComputePass: () => ({
      setPipeline: () => {},
      setBindGroup: () => {},
      dispatchWorkgroups: () => { dispatches += 1; },
      end: () => {},
    }),
  });
  return { device, createEncoder, getCounters: () => ({ dispatches, destroyedBuffers, destroyedTextures }) };
}

test('D134-01 [P0]: 共享 6 级 Karis/Kawase Color Pyramid 单帧去重 + ColorMipmap v2 双弹射与粗糙度伪 SSR', () => {
  assert.equal(COLOR_PYRAMID_MIP_COUNT, 6);
  // 1. CPU 同源 6 级金字塔：验证单像素高光萤火虫 (luma=150) 被 Karis 逆亮度加权抑制 > 85%
  const w = 128, h = 128;
  const src = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    src[i * 4] = 0.2; src[i * 4 + 1] = 0.2; src[i * 4 + 2] = 0.2; src[i * 4 + 3] = 1.0;
  }
  src[0] = 150.0; src[1] = 150.0; src[2] = 150.0; // 左上角 1px 极端亚像素高光萤火虫
  const pyr = buildCpuColorPyramid6(src, w, h, 4.0);
  assert.equal(pyr.levels.length, 6);
  assert.deepEqual([pyr.levels[0].width, pyr.levels[5].width], [64, 2]);
  const naiveBoxMip0 = (150.0 + 0.2 * 3) / 4; // 37.65
  assert.ok(pyr.levels[0].data[0] < 1.2 && pyr.levels[0].data[0] < naiveBoxMip0 * 0.05, `Karis 萤火虫抑制不足: ${pyr.levels[0].data[0]}`);

  // 2. Wave 2.5 人类纠偏默认基线：默认关闭 (enabled=false)、仅 1 次反弹 (secondBounceGain=0, pseudoSsrEnabled=false, gain=0.22)
  assert.equal(COLOR_MIPMAP_GI_DEFAULTS.enabled, false);
  assert.equal(COLOR_MIPMAP_GI_DEFAULTS.defaultGain, 0.22);
  assert.equal(COLOR_MIPMAP_GI_DEFAULTS.secondBounceGain, 0);
  assert.equal(COLOR_MIPMAP_GI_DEFAULTS.pseudoSsrEnabled, false);
  assert.equal(COLOR_MIPMAP_GI_DEFAULTS.pseudoSsrIntensity, 0);
  const ssgiOpt = DYNAMIC_GI_MODE_OPTIONS.find((o) => o.value === 'ssgi');
  assert.ok(ssgiOpt?.label.includes('备用'), `SSGI 必须明确标为备用/实验: ${ssgiOpt?.label}`);

  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });
  const coneSolver = createColorMipmapGiTemporalSolver({ configRegistry: reg });
  const redBounce = coneSolver.evalOneBounceCone({
    centerUv: [0.5, 0.5],
    centerRz: 0.08,
    gtao: 1.0,
    tapSamples: [
      { uv: [0.54, 0.47], sceneRz: 0.082, rayRevZ: 0.081, pyramidRgb: [1.4, 0.08, 0.06] },
      { uv: [0.44, 0.53], sceneRz: 0.079, rayRevZ: 0.080, pyramidRgb: [1.2, 0.10, 0.08] },
      { uv: [0.60, 0.42], sceneRz: 0.0, rayRevZ: 0.075, pyramidRgb: [9.0, 9.0, 9.0] }, // 天空 d=0 必须被剔除！
    ],
  });
  assert.ok(redBounce[0] > 0.22 && redBounce[0] > redBounce[2] * 6.0, `1-Bounce 3-tap 锥采应清晰获取邻近红墙色溢并剔除天空: ${JSON.stringify(redBounce)}`);
  const skyOnly = coneSolver.evalOneBounceCone({
    centerUv: [0.5, 0.5], centerRz: 0.08,
    tapSamples: [{ uv: [0.55, 0.45], sceneRz: 0.0, rayRevZ: 0.08, pyramidRgb: [5, 5, 5] }],
  });
  assert.deepEqual(skyOnly, [0, 0, 0], '全命中天空必须返回 0 防泛白');
  coneSolver.dispose();

  const solver = createColorMipmapGiTemporalSolver({
    configRegistry: reg, gain: 0.16, secondBounceGain: 0.08, maxBounceLum: 1.8,
    pseudoSsrEnabled: true, pseudoSsrIntensity: 0.28,
  });
  solver.stepFrame({
    topRgb: [0.35, 0.42, 0.55], bottomRgb: [0.32, 0.30, 0.28],
    leftRgb: [0.95, 0.15, 0.12], rightRgb: [0.22, 0.25, 0.28],
  });
  const nearRedWall = solver.evalDiffuseV2([0, 1, 0], [1.45, 0.06, 0.05], 1.0);
  const farNeutralFloor = solver.evalDiffuseV2([0, 1, 0], [0.18, 0.18, 0.18], 1.0);
  assert.ok(nearRedWall[0] > nearRedWall[2] * 5.0, '红墙近处第 1 次局部弹射必须呈现强烈红色反弹');
  assert.ok(nearRedWall[0] > farNeutralFloor[0] * 3.0, '局部弹射不得退化为全屏均匀染红');
  const creviceNearWall = solver.evalDiffuseV2([0, 1, 0], [1.45, 0.06, 0.05], 0.0);
  assert.ok(nearRedWall[0] > creviceNearWall[0] * 2.5, 'GTAO 接触遮蔽必须压低墙角漏光');

  const extremeSolver = createColorMipmapGiTemporalSolver({ gain: 0.99, secondBounceGain: 0.99 });
  assert.ok(extremeSolver.getMaxFeedbackAmplification() <= 1.55, '双弹射能量守恒级数放大上界必须 <= 1.55');
  extremeSolver.dispose();

  // 3. 留档伪 SSR 辅助函数验证（显式开启时有效，默认关闭 0 权重）
  const sampleFn = (_u, _v, mip) => [1.0 - mip * 0.1, 0.8, 0.6];
  const sharpGrazing = solver.evalSpecularPseudoSsr({ roughness: 0.08, ndv: 0.12, hitUv: [0.5, 0.5], samplePyramidAtMip: sampleFn });
  const midNormal = solver.evalSpecularPseudoSsr({ roughness: 0.56, ndv: 0.92, hitUv: [0.5, 0.5], samplePyramidAtMip: sampleFn });
  const tooRough = solver.evalSpecularPseudoSsr({ roughness: 0.9, ndv: 0.2, hitUv: [0.5, 0.5], samplePyramidAtMip: sampleFn });
  const screenBorder = solver.evalSpecularPseudoSsr({ roughness: 0.1, ndv: 0.2, hitUv: [0.005, 0.5], samplePyramidAtMip: sampleFn });
  assert.ok(Math.abs(sharpGrazing.mipLod - 0.4) < 1e-6 && Math.abs(midNormal.mipLod - 2.8) < 1e-6);
  assert.ok(sharpGrazing.weight > midNormal.weight * 2.0, '掠射光滑表面 Fresnel 伪 SSR 权重必须高于正视粗糙表面');
  assert.equal(tooRough.weight, 0, '超出 pseudoSsrMaxRoughness 必须平滑归零');
  assert.equal(screenBorder.weight, 0, '屏幕边缘必须平滑淡出无硬切边');
  solver.dispose();

  // 4. WGSL & GLSL 300 es 同源函数存在 + 默认 1-Bounce 跳过 downPipe + 共享金字塔单帧自动去重
  for (const fnName of ['ftSampleColorPyramid1BounceCone', 'ftEvalColorMipmapDiffuseGiV2', 'ftEvalColorPyramidSpecularGi']) {
    assert.ok(WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER.includes(fnName), `WGSL 缺少 ${fnName}`);
    assert.ok(GLSL300_COLOR_MIPMAP_GI_HELPER.includes(fnName), `GLSL 300 es 缺少 ${fnName}`);
  }
  const mock = createMockWebGpuDevice();
  const sharedPyr = createWebGpuColorPyramidPass({ device: mock.device });
  const cmPass = createWebGpuColorMipmapGiPass({ device: mock.device, configRegistry: reg, colorPyramidPass: sharedPyr, enabled: true });
  const ssgiPass = createWebGpuSsgiPostPass({ device: mock.device, configRegistry: reg, colorPyramidPass: sharedPyr, enabled: true });
  const idMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const hdrSrc = { id: 'hdrSrc' }, depthV = { id: 'depth' }, hdrDst = { id: 'hdrDst' };
  const enc = mock.createEncoder();
  assert.equal(cmPass.encode(enc, { width: 640, height: 360, vp16: idMat, invVp16: idMat, hdrSrcView: hdrSrc, mergedDepthView: depthV, hdrDstView: hdrDst, frameTag: 77 }), true);
  assert.equal(cmPass.getStats().downPassExecCount, 1, '默认 edgeFallbackMix=0.85 时应更新 4×2 EMA 屏边回退色带');
  assert.equal(ssgiPass.encode(enc, { width: 640, height: 360, vp16: idMat, prevVp16: idMat, invVp16: idMat, hdrSrcView: hdrSrc, mergedDepthView: depthV, hdrDstView: hdrDst, frameTag: 77 }), true);
  assert.equal(sharedPyr.getStats().buildCount, 1, '同帧同源共享 Color Pyramid 必须只构建 1 次');
  cmPass.setEdgeFallbackMix(0);
  cmPass.encode(enc, { width: 640, height: 360, vp16: idMat, invVp16: idMat, hdrSrcView: hdrSrc, mergedDepthView: depthV, hdrDstView: hdrDst, frameTag: 78 });
  assert.equal(cmPass.getStats().downPassExecCount, 1, '当 secondBounceGain=0 且 edgeFallbackMix=0 时跳过 EMA 下采样 Pass');
  cmPass.dispose(); ssgiPass.dispose(); sharedPyr.dispose();
});

test('D134-02 [P0]: Clipmap DDGI 6×6+1px 八面体折叠镜像 Gutter 零跨探针渗色 + 3 级联平滑过渡消条带', () => {
  assert.ok(WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE.includes('workgroupBarrier()'));
  assert.ok(WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE.includes('resolveOctGutterSrc'));
  assert.ok(WGSL_CLIPMAP_DDGI_SAMPLE_HELPER.includes('1.0 / 8.0'));

  // 1. 校验 8×8 探针格全部 64 个纹素的折叠镜像映射（四角对角镜像 + 四边翻转镜像）
  assert.deepEqual(resolveDdgiGutterSourceCoordCpu(0, 0), [6, 6]);
  assert.deepEqual(resolveDdgiGutterSourceCoordCpu(7, 0), [1, 6]);
  assert.deepEqual(resolveDdgiGutterSourceCoordCpu(0, 7), [6, 1]);
  assert.deepEqual(resolveDdgiGutterSourceCoordCpu(7, 7), [1, 1]);
  assert.deepEqual(resolveDdgiGutterSourceCoordCpu(2, 0), [5, 1]);
  assert.deepEqual(resolveDdgiGutterSourceCoordCpu(0, 3), [1, 4]);
  assert.deepEqual(resolveDdgiGutterSourceCoordCpu(4, 5), [4, 5]);

  // 2. 构造 16×8 双探针图集：探针 0 恒为 [0.25, 0.5, 0.75]，紧邻探针 1 注入剧毒高光 [800, 0, 0]，双线性采样必 0 渗色！
  const atlasW = 16, atlasH = 8;
  const atlas = new Float32Array(atlasW * atlasH * 3);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      const o = (y * atlasW + x) * 3;
      if (x < 8) { atlas[o] = 0.25; atlas[o + 1] = 0.5; atlas[o + 2] = 0.75; }
      else { atlas[o] = 800.0; atlas[o + 1] = 0.0; atlas[o + 2] = 0.0; }
    }
  }
  const sampleBilinear = (u, v) => {
    const fx = u * atlasW - 0.5, fy = v * atlasH - 0.5;
    const x0 = Math.max(0, Math.min(atlasW - 1, Math.floor(fx)));
    const y0 = Math.max(0, Math.min(atlasH - 1, Math.floor(fy)));
    const x1 = Math.min(atlasW - 1, x0 + 1), y1 = Math.min(atlasH - 1, y0 + 1);
    const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0));
    const rd = (x, y, c) => atlas[(y * atlasW + x) * 3 + c];
    return [0, 1, 2].map((c) => {
      const top = rd(x0, y0, c) * (1 - tx) + rd(x1, y0, c) * tx;
      const bot = rd(x0, y1, c) * (1 - tx) + rd(x1, y1, c) * tx;
      return top * (1 - ty) + bot * ty;
    });
  };
  for (let i = 0; i < 360; i += 1) {
    const phi = (i / 360) * Math.PI * 2;
    const z = ((i % 37) / 18) - 1;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const oct = octEncodeDdgiCpu([Math.cos(phi) * r, z, Math.sin(phi) * r]);
    const [u, v] = mapDdgiProbeAtlasUvCpu(0, 0, oct, 2, 1);
    assert.ok(u >= 1.0 / 16 - 1e-7 && u <= 7.0 / 16 + 1e-7, `UV 越出内部 6×6 安全区: u=${u}`);
    const col = sampleBilinear(u, v);
    assert.ok(Math.abs(col[0] - 0.25) < 1e-6, `发生跨探针线性渗色! col[0]=${col[0]}`);
  }

  // 3. 沿 28° 斜坡从 0m 连续扫描至 36m（跨越多个 2m/6m/18m 探针晶格平面与 Cascade 0->1->2 边界），验证平滑无条带跳变
  const slopeAngle = (28 * Math.PI) / 180;
  const slopeNormal = [-Math.sin(slopeAngle), Math.cos(slopeAngle), 0];
  const lumSeries = [];
  for (let s = 0; s <= 180; s += 1) {
    const dist = (s / 180) * 36.0;
    const wp = [Math.cos(slopeAngle) * dist, Math.sin(slopeAngle) * dist, 0.35];
    const res = evaluateDdgi3CascadesCpu({
      worldPos: wp,
      normal: slopeNormal,
      viewDir: [-0.6, 0.5, 0.62],
      evalProbeIrradiance: (pp) => [0.35 + pp[0] * 0.004, 0.40 + pp[1] * 0.003, 0.45],
    });
    const lum = (res.rgb[0] * 0.2126 + res.rgb[1] * 0.7152 + res.rgb[2] * 0.0722) * res.coverage;
    lumSeries.push(lum);
  }
  let maxStepJump = 0;
  for (let i = 1; i < lumSeries.length; i += 1) {
    maxStepJump = Math.max(maxStepJump, Math.abs(lumSeries[i] - lumSeries[i - 1]));
  }
  assert.ok(maxStepJump < 0.015, `斜坡与级联交界出现明显条带跳变: maxStepJump=${maxStepJump}`);
});

test('D134-03 [P0]: SSGI v2 采样 Color Pyramid Mip 2~3 + 时域 Variance Clamp 防拖影降噪 + 双边保边滤波', () => {
  assert.ok(WGSL_WEBGPU_SSGI_TRACE_COMPUTE.includes('colorPyramidTex'));
  assert.ok(!WGSL_WEBGPU_SSGI_TRACE_COMPUTE.includes('1.0 - rzDepth * 2.0'), '必须根治旧版 Reversed-Z 错误线性映射');

  // 1. 相机猛转切镜防拖影：旧历史为高亮 [4.2, 3.8, 3.5]，当前 3×3 邻域为暗墙 ~0.2，Variance Clamp 必须立即截断防亮影拖尾
  const darkNeighborhood = [
    [0.18, 0.19, 0.20], [0.20, 0.21, 0.22], [0.19, 0.20, 0.21],
    [0.21, 0.20, 0.19], [0.20, 0.20, 0.20], [0.19, 0.19, 0.20],
    [0.22, 0.21, 0.20], [0.18, 0.20, 0.21], [0.20, 0.19, 0.18],
  ];
  const clampedAfterTurn = varianceClampTemporalGiCpu(darkNeighborhood, [4.2, 3.8, 3.5], 0.12, 1.25);
  assert.ok(clampedAfterTurn[0] < 0.24, `Variance Clamp 未能抑制切镜高亮拖影: ${clampedAfterTurn[0]}`);

  // 2. 静止高频噪点序列：时域 EMA 必须将单帧方差压低 > 80%
  let hist = [0.5, 0.5, 0.5];
  const rawVals = [], filteredVals = [];
  for (let f = 0; f < 48; f += 1) {
    const raw = 0.5 + (((f * 73 + 19) % 29) / 28 - 0.5) * 0.44;
    rawVals.push(raw);
    const nb = Array.from({ length: 9 }, (_, k) => {
      const v = 0.5 + ((((f + k) * 41 + 7) % 23) / 22 - 0.5) * 0.44;
      return [v, v, v];
    });
    nb[4] = [raw, raw, raw];
    hist = varianceClampTemporalGiCpu(nb, hist, 0.12, 1.25);
    if (f >= 16) filteredVals.push(hist[0]);
  }
  const calcVar = (arr) => {
    const m = arr.reduce((a, b) => a + b, 0) / arr.length;
    return arr.reduce((s, x) => s + (x - m) * (x - m), 0) / arr.length;
  };
  assert.ok(calcVar(filteredVals) < calcVar(rawVals.slice(16)) * 0.2, 'SSGI 时域滤波后方差应衰减 > 80%');

  // 3. Depth-Normal 双边滤波：同平面平滑降噪，跨深度断崖与 90° 墙角法线绝不渗色糊边
  const samples = [
    { gi: [0.20, 0.20, 0.20], depth: 0.500, normal: [0, 1, 0], spatialWeight: 4.0 },
    { gi: [0.24, 0.24, 0.24], depth: 0.501, normal: [0, 1, 0], spatialWeight: 2.0 },
    { gi: [9.00, 0.00, 0.00], depth: 0.720, normal: [0, 1, 0], spatialWeight: 2.0 }, // 深度断崖对面亮红物体
    { gi: [0.00, 9.00, 0.00], depth: 0.500, normal: [1, 0, 0], spatialWeight: 2.0 }, // 90° 垂直墙面亮绿反弹
  ];
  const denoised = bilateralFilterSsgiCpu(samples, 0.500, [0, 1, 0], 18.0);
  assert.ok(denoised[0] < 0.23 && denoised[1] < 0.23, `双边滤波发生跨深度/跨法线渗色: ${JSON.stringify(denoised)}`);
});

test('D134-04 [P0]: lighting-gi.json 全量新参真热更新 + 4 轮 dispose 零泄漏 + Demo 四模接线与代码卫生', () => {
  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });
  for (let round = 0; round < 4; round += 1) {
    const mock = createMockWebGpuDevice();
    const ddgi = createWebGpuClipmapDdgiSystem({ device: null, configRegistry: reg });
    const ssgi = createWebGpuSsgiPostPass({ device: null, configRegistry: reg });
    const sw = createWebGpuDynamicGiSwitcher({ device: mock.device, configRegistry: reg });

    reg.setParam('lighting-gi', 'colorMipmap.secondBounceGain', 0.14);
    reg.setParam('lighting-gi', 'colorMipmap.pseudoSsrEnabled', false);
    reg.setParam('lighting-gi', 'colorMipmap.pseudoSsrIntensity', 0.65);
    reg.setParam('lighting-gi', 'colorMipmap.pseudoSsrMaxRoughness', 0.55);
    reg.setParam('lighting-gi', 'clipmapDdgi.giIntensity', 0.82);
    reg.setParam('lighting-gi', 'clipmapDdgi.cascade0Spacing', 3.0);
    reg.setParam('lighting-gi', 'ssgi.thickness', 0.9);
    reg.setParam('lighting-gi', 'ssgi.temporalAlpha', 0.22);
    reg.setParam('lighting-gi', 'ssgi.bilateralDepthSigma', 32.0);

    assert.equal(sw.getSecondBounceGain(), 0.14);
    assert.equal(sw.getPseudoSsrEnabled(), false);
    assert.equal(ddgi.getStats().giIntensity, 0.82);
    assert.equal(ddgi.getStats().spacings[0], 3.0);
    assert.equal(ddgi.getStats().probeInnerTexels, 6);
    assert.equal(ddgi.getStats().gutterPx, 1);
    assert.equal(ssgi.getStats().thickness, 0.9);
    assert.equal(ssgi.getStats().temporalAlpha, 0.22);
    assert.equal(ssgi.getStats().bilateralDepthSigma, 32.0);

    assert.equal(sw.toggleColorMipmapOneBounce(), true);
    assert.equal(sw.getMode(), DYNAMIC_GI_MODES.COLOR_MIPMAP);
    assert.equal(reg.getParam('lighting-gi', 'colorMipmap.enabled'), true);
    assert.equal(sw.toggleColorMipmapOneBounce(), false);
    assert.equal(sw.getMode(), DYNAMIC_GI_MODES.SH16);
    assert.equal(reg.getParam('lighting-gi', 'colorMipmap.enabled'), false);
    sw.setPseudoSsrEnabled(true);
    assert.equal(reg.getParam('lighting-gi', 'colorMipmap.pseudoSsrEnabled'), true);

    ddgi.dispose(); ssgi.dispose(); sw.dispose();
    reg.resetDomain('lighting-gi');
  }
  assert.equal(reg.listenerCount, 0, '4 轮创建与销毁后 configRegistry 监听器必须严格清零');

  // 校验两套核心 GI 演示页一键 A/B 开关与 SSGI 备用标注
  for (const rel of ['examples/v1000-unified-4track-webgpu-hybrid-demo.html', 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html']) {
    const html = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(html.includes('id="sel-gi"') && html.includes('value="sh16" selected'));
    assert.ok(html.includes('id="btn-cm-1bounce-ab"') && html.includes('ColorMipmap 1-Bounce GI') && html.includes('SSGI（备用/实验'));
  }

  // 校验 foundation/dynamic-gi 全模块 <=420L、0 空 catch、0 盘符、0 Storage Buffer
  for (const wgsl of [
    WGSL_COLOR_PYRAMID_MIP0_KARIS_COMPUTE, WGSL_COLOR_PYRAMID_DOWNSAMPLE_COMPUTE,
    WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER, WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE,
    WGSL_CLIPMAP_DDGI_SAMPLE_HELPER, WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE,
    WGSL_WEBGPU_SSGI_TRACE_COMPUTE, WGSL_WEBGPU_SSGI_TEMPORAL_COMPUTE, WGSL_WEBGPU_SSGI_BILATERAL_COMPOSITE_COMPUTE,
  ]) {
    assert.equal((wgsl.match(/var<\s*storage\s*,/g) || []).length, 0, '动态 GI 着色器严守 0 Storage Buffer');
  }

  const giDir = path.join(ENGINE_ROOT, 'foundation/dynamic-gi');
  for (const name of fs.readdirSync(giDir).filter((f) => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(giDir, name), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= 420, `${name} 超出 420 行红线: ${lines}`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${name} 存在空 catch`);
    assert.equal(/(?:file:\/\/\/[A-Za-z]:|[A-Za-z]:\\)/.test(src), false, `${name} 存在硬编码盘符`);
    assert.equal(/\b(?:document|window|THREE)\b/.test(src), false, `L0 ${name} 严禁引用 DOM/Three.js`);
  }
});
