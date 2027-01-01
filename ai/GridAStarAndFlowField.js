// GridAStarAndFlowField.js — 零 GC 网格 A*（重导出自 GridAStarPathfinder）与多目标群体 FlowField 流场寻路（<=235L）。

import {
  NAV_CELL_BLOCKED,
  NAV_CELL_WALKABLE_DEFAULT,
  NAV_DIRS_8,
  createNavigationGrid,
  findGridAStarPath,
} from './GridAStarPathfinder.js';

export { NAV_CELL_BLOCKED, NAV_CELL_WALKABLE_DEFAULT, createNavigationGrid, findGridAStarPath };

const INF_COST = 0x3fffffff;

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/** 创建多目标群体 FlowField 流场求解器（预分配类型化数组，反复重算 0 内存泄漏）。 */
export function createFlowFieldSolver(navGrid) {
  const totalCells = navGrid.width * navGrid.height;
  const integrationField = new Uint32Array(totalCells);
  const flowDirX = new Float32Array(totalCells);
  const flowDirZ = new Float32Array(totalCells);
  const inQueue = new Uint8Array(totalCells);
  const queueBuffer = new Int32Array(totalCells + 1);
  let buildVersion = 0;
  let lastTargetCount = 0;

  /** 针对一个或多个世界空间目标点计算全图集成场（Integration Field）与流向向量场（Flow Field）。 */
  function computeForTargets(worldTargets = []) {
    integrationField.fill(INF_COST);
    flowDirX.fill(0);
    flowDirZ.fill(0);
    inQueue.fill(0);

    let head = 0, tail = 0, validTargets = 0;
    const queueCap = queueBuffer.length;

    for (let i = 0; i < worldTargets.length; i += 1) {
      const t = worldTargets[i];
      if (!t) continue;
      const g = navGrid.worldToGrid(t.x, t.z);
      if (!navGrid.isWalkable(g.gx, g.gz)) continue;
      const idx = navGrid.cellIndex(g.gx, g.gz);
      if (integrationField[idx] === 0) continue;
      integrationField[idx] = 0;
      queueBuffer[tail] = idx;
      tail = (tail + 1) % queueCap;
      inQueue[idx] = 1;
      validTargets += 1;
    }

    while (head !== tail) {
      const cur = queueBuffer[head];
      head = (head + 1) % queueCap;
      inQueue[cur] = 0;

      const curCost = integrationField[cur];
      const cx = cur % navGrid.width, cz = Math.floor(cur / navGrid.width);
      for (let d = 0; d < 4; d += 1) {
        const nx = cx + NAV_DIRS_8[d][0], nz = cz + NAV_DIRS_8[d][1];
        if (!navGrid.isWalkable(nx, nz)) continue;
        const nIdx = navGrid.cellIndex(nx, nz);
        const nextCost = curCost + navGrid.costField[nIdx] * 10;
        if (nextCost < integrationField[nIdx]) {
          integrationField[nIdx] = nextCost;
          if (!inQueue[nIdx]) {
            queueBuffer[tail] = nIdx;
            tail = (tail + 1) % queueCap;
            inQueue[nIdx] = 1;
          }
        }
      }
    }

    for (let z = 0; z < navGrid.height; z += 1) {
      for (let x = 0; x < navGrid.width; x += 1) {
        const idx = navGrid.cellIndex(x, z);
        if (integrationField[idx] >= INF_COST || integrationField[idx] === 0) continue;
        let bestCost = integrationField[idx], bestDx = 0, bestDz = 0;
        for (let d = 0; d < NAV_DIRS_8.length; d += 1) {
          const [ox, oz] = NAV_DIRS_8[d];
          const nx = x + ox, nz = z + oz;
          if (!navGrid.isWalkable(nx, nz)) continue;
          if (ox !== 0 && oz !== 0 && (!navGrid.isWalkable(x + ox, z) || !navGrid.isWalkable(x, z + oz))) continue;
          const nCost = integrationField[navGrid.cellIndex(nx, nz)];
          if (nCost < bestCost) { bestCost = nCost; bestDx = ox; bestDz = oz; }
        }
        const len = Math.hypot(bestDx, bestDz);
        if (len > 1e-5) { flowDirX[idx] = bestDx / len; flowDirZ[idx] = bestDz / len; }
      }
    }

    buildVersion += 1;
    lastTargetCount = validTargets;
    return { buildVersion, validTargets };
  }

  /** O(1) 采样世界坐标 (wx, wz) 处的流场引导向量与到目标的网格积分代价。 */
  function sampleFlowAtWorld(wx, wz) {
    const g = navGrid.worldToGrid(wx, wz);
    if (!navGrid.inBounds(g.gx, g.gz)) return { x: 0, z: 0, integrationCost: INF_COST, reachable: false };
    const idx = navGrid.cellIndex(g.gx, g.gz);
    const cost = integrationField[idx];
    return { x: flowDirX[idx], z: flowDirZ[idx], integrationCost: cost, reachable: cost < INF_COST };
  }

  /** 批量推进 200+ 群怪沿 FlowField 绕障行进，并叠加轻量局部个体分离防重合成单点。 */
  function stepCrowdAgents(agents, deltaSeconds, options = {}) {
    const dt = Math.max(0, Math.min(0.05, sanitizeFinite(deltaSeconds, 1 / 60)));
    const defaultSpeed = Math.max(0.5, sanitizeFinite(options.defaultSpeedMetersPerSec, 4.2));
    const sepRadius = Math.max(0.2, sanitizeFinite(options.separationRadiusMeters, 0.75));
    const sepStrength = Math.max(0, sanitizeFinite(options.separationStrength, 0.65));

    const invSep = 1 / sepRadius;
    const spatialBuckets = new Map();
    for (let i = 0; i < agents.length; i += 1) {
      const a = agents[i];
      const key = `${Math.floor(a.x * invSep)},${Math.floor(a.z * invSep)}`;
      let list = spatialBuckets.get(key);
      if (!list) { list = []; spatialBuckets.set(key, list); }
      list.push(i);
    }

    let reachedCount = 0;
    for (let i = 0; i < agents.length; i += 1) {
      const a = agents[i];
      const flow = sampleFlowAtWorld(a.x, a.z);
      if (flow.integrationCost === 0) { reachedCount += 1; continue; }

      let dirX = flow.x, dirZ = flow.z;
      if (sepStrength > 0) {
        const bx = Math.floor(a.x * invSep), bz = Math.floor(a.z * invSep);
        let sepX = 0, sepZ = 0;
        for (let ox = -1; ox <= 1; ox += 1) {
          for (let oz = -1; oz <= 1; oz += 1) {
            const bucket = spatialBuckets.get(`${bx + ox},${bz + oz}`);
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k += 1) {
              const j = bucket[k];
              if (j === i) continue;
              const other = agents[j];
              const dx = a.x - other.x, dz = a.z - other.z;
              const d = Math.hypot(dx, dz);
              if (d < sepRadius && d > 1e-4) {
                const w = (sepRadius - d) / sepRadius;
                sepX += (dx / d) * w; sepZ += (dz / d) * w;
              }
            }
          }
        }
        dirX += sepX * sepStrength;
        dirZ += sepZ * sepStrength;
      }

      const len = Math.hypot(dirX, dirZ);
      if (len > 1e-4) {
        const spd = sanitizeFinite(a.speed, defaultSpeed);
        const nx = a.x + (dirX / len) * spd * dt;
        const nz = a.z + (dirZ / len) * spd * dt;
        const nextGrid = navGrid.worldToGrid(nx, nz);
        if (navGrid.isWalkable(nextGrid.gx, nextGrid.gz)) {
          a.x = nx; a.z = nz;
        } else {
          const tryX = navGrid.worldToGrid(nx, a.z);
          if (navGrid.isWalkable(tryX.gx, tryX.gz)) a.x = nx;
          const tryZ = navGrid.worldToGrid(a.x, nz);
          if (navGrid.isWalkable(tryZ.gx, tryZ.gz)) a.z = nz;
        }
      }
    }
    return { agentCount: agents.length, reachedCount };
  }

  /** 100m 原点漂移同步：平移导航网格世界原点及可选活跃群体坐标（流场数组本身 0 重算、0 误差！）。 */
  function applyOriginShift(deltaX, deltaY = 0, deltaZ = 0, agents = null) {
    navGrid.applyOriginShift(deltaX, deltaY, deltaZ);
    if (Array.isArray(agents)) {
      const dx = sanitizeFinite(deltaX, 0), dz = sanitizeFinite(deltaZ, 0);
      for (let i = 0; i < agents.length; i += 1) { agents[i].x += dx; agents[i].z += dz; }
    }
  }

  return {
    navGrid, integrationField, flowDirX, flowDirZ,
    computeForTargets, sampleFlowAtWorld, stepCrowdAgents, applyOriginShift,
    getStats: () => ({ buildVersion, lastTargetCount, totalCells }),
  };
}
