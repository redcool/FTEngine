// FtvmBinaryFormat.js — VirtualMesh .ftvm v2 二进制页容器编解码器（FTCommonTools v0.2.0.0 · <=350L）。
// 严格对齐 Rust 1.95 ft-virtual-mesh-baker v2 布局（16B GPU 对齐，自动向下兼容 v1 64B 元数据与 FTVG 魔数）：
//   [0..64)      Header (64B)
//   [64..)       PageTable (pageCount × 24B) — HTTP/2 Range 206 按需流式拉页
//   [meta..)     ClusterMeta (clusterCount × 96B = 6×vec4):
//                  vec4[0] cullBoundSphere(cx,cy,cz,r)
//                  vec4[1] coneAndCutoff(nx,ny,nz,cutoff)
//                  vec4[2] lodErrors(selfErr,parentErr,lod,groupId)
//                  vec4[3] pageMeta(pageId,offsetInPage,vertCount,triCount)
//                  vec4[4] selfLodSphere(cx,cy,cz,r)    — 同组兄弟共享 LOD 球（无裂缝不变量）
//                  vec4[5] parentLodSphere(cx,cy,cz,r)  — 父组共享 LOD 球（与父 selfLodSphere 逐比特一致）
//   [pages..)    Streaming Pages — 16-bit 局部量化顶点 + Oct8 法线 + u8 局部索引

export const FTVM_MAGIC = 'FTVM';
export const FTVG_MAGIC = FTVM_MAGIC;
export const FTVM_VERSION = 2;
export const FTVG_VERSION = FTVM_VERSION;
export const FTVM_HEADER_BYTES = 64;
export const FTVG_HEADER_BYTES = 64;
export const FTVM_PAGE_ENTRY_BYTES = 24;
export const FTVG_PAGE_ENTRY_BYTES = 24;
export const FTVM_CLUSTER_META_BYTES = 96;
export const FTVG_CLUSTER_META_BYTES = 96;
export const FTVM_CLUSTER_META_STRIDE = 24; // 96B / 4B = 24 f32/u32
export const FTVM_ATTR_UV0      = 1 << 0;   // 0x0001 主贴图 UV0（2×i16，±16平铺 1/2048精度，与旧版 FTVM_FLAG_HAS_UV 完全等价）
export const FTVM_ATTR_UV1      = 1 << 1;   // 0x0002 Lightmap / 次级细节 UV1（2×i16）
export const FTVM_ATTR_UV2      = 1 << 2;   // 0x0004 Trim / 贴花 UV2（2×i16）
export const FTVM_ATTR_UV3      = 1 << 3;   // 0x0008 特效 / 流场 UV3（2×i16）
export const FTVM_ATTR_COLOR0   = 1 << 4;   // 0x0010 顶点色 Color0（RGBA8 4B：AO/风场/苔藓/阵营色）
export const FTVM_ATTR_COLOR1   = 1 << 5;   // 0x0020 顶点色 Color1（RGBA8 4B：Pivot/破损遮罩）
export const FTVM_ATTR_COLOR2   = 1 << 6;   // 0x0040 顶点色 Color2（RGBA8 4B）
export const FTVM_ATTR_COLOR3   = 1 << 7;   // 0x0080 顶点色 Color3（RGBA8 4B）
export const FTVM_ATTR_SKIN4    = 1 << 8;   // 0x0100 4 骨骼蒙皮（4×u8 blendIndices + 4×u8 blendWeights = 8B，直连 anim-texture）
export const FTVM_ATTR_TANGENT  = 1 << 9;   // 0x0200 烘焙 MikkTSpace 切线 + 副切线手性符号（4×i8 = 4B）
export const FTVM_ATTR_MAT_SLOT = 1 << 10;  // 0x0400 子材质槽预留标志（多材质单资产合批）
export const FTVM_ATTR_SKIN_EX8 = 1 << 11;  // 0x0800 8 骨骼 / 16-bit 骨索引扩展预留
export const FTVM_FLAG_HAS_UV   = FTVM_ATTR_UV0;

/** 根据 attrFlags 计算单个簇内每个顶点的额外 SoA 属性字节数（不含核心 8B Pos+Norm 与 4B UV0）。 */
export function computeExtendedAttrStride(attrFlags) {
  let extra = 0;
  if (attrFlags & FTVM_ATTR_UV1) extra += 4;
  if (attrFlags & FTVM_ATTR_UV2) extra += 4;
  if (attrFlags & FTVM_ATTR_UV3) extra += 4;
  if (attrFlags & FTVM_ATTR_COLOR0) extra += 4;
  if (attrFlags & FTVM_ATTR_COLOR1) extra += 4;
  if (attrFlags & FTVM_ATTR_COLOR2) extra += 4;
  if (attrFlags & FTVM_ATTR_COLOR3) extra += 4;
  if (attrFlags & FTVM_ATTR_SKIN4) extra += 8;
  if (attrFlags & FTVM_ATTR_TANGENT) extra += 4;
  return extra;
}

