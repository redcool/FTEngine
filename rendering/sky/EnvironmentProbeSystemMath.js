// EnvironmentProbeSystemMath.js — 环境探针系统契约常量、HDR 解码、盒式柔边权重、Box Projection 与解析环境采样器（L2 · <=170L）。
// 单一职责：提供与运行期状态解耦的纯数学工具与探针体积规格归一化，供 EnvironmentProbeSystem 与烘焙混合助手共用。

import { projectEnvironmentToDualSh } from './SphericalHarmonicsCore.js';

export const ENVIRONMENT_PROBE_LIMITS = Object.freeze({
  MAX_LOCAL_IBL_PROBES: 2,
  GLOBAL_IBL_FALLBACK_SLOTS: 1,
  SH_EXTRA_TEXTURE_SLOTS: 0,
  PMREM_MOBILE_SIZE: 64,
  PMREM_PC_SIZE: 128,
  DEFAULT_INTERIOR_MIN_AMBIENT_FLOOR: 0.14,
});

export const HDR_ENV_ENCODINGS = Object.freeze({
  RGBA16F: 'rgba16f',
  RGBM: 'rgbm',
});

export function clampProbeRange(value, minValue, maxValue) {
  return value < minValue ? minValue : value > maxValue ? maxValue : value;
}

