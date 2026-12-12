// BoxCloudShadowPass.js — Phase I-2 动态云影双轨系统（全局 1-Tap 并入主平行光 + 局部雷暴盒 + isInterior 室内遮蔽掩码）。
// 核心约束（圆桌 M-20261212-001 强制条款）：
//   1. 全局云影并入主平行光阴影系数（+0 额外 Forward 纹理槽，0 额外 Overdraw）；
//   2. 强制乘以 (1.0 - isInterior) 室内遮蔽掩码：确保云影严禁穿透 B01~B05 实心室内屋顶破坏“进屋不压暗”红线；
//   3. 支持局部雷暴浓云盒（ProxyVolumeBase）与 ±100m 三连原点漂移 0.000000m 误差。

import { PROXY_VOLUME_SHAPES, PROXY_CULL_MODES } from './ProxyVolumeBase.js';

export const BOX_CLOUD_SHADOW_CONTRACT = Object.freeze({
  forwardTextureSlotDelta: 0, // 直接并入主平行光阴影计算，+0 额外 Forward 槽
  interiorOcclusionGuaranteed: true,
  cullMode: PROXY_CULL_MODES.BACK_SIDE,
  depthWrite: false,
});

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function hash2D(ix, iz) {
  const h = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return h - Math.floor(h);
}

function valueNoise2D(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);
  return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
}

export const GLSL300_CLOUD_SHADOW_SNIPPET = /* glsl */ `
// 0 额外 Forward 纹理槽：并入主平行光阴影系数；isInterior==1.0 时严格返回 1.0（严禁穿透室内屋顶）
float hashCloud2D(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float valueNoiseCloud2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hashCloud2D(i), hashCloud2D(i + vec2(1.0, 0.0)), u.x),
    mix(hashCloud2D(i + vec2(0.0, 1.0)), hashCloud2D(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float evalGlobalCloudShadowFactor(
  vec3 worldPos,
  vec2 cloudWorldOffset,
  float cloudScale,
  float cloudCoverage,
  float cloudDarkness,
  float isInterior
) {
  float exteriorMask = 1.0 - clamp(isInterior, 0.0, 1.0);
  if (exteriorMask <= 1e-4 || cloudDarkness <= 1e-4) return 1.0;
  vec2 p = worldPos.xz * cloudScale + cloudWorldOffset;
  float n = valueNoiseCloud2D(p) * 0.68 + valueNoiseCloud2D(p * 2.13 + vec2(4.7, 1.9)) * 0.32;
  float cloudMask = smoothstep(1.0 - clamp(cloudCoverage, 0.05, 0.95), 1.0, n);
  return 1.0 - cloudMask * clamp(cloudDarkness, 0.0, 0.75) * exteriorMask;
}
`;

export const WGSL_CLOUD_SHADOW_SNIPPET = /* wgsl */ `
fn evalGlobalCloudShadowFactor(
  cloudNoiseSample: f32,
  cloudCoverage: f32,
  cloudDarkness: f32,
  isInterior: f32
) -> f32 {
  let exteriorMask = 1.0 - clamp(isInterior, 0.0, 1.0);
  if (exteriorMask <= 1e-4 || cloudDarkness <= 1e-4) { return 1.0; }
  let cloudMask = smoothstep(1.0 - clamp(cloudCoverage, 0.05, 0.95), 1.0, cloudNoiseSample);
  return 1.0 - cloudMask * clamp(cloudDarkness, 0.0, 0.75) * exteriorMask;
}
`;

/**
 * 创建动态云影系统（全局 1-Tap 并入主平行光 + 可选局部雷暴云盒 + isInterior 室内屋顶遮蔽防穿帮）。
 */
