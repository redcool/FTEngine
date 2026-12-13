// VfxPoolSlotsAndStepper.js — 预分配 5 池槽位创建、确定性 PRNG、帧推进与原点漂移纯计算单元（SPEC-ENG-KISS-001，零 Three.js/DOM）。

export const DEFAULT_VFX_POOL_CAPACITIES = Object.freeze({
  additiveSparkCapacity: 160,
  deflectDebrisCapacity: 48,
  smokePuffCapacity: 48,
  beamMeshCapacity: 8,
  ringAndPillarCapacity: 12,
  maxSmokePerAnchor: 10,
});

export const VFX_RING_KINDS = Object.freeze({
  SHOCK_RING: 'shock_ring',
  SCAN_TORUS: 'scan_torus',
  DEPLOY_PILLAR: 'deploy_pillar',
  SLASH_ARC: 'slash_arc',
});

export const VFX_AMMO_TYPES = Object.freeze({
  STD: 'STD',
  AP: 'AP',
  HE: 'HE',
  EMP: 'EMP',
  HEAT: 'HEAT',
});

export function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

/**
 * 确定性轻量 PRNG（xorshift32），确保单测与联机表现可复现。
 */
export function createSeededRng(seed = 20261208) {
  let state = (Math.trunc(seed) || 20261208) >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

export function hexToRgbFloatInto(hex, out) {
  const n = Number(hex) >>> 0;
  out[0] = ((n >>> 16) & 255) / 255;
  out[1] = ((n >>> 8) & 255) / 255;
  out[2] = (n & 255) / 255;
  return out;
}

export function normalizeVec3Into(v, fallbackX, fallbackY, fallbackZ, out) {
  const x = sanitizeFinite(v?.x, fallbackX);
  const y = sanitizeFinite(v?.y, fallbackY);
  const z = sanitizeFinite(v?.z, fallbackZ);
  const len = Math.hypot(x, y, z);
  if (len < 1e-5) {
    out.x = fallbackX;
    out.y = fallbackY;
    out.z = fallbackZ;
  } else {
    out.x = x / len;
    out.y = y / len;
    out.z = z / len;
  }
  return out;
}

export function randomSphereDirInto(rng, out) {
  const u = rng() * 2 - 1;
  const theta = rng() * Math.PI * 2;
  const sq = Math.sqrt(Math.max(0, 1 - u * u));
  out.x = sq * Math.cos(theta);
  out.y = u;
  out.z = sq * Math.sin(theta);
  return out;
}

export function resolveVfxPoolCapacities(options = {}) {
  const d = DEFAULT_VFX_POOL_CAPACITIES;
  return Object.freeze({
    additiveSparkCapacity: Math.max(16, Math.floor(sanitizeFinite(options.additiveSparkCapacity, d.additiveSparkCapacity))),
    deflectDebrisCapacity: Math.max(8, Math.floor(sanitizeFinite(options.deflectDebrisCapacity, d.deflectDebrisCapacity))),
    smokePuffCapacity: Math.max(8, Math.floor(sanitizeFinite(options.smokePuffCapacity, d.smokePuffCapacity))),
    beamMeshCapacity: Math.max(2, Math.floor(sanitizeFinite(options.beamMeshCapacity, d.beamMeshCapacity))),
    ringAndPillarCapacity: Math.max(4, Math.floor(sanitizeFinite(options.ringAndPillarCapacity, d.ringAndPillarCapacity))),
    maxSmokePerAnchor: Math.max(2, Math.floor(sanitizeFinite(options.maxSmokePerAnchor, d.maxSmokePerAnchor))),
  });
}

function createParticleSlots(capacity) {
  const slots = new Array(capacity);
  for (let i = 0; i < capacity; i += 1) {
    slots[i] = {
      active: false,
      age: 0,
      lifetime: 0.3,
      px: 0, py: 0, pz: 0,
      vx: 0, vy: 0, vz: 0,
      gravity: 12,
      drag: 0.96,
      scaleStart: 1,
      scaleEnd: 0,
      currentScale: 0,
      opacityStart: 1,
      currentOpacity: 0,
      r: 1, g: 1, b: 1,
      rotY: 0,
      anchorKey: null,
      spawnOrder: 0,
    };
  }
  return slots;
}

function createBeamSlots(capacity) {
  const slots = new Array(capacity);
  for (let i = 0; i < capacity; i += 1) {
    slots[i] = {
      active: false,
      age: 0,
      lifetime: 0.2,
      sx: 0, sy: 0, sz: 0,
      ex: 0, ey: 0, ez: 0,
      radius: 0.05,
      r: 1, g: 0.95, b: 0.8,
      opacityStart: 1,
      currentOpacity: 0,
      spawnOrder: 0,
    };
  }
  return slots;
}

function createRingSlots(capacity) {
  const slots = new Array(capacity);
  for (let i = 0; i < capacity; i += 1) {
    slots[i] = {
      active: false,
      kind: VFX_RING_KINDS.SHOCK_RING,
      age: 0,
      lifetime: 0.4,
      px: 0, py: 0, pz: 0,
      dirX: 0, dirY: 0, dirZ: 1,
      radiusStart: 0.25,
      radiusEnd: 1.8,
      currentRadius: 0,
      height: 0.1,
      r: 1, g: 0.8, b: 0.3,
      opacityStart: 0.9,
      currentOpacity: 0,
      spawnOrder: 0,
    };
  }
  return slots;
}

export function createPreallocatedVfxPools(capacities) {
  return {
    additiveSparkPool: createParticleSlots(capacities.additiveSparkCapacity),
    deflectDebrisPool: createParticleSlots(capacities.deflectDebrisCapacity),
    smokePuffPool: createParticleSlots(capacities.smokePuffCapacity),
    beamMeshPool: createBeamSlots(capacities.beamMeshCapacity),
    ringAndPillarPool: createRingSlots(capacities.ringAndPillarCapacity),
  };
}

/**
 * 在固定容量槽位数组中获取空闲槽；若满则覆写最老活跃槽（永不 new 对象）。
 */
export function acquireVfxSlot(slots, spawnSeqRef) {
  let oldestIndex = 0;
  let oldestOrder = Infinity;
  for (let i = 0; i < slots.length; i += 1) {
    const s = slots[i];
    if (!s.active) {
      spawnSeqRef.value += 1;
      s.spawnOrder = spawnSeqRef.value;
      return s;
    }
    if (s.spawnOrder < oldestOrder) {
      oldestOrder = s.spawnOrder;
      oldestIndex = i;
    }
  }
  spawnSeqRef.value += 1;
  slots[oldestIndex].spawnOrder = spawnSeqRef.value;
  return slots[oldestIndex];
}

function stepParticleArray(slots, dt) {
  let recycled = 0;
  for (let i = 0; i < slots.length; i += 1) {
    const s = slots[i];
    if (!s.active) continue;
    s.age += dt;
    if (s.age >= s.lifetime) {
      s.active = false;
      s.currentScale = 0;
      s.currentOpacity = 0;
      s.anchorKey = null;
      recycled += 1;
      continue;
    }
    const t = s.age / s.lifetime;
    s.vy -= s.gravity * dt;
    const damp = Math.pow(s.drag, dt * 60);
    s.vx *= damp;
    s.vy *= damp;
    s.vz *= damp;
    s.px += s.vx * dt;
    s.py += s.vy * dt;
    s.pz += s.vz * dt;
    s.currentScale = s.scaleStart + (s.scaleEnd - s.scaleStart) * t;
    s.currentOpacity = s.opacityStart * (1 - t);
  }
  return recycled;
}

/**
 * 单入口零 GC 推进全部 5 大对象池，返回本帧回收槽位数。
 */
export function stepVfxPools(pools, deltaSeconds) {
  const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.05);
  let recycled =
    stepParticleArray(pools.additiveSparkPool, dt) +
    stepParticleArray(pools.deflectDebrisPool, dt) +
    stepParticleArray(pools.smokePuffPool, dt);

  const beams = pools.beamMeshPool;
  for (let i = 0; i < beams.length; i += 1) {
    const b = beams[i];
    if (!b.active) continue;
    b.age += dt;
    if (b.age >= b.lifetime) {
      b.active = false;
      b.currentOpacity = 0;
      recycled += 1;
      continue;
    }
    b.currentOpacity = b.opacityStart * (1 - b.age / b.lifetime);
  }

  const rings = pools.ringAndPillarPool;
  for (let i = 0; i < rings.length; i += 1) {
    const r = rings[i];
    if (!r.active) continue;
    r.age += dt;
    if (r.age >= r.lifetime) {
      r.active = false;
      r.currentOpacity = 0;
      r.currentRadius = 0;
      recycled += 1;
      continue;
    }
    const t = r.age / r.lifetime;
    r.currentRadius = r.radiusStart + (r.radiusEnd - r.radiusStart) * (1 - Math.pow(1 - t, 2));
    r.currentOpacity = r.opacityStart * (1 - t);
  }
  return recycled;
}

