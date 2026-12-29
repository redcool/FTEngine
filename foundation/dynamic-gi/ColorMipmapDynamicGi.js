// ColorMipmapDynamicGi.js — 决策 #134 Wave 2.5 ColorMipmap 简洁 1-Bounce 漫射反弹 GI（默认关 2-Bounce & 伪 SSR，支持一键 A/B 对比，L0 · <=375L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer、直连 lighting-gi.json 9 参真热更新；secondBounceGain===0 时自动跳过 EMA 下采样 Pass。

import { getDefaultFtConfigRegistry, ENGINE_DEFAULT_CONFIG_SCHEMAS } from '../config-system/index.js';
import { createWebGpuColorPyramidPass } from './WebGpuColorPyramidPass.js';
import {
  WGSL_COLOR_MIPMAP_DOWNSAMPLE_COMPUTE,
  WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER,
  GLSL300_COLOR_MIPMAP_GI_HELPER,
  WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE,
} from './ColorMipmapGiShaders.js';

export {
  WGSL_COLOR_MIPMAP_DOWNSAMPLE_COMPUTE,
  WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER,
  GLSL300_COLOR_MIPMAP_GI_HELPER,
  WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE,
};

const _cmSchema = ENGINE_DEFAULT_CONFIG_SCHEMAS['lighting-gi'].colorMipmap;
const _cmCfg = getDefaultFtConfigRegistry().getDomain('lighting-gi').colorMipmap;

export const COLOR_MIPMAP_GI_DEFAULTS = Object.freeze({
  enabled: Boolean(_cmCfg.enabled ?? false),
  emaAlpha: _cmCfg.emaAlpha,
  maxSafeGain: _cmSchema.gain.max,
  maxSafeSecondBounceGain: _cmSchema.secondBounceGain?.max ?? 0.18,
  defaultGain: _cmCfg.gain,
  secondBounceGain: _cmCfg.secondBounceGain ?? 0.0,
  maxBounceLum: _cmCfg.maxBounceLum,
  aoModulation: _cmCfg.aoModulation,
  pseudoSsrEnabled: Boolean(_cmCfg.pseudoSsrEnabled ?? false),
  pseudoSsrIntensity: _cmCfg.pseudoSsrIntensity ?? 0.0,
  pseudoSsrMaxRoughness: _cmCfg.pseudoSsrMaxRoughness ?? 0.78,
});

function numOr(val, def) {
  if (val === undefined || val === null) return def;
  const n = Number(val);
  return Number.isFinite(n) ? n : def;
}

function clampRgb(rgb3, maxLum) {
  const m = Math.max(0.25, numOr(maxLum, COLOR_MIPMAP_GI_DEFAULTS.maxBounceLum));
  return [
    Math.min(m, Math.max(0, numOr(rgb3?.[0], 0))),
    Math.min(m, Math.max(0, numOr(rgb3?.[1], 0))),
    Math.min(m, Math.max(0, numOr(rgb3?.[2], 0))),
  ];
}

