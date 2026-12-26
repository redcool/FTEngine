// WebGpuSimplePostPasses.js — 参考 PowerPost 高性价比 SimpleBloom + SimpleDoF 的 WebGPU L0 备选后处理组件（L0 foundation/post-process · <=235L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer、默认均关闭（enabled = false）：
//   - 与现有 BoxPostEffects + WebGL2 SimpleBloomPass/SimpleDofPass 100% 思路对齐：
//     1. SimpleBloom: 1/4 分辨率高亮软膝阈值提取（bloomClamp=3.5 防烧白）+ 轻量 Dual-Kawase 4-Tap 模糊 + 片元显式求和 col + bloom * intensity（禁用硬件加色混合坑）；
//     2. SimpleDoF  : 4~8-Tap 单 Pass 弥散圆（战斗默认关，支持望远镜狙击 OPTICS_SCOPE 与剧情特写 CUTSCENE_CLOSEUP）。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';

const _postCfg = getDefaultFtConfigRegistry().getDomain('atmosphere-post');

export const SIMPLE_POST_DEFAULTS = Object.freeze({
  bloomThreshold: _postCfg.simpleBloom.threshold,
  bloomSoftKnee: _postCfg.simpleBloom.softKnee,
  bloomIntensity: _postCfg.simpleBloom.intensity,
  bloomClamp: _postCfg.simpleBloom.bloomClamp,
  dofFocusDepthRz: _postCfg.simpleDof.focusDepthRz,
  dofFocusRange: _postCfg.simpleDof.focusRange,
  dofTapCount: _postCfg.simpleDof.tapCount,
  dofMaxBlurPx: _postCfg.simpleDof.maxBlurPx,
});

/** 独立可编译 WGSL Compute：1/4 分辨率 SimpleBloom 高亮软膝预滤 + 4-Tap 盒采降采样（0 Storage Buffer）。 */
export const WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER = /* wgsl */ `
struct BloomPreUniforms {
  dimsAndParams : vec4<f32>, // x=qW, y=qH, z=threshold, w=softKnee
  srcAndClamp   : vec4<f32>, // x=srcW, y=srcH, z=bloomClamp, w=0
};

@group(0) @binding(0) var<uniform> uBp : BloomPreUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var bloomOut  : texture_storage_2d<rgba16float, write>;

fn prefilterColor(rgb : vec3<f32>, thresh : f32, kneeRatio : f32, maxVal : f32) -> vec3<f32> {
  let c = min(max(rgb, vec3<f32>(0.0)), vec3<f32>(maxVal));
  let br = max(c.r, max(c.g, c.b));
  let knee = max(0.001, thresh * kneeRatio);
  let soft = clamp(br - thresh + knee, 0.0, 2.0 * knee);
  let softTerm = (soft * soft) / (4.0 * knee + 1e-5);
  let contrib = max(softTerm, br - thresh) / max(br, 1e-5);
  return min(c * max(0.0, contrib), vec3<f32>(maxVal));
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let qW = i32(uBp.dimsAndParams.x);
  let qH = i32(uBp.dimsAndParams.y);
  if (i32(gid.x) >= qW || i32(gid.y) >= qH) { return; }

  let sW = i32(uBp.srcAndClamp.x);
  let sH = i32(uBp.srcAndClamp.y);
  let base = vec2<i32>(i32(gid.x) * 4, i32(gid.y) * 4);
  let c0 = textureLoad(hdrSrcTex, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), vec2<i32>(sW - 1, sH - 1)), 0).rgb;
  let c1 = textureLoad(hdrSrcTex, clamp(base + vec2<i32>(3, 1), vec2<i32>(0), vec2<i32>(sW - 1, sH - 1)), 0).rgb;
  let c2 = textureLoad(hdrSrcTex, clamp(base + vec2<i32>(1, 3), vec2<i32>(0), vec2<i32>(sW - 1, sH - 1)), 0).rgb;
  let c3 = textureLoad(hdrSrcTex, clamp(base + vec2<i32>(3, 3), vec2<i32>(0), vec2<i32>(sW - 1, sH - 1)), 0).rgb;
  let avg = (c0 + c1 + c2 + c3) * 0.25;
  let filtered = prefilterColor(avg, uBp.dimsAndParams.z, uBp.dimsAndParams.w, max(0.5, uBp.srcAndClamp.z));
  textureStore(bloomOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(filtered, 1.0));
}
`;

