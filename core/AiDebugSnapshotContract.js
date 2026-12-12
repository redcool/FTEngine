// AiDebugSnapshotContract.js — FTEngine L1 core/ AI 调试零 GC 预分配 Float32Array 快照契约（v0.1.11.0 Phase J-3B）。
// 核心设计红线：
//   1. 位于 L1 core/：零 DOM、零 Three.js、零 L2~L4 依赖（允许正式包保留）；
//   2. 默认 debugEnabled === false：不分配任何 TypedArray 缓冲（0 B 内存、0 CPU 开销）；
//   3. 开启 debugEnabled === true 后一次性预分配 6 组固定步长 Float32Array，稳态每帧写入严格 0 堆对象分配，支持 ±100m 原点漂移。

export const AI_DEBUG_SNAPSHOT_SCHEMA_VERSION = 1;

export const AI_DEBUG_CHANNEL_STRIDES = Object.freeze({
  PERCEPTION_CONE: 12, // [x, y, z, facingX, facingZ, effectiveRange, fovCosHalf, stateCode, awareness, hasLkp, lkpX, lkpZ]
  SOUND_RIPPLE: 8,     // [x, y, z, radius, loudness, categoryCode, ageSec, activeFlag]
  SAFE_ZONE: 6,        // [centerX, centerZ, radius, minY, maxY, blockedCount]
  COMBAT_SLOT: 10,     // [agentX, agentZ, slotX, slotZ, targetX, targetZ, roleCode, hasToken, poolCode, cooldownRem]
  RVO_VECTOR: 10,      // [x, z, prefVx, prefVz, actualVx, actualVz, radius, passagePriority, yielded, wallClipped]
  LOD_STATE: 6,        // [x, z, bucketCode, dormant, tickRateHz, distMeters]
});

export const AI_DEBUG_PERCEPTION_STATE_CODES = Object.freeze({
  unaware: 0,
  suspicious: 1,
  alert: 2,
  searching: 3,
});

export const AI_DEBUG_SOUND_CATEGORY_CODES = Object.freeze({
  footstep: 0,
  gunshot: 1,
  grenade: 2,
  ricochet_zero_dmg: 3,
});

export const AI_DEBUG_COMBAT_ROLE_CODES = Object.freeze({
  inner_attack: 0,
  outer_strafe: 1,
  ranged_cover: 2,
});

export const AI_DEBUG_LOD_BUCKET_CODES = Object.freeze({
  near: 0,
  mid: 1,
  far: 2,
});

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 创建 L1 零 GC AI 调试快照容器（默认关闭 0 内存分配，开启后一次性预分配 6 组扁平 Float32Array）。
 */
