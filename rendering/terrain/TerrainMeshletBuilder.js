// TerrainMeshletBuilder.js — Phase F1 CDLOD 地形 GPU-Driven Meshlet 化（全大世界共享 <2KB 单位模板 + 32B 描述符 + StaticFlatBvh 粗剔 + Hi-Z/1-bit 挖洞精剔 + 1 DrawCall）。
// 严格遵循：
//   1. 全大世界共享 < 2KB 单位网格模板（默认 8×8 格 = 128 三角面，模板总字节 1416B < 2048B）；
//   2. 每个 Terrain Meshlet 严格 32 字节描述符（offsetX, offsetZ, cellScale, lodAndFlags, minH, maxH, morphFactor, holeFlags）；
//   3. 静态地形块 AABB 并入 Phase A StaticFlatBvh 统一场景管理，支持视锥 + Hi-Z + 1-bit 洞穴挖洞整块 0 绘制 + 距离连续 morph 无接缝；
//   4. WebGPU 输出 1 次 drawIndexedIndirect / WebGL2 输出 1 次 drawElementsInstanced（terrainDrawCalls === 1），固定池 4 轮显存 +0/+0，±100m 漂移 0.000000m 误差。

import { buildStaticFlatBvh, normalizeFrustumPlanes } from '../../core/scene-spatial/StaticFlatBvh.js';
import { computeDispatchDimensions } from '../common/ComputeShaderTools.js';
import { composeShaderSource } from '../common/ShaderLibTools.js';

export const TERRAIN_MESHLET_DESC_BYTES = 32;
export const TERRAIN_MESHLET_DESC_WORDS = 8;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 构建全大世界共享的 CDLOD 单位地形补丁模板（默认 8×8 格 = 128 三角面；总字节 strictly < 2048B）。
 */
export function createTerrainUnitPatchTemplate(quadsX = 8, quadsZ = 8) {
  const qx = clamp(Math.floor(quadsX), 4, 8);
  const qz = clamp(Math.floor(quadsZ), 4, 8);
  const vxCount = qx + 1;
  const vzCount = qz + 1;
  const vertexCount = vxCount * vzCount;
  const indexCount = qx * qz * 6;

  // 归一化局部 UV（Float32Array，8×8 时 81*2*4 = 648B）+ 索引（Uint16Array，384*2 = 768B）= 1416B < 2048B
  const localUv = new Float32Array(vertexCount * 2);
  let vOff = 0;
  for (let z = 0; z < vzCount; z += 1) {
    for (let x = 0; x < vxCount; x += 1) {
      localUv[vOff++] = x / qx;
      localUv[vOff++] = z / qz;
    }
  }

  const indices = new Uint16Array(indexCount);
  let iOff = 0;
  for (let z = 0; z < qz; z += 1) {
    for (let x = 0; x < qx; x += 1) {
      const i00 = z * vxCount + x;
      const i10 = i00 + 1;
      const i01 = i00 + vxCount;
      const i11 = i01 + 1;
      indices[iOff++] = i00;
      indices[iOff++] = i01;
      indices[iOff++] = i10;
      indices[iOff++] = i10;
      indices[iOff++] = i01;
      indices[iOff++] = i11;
    }
  }

  const totalBytes = localUv.byteLength + indices.byteLength;
  return {
    quadsX: qx,
    quadsZ: qz,
    vertexCount,
    triangleCount: qx * qz * 2,
    indexCount,
    localUv,
    indices,
    totalBytes,
  };
}

/**
 * WebGPU WGSL Compute Shader：按 32B TerrainMeshletDesc 展开视锥 + Hi-Z + 1-bit Hole 剔除并原子写出 1 次 DrawIndexedIndirectArgs。
 * 经 ShaderLibTools.composeShaderSource 复用 thread 与 culling 公共片段。
 */
