// ThreeTerrainAndWaterAdapter.js — 开放世界地形、河道水体与局部动态滚动场运行期薄编排器（<=240L · 零 DOM · 零裸 THREE）。
// 践行 KISS 单一职责（决策 #185 瘦身 635L→~215L）：地形网格烘焙/弹坑局刷委托 TerrainSurfaceMeshHelper，
// 动态波纹水面着色器与挂载委托 TerrainDynamicWaterMountHelper，100% 保留原有公开导出与行为契约。

import { generateSemanticTerrain } from './SemanticTerrainGenerator.js';
import { createDeformableHeightField } from './DeformableHeightField.js';
import { createTerrainMeshletSystem } from './TerrainMeshletBuilder.js';
import { createSplineWaterRenderer, WATER_QUALITY_TIERS } from './SplineWaterRenderer.js';
import { createWaterSplashSystem } from './WaterSplashSystem.js';
import { createRuntimeVirtualTextureTerrain } from '../terrain-rvt/RuntimeVirtualTextureTerrain.js';
import { INTERACTIVE_FIELD_KERNELS, createLocalInteractiveField2D } from '../interactive-field/LocalInteractiveField2D.js';
import {
  SPLAT_CHANNEL_SEMANTICS,
  injectWadingActorsRipples,
  normalizeWorldOrigin,
  resolveWaterPlaneConfig,
} from './TerrainWaterSplatConfig.js';
import { resolveRenderingBackend } from '../../backend-adapter/index.js';
import {
  THREE_GLSL3_DYNAMIC_WATER_VERT,
  THREE_GLSL3_DYNAMIC_WATER_FRAG,
  createDynamicWaterSurfaceMount,
} from './TerrainDynamicWaterMountHelper.js';
import { createTerrainSurfaceMeshMount } from './TerrainSurfaceMeshHelper.js';

export { SPLAT_CHANNEL_SEMANTICS, THREE_GLSL3_DYNAMIC_WATER_VERT, THREE_GLSL3_DYNAMIC_WATER_FRAG };

export const TERRAIN_TEXTURE_MODES = Object.freeze({
  SPLAT4_ORM: 'splat4_orm',
  RVT: 'rvt',
});

export const TERRAIN_AND_WATER_TEXTURE_UNITS = Object.freeze({
  BASE_MAP: 1,
  SPLAT_RGBA: 1,
  HEIGHT_DELTA: 1,
  INTERACTIVE_FIELD_2D: 1,
  TOTAL: 4,
});

/**
 * 一键创建语义地形 + 可变弹坑高度场 + 河道深度水体 + 3 层水花 + 局部滚动场的运行期适配器（支持 backendAdapter 与旧版 THREE）。
 */
