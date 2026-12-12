// FtPbrPhaseI1Extensions.js — 决策 #55 Phase I-1 核心着色与 6+1 材质族扩展（FTEngine v0.1.6.0）。
// 职责（纯算法 + GLSL 300 es + WGSL 同源，零 DOM、零外部资源依赖、严守 max(passTextureUnits) <= 16）：
//   1. 5-Tap 轻量 Bicubic 数据场工具（严禁用于普通 PBR 表面，仅限低分辨率数据场如 HeightDelta / LocalInteractiveField2D）；
//   2. 双轨视差映射（SIMPLE 1~2 步 Offset-Limiting + 修正版 POM 4~12 步 textureGrad 防死循环防除零），复用 Albedo.a 严格 +0 纹理槽；
//   3. 4 通道单层双法线 Detail（RG=Main XY, BA=Detail XY），省 1 槽、Whiteout 混合、默认 8~16m（Medium 6~13m）距离淡出跳采样、严禁 BC5/ASTC 8x8；
//   4. 单 Pass Mip-Bias 三层极简 4S 皮肤/次表面模型（0 额外 RT、0 额外贴图、GW 校准 wrap 0.28~0.35 / #B85A42 防蜡像、Low 档 0 额外采样退化）；
//   5. 完整 6+1 材质族与槽位替换账本：MatCap 64×64（替换 IBL 槽禁并存）、FT_Stylized（分阶 + 1-Tap SSS LUT 替换高光槽 + 脸部柔光 + 外描边）、FT_BakedUnlit（纯 1-Tap Unlit）。

import {
  QUALITY_TIERS,
  PARALLAX_MODES,
  SKIN_SSS_TIERS,
  getDefaultQualityPreset,
} from '../../quality/QualityContracts.js';
import { reconstructNormalFromXy } from './FtPbrShaderCore.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function normalize3(x, y, z) {
  const len = Math.hypot(x, y, z);
  if (len <= 1e-6) return { x: 0, y: 0, z: 1 };
  const inv = 1 / len;
  return { x: x * inv, y: y * inv, z: z * inv };
}

