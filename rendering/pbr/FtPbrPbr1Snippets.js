// FtPbrPbr1Snippets.js — 对齐 PBR1 标准的纯核心着色素（GGX Aniso 发丝/金属 + CharlieD 布料 + ThinFilm 薄膜虹彩 + Simple Parallax + 完整 3 层 4S 皮肤 + WGSL 运行期着色器，FTEngine v0.8.8.0 · <=210L）。
// 严守零 DOM、零 Three.js、0 新增变体、0 额外纹理槽、不透明 0-discard！

import { clamp01, clampScalar } from '../../core/NumericGuards.js';
import { WGSL_SH_EVAL_SNIPPET } from '../sky/SphericalHarmonicsCore.js';

export const FT_PBR_MODES = Object.freeze({
  STANDARD: 0,
  ANISO: 1,
  CHARLIE: 2,
});

export function normalizeFtPbrMode(mode) {
  if (typeof mode === 'number' && Number.isFinite(mode)) return Math.max(0, Math.min(2, Math.trunc(mode)));
  const s = String(mode ?? 'standard').trim().toLowerCase();
  if (s === 'aniso' || s === 'hair' || s === '1') return FT_PBR_MODES.ANISO;
  if (s === 'charlie' || s === 'cloth' || s === 'fabric' || s === 'sheen' || s === '2') return FT_PBR_MODES.CHARLIE;
  return FT_PBR_MODES.STANDARD;
}

/** CPU 同源 PBR1 ThinFilm HSV 虹彩求值。 */
export function evaluateThinFilmCpu(invNv, { scale = 1.0, offset = 0.0, saturate = 1.0, brightness = 1.0 } = {}) {
  const h = (((invNv * scale + offset) % 1) + 1) % 1;
  const s = clamp01(saturate);
  const v = clamp01(brightness);
  const k = (n) => (n + h * 6) % 6;
  const f = (n) => v - v * s * Math.max(0, Math.min(k(n), 4 - k(n), 1));
  return [f(5), f(3), f(1)];
}

/** CPU 同源 PBR1 GGX Aniso (D_GGXAnisoNoPI) 求值（发丝与拉丝金属统一）。 */
export function evaluateGgxAnisoCpu(th, bh, nh, anisoRough = 0.0) {
  const rT = clampScalar(anisoRough + 0.5, 0.05, 0.95);
  const rB = clampScalar(1.0 - rT, 0.05, 0.95);
  const a2 = rT * rB;
  const vx = rB * th, vy = rT * bh, vz = a2 * nh;
  const s = vx * vx + vy * vy + vz * vz;
  return Math.min(100, (a2 * a2 * a2) / Math.max(s * s, 1e-5));
}

/** CPU 同源 PBR1 CharlieD 绒面布料高光求值。 */
export function evaluateCharlieDCpu(roughness, ndh) {
  const r = clampScalar(roughness, 0.06, 1.0);
  const invR = 1.0 / r;
  const cos2h = ndh * ndh;
  const sin2h = Math.max(1.0 - cos2h, 0.0078125);
  return Math.min(100, ((2.0 + invR) * Math.pow(sin2h, invR * 0.5)) / (2.0 * Math.PI));
}

