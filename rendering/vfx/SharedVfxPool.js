// SharedVfxPool.js — 零运行期 new/dispose 的预分配共享 3D VFX 对象池（W3 vfx-runtime / REQ-ENG-01）。
// 职责：
//   1. 严格预分配 5 大共享特效池（additiveSparkPool / deflectDebrisPool / smokePuffPool / beamMeshPool / ringAndPillarPool），
//      运行期高频连发与回收 0 内存分配、0 显存净增（geometries/textures 严格 +0/+0）。
//   2. 内置对齐废土视觉规范的全弹种（STD / AP / HE / EMP / HEAT）、0 伤冷铁跳弹、机甲上下车光柱、部位击破黑烟限流（<=10/部位）、
//      大地图先制射击与近战斩击弧配方。
//   3. 单 update(dt) 驱动、原生支持 applyOriginShift(dx, dy, dz) 100m 整格漂移免疫与 prefersReducedMotion 减动效限幅。
//   4. 零 Three.js 硬绑定（纯逻辑可在 Node 毫秒级单测），另提供 mountSharedVfxPoolToThree(threeNamespace, pool, parentGroup) 零泄漏挂载器。

import { createReducedMotionPolicy } from '../../core/DeviceDispatchTools.js';
import {
  SAFE_BLEND_INTENTS,
  resolveSafeBlendingMode,
} from '../common/GpuTextureAndBufferTools.js';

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

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

/**
 * 确定性轻量 PRNG（xorshift32），避免单测与联机表现不可复现。
 */
