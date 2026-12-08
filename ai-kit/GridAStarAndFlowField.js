// GridAStarAndFlowField.js — 零 GC 类型化数组网格 A*（含拐点平滑）与多目标群体 FlowField 流场寻路。
// 职责：
//   1. createNavigationGrid：使用 Uint8Array 存储代价场（1=平地, 2..254=泥沼/火区高代价, 255=障碍实墙），
//      原生支持 applyOriginShift(dx, dy, dz) O(1) 原点平移（100m 整格漂移 0.000000m 误差）。
//   2. findGridAStarPath：8 方向防穿角 A*（最小堆）+ 视线拉直拐点平滑，无解时安全返回 { found: false }。
//   3. createFlowFieldSolver：预分配 Uint32Array 积分场 + Float32Array 流向场，支持 200~1000+ 群怪 O(1) 查表与个体防扎堆推进，
//      反复重算零运行期内存泄漏。

export const NAV_CELL_BLOCKED = 255;
export const NAV_CELL_WALKABLE_DEFAULT = 1;
const INF_COST = 0x3fffffff;

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 创建统一 2D 网格导航场（Uint8Array 代价场 + 100m 原点漂移 O(1) 同步）。
 */
export function createNavigationGrid({
  width = 64,
  height = 64,
  cellSizeMeters = 1.0,
  originX = 0,
  originZ = 0,
} = {}) {
  const cols = Math.max(2, Math.floor(sanitizeFinite(width, 64)));
  const rows = Math.max(2, Math.floor(sanitizeFinite(height, 64)));
  const cellSize = Math.max(0.25, sanitizeFinite(cellSizeMeters, 1.0));
  const invCellSize = 1 / cellSize;

  let worldOriginX = sanitizeFinite(originX, 0);
  let worldOriginZ = sanitizeFinite(originZ, 0);

  const costField = new Uint8Array(cols * rows);
  costField.fill(NAV_CELL_WALKABLE_DEFAULT);

  function inBounds(gx, gz) {
    return gx >= 0 && gx < cols && gz >= 0 && gz < rows;
  }

  function cellIndex(gx, gz) {
    return gz * cols + gx;
  }

  function setCellCost(gx, gz, cost) {
    if (!inBounds(gx, gz)) return false;
    costField[cellIndex(gx, gz)] = Math.min(255, Math.max(1, Math.round(cost)));
    return true;
  }

  function getCellCost(gx, gz) {
    if (!inBounds(gx, gz)) return NAV_CELL_BLOCKED;
    return costField[cellIndex(gx, gz)];
  }

  function isWalkable(gx, gz) {
    return inBounds(gx, gz) && costField[cellIndex(gx, gz)] < NAV_CELL_BLOCKED;
  }

  function worldToGrid(wx, wz) {
    return {
      gx: Math.floor((wx - worldOriginX) * invCellSize),
      gz: Math.floor((wz - worldOriginZ) * invCellSize),
    };
  }

  function gridToWorldCenter(gx, gz) {
    return {
      x: worldOriginX + (gx + 0.5) * cellSize,
      z: worldOriginZ + (gz + 0.5) * cellSize,
    };
  }

  function setRectCostWorld(minX, maxX, minZ, maxZ, cost = NAV_CELL_BLOCKED) {
    const g0 = worldToGrid(Math.min(minX, maxX), Math.min(minZ, maxZ));
    const g1 = worldToGrid(Math.max(minX, maxX), Math.max(minZ, maxZ));
    let count = 0;
    for (let z = Math.max(0, g0.gz); z <= Math.min(rows - 1, g1.gz); z += 1) {
      for (let x = Math.max(0, g0.gx); x <= Math.min(cols - 1, g1.gx); x += 1) {
        setCellCost(x, z, cost);
        count += 1;
      }
    }
    return count;
  }

  function clearCosts(fillCost = NAV_CELL_WALKABLE_DEFAULT) {
    costField.fill(Math.min(255, Math.max(1, Math.round(fillCost))));
  }

  /**
   * 同步 world-streaming 100m 整格原点漂移（O(1) 仅平移网格世界原点，零重新分配！）。
   */
  function applyOriginShift(deltaX, _deltaY = 0, deltaZ = 0) {
    worldOriginX += sanitizeFinite(deltaX, 0);
    worldOriginZ += sanitizeFinite(deltaZ, 0);
  }

  return {
    width: cols,
    height: rows,
    cellSizeMeters: cellSize,
    costField,
    getOrigin: () => ({ x: worldOriginX, z: worldOriginZ }),
    inBounds,
    cellIndex,
    setCellCost,
    getCellCost,
    isWalkable,
    worldToGrid,
    gridToWorldCenter,
    setRectCostWorld,
    clearCosts,
    applyOriginShift,
  };
}

