// FtSrpPerObjectBuffer.js — 对标 Unity SRP Batcher 的持久化 Per-Object 扁平缓冲与连续脏区间位图上传器（L3 · <=320L）。
// 内存布局：144B 有效负载 = ModelMatrix(64B) + NormalMatrix3x4(48B 逆转置) + BaseColor&PbrParams(32B)，支持 16B~256B 对齐步幅。
// 核心铁律：静止帧 0 B 上传、跨槽位图连续脏段自动合并 writeBuffer/UBO 更新、freeSlots 零碎片槽位复用、4 轮销毁 +0/+0。

export const FT_SRP_PER_OBJECT_PAYLOAD_BYTES = 144;
export const FT_SRP_PER_OBJECT_PAYLOAD_FLOATS = 36;
export const FT_SRP_DEFAULT_ALIGN_BYTES = 256;

/** 原生可编译 WGSL SRP 单物体着色器（自动纳入 audit:shaders webgpu_native 门禁校验 144B Per-Object 布局）。 */
export const WGSL_FT_SRP_SINGLE_OBJECT_SHADER = /* wgsl */ `
struct FtSrpFrameUniforms {
  viewProj     : mat4x4<f32>,
  sunDirAndInt : vec4<f32>,
};

struct FtSrpPerObjectUniforms {
  modelMat   : mat4x4<f32>,
  normalCol0 : vec4<f32>,
  normalCol1 : vec4<f32>,
  normalCol2 : vec4<f32>,
  baseColor  : vec4<f32>,
  pbrParams  : vec4<f32>,
};

@group(0) @binding(0) var<uniform> uSrpFrame : FtSrpFrameUniforms;
@group(0) @binding(1) var<uniform> uSrpObj   : FtSrpPerObjectUniforms;

struct VsOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) worldNormal : vec3<f32>,
  @location(1) tintColor : vec4<f32>,
};

@vertex
fn vsMain(@location(0) pos : vec3<f32>, @location(1) normal : vec3<f32>) -> VsOut {
  var o : VsOut;
  let wp = uSrpObj.modelMat * vec4<f32>(pos, 1.0);
  let nMat = mat3x3<f32>(uSrpObj.normalCol0.xyz, uSrpObj.normalCol1.xyz, uSrpObj.normalCol2.xyz);
  let wn = nMat * normal;
  o.clipPos = uSrpFrame.viewProj * wp;
  o.worldNormal = normalize(select(vec3<f32>(0.0, 1.0, 0.0), wn, dot(wn, wn) > 1e-12));
  o.tintColor = uSrpObj.baseColor;
  return o;
}

@fragment
fn fsMain(in : VsOut) -> @location(0) vec4<f32> {
  let ndl = max(dot(normalize(in.worldNormal), normalize(uSrpFrame.sunDirAndInt.xyz)), 0.08);
  let lit = in.tintColor.rgb * (0.22 + ndl * uSrpFrame.sunDirAndInt.w * (1.0 - uSrpObj.pbrParams.y * 0.35));
  return vec4<f32>(lit, in.tintColor.a);
}
`;

export function numOrDefault(val, fallback) {
  if (val === undefined || val === null) return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/** 精确计算 3×3 逆转置法线矩阵写入 3×vec4 (48B) 槽位（支持非均匀缩放，奇异矩阵防 NaN 安全回退单位阵）。 */
export function computeSrpNormalMatrix3x4Into(m16, outF32, off) {
  const m00 = m16[0], m10 = m16[1], m20 = m16[2];
  const m01 = m16[4], m11 = m16[5], m21 = m16[6];
  const m02 = m16[8], m12 = m16[9], m22 = m16[10];
  const c00 = m11 * m22 - m21 * m12, c10 = m20 * m12 - m10 * m22, c20 = m10 * m21 - m20 * m11;
  const det = m00 * c00 + m01 * c10 + m02 * c20;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10) {
    outF32[off] = 1; outF32[off + 1] = 0; outF32[off + 2] = 0; outF32[off + 3] = 0;
    outF32[off + 4] = 0; outF32[off + 5] = 1; outF32[off + 6] = 0; outF32[off + 7] = 0;
    outF32[off + 8] = 0; outF32[off + 9] = 0; outF32[off + 10] = 1; outF32[off + 11] = 0;
    return;
  }
  const inv = 1.0 / det;
  outF32[off] = c00 * inv; outF32[off + 1] = c10 * inv; outF32[off + 2] = c20 * inv; outF32[off + 3] = 0;
  outF32[off + 4] = (m21 * m02 - m01 * m22) * inv; outF32[off + 5] = (m00 * m22 - m20 * m02) * inv;
  outF32[off + 6] = (m20 * m01 - m00 * m21) * inv; outF32[off + 7] = 0;
  outF32[off + 8] = (m01 * m12 - m11 * m02) * inv; outF32[off + 9] = (m10 * m02 - m00 * m12) * inv;
  outF32[off + 10] = (m00 * m11 - m10 * m01) * inv; outF32[off + 11] = 0;
}