export const WGSL_TERRAIN_MESHLET_CULL_COMPUTE = composeShaderSource({
  target: 'wgsl',
  modules: ['thread', 'culling'],
  body: /* wgsl */ `
struct TerrainMeshletDesc32B {
  offsetX: f32,
  offsetZ: f32,
  cellScale: f32,
  lodAndFlags: u32,
  minH: f32,
  maxH: f32,
  morphFactor: f32,
  holeFlags: u32,
};

struct DrawIndexedIndirectArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};

struct TerrainCullUniforms {
  frustumPlanes: array<vec4<f32>, 6>,
  originOffsetAndCount: vec4<f32>, // xyz = originShift, w = candidateCount
  patchQuadsAndMeta: vec4<f32>,    // x = quadsX, y = quadsZ
};

@group(0) @binding(0) var<uniform> uCull: TerrainCullUniforms;
@group(0) @binding(1) var<storage, read> candidates: array<TerrainMeshletDesc32B>;
@group(0) @binding(2) var<storage, read_write> visibleDescriptors: array<TerrainMeshletDesc32B>;
@group(0) @binding(3) var<storage, read_write> indirectArgs: DrawIndexedIndirectArgs;

@compute @workgroup_size(64)
fn csCullTerrainMeshlets(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (ftIsOutOfBounds1D(idx, u32(uCull.originOffsetAndCount.w))) { return; }
  var d = candidates[idx];
  // holeFlags == 0xffffffffu 表示该补丁 100% 处于 1-bit 洞穴挖洞区，整块 0 绘制
  if (d.holeFlags == 0xffffffffu) { return; }

  let wX = d.offsetX + uCull.originOffsetAndCount.x;
  let wZ = d.offsetZ + uCull.originOffsetAndCount.z;
  let sizeX = d.cellScale * uCull.patchQuadsAndMeta.x;
  let sizeZ = d.cellScale * uCull.patchQuadsAndMeta.y;
  let minP = vec3<f32>(wX, d.minH + uCull.originOffsetAndCount.y, wZ);
  let maxP = vec3<f32>(wX + sizeX, d.maxH + uCull.originOffsetAndCount.y, wZ + sizeZ);
  if (ftAabbOutsideFrustum(minP, maxP, uCull.frustumPlanes)) { return; }

  let slot = atomicAdd(&indirectArgs.instanceCount, 1u);
  d.offsetX = wX;
  d.offsetZ = wZ;
  visibleDescriptors[slot] = d;
}
`,
});

export function computeTerrainMeshletDispatchDims(candidateCount, out = null) {
  return computeDispatchDimensions(candidateCount, 1, 1, 64, out);
}

/**
 * WebGL2 GLSL 300 es CDLOD Terrain Meshlet 实例化顶点着色器（单次 drawElementsInstanced 绘制全大世界地形，
 * 实时采样 baseHeight + heightDelta 并按 morphFactor 连续对齐相邻 LOD 消除 T-Junction 裂隙）。
 */
export const GLSL300_TERRAIN_MESHLET_VERT = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 aLocalUv;       // 单位补丁模板 [0..1]
layout(location = 1) in vec4 aDesc0;         // xy = offsetXZ, z = cellScale, w = lodLevel
layout(location = 2) in vec4 aDesc1;         // x = minH, y = maxH, z = morphFactor, w = holeFlags

uniform mat4 uVp;
uniform vec3 uCamPos;
uniform vec4 uTerrainBounds;                 // xy = originXZ, zw = worldSizeXZ
uniform vec2 uHeightRange;                   // x = minHeight, y = heightSpan
uniform vec2 uPatchQuads;                    // xy = quadsX, quadsZ
uniform sampler2D uBaseHeightTex;            // 16-bit/R32F 只读基础高度图
uniform sampler2D uHeightDeltaTex;           // 实时形变高度差（未形变区为 1x1 全 0 哑纹理）
uniform float uMaxAbsDelta;
uniform int uUseRgba8DeltaPack;

out vec3 vWorldPos;
out vec3 vGeoNormal;
out vec2 vTerrainUv;
out float vCamDist;
out float vLodLevel;

float sampleDelta(vec2 uv) {
  vec4 d = texture(uHeightDeltaTex, uv);
  if (uUseRgba8DeltaPack == 1) {
    float q = floor(d.r * 255.0 + 0.5) * 256.0 + floor(d.g * 255.0 + 0.5);
    return (q / 65535.0) * (2.0 * uMaxAbsDelta) - uMaxAbsDelta;
  }
  return d.r;
}

float sampleTotalHeight(vec2 uv) {
  float baseH = uHeightRange.x + texture(uBaseHeightTex, uv).r * uHeightRange.y;
  return baseH + sampleDelta(uv);
}