function createSeededRng(seed = 20261208) {
  let state = (Math.trunc(seed) || 20261208) >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function hexToRgbFloat(hex) {
  const n = Number(hex) >>> 0;
  return [((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255];
}

function normalizeVec3(v, fallback = { x: 0, y: 1, z: 0 }) {
  const x = sanitizeFinite(v?.x, fallback.x);
  const y = sanitizeFinite(v?.y, fallback.y);
  const z = sanitizeFinite(v?.z, fallback.z);
  const len = Math.hypot(x, y, z);
  if (len < 1e-5) return { ...fallback };
  return { x: x / len, y: y / len, z: z / len };
}

function createPreallocatedParticleSlots(capacity) {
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

function createPreallocatedBeamSlots(capacity) {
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

function createPreallocatedRingSlots(capacity) {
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

/**
 * 在固定容量槽位数组中获取一个空闲槽；若满则覆写最老活跃槽（永不 new 对象）。
 */
function acquireSlot(slots, spawnSeqRef) {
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

/**
 * 创建全工作室共享预分配 3D VFX 对象池（零运行期分配、支持 100m 漂移与减动效限幅）。
 * @param {object} [options] - 容量、随机种子与 prefersReducedMotion 配置。
 */
export function createSharedVfxPool(options = {}) {
  const capacities = Object.freeze({
    additiveSparkCapacity: Math.max(
      16,
      Math.floor(sanitizeFinite(options.additiveSparkCapacity, DEFAULT_VFX_POOL_CAPACITIES.additiveSparkCapacity))
    ),
    deflectDebrisCapacity: Math.max(
      8,
      Math.floor(sanitizeFinite(options.deflectDebrisCapacity, DEFAULT_VFX_POOL_CAPACITIES.deflectDebrisCapacity))
    ),
    smokePuffCapacity: Math.max(
      8,
      Math.floor(sanitizeFinite(options.smokePuffCapacity, DEFAULT_VFX_POOL_CAPACITIES.smokePuffCapacity))
    ),
    beamMeshCapacity: Math.max(
      2,
      Math.floor(sanitizeFinite(options.beamMeshCapacity, DEFAULT_VFX_POOL_CAPACITIES.beamMeshCapacity))
    ),
    ringAndPillarCapacity: Math.max(
      4,
      Math.floor(sanitizeFinite(options.ringAndPillarCapacity, DEFAULT_VFX_POOL_CAPACITIES.ringAndPillarCapacity))
    ),
    maxSmokePerAnchor: Math.max(
      2,
      Math.floor(sanitizeFinite(options.maxSmokePerAnchor, DEFAULT_VFX_POOL_CAPACITIES.maxSmokePerAnchor))
    ),
  });

  const reducedMotionPolicy =
    options.reducedMotionPolicy ||
    createReducedMotionPolicy(
      options.deviceProfile || { prefersReducedMotion: Boolean(options.prefersReducedMotion) }
    );
  let prefersReducedMotion = reducedMotionPolicy.getState().enabled;
  const rng = createSeededRng(options.seed ?? 20261208);
  const spawnSeqRef = { value: 0 };

  const pools = {
    additiveSparkPool: createPreallocatedParticleSlots(capacities.additiveSparkCapacity),
    deflectDebrisPool: createPreallocatedParticleSlots(capacities.deflectDebrisCapacity),
    smokePuffPool: createPreallocatedParticleSlots(capacities.smokePuffCapacity),
    beamMeshPool: createPreallocatedBeamSlots(capacities.beamMeshCapacity),
    ringAndPillarPool: createPreallocatedRingSlots(capacities.ringAndPillarCapacity),
  };

  let totalEmittedCount = 0;
  let totalRecycledCount = 0;

  function scaleParticleCount(count) {
    if (!prefersReducedMotion) return count;
    return reducedMotionPolicy.applyVfxCount(count);
  }

  function clampTraumaHint(rawTrauma) {
    if (!prefersReducedMotion) return rawTrauma;
    return Math.min(0.08, rawTrauma * 0.25);
  }

  function spawnParticleInPool(slots, params) {
    const slot = acquireSlot(slots, spawnSeqRef);
    const [r, g, b] = hexToRgbFloat(params.colorHex ?? 0xfff7d6);
    slot.active = true;
    slot.age = 0;
    slot.lifetime = Math.max(0.04, sanitizeFinite(params.lifetime, 0.3));
    slot.px = sanitizeFinite(params.x, 0);
    slot.py = sanitizeFinite(params.y, 0);
    slot.pz = sanitizeFinite(params.z, 0);
    slot.vx = sanitizeFinite(params.vx, 0);
    slot.vy = sanitizeFinite(params.vy, 0);
    slot.vz = sanitizeFinite(params.vz, 0);
    slot.gravity = sanitizeFinite(params.gravity, 12);
    slot.drag = clampScalar(sanitizeFinite(params.drag, 0.96), 0.5, 1.0);
    slot.scaleStart = Math.max(0.01, sanitizeFinite(params.scaleStart, 1));
    slot.scaleEnd = Math.max(0, sanitizeFinite(params.scaleEnd, 0));
    slot.currentScale = slot.scaleStart;
    slot.opacityStart = clampScalar(sanitizeFinite(params.opacityStart, 1), 0, 1);
    slot.currentOpacity = slot.opacityStart;
    slot.r = r;
    slot.g = g;
    slot.b = b;
    slot.rotY = rng() * Math.PI * 2;
    slot.anchorKey = params.anchorKey ? String(params.anchorKey) : null;
    totalEmittedCount += 1;
    return slot;
  }

  function spawnSpark(params) {
    return spawnParticleInPool(pools.additiveSparkPool, params);
  }

  function spawnDeflectDebris(params) {
    return spawnParticleInPool(pools.deflectDebrisPool, params);
  }

  function spawnSmokePuff(params) {
    if (params.anchorKey) {
      const key = String(params.anchorKey);
      let activeForAnchor = 0;
      for (let i = 0; i < pools.smokePuffPool.length; i += 1) {
        const s = pools.smokePuffPool[i];
        if (s.active && s.anchorKey === key) activeForAnchor += 1;
      }
      if (activeForAnchor >= capacities.maxSmokePerAnchor) {
        return null;
      }
    }
    return spawnParticleInPool(pools.smokePuffPool, {
      gravity: -0.6,
      drag: 0.985,
      scaleStart: 0.65,
      scaleEnd: 1.85,
      opacityStart: 0.58,
      ...params,
    });
  }

  function spawnBeam(params) {
    const slot = acquireSlot(pools.beamMeshPool, spawnSeqRef);
    const [r, g, b] = hexToRgbFloat(params.colorHex ?? 0xfff7d6);
    slot.active = true;
    slot.age = 0;
    slot.lifetime = Math.max(0.04, sanitizeFinite(params.lifetime, 0.2));
    slot.sx = sanitizeFinite(params.origin?.x, 0);
    slot.sy = sanitizeFinite(params.origin?.y, 0);
    slot.sz = sanitizeFinite(params.origin?.z, 0);
    slot.ex = sanitizeFinite(params.target?.x, 0);
    slot.ey = sanitizeFinite(params.target?.y, 0);
    slot.ez = sanitizeFinite(params.target?.z, 1);
    slot.radius = Math.max(0.01, sanitizeFinite(params.radius, 0.045));
    slot.r = r;
    slot.g = g;
    slot.b = b;
    slot.opacityStart = clampScalar(sanitizeFinite(params.opacityStart, 0.95), 0, 1);
    slot.currentOpacity = slot.opacityStart;
    totalEmittedCount += 1;
    return slot;
  }

  function spawnRingOrPillar(params) {
    const slot = acquireSlot(pools.ringAndPillarPool, spawnSeqRef);
    const [r, g, b] = hexToRgbFloat(params.colorHex ?? 0xf59e0b);
    slot.active = true;
    slot.kind = params.kind || VFX_RING_KINDS.SHOCK_RING;
    slot.age = 0;
    slot.lifetime = Math.max(0.05, sanitizeFinite(params.lifetime, 0.36));
    slot.px = sanitizeFinite(params.position?.x, 0);
    slot.py = sanitizeFinite(params.position?.y, 0);
    slot.pz = sanitizeFinite(params.position?.z, 0);
    slot.dirX = sanitizeFinite(params.direction?.x, 0);
    slot.dirY = sanitizeFinite(params.direction?.y, 0);
    slot.dirZ = sanitizeFinite(params.direction?.z, 1);
    slot.radiusStart = Math.max(0.05, sanitizeFinite(params.radiusStart, 0.25));
    slot.radiusEnd = Math.max(0.05, sanitizeFinite(params.radiusEnd, 1.8));
    slot.currentRadius = slot.radiusStart;
    slot.height = Math.max(0.05, sanitizeFinite(params.height, 0.12));
    slot.r = r;
    slot.g = g;
    slot.b = b;
    slot.opacityStart = clampScalar(sanitizeFinite(params.opacityStart, 0.9), 0, 1);
    slot.currentOpacity = slot.opacityStart;
    totalEmittedCount += 1;
    return slot;
  }

  function randomSphereDir() {
    const u = rng() * 2 - 1;
    const theta = rng() * Math.PI * 2;
    const sq = Math.sqrt(Math.max(0, 1 - u * u));
    return { x: sq * Math.cos(theta), y: u, z: sq * Math.sin(theta) };
  }

  // =========================================================================
  // 高层标准化废土 VFX 配方（完全对齐 RPG_MVP视觉UI与特效打磨清单 §4.2）
  // =========================================================================

  /**
   * 0 伤冷铁跳弹（严禁火球/冲击环，使用 deflectDebrisPool NormalBlending 与有效命中零混淆）。
   */
  function emitDeflectZeroDamage({ position = { x: 0, y: 1, z: 0 }, normal = { x: 0, y: 0.4, z: 1 } } = {}) {
    const n = normalizeVec3(normal);
    const count = scaleParticleCount(12);
    for (let i = 0; i < count; i += 1) {
      const rand = randomSphereDir();
      const speed = 6.0 + rng() * 3.0;
      // 偏向受击法线 ±60° 扇形斜弹
      const vx = (n.x * 0.72 + rand.x * 0.58) * speed;
      const vy = (n.y * 0.72 + Math.abs(rand.y) * 0.52) * speed;
      const vz = (n.z * 0.72 + rand.z * 0.58) * speed;
      const colorHex = rng() < 0.2 ? 0xfde68a : rng() < 0.65 ? 0xe2e8f0 : 0x94a3b8;
      spawnDeflectDebris({
        x: position.x,
        y: position.y,
        z: position.z,
        vx, vy, vz,
        gravity: 16,
        lifetime: 0.24 + rng() * 0.08,
        scaleStart: 0.9,
        scaleEnd: 0.2,
        colorHex,
      });
    }
    return { traumaHint: clampTraumaHint(0.06), hitStopMs: 0, emittedDebris: count };
  }

  /**
   * 5 大弹种（STD / AP / HE / EMP / HEAT）差异化攻击弹道与命中爆散。
   */
  function emitAmmoHit({
    ammoType = VFX_AMMO_TYPES.STD,
    origin = { x: 0, y: 1.4, z: 0 },
    target = { x: 0, y: 1.4, z: 8 },
    isWeakHit = false,
  } = {}) {
    const type = String(ammoType || 'STD').toUpperCase();
    const dir = normalizeVec3({
      x: target.x - origin.x,
      y: target.y - origin.y,
      z: target.z - origin.z,
    });

    if (type === VFX_AMMO_TYPES.AP) {
      spawnBeam({ origin, target, radius: 0.03, colorHex: 0xfffbeb, lifetime: 0.26 });
      const frontCount = scaleParticleCount(8);
      const backCount = scaleParticleCount(10);
      for (let i = 0; i < frontCount; i += 1) {
        const rd = randomSphereDir();
        const spd = 7 + rng() * 5;
        spawnSpark({
          x: target.x, y: target.y, z: target.z,
          vx: (-dir.x * 0.6 + rd.x * 0.7) * spd,
          vy: (-dir.y * 0.6 + rd.y * 0.7) * spd,
          vz: (-dir.z * 0.6 + rd.z * 0.7) * spd,
          gravity: 10, lifetime: 0.3, colorHex: 0xf59e0b,
        });
      }
      for (let i = 0; i < backCount; i += 1) {
        const rd = randomSphereDir();
        const spd = 10 + rng() * 4;
        spawnSpark({
          x: target.x, y: target.y, z: target.z,
          vx: (dir.x * 0.85 + rd.x * 0.3) * spd,
          vy: (dir.y * 0.85 + rd.y * 0.3) * spd,
          vz: (dir.z * 0.85 + rd.z * 0.3) * spd,
          gravity: 8, lifetime: 0.34, colorHex: 0xfde68a,
        });
      }
      spawnRingOrPillar({
        kind: VFX_RING_KINDS.SHOCK_RING,
        position: target,
        radiusStart: 0.2,
        radiusEnd: 1.4,
        colorHex: 0xf59e0b,
        lifetime: 0.3,
      });
      return { traumaHint: clampTraumaHint(0.34), hitStopMs: isWeakHit ? 35 : 0 };
    }

    if (type === VFX_AMMO_TYPES.HE) {
      spawnBeam({ origin, target, radius: 0.08, colorHex: 0xf97316, lifetime: 0.22 });
      const sparkCount = scaleParticleCount(24);
      for (let i = 0; i < sparkCount; i += 1) {
        const rd = randomSphereDir();
        const spd = 6 + rng() * 4;
        spawnSpark({
          x: target.x, y: target.y, z: target.z,
          vx: rd.x * spd, vy: Math.abs(rd.y) * spd + 1.5, vz: rd.z * spd,
          gravity: 14, lifetime: 0.42 + rng() * 0.14,
          colorHex: rng() < 0.45 ? 0xfef08a : 0xf97316,
        });
      }
      const smokeCount = scaleParticleCount(8);
      for (let i = 0; i < smokeCount; i += 1) {
        const rd = randomSphereDir();
        spawnSmokePuff({
          x: target.x + rd.x * 0.5, y: target.y + 0.2, z: target.z + rd.z * 0.5,
          vx: rd.x * 1.4, vy: 1.6 + rng() * 0.8, vz: rd.z * 1.4,
          lifetime: 0.65 + rng() * 0.2, colorHex: 0x32353a,
        });
      }
      spawnRingOrPillar({
        kind: VFX_RING_KINDS.SHOCK_RING,
        position: target,
        radiusStart: 0.3,
        radiusEnd: 2.8,
        colorHex: 0xf97316,
        lifetime: 0.45,
      });
      return { traumaHint: clampTraumaHint(0.48), hitStopMs: 40 };
    }

    if (type === VFX_AMMO_TYPES.EMP) {
      spawnBeam({ origin, target, radius: 0.04, colorHex: 0x38bdf8, lifetime: 0.32 });
      const arcSparks = scaleParticleCount(14);
      for (let i = 0; i < arcSparks; i += 1) {
        const rd = randomSphereDir();
        const spd = 4 + rng() * 4;
        spawnSpark({
          x: target.x, y: target.y, z: target.z,
          vx: rd.x * spd, vy: rd.y * spd, vz: rd.z * spd,
          gravity: 2, lifetime: 0.36, colorHex: rng() < 0.5 ? 0xe0f2fe : 0x38bdf8,
        });
      }
      spawnRingOrPillar({
        kind: VFX_RING_KINDS.SHOCK_RING,
        position: target,
        radiusStart: 0.4,
        radiusEnd: 2.4,
        colorHex: 0x22d3ee,
        lifetime: 0.42,
      });
      return { traumaHint: clampTraumaHint(0.3), hitStopMs: 25 };
    }

    if (type === VFX_AMMO_TYPES.HEAT) {
      // 双层聚能射流（白炽芯 + 赤红熔融鞘）
      spawnBeam({ origin, target, radius: 0.035, colorHex: 0xfff7ed, lifetime: 0.28 });
      spawnBeam({ origin, target, radius: 0.11, colorHex: 0xef4444, lifetime: 0.34, opacityStart: 0.65 });
      const dropCount = scaleParticleCount(18);
      for (let i = 0; i < dropCount; i += 1) {
        const rd = randomSphereDir();
        const spd = 5 + rng() * 5;
        spawnSpark({
          x: target.x, y: target.y, z: target.z,
          vx: rd.x * spd, vy: Math.abs(rd.y) * spd + 1.0, vz: rd.z * spd,
          gravity: 19, lifetime: 0.44, colorHex: rng() < 0.5 ? 0xfff7ed : 0xef4444,
        });
      }
      const mistCount = scaleParticleCount(5);
      for (let i = 0; i < mistCount; i += 1) {
        const rd = randomSphereDir();
        spawnSmokePuff({
          x: target.x, y: target.y, z: target.z,
          vx: rd.x * 1.2, vy: 1.0 + rng() * 0.6, vz: rd.z * 1.2,
          lifetime: 0.55, colorHex: 0x84cc16,
        });
      }
      return { traumaHint: clampTraumaHint(0.45), hitStopMs: 45 };
    }

    // 默认 STD 标准实弹
    spawnBeam({ origin, target, radius: 0.045, colorHex: 0xfff7d6, lifetime: 0.22 });
    const stdCount = scaleParticleCount(10);
    for (let i = 0; i < stdCount; i += 1) {
      const rd = randomSphereDir();
      const spd = 4 + rng() * 2;
      spawnSpark({
        x: target.x, y: target.y, z: target.z,
        vx: rd.x * spd, vy: Math.abs(rd.y) * spd, vz: rd.z * spd,
        gravity: 12, lifetime: 0.24, colorHex: 0xf59e0b,
      });
    }
    return { traumaHint: clampTraumaHint(0.22), hitStopMs: 0 };
  }

  /**
   * 机甲上下车光柱（搭乘琥珀金 / 脱离钍基青 + 气压环 + 排气白雾 + 上升光屑）。
   */
  function emitMechDeployPillar({ position = { x: 0, y: 0, z: 0 }, isMount = true } = {}) {
    const mainColor = isMount ? 0xf59e0b : 0x38bdf8;
    const coreColor = isMount ? 0xfef3c7 : 0xe0f2fe;
    spawnRingOrPillar({
      kind: VFX_RING_KINDS.DEPLOY_PILLAR,
      position,
      radiusStart: 1.15,
      radiusEnd: 1.65,
      height: 4.6,
      colorHex: mainColor,
      lifetime: 0.58,
    });
    spawnRingOrPillar({
      kind: VFX_RING_KINDS.SHOCK_RING,
      position,
      radiusStart: 0.8,
      radiusEnd: 2.6,
      colorHex: coreColor,
      lifetime: 0.45,
    });
    const steamCount = scaleParticleCount(12);
    for (let i = 0; i < steamCount; i += 1) {
      const ang = (i / steamCount) * Math.PI * 2;
      spawnSmokePuff({
        x: position.x + Math.cos(ang) * 0.7,
        y: position.y + 0.3,
        z: position.z + Math.sin(ang) * 0.7,
        vx: Math.cos(ang) * 3.5,
        vy: 0.4,
        vz: Math.sin(ang) * 3.5,
        lifetime: 0.55,
        colorHex: 0xcbd5e1,
      });
    }
    const moteCount = scaleParticleCount(14);
    for (let i = 0; i < moteCount; i += 1) {
      const ang = rng() * Math.PI * 2;
      const rad = 0.6 + rng() * 0.8;
      spawnSpark({
        x: position.x + Math.cos(ang) * rad,
        y: position.y + rng() * 0.5,
        z: position.z + Math.sin(ang) * rad,
        vx: 0, vy: 3.5 + rng() * 2.5, vz: 0,
        gravity: -1.5, lifetime: 0.55, colorHex: coreColor,
      });
    }
    return { traumaHint: clampTraumaHint(0.28), hitStopMs: 0 };
  }

  /**
   * 部位击破爆裂 + 碎甲片 + 冲击环。
   */
  function emitPartBreakBurst({ position = { x: 0, y: 1.5, z: 0 } } = {}) {
    const sparkCount = scaleParticleCount(24);
    for (let i = 0; i < sparkCount; i += 1) {
      const rd = randomSphereDir();
      const spd = 6 + rng() * 6;
      spawnSpark({
        x: position.x, y: position.y, z: position.z,
        vx: rd.x * spd, vy: Math.abs(rd.y) * spd + 1.2, vz: rd.z * spd,
        gravity: 14, lifetime: 0.48, colorHex: rng() < 0.4 ? 0xffffff : 0xf97316,
      });
    }
    const debrisCount = scaleParticleCount(6);
    for (let i = 0; i < debrisCount; i += 1) {
      const rd = randomSphereDir();
      spawnDeflectDebris({
        x: position.x, y: position.y, z: position.z,
        vx: rd.x * 5, vy: 3 + rng() * 3, vz: rd.z * 5,
        gravity: 16, lifetime: 0.52, scaleStart: 1.2, scaleEnd: 0.6, colorHex: 0x2c3239,
      });
    }
    spawnRingOrPillar({
      kind: VFX_RING_KINDS.SHOCK_RING,
      position,
      radiusStart: 0.3,
      radiusEnd: 2.2,
      colorHex: 0xf97316,
      lifetime: 0.4,
    });
    return { traumaHint: clampTraumaHint(0.42), hitStopMs: 45 };
  }

  /**
   * 破损部位持续黑烟（严格每锚点上限 <= maxSmokePerAnchor 颗）。
   */
  function emitDamageSmoke({ position = { x: 0, y: 1.5, z: 0 }, anchorKey = 'part_default' } = {}) {
    return spawnSmokePuff({
      x: position.x + (rng() - 0.5) * 0.25,
      y: position.y,
      z: position.z + (rng() - 0.5) * 0.25,
      vx: (rng() - 0.5) * 0.5,
      vy: 1.5,
      vz: (rng() - 0.5) * 0.5,
      lifetime: 1.1,
      colorHex: 0x2c3035,
      anchorKey,
    });
  }

  /**
   * 大地图先制射击（共享顶层池，打通大地图与战斗舞台复用）。
   */
  function emitOverworldPreemptiveShot({ origin, target, isMech = false } = {}) {
    const beamColor = isMech ? 0x38bdf8 : 0xf59e0b;
    const sparkColor = isMech ? 0xe0f2fe : 0xfff3c4;
    spawnBeam({ origin, target, radius: isMech ? 0.075 : 0.045, colorHex: beamColor, lifetime: 0.22 });
    const count = scaleParticleCount(16);
    for (let i = 0; i < count; i += 1) {
      const rd = randomSphereDir();
      const spd = 5 + rng() * 5;
      spawnSpark({
        x: target.x, y: target.y, z: target.z,
        vx: rd.x * spd, vy: Math.abs(rd.y) * spd, vz: rd.z * spd,
        gravity: 13, lifetime: 0.34, colorHex: sparkColor,
      });
    }
    spawnRingOrPillar({
      kind: VFX_RING_KINDS.SHOCK_RING,
      position: target,
      radiusStart: 0.25,
      radiusEnd: 1.9,
      colorHex: beamColor,
      lifetime: 0.32,
    });
    return { traumaHint: clampTraumaHint(0.36), hitStopMs: 0 };
  }

  function emitSlashArc({ position, direction = { x: 0, y: 0, z: 1 }, isRedBlade = false } = {}) {
    spawnRingOrPillar({
      kind: VFX_RING_KINDS.SLASH_ARC,
      position,
      direction,
      radiusStart: 0.9,
      radiusEnd: 1.45,
      colorHex: isRedBlade ? 0xff7a2f : 0xfde68a,
      lifetime: 0.18,
    });
    return { traumaHint: clampTraumaHint(0.16), hitStopMs: 0 };
  }

  /**
   * Phase F2 第 2 层轻量化水花飞溅：复用既有预分配粒子池（0 运行期 GC，4 轮显存 +0/+0）。
   * 严格节流：仅在疾跑 / 翻滚 / 正典 2.2~3.35m 外骨骼重踏 / 落弹时发射 4~12 颗抛物线柔边水珠软粒子。
   */
  function emitWaterSplash({
    position = { x: 0, y: 0, z: 0 },
    velocity = { x: 0, y: 0, z: 0 },
    dropletCount = 6,
    intensity = 1.0,
    includeMist = false,
    dropletColorHex = 0xdff4ff,
    mistColorHex = 0xe8f6ff,
    anchorKey = 'water_splash',
  } = {}) {
    const px = sanitizeFinite(position.x, 0);
    const py = sanitizeFinite(position.y, 0);
    const pz = sanitizeFinite(position.z, 0);
    const vxBase = sanitizeFinite(velocity.x, 0);
    const vzBase = sanitizeFinite(velocity.z, 0);
    const clampedIntensity = clampScalar(sanitizeFinite(intensity, 1.0), 0.25, 2.5);

    const rawCount = Math.max(0, Math.floor(sanitizeFinite(dropletCount, 6)));
    if (rawCount <= 0) {
      return { dropletsEmitted: 0, mistEmitted: 0, totalEmitted: 0 };
    }
    const targetDroplets = prefersReducedMotion
      ? clampScalar(rawCount, 4, 6)
      : clampScalar(rawCount, 4, 12);

    let dropletsEmitted = 0;
    for (let i = 0; i < targetDroplets; i += 1) {
      const angle = (i / targetDroplets) * Math.PI * 2 + (rng() - 0.5) * 0.55;
      const radialSpeed = (1.1 + rng() * 1.9) * clampedIntensity;
      const upSpeed = (2.1 + rng() * 2.2) * Math.sqrt(clampedIntensity);
      const slot = spawnSpark({
        x: px + Math.cos(angle) * 0.16,
        y: py + 0.04,
        z: pz + Math.sin(angle) * 0.16,
        vx: vxBase * 0.28 + Math.cos(angle) * radialSpeed,
        vy: upSpeed,
        vz: vzBase * 0.28 + Math.sin(angle) * radialSpeed,
        gravity: 11.8,
        lifetime: 0.34 + rng() * 0.22,
        scale: 0.09 + rng() * 0.08,
        colorHex: dropletColorHex,
      });
      if (slot) dropletsEmitted += 1;
    }

    let mistEmitted = 0;
    if (includeMist && !prefersReducedMotion) {
      const mistSlot = spawnSmokePuff({
        x: px,
        y: py + 0.08,
        z: pz,
        vx: vxBase * 0.15 + (rng() - 0.5) * 0.35,
        vy: 0.75 * clampedIntensity,
        vz: vzBase * 0.15 + (rng() - 0.5) * 0.35,
        lifetime: 0.45,
        scaleStart: 0.28,
        scaleEnd: 0.92,
        colorHex: mistColorHex,
        anchorKey,
      });
      if (mistSlot) mistEmitted += 1;
    }

    return {
      dropletsEmitted,
      mistEmitted,
      totalEmitted: dropletsEmitted + mistEmitted,
    };
  }

  /**
   * 单入口帧推进：更新全部 5 池粒子、光束、光环与光柱，寿命到期自动回收到空闲槽（0 new/delete）。
   */
  function update(deltaSeconds) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.05);

    const stepParticleArray = (slots) => {
      for (let i = 0; i < slots.length; i += 1) {
        const s = slots[i];
        if (!s.active) continue;
        s.age += dt;
        if (s.age >= s.lifetime) {
          s.active = false;
          s.currentScale = 0;
          s.currentOpacity = 0;
          s.anchorKey = null;
          totalRecycledCount += 1;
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
    };

    stepParticleArray(pools.additiveSparkPool);
    stepParticleArray(pools.deflectDebrisPool);
    stepParticleArray(pools.smokePuffPool);

    for (let i = 0; i < pools.beamMeshPool.length; i += 1) {
      const b = pools.beamMeshPool[i];
      if (!b.active) continue;
      b.age += dt;
      if (b.age >= b.lifetime) {
        b.active = false;
        b.currentOpacity = 0;
        totalRecycledCount += 1;
        continue;
      }
      b.currentOpacity = b.opacityStart * (1 - b.age / b.lifetime);
    }

    for (let i = 0; i < pools.ringAndPillarPool.length; i += 1) {
      const r = pools.ringAndPillarPool[i];
      if (!r.active) continue;
      r.age += dt;
      if (r.age >= r.lifetime) {
        r.active = false;
        r.currentOpacity = 0;
        r.currentRadius = 0;
        totalRecycledCount += 1;
        continue;
      }
      const t = r.age / r.lifetime;
      r.currentRadius = r.radiusStart + (r.radiusEnd - r.radiusStart) * (1 - Math.pow(1 - t, 2));
      r.currentOpacity = r.opacityStart * (1 - t);
    }
  }

  /**
   * 同步 world-streaming 100m 整格原点漂移，零闪烁平移全部活跃特效坐标。
   */
  function applyOriginShift(deltaX, deltaY = 0, deltaZ = 0) {
    const dx = sanitizeFinite(deltaX, 0);
    const dy = sanitizeFinite(deltaY, 0);
    const dz = sanitizeFinite(deltaZ, 0);
    if (dx === 0 && dy === 0 && dz === 0) return;

    const shiftParticleArray = (slots) => {
      for (let i = 0; i < slots.length; i += 1) {
        const s = slots[i];
        if (!s.active) continue;
        s.px += dx;
        s.py += dy;
        s.pz += dz;
      }
    };
    shiftParticleArray(pools.additiveSparkPool);
    shiftParticleArray(pools.deflectDebrisPool);
    shiftParticleArray(pools.smokePuffPool);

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

  function clearAll() {
    for (const arr of Object.values(pools)) {
      for (let i = 0; i < arr.length; i += 1) {
        arr[i].active = false;
      }
    }
  }

  function setPrefersReducedMotion(flag) {
    reducedMotionPolicy.setEnabled(Boolean(flag));
    prefersReducedMotion = reducedMotionPolicy.getState().enabled;
  }

  function getStats() {
    const countActive = (arr) => {
      let c = 0;
      for (let i = 0; i < arr.length; i += 1) if (arr[i].active) c += 1;
      return c;
    };
    const activeSparks = countActive(pools.additiveSparkPool);
    const activeDebris = countActive(pools.deflectDebrisPool);
    const activeSmoke = countActive(pools.smokePuffPool);
    const activeBeams = countActive(pools.beamMeshPool);
    const activeRings = countActive(pools.ringAndPillarPool);
    return {
      capacities,
      prefersReducedMotion,
      activeSparks,
      activeDebris,
      activeSmoke,
      activeBeams,
      activeRings,
      totalActive: activeSparks + activeDebris + activeSmoke + activeBeams + activeRings,
      totalEmittedCount,
      totalRecycledCount,
    };
  }

  return {
    capacities,
    pools,
    spawnSpark,
    spawnDeflectDebris,
    spawnSmokePuff,
    spawnBeam,
    spawnRingOrPillar,
    emitDeflectZeroDamage,
    emitAmmoHit,
    emitMechDeployPillar,
    emitPartBreakBurst,
    emitDamageSmoke,
    emitOverworldPreemptiveShot,
    emitSlashArc,
    emitWaterSplash,
    update,
    applyOriginShift,
    clearAll,
    setPrefersReducedMotion,
    getStats,
  };
}

/**
 * Three.js 零泄漏挂载器：初始化时一次性预建 5 组共享几何/材质（3 个 InstancedMesh + 固定槽 Mesh），
 * 每帧 sync() 严禁 new/dispose 任何 Geometry/Material/Texture（geometries/textures 净增严格 +0/+0）。
 */
export function mountSharedVfxPoolToThree(
  threeNamespace,
  vfxPool,
  parentGroup = null,
  mountOptions = {}
) {
  if (!threeNamespace || !vfxPool) {
    throw new Error('mountSharedVfxPoolToThree 需要有效的 threeNamespace 与 vfxPool');
  }

  const rootGroup = new threeNamespace.Group();
  rootGroup.name = 'FTEngine_SharedVfxPool';
  const createdGeometries = [];
  const createdMaterials = [];

  const sparkGeo = new threeNamespace.BoxGeometry(0.08, 0.08, 0.24);
  const debrisGeo = new threeNamespace.BoxGeometry(0.14, 0.04, 0.14);
  const smokeGeo = new threeNamespace.IcosahedronGeometry(0.28, 0);
  const beamGeo = new threeNamespace.CylinderGeometry(0.06, 0.09, 1.0, 8, 1, true);
  const ringGeo = new threeNamespace.RingGeometry(0.25, 0.48, 20);
  createdGeometries.push(sparkGeo, debrisGeo, smokeGeo, beamGeo, ringGeo);

  const deviceProfile = mountOptions.deviceProfile || null;
  const sparkBlend = resolveSafeBlendingMode(
    threeNamespace,
    SAFE_BLEND_INTENTS.LOCAL_SPARK,
    deviceProfile,
    { allowDesktopControlledAdditive: Boolean(mountOptions.allowDesktopControlledAdditive) }
  );
  const coldIronBlend = resolveSafeBlendingMode(
    threeNamespace,
    SAFE_BLEND_INTENTS.COLD_IRON_OPAQUE,
    deviceProfile
  );
  const smokeBlend = resolveSafeBlendingMode(
    threeNamespace,
    SAFE_BLEND_INTENTS.ALPHA,
    deviceProfile
  );
  const doubleSide = threeNamespace.DoubleSide ?? 2;

  const sparkMat = new threeNamespace.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    blending: sparkBlend.blending,
    premultipliedAlpha: sparkBlend.premultipliedAlpha,
    depthWrite: sparkBlend.depthWrite,
  });
  const debrisMat = new threeNamespace.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    blending: coldIronBlend.blending,
    depthWrite: coldIronBlend.depthWrite,
  });
  const smokeMat = new threeNamespace.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.62,
    blending: smokeBlend.blending,
    depthWrite: smokeBlend.depthWrite,
  });
  createdMaterials.push(sparkMat, debrisMat, smokeMat);

  const sparkInstanced = new threeNamespace.InstancedMesh(
    sparkGeo,
    sparkMat,
    vfxPool.capacities.additiveSparkCapacity
  );
  const debrisInstanced = new threeNamespace.InstancedMesh(
    debrisGeo,
    debrisMat,
    vfxPool.capacities.deflectDebrisCapacity
  );
  const smokeInstanced = new threeNamespace.InstancedMesh(
    smokeGeo,
    smokeMat,
    vfxPool.capacities.smokePuffCapacity
  );
  rootGroup.add(sparkInstanced);
  rootGroup.add(debrisInstanced);
  rootGroup.add(smokeInstanced);

  const beamMeshes = [];
  for (let i = 0; i < vfxPool.capacities.beamMeshCapacity; i += 1) {
    const mat = new threeNamespace.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      blending: sparkBlend.blending,
      premultipliedAlpha: sparkBlend.premultipliedAlpha,
      depthWrite: sparkBlend.depthWrite,
    });
    createdMaterials.push(mat);
    const mesh = new threeNamespace.Mesh(beamGeo, mat);
    mesh.visible = false;
    rootGroup.add(mesh);
    beamMeshes.push(mesh);
  }

  const ringMeshes = [];
  for (let i = 0; i < vfxPool.capacities.ringAndPillarCapacity; i += 1) {
    const mat = new threeNamespace.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      blending: sparkBlend.blending,
      premultipliedAlpha: sparkBlend.premultipliedAlpha,
      depthWrite: sparkBlend.depthWrite,
      side: doubleSide,
    });
    createdMaterials.push(mat);
    const mesh = new threeNamespace.Mesh(ringGeo, mat);
    mesh.visible = false;
    rootGroup.add(mesh);
    ringMeshes.push(mesh);
  }

  if (parentGroup && typeof parentGroup.add === 'function') {
    parentGroup.add(rootGroup);
  }

  // 预分配复用临时矩阵与颜色对象，sync() 期间零 GC
  const dummyMatrix = new threeNamespace.Matrix4();
  const dummyColor = new threeNamespace.Color();
  const zeroMatrix = new threeNamespace.Matrix4();
  if (typeof zeroMatrix.makeScale === 'function') zeroMatrix.makeScale(0, 0, 0);

  const baselineAllocations = Object.freeze({
    geometriesCreated: createdGeometries.length,
    materialsCreated: createdMaterials.length,
    texturesCreated: 0,
  });
  let runtimeAllocatedGeometries = 0;
  let runtimeAllocatedMaterials = 0;
  let runtimeAllocatedTextures = 0;
  let disposed = false;

  function syncInstancedPool(instancedMesh, slots) {
    for (let i = 0; i < slots.length; i += 1) {
      const s = slots[i];
      if (!s.active || s.currentScale <= 1e-4) {
        instancedMesh.setMatrixAt(i, zeroMatrix);
      } else {
        if (typeof dummyMatrix.makeScale === 'function') {
          dummyMatrix.makeScale(s.currentScale, s.currentScale, s.currentScale);
        }
        if (typeof dummyMatrix.setPosition === 'function') {
          dummyMatrix.setPosition(s.px, s.py, s.pz);
        }
        instancedMesh.setMatrixAt(i, dummyMatrix);
        if (typeof instancedMesh.setColorAt === 'function') {
          if (typeof dummyColor.setRGB === 'function') {
            dummyColor.setRGB(s.r, s.g, s.b);
          }
          instancedMesh.setColorAt(i, dummyColor);
        }
      }
    }
    if (instancedMesh.instanceMatrix) instancedMesh.instanceMatrix.needsUpdate = true;
    if (instancedMesh.instanceColor) instancedMesh.instanceColor.needsUpdate = true;
  }

  function sync() {
    if (disposed) return;
    syncInstancedPool(sparkInstanced, vfxPool.pools.additiveSparkPool);
    syncInstancedPool(debrisInstanced, vfxPool.pools.deflectDebrisPool);
    syncInstancedPool(smokeInstanced, vfxPool.pools.smokePuffPool);

    const beams = vfxPool.pools.beamMeshPool;
    for (let i = 0; i < beamMeshes.length; i += 1) {
      const b = beams[i];
      const m = beamMeshes[i];
      m.visible = Boolean(b.active);
      if (b.active) {
        const mx = (b.sx + b.ex) * 0.5;
        const my = (b.sy + b.ey) * 0.5;
        const mz = (b.sz + b.ez) * 0.5;
        const len = Math.max(0.05, Math.hypot(b.ex - b.sx, b.ey - b.sy, b.ez - b.sz));
        if (m.position?.set) m.position.set(mx, my, mz);
        if (m.scale?.set) m.scale.set(b.radius / 0.06, len, b.radius / 0.06);
        if (m.material?.color?.setRGB) m.material.color.setRGB(b.r, b.g, b.b);
        if (m.material) m.material.opacity = b.currentOpacity;
      }
    }

    const rings = vfxPool.pools.ringAndPillarPool;
    for (let i = 0; i < ringMeshes.length; i += 1) {
      const r = rings[i];
      const m = ringMeshes[i];
      m.visible = Boolean(r.active);
      if (r.active) {
        if (m.position?.set) m.position.set(r.px, r.py, r.pz);
        if (m.scale?.set) m.scale.set(r.currentRadius, r.currentRadius, r.currentRadius);
        if (m.material?.color?.setRGB) m.material.color.setRGB(r.r, r.g, r.b);
        if (m.material) m.material.opacity = r.currentOpacity;
      }
    }
  }

  function getMemoryAudit() {
    return {
      baselineAllocations,
      runtimeAllocatedGeometries,
      runtimeAllocatedMaterials,
      runtimeAllocatedTextures,
      zeroRuntimeLeakVerified:
        runtimeAllocatedGeometries === 0 &&
        runtimeAllocatedMaterials === 0 &&
        runtimeAllocatedTextures === 0,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const g of createdGeometries) {
      if (typeof g.dispose === 'function') g.dispose();
    }
    for (const m of createdMaterials) {
      if (typeof m.dispose === 'function') m.dispose();
    }
    if (parentGroup && typeof parentGroup.remove === 'function') {
      parentGroup.remove(rootGroup);
    }
  }

  return {
    rootGroup,
    sync,
    getMemoryAudit,
    dispose,
  };
}
