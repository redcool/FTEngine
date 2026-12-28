// LightingShaderLibrary.js — 跨平台标准 PBR 光照与 BRDF 抽象层（对标 Unity Lighting.hlsl / BRDF.hlsl，无引擎前缀·驼峰命名，L0 · <=145L）。
// 严格双端（WGSL + GLSL 300 es）数值等价，内置粗糙度下限与分母保护，彻底消除移动端高光 NaN/闪烁。

/** 生成 WGSL Lighting / BRDF 基础库（依赖 core 中的 PI / INV_PI / Saturate / SafeNormalize）。 */
export function buildLightingShaderWgsl() {
  return `// --- ShaderLibrary: Lighting / BRDF (WGSL) ---
fn DistributionGGX(nDotH : f32, roughness : f32) -> f32 {
  let a = max(roughness * roughness, 0.002);
  let a2 = a * a;
  let d = (nDotH * nDotH) * (a2 - 1.0) + 1.0;
  return a2 * INV_PI / max(d * d, 1e-6);
}

fn GeometrySchlickGGX(nDotV : f32, roughness : f32) -> f32 {
  let r = roughness + 1.0;
  let k = (r * r) * 0.125;
  return nDotV / max(nDotV * (1.0 - k) + k, 1e-5);
}

fn GeometrySmith(nDotV : f32, nDotL : f32, roughness : f32) -> f32 {
  return GeometrySchlickGGX(nDotV, roughness) * GeometrySchlickGGX(nDotL, roughness);
}

fn FresnelSchlick(cosTheta : f32, f0 : vec3<f32>) -> vec3<f32> {
  let t = Saturate(1.0 - cosTheta);
  let t2 = t * t;
  return f0 + (vec3<f32>(1.0) - f0) * (t2 * t2 * t);
}

fn FresnelSchlickRoughness(cosTheta : f32, f0 : vec3<f32>, roughness : f32) -> vec3<f32> {
  let t = Saturate(1.0 - cosTheta);
  let t2 = t * t;
  let maxF = max(vec3<f32>(1.0 - roughness), f0);
  return f0 + (maxF - f0) * (t2 * t2 * t);
}

fn ComputeDirectionalPbr(
  albedo : vec3<f32>,
  metallic : f32,
  roughness : f32,
  normalW : vec3<f32>,
  viewDirW : vec3<f32>,
  lightDirW : vec3<f32>,
  lightRadiance : vec3<f32>
) -> vec3<f32> {
  let n = SafeNormalize(normalW);
  let v = SafeNormalize(viewDirW);
  let l = SafeNormalize(lightDirW);
  let h = SafeNormalize(v + l);
  let nDotL = Saturate(dot(n, l));
  let nDotV = max(dot(n, v), 1e-4);
  let nDotH = Saturate(dot(n, h));
  let vDotH = Saturate(dot(v, h));

  let f0 = mix(vec3<f32>(0.04), albedo, Saturate(metallic));
  let D = DistributionGGX(nDotH, roughness);
  let G = GeometrySmith(nDotV, nDotL, roughness);
  let F = FresnelSchlick(vDotH, f0);
  let spec = (D * G * F) / max(4.0 * nDotV * nDotL, 1e-4);
  let kD = (vec3<f32>(1.0) - F) * (1.0 - Saturate(metallic));
  let diff = kD * albedo * INV_PI;
  return (diff + spec) * lightRadiance * nDotL;
}
`;
}

/** 生成 GLSL 300 es Lighting / BRDF 基础库（与 WGSL 100% 数值语义等价）。 */
export function buildLightingShaderGlsl300() {
  return `// --- ShaderLibrary: Lighting / BRDF (GLSL 300 es) ---
float DistributionGGX(float nDotH, float roughness) {
  float a = max(roughness * roughness, 0.002);
  float a2 = a * a;
  float d = (nDotH * nDotH) * (a2 - 1.0) + 1.0;
  return a2 * INV_PI / max(d * d, 1e-6);
}

float GeometrySchlickGGX(float nDotV, float roughness) {
  float r = roughness + 1.0;
  float k = (r * r) * 0.125;
  return nDotV / max(nDotV * (1.0 - k) + k, 1e-5);
}

float GeometrySmith(float nDotV, float nDotL, float roughness) {
  return GeometrySchlickGGX(nDotV, roughness) * GeometrySchlickGGX(nDotL, roughness);
}

vec3 FresnelSchlick(float cosTheta, vec3 f0) {
  float t = Saturate(1.0 - cosTheta);
  float t2 = t * t;
  return f0 + (vec3(1.0) - f0) * (t2 * t2 * t);
}

vec3 FresnelSchlickRoughness(float cosTheta, vec3 f0, float roughness) {
  float t = Saturate(1.0 - cosTheta);
  float t2 = t * t;
  vec3 maxF = max(vec3(1.0 - roughness), f0);
  return f0 + (maxF - f0) * (t2 * t2 * t);
}

vec3 ComputeDirectionalPbr(
  vec3 albedo,
  float metallic,
  float roughness,
  vec3 normalW,
  vec3 viewDirW,
  vec3 lightDirW,
  vec3 lightRadiance
) {
  vec3 n = SafeNormalize(normalW);
  vec3 v = SafeNormalize(viewDirW);
  vec3 l = SafeNormalize(lightDirW);
  vec3 h = SafeNormalize(v + l);
  float nDotL = Saturate(dot(n, l));
  float nDotV = max(dot(n, v), 1e-4);
  float nDotH = Saturate(dot(n, h));
  float vDotH = Saturate(dot(v, h));

  vec3 f0 = mix(vec3(0.04), albedo, Saturate(metallic));
  float D = DistributionGGX(nDotH, roughness);
  float G = GeometrySmith(nDotV, nDotL, roughness);
  vec3 F = FresnelSchlick(vDotH, f0);
  vec3 spec = (D * G * F) / max(4.0 * nDotV * nDotL, 1e-4);
  vec3 kD = (vec3(1.0) - F) * (1.0 - Saturate(metallic));
  vec3 diff = kD * albedo * INV_PI;
  return (diff + spec) * lightRadiance * nDotL;
}
`;
}
