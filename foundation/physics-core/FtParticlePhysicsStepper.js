// FtParticlePhysicsStepper.js — L0 独立可插拔统一粒子物理全形态双端步进器（WebGPU Compute 默认 ↔ CPU WorkerJobSystem · 零 DOM/Three/跨模块 · <=300L）。
// 覆盖 4 大粒子形态：Shape-Matching 刚体 + 体积保持/可断裂自愈柔体 + 结构/剪切/弯曲布料 + 水体浮力流场耦合（<=8 StorageBuffers，CPU/GPU 偏差 <1e-4，4 轮 +0/+0）。

import {
  FT_PARTICLE_PHYSICS_MAX_CAPSULES, FT_PARTICLE_PHYSICS_STORAGE_BUFFER_COUNT,
  FT_PARTICLE_PHYSICS_UNIFORM_FLOATS, createWebGpuParticlePhysicsDispatcher, packParticlePhysicsUniforms,
} from './FtParticlePhysicsComputeWgsl.js';
import {
  FT_PARTICLE_BODY_STRIDE_FLOATS, FT_PARTICLE_BODY_TYPES,
  FT_PARTICLE_EXTENDED_STORAGE_BUFFER_COUNT, FT_PARTICLE_MAX_BODIES,
} from './FtParticlePhysicsBodyWgsl.js';
import {
  FT_PARTICLE_FLAG_ACTIVE, FT_PARTICLE_FLAG_BUOYANT, FT_PARTICLE_FLAG_PINNED,
  compileDistanceAdjacencyLinks, runDistanceJacobiSlice, runPredictAndCollideSlice,
  runVelocityUpdateSlice, stepParticlePhysicsSubstepCpu,
} from './FtParticlePhysicsCpuKernels.js';
import {
  buildClothGridIntoStepper, buildRigidBoxIntoStepper, buildSoftBodyIntoStepper,
  evaluateBreakableAdhesionBonds, runRigidAndSoftBodiesSlice, writeParticleBodyStateSlot,
} from './FtParticlePhysicsBodyKernels.js';

export { stepParticlePhysicsSubstepCpu };
export const FT_PARTICLE_STEPPER_STATS_SCHEMA = 'ft.physics.stepper-stats/v1';
export const FT_PARTICLE_PHYSICS_JOB_TYPE = 'ft_particle_physics_chunk_step';
export const FT_PARTICLE_STEPPER_BACKENDS = Object.freeze({ WEBGPU_COMPUTE: 'webgpu_compute', CPU_WORKER_JOB: 'cpu_worker_job' });

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const finite = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
let nextStepperInstanceId = 1;

