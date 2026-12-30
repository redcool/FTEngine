// WebGpuSimpleDofPass.js — 1:1 对齐 PowerPost/SimpleDOF.shader 的线性深度双端模糊 WebGPU L0 组件（<=260L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer、稳态 0.00 BindGroup/帧：
//   - Reversed-Z 精确还原真实相机米制线性深度 linearDepthM；
//   - [focusDistance - depthRange, focusDistance + depthRange] 中间清晰焦段 + 前景/背景两头严格对称平滑模糊；
//   - 支持 _Debug 焦段可视化调试模式（模糊区叠加半透红/暗化，清晰带保持原色）与 atmosphere-post.json 实时热更新。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import { WGSL_WEBGPU_SIMPLE_DOF_COMPUTE, WGSL_WEBGPU_SIMPLE_DOF_UPSAMPLE } from './WebGpuSimplePostShaders.js';

const numOr = (v, fb) => (v !== undefined && v !== null && Number.isFinite(Number(v))) ? Number(v) : fb;
const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));

function smoothstepCpu(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 从 Reversed-Z（或标准正向 Z）硬件深度缓冲精确还原相机空间米制线性深度（与 WGSL 逐指令同源）。 */
export function reconstructLinearEyeDepthCpu(rawDepth, nearPlane = 0.25, farPlane = 1000.0, reversedZ = true) {
  const n = Math.max(0.01, Number(nearPlane) || 0.25);
  const f = Math.max(n + 1.0, Number(farPlane) || 1000.0);
  const d = clamp(Number(rawDepth) || 0, 0, 1);
  if (reversedZ && d <= 0.00001) return f;
  if (!reversedZ && d >= 0.99999) return f;
  const z01 = reversedZ ? 1.0 - d : d;
  return (n * f) / Math.max(f - z01 * (f - n), 1e-5);
}

/** 计算 PowerPost/SimpleDOF.shader 双端对称模糊混合率 rate ∈ [0, 1]（焦内清晰带严格为 0，前景与远景严格对称）。 */
export function evaluatePowerSimpleDofRateCpu(linearDepthM, {
  focusDistance = 26.0,
  depthRange = 7.0,
  transitionMeters = 12.0,
} = {}) {
  const excessM = Math.max(Math.abs(Number(linearDepthM) - Number(focusDistance)) - Math.max(0, Number(depthRange)), 0.0);
  const scaled = clamp((excessM / Math.max(0.25, Number(transitionMeters) || 12.0)) * 0.1, 0.0, 1.0);
  return smoothstepCpu(0.0001, 0.1, scaled);
}

/** CPU 同源求值 PowerPost SimpleDOF 最终像素颜色（含 _Debug 半透红/暗化焦段可视化）。 */
export function evaluatePowerSimpleDofPixelCpu({
  sharpRgb = [1, 1, 1],
  blurredRgb = [0.5, 0.5, 0.5],
  linearDepthM = 26.0,
  focusDistance = 26.0,
  depthRange = 7.0,
  transitionMeters = 12.0,
  debugMode = false,
} = {}) {
  const rate = evaluatePowerSimpleDofRateCpu(linearDepthM, { focusDistance, depthRange, transitionMeters });
  const target = debugMode
    ? [blurredRgb[0] * 0.14 + 0.85, blurredRgb[1] * 0.14 + 0.06, blurredRgb[2] * 0.14 + 0.08]
    : blurredRgb;
  return {
    rate,
    rgb: [
      sharpRgb[0] + (target[0] - sharpRgb[0]) * rate,
      sharpRgb[1] + (target[1] - sharpRgb[1]) * rate,
      sharpRgb[2] + (target[2] - sharpRgb[2]) * rate,
    ],
  };
}

function lookupDofBgCache(device, cache, pipe, entries, k1, k2, k3, k4, counterObj) {
  for (let i = 0; i < cache.length; i += 1) {
    const c = cache[i];
    if (c.k1 === k1 && c.k2 === k2 && c.k3 === k3 && c.k4 === k4) return c.bg;
  }
  const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
  counterObj.n += 1;
  if (cache.length >= 4) cache.shift();
  cache.push({ k1, k2, k3, k4, bg });
  return bg;
}

/** 创建惰性 WebGPU PowerPost SimpleDOF Pass（直连 atmosphere-post.json，2K/4K 自动 0.5x _BlurRT，稳态 0.00 BindGroup/帧）。 */
export function createWebGpuSimpleDofPass({
  device,
  configRegistry = getDefaultFtConfigRegistry(),
  enabled = undefined,
  autoHalfRes4k = undefined,
  mode = undefined,
  tapCount = undefined,
  focusDistance = undefined,
  depthRange = undefined,
  transitionMeters = undefined,
  blurSize = undefined,
  debugMode = undefined,
  focusDepthRz = undefined,
  focusRange = undefined,
  maxBlurPx = undefined,
} = {}) {
  const cfg0 = configRegistry.getDomain('atmosphere-post').simpleDof;
  let pipe = null, upPipe = null, uniGpu = null, upUniGpu = null, linSamp = null;
  let halfTex = null, halfView = null, hW = 0, hH = 0, lastHalfActive = false;
  const uF32 = new Float32Array(12), uUpF32 = new Float32Array(12);
  const fullBgCache = [], halfBgCache = [], upBgCache = [], bgCnt = { n: 0 };

  let isOn = Boolean(enabled ?? cfg0.enabled);
  let curAutoHalf4k = Boolean(autoHalfRes4k ?? cfg0.autoHalfRes4k ?? true);
  let curMode = Number(mode ?? cfg0.mode) | 0;
  let curTaps = Number(tapCount ?? cfg0.tapCount) | 0;
  let curFocusDist = clamp(numOr(focusDistance, numOr(cfg0.focusDistance, 26.0)), 0.25, 2000.0);
  let curDepthRange = clamp(numOr(depthRange, numOr(cfg0.depthRange, 7.0)), 0.0, 1000.0);
  let curTransitionM = clamp(numOr(transitionMeters, numOr(cfg0.transitionMeters, 12.0)), 0.25, 500.0);
  let curBlurSize = clamp(numOr(blurSize, numOr(cfg0.blurSize, 2.4)), 0.5, 10.0);
  let curDebug = Boolean(debugMode ?? cfg0.debugMode ?? false);
  let curFocusRz = clamp(numOr(focusDepthRz, numOr(cfg0.focusDepthRz, 0.15)), 0.001, 0.99);
  let curFocusRange = clamp(numOr(focusRange, numOr(cfg0.focusRange, 0.08)), 0.01, 0.5);
  let curMaxBlur = clamp(numOr(maxBlurPx, numOr(cfg0.maxBlurPx, 4.0)), 1.0, 12.0);
  let disposed = false;

  function releaseHalfTex() {
    if (halfTex) { halfTex.destroy(); halfTex = null; halfView = null; hW = 0; hH = 0; }
    halfBgCache.length = 0; upBgCache.length = 0;
  }

  function applyConfig(c, syncEnabled = true) {
    if (!c) return;
    if (syncEnabled && c.enabled !== undefined) isOn = Boolean(c.enabled);
    if (c.autoHalfRes4k !== undefined) curAutoHalf4k = Boolean(c.autoHalfRes4k);
    if (c.mode !== undefined) curMode = numOr(c.mode, curMode) | 0;
    if (c.tapCount !== undefined) curTaps = clamp(numOr(c.tapCount, curTaps) | 0, 0, 8);
    if (c.focusDistance !== undefined) curFocusDist = clamp(numOr(c.focusDistance, curFocusDist), 0.25, 2000.0);
    if (c.depthRange !== undefined) curDepthRange = clamp(numOr(c.depthRange, curDepthRange), 0.0, 1000.0);
    if (c.transitionMeters !== undefined) curTransitionM = clamp(numOr(c.transitionMeters, curTransitionM), 0.25, 500.0);
    if (c.blurSize !== undefined) curBlurSize = clamp(numOr(c.blurSize, curBlurSize), 0.5, 10.0);
    if (c.debugMode !== undefined) curDebug = Boolean(c.debugMode);
    if (c.focusDepthRz !== undefined) curFocusRz = clamp(numOr(c.focusDepthRz, curFocusRz), 0.001, 0.99);
    if (c.focusRange !== undefined) curFocusRange = clamp(numOr(c.focusRange, curFocusRange), 0.01, 0.5);
    if (c.maxBlurPx !== undefined) {
      curMaxBlur = clamp(numOr(c.maxBlurPx, curMaxBlur), 1.0, 12.0);
      if (c.blurSize === undefined) curBlurSize = clamp(curMaxBlur * 0.6, 0.5, 10.0);
    }
  }
  const unsub = configRegistry.onChange(({ domain, values, changedPath }) => {
    if (domain === 'atmosphere-post') applyConfig(values?.simpleDof, !changedPath || changedPath === '*' || changedPath === 'simpleDof.enabled');
  });

  function encode(encoder, {
    width, height, hdrSrcView, mergedDepthView, hdrDstView,
    nearPlane = 0.25, farPlane = 1000.0, halfResScale = undefined, tsFrame = null,
  }) {
    if (disposed || !isOn || !device || curMode === 0 || curTaps <= 0 || !hdrSrcView || !mergedDepthView || !hdrDstView) return false;
    const bufUsage = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);
    if (!pipe) {
      pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SIMPLE_DOF_COMPUTE }), entryPoint: 'main' } });
      uniGpu = device.createBuffer({ size: 48, usage: bufUsage });
      linSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    }
    const safeNear = Math.max(0.02, Number(nearPlane) || 0.25);
    const safeFar = Math.max(safeNear + 2.0, Number(farPlane) || 1000.0);
    const tapSteps = Math.max(1, Math.min(4, Math.ceil(curTaps * 0.5)));
    const isHighRes = width >= 2560 || height >= 1440 || (width * height) >= 3600000;
    const useHalf = halfResScale === 0.5 || (halfResScale === undefined && curAutoHalf4k && isHighRes);
    lastHalfActive = useHalf;
    const tsW = tsFrame?.passWrites?.('simple_dof');

    if (useHalf) {
      if (!upPipe) {
        upPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SIMPLE_DOF_UPSAMPLE }), entryPoint: 'main' } });
        upUniGpu = device.createBuffer({ size: 48, usage: bufUsage });
      }
      const nw = Math.max(2, Math.ceil(width / 2)), nh = Math.max(2, Math.ceil(height / 2));
      if (!halfTex || hW !== nw || hH !== nh) {
        releaseHalfTex();
        const texUsage = (globalThis.GPUTextureUsage?.STORAGE_BINDING ?? 8) | (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 4);
        hW = nw; hH = nh;
        halfTex = device.createTexture({ size: [nw, nh, 1], format: 'rgba16float', usage: texUsage });
        halfView = halfTex.createView();
      }
      uF32[0] = hW; uF32[1] = hH; uF32[2] = curFocusDist; uF32[3] = curDepthRange;
      uF32[4] = curMode; uF32[5] = tapSteps; uF32[6] = curBlurSize; uF32[7] = 2.0;
      uF32[8] = safeNear; uF32[9] = safeFar; uF32[10] = curTransitionM; uF32[11] = curDebug ? 1.0 : 0.0;
      device.queue.writeBuffer(uniGpu, 0, uF32);

      const p1 = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
      p1.setPipeline(pipe);
      p1.setBindGroup(0, lookupDofBgCache(device, halfBgCache, pipe, [
        { binding: 0, resource: { buffer: uniGpu } }, { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: mergedDepthView }, { binding: 3, resource: linSamp }, { binding: 4, resource: halfView },
      ], hdrSrcView, mergedDepthView, halfView, null, bgCnt));
      p1.dispatchWorkgroups(Math.ceil(hW / 8), Math.ceil(hH / 8), 1); p1.end();

      uUpF32[0] = width; uUpF32[1] = height; uUpF32[2] = curFocusDist; uUpF32[3] = curDepthRange;
      uUpF32[4] = safeNear; uUpF32[5] = safeFar; uUpF32[6] = curTransitionM; uUpF32[7] = curDebug ? 1.0 : 0.0;
      uUpF32[8] = curMode; uUpF32[9] = curBlurSize; uUpF32[10] = 0; uUpF32[11] = 0;
      device.queue.writeBuffer(upUniGpu, 0, uUpF32);
      const tsWUp = tsFrame?.passWrites?.('simple_dof');
      const p2 = encoder.beginComputePass(tsWUp ? { timestampWrites: tsWUp } : undefined);
      p2.setPipeline(upPipe);
      p2.setBindGroup(0, lookupDofBgCache(device, upBgCache, upPipe, [
        { binding: 0, resource: { buffer: upUniGpu } }, { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: mergedDepthView }, { binding: 3, resource: halfView },
        { binding: 4, resource: linSamp }, { binding: 5, resource: hdrDstView },
      ], hdrSrcView, mergedDepthView, halfView, hdrDstView, bgCnt));
      p2.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1); p2.end();
      return true;
    }

    if (halfTex) releaseHalfTex();
    uF32[0] = width; uF32[1] = height; uF32[2] = curFocusDist; uF32[3] = curDepthRange;
    uF32[4] = curMode; uF32[5] = tapSteps; uF32[6] = curBlurSize; uF32[7] = 1.0;
    uF32[8] = safeNear; uF32[9] = safeFar; uF32[10] = curTransitionM; uF32[11] = curDebug ? 1.0 : 0.0;
    device.queue.writeBuffer(uniGpu, 0, uF32);
    const pass = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, lookupDofBgCache(device, fullBgCache, pipe, [
      { binding: 0, resource: { buffer: uniGpu } }, { binding: 1, resource: hdrSrcView },
      { binding: 2, resource: mergedDepthView }, { binding: 3, resource: linSamp }, { binding: 4, resource: hdrDstView },
    ], hdrSrcView, mergedDepthView, hdrDstView, null, bgCnt));
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1); pass.end();
    return true;
  }

  return {
    encode,
    applyConfig,
    setParams: applyConfig,
    setEnabled: (v) => { isOn = Boolean(v); },
    setAutoHalfRes4k: (v) => { curAutoHalf4k = Boolean(v); if (!curAutoHalf4k) releaseHalfTex(); },
    setMode: (m) => { curMode = m | 0; },
    setTapCount: (t) => { curTaps = clamp(t | 0, 0, 8); },
    setFocusDistance: (m) => { curFocusDist = clamp(numOr(m, curFocusDist), 0.25, 2000.0); },
    setDepthRange: (m) => { curDepthRange = clamp(numOr(m, curDepthRange), 0.0, 1000.0); },
    setTransitionMeters: (m) => { curTransitionM = clamp(numOr(m, curTransitionM), 0.25, 500.0); },
    setBlurSize: (s) => { curBlurSize = clamp(numOr(s, curBlurSize), 0.5, 10.0); },
    setDebugMode: (flag) => { curDebug = Boolean(flag); },
    get isEnabled() { return isOn; },
    get isDebugMode() { return curDebug; },
    getStats: () => ({
      enabled: isOn, autoHalfRes4k: curAutoHalf4k, halfResActive: lastHalfActive,
      halfResSize: halfTex ? [hW, hH] : null, bindGroupCreateCount: bgCnt.n,
      mode: curMode, tapCount: curTaps,
      focusDistance: curFocusDist, depthRange: curDepthRange, transitionMeters: curTransitionM,
      blurSize: curBlurSize, debugMode: curDebug,
      focusDepthRz: curFocusRz, focusRange: curFocusRange, maxBlurPx: curMaxBlur,
    }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsub();
      releaseHalfTex();
      fullBgCache.length = 0;
      uniGpu?.destroy();
      upUniGpu?.destroy();
    },
  };
}
