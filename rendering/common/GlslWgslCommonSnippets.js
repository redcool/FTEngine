// GlslWgslCommonSnippets.js — L2 渲染域公共 GLSL 300 es / WGSL 着色器基础工具片段（FTEngine v0.1.10.0 · Phase J-3A KISS 瘦身）。
// 职责：统一收敛跨 Pass 重复手写的 IGN 噪声、RG8 八面体法线编解码、DRS UV Clamp 与安全 Smoothstep/亮度函数，单点维护零漂移。

export const GLSL300_COMMON_IGN_SNIPPET = /* glsl */ `
float ftIgnNoise(vec2 pixelCoord) {
  return fract(52.9829189 * fract(dot(pixelCoord, vec2(0.06711056, 0.00583715))));
}
`;

export const GLSL300_COMMON_OCT_NORMAL_SNIPPET = /* glsl */ `
vec2 ftEncodeOctNormal(vec3 n) {
  vec3 v = n / max(1e-6, abs(n.x) + abs(n.y) + abs(n.z));
  vec2 oct = v.z >= 0.0 ? v.xy : (1.0 - abs(v.yx)) * vec2(v.x >= 0.0 ? 1.0 : -1.0, v.y >= 0.0 ? 1.0 : -1.0);
  return oct * 0.5 + 0.5;
}

vec3 ftDecodeOctNormal(vec2 rg) {
  vec2 f = rg * 2.0 - 1.0;
  vec3 n = vec3(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  float t = clamp(-n.z, 0.0, 1.0);
  n.xy += vec2(n.x >= 0.0 ? -t : t, n.y >= 0.0 ? -t : t);
  return normalize(n);
}
`;

export const GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET = /* glsl */ `
vec2 ftClampDrsUvWithBounds(vec2 uv, vec2 halfTexel, vec2 drsUvMax) {
  return clamp(uv, halfTexel, max(halfTexel, drsUvMax - halfTexel));
}
`;

export const GLSL300_COMMON_LUMA_SMOOTHSTEP_SNIPPET = /* glsl */ `
float ftLumaRec709(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

float ftSafeSmoothstep(float edge0, float edge1, float x) {
  float t = clamp((x - edge0) / max(1e-5, edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
`;

export const WGSL_COMMON_IGN_SNIPPET = /* wgsl */ `
fn ftIgnNoise(pixelCoord: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(pixelCoord, vec2<f32>(0.06711056, 0.00583715))));
}
`;

export const WGSL_COMMON_OCT_NORMAL_SNIPPET = /* wgsl */ `
fn ftDecodeOctNormal(rg: vec2<f32>) -> vec3<f32> {
  let f = rg * 2.0 - vec2<f32>(1.0);
  var n = vec3<f32>(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  let t = clamp(-n.z, 0.0, 1.0);
  n.x = n.x + select(t, -t, n.x >= 0.0);
  n.y = n.y + select(t, -t, n.y >= 0.0);
  return normalize(n);
}
`;

export const WGSL_COMMON_DRS_UV_CLAMP_SNIPPET = /* wgsl */ `
fn ftClampDrsUvWithBounds(uv: vec2<f32>, halfTexel: vec2<f32>, drsUvMax: vec2<f32>) -> vec2<f32> {
  return clamp(uv, halfTexel, max(halfTexel, drsUvMax - halfTexel));
}
`;

export const WGSL_COMMON_LUMA_SMOOTHSTEP_SNIPPET = /* wgsl */ `
fn ftLumaRec709(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

fn ftSafeSmoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
  let t = clamp((x - edge0) / max(1e-5, edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
`;
