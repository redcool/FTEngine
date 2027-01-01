// SemanticTerrainGenerator.js — Phase F1 4 层语义堆栈 JSON 地形生成器编排入口（L2 · <=190L）。
// 职责：按 Layer 0→3 顺序编排高度场与 4 通道权重合成，提供 1-bit 洞穴挖洞、寻路代价同步、防长草遮罩与 ±100m 原点漂移；
// 数学/基貌与样条/量化逻辑分别收口于 SemanticTerrainGeneratorMathAndSplines 与 SemanticTerrainGeneratorSplinesAndDeltas。

import { HFF_CELL_BLOCKED, HFF_CELL_WALKABLE_DEFAULT } from '../../core/NavigationCostContract.js';
import {
  DRY_WATER_SENTINEL,
  TERRAIN_SURFACE_TYPES,
  applyBaseTerrainPrimitivesAndStamps,
  clampTerrainScalar,
  normalizeSplat4ToUint8,
  sampleCatmullRomSpline,
  validateTerrainRecipe,
} from './SemanticTerrainGeneratorMathAndSplines.js';
import {
  applyTerrainDeltasAndQuantize,
  applyTerrainRiverSplinesLayer,
  applyTerrainRoadSplinesLayer,
} from './SemanticTerrainGeneratorSplinesAndDeltas.js';

export {
  TERRAIN_SURFACE_TYPES,
  DRY_WATER_SENTINEL,
  sampleCatmullRomSpline,
  validateTerrainRecipe,
  normalizeSplat4ToUint8,
};

/**
 * 根据 4 层语义堆栈 JSON 配方确定性合成 16-bit 共享高度场、归一化 4 通道权重图、
 * 道路/河道样条联动数据（含防长草遮罩、河面带状网格、寻路代价同步器）与 1-bit 洞穴挖洞掩码。
 */
