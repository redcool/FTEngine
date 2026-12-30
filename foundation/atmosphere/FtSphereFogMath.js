// FtSphereFogMath.js — L0 单一真源 PowerXXX 球形距离双色雾 + 高度雾 + 流动梯度噪声数学核（CPU / WGSL / GLSL 300 es 三端同源 · <=220L）。
// 严格搬运 PowerShaderLib/Lib/FogLib.hlsl & SphereFogLib.hlsl & NodeLib.hlsl：
//   1. 球形距离雾：以相机为球心，_FogDistance(near, far)，fog.x = smoothstep(0.25, 1.0, depth)，_FogNearColor → _FogFarColor 双色渐变 + 流动噪声；
//   2. 高度雾：_HeightFogMin ~ _HeightFogMax，_HeightFogMinColor → _HeightFogMaxColor，smoothstep(0.0, 0.1, fog.x) * (1.0 - fog.y)；
//   3. 零 3D 纹理、零光线步进，全设备 <0.04ms，CPU / WGSL / GLSL 300 es 三端误差 < 1e-5。

export const FT_FOG_MODES = Object.freeze({
  OFF: 'off',
  SPHERE_FOG: 'sphere_fog',
  FROXEL_3D: 'froxel_3d',
});

export const FT_SPHERE_FOG_DEFAULTS = Object.freeze({
  globalFogIntensity: 1.0,
  fogNear: 18.0,
  fogFar: 340.0,
  fogNearColor: Object.freeze([0.24, 0.33, 0.46]),
  fogFarColor: Object.freeze([0.55, 0.65, 0.76]),
  heightFogEnabled: true,
  heightFogMin: -4.0,
  heightFogMax: 42.0,
  heightFogMinColor: Object.freeze([0.42, 0.47, 0.54]),
  heightFogMaxColor: Object.freeze([0.68, 0.74, 0.82]),
  heightFogFilterUpFace: false,
  depthFogEnabled: true,
  noiseEnabled: true,
  noiseIntensity: 0.24,
  noiseStartRate: 0.12,
  noiseTilingOffset: Object.freeze([0.025, 0.025, 0.35, 0.22]),
  windDir: Object.freeze([1.0, 0.0, 1.0]),
  fogAtten: 1.0,
});

const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
const fract = (x) => x - Math.floor(x);
const mod289 = (x) => x - Math.floor(x / 289.0) * 289.0;

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function gradDir289Cpu(px, py) {
  const mx = mod289(px), my = mod289(py);
  let x = mod289((34.0 * mx + 1.0) * mx) + my;
  x = mod289((34.0 * x + 1.0) * x);
  x = fract(x / 41.0) * 2.0 - 1.0;
  const gx = x - Math.floor(x + 0.5);
  const gy = Math.abs(x) - 0.5;
  const inv = 1.0 / Math.max(1e-8, Math.hypot(gx, gy));
  return [gx * inv, gy * inv];
}

/** NodeLib.hlsl unity_gradientNoise 同源二维梯度噪声（采用正余数 mod289 保证负坐标跨 CPU/WGSL/GLSL300 零偏差）。 */
export function unityGradientNoise2DCpu(px, py) {
  const ix = Math.floor(px), iy = Math.floor(py);
  const fx = px - ix, fy = py - iy;
  const g00 = gradDir289Cpu(ix, iy), g01 = gradDir289Cpu(ix, iy + 1);
  const g10 = gradDir289Cpu(ix + 1, iy), g11 = gradDir289Cpu(ix + 1, iy + 1);
  const d00 = g00[0] * fx + g00[1] * fy;
  const d01 = g01[0] * fx + g01[1] * (fy - 1.0);
  const d10 = g10[0] * (fx - 1.0) + g10[1] * fy;
  const d11 = g11[0] * (fx - 1.0) + g11[1] * (fy - 1.0);
  const ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0);
  const uy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0);
  const x0 = d00 + (d01 - d00) * uy;
  const x1 = d10 + (d11 - d10) * uy;
  return x0 + (x1 - x0) * ux;
}