/** WebGL2 GLSL 300 es — 对齐 pbr1.shader 的全套零变体核心函数（0 discard / 0 额外纹理槽）。 */
export const GLSL300_FT_PBR1_CORE_SNIPPET = /* glsl */ `
vec3 ftHsvToRgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}
vec3 ftThinFilm(float invNv, vec4 tfParams) {
  float h = fract(invNv * tfParams.x + tfParams.y);
  return ftHsvToRgb(vec3(h, clamp(tfParams.z, 0.0, 1.0), clamp(tfParams.w, 0.0, 1.0)));
}
float ftGgxAnisoNoPi(float th, float bh, float nh, float rT, float rB) {
  float a2 = rT * rB;
  vec3 v = vec3(rB * th, rT * bh, a2 * nh);
  float s = dot(v, v);
  return clamp((a2 * a2 * a2) / max(s * s, 1e-5), 0.0, 64.0);
}
float ftCharlieD(float rough, float nh) {
  float invR = 1.0 / max(0.06, rough);
  float sin2h = max(1.0 - nh * nh, 0.0078125);
  return clamp((2.0 + invR) * pow(sin2h, invR * 0.5) / 6.2831853, 0.0, 64.0);
}
vec2 ftSimpleParallaxUv(sampler2D hMap, vec2 uv, vec3 viewDirTS, float heightScale, int iters) {
  if (heightScale <= 0.0004) return uv;
  vec2 curUv = uv;
  float denom = max(0.25, abs(viewDirTS.z) + 0.42);
  float stepS = heightScale / float(max(1, iters));
  for (int i = 0; i < 4; i++) {
    if (i >= iters) break;
    float h = texture(hMap, curUv).a;
    curUv += (h - 0.5) * stepS * (viewDirTS.xy / denom);
  }
  return curUv;
}
// 优化 3 层模拟 4S 皮肤（0 额外 RT、0 额外纹理槽）：层1 Mip+2.5 表皮柔化 + 层2 Wrapped Lambert + 层3 3-ALU 逆光透红
vec3 ftEval3Layer4SSkin(
  sampler2D albedoMap, vec2 uv, vec3 baseTint, vec3 N, vec3 V, vec3 L,
  vec3 sunColor, vec3 sssTint, float sssStrength, float sssWrap, float backStrength
) {
  if (sssStrength <= 0.001) return vec3(0.0);
  vec3 blurAlbedo = textureLod(albedoMap, uv, 2.5).rgb * baseTint;
  float ndl = max(dot(N, L), 0.0);
  float nlWrap = clamp((dot(N, L) + sssWrap) / (1.0 + sssWrap), 0.0, 1.0);
  float wrapDelta = max(0.0, nlWrap - ndl * 0.68);
  float backDot = clamp(dot(V, normalize(-L + N * 0.3)), 0.0, 1.0);
  float backTerm = pow(backDot, 3.0) * max(0.0, backStrength);
  return blurAlbedo * sssTint * (wrapDelta + backTerm) * sssStrength * sunColor;
}
`;

/** WebGPU WGSL — 与 GLSL 300 es 100% 同源的 pbr1 核心函数（GGX Aniso / CharlieD / ThinFilm / 3-Layer 4S）。 */
export const WGSL_FT_PBR1_CORE_SNIPPET = /* wgsl */ `
fn ftHsvToRgbWgsl(c: vec3<f32>) -> vec3<f32> {
  let K = vec4<f32>(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  let p = abs(fract(vec3<f32>(c.x) + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, vec3<f32>(0.0), vec3<f32>(1.0)), c.y);
}
fn ftThinFilmWgsl(invNv: f32, tfParams: vec4<f32>) -> vec3<f32> {
  return ftHsvToRgbWgsl(vec3<f32>(fract(invNv * tfParams.x + tfParams.y), clamp(tfParams.z, 0.0, 1.0), clamp(tfParams.w, 0.0, 1.0)));
}
fn ftGgxAnisoNoPiWgsl(th: f32, bh: f32, nh: f32, rT: f32, rB: f32) -> f32 {
  let a2 = rT * rB;
  let v = vec3<f32>(rB * th, rT * bh, a2 * nh);
  let s = dot(v, v);
  return clamp((a2 * a2 * a2) / max(s * s, 1e-5), 0.0, 64.0);
}
fn ftCharlieDWgsl(rough: f32, nh: f32) -> f32 {
  let invR = 1.0 / max(0.06, rough);
  let sin2h = max(1.0 - nh * nh, 0.0078125);
  return clamp((2.0 + invR) * pow(sin2h, invR * 0.5) / 6.2831853, 0.0, 64.0);
}
fn ftEval3Layer4SSkinWgsl(
  baseAlbedo: vec3<f32>, N: vec3<f32>, V: vec3<f32>, L: vec3<f32>,
  sunColor: vec3<f32>, sssTint: vec3<f32>, sssStrength: f32, sssWrap: f32, backStrength: f32
) -> vec3<f32> {
  if (sssStrength <= 0.001) { return vec3<f32>(0.0); }
  let ndl = max(dot(N, L), 0.0);
  let nlWrap = clamp((dot(N, L) + sssWrap) / (1.0 + sssWrap), 0.0, 1.0);
  let wrapDelta = max(0.0, nlWrap - ndl * 0.68);
  let backDot = clamp(dot(V, normalize(-L + N * 0.3)), 0.0, 1.0);
  let backTerm = pow(backDot, 3.0) * max(0.0, backStrength);
  return baseAlbedo * sssTint * (wrapDelta + backTerm) * sssStrength * sunColor;
}
`;