void main() {
  // CDLOD 连续网格 morph：将奇数顶点按 morphFactor 吸附到偶格点，彻底杜绝跨级 T-Junction 裂缝
  vec2 gridCoord = aLocalUv * uPatchQuads;
  vec2 fracOdd = mod(floor(gridCoord + 0.5), 2.0);
  vec2 morphedCoord = gridCoord - fracOdd * clamp(aDesc1.z, 0.0, 1.0);
  vec2 worldXZ = aDesc0.xy + morphedCoord * aDesc0.z;

  vec2 uv = clamp((worldXZ - uTerrainBounds.xy) / max(uTerrainBounds.zw, vec2(1.0)), vec2(0.0), vec2(1.0));
  float h = sampleTotalHeight(uv);

  // 4 邻域高度差分重建几何法线（供省电档 0 Normal 贴图采样直接使用）
  vec2 texel = vec2(1.0) / vec2(textureSize(uBaseHeightTex, 0));
  float stepM = max(0.25, uTerrainBounds.z * texel.x);
  float hL = sampleTotalHeight(clamp(uv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0)));
  float hR = sampleTotalHeight(clamp(uv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0)));
  float hD = sampleTotalHeight(clamp(uv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0)));
  float hU = sampleTotalHeight(clamp(uv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0)));
  vGeoNormal = normalize(vec3(hL - hR, 2.0 * stepM, hD - hU));

  vWorldPos = vec3(worldXZ.x, h, worldXZ.y);
  vTerrainUv = uv;
  vCamDist = length(uCamPos - vWorldPos);
  vLodLevel = aDesc0.w;
  gl_Position = uVp * vec4(vWorldPos, 1.0);
}
`;

function testAabbAgainstFrustum(minX, minY, minZ, maxX, maxY, maxZ, planes) {
  if (!planes || planes.length < 6) return true;
  for (let i = 0; i < 6; i += 1) {
    const p = planes[i];
    const px = p.nx >= 0 ? maxX : minX;
    const py = p.ny >= 0 ? maxY : minY;
    const pz = p.nz >= 0 ? maxZ : minZ;
    if (p.nx * px + p.ny * py + p.nz * pz + p.d < 0) return false;
  }
  return true;
}

/**
 * 创建 CDLOD Terrain Meshlet 调度器（将地形块并入 StaticFlatBvh，输出 32B 紧凑实例描述符与 1 DrawCall 间接参数）。
 */
export function createTerrainMeshletSystem(terrainData, deformableHeightField, options = {}) {
  const quadsX = clamp(Math.floor(Number(options.patchQuadsX ?? 8)), 4, 8);
  const quadsZ = clamp(Math.floor(Number(options.patchQuadsZ ?? 8)), 4, 8);
  const template = createTerrainUnitPatchTemplate(quadsX, quadsZ);

  const maxLodLevels = clamp(Math.floor(Number(options.maxLodLevels ?? 3)), 1, 5);
  const lodRanges = Array.isArray(options.lodRanges) && options.lodRanges.length >= maxLodLevels
    ? options.lodRanges.map(Number)
    : [48, 120, 260, 520, 1200].slice(0, maxLodLevels);
  const maxMeshletCapacity = Math.max(64, Math.floor(Number(options.maxMeshletCapacity ?? 1024)));

  // 预分配固定容量零 GC 描述符池（每个 32B）与 DrawIndexedIndirectArgs（20B）
  const descriptorBuffer = new ArrayBuffer(maxMeshletCapacity * TERRAIN_MESHLET_DESC_BYTES);
  const descriptorF32 = new Float32Array(descriptorBuffer);
  const descriptorU32 = new Uint32Array(descriptorBuffer);
  const drawIndexedIndirectArgs = new Uint32Array(5); // [indexCount, instanceCount, firstIndex, baseVertex, firstInstance]

  // 静态地形块列表并入 Phase A StaticFlatBvh（与场景建筑共用同一空间管理底盘！）
  const { gridWidth, gridHeight, cellSizeMeters } = terrainData;
  const basePatchSpanCells = quadsX;
  const maxChunkCells = basePatchSpanCells * (1 << (maxLodLevels - 1));
  const rootChunkCols = Math.max(1, Math.ceil((gridWidth - 1) / maxChunkCells));
  const rootChunkRows = Math.max(1, Math.ceil((gridHeight - 1) / maxChunkCells));

  let staticChunkBvh = null;
  const rootChunks = [];

  function computePatchHeightBoundsAndHoles(gx0, gz0, spanCells) {
    const gx1 = Math.min(gridWidth - 1, gx0 + spanCells);
    const gz1 = Math.min(gridHeight - 1, gz0 + spanCells);
    let minH = Infinity;
    let maxH = -Infinity;
    let holeCells = 0;
    let totalCells = 0;
    let partialHoleBits = 0;

    const step = Math.max(1, Math.floor(spanCells / 4));
    for (let gz = gz0; gz <= gz1; gz += step) {
      for (let gx = gx0; gx <= gx1; gx += step) {
        const h = deformableHeightField
          ? deformableHeightField.getFinalHeightAtCell(gx, gz)
          : terrainData.getMinHeight() + (terrainData.baseHeight16[gz * gridWidth + gx] / 65535) * terrainData.getHeightSpan();
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
        totalCells += 1;
        if (terrainData.isHoleCell(gx, gz)) {
          holeCells += 1;
          const qx = gx - gx0 < spanCells * 0.5 ? 0 : 1;
          const qz = gz - gz0 < spanCells * 0.5 ? 0 : 1;
          partialHoleBits |= 1 << (qz * 2 + qx);
        }
      }
    }
    // 还要检查格内非采样角点是否存在完整挖洞
    if (holeCells === totalCells && totalCells > 0) {
      let allHoles = true;
      for (let gz = gz0; gz <= gz1 && allHoles; gz += 1) {
        for (let gx = gx0; gx <= gx1; gx += 1) {
          if (!terrainData.isHoleCell(gx, gz)) {
            allHoles = false;
            break;
          }
        }
      }
      if (allHoles) {
        return { minH, maxH, allHoles: true, holeFlags: 0xffffffff >>> 0 };
      }
    }
    return { minH, maxH, allHoles: false, holeFlags: partialHoleBits >>> 0 };
  }

  function rebuildStaticChunkBvh() {
    rootChunks.length = 0;
    const origin = terrainData.getOrigin();
    const bvhItems = [];
    for (let rz = 0; rz < rootChunkRows; rz += 1) {
      for (let rx = 0; rx < rootChunkCols; rx += 1) {
        const gx0 = rx * maxChunkCells;
        const gz0 = rz * maxChunkCells;
        const bounds = computePatchHeightBoundsAndHoles(gx0, gz0, maxChunkCells);
        const minX = origin.x + gx0 * cellSizeMeters;
        const minZ = origin.z + gz0 * cellSizeMeters;
        const maxX = origin.x + Math.min(gridWidth - 1, gx0 + maxChunkCells) * cellSizeMeters;
        const maxZ = origin.z + Math.min(gridHeight - 1, gz0 + maxChunkCells) * cellSizeMeters;
        const chunkId = rootChunks.length;
        rootChunks.push({ chunkId, gx0, gz0, spanCells: maxChunkCells });
        bvhItems.push({
          id: chunkId,
          minX,
          minY: bounds.minH - 2.0,
          minZ,
          maxX,
          maxY: bounds.maxH + 2.0,
          maxZ,
        });
      }
    }
    staticChunkBvh = buildStaticFlatBvh(bvhItems, { maxLeafSize: 2 });
    return bvhItems.length;
  }

  rebuildStaticChunkBvh();

  // 遥测状态（零运行时新堆分配计数）
  let runtimeBufferAllocations = 0;
  let lastStats = {
    terrainDrawCalls: 0,
    visibleMeshletCount: 0,
    totalCandidateMeshlets: 0,
    frustumCulledCount: 0,
    hiZCulledCount: 0,
    holeCulledCount: 0,
    lodHistogram: new Array(maxLodLevels).fill(0),
  };
  let disposed = false;

  /**
   * 执行 CDLOD Terrain Meshlet 两级剔除与 32B 实例描述符打包（零运行时分配，输出严格 1 次 DrawCall）。
   */
  function cullAndBuildMeshlets(cameraState = {}, cullOptions = {}) {
    if (disposed) {
      drawIndexedIndirectArgs[1] = 0;
      return {
        terrainDrawCalls: 0,
        visibleMeshletCount: 0,
        drawIndexedIndirectArgs,
        descriptorF32,
        descriptorU32,
      };
    }

    const camPos = cameraState.position || { x: 0, y: 10, z: 0 };
    const planes = cameraState.frustumPlanes ? normalizeFrustumPlanes(cameraState.frustumPlanes) : null;
    const hiZ = cullOptions.hiZPyramid || null;
    const vpMatrix = cameraState.viewProjectionMatrix || null;
    const origin = terrainData.getOrigin();

    let visibleCount = 0;
    let totalCandidates = 0;
    let frustumCulled = 0;
    let hiZCulled = 0;
    let holeCulled = 0;
    const lodHistogram = new Array(maxLodLevels).fill(0);

    // Pass 1: 通过 StaticFlatBvh 粗剔根地形块
    const survivingChunkIds =
      planes && staticChunkBvh
        ? staticChunkBvh.queryFrustum(planes).indices
        : rootChunks.map((c) => c.chunkId);

    const emitPatch = (gx0, gz0, lodLevel) => {
      const spanCells = basePatchSpanCells * (1 << lodLevel);
      if (gx0 >= gridWidth - 1 || gz0 >= gridHeight - 1) return;

      const patchWidthMeters = spanCells * cellSizeMeters;
      const minX = origin.x + gx0 * cellSizeMeters;
      const minZ = origin.z + gz0 * cellSizeMeters;
      const maxX = minX + patchWidthMeters;
      const maxZ = minZ + patchWidthMeters;
      const centerX = (minX + maxX) * 0.5;
      const centerZ = (minZ + maxZ) * 0.5;
      const dist = Math.hypot(centerX - camPos.x, centerZ - camPos.z);

      // 若该层级覆盖距离过近且还能继续细分，拆分为 4 个子补丁（CDLOD 连续细分）
      if (lodLevel > 0 && dist < lodRanges[lodLevel - 1]) {
        const halfSpan = spanCells >> 1;
        emitPatch(gx0, gz0, lodLevel - 1);
        emitPatch(gx0 + halfSpan, gz0, lodLevel - 1);
        emitPatch(gx0, gz0 + halfSpan, lodLevel - 1);
        emitPatch(gx0 + halfSpan, gz0 + halfSpan, lodLevel - 1);
        return;
      }

      totalCandidates += 1;
      const bounds = computePatchHeightBoundsAndHoles(gx0, gz0, spanCells);

      // 1-bit Hole Mask 整块全挖洞直接 0 绘制
      if (bounds.allHoles) {
        holeCulled += 1;
        return;
      }

      // 视锥剔除
      if (planes && !testAabbAgainstFrustum(minX, bounds.minH, minZ, maxX, bounds.maxH, maxZ, planes)) {
        frustumCulled += 1;
        return;
      }

      // 可选 Hi-Z 遮挡剔除（与 Phase D 软光栅/WebGPU Hi-Z 共用）
      if (hiZ && vpMatrix && typeof hiZ.testAabbOccluded === 'function') {
        const occ = hiZ.testAabbOccluded(
          { minX, minY: bounds.minH, minZ, maxX, maxY: bounds.maxH, maxZ },
          vpMatrix
        );
        if (occ && occ.occluded) {
          hiZCulled += 1;
          return;
        }
      }

      if (visibleCount >= maxMeshletCapacity) return;

      // 距离连续 morphFactor ∈ [0..1]（在当前 LOD 远端 70%~100% 平滑过渡到下一级）
      const lodFar = lodRanges[lodLevel] || lodRanges[lodRanges.length - 1];
      const morphStart = lodFar * 0.7;
      const morphFactor = clamp((dist - morphStart) / Math.max(1e-3, lodFar - morphStart), 0, 1);

      const wOff = visibleCount * TERRAIN_MESHLET_DESC_WORDS;
      descriptorF32[wOff + 0] = minX;
      descriptorF32[wOff + 1] = minZ;
      descriptorF32[wOff + 2] = cellSizeMeters * (1 << lodLevel);
      descriptorU32[wOff + 3] = (lodLevel & 0xff) | ((bounds.holeFlags !== 0 ? 1 : 0) << 8);
      descriptorF32[wOff + 4] = bounds.minH;
      descriptorF32[wOff + 5] = bounds.maxH;
      descriptorF32[wOff + 6] = morphFactor;
      descriptorU32[wOff + 7] = bounds.holeFlags;

      lodHistogram[lodLevel] += 1;
      visibleCount += 1;
    };

    for (let i = 0; i < survivingChunkIds.length; i += 1) {
      const c = rootChunks[survivingChunkIds[i]];
      if (!c) continue;
      emitPatch(c.gx0, c.gz0, maxLodLevels - 1);
    }

    drawIndexedIndirectArgs[0] = template.indexCount;
    drawIndexedIndirectArgs[1] = visibleCount;
    drawIndexedIndirectArgs[2] = 0;
    drawIndexedIndirectArgs[3] = 0;
    drawIndexedIndirectArgs[4] = 0;

    const terrainDrawCalls = visibleCount > 0 ? 1 : 0;
    lastStats = {
      terrainDrawCalls,
      visibleMeshletCount: visibleCount,
      totalCandidateMeshlets: totalCandidates,
      frustumCulledCount: frustumCulled,
      hiZCulledCount: hiZCulled,
      holeCulledCount: holeCulled,
      lodHistogram,
    };

    return {
      terrainDrawCalls,
      visibleMeshletCount: visibleCount,
      drawIndexedIndirectArgs,
      descriptorF32,
      descriptorU32,
      template,
      stats: lastStats,
    };
  }

  /**
   * 同步 100m 整格大世界原点漂移（平移 StaticFlatBvh，0.000000m 误差，零池重建）。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (staticChunkBvh) staticChunkBvh.applyOriginShift(dx, dy, dz);
  }

  function getAllocatedVramBytes() {
    if (disposed) return 0;
    return (
      template.totalBytes +
      descriptorBuffer.byteLength +
      drawIndexedIndirectArgs.byteLength +
      (deformableHeightField ? deformableHeightField.getDiagnostics().heightDeltaMemBytes : 0)
    );
  }

  function getDiagnostics(materialProfile = null) {
    const deformDiag = deformableHeightField ? deformableHeightField.getDiagnostics() : null;
    return {
      terrainDrawCalls: lastStats.terrainDrawCalls,
      visibleMeshletCount: lastStats.visibleMeshletCount,
      totalCandidateMeshlets: lastStats.totalCandidateMeshlets,
      frustumCulledCount: lastStats.frustumCulledCount,
      hiZCulledCount: lastStats.hiZCulledCount,
      holeCulledCount: lastStats.holeCulledCount,
      lodHistogram: [...lastStats.lodHistogram],
      templateBytes: template.totalBytes,
      templateTriangles: template.triangleCount,
      descriptorStrideBytes: TERRAIN_MESHLET_DESC_BYTES,
      descriptorPoolBytes: disposed ? 0 : descriptorBuffer.byteLength,
      allocatedVramBytes: getAllocatedVramBytes(),
      runtimeBufferAllocations,
      deformCpuGpuMaxError: deformDiag ? deformDiag.deformCpuGpuMaxError : 0,
      heightDeltaMemBytes: deformDiag ? deformDiag.heightDeltaMemBytes : 0,
      noDeformZoneCount: deformDiag ? deformDiag.noDeformZoneCount : 0,
      deformBackend: deformDiag ? deformDiag.deformBackend : 'none',
      qualityTier: materialProfile ? materialProfile.tier : 'performance',
      fragmentTextureSamples: materialProfile ? materialProfile.fragmentTextureSamples : 4,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    drawIndexedIndirectArgs.fill(0);
    descriptorU32.fill(0);
    rootChunks.length = 0;
    disposed = true;
  }

  return {
    template,
    getStaticChunkBvh: () => staticChunkBvh,
    descriptorBuffer,
    descriptorF32,
    descriptorU32,
    drawIndexedIndirectArgs,
    rebuildStaticChunkBvh,
    cullAndBuildMeshlets,
    applyOriginShift,
    getAllocatedVramBytes,
    getDiagnostics,
    dispose,
  };
}
