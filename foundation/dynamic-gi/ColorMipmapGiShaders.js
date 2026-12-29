// ColorMipmapGiShaders.js — 决策 #134/#137/#141 ColorMipmap 漫射 GI 着色器核（支持 medium 全局色带 & high 1-Bounce 锥采 + 屏边/断崖 EMA 回退 + GTAO .a/BentNormal + 4K 半分辨 · L0 · <=420L）。
// 严守 0 Storage Buffer、零 DOM/Three 依赖；3-Tap 落出视口边缘或遇深度断崖时按 (1 - hitConfidence) * edgeFallbackMix 平滑回退至 EMA 全局环境色带。

export const WGSL_COLOR_MIPMAP_DOWNSAMPLE_COMPUTE = /* wgsl */ `
struct ColorMipGiUniforms {
  dimsAndParams : vec4<f32>, // x=srcW, y=srcH, z=emaAlpha, w=maxBounceLum
};

@group(0) @binding(0) var<uniform> uMipGi : ColorMipGiUniforms;
@group(0) @binding(1) var prevColorTex : texture_2d<f32>;
@group(0) @binding(2) var prevBandsTex : texture_2d<f32>;
@group(0) @binding(3) var dstBandsOut  : texture_storage_2d<rgba16float, write>;

var<workgroup> shBandRgb : array<vec3<f32>, 64>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(local_invocation_id) lid : vec3<u32>, @builtin(local_invocation_index) lidx : u32) {
  let wF = max(1.0, uMipGi.dimsAndParams.x);
  let hF = max(1.0, uMipGi.dimsAndParams.y);
  let maxLum = max(0.25, uMipGi.dimsAndParams.w);
  let uv = (vec2<f32>(f32(lid.x), f32(lid.y)) + vec2<f32>(0.5)) / vec2<f32>(8.0, 8.0);
  let px = clamp(vec2<i32>(uv * vec2<f32>(wF, hF)), vec2<i32>(0), vec2<i32>(i32(wF) - 1, i32(hF) - 1));
  let raw = max(textureLoad(prevColorTex, px, 0).rgb, vec3<f32>(0.0));
  let L = max(dot(raw, vec3<f32>(0.2126, 0.7152, 0.0722)), 1e-4);
  shBandRgb[lidx] = raw * (maxLum / (L + 1.0));
  workgroupBarrier();

  if (lidx < 5u) {
    var acc = vec3<f32>(0.0);
    var cnt : f32 = 0.0;
    for (var y : u32 = 0u; y < 8u; y = y + 1u) {
      for (var x : u32 = 0u; x < 8u; x = x + 1u) {
        let take = (lidx == 0u && y < 4u) || (lidx == 1u && y >= 4u)
          || (lidx == 2u && x < 4u) || (lidx == 3u && x >= 4u) || (lidx == 4u);
        if (take) { acc += shBandRgb[y * 8u + x]; cnt += 1.0; }
      }
    }
    let curAvg = acc / max(cnt, 1.0);
    let outPx = vec2<i32>(i32(lidx % 4u), i32(lidx / 4u));
    let prevAvg = textureLoad(prevBandsTex, outPx, 0).rgb;
    textureStore(dstBandsOut, outPx, vec4<f32>(mix(prevAvg, curAvg, clamp(uMipGi.dimsAndParams.z, 0.01, 1.0)), 1.0));
  }
}
`;

