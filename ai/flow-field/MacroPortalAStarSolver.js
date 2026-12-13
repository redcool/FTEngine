// MacroPortalAStarSolver.js — 2.5D 宏观扇区门洞图 A* 求解与目标路由缓存纯计算单元（SPEC-ENG-KISS-001）。

import {
  EDGE_EAST,
  EDGE_SOUTH,
  FastMinHeap,
  cellIndex,
  gridToWorldCenterInto,
  resolveFloorId,
  sectorIdOf,
} from './FlowFieldGridMath.js';

export function createMacroAStarScratch() {
  return {
    macroHeap: new FastMinHeap(512),
    macroGScore: new Float32Array(1024),
    macroVisitedStamp: new Uint32Array(1024),
    macroParent: new Int32Array(1024),
    macroStamp: 1,
    lastMacroAStarMs: 0,
    routeCache: null,
    _worldCenterScratch: { x: 0, y: 0, z: 0, floorId: 0 },
  };
}

function ensureMacroScratch(scratch, size) {
  if (scratch.macroGScore.length >= size) return;
  let next = scratch.macroGScore.length;
  while (next < size) next *= 2;
  scratch.macroGScore = new Float32Array(next);
  scratch.macroVisitedStamp = new Uint32Array(next);
  scratch.macroParent = new Int32Array(next);
}

function nextMacroStamp(scratch) {
  scratch.macroStamp = (scratch.macroStamp + 1) >>> 0;
  if (scratch.macroStamp === 0) {
    scratch.macroVisitedStamp.fill(0);
    scratch.macroStamp = 1;
  }
  return scratch.macroStamp;
}

/**
 * 在轻量 2.5D SectorPortalGraph 上执行极速 A*（支持多层与跨楼梯 VerticalPortal）。
 */
