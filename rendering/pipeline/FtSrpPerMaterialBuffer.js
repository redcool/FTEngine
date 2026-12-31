// FtSrpPerMaterialBuffer.js — 对标 Unity CBUFFER_START(UnityPerMaterial) 的独立持久化材质常量池与位图脏区间上传器（L3 · <=260L）。
// 支持任意自定义 Shader 材质 Schema（20+ 浮点参数、默认 256B = 16×vec4、可扩展至 512B）、独立 32-bit 脏位图连续合并上传、
// 静止帧严格 0 B 上传、freeSlots 槽位回收与 4 轮创建/销毁显存 +0/+0 零泄漏。

export const FT_SRP_PER_MATERIAL_DEFAULT_BYTES = 256;
export const FT_SRP_PER_MATERIAL_MAX_BYTES = 512;
export const FT_SRP_FIELD_FLOATS = Object.freeze({ f32: 1, float: 1, u32: 1, i32: 1, vec2: 2, vec3: 3, vec4: 4, color: 4, mat4: 16 });

const fieldAlignFloats = (t) => (t === 'vec2' ? 2 : ((t === 'vec3' || t === 'vec4' || t === 'color' || t === 'mat4') ? 4 : 1));
const validateSlotBytes = (v) => {
  const bytes = Math.trunc(Number(v) || FT_SRP_PER_MATERIAL_DEFAULT_BYTES);
  if (!Number.isInteger(bytes) || bytes < 16 || bytes > FT_SRP_PER_MATERIAL_MAX_BYTES || (bytes % 16) !== 0) {
    throw new RangeError(`FtSrpPerMaterialBuffer: slotBytes must be a multiple of 16 in [16, 512], got ${v}`);
  }
  return bytes;
};

/** 编译并校验自定义 Shader 材质 Schema（自动按 std140/WGSL 规则排布偏移，支持 20+ 浮点参数与显式偏移）。 */
export function compileSrpMaterialSchema(schema = {}, slotBytes = FT_SRP_PER_MATERIAL_DEFAULT_BYTES) {
  const bytes = validateSlotBytes(slotBytes), slotFloats = bytes >>> 2;
  const rawList = Array.isArray(schema) ? schema
    : (Array.isArray(schema?.fields) ? schema.fields
      : Object.entries(schema || {}).map(([name, def]) => (typeof def === 'string' ? { name, type: def } : { name, ...(def || {}) })));

  const fields = [], fieldsByName = Object.create(null);
  let cursor = 0;
  for (let i = 0; i < rawList.length; i += 1) {
    const raw = rawList[i];
    if (!raw || !raw.name) continue;
    const name = String(raw.name).trim();
    if (!name || name === '__proto__' || name === 'constructor' || name === 'prototype') continue;
    const type = String(raw.type || 'f32').toLowerCase(), count = FT_SRP_FIELD_FLOATS[type];
    if (!count) throw new RangeError(`FtSrpPerMaterialBuffer: unsupported field type "${type}" for "${name}"`);
    const align = fieldAlignFloats(type);
    const hasExp = raw.offsetFloats !== undefined || raw.offset !== undefined;
    const offsetFloats = hasExp ? Math.max(0, Math.trunc(Number(raw.offsetFloats ?? raw.offset) || 0)) : Math.ceil(cursor / align) * align;
    if (offsetFloats + count > slotFloats) {
      throw new RangeError(`FtSrpPerMaterialBuffer: field "${name}" (${offsetFloats}+${count} floats) exceeds slotBytes=${bytes}`);
    }
    const defVal = raw.default !== undefined ? raw.default : (raw.defaultValue !== undefined ? raw.defaultValue : null);
    const rec = Object.freeze({ name, type, count, offsetFloats, isUint: type === 'u32', isInt: type === 'i32', defaultValue: defVal });
    fields.push(rec); fieldsByName[name] = rec; cursor = Math.max(cursor, offsetFloats + count);
  }
  return Object.freeze({
    name: String(schema?.name || 'CustomUnityPerMaterial'), slotBytes: bytes, slotFloats, usedFloats: cursor,
    fieldCount: fields.length, fields: Object.freeze(fields), fieldsByName: Object.freeze(fieldsByName),
  });
}

