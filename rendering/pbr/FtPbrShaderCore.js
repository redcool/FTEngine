// FtPbrShaderCore.js — FT_PBR 双轨统一着色核心调度与 CPU 同源数学参考（WebGL2 GLSL 300 es + WebGPU WGSL · SPEC-ENG-KISS-001 <=360L）。
// 架构拆解（v0.7.0.0）：
//   - GLSL/WGSL Uber-Shader 源码构建拆至同级子单元 FtPbrUberShaderSources.js（<=420L）；
//   - IBL/SH9-SH16 与 ScreenDoorDither 着色片段拆至 FtPbrEnvAndDitherSnippets.js（<=150L）；
//   - 本模块 100% 重导出上述全部符号，保持外部引用与 audit:shaders 零破坏对等。

import { DEFAULT_WEATHERING_PARAMS } from '../vfx/WastelandMechWeathering.js';
import { BOX_RENDER_BACKENDS } from '../box-render/BoxRenderContracts.js';
import { buildBlueNoise64x64Table } from '../box-render/BoxSceneFogNoiseAndShaders.js';
import { evaluateIgnNoiseCpu } from '../common/ShaderLibTools.js';
import {
  FT_PBR_UBER_FAMILIES,
  FT_PBR_UBER_FAMILY_LIST,
  FT_PBR_BRDF_TIERS,
  FT_PBR_SURFACE_MODES,
  resolveUberFamily,
  buildFtPbrGlsl300Shader,
  buildFtPbrWgslShader,
} from './FtPbrUberShaderSources.js';
import {
  FT_PBR_ENVIRONMENT_TEXTURE_BUDGET,
  GLSL300_FT_PBR_ENV_IBL_SH_SNIPPET,
  WGSL_FT_PBR_ENV_IBL_SH_SNIPPET,
  GLSL300_SCREEN_DOOR_DITHER_SNIPPET,
  WGSL_SCREEN_DOOR_DITHER_SNIPPET,
} from './FtPbrEnvAndDitherSnippets.js';

export {
  FT_PBR_UBER_FAMILIES,
  FT_PBR_UBER_FAMILY_LIST,
  FT_PBR_BRDF_TIERS,
  FT_PBR_SURFACE_MODES,
  resolveUberFamily,
  buildFtPbrGlsl300Shader,
  buildFtPbrWgslShader,
  FT_PBR_ENVIRONMENT_TEXTURE_BUDGET,
  GLSL300_FT_PBR_ENV_IBL_SH_SNIPPET,
  WGSL_FT_PBR_ENV_IBL_SH_SNIPPET,
  GLSL300_SCREEN_DOOR_DITHER_SNIPPET,
  WGSL_SCREEN_DOOR_DITHER_SNIPPET,
};

const PI = Math.PI;

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** 线性空间双通道法线 XY 重建 Z 分量：z = sqrt(max(0, 1 - x^2 - y^2))。 */
export function reconstructNormalFromXy(nx, ny) {
  const x = Math.max(-1, Math.min(1, sanitizeFinite(nx, 0)));
  const y = Math.max(-1, Math.min(1, sanitizeFinite(ny, 0)));
  const lenSq = x * x + y * y;
  if (lenSq >= 1.0) {
    const inv = 1 / Math.sqrt(lenSq);
    return { x: x * inv, y: y * inv, z: 0 };
  }
  return { x, y, z: Math.sqrt(Math.max(0, 1 - lenSq)) };
}

/** 将无符号 8-bit 线性双通道法线 (R, G) 解码为单位切线空间法线 (x, y, z)。 */
export function decodeNormalXyUnorm8(rByte, gByte) {
  return reconstructNormalFromXy((clamp01(rByte / 255) * 2) - 1, (clamp01(gByte / 255) * 2) - 1);
}

/** 高性价比档 BRDF：Minimalist Cook-Torrance（省 40%~50% 片元 ALU）。 */
export function minimalistCookTorrance(nh, lh, roughness) {
  const r = Math.max(0.045, clamp01(roughness));
  const a = r * r;
  const a2 = a * a;
  const nDotH = clamp01(nh);
  const lDotH = clamp01(lh);
  const d = nDotH * nDotH * (a2 - 1.0) + 1.00001;
  const lh2 = Math.max(0.1, lDotH * lDotH);
  return Math.min(100.0, Math.max(0.0, a2 / ((d * d) * lh2 * (a * 4.0 + 2.0))));
}

