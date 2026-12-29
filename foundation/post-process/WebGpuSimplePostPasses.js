// WebGpuSimplePostPasses.js — PowerPost 多级丝滑 SimpleBloom (Jimenez 13-Tap + 4级 Tent 上采金字塔) + SimpleDoF 的 WebGPU L0 组件（<=415L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer、默认均关闭（enabled = false），直连 atmosphere-post.json 实时热更新，稳态 0.00 BindGroup/帧。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import {
  WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER,
  WGSL_WEBGPU_SIMPLE_BLOOM_DOWNSAMPLE,
  WGSL_WEBGPU_SIMPLE_BLOOM_UPSAMPLE_TENT,
  WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE,
  WGSL_WEBGPU_SIMPLE_BLOOM_INPLACE_ADD,
  WGSL_WEBGPU_SIMPLE_DOF_COMPUTE,
  WGSL_WEBGPU_SIMPLE_DOF_UPSAMPLE,
} from './WebGpuSimplePostShaders.js';
import {
  SIMPLE_BLOOM_PYRAMID_LEVELS,
  SIMPLE_BLOOM_DEFAULT_SCATTER,
  computeSimpleBloomPyramidSizes,
  evaluateSimpleBloomPyramidCpu,
} from './SimpleBloomPyramidMath.js';

export {
  SIMPLE_BLOOM_PYRAMID_LEVELS, SIMPLE_BLOOM_DEFAULT_SCATTER,
  WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER, WGSL_WEBGPU_SIMPLE_BLOOM_DOWNSAMPLE, WGSL_WEBGPU_SIMPLE_BLOOM_UPSAMPLE_TENT,
  WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE, WGSL_WEBGPU_SIMPLE_BLOOM_INPLACE_ADD, WGSL_WEBGPU_SIMPLE_DOF_COMPUTE, WGSL_WEBGPU_SIMPLE_DOF_UPSAMPLE,
  computeSimpleBloomPyramidSizes, evaluateSimpleBloomPyramidCpu,
};

const _postCfg = getDefaultFtConfigRegistry().getDomain('atmosphere-post');

export const SIMPLE_POST_DEFAULTS = Object.freeze({
  bloomThreshold: _postCfg.simpleBloom.threshold,
  bloomSoftKnee: _postCfg.simpleBloom.softKnee,
  bloomIntensity: _postCfg.simpleBloom.intensity,
  bloomClamp: _postCfg.simpleBloom.bloomClamp,
  bloomPyramidLevels: SIMPLE_BLOOM_PYRAMID_LEVELS,
  bloomScatter: SIMPLE_BLOOM_DEFAULT_SCATTER,
  dofFocusDepthRz: _postCfg.simpleDof.focusDepthRz,
  dofFocusRange: _postCfg.simpleDof.focusRange,
  dofTapCount: _postCfg.simpleDof.tapCount,
  dofMaxBlurPx: _postCfg.simpleDof.maxBlurPx,
});

const numOr = (v, fb) => (v !== undefined && v !== null && Number.isFinite(Number(v))) ? Number(v) : fb;

function lookupBgCache(device, cache, pipe, entries, k1, k2, k3, counterObj) {
  for (let i = 0; i < cache.length; i += 1) {
    if (cache[i].k1 === k1 && cache[i].k2 === k2 && cache[i].k3 === k3) return cache[i].bg;
  }
  const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
  counterObj.n += 1;
  if (cache.length >= 4) cache.shift();
  cache.push({ k1, k2, k3, bg });
  return bg;
}

