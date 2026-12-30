// FtAudioOcclusionAndReverb.js — L2 音频实时遮挡射线求解与空间混响区混合器（零 DOM / 零外部依赖）。
export const FT_OCCLUSION_CURVE = Object.freeze({ unoccludedHz: 20000, lightHz: 2800, fullHz: 700, unoccludedGain: 1.0, lightGain: 0.72, fullGain: 0.35 });
export const FT_REVERB_ZONE_PROFILES = Object.freeze({
  open_desert: Object.freeze({ id: 'open_desert', wetGain: 0.06, decaySec: 0.35, preDelayMs: 5, lowpassHz: 18500 }),
  canyon_echo: Object.freeze({ id: 'canyon_echo', wetGain: 0.42, decaySec: 2.4, preDelayMs: 42, lowpassHz: 7200 }),
  tunnel_metal: Object.freeze({ id: 'tunnel_metal', wetGain: 0.58, decaySec: 1.9, preDelayMs: 14, lowpassHz: 5400 }),
  interior_stone: Object.freeze({ id: 'interior_stone', wetGain: 0.48, decaySec: 2.1, preDelayMs: 22, lowpassHz: 4200 }),
});

const LIGHT_MATS = new Set(['light', 'foliage', 'glass', 'thin', 'wood']);
const FULL_MATS = new Set(['wall', 'concrete', 'rock', 'metal', 'full']);
const finite = (v, fb = 0) => (Number.isFinite(Number(v)) ? Number(v) : fb);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const logLerp = (a, b, t) => (t <= 0 ? a : t >= 1 ? b : a * Math.pow(b / a, t));
const readPos = (p, o) => { o[0] = finite(p?.x ?? p?.[0], 0); o[1] = finite(p?.y ?? p?.[1], 0); o[2] = finite(p?.z ?? p?.[2], 0); return o; };
const occToHz = (occ) => (occ <= 0.5 ? logLerp(FT_OCCLUSION_CURVE.unoccludedHz, FT_OCCLUSION_CURVE.lightHz, occ * 2) : logLerp(FT_OCCLUSION_CURVE.lightHz, FT_OCCLUSION_CURVE.fullHz, (occ - 0.5) * 2));

export function mapOcclusionToFilter(occlusionFactor) {
  const occ = clamp(finite(occlusionFactor, 0), 0, 1), c = FT_OCCLUSION_CURVE;
  const hi = occ > 0.5, t = hi ? (occ - 0.5) * 2 : occ * 2;
  const g0 = hi ? c.lightGain : c.unoccludedGain, g1 = hi ? c.fullGain : c.lightGain;
  return { lowpassHz: logLerp(hi ? c.lightHz : c.unoccludedHz, hi ? c.fullHz : c.lightHz, t), gainMultiplier: t >= 1 ? g1 : g0 + (g1 - g0) * t };
}

function parseRaycastOcclusion(res, maxDist) {
  if (res == null || res === false) return 0;
  if (res === true) return 1;
  if (typeof res === 'number') return clamp(finite(res, 0), 0, 1);
  if (typeof res !== 'object' || res.hit === false || (Number.isFinite(res.distance) && res.distance >= maxDist - 1e-3)) return 0;
  if (typeof res.occlusion === 'number' && Number.isFinite(res.occlusion)) return clamp(res.occlusion, 0, 1);
  const hasMat = typeof res.material === 'string' && res.material.length > 0;
  const hasCnt = typeof res.hitCount === 'number' && Number.isFinite(res.hitCount);
  if ((res.hit !== true && !hasMat && !hasCnt) || (hasCnt && res.hitCount <= 0)) return 0;
  const mat = hasMat ? res.material.toLowerCase() : '';
  const base = hasMat ? (LIGHT_MATS.has(mat) ? 0.5 : FULL_MATS.has(mat) ? 1.0 : 0.75) : (hasCnt ? 0.5 : 1.0);
  return clamp(hasCnt ? base * res.hitCount : base, 0, 1);
}

function applyAudioParam(param, val, now, tc) {
  if (!param || typeof param !== 'object') return false;
  if (tc > 0 && Number.isFinite(now) && typeof param.setTargetAtTime === 'function') { param.setTargetAtTime(val, now, tc); return true; }
  if ('value' in param) { param.value = val; return true; }
  return false;
}

