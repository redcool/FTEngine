// FtRopeAndCableSystem.js — XPBD 1D 绳索/缆线/拖车索物理系统（绞盘收放/双端动态锚定/风场重力/张力估算与超限拉断/粒子步进器可选桥 · 0 DOM/Three · <=295L）。

export const FT_ROPE_STATS_SCHEMA = 'ft.physics.rope-stats/v1';

const finiteOr = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function resolveAnchorInto(anchor, out) {
  if (!anchor) return false;
  const val = typeof anchor === 'function' ? anchor() : anchor;
  if (!val) return false;
  out[0] = finiteOr(val[0] ?? val.x, 0);
  out[1] = finiteOr(val[1] ?? val.y, 0);
  out[2] = finiteOr(val[2] ?? val.z, 0);
  return true;
}

/** 创建 XPBD 1D 绳索/缆线/拖车索物理系统（扁平 TypedArray 零 GC 热路径，支持 ±100m 原点漂移）。 */
export function createFtRopeAndCableSystem({
  gravity = [0, -9.81, 0],
  wind = [0, 0, 0],
  groundY = 0,
  substeps = 6,
  forceFieldSystem = null,
  onBreak = null,
} = {}) {
  const grav = [finiteOr(gravity?.[0], 0), finiteOr(gravity?.[1], -9.81), finiteOr(gravity?.[2], 0)];
  const envWind = [finiteOr(wind?.[0], 0), finiteOr(wind?.[1], 0), finiteOr(wind?.[2], 0)];
  let floorY = finiteOr(groundY, 0);
  const subStepCount = clamp(Math.trunc(finiteOr(substeps, 6)), 2, 16);

  const ropes = new Map();
  const scratchAnchor = [0, 0, 0], scratchPos3 = [0, 0, 0], scratchVel3 = [0, 0, 0], originShift = [0, 0, 0];
  let nextRopeSeq = 1, totalBreaks = 0, maxObservedTension = 0, disposed = false;

  function createRope({
    id = null, start = [0, 3, 0], end = [4, 3, 0], nodeCount = 12, length = null, minLength = 0.5, maxLength = null,
    nodeMass = 0.25, compliance = 0.0001, bendCompliance = 0.015, damping = 0.08, windDrag = 0.25,
    breakTension = Infinity, anchorStart = true, anchorEnd = false,
  } = {}) {
    if (disposed) return null;
    const ropeId = id ? String(id) : `rope_${nextRopeSeq++}`;
    const n = clamp(Math.trunc(finiteOr(nodeCount, 12)), 3, 128);
    const sx = finiteOr(start?.[0] ?? start?.x, 0), sy = finiteOr(start?.[1] ?? start?.y, 3), sz = finiteOr(start?.[2] ?? start?.z, 0);
    const ex = finiteOr(end?.[0] ?? end?.x, 4), ey = finiteOr(end?.[1] ?? end?.y, 3), ez = finiteOr(end?.[2] ?? end?.z, 0);
    const span = Math.max(0.1, Math.hypot(ex - sx, ey - sy, ez - sz));
    const initLen = Math.max(0.2, finiteOr(length, span));
    const minLen = clamp(finiteOr(minLength, 0.5), 0.1, initLen);
    const maxLen = Math.max(initLen, finiteOr(maxLength, initLen * 2.5));
    const baseInvMass = 1 / Math.max(0.01, finiteOr(nodeMass, 0.25));

    const pos = new Float32Array(n * 3), prevPos = new Float32Array(n * 3), vel = new Float32Array(n * 3);
    const invMass = new Float32Array(n), segActive = new Uint8Array(n - 1), segTension = new Float32Array(n - 1);
    for (let i = 0; i < n; i += 1) {
      const t = i / (n - 1), o = i * 3;
      pos[o] = sx + (ex - sx) * t; pos[o + 1] = sy + (ey - sy) * t; pos[o + 2] = sz + (ez - sz) * t;
      prevPos[o] = pos[o]; prevPos[o + 1] = pos[o + 1]; prevPos[o + 2] = pos[o + 2];
      invMass[i] = baseInvMass;
    }
    segActive.fill(1);

    const rope = {
      id: ropeId, nodeCount: n, baseInvMass, pos, prevPos, vel, invMass, segActive, segTension,
      currentLength: initLen, targetLength: initLen, minLength: minLen, maxLength: maxLen, winchSpeed: 8.0,
      compliance: Math.max(0, finiteOr(compliance, 0.0001)), bendCompliance: Math.max(0, finiteOr(bendCompliance, 0.015)),
      damping: clamp(finiteOr(damping, 0.08), 0, 5), windDrag: Math.max(0, finiteOr(windDrag, 0.25)),
      breakTension: Number.isFinite(Number(breakTension)) ? Math.max(1, Number(breakTension)) : Infinity,
      startAnchor: anchorStart === true ? [sx, sy, sz] : (anchorStart || null),
      endAnchor: anchorEnd === true ? [ex, ey, ez] : (anchorEnd || null),
      startReaction: [0, 0, 0], endReaction: [0, 0, 0],
      broken: false, brokenSegmentIndex: -1, maxTension: 0,
      boundStepper: null, boundParticleIndices: null,
    };
    rope.invMass[0] = rope.startAnchor ? 0 : baseInvMass;
    rope.invMass[n - 1] = rope.endAnchor ? 0 : baseInvMass;
    ropes.set(ropeId, rope);
    return ropeId;
  }

  function setAnchorStart(ropeId, anchorOrNull) {
    const r = ropes.get(String(ropeId)); if (!r) return false;
    r.startAnchor = anchorOrNull ? (Array.isArray(anchorOrNull) ? [...anchorOrNull] : anchorOrNull) : null;
    r.invMass[0] = r.startAnchor ? 0 : r.baseInvMass; return true;
  }
  function setAnchorEnd(ropeId, anchorOrNull) {
    const r = ropes.get(String(ropeId)); if (!r) return false;
    r.endAnchor = anchorOrNull ? (Array.isArray(anchorOrNull) ? [...anchorOrNull] : anchorOrNull) : null;
    r.invMass[r.nodeCount - 1] = r.endAnchor ? 0 : r.baseInvMass; return true;
  }
  function setWinchLength(ropeId, targetLen, { immediate = false, winchSpeed = null } = {}) {
    const r = ropes.get(String(ropeId)); if (!r) return false;
    r.targetLength = clamp(finiteOr(targetLen, r.currentLength), r.minLength, r.maxLength);
    if (winchSpeed !== null) r.winchSpeed = Math.max(0.2, finiteOr(winchSpeed, r.winchSpeed));
    if (immediate) r.currentLength = r.targetLength; return true;
  }
  function bindParticleStepper(ropeId, stepper, particleIndices = []) {
    const r = ropes.get(String(ropeId));
    if (!r || !stepper || typeof stepper.getSoaBuffers !== 'function') return false;
    r.boundStepper = stepper; r.boundParticleIndices = Int32Array.from(particleIndices.slice(0, r.nodeCount)); return true;
  }

  function solveDistancePair(pos, invMass, a, b, restLen, alpha) {
    const oa = a * 3, ob = b * 3;
    const wA = invMass[a], wB = invMass[b], wSum = wA + wB;
    if (wSum <= 0) return 0;
    const dx = pos[ob] - pos[oa], dy = pos[ob + 1] - pos[oa + 1], dz = pos[ob + 2] - pos[oa + 2];
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-7) return 0;
    const err = dist - restLen;
    const lambda = -err / (wSum + alpha);
    const nx = dx / dist, ny = dy / dist, nz = dz / dist;
    if (wA > 0) { pos[oa] -= nx * lambda * wA; pos[oa + 1] -= ny * lambda * wA; pos[oa + 2] -= nz * lambda * wA; }
    if (wB > 0) { pos[ob] += nx * lambda * wB; pos[ob + 1] += ny * lambda * wB; pos[ob + 2] += nz * lambda * wB; }
    return Math.abs(lambda);
  }

  function stepRope(r, dt, forceField) {
    const n = r.nodeCount, subDt = dt / subStepCount, invSubDtSq = 1 / (subDt * subDt);
    // 绞盘平滑收放绳长
    const lenDiff = r.targetLength - r.currentLength;
    if (Math.abs(lenDiff) > 1e-4) {
      const maxDelta = r.winchSpeed * dt;
      r.currentLength += clamp(lenDiff, -maxDelta, maxDelta);
    }
    const segRest = r.currentLength / (n - 1), distAlpha = r.compliance * invSubDtSq, bendAlpha = r.bendCompliance * invSubDtSq;

    // 若挂载统一粒子步进器，步进前拉取自由节点最新位置
    if (r.boundStepper && r.boundParticleIndices) {
      const soa = r.boundStepper.getSoaBuffers();
      for (let i = 0; i < r.boundParticleIndices.length; i += 1) {
        const pIdx = r.boundParticleIndices[i];
        if (pIdx < 0 || pIdx >= soa.particleCount || r.invMass[i] === 0) continue;
        const o = i * 3, po = pIdx * 4;
        r.pos[o] = soa.posInvMass[po]; r.pos[o + 1] = soa.posInvMass[po + 1]; r.pos[o + 2] = soa.posInvMass[po + 2];
        r.vel[o] = soa.velDamping[po]; r.vel[o + 1] = soa.velDamping[po + 1]; r.vel[o + 2] = soa.velDamping[po + 2];
      }
    }

    r.segTension.fill(0);
    r.startReaction[0] = 0; r.startReaction[1] = 0; r.startReaction[2] = 0;
    r.endReaction[0] = 0; r.endReaction[1] = 0; r.endReaction[2] = 0;

    for (let s = 0; s < subStepCount; s += 1) {
      // 1. 预测位置（重力 + 空气风阻 + 可选 ForceFieldVolume）
      const damp = Math.exp(-r.damping * subDt);
      for (let i = 0; i < n; i += 1) {
        const o = i * 3;
        r.prevPos[o] = r.pos[o]; r.prevPos[o + 1] = r.pos[o + 1]; r.prevPos[o + 2] = r.pos[o + 2];
        if (r.invMass[i] <= 0) continue;
        let ax = grav[0] + (envWind[0] - r.vel[o]) * r.windDrag;
        let ay = grav[1] + (envWind[1] - r.vel[o + 1]) * r.windDrag;
        let az = grav[2] + (envWind[2] - r.vel[o + 2]) * r.windDrag;
        if (forceField && typeof forceField.sampleAccelerationAt === 'function') {
          scratchPos3[0] = r.pos[o]; scratchPos3[1] = r.pos[o + 1]; scratchPos3[2] = r.pos[o + 2];
          scratchVel3[0] = r.vel[o]; scratchVel3[1] = r.vel[o + 1]; scratchVel3[2] = r.vel[o + 2];
          const fa = forceField.sampleAccelerationAt(scratchPos3, scratchVel3);
          ax += finiteOr(fa.x, 0); ay += finiteOr(fa.y, 0); az += finiteOr(fa.z, 0);
        }
        r.vel[o] = (r.vel[o] + ax * subDt) * damp;
        r.vel[o + 1] = (r.vel[o + 1] + ay * subDt) * damp;
        r.vel[o + 2] = (r.vel[o + 2] + az * subDt) * damp;
        r.pos[o] += r.vel[o] * subDt; r.pos[o + 1] += r.vel[o + 1] * subDt; r.pos[o + 2] += r.vel[o + 2] * subDt;
        if (r.pos[o + 1] < floorY) { r.pos[o + 1] = floorY; }
      }

      // 2. 强制锁定位姿至动态首尾锚点（车辆拖车钩/吊臂）
      if (resolveAnchorInto(r.startAnchor, scratchAnchor)) { r.pos[0] = scratchAnchor[0]; r.pos[1] = scratchAnchor[1]; r.pos[2] = scratchAnchor[2]; }
      if (resolveAnchorInto(r.endAnchor, scratchAnchor)) { const lo = (n - 1) * 3; r.pos[lo] = scratchAnchor[0]; r.pos[lo + 1] = scratchAnchor[1]; r.pos[lo + 2] = scratchAnchor[2]; }

      // 3. XPBD 距离与 2-hop 弯曲约束求解 + 实时张力估算
      for (let i = 0; i < n - 1; i += 1) {
        if (r.segActive[i] === 0) continue;
        const absLambda = solveDistancePair(r.pos, r.invMass, i, i + 1, segRest, distAlpha);
        const tension = absLambda * invSubDtSq;
        if (tension > r.segTension[i]) r.segTension[i] = tension;
      }
      for (let i = 0; i < n - 2; i += 1) {
        if (r.segActive[i] === 0 || r.segActive[i + 1] === 0) continue;
        solveDistancePair(r.pos, r.invMass, i, i + 2, segRest * 1.98, bendAlpha);
      }

      // 4. 更新节点速度
      for (let i = 0; i < n; i += 1) {
        const o = i * 3;
        r.vel[o] = (r.pos[o] - r.prevPos[o]) / subDt;
        r.vel[o + 1] = (r.pos[o + 1] - r.prevPos[o + 1]) / subDt;
        r.vel[o + 2] = (r.pos[o + 2] - r.prevPos[o + 2]) / subDt;
      }
    }

    // 5. 计算首尾锚点反作用拉力与超张力拉断分离判定
    let peakTension = 0, peakSeg = -1;
    for (let i = 0; i < n - 1; i += 1) {
      if (r.segActive[i] === 1 && r.segTension[i] > peakTension) { peakTension = r.segTension[i]; peakSeg = i; }
    }
    // 兼顾静张力（首尾刚性硬拉过长时直接估算轴向张力，防纯零质量锚点间拉断盲区）
    if (!r.broken && r.startAnchor && r.endAnchor) {
      const endOff = (n - 1) * 3;
      const anchorDist = Math.hypot(r.pos[endOff] - r.pos[0], r.pos[endOff + 1] - r.pos[1], r.pos[endOff + 2] - r.pos[2]);
      const overStretch = Math.max(0, anchorDist - r.currentLength);
      const axialTension = overStretch > 0 ? overStretch / Math.max(1e-5, r.compliance * 10) : 0;
      if (axialTension > peakTension) { peakTension = axialTension; peakSeg = Math.floor((n - 1) * 0.5); }
    }
    r.maxTension = peakTension;
    if (peakTension > maxObservedTension) maxObservedTension = peakTension;

    if (r.segActive[0] === 1 && peakTension > 0) {
      const d0x = r.pos[3] - r.pos[0], d0y = r.pos[4] - r.pos[1], d0z = r.pos[5] - r.pos[2];
      const l0 = Math.hypot(d0x, d0y, d0z) || 1;
      r.startReaction[0] = (d0x / l0) * peakTension; r.startReaction[1] = (d0y / l0) * peakTension; r.startReaction[2] = (d0z / l0) * peakTension;
    }
    if (r.segActive[n - 2] === 1 && peakTension > 0) {
      const lo = (n - 1) * 3, po = (n - 2) * 3;
      const d1x = r.pos[po] - r.pos[lo], d1y = r.pos[po + 1] - r.pos[lo + 1], d1z = r.pos[po + 2] - r.pos[lo + 2];
      const l1 = Math.hypot(d1x, d1y, d1z) || 1;
      r.endReaction[0] = (d1x / l1) * peakTension; r.endReaction[1] = (d1y / l1) * peakTension; r.endReaction[2] = (d1z / l1) * peakTension;
    }

    if (!r.broken && peakSeg >= 0 && peakTension > r.breakTension) {
      r.segActive[peakSeg] = 0; r.broken = true; r.brokenSegmentIndex = peakSeg; totalBreaks += 1;
      const bo = peakSeg * 3;
      onBreak?.({ ropeId: r.id, segmentIndex: peakSeg, tension: peakTension, breakTension: r.breakTension, position: [r.pos[bo], r.pos[bo + 1], r.pos[bo + 2]] });
    }

    // 回写节点位置与速度至统一粒子步进器
    if (r.boundStepper && r.boundParticleIndices) {
      const soa = r.boundStepper.getSoaBuffers();
      for (let i = 0; i < r.boundParticleIndices.length; i += 1) {
        const pIdx = r.boundParticleIndices[i];
        if (pIdx < 0 || pIdx >= soa.particleCount) continue;
        const o = i * 3, po = pIdx * 4;
        soa.posInvMass[po] = r.pos[o]; soa.posInvMass[po + 1] = r.pos[o + 1]; soa.posInvMass[po + 2] = r.pos[o + 2];
        soa.velDamping[po] = r.vel[o]; soa.velDamping[po + 1] = r.vel[o + 1]; soa.velDamping[po + 2] = r.vel[o + 2];
      }
    }
  }

  function step(deltaSeconds = 1 / 60, { forceField = forceFieldSystem } = {}) {
    if (disposed || ropes.size === 0) return { steppedRopes: 0 };
    const dt = clamp(finiteOr(deltaSeconds, 1 / 60), 1 / 240, 0.05);
    for (const r of ropes.values()) stepRope(r, dt, forceField);
    return { steppedRopes: ropes.size };
  }

  function getRopeState(ropeId) {
    const r = ropes.get(String(ropeId)); if (!r) return null;
    const nodes = new Array(r.nodeCount);
    for (let i = 0; i < r.nodeCount; i += 1) nodes[i] = [r.pos[i * 3], r.pos[i * 3 + 1], r.pos[i * 3 + 2]];
    return {
      id: r.id, nodeCount: r.nodeCount, currentLength: r.currentLength, targetLength: r.targetLength,
      broken: r.broken, brokenSegmentIndex: r.brokenSegmentIndex, maxTension: r.maxTension,
      startReaction: [...r.startReaction], endReaction: [...r.endReaction], nodes,
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = finiteOr(dx, 0), sy = finiteOr(dy, 0), sz = finiteOr(dz, 0);
    originShift[0] += sx; originShift[1] += sy; originShift[2] += sz; floorY += sy;
    for (const r of ropes.values()) {
      for (let i = 0; i < r.nodeCount; i += 1) {
        const o = i * 3;
        r.pos[o] += sx; r.pos[o + 1] += sy; r.pos[o + 2] += sz;
        r.prevPos[o] += sx; r.prevPos[o + 1] += sy; r.prevPos[o + 2] += sz;
      }
      if (Array.isArray(r.startAnchor)) { r.startAnchor[0] += sx; r.startAnchor[1] += sy; r.startAnchor[2] += sz; }
      if (Array.isArray(r.endAnchor)) { r.endAnchor[0] += sx; r.endAnchor[1] += sy; r.endAnchor[2] += sz; }
    }
  }

  function getStatsSnapshot() {
    let brokenRopeCount = 0, totalNodes = 0;
    for (const r of ropes.values()) { totalNodes += r.nodeCount; if (r.broken) brokenRopeCount += 1; }
    return {
      schema: FT_ROPE_STATS_SCHEMA, ropeCount: ropes.size, activeRopeCount: ropes.size - brokenRopeCount,
      brokenRopeCount, totalNodes, totalBreaks, maxObservedTension: Number(maxObservedTension.toFixed(2)),
      totalOriginShift: [...originShift], disposed,
    };
  }

  return {
    createRope, removeRope: (id) => ropes.delete(String(id)),
    setAnchorStart, setAnchorEnd, releaseAnchorStart: (id) => setAnchorStart(id, null), releaseAnchorEnd: (id) => setAnchorEnd(id, null),
    setWinchLength, adjustWinchLength: (id, delta, opts) => { const r = ropes.get(String(id)); return r ? setWinchLength(id, r.targetLength + finiteOr(delta, 0), opts) : false; },
    bindParticleStepper, step, getRopeState,
    getEndReactionForces: (id) => { const r = ropes.get(String(id)); return r ? { startForce: [...r.startReaction], endForce: [...r.endReaction] } : null; },
    setWind: (w) => { if (Array.isArray(w)) { envWind[0] = finiteOr(w[0], 0); envWind[1] = finiteOr(w[1], 0); envWind[2] = finiteOr(w[2], 0); } },
    applyOriginShift, getStatsSnapshot, getDiagnostics: getStatsSnapshot,
    dispose() { disposed = true; ropes.clear(); },
  };
}
