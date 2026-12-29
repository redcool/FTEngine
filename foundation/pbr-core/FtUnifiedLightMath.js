// FtUnifiedLightMath.js — L0 单一真源 BoxLight 统一光照衰减与双锥聚光数学核（CPU / WGSL / GLSL 300 es 三端 1:1 同源 · <=260L）。
// 严格对齐 PowerShaderLib/URPLib/LightingAtten.hlsl & Lighting.hlsl & BoxLighting.shader：
//   1. Lisyarus 可调斜率距离衰减：s2 = distSq / max(r^2, 1e-6), atten = intensity * (1 - s2)^2 / (1 + falloff * s2)（s2>=1 严格归零且一阶导连续）；
//   2. BoxLight 双锥角聚光衰减：cosV = dot(spotDir, -toLightDir), spotAtten = max(0, cosV) * smoothstep(outerCos, innerCos, cosV)（内置 innerCos<=outerCos 锐利边缘除零保护）；
//   3. 统一 FtLightSample 光源采样方程：方向光 / 点光源 / 聚光灯共享同一物理辐射度接口，CPU 与 WGSL/GLSL 跨端误差 < 1e-5。

export const FT_LIGHT_TYPES = Object.freeze({
  DIRECTIONAL: 'directional',
  POINT: 'point',
  SPOT: 'spot',
});

export const FT_LOCAL_SHADOW_MODES = Object.freeze({
  NONE: 0,
  SPOT_1LAYER: 1,
  POINT_DUAL_SPOT_2LAYER: 2,
});

export const DEFAULT_BOX_LIGHT_FALLOFF = 4.0;
export const DEFAULT_SPOT_OUTER_ANGLE_DEG = 60.0;
export const DEFAULT_SPOT_INNER_ANGLE_DEG = 38.0;
export const POINT_LIGHT_OUTER_COS_SENTINEL = -2.0;