function dot3(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

// ============================================================================
// 1. 5-Tap 轻量 Bicubic 数据场滤波（仅限低分数据场，严禁用于普通 PBR 表面）
// ============================================================================

export const BICUBIC_DATA_FIELD_USAGES = Object.freeze({
  HEIGHT_DELTA: 'height_delta',
  LOCAL_INTERACTIVE_FIELD: 'local_interactive_field',
  FOG_DENSITY_FIELD: 'fog_density_field',
});

export const BICUBIC_ALLOWED_USAGE_SET = Object.freeze(new Set(Object.values(BICUBIC_DATA_FIELD_USAGES)));

export function assertBicubicAllowedUsage(usage) {
  const key = String(usage || '').trim().toLowerCase();
  if (!BICUBIC_ALLOWED_USAGE_SET.has(key)) {
    throw new Error(
      `5-Tap Bicubic 仅允许用于低分辨率数据场（${[...BICUBIC_ALLOWED_USAGE_SET].join(', ')}），严禁用于普通 PBR 表面：${String(usage)}`
    );
  }
  return true;
}

/**
 * 5-Tap Catmull-Rom Bicubic CPU 同源求值（5 次双线性采样消除低分辨率网格菱形锯齿）。
 * @param {Float32Array | number[]} grid - 单通道二维数据场（长度 >= width * height）
 * @param {number} width
 * @param {number} height
 * @param {number} u - [0..1]
 * @param {number} v - [0..1]
 * @param {string} [usage='height_delta']
 */
export function evaluateBicubic5TapCpu(grid, width, height, u, v, usage = BICUBIC_DATA_FIELD_USAGES.HEIGHT_DELTA) {
  assertBicubicAllowedUsage(usage);
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));

  const sampleBilinear = (su, sv) => {
    const px = clamp(su * w - 0.5, 0, w - 1);
    const py = clamp(sv * h - 0.5, 0, h - 1);
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const x1 = Math.min(w - 1, x0 + 1);
    const y1 = Math.min(h - 1, y0 + 1);
    const fx = px - x0;
    const fy = py - y0;
    const c00 = Number(grid[y0 * w + x0] ?? 0);
    const c10 = Number(grid[y0 * w + x1] ?? 0);
    const c01 = Number(grid[y1 * w + x0] ?? 0);
    const c11 = Number(grid[y1 * w + x1] ?? 0);
    return (c00 * (1 - fx) + c10 * fx) * (1 - fy) + (c01 * (1 - fx) + c11 * fx) * fy;
  };

  const samplePosX = u * w;
  const samplePosY = v * h;
  const tc1x = Math.floor(samplePosX - 0.5) + 0.5;
  const tc1y = Math.floor(samplePosY - 0.5) + 0.5;
  const fx = samplePosX - tc1x;
  const fy = samplePosY - tc1y;
  const f2x = fx * fx;
  const f2y = fy * fy;
  const f3x = f2x * fx;
  const f3y = f2y * fy;

  const w0x = f2x - 0.5 * (f3x + fx);
  const w1x = 1.5 * f3x - 2.5 * f2x + 1.0;
  const w3x = 0.5 * (f3x - f2x);
  const w2x = 1.0 - w0x - w1x - w3x;

  const w0y = f2y - 0.5 * (f3y + fy);
  const w1y = 1.5 * f3y - 2.5 * f2y + 1.0;
  const w3y = 0.5 * (f3y - f2y);
  const w2y = 1.0 - w0y - w1y - w3y;

  const w12x = w1x + w2x;
  const w12y = w1y + w2y;
  const off12x = w2x / (Math.abs(w12x) > 1e-6 ? w12x : 1.0);
  const off12y = w2y / (Math.abs(w12y) > 1e-6 ? w12y : 1.0);

  const tc0x = (tc1x - 1.0) / w;
  const tc0y = (tc1y - 1.0) / h;
  const tc3x = (tc1x + 2.0) / w;
  const tc3y = (tc1y + 2.0) / h;
  const tc12x = (tc1x + off12x) / w;
  const tc12y = (tc1y + off12y) / h;

  const sCenter = sampleBilinear(tc12x, tc12y) * (w12x * w12y);
  const sTop = sampleBilinear(tc12x, tc0y) * (w12x * w0y);
  const sLeft = sampleBilinear(tc0x, tc12y) * (w0x * w12y);
  const sRight = sampleBilinear(tc3x, tc12y) * (w3x * w12y);
  const sBottom = sampleBilinear(tc12x, tc3y) * (w12x * w3y);

  const weightSum = w12x * w12y + w12x * w0y + w0x * w12y + w3x * w12y + w12x * w3y;
  return (sCenter + sTop + sLeft + sRight + sBottom) / (Math.abs(weightSum) > 1e-6 ? weightSum : 1.0);
}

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

// ============================================================================
// 2. 双轨视差映射（0 额外纹理槽，复用 Albedo.a：SIMPLE + 修正版 POM）
// ============================================================================

export const DUAL_PARALLAX_CONTRACT = Object.freeze({
  extraTextureSlots: 0,
  heightSourceChannel: 'albedo.a',
  simpleIterationsRange: Object.freeze([1, 2]),
  simpleFadeRangeMeters: Object.freeze([15, 28]),
  pomStepRange: Object.freeze([4, 12]),
  pomFadeRangeMeters: Object.freeze([10, 18]),
  offsetLimitBias: 0.42,
});

/**
 * 简单视差 CPU 同源求值（1~2 次迭代 + Offset-Limiting 防掠射撕裂 + 15~28m 距离淡出跳采样）。
 */
