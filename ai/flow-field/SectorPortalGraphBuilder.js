// SectorPortalGraphBuilder.js — 宏观 2.5D 扇区门洞图构建与脏扇区增量刷新纯计算单元（SPEC-ENG-KISS-001）。

import {
  DIR8_X,
  DIR8_Z,
  EDGE_EAST,
  EDGE_NORTH,
  EDGE_SOUTH,
  EDGE_VERTICAL,
  EDGE_WEST,
  HFF_CELL_BLOCKED,
  INF_COST,
  cellIndex,
  decodeSectorIdInto,
  isCellWalkable,
  sectorIdOf,
} from './FlowFieldGridMath.js';

export function createPortalGraphState(totalSectors, totalCellsAllFloors, cellsPerSector) {
  return {
    portalNodes: [],
    freePortalIds: [],
    sectorPortals: Array.from({ length: totalSectors }, () => []),
    sectorSubRegionIds: new Uint8Array(totalCellsAllFloors),
    localQueue: new Int16Array(cellsPerSector),
    dirtySectors: new Set(),
    graphBuilt: false,
    graphVersion: 0,
    dynamicInvalidations: 0,
    _sectorDecodeScratch: { sx: 0, sz: 0, floorId: 0 },
  };
}

function allocPortalNode(graph, data) {
  const id = graph.freePortalIds.length > 0 ? graph.freePortalIds.pop() : graph.portalNodes.length;
  const node = { id, ...data, intraEdges: [] };
  graph.portalNodes[id] = node;
  return node;
}

function releasePortalNode(graph, id) {
  if (graph.portalNodes[id]) {
    graph.portalNodes[id] = null;
    graph.freePortalIds.push(id);
  }
}

function removeBorderPortalsBetween(graph, sectorIdA, edgeA, sectorIdB, edgeB) {
  const listA = graph.sectorPortals[sectorIdA];
  for (let i = listA.length - 1; i >= 0; i -= 1) {
    const pid = listA[i];
    const p = graph.portalNodes[pid];
    if (p && p.edgeDir === edgeA) {
      listA.splice(i, 1);
      releasePortalNode(graph, pid);
    }
  }
  const listB = graph.sectorPortals[sectorIdB];
  for (let i = listB.length - 1; i >= 0; i -= 1) {
    const pid = listB[i];
    const p = graph.portalNodes[pid];
    if (p && p.edgeDir === edgeB) {
      listB.splice(i, 1);
      releasePortalNode(graph, pid);
    }
  }
}

export function markSectorAndBorderNeighborsDirty(grid, graph, gx, gz, floorId = 0) {
  const sx = Math.floor(gx / grid.sectorCells);
  const sz = Math.floor(gz / grid.sectorCells);
  const lx = gx - sx * grid.sectorCells;
  const lz = gz - sz * grid.sectorCells;
  if (sx < 0 || sx >= grid.sectorCols || sz < 0 || sz >= grid.sectorRows) return;

  graph.dirtySectors.add(sectorIdOf(grid, sx, sz, floorId));
  if (lx === 0 && sx > 0) graph.dirtySectors.add(sectorIdOf(grid, sx - 1, sz, floorId));
  if (lx === grid.sectorCells - 1 && sx + 1 < grid.sectorCols) {
    graph.dirtySectors.add(sectorIdOf(grid, sx + 1, sz, floorId));
  }
  if (lz === 0 && sz > 0) graph.dirtySectors.add(sectorIdOf(grid, sx, sz - 1, floorId));
  if (lz === grid.sectorCells - 1 && sz + 1 < grid.sectorRows) {
    graph.dirtySectors.add(sectorIdOf(grid, sx, sz + 1, floorId));
  }
}

/**
 * 扫描同层相邻扇区共享边（East-West 或 South-North），提取连续可通行门洞对。
 */
