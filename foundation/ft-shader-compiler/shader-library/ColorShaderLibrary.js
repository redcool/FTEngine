// ColorShaderLibrary.js — 跨平台色彩空间、色调映射与法线编解码抽象层（对标 Unity Color.hlsl + Packing.hlsl，无引擎前缀·驼峰命名，L0 · <=145L）。

/** 生成 WGSL Color & Packing 基础库。 */
export function buildColorShaderWgsl() {
  return `// --- ShaderLibrary: Color & Packing (WGSL) ---
fn Luminance(linearRgb : vec3<f32>) -> f32 {
  return dot(linearRgb, vec3<f32>(0.2126729, 0.7151522, 0.0721750));
}

fn SRGBToLinear(srgb : vec3<f32>) -> vec3<f32> {
  return pow(max(srgb, vec3<f32>(0.0)), vec3<f32>(2.2));
}

fn LinearToSRGB(linearRgb : vec3<f32>) -> vec3<f32> {
  return pow(max(linearRgb, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
}

fn ACESToneMapping(hdrColor : vec3<f32>) -> vec3<f32> {
  let x = max(hdrColor, vec3<f32>(0.0));
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn UnpackNormalRG(rg : vec2<f32>) -> vec3<f32> {
  let xy = rg * 2.0 - vec2<f32>(1.0);
  let z = sqrt(max(1.0 - dot(xy, xy), 0.0));
  return vec3<f32>(xy, z);
}

fn EncodeOctNormal(n : vec3<f32>) -> vec2<f32> {
  let sumAbs = max(abs(n.x) + abs(n.y) + abs(n.z), 1e-5);
  var p = n.xy / sumAbs;
  if (n.z < 0.0) {
    let sx = select(-1.0, 1.0, p.x >= 0.0);
    let sy = select(-1.0, 1.0, p.y >= 0.0);
    p = vec2<f32>((1.0 - abs(p.y)) * sx, (1.0 - abs(p.x)) * sy);
  }
  return p * 0.5 + vec2<f32>(0.5);
}

fn DecodeOctNormal(oct : vec2<f32>) -> vec3<f32> {
  let f = oct * 2.0 - vec2<f32>(1.0);
  var n = vec3<f32>(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  let t = clamp(-n.z, 0.0, 1.0);
  n.x = n.x + select(t, -t, n.x >= 0.0);
  n.y = n.y + select(t, -t, n.y >= 0.0);
  let lenSq = dot(n, n);
  return select(vec3<f32>(0.0, 0.0, 1.0), n * inverseSqrt(max(lenSq, 1e-12)), lenSq > 1e-12);
}
`;
}

/** 生成 GLSL 300 es Color & Packing 基础库（与 WGSL 100% 数值语义等价）。 */
export function buildColorShaderGlsl300() {
  return `// --- ShaderLibrary: Color & Packing (GLSL 300 es) ---
float Luminance(vec3 linearRgb) {
  return dot(linearRgb, vec3(0.2126729, 0.7151522, 0.0721750));
}

vec3 SRGBToLinear(vec3 srgb) {
  return pow(max(srgb, vec3(0.0)), vec3(2.2));
}

vec3 LinearToSRGB(vec3 linearRgb) {
  return pow(max(linearRgb, vec3(0.0)), vec3(1.0 / 2.2));
}

vec3 ACESToneMapping(vec3 hdrColor) {
  vec3 x = max(hdrColor, vec3(0.0));
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3(0.0), vec3(1.0));
}

vec3 UnpackNormalRG(vec2 rg) {
  vec2 xy = rg * 2.0 - vec2(1.0);
  float z = sqrt(max(1.0 - dot(xy, xy), 0.0));
  return vec3(xy, z);
}

vec2 EncodeOctNormal(vec3 n) {
  float sumAbs = max(abs(n.x) + abs(n.y) + abs(n.z), 1e-5);
  vec2 p = n.xy / sumAbs;
  if (n.z < 0.0) {
    float sx = (p.x >= 0.0) ? 1.0 : -1.0;
    float sy = (p.y >= 0.0) ? 1.0 : -1.0;
    p = vec2((1.0 - abs(p.y)) * sx, (1.0 - abs(p.x)) * sy);
  }
  return p * 0.5 + vec2(0.5);
}

vec3 DecodeOctNormal(vec2 oct) {
  vec2 f = oct * 2.0 - vec2(1.0);
  vec3 n = vec3(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  float t = clamp(-n.z, 0.0, 1.0);
  n.x += (n.x >= 0.0) ? -t : t;
  n.y += (n.y >= 0.0) ? -t : t;
  float lenSq = dot(n, n);
  return (lenSq > 1e-12) ? (n * inversesqrt(max(lenSq, 1e-12))) : vec3(0.0, 0.0, 1.0);
}
`;
}
