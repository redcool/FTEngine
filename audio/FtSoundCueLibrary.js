// FtSoundCueLibrary.js — L2 音频 Sound Cue 变体库（加权防重抽样 + 音高/音量抖动 + 冷却 + 声部限流/抢占）。
const finite = (v, fb = 0) => (Number.isFinite(Number(v)) ? Number(v) : fb);
const clamp01 = (v) => { const n = finite(v, 0); return n <= 0 ? 0 : n >= 1 ? 0.999999999 : n; };

function normalizeJitter(spec, minFloor) {
  if (Array.isArray(spec) && spec.length >= 2) {
    const a = Math.max(minFloor, finite(spec[0], 1)), b = Math.max(minFloor, finite(spec[1], 1));
    return a <= b ? [a, b] : [b, a];
  }
  if (typeof spec === 'number' && Number.isFinite(spec)) {
    const d = Math.abs(spec);
    return [Math.max(minFloor, 1 - d), Math.max(minFloor, 1 + d)];
  }
  return [1, 1];
}

function normalizeVariants(rawVariants) {
  if (!Array.isArray(rawVariants) || rawVariants.length === 0) {
    throw new Error('FtSoundCueLibrary.registerCue requires a non-empty variants array');
  }
  return rawVariants.map((item, idx) => {
    if (typeof item === 'string') return { id: item, weight: 1, gain: 1, pitch: 1 };
    if (!item || typeof item !== 'object') throw new Error(`FtSoundCueLibrary invalid variant at index ${idx}`);
    return {
      id: String(item.id ?? item.name ?? `variant_${idx}`),
      weight: Math.max(0, finite(item.weight, 1)),
      gain: Math.max(0, finite(item.gain, 1)),
      pitch: Math.max(0.05, finite(item.pitch, 1)),
    };
  });
}

function pickVariantIndex(variants, lastIndex, noRepeatLast, rngFn) {
  const n = variants.length;
  if (n === 1) return 0;
  const exclude = noRepeatLast && lastIndex >= 0 && lastIndex < n ? lastIndex : -1;
  let totalWeight = 0;
  for (let i = 0; i < n; i += 1) { if (i !== exclude) totalWeight += variants[i].weight; }
  const u = clamp01(rngFn());
  if (totalWeight > 0) {
    const target = u * totalWeight;
    let acc = 0, fallback = -1;
    for (let i = 0; i < n; i += 1) {
      if (i === exclude) continue;
      if (variants[i].weight > 0) fallback = i;
      acc += variants[i].weight;
      if (target < acc && variants[i].weight > 0) return i;
    }
    if (fallback !== -1) return fallback;
  }
  let pick = Math.floor(u * (exclude >= 0 ? n - 1 : n));
  if (exclude >= 0 && pick >= exclude) pick += 1;
  return pick;
}