export function evaluateSimpleParallaxCpu({
  uv = [0.5, 0.5],
  viewDirTS = [0.2, 0.1, 0.97],
  heightScale = 0.04,
  iterations = 2,
  distanceMeters = 5,
  alwaysActive = false,
  sampleHeight = () => 0.5,
} = {}) {
  const [fadeStart, fadeEnd] = DUAL_PARALLAX_CONTRACT.simpleFadeRangeMeters;
  const distFade = alwaysActive ? 1.0 : (1.0 - smoothstep(fadeStart, fadeEnd, distanceMeters));
  if (distFade <= 1e-4 || Math.abs(heightScale) <= 1e-6) {
    return { uv: [uv[0], uv[1]], offset: [0, 0], sampleCount: 0, distFade: 0, skipped: true };
  }

  const iters = clamp(Math.round(iterations), 1, 2);
  const vNorm = normalize3(viewDirTS[0], viewDirTS[1], viewDirTS[2]);
  const denom = Math.abs(vNorm.z) + DUAL_PARALLAX_CONTRACT.offsetLimitBias;
  const stepScale = (heightScale * distFade) / iters;

  let curU = uv[0];
  let curV = uv[1];
  let sampleCount = 0;
  for (let i = 0; i < iters; i += 1) {
    const h = clamp01(Number(sampleHeight(curU, curV)));
    sampleCount += 1;
    curU += (h - 0.5) * stepScale * (vNorm.x / denom);
    curV += (h - 0.5) * stepScale * (vNorm.y / denom);
  }

  return {
    uv: [curU, curV],
    offset: [curU - uv[0], curV - uv[1]],
    sampleCount,
    distFade,
    skipped: false,
  };
}

/**
 * 修正版遮挡视差（POM · 4~12 步 + 割线插值 + curLayerDepth < 1.0 防死循环 + denom 除零保护 + 10~18m 淡出）。
 */
export function evaluateParallaxOcclusionMappingCpu({
  uv = [0.5, 0.5],
  viewDirTS = [0.35, 0.2, 0.91],
  heightScale = 0.05,
  minLayers = 4,
  maxLayers = 12,
  distanceMeters = 4,
  sampleHeight = () => 0.5,
} = {}) {
  const [fadeStart, fadeEnd] = DUAL_PARALLAX_CONTRACT.pomFadeRangeMeters;
  const distFade = 1.0 - smoothstep(fadeStart, fadeEnd, distanceMeters);
  if (distFade <= 1e-4 || Math.abs(heightScale) <= 1e-6) {
    return { uv: [uv[0], uv[1]], offset: [0, 0], sampleCount: 0, distFade: 0, skipped: true };
  }

  const vNorm = normalize3(viewDirTS[0], viewDirTS[1], viewDirTS[2]);
  const lo = Math.max(1, Math.min(minLayers, maxLayers));
  const hi = Math.max(lo, maxLayers);
  const ndotv = clamp01(Math.abs(vNorm.z));
  const numLayers = Math.max(1, Math.round(hi + (lo - hi) * ndotv));
  const layerDepth = 1.0 / numLayers;
  const effScale = heightScale * distFade;
  const denomZ = Math.abs(vNorm.z) + DUAL_PARALLAX_CONTRACT.offsetLimitBias;
  const deltaU = ((vNorm.x / denomZ) * effScale) / numLayers;
  const deltaV = ((vNorm.y / denomZ) * effScale) / numLayers;

  let curU = uv[0];
  let curV = uv[1];
  let curLayerDepth = 0.0;
  // 深度 = 1 - 高度（与 Albedo.a 越高越凸一致）
  let curDepth = 1.0 - clamp01(Number(sampleHeight(curU, curV)));
  let sampleCount = 1;
  let guardSteps = 0;

  while (curLayerDepth < curDepth && curLayerDepth < 1.0 && guardSteps < numLayers + 1) {
    curU -= deltaU;
    curV -= deltaV;
    curDepth = 1.0 - clamp01(Number(sampleHeight(curU, curV)));
    curLayerDepth += layerDepth;
    sampleCount += 1;
    guardSteps += 1;
  }

  const prevU = curU + deltaU;
  const prevV = curV + deltaV;
  const afterDepth = curDepth - curLayerDepth;
  const prevDepthVal = 1.0 - clamp01(Number(sampleHeight(prevU, prevV)));
  sampleCount += 1;
  const beforeDepth = prevDepthVal - curLayerDepth + layerDepth;
  const denom = afterDepth - beforeDepth;
  const weight = Math.abs(denom) > 1e-5 ? clamp01(afterDepth / denom) : 0.0;

  const finalU = curU + (prevU - curU) * weight;
  const finalV = curV + (prevV - curV) * weight;

  return {
    uv: [finalU, finalV],
    offset: [finalU - uv[0], finalV - uv[1]],
    sampleCount,
    numLayers,
    distFade,
    skipped: false,
  };
}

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

