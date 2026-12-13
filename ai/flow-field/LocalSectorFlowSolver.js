// LocalSectorFlowSolver.js — 微观活跃扇区按需局部 FlowField LRU 缓冲池、方向采样与群体推进纯计算单元（SPEC-ENG-KISS-001）。

import {
  DIR8_STEP,
  DIR8_X,
  DIR8_Z,
  EDGE_DX,
  EDGE_DZ,
  EDGE_EAST,
  EDGE_SOUTH,
  EDGE_VERTICAL,
  EDGE_WEST,
  HFF_CELL_BLOCKED,
  INF_COST,
  cellIndex,
  decodeSectorIdInto,
  gridToWorldCenterInto,
  inGridBounds,
  isCellWalkable,
  resolveFloorId,
  sanitizeFinite,
  sectorIdOf,
} from './FlowFieldGridMath.js';
import { resolveSectorExitPortal } from './MacroPortalAStarSolver.js';

export function createLocalFlowLruPool(cellsPerSector, maxCachedSectors) {
  return {
    cellsPerSector,
    maxCachedSectors,
    lruCache: new Map(),
    bufferPool: [],
    totalLocalFieldsComputed: 0,
    cacheHits: 0,
    cacheMisses: 0,
    lruEvictions: 0,
    lastActiveSectorsCount: 0,
    lastStepComputedSectors: 0,
    _sectorDecodeScratch: { sx: 0, sz: 0, floorId: 0 },
    _entryWorldScratch: { x: 0, y: 0, z: 0, floorId: 0 },
    _exitWorldScratch: { x: 0, y: 0, z: 0, floorId: 0 },
    _activeSectorsScratch: new Set(),
    _frameSectorFieldScratch: new Map(),
  };
}

export function evictSectorFromLru(lruPool, sectorId) {
  for (const [key, entry] of lruPool.lruCache.entries()) {
    if (entry.sectorId === sectorId) {
      lruPool.lruCache.delete(key);
      lruPool.bufferPool.push(entry);
    }
  }
}

export function clearLocalFlowLru(lruPool) {
  for (const entry of lruPool.lruCache.values()) {
    lruPool.bufferPool.push(entry);
  }
  lruPool.lruCache.clear();
}

/**
 * 按需为活跃扇区获取或生成局部 FlowField（LRU 缓存 + 预分配 TypedArray 零 GC 复用）。
 */
