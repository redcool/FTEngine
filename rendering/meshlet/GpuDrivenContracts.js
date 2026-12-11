// GpuDrivenContracts.js — WebGPU GPU-Driven 软件 Meshlet 渲染管线统一契约、16B 对齐布局与 .mlet.bin 二进制编解码。
// 职责：
//   1. 定义固定 64-Tri Meshlet 参数、材质分桶（不透明 PBR / AlphaTest / 默认 WBOIT 透明 / 预留排序透明 / 加色透明）与标志位。
//   2. 规定严格 16 字节对齐的 WGSL / std140 存储缓冲步幅（MeshletDescriptor 48B、InstanceDescriptor 80B、WorkItem 8B、IndirectArgs 16B）。
//   3. 提供资产级离线预切二进制格式 .mlet.bin（魔数 FTML）的零依赖编码与解码，实现“一次预切、全宇宙复用、改场景零重烘”。

export const MESHLET_MAX_TRIANGLES = 64;
export const MESHLET_MAX_VERTICES = 64;
export const MESHLET_FIXED_INDEX_COUNT = MESHLET_MAX_TRIANGLES * 3; // 192 顶角槽位（支持单次 drawIndirect 固定 vertexCount=192）

/**
 * 渲染材质分桶枚举：
 * - Phase 1 启用 OPAQUE_PBR 与 ALPHA_TEST；
 * - 透明物体默认走 TRANSPARENT_WBOIT（零排序直连 BoxPostEffects），同时协议层预留 TRANSPARENT_ALPHA_SORTED 与 TRANSPARENT_ADDITIVE。
 */
export const MATERIAL_BUCKETS = Object.freeze({
  OPAQUE_PBR: 0,
  ALPHA_TEST: 1,
  TRANSPARENT_WBOIT: 2,
  TRANSPARENT_ALPHA_SORTED: 3,
  TRANSPARENT_ADDITIVE: 4,
});

export const MATERIAL_BUCKET_NAMES = Object.freeze({
  [MATERIAL_BUCKETS.OPAQUE_PBR]: 'opaque_pbr',
  [MATERIAL_BUCKETS.ALPHA_TEST]: 'alpha_test',
  [MATERIAL_BUCKETS.TRANSPARENT_WBOIT]: 'transparent_wboit',
  [MATERIAL_BUCKETS.TRANSPARENT_ALPHA_SORTED]: 'transparent_alpha_sorted',
  [MATERIAL_BUCKETS.TRANSPARENT_ADDITIVE]: 'transparent_additive',
});

export const TRANSPARENCY_MODES = Object.freeze({
  WBOIT: 'wboit',
  SORTED_ALPHA_BLEND: 'sorted_alpha_blend',
});

export const MESHLET_FLAGS = Object.freeze({
  NONE: 0,
  IS_SKINNED: 1 << 0,      // 动态蒙皮角色：强制跳过背面法线锥剔除并启用保守膨胀半径
  DOUBLE_SIDED: 1 << 1,    // 双面薄片（铁丝网/树叶/衣摆）：强制跳过背面法线锥剔除
  ALPHA_TEST: 1 << 2,
  TRANSPARENT: 1 << 3,
});

/**
 * 16 字节对齐 GPU 存储缓冲步幅（对接 WGSL StorageBuffer 与 FTCommonTools/data-memory）。
 */