export function buildSharedBorderPortals(grid, costField, graph, sxA, szA, edgeDir, floorId = 0) {
  const isEast = edgeDir === EDGE_EAST;
  const sxB = isEast ? sxA + 1 : sxA;
  const szB = isEast ? szA : szA + 1;
  if (sxB >= grid.sectorCols || szB >= grid.sectorRows) return;

  const sIdA = sectorIdOf(grid, sxA, szA, floorId);
  const sIdB = sectorIdOf(grid, sxB, szB, floorId);
  const oppEdge = isEast ? EDGE_WEST : EDGE_NORTH;

  removeBorderPortalsBetween(graph, sIdA, edgeDir, sIdB, oppEdge);

  const sc = grid.sectorCells;
  let runStart = -1;
  const emitRun = (startOff, endOff) => {
    for (let segStart = startOff; segStart <= endOff; segStart += grid.maxPortalRunLength) {
      const segEnd = Math.min(endOff, segStart + grid.maxPortalRunLength - 1);
      const midOff = (segStart + segEnd) >> 1;
      const localXA = isEast ? sc - 1 : midOff;
      const localZA = isEast ? midOff : sc - 1;
      const localXB = isEast ? 0 : midOff;
      const localZB = isEast ? midOff : 0;

      const nodeA = allocPortalNode(graph, {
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
        midGlobalX: sxA * sc + localXA,
        midGlobalZ: szA * sc + localZA,
      });

      const nodeB = allocPortalNode(graph, {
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
        midGlobalX: sxB * sc + localXB,
        midGlobalZ: szB * sc + localZB,
      });
      nodeA.peerPortalId = nodeB.id;
      graph.sectorPortals[sIdA].push(nodeA.id);
      graph.sectorPortals[sIdB].push(nodeB.id);
    }
  };

  for (let off = 0; off < sc; off += 1) {
    const gxA = sxA * sc + (isEast ? sc - 1 : off);
    const gzA = szA * sc + (isEast ? off : sc - 1);
    const gxB = sxB * sc + (isEast ? 0 : off);
    const gzB = szB * sc + (isEast ? off : 0);

    const passable =
      costField[cellIndex(grid, gxA, gzA, floorId)] < HFF_CELL_BLOCKED &&
      costField[cellIndex(grid, gxB, gzB, floorId)] < HFF_CELL_BLOCKED;

    if (passable) {
      if (runStart < 0) runStart = off;
    } else if (runStart >= 0) {
      emitRun(runStart, off - 1);
      runStart = -1;
    }
  }
  if (runStart >= 0) emitRun(runStart, sc - 1);
}

/**
 * 物化全部跨层 VerticalPortal 节点（双向楼梯/斜坡或单向跳落口）。
 */
export function rebuildVerticalPortalNodes(grid, costField, verticalPortalSpecs, graph) {
  for (let s = 0; s < grid.totalSectors; s += 1) {
    const list = graph.sectorPortals[s];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const pid = list[i];
      const p = graph.portalNodes[pid];
      if (p && p.isVertical) {
        list.splice(i, 1);
        releasePortalNode(graph, pid);
      }
    }
  }

  const touchedSectors = new Set();
  const sc = grid.sectorCells;
  for (const spec of verticalPortalSpecs.values()) {
    if (
      !isCellWalkable(grid, costField, spec.fromGx, spec.fromGz, spec.fromFloor) ||
      !isCellWalkable(grid, costField, spec.toGx, spec.toGz, spec.toFloor)
    ) {
      continue;
    }
    const fromSx = Math.floor(spec.fromGx / sc);
    const fromSz = Math.floor(spec.fromGz / sc);
    const toSx = Math.floor(spec.toGx / sc);
    const toSz = Math.floor(spec.toGz / sc);
    const fromSectorId = sectorIdOf(grid, fromSx, fromSz, spec.fromFloor);
    const toSectorId = sectorIdOf(grid, toSx, toSz, spec.toFloor);

    const nodeFrom = allocPortalNode(graph, {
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
      midLocalX: spec.fromGx - fromSx * sc,
      midLocalZ: spec.fromGz - fromSz * sc,
      midGlobalX: spec.fromGx,
      midGlobalZ: spec.fromGz,
    });

    const nodeTo = allocPortalNode(graph, {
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
      midLocalX: spec.toGx - toSx * sc,
      midLocalZ: spec.toGz - toSz * sc,
      midGlobalX: spec.toGx,
      midGlobalZ: spec.toGz,
    });
    nodeFrom.peerPortalId = nodeTo.id;

    graph.sectorPortals[fromSectorId].push(nodeFrom.id);
    graph.sectorPortals[toSectorId].push(nodeTo.id);
    touchedSectors.add(fromSectorId);
    touchedSectors.add(toSectorId);
  }
  return touchedSectors;
}

/**
 * 在单个 (sx, floorId, sz) 扇区内标注连通子区并计算各门洞间局部 Dijkstra 代价。
 */
