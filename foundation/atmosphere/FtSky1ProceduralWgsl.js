// FtSky1ProceduralWgsl.js — 搬运自 PowerLit/Sky1.shader + PowerShaderLib/Lib/SkyLib.hlsl 的主光联动物理云天内核（L0 · <=320L）。
// 核心契约：
//   1. 完整复刻 CalcSkyInOut / CalcGroundInOut 光学厚度积分 + Rayleigh 相位 + HenyeyGreenstein(g, cosTheta) 太阳/月亮圆盘与光晕；
//   2. 完整复刻 SkyLib CalcCloud / CalcCloud2 地平线透视加密流动云层（scaleRay = (0.032, 0.06) + 3D 连续噪声，零外部纹理 0-404）；
//   3. 严格服从场景主方向光（MainDirectionalLight）唯一权威：无主光或主光禁用时，主平行光强度严格归零（sunIntensity === 0），天空自动转入无太阳暗夜态！

export const FT_SKY_MODES = Object.freeze({ OFF: 'off', SKY1: 'sky1', SKY_LUT: 'sky_lut' });

export const FT_SKY1_PROCEDURAL_DEFAULTS = Object.freeze({
  atmosphereThickness: 0.95, exposure: 1.15, skyTint: Object.freeze([0.5, 0.5, 0.5]), groundColor: Object.freeze([0.369, 0.349, 0.341]),
  sunSizeRange: Object.freeze([0.988, 1.0]), moonSizeRange: Object.freeze([0.9985, 1.0]), cloudEnabled: true, cloudScale: 0.22,
  cloudSpeed: 0.018, cloudDistribution: Object.freeze([0.28, 0.66]), cloudIntensity: 1.05, cloudDir: Object.freeze([1.0, 0.35, 0.85]),
  cloudDisappearHeight: 0.04, cloudMaxColor: Object.freeze([1.0, 0.98, 0.95]), cloudMinColor: Object.freeze([0.08, 0.14, 0.36]),
});

const K_OUTER_R = 1.025, K_OUTER_R2 = K_OUTER_R * K_OUTER_R, K_INNER_R = 1.0, K_CAM_H = 0.0001;
const K_MIE = 0.0010, K_SUN_BRIGHT = 20.0, K_MAX_SCATTER = 50.0, K_HD_SUNDISK = 15.0;
const K_KM_ESUN = K_MIE * K_SUN_BRIGHT, K_KM_4PI = K_MIE * 4.0 * 3.14159265;
const K_SCALE = 1.0 / (K_OUTER_R - 1.0), K_SCALE_DEPTH = 0.25, K_SCALE_OVER_DEPTH = K_SCALE / K_SCALE_DEPTH;
const SKY_GROUND_THRESHOLD = 0.02;
const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
const fract = (x) => x - Math.floor(x);
const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

/** 规范化场景主方向光输入；无主光 / enabled===false / intensity<=0 时主平行光严格归零（active=false, intensity=0）。 */
export function normalizeMainDirectionalLight(mainLight) {
  if (!mainLight || typeof mainLight !== 'object' || mainLight.enabled === false) {
    return { active: false, direction: [0, -1, 0], color: [0, 0, 0], intensity: 0 };
  }
  const rawInt = Number(mainLight.intensity);
  const intensity = Number.isFinite(rawInt) ? Math.max(0, rawInt) : 3.1;
  if (intensity <= 1e-5) return { active: false, direction: [0, -1, 0], color: [0, 0, 0], intensity: 0 };
  const d = Array.isArray(mainLight.direction) ? mainLight.direction : [0.58, 0.72, 0.38];
  const len = Math.hypot(d[0] || 0, d[1] || 0, d[2] || 0) || 1;
  const c = Array.isArray(mainLight.color) ? mainLight.color : [1.0, 0.94, 0.84];
  return {
    active: true, direction: [(d[0] || 0) / len, (d[1] || 0) / len, (d[2] || 0) / len],
    color: [clamp(Number(c[0]) || 0, 0, 4), clamp(Number(c[1]) || 0, 0, 4), clamp(Number(c[2]) || 0, 0, 4)], intensity,
  };
}

