// MeshletCullingReference.js — 与 WGSL / TSL Compute Shader 100% 同源的纯数学参考剔除内核。
// 职责：
//   1. 从列主序 ViewProjection 矩阵提取并归一化 6 个内向视锥平面（Gribb-Hartmann 算法，兼容 WebGPU [0,1] 与 WebGL [-1,1] 深度）。
//   2. 执行与 GPU Compute Shader 完全等价的 Meshlet 视锥球体剔除、背面法线锥剔除与原子压缩写入模拟。
//   3. 兼顾两大用途：① Node 单元测试 100% 校验剔除数学正确性与零漏剔；② WebGL2 保底轨道下的 CPU 同口径剔除与实时统计对比。

import {
  GPU_LAYOUT_STRIDES,
  MATERIAL_BUCKETS,
  MESHLET_FIXED_INDEX_COUNT,
  MESHLET_FLAGS,
} from './GpuDrivenContracts.js';

/**
 * 从列主序 4x4 ViewProjection 矩阵提取 6 个归一化内向视锥平面 [nx, ny, nz, d] * 6 (24 floats)。
 * 判定准则：dot(n, p) + d >= -radius 则球体在平面内侧（可见）。
 * @param {Float32Array | number[]} vpMat16 - 列主序 4x4 视图投影矩阵。
 * @param {boolean} [isZeroToOneDepth=false] - WebGPU NDC Z ∈ [0,1] 传 true，OpenGL/WebGL NDC Z ∈ [-1,1] 传 false。
 * @returns {Float32Array} 24 个 float（6 个平面 × 4 分量）。
 */
export function extractFrustumPlanesFromMatrix(vpMat16, isZeroToOneDepth = false) {
  if (!vpMat16 || vpMat16.length !== 16) {
    throw new Error('extractFrustumPlanesFromMatrix 需要长度 16 的列主序矩阵');
  }

  // 列主序矩阵第 r 行元素：row(r) = [m[r], m[4+r], m[8+r], m[12+r]]
  const m = vpMat16;
  const r0x = m[0], r0y = m[4], r0z = m[8],  r0w = m[12];
  const r1x = m[1], r1y = m[5], r1z = m[9],  r1w = m[13];
  const r2x = m[2], r2y = m[6], r2z = m[10], r2w = m[14];
  const r3x = m[3], r3y = m[7], r3z = m[11], r3w = m[15];

  const rawPlanes = [
    [r3x + r0x, r3y + r0y, r3z + r0z, r3w + r0w], // Left
    [r3x - r0x, r3y - r0y, r3z - r0z, r3w - r0w], // Right
    [r3x + r1x, r3y + r1y, r3z + r1z, r3w + r1w], // Bottom
    [r3x - r1x, r3y - r1y, r3z - r1z, r3w - r1w], // Top
    isZeroToOneDepth
      ? [r2x, r2y, r2z, r2w]                       // Near (WebGPU z >= 0)
      : [r3x + r2x, r3y + r2y, r3z + r2z, r3w + r2w], // Near (WebGL z >= -w)
    [r3x - r2x, r3y - r2y, r3z - r2z, r3w - r2w], // Far
  ];

  const planes = new Float32Array(24);
  for (let i = 0; i < 6; i += 1) {
    const [a, b, c, d] = rawPlanes[i];
    const len = Math.hypot(a, b, c) || 1;
    planes[i * 4 + 0] = a / len;
    planes[i * 4 + 1] = b / len;
    planes[i * 4 + 2] = c / len;
    planes[i * 4 + 3] = d / len;
  }
  return planes;
}

/**
 * 检测世界空间包围球是否与视锥体相交（或完全在内部）。
 */
export function testSphereInFrustum(cx, cy, cz, radius, frustumPlanes24) {
  for (let i = 0; i < 6; i += 1) {
    const base = i * 4;
    const dist =
      frustumPlanes24[base + 0] * cx +
      frustumPlanes24[base + 1] * cy +
      frustumPlanes24[base + 2] * cz +
      frustumPlanes24[base + 3];
    if (dist < -radius) {
      return false;
    }
  }
  return true;
}

