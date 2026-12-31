// AiNavAndFlowFieldPanel.js — FTEditor v2.0 Stage 3：AI 2.5D 多层导航与群体流场可视化编辑器（开发态）。
// 职责：
//   1. 直连既有 ai-kit（HierarchicalFlowField 2.5D 多层寻路 + GridAStar + FlowFieldSolver）与 scene-spatial；
//   2. 按 floorId 切换/叠层高亮：可行走格、红障格、道路低代价绿格、浅水高代价黄格及跨层楼梯/跃落 VerticalPortal 箭头；
//   3. 输出 FlowField 向量箭头叠层 + A → B 活体 A* 折线，拖拽新增/移动障碍物后即时重算刷新；
//   4. 支持巡逻折线（Patrol Spline）与刷怪/领地体（Spawn Volume）可视化编辑并序列化入场景 JSON。

import {
  NAV_CELL_BLOCKED,
  createFlowFieldSolver,
  createHierarchicalFlowField,
  createNavigationGrid,
  findGridAStarPath,
} from '../ai/index.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

export const NAV_OVERLAY_CELL_KINDS = Object.freeze({
  WALKABLE: 'walkable',
  BLOCKED: 'blocked',
  ROAD: 'road',
  SHALLOW_WATER: 'shallow_water',
});

/**
 * 创建 AI 2.5D 导航与群体流场编辑器状态机（纯逻辑，支持 Node 单测与 3D 视口渲染）。
 */
