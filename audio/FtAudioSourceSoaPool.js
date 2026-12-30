// FtAudioSourceSoaPool.js — L2 音频源 16B 对齐连续 SoA + SparseSet 密集池（O(1) swap-remove，热路径零 GC）。
export const FT_AUDIO_SOURCE_FLAGS = Object.freeze({
  ACTIVE: 1, LOOPING: 2, SPATIAL: 4, OCCLUDED: 8, DIRTY: 16, MUTED: 32,
});

const F32_KEYS = Object.freeze(['posX', 'posY', 'posZ', 'velX', 'velY', 'velZ', 'volume', 'effectiveGain', 'occlusion', 'lowpassHz', 'pitch', 'minDist', 'maxDist']);
const U32_KEYS = Object.freeze(['flags', 'busIndex', 'cueHash']);
const FIELD_SPECS = Object.freeze([...F32_KEYS.map((k) => [k, Float32Array]), ...U32_KEYS.map((k) => [k, Uint32Array])]);
const MAX_ENTITY_ID = 1 << 24;

const alloc16 = (Ctor, n) => new Ctor(new ArrayBuffer(Math.max(16, (n * Ctor.BYTES_PER_ELEMENT + 15) & ~15)), 0, n);
const finite = (v, fb = 0) => (Number.isFinite(Number(v)) ? Number(v) : fb);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export class FtAudioSourceSoaPool {
  constructor(options = {}) {
    this._capacity = Number.isInteger(options.initialCapacity) && options.initialCapacity > 0 ? options.initialCapacity : 64;
    const initSparse = Number.isInteger(options.initialSparseCapacity) && options.initialSparseCapacity > 0 ? options.initialSparseCapacity : Math.max(128, this._capacity * 2);
    this._count = 0; this._nextAutoId = 0; this._disposed = false;
    this.entityToDense = new Int32Array(initSparse).fill(-1);
    this.denseToEntity = alloc16(Uint32Array, this._capacity);
    for (let i = 0; i < FIELD_SPECS.length; i += 1) this[FIELD_SPECS[i][0]] = alloc16(FIELD_SPECS[i][1], this._capacity);
  }
  get count() { return this._count; }
  get capacity() { return this._capacity; }
  get sparseCapacity() { return this.entityToDense.length; }
  _ensureSparse(req) {
    if (req <= this.entityToDense.length) return;
    let len = this.entityToDense.length;
    while (len < req) len *= 2;
    const next = new Int32Array(len).fill(-1);
    next.set(this.entityToDense);
    this.entityToDense = next;
  }
  _growDense() {
    const nextCap = this._capacity * 2;
    const nextD2E = alloc16(Uint32Array, nextCap);
    nextD2E.set(this.denseToEntity.subarray(0, this._count));
    this.denseToEntity = nextD2E;
    for (let i = 0; i < FIELD_SPECS.length; i += 1) {
      const [k, Ctor] = FIELD_SPECS[i];
      const arr = alloc16(Ctor, nextCap);
      arr.set(this[k].subarray(0, this._count));
      this[k] = arr;
    }
    this._capacity = nextCap;
  }
  getDenseIndex(entityId) { return Number.isInteger(entityId) && entityId >= 0 && entityId < this.entityToDense.length ? this.entityToDense[entityId] : -1; }
  has(entityId) { return this.getDenseIndex(entityId) !== -1; }
  getEntityId(denseIndex) { return Number.isInteger(denseIndex) && denseIndex >= 0 && denseIndex < this._count ? this.denseToEntity[denseIndex] : -1; }
  allocate(entityId, initial = null) {
    if (this._disposed) return -1;
    let id = entityId, init = initial;
    if (id !== undefined && id !== null && typeof id === 'object') { init = id; id = undefined; }
    if (id === undefined || id === null) {
      while (this.has(this._nextAutoId)) this._nextAutoId += 1;
      id = this._nextAutoId++;
    } else if (!Number.isInteger(id) || id < 0 || id >= MAX_ENTITY_ID) {
      return -1;
    }
    let d = this.getDenseIndex(id);
    if (d === -1) {
      this._ensureSparse(id + 1);
      if (this._count >= this._capacity) this._growDense();
      d = this._count++;
      this.entityToDense[id] = d; this.denseToEntity[d] = id;
      this.posX[d] = 0; this.posY[d] = 0; this.posZ[d] = 0;
      this.velX[d] = 0; this.velY[d] = 0; this.velZ[d] = 0;
      this.volume[d] = 1; this.effectiveGain[d] = 1; this.occlusion[d] = 0;
      this.lowpassHz[d] = 20000; this.pitch[d] = 1; this.minDist[d] = 2; this.maxDist[d] = 80;
      this.flags[d] = FT_AUDIO_SOURCE_FLAGS.ACTIVE | FT_AUDIO_SOURCE_FLAGS.SPATIAL;
      this.busIndex[d] = 0; this.cueHash[d] = 0;
    }
    if (init && typeof init === 'object') {
      const p = init.position;
      this.posX[d] = finite(init.x ?? init.posX ?? p?.x ?? p?.[0], this.posX[d]);
      this.posY[d] = finite(init.y ?? init.posY ?? p?.y ?? p?.[1], this.posY[d]);
      this.posZ[d] = finite(init.z ?? init.posZ ?? p?.z ?? p?.[2], this.posZ[d]);
      this.velX[d] = finite(init.vx ?? init.velX, this.velX[d]);
      this.velY[d] = finite(init.vy ?? init.velY, this.velY[d]);
      this.velZ[d] = finite(init.vz ?? init.velZ, this.velZ[d]);
      if (init.volume !== undefined) this.volume[d] = clamp(finite(init.volume, 1), 0, 4);
      if (init.effectiveGain !== undefined) this.effectiveGain[d] = clamp(finite(init.effectiveGain, 1), 0, 4);
      if (init.occlusion !== undefined) this.occlusion[d] = clamp(finite(init.occlusion, 0), 0, 1);
      if (init.lowpassHz !== undefined) this.lowpassHz[d] = clamp(finite(init.lowpassHz, 20000), 20, 24000);
      if (init.pitch !== undefined) this.pitch[d] = clamp(finite(init.pitch, 1), 0.05, 8);
      if (init.minDist !== undefined) this.minDist[d] = Math.max(0.1, finite(init.minDist, 2));
      if (init.maxDist !== undefined) this.maxDist[d] = Math.max(this.minDist[d] + 0.1, finite(init.maxDist, 80));
      if (init.flags !== undefined) this.flags[d] = finite(init.flags, this.flags[d]) >>> 0;
      if (init.busIndex !== undefined) this.busIndex[d] = finite(init.busIndex, 0) >>> 0;
      if (init.cueHash !== undefined) this.cueHash[d] = finite(init.cueHash, 0) >>> 0;
      if (this.occlusion[d] > 0.05) this.flags[d] |= FT_AUDIO_SOURCE_FLAGS.OCCLUDED;
    }
    return id;
  }
  free(entityId) {
    const d = this.getDenseIndex(entityId);
    if (d === -1) return false;
    const last = this._count - 1;
    if (d !== last) {
      const movedId = this.denseToEntity[last];
      for (let i = 0; i < FIELD_SPECS.length; i += 1) { const k = FIELD_SPECS[i][0]; this[k][d] = this[k][last]; }
      this.denseToEntity[d] = movedId; this.entityToDense[movedId] = d;
    }
    for (let i = 0; i < FIELD_SPECS.length; i += 1) this[FIELD_SPECS[i][0]][last] = 0;
    this.denseToEntity[last] = 0; this.entityToDense[entityId] = -1; this._count = last;
    return true;
  }
  setPosition(entityId, x, y, z) {
    const d = this.getDenseIndex(entityId);
    if (d === -1) return false;
    this.posX[d] = finite(x, this.posX[d]); this.posY[d] = finite(y, this.posY[d]); this.posZ[d] = finite(z, this.posZ[d]);
    return true;
  }
  setVelocity(entityId, vx, vy, vz) {
    const d = this.getDenseIndex(entityId);
    if (d === -1) return false;
    this.velX[d] = finite(vx, this.velX[d]); this.velY[d] = finite(vy, this.velY[d]); this.velZ[d] = finite(vz, this.velZ[d]);
    return true;
  }
  setOcclusion(entityId, factor, lowpassHz) {
    const d = this.getDenseIndex(entityId);
    if (d === -1) return false;
    const occ = clamp(finite(factor, 0), 0, 1);
    this.occlusion[d] = occ;
    if (lowpassHz !== undefined && Number.isFinite(Number(lowpassHz))) this.lowpassHz[d] = clamp(Number(lowpassHz), 20, 24000);
    if (occ > 0.05) this.flags[d] |= FT_AUDIO_SOURCE_FLAGS.OCCLUDED;
    else this.flags[d] &= ~FT_AUDIO_SOURCE_FLAGS.OCCLUDED;
    return true;
  }
  setVolume(entityId, vol) { const d = this.getDenseIndex(entityId); if (d === -1) return false; this.volume[d] = clamp(finite(vol, 1), 0, 4); return true; }
  setPitch(entityId, pitch) { const d = this.getDenseIndex(entityId); if (d === -1) return false; this.pitch[d] = clamp(finite(pitch, 1), 0.05, 8); return true; }
  setFlags(entityId, mask) { const d = this.getDenseIndex(entityId); if (d === -1) return false; this.flags[d] = finite(mask, 0) >>> 0; return true; }
  getSourceView(entityId, out = null) {
    const d = this.getDenseIndex(entityId);
    if (d === -1) return null;
    const v = out && typeof out === 'object' ? out : {};
    v.entityId = entityId; v.denseIndex = d;
    v.x = this.posX[d]; v.y = this.posY[d]; v.z = this.posZ[d];
    v.vx = this.velX[d]; v.vy = this.velY[d]; v.vz = this.velZ[d];
    v.volume = this.volume[d]; v.effectiveGain = this.effectiveGain[d];
    v.occlusion = this.occlusion[d]; v.lowpassHz = this.lowpassHz[d];
    v.pitch = this.pitch[d]; v.minDist = this.minDist[d]; v.maxDist = this.maxDist[d];
    v.flags = this.flags[d]; v.busIndex = this.busIndex[d]; v.cueHash = this.cueHash[d];
    return v;
  }
  applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = finite(dx, 0), sy = finite(dy, 0), sz = finite(dz, 0);
    for (let i = 0; i < this._count; i += 1) { this.posX[i] += sx; this.posY[i] += sy; this.posZ[i] += sz; }
  }
  computeDistanceAttenuations(lx = 0, ly = 0, lz = 0) {
    const isObj = typeof lx === 'object' && lx !== null;
    const x = finite(isObj ? (lx.x ?? lx[0]) : lx, 0), y = finite(isObj ? (lx.y ?? lx[1]) : ly, 0), z = finite(isObj ? (lx.z ?? lx[2]) : lz, 0);
    for (let i = 0; i < this._count; i += 1) {
      const f = this.flags[i];
      if ((f & FT_AUDIO_SOURCE_FLAGS.ACTIVE) === 0 || (f & FT_AUDIO_SOURCE_FLAGS.MUTED) !== 0) { this.effectiveGain[i] = 0; continue; }
      let atten = 1;
      if ((f & FT_AUDIO_SOURCE_FLAGS.SPATIAL) !== 0) {
        const dist = Math.hypot(this.posX[i] - x, this.posY[i] - y, this.posZ[i] - z);
        const minD = Math.max(0.1, this.minDist[i]), maxD = Math.max(minD + 0.1, this.maxDist[i]);
        if (dist >= maxD) atten = 0;
        else if (dist > minD) atten = (minD / dist) * Math.min(1, (maxD - dist) / Math.max(1, maxD * 0.12));
      }
      const occ = this.occlusion[i];
      const occGain = occ <= 0.5 ? 1 - 0.56 * occ : 0.72 - 0.74 * (occ - 0.5);
      this.effectiveGain[i] = this.volume[i] * atten * occGain;
    }
    return this._count;
  }
  clear() {
    for (let i = 0; i < this._count; i += 1) { this.entityToDense[this.denseToEntity[i]] = -1; this.denseToEntity[i] = 0; }
    for (let i = 0; i < FIELD_SPECS.length; i += 1) this[FIELD_SPECS[i][0]].fill(0, 0, this._count);
    this._count = 0;
  }
  dispose() { this.clear(); this._nextAutoId = 0; this._disposed = true; }
}

export function createFtAudioSourceSoaPool(options = {}) { return new FtAudioSourceSoaPool(options); }
