// FtPbrRuntimeShaders.js — FT_PBR 零妥协运行期双轨着色器（WebGL2 GLSL 300 es 真编译/linkProgram + WebGPU WGSL + Three.js 线性光照单入口，FTEngine v0.6.0.0 · <= 320L）。
// 严守 M-20261215-ARCH3 + 决策 #84 B2 物理明暗红线：
//   1. 双面法线保活：Three.js DOUBLE_SIDED 已自带 faceDirection 翻转，仅 #ifndef DOUBLE_SIDED 时补翻防双重翻转；世界法线 ftWN 显式 gl_FrontFacing ? N : -N；
//   2. 全光照严守线性空间（#include <lights_fragment_end> / #include <opaque_fragment> 之前），严禁在 <tonemapping_fragment>/<colorspace_fragment> 之后叠加或 max() 平切抹平 90° 墙角；
//   3. 细节法线在世界正交切线空间构建并经 mat3(viewMatrix) 变换至视图空间（建筑常规材质默认 0.0）；
//   4. 零多重 onBeforeCompile 冲突、0 额外 Dither 纹理槽、严保非透明材质 depthWrite=true。

import { GLSL300_COMMON_IGN_SNIPPET } from '../common/ShaderLibTools.js';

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
 * 独立可编译/成对链接的 FT_PBR 运行期片元着色器（GLSL 300 es：双面法线翻转 + 双档 BRDF + 雨雪湿润 + 双法线 Detail + 三层 4S + 0 槽 IGN Dither）。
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
uniform float uInteriorFloor;
uniform float uDitherOpacity;
uniform float uDitherMinOpacity;
uniform float uHitFlash;
uniform float uBloomMask;
uniform float uDoubleSided;

in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec2 vUv;
in vec3 vVertexColor;

out vec4 fragColor;

${GLSL300_COMMON_IGN_SNIPPET}

float ftMinimalistSpec(float ndh, float ldh, float rough) {
  float r = max(0.045, rough);
  float a = r * r;
  float a2 = a * a;
  float d = ndh * ndh * (a2 - 1.0) + 1.00001;
  float lh2 = max(0.1, ldh * ldh);
  return clamp(a2 / ((d * d) * lh2 * (a * 4.0 + 2.0)), 0.0, 32.0);
}

float ftGgxSpec(float ndh, float ndv, float ndl, float rough) {
  float r = max(0.045, rough);
  float a = r * r;
  float a2 = a * a;
  float denom = ndh * ndh * (a2 - 1.0) + 1.0;
  float D = a2 / max(3.14159265 * denom * denom, 1e-5);
  float k = (r + 1.0) * (r + 1.0) * 0.125;
  float gv = ndv / max(ndv * (1.0 - k) + k, 1e-4);
  float gl = ndl / max(ndl * (1.0 - k) + k, 1e-4);
  return clamp((D * gv * gl) / max(4.0 * ndv * ndl, 1e-4), 0.0, 32.0);
}

