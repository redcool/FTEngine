// FtPbrPhaseI1Extensions.js — 决策 #55 Phase I-1 核心着色与 6+1 材质族扩展主调度器（FTEngine v0.3.4.0 · SPEC-ENG-KISS-001 <= 450L）。
// 100% 保留原有公共导出（Shaders 与 MaterialFamilies 拆为无耦合子单元）。

import { QUALITY_TIERS, getDefaultQualityPreset } from '../../quality/QualityContracts.js';
import { clampScalar, clamp01 } from '../../core/NumericGuards.js';
import {
  DUAL_NORMAL_ALLOWED_FORMATS,
  DUAL_NORMAL_FORBIDDEN_FORMATS,
  validateDualNormalFormat as validateDualNormalFormatFromTools,
} from '../common/GpuTextureAndBufferTools.js';
import { reconstructNormalFromXy } from './FtPbrShaderCore.js';

export {
  GLSL300_BICUBIC_5TAP_SNIPPET,
  WGSL_BICUBIC_5TAP_SNIPPET,
  GLSL300_DUAL_PARALLAX_SNIPPET,
  WGSL_DUAL_PARALLAX_SNIPPET,
  GLSL300_DUAL_NORMAL_DETAIL_SNIPPET,
  WGSL_DUAL_NORMAL_DETAIL_SNIPPET,
  GLSL300_MINIMALIST_3LAYER_4S_SNIPPET,
  WGSL_MINIMALIST_3LAYER_4S_SNIPPET,
} from './FtPbrPhaseI1Shaders.js';

export {
  MINIMALIST_3LAYER_4S_CONTRACT,
  evaluateMinimalist3Layer4SCpu,
  FT_MATERIAL_FAMILIES_6_PLUS_1,
  FT_MATERIAL_FAMILY_SPECS,
  evaluateMatCap64Cpu,
  evaluateFtStylizedCpu,
  evaluateFtBakedUnlitCpu,
  computePassTextureUnitLedger,
} from './FtPbrMaterialFamilies.js';

const clamp = clampScalar;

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

  return { uv: [curU, curV], offset: [curU - uv[0], curV - uv[1]], sampleCount, distFade, skipped: false };
}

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

// ============================================================================
// 3. 4 通道单层双法线 Detail（RG=Main XY, BA=Detail XY，8~16m 淡出，禁 BC5/ASTC 8×8）
// ============================================================================

export const DUAL_NORMAL_DETAIL_CONTRACT = Object.freeze({
  maxLayers: 1,
  textureSlotDelta: -1,
  channelPacking: 'RG=MainNormalXY, BA=DetailNormalXY',
  allowedFormats: DUAL_NORMAL_ALLOWED_FORMATS,
  forbiddenFormats: DUAL_NORMAL_FORBIDDEN_FORMATS,
  fadeRangesByTier: Object.freeze({
    [QUALITY_TIERS.LOW]: Object.freeze([0, 0]),
    [QUALITY_TIERS.MEDIUM]: Object.freeze([6, 13]),
    [QUALITY_TIERS.HIGH]: Object.freeze([8, 16]),
    [QUALITY_TIERS.ULTRA]: Object.freeze([8, 16]),
  }),
});

export function validateDualNormalFormat(format) {
  return validateDualNormalFormatFromTools(format);
}

export function decodeDualNormalRgBaUnorm8(r, g, b, a) {
  const mainNormal = reconstructNormalFromXy((clamp01(r / 255) * 2) - 1, (clamp01(g / 255) * 2) - 1);
  const detailNormal = reconstructNormalFromXy((clamp01(b / 255) * 2) - 1, (clamp01(a / 255) * 2) - 1);
  return { mainNormal, detailNormal };
}

export function blendWhiteoutNormals(nMain, nDetail, weight = 1.0) {
  const w = clamp01(weight);
  if (w <= 1e-5) return normalize3(nMain.x, nMain.y, nMain.z);
  return normalize3(
    nMain.x + nDetail.x * w,
    nMain.y + nDetail.y * w,
    Math.max(1e-4, nMain.z * (1 - w + w * nDetail.z))
  );
}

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
    return { normal: mainNormal, detailWeight: 0, sampleCount: 1, detailApplied: false, fadeRange: [fadeStart, fadeEnd] };
  }

  const distFade = 1.0 - smoothstep(fadeStart, fadeEnd, distanceMeters);
  const weight = clamp01(detailStrength * distFade);
  if (weight <= 1e-4) {
    return { normal: mainNormal, detailWeight: 0, sampleCount: 1, detailApplied: false, fadeRange: [fadeStart, fadeEnd] };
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
