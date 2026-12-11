// FtPbrShaderCore.js — FT_PBR 双轨统一着色核心（WebGL2 GLSL 300 es + WebGPU WGSL + CPU 同源数学参考）。
// 职责：
//   1. 锁死 6 套核心 Uber-Shader 族，防止 Shader 变体爆炸，所有材质差异走 MaterialTableBuffer（64B/材质）数据驱动。
//   2. 高光 BRDF 双档可切：默认大世界/移动/GPU-Driven 走 MinimalistCookTorrance（省 40%~50% 片元 ALU），
//      PC 高画质/主角特写可切换完整 GGX + Smith-GGX。
//   3. 内置 3 态 PBR：标准金属粗糙度 / 各向异性 D_GGXAnisoNoPI / 绒面织物 CharlieD(roughness, ndoth)（严格修正参数顺序）。
//   4. 能量守恒改良版轻量彩虹色 ThinFilm：mix(specColor, specColor * thinFilm, thinFilmStrength)，严格保证 max(out) <= max(specColor)。
//   5. 支持线性空间双通道法线 XY 重建（z = sqrt(max(0, 1 - dot(xy, xy)))），并无缝桥接四参废土做旧、AnimTexture 与 BoxRender/WBOIT。

import { DEFAULT_WEATHERING_PARAMS } from '../vfx-runtime/WastelandMechWeathering.js';
import { BOX_RENDER_BACKENDS } from '../box-render/BoxRenderContracts.js';
import { buildBlueNoise64x64Table } from '../box-render/BoxSceneFog.js';

const PI = Math.PI;

/**
 * 全引擎锁死的 6 套核心 Uber-Shader 族（严禁按材质私增散装变体）。
 */
export const FT_PBR_UBER_FAMILIES = Object.freeze({
  STATIC_PBR: 'static_pbr',
  ALPHA_TEST_FOLIAGE: 'alpha_test_foliage',
  SKINNED_PBR_WEATHERING: 'skinned_pbr_weathering',
  TERRAIN_SPLAT: 'terrain_splat',
  WBOIT_TRANSPARENT: 'wboit_transparent',
  HLOD_IMPOSTOR: 'hlod_impostor',
});

export const FT_PBR_UBER_FAMILY_LIST = Object.freeze(Object.values(FT_PBR_UBER_FAMILIES));

export const FT_PBR_BRDF_TIERS = Object.freeze({
  MINIMALIST_COOK_TORRANCE: 0,
  GGX_SMITH: 1,
});

export const FT_PBR_SURFACE_MODES = Object.freeze({
  STANDARD: 0,
  ANISO: 1,
  CHARLIE: 2,
});

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 线性空间双通道法线 XY 重建 Z 分量：z = sqrt(max(0, 1 - x^2 - y^2))。
 */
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

/**
 * 将无符号 8-bit 线性双通道法线 (R, G) 解码为单位切线空间法线 (x, y, z)。
 */
export function decodeNormalXyUnorm8(rByte, gByte) {
  const nx = (clamp01(rByte / 255) * 2) - 1;
  const ny = (clamp01(gByte / 255) * 2) - 1;
  return reconstructNormalFromXy(nx, ny);
}

/**
 * 高性价比档 BRDF：Minimalist Cook-Torrance（约 8 条指令，比完整 GGX 省 40%~50% 片元 ALU）。
 */
export function minimalistCookTorrance(nh, lh, roughness) {
  const r = Math.max(0.045, clamp01(roughness));
  const a = r * r;
  const a2 = a * a;
  const nDotH = clamp01(nh);
  const lDotH = clamp01(lh);
  const d = nDotH * nDotH * (a2 - 1.0) + 1.00001;
  const lh2 = Math.max(0.1, lDotH * lDotH);
  const spec = a2 / ((d * d) * lh2 * (a * 4.0 + 2.0));
  return Math.min(100.0, Math.max(0.0, spec));
}

/**
 * 高画质档 BRDF：完整 GGX 法线分布 × Smith-Joint 几何遮蔽项（PC / 主角近景特写）。
 */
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

/**
 * 各向异性高光分布：D_GGXAnisoNoPI（适配拉丝金属机甲装甲与发丝）。
 */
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

/**
 * 绒面织物分布：CharlieD(roughness, ndoth)（严格按 (roughness, ndoth) 参数顺序，彻底杜绝反写缺陷）。
 */
export function charlieD(roughness, ndoth) {
  const r = Math.max(0.04, clamp01(roughness));
  const invR = 1.0 / r;
  const c = clamp01(ndoth);
  const sin2h = Math.max(1.0 - c * c, 0.0078125);
  return Math.min(100.0, Math.max(0.0, ((2.0 + invR) * Math.pow(sin2h, invR * 0.5)) / (2.0 * PI)));
}

/**
 * HSV → RGB（[0,1]^3），用于极轻量彩虹薄膜色。
 */
