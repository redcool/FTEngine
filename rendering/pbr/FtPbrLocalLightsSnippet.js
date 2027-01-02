// FtPbrLocalLightsSnippet.js — WebGL2 FT_PBR 零宏 4 槽局部光（BoxLight Lisyarus + 双锥聚光）与 Unity URP 风格 AdditionalLightsShadowmap 2D 图集片段（<=220L）。
// 严格对齐 PowerShaderLib/URPLib/LightingAtten.hlsl & URP_AdditionalLightShadows.hlsl：
//   1. 复用 L0 FtUnifiedLightMath 单一真源 GLSL 300 es 衰减函数，与 WebGPU FT-VM / v1000 四轨误差 < 1e-5；
//   2. 全场景全部聚光灯(1 Tile)与双聚光点光(2 Tile)仅占唯一 1 个 2048×2048 2D Shadow Atlas 纹理槽（uFtAddLightsShadowAtlas）；
//   3. 100% 纯 Uniform 驱动（0 Three.js 宏、0 新增变体、0 discard/clip 严保移动端 TBDR 硬件 Early-Z）。

import { clamp01, sanitizeFinite } from '../../core/NumericGuards.js';
import { resolveRenderingBackend, makeBackendMat4, makeBackendVec4 } from '../../backend-adapter/index.js';
import {
  DEFAULT_BOX_LIGHT_FALLOFF,
  POINT_LIGHT_OUTER_COS_SENTINEL,
  resolveLightSpotCosines,
  buildFtUnifiedLightGlsl300,
} from '../../foundation/pbr-core/FtUnifiedLightMath.js';
import { normalizeShadowColor, deriveLegacyShadowStrength } from '../../foundation/shadows/FtShadowColorMath.js';

export const FT_PBR_MAX_ADDITIONAL_SHADOW_TILES = 8;

/**
 * WebGL2 GLSL 300 es 局部光 + AdditionalLightsShadowmap 统一声明与 4-Tap RGSS PCF 采样核（0 discard / 0 宏）。
 */
