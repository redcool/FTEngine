// EventDrivenCsmShadowSystem.js — 2~3 级 CSM 级联阴影 + 静动分离事件驱动平行光阴影系统。
// 职责：
//   1. 实用对数/线性混合级联分割（Practical Split Scheme）+ 世界纹素网格对齐（Texel Snapping）杜绝相机移动阴影边缘抖动。
//   2. 静态平行光阴影图（事件驱动，太阳静止且无区块/建筑变动时严格 0 DrawCall！）：
//      仅在 3 类事件触发 2~3 帧切片刷新：① 太阳/月亮跨阶段或 Δangle > 1°；② 区块流式装卸载或 100m 原点漂移；③ 静态建筑炸毁/新建。
//   3. 近景动态阴影图（0~35m 每帧仅画角色/机甲/怪物/载具），提供 GLSL 300 es + WGSL 双轨 min(staticShadow, dynamicShadow) 采样片段。

export const DAY_NIGHT_PHASES = Object.freeze({
  DAWN: Object.freeze({ id: 'dawn', label: '早上', azimuthDeg: 78, elevationDeg: 14, color: [1.0, 0.72, 0.48], isMoon: false }),
  MORNING: Object.freeze({ id: 'morning', label: '上午', azimuthDeg: 112, elevationDeg: 38, color: [1.0, 0.93, 0.82], isMoon: false }),
  NOON: Object.freeze({ id: 'noon', label: '中午', azimuthDeg: 175, elevationDeg: 68, color: [1.0, 0.98, 0.94], isMoon: false }),
  AFTERNOON: Object.freeze({ id: 'afternoon', label: '下午', azimuthDeg: 238, elevationDeg: 42, color: [1.0, 0.88, 0.72], isMoon: false }),
  DUSK: Object.freeze({ id: 'dusk', label: '傍晚', azimuthDeg: 276, elevationDeg: 12, color: [0.98, 0.56, 0.34], isMoon: false }),
  NIGHT_MOON: Object.freeze({ id: 'night_moon', label: '夜晚月亮', azimuthDeg: 210, elevationDeg: 48, color: [0.56, 0.68, 0.92], isMoon: true }),
});

export const SHADOW_UPDATE_REASONS = Object.freeze({
  NONE: 'none',
  INITIAL_BUILD: 'initial_build',
  SUN_MOVED: 'sun_moved',
  PHASE_CHANGED: 'phase_changed',
  STREAMING_CHANGED: 'streaming_changed',
  ORIGIN_SHIFTED: 'origin_shifted',
  BUILDING_MUTATED: 'building_mutated',
});

/** Power 包统一阴影过滤模式（0 变体切换：默认 POWER_3TAP 左上角 3-Tap 0.2/0.4/0.4 锐利低带宽）。 */
export const SHADOW_FILTER_MODES = Object.freeze({
  HARD_1TAP: 0,
  POWER_3TAP: 1,
  POWER_5TAP: 2,
  PCF_9TAP: 3,
});

export function normalizeShadowFilterMode(mode) {
  if (typeof mode === 'number' && Number.isFinite(mode)) {
    return Math.max(0, Math.min(3, Math.trunc(mode)));
  }
  const s = String(mode ?? 'power3').trim().toLowerCase();
  if (s === 'hard' || s === 'hard1' || s === '1tap' || s === '0') return SHADOW_FILTER_MODES.HARD_1TAP;
  if (s === 'power5' || s === '5tap' || s === '2') return SHADOW_FILTER_MODES.POWER_5TAP;
  if (s === 'pcf9' || s === '9tap' || s === 'soft9' || s === '3') return SHADOW_FILTER_MODES.PCF_9TAP;
  return SHADOW_FILTER_MODES.POWER_3TAP;
}