export const WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER = /* wgsl */ `
fn ftEvalColorMipmapGlobalBandDir(
  worldNormal : vec3<f32>, topCol : vec3<f32>, bottomCol : vec3<f32>, leftCol : vec3<f32>, rightCol : vec3<f32>, centerCol : vec3<f32>
) -> vec3<f32> {
  let n = normalize(worldNormal);
  return mix(bottomCol, topCol, clamp(n.y * 0.5 + 0.5, 0.0, 1.0)) * 0.45
    + mix(leftCol, rightCol, clamp(n.x * 0.5 + 0.5, 0.0, 1.0)) * 0.30 + centerCol * 0.25;
}

fn ftEvalColorMipmapDiffuseGi(
  worldNormal : vec3<f32>, gtao : f32,
  topCol : vec3<f32>, bottomCol : vec3<f32>, leftCol : vec3<f32>, rightCol : vec3<f32>, centerCol : vec3<f32>,
  gain : f32, maxBounceLum : f32
) -> vec3<f32> {
  let directional = ftEvalColorMipmapGlobalBandDir(worldNormal, topCol, bottomCol, leftCol, rightCol, centerCol);
  return min(directional * clamp(gain, 0.0, 0.35) * mix(0.28, 1.0, clamp(gtao, 0.0, 1.0)), vec3<f32>(max(0.25, maxBounceLum)));
}

/** 1-Bounce 屏幕空间法线 3-Tap 锥采（返回 rgb=命中局部反弹色, a=hitConfidence [0..1] 供屏边/断崖回退与微 Lumen 轻融合共享！）。 */
fn ftSampleColorPyramid1BounceConeWithHit(
  colorPyramidTex : texture_2d<f32>, pyrSamp : sampler, mergedDepthTex : texture_2d<f32>,
  vpMat : mat4x4<f32>, worldPos : vec3<f32>, worldNormal : vec3<f32>, camPos : vec3<f32>,
  centerUv : vec2<f32>, centerRz : f32, maxBounceLum : f32
) -> vec4<f32> {
  let n = normalize(worldNormal);
  let upRef = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(n.y) < 0.92);
  let tAxis = normalize(cross(upRef, n));
  let bAxis = cross(n, tAxis);
  let stepBase = clamp(length(camPos - worldPos) * 0.048, 0.55, 7.5);
  let dimsI = vec2<i32>(textureDimensions(mergedDepthTex));
  let dimsF = vec2<f32>(max(1.0, f32(dimsI.x)), max(1.0, f32(dimsI.y)));
  let lumCap = vec3<f32>(max(0.25, maxBounceLum));
  let dirs = array<vec3<f32>, 3>(normalize(n * 0.84 + bAxis * 0.54), normalize(n * 0.80 - tAxis * 0.47 - bAxis * 0.37), normalize(n * 0.76 + tAxis * 0.50 - bAxis * 0.41));
  let dists = array<f32, 3>(stepBase * 0.85, stepBase * 2.15, stepBase * 4.30);
  let mips = array<f32, 3>(2.5, 3.5, 4.5);
  let baseWs = array<f32, 3>(0.42, 0.34, 0.24);
  var accCol = vec3<f32>(0.0); var accW : f32 = 0.0;
  for (var k : u32 = 0u; k < 3u; k = k + 1u) {
    let clip = vpMat * vec4<f32>(worldPos + dirs[k] * dists[k], 1.0);
    if (clip.w <= 0.05) { continue; }
    let ndc = clip.xyz / clip.w;
    let tapUv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    let edgeDist = min(min(tapUv.x, 1.0 - tapUv.x), min(tapUv.y, 1.0 - tapUv.y));
    if (edgeDist <= 0.004) { continue; }
    let tapPx = clamp(vec2<i32>(tapUv * dimsF), vec2<i32>(0), dimsI - vec2<i32>(1));
    let tapRz = textureLoad(mergedDepthTex, tapPx, 0).r;
    if (tapRz <= 0.00001) { continue; }
    let rayRevZ = clamp(0.5 - 0.5 * ndc.z, 0.0, 1.0);
    let relCliff = abs(tapRz - centerRz) / max(max(centerRz, tapRz), 0.0005);
    let cliffW = 1.0 - smoothstep(0.48, 0.92, relCliff);
    let frontW = mix(0.52, 1.0, smoothstep(-0.25, 0.05, (tapRz - rayRevZ) / max(rayRevZ, 0.0005)));
    let antiSelfW = smoothstep(0.002, 0.014, length(tapUv - centerUv));
    let w = baseWs[k] * smoothstep(0.004, 0.075, edgeDist) * cliffW * frontW * antiSelfW;
    if (w <= 1e-4) { continue; }
    let sampleCol = min(max(textureSampleLevel(colorPyramidTex, pyrSamp, tapUv, mips[k]).rgb, vec3<f32>(0.0)), lumCap);
    accCol += sampleCol * w;
    accW += w;
  }
  let hitConfidence = clamp(smoothstep(0.02, 0.72, accW), 0.0, 1.0);
  let coneCol = accCol * (smoothstep(0.0, 0.25, accW) / max(accW, 1e-4));
  return vec4<f32>(coneCol, hitConfidence);
}

fn ftSampleColorPyramid1BounceCone(
  colorPyramidTex : texture_2d<f32>, pyrSamp : sampler, mergedDepthTex : texture_2d<f32>,
  vpMat : mat4x4<f32>, worldPos : vec3<f32>, worldNormal : vec3<f32>, camPos : vec3<f32>,
  centerUv : vec2<f32>, centerRz : f32, maxBounceLum : f32
) -> vec3<f32> {
  return ftSampleColorPyramid1BounceConeWithHit(colorPyramidTex, pyrSamp, mergedDepthTex, vpMat, worldPos, worldNormal, camPos, centerUv, centerRz, maxBounceLum).rgb;
}

fn ftEvalColorMipmapDiffuseGiV2(
  worldNormal : vec3<f32>, gtao : f32, aoModulation : f32, localPyramidMip34Col : vec3<f32>,
  topCol : vec3<f32>, bottomCol : vec3<f32>, leftCol : vec3<f32>, rightCol : vec3<f32>, centerCol : vec3<f32>,
  firstBounceGain : f32, secondBounceGain : f32, maxBounceLum : f32
) -> vec3<f32> {
  let g1 = clamp(firstBounceGain, 0.0, 0.35);
  let g2 = clamp(secondBounceGain, 0.0, 0.18);
  let energyScale = min(1.0, 0.35 / max(1e-5, g1 + g2 * 0.5));
  let aoFactor = mix(1.0 - clamp(aoModulation, 0.0, 1.0), 1.0, clamp(gtao, 0.0, 1.0));
  let bounce1 = max(localPyramidMip34Col, vec3<f32>(0.0)) * g1;
  var bounce2 = vec3<f32>(0.0);
  if (g2 > 0.0005) {
    let globalBand = ftEvalColorMipmapGlobalBandDir(worldNormal, topCol, bottomCol, leftCol, rightCol, centerCol);
    bounce2 = max(globalBand + bounce1 * 0.5, vec3<f32>(0.0)) * g2;
  }
  return min((bounce1 + bounce2) * (energyScale * aoFactor), vec3<f32>(max(0.25, maxBounceLum)));
}

fn ftEvalColorPyramidSpecularGi(
  colorPyramidTex : texture_2d<f32>, pyrSamp : sampler, mergedDepthTex : texture_2d<f32>,
  vpMat : mat4x4<f32>, worldPos : vec3<f32>, worldNormal : vec3<f32>, viewDir : vec3<f32>,
  roughness : f32, maxRoughness : f32, ssrIntensity : f32, maxBounceLum : f32
) -> vec3<f32> {
  let safeInt = clamp(ssrIntensity, 0.0, 1.0);
  let r = clamp(roughness, 0.0, 1.0);
  let maxR = clamp(maxRoughness, 0.1, 1.0);
  if (safeInt <= 0.001 || r >= maxR) { return vec3<f32>(0.0); }
  let n = normalize(worldNormal);
  let v = normalize(viewDir);
  let reflDir = normalize(reflect(-v, n));
  let dimsI = vec2<i32>(textureDimensions(mergedDepthTex));
  let dimsF = vec2<f32>(max(1.0, f32(dimsI.x)), max(1.0, f32(dimsI.y)));
  var hitUv = vec2<f32>(-1.0, -1.0);
  var hitWeight : f32 = 0.0;
  for (var s : u32 = 1u; s <= 6u; s = s + 1u) {
    let t = 0.35 + f32(s * s) * 0.19;
    let clip = vpMat * vec4<f32>(worldPos + reflDir * t, 1.0);
    if (clip.w <= 0.05) { continue; }
    let ndc = clip.xyz / clip.w;
    let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    if (uv.x < 0.01 || uv.x > 0.99 || uv.y < 0.01 || uv.y > 0.99) { break; }
    let px = clamp(vec2<i32>(uv * dimsF), vec2<i32>(0), dimsI - vec2<i32>(1));
    let sceneRz = textureLoad(mergedDepthTex, px, 0).r;
    let rayRevZ = clamp(0.5 - 0.5 * ndc.z, 0.0, 1.0);
    let depthDiff = sceneRz - rayRevZ;
    if (sceneRz > 0.00001 && depthDiff >= -0.0015 && depthDiff < 0.045) { hitUv = uv; hitWeight = 1.0; break; }
    if (s == 6u && sceneRz > 0.00001) { hitUv = uv; hitWeight = 0.38; }
  }
  if (hitWeight <= 0.001) { return vec3<f32>(0.0); }
  let edgeDist = min(min(hitUv.x, 1.0 - hitUv.x), min(hitUv.y, 1.0 - hitUv.y));
  let borderFade = smoothstep(0.01, 0.14, edgeDist);
  let roughFade = 1.0 - smoothstep(maxR * 0.58, maxR, r);
  let fresnel = 0.04 + 0.96 * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);
  let mipLod = clamp(r * 5.0, 0.0, 5.0);
  let specSample = min(max(textureSampleLevel(colorPyramidTex, pyrSamp, hitUv, mipLod).rgb, vec3<f32>(0.0)), vec3<f32>(max(0.25, maxBounceLum)));
  return specSample * (safeInt * hitWeight * borderFade * roughFade * mix(0.35, 1.0, fresnel));
}
`;

