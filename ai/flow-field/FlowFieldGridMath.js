// FlowFieldGridMath.js — 2.5D 层次化流场纯数学基础单元：常量、零 GC 二叉堆、坐标换算与跨层隔板视线检测（SPEC-ENG-KISS-001）。

import {
  HFF_CELL_BLOCKED,
  HFF_CELL_WALKABLE_DEFAULT,
} from '../../core/NavigationCostContract.js';

export const HFF_MAGIC = 0x46464846; // 'FHFF' (Little-Endian)
export const HFF_VERSION = 1;
export const INF_COST = 0x3fffffff;

// 边界方向常量（0=东 +X, 1=西 -X, 2=南 +Z, 3=北 -Z, 4=跨层垂直门洞）
export const EDGE_EAST = 0;
export const EDGE_WEST = 1;
export const EDGE_SOUTH = 2;
export const EDGE_NORTH = 3;
export const EDGE_VERTICAL = 4;

export const EDGE_DX = Object.freeze([1, -1, 0, 0, 0]);
export const EDGE_DZ = Object.freeze([0, 0, 1, -1, 0]);

// 8 邻域偏移（前 4 正交，后 4 对角）
export const DIR8_X = Object.freeze([1, -1, 0, 0, 1, 1, -1, -1]);
export const DIR8_Z = Object.freeze([0, 0, 1, -1, 1, -1, 1, -1]);
export const DIR8_STEP = Object.freeze([10, 10, 10, 10, 14, 14, 14, 14]);

export { HFF_CELL_BLOCKED, HFF_CELL_WALKABLE_DEFAULT };

export function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 零 GC 预分配最小二叉堆（供宏观 A* 与微观局部 Dijkstra 复用）。
 */
export class FastMinHeap {
  constructor(initialCap = 256) {
    this.ids = new Int32Array(initialCap);
    this.priorities = new Float32Array(initialCap);
    this.size = 0;
  }

  clear() {
    this.size = 0;
  }

  grow() {
    const nextCap = this.ids.length * 2;
    const nextIds = new Int32Array(nextCap);
    const nextPri = new Float32Array(nextCap);
    nextIds.set(this.ids);
    nextPri.set(this.priorities);
    this.ids = nextIds;
    this.priorities = nextPri;
  }

  push(id, priority) {
    if (this.size >= this.ids.length) this.grow();
    let idx = this.size++;
    this.ids[idx] = id;
    this.priorities[idx] = priority;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.priorities[parent] <= priority) break;
      this.ids[idx] = this.ids[parent];
      this.priorities[idx] = this.priorities[parent];
      idx = parent;
    }
    this.ids[idx] = id;
    this.priorities[idx] = priority;
  }

  pop() {
    if (this.size === 0) return -1;
    const topId = this.ids[0];
    this.size -= 1;
    if (this.size > 0) {
      const lastId = this.ids[this.size];
      const lastPri = this.priorities[this.size];
      let idx = 0;
      const half = this.size >> 1;
      while (idx < half) {
        let child = (idx << 1) + 1;
        const right = child + 1;
        if (right < this.size && this.priorities[right] < this.priorities[child]) {
          child = right;
        }
        if (lastPri <= this.priorities[child]) break;
        this.ids[idx] = this.ids[child];
        this.priorities[idx] = this.priorities[child];
        idx = child;
      }
      this.ids[idx] = lastId;
      this.priorities[idx] = lastPri;
    }
    return topId;
  }
}

export function clampFloorId(grid, floorId) {
  if (grid.floorCount <= 1) return 0;
  const f = Math.floor(sanitizeFinite(floorId, 0));
  if (f < 0) return 0;
  if (f >= grid.floorCount) return grid.floorCount - 1;
  return f;
}

export function resolveFloorId(grid, posOrFloor) {
  if (grid.floorCount <= 1) return 0;
  if (typeof posOrFloor === 'number') return clampFloorId(grid, posOrFloor);
  if (posOrFloor && typeof posOrFloor === 'object') {
    if (Number.isFinite(Number(posOrFloor.floorId))) {
      return clampFloorId(grid, posOrFloor.floorId);
    }
    if (Number.isFinite(Number(posOrFloor.y))) {
      const y = Number(posOrFloor.y);
      let bestF = 0;
      let bestDist = Math.abs(y - grid.floorElevations[0]);
      for (let f = 1; f < grid.floorCount; f += 1) {
        const d = Math.abs(y - grid.floorElevations[f]);
        if (d < bestDist) {
          bestDist = d;
          bestF = f;
        }
      }
      return bestF;
    }
  }
  return 0;
}

export function inGridBounds(grid, gx, gz, floorId = 0) {
  return (
    floorId >= 0 &&
    floorId < grid.floorCount &&
    gx >= 0 &&
    gx < grid.totalCols &&
    gz >= 0 &&
    gz < grid.totalRows
  );
}

