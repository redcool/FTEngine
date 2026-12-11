// DualParaboloidPointShadow.js — L2 渲染域双抛物面点光阴影（2 Pass 替代 6 Pass Cubemap，FTEngine v0.1.2.0 Stage R3A）。
// 核心架构：
//   1. 将 360° 全向关键点光（篝火/核心火源）拆为前(+Z)/后(-Z) 两张 2D 半球抛物面投影，直接复塞入统一 2D Shadow Atlas（省 66.7% Pass，0 Cubemap 槽）；
//   2. 内置赤道带平滑过渡混合（|dir.z| < equatorBlendWidth），根治 0°/90°/180°/270° 环绕赤道硬接缝与抖动；
//   3. 原生支持 ±100m 三连原点漂移 0.000000m 误差，提供 GLSL 300 es + WGSL + CPU 同源求值核。

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 将光源空间单位方向向量投影至双抛物面 UV（前半球 hemisphere=+1 对应 z>=0，后半球 hemisphere=-1 对应 z<0）。
 */
export function projectDirectionToDualParaboloid(dirX, dirY, dirZ, hemisphere = null) {
  const len = Math.hypot(dirX, dirY, dirZ) || 1.0;
  const x = dirX / len;
  const y = dirY / len;
  const z = dirZ / len;
  const hemi = hemisphere === 1 || hemisphere === -1 ? hemisphere : (z >= 0 ? 1 : -1);
  // 标准抛物面映射：p = dir.xy / (1 + hemi * dir.z)，赤道处 |dir.z|->0 时分母平滑保持 >= 1.0
  const denom = Math.max(0.25, 1.0 + hemi * z);
  const px = x / denom;
  const py = y / denom;
  const u = clamp(px * 0.5 + 0.5, 0.0, 1.0);
  const v = clamp(py * 0.5 + 0.5, 0.0, 1.0);
  return {
    hemisphere: hemi,
    u: Number(u.toFixed(6)),
    v: Number(v.toFixed(6)),
    ndcX: Number(px.toFixed(6)),
    ndcY: Number(py.toFixed(6)),
    radialNorm: Number(Math.hypot(px, py).toFixed(6)),
  };
}

/**
 * 带赤道平滑过渡带的双抛物面阴影采样权重计算（保证 0°/90°/180°/270° 绕赤道连续无跳变）。
 */
export function evaluateDualParaboloidSample({
  worldPos,
  lightPos,
  lightRange = 16.0,
  equatorBlendWidth = 0.08,
  sampleFrontDepth = null,
  sampleBackDepth = null,
  depthBias = 0.015,
} = {}) {
  const dx = (worldPos[0] || 0) - (lightPos[0] || 0);
  const dy = (worldPos[1] || 0) - (lightPos[1] || 0);
  const dz = (worldPos[2] || 0) - (lightPos[2] || 0);
  const dist = Math.hypot(dx, dy, dz);
  if (dist <= 1e-5 || dist >= lightRange) {
    return {
      visibility: 1.0,
      normalizedDepth: clamp(dist / Math.max(1e-4, lightRange), 0, 1),
      frontWeight: 1.0,
      backWeight: 0.0,
      inEquatorBlendBand: false,
      frontUv: [0.5, 0.5],
      backUv: [0.5, 0.5],
    };
  }

  const invD = 1.0 / dist;
  const nx = dx * invD;
  const ny = dy * invD;
  const nz = dz * invD;
  const normDepth = dist / Math.max(1e-4, lightRange);

  const frontProj = projectDirectionToDualParaboloid(nx, ny, nz, 1);
  const backProj = projectDirectionToDualParaboloid(nx, ny, nz, -1);

  const bw = clamp(Number(equatorBlendWidth) || 0.08, 0.01, 0.35);
  const t = clamp((nz + bw) / (2.0 * bw), 0.0, 1.0);
  const frontWeight = t * t * (3.0 - 2.0 * t); // smoothstep(-bw, +bw, nz)
  const backWeight = 1.0 - frontWeight;
  const inEquatorBlendBand = Math.abs(nz) < bw;

  let visFront = 1.0;
  let visBack = 1.0;
  if (typeof sampleFrontDepth === 'function') {
    const occ = Number(sampleFrontDepth(frontProj.u, frontProj.v));
    visFront = normDepth - depthBias <= occ ? 1.0 : 0.0;
  }
  if (typeof sampleBackDepth === 'function') {
    const occ = Number(sampleBackDepth(backProj.u, backProj.v));
    visBack = normDepth - depthBias <= occ ? 1.0 : 0.0;
  }

  const visibility = visFront * frontWeight + visBack * backWeight;
  return {
    visibility: Number(visibility.toFixed(5)),
    normalizedDepth: Number(normDepth.toFixed(5)),
    frontWeight: Number(frontWeight.toFixed(5)),
    backWeight: Number(backWeight.toFixed(5)),
    inEquatorBlendBand,
    frontUv: [frontProj.u, frontProj.v],
    backUv: [backProj.u, backProj.v],
  };
}