export const GLSL300_COLOR_MIPMAP_GI_HELPER = /* glsl */ `
vec3 ftEvalColorMipmapDiffuseGi(
  vec3 worldNormal, float gtao,
  vec3 topCol, vec3 bottomCol, vec3 leftCol, vec3 rightCol, vec3 centerCol,
  float gain, float maxBounceLum
) {
  vec3 n = normalize(worldNormal);
  vec3 directional = mix(bottomCol, topCol, clamp(n.y * 0.5 + 0.5, 0.0, 1.0)) * 0.45
    + mix(leftCol, rightCol, clamp(n.x * 0.5 + 0.5, 0.0, 1.0)) * 0.30 + centerCol * 0.25;
  return min(directional * clamp(gain, 0.0, 0.35) * mix(0.28, 1.0, clamp(gtao, 0.0, 1.0)), vec3(max(0.25, maxBounceLum)));
}

vec4 ftSampleColorPyramid1BounceConeWithHit(
  sampler2D colorPyramidTex, sampler2D mergedDepthTex, mat4 vpMat,
  vec3 worldPos, vec3 worldNormal, vec3 camPos, vec2 centerUv, float centerRz, float maxBounceLum
) {
  vec3 n = normalize(worldNormal);
  vec3 upRef = abs(n.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 tAxis = normalize(cross(upRef, n));
  vec3 bAxis = cross(n, tAxis);
  float stepBase = clamp(length(camPos - worldPos) * 0.048, 0.55, 7.5);
  vec3 lumCap = vec3(max(0.25, maxBounceLum));
  vec3 dirs[3]; dirs[0] = normalize(n * 0.84 + bAxis * 0.54); dirs[1] = normalize(n * 0.80 - tAxis * 0.47 - bAxis * 0.37); dirs[2] = normalize(n * 0.76 + tAxis * 0.50 - bAxis * 0.41);
  float dists[3]; dists[0] = stepBase * 0.85; dists[1] = stepBase * 2.15; dists[2] = stepBase * 4.30;
  float mips[3]; mips[0] = 2.5; mips[1] = 3.5; mips[2] = 4.5;
  float baseWs[3]; baseWs[0] = 0.42; baseWs[1] = 0.34; baseWs[2] = 0.24;
  vec3 accCol = vec3(0.0); float accW = 0.0;
  for (int k = 0; k < 3; k++) {
    vec4 clip = vpMat * vec4(worldPos + dirs[k] * dists[k], 1.0);
    if (clip.w <= 0.05) { continue; }
    vec3 ndc = clip.xyz / clip.w;
    vec2 tapUv = vec2(ndc.x * 0.5 + 0.5, ndc.y * 0.5 + 0.5);
    float edgeDist = min(min(tapUv.x, 1.0 - tapUv.x), min(tapUv.y, 1.0 - tapUv.y));
    if (edgeDist <= 0.004) { continue; }
    float tapRz = textureLod(mergedDepthTex, tapUv, 0.0).r;
    if (tapRz <= 0.00001) { continue; }
    float rayRevZ = clamp(0.5 - 0.5 * ndc.z, 0.0, 1.0);
    float relCliff = abs(tapRz - centerRz) / max(max(centerRz, tapRz), 0.0005);
    float cliffW = 1.0 - smoothstep(0.48, 0.92, relCliff);
    float frontW = mix(0.52, 1.0, smoothstep(-0.25, 0.05, (tapRz - rayRevZ) / max(rayRevZ, 0.0005)));
    float antiSelfW = smoothstep(0.002, 0.014, length(tapUv - centerUv));
    float w = baseWs[k] * smoothstep(0.004, 0.075, edgeDist) * cliffW * frontW * antiSelfW;
    if (w <= 1e-4) { continue; }
    accCol += min(max(textureLod(colorPyramidTex, tapUv, mips[k]).rgb, vec3(0.0)), lumCap) * w;
    accW += w;
  }
  return vec4(accCol * (smoothstep(0.0, 0.25, accW) / max(accW, 1e-4)), clamp(smoothstep(0.02, 0.72, accW), 0.0, 1.0));
}

vec3 ftSampleColorPyramid1BounceCone(
  sampler2D colorPyramidTex, sampler2D mergedDepthTex, mat4 vpMat,
  vec3 worldPos, vec3 worldNormal, vec3 camPos, vec2 centerUv, float centerRz, float maxBounceLum
) {
  return ftSampleColorPyramid1BounceConeWithHit(colorPyramidTex, mergedDepthTex, vpMat, worldPos, worldNormal, camPos, centerUv, centerRz, maxBounceLum).rgb;
}

vec3 ftEvalColorMipmapDiffuseGiV2(
  vec3 worldNormal, float gtao, float aoModulation, vec3 localPyramidMip34Col,
  vec3 topCol, vec3 bottomCol, vec3 leftCol, vec3 rightCol, vec3 centerCol,
  float firstBounceGain, float secondBounceGain, float maxBounceLum
) {
  vec3 n = normalize(worldNormal);
  float g1 = clamp(firstBounceGain, 0.0, 0.35);
  float g2 = clamp(secondBounceGain, 0.0, 0.18);
  float energyScale = min(1.0, 0.35 / max(1e-5, g1 + g2 * 0.5));
  float aoFactor = mix(1.0 - clamp(aoModulation, 0.0, 1.0), 1.0, clamp(gtao, 0.0, 1.0));
  vec3 bounce1 = max(localPyramidMip34Col, vec3(0.0)) * g1;
  vec3 bounce2 = vec3(0.0);
  if (g2 > 0.0005) {
    vec3 globalBand = mix(bottomCol, topCol, clamp(n.y * 0.5 + 0.5, 0.0, 1.0)) * 0.45
      + mix(leftCol, rightCol, clamp(n.x * 0.5 + 0.5, 0.0, 1.0)) * 0.30 + centerCol * 0.25;
    bounce2 = max(globalBand + bounce1 * 0.5, vec3(0.0)) * g2;
  }
  return min((bounce1 + bounce2) * (energyScale * aoFactor), vec3(max(0.25, maxBounceLum)));
}

vec3 ftEvalColorPyramidSpecularGi(
  sampler2D colorPyramidTex, sampler2D mergedDepthTex, mat4 vpMat,
  vec3 worldPos, vec3 worldNormal, vec3 viewDir,
  float roughness, float maxRoughness, float ssrIntensity, float maxBounceLum
) {
  float safeInt = clamp(ssrIntensity, 0.0, 1.0);
  float r = clamp(roughness, 0.0, 1.0);
  float maxR = clamp(maxRoughness, 0.1, 1.0);
  if (safeInt <= 0.001 || r >= maxR) { return vec3(0.0); }
  vec3 n = normalize(worldNormal);
  vec3 v = normalize(viewDir);
  vec3 reflDir = normalize(reflect(-v, n));
  vec2 hitUv = vec2(-1.0);
  float hitWeight = 0.0;
  for (int s = 1; s <= 6; s++) {
    float t = 0.35 + float(s * s) * 0.19;
    vec4 clip = vpMat * vec4(worldPos + reflDir * t, 1.0);
    if (clip.w <= 0.05) { continue; }
    vec3 ndc = clip.xyz / clip.w;
    vec2 uv = vec2(ndc.x * 0.5 + 0.5, ndc.y * 0.5 + 0.5);
    if (uv.x < 0.01 || uv.x > 0.99 || uv.y < 0.01 || uv.y > 0.99) { break; }
    float sceneRz = textureLod(mergedDepthTex, uv, 0.0).r;
    float rayRevZ = clamp(0.5 - 0.5 * ndc.z, 0.0, 1.0);
    float depthDiff = sceneRz - rayRevZ;
    if (sceneRz > 0.00001 && depthDiff >= -0.0015 && depthDiff < 0.045) { hitUv = uv; hitWeight = 1.0; break; }
    if (s == 6 && sceneRz > 0.00001) { hitUv = uv; hitWeight = 0.38; }
  }
  if (hitWeight <= 0.001) { return vec3(0.0); }
  float edgeDist = min(min(hitUv.x, 1.0 - hitUv.x), min(hitUv.y, 1.0 - hitUv.y));
  float borderFade = smoothstep(0.01, 0.14, edgeDist);
  float roughFade = 1.0 - smoothstep(maxR * 0.58, maxR, r);
  float fresnel = 0.04 + 0.96 * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);
  float mipLod = clamp(r * 5.0, 0.0, 5.0);
  vec3 specSample = min(max(textureLod(colorPyramidTex, hitUv, mipLod).rgb, vec3(0.0)), vec3(max(0.25, maxBounceLum)));
  return specSample * (safeInt * hitWeight * borderFade * roughFade * mix(0.35, 1.0, fresnel));
}
`;