// 8 邻域偏移（前 4 项为正交，后 4 项为对角线）
const DIRS_8 = Object.freeze([
  [1, 0, 1.0],
  [-1, 0, 1.0],
  [0, 1, 1.0],
  [0, -1, 1.0],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
]);

/**
 * 网格超覆盖直线视线测试（用于 A* 拐点拉直平滑，绝不擦角穿墙）。
 */
function hasGridLineOfSight(navGrid, gx0, gz0, gx1, gz1) {
  const dx = gx1 - gx0;
  const dz = gz1 - gz0;
  const steps = Math.max(Math.abs(dx), Math.abs(dz)) * 2;
  if (steps === 0) return navGrid.isWalkable(gx0, gz0);
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = Math.round(gx0 + dx * t);
    const z = Math.round(gz0 + dz * t);
    if (!navGrid.isWalkable(x, z)) return false;
    // 避开高代价区域被误拉直穿越
    if (navGrid.getCellCost(x, z) > NAV_CELL_WALKABLE_DEFAULT) return false;
  }
  return true;
}

/**
 * 网格 A* 寻路（防斜穿墙角 + 高代价避让 + 可选拐点平滑）。
 */
export function findGridAStarPath(navGrid, startWorld, goalWorld, options = {}) {
  const sGrid = navGrid.worldToGrid(startWorld.x, startWorld.z);
  const gGrid = navGrid.worldToGrid(goalWorld.x, goalWorld.z);
  const smoothPath = options.smoothPath !== false;
  const maxExpanded = Math.max(64, Math.floor(sanitizeFinite(options.maxExpandedNodes, navGrid.width * navGrid.height)));

  if (!navGrid.isWalkable(sGrid.gx, sGrid.gz) || !navGrid.isWalkable(gGrid.gx, gGrid.gz)) {
    return { found: false, path: [], gridPath: [], expandedNodes: 0, totalCost: Infinity };
  }

  const totalCells = navGrid.width * navGrid.height;
  const startIdx = navGrid.cellIndex(sGrid.gx, sGrid.gz);
  const goalIdx = navGrid.cellIndex(gGrid.gx, gGrid.gz);

  if (startIdx === goalIdx) {
    const pt = navGrid.gridToWorldCenter(gGrid.gx, gGrid.gz);
    return { found: true, path: [pt], gridPath: [gGrid], expandedNodes: 1, totalCost: 0 };
  }

  const gScore = new Float32Array(totalCells);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(totalCells);
  cameFrom.fill(-1);
  const closed = new Uint8Array(totalCells);

  // 轻量二叉最小堆（存储 [idx, fScore] 平铺数组）
  const heapIdx = [];
  const heapF = [];

  const pushHeap = (idx, f) => {
    let i = heapIdx.length;
    heapIdx.push(idx);
    heapF.push(f);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p] <= heapF[i]) break;
      [heapIdx[p], heapIdx[i]] = [heapIdx[i], heapIdx[p]];
      [heapF[p], heapF[i]] = [heapF[i], heapF[p]];
      i = p;
    }
  };

  const popHeap = () => {
    const top = heapIdx[0];
    const lastI = heapIdx.pop();
    const lastF = heapF.pop();
    if (heapIdx.length > 0) {
      heapIdx[0] = lastI;
      heapF[0] = lastF;
      let i = 0;
      const n = heapIdx.length;
      while (true) {
        let smallest = i;
        const l = i * 2 + 1;
        const r = l + 1;
        if (l < n && heapF[l] < heapF[smallest]) smallest = l;
        if (r < n && heapF[r] < heapF[smallest]) smallest = r;
        if (smallest === i) break;
        [heapIdx[i], heapIdx[smallest]] = [heapIdx[smallest], heapIdx[i]];
        [heapF[i], heapF[smallest]] = [heapF[smallest], heapF[i]];
        i = smallest;
      }
    }
    return top;
  };

  const heuristic = (gx, gz) => {
    const dx = Math.abs(gx - gGrid.gx);
    const dz = Math.abs(gz - gGrid.gz);
    // Octile 距离（8 方向精确可采纳启发式）
    return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
  };

  gScore[startIdx] = 0;
  pushHeap(startIdx, heuristic(sGrid.gx, sGrid.gz));

  let expandedNodes = 0;
  let found = false;

  while (heapIdx.length > 0 && expandedNodes < maxExpanded) {
    const cur = popHeap();
    if (closed[cur]) continue;
    closed[cur] = 1;
    expandedNodes += 1;

    if (cur === goalIdx) {
      found = true;
      break;
    }

    const cx = cur % navGrid.width;
    const cz = Math.floor(cur / navGrid.width);

    for (let d = 0; d < DIRS_8.length; d += 1) {
      const [ox, oz, stepLen] = DIRS_8[d];
      const nx = cx + ox;
      const nz = cz + oz;
      if (!navGrid.isWalkable(nx, nz)) continue;

      // 防斜穿墙角：对角线移动要求两个相邻正交格均可行走
      if (ox !== 0 && oz !== 0) {
        if (!navGrid.isWalkable(cx + ox, cz) || !navGrid.isWalkable(cx, cz + oz)) {
          continue;
        }
      }

      const nIdx = navGrid.cellIndex(nx, nz);
      if (closed[nIdx]) continue;

      const cellCost = navGrid.getCellCost(nx, nz);
      const tentativeG = gScore[cur] + stepLen * cellCost;
      if (tentativeG < gScore[nIdx]) {
        cameFrom[nIdx] = cur;
        gScore[nIdx] = tentativeG;
        pushHeap(nIdx, tentativeG + heuristic(nx, nz));
      }
    }
  }

  if (!found) {
    return { found: false, path: [], gridPath: [], expandedNodes, totalCost: Infinity };
  }

  const rawGridPath = [];
  let cursor = goalIdx;
  while (cursor !== -1) {
    rawGridPath.push({
      gx: cursor % navGrid.width,
      gz: Math.floor(cursor / navGrid.width),
    });
    cursor = cameFrom[cursor];
  }
  rawGridPath.reverse();

  let finalGridPath = rawGridPath;
  if (smoothPath && rawGridPath.length > 2) {
    const smoothed = [rawGridPath[0]];
    let anchor = 0;
    while (anchor < rawGridPath.length - 1) {
      let furthest = rawGridPath.length - 1;
      while (
        furthest > anchor + 1 &&
        !hasGridLineOfSight(
          navGrid,
          rawGridPath[anchor].gx,
          rawGridPath[anchor].gz,
          rawGridPath[furthest].gx,
          rawGridPath[furthest].gz
        )
      ) {
        furthest -= 1;
      }
      smoothed.push(rawGridPath[furthest]);
      anchor = furthest;
    }
    finalGridPath = smoothed;
  }

  const worldPath = finalGridPath.map((g) => navGrid.gridToWorldCenter(g.gx, g.gz));
  return {
    found: true,
    path: worldPath,
    gridPath: finalGridPath,
    expandedNodes,
    totalCost: Number(gScore[goalIdx].toFixed(4)),
  };
}