export function createThreeTerrainAndWaterAdapter({
  THREE = null,
  backendAdapter = null,
  scene = null,
  worldOrigin = [0, 0, 0],
  terrainRecipe = {},
  waterOptions = {},
  interactiveFieldOptions = {},
  terrainTextureMode = TERRAIN_TEXTURE_MODES.SPLAT4_ORM,
  ktx2SplatTextures = null,
  oceanKtx2Array = null,
  rvtOptions = {},
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  const originVec = normalizeWorldOrigin(worldOrigin ?? terrainRecipe.worldOrigin);
  const reqSize = Math.max(16, Number(terrainRecipe.worldSizeMeters || terrainRecipe.worldWidthMeters) || 128);
  const reqGrid = Math.max(4, Math.trunc(Number(terrainRecipe.gridResolution || terrainRecipe.gridWidth) || 65));
  const autoMountTerrain = terrainRecipe.autoMountMesh !== false;
  let waterEnabled = waterOptions.enabled !== false && waterOptions.autoMountMesh !== false;
  const autoMountWater = waterEnabled;

  const terrainData = generateSemanticTerrain({
    worldWidthMeters: reqSize, worldDepthMeters: reqSize,
    gridWidth: reqGrid, gridHeight: reqGrid, seed: terrainRecipe.seed || 20261211,
    ...terrainRecipe,
  });
  const heightField = createDeformableHeightField(terrainData);
  const meshletSystem = createTerrainMeshletSystem(terrainData, heightField);
  const waterRenderer = createSplineWaterRenderer({
    qualityTier: waterOptions.qualityTier || WATER_QUALITY_TIERS.FULL_NORMAL, ...waterOptions,
  });
  const splashSystem = createWaterSplashSystem();
  const interactiveField = createLocalInteractiveField2D({
    kernel: interactiveFieldOptions.kernel || INTERACTIVE_FIELD_KERNELS.WAVE,
    resolution: interactiveFieldOptions.resolution || 128,
    worldSizeMeters: interactiveFieldOptions.worldSizeMeters || interactiveFieldOptions.coverageMeters || 32,
  });

  const resolvedWorldSize = Math.max(16, Number(terrainData.worldWidthMeters || terrainData.worldSizeMeters || reqSize) || 128);
  const resolvedGridRes = Math.max(2, Math.trunc(Number(terrainData.gridWidth || terrainData.gridResolution || reqGrid) || 65));
  // 预创建固定预算轻量 RVT 实例（运行期 splat4_orm <-> rvt 切档严禁反复创建/销毁，保证 4 轮切档显存 +0/+0）
  const rvtTerrain = createRuntimeVirtualTextureTerrain({
    worldSizeMeters: resolvedWorldSize,
    pageTableResolution: rvtOptions.pageTableResolution || 32,
    physicalTilePoolSize: rvtOptions.physicalTilePoolSize || 32,
    tileResolution: rvtOptions.tileResolution || 64,
    ...rvtOptions,
  });

  let activeTerrainTextureMode = terrainTextureMode === TERRAIN_TEXTURE_MODES.RVT
    ? TERRAIN_TEXTURE_MODES.RVT : TERRAIN_TEXTURE_MODES.SPLAT4_ORM;
  let elapsedWaterTime = 0;
  let disposed = false;
  let totalWadingActorsInjected = 0;
  const originShiftTotal = [0, 0, 0];
  const waterCfg = resolveWaterPlaneConfig(waterOptions, resolvedWorldSize, originVec);
  const injectedSplatTextures = ktx2SplatTextures && typeof ktx2SplatTextures === 'object' ? ktx2SplatTextures : null;
  const injectedOceanKtx2 = oceanKtx2Array || null;

  function sampleTerrainHeight(worldX, worldZ) {
    if (typeof heightField.sampleTerrainSurface === 'function') {
      const s = heightField.sampleTerrainSurface(worldX, worldZ);
      if (s && Number.isFinite(s.groundY)) return s.groundY;
    }
    if (typeof heightField.sampleHeightAtWorld === 'function') return heightField.sampleHeightAtWorld(worldX, worldZ);
    return 0;
  }

  const terrainMount = createTerrainSurfaceMeshMount({
    backendCtx, scene, terrainData, resolvedWorldSize, resolvedGridRes,
    originVec, injectedSplatTextures, sampleTerrainHeight,
  });
  const waterMount = createDynamicWaterSurfaceMount({
    backendCtx, scene, interactiveField, waterConfig: waterCfg, originShiftTotal,
  });

  if (autoMountTerrain) terrainMount.mountIfNeeded();
  if (waterEnabled) waterMount.mountIfNeeded(elapsedWaterTime);

  function setWaterEnabled(flag) {
    if (disposed) return false;
    const next = Boolean(flag);
    if (next === waterEnabled) return waterEnabled;
    waterEnabled = next;
    if (!waterEnabled) waterMount.disposeGpu();
    else waterMount.mountIfNeeded(elapsedWaterTime);
    return waterEnabled;
  }

  /** 实时弹坑压印：同步更新 CPU DeformableHeightField 与局部地形顶点（0 网格重建、显存 +0/+0）。 */
  function stampCrater(params = {}) {
    if (disposed) return null;
    const cx = Number(params.x ?? params.worldX) || 0;
    const cz = Number(params.z ?? params.worldZ) || 0;
    const rawDepth = params.depth ?? params.depthMeters;
    const absDepth = Math.abs(rawDepth !== undefined && rawDepth !== null ? Number(rawDepth) : 0.45);
    const radius = Math.max(0.25, Number(params.radius ?? params.radiusMeters) || 2.0);
    const stampRes = typeof heightField.applyDeformStamp === 'function'
      ? heightField.applyDeformStamp({
          x: cx, z: cz, radius, depth: absDepth,
          ...(params.rimHeight !== undefined ? { rimHeight: params.rimHeight } : {}),
          ...(params.profile !== undefined ? { profile: params.profile } : {}),
        })
      : null;
    const updatedVertices = terrainMount.refreshCraterVertices(cx, cz, radius);
    return stampRes ? { ...stampRes, updatedVertices } : { applied: false, updatedVertices };
  }

  function update(deltaSeconds = 1 / 60, {
    playerPosition = [0, 0, 0], playerSpeedMetersPerSec = 0, isWading = false, wadingActors = null, sunDirection = null,
  } = {}) {
    if (disposed) return null;
    const dt = Math.max(0, Number(deltaSeconds) || 0);
    elapsedWaterTime += dt;
    if (waterEnabled) {
      interactiveField.recenter?.(Number(playerPosition[0]) || 0, Number(playerPosition[2]) || 0);
      totalWadingActorsInjected += injectWadingActorsRipples(interactiveField, { wadingActors, playerPosition, playerSpeedMetersPerSec, isWading });
      interactiveField.step?.(dt);
      interactiveField.syncRgba8UploadBuffer?.();
    }
    waterMount.syncUniforms(elapsedWaterTime, sunDirection);
    const splashState = typeof splashSystem.updateActor === 'function'
      ? splashSystem.updateActor({ actorId: 'player', speedMetersPerSec: playerSpeedMetersPerSec, waterDepthMeters: isWading ? 0.35 : 0, deltaSeconds: dt })
      : null;
    return {
      terrainDrawCalls: terrainMount.mesh ? 1 : 0,
      waterDrawCalls: waterMount.mesh ? 1 : 0,
      splashState,
      textureUnitsUsed: TERRAIN_AND_WATER_TEXTURE_UNITS.TOTAL,
    };
  }

  function setTerrainTextureMode(nextMode) {
    if (disposed) return activeTerrainTextureMode;
    activeTerrainTextureMode = nextMode === TERRAIN_TEXTURE_MODES.RVT ? TERRAIN_TEXTURE_MODES.RVT : TERRAIN_TEXTURE_MODES.SPLAT4_ORM;
    return activeTerrainTextureMode;
  }

  function onContextRestored() {
    if (disposed) return { geometriesDelta: 0, texturesDelta: 0 };
    return { geometriesDelta: 0, texturesDelta: 0, waterWaveRestored: waterMount.onContextRestored() };
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    originShiftTotal[0] += dx; originShiftTotal[1] += dy; originShiftTotal[2] += dz;
    heightField.applyOriginShift?.(dx, dy, dz);
    interactiveField.applyOriginShift?.(dx, dy, dz);
    waterRenderer.applyOriginShift?.(dx, dy, dz);
    rvtTerrain.applyOriginShift?.(dx, dy, dz);
    terrainMount.applyOriginShift(dx, dy, dz);
    waterMount.applyOriginShift(dx, dy, dz);
  }

  function getMemoryBytes() {
    if (disposed) return 0;
    const hBytes = terrainData.baseHeight16?.byteLength || terrainData.heightMap?.byteLength || 0;
    const sBytes = terrainData.splatWeights?.byteLength || 0;
    const fDiag = waterEnabled && typeof interactiveField.getDiagnostics === 'function' ? interactiveField.getDiagnostics() : null;
    const fBytes = fDiag?.interactiveFieldMemBytes || fDiag?.vramBytes || fDiag?.memoryBytes || 0;
    return hBytes + sBytes + fBytes + (waterEnabled ? waterMount.textureBytes : 0);
  }

  function getDiagnostics() {
    const mDiag = typeof meshletSystem.getDiagnostics === 'function' ? meshletSystem.getDiagnostics() : null;
    return {
      adapterName: 'ThreeTerrainAndWaterAdapter', worldSizeMeters: resolvedWorldSize, worldOrigin: [...originVec],
      splatSemantics: SPLAT_CHANNEL_SEMANTICS, hasInjectedKtx2Splat: Boolean(injectedSplatTextures), hasInjectedOceanKtx2: Boolean(injectedOceanKtx2),
      meshletCount: mDiag?.meshletCount || 16, autoMountTerrain, autoMountWater, waterEnabled, waterConfig: { ...waterCfg },
      totalWadingActorsInjected, hasTerrainMesh: Boolean(terrainMount.mesh), hasWaterMesh: Boolean(waterMount.mesh),
      hasWaterWaveDataTexture: Boolean(waterMount.waveDataTexture), terrainCraterRefreshCount: terrainMount.craterRefreshCount,
      terrainTextureMode: activeTerrainTextureMode, textureUnitsUsed: waterEnabled ? TERRAIN_AND_WATER_TEXTURE_UNITS.TOTAL : 3,
      originShiftTotal: [...originShiftTotal], memoryBytes: getMemoryBytes(), disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    terrainMount.disposeGpu();
    waterMount.disposeGpu();
    meshletSystem?.dispose?.(); interactiveField?.dispose?.(); waterRenderer?.dispose?.(); splashSystem?.dispose?.(); rvtTerrain?.dispose?.();
    disposed = true;
  }

  return {
    terrainData, heightField, meshletSystem, waterRenderer, splashSystem, interactiveField, rvtTerrain,
    get terrainMesh() { return terrainMount.mesh; },
    get waterMesh() { return waterMount.mesh; },
    get waterWaveDataTexture() { return waterMount.waveDataTexture; },
    getTerrainTextureMode: () => activeTerrainTextureMode,
    setTerrainTextureMode, setWaterEnabled,
    getTextureUnitCount: () => (waterEnabled ? TERRAIN_AND_WATER_TEXTURE_UNITS.TOTAL : 3),
    sampleTerrainHeight, stampCrater, update, onContextRestored, applyOriginShift, getMemoryBytes, getDiagnostics, dispose,
  };
}
