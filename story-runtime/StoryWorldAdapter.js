// StoryWorldAdapter.js — 剧情运行时与 3D 世界桥接层（默认直连 FTEngine/ai-kit 网格 A* 绕墙寻路 + follow 防卡死收敛）。

import { findGridAStarPath } from '../ai-kit/GridAStarAndFlowField.js';
import { MOVE_SPEED_PRESETS } from './StorySchemaValidator.js';

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 解析速度预设（walk/jog/run 或正数 m/s）。
 */
export function resolveMoveSpeedMetersPerSec(speedSpec) {
  if (typeof speedSpec === 'string' && Object.prototype.hasOwnProperty.call(MOVE_SPEED_PRESETS, speedSpec)) {
    return MOVE_SPEED_PRESETS[speedSpec];
  }
  const num = Number(speedSpec);
  if (Number.isFinite(num) && num > 0) return Math.min(30, num);
  return MOVE_SPEED_PRESETS.walk;
}

function toVec3(input, fallback = { x: 0, y: 0, z: 0 }) {
  if (Array.isArray(input) && input.length >= 3) {
    return {
      x: sanitizeFinite(input[0], fallback.x),
      y: sanitizeFinite(input[1], fallback.y),
      z: sanitizeFinite(input[2], fallback.z),
    };
  }
  if (input && typeof input === 'object') {
    return {
      x: sanitizeFinite(input.x, fallback.x),
      y: sanitizeFinite(input.y, fallback.y),
      z: sanitizeFinite(input.z, fallback.z),
    };
  }
  return { ...fallback };
}

/**
 * 创建剧情世界桥接适配器：
 * - 自动将 actor_move 的寻路请求委托给 ai-kit/GridAStarAndFlowField（绕墙不穿墙）或项目自定义 findPath；
 * - follow 模式动态跟随领队偏移点，当领队抵达目标（leadFinished=true）后自动收敛结束，严禁永久卡死。
 */