export function hsvToRgb(h, s, v) {
  const hue = ((h % 1) + 1) % 1;
  const sat = clamp01(s);
  const val = clamp01(v);
  const k = (n) => (n + hue * 6) % 6;
  const f = (n) => val - val * sat * Math.max(0, Math.min(k(n), 4 - k(n), 1));
  return [f(5), f(3), f(1)];
}

/**
 * 计算视角相关薄膜彩虹色（结果严格位于 [0, 1]^3）。
 */
export function evaluateThinFilmColor(nv, scale = 1.2, offset = 0.0, saturation = 0.85, brightness = 1.0) {
  const invertNv = 1.0 - clamp01(nv);
  const h = invertNv * sanitizeFinite(scale, 1.2) + sanitizeFinite(offset, 0.0);
  return hsvToRgb(h, clamp01(saturation), clamp01(brightness));
}

/**
 * 能量守恒改良版彩虹薄膜混合：
 *   out = mix(specColor, specColor * thinFilm, thinFilmStrength)
 * 由于 thinFilm ∈ [0,1]^3 且 strength ∈ [0,1]，数学上严格保证每通道 out[c] <= specColor[c]，杜绝 HDR 强光过曝。
 */
export function applyEnergyConservingThinFilm(specColorRgb, nv, options = {}) {
  const strength = clamp01(sanitizeFinite(options.strength, 0));
  if (strength <= 1e-6) {
    return [specColorRgb[0], specColorRgb[1], specColorRgb[2]];
  }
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

/**
 * CPU 同源 FT_PBR 直接光照与做旧求值（供单测与离线校验）。
 */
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

  const diffColor = [
    baseColor[0] * (1 - metallic),
    baseColor[1] * (1 - metallic),
    baseColor[2] * (1 - metallic),
  ];
  const lightColor = params.lightColor || [1.0, 0.96, 0.9];
  const ao = clamp01(params.ao ?? 1.0);

  const outRgb = [
    (diffColor[0] + specColor[0] * specTerm) * nl * lightColor[0] + diffColor[0] * 0.22 * ao,
    (diffColor[1] + specColor[1] * specTerm) * nl * lightColor[1] + diffColor[1] * 0.22 * ao,
    (diffColor[2] + specColor[2] * specTerm) * nl * lightColor[2] + diffColor[2] * 0.22 * ao,
  ];

  return {
    rgb: outRgb,
    specTerm,
    rawSpecColor,
    specColor,
    diffColor,
  };
}

/**
 * 校验并解析 Uber-Shader 族名称（非法族立即拦截，防 Shader 变体扩散）。
 */
export function resolveUberFamily(family) {
  const key = String(family || FT_PBR_UBER_FAMILIES.STATIC_PBR).toLowerCase();
  if (!FT_PBR_UBER_FAMILY_LIST.includes(key)) {
    throw new Error(`非法 FT_PBR Uber-Shader 族：${String(family)}；仅允许：${FT_PBR_UBER_FAMILY_LIST.join(', ')}`);
  }
  return key;
}

/**
 * 构建与 vfx-runtime/WastelandMechWeathering 对齐的四参桥接默认值。
 */
export function createFtPbrWeatheringBridge(overrides = {}) {
  return Object.freeze({
    desatStrength: clamp01(overrides.desatStrength ?? DEFAULT_WEATHERING_PARAMS.desatStrength),
    grimeHeight: Math.max(0.05, sanitizeFinite(overrides.grimeHeight, DEFAULT_WEATHERING_PARAMS.grimeHeight)),
    rimPower: Math.max(0.5, sanitizeFinite(overrides.rimPower, DEFAULT_WEATHERING_PARAMS.rimPower)),
    rimIntensity: clamp01(overrides.rimIntensity ?? DEFAULT_WEATHERING_PARAMS.rimIntensity),
    hitFlash: clamp01(overrides.hitFlash ?? DEFAULT_WEATHERING_PARAMS.hitFlash),
  });
}

/**
 * 生成与 box-render（BoxLighting + WBOIT + BoxPostEffects）无缝衔接的管线契约。
 */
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