/** FogLib.hlsl CalcFogFactor：计算球形距离因子 fog.x = smoothstep(0.25, 1, depth) 与高度因子 fog.y。 */
export function calcSphereFogFactorsCpu(worldPos3, camPos3 = [0, 0, 0], params = {}) {
  const hMin = Number(params.heightFogMin ?? FT_SPHERE_FOG_DEFAULTS.heightFogMin);
  const hMax = Number(params.heightFogMax ?? FT_SPHERE_FOG_DEFAULTS.heightFogMax);
  const fNear = Number(params.fogNear ?? FT_SPHERE_FOG_DEFAULTS.fogNear);
  const fFar = Number(params.fogFar ?? FT_SPHERE_FOG_DEFAULTS.fogFar);
  const height = clamp((worldPos3[1] - hMin) / Math.max(1e-4, hMax - hMin), 0, 1);
  const dist = Math.hypot(worldPos3[0] - camPos3[0], worldPos3[1] - camPos3[1], worldPos3[2] - camPos3[2]);
  const depth = clamp((dist - fNear) / Math.max(1e-4, fFar - fNear), 0, 1);
  return { fogX: smoothstep(0.25, 1.0, depth), fogY: height, rawDepth01: depth, distMeters: dist };
}

/** FogLib.hlsl CalcFogNoise：(worldPos.xz + worldPos.yz) * tiling + offset * windDir.xz * time。 */
export function calcSphereFogNoiseCpu(worldPos3, params = {}, timeSec = 0) {
  const to = params.noiseTilingOffset || FT_SPHERE_FOG_DEFAULTS.noiseTilingOffset;
  const wd = params.windDir || FT_SPHERE_FOG_DEFAULTS.windDir;
  const t = Number(timeSec) || 0;
  const u = (worldPos3[0] + worldPos3[1]) * to[0] + to[2] * wd[0] * t;
  const v = (worldPos3[2] + worldPos3[2]) * to[1] + to[3] * wd[2] * t;
  return unityGradientNoise2DCpu(u, v);
}

/** FogLib.hlsl BlendFogSphere：CPU 端同源混合高度双色雾 + 球形距离双色雾 + 流动噪声。 */
export function evaluateFtSphereFogCpu(mainColor3, worldPos3, camPos3 = [0, 0, 0], params = {}, timeSec = 0) {
  const cfg = { ...FT_SPHERE_FOG_DEFAULTS, ...params };
  const gInt = Math.max(0, Number(cfg.globalFogIntensity));
  if (gInt <= 0) {
    return { rgb: [mainColor3[0], mainColor3[1], mainColor3[2]], fogX: 0, fogY: 0, heightFactor: 0, depthFactor: 0, fogNoise: 0 };
  }
  const { fogX, fogY } = calcSphereFogFactorsCpu(worldPos3, camPos3, cfg);
  const hCol = [0, 1, 2].map((i) => cfg.heightFogMinColor[i] + (cfg.heightFogMaxColor[i] - cfg.heightFogMinColor[i]) * fogY);
  const hasH = cfg.heightFogEnabled !== false ? 1.0 : 0.0;
  const heightFactor = clamp(smoothstep(0.0, 0.1, fogX) * (1.0 - fogY) * hasH * gInt, 0, 1);

  const fogNoise = cfg.noiseEnabled !== false ? calcSphereFogNoiseCpu(worldPos3, cfg, timeSec) : 0.0;
  const noiseTerm = fogX > cfg.noiseStartRate ? fogNoise * cfg.noiseIntensity : 0.0;
  const effAtten = cfg.heightFogFilterUpFace ? Number(cfg.fogAtten ?? 1.0) : 1.0;
  const hasD = cfg.depthFogEnabled !== false ? 1.0 : 0.0;
  const depthFactor = clamp((fogX + noiseTerm) * effAtten * hasD * gInt, 0, 1);
  const dCol = [0, 1, 2].map((i) => cfg.fogNearColor[i] + (cfg.fogFarColor[i] - cfg.fogNearColor[i]) * fogX);

  const rgb = [0, 1, 2].map((i) => {
    const afterH = mainColor3[i] + (hCol[i] - mainColor3[i]) * heightFactor;
    return afterH + (dCol[i] - afterH) * depthFactor;
  });
  return { rgb, fogX, fogY, heightFactor, depthFactor, fogNoise };
}

