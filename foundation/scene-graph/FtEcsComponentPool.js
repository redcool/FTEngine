// FtEcsComponentPool.js — L0 类 ECS 扁平 SoA 组件池与 64-bit 位掩码零 GC 查询底座（DenseSoAStore 16B 对齐连续 TypedArray，<=380L）。
// 严守：零 DOM、零 Three.js、Import Pure、热路径零堆分配，天然对接 WebGPU StorageBuffer / WorkerJobSystem / 四轨渲染。

import { DenseSoAStore } from './DenseSoAStore.js';
import { FT_FIELD_TYPES, cloneFieldValue, defineComponentSchema } from './FtComponentSchema.js';

const MAX_ECS_BITS = 64;
const MAX_QUERY_TERMS = 16;
const QUERY_FRAME_DEPTH = 4;
const SCRATCH_RGB = new Float32Array(3);

/** 将 #rrggbb 或 [r,g,b] 转换为 [0,1] RGB 写入目标 3 元数组。 */
export function parseColorToRgb01(val, out = [1, 1, 1]) {
  if (typeof val === 'string') {
    const m = /^#([0-9a-fA-F]{6})$/.exec(val.trim());
    if (m) {
      const hex = parseInt(m[1], 16);
      out[0] = ((hex >> 16) & 255) / 255; out[1] = ((hex >> 8) & 255) / 255; out[2] = (hex & 255) / 255;
      return out;
    }
  }
  if (Array.isArray(val) && val.length >= 3) {
    out[0] = Math.max(0, Math.min(1, Number(val[0]) || 0));
    out[1] = Math.max(0, Math.min(1, Number(val[1]) || 0));
    out[2] = Math.max(0, Math.min(1, Number(val[2]) || 0));
    return out;
  }
  out[0] = 1; out[1] = 1; out[2] = 1;
  return out;
}