/** CPU 同源 Power 阴影滤波计算器（严格对齐 GLSL/WGSL 权重：3-Tap=0.2/0.4/0.4，5-Tap=0.2/0.25/0.25/0.15/0.15）。 */
export function evaluatePowerShadowFilterCpu({ c0 = 1, cLeft = 1, cTop = 1, cRight = 1, cBottom = 1 } = {}, mode = SHADOW_FILTER_MODES.POWER_3TAP) {
  const m = normalizeShadowFilterMode(mode);
  if (m === SHADOW_FILTER_MODES.HARD_1TAP) return Math.max(0, Math.min(1, sanitizeFinite(c0, 1)));
  if (m === SHADOW_FILTER_MODES.POWER_5TAP) {
    return c0 * 0.2 + (cLeft + cTop) * 0.25 + (cRight + cBottom) * 0.15;
  }
  return c0 * 0.2 + cLeft * 0.4 + cTop * 0.4;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeDir3(v) {
  const x = sanitizeFinite(v?.x, 0.4), y = sanitizeFinite(v?.y, 0.8), z = sanitizeFinite(v?.z, 0.4);
  const len = Math.hypot(x, y, z);
  return len < 1e-6 ? { x: 0, y: 1, z: 0 } : { x: x / len, y: y / len, z: z / len };
}

/** 根据太阳/月亮方位角与仰角生成指向光源的单位方向向量。 */
export function lightDirectionFromAngles(azimuthDeg, elevationDeg) {
  const az = sanitizeFinite(azimuthDeg, 120) * DEG_TO_RAD;
  const el = Math.max(4, Math.min(88, sanitizeFinite(elevationDeg, 45))) * DEG_TO_RAD;
  const cosEl = Math.cos(el);
  return normalizeDir3({ x: Math.cos(az) * cosEl, y: Math.sin(el), z: Math.sin(az) * cosEl });
}

export function angleBetweenDirsDeg(a, b) {
  return Math.acos(Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y + a.z * b.z))) * RAD_TO_DEG;
}

/** Practical Split Scheme 混合对数/均匀级联分割（支持 1~3 级 CSM，1 级为 WebGL2 低端实时退化模式）。 */
export function computePracticalCascadeSplits(near = 0.5, far = 280, cascadeCount = 3, lambda = 0.65) {
  const n = Math.max(0.1, sanitizeFinite(near, 0.5));
  const f = Math.max(n + 5, sanitizeFinite(far, 280));
  const count = Math.max(1, Math.min(3, Math.floor(sanitizeFinite(cascadeCount, 3))));
  const lam = Math.max(0, Math.min(1, sanitizeFinite(lambda, 0.65)));
  const splits = [n];
  for (let i = 1; i <= count; i += 1) {
    const p = i / count;
    splits.push(lam * (n * Math.pow(f / n, p)) + (1 - lam) * (n + (f - n) * p));
  }
  return splits;
}

/**
 * 计算带世界纹素网格对齐（Texel Snapping）的级联正交光空间参数，彻底杜绝相机平移时阴影边缘抖动。
 */
export function computeSnappedCascadeLightMatrix(centerWorld, cascadeRadius, lightDir, shadowResolution = 1024) {
  const L = normalizeDir3(lightDir);
  const upRef = Math.abs(L.y) > 0.96 ? { x: 0, y: 0, z: 1 } : { x: 0, y: 1, z: 0 };

  // right = normalize(upRef × L)
  let rx = upRef.y * L.z - upRef.z * L.y;
  let ry = upRef.z * L.x - upRef.x * L.z;
  let rz = upRef.x * L.y - upRef.y * L.x;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen; ry /= rLen; rz /= rLen;

  // up = L × right
  const ux = L.y * rz - L.z * ry;
  const uy = L.z * rx - L.x * rz;
  const uz = L.x * ry - L.y * rx;

  const radius = Math.max(2, sanitizeFinite(cascadeRadius, 30));
  const res = Math.max(64, Math.floor(sanitizeFinite(shadowResolution, 1024)));
  const worldUnitsPerTexel = (radius * 2) / res;

  // 将世界中心投影到光空间 (lsX, lsY, lsZ)，对 (lsX, lsY) 按纹素步距向下取整吸附
  const lsX = centerWorld.x * rx + centerWorld.y * ry + centerWorld.z * rz;
  const lsY = centerWorld.x * ux + centerWorld.y * uy + centerWorld.z * uz;
  const lsZ = centerWorld.x * L.x + centerWorld.y * L.y + centerWorld.z * L.z;

  const snappedLsX = Math.floor(lsX / worldUnitsPerTexel) * worldUnitsPerTexel;
  const snappedLsY = Math.floor(lsY / worldUnitsPerTexel) * worldUnitsPerTexel;

  // 还原吸附后的世界中心，验证在光空间内纹素相位严格为 0.000000
  const snappedWorldCenter = {
    x: rx * snappedLsX + ux * snappedLsY + L.x * lsZ,
    y: ry * snappedLsX + uy * snappedLsY + L.y * lsZ,
    z: rz * snappedLsX + uz * snappedLsY + L.z * lsZ,
  };

  // 构建列主序正交 VP 矩阵（光空间 [-radius, +radius] 映射到 NDC [-1, +1]）
  const invR = 1 / radius;
  const depthHalf = radius * 2.5;
  const invD = 1 / depthHalf;
  const lightViewProj = new Float32Array([
    rx * invR, ux * invR, -L.x * invD, 0,
    ry * invR, uy * invR, -L.y * invD, 0,
    rz * invR, uz * invR, -L.z * invD, 0,
    -snappedLsX * invR, -snappedLsY * invR, lsZ * invD, 1,
  ]);

  return {
    radius,
    shadowResolution: res,
    worldUnitsPerTexel,
    snappedLightSpaceCenter: { x: snappedLsX, y: snappedLsY, z: lsZ },
    snappedWorldCenter,
    texelPhaseRemainderX: Math.abs((snappedLsX / worldUnitsPerTexel) - Math.round(snappedLsX / worldUnitsPerTexel)),
    texelPhaseRemainderY: Math.abs((snappedLsY / worldUnitsPerTexel) - Math.round(snappedLsY / worldUnitsPerTexel)),
    lightViewProj,
  };
}