/** 为未带显式 UV 的旧版 .ftvm / Rust 烘焙簇合成无畸变主轴盒式 UV，确保所有资产开箱即享真实 Texture2DArray PBR。 */
export function synthesizeBoxUvs(positions, normals, outUvs = null, uvScale = 0.25) {
  const vCount = positions.length / 3;
  const uvs = outUvs || new Float32Array(vCount * 2);
  for (let i = 0; i < vCount; i += 1) {
    const o3 = i * 3;
    const x = positions[o3], y = positions[o3 + 1], z = positions[o3 + 2];
    const ax = Math.abs(normals[o3]), ay = Math.abs(normals[o3 + 1]), az = Math.abs(normals[o3 + 2]);
    if (ay >= ax && ay >= az) { uvs[i * 2] = x * uvScale; uvs[i * 2 + 1] = z * uvScale; }
    else if (ax >= az) { uvs[i * 2] = z * uvScale; uvs[i * 2 + 1] = y * uvScale; }
    else { uvs[i * 2] = x * uvScale; uvs[i * 2 + 1] = y * uvScale; }
  }
  return uvs;
}

/** 解码 Octahedral 2×i8 压缩法线为单位三维向量。 */
export function decodeOctNormalI8(qx, qy, out3, offset = 0) {
  let x = Math.max(-1, Math.min(1, qx / 127));
  let y = Math.max(-1, Math.min(1, qy / 127));
  const z = 1 - Math.abs(x) - Math.abs(y);
  if (z < 0) {
    const ox = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1);
    const oy = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1);
    x = ox; y = oy;
  }
  const invLen = 1 / (Math.hypot(x, y, z) || 1);
  out3[offset] = x * invLen; out3[offset + 1] = y * invLen; out3[offset + 2] = z * invLen;
}

export function encodeOctNormalI8(nx, ny, nz) {
  const s = Math.abs(nx) + Math.abs(ny) + Math.abs(nz);
  let ox = s > 1e-6 ? nx / s : 0;
  let oy = s > 1e-6 ? ny / s : 1;
  if (nz < 0) {
    const tx = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1);
    const ty = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1);
    ox = tx; oy = ty;
  }
  return [
    Math.max(-127, Math.min(127, Math.round(ox * 127))) & 0xff,
    Math.max(-127, Math.min(127, Math.round(oy * 127))) & 0xff,
  ];
}

function toUint8View(buf) {
  if (buf instanceof Uint8Array) return buf;
  if (buf instanceof ArrayBuffer) return new Uint8Array(buf);
  if (ArrayBuffer.isView(buf)) return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  throw new Error('Expected ArrayBuffer or TypedArray for .ftvm binary');
}

