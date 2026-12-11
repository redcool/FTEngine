// MeshletBuilder.js — 纯 JS 3D 莫顿码空间聚类 Meshlet 切分器 + Ritter 包围球 + 背面法线锥计算器。
// 职责：
//   1. 零 DOM / WebGL / npm 依赖，离线 Node CLI、浏览器主线程或 Web Worker 均可无缝运行。
//   2. 使用 3D Morton (Z-Order) 空间曲线对三角形重心排序聚类，按固定 64-Tri (192 索引槽位，不足补退化三角形) 切分为紧凑 Meshlet，
//      确保空间局部性极高、包围球半径紧凑且背面法线锥剔除率高。
//   3. 为静态网格精确计算背面法线锥 (axis, cutoff=sin(halfAngle))；对动态蒙皮角色 (isSkinned) 与双面材质 (doubleSided) 自动设 cutoff=1.0 跳过背面剔除，
//      并为动态角色附加保守动作包络半径 animPadMeters 杜绝挥臂裁切闪烁。

import {
  GPU_LAYOUT_STRIDES,
  MATERIAL_BUCKETS,
  MESHLET_FIXED_INDEX_COUNT,
  MESHLET_FLAGS,
  MESHLET_MAX_TRIANGLES,
  resolveMaterialBucket,
} from './GpuDrivenContracts.js';

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

/**
 * 将 10-bit 无符号整数按位展开，用于生成 30-bit 3D 莫顿空间编码（Z-Order 空间局部性排序）。
 */
function expandBits10(v) {
  let x = v & 0x3ff;
  x = (x | (x << 16)) & 0x030000ff;
  x = (x | (x << 8)) & 0x0300f00f;
  x = (x | (x << 4)) & 0x030c30c3;
  x = (x | (x << 2)) & 0x09249249;
  return x >>> 0;
}

function encodeMorton3D(nx, ny, nz) {
  const ix = Math.min(1023, Math.max(0, Math.floor(nx * 1023)));
  const iy = Math.min(1023, Math.max(0, Math.floor(ny * 1023)));
  const iz = Math.min(1023, Math.max(0, Math.floor(nz * 1023)));
  return ((expandBits10(ix) << 2) | (expandBits10(iy) << 1) | expandBits10(iz)) >>> 0;
}

/**
 * 当输入网格缺少顶点法线时自动按面积加权计算平滑顶点法线。
 */
function computeSmoothVertexNormals(positions, indices) {
  const vertCount = Math.floor(positions.length / 3);
  const normals = new Float32Array(vertCount * 3);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i] * 3;
    const i1 = indices[i + 1] * 3;
    const i2 = indices[i + 2] * 3;
    const ax = positions[i1] - positions[i0];
    const ay = positions[i1 + 1] - positions[i0 + 1];
    const az = positions[i1 + 2] - positions[i0 + 2];
    const bx = positions[i2] - positions[i0];
    const by = positions[i2 + 1] - positions[i0 + 1];
    const bz = positions[i2 + 2] - positions[i0 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    normals[i0] += nx; normals[i0 + 1] += ny; normals[i0 + 2] += nz;
    normals[i1] += nx; normals[i1 + 1] += ny; normals[i1 + 2] += nz;
    normals[i2] += nx; normals[i2 + 1] += ny; normals[i2 + 2] += nz;
  }
  for (let v = 0; v < vertCount; v += 1) {
    const base = v * 3;
    const len = Math.hypot(normals[base], normals[base + 1], normals[base + 2]);
    if (len > 1e-6) {
      normals[base] /= len;
      normals[base + 1] /= len;
      normals[base + 2] /= len;
    } else {
      normals[base] = 0;
      normals[base + 1] = 1;
      normals[base + 2] = 0;
    }
  }
  return normals;
}

/**
 * 计算点集的 Ritter 紧致包围球（严格保证覆盖全部顶点，无漏包）。
 */
