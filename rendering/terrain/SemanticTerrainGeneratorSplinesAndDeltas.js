// SemanticTerrainGeneratorSplinesAndDeltas.js — 语义地形 Layer 2 道路/河道样条联动、Layer 3 精修 Delta 与 16-bit/RGBA8 量化（L2 · <=260L）。
// 单一职责：执行道路 4 联动、河槽下切/河面带状网格生成以及最终 16-bit 高度与归一化 Splat 打包。

import {
  DRY_WATER_SENTINEL,
  TERRAIN_SURFACE_TYPES,
  clampTerrainScalar,
  distToSegment2DInto,
  normalizeSplat4ToUint8,
  sampleCatmullRomSpline,
  smoothstepTerrain,
} from './SemanticTerrainGeneratorMathAndSplines.js';

/**
 * Layer 2A: RoadSpline 一键 4 联动（高程整平、路肩砂土刷权、防长草遮罩、道路标记）。
 */
export function applyTerrainRoadSplinesLayer(recipe, ctx) {
  const { gridWidth, gridHeight, cellSizeMeters, origin, floatHeights, weightFloat, foliageExclusionMask, roadMask, surfaceTypeMask } = ctx;
  const roadSplines = Array.isArray(recipe.roadSplines) ? recipe.roadSplines : [];
  const sampledRoads = [];
  const segScratch = { dist: 0, t: 0 };

  for (let r = 0; r < roadSplines.length; r += 1) {
    const road = roadSplines[r];
    const samples = sampleCatmullRomSpline(road.points, road.subdivisions ?? 14);
    if (samples.length < 2) continue;

    for (let i = 0; i < samples.length; i += 1) {
      if (samples[i].y === null) {
        const gx = clampTerrainScalar(Math.round((samples[i].x - origin.x) / cellSizeMeters), 0, gridWidth - 1);
        const gz = clampTerrainScalar(Math.round((samples[i].z - origin.z) / cellSizeMeters), 0, gridHeight - 1);
        samples[i].y = floatHeights[gz * gridWidth + gx];
      }
    }
    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 1; i < samples.length - 1; i += 1) {
        samples[i].y = samples[i - 1].y * 0.25 + samples[i].y * 0.5 + samples[i + 1].y * 0.25;
      }
    }
    sampledRoads.push({ id: road.id || `road_${r}`, samples });

    const halfRoad = Math.max(0.8, Number(road.roadWidth ?? 5.0) * 0.5);
    const shoulder = Math.max(0.5, Number(road.shoulderWidth ?? 1.5));
    const totalHalf = halfRoad + shoulder + Math.max(1.0, Number(road.falloffWidth ?? 4.0));

    for (let gz = 0; gz < gridHeight; gz += 1) {
      const wz = origin.z + gz * cellSizeMeters;
      for (let gx = 0; gx < gridWidth; gx += 1) {
        const wx = origin.x + gx * cellSizeMeters;
        let bestDist = Infinity, bestY = 0;
        for (let i = 0; i < samples.length - 1; i += 1) {
          const a = samples[i], b = samples[i + 1];
          distToSegment2DInto(wx, wz, a.x, a.z, b.x, b.z, segScratch);
          if (segScratch.dist < bestDist) {
            bestDist = segScratch.dist;
            bestY = a.y + (b.y - a.y) * segScratch.t;
          }
        }
        if (bestDist > totalHalf) continue;

        const idx = gz * gridWidth + gx;
        const flattenW = 1 - smoothstepTerrain(halfRoad, totalHalf, bestDist);
        floatHeights[idx] += (bestY - floatHeights[idx]) * flattenW;

        const roadPaintW = 1 - smoothstepTerrain(halfRoad * 0.85, halfRoad + shoulder, bestDist);
        if (roadPaintW > 0.05) {
          const wOff = idx * 4;
          weightFloat[wOff + 0] *= 1 - roadPaintW * 0.92;
          weightFloat[wOff + 1] *= 1 - roadPaintW * 0.7;
          weightFloat[wOff + 2] *= 1 - roadPaintW * 0.7;
          weightFloat[wOff + 3] += roadPaintW * 2.8;
        }
        if (bestDist <= halfRoad + shoulder * 0.5) {
          foliageExclusionMask[idx] = 1;
          roadMask[idx] = 1;
          surfaceTypeMask[idx] = TERRAIN_SURFACE_TYPES.ROAD_SAND;
        }
      }
    }
  }
  return sampledRoads;
}