export const GLSL300_FT_PBR_LOCAL_LIGHTS_SNIPPET = /* glsl */ `
uniform vec4 uFtLocalLightsPosRadius[4];     // xyz=worldPos, w=radius
uniform vec4 uFtLocalLightsColorInt[4];      // rgb=color, a=intensity
uniform vec4 uFtLocalLightsSpotDirOuter[4];  // xyz=spotDir(unit), w=outerCos (-2.0 = point light)
uniform vec4 uFtLocalLightsExtShadow[4];     // x=falloff, y=innerCos, z=shadowTileIdx(-1=off, 0..7), w=modeStrength(0=off, (0,1]=spot, (2,3]=dualSpot)
uniform vec4 uFtLocalLightsShadowColor[4];   // rgb=shadowColor [0..1]^3 (默认 0,0,0), a=1
uniform sampler2D uFtAddLightsShadowAtlas;
uniform mat4 uFtAddLightShadowMatrices[8];
uniform vec4 uFtAddLightShadowRects[8];      // xy=u0,v0, zw=uScale,vScale
uniform vec4 uFtAddLightShadowParams[8];     // x=invAtlasRes, y=texelPerMeter*normalBias, z=depthBias, w=nearPlane

${buildFtUnifiedLightGlsl300()}

vec2 ftSampleAddShadowTile4TapGlsl(
  vec3 wp, vec3 nGeom, vec3 lDir,
  mat4 lvp, vec4 tileRect, vec4 shParam
) {
  if (tileRect.z <= 0.0001 || tileRect.w <= 0.0001) return vec2(1.0, 0.0);
  vec4 rawClip = lvp * vec4(wp, 1.0);
  float nearP = max(shParam.w, 0.05);
  if (rawClip.w <= nearP) return vec2(1.0, 0.0);
  float slope = clamp(1.0 - max(dot(nGeom, lDir), 0.0), 0.0, 1.0);
  vec3 wpBiased = wp + nGeom * (rawClip.w * shParam.y * (0.45 + 1.55 * slope));
  vec4 shProj = lvp * vec4(wpBiased, 1.0);
  if (shProj.w <= nearP) return vec2(1.0, 0.0);
  float invW = 1.0 / shProj.w;
  float u = shProj.x * invW * 0.5 + 0.5;
  float v = shProj.y * invW * 0.5 + 0.5;
  float z = shProj.z * invW * 0.5 + 0.5;
  if (u <= 0.002 || u >= 0.998 || v <= 0.002 || v >= 0.998 || z < 0.0 || z > 1.0) {
    return vec2(1.0, 0.0);
  }
  float edgeWeight = smoothstep(0.003, 0.068, min(min(u, 1.0 - u), min(v, 1.0 - v)));
  float zSafe = clamp(z - shParam.z * (1.0 + slope * 1.6), 0.0, 1.0);
  vec2 uvMin = tileRect.xy + vec2(shParam.x * 1.5);
  vec2 uvMax = tileRect.xy + tileRect.zw - vec2(shParam.x * 1.5);
  vec2 uvC = tileRect.xy + vec2(u, v) * tileRect.zw;
  float rUv = shParam.x * 1.15;
  float s0 = zSafe <= texture(uFtAddLightsShadowAtlas, clamp(uvC + vec2(-0.62, -0.24) * rUv, uvMin, uvMax)).r ? 1.0 : 0.0;
  float s1 = zSafe <= texture(uFtAddLightsShadowAtlas, clamp(uvC + vec2( 0.24, -0.62) * rUv, uvMin, uvMax)).r ? 1.0 : 0.0;
  float s2 = zSafe <= texture(uFtAddLightsShadowAtlas, clamp(uvC + vec2(-0.24,  0.62) * rUv, uvMin, uvMax)).r ? 1.0 : 0.0;
  float s3 = zSafe <= texture(uFtAddLightsShadowAtlas, clamp(uvC + vec2( 0.62,  0.24) * rUv, uvMin, uvMax)).r ? 1.0 : 0.0;
  return vec2((s0 + s1 + s2 + s3) * 0.25, edgeWeight);
}

float ftEvalAdditionalLightShadowRawGlsl(vec3 wp, vec3 nGeom, vec3 lDir, vec4 extShadow) {
  if (extShadow.w <= 0.001 || extShadow.z < -0.5) return 1.0;
  int t0 = clamp(int(floor(extShadow.z + 0.5)), 0, 7);
  bool isDual = extShadow.w > 1.5;
  vec2 s0 = ftSampleAddShadowTile4TapGlsl(wp, nGeom, lDir, uFtAddLightShadowMatrices[t0], uFtAddLightShadowRects[t0], uFtAddLightShadowParams[t0]);
  if (!isDual) return mix(1.0, s0.x, s0.y);
  vec2 s1 = vec2(1.0, 0.0);
  if (t0 < 7) {
    int t1 = t0 + 1;
    s1 = ftSampleAddShadowTile4TapGlsl(wp, nGeom, lDir, uFtAddLightShadowMatrices[t1], uFtAddLightShadowRects[t1], uFtAddLightShadowParams[t1]);
  }
  float wSum = s0.y + s1.y;
  return wSum > 1e-4 ? mix(1.0, (s0.x * s0.y + s1.x * s1.y) / wSum, clamp(wSum, 0.0, 1.0)) : 1.0;
}

float ftEvalAdditionalLightShadowGlsl(vec3 wp, vec3 nGeom, vec3 lDir, vec4 extShadow) {
  if (extShadow.w <= 0.001 || extShadow.z < -0.5) return 1.0;
  bool isDual = extShadow.w > 1.5;
  float strength = clamp(isDual ? (extShadow.w - 2.0) : extShadow.w, 0.0, 1.0);
  return mix(1.0, ftEvalAdditionalLightShadowRawGlsl(wp, nGeom, lDir, extShadow), strength);
}

vec3 ftEvalAdditionalLightShadowColorGlsl(vec3 wp, vec3 nGeom, vec3 lDir, vec4 extShadow, vec3 shadowColor) {
  if (extShadow.w <= 0.001 || extShadow.z < -0.5) return vec3(1.0);
  float rawLit = ftEvalAdditionalLightShadowRawGlsl(wp, nGeom, lDir, extShadow);
  return mix(clamp(shadowColor, vec3(0.0), vec3(1.0)), vec3(1.0), clamp(rawLit, 0.0, 1.0));
}
`;

