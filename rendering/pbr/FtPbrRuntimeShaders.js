// FtPbrRuntimeShaders.js — FT_PBR 零妥协运行期双轨着色器（WebGL2 GLSL 300 es + WebGPU WGSL + Three.js 线性光照单入口，FTEngine v0.6.4.0 · PM-SH16-01/02/04/05 · <= 390L）。
// 严守 M-20261215-ARCH3 + 决策 #84 B2 + 决策 #89 PM-SH16-01~05 物理明暗与正交 GI 红线：
//   1. 双面法线保活：Three.js DOUBLE_SIDED 已自带 faceDirection 翻转，仅 #ifndef DOUBLE_SIDED 时补翻防双重翻转；世界法线显式 gl_FrontFacing ? N : -N；
//   2. 漫射 Ambient Probe（SH16 默认 / SH9 热切 / Off 诚实归零）与镜面 Reflection Probe（PMREM IBL）在 #include <lights_fragment_maps> 严格正交分工，严禁双加抬灰；
//   3. 全光照严守线性空间，严禁在 <tonemapping_fragment>/<colorspace_fragment> 之后叠加或 max() 平切抹平 90° 墙角；
//   4. 零多重 onBeforeCompile 冲突、0 额外 SH/Dither 纹理槽、严保非透明材质 depthWrite=true。

import { GLSL300_COMMON_IGN_SNIPPET } from '../common/ShaderLibTools.js';
import { GLSL300_SH_EVAL_SNIPPET } from '../sky/SphericalHarmonicsCore.js';
import { GLSL300_FT_PBR1_CORE_SNIPPET, WGSL_FT_PBR_RUNTIME_SHADER } from './FtPbrPbr1Snippets.js';
import { GLSL300_FT_PBR_LOCAL_LIGHTS_SNIPPET } from './FtPbrLocalLightsSnippet.js';

export { WGSL_FT_PBR_RUNTIME_SHADER };

/**
 * 独立可编译/成对链接的 FT_PBR 运行期顶点着色器（GLSL 300 es，纳入 audit:shaders 真 WebGL2 gl.linkProgram 门禁）。
 */
export const THREE_GLSL3_FT_PBR_RUNTIME_VERT = /* glsl */ `
precision highp float;
precision highp int;

uniform vec3 uVertexColorTint;
uniform float uUseVertexColors;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec2 vUv;
out vec3 vVertexColor;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  vUv = uv;
  vVertexColor = mix(vec3(1.0), uVertexColorTint, clamp(uUseVertexColors, 0.0, 1.0));
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

/**
 * 独立可编译/成对链接的 FT_PBR 运行期片元着色器（GLSL 300 es：双面法线 + 双档 BRDF + SH16 默认/SH9 球谐 GI + 雨雪 + 双法线 Detail + 三层 4S + 0 槽 IGN Dither）。
 */
export const THREE_GLSL3_FT_PBR_RUNTIME_FRAG = /* glsl */ `
precision highp float;
precision highp int;

uniform sampler2D uAlbedoMap;
uniform sampler2D uOrmMap;
uniform sampler2D uNormalMap;
uniform vec3 uBaseColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uShAmbient;
uniform vec3 uFtShCoeffs[16];
uniform float uFtShEnabled;
uniform float uFtShMode;
uniform float uFtShIntensity;
uniform float uFtIblIntensity;
uniform vec3 uCameraPos;
uniform float uBrdfTier;
uniform float uRoughnessFactor;
uniform float uMetalnessFactor;
uniform float uRainWetness;
uniform float uSnowAmount;
uniform float uDetailNormalStrength;
uniform float uDetailScale;
uniform float uSssStrength;
uniform vec3 uSssTint;
uniform float uSssWrap;
uniform float uSssBackStrength;
uniform float uPbrMode;
uniform vec4 uAnisoParams;
uniform vec3 uSheenColor;
uniform vec4 uThinFilmParams;
uniform float uThinFilmStrength;
uniform float uInteriorFloor;
uniform float uDitherOpacity;
uniform float uDitherMinOpacity;
uniform float uHitFlash;
uniform float uBloomMask;
uniform float uDoubleSided;
uniform vec4 uFtFogColorDensity;
uniform vec4 uFtBentNormalAndSpecAa; // xyz=bentNormal(len>0.05启用), w=specAaMode(0=默认1.0启用, <0关闭, >0显式强度)
in vec3 vWorldPos; in vec3 vWorldNormal; in vec2 vUv; in vec3 vVertexColor;
out vec4 fragColor;
${GLSL300_COMMON_IGN_SNIPPET}
${GLSL300_SH_EVAL_SNIPPET}
${GLSL300_FT_PBR1_CORE_SNIPPET}
${GLSL300_FT_PBR_LOCAL_LIGHTS_SNIPPET}
float ftMinimalistSpec(float ndh, float ldh, float rough) {
  float r = max(0.045, rough); float a = r * r; float a2 = a * a;
  float d = ndh * ndh * (a2 - 1.0) + 1.00001;
  return clamp(a2 / ((d * d) * max(0.1, ldh * ldh) * (a * 4.0 + 2.0)), 0.0, 32.0);
}
float ftGgxSpec(float ndh, float ndv, float ndl, float rough) {
  float r = max(0.045, rough); float a = r * r; float a2 = a * a;
  float denom = ndh * ndh * (a2 - 1.0) + 1.0;
  float D = a2 / max(3.14159265 * denom * denom, 1e-5);
  float k = (r + 1.0) * (r + 1.0) * 0.125;
  float gv = ndv / max(ndv * (1.0 - k) + k, 1e-4);
  float gl = ndl / max(ndl * (1.0 - k) + k, 1e-4);
  return clamp((D * gv * gl) / max(4.0 * ndv * ndl, 1e-4), 0.0, 32.0);
}

