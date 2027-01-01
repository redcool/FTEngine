// FtParticlePhysicsCpuKernels.js — L0 统一粒子物理 CPU 分块参考算子（与 WGSL 3 阶段 1:1 数值同源 · 零 DOM/Three/跨模块 import · <=160L）。

import { FT_PARTICLE_PHYSICS_MAX_CAPSULES } from './FtParticlePhysicsComputeWgsl.js';

export const FT_PARTICLE_FLAG_ACTIVE = 1;
export const FT_PARTICLE_FLAG_PINNED = 2;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** 与 WGSL ftProjectBoundsAndCapsules 1:1 同源的地面/世界圆柱边界/静态胶囊碰撞投影（零 GC）。 */
export function projectBoundsAndCapsulesCpu(px, py, pz, radius, uBuf, out3) {
  let x = px, y = py, z = pz;
  const minY = uBuf[8] + radius;
  if (y < minY) y = minY;
  const maxR = uBuf[11];
  if (maxR > 0) {
    const limitR = Math.max(radius, maxR - radius);
    const xzLen = Math.hypot(x, z);
    if (xzLen > limitR && xzLen > 1e-6) { const s = limitR / xzLen; x *= s; z *= s; }
  }
  const capCount = Math.min(FT_PARTICLE_PHYSICS_MAX_CAPSULES, Math.trunc(Math.max(0, uBuf[13])));
  for (let c = 0; c < capCount; c += 1) {
    const b = 16 + c * 8;
    if (uBuf[b + 7] < 0.5) continue;
    const ax = uBuf[b], ay = uBuf[b + 1], az = uBuf[b + 2], capR = Math.max(0.01, uBuf[b + 3]);
    const abx = uBuf[b + 4] - ax, aby = uBuf[b + 5] - ay, abz = uBuf[b + 6] - az;
    const abLenSq = abx * abx + aby * aby + abz * abz;
    const t = abLenSq > 1e-8 ? clamp(((x - ax) * abx + (y - ay) * aby + (z - az) * abz) / abLenSq, 0, 1) : 0;
    const cx = ax + abx * t, cy = ay + aby * t, cz = az + abz * t;
    const dx = x - cx, dy = y - cy, dz = z - cz;
    const dist = Math.hypot(dx, dy, dz);
    const minDist = radius + capR;
    if (dist < minDist) {
      if (dist > 1e-6) { const s = minDist / dist; x = cx + dx * s; y = cy + dy * s; z = cz + dz * s; }
      else { x = cx; y = cy + minDist; z = cz; }
    }
  }
  out3[0] = x; out3[1] = y; out3[2] = z;
}

/** 阶段 1 分块算子：重力/风场/阻尼预测 + 地面/胶囊碰撞投影（对应 WGSL csPredictAndCollide）。 */
export function runPredictAndCollideSlice(bufs, uBuf, start, end, tmp3) {
  const { posInvMass, prevPosRadius, velDamping, metaPhase, posScratch } = bufs;
  const gx = uBuf[0], gy = uBuf[1], gz = uBuf[2], dt = Math.max(1e-5, uBuf[3]);
  const wx = uBuf[4], wy = uBuf[5], wz = uBuf[6], dragScale = Math.max(0, 1 - Math.max(0, uBuf[7]) * dt);
  for (let i = start; i < end; i += 1) {
    const o = i * 4;
    const invMass = posInvMass[o + 3], flags = metaPhase[o];
    if (invMass <= 0 || (flags & FT_PARTICLE_FLAG_ACTIVE) === 0 || (flags & FT_PARTICLE_FLAG_PINNED) !== 0) {
      prevPosRadius[o] = posInvMass[o]; prevPosRadius[o + 1] = posInvMass[o + 1]; prevPosRadius[o + 2] = posInvMass[o + 2];
      posScratch[o] = posInvMass[o]; posScratch[o + 1] = posInvMass[o + 1]; posScratch[o + 2] = posInvMass[o + 2]; posScratch[o + 3] = invMass;
      continue;
    }
    const px = posInvMass[o], py = posInvMass[o + 1], pz = posInvMass[o + 2], radius = Math.max(0.01, prevPosRadius[o + 3]);
    const vx = (velDamping[o] + (gx + wx * invMass) * dt) * dragScale;
    const vy = (velDamping[o + 1] + (gy + wy * invMass) * dt) * dragScale;
    const vz = (velDamping[o + 2] + (gz + wz * invMass) * dt) * dragScale;
    projectBoundsAndCapsulesCpu(px + vx * dt, py + vy * dt, pz + vz * dt, radius, uBuf, tmp3);
    prevPosRadius[o] = px; prevPosRadius[o + 1] = py; prevPosRadius[o + 2] = pz; prevPosRadius[o + 3] = radius;
    posInvMass[o] = tmp3[0]; posInvMass[o + 1] = tmp3[1]; posInvMass[o + 2] = tmp3[2];
    posScratch[o] = tmp3[0]; posScratch[o + 1] = tmp3[1]; posScratch[o + 2] = tmp3[2]; posScratch[o + 3] = invMass;
  }
}

