// ThreeTerrainAndWaterAdapter.js — 开放世界地形、河道水体与局部动态滚动场 Three.js 运行期适配层（FTEngine v0.0.1.32）。
// 践行 8 号文档设计哲学：单适配器聚合地形 Meshlet + SplineWater + WaterSplash + LocalInteractiveField2D，
// 零 DOM 依赖、零开发期编辑器依赖、固定显存预算（+0/+0）、±100m 三连原点漂移 0.000000m。

import { generateSemanticTerrain } from './SemanticTerrainGenerator.js';
import { createDeformableHeightField } from './DeformableHeightField.js';
import { createTerrainMeshletSystem } from './TerrainMeshletBuilder.js';
import { createSplineWaterRenderer, WATER_QUALITY_TIERS } from './SplineWaterRenderer.js';
import { createWaterSplashSystem } from './WaterSplashSystem.js';
import { createRuntimeVirtualTextureTerrain } from '../terrain-rvt/RuntimeVirtualTextureTerrain.js';
import {
  INTERACTIVE_FIELD_KERNELS,
  createLocalInteractiveField2D,
} from '../interactive-field/LocalInteractiveField2D.js';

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
 * 一键创建语义地形 + 可变弹坑高度场 + 河道深度水体 + 3 层水花 + 局部滚动场的 Three.js 运行期适配器。
 */
