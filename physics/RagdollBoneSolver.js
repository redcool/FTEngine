// RagdollBoneSolver.js — 13 骨标准胶囊布娃娃拓扑表与 XPBD 约束/角度限位/地面碰撞子步求解核（<=210L，零 DOM/Three）。

export const RAGDOLL_STATES = Object.freeze({
  ANIMATED: 'ANIMATED',
  PARTIAL_HIT: 'PARTIAL_HIT',
  FULL_RAGDOLL: 'FULL_RAGDOLL',
  SLEEPING_BAKED: 'SLEEPING_BAKED',
});

/** 标准 13 骨胶囊拓扑（适配 50 骨 Synty 人形与 71 骨机甲核心骨架）。 */
export const STANDARD_13_BONE_TOPOLOGY = Object.freeze([
  Object.freeze({ id: 'pelvis',      parent: null,         offset: [0, 0.95, 0],     radius: 0.16, halfLen: 0.12, mass: 12.0, jointType: 'root',       limitDeg: 0 }),
  Object.freeze({ id: 'spine',       parent: 'pelvis',     offset: [0, 1.18, 0],     radius: 0.15, halfLen: 0.13, mass: 10.0, jointType: 'cone_twist', limitDeg: 35 }),
  Object.freeze({ id: 'chest',       parent: 'spine',      offset: [0, 1.42, 0],     radius: 0.17, halfLen: 0.15, mass: 13.0, jointType: 'cone_twist', limitDeg: 30 }),
  Object.freeze({ id: 'head',        parent: 'chest',      offset: [0, 1.70, 0],     radius: 0.12, halfLen: 0.08, mass: 4.5,  jointType: 'cone_twist', limitDeg: 45 }),
  Object.freeze({ id: 'upperArm_L',  parent: 'chest',      offset: [-0.26, 1.44, 0], radius: 0.07, halfLen: 0.14, mass: 2.8,  jointType: 'cone_twist', limitDeg: 75 }),
  Object.freeze({ id: 'lowerArm_L',  parent: 'upperArm_L', offset: [-0.54, 1.38, 0], radius: 0.06, halfLen: 0.13, mass: 2.0,  jointType: 'hinge',      limitDeg: 125 }),
  Object.freeze({ id: 'upperArm_R',  parent: 'chest',      offset: [0.26, 1.44, 0],  radius: 0.07, halfLen: 0.14, mass: 2.8,  jointType: 'cone_twist', limitDeg: 75 }),
  Object.freeze({ id: 'lowerArm_R',  parent: 'upperArm_R', offset: [0.54, 1.38, 0],  radius: 0.06, halfLen: 0.13, mass: 2.0,  jointType: 'hinge',      limitDeg: 125 }),
  Object.freeze({ id: 'upperLeg_L',  parent: 'pelvis',     offset: [-0.14, 0.64, 0], radius: 0.09, halfLen: 0.18, mass: 7.5,  jointType: 'cone_twist', limitDeg: 65 }),
  Object.freeze({ id: 'lowerLeg_L',  parent: 'upperLeg_L', offset: [-0.14, 0.24, 0], radius: 0.07, halfLen: 0.18, mass: 4.5,  jointType: 'hinge',      limitDeg: 130 }),
  Object.freeze({ id: 'upperLeg_R',  parent: 'pelvis',     offset: [0.14, 0.64, 0],  radius: 0.09, halfLen: 0.18, mass: 7.5,  jointType: 'cone_twist', limitDeg: 65 }),
  Object.freeze({ id: 'lowerLeg_R',  parent: 'upperLeg_R', offset: [0.14, 0.24, 0],  radius: 0.07, halfLen: 0.18, mass: 4.5,  jointType: 'hinge',      limitDeg: 130 }),
  Object.freeze({ id: 'neck_collar', parent: 'chest',      offset: [0, 1.56, 0.02],  radius: 0.08, halfLen: 0.05, mass: 1.8,  jointType: 'cone_twist', limitDeg: 30 }),
]);

export const RAGDOLL_BONE_COUNT = STANDARD_13_BONE_TOPOLOGY.length;
export const RAGDOLL_BONE_INDEX_BY_ID = new Map(STANDARD_13_BONE_TOPOLOGY.map((b, i) => [b.id, i]));

