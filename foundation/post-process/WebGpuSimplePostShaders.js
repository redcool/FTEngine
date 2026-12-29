// WebGpuSimplePostShaders.js — PowerPost 风格多级丝滑 SimpleBloom (Jimenez 13-Tap + 4级 Tent 上采金字塔) 与 SimpleDoF 的 WGSL 着色器集（L0 · <=320L）。
// 零 Three.js / 零 DOM 依赖、严格 0 Storage Buffer，供 WebGpuSimplePostPasses.js 与 audit:shaders 复用。

const WGSL_JIMENEZ_13TAP_COMMON = /* wgsl */ `
fn sampleClampedBilinear(tex : texture_2d<f32>, samp : sampler, uv : vec2<f32>, halfTexel : vec2<f32>) -> vec3<f32> {
  let cuv = clamp(uv, halfTexel, vec2<f32>(1.0) - halfTexel);
  return min(max(textureSampleLevel(tex, samp, cuv, 0.0).rgb, vec3<f32>(0.0)), vec3<f32>(65504.0));
}

fn tentUpsample9Tap(tex : texture_2d<f32>, samp : sampler, uv : vec2<f32>, texel : vec2<f32>, radius : f32) -> vec3<f32> {
  let d = texel * radius;
  let ht = texel * 0.5;
  let c00 = sampleClampedBilinear(tex, samp, uv + vec2<f32>(-d.x, -d.y), ht);
  let c10 = sampleClampedBilinear(tex, samp, uv + vec2<f32>( 0.0, -d.y), ht);
  let c20 = sampleClampedBilinear(tex, samp, uv + vec2<f32>( d.x, -d.y), ht);
  let c01 = sampleClampedBilinear(tex, samp, uv + vec2<f32>(-d.x,  0.0), ht);
  let c11 = sampleClampedBilinear(tex, samp, uv, ht);
  let c21 = sampleClampedBilinear(tex, samp, uv + vec2<f32>( d.x,  0.0), ht);
  let c02 = sampleClampedBilinear(tex, samp, uv + vec2<f32>(-d.x,  d.y), ht);
  let c12 = sampleClampedBilinear(tex, samp, uv + vec2<f32>( 0.0,  d.y), ht);
  let c22 = sampleClampedBilinear(tex, samp, uv + vec2<f32>( d.x,  d.y), ht);
  return (c11 * 4.0 + (c10 + c01 + c21 + c12) * 2.0 + (c00 + c20 + c02 + c22)) * 0.0625;
}
`;