/** WebGPU WGSL 对等 FT_PBR 运行期核心片段（同源接入 SH16 + GGX Aniso + CharlieD + ThinFilm + 3层 4S，纳入 audit:shaders 原生编译门禁）。 */
export const WGSL_FT_PBR_RUNTIME_SHADER = /* wgsl */ `
struct FtPbrRuntimeParams {
  baseColor: vec4<f32>,
  sunDirAndTier: vec4<f32>,
  weatherAndSss: vec4<f32>,
  ditherAndFloor: vec4<f32>,
  shAndIblControl: vec4<f32>,
};
${WGSL_SH_EVAL_SNIPPET}
${WGSL_FT_PBR1_CORE_SNIPPET}
@group(0) @binding(0) var<uniform> uFtPbr: FtPbrRuntimeParams;
@group(0) @binding(1) var<uniform> uFtSh: FtShUniforms;

fn ftMinimalistCookTorranceWgsl(ndh: f32, ldh: f32, rough: f32) -> f32 {
  let r = max(0.045, rough); let a = r * r; let a2 = a * a;
  let d = ndh * ndh * (a2 - 1.0) + 1.00001;
  return clamp(a2 / ((d * d) * max(0.1, ldh * ldh) * (a * 4.0 + 2.0)), 0.0, 32.0);
}

@fragment
fn fs_main(@builtin(front_facing) isFront: bool, @location(0) worldNormal: vec3<f32>) -> @location(0) vec4<f32> {
  let nRaw = normalize(worldNormal);
  let N = select(-nRaw, nRaw, isFront);
  let L = normalize(uFtPbr.sunDirAndTier.xyz);
  let V = vec3<f32>(0.0, 0.35, 0.936);
  let H = normalize(V + L);
  let ndl = max(dot(N, L), 0.0); let ndv = max(dot(N, V), 1e-4);
  let ndh = max(dot(N, H), 0.0); let ldh = max(dot(L, H), 0.0);
  let wet = clamp(uFtPbr.weatherAndSss.x, 0.0, 1.0);
  let baseRough = mix(0.55, 0.20, wet);
  let dNdx = dpdx(N); let dNdy = dpdy(N);
  let rough = clamp(sqrt(baseRough * baseRough + clamp((dot(dNdx, dNdx) + dot(dNdy, dNdy)) * 0.5, 0.0, 0.18)), 0.045, 1.0);
  let metalness = clamp(uFtPbr.shAndIblControl.w, 0.0, 1.0);
  let refUp = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(N.y) < 0.99);
  let T = normalize(cross(refUp, N)); let B = cross(N, T);
  let tier = uFtPbr.sunDirAndTier.w;
  var spec = ftMinimalistCookTorranceWgsl(ndh, ldh, rough);
  if (tier > 1.5 && tier < 2.5) { spec = ftGgxAnisoNoPiWgsl(dot(T, H), dot(B, H), ndh, 0.28, 0.72) * 0.3183099; }
  else if (tier >= 2.5) { spec = ftCharlieDWgsl(rough, ndh); }
  let hemiGrad = mix(0.45, 1.0, N.y * 0.5 + 0.5);
  var shGi = vec3<f32>(0.12 * hemiGrad);
  if (uFtPbr.shAndIblControl.x > 0.5) { shGi = evaluateFtShEnvironment(N, uFtSh) * max(0.0, uFtPbr.shAndIblControl.y); }
  let ambient = (1.0 - metalness) * uFtPbr.baseColor.rgb * (shGi + vec3<f32>(max(0.0, uFtPbr.ditherAndFloor.z) * 0.35 * hemiGrad));
  var f0 = mix(vec3<f32>(0.04), uFtPbr.baseColor.rgb, metalness);
  if (uFtPbr.ditherAndFloor.w > 0.001) { f0 = mix(f0, (f0 + vec3<f32>(1.0)) * ftThinFilmWgsl(1.0 - ndv, vec4<f32>(1.5, 0.0, 0.85, 0.95)), clamp(uFtPbr.ditherAndFloor.w, 0.0, 1.0)); }
  let iblSpec = f0 * shGi * max(0.0, uFtPbr.shAndIblControl.z) * (1.0 - rough * 0.5);
  let sss = ftEval3Layer4SSkinWgsl(uFtPbr.baseColor.rgb, N, V, L, vec3<f32>(1.0, 0.95, 0.88), vec3<f32>(0.72, 0.35, 0.26), uFtPbr.weatherAndSss.z, 0.32, 0.55);
  let rgb = (1.0 - metalness) * uFtPbr.baseColor.rgb * (ndl * 0.85) + ambient + iblSpec + sss + f0 * (spec * 0.08 * ndl);
  return vec4<f32>(rgb, 1.0);
}
`;
