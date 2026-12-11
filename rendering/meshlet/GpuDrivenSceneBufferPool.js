// GpuDrivenSceneBufferPool.js — 资产级去重 Meshlet 池 + 场景实例表 + 田字 2x2 区块粗剔 + 16B 对齐打包。
// 职责：
//   1. 实现“资产级一次预切、全场景零重烘复用”：相同 assetId 只占 1 份全局顶点/索引/Meshlet 存储缓冲。
//   2. 原生联动 FTCommonTools/world-streaming 田字 2x2 区块：通过 setActiveCells(cellKeys) 在 CPU Tier 0 直接跳过非活跃区块。
//   3. 原生支持 applyOriginShift(deltaX, deltaZ) 100m 整格漂移，彻底杜绝大世界 FP32 抖动。
//   4. 按 MATERIAL_BUCKETS（Opaque PBR / AlphaTest / WBOIT / SortedAlpha / Additive）分桶打包紧凑 WorkList 与 IndirectDrawArgs。

import {
  GPU_LAYOUT_STRIDES,
  MATERIAL_BUCKETS,
  MESHLET_FIXED_INDEX_COUNT,
  decodeMeshletAssetBinary,
  resolveMaterialBucket,
} from './GpuDrivenContracts.js';
import { buildMeshletsFromGeometry } from './MeshletBuilder.js';

