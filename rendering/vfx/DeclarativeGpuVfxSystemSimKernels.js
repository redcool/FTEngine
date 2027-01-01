// DeclarativeGpuVfxSystemSimKernels.js — 5 段式声明式 GPU VFX 零 GC 粒子发射（Stage 1~2）与力学/生命周期步进核（Stage 3~4）（L2 · <=240L）。
// 单一职责：在预分配粒子槽位与 SharedVfxPool 上执行无堆分配的发射、风场/滚动场受力积分与颜色大小包络更新。

import {
  clampVfxScalar,
  sampleVfxColorGradientRgbInto,
  sampleVfxScalarCurve,
  sanitizeVfxFinite,
} from './DeclarativeGpuVfxSystemWgslAndCurves.js';

function resolveTargetPoolSlots(activeRecipe, vfxPool) {
  if (activeRecipe.render.blend === 'additive') return vfxPool.pools.additiveSparkPool;
  if (activeRecipe.render.mode === 'mesh') return vfxPool.pools.deflectDebrisPool;
  return vfxPool.pools.smokePuffPool;
}

function acquirePoolSlot(slots, cursorSlot) {
  for (let i = 0; i < slots.length; i += 1) {
    if (!slots[i].active) return slots[i];
  }
  return slots[cursorSlot % slots.length];
}

/**
 * 发射单颗粒子（Stage 1 形状分布 + Stage 2 初始速度/尺寸/颜色 + 绑定既有 SharedVfxPool 固定槽位）。
 */
export function spawnDeclarativeVfxParticle(ctx, originX, originY, originZ) {
  const { particles, capacity, activeRecipe, emitterDir, precomputedColorStops, scratchRgb, vfxPool, rng } = ctx;
  let slot = null;
  for (let i = 0; i < capacity; i += 1) {
    const idx = (ctx.cursorSlot + i) % capacity;
    if (!particles[idx].active) {
      slot = particles[idx];
      ctx.cursorSlot = (idx + 1) % capacity;
      break;
    }
  }
  if (!slot) {
    slot = particles[ctx.cursorSlot];
    ctx.cursorSlot = (ctx.cursorSlot + 1) % capacity;
  }

  const sp = activeRecipe.spawn;
  const init = activeRecipe.init;
  let ox = 0, oy = 0, oz = 0;
  let dx = emitterDir.x, dy = emitterDir.y, dz = emitterDir.z;
  const dLen = Math.hypot(dx, dy, dz) || 1;
  dx /= dLen; dy /= dLen; dz /= dLen;

  const u1 = rng(), u2 = rng(), u3 = rng();
  if (sp.shape === 'sphere') {
    const theta = u1 * Math.PI * 2;
    const cosPhi = 2 * u2 - 1;
    const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
    const r = sp.shapeRadius * Math.cbrt(u3);
    dx = sinPhi * Math.cos(theta);
    dy = cosPhi;
    dz = sinPhi * Math.sin(theta);
    ox = dx * r; oy = dy * r; oz = dz * r;
  } else if (sp.shape === 'cone') {
    const spread = ((sp.coneAngleDeg * Math.PI) / 180) * Math.sqrt(u1);
    const az = u2 * Math.PI * 2;
    const rx = Math.sin(spread) * Math.cos(az);
    const rz = Math.sin(spread) * Math.sin(az);
    const ry = Math.cos(spread);
    dx = dx * ry + rx;
    dy = dy * ry + (Math.abs(emitterDir.y) > 0.9 ? 0 : rx * 0.35);
    dz = dz * ry + rz;
    const n = Math.hypot(dx, dy, dz) || 1;
    dx /= n; dy /= n; dz /= n;
    ox = rx * sp.shapeRadius;
    oz = rz * sp.shapeRadius;
  } else if (sp.shape === 'box') {
    ox = (u1 * 2 - 1) * sp.boxExtents[0];
    oy = (u2 * 2 - 1) * sp.boxExtents[1];
    oz = (u3 * 2 - 1) * sp.boxExtents[2];
  }

  const life = init.lifetimeRange[0] + (init.lifetimeRange[1] - init.lifetimeRange[0]) * rng();
  const speed = init.speedRange[0] + (init.speedRange[1] - init.speedRange[0]) * rng();
  const size = init.sizeRange[0] + (init.sizeRange[1] - init.sizeRange[0]) * rng();
  const spin = init.spinRange[0] + (init.spinRange[1] - init.spinRange[0]) * rng();

  slot.active = true;
  slot.age = 0;
  slot.lifetime = Math.max(0.05, life);
  slot.px = originX + ox; slot.py = originY + oy; slot.pz = originZ + oz;
  slot.vx = dx * speed; slot.vy = dy * speed; slot.vz = dz * speed;
  slot.baseSize = size;
  slot.spin = spin;
  slot.angle = rng() * Math.PI * 2;
  slot.seed = rng() * 100;

  sampleVfxColorGradientRgbInto(precomputedColorStops, 0, scratchRgb);
  slot.r = scratchRgb[0]; slot.g = scratchRgb[1]; slot.b = scratchRgb[2];
  slot.currentSize = size * sampleVfxScalarCurve(activeRecipe.overLifetime.sizeCurve, 0);
  slot.alpha = clampVfxScalar(sampleVfxScalarCurve(activeRecipe.overLifetime.alphaCurve, 0), 0, 1);

  const targetSlots = resolveTargetPoolSlots(activeRecipe, vfxPool);
  const ps = slot.poolSlot && targetSlots.includes(slot.poolSlot) ? slot.poolSlot : acquirePoolSlot(targetSlots, ctx.cursorSlot);
  slot.poolSlot = ps;
  ps.active = true; ps.age = 0; ps.lifetime = slot.lifetime;
  ps.px = slot.px; ps.py = slot.py; ps.pz = slot.pz;
  ps.vx = slot.vx; ps.vy = slot.vy; ps.vz = slot.vz;
  ps.gravity = -activeRecipe.forces.gravity[1];
  ps.drag = activeRecipe.forces.drag;
  ps.scaleStart = slot.baseSize;
  ps.scaleEnd = slot.baseSize * 0.1;
  ps.currentScale = slot.currentSize;
  ps.opacityStart = 1;
  ps.currentOpacity = slot.alpha;
  ps.r = slot.r; ps.g = slot.g; ps.b = slot.b;
  ps.rotY = slot.angle;
  ctx.totalSpawned += 1;
}

