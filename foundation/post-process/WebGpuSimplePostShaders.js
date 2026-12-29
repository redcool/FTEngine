// WebGpuSimplePostShaders.js — PowerPost 风格 SimpleBloom 与 SimpleDoF 的 WGSL 着色器源码集（L0 foundation/post-process · <=205L）。
// 零 Three.js / 零 DOM 依赖、严格 0 Storage Buffer，供 WebGpuSimplePostPasses.js 与 audit:shaders 复用。

/** 独立可编译 WGSL Compute：SimpleBloom 高亮软膝预滤 + 4-Tap 盒采降采样（支持 1/4 与 4K 1/6 自适应步长，0 Storage Buffer）。 */
export const WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER = /* wgsl */ `
struct BloomPreUniforms {
  dimsAndParams : vec4<f32>, // x=qW, y=qH, z=threshold, w=softKnee
  srcAndClamp   : vec4<f32>, // x=srcW, y=srcH, z=bloomClamp, w=divStep(4/6)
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
  let stepI = max(2, i32(round(max(4.0, uBp.srcAndClamp.w))));
  let base = vec2<i32>(i32(gid.x) * stepI, i32(gid.y) * stepI);
  let oA = max(1, stepI / 4); let oB = max(2, (stepI * 3) / 4);
  let c0 = textureLoad(hdrSrcTex, clamp(base + vec2<i32>(oA, oA), vec2<i32>(0), vec2<i32>(sW - 1, sH - 1)), 0).rgb;
  let c1 = textureLoad(hdrSrcTex, clamp(base + vec2<i32>(oB, oA), vec2<i32>(0), vec2<i32>(sW - 1, sH - 1)), 0).rgb;
  let c2 = textureLoad(hdrSrcTex, clamp(base + vec2<i32>(oA, oB), vec2<i32>(0), vec2<i32>(sW - 1, sH - 1)), 0).rgb;
  let c3 = textureLoad(hdrSrcTex, clamp(base + vec2<i32>(oB, oB), vec2<i32>(0), vec2<i32>(sW - 1, sH - 1)), 0).rgb;
  let avg = (c0 + c1 + c2 + c3) * 0.25;
  let filtered = prefilterColor(avg, uBp.dimsAndParams.z, uBp.dimsAndParams.w, max(0.5, uBp.srcAndClamp.z));
  textureStore(bloomOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(filtered, 1.0));
}
`;

/** 独立可编译 WGSL Compute：SimpleBloom 4-Tap Dual-Kawase 上采样 + 片元显式求和合成（保留 alpha 粗糙度，0 Storage Buffer）。 */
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
  let base = textureLoad(hdrSrcTex, px, 0);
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
  textureStore(hdrDstOut, px, vec4<f32>(base.rgb + bloom, base.a));
}
`;

/** 独立可编译 WGSL Render：SimpleBloom 原位全屏三角形上采叠加（省 1 次 4K 66MB HDR 读取 + 省 1 次 4K Ping-Pong 交换，保留 alpha 粗糙度）。 */
export const WGSL_WEBGPU_SIMPLE_BLOOM_INPLACE_ADD = /* wgsl */ `
struct BloomCompUniforms { dimsAndInt : vec4<f32>, };
@group(0) @binding(0) var<uniform> uBc : BloomCompUniforms;
@group(0) @binding(1) var bloomTex : texture_2d<f32>;
@group(0) @binding(2) var linSamp  : sampler;
struct VsOut { @builtin(position) pos : vec4<f32>, @location(0) uv : vec2<f32>, };
@vertex fn vsMain(@builtin(vertex_index) vid : u32) -> VsOut {
  var o : VsOut;
  let x = f32((vid << 1u) & 2u); let y = f32(vid & 2u);
  o.pos = vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0); o.uv = vec2<f32>(x, y); return o;
}
@fragment fn fsMain(in : VsOut) -> @location(0) vec4<f32> {
  let qDim = max(vec2<f32>(textureDimensions(bloomTex)), vec2<f32>(1.0));
  let off = vec2<f32>(1.25) / qDim;
  let b = (
    textureSampleLevel(bloomTex, linSamp, clamp(in.uv + vec2<f32>(-off.x, -off.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb +
    textureSampleLevel(bloomTex, linSamp, clamp(in.uv + vec2<f32>( off.x, -off.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb +
    textureSampleLevel(bloomTex, linSamp, clamp(in.uv + vec2<f32>(-off.x,  off.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb +
    textureSampleLevel(bloomTex, linSamp, clamp(in.uv + vec2<f32>( off.x,  off.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb
  ) * 0.25;
  return vec4<f32>(min(b * uBc.dimsAndInt.z, vec3<f32>(max(0.5, uBc.dimsAndInt.w))), 0.0);
}
`;

/** 独立可编译 WGSL Compute：PowerPost 风格 4~8-Tap SimpleDoF（兼容全分辨与 4K 0.5× 半分辨步长，0 Storage Buffer）。 */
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