export function shiftVfxPoolsOrigin(pools, deltaX, deltaY = 0, deltaZ = 0) {
  const dx = sanitizeFinite(deltaX, 0);
  const dy = sanitizeFinite(deltaY, 0);
  const dz = sanitizeFinite(deltaZ, 0);
  if (dx === 0 && dy === 0 && dz === 0) return;

  const shiftParticles = (slots) => {
    for (let i = 0; i < slots.length; i += 1) {
      const s = slots[i];
      if (!s.active) continue;
      s.px += dx; s.py += dy; s.pz += dz;
    }
  };
  shiftParticles(pools.additiveSparkPool);
  shiftParticles(pools.deflectDebrisPool);
  shiftParticles(pools.smokePuffPool);

  for (let i = 0; i < pools.beamMeshPool.length; i += 1) {
    const b = pools.beamMeshPool[i];
    if (!b.active) continue;
    b.sx += dx; b.sy += dy; b.sz += dz;
    b.ex += dx; b.ey += dy; b.ez += dz;
  }
  for (let i = 0; i < pools.ringAndPillarPool.length; i += 1) {
    const r = pools.ringAndPillarPool[i];
    if (!r.active) continue;
    r.px += dx; r.py += dy; r.pz += dz;
  }
}

export function clearVfxPools(pools) {
  for (const arr of Object.values(pools)) {
    for (let i = 0; i < arr.length; i += 1) arr[i].active = false;
  }
}

export function countActiveSlots(arr) {
  let c = 0;
  for (let i = 0; i < arr.length; i += 1) if (arr[i].active) c += 1;
  return c;
}