function computeBoundingSphereFromVertexIndices(positions, uniqueVertexIndices, extraRadiusPad = 0) {
  if (uniqueVertexIndices.length === 0) {
    return { x: 0, y: 0, z: 0, radius: Math.max(0.01, extraRadiusPad) };
  }

  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (let i = 0; i < uniqueVertexIndices.length; i += 1) {
    const b = uniqueVertexIndices[i] * 3;
    const x = positions[b];
    const y = positions[b + 1];
    const z = positions[b + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  let cx = (minX + maxX) * 0.5;
  let cy = (minY + maxY) * 0.5;
  let cz = (minZ + maxZ) * 0.5;
  let radiusSq = 0;

  for (let i = 0; i < uniqueVertexIndices.length; i += 1) {
    const b = uniqueVertexIndices[i] * 3;
    const dx = positions[b] - cx;
    const dy = positions[b + 1] - cy;
    const dz = positions[b + 2] - cz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > radiusSq) radiusSq = d2;
  }

  // 一轮 Ritter 迭代微调，进一步收紧非对称包围球
  let radius = Math.sqrt(radiusSq);
  for (let i = 0; i < uniqueVertexIndices.length; i += 1) {
    const b = uniqueVertexIndices[i] * 3;
    const dx = positions[b] - cx;
    const dy = positions[b + 1] - cy;
    const dz = positions[b + 2] - cz;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > radius && dist > 1e-6) {
      const nextRadius = (radius + dist) * 0.5;
      const shift = (nextRadius - radius) / dist;
      cx += dx * shift;
      cy += dy * shift;
      cz += dz * shift;
      radius = nextRadius;
    }
  }

  // 保守微增 1e-4 消除浮点边界抖动，动态角色叠加 animPadMeters
  return {
    x: cx,
    y: cy,
    z: cz,
    radius: radius + 1e-4 + Math.max(0, extraRadiusPad),
  };
}

/**
 * 计算单个 Meshlet 的背面法线锥 (axis, cutoff = sin(halfAngle))。
 * 若全部三角面法线张角 >= 85° 或属于双面/动态蒙皮，返回 cutoff = 1.0 表示不可做背面锥剔除。
 */
function computeBackfaceNormalCone(faceNormals, disableConeCulling) {
  if (disableConeCulling || faceNormals.length === 0) {
    return { x: 0, y: 1, z: 0, cutoff: 1.0 };
  }

  let ax = 0;
  let ay = 0;
  let az = 0;
  for (let i = 0; i < faceNormals.length; i += 1) {
    ax += faceNormals[i].x;
    ay += faceNormals[i].y;
    az += faceNormals[i].z;
  }
  const axisLen = Math.hypot(ax, ay, az);
  if (axisLen < 1e-5) {
    return { x: 0, y: 1, z: 0, cutoff: 1.0 };
  }
  ax /= axisLen;
  ay /= axisLen;
  az /= axisLen;

  let minDot = 1.0;
  for (let i = 0; i < faceNormals.length; i += 1) {
    const n = faceNormals[i];
    const d = ax * n.x + ay * n.y + az * n.z;
    if (d < minDot) minDot = d;
  }

  // 半顶角 >= 85° (cos <= 0.087) 时不存在纯背面视角，直接置 cutoff = 1.0 禁止误剔
  if (minDot <= 0.0872) {
    return { x: ax, y: ay, z: az, cutoff: 1.0 };
  }

  // cutoff = sin(maxHalfAngle) = sqrt(1 - minDot^2)
  const sinHalfAngle = Math.sqrt(Math.max(0, 1 - minDot * minDot));
  return {
    x: ax,
    y: ay,
    z: az,
    cutoff: clampScalar(sinHalfAngle, 0, 1),
  };
}

/**
 * 将任意网格几何体切分为 64-Tri 固定槽位 Meshlet 资产（兼容直接传 raw arrays 或 Three.js BufferGeometry）。
 * @param {object} geometryInput - { positions, normals?, uvs?, indices? } 或带 attributes.position 的 BufferGeometry。
 * @param {object} [options] - { materialBucket, alphaCutoff, materialId, isSkinned, doubleSided, animPadMeters, maxTrianglesPerMeshlet }。
 * @returns {object} 标准化 meshletAsset（含 16B 对齐 vertexData/indexData/descriptorWords 与人类可读 meshlets 数组）。
 */