function buildRiverRibbonMesh(riverId, samples, halfWidth, flowSpeed) {
  const vertCount = samples.length * 2;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const flowSpeeds = new Float32Array(vertCount);
  const indices = new Uint16Array((samples.length - 1) * 6);
  const ribbonHalf = halfWidth * 1.08;

  for (let i = 0; i < samples.length; i += 1) {
    const sp = samples[i], rx = -sp.tz, rz = sp.tx, vBase = i * 2;
    positions[(vBase + 0) * 3 + 0] = sp.x - rx * ribbonHalf;
    positions[(vBase + 0) * 3 + 1] = sp.y;
    positions[(vBase + 0) * 3 + 2] = sp.z - rz * ribbonHalf;
    positions[(vBase + 1) * 3 + 0] = sp.x + rx * ribbonHalf;
    positions[(vBase + 1) * 3 + 1] = sp.y;
    positions[(vBase + 1) * 3 + 2] = sp.z + rz * ribbonHalf;

    const vCoord = sp.s / Math.max(1, halfWidth * 2);
    uvs[(vBase + 0) * 2 + 0] = 0; uvs[(vBase + 0) * 2 + 1] = vCoord;
    uvs[(vBase + 1) * 2 + 0] = 1; uvs[(vBase + 1) * 2 + 1] = vCoord;
    flowSpeeds[vBase + 0] = flowSpeed;
    flowSpeeds[vBase + 1] = flowSpeed;

    if (i < samples.length - 1) {
      const iOff = i * 6;
      indices[iOff + 0] = vBase; indices[iOff + 1] = vBase + 1; indices[iOff + 2] = vBase + 2;
      indices[iOff + 3] = vBase + 1; indices[iOff + 4] = vBase + 3; indices[iOff + 5] = vBase + 2;
    }
  }
  return {
    id: riverId,
    width: halfWidth * 2,
    flowSpeed,
    vertexCount: vertCount,
    triangleCount: (samples.length - 1) * 2,
    positions,
    uvs,
    flowSpeeds,
    indices,
  };
}

/**
 * Layer 2B: RiverSpline 河槽下切 + 湿润河岸 + 河面带状网格生成。
 */
export function applyTerrainRiverSplinesLayer(recipe, ctx) {
  const { gridWidth, gridHeight, cellSizeMeters, origin, floatHeights, weightFloat, waterSurfaceHeight, foliageExclusionMask, riverMask, surfaceTypeMask } = ctx;
  const riverSplines = Array.isArray(recipe.riverSplines) ? recipe.riverSplines : [];
  const riverRibbonMeshes = [];
  const segScratch = { dist: 0, t: 0 };

  for (let r = 0; r < riverSplines.length; r += 1) {
    const river = riverSplines[r];
    const samples = sampleCatmullRomSpline(river.points, river.subdivisions ?? 14);
    if (samples.length < 2) continue;

    const halfWidth = Math.max(1.0, Number(river.width ?? 8.0) * 0.5);
    const totalHalf = halfWidth + Math.max(1.0, Number(river.bankWidth ?? 4.0));
    const maxDepth = Math.max(0.3, Number(river.depth ?? 1.8));
    const flowSpeed = Math.max(0.1, Number(river.flowSpeed ?? 1.2));
    const explicitWaterY = Number.isFinite(Number(river.waterLevelY)) ? Number(river.waterLevelY) : null;

    for (let i = 0; i < samples.length; i += 1) {
      if (samples[i].y === null) {
        const gx = clampTerrainScalar(Math.round((samples[i].x - origin.x) / cellSizeMeters), 0, gridWidth - 1);
        const gz = clampTerrainScalar(Math.round((samples[i].z - origin.z) / cellSizeMeters), 0, gridHeight - 1);
        samples[i].y = explicitWaterY !== null ? explicitWaterY : floatHeights[gz * gridWidth + gx] - 0.15;
      }
    }

    for (let gz = 0; gz < gridHeight; gz += 1) {
      const wz = origin.z + gz * cellSizeMeters;
      for (let gx = 0; gx < gridWidth; gx += 1) {
        const wx = origin.x + gx * cellSizeMeters;
        let bestDist = Infinity, bestWaterY = 0;
        for (let i = 0; i < samples.length - 1; i += 1) {
          const a = samples[i], b = samples[i + 1];
          distToSegment2DInto(wx, wz, a.x, a.z, b.x, b.z, segScratch);
          if (segScratch.dist < bestDist) {
            bestDist = segScratch.dist;
            bestWaterY = a.y + (b.y - a.y) * segScratch.t;
          }
        }
        if (bestDist > totalHalf) continue;

        const idx = gz * gridWidth + gx;
        const channelT = clampTerrainScalar(bestDist / halfWidth, 0, 1);
        const bankBlend = 1 - smoothstepTerrain(halfWidth, totalHalf, bestDist);

        if (bestDist <= halfWidth) {
          floatHeights[idx] = Math.min(floatHeights[idx], bestWaterY - (1 - channelT * channelT) * maxDepth);
          waterSurfaceHeight[idx] = waterSurfaceHeight[idx] <= DRY_WATER_SENTINEL * 0.5
            ? bestWaterY
            : Math.max(waterSurfaceHeight[idx], bestWaterY);
          foliageExclusionMask[idx] = 1;
          riverMask[idx] = 1;
          surfaceTypeMask[idx] = TERRAIN_SURFACE_TYPES.RIVERBED;
        } else {
          const targetBankY = bestWaterY + 0.35;
          floatHeights[idx] += (Math.min(floatHeights[idx], targetBankY) - floatHeights[idx]) * bankBlend * 0.7;
          surfaceTypeMask[idx] = TERRAIN_SURFACE_TYPES.WET_BANK;
        }

        const wOff = idx * 4;
        const bankPaint = 1 - smoothstepTerrain(halfWidth * 0.6, totalHalf, bestDist);
        weightFloat[wOff + 0] *= 1 - bankPaint * 0.85;
        weightFloat[wOff + 1] += bankPaint * 1.4;
        weightFloat[wOff + 2] += bankPaint * 1.1;
      }
    }

    riverRibbonMeshes.push(buildRiverRibbonMesh(river.id || `river_${r}`, samples, halfWidth, flowSpeed));
  }
  return riverRibbonMeshes;
}