/** 创建独立可插拔双端粒子物理步进器（默认 webgpu_compute，随时无损热切 cpu_worker_job）。 */
export function createFtParticlePhysicsStepper({
  capacity = 1024, maxConstraints = 4096, maxBodies = FT_PARTICLE_MAX_BODIES,
  fixedDt = 1 / 60, substeps = 4, maxSubSteps = 4, chunkSize = 128,
  backend = FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE, gpuDevice = null, workerJobSystem = null, syncCpuMirror = true,
  gravity = [0, -9.81, 0], wind = [0, 0, 0], linearDrag = 0.04,
  groundY = 0, groundFriction = 0.25, restitution = 0.2, boundsRadius = 0, water = null,
} = {}) {
  const maxParticles = clamp(Math.trunc(finite(capacity, 1024)), 16, 65536);
  const maxDistConstraints = clamp(Math.trunc(finite(maxConstraints, 4096)), 16, 65536);
  const maxBodyCap = clamp(Math.trunc(finite(maxBodies, FT_PARTICLE_MAX_BODIES)), 4, FT_PARTICLE_MAX_BODIES);
  const maxLinks = maxDistConstraints * 2;
  const safeFixedDt = clamp(finite(fixedDt, 1 / 60), 1 / 240, 1 / 15);
  const safeSubsteps = clamp(Math.trunc(finite(substeps, 4)), 2, 6);
  const safeMaxSub = clamp(Math.trunc(finite(maxSubSteps, 4)), 1, 8);
  const safeChunkSize = clamp(Math.trunc(finite(chunkSize, 128)), 8, 4096);
  const jobType = `${FT_PARTICLE_PHYSICS_JOB_TYPE}_${nextStepperInstanceId++}`;

  const bufs = {
    posInvMass: new Float32Array(maxParticles * 4), prevPosRadius: new Float32Array(maxParticles * 4),
    velDamping: new Float32Array(maxParticles * 4), metaPhase: new Uint32Array(maxParticles * 4),
    distanceLinks: new Float32Array(maxLinks * 4), posScratch: new Float32Array(maxParticles * 4),
    bodyRestAndMeta: new Float32Array(maxParticles * 4), bodyStateData: new Float32Array(maxBodyCap * FT_PARTICLE_BODY_STRIDE_FLOATS),
  };
  const uniformFloat32 = new Float32Array(FT_PARTICLE_PHYSICS_UNIFORM_FLOATS);
  const tmp3 = new Float32Array(3);
  const constraints = [], adhesionBonds = [];
  let capsules = [];
  const env = {
    gravity: [finite(gravity[0], 0), finite(gravity[1], -9.81), finite(gravity[2], 0)],
    wind: [finite(wind[0], 0), finite(wind[1], 0), finite(wind[2], 0)],
    linearDrag: Math.max(0, finite(linearDrag, 0.04)), groundY: finite(groundY, 0),
    groundFriction: clamp(finite(groundFriction, 0.25), 0, 0.98),
    restitution: clamp(finite(restitution, 0.2), 0, 0.95), boundsRadius: Math.max(0, finite(boundsRadius, 0)),
    water: { enabled: false, surfaceY: 0, buoyancyGain: 1.85, linearDrag: 1.8, quadraticDrag: 0.35, flowX: 0, flowZ: 0, waveAmp: 0, waveFreq: 0.5, sampler: null },
  };
  if (water && typeof water === 'object') setWaterCoupling(water);

  let particleCount = 0, linkCount = 0, bodyCount = 0, rigidBodyCount = 0, softBodyCount = 0, clothConstraintCount = 0;
  let brokenBondEvents = 0, healedBondEvents = 0, linksDirty = false, gpuStateDirty = true;
  let currentGpuDevice = gpuDevice || null;
  let gpuDispatcher = currentGpuDevice ? createWebGpuParticlePhysicsDispatcher(currentGpuDevice, maxParticles, maxLinks, maxBodyCap) : null;
  const normalizeBackend = (b) => (String(b || '').toLowerCase() === FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB
    ? FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB : FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE);
  let requestedBackend = normalizeBackend(backend);
  let activeBackend = (requestedBackend === FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE && gpuDispatcher)
    ? FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE : FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB;
  let accumulator = 0, elapsedTime = 0, totalSteps = 0, lastFixedSteps = 0, lastSubSteps = 0, lastAlpha = 0;
  let backendSwitches = 0, gpuDispatches = 0, workerChunkDispatches = 0, disposed = false;

  if (workerJobSystem && typeof workerJobSystem.registerMainFallbackHandler === 'function') {
    workerJobSystem.registerMainFallbackHandler(jobType, (payload) => {
      const sliceTmp = new Float32Array(3);
      if (payload.stage === 0) runPredictAndCollideSlice(bufs, uniformFloat32, payload.start, payload.end, sliceTmp);
      else if (payload.stage === 1) runDistanceJacobiSlice(bufs, uniformFloat32, payload.start, payload.end, particleCount);
      else if (payload.stage === 2) runRigidAndSoftBodiesSlice(bufs, payload.start, payload.end);
      else runVelocityUpdateSlice(bufs, uniformFloat32, payload.start, payload.end, sliceTmp);
      return { processed: payload.end - payload.start };
    });
  }

  function ensureLinksCompiled() { if (!linksDirty) return; linksDirty = false; linkCount = compileDistanceAdjacencyLinks(constraints, particleCount, bufs, maxLinks); gpuStateDirty = true; }

  function addParticle({ x = 0, y = 1, z = 0, vx = 0, vy = 0, vz = 0, mass = 1, invMass = null, radius = 0.1, damping = 0.02, pinned = false, phaseId = 0, flags = 0, buoyant = false } = {}) {
    if (disposed || particleCount >= maxParticles) return -1;
    const idx = particleCount++, o = idx * 4;
    const effInvMass = pinned ? 0 : (invMass !== null && invMass !== undefined ? Math.max(0, finite(invMass, 1)) : (finite(mass, 1) > 0 ? 1 / finite(mass, 1) : 0));
    const px = finite(x, 0), py = finite(y, 1), pz = finite(z, 0), r = Math.max(0.01, finite(radius, 0.1));
    bufs.posInvMass[o] = px; bufs.posInvMass[o + 1] = py; bufs.posInvMass[o + 2] = pz; bufs.posInvMass[o + 3] = effInvMass;
    bufs.prevPosRadius[o] = px; bufs.prevPosRadius[o + 1] = py; bufs.prevPosRadius[o + 2] = pz; bufs.prevPosRadius[o + 3] = r;
    bufs.velDamping[o] = finite(vx, 0); bufs.velDamping[o + 1] = finite(vy, 0); bufs.velDamping[o + 2] = finite(vz, 0); bufs.velDamping[o + 3] = Math.max(0, finite(damping, 0.02));
    bufs.metaPhase[o] = (FT_PARTICLE_FLAG_ACTIVE | (pinned ? FT_PARTICLE_FLAG_PINNED : 0) | (buoyant ? FT_PARTICLE_FLAG_BUOYANT : 0) | (flags >>> 0)) >>> 0;
    bufs.metaPhase[o + 1] = Math.max(0, Math.trunc(finite(phaseId, 0))); bufs.metaPhase[o + 2] = 0; bufs.metaPhase[o + 3] = 0;
    gpuStateDirty = true;
    return idx;
  }

  function addDistanceConstraint(indexA, indexB, { restLength = null, compliance = 0.0005, active = true } = {}) {
    if (disposed || constraints.length >= maxDistConstraints) return -1;
    const a = Math.trunc(finite(indexA, -1)), b = Math.trunc(finite(indexB, -1));
    if (a < 0 || b < 0 || a >= particleCount || b >= particleCount || a === b) return -1;
    const rest = restLength !== null && restLength !== undefined ? Math.max(0.001, finite(restLength, 0.5))
      : Math.max(0.001, Math.hypot(bufs.posInvMass[a * 4] - bufs.posInvMass[b * 4], bufs.posInvMass[a * 4 + 1] - bufs.posInvMass[b * 4 + 1], bufs.posInvMass[a * 4 + 2] - bufs.posInvMass[b * 4 + 2]));
    constraints.push({ a, b, restLength: rest, compliance: Math.max(0, finite(compliance, 0.0005)), active: active !== false });
    linksDirty = true;
    return constraints.length - 1;
  }

  function addAdhesionBond(indexA, indexB, { restLength = null, compliance = 0.0015, breakStrain = 1.9, healRadius = null } = {}) {
    const cIdx = addDistanceConstraint(indexA, indexB, { restLength, compliance });
    if (cIdx < 0) return -1;
    const rec = constraints[cIdx];
    rec.breakStrain = Math.max(1.05, finite(breakStrain, 1.9));
    rec.healRadius = Math.max(rec.restLength * 0.5, finite(healRadius, rec.restLength * 1.25));
    adhesionBonds.push(rec);
    return adhesionBonds.length - 1;
  }

  function registerBody(startIndex, count, bodyType, opts) {
    if (disposed || bodyCount >= maxBodyCap || count < 3) return { bodyId: -1, restRadiusSum: 0 };
    const bodyId = bodyCount++;
    const restRadiusSum = writeParticleBodyStateSlot(bufs, bodyId, startIndex, count, bodyType, opts);
    if (bodyType === FT_PARTICLE_BODY_TYPES.RIGID_SHAPE_MATCHING) rigidBodyCount += 1;
    else if (bodyType === FT_PARTICLE_BODY_TYPES.SOFT_VOLUME) softBodyCount += 1;
    gpuStateDirty = true;
    return { bodyId, restRadiusSum };
  }

  const builderOps = { getParticleCount: () => particleCount, addParticle, addDistanceConstraint, addAdhesionBond, registerBody };
  const addRigidBoxCluster = (spec) => buildRigidBoxIntoStepper(builderOps, spec);
  const addSoftBodyCluster = (spec) => buildSoftBodyIntoStepper(builderOps, spec);
  const addClothGrid = (spec) => { const r = buildClothGridIntoStepper(builderOps, spec); clothConstraintCount += r.constraintCount; return r; };

  function setCapsules(list = []) {
    capsules = Array.isArray(list) ? list.slice(0, FT_PARTICLE_PHYSICS_MAX_CAPSULES).map((c) => ({
      ax: finite(c.a?.[0] ?? c.ax, 0), ay: finite(c.a?.[1] ?? c.ay, 0), az: finite(c.a?.[2] ?? c.az, 0),
      bx: finite(c.b?.[0] ?? c.bx, 0), by: finite(c.b?.[1] ?? c.by, 1), bz: finite(c.b?.[2] ?? c.bz, 0),
      radius: Math.max(0.01, finite(c.radius, 0.3)), active: c.active !== false,
    })) : [];
  }

  function setWaterCoupling(s = {}) {
    const w = env.water;
    if (s.enabled !== undefined) w.enabled = Boolean(s.enabled);
    if (s.surfaceY !== undefined) w.surfaceY = finite(s.surfaceY, w.surfaceY);
    if (s.buoyancyGain !== undefined) w.buoyancyGain = clamp(finite(s.buoyancyGain, 1.85), 0.1, 6);
    if (s.linearDrag !== undefined) w.linearDrag = clamp(finite(s.linearDrag, 1.8), 0, 20);
    if (s.quadraticDrag !== undefined) w.quadraticDrag = clamp(finite(s.quadraticDrag, 0.35), 0, 10);
    if (s.flowX !== undefined) w.flowX = finite(s.flowX, 0); if (s.flowZ !== undefined) w.flowZ = finite(s.flowZ, 0);
    if (s.waveAmp !== undefined) w.waveAmp = clamp(finite(s.waveAmp, 0), 0, 4); if (s.waveFreq !== undefined) w.waveFreq = clamp(finite(s.waveFreq, 0.5), 0.05, 8);
    if (s.sampler !== undefined) w.sampler = typeof s.sampler === 'function' ? s.sampler : null;
  }

  function setBackend(nextBackend, { gpuDevice: nextDevice = undefined } = {}) {
    if (disposed) return activeBackend;
    if (nextDevice !== undefined && nextDevice !== currentGpuDevice) {
      gpuDispatcher?.dispose(); currentGpuDevice = nextDevice;
      gpuDispatcher = currentGpuDevice ? createWebGpuParticlePhysicsDispatcher(currentGpuDevice, maxParticles, maxLinks, maxBodyCap) : null;
      gpuStateDirty = true;
    }
    const prev = activeBackend; requestedBackend = normalizeBackend(nextBackend);
    activeBackend = (requestedBackend === FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE && gpuDispatcher)
      ? FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE : FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB;
    if (activeBackend !== prev) { backendSwitches += 1; if (activeBackend === FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE) gpuStateDirty = true; }
    return activeBackend;
  }

  function prepareFixedStepUniforms() {
    if (adhesionBonds.length > 0) {
      const ev = evaluateBreakableAdhesionBonds(adhesionBonds, bufs.posInvMass);
      brokenBondEvents += ev.brokenDelta; healedBondEvents += ev.healedDelta;
      if (ev.changed) linksDirty = true;
    }
    ensureLinksCompiled();
    if (env.water.enabled && env.water.sampler) {
      const sample = env.water.sampler(particleCount > 0 ? bufs.posInvMass[0] : 0, particleCount > 0 ? bufs.posInvMass[2] : 0, elapsedTime);
      if (sample && typeof sample === 'object') {
        if (Number.isFinite(Number(sample.height))) env.water.surfaceY = Number(sample.height);
        if (Number.isFinite(Number(sample.flowX ?? sample.vx))) env.water.flowX = Number(sample.flowX ?? sample.vx);
        if (Number.isFinite(Number(sample.flowZ ?? sample.vz))) env.water.flowZ = Number(sample.flowZ ?? sample.vz);
      }
    }
    packParticlePhysicsUniforms({ ...env, substepDt: safeFixedDt / safeSubsteps, particleCount, capsules, linkCount, bodyCount, elapsedTime }, uniformFloat32);
  }

  function stepCpuChunkedSubsteps() {
    for (let s = 0; s < safeSubsteps; s += 1) {
      for (let st = 0; st < particleCount; st += safeChunkSize) runPredictAndCollideSlice(bufs, uniformFloat32, st, Math.min(particleCount, st + safeChunkSize), tmp3);
      for (let st = 0; st < particleCount; st += safeChunkSize) runDistanceJacobiSlice(bufs, uniformFloat32, st, Math.min(particleCount, st + safeChunkSize), particleCount);
      if (bodyCount > 0) runRigidAndSoftBodiesSlice(bufs, 0, bodyCount);
      for (let st = 0; st < particleCount; st += safeChunkSize) runVelocityUpdateSlice(bufs, uniformFloat32, st, Math.min(particleCount, st + safeChunkSize), tmp3);
    }
  }

  function step(frameDt, { commandEncoder = null } = {}) {
    if (disposed || particleCount === 0) return getTelemetrySnapshot();
    accumulator += clamp(finite(frameDt, 0), 0, safeFixedDt * safeMaxSub);
    let fixedCount = 0;
    while (accumulator >= safeFixedDt - 1e-9 && fixedCount < safeMaxSub) {
      accumulator = Math.max(0, accumulator - safeFixedDt);
      prepareFixedStepUniforms();
      if (activeBackend === FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE && gpuDispatcher) {
        if (gpuStateDirty) { gpuDispatcher.uploadState(bufs, particleCount, linkCount, bodyCount); gpuStateDirty = false; }
        gpuDispatches += gpuDispatcher.dispatchSubsteps(commandEncoder, uniformFloat32, particleCount, safeSubsteps, bodyCount);
        if (syncCpuMirror) stepCpuChunkedSubsteps();
      } else stepCpuChunkedSubsteps();
      elapsedTime += safeFixedDt; fixedCount += 1;
    }
    if (accumulator > safeFixedDt * safeMaxSub) accumulator = 0;
    lastFixedSteps = fixedCount; lastSubSteps = fixedCount * safeSubsteps; totalSteps += fixedCount;
    lastAlpha = clamp(accumulator / safeFixedDt, 0, 1);
    return getTelemetrySnapshot();
  }

  async function stepAsync(frameDt, { commandEncoder = null } = {}) {
    if (disposed || particleCount === 0 || activeBackend === FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE || !workerJobSystem || typeof workerJobSystem.enqueue !== 'function') {
      return step(frameDt, { commandEncoder });
    }
    accumulator += clamp(finite(frameDt, 0), 0, safeFixedDt * safeMaxSub);
    let fixedCount = 0;
    while (accumulator >= safeFixedDt - 1e-9 && fixedCount < safeMaxSub) {
      accumulator = Math.max(0, accumulator - safeFixedDt);
      prepareFixedStepUniforms();
      for (let s = 0; s < safeSubsteps; s += 1) {
        const stages = bodyCount > 0 ? [0, 1, 2, 3] : [0, 1, 3];
        for (const stage of stages) {
          const jobs = [];
          if (stage === 2) { jobs.push(workerJobSystem.enqueue(jobType, { stage: 2, start: 0, end: bodyCount })); workerChunkDispatches += 1; }
          else for (let st = 0; st < particleCount; st += safeChunkSize) { jobs.push(workerJobSystem.enqueue(jobType, { stage, start: st, end: Math.min(particleCount, st + safeChunkSize) })); workerChunkDispatches += 1; }
          await Promise.all(jobs);
        }
      }
      elapsedTime += safeFixedDt; fixedCount += 1;
    }
    if (accumulator > safeFixedDt * safeMaxSub) accumulator = 0;
    lastFixedSteps = fixedCount; lastSubSteps = fixedCount * safeSubsteps; totalSteps += fixedCount;
    lastAlpha = clamp(accumulator / safeFixedDt, 0, 1);
    return getTelemetrySnapshot();
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (disposed) return;
    const sx = finite(dx, 0), sy = finite(dy, 0), sz = finite(dz, 0);
    for (let i = 0; i < particleCount; i += 1) {
      const o = i * 4;
      bufs.posInvMass[o] += sx; bufs.posInvMass[o + 1] += sy; bufs.posInvMass[o + 2] += sz;
      bufs.prevPosRadius[o] += sx; bufs.prevPosRadius[o + 1] += sy; bufs.prevPosRadius[o + 2] += sz;
      bufs.posScratch[o] += sx; bufs.posScratch[o + 1] += sy; bufs.posScratch[o + 2] += sz;
    }
    for (let c = 0; c < capsules.length; c += 1) { capsules[c].ax += sx; capsules[c].ay += sy; capsules[c].az += sz; capsules[c].bx += sx; capsules[c].by += sy; capsules[c].bz += sz; }
    env.groundY += sy; if (env.water.enabled) env.water.surfaceY += sy; gpuStateDirty = true;
  }

  function getTelemetrySnapshot() {
    const gpuSt = gpuDispatcher?.getStats() || null;
    const cpuBytes = disposed ? 0 : (bufs.posInvMass.byteLength * 5 + bufs.metaPhase.byteLength + bufs.distanceLinks.byteLength + bufs.bodyStateData.byteLength + uniformFloat32.byteLength);
    return {
      schema: FT_PARTICLE_STEPPER_STATS_SCHEMA, requestedBackend, activeBackend,
      workerMode: workerJobSystem ? (workerJobSystem.getDiagnostics?.().workerMode || 'worker_injected') : 'sync_fallback',
      particleCount, capacity: maxParticles, constraintCount: constraints.length, capsuleCount: capsules.length,
      bodyCount, rigidBodyCount, softBodyCount, clothConstraintCount, adhesionBondCount: adhesionBonds.length,
      brokenBondEvents, healedBondEvents, waterCouplingEnabled: env.water.enabled,
      fixedDt: safeFixedDt, substeps: safeSubsteps, maxSubSteps: safeMaxSub,
      lastFixedSteps, lastSubSteps, alpha: Number(lastAlpha.toFixed(4)), totalSteps,
      backendSwitches, gpuDispatches, workerChunkDispatches,
      storageBufferCount: bodyCount > 0 ? FT_PARTICLE_EXTENDED_STORAGE_BUFFER_COUNT : FT_PARTICLE_PHYSICS_STORAGE_BUFFER_COUNT,
      bindGroupCreatesThisFrame: gpuSt ? gpuSt.bindGroupCreatesThisFrame : 0,
      bindGroupCreatesTotal: gpuSt ? gpuSt.totalBindGroupCreates : 0, cpuBytes, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true; gpuDispatcher?.dispose(); gpuDispatcher = null;
    constraints.length = 0; adhesionBonds.length = 0; capsules = []; particleCount = 0; linkCount = 0; bodyCount = 0; accumulator = 0;
  }

  return Object.freeze({
    addParticle, addDistanceConstraint, addAdhesionBond, addRigidBoxCluster, addSoftBodyCluster, addClothGrid,
    setCapsules, setWaterCoupling, setBackend, getBackend: () => activeBackend, step, stepAsync, applyOriginShift,
    setGravity: (g) => { if (Array.isArray(g)) env.gravity = [finite(g[0], 0), finite(g[1], -9.81), finite(g[2], 0)]; },
    setWind: (w) => { if (Array.isArray(w)) env.wind = [finite(w[0], 0), finite(w[1], 0), finite(w[2], 0)]; },
    setGround: ({ y, friction, restitution: rest } = {}) => { if (y !== undefined) env.groundY = finite(y, env.groundY); if (friction !== undefined) env.groundFriction = clamp(finite(friction, env.groundFriction), 0, 0.98); if (rest !== undefined) env.restitution = clamp(finite(rest, env.restitution), 0, 0.95); },
    getSoaBuffers: () => ({ ...bufs, uniformFloat32, particleCount, linkCount, bodyCount }), getTelemetrySnapshot, dispose,
  });
}