/** 高画质档 BRDF：完整 GGX 法线分布 × Smith-Joint 几何遮蔽项。 */
export function ggxSmithSpecular(nh, nl, nv, roughness) {
  const r = Math.max(0.045, clamp01(roughness));
  const a = r * r;
  const a2 = a * a;
  const nDotH = clamp01(nh);
  const nDotL = Math.max(1e-4, clamp01(nl));
  const nDotV = Math.max(1e-4, clamp01(nv));
  const dDenom = nDotH * nDotH * (a2 - 1.0) + 1.0;
  const D = a2 / (PI * dDenom * dDenom + 1e-7);
  const visV = nDotL * Math.sqrt(nDotV * nDotV * (1.0 - a2) + a2);
  const visL = nDotV * Math.sqrt(nDotL * nDotL * (1.0 - a2) + a2);
  const V = 0.5 / (visV + visL + 1e-5);
  return Math.min(100.0, Math.max(0.0, D * V * PI));
}

/** 各向异性高光分布：D_GGXAnisoNoPI。 */
export function dGgxAnisoNoPi(th, bh, nh, roughT, roughB) {
  const rt = Math.max(0.04, clamp01(roughT));
  const rb = Math.max(0.04, clamp01(roughB));
  const a2 = rt * rb;
  const vx = rb * th;
  const vy = rt * bh;
  const vz = a2 * clamp01(nh);
  const s = vx * vx + vy * vy + vz * vz;
  return Math.min(100.0, Math.max(0.0, (a2 * a2 * a2) / Math.max(s * s, 1e-5)));
}

/** 绒面织物分布：CharlieD(roughness, ndoth)。 */
export function charlieD(roughness, ndoth) {
  const r = Math.max(0.04, clamp01(roughness));
  const invR = 1.0 / r;
  const c = clamp01(ndoth);
  const sin2h = Math.max(1.0 - c * c, 0.0078125);
  return Math.min(100.0, Math.max(0.0, ((2.0 + invR) * Math.pow(sin2h, invR * 0.5)) / (2.0 * PI)));
}

/** HSV → RGB（[0,1]^3），用于极轻量彩虹薄膜色。 */
export function hsvToRgb(h, s, v) {
  const hue = ((h % 1) + 1) % 1;
  const sat = clamp01(s);
  const val = clamp01(v);
  const k = (n) => (n + hue * 6) % 6;
  const f = (n) => val - val * sat * Math.max(0, Math.min(k(n), 4 - k(n), 1));
  return [f(5), f(3), f(1)];
}

/** 计算视角相关薄膜彩虹色（严格位于 [0, 1]^3）。 */
export function evaluateThinFilmColor(nv, scale = 1.2, offset = 0.0, saturation = 0.85, brightness = 1.0) {
  const h = (1.0 - clamp01(nv)) * sanitizeFinite(scale, 1.2) + sanitizeFinite(offset, 0.0);
  return hsvToRgb(h, clamp01(saturation), clamp01(brightness));
}

/** 能量守恒改良版彩虹薄膜混合：out = mix(specColor, specColor * thinFilm, strength)。 */
export function applyEnergyConservingThinFilm(specColorRgb, nv, options = {}) {
  const strength = clamp01(sanitizeFinite(options.strength, 0));
  if (strength <= 1e-6) return [specColorRgb[0], specColorRgb[1], specColorRgb[2]];
  const tf = evaluateThinFilmColor(
    nv,
    options.scale ?? 1.2,
    options.offset ?? 0.0,
    options.saturation ?? 0.85,
    options.brightness ?? 1.0
  );
  return [
    specColorRgb[0] * (1 - strength) + specColorRgb[0] * tf[0] * strength,
    specColorRgb[1] * (1 - strength) + specColorRgb[1] * tf[1] * strength,
    specColorRgb[2] * (1 - strength) + specColorRgb[2] * tf[2] * strength,
  ];
}