/** 分配并初始化 13 骨连续双精度 TypedArray 结构。 */
export function createRagdollSkeletonBuffers() {
  const n = RAGDOLL_BONE_COUNT;
  const bufs = {
    pos64: new Float64Array(n * 3),
    prevPos64: new Float64Array(n * 3),
    vel64: new Float64Array(n * 3),
    restDir: new Float64Array(n * 3),
    restLen: new Float64Array(n),
    parentIndex: new Int32Array(n),
    boneRadius: new Float32Array(n),
    invMass: new Float32Array(n),
    maxCosAngle: new Float32Array(n),
    packedCapsules: new Float32Array(n * 4),
    bakedPose: new Float64Array(n * 3),
    getUpStartPose: new Float64Array(n * 3),
    animatedTargetPose: new Float64Array(n * 3),
  };

  for (let i = 0; i < n; i += 1) {
    const spec = STANDARD_13_BONE_TOPOLOGY[i];
    const pIdx = spec.parent ? RAGDOLL_BONE_INDEX_BY_ID.get(spec.parent) : -1;
    bufs.parentIndex[i] = pIdx;
    bufs.boneRadius[i] = spec.radius;
    bufs.invMass[i] = 1 / Math.max(0.5, spec.mass);
    bufs.maxCosAngle[i] = Math.cos((spec.limitDeg * Math.PI) / 180);

    if (pIdx >= 0) {
      const pSpec = STANDARD_13_BONE_TOPOLOGY[pIdx];
      const dx = spec.offset[0] - pSpec.offset[0];
      const dy = spec.offset[1] - pSpec.offset[1];
      const dz = spec.offset[2] - pSpec.offset[2];
      const len = Math.hypot(dx, dy, dz) || 0.1;
      bufs.restLen[i] = len;
      bufs.restDir[i * 3] = dx / len;
      bufs.restDir[i * 3 + 1] = dy / len;
      bufs.restDir[i * 3 + 2] = dz / len;
    } else {
      bufs.restLen[i] = 0;
      bufs.restDir[i * 3] = 0; bufs.restDir[i * 3 + 1] = 1; bufs.restDir[i * 3 + 2] = 0;
    }
  }
  return bufs;
}

/** 计算 13 骨连续缓冲区总字节数。 */
export function computeRagdollBufferBytes(b) {
  return (
    b.pos64.byteLength + b.prevPos64.byteLength + b.vel64.byteLength +
    b.restDir.byteLength + b.restLen.byteLength + b.parentIndex.byteLength +
    b.boneRadius.byteLength + b.invMass.byteLength + b.maxCosAngle.byteLength +
    b.packedCapsules.byteLength + b.bakedPose.byteLength + b.getUpStartPose.byteLength +
    b.animatedTargetPose.byteLength
  );
}