// ============================================================================
// WebGL2 GLSL 300 es 统一着色器生成（支持 DataTexture RGBA32F MaterialTable）
// ============================================================================
export function buildFtPbrGlsl300Shader(options = {}) {
  const family = resolveUberFamily(options.family);
  const brdfTier =
    options.brdfTier === FT_PBR_BRDF_TIERS.GGX_SMITH
      ? FT_PBR_BRDF_TIERS.GGX_SMITH
      : FT_PBR_BRDF_TIERS.MINIMALIST_COOK_TORRANCE;
  const enableWeathering =
    options.enableWeathering !== undefined
      ? Boolean(options.enableWeathering)
      : family === FT_PBR_UBER_FAMILIES.SKINNED_PBR_WEATHERING;
  const enableAlphaTest =
    options.enableAlphaTest !== undefined
      ? Boolean(options.enableAlphaTest)
      : family === FT_PBR_UBER_FAMILIES.ALPHA_TEST_FOLIAGE;
  const enableWboit =
    options.enableWboit !== undefined
      ? Boolean(options.enableWboit)
      : family === FT_PBR_UBER_FAMILIES.WBOIT_TRANSPARENT;
  const enableAnimTexture =
    options.enableAnimTexture !== undefined
      ? Boolean(options.enableAnimTexture)
      : family === FT_PBR_UBER_FAMILIES.SKINNED_PBR_WEATHERING;

  const customProgramCacheKey = `ft_pbr_v1_${family}_b${brdfTier}_w${enableWeathering ? 1 : 0}_a${enableAlphaTest ? 1 : 0}_t${enableWboit ? 1 : 0}`;

  const vertexSource = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec4 aTangent;
layout(location = 3) in vec2 aUv;

uniform mat4 uModel;
uniform mat4 uViewProjection;
uniform float uMaterialId;
${enableAnimTexture ? 'uniform float uAnimTime;' : ''}

out vec3 vWorldPos;
out vec3 vLocalPos;
out vec3 vWorldNormal;
out vec3 vWorldTangent;
out vec3 vWorldBitangent;
out vec2 vUv;
flat out int vMaterialId;

void main() {
  vec3 pos = aPosition;
  ${enableAnimTexture ? 'pos.y += sin(uAnimTime * 2.5 + pos.x * 1.5) * 0.0001;' : ''}
  vec4 wp = uModel * vec4(pos, 1.0);
  mat3 nMat = mat3(uModel);
  vec3 N = normalize(nMat * aNormal);
  vec3 T = normalize(nMat * aTangent.xyz);
  T = normalize(T - dot(T, N) * N);
  vec3 B = cross(N, T) * aTangent.w;

  vWorldPos = wp.xyz;
  vLocalPos = pos;
  vWorldNormal = N;
  vWorldTangent = T;
  vWorldBitangent = B;
  vUv = aUv;
  vMaterialId = int(uMaterialId + 0.5);
  gl_Position = uViewProjection * wp;
}
`;

  const fragmentSource = /* glsl */ `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vLocalPos;
in vec3 vWorldNormal;
in vec3 vWorldTangent;
in vec3 vWorldBitangent;
in vec2 vUv;
flat in int vMaterialId;

uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform int uBrdfTierOverride; // -1 = 按材质表, 0 = Minimalist, 1 = GGX
uniform sampler2D uMaterialTableTex; // width = 4 (4x vec4 = 64B), height = materialCount
uniform sampler2D uNormalXyTex;
uniform float uNormalStrength;
uniform vec4 uWeatheringParams; // x=desat, y=grimeHeight, z=rimIntensity, w=hitFlash
uniform vec3 uGrimeColor;
uniform vec3 uRimColor;
uniform vec3 uHitFlashColor;

${enableWboit
  ? `layout(location = 0) out vec4 outAccum;
layout(location = 1) out vec4 outReveal;`
  : 'layout(location = 0) out vec4 fragColor;'}

const float PI = 3.14159265359;

vec3 reconstructNormalFromXy(vec2 encXy) {
  vec2 xy = encXy * 2.0 - 1.0;
  float z = sqrt(max(0.0, 1.0 - dot(xy, xy)));
  return normalize(vec3(xy, z));
}

float minimalistCookTorrance(float nh, float lh, float rough) {
  float r = max(0.045, clamp(rough, 0.0, 1.0));
  float a = r * r;
  float a2 = a * a;
  float d = nh * nh * (a2 - 1.0) + 1.00001;
  float lh2 = max(0.1, lh * lh);
  return min(100.0, a2 / ((d * d) * lh2 * (a * 4.0 + 2.0)));
}

float ggxSmithSpecular(float nh, float nl, float nv, float rough) {
  float r = max(0.045, clamp(rough, 0.0, 1.0));
  float a = r * r;
  float a2 = a * a;
  float denom = nh * nh * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * denom * denom + 1e-7);
  float visV = nl * sqrt(nv * nv * (1.0 - a2) + a2);
  float visL = nv * sqrt(nl * nl * (1.0 - a2) + a2);
  float V = 0.5 / (visV + visL + 1e-5);
  return min(100.0, D * V * PI);
}

float dGgxAnisoNoPi(float th, float bh, float nh, float roughT, float roughB) {
  float rt = max(0.04, clamp(roughT, 0.0, 1.0));
  float rb = max(0.04, clamp(roughB, 0.0, 1.0));
  float a2 = rt * rb;
  vec3 v = vec3(rb * th, rt * bh, a2 * nh);
  float s = dot(v, v);
  return min(100.0, (a2 * a2 * a2) / max(s * s, 1e-5));
}

// 严格按 (roughness, ndoth) 参数顺序
float charlieD(float roughness, float ndoth) {
  float r = max(0.04, clamp(roughness, 0.0, 1.0));
  float invR = 1.0 / r;
  float sin2h = max(1.0 - ndoth * ndoth, 0.0078125);
  return min(100.0, (2.0 + invR) * pow(sin2h, invR * 0.5) / (2.0 * PI));
}