void main() {
  // 纯不透明通道严禁任何 discard/clip 指令（保移动端 TBDR 100% 硬件 Early-Z；裁剪与屏门 Dither 独立归属 FT_PBR_ALPHA_CUTOUT_DITHER 变体）
  vec3 N = normalize(vWorldNormal);
  if (uDoubleSided > 0.5) { N = gl_FrontFacing ? N : -N; }
  vec3 refUp = abs(N.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 T = normalize(cross(refUp, N));
  vec3 B = cross(N, T);
  vec3 V = normalize(uCameraPos - vWorldPos);

  vec2 sampleUv = vUv;
  if (uAnisoParams.w > 0.0004) {
    vec3 viewDirTS = normalize(vec3(dot(V, T), dot(V, B), dot(V, N)));
    sampleUv = ftSimpleParallaxUv(uAlbedoMap, vUv, viewDirTS, uAnisoParams.w, 3);
  }

  vec4 albedoSample = texture(uAlbedoMap, sampleUv);
  vec3 orm = texture(uOrmMap, sampleUv).rgb;
  vec4 dualNorm = texture(uNormalMap, sampleUv);

  vec3 baseAlbedo = albedoSample.rgb * uBaseColor * vVertexColor;
  float ao = orm.r;
  float roughness = clamp(orm.g * uRoughnessFactor, 0.045, 1.0);
  float metalness = clamp(orm.b * uMetalnessFactor, 0.0, 1.0);

  if (uDetailNormalStrength > 0.001) {
    vec2 detailXY = (dualNorm.ba * 2.0 - 1.0) * uDetailNormalStrength;
    N = normalize(N + (T * detailXY.x + B * detailXY.y) * 0.35);
    T = normalize(T - N * dot(N, T));
    B = cross(N, T);
  }

  float wet = clamp(uRainWetness, 0.0, 1.0);
  baseAlbedo *= mix(1.0, 0.72, wet * (1.0 - metalness));
  roughness = mix(roughness, max(0.06, roughness * 0.38), wet);
  float snowMask = clamp((N.y - 0.35) * 2.4, 0.0, 1.0) * clamp(uSnowAmount, 0.0, 1.0);
  baseAlbedo = mix(baseAlbedo, vec3(0.86, 0.90, 0.95), snowMask);
  roughness = mix(roughness, 0.62, snowMask);
  float specAaStr = uFtBentNormalAndSpecAa.w < -0.5 ? 0.0 : (uFtBentNormalAndSpecAa.w > 0.001 ? uFtBentNormalAndSpecAa.w : 1.0);
  vec3 dNdx = dFdx(N); vec3 dNdy = dFdy(N);
  roughness = clamp(sqrt(roughness * roughness + clamp((dot(dNdx, dNdx) + dot(dNdy, dNdy)) * 0.5 * specAaStr, 0.0, 0.18)), 0.045, 1.0);

  vec3 L = normalize(uSunDir);
  vec3 H = normalize(V + L);

  float ndl = max(dot(N, L), 0.0);
  float ndv = max(dot(N, V), 1e-4);
  float ndh = max(dot(N, H), 0.0);
  float ldh = max(dot(L, H), 0.0);

  vec3 f0 = mix(vec3(0.04), baseAlbedo, metalness);
  vec3 F = f0 + (1.0 - f0) * pow(1.0 - max(dot(H, V), 0.0), 5.0);
  vec3 specColor = F;
  if (uThinFilmStrength > 0.001) {
    vec3 tf = ftThinFilm(1.0 - ndv, uThinFilmParams);
    specColor = mix(F, (f0 + vec3(1.0)) * tf, clamp(uThinFilmStrength, 0.0, 1.0));
  }

  float specTerm = 0.0;
  vec3 specWeight = specColor;
  if (uPbrMode < 0.5) {
    specTerm = uBrdfTier > 0.5 ? ftGgxSpec(ndh, ndv, ndl, roughness) : ftMinimalistSpec(ndh, ldh, roughness);
  } else if (uPbrMode < 1.5) {
    // pbr1 GGX Aniso（发丝 / 拉丝金属统一模型）
    vec3 bShift = normalize(B + N * uAnisoParams.y);
    float rT = clamp(uAnisoParams.x + 0.5, 0.06, 0.94);
    specTerm = ftGgxAnisoNoPi(dot(T, H), dot(bShift, H), ndh, rT, 1.0 - rT) * 0.3183099;
  } else {
    // pbr1 CharlieD（绒面 / 斗篷 / 普通布料）
    specTerm = ftCharlieD(roughness, ndh) * max(0.0, uAnisoParams.z);
    specWeight = mix(uSheenColor, specColor * uSheenColor, clamp(uThinFilmStrength, 0.0, 1.0));
  }

  vec3 diffuse = (1.0 - metalness) * baseAlbedo / 3.14159265;
  vec3 direct = (diffuse + specWeight * specTerm) * uSunColor * ndl;

  for (int li = 0; li < 4; li++) {
    vec4 lpr = uFtLocalLightsPosRadius[li]; vec4 lci = uFtLocalLightsColorInt[li];
    if (lci.a > 0.001 && lpr.w > 0.001) {
      vec3 toL = lpr.xyz - vWorldPos; float distSq = dot(toL, toL);
      vec4 lSpot = uFtLocalLightsSpotDirOuter[li]; vec4 lExt = uFtLocalLightsExtShadow[li];
      bool uninit = dot(lSpot.xyz, lSpot.xyz) < 1e-4;
      float atten = ftEvalUnifiedLocalLightAtten(toL, lpr.w, lci.a, uninit ? 4.0 : lExt.x, uninit ? vec3(0.0, -1.0, 0.0) : lSpot.xyz, uninit ? -2.0 : lSpot.w, lExt.y);
      if (atten > 0.0005 && distSq > 1e-6) {
        vec3 lpDir = toL * inversesqrt(distSq);
        float locVis = uninit ? 1.0 : ftEvalAdditionalLightShadowGlsl(vWorldPos, N, lpDir, lExt);
        if (locVis > 0.001) {
          vec3 lpH = normalize(V + lpDir);
          float lpSpec = ftMinimalistSpec(max(dot(N, lpH), 0.0), max(dot(lpDir, lpH), 0.0), roughness);
          direct += (diffuse + specColor * lpSpec) * lci.rgb * (atten * locVis * max(dot(N, lpDir), 0.0));
        }
      }
    }
  }

  vec3 sss = ftEval3Layer4SSkin(
    uAlbedoMap, sampleUv, uBaseColor * vVertexColor, N, V, L, uSunColor,
    uSssTint, uSssStrength, uSssWrap, uSssBackStrength
  );

  // Ambient Probe SH16（默认）/ SH9 漫射 GI 与 Specular IBL 正交耦合（0 额外纹理槽）
  vec3 shDiffuse = uShAmbient;
  if (uFtShEnabled > 0.5) {
    if (uFtShMode >= -0.5) {
      int shModeInt = uFtShMode > 0.5 ? 1 : 0;
      vec3 shSampleN = dot(uFtBentNormalAndSpecAa.xyz, uFtBentNormalAndSpecAa.xyz) > 0.05 ? normalize(uFtBentNormalAndSpecAa.xyz) : N;
      shDiffuse = evaluateFtShEnvironment(shSampleN, uFtShCoeffs, shModeInt) * max(0.0, uFtShIntensity);
    } else {
      shDiffuse = vec3(0.0);
    }
  }
  float hemiGrad = mix(0.45, 1.0, N.y * 0.5 + 0.5);
  vec3 ambient = (1.0 - metalness) * baseAlbedo * (shDiffuse + vec3(max(0.0, uInteriorFloor) * 0.35 * hemiGrad)) * ao;
  vec3 iblSpec = specColor * shDiffuse * max(0.0, uFtIblIntensity) * (1.0 - roughness * 0.55) * ao;

  vec3 finalRgb = direct + sss + ambient + iblSpec;
  if (uFtFogColorDensity.a > 0.00001) {
    float fogDist = length(uCameraPos - vWorldPos);
    float fogF = 1.0 - exp(-pow(fogDist * uFtFogColorDensity.a, 2.0));
    finalRgb = mix(finalRgb, uFtFogColorDensity.rgb, clamp(fogF, 0.0, 1.0));
  }
  finalRgb = mix(finalRgb, vec3(1.0, 0.94, 0.85), clamp(uHitFlash, 0.0, 1.0) * 0.65);
  if (uBloomMask < 0.5) {
    finalRgb = min(finalRgb, vec3(0.98));
  }
  fragColor = vec4(finalRgb, 1.0);
}
`;

// WGSL_FT_PBR_RUNTIME_SHADER 已拆分至 FtPbrPbr1Snippets.js 并于顶部零拷贝重导出，保持本文件 <= 390L。

/**
 * Three.js 单入口统一 FT_PBR 顶点/片元补丁（严禁在同一材质上叠挂多个冲突 onBeforeCompile）。
 */
export const FT_PBR_UNIFIED_VERT_DECL = /* glsl */ `
varying vec3 vFtWorldNormal;
varying vec3 vFtWorldPos;
`;

export const FT_PBR_UNIFIED_VERT_END = /* glsl */ `
vec3 ftObjNormal = normalize(objectNormal);
#ifdef USE_INSTANCING
  ftObjNormal = normalize(mat3(instanceMatrix) * ftObjNormal);
#endif
vFtWorldNormal = normalize(mat3(modelMatrix) * ftObjNormal);
vFtWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
`;

export const FT_PBR_UNIFIED_FRAG_DECL = /* glsl */ `
uniform float uFtRainWetness;
uniform float uFtSnowAmount;
uniform float uFtDetailNormalStrength;
uniform float uFtDetailScale;
uniform float uFtSssStrength;
uniform vec3 uFtSssTint;
uniform float uFtSssWrap;
uniform float uFtInteriorFloor;
uniform float uFtDitherOpacity;
uniform float uFtDitherMinOpacity;
uniform float uFtHitFlash;
uniform float uFtBloomMask;
uniform float uFtDebugHighlight;
uniform float uFtDoubleSidedFix;
uniform float uFtShEnabled;
uniform float uFtShMode;
uniform float uFtShIntensity;
uniform float uFtIblIntensity;
uniform vec3 uFtShCoeffs[16];
varying vec3 vFtWorldNormal;
varying vec3 vFtWorldPos;
${GLSL300_COMMON_IGN_SNIPPET}
${GLSL300_SH_EVAL_SNIPPET}
`;

export const FT_PBR_UNIFIED_FRAG_NORMAL_PATCH = /* glsl */ `
#include <normal_fragment_begin>
if (uFtDitherOpacity < 0.999) {
  float ftEffOp = max(uFtDitherOpacity, uFtDitherMinOpacity);
  if (ftIgnNoise(gl_FragCoord.xy) > ftEffOp) discard;
}
#ifndef DOUBLE_SIDED
  if (uFtDoubleSidedFix > 0.5) {
    normal = gl_FrontFacing ? normal : -normal;
  }
#endif
if (uFtDetailNormalStrength > 0.001) {
  vec3 ftWNDet = normalize(vFtWorldNormal);
  if (uFtDoubleSidedFix > 0.5) { ftWNDet = gl_FrontFacing ? ftWNDet : -ftWNDet; }
  vec3 ftRefUp = abs(ftWNDet.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 ftTan = normalize(cross(ftRefUp, ftWNDet));
  vec3 ftBitan = cross(ftWNDet, ftTan);
  float ftScaleFreq = max(1.0, uFtDetailScale);
  float ftDetU = sin(dot(vFtWorldPos, ftTan) * ftScaleFreq);
  float ftDetV = sin(dot(vFtWorldPos, ftBitan) * ftScaleFreq);
  vec3 ftWorldPerturb = (ftTan * ftDetU + ftBitan * ftDetV) * (uFtDetailNormalStrength * 0.10);
  vec3 ftViewPerturb = mat3(viewMatrix) * ftWorldPerturb;
  normal = normalize(normal + ftViewPerturb);
}
`;

export const FT_PBR_UNIFIED_FRAG_ROUGHNESS_PATCH = /* glsl */ `
#include <roughnessmap_fragment>
float ftWet = clamp(uFtRainWetness, 0.0, 1.0);
if (ftWet > 0.001) {
  roughnessFactor = mix(roughnessFactor, max(0.06, roughnessFactor * 0.35), ftWet);
  diffuseColor.rgb *= mix(1.0, 0.72, ftWet);
}
if (uFtSnowAmount > 0.001) {
  vec3 ftWN = normalize(vFtWorldNormal);
  if (uFtDoubleSidedFix > 0.5) { ftWN = gl_FrontFacing ? ftWN : -ftWN; }
  float ftSnowMask = clamp((ftWN.y - 0.35) * 2.4, 0.0, 1.0) * clamp(uFtSnowAmount, 0.0, 1.0);
  roughnessFactor = mix(roughnessFactor, 0.62, ftSnowMask);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.90, 0.95), ftSnowMask);
}
`;

/**
 * PM-SH16-01 / PM-SH16-02 / PM-SH16-04 核心正交补丁：
 * - 漫射 Ambient Probe：当 uFtShEnabled > 0.5 时完全接管并清零 Three.js PMREM iblIrradiance 与内置 irradiance（LightProbe/Hemi），
 *   严防双加抬灰；uFtShMode = 1(SH16 默认) / 0(SH9) / -1(诚实 SH Off 归零)；
 * - 镜面 Reflection Probe：100% 由 scene.environment PMREM radiance 驱动，乘 uFtIblIntensity（跨版本零重编译）。
 */
export const FT_PBR_UNIFIED_FRAG_LIGHTS_MAPS_PATCH = /* glsl */ `
#include <lights_fragment_maps>
#if defined( RE_IndirectDiffuse )
  if (uFtShEnabled > 0.5) {
    iblIrradiance = vec3(0.0);
    irradiance = vec3(0.0);
    if (uFtShMode >= -0.5) {
      vec3 ftShN = normalize(vFtWorldNormal);
      if (uFtDoubleSidedFix > 0.5) { ftShN = gl_FrontFacing ? ftShN : -ftShN; }
      int ftShModeInt = uFtShMode > 0.5 ? 1 : 0;
      vec3 ftShCol = evaluateFtShEnvironment(ftShN, uFtShCoeffs, ftShModeInt) * max(0.0, uFtShIntensity);
      iblIrradiance = ftShCol * 3.14159265;
    }
  }
