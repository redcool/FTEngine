// WebGpuSsgiPostPass.js — 决策 #134 SSGI v2 屏幕空间全局光后处理（共享 Color Pyramid Mip 2~3 + R2/厚度追踪 + 时域重投影 Variance Clamp + 双边保边降噪，L0 · <=260L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer、直连 lighting-gi.json 6 参真热更新。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import { createWebGpuColorPyramidPass } from './WebGpuColorPyramidPass.js';
import {
  WGSL_WEBGPU_SSGI_TRACE_COMPUTE,
  WGSL_WEBGPU_SSGI_TEMPORAL_COMPUTE,
  WGSL_WEBGPU_SSGI_BILATERAL_COMPOSITE_COMPUTE,
  WGSL_WEBGPU_SSGI_POST_COMPUTE,
} from './SsgiDenoiseShaders.js';

export {
  WGSL_WEBGPU_SSGI_TRACE_COMPUTE,
  WGSL_WEBGPU_SSGI_TEMPORAL_COMPUTE,
  WGSL_WEBGPU_SSGI_BILATERAL_COMPOSITE_COMPUTE,
  WGSL_WEBGPU_SSGI_POST_COMPUTE,
};

/** CPU 同源 3×3 邻域 Variance Clamp 时域重投影滤波器（供无头单测严格验证防闪烁收敛与切镜防拖影）。 */
export function varianceClampTemporalGiCpu(neighborhood3x3Rgb, historyRgb, alpha = 0.12, gamma = 1.25) {
  const m1 = [0, 0, 0], m2 = [0, 0, 0];
  const n = Math.max(1, neighborhood3x3Rgb.length);
  for (let i = 0; i < n; i += 1) {
    const c = neighborhood3x3Rgb[i];
    for (let k = 0; k < 3; k += 1) { m1[k] += c[k]; m2[k] += c[k] * c[k]; }
  }
  for (let k = 0; k < 3; k += 1) { m1[k] /= n; m2[k] /= n; }
  const cur = neighborhood3x3Rgb[Math.floor(n / 2)] || m1;
  const a = Math.max(0.02, Math.min(1.0, Number(alpha) || 0.12));
  const out = [0, 0, 0];
  for (let k = 0; k < 3; k += 1) {
    const sigma = Math.sqrt(Math.max(0, m2[k] - m1[k] * m1[k]));
    const lo = Math.max(0, m1[k] - gamma * sigma);
    const hi = m1[k] + gamma * sigma;
    const clampedHist = Math.max(lo, Math.min(hi, historyRgb[k]));
    out[k] = clampedHist + (cur[k] - clampedHist) * a;
  }
  return out;
}

/** CPU 同源 Depth-Normal 双边保边降噪器（供无头单测验证法线/深度边缘零糊边与平面噪点方差大幅衰减）。 */
export function bilateralFilterSsgiCpu(samples, centerDepth, centerNormal, depthSigma = 18.0) {
  const sum = [0, 0, 0];
  let wSum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    const spatialW = s.spatialWeight ?? 1.0;
    const depthW = Math.exp(-Math.abs(s.depth - centerDepth) * depthSigma * 45.0);
    const dotN = Math.max(0, s.normal[0] * centerNormal[0] + s.normal[1] * centerNormal[1] + s.normal[2] * centerNormal[2]);
    const normW = Math.pow(dotN, 8);
    const w = spatialW * depthW * normW;
    sum[0] += s.gi[0] * w; sum[1] += s.gi[1] * w; sum[2] += s.gi[2] * w;
    wSum += w;
  }
  const inv = 1 / Math.max(1e-5, wSum);
  return [sum[0] * inv, sum[1] * inv, sum[2] * inv];
}