/** 独立可编译 WGSL Compute：Mip 0 (1/2 分辨率) 硬件双线性 Jimenez 13-Tap 抗混叠预滤 + 软膝阈值 + 保色 Soft-Reinhard + 5 组 Karis 防萤火虫。 */
export const WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER = /* wgsl */ `
struct BloomPreUniforms {
  dimsAndParams : vec4<f32>, // x=dstW, y=dstH, z=threshold, w=softKnee
  srcAndClamp   : vec4<f32>, // x=invSrcW, y=invSrcH, z=bloomClamp, w=karisStrength
};

@group(0) @binding(0) var<uniform> uBp : BloomPreUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var linSamp   : sampler;
@group(0) @binding(3) var bloomOut  : texture_storage_2d<rgba16float, write>;
${WGSL_JIMENEZ_13TAP_COMMON}

fn prefilterSoftReinhard(rgb : vec3<f32>, thresh : f32, kneeRatio : f32, maxVal : f32) -> vec3<f32> {
  let br = max(rgb.r, max(rgb.g, rgb.b));
  let knee = max(0.001, thresh * kneeRatio);
  let soft = clamp(br - thresh + knee, 0.0, 2.0 * knee);
  let softTerm = (soft * soft) / (4.0 * knee + 1e-5);
  let contrib = max(softTerm, br - thresh) / max(br, 1e-5);
  let extracted = rgb * max(0.0, contrib);
  let luma = max(dot(extracted, vec3<f32>(0.2126, 0.7152, 0.0722)), 1e-4);
  return extracted * (maxVal / (luma + maxVal));
}

fn karisWeight(c : vec3<f32>) -> f32 {
  return 1.0 / (1.0 + max(dot(c, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0));
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let dW = i32(uBp.dimsAndParams.x);
  let dH = i32(uBp.dimsAndParams.y);
  if (i32(gid.x) >= dW || i32(gid.y) >= dH) { return; }

  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / vec2<f32>(f32(dW), f32(dH));
  let tx = uBp.srcAndClamp.xy;
  let ht = tx * 0.5;
  let thr = uBp.dimsAndParams.z;
  let knee = uBp.dimsAndParams.w;
  let cap = max(0.5, uBp.srcAndClamp.z);

  let a = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv + vec2<f32>(-2.0, -2.0) * tx, ht), thr, knee, cap);
  let b = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv + vec2<f32>( 0.0, -2.0) * tx, ht), thr, knee, cap);
  let c = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv + vec2<f32>( 2.0, -2.0) * tx, ht), thr, knee, cap);
  let d = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv + vec2<f32>(-2.0,  0.0) * tx, ht), thr, knee, cap);
  let e = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv, ht), thr, knee, cap);
  let f = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv + vec2<f32>( 2.0,  0.0) * tx, ht), thr, knee, cap);
  let g = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv + vec2<f32>(-2.0,  2.0) * tx, ht), thr, knee, cap);
  let h = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv + vec2<f32>( 0.0,  2.0) * tx, ht), thr, knee, cap);
  let i = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv + vec2<f32>( 2.0,  2.0) * tx, ht), thr, knee, cap);
  let j = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv + vec2<f32>(-1.0, -1.0) * tx, ht), thr, knee, cap);
  let k = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv + vec2<f32>( 1.0, -1.0) * tx, ht), thr, knee, cap);
  let l = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv + vec2<f32>(-1.0,  1.0) * tx, ht), thr, knee, cap);
  let m = prefilterSoftReinhard(sampleClampedBilinear(hdrSrcTex, linSamp, uv + vec2<f32>( 1.0,  1.0) * tx, ht), thr, knee, cap);

  let g0 = (j + k + l + m) * 0.25;
  let g1 = (a + b + d + e) * 0.25;
  let g2 = (b + c + e + f) * 0.25;
  let g3 = (d + e + g + h) * 0.25;
  let g4 = (e + f + h + i) * 0.25;
  let w0 = 0.500 * karisWeight(g0);
  let w1 = 0.125 * karisWeight(g1);
  let w2 = 0.125 * karisWeight(g2);
  let w3 = 0.125 * karisWeight(g3);
  let w4 = 0.125 * karisWeight(g4);
  let outRgb = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / max(w0 + w1 + w2 + w3 + w4, 1e-5);
  textureStore(bloomOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(outRgb, 1.0));
}
`;

/** 独立可编译 WGSL Compute：Mip 1..3 (1/2 -> 1/4 -> 1/8 -> 1/16) Jimenez 13-Tap 能量守恒平滑下采样。 */
export const WGSL_WEBGPU_SIMPLE_BLOOM_DOWNSAMPLE = /* wgsl */ `
struct BloomDownUniforms {
  dstAndInvSrc : vec4<f32>, // x=dstW, y=dstH, z=invSrcW, w=invSrcH
};
@group(0) @binding(0) var<uniform> uBd : BloomDownUniforms;
@group(0) @binding(1) var srcMipTex : texture_2d<f32>;
@group(0) @binding(2) var linSamp   : sampler;
@group(0) @binding(3) var dstMipOut : texture_storage_2d<rgba16float, write>;
${WGSL_JIMENEZ_13TAP_COMMON}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let dW = i32(uBd.dstAndInvSrc.x);
  let dH = i32(uBd.dstAndInvSrc.y);
  if (i32(gid.x) >= dW || i32(gid.y) >= dH) { return; }

  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / vec2<f32>(f32(dW), f32(dH));
  let tx = uBd.dstAndInvSrc.zw;
  let ht = tx * 0.5;
  let a = sampleClampedBilinear(srcMipTex, linSamp, uv + vec2<f32>(-2.0, -2.0) * tx, ht);
  let b = sampleClampedBilinear(srcMipTex, linSamp, uv + vec2<f32>( 0.0, -2.0) * tx, ht);
  let c = sampleClampedBilinear(srcMipTex, linSamp, uv + vec2<f32>( 2.0, -2.0) * tx, ht);
  let d = sampleClampedBilinear(srcMipTex, linSamp, uv + vec2<f32>(-2.0,  0.0) * tx, ht);
  let e = sampleClampedBilinear(srcMipTex, linSamp, uv, ht);
  let f = sampleClampedBilinear(srcMipTex, linSamp, uv + vec2<f32>( 2.0,  0.0) * tx, ht);
  let g = sampleClampedBilinear(srcMipTex, linSamp, uv + vec2<f32>(-2.0,  2.0) * tx, ht);
  let h = sampleClampedBilinear(srcMipTex, linSamp, uv + vec2<f32>( 0.0,  2.0) * tx, ht);
  let i = sampleClampedBilinear(srcMipTex, linSamp, uv + vec2<f32>( 2.0,  2.0) * tx, ht);
  let j = sampleClampedBilinear(srcMipTex, linSamp, uv + vec2<f32>(-1.0, -1.0) * tx, ht);
  let k = sampleClampedBilinear(srcMipTex, linSamp, uv + vec2<f32>( 1.0, -1.0) * tx, ht);
  let l = sampleClampedBilinear(srcMipTex, linSamp, uv + vec2<f32>(-1.0,  1.0) * tx, ht);
  let m = sampleClampedBilinear(srcMipTex, linSamp, uv + vec2<f32>( 1.0,  1.0) * tx, ht);

  let outRgb = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  textureStore(dstMipOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(outRgb, 1.0));
}
`;

