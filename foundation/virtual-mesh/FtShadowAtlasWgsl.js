// FtShadowAtlasWgsl.js — 4096² 自适应 2D Shadow Atlas 与 2DArray 局部阴影共享 WGSL 片段（含 0-VRAM 增量统一 Shadow Color · L0 · <=120L）。

/** 3 顶点子瓦片深度清空着色器（与 depthLoadOp:'load' + setScissorRect 配合，仅清脏块绝不清空其他静态缓存块）。 */
export const WGSL_SHADOW_ATLAS_TILE_CLEAR_VERT = /* wgsl */ `
@vertex
fn main(@builtin(vertex_index) vid : u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  return vec4<f32>(p[vid], 1.0, 1.0);
}
`;

/** 共享 WGSL 4096² 自适应 2D Shadow Atlas 4-Tap RGSS PCF 采样库（同时支持辅助平行光/聚光/双抛物面点光 + 统一 RGB Shadow Color）。 */
export const WGSL_SHADOW_ATLAS_SAMPLER_HELPER = /* wgsl */ `
const FT_ATLAS_PCF4 : array<vec2<f32>, 4> = array<vec2<f32>, 4>(
  vec2<f32>(-0.62, -0.24), vec2<f32>( 0.24, -0.62), vec2<f32>(-0.24,  0.62), vec2<f32>( 0.62,  0.24)
);
fn ftSampleAtlas4TapRgss(atlasTex : texture_depth_2d, cmpSampler : sampler_comparison, rect : vec4<f32>, localUv : vec2<f32>, invAtlas : f32, zSafe : f32) -> f32 {
  let pad = invAtlas * 1.5; let sz = vec2<f32>(rect.z, rect.z);
  let uvMin = rect.xy + vec2<f32>(pad); let uvMax = rect.xy + sz - vec2<f32>(pad);
  let uvC = clamp(rect.xy + localUv * sz, uvMin, uvMax); let rUv = invAtlas * 1.25;
  let s0 = textureSampleCompareLevel(atlasTex, cmpSampler, clamp(uvC + FT_ATLAS_PCF4[0] * rUv, uvMin, uvMax), zSafe);
  let s1 = textureSampleCompareLevel(atlasTex, cmpSampler, clamp(uvC + FT_ATLAS_PCF4[1] * rUv, uvMin, uvMax), zSafe);
  let s2 = textureSampleCompareLevel(atlasTex, cmpSampler, clamp(uvC + FT_ATLAS_PCF4[2] * rUv, uvMin, uvMax), zSafe);
  let s3 = textureSampleCompareLevel(atlasTex, cmpSampler, clamp(uvC + FT_ATLAS_PCF4[3] * rUv, uvMin, uvMax), zSafe);
  return (s0 + s1 + s2 + s3) * 0.25;
}
fn ftSampleAtlasShadowTile4Tap(
  atlasTex : texture_depth_2d, metaTex : texture_2d<f32>, cmpSampler : sampler_comparison,
  wp : vec3<f32>, nGeom : vec3<f32>, lDir : vec3<f32>, tileIdx : i32
) -> vec2<f32> {
  if (tileIdx < 0 || tileIdx >= 64) { return vec2<f32>(1.0, 0.0); }
  let c0 = textureLoad(metaTex, vec2<i32>(0, tileIdx), 0); let c1 = textureLoad(metaTex, vec2<i32>(1, tileIdx), 0);
  let c2 = textureLoad(metaTex, vec2<i32>(2, tileIdx), 0); let c3 = textureLoad(metaTex, vec2<i32>(3, tileIdx), 0);
  let rect = textureLoad(metaTex, vec2<i32>(4, tileIdx), 0); let param = textureLoad(metaTex, vec2<i32>(5, tileIdx), 0);
  if (rect.z <= 1e-5) { return vec2<f32>(1.0, 0.0); }
  let lvp = mat4x4<f32>(c0, c1, c2, c3); let slope = clamp(1.0 - max(dot(nGeom, lDir), 0.0), 0.0, 1.0);
  if (abs(param.w) < 1e-4) {
    let clip = lvp * vec4<f32>(wp + nGeom * (param.y * (1.0 + slope * 1.8)), 1.0);
    let u = clip.x * 0.5 + 0.5; let v = 0.5 - clip.y * 0.5; let z = clip.z * 0.5 + 0.5;
    if (u <= 0.005 || u >= 0.995 || v <= 0.005 || v >= 0.995 || z < 0.0 || z > 1.0) { return vec2<f32>(1.0, 0.0); }
    let ew = smoothstep(0.005, 0.06, min(min(u, 1.0 - u), min(v, 1.0 - v)));
    return vec2<f32>(ftSampleAtlas4TapRgss(atlasTex, cmpSampler, rect, vec2<f32>(u, v), param.x, clamp(z - param.z * (1.0 + slope * 1.6), 0.0, 1.0)), ew);
  }
  if (param.w < 0.0) {
    let farP = -param.w; let nearP = clamp(farP * 0.02, 0.15, 1.0);
    let rawDist = length((lvp * vec4<f32>(wp, 1.0)).xyz);
    if (rawDist <= nearP || rawDist >= farP) { return vec2<f32>(1.0, 0.0); }
    let pL = (lvp * vec4<f32>(wp + nGeom * (rawDist * param.y * (0.45 + 1.55 * slope)), 1.0)).xyz;
    let dist = length(pL);
    if (dist <= nearP || dist >= farP) { return vec2<f32>(1.0, 0.0); }
    let d = pL / dist;
    if (d.z < -0.10) { return vec2<f32>(1.0, 0.0); }
    let u = (d.x / (1.0 + d.z)) * 0.44 + 0.5; let v = 0.5 - (d.y / (1.0 + d.z)) * 0.44;
    if (u <= 0.002 || u >= 0.998 || v <= 0.002 || v >= 0.998) { return vec2<f32>(1.0, 0.0); }
    let zSafe = clamp(clamp((dist - nearP) / max(farP - nearP, 0.1), 0.0, 1.0) - param.z * (1.0 + slope * 1.8), 0.0, 1.0);
    return vec2<f32>(ftSampleAtlas4TapRgss(atlasTex, cmpSampler, rect, vec2<f32>(u, v), param.x, zSafe), smoothstep(-0.08, 0.06, d.z));
  }
  let rawClip = lvp * vec4<f32>(wp, 1.0); let nearP = max(param.w, 0.05);
  if (rawClip.w <= nearP) { return vec2<f32>(1.0, 0.0); }
  let clip = lvp * vec4<f32>(wp + nGeom * (rawClip.w * param.y * (0.45 + 1.55 * slope)), 1.0);
  if (clip.w <= nearP) { return vec2<f32>(1.0, 0.0); }
  let invW = 1.0 / clip.w;
  let u = clip.x * invW * 0.5 + 0.5; let v = 0.5 - clip.y * invW * 0.5; let z = (clip.z * 0.5 + clip.w * 0.5) * invW;
  if (u <= 0.002 || u >= 0.998 || v <= 0.002 || v >= 0.998 || z < 0.0 || z > 1.0) { return vec2<f32>(1.0, 0.0); }
  let ew = smoothstep(0.003, 0.068, min(min(u, 1.0 - u), min(v, 1.0 - v)));
  return vec2<f32>(ftSampleAtlas4TapRgss(atlasTex, cmpSampler, rect, vec2<f32>(u, v), param.x, clamp(z - param.z * (1.0 + slope * 1.6), 0.0, 1.0)), ew);
}
`;

