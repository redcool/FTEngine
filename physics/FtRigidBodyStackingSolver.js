// FtRigidBodyStackingSolver.js — 精确接触流形刚体堆叠求解器 + 零静态导入 Rapier 热插拔桥（<=270L，零 DOM/Three/Plugins 导入）。

import {
  buildRotMatrix,
  buildWorldInvInertia,
  applyPointImpulse,
  generateGroundBoxManifold,
  generateBoxBoxManifold,
  solveManifoldsVelocity,
  solveManifoldsPositionProjection,
} from './FtRigidContactManifold.js';

export const FT_RIGID_STACK_STATS_SCHEMA = 'ft.physics.rigid-stack-stats/v1';

function num(v, fallback = 0) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

function normalizeQuat(q) {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (len > 1e-12) { q[0] /= len; q[1] /= len; q[2] /= len; q[3] /= len; }
  else { q[0] = 0; q[1] = 0; q[2] = 0; q[3] = 1; }
}

/** 创建高堆叠刚体精确接触流形求解器（Warm-Start + Split-Impulse Baumgarte + 库仑摩擦 + 自动休眠 + 零静态侵入 Rapier 热插拔桥）。 */
export function createFtRigidBodyStackingSolver({
  gravity = [0, -9.81, 0],
  groundY = 0,
  solverIterations = 24,
  positionIterations = 6,
  warmStartScale = 1.0,
  baumgarte = 0.0,
  penetrationSlop = 0.002,
  sleepLinearThreshold = 0.07,
  sleepAngularThreshold = 0.09,
  sleepDelaySeconds = 0.5,
  wakeImpulseThreshold = 0.15,
} = {}) {
  const grav = [num(gravity[0], 0), num(gravity[1], -9.81), num(gravity[2], 0)];
  let floorY = num(groundY, 0);
  const velIters = clamp(Math.floor(num(solverIterations, 20)), 4, 48);
  const posIters = clamp(Math.floor(num(positionIterations, 6)), 1, 16);

  const bodies = new Map();
  const warmCache = new Map();
  let activeRapierBridge = null;
  let totalSteps = 0, rapierSteps = 0, wakeEvents = 0, lastManifoldCount = 0, lastContactCount = 0;
  let originShiftX = 0, originShiftY = 0, originShiftZ = 0, disposed = false;

  function refreshTransforms(b) {
    buildRotMatrix(b.quat, b.R);
    buildWorldInvInertia(b.R, b.invILocal, b.invIWorld);
  }

  function addBoxBody({
    id = `rb_${bodies.size}`,
    position = [0, 0.5, 0],
    quaternion = [0, 0, 0, 1],
    halfExtents = [0.5, 0.5, 0.5],
    mass = 1.0,
    isStatic = false,
    staticFriction = 0.68,
    dynamicFriction = 0.48,
    restitution = 0.02,
    linearDamping = 0.15,
    angularDamping = 0.25,
  } = {}) {
    if (disposed) return null;
    const key = String(id);
    const hx = Math.max(0.05, num(halfExtents[0], 0.5));
    const hy = Math.max(0.05, num(halfExtents[1], 0.5));
    const hz = Math.max(0.05, num(halfExtents[2], 0.5));
    const staticFlag = Boolean(isStatic) || num(mass, 1) <= 0;
    const m = staticFlag ? 0 : Math.max(0.05, num(mass, 1));
    const invM = staticFlag ? 0 : 1 / m;
    const invI = staticFlag
      ? new Float64Array([0, 0, 0])
      : new Float64Array([3 / (m * (hy * hy + hz * hz)), 3 / (m * (hx * hx + hz * hz)), 3 / (m * (hx * hx + hy * hy))]);
    const q = new Float64Array([num(quaternion[0], 0), num(quaternion[1], 0), num(quaternion[2], 0), num(quaternion[3], 1)]);
    normalizeQuat(q);

    const body = {
      id: key, pos: new Float64Array([num(position[0], 0), num(position[1], 0.5), num(position[2], 0)]),
      quat: q, vel: new Float64Array(3), angVel: new Float64Array(3),
      halfExtents: new Float64Array([hx, hy, hz]), mass: m, invMass: invM, invILocal: invI,
      R: new Float64Array(9), invIWorld: new Float64Array(9),
      staticFriction: clamp(num(staticFriction, 0.68), 0, 2),
      dynamicFriction: clamp(num(dynamicFriction, 0.48), 0, 2),
      restitution: clamp(num(restitution, 0.02), 0, 0.95),
      linearDamping: clamp(num(linearDamping, 0.15), 0, 10),
      angularDamping: clamp(num(angularDamping, 0.25), 0, 10),
      isStatic: staticFlag, sleeping: false, stillSeconds: 0, supported: false,
    };
    refreshTransforms(body);
    bodies.set(key, body);
    if (activeRapierBridge) syncToRapier();
    return key;
  }

  function wakeBody(id) {
    const b = bodies.get(String(id));
    if (!b || b.isStatic) return false;
    if (b.sleeping) { b.sleeping = false; b.stillSeconds = 0; wakeEvents += 1; }
    else { b.stillSeconds = 0; }
    return true;
  }

  function applyImpulseAtPoint(id, impulse = [0, 0, 0], worldPoint = null) {
    const b = bodies.get(String(id));
    if (!b || b.isStatic) return false;
    const ix = num(impulse[0], 0), iy = num(impulse[1], 0), iz = num(impulse[2], 0);
    if (Math.hypot(ix, iy, iz) >= wakeImpulseThreshold) wakeBody(id);
    const rx = worldPoint ? num(worldPoint[0], b.pos[0]) - b.pos[0] : 0;
    const ry = worldPoint ? num(worldPoint[1], b.pos[1]) - b.pos[1] : 0;
    const rz = worldPoint ? num(worldPoint[2], b.pos[2]) - b.pos[2] : 0;
    applyPointImpulse(b, rx, ry, rz, ix, iy, iz);
    activeRapierBridge?.applyImpulse?.(id, [ix, iy, iz], worldPoint);
    return true;
  }

  function syncToRapier() {
    if (!activeRapierBridge) return;
    const list = [];
    for (const b of bodies.values()) {
      list.push({
        id: b.id, position: [b.pos[0], b.pos[1], b.pos[2]], quaternion: [b.quat[0], b.quat[1], b.quat[2], b.quat[3]],
        velocity: [b.vel[0], b.vel[1], b.vel[2]], angularVelocity: [b.angVel[0], b.angVel[1], b.angVel[2]],
        halfExtents: [b.halfExtents[0], b.halfExtents[1], b.halfExtents[2]], mass: b.mass, isStatic: b.isStatic,
      });
    }
    activeRapierBridge.syncRigidBodies?.(list);
  }

  function syncFromRapier() {
    if (!activeRapierBridge || typeof activeRapierBridge.getSyncedBodies !== 'function') return;
    for (const s of (activeRapierBridge.getSyncedBodies() || [])) {
      const b = bodies.get(String(s.id));
      if (!b || b.isStatic) continue;
      if (Array.isArray(s.position)) { b.pos[0] = num(s.position[0], b.pos[0]); b.pos[1] = num(s.position[1], b.pos[1]); b.pos[2] = num(s.position[2], b.pos[2]); }
      if (Array.isArray(s.quaternion)) { b.quat[0] = num(s.quaternion[0], 0); b.quat[1] = num(s.quaternion[1], 0); b.quat[2] = num(s.quaternion[2], 0); b.quat[3] = num(s.quaternion[3], 1); normalizeQuat(b.quat); }
      if (Array.isArray(s.velocity)) { b.vel[0] = num(s.velocity[0], 0); b.vel[1] = num(s.velocity[1], 0); b.vel[2] = num(s.velocity[2], 0); }
      if (Array.isArray(s.angularVelocity)) { b.angVel[0] = num(s.angularVelocity[0], 0); b.angVel[1] = num(s.angularVelocity[1], 0); b.angVel[2] = num(s.angularVelocity[2], 0); }
      if (typeof s.sleeping === 'boolean') b.sleeping = s.sleeping;
      refreshTransforms(b);
    }
  }

  function attachRapierBackend(rapierAdapterOrModule) {
    if (!rapierAdapterOrModule || typeof rapierAdapterOrModule.step !== 'function') {
      throw new TypeError('attachRapierBackend requires an adapter/module exposing step(dt)');
    }
    activeRapierBridge = rapierAdapterOrModule;
    syncToRapier();
    return { attached: true, backend: 'rapier_backend', bodyCount: bodies.size };
  }

  function detachRapierBackend() {
    if (!activeRapierBridge) return { detached: false, backend: 'pure_js_manifold' };
    syncFromRapier();
    activeRapierBridge = null;
    warmCache.clear();
    return { detached: true, backend: 'pure_js_manifold', bodyCount: bodies.size };
  }

  function stepPureJs(dt) {
    const list = Array.from(bodies.values());
    for (let pass = 0; pass < list.length; pass += 1) {
      let woke = false;
      for (let i = 0; i < list.length; i += 1) {
        const a = list[i];
        if (a.isStatic || a.sleeping) continue;
        if (Math.hypot(a.vel[0], a.vel[1], a.vel[2], a.angVel[0], a.angVel[1], a.angVel[2]) <= sleepLinearThreshold * 1.3) continue;
        for (let j = 0; j < list.length; j += 1) {
          const b = list[j];
          if (i === j || b.isStatic || !b.sleeping) continue;
          const rSum = Math.hypot(a.halfExtents[0], a.halfExtents[1], a.halfExtents[2]) + Math.hypot(b.halfExtents[0], b.halfExtents[1], b.halfExtents[2]) + 0.05;
          if ((b.pos[0] - a.pos[0]) ** 2 + (b.pos[1] - a.pos[1]) ** 2 + (b.pos[2] - a.pos[2]) ** 2 <= rSum * rSum && generateBoxBoxManifold(a, b, 0.02)) {
            wakeBody(b.id); woke = true;
          }
        }
      }
      if (!woke) break;
    }

    for (let i = 0; i < list.length; i += 1) {
      const b = list[i];
      b.supported = false;
      if (b.isStatic || b.sleeping) continue;
      const linD = Math.exp(-b.linearDamping * dt), angD = Math.exp(-b.angularDamping * dt);
      b.vel[0] = (b.vel[0] + grav[0] * dt) * linD; b.vel[1] = (b.vel[1] + grav[1] * dt) * linD; b.vel[2] = (b.vel[2] + grav[2] * dt) * linD;
      b.angVel[0] *= angD; b.angVel[1] *= angD; b.angVel[2] *= angD;
    }

    const manifolds = [];
    for (let i = 0; i < list.length; i += 1) {
      const b = list[i];
      if (b.isStatic || b.sleeping) continue;
      const gc = generateGroundBoxManifold(b, floorY, 0.001);
      if (gc.length > 0) { b.supported = true; manifolds.push({ bodyA: null, bodyB: b, normal: [0, 1, 0], contacts: gc, sortY: floorY }); }
    }
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j += 1) {
        const b = list[j];
        if ((a.isStatic || a.sleeping) && (b.isStatic || b.sleeping)) continue;
        const rSum = Math.hypot(a.halfExtents[0], a.halfExtents[1], a.halfExtents[2]) + Math.hypot(b.halfExtents[0], b.halfExtents[1], b.halfExtents[2]) + 0.02;
        if ((b.pos[0] - a.pos[0]) ** 2 + (b.pos[1] - a.pos[1]) ** 2 + (b.pos[2] - a.pos[2]) ** 2 > rSum * rSum) continue;
        const m = generateBoxBoxManifold(a, b, 0.001);
        if (!m) continue;
        if (m.normal[1] > 0.5) b.supported = true; else if (m.normal[1] < -0.5) a.supported = true;
        manifolds.push({ bodyA: a, bodyB: b, normal: m.normal, contacts: m.contacts, sortY: Math.min(a.pos[1], b.pos[1]) });
      }
    }
    manifolds.sort((x, y) => x.sortY - y.sortY);

    lastContactCount = solveManifoldsVelocity(manifolds, warmCache, { dt, velIters, warmStartScale, baumgarte, penetrationSlop });
    for (let i = 0; i < list.length; i += 1) {
      const b = list[i];
      if (b.isStatic || b.sleeping) continue;
      b.pos[0] += b.vel[0] * dt; b.pos[1] += b.vel[1] * dt; b.pos[2] += b.vel[2] * dt;
      const wx = b.angVel[0], wy = b.angVel[1], wz = b.angVel[2];
      const qx = b.quat[0], qy = b.quat[1], qz = b.quat[2], qw = b.quat[3];
      b.quat[0] += 0.5 * (wx * qw + wy * qz - wz * qy) * dt;
      b.quat[1] += 0.5 * (-wx * qz + wy * qw + wz * qx) * dt;
      b.quat[2] += 0.5 * (wx * qy - wy * qx + wz * qw) * dt;
      b.quat[3] += 0.5 * (-wx * qx - wy * qy - wz * qz) * dt;
      normalizeQuat(b.quat);
      refreshTransforms(b);
    }
    solveManifoldsPositionProjection(manifolds, floorY, posIters);

    for (let i = 0; i < list.length; i += 1) {
      const b = list[i];
      if (b.isStatic || b.sleeping) continue;
      const linSpd = Math.hypot(b.vel[0], b.vel[1], b.vel[2]);
      const angSpd = Math.hypot(b.angVel[0], b.angVel[1], b.angVel[2]);
      if (b.supported && linSpd <= sleepLinearThreshold && angSpd <= sleepAngularThreshold) {
        b.stillSeconds += dt;
        if (b.stillSeconds >= sleepDelaySeconds) { b.sleeping = true; b.vel.fill(0); b.angVel.fill(0); }
      } else { b.stillSeconds = 0; }
    }
    lastManifoldCount = manifolds.length;
  }

  function step(deltaSeconds = 1 / 60) {
    if (disposed) return getStatsSnapshot();
    const dt = clamp(num(deltaSeconds, 1 / 60), 1 / 240, 1 / 30);
    totalSteps += 1;
    if (activeRapierBridge) { activeRapierBridge.step(dt); syncFromRapier(); rapierSteps += 1; }
    else { stepPureJs(dt); }
    return getStatsSnapshot();
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = num(dx, 0), sy = num(dy, 0), sz = num(dz, 0);
    originShiftX += sx; originShiftY += sy; originShiftZ += sz; floorY += sy;
    for (const b of bodies.values()) { b.pos[0] += sx; b.pos[1] += sy; b.pos[2] += sz; }
    activeRapierBridge?.applyOriginShift?.(sx, sy, sz);
  }

  function getStatsSnapshot() {
    let activeBodyCount = 0, sleepingBodyCount = 0, staticBodyCount = 0;
    for (const b of bodies.values()) {
      if (b.isStatic) staticBodyCount += 1; else if (b.sleeping) sleepingBodyCount += 1; else activeBodyCount += 1;
    }
    return Object.freeze({
      schema: FT_RIGID_STACK_STATS_SCHEMA,
      backend: activeRapierBridge ? 'rapier_backend' : 'pure_js_manifold',
      rapierAttached: Boolean(activeRapierBridge),
      bodyCount: bodies.size, activeBodyCount, sleepingBodyCount, staticBodyCount,
      contactManifoldCount: lastManifoldCount, contactPointCount: lastContactCount,
      solverIterations: velIters, totalSteps, rapierSteps, wakeEvents,
      totalOriginShift: [originShiftX, originShiftY, originShiftZ], disposed,
    });
  }

  return {
    addBoxBody,
    removeBody: (id) => { const ok = bodies.delete(String(id)); if (ok && activeRapierBridge) syncToRapier(); return ok; },
    wakeBody,
    wakeAllBodies: () => { for (const b of bodies.values()) { if (!b.isStatic && b.sleeping) { b.sleeping = false; b.stillSeconds = 0; wakeEvents += 1; } } },
    applyImpulseAtPoint, attachRapierBackend, detachRapierBackend, step, applyOriginShift,
    getBodyState: (id) => {
      const b = bodies.get(String(id));
      return b ? {
        id: b.id, position: [b.pos[0], b.pos[1], b.pos[2]], quaternion: [b.quat[0], b.quat[1], b.quat[2], b.quat[3]],
        velocity: [b.vel[0], b.vel[1], b.vel[2]], angularVelocity: [b.angVel[0], b.angVel[1], b.angVel[2]],
        sleeping: b.sleeping, isStatic: b.isStatic,
      } : null;
    },
    getStatsSnapshot,
    dispose: () => { bodies.clear(); warmCache.clear(); activeRapierBridge = null; lastManifoldCount = 0; lastContactCount = 0; disposed = true; },
  };
}
