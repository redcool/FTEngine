// FtPbrMaterialFamilies.js — L2 PBR 域纯无耦合子单元：单 Pass 三层极简 4S + 6+1 材质族（MatCap / FT_Stylized / FT_BakedUnlit）与分 Pass 纹理槽总账（FTEngine v0.3.4.0 · SPEC-ENG-KISS-001 <= 450L）。
// 严守零 DOM、零 Three.js、零反向导入父模块。

import { SKIN_SSS_TIERS } from '../../quality/QualityContracts.js';
import { clampScalar, clamp01 } from '../../core/NumericGuards.js';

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

function dot3(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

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

  const wrapDelta = clamp01(nlWrap - nlSurf * (1.0 - clamp01(subsurfaceMix)));
  const sssShadow = shadowAtten + (clamp01(shadowAtten + shadowBleed * thickness) - shadowAtten) * safeWrap;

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

  return {
    rgb: [mainColor[0] + scatterRgb[0], mainColor[1] + scatterRgb[1], mainColor[2] + scatterRgb[2]],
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
  return { rgb, uv, replacesSlot: 'ibl', extraTextureSlots: 0, resolution: 64 };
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
  return { rgb, stepBand: band, replacesSlot: 'specular_ibl', extraTextureSlots: 0 };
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
    effectiveSkyProbes = Math.max(1, effectiveSkyProbes - 2);
  } else if (materialFamily === FT_MATERIAL_FAMILIES_6_PLUS_1.FT_STYLIZED || useSssLut) {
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
