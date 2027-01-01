// XpbdRotationAndShapeMath.js — L0 统一 3×3 极分解旋转提取、XPBD 双精度距离约束与 Shape-Matching 刚体簇求值（零 DOM/Three/跨模块 import · <=140L）。
// 供 XpbdParticleSolver 与 FtParticlePhysicsStepper 双端步进器零拷贝复用单一数学真源。

const EPSILON = 1e-6;

/**
 * 快速零 GC 3×3 极分解（Müller et al. 2016 迭代四元数提取最接近正交旋转矩阵 R，绝不发散）。
 * 输入 3×3 协方差矩阵 covA（行主 9 floats），原地更新四元数 quat(4 floats) 与旋转矩阵 outRot(9 floats)。
 */
export function extractRotation3x3(covA, quat, outRot, maxIter = 5) {
  let qx = quat[0], qy = quat[1], qz = quat[2], qw = quat[3];
  for (let iter = 0; iter < maxIter; iter += 1) {
    const xx = qx * qx, yy = qy * qy, zz = qz * qz;
    const xy = qx * qy, xz = qx * qz, yz = qy * qz;
    const wx = qw * qx, wy = qw * qy, wz = qw * qz;

    const r00 = 1 - 2 * (yy + zz), r01 = 2 * (xy - wz),     r02 = 2 * (xz + wy);
    const r10 = 2 * (xy + wz),     r11 = 1 - 2 * (xx + zz), r12 = 2 * (yz - wx);
    const r20 = 2 * (xz - wy),     r21 = 2 * (yz + wx),     r22 = 1 - 2 * (xx + yy);

    const c0x = r10 * covA[6] - r20 * covA[3];
    const c0y = r20 * covA[0] - r00 * covA[6];
    const c0z = r00 * covA[3] - r10 * covA[0];
    const c1x = r11 * covA[7] - r21 * covA[4];
    const c1y = r21 * covA[1] - r01 * covA[7];
    const c1z = r01 * covA[4] - r11 * covA[1];
    const c2x = r12 * covA[8] - r22 * covA[5];
    const c2y = r22 * covA[2] - r02 * covA[8];
    const c2z = r02 * covA[5] - r12 * covA[2];

    const denom =
      Math.abs(r00 * covA[0] + r10 * covA[3] + r20 * covA[6] +
               r01 * covA[1] + r11 * covA[4] + r21 * covA[7] +
               r02 * covA[2] + r12 * covA[5] + r22 * covA[8]) + 1e-6;
    const ox = (c0x + c1x + c2x) / denom;
    const oy = (c0y + c1y + c2y) / denom;
    const oz = (c0z + c1z + c2z) / denom;
    const w = Math.hypot(ox, oy, oz);
    if (w < 1e-6) break;

    const half = w * 0.5, s = Math.sin(half) / w;
    const dqx = ox * s, dqy = oy * s, dqz = oz * s, dqw = Math.cos(half);
    const nx = dqw * qx + dqx * qw + dqy * qz - dqz * qy;
    const ny = dqw * qy - dqx * qz + dqy * qw + dqz * qx;
    const nz = dqw * qz + dqx * qy - dqy * qx + dqz * qw;
    const nw = dqw * qw - dqx * qx - dqy * qy - dqz * qz;
    const invLen = 1 / (Math.hypot(nx, ny, nz, nw) || 1);
    qx = nx * invLen; qy = ny * invLen; qz = nz * invLen; qw = nw * invLen;
  }

  quat[0] = qx; quat[1] = qy; quat[2] = qz; quat[3] = qw;
  const xx = qx * qx, yy = qy * qy, zz = qz * qz;
  const xy = qx * qy, xz = qx * qz, yz = qy * qz;
  const wx = qw * qx, wy = qw * qy, wz = qw * qz;
  outRot[0] = 1 - 2 * (yy + zz); outRot[1] = 2 * (xy - wz);     outRot[2] = 2 * (xz + wy);
  outRot[3] = 2 * (xy + wz);     outRot[4] = 1 - 2 * (xx + zz); outRot[5] = 2 * (yz - wx);
  outRot[6] = 2 * (xz - wy);     outRot[7] = 2 * (yz + wx);     outRot[8] = 1 - 2 * (xx + yy);
}