export class FtSoundCueLibrary {
  constructor(options = {}) {
    this._rng = typeof options.rng === 'function' ? options.rng : Math.random;
    this._nowMs = typeof options.nowMs === 'function' ? options.nowMs : Date.now;
    this._cues = new Map();
    this._voiceIndex = new Map();
    this._nextVoiceHandleId = 1;
    this._totalPlayed = 0;
    this._totalStolen = 0;
    this._disposed = false;
  }
  registerCue(cueId, descriptor = {}) {
    if (this._disposed) return null;
    const key = String(cueId || '');
    if (!key) throw new Error('FtSoundCueLibrary.registerCue requires a non-empty cueId');
    const cue = {
      cueId: key, variants: normalizeVariants(descriptor.variants),
      bus: String(descriptor.bus || 'sfx'),
      baseVolume: Math.max(0, finite(descriptor.baseVolume, 1.0)),
      basePitch: Math.max(0.05, finite(descriptor.basePitch, 1.0)),
      noRepeatLast: descriptor.noRepeatLast !== undefined ? Boolean(descriptor.noRepeatLast) : true,
      pitchJitter: normalizeJitter(descriptor.pitchJitter, 0.05),
      volumeJitter: normalizeJitter(descriptor.volumeJitter, 0),
      maxVoices: Math.max(1, Math.floor(finite(descriptor.maxVoices, 8))),
      cooldownMs: Math.max(0, finite(descriptor.cooldownMs, 0)),
      stealPolicy: descriptor.stealPolicy === 'oldest' ? 'oldest' : 'reject',
      defaultDurationMs: Math.max(1, finite(descriptor.defaultDurationMs, 1000)),
      lastVariantIndex: -1, lastTriggerMs: -Infinity, activeVoices: [],
      totalTriggers: 0, totalPlayed: 0, totalCooldownBlocked: 0, totalVoiceBlocked: 0, totalStolen: 0,
    };
    if (this._cues.has(key)) this.removeCue(key);
    this._cues.set(key, cue);
    return this.getCueStats(key);
  }
  _pruneCueExpired(cue, now) {
    let removed = 0, write = 0;
    const arr = cue.activeVoices;
    for (let i = 0; i < arr.length; i += 1) {
      if (arr[i].expiresAtMs <= now) { this._voiceIndex.delete(arr[i].voiceHandleId); removed += 1; }
      else { arr[write++] = arr[i]; }
    }
    arr.length = write;
    return removed;
  }
  trigger(cueId, opts = {}) {
    const key = String(cueId || '');
    if (this._disposed) return { played: false, reason: 'disposed', cueId: key };
    const cue = this._cues.get(key);
    if (!cue) return { played: false, reason: 'unknown_cue', cueId: key };
    const now = Number.isFinite(opts.nowMs) ? opts.nowMs : this._nowMs();
    const rngFn = typeof opts.rng === 'function' ? opts.rng : this._rng;
    cue.totalTriggers += 1;
    this._pruneCueExpired(cue, now);
    if (cue.cooldownMs > 0) {
      const elapsed = now - cue.lastTriggerMs;
      if (elapsed < cue.cooldownMs) {
        cue.totalCooldownBlocked += 1;
        return { played: false, reason: 'cooldown', cueId: key, remainingCooldownMs: Math.max(0, cue.cooldownMs - elapsed) };
      }
    }
    if (cue.activeVoices.length >= cue.maxVoices) {
      if (cue.stealPolicy === 'oldest') {
        const stolen = cue.activeVoices.shift();
        if (stolen) this._voiceIndex.delete(stolen.voiceHandleId);
        cue.totalStolen += 1; this._totalStolen += 1;
      } else {
        cue.totalVoiceBlocked += 1;
        return { played: false, reason: 'max_voices', cueId: key, activeVoices: cue.activeVoices.length };
      }
    }
    const variantIndex = pickVariantIndex(cue.variants, cue.lastVariantIndex, cue.noRepeatLast, rngFn);
    const chosen = cue.variants[variantIndex];
    cue.lastVariantIndex = variantIndex;
    cue.lastTriggerMs = now;
    const [pMin, pMax] = cue.pitchJitter, [vMin, vMax] = cue.volumeJitter;
    const pJit = pMin === pMax ? pMin : pMin + clamp01(rngFn()) * (pMax - pMin);
    const vJit = vMin === vMax ? vMin : vMin + clamp01(rngFn()) * (vMax - vMin);
    const pitch = Math.max(0.05, cue.basePitch * chosen.pitch * pJit * Math.max(0.05, finite(opts.pitchScale, 1)));
    const volume = Math.max(0, cue.baseVolume * chosen.gain * vJit * Math.max(0, finite(opts.gainScale, 1)));
    const voiceHandleId = this._nextVoiceHandleId++;
    const durationMs = Math.max(1, finite(opts.durationMs, cue.defaultDurationMs));
    cue.activeVoices.push({ voiceHandleId, startedAtMs: now, expiresAtMs: now + durationMs });
    this._voiceIndex.set(voiceHandleId, key);
    cue.totalPlayed += 1; this._totalPlayed += 1;
    return { played: true, voiceHandleId, cueId: key, bus: cue.bus, variantIndex, variant: chosen.id, pitch, volume, activeVoices: cue.activeVoices.length };
  }
  releaseVoice(voiceHandleId) {
    const key = this._voiceIndex.get(voiceHandleId);
    if (!key) return false;
    this._voiceIndex.delete(voiceHandleId);
    const cue = this._cues.get(key);
    if (!cue) return false;
    const idx = cue.activeVoices.findIndex((v) => v.voiceHandleId === voiceHandleId);
    if (idx >= 0) { cue.activeVoices.splice(idx, 1); return true; }
    return false;
  }
  pruneExpired(nowMs) {
    const now = Number.isFinite(nowMs) ? nowMs : this._nowMs();
    let total = 0;
    for (const cue of this._cues.values()) total += this._pruneCueExpired(cue, now);
    return total;
  }
  hasCue(cueId) { return this._cues.has(String(cueId || '')); }
  removeCue(cueId) {
    const key = String(cueId || ''), cue = this._cues.get(key);
    if (!cue) return false;
    for (let i = 0; i < cue.activeVoices.length; i += 1) this._voiceIndex.delete(cue.activeVoices[i].voiceHandleId);
    return this._cues.delete(key);
  }
  getCueStats(cueId) {
    const cue = this._cues.get(String(cueId || ''));
    if (!cue) return null;
    return {
      cueId: cue.cueId, bus: cue.bus, variantCount: cue.variants.length, activeVoices: cue.activeVoices.length,
      maxVoices: cue.maxVoices, cooldownMs: cue.cooldownMs, lastVariantIndex: cue.lastVariantIndex,
      totalTriggers: cue.totalTriggers, totalPlayed: cue.totalPlayed, totalCooldownBlocked: cue.totalCooldownBlocked,
      totalVoiceBlocked: cue.totalVoiceBlocked, totalStolen: cue.totalStolen,
    };
  }
  getStats() {
    return { cueCount: this._cues.size, activeVoiceCount: this._voiceIndex.size, totalPlayed: this._totalPlayed, totalStolen: this._totalStolen, disposed: this._disposed };
  }
  dispose() { this._cues.clear(); this._voiceIndex.clear(); this._disposed = true; }
}

export function createFtSoundCueLibrary(options = {}) { return new FtSoundCueLibrary(options); }