export function createAiNavAndFlowFieldEditorState({
  gridWidth = 24,
  gridHeight = 24,
  cellSizeMeters = 1.0,
  originX = -12,
  originZ = -12,
  floorIds = [0, 1],
  floorHeights = { 0: 0, 1: 3.6 },
  sceneSpatialIndex = null,
} = {}) {
  const floors = new Map();
  const hff = createHierarchicalFlowField({
    worldWidthCells: gridWidth,
    worldHeightCells: gridHeight,
    sectorCells: Math.min(12, Math.max(4, Math.floor(gridWidth / 2))),
    cellSizeMeters,
    originX,
    originZ,
    floorIds,
  });

  for (const fid of floorIds) {
    const grid = createNavigationGrid({
      width: gridWidth,
      height: gridHeight,
      cellSizeMeters,
      originX,
      originZ,
    });
    const solver = createFlowFieldSolver(grid);
    floors.set(fid, {
      floorId: fid,
      elevationY: floorHeights[fid] ?? fid * 3.6,
      grid,
      solver,
      roadCells: new Set(),
      shallowWaterCells: new Set(),
    });
  }

  let activeFloorId = floorIds[0] ?? 0;
  let showAllFloors = false;
  let flowGoal = { x: 8, z: 8, floorId: activeFloorId };
  let testStart = { x: -8, z: -8, floorId: activeFloorId };
  let testEnd = { x: 8, z: 8, floorId: activeFloorId };
  let lastAStarResult = null;

  const verticalPortals = [];
  const dynamicObstacles = [];
  const patrolSplines = [];
  const spawnVolumes = [];

  function getFloorEntry(floorId = activeFloorId) {
    return floors.get(floorId) || floors.values().next().value;
  }

  function paintRoadRect(floorId, minX, maxX, minZ, maxZ) {
    const f = getFloorEntry(floorId);
    const g0 = f.grid.worldToGrid(Math.min(minX, maxX), Math.min(minZ, maxZ));
    const g1 = f.grid.worldToGrid(Math.max(minX, maxX), Math.max(minZ, maxZ));
    for (let gz = Math.max(0, g0.gz); gz <= Math.min(gridHeight - 1, g1.gz); gz += 1) {
      for (let gx = Math.max(0, g0.gx); gx <= Math.min(gridWidth - 1, g1.gx); gx += 1) {
        f.grid.setCellCost(gx, gz, 1);
        f.roadCells.add(`${gx},${gz}`);
        f.shallowWaterCells.delete(`${gx},${gz}`);
      }
    }
  }

  function paintShallowWaterRect(floorId, minX, maxX, minZ, maxZ, cost = 6) {
    const f = getFloorEntry(floorId);
    const g0 = f.grid.worldToGrid(Math.min(minX, maxX), Math.min(minZ, maxZ));
    const g1 = f.grid.worldToGrid(Math.max(minX, maxX), Math.max(minZ, maxZ));
    for (let gz = Math.max(0, g0.gz); gz <= Math.min(gridHeight - 1, g1.gz); gz += 1) {
      for (let gx = Math.max(0, g0.gx); gx <= Math.min(gridWidth - 1, g1.gx); gx += 1) {
        f.grid.setCellCost(gx, gz, cost);
        f.shallowWaterCells.add(`${gx},${gz}`);
        f.roadCells.delete(`${gx},${gz}`);
        if (typeof hff.setCellCost === 'function') {
          hff.setCellCost(gx, gz, cost, floorId);
        }
      }
    }
  }

  function addOrMoveObstacle({ id, floorId = activeFloorId, minX, maxX, minZ, maxZ }) {
    const obsId = String(id || `obs_${dynamicObstacles.length + 1}`);
    const existingIdx = dynamicObstacles.findIndex((o) => o.id === obsId);
    const record = { id: obsId, floorId, minX, maxX, minZ, maxZ };
    if (existingIdx >= 0) dynamicObstacles[existingIdx] = record;
    else dynamicObstacles.push(record);
    rebuildFloorCosts(floorId);
    recomputeAStarAndFlow();
    return record;
  }

  function rebuildFloorCosts(floorId = activeFloorId) {
    const f = getFloorEntry(floorId);
    f.grid.clearCosts(2);
    for (const key of f.roadCells) {
      const [gx, gz] = key.split(',').map(Number);
      f.grid.setCellCost(gx, gz, 1);
    }
    for (const key of f.shallowWaterCells) {
      const [gx, gz] = key.split(',').map(Number);
      f.grid.setCellCost(gx, gz, 6);
    }
    for (const obs of dynamicObstacles) {
      if (obs.floorId !== f.floorId) continue;
      f.grid.setRectCostWorld(obs.minX, obs.maxX, obs.minZ, obs.maxZ, NAV_CELL_BLOCKED);
      if (typeof hff.setRectCostWorld === 'function') {
        hff.setRectCostWorld(obs.minX, obs.maxX, obs.minZ, obs.maxZ, NAV_CELL_BLOCKED, f.floorId);
      }
    }
  }

  function registerVerticalPortal({
    id,
    fromFloorId = 0,
    toFloorId = 1,
    fromX = 0,
    fromZ = 0,
    toX = 0,
    toZ = 2,
    kind = 'stairs',
    bidirectional = true,
  }) {
    const portal = {
      id: String(id || `vportal_${verticalPortals.length + 1}`),
      fromFloorId,
      toFloorId,
      fromX,
      fromY: getFloorEntry(fromFloorId).elevationY,
      fromZ,
      toX,
      toY: getFloorEntry(toFloorId).elevationY,
      toZ,
      kind,
      bidirectional: Boolean(bidirectional),
    };
    verticalPortals.push(portal);
    if (typeof hff.registerVerticalPortal === 'function') {
      hff.registerVerticalPortal({
        id: portal.id,
        from: { x: fromX, z: fromZ, floorId: fromFloorId },
        to: { x: toX, z: toZ, floorId: toFloorId },
        bidirectional: portal.bidirectional,
        type: kind,
      });
    }
    return portal;
  }

  function setFloorOverlay(floorId, { showAll = false } = {}) {
    if (floors.has(Number(floorId))) {
      activeFloorId = Number(floorId);
    }
    showAllFloors = Boolean(showAll);
    return getOverlaySnapshot();
  }

  function setFlowGoal(x, z, floorId = activeFloorId) {
    flowGoal = { x: Number(x) || 0, z: Number(z) || 0, floorId };
    const f = getFloorEntry(floorId);
    f.solver.computeForTargets([{ x: flowGoal.x, z: flowGoal.z }]);
    return flowGoal;
  }

  function testAStarPath(start = testStart, end = testEnd) {
    const sFloor = start.floorId ?? activeFloorId;
    const eFloor = end.floorId ?? sFloor;
    testStart = { x: Number(start.x) || 0, z: Number(start.z) || 0, floorId: sFloor };
    testEnd = { x: Number(end.x) || 0, z: Number(end.z) || 0, floorId: eFloor };

    if (sFloor === eFloor) {
      const f = getFloorEntry(sFloor);
      const res = findGridAStarPath(f.grid, testStart, testEnd, { smooth: true });
      const points = (res.waypoints || res.path || []).map((pt) => ({
        x: pt.x,
        y: f.elevationY + 0.12,
        z: pt.z,
        floorId: sFloor,
      }));
      lastAStarResult = {
        found: Boolean(res.found),
        crossFloor: false,
        floorIds: [sFloor],
        waypoints: points,
        totalCost: res.totalCost ?? points.length,
        obstacleCount: dynamicObstacles.filter((o) => o.floorId === sFloor).length,
      };
      return lastAStarResult;
    }

    // 跨楼层 2.5D A*：经 VerticalPortal 拼接上下两段真 A*
    const portal = verticalPortals.find(
      (p) =>
        (p.fromFloorId === sFloor && p.toFloorId === eFloor) ||
        (p.bidirectional && p.fromFloorId === eFloor && p.toFloorId === sFloor)
    );
    if (!portal) {
      lastAStarResult = { found: false, crossFloor: true, floorIds: [sFloor, eFloor], waypoints: [] };
      return lastAStarResult;
    }
    const pEnter = portal.fromFloorId === sFloor
      ? { x: portal.fromX, z: portal.fromZ }
      : { x: portal.toX, z: portal.toZ };
    const pExit = portal.fromFloorId === sFloor
      ? { x: portal.toX, z: portal.toZ }
      : { x: portal.fromX, z: portal.fromZ };

    const leg1 = findGridAStarPath(getFloorEntry(sFloor).grid, testStart, pEnter, { smooth: true });
    const leg2 = findGridAStarPath(getFloorEntry(eFloor).grid, pExit, testEnd, { smooth: true });
    const pts1 = (leg1.waypoints || []).map((pt) => ({ x: pt.x, y: getFloorEntry(sFloor).elevationY + 0.12, z: pt.z, floorId: sFloor }));
    const pts2 = (leg2.waypoints || []).map((pt) => ({ x: pt.x, y: getFloorEntry(eFloor).elevationY + 0.12, z: pt.z, floorId: eFloor }));
    lastAStarResult = {
      found: Boolean(leg1.found && leg2.found),
      crossFloor: true,
      viaPortalId: portal.id,
      floorIds: [sFloor, eFloor],
      waypoints: [...pts1, ...pts2],
      totalCost: (leg1.totalCost || 0) + (leg2.totalCost || 0) + 4,
      obstacleCount: dynamicObstacles.length,
    };
    return lastAStarResult;
  }

  function recomputeAStarAndFlow() {
    setFlowGoal(flowGoal.x, flowGoal.z, flowGoal.floorId);
    return testAStarPath(testStart, testEnd);
  }

  function addPatrolSpline({ id, floorId = activeFloorId, closed = true, points = [] }) {
    const spline = {
      id: String(id || `patrol_${patrolSplines.length + 1}`),
      floorId,
      closed: Boolean(closed),
      points: points.map((p) => ({
        x: Number(p.x) || 0,
        y: Number.isFinite(Number(p.y)) ? Number(p.y) : getFloorEntry(floorId).elevationY + 0.18,
        z: Number(p.z) || 0,
      })),
    };
    const idx = patrolSplines.findIndex((s) => s.id === spline.id);
    if (idx >= 0) patrolSplines[idx] = spline;
    else patrolSplines.push(spline);
    return spline;
  }

  function addSpawnVolume({ id, floorId = activeFloorId, center = { x: 0, z: 0 }, radius = 4.0, faction = 'raider', maxAgents = 6 }) {
    const vol = {
      id: String(id || `spawn_vol_${spawnVolumes.length + 1}`),
      floorId,
      center: {
        x: Number(center.x) || 0,
        y: getFloorEntry(floorId).elevationY,
        z: Number(center.z) || 0,
      },
      radius: Math.max(0.5, Number(radius) || 4.0),
      faction: String(faction || 'raider'),
      maxAgents: Math.max(1, Math.round(Number(maxAgents) || 6)),
    };
    const idx = spawnVolumes.findIndex((v) => v.id === vol.id);
    if (idx >= 0) spawnVolumes[idx] = vol;
    else spawnVolumes.push(vol);
    return vol;
  }

  function getOverlaySnapshot(floorId = activeFloorId) {
    const f = getFloorEntry(floorId);
    const cells = [];
    const flowVectors = [];
    for (let gz = 0; gz < gridHeight; gz += 1) {
      for (let gx = 0; gx < gridWidth; gx += 1) {
        const cost = f.grid.getCellCost(gx, gz);
        const world = f.grid.gridToWorldCenter(gx, gz);
        const key = `${gx},${gz}`;
        let kind = NAV_OVERLAY_CELL_KINDS.WALKABLE;
        if (cost >= NAV_CELL_BLOCKED) kind = NAV_OVERLAY_CELL_KINDS.BLOCKED;
        else if (f.shallowWaterCells.has(key)) kind = NAV_OVERLAY_CELL_KINDS.SHALLOW_WATER;
        else if (f.roadCells.has(key)) kind = NAV_OVERLAY_CELL_KINDS.ROAD;
        cells.push({ gx, gz, x: world.x, y: f.elevationY, z: world.z, cost, kind });

        if (kind !== NAV_OVERLAY_CELL_KINDS.BLOCKED && gx % 2 === 0 && gz % 2 === 0) {
          const dir = f.solver.sampleFlowAtWorld(world.x, world.z);
          if (Math.hypot(dir.x, dir.z) > 0.05) {
            flowVectors.push({
              x: world.x,
              y: f.elevationY + 0.16,
              z: world.z,
              vx: dir.x,
              vz: dir.z,
            });
          }
        }
      }
    }

    return {
      activeFloorId,
      inspectedFloorId: f.floorId,
      showAllFloors,
      floorIds: Array.from(floors.keys()),
      elevationY: f.elevationY,
      cells,
      flowVectors,
      verticalPortals: verticalPortals.map((p) => ({ ...p })),
      dynamicObstacles: dynamicObstacles.map((o) => ({ ...o })),
      lastAStarResult,
      patrolSplines: patrolSplines.map((s) => ({ ...s, points: s.points.map((pt) => ({ ...pt })) })),
      spawnVolumes: spawnVolumes.map((v) => ({ ...v, center: { ...v.center } })),
      hasSceneSpatialLink: Boolean(sceneSpatialIndex),
    };
  }

  function serializeForSceneJson() {
    return {
      aiNavigation: {
        floorIds: Array.from(floors.keys()),
        verticalPortals: verticalPortals.map((p) => ({ ...p })),
        patrolSplines: patrolSplines.map((s) => ({ ...s, points: s.points.map((pt) => ({ ...pt })) })),
        spawnVolumes: spawnVolumes.map((v) => ({ ...v, center: { ...v.center } })),
        dynamicObstacles: dynamicObstacles.map((o) => ({ ...o })),
      },
    };
  }

  // 初始化默认基准代价与流场
  for (const fid of floorIds) rebuildFloorCosts(fid);
  recomputeAStarAndFlow();

  return {
    hierarchicalFlowField: hff,
    paintRoadRect,
    paintShallowWaterRect,
    addOrMoveObstacle,
    registerVerticalPortal,
    setFloorOverlay,
    setFlowGoal,
    testAStarPath,
    recomputeAStarAndFlow,
    addPatrolSpline,
    addSpawnVolume,
    getOverlaySnapshot,
    serializeForSceneJson,
  };
}

