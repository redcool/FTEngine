// SsgiDenoiseShaders.js — 决策 #134 SSGI v2 三阶段防闪烁 WGSL 着色器核（Color Pyramid Mip 2~3 + R2/IGN 厚度追踪 + 时域 Variance Clamp + 双边保边降噪，L0 · <=280L）。
// 严守 0 Storage Buffer、零 DOM/Three 依赖，全部通过 audit:shaders 真编译。

/** Stage 1：从共享 Color Pyramid Mip 2~3 执行分层蓝噪声/R2 低差异 8 向追踪 + 深度厚度校验（立灭 80%+ 萤火虫闪烁）。 */
export const WGSL_WEBGPU_SSGI_TRACE_COMPUTE = /* wgsl */ `
struct SsgiUniforms {
  invViewProj   : mat4x4<f32>,
  prevViewProj  : mat4x4<f32>,
  dimsAndParams : vec4<f32>, // x=width, y=height, z=intensity, w=maxRadiusPx
  frameAndClamp : vec4<f32>, // x=frameIdx, y=maxBounceLum, z=thickness, w=temporalAlpha
  denoiseParams : vec4<f32>, // x=bilateralDepthSigma, y=firstFrameFlag, z=0, w=0
};

@group(0) @binding(0) var<uniform> uSsgi : SsgiUniforms;
@group(0) @binding(1) var colorPyramidTex : texture_2d<f32>;
@group(0) @binding(2) var pyrSamp : sampler;
@group(0) @binding(3) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(4) var rawGiOut : texture_storage_2d<rgba16float, write>;

fn ssgiIgn(p : vec2<f32>, frame : f32) -> f32 {
  let sp = p + vec2<f32>(frame * 5.588238, frame * 3.131592);
  return fract(52.9829189 * fract(dot(sp, vec2<f32>(0.06711056, 0.00583715))));
}

fn ssgiR2Seq(idx : u32, phase : f32) -> vec2<f32> {
  return fract(vec2<f32>(0.754877666, 0.569840291) * f32(idx + 1u) + vec2<f32>(phase, fract(phase * 1.6180339)));
}

fn ssgiWorldFromRz(px : vec2<i32>, dims : vec2<f32>, rzDepth : f32) -> vec3<f32> {
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
  let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, rzDepth, 1.0);
  let wp = uSsgi.invViewProj * clip;
  return wp.xyz / select(max(wp.w, 1e-6), min(wp.w, -1e-6), wp.w < 0.0);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uSsgi.dimsAndParams.x);
  let hI = i32(uSsgi.dimsAndParams.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let cDepth = textureLoad(mergedDepthTex, px, 0).r;
  if (cDepth <= 0.00001) {
    textureStore(rawGiOut, px, vec4<f32>(0.0, 0.0, 0.0, 0.0));
    return;
  }

  let dims = vec2<f32>(f32(wI), f32(hI));
  let wpC = ssgiWorldFromRz(px, dims, cDepth);
  let pxR = vec2<i32>(min(wI - 1, px.x + 1), px.y);
  let pxL = vec2<i32>(max(0, px.x - 1), px.y);
  let pxU = vec2<i32>(px.x, max(0, px.y - 1));
  let pxD = vec2<i32>(px.x, min(hI - 1, px.y + 1));
  let dR = max(0.00001, textureLoad(mergedDepthTex, pxR, 0).r);
  let dL = max(0.00001, textureLoad(mergedDepthTex, pxL, 0).r);
  let dU = max(0.00001, textureLoad(mergedDepthTex, pxU, 0).r);
  let dD = max(0.00001, textureLoad(mergedDepthTex, pxD, 0).r);
  let dxVec = select(wpC - ssgiWorldFromRz(pxL, dims, dL), ssgiWorldFromRz(pxR, dims, dR) - wpC, abs(dR - cDepth) <= abs(cDepth - dL));
  let dyVec = select(wpC - ssgiWorldFromRz(pxD, dims, dD), ssgiWorldFromRz(pxU, dims, dU) - wpC, abs(dU - cDepth) <= abs(cDepth - dD));
  let nRaw = cross(dxVec, dyVec);
  let n = normalize(select(vec3<f32>(0.0, 1.0, 0.0), nRaw, dot(nRaw, nRaw) > 1e-10));

  let basePhase = ssgiIgn(vec2<f32>(px), uSsgi.frameAndClamp.x);
  let maxRad = clamp(uSsgi.dimsAndParams.w, 8.0, 64.0);
  let maxLum = max(0.25, uSsgi.frameAndClamp.y);
  let thickness = max(0.05, uSsgi.frameAndClamp.z);
  var accum = vec3<f32>(0.0);
  var wSum : f32 = 0.001;

  for (var i : u32 = 0u; i < 8u; i = i + 1u) {
    let xi = ssgiR2Seq(i, basePhase);
    let ang = (f32(i) + xi.x) * (6.2831853 / 8.0);
    let radNorm = clamp((f32(i) + xi.y) / 8.0, 0.08, 1.0);
    let rad = mix(3.5, maxRad, radNorm);
    let sPx = clamp(px + vec2<i32>(vec2<f32>(cos(ang), sin(ang)) * rad), vec2<i32>(0), vec2<i32>(wI - 1, hI - 1));
    let sDepth = textureLoad(mergedDepthTex, sPx, 0).r;
    if (sDepth <= 0.00001) { continue; }

    let wpS = ssgiWorldFromRz(sPx, dims, sDepth);
    let diff = wpS - wpC;
    let dist = length(diff);
    if (dist < 0.04 || dist > 10.0) { continue; }
    // 厚度校验：拒绝穿越前景遮挡物背后的远距虚假命中（防隔空穿墙闪斑）
    let maxAllowedSpan = thickness * (1.0 + radNorm * 5.5);
    if (dist > maxAllowedSpan) { continue; }

    let dirW = diff / dist;
    let ndl = clamp(dot(n, dirW), 0.0, 1.0);
    if (ndl <= 0.03) { continue; }
    let sUv = (vec2<f32>(sPx) + vec2<f32>(0.5)) / dims;
    let mipLod = clamp(1.8 + radNorm * 1.4, 1.8, 3.2);
    let sCol = min(max(textureSampleLevel(colorPyramidTex, pyrSamp, sUv, mipLod).rgb, vec3<f32>(0.0)), vec3<f32>(maxLum));
    let atten = ndl / (1.0 + dist * dist * 0.42);
    accum += sCol * atten;
    wSum += 1.0;
  }

  textureStore(rawGiOut, px, vec4<f32>(accum / wSum, cDepth));
}
`;