function smoothstepCpu(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-6, e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** 创建 CPU / WebGL2 同源 ColorMipmap 1-Bounce 法线锥漫射 GI 求解器（保留可选 2-Bounce/伪 SSR 兼容）。 */
export function createColorMipmapGiTemporalSolver({
  configRegistry = getDefaultFtConfigRegistry(),
  emaAlpha = undefined,
  gain = undefined,
  secondBounceGain = undefined,
  maxBounceLum = undefined,
  aoModulation = undefined,
  pseudoSsrEnabled = undefined,
  pseudoSsrIntensity = undefined,
  pseudoSsrMaxRoughness = undefined,
} = {}) {
  const cfg0 = configRegistry.getDomain('lighting-gi').colorMipmap;
  let alpha = Math.max(0.01, Math.min(1.0, numOr(emaAlpha ?? cfg0.emaAlpha, 0.08)));
  let safeGain = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, numOr(gain ?? cfg0.gain, 0.22)));
  let safeGain2 = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeSecondBounceGain, numOr(secondBounceGain ?? cfg0.secondBounceGain, 0)));
  let lumCap = Math.max(0.25, numOr(maxBounceLum ?? cfg0.maxBounceLum, 1.8));
  let aoMod = Math.max(0, Math.min(1.0, numOr(aoModulation ?? cfg0.aoModulation, 0.72)));
  let ssrOn = Boolean(pseudoSsrEnabled ?? cfg0.pseudoSsrEnabled ?? false);
  let ssrInt = Math.max(0, Math.min(1.0, numOr(pseudoSsrIntensity ?? cfg0.pseudoSsrIntensity, 0)));
  let ssrMaxR = Math.max(0.1, Math.min(1.0, numOr(pseudoSsrMaxRoughness ?? cfg0.pseudoSsrMaxRoughness, 0.78)));
  let initialized = false, disposed = false;

  function applyConfig(c) {
    if (!c || disposed) return;
    if (c.emaAlpha !== undefined) alpha = Math.max(0.01, Math.min(1.0, numOr(c.emaAlpha, 0.08)));
    if (c.gain !== undefined) safeGain = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, numOr(c.gain, 0)));
    if (c.secondBounceGain !== undefined) safeGain2 = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeSecondBounceGain, numOr(c.secondBounceGain, 0)));
    if (c.maxBounceLum !== undefined) lumCap = Math.max(0.25, numOr(c.maxBounceLum, 1.8));
    if (c.aoModulation !== undefined) aoMod = Math.max(0, Math.min(1.0, numOr(c.aoModulation, 0.72)));
    if (c.pseudoSsrEnabled !== undefined) ssrOn = Boolean(c.pseudoSsrEnabled);
    if (c.pseudoSsrIntensity !== undefined) ssrInt = Math.max(0, Math.min(1.0, numOr(c.pseudoSsrIntensity, 0)));
    if (c.pseudoSsrMaxRoughness !== undefined) ssrMaxR = Math.max(0.1, Math.min(1.0, numOr(c.pseudoSsrMaxRoughness, 0.78)));
  }
  const unsubConfig = configRegistry.onChange(({ domain, values }) => {
    if (domain === 'lighting-gi') applyConfig(values?.colorMipmap);
  });
  const bands = { top: [0, 0, 0], bottom: [0, 0, 0], left: [0, 0, 0], right: [0, 0, 0], center: [0, 0, 0] };

  function blendInto(dst, src, a) {
    dst[0] += (src[0] - dst[0]) * a; dst[1] += (src[1] - dst[1]) * a; dst[2] += (src[2] - dst[2]) * a;
  }

  function stepFrame({ topRgb, bottomRgb, leftRgb, rightRgb, centerRgb } = {}) {
    const t = clampRgb(topRgb, lumCap), b = clampRgb(bottomRgb, lumCap);
    const l = clampRgb(leftRgb, lumCap), r = clampRgb(rightRgb, lumCap);
    const c = clampRgb(centerRgb || [(t[0] + b[0]) * 0.5, (t[1] + b[1]) * 0.5, (t[2] + b[2]) * 0.5], lumCap);
    const a = initialized ? alpha : 1.0;
    initialized = true;
    blendInto(bands.top, t, a); blendInto(bands.bottom, b, a);
    blendInto(bands.left, l, a); blendInto(bands.right, r, a); blendInto(bands.center, c, a);
    return { top: [...bands.top], bottom: [...bands.bottom], left: [...bands.left], right: [...bands.right], center: [...bands.center] };
  }

  function evalGlobalBand(normal3 = [0, 1, 0]) {
    const nx = numOr(normal3[0], 0), ny = numOr(normal3[1], 0), nz = numOr(normal3[2], 0);
    const len = Math.hypot(nx, ny, nz) || 1;
    const upW = Math.max(0, Math.min(1, (ny / len) * 0.5 + 0.5));
    const sideW = Math.max(0, Math.min(1, (nx / len) * 0.5 + 0.5));
    return [0, 1, 2].map((i) => {
      const vert = bands.bottom[i] + (bands.top[i] - bands.bottom[i]) * upW;
      const horiz = bands.left[i] + (bands.right[i] - bands.left[i]) * sideW;
      return vert * 0.45 + horiz * 0.30 + bands.center[i] * 0.25;
    });
  }

  function evalDiffuse(normal3 = [0, 1, 0], gtao = 1.0) {
    const ao = (1 - aoMod) + aoMod * Math.max(0, Math.min(1, numOr(gtao, 1)));
    return evalGlobalBand(normal3).map((v) => Math.min(lumCap, v * safeGain * ao));
  }

  /** CPU 同源 1-Bounce 3-Tap 法线方向锥采评估器（剔除天空 d<=1e-5、防自照、防深度跳崖、边缘柔淡）。 */
  function evalOneBounceCone({ centerUv = [0.5, 0.5], centerRz = 0.05, tapSamples = [], gtao = 1.0 } = {}) {
    const baseWs = [0.42, 0.34, 0.24];
    const accCol = [0, 0, 0];
    let accW = 0;
    for (let k = 0; k < Math.min(3, tapSamples.length); k += 1) {
      const tap = tapSamples[k];
      const u = numOr(tap?.uv?.[0], -1), v = numOr(tap?.uv?.[1], -1);
      const edgeDist = Math.min(u, 1 - u, v, 1 - v);
      if (edgeDist <= 0.004) continue;
      const tapRz = numOr(tap?.sceneRz, 0);
      if (tapRz <= 0.00001) continue;
      const rayRevZ = Math.max(0, Math.min(1, numOr(tap?.rayRevZ, tapRz)));
      const relCliff = Math.abs(tapRz - centerRz) / Math.max(centerRz, tapRz, 0.0005);
      const cliffW = 1 - smoothstepCpu(0.48, 0.92, relCliff);
      const frontT = smoothstepCpu(-0.25, 0.05, (tapRz - rayRevZ) / Math.max(rayRevZ, 0.0005));
      const frontW = 0.52 + 0.48 * frontT;
      const uvDist = Math.hypot(u - centerUv[0], v - centerUv[1]);
      const antiSelfW = smoothstepCpu(0.002, 0.014, uvDist);
      const w = (tap?.baseWeight ?? baseWs[k]) * smoothstepCpu(0.004, 0.075, edgeDist) * cliffW * frontW * antiSelfW;
      if (w <= 1e-4) continue;
      const col = clampRgb(tap.pyramidRgb, lumCap);
      accCol[0] += col[0] * w; accCol[1] += col[1] * w; accCol[2] += col[2] * w;
      accW += w;
    }
    const normW = smoothstepCpu(0, 0.25, accW) / Math.max(accW, 1e-4);
    const coneCol = [accCol[0] * normW, accCol[1] * normW, accCol[2] * normW];
    const ao = (1 - aoMod) + aoMod * Math.max(0, Math.min(1, numOr(gtao, 1)));
    return coneCol.map((c) => Math.min(lumCap, c * safeGain * ao));
  }

  function evalDiffuseV2(normal3 = [0, 1, 0], localPyramidMip34Rgb = [0, 0, 0], gtao = 1.0) {
    const ao = (1 - aoMod) + aoMod * Math.max(0, Math.min(1, numOr(gtao, 1)));
    const localClamped = clampRgb(localPyramidMip34Rgb, lumCap);
    const energyScale = Math.min(1.0, COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain / Math.max(1e-5, safeGain + safeGain2 * 0.5));
    const globalBand = safeGain2 > 0.0005 ? evalGlobalBand(normal3) : [0, 0, 0];
    return [0, 1, 2].map((i) => {
      const b1 = localClamped[i] * safeGain;
      const b2 = safeGain2 > 0.0005 ? (globalBand[i] + b1 * 0.5) * safeGain2 : 0;
      return Math.min(lumCap, (b1 + b2) * energyScale * ao);
    });
  }

  function evalSpecularPseudoSsr({ roughness = 0.2, ndv = 0.5, hitUv = [0.5, 0.5], samplePyramidAtMip = null } = {}) {
    const r = Math.max(0, Math.min(1, numOr(roughness, 0)));
    const mipLod = Math.max(0, Math.min(5, r * 5.0));
    if (!ssrOn || ssrInt <= 0.001 || r >= ssrMaxR) return { mipLod, weight: 0, color: [0, 0, 0] };
    const edgeDist = Math.min(hitUv[0], 1 - hitUv[0], hitUv[1], 1 - hitUv[1]);
    if (edgeDist <= 0.01) return { mipLod, weight: 0, color: [0, 0, 0] };
    const borderFade = smoothstepCpu(0.01, 0.14, edgeDist);
    const roughFade = 1 - smoothstepCpu(ssrMaxR * 0.58, ssrMaxR, r);
    const fresnel = 0.04 + 0.96 * Math.pow(1 - Math.max(0, Math.min(1, ndv)), 5);
    const weight = ssrInt * borderFade * roughFade * (0.35 + 0.65 * fresnel);
    const rawCol = typeof samplePyramidAtMip === 'function' ? samplePyramidAtMip(hitUv[0], hitUv[1], mipLod) : bands.center;
    const clamped = clampRgb(rawCol, lumCap);
    return { mipLod, weight, color: clamped.map((c) => c * weight) };
  }

  return {
    stepFrame, evalDiffuse, evalOneBounceCone, evalDiffuseV2, evalSpecularPseudoSsr, applyConfig,
    setGain: (g) => { safeGain = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, numOr(g, 0))); },
    setSecondBounceGain: (g) => { safeGain2 = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeSecondBounceGain, numOr(g, 0))); },
    setPseudoSsrEnabled: (v) => { ssrOn = Boolean(v); },
    setPseudoSsrIntensity: (v) => { ssrInt = Math.max(0, Math.min(1.0, numOr(v, 0))); },
    setEmaAlpha: (a) => { alpha = Math.max(0.01, Math.min(1.0, numOr(a, 0.08))); },
    getMaxFeedbackAmplification: () => {
      const effFeedbackRatio = Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, safeGain + safeGain2 * 0.5);
      return 1 / Math.max(0.05, 1 - effFeedbackRatio);
    },
    getState: () => ({
      emaAlpha: alpha, gain: safeGain, secondBounceGain: safeGain2, maxBounceLum: lumCap, aoModulation: aoMod,
      pseudoSsrEnabled: ssrOn, pseudoSsrIntensity: ssrInt, pseudoSsrMaxRoughness: ssrMaxR, initialized, disposed,
    }),
    reset: () => { initialized = false; },
    dispose: () => { if (disposed) return; disposed = true; unsubConfig(); },
  };
}