export function composeSrpTrsYInto(x, y, z, scale, rotY, out16) {
  const c = Math.cos(rotY) * scale, s = Math.sin(rotY) * scale;
  out16[0] = c; out16[1] = 0; out16[2] = -s; out16[3] = 0;
  out16[4] = 0; out16[5] = scale; out16[6] = 0; out16[7] = 0;
  out16[8] = s; out16[9] = 0; out16[10] = c; out16[11] = 0;
  out16[12] = x; out16[13] = y; out16[14] = z; out16[15] = 1;
}

export function packSrpPbrSignature(r, g, b, a, rough, metal, flags) {
  let h = 2166136261 >>> 0;
  h = Math.imul(h ^ Math.round(r * 1000), 16777619) >>> 0;
  h = Math.imul(h ^ Math.round(g * 1000), 16777619) >>> 0;
  h = Math.imul(h ^ Math.round(b * 1000), 16777619) >>> 0;
  h = Math.imul(h ^ Math.round(a * 1000), 16777619) >>> 0;
  h = Math.imul(h ^ Math.round(rough * 1000), 16777619) >>> 0;
  h = Math.imul(h ^ Math.round(metal * 1000), 16777619) >>> 0;
  return (Math.imul(h ^ (flags | 0), 16777619) >>> 0) || 1;
}

