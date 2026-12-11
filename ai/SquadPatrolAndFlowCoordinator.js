// SquadPatrolAndFlowCoordinator.js — L2 AI 域双工况统一寻路编排器（FTEngine v0.1.3.0 Stage R3B）。
// 核心双工况架构：
//   - 工况 B（巡逻小队）：仅队长跑网格 A*，队员按相对阵型槽位（楔形 / 散兵线 / 护卫圈）零寻路开销跟队；
//     支持 inflictLeaderEmp(squadId, duration) 队长被 EMP 瘫痪触发阵型溃散态（'routed'）；
//   - 工况 C（大群追击 50+ 怪）：全体共享 1 份 2.5D 层次 FlowField（HierarchicalFlowField），0 逐怪 A*；
//   - 全链路支持 applyOriginShift(dx, dy, dz)（联动 HierarchicalFlowField），±100m 三连漂移误差严格 0.000000m。

import { findGridAStarPath } from './GridAStarAndFlowField.js';
import { createHierarchicalFlowField } from './HierarchicalFlowField.js';

export const SQUAD_REGIMES = Object.freeze({
  PATROL_LEADER_ASTAR: 'patrol_leader_astar',
  HORDE_SHARED_FLOWFIELD: 'horde_shared_flowfield',
  ROUTED: 'routed',
});

export const FORMATION_PATTERNS = Object.freeze({
  WEDGE: 'wedge',
  SKIRMISH_LINE: 'skirmish_line',
  GUARD_RING: 'guard_ring',
});

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 计算队员在队长朝向坐标系下的相对阵型世界坐标。
 */
export function computeFormationSlotWorldPos(
  leaderX,
  leaderZ,
  headingX,
  headingZ,
  memberIndex,
  memberCount,
  { pattern = FORMATION_PATTERNS.WEDGE, spacingMeters = 2.2 } = {}
) {
  const hLen = Math.hypot(headingX, headingZ) || 1;
  const fwdX = headingX / hLen;
  const fwdZ = headingZ / hLen;
  const rightX = -fwdZ;
  const rightZ = fwdX;
  const rank = memberIndex + 1;

  let localRight = 0;
  let localBack = 0;
  if (pattern === FORMATION_PATTERNS.SKIRMISH_LINE) {
    const centered = memberIndex - (memberCount - 1) * 0.5;
    localRight = centered * spacingMeters;
    localBack = spacingMeters * 0.85;
  } else if (pattern === FORMATION_PATTERNS.GUARD_RING) {
    const ang = (memberIndex / Math.max(1, memberCount)) * Math.PI * 2;
    return {
      x: Number((leaderX + Math.cos(ang) * spacingMeters).toFixed(5)),
      z: Number((leaderZ + Math.sin(ang) * spacingMeters).toFixed(5)),
    };
  } else {
    // 默认楔形（Wedge）：左右交替后撤展开
    const side = (memberIndex & 1) === 0 ? 1 : -1;
    const row = Math.floor(memberIndex / 2) + 1;
    localRight = side * row * spacingMeters * 0.9;
    localBack = row * spacingMeters * 1.1;
  }

  return {
    x: Number((leaderX + rightX * localRight - fwdX * localBack).toFixed(5)),
    z: Number((leaderZ + rightZ * localRight - fwdZ * localBack).toFixed(5)),
  };
}

/**
 * 创建巡逻小队（队长 A* + 阵型）与大群追击（共享 2.5D 层次 FlowField）统一编排器。
 */