/** 独立可编译 WGSL Compute：逆向 9-Tap 3x3 Tent Filter 渐进上采样 (1/16 -> 1/8 -> 1/4 -> 1/2)。 */
export const WGSL_WEBGPU_SIMPLE_BLOOM_UPSAMPLE_TENT = /* wgsl */ `
struct BloomUpUniforms {
  dstAndInvLow : vec4<f32>, // x=dstW, y=dstH, z=invLowW, w=invLowH
  scatterPad   : vec4<f32>, // x=scatter(0.65), y=radius(1.0), z=0, w=0
};
@group(0) @binding(0) var<uniform> uBu : BloomUpUniforms;
@group(0) @binding(1) var lowMipTex  : texture_2d<f32>;
@group(0) @binding(2) var highMipTex : texture_2d<f32>;
@group(0) @binding(3) var linSamp    : sampler;
@group(0) @binding(4) var upMipOut   : texture_storage_2d<rgba16float, write>;
${WGSL_JIMENEZ_13TAP_COMMON}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let dW = i32(uBu.dstAndInvLow.x);
  let dH = i32(uBu.dstAndInvLow.y);
  if (i32(gid.x) >= dW || i32(gid.y) >= dH) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(f32(dW), f32(dH));
  let lowBlur = tentUpsample9Tap(lowMipTex, linSamp, uv, uBu.dstAndInvLow.zw, max(0.5, uBu.scatterPad.y));
  let highBase = textureLoad(highMipTex, px, 0).rgb;
  let s = clamp(uBu.scatterPad.x, 0.0, 1.0);
  textureStore(upMipOut, px, vec4<f32>(mix(highBase, lowBlur, s), 1.0));
}
`;

/** 独立可编译 WGSL Compute：SimpleBloom 1/2 顶层金字塔 9-Tap Tent 丝滑上采样 + 片元显式求和合成（保留 alpha 粗糙度，0 Storage Buffer）。 */
export const WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE = /* wgsl */ `
struct BloomCompUniforms {
  dimsAndInt : vec4<f32>, // x=w, y=h, z=intensity, w=bloomClamp
};
@group(0) @binding(0) var<uniform> uBc : BloomCompUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var bloomTex  : texture_2d<f32>;
@group(0) @binding(3) var linSamp   : sampler;
@group(0) @binding(4) var hdrDstOut : texture_storage_2d<rgba16float, write>;
${WGSL_JIMENEZ_13TAP_COMMON}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uBc.dimsAndInt.x);
  let hI = i32(uBc.dimsAndInt.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let base = textureLoad(hdrSrcTex, px, 0);
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(f32(wI), f32(hI));
  let invDim = vec2<f32>(1.0) / max(vec2<f32>(textureDimensions(bloomTex)), vec2<f32>(1.0));
  let b = tentUpsample9Tap(bloomTex, linSamp, uv, invDim, 1.0);
  let bloom = min(b * uBc.dimsAndInt.z, vec3<f32>(max(0.5, uBc.dimsAndInt.w)));
  textureStore(hdrDstOut, px, vec4<f32>(base.rgb + bloom, base.a));
}
`;

