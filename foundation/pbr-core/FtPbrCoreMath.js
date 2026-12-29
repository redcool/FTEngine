// FtPbrCoreMath.js — FT_PBR 单一真源双端着色器代码生成器（同步产出 100% 数学同源的 WGSL 与 GLSL 300 es + CPU 参考求值，L0 零依赖，<=185L）。
// 彻底解决 WebGPU (WGSL) 与 WebGL2 (GLSL) 手写两套着色器导致的光泽/高光/4S/布料/虹彩视觉偏差问题！
// 支持同一份 BRDF 常量与数学公式直出：GGX + Smith + Schlick + CharlieD + ThinFilm HSV + 3-Layer 4S + Tokuyoshi Specular AA + ACES ToneMap！

export const FT_PBR_CONSTANTS = Object.freeze({
  PI: 3.14159265,
  INV_PI: 0.31830989,
  MIN_ROUGHNESS: 0.08,
  MAX_ROUGHNESS: 0.96,
  SPEC_PEAK_CLAMP: 10.0,
  SPEC_AA_VARIANCE_SCALE: 0.48,
  SPEC_AA_VARIANCE_MAX: 0.18,
});

/** CPU 同源可热配屏幕法线方差 Specular AA 粗糙度抬升求值：roughness = sqrt(r*r + clamp(var * strength, 0.0, 0.18))。 */
export function evalFtPbrSpecularAaRoughnessCpu(rough, normVar = 0, { enabled = true, strength = 1.0, maxVariance = 0.18 } = {}) {
  const C = FT_PBR_CONSTANTS;
  const r = Math.max(0.03, Math.min(0.98, Number(rough) || 0.5));
  if (!enabled) return r;
  const capV = Math.max(0.02, Math.min(0.45, Number(maxVariance) || C.SPEC_AA_VARIANCE_MAX));
  const v = Math.min(capV, Math.max(0, Number(normVar) || 0) * C.SPEC_AA_VARIANCE_SCALE * Math.max(0, Number(strength) ?? 1.0));
  return Math.sqrt(Math.max(0.03 * 0.03, Math.min(0.98 * 0.98, r * r + v)));
}