export class FtAudioOcclusionSolver {
  constructor(options = {}) {
    this._raycastFn = typeof options.raycastFn === 'function' ? options.raycastFn : null;
    this._raycastIntervalSec = Math.max(0, finite(options.raycastIntervalSec, 0.1));
    this._maxRaysPerUpdate = Math.max(1, Math.floor(finite(options.maxRaysPerUpdate, 8)));
    this._smoothingRate = Math.max(0, finite(options.smoothingRate, 10.0));
    this._maxDistance = Math.max(0.5, finite(options.maxDistance, 120));
    this._sources = new Map(); this._rrCursor = 0; this._soaCursor = 0;
    this._soaTarget = new Float32Array(64); this._soaElapsed = new Float32Array(64).fill(1e9);
    this._totalRaysCast = 0; this._lastUpdateRays = 0; this._disposed = false;
    this._tmpL = [0, 0, 0]; this._tmpS = [0, 0, 0];
  }
  setRaycastFn(fn) { this._raycastFn = typeof fn === 'function' ? fn : null; }
  registerSource(id, pos = [0, 0, 0]) {
    if (this._disposed) return null;
    const key = String(id); readPos(pos, this._tmpS);
    let s = this._sources.get(key);
    if (!s) {
      s = { id: key, x: this._tmpS[0], y: this._tmpS[1], z: this._tmpS[2], targetOcclusion: 0, currentOcclusion: 0, lowpassHz: FT_OCCLUSION_CURVE.unoccludedHz, gainMultiplier: FT_OCCLUSION_CURVE.unoccludedGain, elapsedSinceRay: 1e9, raycastCount: 0 };
      this._sources.set(key, s);
    } else { s.x = this._tmpS[0]; s.y = this._tmpS[1]; s.z = this._tmpS[2]; }
    return this.getSourceState(key);
  }
  unregisterSource(id) { return this._sources.delete(String(id)); }
  setSourcePosition(id, x, y, z) {
    const s = this._sources.get(String(id));
    if (!s || this._disposed) return false;
    if (typeof x === 'object' && x !== null) { readPos(x, this._tmpS); s.x = this._tmpS[0]; s.y = this._tmpS[1]; s.z = this._tmpS[2]; }
    else { s.x = finite(x, s.x); s.y = finite(y, s.y); s.z = finite(z, s.z); }
    return true;
  }
  _castRay(lx, ly, lz, sx, sy, sz) {
    const dx = sx - lx, dy = sy - ly, dz = sz - lz, dist = Math.hypot(dx, dy, dz);
    if (dist <= 1e-4 || dist > this._maxDistance || !this._raycastFn) return { cast: false, value: 0 };
    const inv = 1 / dist, res = this._raycastFn([lx, ly, lz], [dx * inv, dy * inv, dz * inv], dist);
    this._totalRaysCast += 1;
    return { cast: true, value: parseRaycastOcclusion(res, dist) };
  }
  _smoothAlpha(dt) { return dt <= 0 ? 0 : this._smoothingRate <= 0 ? 1 : 1 - Math.exp(-this._smoothingRate * dt); }
  _smoothSource(s, alpha) {
    s.currentOcclusion += (s.targetOcclusion - s.currentOcclusion) * alpha;
    const f = mapOcclusionToFilter(s.currentOcclusion);
    s.lowpassHz = f.lowpassHz; s.gainMultiplier = f.gainMultiplier;
  }
  evaluateSource(id, listenerPos, sourcePos = null, dt = 1 / 60) {
    if (this._disposed) return null;
    const key = String(id);
    if (!this._sources.has(key)) this.registerSource(key, sourcePos || [0, 0, 0]);
    else if (sourcePos) this.setSourcePosition(key, sourcePos);
    const s = this._sources.get(key), safeDt = Math.max(0, finite(dt, 1 / 60));
    readPos(listenerPos, this._tmpL);
    s.elapsedSinceRay += safeDt;
    let raycasted = false;
    if (s.elapsedSinceRay >= this._raycastIntervalSec - 1e-6) {
      const r = this._castRay(this._tmpL[0], this._tmpL[1], this._tmpL[2], s.x, s.y, s.z);
      s.targetOcclusion = r.value; s.elapsedSinceRay = 0;
      if (r.cast) { s.raycastCount += 1; raycasted = true; }
    }
    this._smoothSource(s, this._smoothAlpha(safeDt));
    return { id: key, occlusion: s.currentOcclusion, targetOcclusion: s.targetOcclusion, lowpassHz: s.lowpassHz, gainMultiplier: s.gainMultiplier, raycasted };
  }
  update(listenerPos, dt = 1 / 60) {
    if (this._disposed) return { updatedCount: 0, raysCast: 0, totalRaysCast: this._totalRaysCast };
    const safeDt = Math.max(0, finite(dt, 1 / 60)), alpha = this._smoothAlpha(safeDt);
    readPos(listenerPos, this._tmpL);
    const list = Array.from(this._sources.values()), n = list.length;
    for (let i = 0; i < n; i += 1) list[i].elapsedSinceRay += safeDt;
    let raysCast = 0;
    if (n > 0) {
      const start = this._rrCursor % n;
      let checked = 0;
      while (checked < n && raysCast < this._maxRaysPerUpdate) {
        const s = list[(start + checked) % n]; checked += 1;
        if (s.elapsedSinceRay < this._raycastIntervalSec - 1e-6) continue;
        const r = this._castRay(this._tmpL[0], this._tmpL[1], this._tmpL[2], s.x, s.y, s.z);
        s.targetOcclusion = r.value; s.elapsedSinceRay = 0;
        if (r.cast) { s.raycastCount += 1; raysCast += 1; }
      }
      this._rrCursor = (start + checked) % n;
      for (let i = 0; i < n; i += 1) this._smoothSource(list[i], alpha);
    }
    this._lastUpdateRays = raysCast;
    return { updatedCount: n, raysCast, totalRaysCast: this._totalRaysCast };
  }
  _ensureSoaEntity(eid) {
    if (eid < this._soaTarget.length) return;
    let len = this._soaTarget.length || 64;
    while (len <= eid) len *= 2;
    const nt = new Float32Array(len); nt.set(this._soaTarget);
    const ne = new Float32Array(len).fill(1e9); ne.set(this._soaElapsed);
    this._soaTarget = nt; this._soaElapsed = ne;
  }
  stepSoaPool(soaPool, listenerPos, dt = 1 / 60) {
    if (this._disposed || !soaPool || soaPool.count <= 0) return { updatedCount: 0, raysCast: 0 };
    const n = soaPool.count, safeDt = Math.max(0, finite(dt, 1 / 60)), alpha = this._smoothAlpha(safeDt);
    readPos(listenerPos, this._tmpL);
    const lx = this._tmpL[0], ly = this._tmpL[1], lz = this._tmpL[2];
    const { posX, posY, posZ, occlusion, lowpassHz, flags, denseToEntity } = soaPool;
    for (let i = 0; i < n; i += 1) { const eid = denseToEntity ? denseToEntity[i] : i; this._ensureSoaEntity(eid); this._soaElapsed[eid] += safeDt; }
    let raysCast = 0, checked = 0;
    const start = this._soaCursor % n;
    while (checked < n && raysCast < this._maxRaysPerUpdate) {
      const idx = (start + checked) % n; checked += 1;
      if (flags && (flags[idx] & 1) === 0) continue;
      const eid = denseToEntity ? denseToEntity[idx] : idx;
      if (this._soaElapsed[eid] < this._raycastIntervalSec - 1e-6) continue;
      const r = this._castRay(lx, ly, lz, posX[idx], posY[idx], posZ[idx]);
      this._soaTarget[eid] = r.value; this._soaElapsed[eid] = 0;
      if (r.cast) raysCast += 1;
    }
    this._soaCursor = (start + checked) % n;
    for (let i = 0; i < n; i += 1) {
      const eid = denseToEntity ? denseToEntity[i] : i;
      const nextOcc = occlusion[i] + (this._soaTarget[eid] - occlusion[i]) * alpha;
      occlusion[i] = nextOcc; lowpassHz[i] = occToHz(nextOcc);
      if (flags) { if (nextOcc > 0.05) flags[i] |= 8; else flags[i] &= ~8; }
    }
    this._lastUpdateRays = raysCast;
    return { updatedCount: n, raysCast };
  }
  applyToWebAudioNodes(state, nodes = {}) {
    if (!state || !nodes || typeof nodes !== 'object') return false;
    const tc = finite(nodes.timeConstant, 0), now = nodes.currentTime;
    const a = applyAudioParam(nodes.lowpassFilter?.frequency, state.lowpassHz, now, tc);
    const b = applyAudioParam(nodes.gainNode?.gain, state.gainMultiplier, now, tc);
    return a || b;
  }
  applyOriginShift(dx = 0, dy = 0, dz = 0) { const sx = finite(dx, 0), sy = finite(dy, 0), sz = finite(dz, 0); for (const s of this._sources.values()) { s.x += sx; s.y += sy; s.z += sz; } }
  getSourceState(id) { const s = this._sources.get(String(id)); return s ? { id: s.id, position: [s.x, s.y, s.z], occlusion: s.currentOcclusion, targetOcclusion: s.targetOcclusion, lowpassHz: s.lowpassHz, gainMultiplier: s.gainMultiplier, raycastCount: s.raycastCount } : null; }
  getStats() { return { sourceCount: this._sources.size, totalRaysCast: this._totalRaysCast, lastUpdateRays: this._lastUpdateRays, raycastIntervalSec: this._raycastIntervalSec, maxRaysPerUpdate: this._maxRaysPerUpdate, smoothingRate: this._smoothingRate, maxDistance: this._maxDistance, disposed: this._disposed }; }
  dispose() { this._sources.clear(); this._raycastFn = null; this._soaTarget = new Float32Array(0); this._soaElapsed = new Float32Array(0); this._disposed = true; }
}
export function createFtAudioOcclusionSolver(options = {}) { return new FtAudioOcclusionSolver(options); }

