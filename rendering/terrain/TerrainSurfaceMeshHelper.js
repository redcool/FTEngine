// TerrainSurfaceMeshHelper.js — L2 开放世界高度场地形网格挂载、4-Splat 顶点色烘焙与局部弹坑刷新子单元（<=160L · 零 DOM · 零裸 THREE）。
// 从 ThreeTerrainAndWaterAdapter.js 按 KISS 单一职责拆出：使用预分配 outRgb 消除逐顶点临时数组分配，支持 0 网格重建局刷弹坑。

import {
  canBackendMountTerrainOrWater, makeBackendBufferAttribute, makeBackendMesh,
  makeBackendPlaneGeometry, makeBackendTerrainSurfaceMaterial,
} from '../../backend-adapter/index.js';
import { SHARED_ASSETS_SPLAT_PALETTE_RGB } from './TerrainWaterSplatConfig.js';

const SPLAT_PALETTE_RGB = SHARED_ASSETS_SPLAT_PALETTE_RGB;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** 按世界坐标采样 4-Splat 语义色并叠加高度梯度与弹坑焦黑染色（传 outRgb 实现零 GC 写入）。 */
export function sampleTerrainSplatRgb(terrainData, resolvedWorldSize, resolvedGridRes, worldX, worldZ, groundY = 0, craterDarken = 0, outRgb = null) {
  const dst = outRgb || [0, 0, 0];
  const gridW = terrainData.gridWidth || resolvedGridRes;
  const gridH = terrainData.gridHeight || resolvedGridRes;
  const orig = typeof terrainData.getOrigin === 'function'
    ? terrainData.getOrigin()
    : { x: -resolvedWorldSize * 0.5, z: -resolvedWorldSize * 0.5 };
  const u = clamp((worldX - orig.x) / Math.max(1e-4, terrainData.worldWidthMeters || resolvedWorldSize), 0, 1);
  const v = clamp((worldZ - orig.z) / Math.max(1e-4, terrainData.worldDepthMeters || resolvedWorldSize), 0, 1);
  const ix = clamp(Math.round(u * (gridW - 1)), 0, gridW - 1);
  const iz = clamp(Math.round(v * (gridH - 1)), 0, gridH - 1);
  const base = (iz * gridW + ix) * 4;
  const sw = terrainData.splatWeights;

  let r = 0.42, g = 0.44, b = 0.34;
  if (sw && base + 3 < sw.length) {
    const w0 = sw[base] / 255, w1 = sw[base + 1] / 255, w2 = sw[base + 2] / 255, w3 = sw[base + 3] / 255;
    const invSum = 1 / Math.max(1e-4, w0 + w1 + w2 + w3);
    r = (w0 * SPLAT_PALETTE_RGB[0][0] + w1 * SPLAT_PALETTE_RGB[1][0] + w2 * SPLAT_PALETTE_RGB[2][0] + w3 * SPLAT_PALETTE_RGB[3][0]) * invSum;
    g = (w0 * SPLAT_PALETTE_RGB[0][1] + w1 * SPLAT_PALETTE_RGB[1][1] + w2 * SPLAT_PALETTE_RGB[2][1] + w3 * SPLAT_PALETTE_RGB[3][1]) * invSum;
    b = (w0 * SPLAT_PALETTE_RGB[0][2] + w1 * SPLAT_PALETTE_RGB[1][2] + w2 * SPLAT_PALETTE_RGB[2][2] + w3 * SPLAT_PALETTE_RGB[3][2]) * invSum;
  }
  const heightTint = clamp(0.92 + groundY * 0.08, 0.78, 1.18);
  const scorch = clamp(1.0 - craterDarken * 0.55, 0.38, 1.0);
  dst[0] = clamp(r * heightTint * scorch, 0.05, 1.0);
  dst[1] = clamp(g * heightTint * scorch, 0.05, 1.0);
  dst[2] = clamp(b * heightTint * scorch, 0.05, 1.0);
  return dst;
}

