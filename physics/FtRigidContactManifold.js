// FtRigidContactManifold.js — 刚体 OBB 旋转/完整 15 轴 SAT/4点流形裁剪去重与同步冲量/Shock-Propagation 核（<=315L，零 DOM/Three）。
import { getBoxAxis, projectBoxRadius, evaluateObbEdgeEdgeSat } from './FtRigidEdgeSatHelper.js';
export { evaluateObbEdgeEdgeSat } from './FtRigidEdgeSatHelper.js';

const FACE_CLIP_EPS = 1e-4;

export function buildRotMatrix(q, out) {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  out[0] = 1 - 2 * (yy + zz); out[1] = 2 * (xy - wz);     out[2] = 2 * (xz + wy);
  out[3] = 2 * (xy + wz);     out[4] = 1 - 2 * (xx + zz); out[5] = 2 * (yz - wx);
  out[6] = 2 * (xz - wy);     out[7] = 2 * (yz + wx);     out[8] = 1 - 2 * (xx + yy);
}

export function buildWorldInvInertia(R, invI, out) {
  const ix = invI[0], iy = invI[1], iz = invI[2];
  for (let r = 0; r < 3; r += 1) {
    const r3 = r * 3, a0 = R[r3] * ix, a1 = R[r3 + 1] * iy, a2 = R[r3 + 2] * iz;
    for (let c = 0; c < 3; c += 1) { const c3 = c * 3; out[r3 + c] = a0 * R[c3] + a1 * R[c3 + 1] + a2 * R[c3 + 2]; }
  }
}

export function localToWorld(pos, R, lx, ly, lz) {
  return [pos[0] + R[0] * lx + R[1] * ly + R[2] * lz, pos[1] + R[3] * lx + R[4] * ly + R[5] * lz, pos[2] + R[6] * lx + R[7] * ly + R[8] * lz];
}
export function worldToLocal(pos, R, wx, wy, wz) {
  const dx = wx - pos[0], dy = wy - pos[1], dz = wz - pos[2];
  return [R[0] * dx + R[3] * dy + R[6] * dz, R[1] * dx + R[4] * dy + R[7] * dz, R[2] * dx + R[5] * dy + R[8] * dz];
}

export function mulMat3Vec3(m, x, y, z) { return [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z]; }

export function applyPointImpulse(body, rx, ry, rz, px, py, pz) {
  if (!body || body.isStatic || body.invMass <= 0) return;
  body.vel[0] += px * body.invMass; body.vel[1] += py * body.invMass; body.vel[2] += pz * body.invMass;
  const dw = mulMat3Vec3(body.invIWorld, ry * pz - rz * py, rz * px - rx * pz, rx * py - ry * px);
  body.angVel[0] += dw[0]; body.angVel[1] += dw[1]; body.angVel[2] += dw[2];
}
function quantizeSlot(v) { return `${Math.round(v[0] * 8)},${Math.round(v[1] * 8)},${Math.round(v[2] * 8)}`; }

function clipPolygonAgainstPlane(poly, nx, ny, nz, offset) {
  if (poly.length === 0) return poly;
  const out = [];
  let prev = poly[poly.length - 1], prevD = prev[0] * nx + prev[1] * ny + prev[2] * nz - offset;
  for (let i = 0; i < poly.length; i += 1) {
    const cur = poly[i], curD = cur[0] * nx + cur[1] * ny + cur[2] * nz - offset;
    const prevIn = prevD <= FACE_CLIP_EPS, curIn = curD <= FACE_CLIP_EPS;
    if (curIn !== prevIn) {
      const denom = prevD - curD, t = Math.abs(denom) > 1e-12 ? prevD / denom : 0.5;
      out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t, prev[2] + (cur[2] - prev[2]) * t]);
    }
    if (curIn) out.push(cur);
    prev = cur; prevD = curD;
  }
  return out;
}

function buildFaceQuad(body, axisIdx, sign) {
  const h = body.halfExtents, uIdx = (axisIdx + 1) % 3, vIdx = (axisIdx + 2) % 3;
  const signs = [[-1, -1], [1, -1], [1, 1], [-1, 1]], quad = [];
  for (let i = 0; i < 4; i += 1) {
    const l = [0, 0, 0];
    l[axisIdx] = sign * h[axisIdx]; l[uIdx] = signs[i][0] * h[uIdx]; l[vIdx] = signs[i][1] * h[vIdx];
    quad.push(localToWorld(body.pos, body.R, l[0], l[1], l[2]));
  }
  return quad;
}