export function sectorIdOf(grid, sx, sz, floorId = 0) {
  return clampFloorId(grid, floorId) * grid.sectorsPerFloor + sz * grid.sectorCols + sx;
}

export function decodeSectorIdInto(grid, sectorId, out) {
  const floorId = Math.floor(sectorId / grid.sectorsPerFloor);
  const rem = sectorId - floorId * grid.sectorsPerFloor;
  const sz = Math.floor(rem / grid.sectorCols);
  const sx = rem - sz * grid.sectorCols;
  out.sx = sx;
  out.sz = sz;
  out.floorId = floorId;
  return out;
}

export function cellIndex(grid, gx, gz, floorId = 0) {
  return clampFloorId(grid, floorId) * grid.cellsPerFloor + gz * grid.totalCols + gx;
}

export function worldToGridInto(grid, wx, wz, floorId, out) {
  out.gx = Math.floor((wx - grid.originX) * grid.invCellSize);
  out.gz = Math.floor((wz - grid.originZ) * grid.invCellSize);
  out.floorId = clampFloorId(grid, floorId);
  return out;
}

export function gridToWorldCenterInto(grid, gx, gz, floorId, out) {
  const f = clampFloorId(grid, floorId);
  out.x = grid.originX + (gx + 0.5) * grid.cellSizeMeters;
  out.y = grid.floorElevations[f];
  out.z = grid.originZ + (gz + 0.5) * grid.cellSizeMeters;
  out.floorId = f;
  return out;
}

export function isCellWalkable(grid, costField, gx, gz, floorId = 0) {
  const f = clampFloorId(grid, floorId);
  return inGridBounds(grid, gx, gz, f) && costField[cellIndex(grid, gx, gz, f)] < HFF_CELL_BLOCKED;
}

/**
 * 2.5D 分层楼板视线隔离检测（纯函数零分配）。
 */
export function traceMultiFloorLineOfSight(grid, costField, openShaftCells, fromPos, toPos, options = {}) {
  if (!fromPos || !toPos) return false;
  const fromFloor = resolveFloorId(grid, fromPos);
  const toFloor = resolveFloorId(grid, toPos);

  const trace2D = (x0, z0, x1, z1, floorId) => {
    const gx0 = Math.floor((x0 - grid.originX) * grid.invCellSize);
    const gz0 = Math.floor((z0 - grid.originZ) * grid.invCellSize);
    const gx1 = Math.floor((x1 - grid.originX) * grid.invCellSize);
    const gz1 = Math.floor((z1 - grid.originZ) * grid.invCellSize);
    const steps = Math.max(1, Math.ceil(Math.hypot(gx1 - gx0, gz1 - gz0) * 2));
    for (let s = 1; s < steps; s += 1) {
      const t = s / steps;
      const gx = Math.floor((x0 + (x1 - x0) * t - grid.originX) * grid.invCellSize);
      const gz = Math.floor((z0 + (z1 - z0) * t - grid.originZ) * grid.invCellSize);
      if (!inGridBounds(grid, gx, gz, floorId)) return false;
      if (costField[cellIndex(grid, gx, gz, floorId)] >= HFF_CELL_BLOCKED) return false;
    }
    return true;
  };

  if (fromFloor === toFloor) {
    return trace2D(fromPos.x, fromPos.z, toPos.x, toPos.z, fromFloor);
  }

  const lowFloor = Math.min(fromFloor, toFloor);
  const highFloor = Math.max(fromFloor, toFloor);
  const floorSpan = toFloor - fromFloor;
  const requireOpenShaft = options.requireOpenShaft !== false;

  for (let slabFloor = lowFloor + 1; slabFloor <= highFloor; slabFloor += 1) {
    const t = (slabFloor - fromFloor) / floorSpan;
    const px = fromPos.x + (toPos.x - fromPos.x) * t;
    const pz = fromPos.z + (toPos.z - fromPos.z) * t;
    const gx = Math.floor((px - grid.originX) * grid.invCellSize);
    const gz = Math.floor((pz - grid.originZ) * grid.invCellSize);
    if (!inGridBounds(grid, gx, gz, slabFloor)) return false;
    const key = cellIndex(grid, gx, gz, slabFloor);
    if (!openShaftCells.has(key)) {
      if (requireOpenShaft || costField[key] < HFF_CELL_BLOCKED) return false;
    }
  }

  const mx = (fromPos.x + toPos.x) * 0.5;
  const mz = (fromPos.z + toPos.z) * 0.5;
  return (
    trace2D(fromPos.x, fromPos.z, mx, mz, fromFloor) &&
    trace2D(mx, mz, toPos.x, toPos.z, toFloor)
  );
}
