// SharedVfxPool.js — 预分配 5 大共享 3D VFX 对象池主调度器（FTEngine v0.2.6.0 · SPEC-ENG-KISS-001 拆解重构）。
// 正交核心子单元：
//   - VfxPoolSlotsAndStepper.js：预分配 5 池槽位创建、零 GC 槽位获取、帧推进与 100m 漂移；
//   - WastelandVfxRecipes.js：全弹种/冷铁跳弹/光柱/部位击破/黑烟/斩击/水花纯配方发射；
//   - ThreeVfxPoolMounter.js：Three.js 零泄漏 GPU 资源挂载单元（sync/getMemoryAudit/dispose）。

import { createReducedMotionPolicy } from '../../core/DeviceDispatchTools.js';
import {
  DEFAULT_VFX_POOL_CAPACITIES,
  VFX_AMMO_TYPES,
  VFX_RING_KINDS,
  acquireVfxSlot,
  clampScalar,
  clearVfxPools,
  countActiveSlots,
  createPreallocatedVfxPools,
  createSeededRng,
  hexToRgbFloatInto,
  resolveVfxPoolCapacities,
  sanitizeFinite,
  shiftVfxPoolsOrigin,
  stepVfxPools,
} from './VfxPoolSlotsAndStepper.js';
import {
  emitAmmoHitRecipe,
  emitDamageSmokeRecipe,
  emitDeflectZeroDamageRecipe,
  emitMechDeployPillarRecipe,
  emitOverworldPreemptiveShotRecipe,
  emitPartBreakBurstRecipe,
  emitSlashArcRecipe,
  emitWaterSplashRecipe,
} from './WastelandVfxRecipes.js';
import { mountSharedVfxPoolToThree } from './ThreeVfxPoolMounter.js';

export {
  DEFAULT_VFX_POOL_CAPACITIES,
  VFX_RING_KINDS,
  VFX_AMMO_TYPES,
  mountSharedVfxPoolToThree,
};

/**
 * 创建全工作室共享预分配 3D VFX 对象池（零运行期分配、支持 100m 漂移与减动效限幅）。
 */
export function createSharedVfxPool(options = {}) {
  const capacities = resolveVfxPoolCapacities(options);
  const reducedMotionPolicy =
    options.reducedMotionPolicy ||
    createReducedMotionPolicy(
      options.deviceProfile || { prefersReducedMotion: Boolean(options.prefersReducedMotion) }
    );
  let prefersReducedMotion = reducedMotionPolicy.getState().enabled;
  const rng = createSeededRng(options.seed ?? 20261208);
  const spawnSeqRef = { value: 0 };
  const pools = createPreallocatedVfxPools(capacities);
  const rgbScratch = [1, 1, 1];

  let totalEmittedCount = 0;
  let totalRecycledCount = 0;

  function scaleParticleCount(count) {
    return prefersReducedMotion ? reducedMotionPolicy.applyVfxCount(count) : count;
  }

  function clampTraumaHint(rawTrauma) {
    return prefersReducedMotion ? Math.min(0.08, rawTrauma * 0.25) : rawTrauma;
  }

  function spawnParticleInPool(slots, params) {
    const slot = acquireVfxSlot(slots, spawnSeqRef);
    hexToRgbFloatInto(params.colorHex ?? 0xfff7d6, rgbScratch);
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
    slot.r = rgbScratch[0];
    slot.g = rgbScratch[1];
    slot.b = rgbScratch[2];
    slot.rotY = rng() * Math.PI * 2;
    slot.anchorKey = params.anchorKey ? String(params.anchorKey) : null;
    totalEmittedCount += 1;
    return slot;
  }

  const spawnSpark = (params) => spawnParticleInPool(pools.additiveSparkPool, params);
  const spawnDeflectDebris = (params) => spawnParticleInPool(pools.deflectDebrisPool, params);

  function spawnSmokePuff(params) {
    if (params.anchorKey) {
      const key = String(params.anchorKey);
      let activeForAnchor = 0;
      for (let i = 0; i < pools.smokePuffPool.length; i += 1) {
        const s = pools.smokePuffPool[i];
        if (s.active && s.anchorKey === key) activeForAnchor += 1;
      }
      if (activeForAnchor >= capacities.maxSmokePerAnchor) return null;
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
    const slot = acquireVfxSlot(pools.beamMeshPool, spawnSeqRef);
    hexToRgbFloatInto(params.colorHex ?? 0xfff7d6, rgbScratch);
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
    slot.r = rgbScratch[0];
    slot.g = rgbScratch[1];
    slot.b = rgbScratch[2];
    slot.opacityStart = clampScalar(sanitizeFinite(params.opacityStart, 0.95), 0, 1);
    slot.currentOpacity = slot.opacityStart;
    totalEmittedCount += 1;
    return slot;
  }

  function spawnRingOrPillar(params) {
    const slot = acquireVfxSlot(pools.ringAndPillarPool, spawnSeqRef);
    hexToRgbFloatInto(params.colorHex ?? 0xf59e0b, rgbScratch);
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
    slot.r = rgbScratch[0];
    slot.g = rgbScratch[1];
    slot.b = rgbScratch[2];
    slot.opacityStart = clampScalar(sanitizeFinite(params.opacityStart, 0.9), 0, 1);
    slot.currentOpacity = slot.opacityStart;
    totalEmittedCount += 1;
    return slot;
  }

  const recipeEmitter = {
    rng,
    scaleParticleCount,
    clampTraumaHint,
    isReducedMotion: () => prefersReducedMotion,
    spawnSpark,
    spawnDeflectDebris,
    spawnSmokePuff,
    spawnBeam,
    spawnRingOrPillar,
    vecScratchA: { x: 0, y: 1, z: 0 },
    vecScratchB: { x: 0, y: 1, z: 0 },
  };

  function update(deltaSeconds) {
    totalRecycledCount += stepVfxPools(pools, deltaSeconds);
  }

  function setPrefersReducedMotion(flag) {
    reducedMotionPolicy.setEnabled(Boolean(flag));
    prefersReducedMotion = reducedMotionPolicy.getState().enabled;
  }

  function getStats() {
    const activeSparks = countActiveSlots(pools.additiveSparkPool);
    const activeDebris = countActiveSlots(pools.deflectDebrisPool);
    const activeSmoke = countActiveSlots(pools.smokePuffPool);
    const activeBeams = countActiveSlots(pools.beamMeshPool);
    const activeRings = countActiveSlots(pools.ringAndPillarPool);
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
    emitDeflectZeroDamage: (p) => emitDeflectZeroDamageRecipe(recipeEmitter, p),
    emitAmmoHit: (p) => emitAmmoHitRecipe(recipeEmitter, p),
    emitMechDeployPillar: (p) => emitMechDeployPillarRecipe(recipeEmitter, p),
    emitPartBreakBurst: (p) => emitPartBreakBurstRecipe(recipeEmitter, p),
    emitDamageSmoke: (p) => emitDamageSmokeRecipe(recipeEmitter, p),
    emitOverworldPreemptiveShot: (p) => emitOverworldPreemptiveShotRecipe(recipeEmitter, p),
    emitSlashArc: (p) => emitSlashArcRecipe(recipeEmitter, p),
    emitWaterSplash: (p) => emitWaterSplashRecipe(recipeEmitter, p),
    update,
    applyOriginShift: (dx, dy = 0, dz = 0) => shiftVfxPoolsOrigin(pools, dx, dy, dz),
    clearAll: () => clearVfxPools(pools),
    setPrefersReducedMotion,
    getStats,
  };
}