/** 独立可编译 WGSL Render：SimpleBloom 原位全屏三角形 9-Tap Tent 上采叠加（省 1 次 4K 66MB HDR 读取与 Ping-Pong，保留 alpha 粗糙度）。 */
export const WGSL_WEBGPU_SIMPLE_BLOOM_INPLACE_ADD = /* wgsl */ `
struct BloomCompUniforms { dimsAndInt : vec4<f32>, };
@group(0) @binding(0) var<uniform> uBc : BloomCompUniforms;
@group(0) @binding(1) var bloomTex : texture_2d<f32>;
@group(0) @binding(2) var linSamp  : sampler;
${WGSL_JIMENEZ_13TAP_COMMON}
struct VsOut { @builtin(position) pos : vec4<f32>, @location(0) uv : vec2<f32>, };
@vertex fn vsMain(@builtin(vertex_index) vid : u32) -> VsOut {
  var o : VsOut;
  let x = f32((vid << 1u) & 2u); let y = f32(vid & 2u);
  o.pos = vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0); o.uv = vec2<f32>(x, y); return o;
}
@fragment fn fsMain(in : VsOut) -> @location(0) vec4<f32> {
  let invDim = vec2<f32>(1.0) / max(vec2<f32>(textureDimensions(bloomTex)), vec2<f32>(1.0));
  let b = tentUpsample9Tap(bloomTex, linSamp, in.uv, invDim, 1.0);
  return vec4<f32>(min(b * uBc.dimsAndInt.z, vec3<f32>(max(0.5, uBc.dimsAndInt.w))), 0.0);
}
`;

/** 独立可编译 WGSL Compute：PowerPost 风格 4~8-Tap SimpleDoF（兼容全分辨与 4K 0.5x 半分辨步长，0 Storage Buffer）。 */
export const WGSL_WEBGPU_SIMPLE_DOF_COMPUTE = /* wgsl */ `
struct SimpleDofUniforms {
  dimsAndFocus : vec4<f32>, // x=w, y=h, z=focusDepthRz, w=focusRange
  modeAndTaps  : vec4<f32>, // x=mode(0=off,1=scope,2=closeup), y=tapCount(4..8), z=maxBlurPx, w=stepScale(1/2)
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

  let stepI = max(1, i32(round(max(1.0, uDof.modeAndTaps.w))));
  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let srcDims = vec2<i32>(textureDimensions(hdrSrcTex));
  let fPx = clamp(px * stepI, vec2<i32>(0), srcDims - vec2<i32>(1));
  let centerSample = textureLoad(hdrSrcTex, fPx, 0);
  let center = centerSample.rgb;
  let mode = i32(uDof.modeAndTaps.x);
  let taps = clamp(i32(uDof.modeAndTaps.y), 0, 8);
  if (mode == 0 || taps <= 0) {
    textureStore(hdrDstOut, px, vec4<f32>(center, select(centerSample.a, 0.0, stepI > 1)));
    return;
  }

  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(f32(wI), f32(hI));
  var coc : f32 = 0.0;
  if (mode == 1) {
    coc = smoothstep(0.34, 0.52, length(uv - vec2<f32>(0.5)));
  } else {
    let rz = textureLoad(mergedDepthTex, fPx, 0).r;
    coc = clamp(abs(rz - uDof.dimsAndFocus.z) / max(0.01, uDof.dimsAndFocus.w), 0.0, 1.0);
  }
  if (coc <= 0.01) {
    textureStore(hdrDstOut, px, vec4<f32>(center, select(centerSample.a, 0.0, stepI > 1)));
    return;
  }

  let radPx = max(1.0, uDof.modeAndTaps.z) * coc * f32(stepI);
  var acc = center;
  var wSum : f32 = 1.0;
  for (var i : i32 = 0; i < 8; i = i + 1) {
    if (i >= taps) { break; }
    let spx = clamp(fPx + vec2<i32>(DOF_DISK[i] * radPx), vec2<i32>(0), srcDims - vec2<i32>(1));
    acc += textureLoad(hdrSrcTex, spx, 0).rgb;
    wSum += 1.0;
  }
  textureStore(hdrDstOut, px, vec4<f32>(acc / wSum, select(centerSample.a, coc, stepI > 1)));
}
`;

export const WGSL_WEBGPU_SIMPLE_DOF_UPSAMPLE = /* wgsl */ `
struct DofUpUni { dims : vec4<f32>, };
@group(0) @binding(0) var<uniform> uDu : DofUpUni;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var dofHalfTex : texture_2d<f32>;
@group(0) @binding(3) var linSamp : sampler;
@group(0) @binding(4) var hdrDstOut : texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uDu.dims.x); let hI = i32(uDu.dims.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }
  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let base = textureLoad(hdrSrcTex, px, 0);
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(f32(wI), f32(hI));
  let hBlur = textureSampleLevel(dofHalfTex, linSamp, uv, 0.0);
  let w = smoothstep(0.01, 0.35, clamp(hBlur.a, 0.0, 1.0));
  textureStore(hdrDstOut, px, vec4<f32>(mix(base.rgb, hBlur.rgb, w), base.a));
}
`;
