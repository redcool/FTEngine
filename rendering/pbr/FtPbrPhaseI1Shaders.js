// FtPbrPhaseI1Shaders.js — L2 PBR 域纯无耦合 GLSL 300 es / WGSL 着色器片段子单元（FTEngine v0.3.4.0 · SPEC-ENG-KISS-001 <= 450L）。
// 严守零 DOM、零 Three.js、零反向导入父模块。

export const GLSL300_BICUBIC_5TAP_SNIPPET = /* glsl */ `
// 仅限低分辨率数据场（HeightDelta / LocalInteractiveField2D），严禁用于普通 PBR 表面
vec4 sampleDataFieldBicubic5Tap(sampler2D dataTex, vec2 uv, vec2 texSize) {
  vec2 invSize = 1.0 / max(texSize, vec2(1.0));
  vec2 samplePos = uv * texSize;
  vec2 tc1 = floor(samplePos - 0.5) + 0.5;
  vec2 f = samplePos - tc1;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;

  vec2 w0 = f2 - 0.5 * (f3 + f);
  vec2 w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
  vec2 w3 = 0.5 * (f3 - f2);
  vec2 w2 = 1.0 - w0 - w1 - w3;

  vec2 w12 = w1 + w2;
  vec2 offset12 = w2 / max(w12, vec2(1e-5));
  vec2 tc0 = (tc1 - 1.0) * invSize;
  vec2 tc3 = (tc1 + 2.0) * invSize;
  vec2 tc12 = (tc1 + offset12) * invSize;

  float wtC = w12.x * w12.y;
  float wtT = w12.x * w0.y;
  float wtL = w0.x * w12.y;
  float wtR = w3.x * w12.y;
  float wtB = w12.x * w3.y;
  float wtSum = max(wtC + wtT + wtL + wtR + wtB, 1e-5);

  vec4 sum = texture(dataTex, tc12) * wtC
           + texture(dataTex, vec2(tc12.x, tc0.y)) * wtT
           + texture(dataTex, vec2(tc0.x, tc12.y)) * wtL
           + texture(dataTex, vec2(tc3.x, tc12.y)) * wtR
           + texture(dataTex, vec2(tc12.x, tc3.y)) * wtB;
  return sum / wtSum;
}
`;

export const WGSL_BICUBIC_5TAP_SNIPPET = /* wgsl */ `
fn sampleDataFieldBicubic5Tap(dataTex: texture_2d<f32>, dataSampler: sampler, uv: vec2<f32>, texSize: vec2<f32>) -> vec4<f32> {
  let invSize = 1.0 / max(texSize, vec2<f32>(1.0));
  let samplePos = uv * texSize;
  let tc1 = floor(samplePos - 0.5) + 0.5;
  let f = samplePos - tc1;
  let f2 = f * f;
  let f3 = f2 * f;

  let w0 = f2 - 0.5 * (f3 + f);
  let w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
  let w3 = 0.5 * (f3 - f2);
  let w2 = 1.0 - w0 - w1 - w3;

  let w12 = w1 + w2;
  let offset12 = w2 / max(w12, vec2<f32>(1e-5));
  let tc0 = (tc1 - 1.0) * invSize;
  let tc3 = (tc1 + 2.0) * invSize;
  let tc12 = (tc1 + offset12) * invSize;

  let wtC = w12.x * w12.y;
  let wtT = w12.x * w0.y;
  let wtL = w0.x * w12.y;
  let wtR = w3.x * w12.y;
  let wtB = w12.x * w3.y;
  let wtSum = max(wtC + wtT + wtL + wtR + wtB, 1e-5);

  let sum = textureSample(dataTex, dataSampler, tc12) * wtC
          + textureSample(dataTex, dataSampler, vec2<f32>(tc12.x, tc0.y)) * wtT
          + textureSample(dataTex, dataSampler, vec2<f32>(tc0.x, tc12.y)) * wtL
          + textureSample(dataTex, dataSampler, vec2<f32>(tc3.x, tc12.y)) * wtR
          + textureSample(dataTex, dataSampler, vec2<f32>(tc12.x, tc3.y)) * wtB;
  return sum / wtSum;
}
`;