export function clampProbeUnit(value) {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function sanitizeProbeFinite(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

export function normalizeProbeVec3(x, y, z, out = [0, 1, 0]) {
  const len = Math.hypot(x, y, z);
  if (len < 1e-6) {
    out[0] = 0; out[1] = 1; out[2] = 0;
    return out;
  }
  const inv = 1 / len;
  out[0] = x * inv; out[1] = y * inv; out[2] = z * inv;
  return out;
}

/**
 * 标准 roughness → PMREM Mipmap 级别映射：rough * (1.7 - 0.7 * rough) * maxMip。
 */
export function perceptualRoughnessToMipLevel(roughness, maxMip = 6) {
  const safeRough = clampProbeUnit(sanitizeProbeFinite(roughness, 0.5));
  return safeRough * (1.7 - 0.7 * safeRough) * Math.max(1, sanitizeProbeFinite(maxMip, 6));
}

/**
 * 标准 HDR 环境贴图解码（统一标准 .rgb 顺序，支持 RGBA16F 与 RGBM 编码）。
 */
export function decodeHdrEnvironment(encodedRgba, encoding = HDR_ENV_ENCODINGS.RGBA16F, rgbmRange = 6.0, outRgb = [0, 0, 0]) {
  const red = sanitizeProbeFinite(encodedRgba?.[0], 0);
  const green = sanitizeProbeFinite(encodedRgba?.[1], 0);
  const blue = sanitizeProbeFinite(encodedRgba?.[2], 0);
  const alpha = sanitizeProbeFinite(encodedRgba?.[3], 1);
  if (encoding === HDR_ENV_ENCODINGS.RGBM) {
    const scale = alpha * rgbmRange;
    outRgb[0] = red * scale;
    outRgb[1] = green * scale;
    outRgb[2] = blue * scale;
  } else {
    outRgb[0] = red;
    outRgb[1] = green;
    outRgb[2] = blue;
  }
  return outRgb;
}

/**
 * 盒式柔边探针权重：w = saturate(min(min(pos - boxMin, boxMax - pos)) / max(blendDistance, 0.001))。
 */
export function computeProbeBoxWeight(position, boxMin, boxMax, blendDistance = 1.5) {
  const safeBlend = Math.max(0.001, sanitizeProbeFinite(blendDistance, 1.5));
  const dx = Math.min(position[0] - boxMin[0], boxMax[0] - position[0]) / safeBlend;
  const dy = Math.min(position[1] - boxMin[1], boxMax[1] - position[1]) / safeBlend;
  const dz = Math.min(position[2] - boxMin[2], boxMax[2] - position[2]) / safeBlend;
  return clampProbeUnit(Math.min(dx, dy, dz));
}

/**
 * Box Projection 盒式视差反射方向校正（射线与探针盒 AABB 求交，使室内反射贴合空间透视）。
 */
export function evaluateBoxProjectedDirection(reflectDir, worldPos, probePos, boxMin, boxMax, enabled = true, outDir = [0, 0, 0]) {
  if (!enabled) return normalizeProbeVec3(reflectDir[0], reflectDir[1], reflectDir[2], outDir);
  const rx = Math.abs(reflectDir[0]) < 1e-6 ? (reflectDir[0] >= 0 ? 1e-6 : -1e-6) : reflectDir[0];
  const ry = Math.abs(reflectDir[1]) < 1e-6 ? (reflectDir[1] >= 0 ? 1e-6 : -1e-6) : reflectDir[1];
  const rz = Math.abs(reflectDir[2]) < 1e-6 ? (reflectDir[2] >= 0 ? 1e-6 : -1e-6) : reflectDir[2];

  const tx = ((rx > 0 ? boxMax[0] : boxMin[0]) - worldPos[0]) / rx;
  const ty = ((ry > 0 ? boxMax[1] : boxMin[1]) - worldPos[1]) / ry;
  const tz = ((rz > 0 ? boxMax[2] : boxMin[2]) - worldPos[2]) / rz;
  const hitDist = Math.min(tx, ty, tz);

  return normalizeProbeVec3(
    (worldPos[0] - probePos[0]) + rx * hitDist,
    (worldPos[1] - probePos[1]) + ry * hitDist,
    (worldPos[2] - probePos[2]) + rz * hitDist,
    outDir
  );
}

export function buildAnalyticProbeSampler({
  skyColor = [0.46, 0.62, 0.88],
  horizonColor = [0.68, 0.64, 0.58],
  groundColor = [0.22, 0.20, 0.18],
  accentDir = [0.4, 0.72, 0.56],
  accentColor = [1.8, 1.45, 0.95],
  accentPower = 10.0,
} = {}) {
  const lightDir = normalizeProbeVec3(accentDir[0], accentDir[1], accentDir[2], [0, 1, 0]);
  return (dx, dy, dz) => {
    const upT = clampProbeUnit(dy);
    const downT = clampProbeUnit(-dy);
    let r = dy >= 0 ? horizonColor[0] + (skyColor[0] - horizonColor[0]) * upT : horizonColor[0] + (groundColor[0] - horizonColor[0]) * downT;
    let g = dy >= 0 ? horizonColor[1] + (skyColor[1] - horizonColor[1]) * upT : horizonColor[1] + (groundColor[1] - horizonColor[1]) * downT;
    let b = dy >= 0 ? horizonColor[2] + (skyColor[2] - horizonColor[2]) * upT : horizonColor[2] + (groundColor[2] - horizonColor[2]) * downT;
    const lobe = Math.pow(clampProbeUnit(dx * lightDir[0] + dy * lightDir[1] + dz * lightDir[2]), accentPower);
    r += accentColor[0] * lobe;
    g += accentColor[1] * lobe;
    b += accentColor[2] * lobe;
    return [r, g, b];
  };
}

export function createNormalizedProbeVolume(spec = {}, defaultId = 'env_probe_1', shFaceSize = 12) {
  const id = String(spec.id || defaultId);
  const rawMin = [
    sanitizeProbeFinite(spec.boxMin?.[0] ?? spec.boxMin?.x, -6),
    sanitizeProbeFinite(spec.boxMin?.[1] ?? spec.boxMin?.y, 0),
    sanitizeProbeFinite(spec.boxMin?.[2] ?? spec.boxMin?.z, -6),
  ];
  const rawMax = [
    sanitizeProbeFinite(spec.boxMax?.[0] ?? spec.boxMax?.x, 6),
    sanitizeProbeFinite(spec.boxMax?.[1] ?? spec.boxMax?.y, 4),
    sanitizeProbeFinite(spec.boxMax?.[2] ?? spec.boxMax?.z, 6),
  ];
  const boxMin = [Math.min(rawMin[0], rawMax[0]), Math.min(rawMin[1], rawMax[1]), Math.min(rawMin[2], rawMax[2])];
  const boxMax = [Math.max(rawMin[0], rawMax[0]), Math.max(rawMin[1], rawMax[1]), Math.max(rawMin[2], rawMax[2])];
  const probePos = [
    sanitizeProbeFinite(spec.probePos?.[0] ?? spec.probePos?.x, (boxMin[0] + boxMax[0]) * 0.5),
    sanitizeProbeFinite(spec.probePos?.[1] ?? spec.probePos?.y, (boxMin[1] + boxMax[1]) * 0.5),
    sanitizeProbeFinite(spec.probePos?.[2] ?? spec.probePos?.z, (boxMin[2] + boxMax[2]) * 0.5),
  ];
  const isInterior = Boolean(spec.isInterior);
  const defaultInteriorEnv = {
    skyColor: [0.18, 0.17, 0.15], horizonColor: [0.22, 0.20, 0.18], groundColor: [0.12, 0.11, 0.10],
    accentDir: [0.3, 0.45, 0.84], accentColor: [0.85, 0.58, 0.32], accentPower: 8.0,
  };
  const sampler = typeof spec.sampler === 'function'
    ? spec.sampler
    : buildAnalyticProbeSampler(spec.analyticEnv || (isInterior ? defaultInteriorEnv : {}));
  const baked = spec.sh9 && spec.sh16
    ? { sh9: new Float32Array(spec.sh9), sh16: new Float32Array(spec.sh16) }
    : projectEnvironmentToDualSh({ sampleDirectionRgb: sampler, faceSize: shFaceSize });
  const dx = boxMax[0] - boxMin[0], dy = boxMax[1] - boxMin[1], dz = boxMax[2] - boxMin[2];

  return {
    id, isGlobal: false, isInterior, boxMin, boxMax, probePos,
    blendDistance: Math.max(0.05, sanitizeProbeFinite(spec.blendDistance, 1.6)),
    importance: Math.round(sanitizeProbeFinite(spec.importance, isInterior ? 10 : 1)),
    boxProjection: spec.boxProjection !== false,
    hdrEncoding: spec.hdrEncoding === HDR_ENV_ENCODINGS.RGBA16F ? HDR_ENV_ENCODINGS.RGBA16F : HDR_ENV_ENCODINGS.RGBM,
    interiorMinAmbientFloor: clampProbeRange(
      sanitizeProbeFinite(spec.interiorMinAmbientFloor, isInterior ? ENVIRONMENT_PROBE_LIMITS.DEFAULT_INTERIOR_MIN_AMBIENT_FLOOR : 0.0),
      0, 0.5
    ),
    volumeDiagSq: dx * dx + dy * dy + dz * dz,
    sampler, sh9: baked.sh9, sh16: baked.sh16,
  };
}