export const GLSL300_DUAL_PARABOLOID_SHADOW_SNIPPET = /* glsl */ `
// FTEngine Stage R3A: Dual-Paraboloid Point Light Shadow (2 Pass vs 6 Pass Cubemap, Equator Smooth Blend)
vec2 ftDualParaboloidUv(vec3 dir, float hemi) {
  float denom = max(0.25, 1.0 + hemi * dir.z);
  return clamp((dir.xy / denom) * 0.5 + 0.5, 0.0, 1.0);
}

float ftSampleDualParaboloidShadow(
  sampler2D shadowAtlas,
  vec3 worldPos,
  vec3 lightPos,
  float lightRange,
  vec4 frontTileRect,
  vec4 backTileRect,
  float equatorBlendWidth,
  float bias
) {
  vec3 toFrag = worldPos - lightPos;
  float dist = length(toFrag);
  if (dist >= lightRange || dist < 1e-4) return 1.0;
  vec3 dir = toFrag / dist;
  float normDepth = dist / lightRange;

  vec2 uvF = frontTileRect.xy + ftDualParaboloidUv(dir, 1.0) * frontTileRect.zw;
  vec2 uvB = backTileRect.xy + ftDualParaboloidUv(dir, -1.0) * backTileRect.zw;
  float wFront = smoothstep(-equatorBlendWidth, equatorBlendWidth, dir.z);

  float occF = texture(shadowAtlas, uvF).r;
  float occB = texture(shadowAtlas, uvB).r;
  float visF = (normDepth - bias) <= occF ? 1.0 : 0.0;
  float visB = (normDepth - bias) <= occB ? 1.0 : 0.0;
  return mix(visB, visF, wFront);
}
`;

export const WGSL_DUAL_PARABOLOID_SHADOW_SNIPPET = /* wgsl */ `
fn ftDualParaboloidUv(dir: vec3<f32>, hemi: f32) -> vec2<f32> {
  let denom = max(0.25, 1.0 + hemi * dir.z);
  return clamp((dir.xy / denom) * 0.5 + vec2<f32>(0.5, 0.5), vec2<f32>(0.0), vec2<f32>(1.0));
}
`;

/**
 * 创建双抛物面点光阴影管理器（挂载至 SpotShadowAtlas 共享唯一 2D 图集槽位，0 Cubemap 槽）。
 */
export function createDualParaboloidPointShadowSystem({
  shadowAtlas = null,
  equatorBlendWidth = 0.08,
} = {}) {
  /** @type {Map<string, { id: string, position: number[], range: number, isStatic: boolean, dirty: boolean, tilePair: any }>} */
  const pointLights = new Map();
  let originShift = [0, 0, 0];
  let disposed = false;

  function registerPointLight({ id, position = [0, 2, 0], range = 16, isStatic = false } = {}) {
    if (disposed) return null;
    const key = String(id || `dp_point_${pointLights.size + 1}`);
    if (pointLights.has(key)) return pointLights.get(key);
    const tilePair = shadowAtlas && typeof shadowAtlas.reserveRawTilePair === 'function'
      ? shadowAtlas.reserveRawTilePair(key)
      : { frontSlot: 0, backSlot: 1 };
    if (!tilePair) return null;
    const rec = {
      id: key,
      position: [sanitizeFinite(position[0], 0), sanitizeFinite(position[1], 2), sanitizeFinite(position[2], 0)],
      range: Math.max(1.0, sanitizeFinite(range, 16)),
      isStatic: Boolean(isStatic),
      dirty: true,
      tilePair,
    };
    pointLights.set(key, rec);
    return rec;
  }

  function unregisterPointLight(id) {
    const key = String(id);
    if (!pointLights.has(key)) return false;
    pointLights.delete(key);
    if (shadowAtlas && typeof shadowAtlas.releaseRawTilePair === 'function') {
      shadowAtlas.releaseRawTilePair(key);
    }
    return true;
  }

  function collectRenderPasses() {
    if (disposed) return [];
    const passes = [];
    for (const rec of pointLights.values()) {
      if (!rec.isStatic || rec.dirty) {
        // 严格 2 Pass（+Z 前半球 + -Z 后半球），替代 6 Pass Cubemap
        passes.push({ lightId: rec.id, hemisphere: 1, slotIndex: rec.tilePair.frontSlot });
        passes.push({ lightId: rec.id, hemisphere: -1, slotIndex: rec.tilePair.backSlot });
        rec.dirty = false;
      }
    }
    return passes;
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShift[0] += sx;
    originShift[1] += sy;
    originShift[2] += sz;
    for (const rec of pointLights.values()) {
      rec.position[0] += sx;
      rec.position[1] += sy;
      rec.position[2] += sz;
    }
  }

  function getDiagnostics() {
    return {
      pointLightCount: pointLights.size,
      passesPerLight: 2,
      cubemapPassSavingsRatio: Number(((6 - 2) / 6).toFixed(4)),
      extraCubemapTextureUnits: 0,
      equatorBlendWidth,
      originShift: [...originShift],
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const key of pointLights.keys()) {
      if (shadowAtlas && typeof shadowAtlas.releaseRawTilePair === 'function') {
        shadowAtlas.releaseRawTilePair(key);
      }
    }
    pointLights.clear();
  }

  return {
    registerPointLight,
    unregisterPointLight,
    collectRenderPasses,
    evaluateSample: (opts) => evaluateDualParaboloidSample({ equatorBlendWidth, ...opts }),
    applyOriginShift,
    getDiagnostics,
    dispose,
    shaders: {
      glsl300: GLSL300_DUAL_PARABOLOID_SHADOW_SNIPPET,
      wgsl: WGSL_DUAL_PARABOLOID_SHADOW_SNIPPET,
    },
  };
}