/** 创建 FT_PBR 4 槽局部光 + 8 Tile 附加阴影图集零宏 Uniform 组。 */
export function createFtPbrLocalLightUniforms({ THREE = null, backendAdapter = null, slotCount = 4, fallbackWhiteTex = null } = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  const posRadius = Array.from({ length: slotCount }, () => makeBackendVec4(backendCtx, 0, 0, 0, 0));
  const colorInt = Array.from({ length: slotCount }, () => makeBackendVec4(backendCtx, 1, 0.8, 0.5, 0));
  const spotDirOuter = Array.from({ length: slotCount }, () => makeBackendVec4(backendCtx, 0, -1, 0, POINT_LIGHT_OUTER_COS_SENTINEL));
  const extShadow = Array.from({ length: slotCount }, () => makeBackendVec4(backendCtx, DEFAULT_BOX_LIGHT_FALLOFF, 0, -1, 0));
  const shadowColorArr = Array.from({ length: slotCount }, () => makeBackendVec4(backendCtx, 0, 0, 0, 1));
  const shadowMatrices = Array.from({ length: FT_PBR_MAX_ADDITIONAL_SHADOW_TILES }, () => makeBackendMat4(backendCtx));
  const shadowRects = Array.from({ length: FT_PBR_MAX_ADDITIONAL_SHADOW_TILES }, () => makeBackendVec4(backendCtx, 0, 0, 0, 0));
  const shadowParams = Array.from({ length: FT_PBR_MAX_ADDITIONAL_SHADOW_TILES }, () => makeBackendVec4(backendCtx, 1 / 2048, 0.01, 0.0006, 0.2));

  return {
    uFtLocalLightsPosRadius: { value: posRadius },
    uFtLocalLightsColorInt: { value: colorInt },
    uFtLocalLightsSpotDirOuter: { value: spotDirOuter },
    uFtLocalLightsExtShadow: { value: extShadow },
    uFtLocalLightsShadowColor: { value: shadowColorArr },
    uFtAddLightsShadowAtlas: { value: fallbackWhiteTex },
    uFtAddLightShadowMatrices: { value: shadowMatrices },
    uFtAddLightShadowRects: { value: shadowRects },
    uFtAddLightShadowParams: { value: shadowParams },
  };
}

/** 向单个 FT_PBR 局部光槽位写入 BoxLight Lisyarus + 双锥 Spot + 阴影切片参数（100% 向后兼容旧版纯点光传参）。 */
export function writeFtPbrLocalLightSlot(uniforms, slotIndex, spec = {}, parseColorFn = null) {
  const idx = Math.trunc(Number(slotIndex));
  const posArr = uniforms?.uFtLocalLightsPosRadius?.value;
  if (!posArr || idx < 0 || idx >= posArr.length) return false;
  const pos = spec.position || [spec.x ?? 0, spec.y ?? 0, spec.z ?? 0];
  const rgb = typeof parseColorFn === 'function'
    ? parseColorFn(spec.color ?? 0xffaa55, [1, 0.7, 0.4])
    : (Array.isArray(spec.color) ? spec.color : [1, 0.7, 0.4]);
  posArr[idx].set(sanitizeFinite(pos[0], 0), sanitizeFinite(pos[1], 0), sanitizeFinite(pos[2], 0), Math.max(0, sanitizeFinite(spec.radius ?? spec.range, 10)));
  uniforms.uFtLocalLightsColorInt.value[idx].set(rgb[0], rgb[1], rgb[2], Math.max(0, sanitizeFinite(spec.intensity, 0)));

  const isSpot = spec.type === 'spot' || spec.lightType === 'spot' || Number(spec.outerCos) > -1 || Number(spec.outerAngleDeg) > 0 || Number(spec.coneAngle) > 0;
  const d = Array.isArray(spec.direction) ? spec.direction : [0, -1, 0];
  const dl = Math.hypot(d[0] || 0, d[1] || 0, d[2] || 0) || 1;
  const { outerCos, innerCos } = isSpot ? resolveLightSpotCosines({ ...spec, type: 'spot' }) : { outerCos: POINT_LIGHT_OUTER_COS_SENTINEL, innerCos: 0.0 };
  uniforms.uFtLocalLightsSpotDirOuter.value[idx].set((d[0] || 0) / dl, (d[1] || 0) / dl, (d[2] || 0) / dl, outerCos);

  const falloff = Number.isFinite(Number(spec.falloff)) ? Math.max(0, Math.min(64, Number(spec.falloff))) : DEFAULT_BOX_LIGHT_FALLOFF;
  const tileIdx = Number.isFinite(Number(spec.shadowTileIndex)) ? Number(spec.shadowTileIndex) : -1.0;
  const shRgb = normalizeShadowColor(spec.shadowColor, spec.shadowStrength);
  const shStr = clamp01(deriveLegacyShadowStrength(spec.shadowColor, spec.shadowStrength));
  let packedModeStr = 0.0;
  if (tileIdx >= 0 && shStr > 0.001) {
    packedModeStr = (spec.shadowMode === 2 || (!isSpot && spec.castShadow)) ? (2.0 + shStr) : shStr;
  }
  uniforms.uFtLocalLightsExtShadow.value[idx].set(falloff, innerCos, tileIdx, packedModeStr);
  uniforms.uFtLocalLightsShadowColor?.value?.[idx]?.set?.(shRgb[0], shRgb[1], shRgb[2], 1.0);
  return true;
}