export const chapmanScaleSky1Cpu = (inCos) => { const x = 1.0 - inCos; return 0.25 * Math.exp(-0.00287 + x * (0.459 + x * (3.83 + x * (-6.80 + x * 5.25)))); };
export const getRayleighPhaseSky1Cpu = (l, negRay) => { const c = l[0] * negRay[0] + l[1] * negRay[1] + l[2] * negRay[2]; return 0.75 + 0.75 * c * c; };
export const henyeyGreensteinSky1Cpu = (g, cosT) => (1.0 - g * g) / Math.pow(Math.max(1e-4, 1.0 + g * g - 2.0 * g * cosT), 1.5);

export function calcSky1SunAttenCpu(lightDir3, rayDir3, range2) {
  const rawDot = clamp(lightDir3[0] * rayDir3[0] + lightDir3[1] * rayDir3[1] + lightDir3[2] * rayDir3[2], 0, 1);
  const lr = smoothstep(range2[0], Math.max(range2[0] + 1e-4, range2[1]), rawDot);
  return lr <= 1e-5 ? 0.0 : henyeyGreensteinSky1Cpu(0.996, lr) * smoothstep(0.0, 0.05, lr);
}

const hash31Sky1 = (ix, iy, iz) => fract(Math.sin(ix * 127.1 + iy * 311.7 + iz * 74.7) * 43758.5453123);
function valueNoise3DSky1(px, py, pz) {
  const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
  const fx = px - ix, fy = py - iy, fz = pz - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  const n000 = hash31Sky1(ix, iy, iz), n100 = hash31Sky1(ix + 1, iy, iz), n010 = hash31Sky1(ix, iy + 1, iz), n110 = hash31Sky1(ix + 1, iy + 1, iz);
  const n001 = hash31Sky1(ix, iy, iz + 1), n101 = hash31Sky1(ix + 1, iy, iz + 1), n011 = hash31Sky1(ix, iy + 1, iz + 1), n111 = hash31Sky1(ix + 1, iy + 1, iz + 1);
  const nxy0 = (n000 + (n100 - n000) * ux) * (1 - uy) + (n010 + (n110 - n010) * ux) * uy;
  const nxy1 = (n001 + (n101 - n001) * ux) * (1 - uy) + (n011 + (n111 - n011) * ux) * uy;
  return nxy0 + (nxy1 - nxy0) * uz;
}
function sampleSky1Noise3DCpu(ux, uy, uz) {
  const n0 = valueNoise3DSky1(ux * 3.2, uy * 3.2, uz * 3.2);
  const n1 = valueNoise3DSky1(ux * 6.7 + 11.3, uy * 6.7 + 5.1, uz * 6.7 + 8.9);
  const n2 = valueNoise3DSky1(ux * 13.5 + 3.7, uy * 13.5 + 19.2, uz * 13.5 + 2.4);
  return [n0 * 0.58 + n1 * 0.28 + n2 * 0.14, n1, n2];
}

function calcSingleCloudLayerCpu(rayDir3, lightDir3, cfg, timeSec, scaleMul, sr0, sr1) {
  if (rayDir3[1] <= 0.0) return [0, 0, 0];
  const denom = sr0 + sr1 > 0 ? Math.max(rayDir3[1], sr0) + sr1 : 1.0;
  const lx = rayDir3[0] / denom, ly = rayDir3[1] / denom, lz = rayDir3[2] / denom;
  const sc = cfg.cloudScale * scaleMul, t = (Number(timeSec) || 0) * cfg.cloudSpeed;
  const nz = sampleSky1Noise3DCpu(lx * sc + cfg.cloudDir[0] * t, ly * sc + cfg.cloudDir[1] * t, lz * sc + cfg.cloudDir[2] * t);
  const upAtten = Math.max(0.06, lightDir3[1]);
  const noiseAtten = (1.0 - nz[1]) * 0.5 + (1.0 - nz[2]) * 1.0;
  let cloud = smoothstep(cfg.cloudDistribution[0], Math.max(cfg.cloudDistribution[0] + 0.02, cfg.cloudDistribution[1]), 1.0 - nz[0]) * cfg.cloudIntensity;
  cloud *= smoothstep(0.0, 0.22, rayDir3[1] - cfg.cloudDisappearHeight);
  cloud = clamp(cloud * noiseAtten * upAtten * cfg.exposure, 0, 1);
  return [0, 1, 2].map((i) => (cfg.cloudMinColor[i] + (cfg.cloudMaxColor[i] - cfg.cloudMinColor[i]) * cloud) * cloud);
}

