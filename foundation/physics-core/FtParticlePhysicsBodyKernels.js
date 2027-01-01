// FtParticlePhysicsBodyKernels.js — L0 刚体(Shape-Matching)/体积柔体/布料网格/可断裂粘结 CPU 1:1 算子与构建器（零 DOM/Three/跨模块 · <=220L）。

import { extractRotation3x3 } from './XpbdRotationAndShapeMath.js';
import { FT_PARTICLE_BODY_STRIDE_FLOATS, FT_PARTICLE_BODY_TYPES } from './FtParticlePhysicsBodyWgsl.js';
import { FT_PARTICLE_FLAG_CLOTH, FT_PARTICLE_FLAG_RIGID, FT_PARTICLE_FLAG_SOFT } from './FtParticlePhysicsCpuKernels.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const finite = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };

/** 与 WGSL csSolveRigidAndSoftBodies 1:1 数值同源的刚体+柔体分块算子（支持单线程与 WorkerJobSystem 并发分块）。 */
export function runRigidAndSoftBodiesSlice(bufs, bodyStart, bodyEnd) {
  const { posScratch, bodyRestAndMeta, bodyStateData } = bufs;
  const cov = new Float32Array(9), rot = new Float32Array(9), quat = new Float32Array(4);
  for (let bIdx = bodyStart; bIdx < bodyEnd; bIdx += 1) {
    const base = bIdx * FT_PARTICLE_BODY_STRIDE_FLOATS;
    const startIdx = Math.trunc(Math.max(0, bodyStateData[base]));
    const count = Math.trunc(Math.max(0, bodyStateData[base + 1]));
    const bodyType = Math.trunc(Math.max(0, bodyStateData[base + 2]));
    const stiffness = clamp(bodyStateData[base + 3], 0.01, 1.0);
    if (count < 3) continue;

    let comX = 0, comY = 0, comZ = 0, totalMass = 0;
    for (let k = 0; k < count; k += 1) {
      const o = (startIdx + k) * 4, invM = posScratch[o + 3], m = invM > 1e-6 ? 1 / invM : 1.0;
      comX += posScratch[o] * m; comY += posScratch[o + 1] * m; comZ += posScratch[o + 2] * m; totalMass += m;
    }
    if (totalMass <= 1e-6) continue;
    comX /= totalMass; comY /= totalMass; comZ /= totalMass;
    bodyStateData[base + 4] = comX; bodyStateData[base + 5] = comY; bodyStateData[base + 6] = comZ; bodyStateData[base + 7] = totalMass;

    if (bodyType === FT_PARTICLE_BODY_TYPES.RIGID_SHAPE_MATCHING) {
      cov.fill(0);
      for (let k = 0; k < count; k += 1) {
        const o = (startIdx + k) * 4, invM = posScratch[o + 3], m = invM > 1e-6 ? 1 / invM : 1.0;
        const px = posScratch[o] - comX, py = posScratch[o + 1] - comY, pz = posScratch[o + 2] - comZ;
        const qx = bodyRestAndMeta[o], qy = bodyRestAndMeta[o + 1], qz = bodyRestAndMeta[o + 2];
        cov[0] += m * px * qx; cov[1] += m * px * qy; cov[2] += m * px * qz;
        cov[3] += m * py * qx; cov[4] += m * py * qy; cov[5] += m * py * qz;
        cov[6] += m * pz * qx; cov[7] += m * pz * qy; cov[8] += m * pz * qz;
      }
      quat[0] = bodyStateData[base + 8]; quat[1] = bodyStateData[base + 9]; quat[2] = bodyStateData[base + 10]; quat[3] = bodyStateData[base + 11];
      extractRotation3x3(cov, quat, rot, 5);
      bodyStateData[base + 8] = quat[0]; bodyStateData[base + 9] = quat[1]; bodyStateData[base + 10] = quat[2]; bodyStateData[base + 11] = quat[3];
      for (let k = 0; k < count; k += 1) {
        const o = (startIdx + k) * 4;
        if (posScratch[o + 3] <= 0) continue;
        const qx = bodyRestAndMeta[o], qy = bodyRestAndMeta[o + 1], qz = bodyRestAndMeta[o + 2];
        const gx = comX + rot[0] * qx + rot[1] * qy + rot[2] * qz;
        const gy = comY + rot[3] * qx + rot[4] * qy + rot[5] * qz;
        const gz = comZ + rot[6] * qx + rot[7] * qy + rot[8] * qz;
        posScratch[o] += (gx - posScratch[o]) * stiffness;
        posScratch[o + 1] += (gy - posScratch[o + 1]) * stiffness;
        posScratch[o + 2] += (gz - posScratch[o + 2]) * stiffness;
      }
    } else if (bodyType === FT_PARTICLE_BODY_TYPES.SOFT_VOLUME) {
      const restRadiusSum = Math.max(1e-4, bodyStateData[base + 12]), volStiff = clamp(bodyStateData[base + 13], 0, 1);
      let curRadiusSum = 0;
      for (let k = 0; k < count; k += 1) {
        const o = (startIdx + k) * 4;
        curRadiusSum += Math.hypot(posScratch[o] - comX, posScratch[o + 1] - comY, posScratch[o + 2] - comZ);
      }
      const volErr = clamp((restRadiusSum - curRadiusSum) / Math.max(curRadiusSum, 1e-4), -0.5, 1.5);
      bodyStateData[base + 14] = curRadiusSum / restRadiusSum;
      for (let k = 0; k < count; k += 1) {
        const o = (startIdx + k) * 4;
        if (posScratch[o + 3] <= 0) continue;
        const rx = posScratch[o] - comX, ry = posScratch[o + 1] - comY, rz = posScratch[o + 2] - comZ, dist = Math.hypot(rx, ry, rz);
        const restR = Math.max(0.02, bodyRestAndMeta[o + 3]);
        let dx, dy, dz;
        if (dist > 1e-5) { dx = rx / dist; dy = ry / dist; dz = rz / dist; }
        else { const bx = bodyRestAndMeta[o], by = bodyRestAndMeta[o + 1] + 1e-4, bz = bodyRestAndMeta[o + 2], bl = Math.hypot(bx, by, bz) || 1; dx = bx / bl; dy = by / bl; dz = bz / bl; }
        const scale = volErr * restR * volStiff;
        posScratch[o] += dx * scale; posScratch[o + 1] += dy * scale; posScratch[o + 2] += dz * scale;
      }
    }
  }
}