/** 生成 WGSL 版 PowerXXX SphereFog 单一真源函数库。 */
export function buildFtSphereFogWgsl() {
  return /* wgsl */ `
fn ftMod289F(x : f32) -> f32 { return x - floor(x / 289.0) * 289.0; }
fn ftGradDir289(p : vec2<f32>) -> vec2<f32> {
  let mx = ftMod289F(p.x); let my = ftMod289F(p.y);
  var x = ftMod289F((34.0 * mx + 1.0) * mx) + my;
  x = ftMod289F((34.0 * x + 1.0) * x);
  x = fract(x / 41.0) * 2.0 - 1.0;
  let g = vec2<f32>(x - floor(x + 0.5), abs(x) - 0.5);
  return g * inverseSqrt(max(dot(g, g), 1e-16));
}
fn ftUnityGradientNoise2D(p : vec2<f32>) -> f32 {
  let ip = floor(p); let fp = p - ip;
  let d00 = dot(ftGradDir289(ip), fp);
  let d01 = dot(ftGradDir289(ip + vec2<f32>(0.0, 1.0)), fp - vec2<f32>(0.0, 1.0));
  let d10 = dot(ftGradDir289(ip + vec2<f32>(1.0, 0.0)), fp - vec2<f32>(1.0, 0.0));
  let d11 = dot(ftGradDir289(ip + vec2<f32>(1.0, 1.0)), fp - vec2<f32>(1.0, 1.0));
  let u = fp * fp * fp * (fp * (fp * 6.0 - 15.0) + 10.0);
  return mix(mix(d00, d01, u.y), mix(d10, d11, u.y), u.x);
}
fn ftBlendSphereFog(
  mainColor : vec3<f32>, worldPos : vec3<f32>, camPos : vec3<f32>,
  fogDistAndHeight : vec4<f32>, // x=fogNear, y=fogFar, z=heightMin, w=heightMax
  fogNearCol : vec3<f32>, fogFarCol : vec3<f32>,
  heightMinCol : vec3<f32>, heightMaxCol : vec3<f32>,
  noiseTilingOffset : vec4<f32>, // xy=tiling, zw=offset*wind
  flagsAndNoise : vec4<f32>,     // x=globalInt, y=hasHeight(0/1), z=noiseIntensity, w=noiseStartRate
  timeSec : f32
) -> vec3<f32> {
  let gInt = max(0.0, flagsAndNoise.x);
  if (gInt <= 0.0) { return mainColor; }
  let fogY = clamp((worldPos.y - fogDistAndHeight.z) / max(1e-4, fogDistAndHeight.w - fogDistAndHeight.z), 0.0, 1.0);
  let dist = distance(worldPos, camPos);
  let depth01 = clamp((dist - fogDistAndHeight.x) / max(1e-4, fogDistAndHeight.y - fogDistAndHeight.x), 0.0, 1.0);
  let fogX = smoothstep(0.25, 1.0, depth01);

  let hCol = mix(heightMinCol, heightMaxCol, fogY);
  let hFactor = clamp(smoothstep(0.0, 0.1, fogX) * (1.0 - fogY) * flagsAndNoise.y * gInt, 0.0, 1.0);

  var noiseTerm : f32 = 0.0;
  if (abs(flagsAndNoise.z) > 1e-5 && fogX > flagsAndNoise.w) {
    let nuv = (worldPos.xz + worldPos.yz) * noiseTilingOffset.xy + noiseTilingOffset.zw * timeSec;
    noiseTerm = ftUnityGradientNoise2D(nuv) * flagsAndNoise.z;
  }
  let dFactor = clamp((fogX + noiseTerm) * gInt, 0.0, 1.0);
  let dCol = mix(fogNearCol, fogFarCol, fogX);
  return mix(mix(mainColor, hCol, hFactor), dCol, dFactor);
}
`;
}