/** CPU 同源 FT_PBR 直接光照求值。 */
export function evaluateFtPbrDirectCpu(params = {}) {
  const baseColor = params.baseColor || [0.75, 0.72, 0.68];
  const metallic = clamp01(params.metallic ?? 0.2);
  const roughness = Math.max(0.045, clamp01(params.roughness ?? 0.5));
  const surfaceMode = params.surfaceMode ?? FT_PBR_SURFACE_MODES.STANDARD;
  const brdfTier = params.brdfTier ?? FT_PBR_BRDF_TIERS.MINIMALIST_COOK_TORRANCE;

  const nl = clamp01(params.nl ?? 0.8);
  const nv = clamp01(params.nv ?? 0.7);
  const nh = clamp01(params.nh ?? 0.9);
  const lh = clamp01(params.lh ?? 0.85);
  const th = sanitizeFinite(params.th, 0.25);
  const bh = sanitizeFinite(params.bh, 0.25);
  const anisoRough = clamp01((params.anisoRough ?? 0) + 0.5);

  let specTerm = 0;
  if (surfaceMode === FT_PBR_SURFACE_MODES.ANISO) {
    specTerm = dGgxAnisoNoPi(th, bh, nh, anisoRough, 1.0 - anisoRough);
  } else if (surfaceMode === FT_PBR_SURFACE_MODES.CHARLIE) {
    specTerm = charlieD(roughness, nh);
  } else if (brdfTier === FT_PBR_BRDF_TIERS.GGX_SMITH) {
    specTerm = ggxSmithSpecular(nh, nl, nv, roughness);
  } else {
    specTerm = minimalistCookTorrance(nh, lh, roughness);
  }

  const rawSpecColor = [
    0.04 * (1 - metallic) + baseColor[0] * metallic,
    0.04 * (1 - metallic) + baseColor[1] * metallic,
    0.04 * (1 - metallic) + baseColor[2] * metallic,
  ];
  const specColor = applyEnergyConservingThinFilm(rawSpecColor, nv, params.thinFilm || {});
  const diffColor = [baseColor[0] * (1 - metallic), baseColor[1] * (1 - metallic), baseColor[2] * (1 - metallic)];
  const lightColor = params.lightColor || [1.0, 0.96, 0.9];
  const ao = clamp01(params.ao ?? 1.0);

  const outRgb = [
    (diffColor[0] + specColor[0] * specTerm) * nl * lightColor[0] + diffColor[0] * 0.22 * ao,
    (diffColor[1] + specColor[1] * specTerm) * nl * lightColor[1] + diffColor[1] * 0.22 * ao,
    (diffColor[2] + specColor[2] * specTerm) * nl * lightColor[2] + diffColor[2] * 0.22 * ao,
  ];
  return { rgb: outRgb, specTerm, rawSpecColor, specColor, diffColor };
}

/** 四参做旧桥接默认值。 */
export function createFtPbrWeatheringBridge(overrides = {}) {
  return Object.freeze({
    desatStrength: clamp01(overrides.desatStrength ?? DEFAULT_WEATHERING_PARAMS.desatStrength),
    grimeHeight: Math.max(0.05, sanitizeFinite(overrides.grimeHeight, DEFAULT_WEATHERING_PARAMS.grimeHeight)),
    rimPower: Math.max(0.5, sanitizeFinite(overrides.rimPower, DEFAULT_WEATHERING_PARAMS.rimPower)),
    rimIntensity: clamp01(overrides.rimIntensity ?? DEFAULT_WEATHERING_PARAMS.rimIntensity),
    hitFlash: clamp01(overrides.hitFlash ?? DEFAULT_WEATHERING_PARAMS.hitFlash),
  });
}

/** 生成与 box-render 管线衔接契约。 */
export function createFtPbrBoxRenderContract(backend = BOX_RENDER_BACKENDS.WEBGL2) {
  return Object.freeze({
    backend,
    opaqueColorTarget: 'sceneColorTex',
    depthTarget: 'sceneDepthTex',
    wboitTargets: Object.freeze(['wboitAccumTex', 'wboitRevealTex']),
    compositeStage: 'BoxLighting -> WBOITComposite -> BoxPostEffects',
    materialRecordBytes: 64,
  });
}