/** 创建惰性 WebGPU 4 级 Jimenez 13-Tap + Tent 渐进金字塔 SimpleBloom Pass（原位合流省 4K Ping-Pong，稳态 0.00 BindGroup/帧）。 */
export function createWebGpuSimpleBloomPass({
  device,
  configRegistry = getDefaultFtConfigRegistry(),
  hdrFormat = 'rgba16float',
  enabled = undefined,
  autoHalfRes4k = undefined,
  threshold = undefined,
  softKnee = undefined,
  intensity = undefined,
  bloomClamp = undefined,
  scatter = SIMPLE_BLOOM_DEFAULT_SCATTER,
} = {}) {
  const cfg0 = configRegistry.getDomain('atmosphere-post').simpleBloom;
  let prePipe = null, downPipe = null, upPipe = null, compPipe = null, addRenderPipe = null;
  let preUni = null, compUni = null, samp = null;
  const downUnis = [], upUnis = [], downTexs = [], downViews = [], upTexs = [], upViews = [];
  const downStaticBgs = [], upStaticBgs = [], preBgCache = [], compBgCache = [], addBgCache = [], bgCnt = { n: 0 };
  let allocW = 0, allocH = 0, pyramidSizes = [], lastHalfActive = false;
  const uPre = new Float32Array(8), uDown = new Float32Array(4), uUp = new Float32Array(8), uComp = new Float32Array(4);
  let isOn = Boolean(enabled ?? cfg0.enabled);
  let curAutoHalf4k = Boolean(autoHalfRes4k ?? cfg0.autoHalfRes4k ?? true);
  let curInt = Number(intensity ?? cfg0.intensity);
  let curThr = Number(threshold ?? cfg0.threshold);
  let curKnee = Number(softKnee ?? cfg0.softKnee);
  let curClamp = Number(bloomClamp ?? cfg0.bloomClamp);
  let curScatter = Math.max(0.1, Math.min(0.95, Number(scatter) || SIMPLE_BLOOM_DEFAULT_SCATTER));
  let disposed = false;

  function releasePyramidTexs() {
    for (let i = 0; i < downTexs.length; i += 1) downTexs[i].destroy();
    for (let i = 0; i < upTexs.length; i += 1) upTexs[i].destroy();
    downTexs.length = 0; downViews.length = 0; upTexs.length = 0; upViews.length = 0;
    downStaticBgs.length = 0; upStaticBgs.length = 0;
    preBgCache.length = 0; compBgCache.length = 0; addBgCache.length = 0;
    allocW = 0; allocH = 0; pyramidSizes = [];
  }

  function applyConfig(c, syncEnabled = true) {
    if (!c) return;
    if (syncEnabled) isOn = Boolean(c.enabled);
    if (c.autoHalfRes4k !== undefined) curAutoHalf4k = Boolean(c.autoHalfRes4k);
    curThr = Math.max(0.2, numOr(c.threshold, curThr));
    curKnee = Math.max(0.05, Math.min(1.0, numOr(c.softKnee, curKnee)));
    curInt = Math.max(0, Math.min(2.0, numOr(c.intensity, curInt)));
    curClamp = Math.max(0.5, numOr(c.bloomClamp, curClamp));
    curScatter = Math.max(0.1, Math.min(0.95, numOr(c.scatter, curScatter)));
  }
  const unsub = configRegistry.onChange(({ domain, values, changedPath }) => {
    if (domain === 'atmosphere-post') applyConfig(values?.simpleBloom, !changedPath || changedPath === '*' || changedPath === 'simpleBloom.enabled');
  });

  function ensure(w, h, wantInPlace) {
    const bufUsage = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);
    if (!prePipe) {
      prePipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER }), entryPoint: 'main' } });
      downPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SIMPLE_BLOOM_DOWNSAMPLE }), entryPoint: 'main' } });
      upPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SIMPLE_BLOOM_UPSAMPLE_TENT }), entryPoint: 'main' } });
      compPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE }), entryPoint: 'main' } });
      preUni = device.createBuffer({ size: 32, usage: bufUsage });
      compUni = device.createBuffer({ size: 16, usage: bufUsage });
      for (let i = 0; i < SIMPLE_BLOOM_PYRAMID_LEVELS - 1; i += 1) {
        downUnis.push(device.createBuffer({ size: 16, usage: bufUsage }));
        upUnis.push(device.createBuffer({ size: 32, usage: bufUsage }));
      }
      samp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    }
    if (wantInPlace && !addRenderPipe && typeof device.createRenderPipeline === 'function') {
      const mod = device.createShaderModule({ code: WGSL_WEBGPU_SIMPLE_BLOOM_INPLACE_ADD });
      addRenderPipe = device.createRenderPipeline({
        layout: 'auto', vertex: { module: mod, entryPoint: 'vsMain' },
        fragment: {
          module: mod, entryPoint: 'fsMain',
          targets: [{
            format: hdrFormat,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          }],
        },
        primitive: { topology: 'triangle-list' },
      });
    }
    if (downTexs.length === 0 || allocW !== w || allocH !== h) {
      releasePyramidTexs();
      allocW = w; allocH = h;
      pyramidSizes = computeSimpleBloomPyramidSizes(w, h, SIMPLE_BLOOM_PYRAMID_LEVELS);
      const texUsage = (globalThis.GPUTextureUsage?.STORAGE_BINDING ?? 8) | (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 4);
      for (let i = 0; i < SIMPLE_BLOOM_PYRAMID_LEVELS; i += 1) {
        const [mw, mh] = pyramidSizes[i];
        const dt = device.createTexture({ size: [mw, mh, 1], format: 'rgba16float', usage: texUsage });
        downTexs.push(dt); downViews.push(dt.createView());
        if (i < SIMPLE_BLOOM_PYRAMID_LEVELS - 1) {
          const ut = device.createTexture({ size: [mw, mh, 1], format: 'rgba16float', usage: texUsage });
          upTexs.push(ut); upViews.push(ut.createView());
        }
      }
      for (let i = 1; i < SIMPLE_BLOOM_PYRAMID_LEVELS; i += 1) {
        downStaticBgs.push(device.createBindGroup({
          layout: downPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: downUnis[i - 1] } },
            { binding: 1, resource: downViews[i - 1] },
            { binding: 2, resource: samp },
            { binding: 3, resource: downViews[i] },
          ],
        }));
        bgCnt.n += 1;
      }
      for (let s = 0; s < SIMPLE_BLOOM_PYRAMID_LEVELS - 1; s += 1) {
        const dstLv = SIMPLE_BLOOM_PYRAMID_LEVELS - 2 - s;
        const lowView = s === 0 ? downViews[SIMPLE_BLOOM_PYRAMID_LEVELS - 1] : upViews[dstLv + 1];
        upStaticBgs.push(device.createBindGroup({
          layout: upPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: upUnis[s] } },
            { binding: 1, resource: lowView },
            { binding: 2, resource: downViews[dstLv] },
            { binding: 3, resource: samp },
            { binding: 4, resource: upViews[dstLv] },
          ],
        }));
        bgCnt.n += 1;
      }
    }
  }

  function encode(encoder, { width, height, hdrSrcView, hdrDstView = null, inPlaceAdditive = false, halfResScale = undefined, tsFrame = null }) {
    const targetDst = hdrDstView || hdrSrcView;
    if (disposed || !isOn || !device || !hdrSrcView || !targetDst) return false;
    const isHighRes = width >= 2560 || height >= 1440 || (width * height) >= 3600000;
    lastHalfActive = halfResScale === 0.5 || (halfResScale === undefined && curAutoHalf4k && isHighRes);
    const doInPlace = (Boolean(inPlaceAdditive) || targetDst === hdrSrcView) && typeof device.createRenderPipeline === 'function';
    ensure(width, height, doInPlace);

    const [m0W, m0H] = pyramidSizes[0];
    uPre[0] = m0W; uPre[1] = m0H; uPre[2] = curThr; uPre[3] = curKnee;
    uPre[4] = 1 / Math.max(1, width); uPre[5] = 1 / Math.max(1, height); uPre[6] = curClamp; uPre[7] = 1.0;
    device.queue.writeBuffer(preUni, 0, uPre);

    for (let i = 1; i < SIMPLE_BLOOM_PYRAMID_LEVELS; i += 1) {
      const [sw, sh] = pyramidSizes[i - 1], [dw, dh] = pyramidSizes[i];
      uDown[0] = dw; uDown[1] = dh; uDown[2] = 1 / sw; uDown[3] = 1 / sh;
      device.queue.writeBuffer(downUnis[i - 1], 0, uDown);
    }
    for (let s = 0; s < SIMPLE_BLOOM_PYRAMID_LEVELS - 1; s += 1) {
      const dstLv = SIMPLE_BLOOM_PYRAMID_LEVELS - 2 - s;
      const [lw, lh] = pyramidSizes[dstLv + 1], [dw, dh] = pyramidSizes[dstLv];
      uUp[0] = dw; uUp[1] = dh; uUp[2] = 1 / lw; uUp[3] = 1 / lh;
      uUp[4] = curScatter; uUp[5] = 1.0; uUp[6] = 0; uUp[7] = 0;
      device.queue.writeBuffer(upUnis[s], 0, uUp);
    }

    const tsW = tsFrame?.passWrites?.('simple_bloom');
    const p1 = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
    p1.setPipeline(prePipe);
    p1.setBindGroup(0, lookupBgCache(device, preBgCache, prePipe, [
      { binding: 0, resource: { buffer: preUni } }, { binding: 1, resource: hdrSrcView },
      { binding: 2, resource: samp }, { binding: 3, resource: downViews[0] },
    ], hdrSrcView, downViews[0], null, bgCnt));
    p1.dispatchWorkgroups(Math.ceil(m0W / 8), Math.ceil(m0H / 8), 1);

    p1.setPipeline(downPipe);
    for (let i = 1; i < SIMPLE_BLOOM_PYRAMID_LEVELS; i += 1) {
      const [dw, dh] = pyramidSizes[i];
      p1.setBindGroup(0, downStaticBgs[i - 1]);
      p1.dispatchWorkgroups(Math.ceil(dw / 8), Math.ceil(dh / 8), 1);
    }
    p1.setPipeline(upPipe);
    for (let s = 0; s < SIMPLE_BLOOM_PYRAMID_LEVELS - 1; s += 1) {
      const dstLv = SIMPLE_BLOOM_PYRAMID_LEVELS - 2 - s;
      const [dw, dh] = pyramidSizes[dstLv];
      p1.setBindGroup(0, upStaticBgs[s]);
      p1.dispatchWorkgroups(Math.ceil(dw / 8), Math.ceil(dh / 8), 1);
    }
    p1.end();

    const finalBloomView = upViews[0];
    uComp[0] = width; uComp[1] = height; uComp[2] = curInt; uComp[3] = curClamp;
    device.queue.writeBuffer(compUni, 0, uComp);
    const tsW2 = tsFrame?.passWrites?.('simple_bloom');
    if (doInPlace && addRenderPipe) {
      const rp = encoder.beginRenderPass({ colorAttachments: [{ view: hdrSrcView, loadOp: 'load', storeOp: 'store' }], ...(tsW2 ? { timestampWrites: tsW2 } : {}) });
      rp.setPipeline(addRenderPipe);
      rp.setBindGroup(0, lookupBgCache(device, addBgCache, addRenderPipe, [
        { binding: 0, resource: { buffer: compUni } }, { binding: 1, resource: finalBloomView }, { binding: 2, resource: samp },
      ], finalBloomView, null, null, bgCnt));
      rp.draw(3, 1, 0, 0); rp.end();
      return 'in_place';
    }
    const p2 = encoder.beginComputePass(tsW2 ? { timestampWrites: tsW2 } : undefined);
    p2.setPipeline(compPipe);
    p2.setBindGroup(0, lookupBgCache(device, compBgCache, compPipe, [
      { binding: 0, resource: { buffer: compUni } }, { binding: 1, resource: hdrSrcView },
      { binding: 2, resource: finalBloomView }, { binding: 3, resource: samp }, { binding: 4, resource: targetDst },
    ], hdrSrcView, finalBloomView, targetDst, bgCnt));
    p2.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1); p2.end();
    return true;
  }

  return {
    encode,
    applyConfig,
    setEnabled: (v) => { isOn = Boolean(v); },
    setAutoHalfRes4k: (v) => { curAutoHalf4k = Boolean(v); },
    setIntensity: (v) => { curInt = Math.max(0, Math.min(2.0, numOr(v, curInt))); },
    setThreshold: (v) => { curThr = Math.max(0.2, numOr(v, curThr)); },
    setScatter: (v) => { curScatter = Math.max(0.1, Math.min(0.95, numOr(v, curScatter))); },
    get isEnabled() { return isOn; },
    getStats: () => ({
      enabled: isOn, autoHalfRes4k: curAutoHalf4k, halfResActive: lastHalfActive,
      pyramidLevels: SIMPLE_BLOOM_PYRAMID_LEVELS,
      pyramidSizes: pyramidSizes.map((s) => [s[0], s[1]]),
      bloomSize: pyramidSizes.length > 0 ? [pyramidSizes[0][0], pyramidSizes[0][1]] : null,
      bindGroupCreateCount: bgCnt.n,
      threshold: curThr, softKnee: curKnee, intensity: curInt, bloomClamp: curClamp, scatter: curScatter,
    }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsub();
      releasePyramidTexs();
      preUni?.destroy(); compUni?.destroy();
      for (let i = 0; i < downUnis.length; i += 1) downUnis[i].destroy();
      for (let i = 0; i < upUnis.length; i += 1) upUnis[i].destroy();
      downUnis.length = 0; upUnis.length = 0;
    },
  };
}

