// WebGpuSimplePostShaders.js — PowerPost 多级丝滑 SimpleBloom + 1:1 PowerPost 线性深度双端模糊 SimpleDOF 着色器集（L0 · <=320L）。
// 严格对齐 PowerPost/SimpleDOF.shader：Reversed-Z 反算真实相机线性深度，[focusDistance - depthRange, focusDistance + depthRange]
// 中间清晰带 + 前景/背景两头对称双线性 BoxBlur 平滑模糊（零点采锯齿）+ _Debug 红色/暗化焦段可视化，0 Storage Buffer。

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
  dimsAndParams : vec4<f32>,
  srcAndClamp   : vec4<f32>,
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
  let dW = i32(uBp.dimsAndParams.x); let dH = i32(uBp.dimsAndParams.y);
  if (i32(gid.x) >= dW || i32(gid.y) >= dH) { return; }
  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / vec2<f32>(f32(dW), f32(dH));
  let tx = uBp.srcAndClamp.xy; let ht = tx * 0.5;
  let thr = uBp.dimsAndParams.z; let knee = uBp.dimsAndParams.w; let cap = max(0.5, uBp.srcAndClamp.z);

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

  let g0 = (j + k + l + m) * 0.25; let g1 = (a + b + d + e) * 0.25; let g2 = (b + c + e + f) * 0.25;
  let g3 = (d + e + g + h) * 0.25; let g4 = (e + f + h + i) * 0.25;
  let w0 = 0.500 * karisWeight(g0); let w1 = 0.125 * karisWeight(g1); let w2 = 0.125 * karisWeight(g2);
  let w3 = 0.125 * karisWeight(g3); let w4 = 0.125 * karisWeight(g4);
  let outRgb = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / max(w0 + w1 + w2 + w3 + w4, 1e-5);
  textureStore(bloomOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(outRgb, 1.0));
}
`;

/** 独立可编译 WGSL Compute：Mip 1..3 (1/2 -> 1/4 -> 1/8 -> 1/16) Jimenez 13-Tap 能量守恒平滑下采样。 */
export const WGSL_WEBGPU_SIMPLE_BLOOM_DOWNSAMPLE = /* wgsl */ `
struct BloomDownUniforms { dstAndInvSrc : vec4<f32>, };
@group(0) @binding(0) var<uniform> uBd : BloomDownUniforms;
@group(0) @binding(1) var srcMipTex : texture_2d<f32>;
@group(0) @binding(2) var linSamp   : sampler;
@group(0) @binding(3) var dstMipOut : texture_storage_2d<rgba16float, write>;
${WGSL_JIMENEZ_13TAP_COMMON}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let dW = i32(uBd.dstAndInvSrc.x); let dH = i32(uBd.dstAndInvSrc.y);
  if (i32(gid.x) >= dW || i32(gid.y) >= dH) { return; }
  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / vec2<f32>(f32(dW), f32(dH));
  let tx = uBd.dstAndInvSrc.zw; let ht = tx * 0.5;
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
struct BloomUpUniforms { dstAndInvLow : vec4<f32>, scatterPad : vec4<f32>, };
@group(0) @binding(0) var<uniform> uBu : BloomUpUniforms;
@group(0) @binding(1) var lowMipTex  : texture_2d<f32>;
@group(0) @binding(2) var highMipTex : texture_2d<f32>;
@group(0) @binding(3) var linSamp    : sampler;
@group(0) @binding(4) var upMipOut   : texture_storage_2d<rgba16float, write>;
${WGSL_JIMENEZ_13TAP_COMMON}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let dW = i32(uBu.dstAndInvLow.x); let dH = i32(uBu.dstAndInvLow.y);
  if (i32(gid.x) >= dW || i32(gid.y) >= dH) { return; }
  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(f32(dW), f32(dH));
  let lowBlur = tentUpsample9Tap(lowMipTex, linSamp, uv, uBu.dstAndInvLow.zw, max(0.5, uBu.scatterPad.y));
  let highBase = textureLoad(highMipTex, px, 0).rgb;
  textureStore(upMipOut, px, vec4<f32>(mix(highBase, lowBlur, clamp(uBu.scatterPad.x, 0.0, 1.0)), 1.0));
}
`;

/** 独立可编译 WGSL Compute：SimpleBloom 1/2 顶层金字塔 9-Tap Tent 丝滑上采样 + 片元显式求和合成。 */
export const WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE = /* wgsl */ `
struct BloomCompUniforms { dimsAndInt : vec4<f32>, };
@group(0) @binding(0) var<uniform> uBc : BloomCompUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var bloomTex  : texture_2d<f32>;
@group(0) @binding(3) var linSamp   : sampler;
@group(0) @binding(4) var hdrDstOut : texture_storage_2d<rgba16float, write>;
${WGSL_JIMENEZ_13TAP_COMMON}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uBc.dimsAndInt.x); let hI = i32(uBc.dimsAndInt.y);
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

