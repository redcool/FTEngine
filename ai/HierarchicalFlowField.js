// HierarchicalFlowField.js — 大世界层次化群体流场寻路（宏观扇区 Portal 图 A* + 微观活跃扇区按需局部 FlowField LRU 缓存）。
// 职责：
//   1. 宏观层（SectorPortalGraph）：将大世界按 sectorCells × sectorCells 切分为规则导航扇区，提取扇区边界可通行门洞（Portal）
//      与扇区内部连通边；在轻量抽象 Portal 图上跑极速 A*（< 0.1ms），寻路复杂度与大世界总面积彻底脱钩。
//   2. 微观层（On-Demand Sector FlowField + LRU）：仅为当前真有怪物所处的活跃扇区按需生成局部 FlowField，
//      通过预分配 TypedArray 缓冲池 + LRU 淘汰实现零 GC 复用（无人扇区 0 计算），并支持动态障碍局部失效刷新。
//   3. 原生支持 100m 整格原点漂移 applyOriginShift(dx, dy, dz)（0.000000m 误差）与零拷贝 Transferable Worker 序列化。

import {
  HFF_CELL_BLOCKED,
  HFF_CELL_WALKABLE_DEFAULT,
} from '../core/NavigationCostContract.js';

export const HFF_MAGIC = 0x46464846; // 'FHFF' (Little-Endian)
export const HFF_VERSION = 1;
export { HFF_CELL_BLOCKED, HFF_CELL_WALKABLE_DEFAULT };

const INF_COST = 0x3fffffff;

// 边界方向常量（0=东 +X, 1=西 -X, 2=南 +Z, 3=北 -Z, 4=跨层垂直门洞 Stairs/Ramp/Ladder/Drop）
const EDGE_EAST = 0;
const EDGE_WEST = 1;
const EDGE_SOUTH = 2;
const EDGE_NORTH = 3;
const EDGE_VERTICAL = 4;

const EDGE_DX = [1, -1, 0, 0, 0];
const EDGE_DZ = [0, 0, 1, -1, 0];

// 8 邻域偏移（前 4 正交，后 4 对角）
const DIR8_X = [1, -1, 0, 0, 1, 1, -1, -1];
const DIR8_Z = [0, 0, 1, -1, 1, -1, 1, -1];
const DIR8_STEP = [10, 10, 10, 10, 14, 14, 14, 14];

function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