/**
 * Layer 3: 精修初始 Delta 叠加并量化为 16-bit baseHeight16 与严格归一化 RGBA8 splatWeights（R+G+B+A === 255）。
 */
export function applyTerrainDeltasAndQuantize(recipe, ctx) {
  const { gridWidth, gridHeight, cellSizeMeters, origin, floatHeights, weightFloat } = ctx;
  const initialDeltas = Array.isArray(recipe.initialDeltas) ? recipe.initialDeltas : [];
  for (let d = 0; d < initialDeltas.length; d += 1) {
    const dt = initialDeltas[d];
    if (!dt) continue;
    const cx = Number(dt.x ?? 0), cz = Number(dt.z ?? 0);
    const radius = Math.max(0.5, Number(dt.radius ?? 4)), delta = Number(dt.delta ?? -1);
    const minGx = Math.max(0, Math.floor((cx - radius - origin.x) / cellSizeMeters));
    const maxGx = Math.min(gridWidth - 1, Math.ceil((cx + radius - origin.x) / cellSizeMeters));
    const minGz = Math.max(0, Math.floor((cz - radius - origin.z) / cellSizeMeters));
    const maxGz = Math.min(gridHeight - 1, Math.ceil((cz + radius - origin.z) / cellSizeMeters));
    for (let gz = minGz; gz <= maxGz; gz += 1) {
      const wz = origin.z + gz * cellSizeMeters;
      for (let gx = minGx; gx <= maxGx; gx += 1) {
        const dist = Math.hypot(origin.x + gx * cellSizeMeters - cx, wz - cz);
        if (dist <= radius) floatHeights[gz * gridWidth + gx] += delta * (1 - smoothstepTerrain(0, radius, dist));
      }
    }
  }

  const cellCount = gridWidth * gridHeight;
  let minHeight = Infinity, maxHeight = -Infinity;
  for (let i = 0; i < cellCount; i += 1) {
    if (floatHeights[i] < minHeight) minHeight = floatHeights[i];
    if (floatHeights[i] > maxHeight) maxHeight = floatHeights[i];
  }
  if (!Number.isFinite(minHeight) || !Number.isFinite(maxHeight)) { minHeight = -10; maxHeight = 20; }
  const heightSpan = Math.max(1e-3, maxHeight - minHeight);
  const baseHeight16 = new Uint16Array(cellCount);
  const splatWeights = new Uint8Array(cellCount * 4);

  for (let i = 0; i < cellCount; i += 1) {
    baseHeight16[i] = Math.round(clampTerrainScalar((floatHeights[i] - minHeight) / heightSpan, 0, 1) * 65535);
    const wOff = i * 4;
    const [r8, g8, b8, a8] = normalizeSplat4ToUint8(weightFloat[wOff], weightFloat[wOff + 1], weightFloat[wOff + 2], weightFloat[wOff + 3]);
    splatWeights[wOff + 0] = r8;
    splatWeights[wOff + 1] = g8;
    splatWeights[wOff + 2] = b8;
    splatWeights[wOff + 3] = a8;
  }

  return { minHeight, maxHeight, heightSpan, baseHeight16, splatWeights };
}