/** 创建独立可开关 WebGPU SSGI v2 后处理 Pass（共享 Color Pyramid Mip 2~3 + 时域重投影 + 双边降噪）。 */
export function createWebGpuSsgiPostPass({
  device = null,
  configRegistry = getDefaultFtConfigRegistry(),
  colorPyramidPass = null,
  enabled = false,
  intensity = undefined,
  maxRadiusPx = undefined,
  maxBounceLum = undefined,
  thickness = undefined,
  temporalAlpha = undefined,
  bilateralDepthSigma = undefined,
} = {}) {
  const cfg0 = configRegistry.getDomain('lighting-gi').ssgi;
  const ownsPyramid = !colorPyramidPass;
  const pyramid = colorPyramidPass || createWebGpuColorPyramidPass({ device });

  let tracePipe = null, tempPipe = null, compPipe = null, uniformGpu = null, linSamp = null;
  let rawGiTex = null, rawGiView = null, histTexA = null, histTexB = null, histViewA = null, histViewB = null;
  let allocW = 0, allocH = 0, ping = 0, firstFrame = true, frameIdx = 0, disposed = false;
  const uF32 = new Float32Array(44);
  const lastVp16 = new Float32Array(16);
  let hasLastVp = false;

  let isOn = Boolean(enabled);
  let curInt = Math.max(0, Math.min(1.5, Number(intensity ?? cfg0.intensity) || 0.32));
  let curRad = Math.max(8, Math.min(64, Number(maxRadiusPx ?? cfg0.maxRadiusPx) || 28.0));
  let curMaxLum = Math.max(0.25, Number(maxBounceLum ?? cfg0.maxBounceLum) || 2.2);
  let curThick = Math.max(0.05, Math.min(3.0, Number(thickness ?? cfg0.thickness) || 0.45));
  let curTempAlpha = Math.max(0.02, Math.min(1.0, Number(temporalAlpha ?? cfg0.temporalAlpha) || 0.12));
  let curBiSigma = Math.max(2.0, Math.min(80.0, Number(bilateralDepthSigma ?? cfg0.bilateralDepthSigma) || 18.0));

  function applyConfig(c) {
    if (!c || disposed) return;
    if (c.intensity !== undefined) curInt = Math.max(0, Math.min(1.5, Number(c.intensity) || 0));
    if (c.maxRadiusPx !== undefined) curRad = Math.max(8, Math.min(64, Number(c.maxRadiusPx) || 28));
    if (c.maxBounceLum !== undefined) curMaxLum = Math.max(0.25, Number(c.maxBounceLum) || 2.2);
    if (c.thickness !== undefined) curThick = Math.max(0.05, Math.min(3.0, Number(c.thickness) || 0.45));
    if (c.temporalAlpha !== undefined) curTempAlpha = Math.max(0.02, Math.min(1.0, Number(c.temporalAlpha) || 0.12));
    if (c.bilateralDepthSigma !== undefined) curBiSigma = Math.max(2.0, Math.min(80.0, Number(c.bilateralDepthSigma) || 18.0));
  }
  const unsubConfig = configRegistry.onChange(({ domain, values }) => {
    if (domain === 'lighting-gi') applyConfig(values?.ssgi);
  });

  function destroyHistoryTextures() {
    rawGiTex?.destroy(); histTexA?.destroy(); histTexB?.destroy();
    rawGiTex = null; rawGiView = null; histTexA = null; histTexB = null; histViewA = null; histViewB = null;
  }

  function ensureGpu(w, h) {
    if (!tracePipe && device) {
      tracePipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SSGI_TRACE_COMPUTE }), entryPoint: 'main' } });
      tempPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SSGI_TEMPORAL_COMPUTE }), entryPoint: 'main' } });
      compPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SSGI_BILATERAL_COMPOSITE_COMPUTE }), entryPoint: 'main' } });
      uniformGpu = device.createBuffer({ size: 176, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      linSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    }
    if (device && (!rawGiTex || allocW !== w || allocH !== h)) {
      destroyHistoryTextures();
      allocW = w; allocH = h; firstFrame = true;
      const desc = { size: [w, h, 1], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING };
      rawGiTex = device.createTexture(desc); rawGiView = rawGiTex.createView();
      histTexA = device.createTexture(desc); histViewA = histTexA.createView();
      histTexB = device.createTexture(desc); histViewB = histTexB.createView();
    }
  }

  function encode(encoder, { width, height, vp16 = null, prevVp16 = null, invVp16, hdrSrcView, mergedDepthView, hdrDstView, frameTag = -1 }, tsFrame = null) {
    if (disposed || !isOn || !device || !hdrSrcView || !mergedDepthView || !hdrDstView || !invVp16) return false;
    const w = Math.max(1, Math.trunc(width)), h = Math.max(1, Math.trunc(height));
    ensureGpu(w, h);
    frameIdx += 1;
    const tag = frameTag >= 0 ? frameTag : frameIdx;
    const pyrView = pyramid.encodeBuild(encoder, { width: w, height: h, hdrSrcView, frameTag: tag, maxLumOverride: curMaxLum });
    if (!pyrView) return false;

    // FP64 预乘 Reversed-Z 逆映射，根治深度反投影误差
    for (let i = 0; i < 8; i += 1) uF32[i] = invVp16[i];
    for (let r = 0; r < 4; r += 1) {
      uF32[8 + r] = -2.0 * invVp16[8 + r];
      uF32[12 + r] = invVp16[8 + r] + invVp16[12 + r];
    }
    const effPrevVp = prevVp16 || (hasLastVp ? lastVp16 : vp16);
    if (effPrevVp && effPrevVp.length >= 16) uF32.set(effPrevVp.subarray ? effPrevVp.subarray(0, 16) : effPrevVp.slice(0, 16), 16);
    else { uF32.fill(0, 16, 32); firstFrame = true; }
    if (vp16 && vp16.length >= 16) { lastVp16.set(vp16.subarray ? vp16.subarray(0, 16) : vp16.slice(0, 16)); hasLastVp = true; }

    uF32[32] = w; uF32[33] = h; uF32[34] = curInt; uF32[35] = curRad;
    uF32[36] = frameIdx % 1024; uF32[37] = curMaxLum; uF32[38] = curThick; uF32[39] = curTempAlpha;
    uF32[40] = curBiSigma; uF32[41] = firstFrame ? 1.0 : 0.0; uF32[42] = 0; uF32[43] = 0;
    firstFrame = false;
    device.queue.writeBuffer(uniformGpu, 0, uF32);

    const prevHistView = ping === 0 ? histViewA : histViewB;
    const nextHistView = ping === 0 ? histViewB : histViewA;
    const wgX = Math.ceil(w / 8), wgY = Math.ceil(h / 8);

    const bgTrace = device.createBindGroup({
      layout: tracePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformGpu } },
        { binding: 1, resource: pyrView },
        { binding: 2, resource: pyramid.getSampler() },
        { binding: 3, resource: mergedDepthView },
        { binding: 4, resource: rawGiView },
      ],
    });
    const bgTemp = device.createBindGroup({
      layout: tempPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformGpu } },
        { binding: 1, resource: rawGiView },
        { binding: 2, resource: prevHistView },
        { binding: 3, resource: linSamp },
        { binding: 4, resource: mergedDepthView },
        { binding: 5, resource: nextHistView },
      ],
    });
    const bgComp = device.createBindGroup({
      layout: compPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformGpu } },
        { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: nextHistView },
        { binding: 3, resource: mergedDepthView },
        { binding: 4, resource: hdrDstView },
      ],
    });

    const p1 = encoder.beginComputePass(tsFrame ? { timestampWrites: tsFrame.passWrites('ssgi') } : undefined);
    p1.setPipeline(tracePipe); p1.setBindGroup(0, bgTrace); p1.dispatchWorkgroups(wgX, wgY, 1); p1.end();
    const p2 = encoder.beginComputePass();
    p2.setPipeline(tempPipe); p2.setBindGroup(0, bgTemp); p2.dispatchWorkgroups(wgX, wgY, 1); p2.end();
    const p3 = encoder.beginComputePass();
    p3.setPipeline(compPipe); p3.setBindGroup(0, bgComp); p3.dispatchWorkgroups(wgX, wgY, 1); p3.end();

    ping ^= 1;
    return true;
  }

  return {
    encode, applyConfig, getColorPyramid: () => pyramid,
    resetHistory: () => { firstFrame = true; hasLastVp = false; },
    setEnabled: (v) => { isOn = Boolean(v); if (!isOn) firstFrame = true; },
    setIntensity: (v) => { curInt = Math.max(0, Math.min(1.5, Number(v) || 0)); },
    setMaxRadiusPx: (v) => { curRad = Math.max(8, Math.min(64, Number(v) || 28)); },
    get isEnabled() { return isOn; },
    getStats: () => ({
      enabled: isOn, intensity: curInt, maxRadiusPx: curRad, maxBounceLum: curMaxLum,
      thickness: curThick, temporalAlpha: curTempAlpha, bilateralDepthSigma: curBiSigma, disposed,
    }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsubConfig();
      if (ownsPyramid) pyramid.dispose();
      destroyHistoryTextures();
      uniformGpu?.destroy();
    },
  };
}

export function createSsgiRenderGraphPass(ssgiPass, hdrGammaBlit, { name = 'l5_ssgi_post', stage = 58 } = {}) {
  return {
    name,
    stage,
    isActive: () => Boolean(ssgiPass?.isEnabled),
    encode(encoder, frameCtx) {
      const drew = ssgiPass.encode(encoder, {
        width: frameCtx.rtW,
        height: frameCtx.rtH,
        vp16: frameCtx.effVp,
        prevVp16: frameCtx.prevVp16,
        invVp16: frameCtx.invEffVp,
        hdrSrcView: hdrGammaBlit.getHdrView(),
        mergedDepthView: frameCtx.mergedDepthView,
        hdrDstView: hdrGammaBlit.getScratchHdrView(),
        frameTag: frameCtx.frameCounter,
      }, frameCtx.tsFrame);
      if (drew) hdrGammaBlit.swapHdrPingPong();
    },
    dispose: () => ssgiPass?.dispose?.(),
  };
}