export function generateSemanticTerrain(recipe = {}) {
  const check = validateTerrainRecipe(recipe);
  if (!check.valid) {
    throw new Error(`非法地形语义配方: ${check.errors.join('; ')}`);
  }

  const gridWidth = Math.floor(Number(recipe.gridWidth ?? 65));
  const gridHeight = Math.floor(Number(recipe.gridHeight ?? 65));
  const cellSizeMeters = Number(recipe.cellSizeMeters ?? 2.0);
  const seed = Math.floor(Number(recipe.seed ?? 1337));
  const origin = {
    x: Number(recipe.originX ?? 0),
    y: Number(recipe.originY ?? 0),
    z: Number(recipe.originZ ?? 0),
  };

  const cellCount = gridWidth * gridHeight;
  const floatHeights = new Float32Array(cellCount);
  const weightFloat = new Float32Array(cellCount * 4);
  const surfaceTypeMask = new Uint8Array(cellCount);
  const waterSurfaceHeight = new Float32Array(cellCount).fill(DRY_WATER_SENTINEL);
  const foliageExclusionMask = new Uint8Array(cellCount);
  const roadMask = new Uint8Array(cellCount);
  const riverMask = new Uint8Array(cellCount);
  const holeMask = new Uint8Array(Math.ceil(cellCount / 8));

  const buildContext = {
    gridWidth,
    gridHeight,
    cellSizeMeters,
    seed,
    origin,
    floatHeights,
    weightFloat,
    surfaceTypeMask,
    waterSurfaceHeight,
    foliageExclusionMask,
    roadMask,
    riverMask,
  };

  // Layer 0 + Layer 1: 宏观地貌原语、FBM 噪声、Stamp 印章与默认坡度海拔 Splat
  applyBaseTerrainPrimitivesAndStamps(recipe, buildContext);
  // Layer 2A + 2B: 道路 4 联动与河槽/河岸/河面带状网格
  const sampledRoads = applyTerrainRoadSplinesLayer(recipe, buildContext);
  const riverRibbonMeshes = applyTerrainRiverSplinesLayer(recipe, buildContext);
  // Layer 3: 精修初始 Delta 叠加与 16-bit 高度 + RGBA8 权重归一化量化
  const quantized = applyTerrainDeltasAndQuantize(recipe, buildContext);

  let minHeight = quantized.minHeight;
  let maxHeight = quantized.maxHeight;
  const heightSpan = quantized.heightSpan;
  const baseHeight16 = quantized.baseHeight16;
  const splatWeights = quantized.splatWeights;

  function setHoleRectWorld(minX, maxX, minZ, maxZ, isHole = true) {
    const x0 = clampTerrainScalar(Math.floor((Math.min(minX, maxX) - origin.x) / cellSizeMeters), 0, gridWidth - 1);
    const x1 = clampTerrainScalar(Math.ceil((Math.max(minX, maxX) - origin.x) / cellSizeMeters), 0, gridWidth - 1);
    const z0 = clampTerrainScalar(Math.floor((Math.min(minZ, maxZ) - origin.z) / cellSizeMeters), 0, gridHeight - 1);
    const z1 = clampTerrainScalar(Math.ceil((Math.max(minZ, maxZ) - origin.z) / cellSizeMeters), 0, gridHeight - 1);
    let count = 0;
    for (let gz = z0; gz <= z1; gz += 1) {
      for (let gx = x0; gx <= x1; gx += 1) {
        const bitIdx = gz * gridWidth + gx;
        const byteIdx = bitIdx >> 3;
        const mask = 1 << (bitIdx & 7);
        if (isHole) holeMask[byteIdx] |= mask;
        else holeMask[byteIdx] &= ~mask;
        count += 1;
      }
    }
    return count;
  }

  function isHoleCell(gx, gz) {
    if (gx < 0 || gx >= gridWidth || gz < 0 || gz >= gridHeight) return false;
    const bitIdx = gz * gridWidth + gx;
    return (holeMask[bitIdx >> 3] & (1 << (bitIdx & 7))) !== 0;
  }

  if (Array.isArray(recipe.holeRects)) {
    for (const hr of recipe.holeRects) {
      if (hr) setHoleRectWorld(hr.minX, hr.maxX, hr.minZ, hr.maxZ, true);
    }
  }

  function applyNavigationCostsToFlowField(hff, options = {}) {
    if (!hff || typeof hff.setCellCost !== 'function') return { roadCells: 0, shallowCells: 0, deepCells: 0 };
    const floorId = Number(options.floorId ?? 0);
    const roadCost = Math.max(1, Math.round(Number(options.roadCost ?? HFF_CELL_WALKABLE_DEFAULT)));
    const offRoadCost = Math.max(roadCost, Math.round(Number(options.offRoadCost ?? 2)));
    const deepWaterThreshold = Math.max(0.5, Number(options.deepWaterThresholdMeters ?? 1.26));

    let roadCells = 0, shallowCells = 0, deepCells = 0;
    for (let gz = 0; gz < gridHeight; gz += 1) {
      const wz = origin.z + gz * cellSizeMeters;
      for (let gx = 0; gx < gridWidth; gx += 1) {
        const g = hff.worldToGrid(origin.x + gx * cellSizeMeters, wz, floorId);
        if (!hff.inGridBounds(g.gx, g.gz, floorId)) continue;

        const idx = gz * gridWidth + gx;
        if (isHoleCell(gx, gz)) { hff.setCellCost(g.gx, g.gz, HFF_CELL_BLOCKED, floorId); continue; }
        const waterY = waterSurfaceHeight[idx];
        const groundY = minHeight + (baseHeight16[idx] / 65535) * heightSpan;
        const depth = waterY > DRY_WATER_SENTINEL * 0.5 ? Math.max(0, waterY - groundY) : 0;

        if (depth >= deepWaterThreshold) { hff.setCellCost(g.gx, g.gz, HFF_CELL_BLOCKED, floorId); deepCells += 1; }
        else if (depth > 0.15) { hff.setCellCost(g.gx, g.gz, clampTerrainScalar(Math.round(3 + (depth / deepWaterThreshold) * 3), 3, 6), floorId); shallowCells += 1; }
        else if (roadMask[idx] === 1) { hff.setCellCost(g.gx, g.gz, roadCost, floorId); roadCells += 1; }
        else hff.setCellCost(g.gx, g.gz, offRoadCost, floorId);
      }
    }
    return { roadCells, shallowCells, deepCells };
  }

  function createFoliageExclusionSampler() {
    return (wx, wz) => {
      const gx = Math.round((wx - origin.x) / cellSizeMeters);
      const gz = Math.round((wz - origin.z) / cellSizeMeters);
      if (gx < 0 || gx >= gridWidth || gz < 0 || gz >= gridHeight) return false;
      return foliageExclusionMask[gz * gridWidth + gx] === 1 || isHoleCell(gx, gz);
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = Number(dx) || 0, sy = Number(dy) || 0, sz = Number(dz) || 0;
    origin.x += sx; origin.y += sy; origin.z += sz;
    if (sy !== 0) {
      minHeight += sy; maxHeight += sy;
      for (let i = 0; i < cellCount; i += 1) {
        if (waterSurfaceHeight[i] > DRY_WATER_SENTINEL * 0.5) waterSurfaceHeight[i] += sy;
      }
    }
    for (const mesh of riverRibbonMeshes) {
      for (let i = 0; i < mesh.vertexCount; i += 1) {
        mesh.positions[i * 3 + 0] += sx;
        mesh.positions[i * 3 + 1] += sy;
        mesh.positions[i * 3 + 2] += sz;
      }
    }
  }

  return {
    recipe, gridWidth, gridHeight, cellSizeMeters,
    worldWidthMeters: (gridWidth - 1) * cellSizeMeters,
    worldDepthMeters: (gridHeight - 1) * cellSizeMeters,
    getOrigin: () => ({ ...origin }),
    getMinHeight: () => minHeight,
    getMaxHeight: () => maxHeight,
    getHeightSpan: () => heightSpan,
    baseHeight16, splatWeights, surfaceTypeMask, waterSurfaceHeight, foliageExclusionMask,
    roadMask, riverMask, holeMask, sampledRoads, riverRibbonMeshes,
    setHoleRectWorld, isHoleCell, applyNavigationCostsToFlowField, createFoliageExclusionSampler, applyOriginShift,
  };
}