/** 将 [0,1] RGB 无损编码为小写 #rrggbb 字符串。 */
export function rgb01ToHex(r, g, b) {
  const c = (v) => Math.max(0, Math.min(255, Math.round((Number(v) || 0) * 255))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

function compileSchemaToSoaLayout(schema) {
  const numericSchema = {};
  const fieldMeta = new Map();
  const refFields = [];
  let numericCount = 0;

  for (const [name, spec] of Object.entries(schema.fields || {})) {
    const t = spec.type;
    if (t === FT_FIELD_TYPES.NUMBER) {
      const isU32 = spec.step === 1 && spec.min !== null && spec.min >= 0 && spec.max !== null && spec.max > 16777215 && spec.max <= 4294967295;
      const soaType = isU32 ? 'u32' : 'f32';
      numericSchema[name] = { type: soaType, components: 1, defaultValue: Number(spec.default) || 0 };
      fieldMeta.set(name, { kind: 'numeric', soaType, components: 1, spec });
      numericCount += 1;
    } else if (t === FT_FIELD_TYPES.BOOLEAN) {
      numericSchema[name] = { type: 'u8', components: 1, defaultValue: spec.default ? 1 : 0 };
      fieldMeta.set(name, { kind: 'boolean', soaType: 'u8', components: 1, spec });
      numericCount += 1;
    } else if (t === FT_FIELD_TYPES.ENUM) {
      const options = Array.isArray(spec.options) ? spec.options : [];
      const optMap = new Map(options.map((v, i) => [v, i]));
      numericSchema[name] = { type: 'u16', components: 1, defaultValue: optMap.has(spec.default) ? optMap.get(spec.default) : 0 };
      fieldMeta.set(name, { kind: 'enum', soaType: 'u16', components: 1, options, optMap, spec });
      numericCount += 1;
    } else if (t === FT_FIELD_TYPES.VEC2 || t === FT_FIELD_TYPES.VEC3) {
      const dim = t === FT_FIELD_TYPES.VEC2 ? 2 : 3;
      numericSchema[name] = { type: 'f32', components: dim, defaultValue: Array.isArray(spec.default) ? spec.default : new Array(dim).fill(0) };
      fieldMeta.set(name, { kind: 'vec', soaType: 'f32', components: dim, spec });
      numericCount += 1;
    } else if (t === FT_FIELD_TYPES.COLOR) {
      numericSchema[name] = { type: 'f32', components: 3, defaultValue: parseColorToRgb01(spec.default, [1, 1, 1]) };
      fieldMeta.set(name, { kind: 'color', soaType: 'f32', components: 3, returnArray: Array.isArray(spec.default), spec });
      numericCount += 1;
    } else {
      refFields.push({ name, spec });
      fieldMeta.set(name, { kind: 'ref', components: 1, spec });
    }
  }
  if (numericCount === 0) numericSchema.__present = { type: 'u8', components: 1, defaultValue: 1 };
  return { numericSchema, fieldMeta, refFields };
}

/** 单个组件类型的扁平 SoA 列池（数值列驻留 16B 对齐 DenseSoAStore，引用列随 onSwapMove 严格同步紧凑）。 */
export class FtEcsComponentPool {
  constructor(rawSchema, options = {}) {
    this._schema = rawSchema?.fields ? rawSchema : defineComponentSchema(rawSchema);
    this._componentType = this._schema.type;
    const compiled = compileSchemaToSoaLayout(this._schema);
    this._fieldMeta = compiled.fieldMeta;
    this._refFields = compiled.refFields;
    this._refArrays = new Map(this._refFields.map((rf) => [rf.name, []]));
    this._store = new DenseSoAStore(compiled.numericSchema, {
      initialCapacity: options.initialCapacity || 64,
      initialSparseCapacity: options.initialSparseCapacity || 128,
      onSwapMove: (_movedEntityId, fromDense, toDense) => {
        for (let i = 0; i < this._refFields.length; i += 1) {
          const arr = this._refArrays.get(this._refFields[i].name);
          arr[toDense] = arr[fromDense];
        }
      },
    });
  }

  get componentType() { return this._componentType; }
  get schema() { return this._schema; }
  get denseStore() { return this._store; }
  get count() { return this._store.count; }
  get capacity() { return this._store.capacity; }
  has(entityId) { return this._store.has(entityId); }
  getDenseIndex(entityId) { return this._store.getDenseIndex(entityId); }
  getEntityId(denseIndex) { return this._store.getEntityId(denseIndex); }
  getDenseToEntityArray() { return this._store.getDenseToEntityArray(); }
  forEachDense(callback) { this._store.forEachDense(callback); }

  allocate(entityId, initialProps = null) {
    const existed = this._store.has(entityId);
    const dense = this._store.allocate(entityId);
    if (!existed) {
      for (let i = 0; i < this._refFields.length; i += 1) {
        const rf = this._refFields[i];
        this._refArrays.get(rf.name)[dense] = cloneFieldValue(rf.spec.default);
      }
    }
    if (initialProps && typeof initialProps === 'object') this.writeProps(entityId, initialProps);
    return dense;
  }

  free(entityId) {
    if (!this._store.has(entityId)) return false;
    const prevLast = this._store.count - 1;
    const removed = this._store.free(entityId);
    if (removed) {
      for (let i = 0; i < this._refFields.length; i += 1) {
        const arr = this._refArrays.get(this._refFields[i].name);
        if (arr.length > prevLast) arr[prevLast] = null;
        arr.length = this._store.count;
      }
    }
    return removed;
  }

  setField(entityId, fieldName, value) {
    const dense = this._store.getDenseIndex(entityId);
    const meta = dense >= 0 ? this._fieldMeta.get(fieldName) : null;
    if (!meta) return false;
    if (meta.kind === 'numeric') { this._store.getFieldArray(fieldName)[dense] = Number(value) || 0; return true; }
    if (meta.kind === 'boolean') { this._store.getFieldArray(fieldName)[dense] = value ? 1 : 0; return true; }
    if (meta.kind === 'enum') { this._store.getFieldArray(fieldName)[dense] = meta.optMap.has(value) ? meta.optMap.get(value) : 0; return true; }
    if (meta.kind === 'vec') {
      const arr = this._store.getFieldArray(fieldName);
      for (let i = 0, base = dense * meta.components; i < meta.components; i += 1) arr[base + i] = Number(value?.[i]) || 0;
      return true;
    }
    if (meta.kind === 'color') {
      parseColorToRgb01(value, SCRATCH_RGB);
      const arr = this._store.getFieldArray(fieldName);
      const base = dense * 3;
      arr[base] = SCRATCH_RGB[0]; arr[base + 1] = SCRATCH_RGB[1]; arr[base + 2] = SCRATCH_RGB[2];
      return true;
    }
    this._refArrays.get(fieldName)[dense] = cloneFieldValue(value);
    return true;
  }

  getField(entityId, fieldName) {
    const dense = this._store.getDenseIndex(entityId);
    const meta = dense >= 0 ? this._fieldMeta.get(fieldName) : null;
    if (!meta) return undefined;
    if (meta.kind === 'numeric') return this._store.getFieldArray(fieldName)[dense];
    if (meta.kind === 'boolean') return this._store.getFieldArray(fieldName)[dense] !== 0;
    if (meta.kind === 'enum') return meta.options[this._store.getFieldArray(fieldName)[dense]] ?? '';
    if (meta.kind === 'vec') {
      const arr = this._store.getFieldArray(fieldName);
      const b = dense * meta.components;
      return meta.components === 2 ? [arr[b], arr[b + 1]] : [arr[b], arr[b + 1], arr[b + 2]];
    }
    if (meta.kind === 'color') {
      const arr = this._store.getFieldArray(fieldName);
      const b = dense * 3;
      return meta.returnArray ? [arr[b], arr[b + 1], arr[b + 2]] : rgb01ToHex(arr[b], arr[b + 1], arr[b + 2]);
    }
    return cloneFieldValue(this._refArrays.get(fieldName)[dense]);
  }

  writeProps(entityId, props) {
    if (!props || typeof props !== 'object') return;
    for (const [k, v] of Object.entries(props)) if (this._fieldMeta.has(k)) this.setField(entityId, k, v);
  }

  readProps(entityId, out = {}) {
    if (!this._store.has(entityId)) return out;
    for (const key of this._fieldMeta.keys()) out[key] = this.getField(entityId, key);
    return out;
  }

  getFieldArray(fieldName) {
    const meta = this._fieldMeta.get(fieldName);
    if (!meta) throw new Error(`FtEcsComponentPool("${this._componentType}") 不存在字段：${fieldName}`);
    return meta.kind === 'ref' ? this._refArrays.get(fieldName) : this._store.getFieldArray(fieldName);
  }

  getActiveFieldView(fieldName) {
    const meta = this._fieldMeta.get(fieldName);
    if (!meta) throw new Error(`FtEcsComponentPool("${this._componentType}") 不存在字段：${fieldName}`);
    return meta.kind === 'ref' ? this._refArrays.get(fieldName).slice(0, this._store.count) : this._store.getActiveFieldView(fieldName);
  }

  getBackingBuffer(fieldName) {
    const meta = this._fieldMeta.get(fieldName);
    if (!meta || meta.kind === 'ref') throw new Error(`FtEcsComponentPool("${this._componentType}") 字段 "${fieldName}" 非连续 TypedArray`);
    return this._store.getBackingBuffer(fieldName);
  }

  clear() {
    this._store.clear();
    for (let i = 0; i < this._refFields.length; i += 1) this._refArrays.get(this._refFields[i].name).length = 0;
  }
}

/** 统一类 ECS 存储调度器（管理全世界 SoA 组件池、每实体 64-bit 位掩码与零 GC 多组件联合查询）。 */
export class FtEcsStorage {
  constructor({ transformStore = null, initialEntityCapacity = 128 } = {}) {
    this._transformStore = transformStore || null;
    this._pools = new Map();
    this._typeToBit = new Map([['Transform', 0]]);
    this._bitToPool = new Array(MAX_ECS_BITS).fill(null);
    this._nextBit = 1;
    const initCap = Math.max(64, Number(initialEntityCapacity) || 128);
    this._maskLo = new Uint32Array(initCap);
    this._maskHi = new Uint32Array(initCap);
    this._queryDepth = 0;
    this._queryFrames = Array.from({ length: QUERY_FRAME_DEPTH }, () => ({
      denseIndices: new Int32Array(MAX_QUERY_TERMS),
      pools: new Array(MAX_QUERY_TERMS),
    }));
  }

  get transformStore() { return this._transformStore; }
  get poolCount() { return this._pools.size; }
  listPoolTypes() { return [...this._pools.keys()]; }
  getPool(componentType) { return this._pools.get(String(componentType || '')) || null; }
  getComponentBit(componentType) { const b = this._typeToBit.get(String(componentType || '')); return b === undefined ? -1 : b; }
  markTransform(entityId, present) { this._setBit(entityId, 0, Boolean(present)); }

  _ensureMaskCapacity(entityId) {
    if (entityId < this._maskLo.length) return;
    let next = this._maskLo.length;
    while (next <= entityId) next *= 2;
    const nLo = new Uint32Array(next), nHi = new Uint32Array(next);
    nLo.set(this._maskLo); nHi.set(this._maskHi);
    this._maskLo = nLo; this._maskHi = nHi;
  }

  _setBit(entityId, bit, on) {
    if (!Number.isInteger(entityId) || entityId < 0 || bit < 0 || bit >= MAX_ECS_BITS) return;
    this._ensureMaskCapacity(entityId);
    const arr = bit < 32 ? this._maskLo : this._maskHi;
    const m = (1 << (bit & 31)) >>> 0;
    arr[entityId] = on ? ((arr[entityId] | m) >>> 0) : ((arr[entityId] & (~m)) >>> 0);
  }

  hasBit(entityId, componentType) {
    if (!Number.isInteger(entityId) || entityId < 0 || entityId >= this._maskLo.length) return false;
    const bit = this._typeToBit.get(String(componentType || ''));
    if (bit === undefined) return false;
    return ((bit < 32 ? this._maskLo[entityId] : this._maskHi[entityId]) & ((1 << (bit & 31)) >>> 0)) !== 0;
  }

  getEntityMask(entityId) {
    return (Number.isInteger(entityId) && entityId >= 0 && entityId < this._maskLo.length)
      ? { lo: this._maskLo[entityId], hi: this._maskHi[entityId] }
      : { lo: 0, hi: 0 };
  }

  getOrCreatePool(rawSchema, options = {}) {
    const type = typeof rawSchema === 'string' ? rawSchema.trim() : String(rawSchema?.type || '').trim();
    if (!type || type === 'Transform') throw new Error('FtEcsStorage.getOrCreatePool: 需要合法非 Transform 组件 Schema');
    const existing = this._pools.get(type);
    if (existing) return existing;
    if (this._nextBit >= MAX_ECS_BITS) throw new Error(`FtEcsStorage: SoA 组件类型超出 64-bit 位掩码上限 (${MAX_ECS_BITS})`);
    const pool = new FtEcsComponentPool(rawSchema, options);
    const bit = this._nextBit++;
    this._pools.set(type, pool); this._typeToBit.set(type, bit); this._bitToPool[bit] = pool;
    return pool;
  }

  allocate(componentType, entityId, initialProps = null, schema = null) {
    const pool = schema ? this.getOrCreatePool(schema) : this._pools.get(String(componentType || ''));
    if (!pool) throw new Error(`FtEcsStorage.allocate: 未注册的 SoA 池 "${componentType}"`);
    const dense = pool.allocate(entityId, initialProps);
    this._setBit(entityId, this._typeToBit.get(pool.componentType), true);
    return dense;
  }

  free(componentType, entityId) {
    const pool = this._pools.get(String(componentType || ''));
    if (!pool || !pool.free(entityId)) return false;
    this._setBit(entityId, this._typeToBit.get(pool.componentType), false);
    return true;
  }

  freeEntity(entityId) {
    if (!Number.isInteger(entityId) || entityId < 0 || entityId >= this._maskLo.length) return 0;
    const lo = this._maskLo[entityId], hi = this._maskHi[entityId];
    let freed = 0;
    if ((lo & ~1) !== 0) for (let b = 1; b < 32; b += 1) if ((lo & ((1 << b) >>> 0)) !== 0 && this._bitToPool[b]?.free(entityId)) freed += 1;
    if (hi !== 0) for (let b = 32; b < MAX_ECS_BITS; b += 1) if ((hi & ((1 << (b - 32)) >>> 0)) !== 0 && this._bitToPool[b]?.free(entityId)) freed += 1;
    this._maskLo[entityId] = 0; this._maskHi[entityId] = 0;
    return freed;
  }

  _resolveStore(componentType) {
    if (componentType === 'Transform') {
      if (!this._transformStore) throw new Error('FtEcsStorage 未绑定 transformStore');
      return this._transformStore;
    }
    const pool = this._pools.get(String(componentType || ''));
    if (!pool) throw new Error(`FtEcsStorage 不存在组件池：${componentType}`);
    return pool;
  }

  getFieldArray(componentType, fieldName) { return this._resolveStore(componentType).getFieldArray(fieldName); }
  getBackingBuffer(componentType, fieldName) { return this._resolveStore(componentType).getBackingBuffer(fieldName); }

  /** 零 GC 多组件联合线性查询：按最小池驱动 + 64-bit 位掩码 O(1) 过滤，回调 (entityId, denseIndices, pools)。 */
  query(componentTypes, callback) {
    if (!Array.isArray(componentTypes) || componentTypes.length === 0 || typeof callback !== 'function') return 0;
    const n = componentTypes.length;
    if (n > MAX_QUERY_TERMS) throw new Error(`FtEcsStorage.query 最多支持 ${MAX_QUERY_TERMS} 个组件条件`);
    if (this._queryDepth >= QUERY_FRAME_DEPTH) throw new Error('FtEcsStorage.query 嵌套深度超限');
    const frame = this._queryFrames[this._queryDepth++];
    const pools = frame.pools, denseIndices = frame.denseIndices;
    pools.length = n;
    let reqLo = 0, reqHi = 0, driverIdx = -1, driverCount = Infinity, hasTf = false;

    try {
      for (let i = 0; i < n; i += 1) {
        const type = componentTypes[i];
        const store = type === 'Transform' ? this._transformStore : this._pools.get(type);
        if (!store || store.count === 0) return 0;
        if (type === 'Transform') hasTf = true;
        else {
          const bit = this._typeToBit.get(type);
          if (bit < 32) reqLo = (reqLo | ((1 << bit) >>> 0)) >>> 0;
          else reqHi = (reqHi | ((1 << (bit - 32)) >>> 0)) >>> 0;
        }
        pools[i] = store;
        if (store.count < driverCount) { driverCount = store.count; driverIdx = i; }
      }
      const driver = pools[driverIdx];
      const driverIds = driver.denseStore ? driver.denseStore.getDenseToEntityArray() : driver.getDenseToEntityArray();
      const maskLo = this._maskLo, maskHi = this._maskHi, maskLen = maskLo.length, tfStore = this._transformStore;
      let matched = 0;
      for (let d = 0; d < driverCount; d += 1) {
        const eid = driverIds[d];
        if ((reqLo !== 0 || reqHi !== 0) && (eid >= maskLen || ((maskLo[eid] & reqLo) >>> 0) !== reqLo || ((maskHi[eid] & reqHi) >>> 0) !== reqHi)) continue;
        if (hasTf && tfStore.getDenseIndex(eid) < 0) continue;
        let ok = true;
        for (let k = 0; k < n; k += 1) {
          const di = k === driverIdx ? d : pools[k].getDenseIndex(eid);
          if (di < 0) { ok = false; break; }
          denseIndices[k] = di;
        }
        if (!ok) continue;
        callback(eid, denseIndices, pools);
        matched += 1;
      }
      return matched;
    } finally {
      this._queryDepth -= 1;
    }
  }

  clear() {
    for (const pool of this._pools.values()) pool.clear();
    this._maskLo.fill(0); this._maskHi.fill(0);
  }
}

export function createFtEcsComponentPool(schema, options = {}) { return new FtEcsComponentPool(schema, options); }
export function createFtEcsStorage(options = {}) { return new FtEcsStorage(options); }