/** 解析 .ftvm v1/v2 头、页表与统一 96B (stride=24) 16B 对齐簇元数据。 */
export function parseFtvgHeaderAndTables(buffer) {
  const bytes = toUint8View(buffer);
  if (bytes.byteLength < FTVM_HEADER_BYTES) throw new Error(`Invalid .ftvm buffer: too short (${bytes.byteLength}B)`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== FTVM_MAGIC && magic !== 'FTVG') throw new Error(`Invalid .ftvm magic "${magic}", expected "${FTVM_MAGIC}"`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(4, true);
  if (version !== 1 && version !== 2) throw new Error(`Unsupported .ftvm version ${version}`);

  const flags = dv.getUint32(60, true);
  const header = {
    version, clusterCount: dv.getUint32(8, true), groupCount: dv.getUint32(12, true),
    pageCount: dv.getUint32(16, true), maxLodLevel: dv.getUint32(20, true),
    totalLod0Tris: dv.getUint32(24, true), pageBudgetBytes: dv.getUint32(28, true),
    rootSphere: [dv.getFloat32(32, true), dv.getFloat32(36, true), dv.getFloat32(40, true), dv.getFloat32(44, true)],
    pageTableOffset: dv.getUint32(48, true), clusterMetaOffset: dv.getUint32(52, true),
    pagesDataOffset: dv.getUint32(56, true), flags, attrFlags: flags,
    hasUv: (flags & FTVM_ATTR_UV0) !== 0,
    hasColor0: (flags & FTVM_ATTR_COLOR0) !== 0,
    hasSkin4: (flags & FTVM_ATTR_SKIN4) !== 0,
    hasTangent: (flags & FTVM_ATTR_TANGENT) !== 0,
    clusterMetaStride: FTVM_CLUSTER_META_STRIDE,
  };
  if (bytes.byteLength < header.pagesDataOffset) throw new Error(`Incomplete .ftvm metadata prefix (${bytes.byteLength} < ${header.pagesDataOffset})`);

  const pageTable = new Array(header.pageCount);
  for (let i = 0; i < header.pageCount; i += 1) {
    const o = header.pageTableOffset + i * FTVM_PAGE_ENTRY_BYTES;
    pageTable[i] = {
      pageId: i, byteOffset: dv.getUint32(o, true), byteLength: dv.getUint32(o + 4, true),
      clusterStart: dv.getUint32(o + 8, true), clusterCount: dv.getUint32(o + 12, true),
      lodMin: dv.getUint32(o + 16, true), lodMax: dv.getUint32(o + 20, true),
    };
  }

  const metaBuf = new ArrayBuffer(header.clusterCount * FTVM_CLUSTER_META_BYTES);
  const clusterMetaF32 = new Float32Array(metaBuf), clusterMetaU32 = new Uint32Array(metaBuf);
  if (version === 2) {
    new Uint8Array(metaBuf).set(bytes.subarray(header.clusterMetaOffset, header.clusterMetaOffset + metaBuf.byteLength));
  } else {
    const srcU8 = bytes.subarray(header.clusterMetaOffset, header.clusterMetaOffset + header.clusterCount * 64);
    const dstU8 = new Uint8Array(metaBuf), rs = header.rootSphere;
    for (let c = 0; c < header.clusterCount; c += 1) {
      dstU8.set(srcU8.subarray(c * 64, c * 64 + 64), c * 96);
      const o = c * 24;
      clusterMetaF32[o + 16] = clusterMetaF32[o]; clusterMetaF32[o + 17] = clusterMetaF32[o + 1];
      clusterMetaF32[o + 18] = clusterMetaF32[o + 2]; clusterMetaF32[o + 19] = clusterMetaF32[o + 3];
      clusterMetaF32[o + 20] = rs[0]; clusterMetaF32[o + 21] = rs[1];
      clusterMetaF32[o + 22] = rs[2]; clusterMetaF32[o + 23] = rs[3];
    }
  }
  const lastP = pageTable.length > 0 ? pageTable[pageTable.length - 1] : null;
  return {
    header, pageTable, clusterMetaF32, clusterMetaU32, clusterMetaBuffer: metaBuf,
    hasInlinePages: bytes.byteLength >= (lastP ? (lastP.byteOffset + lastP.byteLength) : header.pagesDataOffset),
  };
}

/** 从流式页字节块内解码单个量化簇（核心 16-bit 位置+Oct8法线 + 可选 UV0..UV3 / Color0..Color3 / Skin4 / Tangent + u8 局部索引）。 */
export function decodeClusterFromPageBytes(pageBytes, offsetInPage, vertCount, triCount, attrFlagsOrHasUv = 0) {
  const attrFlags = typeof attrFlagsOrHasUv === 'boolean' ? (attrFlagsOrHasUv ? FTVM_ATTR_UV0 : 0) : (attrFlagsOrHasUv >>> 0);
  const hasUv = (attrFlags & FTVM_ATTR_UV0) !== 0;
  const bytes = toUint8View(pageBytes);
  const dv = new DataView(bytes.buffer, bytes.byteOffset + offsetInPage, bytes.byteLength - offsetInPage);
  const minX = dv.getFloat32(0, true), minY = dv.getFloat32(4, true), minZ = dv.getFloat32(8, true);
  const extX = dv.getFloat32(12, true), extY = dv.getFloat32(16, true), extZ = dv.getFloat32(20, true);

  const positions = new Float32Array(vertCount * 3), normals = new Float32Array(vertCount * 3), uvs = new Float32Array(vertCount * 2);
  const inv65535 = 1 / 65535, inv2048 = 1 / 2048;
  let cursor = 24;
  for (let i = 0; i < vertCount; i += 1) {
    const qx = dv.getUint16(cursor, true), qy = dv.getUint16(cursor + 2, true), qz = dv.getUint16(cursor + 4, true);
    const nx = dv.getInt8(cursor + 6), ny = dv.getInt8(cursor + 7);
    if (hasUv) { uvs[i * 2] = dv.getInt16(cursor + 8, true) * inv2048; uvs[i * 2 + 1] = dv.getInt16(cursor + 10, true) * inv2048; cursor += 12; }
    else cursor += 8;
    const o3 = i * 3;
    positions[o3] = minX + qx * inv65535 * extX; positions[o3 + 1] = minY + qy * inv65535 * extY; positions[o3 + 2] = minZ + qz * inv65535 * extZ;
    decodeOctNormalI8(nx, ny, normals, o3);
  }
  if (!hasUv) synthesizeBoxUvs(positions, normals, uvs);

  // 可选工业级 SoA 扩展顶点属性流（仅当 attrFlags 对应 bit 置位时读取，零未用属性开销！）
  const readUvStream = () => {
    const out = new Float32Array(vertCount * 2);
    for (let i = 0; i < vertCount; i += 1) { out[i * 2] = dv.getInt16(cursor, true) * inv2048; out[i * 2 + 1] = dv.getInt16(cursor + 2, true) * inv2048; cursor += 4; }
    return out;
  };
  const readRgba8Stream = () => {
    const out = new Uint8Array(vertCount * 4);
    out.set(new Uint8Array(bytes.buffer, bytes.byteOffset + offsetInPage + cursor, vertCount * 4));
    cursor += vertCount * 4;
    return out;
  };
  const uvSets = [
    uvs,
    (attrFlags & FTVM_ATTR_UV1) ? readUvStream() : null,
    (attrFlags & FTVM_ATTR_UV2) ? readUvStream() : null,
    (attrFlags & FTVM_ATTR_UV3) ? readUvStream() : null,
  ];
  const colors = [
    (attrFlags & FTVM_ATTR_COLOR0) ? readRgba8Stream() : null,
    (attrFlags & FTVM_ATTR_COLOR1) ? readRgba8Stream() : null,
    (attrFlags & FTVM_ATTR_COLOR2) ? readRgba8Stream() : null,
    (attrFlags & FTVM_ATTR_COLOR3) ? readRgba8Stream() : null,
  ];
  let blendIndices = null, blendWeights = null, tangents = null;
  if (attrFlags & FTVM_ATTR_SKIN4) {
    blendIndices = readRgba8Stream();
    blendWeights = readRgba8Stream();
  }
  if (attrFlags & FTVM_ATTR_TANGENT) {
    tangents = new Int8Array(vertCount * 4);
    tangents.set(new Int8Array(bytes.buffer, bytes.byteOffset + offsetInPage + cursor, vertCount * 4));
    cursor += vertCount * 4;
  }

  const idxCount = triCount * 3;
  const indices = new Uint16Array(idxCount);
  const rawIdx = new Uint8Array(bytes.buffer, bytes.byteOffset + offsetInPage + cursor, idxCount);
  for (let k = 0; k < idxCount; k += 1) indices[k] = rawIdx[k];
  return {
    positions, normals, uvs, uvSets, colors, blendIndices, blendWeights, tangents, attrFlags,
    indices, aabbMin: [minX, minY, minZ], aabbExtent: [extX, extY, extZ],
  };
}

/** 将已构建的 Cluster DAG 簇数组统一编码为标准 .ftvm v2 多属性二进制页容器（与 Rust Baker 逐字节一致）。 */
export function encodeDagClustersToFtvm({
  clusters,
  groupCount = 1,
  maxLodLevel = 0,
  totalLod0Tris = 0,
  rootSphere = [0, 0, 0, 1],
  pageBudgetBytes = 65536,
} = {}) {
  const sorted = clusters.slice().sort((a, b) => (b.lod - a.lod) || ((a.mortonCode || 0) - (b.mortonCode || 0)));
  const c0 = sorted[0] || null;
  let attrFlags = 0;
  if (c0) {
    if (c0.uvs?.length >= 2 || c0.uvSets?.[0]?.length >= 2) attrFlags |= FTVM_ATTR_UV0;
    if (c0.uvSets?.[1]?.length >= 2) attrFlags |= FTVM_ATTR_UV1;
    if (c0.uvSets?.[2]?.length >= 2) attrFlags |= FTVM_ATTR_UV2;
    if (c0.uvSets?.[3]?.length >= 2) attrFlags |= FTVM_ATTR_UV3;
    if (c0.color0?.length >= 4 || c0.colors?.[0]?.length >= 4) attrFlags |= FTVM_ATTR_COLOR0;
    if (c0.colors?.[1]?.length >= 4) attrFlags |= FTVM_ATTR_COLOR1;
    if (c0.colors?.[2]?.length >= 4) attrFlags |= FTVM_ATTR_COLOR2;
    if (c0.colors?.[3]?.length >= 4) attrFlags |= FTVM_ATTR_COLOR3;
    if (c0.blendIndices?.length >= 4 && c0.blendWeights?.length >= 4) attrFlags |= FTVM_ATTR_SKIN4;
    if (c0.tangents?.length >= 4) attrFlags |= FTVM_ATTR_TANGENT;
  }
  const hasUv = (attrFlags & FTVM_ATTR_UV0) !== 0;
  const vertBytes = hasUv ? 12 : 8;
  const extStride = computeExtendedAttrStride(attrFlags);
  const budget = Math.max(4096, pageBudgetBytes);
  const pages = [];
  const placements = [];
  let curChunks = [], curLen = 0, curStart = 0, curCount = 0, lodMin = 999, lodMax = 0;

  const writeUvStream = (dv, uvsArr, vCnt, off) => {
    for (let i = 0; i < vCnt; i += 1) {
      dv.setInt16(off, Math.max(-32767, Math.min(32767, Math.round((uvsArr ? uvsArr[i * 2] : 0) * 2048))), true);
      dv.setInt16(off + 2, Math.max(-32767, Math.min(32767, Math.round((uvsArr ? uvsArr[i * 2 + 1] : 0) * 2048))), true);
      off += 4;
    }
    return off;
  };
  const writeU8x4Stream = (u8, arr, vCnt, off, defVal = 255) => {
    const need = vCnt * 4;
    if (arr && arr.length >= need) u8.set(arr.subarray ? arr.subarray(0, need) : arr.slice(0, need), off);
    else u8.fill(defVal, off, off + need);
    return off + need;
  };

  for (let ci = 0; ci < sorted.length; ci += 1) {
    const c = sorted[ci];
    const vCnt = c.positions.length / 3;
    const idxPad = (c.indices.length + 3) & ~3;
    const buf = new ArrayBuffer(24 + vCnt * (vertBytes + extStride) + idxPad);
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);
    const ex = Math.max(1e-5, c.aabbMax[0] - c.aabbMin[0]);
    const ey = Math.max(1e-5, c.aabbMax[1] - c.aabbMin[1]);
    const ez = Math.max(1e-5, c.aabbMax[2] - c.aabbMin[2]);
    dv.setFloat32(0, c.aabbMin[0], true); dv.setFloat32(4, c.aabbMin[1], true); dv.setFloat32(8, c.aabbMin[2], true);
    dv.setFloat32(12, ex, true); dv.setFloat32(16, ey, true); dv.setFloat32(20, ez, true);
    const uv0Src = c.uvs || c.uvSets?.[0] || null;
    let o = 24;
    for (let i = 0; i < vCnt; i += 1) {
      dv.setUint16(o, Math.round(Math.max(0, Math.min(1, (c.positions[i * 3] - c.aabbMin[0]) / ex)) * 65535), true);
      dv.setUint16(o + 2, Math.round(Math.max(0, Math.min(1, (c.positions[i * 3 + 1] - c.aabbMin[1]) / ey)) * 65535), true);
      dv.setUint16(o + 4, Math.round(Math.max(0, Math.min(1, (c.positions[i * 3 + 2] - c.aabbMin[2]) / ez)) * 65535), true);
      const oct = encodeOctNormalI8(c.normals[i * 3], c.normals[i * 3 + 1], c.normals[i * 3 + 2]);
      u8[o + 6] = oct[0]; u8[o + 7] = oct[1];
      if (hasUv) {
        dv.setInt16(o + 8, Math.max(-32767, Math.min(32767, Math.round((uv0Src ? uv0Src[i * 2] : 0) * 2048))), true);
        dv.setInt16(o + 10, Math.max(-32767, Math.min(32767, Math.round((uv0Src ? uv0Src[i * 2 + 1] : 0) * 2048))), true);
      }
      o += vertBytes;
    }
    if (attrFlags & FTVM_ATTR_UV1) o = writeUvStream(dv, c.uvSets?.[1], vCnt, o);
    if (attrFlags & FTVM_ATTR_UV2) o = writeUvStream(dv, c.uvSets?.[2], vCnt, o);
    if (attrFlags & FTVM_ATTR_UV3) o = writeUvStream(dv, c.uvSets?.[3], vCnt, o);
    if (attrFlags & FTVM_ATTR_COLOR0) o = writeU8x4Stream(u8, c.color0 || c.colors?.[0], vCnt, o, 255);
    if (attrFlags & FTVM_ATTR_COLOR1) o = writeU8x4Stream(u8, c.colors?.[1], vCnt, o, 255);
    if (attrFlags & FTVM_ATTR_COLOR2) o = writeU8x4Stream(u8, c.colors?.[2], vCnt, o, 255);
    if (attrFlags & FTVM_ATTR_COLOR3) o = writeU8x4Stream(u8, c.colors?.[3], vCnt, o, 255);
    if (attrFlags & FTVM_ATTR_SKIN4) {
      o = writeU8x4Stream(u8, c.blendIndices, vCnt, o, 0);
      o = writeU8x4Stream(u8, c.blendWeights, vCnt, o, 0);
    }
    if (attrFlags & FTVM_ATTR_TANGENT) {
      const need = vCnt * 4;
      if (c.tangents && c.tangents.length >= need) {
        for (let k = 0; k < need; k += 1) dv.setInt8(o + k, c.tangents[k]);
      } else {
        for (let i = 0; i < vCnt; i += 1) { dv.setInt8(o + i * 4, 127); dv.setInt8(o + i * 4 + 1, 0); dv.setInt8(o + i * 4 + 2, 0); dv.setInt8(o + i * 4 + 3, 127); }
      }
      o += need;
    }
    for (let k = 0; k < c.indices.length; k += 1) u8[o + k] = c.indices[k];

    if (curCount > 0 && curLen + u8.byteLength > budget) {
      pages.push({ chunks: curChunks, byteLength: curLen, clusterStart: curStart, clusterCount: curCount, lodMin, lodMax });
      curChunks = []; curLen = 0; curStart = ci; curCount = 0; lodMin = 999, lodMax = 0;
    }
    placements.push({ pageId: pages.length, offsetInPage: curLen });
    curChunks.push(u8); curLen += u8.byteLength; curCount += 1;
    if (c.lod < lodMin) lodMin = c.lod; if (c.lod > lodMax) lodMax = c.lod;
  }
  if (curCount > 0) pages.push({ chunks: curChunks, byteLength: curLen, clusterStart: curStart, clusterCount: curCount, lodMin, lodMax });

  const pageTableOffset = FTVM_HEADER_BYTES;
  const clusterMetaOffset = (pageTableOffset + pages.length * FTVM_PAGE_ENTRY_BYTES + 15) & ~15;
  const pagesDataOffset = (clusterMetaOffset + sorted.length * FTVM_CLUSTER_META_BYTES + 15) & ~15;
  const totalBytes = pagesDataOffset + pages.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(totalBytes);
  const dv = new DataView(out.buffer);
  out[0] = 70; out[1] = 84; out[2] = 86; out[3] = 77; // FTVM
  dv.setUint32(4, FTVM_VERSION, true);
  dv.setUint32(8, sorted.length, true);
  dv.setUint32(12, groupCount, true);
  dv.setUint32(16, pages.length, true);
  dv.setUint32(20, maxLodLevel, true);
  dv.setUint32(24, totalLod0Tris, true);
  dv.setUint32(28, budget, true);
  dv.setFloat32(32, rootSphere[0], true); dv.setFloat32(36, rootSphere[1], true);
  dv.setFloat32(40, rootSphere[2], true); dv.setFloat32(44, rootSphere[3], true);
  dv.setUint32(48, pageTableOffset, true); dv.setUint32(52, clusterMetaOffset, true); dv.setUint32(56, pagesDataOffset, true);
  dv.setUint32(60, attrFlags, true);

  let runOff = pagesDataOffset;
  for (let i = 0; i < pages.length; i += 1) {
    const p = pages[i], o = pageTableOffset + i * FTVM_PAGE_ENTRY_BYTES;
    dv.setUint32(o, runOff, true); dv.setUint32(o + 4, p.byteLength, true);
    dv.setUint32(o + 8, p.clusterStart, true); dv.setUint32(o + 12, p.clusterCount, true);
    dv.setUint32(o + 16, p.lodMin, true); dv.setUint32(o + 20, p.lodMax, true);
    let po = runOff;
    for (const ch of p.chunks) { out.set(ch, po); po += ch.byteLength; }
    runOff += p.byteLength;
  }
  for (let i = 0; i < sorted.length; i += 1) {
    const c = sorted[i], pl = placements[i], o = clusterMetaOffset + i * FTVM_CLUSTER_META_BYTES;
    const ss = c.selfLodSphere || c.sphere;
    const ps = c.parentLodSphere || rootSphere;
    dv.setFloat32(o, c.sphere[0], true); dv.setFloat32(o + 4, c.sphere[1], true); dv.setFloat32(o + 8, c.sphere[2], true); dv.setFloat32(o + 12, c.sphere[3], true);
    dv.setFloat32(o + 16, c.cone[0], true); dv.setFloat32(o + 20, c.cone[1], true); dv.setFloat32(o + 24, c.cone[2], true); dv.setFloat32(o + 28, c.cone[3], true);
    dv.setFloat32(o + 32, c.selfErr, true); dv.setFloat32(o + 36, c.parentErr, true); dv.setFloat32(o + 40, c.lod, true); dv.setFloat32(o + 44, c.groupId, true);
    dv.setUint32(o + 48, pl.pageId, true); dv.setUint32(o + 52, pl.offsetInPage, true);
    dv.setUint32(o + 56, c.positions.length / 3, true); dv.setUint32(o + 60, c.indices.length / 3, true);
    dv.setFloat32(o + 64, ss[0], true); dv.setFloat32(o + 68, ss[1], true); dv.setFloat32(o + 72, ss[2], true); dv.setFloat32(o + 76, ss[3], true);
    dv.setFloat32(o + 80, ps[0], true); dv.setFloat32(o + 84, ps[1], true); dv.setFloat32(o + 88, ps[2], true); dv.setFloat32(o + 92, ps[3], true);
  }
  return out;
}

