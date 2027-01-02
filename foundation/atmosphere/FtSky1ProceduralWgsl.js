// FtSky1ProceduralWgsl.js — 搬运自 PowerLit/Sky1.shader + PowerShaderLib/Lib/SkyLib.hlsl 并对齐 FtSky1CloudDome 双层积云/卷云的主光联动天空核（L0 · <=320L）。
// 核心契约：
//   1. 完整复刻 CalcSkyInOut 光学厚度积分 + Rayleigh 相位 + HenyeyGreenstein(g, cosTheta) 太阳/月亮圆盘，叠加深钴蓝日间渐变；
//   2. 复用 FtSky1DualCloudHelper 球壳透视双层积云(Cumulus)+高空卷云(Cirrus)+太阳单步自阴影银边，零外部纹理 0-404；
//   3. 严格服从场景主方向光（MainDirectionalLight）唯一权威：无主光或主光禁用时，主平行光强度严格归零（sunIntensity === 0），天空自动转入无太阳暗夜态！

import { evaluateSky1DualLayerCloudsCpu, buildSky1DualLayerCloudsWgsl } from './FtSky1DualCloudHelper.js';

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
  // 统一沿上半球地平线钳位方向积分，彻底消灭 ray.y < 0 处 far=-0.0001/ray.y 与 exp(160*(1-h)) 爆炸引发的 360° 地平线纯白激光线
  const ryPos = Math.max(0, eyeRay[1]);
  const il = Math.hypot(eyeRay[0], ryPos, eyeRay[2]) || 1;
  const intRay = [eyeRay[0] / il, ryPos / il, eyeRay[2] / il];
  const far = Math.sqrt(K_OUTER_R2 + intRay[1] * intRay[1] - 1.0) - intRay[1];
  const startDepth = Math.exp(K_SCALE_OVER_DEPTH * -K_CAM_H);
  const startOffset = startDepth * chapmanScaleSky1Cpu(intRay[1] * camPos[1]);
  const sampleLen = far * 0.5, scaledLen = sampleLen * K_SCALE;
  let sp = [intRay[0] * sampleLen * 0.5, camPos[1] + intRay[1] * sampleLen * 0.5, intRay[2] * sampleLen * 0.5];
  const front = [0, 0, 0];
  let sunTrans = [0.85, 0.80, 0.72];
  for (let s = 0; s < 2; s += 1) {
    const h = Math.max(K_INNER_R, Math.hypot(sp[0], sp[1], sp[2]));
    const depth = clamp(Math.exp(K_SCALE_OVER_DEPTH * (K_INNER_R - h)), 0, 1);
    const lAng = (ml.direction[0] * sp[0] + ml.direction[1] * sp[1] + ml.direction[2] * sp[2]) / h;
    const cAng = (intRay[0] * sp[0] + intRay[1] * sp[1] + intRay[2] * sp[2]) / h;
    const scatter = clamp(startOffset + depth * (chapmanScaleSky1Cpu(lAng) - chapmanScaleSky1Cpu(cAng)), 0, K_MAX_SCATTER);
    sunTrans = [0, 1, 2].map((i) => Math.exp(-scatter * (invWl[i] * kKr4PI + K_KM_4PI)));
    for (let i = 0; i < 3; i += 1) front[i] += sunTrans[i] * depth * scaledLen;
    sp = [sp[0] + intRay[0] * sampleLen, sp[1] + intRay[1] * sampleLen, sp[2] + intRay[2] * sampleLen];
  }
  const cIn = [0, 1, 2].map((i) => front[i] * invWl[i] * kKrESun);
  const cOut = [0, 1, 2].map((i) => clamp(sunTrans[i], 0, 1));

  const lightScaleMul = clamp(ml.intensity / 3.1, 0.08, 2.2);
  const expEff = cfg.exposure * lightScaleMul;
  const rPhase = getRayleighPhaseSky1Cpu(ml.direction, [-intRay[0], -intRay[1], -intRay[2]]);
  const horzBand = 1.0 - smoothstep(0.0, 0.08, Math.abs(eyeRay[1]));
  const dayFactor = smoothstep(0.04, 0.36, ml.direction[1]);
  const up = clamp(eyeRay[1], 0, 1), midMix = smoothstep(0.0, 0.26, up), zenMix = Math.pow(smoothstep(0.14, 0.92, up), 0.72);
  const cobaltHor = [0.36, 0.50, 0.64], cobaltMid = [0.08, 0.19, 0.39], cobaltZen = [0.028, 0.072, 0.215];
  const skyCol = [0, 1, 2].map((i) => {
    const raw = Math.max(0, expEff * cIn[i] * rPhase);
    const rayl = raw / (1.0 + raw * (0.28 * horzBand));
    const mC = cobaltHor[i] + (cobaltMid[i] - cobaltHor[i]) * midMix;
    const cob = (mC + (cobaltZen[i] - mC) * zenMix) * expEff;
    return rayl + (cob - rayl) * (dayFactor * 0.56);
  });
  const dayVis = smoothstep(-0.12, 0.20, ml.direction[1]);
  const groundFade = smoothstep(-0.18, 0.0, eyeRay[1]);
  const groundCol = [0, 1, 2].map((i) => {
    const gBase = expEff * (cfg.groundColor[i] * (0.14 + 0.42 * dayVis) * (0.45 + 0.55 * cOut[i]) + skyCol[i] * 0.24);
    const lo = gBase * 0.65;
    const hi = skyCol[i] * 0.78 + gBase * 0.22;
    return lo + (hi - lo) * groundFade;
  });
  const lcLen = clamp(Math.hypot(ml.color[0], ml.color[1], ml.color[2]), 0.25, 2.0);
  const sunCol = [0, 1, 2].map((i) => 0.42 * cOut[i] * (ml.color[i] / lcLen) * lightScaleMul);

  const yBlend = smoothstep(-0.03, 0.05, eyeRay[1]);
  const col = [0, 1, 2].map((i) => groundCol[i] + (skyCol[i] - groundCol[i]) * yBlend);
  if (eyeRay[1] > 0) {
    const aboveHorz = smoothstep(0.0, 0.022, eyeRay[1]);
    const sunVis = smoothstep(-0.025, 0.025, ml.direction[1]) * aboveHorz;
    const moonVis = smoothstep(0.025, 0.12, -ml.direction[1]) * aboveHorz;
    if (cfg.cloudEnabled) {
      const dc = evaluateSky1DualLayerCloudsCpu(eyeRay, ml.direction, ml.color, cfg, timeSec);
      const horTint = smoothstep(0.008, 0.18, up);
      for (let i = 0; i < 3; i += 1) {
        const cBlended = skyCol[i] * (1 - horTint) + (dc.cloudRgb[i] * lightScaleMul) * horTint;
        col[i] = col[i] * (1 - dc.alpha) + cBlended * dc.alpha;
      }
    }
    const sAtt = calcSky1SunAttenCpu(ml.direction, eyeRay, cfg.sunSizeRange) * sunVis;
    const mAtt = calcSky1SunAttenCpu(ml.direction, [-eyeRay[0], -eyeRay[1], -eyeRay[2]], cfg.moonSizeRange) * 0.048 * moonVis;
    for (let i = 0; i < 3; i += 1) col[i] += sunCol[i] * sAtt + mAtt * [0.75, 0.85, 1.0][i];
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

/** 生成 WGSL 版 PowerLit Sky1 + 双层球壳积云/卷云自阴影函数库（零外部纹理依赖，0 Storage Buffer）。 */
export function buildFtSky1ProceduralWgsl() {
  return /* wgsl */ `
${buildSky1DualLayerCloudsWgsl()}
fn sky1ChapmanScale(inCos : f32) -> f32 { let x = 1.0 - inCos; return 0.25 * exp(-0.00287 + x * (0.459 + x * (3.83 + x * (-6.80 + x * 5.25)))); }
fn sky1HenyeyGreenstein(g : f32, cosT : f32) -> f32 { let g2 = g * g; return (1.0 - g2) / pow(max(1e-4, 1.0 + g2 - 2.0 * g * cosT), 1.5); }
fn sky1CalcSunAtten(lightDir : vec3<f32>, ray : vec3<f32>, range : vec2<f32>) -> f32 {
  let rawDot = clamp(dot(lightDir, ray), 0.0, 1.0);
  let lr = smoothstep(range.x, max(range.x + 1e-4, range.y), rawDot);
  if (lr <= 1e-5) { return 0.0; }
  return sky1HenyeyGreenstein(0.996, lr) * smoothstep(0.0, 0.05, lr);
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
  let intRay = normalize(vec3<f32>(ray.x, max(ray.y, 0.0), ray.z));
  let far = sqrt(1.050625 + intRay.y * intRay.y - 1.0) - intRay.y;
  let startOffset = exp(-0.016) * sky1ChapmanScale(intRay.y * camPos.y);
  let sLen = far * 0.5; let scLen = sLen * 40.0;
  var sp = camPos + intRay * (sLen * 0.5); var front = vec3<f32>(0.0); var sunTrans = vec3<f32>(0.85, 0.80, 0.72);
  for (var s : i32 = 0; s < 2; s = s + 1) {
    let h = max(1.0, length(sp));
    let depth = clamp(exp(160.0 * (1.0 - h)), 0.0, 1.0);
    let sc = clamp(startOffset + depth * (sky1ChapmanScale(dot(lightDir, sp) / h) - sky1ChapmanScale(dot(intRay, sp) / h)), 0.0, 50.0);
    sunTrans = exp(-sc * (invWl * kKr4PI + vec3<f32>(kKm4PI)));
    front += sunTrans * depth * scLen;
    sp += intRay * sLen;
  }
  let cIn = front * invWl * kKrESun;
  let cOut = clamp(sunTrans, vec3<f32>(0.0), vec3<f32>(1.0));
  let lMul = clamp(lightDirAndInt.w / 3.1, 0.08, 2.2);
  let expEff = skyMainParams.y * lMul;
  let eyeCos = dot(lightDir, -intRay);
  let rPhase = 0.75 + 0.75 * eyeCos * eyeCos;
  let horzBand = 1.0 - smoothstep(0.0, 0.08, abs(ray.y));
  let rawSky = max(expEff * cIn * rPhase, vec3<f32>(0.0));
  let raylCol = rawSky / (vec3<f32>(1.0) + rawSky * (0.28 * horzBand));
  let up = clamp(ray.y, 0.0, 1.0);
  let dayFactor = smoothstep(0.04, 0.36, lightDir.y);
  var cobCol = mix(vec3<f32>(0.36, 0.50, 0.64), vec3<f32>(0.08, 0.19, 0.39), smoothstep(0.0, 0.26, up));
  cobCol = mix(cobCol, vec3<f32>(0.028, 0.072, 0.215), pow(smoothstep(0.14, 0.92, up), 0.72)) * expEff;
  let sCol = mix(raylCol, cobCol, dayFactor * 0.56);
  let dayVis = smoothstep(-0.12, 0.20, lightDir.y);
  let gBase = expEff * (groundColor * (0.14 + 0.42 * dayVis) * (vec3<f32>(0.45) + 0.55 * cOut) + sCol * 0.24);
  let gCol = mix(gBase * 0.65, sCol * 0.78 + gBase * 0.22, smoothstep(-0.18, 0.0, ray.y));
  let lcLen = clamp(length(lightColAndActive.xyz), 0.25, 2.0);
  let sunCol = 0.42 * cOut * (lightColAndActive.xyz / lcLen) * lMul;
  var col = mix(gCol, sCol, smoothstep(-0.03, 0.05, ray.y));
  if (ray.y > 0.0) {
    let aboveHorz = smoothstep(0.0, 0.022, ray.y);
    let sunVis = smoothstep(-0.025, 0.025, lightDir.y) * aboveHorz;
    let moonVis = smoothstep(0.025, 0.12, -lightDir.y) * aboveHorz;
    if (cloudParamsA.x > 0.5) {
      let dc = ftEvalSky1DualClouds(ray, lightDir, lightColAndActive.xyz, cloudParamsA.y, cloudParamsA.z, vec2<f32>(cloudParamsB.x, cloudParamsB.y), cloudParamsA.w, cloudParamsB.z, skyMainParams.y, cloudParamsB.w);
      let cBlend = mix(sCol, dc.rgb * lMul, smoothstep(0.008, 0.18, up));
      col = mix(col, cBlend, dc.alpha);
    }
    col += sunCol * (sky1CalcSunAtten(lightDir, ray, vec2<f32>(skyMainParams.z, 1.0)) * sunVis)
         + vec3<f32>(0.75, 0.85, 1.0) * (sky1CalcSunAtten(lightDir, -ray, vec2<f32>(skyMainParams.w, 1.0)) * 0.048 * moonVis);
  }
  return clamp(col, vec3<f32>(0.0), vec3<f32>(64.0));
}
`;
}

export const WGSL_FT_SKY1_PROCEDURAL_SNIPPET = buildFtSky1ProceduralWgsl();