export function solveMacroPortalAStar(grid, graph, scratch, startWorldPos, goalWorldPos) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const startFloor = resolveFloorId(grid, startWorldPos);
  const goalFloor = resolveFloorId(grid, goalWorldPos);
  const sc = grid.sectorCells;

  const rawStartGx = Math.floor((startWorldPos.x - grid.originX) * grid.invCellSize);
  const rawStartGz = Math.floor((startWorldPos.z - grid.originZ) * grid.invCellSize);
  const rawGoalGx = Math.floor((goalWorldPos.x - grid.originX) * grid.invCellSize);
  const rawGoalGz = Math.floor((goalWorldPos.z - grid.originZ) * grid.invCellSize);

  const sx0 = Math.max(0, Math.min(grid.sectorCols - 1, Math.floor(rawStartGx / sc)));
  const sz0 = Math.max(0, Math.min(grid.sectorRows - 1, Math.floor(rawStartGz / sc)));
  const sx1 = Math.max(0, Math.min(grid.sectorCols - 1, Math.floor(rawGoalGx / sc)));
  const sz1 = Math.max(0, Math.min(grid.sectorRows - 1, Math.floor(rawGoalGz / sc)));
  const startSector = sectorIdOf(grid, sx0, sz0, startFloor);
  const goalSector = sectorIdOf(grid, sx1, sz1, goalFloor);

  const startGx = Math.max(0, Math.min(grid.totalCols - 1, rawStartGx));
  const startGz = Math.max(0, Math.min(grid.totalRows - 1, rawStartGz));
  const goalGx = Math.max(0, Math.min(grid.totalCols - 1, rawGoalGx));
  const goalGz = Math.max(0, Math.min(grid.totalRows - 1, rawGoalGz));
  const startSubRegion = graph.sectorSubRegionIds[cellIndex(grid, startGx, startGz, startFloor)];
  const goalSubRegion = graph.sectorSubRegionIds[cellIndex(grid, goalGx, goalGz, goalFloor)];

  if (startSector === goalSector && startSubRegion > 0 && startSubRegion === goalSubRegion) {
    scratch.lastMacroAStarMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    return {
      found: true,
      sameSector: true,
      portalIds: [],
      sectorIds: [startSector],
      floorIds: [startFloor],
      usedVerticalPortals: [],
      elapsedMs: scratch.lastMacroAStarMs,
    };
  }

  const startPortals = graph.sectorPortals[startSector];
  const goalPortals = graph.sectorPortals[goalSector];
  if (startPortals.length === 0 || goalPortals.length === 0) {
    scratch.lastMacroAStarMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    return {
      found: false,
      sameSector: false,
      portalIds: [],
      sectorIds: [],
      floorIds: [],
      usedVerticalPortals: [],
      elapsedMs: scratch.lastMacroAStarMs,
    };
  }

  const portalNodes = graph.portalNodes;
  ensureMacroScratch(scratch, portalNodes.length + 2);
  const stamp = nextMacroStamp(scratch);
  const { macroHeap, macroGScore, macroVisitedStamp, macroParent } = scratch;
  macroHeap.clear();

  for (let i = 0; i < startPortals.length; i += 1) {
    const pid = startPortals[i];
    const p = portalNodes[pid];
    if (!p) continue;
    if (startSubRegion > 0 && p.subRegionId !== startSubRegion) continue;
    const gCost = Math.hypot(p.midGlobalX - startGx, p.midGlobalZ - startGz);
    const hCost = Math.hypot(p.midGlobalX - goalGx, p.midGlobalZ - goalGz) + Math.abs(p.floorId - goalFloor) * 2.0;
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
    const peerId = cur.peerPortalId;
    if (peerId >= 0) {
      const peer = portalNodes[peerId];
      if (peer) {
        const nextG = curG + (cur.isVertical ? cur.traversalCost : 1.0);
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

  scratch.lastMacroAStarMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  if (bestGoalPid < 0) {
    return {
      found: false,
      sameSector: false,
      portalIds: [],
      sectorIds: [],
      floorIds: [],
      usedVerticalPortals: [],
      elapsedMs: scratch.lastMacroAStarMs,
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
    if (sectorIds.length === 0 || sectorIds[sectorIds.length - 1] !== node.sectorId) sectorIds.push(node.sectorId);
    if (floorIds.length === 0 || floorIds[floorIds.length - 1] !== node.floorId) floorIds.push(node.floorId);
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
    elapsedMs: scratch.lastMacroAStarMs,
  };
}

/**
 * 获取活跃 (扇区, 连通子区) 通往目标点的出口 Portal（自动复用同目标路由缓存）。
 */
export function resolveSectorExitPortal(
  grid,
  graph,
  scratch,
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
    !scratch.routeCache ||
    scratch.routeCache.graphVersion !== graph.graphVersion ||
    scratch.routeCache.goalRegionKey !== goalRegionKey
  ) {
    scratch.routeCache = {
      graphVersion: graph.graphVersion,
      goalRegionKey,
      targetSectorId: goalSectorId,
      goalLocalX,
      goalLocalZ,
      sectorExitPortal: new Map(),
    };
  }

  const agentRegionKey = agentSectorId * 256 + agentSubRegion;
  const cached = scratch.routeCache.sectorExitPortal.get(agentRegionKey);
  if (cached !== undefined) return cached;

  const path = solveMacroPortalAStar(grid, graph, scratch, agentWorldPos, targetWorldPos);
  if (!path.found || path.portalIds.length === 0) {
    scratch.routeCache.sectorExitPortal.set(agentRegionKey, -2);
    return -2;
  }

  for (let i = 0; i < path.portalIds.length; i += 1) {
    const pid = path.portalIds[i];
    const node = graph.portalNodes[pid];
    if (!node) continue;
    if (i + 1 < path.portalIds.length && path.portalIds[i + 1] === node.peerPortalId) {
      const rk = node.sectorId * 256 + (node.subRegionId || 0);
      if (!scratch.routeCache.sectorExitPortal.has(rk)) {
        scratch.routeCache.sectorExitPortal.set(rk, pid);
      }
    }
  }

  const resolved = scratch.routeCache.sectorExitPortal.get(agentRegionKey);
  if (resolved !== undefined) return resolved;
  scratch.routeCache.sectorExitPortal.set(agentRegionKey, path.portalIds[0]);
  return path.portalIds[0];
}

export function collectActivePortalSummaries(grid, graph, worldCenterScratch) {
  const list = [];
  for (let i = 0; i < graph.portalNodes.length; i += 1) {
    const p = graph.portalNodes[i];
    if (!p) continue;
    if (p.edgeDir === EDGE_EAST || p.edgeDir === EDGE_SOUTH || p.isVertical) {
      const w = gridToWorldCenterInto(grid, p.midGlobalX, p.midGlobalZ, p.floorId, worldCenterScratch);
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