/** 从已烘焙 .ftvm v2 中提取指定 LOD 层的完整合并网格（供 FT-Instance / Single Object 共享同一 Cluster DAG 烘焙真源！）。 */
export function extractLodMeshFromFtvm(ftvmBuffer, lodLevel = 0) {
  const bytes = toUint8View(ftvmBuffer);
  const { header, pageTable, clusterMetaF32, clusterMetaU32 } = parseFtvgHeaderAndTables(bytes);
  const targetLod = Math.max(0, Math.min(header.maxLodLevel, Math.round(lodLevel)));
  const decList = [];
  let totalVerts = 0, totalIdx = 0;
  for (let c = 0; c < header.clusterCount; c += 1) {
    const o = c * FTVM_CLUSTER_META_STRIDE;
    if (Math.round(clusterMetaF32[o + 10]) !== targetLod) continue;
    const pid = clusterMetaU32[o + 12];
    const pEntry = pageTable[pid];
    const dec = decodeClusterFromPageBytes(
      bytes.subarray(pEntry.byteOffset, pEntry.byteOffset + pEntry.byteLength),
      clusterMetaU32[o + 13], clusterMetaU32[o + 14], clusterMetaU32[o + 15] & 0xffff, header.attrFlags
    );
    decList.push({ cid: c, dec });
    totalVerts += dec.positions.length / 3;
    totalIdx += dec.indices.length;
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const clusterIds = new Float32Array(totalVerts);
  const indices = totalVerts > 65535 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);
  let vOff = 0, iOff = 0;
  for (let k = 0; k < decList.length; k += 1) {
    const { cid, dec } = decList[k];
    const vc = dec.positions.length / 3;
    positions.set(dec.positions, vOff * 3);
    normals.set(dec.normals, vOff * 3);
    uvs.set(dec.uvs, vOff * 2);
    clusterIds.fill(cid + 1, vOff, vOff + vc);
    for (let t = 0; t < dec.indices.length; t += 1) indices[iOff + t] = dec.indices[t] + vOff;
    vOff += vc; iOff += dec.indices.length;
  }
  return {
    positions, normals, uvs, hasUv: Boolean(header.hasUv), attrFlags: header.attrFlags,
    clusterIds, indices, lodLevel: targetLod, clusterCount: decList.length, triCount: totalIdx / 3,
  };
}