/** 创建独立持久化 Per-Material CBUFFER/StorageBuffer 池（静止帧 0 B 上传，单材质修改仅局部写回该槽）。 */
export function createFtSrpPerMaterialBuffer({
  device = null, gl = null, onUploadRange = null,
  initialCapacity = 64, slotBytes = FT_SRP_PER_MATERIAL_DEFAULT_BYTES, lazyGpuAlloc = false,
} = {}) {
  const bytes = validateSlotBytes(slotBytes), slotFloats = bytes >>> 2;
  let capacity = Math.max(8, Math.trunc(initialCapacity) || 64);
  let cpuDataF32 = new Float32Array(capacity * slotFloats);
  let cpuDataU32 = new Uint32Array(cpuDataF32.buffer), cpuDataI32 = new Int32Array(cpuDataF32.buffer);
  let dirtyWordsU32 = new Uint32Array(Math.ceil(capacity / 32)), activeFlagsU8 = new Uint8Array(capacity);

  const freeSlots = [], idToSlot = new Map();
  const slotSchemas = new Array(capacity).fill(null), slotIds = new Array(capacity).fill(null);
  let activeCount = 0, highWaterSlot = 0, hasAnyDirty = false, disposed = false;
  let gpuBuffer = null, uboBuffer = null;
  let lastDirtyUploadBytes = 0, lastDirtyRangeCount = 0, totalUploadedBytes = 0;

  function allocGpuBacking() {
    if (disposed) return;
    if (device) {
      gpuBuffer?.destroy?.();
      gpuBuffer = device.createBuffer({
        size: capacity * bytes,
        usage: globalThis.GPUBufferUsage ? (GPUBufferUsage.STORAGE | GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST) : 0xc8,
      });
    }
    if (gl && typeof gl.createBuffer === 'function') {
      if (uboBuffer) gl.deleteBuffer(uboBuffer);
      uboBuffer = gl.createBuffer(); gl.bindBuffer(gl.UNIFORM_BUFFER, uboBuffer);
      gl.bufferData(gl.UNIFORM_BUFFER, capacity * bytes, gl.DYNAMIC_DRAW);
    }
  }
  if (!lazyGpuAlloc) allocGpuBacking();

  const ensureGpuBacking = () => { if (!disposed && ((device && !gpuBuffer) || (gl && !uboBuffer))) allocGpuBacking(); };
  const markSlotDirty = (slot) => { dirtyWordsU32[slot >>> 5] |= (1 << (slot & 31)); hasAnyDirty = true; };

  function ensureCapacity(needed) {
    if (needed <= capacity) return false;
    let nextCap = capacity;
    while (nextCap < needed) nextCap *= 2;
    const nextF32 = new Float32Array(nextCap * slotFloats); nextF32.set(cpuDataF32);
    cpuDataF32 = nextF32; cpuDataU32 = new Uint32Array(cpuDataF32.buffer); cpuDataI32 = new Int32Array(cpuDataF32.buffer);
    const nd = new Uint32Array(Math.ceil(nextCap / 32)); nd.set(dirtyWordsU32); dirtyWordsU32 = nd;
    const na = new Uint8Array(nextCap); na.set(activeFlagsU8); activeFlagsU8 = na;
    while (slotSchemas.length < nextCap) { slotSchemas.push(null); slotIds.push(null); }
    capacity = nextCap;
    if (gpuBuffer || uboBuffer || !lazyGpuAlloc) allocGpuBacking();
    for (let s = 0; s < highWaterSlot; s += 1) { if (activeFlagsU8[s]) markSlotDirty(s); }
    return true;
  }

  function writeFieldValue(slot, field, val) {
    const base = slot * slotFloats + field.offsetFloats;
    let changed = false;
    if (field.count === 1) {
      if (field.isUint) { const u = (Number(val) || 0) >>> 0; if (cpuDataU32[base] !== u) { cpuDataU32[base] = u; changed = true; } }
      else if (field.isInt) { const iv = Math.trunc(Number(val) || 0) | 0; if (cpuDataI32[base] !== iv) { cpuDataI32[base] = iv; changed = true; } }
      else { const f = Math.fround(Number(val)), safe = Number.isFinite(f) ? f : 0; if (cpuDataF32[base] !== safe) { cpuDataF32[base] = safe; changed = true; } }
      return changed;
    }
    const isArr = Array.isArray(val) || ArrayBuffer.isView(val);
    for (let k = 0; k < field.count; k += 1) {
      const raw = isArr ? val[k] : (k === 0 ? val?.x ?? val?.r : (k === 1 ? val?.y ?? val?.g : (k === 2 ? val?.z ?? val?.b : val?.w ?? val?.a)));
      const f = Math.fround(Number(raw)), safe = Number.isFinite(f) ? f : (field.type === 'color' && k === 3 ? 1 : 0);
      if (cpuDataF32[base + k] !== safe) { cpuDataF32[base + k] = safe; changed = true; }
    }
    return changed;
  }

  function registerMaterial(materialId, { schema = null, values = null, rawFloats = null } = {}) {
    if (disposed) return -1;
    const key = String(materialId);
    if (idToSlot.has(key)) { updateMaterial(key, { schema, values, rawFloats }); return idToSlot.get(key); }
    const slot = freeSlots.length > 0 ? freeSlots.pop() : highWaterSlot++;
    ensureCapacity(slot + 1); ensureGpuBacking();
    const compiled = schema ? (schema.fieldsByName ? schema : compileSrpMaterialSchema(schema, bytes)) : null;
    idToSlot.set(key, slot); activeFlagsU8[slot] = 1; slotIds[slot] = key; slotSchemas[slot] = compiled; activeCount += 1;
    const base = slot * slotFloats;
    cpuDataF32.fill(0, base, base + slotFloats);
    if (compiled) { for (let i = 0; i < compiled.fields.length; i += 1) { const f = compiled.fields[i]; if (f.defaultValue !== null) writeFieldValue(slot, f, f.defaultValue); } }
    if (rawFloats) {
      const n = Math.min(slotFloats, rawFloats.length);
      for (let i = 0; i < n; i += 1) cpuDataF32[base + i] = Number.isFinite(Number(rawFloats[i])) ? Number(rawFloats[i]) : 0;
    }
    if (values && compiled) { for (const [k, v] of Object.entries(values)) { if (compiled.fieldsByName[k]) writeFieldValue(slot, compiled.fieldsByName[k], v); } }
    markSlotDirty(slot);
    return slot;
  }

  function updateMaterial(materialId, { schema = null, values = null, rawFloats = null } = {}) {
    const slot = idToSlot.get(String(materialId));
    if (slot === undefined || !activeFlagsU8[slot]) return false;
    if (schema) slotSchemas[slot] = schema.fieldsByName ? schema : compileSrpMaterialSchema(schema, bytes);
    const compiled = slotSchemas[slot];
    let changed = false;
    if (rawFloats) {
      const base = slot * slotFloats, n = Math.min(slotFloats, rawFloats.length);
      for (let i = 0; i < n; i += 1) {
        const f = Math.fround(Number(rawFloats[i])), safe = Number.isFinite(f) ? f : 0;
        if (cpuDataF32[base + i] !== safe) { cpuDataF32[base + i] = safe; changed = true; }
      }
    }
    if (values && compiled) {
      for (const [k, v] of Object.entries(values)) { const field = compiled.fieldsByName[k]; if (field && writeFieldValue(slot, field, v)) changed = true; }
    }
    if (changed) markSlotDirty(slot);
    return changed;
  }

  function setMaterialParam(materialId, fieldName, value) {
    const slot = idToSlot.get(String(materialId));
    if (slot === undefined || !activeFlagsU8[slot]) return false;
    const field = slotSchemas[slot]?.fieldsByName?.[String(fieldName)];
    if (!field || !writeFieldValue(slot, field, value)) return false;
    markSlotDirty(slot); return true;
  }

  function getMaterialParam(materialId, fieldName) {
    const slot = idToSlot.get(String(materialId));
    if (slot === undefined || !activeFlagsU8[slot]) return undefined;
    const field = slotSchemas[slot]?.fieldsByName?.[String(fieldName)];
    if (!field) return undefined;
    const base = slot * slotFloats + field.offsetFloats;
    if (field.count === 1) return field.isUint ? cpuDataU32[base] : (field.isInt ? cpuDataI32[base] : cpuDataF32[base]);
    return Array.from(cpuDataF32.subarray(base, base + field.count));
  }

  function removeMaterial(materialId) {
    const key = String(materialId), slot = idToSlot.get(key);
    if (slot === undefined) return false;
    idToSlot.delete(key); activeFlagsU8[slot] = 0; slotIds[slot] = null; slotSchemas[slot] = null;
    freeSlots.push(slot); activeCount = Math.max(0, activeCount - 1);
    return true;
  }

  function clear() {
    idToSlot.clear(); activeFlagsU8.fill(0, 0, highWaterSlot); dirtyWordsU32.fill(0);
    for (let s = 0; s < highWaterSlot; s += 1) { slotIds[s] = null; slotSchemas[s] = null; }
    freeSlots.length = 0; activeCount = 0; highWaterSlot = 0; hasAnyDirty = false;
  }

  function emitUploadRun(startSlot, endSlot) {
    const byteOffset = startSlot * bytes, byteLength = (endSlot - startSlot) * bytes;
    if (byteLength <= 0) return;
    ensureGpuBacking();
    if (device && gpuBuffer) device.queue.writeBuffer(gpuBuffer, byteOffset, cpuDataF32.buffer, byteOffset, byteLength);
    if (gl && uboBuffer && typeof gl.bufferSubData === 'function') {
      gl.bindBuffer(gl.UNIFORM_BUFFER, uboBuffer);
      gl.bufferSubData(gl.UNIFORM_BUFFER, byteOffset, cpuDataF32, startSlot * slotFloats, (endSlot - startSlot) * slotFloats);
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
      const bits = dirtyWordsU32[w]; dirtyWordsU32[w] = 0;
      if (bits === 0) { if (runStart >= 0) { emitUploadRun(runStart, w * 32); runStart = -1; } continue; }
      const baseSlot = w * 32, lim = Math.min(32, highWaterSlot - baseSlot);
      for (let b = 0; b < lim; b += 1) {
        if ((bits & (1 << b)) !== 0) { if (runStart < 0) runStart = baseSlot + b; }
        else if (runStart >= 0) { emitUploadRun(runStart, baseSlot + b); runStart = -1; }
      }
    }
    if (runStart >= 0) emitUploadRun(runStart, highWaterSlot);
    hasAnyDirty = false; totalUploadedBytes += lastDirtyUploadBytes;
    return lastDirtyUploadBytes;
  }

  return {
    registerMaterial, updateMaterial, setMaterialParam, getMaterialParam, removeMaterial, clear, markSlotDirty, flushDirtyRanges, ensureGpuBacking,
    hasMaterial: (id) => idToSlot.has(String(id)), getMaterialSlot: (id) => idToSlot.get(String(id)) ?? -1,
    getMaterialSchema: (id) => { const s = idToSlot.get(String(id)); return s !== undefined ? slotSchemas[s] : null; },
    getSlotByteOffset: (slot) => slot * bytes, getFloat32View: () => cpuDataF32, getUint32View: () => cpuDataU32,
    getGpuBuffer: () => gpuBuffer, getWebGl2Ubo: () => uboBuffer,
    get capacity() { return capacity; }, get slotBytes() { return bytes; }, get slotFloats() { return slotFloats; },
    get activeCount() { return activeCount; }, get highWaterSlot() { return highWaterSlot; },
    get freeSlotCount() { return freeSlots.length; }, get hasAnyDirty() { return hasAnyDirty; },
    get lastDirtyUploadBytes() { return lastDirtyUploadBytes; }, get lastDirtyRangeCount() { return lastDirtyRangeCount; },
    get totalUploadedBytes() { return totalUploadedBytes; },
    dispose() {
      if (disposed) return;
      disposed = true; clear(); gpuBuffer?.destroy?.(); gpuBuffer = null;
      if (gl && uboBuffer && typeof gl.deleteBuffer === 'function') { gl.deleteBuffer(uboBuffer); uboBuffer = null; }
    },
  };
}