/** 独立可编译 WGSL Compute：SimpleBloom 4-Tap Dual-Kawase 上采样 + 片元显式求和合成（0 Storage Buffer）。 */
export const WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE = /* wgsl */ `
struct BloomCompUniforms {
  dimsAndInt : vec4<f32>, // x=w, y=h, z=intensity, w=bloomClamp
};

@group(0) @binding(0) var<uniform> uBc : BloomCompUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var bloomTex  : texture_2d<f32>;
@group(0) @binding(3) var linSamp   : sampler;
@group(0) @binding(4) var hdrDstOut : texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uBc.dimsAndInt.x);
  let hI = i32(uBc.dimsAndInt.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let base = textureLoad(hdrSrcTex, px, 0).rgb;
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(f32(wI), f32(hI));
  let qDim = max(vec2<f32>(textureDimensions(bloomTex)), vec2<f32>(1.0));
  let off = vec2<f32>(1.25) / qDim;
  let b = (
    textureSampleLevel(bloomTex, linSamp, clamp(uv + vec2<f32>(-off.x, -off.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb +
    textureSampleLevel(bloomTex, linSamp, clamp(uv + vec2<f32>( off.x, -off.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb +
    textureSampleLevel(bloomTex, linSamp, clamp(uv + vec2<f32>(-off.x,  off.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb +
    textureSampleLevel(bloomTex, linSamp, clamp(uv + vec2<f32>( off.x,  off.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb
  ) * 0.25;
  let bloom = min(b * uBc.dimsAndInt.z, vec3<f32>(max(0.5, uBc.dimsAndInt.w)));
  textureStore(hdrDstOut, px, vec4<f32>(base + bloom, 1.0));
}
`;

/** 独立可编译 WGSL Compute：PowerPost 风格 4~8-Tap 单 Pass SimpleDoF（望远镜外缘/剧情特写，0 Storage Buffer）。 */
export const WGSL_WEBGPU_SIMPLE_DOF_COMPUTE = /* wgsl */ `
struct SimpleDofUniforms {
  dimsAndFocus : vec4<f32>, // x=w, y=h, z=focusDepthRz, w=focusRange
  modeAndTaps  : vec4<f32>, // x=mode(0=off,1=scope,2=closeup), y=tapCount(4..8), z=maxBlurPx, w=0
};

@group(0) @binding(0) var<uniform> uDof : SimpleDofUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var hdrDstOut : texture_storage_2d<rgba16float, write>;

const DOF_DISK = array<vec2<f32>, 8>(
  vec2<f32>( 1.0,  0.0), vec2<f32>(-1.0,  0.0), vec2<f32>( 0.0,  1.0), vec2<f32>( 0.0, -1.0),
  vec2<f32>( 0.707,  0.707), vec2<f32>(-0.707,  0.707), vec2<f32>( 0.707, -0.707), vec2<f32>(-0.707, -0.707)
);

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uDof.dimsAndFocus.x);
  let hI = i32(uDof.dimsAndFocus.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let center = textureLoad(hdrSrcTex, px, 0).rgb;
  let mode = i32(uDof.modeAndTaps.x);
  let taps = clamp(i32(uDof.modeAndTaps.y), 0, 8);
  if (mode == 0 || taps <= 0) {
    textureStore(hdrDstOut, px, vec4<f32>(center, 1.0));
    return;
  }

  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(f32(wI), f32(hI));
  var coc : f32 = 0.0;
  if (mode == 1) {
    coc = smoothstep(0.34, 0.52, length(uv - vec2<f32>(0.5)));
  } else {
    let rz = textureLoad(mergedDepthTex, px, 0).r;
    coc = clamp(abs(rz - uDof.dimsAndFocus.z) / max(0.01, uDof.dimsAndFocus.w), 0.0, 1.0);
  }
  if (coc <= 0.01) {
    textureStore(hdrDstOut, px, vec4<f32>(center, 1.0));
    return;
  }

  let radPx = max(1.0, uDof.modeAndTaps.z) * coc;
  var acc = center;
  var wSum : f32 = 1.0;
  for (var i : i32 = 0; i < 8; i = i + 1) {
    if (i >= taps) { break; }
    let spx = clamp(px + vec2<i32>(DOF_DISK[i] * radPx), vec2<i32>(0), vec2<i32>(wI - 1, hI - 1));
    acc += textureLoad(hdrSrcTex, spx, 0).rgb;
    wSum += 1.0;
  }
  textureStore(hdrDstOut, px, vec4<f32>(acc / wSum, 1.0));
}
`;