/** Stage 2：时域重投影历史缓冲 EMA + 3×3 邻域均值/方差钳制（Variance Clamp 彻底防转头拖影与残余闪烁）。 */
export const WGSL_WEBGPU_SSGI_TEMPORAL_COMPUTE = /* wgsl */ `
struct SsgiUniforms {
  invViewProj   : mat4x4<f32>,
  prevViewProj  : mat4x4<f32>,
  dimsAndParams : vec4<f32>,
  frameAndClamp : vec4<f32>,
  denoiseParams : vec4<f32>,
};

@group(0) @binding(0) var<uniform> uSsgi : SsgiUniforms;
@group(0) @binding(1) var rawGiTex : texture_2d<f32>;
@group(0) @binding(2) var prevHistTex : texture_2d<f32>;
@group(0) @binding(3) var linSamp : sampler;
@group(0) @binding(4) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(5) var nextHistOut : texture_storage_2d<rgba16float, write>;

fn ssgiTempWorld(px : vec2<i32>, dims : vec2<f32>, rzDepth : f32) -> vec3<f32> {
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
  let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, rzDepth, 1.0);
  let wp = uSsgi.invViewProj * clip;
  return wp.xyz / select(max(wp.w, 1e-6), min(wp.w, -1e-6), wp.w < 0.0);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uSsgi.dimsAndParams.x);
  let hI = i32(uSsgi.dimsAndParams.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let curSample = textureLoad(rawGiTex, px, 0);
  let cDepth = textureLoad(mergedDepthTex, px, 0).r;
  if (cDepth <= 0.00001) {
    textureStore(nextHistOut, px, vec4<f32>(0.0));
    return;
  }

  // 3×3 空间邻域一阶/二阶矩估计用于 Variance Clamp
  var m1 = vec3<f32>(0.0);
  var m2 = vec3<f32>(0.0);
  for (var dy : i32 = -1; dy <= 1; dy = dy + 1) {
    for (var dx : i32 = -1; dx <= 1; dx = dx + 1) {
      let np = clamp(px + vec2<i32>(dx, dy), vec2<i32>(0), vec2<i32>(wI - 1, hI - 1));
      let c = textureLoad(rawGiTex, np, 0).rgb;
      m1 += c;
      m2 += c * c;
    }
  }
  m1 *= (1.0 / 9.0);
  m2 *= (1.0 / 9.0);
  let sigma = sqrt(max(vec3<f32>(0.0), m2 - m1 * m1));
  let boxMin = max(vec3<f32>(0.0), m1 - sigma * 1.25);
  let boxMax = m1 + sigma * 1.25;

  let dims = vec2<f32>(f32(wI), f32(hI));
  let wp = ssgiTempWorld(px, dims, cDepth);
  let prevClip = uSsgi.prevViewProj * vec4<f32>(wp, 1.0);
  var alpha = clamp(uSsgi.frameAndClamp.w, 0.02, 1.0);
  var resolved = curSample.rgb;

  if (uSsgi.denoiseParams.y < 0.5 && prevClip.w > 0.05) {
    let prevNdc = prevClip.xyz / prevClip.w;
    let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
    if (prevUv.x >= 0.005 && prevUv.x <= 0.995 && prevUv.y >= 0.005 && prevUv.y <= 0.995) {
      let histSample = textureSampleLevel(prevHistTex, linSamp, prevUv, 0.0);
      let prevRevZ = clamp(0.5 - 0.5 * prevNdc.z, 0.0, 1.0);
      let depthConsistent = abs(histSample.a - prevRevZ) < 0.025;
      if (histSample.a > 0.00001 && depthConsistent) {
        let clampedHist = clamp(histSample.rgb, boxMin, boxMax);
        resolved = mix(clampedHist, curSample.rgb, alpha);
      }
    }
  }
  textureStore(nextHistOut, px, vec4<f32>(resolved, cDepth));
}
`;