/**
 * 挂载 AI 2.5D 导航与 FlowField 编辑器控制面板 DOM。
 */
export function mountAiNavAndFlowFieldPanel({ container, aiNavState, onUpdated = null } = {}) {
  if (!container || !aiNavState) return { render: () => {}, dispose: () => {} };
  const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const h = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);

  function render() {
    const snap = aiNavState.getOverlaySnapshot();
    const blockedCount = snap.cells.filter((c) => c.kind === NAV_OVERLAY_CELL_KINDS.BLOCKED).length;
    const roadCount = snap.cells.filter((c) => c.kind === NAV_OVERLAY_CELL_KINDS.ROAD).length;
    const waterCount = snap.cells.filter((c) => c.kind === NAV_OVERLAY_CELL_KINDS.SHALLOW_WATER).length;
    const astar = snap.lastAStarResult;
    const notify = () => {
      render();
      if (typeof onUpdated === 'function') onUpdated(aiNavState.getOverlaySnapshot());
    };

    clearDomChildren(container);
    const root = h('div', { style: 'display:flex;flex-direction:column;gap:6px;font-size:11px;color:#e5eef8;' },
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center;' },
        h('strong', { style: 'color:#6ee7b7;' }, '🧭 AI 2.5D 导航与群体流场'),
        h('div', { style: 'display:flex;gap:4px;' },
          snap.floorIds.map((fid) => h('button', {
            'data-nav-floor': fid,
            dataset: { navFloor: fid },
            style: `background:${fid === snap.activeFloorId ? '#2a9d8f' : '#243447'};color:#fff;border:0;border-radius:4px;padding:2px 7px;cursor:pointer;`,
            onClick: () => { aiNavState.setFloorOverlay(Number(fid)); notify(); },
          }, `F${fid}`))
        )
      ),
      h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:4px;background:#0b131e;border:1px solid #223247;border-radius:4px;padding:5px;font-family:monospace;font-size:10px;' },
        h('span', { style: 'color:#ef4444;' }, `■ 障碍格: ${blockedCount}`),
        h('span', { style: 'color:#4ade80;' }, `■ 道路绿格: ${roadCount}`),
        h('span', { style: 'color:#facc15;' }, `■ 浅水黄格: ${waterCount}`),
        h('span', { style: 'color:#72A6B9;' }, `↗ 流场箭头: ${snap.flowVectors.length}`),
        h('span', { style: 'color:#c084fc;' }, `⇅ 跨层Portal: ${snap.verticalPortals.length}`),
        h('span', { style: 'color:#f472b6;' }, `◈ 巡逻/刷怪: ${snap.patrolSplines.length}/${snap.spawnVolumes.length}`)
      ),
      h('div', { style: 'background:#101926;border:1px solid #223247;border-radius:4px;padding:5px;font-size:10px;' },
        '活体 A* 实测: ',
        h('strong', { style: `color:${astar?.found ? '#6ee7b7' : '#f87171'};` },
          astar?.found ? `FOUND (${astar.waypoints.length} 拐点${astar.crossFloor ? ' · 跨层' : ''})` : 'BLOCKED')
      ),
      h('div', { style: 'display:flex;gap:4px;flex-wrap:wrap;' },
        h('button', {
          'data-nav-drag-obs': '',
          style: 'background:#d97706;color:#fff;border:0;border-radius:4px;padding:3px 7px;cursor:pointer;',
          onClick: () => {
            aiNavState.addOrMoveObstacle({ id: 'dragged_barricade', floorId: 0, minX: -1, maxX: 2.5, minZ: -4.5, maxZ: 3.5 });
            notify();
          },
        }, '拖拽移动障碍并重算 A*'),
        h('button', {
          'data-nav-cross-floor': '',
          style: 'background:#7c3aed;color:#fff;border:0;border-radius:4px;padding:3px 7px;cursor:pointer;',
          onClick: () => {
            aiNavState.testAStarPath({ x: -8, z: -8, floorId: 0 }, { x: 6, z: 6, floorId: 1 });
            notify();
          },
        }, '跨层 F0→F1 寻路')
      )
    );
    if (root) container.appendChild(root);
  }

  render();
  return {
    render,
    dispose: () => {
      clearDomChildren(container);
    },
  };
}