/** 双精度 XPBD 距离约束对求解（支持距离/弯曲/粘结共用）。 */
export function solveDistancePairPos64(pos64, posInvMass, i, j, restLength, compliance, invDtSq) {
  const wI = posInvMass[i * 4 + 3], wJ = posInvMass[j * 4 + 3];
  const wSum = wI + wJ;
  if (wSum <= 0) return 0;
  const oI = i * 3, oJ = j * 3;
  const dx = pos64[oI] - pos64[oJ], dy = pos64[oI + 1] - pos64[oJ + 1], dz = pos64[oI + 2] - pos64[oJ + 2];
  const dist = Math.hypot(dx, dy, dz);
  if (dist <= EPSILON) return 0;
  const lambda = -(dist - restLength) / (wSum + compliance * invDtSq);
  const invD = 1 / dist, gx = dx * invD, gy = dy * invD, gz = dz * invD;
  if (wI > 0) { const sI = wI * lambda; pos64[oI] += gx * sI; pos64[oI + 1] += gy * sI; pos64[oI + 2] += gz * sI; }
  if (wJ > 0) { const sJ = -wJ * lambda; pos64[oJ] += gx * sJ; pos64[oJ + 1] += gy * sJ; pos64[oJ + 2] += gz * sJ; }
  return dist;
}

/** 双精度 Shape-Matching 粒子刚体簇求解（4~16 粒子聚类 + 极分解刚体复原）。 */
export function solveShapeClustersPos64(shapeClusters, pos64, posInvMass, tmpCov, tmpRot) {
  for (let cIdx = 0; cIdx < shapeClusters.length; cIdx += 1) {
    const cl = shapeClusters[cIdx], indices = cl.indices, n = indices.length;
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < n; k += 1) {
      const idx = indices[k], invM = posInvMass[idx * 4 + 3], m = invM > 0 ? 1 / invM : 1.0, o3 = idx * 3;
      cx += pos64[o3] * m; cy += pos64[o3 + 1] * m; cz += pos64[o3 + 2] * m;
    }
    cx /= cl.totalMass; cy /= cl.totalMass; cz /= cl.totalMass;

    tmpCov.fill(0);
    const qRest = cl.restOffsets;
    for (let k = 0; k < n; k += 1) {
      const idx = indices[k], invM = posInvMass[idx * 4 + 3], m = invM > 0 ? 1 / invM : 1.0, o3 = idx * 3;
      const px = pos64[o3] - cx, py = pos64[o3 + 1] - cy, pz = pos64[o3 + 2] - cz;
      const qx = qRest[k * 3], qy = qRest[k * 3 + 1], qz = qRest[k * 3 + 2];
      tmpCov[0] += m * px * qx; tmpCov[1] += m * px * qy; tmpCov[2] += m * px * qz;
      tmpCov[3] += m * py * qx; tmpCov[4] += m * py * qy; tmpCov[5] += m * py * qz;
      tmpCov[6] += m * pz * qx; tmpCov[7] += m * pz * qy; tmpCov[8] += m * pz * qz;
    }

    extractRotation3x3(tmpCov, cl.quat, tmpRot, 5);
    const stiff = cl.stiffness;
    for (let k = 0; k < n; k += 1) {
      const idx = indices[k];
      if (posInvMass[idx * 4 + 3] <= 0) continue;
      const qx = qRest[k * 3], qy = qRest[k * 3 + 1], qz = qRest[k * 3 + 2], o3 = idx * 3;
      const gx = cx + tmpRot[0] * qx + tmpRot[1] * qy + tmpRot[2] * qz;
      const gy = cy + tmpRot[3] * qx + tmpRot[4] * qy + tmpRot[5] * qz;
      const gz = cz + tmpRot[6] * qx + tmpRot[7] * qy + tmpRot[8] * qz;
      pos64[o3] += (gx - pos64[o3]) * stiff;
      pos64[o3 + 1] += (gy - pos64[o3 + 1]) * stiff;
      pos64[o3 + 2] += (gz - pos64[o3 + 2]) * stiff;
    }
  }
}
