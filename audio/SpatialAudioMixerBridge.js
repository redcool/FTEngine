// SpatialAudioMixerBridge.js — 空间音频距离衰减数学与外部 AudioContext/AudioMixer 共享桥接子单元（0 DOM/Three · <=140L）。

import { AUDIO_BUS_IDS, DEFAULT_SPATIAL_AUDIO_BUDGET } from './AudioContracts.js';

export function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

/** 计算 3D 距离衰减系数 [0..1]（inverse / linear / exponential，末段平滑归零避免突兀截断）。 */
export function computeDistanceAttenuation(
  distanceMeters,
  {
    refDistance = DEFAULT_SPATIAL_AUDIO_BUDGET.refDistanceMeters,
    maxDistance = DEFAULT_SPATIAL_AUDIO_BUDGET.maxDistanceMeters,
    rolloffFactor = DEFAULT_SPATIAL_AUDIO_BUDGET.rolloffFactor,
    model = 'inverse',
  } = {}
) {
  const d = Math.max(0, sanitizeFinite(distanceMeters, 0));
  const refD = Math.max(0.1, sanitizeFinite(refDistance, 2.5));
  const maxD = Math.max(refD + 0.1, sanitizeFinite(maxDistance, 80));
  const rolloff = Math.max(0, sanitizeFinite(rolloffFactor, 1.15));
  if (d >= maxD) return 0;
  if (d <= refD) return 1;
  if (model === 'linear') return clampScalar(1 - rolloff * ((d - refD) / (maxD - refD)), 0, 1);
  if (model === 'exponential') return clampScalar(Math.pow(d / refD, -rolloff), 0, 1);
  const inv = refD / (refD + rolloff * (d - refD));
  const edgeFade = clampScalar((maxD - d) / Math.max(1, maxD * 0.12), 0, 1);
  return clampScalar(inv * edgeFade, 0, 1);
}

export function resolveMixerAudioContext(mixer) {
  if (!mixer || typeof mixer !== 'object') return null;
  if (mixer.audioContext) return mixer.audioContext;
  if (mixer.context) return mixer.context;
  return typeof mixer.getAudioContext === 'function' ? (mixer.getAudioContext() || null) : null;
}

export function resolveMixerBusGain(mixer, busId) {
  if (!mixer || typeof mixer !== 'object') return 1.0;
  if (typeof mixer.getBusGain === 'function') return clampScalar(sanitizeFinite(mixer.getBusGain(busId), 1.0), 0, 2.0);
  if (mixer.muted) return 0;
  const vols = mixer.volumes;
  if (!vols || typeof vols !== 'object') return 1.0;
  const master = clampScalar(sanitizeFinite(vols.master, 1.0), 0, 2.0);
  if (busId === AUDIO_BUS_IDS.MASTER) return master;
  if (busId === AUDIO_BUS_IDS.MUSIC) {
    const music = Number.isFinite(vols.effectiveMusicGain) ? vols.effectiveMusicGain : master * clampScalar(sanitizeFinite(vols.music, 1.0), 0, 2.0);
    return clampScalar(music, 0, 2.0);
  }
  const effects = Number.isFinite(vols.effectiveEffectsGain) ? vols.effectiveEffectsGain : master * clampScalar(sanitizeFinite(vols.effects, 1.0), 0, 2.0);
  return clampScalar(effects, 0, 2.0);
}

export function resolveMixerOutputNode(mixer, busId, fallbackCtx) {
  if (mixer && typeof mixer === 'object') {
    if (typeof mixer.getOutputNode === 'function') {
      const node = mixer.getOutputNode(busId);
      if (node) return node;
    }
    if (busId === AUDIO_BUS_IDS.MUSIC && mixer.musicGainNode) return mixer.musicGainNode;
    if (busId === AUDIO_BUS_IDS.MASTER && mixer.masterGainNode) return mixer.masterGainNode;
    if (mixer.effectsGainNode) return mixer.effectsGainNode;
    if (mixer.masterGainNode) return mixer.masterGainNode;
  }
  return fallbackCtx?.destination || null;
}

/** 创建外部 AudioMixer / AudioContext 共享桥接器（严禁重复建孤立上下文，dispose 绝不关闭外部上下文，异常显式计数）。 */
export function createSpatialAudioContextBridge({ audioContext = null, audioMixer = null } = {}) {
  let linkedMixer = audioMixer || null;
  let webAudioCtx = audioContext || resolveMixerAudioContext(linkedMixer) || null;
  let ownsAudioContext = false;
  let backendMode = webAudioCtx ? 'webaudio' : 'procedural_headless_fallback';
  let contextErrorCount = 0;
  let lastContextError = null;
  let disposed = false;

  if (!webAudioCtx && !linkedMixer && typeof globalThis !== 'undefined') {
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof Ctor === 'function') {
      try {
        webAudioCtx = new Ctor();
        ownsAudioContext = true;
        backendMode = 'webaudio';
      } catch (err) {
        contextErrorCount += 1;
        lastContextError = String(err?.message || err);
        webAudioCtx = null; ownsAudioContext = false; backendMode = 'procedural_headless_fallback';
      }
    }
  }

  function closeOwnedContextSafely() {
    if (!ownsAudioContext || !webAudioCtx || typeof webAudioCtx.close !== 'function') return;
    try { webAudioCtx.close(); } catch (err) {
      contextErrorCount += 1;
      lastContextError = String(err?.message || err);
    }
  }

  function syncSharedAudioContext() {
    if (disposed) return null;
    if (!webAudioCtx && linkedMixer) {
      const shared = resolveMixerAudioContext(linkedMixer);
      if (shared) { webAudioCtx = shared; ownsAudioContext = false; backendMode = 'webaudio'; }
    }
    return webAudioCtx;
  }

  function attachAudioMixer(mixer) {
    if (disposed) return null;
    linkedMixer = mixer || null;
    const shared = resolveMixerAudioContext(linkedMixer);
    if (shared && shared !== webAudioCtx) {
      closeOwnedContextSafely();
      webAudioCtx = shared; ownsAudioContext = false; backendMode = 'webaudio';
    }
    return webAudioCtx;
  }

  return {
    syncSharedAudioContext,
    attachAudioMixer,
    getAudioContext: syncSharedAudioContext,
    getOutputNode: (busId = AUDIO_BUS_IDS.SFX) => resolveMixerOutputNode(linkedMixer, busId, syncSharedAudioContext()),
    resolveBusGain: (busId, provider) => typeof provider === 'function'
      ? clampScalar(sanitizeFinite(provider(busId), 1.0), 0, 2.0)
      : (linkedMixer ? resolveMixerBusGain(linkedMixer, busId) : 1.0),
    isSharingExternalAudioContext: () => Boolean(syncSharedAudioContext() && !ownsAudioContext),
    getState: () => {
      const ctx = syncSharedAudioContext();
      return {
        backendMode, hasAudioContext: Boolean(ctx), sharedExternalAudioContext: Boolean(ctx && !ownsAudioContext),
        ownsAudioContext, linkedAudioMixer: Boolean(linkedMixer), contextErrorCount, lastContextError,
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      closeOwnedContextSafely();
      webAudioCtx = null; linkedMixer = null; ownsAudioContext = false;
    },
  };
}
