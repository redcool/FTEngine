// DeclarativeGpuVfxSystem.js — FTEngine 独立运行期 5 段式声明式 FT-GPU-Particle 执行器编排入口（零 DOM · <=250L）。
// 职责：管理固定容量预分配粒子缓冲、SharedVfxPool 保底复轨、发射周期/风场/滚动场绑定与 ±100m 原点漂移；
// WGSL 契约构建与零 GC 粒子步进核分别收口于 DeclarativeGpuVfxSystemWgslAndCurves 与 DeclarativeGpuVfxSystemSimKernels。

import { createSharedVfxPool } from './SharedVfxPool.js';
import { VFX_RECIPE_MECH_MUZZLE_SPARKS, hexColorToRgb01, validateVfxRecipe } from './VfxRecipeSchema.js';
import {
  buildDeclarativeVfxComputeContract,
  clampVfxScalar,
  createVfxSeededRng,
  sanitizeVfxFinite,
} from './DeclarativeGpuVfxSystemWgslAndCurves.js';
import {
  spawnDeclarativeVfxParticle,
  stepDeclarativeVfxParticles,
} from './DeclarativeGpuVfxSystemSimKernels.js';

/**
 * 为 5 段式声明式 VFX 配方生成 WebGPU Compute Shader（WGSL）契约（16B 对齐 Particle & Params 布局）。
 */
export function buildVfxComputeWgslContract(rawRecipe) {
  return buildDeclarativeVfxComputeContract(rawRecipe);
}

/**
 * 创建 5 段式声明式 GPU VFX 运行期执行器（WebGPU WGSL 契约 + WebGL2 复用 SharedVfxPool 零分配预分配缓冲）。
 */