export function createStoryWorldAdapter({
  navGrid = null,
  resolveAnchor = null,
  getActor = null,
  findPath = null,
  onActorMoved = null,
  onDialogue = null,
  onCue = null,
  onStateChange = null,
  onChoicePrompt = null,
  followSettleGraceSeconds = 3.2,
} = {}) {
  const activeMovesByTrackId = new Map();

  function resolvePoint(pointSpec) {
    if (Array.isArray(pointSpec) && pointSpec.length >= 3) {
      return toVec3(pointSpec);
    }
    if (typeof pointSpec === 'string' && pointSpec.trim() && typeof resolveAnchor === 'function') {
      const resolved = resolveAnchor(pointSpec.trim());
      if (resolved) return toVec3(resolved);
    }
    return null;
  }

  function findNearestWalkableWorld(pos, fallbackPos = null) {
    if (!navGrid) return { ...pos };
    const g = navGrid.worldToGrid(pos.x, pos.z);
    if (navGrid.isWalkable(g.gx, g.gz)) return { ...pos };
    for (let r = 1; r <= 4; r += 1) {
      let best = null;
      let bestDistSq = Infinity;
      for (let dz = -r; dz <= r; dz += 1) {
        for (let dx = -r; dx <= r; dx += 1) {
          if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
          const nx = g.gx + dx;
          const nz = g.gz + dz;
          if (!navGrid.isWalkable(nx, nz)) continue;
          const center = navGrid.gridToWorldCenter(nx, nz);
          const dSq = (center.x - pos.x) ** 2 + (center.z - pos.z) ** 2;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            best = { x: center.x, y: pos.y, z: center.z };
          }
        }
      }
      if (best) return best;
    }
    return fallbackPos ? { ...fallbackPos } : { ...pos };
  }

  function planPath(startPos, goalPos, fallbackGoal = null) {
    const safeStart = findNearestWalkableWorld(startPos);
    const safeGoal = findNearestWalkableWorld(goalPos, fallbackGoal);
    if (typeof findPath === 'function') {
      const custom = findPath(safeStart, safeGoal);
      if (Array.isArray(custom) && custom.length > 0) {
        return custom.map((p) => toVec3(p, { x: safeGoal.x, y: safeGoal.y, z: safeGoal.z }));
      }
    }
    if (navGrid) {
      const res = findGridAStarPath(navGrid, safeStart, safeGoal, { smoothPath: true });
      if (res.found && res.path.length > 0) {
        const waypoints = res.path.map((pt) => ({ x: pt.x, y: safeGoal.y, z: pt.z }));
        // 仅当精确目标点在可行走格内时替换末点，避免偏移点压入障碍格
        const gGoal = navGrid.worldToGrid(safeGoal.x, safeGoal.z);
        if (navGrid.isWalkable(gGoal.gx, gGoal.gz)) {
          waypoints[waypoints.length - 1] = { ...safeGoal };
        }
        // 剔除起点所在格中心，避免跟随重算路径时把角色拉回当前格中心导致原地踏步
        if (waypoints.length > 1) {
          waypoints.shift();
        }
        return waypoints;
      }
      return [];
    }
    return [{ ...safeGoal }];
  }

  function applyFaceTarget(actor, faceTargetSpec) {
    if (!actor || !faceTargetSpec) return;
    let targetPos = resolvePoint(faceTargetSpec);
    if (!targetPos && typeof faceTargetSpec === 'string' && typeof getActor === 'function') {
      const targetActor = getActor(faceTargetSpec);
      if (targetActor?.position) targetPos = toVec3(targetActor.position);
    }
    if (!targetPos) return;
    const dx = targetPos.x - actor.position.x;
    const dz = targetPos.z - actor.position.z;
    if (Math.hypot(dx, dz) > 1e-4) {
      actor.yawRadians = Math.atan2(dx, dz);
    }
  }

  function startActorMove(stepSpec, meta = {}) {
    const actor = typeof getActor === 'function' ? getActor(stepSpec.actor) : null;
    if (!actor || !actor.position) {
      return { trackId: meta.trackId || 'missing', done: true };
    }

    if (stepSpec.from) {
      const startAnchor = resolvePoint(stepSpec.from);
      if (startAnchor) {
        actor.position.x = startAnchor.x;
        actor.position.y = startAnchor.y;
        actor.position.z = startAnchor.z;
      }
    }

    const isFollow = typeof stepSpec.follow === 'string' && stepSpec.follow.trim().length > 0;
    const speed = resolveMoveSpeedMetersPerSec(stepSpec.speed || (isFollow ? 'jog' : 'walk'));
    const stopDistance = Math.max(0.08, sanitizeFinite(stepSpec.stopDistance, isFollow ? 1.4 : 0.15));
    const offset = stepSpec.offset ? toVec3(stepSpec.offset) : { x: 0, y: 0, z: 0 };

    let goalPos = null;
    let waypoints = [];
    if (!isFollow) {
      goalPos = resolvePoint(stepSpec.to);
      if (!goalPos) {
        return { trackId: meta.trackId || 'no_goal', done: true };
      }
      waypoints = planPath(actor.position, goalPos);
    } else {
      const leader = typeof getActor === 'function' ? getActor(stepSpec.follow) : null;
      if (leader?.position) {
        goalPos = {
          x: leader.position.x + offset.x,
          y: leader.position.y + offset.y,
          z: leader.position.z + offset.z,
        };
        waypoints = planPath(actor.position, goalPos);
      }
    }

    const handle = {
      trackId: meta.trackId || `mv_${Date.now()}`,
      actorId: stepSpec.actor,
      spec: stepSpec,
      isFollow,
      speed,
      stopDistance,
      offset,
      goalPos,
      lastPlannedGoal: goalPos ? { ...goalPos } : null,
      waypoints,
      waypointIndex: 0,
      leadFinishedElapsed: 0,
      elapsedSeconds: 0,
      done: false,
    };

    activeMovesByTrackId.set(handle.trackId, handle);
    return handle;
  }

  function updateActorMove(handle, deltaSeconds, { leadFinished = false } = {}) {
    if (!handle || handle.done) return { done: true };
    const dt = Math.max(0, Math.min(0.1, sanitizeFinite(deltaSeconds, 1 / 60)));
    handle.elapsedSeconds += dt;

    const actor = typeof getActor === 'function' ? getActor(handle.actorId) : null;
    if (!actor || !actor.position) {
      handle.done = true;
      activeMovesByTrackId.delete(handle.trackId);
      return { done: true };
    }

    // 跟随模式动态追踪领队坐标 + 偏移（偏移 > 0.65m 才重算 A* 路径避免抖动）
    if (handle.isFollow) {
      const leader = typeof getActor === 'function' ? getActor(handle.spec.follow) : null;
      if (!leader || !leader.position) {
        handle.done = true;
        activeMovesByTrackId.delete(handle.trackId);
        return { done: true };
      }
      const nextGoal = {
        x: leader.position.x + handle.offset.x,
        y: leader.position.y + handle.offset.y,
        z: leader.position.z + handle.offset.z,
      };
      const distToLeader = Math.hypot(
        leader.position.x - actor.position.x,
        leader.position.z - actor.position.z
      );

      if (leadFinished) {
        handle.leadFinishedElapsed += dt;
        // 领队抵达后，跟随者到达安全间距或宽限期满即收敛完结，绝不永久卡死
        if (distToLeader <= handle.stopDistance + 0.35 || handle.leadFinishedElapsed >= followSettleGraceSeconds) {
          applyFaceTarget(actor, handle.spec.faceTarget || handle.spec.follow);
          handle.done = true;
          activeMovesByTrackId.delete(handle.trackId);
          return { done: true };
        }
      }

      if (
        !handle.lastPlannedGoal ||
        Math.hypot(nextGoal.x - handle.lastPlannedGoal.x, nextGoal.z - handle.lastPlannedGoal.z) > 0.65
      ) {
        handle.goalPos = nextGoal;
        handle.lastPlannedGoal = { ...nextGoal };
        handle.waypoints = planPath(actor.position, nextGoal, leader.position);
        handle.waypointIndex = 0;
      }

      // 若仍在领队行进中且已经贴近 stopDistance，则暂缓脚步防止堆叠穿插
      if (!leadFinished && distToLeader <= handle.stopDistance) {
        applyFaceTarget(actor, handle.spec.follow);
        return { done: false };
      }
    }

    // 沿 A* 拐点逐步推进（follow 距领队偏远时温和提速追赶，防绕墙掉队）
    const catchUpBoost =
      handle.isFollow && handle.goalPos && Math.hypot(handle.goalPos.x - actor.position.x, handle.goalPos.z - actor.position.z) > handle.stopDistance * 1.4
        ? 1.28
        : 1.0;
    let remainingStep = handle.speed * catchUpBoost * dt;
    while (remainingStep > 1e-5 && handle.waypointIndex < handle.waypoints.length) {
      const targetPt = handle.waypoints[handle.waypointIndex];
      const dx = targetPt.x - actor.position.x;
      const dy = targetPt.y - actor.position.y;
      const dz = targetPt.z - actor.position.z;
      const dist = Math.hypot(dx, dy, dz);
      const isFinalWaypoint = handle.waypointIndex === handle.waypoints.length - 1;
      const arriveThreshold = isFinalWaypoint ? (handle.isFollow ? 0.25 : handle.stopDistance) : 0.12;

      if (dist <= arriveThreshold) {
        if (isFinalWaypoint && !handle.isFollow) {
          actor.position.x = targetPt.x;
          actor.position.y = targetPt.y;
          actor.position.z = targetPt.z;
        }
        handle.waypointIndex += 1;
        continue;
      }

      const travel = Math.min(remainingStep, dist);
      const nextX = actor.position.x + (dx / dist) * travel;
      const nextY = actor.position.y + (dy / dist) * travel;
      const nextZ = actor.position.z + (dz / dist) * travel;
      if (navGrid) {
        const ng = navGrid.worldToGrid(nextX, nextZ);
        if (navGrid.isWalkable(ng.gx, ng.gz)) {
          actor.position.x = nextX;
          actor.position.y = nextY;
          actor.position.z = nextZ;
        } else {
          // 贴墙角时仅沿可行走轴滑动，确保严格不穿入阻挡格
          const tryX = navGrid.worldToGrid(nextX, actor.position.z);
          if (navGrid.isWalkable(tryX.gx, tryX.gz)) actor.position.x = nextX;
          const tryZ = navGrid.worldToGrid(actor.position.x, nextZ);
          if (navGrid.isWalkable(tryZ.gx, tryZ.gz)) actor.position.z = nextZ;
          actor.position.y = nextY;
        }
      } else {
        actor.position.x = nextX;
        actor.position.y = nextY;
        actor.position.z = nextZ;
      }
      if (Math.hypot(dx, dz) > 1e-4) {
        actor.yawRadians = Math.atan2(dx, dz);
      }
      remainingStep -= travel;
    }

    onActorMoved?.({
      actorId: handle.actorId,
      position: { ...actor.position },
      yawRadians: actor.yawRadians || 0,
    });

    if (!handle.isFollow && handle.waypointIndex >= handle.waypoints.length) {
      applyFaceTarget(actor, handle.spec.faceTarget);
      handle.done = true;
      activeMovesByTrackId.delete(handle.trackId);
      return { done: true };
    }

    return { done: false };
  }

  function cancelActorMove(handle) {
    if (!handle) return;
    handle.done = true;
    activeMovesByTrackId.delete(handle.trackId);
  }

  function getActivePaths() {
    const out = [];
    for (const h of activeMovesByTrackId.values()) {
      const actor = typeof getActor === 'function' ? getActor(h.actorId) : null;
      if (!actor?.position || !h.waypoints.length) continue;
      out.push({
        actorId: h.actorId,
        isFollow: h.isFollow,
        points: [{ ...actor.position }, ...h.waypoints.slice(h.waypointIndex)],
      });
    }
    return out;
  }

  return {
    startActorMove,
    updateActorMove,
    cancelActorMove,
    getActivePaths,
    onDialogue,
    onCue,
    onStateChange,
    onChoicePrompt,
  };
}