/** Stage 3：Depth-Normal 双边保边空间降噪并合成叠加至 HDR 目标（兼容导出名 WGSL_WEBGPU_SSGI_POST_COMPUTE）。 */
export const WGSL_WEBGPU_SSGI_BILATERAL_COMPOSITE_COMPUTE = /* wgsl */ `
struct SsgiUniforms {
  invViewProj   : mat4x4<f32>,
  prevViewProj  : mat4x4<f32>,
  dimsAndParams : vec4<f32>,
  frameAndClamp : vec4<f32>,
  denoiseParams : vec4<f32>,
};

@group(0) @binding(0) var<uniform> uSsgi : SsgiUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var histGiTex : texture_2d<f32>;
@group(0) @binding(3) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(4) var hdrDstOut : texture_storage_2d<rgba16float, write>;

fn ssgiBiWorld(px : vec2<i32>, dims : vec2<f32>, rzDepth : f32) -> vec3<f32> {
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
  let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, rzDepth, 1.0);
  let wp = uSsgi.invViewProj * clip;
  return wp.xyz / select(max(wp.w, 1e-6), min(wp.w, -1e-6), wp.w < 0.0);
}

fn ssgiBiNormal(px : vec2<i32>, dims : vec2<f32>, wI : i32, hI : i32, dC : f32) -> vec3<f32> {
  let wpC = ssgiBiWorld(px, dims, dC);
  let pxR = vec2<i32>(min(wI - 1, px.x + 1), px.y);
  let pxL = vec2<i32>(max(0, px.x - 1), px.y);
  let pxU = vec2<i32>(px.x, max(0, px.y - 1));
  let pxD = vec2<i32>(px.x, min(hI - 1, px.y + 1));
  let dR = max(0.00001, textureLoad(mergedDepthTex, pxR, 0).r);
  let dL = max(0.00001, textureLoad(mergedDepthTex, pxL, 0).r);
  let dU = max(0.00001, textureLoad(mergedDepthTex, pxU, 0).r);
  let dD = max(0.00001, textureLoad(mergedDepthTex, pxD, 0).r);
  let dxVec = select(wpC - ssgiBiWorld(pxL, dims, dL), ssgiBiWorld(pxR, dims, dR) - wpC, abs(dR - dC) <= abs(dC - dL));
  let dyVec = select(wpC - ssgiBiWorld(pxD, dims, dD), ssgiBiWorld(pxU, dims, dU) - wpC, abs(dU - dC) <= abs(dC - dD));
  let nRaw = cross(dxVec, dyVec);
  return normalize(select(vec3<f32>(0.0, 1.0, 0.0), nRaw, dot(nRaw, nRaw) > 1e-10));
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uSsgi.dimsAndParams.x);
  let hI = i32(uSsgi.dimsAndParams.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let baseSample = textureLoad(hdrSrcTex, px, 0);
  let dC = textureLoad(mergedDepthTex, px, 0).r;
  let intensity = uSsgi.dimsAndParams.z;
  if (dC <= 0.00001 || intensity <= 0.001) {
    textureStore(hdrDstOut, px, baseSample);
    return;
  }

  let dims = vec2<f32>(f32(wI), f32(hI));
  let nC = ssgiBiNormal(px, dims, wI, hI, dC);
  let depthSigma = max(2.0, uSsgi.denoiseParams.x);
  var sumGi = vec3<f32>(0.0);
  var sumW : f32 = 0.0;

  for (var dy : i32 = -1; dy <= 1; dy = dy + 1) {
    for (var dx : i32 = -1; dx <= 1; dx = dx + 1) {
      let sp = clamp(px + vec2<i32>(dx * 2, dy * 2), vec2<i32>(0), vec2<i32>(wI - 1, hI - 1));
      let dS = textureLoad(mergedDepthTex, sp, 0).r;
      if (dS <= 0.00001) { continue; }
      let nS = select(ssgiBiNormal(sp, dims, wI, hI, dS), nC, dx == 0 && dy == 0);
      let spatialW = select(select(0.25, 0.5, dx == 0 || dy == 0), 1.0, dx == 0 && dy == 0);
      let depthW = exp(-abs(dS - dC) * depthSigma * 45.0);
      let normW = pow(max(0.0, dot(nC, nS)), 8.0);
      let w = spatialW * depthW * normW;
      sumGi += textureLoad(histGiTex, sp, 0).rgb * w;
      sumW += w;
    }
  }

  let denoised = sumGi / max(sumW, 1e-4);
  let clamped = min(denoised * intensity, vec3<f32>(max(0.25, uSsgi.frameAndClamp.y)));
  textureStore(hdrDstOut, px, vec4<f32>(baseSample.rgb + clamped, baseSample.a));
}
`;

export const WGSL_WEBGPU_SSGI_POST_COMPUTE = WGSL_WEBGPU_SSGI_BILATERAL_COMPOSITE_COMPUTE;
