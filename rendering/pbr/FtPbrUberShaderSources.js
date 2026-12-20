// FtPbrUberShaderSources.js — FT_PBR 双轨 GLSL 300 es + WebGPU WGSL Uber-Shader 源码构建子单元（SPEC-ENG-KISS-001 <=420L）。
// 由 FtPbrShaderCore.js 拆分并 100% 重导出，保证外部导入与 audit:shaders 零破坏对等。

import { BOX_RENDER_BACKENDS } from '../box-render/BoxRenderContracts.js';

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

export function resolveUberFamily(family) {
  const key = String(family || FT_PBR_UBER_FAMILIES.STATIC_PBR).toLowerCase();
  if (!FT_PBR_UBER_FAMILY_LIST.includes(key)) {
    throw new Error(`非法 FT_PBR Uber-Shader 族：${String(family)}；仅允许：${FT_PBR_UBER_FAMILY_LIST.join(', ')}`);
  }
  return key;
}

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
uniform int uBrdfTierOverride;
uniform sampler2D uMaterialTableTex;
uniform sampler2D uNormalXyTex;
uniform float uNormalStrength;
uniform vec4 uWeatheringParams;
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
  vec4 m0 = texelFetch(uMaterialTableTex, ivec2(0, vMaterialId), 0);
  vec4 m1 = texelFetch(uMaterialTableTex, ivec2(1, vMaterialId), 0);
  vec4 m2 = texelFetch(uMaterialTableTex, ivec2(2, vMaterialId), 0);
  vec4 m3 = texelFetch(uMaterialTableTex, ivec2(3, vMaterialId), 0);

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
    defines: { enableWeathering, enableAlphaTest, enableWboit, enableAnimTexture },
    vertexSource,
    fragmentSource,
  };
}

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
struct FtMaterialRecord {
  baseColorRoughness: vec4<f32>,
  metallicAoModeTier: vec4<f32>,
  anisoThinFilm: vec4<f32>,
  texSlotsCutoff: vec4<f32>,
};

struct FrameUniforms {
  viewProjection: mat4x4<f32>,
  cameraPosAndMode: vec4<f32>,
  sunDirAndStrength: vec4<f32>,
  sunColorAndTime: vec4<f32>,
  weatheringParams: vec4<f32>,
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

fn shadeFtPbrSurface(matId: u32, worldPos: vec3<f32>, N: vec3<f32>, T: vec3<f32>, B: vec3<f32>) -> vec3<f32> {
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