/** 评估柔体可断裂与近距自愈粘结键状态变化，返回是否需重建距离邻接表。 */
export function evaluateBreakableAdhesionBonds(adhesionBonds, posInvMass) {
  let changed = false, brokenDelta = 0, healedDelta = 0;
  for (let i = 0; i < adhesionBonds.length; i += 1) {
    const b = adhesionBonds[i], oA = b.a * 4, oB = b.b * 4;
    const dist = Math.hypot(posInvMass[oA] - posInvMass[oB], posInvMass[oA + 1] - posInvMass[oB + 1], posInvMass[oA + 2] - posInvMass[oB + 2]);
    if (b.active && dist > b.restLength * b.breakStrain) { b.active = false; changed = true; brokenDelta += 1; }
    else if (!b.active && dist <= b.healRadius) { b.active = true; changed = true; healedDelta += 1; }
  }
  return { changed, brokenDelta, healedDelta };
}

/** 初始化连续区间粒子刚体或体积柔体的静息偏移与状态槽（写入 bodyRestAndMeta 与 bodyStateData）。 */
export function writeParticleBodyStateSlot(bufs, bodyId, startIndex, count, bodyType, { stiffness = 0.92, volumeStiffness = 0.65 } = {}) {
  let comX = 0, comY = 0, comZ = 0, totalMass = 0;
  for (let k = 0; k < count; k += 1) {
    const o = (startIndex + k) * 4, invM = bufs.posInvMass[o + 3], m = invM > 1e-6 ? 1 / invM : 1;
    comX += bufs.posInvMass[o] * m; comY += bufs.posInvMass[o + 1] * m; comZ += bufs.posInvMass[o + 2] * m; totalMass += m;
  }
  comX /= totalMass; comY /= totalMass; comZ /= totalMass;
  let restRadiusSum = 0;
  for (let k = 0; k < count; k += 1) {
    const o = (startIndex + k) * 4;
    const rx = bufs.posInvMass[o] - comX, ry = bufs.posInvMass[o + 1] - comY, rz = bufs.posInvMass[o + 2] - comZ, rr = Math.hypot(rx, ry, rz);
    bufs.bodyRestAndMeta[o] = rx; bufs.bodyRestAndMeta[o + 1] = ry; bufs.bodyRestAndMeta[o + 2] = rz; bufs.bodyRestAndMeta[o + 3] = rr;
    restRadiusSum += rr;
  }
  const b = bodyId * FT_PARTICLE_BODY_STRIDE_FLOATS;
  bufs.bodyStateData[b] = startIndex; bufs.bodyStateData[b + 1] = count; bufs.bodyStateData[b + 2] = bodyType; bufs.bodyStateData[b + 3] = clamp(finite(stiffness, 0.92), 0.05, 1);
  bufs.bodyStateData[b + 4] = comX; bufs.bodyStateData[b + 5] = comY; bufs.bodyStateData[b + 6] = comZ; bufs.bodyStateData[b + 7] = totalMass;
  bufs.bodyStateData[b + 8] = 0; bufs.bodyStateData[b + 9] = 0; bufs.bodyStateData[b + 10] = 0; bufs.bodyStateData[b + 11] = 1;
  bufs.bodyStateData[b + 12] = Math.max(0.05, restRadiusSum); bufs.bodyStateData[b + 13] = clamp(finite(volumeStiffness, 0.65), 0, 1); bufs.bodyStateData[b + 14] = 1; bufs.bodyStateData[b + 15] = 0;
  return Math.max(0.05, restRadiusSum);
}