export const GLSL300_DUAL_PARALLAX_SNIPPET = /* glsl */ `
// 0 额外纹理槽：高度复用 uAlbedoMap.a；POM 强制 dFdx/dFdy + textureGrad 防 Mip 错乱与边界死循环/除零
vec2 applyDualParallaxUv(
  sampler2D albedoWithHeightTex,
  vec2 uv,
  vec3 viewDirTS,
  float heightScale,
  int parallaxMode, // 0=OFF, 1=SIMPLE, 2=POM
  float camDistance
) {
  if (parallaxMode == 0 || abs(heightScale) <= 1e-5) return uv;
  vec3 v = normalize(viewDirTS);
  float denomZ = abs(v.z) + 0.42;

  if (parallaxMode == 1) {
    float fade = 1.0 - smoothstep(15.0, 28.0, camDistance);
    if (fade <= 1e-4) return uv;
    float s = heightScale * fade * 0.5;
    vec2 curUv = uv;
    float h0 = texture(albedoWithHeightTex, curUv).a;
    curUv += (h0 - 0.5) * s * (v.xy / denomZ);
    float h1 = texture(albedoWithHeightTex, curUv).a;
    curUv += (h1 - 0.5) * s * (v.xy / denomZ);
    return curUv;
  }

  float fade = 1.0 - smoothstep(10.0, 18.0, camDistance);
  if (fade <= 1e-4) return uv;

  float numLayers = max(4.0, mix(12.0, 4.0, clamp(abs(v.z), 0.0, 1.0)));
  float layerDepth = 1.0 / numLayers;
  vec2 deltaUv = ((v.xy / denomZ) * (heightScale * fade)) / numLayers;
  vec2 dx = dFdx(uv);
  vec2 dy = dFdy(uv);

  vec2 curUv = uv;
  float curLayerDepth = 0.0;
  float curDepth = 1.0 - textureGrad(albedoWithHeightTex, curUv, dx, dy).a;
  for (int i = 0; i < 12; i++) {
    if (curLayerDepth >= curDepth || curLayerDepth >= 1.0) break;
    curUv -= deltaUv;
    curDepth = 1.0 - textureGrad(albedoWithHeightTex, curUv, dx, dy).a;
    curLayerDepth += layerDepth;
  }
  vec2 prevUv = curUv + deltaUv;
  float afterDepth = curDepth - curLayerDepth;
  float beforeDepth = (1.0 - textureGrad(albedoWithHeightTex, prevUv, dx, dy).a) - curLayerDepth + layerDepth;
  float denom = afterDepth - beforeDepth;
  float weight = abs(denom) > 1e-5 ? clamp(afterDepth / denom, 0.0, 1.0) : 0.0;
  return mix(curUv, prevUv, weight);
}
`;

export const WGSL_DUAL_PARALLAX_SNIPPET = /* wgsl */ `
fn applyDualParallaxUv(
  albedoWithHeightTex: texture_2d<f32>,
  albedoSampler: sampler,
  uv: vec2<f32>,
  viewDirTS: vec3<f32>,
  heightScale: f32,
  parallaxMode: u32,
  camDistance: f32
) -> vec2<f32> {
  if (parallaxMode == 0u || abs(heightScale) <= 1e-5) { return uv; }
  let v = normalize(viewDirTS);
  let denomZ = abs(v.z) + 0.42;
  let dx = dpdx(uv);
  let dy = dpdy(uv);

  if (parallaxMode == 1u) {
    let fade = 1.0 - smoothstep(15.0, 28.0, camDistance);
    if (fade <= 1e-4) { return uv; }
    let s = heightScale * fade * 0.5;
    var curUv = uv;
    let h0 = textureSampleGrad(albedoWithHeightTex, albedoSampler, curUv, dx, dy).a;
    curUv = curUv + (h0 - 0.5) * s * (v.xy / denomZ);
    let h1 = textureSampleGrad(albedoWithHeightTex, albedoSampler, curUv, dx, dy).a;
    curUv = curUv + (h1 - 0.5) * s * (v.xy / denomZ);
    return curUv;
  }

  let fade = 1.0 - smoothstep(10.0, 18.0, camDistance);
  if (fade <= 1e-4) { return uv; }

  let numLayers = max(4.0, mix(12.0, 4.0, clamp(abs(v.z), 0.0, 1.0)));
  let layerDepth = 1.0 / numLayers;
  let deltaUv = ((v.xy / denomZ) * (heightScale * fade)) / numLayers;
  var curUv = uv;
  var curLayerDepth = 0.0;
  var curDepth = 1.0 - textureSampleGrad(albedoWithHeightTex, albedoSampler, curUv, dx, dy).a;

  for (var i: i32 = 0; i < 12; i = i + 1) {
    if (curLayerDepth >= curDepth || curLayerDepth >= 1.0) { break; }
    curUv = curUv - deltaUv;
    curDepth = 1.0 - textureSampleGrad(albedoWithHeightTex, albedoSampler, curUv, dx, dy).a;
    curLayerDepth = curLayerDepth + layerDepth;
  }
  let prevUv = curUv + deltaUv;
  let afterDepth = curDepth - curLayerDepth;
  let beforeDepth = (1.0 - textureSampleGrad(albedoWithHeightTex, albedoSampler, prevUv, dx, dy).a) - curLayerDepth + layerDepth;
  let denom = afterDepth - beforeDepth;
  let weight = select(0.0, clamp(afterDepth / denom, 0.0, 1.0), abs(denom) > 1e-5);
  return mix(curUv, prevUv, weight);
}
`;

