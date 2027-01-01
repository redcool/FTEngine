// XpbdParticleSolver.js — L0 16B 对齐 SoA 统一粒子 XPBD 求解器编排门面（已按 KISS 拆解瘦身 <=315L · 100% 零回归 · 零 DOM/Three/跨模块 import）。
// 子单元：XpbdRotationAndShapeMath.js（极分解+距离/刚体簇）+ XpbdFluidAndCollisionKernels.js（空间哈希+PBF流体+胶囊碰撞）+ FtParticlePhysicsStepper.js（双端 Compute 步进器）。

import { evaluateForceFieldsSum } from './ForceFieldMath.js';
import { solveDistancePairPos64, solveShapeClustersPos64 } from './XpbdRotationAndShapeMath.js';
import {
  XPBD_HASH_TABLE_SIZE,
  rebuildXpbdSpatialHash,
  solvePbfFluidDensityKernel,
  solveXpbdCollisionsAndCapsules,
} from './XpbdFluidAndCollisionKernels.js';
import { createFtParticlePhysicsStepper } from './FtParticlePhysicsStepper.js';

export const XPBD_PARTICLE_STRIDE_BYTES = 16;

export const XPBD_PARTICLE_FLAGS = Object.freeze({
  ACTIVE: 1 << 0,
  PINNED: 1 << 1,
  FLUID: 1 << 2,
  STICKY_CELL: 1 << 3,
  SHAPE_MATCHED: 1 << 4,
  CLOTH: 1 << 5,
});

/** WebGPU WGSL Compute 同源 16B 对齐 SoA 缓冲契约（与 CPU TypedArray 比特布局 1:1 一致）。 */
export const WGSL_XPBD_PARTICLE_COMPUTE_SNIPPET = /* wgsl */ `
struct XpbdSimUniforms {
  gravityAndDt: vec4<f32>,
  paramsAndCount: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uSim: XpbdSimUniforms;
@group(0) @binding(1) var<storage, read_write> posInvMass: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> prevPosRadius: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> velDamping: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> metaPhase: array<vec4<u32>>;

@compute @workgroup_size(64)
fn xpbdPredictMain(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= u32(uSim.paramsAndCount.z)) { return; }
  let pm = posInvMass[i];
  if (pm.w <= 0.0) { return; }
  let dt = uSim.gravityAndDt.w;
  var vd = velDamping[i];
  vd = vec4<f32>((vd.xyz + uSim.gravityAndDt.xyz * dt) * max(0.0, 1.0 - vd.w * dt), vd.w);
  prevPosRadius[i] = vec4<f32>(pm.xyz, prevPosRadius[i].w);
  posInvMass[i] = vec4<f32>(pm.xyz + vd.xyz * dt, pm.w);
  velDamping[i] = vd;
}
`;

function sanitizeFinite(v, fallback = 0) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }

/** 创建 16B 对齐 SoA 统一粒子 XPBD 求解器（支持距离/弯曲/粘结自愈/Shape-Matching/PBF 流体，且可桥接 FtParticlePhysicsStepper）。 */
export function createXpbdParticleSolver(options = {}) {
  const maxParticles = Math.max(16, Math.floor(Number(options.maxParticles) || 2048));
  const defaultSubsteps = Math.max(1, Math.min(8, Math.floor(Number(options.substeps) || 2)));
  const gravity = Array.isArray(options.gravity)
    ? [sanitizeFinite(options.gravity[0], 0), sanitizeFinite(options.gravity[1], -9.81), sanitizeFinite(options.gravity[2], 0)]
    : [0, -9.81, 0];
  let groundY = options.groundY !== undefined ? sanitizeFinite(options.groundY, 0) : 0;
  const groundFriction = Math.max(0, Math.min(1, sanitizeFinite(options.groundFriction, 0.35)));
  const invCellSize = 1 / Math.max(0.15, sanitizeFinite(options.cellSize, 0.45));
  const enableParticleCollisions = options.enableParticleCollisions !== false;

  const posInvMass = new Float32Array(maxParticles * 4);
  const prevPosRadius = new Float32Array(maxParticles * 4);
  const velDamping = new Float32Array(maxParticles * 4);
  const metaPhase = new Uint32Array(maxParticles * 4);
  const pos64 = new Float64Array(maxParticles * 3);
  const prevPos64 = new Float64Array(maxParticles * 3);
  const cellHead = new Int32Array(XPBD_HASH_TABLE_SIZE);
  const particleNext = new Int32Array(maxParticles);
  const pbfLambda = new Float32Array(maxParticles);
  const pbfDeltaPos = new Float32Array(maxParticles * 3);

  let particleCount = 0, simTimeSeconds = 0, totalOriginShiftX = 0, totalOriginShiftY = 0, totalOriginShiftZ = 0;
  let brokenBondEvents = 0, healedBondEvents = 0, lastStepMs = 0;
  const distanceConstraints = [], bendingConstraints = [], adhesionBonds = [], shapeClusters = [];
  const fluidConfigs = new Map(), autoHealGroups = new Map();
  const capsuleColliders = [], forceFields = [];
  const tmpForce = { x: 0, y: 0, z: 0 }, tmpCov = new Float64Array(9), tmpRot = new Float64Array(9);

  function syncParticleToF32(idx) {
    const o4 = idx * 4, o3 = idx * 3;
    posInvMass[o4] = pos64[o3]; posInvMass[o4 + 1] = pos64[o3 + 1]; posInvMass[o4 + 2] = pos64[o3 + 2];
    prevPosRadius[o4] = prevPos64[o3]; prevPosRadius[o4 + 1] = prevPos64[o3 + 1]; prevPosRadius[o4 + 2] = prevPos64[o3 + 2];
  }

  function addParticle({
    x = 0, y = 0, z = 0, vx = 0, vy = 0, vz = 0, mass = 1.0, invMass = undefined,
    radius = 0.14, damping = 0.08, phaseId = 0, groupId = 0, materialId = 0, flags = XPBD_PARTICLE_FLAGS.ACTIVE,
  } = {}) {
    if (particleCount >= maxParticles) throw new Error(`XpbdParticleSolver 已达粒子上限 maxParticles=${maxParticles}`);
    const idx = particleCount++, o3 = idx * 3, o4 = idx * 4;
    const resolvedInvMass = invMass !== undefined ? Math.max(0, sanitizeFinite(invMass, 1)) : (mass <= 0 ? 0 : 1 / Math.max(1e-4, sanitizeFinite(mass, 1)));
    const px = sanitizeFinite(x, 0), py = sanitizeFinite(y, 0), pz = sanitizeFinite(z, 0);
    pos64[o3] = px; pos64[o3 + 1] = py; pos64[o3 + 2] = pz;
    prevPos64[o3] = px; prevPos64[o3 + 1] = py; prevPos64[o3 + 2] = pz;
    posInvMass[o4] = px; posInvMass[o4 + 1] = py; posInvMass[o4 + 2] = pz; posInvMass[o4 + 3] = resolvedInvMass;
    prevPosRadius[o4] = px; prevPosRadius[o4 + 1] = py; prevPosRadius[o4 + 2] = pz; prevPosRadius[o4 + 3] = Math.max(0.01, sanitizeFinite(radius, 0.14));
    velDamping[o4] = sanitizeFinite(vx, 0); velDamping[o4 + 1] = sanitizeFinite(vy, 0); velDamping[o4 + 2] = sanitizeFinite(vz, 0); velDamping[o4 + 3] = Math.max(0, sanitizeFinite(damping, 0.08));
    metaPhase[o4] = phaseId >>> 0; metaPhase[o4 + 1] = groupId >>> 0; metaPhase[o4 + 2] = materialId >>> 0;
    metaPhase[o4 + 3] = (flags | XPBD_PARTICLE_FLAGS.ACTIVE | (resolvedInvMass === 0 ? XPBD_PARTICLE_FLAGS.PINNED : 0)) >>> 0;
    return idx;
  }

  function setParticlePosition(idx, x, y, z, resetVelocity = false) {
    if (idx < 0 || idx >= particleCount) return;
    const o3 = idx * 3, o4 = idx * 4;
    const px = sanitizeFinite(x, pos64[o3]), py = sanitizeFinite(y, pos64[o3 + 1]), pz = sanitizeFinite(z, pos64[o3 + 2]);
    pos64[o3] = px; pos64[o3 + 1] = py; pos64[o3 + 2] = pz;
    if (resetVelocity) { prevPos64[o3] = px; prevPos64[o3 + 1] = py; prevPos64[o3 + 2] = pz; velDamping[o4] = 0; velDamping[o4 + 1] = 0; velDamping[o4 + 2] = 0; }
    syncParticleToF32(idx);
  }

  function setParticleVelocity(idx, vx, vy, vz) {
    if (idx < 0 || idx >= particleCount) return;
    const o4 = idx * 4;
    velDamping[o4] = sanitizeFinite(vx, 0); velDamping[o4 + 1] = sanitizeFinite(vy, 0); velDamping[o4 + 2] = sanitizeFinite(vz, 0);
  }

  const getParticlePosition = (idx) => [pos64[idx * 3], pos64[idx * 3 + 1], pos64[idx * 3 + 2]];
  const getParticleVelocity = (idx) => [velDamping[idx * 4], velDamping[idx * 4 + 1], velDamping[idx * 4 + 2]];
  const pairDist = (i, j) => Math.max(1e-4, Math.hypot(pos64[i * 3] - pos64[j * 3], pos64[i * 3 + 1] - pos64[j * 3 + 1], pos64[i * 3 + 2] - pos64[j * 3 + 2]));

  function addDistanceConstraint(i, j, restLength = null, compliance = 0.0001) {
    const rec = { i, j, restLength: restLength !== null ? Math.max(1e-4, sanitizeFinite(restLength, 0.2)) : pairDist(i, j), compliance: Math.max(0, sanitizeFinite(compliance, 0.0001)) };
    distanceConstraints.push(rec); return rec;
  }

  function addBendingConstraint(i, j, restLength = null, compliance = 0.015) {
    const rec = { i, j, restLength: restLength !== null ? Math.max(1e-4, sanitizeFinite(restLength, 0.4)) : pairDist(i, j), compliance: Math.max(0, sanitizeFinite(compliance, 0.015)) };
    bendingConstraints.push(rec); return rec;
  }

  function addAdhesionBond(i, j, restLength = null, bondOptions = {}) {
    const rl = restLength !== null ? Math.max(1e-4, sanitizeFinite(restLength, 0.35)) : pairDist(i, j);
    const rec = {
      i, j, restLength: rl, compliance: Math.max(0, sanitizeFinite(bondOptions.compliance, 0.002)),
      breakStrain: Math.max(1.05, sanitizeFinite(bondOptions.breakStrain, 1.85)),
      healRadius: Math.max(rl * 0.5, sanitizeFinite(bondOptions.healRadius, rl * 1.25)), active: bondOptions.active !== false,
    };
    adhesionBonds.push(rec); return rec;
  }

  function configureAutoHealingGroup(groupId, cfg = {}) {
    autoHealGroups.set(groupId >>> 0, {
      healRadius: Math.max(0.1, sanitizeFinite(cfg.healRadius, 0.55)),
      compliance: Math.max(0, sanitizeFinite(cfg.compliance, 0.002)), breakStrain: Math.max(1.05, sanitizeFinite(cfg.breakStrain, 1.85)),
    });
  }

  function addShapeMatchingCluster(indices, clusterOptions = {}) {
    if (!Array.isArray(indices) || indices.length < 3) throw new Error('addShapeMatchingCluster 至少需要 3 个粒子');
    let totalMass = 0, cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < indices.length; k += 1) {
      const idx = indices[k], invM = posInvMass[idx * 4 + 3], m = invM > 0 ? 1 / invM : 1.0;
      totalMass += m; cx += pos64[idx * 3] * m; cy += pos64[idx * 3 + 1] * m; cz += pos64[idx * 3 + 2] * m;
    }
    cx /= totalMass; cy /= totalMass; cz /= totalMass;
    const restOffsets = new Float64Array(indices.length * 3);
    for (let k = 0; k < indices.length; k += 1) {
      const idx = indices[k];
      restOffsets[k * 3] = pos64[idx * 3] - cx; restOffsets[k * 3 + 1] = pos64[idx * 3 + 1] - cy; restOffsets[k * 3 + 2] = pos64[idx * 3 + 2] - cz;
      metaPhase[idx * 4 + 3] = (metaPhase[idx * 4 + 3] | XPBD_PARTICLE_FLAGS.SHAPE_MATCHED) >>> 0;
    }
    const cluster = {
      id: String(clusterOptions.id || `cluster_${shapeClusters.length}`), indices: Int32Array.from(indices), restOffsets,
      totalMass, stiffness: Math.max(0.05, Math.min(1.0, sanitizeFinite(clusterOptions.stiffness, 0.88))), quat: new Float32Array([0, 0, 0, 1]),
    };
    shapeClusters.push(cluster); return cluster;
  }

  function configureFluidGroup(groupId, cfg = {}) {
    const h = Math.max(0.15, sanitizeFinite(cfg.smoothingRadius, 0.42)), h2 = h * h;
    fluidConfigs.set(groupId >>> 0, {
      restDensity: Math.max(0.5, sanitizeFinite(cfg.restDensity, 12.0)), h, h2,
      poly6Coeff: 315 / (64 * Math.PI * Math.pow(h, 9)), spikyCoeff: -45 / (Math.PI * Math.pow(h, 6)),
      compliance: Math.max(1e-5, sanitizeFinite(cfg.compliance, 0.002)), surfaceTension: Math.max(0, sanitizeFinite(cfg.surfaceTension, 0.001)),
    });
  }

  function setCapsuleColliders(capsules) {
    capsuleColliders.length = 0;
    if (!Array.isArray(capsules)) return;
    for (let i = 0; i < capsules.length; i += 1) {
      const c = capsules[i]; if (!c) continue;
      const s = Array.isArray(c.start) ? c.start : [c.start?.x || 0, c.start?.y || 0, c.start?.z || 0];
      const e = Array.isArray(c.end) ? c.end : [c.end?.x || 0, c.end?.y || 1, c.end?.z || 0];
      capsuleColliders.push({
        id: String(c.id || `cap_${i}`), sx: sanitizeFinite(s[0], 0), sy: sanitizeFinite(s[1], 0), sz: sanitizeFinite(s[2], 0),
        ex: sanitizeFinite(e[0], 0), ey: sanitizeFinite(e[1], 1), ez: sanitizeFinite(e[2], 0), radius: Math.max(0.05, sanitizeFinite(c.radius, 0.35)),
      });
    }
  }

  function setForceFields(fields) { forceFields.length = 0; if (Array.isArray(fields)) for (const f of fields) if (f) forceFields.push(f); }

  function step(deltaSeconds = 1 / 60, substepsOverride = null) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const dt = Math.max(1 / 240, Math.min(0.05, sanitizeFinite(deltaSeconds, 1 / 60)));
    const substeps = Math.max(1, Math.min(8, Math.floor(substepsOverride || defaultSubsteps)));
    const subDt = dt / substeps, invSubDt = 1 / subDt, invSubDtSq = invSubDt * invSubDt;
    const hasFields = forceFields.length > 0, needSpatialHash = enableParticleCollisions || fluidConfigs.size > 0;

    for (let s = 0; s < substeps; s += 1) {
      simTimeSeconds += subDt;
      for (let i = 0; i < particleCount; i += 1) {
        const o4 = i * 4, o3 = i * 3, invM = posInvMass[o4 + 3];
        prevPos64[o3] = pos64[o3]; prevPos64[o3 + 1] = pos64[o3 + 1]; prevPos64[o3 + 2] = pos64[o3 + 2];
        if (invM <= 0) continue;
        let ax = gravity[0], ay = gravity[1], az = gravity[2];
        if (hasFields) {
          evaluateForceFieldsSum(forceFields, pos64[o3], pos64[o3 + 1], pos64[o3 + 2], velDamping[o4], velDamping[o4 + 1], velDamping[o4 + 2], simTimeSeconds, tmpForce);
          ax += tmpForce.x; ay += tmpForce.y; az += tmpForce.z;
        }
        const damp = Math.max(0, 1 - velDamping[o4 + 3] * subDt);
        velDamping[o4] = (velDamping[o4] + ax * subDt) * damp;
        velDamping[o4 + 1] = (velDamping[o4 + 1] + ay * subDt) * damp;
        velDamping[o4 + 2] = (velDamping[o4 + 2] + az * subDt) * damp;
        pos64[o3] += velDamping[o4] * subDt; pos64[o3 + 1] += velDamping[o4 + 1] * subDt; pos64[o3 + 2] += velDamping[o4 + 2] * subDt;
      }
      if (needSpatialHash) rebuildXpbdSpatialHash(particleCount, pos64, invCellSize, cellHead, particleNext);
      for (let c = 0; c < distanceConstraints.length; c += 1) solveDistancePairPos64(pos64, posInvMass, distanceConstraints[c].i, distanceConstraints[c].j, distanceConstraints[c].restLength, distanceConstraints[c].compliance, invSubDtSq);
      for (let c = 0; c < bendingConstraints.length; c += 1) solveDistancePairPos64(pos64, posInvMass, bendingConstraints[c].i, bendingConstraints[c].j, bendingConstraints[c].restLength, bendingConstraints[c].compliance, invSubDtSq);
      for (let c = 0; c < adhesionBonds.length; c += 1) {
        const b = adhesionBonds[c], d = pairDist(b.i, b.j);
        if (b.active) {
          if (d > b.restLength * b.breakStrain) { b.active = false; brokenBondEvents += 1; }
          else solveDistancePairPos64(pos64, posInvMass, b.i, b.j, b.restLength, b.compliance, invSubDtSq);
        } else if (d <= b.healRadius) {
          b.active = true; healedBondEvents += 1; solveDistancePairPos64(pos64, posInvMass, b.i, b.j, b.restLength, b.compliance, invSubDtSq);
        }
      }
      if (shapeClusters.length > 0) solveShapeClustersPos64(shapeClusters, pos64, posInvMass, tmpCov, tmpRot);
      if (fluidConfigs.size > 0) solvePbfFluidDensityKernel({ particleCount, pos64, posInvMass, metaPhase, fluidConfigs, fluidFlag: XPBD_PARTICLE_FLAGS.FLUID, invCellSize, cellHead, particleNext, pbfLambda, pbfDeltaPos, invDtSq: invSubDtSq });
      solveXpbdCollisionsAndCapsules({ particleCount, pos64, prevPos64, posInvMass, prevPosRadius, metaPhase, enableParticleCollisions, invCellSize, cellHead, particleNext, groundY, groundFriction, capsuleColliders });
      for (let i = 0; i < particleCount; i += 1) {
        const o4 = i * 4, o3 = i * 3;
        if (posInvMass[o4 + 3] <= 0) { velDamping[o4] = 0; velDamping[o4 + 1] = 0; velDamping[o4 + 2] = 0; continue; }
        velDamping[o4] = (pos64[o3] - prevPos64[o3]) * invSubDt;
        velDamping[o4 + 1] = (pos64[o3 + 1] - prevPos64[o3 + 1]) * invSubDt;
        velDamping[o4 + 2] = (pos64[o3 + 2] - prevPos64[o3 + 2]) * invSubDt;
      }
    }
    for (let i = 0; i < particleCount; i += 1) syncParticleToF32(i);
    lastStepMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    return lastStepMs;
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0), sy = sanitizeFinite(dy, 0), sz = sanitizeFinite(dz, 0);
    if (sx === 0 && sy === 0 && sz === 0) return;
    totalOriginShiftX += sx; totalOriginShiftY += sy; totalOriginShiftZ += sz; groundY += sy;
    for (let i = 0; i < particleCount; i += 1) {
      const o3 = i * 3;
      pos64[o3] += sx; pos64[o3 + 1] += sy; pos64[o3 + 2] += sz;
      prevPos64[o3] += sx; prevPos64[o3 + 1] += sy; prevPos64[o3 + 2] += sz;
      syncParticleToF32(i);
    }
    for (let c = 0; c < capsuleColliders.length; c += 1) {
      capsuleColliders[c].sx += sx; capsuleColliders[c].sy += sy; capsuleColliders[c].sz += sz;
      capsuleColliders[c].ex += sx; capsuleColliders[c].ey += sy; capsuleColliders[c].ez += sz;
    }
  }

  function clearParticles() {
    particleCount = 0; distanceConstraints.length = 0; bendingConstraints.length = 0; adhesionBonds.length = 0; shapeClusters.length = 0;
    brokenBondEvents = 0; healedBondEvents = 0;
    posInvMass.fill(0); prevPosRadius.fill(0); velDamping.fill(0); metaPhase.fill(0); pos64.fill(0); prevPos64.fill(0);
  }

  const getActiveAdhesionBondCount = () => adhesionBonds.reduce((acc, b) => acc + (b.active ? 1 : 0), 0);
  const getGpuBufferBytes = () => posInvMass.byteLength + prevPosRadius.byteLength + velDamping.byteLength + metaPhase.byteLength;

  /** 桥接独立可插拔双端粒子物理步进器（WebGPU Compute 默认 ↔ CPU WorkerJobSystem），共享相同环境参数。 */
  function createDualBackendStepper(stepperOpts = {}) {
    return createFtParticlePhysicsStepper({ capacity: maxParticles, substeps: Math.max(2, Math.min(6, defaultSubsteps)), gravity, groundY, groundFriction, ...stepperOpts });
  }

  function getDiagnostics() {
    return {
      maxParticles, particleCount, strideBytes: XPBD_PARTICLE_STRIDE_BYTES, gpuBufferBytes: getGpuBufferBytes(),
      distanceConstraintCount: distanceConstraints.length, bendingConstraintCount: bendingConstraints.length,
      adhesionBondCount: adhesionBonds.length, activeAdhesionBondCount: getActiveAdhesionBondCount(),
      brokenBondEvents, healedBondEvents, shapeClusterCount: shapeClusters.length, fluidGroupCount: fluidConfigs.size,
      capsuleColliderCount: capsuleColliders.length, forceFieldCount: forceFields.length, lastStepMs,
      totalOriginShift: [totalOriginShiftX, totalOriginShiftY, totalOriginShiftZ],
    };
  }

  return {
    buffers: { posInvMass, prevPosRadius, velDamping, metaPhase },
    addParticle, setParticlePosition, setParticleVelocity, getParticlePosition, getParticleVelocity,
    addDistanceConstraint, addBendingConstraint, addAdhesionBond, configureAutoHealingGroup,
    addShapeMatchingCluster, configureFluidGroup, setCapsuleColliders, setForceFields,
    step, applyOriginShift, clearParticles, getActiveAdhesionBondCount, getGpuBufferBytes, getDiagnostics,
    createDualBackendStepper,
    get particleCount() { return particleCount; },
  };
}