export function rebuildIntraSectorEdges(grid, costField, graph, sectorId, localDist, localHeap) {
  const { sx, sz, floorId } = decodeSectorIdInto(grid, sectorId, graph._sectorDecodeScratch);
  const sc = grid.sectorCells;
  const baseGx = sx * sc;
  const baseGz = sz * sc;
  const floorCellOffset = floorId * grid.cellsPerFloor;
  const subRegionIds = graph.sectorSubRegionIds;
  const localQueue = graph.localQueue;

  for (let lz = 0; lz < sc; lz += 1) {
    const rowOff = floorCellOffset + (baseGz + lz) * grid.totalCols + baseGx;
    for (let lx = 0; lx < sc; lx += 1) {
      subRegionIds[rowOff + lx] = 0;
    }
  }

  let nextSubRegion = 1;
  for (let lz = 0; lz < sc; lz += 1) {
    for (let lx = 0; lx < sc; lx += 1) {
      const gIdx = floorCellOffset + (baseGz + lz) * grid.totalCols + (baseGx + lx);
      if (costField[gIdx] >= HFF_CELL_BLOCKED || subRegionIds[gIdx] !== 0) continue;
      const regId = Math.min(255, nextSubRegion);
      nextSubRegion += 1;
      let qHead = 0;
      let qTail = 0;
      subRegionIds[gIdx] = regId;
      localQueue[qTail++] = lz * sc + lx;
      while (qHead < qTail) {
        const cur = localQueue[qHead++];
        const cx = cur % sc;
        const cz = Math.floor(cur / sc);
        for (let d = 0; d < 4; d += 1) {
          const nx = cx + DIR8_X[d];
          const nz = cz + DIR8_Z[d];
          if (nx < 0 || nx >= sc || nz < 0 || nz >= sc) continue;
          const ngIdx = floorCellOffset + (baseGz + nz) * grid.totalCols + (baseGx + nx);
          if (costField[ngIdx] >= HFF_CELL_BLOCKED || subRegionIds[ngIdx] !== 0) continue;
          subRegionIds[ngIdx] = regId;
          localQueue[qTail++] = nz * sc + nx;
        }
      }
    }
  }

  const pIds = graph.sectorPortals[sectorId];
  const pCount = pIds.length;
  for (let i = 0; i < pCount; i += 1) {
    const node = graph.portalNodes[pIds[i]];
    if (node) {
      node.intraEdges.length = 0;
      node.subRegionId = subRegionIds[cellIndex(grid, node.midGlobalX, node.midGlobalZ, floorId)];
    }
  }
  if (pCount <= 1) return;

  for (let i = 0; i < pCount; i += 1) {
    const src = graph.portalNodes[pIds[i]];
    if (!src) continue;
    localDist.fill(INF_COST);
    localHeap.clear();

    const startIdx = src.midLocalZ * sc + src.midLocalX;
    localDist[startIdx] = 0;
    localHeap.push(startIdx, 0);

    while (localHeap.size > 0) {
      const cur = localHeap.pop();
      const curD = localDist[cur];
      const lx = cur % sc;
      const lz = Math.floor(cur / sc);

      for (let d = 0; d < 4; d += 1) {
        const nx = lx + DIR8_X[d];
        const nz = lz + DIR8_Z[d];
        if (nx < 0 || nx >= sc || nz < 0 || nz >= sc) continue;
        const c = costField[cellIndex(grid, baseGx + nx, baseGz + nz, floorId)];
        if (c >= HFF_CELL_BLOCKED) continue;
        const nIdx = nz * sc + nx;
        const nextD = curD + c;
        if (nextD < localDist[nIdx]) {
          localDist[nIdx] = nextD;
          localHeap.push(nIdx, nextD);
        }
      }
    }

    for (let j = 0; j < pCount; j += 1) {
      if (i === j) continue;
      const dst = graph.portalNodes[pIds[j]];
      if (!dst) continue;
      const dIdx = dst.midLocalZ * sc + dst.midLocalX;
      if (localDist[dIdx] < INF_COST) {
        src.intraEdges.push({ to: dst.id, cost: localDist[dIdx] });
      }
    }
  }
}