function resolveProfile(spec, fb) {
  if (typeof spec === 'string' && FT_REVERB_ZONE_PROFILES[spec]) return FT_REVERB_ZONE_PROFILES[spec];
  const s = spec && typeof spec === 'object' ? spec : {};
  return { id: String(s.id || fb.id), wetGain: clamp(finite(s.wetGain, fb.wetGain), 0, 2), decaySec: Math.max(0.05, finite(s.decaySec, fb.decaySec)), preDelayMs: Math.max(0, finite(s.preDelayMs, fb.preDelayMs)), lowpassHz: clamp(finite(s.lowpassHz, fb.lowpassHz), 80, 22000) };
}

function zoneWeight(z, lx, ly, lz) {
  const out = z.shape === 'box'
    ? Math.hypot(Math.max(0, Math.abs(lx - z.center[0]) - z.halfExtents[0]), Math.max(0, Math.abs(ly - z.center[1]) - z.halfExtents[1]), Math.max(0, Math.abs(lz - z.center[2]) - z.halfExtents[2]))
    : Math.hypot(lx - z.center[0], ly - z.center[1], lz - z.center[2]) - z.radius;
  if (out <= 0) return 1;
  if (z.fadeDistance <= 1e-6 || out >= z.fadeDistance) return 0;
  const u = 1 - out / z.fadeDistance;
  return u * u * (3 - 2 * u);
}