export function getOrComputeLocalSectorFlowField(
  grid,
  costField,
  graph,
  lruPool,
  localHeap,
  sectorId,
  exitPortalId,
  goalLocalX,
  goalLocalZ
) {
  const sc = grid.sectorCells;
  const isGoalSector = exitPortalId < 0;
  const exitKey = isGoalSector ? 524288 + (goalLocalZ * sc + goalLocalX) : exitPortalId;
  const cacheKey = sectorId * 1048576 + exitKey;

  const hit = lruPool.lruCache.get(cacheKey);
  if (hit) {
    lruPool.lruCache.delete(cacheKey);
    lruPool.lruCache.set(cacheKey, hit);
    lruPool.cacheHits += 1;
    return hit;
  }

  lruPool.cacheMisses += 1;
  lruPool.totalLocalFieldsComputed += 1;
  lruPool.lastStepComputedSectors += 1;

  let entry;
  if (lruPool.lruCache.size >= lruPool.maxCachedSectors) {
    const oldestKey = lruPool.lruCache.keys().next().value;
    entry = lruPool.lruCache.get(oldestKey);
    lruPool.lruCache.delete(oldestKey);
    lruPool.lruEvictions += 1;
  } else if (lruPool.bufferPool.length > 0) {
    entry = lruPool.bufferPool.pop();
  } else {
    entry = {
      key: 0,
      sectorId: 0,
      exitKey: 0,
      exitVerticalPortalId: -1,
      integration: new Uint32Array(lruPool.cellsPerSector),
      dirX: new Float32Array(lruPool.cellsPerSector),
      dirZ: new Float32Array(lruPool.cellsPerSector),
    };
  }

  entry.key = cacheKey;
  entry.sectorId = sectorId;
  entry.exitKey = exitKey;
  entry.exitVerticalPortalId = -1;

  const { sx, sz, floorId } = decodeSectorIdInto(grid, sectorId, lruPool._sectorDecodeScratch);
  const baseGx = sx * sc;
  const baseGz = sz * sc;
  const { integration, dirX, dirZ } = entry;
  integration.fill(INF_COST);
  dirX.fill(0);
  dirZ.fill(0);
  localHeap.clear();

  let portalEdgeDir = -1;
  if (isGoalSector) {
    if (costField[cellIndex(grid, baseGx + goalLocalX, baseGz + goalLocalZ, floorId)] < HFF_CELL_BLOCKED) {
      const gIdx = goalLocalZ * sc + goalLocalX;
      integration[gIdx] = 0;
      localHeap.push(gIdx, 0);
    }
  } else {
    const portal = graph.portalNodes[exitPortalId];
    if (portal) {
      portalEdgeDir = portal.edgeDir;
      if (portal.isVertical || portalEdgeDir === EDGE_VERTICAL) {
        entry.exitVerticalPortalId = exitPortalId;
        const lx = portal.midLocalX;
        const lz = portal.midLocalZ;
        if (costField[cellIndex(grid, baseGx + lx, baseGz + lz, floorId)] < HFF_CELL_BLOCKED) {
          const pIdx = lz * sc + lx;
          integration[pIdx] = 0;
          localHeap.push(pIdx, 0);
        }
      } else {
        const isVerticalBorder = portalEdgeDir === EDGE_EAST || portalEdgeDir === EDGE_WEST;
        const fixedCoord = portalEdgeDir === EDGE_EAST || portalEdgeDir === EDGE_SOUTH ? sc - 1 : 0;
        for (let off = portal.startOffset; off <= portal.endOffset; off += 1) {
          const lx = isVerticalBorder ? fixedCoord : off;
          const lz = isVerticalBorder ? off : fixedCoord;
          if (costField[cellIndex(grid, baseGx + lx, baseGz + lz, floorId)] < HFF_CELL_BLOCKED) {
            const pIdx = lz * sc + lx;
            integration[pIdx] = 0;
            localHeap.push(pIdx, 0);
          }
        }
      }
    }
  }

  while (localHeap.size > 0) {
    const cur = localHeap.pop();
    const curVal = integration[cur];
    const lx = cur % sc;
    const lz = Math.floor(cur / sc);

    for (let d = 0; d < 8; d += 1) {
      const nx = lx + DIR8_X[d];
      const nz = lz + DIR8_Z[d];
      if (nx < 0 || nx >= sc || nz < 0 || nz >= sc) continue;
      const nCost = costField[cellIndex(grid, baseGx + nx, baseGz + nz, floorId)];
      if (nCost >= HFF_CELL_BLOCKED) continue;
      if (d >= 4) {
        if (
          costField[cellIndex(grid, baseGx + lx + DIR8_X[d], baseGz + lz, floorId)] >= HFF_CELL_BLOCKED ||
          costField[cellIndex(grid, baseGx + lx, baseGz + lz + DIR8_Z[d], floorId)] >= HFF_CELL_BLOCKED
        ) {
          continue;
        }
      }
      const nIdx = nz * sc + nx;
      const nextVal = curVal + nCost * DIR8_STEP[d];
      if (nextVal < integration[nIdx]) {
        integration[nIdx] = nextVal;
        localHeap.push(nIdx, nextVal);
      }
    }
  }

  for (let lz = 0; lz < sc; lz += 1) {
    for (let lx = 0; lx < sc; lx += 1) {
      const idx = lz * sc + lx;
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
        if (nx < 0 || nx >= sc || nz < 0 || nz >= sc) continue;
        if (d >= 4) {
          if (
            costField[cellIndex(grid, baseGx + lx + DIR8_X[d], baseGz + lz, floorId)] >= HFF_CELL_BLOCKED ||
            costField[cellIndex(grid, baseGx + lx, baseGz + lz + DIR8_Z[d], floorId)] >= HFF_CELL_BLOCKED
          ) {
            continue;
          }
        }
        const nVal = integration[nz * sc + nx];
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

  lruPool.lruCache.set(cacheKey, entry);
  return entry;
}

/**
 * 采样单个智能体流向向量（支持显式 out 槽位实现热路径零 GC）。
 */
export function sampleLocalFlowDirection(
  grid,
  costField,
  graph,
  macroScratch,
  lruPool,
  localHeap,
  worldPos,
  targetWorldPos,
  out = null
) {
  const result = out || { x: 0, z: 0, sectorId: -1, floorId: 0, reachable: false, nextVerticalPortal: null };
  const agentFloor = resolveFloorId(grid, worldPos);
  const goalFloor = resolveFloorId(grid, targetWorldPos);
  const agx = Math.floor((worldPos.x - grid.originX) * grid.invCellSize);
  const agz = Math.floor((worldPos.z - grid.originZ) * grid.invCellSize);

  result.x = 0;
  result.z = 0;
  result.sectorId = -1;
  result.floorId = agentFloor;
  result.reachable = false;
  result.nextVerticalPortal = null;
  if (!inGridBounds(grid, agx, agz, agentFloor)) return result;

  const sc = grid.sectorCells;
  const clampedGoalX = Math.max(0, Math.min(grid.totalCols - 1, Math.floor((targetWorldPos.x - grid.originX) * grid.invCellSize)));
  const clampedGoalZ = Math.max(0, Math.min(grid.totalRows - 1, Math.floor((targetWorldPos.z - grid.originZ) * grid.invCellSize)));

  const sx = Math.floor(agx / sc);
  const sz = Math.floor(agz / sc);
  const lx = agx - sx * sc;
  const lz = agz - sz * sc;
  const agentSectorId = sectorIdOf(grid, sx, sz, agentFloor);
  result.sectorId = agentSectorId;

  const gsx = Math.floor(clampedGoalX / sc);
  const gsz = Math.floor(clampedGoalZ / sc);
  const glx = clampedGoalX - gsx * sc;
  const glz = clampedGoalZ - gsz * sc;
  const goalSectorId = sectorIdOf(grid, gsx, gsz, goalFloor);

  const agentSubRegion = graph.sectorSubRegionIds[cellIndex(grid, agx, agz, agentFloor)];
  const goalSubRegion = graph.sectorSubRegionIds[cellIndex(grid, clampedGoalX, clampedGoalZ, goalFloor)];
  const exitPortalId = resolveSectorExitPortal(
    grid, graph, macroScratch, agentSectorId, agentSubRegion, worldPos, targetWorldPos, goalSectorId, goalSubRegion, glx, glz
  );
  if (exitPortalId === -2) return result;

  const localField = getOrComputeLocalSectorFlowField(
    grid, costField, graph, lruPool, localHeap, agentSectorId, exitPortalId, glx, glz
  );
  const lIdx = lz * sc + lx;
  if (localField.integration[lIdx] >= INF_COST) return result;

  let dx = localField.dirX[lIdx];
  let dz = localField.dirZ[lIdx];
  let nextVerticalPortal = null;

  if (localField.exitVerticalPortalId >= 0) {
    const vp = graph.portalNodes[localField.exitVerticalPortalId];
    const peer = vp && vp.peerPortalId >= 0 ? graph.portalNodes[vp.peerPortalId] : null;
    if (vp && peer) {
      const entryWorld = { ...gridToWorldCenterInto(grid, vp.midGlobalX, vp.midGlobalZ, vp.floorId, lruPool._entryWorldScratch) };
      const exitWorld = { ...gridToWorldCenterInto(grid, peer.midGlobalX, peer.midGlobalZ, peer.floorId, lruPool._exitWorldScratch) };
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
    const tx = targetWorldPos.x - worldPos.x;
    const tz = targetWorldPos.z - worldPos.z;
    const tLen = Math.hypot(tx, tz);
    if (tLen > 0.05) {
      dx = tx / tLen;
      dz = tz / tLen;
    }
  }

  result.x = dx;
  result.z = dz;
  result.reachable = true;
  result.nextVerticalPortal = nextVerticalPortal;
  return result;
}

/**
 * 批量推进数百群怪（复用预分配 Set/Map 零每帧容器分配）。
 */
export function stepFlowCrowd(
  grid,
  costField,
  graph,
  macroScratch,
  lruPool,
  localHeap,
  agents,
  targetWorldPos,
  dt,
  options = {},
  out = null
) {
  const safeDt = Math.max(0, Math.min(0.1, sanitizeFinite(dt, 1 / 60)));
  const defaultSpeed = Math.max(0.1, sanitizeFinite(options.speedMetersPerSec, 4.5));
  const stopRadius = Math.max(0.1, sanitizeFinite(options.stopRadiusMeters, 0.8));
  const stopRadiusSq = stopRadius * stopRadius;
  const sc = grid.sectorCells;

  lruPool.lastStepComputedSectors = 0;
  const activeSectorsThisStep = lruPool._activeSectorsScratch;
  activeSectorsThisStep.clear();
  const frameSectorFieldMap = lruPool._frameSectorFieldScratch;
  frameSectorFieldMap.clear();

  const goalFloor = resolveFloorId(grid, targetWorldPos);
  const clampedGoalX = Math.max(0, Math.min(grid.totalCols - 1, Math.floor((targetWorldPos.x - grid.originX) * grid.invCellSize)));
  const clampedGoalZ = Math.max(0, Math.min(grid.totalRows - 1, Math.floor((targetWorldPos.z - grid.originZ) * grid.invCellSize)));
  const gsx = Math.floor(clampedGoalX / sc);
  const gsz = Math.floor(clampedGoalZ / sc);
  const glx = clampedGoalX - gsx * sc;
  const glz = clampedGoalZ - gsz * sc;
  const goalSectorId = sectorIdOf(grid, gsx, gsz, goalFloor);
  const goalSubRegion = graph.sectorSubRegionIds[cellIndex(grid, clampedGoalX, clampedGoalZ, goalFloor)];

  let movedCount = 0;
  let wallBlockedCount = 0;
  let verticalTransitions = 0;

  for (let i = 0; i < agents.length; i += 1) {
    const a = agents[i];
    const agentFloor = resolveFloorId(grid, a);
    const toGoalX = targetWorldPos.x - a.x;
    const toGoalZ = targetWorldPos.z - a.z;
    if (agentFloor === goalFloor && toGoalX * toGoalX + toGoalZ * toGoalZ <= stopRadiusSq) {
      a.vx = 0;
      a.vz = 0;
      continue;
    }

    const gx = Math.floor((a.x - grid.originX) * grid.invCellSize);
    const gz = Math.floor((a.z - grid.originZ) * grid.invCellSize);
    if (gx < 0 || gx >= grid.totalCols || gz < 0 || gz >= grid.totalRows) continue;

    const sx = Math.floor(gx / sc);
    const sz = Math.floor(gz / sc);
    const agentSectorId = sectorIdOf(grid, sx, sz, agentFloor);
    const agentSubRegion = graph.sectorSubRegionIds[cellIndex(grid, gx, gz, agentFloor)];
    const frameRegionKey = agentSectorId * 256 + agentSubRegion;
    activeSectorsThisStep.add(agentSectorId);

    let localField = frameSectorFieldMap.get(frameRegionKey);
    if (localField === undefined) {
      const exitPortalId = resolveSectorExitPortal(
        grid, graph, macroScratch, agentSectorId, agentSubRegion, a, targetWorldPos, goalSectorId, goalSubRegion, glx, glz
      );
      localField =
        exitPortalId === -2
          ? null
          : getOrComputeLocalSectorFlowField(grid, costField, graph, lruPool, localHeap, agentSectorId, exitPortalId, glx, glz);
      frameSectorFieldMap.set(frameRegionKey, localField);
    }
    if (!localField) continue;

    const lIdx = (gz - sz * sc) * sc + (gx - sx * sc);
    if (localField.integration[lIdx] >= INF_COST) continue;

    const spd = a.speed > 0 ? a.speed : defaultSpeed;
    const stepDist = spd * safeDt;

    if (localField.exitVerticalPortalId >= 0) {
      const vp = graph.portalNodes[localField.exitVerticalPortalId];
      const peer = vp && vp.peerPortalId >= 0 ? graph.portalNodes[vp.peerPortalId] : null;
      if (vp && peer) {
        const entryCenter = gridToWorldCenterInto(grid, vp.midGlobalX, vp.midGlobalZ, vp.floorId, lruPool._entryWorldScratch);
        if (Math.hypot(entryCenter.x - a.x, entryCenter.z - a.z) <= Math.max(grid.cellSizeMeters * 0.75, stepDist * 1.25)) {
          const exitCenter = gridToWorldCenterInto(grid, peer.midGlobalX, peer.midGlobalZ, peer.floorId, lruPool._exitWorldScratch);
          a.x = exitCenter.x;
          a.z = exitCenter.z;
          a.floorId = peer.floorId;
          if ('y' in a || grid.floorCount > 1) a.y = grid.floorElevations[peer.floorId];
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
        const vp = graph.portalNodes[localField.exitVerticalPortalId];
        if (vp) {
          const entryCenter = gridToWorldCenterInto(grid, vp.midGlobalX, vp.midGlobalZ, vp.floorId, lruPool._entryWorldScratch);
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
    const nGx = Math.floor((nextX - grid.originX) * grid.invCellSize);
    const nGz = Math.floor((nextZ - grid.originZ) * grid.invCellSize);
    if (isCellWalkable(grid, costField, nGx, nGz, agentFloor)) {
      a.x = nextX;
      a.z = nextZ;
      a.vx = dirX * spd;
      a.vz = dirZ * spd;
      movedCount += 1;
    } else if (isCellWalkable(grid, costField, nGx, gz, agentFloor)) {
      a.x = nextX;
      a.vx = dirX * spd;
      a.vz = 0;
      movedCount += 1;
    } else if (isCellWalkable(grid, costField, gx, nGz, agentFloor)) {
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

  lruPool.lastActiveSectorsCount = activeSectorsThisStep.size;
  const summary = out || {
    movedCount: 0,
    wallBlockedCount: 0,
    verticalTransitions: 0,
    activeSectorsCount: 0,
    computedSectorsThisStep: 0,
    inactiveSectorsSkipped: 0,
  };
  summary.movedCount = movedCount;
  summary.wallBlockedCount = wallBlockedCount;
  summary.verticalTransitions = verticalTransitions;
  summary.activeSectorsCount = lruPool.lastActiveSectorsCount;
  summary.computedSectorsThisStep = lruPool.lastStepComputedSectors;
  summary.inactiveSectorsSkipped = grid.totalSectors - lruPool.lastActiveSectorsCount;
  return summary;
}