/** 阶段 2 分块算子：零竞争按粒子收集 Jacobi XPBD 距离约束（对应 WGSL csSolveDistanceJacobi）。 */
export function runDistanceJacobiSlice(bufs, uBuf, start, end, count) {
  const { posInvMass, metaPhase, distanceLinks, posScratch } = bufs;
  const dt = Math.max(1e-5, uBuf[3]), invDtSq = 1 / (dt * dt);
  for (let i = start; i < end; i += 1) {
    const o = i * 4;
    const invMass = posInvMass[o + 3], flags = metaPhase[o];
    const linkStart = metaPhase[o + 2], linkCount = metaPhase[o + 3];
    if (invMass <= 0 || (flags & FT_PARTICLE_FLAG_ACTIVE) === 0 || (flags & FT_PARTICLE_FLAG_PINNED) !== 0 || linkCount === 0) {
      posScratch[o] = posInvMass[o]; posScratch[o + 1] = posInvMass[o + 1]; posScratch[o + 2] = posInvMass[o + 2]; posScratch[o + 3] = invMass;
      continue;
    }
    let dxSum = 0, dySum = 0, dzSum = 0;
    const px = posInvMass[o], py = posInvMass[o + 1], pz = posInvMass[o + 2];
    for (let k = 0; k < linkCount; k += 1) {
      const lo = (linkStart + k) * 4;
      const otherIdx = Math.trunc(Math.max(0, distanceLinks[lo]));
      if (otherIdx >= count) continue;
      const oo = otherIdx * 4, wSum = invMass + posInvMass[oo + 3];
      if (wSum <= 1e-8) continue;
      const diffX = px - posInvMass[oo], diffY = py - posInvMass[oo + 1], diffZ = pz - posInvMass[oo + 2];
      const dist = Math.hypot(diffX, diffY, diffZ);
      if (dist <= 1e-6) continue;
      const err = dist - distanceLinks[lo + 1];
      const alpha = Math.max(0, distanceLinks[lo + 2]) * invDtSq;
      const factor = (-err / (wSum + alpha)) * invMass * distanceLinks[lo + 3] / dist;
      dxSum += diffX * factor; dySum += diffY * factor; dzSum += diffZ * factor;
    }
    posScratch[o] = px + dxSum; posScratch[o + 1] = py + dySum; posScratch[o + 2] = pz + dzSum; posScratch[o + 3] = invMass;
  }
}