export const GLSL300_DUAL_NORMAL_DETAIL_SNIPPET = /* glsl */ `
vec3 sampleDualNormalWithDistanceFade(
  sampler2D dualNormalTex,
  vec2 uv,
  float detailTiling,
  float detailStrength,
  float camDistance,
  vec2 fadeRange // High/Ultra=(8.0,16.0), Medium=(6.0,13.0), Low=(0.0,0.0)
) {
  vec2 mainXy = texture(dualNormalTex, uv).rg * 2.0 - 1.0;
  vec3 nMain = vec3(mainXy, sqrt(max(0.0, 1.0 - dot(mainXy, mainXy))));
  if (fadeRange.y <= 0.0 || camDistance >= fadeRange.y || detailStrength <= 1e-4) {
    return nMain;
  }
  float weight = detailStrength * (1.0 - smoothstep(fadeRange.x, fadeRange.y, camDistance));
  if (weight <= 1e-4) return nMain;
  vec2 detXy = texture(dualNormalTex, uv * detailTiling).ba * 2.0 - 1.0;
  vec3 nDet = vec3(detXy, sqrt(max(0.0, 1.0 - dot(detXy, detXy))));
  return normalize(vec3(nMain.xy + nDet.xy * weight, max(1e-4, nMain.z * mix(1.0, nDet.z, weight))));
}
`;

export const WGSL_DUAL_NORMAL_DETAIL_SNIPPET = /* wgsl */ `
fn sampleDualNormalWithDistanceFade(
  dualNormalTex: texture_2d<f32>,
  dualSampler: sampler,
  uv: vec2<f32>,
  detailTiling: f32,
  detailStrength: f32,
  camDistance: f32,
  fadeRange: vec2<f32>
) -> vec3<f32> {
  let mainXy = textureSample(dualNormalTex, dualSampler, uv).rg * 2.0 - 1.0;
  let nMain = vec3<f32>(mainXy, sqrt(max(0.0, 1.0 - dot(mainXy, mainXy))));
  if (fadeRange.y <= 0.0 || camDistance >= fadeRange.y || detailStrength <= 1e-4) {
    return nMain;
  }
  let weight = detailStrength * (1.0 - smoothstep(fadeRange.x, fadeRange.y, camDistance));
  if (weight <= 1e-4) { return nMain; }
  let detXy = textureSample(dualNormalTex, dualSampler, uv * detailTiling).ba * 2.0 - 1.0;
  let nDet = vec3<f32>(detXy, sqrt(max(0.0, 1.0 - dot(detXy, detXy))));
  return normalize(vec3<f32>(nMain.xy + nDet.xy * weight, max(1e-4, nMain.z * mix(1.0, nDet.z, weight))));
}
`;