#endif
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
  radiance *= max(0.0, uFtIblIntensity);
  clearcoatRadiance *= max(0.0, uFtIblIntensity);
#endif
`;

export const FT_PBR_UNIFIED_FRAG_LIGHTS_END_PATCH = /* glsl */ `
#include <lights_fragment_end>
if (uFtSssStrength > 0.001) {
  #if NUM_DIR_LIGHTS > 0
    vec3 ftSssL = normalize(directionalLights[0].direction);
    float ftSssNdl = max(dot(geometryNormal, ftSssL), 0.0);
    float ftSssWrap = clamp((dot(geometryNormal, ftSssL) + uFtSssWrap) / (1.0 + uFtSssWrap), 0.0, 1.0);
    float ftSssDelta = max(0.0, ftSssWrap - ftSssNdl);
    reflectedLight.directDiffuse += diffuseColor.rgb * uFtSssTint * directionalLights[0].color * ftSssDelta * uFtSssStrength * 0.28;
  #endif
}
if (uFtInteriorFloor > 0.001) {
  vec3 ftHemiN = normalize(vFtWorldNormal);
  if (uFtDoubleSidedFix > 0.5) { ftHemiN = gl_FrontFacing ? ftHemiN : -ftHemiN; }
  float ftHemiGrad = mix(0.45, 1.0, ftHemiN.y * 0.5 + 0.5);
  reflectedLight.indirectDiffuse += diffuseColor.rgb * (uFtInteriorFloor * 0.35 * ftHemiGrad);
}
`;

export const FT_PBR_UNIFIED_FRAG_OPAQUE_PATCH = /* glsl */ `
if (uFtHitFlash > 0.001) {
  outgoingLight = mix(outgoingLight, vec3(1.0, 0.90, 0.76), clamp(uFtHitFlash, 0.0, 1.0) * 0.65);
}
if (uFtDebugHighlight > 0.001) {
  outgoingLight = mix(outgoingLight, vec3(0.96, 0.52, 0.04), clamp(uFtDebugHighlight, 0.0, 1.0) * 0.42);
}
if (uFtBloomMask < 0.5) {
  outgoingLight = min(outgoingLight, vec3(0.95));
}
#include <opaque_fragment>
`;

export const FT_PBR_UNIFIED_FRAG_END_PATCH = /* glsl */ `
#include <dithering_fragment>
`;
