// SpatialAudioEngine.js — L2 空间音频核心编排器（<=240L · 决策 #186 瘦身拆分自 516L · 0 DOM/Three · 100% API 零回归）。
// 编排 3D 距离衰减、立体声声像、Top-K (<=16) 与分类声部裁切、±100m 原点漂移与外部 AudioMixer/AudioContext 共享桥接。

import { AUDIO_BUS_IDS, DEFAULT_SPATIAL_AUDIO_BUDGET } from './AudioContracts.js';
import { createAudioUnlockCoordinator, createVoiceLimiterAndCrossfader } from './AudioUnlockAndVoicePool.js';
import {
  clampScalar,
  computeDistanceAttenuation,
  createSpatialAudioContextBridge,
  sanitizeFinite,
} from './SpatialAudioMixerBridge.js';

export { computeDistanceAttenuation };

/** 创建 3D 空间音频引擎（零 DOM 强依赖、支持共享外部 audioMixer / AudioContext 与无头程序化回退）。 */
export function createSpatialAudioEngine({
  maxActiveVoices = DEFAULT_SPATIAL_AUDIO_BUDGET.maxActiveSpatialVoices,
  audioContext = null,
  audioMixer = null,
  enableProceduralFallback = true,
  busGainProvider = null,
  categoryVoiceCaps = null,
  targetWindow = null,
  autoUnlockOnGesture = false,
} = {}) {
  const voiceCap = Math.max(1, Math.min(64, Math.trunc(sanitizeFinite(maxActiveVoices, 16))));
  const voicePool = createVoiceLimiterAndCrossfader({ categoryCaps: categoryVoiceCaps || {} });
  const contextBridge = createSpatialAudioContextBridge({ audioContext, audioMixer });
  let disposed = false;

  const unlockCoordinator = createAudioUnlockCoordinator({
    getAudioContext: contextBridge.getAudioContext,
    targetWindow: targetWindow || (autoUnlockOnGesture && typeof globalThis !== 'undefined' ? globalThis.window : null),
  });
  if (autoUnlockOnGesture || targetWindow) unlockCoordinator.attachGestureUnlock();

  const listener = {
    x: 0, y: 1.6, z: 0, vx: 0, vy: 0, vz: 0,
    forwardX: 0, forwardY: 0, forwardZ: -1, rightX: 1, rightY: 0, rightZ: 0,
  };
  const voices = new Map();
  let nextVoiceSeq = 1, originShift = [0, 0, 0], lastCulledCount = 0, lastActiveCount = 0, proceduralFallbackTriggers = 0;

  function setListenerPose({ x = listener.x, y = listener.y, z = listener.z, vx = listener.vx, vy = listener.vy, vz = listener.vz, forwardX = listener.forwardX, forwardY = listener.forwardY, forwardZ = listener.forwardZ } = {}) {
    if (disposed) return;
    listener.x = sanitizeFinite(x, listener.x); listener.y = sanitizeFinite(y, listener.y); listener.z = sanitizeFinite(z, listener.z);
    listener.vx = sanitizeFinite(vx, 0); listener.vy = sanitizeFinite(vy, 0); listener.vz = sanitizeFinite(vz, 0);

    const fx = sanitizeFinite(forwardX, 0), fy = sanitizeFinite(forwardY, 0), fz = sanitizeFinite(forwardZ, -1);
    const flen = Math.hypot(fx, fy, fz) || 1;
    listener.forwardX = fx / flen; listener.forwardY = fy / flen; listener.forwardZ = fz / flen;

    const rx = -listener.forwardZ, rz = listener.forwardX, rlen = Math.hypot(rx, rz) || 1;
    listener.rightX = rx / rlen; listener.rightY = 0; listener.rightZ = rz / rlen;
  }

  function playSpatialVoice({
    id = null, busId = AUDIO_BUS_IDS.SFX, x = 0, y = 0, z = 0, vx = 0, vy = 0, vz = 0,
    gain = 1.0, priority = 1.0, pitch = 1.0,
    refDistance = DEFAULT_SPATIAL_AUDIO_BUDGET.refDistanceMeters,
    maxDistance = DEFAULT_SPATIAL_AUDIO_BUDGET.maxDistanceMeters,
    rolloffFactor = DEFAULT_SPATIAL_AUDIO_BUDGET.rolloffFactor,
    loop = false, durationSeconds = 1.5, assetUrl = null, proceduralToneHz = 220,
  } = {}) {
    if (disposed) return null;
    const voiceId = id ? String(id) : `voice_${nextVoiceSeq++}`;
    const usedProceduralFallback = !assetUrl || contextBridge.getState().backendMode !== 'webaudio';
    if (usedProceduralFallback && enableProceduralFallback) proceduralFallbackTriggers += 1;

    voices.set(voiceId, {
      id: voiceId, busId: String(busId || AUDIO_BUS_IDS.SFX),
      x: sanitizeFinite(x, 0), y: sanitizeFinite(y, 0), z: sanitizeFinite(z, 0),
      vx: sanitizeFinite(vx, 0), vy: sanitizeFinite(vy, 0), vz: sanitizeFinite(vz, 0),
      baseGain: clampScalar(sanitizeFinite(gain, 1.0), 0, 2.0), priority: Math.max(0, sanitizeFinite(priority, 1.0)),
      pitch: clampScalar(sanitizeFinite(pitch, 1.0), 0.25, 4.0),
      refDistance: Math.max(0.1, sanitizeFinite(refDistance, 2.5)), maxDistance: Math.max(1.0, sanitizeFinite(maxDistance, 80.0)),
      rolloffFactor: Math.max(0, sanitizeFinite(rolloffFactor, 1.15)),
      loop: Boolean(loop), remainingSeconds: loop ? Infinity : Math.max(0.05, sanitizeFinite(durationSeconds, 1.5)),
      assetUrl: assetUrl ? String(assetUrl) : null, proceduralToneHz: clampScalar(sanitizeFinite(proceduralToneHz, 220), 40, 4000),
      usedProceduralFallback, active: false, culledByTopK: false, distanceMeters: 0, attenuation: 0, effectiveGain: 0, pan: 0, score: 0,
    });
    return voiceId;
  }

  function updateVoiceTransform(voiceId, { x, y, z, vx, vy, vz, pitch } = {}) {
    const v = voices.get(String(voiceId));
    if (!v || disposed) return false;
    if (x !== undefined) v.x = sanitizeFinite(x, v.x);
    if (y !== undefined) v.y = sanitizeFinite(y, v.y);
    if (z !== undefined) v.z = sanitizeFinite(z, v.z);
    if (vx !== undefined) v.vx = sanitizeFinite(vx, v.vx);
    if (vy !== undefined) v.vy = sanitizeFinite(vy, v.vy);
    if (vz !== undefined) v.vz = sanitizeFinite(vz, v.vz);
    if (pitch !== undefined) v.pitch = clampScalar(sanitizeFinite(pitch, v.pitch), 0.25, 4.0);
    return true;
  }

  /** 推进空间音频帧求解并执行严格 Top-K（<= maxActiveVoices）与分类声部优先级裁切。 */
  function update(deltaSeconds = 1 / 60) {
    if (disposed) return { activeVoices: [], culledCount: 0 };
    const dt = Math.max(0, Math.min(0.25, sanitizeFinite(deltaSeconds, 1 / 60)));
    voicePool.stepCrossfades(dt);
    contextBridge.syncSharedAudioContext();

    const candidates = [];
    for (const [id, v] of voices.entries()) {
      if (!v.loop) {
        v.remainingSeconds -= dt;
        if (v.remainingSeconds <= 0) { voices.delete(id); continue; }
      }
      const dx = v.x - listener.x, dy = v.y - listener.y, dz = v.z - listener.z;
      const dist = Math.hypot(dx, dy, dz);
      v.distanceMeters = Number(dist.toFixed(4));
      v.attenuation = Number(computeDistanceAttenuation(dist, { refDistance: v.refDistance, maxDistance: v.maxDistance, rolloffFactor: v.rolloffFactor }).toFixed(4));
      const busGain = contextBridge.resolveBusGain(v.busId, busGainProvider);
      v.effectiveGain = Number((v.baseGain * v.attenuation * busGain * voicePool.getBusFadeGain(v.busId)).toFixed(4));
      v.pan = dist > 1e-4 ? Number(clampScalar((dx * listener.rightX + dz * listener.rightZ) / dist, -1, 1).toFixed(4)) : 0;
      v.score = v.effectiveGain > 1e-4 ? v.priority * 10 + v.effectiveGain * 4 : -1;
      candidates.push(v);
    }

    candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
    const { accepted, culledByCategory, culledByGlobal } = voicePool.filterCandidatesWithCategoryCaps(candidates, voiceCap);
    const acceptedSet = new Set(accepted);
    const activeVoices = [];
    const culledCount = culledByCategory + culledByGlobal;

    for (let i = 0; i < candidates.length; i += 1) {
      const v = candidates[i];
      if (acceptedSet.has(v)) {
        v.active = true; v.culledByTopK = false;
        activeVoices.push({
          id: v.id, busId: v.busId, distanceMeters: v.distanceMeters, attenuation: v.attenuation,
          effectiveGain: v.effectiveGain, pan: v.pan, pitch: v.pitch, priority: v.priority, usedProceduralFallback: v.usedProceduralFallback,
        });
      } else {
        v.active = false; v.culledByTopK = v.score > 0;
      }
    }
    lastActiveCount = activeVoices.length; lastCulledCount = culledCount;
    return { activeVoices, culledCount };
  }

  /** ±100m 大世界原点漂移同步：监听者与全部声源同步平移，相对声场严格 0.000000m 误差。 */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (disposed) return;
    const sx = sanitizeFinite(dx, 0), sy = sanitizeFinite(dy, 0), sz = sanitizeFinite(dz, 0);
    originShift = [originShift[0] + sx, originShift[1] + sy, originShift[2] + sz];
    listener.x += sx; listener.y += sy; listener.z += sz;
    for (const v of voices.values()) { v.x += sx; v.y += sy; v.z += sz; }
  }

  function getDiagnostics() {
    const ctxState = contextBridge.getState();
    return {
      ...ctxState, maxActiveVoices: voiceCap, registeredVoices: voices.size,
      activeVoices: lastActiveCount, culledByTopK: lastCulledCount, proceduralFallbackTriggers,
      listenerPos: [listener.x, listener.y, listener.z], originShift: [...originShift],
      unlock: unlockCoordinator.getStats(), voicePool: voicePool.getStats(), disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    unlockCoordinator.dispose(); voicePool.dispose(); voices.clear(); contextBridge.dispose();
  }

  return {
    setListenerPose, playSpatialVoice, updateVoiceTransform,
    stopVoice: (voiceId) => voices.delete(String(voiceId)),
    update, applyOriginShift,
    attachAudioMixer: contextBridge.attachAudioMixer,
    attachGestureUnlock: unlockCoordinator.attachGestureUnlock,
    whenAudioUnlocked: unlockCoordinator.whenUnlocked,
    tryUnlockAudio: unlockCoordinator.tryUnlockNow,
    setCategoryVoiceCap: voicePool.setCategoryCap,
    crossfadeBus: voicePool.startBusCrossfade,
    getBusFadeGain: voicePool.getBusFadeGain,
    getVoicePoolStats: () => ({ unlock: unlockCoordinator.getStats(), voicePool: voicePool.getStats() }),
    getAudioContext: contextBridge.getAudioContext,
    getOutputNode: contextBridge.getOutputNode,
    isSharingExternalAudioContext: contextBridge.isSharingExternalAudioContext,
    getVoiceState: (voiceId) => { const v = voices.get(String(voiceId)); return v ? { ...v } : null; },
    getDiagnostics, dispose,
  };
}