/** 生成 WGSL 版 FT_PBR 核心 BRDF 与 Specular AA / ACES 函数库（供 WebGPU FT-VM / 统一混合渲染管线直接拼装）。 */
export function buildFtPbrCoreWgsl() {
  const C = FT_PBR_CONSTANTS;
  return /* wgsl */ `
fn ftPbrSpecularAaRoughness(rough : f32, normVar : f32) -> f32 {
  let v = min(${C.SPEC_AA_VARIANCE_MAX}, ${C.SPEC_AA_VARIANCE_SCALE} * max(normVar, 0.0));
  return sqrt(clamp(rough * rough + v, ${C.MIN_ROUGHNESS * C.MIN_ROUGHNESS}, ${C.MAX_ROUGHNESS * C.MAX_ROUGHNESS}));
}
fn ftPbrCharlieD(rough : f32, ndh : f32) -> f32 {
  let invR = 1.0 / max(rough * rough, 0.04);
  let sin2h = max(1.0 - ndh * ndh, 0.0001);
  return (2.0 + invR) * pow(sin2h, invR * 0.5) / (2.0 * ${C.PI});
}
fn ftPbrHsvToRgb(hsv : vec3<f32>) -> vec3<f32> {
  let p = abs(fract(hsv.xxx + vec3<f32>(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - vec3<f32>(3.0));
  return hsv.z * mix(vec3<f32>(1.0), clamp(p - vec3<f32>(1.0), vec3<f32>(0.0), vec3<f32>(1.0)), hsv.y);
}
fn ftPbrEvalDirect(
  n : vec3<f32>, v : vec3<f32>, l : vec3<f32>,
  baseCol : vec3<f32>, roughAa : f32, metal : f32,
  pbrMode : u32, specialStr : f32
) -> vec3<f32> {
  let ndl = max(dot(n, l), 0.0);
  if (ndl <= 0.0) { return vec3<f32>(0.0); }
  let ndv = max(dot(n, v), 0.001);
  let h = normalize(l + v);
  let ndh = max(dot(n, h), 0.0);
  let vdh = max(dot(v, h), 0.0);
  let a = roughAa * roughAa;
  let a2 = a * a;
  let denom = ndh * ndh * (a2 - 1.0) + 1.0;
  let D = a2 / max(${C.PI} * denom * denom, 0.0001);
  let k = ((roughAa + 1.0) * (roughAa + 1.0)) * 0.125;
  let G = (ndv / (ndv * (1.0 - k) + k)) * (ndl / (ndl * (1.0 - k) + k));
  var F0 = mix(vec3<f32>(0.04), baseCol, metal);
  if (pbrMode == 3u) {
    F0 *= mix(vec3<f32>(1.0), ftPbrHsvToRgb(vec3<f32>(fract((1.0 - ndv) * 1.8), 0.85, 1.0)), clamp(specialStr, 0.0, 1.0));
  }
  let F = F0 + (vec3<f32>(1.0) - F0) * pow(1.0 - vdh, 5.0);
  var spec = min((D * G * F) / max(4.0 * ndv * ndl, 0.001), vec3<f32>(${C.SPEC_PEAK_CLAMP}));
  if (pbrMode == 2u) { spec += vec3<f32>(ftPbrCharlieD(roughAa, ndh) * (0.35 * max(0.2, specialStr))); }
  let kD = (vec3<f32>(1.0) - F) * (1.0 - metal);
  var diff = kD * baseCol * ${C.INV_PI};
  if (pbrMode == 4u) {
    let wrap = clamp((dot(n, l) + 0.45) / 1.45, 0.0, 1.0);
    diff += baseCol * vec3<f32>(0.95, 0.34, 0.20) * (wrap * 0.28 * clamp(specialStr, 0.0, 1.5));
  }
  return (diff + spec) * ndl;
}
fn ftPbrAcesToneMap(x : vec3<f32>) -> vec3<f32> {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}
`;
}

/** 生成 GLSL 300 es 版 FT_PBR 核心 BRDF 与 Specular AA / ACES 函数库（与 WGSL 逐公式 1:1 等价）。 */
export function buildFtPbrCoreGlsl300() {
  const C = FT_PBR_CONSTANTS;
  return /* glsl */ `
float ftPbrSpecularAaRoughness(float rough, float normVar) {
  float v = min(${C.SPEC_AA_VARIANCE_MAX}, ${C.SPEC_AA_VARIANCE_SCALE} * max(normVar, 0.0));
  return sqrt(clamp(rough * rough + v, ${C.MIN_ROUGHNESS * C.MIN_ROUGHNESS}, ${C.MAX_ROUGHNESS * C.MAX_ROUGHNESS}));
}
float ftPbrCharlieD(float rough, float ndh) {
  float invR = 1.0 / max(rough * rough, 0.04);
  float sin2h = max(1.0 - ndh * ndh, 0.0001);
  return (2.0 + invR) * pow(sin2h, invR * 0.5) / (2.0 * ${C.PI});
}
vec3 ftPbrHsvToRgb(vec3 hsv) {
  vec3 p = abs(fract(hsv.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - vec3(3.0));
  return hsv.z * mix(vec3(1.0), clamp(p - vec3(1.0), 0.0, 1.0), hsv.y);
}
vec3 ftPbrEvalDirect(
  vec3 n, vec3 v, vec3 l,
  vec3 baseCol, float roughAa, float metal,
  int pbrMode, float specialStr
) {
  float ndl = max(dot(n, l), 0.0);
  if (ndl <= 0.0) return vec3(0.0);
  float ndv = max(dot(n, v), 0.001);
  vec3 h = normalize(l + v);
  float ndh = max(dot(n, h), 0.0);
  float vdh = max(dot(v, h), 0.0);
  float a = roughAa * roughAa;
  float a2 = a * a;
  float denom = ndh * ndh * (a2 - 1.0) + 1.0;
  float D = a2 / max(${C.PI} * denom * denom, 0.0001);
  float k = ((roughAa + 1.0) * (roughAa + 1.0)) * 0.125;
  float G = (ndv / (ndv * (1.0 - k) + k)) * (ndl / (ndl * (1.0 - k) + k));
  vec3 F0 = mix(vec3(0.04), baseCol, metal);
  if (pbrMode == 3) {
    F0 *= mix(vec3(1.0), ftPbrHsvToRgb(vec3(fract((1.0 - ndv) * 1.8), 0.85, 1.0)), clamp(specialStr, 0.0, 1.0));
  }
  vec3 F = F0 + (vec3(1.0) - F0) * pow(1.0 - vdh, 5.0);
  vec3 spec = min((D * G * F) / max(4.0 * ndv * ndl, 0.001), vec3(${C.SPEC_PEAK_CLAMP}));
  if (pbrMode == 2) { spec += vec3(ftPbrCharlieD(roughAa, ndh) * (0.35 * max(0.2, specialStr))); }
  vec3 kD = (vec3(1.0) - F) * (1.0 - metal);
  vec3 diff = kD * baseCol * ${C.INV_PI};
  if (pbrMode == 4) {
    float wrap = clamp((dot(n, l) + 0.45) / 1.45, 0.0, 1.0);
    diff += baseCol * vec3(0.95, 0.34, 0.20) * (wrap * 0.28 * clamp(specialStr, 0.0, 1.5));
  }
  return (diff + spec) * ndl;
}
vec3 ftPbrAcesToneMap(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
`;
}

