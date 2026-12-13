// HierarchicalFlowField.js — 大世界 2.5D 层次化群体流场寻路主调度器（FTEngine v0.2.6.0 · SPEC-ENG-KISS-001 拆解重构）。
// 正交核心子单元（均位于 ai/flow-field/）：
//   - FlowFieldGridMath.js：常量、零 GC FastMinHeap、2.5D 坐标换算与跨层隔板视线检测；
//   - SectorPortalGraphBuilder.js：宏观扇区边界门洞提取、VerticalPortal 与脏扇区增量刷新；
//   - MacroPortalAStarSolver.js：2.5D 宏观门洞图 A* 与同目标路由缓存；
//   - LocalSectorFlowSolver.js：活跃扇区按需局部 FlowField LRU 缓冲池、方向采样与群体推进。

import {
  FastMinHeap,
  HFF_CELL_BLOCKED,
  HFF_CELL_WALKABLE_DEFAULT,
  HFF_MAGIC,
  HFF_VERSION,
  cellIndex,
  clampFloorId,
  decodeSectorIdInto,
  gridToWorldCenterInto,
  inGridBounds,
  isCellWalkable,
  resolveFloorId,
  sanitizeFinite,
  sectorIdOf,
  traceMultiFloorLineOfSight,
  worldToGridInto,
} from './flow-field/FlowFieldGridMath.js';
import {
  createPortalGraphState,
  flushDirtySectorGraph,
  markSectorAndBorderNeighborsDirty,
  rebuildFullPortalGraph,
} from './flow-field/SectorPortalGraphBuilder.js';
import {
  collectActivePortalSummaries,
  createMacroAStarScratch,
  solveMacroPortalAStar,
} from './flow-field/MacroPortalAStarSolver.js';
import {
  clearLocalFlowLru,
  createLocalFlowLruPool,
  evictSectorFromLru,
  sampleLocalFlowDirection,
  stepFlowCrowd,
} from './flow-field/LocalSectorFlowSolver.js';

export { HFF_MAGIC, HFF_VERSION, HFF_CELL_BLOCKED, HFF_CELL_WALKABLE_DEFAULT };