export function buildMeshletsFromGeometry(geometryInput, options = {}) {
  const positions =
    geometryInput?.positions || geometryInput?.attributes?.position?.array || null;
  if (!positions || positions.length < 9) {
    throw new Error('buildMeshletsFromGeometry 需要至少 1 个三角形的 positions 数据');
  }

  const vertexCount = Math.floor(positions.length / 3);
  const rawIndices =
    geometryInput?.indices ||
    geometryInput?.index?.array ||
    (() => {
      const seq = new Uint32Array(vertexCount);
      for (let i = 0; i < vertexCount; i += 1) seq[i] = i;
      return seq;
    })();

  const triangleCount = Math.floor(rawIndices.length / 3);
  if (triangleCount <= 0) {
    throw new Error('buildMeshletsFromGeometry 三角形数量必须 > 0');
  }

  const normals =
    geometryInput?.normals ||
    geometryInput?.attributes?.normal?.array ||
    computeSmoothVertexNormals(positions, rawIndices);
  const uvs = geometryInput?.uvs || geometryInput?.attributes?.uv?.array || null;

  const materialBucket = resolveMaterialBucket(options.materialBucket ?? MATERIAL_BUCKETS.OPAQUE_PBR);
  const alphaCutoff = clampScalar(
    sanitizeFinite(
      options.alphaCutoff,
      materialBucket === MATERIAL_BUCKETS.ALPHA_TEST ? 0.5 : 0.0
    ),
    0,
    1
  );
  const materialId = Math.max(0, Math.floor(sanitizeFinite(options.materialId, 0)));
  const isSkinned = Boolean(options.isSkinned);
  const doubleSided = Boolean(options.doubleSided);
  const animPadMeters = isSkinned ? Math.max(0, sanitizeFinite(options.animPadMeters, 0.45)) : 0;
  const maxTris = clampScalar(
    Math.floor(sanitizeFinite(options.maxTrianglesPerMeshlet, MESHLET_MAX_TRIANGLES)),
    4,
    MESHLET_MAX_TRIANGLES
  );

  let flags = MESHLET_FLAGS.NONE;
  if (isSkinned) flags |= MESHLET_FLAGS.IS_SKINNED;
  if (doubleSided) flags |= MESHLET_FLAGS.DOUBLE_SIDED;
  if (materialBucket === MATERIAL_BUCKETS.ALPHA_TEST) flags |= MESHLET_FLAGS.ALPHA_TEST;
  if (materialBucket >= MATERIAL_BUCKETS.TRANSPARENT_WBOIT) flags |= MESHLET_FLAGS.TRANSPARENT;

  // 1. 计算全体三角形重心包围盒与 3D 莫顿码，实现高度空间聚拢排序
  let minCx = Infinity, maxCx = -Infinity;
  let minCy = Infinity, maxCy = -Infinity;
  let minCz = Infinity, maxCz = -Infinity;
  const triCentroids = new Float32Array(triangleCount * 3);

  for (let t = 0; t < triangleCount; t += 1) {
    const i0 = rawIndices[t * 3] * 3;
    const i1 = rawIndices[t * 3 + 1] * 3;
    const i2 = rawIndices[t * 3 + 2] * 3;
    const cx = (positions[i0] + positions[i1] + positions[i2]) / 3;
    const cy = (positions[i0 + 1] + positions[i1 + 1] + positions[i2 + 1]) / 3;
    const cz = (positions[i0 + 2] + positions[i1 + 2] + positions[i2 + 2]) / 3;
    triCentroids[t * 3] = cx;
    triCentroids[t * 3 + 1] = cy;
    triCentroids[t * 3 + 2] = cz;
    if (cx < minCx) minCx = cx; if (cx > maxCx) maxCx = cx;
    if (cy < minCy) minCy = cy; if (cy > maxCy) maxCy = cy;
    if (cz < minCz) minCz = cz; if (cz > maxCz) maxCz = cz;
  }

  const spanX = Math.max(1e-5, maxCx - minCx);
  const spanY = Math.max(1e-5, maxCy - minCy);
  const spanZ = Math.max(1e-5, maxCz - minCz);

  const sortedTriOrder = new Array(triangleCount);
  for (let t = 0; t < triangleCount; t += 1) {
    const nx = (triCentroids[t * 3] - minCx) / spanX;
    const ny = (triCentroids[t * 3 + 1] - minCy) / spanY;
    const nz = (triCentroids[t * 3 + 2] - minCz) / spanZ;
    sortedTriOrder[t] = { triIndex: t, morton: encodeMorton3D(nx, ny, nz) };
  }
  sortedTriOrder.sort((a, b) => a.morton - b.morton || a.triIndex - b.triIndex);

  // 2. 打包 16B 对齐全局顶点数据 (12 floats / vertex = 48B)
  const vertexData = new Float32Array(vertexCount * GPU_LAYOUT_STRIDES.VERTEX_FLOATS);
  for (let v = 0; v < vertexCount; v += 1) {
    const dst = v * GPU_LAYOUT_STRIDES.VERTEX_FLOATS;
    const p = v * 3;
    vertexData[dst + 0] = positions[p];
    vertexData[dst + 1] = positions[p + 1];
    vertexData[dst + 2] = positions[p + 2];
    vertexData[dst + 3] = 0;
    vertexData[dst + 4] = normals[p] ?? 0;
    vertexData[dst + 5] = normals[p + 1] ?? 1;
    vertexData[dst + 6] = normals[p + 2] ?? 0;
    vertexData[dst + 7] = 0;
    vertexData[dst + 8] = uvs ? uvs[v * 2] ?? 0 : 0;
    vertexData[dst + 9] = uvs ? uvs[v * 2 + 1] ?? 0 : 0;
    vertexData[dst + 10] = materialId;
    vertexData[dst + 11] = alphaCutoff;
  }

  // 3. 按固定 64-Tri (192 索引槽位) 切分 Meshlet 并计算包围球与背面法线锥
  const meshletCount = Math.ceil(triangleCount / maxTris);
  const indexData = new Uint32Array(meshletCount * MESHLET_FIXED_INDEX_COUNT);
  const descBuffer = new ArrayBuffer(meshletCount * GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_BYTES);
  const descriptorWords = new Uint32Array(descBuffer);
  const descriptorFloats = new Float32Array(descBuffer);
  const meshlets = [];

  const disableConeCulling = isSkinned || doubleSided;

  for (let m = 0; m < meshletCount; m += 1) {
    const startTri = m * maxTris;
    const endTri = Math.min(triangleCount, startTri + maxTris);
    const triCountInBlock = endTri - startTri;
    const indexOffset = m * MESHLET_FIXED_INDEX_COUNT;

    const uniqueVertSet = new Set();
    const faceNormals = [];

    for (let k = 0; k < triCountInBlock; k += 1) {
      const origTri = sortedTriOrder[startTri + k].triIndex;
      const v0 = rawIndices[origTri * 3];
      const v1 = rawIndices[origTri * 3 + 1];
      const v2 = rawIndices[origTri * 3 + 2];

      indexData[indexOffset + k * 3 + 0] = v0;
      indexData[indexOffset + k * 3 + 1] = v1;
      indexData[indexOffset + k * 3 + 2] = v2;

      uniqueVertSet.add(v0);
      uniqueVertSet.add(v1);
      uniqueVertSet.add(v2);

      // 计算面法线用于背面圆锥构建
      const p0 = v0 * 3, p1 = v1 * 3, p2 = v2 * 3;
      const e1x = positions[p1] - positions[p0];
      const e1y = positions[p1 + 1] - positions[p0 + 1];
      const e1z = positions[p1 + 2] - positions[p0 + 2];
      const e2x = positions[p2] - positions[p0];
      const e2y = positions[p2 + 1] - positions[p0 + 1];
      const e2z = positions[p2 + 2] - positions[p0 + 2];
      const fnx = e1y * e2z - e1z * e2y;
      const fny = e1z * e2x - e1x * e2z;
      const fnz = e1x * e2y - e1y * e2x;
      const flen = Math.hypot(fnx, fny, fnz);
      if (flen > 1e-8) {
        faceNormals.push({ x: fnx / flen, y: fny / flen, z: fnz / flen });
      }
    }

    // 末尾不足 64 三角形的槽位填首顶点退化三角形 (vFirst, vFirst, vFirst)，GPU 光栅器零成本丢弃
    const padVertex = triCountInBlock > 0 ? indexData[indexOffset] : 0;
    for (let k = triCountInBlock; k < MESHLET_MAX_TRIANGLES; k += 1) {
      indexData[indexOffset + k * 3 + 0] = padVertex;
      indexData[indexOffset + k * 3 + 1] = padVertex;
      indexData[indexOffset + k * 3 + 2] = padVertex;
    }

    const boundSphere = computeBoundingSphereFromVertexIndices(
      positions,
      Array.from(uniqueVertSet),
      animPadMeters
    );
    const cone = computeBackfaceNormalCone(faceNormals, disableConeCulling);

    const descBase = m * GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_WORDS;
    descriptorFloats[descBase + 0] = boundSphere.x;
    descriptorFloats[descBase + 1] = boundSphere.y;
    descriptorFloats[descBase + 2] = boundSphere.z;
    descriptorFloats[descBase + 3] = boundSphere.radius;
    descriptorFloats[descBase + 4] = cone.x;
    descriptorFloats[descBase + 5] = cone.y;
    descriptorFloats[descBase + 6] = cone.z;
    descriptorFloats[descBase + 7] = cone.cutoff;
    descriptorWords[descBase + 8] = 0; // 资产局部顶点偏移，合并进全局池后由 SceneBufferPool 重定位
    descriptorWords[descBase + 9] = indexOffset;
    descriptorWords[descBase + 10] = triCountInBlock;
    descriptorWords[descBase + 11] = flags;

    meshlets.push({
      boundSphere,
      cone,
      vertexOffset: 0,
      indexOffset,
      triCount: triCountInBlock,
      flags,
    });
  }

  return {
    vertexCount,
    triangleCount,
    meshletCount,
    materialBucket,
    flags,
    vertexData,
    indexData,
    descriptorWords,
    descriptorFloats,
    meshlets,
  };
}