export const GLSL300_MINIMALIST_3LAYER_4S_SNIPPET = /* glsl */ `
// 单 Pass Mip-Bias 三层极简 4S（0 额外 RT、0 额外贴图；GW 写实默认 wrap=0.32, tint=#B85A42）
vec3 calcMinimalist3Layer4SScatter(
  sampler2D albedoTex,
  vec2 uv,
  vec3 baseAlbedo,
  vec3 vertexNormalWS,
  vec3 surfaceNormalWS,
  vec3 viewDirWS,
  vec3 lightDirWS,
  vec3 lightColor,
  float shadowAtten,
  float thicknessMask,
  int sssTier,         // 0=low(0 extra tap), 1=medium, 2=high
  float wrap,          // 0.28..0.35
  vec3 scatterTint,    // vec3(0.7216, 0.3529, 0.2588)
  float scatterStrength,
  float blurMipBias    // +2.5
) {
  float thickness = clamp(thicknessMask, 0.0, 1.0);
  if (thickness <= 1e-4) return vec3(0.0);
  vec3 subAlbedo = (sssTier == 0) ? baseAlbedo : texture(albedoTex, uv, blurMipBias).rgb;
  vec3 nVert = normalize(vertexNormalWS);
  vec3 nSurf = normalize(surfaceNormalWS);
  float nlSurf = max(dot(nSurf, lightDirWS), 0.0);
  float nlWrap = clamp((dot(nVert, lightDirWS) + wrap) / (1.0 + wrap), 0.0, 1.0);
  float wrapDelta = clamp(nlWrap - nlSurf * 0.68, 0.0, 1.0);
  float sssShadow = mix(shadowAtten, clamp(shadowAtten + 0.32 * thickness, 0.0, 1.0), wrap);
  vec3 frontScatter = subAlbedo * scatterTint * (wrapDelta * scatterStrength * thickness * sssShadow);
  float backTerm = 0.0;
  if (sssTier > 0) {
    float backDot = clamp(dot(viewDirWS, -lightDirWS + nVert * 0.3), 0.0, 1.0);
    backTerm = pow(backDot, 3.0) * 0.55 * thickness * mix(1.0, shadowAtten, 0.68);
  }
  vec3 backScatter = subAlbedo * scatterTint * backTerm;
  return (frontScatter + backScatter) * lightColor;
}
`;

export const WGSL_MINIMALIST_3LAYER_4S_SNIPPET = /* wgsl */ `
fn calcMinimalist3Layer4SScatter(
  albedoTex: texture_2d<f32>,
  albedoSampler: sampler,
  uv: vec2<f32>,
  baseAlbedo: vec3<f32>,
  vertexNormalWS: vec3<f32>,
  surfaceNormalWS: vec3<f32>,
  viewDirWS: vec3<f32>,
  lightDirWS: vec3<f32>,
  lightColor: vec3<f32>,
  shadowAtten: f32,
  thicknessMask: f32,
  sssTier: u32,
  wrap: f32,
  scatterTint: vec3<f32>,
  scatterStrength: f32,
  blurMipBias: f32
) -> vec3<f32> {
  let thickness = clamp(thicknessMask, 0.0, 1.0);
  if (thickness <= 1e-4) { return vec3<f32>(0.0); }
  let subAlbedo = select(
    textureSampleBias(albedoTex, albedoSampler, uv, blurMipBias).rgb,
    baseAlbedo,
    sssTier == 0u
  );
  let nVert = normalize(vertexNormalWS);
  let nSurf = normalize(surfaceNormalWS);
  let nlSurf = max(dot(nSurf, lightDirWS), 0.0);
  let nlWrap = clamp((dot(nVert, lightDirWS) + wrap) / (1.0 + wrap), 0.0, 1.0);
  let wrapDelta = clamp(nlWrap - nlSurf * 0.68, 0.0, 1.0);
  let sssShadow = mix(shadowAtten, clamp(shadowAtten + 0.32 * thickness, 0.0, 1.0), wrap);
  let frontScatter = subAlbedo * scatterTint * (wrapDelta * scatterStrength * thickness * sssShadow);
  var backTerm = 0.0;
  if (sssTier > 0u) {
    let backDot = clamp(dot(viewDirWS, -lightDirWS + nVert * 0.3), 0.0, 1.0);
    backTerm = pow(backDot, 3.0) * 0.55 * thickness * mix(1.0, shadowAtten, 0.68);
  }
  return (frontScatter + subAlbedo * scatterTint * backTerm) * lightColor;
}
`;