/** Sky1.shader + SkyLib.hlsl CPU 同源逐视线求值器（主光禁用时无太阳盘且天空进入暗夜态）。 */
export function evaluatePowerSky1Cpu(rayDir3, mainLight, params = {}, timeSec = 0) {
  const cfg = { ...FT_SKY1_PROCEDURAL_DEFAULTS, ...params };
  const ml = normalizeMainDirectionalLight(mainLight);
  const rl = Math.hypot(rayDir3[0], rayDir3[1], rayDir3[2]) || 1;
  const eyeRay = [rayDir3[0] / rl, rayDir3[1] / rl, rayDir3[2] / rl];

  if (!ml.active) {
    const up = clamp(eyeRay[1], 0, 1);
    const nightSky = [0.008 * (1 - up * 0.5), 0.014 * (1 - up * 0.4), 0.032 * (1 - up * 0.25)];
    const moonAtten = eyeRay[1] > 0 ? calcSky1SunAttenCpu([0, -0.55, -0.835], [-eyeRay[0], -eyeRay[1], -eyeRay[2]], cfg.moonSizeRange) * 0.028 : 0;
    return [nightSky[0] + moonAtten * 0.75, nightSky[1] + moonAtten * 0.85, nightSky[2] + moonAtten];
  }

  const invWl = [0, 1, 2].map((i) => {
    const baseWl = [0.65, 0.57, 0.475][i];
    const tintG = Math.pow(clamp(cfg.skyTint[i], 0.01, 1.0), 1 / 2.2);
    const swl = (baseWl - 0.15) + 0.30 * (1.0 - tintG);
    return 1.0 / Math.pow(Math.max(0.1, swl), 4);
  });
  const kRayleigh = 0.0025 * Math.pow(Math.max(0, cfg.atmosphereThickness), 2.5);
  const kKrESun = kRayleigh * K_SUN_BRIGHT, kKr4PI = kRayleigh * 4.0 * 3.14159265;
  const camPos = [0, K_INNER_R + K_CAM_H, 0];
  let cIn = [0, 0, 0], cOut = [0, 0, 0], sunTrans = [0.85, 0.80, 0.72];

  if (eyeRay[1] >= 0) {
    const far = Math.sqrt(K_OUTER_R2 + eyeRay[1] * eyeRay[1] - 1.0) - eyeRay[1];
    const startDepth = Math.exp(K_SCALE_OVER_DEPTH * -K_CAM_H);
    const startOffset = startDepth * chapmanScaleSky1Cpu(eyeRay[1] * camPos[1]);
    const sampleLen = far * 0.5, scaledLen = sampleLen * K_SCALE;
    let sp = [eyeRay[0] * sampleLen * 0.5, camPos[1] + eyeRay[1] * sampleLen * 0.5, eyeRay[2] * sampleLen * 0.5];
    const front = [0, 0, 0];
    for (let s = 0; s < 2; s += 1) {
      const h = Math.hypot(sp[0], sp[1], sp[2]) || 1;
      const depth = Math.exp(K_SCALE_OVER_DEPTH * (K_INNER_R - h));
      const lAng = (ml.direction[0] * sp[0] + ml.direction[1] * sp[1] + ml.direction[2] * sp[2]) / h;
      const cAng = (eyeRay[0] * sp[0] + eyeRay[1] * sp[1] + eyeRay[2] * sp[2]) / h;
      const scatter = clamp(startOffset + depth * (chapmanScaleSky1Cpu(lAng) - chapmanScaleSky1Cpu(cAng)), 0, K_MAX_SCATTER);
      sunTrans = [0, 1, 2].map((i) => Math.exp(-scatter * (invWl[i] * kKr4PI + K_KM_4PI)));
      for (let i = 0; i < 3; i += 1) front[i] += sunTrans[i] * depth * scaledLen;
      sp = [sp[0] + eyeRay[0] * sampleLen, sp[1] + eyeRay[1] * sampleLen, sp[2] + eyeRay[2] * sampleLen];
    }
    cIn = [0, 1, 2].map((i) => front[i] * invWl[i] * kKrESun);
    cOut = [0, 1, 2].map((i) => front[i] * K_KM_ESUN);
  } else {
    const far = -K_CAM_H / Math.min(-0.001, eyeRay[1]);
    const pos = [eyeRay[0] * far, camPos[1] + eyeRay[1] * far, eyeRay[2] * far];
    const pLen = Math.hypot(pos[0], pos[1], pos[2]) || 1;
    const depth0 = Math.exp(-K_CAM_H / K_SCALE_DEPTH);
    const camScale = chapmanScaleSky1Cpu((-eyeRay[0] * pos[0] - eyeRay[1] * pos[1] - eyeRay[2] * pos[2]) / pLen);
    const lightScale = chapmanScaleSky1Cpu((ml.direction[0] * pos[0] + ml.direction[1] * pos[1] + ml.direction[2] * pos[2]) / pLen);
    const sampleLen = far * 0.5, scaledLen = sampleLen * K_SCALE;
    let sp = [eyeRay[0] * sampleLen * 0.5, camPos[1] + eyeRay[1] * sampleLen * 0.5, eyeRay[2] * sampleLen * 0.5];
    const front = [0, 0, 0];
    let att = [0, 0, 0];
    for (let s = 0; s < 2; s += 1) {
      const h = Math.hypot(sp[0], sp[1], sp[2]) || 1;
      const depth = Math.exp(K_SCALE_OVER_DEPTH * (K_INNER_R - h));
      const scatter = clamp(depth * (lightScale + camScale) - depth0 * camScale, 0, K_MAX_SCATTER);
      att = [0, 1, 2].map((i) => Math.exp(-scatter * (invWl[i] * kKr4PI + K_KM_4PI)));
      for (let i = 0; i < 3; i += 1) front[i] += att[i] * depth * scaledLen;
      sp = [sp[0] + eyeRay[0] * sampleLen, sp[1] + eyeRay[1] * sampleLen, sp[2] + eyeRay[2] * sampleLen];
    }
    cIn = [0, 1, 2].map((i) => front[i] * (invWl[i] * kKrESun + K_KM_ESUN));
    cOut = [0, 1, 2].map((i) => clamp(att[i], 0, 1));
  }

  const lightScaleMul = clamp(ml.intensity / 3.1, 0.08, 2.2);
  const expEff = cfg.exposure * lightScaleMul;
  const rPhase = getRayleighPhaseSky1Cpu(ml.direction, [-eyeRay[0], -eyeRay[1], -eyeRay[2]]);
  const groundCol = [0, 1, 2].map((i) => expEff * (cIn[i] + cfg.groundColor[i] * cOut[i]));
  const skyCol = [0, 1, 2].map((i) => expEff * cIn[i] * rPhase);
  const lcLen = clamp(Math.hypot(ml.color[0], ml.color[1], ml.color[2]), 0.25, 2.0);
  const sunCol = [0, 1, 2].map((i) => 0.42 * clamp(sunTrans[i], 0, 1) * (ml.color[i] / lcLen) * lightScaleMul);

  const yBlend = clamp(eyeRay[1] / SKY_GROUND_THRESHOLD, 0, 1);
  const col = [0, 1, 2].map((i) => groundCol[i] + (skyCol[i] - groundCol[i]) * yBlend);
  if (eyeRay[1] > 0) {
    const sAtt = calcSky1SunAttenCpu(ml.direction, eyeRay, cfg.sunSizeRange);
    const mAtt = calcSky1SunAttenCpu(ml.direction, [-eyeRay[0], -eyeRay[1], -eyeRay[2]], cfg.moonSizeRange) * 0.048;
    for (let i = 0; i < 3; i += 1) col[i] += sunCol[i] * sAtt + mAtt * [0.75, 0.85, 1.0][i];
    if (cfg.cloudEnabled) {
      const litMax = [0, 1, 2].map((i) => cfg.cloudMaxColor[i] * (0.35 + 0.65 * clamp(ml.color[i], 0.2, 1.4)));
      const cCfg = { ...cfg, cloudMaxColor: litMax };
      const c1 = calcSingleCloudLayerCpu(eyeRay, ml.direction, cCfg, timeSec, 2.0, 0.0, 0.0);
      const c2 = calcSingleCloudLayerCpu(eyeRay, ml.direction, cCfg, timeSec, 1.0, 0.032, 0.06);
      for (let i = 0; i < 3; i += 1) col[i] += (c1[i] + c2[i]) * 0.5 * lightScaleMul;
    }
  }
  return [clamp(col[0], 0, 64), clamp(col[1], 0, 64), clamp(col[2], 0, 64)];
}