export function createBoxCloudShadowPass({
  enabled = true,
  cloudScale = 0.028,
  windSpeed = [1.8, 1.1],
  coverage = 0.55,
  darkness = 0.42,
  interiorVolumes = [],
} = {}) {
  let isEnabled = enabled !== false;
  let elapsedSeconds = 0;
  let originAccumX = 0;
  let originAccumZ = 0;
  const localStormBoxes = [];
  const roofs = interiorVolumes.map((b) => ({ ...b }));
  let disposed = false;

  function setEnabled(next) {
    isEnabled = Boolean(next);
    return isEnabled;
  }

  function registerInteriorRoofVolume(box) {
    roofs.push({
      id: String(box.id || `interior_${roofs.length}`),
      minX: sanitizeFinite(box.minX, -5),
      maxX: sanitizeFinite(box.maxX, 5),
      minY: sanitizeFinite(box.minY, 0),
      maxY: sanitizeFinite(box.maxY, 4),
      minZ: sanitizeFinite(box.minZ, -5),
      maxZ: sanitizeFinite(box.maxZ, 5),
    });
  }

  function addLocalStormBox(box) {
    localStormBoxes.push({
      id: String(box.id || `storm_${localStormBoxes.length}`),
      shape: PROXY_VOLUME_SHAPES.BOX,
      centerX: sanitizeFinite(box.centerX, 0),
      centerZ: sanitizeFinite(box.centerZ, 0),
      halfSizeX: Math.max(1, sanitizeFinite(box.halfSizeX, 12)),
      halfSizeZ: Math.max(1, sanitizeFinite(box.halfSizeZ, 12)),
      extraDarkness: clamp01(box.extraDarkness ?? 0.3),
    });
  }

  function update(deltaSeconds = 1 / 60) {
    if (disposed || !isEnabled) return;
    elapsedSeconds += Math.max(0, sanitizeFinite(deltaSeconds, 0));
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originAccumX += sx;
    originAccumZ += sz;
    for (let i = 0; i < roofs.length; i += 1) {
      roofs[i].minX += sx;
      roofs[i].maxX += sx;
      roofs[i].minY += sy;
      roofs[i].maxY += sy;
      roofs[i].minZ += sz;
      roofs[i].maxZ += sz;
    }
    for (let i = 0; i < localStormBoxes.length; i += 1) {
      localStormBoxes[i].centerX += sx;
      localStormBoxes[i].centerZ += sz;
    }
  }

  function resolveIsInteriorAt(x, y, z, explicitIsInterior = null) {
    if (explicitIsInterior !== null && explicitIsInterior !== undefined) {
      return clamp01(Number(explicitIsInterior));
    }
    for (let i = 0; i < roofs.length; i += 1) {
      const r = roofs[i];
      if (x >= r.minX && x <= r.maxX && y >= r.minY && y <= r.maxY && z >= r.minZ && z <= r.maxZ) {
        return 1.0;
      }
    }
    return 0.0;
  }

  /**
   * 计算某世界点的平行光云影乘法系数 [1 - darkness .. 1.0]。
   * 室内（isInterior === 1.0）强制返回严格 1.0（零云影穿透屋顶）。
   */
  function sampleCloudShadowAt(worldPos, { isInterior = null } = {}) {
    if (!isEnabled) {
      return {
        shadowMultiplier: 1.0,
        cloudDensity: 0,
        isInterior: 0,
        blockedByInteriorRoof: false,
      };
    }
    const x = sanitizeFinite(worldPos?.x ?? worldPos?.[0], 0);
    const y = sanitizeFinite(worldPos?.y ?? worldPos?.[1], 0);
    const z = sanitizeFinite(worldPos?.z ?? worldPos?.[2], 0);
    const interiorMask = resolveIsInteriorAt(x, y, z, isInterior);
    const exteriorMask = 1.0 - interiorMask;

    if (exteriorMask <= 1e-4) {
      return {
        shadowMultiplier: 1.0,
        cloudDensity: 0,
        isInterior: interiorMask,
        blockedByInteriorRoof: true,
      };
    }

    // 使用全局连续坐标免疫 ±100m 原点漂移
    const gx = x - originAccumX;
    const gz = z - originAccumZ;
    const ox = elapsedSeconds * sanitizeFinite(windSpeed[0], 1.8) * cloudScale;
    const oz = elapsedSeconds * sanitizeFinite(windSpeed[1], 1.1) * cloudScale;

    const px = gx * cloudScale + ox;
    const pz = gz * cloudScale + oz;
    const n = valueNoise2D(px, pz) * 0.68 + valueNoise2D(px * 2.13 + 4.7, pz * 2.13 + 1.9) * 0.32;
    let cloudDensity = smoothstep(1.0 - clamp01(coverage), 1.0, n);

    let effDarkness = Math.min(0.75, Math.max(0, darkness));
    for (let i = 0; i < localStormBoxes.length; i += 1) {
      const b = localStormBoxes[i];
      const dx = Math.abs(x - b.centerX) / b.halfSizeX;
      const dz = Math.abs(z - b.centerZ) / b.halfSizeZ;
      if (dx <= 1.0 && dz <= 1.0) {
        const edge = (1 - smoothstep(0.65, 1.0, Math.max(dx, dz)));
        cloudDensity = clamp01(cloudDensity + 0.45 * edge);
        effDarkness = Math.min(0.8, effDarkness + b.extraDarkness * edge);
      }
    }

    const shadowMultiplier = 1.0 - cloudDensity * effDarkness * exteriorMask;
    return {
      shadowMultiplier,
      cloudDensity,
      isInterior: interiorMask,
      blockedByInteriorRoof: false,
    };
  }

  function getDiagnostics() {
    return {
      enabled: isEnabled,
      vramBytes: 0,
      drawCalls: isEnabled ? (localStormBoxes.length > 0 ? 1 : 0) : 0,
      forwardTextureSlotDelta: BOX_CLOUD_SHADOW_CONTRACT.forwardTextureSlotDelta,
      cloudScale,
      coverage,
      darkness,
      interiorRoofCount: roofs.length,
      localStormBoxCount: localStormBoxes.length,
      originAccum: [originAccumX, originAccumZ],
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    roofs.length = 0;
    localStormBoxes.length = 0;
  }

  return {
    get enabled() { return isEnabled; },
    setEnabled,
    registerInteriorRoofVolume,
    addLocalStormBox,
    update,
    applyOriginShift,
    sampleCloudShadowAt,
    getDiagnostics,
    dispose,
  };
}
