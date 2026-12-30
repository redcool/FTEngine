// FtAudioMixerSnapshots.js — L2 音频混音快照平滑过渡与事件驱动自动闪避（Ducking）控制器。
export const FT_MIXER_BUS_IDS = Object.freeze(['master', 'bgm', 'sfx', 'combat', 'voice', 'ambient']);

const busSpec = (gain, lowpassHz) => Object.freeze({ gain, lowpassHz });
const freezeSnap = (m, b, s, c, v, a) => Object.freeze({
  master: busSpec(...m), bgm: busSpec(...b), sfx: busSpec(...s),
  combat: busSpec(...c), voice: busSpec(...v), ambient: busSpec(...a),
});

export const FT_AUDIO_MIXER_SNAPSHOTS = Object.freeze({
  default: freezeSnap([1.0, 20000], [0.8, 20000], [1.0, 20000], [1.0, 20000], [1.0, 20000], [0.85, 20000]),
  pause_muffled: freezeSnap([0.7, 1400], [0.45, 1000], [0.25, 900], [0.15, 800], [0.85, 6000], [0.3, 1000]),
  combat_intense: freezeSnap([1.0, 20000], [0.95, 20000], [1.0, 20000], [1.15, 20000], [1.0, 18000], [0.55, 8000]),
  sandstorm_gale: freezeSnap([0.95, 9500], [0.55, 4500], [0.85, 5200], [0.9, 6000], [1.0, 8000], [1.2, 6500]),
  boss_cutscene: freezeSnap([1.0, 20000], [1.05, 20000], [0.65, 12000], [0.4, 6000], [1.1, 20000], [0.45, 5000]),
});

export const FT_DEFAULT_DUCKING_RULES = Object.freeze({
  voice: Object.freeze({ targets: Object.freeze({ bgm: -8, ambient: -6, combat: -4 }), attackSec: 0.08, holdSec: 0.4, releaseSec: 0.45 }),
  explosion: Object.freeze({ targets: Object.freeze({ bgm: -10, ambient: -8, sfx: -4 }), attackSec: 0.02, holdSec: 0.25, releaseSec: 0.6 }),
  missile_lock: Object.freeze({ targets: Object.freeze({ bgm: -6, ambient: -6, sfx: -3 }), attackSec: 0.04, holdSec: 0.35, releaseSec: 0.3 }),
});

const finite = (v, fb = 0) => (Number.isFinite(Number(v)) ? Number(v) : fb);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const normBus = (id) => { const k = String(id || 'master').toLowerCase(); return k === 'music' ? 'bgm' : k; };

export function dbToLinearGain(db) {
  const d = finite(db, 0);
  return d <= -120 ? 0 : Math.pow(10, d / 20);
}

export function linearGainToDb(gain) {
  const g = finite(gain, 0);
  return g <= 1e-6 ? -120 : 20 * Math.log10(g);
}

function interpGain(a, b, t, curve) {
  if (t <= 0) return a;
  if (t >= 1) return b;
  if (curve === 'exponential') { const f0 = Math.max(1e-4, a), f1 = Math.max(1e-4, b); return f0 * Math.pow(f1 / f0, t); }
  return a + (b - a) * t;
}

const interpLogHz = (a, b, t) => (t <= 0 ? a : t >= 1 ? b : a * Math.pow(b / a, t));

function evalEnvelope(env) {
  const t = env.elapsed;
  if (t < 0) return 0;
  if (env.attackSec > 0 && t < env.attackSec) return t / env.attackSec;
  if (t <= env.attackSec + env.holdSec) return 1;
  const r = t - env.attackSec - env.holdSec;
  return env.releaseSec > 0 && r < env.releaseSec ? 1 - r / env.releaseSec : 0;
}

function cloneBuses(src) {
  const out = {};
  for (let i = 0; i < FT_MIXER_BUS_IDS.length; i += 1) {
    const b = FT_MIXER_BUS_IDS[i], fb = FT_AUDIO_MIXER_SNAPSHOTS.default[b];
    const e = src?.[b] || (b === 'bgm' ? src?.music : null) || fb;
    out[b] = { gain: clamp(finite(e.gain, fb.gain), 0, 4), lowpassHz: clamp(finite(e.lowpassHz, fb.lowpassHz), 40, 24000) };
  }
  return out;
}