/** 创建高度场地形表面 GPU 网格挂载与实时弹坑局部顶点刷新助手。 */
export function createTerrainSurfaceMeshMount({
  backendCtx, scene = null, terrainData, resolvedWorldSize, resolvedGridRes,
  originVec, injectedSplatTextures = null, sampleTerrainHeight,
} = {}) {
  let terrainMesh = null;
  let terrainGeometry = null;
  let terrainMaterial = null;
  let craterRefreshCount = 0;
  const scratchRgb = new Float32Array(3);

  function buildInitialVertices(geo) {
    const posAttr = geo?.attributes?.position;
    const count = typeof posAttr?.count === 'number' ? posAttr.count : (posAttr?.array ? Math.floor(posAttr.array.length / 3) : 0);
    if (!posAttr || count <= 0) return false;
    const hasBufferAttr = Boolean(
      backendCtx.hasBackend && (!backendCtx.rawThree || typeof backendCtx.rawThree.BufferAttribute === 'function') && typeof geo.setAttribute === 'function'
    );
    const colors = hasBufferAttr ? new Float32Array(count * 3) : null;

    for (let i = 0; i < count; i += 1) {
      const vx = typeof posAttr.getX === 'function' ? posAttr.getX(i) : posAttr.array[i * 3];
      const vz = typeof posAttr.getZ === 'function' ? posAttr.getZ(i) : posAttr.array[i * 3 + 2];
      const y = sampleTerrainHeight(vx, vz);
      if (typeof posAttr.setY === 'function') posAttr.setY(i, y);
      else if (posAttr.array) posAttr.array[i * 3 + 1] = y;
      if (colors) {
        sampleTerrainSplatRgb(terrainData, resolvedWorldSize, resolvedGridRes, vx, vz, y, 0, scratchRgb);
        colors[i * 3] = scratchRgb[0]; colors[i * 3 + 1] = scratchRgb[1]; colors[i * 3 + 2] = scratchRgb[2];
      }
    }
    posAttr.needsUpdate = true;
    if (colors) geo.setAttribute('color', makeBackendBufferAttribute(backendCtx, colors, 3));
    geo.computeVertexNormals?.();
    return Boolean(colors);
  }

  function mountIfNeeded() {
    if (terrainMesh || !canBackendMountTerrainOrWater(backendCtx)) return;
    const segs = Math.max(1, Math.min(64, resolvedGridRes - 1));
    terrainGeometry = makeBackendPlaneGeometry(backendCtx, resolvedWorldSize, resolvedWorldSize, segs, segs);
    terrainGeometry?.rotateX?.(-Math.PI * 0.5);
    const hasVertexColors = buildInitialVertices(terrainGeometry);
    terrainMaterial = makeBackendTerrainSurfaceMaterial(backendCtx, {
      color: hasVertexColors ? 0xffffff : 0x5c6654,
      vertexColors: hasVertexColors,
      map: injectedSplatTextures?.baseMap || null,
      roughness: 0.9, metalness: 0.05,
    });
    if (!terrainMaterial) return;
    terrainMesh = makeBackendMesh(backendCtx, terrainGeometry, terrainMaterial, 'FtTerrainMeshletSurface');
    terrainMesh.position.set?.(originVec[0], originVec[1], originVec[2]);
    if (!terrainMesh.position.set) { terrainMesh.position.x = originVec[0]; terrainMesh.position.y = originVec[1]; terrainMesh.position.z = originVec[2]; }
    terrainMesh.receiveShadow = true;
    scene?.add?.(terrainMesh);
  }

  /** 局部刷新弹坑影响半径内的顶点 Y、焦黑顶点色与法线（0 网格重建、显存 +0/+0、0 临时数组分配）。 */
  function refreshCraterVertices(cx, cz, radius) {
    let updatedVertices = 0;
    const posAttr = terrainGeometry?.attributes?.position;
    const vCount = typeof posAttr?.count === 'number' ? posAttr.count : (posAttr?.array ? Math.floor(posAttr.array.length / 3) : 0);
    if (!posAttr || vCount <= 0) return 0;
    const colorAttr = terrainGeometry.attributes?.color || null;
    const meshOffX = terrainMesh?.position?.x || 0;
    const meshOffZ = terrainMesh?.position?.z || 0;
    const cellMargin = (resolvedWorldSize / Math.max(1, resolvedGridRes - 1)) * 1.5;
    const searchR = radius + cellMargin;
    const searchR2 = searchR * searchR;

    for (let i = 0; i < vCount; i += 1) {
      const lx = typeof posAttr.getX === 'function' ? posAttr.getX(i) : posAttr.array[i * 3];
      const lz = typeof posAttr.getZ === 'function' ? posAttr.getZ(i) : posAttr.array[i * 3 + 2];
      const wx = lx + meshOffX, wz = lz + meshOffZ;
      const dx = wx - cx, dz = wz - cz, distSq = dx * dx + dz * dz;
      if (distSq > searchR2) continue;

      const nextY = sampleTerrainHeight(wx, wz);
      if (typeof posAttr.setY === 'function') posAttr.setY(i, nextY);
      else if (posAttr.array) posAttr.array[i * 3 + 1] = nextY;

      if (colorAttr) {
        const craterDarken = clamp(1.0 - Math.sqrt(distSq) / Math.max(0.01, radius), 0, 1);
        sampleTerrainSplatRgb(terrainData, resolvedWorldSize, resolvedGridRes, wx, wz, nextY, craterDarken, scratchRgb);
        if (typeof colorAttr.setXYZ === 'function') colorAttr.setXYZ(i, scratchRgb[0], scratchRgb[1], scratchRgb[2]);
        else if (colorAttr.array) {
          colorAttr.array[i * 3] = scratchRgb[0]; colorAttr.array[i * 3 + 1] = scratchRgb[1]; colorAttr.array[i * 3 + 2] = scratchRgb[2];
        }
      }
      updatedVertices += 1;
    }

    if (updatedVertices > 0) {
      posAttr.needsUpdate = true;
      if (colorAttr) colorAttr.needsUpdate = true;
      terrainGeometry.computeVertexNormals?.();
      craterRefreshCount += 1;
    }
    return updatedVertices;
  }

  function applyOriginShift(dx, dy, dz) {
    if (terrainMesh?.position) { terrainMesh.position.x += dx; terrainMesh.position.y += dy; terrainMesh.position.z += dz; }
  }

  function disposeGpu() {
    if (terrainMesh && scene && typeof scene.remove === 'function') scene.remove(terrainMesh);
    terrainGeometry?.dispose?.(); terrainMaterial?.dispose?.();
    terrainMesh = null; terrainGeometry = null; terrainMaterial = null;
  }
  return { get mesh() { return terrainMesh; }, get craterRefreshCount() { return craterRefreshCount; }, mountIfNeeded, refreshCraterVertices, applyOriginShift, disposeGpu };
}