export function createAiDebugSnapshotBuffer({
  debugEnabled = false,
  maxPerceptionAgents = 128,
  maxSoundRipples = 64,
  maxSafeZones = 16,
  maxCombatSlots = 64,
  maxRvoAgents = 128,
  maxLodAgents = 256,
} = {}) {
  const caps = Object.freeze({
    perception: Math.max(4, Math.trunc(sanitizeFinite(maxPerceptionAgents, 128))),
    sounds: Math.max(4, Math.trunc(sanitizeFinite(maxSoundRipples, 64))),
    safeZones: Math.max(2, Math.trunc(sanitizeFinite(maxSafeZones, 16))),
    combatSlots: Math.max(4, Math.trunc(sanitizeFinite(maxCombatSlots, 64))),
    rvo: Math.max(4, Math.trunc(sanitizeFinite(maxRvoAgents, 128))),
    lod: Math.max(4, Math.trunc(sanitizeFinite(maxLodAgents, 256))),
  });

  let enabled = Boolean(debugEnabled);
  let frameId = 0;
  let allocated = false;
  let disposed = false;

  /** @type {Float32Array | null} */
  let perceptionCones = null;
  /** @type {Float32Array | null} */
  let soundRipples = null;
  /** @type {Float32Array | null} */
  let safeZones = null;
  /** @type {Float32Array | null} */
  let combatSlots = null;
  /** @type {Float32Array | null} */
  let rvoVectors = null;
  /** @type {Float32Array | null} */
  let lodStates = null;

  const counts = {
    perception: 0,
    sounds: 0,
    safeZones: 0,
    combatSlots: 0,
    rvo: 0,
    lod: 0,
  };

  function ensureAllocated() {
    if (allocated || disposed) return;
    perceptionCones = new Float32Array(caps.perception * AI_DEBUG_CHANNEL_STRIDES.PERCEPTION_CONE);
    soundRipples = new Float32Array(caps.sounds * AI_DEBUG_CHANNEL_STRIDES.SOUND_RIPPLE);
    safeZones = new Float32Array(caps.safeZones * AI_DEBUG_CHANNEL_STRIDES.SAFE_ZONE);
    combatSlots = new Float32Array(caps.combatSlots * AI_DEBUG_CHANNEL_STRIDES.COMBAT_SLOT);
    rvoVectors = new Float32Array(caps.rvo * AI_DEBUG_CHANNEL_STRIDES.RVO_VECTOR);
    lodStates = new Float32Array(caps.lod * AI_DEBUG_CHANNEL_STRIDES.LOD_STATE);
    allocated = true;
  }

  if (enabled) {
    ensureAllocated();
  }

  function setDebugEnabled(nextEnabled) {
    if (disposed) return false;
    enabled = Boolean(nextEnabled);
    if (enabled) {
      ensureAllocated();
    } else {
      resetCounts();
    }
    return enabled;
  }

  function resetCounts() {
    counts.perception = 0;
    counts.sounds = 0;
    counts.safeZones = 0;
    counts.combatSlots = 0;
    counts.rvo = 0;
    counts.lod = 0;
  }

  function beginFrame() {
    if (!enabled || disposed) return false;
    ensureAllocated();
    frameId += 1;
    resetCounts();
    return true;
  }

  function pushPerceptionCone(
    x, y, z,
    facingX, facingZ,
    effectiveRange, fovCosHalf,
    stateCode, awareness,
    hasLkp, lkpX, lkpZ
  ) {
    if (!enabled || disposed || !perceptionCones || counts.perception >= caps.perception) return false;
    const base = counts.perception * AI_DEBUG_CHANNEL_STRIDES.PERCEPTION_CONE;
    perceptionCones[base + 0] = x;
    perceptionCones[base + 1] = y;
    perceptionCones[base + 2] = z;
    perceptionCones[base + 3] = facingX;
    perceptionCones[base + 4] = facingZ;
    perceptionCones[base + 5] = effectiveRange;
    perceptionCones[base + 6] = fovCosHalf;
    perceptionCones[base + 7] = stateCode;
    perceptionCones[base + 8] = awareness;
    perceptionCones[base + 9] = hasLkp ? 1 : 0;
    perceptionCones[base + 10] = lkpX;
    perceptionCones[base + 11] = lkpZ;
    counts.perception += 1;
    return true;
  }

  function pushSoundRipple(x, y, z, radius, loudness, categoryCode, ageSec = 0) {
    if (!enabled || disposed || !soundRipples || counts.sounds >= caps.sounds) return false;
    const base = counts.sounds * AI_DEBUG_CHANNEL_STRIDES.SOUND_RIPPLE;
    soundRipples[base + 0] = x;
    soundRipples[base + 1] = y;
    soundRipples[base + 2] = z;
    soundRipples[base + 3] = radius;
    soundRipples[base + 4] = loudness;
    soundRipples[base + 5] = categoryCode;
    soundRipples[base + 6] = ageSec;
    soundRipples[base + 7] = 1;
    counts.sounds += 1;
    return true;
  }

  function pushSafeZone(centerX, centerZ, radius, minY = 0, maxY = 4, blockedCount = 0) {
    if (!enabled || disposed || !safeZones || counts.safeZones >= caps.safeZones) return false;
    const base = counts.safeZones * AI_DEBUG_CHANNEL_STRIDES.SAFE_ZONE;
    safeZones[base + 0] = centerX;
    safeZones[base + 1] = centerZ;
    safeZones[base + 2] = radius;
    safeZones[base + 3] = minY;
    safeZones[base + 4] = maxY;
    safeZones[base + 5] = blockedCount;
    counts.safeZones += 1;
    return true;
  }

  function pushCombatSlot(
    agentX, agentZ,
    slotX, slotZ,
    targetX, targetZ,
    roleCode, hasToken, poolCode, cooldownRem
  ) {
    if (!enabled || disposed || !combatSlots || counts.combatSlots >= caps.combatSlots) return false;
    const base = counts.combatSlots * AI_DEBUG_CHANNEL_STRIDES.COMBAT_SLOT;
    combatSlots[base + 0] = agentX;
    combatSlots[base + 1] = agentZ;
    combatSlots[base + 2] = slotX;
    combatSlots[base + 3] = slotZ;
    combatSlots[base + 4] = targetX;
    combatSlots[base + 5] = targetZ;
    combatSlots[base + 6] = roleCode;
    combatSlots[base + 7] = hasToken ? 1 : 0;
    combatSlots[base + 8] = poolCode;
    combatSlots[base + 9] = cooldownRem;
    counts.combatSlots += 1;
    return true;
  }

  function pushRvoVector(
    x, z,
    prefVx, prefVz,
    actualVx, actualVz,
    radius, passagePriority, yielded, wallClipped
  ) {
    if (!enabled || disposed || !rvoVectors || counts.rvo >= caps.rvo) return false;
    const base = counts.rvo * AI_DEBUG_CHANNEL_STRIDES.RVO_VECTOR;
    rvoVectors[base + 0] = x;
    rvoVectors[base + 1] = z;
    rvoVectors[base + 2] = prefVx;
    rvoVectors[base + 3] = prefVz;
    rvoVectors[base + 4] = actualVx;
    rvoVectors[base + 5] = actualVz;
    rvoVectors[base + 6] = radius;
    rvoVectors[base + 7] = passagePriority;
    rvoVectors[base + 8] = yielded ? 1 : 0;
    rvoVectors[base + 9] = wallClipped ? 1 : 0;
    counts.rvo += 1;
    return true;
  }

  function pushLodState(x, z, bucketCode, dormant, tickRateHz, distMeters) {
    if (!enabled || disposed || !lodStates || counts.lod >= caps.lod) return false;
    const base = counts.lod * AI_DEBUG_CHANNEL_STRIDES.LOD_STATE;
    lodStates[base + 0] = x;
    lodStates[base + 1] = z;
    lodStates[base + 2] = bucketCode;
    lodStates[base + 3] = dormant ? 1 : 0;
    lodStates[base + 4] = tickRateHz;
    lodStates[base + 5] = distMeters;
    counts.lod += 1;
    return true;
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (!allocated || disposed) return;
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);

    for (let i = 0; i < counts.perception; i += 1) {
      const b = i * AI_DEBUG_CHANNEL_STRIDES.PERCEPTION_CONE;
      perceptionCones[b + 0] += sx;
      perceptionCones[b + 1] += sy;
      perceptionCones[b + 2] += sz;
      if (perceptionCones[b + 9] > 0.5) {
        perceptionCones[b + 10] += sx;
        perceptionCones[b + 11] += sz;
      }
    }
    for (let i = 0; i < counts.sounds; i += 1) {
      const b = i * AI_DEBUG_CHANNEL_STRIDES.SOUND_RIPPLE;
      soundRipples[b + 0] += sx;
      soundRipples[b + 1] += sy;
      soundRipples[b + 2] += sz;
    }
    for (let i = 0; i < counts.safeZones; i += 1) {
      const b = i * AI_DEBUG_CHANNEL_STRIDES.SAFE_ZONE;
      safeZones[b + 0] += sx;
      safeZones[b + 1] += sz;
      safeZones[b + 3] += sy;
      safeZones[b + 4] += sy;
    }
    for (let i = 0; i < counts.combatSlots; i += 1) {
      const b = i * AI_DEBUG_CHANNEL_STRIDES.COMBAT_SLOT;
      combatSlots[b + 0] += sx;
      combatSlots[b + 1] += sz;
      combatSlots[b + 2] += sx;
      combatSlots[b + 3] += sz;
      combatSlots[b + 4] += sx;
      combatSlots[b + 5] += sz;
    }
    for (let i = 0; i < counts.rvo; i += 1) {
      const b = i * AI_DEBUG_CHANNEL_STRIDES.RVO_VECTOR;
      rvoVectors[b + 0] += sx;
      rvoVectors[b + 1] += sz;
    }
    for (let i = 0; i < counts.lod; i += 1) {
      const b = i * AI_DEBUG_CHANNEL_STRIDES.LOD_STATE;
      lodStates[b + 0] += sx;
      lodStates[b + 1] += sz;
    }
  }

  function getMemoryBytes() {
    if (!allocated) return 0;
    return (
      perceptionCones.byteLength +
      soundRipples.byteLength +
      safeZones.byteLength +
      combatSlots.byteLength +
      rvoVectors.byteLength +
      lodStates.byteLength
    );
  }

  const readOnlyCounts = Object.freeze({
    get perception() { return counts.perception; },
    get sounds() { return counts.sounds; },
    get safeZones() { return counts.safeZones; },
    get combatSlots() { return counts.combatSlots; },
    get rvo() { return counts.rvo; },
    get lod() { return counts.lod; },
  });

  const readOnlyView = Object.freeze({
    get schemaVersion() { return AI_DEBUG_SNAPSHOT_SCHEMA_VERSION; },
    get debugEnabled() { return enabled; },
    get frameId() { return frameId; },
    get allocated() { return allocated; },
    get capacities() { return caps; },
    get counts() { return readOnlyCounts; },
    get perceptionCones() { return perceptionCones; },
    get soundRipples() { return soundRipples; },
    get safeZones() { return safeZones; },
    get combatSlots() { return combatSlots; },
    get rvoVectors() { return rvoVectors; },
    get lodStates() { return lodStates; },
    get memoryBytes() { return getMemoryBytes(); },
  });

  function dispose() {
    enabled = false;
    allocated = false;
    disposed = true;
    perceptionCones = null;
    soundRipples = null;
    safeZones = null;
    combatSlots = null;
    rvoVectors = null;
    lodStates = null;
    resetCounts();
  }

  return {
    get debugEnabled() { return enabled; },
    setDebugEnabled,
    beginFrame,
    resetCounts,
    pushPerceptionCone,
    pushSoundRipple,
    pushSafeZone,
    pushCombatSlot,
    pushRvoVector,
    pushLodState,
    applyOriginShift,
    getMemoryBytes,
    getReadOnlyView: () => readOnlyView,
    dispose,
  };
}