/** 构造 8 角点粒子刚体箱体、14 点壳层体积柔体与布料三类约束网格的统一组合工厂。 */
export function buildRigidBoxIntoStepper(ops, { center = [0, 1.5, 0], halfExtents = [0.35, 0.35, 0.35], stiffness = 0.94, mass = 1.0, radius = 0.14, damping = 0.03, buoyant = true } = {}) {
  const [hx = 0.35, hy = 0.35, hz = 0.35] = halfExtents;
  const startIndex = ops.getParticleCount(), indices = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const idx = ops.addParticle({ x: center[0] + sx * hx, y: center[1] + sy * hy, z: center[2] + sz * hz, mass, radius, damping, flags: FT_PARTICLE_FLAG_RIGID, buoyant });
    if (idx >= 0) indices.push(idx);
  }
  const { bodyId } = ops.registerBody(startIndex, indices.length, FT_PARTICLE_BODY_TYPES.RIGID_SHAPE_MATCHING, { stiffness });
  return { bodyId, startIndex, count: indices.length, indices };
}

export function buildSoftBodyIntoStepper(ops, { center = [0, 1.6, 0], radius = 0.5, volumeStiffness = 0.72, compliance = 0.0008, mass = 1.0, particleRadius = 0.1, breakStrain = 0, healRadius = null, buoyant = true } = {}) {
  const r = Math.max(0.1, radius), d = r / Math.sqrt(3);
  const offsets = [[r, 0, 0], [-r, 0, 0], [0, r, 0], [0, -r, 0], [0, 0, r], [0, 0, -r], [-d, -d, -d], [d, -d, -d], [-d, d, -d], [d, d, -d], [-d, -d, d], [d, -d, d], [-d, d, d], [d, d, d]];
  const startIndex = ops.getParticleCount(), indices = [];
  for (const off of offsets) {
    const idx = ops.addParticle({ x: center[0] + off[0], y: center[1] + off[1], z: center[2] + off[2], mass, radius: particleRadius, damping: 0.04, flags: FT_PARTICLE_FLAG_SOFT, buoyant });
    if (idx >= 0) indices.push(idx);
  }
  const maxEdge = r * 1.48;
  for (let i = 0; i < indices.length; i += 1) {
    for (let j = i + 1; j < indices.length; j += 1) {
      const dist = Math.hypot(offsets[i][0] - offsets[j][0], offsets[i][1] - offsets[j][1], offsets[i][2] - offsets[j][2]);
      if (dist <= maxEdge) {
        if (breakStrain > 1.05) ops.addAdhesionBond(indices[i], indices[j], { restLength: dist, compliance, breakStrain, healRadius });
        else ops.addDistanceConstraint(indices[i], indices[j], { restLength: dist, compliance });
      }
    }
  }
  const { bodyId, restRadiusSum } = ops.registerBody(startIndex, indices.length, FT_PARTICLE_BODY_TYPES.SOFT_VOLUME, { volumeStiffness });
  return { bodyId, startIndex, count: indices.length, indices, restRadiusSum };
}

export function buildClothGridIntoStepper(ops, { cols = 6, rows = 6, spacing = 0.18, origin = [0, 2.2, 0], pinTopRow = true, stretchCompliance = 0.0002, shearCompliance = 0.0008, bendingCompliance = 0.012, radius = 0.06, mass = 0.4, buoyant = false } = {}) {
  const startIndex = ops.getParticleCount(), indices = [], halfW = (cols - 1) * spacing * 0.5;
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) {
    indices.push(ops.addParticle({ x: origin[0] - halfW + c * spacing, y: origin[1] - r * spacing, z: origin[2], mass, radius, damping: 0.03, pinned: pinTopRow && r === 0, flags: FT_PARTICLE_FLAG_CLOTH, buoyant }));
  }
  const at = (r, c) => indices[r * cols + c];
  let added = 0;
  const link = (a, b, compliance) => { if (ops.addDistanceConstraint(a, b, { compliance }) >= 0) added += 1; };
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (c + 1 < cols) link(at(r, c), at(r, c + 1), stretchCompliance);
      if (r + 1 < rows) link(at(r, c), at(r + 1, c), stretchCompliance);
      if (c + 1 < cols && r + 1 < rows) { link(at(r, c), at(r + 1, c + 1), shearCompliance); link(at(r, c + 1), at(r + 1, c), shearCompliance); }
      if (c + 2 < cols) link(at(r, c), at(r, c + 2), bendingCompliance);
      if (r + 2 < rows) link(at(r, c), at(r + 2, c), bendingCompliance);
    }
  }
  return { startIndex, count: indices.length, indices, constraintCount: added };
}