/** CPU 同源 FT_PBR 直接光照 + 统一 IBL(Top-2+Global) + SH9/SH16 环境光照求值。 */
export function evaluateFtPbrWithEnvironmentCpu(params = {}) {
  const direct = evaluateFtPbrDirectCpu(params);
  const ao = clamp01(params.ao ?? 1.0);
  const roughness = Math.max(0.045, clamp01(params.roughness ?? 0.5));
  const nv = clamp01(params.nv ?? 0.7);

  let env = params.envResult || null;
  if (!env && params.environmentProbeSystem && typeof params.environmentProbeSystem.evaluateEnvironmentAt === 'function') {
    env = params.environmentProbeSystem.evaluateEnvironmentAt({
      worldPos: params.worldPos || [0, 1, 0],
      normal: params.normal || [0, 1, 0],
      viewDir: params.viewDir || [0, 0.3, 1],
      roughness,
      mode: params.shMode,
      lanternBoost: params.lanternBoost ?? 0,
    });
  }

  const shRgb = env?.shRgb || [0.22, 0.22, 0.22];
  const iblRgb = env?.iblRgb || [0.18, 0.18, 0.18];
  const fresnel = Math.pow(1.0 - nv, 4.0);
  const a2 = roughness * roughness * roughness * roughness;
  const surfRed = 1.0 / (a2 + 1.0);
  const grazing = clamp01(1.0 - roughness + Math.max(direct.specColor[0], direct.specColor[1], direct.specColor[2]));

  const giDiff = [direct.diffColor[0] * shRgb[0] * ao, direct.diffColor[1] * shRgb[1] * ao, direct.diffColor[2] * shRgb[2] * ao];
  const giSpec = [
    iblRgb[0] * surfRed * (direct.specColor[0] + (grazing - direct.specColor[0]) * fresnel) * ao,
    iblRgb[1] * surfRed * (direct.specColor[1] + (grazing - direct.specColor[1]) * fresnel) * ao,
    iblRgb[2] * surfRed * (direct.specColor[2] + (grazing - direct.specColor[2]) * fresnel) * ao,
  ];
  const totalRgb = [
    direct.rgb[0] - direct.diffColor[0] * 0.22 * ao + giDiff[0] + giSpec[0],
    direct.rgb[1] - direct.diffColor[1] * 0.22 * ao + giDiff[1] + giSpec[1],
    direct.rgb[2] - direct.diffColor[2] * 0.22 * ao + giDiff[2] + giSpec[2],
  ];

  return { ...direct, giDiff, giSpec, totalRgb, textureBudget: FT_PBR_ENVIRONMENT_TEXTURE_BUDGET };
}

export const SCREEN_DOOR_DITHER_MODES = Object.freeze({
  IGN: 'ign',
  BLUE_NOISE_64: 'bluenoise64',
});

let cachedSharedBlueNoise64 = null;

export function getSharedScreenDoorBlueNoise64() {
  if (!cachedSharedBlueNoise64) cachedSharedBlueNoise64 = buildBlueNoise64x64Table();
  return cachedSharedBlueNoise64;
}

export const SCREEN_DOOR_DITHER_CONTRACT = Object.freeze({
  defaultMode: SCREEN_DOOR_DITHER_MODES.IGN,
  ignExtraTextureSlots: 0,
  blueNoise64ExtraVramBytes: 0,
  blueNoise64SharedBytes: 64 * 64,
  depthWriteRequired: true,
  earlyZSkipThreshold: 0.999,
  fadeSmoothSeconds: 0.15,
});

/** CPU 同源屏门 Dither 判定。 */
export function evaluateScreenDoorDitherCpu({
  fragX = 0,
  fragY = 0,
  opacity = 1.0,
  mode = SCREEN_DOOR_DITHER_MODES.IGN,
  blockPixels = 1,
} = {}) {
  const alpha = clamp01(sanitizeFinite(opacity, 1.0));
  if (alpha >= SCREEN_DOOR_DITHER_CONTRACT.earlyZSkipThreshold) {
    return { keep: true, threshold: 0, earlyZSkipped: true };
  }
  if (alpha <= 0.001) {
    return { keep: false, threshold: 1, earlyZSkipped: false };
  }
  const px = Math.floor(sanitizeFinite(fragX, 0) / Math.max(1, sanitizeFinite(blockPixels, 1)));
  const py = Math.floor(sanitizeFinite(fragY, 0) / Math.max(1, sanitizeFinite(blockPixels, 1)));
  let threshold;
  if (mode === SCREEN_DOOR_DITHER_MODES.BLUE_NOISE_64) {
    const tbl = getSharedScreenDoorBlueNoise64();
    threshold = tbl[(((py % 64) + 64) % 64) * 64 + (((px % 64) + 64) % 64)] / 255;
  } else {
    threshold = evaluateIgnNoiseCpu(px, py);
  }
  return { keep: alpha >= threshold, threshold, earlyZSkipped: false };
}