const IDENTITY_MAT4 = Object.freeze([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 从列主序 4x4 矩阵（Three.js / WebGPU 统一约定）提取最大轴向缩放，用于世界包围球安全半径变换。
 */
export function extractMaxScaleFromMat4(mat16) {
  const sx = Math.hypot(mat16[0], mat16[1], mat16[2]);
  const sy = Math.hypot(mat16[4], mat16[5], mat16[6]);
  const sz = Math.hypot(mat16[8], mat16[9], mat16[10]);
  return Math.max(sx, sy, sz, 1e-4);
}

/**
 * 将位置/欧拉旋转 Y/缩放转换为列主序 4x4 矩阵。
 */
export function composeTrsMat4(position = {}, rotationY = 0, scale = 1) {
  const px = sanitizeFinite(position.x, 0);
  const py = sanitizeFinite(position.y, 0);
  const pz = sanitizeFinite(position.z, 0);
  const sx = typeof scale === 'number' ? sanitizeFinite(scale, 1) : sanitizeFinite(scale?.x, 1);
  const sy = typeof scale === 'number' ? sanitizeFinite(scale, 1) : sanitizeFinite(scale?.y, 1);
  const sz = typeof scale === 'number' ? sanitizeFinite(scale, 1) : sanitizeFinite(scale?.z, 1);
  const c = Math.cos(sanitizeFinite(rotationY, 0));
  const s = Math.sin(sanitizeFinite(rotationY, 0));

  return new Float32Array([
    c * sx, 0, -s * sx, 0,
    0, sy, 0, 0,
    s * sz, 0, c * sz, 0,
    px, py, pz, 1,
  ]);
}

function normalizeMat4(matrixInput, position, rotationY, scale) {
  if (matrixInput && matrixInput.elements && matrixInput.elements.length === 16) {
    return new Float32Array(matrixInput.elements);
  }
  if (matrixInput && matrixInput.length === 16) {
    return new Float32Array(matrixInput);
  }
  if (position || rotationY !== undefined || scale !== undefined) {
    return composeTrsMat4(position, rotationY, scale);
  }
  return new Float32Array(IDENTITY_MAT4);
}

function packColorRgb24(colorRgb = [0.75, 0.78, 0.82]) {
  const r = Math.min(255, Math.max(0, Math.round((colorRgb[0] ?? 0.75) * 255)));
  const g = Math.min(255, Math.max(0, Math.round((colorRgb[1] ?? 0.78) * 255)));
  const b = Math.min(255, Math.max(0, Math.round((colorRgb[2] ?? 0.82) * 255)));
  return ((r << 16) | (g << 8) | b) >>> 0;
}

/**
 * 创建 GPU-Driven 场景资源与实例缓冲池（资产去重 + 田字区块管理 + 16B 打包）。
 */
export function createGpuDrivenSceneBufferPool() {
  const assetsById = new Map();
  const assetOrder = [];
  const instancesById = new Map();
  let activeCellSet = null; // null 表示不过滤田字区块（全部渲染）；Set<string> 表示仅活跃田字区块
  let geometryDirty = true;
  let instancesDirty = true;
  let packVersion = 0;
  let cachedPack = null;

  /**
   * 注册资产级 Meshlet（支持直接传入预切 .mlet.bin、已构 meshletAsset 或原始几何体即时切片）。
   */
  function registerAsset(assetId, assetOrGeometryOrBinary, buildOptions = {}) {
    if (typeof assetId !== 'string' || !assetId.trim()) {
      throw new Error('registerAsset 需要非空字符串 assetId');
    }
    const id = assetId.trim();

    let meshletAsset;
    if (assetOrGeometryOrBinary instanceof ArrayBuffer || ArrayBuffer.isView(assetOrGeometryOrBinary)) {
      meshletAsset = decodeMeshletAssetBinary(assetOrGeometryOrBinary);
    } else if (
      assetOrGeometryOrBinary &&
      assetOrGeometryOrBinary.vertexData &&
      assetOrGeometryOrBinary.indexData &&
      assetOrGeometryOrBinary.descriptorWords
    ) {
      meshletAsset = assetOrGeometryOrBinary;
    } else {
      meshletAsset = buildMeshletsFromGeometry(assetOrGeometryOrBinary, buildOptions);
    }

    if (!assetsById.has(id)) {
      assetOrder.push(id);
    }
    assetsById.set(id, {
      id,
      asset: meshletAsset,
      globalVertexOffset: 0,
      globalIndexOffset: 0,
      globalMeshletOffset: 0,
    });
    geometryDirty = true;
    instancesDirty = true;

    return {
      assetId: id,
      vertexCount: meshletAsset.vertexCount,
      triangleCount: meshletAsset.triangleCount,
      meshletCount: meshletAsset.meshletCount,
      materialBucket: meshletAsset.materialBucket,
    };
  }

  /**
   * 登记场景物体/角色实例（修改位置、新增或删除实例永远不需要重新烘焙 Meshlet！）。
   */
  function addInstance(spec) {
    if (!spec || typeof spec.instanceId !== 'string' || !spec.instanceId.trim()) {
      throw new Error('addInstance 需要非空字符串 instanceId');
    }
    if (!assetsById.has(spec.assetId)) {
      throw new Error(`addInstance 引用了未注册的 assetId: ${String(spec.assetId)}`);
    }

    const id = spec.instanceId.trim();
    const assetEntry = assetsById.get(spec.assetId);
    const worldMatrix = normalizeMat4(spec.worldMatrix, spec.position, spec.rotationY, spec.scale);
    const materialBucket =
      spec.materialBucket !== undefined
        ? resolveMaterialBucket(spec.materialBucket)
        : assetEntry.asset.materialBucket;

    const record = {
      instanceId: id,
      assetId: spec.assetId,
      cellKey: spec.cellKey ? String(spec.cellKey) : null,
      worldMatrix,
      maxScale: extractMaxScaleFromMat4(worldMatrix),
      materialBucket,
      flags: (spec.flags ?? assetEntry.asset.flags ?? 0) >>> 0,
      animPadMeters: Math.max(0, sanitizeFinite(spec.animPadMeters, 0)),
      colorRgbPacked: packColorRgb24(spec.colorRgb),
      alphaCutoff:
        spec.alphaCutoff !== undefined
          ? sanitizeFinite(spec.alphaCutoff, 0)
          : materialBucket === MATERIAL_BUCKETS.ALPHA_TEST
          ? 0.5
          : 0.0,
      visible: spec.visible !== false,
    };

    instancesById.set(id, record);
    instancesDirty = true;
    return record;
  }

  function updateInstanceTransform(instanceId, matrixOrTrs) {
    const rec = instancesById.get(instanceId);
    if (!rec) return false;
    rec.worldMatrix = normalizeMat4(
      matrixOrTrs?.worldMatrix || matrixOrTrs,
      matrixOrTrs?.position,
      matrixOrTrs?.rotationY,
      matrixOrTrs?.scale
    );
    rec.maxScale = extractMaxScaleFromMat4(rec.worldMatrix);
    if (matrixOrTrs?.cellKey !== undefined) {
      rec.cellKey = matrixOrTrs.cellKey ? String(matrixOrTrs.cellKey) : null;
    }
    instancesDirty = true;
    return true;
  }

  function removeInstance(instanceId) {
    const removed = instancesById.delete(instanceId);
    if (removed) instancesDirty = true;
    return removed;
  }

  /**
   * 联动 FTCommonTools/world-streaming 田字 2x2 活跃区块：
   * 传入 null 解除田字过滤；传入 Iterable<string>（如 ['0,0','1,0','0,1','1,1']）时仅保留活跃区块与无 cellKey 的全局实例。
   */
  function setActiveCells(cellKeysIterable) {
    if (cellKeysIterable === null || cellKeysIterable === undefined) {
      activeCellSet = null;
    } else {
      activeCellSet = new Set(Array.from(cellKeysIterable, (k) => String(k)));
    }
    instancesDirty = true;
  }

  /**
   * 同步 world-streaming 100m 整格原点漂移，零闪烁平移所有实例的世界矩阵。
   */
  function applyOriginShift(deltaX, deltaZ) {
    const dx = sanitizeFinite(deltaX, 0);
    const dz = sanitizeFinite(deltaZ, 0);
    if (dx === 0 && dz === 0) return;
    for (const rec of instancesById.values()) {
      rec.worldMatrix[12] += dx;
      rec.worldMatrix[14] += dz;
    }
    instancesDirty = true;
  }

  /**
   * 将全池打包为 16B 对齐的 GPU StorageBuffer 原始 TypedArray（未脏时直接复用缓存）。
   */
  function packGpuBuffers() {
    if (!geometryDirty && !instancesDirty && cachedPack) {
      return cachedPack;
    }

    let totalVertices = 0;
    let totalIndices = 0;
    let totalMeshlets = 0;
    for (const assetId of assetOrder) {
      const entry = assetsById.get(assetId);
      entry.globalVertexOffset = totalVertices;
      entry.globalIndexOffset = totalIndices;
      entry.globalMeshletOffset = totalMeshlets;
      totalVertices += entry.asset.vertexCount;
      totalIndices += entry.asset.indexData.length;
      totalMeshlets += entry.asset.meshletCount;
    }

    const globalVertices = new Float32Array(
      Math.max(1, totalVertices) * GPU_LAYOUT_STRIDES.VERTEX_FLOATS
    );
    const globalIndices = new Uint32Array(Math.max(1, totalIndices));
    const meshletDescBuf = new ArrayBuffer(
      Math.max(1, totalMeshlets) * GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_BYTES
    );
    const meshletDescriptorWords = new Uint32Array(meshletDescBuf);
    const meshletDescriptorFloats = new Float32Array(meshletDescBuf);

    for (const assetId of assetOrder) {
      const entry = assetsById.get(assetId);
      const { asset, globalVertexOffset, globalIndexOffset, globalMeshletOffset } = entry;

      globalVertices.set(asset.vertexData, globalVertexOffset * GPU_LAYOUT_STRIDES.VERTEX_FLOATS);
      // 重定位全局顶点索引（Vertex Pulling 只需 1 次间接寻址！）
      for (let i = 0; i < asset.indexData.length; i += 1) {
        globalIndices[globalIndexOffset + i] = asset.indexData[i] + globalVertexOffset;
      }

      for (let m = 0; m < asset.meshletCount; m += 1) {
        const srcBase = m * GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_WORDS;
        const dstBase = (globalMeshletOffset + m) * GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_WORDS;
        for (let w = 0; w < 8; w += 1) {
          meshletDescriptorFloats[dstBase + w] = asset.descriptorFloats[srcBase + w];
        }
        meshletDescriptorWords[dstBase + 8] = globalVertexOffset;
        meshletDescriptorWords[dstBase + 9] = globalIndexOffset + asset.descriptorWords[srcBase + 9];
        meshletDescriptorWords[dstBase + 10] = asset.descriptorWords[srcBase + 10];
        meshletDescriptorWords[dstBase + 11] = asset.descriptorWords[srcBase + 11];
      }
    }

    // 2. 打包实例缓冲 + 按田字 2x2 过滤展开各材质桶活跃工作列表
    const allInstances = Array.from(instancesById.values());
    const instanceBuf = new ArrayBuffer(
      Math.max(1, allInstances.length) * GPU_LAYOUT_STRIDES.INSTANCE_DESCRIPTOR_BYTES
    );
    const instanceDescriptorFloats = new Float32Array(instanceBuf);
    const instanceDescriptorWords = new Uint32Array(instanceBuf);

    const bucketWorkArrays = new Map();
    for (const bucketId of Object.values(MATERIAL_BUCKETS)) {
      bucketWorkArrays.set(bucketId, []);
    }

    let totalRegisteredWorkItems = 0;
    let cellCulledWorkItems = 0;
    let activeInstanceCount = 0;

    for (let idx = 0; idx < allInstances.length; idx += 1) {
      const inst = allInstances[idx];
      const assetEntry = assetsById.get(inst.assetId);
      const base = idx * GPU_LAYOUT_STRIDES.INSTANCE_DESCRIPTOR_WORDS;

      instanceDescriptorFloats.set(inst.worldMatrix, base);
      instanceDescriptorWords[base + 16] = assetEntry.globalMeshletOffset;
      instanceDescriptorWords[base + 17] = assetEntry.asset.meshletCount;
      instanceDescriptorWords[base + 18] = inst.materialBucket;
      instanceDescriptorWords[base + 19] = inst.flags;
      instanceDescriptorFloats[base + 20] = inst.maxScale;
      instanceDescriptorFloats[base + 21] = inst.animPadMeters;
      instanceDescriptorWords[base + 22] = inst.colorRgbPacked;
      instanceDescriptorFloats[base + 23] = inst.alphaCutoff;

      totalRegisteredWorkItems += assetEntry.asset.meshletCount;

      const passesCellFilter =
        inst.visible &&
        (activeCellSet === null || inst.cellKey === null || activeCellSet.has(inst.cellKey));

      if (!passesCellFilter) {
        cellCulledWorkItems += assetEntry.asset.meshletCount;
        continue;
      }

      activeInstanceCount += 1;
      const bucketList = bucketWorkArrays.get(inst.materialBucket);
      for (let m = 0; m < assetEntry.asset.meshletCount; m += 1) {
        bucketList.push(idx, assetEntry.globalMeshletOffset + m);
      }
    }

    const workListsByBucket = {};
    const indirectArgsByBucket = {};
    let totalActiveWorkItems = 0;

    for (const bucketId of Object.values(MATERIAL_BUCKETS)) {
      const flat = bucketWorkArrays.get(bucketId);
      const workCount = flat.length / 2;
      totalActiveWorkItems += workCount;
      workListsByBucket[bucketId] = {
        workCount,
        data: new Uint32Array(flat.length > 0 ? flat : [0, 0]),
      };
      // 非索引 drawIndirect 标准 4-word 布局：[vertexCount=192, instanceCount=0, firstVertex=0, firstInstance=0]
      indirectArgsByBucket[bucketId] = new Uint32Array([MESHLET_FIXED_INDEX_COUNT, 0, 0, 0]);
    }

    packVersion += 1;
    geometryDirty = false;
    instancesDirty = false;

    cachedPack = {
      version: packVersion,
      assetCount: assetsById.size,
      totalVertices,
      totalIndices,
      totalMeshlets,
      instanceCount: allInstances.length,
      activeInstanceCount,
      totalRegisteredWorkItems,
      totalActiveWorkItems,
      cellCulledWorkItems,
      globalVertices,
      globalIndices,
      meshletDescriptorWords,
      meshletDescriptorFloats,
      instanceDescriptorWords,
      instanceDescriptorFloats,
      workListsByBucket,
      indirectArgsByBucket,
      instances: allInstances,
    };
    return cachedPack;
  }

  function getStats() {
    const pack = packGpuBuffers();
    return {
      version: pack.version,
      assetCount: pack.assetCount,
      totalVertices: pack.totalVertices,
      totalMeshlets: pack.totalMeshlets,
      instanceCount: pack.instanceCount,
      activeInstanceCount: pack.activeInstanceCount,
      totalRegisteredWorkItems: pack.totalRegisteredWorkItems,
      totalActiveWorkItems: pack.totalActiveWorkItems,
      cellCulledWorkItems: pack.cellCulledWorkItems,
    };
  }

  function clear() {
    assetsById.clear();
    assetOrder.length = 0;
    instancesById.clear();
    activeCellSet = null;
    geometryDirty = true;
    instancesDirty = true;
    cachedPack = null;
  }

  return {
    registerAsset,
    addInstance,
    updateInstanceTransform,
    removeInstance,
    setActiveCells,
    applyOriginShift,
    packGpuBuffers,
    getStats,
    clear,
  };
}