/**
 * CPU 同源静动阴影合成函数：min(staticShadow, dynamicShadow)。
 */
export function combineStaticDynamicShadow(staticShadowFactor, dynamicShadowFactor) {
  const s = Math.max(0, Math.min(1, sanitizeFinite(staticShadowFactor, 1)));
  const d = Math.max(0, Math.min(1, sanitizeFinite(dynamicShadowFactor, 1)));
  return Math.min(s, d);
}

/**
 * WebGL2 GLSL 300 es 静动分离 CSM + Power 包 4 档零变体阴影滤波片元片段（默认 Power 左上角 3-Tap 0.2/0.4/0.4 锐利不发糊）。
 */
export const GLSL300_CSM_STATIC_DYNAMIC_SNIPPET = /* glsl */ `
float ftSampleShadowTap(sampler2D shadowTex, vec2 uv, float cmpZ) {
  float d = texture(shadowTex, clamp(uv, vec2(0.001), vec2(0.999))).r;
  return (cmpZ <= d) ? 1.0 : 0.0;
}

float sampleShadowMapPowerFilter(sampler2D shadowTex, vec3 projCoord, float bias, int filterMode, float softScale) {
  if (projCoord.z > 1.0 || projCoord.x < 0.0 || projCoord.x > 1.0 || projCoord.y < 0.0 || projCoord.y > 1.0) {
    return 1.0;
  }
  float cmpZ = projCoord.z - bias;
  vec2 texel = (1.0 / vec2(textureSize(shadowTex, 0))) * max(0.5, softScale);
  if (filterMode <= 0) {
    return ftSampleShadowTap(shadowTex, projCoord.xy, cmpZ);
  }
  if (filterMode == 1) {
    // Power 包左上角 L 型 3-Tap（0.2 中心 + 0.4 左 + 0.4 上：3×低带宽、边缘锐利不糊）
    float c0 = ftSampleShadowTap(shadowTex, projCoord.xy, cmpZ);
    float cL = ftSampleShadowTap(shadowTex, projCoord.xy + vec2(-texel.x, 0.0), cmpZ);
    float cT = ftSampleShadowTap(shadowTex, projCoord.xy + vec2(0.0, -texel.y), cmpZ);
    return c0 * 0.2 + cL * 0.4 + cT * 0.4;
  }
  if (filterMode == 2) {
    // Power 包对称十字 5-Tap（0.2 中心 + 0.25 左/上 + 0.15 右/下）
    float c0 = ftSampleShadowTap(shadowTex, projCoord.xy, cmpZ);
    float cL = ftSampleShadowTap(shadowTex, projCoord.xy + vec2(-texel.x, 0.0), cmpZ);
    float cT = ftSampleShadowTap(shadowTex, projCoord.xy + vec2(0.0, -texel.y), cmpZ);
    float cR = ftSampleShadowTap(shadowTex, projCoord.xy + vec2(texel.x, 0.0), cmpZ);
    float cB = ftSampleShadowTap(shadowTex, projCoord.xy + vec2(0.0, texel.y), cmpZ);
    return c0 * 0.2 + (cL + cT) * 0.25 + (cR + cB) * 0.15;
  }
  float shadow = 0.0;
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) {
      shadow += ftSampleShadowTap(shadowTex, projCoord.xy + vec2(x, y) * texel, cmpZ);
    }
  }
  return shadow / 9.0;
}

float sampleShadowMapPcf(sampler2D shadowTex, vec3 projCoord, float bias) {
  return sampleShadowMapPowerFilter(shadowTex, projCoord, bias, 1, 1.0);
}

float evaluateSplitCsmShadowFiltered(
  sampler2D staticShadowTex,
  sampler2D dynamicShadowTex,
  vec3 staticProjCoord,
  vec3 dynamicProjCoord,
  float viewDist,
  float dynamicRangeMeters,
  float bias,
  int filterMode,
  float softScale
) {
  float staticShadow = sampleShadowMapPowerFilter(staticShadowTex, staticProjCoord, bias, filterMode, softScale);
  float dynamicShadow = (viewDist <= dynamicRangeMeters)
    ? sampleShadowMapPowerFilter(dynamicShadowTex, dynamicProjCoord, bias, filterMode, softScale)
    : 1.0;
  return min(staticShadow, dynamicShadow);
}

float evaluateSplitCsmShadow(
  sampler2D staticShadowTex,
  sampler2D dynamicShadowTex,
  vec3 staticProjCoord,
  vec3 dynamicProjCoord,
  float viewDist,
  float dynamicRangeMeters,
  float bias
) {
  return evaluateSplitCsmShadowFiltered(staticShadowTex, dynamicShadowTex, staticProjCoord, dynamicProjCoord, viewDist, dynamicRangeMeters, bias, 1, 1.0);
}
`;