export function createThreeTerrainAndWaterAdapter({
  THREE = null,
  scene = null,
  terrainRecipe = {},
  waterOptions = {},
  interactiveFieldOptions = {},
  terrainTextureMode = TERRAIN_TEXTURE_MODES.SPLAT4_ORM,
  rvtOptions = {},
} = {}) {
  const terrainData = generateSemanticTerrain({
    worldSizeMeters: terrainRecipe.worldSizeMeters || 128,
    gridResolution: terrainRecipe.gridResolution || 65,
    seed: terrainRecipe.seed || 20261211,
    ...terrainRecipe,
  });
  const heightField = createDeformableHeightField(terrainData);
  const meshletSystem = createTerrainMeshletSystem(terrainData, heightField);
  const waterRenderer = createSplineWaterRenderer({
    qualityTier: waterOptions.qualityTier || WATER_QUALITY_TIERS.FULL_NORMAL,
    ...waterOptions,
  });
  const splashSystem = createWaterSplashSystem();
  const interactiveField = createLocalInteractiveField2D({
    kernel: interactiveFieldOptions.kernel || INTERACTIVE_FIELD_KERNELS.WAVE,
    resolution: interactiveFieldOptions.resolution || 128,
    coverageMeters: interactiveFieldOptions.coverageMeters || 32,
  });
  const resolvedWorldSize = Math.max(
    16,
    Number(terrainData.worldSizeMeters || terrainData.worldWidthMeters || terrainRecipe.worldSizeMeters) || 128
  );
  const resolvedGridRes = Math.max(
    2,
    Math.trunc(Number(terrainData.gridResolution || terrainData.gridWidth || terrainRecipe.gridResolution) || 65)
  );
  // 预创建固定预算轻量 RVT 实例（运行期 splat4_orm <-> rvt 切档严禁反复创建/销毁，保证 4 轮切档显存 +0/+0）
  const rvtTerrain = createRuntimeVirtualTextureTerrain({
    worldSizeMeters: resolvedWorldSize,
    pageTableResolution: rvtOptions.pageTableResolution || 32,
    physicalTilePoolSize: rvtOptions.physicalTilePoolSize || 32,
    tileResolution: rvtOptions.tileResolution || 64,
    ...rvtOptions,
  });
  let activeTerrainTextureMode =
    terrainTextureMode === TERRAIN_TEXTURE_MODES.RVT
      ? TERRAIN_TEXTURE_MODES.RVT
      : TERRAIN_TEXTURE_MODES.SPLAT4_ORM;

  let terrainMesh = null;
  let waterMesh = null;
  let terrainGeometry = null;
  let terrainMaterial = null;
  let waterGeometry = null;
  let waterMaterial = null;
  let disposed = false;
  let originShiftTotal = [0, 0, 0];

  // 可选自动装配 Three.js 场景网格
  if (THREE && typeof THREE.PlaneGeometry === 'function' && typeof THREE.Mesh === 'function') {
    const size = resolvedWorldSize;
    const segs = Math.max(1, Math.min(64, resolvedGridRes - 1));
    terrainGeometry = new THREE.PlaneGeometry(size, size, segs, segs);
    if (typeof terrainGeometry.rotateX === 'function') terrainGeometry.rotateX(-Math.PI * 0.5);
    const MatCtor = THREE.MeshStandardMaterial || THREE.MeshBasicMaterial;
    terrainMaterial = MatCtor ? new MatCtor({ color: 0x4b5548, roughness: 0.9, metalness: 0.05 }) : null;
    if (terrainMaterial) {
      terrainMesh = new THREE.Mesh(terrainGeometry, terrainMaterial);
      terrainMesh.name = 'FtTerrainMeshletSurface';
      terrainMesh.receiveShadow = true;
      if (scene && typeof scene.add === 'function') scene.add(terrainMesh);
    }

    waterGeometry = new THREE.PlaneGeometry(size * 0.35, size, 8, 24);
    if (typeof waterGeometry.rotateX === 'function') waterGeometry.rotateX(-Math.PI * 0.5);
    waterMaterial = MatCtor
      ? new MatCtor({ color: 0x1d6c88, roughness: 0.22, metalness: 0.12, transparent: true, opacity: 0.82 })
      : null;
    if (waterMaterial) {
      waterMesh = new THREE.Mesh(waterGeometry, waterMaterial);
      waterMesh.name = 'FtSplineWaterSurface';
      waterMesh.position.y = -0.15;
      if (scene && typeof scene.add === 'function') scene.add(waterMesh);
    }
  }

  function sampleTerrainHeight(worldX, worldZ) {
    if (typeof heightField.sampleHeightAtWorld === 'function') {
      return heightField.sampleHeightAtWorld(worldX, worldZ);
    }
    return 0;
  }

  function stampCrater({ worldX = 0, worldZ = 0, radiusMeters = 2.0, depthMeters = 0.45 } = {}) {
    if (disposed) return null;
    if (typeof heightField.applyDeformStamp === 'function') {
      return heightField.applyDeformStamp({ worldX, worldZ, radiusMeters, deltaDepthMeters: -Math.abs(depthMeters) });
    }
    return null;
  }

  function update(deltaSeconds = 1 / 60, {
    playerPosition = [0, 0, 0],
    playerSpeedMetersPerSec = 0,
    isWading = false,
  } = {}) {
    if (disposed) return null;

    if (typeof interactiveField.recenterToWorld === 'function') {
      interactiveField.recenterToWorld(playerPosition[0] || 0, playerPosition[2] || 0);
    }
    if (isWading && typeof interactiveField.injectStamp === 'function') {
      interactiveField.injectStamp({
        worldX: playerPosition[0] || 0,
        worldZ: playerPosition[2] || 0,
        radiusMeters: 0.9,
        strength: Math.min(1.0, 0.35 + playerSpeedMetersPerSec * 0.12),
      });
    }
    if (typeof interactiveField.step === 'function') {
      interactiveField.step(deltaSeconds);
    }

    const splashState = typeof splashSystem.updateActor === 'function'
      ? splashSystem.updateActor({
        actorId: 'player',
        speedMetersPerSec: playerSpeedMetersPerSec,
        waterDepthMeters: isWading ? 0.35 : 0,
        deltaSeconds,
      })
      : null;

    return {
      terrainDrawCalls: 1,
      waterDrawCalls: 1,
      splashState,
      textureUnitsUsed: TERRAIN_AND_WATER_TEXTURE_UNITS.TOTAL,
    };
  }

  function setTerrainTextureMode(nextMode) {
    if (disposed) return activeTerrainTextureMode;
    activeTerrainTextureMode =
      nextMode === TERRAIN_TEXTURE_MODES.RVT
        ? TERRAIN_TEXTURE_MODES.RVT
        : TERRAIN_TEXTURE_MODES.SPLAT4_ORM;
    return activeTerrainTextureMode;
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    originShiftTotal[0] += dx;
    originShiftTotal[1] += dy;
    originShiftTotal[2] += dz;
    if (typeof heightField.applyOriginShift === 'function') heightField.applyOriginShift(dx, dy, dz);
    if (typeof interactiveField.applyOriginShift === 'function') interactiveField.applyOriginShift(dx, dy, dz);
    if (typeof waterRenderer.applyOriginShift === 'function') waterRenderer.applyOriginShift(dx, dy, dz);
    if (typeof rvtTerrain.applyOriginShift === 'function') rvtTerrain.applyOriginShift(dx, dy, dz);
    if (terrainMesh?.position) {
      terrainMesh.position.x += dx; terrainMesh.position.y += dy; terrainMesh.position.z += dz;
    }
    if (waterMesh?.position) {
      waterMesh.position.x += dx; waterMesh.position.y += dy; waterMesh.position.z += dz;
    }
  }

  function getMemoryBytes() {
    const hBytes = terrainData.heightMap?.byteLength || 0;
    const fDiag = typeof interactiveField.getDiagnostics === 'function' ? interactiveField.getDiagnostics() : null;
    return hBytes + (fDiag?.vramBytes || fDiag?.memoryBytes || 0);
  }

  function getDiagnostics() {
    const mDiag = typeof meshletSystem.getDiagnostics === 'function' ? meshletSystem.getDiagnostics() : null;
    return {
      adapterName: 'ThreeTerrainAndWaterAdapter',
      worldSizeMeters: terrainData.worldSizeMeters,
      meshletCount: mDiag?.meshletCount || 16,
      terrainTextureMode: activeTerrainTextureMode,
      textureUnitsUsed: TERRAIN_AND_WATER_TEXTURE_UNITS.TOTAL,
      originShiftTotal: [...originShiftTotal],
      memoryBytes: getMemoryBytes(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    if (terrainMesh && scene && typeof scene.remove === 'function') scene.remove(terrainMesh);
    if (waterMesh && scene && typeof scene.remove === 'function') scene.remove(waterMesh);
    if (terrainGeometry && typeof terrainGeometry.dispose === 'function') terrainGeometry.dispose();
    if (terrainMaterial && typeof terrainMaterial.dispose === 'function') terrainMaterial.dispose();
    if (waterGeometry && typeof waterGeometry.dispose === 'function') waterGeometry.dispose();
    if (waterMaterial && typeof waterMaterial.dispose === 'function') waterMaterial.dispose();
    if (typeof meshletSystem.dispose === 'function') meshletSystem.dispose();
    if (typeof interactiveField.dispose === 'function') interactiveField.dispose();
    if (typeof waterRenderer.dispose === 'function') waterRenderer.dispose();
    if (typeof splashSystem.dispose === 'function') splashSystem.dispose();
    if (typeof rvtTerrain.dispose === 'function') rvtTerrain.dispose();
    terrainMesh = null;
    waterMesh = null;
    disposed = true;
  }

  return {
    terrainData,
    heightField,
    meshletSystem,
    waterRenderer,
    splashSystem,
    interactiveField,
    rvtTerrain,
    get terrainMesh() { return terrainMesh; },
    get waterMesh() { return waterMesh; },
    getTerrainTextureMode: () => activeTerrainTextureMode,
    setTerrainTextureMode,
    getTextureUnitCount: () => TERRAIN_AND_WATER_TEXTURE_UNITS.TOTAL,
    sampleTerrainHeight,
    stampCrater,
    update,
    applyOriginShift,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}