/** 兼容多档手工输入打包为 .ftvm v2（推荐使用真 QEM Cluster DAG 烘焙器 buildVirtualMeshDagToFtvm 或 Rust Baker）。 */
export function encodeMultiLodMeshesToFtvg({ lodMeshes = [], pageBudgetBytes = 65536, maxTrisPerCluster = 128 } = {}) {
  if (!lodMeshes.length) throw new Error('lodMeshes must be non-empty');
  const maxVerts = 64;
  const allClusters = [];
  const p0 = lodMeshes[0].positions;
  let rmn = [Infinity, Infinity, Infinity], rmx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p0.length; i += 3) {
    for (let k = 0; k < 3; k += 1) { if (p0[i + k] < rmn[k]) rmn[k] = p0[i + k]; if (p0[i + k] > rmx[k]) rmx[k] = p0[i + k]; }
  }
  const rc = [(rmn[0] + rmx[0]) * 0.5, (rmn[1] + rmx[1]) * 0.5, (rmn[2] + rmx[2]) * 0.5];
  const rootSphere = [rc[0], rc[1], rc[2], Math.max(1e-4, Math.hypot(rmx[0] - rc[0], rmx[1] - rc[1], rmx[2] - rc[2]))];

  for (let lod = 0; lod < lodMeshes.length; lod += 1) {
    const { positions, indices } = lodMeshes[lod];
    const selfErr = lod === 0 ? 0 : (lodMeshes[lod].error ?? rootSphere[3] * 0.01 * (2.2 ** lod));
    const parentErr = lod === lodMeshes.length - 1 ? 1e30 : (lodMeshes[lod + 1].error ?? rootSphere[3] * 0.01 * (2.2 ** (lod + 1)));
    const tCount = Math.floor(indices.length / 3);
    let curMap = new Map(), curPos = [], curIdx = [];
    const flush = () => {
      if (!curIdx.length) return;
      const vCnt = curPos.length / 3;
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < curPos.length; i += 3) {
        for (let k = 0; k < 3; k += 1) { if (curPos[i + k] < mn[k]) mn[k] = curPos[i + k]; if (curPos[i + k] > mx[k]) mx[k] = curPos[i + k]; }
      }
      const cx = (mn[0] + mx[0]) * 0.5, cy = (mn[1] + mx[1]) * 0.5, cz = (mn[2] + mx[2]) * 0.5;
      let r2 = 0, ax = 0, ay = 0, az = 0;
      const norms = new Float32Array(vCnt * 3);
      for (let i = 0; i < curPos.length; i += 3) r2 = Math.max(r2, (curPos[i] - cx) ** 2 + (curPos[i + 1] - cy) ** 2 + (curPos[i + 2] - cz) ** 2);
      for (let k = 0; k < curIdx.length; k += 3) {
        const a = curIdx[k] * 3, b = curIdx[k + 1] * 3, c = curIdx[k + 2] * 3;
        const nx = (curPos[b + 1] - curPos[a + 1]) * (curPos[c + 2] - curPos[a + 2]) - (curPos[b + 2] - curPos[a + 2]) * (curPos[c + 1] - curPos[a + 1]);
        const ny = (curPos[b + 2] - curPos[a + 2]) * (curPos[c] - curPos[a]) - (curPos[b] - curPos[a]) * (curPos[c + 2] - curPos[a + 2]);
        const nz = (curPos[b] - curPos[a]) * (curPos[c + 1] - curPos[a + 1]) - (curPos[b + 1] - curPos[a + 1]) * (curPos[c] - curPos[a]);
        norms[a] += nx; norms[a + 1] += ny; norms[a + 2] += nz; norms[b] += nx; norms[b + 1] += ny; norms[b + 2] += nz; norms[c] += nx; norms[c + 1] += ny; norms[c + 2] += nz;
        ax += nx; ay += ny; az += nz;
      }
      for (let i = 0; i < norms.length; i += 3) { const l = Math.hypot(norms[i], norms[i + 1], norms[i + 2]) || 1; norms[i] /= l; norms[i + 1] /= l; norms[i + 2] /= l; }
      const al = Math.hypot(ax, ay, az) || 1;
      allClusters.push({
        lod, groupId: lod + 1, selfErr, parentErr, aabbMin: mn, aabbMax: mx,
        sphere: [cx, cy, cz, Math.max(1e-4, Math.sqrt(r2))],
        selfLodSphere: rootSphere, parentLodSphere: rootSphere,
        cone: [ax / al, ay / al, az / al, lod >= lodMeshes.length - 1 ? 1.0 : 0.72],
        positions: curPos, normals: norms, indices: curIdx,
      });
      curMap = new Map(); curPos = []; curIdx = [];
    };
    for (let t = 0; t < tCount; t += 1) {
      const g0 = indices[t * 3], g1 = indices[t * 3 + 1], g2 = indices[t * 3 + 2];
      let nv = (!curMap.has(g0) ? 1 : 0) + (!curMap.has(g1) && g1 !== g0 ? 1 : 0) + (!curMap.has(g2) && g2 !== g0 && g2 !== g1 ? 1 : 0);
      if (curIdx.length / 3 >= maxTrisPerCluster || curPos.length / 3 + nv > maxVerts) flush();
      for (const vi of [g0, g1, g2]) {
        let li = curMap.get(vi);
        if (li === undefined) { li = curPos.length / 3; curMap.set(vi, li); curPos.push(positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]); }
        curIdx.push(li);
      }
    }
    flush();
  }
  return encodeDagClustersToFtvm({ clusters: allClusters, groupCount: lodMeshes.length, maxLodLevel: lodMeshes.length - 1, totalLod0Tris: Math.floor(lodMeshes[0].indices.length / 3), rootSphere, pageBudgetBytes });
}