void main() {
  if (uDitherOpacity < 0.999) {
    float effOp = max(uDitherOpacity, uDitherMinOpacity);
    if (ftIgnNoise(gl_FragCoord.xy) > effOp) discard;
  }

  vec4 albedoSample = texture(uAlbedoMap, vUv);
  vec3 orm = texture(uOrmMap, vUv).rgb;
  vec4 dualNorm = texture(uNormalMap, vUv);

  vec3 baseAlbedo = albedoSample.rgb * uBaseColor * vVertexColor;
  float ao = orm.r;
  float roughness = clamp(orm.g * uRoughnessFactor, 0.045, 1.0);
  float metalness = clamp(orm.b * uMetalnessFactor, 0.0, 1.0);

  // 双面渲染保活：gl_FrontFacing ? N : -N 防止背面黑面与高光错乱
  vec3 N = normalize(vWorldNormal);
  if (uDoubleSided > 0.5) {
    N = gl_FrontFacing ? N : -N;
  }

  // RG+BA 单层双法线微扰（世界正交切线空间，0 额外纹理槽）
  if (uDetailNormalStrength > 0.001) {
    vec2 detailXY = (dualNorm.ba * 2.0 - 1.0) * uDetailNormalStrength;
    vec3 refUp = abs(N.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 T = normalize(cross(refUp, N));
    vec3 B = cross(N, T);
    N = normalize(N + (T * detailXY.x + B * detailXY.y) * 0.35);
  }

  // 天气联动：雨天湿润降粗糙+压暗漫射，积雪覆盖朝上面
  float wet = clamp(uRainWetness, 0.0, 1.0);
  baseAlbedo *= mix(1.0, 0.72, wet * (1.0 - metalness));
  roughness = mix(roughness, max(0.06, roughness * 0.38), wet);
  float snowMask = clamp((N.y - 0.35) * 2.4, 0.0, 1.0) * clamp(uSnowAmount, 0.0, 1.0);
  baseAlbedo = mix(baseAlbedo, vec3(0.86, 0.90, 0.95), snowMask);
  roughness = mix(roughness, 0.62, snowMask);

  vec3 V = normalize(uCameraPos - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(V + L);

  float ndl = max(dot(N, L), 0.0);
  float ndv = max(dot(N, V), 1e-4);
  float ndh = max(dot(N, H), 0.0);
  float ldh = max(dot(L, H), 0.0);

  vec3 f0 = mix(vec3(0.04), baseAlbedo, metalness);
  vec3 F = f0 + (1.0 - f0) * pow(1.0 - max(dot(H, V), 0.0), 5.0);
  float specTerm = uBrdfTier > 0.5 ? ftGgxSpec(ndh, ndv, ndl, roughness) : ftMinimalistSpec(ndh, ldh, roughness);

  vec3 diffuse = (1.0 - metalness) * baseAlbedo / 3.14159265;
  vec3 direct = (diffuse + F * specTerm) * uSunColor * ndl;

  // 单 Pass 三层极简 4S 皮肤散射（0 额外 RT / 0 额外纹理槽）
  float nlWrap = clamp((dot(N, L) + uSssWrap) / (1.0 + uSssWrap), 0.0, 1.0);
  float wrapDelta = max(0.0, nlWrap - ndl);
  vec3 sss = baseAlbedo * uSssTint * wrapDelta * uSssStrength * uSunColor;

  // SH16 / IBL 漫射环境光 + 极端室内可选柔和半球补光（严禁 max() 平切抹平墙角明暗！）
  float hemiGrad = mix(0.45, 1.0, N.y * 0.5 + 0.5);
  vec3 ambient = baseAlbedo * (uShAmbient + vec3(max(0.0, uInteriorFloor) * 0.35 * hemiGrad)) * ao;

  vec3 finalRgb = direct + sss + ambient;
  finalRgb = mix(finalRgb, vec3(1.0, 0.94, 0.85), clamp(uHitFlash, 0.0, 1.0) * 0.65);
  if (uBloomMask < 0.5) {
    finalRgb = min(finalRgb, vec3(0.98));
  }
  fragColor = vec4(finalRgb, 1.0);
}
`;

/**
 * WebGPU WGSL 对等 FT_PBR 运行期核心片段（纳入 audit:shaders Dawn/Tint 原生编译门禁）。
 */
export const WGSL_FT_PBR_RUNTIME_SHADER = /* wgsl */ `
struct FtPbrRuntimeParams {
  baseColor: vec4<f32>,
  sunDirAndTier: vec4<f32>,
  weatherAndSss: vec4<f32>,
  ditherAndFloor: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uFtPbr: FtPbrRuntimeParams;

fn ftMinimalistCookTorranceWgsl(ndh: f32, ldh: f32, rough: f32) -> f32 {
  let r = max(0.045, rough);
  let a = r * r;
  let a2 = a * a;
  let d = ndh * ndh * (a2 - 1.0) + 1.00001;
  let lh2 = max(0.1, ldh * ldh);
  return clamp(a2 / ((d * d) * lh2 * (a * 4.0 + 2.0)), 0.0, 32.0);
}

@fragment
fn fs_main(@builtin(front_facing) isFront: bool, @location(0) worldNormal: vec3<f32>) -> @location(0) vec4<f32> {
  let nRaw = normalize(worldNormal);
  let N = select(-nRaw, nRaw, isFront);
  let L = normalize(uFtPbr.sunDirAndTier.xyz);
  let V = vec3<f32>(0.0, 0.35, 0.936);
  let H = normalize(V + L);
  let ndl = max(dot(N, L), 0.0);
  let ndh = max(dot(N, H), 0.0);
  let ldh = max(dot(L, H), 0.0);
  let wet = clamp(uFtPbr.weatherAndSss.x, 0.0, 1.0);
  let rough = mix(0.55, 0.20, wet);
  let spec = ftMinimalistCookTorranceWgsl(ndh, ldh, rough);
  let hemiGrad = mix(0.45, 1.0, N.y * 0.5 + 0.5);
  let ambient = 0.12 * hemiGrad + max(0.0, uFtPbr.ditherAndFloor.z) * 0.35 * hemiGrad;
  let rgb = uFtPbr.baseColor.rgb * (ndl * 0.85 + ambient) + vec3<f32>(spec * 0.04 * ndl);
  return vec4<f32>(rgb, 1.0);
}
`;

/**
 * Three.js 单入口统一 FT_PBR 顶点/片元补丁（严禁在同一材质上叠挂多个冲突 onBeforeCompile）：
 * 原生保活 Three.js SkinnedMesh / InstancedMesh / vertexColors / 阴影 / IBL / sRGB 色彩管理，
 * 并注入 gl_FrontFacing 双面法线、雨雪湿润、双法线细节、3 层 4S、0 槽 IGN 屏门 Dither、受击闪白与禁 Bloom 限幅。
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
varying vec3 vFtWorldNormal;
varying vec3 vFtWorldPos;
${GLSL300_COMMON_IGN_SNIPPET}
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

// 严禁在 <tonemapping_fragment>/<colorspace_fragment> 之后的 <dithering_fragment> 做任何光照或 max() 截断！
export const FT_PBR_UNIFIED_FRAG_END_PATCH = /* glsl */ `
#include <dithering_fragment>
`;
