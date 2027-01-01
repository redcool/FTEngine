// GridAStarPathfinder.js — 零 GC 类型化数组 2D 网格导航场与 8 方向防穿角 A* 寻路（<=260L，零 DOM/Three）。

export const NAV_CELL_BLOCKED = 255;
export const NAV_CELL_WALKABLE_DEFAULT = 1;

// 8 邻域偏移（前 4 项为正交，后 4 项为对角线）
export const NAV_DIRS_8 = Object.freeze([
  [1, 0, 1.0],
  [-1, 0, 1.0],
  [0, 1, 1.0],
  [0, -1, 1.0],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
]);

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/** 创建统一 2D 网格导航场（Uint8Array 代价场 + 100m 原点漂移 O(1) 同步）。 */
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

  function inBounds(gx, gz) { return gx >= 0 && gx < cols && gz >= 0 && gz < rows; }
  function cellIndex(gx, gz) { return gz * cols + gx; }

  function setCellCost(gx, gz, cost) {
    if (!inBounds(gx, gz)) return false;
    costField[cellIndex(gx, gz)] = Math.min(255, Math.max(1, Math.round(cost)));
    return true;
  }

  function getCellCost(gx, gz) {
    return inBounds(gx, gz) ? costField[cellIndex(gx, gz)] : NAV_CELL_BLOCKED;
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

  function applyOriginShift(deltaX, _deltaY = 0, deltaZ = 0) {
    worldOriginX += sanitizeFinite(deltaX, 0);
    worldOriginZ += sanitizeFinite(deltaZ, 0);
  }

  return {
    width: cols, height: rows, cellSizeMeters: cellSize, costField,
    getOrigin: () => ({ x: worldOriginX, z: worldOriginZ }),
    inBounds, cellIndex, setCellCost, getCellCost, isWalkable,
    worldToGrid, gridToWorldCenter, setRectCostWorld, clearCosts, applyOriginShift,
  };
}

function hasGridLineOfSight(navGrid, gx0, gz0, gx1, gz1) {
  const dx = gx1 - gx0, dz = gz1 - gz0;
  const steps = Math.max(Math.abs(dx), Math.abs(dz)) * 2;
  if (steps === 0) return navGrid.isWalkable(gx0, gz0);
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = Math.round(gx0 + dx * t), z = Math.round(gz0 + dz * t);
    if (!navGrid.isWalkable(x, z)) return false;
    if (navGrid.getCellCost(x, z) > NAV_CELL_WALKABLE_DEFAULT) return false;
  }
  return true;
}

/** 网格 A* 寻路（防斜穿墙角 + 高代价避让 + 可选拐点平滑）。 */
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
    return { found: true, path: [navGrid.gridToWorldCenter(gGrid.gx, gGrid.gz)], gridPath: [gGrid], expandedNodes: 1, totalCost: 0 };
  }

  const gScore = new Float32Array(totalCells);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(totalCells);
  cameFrom.fill(-1);
  const closed = new Uint8Array(totalCells);
  const heapIdx = [], heapF = [];

  const pushHeap = (idx, f) => {
    let i = heapIdx.length;
    heapIdx.push(idx); heapF.push(f);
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
    const lastI = heapIdx.pop(), lastF = heapF.pop();
    if (heapIdx.length > 0) {
      heapIdx[0] = lastI; heapF[0] = lastF;
      let i = 0;
      const n = heapIdx.length;
      while (true) {
        let smallest = i;
        const l = i * 2 + 1, r = l + 1;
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
    const dx = Math.abs(gx - gGrid.gx), dz = Math.abs(gz - gGrid.gz);
    return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
  };

  gScore[startIdx] = 0;
  pushHeap(startIdx, heuristic(sGrid.gx, sGrid.gz));

  let expandedNodes = 0, found = false;
  while (heapIdx.length > 0 && expandedNodes < maxExpanded) {
    const cur = popHeap();
    if (closed[cur]) continue;
    closed[cur] = 1;
    expandedNodes += 1;
    if (cur === goalIdx) { found = true; break; }

    const cx = cur % navGrid.width, cz = Math.floor(cur / navGrid.width);
    for (let d = 0; d < NAV_DIRS_8.length; d += 1) {
      const [ox, oz, stepLen] = NAV_DIRS_8[d];
      const nx = cx + ox, nz = cz + oz;
      if (!navGrid.isWalkable(nx, nz)) continue;
      if (ox !== 0 && oz !== 0 && (!navGrid.isWalkable(cx + ox, cz) || !navGrid.isWalkable(cx, cz + oz))) continue;
      const nIdx = navGrid.cellIndex(nx, nz);
      if (closed[nIdx]) continue;
      const tentativeG = gScore[cur] + stepLen * navGrid.getCellCost(nx, nz);
      if (tentativeG < gScore[nIdx]) {
        cameFrom[nIdx] = cur;
        gScore[nIdx] = tentativeG;
        pushHeap(nIdx, tentativeG + heuristic(nx, nz));
      }
    }
  }

  if (!found) return { found: false, path: [], gridPath: [], expandedNodes, totalCost: Infinity };

  const rawGridPath = [];
  let cursor = goalIdx;
  while (cursor !== -1) {
    rawGridPath.push({ gx: cursor % navGrid.width, gz: Math.floor(cursor / navGrid.width) });
    cursor = cameFrom[cursor];
  }
  rawGridPath.reverse();

  let finalGridPath = rawGridPath;
  if (smoothPath && rawGridPath.length > 2) {
    const smoothed = [rawGridPath[0]];
    let anchor = 0;
    while (anchor < rawGridPath.length - 1) {
      let furthest = rawGridPath.length - 1;
      while (furthest > anchor + 1 && !hasGridLineOfSight(navGrid, rawGridPath[anchor].gx, rawGridPath[anchor].gz, rawGridPath[furthest].gx, rawGridPath[furthest].gz)) {
        furthest -= 1;
      }
      smoothed.push(rawGridPath[furthest]);
      anchor = furthest;
    }
    finalGridPath = smoothed;
  }

  return {
    found: true,
    path: finalGridPath.map((g) => navGrid.gridToWorldCenter(g.gx, g.gz)),
    gridPath: finalGridPath,
    expandedNodes,
    totalCost: Number(gScore[goalIdx].toFixed(4)),
  };
}