export const GPU_LAYOUT_STRIDES = Object.freeze({
  // Vertex: vec4(pos.xyz, 0) + vec4(nrm.xyz, 0) + vec4(uv.xy, matId, alphaCutoff) = 48B (12 floats)
  VERTEX_FLOATS: 12,
  VERTEX_BYTES: 48,
  // MeshletDescriptor: vec4(boundSphere) + vec4(coneAxisAndCutoff) + uvec4(vOff, iOff, triCount, flags) = 48B (12 u32/f32)
  MESHLET_DESCRIPTOR_WORDS: 12,
  MESHLET_DESCRIPTOR_BYTES: 48,
  // InstanceDescriptor: mat4(worldMatrix: 16 f32) + uvec4(meshletStart, meshletCount, bucket, flags) + vec4(maxScale, animPad, colorRgbPacked, alphaCutoff) = 96B (24 words)
  INSTANCE_DESCRIPTOR_WORDS: 24,
  INSTANCE_DESCRIPTOR_BYTES: 96,
  // WorkItem: uvec2(instanceId, meshletId) = 8B
  WORK_ITEM_WORDS: 2,
  WORK_ITEM_BYTES: 8,
  // DrawIndirectArgs (non-indexed): [vertexCount, instanceCount, firstVertex, firstInstance] = 16B
  INDIRECT_DRAW_ARGS_WORDS: 4,
  INDIRECT_DRAW_ARGS_BYTES: 16,
});

export const MESHLET_BINARY_MAGIC = 0x4c4d5446; // 'FTML' (Little-Endian)
export const MESHLET_BINARY_VERSION = 1;

function alignUp4(byteLength) {
  return (byteLength + 3) & ~3;
}

/**
 * 校验并规范化材质分桶 ID。
 */
export function resolveMaterialBucket(bucketOrName) {
  if (typeof bucketOrName === 'number' && Number.isInteger(bucketOrName)) {
    if (bucketOrName >= 0 && bucketOrName <= 4) return bucketOrName;
  }
  const key = String(bucketOrName || '').toLowerCase();
  if (key === 'alpha_test' || key === 'alphatest') return MATERIAL_BUCKETS.ALPHA_TEST;
  if (key === 'transparent_wboit' || key === 'wboit' || key === 'transparent') {
    return MATERIAL_BUCKETS.TRANSPARENT_WBOIT;
  }
  if (key === 'transparent_alpha_sorted' || key === 'alpha_blend' || key === 'sorted_alpha_blend') {
    return MATERIAL_BUCKETS.TRANSPARENT_ALPHA_SORTED;
  }
  if (key === 'transparent_additive' || key === 'additive') {
    return MATERIAL_BUCKETS.TRANSPARENT_ADDITIVE;
  }
  return MATERIAL_BUCKETS.OPAQUE_PBR;
}

/**
 * 将资产级预切 Meshlet 对象编码为紧凑零拷贝二进制 `.mlet.bin`（ArrayBuffer），
 * 供离线资产管线落盘与运行时 IndexedDB 缓存秒加载。
 * @param {object} meshletAsset - 由 buildMeshletsFromGeometry 生成的资产对象。
 * @returns {ArrayBuffer} 二进制字节流。
 */
export function encodeMeshletAssetBinary(meshletAsset) {
  if (!meshletAsset || !meshletAsset.vertexData || !meshletAsset.indexData || !meshletAsset.descriptorWords) {
    throw new Error('encodeMeshletAssetBinary 需要完整的 meshletAsset（vertexData/indexData/descriptorWords）');
  }

  const headerBytes = 32; // 8 × u32
  const vertexBytes = meshletAsset.vertexData.byteLength;
  const indexBytes = meshletAsset.indexData.byteLength;
  const descBytes = meshletAsset.descriptorWords.byteLength;
  const totalBytes = alignUp4(headerBytes + vertexBytes + indexBytes + descBytes);

  const buffer = new ArrayBuffer(totalBytes);
  const header = new Uint32Array(buffer, 0, 8);
  header[0] = MESHLET_BINARY_MAGIC;
  header[1] = MESHLET_BINARY_VERSION;
  header[2] = meshletAsset.vertexCount >>> 0;
  header[3] = meshletAsset.indexData.length >>> 0;
  header[4] = meshletAsset.meshletCount >>> 0;
  header[5] = meshletAsset.triangleCount >>> 0;
  header[6] = resolveMaterialBucket(meshletAsset.materialBucket) >>> 0;
  header[7] = (meshletAsset.flags || 0) >>> 0;

  let offset = headerBytes;
  new Uint8Array(buffer, offset, vertexBytes).set(
    new Uint8Array(meshletAsset.vertexData.buffer, meshletAsset.vertexData.byteOffset, vertexBytes)
  );
  offset += vertexBytes;

  new Uint8Array(buffer, offset, indexBytes).set(
    new Uint8Array(meshletAsset.indexData.buffer, meshletAsset.indexData.byteOffset, indexBytes)
  );
  offset += indexBytes;

  new Uint8Array(buffer, offset, descBytes).set(
    new Uint8Array(
      meshletAsset.descriptorWords.buffer,
      meshletAsset.descriptorWords.byteOffset,
      descBytes
    )
  );

  return buffer;
}