export function rebuildFullPortalGraph(grid, costField, verticalPortalSpecs, graph, localDist, localHeap) {
  graph.portalNodes = [];
  graph.freePortalIds = [];
  for (let s = 0; s < grid.totalSectors; s += 1) {
    graph.sectorPortals[s].length = 0;
  }

  for (let f = 0; f < grid.floorCount; f += 1) {
    for (let sz = 0; sz < grid.sectorRows; sz += 1) {
      for (let sx = 0; sx < grid.sectorCols; sx += 1) {
        if (sx + 1 < grid.sectorCols) buildSharedBorderPortals(grid, costField, graph, sx, sz, EDGE_EAST, f);
        if (sz + 1 < grid.sectorRows) buildSharedBorderPortals(grid, costField, graph, sx, sz, EDGE_SOUTH, f);
      }
    }
  }

  if (verticalPortalSpecs.size > 0) {
    rebuildVerticalPortalNodes(grid, costField, verticalPortalSpecs, graph);
  }

  for (let s = 0; s < grid.totalSectors; s += 1) {
    rebuildIntraSectorEdges(grid, costField, graph, s, localDist, localHeap);
  }

  graph.dirtySectors.clear();
  graph.graphBuilt = true;
  graph.graphVersion += 1;
}

export function flushDirtySectorGraph(
  grid,
  costField,
  verticalPortalSpecs,
  graph,
  localDist,
  localHeap,
  onEvictSector
) {
  if (!graph.graphBuilt) {
    rebuildFullPortalGraph(grid, costField, verticalPortalSpecs, graph, localDist, localHeap);
    return { rebuiltFull: true, affectedCount: 0 };
  }
  if (graph.dirtySectors.size === 0) {
    return { rebuiltFull: false, affectedCount: 0 };
  }

  const affected = Array.from(graph.dirtySectors);
  graph.dirtySectors.clear();
  const borderDone = new Set();
  const dec = graph._sectorDecodeScratch;

  for (const sId of affected) {
    decodeSectorIdInto(grid, sId, dec);
    const { sx, sz, floorId } = dec;
    if (sx + 1 < grid.sectorCols) {
      const k = `E:${floorId}:${sx},${sz}`;
      if (!borderDone.has(k)) {
        borderDone.add(k);
        buildSharedBorderPortals(grid, costField, graph, sx, sz, EDGE_EAST, floorId);
      }
    }
    if (sx > 0) {
      const k = `E:${floorId}:${sx - 1},${sz}`;
      if (!borderDone.has(k)) {
        borderDone.add(k);
        buildSharedBorderPortals(grid, costField, graph, sx - 1, sz, EDGE_EAST, floorId);
      }
    }
    if (sz + 1 < grid.sectorRows) {
      const k = `S:${floorId}:${sx},${sz}`;
      if (!borderDone.has(k)) {
        borderDone.add(k);
        buildSharedBorderPortals(grid, costField, graph, sx, sz, EDGE_SOUTH, floorId);
      }
    }
    if (sz > 0) {
      const k = `S:${floorId}:${sx},${sz - 1}`;
      if (!borderDone.has(k)) {
        borderDone.add(k);
        buildSharedBorderPortals(grid, costField, graph, sx, sz - 1, EDGE_SOUTH, floorId);
      }
    }
  }

  const rebuildSet = new Set(affected);
  for (const sId of affected) {
    decodeSectorIdInto(grid, sId, dec);
    const { sx, sz, floorId } = dec;
    if (sx + 1 < grid.sectorCols) rebuildSet.add(sectorIdOf(grid, sx + 1, sz, floorId));
    if (sx > 0) rebuildSet.add(sectorIdOf(grid, sx - 1, sz, floorId));
    if (sz + 1 < grid.sectorRows) rebuildSet.add(sectorIdOf(grid, sx, sz + 1, floorId));
    if (sz > 0) rebuildSet.add(sectorIdOf(grid, sx, sz - 1, floorId));
  }

  if (verticalPortalSpecs.size > 0) {
    const vTouched = rebuildVerticalPortalNodes(grid, costField, verticalPortalSpecs, graph);
    for (const vsId of vTouched) rebuildSet.add(vsId);
  }

  for (const sId of rebuildSet) {
    rebuildIntraSectorEdges(grid, costField, graph, sId, localDist, localHeap);
    if (typeof onEvictSector === 'function') onEvictSector(sId);
  }

  graph.graphVersion += 1;
  graph.dynamicInvalidations += affected.length;
  return { rebuiltFull: false, affectedCount: affected.length };
}
