// FtDestructibleFracturePhysics.js — 预断裂结构破碎与碎片粒子化休眠烘焙系统（0 GC 预算池 + 可选粒子步进器刚体簇 + ±100m 漂移 · 0 DOM/Three · <=290L）。

import { createAabbShape } from '@ft/common/physics-core/CollisionShapes.js';

export const FT_FRACTURE_STATS_SCHEMA = 'ft.physics.fracture-stats/v1';
export const FT_FRACTURE_STATES = Object.freeze({
  INTACT: 'INTACT',
  FRACTURED_ACTIVE: 'FRACTURED_ACTIVE',
  SLEEPING_BAKED: 'SLEEPING_BAKED',
});

const finiteOr = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function nextSeededUnit(stateObj) {
  stateObj.seed = (Math.imul(stateObj.seed, 1664525) + 1013904223) >>> 0;
  return stateObj.seed / 4294967296;
}

/** 创建预断裂结构破碎与碎片粒子化管理器（固定预算 SoA 池，支持自动 SLEEPING_BAKED 回收活跃预算）。 */
export function createFtDestructibleFractureSystem({
  maxFragments = 256,
  gravity = [0, -9.81, 0],
  groundY = 0,
  restitution = 0.25,
  groundFriction = 0.72,
  linearDrag = 0.12,
  sleepSpeedThreshold = 0.14,
  sleepDelaySeconds = 0.35,
  physicsWorld = null,
  forceFieldSystem = null,
  particleStepper = null,
  seed = 18601,
  onFracture = null,
  onSleepBaked = null,
} = {}) {
  const maxPool = clamp(Math.trunc(finiteOr(maxFragments, 256)), 16, 2048);
  const grav = [finiteOr(gravity?.[0], 0), finiteOr(gravity?.[1], -9.81), finiteOr(gravity?.[2], 0)];
  let floorY = finiteOr(groundY, 0);
  const bounce = clamp(finiteOr(restitution, 0.25), 0, 0.9);
  const fric = clamp(finiteOr(groundFriction, 0.72), 0, 0.99);
  const drag = clamp(finiteOr(linearDrag, 0.12), 0, 5);
  const sleepSpd = Math.max(0.01, finiteOr(sleepSpeedThreshold, 0.14));
  const sleepHoldSec = Math.max(0.05, finiteOr(sleepDelaySeconds, 0.35));
  const rng = { seed: (Math.trunc(finiteOr(seed, 18601)) >>> 0) || 1 };

  // 固定预算碎片 SoA 池（步进热路径零堆分配）
  const fragActive = new Uint8Array(maxPool), fragSleeping = new Uint8Array(maxPool);
  const fragStructIndex = new Int32Array(maxPool).fill(-1);
  const fragPos = new Float32Array(maxPool * 3), fragVel = new Float32Array(maxPool * 3);
  const fragRot = new Float32Array(maxPool * 3), fragAngVel = new Float32Array(maxPool * 3);
  const fragMass = new Float32Array(maxPool), fragRadius = new Float32Array(maxPool), fragSleepTimer = new Float32Array(maxPool);
  const fragParticleIdx = new Int32Array(maxPool).fill(-1);

  const structures = new Map(); // id -> structure record
  const structureList = [];     // index -> structure record
  const scratchShift = [0, 0, 0], scratchPos3 = [0, 0, 0], scratchVel3 = [0, 0, 0];
  let activeFragmentCount = 0, sleepingBakedFragmentCount = 0, totalFractures = 0, totalShardsSpawned = 0;
  let recycleCursor = 0, disposed = false;

  function allocateFragmentSlot() {
    for (let i = 0; i < maxPool; i += 1) { if (fragActive[i] === 0 && fragSleeping[i] === 0) return i; }
    // 预算池满时优先回收已休眠烘焙的旧碎片槽位，绝不溢出预算
    for (let pass = 0; pass < maxPool; pass += 1) {
      const idx = (recycleCursor + pass) % maxPool;
      if (fragSleeping[idx] === 1) {
        recycleCursor = (idx + 1) % maxPool;
        sleepingBakedFragmentCount = Math.max(0, sleepingBakedFragmentCount - 1);
        fragSleeping[idx] = 0; fragStructIndex[idx] = -1; fragParticleIdx[idx] = -1;
        return idx;
      }
    }
    return -1;
  }

  function registerDestructible({
    id,
    position = [0, 1.5, 0],
    halfExtents = [1, 1.5, 1],
    materialId = 'concrete',
    fractureImpulseThreshold = 30.0,
    fragmentCount = 8,
    fragmentMass = 2.0,
    shardSpreadSpeed = 7.5,
    autoRegisterStaticCollider = Boolean(physicsWorld),
    stepper = particleStepper,
    userData = null,
  } = {}) {
    if (disposed) return null;
    const cleanId = String(id || `destructible_${structureList.length + 1}`);
    const px = finiteOr(position?.[0] ?? position?.x, 0), py = finiteOr(position?.[1] ?? position?.y, 1.5), pz = finiteOr(position?.[2] ?? position?.z, 0);
    const hx = Math.max(0.1, finiteOr(halfExtents?.[0], 1)), hy = Math.max(0.1, finiteOr(halfExtents?.[1], 1.5)), hz = Math.max(0.1, finiteOr(halfExtents?.[2], 1));
    const colliderId = autoRegisterStaticCollider && physicsWorld ? `fracture_proxy_${cleanId}` : null;
    if (colliderId) {
      physicsWorld.addStaticCollider({
        id: colliderId, materialId,
        shape: createAabbShape({ x: px - hx, y: py - hy, z: pz - hz }, { x: px + hx, y: py + hy, z: pz + hz }),
        userData: { destructibleId: cleanId },
      });
    }
    const rec = {
      id: cleanId, index: structureList.length, state: FT_FRACTURE_STATES.INTACT,
      position: [px, py, pz], halfExtents: [hx, hy, hz], materialId: String(materialId || 'concrete'),
      threshold: Math.max(0.1, finiteOr(fractureImpulseThreshold, 30.0)), accumulatedImpulse: 0,
      fragmentCount: clamp(Math.trunc(finiteOr(fragmentCount, 8)), 2, 64),
      fragmentMass: Math.max(0.1, finiteOr(fragmentMass, 2.0)),
      shardSpreadSpeed: Math.max(0.5, finiteOr(shardSpreadSpeed, 7.5)),
      colliderId, stepper: stepper || null, userData,
      shardSlots: [], particleBodyIds: [], activeShards: 0, bakedShards: 0,
    };
    structures.set(cleanId, rec);
    structureList.push(rec);
    return rec;
  }

  function triggerFracture(rec, impactPos, impulse, dir) {
    if (!rec || rec.state !== FT_FRACTURE_STATES.INTACT) return { fractured: false };
    rec.state = FT_FRACTURE_STATES.FRACTURED_ACTIVE;
    totalFractures += 1;
    if (rec.colliderId && physicsWorld) physicsWorld.removeStaticCollider(rec.colliderId);

    const ix = finiteOr(impactPos?.[0] ?? impactPos?.x, rec.position[0]);
    const iy = finiteOr(impactPos?.[1] ?? impactPos?.y, rec.position[1]);
    const iz = finiteOr(impactPos?.[2] ?? impactPos?.z, rec.position[2]);
    const dxBias = finiteOr(dir?.[0], 0), dyBias = finiteOr(dir?.[1], 0.35), dzBias = finiteOr(dir?.[2], 0);
    const speedScale = clamp(impulse / rec.threshold, 1.0, 2.8) * rec.shardSpreadSpeed;

    const spawnedSlots = [];
    for (let k = 0; k < rec.fragmentCount; k += 1) {
      const slot = allocateFragmentSlot();
      if (slot < 0) break;
      const ox = (nextSeededUnit(rng) * 2 - 1) * rec.halfExtents[0];
      const oy = (nextSeededUnit(rng) * 2 - 1) * rec.halfExtents[1];
      const oz = (nextSeededUnit(rng) * 2 - 1) * rec.halfExtents[2];
      const sx = rec.position[0] + ox, sy = Math.max(floorY + 0.12, rec.position[1] + oy), sz = rec.position[2] + oz;
      const rx = sx - ix + dxBias, ry = Math.max(0.25, sy - iy + dyBias), rz = sz - iz + dzBias;
      const rLen = Math.hypot(rx, ry, rz) || 1;
      const spd = speedScale * (0.65 + nextSeededUnit(rng) * 0.6);

      const o = slot * 3;
      fragActive[slot] = 1; fragSleeping[slot] = 0; fragStructIndex[slot] = rec.index;
      fragPos[o] = sx; fragPos[o + 1] = sy; fragPos[o + 2] = sz;
      fragVel[o] = (rx / rLen) * spd; fragVel[o + 1] = (ry / rLen) * spd; fragVel[o + 2] = (rz / rLen) * spd;
      fragRot[o] = 0; fragRot[o + 1] = 0; fragRot[o + 2] = 0;
      fragAngVel[o] = (nextSeededUnit(rng) * 2 - 1) * 8; fragAngVel[o + 1] = (nextSeededUnit(rng) * 2 - 1) * 8; fragAngVel[o + 2] = (nextSeededUnit(rng) * 2 - 1) * 8;
      fragMass[slot] = rec.fragmentMass; fragRadius[slot] = Math.max(0.08, Math.min(rec.halfExtents[0], rec.halfExtents[1]) * 0.3);
      fragSleepTimer[slot] = 0; fragParticleIdx[slot] = -1;

      // 若绑定 FtParticlePhysicsStepper，可选注入粒子或 Shape-Matching 刚体簇协同模拟
      if (rec.stepper && typeof rec.stepper.addRigidBoxCluster === 'function' && k < 4) {
        const cluster = rec.stepper.addRigidBoxCluster({ center: [sx, sy, sz], halfExtents: [fragRadius[slot], fragRadius[slot], fragRadius[slot]], stiffness: 0.9, mass: rec.fragmentMass });
        if (cluster && cluster.bodyId >= 0) {
          rec.particleBodyIds.push(cluster.bodyId);
          if (Number.isInteger(cluster.startIndex)) fragParticleIdx[slot] = cluster.startIndex;
        }
      } else if (rec.stepper && typeof rec.stepper.addParticle === 'function') {
        fragParticleIdx[slot] = rec.stepper.addParticle({ x: sx, y: sy, z: sz, vx: fragVel[o], vy: fragVel[o + 1], vz: fragVel[o + 2], mass: rec.fragmentMass, radius: fragRadius[slot] });
      }

      spawnedSlots.push(slot); rec.shardSlots.push(slot); rec.activeShards += 1;
      activeFragmentCount += 1; totalShardsSpawned += 1;
    }

    onFracture?.({
      structureId: rec.id, materialId: rec.materialId, impactPoint: [ix, iy, iz], impulse,
      fragmentCount: spawnedSlots.length, fragmentSlots: spawnedSlots, particleBodyIds: [...rec.particleBodyIds],
    });
    return { fractured: true, structureId: rec.id, spawnedCount: spawnedSlots.length, particleBodyIds: [...rec.particleBodyIds] };
  }

  function applyImpact({ structureId, position = null, impulse = 0, direction = null } = {}) {
    if (disposed) return { fractured: false };
    const rec = structures.get(String(structureId || ''));
    if (!rec || rec.state !== FT_FRACTURE_STATES.INTACT) return { fractured: false };
    const imp = Math.max(0, finiteOr(impulse, 0));
    rec.accumulatedImpulse += imp;
    if (rec.accumulatedImpulse >= rec.threshold) return triggerFracture(rec, position || rec.position, rec.accumulatedImpulse, direction);
    return { fractured: false, accumulatedImpulse: rec.accumulatedImpulse, remaining: rec.threshold - rec.accumulatedImpulse };
  }

  function applyExplosion({ position = [0, 0, 0], radius = 10.0, strength = 60.0 } = {}) {
    if (disposed) return [];
    const ex = finiteOr(position?.[0] ?? position?.x, 0), ey = finiteOr(position?.[1] ?? position?.y, 0), ez = finiteOr(position?.[2] ?? position?.z, 0);
    const rad = Math.max(0.5, finiteOr(radius, 10.0)), str = Math.max(0, finiteOr(strength, 60.0));
    const results = [];
    for (const rec of structures.values()) {
      if (rec.state !== FT_FRACTURE_STATES.INTACT) continue;
      const dx = rec.position[0] - ex, dy = rec.position[1] - ey, dz = rec.position[2] - ez;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > rad) continue;
      const falloff = 1 - dist / rad;
      const res = applyImpact({ structureId: rec.id, position: [ex, ey, ez], impulse: str * falloff, direction: [dx, dy + 0.5, dz] });
      if (res.fractured) results.push(res);
    }
    return results;
  }

  function step(deltaSeconds = 1 / 60, { forceField = forceFieldSystem } = {}) {
    if (disposed || activeFragmentCount === 0) return { steppedShards: 0, newlyBakedStructures: [] };
    const dt = clamp(finiteOr(deltaSeconds, 1 / 60), 1 / 240, 0.05);
    const airDamp = Math.exp(-drag * dt);
    const newlyBakedStructures = [];
    let steppedShards = 0;

    for (let i = 0; i < maxPool; i += 1) {
      if (fragActive[i] === 0) continue; // 休眠烘焙碎片严格 0 CPU 开销跳过
      steppedShards += 1;
      const o = i * 3, r = fragRadius[i];
      let ax = grav[0], ay = grav[1], az = grav[2];
      if (forceField && typeof forceField.sampleAccelerationAt === 'function') {
        scratchPos3[0] = fragPos[o]; scratchPos3[1] = fragPos[o + 1]; scratchPos3[2] = fragPos[o + 2];
        scratchVel3[0] = fragVel[o]; scratchVel3[1] = fragVel[o + 1]; scratchVel3[2] = fragVel[o + 2];
        const fa = forceField.sampleAccelerationAt(scratchPos3, scratchVel3);
        ax += finiteOr(fa.x, 0); ay += finiteOr(fa.y, 0); az += finiteOr(fa.z, 0);
      }
      fragVel[o] = (fragVel[o] + ax * dt) * airDamp;
      fragVel[o + 1] = (fragVel[o + 1] + ay * dt) * airDamp;
      fragVel[o + 2] = (fragVel[o + 2] + az * dt) * airDamp;
      fragPos[o] += fragVel[o] * dt; fragPos[o + 1] += fragVel[o + 1] * dt; fragPos[o + 2] += fragVel[o + 2] * dt;
      fragRot[o] += fragAngVel[o] * dt; fragRot[o + 1] += fragAngVel[o + 1] * dt; fragRot[o + 2] += fragAngVel[o + 2] * dt;

      let grounded = false;
      if (fragPos[o + 1] <= floorY + r) {
        fragPos[o + 1] = floorY + r; grounded = true;
        if (fragVel[o + 1] < 0) fragVel[o + 1] = Math.abs(fragVel[o + 1]) > 0.35 ? -fragVel[o + 1] * bounce : 0;
        const gf = Math.max(0, 1 - fric * dt * 8);
        fragVel[o] *= gf; fragVel[o + 2] *= gf;
        fragAngVel[o] *= gf; fragAngVel[o + 1] *= gf; fragAngVel[o + 2] *= gf;
      }

      const linSpeed = Math.hypot(fragVel[o], fragVel[o + 1], fragVel[o + 2]);
      const angSpeed = Math.hypot(fragAngVel[o], fragAngVel[o + 1], fragAngVel[o + 2]);
      if (grounded && linSpeed <= sleepSpd && angSpeed <= sleepSpd * 2.5) {
        fragSleepTimer[i] += dt;
        if (fragSleepTimer[i] >= sleepHoldSec) {
          fragVel[o] = 0; fragVel[o + 1] = 0; fragVel[o + 2] = 0;
          fragAngVel[o] = 0; fragAngVel[o + 1] = 0; fragAngVel[o + 2] = 0;
          fragActive[i] = 0; fragSleeping[i] = 1;
          activeFragmentCount -= 1; sleepingBakedFragmentCount += 1;
          const rec = structureList[fragStructIndex[i]];
          if (rec) {
            rec.activeShards = Math.max(0, rec.activeShards - 1); rec.bakedShards += 1;
            if (rec.activeShards === 0 && rec.state === FT_FRACTURE_STATES.FRACTURED_ACTIVE) {
              rec.state = FT_FRACTURE_STATES.SLEEPING_BAKED;
              newlyBakedStructures.push(rec.id);
              onSleepBaked?.({ structureId: rec.id, bakedFragmentCount: rec.bakedShards });
            }
          }
        }
      } else {
        fragSleepTimer[i] = 0;
      }
    }
    return { steppedShards, newlyBakedStructures };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = finiteOr(dx, 0), sy = finiteOr(dy, 0), sz = finiteOr(dz, 0);
    scratchShift[0] += sx; scratchShift[1] += sy; scratchShift[2] += sz; floorY += sy;
    for (const rec of structures.values()) { rec.position[0] += sx; rec.position[1] += sy; rec.position[2] += sz; }
    for (let i = 0; i < maxPool; i += 1) {
      if (fragActive[i] === 1 || fragSleeping[i] === 1) { const o = i * 3; fragPos[o] += sx; fragPos[o + 1] += sy; fragPos[o + 2] += sz; }
    }
  }

  function getStatsSnapshot() {
    let intactCount = 0, fracturedActiveCount = 0, sleepingBakedStructureCount = 0;
    for (const rec of structures.values()) {
      if (rec.state === FT_FRACTURE_STATES.INTACT) intactCount += 1;
      else if (rec.state === FT_FRACTURE_STATES.FRACTURED_ACTIVE) fracturedActiveCount += 1;
      else sleepingBakedStructureCount += 1;
    }
    return {
      schema: FT_FRACTURE_STATS_SCHEMA, maxFragments: maxPool, structureCount: structures.size,
      intactCount, fracturedActiveCount, sleepingBakedStructureCount,
      activeFragmentCount, sleepingBakedFragmentCount, totalFractures, totalShardsSpawned,
      totalOriginShift: [...scratchShift], disposed,
    };
  }

  return {
    registerDestructible, applyImpact, applyExplosion, step, applyOriginShift,
    getStructureState: (id) => { const r = structures.get(String(id)); return r ? { id: r.id, state: r.state, activeShards: r.activeShards, bakedShards: r.bakedShards, particleBodyIds: [...r.particleBodyIds], position: [...r.position] } : null; },
    getFragmentPose: (slot) => (slot >= 0 && slot < maxPool && (fragActive[slot] || fragSleeping[slot]) ? { position: [fragPos[slot * 3], fragPos[slot * 3 + 1], fragPos[slot * 3 + 2]], velocity: [fragVel[slot * 3], fragVel[slot * 3 + 1], fragVel[slot * 3 + 2]], sleeping: fragSleeping[slot] === 1 } : null),
    getStatsSnapshot, getDiagnostics: getStatsSnapshot,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const rec of structures.values()) { if (rec.colliderId && physicsWorld && rec.state === FT_FRACTURE_STATES.INTACT) physicsWorld.removeStaticCollider(rec.colliderId); }
      structures.clear(); structureList.length = 0;
      fragActive.fill(0); fragSleeping.fill(0); activeFragmentCount = 0; sleepingBakedFragmentCount = 0;
    },
  };
}