/** 创建惰性 WebGPU SimpleDoF Pass（直连 atmosphere-post.json，2K/4K 自动 0.5x 半分辨弥散圆 + 焦内原生锐度合成，BindGroup 零新建）。 */
export function createWebGpuSimpleDofPass({
  device,
  configRegistry = getDefaultFtConfigRegistry(),
  enabled = undefined,
  autoHalfRes4k = undefined,
  mode = undefined,
  tapCount = undefined,
  focusDepthRz = undefined,
  focusRange = undefined,
  maxBlurPx = undefined,
} = {}) {
  const cfg0 = configRegistry.getDomain('atmosphere-post').simpleDof;
  let pipe = null, upPipe = null, uniGpu = null, upUniGpu = null, linSamp = null;
  let halfTex = null, halfView = null, hW = 0, hH = 0, lastHalfActive = false;
  const uF32 = new Float32Array(8), uUpF32 = new Float32Array(4);
  const fullBgCache = [], halfBgCache = [], upBgCache = [], bgCnt = { n: 0 };
  let isOn = Boolean(enabled ?? cfg0.enabled);
  let curAutoHalf4k = Boolean(autoHalfRes4k ?? cfg0.autoHalfRes4k ?? true);
  let curMode = Number(mode ?? cfg0.mode) | 0;
  let curTaps = Number(tapCount ?? cfg0.tapCount) | 0;
  let curFocusRz = Number(focusDepthRz ?? cfg0.focusDepthRz);
  let curFocusRange = Number(focusRange ?? cfg0.focusRange);
  let curMaxBlur = Number(maxBlurPx ?? cfg0.maxBlurPx);
  let disposed = false;

  function releaseHalfTex() {
    if (halfTex) { halfTex.destroy(); halfTex = null; halfView = null; hW = 0; hH = 0; }
    halfBgCache.length = 0; upBgCache.length = 0;
  }

  function applyConfig(c, syncEnabled = true) {
    if (!c) return;
    if (syncEnabled) isOn = Boolean(c.enabled);
    if (c.autoHalfRes4k !== undefined) curAutoHalf4k = Boolean(c.autoHalfRes4k);
    curMode = numOr(c.mode, curMode) | 0;
    curTaps = Math.max(0, Math.min(8, numOr(c.tapCount, curTaps) | 0));
    curFocusRz = Math.max(0.001, Math.min(0.99, numOr(c.focusDepthRz, curFocusRz)));
    curFocusRange = Math.max(0.01, Math.min(0.5, numOr(c.focusRange, curFocusRange)));
    curMaxBlur = Math.max(1.0, Math.min(12.0, numOr(c.maxBlurPx, curMaxBlur)));
  }
  const unsub = configRegistry.onChange(({ domain, values, changedPath }) => {
    if (domain === 'atmosphere-post') applyConfig(values?.simpleDof, !changedPath || changedPath === '*' || changedPath === 'simpleDof.enabled');
  });

  function encode(encoder, { width, height, hdrSrcView, mergedDepthView, hdrDstView, halfResScale = undefined, tsFrame = null }) {
    if (disposed || !isOn || !device || curMode === 0 || curTaps <= 0 || !hdrSrcView || !mergedDepthView || !hdrDstView) return false;
    const bufUsage = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);
    if (!pipe) {
      pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SIMPLE_DOF_COMPUTE }), entryPoint: 'main' } });
      uniGpu = device.createBuffer({ size: 32, usage: bufUsage });
    }
    const isHighRes = width >= 2560 || height >= 1440 || (width * height) >= 3600000;
    const useHalf = halfResScale === 0.5 || (halfResScale === undefined && curAutoHalf4k && isHighRes);
    lastHalfActive = useHalf;
    const tsW = tsFrame?.passWrites?.('simple_dof');

    if (useHalf) {
      if (!upPipe) {
        upPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SIMPLE_DOF_UPSAMPLE }), entryPoint: 'main' } });
        upUniGpu = device.createBuffer({ size: 16, usage: bufUsage });
        linSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      }
      const nw = Math.max(2, Math.ceil(width / 2)), nh = Math.max(2, Math.ceil(height / 2));
      if (!halfTex || hW !== nw || hH !== nh) {
        releaseHalfTex();
        const texUsage = (globalThis.GPUTextureUsage?.STORAGE_BINDING ?? 8) | (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 4);
        hW = nw; hH = nh;
        halfTex = device.createTexture({ size: [nw, nh, 1], format: 'rgba16float', usage: texUsage });
        halfView = halfTex.createView();
      }
      uF32[0] = hW; uF32[1] = hH; uF32[2] = curFocusRz; uF32[3] = curFocusRange;
      uF32[4] = curMode; uF32[5] = curTaps; uF32[6] = curMaxBlur * 0.5; uF32[7] = 2.0;
      device.queue.writeBuffer(uniGpu, 0, uF32);
      const p1 = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
      p1.setPipeline(pipe);
      p1.setBindGroup(0, lookupBgCache(device, halfBgCache, pipe, [
        { binding: 0, resource: { buffer: uniGpu } }, { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: mergedDepthView }, { binding: 3, resource: halfView },
      ], hdrSrcView, mergedDepthView, halfView, bgCnt));
      p1.dispatchWorkgroups(Math.ceil(hW / 8), Math.ceil(hH / 8), 1); p1.end();

      uUpF32[0] = width; uUpF32[1] = height; uUpF32[2] = 0; uUpF32[3] = 0;
      device.queue.writeBuffer(upUniGpu, 0, uUpF32);
      const tsWUp = tsFrame?.passWrites?.('simple_dof');
      const p2 = encoder.beginComputePass(tsWUp ? { timestampWrites: tsWUp } : undefined);
      p2.setPipeline(upPipe);
      p2.setBindGroup(0, lookupBgCache(device, upBgCache, upPipe, [
        { binding: 0, resource: { buffer: upUniGpu } }, { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: halfView }, { binding: 3, resource: linSamp }, { binding: 4, resource: hdrDstView },
      ], hdrSrcView, halfView, hdrDstView, bgCnt));
      p2.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1); p2.end();
      return true;
    }

    if (halfTex) releaseHalfTex();
    uF32[0] = width; uF32[1] = height; uF32[2] = curFocusRz; uF32[3] = curFocusRange;
    uF32[4] = curMode; uF32[5] = curTaps; uF32[6] = curMaxBlur; uF32[7] = 1.0;
    device.queue.writeBuffer(uniGpu, 0, uF32);
    const pass = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, lookupBgCache(device, fullBgCache, pipe, [
      { binding: 0, resource: { buffer: uniGpu } }, { binding: 1, resource: hdrSrcView },
      { binding: 2, resource: mergedDepthView }, { binding: 3, resource: hdrDstView },
    ], hdrSrcView, mergedDepthView, hdrDstView, bgCnt));
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1); pass.end();
    return true;
  }

  return {
    encode,
    applyConfig,
    setEnabled: (v) => { isOn = Boolean(v); },
    setAutoHalfRes4k: (v) => { curAutoHalf4k = Boolean(v); if (!curAutoHalf4k) releaseHalfTex(); },
    setMode: (m) => { curMode = m | 0; },
    setTapCount: (t) => { curTaps = Math.max(0, Math.min(8, t | 0)); },
    get isEnabled() { return isOn; },
    getStats: () => ({
      enabled: isOn, autoHalfRes4k: curAutoHalf4k, halfResActive: lastHalfActive,
      halfResSize: halfTex ? [hW, hH] : null, bindGroupCreateCount: bgCnt.n,
      mode: curMode, tapCount: curTaps, focusDepthRz: curFocusRz, focusRange: curFocusRange, maxBlurPx: curMaxBlur,
    }),
    dispose: () => { if (disposed) return; disposed = true; unsub(); releaseHalfTex(); fullBgCache.length = 0; uniGpu?.destroy(); upUniGpu?.destroy(); },
  };
}