/**
 * 背面法线锥剔除（精确球体半径补偿版，与 meshoptimizer / WGSL Compute 严格一致）：
 * 返回 true 表示至少存在朝向相机的可能（保留绘制），false 表示 100% 背面（整块剔除）。
 */
export function testBackfaceConeVisible(
  worldCx,
  worldCy,
  worldCz,
  worldRadius,
  worldAxisX,
  worldAxisY,
  worldAxisZ,
  coneCutoff,
  cameraPosition
) {
  // cutoff >= 0.999（双面/动态蒙皮/大张角 Meshlet）永不做背面剔除
  if (coneCutoff >= 0.999) return true;

  const dx = worldCx - cameraPosition.x;
  const dy = worldCy - cameraPosition.y;
  const dz = worldCz - cameraPosition.z;
  const dist = Math.hypot(dx, dy, dz);
  // 相机位于包围球内部或紧贴时不可剔除
  if (dist <= worldRadius + 1e-4) return true;

  const dotVal = (dx * worldAxisX + dy * worldAxisY + dz * worldAxisZ) / dist;
  // 若 dot(normalize(center - cam), axis) >= cutoff + radius / dist 则块内 100% 三角形背对相机
  return dotVal < coneCutoff + worldRadius / dist;
}

/**
 * 对打包好的场景缓冲池执行与 WGSL Compute Shader 完全同源的剔除与紧凑写入模拟，
 * 输出每个材质桶的 visibleWorkList、模拟填充的 indirectArgs 与详细剔除统计。
 */