// ============================================================================
// 3. 4 通道单层双法线 Detail（RG=Main XY, BA=Detail XY，8~16m 淡出，禁 BC5/ASTC 8×8）
// ============================================================================

export const DUAL_NORMAL_DETAIL_CONTRACT = Object.freeze({
  maxLayers: 1,
  textureSlotDelta: -1, // 相比独立 Detail 法线图省 1 槽
  channelPacking: 'RG=MainNormalXY, BA=DetailNormalXY',
  allowedFormats: Object.freeze(['bc7-rgba', 'astc-4x4-rgba', 'rgba8-unorm']),
  forbiddenFormats: Object.freeze(['bc5-rg', 'astc-8x8-rgba', 'astc-8x8-srgb']),
  fadeRangesByTier: Object.freeze({
    [QUALITY_TIERS.LOW]: Object.freeze([0, 0]),
    [QUALITY_TIERS.MEDIUM]: Object.freeze([6, 13]),
    [QUALITY_TIERS.HIGH]: Object.freeze([8, 16]),
    [QUALITY_TIERS.ULTRA]: Object.freeze([8, 16]),
  }),
});

/**
 * 校验双法线 RG+BA 贴图目标压缩格式（强制拦截 BC5 与 ASTC 8x8）。
 */
export function validateDualNormalFormat(format) {
  const fmt = String(format || '').trim().toLowerCase();
  if (DUAL_NORMAL_DETAIL_CONTRACT.forbiddenFormats.includes(fmt) || fmt.includes('bc5') || fmt.includes('8x8')) {
    return {
      valid: false,
      format: fmt,
      reason: `RG+BA 双法线严禁使用 ${fmt}（BC5 丢失 BA 通道，ASTC 8×8 高光块伪影），仅允许 BC7 / ASTC 4×4 / RGBA8`,
    };
  }
  return { valid: true, format: fmt, reason: null };
}

/**
 * 从 4 通道 RGBA8（RG=主法线 XY, BA=细节法线 XY）解码双切线空间单位法线。
 */
export function decodeDualNormalRgBaUnorm8(r, g, b, a) {
  const mainNormal = reconstructNormalFromXy((clamp01(r / 255) * 2) - 1, (clamp01(g / 255) * 2) - 1);
  const detailNormal = reconstructNormalFromXy((clamp01(b / 255) * 2) - 1, (clamp01(a / 255) * 2) - 1);
  return { mainNormal, detailNormal };
}

/**
 * Whiteout 法线混合：normalize(vec3(nMain.xy + nDetail.xy * w, nMain.z * nDetail.z))。
 */
export function blendWhiteoutNormals(nMain, nDetail, weight = 1.0) {
  const w = clamp01(weight);
  if (w <= 1e-5) return normalize3(nMain.x, nMain.y, nMain.z);
  return normalize3(
    nMain.x + nDetail.x * w,
    nMain.y + nDetail.y * w,
    Math.max(1e-4, nMain.z * (1 - w + w * nDetail.z))
  );
}

/**
 * 单层双法线 Detail CPU 同源求值（Low 档 0 额外采样；High/Ultra 默认 8~16m、Medium 6~13m 淡出，超距严格跳过第 2 次采样）。
 */
export function evaluateDualNormalDetailCpu({
  distanceMeters = 5,
  qualityTier = QUALITY_TIERS.HIGH,
  detailStrength = 0.8,
  uv = [0.5, 0.5],
  detailTiling = 8.0,
  sampleDualNormal = () => [128, 128, 140, 118],
} = {}) {
  const preset = getDefaultQualityPreset(qualityTier);
  const enabled = Boolean(preset.detailDualNormalEnabled);
  const [fadeStart, fadeEnd] = DUAL_NORMAL_DETAIL_CONTRACT.fadeRangesByTier[preset.tier] || [8, 16];

  const baseSample = sampleDualNormal(uv[0], uv[1]);
  const mainNormal = reconstructNormalFromXy(
    (clamp01(baseSample[0] / 255) * 2) - 1,
    (clamp01(baseSample[1] / 255) * 2) - 1
  );

  if (!enabled || fadeEnd <= 0 || distanceMeters >= fadeEnd || detailStrength <= 1e-4) {
    return {
      normal: mainNormal,
      detailWeight: 0,
      sampleCount: 1,
      detailApplied: false,
      fadeRange: [fadeStart, fadeEnd],
    };
  }

  const distFade = 1.0 - smoothstep(fadeStart, fadeEnd, distanceMeters);
  const weight = clamp01(detailStrength * distFade);
  if (weight <= 1e-4) {
    return {
      normal: mainNormal,
      detailWeight: 0,
      sampleCount: 1,
      detailApplied: false,
      fadeRange: [fadeStart, fadeEnd],
    };
  }

  const hiSample = sampleDualNormal(uv[0] * detailTiling, uv[1] * detailTiling);
  const detailNormal = reconstructNormalFromXy(
    (clamp01(hiSample[2] / 255) * 2) - 1,
    (clamp01(hiSample[3] / 255) * 2) - 1
  );

  return {
    normal: blendWhiteoutNormals(mainNormal, detailNormal, weight),
    detailWeight: weight,
    sampleCount: 2,
    detailApplied: true,
    fadeRange: [fadeStart, fadeEnd],
  };
}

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