export function createDeclarativeGpuVfxSystem({
  recipe = VFX_RECIPE_MECH_MUZZLE_SPARKS,
  sharedVfxPool = null,
  maxParticles = null,
  seed = 20261210,
  emitterPosition = { x: 0, y: 0, z: 0 },
  emitterDirection = { x: 0, y: 1, z: 0 },
} = {}) {
  const checked = validateVfxRecipe(recipe);
  if (!checked.valid) throw new Error(`无效 VFX 配方: ${checked.errors.join('; ')}`);

  const capacity = Math.max(16, Math.min(512, Math.trunc(sanitizeVfxFinite(maxParticles, checked.recipe.maxParticles))));
  const vfxPool = sharedVfxPool || createSharedVfxPool({
    additiveSparkCapacity: capacity,
    deflectDebrisCapacity: Math.min(capacity, 96),
    smokePuffCapacity: Math.min(capacity, 96),
    beamMeshCapacity: 8,
    ringAndPillarCapacity: 12,
    seed,
  });

  // 预分配固定容量粒子记录（零运行期 GC 分配）
  const particles = new Array(capacity);
  for (let i = 0; i < capacity; i += 1) {
    particles[i] = {
      active: false, age: 0, lifetime: 0.5, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0,
      baseSize: 0.15, currentSize: 0, spin: 0, angle: 0, r: 1, g: 1, b: 1, alpha: 0, seed: 0, poolSlot: null,
    };
  }

  const simContext = {
    capacity,
    particles,
    vfxPool,
    rng: createVfxSeededRng(seed),
    activeRecipe: checked.recipe,
    precomputedColorStops: [],
    emitterPos: {
      x: sanitizeVfxFinite(emitterPosition?.x, 0),
      y: sanitizeVfxFinite(emitterPosition?.y, 0),
      z: sanitizeVfxFinite(emitterPosition?.z, 0),
    },
    emitterDir: {
      x: sanitizeVfxFinite(emitterDirection?.x, 0),
      y: sanitizeVfxFinite(emitterDirection?.y, 1),
      z: sanitizeVfxFinite(emitterDirection?.z, 0),
    },
    globalWind: { dirX: 1, dirY: 0, dirZ: 0, strength: 0 },
    scratchRgb: [1, 1, 1],
    interactiveFieldRef: null,
    cursorSlot: 0,
    totalSpawned: 0,
  };

  function rebuildColorStops() {
    simContext.precomputedColorStops = simContext.activeRecipe.overLifetime.colorGradient.map((stop) => {
      const [r, g, b] = hexColorToRgb01(stop.color);
      return { t: stop.t, r, g, b };
    });
  }
  rebuildColorStops();

  let playing = true;
  let elapsedSec = 0;
  let cycleTimeSec = 0;
  let rateCarry = 0;
  let firedBurstMask = 0;
  let totalBurstCalls = 0;
  const runtimeAllocations = 0;
  let lastOriginShift = { x: 0, y: 0, z: 0 };

  function setRecipe(nextRecipe) {
    const res = validateVfxRecipe(nextRecipe);
    if (!res.valid) throw new Error(`无效 VFX 配方: ${res.errors.join('; ')}`);
    simContext.activeRecipe = res.recipe;
    rebuildColorStops();
    return simContext.activeRecipe;
  }

  function setEmitterTransform({ position = null, direction = null } = {}) {
    if (position) {
      simContext.emitterPos.x = sanitizeVfxFinite(position.x, simContext.emitterPos.x);
      simContext.emitterPos.y = sanitizeVfxFinite(position.y, simContext.emitterPos.y);
      simContext.emitterPos.z = sanitizeVfxFinite(position.z, simContext.emitterPos.z);
    }
    if (direction) {
      simContext.emitterDir.x = sanitizeVfxFinite(direction.x, simContext.emitterDir.x);
      simContext.emitterDir.y = sanitizeVfxFinite(direction.y, simContext.emitterDir.y);
      simContext.emitterDir.z = sanitizeVfxFinite(direction.z, simContext.emitterDir.z);
    }
  }

  function setGlobalWind({ dirX = 1, dirY = 0, dirZ = 0, strength = 0 } = {}) {
    const len = Math.hypot(dirX, dirY, dirZ) || 1;
    simContext.globalWind.dirX = sanitizeVfxFinite(dirX, 1) / len;
    simContext.globalWind.dirY = sanitizeVfxFinite(dirY, 0) / len;
    simContext.globalWind.dirZ = sanitizeVfxFinite(dirZ, 0) / len;
    simContext.globalWind.strength = Math.max(0, sanitizeVfxFinite(strength, 0));
  }

  function burst(count = null, overridePosition = null) {
    const recipe = simContext.activeRecipe;
    const n = count === null || count === undefined
      ? (recipe.spawn.bursts[0]?.count || 20)
      : clampVfxScalar(Math.round(sanitizeVfxFinite(count, 20)), 1, capacity);
    const ox = sanitizeVfxFinite(overridePosition?.x, simContext.emitterPos.x);
    const oy = sanitizeVfxFinite(overridePosition?.y, simContext.emitterPos.y);
    const oz = sanitizeVfxFinite(overridePosition?.z, simContext.emitterPos.z);
    for (let i = 0; i < n; i += 1) spawnDeclarativeVfxParticle(simContext, ox, oy, oz);
    totalBurstCalls += 1;
    return n;
  }

  function update(dtSec) {
    const dt = clampVfxScalar(sanitizeVfxFinite(dtSec, 0), 0, 0.1);
    if (dt <= 0) return getDiagnostics();

    const recipe = simContext.activeRecipe;
    if (playing) {
      elapsedSec += dt;
      cycleTimeSec += dt;

      const bursts = recipe.spawn.bursts;
      for (let i = 0; i < bursts.length && i < 30; i += 1) {
        const bit = 1 << i;
        if ((firedBurstMask & bit) === 0 && cycleTimeSec >= bursts[i].timeSec) {
          firedBurstMask |= bit;
          burst(bursts[i].count);
        }
      }

      if (recipe.spawn.rate > 0) {
        rateCarry += recipe.spawn.rate * dt;
        const emitCount = Math.floor(rateCarry);
        if (emitCount > 0) {
          rateCarry -= emitCount;
          const capped = Math.min(emitCount, capacity);
          for (let i = 0; i < capped; i += 1) {
            spawnDeclarativeVfxParticle(simContext, simContext.emitterPos.x, simContext.emitterPos.y, simContext.emitterPos.z);
          }
        }
      }

      if (cycleTimeSec >= recipe.durationSec && recipe.spawn.loop) {
        cycleTimeSec %= recipe.durationSec;
        firedBurstMask = 0;
      }
    }

    stepDeclarativeVfxParticles(simContext, dt, elapsedSec);
    return getDiagnostics();
  }

  function applyOriginShift(dx, dy = 0, dz = 0) {
    const sdx = sanitizeVfxFinite(dx, 0), sdy = sanitizeVfxFinite(dy, 0), sdz = sanitizeVfxFinite(dz, 0);
    if (sdx === 0 && sdy === 0 && sdz === 0) return;
    simContext.emitterPos.x += sdx; simContext.emitterPos.y += sdy; simContext.emitterPos.z += sdz;
    for (let i = 0; i < capacity; i += 1) {
      const p = particles[i];
      if (!p.active) continue;
      p.px += sdx; p.py += sdy; p.pz += sdz;
    }
    vfxPool.applyOriginShift(sdx, sdy, sdz);
    lastOriginShift = { x: sdx, y: sdy, z: sdz };
  }

  function reset() {
    cycleTimeSec = 0; rateCarry = 0; firedBurstMask = 0;
    for (let i = 0; i < capacity; i += 1) { particles[i].active = false; particles[i].currentSize = 0; particles[i].alpha = 0; }
    vfxPool.clearAll();
  }

  function getDiagnostics() {
    let activeParticles = 0;
    for (let i = 0; i < capacity; i += 1) if (particles[i].active) activeParticles += 1;
    return {
      recipeId: simContext.activeRecipe.recipeId,
      renderMode: simContext.activeRecipe.render.mode,
      blendMode: simContext.activeRecipe.render.blend,
      capacity,
      activeParticles,
      totalSpawned: simContext.totalSpawned,
      totalBurstCalls,
      playing,
      elapsedSec: Number(elapsedSec.toFixed(4)),
      runtimeAllocations,
      globalWind: { ...simContext.globalWind },
      lastOriginShift: { ...lastOriginShift },
      sharedPoolStats: vfxPool.getStats(),
    };
  }

  return {
    capacity, particles, sharedVfxPool: vfxPool,
    getRecipe: () => simContext.activeRecipe,
    setRecipe, setEmitterTransform, setGlobalWind,
    setInteractiveField: (fieldInstance) => { simContext.interactiveFieldRef = fieldInstance || null; },
    burst, update, applyOriginShift, reset,
    setPlaying: (flag) => { playing = Boolean(flag); },
    buildWgslContract: () => buildVfxComputeWgslContract(simContext.activeRecipe),
    exportRecipeJson: () => JSON.stringify(simContext.activeRecipe, null, 2),
    getDiagnostics,
  };
}