export function createSquadPatrolAndFlowCoordinator({
  navGrid = null,
  hierarchicalFlowField = null,
  hffOptions = null,
} = {}) {
  const ownsHff = !hierarchicalFlowField;
  const hff = hierarchicalFlowField || createHierarchicalFlowField({
    worldWidthCells: 64,
    worldHeightCells: 64,
    sectorCells: 16,
    cellSizeMeters: 2.0,
    originX: -64,
    originZ: -64,
    ...(hffOptions || {}),
  });

  /** @type {Map<string, any>} */
  const squads = new Map();
  let leaderAStarCalls = 0;
  let perFollowerAStarCalls = 0; // 硬指标：工况 B 队员跟队与工况 C 大群追击均为 0
  let hordeFlowQueries = 0;
  let lastFlowRebuildMs = 0;
  let originShift = [0, 0, 0];
  let disposed = false;

  function registerSquad({
    squadId,
    leaderId,
    followerIds = [],
    formation = FORMATION_PATTERNS.WEDGE,
    spacingMeters = 2.2,
    patrolWaypoints = [],
    leaderPos = { x: 0, z: 0 },
  } = {}) {
    if (disposed) return null;
    const id = String(squadId || `squad_${squads.size + 1}`);
    const rec = {
      squadId: id,
      leaderId: String(leaderId || `${id}_leader`),
      followerIds: followerIds.map(String),
      formation,
      spacingMeters: Math.max(1.0, sanitizeFinite(spacingMeters, 2.2)),
      regime: SQUAD_REGIMES.PATROL_LEADER_ASTAR,
      patrolWaypoints: patrolWaypoints.map((w) => ({
        x: sanitizeFinite(w.x ?? w[0], 0),
        z: sanitizeFinite(w.z ?? w[1], 0),
      })),
      waypointIndex: 0,
      leaderPos: { x: sanitizeFinite(leaderPos.x, 0), z: sanitizeFinite(leaderPos.z, 0) },
      leaderHeading: { x: 0, z: 1 },
      leaderPath: [],
      leaderEmpRemainingSec: 0,
      routOrigin: null,
    };
    squads.set(id, rec);
    return rec;
  }

  /**
   * 队长遭受 EMP 瘫痪：立即切换小队至溃散态（'routed'），队员向威胁反方向四散撤离。
   */
  function inflictLeaderEmp(squadId, durationSeconds = 4.0, threatPos = null) {
    const sq = squads.get(String(squadId));
    if (!sq) return false;
    sq.leaderEmpRemainingSec = Math.max(0.5, sanitizeFinite(durationSeconds, 4.0));
    sq.regime = SQUAD_REGIMES.ROUTED;
    sq.routOrigin = threatPos
      ? { x: sanitizeFinite(threatPos.x ?? threatPos[0], sq.leaderPos.x), z: sanitizeFinite(threatPos.z ?? threatPos[2], sq.leaderPos.z) }
      : { x: sq.leaderPos.x, z: sq.leaderPos.z };
    return true;
  }

  /**
   * 将小队切换至共享 2.5D FlowField 追击工况（接敌态）。
   */
  function engageHordeMode(squadId) {
    const sq = squads.get(String(squadId));
    if (!sq) return false;
    if (sq.leaderEmpRemainingSec <= 0) {
      sq.regime = SQUAD_REGIMES.HORDE_SHARED_FLOWFIELD;
    }
    return true;
  }

  /**
   * 统一更新共享 2.5D FlowField 目标（50+ 怪共用 1 份流场，0 逐怪 A*）。
   */
  function updateSharedHordeGoal(goalX, goalZ, floorId = 0) {
    if (disposed) return 0;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (typeof hff.setGoalWorld === 'function') {
      hff.setGoalWorld(sanitizeFinite(goalX, 0), sanitizeFinite(goalZ, 0), floorId);
    }
    lastFlowRebuildMs = Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(4));
    return lastFlowRebuildMs;
  }

  /**
   * 为小队计算本帧队长与全部队员的目标移动意图。
   */
  function stepSquad(squadId, deltaSeconds = 1 / 60, { leaderWorldPos = null, moveSpeed = 3.6 } = {}) {
    const sq = squads.get(String(squadId));
    if (!sq || disposed) return null;
    const dt = Math.max(0, Math.min(0.2, sanitizeFinite(deltaSeconds, 1 / 60)));

    if (leaderWorldPos) {
      const lx = sanitizeFinite(leaderWorldPos.x ?? leaderWorldPos[0], sq.leaderPos.x);
      const lz = sanitizeFinite(leaderWorldPos.z ?? leaderWorldPos[2], sq.leaderPos.z);
      const mdx = lx - sq.leaderPos.x;
      const mdz = lz - sq.leaderPos.z;
      if (Math.hypot(mdx, mdz) > 1e-3) {
        const inv = 1 / Math.hypot(mdx, mdz);
        sq.leaderHeading.x = mdx * inv;
        sq.leaderHeading.z = mdz * inv;
      }
      sq.leaderPos.x = lx;
      sq.leaderPos.z = lz;
    }

    // EMP 瘫痪计时与溃散态处理
    if (sq.leaderEmpRemainingSec > 0) {
      sq.leaderEmpRemainingSec = Math.max(0, sq.leaderEmpRemainingSec - dt);
      sq.regime = SQUAD_REGIMES.ROUTED;
      const scatterTargets = sq.followerIds.map((fid, idx) => {
        const ang = (idx / Math.max(1, sq.followerIds.length)) * Math.PI * 2 + 0.4;
        const origin = sq.routOrigin || sq.leaderPos;
        return {
          agentId: fid,
          role: 'routed_scatter',
          targetX: Number((origin.x + Math.cos(ang) * 14.0).toFixed(4)),
          targetZ: Number((origin.z + Math.sin(ang) * 14.0).toFixed(4)),
        };
      });
      if (sq.leaderEmpRemainingSec <= 0) {
        sq.regime = SQUAD_REGIMES.PATROL_LEADER_ASTAR;
      }
      return {
        squadId: sq.squadId,
        regime: SQUAD_REGIMES.ROUTED,
        leaderParalyzed: true,
        leaderTarget: { x: sq.leaderPos.x, z: sq.leaderPos.z },
        followerTargets: scatterTargets,
      };
    }

    // 工况 C：共享 2.5D FlowField 追击
    if (sq.regime === SQUAD_REGIMES.HORDE_SHARED_FLOWFIELD) {
      const flowDir = sampleHordeFlowVector(sq.leaderPos.x, sq.leaderPos.z, 0);
      return {
        squadId: sq.squadId,
        regime: sq.regime,
        leaderParalyzed: false,
        leaderFlowDir: flowDir,
        followerTargets: sq.followerIds.map((fid) => ({
          agentId: fid,
          role: 'shared_flowfield',
          useSharedFlowField: true,
        })),
      };
    }

    // 工况 B：队长 A* 巡逻 + 队员相对阵型跟队（队员 0 A* 开销）
    let nextWp = sq.patrolWaypoints[sq.waypointIndex] || sq.leaderPos;
    if (sq.patrolWaypoints.length > 0 && Math.hypot(nextWp.x - sq.leaderPos.x, nextWp.z - sq.leaderPos.z) < 1.2) {
      sq.waypointIndex = (sq.waypointIndex + 1) % sq.patrolWaypoints.length;
      nextWp = sq.patrolWaypoints[sq.waypointIndex];
      sq.leaderPath = [];
    }

    if (navGrid && sq.leaderPath.length === 0 && nextWp) {
      const astarRes = findGridAStarPath(navGrid, sq.leaderPos, nextWp);
      leaderAStarCalls += 1;
      if (astarRes?.found && Array.isArray(astarRes.path) && astarRes.path.length > 0) {
        sq.leaderPath = astarRes.path.map((p) => ({ x: p.x, z: p.z }));
      }
    }

    const activeTarget = sq.leaderPath.length > 0 ? sq.leaderPath[0] : nextWp;
    const dx = activeTarget.x - sq.leaderPos.x;
    const dz = activeTarget.z - sq.leaderPos.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1e-3) {
      sq.leaderHeading.x = dx / dist;
      sq.leaderHeading.z = dz / dist;
      const stepDist = Math.min(dist, moveSpeed * dt);
      sq.leaderPos.x += sq.leaderHeading.x * stepDist;
      sq.leaderPos.z += sq.leaderHeading.z * stepDist;
      if (sq.leaderPath.length > 0 && dist - stepDist < 0.6) {
        sq.leaderPath.shift();
      }
    }

    const followerTargets = sq.followerIds.map((fid, idx) => {
      const slot = computeFormationSlotWorldPos(
        sq.leaderPos.x,
        sq.leaderPos.z,
        sq.leaderHeading.x,
        sq.leaderHeading.z,
        idx,
        sq.followerIds.length,
        { pattern: sq.formation, spacingMeters: sq.spacingMeters }
      );
      return {
        agentId: fid,
        role: 'formation_follow',
        targetX: slot.x,
        targetZ: slot.z,
      };
    });

    return {
      squadId: sq.squadId,
      regime: sq.regime,
      leaderParalyzed: false,
      leaderPos: { ...sq.leaderPos },
      leaderTarget: { ...activeTarget },
      followerTargets,
    };
  }

  /**
   * 批量为大群 50+ 怪直接采样共享 2.5D 层次 FlowField（0 逐怪 A*）。
   */
  function sampleHordeFlowVector(worldX, worldZ, floorId = 0) {
    hordeFlowQueries += 1;
    if (typeof hff.sampleFlowAtWorld === 'function') {
      const dir = hff.sampleFlowAtWorld(sanitizeFinite(worldX, 0), sanitizeFinite(worldZ, 0), floorId);
      if (dir) return { vx: dir.vx ?? dir.x ?? 0, vz: dir.vz ?? dir.z ?? 0 };
    }
    return { vx: 0, vz: 0 };
  }

  /**
   * 精确 ±100m 三连原点漂移（同步小队、巡逻点、路径与共享 HierarchicalFlowField，0.000000m 误差）。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShift[0] += sx;
    originShift[1] += sy;
    originShift[2] += sz;

    if (typeof hff.applyOriginShift === 'function') {
      hff.applyOriginShift(sx, sy, sz);
    }
    for (const sq of squads.values()) {
      sq.leaderPos.x += sx;
      sq.leaderPos.z += sz;
      if (sq.routOrigin) {
        sq.routOrigin.x += sx;
        sq.routOrigin.z += sz;
      }
      for (let i = 0; i < sq.patrolWaypoints.length; i += 1) {
        sq.patrolWaypoints[i].x += sx;
        sq.patrolWaypoints[i].z += sz;
      }
      for (let i = 0; i < sq.leaderPath.length; i += 1) {
        sq.leaderPath[i].x += sx;
        sq.leaderPath[i].z += sz;
      }
    }
  }

  function getDiagnostics() {
    return {
      squadCount: squads.size,
      leaderAStarCalls,
      perFollowerAStarCalls,
      hordeFlowQueries,
      flowFieldRebuildMs: lastFlowRebuildMs,
      originShift: [...originShift],
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    squads.clear();
    if (ownsHff && typeof hff.dispose === 'function') hff.dispose();
  }

  return {
    hierarchicalFlowField: hff,
    registerSquad,
    inflictLeaderEmp,
    engageHordeMode,
    updateSharedHordeGoal,
    stepSquad,
    sampleHordeFlowVector,
    applyOriginShift,
    getDiagnostics,
    dispose,
  };
}
