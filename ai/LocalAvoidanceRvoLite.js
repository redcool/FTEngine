// LocalAvoidanceRvoLite.js — L2 AI 域窄门防卡死 RVO-lite 局部避障（FTEngine v0.1.3.0 Stage R3B）。
// 圆桌 M-20261211-001 硬防呆：
//   1. 原生内置 passagePriority 通行优先级（ESCORT > MELEE > RANGED），1.8m 窄门 4 怪并发错峰通行绝不顶死；
//   2. 零静态 import physics/：支持注入 clipDisplacementByWalls(agent, dx, dz) 或 L1 core/IPhysicsQueryContract.js 墙体射线裁切，严禁侧推穿墙；
//   3. 确定性卡死自愈检测（零裸 Math.random），实时累计 stuckRecoveries 并可直报 profiler/。

import { createPhysicsQueryContract } from '../core/IPhysicsQueryContract.js';

export const PASSAGE_PRIORITIES = Object.freeze({
  ESCORT: 3,
  MELEE: 2,
  RANGED: 1,
  CIVILIAN: 0,
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function hashAgentSign(id) {
  const s = String(id || 'a');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h & 1) === 0 ? 1 : -1;
}

/**
 * 创建轻量 RVO-lite 窄门通行礼让 + 墙体裁切 + 卡死自愈避障求解器。
 */
export function createLocalAvoidanceRvoLite({
  physicsQuery = null,
  clipDisplacementByWalls = null,
  neighborHorizonMeters = 2.6,
  stuckWindowSeconds = 0.65,
  stuckMinProgressMeters = 0.14,
  escortMinSpacingMeters = 1.1,
} = {}) {
  const phys = physicsQuery ? createPhysicsQueryContract(physicsQuery) : null;
  const stuckTrackers = new Map();
  let stuckRecoveries = 0;
  let wallClipCount = 0;
  let yieldEventsCount = 0;
  let originShift = [0, 0, 0];

  function defaultWallClip(agent, dx, dz) {
    if (typeof clipDisplacementByWalls === 'function') {
      const clipped = clipDisplacementByWalls(agent, dx, dz);
      if (clipped && typeof clipped === 'object') {
        const cx = sanitizeFinite(clipped.dx ?? clipped[0], dx);
        const cz = sanitizeFinite(clipped.dz ?? clipped[1], dz);
        if (Math.abs(cx - dx) > 1e-4 || Math.abs(cz - dz) > 1e-4) wallClipCount += 1;
        return { dx: cx, dz: cz };
      }
    }
    if (phys) {
      const dist = Math.hypot(dx, dz);
      if (dist > 1e-4) {
        const r = Math.max(0.25, sanitizeFinite(agent.radius, 0.35));
        const dir = [dx / dist, 0, dz / dist];
        const hit = phys.raycast([agent.x, agent.y || 0.9, agent.z], dir, dist + r);
        if (hit && Number.isFinite(hit.distance) && hit.distance < dist + r) {
          wallClipCount += 1;
          const allowed = Math.max(0, hit.distance - r - 0.02);
          return { dx: dir[0] * allowed, dz: dir[2] * allowed };
        }
      }
    }
    return { dx, dz };
  }

  /**
   * 对本帧所有活跃代理执行一步 RVO-lite 速度偏转、窄门通行优先级礼让、墙体裁切与卡死脱困。
   * 每个 agent 格式：{ id, x, z, y?, radius?, maxSpeed?, prefVx, prefVz, passagePriority?, isEscort? }
   */
  function stepAgents(agents = [], deltaSeconds = 1 / 60) {
    const dt = Math.max(0.001, Math.min(0.1, sanitizeFinite(deltaSeconds, 1 / 60)));
    const count = agents.length;
    const out = new Array(count);

    for (let i = 0; i < count; i += 1) {
      const a = agents[i];
      const radiusA = Math.max(0.22, sanitizeFinite(a.radius, 0.34));
      const maxSpeedA = Math.max(0.5, sanitizeFinite(a.maxSpeed, 4.0));
      const prioA = sanitizeFinite(a.passagePriority, PASSAGE_PRIORITIES.MELEE);

      let vx = sanitizeFinite(a.prefVx, 0);
      let vz = sanitizeFinite(a.prefVz, 0);
      const prefSpeed = Math.hypot(vx, vz);
      let speedScale = 1.0;
      let sepX = 0;
      let sepZ = 0;
      let yielded = false;

      for (let j = 0; j < count; j += 1) {
        if (i === j) continue;
        const b = agents[j];
        const radiusB = Math.max(0.22, sanitizeFinite(b.radius, 0.34));
        const prioB = sanitizeFinite(b.passagePriority, PASSAGE_PRIORITIES.MELEE);

        const dx = a.x - b.x;
        const dz = a.z - b.z;
        const dist = Math.hypot(dx, dz);
        const minSep = (a.isEscort || b.isEscort)
          ? Math.max(radiusA + radiusB + 0.15, escortMinSpacingMeters)
          : (radiusA + radiusB + 0.12);

        if (dist > neighborHorizonMeters) continue;

        // 确定性防重叠单位法向（距离极近时按 ID 哈希偏置打破对称，零 Math.random）
        let nx = 0;
        let nz = 0;
        if (dist > 1e-4) {
          nx = dx / dist;
          nz = dz / dist;
        } else {
          const s = hashAgentSign(a.id);
          nx = s;
          nz = 0;
        }

        // 1. 重叠与近距推离（根据 passagePriority 决定礼让权重：低优让路更多，高优更稳直行）
        const prioDiff = prioB - prioA; // >0 表示对方优先级高于自己，自己必须主动让道
        const selfYieldWeight = prioDiff > 0 ? 0.85 : prioDiff < 0 ? 0.25 : 0.52;

        if (dist < minSep) {
          const pen = (minSep - dist) / Math.max(0.1, minSep);
          sepX += nx * pen * maxSpeedA * 1.45 * selfYieldWeight;
          sepZ += nz * pen * maxSpeedA * 1.45 * selfYieldWeight;
        }

        // 2. 窄门汇聚礼让（当低优代理与高优代理同向挤向窄门或对向相遇时，低优降速并侧移错峰）
        if (prefSpeed > 0.15 && dist < minSep * 2.4) {
          const toBx = -nx;
          const toBz = -nz;
          const dirX = vx / prefSpeed;
          const dirZ = vz / prefSpeed;
          const closingDot = dirX * toBx + dirZ * toBz;
          if (closingDot > 0.35) {
            if (prioB > prioA || (prioB === prioA && String(a.id) > String(b.id))) {
              // 主动让行：降速让高优/先序单位先过门洞，并施以确定性侧向错位
              const sideSign = (dirX * toBz - dirZ * toBx) >= 0 ? -1 : 1;
              const tangX = -dirZ * sideSign;
              const tangZ = dirX * sideSign;
              const urgency = clamp(1.0 - dist / (minSep * 2.4), 0.15, 1.0);
              speedScale = Math.min(speedScale, 0.38);
              sepX += tangX * maxSpeedA * 0.65 * urgency;
              sepZ += tangZ * maxSpeedA * 0.65 * urgency;
              yielded = true;
            }
          }
        }
      }

      if (yielded) yieldEventsCount += 1;

      vx = vx * speedScale + sepX;
      vz = vz * speedScale + sepZ;

      // 3. 卡死检测与确定性脱困（若有意图速度但连续窗口位移不足，施加切向微偏脱困并累计 stuckRecoveries）
      let tracker = stuckTrackers.get(a.id);
      if (!tracker) {
        tracker = { anchorX: a.x, anchorZ: a.z, elapsed: 0, escapeSec: 0, escapeSign: hashAgentSign(a.id) };
        stuckTrackers.set(a.id, tracker);
      }

      let recoveredThisStep = false;
      if (prefSpeed > 0.4) {
        tracker.elapsed += dt;
        if (tracker.escapeSec > 0) {
          tracker.escapeSec = Math.max(0, tracker.escapeSec - dt);
          const dirX = a.prefVx / prefSpeed;
          const dirZ = a.prefVz / prefSpeed;
          vx += -dirZ * tracker.escapeSign * maxSpeedA * 0.65;
          vz += dirX * tracker.escapeSign * maxSpeedA * 0.65;
        } else if (tracker.elapsed >= stuckWindowSeconds) {
          const moved = Math.hypot(a.x - tracker.anchorX, a.z - tracker.anchorZ);
          if (moved < stuckMinProgressMeters) {
            stuckRecoveries += 1;
            recoveredThisStep = true;
            tracker.escapeSec = 0.35;
            tracker.escapeSign *= -1;
          }
          tracker.anchorX = a.x;
          tracker.anchorZ = a.z;
          tracker.elapsed = 0;
        }
      } else {
        tracker.anchorX = a.x;
        tracker.anchorZ = a.z;
        tracker.elapsed = 0;
      }

      // 限速
      const vLen = Math.hypot(vx, vz);
      if (vLen > maxSpeedA) {
        const s = maxSpeedA / vLen;
        vx *= s;
        vz *= s;
      }

      // 4. 墙体位移裁切（严禁 RVO 推力把单位挤穿薄墙）
      const proposedDx = vx * dt;
      const proposedDz = vz * dt;
      const clipped = defaultWallClip(a, proposedDx, proposedDz);
      const nextX = a.x + clipped.dx;
      const nextZ = a.z + clipped.dz;

      out[i] = {
        id: a.id,
        vx: Number((clipped.dx / dt).toFixed(4)),
        vz: Number((clipped.dz / dt).toFixed(4)),
        dx: Number(clipped.dx.toFixed(5)),
        dz: Number(clipped.dz.toFixed(5)),
        nextX: Number(nextX.toFixed(5)),
        nextZ: Number(nextZ.toFixed(5)),
        yielded,
        recoveredThisStep,
      };
    }

    return out;
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShift[0] += sx;
    originShift[1] += sy;
    originShift[2] += sz;
    for (const tr of stuckTrackers.values()) {
      tr.anchorX += sx;
      tr.anchorZ += sz;
    }
  }

  function getDiagnostics() {
    return {
      trackedAgents: stuckTrackers.size,
      stuckRecoveries,
      wallClipCount,
      yieldEventsCount,
      originShift: [...originShift],
    };
  }

  function exportDebugSnapshot(snapshotBuffer, agents = [], stepResults = []) {
    if (!snapshotBuffer || !snapshotBuffer.debugEnabled || !Array.isArray(agents)) return 0;
    let written = 0;
    for (let i = 0; i < agents.length; i += 1) {
      const a = agents[i];
      const r = stepResults[i];
      if (!a || !r) continue;
      const wallClipped = Math.abs(sanitizeFinite(r.vx, 0) - sanitizeFinite(a.prefVx, 0)) > 0.05 ||
        Math.abs(sanitizeFinite(r.vz, 0) - sanitizeFinite(a.prefVz, 0)) > 0.05;
      if (snapshotBuffer.pushRvoVector(
        sanitizeFinite(a.x, 0),
        sanitizeFinite(a.z, 0),
        sanitizeFinite(a.prefVx, 0),
        sanitizeFinite(a.prefVz, 0),
        sanitizeFinite(r.vx, 0),
        sanitizeFinite(r.vz, 0),
        Math.max(0.22, sanitizeFinite(a.radius, 0.34)),
        sanitizeFinite(a.passagePriority, PASSAGE_PRIORITIES.MELEE),
        Boolean(r.yielded),
        wallClipped
      )) {
        written += 1;
      }
    }
    return written;
  }

  function dispose() {
    stuckTrackers.clear();
  }

  return {
    stepAgents,
    applyOriginShift,
    exportDebugSnapshot,
    getDiagnostics,
    dispose,
  };
}