/** 兼容共享 WGSL 2DArray 局部光 4-Tap RGSS PCF 采样与统一 Shadow Color 调制库。 */
export const WGSL_ADDITIONAL_LIGHT_SHADOW_HELPER = /* wgsl */ `
const FT_ADD_SHADOW_PCF4 : array<vec2<f32>, 4> = array<vec2<f32>, 4>(
  vec2<f32>(-0.62, -0.24), vec2<f32>( 0.24, -0.62), vec2<f32>(-0.24,  0.62), vec2<f32>( 0.62,  0.24)
);
fn ftSampleShadow4TapRgss(csmTex : texture_depth_2d_array, cmpSampler : sampler_comparison, uvC : vec2<f32>, rUv : f32, layerIdx : i32, zSafe : f32) -> f32 {
  let s0 = textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvC + FT_ADD_SHADOW_PCF4[0] * rUv, vec2<f32>(0.002), vec2<f32>(0.998)), layerIdx, zSafe);
  let s1 = textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvC + FT_ADD_SHADOW_PCF4[1] * rUv, vec2<f32>(0.002), vec2<f32>(0.998)), layerIdx, zSafe);
  let s2 = textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvC + FT_ADD_SHADOW_PCF4[2] * rUv, vec2<f32>(0.002), vec2<f32>(0.998)), layerIdx, zSafe);
  let s3 = textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvC + FT_ADD_SHADOW_PCF4[3] * rUv, vec2<f32>(0.002), vec2<f32>(0.998)), layerIdx, zSafe);
  return (s0 + s1 + s2 + s3) * 0.25;
}
fn ftSamplePerspectiveSlice4Tap(csmTex : texture_depth_2d_array, cmpSampler : sampler_comparison, wp : vec3<f32>, nGeom : vec3<f32>, lDir : vec3<f32>, layerIdx : i32, lvp : mat4x4<f32>, param : vec4<f32>) -> vec2<f32> {
  let slope = clamp(1.0 - max(dot(nGeom, lDir), 0.0), 0.0, 1.0);
  if (param.w < 0.0) {
    let farP = -param.w; let nearP = clamp(farP * 0.02, 0.15, 1.0);
    let rawDist = length((lvp * vec4<f32>(wp, 1.0)).xyz); if (rawDist <= nearP || rawDist >= farP) { return vec2<f32>(1.0, 0.0); }
    let pL = (lvp * vec4<f32>(wp + nGeom * (rawDist * param.y * (0.45 + 1.55 * slope)), 1.0)).xyz;
    let dist = length(pL); if (dist <= nearP || dist >= farP) { return vec2<f32>(1.0, 0.0); }
    let d = pL / dist; if (d.z < -0.10) { return vec2<f32>(1.0, 0.0); }
    let u = (d.x / (1.0 + d.z)) * 0.44 + 0.5; let v = 0.5 - (d.y / (1.0 + d.z)) * 0.44;
    if (u <= 0.002 || u >= 0.998 || v <= 0.002 || v >= 0.998) { return vec2<f32>(1.0, 0.0); }
    return vec2<f32>(ftSampleShadow4TapRgss(csmTex, cmpSampler, vec2<f32>(u, v), param.x * 1.25, layerIdx, clamp(clamp((dist - nearP) / max(farP - nearP, 0.1), 0.0, 1.0) - param.z * (1.0 + slope * 1.8), 0.0, 1.0)), smoothstep(-0.08, 0.06, d.z));
  }
  let rawClip = lvp * vec4<f32>(wp, 1.0); let nearP = max(param.w, 0.05); if (rawClip.w <= nearP) { return vec2<f32>(1.0, 0.0); }
  let clip = lvp * vec4<f32>(wp + nGeom * (rawClip.w * param.y * (0.45 + 1.55 * slope)), 1.0); if (clip.w <= nearP) { return vec2<f32>(1.0, 0.0); }
  let invW = 1.0 / clip.w; let u = clip.x * invW * 0.5 + 0.5; let v = 0.5 - clip.y * invW * 0.5; let z = (clip.z * 0.5 + clip.w * 0.5) * invW;
  if (u <= 0.002 || u >= 0.998 || v <= 0.002 || v >= 0.998 || z < 0.0 || z > 1.0) { return vec2<f32>(1.0, 0.0); }
  return vec2<f32>(ftSampleShadow4TapRgss(csmTex, cmpSampler, vec2<f32>(u, v), param.x * 1.15, layerIdx, clamp(z - param.z * (1.0 + slope * 1.6), 0.0, 1.0)), smoothstep(0.003, 0.068, min(min(u, 1.0 - u), min(v, 1.0 - v))));
}
fn ftApplyShadowColor(rawShadow : f32, shadowColor : vec3<f32>) -> vec3<f32> { return mix(clamp(shadowColor, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(1.0), clamp(rawShadow, 0.0, 1.0)); }
fn ftLoadAtlasTileShadowColor(metaTex : texture_2d<f32>, tileIdx : i32) -> vec4<f32> {
  if (tileIdx < 0 || tileIdx >= i32(textureDimensions(metaTex).y)) { return vec4<f32>(0.0); }
  let rw = textureLoad(metaTex, vec2<i32>(4, tileIdx), 0).w;
  if (rw >= 0.0) { return vec4<f32>(0.0); }
  let code = u32(round(-rw - 1.0));
  return vec4<f32>(f32(code & 255u) / 255.0, f32((code >> 8u) & 255u) / 255.0, f32((code >> 16u) & 255u) / 255.0, 1.0);
}
fn ftResolveLocalShadowFactor(s0 : vec2<f32>, s1 : vec2<f32>, isDualSpot : bool, strength : f32) -> f32 {
  var rawLit : f32 = 1.0;
  if (!isDualSpot) { rawLit = mix(1.0, s0.x, s0.y); } else { let wSum = s0.y + s1.y; if (wSum > 1e-4) { rawLit = mix(1.0, (s0.x * s0.y + s1.x * s1.y) / wSum, clamp(wSum, 0.0, 1.0)); } }
  return mix(1.0, rawLit, clamp(strength, 0.0, 1.0));
}
fn ftResolveLocalShadowColorFactor(s0 : vec2<f32>, s1 : vec2<f32>, isDualSpot : bool, shadowColor : vec3<f32>, hasMetaColor : f32, legacyStrength : f32) -> vec3<f32> {
  let rawLit = ftResolveLocalShadowFactor(s0, s1, isDualSpot, 1.0);
  return select(vec3<f32>(mix(1.0, rawLit, clamp(legacyStrength, 0.0, 1.0))), ftApplyShadowColor(rawLit, shadowColor), hasMetaColor > 0.5);
}
`;
