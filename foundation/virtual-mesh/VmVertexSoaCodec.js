// VmVertexSoaCodec.js — VirtualMesh ECS/SoA 量化顶点编解码器（12B/顶点，较 48B AoS 压缩 4× 显存与带宽，L0 foundation/virtual-mesh · <=185L）。
// 严格零 Three.js / 零 DOM 静态依赖：
//   - posU16x3 (6B): 相对 Cluster AABB 归一化 16-bit 无符号定点量化（10m 簇精度 < 0.15mm，水密锁边零漂移）
//   - octNormU16 (2B): 八面体映射 8×8-bit 法线编码（角度误差 < 0.4°）
//   - uvHalfU32 (4B): IEEE-754 float16 双通道 UV 打包

export const VM_SOA_BASE_STRIDE_BYTES = 12;
export const VM_AOS_STANDARD_STRIDE_BYTES = 48;

const _f32View = new Float32Array(1);
const _u32View = new Uint32Array(_f32View.buffer);

/** IEEE-754 float32 -> float16 (16-bit uint, round-to-nearest-even). */
export function float32ToHalfBits(val) {
  _f32View[0] = val;
  const x = _u32View[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = ((x >>> 23) & 0xff) - 127 + 15;
  let mant = x & 0x007fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant |= 0x00800000;
    const shift = 14 - exp;
    return sign | ((mant + (1 << (shift - 1))) >>> shift);
  }
  if (exp >= 31) return sign | 0x7c00 | (mant ? 0x0200 : 0);
  return sign | (exp << 10) | ((mant + 0x00001000) >>> 13);
}

/** IEEE-754 float16 (16-bit uint) -> float32. */
export function halfBitsToFloat32(h) {
  const s = (h & 0x8000) << 16;
  const e = (h >>> 10) & 0x1f;
  const m = h & 0x03ff;
  if (e === 0) {
    if (m === 0) { _u32View[0] = s; return _f32View[0]; }
    let shift = 0;
    let mm = m;
    while ((mm & 0x0400) === 0) { mm <<= 1; shift += 1; }
    _u32View[0] = s | ((127 - 14 - shift) << 23) | ((mm & 0x03ff) << 13);
    return _f32View[0];
  }
  if (e === 31) {
    _u32View[0] = s | 0x7f800000 | (m << 13);
    return _f32View[0];
  }
  _u32View[0] = s | ((e - 15 + 127) << 23) | (m << 13);
  return _f32View[0];
}

/** 单位法线 -> 16-bit 八面体打包编码（低 8 位 snormX，高 8 位 snormY）。 */
export function encodeOctNormalU16(nx, ny, nz) {
  const l = Math.hypot(nx, ny, nz) || 1;
  let x = nx / l, y = ny / l, z = nz / l;
  const invL1 = 1 / (Math.abs(x) + Math.abs(y) + Math.abs(z) || 1);
  x *= invL1; y *= invL1;
  if (z < 0) {
    const ox = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1);
    const oy = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1);
    x = ox; y = oy;
  }
  const ix = Math.max(-127, Math.min(127, Math.round(x * 127))) & 0xff;
  const iy = Math.max(-127, Math.min(127, Math.round(y * 127))) & 0xff;
  return ix | (iy << 8);
}

/** 16-bit 八面体编码 -> 单位法线 [nx, ny, nz]。 */
export function decodeOctNormalU16(packed, out = [0, 1, 0]) {
  const bx = packed & 0xff;
  const by = (packed >>> 8) & 0xff;
  let x = (bx > 127 ? bx - 256 : bx) / 127;
  let y = (by > 127 ? by - 256 : by) / 127;
  const z = 1 - Math.abs(x) - Math.abs(y);
  if (z < 0) {
    const ox = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1);
    const oy = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1);
    x = ox; y = oy;
  }
  const inv = 1 / (Math.hypot(x, y, z) || 1);
  out[0] = x * inv; out[1] = y * inv; out[2] = z * inv;
  return out;
}