function normalizeTargets(targets) {
  const out = {};
  if (!targets || typeof targets !== 'object') return out;
  for (const [rawBus, db] of Object.entries(targets)) {
    const bus = normBus(rawBus);
    if (FT_MIXER_BUS_IDS.includes(bus)) out[bus] = clamp(finite(db, 0), -120, 0);
  }
  return out;
}

export class FtAudioMixerSnapshots {
  constructor(options = {}) {
    this._snapshots = new Map();
    for (const [k, v] of Object.entries(FT_AUDIO_MIXER_SNAPSHOTS)) this._snapshots.set(k, cloneBuses(v));
    if (options.snapshots && typeof options.snapshots === 'object') {
      for (const [k, v] of Object.entries(options.snapshots)) this.registerSnapshot(k, v);
    }
    this._duckingRules = new Map();
    for (const [k, r] of Object.entries(FT_DEFAULT_DUCKING_RULES)) this.registerDuckingRule(k, r);
    if (options.duckingRules && typeof options.duckingRules === 'object') {
      for (const [k, r] of Object.entries(options.duckingRules)) this.registerDuckingRule(k, r);
    }
    const init = typeof options.initialSnapshot === 'string' && this._snapshots.has(options.initialSnapshot) ? options.initialSnapshot : 'default';
    this._currentSnapshot = init;
    this._busBase = cloneBuses(this._snapshots.get(init));
    this._busState = {};
    this._transition = { active: false, fromName: init, toName: init, fromBuses: null, toBuses: null, elapsed: 0, duration: 0, curve: 'linear' };
    this._activeDuckings = [];
    this._boundNodes = new Map();
    this._disposed = false;
    this._recomputeAndSync();
  }
  registerSnapshot(name, buses) {
    if (this._disposed || !name) return false;
    this._snapshots.set(String(name), cloneBuses(buses));
    return true;
  }
  registerDuckingRule(triggerType, rule = {}) {
    if (this._disposed || !triggerType) return false;
    this._duckingRules.set(String(triggerType), {
      targets: normalizeTargets(rule.targets),
      attackSec: Math.max(0, finite(rule.attackSec, 0.05)),
      holdSec: Math.max(0, finite(rule.holdSec, 0.3)),
      releaseSec: Math.max(0, finite(rule.releaseSec, 0.4)),
    });
    return true;
  }
  transitionToSnapshot(name, durationSec = 0.5, curve = 'linear') {
    const key = String(name || '');
    if (this._disposed || !this._snapshots.has(key)) return false;
    const toBuses = this._snapshots.get(key), dur = Math.max(0, finite(durationSec, 0.5));
    const c = curve === 'exponential' ? 'exponential' : 'linear';
    if (dur <= 1e-6) {
      this._busBase = cloneBuses(toBuses); this._currentSnapshot = key;
      this._transition = { active: false, fromName: key, toName: key, fromBuses: null, toBuses: null, elapsed: 0, duration: 0, curve: c };
      this._recomputeAndSync();
      return true;
    }
    this._transition = { active: true, fromName: this._currentSnapshot, toName: key, fromBuses: cloneBuses(this._busBase), toBuses: cloneBuses(toBuses), elapsed: 0, duration: dur, curve: c };
    return true;
  }
  triggerDucking(triggerType, overrides = {}) {
    if (this._disposed) return false;
    const type = String(triggerType || 'custom'), base = this._duckingRules.get(type);
    let targets = overrides.targets ? normalizeTargets(overrides.targets) : base ? { ...base.targets } : {};
    if (typeof overrides.duckDb === 'number' && Number.isFinite(overrides.duckDb) && !overrides.targets) {
      const db = clamp(overrides.duckDb, -120, 0), keys = Object.keys(targets);
      if (keys.length > 0) { for (let i = 0; i < keys.length; i += 1) targets[keys[i]] = db; }
      else targets[normBus(overrides.targetBus || 'bgm')] = db;
    }
    if (Object.keys(targets).length === 0) return false;
    const attackSec = Math.max(0, finite(overrides.attackSec, base ? base.attackSec : 0.05));
    const holdSec = Math.max(0, finite(overrides.holdSec, base ? base.holdSec : 0.3));
    const releaseSec = Math.max(0, finite(overrides.releaseSec, base ? base.releaseSec : 0.4));
    const existing = this._activeDuckings.find((d) => d.triggerType === type);
    if (existing) {
      const cur = evalEnvelope(existing);
      existing.targets = targets; existing.attackSec = attackSec; existing.holdSec = holdSec; existing.releaseSec = releaseSec;
      existing.elapsed = attackSec > 0 ? cur * attackSec : 0;
    } else {
      this._activeDuckings.push({ triggerType: type, targets, attackSec, holdSec, releaseSec, elapsed: 0 });
    }
    this._recomputeAndSync();
    return true;
  }
  bindBusNodes(busId, nodes = {}) {
    const bus = normBus(busId);
    if (this._disposed || !FT_MIXER_BUS_IDS.includes(bus)) return false;
    if (!nodes || (!nodes.gainNode && !nodes.filterNode)) { this._boundNodes.delete(bus); return true; }
    this._boundNodes.set(bus, { gainNode: nodes.gainNode || null, filterNode: nodes.filterNode || null });
    this._syncNode(bus);
    return true;
  }
  update(dt = 1 / 60) {
    if (this._disposed) return this.getAllBusStates();
    const safeDt = Math.max(0, finite(dt, 1 / 60)), tr = this._transition;
    if (tr.active) {
      tr.elapsed += safeDt;
      const t = tr.duration > 1e-6 ? clamp(tr.elapsed / tr.duration, 0, 1) : 1;
      for (let i = 0; i < FT_MIXER_BUS_IDS.length; i += 1) {
        const b = FT_MIXER_BUS_IDS[i];
        this._busBase[b].gain = interpGain(tr.fromBuses[b].gain, tr.toBuses[b].gain, t, tr.curve);
        this._busBase[b].lowpassHz = interpLogHz(tr.fromBuses[b].lowpassHz, tr.toBuses[b].lowpassHz, t);
      }
      if (t >= 1) { this._currentSnapshot = tr.toName; tr.active = false; tr.fromBuses = null; tr.toBuses = null; }
    }
    for (let i = this._activeDuckings.length - 1; i >= 0; i -= 1) {
      const env = this._activeDuckings[i];
      env.elapsed += safeDt;
      if (env.elapsed >= env.attackSec + env.holdSec + env.releaseSec) this._activeDuckings.splice(i, 1);
    }
    this._recomputeAndSync();
    return this.getAllBusStates();
  }
  _recomputeAndSync() {
    for (let i = 0; i < FT_MIXER_BUS_IDS.length; i += 1) {
      const b = FT_MIXER_BUS_IDS[i];
      let minDb = 0;
      for (let j = 0; j < this._activeDuckings.length; j += 1) {
        const env = this._activeDuckings[j];
        if (b in env.targets) { const eff = env.targets[b] * evalEnvelope(env); if (eff < minDb) minDb = eff; }
      }
      const duckingGain = dbToLinearGain(minDb), baseGain = this._busBase[b].gain;
      this._busState[b] = { gain: Math.max(0, baseGain * duckingGain), baseGain, duckingGain, duckingDb: minDb, lowpassHz: this._busBase[b].lowpassHz };
      this._syncNode(b);
    }
  }
  _syncNode(bus) {
    const bound = this._boundNodes.get(bus), st = this._busState[bus];
    if (!bound || !st) return;
    if (bound.gainNode?.gain && 'value' in bound.gainNode.gain) bound.gainNode.gain.value = st.gain;
    if (bound.filterNode?.frequency && 'value' in bound.filterNode.frequency) bound.filterNode.frequency.value = st.lowpassHz;
  }
  getBusState(busId) { const st = this._busState[normBus(busId)]; return st ? { ...st } : null; }
  getAllBusStates() {
    const out = {};
    for (let i = 0; i < FT_MIXER_BUS_IDS.length; i += 1) { const b = FT_MIXER_BUS_IDS[i]; out[b] = { ...this._busState[b] }; }
    return out;
  }
  getSnapshotState() {
    const tr = this._transition;
    return {
      currentSnapshot: this._currentSnapshot, targetSnapshot: tr.active ? tr.toName : this._currentSnapshot,
      transitioning: tr.active, progress: tr.active && tr.duration > 1e-6 ? clamp(tr.elapsed / tr.duration, 0, 1) : 1,
      curve: tr.curve, activeDuckingCount: this._activeDuckings.length,
    };
  }
  dispose() { this._activeDuckings.length = 0; this._boundNodes.clear(); this._transition.active = false; this._disposed = true; }
}

export function createFtAudioMixerSnapshots(options = {}) { return new FtAudioMixerSnapshots(options); }
