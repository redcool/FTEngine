// WastelandVfxRecipes.js — 废土标准 8 大弹种/跳弹/上下车光柱/部位击破/黑烟/斩击/水花纯配方发射单元（SPEC-ENG-KISS-001，零 Three.js/DOM）。

import {
  VFX_AMMO_TYPES,
  VFX_RING_KINDS,
  clampScalar,
  normalizeVec3Into,
  randomSphereDirInto,
  sanitizeFinite,
} from './VfxPoolSlotsAndStepper.js';

/**
 * 0 伤冷铁跳弹（严禁火球/冲击环，使用 deflectDebrisPool NormalBlending 与有效命中零混淆）。
 */
export function emitDeflectZeroDamageRecipe(emitter, { position = { x: 0, y: 1, z: 0 }, normal = { x: 0, y: 0.4, z: 1 } } = {}) {
  const { rng, scaleParticleCount, clampTraumaHint, spawnDeflectDebris, vecScratchA, vecScratchB } = emitter;
  const n = normalizeVec3Into(normal, 0, 1, 0, vecScratchA);
  const count = scaleParticleCount(12);
  for (let i = 0; i < count; i += 1) {
    const rand = randomSphereDirInto(rng, vecScratchB);
    const speed = 6.0 + rng() * 3.0;
    const colorHex = rng() < 0.2 ? 0xfde68a : rng() < 0.65 ? 0xe2e8f0 : 0x94a3b8;
    spawnDeflectDebris({
      x: position.x, y: position.y, z: position.z,
      vx: (n.x * 0.72 + rand.x * 0.58) * speed,
      vy: (n.y * 0.72 + Math.abs(rand.y) * 0.52) * speed,
      vz: (n.z * 0.72 + rand.z * 0.58) * speed,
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
export function emitAmmoHitRecipe(
  emitter,
  { ammoType = VFX_AMMO_TYPES.STD, origin = { x: 0, y: 1.4, z: 0 }, target = { x: 0, y: 1.4, z: 8 }, isWeakHit = false } = {}
) {
  const { rng, scaleParticleCount, clampTraumaHint, spawnSpark, spawnSmokePuff, spawnBeam, spawnRingOrPillar, vecScratchA, vecScratchB } = emitter;
  const type = String(ammoType || 'STD').toUpperCase();
  vecScratchA.x = target.x - origin.x;
  vecScratchA.y = target.y - origin.y;
  vecScratchA.z = target.z - origin.z;
  const dir = normalizeVec3Into(vecScratchA, 0, 1, 0, vecScratchA);

  if (type === VFX_AMMO_TYPES.AP) {
    spawnBeam({ origin, target, radius: 0.03, colorHex: 0xfffbeb, lifetime: 0.26 });
    const frontCount = scaleParticleCount(8);
    const backCount = scaleParticleCount(10);
    for (let i = 0; i < frontCount; i += 1) {
      const rd = randomSphereDirInto(rng, vecScratchB);
      const spd = 7 + rng() * 5;
      spawnSpark({
        x: target.x, y: target.y, z: target.z,
        vx: (-dir.x * 0.6 + rd.x * 0.7) * spd, vy: (-dir.y * 0.6 + rd.y * 0.7) * spd, vz: (-dir.z * 0.6 + rd.z * 0.7) * spd,
        gravity: 10, lifetime: 0.3, colorHex: 0xf59e0b,
      });
    }
    for (let i = 0; i < backCount; i += 1) {
      const rd = randomSphereDirInto(rng, vecScratchB);
      const spd = 10 + rng() * 4;
      spawnSpark({
        x: target.x, y: target.y, z: target.z,
        vx: (dir.x * 0.85 + rd.x * 0.3) * spd, vy: (dir.y * 0.85 + rd.y * 0.3) * spd, vz: (dir.z * 0.85 + rd.z * 0.3) * spd,
        gravity: 8, lifetime: 0.34, colorHex: 0xfde68a,
      });
    }
    spawnRingOrPillar({ kind: VFX_RING_KINDS.SHOCK_RING, position: target, radiusStart: 0.2, radiusEnd: 1.4, colorHex: 0xf59e0b, lifetime: 0.3 });
    return { traumaHint: clampTraumaHint(0.34), hitStopMs: isWeakHit ? 35 : 0 };
  }

  if (type === VFX_AMMO_TYPES.HE) {
    spawnBeam({ origin, target, radius: 0.08, colorHex: 0xf97316, lifetime: 0.22 });
    const sparkCount = scaleParticleCount(24);
    for (let i = 0; i < sparkCount; i += 1) {
      const rd = randomSphereDirInto(rng, vecScratchB);
      const spd = 6 + rng() * 4;
      spawnSpark({
        x: target.x, y: target.y, z: target.z,
        vx: rd.x * spd, vy: Math.abs(rd.y) * spd + 1.5, vz: rd.z * spd,
        gravity: 14, lifetime: 0.42 + rng() * 0.14, colorHex: rng() < 0.45 ? 0xfef08a : 0xf97316,
      });
    }
    const smokeCount = scaleParticleCount(8);
    for (let i = 0; i < smokeCount; i += 1) {
      const rd = randomSphereDirInto(rng, vecScratchB);
      spawnSmokePuff({
        x: target.x + rd.x * 0.5, y: target.y + 0.2, z: target.z + rd.z * 0.5,
        vx: rd.x * 1.4, vy: 1.6 + rng() * 0.8, vz: rd.z * 1.4,
        lifetime: 0.65 + rng() * 0.2, colorHex: 0x32353a,
      });
    }
    spawnRingOrPillar({ kind: VFX_RING_KINDS.SHOCK_RING, position: target, radiusStart: 0.3, radiusEnd: 2.8, colorHex: 0xf97316, lifetime: 0.45 });
    return { traumaHint: clampTraumaHint(0.48), hitStopMs: 40 };
  }

  if (type === VFX_AMMO_TYPES.EMP) {
    spawnBeam({ origin, target, radius: 0.04, colorHex: 0x38bdf8, lifetime: 0.32 });
    const arcSparks = scaleParticleCount(14);
    for (let i = 0; i < arcSparks; i += 1) {
      const rd = randomSphereDirInto(rng, vecScratchB);
      const spd = 4 + rng() * 4;
      spawnSpark({
        x: target.x, y: target.y, z: target.z,
        vx: rd.x * spd, vy: rd.y * spd, vz: rd.z * spd,
        gravity: 2, lifetime: 0.36, colorHex: rng() < 0.5 ? 0xe0f2fe : 0x38bdf8,
      });
    }
    spawnRingOrPillar({ kind: VFX_RING_KINDS.SHOCK_RING, position: target, radiusStart: 0.4, radiusEnd: 2.4, colorHex: 0x22d3ee, lifetime: 0.42 });
    return { traumaHint: clampTraumaHint(0.3), hitStopMs: 25 };
  }

  if (type === VFX_AMMO_TYPES.HEAT) {
    spawnBeam({ origin, target, radius: 0.035, colorHex: 0xfff7ed, lifetime: 0.28 });
    spawnBeam({ origin, target, radius: 0.11, colorHex: 0xef4444, lifetime: 0.34, opacityStart: 0.65 });
    const dropCount = scaleParticleCount(18);
    for (let i = 0; i < dropCount; i += 1) {
      const rd = randomSphereDirInto(rng, vecScratchB);
      const spd = 5 + rng() * 5;
      spawnSpark({
        x: target.x, y: target.y, z: target.z,
        vx: rd.x * spd, vy: Math.abs(rd.y) * spd + 1.0, vz: rd.z * spd,
        gravity: 19, lifetime: 0.44, colorHex: rng() < 0.5 ? 0xfff7ed : 0xef4444,
      });
    }
    const mistCount = scaleParticleCount(5);
    for (let i = 0; i < mistCount; i += 1) {
      const rd = randomSphereDirInto(rng, vecScratchB);
      spawnSmokePuff({
        x: target.x, y: target.y, z: target.z,
        vx: rd.x * 1.2, vy: 1.0 + rng() * 0.6, vz: rd.z * 1.2,
        lifetime: 0.55, colorHex: 0x84cc16,
      });
    }
    return { traumaHint: clampTraumaHint(0.45), hitStopMs: 45 };
  }

  spawnBeam({ origin, target, radius: 0.045, colorHex: 0xfff7d6, lifetime: 0.22 });
  const stdCount = scaleParticleCount(10);
  for (let i = 0; i < stdCount; i += 1) {
    const rd = randomSphereDirInto(rng, vecScratchB);
    const spd = 4 + rng() * 2;
    spawnSpark({
      x: target.x, y: target.y, z: target.z,
      vx: rd.x * spd, vy: Math.abs(rd.y) * spd, vz: rd.z * spd,
      gravity: 12, lifetime: 0.24, colorHex: 0xf59e0b,
    });
  }
  return { traumaHint: clampTraumaHint(0.22), hitStopMs: 0 };
}

export function emitMechDeployPillarRecipe(emitter, { position = { x: 0, y: 0, z: 0 }, isMount = true } = {}) {
  const { rng, scaleParticleCount, clampTraumaHint, spawnSpark, spawnSmokePuff, spawnRingOrPillar } = emitter;
  const mainColor = isMount ? 0xf59e0b : 0x38bdf8;
  const coreColor = isMount ? 0xfef3c7 : 0xe0f2fe;
  spawnRingOrPillar({ kind: VFX_RING_KINDS.DEPLOY_PILLAR, position, radiusStart: 1.15, radiusEnd: 1.65, height: 4.6, colorHex: mainColor, lifetime: 0.58 });
  spawnRingOrPillar({ kind: VFX_RING_KINDS.SHOCK_RING, position, radiusStart: 0.8, radiusEnd: 2.6, colorHex: coreColor, lifetime: 0.45 });
  const steamCount = scaleParticleCount(12);
  for (let i = 0; i < steamCount; i += 1) {
    const ang = (i / steamCount) * Math.PI * 2;
    spawnSmokePuff({
      x: position.x + Math.cos(ang) * 0.7, y: position.y + 0.3, z: position.z + Math.sin(ang) * 0.7,
      vx: Math.cos(ang) * 3.5, vy: 0.4, vz: Math.sin(ang) * 3.5,
      lifetime: 0.55, colorHex: 0xcbd5e1,
    });
  }
  const moteCount = scaleParticleCount(14);
  for (let i = 0; i < moteCount; i += 1) {
    const ang = rng() * Math.PI * 2;
    const rad = 0.6 + rng() * 0.8;
    spawnSpark({
      x: position.x + Math.cos(ang) * rad, y: position.y + rng() * 0.5, z: position.z + Math.sin(ang) * rad,
      vx: 0, vy: 3.5 + rng() * 2.5, vz: 0,
      gravity: -1.5, lifetime: 0.55, colorHex: coreColor,
    });
  }
  return { traumaHint: clampTraumaHint(0.28), hitStopMs: 0 };
}

export function emitPartBreakBurstRecipe(emitter, { position = { x: 0, y: 1.5, z: 0 } } = {}) {
  const { rng, scaleParticleCount, clampTraumaHint, spawnSpark, spawnDeflectDebris, spawnRingOrPillar, vecScratchB } = emitter;
  const sparkCount = scaleParticleCount(24);
  for (let i = 0; i < sparkCount; i += 1) {
    const rd = randomSphereDirInto(rng, vecScratchB);
    const spd = 6 + rng() * 6;
    spawnSpark({
      x: position.x, y: position.y, z: position.z,
      vx: rd.x * spd, vy: Math.abs(rd.y) * spd + 1.2, vz: rd.z * spd,
      gravity: 14, lifetime: 0.48, colorHex: rng() < 0.4 ? 0xffffff : 0xf97316,
    });
  }
  const debrisCount = scaleParticleCount(6);
  for (let i = 0; i < debrisCount; i += 1) {
    const rd = randomSphereDirInto(rng, vecScratchB);
    spawnDeflectDebris({
      x: position.x, y: position.y, z: position.z,
      vx: rd.x * 5, vy: 3 + rng() * 3, vz: rd.z * 5,
      gravity: 16, lifetime: 0.52, scaleStart: 1.2, scaleEnd: 0.6, colorHex: 0x2c3239,
    });
  }
  spawnRingOrPillar({ kind: VFX_RING_KINDS.SHOCK_RING, position, radiusStart: 0.3, radiusEnd: 2.2, colorHex: 0xf97316, lifetime: 0.4 });
  return { traumaHint: clampTraumaHint(0.42), hitStopMs: 45 };
}

export function emitDamageSmokeRecipe(emitter, { position = { x: 0, y: 1.5, z: 0 }, anchorKey = 'part_default' } = {}) {
  const { rng, spawnSmokePuff } = emitter;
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

export function emitOverworldPreemptiveShotRecipe(emitter, { origin, target, isMech = false } = {}) {
  const { rng, scaleParticleCount, clampTraumaHint, spawnSpark, spawnBeam, spawnRingOrPillar, vecScratchB } = emitter;
  const beamColor = isMech ? 0x38bdf8 : 0xf59e0b;
  const sparkColor = isMech ? 0xe0f2fe : 0xfff3c4;
  spawnBeam({ origin, target, radius: isMech ? 0.075 : 0.045, colorHex: beamColor, lifetime: 0.22 });
  const count = scaleParticleCount(16);
  for (let i = 0; i < count; i += 1) {
    const rd = randomSphereDirInto(rng, vecScratchB);
    const spd = 5 + rng() * 5;
    spawnSpark({
      x: target.x, y: target.y, z: target.z,
      vx: rd.x * spd, vy: Math.abs(rd.y) * spd, vz: rd.z * spd,
      gravity: 13, lifetime: 0.34, colorHex: sparkColor,
    });
  }
  spawnRingOrPillar({ kind: VFX_RING_KINDS.SHOCK_RING, position: target, radiusStart: 0.25, radiusEnd: 1.9, colorHex: beamColor, lifetime: 0.32 });
  return { traumaHint: clampTraumaHint(0.36), hitStopMs: 0 };
}

export function emitSlashArcRecipe(emitter, { position, direction = { x: 0, y: 0, z: 1 }, isRedBlade = false } = {}) {
  const { clampTraumaHint, spawnRingOrPillar } = emitter;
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

export function emitWaterSplashRecipe(
  emitter,
  {
    position = { x: 0, y: 0, z: 0 },
    velocity = { x: 0, y: 0, z: 0 },
    dropletCount = 6,
    intensity = 1.0,
    includeMist = false,
    dropletColorHex = 0xdff4ff,
    mistColorHex = 0xe8f6ff,
    anchorKey = 'water_splash',
  } = {}
) {
  const { rng, isReducedMotion, spawnSpark, spawnSmokePuff } = emitter;
  const px = sanitizeFinite(position.x, 0);
  const py = sanitizeFinite(position.y, 0);
  const pz = sanitizeFinite(position.z, 0);
  const vxBase = sanitizeFinite(velocity.x, 0);
  const vzBase = sanitizeFinite(velocity.z, 0);
  const clampedIntensity = clampScalar(sanitizeFinite(intensity, 1.0), 0.25, 2.5);
  const rawCount = Math.max(0, Math.floor(sanitizeFinite(dropletCount, 6)));
  if (rawCount <= 0) return { dropletsEmitted: 0, mistEmitted: 0, totalEmitted: 0 };

  const reduced = isReducedMotion();
  const targetDroplets = reduced ? clampScalar(rawCount, 4, 6) : clampScalar(rawCount, 4, 12);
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
  if (includeMist && !reduced) {
    const mistSlot = spawnSmokePuff({
      x: px, y: py + 0.08, z: pz,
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
  return { dropletsEmitted, mistEmitted, totalEmitted: dropletsEmitted + mistEmitted };
}