export class FtReverbZoneManager {
  constructor(options = {}) {
    this._defaultProfile = resolveProfile(options.defaultProfile || 'open_desert', FT_REVERB_ZONE_PROFILES.open_desert);
    this._blendRate = Math.max(0, finite(options.blendRate, 6.0));
    this._zones = new Map(); this._seq = 1; this._disposed = false; this._tmpL = [0, 0, 0];
    const d = this._defaultProfile;
    this._state = { activeZoneId: null, profileId: d.id, wetGain: d.wetGain, decaySec: d.decaySec, preDelayMs: d.preDelayMs, lowpassHz: d.lowpassHz, zoneWeights: {} };
  }
  addZone(spec = {}) {
    if (this._disposed) return null;
    const id = String(spec.id || `reverb_zone_${this._seq++}`);
    const he = spec.halfExtents ? readPos(spec.halfExtents, [5, 5, 5]) : spec.size ? readPos(spec.size, [10, 10, 10]).map((v) => v * 0.5) : [5, 5, 5];
    this._zones.set(id, { id, shape: spec.shape === 'box' ? 'box' : 'sphere', center: readPos(spec.center, [0, 0, 0]), radius: Math.max(0, finite(spec.radius, 10)), halfExtents: [Math.max(0, he[0]), Math.max(0, he[1]), Math.max(0, he[2])], fadeDistance: Math.max(0, finite(spec.fadeDistance, 4)), priority: finite(spec.priority, 0), profile: resolveProfile(spec.profile !== undefined ? spec.profile : spec, this._defaultProfile) });
    return this.getZone(id);
  }
  removeZone(id) { return this._zones.delete(String(id)); }
  getZone(id) { const z = this._zones.get(String(id)); return z ? { ...z, center: [...z.center], halfExtents: [...z.halfExtents], profile: { ...z.profile } } : null; }
  evaluateAt(listenerPos) {
    readPos(listenerPos, this._tmpL);
    const active = [], zoneWeights = {};
    for (const z of this._zones.values()) { const w = zoneWeight(z, this._tmpL[0], this._tmpL[1], this._tmpL[2]); if (w > 1e-6) active.push({ zone: z, rawW: w }); }
    active.sort((a, b) => (b.zone.priority - a.zone.priority) || (b.rawW - a.rawW) || (a.zone.id < b.zone.id ? -1 : 1));
    let rem = 1, wet = 0, decay = 0, pre = 0, logLp = 0, bestW = 0, activeZoneId = null, profileId = this._defaultProfile.id;
    for (let i = 0; i < active.length && rem > 1e-6;) {
      const prio = active[i].zone.priority; let j = i, sumW = 0;
      while (j < active.length && active[j].zone.priority === prio) { sumW += active[j].rawW; j += 1; }
      const grp = rem * Math.min(1, sumW);
      for (let k = i; k < j; k += 1) {
        const effW = grp * (active[k].rawW / sumW), p = active[k].zone.profile;
        zoneWeights[active[k].zone.id] = effW;
        wet += p.wetGain * effW; decay += p.decaySec * effW; pre += p.preDelayMs * effW; logLp += Math.log(p.lowpassHz) * effW;
        if (effW > bestW) { bestW = effW; activeZoneId = active[k].zone.id; profileId = p.id; }
      }
      rem -= grp; i = j;
    }
    if (rem > 1e-6) {
      const d = this._defaultProfile;
      wet += d.wetGain * rem; decay += d.decaySec * rem; pre += d.preDelayMs * rem; logLp += Math.log(d.lowpassHz) * rem;
      if (rem >= bestW) { activeZoneId = null; profileId = d.id; }
    }
    return { activeZoneId, profileId, wetGain: wet, decaySec: decay, preDelayMs: pre, lowpassHz: Math.exp(logLp), zoneWeights };
  }
  update(listenerPos, dt = 1 / 60) {
    const target = this.evaluateAt(listenerPos), safeDt = Math.max(0, finite(dt, 1 / 60));
    const a = this._blendRate <= 0 ? 1 : safeDt <= 0 ? 0 : 1 - Math.exp(-this._blendRate * safeDt), s = this._state;
    s.activeZoneId = target.activeZoneId; s.profileId = target.profileId; s.zoneWeights = target.zoneWeights;
    s.wetGain += (target.wetGain - s.wetGain) * a; s.decaySec += (target.decaySec - s.decaySec) * a;
    s.preDelayMs += (target.preDelayMs - s.preDelayMs) * a; s.lowpassHz = logLerp(s.lowpassHz, target.lowpassHz, a);
    return this.getState();
  }
  getState() { return { ...this._state, zoneWeights: { ...this._state.zoneWeights } }; }
  applyOriginShift(dx = 0, dy = 0, dz = 0) { const sx = finite(dx, 0), sy = finite(dy, 0), sz = finite(dz, 0); for (const z of this._zones.values()) { z.center[0] += sx; z.center[1] += sy; z.center[2] += sz; } }
  dispose() { this._zones.clear(); this._disposed = true; }
}
export function createFtReverbZoneManager(options = {}) { return new FtReverbZoneManager(options); }
