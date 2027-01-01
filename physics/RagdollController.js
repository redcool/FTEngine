// RagdollController.js — 13 骨标准胶囊布娃娃控制器与休眠烘焙（<=295L，零 DOM/Three/Plugins 依赖）。
// 状态机：ANIMATED -> PARTIAL_HIT -> FULL_RAGDOLL -> SLEEPING_BAKED（静止 >1.5s 自动休眠，单步求解严格 0 开销）。

import {
  RAGDOLL_STATES,
  STANDARD_13_BONE_TOPOLOGY,
  RAGDOLL_BONE_COUNT,
  RAGDOLL_BONE_INDEX_BY_ID,
  createRagdollSkeletonBuffers,
  computeRagdollBufferBytes,
  solveRagdollXpbdSubsteps,
} from './RagdollBoneSolver.js';

export { RAGDOLL_STATES, STANDARD_13_BONE_TOPOLOGY };

function sanitizeFinite(v, fallback = 0) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

/** 创建单具 13 骨胶囊布娃娃实例（零堆分配连续 TypedArray，支持休眠烘焙 0 求解开销）。 */
export function createRagdollInstance({
  id = 'ragdoll_0',
  rootPosition = [0, 0, 0],
  groundY = 0,
  groundHeightSampler = null,
  sleepVelocityThreshold = 0.12,
  sleepDelaySeconds = 1.5,
  gravity = [0, -9.81, 0],
} = {}) {
  const bufs = createRagdollSkeletonBuffers();
  const { pos64, prevPos64, vel64, boneRadius, packedCapsules, bakedPose, getUpStartPose, animatedTargetPose } = bufs;

  let state = RAGDOLL_STATES.ANIMATED;
  let partialHitRemaining = 0, stillnessSeconds = 0;
  let getUpElapsed = 0, getUpDuration = 0, getUpActive = false;
  let totalActiveSolveSteps = 0, lastStepSolveExecuted = false;
  let originX = sanitizeFinite(rootPosition[0], 0);
  let originY = sanitizeFinite(rootPosition[1], 0);
  let originZ = sanitizeFinite(rootPosition[2], 0);
  let floorY = sanitizeFinite(groundY, 0);

  function syncPackedView() {
    for (let i = 0; i < RAGDOLL_BONE_COUNT; i += 1) {
      const o3 = i * 3, o4 = i * 4;
      packedCapsules[o4] = pos64[o3];
      packedCapsules[o4 + 1] = pos64[o3 + 1];
      packedCapsules[o4 + 2] = pos64[o3 + 2];
      packedCapsules[o4 + 3] = boneRadius[i];
    }
  }

  function resetToAnimatedPose(nextRoot = [originX, originY, originZ]) {
    originX = sanitizeFinite(nextRoot[0], originX);
    originY = sanitizeFinite(nextRoot[1], originY);
    originZ = sanitizeFinite(nextRoot[2], originZ);
    for (let i = 0; i < RAGDOLL_BONE_COUNT; i += 1) {
      const spec = STANDARD_13_BONE_TOPOLOGY[i], o3 = i * 3;
      const px = originX + spec.offset[0], py = originY + spec.offset[1], pz = originZ + spec.offset[2];
      pos64[o3] = px; pos64[o3 + 1] = py; pos64[o3 + 2] = pz;
      prevPos64[o3] = px; prevPos64[o3 + 1] = py; prevPos64[o3 + 2] = pz;
      animatedTargetPose[o3] = px; animatedTargetPose[o3 + 1] = py; animatedTargetPose[o3 + 2] = pz;
      vel64[o3] = 0; vel64[o3 + 1] = 0; vel64[o3 + 2] = 0;
    }
    state = RAGDOLL_STATES.ANIMATED;
    partialHitRemaining = 0; stillnessSeconds = 0;
    getUpActive = false; getUpElapsed = 0; lastStepSolveExecuted = false;
    syncPackedView();
  }

  function setAnimatedPoseTarget(rootPos = [originX, originY, originZ]) {
    originX = sanitizeFinite(rootPos[0], originX);
    originY = sanitizeFinite(rootPos[1], originY);
    originZ = sanitizeFinite(rootPos[2], originZ);
    for (let i = 0; i < RAGDOLL_BONE_COUNT; i += 1) {
      const spec = STANDARD_13_BONE_TOPOLOGY[i], o3 = i * 3;
      animatedTargetPose[o3] = originX + spec.offset[0];
      animatedTargetPose[o3 + 1] = originY + spec.offset[1];
      animatedTargetPose[o3 + 2] = originZ + spec.offset[2];
    }
    if (state === RAGDOLL_STATES.ANIMATED && !getUpActive) {
      pos64.set(animatedTargetPose); prevPos64.set(animatedTargetPose); syncPackedView();
    }
  }

  function triggerPartialHit({ boneId = 'chest', impulse = [0, 0.5, -5.0], durationSeconds = 0.45 } = {}) {
    const idx = RAGDOLL_BONE_INDEX_BY_ID.has(boneId) ? RAGDOLL_BONE_INDEX_BY_ID.get(boneId) : 2;
    const o3 = idx * 3;
    vel64[o3] += sanitizeFinite(impulse[0], 0);
    vel64[o3 + 1] += sanitizeFinite(impulse[1], 0);
    vel64[o3 + 2] += sanitizeFinite(impulse[2], 0);
    state = RAGDOLL_STATES.PARTIAL_HIT;
    partialHitRemaining = Math.max(0.08, sanitizeFinite(durationSeconds, 0.45));
    stillnessSeconds = 0; getUpActive = false;
  }

  function enterFullRagdoll({ impulse = [0, 1.0, -4.0], hitBoneId = 'chest' } = {}) {
    const hitIdx = RAGDOLL_BONE_INDEX_BY_ID.has(hitBoneId) ? RAGDOLL_BONE_INDEX_BY_ID.get(hitBoneId) : 2;
    const ix = sanitizeFinite(impulse[0], 0), iy = sanitizeFinite(impulse[1], 0), iz = sanitizeFinite(impulse[2], 0);
    for (let i = 0; i < RAGDOLL_BONE_COUNT; i += 1) {
      const o3 = i * 3, weight = i === hitIdx ? 1.0 : 0.35;
      vel64[o3] += ix * weight; vel64[o3 + 1] += iy * weight; vel64[o3 + 2] += iz * weight;
    }
    state = RAGDOLL_STATES.FULL_RAGDOLL;
    stillnessSeconds = 0; getUpActive = false;
  }

  function wakeFromExternalImpulse(impulse = [0, 2.0, 3.0], hitBoneId = 'pelvis') {
    if (state === RAGDOLL_STATES.SLEEPING_BAKED || state === RAGDOLL_STATES.ANIMATED) {
      enterFullRagdoll({ impulse, hitBoneId });
    } else {
      const idx = RAGDOLL_BONE_INDEX_BY_ID.has(hitBoneId) ? RAGDOLL_BONE_INDEX_BY_ID.get(hitBoneId) : 0;
      vel64[idx * 3] += sanitizeFinite(impulse[0], 0);
      vel64[idx * 3 + 1] += sanitizeFinite(impulse[1], 0);
      vel64[idx * 3 + 2] += sanitizeFinite(impulse[2], 0);
      stillnessSeconds = 0;
    }
  }

  function blendBackToGetUp({ durationSeconds = 0.65, targetRoot = null } = {}) {
    setAnimatedPoseTarget(targetRoot || [pos64[0], floorY, pos64[2]]);
    getUpStartPose.set(pos64);
    getUpDuration = Math.max(0.1, sanitizeFinite(durationSeconds, 0.65));
    getUpElapsed = 0; getUpActive = true;
    state = RAGDOLL_STATES.ANIMATED;
    stillnessSeconds = 0; vel64.fill(0);
  }

  function step(deltaSeconds = 1 / 60, { forceFieldSystem = null } = {}) {
    lastStepSolveExecuted = false;
    const dt = clamp(sanitizeFinite(deltaSeconds, 1 / 60), 1 / 240, 0.05);

    if (forceFieldSystem && typeof forceFieldSystem.sampleAccelerationAt === 'function') {
      const pelvAcc = forceFieldSystem.sampleAccelerationAt([pos64[0], pos64[1], pos64[2]]);
      if (state === RAGDOLL_STATES.SLEEPING_BAKED && Math.hypot(pelvAcc.x, pelvAcc.y, pelvAcc.z) > 3.5) {
        wakeFromExternalImpulse([pelvAcc.x * 0.12, Math.max(0.8, pelvAcc.y * 0.12), pelvAcc.z * 0.12], 'pelvis');
      }
    }

    if (state === RAGDOLL_STATES.SLEEPING_BAKED) {
      return { state, solved: false, stillnessSeconds, maxSpeed: 0 };
    }

    if (state === RAGDOLL_STATES.ANIMATED) {
      if (getUpActive) {
        getUpElapsed += dt;
        const u = clamp(getUpElapsed / getUpDuration, 0, 1);
        const s = u * u * (3 - 2 * u);
        for (let i = 0; i < RAGDOLL_BONE_COUNT * 3; i += 1) {
          pos64[i] = getUpStartPose[i] + (animatedTargetPose[i] - getUpStartPose[i]) * s;
          prevPos64[i] = pos64[i];
        }
        if (u >= 1) getUpActive = false;
        syncPackedView();
      }
      return { state, solved: false, stillnessSeconds: 0, maxSpeed: 0, getUpActive };
    }

    lastStepSolveExecuted = true;
    totalActiveSolveSteps += 1;
    solveRagdollXpbdSubsteps(bufs, {
      dt, state, floorY, groundHeightSampler, forceFieldSystem,
      gx: sanitizeFinite(gravity[0], 0), gy: sanitizeFinite(gravity[1], -9.81), gz: sanitizeFinite(gravity[2], 0),
    });

    if (state === RAGDOLL_STATES.PARTIAL_HIT) {
      partialHitRemaining -= dt;
      if (partialHitRemaining <= 0) blendBackToGetUp({ durationSeconds: 0.28, targetRoot: [originX, originY, originZ] });
    }

    let maxSpeed = 0;
    for (let i = 0; i < RAGDOLL_BONE_COUNT; i += 1) {
      const o3 = i * 3;
      const spd = Math.hypot(vel64[o3], vel64[o3 + 1], vel64[o3 + 2]);
      if (spd > maxSpeed) maxSpeed = spd;
    }
    if (state === RAGDOLL_STATES.FULL_RAGDOLL) {
      if (maxSpeed <= sleepVelocityThreshold) {
        stillnessSeconds += dt;
        if (stillnessSeconds >= sleepDelaySeconds) {
          state = RAGDOLL_STATES.SLEEPING_BAKED;
          vel64.fill(0); prevPos64.set(pos64); bakedPose.set(pos64);
        }
      } else { stillnessSeconds = 0; }
    }
    syncPackedView();
    return { state, solved: true, stillnessSeconds, maxSpeed };
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0), sy = sanitizeFinite(dy, 0), sz = sanitizeFinite(dz, 0);
    originX += sx; originY += sy; originZ += sz; floorY += sy;
    for (let i = 0; i < RAGDOLL_BONE_COUNT; i += 1) {
      const o3 = i * 3;
      pos64[o3] += sx; pos64[o3 + 1] += sy; pos64[o3 + 2] += sz;
      prevPos64[o3] += sx; prevPos64[o3 + 1] += sy; prevPos64[o3 + 2] += sz;
      bakedPose[o3] += sx; bakedPose[o3 + 1] += sy; bakedPose[o3 + 2] += sz;
      getUpStartPose[o3] += sx; getUpStartPose[o3 + 1] += sy; getUpStartPose[o3 + 2] += sz;
      animatedTargetPose[o3] += sx; animatedTargetPose[o3 + 1] += sy; animatedTargetPose[o3 + 2] += sz;
    }
    syncPackedView();
  }

  function getBonePosition(boneId) {
    const idx = RAGDOLL_BONE_INDEX_BY_ID.get(boneId);
    return idx === undefined ? null : [pos64[idx * 3], pos64[idx * 3 + 1], pos64[idx * 3 + 2]];
  }
  function getBoneVelocity(boneId) {
    const idx = RAGDOLL_BONE_INDEX_BY_ID.get(boneId);
    return idx === undefined ? null : [vel64[idx * 3], vel64[idx * 3 + 1], vel64[idx * 3 + 2]];
  }

  resetToAnimatedPose(rootPosition);
  return {
    id, boneCount: RAGDOLL_BONE_COUNT, topology: STANDARD_13_BONE_TOPOLOGY, packedCapsules,
    get state() { return state; },
    get stillnessSeconds() { return stillnessSeconds; },
    get lastStepSolveExecuted() { return lastStepSolveExecuted; },
    get totalActiveSolveSteps() { return totalActiveSolveSteps; },
    resetToAnimatedPose, setAnimatedPoseTarget, triggerPartialHit, enterFullRagdoll,
    wakeFromExternalImpulse, blendBackToGetUp, step, applyOriginShift,
    getBonePosition, getBoneVelocity, getMemoryBytes: () => computeRagdollBufferBytes(bufs),
  };
}