/** 由主方向光与 Sky1 实时提取环境色与 SH9（无主光时 sunIntensity === 0，绝不虚构平行光！）。 */
export function deriveSky1EnvironmentFromMainLight(mainLight, params = {}) {
  const ml = normalizeMainDirectionalLight(mainLight);
  const skyZenith = evaluatePowerSky1Cpu([0, 1, 0], mainLight, { ...params, cloudEnabled: false }, 0).map((v) => clamp(v, 0.005, 1.5));
  const hDir = ml.active ? [ml.direction[0], 0.04, ml.direction[2]] : [0, 0.04, 1];
  const horizon = evaluatePowerSky1Cpu(hDir, mainLight, { ...params, cloudEnabled: false }, 0).map((v) => clamp(v, 0.008, 1.5));
  const dayFactor = ml.active ? clamp((ml.direction[1] + 0.08) / 0.35, 0, 1) : 0;
  const groundBounce = [0, 1, 2].map((i) => horizon[i] * (0.18 + 0.25 * dayFactor));
  const sh9 = new Float32Array(36);
  for (let c = 0; c < 3; c += 1) {
    sh9[c] = skyZenith[c] * 0.45 + horizon[c] * 0.35 + groundBounce[c] * 0.20;
    sh9[4 + c] = (skyZenith[c] - groundBounce[c]) * 0.38;
    sh9[8 + c] = ml.color[c] * ml.direction[2] * 0.14 * dayFactor;
    sh9[12 + c] = ml.color[c] * ml.direction[0] * 0.14 * dayFactor;
  }
  return { mainLightEnabled: ml.active, sunDir: ml.direction, sunColor: ml.color, sunIntensity: ml.intensity, skyZenith, horizon, groundBounce, dayFactor, sh9 };
}

