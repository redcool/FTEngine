// FtBallisticsAndMissilePhysics.js — 引擎级扁平 SoA 通用弹道与制导导弹物理系统（重力/风阻/PN 比例导引/近炸/CCD 跳弹/爆炸与水面桥 · 0 DOM/Three · <=305L）。

import { sweepProjectileRayCcd } from '@ft/common/physics-core/ContinuousCollisionSweeper.js';

export const FT_BALLISTICS_STATS_SCHEMA = 'ft.physics.ballistics-stats/v1';
export const FT_BALLISTICS_MODES = Object.freeze({ BALLISTIC: 'ballistic', GUIDED_MISSILE: 'guided_missile' });

const MODE_BALLISTIC = 0, MODE_MISSILE = 1;
const finiteOr = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function segmentPointClosestDistSq(ax, ay, az, bx, by, bz, px, py, pz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const lenSq = abx * abx + aby * aby + abz * abz;
  const t = lenSq > 1e-10 ? clamp(((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / lenSq, 0, 1) : 0;
  const cx = ax + abx * t - px, cy = ay + aby * t - py, cz = az + abz * t - pz;
  return { distSq: cx * cx + cy * cy + cz * cz, t };
}

/** 创建引擎级通用弹道与制导导弹物理池（SoA 扁平数组，支持 >=128 并发，热路径 0 GC，支持 ±100m 原点漂移）。 */
export function createFtBallisticsAndMissileSystem({
  capacity = 128, gravity = [0, -9.81, 0], wind = [0, 0, 0],
  physicsWorld = null, forceFieldSystem = null, waterSampler = null, waterSurfaceY = null,
  onImpact = null, onDetonate = null, onRicochet = null, onWaterSplash = null, onAudioEvent = null, onDecalEvent = null,
} = {}) {
  const maxSlots = clamp(Math.trunc(finiteOr(capacity, 128)), 16, 2048);
  const grav = [finiteOr(gravity?.[0], 0), finiteOr(gravity?.[1], -9.81), finiteOr(gravity?.[2], 0)];
  const envWind = [finiteOr(wind?.[0], 0), finiteOr(wind?.[1], 0), finiteOr(wind?.[2], 0)];

  // 扁平 SoA 固定对象池（步进热路径零对象分配）
  const active = new Uint8Array(maxSlots), modeArr = new Uint8Array(maxSlots), ids = new Int32Array(maxSlots);
  const pos = new Float32Array(maxSlots * 3), vel = new Float32Array(maxSlots * 3);
  const dragCoeff = new Float32Array(maxSlots), ageSec = new Float32Array(maxSlots), maxLifeSec = new Float32Array(maxSlots);
  const navConst = new Float32Array(maxSlots), maxLatAccel = new Float32Array(maxSlots), maxTurnRate = new Float32Array(maxSlots);
  const thrustAccel = new Float32Array(maxSlots), maxSpeed = new Float32Array(maxSlots), fuelSec = new Float32Array(maxSlots);
  const proxRadius = new Float32Array(maxSlots), armingSec = new Float32Array(maxSlots);
  const blastRadius = new Float32Array(maxSlots), blastStrength = new Float32Array(maxSlots), blastDuration = new Float32Array(maxSlots);
  const ricochetDeg = new Float32Array(maxSlots), ricochetKeep = new Float32Array(maxSlots);
  const ricochetsLeft = new Uint8Array(maxSlots), explosiveFlag = new Uint8Array(maxSlots), waterHitFlag = new Uint8Array(maxSlots);
  const targetMeta = new Array(maxSlots).fill(null);

  const scratchOrigin = { x: 0, y: 0, z: 0 }, scratchVel = { x: 0, y: 0, z: 0 };
  const scratchTargetPos = { x: 0, y: 0, z: 0 }, scratchTargetVel = { x: 0, y: 0, z: 0 };
  const scratchShift = [0, 0, 0], scratchPos3 = [0, 0, 0], scratchVel3 = [0, 0, 0];

  let nextProjectileId = 1, activeCount = 0, ballisticActiveCount = 0, missileActiveCount = 0;
  let totalSpawned = 0, totalImpacts = 0, totalDetonations = 0, totalProximityFuses = 0;
  let totalRicochets = 0, totalWaterSplashes = 0, totalBlastFieldsTriggered = 0, disposed = false;

  const findFreeSlot = () => { for (let i = 0; i < maxSlots; i += 1) { if (active[i] === 0) return i; } return -1; };

  function releaseSlot(slot) {
    if (active[slot] === 0) return;
    active[slot] = 0; activeCount -= 1;
    if (modeArr[slot] === MODE_MISSILE) missileActiveCount -= 1; else ballisticActiveCount -= 1;
    targetMeta[slot] = null;
  }

  function spawnProjectile({
    mode = FT_BALLISTICS_MODES.BALLISTIC, position = [0, 1, 0], velocity = [0, 0, -50],
    drag = 0.002, maxLifetimeSec = 8.0, navigationConstant = 4.0, maxLateralAccel = 120.0,
    maxTurnRateRadPerSec = 4.5, thrust = 35.0, maxSpeedMps = 180.0, fuelSeconds = 4.0,
    proximityFuseRadius = 0, armingSeconds = 0.06, explosive = mode === FT_BALLISTICS_MODES.GUIDED_MISSILE,
    blastRadiusMeters = 8.0, blastStrengthValue = 50.0, blastDurationSec = 0.25,
    ricochetThresholdDeg = 70, ricochetSpeedRetention = 0.65,
    maxRicochets = mode === FT_BALLISTICS_MODES.GUIDED_MISSILE ? 0 : 1, target = null, userData = null,
  } = {}) {
    if (disposed) return -1;
    const slot = findFreeSlot();
    if (slot < 0) return -1;
    const isMissile = mode === FT_BALLISTICS_MODES.GUIDED_MISSILE;
    const id = nextProjectileId++, o = slot * 3;
    active[slot] = 1; modeArr[slot] = isMissile ? MODE_MISSILE : MODE_BALLISTIC; ids[slot] = id;
    pos[o] = finiteOr(position?.[0] ?? position?.x, 0); pos[o + 1] = finiteOr(position?.[1] ?? position?.y, 0); pos[o + 2] = finiteOr(position?.[2] ?? position?.z, 0);
    vel[o] = finiteOr(velocity?.[0] ?? velocity?.x, 0); vel[o + 1] = finiteOr(velocity?.[1] ?? velocity?.y, 0); vel[o + 2] = finiteOr(velocity?.[2] ?? velocity?.z, 0);
    dragCoeff[slot] = Math.max(0, finiteOr(drag, 0.002)); ageSec[slot] = 0; maxLifeSec[slot] = Math.max(0.05, finiteOr(maxLifetimeSec, 8.0));
    navConst[slot] = clamp(finiteOr(navigationConstant, 4.0), 3.0, 5.0);
    maxLatAccel[slot] = Math.max(5, finiteOr(maxLateralAccel, 120.0)); maxTurnRate[slot] = Math.max(0.2, finiteOr(maxTurnRateRadPerSec, 4.5));
    thrustAccel[slot] = Math.max(0, finiteOr(thrust, 35.0)); maxSpeed[slot] = Math.max(10, finiteOr(maxSpeedMps, 180.0));
    fuelSec[slot] = Math.max(0, finiteOr(fuelSeconds, 4.0));
    proxRadius[slot] = Math.max(0, finiteOr(proximityFuseRadius, isMissile ? 2.2 : 0)); armingSec[slot] = Math.max(0, finiteOr(armingSeconds, 0.06));
    explosiveFlag[slot] = explosive ? 1 : 0; blastRadius[slot] = Math.max(0.5, finiteOr(blastRadiusMeters, 8.0));
    blastStrength[slot] = finiteOr(blastStrengthValue, 50.0); blastDuration[slot] = Math.max(0.05, finiteOr(blastDurationSec, 0.25));
    ricochetDeg[slot] = clamp(finiteOr(ricochetThresholdDeg, 70), 35, 89); ricochetKeep[slot] = clamp(finiteOr(ricochetSpeedRetention, 0.65), 0.1, 0.98);
    ricochetsLeft[slot] = clamp(Math.trunc(finiteOr(maxRicochets, isMissile ? 0 : 1)), 0, 8);
    waterHitFlag[slot] = 0; targetMeta[slot] = { target, userData };
    activeCount += 1; totalSpawned += 1;
    if (isMissile) missileActiveCount += 1; else ballisticActiveCount += 1;
    return id;
  }

  function resolveTarget(meta) {
    const t = typeof meta?.target === 'function' ? meta.target() : meta?.target;
    if (!t) return false;
    const p = t.position || t.pos || t, v = t.velocity || t.vel;
    scratchTargetPos.x = finiteOr(p?.[0] ?? p?.x, 0); scratchTargetPos.y = finiteOr(p?.[1] ?? p?.y, 0); scratchTargetPos.z = finiteOr(p?.[2] ?? p?.z, 0);
    scratchTargetVel.x = finiteOr(v?.[0] ?? v?.x, 0); scratchTargetVel.y = finiteOr(v?.[1] ?? v?.y, 0); scratchTargetVel.z = finiteOr(v?.[2] ?? v?.z, 0);
    return true;
  }

  function emitDetonationOrImpact(slot, reason, px, py, pz, nx, ny, nz, targetId, materialId, speed) {
    const id = ids[slot], isExplosive = explosiveFlag[slot] === 1;
    const evPos = [px, py, pz], evNorm = [nx, ny, nz];
    totalImpacts += 1;
    onImpact?.({ projectileId: id, mode: modeArr[slot] === MODE_MISSILE ? FT_BALLISTICS_MODES.GUIDED_MISSILE : FT_BALLISTICS_MODES.BALLISTIC, reason, targetId, materialId, speed, position: evPos, normal: evNorm, userData: targetMeta[slot]?.userData || null });
    onDecalEvent?.({ type: isExplosive ? 'scorch_decal' : 'impact_decal', projectileId: id, position: evPos, normal: evNorm, radius: isExplosive ? blastRadius[slot] * 0.45 : 0.25, materialId });
    onAudioEvent?.({ type: isExplosive ? 'explosion' : 'impact', projectileId: id, position: evPos, impulse: isExplosive ? Math.abs(blastStrength[slot]) : speed * 0.5, speed, materialId });
    if (isExplosive) {
      totalDetonations += 1;
      if (reason === 'proximity_fuse') totalProximityFuses += 1;
      if (forceFieldSystem && typeof forceFieldSystem.triggerRadialBlast === 'function') {
        forceFieldSystem.triggerRadialBlast({ id: `ballistic_blast_${id}`, position: evPos, radius: blastRadius[slot], strength: blastStrength[slot], durationSeconds: blastDuration[slot] });
        totalBlastFieldsTriggered += 1;
      }
      onDetonate?.({ projectileId: id, reason, targetId, position: evPos, blastRadius: blastRadius[slot], blastStrength: blastStrength[slot] });
    }
    releaseSlot(slot);
  }

  function applyMissileGuidance(slot, o, dt) {
    const vx = vel[o], vy = vel[o + 1], vz = vel[o + 2], speed = Math.hypot(vx, vy, vz);
    if (speed < 1e-4) return;
    let ax = 0, ay = 0, az = 0;

    // 推进剂燃料续航与燃尽后无动力弹道滑翔
    if (fuelSec[slot] > 0) {
      fuelSec[slot] = Math.max(0, fuelSec[slot] - dt);
      if (speed < maxSpeed[slot]) { const invS = 1 / speed; ax += vx * invS * thrustAccel[slot]; ay += vy * invS * thrustAccel[slot]; az += vz * invS * thrustAccel[slot]; }
    }

    // 真实 3D 比例导引（PN: a_cmd = N * Vc * (omega x u_los)，受最大过载与角速率硬限制）
    if (resolveTarget(targetMeta[slot])) {
      const rx = scratchTargetPos.x - pos[o], ry = scratchTargetPos.y - pos[o + 1], rz = scratchTargetPos.z - pos[o + 2];
      const rSq = rx * rx + ry * ry + rz * rz, dist = Math.sqrt(Math.max(1e-6, rSq));
      const ulx = rx / dist, uly = ry / dist, ulz = rz / dist;
      const rvx = scratchTargetVel.x - vx, rvy = scratchTargetVel.y - vy, rvz = scratchTargetVel.z - vz;
      const invRsq = 1 / Math.max(1e-4, rSq);
      const ox = (ry * rvz - rz * rvy) * invRsq, oy = (rz * rvx - rx * rvz) * invRsq, oz = (rx * rvy - ry * rvx) * invRsq;
      const closingSpeed = Math.max(speed * 0.5, -(rx * rvx + ry * rvy + rz * rvz) / dist);
      let lax = navConst[slot] * closingSpeed * (oy * ulz - oz * uly);
      let lay = navConst[slot] * closingSpeed * (oz * ulx - ox * ulz);
      let laz = navConst[slot] * closingSpeed * (ox * uly - oy * ulx);

      const uvx = vx / speed, uvy = vy / speed, uvz = vz / speed;
      const alignDot = uvx * ulx + uvy * uly + uvz * ulz;
      if (alignDot < 0.85) {
        const px = ulx - uvx * alignDot, py = uly - uvy * alignDot, pz = ulz - uvz * alignDot;
        const pLen = Math.hypot(px, py, pz);
        if (pLen > 1e-4) {
          const boost = maxLatAccel[slot] * (1 - alignDot);
          lax += (px / pLen) * boost; lay += (py / pLen) * boost; laz += (pz / pLen) * boost;
        }
      }
      const maxAccel = Math.min(maxLatAccel[slot], maxTurnRate[slot] * speed), lMag = Math.hypot(lax, lay, laz);
      if (lMag > maxAccel && lMag > 1e-6) { const s = maxAccel / lMag; lax *= s; lay *= s; laz *= s; }
      ax += lax; ay += lay; az += laz;
    }

    vel[o] += ax * dt; vel[o + 1] += ay * dt; vel[o + 2] += az * dt;
    const nextSpeed = Math.hypot(vel[o], vel[o + 1], vel[o + 2]);
    if (nextSpeed > maxSpeed[slot]) { const cap = maxSpeed[slot] / nextSpeed; vel[o] *= cap; vel[o + 1] *= cap; vel[o + 2] *= cap; }
  }

  function step(deltaSeconds = 1 / 60, { targets = null, forceField = forceFieldSystem } = {}) {
    if (disposed || activeCount === 0) return { activeCount, steppedCount: 0 };
    const dt = clamp(finiteOr(deltaSeconds, 1 / 60), 1e-4, 0.1);
    let steppedCount = 0;

    for (let slot = 0; slot < maxSlots; slot += 1) {
      if (active[slot] === 0) continue;
      steppedCount += 1; ageSec[slot] += dt;
      if (ageSec[slot] >= maxLifeSec[slot]) { releaseSlot(slot); continue; }

      const o = slot * 3, px0 = pos[o], py0 = pos[o + 1], pz0 = pos[o + 2];
      const rvx = vel[o] - envWind[0], rvy = vel[o + 1] - envWind[1], rvz = vel[o + 2] - envWind[2];
      const dragFactor = dragCoeff[slot] * Math.hypot(rvx, rvy, rvz);
      let ax = grav[0] - rvx * dragFactor, ay = grav[1] - rvy * dragFactor, az = grav[2] - rvz * dragFactor;
      if (forceField && typeof forceField.sampleAccelerationAt === 'function') {
        scratchPos3[0] = px0; scratchPos3[1] = py0; scratchPos3[2] = pz0;
        scratchVel3[0] = vel[o]; scratchVel3[1] = vel[o + 1]; scratchVel3[2] = vel[o + 2];
        const fa = forceField.sampleAccelerationAt(scratchPos3, scratchVel3);
        ax += finiteOr(fa.x, 0); ay += finiteOr(fa.y, 0); az += finiteOr(fa.z, 0);
      }
      vel[o] += ax * dt; vel[o + 1] += ay * dt; vel[o + 2] += az * dt;
      if (modeArr[slot] === MODE_MISSILE) applyMissileGuidance(slot, o, dt);

      const speed = Math.hypot(vel[o], vel[o + 1], vel[o + 2]);
      const px1 = px0 + vel[o] * dt, py1 = py0 + vel[o + 1] * dt, pz1 = pz0 + vel[o + 2] * dt;

      // 连续线段近炸引信检测（高速不穿隧漏爆）
      if (proxRadius[slot] > 0 && ageSec[slot] >= armingSec[slot] && resolveTarget(targetMeta[slot])) {
        const { distSq, t } = segmentPointClosestDistSq(px0, py0, pz0, px1, py1, pz1, scratchTargetPos.x, scratchTargetPos.y, scratchTargetPos.z);
        if (distSq <= proxRadius[slot] * proxRadius[slot]) {
          emitDetonationOrImpact(slot, 'proximity_fuse', px0 + (px1 - px0) * t, py0 + (py1 - py0) * t, pz0 + (pz1 - pz0) * t, 0, 1, 0, 'guided_target', 'air', speed);
          continue;
        }
      }

      // 高速 CCD 连续扫掠与跳弹角度判定
      scratchOrigin.x = px0; scratchOrigin.y = py0; scratchOrigin.z = pz0;
      scratchVel.x = vel[o]; scratchVel.y = vel[o + 1]; scratchVel.z = vel[o + 2];
      const hit = (Array.isArray(targets) && targets.length > 0)
        ? sweepProjectileRayCcd(scratchOrigin, scratchVel, dt, targets, { ricochetThresholdDeg: ricochetDeg[slot] })
        : (physicsWorld && typeof physicsWorld.sweepProjectile === 'function' ? physicsWorld.sweepProjectile(scratchOrigin, scratchVel, dt, { ricochetThresholdDeg: ricochetDeg[slot] }) : null);
      if (hit && hit.hit) {
        const hp = hit.point || hit.hitPoint, hn = hit.normal || hit.hitNormal || { x: 0, y: 1, z: 0 };
        if (hit.isRicochet && ricochetsLeft[slot] > 0 && explosiveFlag[slot] === 0) {
          ricochetsLeft[slot] -= 1; totalRicochets += 1;
          const rDir = hit.ricochetDirection || hit.reflectedDirection, nextSpd = speed * ricochetKeep[slot];
          pos[o] = hp.x + hn.x * 0.02; pos[o + 1] = hp.y + hn.y * 0.02; pos[o + 2] = hp.z + hn.z * 0.02;
          vel[o] = rDir.x * nextSpd; vel[o + 1] = rDir.y * nextSpd; vel[o + 2] = rDir.z * nextSpd;
          onRicochet?.({ projectileId: ids[slot], targetId: hit.targetId, position: [hp.x, hp.y, hp.z], normal: [hn.x, hn.y, hn.z], incidenceAngleDeg: hit.incidenceAngleDeg, speed: nextSpd });
          onAudioEvent?.({ type: 'ricochet', projectileId: ids[slot], position: [hp.x, hp.y, hp.z], impulse: speed * 0.25, speed, materialId: hit.target?.materialId || 'metal' });
          continue;
        }
        emitDetonationOrImpact(slot, 'direct_hit', hp.x, hp.y, hp.z, hn.x, hn.y, hn.z, hit.targetId || null, hit.target?.materialId || 'concrete', speed);
        continue;
      }

      // 水面穿越检测与飞溅回调（对接 FTWater 2.2）
      if (waterHitFlag[slot] === 0 && (typeof waterSampler === 'function' || Number.isFinite(Number(waterSurfaceY)))) {
        const sampled = typeof waterSampler === 'function' ? waterSampler(px1, pz1) : Number(waterSurfaceY);
        const wY = typeof sampled === 'object' && sampled !== null ? finiteOr(sampled.height, NaN) : finiteOr(sampled, NaN);
        if (Number.isFinite(wY) && py0 >= wY && py1 <= wY) {
          const frac = Math.abs(py0 - py1) > 1e-6 ? clamp((py0 - wY) / (py0 - py1), 0, 1) : 0;
          waterHitFlag[slot] = 1; totalWaterSplashes += 1;
          onWaterSplash?.({ projectileId: ids[slot], position: [px0 + (px1 - px0) * frac, wY, pz0 + (pz1 - pz0) * frac], velocity: [vel[o], vel[o + 1], vel[o + 2]], speed, splashRadius: explosiveFlag[slot] ? blastRadius[slot] * 0.6 : 1.2, impulse: speed });
        }
      }
      pos[o] = px1; pos[o + 1] = py1; pos[o + 2] = pz1;
    }
    return { activeCount, steppedCount };
  }

  function getProjectileState(id) {
    const cleanId = Math.trunc(finiteOr(id, -1));
    for (let i = 0; i < maxSlots; i += 1) {
      if (active[i] === 1 && ids[i] === cleanId) {
        const o = i * 3;
        return { id: cleanId, mode: modeArr[i] === MODE_MISSILE ? FT_BALLISTICS_MODES.GUIDED_MISSILE : FT_BALLISTICS_MODES.BALLISTIC, position: [pos[o], pos[o + 1], pos[o + 2]], velocity: [vel[o], vel[o + 1], vel[o + 2]], fuelRemaining: fuelSec[i], ageSec: ageSec[i], ricochetsLeft: ricochetsLeft[i] };
      }
    }
    return null;
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = finiteOr(dx, 0), sy = finiteOr(dy, 0), sz = finiteOr(dz, 0);
    scratchShift[0] += sx; scratchShift[1] += sy; scratchShift[2] += sz;
    for (let i = 0; i < maxSlots; i += 1) { if (active[i] === 1) { const o = i * 3; pos[o] += sx; pos[o + 1] += sy; pos[o + 2] += sz; } }
  }

  function getStatsSnapshot() {
    return {
      schema: FT_BALLISTICS_STATS_SCHEMA, capacity: maxSlots, activeCount, ballisticActiveCount, missileActiveCount,
      totalSpawned, totalImpacts, totalDetonations, totalProximityFuses, totalRicochets,
      totalWaterSplashes, totalBlastFieldsTriggered, totalOriginShift: [...scratchShift], disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true; active.fill(0); targetMeta.fill(null);
    activeCount = 0; ballisticActiveCount = 0; missileActiveCount = 0;
  }

  return {
    spawnProjectile,
    spawnMissile: (spec = {}) => spawnProjectile({ ...spec, mode: FT_BALLISTICS_MODES.GUIDED_MISSILE }),
    step, getProjectileState, applyOriginShift,
    setWind: (w) => { if (Array.isArray(w)) { envWind[0] = finiteOr(w[0], 0); envWind[1] = finiteOr(w[1], 0); envWind[2] = finiteOr(w[2], 0); } },
    getStatsSnapshot, getDiagnostics: getStatsSnapshot, dispose,
  };
}