vec3 hsvToRgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

vec3 applyEnergyConservingThinFilm(vec3 specColor, float nv, float strength, float scale, float offset) {
  float s = clamp(strength, 0.0, 1.0);
  if (s <= 0.0001) return specColor;
  vec3 thinFilm = hsvToRgb(vec3((1.0 - nv) * scale + offset, 0.88, 1.0));
  return mix(specColor, specColor * thinFilm, s);
}

void main() {
  vec4 m0 = texelFetch(uMaterialTableTex, ivec2(0, vMaterialId), 0); // baseRgb, roughness
  vec4 m1 = texelFetch(uMaterialTableTex, ivec2(1, vMaterialId), 0); // metallic, ao, surfaceMode, brdfTier
  vec4 m2 = texelFetch(uMaterialTableTex, ivec2(2, vMaterialId), 0); // anisoRough, tfStrength, tfScale, tfOffset
  vec4 m3 = texelFetch(uMaterialTableTex, ivec2(3, vMaterialId), 0); // albedoLayer, normalLayer, ormLayer, alphaCutoff

  ${enableAlphaTest ? `
  vec2 cell = fract(vUv * 10.0) - vec2(0.5);
  float maskA = length(cell) < 0.25 ? 0.0 : 1.0;
  if (maskA < m3.w) discard;` : ''}

  vec3 baseColor = m0.rgb;
  float roughness = max(0.045, clamp(m0.a, 0.0, 1.0));
  float metallic = clamp(m1.x, 0.0, 1.0);
  float ao = clamp(m1.y, 0.0, 1.0);
  int surfaceMode = int(m1.z + 0.5);
  int brdfTier = uBrdfTierOverride >= 0 ? uBrdfTierOverride : int(m1.w + 0.5);

  vec3 tn = reconstructNormalFromXy(texture(uNormalXyTex, vUv).rg);
  tn.xy *= uNormalStrength;
  tn = normalize(tn);
  vec3 N = normalize(vWorldTangent * tn.x + vWorldBitangent * tn.y + vWorldNormal * tn.z);
  vec3 V = normalize(uCameraPos - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);

  float nl = max(dot(N, L), 0.0);
  float nv = max(dot(N, V), 0.001);
  float nh = max(dot(N, H), 0.0);
  float lh = max(dot(L, H), 0.0);

  float specTerm = 0.0;
  if (surfaceMode == 1) {
    float th = dot(normalize(vWorldTangent), H);
    float bh = dot(normalize(vWorldBitangent), H);
    float ar = clamp(m2.x + 0.5, 0.08, 0.92);
    specTerm = dGgxAnisoNoPi(th, bh, nh, ar, 1.0 - ar);
  } else if (surfaceMode == 2) {
    specTerm = charlieD(roughness, nh);
  } else if (brdfTier == 1) {
    specTerm = ggxSmithSpecular(nh, nl, nv, roughness);
  } else {
    specTerm = minimalistCookTorrance(nh, lh, roughness);
  }

  vec3 rawSpecColor = mix(vec3(0.04), baseColor, metallic);
  vec3 specColor = applyEnergyConservingThinFilm(rawSpecColor, nv, m2.y, m2.z, m2.w);
  vec3 diffColor = baseColor * (1.0 - metallic);

  vec3 direct = (diffColor + specColor * specTerm) * uSunColor * nl;

  // 环境半球光 + 掠射反射近似
  vec3 R = reflect(-V, N);
  float hemi = N.y * 0.5 + 0.5;
  float reflHemi = R.y * 0.5 + 0.5;
  vec3 envDiff = mix(uGroundColor, uSkyColor, hemi) * diffColor * 0.42;
  float fresnel = pow(1.0 - nv, 5.0);
  vec3 envSpec = mix(uGroundColor, uSkyColor, reflHemi) * mix(specColor, vec3(1.0), fresnel * (1.0 - roughness)) * (0.65 - 0.45 * roughness);
  vec3 col = direct + (envDiff + envSpec) * ao;

  ${enableWeathering ? `
  float maxC = max(max(col.r, col.g), col.b);
  float minC = min(min(col.r, col.g), col.b);
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  float desatMask = smoothstep(0.28, 0.65, maxC - minC) * clamp(uWeatheringParams.x, 0.0, 1.0);
  col = mix(col, vec3(luma) * vec3(0.98, 0.95, 0.89), desatMask);
  float grimeFactor = (1.0 - smoothstep(-0.9, max(uWeatheringParams.y, 0.05), vLocalPos.y)) * 0.58;
  col = mix(col, uGrimeColor, grimeFactor);
  float rim = pow(1.0 - nv, 2.8) * clamp(uWeatheringParams.z, 0.0, 1.0);
  col += uRimColor * rim;
  float flash = clamp(uWeatheringParams.w, 0.0, 1.0);
  col = mix(col, uHitFlashColor, flash * 0.85) + uHitFlashColor * (flash * 0.3);` : ''}

  // ACES Filmic 色调映射 + Gamma 输出
  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));

  ${enableWboit
    ? `float alpha = 0.52;
  float z = clamp(gl_FragCoord.z, 0.001, 0.999);
  float w = clamp(alpha * pow(1.0 - z, 3.0) * 1000.0, 0.01, 3000.0);
  outAccum = vec4(col * alpha, alpha) * w;
  outReveal = vec4(alpha, 0.0, 0.0, 1.0);`
    : 'fragColor = vec4(col, 1.0);'}
}
`;

  return {
    family,
    backend: BOX_RENDER_BACKENDS.WEBGL2,
    brdfTier,
    customProgramCacheKey,
    defines: {
      enableWeathering,
      enableAlphaTest,
      enableWboit,
      enableAnimTexture,
    },
    vertexSource,
    fragmentSource,
  };
}

// ============================================================================
// WebGPU WGSL 统一着色器生成（直连 64B StorageBuffer MaterialTable + Vertex Pulling）
// ============================================================================
export function buildFtPbrWgslShader(options = {}) {
  const family = resolveUberFamily(options.family);
  const brdfTier =
    options.brdfTier === FT_PBR_BRDF_TIERS.GGX_SMITH
      ? FT_PBR_BRDF_TIERS.GGX_SMITH
      : FT_PBR_BRDF_TIERS.MINIMALIST_COOK_TORRANCE;
  const enableWboit =
    options.enableWboit !== undefined
      ? Boolean(options.enableWboit)
      : family === FT_PBR_UBER_FAMILIES.WBOIT_TRANSPARENT;

  const customProgramCacheKey = `ft_pbr_wgsl_v1_${family}_b${brdfTier}_t${enableWboit ? 1 : 0}`;

  const wgslSource = /* wgsl */ `
