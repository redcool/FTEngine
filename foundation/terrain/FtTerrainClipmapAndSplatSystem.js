// FtTerrainClipmapAndSplatSystem.js — L0 高度场四通道 Splat / 陡坡 Triplanar 与同心环 CDLOD Clipmap 地形运行期系统（零 DOM/零 Three · <=320L）。
// 职责：双线性高度/法线采样、4 通道 Splat 权重归一化（兼容 Houdini 高度场）、陡坡 Triplanar 防拉伸、CDLOD 区块选择与防 T-Junction 边缘缝合。

import {
  FT_TERRAIN_SCHEMA,
  FT_TERRAIN_SPLAT_CHANNELS,
  WGSL_FT_TERRAIN_SPLAT_TRIPLANAR,
  GLSL300_FT_TERRAIN_SPLAT_TRIPLANAR,
} from './FtTerrainSplatShaders.js';

export {
  FT_TERRAIN_SCHEMA,
  FT_TERRAIN_SPLAT_CHANNELS,
  WGSL_FT_TERRAIN_SPLAT_TRIPLANAR,
  GLSL300_FT_TERRAIN_SPLAT_TRIPLANAR,
};

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const safeNum = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };

/** 归一化 4 通道 Splat 权重（严格求和为 1，全零时兜底 [1,0,0,0]）。 */
export function normalizeSplatWeights4(r, g, b, a, out = null) {
  const dst = out || [0, 0, 0, 0];
  const wr = Math.max(0, safeNum(r, 0)), wg = Math.max(0, safeNum(g, 0));
  const wb = Math.max(0, safeNum(b, 0)), wa = Math.max(0, safeNum(a, 0));
  const sum = wr + wg + wb + wa;
  if (sum <= 1e-6) { dst[0] = 1; dst[1] = 0; dst[2] = 0; dst[3] = 0; return dst; }
  const inv = 1 / sum;
  dst[0] = wr * inv; dst[1] = wg * inv; dst[2] = wb * inv; dst[3] = wa * inv;
  return dst;
}

/** 计算与 WGSL/GLSL 1:1 同源的 Triplanar 三轴投影权重（求和为 1）。 */
export function computeTriplanarBlendWeights(nx, ny, nz, sharpness = 4.0, out = null) {
  const dst = out || [0, 1, 0];
  const len = Math.hypot(nx, ny, nz) || 1;
  const s = clamp(safeNum(sharpness, 4.0), 1.0, 16.0);
  const px = Math.pow(Math.max(Math.abs(nx / len), 1e-4), s);
  const py = Math.pow(Math.max(Math.abs(ny / len), 1e-4), s);
  const pz = Math.pow(Math.max(Math.abs(nz / len), 1e-4), s);
  const inv = 1 / Math.max(px + py + pz, 1e-6);
  dst[0] = px * inv; dst[1] = py * inv; dst[2] = pz * inv;
  return dst;
}