/** 独立可编译 WGSL Render：SimpleBloom 原位全屏三角形 9-Tap Tent 上采叠加。 */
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

const WGSL_POWER_SIMPLE_DOF_HELPERS = /* wgsl */ `
fn dofLinearEyeDepthFromReversedZ(rawDepth : f32, nearP : f32, farP : f32) -> f32 {
  if (rawDepth <= 0.00001) { return farP; }
  let z01 = 1.0 - clamp(rawDepth, 0.0, 1.0);
  return (nearP * farP) / max(farP - z01 * (farP - nearP), 1e-5);
}
fn dofEvalPowerDualEndRate(linearDepthM : f32, focusDistM : f32, depthRangeM : f32, transitionM : f32) -> f32 {
  let excessM = max(abs(linearDepthM - focusDistM) - max(0.0, depthRangeM), 0.0);
  return smoothstep(0.0001, 0.1, clamp((excessM / max(0.25, transitionM)) * 0.1, 0.0, 1.0));
}
fn dofSamplePowerBoxBlur2Axis(tex : texture_2d<f32>, samp : sampler, uv : vec2<f32>, texel : vec2<f32>, blurSize : f32, steps : i32) -> vec3<f32> {
  let ht = texel * 0.5; let stepX = vec2<f32>(texel.x * blurSize, 0.0); let stepY = vec2<f32>(0.0, texel.y * blurSize);
  let stepD = texel * (blurSize * 0.7071);
  var sumH = sampleClampedBilinear(tex, samp, uv, ht); var sumV = sumH; var count : f32 = 1.0;
  let halfN = clamp(steps, 1, 4);
  for (var k : i32 = 1; k <= 4; k = k + 1) {
    if (k > halfN) { break; }
    let fk = f32(k) * 0.65;
    sumH += sampleClampedBilinear(tex, samp, uv + stepX * fk, ht) + sampleClampedBilinear(tex, samp, uv - stepX * fk, ht);
    sumV += sampleClampedBilinear(tex, samp, uv + stepY * fk, ht) + sampleClampedBilinear(tex, samp, uv - stepY * fk, ht);
    count += 2.0;
  }
  let diag = (sampleClampedBilinear(tex, samp, uv + stepD, ht) + sampleClampedBilinear(tex, samp, uv - stepD, ht) +
    sampleClampedBilinear(tex, samp, uv + vec2<f32>(stepD.x, -stepD.y), ht) + sampleClampedBilinear(tex, samp, uv + vec2<f32>(-stepD.x, stepD.y), ht)) * 0.25;
  return mix((sumH + sumV) / (2.0 * count), diag, 0.35);
}
`;