// ============================================================================
// 4. 单 Pass Mip-Bias 三层极简 4S 皮肤/次表面模型（0 额外 RT、0 额外贴图）
// ============================================================================

export const MINIMALIST_3LAYER_4S_CONTRACT = Object.freeze({
  extraRenderTargets: 0,
  extraTextureSlots: 0,
  defaultBlurMipBias: 2.5,
  realisticWrapRange: Object.freeze([0.28, 0.35]), // GW 美术校准防蜡像感
  defaultWrap: 0.32,
  defaultScatterTintHex: '#B85A42',
  defaultScatterTintRgb: Object.freeze([0.7216, 0.3529, 0.2588]),
  backlitAluBudget: 3,
});

/**
 * 单 Pass 三层极简 4S CPU 同源求值（Low 档 0 额外采样退化；Medium/High 使用 Mip-Bias +2.5 模糊 Albedo + 顶点法线 Wrapped Lambert + 3 ALU 逆光透射）。
 */
export function evaluateMinimalist3Layer4SCpu({
  mainColor = [0.45, 0.32, 0.26],
  albedo = [0.76, 0.58, 0.48],
  blurredAlbedo = null,
  vertexNormal = [0, 0, 1],
  surfaceNormal = [0, 0, 1],
  viewDir = [0, 0, 1],
  lightDir = [0.85, 0.2, 0.48],
  lightColor = [1.0, 0.96, 0.9],
  shadowAtten = 1.0,
  distanceAtten = 1.0,
  thicknessMask = 0.75,
  tier = SKIN_SSS_TIERS.HIGH,
  wrap = MINIMALIST_3LAYER_4S_CONTRACT.defaultWrap,
  scatterTint = MINIMALIST_3LAYER_4S_CONTRACT.defaultScatterTintRgb,
  scatterStrength = 0.48,
  subsurfaceMix = 0.32,
  backStrength = 0.55,
  backPower = 3.0,
  backDistortion = 0.3,
  shadowBleed = 0.32,
} = {}) {
  const thickness = clamp01(thicknessMask);
  const isLow = tier === SKIN_SSS_TIERS.LOW;
  const subAlbedo = isLow || !blurredAlbedo ? albedo : blurredAlbedo;
  const extraTextureTaps = isLow ? 0 : 1;

  const nVert = normalize3(vertexNormal[0], vertexNormal[1], vertexNormal[2]);
  const nSurf = normalize3(surfaceNormal[0], surfaceNormal[1], surfaceNormal[2]);
  const vDir = normalize3(viewDir[0], viewDir[1], viewDir[2]);
  const lDir = normalize3(lightDir[0], lightDir[1], lightDir[2]);

  const safeWrap = clamp(wrap, 0.0, 0.6);
  const nlSurf = clamp01(dot3(nSurf, lDir));
  const nlVert = dot3(nVert, lDir);
  const nlWrap = clamp01((nlVert + safeWrap) / (1.0 + safeWrap));

  // 重点增强 90° 明暗交界带血色散射，不削弱 PBR 高光，不造成向光面发白过曝
  const wrapDelta = clamp01(nlWrap - nlSurf * (1.0 - clamp01(subsurfaceMix)));
  const sssShadow = shadowAtten + (clamp01(shadowAtten + shadowBleed * thickness) - shadowAtten) * safeWrap;

  // 薄处逆光透射（3 ALU）
  const backDot = isLow
    ? 0
    : clamp01(
        vDir.x * (-lDir.x + nVert.x * backDistortion) +
          vDir.y * (-lDir.y + nVert.y * backDistortion) +
          vDir.z * (-lDir.z + nVert.z * backDistortion)
      );
  const backTerm = isLow ? 0 : Math.pow(backDot, Math.max(1.0, backPower)) * backStrength * thickness;
  const backShadow = 1.0 + (shadowAtten - 1.0) * clamp01(1.0 - shadowBleed);

  const frontFactor = wrapDelta * scatterStrength * thickness * sssShadow * distanceAtten;
  const backFactor = backTerm * backShadow * distanceAtten;

  const scatterRgb = [
    subAlbedo[0] * scatterTint[0] * (frontFactor + backFactor) * lightColor[0],
    subAlbedo[1] * scatterTint[1] * (frontFactor + backFactor) * lightColor[1],
    subAlbedo[2] * scatterTint[2] * (frontFactor + backFactor) * lightColor[2],
  ];

  const outRgb = [
    mainColor[0] + scatterRgb[0],
    mainColor[1] + scatterRgb[1],
    mainColor[2] + scatterRgb[2],
  ];

  return {
    rgb: outRgb,
    scatterRgb,
    nlWrap,
    wrapDelta,
    backTerm,
    extraRenderTargets: 0,
    extraTextureSlots: 0,
    extraTextureTaps,
    usedMipBiasBlur: !isLow,
  };
}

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