/** 生成 WGSL 版 PowerLit Sky1 + SkyLib CalcCloud2 函数库（零外部纹理依赖，0 Storage Buffer）。 */
export function buildFtSky1ProceduralWgsl() {
  return /* wgsl */ `
fn sky1ChapmanScale(inCos : f32) -> f32 { let x = 1.0 - inCos; return 0.25 * exp(-0.00287 + x * (0.459 + x * (3.83 + x * (-6.80 + x * 5.25)))); }
fn sky1HenyeyGreenstein(g : f32, cosT : f32) -> f32 { let g2 = g * g; return (1.0 - g2) / pow(max(1e-4, 1.0 + g2 - 2.0 * g * cosT), 1.5); }
fn sky1CalcSunAtten(lightDir : vec3<f32>, ray : vec3<f32>, range : vec2<f32>) -> f32 {
  let rawDot = clamp(dot(lightDir, ray), 0.0, 1.0);
  let lr = smoothstep(range.x, max(range.x + 1e-4, range.y), rawDot);
  if (lr <= 1e-5) { return 0.0; }
  return sky1HenyeyGreenstein(0.996, lr) * smoothstep(0.0, 0.05, lr);
}
fn sky1Hash31(p : vec3<f32>) -> f32 { return fract(sin(dot(p, vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453); }
fn sky1ValNoise3(p : vec3<f32>) -> f32 {
  let i = floor(p); let f = p - i; let u = f * f * (3.0 - 2.0 * f);
  let n000 = sky1Hash31(i); let n100 = sky1Hash31(i + vec3<f32>(1.0, 0.0, 0.0));
  let n010 = sky1Hash31(i + vec3<f32>(0.0, 1.0, 0.0)); let n110 = sky1Hash31(i + vec3<f32>(1.0, 1.0, 0.0));
  let n001 = sky1Hash31(i + vec3<f32>(0.0, 0.0, 1.0)); let n101 = sky1Hash31(i + vec3<f32>(1.0, 0.0, 1.0));
  let n011 = sky1Hash31(i + vec3<f32>(0.0, 1.0, 1.0)); let n111 = sky1Hash31(i + vec3<f32>(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y), mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}
fn sky1SampleNoise3(p : vec3<f32>) -> vec3<f32> {
  let n0 = sky1ValNoise3(p * 3.2);
  let n1 = sky1ValNoise3(p * 6.7 + vec3<f32>(11.3, 5.1, 8.9));
  let n2 = sky1ValNoise3(p * 13.5 + vec3<f32>(3.7, 19.2, 2.4));
  return vec3<f32>(n0 * 0.58 + n1 * 0.28 + n2 * 0.14, n1, n2);
}
fn sky1CalcCloudLayer(
  ray : vec3<f32>, lightDir : vec3<f32>, scale : f32, speed : f32, distRange : vec2<f32>,
  cloudInt : f32, disappearH : f32, maxCol : vec3<f32>, minCol : vec3<f32>, exposure : f32, timeSec : f32, scaleRay : vec2<f32>
) -> vec3<f32> {
  if (ray.y <= 0.0) { return vec3<f32>(0.0); }
  let denom = select(1.0, max(ray.y, scaleRay.x) + scaleRay.y, (scaleRay.x + scaleRay.y) > 0.0);
  let lp = ray / denom;
  let nz = sky1SampleNoise3(lp * scale + vec3<f32>(1.0, 0.35, 0.85) * (timeSec * speed));
  let upAtten = max(0.06, lightDir.y);
  let noiseAtten = dot(vec3<f32>(1.0) - nz, vec3<f32>(0.0, 0.5, 1.0));
  var c = smoothstep(distRange.x, max(distRange.x + 0.02, distRange.y), 1.0 - nz.x) * cloudInt;
  c = clamp(c * smoothstep(0.0, 0.22, ray.y - disappearH) * noiseAtten * upAtten * exposure, 0.0, 1.0);
  return mix(minCol, maxCol, c) * c;
}
fn ftEvalPowerSky1(
  rayDir : vec3<f32>, lightDirAndInt : vec4<f32>, lightColAndActive : vec4<f32>,
  skyMainParams : vec4<f32>,   // x=thickness, y=exposure, z=sunSizeMin, w=moonSizeMin
  cloudParamsA : vec4<f32>,    // x=cloudOn(0/1), y=scale, z=speed, w=cloudIntensity
  cloudParamsB : vec4<f32>,    // x=distMin, y=distMax, z=disappearH, w=timeSec
  skyTint : vec3<f32>, groundColor : vec3<f32>
) -> vec3<f32> {
  let ray = normalize(rayDir);
  if (lightColAndActive.w < 0.5 || lightDirAndInt.w <= 1e-5) {
    let up = clamp(ray.y, 0.0, 1.0);
    let night = vec3<f32>(0.008 * (1.0 - up * 0.5), 0.014 * (1.0 - up * 0.4), 0.032 * (1.0 - up * 0.25));
    let mAtt = select(0.0, sky1CalcSunAtten(vec3<f32>(0.0, -0.55, -0.835), -ray, vec2<f32>(skyMainParams.w, 1.0)) * 0.028, ray.y > 0.0);
    return night + vec3<f32>(0.75, 0.85, 1.0) * mAtt;
  }
  let lightDir = normalize(lightDirAndInt.xyz);
  let tintG = pow(clamp(skyTint, vec3<f32>(0.01), vec3<f32>(1.0)), vec3<f32>(1.0 / 2.2));
  let swl = (vec3<f32>(0.65, 0.57, 0.475) - vec3<f32>(0.15)) + vec3<f32>(0.30) * (vec3<f32>(1.0) - tintG);
  let invWl = vec3<f32>(1.0) / pow(max(swl, vec3<f32>(0.1)), vec3<f32>(4.0));
  let kRayleigh = 0.0025 * pow(max(0.0, skyMainParams.x), 2.5);
  let kKrESun = kRayleigh * 20.0; let kKr4PI = kRayleigh * 12.5663706;
  let kKmESun = 0.02; let kKm4PI = 0.01256637;
  let camPos = vec3<f32>(0.0, 1.0001, 0.0);
  var cIn = vec3<f32>(0.0); var cOut = vec3<f32>(0.0); var sunTrans = vec3<f32>(0.85, 0.80, 0.72);
  if (ray.y >= 0.0) {
    let far = sqrt(1.050625 + ray.y * ray.y - 1.0) - ray.y;
    let startOffset = exp(-0.016) * sky1ChapmanScale(ray.y * camPos.y);
    let sLen = far * 0.5; let scLen = sLen * 40.0;
    var sp = camPos + ray * (sLen * 0.5); var front = vec3<f32>(0.0);
    for (var s : i32 = 0; s < 2; s = s + 1) {
      let h = max(1e-4, length(sp));
      let depth = exp(160.0 * (1.0 - h));
      let sc = clamp(startOffset + depth * (sky1ChapmanScale(dot(lightDir, sp) / h) - sky1ChapmanScale(dot(ray, sp) / h)), 0.0, 50.0);
      sunTrans = exp(-sc * (invWl * kKr4PI + vec3<f32>(kKm4PI)));
      front += sunTrans * depth * scLen;
      sp += ray * sLen;
    }
    cIn = front * invWl * kKrESun; cOut = front * kKmESun;
  } else {
    let far = -0.0001 / min(-0.001, ray.y);
    let pos = camPos + ray * far; let pLen = max(1e-4, length(pos));
    let camSc = sky1ChapmanScale(dot(-ray, pos) / pLen);
    let lSc = sky1ChapmanScale(dot(lightDir, pos) / pLen);
    let sLen = far * 0.5; let scLen = sLen * 40.0;
    var sp = camPos + ray * (sLen * 0.5); var front = vec3<f32>(0.0); var att = vec3<f32>(0.0);
    for (var s : i32 = 0; s < 2; s = s + 1) {
      let h = max(1e-4, length(sp));
      let depth = exp(160.0 * (1.0 - h));
      let sc = clamp(depth * (lSc + camSc) - exp(-0.0004) * camSc, 0.0, 50.0);
      att = exp(-sc * (invWl * kKr4PI + vec3<f32>(kKm4PI)));
      front += att * depth * scLen;
      sp += ray * sLen;
    }
    cIn = front * (invWl * kKrESun + vec3<f32>(kKmESun)); cOut = clamp(att, vec3<f32>(0.0), vec3<f32>(1.0));
  }
  let lMul = clamp(lightDirAndInt.w / 3.1, 0.08, 2.2);
  let expEff = skyMainParams.y * lMul;
  let eyeCos = dot(lightDir, -ray);
  let rPhase = 0.75 + 0.75 * eyeCos * eyeCos;
  let gCol = expEff * (cIn + groundColor * cOut);
  let sCol = expEff * cIn * rPhase;
  let lcLen = clamp(length(lightColAndActive.xyz), 0.25, 2.0);
  let sunCol = 0.42 * clamp(sunTrans, vec3<f32>(0.0), vec3<f32>(1.0)) * (lightColAndActive.xyz / lcLen) * lMul;
  var col = mix(gCol, sCol, clamp(ray.y / 0.02, 0.0, 1.0));
  if (ray.y > 0.0) {
    col += sunCol * sky1CalcSunAtten(lightDir, ray, vec2<f32>(skyMainParams.z, 1.0))
         + vec3<f32>(0.75, 0.85, 1.0) * (sky1CalcSunAtten(lightDir, -ray, vec2<f32>(skyMainParams.w, 1.0)) * 0.048);
    if (cloudParamsA.x > 0.5) {
      let maxC = vec3<f32>(1.0, 0.98, 0.95) * (vec3<f32>(0.35) + vec3<f32>(0.65) * clamp(lightColAndActive.xyz, vec3<f32>(0.2), vec3<f32>(1.4)));
      let minC = vec3<f32>(0.08, 0.14, 0.36);
      let dR = vec2<f32>(cloudParamsB.x, cloudParamsB.y);
      let c1 = sky1CalcCloudLayer(ray, lightDir, cloudParamsA.y * 2.0, cloudParamsA.z, dR, cloudParamsA.w, cloudParamsB.z, maxC, minC, skyMainParams.y, cloudParamsB.w, vec2<f32>(0.0));
      let c2 = sky1CalcCloudLayer(ray, lightDir, cloudParamsA.y, cloudParamsA.z, dR, cloudParamsA.w, cloudParamsB.z, maxC, minC, skyMainParams.y, cloudParamsB.w, vec2<f32>(0.032, 0.06));
      col += (c1 + c2) * (0.5 * lMul);
    }
  }
  return clamp(col, vec3<f32>(0.0), vec3<f32>(64.0));
}
`;
}

export const WGSL_FT_SKY1_PROCEDURAL_SNIPPET = buildFtSky1ProceduralWgsl();