/** 阶段 3 分块算子：约束后边界/胶囊重投影 + XPBD 速度推导与阻尼回写（对应 WGSL csUpdateVelocityAndDamping）。 */
export function runVelocityUpdateSlice(bufs, uBuf, start, end, tmp3) {
  const { posInvMass, prevPosRadius, velDamping, metaPhase, posScratch } = bufs;
  const dt = Math.max(1e-5, uBuf[3]), groundY = uBuf[8];
  const tangScale = 1 - clamp(uBuf[9], 0, 0.98), restitution = clamp(uBuf[10], 0, 0.95);
  for (let i = start; i < end; i += 1) {
    const o = i * 4;
    const invMass = posScratch[o + 3], flags = metaPhase[o];
    if (invMass <= 0 || (flags & FT_PARTICLE_FLAG_ACTIVE) === 0 || (flags & FT_PARTICLE_FLAG_PINNED) !== 0) {
      posInvMass[o] = posScratch[o]; posInvMass[o + 1] = posScratch[o + 1]; posInvMass[o + 2] = posScratch[o + 2]; posInvMass[o + 3] = invMass;
      continue;
    }
    const radius = Math.max(0.01, prevPosRadius[o + 3]);
    projectBoundsAndCapsulesCpu(posScratch[o], posScratch[o + 1], posScratch[o + 2], radius, uBuf, tmp3);
    let vx = (tmp3[0] - prevPosRadius[o]) / dt, vy = (tmp3[1] - prevPosRadius[o + 1]) / dt, vz = (tmp3[2] - prevPosRadius[o + 2]) / dt;
    if (tmp3[1] <= groundY + radius + 1e-4) {
      vx *= tangScale; vz *= tangScale;
      if (vy < 0) vy = -vy * restitution;
    }
    const dampScale = Math.max(0, 1 - Math.max(0, velDamping[o + 3]) * dt);
    posInvMass[o] = tmp3[0]; posInvMass[o + 1] = tmp3[1]; posInvMass[o + 2] = tmp3[2]; posInvMass[o + 3] = invMass;
    velDamping[o] = vx * dampScale; velDamping[o + 1] = vy * dampScale; velDamping[o + 2] = vz * dampScale;
  }
}

/** 将无向距离约束编译为按粒子 CSR 邻接表（保证 GPU/Worker 零数据竞争且自动按度数做 Jacobi 阻尼收敛）。 */
export function compileDistanceAdjacencyLinks(constraints, particleCount, bufs, maxLinks) {
  const deg = new Uint32Array(particleCount);
  for (let i = 0; i < constraints.length; i += 1) {
    const c = constraints[i];
    if (c.a < particleCount && c.b < particleCount && c.a !== c.b) { deg[c.a] += 1; deg[c.b] += 1; }
  }
  const cursor = new Uint32Array(particleCount);
  let offset = 0;
  for (let i = 0; i < particleCount; i += 1) {
    bufs.metaPhase[i * 4 + 2] = offset; bufs.metaPhase[i * 4 + 3] = deg[i];
    cursor[i] = offset; offset += deg[i];
  }
  for (let i = 0; i < constraints.length; i += 1) {
    const c = constraints[i];
    if (c.a >= particleCount || c.b >= particleCount || c.a === c.b) continue;
    const sA = cursor[c.a]++, sB = cursor[c.b]++;
    if (sA < maxLinks) {
      const o = sA * 4;
      bufs.distanceLinks[o] = c.b; bufs.distanceLinks[o + 1] = c.restLength; bufs.distanceLinks[o + 2] = c.compliance; bufs.distanceLinks[o + 3] = 1 / Math.max(1, deg[c.a]);
    }
    if (sB < maxLinks) {
      const o = sB * 4;
      bufs.distanceLinks[o] = c.a; bufs.distanceLinks[o + 1] = c.restLength; bufs.distanceLinks[o + 2] = c.compliance; bufs.distanceLinks[o + 3] = 1 / Math.max(1, deg[c.b]);
    }
  }
  return Math.min(offset, maxLinks);
}

/** 单子步完整 3 阶段 CPU 参考执行（供单测与 GPU 偏差 <1e-4 校验）。 */
export function stepParticlePhysicsSubstepCpu(bufs, uniformFloat32, count) {
  const tmp3 = new Float32Array(3);
  runPredictAndCollideSlice(bufs, uniformFloat32, 0, count, tmp3);
  runDistanceJacobiSlice(bufs, uniformFloat32, 0, count, count);
  runVelocityUpdateSlice(bufs, uniformFloat32, 0, count, tmp3);
}