export function cullMeshletWorkListCpuReference(packedPool, cameraState, options = {}) {
  const frustumPlanes =
    cameraState.frustumPlanes ||
    extractFrustumPlanesFromMatrix(
      cameraState.viewProjectionMatrix,
      Boolean(cameraState.isZeroToOneDepth)
    );
  const camPos = cameraState.position || { x: 0, y: 0, z: 0 };
  const enableFrustumCulling = options.enableFrustumCulling !== false;
  const enableBackfaceConeCulling = options.enableBackfaceConeCulling !== false;

  const visibleByBucket = {};
  const indirectArgsByBucket = {};

  let totalActiveWorkItems = 0;
  let totalVisibleMeshlets = 0;
  let totalVisibleTriangles = 0;
  let totalActiveTriangles = 0;
  let frustumCulledCount = 0;
  let backfaceConeCulledCount = 0;
  let activeDrawCalls = 0;

  const instF = packedPool.instanceDescriptorFloats;
  const instW = packedPool.instanceDescriptorWords;
  const mletF = packedPool.meshletDescriptorFloats;
  const mletW = packedPool.meshletDescriptorWords;

  for (const bucketId of Object.values(MATERIAL_BUCKETS)) {
    const workEntry = packedPool.workListsByBucket[bucketId];
    const workCount = workEntry ? workEntry.workCount : 0;
    const workData = workEntry ? workEntry.data : null;

    const visiblePairs = [];
    const sortableEntries = [];

    for (let i = 0; i < workCount; i += 1) {
      totalActiveWorkItems += 1;
      const instanceIdx = workData[i * 2 + 0];
      const meshletIdx = workData[i * 2 + 1];

      const iBase = instanceIdx * GPU_LAYOUT_STRIDES.INSTANCE_DESCRIPTOR_WORDS;
      const mBase = meshletIdx * GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_WORDS;

      const triCount = mletW[mBase + 10];
      totalActiveTriangles += triCount;

      // 变换包围球到世界空间
      const lx = mletF[mBase + 0];
      const ly = mletF[mBase + 1];
      const lz = mletF[mBase + 2];
      const localRadius = mletF[mBase + 3];

      const wx = instF[iBase + 0] * lx + instF[iBase + 4] * ly + instF[iBase + 8] * lz + instF[iBase + 12];
      const wy = instF[iBase + 1] * lx + instF[iBase + 5] * ly + instF[iBase + 9] * lz + instF[iBase + 13];
      const wz = instF[iBase + 2] * lx + instF[iBase + 6] * ly + instF[iBase + 10] * lz + instF[iBase + 14];
      const maxScale = instF[iBase + 20];
      const animPad = instF[iBase + 21];
      const worldRadius = localRadius * maxScale + animPad;

      if (enableFrustumCulling && !testSphereInFrustum(wx, wy, wz, worldRadius, frustumPlanes)) {
        frustumCulledCount += 1;
        continue;
      }

      const instFlags = instW[iBase + 19];
      const mletFlags = mletW[mBase + 11];
      const combinedFlags = instFlags | mletFlags;
      const skipCone =
        !enableBackfaceConeCulling ||
        Boolean(combinedFlags & (MESHLET_FLAGS.IS_SKINNED | MESHLET_FLAGS.DOUBLE_SIDED));

      if (!skipCone) {
        const ax = mletF[mBase + 4];
        const ay = mletF[mBase + 5];
        const az = mletF[mBase + 6];
        const cutoff = mletF[mBase + 7];
        if (cutoff < 0.999) {
          let wax = instF[iBase + 0] * ax + instF[iBase + 4] * ay + instF[iBase + 8] * az;
          let way = instF[iBase + 1] * ax + instF[iBase + 5] * ay + instF[iBase + 9] * az;
          let waz = instF[iBase + 2] * ax + instF[iBase + 6] * ay + instF[iBase + 10] * az;
          const aLen = Math.hypot(wax, way, waz) || 1;
          wax /= aLen;
          way /= aLen;
          waz /= aLen;
          if (!testBackfaceConeVisible(wx, wy, wz, worldRadius, wax, way, waz, cutoff, camPos)) {
            backfaceConeCulledCount += 1;
            continue;
          }
        }
      }

      totalVisibleMeshlets += 1;
      totalVisibleTriangles += triCount;

      // 预留标准排序透明桶：按到相机距离平方降序（远→近）排序
      if (bucketId === MATERIAL_BUCKETS.TRANSPARENT_ALPHA_SORTED) {
        const dx = wx - camPos.x;
        const dy = wy - camPos.y;
        const dz = wz - camPos.z;
        sortableEntries.push({
          instanceIdx,
          meshletIdx,
          distSq: dx * dx + dy * dy + dz * dz,
        });
      } else {
        visiblePairs.push(instanceIdx, meshletIdx);
      }
    }

    if (bucketId === MATERIAL_BUCKETS.TRANSPARENT_ALPHA_SORTED && sortableEntries.length > 0) {
      sortableEntries.sort((a, b) => b.distSq - a.distSq);
      for (const entry of sortableEntries) {
        visiblePairs.push(entry.instanceIdx, entry.meshletIdx);
      }
    }

    const visibleCount = visiblePairs.length / 2;
    if (visibleCount > 0) activeDrawCalls += 1;

    visibleByBucket[bucketId] = {
      visibleCount,
      data: new Uint32Array(visiblePairs),
    };
    indirectArgsByBucket[bucketId] = new Uint32Array([
      MESHLET_FIXED_INDEX_COUNT,
      visibleCount,
      0,
      0,
    ]);
  }

  const totalRegistered = packedPool.totalRegisteredWorkItems || 0;
  const totalCulled = (packedPool.cellCulledWorkItems || 0) + frustumCulledCount + backfaceConeCulledCount;

  return {
    visibleByBucket,
    indirectArgsByBucket,
    stats: {
      totalRegisteredWorkItems: totalRegistered,
      cellCulledWorkItems: packedPool.cellCulledWorkItems || 0,
      totalActiveWorkItems,
      totalVisibleMeshlets,
      frustumCulledCount,
      backfaceConeCulledCount,
      cullRatio: totalRegistered > 0 ? Number((totalCulled / totalRegistered).toFixed(4)) : 0,
      activeCullRatio:
        totalActiveWorkItems > 0
          ? Number(((totalActiveWorkItems - totalVisibleMeshlets) / totalActiveWorkItems).toFixed(4))
          : 0,
      totalActiveTriangles,
      totalVisibleTriangles,
      indirectDrawCalls: activeDrawCalls,
    },
  };
}