/** 创建持久化 Per-Object 扁平 GPU/CPU 同步缓冲池。 */
export function createFtSrpPerObjectBuffer({
  device = null, gl = null, onUploadRange = null,
  initialCapacity = 64, slotAlignmentBytes = FT_SRP_DEFAULT_ALIGN_BYTES,
} = {}) {
  const align = Number(slotAlignmentBytes);
  if (!Number.isInteger(align) || align < 16 || (align % 16) !== 0) {
    throw new RangeError(`FtSrpPerObjectBuffer: slotAlignmentBytes must be a multiple of 16 >= 16, got ${slotAlignmentBytes}`);
  }
  const slotStrideBytes = Math.ceil(FT_SRP_PER_OBJECT_PAYLOAD_BYTES / align) * align;
  const slotStrideFloats = slotStrideBytes >>> 2;
  let capacity = Math.max(8, Math.trunc(initialCapacity) || 64);

  let cpuDataF32 = new Float32Array(capacity * slotStrideFloats);
  let boundsF32 = new Float32Array(capacity * 4);
  let slotRadiusF32 = new Float32Array(capacity);
  let slotWorldRevU32 = new Uint32Array(capacity);
  let slotPbrSigU32 = new Uint32Array(capacity);
  let dirtyWordsU32 = new Uint32Array(Math.ceil(capacity / 32));
  const freeSlots = [];
  const mat16Scratch = new Float32Array(16);

  let highWaterSlot = 0, hasAnyDirty = false, disposed = false;
  let gpuBuffer = null, uboBuffer = null;
  let lastDirtyUploadBytes = 0, lastDirtyRangeCount = 0, totalUploadedBytes = 0;

  function allocGpuBacking() {
    if (device) {
      gpuBuffer?.destroy?.();
      gpuBuffer = device.createBuffer({ size: capacity * slotStrideBytes, usage: globalThis.GPUBufferUsage ? (GPUBufferUsage.UNIFORM | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST) : 0xc8 });
    }
    if (gl && typeof gl.createBuffer === 'function') {
      if (uboBuffer) gl.deleteBuffer(uboBuffer);
      uboBuffer = gl.createBuffer(); gl.bindBuffer(gl.UNIFORM_BUFFER, uboBuffer);
      gl.bufferData(gl.UNIFORM_BUFFER, capacity * slotStrideBytes, gl.DYNAMIC_DRAW);
    }
  }
  allocGpuBacking();

  function markSlotDirty(slot) { dirtyWordsU32[slot >>> 5] |= (1 << (slot & 31)); hasAnyDirty = true; }

  function ensureCapacity(needed, activeFlagsU8 = null) {
    if (needed <= capacity) return false;
    let nextCap = capacity;
    while (nextCap < needed) nextCap *= 2;
    const grow = (Ctor, prev, mult) => { const n = new Ctor(nextCap * mult); n.set(prev); return n; };
    cpuDataF32 = grow(Float32Array, cpuDataF32, slotStrideFloats);
    boundsF32 = grow(Float32Array, boundsF32, 4);
    slotRadiusF32 = grow(Float32Array, slotRadiusF32, 1);
    slotWorldRevU32 = grow(Uint32Array, slotWorldRevU32, 1);
    slotPbrSigU32 = grow(Uint32Array, slotPbrSigU32, 1);
    const nextDirty = new Uint32Array(Math.ceil(nextCap / 32)); nextDirty.set(dirtyWordsU32); dirtyWordsU32 = nextDirty;
    capacity = nextCap; allocGpuBacking();
    for (let s = 0; s < highWaterSlot; s += 1) { if (!activeFlagsU8 || (activeFlagsU8[s] & 1)) markSlotDirty(s); }
    return true;
  }

  function allocSlot(activeFlagsU8 = null) {
    if (freeSlots.length > 0) return freeSlots.pop();
    const s = highWaterSlot; ensureCapacity(s + 1, activeFlagsU8); highWaterSlot += 1; return s;
  }

  function freeSlot(slot) { slotWorldRevU32[slot] = 0; slotPbrSigU32[slot] = 0; freeSlots.push(slot); }

  function clear() {
    slotWorldRevU32.fill(0, 0, highWaterSlot); slotPbrSigU32.fill(0, 0, highWaterSlot);
    dirtyWordsU32.fill(0); freeSlots.length = 0; hasAnyDirty = false; highWaterSlot = 0;
  }

  function shiftActiveSlots(activeFlagsU8, sx, sy, sz) {
    for (let s = 0; s < highWaterSlot; s += 1) {
      if (!(activeFlagsU8[s] & 1)) continue;
      const base = s * slotStrideFloats, bOff = s * 4;
      cpuDataF32[base + 12] += sx; cpuDataF32[base + 13] += sy; cpuDataF32[base + 14] += sz;
      boundsF32[bOff] += sx; boundsF32[bOff + 1] += sy; boundsF32[bOff + 2] += sz;
      markSlotDirty(s);
    }
  }

  function writeSlot(slot, spec, forceWrite = false) {
    const base = slot * slotStrideFloats, bOff = slot * 4;
    const hasTrs = spec.x !== undefined || spec.y !== undefined || spec.z !== undefined || spec.scale !== undefined || spec.rotY !== undefined;
    const hasMat = forceWrite || spec.matrix16 != null || hasTrs || spec.radius !== undefined;
    let m16 = spec.matrix16 || null, matChanged = false;
    if (hasMat) {
      const radius = Math.fround(Math.max(0.05, numOrDefault(spec.radius, forceWrite ? 1 : (slotRadiusF32[slot] || 1))));
      const radChanged = slotRadiusF32[slot] !== radius;
      slotRadiusF32[slot] = radius;
      if (!m16) {
        if (!forceWrite && spec.scale === undefined && spec.rotY === undefined) {
          for (let i = 0; i < 16; i += 1) mat16Scratch[i] = cpuDataF32[base + i];
          if (spec.x !== undefined) mat16Scratch[12] = numOrDefault(spec.x, mat16Scratch[12]);
          if (spec.y !== undefined) mat16Scratch[13] = numOrDefault(spec.y, mat16Scratch[13]);
          if (spec.z !== undefined) mat16Scratch[14] = numOrDefault(spec.z, mat16Scratch[14]);
        } else {
          const ps = forceWrite ? 1 : (Math.hypot(cpuDataF32[base], cpuDataF32[base + 2]) || Math.abs(cpuDataF32[base + 5]) || 1);
          const pr = forceWrite ? 0 : Math.atan2(cpuDataF32[base + 8], cpuDataF32[base]);
          composeSrpTrsYInto(numOrDefault(spec.x, forceWrite ? 0 : cpuDataF32[base + 12]), numOrDefault(spec.y, forceWrite ? 0 : cpuDataF32[base + 13]), numOrDefault(spec.z, forceWrite ? 0 : cpuDataF32[base + 14]), numOrDefault(spec.scale, ps), numOrDefault(spec.rotY, pr), mat16Scratch);
        }
        m16 = mat16Scratch;
      }
      matChanged = forceWrite || radChanged;
      for (let i = 0; !matChanged && i < 16; i += 1) { if (cpuDataF32[base + i] !== m16[i]) matChanged = true; }
      if (matChanged) {
        for (let i = 0; i < 16; i += 1) cpuDataF32[base + i] = m16[i];
        computeSrpNormalMatrix3x4Into(m16, cpuDataF32, base + 16);
        const sx = Math.hypot(m16[0], m16[1], m16[2]) || 1, sy = Math.hypot(m16[4], m16[5], m16[6]) || 1, sz = Math.hypot(m16[8], m16[9], m16[10]) || 1;
        boundsF32[bOff] = m16[12]; boundsF32[bOff + 1] = m16[13]; boundsF32[bOff + 2] = m16[14];
        boundsF32[bOff + 3] = radius * Math.max(sx, sy, sz);
      }
    }
    const p8 = spec.pbrParams8;
    const hasPbr = forceWrite || p8 != null || spec.r !== undefined || spec.g !== undefined || spec.b !== undefined || spec.a !== undefined || spec.roughness !== undefined || spec.metallic !== undefined || spec.castShadow !== undefined;
    let pbrChanged = false;
    if (hasPbr) {
      const r = p8 ? numOrDefault(p8[0], forceWrite ? 1 : cpuDataF32[base + 28]) : numOrDefault(spec.r, forceWrite ? 1 : cpuDataF32[base + 28]);
      const g = p8 ? numOrDefault(p8[1], forceWrite ? 1 : cpuDataF32[base + 29]) : numOrDefault(spec.g, forceWrite ? 1 : cpuDataF32[base + 29]);
      const b = p8 ? numOrDefault(p8[2], forceWrite ? 1 : cpuDataF32[base + 30]) : numOrDefault(spec.b, forceWrite ? 1 : cpuDataF32[base + 30]);
      const a = p8 ? numOrDefault(p8[3], forceWrite ? 1 : cpuDataF32[base + 31]) : numOrDefault(spec.a, forceWrite ? 1 : cpuDataF32[base + 31]);
      const rough = p8 ? numOrDefault(p8[4], forceWrite ? 0.65 : cpuDataF32[base + 32]) : numOrDefault(spec.roughness, forceWrite ? 0.65 : cpuDataF32[base + 32]);
      const metal = p8 ? numOrDefault(p8[5], forceWrite ? 0.05 : cpuDataF32[base + 33]) : numOrDefault(spec.metallic, forceWrite ? 0.05 : cpuDataF32[base + 33]);
      const flags = p8 ? numOrDefault(p8[6], forceWrite ? 1 : cpuDataF32[base + 34]) : (spec.castShadow !== undefined ? (spec.castShadow === false ? 0 : 1) : (forceWrite ? 1 : cpuDataF32[base + 34]));
      const sig = packSrpPbrSignature(r, g, b, a, rough, metal, flags);
      pbrChanged = forceWrite || slotPbrSigU32[slot] !== sig;
      if (pbrChanged) {
        slotPbrSigU32[slot] = sig;
        cpuDataF32[base + 28] = r; cpuDataF32[base + 29] = g; cpuDataF32[base + 30] = b; cpuDataF32[base + 31] = a;
        cpuDataF32[base + 32] = rough; cpuDataF32[base + 33] = metal; cpuDataF32[base + 34] = flags; cpuDataF32[base + 35] = slot;
      }
    }
    if (matChanged || pbrChanged) markSlotDirty(slot);
    return { matChanged, pbrChanged, m16 };
  }

  function writeSlotFromSoA(slot, worldMatArr, mOff, maxScale, rev, r, g, b, rough, metal, shd, sig) {
    const revChanged = slotWorldRevU32[slot] !== rev, pbrChanged = slotPbrSigU32[slot] !== sig;
    if (!revChanged && !pbrChanged) return { matChanged: false, pbrChanged: false, m16: mat16Scratch };
    const base = slot * slotStrideFloats, bOff = slot * 4;
    if (revChanged) {
      slotWorldRevU32[slot] = rev;
      for (let k = 0; k < 16; k += 1) { const v = worldMatArr[mOff + k]; mat16Scratch[k] = v; cpuDataF32[base + k] = v; }
      computeSrpNormalMatrix3x4Into(mat16Scratch, cpuDataF32, base + 16);
      boundsF32[bOff] = mat16Scratch[12]; boundsF32[bOff + 1] = mat16Scratch[13]; boundsF32[bOff + 2] = mat16Scratch[14];
      boundsF32[bOff + 3] = Math.max(0.25, maxScale * 0.8660254);
    }
    if (pbrChanged) {
      slotPbrSigU32[slot] = sig;
      cpuDataF32[base + 28] = r; cpuDataF32[base + 29] = g; cpuDataF32[base + 30] = b; cpuDataF32[base + 31] = 1;
      cpuDataF32[base + 32] = rough; cpuDataF32[base + 33] = metal; cpuDataF32[base + 34] = shd; cpuDataF32[base + 35] = slot;
    }
    markSlotDirty(slot);
    return { matChanged: revChanged, pbrChanged, m16: mat16Scratch };
  }

  function emitUploadRun(startSlot, endSlot) {
    const byteOffset = startSlot * slotStrideBytes, byteLength = (endSlot - startSlot) * slotStrideBytes;
    if (byteLength <= 0) return;
    if (device && gpuBuffer) device.queue.writeBuffer(gpuBuffer, byteOffset, cpuDataF32.buffer, byteOffset, byteLength);
    if (gl && uboBuffer && typeof gl.bufferSubData === 'function') {
      gl.bindBuffer(gl.UNIFORM_BUFFER, uboBuffer);
      gl.bufferSubData(gl.UNIFORM_BUFFER, byteOffset, cpuDataF32, startSlot * slotStrideFloats, (endSlot - startSlot) * slotStrideFloats);
    }
    if (onUploadRange) onUploadRange(byteOffset, byteLength, startSlot, endSlot);
    lastDirtyUploadBytes += byteLength; lastDirtyRangeCount += 1;
  }

  function flushDirtyRanges() {
    lastDirtyUploadBytes = 0; lastDirtyRangeCount = 0;
    if (!hasAnyDirty || disposed || highWaterSlot === 0) { hasAnyDirty = false; return 0; }
    const wordCount = Math.ceil(highWaterSlot / 32);
    let runStart = -1;
    for (let w = 0; w < wordCount; w += 1) {
      const bits = dirtyWordsU32[w];
      dirtyWordsU32[w] = 0;
      if (bits === 0) { if (runStart >= 0) { emitUploadRun(runStart, w * 32); runStart = -1; } continue; }
      const baseSlot = w * 32, limitBit = Math.min(32, highWaterSlot - baseSlot);
      for (let b = 0; b < limitBit; b += 1) {
        if ((bits & (1 << b)) !== 0) { if (runStart < 0) runStart = baseSlot + b; }
        else if (runStart >= 0) { emitUploadRun(runStart, baseSlot + b); runStart = -1; }
      }
    }
    if (runStart >= 0) emitUploadRun(runStart, highWaterSlot);
    hasAnyDirty = false; totalUploadedBytes += lastDirtyUploadBytes;
    return lastDirtyUploadBytes;
  }

  return {
    allocSlot, freeSlot, clear, shiftActiveSlots, ensureCapacity, writeSlot, writeSlotFromSoA, markSlotDirty, flushDirtyRanges,
    get capacity() { return capacity; }, get slotStrideBytes() { return slotStrideBytes; }, get slotStrideFloats() { return slotStrideFloats; },
    get highWaterSlot() { return highWaterSlot; }, get hasAnyDirty() { return hasAnyDirty; },
    get lastDirtyUploadBytes() { return lastDirtyUploadBytes; }, get lastDirtyRangeCount() { return lastDirtyRangeCount; },
    get totalUploadedBytes() { return totalUploadedBytes; }, get freeSlotCount() { return freeSlots.length; },
    getFloat32View: () => cpuDataF32, getBoundsView: () => boundsF32,
    getWorldRevView: () => slotWorldRevU32, getPbrSigView: () => slotPbrSigU32,
    getGpuBuffer: () => gpuBuffer, getWebGl2Ubo: () => uboBuffer,
    getSlotByteOffset: (slot) => slot * slotStrideBytes,
    dispose() {
      if (disposed) return;
      disposed = true; clear();
      gpuBuffer?.destroy?.(); gpuBuffer = null;
      if (gl && uboBuffer && typeof gl.deleteBuffer === 'function') { gl.deleteBuffer(uboBuffer); uboBuffer = null; }
    },
  };
}