/** 生成刚体盒与水平地面 (y = floorY) 最多 4 点接触流形。 */
export function generateGroundBoxManifold(body, floorY, margin = 0.002) {
  const h = body.halfExtents, contacts = [];
  for (let sx = -1; sx <= 1; sx += 2) {
    for (let sy = -1; sy <= 1; sy += 2) {
      for (let sz = -1; sz <= 1; sz += 2) {
        const lx = sx * h[0], ly = sy * h[1], lz = sz * h[2];
        const wy = body.pos[1] + body.R[3] * lx + body.R[4] * ly + body.R[5] * lz, depth = floorY - wy;
        if (depth >= -margin) {
          const wx = body.pos[0] + body.R[0] * lx + body.R[1] * ly + body.R[2] * lz;
          const wz = body.pos[2] + body.R[6] * lx + body.R[7] * ly + body.R[8] * lz;
          const localB = [lx, ly, lz];
          contacts.push({ slot: quantizeSlot(localB), point: [wx, floorY, wz], localA: [wx, floorY, wz], localB, depth: Math.max(0, depth) });
        }
      }
    }
  }
  if (contacts.length > 4) { contacts.sort((a, b) => b.depth - a.depth); contacts.length = 4; }
  return contacts;
}

/** 生成双 OBB 刚体盒的完整 15 轴 SAT（6 面 + 9 边-边叉积）与 4 点面裁剪/最近棱接触流形（法线从 A 指向 B）。 */
export function generateBoxBoxManifold(bodyA, bodyB, margin = 0.002) {
  const dx = bodyB.pos[0] - bodyA.pos[0], dy = bodyB.pos[1] - bodyA.pos[1], dz = bodyB.pos[2] - bodyA.pos[2];
  let minOverlap = Infinity, bestAxis = null, bestIsB = false, bestAxisIdx = 0;
  for (let pass = 0; pass < 2; pass += 1) {
    const src = pass === 0 ? bodyA : bodyB;
    for (let k = 0; k < 3; k += 1) {
      const a = getBoxAxis(src.R, k), dist = Math.abs(dx * a[0] + dy * a[1] + dz * a[2]);
      const overlap = projectBoxRadius(bodyA.R, bodyA.halfExtents, a[0], a[1], a[2]) + projectBoxRadius(bodyB.R, bodyB.halfExtents, a[0], a[1], a[2]) - dist;
      if (overlap < -margin) return null;
      if (overlap < minOverlap) { minOverlap = overlap; bestAxis = a; bestIsB = pass === 1; bestAxisIdx = k; }
    }
  }
  const edgeRes = evaluateObbEdgeEdgeSat(bodyA, bodyB, dx, dy, dz, minOverlap, margin);
  if (edgeRes.separated) return null;
  if (edgeRes.useEdgeContact) return edgeRes.manifold;

  let nx = bestAxis[0], ny = bestAxis[1], nz = bestAxis[2];
  if (dx * nx + dy * ny + dz * nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const refBody = bestIsB ? bodyB : bodyA, incBody = bestIsB ? bodyA : bodyB;
  const rnx = bestIsB ? -nx : nx, rny = bestIsB ? -ny : ny, rnz = bestIsB ? -nz : nz;
  const refFaceOffset = (refBody.pos[0] * rnx + refBody.pos[1] * rny + refBody.pos[2] * rnz) + refBody.halfExtents[bestAxisIdx];

  let incAxisIdx = 0, incSign = 1, minDot = Infinity;
  for (let k = 0; k < 3; k += 1) {
    const ax = getBoxAxis(incBody.R, k), d = ax[0] * rnx + ax[1] * rny + ax[2] * rnz;
    if (d < minDot) { minDot = d; incAxisIdx = k; incSign = 1; }
    if (-d < minDot) { minDot = -d; incAxisIdx = k; incSign = -1; }
  }

  let poly = buildFaceQuad(incBody, incAxisIdx, incSign);
  const sideAxes = [(bestAxisIdx + 1) % 3, (bestAxisIdx + 2) % 3];
  for (let s = 0; s < 2; s += 1) {
    const sIdx = sideAxes[s], sa = getBoxAxis(refBody.R, sIdx);
    const cProj = refBody.pos[0] * sa[0] + refBody.pos[1] * sa[1] + refBody.pos[2] * sa[2], ext = refBody.halfExtents[sIdx];
    poly = clipPolygonAgainstPlane(poly, sa[0], sa[1], sa[2], cProj + ext);
    poly = clipPolygonAgainstPlane(poly, -sa[0], -sa[1], -sa[2], -cProj + ext);
  }

  // 按接触特征槽去重，防止贴边浮点抖动产生重复角点挤掉对角接触点
  const bySlot = new Map();
  for (let i = 0; i < poly.length; i += 1) {
    const p = poly[i], depth = refFaceOffset - (p[0] * rnx + p[1] * rny + p[2] * rnz);
    if (depth >= -margin) {
      const cd = Math.max(0, depth), pRef = [p[0] + rnx * cd, p[1] + rny * cd, p[2] + rnz * cd];
      const pA = bestIsB ? p : pRef, pB = bestIsB ? pRef : p;
      const localB = worldToLocal(bodyB.pos, bodyB.R, pB[0], pB[1], pB[2]);
      const slot = quantizeSlot(localB);
      const prev = bySlot.get(slot);
      if (!prev || cd > prev.depth) {
        bySlot.set(slot, {
          slot, point: [(pA[0] + pB[0]) * 0.5, (pA[1] + pB[1]) * 0.5, (pA[2] + pB[2]) * 0.5],
          localA: worldToLocal(bodyA.pos, bodyA.R, pA[0], pA[1], pA[2]), localB, depth: cd,
        });
      }
    }
  }
  const contacts = Array.from(bySlot.values());
  if (contacts.length === 0) return null;
  if (contacts.length > 4) { contacts.sort((a, b) => b.depth - a.depth); contacts.length = 4; }
  return { normal: [nx, ny, nz], contactType: 'face_face', satAxisIndex: (bestIsB ? 3 : 0) + bestAxisIdx, contacts };
}

function computeTangentBasis(n) {
  const ax = Math.abs(n[0]) < 0.7 ? 1 : 0, ay = Math.abs(n[0]) < 0.7 ? 0 : 1;
  let t1x = -n[2] * ay, t1y = n[2] * ax, t1z = n[0] * ay - n[1] * ax;
  const l1 = Math.hypot(t1x, t1y, t1z) || 1;
  t1x /= l1; t1y /= l1; t1z /= l1;
  return [[t1x, t1y, t1z], [n[1] * t1z - n[2] * t1y, n[2] * t1x - n[0] * t1z, n[0] * t1y - n[1] * t1x]];
}

function calcJacobiEffMass(a, b, rA, rB, d, clen, lockA) {
  let k = clen * ((!lockA && a ? a.invMass : 0) + b.invMass);
  if (!lockA && a && !a.isStatic) {
    const rn = [rA[1] * d[2] - rA[2] * d[1], rA[2] * d[0] - rA[0] * d[2], rA[0] * d[1] - rA[1] * d[0]];
    const w = mulMat3Vec3(a.invIWorld, rn[0], rn[1], rn[2]);
    k += (rn[0] * w[0] + rn[1] * w[1] + rn[2] * w[2]) * Math.max(1, clen * 0.5);
  }
  if (!b.isStatic) {
    const rn = [rB[1] * d[2] - rB[2] * d[1], rB[2] * d[0] - rB[0] * d[2], rB[0] * d[1] - rB[1] * d[0]];
    const w = mulMat3Vec3(b.invIWorld, rn[0], rn[1], rn[2]);
    k += (rn[0] * w[0] + rn[1] * w[1] + rn[2] * w[2]) * Math.max(1, clen * 0.5);
  }
  return k > 1e-12 ? 1 / k : 0;
}

function relVelAt(a, b, rA, rB) {
  const vAx = a ? a.vel[0] + (a.angVel[1] * rA[2] - a.angVel[2] * rA[1]) : 0;
  const vAy = a ? a.vel[1] + (a.angVel[2] * rA[0] - a.angVel[0] * rA[2]) : 0;
  const vAz = a ? a.vel[2] + (a.angVel[0] * rA[1] - a.angVel[1] * rA[0]) : 0;
  return [b.vel[0] + (b.angVel[1] * rB[2] - b.angVel[2] * rB[1]) - vAx, b.vel[1] + (b.angVel[2] * rB[0] - b.angVel[0] * rB[2]) - vAy, b.vel[2] + (b.angVel[0] * rB[1] - b.angVel[1] * rB[0]) - vAz];
}

function solveOneManifoldSimultaneous(m, lockA) {
  const a = m.bodyA, b = m.bodyB, n = m.normal, t1 = m.t1, t2 = m.t2, clen = m.contacts.length;
  let vnSum = 0, biasSum = 0;
  for (let k = 0; k < clen; k += 1) {
    const c = m.contacts[k], rv = relVelAt(a, b, c.rA, c.rB);
    vnSum += rv[0] * n[0] + rv[1] * n[1] + rv[2] * n[2];
    if (!lockA) biasSum += c.bias;
  }
  const invMSum = (!lockA && a ? a.invMass : 0) + b.invMass;
  if (invMSum > 1e-12) {
    const meanDelta = ((-vnSum + biasSum) / clen) / (invMSum * clen);
    for (let k = 0; k < clen; k += 1) {
      const c = m.contacts[k], prev = lockA ? c.spJn : c.jn;
      const next = Math.max(0, prev + meanDelta), dJn = next - prev;
      if (lockA) c.spJn = next; else c.jn = next;
      if (dJn !== 0) {
        if (a && !lockA) applyPointImpulse(a, c.rA[0], c.rA[1], c.rA[2], -n[0] * dJn, -n[1] * dJn, -n[2] * dJn);
        applyPointImpulse(b, c.rB[0], c.rB[1], c.rB[2], n[0] * dJn, n[1] * dJn, n[2] * dJn);
      }
    }
  }
  const dJns = new Array(clen), dT1s = new Array(clen), dT2s = new Array(clen);
  for (let k = 0; k < clen; k += 1) {
    const c = m.contacts[k], rv = relVelAt(a, b, c.rA, c.rB), vn = rv[0] * n[0] + rv[1] * n[1] + rv[2] * n[2];
    const prev = lockA ? c.spJn : c.jn, next = Math.max(0, prev + (-vn + (lockA ? 0 : c.bias)) * (lockA ? c.effNLockA : c.effN));
    dJns[k] = next - prev;
    if (lockA) c.spJn = next; else c.jn = next;
  }
  for (let k = 0; k < clen; k += 1) {
    const dJn = dJns[k];
    if (dJn === 0) continue;
    const c = m.contacts[k];
    if (a && !lockA) applyPointImpulse(a, c.rA[0], c.rA[1], c.rA[2], -n[0] * dJn, -n[1] * dJn, -n[2] * dJn);
    applyPointImpulse(b, c.rB[0], c.rB[1], c.rB[2], n[0] * dJn, n[1] * dJn, n[2] * dJn);
  }
  for (let k = 0; k < clen; k += 1) {
    const c = m.contacts[k], rv = relVelAt(a, b, c.rA, c.rB);
    const vt1 = rv[0] * t1[0] + rv[1] * t1[1] + rv[2] * t1[2], vt2 = rv[0] * t2[0] + rv[1] * t2[1] + rv[2] * t2[2];
    const maxF = (Math.hypot(vt1, vt2) < 0.08 ? m.muStatic : m.muDynamic) * (lockA ? c.jn + c.spJn : c.jn);
    const prev1 = lockA ? c.spJt1 : c.jt1, prev2 = lockA ? c.spJt2 : c.jt2;
    let nT1 = prev1 - vt1 * (lockA ? c.effT1LockA : c.effT1), nT2 = prev2 - vt2 * (lockA ? c.effT2LockA : c.effT2);
    const tMag = Math.hypot(nT1, nT2);
    if (tMag > maxF && tMag > 1e-12) { const sc = maxF / tMag; nT1 *= sc; nT2 *= sc; }
    dT1s[k] = nT1 - prev1; dT2s[k] = nT2 - prev2;
    if (lockA) { c.spJt1 = nT1; c.spJt2 = nT2; } else { c.jt1 = nT1; c.jt2 = nT2; }
  }
  for (let k = 0; k < clen; k += 1) {
    const d1 = dT1s[k], d2 = dT2s[k];
    if (d1 === 0 && d2 === 0) continue;
    const c = m.contacts[k], fpx = t1[0] * d1 + t2[0] * d2, fpy = t1[1] * d1 + t2[1] * d2, fpz = t1[2] * d1 + t2[2] * d2;
    if (a && !lockA) applyPointImpulse(a, c.rA[0], c.rA[1], c.rA[2], -fpx, -fpy, -fpz);
    applyPointImpulse(b, c.rB[0], c.rB[1], c.rB[2], fpx, fpy, fpz);
  }
}

/** Warm-Start + 面均-角点同步块求解 + 独立缓存 Guendelman 堆叠冲击波传导。 */
export function solveManifoldsVelocity(manifolds, warmCache, { dt, velIters, warmStartScale, baumgarte, penetrationSlop }) {
  let totalContacts = 0;
  for (let mIdx = 0; mIdx < manifolds.length; mIdx += 1) {
    const m = manifolds[mIdx], [t1, t2] = computeTangentBasis(m.normal), clen = m.contacts.length;
    m.t1 = t1; m.t2 = t2;
    m.muStatic = m.bodyA ? Math.sqrt(m.bodyA.staticFriction * m.bodyB.staticFriction) : m.bodyB.staticFriction;
    m.muDynamic = m.bodyA ? Math.sqrt(m.bodyA.dynamicFriction * m.bodyB.dynamicFriction) : m.bodyB.dynamicFriction;
    m.restitution = m.bodyA ? Math.max(m.bodyA.restitution, m.bodyB.restitution) : m.bodyB.restitution;
    const prefix = `${m.bodyA ? m.bodyA.id : '_g'}:${m.bodyB.id}:`;
    for (let cIdx = 0; cIdx < clen; cIdx += 1) {
      const c = m.contacts[cIdx]; totalContacts += 1; c.key = `${prefix}${c.slot}`;
      const prev = warmCache.get(c.key);
      c.jn = prev ? prev.jn * warmStartScale : 0; c.jt1 = prev ? prev.jt1 * warmStartScale : 0; c.jt2 = prev ? prev.jt2 * warmStartScale : 0;
      c.spJn = 0; c.spJt1 = 0; c.spJt2 = 0;
      c.rA = m.bodyA ? [c.point[0] - m.bodyA.pos[0], c.point[1] - m.bodyA.pos[1], c.point[2] - m.bodyA.pos[2]] : [0, 0, 0];
      c.rB = [c.point[0] - m.bodyB.pos[0], c.point[1] - m.bodyB.pos[1], c.point[2] - m.bodyB.pos[2]];
      c.effN = calcJacobiEffMass(m.bodyA, m.bodyB, c.rA, c.rB, m.normal, clen, false);
      c.effT1 = calcJacobiEffMass(m.bodyA, m.bodyB, c.rA, c.rB, t1, clen, false);
      c.effT2 = calcJacobiEffMass(m.bodyA, m.bodyB, c.rA, c.rB, t2, clen, false);
      c.effNLockA = calcJacobiEffMass(m.bodyA, m.bodyB, c.rA, c.rB, m.normal, clen, true);
      c.effT1LockA = calcJacobiEffMass(m.bodyA, m.bodyB, c.rA, c.rB, t1, clen, true);
      c.effT2LockA = calcJacobiEffMass(m.bodyA, m.bodyB, c.rA, c.rB, t2, clen, true);
      const rv0 = relVelAt(m.bodyA, m.bodyB, c.rA, c.rB), vn0 = rv0[0] * m.normal[0] + rv0[1] * m.normal[1] + rv0[2] * m.normal[2];
      c.bias = (baumgarte / dt) * Math.max(0, c.depth - penetrationSlop) + (vn0 < -1.0 ? -m.restitution * vn0 : 0);
    }
  }
  // 全部接触偏置采样完毕后再统一施加 Warm-Start 冲量（杜绝单角点瞬时角速度误触发邻角恢复系数反弹！）
  for (let mIdx = 0; mIdx < manifolds.length; mIdx += 1) {
    const m = manifolds[mIdx], n = m.normal, t1 = m.t1, t2 = m.t2;
    for (const c of m.contacts) {
      if (c.jn === 0 && c.jt1 === 0 && c.jt2 === 0) continue;
      const px = n[0] * c.jn + t1[0] * c.jt1 + t2[0] * c.jt2, py = n[1] * c.jn + t1[1] * c.jt1 + t2[1] * c.jt2, pz = n[2] * c.jn + t1[2] * c.jt1 + t2[2] * c.jt2;
      if (m.bodyA) applyPointImpulse(m.bodyA, c.rA[0], c.rA[1], c.rA[2], -px, -py, -pz);
      applyPointImpulse(m.bodyB, c.rB[0], c.rB[1], c.rB[2], px, py, pz);
    }
  }
  for (let iter = 0; iter < velIters; iter += 1) {
    const rev = (iter & 1) === 1;
    for (let s = 0; s < manifolds.length; s += 1) solveOneManifoldSimultaneous(manifolds[rev ? manifolds.length - 1 - s : s], false);
  }
  warmCache.clear();
  for (let mIdx = 0; mIdx < manifolds.length; mIdx += 1) {
    for (const c of manifolds[mIdx].contacts) warmCache.set(c.key, { jn: c.jn, jt1: c.jt1, jt2: c.jt2 });
  }
  for (let sp = 0; sp < 4; sp += 1) {
    for (let s = 0; s < manifolds.length; s += 1) {
      const m = manifolds[s], a = m.bodyA;
      const aSlow = !a || a.isStatic || Math.hypot(a.vel[0], a.vel[1], a.vel[2], a.angVel[0], a.angVel[1], a.angVel[2]) < 0.25;
      if (m.normal[1] > 0.75 && aSlow) solveOneManifoldSimultaneous(m, true);
    }
  }
  return totalContacts;
}

/** 自底向上 NGS 位置投影消穿透（低速静堆叠自底向上锁死下层，彻底零下沉蠕动）。 */
export function solveManifoldsPositionProjection(manifolds, floorY, posIters = 6) {
  for (let pIter = 0; pIter < posIters; pIter += 1) {
    for (let mIdx = 0; mIdx < manifolds.length; mIdx += 1) {
      const m = manifolds[mIdx], a = m.bodyA, b = m.bodyB, n = m.normal;
      const aSlow = !a || a.isStatic || (n[1] > 0.75 && Math.hypot(a.vel[0], a.vel[1], a.vel[2]) < 0.25);
      const wA = a && !a.isStatic && !aSlow ? a.invMass : 0, wB = !b.isStatic ? b.invMass : 0, wSum = wA + wB;
      if (wSum <= 0) continue;
      let sumDepth = 0, cnt = 0;
      for (let cIdx = 0; cIdx < m.contacts.length; cIdx += 1) {
        const c = m.contacts[cIdx], pB = localToWorld(b.pos, b.R, c.localB[0], c.localB[1], c.localB[2]);
        const d = a
          ? ((localToWorld(a.pos, a.R, c.localA[0], c.localA[1], c.localA[2])[0] - pB[0]) * n[0] +
             (localToWorld(a.pos, a.R, c.localA[0], c.localA[1], c.localA[2])[1] - pB[1]) * n[1] +
             (localToWorld(a.pos, a.R, c.localA[0], c.localA[1], c.localA[2])[2] - pB[2]) * n[2])
          : (floorY - pB[1]);
        if (d > 0) { sumDepth += d; cnt += 1; }
      }
      const corr = cnt > 0 ? Math.max(0, (sumDepth / cnt) - 0.0001) * 0.75 : 0;
      if (corr > 0) {
        if (wA > 0) { const sA = corr * (wA / wSum); a.pos[0] -= n[0] * sA; a.pos[1] -= n[1] * sA; a.pos[2] -= n[2] * sA; }
        if (wB > 0) { const sB = corr * (wB / wSum); b.pos[0] += n[0] * sB; b.pos[1] += n[1] * sB; b.pos[2] += n[2] * sB; }
      }
    }
  }
}