/**
 * 推进全部活跃粒子（Stage 3 重力/风场/旋度/滚动场/阻尼 + Stage 4 生命周期曲线，零 GC 复用）。
 */
export function stepDeclarativeVfxParticles(ctx, dt, elapsedSec) {
  const { particles, capacity, activeRecipe, globalWind, interactiveFieldRef, precomputedColorStops, scratchRgb } = ctx;
  const forces = activeRecipe.forces;
  const gx = forces.gravity[0], gy = forces.gravity[1], gz = forces.gravity[2];
  const windMul = forces.useGlobalWind ? globalWind.strength * forces.windFactor : 0;
  const wx = globalWind.dirX * windMul, wy = globalWind.dirY * windMul, wz = globalWind.dirZ * windMul;
  const damp = Math.pow(forces.drag, dt * 60);
  const curl = forces.curlStrength;
  const useField = forces.useInteractiveField && interactiveFieldRef !== null;
  const fieldFactor = forces.interactiveFieldFactor;
  const sizeCurve = activeRecipe.overLifetime.sizeCurve;
  const alphaCurve = activeRecipe.overLifetime.alphaCurve;

  for (let i = 0; i < capacity; i += 1) {
    const p = particles[i];
    if (!p.active) continue;
    p.age += dt;
    if (p.age >= p.lifetime) {
      p.active = false;
      p.currentSize = 0;
      p.alpha = 0;
      if (p.poolSlot) { p.poolSlot.active = false; p.poolSlot.currentScale = 0; p.poolSlot.currentOpacity = 0; }
      continue;
    }

    const lifeT = clampVfxScalar(p.age / p.lifetime, 0, 1);
    let ax = gx + wx, ay = gy + wy, az = gz + wz;

    if (curl > 0) {
      ax += Math.sin(p.py * 2.1 + elapsedSec * 3.1 + p.seed) * curl;
      ay += Math.cos(p.pz * 2.3 + elapsedSec * 2.7 + p.seed) * curl * 0.5;
      az += Math.sin(p.px * 1.9 - elapsedSec * 2.9 + p.seed) * curl;
    }

    if (useField) {
      if (typeof interactiveFieldRef.sampleFieldWorld === 'function') {
        const sample = interactiveFieldRef.sampleFieldWorld(p.px, p.pz);
        if (sample) {
          const amp = sanitizeVfxFinite(sample.value ?? sample.density ?? sample.height, 0);
          ax += sanitizeVfxFinite(sample.vx ?? sample.dirX, amp * 0.5) * fieldFactor * 4.0;
          az += sanitizeVfxFinite(sample.vz ?? sample.dirZ, amp * 0.5) * fieldFactor * 4.0;
        }
      } else if (typeof interactiveFieldRef.sampleGrassBend === 'function') {
        const bend = interactiveFieldRef.sampleGrassBend(p.px, p.pz);
        ax += sanitizeVfxFinite(bend?.bendX, 0) * fieldFactor * 5.0;
        az += sanitizeVfxFinite(bend?.bendZ, 0) * fieldFactor * 5.0;
      } else if (typeof interactiveFieldRef.sampleWave === 'function') {
        const wv = interactiveFieldRef.sampleWave(p.px, p.pz);
        ax += sanitizeVfxFinite(wv?.nx ?? wv?.gradX, 0) * fieldFactor * 4.0;
        az += sanitizeVfxFinite(wv?.nz ?? wv?.gradZ, 0) * fieldFactor * 4.0;
      } else if (typeof interactiveFieldRef.sampleFogDensity === 'function') {
        ax += (1.0 - sanitizeVfxFinite(interactiveFieldRef.sampleFogDensity(p.px, p.pz), 1.0)) * fieldFactor * 4.0;
      }
    }

    p.vx = (p.vx + ax * dt) * damp;
    p.vy = (p.vy + ay * dt) * damp;
    p.vz = (p.vz + az * dt) * damp;
    p.px += p.vx * dt; p.py += p.vy * dt; p.pz += p.vz * dt;
    p.angle += p.spin * dt;

    p.currentSize = Math.max(0, p.baseSize * sampleVfxScalarCurve(sizeCurve, lifeT));
    p.alpha = clampVfxScalar(sampleVfxScalarCurve(alphaCurve, lifeT), 0, 1);
    sampleVfxColorGradientRgbInto(precomputedColorStops, lifeT, scratchRgb);
    p.r = scratchRgb[0]; p.g = scratchRgb[1]; p.b = scratchRgb[2];

    if (p.poolSlot) {
      const ps = p.poolSlot;
      ps.active = true; ps.age = p.age;
      ps.px = p.px; ps.py = p.py; ps.pz = p.pz;
      ps.vx = p.vx; ps.vy = p.vy; ps.vz = p.vz;
      ps.currentScale = p.currentSize; ps.currentOpacity = p.alpha;
      ps.r = p.r; ps.g = p.g; ps.b = p.b; ps.rotY = p.angle;
    }
  }
}