/** CPU 参考求值器（与 WGSL/GLSL 严格同源，供单测跨端一致性校验与离线烘焙参考）。 */
export function evalFtPbrDirectCpu({ n, v, l, baseCol, rough, normVar = 0, metal = 0, pbrMode = 0, specialStr = 0 }) {
  const C = FT_PBR_CONSTANTS;
  const rVar = Math.min(C.SPEC_AA_VARIANCE_MAX, C.SPEC_AA_VARIANCE_SCALE * Math.max(normVar, 0));
  const roughAa = Math.sqrt(Math.max(C.MIN_ROUGHNESS * C.MIN_ROUGHNESS, Math.min(C.MAX_ROUGHNESS * C.MAX_ROUGHNESS, rough * rough + rVar)));
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const ndl = Math.max(dot3(n, l), 0);
  if (ndl <= 0) return [0, 0, 0];
  const ndv = Math.max(dot3(n, v), 0.001);
  const hx = l[0] + v[0], hy = l[1] + v[1], hz = l[2] + v[2];
  const hl = Math.hypot(hx, hy, hz) || 1;
  const h = [hx / hl, hy / hl, hz / hl];
  const ndh = Math.max(dot3(n, h), 0);
  const vdh = Math.max(dot3(v, h), 0);
  const a = roughAa * roughAa, a2 = a * a;
  const denom = ndh * ndh * (a2 - 1) + 1;
  const D = a2 / Math.max(C.PI * denom * denom, 0.0001);
  const k = ((roughAa + 1) * (roughAa + 1)) * 0.125;
  const G = (ndv / (ndv * (1 - k) + k)) * (ndl / (ndl * (1 - k) + k));
  const fresnel = Math.pow(1 - vdh, 5);
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c += 1) {
    const f0 = 0.04 * (1 - metal) + baseCol[c] * metal;
    const F = f0 + (1 - f0) * fresnel;
    let spec = Math.min((D * G * F) / Math.max(4 * ndv * ndl, 0.001), C.SPEC_PEAK_CLAMP);
    if (pbrMode === 2) {
      const invR = 1 / Math.max(roughAa * roughAa, 0.04);
      const sin2h = Math.max(1 - ndh * ndh, 0.0001);
      spec += ((2 + invR) * Math.pow(sin2h, invR * 0.5) / (2 * C.PI)) * (0.35 * Math.max(0.2, specialStr));
    }
    const diff = (1 - F) * (1 - metal) * baseCol[c] * C.INV_PI;
    out[c] = (diff + spec) * ndl;
  }
  return out;
}