/**
 * 解码 `.mlet.bin` 二进制字节流还原标准 meshletAsset（零拷贝视图切片 + 魔数与版本强校验）。
 * @param {ArrayBuffer | ArrayBufferView} binaryInput - 二进制缓冲区。
 * @returns {object} 解码后的 meshletAsset。
 */
export function decodeMeshletAssetBinary(binaryInput) {
  const bytes =
    binaryInput instanceof ArrayBuffer
      ? new Uint8Array(binaryInput)
      : ArrayBuffer.isView(binaryInput)
      ? new Uint8Array(binaryInput.buffer, binaryInput.byteOffset, binaryInput.byteLength)
      : null;

  if (!bytes || bytes.byteLength < 32) {
    throw new Error('decodeMeshletAssetBinary 输入字节流无效或过短');
  }

  // 复制到 4 字节对齐独立缓冲，保证 TypedArray 对齐安全
  const alignedCopy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(alignedCopy).set(bytes);

  const header = new Uint32Array(alignedCopy, 0, 8);
  if (header[0] !== MESHLET_BINARY_MAGIC) {
    throw new Error(`非法 .mlet.bin 魔数: 0x${header[0].toString(16)}`);
  }
  if (header[1] !== MESHLET_BINARY_VERSION) {
    throw new Error(`不支持的 .mlet.bin 版本号: ${header[1]}`);
  }

  const vertexCount = header[2];
  const indexCount = header[3];
  const meshletCount = header[4];
  const triangleCount = header[5];
  const materialBucket = header[6];
  const flags = header[7];

  const vertexBytes = vertexCount * GPU_LAYOUT_STRIDES.VERTEX_BYTES;
  const indexBytes = indexCount * 4;
  const descBytes = meshletCount * GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_BYTES;
  const expectedMinBytes = 32 + vertexBytes + indexBytes + descBytes;
  if (alignedCopy.byteLength < expectedMinBytes) {
    throw new Error(
      `.mlet.bin 数据截断：期望至少 ${expectedMinBytes}B，实测 ${alignedCopy.byteLength}B`
    );
  }

  let offset = 32;
  const vertexData = new Float32Array(alignedCopy, offset, vertexCount * GPU_LAYOUT_STRIDES.VERTEX_FLOATS);
  offset += vertexBytes;
  const indexData = new Uint32Array(alignedCopy, offset, indexCount);
  offset += indexBytes;
  const descriptorWords = new Uint32Array(
    alignedCopy,
    offset,
    meshletCount * GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_WORDS
  );
  const descriptorFloats = new Float32Array(
    alignedCopy,
    offset,
    meshletCount * GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_WORDS
  );

  const meshlets = [];
  for (let i = 0; i < meshletCount; i += 1) {
    const base = i * GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_WORDS;
    meshlets.push({
      boundSphere: {
        x: descriptorFloats[base + 0],
        y: descriptorFloats[base + 1],
        z: descriptorFloats[base + 2],
        radius: descriptorFloats[base + 3],
      },
      cone: {
        x: descriptorFloats[base + 4],
        y: descriptorFloats[base + 5],
        z: descriptorFloats[base + 6],
        cutoff: descriptorFloats[base + 7],
      },
      vertexOffset: descriptorWords[base + 8],
      indexOffset: descriptorWords[base + 9],
      triCount: descriptorWords[base + 10],
      flags: descriptorWords[base + 11],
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