/** 独立可编译 WGSL Compute：PowerPost SimpleDOF（全分辨直算 或 2K/4K 半分辨 _BlurRT 双线性预模糊，0 Storage Buffer）。 */
export const WGSL_WEBGPU_SIMPLE_DOF_COMPUTE = /* wgsl */ `
struct SimpleDofUniforms {
  dimsAndFocus : vec4<f32>,
  modeAndTaps  : vec4<f32>,
  nearFarDebug : vec4<f32>,
};
@group(0) @binding(0) var<uniform> uDof : SimpleDofUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var linSamp : sampler;
@group(0) @binding(4) var hdrDstOut : texture_storage_2d<rgba16float, write>;
${WGSL_JIMENEZ_13TAP_COMMON}
${WGSL_POWER_SIMPLE_DOF_HELPERS}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uDof.dimsAndFocus.x); let hI = i32(uDof.dimsAndFocus.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }
  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(f32(wI), f32(hI));
  let invSrc = vec2<f32>(1.0) / vec2<f32>(max(vec2<u32>(1u), textureDimensions(hdrSrcTex)));
  let stepI = max(1, i32(round(max(1.0, uDof.modeAndTaps.w))));
  let mode = i32(uDof.modeAndTaps.x); let steps = clamp(i32(uDof.modeAndTaps.y), 0, 4);
  if (stepI > 1) {
    let preBlur = dofSamplePowerBoxBlur2Axis(hdrSrcTex, linSamp, uv, invSrc * 1.5, max(1.0, uDof.modeAndTaps.z), max(2, steps));
    textureStore(hdrDstOut, px, vec4<f32>(preBlur, 1.0)); return;
  }
  let centerSample = textureLoad(hdrSrcTex, px, 0);
  if (mode == 0 || steps <= 0) { textureStore(hdrDstOut, px, centerSample); return; }
  var rate : f32 = 0.0;
  if (mode == 1) { rate = smoothstep(0.34, 0.52, length(uv - vec2<f32>(0.5))); }
  else {
    let linDepthM = dofLinearEyeDepthFromReversedZ(textureLoad(mergedDepthTex, px, 0).r, max(0.01, uDof.nearFarDebug.x), max(2.0, uDof.nearFarDebug.y));
    rate = dofEvalPowerDualEndRate(linDepthM, uDof.dimsAndFocus.z, uDof.dimsAndFocus.w, uDof.nearFarDebug.z);
  }
  if (rate <= 0.0005 && uDof.nearFarDebug.w < 0.5) { textureStore(hdrDstOut, px, centerSample); return; }
  var blurCol = centerSample.rgb;
  if (rate > 0.0005) { blurCol = dofSamplePowerBoxBlur2Axis(hdrSrcTex, linSamp, uv, invSrc, max(0.5, uDof.modeAndTaps.z) * (0.35 + 0.65 * rate), steps); }
  if (uDof.nearFarDebug.w > 0.5) { blurCol = blurCol * 0.14 + vec3<f32>(0.85, 0.06, 0.08); }
  textureStore(hdrDstOut, px, vec4<f32>(mix(centerSample.rgb, blurCol, rate), centerSample.a));
}
`;

/** 独立可编译 WGSL Compute：2K/4K 半分辨 _BlurRT 全分辨线性深度焦段合成（焦内 100% 原生锐利 + 两头丝滑无锯齿 + _Debug）。 */
export const WGSL_WEBGPU_SIMPLE_DOF_UPSAMPLE = /* wgsl */ `
struct DofUpUni { dimsAndFocus : vec4<f32>, nearFarDebug : vec4<f32>, modeAndBlur : vec4<f32>, };
@group(0) @binding(0) var<uniform> uDu : DofUpUni;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var dofHalfTex : texture_2d<f32>;
@group(0) @binding(4) var linSamp : sampler;
@group(0) @binding(5) var hdrDstOut : texture_storage_2d<rgba16float, write>;
${WGSL_JIMENEZ_13TAP_COMMON}
${WGSL_POWER_SIMPLE_DOF_HELPERS}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uDu.dimsAndFocus.x); let hI = i32(uDu.dimsAndFocus.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }
  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let base = textureLoad(hdrSrcTex, px, 0);
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(f32(wI), f32(hI));
  var rate : f32 = 0.0;
  if (i32(uDu.modeAndBlur.x) == 1) { rate = smoothstep(0.34, 0.52, length(uv - vec2<f32>(0.5))); }
  else {
    let linDepthM = dofLinearEyeDepthFromReversedZ(textureLoad(mergedDepthTex, px, 0).r, max(0.01, uDu.nearFarDebug.x), max(2.0, uDu.nearFarDebug.y));
    rate = dofEvalPowerDualEndRate(linDepthM, uDu.dimsAndFocus.z, uDu.dimsAndFocus.w, uDu.nearFarDebug.z);
  }
  if (rate <= 0.0005 && uDu.nearFarDebug.w < 0.5) { textureStore(hdrDstOut, px, base); return; }
  let halfInv = vec2<f32>(1.0) / max(vec2<f32>(textureDimensions(dofHalfTex)), vec2<f32>(1.0));
  var blurCol = tentUpsample9Tap(dofHalfTex, linSamp, uv, halfInv, clamp(uDu.modeAndBlur.y * 0.45 * (0.35 + 0.65 * rate), 0.5, 2.5));
  if (uDu.nearFarDebug.w > 0.5) { blurCol = blurCol * 0.14 + vec3<f32>(0.85, 0.06, 0.08); }
  textureStore(hdrDstOut, px, vec4<f32>(mix(base.rgb, blurCol, rate), base.a));
}
`;