/**
 * 创建大世界层次化群体 FlowField 求解器（主流程调度器）。
 * 默认参数：32×32 扇区 × 每扇区 16×16 格 × 2.0m/格 = 1024m × 1024m。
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
  const originX = sanitizeFinite(options.originX, 0);
  const originY = sanitizeFinite(options.originY, 0);
  const originZ = sanitizeFinite(options.originZ, 0);

  const floorElevations = new Float64Array(floorCount);
  for (let f = 0; f < floorCount; f += 1) {
    floorElevations[f] =
      Array.isArray(options.floorElevations) && Number.isFinite(Number(options.floorElevations[f]))
        ? Number(options.floorElevations[f])
        : originY + f * floorHeightMeters;
  }

  const grid = {
    sectorCols,
    sectorRows,
    sectorCells,
    cellSizeMeters,
    invCellSize: 1 / cellSizeMeters,
    floorCount,
    floorHeightMeters,
    floorElevations,
    maxPortalRunLength,
    totalCols,
    totalRows,
    cellsPerFloor,
    sectorsPerFloor,
    totalSectors,
    cellsPerSector,
    originX,
    originY,
    originZ,
  };

  const totalCellsAllFloors = cellsPerFloor * floorCount;
  const costField =
    options.costField instanceof Uint8Array && options.costField.length === totalCellsAllFloors
      ? options.costField
      : new Uint8Array(totalCellsAllFloors).fill(HFF_CELL_WALKABLE_DEFAULT);

  const verticalPortalSpecs = new Map();
  const openShaftCells = new Set();
  let autoVerticalPortalSeq = 0;

  const graph = createPortalGraphState(totalSectors, totalCellsAllFloors, cellsPerSector);
  const macroScratch = createMacroAStarScratch();
  const lruPool = createLocalFlowLruPool(cellsPerSector, maxCachedSectors);
  const localDist = new Uint32Array(cellsPerSector);
  const localHeap = new FastMinHeap(cellsPerSector * 2);
  const gridScratchA = { gx: 0, gz: 0, floorId: 0 };
  const gridScratchB = { gx: 0, gz: 0, floorId: 0 };

  function setCellCost(gx, gz, cost, floorId = 0) {
    const f = clampFloorId(grid, floorId);
    if (!inGridBounds(grid, gx, gz, f)) return false;
    const clamped = Math.min(255, Math.max(1, Math.round(cost)));
    const idx = cellIndex(grid, gx, gz, f);
    if (costField[idx] === clamped) return true;
    costField[idx] = clamped;
    if (graph.graphBuilt) markSectorAndBorderNeighborsDirty(grid, graph, gx, gz, f);
    return true;
  }

  function getCellCost(gx, gz, floorId = 0) {
    const f = clampFloorId(grid, floorId);
    return inGridBounds(grid, gx, gz, f) ? costField[cellIndex(grid, gx, gz, f)] : HFF_CELL_BLOCKED;
  }

  function fillFloorCost(floorId, cost = HFF_CELL_BLOCKED) {
    const f = clampFloorId(grid, floorId);
    const clamped = Math.min(255, Math.max(1, Math.round(cost)));
    costField.fill(clamped, f * cellsPerFloor, (f + 1) * cellsPerFloor);
    if (graph.graphBuilt) {
      for (let sz = 0; sz < sectorRows; sz += 1) {
        for (let sx = 0; sx < sectorCols; sx += 1) {
          graph.dirtySectors.add(sectorIdOf(grid, sx, sz, f));
        }
      }
    }
    return cellsPerFloor;
  }

  function setRectCostWorld(minX, maxX, minZ, maxZ, cost = HFF_CELL_BLOCKED, floorId = 0) {
    const f = clampFloorId(grid, floorId);
    worldToGridInto(grid, Math.min(minX, maxX), Math.min(minZ, maxZ), f, gridScratchA);
    worldToGridInto(grid, Math.max(minX, maxX), Math.max(minZ, maxZ), f, gridScratchB);
    const x0 = Math.max(0, gridScratchA.gx);
    const x1 = Math.min(totalCols - 1, gridScratchB.gx);
    const z0 = Math.max(0, gridScratchA.gz);
    const z1 = Math.min(totalRows - 1, gridScratchB.gz);
    let count = 0;
    for (let z = z0; z <= z1; z += 1) {
      for (let x = x0; x <= x1; x += 1) {
        setCellCost(x, z, cost, f);
        count += 1;
      }
    }
    return count;
  }

  function setFloorOpeningWorld(floorId, minX, maxX, minZ, maxZ, isOpen = true) {
    const f = clampFloorId(grid, floorId);
    worldToGridInto(grid, Math.min(minX, maxX), Math.min(minZ, maxZ), f, gridScratchA);
    worldToGridInto(grid, Math.max(minX, maxX), Math.max(minZ, maxZ), f, gridScratchB);
    const x0 = Math.max(0, gridScratchA.gx);
    const x1 = Math.min(totalCols - 1, gridScratchB.gx);
    const z0 = Math.max(0, gridScratchA.gz);
    const z1 = Math.min(totalRows - 1, gridScratchB.gz);
    let count = 0;
    for (let z = z0; z <= z1; z += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const key = cellIndex(grid, x, z, f);
        if (isOpen) openShaftCells.add(key);
        else openShaftCells.delete(key);
        count += 1;
      }
    }
    return count;
  }

  function registerVerticalPortal(spec) {
    if (!spec || !spec.from || !spec.to) {
      throw new Error('registerVerticalPortal 需要提供有效的 from 与 to 坐标及 floorId');
    }
    const id = spec.id ? String(spec.id) : `vp_${++autoVerticalPortalSeq}`;
    const fromFloor = clampFloorId(grid, spec.from.floorId);
    const toFloor = clampFloorId(grid, spec.to.floorId);
    worldToGridInto(grid, sanitizeFinite(spec.from.x, 0), sanitizeFinite(spec.from.z, 0), fromFloor, gridScratchA);
    worldToGridInto(grid, sanitizeFinite(spec.to.x, 0), sanitizeFinite(spec.to.z, 0), toFloor, gridScratchB);
    const entry = {
      id,
      type: spec.type || 'stairs',
      fromGx: Math.max(0, Math.min(totalCols - 1, gridScratchA.gx)),
      fromGz: Math.max(0, Math.min(totalRows - 1, gridScratchA.gz)),
      fromFloor,
      toGx: Math.max(0, Math.min(totalCols - 1, gridScratchB.gx)),
      toGz: Math.max(0, Math.min(totalRows - 1, gridScratchB.gz)),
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
        openShaftCells.add(cellIndex(grid, entry.fromGx, entry.fromGz, f));
        openShaftCells.add(cellIndex(grid, entry.toGx, entry.toGz, f));
      }
    }
    if (graph.graphBuilt) {
      graph.dirtySectors.add(sectorIdOf(grid, Math.floor(entry.fromGx / sectorCells), Math.floor(entry.fromGz / sectorCells), fromFloor));
      graph.dirtySectors.add(sectorIdOf(grid, Math.floor(entry.toGx / sectorCells), Math.floor(entry.toGz / sectorCells), toFloor));
    }
    return entry;
  }

  function removeVerticalPortal(id) {
    const existing = verticalPortalSpecs.get(String(id));
    if (!existing) return false;
    verticalPortalSpecs.delete(String(id));
    if (graph.graphBuilt) {
      graph.dirtySectors.add(sectorIdOf(grid, Math.floor(existing.fromGx / sectorCells), Math.floor(existing.fromGz / sectorCells), existing.fromFloor));
      graph.dirtySectors.add(sectorIdOf(grid, Math.floor(existing.toGx / sectorCells), Math.floor(existing.toGz / sectorCells), existing.toFloor));
    }
    return true;
  }

  function buildPortalGraph() {
    rebuildFullPortalGraph(grid, costField, verticalPortalSpecs, graph, localDist, localHeap);
    macroScratch.routeCache = null;
    clearLocalFlowLru(lruPool);
    return getStats();
  }

  function flushDirtySectors() {
    const { rebuiltFull, affectedCount } = flushDirtySectorGraph(
      grid,
      costField,
      verticalPortalSpecs,
      graph,
      localDist,
      localHeap,
      (sId) => evictSectorFromLru(lruPool, sId)
    );
    if (rebuiltFull) {
      macroScratch.routeCache = null;
      clearLocalFlowLru(lruPool);
      return 0;
    }
    if (affectedCount > 0) macroScratch.routeCache = null;
    return affectedCount;
  }

  function findMacroPortalPath(startWorldPos, goalWorldPos) {
    flushDirtySectors();
    return solveMacroPortalAStar(grid, graph, macroScratch, startWorldPos, goalWorldPos);
  }

  function sampleDirection(worldPos, targetWorldPos, out = null) {
    flushDirtySectors();
    return sampleLocalFlowDirection(grid, costField, graph, macroScratch, lruPool, localHeap, worldPos, targetWorldPos, out);
  }

  function stepCrowd(agents, targetWorldPos, dt, stepOptions = {}, out = null) {
    flushDirtySectors();
    return stepFlowCrowd(grid, costField, graph, macroScratch, lruPool, localHeap, agents, targetWorldPos, dt, stepOptions, out);
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    grid.originX += sx;
    grid.originY += sy;
    grid.originZ += sz;
    if (sy !== 0) {
      for (let f = 0; f < floorCount; f += 1) floorElevations[f] += sy;
    }
  }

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
      originX: grid.originX,
      originY: grid.originY,
      originZ: grid.originZ,
      verticalPortals: Array.from(verticalPortalSpecs.values()).map((spec) => ({ ...spec })),
      openShaftCells: Array.from(openShaftCells),
      costFieldBuffer: outCostBuf,
      transferables: [outCostBuf],
    };
  }

  function getStats() {
    let activePortalCount = 0;
    let verticalPortalNodeCount = 0;
    for (let i = 0; i < graph.portalNodes.length; i += 1) {
      const p = graph.portalNodes[i];
      if (p) {
        activePortalCount += 1;
        if (p.isVertical) verticalPortalNodeCount += 1;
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
      graphVersion: graph.graphVersion,
      maxCachedSectors,
      cachedSectorCount: lruPool.lruCache.size,
      totalLocalFieldsComputed: lruPool.totalLocalFieldsComputed,
      cacheHits: lruPool.cacheHits,
      cacheMisses: lruPool.cacheMisses,
      lruEvictions: lruPool.lruEvictions,
      dynamicInvalidations: graph.dynamicInvalidations,
      lastMacroAStarMs: macroScratch.lastMacroAStarMs,
      lastActiveSectorsCount: lruPool.lastActiveSectorsCount,
      origin: { x: grid.originX, y: grid.originY, z: grid.originZ },
    };
  }

  function getCachedSectorIds() {
    const set = new Set();
    for (const entry of lruPool.lruCache.values()) set.add(entry.sectorId);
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
    getOrigin: () => ({ x: grid.originX, y: grid.originY, z: grid.originZ }),
    sectorIdOf: (sx, sz, floorId = 0) => sectorIdOf(grid, sx, sz, floorId),
    decodeSectorId: (sectorId) => decodeSectorIdInto(grid, sectorId, { sx: 0, sz: 0, floorId: 0 }),
    resolveFloorId: (posOrFloor) => resolveFloorId(grid, posOrFloor),
    worldToGrid: (wx, wz, floorId = 0) => worldToGridInto(grid, wx, wz, floorId, { gx: 0, gz: 0, floorId: 0 }),
    gridToWorldCenter: (gx, gz, floorId = 0) => gridToWorldCenterInto(grid, gx, gz, floorId, { x: 0, y: 0, z: 0, floorId: 0 }),
    inGridBounds: (gx, gz, floorId = 0) => inGridBounds(grid, gx, gz, floorId),
    setCellCost,
    getCellCost,
    isWalkable: (gx, gz, floorId = 0) => isCellWalkable(grid, costField, gx, gz, floorId),
    fillFloorCost,
    setRectCostWorld,
    setFloorWalkableRectWorld: (floorId, minX, maxX, minZ, maxZ, cost = HFF_CELL_WALKABLE_DEFAULT) =>
      setRectCostWorld(minX, maxX, minZ, maxZ, cost, floorId),
    setFloorOpeningWorld,
    registerVerticalPortal,
    removeVerticalPortal,
    buildPortalGraph,
    flushDirtySectors,
    findMacroPortalPath,
    sampleDirection,
    stepCrowd,
    hasMultiFloorLineOfSight: (fromPos, toPos, losOpts) =>
      traceMultiFloorLineOfSight(grid, costField, openShaftCells, fromPos, toPos, losOpts),
    applyOriginShift,
    serialize,
    getStats,
    getActivePortalSummaries: () => {
      flushDirtySectors();
      return collectActivePortalSummaries(grid, graph, macroScratch._worldCenterScratch);
    },
    getCachedSectorIds,
  };
}

/**
 * 从 serialize() 纯数据契约零拷贝还原 HierarchicalFlowField 实例（供 Worker 线程重建）。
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