export const WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE = /* wgsl */ `
struct ColorMipCompUniforms {
  invViewProj   : mat4x4<f32>,
  viewProj      : mat4x4<f32>,
  dimsAndParams : vec4<f32>, // x=width, y=height, z=firstGain, w=maxBounceLum
  camAndBounce2 : vec4<f32>, // xyz=camPos, w=secondBounceGain
  ssrAndAoParams: vec4<f32>, // x=aoModulation, y=ssrIntensity, z=ssrMaxRoughness, w=modeCode
  extraGiParams : vec4<f32>, // x=edgeFallbackMix, y=bentNormalStrength, z=0, w=0
};

@group(0) @binding(0) var<uniform> uComp : ColorMipCompUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var bandsTex : texture_2d<f32>;
@group(0) @binding(4) var colorPyramidTex : texture_2d<f32>;
@group(0) @binding(5) var pyrSamp : sampler;
@group(0) @binding(6) var ssAoTex : texture_2d<f32>;
@group(0) @binding(7) var hdrDstOut : texture_storage_2d<rgba16float, write>;

${WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER}

fn mipGiWorldPosUv(uv : vec2<f32>, rzDepth : f32) -> vec3<f32> {
  let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, rzDepth, 1.0);
  let wp = uComp.invViewProj * clip;
  return wp.xyz / select(max(wp.w, 1e-6), min(wp.w, -1e-6), wp.w < 0.0);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uComp.dimsAndParams.x);
  let hI = i32(uComp.dimsAndParams.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }
  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let modeCode = uComp.ssrAndAoParams.w;
  let isGlobalOnly = modeCode < 0.0;
  let isIrrOnly = abs(modeCode) > 1.5;
  let fullDimsI = vec2<i32>(textureDimensions(mergedDepthTex));
  let fullDims = max(vec2<f32>(fullDimsI), vec2<f32>(1.0));
  let dims = vec2<f32>(f32(wI), f32(hI));
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
  let fPx = select(px, clamp(vec2<i32>(uv * fullDims), vec2<i32>(0), fullDimsI - vec2<i32>(1)), isIrrOnly);
  let baseSample = select(textureLoad(hdrSrcTex, px, 0), vec4<f32>(0.0, 0.0, 0.0, 1.0), isIrrOnly);
  let dC = textureLoad(mergedDepthTex, fPx, 0).r;
  let g1 = uComp.dimsAndParams.z;
  let g2 = uComp.camAndBounce2.w;
  let ssrInt = uComp.ssrAndAoParams.y;
  if (dC <= 0.00001 || (g1 <= 0.0005 && g2 <= 0.0005 && ssrInt <= 0.0005)) {
    textureStore(hdrDstOut, px, select(baseSample, vec4<f32>(0.0), isIrrOnly));
    return;
  }
  let stepPx = select(1, 2, isIrrOnly);
  let wpC = mipGiWorldPosUv((vec2<f32>(fPx) + 0.5) / fullDims, dC);
  let pxR = vec2<i32>(min(fullDimsI.x - 1, fPx.x + stepPx), fPx.y);
  let pxL = vec2<i32>(max(0, fPx.x - stepPx), fPx.y);
  let pxU = vec2<i32>(fPx.x, max(0, fPx.y - stepPx));
  let pxD = vec2<i32>(fPx.x, min(fullDimsI.y - 1, fPx.y + stepPx));
  let dR = max(0.00001, textureLoad(mergedDepthTex, pxR, 0).r);
  let dL = max(0.00001, textureLoad(mergedDepthTex, pxL, 0).r);
  let dU = max(0.00001, textureLoad(mergedDepthTex, pxU, 0).r);
  let dD = max(0.00001, textureLoad(mergedDepthTex, pxD, 0).r);
  let dxVec = select(wpC - mipGiWorldPosUv((vec2<f32>(pxL) + 0.5) / fullDims, dL), mipGiWorldPosUv((vec2<f32>(pxR) + 0.5) / fullDims, dR) - wpC, abs(dR - dC) <= abs(dC - dL));
  let dyVec = select(wpC - mipGiWorldPosUv((vec2<f32>(pxD) + 0.5) / fullDims, dD), mipGiWorldPosUv((vec2<f32>(pxU) + 0.5) / fullDims, dU) - wpC, abs(dU - dC) <= abs(dC - dD));
  let nRaw = cross(dxVec, dyVec);
  let vDir = normalize(uComp.camAndBounce2.xyz - wpC);
  var n = normalize(select(vec3<f32>(0.0, 1.0, 0.0), nRaw, dot(nRaw, nRaw) > 1e-10));
  if (dot(n, vDir) < 0.0) { n = -n; }

  let aoDim = vec2<i32>(textureDimensions(ssAoTex));
  let aoPx = clamp(vec2<i32>(uv * vec2<f32>(f32(aoDim.x), f32(aoDim.y))), vec2<i32>(0), aoDim - vec2<i32>(1));
  let aoSample = textureLoad(ssAoTex, aoPx, 0);
  let gtao = clamp(aoSample.a, 0.0, 1.0);
  let rawBn = aoSample.rgb * 2.0 - vec3<f32>(1.0);
  let bnLenSq = dot(rawBn, rawBn);
  let giDir = select(n, normalize(mix(n, rawBn * inverseSqrt(max(bnLenSq, 1e-4)), clamp(uComp.extraGiParams.y, 0.0, 1.0))), bnLenSq >= 0.05 && uComp.extraGiParams.y > 0.001);

  var diffGi = vec3<f32>(0.0);
  let bTop = textureLoad(bandsTex, vec2<i32>(0, 0), 0).rgb; let bBot = textureLoad(bandsTex, vec2<i32>(1, 0), 0).rgb;
  let bLft = textureLoad(bandsTex, vec2<i32>(2, 0), 0).rgb; let bRgt = textureLoad(bandsTex, vec2<i32>(3, 0), 0).rgb;
  let bCtr = textureLoad(bandsTex, vec2<i32>(0, 1), 0).rgb;
  if (isGlobalOnly) {
    let aoFactor = mix(1.0 - clamp(uComp.ssrAndAoParams.x, 0.0, 1.0), 1.0, gtao);
    diffGi = ftEvalColorMipmapDiffuseGi(giDir, 1.0, bTop, bBot, bLft, bRgt, bCtr, g1, uComp.dimsAndParams.w) * aoFactor;
  } else {
    let coneRes = ftSampleColorPyramid1BounceConeWithHit(
      colorPyramidTex, pyrSamp, mergedDepthTex, uComp.viewProj,
      wpC, giDir, uComp.camAndBounce2.xyz, uv, dC, uComp.dimsAndParams.w
    );
    let edgeMix = clamp(uComp.extraGiParams.x, 0.0, 1.0);
    let globalBand = ftEvalColorMipmapGlobalBandDir(giDir, bTop, bBot, bLft, bRgt, bCtr);
    let coneWithFallback = mix(coneRes.rgb, globalBand, (1.0 - coneRes.a) * edgeMix);
    diffGi = ftEvalColorMipmapDiffuseGiV2(
      giDir, gtao, uComp.ssrAndAoParams.x, coneWithFallback, bTop, bBot, bLft, bRgt, bCtr, g1, g2, uComp.dimsAndParams.w
    );
  }
  var specGi = vec3<f32>(0.0);
  if (!isGlobalOnly && ssrInt > 0.001) {
    let surfRough = clamp(0.36 - clamp(n.y, 0.0, 1.0) * 0.14, 0.08, 0.92);
    specGi = ftEvalColorPyramidSpecularGi(
      colorPyramidTex, pyrSamp, mergedDepthTex, uComp.viewProj,
      wpC, n, vDir, surfRough, uComp.ssrAndAoParams.z, ssrInt, uComp.dimsAndParams.w
    );
  }
  let bounceOut = diffGi + specGi;
  textureStore(hdrDstOut, px, select(vec4<f32>(baseSample.rgb + bounceOut, baseSample.a), vec4<f32>(bounceOut, 1.0), isIrrOnly));
}
`;

export const WGSL_COLOR_MIPMAP_HALFRES_UPSAMPLE_COMPUTE = /* wgsl */ `
struct GiUpUni { dims : vec4<f32>, };
@group(0) @binding(0) var<uniform> uGu : GiUpUni;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var giHalfTex : texture_2d<f32>;
@group(0) @binding(3) var linSamp   : sampler;
@group(0) @binding(4) var hdrDstOut : texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uGu.dims.x); let hI = i32(uGu.dims.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }
  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let base = textureLoad(hdrSrcTex, px, 0);
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(f32(wI), f32(hI));
  let gi = textureSampleLevel(giHalfTex, linSamp, uv, 0.0).rgb;
  textureStore(hdrDstOut, px, vec4<f32>(base.rgb + gi, base.a));
}
`;