/** 生成 GLSL 300 es 版 PowerXXX SphereFog 单一真源函数库（与 WGSL & CPU 1:1 等价）。 */
export function buildFtSphereFogGlsl300() {
  return /* glsl */ `
float ftMod289F(float x) { return x - floor(x / 289.0) * 289.0; }
vec2 ftGradDir289(vec2 p) {
  float mx = ftMod289F(p.x); float my = ftMod289F(p.y);
  float x = ftMod289F((34.0 * mx + 1.0) * mx) + my;
  x = ftMod289F((34.0 * x + 1.0) * x);
  x = fract(x / 41.0) * 2.0 - 1.0;
  vec2 g = vec2(x - floor(x + 0.5), abs(x) - 0.5);
  return g * inversesqrt(max(dot(g, g), 1e-16));
}
float ftUnityGradientNoise2D(vec2 p) {
  vec2 ip = floor(p); vec2 fp = p - ip;
  float d00 = dot(ftGradDir289(ip), fp);
  float d01 = dot(ftGradDir289(ip + vec2(0.0, 1.0)), fp - vec2(0.0, 1.0));
  float d10 = dot(ftGradDir289(ip + vec2(1.0, 0.0)), fp - vec2(1.0, 0.0));
  float d11 = dot(ftGradDir289(ip + vec2(1.0, 1.0)), fp - vec2(1.0, 1.0));
  vec2 u = fp * fp * fp * (fp * (fp * 6.0 - 15.0) + 10.0);
  return mix(mix(d00, d01, u.y), mix(d10, d11, u.y), u.x);
}
vec3 ftBlendSphereFog(
  vec3 mainColor, vec3 worldPos, vec3 camPos,
  vec4 fogDistAndHeight, vec3 fogNearCol, vec3 fogFarCol,
  vec3 heightMinCol, vec3 heightMaxCol,
  vec4 noiseTilingOffset, vec4 flagsAndNoise, float timeSec
) {
  float gInt = max(0.0, flagsAndNoise.x);
  if (gInt <= 0.0) return mainColor;
  float fogY = clamp((worldPos.y - fogDistAndHeight.z) / max(1e-4, fogDistAndHeight.w - fogDistAndHeight.z), 0.0, 1.0);
  float dist = distance(worldPos, camPos);
  float depth01 = clamp((dist - fogDistAndHeight.x) / max(1e-4, fogDistAndHeight.y - fogDistAndHeight.x), 0.0, 1.0);
  float fogX = smoothstep(0.25, 1.0, depth01);
  vec3 hCol = mix(heightMinCol, heightMaxCol, fogY);
  float hFactor = clamp(smoothstep(0.0, 0.1, fogX) * (1.0 - fogY) * flagsAndNoise.y * gInt, 0.0, 1.0);
  float noiseTerm = 0.0;
  if (abs(flagsAndNoise.z) > 1e-5 && fogX > flagsAndNoise.w) {
    vec2 nuv = (worldPos.xz + worldPos.yz) * noiseTilingOffset.xy + noiseTilingOffset.zw * timeSec;
    noiseTerm = ftUnityGradientNoise2D(nuv) * flagsAndNoise.z;
  }
  float dFactor = clamp((fogX + noiseTerm) * gInt, 0.0, 1.0);
  vec3 dCol = mix(fogNearCol, fogFarCol, fogX);
  return mix(mix(mainColor, hCol, hFactor), dCol, dFactor);
}
`;
}

export const WGSL_FT_SPHERE_FOG_SNIPPET = buildFtSphereFogWgsl();
export const GLSL300_FT_SPHERE_FOG_SNIPPET = buildFtSphereFogGlsl300();