/** 创建惰性 WebGPU SimpleBloom Pass（直连 atmosphere-post.json，支持 FTEditor 热修改立即生效，默认关闭零显存）。 */
export function createWebGpuSimpleBloomPass({
  device,
  configRegistry = getDefaultFtConfigRegistry(),
  enabled = undefined,
  threshold = undefined,
  softKnee = undefined,
  intensity = undefined,
  bloomClamp = undefined,
} = {}) {
  const cfg0 = configRegistry.getDomain('atmosphere-post').simpleBloom;
  let prePipe = null, compPipe = null, preUni = null, compUni = null, samp = null;
  let qTex = null, qView = null, qW = 0, qH = 0;
  const uPre = new Float32Array(8), uComp = new Float32Array(4);
  let isOn = Boolean(enabled ?? cfg0.enabled);
  let curInt = Number(intensity ?? cfg0.intensity);
  let curThr = Number(threshold ?? cfg0.threshold);
  let curKnee = Number(softKnee ?? cfg0.softKnee);
  let curClamp = Number(bloomClamp ?? cfg0.bloomClamp);
  let disposed = false;

  function applyConfig(c) {
    if (!c) return;
    isOn = Boolean(c.enabled);
    curThr = Math.max(0.2, Number(c.threshold) || curThr);
    curKnee = Math.max(0.05, Math.min(1.0, Number(c.softKnee) || curKnee));
    curInt = Math.max(0, Math.min(2.0, Number(c.intensity) ?? curInt));
    curClamp = Math.max(0.5, Number(c.bloomClamp) || curClamp);
  }
  const unsub = configRegistry.onChange(({ domain, values }) => {
    if (domain === 'atmosphere-post') applyConfig(values?.simpleBloom);
  });

  function ensure(w, h) {
    if (!prePipe) {
      prePipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER }), entryPoint: 'main' } });
      compPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE }), entryPoint: 'main' } });
      preUni = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      compUni = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      samp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    }
    const nw = Math.max(4, Math.ceil(w / 4)), nh = Math.max(4, Math.ceil(h / 4));
    if (!qTex || qW !== nw || qH !== nh) {
      qTex?.destroy(); qW = nw; qH = nh;
      qTex = device.createTexture({ size: [nw, nh, 1], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
      qView = qTex.createView();
    }
  }

  function encode(encoder, { width, height, hdrSrcView, hdrDstView }) {
    if (disposed || !isOn || !hdrSrcView || !hdrDstView) return false;
    ensure(width, height);
    uPre[0] = qW; uPre[1] = qH; uPre[2] = curThr; uPre[3] = curKnee;
    uPre[4] = width; uPre[5] = height; uPre[6] = curClamp; uPre[7] = 0;
    device.queue.writeBuffer(preUni, 0, uPre);
    const p1 = encoder.beginComputePass();
    p1.setPipeline(prePipe);
    p1.setBindGroup(0, device.createBindGroup({
      layout: prePipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: preUni } }, { binding: 1, resource: hdrSrcView }, { binding: 2, resource: qView }],
    }));
    p1.dispatchWorkgroups(Math.ceil(qW / 8), Math.ceil(qH / 8), 1); p1.end();

    uComp[0] = width; uComp[1] = height; uComp[2] = curInt; uComp[3] = curClamp;
    device.queue.writeBuffer(compUni, 0, uComp);
    const p2 = encoder.beginComputePass();
    p2.setPipeline(compPipe);
    p2.setBindGroup(0, device.createBindGroup({
      layout: compPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: compUni } }, { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: qView }, { binding: 3, resource: samp }, { binding: 4, resource: hdrDstView },
      ],
    }));
    p2.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1); p2.end();
    return true;
  }

  return {
    encode,
    applyConfig,
    setEnabled: (v) => { isOn = Boolean(v); },
    setIntensity: (v) => { curInt = Math.max(0, Math.min(2.0, Number(v) || 0)); },
    setThreshold: (v) => { curThr = Math.max(0.2, Number(v) || 1.15); },
    get isEnabled() { return isOn; },
    getStats: () => ({ enabled: isOn, threshold: curThr, softKnee: curKnee, intensity: curInt, bloomClamp: curClamp }),
    dispose: () => { if (disposed) return; disposed = true; unsub(); qTex?.destroy(); preUni?.destroy(); compUni?.destroy(); },
  };
}