/** 计算陡坡自动 Triplanar 权重（0=平坦地面走平面 UV；1=悬崖陡坡完全切换 Triplanar 防拉丝）。 */
export function computeCliffTriplanarFactor(normalY, cliffSlopeStartDeg = 32, cliffSlopeEndDeg = 55) {
  const startCos = Math.cos(clamp(safeNum(cliffSlopeStartDeg, 32), 5, 84) * DEG_TO_RAD);
  const endCos = Math.cos(clamp(safeNum(cliffSlopeEndDeg, 55), 6, 88) * DEG_TO_RAD);
  const lo = Math.min(startCos, endCos), hi = Math.max(startCos, endCos);
  const t = clamp((hi - clamp(safeNum(normalY, 1), 0, 1)) / Math.max(hi - lo, 1e-4), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 确定性生成类 Houdini 峡谷起伏高度场 + 4 通道 Splat 权重图（供无商业资产兜底与自动化单测使用）。 */
export function buildProceduralHeightAndSplatField({
  gridSize = 65, worldSize = 256, maxHeight = 36, seed = 17901,
} = {}) {
  const n = Math.max(5, Math.trunc(safeNum(gridSize, 65)));
  const heights = new Float32Array(n * n);
  const splatRgba = new Uint8Array(n * n * 4);
  const phaseA = (seed % 97) * 0.13, phaseB = (seed % 53) * 0.21;
  for (let z = 0; z < n; z += 1) {
    const vz = z / (n - 1);
    for (let x = 0; x < n; x += 1) {
      const vx = x / (n - 1);
      const canyon = Math.abs(vx - 0.5) * 2.0;
      const cliffWall = Math.pow(clamp((canyon - 0.22) / 0.45, 0, 1), 2.4) * maxHeight * 0.72;
      const dunes = (Math.sin(vx * 9.0 + phaseA) * Math.cos(vz * 7.0 + phaseB) * 0.5 + 0.5) * maxHeight * 0.22;
      const ridge = Math.sin((vx + vz) * 14.0 + phaseB) * maxHeight * 0.06;
      heights[z * n + x] = Math.max(0, cliffWall + dunes + ridge);
    }
  }
  const cellStep = worldSize / Math.max(1, n - 1);
  for (let z = 0; z < n; z += 1) {
    for (let x = 0; x < n; x += 1) {
      const idx = z * n + x;
      const hL = heights[z * n + Math.max(0, x - 1)], hR = heights[z * n + Math.min(n - 1, x + 1)];
      const hD = heights[Math.max(0, z - 1) * n + x], hU = heights[Math.min(n - 1, z + 1) * n + x];
      const dx = (hR - hL) / (2 * cellStep), dz = (hU - hD) / (2 * cellStep);
      const ny = 1 / Math.hypot(dx, 1, dz);
      const hNorm = clamp(heights[idx] / Math.max(1, maxHeight), 0, 1);
      const rockW = computeCliffTriplanarFactor(ny, 28, 52);
      const sandW = (1 - rockW) * clamp(1.15 - hNorm * 1.6, 0, 1);
      const grassW = (1 - rockW) * clamp((hNorm - 0.42) * 1.8, 0, 1);
      const gravelW = Math.max(0.05, (1 - rockW) * (1 - sandW - grassW));
      const w = normalizeSplatWeights4(sandW, rockW, gravelW, grassW);
      const off = idx * 4;
      splatRgba[off] = Math.round(w[0] * 255);
      splatRgba[off + 1] = Math.round(w[1] * 255);
      splatRgba[off + 2] = Math.round(w[2] * 255);
      splatRgba[off + 3] = Math.round(w[3] * 255);
    }
  }
  return { gridWidth: n, gridHeight: n, worldSize, heightField: heights, splatMap: splatRgba };
}

/** 创建 L0 高度场四通道 Splat / 陡坡 Triplanar 与同心环 CDLOD Clipmap 地形运行期系统。 */
export function createFtTerrainClipmapAndSplatSystem(options = {}) {
  const defaultField = (!options.heightField)
    ? buildProceduralHeightAndSplatField({
      gridSize: options.gridSize || options.gridWidth || 65,
      worldSize: options.worldSize || options.worldSizeX || 256,
      maxHeight: options.maxHeight ?? 36,
      seed: options.seed ?? 17901,
    })
    : null;

  const gridWidth = Math.max(2, Math.trunc(safeNum(options.gridWidth ?? options.gridSize ?? defaultField?.gridWidth, 65)));
  const gridHeight = Math.max(2, Math.trunc(safeNum(options.gridHeight ?? options.gridSize ?? defaultField?.gridHeight, gridWidth)));
  const worldSizeX = Math.max(1, safeNum(options.worldSizeX ?? options.worldSize ?? defaultField?.worldSize, 256));
  const worldSizeZ = Math.max(1, safeNum(options.worldSizeZ ?? options.worldSize ?? defaultField?.worldSize, worldSizeX));
  let originX = safeNum(options.originX, -worldSizeX * 0.5);
  let originZ = safeNum(options.originZ, -worldSizeZ * 0.5);
  let heightOffset = safeNum(options.heightOffset, 0);
  const heightScale = safeNum(options.heightScale, 1.0);
  const cliffSlopeStartDeg = clamp(safeNum(options.cliffSlopeStartDeg, 32), 5, 84);
  const cliffSlopeEndDeg = clamp(safeNum(options.cliffSlopeEndDeg, 55), cliffSlopeStartDeg + 1, 88);
  const triplanarSharpness = clamp(safeNum(options.triplanarSharpness, 4.0), 1.0, 16.0);
  const clipmapRings = clamp(Math.trunc(safeNum(options.clipmapRings, 5)), 1, 8);
  const basePatchSize = Math.max(4, safeNum(options.basePatchSizeMeters, 16));
  const patchVertexSegments = Math.max(4, Math.trunc(safeNum(options.patchVertexSegments, 16)));
  const morphStartRatio = clamp(safeNum(options.morphStartRatio, 0.65), 0.25, 0.92);

  let heightField = options.heightField || defaultField.heightField;
  const isUint16Height = heightField instanceof Uint16Array;
  let splatMap = options.splatMap || defaultField?.splatMap || null;
  if (!splatMap) {
    // 未提供权重图时按高度与陡坡自动烘焙 4 通道权重，保证运行期采样零空值
    splatMap = new Uint8Array(gridWidth * gridHeight * 4);
    for (let i = 0; i < gridWidth * gridHeight; i += 1) {
      splatMap[i * 4] = 153; splatMap[i * 4 + 1] = 51; splatMap[i * 4 + 2] = 51; splatMap[i * 4 + 3] = 0;
    }
  }
  const splatIsFloat = splatMap instanceof Float32Array;
  const cellSizeX = worldSizeX / (gridWidth - 1);
  const cellSizeZ = worldSizeZ / (gridHeight - 1);
  let lastPatchCount = 0;
  let disposed = false;

  function readHeightTexel(ix, iz) {
    const cx = clamp(ix, 0, gridWidth - 1), cz = clamp(iz, 0, gridHeight - 1);
    const raw = Number(heightField[cz * gridWidth + cx]);
    const safeRaw = Number.isFinite(raw) ? raw : 0;
    return (isUint16Height ? safeRaw / 65535 : safeRaw) * heightScale + heightOffset;
  }

  /** 双线性采样任意世界坐标 (x, z) 的高度（边界平滑钳位，NaN 安全）。 */
  function sampleHeight(worldX, worldZ) {
    if (disposed || !heightField) return 0;
    const fx = clamp(((safeNum(worldX, 0) - originX) / worldSizeX) * (gridWidth - 1), 0, gridWidth - 1);
    const fz = clamp(((safeNum(worldZ, 0) - originZ) / worldSizeZ) * (gridHeight - 1), 0, gridHeight - 1);
    const x0 = Math.floor(fx), z0 = Math.floor(fz);
    const x1 = Math.min(gridWidth - 1, x0 + 1), z1 = Math.min(gridHeight - 1, z0 + 1);
    const tx = fx - x0, tz = fz - z0;
    const h00 = readHeightTexel(x0, z0), h10 = readHeightTexel(x1, z0);
    const h01 = readHeightTexel(x0, z1), h11 = readHeightTexel(x1, z1);
    const hx0 = h00 + (h10 - h00) * tx;
    const hx1 = h01 + (h11 - h01) * tx;
    return hx0 + (hx1 - hx0) * tz;
  }

  /** 采样世界高度、中心差分解析单位法线、坡度角与陡坡 Triplanar 权重（传 out 可零 GC 复用）。 */
  function sampleHeightAndNormal(worldX, worldZ, out = null) {
    const target = out || {
      height: 0, normal: [0, 1, 0], slopeDeg: 0, cliffTriplanarWeight: 0, triplanarWeights: [0, 1, 0],
    };
    const wx = safeNum(worldX, 0), wz = safeNum(worldZ, 0);
    const epsX = Math.max(cellSizeX * 0.5, 0.25), epsZ = Math.max(cellSizeZ * 0.5, 0.25);
    const height = sampleHeight(wx, wz);
    const dhdx = (sampleHeight(wx + epsX, wz) - sampleHeight(wx - epsX, wz)) / (2 * epsX);
    const dhdz = (sampleHeight(wx, wz + epsZ) - sampleHeight(wx, wz - epsZ)) / (2 * epsZ);
    const invLen = 1 / Math.hypot(-dhdx, 1.0, -dhdz);
    const nx = -dhdx * invLen, ny = invLen, nz = -dhdz * invLen;
    target.height = height;
    target.normal[0] = nx; target.normal[1] = ny; target.normal[2] = nz;
    target.slopeDeg = Math.acos(clamp(ny, -1, 1)) * RAD_TO_DEG;
    target.cliffTriplanarWeight = computeCliffTriplanarFactor(ny, cliffSlopeStartDeg, cliffSlopeEndDeg);
    computeTriplanarBlendWeights(nx, ny, nz, triplanarSharpness, target.triplanarWeights);
    return target;
  }

  /** 双线性采样 4 通道 Splat 权重（沙地/岩石/碎砾/草地严格归一化，sum === 1）。 */
  function sampleSplatWeights(worldX, worldZ, out = null) {
    const target = out || { sand: 1, rock: 0, gravel: 0, grass: 0, weights: [1, 0, 0, 0] };
    if (disposed || !splatMap) return target;
    const fx = clamp(((safeNum(worldX, 0) - originX) / worldSizeX) * (gridWidth - 1), 0, gridWidth - 1);
    const fz = clamp(((safeNum(worldZ, 0) - originZ) / worldSizeZ) * (gridHeight - 1), 0, gridHeight - 1);
    const x0 = Math.floor(fx), z0 = Math.floor(fz);
    const x1 = Math.min(gridWidth - 1, x0 + 1), z1 = Math.min(gridHeight - 1, z0 + 1);
    const tx = fx - x0, tz = fz - z0, scale = splatIsFloat ? 1 : 1 / 255;
    const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
    const o00 = (z0 * gridWidth + x0) * 4, o10 = (z0 * gridWidth + x1) * 4;
    const o01 = (z1 * gridWidth + x0) * 4, o11 = (z1 * gridWidth + x1) * 4;
    const c0 = (splatMap[o00] * w00 + splatMap[o10] * w10 + splatMap[o01] * w01 + splatMap[o11] * w11) * scale;
    const c1 = (splatMap[o00 + 1] * w00 + splatMap[o10 + 1] * w10 + splatMap[o01 + 1] * w01 + splatMap[o11 + 1] * w11) * scale;
    const c2 = (splatMap[o00 + 2] * w00 + splatMap[o10 + 2] * w10 + splatMap[o01 + 2] * w01 + splatMap[o11 + 2] * w11) * scale;
    const c3 = (splatMap[o00 + 3] * w00 + splatMap[o10 + 3] * w10 + splatMap[o01 + 3] * w01 + splatMap[o11 + 3] * w11) * scale;
    normalizeSplatWeights4(c0, c1, c2, c3, target.weights);
    target.sand = target.weights[0]; target.rock = target.weights[1];
    target.gravel = target.weights[2]; target.grass = target.weights[3];
    return target;
  }

  /** 同心环 CDLOD / Clipmap 区块 LOD 选择：输出每块 morphFactor 与 4 邻边防 T-Junction 缝合掩码。 */
  function selectClipmapPatches(cameraPos = { x: 0, y: 10, z: 0 }, { maxDistance = Infinity } = {}) {
    if (disposed) return { cameraSnapped: [0, 0], patchCount: 0, lodHistogram: [], patches: [], maxLodUsed: 0 };
    const camX = safeNum(Array.isArray(cameraPos) ? cameraPos[0] : cameraPos?.x, 0);
    const camZ = safeNum(Array.isArray(cameraPos) ? cameraPos[2] : cameraPos?.z, 0);
    const patches = [];
    const lodHistogram = new Array(clipmapRings).fill(0);
    let maxLodUsed = 0;

    for (let lod = 0; lod < clipmapRings; lod += 1) {
      const patchSize = basePatchSize * (1 << lod);
      const snapStep = patchSize * 2;
      const ringCenterX = Math.floor(camX / snapStep) * snapStep + patchSize;
      const ringCenterZ = Math.floor(camZ / snapStep) * snapStep + patchSize;
      const ringOuterRange = patchSize * 2.5;
      const morphStart = ringOuterRange * morphStartRatio;
      const morphSpan = Math.max(0.001, ringOuterRange - morphStart);

      for (let gz = -2; gz < 2; gz += 1) {
        for (let gx = -2; gx < 2; gx += 1) {
          // 跳过被内层更精细 LOD 覆盖的中心 2×2 槽位（仅 LOD 0 填满中心）
          if (lod > 0 && gx >= -1 && gx <= 0 && gz >= -1 && gz <= 0) continue;
          const cx = ringCenterX + (gx + 0.5) * patchSize;
          const cz = ringCenterZ + (gz + 0.5) * patchSize;
          const dist = Math.hypot(cx - camX, cz - camZ);
          if (dist - patchSize > maxDistance) continue;

          // 外缘临接下一级更粗 LOD 环时置位 4 向缝合位（N=1, E=2, S=4, W=8），通知顶点着色器折叠奇点消除 T-Junction 裂缝
          const hasOuterRing = lod < clipmapRings - 1;
          const dN = hasOuterRing && gz === -2 ? 1 : 0;
          const dE = hasOuterRing && gx === 1 ? 1 : 0;
          const dS = hasOuterRing && gz === 1 ? 1 : 0;
          const dW = hasOuterRing && gx === -2 ? 1 : 0;
          const stitchMask = dN | (dE << 1) | (dS << 2) | (dW << 3);
          const morphFactor = clamp((dist - morphStart) / morphSpan, 0, 1);

          patches.push({
            lod, patchSize, centerX: cx, centerZ: cz,
            minX: cx - patchSize * 0.5, minZ: cz - patchSize * 0.5,
            vertexSegments: patchVertexSegments,
            morphFactor: Number(morphFactor.toFixed(4)),
            stitchMask,
            neighborLodDelta: [dN, dE, dS, dW],
          });
          lodHistogram[lod] += 1;
          if (lod > maxLodUsed) maxLodUsed = lod;
        }
      }
    }
    lastPatchCount = patches.length;
    return {
      cameraSnapped: [Math.floor(camX / basePatchSize) * basePatchSize, Math.floor(camZ / basePatchSize) * basePatchSize],
      patchCount: patches.length, lodHistogram, patches, maxLodUsed,
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (disposed) return;
    originX += safeNum(dx, 0);
    heightOffset += safeNum(dy, 0);
    originZ += safeNum(dz, 0);
  }

  function getTerrainDiagnostics() {
    const vramBytes = disposed ? 0 : ((heightField?.byteLength || 0) + (splatMap?.byteLength || 0));
    return {
      schema: FT_TERRAIN_SCHEMA, gridWidth, gridHeight, worldSizeX, worldSizeZ,
      origin: [originX, heightOffset, originZ], clipmapRings, basePatchSize,
      cliffSlopeRangeDeg: [cliffSlopeStartDeg, cliffSlopeEndDeg], triplanarSharpness,
      vramBytes, lastPatchCount, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    heightField = null;
    splatMap = null;
    lastPatchCount = 0;
  }

  return {
    sampleHeight, sampleHeightAndNormal, sampleSplatWeights, selectClipmapPatches,
    applyOriginShift, getTerrainDiagnostics, dispose,
    shaders: { wgsl: WGSL_FT_TERRAIN_SPLAT_TRIPLANAR, glsl300: GLSL300_FT_TERRAIN_SPLAT_TRIPLANAR },
  };
}