class FastMinHeap {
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

/**
 * 创建大世界层次化群体 FlowField 求解器。
 * 默认参数：32×32 扇区 × 每扇区 16×16 格 × 2.0m/格 = 1024m × 1024m（约 1km × 1km）。
 */
export function createHierarchicalFlowField(options = {}) {
  const sectorCols = Math.max(1, Math.floor(sanitizeFinite(options.sectorCols, 32)));
  const sectorRows = Math.max(1, Math.floor(sanitizeFinite(options.sectorRows, 32)));
  const sectorCells = Math.max(4, Math.floor(sanitizeFinite(options.sectorCells, 16)));
  const cellSizeMeters = Math.max(0.25, sanitizeFinite(options.cellSizeMeters, 2.0));
  const floorCount = Math.max(1, Math.min(16, Math.floor(sanitizeFinite(options.floorCount, 1))));
  const floorHeightMeters = Math.max(1.5, sanitizeFinite(options.floorHeightMeters, 4.0));
  const maxCachedSectors = Math.max(4, Math.floor(sanitizeFinite(options.maxCachedSectors, 64)));
  const maxPortalRunLength = Math.max(2, Math.floor(sanitizeFinite(options.maxPortalRunLength, sectorCells)));

  const totalCols = sectorCols * sectorCells;
  const totalRows = sectorRows * sectorCells;
  const cellsPerFloor = totalCols * totalRows;
  const sectorsPerFloor = sectorCols * sectorRows;
  const totalSectors = sectorsPerFloor * floorCount;
  const cellsPerSector = sectorCells * sectorCells;
  const invCellSize = 1 / cellSizeMeters;

  let worldOriginX = sanitizeFinite(options.originX, 0);
  let worldOriginY = sanitizeFinite(options.originY, 0);
  let worldOriginZ = sanitizeFinite(options.originZ, 0);

  const floorElevations = new Float64Array(floorCount);
  for (let f = 0; f < floorCount; f += 1) {
    const customElev =
      Array.isArray(options.floorElevations) && Number.isFinite(Number(options.floorElevations[f]))
        ? Number(options.floorElevations[f])
        : worldOriginY + f * floorHeightMeters;
    floorElevations[f] = customElev;
  }

  const totalCellsAllFloors = cellsPerFloor * floorCount;
  const costField =
    options.costField instanceof Uint8Array && options.costField.length === totalCellsAllFloors
      ? options.costField
      : new Uint8Array(totalCellsAllFloors).fill(HFF_CELL_WALKABLE_DEFAULT);

  // 2.5D 跨层垂直门洞注册表（楼梯/斜坡/梯子/塌陷跃落口）与镂空楼板井道集合
  const verticalPortalSpecs = new Map();
  let autoVerticalPortalSeq = 0;
  const openShaftCells = new Set(); // key = floorId * cellsPerFloor + gz * totalCols + gx

  // 宏观门洞图数据结构
  // PortalNode: { id, sectorId, floorId, subRegionId, sx, sz, edgeDir, isVertical, verticalSpecId, verticalType, traversalCost, peerPortalId, startOffset, endOffset, midLocalX, midLocalZ, midGlobalX, midGlobalZ, intraEdges: Array<{to, cost}> }
  let portalNodes = [];
  let freePortalIds = [];
  const sectorPortals = Array.from({ length: totalSectors }, () => []);
  const sectorSubRegionIds = new Uint8Array(totalCellsAllFloors);
  const localQueue = new Int16Array(cellsPerSector);
  const dirtySectors = new Set();
  let graphBuilt = false;
  let graphVersion = 0;

  // 宏观目标路由缓存：key = targetSectorId -> { graphVersion, goalLocalX, goalLocalZ, targetSectorId, sectorExitPortal: Map<sectorId, portalId> }
  let macroRouteCache = null;

  // 微观局部扇区 FlowField LRU 缓存与零 GC 缓冲池
  const lruCache = new Map(); // cacheKey -> { key, sectorId, exitKey, integration, dirX, dirZ }
  const bufferPool = [];

  // 可复用的局部 BFS/Dijkstra 临时工作数组（零运行时分配）
  const localDist = new Uint32Array(cellsPerSector);
  const localHeap = new FastMinHeap(cellsPerSector * 2);
  const macroHeap = new FastMinHeap(512);
  let macroGScore = new Float32Array(1024);
  let macroVisitedStamp = new Uint32Array(1024);
  let macroParent = new Int32Array(1024);
  let macroStamp = 1;

  // 遥测统计
  let totalLocalFieldsComputed = 0;
  let cacheHits = 0;
  let cacheMisses = 0;
  let lruEvictions = 0;
  let dynamicInvalidations = 0;
  let lastMacroAStarMs = 0;
  let lastActiveSectorsCount = 0;
  let lastStepComputedSectors = 0;

  function ensureMacroScratch(size) {
    if (macroGScore.length >= size) return;
    let next = macroGScore.length;
    while (next < size) next *= 2;
    macroGScore = new Float32Array(next);
    macroVisitedStamp = new Uint32Array(next);
    macroParent = new Int32Array(next);
  }

  function nextMacroStamp() {
    macroStamp = (macroStamp + 1) >>> 0;
    if (macroStamp === 0) {
      macroVisitedStamp.fill(0);
      macroStamp = 1;
    }
    return macroStamp;
  }

  function clampFloorId(floorId) {
    if (floorCount <= 1) return 0;
    const f = Math.floor(sanitizeFinite(floorId, 0));
    if (f < 0) return 0;
    if (f >= floorCount) return floorCount - 1;
    return f;
  }

  function resolveFloorId(posOrFloor) {
    if (floorCount <= 1) return 0;
    if (typeof posOrFloor === 'number') return clampFloorId(posOrFloor);
    if (posOrFloor && typeof posOrFloor === 'object') {
      if (Number.isFinite(Number(posOrFloor.floorId))) {
        return clampFloorId(posOrFloor.floorId);
      }
      if (Number.isFinite(Number(posOrFloor.y))) {
        const y = Number(posOrFloor.y);
        let bestF = 0;
        let bestDist = Math.abs(y - floorElevations[0]);
        for (let f = 1; f < floorCount; f += 1) {
          const d = Math.abs(y - floorElevations[f]);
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

  function inGridBounds(gx, gz, floorId = 0) {
    return (
      floorId >= 0 &&
      floorId < floorCount &&
      gx >= 0 &&
      gx < totalCols &&
      gz >= 0 &&
      gz < totalRows
    );
  }

  function sectorIdOf(sx, sz, floorId = 0) {
    return clampFloorId(floorId) * sectorsPerFloor + sz * sectorCols + sx;
  }

  function decodeSectorId(sectorId) {
    const floorId = Math.floor(sectorId / sectorsPerFloor);
    const rem = sectorId - floorId * sectorsPerFloor;
    const sz = Math.floor(rem / sectorCols);
    const sx = rem - sz * sectorCols;
    return { sx, sz, floorId };
  }

  function cellIndex(gx, gz, floorId = 0) {
    return clampFloorId(floorId) * cellsPerFloor + gz * totalCols + gx;
  }

  function worldToGrid(wx, wz, floorId = 0) {
    return {
      gx: Math.floor((wx - worldOriginX) * invCellSize),
      gz: Math.floor((wz - worldOriginZ) * invCellSize),
      floorId: clampFloorId(floorId),
    };
  }

  function gridToWorldCenter(gx, gz, floorId = 0) {
    const f = clampFloorId(floorId);
    return {
      x: worldOriginX + (gx + 0.5) * cellSizeMeters,
      y: floorElevations[f],
      z: worldOriginZ + (gz + 0.5) * cellSizeMeters,
      floorId: f,
    };
  }

  function markSectorAndBorderNeighborsDirty(gx, gz, floorId = 0) {
    const f = clampFloorId(floorId);
    const sx = Math.floor(gx / sectorCells);
    const sz = Math.floor(gz / sectorCells);
    const lx = gx - sx * sectorCells;
    const lz = gz - sz * sectorCells;
    if (sx < 0 || sx >= sectorCols || sz < 0 || sz >= sectorRows) return;

    dirtySectors.add(sectorIdOf(sx, sz, f));
    if (lx === 0 && sx > 0) dirtySectors.add(sectorIdOf(sx - 1, sz, f));
    if (lx === sectorCells - 1 && sx + 1 < sectorCols) dirtySectors.add(sectorIdOf(sx + 1, sz, f));
    if (lz === 0 && sz > 0) dirtySectors.add(sectorIdOf(sx, sz - 1, f));
    if (lz === sectorCells - 1 && sz + 1 < sectorRows) dirtySectors.add(sectorIdOf(sx, sz + 1, f));
  }

  function setCellCost(gx, gz, cost, floorId = 0) {
    const f = clampFloorId(floorId);
    if (!inGridBounds(gx, gz, f)) return false;
    const clamped = Math.min(255, Math.max(1, Math.round(cost)));
    const idx = cellIndex(gx, gz, f);
    if (costField[idx] === clamped) return true;
    costField[idx] = clamped;
    if (graphBuilt) {
      markSectorAndBorderNeighborsDirty(gx, gz, f);
    }
    return true;
  }

  function getCellCost(gx, gz, floorId = 0) {
    const f = clampFloorId(floorId);
    if (!inGridBounds(gx, gz, f)) return HFF_CELL_BLOCKED;
    return costField[cellIndex(gx, gz, f)];
  }

  function isWalkable(gx, gz, floorId = 0) {
    const f = clampFloorId(floorId);
    return inGridBounds(gx, gz, f) && costField[cellIndex(gx, gz, f)] < HFF_CELL_BLOCKED;
  }

  function fillFloorCost(floorId, cost = HFF_CELL_BLOCKED) {
    const f = clampFloorId(floorId);
    const clamped = Math.min(255, Math.max(1, Math.round(cost)));
    const start = f * cellsPerFloor;
    costField.fill(clamped, start, start + cellsPerFloor);
    if (graphBuilt) {
      for (let sz = 0; sz < sectorRows; sz += 1) {
        for (let sx = 0; sx < sectorCols; sx += 1) {
          dirtySectors.add(sectorIdOf(sx, sz, f));
        }
      }
    }
    return cellsPerFloor;
  }

  function setRectCostWorld(minX, maxX, minZ, maxZ, cost = HFF_CELL_BLOCKED, floorId = 0) {
    const f = clampFloorId(floorId);
    const g0 = worldToGrid(Math.min(minX, maxX), Math.min(minZ, maxZ), f);
    const g1 = worldToGrid(Math.max(minX, maxX), Math.max(minZ, maxZ), f);
    const x0 = Math.max(0, g0.gx);
    const x1 = Math.min(totalCols - 1, g1.gx);
    const z0 = Math.max(0, g0.gz);
    const z1 = Math.min(totalRows - 1, g1.gz);
    let count = 0;
    for (let z = z0; z <= z1; z += 1) {
      for (let x = x0; x <= x1; x += 1) {
        setCellCost(x, z, cost, f);
        count += 1;
      }
    }
    return count;
  }

  function setFloorWalkableRectWorld(floorId, minX, maxX, minZ, maxZ, cost = HFF_CELL_WALKABLE_DEFAULT) {
    return setRectCostWorld(minX, maxX, minZ, maxZ, cost, floorId);
  }

  function setFloorOpeningWorld(floorId, minX, maxX, minZ, maxZ, isOpen = true) {
    const f = clampFloorId(floorId);
    const g0 = worldToGrid(Math.min(minX, maxX), Math.min(minZ, maxZ), f);
    const g1 = worldToGrid(Math.max(minX, maxX), Math.max(minZ, maxZ), f);
    const x0 = Math.max(0, g0.gx);
    const x1 = Math.min(totalCols - 1, g1.gx);
    const z0 = Math.max(0, g0.gz);
    const z1 = Math.min(totalRows - 1, g1.gz);
    let count = 0;
    for (let z = z0; z <= z1; z += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const key = cellIndex(x, z, f);
        if (isOpen) openShaftCells.add(key);
        else openShaftCells.delete(key);
        count += 1;
      }
    }
    return count;
  }

  /**
   * 注册跨层 VerticalPortal（楼梯 / 斜坡 / 梯子 / 塌陷跃落口），以格坐标存储天然抗 100m 原点漂移 0 误差。
   */
  function registerVerticalPortal(spec) {
    if (!spec || !spec.from || !spec.to) {
      throw new Error('registerVerticalPortal 需要提供有效的 from 与 to 坐标及 floorId');
    }
    const id = spec.id ? String(spec.id) : `vp_${++autoVerticalPortalSeq}`;
    const fromFloor = clampFloorId(spec.from.floorId);
    const toFloor = clampFloorId(spec.to.floorId);
    const gFrom = worldToGrid(sanitizeFinite(spec.from.x, 0), sanitizeFinite(spec.from.z, 0), fromFloor);
    const gTo = worldToGrid(sanitizeFinite(spec.to.x, 0), sanitizeFinite(spec.to.z, 0), toFloor);
    const fromGx = Math.max(0, Math.min(totalCols - 1, gFrom.gx));
    const fromGz = Math.max(0, Math.min(totalRows - 1, gFrom.gz));
    const toGx = Math.max(0, Math.min(totalCols - 1, gTo.gx));
    const toGz = Math.max(0, Math.min(totalRows - 1, gTo.gz));

    const entry = {
      id,
      type: spec.type || 'stairs',
      fromGx,
      fromGz,
      fromFloor,
      toGx,
      toGz,
      toFloor,
      bidirectional: spec.bidirectional !== false,
      traversalCost: Math.max(2.0, sanitizeFinite(spec.traversalCost, 6.0)),
      openShaft: Boolean(spec.openShaft),
    };
    verticalPortalSpecs.set(id, entry);

    if (entry.openShaft) {
      const lowF = Math.min(fromFloor, toFloor);
      const highF = Math.max(fromFloor, toFloor);
      for (let f = lowF + 1; f <= highF; f += 1) {
        openShaftCells.add(cellIndex(fromGx, fromGz, f));
        openShaftCells.add(cellIndex(toGx, toGz, f));
      }
    }

    if (graphBuilt) {
      dirtySectors.add(
        sectorIdOf(Math.floor(fromGx / sectorCells), Math.floor(fromGz / sectorCells), fromFloor)
      );
      dirtySectors.add(
        sectorIdOf(Math.floor(toGx / sectorCells), Math.floor(toGz / sectorCells), toFloor)
      );
    }
    return entry;
  }

  function removeVerticalPortal(id) {
    const existing = verticalPortalSpecs.get(String(id));
    if (!existing) return false;
    verticalPortalSpecs.delete(String(id));
    if (graphBuilt) {
      dirtySectors.add(
        sectorIdOf(
          Math.floor(existing.fromGx / sectorCells),
          Math.floor(existing.fromGz / sectorCells),
          existing.fromFloor
        )
      );
      dirtySectors.add(
        sectorIdOf(
          Math.floor(existing.toGx / sectorCells),
          Math.floor(existing.toGz / sectorCells),
          existing.toFloor
        )
      );
    }
    return true;
  }

  function allocPortalNode(data) {
    const id = freePortalIds.length > 0 ? freePortalIds.pop() : portalNodes.length;
    const node = { id, ...data, intraEdges: [] };
    portalNodes[id] = node;
    return node;
  }

  function releasePortalNode(id) {
    if (portalNodes[id]) {
      portalNodes[id] = null;
      freePortalIds.push(id);
    }
  }

  function removeBorderPortalsBetween(sectorIdA, edgeA, sectorIdB, edgeB) {
    const listA = sectorPortals[sectorIdA];
    for (let i = listA.length - 1; i >= 0; i -= 1) {
      const pid = listA[i];
      const p = portalNodes[pid];
      if (p && p.edgeDir === edgeA) {
        listA.splice(i, 1);
        releasePortalNode(pid);
      }
    }
    const listB = sectorPortals[sectorIdB];
    for (let i = listB.length - 1; i >= 0; i -= 1) {
      const pid = listB[i];
      const p = portalNodes[pid];
      if (p && p.edgeDir === edgeB) {
        listB.splice(i, 1);
        releasePortalNode(pid);
      }
    }
  }

  /**
   * 扫描同层一对相邻扇区之间的共享边（横向 East-West 或纵向 South-North），提取连续可通行门洞对。
   */
  function buildSharedBorderPortals(sxA, szA, edgeDir, floorId = 0) {
    const isEast = edgeDir === EDGE_EAST;
    const sxB = isEast ? sxA + 1 : sxA;
    const szB = isEast ? szA : szA + 1;
    if (sxB >= sectorCols || szB >= sectorRows) return;

    const sIdA = sectorIdOf(sxA, szA, floorId);
    const sIdB = sectorIdOf(sxB, szB, floorId);
    const oppEdge = isEast ? EDGE_WEST : EDGE_NORTH;

    removeBorderPortalsBetween(sIdA, edgeDir, sIdB, oppEdge);

    let runStart = -1;
    const emitRun = (startOff, endOff) => {
      // 超长开放边界按 maxPortalRunLength 分段，既保持少节点又防止跨扇区绕偏
      for (let segStart = startOff; segStart <= endOff; segStart += maxPortalRunLength) {
        const segEnd = Math.min(endOff, segStart + maxPortalRunLength - 1);
        const midOff = (segStart + segEnd) >> 1;

        const localXA = isEast ? sectorCells - 1 : midOff;
        const localZA = isEast ? midOff : sectorCells - 1;
        const localXB = isEast ? 0 : midOff;
        const localZB = isEast ? midOff : 0;

        const nodeA = allocPortalNode({
          sectorId: sIdA,
          floorId,
          sx: sxA,
          sz: szA,
          edgeDir,
          isVertical: false,
          traversalCost: 1.0,
          peerPortalId: -1,
          startOffset: segStart,
          endOffset: segEnd,
          midLocalX: localXA,
          midLocalZ: localZA,
          midGlobalX: sxA * sectorCells + localXA,
          midGlobalZ: szA * sectorCells + localZA,
        });

        const nodeB = allocPortalNode({
          sectorId: sIdB,
          floorId,
          sx: sxB,
          sz: szB,
          edgeDir: oppEdge,
          isVertical: false,
          traversalCost: 1.0,
          peerPortalId: nodeA.id,
          startOffset: segStart,
          endOffset: segEnd,
          midLocalX: localXB,
          midLocalZ: localZB,
          midGlobalX: sxB * sectorCells + localXB,
          midGlobalZ: szB * sectorCells + localZB,
        });
        nodeA.peerPortalId = nodeB.id;

        sectorPortals[sIdA].push(nodeA.id);
        sectorPortals[sIdB].push(nodeB.id);
      }
    };

    for (let off = 0; off < sectorCells; off += 1) {
      const gxA = sxA * sectorCells + (isEast ? sectorCells - 1 : off);
      const gzA = szA * sectorCells + (isEast ? off : sectorCells - 1);
      const gxB = sxB * sectorCells + (isEast ? 0 : off);
      const gzB = szB * sectorCells + (isEast ? off : 0);

      const passable =
        costField[cellIndex(gxA, gzA, floorId)] < HFF_CELL_BLOCKED &&
        costField[cellIndex(gxB, gzB, floorId)] < HFF_CELL_BLOCKED;

      if (passable) {
        if (runStart < 0) runStart = off;
      } else if (runStart >= 0) {
        emitRun(runStart, off - 1);
        runStart = -1;
      }
    }
    if (runStart >= 0) {
      emitRun(runStart, sectorCells - 1);
    }
  }

  /**
   * 同步物化全部跨层 VerticalPortal 节点（双向或单向跳落），并在两端所属 (sx, floorId, sz) 扇区挂载。
   */
  function rebuildVerticalPortalNodes() {
    for (let s = 0; s < totalSectors; s += 1) {
      const list = sectorPortals[s];
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const pid = list[i];
        const p = portalNodes[pid];
        if (p && p.isVertical) {
          list.splice(i, 1);
          releasePortalNode(pid);
        }
      }
    }

    const touchedSectors = new Set();
    for (const spec of verticalPortalSpecs.values()) {
      if (
        !isWalkable(spec.fromGx, spec.fromGz, spec.fromFloor) ||
        !isWalkable(spec.toGx, spec.toGz, spec.toFloor)
      ) {
        continue;
      }
      const fromSx = Math.floor(spec.fromGx / sectorCells);
      const fromSz = Math.floor(spec.fromGz / sectorCells);
      const toSx = Math.floor(spec.toGx / sectorCells);
      const toSz = Math.floor(spec.toGz / sectorCells);
      const fromSectorId = sectorIdOf(fromSx, fromSz, spec.fromFloor);
      const toSectorId = sectorIdOf(toSx, toSz, spec.toFloor);

      const nodeFrom = allocPortalNode({
        sectorId: fromSectorId,
        floorId: spec.fromFloor,
        sx: fromSx,
        sz: fromSz,
        edgeDir: EDGE_VERTICAL,
        isVertical: true,
        verticalSpecId: spec.id,
        verticalType: spec.type,
        traversalCost: spec.traversalCost,
        peerPortalId: -1,
        startOffset: 0,
        endOffset: 0,
        midLocalX: spec.fromGx - fromSx * sectorCells,
        midLocalZ: spec.fromGz - fromSz * sectorCells,
        midGlobalX: spec.fromGx,
        midGlobalZ: spec.fromGz,
      });

      const nodeTo = allocPortalNode({
        sectorId: toSectorId,
        floorId: spec.toFloor,
        sx: toSx,
        sz: toSz,
        edgeDir: EDGE_VERTICAL,
        isVertical: true,
        verticalSpecId: spec.id,
        verticalType: spec.type,
        traversalCost: spec.traversalCost,
        peerPortalId: spec.bidirectional ? nodeFrom.id : -1,
        startOffset: 0,
        endOffset: 0,
        midLocalX: spec.toGx - toSx * sectorCells,
        midLocalZ: spec.toGz - toSz * sectorCells,
        midGlobalX: spec.toGx,
        midGlobalZ: spec.toGz,
      });
      nodeFrom.peerPortalId = nodeTo.id;

      sectorPortals[fromSectorId].push(nodeFrom.id);
      sectorPortals[toSectorId].push(nodeTo.id);
      touchedSectors.add(fromSectorId);
      touchedSectors.add(toSectorId);
    }
    return touchedSectors;
  }

  /**
   * 仅在单个 (sx, floorId, sz) 扇区内部（sectorCells × sectorCells）标注连通子区
   * 并运行轻量局部 Dijkstra 计算扇区内各门洞（含跨层楼梯口）之间的真实可达代价。
   */
  function rebuildIntraSectorEdges(sectorId) {
    const { sx, sz, floorId } = decodeSectorId(sectorId);
    const baseGx = sx * sectorCells;
    const baseGz = sz * sectorCells;
    const floorCellOffset = floorId * cellsPerFloor;

    // 1. 4 邻域洪泛标注本扇区连通子区 ID（0 = 阻挡，1..255 = 独立可通行连通块）
    for (let lz = 0; lz < sectorCells; lz += 1) {
      const rowOff = floorCellOffset + (baseGz + lz) * totalCols + baseGx;
      for (let lx = 0; lx < sectorCells; lx += 1) {
        sectorSubRegionIds[rowOff + lx] = 0;
      }
    }
    let nextSubRegion = 1;
    for (let lz = 0; lz < sectorCells; lz += 1) {
      for (let lx = 0; lx < sectorCells; lx += 1) {
        const gIdx = floorCellOffset + (baseGz + lz) * totalCols + (baseGx + lx);
        if (costField[gIdx] >= HFF_CELL_BLOCKED || sectorSubRegionIds[gIdx] !== 0) continue;
        const regId = Math.min(255, nextSubRegion);
        nextSubRegion += 1;
        let qHead = 0;
        let qTail = 0;
        sectorSubRegionIds[gIdx] = regId;
        localQueue[qTail++] = lz * sectorCells + lx;
        while (qHead < qTail) {
          const cur = localQueue[qHead++];
          const cx = cur % sectorCells;
          const cz = Math.floor(cur / sectorCells);
          for (let d = 0; d < 4; d += 1) {
            const nx = cx + DIR8_X[d];
            const nz = cz + DIR8_Z[d];
            if (nx < 0 || nx >= sectorCells || nz < 0 || nz >= sectorCells) continue;
            const ngIdx = floorCellOffset + (baseGz + nz) * totalCols + (baseGx + nx);
            if (costField[ngIdx] >= HFF_CELL_BLOCKED || sectorSubRegionIds[ngIdx] !== 0) continue;
            sectorSubRegionIds[ngIdx] = regId;
            localQueue[qTail++] = nz * sectorCells + nx;
          }
        }
      }
    }

    const pIds = sectorPortals[sectorId];
    const pCount = pIds.length;
    for (let i = 0; i < pCount; i += 1) {
      const node = portalNodes[pIds[i]];
      if (node) {
        node.intraEdges.length = 0;
        node.subRegionId = sectorSubRegionIds[cellIndex(node.midGlobalX, node.midGlobalZ, floorId)];
      }
    }
    if (pCount <= 1) return;

    for (let i = 0; i < pCount; i += 1) {
      const src = portalNodes[pIds[i]];
      if (!src) continue;
      localDist.fill(INF_COST);
      localHeap.clear();

      const startIdx = src.midLocalZ * sectorCells + src.midLocalX;
      localDist[startIdx] = 0;
      localHeap.push(startIdx, 0);

      while (localHeap.size > 0) {
        const cur = localHeap.pop();
        const curD = localDist[cur];
        const lx = cur % sectorCells;
        const lz = Math.floor(cur / sectorCells);

        for (let d = 0; d < 4; d += 1) {
          const nx = lx + DIR8_X[d];
          const nz = lz + DIR8_Z[d];
          if (nx < 0 || nx >= sectorCells || nz < 0 || nz >= sectorCells) continue;
          const c = costField[cellIndex(baseGx + nx, baseGz + nz, floorId)];
          if (c >= HFF_CELL_BLOCKED) continue;
          const nIdx = nz * sectorCells + nx;
          const nextD = curD + c;
          if (nextD < localDist[nIdx]) {
            localDist[nIdx] = nextD;
            localHeap.push(nIdx, nextD);
          }
        }
      }

      for (let j = 0; j < pCount; j += 1) {
        if (i === j) continue;
        const dst = portalNodes[pIds[j]];
        if (!dst) continue;
        const dIdx = dst.midLocalZ * sectorCells + dst.midLocalX;
        if (localDist[dIdx] < INF_COST) {
          src.intraEdges.push({ to: dst.id, cost: localDist[dIdx] });
        }
      }
    }
  }

  function evictSectorFromLru(sectorId) {
    for (const [key, entry] of lruCache.entries()) {
      if (entry.sectorId === sectorId) {
        lruCache.delete(key);
        bufferPool.push(entry);
      }
    }
  }

  /**
   * 首次全量构建宏观扇区门洞图（支持多层 (sx, floorId, sz) 与跨层 VerticalPortal）。
   */
  function buildPortalGraph() {
    portalNodes = [];
    freePortalIds = [];
    for (let s = 0; s < totalSectors; s += 1) {
      sectorPortals[s].length = 0;
    }

    for (let f = 0; f < floorCount; f += 1) {
      for (let sz = 0; sz < sectorRows; sz += 1) {
        for (let sx = 0; sx < sectorCols; sx += 1) {
          if (sx + 1 < sectorCols) buildSharedBorderPortals(sx, sz, EDGE_EAST, f);
          if (sz + 1 < sectorRows) buildSharedBorderPortals(sx, sz, EDGE_SOUTH, f);
        }
      }
    }

    if (verticalPortalSpecs.size > 0) {
      rebuildVerticalPortalNodes();
    }

    for (let s = 0; s < totalSectors; s += 1) {
      rebuildIntraSectorEdges(s);
    }

    dirtySectors.clear();
    graphBuilt = true;
    graphVersion += 1;
    macroRouteCache = null;

    // 清空旧流场缓存并回收缓冲至池
    for (const entry of lruCache.values()) {
      bufferPool.push(entry);
    }
    lruCache.clear();
    return getStats();
  }

  /**
   * 增量刷新因动态障碍或跨层门洞变更受影响的极少数脏扇区（绝不重算整张大地图）。
   */
  function flushDirtySectors() {
    if (!graphBuilt) {
      buildPortalGraph();
      return 0;
    }
    if (dirtySectors.size === 0) return 0;

    const affected = Array.from(dirtySectors);
    dirtySectors.clear();
    const borderDone = new Set();

    for (const sId of affected) {
      const { sx, sz, floorId } = decodeSectorId(sId);
      if (sx + 1 < sectorCols) {
        const k = `E:${floorId}:${sx},${sz}`;
        if (!borderDone.has(k)) {
          borderDone.add(k);
          buildSharedBorderPortals(sx, sz, EDGE_EAST, floorId);
        }
      }
      if (sx > 0) {
        const k = `E:${floorId}:${sx - 1},${sz}`;
        if (!borderDone.has(k)) {
          borderDone.add(k);
          buildSharedBorderPortals(sx - 1, sz, EDGE_EAST, floorId);
        }
      }
      if (sz + 1 < sectorRows) {
        const k = `S:${floorId}:${sx},${sz}`;
        if (!borderDone.has(k)) {
          borderDone.add(k);
          buildSharedBorderPortals(sx, sz, EDGE_SOUTH, floorId);
        }
      }
      if (sz > 0) {
        const k = `S:${floorId}:${sx},${sz - 1}`;
        if (!borderDone.has(k)) {
          borderDone.add(k);
          buildSharedBorderPortals(sx, sz - 1, EDGE_SOUTH, floorId);
        }
      }
    }

    const rebuildSet = new Set(affected);
    for (const sId of affected) {
      const { sx, sz, floorId } = decodeSectorId(sId);
      if (sx + 1 < sectorCols) rebuildSet.add(sectorIdOf(sx + 1, sz, floorId));
      if (sx > 0) rebuildSet.add(sectorIdOf(sx - 1, sz, floorId));
      if (sz + 1 < sectorRows) rebuildSet.add(sectorIdOf(sx, sz + 1, floorId));
      if (sz > 0) rebuildSet.add(sectorIdOf(sx, sz - 1, floorId));
    }

    if (verticalPortalSpecs.size > 0) {
      const vTouched = rebuildVerticalPortalNodes();
      for (const vsId of vTouched) rebuildSet.add(vsId);
    }

    for (const sId of rebuildSet) {
      rebuildIntraSectorEdges(sId);
      evictSectorFromLru(sId);
    }

    graphVersion += 1;
    macroRouteCache = null;
    dynamicInvalidations += affected.length;
    return affected.length;
  }

  /**
   * 宏观层：在轻量 2.5D SectorPortalGraph 上执行极速 A*（支持多层 (sx, floorId, sz) 与跨楼梯 VerticalPortal）。
   */
  function findMacroPortalPath(startWorldPos, goalWorldPos) {
    flushDirtySectors();
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const startFloor = resolveFloorId(startWorldPos);
    const goalFloor = resolveFloorId(goalWorldPos);
    const gStart = worldToGrid(startWorldPos.x, startWorldPos.z, startFloor);
    const gGoal = worldToGrid(goalWorldPos.x, goalWorldPos.z, goalFloor);
    const sx0 = Math.max(0, Math.min(sectorCols - 1, Math.floor(gStart.gx / sectorCells)));
    const sz0 = Math.max(0, Math.min(sectorRows - 1, Math.floor(gStart.gz / sectorCells)));
    const sx1 = Math.max(0, Math.min(sectorCols - 1, Math.floor(gGoal.gx / sectorCells)));
    const sz1 = Math.max(0, Math.min(sectorRows - 1, Math.floor(gGoal.gz / sectorCells)));
    const startSector = sectorIdOf(sx0, sz0, startFloor);
    const goalSector = sectorIdOf(sx1, sz1, goalFloor);

    const goalGx = Math.max(0, Math.min(totalCols - 1, gGoal.gx));
    const goalGz = Math.max(0, Math.min(totalRows - 1, gGoal.gz));
    const startGx = Math.max(0, Math.min(totalCols - 1, gStart.gx));
    const startGz = Math.max(0, Math.min(totalRows - 1, gStart.gz));
    const startSubRegion = sectorSubRegionIds[cellIndex(startGx, startGz, startFloor)];
    const goalSubRegion = sectorSubRegionIds[cellIndex(goalGx, goalGz, goalFloor)];

    if (startSector === goalSector && startSubRegion > 0 && startSubRegion === goalSubRegion) {
      lastMacroAStarMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      return {
        found: true,
        sameSector: true,
        portalIds: [],
        sectorIds: [startSector],
        floorIds: [startFloor],
        usedVerticalPortals: [],
        elapsedMs: lastMacroAStarMs,
      };
    }

    const startPortals = sectorPortals[startSector];
    const goalPortals = sectorPortals[goalSector];
    if (startPortals.length === 0 || goalPortals.length === 0) {
      lastMacroAStarMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      return {
        found: false,
        sameSector: false,
        portalIds: [],
        sectorIds: [],
        floorIds: [],
        usedVerticalPortals: [],
        elapsedMs: lastMacroAStarMs,
      };
    }

    ensureMacroScratch(portalNodes.length + 2);
    const stamp = nextMacroStamp();
    macroHeap.clear();

    for (let i = 0; i < startPortals.length; i += 1) {
      const pid = startPortals[i];
      const p = portalNodes[pid];
      if (!p) continue;
      if (startSubRegion > 0 && p.subRegionId !== startSubRegion) continue;
      const gCost = Math.hypot(p.midGlobalX - startGx, p.midGlobalZ - startGz);
      const hCost =
        Math.hypot(p.midGlobalX - goalGx, p.midGlobalZ - goalGz) +
        Math.abs(p.floorId - goalFloor) * 2.0;
      macroVisitedStamp[pid] = stamp;
      macroGScore[pid] = gCost;
      macroParent[pid] = -1;
      macroHeap.push(pid, gCost + hCost);
    }

    let bestGoalPid = -1;
    while (macroHeap.size > 0) {
      const curId = macroHeap.pop();
      const cur = portalNodes[curId];
      if (!cur) continue;
      if (cur.sectorId === goalSector && (goalSubRegion === 0 || cur.subRegionId === goalSubRegion)) {
        bestGoalPid = curId;
        break;
      }

      const curG = macroGScore[curId];

      // 1. 跨扇区 / 跨层 VerticalPortal 门洞边
      const peerId = cur.peerPortalId;
      if (peerId >= 0) {
        const peer = portalNodes[peerId];
        if (peer) {
          const stepCost = cur.isVertical ? cur.traversalCost : 1.0;
          const nextG = curG + stepCost;
          if (macroVisitedStamp[peerId] !== stamp || nextG < macroGScore[peerId]) {
            macroVisitedStamp[peerId] = stamp;
            macroGScore[peerId] = nextG;
            macroParent[peerId] = curId;
            const h =
              Math.hypot(peer.midGlobalX - goalGx, peer.midGlobalZ - goalGz) +
              Math.abs(peer.floorId - goalFloor) * 2.0;
            macroHeap.push(peerId, nextG + h);
          }
        }
      }

      // 2. 扇区内部门洞连通边
      const intra = cur.intraEdges;
      for (let i = 0; i < intra.length; i += 1) {
        const edge = intra[i];
        const nextId = edge.to;
        const nextNode = portalNodes[nextId];
        if (!nextNode) continue;
        const nextG = curG + edge.cost;
        if (macroVisitedStamp[nextId] !== stamp || nextG < macroGScore[nextId]) {
          macroVisitedStamp[nextId] = stamp;
          macroGScore[nextId] = nextG;
          macroParent[nextId] = curId;
          const h =
            Math.hypot(nextNode.midGlobalX - goalGx, nextNode.midGlobalZ - goalGz) +
            Math.abs(nextNode.floorId - goalFloor) * 2.0;
          macroHeap.push(nextId, nextG + h);
        }
      }
    }

    lastMacroAStarMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

    if (bestGoalPid < 0) {
      return {
        found: false,
        sameSector: false,
        portalIds: [],
        sectorIds: [],
        floorIds: [],
        usedVerticalPortals: [],
        elapsedMs: lastMacroAStarMs,
      };
    }

    const portalIds = [];
    const sectorIds = [];
    const floorIds = [];
    const usedVerticalPortals = [];
    let cur = bestGoalPid;
    while (cur >= 0) {
      portalIds.push(cur);
      const node = portalNodes[cur];
      const sId = node.sectorId;
      if (sectorIds.length === 0 || sectorIds[sectorIds.length - 1] !== sId) {
        sectorIds.push(sId);
      }
      if (floorIds.length === 0 || floorIds[floorIds.length - 1] !== node.floorId) {
        floorIds.push(node.floorId);
      }
      cur = macroParent[cur];
    }
    portalIds.reverse();
    sectorIds.reverse();
    floorIds.reverse();

    for (let i = 0; i + 1 < portalIds.length; i += 1) {
      const a = portalNodes[portalIds[i]];
      const b = portalNodes[portalIds[i + 1]];
      if (a && b && a.isVertical && a.peerPortalId === b.id) {
        usedVerticalPortals.push({
          specId: a.verticalSpecId,
          type: a.verticalType,
          fromFloor: a.floorId,
          toFloor: b.floorId,
        });
      }
    }

    return {
      found: true,
      sameSector: false,
      portalIds,
      sectorIds,
      floorIds,
      usedVerticalPortals,
      elapsedMs: lastMacroAStarMs,
    };
  }

  /**
   * 获取给定活跃扇区通往目标点的出口 Portal（复用每目标缓存 + 按需单扇区宏 A*，绝不扫描无关扇区）。
   */
  function resolveExitPortalForSector(
    agentSectorId,
    agentSubRegion,
    agentWorldPos,
    targetWorldPos,
    goalSectorId,
    goalSubRegion,
    goalLocalX,
    goalLocalZ
  ) {
    if (agentSectorId === goalSectorId && agentSubRegion > 0 && agentSubRegion === goalSubRegion) return -1;

    const goalRegionKey = goalSectorId * 256 + goalSubRegion;
    if (
      !macroRouteCache ||
      macroRouteCache.graphVersion !== graphVersion ||
      macroRouteCache.goalRegionKey !== goalRegionKey
    ) {
      macroRouteCache = {
        graphVersion,
        goalRegionKey,
        targetSectorId: goalSectorId,
        goalLocalX,
        goalLocalZ,
        sectorExitPortal: new Map(),
      };
    }

    const agentRegionKey = agentSectorId * 256 + agentSubRegion;
    const cached = macroRouteCache.sectorExitPortal.get(agentRegionKey);
    if (cached !== undefined) return cached;

    const path = findMacroPortalPath(agentWorldPos, targetWorldPos);
    if (!path.found || path.portalIds.length === 0) {
      macroRouteCache.sectorExitPortal.set(agentRegionKey, -2); // -2 表示不可达
      return -2;
    }

    // 顺手把整条路径经过的每个（扇区, 连通子区）出口 Portal 写入路由缓存，避免后续重复 A*
    for (let i = 0; i < path.portalIds.length; i += 1) {
      const pid = path.portalIds[i];
      const node = portalNodes[pid];
      if (!node) continue;
      if (i + 1 < path.portalIds.length && path.portalIds[i + 1] === node.peerPortalId) {
        const rk = node.sectorId * 256 + (node.subRegionId || 0);
        if (!macroRouteCache.sectorExitPortal.has(rk)) {
          macroRouteCache.sectorExitPortal.set(rk, pid);
        }
      }
    }

    const resolved = macroRouteCache.sectorExitPortal.get(agentRegionKey);
    if (resolved !== undefined) return resolved;
    macroRouteCache.sectorExitPortal.set(agentRegionKey, path.portalIds[0]);
    return path.portalIds[0];
  }

  /**
   * 微观层：按需为指定活跃扇区获取或生成局部 FlowField（LRU 缓存 + 预分配缓冲池复用，零 GC）。
   */
  function getOrComputeLocalSectorFlowField(sectorId, exitPortalId, goalLocalX, goalLocalZ) {
    const isGoalSector = exitPortalId < 0;
    const exitKey = isGoalSector ? 524288 + (goalLocalZ * sectorCells + goalLocalX) : exitPortalId;
    const cacheKey = sectorId * 1048576 + exitKey;

    const hit = lruCache.get(cacheKey);
    if (hit) {
      // O(1) LRU touch
      lruCache.delete(cacheKey);
      lruCache.set(cacheKey, hit);
      cacheHits += 1;
      return hit;
    }

    cacheMisses += 1;
    totalLocalFieldsComputed += 1;
    lastStepComputedSectors += 1;

    // 复用淘汰缓冲或池中空闲缓冲，避免反复分配 TypedArray
    let entry;
    if (lruCache.size >= maxCachedSectors) {
      const oldestKey = lruCache.keys().next().value;
      entry = lruCache.get(oldestKey);
      lruCache.delete(oldestKey);
      lruEvictions += 1;
    } else if (bufferPool.length > 0) {
      entry = bufferPool.pop();
    } else {
      entry = {
        key: 0,
        sectorId: 0,
        exitKey: 0,
        integration: new Uint32Array(cellsPerSector),
        dirX: new Float32Array(cellsPerSector),
        dirZ: new Float32Array(cellsPerSector),
      };
    }

    entry.key = cacheKey;
    entry.sectorId = sectorId;
    entry.exitKey = exitKey;
    entry.exitVerticalPortalId = -1;

    const { sx, sz, floorId } = decodeSectorId(sectorId);
    const baseGx = sx * sectorCells;
    const baseGz = sz * sectorCells;

    const integration = entry.integration;
    const dirX = entry.dirX;
    const dirZ = entry.dirZ;
    integration.fill(INF_COST);
    dirX.fill(0);
    dirZ.fill(0);
    localHeap.clear();

    // 1. 播撒局部目标种子（目标格 / 水平边界 Portal / 跨层 VerticalPortal 楼梯口）
    let portalEdgeDir = -1;
    if (isGoalSector) {
      const gx = baseGx + goalLocalX;
      const gz = baseGz + goalLocalZ;
      if (costField[cellIndex(gx, gz, floorId)] < HFF_CELL_BLOCKED) {
        const gIdx = goalLocalZ * sectorCells + goalLocalX;
        integration[gIdx] = 0;
        localHeap.push(gIdx, 0);
      }
    } else {
      const portal = portalNodes[exitPortalId];
      if (portal) {
        portalEdgeDir = portal.edgeDir;
        if (portal.isVertical || portalEdgeDir === EDGE_VERTICAL) {
          entry.exitVerticalPortalId = exitPortalId;
          const lx = portal.midLocalX;
          const lz = portal.midLocalZ;
          if (costField[cellIndex(baseGx + lx, baseGz + lz, floorId)] < HFF_CELL_BLOCKED) {
            const pIdx = lz * sectorCells + lx;
            integration[pIdx] = 0;
            localHeap.push(pIdx, 0);
          }
        } else {
          const isVerticalBorder = portalEdgeDir === EDGE_EAST || portalEdgeDir === EDGE_WEST;
          const fixedCoord = portalEdgeDir === EDGE_EAST || portalEdgeDir === EDGE_SOUTH ? sectorCells - 1 : 0;
          for (let off = portal.startOffset; off <= portal.endOffset; off += 1) {
            const lx = isVerticalBorder ? fixedCoord : off;
            const lz = isVerticalBorder ? off : fixedCoord;
            if (costField[cellIndex(baseGx + lx, baseGz + lz, floorId)] < HFF_CELL_BLOCKED) {
              const pIdx = lz * sectorCells + lx;
              integration[pIdx] = 0;
              localHeap.push(pIdx, 0);
            }
          }
        }
      }
    }

    // 2. 扇区内 8 方向防穿角局部积分场求解
    while (localHeap.size > 0) {
      const cur = localHeap.pop();
      const curVal = integration[cur];
      const lx = cur % sectorCells;
      const lz = Math.floor(cur / sectorCells);

      for (let d = 0; d < 8; d += 1) {
        const nx = lx + DIR8_X[d];
        const nz = lz + DIR8_Z[d];
        if (nx < 0 || nx >= sectorCells || nz < 0 || nz >= sectorCells) continue;
        const nCost = costField[cellIndex(baseGx + nx, baseGz + nz, floorId)];
        if (nCost >= HFF_CELL_BLOCKED) continue;

        if (d >= 4) {
          // 防斜穿墙角
          if (
            costField[cellIndex(baseGx + lx + DIR8_X[d], baseGz + lz, floorId)] >= HFF_CELL_BLOCKED ||
            costField[cellIndex(baseGx + lx, baseGz + lz + DIR8_Z[d], floorId)] >= HFF_CELL_BLOCKED
          ) {
            continue;
          }
        }

        const nIdx = nz * sectorCells + nx;
        const nextVal = curVal + nCost * DIR8_STEP[d];
        if (nextVal < integration[nIdx]) {
          integration[nIdx] = nextVal;
          localHeap.push(nIdx, nextVal);
        }
      }
    }

    // 3. 局部梯度向量场生成（出口 Portal 边界格直指相邻扇区方向，跨层楼梯口保持 0 以触发跃层）
    for (let lz = 0; lz < sectorCells; lz += 1) {
      for (let lx = 0; lx < sectorCells; lx += 1) {
        const idx = lz * sectorCells + lx;
        const myVal = integration[idx];
        if (myVal >= INF_COST) continue;

        if (myVal === 0 && portalEdgeDir >= 0 && portalEdgeDir < EDGE_VERTICAL) {
          dirX[idx] = EDGE_DX[portalEdgeDir];
          dirZ[idx] = EDGE_DZ[portalEdgeDir];
          continue;
        }
        if (myVal === 0 && portalEdgeDir === EDGE_VERTICAL) {
          dirX[idx] = 0;
          dirZ[idx] = 0;
          continue;
        }

        let bestVal = myVal;
        let bestDx = 0;
        let bestDz = 0;

        for (let d = 0; d < 8; d += 1) {
          const nx = lx + DIR8_X[d];
          const nz = lz + DIR8_Z[d];
          if (nx < 0 || nx >= sectorCells || nz < 0 || nz >= sectorCells) continue;
          if (d >= 4) {
            if (
              costField[cellIndex(baseGx + lx + DIR8_X[d], baseGz + lz, floorId)] >= HFF_CELL_BLOCKED ||
              costField[cellIndex(baseGx + lx, baseGz + lz + DIR8_Z[d], floorId)] >= HFF_CELL_BLOCKED
            ) {
              continue;
            }
          }
          const nVal = integration[nz * sectorCells + nx];
          if (nVal < bestVal) {
            bestVal = nVal;
            bestDx = DIR8_X[d];
            bestDz = DIR8_Z[d];
          }
        }

        const len = Math.hypot(bestDx, bestDz);
        if (len > 1e-6) {
          dirX[idx] = bestDx / len;
          dirZ[idx] = bestDz / len;
        }
      }
    }

    lruCache.set(cacheKey, entry);
    return entry;
  }

  /**
   * 采样单个智能体当前位置的层次化流向向量（支持 2.5D 多层 floorId 与跨层 VerticalPortal 指引）。
   */
  function sampleDirection(worldPos, targetWorldPos) {
    flushDirtySectors();
    const agentFloor = resolveFloorId(worldPos);
    const goalFloor = resolveFloorId(targetWorldPos);
    const gAgent = worldToGrid(worldPos.x, worldPos.z, agentFloor);
    if (!inGridBounds(gAgent.gx, gAgent.gz, agentFloor)) {
      return { x: 0, z: 0, sectorId: -1, floorId: agentFloor, reachable: false, nextVerticalPortal: null };
    }

    const gGoal = worldToGrid(targetWorldPos.x, targetWorldPos.z, goalFloor);
    const clampedGoalX = Math.max(0, Math.min(totalCols - 1, gGoal.gx));
    const clampedGoalZ = Math.max(0, Math.min(totalRows - 1, gGoal.gz));

    const sx = Math.floor(gAgent.gx / sectorCells);
    const sz = Math.floor(gAgent.gz / sectorCells);
    const lx = gAgent.gx - sx * sectorCells;
    const lz = gAgent.gz - sz * sectorCells;
    const agentSectorId = sectorIdOf(sx, sz, agentFloor);

    const gsx = Math.floor(clampedGoalX / sectorCells);
    const gsz = Math.floor(clampedGoalZ / sectorCells);
    const glx = clampedGoalX - gsx * sectorCells;
    const glz = clampedGoalZ - gsz * sectorCells;
    const goalSectorId = sectorIdOf(gsx, gsz, goalFloor);

    const agentSubRegion = sectorSubRegionIds[cellIndex(gAgent.gx, gAgent.gz, agentFloor)];
    const goalSubRegion = sectorSubRegionIds[cellIndex(clampedGoalX, clampedGoalZ, goalFloor)];
    const exitPortalId = resolveExitPortalForSector(
      agentSectorId,
      agentSubRegion,
      worldPos,
      targetWorldPos,
      goalSectorId,
      goalSubRegion,
      glx,
      glz
    );
    if (exitPortalId === -2) {
      return { x: 0, z: 0, sectorId: agentSectorId, floorId: agentFloor, reachable: false, nextVerticalPortal: null };
    }

    const localField = getOrComputeLocalSectorFlowField(agentSectorId, exitPortalId, glx, glz);
    const lIdx = lz * sectorCells + lx;
    if (localField.integration[lIdx] >= INF_COST) {
      return { x: 0, z: 0, sectorId: agentSectorId, floorId: agentFloor, reachable: false, nextVerticalPortal: null };
    }

    let dx = localField.dirX[lIdx];
    let dz = localField.dirZ[lIdx];
    let nextVerticalPortal = null;

    if (localField.exitVerticalPortalId >= 0) {
      const vp = portalNodes[localField.exitVerticalPortalId];
      const peer = vp && vp.peerPortalId >= 0 ? portalNodes[vp.peerPortalId] : null;
      if (vp && peer) {
        const entryWorld = gridToWorldCenter(vp.midGlobalX, vp.midGlobalZ, vp.floorId);
        const exitWorld = gridToWorldCenter(peer.midGlobalX, peer.midGlobalZ, peer.floorId);
        nextVerticalPortal = {
          specId: vp.verticalSpecId,
          type: vp.verticalType,
          fromFloor: vp.floorId,
          toFloor: peer.floorId,
          entryWorld,
          exitWorld,
        };
        if (dx === 0 && dz === 0) {
          const tx = entryWorld.x - worldPos.x;
          const tz = entryWorld.z - worldPos.z;
          const tLen = Math.hypot(tx, tz);
          if (tLen > 0.05) {
            dx = tx / tLen;
            dz = tz / tLen;
          }
        }
      }
    } else if (dx === 0 && dz === 0 && agentSectorId === goalSectorId) {
      // 已到达目标格子，微调指向精确目标点
      const tx = targetWorldPos.x - worldPos.x;
      const tz = targetWorldPos.z - worldPos.z;
      const tLen = Math.hypot(tx, tz);
      if (tLen > 0.05) {
        dx = tx / tLen;
        dz = tz / tLen;
      }
    }
    return {
      x: dx,
      z: dz,
      sectorId: agentSectorId,
      floorId: agentFloor,
      reachable: true,
      nextVerticalPortal,
    };
  }

  /**
   * 批量推进数百群怪（支持多层废楼/洞穴 2.5D 跨楼梯 VerticalPortal 追踪，仅计算活跃扇区）。
   */
  function stepCrowd(agents, targetWorldPos, dt, options = {}) {
    flushDirtySectors();
    const safeDt = Math.max(0, Math.min(0.1, sanitizeFinite(dt, 1 / 60)));
    const defaultSpeed = Math.max(0.1, sanitizeFinite(options.speedMetersPerSec, 4.5));
    const stopRadius = Math.max(0.1, sanitizeFinite(options.stopRadiusMeters, 0.8));
    const stopRadiusSq = stopRadius * stopRadius;

    lastStepComputedSectors = 0;
    const activeSectorsThisStep = new Set();

    const goalFloor = resolveFloorId(targetWorldPos);
    const gGoal = worldToGrid(targetWorldPos.x, targetWorldPos.z, goalFloor);
    const clampedGoalX = Math.max(0, Math.min(totalCols - 1, gGoal.gx));
    const clampedGoalZ = Math.max(0, Math.min(totalRows - 1, gGoal.gz));
    const gsx = Math.floor(clampedGoalX / sectorCells);
    const gsz = Math.floor(clampedGoalZ / sectorCells);
    const glx = clampedGoalX - gsx * sectorCells;
    const glz = clampedGoalZ - gsz * sectorCells;
    const goalSectorId = sectorIdOf(gsx, gsz, goalFloor);
    const goalSubRegion = sectorSubRegionIds[cellIndex(clampedGoalX, clampedGoalZ, goalFloor)];

    // 缓存本帧活跃 (扇区, 连通子区) 对应的局部 FlowField 引用，避免 500 只怪重复走 LRU Map 查找
    const frameSectorFieldMap = new Map();
    let movedCount = 0;
    let wallBlockedCount = 0;
    let verticalTransitions = 0;

    for (let i = 0; i < agents.length; i += 1) {
      const a = agents[i];
      const agentFloor = resolveFloorId(a);
      const toGoalX = targetWorldPos.x - a.x;
      const toGoalZ = targetWorldPos.z - a.z;
      if (agentFloor === goalFloor && toGoalX * toGoalX + toGoalZ * toGoalZ <= stopRadiusSq) {
        a.vx = 0;
        a.vz = 0;
        continue;
      }

      const gx = Math.floor((a.x - worldOriginX) * invCellSize);
      const gz = Math.floor((a.z - worldOriginZ) * invCellSize);
      if (gx < 0 || gx >= totalCols || gz < 0 || gz >= totalRows) continue;

      const sx = Math.floor(gx / sectorCells);
      const sz = Math.floor(gz / sectorCells);
      const agentSectorId = sectorIdOf(sx, sz, agentFloor);
      const agentSubRegion = sectorSubRegionIds[cellIndex(gx, gz, agentFloor)];
      const frameRegionKey = agentSectorId * 256 + agentSubRegion;
      activeSectorsThisStep.add(agentSectorId);

      let localField = frameSectorFieldMap.get(frameRegionKey);
      if (localField === undefined) {
        const exitPortalId = resolveExitPortalForSector(
          agentSectorId,
          agentSubRegion,
          a,
          targetWorldPos,
          goalSectorId,
          goalSubRegion,
          glx,
          glz
        );
        localField =
          exitPortalId === -2
            ? null
            : getOrComputeLocalSectorFlowField(agentSectorId, exitPortalId, glx, glz);
        frameSectorFieldMap.set(frameRegionKey, localField);
      }

      if (!localField) continue;

      const lx = gx - sx * sectorCells;
      const lz = gz - sz * sectorCells;
      const lIdx = lz * sectorCells + lx;
      if (localField.integration[lIdx] >= INF_COST) continue;

      const spd = a.speed > 0 ? a.speed : defaultSpeed;
      const stepDist = spd * safeDt;

      // 跨层 VerticalPortal 楼梯/斜坡/梯子/跳落口触发
      if (localField.exitVerticalPortalId >= 0) {
        const vp = portalNodes[localField.exitVerticalPortalId];
        const peer = vp && vp.peerPortalId >= 0 ? portalNodes[vp.peerPortalId] : null;
        if (vp && peer) {
          const entryCenter = gridToWorldCenter(vp.midGlobalX, vp.midGlobalZ, vp.floorId);
          const distToEntry = Math.hypot(entryCenter.x - a.x, entryCenter.z - a.z);
          if (distToEntry <= Math.max(cellSizeMeters * 0.75, stepDist * 1.25)) {
            const exitCenter = gridToWorldCenter(peer.midGlobalX, peer.midGlobalZ, peer.floorId);
            a.x = exitCenter.x;
            a.z = exitCenter.z;
            a.floorId = peer.floorId;
            if ('y' in a || floorCount > 1) {
              a.y = floorElevations[peer.floorId];
            }
            a.vx = 0;
            a.vz = 0;
            movedCount += 1;
            verticalTransitions += 1;
            continue;
          }
        }
      }

      let dirX = localField.dirX[lIdx];
      let dirZ = localField.dirZ[lIdx];
      if (dirX === 0 && dirZ === 0) {
        if (localField.exitVerticalPortalId >= 0) {
          const vp = portalNodes[localField.exitVerticalPortalId];
          if (vp) {
            const entryCenter = gridToWorldCenter(vp.midGlobalX, vp.midGlobalZ, vp.floorId);
            const tx = entryCenter.x - a.x;
            const tz = entryCenter.z - a.z;
            const len = Math.hypot(tx, tz);
            if (len > 1e-4) {
              dirX = tx / len;
              dirZ = tz / len;
            }
          }
        } else if (agentSectorId === goalSectorId) {
          const len = Math.hypot(toGoalX, toGoalZ);
          if (len > 1e-4) {
            dirX = toGoalX / len;
            dirZ = toGoalZ / len;
          }
        }
      }
      if (dirX === 0 && dirZ === 0) continue;

      const nextX = a.x + dirX * stepDist;
      const nextZ = a.z + dirZ * stepDist;

      // 防穿墙检查 + 轴向滑墙回退
      const nGx = Math.floor((nextX - worldOriginX) * invCellSize);
      const nGz = Math.floor((nextZ - worldOriginZ) * invCellSize);
      if (isWalkable(nGx, nGz, agentFloor)) {
        a.x = nextX;
        a.z = nextZ;
        a.vx = dirX * spd;
        a.vz = dirZ * spd;
        movedCount += 1;
      } else if (isWalkable(nGx, gz, agentFloor)) {
        a.x = nextX;
        a.vx = dirX * spd;
        a.vz = 0;
        movedCount += 1;
      } else if (isWalkable(gx, nGz, agentFloor)) {
        a.z = nextZ;
        a.vx = 0;
        a.vz = dirZ * spd;
        movedCount += 1;
      } else {
        a.vx = 0;
        a.vz = 0;
        wallBlockedCount += 1;
      }
    }

    lastActiveSectorsCount = activeSectorsThisStep.size;
    return {
      movedCount,
      wallBlockedCount,
      verticalTransitions,
      activeSectorsCount: lastActiveSectorsCount,
      computedSectorsThisStep: lastStepComputedSectors,
      inactiveSectorsSkipped: totalSectors - lastActiveSectorsCount,
    };
  }

  /**
   * 2.5D 分层楼板视线隔离检测（防止 1 楼怪穿 2 楼地板隔板攻击/索敌）。
   * - 同层：沿 2D 栅格 DDA 检测墙体阻挡；
   * - 跨层：检测视线穿透的每一个中间楼层是否存在实体楼板（除非该格被标记为 openShaft 开放楼梯井/天井），遇实板即返回 false。
   */
  function hasMultiFloorLineOfSight(fromPos, toPos, options = {}) {
    if (!fromPos || !toPos) return false;
    const fromFloor = resolveFloorId(fromPos);
    const toFloor = resolveFloorId(toPos);

    const trace2D = (x0, z0, x1, z1, floorId) => {
      const g0 = worldToGrid(x0, z0, floorId);
      const g1 = worldToGrid(x1, z1, floorId);
      const steps = Math.max(1, Math.ceil(Math.hypot(g1.gx - g0.gx, g1.gz - g0.gz) * 2));
      for (let s = 1; s < steps; s += 1) {
        const t = s / steps;
        const gx = Math.floor((x0 + (x1 - x0) * t - worldOriginX) * invCellSize);
        const gz = Math.floor((z0 + (z1 - z0) * t - worldOriginZ) * invCellSize);
        if (!inGridBounds(gx, gz, floorId)) return false;
        if (costField[cellIndex(gx, gz, floorId)] >= HFF_CELL_BLOCKED) {
          return false;
        }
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
      const gPierce = worldToGrid(px, pz, slabFloor);
      if (!inGridBounds(gPierce.gx, gPierce.gz, slabFloor)) {
        return false;
      }
      const key = cellIndex(gPierce.gx, gPierce.gz, slabFloor);
      const isShaftOpen = openShaftCells.has(key);
      if (!isShaftOpen) {
        // 中间楼层只要该位置存在可行走楼板，或 requireOpenShaft=true 时存在楼板分隔，均严禁穿板视线
        if (requireOpenShaft || costField[key] < HFF_CELL_BLOCKED) {
          return false;
        }
      }
    }

    // 穿透开放井道后再检查起点与终点各自所在楼层到达井道前的水平墙体遮挡
    const midT = 0.5;
    const mx = fromPos.x + (toPos.x - fromPos.x) * midT;
    const mz = fromPos.z + (toPos.z - fromPos.z) * midT;
    return (
      trace2D(fromPos.x, fromPos.z, mx, mz, fromFloor) &&
      trace2D(mx, mz, toPos.x, toPos.z, toFloor)
    );
  }

  /**
   * 100m 整格原点漂移（O(1) FP64 原点平移，0.000000m 误差，零重建；同步平移楼层标高与垂直门洞）。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    worldOriginX += sx;
    worldOriginY += sy;
    worldOriginZ += sz;
    if (sy !== 0) {
      for (let f = 0; f < floorCount; f += 1) {
        floorElevations[f] += sy;
      }
    }
  }

  /**
   * 序列化为可零拷贝 Transferable 移交 Web Worker 的纯数据契约。
   */
  function serialize({ cloneBuffers = false } = {}) {
    const outCostBuf = cloneBuffers ? costField.buffer.slice(0) : costField.buffer;
    return {
      magic: HFF_MAGIC,
      version: HFF_VERSION,
      sectorCols,
      sectorRows,
      sectorCells,
      cellSizeMeters,
      floorCount,
      floorHeightMeters,
      floorElevations: Array.from(floorElevations),
      maxCachedSectors,
      maxPortalRunLength,
      originX: worldOriginX,
      originY: worldOriginY,
      originZ: worldOriginZ,
      verticalPortals: Array.from(verticalPortalSpecs.values()).map((spec) => ({ ...spec })),
      openShaftCells: Array.from(openShaftCells),
      costFieldBuffer: outCostBuf,
      transferables: [outCostBuf],
    };
  }

  function getStats() {
    let activePortalCount = 0;
    let verticalPortalNodeCount = 0;
    for (let i = 0; i < portalNodes.length; i += 1) {
      if (portalNodes[i]) {
        activePortalCount += 1;
        if (portalNodes[i].isVertical) verticalPortalNodeCount += 1;
      }
    }
    return {
      sectorCols,
      sectorRows,
      sectorCells,
      cellSizeMeters,
      floorCount,
      floorElevations: Array.from(floorElevations),
      worldWidthMeters: totalCols * cellSizeMeters,
      worldDepthMeters: totalRows * cellSizeMeters,
      totalSectors,
      activePortalCount,
      verticalPortalCount: verticalPortalSpecs.size,
      verticalPortalNodeCount,
      graphVersion,
      maxCachedSectors,
      cachedSectorCount: lruCache.size,
      totalLocalFieldsComputed,
      cacheHits,
      cacheMisses,
      lruEvictions,
      dynamicInvalidations,
      lastMacroAStarMs,
      lastActiveSectorsCount,
      origin: { x: worldOriginX, y: worldOriginY, z: worldOriginZ },
    };
  }

  function getActivePortalSummaries() {
    flushDirtySectors();
    const list = [];
    for (let i = 0; i < portalNodes.length; i += 1) {
      const p = portalNodes[i];
      if (!p) continue;
      if (p.edgeDir === EDGE_EAST || p.edgeDir === EDGE_SOUTH || p.isVertical) {
        const w = gridToWorldCenter(p.midGlobalX, p.midGlobalZ, p.floorId);
        list.push({
          id: p.id,
          sectorId: p.sectorId,
          floorId: p.floorId,
          edgeDir: p.edgeDir,
          isVertical: Boolean(p.isVertical),
          verticalType: p.verticalType || null,
          worldX: w.x,
          worldY: w.y,
          worldZ: w.z,
          widthCells: p.endOffset - p.startOffset + 1,
        });
      }
    }
    return list;
  }

  function getCachedSectorIds() {
    const set = new Set();
    for (const entry of lruCache.values()) {
      set.add(entry.sectorId);
    }
    return Array.from(set);
  }

  return {
    sectorCols,
    sectorRows,
    sectorCells,
    cellSizeMeters,
    floorCount,
    floorElevations,
    totalCols,
    totalRows,
    totalSectors,
    costField,
    getOrigin: () => ({ x: worldOriginX, y: worldOriginY, z: worldOriginZ }),
    sectorIdOf,
    decodeSectorId,
    resolveFloorId,
    worldToGrid,
    gridToWorldCenter,
    inGridBounds,
    setCellCost,
    getCellCost,
    isWalkable,
    fillFloorCost,
    setRectCostWorld,
    setFloorWalkableRectWorld,
    setFloorOpeningWorld,
    registerVerticalPortal,
    removeVerticalPortal,
    buildPortalGraph,
    flushDirtySectors,
    findMacroPortalPath,
    sampleDirection,
    stepCrowd,
    hasMultiFloorLineOfSight,
    applyOriginShift,
    serialize,
    getStats,
    getActivePortalSummaries,
    getCachedSectorIds,
  };
}

/**
 * 从 serialize() 纯数据契约零拷贝还原 HierarchicalFlowField 实例（供 Worker 线程重建，兼容单层与 2.5D 多层）。
 */
export function deserializeHierarchicalFlowField(payload) {
  if (!payload || payload.magic !== HFF_MAGIC) {
    throw new Error(`非法 HierarchicalFlowField 魔数：${String(payload?.magic)}`);
  }
  if (payload.version !== HFF_VERSION) {
    throw new Error(`不支持的 HierarchicalFlowField 版本：${String(payload?.version)}`);
  }
  const hff = createHierarchicalFlowField({
    sectorCols: payload.sectorCols,
    sectorRows: payload.sectorRows,
    sectorCells: payload.sectorCells,
    cellSizeMeters: payload.cellSizeMeters,
    floorCount: payload.floorCount || 1,
    floorHeightMeters: payload.floorHeightMeters || 4.0,
    floorElevations: payload.floorElevations,
    maxCachedSectors: payload.maxCachedSectors,
    maxPortalRunLength: payload.maxPortalRunLength,
    originX: payload.originX,
    originY: payload.originY || 0,
    originZ: payload.originZ,
    costField: new Uint8Array(payload.costFieldBuffer),
  });
  if (Array.isArray(payload.verticalPortals)) {
    for (const vp of payload.verticalPortals) {
      const fromW = hff.gridToWorldCenter(vp.fromGx, vp.fromGz, vp.fromFloor);
      const toW = hff.gridToWorldCenter(vp.toGx, vp.toGz, vp.toFloor);
      hff.registerVerticalPortal({
        id: vp.id,
        type: vp.type,
        from: { x: fromW.x, z: fromW.z, floorId: vp.fromFloor },
        to: { x: toW.x, z: toW.z, floorId: vp.toFloor },
        bidirectional: vp.bidirectional,
        traversalCost: vp.traversalCost,
        openShaft: vp.openShaft,
      });
    }
  }
  hff.buildPortalGraph();
  return hff;
}