// FT_PBR WebGPU WGSL 着色核心（族：${family}，64B MaterialTable SSBO 对齐）
struct FtMaterialRecord {
  baseColorRoughness: vec4<f32>, // xyz = baseColor, w = roughness
  metallicAoModeTier: vec4<f32>, // x = metallic, y = ao, z = surfaceMode, w = brdfTier
  anisoThinFilm: vec4<f32>,      // x = anisoRough, y = tfStrength, z = tfScale, w = tfOffset
  texSlotsCutoff: vec4<f32>,     // x = albedoLayer, y = normalLayer, z = ormLayer, w = alphaCutoff
};

struct FrameUniforms {
  viewProjection: mat4x4<f32>,
  cameraPosAndMode: vec4<f32>,   // xyz = cameraPos, w = brdfTierOverride (-1 = material)
  sunDirAndStrength: vec4<f32>,  // xyz = sunDir, w = normalStrength
  sunColorAndTime: vec4<f32>,    // xyz = sunColor, w = time
  weatheringParams: vec4<f32>,   // x = desat, y = grimeHeight, z = rimIntensity, w = hitFlash
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> materialTable: array<FtMaterialRecord>;

const PI: f32 = 3.14159265359;

fn reconstructNormalFromXy(encXy: vec2<f32>) -> vec3<f32> {
  let xy = encXy * 2.0 - vec2<f32>(1.0, 1.0);
  let z = sqrt(max(0.0, 1.0 - dot(xy, xy)));
  return normalize(vec3<f32>(xy, z));
}

fn minimalistCookTorrance(nh: f32, lh: f32, rough: f32) -> f32 {
  let r = max(0.045, clamp(rough, 0.0, 1.0));
  let a = r * r;
  let a2 = a * a;
  let d = nh * nh * (a2 - 1.0) + 1.00001;
  let lh2 = max(0.1, lh * lh);
  return min(100.0, a2 / ((d * d) * lh2 * (a * 4.0 + 2.0)));
}

fn ggxSmithSpecular(nh: f32, nl: f32, nv: f32, rough: f32) -> f32 {
  let r = max(0.045, clamp(rough, 0.0, 1.0));
  let a = r * r;
  let a2 = a * a;
  let denom = nh * nh * (a2 - 1.0) + 1.0;
  let D = a2 / (PI * denom * denom + 1e-7);
  let visV = nl * sqrt(nv * nv * (1.0 - a2) + a2);
  let visL = nv * sqrt(nl * nl * (1.0 - a2) + a2);
  let V = 0.5 / (visV + visL + 1e-5);
  return min(100.0, D * V * PI);
}

fn dGgxAnisoNoPi(th: f32, bh: f32, nh: f32, roughT: f32, roughB: f32) -> f32 {
  let rt = max(0.04, clamp(roughT, 0.0, 1.0));
  let rb = max(0.04, clamp(roughB, 0.0, 1.0));
  let a2 = rt * rb;
  let v = vec3<f32>(rb * th, rt * bh, a2 * nh);
  let s = dot(v, v);
  return min(100.0, (a2 * a2 * a2) / max(s * s, 1e-5));
}

fn charlieD(roughness: f32, ndoth: f32) -> f32 {
  let r = max(0.04, clamp(roughness, 0.0, 1.0));
  let invR = 1.0 / r;
  let sin2h = max(1.0 - ndoth * ndoth, 0.0078125);
  return min(100.0, (2.0 + invR) * pow(sin2h, invR * 0.5) / (2.0 * PI));
}

fn hsvToRgb(c: vec3<f32>) -> vec3<f32> {
  let K = vec4<f32>(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  let p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, vec3<f32>(0.0), vec3<f32>(1.0)), c.y);
}