// ============================================================================
// 5. 6+1 材质族统一注册表（FT_PBR / MatCap / FT_Stylized / FT_BakedUnlit）与分 Pass 纹理槽总账
// ============================================================================

export const FT_MATERIAL_FAMILIES_6_PLUS_1 = Object.freeze({
  FT_PBR: 'ft_pbr',
  FT_STYLIZED: 'ft_stylized',
  FT_BAKED_UNLIT: 'ft_baked_unlit',
  FT_TERRAIN_WATER: 'ft_terrain_water',
  FT_FOLIAGE_FUR: 'ft_foliage_fur',
  FT_VFX_SDF_TEXT: 'ft_vfx_sdf_text',
  FT_BOX_FAMILY: 'ft_box_family',
});

export const FT_MATERIAL_FAMILY_SPECS = Object.freeze({
  [FT_MATERIAL_FAMILIES_6_PLUS_1.FT_PBR]: Object.freeze({
    id: FT_MATERIAL_FAMILIES_6_PLUS_1.FT_PBR,
    passBucket: 'forward',
    textureSlots: 3, // Albedo(+Height.a) + ORM + DualNormal(RG+BA)
    matcapReplacementAllowed: true, // Low/预览态仅允许替换 IBL 槽（+0 净增）
    supportsParallax: true,
    supportsDualNormal: true,
    supportsMinimalist4S: true,
  }),
  [FT_MATERIAL_FAMILIES_6_PLUS_1.FT_STYLIZED]: Object.freeze({
    id: FT_MATERIAL_FAMILIES_6_PLUS_1.FT_STYLIZED,
    passBucket: 'forward',
    textureSlots: 2, // Albedo + 1-Tap SSS LUT（替换高光/IBL 槽，严格禁并存）
    replacesSlot: 'specular_ibl',
    supportsSteppedDiffuse: true,
    supportsFacialSoftLight: true,
    supportsOutline: true,
  }),
  [FT_MATERIAL_FAMILIES_6_PLUS_1.FT_BAKED_UNLIT]: Object.freeze({
    id: FT_MATERIAL_FAMILIES_6_PLUS_1.FT_BAKED_UNLIT,
    passBucket: 'forward',
    textureSlots: 1, // 纯 1-Tap 烘焙贴图，0 阴影 0 高光，百元机 60fps / 远景 HLOD 专用
    aluTier: 'ultra_low',
  }),
  [FT_MATERIAL_FAMILIES_6_PLUS_1.FT_TERRAIN_WATER]: Object.freeze({
    id: FT_MATERIAL_FAMILIES_6_PLUS_1.FT_TERRAIN_WATER,
    passBucket: 'water',
    textureSlots: 4,
  }),
  [FT_MATERIAL_FAMILIES_6_PLUS_1.FT_FOLIAGE_FUR]: Object.freeze({
    id: FT_MATERIAL_FAMILIES_6_PLUS_1.FT_FOLIAGE_FUR,
    passBucket: 'forward',
    textureSlots: 2,
  }),
  [FT_MATERIAL_FAMILIES_6_PLUS_1.FT_VFX_SDF_TEXT]: Object.freeze({
    id: FT_MATERIAL_FAMILIES_6_PLUS_1.FT_VFX_SDF_TEXT,
    passBucket: 'forward',
    textureSlots: 2,
  }),
  [FT_MATERIAL_FAMILIES_6_PLUS_1.FT_BOX_FAMILY]: Object.freeze({
    id: FT_MATERIAL_FAMILIES_6_PLUS_1.FT_BOX_FAMILY,
    passBucket: 'box',
    textureSlots: 3,
  }),
});