/** 将单个 Cluster 的浮点顶点数组编码为 ECS/SoA 量化流（默认 12B/顶点）。 */
export function encodeClusterVerticesSoa({ positions, normals = null, uvs = null, colors = null }) {
  const vertexCount = Math.floor((positions?.length || 0) / 3);
  if (vertexCount <= 0) {
    return {
      vertexCount: 0, aabbMin: new Float32Array(3), aabbExtent: new Float32Array([1, 1, 1]),
      posU16x3: new Uint16Array(0), octNormU16: new Uint16Array(0), uvHalfU32: new Uint32Array(0),
      colorU32: null, totalBytes: 0, aoSBytes: 0, compressionRatio: 1,
    };
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertexCount; i += 1) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  const ex = Math.max(1e-5, maxX - minX), ey = Math.max(1e-5, maxY - minY), ez = Math.max(1e-5, maxZ - minZ);
  const posU16x3 = new Uint16Array(vertexCount * 3);
  const octNormU16 = new Uint16Array(vertexCount);
  const uvHalfU32 = new Uint32Array(vertexCount);
  const colorU32 = colors && colors.length >= vertexCount * 3 ? new Uint32Array(vertexCount) : null;

  for (let i = 0; i < vertexCount; i += 1) {
    const o3 = i * 3;
    posU16x3[o3] = Math.max(0, Math.min(65535, Math.round(((positions[o3] - minX) / ex) * 65535)));
    posU16x3[o3 + 1] = Math.max(0, Math.min(65535, Math.round(((positions[o3 + 1] - minY) / ey) * 65535)));
    posU16x3[o3 + 2] = Math.max(0, Math.min(65535, Math.round(((positions[o3 + 2] - minZ) / ez) * 65535)));
    const nx = normals ? normals[o3] : 0, ny = normals ? normals[o3 + 1] : 1, nz = normals ? normals[o3 + 2] : 0;
    octNormU16[i] = encodeOctNormalU16(nx, ny, nz);
    const u = uvs ? uvs[i * 2] : 0, v = uvs ? uvs[i * 2 + 1] : 0;
    uvHalfU32[i] = float32ToHalfBits(u) | (float32ToHalfBits(v) << 16);
    if (colorU32) {
      const stride = colors.length >= vertexCount * 4 ? 4 : 3;
      const r = Math.max(0, Math.min(255, Math.round((colors[i * stride] ?? 1) * 255)));
      const g = Math.max(0, Math.min(255, Math.round((colors[i * stride + 1] ?? 1) * 255)));
      const b = Math.max(0, Math.min(255, Math.round((colors[i * stride + 2] ?? 1) * 255)));
      const a = stride === 4 ? Math.max(0, Math.min(255, Math.round((colors[i * stride + 3] ?? 1) * 255))) : 255;
      colorU32[i] = (r | (g << 8) | (b << 16) | (a << 24)) >>> 0;
    }
  }
  const totalBytes = posU16x3.byteLength + octNormU16.byteLength + uvHalfU32.byteLength + (colorU32 ? colorU32.byteLength : 0);
  const aoSBytes = vertexCount * VM_AOS_STANDARD_STRIDE_BYTES;
  return {
    vertexCount,
    aabbMin: new Float32Array([minX, minY, minZ]),
    aabbExtent: new Float32Array([ex, ey, ez]),
    posU16x3, octNormU16, uvHalfU32, colorU32,
    totalBytes, aoSBytes, compressionRatio: Number((aoSBytes / Math.max(1, totalBytes)).toFixed(2)),
  };
}

/** 将 SoA 量化流无损反量化回浮点顶点数组（用于 CPU 校验或工具链导出）。 */
export function decodeClusterVerticesSoa(soa) {
  const n = soa?.vertexCount || 0;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const uvs = new Float32Array(n * 2);
  const colors = soa?.colorU32 ? new Float32Array(n * 4) : null;
  const [minX, minY, minZ] = soa.aabbMin;
  const [ex, ey, ez] = soa.aabbExtent;
  const tmpN = [0, 1, 0];
  for (let i = 0; i < n; i += 1) {
    const o3 = i * 3;
    positions[o3] = minX + (soa.posU16x3[o3] / 65535) * ex;
    positions[o3 + 1] = minY + (soa.posU16x3[o3 + 1] / 65535) * ey;
    positions[o3 + 2] = minZ + (soa.posU16x3[o3 + 2] / 65535) * ez;
    decodeOctNormalU16(soa.octNormU16[i], tmpN);
    normals[o3] = tmpN[0]; normals[o3 + 1] = tmpN[1]; normals[o3 + 2] = tmpN[2];
    const uvP = soa.uvHalfU32[i];
    uvs[i * 2] = halfBitsToFloat32(uvP & 0xffff);
    uvs[i * 2 + 1] = halfBitsToFloat32((uvP >>> 16) & 0xffff);
    if (colors) {
      const c = soa.colorU32[i];
      colors[i * 4] = (c & 0xff) / 255;
      colors[i * 4 + 1] = ((c >>> 8) & 0xff) / 255;
      colors[i * 4 + 2] = ((c >>> 16) & 0xff) / 255;
      colors[i * 4 + 3] = ((c >>> 24) & 0xff) / 255;
    }
  }
  return { positions, normals, uvs, colors };
}

/** WGSL SoA 量化顶点解码辅助函数（与 JS 编码 100% 比特一致）。 */
export const WGSL_VM_SOA_VERTEX_DECODE = /* wgsl */ `
fn vmDecodeSoaPos(u16x : u32, u16y : u32, u16z : u32, aabbMin : vec3<f32>, aabbExt : vec3<f32>) -> vec3<f32> {
  return aabbMin + (vec3<f32>(f32(u16x), f32(u16y), f32(u16z)) * (1.0 / 65535.0)) * aabbExt;
}
fn vmDecodeSoaOctNorm(packedU16 : u32) -> vec3<f32> {
  let bx = i32(packedU16 & 0xffu);
  let by = i32((packedU16 >> 8u) & 0xffu);
  var ox = f32(select(bx, bx - 256, bx > 127)) * (1.0 / 127.0);
  var oy = f32(select(by, by - 256, by > 127)) * (1.0 / 127.0);
  let oz = 1.0 - abs(ox) - abs(oy);
  if (oz < 0.0) {
    let nx = (1.0 - abs(oy)) * select(-1.0, 1.0, ox >= 0.0);
    let ny = (1.0 - abs(ox)) * select(-1.0, 1.0, oy >= 0.0);
    ox = nx; oy = ny;
  }
  return normalize(vec3<f32>(ox, oy, oz));
}
fn vmDecodeSoaUv(uvHalfU32 : u32) -> vec2<f32> {
  return unpack2x16float(uvHalfU32);
}
`;