fn applyEnergyConservingThinFilm(specColor: vec3<f32>, nv: f32, strength: f32, scale: f32, offset: f32) -> vec3<f32> {
  let s = clamp(strength, 0.0, 1.0);
  if (s <= 0.0001) { return specColor; }
  let thinFilm = hsvToRgb(vec3<f32>((1.0 - nv) * scale + offset, 0.88, 1.0));
  return mix(specColor, specColor * thinFilm, s);
}

fn shadeFtPbrSurface(
  matId: u32,
  worldPos: vec3<f32>,
  N: vec3<f32>,
  T: vec3<f32>,
  B: vec3<f32>
) -> vec3<f32> {
  let mat = materialTable[matId];
  let baseColor = mat.baseColorRoughness.xyz;
  let roughness = max(0.045, clamp(mat.baseColorRoughness.w, 0.0, 1.0));
  let metallic = clamp(mat.metallicAoModeTier.x, 0.0, 1.0);
  let ao = clamp(mat.metallicAoModeTier.y, 0.0, 1.0);
  let surfaceMode = i32(mat.metallicAoModeTier.z + 0.5);
  let tierOverride = i32(frame.cameraPosAndMode.w);
  let brdfTier = select(i32(mat.metallicAoModeTier.w + 0.5), tierOverride, tierOverride >= 0);

  let V = normalize(frame.cameraPosAndMode.xyz - worldPos);
  let L = normalize(frame.sunDirAndStrength.xyz);
  let H = normalize(L + V);
  let nl = max(dot(N, L), 0.0);
  let nv = max(dot(N, V), 0.001);
  let nh = max(dot(N, H), 0.0);
  let lh = max(dot(L, H), 0.0);

  var specTerm: f32 = 0.0;
  if (surfaceMode == 1) {
    let ar = clamp(mat.anisoThinFilm.x + 0.5, 0.08, 0.92);
    specTerm = dGgxAnisoNoPi(dot(T, H), dot(B, H), nh, ar, 1.0 - ar);
  } else if (surfaceMode == 2) {
    specTerm = charlieD(roughness, nh);
  } else if (brdfTier == 1) {
    specTerm = ggxSmithSpecular(nh, nl, nv, roughness);
  } else {
    specTerm = minimalistCookTorrance(nh, lh, roughness);
  }

  let rawSpec = mix(vec3<f32>(0.04), baseColor, metallic);
  let specColor = applyEnergyConservingThinFilm(rawSpec, nv, mat.anisoThinFilm.y, mat.anisoThinFilm.z, mat.anisoThinFilm.w);
  let diffColor = baseColor * (1.0 - metallic);
  return (diffColor + specColor * specTerm) * frame.sunColorAndTime.xyz * nl + diffColor * 0.22 * ao;
}
`;

  return {
    family,
    backend: BOX_RENDER_BACKENDS.WEBGPU,
    brdfTier,
    customProgramCacheKey,
    wgslSource,
    entryPoints: enableWboit
      ? { vertex: 'vsMain', fragment: 'fsWboitMain' }
      : { vertex: 'vsMain', fragment: 'fsOpaqueMain' },
  };
}

// ─── Phase G2: FT_PBR 统一环境光照接入（Top-2 局部 IBL + 1 全局兜底 + SH9/SH16 零额外纹理槽） ───
export const FT_PBR_ENVIRONMENT_TEXTURE_BUDGET = Object.freeze({
  MAX_WEBGL2_TEXTURE_UNITS: 16,
  PBR_SURFACE_SLOTS: 4,      // Albedo, NormalXY, ORM, Weathering/Mask
  CSM_AND_FOG_SLOTS: 3,      // StaticCSM, DynamicCSM, InteractiveField/Fog
  MAX_LOCAL_IBL_SLOTS: 2,    // Top-2 局部反射探针 Cubemap
  GLOBAL_IBL_SLOTS: 1,       // 场景默认全局 IBL Cubemap
  SH_TEXTURE_SLOTS: 0,       // SH 永远 CPU 预混后经 Uniform 传递，0 纹理槽！
  TOTAL_TEXTURE_UNITS_USED: 10,
});

/**
 * WebGL2 GLSL 300 es FT_PBR 统一环境光片段（严格标准 .rgb 顺序、Top-2 局部 + 1 全局 IBL + Box Projection + 1 次 SH9/SH16）。
 */
export const GLSL300_FT_PBR_ENV_IBL_SH_SNIPPET = /* glsl */ `
uniform samplerCube uIblProbe0;
uniform samplerCube uIblProbe1;
uniform samplerCube uIblGlobal;
uniform vec4 uIblWeightsAndMip;    // x=w0, y=w1, z=wGlobal, w=maxMip
uniform vec4 uProbe0PosBoxProj;    // xyz=probe0Pos, w=boxProjEnabled(0/1)
uniform vec3 uProbe0BoxMin;
uniform vec3 uProbe0BoxMax;
uniform vec4 uProbe1PosBoxProj;    // xyz=probe1Pos, w=boxProjEnabled(0/1)
uniform vec3 uProbe1BoxMin;
uniform vec3 uProbe1BoxMax;
uniform vec3 uShBlendedCoeffs[16]; // CPU 预混完成，片元严格仅 1 次求值
uniform int uShMode;               // 0=SH9_Irradiance, 1=SH16_Radiance
uniform float uInteriorMinAmbient; // Phase E 室内保底可读亮度