/**
 * MatCap 64×64 极速光照求值（仅允许在 Low/预览态替换原 IBL 槽，严禁与全套 IBL 并存挤占 16 槽）。
 */
export function evaluateMatCap64Cpu({
  normalViewSpace = [0, 0, 1],
  baseColor = [0.75, 0.72, 0.68],
  matcapSampleRgb = [0.82, 0.78, 0.74],
  matcapWeight = 1.0,
  replaceIblSlot = true,
  fullIblEnabled = false,
} = {}) {
  if (!replaceIblSlot || fullIblEnabled) {
    throw new Error('MatCap 64×64 仅允许替换原 IBL 槽（replaceIblSlot=true 且 fullIblEnabled=false），严禁与全套 IBL 并存！');
  }
  const nV = normalize3(normalViewSpace[0], normalViewSpace[1], normalViewSpace[2]);
  const uv = [clamp01(nV.x * 0.5 + 0.5), clamp01(nV.y * 0.5 + 0.5)];
  const w = clamp01(matcapWeight);
  const rgb = [
    baseColor[0] * (1 - w + w * matcapSampleRgb[0]),
    baseColor[1] * (1 - w + w * matcapSampleRgb[1]),
    baseColor[2] * (1 - w + w * matcapSampleRgb[2]),
  ];
  return {
    rgb,
    uv,
    replacesSlot: 'ibl',
    extraTextureSlots: 0,
    resolution: 64,
  };
}

/**
 * FT_Stylized 风格化/卡通族求值：分阶 smoothstep 漫反射 + 1-Tap SSS LUT（替换高光/IBL 槽禁并存）+ 脸部 NV 柔光 + 可选外描边。
 */
export function evaluateFtStylizedCpu({
  baseColor = [0.85, 0.72, 0.64],
  nl = 0.5,
  nv = 0.75,
  sssLutSampleRgb = [0.92, 0.68, 0.58],
  stepEdgeLow = 0.08,
  stepEdgeHigh = 0.22,
  shadowTint = [0.46, 0.39, 0.44],
  facialSoftLight = 0.25,
  outlineMask = 0.0,
  outlineColor = [0.12, 0.09, 0.08],
  replaceSpecularIblSlot = true,
  fullPbrIblEnabled = false,
} = {}) {
  if (!replaceSpecularIblSlot || fullPbrIblEnabled) {
    throw new Error('FT_Stylized 的 1-Tap SSS LUT 仅允许替换原高光/IBL 槽，严禁与全套 PBR IBL 并存！');
  }
  const band = smoothstep(stepEdgeLow, stepEdgeHigh, clamp(nl, -1, 1));
  const softNv = Math.pow(clamp01(nv), 1.5) * clamp01(facialSoftLight);
  const litRgb = [
    baseColor[0] * (shadowTint[0] + (1 - shadowTint[0]) * band) * (0.65 + 0.35 * sssLutSampleRgb[0]) + baseColor[0] * softNv * 0.35,
    baseColor[1] * (shadowTint[1] + (1 - shadowTint[1]) * band) * (0.65 + 0.35 * sssLutSampleRgb[1]) + baseColor[1] * softNv * 0.28,
    baseColor[2] * (shadowTint[2] + (1 - shadowTint[2]) * band) * (0.65 + 0.35 * sssLutSampleRgb[2]) + baseColor[2] * softNv * 0.24,
  ];
  const oMask = clamp01(outlineMask);
  const rgb = [
    litRgb[0] * (1 - oMask) + outlineColor[0] * oMask,
    litRgb[1] * (1 - oMask) + outlineColor[1] * oMask,
    litRgb[2] * (1 - oMask) + outlineColor[2] * oMask,
  ];
  return {
    rgb,
    stepBand: band,
    replacesSlot: 'specular_ibl',
    extraTextureSlots: 0,
  };
}