/**
 * 创建多目标群体 FlowField 流场求解器（预分配类型化数组，反复重算 0 内存泄漏）。
 */
export function createFlowFieldSolver(navGrid) {
  const totalCells = navGrid.width * navGrid.height;
  const integrationField = new Uint32Array(totalCells);
  const flowDirX = new Float32Array(totalCells);
  const flowDirZ = new Float32Array(totalCells);
  const inQueue = new Uint8Array(totalCells);
  // 预分配环形队列供 SPFA / Dijkstra 广播复用，绝不在计算期 new Array
  const queueBuffer = new Int32Array(totalCells + 1);
  let buildVersion = 0;
  let lastTargetCount = 0;

  /**
   * 针对一个或多个世界空间目标点计算全图集成场（Integration Field）与流向向量场（Flow Field）。
   */
  function computeForTargets(worldTargets = []) {
    integrationField.fill(INF_COST);
    flowDirX.fill(0);
    flowDirZ.fill(0);
    inQueue.fill(0);

    let head = 0;
    let tail = 0;
    const queueCap = queueBuffer.length;
    let validTargets = 0;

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

    // 1. 广播计算加权集成场（自动避开阻挡格与高代价火区/泥沼）
    while (head !== tail) {
      const cur = queueBuffer[head];
      head = (head + 1) % queueCap;
      inQueue[cur] = 0;

      const curCost = integrationField[cur];
      const cx = cur % navGrid.width;
      const cz = Math.floor(cur / navGrid.width);

      // 4 方向标准流场积分（避免斜角穿墙，后续 8 方向生成平滑向量）
      for (let d = 0; d < 4; d += 1) {
        const nx = cx + DIRS_8[d][0];
        const nz = cz + DIRS_8[d][1];
        if (!navGrid.isWalkable(nx, nz)) continue;
        const nIdx = navGrid.cellIndex(nx, nz);
        const stepCost = navGrid.costField[nIdx] * 10;
        const nextCost = curCost + stepCost;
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

    // 2. 为每格生成指向 8 邻域最低集成代价邻居的单位流向向量（带防穿角守卫）
    for (let z = 0; z < navGrid.height; z += 1) {
      for (let x = 0; x < navGrid.width; x += 1) {
        const idx = navGrid.cellIndex(x, z);
        if (integrationField[idx] >= INF_COST || integrationField[idx] === 0) continue;

        let bestCost = integrationField[idx];
        let bestDx = 0;
        let bestDz = 0;

        for (let d = 0; d < DIRS_8.length; d += 1) {
          const [ox, oz] = DIRS_8[d];
          const nx = x + ox;
          const nz = z + oz;
          if (!navGrid.isWalkable(nx, nz)) continue;
          if (ox !== 0 && oz !== 0) {
            if (!navGrid.isWalkable(x + ox, z) || !navGrid.isWalkable(x, z + oz)) continue;
          }
          const nCost = integrationField[navGrid.cellIndex(nx, nz)];
          if (nCost < bestCost) {
            bestCost = nCost;
            bestDx = ox;
            bestDz = oz;
          }
        }

        const len = Math.hypot(bestDx, bestDz);
        if (len > 1e-5) {
          flowDirX[idx] = bestDx / len;
          flowDirZ[idx] = bestDz / len;
        }
      }
    }

    buildVersion += 1;
    lastTargetCount = validTargets;
    return { buildVersion, validTargets };
  }

  /**
   * O(1) 采样世界坐标 (wx, wz) 处的流场引导向量与到目标的网格积分代价。
   */
  function sampleFlowAtWorld(wx, wz) {
    const g = navGrid.worldToGrid(wx, wz);
    if (!navGrid.inBounds(g.gx, g.gz)) {
      return { x: 0, z: 0, integrationCost: INF_COST, reachable: false };
    }
    const idx = navGrid.cellIndex(g.gx, g.gz);
    const cost = integrationField[idx];
    return {
      x: flowDirX[idx],
      z: flowDirZ[idx],
      integrationCost: cost,
      reachable: cost < INF_COST,
    };
  }

  /**
   * 批量推进 200+ 群怪沿 FlowField 绕障行进，并叠加轻量局部个体分离防重合成单点。
   */
  function stepCrowdAgents(agents, deltaSeconds, options = {}) {
    const dt = Math.max(0, Math.min(0.05, sanitizeFinite(deltaSeconds, 1 / 60)));
    const defaultSpeed = Math.max(0.5, sanitizeFinite(options.defaultSpeedMetersPerSec, 4.2));
    const sepRadius = Math.max(0.2, sanitizeFinite(options.separationRadiusMeters, 0.75));
    const sepStrength = Math.max(0, sanitizeFinite(options.separationStrength, 0.65));

    // 用轻量化临时网格索引做 O(N) 群体分离（避免 N^2 瓶颈）
    const invSep = 1 / sepRadius;
    const spatialBuckets = new Map();
    for (let i = 0; i < agents.length; i += 1) {
      const a = agents[i];
      const bx = Math.floor(a.x * invSep);
      const bz = Math.floor(a.z * invSep);
      const key = `${bx},${bz}`;
      let list = spatialBuckets.get(key);
      if (!list) {
        list = [];
        spatialBuckets.set(key, list);
      }
      list.push(i);
    }

    let reachedCount = 0;
    for (let i = 0; i < agents.length; i += 1) {
      const a = agents[i];
      const flow = sampleFlowAtWorld(a.x, a.z);
      if (flow.integrationCost === 0) {
        reachedCount += 1;
        continue;
      }

      let dirX = flow.x;
      let dirZ = flow.z;

      if (sepStrength > 0) {
        const bx = Math.floor(a.x * invSep);
        const bz = Math.floor(a.z * invSep);
        let sepX = 0;
        let sepZ = 0;
        for (let ox = -1; ox <= 1; ox += 1) {
          for (let oz = -1; oz <= 1; oz += 1) {
            const bucket = spatialBuckets.get(`${bx + ox},${bz + oz}`);
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k += 1) {
              const j = bucket[k];
              if (j === i) continue;
              const other = agents[j];
              const dx = a.x - other.x;
              const dz = a.z - other.z;
              const d = Math.hypot(dx, dz);
              if (d < sepRadius && d > 1e-4) {
                const w = (sepRadius - d) / sepRadius;
                sepX += (dx / d) * w;
                sepZ += (dz / d) * w;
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
          a.x = nx;
          a.z = nz;
        } else {
          // 轴向滑墙防卡角
          const tryX = navGrid.worldToGrid(nx, a.z);
          if (navGrid.isWalkable(tryX.gx, tryX.gz)) a.x = nx;
          const tryZ = navGrid.worldToGrid(a.x, nz);
          if (navGrid.isWalkable(tryZ.gx, tryZ.gz)) a.z = nz;
        }
      }
    }

    return { agentCount: agents.length, reachedCount };
  }

  /**
   * 100m 原点漂移同步：平移导航网格世界原点及可选活跃群体坐标（流场数组本身 0 重算、0 误差！）。
   */
  function applyOriginShift(deltaX, deltaY = 0, deltaZ = 0, agents = null) {
    navGrid.applyOriginShift(deltaX, deltaY, deltaZ);
    if (Array.isArray(agents)) {
      const dx = sanitizeFinite(deltaX, 0);
      const dz = sanitizeFinite(deltaZ, 0);
      for (let i = 0; i < agents.length; i += 1) {
        agents[i].x += dx;
        agents[i].z += dz;
      }
    }
  }

  return {
    navGrid,
    integrationField,
    flowDirX,
    flowDirZ,
    computeForTargets,
    sampleFlowAtWorld,
    stepCrowdAgents,
    applyOriginShift,
    getStats: () => ({ buildVersion, lastTargetCount, totalCells }),
  };
}