/** 创建独立可开关 WebGPU ColorMipmap 1-Bounce GI Pass（默认仅跑简洁 1 次漫射反弹，跳过冗余 2-Bounce 下采样与伪 SSR）。 */
export function createWebGpuColorMipmapGiPass({
  device = null,
  configRegistry = getDefaultFtConfigRegistry(),
  colorPyramidPass = null,
  enabled = undefined,
  emaAlpha = undefined,
  gain = undefined,
  secondBounceGain = undefined,
  maxBounceLum = undefined,
  aoModulation = undefined,
  pseudoSsrEnabled = undefined,
  pseudoSsrIntensity = undefined,
  pseudoSsrMaxRoughness = undefined,
} = {}) {
  const cfg0 = configRegistry.getDomain('lighting-gi').colorMipmap;
  const ownsPyramid = !colorPyramidPass;
  const pyramid = colorPyramidPass || createWebGpuColorPyramidPass({ device });
  let downPipe = null, compPipe = null, downUni = null, compUni = null;
  let bandsA = null, bandsB = null, viewA = null, viewB = null, whiteAoTex = null, whiteAoView = null;
  const uDown = new Float32Array(4), uComp = new Float32Array(44);

  let isOn = Boolean(enabled ?? cfg0.enabled ?? false);
  let curGain = Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, Math.max(0, numOr(gain ?? cfg0.gain, 0.22)));
  let curGain2 = Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeSecondBounceGain, Math.max(0, numOr(secondBounceGain ?? cfg0.secondBounceGain, 0)));
  let curAlpha = Math.max(0.01, Math.min(1.0, numOr(emaAlpha ?? cfg0.emaAlpha, 0.08)));
  let curMaxLum = Math.max(0.25, numOr(maxBounceLum ?? cfg0.maxBounceLum, 1.8));
  let curAoMod = Math.max(0, Math.min(1.0, numOr(aoModulation ?? cfg0.aoModulation, 0.72)));
  let curSsrOn = Boolean(pseudoSsrEnabled ?? cfg0.pseudoSsrEnabled ?? false);
  let curSsrInt = Math.max(0, Math.min(1.0, numOr(pseudoSsrIntensity ?? cfg0.pseudoSsrIntensity, 0)));
  let curSsrMaxR = Math.max(0.1, Math.min(1.0, numOr(pseudoSsrMaxRoughness ?? cfg0.pseudoSsrMaxRoughness, 0.78)));
  let ping = 0, firstFrame = true, frameCounter = 0, downPassExecCount = 0, disposed = false;

  function applyConfig(c) {
    if (!c || disposed) return;
    if (c.enabled !== undefined) { isOn = Boolean(c.enabled); if (!isOn) firstFrame = true; }
    if (c.gain !== undefined) curGain = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, numOr(c.gain, 0)));
    if (c.secondBounceGain !== undefined) curGain2 = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeSecondBounceGain, numOr(c.secondBounceGain, 0)));
    if (c.emaAlpha !== undefined) curAlpha = Math.max(0.01, Math.min(1.0, numOr(c.emaAlpha, 0.08)));
    if (c.maxBounceLum !== undefined) curMaxLum = Math.max(0.25, numOr(c.maxBounceLum, 1.8));
    if (c.aoModulation !== undefined) curAoMod = Math.max(0, Math.min(1.0, numOr(c.aoModulation, 0.72)));
    if (c.pseudoSsrEnabled !== undefined) curSsrOn = Boolean(c.pseudoSsrEnabled);
    if (c.pseudoSsrIntensity !== undefined) curSsrInt = Math.max(0, Math.min(1.0, numOr(c.pseudoSsrIntensity, 0)));
    if (c.pseudoSsrMaxRoughness !== undefined) curSsrMaxR = Math.max(0.1, Math.min(1.0, numOr(c.pseudoSsrMaxRoughness, 0.78)));
  }
  const unsubConfig = configRegistry.onChange(({ domain, values }) => {
    if (domain === 'lighting-gi') applyConfig(values?.colorMipmap);
  });

  function ensureGpu() {
    if (compPipe || !device) return;
    downPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_COLOR_MIPMAP_DOWNSAMPLE_COMPUTE }), entryPoint: 'main' } });
    compPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE }), entryPoint: 'main' } });
    downUni = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    compUni = device.createBuffer({ size: 176, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const bandDesc = { size: [4, 2, 1], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING };
    bandsA = device.createTexture(bandDesc); bandsB = device.createTexture(bandDesc);
    viewA = bandsA.createView(); viewB = bandsB.createView();
    whiteAoTex = device.createTexture({ size: [1, 1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: whiteAoTex }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1, 1]);
    whiteAoView = whiteAoTex.createView();
  }

  function encode(encoder, { width, height, vp16 = null, invVp16, camPos3 = [0, 5, 0], hdrSrcView, mergedDepthView, ssAoContactView = null, hdrDstView, frameTag = -1 }, tsFrame = null) {
    if (disposed || !isOn || !device || !hdrSrcView || !mergedDepthView || !hdrDstView || !invVp16) return false;
    ensureGpu();
    frameCounter += 1;
    const tag = frameTag >= 0 ? frameTag : frameCounter;
    const pyrView = pyramid.encodeBuild(encoder, { width, height, hdrSrcView, frameTag: tag, maxLumOverride: curMaxLum });
    if (!pyrView) return false;

    let activeBandsView = viewA;
    if (curGain2 > 0.0005) {
      const prevView = ping === 0 ? viewA : viewB, nextView = ping === 0 ? viewB : viewA;
      const mip3Src = pyramid.getMipView(Math.min(3, pyramid.getMipCount() - 1));
      const mip3Scale = 1 << Math.min(4, pyramid.getMipCount());
      uDown[0] = Math.max(1, Math.floor(width / mip3Scale));
      uDown[1] = Math.max(1, Math.floor(height / mip3Scale));
      uDown[2] = firstFrame ? 1.0 : curAlpha;
      uDown[3] = curMaxLum;
      firstFrame = false;
      device.queue.writeBuffer(downUni, 0, uDown);
      const bgDown = device.createBindGroup({
        layout: downPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: downUni } },
          { binding: 1, resource: mip3Src || hdrSrcView },
          { binding: 2, resource: prevView },
          { binding: 3, resource: nextView },
        ],
      });
      const p1 = encoder.beginComputePass(tsFrame ? { timestampWrites: tsFrame.passWrites('color_mip_gi') } : undefined);
      p1.setPipeline(downPipe); p1.setBindGroup(0, bgDown); p1.dispatchWorkgroups(1, 1, 1); p1.end();
      activeBandsView = nextView;
      ping ^= 1;
      downPassExecCount += 1;
    }

    for (let i = 0; i < 8; i += 1) uComp[i] = invVp16[i];
    for (let r = 0; r < 4; r += 1) {
      uComp[8 + r] = -2.0 * invVp16[8 + r];
      uComp[12 + r] = invVp16[8 + r] + invVp16[12 + r];
    }
    if (vp16 && vp16.length >= 16) uComp.set(vp16.subarray ? vp16.subarray(0, 16) : vp16.slice(0, 16), 16);
    else { uComp.fill(0, 16, 32); uComp[16] = 1; uComp[21] = 1; uComp[26] = 1; uComp[31] = 1; }
    uComp[32] = width; uComp[33] = height; uComp[34] = curGain; uComp[35] = curMaxLum;
    uComp[36] = camPos3[0] || 0; uComp[37] = camPos3[1] || 0; uComp[38] = camPos3[2] || 0; uComp[39] = curGain2;
    uComp[40] = curAoMod; uComp[41] = (curSsrOn && vp16) ? curSsrInt : 0.0; uComp[42] = curSsrMaxR; uComp[43] = 0.36;
    device.queue.writeBuffer(compUni, 0, uComp);

    const bgComp = device.createBindGroup({
      layout: compPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: compUni } },
        { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: mergedDepthView },
        { binding: 3, resource: activeBandsView },
        { binding: 4, resource: pyrView },
        { binding: 5, resource: pyramid.getSampler() },
        { binding: 6, resource: ssAoContactView || whiteAoView },
        { binding: 7, resource: hdrDstView },
      ],
    });
    const p2 = encoder.beginComputePass(curGain2 <= 0.0005 && tsFrame ? { timestampWrites: tsFrame.passWrites('color_mip_gi') } : undefined);
    p2.setPipeline(compPipe); p2.setBindGroup(0, bgComp);
    p2.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    p2.end();
    return true;
  }

  return {
    encode, applyConfig, getColorPyramid: () => pyramid,
    setEnabled: (v) => { isOn = Boolean(v); if (!isOn) firstFrame = true; },
    setGain: (g) => { curGain = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, numOr(g, 0))); },
    setSecondBounceGain: (g) => { curGain2 = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeSecondBounceGain, numOr(g, 0))); },
    setPseudoSsrEnabled: (v) => { curSsrOn = Boolean(v); },
    setPseudoSsrIntensity: (v) => { curSsrInt = Math.max(0, Math.min(1.0, numOr(v, 0))); },
    get isEnabled() { return isOn; },
    getStats: () => ({
      enabled: isOn, gain: curGain, secondBounceGain: curGain2, emaAlpha: curAlpha,
      maxBounceLum: curMaxLum, aoModulation: curAoMod,
      pseudoSsrEnabled: curSsrOn, pseudoSsrIntensity: curSsrInt, pseudoSsrMaxRoughness: curSsrMaxR,
      downPassExecCount, disposed,
    }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsubConfig();
      if (ownsPyramid) pyramid.dispose();
      downUni?.destroy(); compUni?.destroy(); bandsA?.destroy(); bandsB?.destroy(); whiteAoTex?.destroy();
    },
  };
}