/**
 * WebGPU WGSL 静动分离 CSM + Power 包 3-Tap / 5-Tap 权重函数（与 GLSL 300 es 100% 同源）。
 */
export const WGSL_CSM_STATIC_DYNAMIC_SNIPPET = /* wgsl */ `
fn evaluatePowerShadowFilter3Tap(c0: f32, cLeft: f32, cTop: f32) -> f32 {
  return c0 * 0.2 + cLeft * 0.4 + cTop * 0.4;
}
fn evaluatePowerShadowFilter5Tap(c0: f32, cLeft: f32, cTop: f32, cRight: f32, cBottom: f32) -> f32 {
  return c0 * 0.2 + (cLeft + cTop) * 0.25 + (cRight + cBottom) * 0.15;
}
fn evaluateSplitCsmShadow(
  staticShadow: f32,
  dynamicShadow: f32,
  viewDist: f32,
  dynamicRangeMeters: f32
) -> f32 {
  let dyn = select(1.0, dynamicShadow, viewDist <= dynamicRangeMeters);
  return min(staticShadow, dyn);
}
`;

/**
 * 创建 2~3 级静动分离事件驱动 CSM 平行光阴影系统。
 */
export function createEventDrivenCsmShadowSystem(options = {}) {
  let cascadeCount = Math.max(1, Math.min(3, Math.floor(sanitizeFinite(options.cascadeCount, 3))));
  const nearMeters = Math.max(0.1, sanitizeFinite(options.nearMeters, 0.5));
  const farMeters = Math.max(40, sanitizeFinite(options.farMeters, 280));
  const splitLambda = Math.max(0, Math.min(1, sanitizeFinite(options.splitLambda, 0.65)));
  const staticResolution = Math.max(256, Math.floor(sanitizeFinite(options.staticResolution, 1024)));
  const dynamicResolution = Math.max(256, Math.floor(sanitizeFinite(options.dynamicResolution, 1024)));
  const dynamicRangeMeters = Math.max(10, sanitizeFinite(options.dynamicRangeMeters, 35));
  const sunAngleThresholdDeg = Math.max(0.1, sanitizeFinite(options.sunAngleThresholdDeg, 1.0));
  const requestedPerFrame = Math.max(1, Math.floor(sanitizeFinite(options.staticCascadesPerFrame, 1)));
  let shadowFilterMode = normalizeShadowFilterMode(options.shadowFilterMode ?? SHADOW_FILTER_MODES.POWER_3TAP);

  let cascadeSplits = computePracticalCascadeSplits(nearMeters, farMeters, cascadeCount, splitLambda);
  const initialPhase = DAY_NIGHT_PHASES.MORNING;

  let activePhase = initialPhase;
  let bakedSunDir = lightDirectionFromAngles(initialPhase.azimuthDeg, initialPhase.elevationDeg);
  let currentSunDir = { ...bakedSunDir };

  // 初始标记所有级联需首次烘焙（分 2~3 帧完成）
  let pendingStaticCascades = [];
  for (let i = 0; i < cascadeCount; i += 1) pendingStaticCascades.push(i);
  let lastTriggerReason = SHADOW_UPDATE_REASONS.INITIAL_BUILD;
  let cachedStaticCascades = new Array(cascadeCount).fill(null);

  let totalStaticRedrawEvents = 1;
  let totalStaticDrawCalls = 0;
  let totalDynamicDrawCalls = 0;
  let zeroStaticFrames = 0;

  function scheduleAllStaticCascades(reason) {
    pendingStaticCascades = [];
    for (let i = 0; i < cascadeCount; i += 1) pendingStaticCascades.push(i);
    lastTriggerReason = reason;
    totalStaticRedrawEvents += 1;
  }

  /**
   * 切换昼夜大阶段（早上/上午/中午/下午/傍晚/夜晚月亮），精准触发静态阴影切片重绘。
   */
  function setDayNightPhase(phaseKey) {
    const key = String(phaseKey || '').toUpperCase();
    const found =
      DAY_NIGHT_PHASES[key] ||
      Object.values(DAY_NIGHT_PHASES).find((p) => p.id === String(phaseKey).toLowerCase());
    if (!found) {
      throw new Error(`未知昼夜阶段：${String(phaseKey)}`);
    }
    const nextDir = lightDirectionFromAngles(found.azimuthDeg, found.elevationDeg);
    const changed = found.id !== activePhase.id || angleBetweenDirsDeg(nextDir, bakedSunDir) > sunAngleThresholdDeg;
    activePhase = found;
    currentSunDir = nextDir;
    if (changed) {
      bakedSunDir = { ...nextDir };
      scheduleAllStaticCascades(SHADOW_UPDATE_REASONS.PHASE_CHANGED);
    }
    return { phase: activePhase, sunDir: { ...currentSunDir }, triggeredStaticUpdate: changed };
  }

  /**
   * 直接传入连续太阳方向（仅当相对上次烘焙角偏转 Δangle > 1° 时才触发静态阴影重绘）。
   */
  function setSunDirection(dirVec) {
    const nextDir = normalizeDir3(dirVec);
    currentSunDir = nextDir;
    const deltaDeg = angleBetweenDirsDeg(nextDir, bakedSunDir);
    if (deltaDeg > sunAngleThresholdDeg) {
      bakedSunDir = { ...nextDir };
      scheduleAllStaticCascades(SHADOW_UPDATE_REASONS.SUN_MOVED);
      return { triggeredStaticUpdate: true, deltaDeg };
    }
    return { triggeredStaticUpdate: false, deltaDeg };
  }

  /** 触发事件 ②：流式区块装卸载时通知刷新静态阴影图。 */
  function notifyChunkStreamingChanged() { scheduleAllStaticCascades(SHADOW_UPDATE_REASONS.STREAMING_CHANGED); }
  /** 触发事件 ③：大型静态建筑被炸毁或新建时通知刷新静态阴影图。 */
  function markStaticBuildingMutated(_chunkKey = 'default') { scheduleAllStaticCascades(SHADOW_UPDATE_REASONS.BUILDING_MUTATED); }
  /** 触发事件 ②：100m 整格原点漂移时同步刷新静态阴影图。 */
  function applyOriginShift(_dx = 0, _dy = 0, _dz = 0) { scheduleAllStaticCascades(SHADOW_UPDATE_REASONS.ORIGIN_SHIFTED); }

  /** 单帧更新调度：无脏事件时 staticShadowDrawCalls === 0；有脏事件时分帧切片更新；动态阴影仅覆盖 0~35m。 */
  function updateFrame({ cameraPos = { x: 0, y: 2, z: 0 }, staticCasterBatchCount = 12, dynamicCasterCount = 4 } = {}) {
    const refreshedStaticCascades = [];
    let staticShadowDrawCalls = 0;

    const slicesThisFrame = Math.min(Math.min(cascadeCount, requestedPerFrame), pendingStaticCascades.length);
    for (let s = 0; s < slicesThisFrame; s += 1) {
      const cIdx = pendingStaticCascades.shift();
      const splitNear = cascadeSplits[cIdx], splitFar = cascadeSplits[cIdx + 1];
      const radius = (splitFar - splitNear) * 0.55 + splitNear * 0.15;
      const snapped = computeSnappedCascadeLightMatrix(cameraPos, radius, currentSunDir, staticResolution);
      cachedStaticCascades[cIdx] = { cascadeIndex: cIdx, splitNear, splitFar, ...snapped };
      refreshedStaticCascades.push(cIdx);
      staticShadowDrawCalls += Math.max(1, Math.floor(staticCasterBatchCount));
    }

    if (staticShadowDrawCalls === 0) zeroStaticFrames += 1;
    else totalStaticDrawCalls += staticShadowDrawCalls;

    const dynamicShadow = computeSnappedCascadeLightMatrix(cameraPos, dynamicRangeMeters, currentSunDir, dynamicResolution);
    const dynamicShadowDrawCalls = Math.max(0, Math.floor(dynamicCasterCount));
    totalDynamicDrawCalls += dynamicShadowDrawCalls;

    return {
      phase: activePhase, sunDir: { ...currentSunDir }, cascadeSplits: [...cascadeSplits],
      refreshedStaticCascades, pendingStaticCascades: [...pendingStaticCascades],
      staticShadowDrawCalls, dynamicShadowDrawCalls, dynamicRangeMeters, dynamicShadow,
      staticCascades: cachedStaticCascades, lastTriggerReason,
    };
  }

  /** WebGL2 低端运行期实时退化/恢复 CSM 级联数（支持 3 | 2 | 1，零重建泄漏、零额外 Shader 变体）。 */
  function setCsmCascadeCount(nextCount) {
    const clamped = Math.max(1, Math.min(3, Math.floor(sanitizeFinite(nextCount, 3))));
    if (clamped !== cascadeCount) {
      cascadeCount = clamped;
      cascadeSplits = computePracticalCascadeSplits(nearMeters, farMeters, cascadeCount, splitLambda);
      cachedStaticCascades = new Array(cascadeCount).fill(null);
      scheduleAllStaticCascades(SHADOW_UPDATE_REASONS.BUILDING_MUTATED);
    }
    return { activeCascadeCount: cascadeCount, isDegradedToSingleCascade: cascadeCount === 1, cascadeSplits: [...cascadeSplits] };
  }

  function setShadowFilterMode(mode) { shadowFilterMode = normalizeShadowFilterMode(mode); return shadowFilterMode; }

  function getStats() {
    return {
      cascadeCount, activeCascadeCount: cascadeCount, isDegradedToSingleCascade: cascadeCount === 1,
      cascadeSplits: [...cascadeSplits], activePhase: activePhase.id,
      sunAngleThresholdDeg, dynamicRangeMeters, shadowFilterMode,
      pendingStaticCount: pendingStaticCascades.length, totalStaticRedrawEvents,
      totalStaticDrawCalls, totalDynamicDrawCalls, zeroStaticFrames, lastTriggerReason,
    };
  }

  return {
    get cascadeCount() { return cascadeCount; }, get cascadeSplits() { return cascadeSplits; }, dynamicRangeMeters,
    setDayNightPhase, setSunDirection, setShadowFilterMode, setCsmCascadeCount,
    notifyChunkStreamingChanged, markStaticBuildingMutated, applyOriginShift,
    updateFrame, combineStaticDynamicShadow, getStats, getCsmStats: getStats,
    shaders: { glsl300: GLSL300_CSM_STATIC_DYNAMIC_SNIPPET, wgsl: WGSL_CSM_STATIC_DYNAMIC_SNIPPET },
  };
}
