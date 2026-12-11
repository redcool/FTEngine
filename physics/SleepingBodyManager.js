// SleepingBodyManager.js — 刚体休眠与唤醒调度器（Phase H3 · FTEngine v0.0.1.31，零 DOM、零 Three.js）。
// 连续静止 >= 0.5s 自动休眠（休眠体单步求解严格 0 开销）；受外力冲量、碰撞或 ForceFieldVolume 覆盖时瞬时唤醒。

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function createSleepingBodyManager({
  linearThreshold = 0.08,
  angularThreshold = 0.08,
  sleepDelaySeconds = 0.5,
  groundY = 0,
  gravityY = -9.81,
} = {}) {
  const bodies = new Map();
  let lastSolvedCount = 0;
  let lastSleepingCount = 0;
  let floorY = sanitizeFinite(groundY, 0);

  function addBody({
    id,
    position = [0, 0.5, 0],
    velocity = [0, 0, 0],
    angularVelocity = [0, 0, 0],
    radius = 0.35,
    sleeping = false,
  } = {}) {
    const key = String(id);
    const rec = {
      id: key,
      position: [sanitizeFinite(position[0], 0), sanitizeFinite(position[1], 0.5), sanitizeFinite(position[2], 0)],
      velocity: [sanitizeFinite(velocity[0], 0), sanitizeFinite(velocity[1], 0), sanitizeFinite(velocity[2], 0)],
      angularVelocity: [sanitizeFinite(angularVelocity[0], 0), sanitizeFinite(angularVelocity[1], 0), sanitizeFinite(angularVelocity[2], 0)],
      radius: Math.max(0.05, sanitizeFinite(radius, 0.35)),
      sleeping: Boolean(sleeping),
      stillSeconds: 0,
      lastStepSolved: false,
    };
    bodies.set(key, rec);
    return rec;
  }

  function removeBody(id) {
    return bodies.delete(String(id));
  }

  function getBody(id) {
    return bodies.get(String(id)) || null;
  }

  function listBodies() {
    return Array.from(bodies.values());
  }

  function wakeBody(id, impulse = null) {
    const rec = bodies.get(String(id));
    if (!rec) return false;
    rec.sleeping = false;
    rec.stillSeconds = 0;
    if (impulse) {
      rec.velocity[0] += sanitizeFinite(impulse[0], 0);
      rec.velocity[1] += sanitizeFinite(impulse[1], 0);
      rec.velocity[2] += sanitizeFinite(impulse[2], 0);
    }
    return true;
  }

  function wakeBodiesInSphere(center = [0, 0, 0], radius = 3.0, radialImpulse = 0) {
    const cx = sanitizeFinite(center[0], 0);
    const cy = sanitizeFinite(center[1], 0);
    const cz = sanitizeFinite(center[2], 0);
    const r = Math.max(0.05, sanitizeFinite(radius, 3.0));
    let woken = 0;
    for (const rec of bodies.values()) {
      const dx = rec.position[0] - cx;
      const dy = rec.position[1] - cy;
      const dz = rec.position[2] - cz;
      const d = Math.hypot(dx, dy, dz);
      if (d <= r + rec.radius) {
        rec.sleeping = false;
        rec.stillSeconds = 0;
        if (radialImpulse !== 0) {
          const inv = d > 1e-5 ? 1 / d : 0;
          rec.velocity[0] += (d > 1e-5 ? dx * inv : 0) * radialImpulse;
          rec.velocity[1] += (d > 1e-5 ? dy * inv : 1) * Math.abs(radialImpulse) * 0.5;
          rec.velocity[2] += (d > 1e-5 ? dz * inv : 0) * radialImpulse;
        }
        woken += 1;
      }
    }
    return woken;
  }

  function step(deltaSeconds = 1 / 60, { forceFieldSystem = null } = {}) {
    const dt = Math.max(1 / 240, Math.min(0.05, sanitizeFinite(deltaSeconds, 1 / 60)));
    let solvedCount = 0;
    let sleepingCount = 0;

    for (const rec of bodies.values()) {
      rec.lastStepSolved = false;

      // 外力场自动唤醒检测
      if (forceFieldSystem && typeof forceFieldSystem.sampleAccelerationAt === 'function') {
        const acc = forceFieldSystem.sampleAccelerationAt(rec.position, rec.velocity);
        const mag = Math.hypot(acc.x, acc.y, acc.z);
        if (rec.sleeping && mag > 1.5) {
          rec.sleeping = false;
          rec.stillSeconds = 0;
        }
        if (!rec.sleeping && mag > 0) {
          rec.velocity[0] += acc.x * dt;
          rec.velocity[1] += acc.y * dt;
          rec.velocity[2] += acc.z * dt;
        }
      }

      // 休眠刚体严格 0 求解开销跳过！
      if (rec.sleeping) {
        sleepingCount += 1;
        continue;
      }

      solvedCount += 1;
      rec.lastStepSolved = true;

      // 仅对活跃刚体执行积分与地面阻尼
      const minY = floorY + rec.radius;
      if (rec.position[1] > minY + 1e-4 || rec.velocity[1] > 0) {
        rec.velocity[1] += gravityY * dt;
      }
      rec.position[0] += rec.velocity[0] * dt;
      rec.position[1] += rec.velocity[1] * dt;
      rec.position[2] += rec.velocity[2] * dt;

      if (rec.position[1] <= minY) {
        rec.position[1] = minY;
        if (rec.velocity[1] < 0) rec.velocity[1] = 0;
        rec.velocity[0] *= 0.85;
        rec.velocity[2] *= 0.85;
        rec.angularVelocity[0] *= 0.85;
        rec.angularVelocity[1] *= 0.85;
        rec.angularVelocity[2] *= 0.85;
      }

      const linSpd = Math.hypot(rec.velocity[0], rec.velocity[1], rec.velocity[2]);
      const angSpd = Math.hypot(rec.angularVelocity[0], rec.angularVelocity[1], rec.angularVelocity[2]);
      if (linSpd <= linearThreshold && angSpd <= angularThreshold && rec.position[1] <= minY + 0.01) {
        rec.stillSeconds += dt;
        if (rec.stillSeconds >= sleepDelaySeconds) {
          rec.sleeping = true;
          rec.velocity[0] = 0; rec.velocity[1] = 0; rec.velocity[2] = 0;
          rec.angularVelocity[0] = 0; rec.angularVelocity[1] = 0; rec.angularVelocity[2] = 0;
        }
      } else {
        rec.stillSeconds = 0;
      }
    }

    lastSolvedCount = solvedCount;
    lastSleepingCount = sleepingCount;
    return {
      totalBodies: bodies.size,
      solvedCount,
      sleepingCount,
    };
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    floorY += sy;
    for (const rec of bodies.values()) {
      rec.position[0] += sx;
      rec.position[1] += sy;
      rec.position[2] += sz;
    }
  }

  function getDiagnostics() {
    return {
      totalBodies: bodies.size,
      solvedCount: lastSolvedCount,
      sleepingCount: lastSleepingCount,
    };
  }

  function dispose() {
    bodies.clear();
    lastSolvedCount = 0;
    lastSleepingCount = 0;
  }

  return {
    addBody,
    removeBody,
    getBody,
    listBodies,
    wakeBody,
    wakeBodiesInSphere,
    step,
    applyOriginShift,
    getDiagnostics,
    dispose,
  };
}