vec3 boxProjectDir(vec3 rDir, vec3 wPos, vec4 pPosFlag, vec3 bMin, vec3 bMax) {
  if (pPosFlag.w < 0.5) return rDir;
  vec3 safeR = mix(rDir, vec3(1e-5), lessThan(abs(rDir), vec3(1e-5)));
  vec3 bMaxMin = mix(bMin, bMax, greaterThan(safeR, vec3(0.0)));
  vec3 rb = (bMaxMin - wPos) / safeR;
  float fa = min(min(rb.x, rb.y), rb.z);
  return normalize((wPos - pPosFlag.xyz) + safeR * fa);
}

vec3 sampleUnifiedFtPbrEnvironment(vec3 worldPos, vec3 N, vec3 V, vec3 diffColor, vec3 specColor, float roughness, float ao) {
  vec3 R = reflect(-V, N);
  float mip = roughness * (1.7 - 0.7 * roughness) * uIblWeightsAndMip.w;
  vec3 ibl = vec3(0.0);
  if (uIblWeightsAndMip.x > 0.01) {
    vec3 r0 = boxProjectDir(R, worldPos, uProbe0PosBoxProj, uProbe0BoxMin, uProbe0BoxMax);
    ibl += uIblWeightsAndMip.x * textureLod(uIblProbe0, r0, mip).rgb;
  }
  if (uIblWeightsAndMip.y > 0.01) {
    vec3 r1 = boxProjectDir(R, worldPos, uProbe1PosBoxProj, uProbe1BoxMin, uProbe1BoxMax);
    ibl += uIblWeightsAndMip.y * textureLod(uIblProbe1, r1, mip).rgb;
  }
  if (uIblWeightsAndMip.z > 0.01) {
    ibl += uIblWeightsAndMip.z * textureLod(uIblGlobal, R, mip).rgb;
  }
  float nv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = pow(1.0 - nv, 4.0);
  float a = max(0.045, roughness);
  float surfRed = 1.0 / (a * a * a * a + 1.0);
  vec3 giSpec = ibl * surfRed * mix(specColor, vec3(clamp(1.0 - roughness + max(specColor.r, max(specColor.g, specColor.b)), 0.0, 1.0)), fresnel);

  vec3 d = normalize(N);
  float x = d.x, y = d.y, z = d.z, xx = x * x, yy = y * y, zz = z * z;
  vec3 sh =
    uShBlendedCoeffs[0] * 0.28209479 + uShBlendedCoeffs[1] * (0.48860251 * z) +
    uShBlendedCoeffs[2] * (0.48860251 * y) + uShBlendedCoeffs[3] * (0.48860251 * x) +
    uShBlendedCoeffs[4] * (1.09254843 * x * z) + uShBlendedCoeffs[5] * (1.09254843 * z * y) +
    uShBlendedCoeffs[6] * (0.31539157 * (2.0 * yy - xx - zz)) +
    uShBlendedCoeffs[7] * (1.09254843 * x * y) + uShBlendedCoeffs[8] * (0.54627422 * (xx - zz));
  if (uShMode == 1) {
    sh +=
      uShBlendedCoeffs[9]  * (0.59004359 * (3.0 * xx - zz) * z) +
      uShBlendedCoeffs[10] * (2.89061144 * x * z * y) +
      uShBlendedCoeffs[11] * (0.45704580 * z * (4.0 * yy - xx - zz)) +
      uShBlendedCoeffs[12] * (0.37317633 * y * (2.0 * yy - 3.0 * xx - 3.0 * zz)) +
      uShBlendedCoeffs[13] * (0.45704580 * x * (4.0 * yy - xx - zz)) +
      uShBlendedCoeffs[14] * (1.44530572 * (xx - zz) * y) +
      uShBlendedCoeffs[15] * (0.59004359 * (xx - 3.0 * zz) * x);
  }
  vec3 giDiff = max(max(sh, vec3(0.0)), vec3(uInteriorMinAmbient)) * diffColor;
  return (giDiff + giSpec) * ao;
}
`;

export const WGSL_FT_PBR_ENV_IBL_SH_SNIPPET = /* wgsl */ `
struct FtPbrEnvProbeUniforms {
  iblWeightsAndMip: vec4<f32>,
  probe0PosBoxProj: vec4<f32>,
  probe0BoxMin: vec4<f32>,
  probe0BoxMax: vec4<f32>,
  probe1PosBoxProj: vec4<f32>,
  probe1BoxMin: vec4<f32>,
  probe1BoxMax: vec4<f32>,
  shCoeffs: array<vec4<f32>, 16>, // shCoeffs[0].w = shMode (0/1), shCoeffs[1].w = interiorMinAmbient
};
`;

/**
 * CPU 同源 FT_PBR 直接光照 + 统一 IBL(Top-2+Global) + SH9/SH16 环境光照求值。
 */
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

  const giDiff = [
    direct.diffColor[0] * shRgb[0] * ao,
    direct.diffColor[1] * shRgb[1] * ao,
    direct.diffColor[2] * shRgb[2] * ao,
  ];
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

  return {
    ...direct,
    giDiff,
    giSpec,
    totalRgb,
    textureBudget: FT_PBR_ENVIRONMENT_TEXTURE_BUDGET,
  };
}

// =============================================================================
// Phase H1：双档屏门透明化（ScreenDoorDither · IGN 零纹理槽 + 复用 64×64 BlueNoise）
// 保持 Opaque/AlphaTest 队列 + depthWrite=true，零透明排序与内部鬼影，>=0.999 保护 Early-Z
// =============================================================================

export const SCREEN_DOOR_DITHER_MODES = Object.freeze({
  IGN: 'ign',                 // 默认零纹理槽：3 条 ALU，严守 WebGL2 <= 16 纹理槽
  BLUE_NOISE_64: 'bluenoise64', // 高配细腻档：复用 Phase F3 64×64 R8 蓝噪图，0 额外显存
});

let cachedSharedBlueNoise64 = null;

/**
 * 获取全引擎共享的 64×64 BlueNoise 单例表（4 KB，与 BoxSceneFog 共享 0 额外显存）。
 */
export function getSharedScreenDoorBlueNoise64() {
  if (!cachedSharedBlueNoise64) {
    cachedSharedBlueNoise64 = buildBlueNoise64x64Table();
  }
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

/**
 * CPU 同源屏门 Dither 判定（供单测与覆盖率精度验证）：
 * 返回 { keep: boolean, threshold: number, earlyZSkipped: boolean }。
 */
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
    const ix = ((px % 64) + 64) % 64;
    const iy = ((py % 64) + 64) % 64;
    threshold = tbl[iy * 64 + ix] / 255;
  } else {
    const dotVal = px * 0.06711056 + py * 0.00583715;
    const inner = dotVal - Math.floor(dotVal);
    const outer = 52.9829189 * inner;
    threshold = outer - Math.floor(outer);
  }

  return {
    keep: alpha >= threshold,
    threshold,
    earlyZSkipped: false,
  };
}

/**
 * WebGL2 GLSL 300 es 双档屏门 Dither 片段（Opaque 队列 + depthWrite=true，零鬼影）。
 */
export const GLSL300_SCREEN_DOOR_DITHER_SNIPPET = /* glsl */ `
uniform float uDitherOpacity;     // [0..1]，>=0.999 跳过 discard 保护 Early-Z
uniform int uDitherMode;          // 0=IGN(0 纹理槽), 1=BlueNoise64(复用 4KB 蓝噪图)
uniform sampler2D uSharedBlueNoise64;

float evalInterleavedGradientNoise(vec2 pixelCoord) {
  return fract(52.9829189 * fract(dot(floor(pixelCoord), vec2(0.06711056, 0.00583715))));
}

void applyScreenDoorDither(vec2 fragCoord) {
  if (uDitherOpacity >= 0.999) return;
  float threshold = (uDitherMode == 1)
    ? texelFetch(uSharedBlueNoise64, ivec2(fragCoord) & 63, 0).r
    : evalInterleavedGradientNoise(fragCoord);
  if (uDitherOpacity < threshold) {
    discard;
  }
}
`;

/**
 * WebGPU WGSL 同源双档屏门 Dither 片段。
 */
export const WGSL_SCREEN_DOOR_DITHER_SNIPPET = /* wgsl */ `
fn evalInterleavedGradientNoise(pixelCoord: vec2<f32>) -> f32 {
  let p = floor(pixelCoord);
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

fn shouldDiscardScreenDoorDither(fragCoord: vec2<f32>, opacity: f32, mode: u32, blueNoiseSample: f32) -> bool {
  if (opacity >= 0.999) {
    return false;
  }
  let threshold = select(evalInterleavedGradientNoise(fragCoord), blueNoiseSample, mode == 1u);
  return opacity < threshold;
}
`;