const DEG_TO_RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function sanitize(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 将全锥角（度，Unity/UE 习惯 2°~175°，例如 60° 全锥 = 30° 半锥角）转换为物理透视严格对齐的 (outerCos, innerCos)。
 * 恒保证 -0.999 < outerCos <= innerCos <= 1.0，天然适配透视阴影矩阵 fovY = radians(outerAngleDeg)。
 */
export function spotConeAnglesDegToCos(outerAngleDeg = DEFAULT_SPOT_OUTER_ANGLE_DEG, innerAngleDeg = null) {
  const safeOuterDeg = clamp(sanitize(outerAngleDeg, DEFAULT_SPOT_OUTER_ANGLE_DEG), 2.0, 175.0);
  const rawInnerDeg = innerAngleDeg === null || innerAngleDeg === undefined
    ? safeOuterDeg * 0.68
    : sanitize(innerAngleDeg, safeOuterDeg * 0.68);
  const safeInnerDeg = clamp(rawInnerDeg, 0.0, safeOuterDeg);
  const outerCos = Math.cos(safeOuterDeg * 0.5 * DEG_TO_RAD);
  const innerCos = Math.max(outerCos, Math.cos(safeInnerDeg * 0.5 * DEG_TO_RAD));
  return { outerCos, innerCos, outerAngleDeg: safeOuterDeg, innerAngleDeg: safeInnerDeg };
}

/** 对齐 PowerShaderLib LightingAtten.hlsl CalcSpotLightAngles 的线性归一化辅助映射（供 BoxLight 材质参数兼容转换）。 */
export function boxLinearSpotAnglesDegToCos(outerAngleDeg = 45.0, innerAngleDeg = 30.0) {
  const safeOuter = clamp(sanitize(outerAngleDeg, 45.0), 1.0, 179.0);
  const safeInner = clamp(sanitize(innerAngleDeg, safeOuter), 0.0, safeOuter);
  const outerCos = 1.0 - (safeOuter * DEG_TO_RAD) / TWO_PI;
  const innerCos = Math.max(outerCos, 1.0 - (safeInner * DEG_TO_RAD) / TWO_PI);
  return { outerCos, innerCos };
}

/** 从动态光源描述对象解析标准化 (outerCos, innerCos)，同时兼容半锥弧度 coneAngle 与全锥度数 outerAngleDeg/innerAngleDeg。 */
export function resolveLightSpotCosines(light) {
  if (!light || (light.type !== 'spot' && light.lightType !== 'spot')) {
    return { outerCos: POINT_LIGHT_OUTER_COS_SENTINEL, innerCos: 0.0 };
  }
  if (Number.isFinite(light.outerCos)) {
    const oc = clamp(Number(light.outerCos), -0.99, 0.9999);
    const ic = Number.isFinite(light.innerCos) ? clamp(Number(light.innerCos), oc, 1.0) : Math.min(1.0, oc + (1.0 - oc) * 0.35);
    return { outerCos: oc, innerCos: ic };
  }
  if (Number.isFinite(light.outerAngleDeg) || Number.isFinite(light.outerConeDeg)) {
    const od = Number.isFinite(light.outerAngleDeg) ? light.outerAngleDeg : light.outerConeDeg;
    const id = Number.isFinite(light.innerAngleDeg) ? light.innerAngleDeg : (Number.isFinite(light.innerConeDeg) ? light.innerConeDeg : null);
    return spotConeAnglesDegToCos(od, id);
  }
  const halfRad = clamp(sanitize(light.coneAngle, 0.52), 0.04, 1.52);
  const innerHalfRad = Number.isFinite(light.innerConeAngle)
    ? clamp(Number(light.innerConeAngle), 0.0, halfRad)
    : halfRad * 0.68;
  const outerCos = Math.cos(halfRad);
  const innerCos = Math.max(outerCos, Math.cos(innerHalfRad));
  return { outerCos, innerCos };
}

/** CPU 同源 Lisyarus 归一化距离衰减因子 [0..1]：s2 = distSq / r^2, factor = (1 - s2)^2 / (1 + falloff * s2)。 */
export function evalLisyarusFalloffCpu(distSq, radius, falloff = DEFAULT_BOX_LIGHT_FALLOFF) {
  const r = Math.max(0, sanitize(radius, 0));
  const r2 = Math.max(r * r, 1e-6);
  const s2 = Math.max(0, sanitize(distSq, 0)) / r2;
  if (s2 >= 1.0) return 0.0;
  const om = 1.0 - s2;
  const f = Math.max(0.0, sanitize(falloff, DEFAULT_BOX_LIGHT_FALLOFF));
  return (om * om) / (1.0 + f * s2);
}

/** CPU 同源 Lisyarus 带强度距离衰减（保留 HDR intensity > 1 动态范围）。 */
export function evalLisyarusDistanceAttenCpu(distSq, radius, intensity = 1.0, falloff = DEFAULT_BOX_LIGHT_FALLOFF) {
  const safeInt = Math.max(0.0, sanitize(intensity, 1.0));
  if (safeInt <= 0.0) return 0.0;
  return safeInt * evalLisyarusFalloffCpu(distSq, radius, falloff);
}

/** CPU 同源 BoxLight 双锥聚光角度衰减：max(0, cosV) * smoothstep(outerCos, max(outerCos+1e-4, innerCos), cosV)。 */
export function evalBoxSpotAngleAttenCpu(spotDir3, toLightDir3, outerCos, innerCos) {
  if (outerCos <= -1.0) return 1.0;
  const sdx = sanitize(spotDir3?.[0], 0), sdy = sanitize(spotDir3?.[1], -1), sdz = sanitize(spotDir3?.[2], 0);
  const sl = Math.hypot(sdx, sdy, sdz) || 1.0;
  const ldx = sanitize(toLightDir3?.[0], 0), ldy = sanitize(toLightDir3?.[1], 1), ldz = sanitize(toLightDir3?.[2], 0);
  const ll = Math.hypot(ldx, ldy, ldz) || 1.0;
  const cosV = -((sdx / sl) * (ldx / ll) + (sdy / sl) * (ldy / ll) + (sdz / sl) * (ldz / ll));
  if (cosV <= outerCos) return 0.0;
  const effInner = Math.max(outerCos + 1e-4, sanitize(innerCos, outerCos));
  const t = clamp((cosV - outerCos) / (effInner - outerCos), 0.0, 1.0);
  const smoothCone = t * t * (3.0 - 2.0 * t);
  return Math.max(0.0, cosV) * smoothCone;
}

/** CPU 同源统一局部光源（点光 + 聚光）总衰减求值。 */
export function evalUnifiedLocalLightAttenCpu({
  toLight3, radius, intensity = 1.0, falloff = DEFAULT_BOX_LIGHT_FALLOFF,
  spotDir3 = null, outerCos = POINT_LIGHT_OUTER_COS_SENTINEL, innerCos = 0.0,
}) {
  const dx = sanitize(toLight3?.[0], 0), dy = sanitize(toLight3?.[1], 0), dz = sanitize(toLight3?.[2], 0);
  const distSq = dx * dx + dy * dy + dz * dz;
  const distAtten = evalLisyarusDistanceAttenCpu(distSq, radius, intensity, falloff);
  if (distAtten <= 0.0 || outerCos <= -1.0) return distAtten;
  const invDist = 1.0 / Math.sqrt(Math.max(distSq, 1e-8));
  return distAtten * evalBoxSpotAngleAttenCpu(spotDir3, [dx * invDist, dy * invDist, dz * invDist], outerCos, innerCos);
}

/** CPU 统一光源采样器（支持 directional / point / spot，可选复用 out 对象实现零 GC）。 */
export function evalUnifiedLightSampleCpu(light, worldPos3 = [0, 0, 0], out = null) {
  const res = out || { toLightDir: [0, 1, 0], distance: 0, attenuation: 0, radiance: [0, 0, 0] };
  const type = String(light?.type || light?.lightType || FT_LIGHT_TYPES.POINT).toLowerCase();
  const col = Array.isArray(light?.color) ? light.color : [1, 1, 1];
  const intensity = Math.max(0, sanitize(light?.intensity, 1.0));

  if (type === FT_LIGHT_TYPES.DIRECTIONAL) {
    const d = Array.isArray(light?.direction) ? light.direction : [0.5, 0.8, 0.3];
    const dl = Math.hypot(d[0] || 0, d[1] || 0, d[2] || 0) || 1.0;
    res.toLightDir[0] = (d[0] || 0) / dl; res.toLightDir[1] = (d[1] || 0) / dl; res.toLightDir[2] = (d[2] || 0) / dl;
    res.distance = Infinity;
    res.attenuation = intensity;
  } else {
    const lx = sanitize(light?.x ?? light?.position?.[0], 0) - sanitize(worldPos3?.[0], 0);
    const ly = sanitize(light?.y ?? light?.position?.[1], 0) - sanitize(worldPos3?.[1], 0);
    const lz = sanitize(light?.z ?? light?.position?.[2], 0) - sanitize(worldPos3?.[2], 0);
    const distSq = lx * lx + ly * ly + lz * lz;
    const dist = Math.sqrt(Math.max(distSq, 1e-8));
    res.toLightDir[0] = lx / dist; res.toLightDir[1] = ly / dist; res.toLightDir[2] = lz / dist;
    res.distance = dist;
    const radius = Math.max(0.05, sanitize(light?.radius ?? light?.range, 16));
    const falloff = Math.max(0, sanitize(light?.falloff, DEFAULT_BOX_LIGHT_FALLOFF));
    const { outerCos, innerCos } = resolveLightSpotCosines({ ...light, type });
    res.attenuation = evalUnifiedLocalLightAttenCpu({
      toLight3: [lx, ly, lz], radius, intensity, falloff,
      spotDir3: light?.direction || [0, -1, 0], outerCos, innerCos,
    });
  }
  res.radiance[0] = (Number(col[0]) || 0) * res.attenuation;
  res.radiance[1] = (Number(col[1]) || 0) * res.attenuation;
  res.radiance[2] = (Number(col[2]) || 0) * res.attenuation;
  return res;
}

/** 生成 WGSL 版单一真源 BoxLight Lisyarus 距离衰减 + 双锥聚光函数库（供 FT-VM Tile Resolve 与四轨 UnifiedHybrid 共用）。 */
export function buildFtUnifiedLightWgsl() {
  return /* wgsl */ `
fn ftLisyarusFalloff(distSq : f32, radius : f32, falloff : f32) -> f32 {
  let r2 = max(radius * radius, 1e-6);
  let s2 = distSq / r2;
  if (s2 >= 1.0) { return 0.0; }
  let om = 1.0 - s2;
  return (om * om) / (1.0 + max(falloff, 0.0) * s2);
}
fn ftLisyarusDistanceAtten(distSq : f32, radius : f32, intensity : f32, falloff : f32) -> f32 {
  return max(intensity, 0.0) * ftLisyarusFalloff(distSq, radius, falloff);
}
fn ftBoxSpotAngleAtten(spotDir : vec3<f32>, toLightDir : vec3<f32>, outerCos : f32, innerCos : f32) -> f32 {
  if (outerCos <= -1.0) { return 1.0; }
  let cosV = dot(normalize(spotDir), -toLightDir);
  if (cosV <= outerCos) { return 0.0; }
  let effInner = max(outerCos + 1e-4, innerCos);
  let t = clamp((cosV - outerCos) / (effInner - outerCos), 0.0, 1.0);
  let smoothCone = t * t * (3.0 - 2.0 * t);
  return max(0.0, cosV) * smoothCone;
}
fn ftEvalUnifiedLocalLightAtten(
  toLight : vec3<f32>, radius : f32, intensity : f32, falloff : f32,
  spotDir : vec3<f32>, outerCos : f32, innerCos : f32
) -> f32 {
  let distSq = dot(toLight, toLight);
  let distAtten = ftLisyarusDistanceAtten(distSq, radius, intensity, falloff);
  if (distAtten <= 0.0 || outerCos <= -1.0) { return distAtten; }
  let invDist = inverseSqrt(max(distSq, 1e-8));
  return distAtten * ftBoxSpotAngleAtten(spotDir, toLight * invDist, outerCos, innerCos);
}
`;
}

/** 生成 GLSL 300 es 版单一真源 BoxLight Lisyarus 距离衰减 + 双锥聚光函数库（与 WGSL & CPU 逐指令 1:1 同源）。 */
export function buildFtUnifiedLightGlsl300() {
  return /* glsl */ `
float ftLisyarusFalloff(float distSq, float radius, float falloff) {
  float r2 = max(radius * radius, 1e-6);
  float s2 = distSq / r2;
  if (s2 >= 1.0) return 0.0;
  float om = 1.0 - s2;
  return (om * om) / (1.0 + max(falloff, 0.0) * s2);
}
float ftLisyarusDistanceAtten(float distSq, float radius, float intensity, float falloff) {
  return max(intensity, 0.0) * ftLisyarusFalloff(distSq, radius, falloff);
}
float ftBoxSpotAngleAtten(vec3 spotDir, vec3 toLightDir, float outerCos, float innerCos) {
  if (outerCos <= -1.0) return 1.0;
  float cosV = dot(normalize(spotDir), -toLightDir);
  if (cosV <= outerCos) return 0.0;
  float effInner = max(outerCos + 1e-4, innerCos);
  float t = clamp((cosV - outerCos) / (effInner - outerCos), 0.0, 1.0);
  float smoothCone = t * t * (3.0 - 2.0 * t);
  return max(0.0, cosV) * smoothCone;
}
float ftEvalUnifiedLocalLightAtten(
  vec3 toLight, float radius, float intensity, float falloff,
  vec3 spotDir, float outerCos, float innerCos
) {
  float distSq = dot(toLight, toLight);
  float distAtten = ftLisyarusDistanceAtten(distSq, radius, intensity, falloff);
  if (distAtten <= 0.0 || outerCos <= -1.0) return distAtten;
  float invDist = inversesqrt(max(distSq, 1e-8));
  return distAtten * ftBoxSpotAngleAtten(spotDir, toLight * invDist, outerCos, innerCos);
}
`;
}

export const WGSL_FT_UNIFIED_LIGHT_SNIPPET = buildFtUnifiedLightWgsl();
export const GLSL300_FT_UNIFIED_LIGHT_SNIPPET = buildFtUnifiedLightGlsl300();