/** 创建多具布娃娃统一调度管理器（注册进 PhysicsWorld.stepAll 统一推进与原点漂移）。 */
export function createRagdollController({ forceFieldSystem = null } = {}) {
  const ragdolls = new Map();
  let lastActiveSolveCount = 0, lastSleepingCount = 0, boundForceField = forceFieldSystem;

  function createRagdoll(spec = {}) {
    const id = String(spec.id || `ragdoll_${ragdolls.size}`);
    const existing = ragdolls.get(id);
    if (existing) { existing.resetToAnimatedPose(spec.rootPosition || [0, 0, 0]); return existing; }
    const inst = createRagdollInstance({ ...spec, id });
    ragdolls.set(id, inst);
    return inst;
  }

  function step(deltaSeconds = 1 / 60, options = {}) {
    const ff = options.forceFieldSystem || boundForceField;
    let activeSolveCount = 0, sleepingCount = 0;
    for (const rd of ragdolls.values()) {
      const r = rd.step(deltaSeconds, { forceFieldSystem: ff });
      if (r.solved) activeSolveCount += 1;
      if (r.state === RAGDOLL_STATES.SLEEPING_BAKED) sleepingCount += 1;
    }
    lastActiveSolveCount = activeSolveCount;
    lastSleepingCount = sleepingCount;
    return { totalRagdolls: ragdolls.size, activeSolveCount, sleepingCount };
  }

  function getMemoryBytes() {
    let total = 0;
    for (const rd of ragdolls.values()) total += rd.getMemoryBytes();
    return total;
  }

  return {
    createRagdoll,
    removeRagdoll: (id) => ragdolls.delete(id),
    getRagdoll: (id) => ragdolls.get(id) || null,
    listRagdolls: () => Array.from(ragdolls.values()),
    setForceFieldSystem: (ff) => { boundForceField = ff || null; },
    step,
    applyOriginShift: (dx, dy, dz) => { for (const rd of ragdolls.values()) rd.applyOriginShift(dx, dy, dz); },
    getMemoryBytes,
    getDiagnostics: () => ({
      totalRagdolls: ragdolls.size,
      activeSolveCount: lastActiveSolveCount,
      sleepingCount: lastSleepingCount,
      memoryBytes: getMemoryBytes(),
    }),
    dispose: () => { ragdolls.clear(); lastActiveSolveCount = 0; lastSleepingCount = 0; },
  };
}