/** 创建惰性 WebGPU SimpleDoF Pass（直连 atmosphere-post.json，支持 FTEditor 热修改立即生效，战斗默认关零开销）。 */
export function createWebGpuSimpleDofPass({
  device,
  configRegistry = getDefaultFtConfigRegistry(),
  enabled = undefined,
  mode = undefined,
  tapCount = undefined,
  focusDepthRz = undefined,
  focusRange = undefined,
  maxBlurPx = undefined,
} = {}) {
  const cfg0 = configRegistry.getDomain('atmosphere-post').simpleDof;
  let pipe = null, uniGpu = null;
  const uF32 = new Float32Array(8);
  let isOn = Boolean(enabled ?? cfg0.enabled);
  let curMode = Number(mode ?? cfg0.mode) | 0;
  let curTaps = Number(tapCount ?? cfg0.tapCount) | 0;
  let curFocusRz = Number(focusDepthRz ?? cfg0.focusDepthRz);
  let curFocusRange = Number(focusRange ?? cfg0.focusRange);
  let curMaxBlur = Number(maxBlurPx ?? cfg0.maxBlurPx);
  let disposed = false;

  function applyConfig(c) {
    if (!c) return;
    isOn = Boolean(c.enabled);
    curMode = Number(c.mode) | 0;
    curTaps = Math.max(0, Math.min(8, Number(c.tapCount) | 0));
    curFocusRz = Math.max(0.001, Math.min(0.99, Number(c.focusDepthRz) || curFocusRz));
    curFocusRange = Math.max(0.01, Math.min(0.5, Number(c.focusRange) || curFocusRange));
    curMaxBlur = Math.max(1.0, Math.min(12.0, Number(c.maxBlurPx) || curMaxBlur));
  }
  const unsub = configRegistry.onChange(({ domain, values }) => {
    if (domain === 'atmosphere-post') applyConfig(values?.simpleDof);
  });

  function encode(encoder, { width, height, hdrSrcView, mergedDepthView, hdrDstView }) {
    if (disposed || !isOn || curMode === 0 || curTaps <= 0 || !hdrSrcView || !mergedDepthView || !hdrDstView) return false;
    if (!pipe) {
      pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SIMPLE_DOF_COMPUTE }), entryPoint: 'main' } });
      uniGpu = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    }
    uF32[0] = width; uF32[1] = height; uF32[2] = curFocusRz; uF32[3] = curFocusRange;
    uF32[4] = curMode; uF32[5] = curTaps; uF32[6] = curMaxBlur; uF32[7] = 0;
    device.queue.writeBuffer(uniGpu, 0, uF32);
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipe);
    pass.setBindGroup(0, device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniGpu } }, { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: mergedDepthView }, { binding: 3, resource: hdrDstView },
      ],
    }));
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1); pass.end();
    return true;
  }

  return {
    encode,
    applyConfig,
    setEnabled: (v) => { isOn = Boolean(v); },
    setMode: (m) => { curMode = m | 0; },
    setTapCount: (t) => { curTaps = Math.max(0, Math.min(8, t | 0)); },
    get isEnabled() { return isOn; },
    getStats: () => ({ enabled: isOn, mode: curMode, tapCount: curTaps, focusDepthRz: curFocusRz, focusRange: curFocusRange, maxBlurPx: curMaxBlur }),
    dispose: () => { if (disposed) return; disposed = true; unsub(); uniGpu?.destroy(); },
  };
}