/**
 * FT_BakedUnlit 纯 1-Tap 烘焙无光材质求值（超低端 60fps 与远景 HLOD 专用：0 阴影、0 高光、1 次采样）。
 */
export function evaluateFtBakedUnlitCpu({
  bakedLightmapRgb = [0.68, 0.64, 0.58],
  tintRgb = [1.0, 1.0, 1.0],
} = {}) {
  return {
    rgb: [
      bakedLightmapRgb[0] * tintRgb[0],
      bakedLightmapRgb[1] * tintRgb[1],
      bakedLightmapRgb[2] * tintRgb[2],
    ],
    textureTaps: 1,
    extraTextureSlots: 0,
    shadowEvaluations: 0,
    specularEvaluations: 0,
  };
}

/**
 * 计算并强校验分 Pass 纹理槽三本账（严格满足 max(passTextureUnits) <= 16）。
 */
export function computePassTextureUnitLedger({
  materialFamily = FT_MATERIAL_FAMILIES_6_PLUS_1.FT_PBR,
  skyAndProbeSlots = 4,
  terrainForwardSlots = 4,
  shadowAtlasSlots = 2,
  boxSharedSlots = 2,
  materialSlots = 3,
  useMatCap = false,
  useSssLut = false,
  waterEnabled = true,
  waterSlots = 4,
  boxPassSlots = 3,
  postProcessSlots = 4,
} = {}) {
  let effectiveSkyProbes = Math.max(0, Math.trunc(skyAndProbeSlots));
  let effectiveMaterial = Math.max(0, Math.trunc(materialSlots));

  if (materialFamily === FT_MATERIAL_FAMILIES_6_PLUS_1.FT_BAKED_UNLIT) {
    effectiveSkyProbes = 0;
    effectiveMaterial = 1;
  } else if (useMatCap) {
    // MatCap 64x64 替换 3 槽 IBL（Global+2 Local）为 1 槽 MatCap，严禁叠加
    effectiveSkyProbes = Math.max(1, effectiveSkyProbes - 2);
  } else if (materialFamily === FT_MATERIAL_FAMILIES_6_PLUS_1.FT_STYLIZED || useSssLut) {
    // FT_Stylized 1-Tap SSS LUT 替换高光/IBL 槽，净增 <= 0
    effectiveSkyProbes = Math.max(1, effectiveSkyProbes - 2);
    effectiveMaterial = Math.min(effectiveMaterial, 2);
  }

  const forward =
    effectiveSkyProbes +
    (materialFamily === FT_MATERIAL_FAMILIES_6_PLUS_1.FT_BAKED_UNLIT ? 0 : Math.max(0, Math.trunc(terrainForwardSlots))) +
    (materialFamily === FT_MATERIAL_FAMILIES_6_PLUS_1.FT_BAKED_UNLIT ? 0 : Math.max(0, Math.trunc(shadowAtlasSlots))) +
    (materialFamily === FT_MATERIAL_FAMILIES_6_PLUS_1.FT_BAKED_UNLIT ? 0 : Math.max(0, Math.trunc(boxSharedSlots))) +
    effectiveMaterial;

  const water = waterEnabled ? Math.max(0, Math.trunc(waterSlots)) : 0;
  const box = Math.max(0, Math.trunc(boxPassSlots));
  const post = Math.max(0, Math.trunc(postProcessSlots));
  const maxPassTextureUnits = Math.max(forward, water, box, post);

  return {
    forward,
    water,
    box,
    post,
    maxPassTextureUnits,
    withinLimit: maxPassTextureUnits <= 16,
    limit: 16,
  };
}