/** 执行 2 子步 XPBD 13 骨积分、长度+角度锥限位约束及地面/斜坡摩擦碰撞。 */
export function solveRagdollXpbdSubsteps(b, {
  dt, state, gx, gy, gz, floorY, groundHeightSampler, forceFieldSystem,
}) {
  const { pos64, prevPos64, vel64, animatedTargetPose, parentIndex, restLen, invMass, maxCosAngle, boneRadius } = b;
  const substeps = 2;
  const h = dt / substeps;

  for (let sub = 0; sub < substeps; sub += 1) {
    for (let i = 0; i < RAGDOLL_BONE_COUNT; i += 1) {
      const o3 = i * 3;
      prevPos64[o3] = pos64[o3]; prevPos64[o3 + 1] = pos64[o3 + 1]; prevPos64[o3 + 2] = pos64[o3 + 2];

      if (state === RAGDOLL_STATES.PARTIAL_HIT && (i === 0 || (i >= 8 && i <= 11))) {
        pos64[o3] = animatedTargetPose[o3];
        pos64[o3 + 1] = animatedTargetPose[o3 + 1];
        pos64[o3 + 2] = animatedTargetPose[o3 + 2];
        vel64[o3] = 0; vel64[o3 + 1] = 0; vel64[o3 + 2] = 0;
        continue;
      }

      let ax = gx, ay = gy, az = gz;
      if (forceFieldSystem && typeof forceFieldSystem.sampleAccelerationAt === 'function') {
        const fAcc = forceFieldSystem.sampleAccelerationAt([pos64[o3], pos64[o3 + 1], pos64[o3 + 2]], [vel64[o3], vel64[o3 + 1], vel64[o3 + 2]]);
        ax += fAcc.x; ay += fAcc.y; az += fAcc.z;
      }
      if (state === RAGDOLL_STATES.PARTIAL_HIT) {
        ax += (animatedTargetPose[o3] - pos64[o3]) * 95 - vel64[o3] * 10;
        ay += (animatedTargetPose[o3 + 1] - pos64[o3 + 1]) * 95 - vel64[o3 + 1] * 10;
        az += (animatedTargetPose[o3 + 2] - pos64[o3 + 2]) * 95 - vel64[o3 + 2] * 10;
      }

      const damp = Math.exp(-1.6 * h);
      vel64[o3] = (vel64[o3] + ax * h) * damp;
      vel64[o3 + 1] = (vel64[o3 + 1] + ay * h) * damp;
      vel64[o3 + 2] = (vel64[o3 + 2] + az * h) * damp;
      pos64[o3] += vel64[o3] * h;
      pos64[o3 + 1] += vel64[o3 + 1] * h;
      pos64[o3 + 2] += vel64[o3 + 2] * h;
    }

    for (let iter = 0; iter < 3; iter += 1) {
      for (let i = 1; i < RAGDOLL_BONE_COUNT; i += 1) {
        const pIdx = parentIndex[i];
        if (pIdx < 0) continue;
        const oC = i * 3, oP = pIdx * 3;
        const dx = pos64[oC] - pos64[oP], dy = pos64[oC + 1] - pos64[oP + 1], dz = pos64[oC + 2] - pos64[oP + 2];
        const dist = Math.hypot(dx, dy, dz) || 1e-6;
        const err = dist - restLen[i];
        const wC = invMass[i];
        const wP = state === RAGDOLL_STATES.PARTIAL_HIT && pIdx === 0 ? 0 : invMass[pIdx];
        const wSum = wC + wP || 1;
        const nx = dx / dist, ny = dy / dist, nz = dz / dist;

        pos64[oC] -= nx * err * (wC / wSum);
        pos64[oC + 1] -= ny * err * (wC / wSum);
        pos64[oC + 2] -= nz * err * (wC / wSum);
        if (wP > 0) {
          pos64[oP] += nx * err * (wP / wSum);
          pos64[oP + 1] += ny * err * (wP / wSum);
          pos64[oP + 2] += nz * err * (wP / wSum);
        }

        const gpIdx = parentIndex[pIdx];
        if (gpIdx >= 0) {
          const oGP = gpIdx * 3;
          const pdx = pos64[oP] - pos64[oGP], pdy = pos64[oP + 1] - pos64[oGP + 1], pdz = pos64[oP + 2] - pos64[oGP + 2];
          const pLen = Math.hypot(pdx, pdy, pdz) || 1e-6;
          const px = pdx / pLen, py = pdy / pLen, pz = pdz / pLen;
          const dot = nx * px + ny * py + nz * pz;
          const minCos = maxCosAngle[i];
          if (dot < minCos) {
            const blend = 0.22 * (minCos - dot);
            const tx = nx + (px - nx) * blend, ty = ny + (py - ny) * blend, tz = nz + (pz - nz) * blend;
            const tl = Math.hypot(tx, ty, tz) || 1;
            pos64[oC] = pos64[oP] + (tx / tl) * restLen[i];
            pos64[oC + 1] = pos64[oP + 1] + (ty / tl) * restLen[i];
            pos64[oC + 2] = pos64[oP + 2] + (tz / tl) * restLen[i];
          }
        }
      }
    }

    for (let i = 0; i < RAGDOLL_BONE_COUNT; i += 1) {
      const o3 = i * 3;
      let surfaceY = floorY;
      if (typeof groundHeightSampler === 'function') {
        const sampled = groundHeightSampler(pos64[o3], pos64[o3 + 1], pos64[o3 + 2], boneRadius[i]);
        if (Number.isFinite(sampled)) surfaceY = sampled;
      }
      const minY = surfaceY + boneRadius[i];
      let grounded = false;
      if (pos64[o3 + 1] < minY) { pos64[o3 + 1] = minY; grounded = true; }
      vel64[o3] = (pos64[o3] - prevPos64[o3]) / h;
      vel64[o3 + 1] = (pos64[o3 + 1] - prevPos64[o3 + 1]) / h;
      vel64[o3 + 2] = (pos64[o3 + 2] - prevPos64[o3 + 2]) / h;
      if (grounded) {
        vel64[o3] *= 0.72; vel64[o3 + 2] *= 0.72;
        if (vel64[o3 + 1] < 0) vel64[o3 + 1] = 0;
      }
    }
  }
}
