// SpatialAudioEngine.js — L2 空间音频核心（FTEngine v0.1.4.0 Stage R3C；v0.2.5.0 支持共享外部 audioMixer / AudioContext 防双上下文分裂）。
// 职责：
//   1. 3D 距离衰减与立体声声像（pan）求解；
//   2. Top-K（默认 <= 16）优先级声部裁切（防百怪齐鸣爆音与解码过载）；
//   3. ±100m 大世界原点漂移同步（监听者与全声源相对距离 0.000000m 误差、无跳变）；
//   4. 共享外部 audioMixer（如 FTCommonTools WebAudioMixer）或已有 AudioContext，严禁重复创建第二个孤立 AudioContext 且 dispose 绝不关闭外部上下文；
//   5. 零音频文件 / 无头 Node 纯程序化 WebAudio 优雅回退（永不因缺 AudioContext 或缺资源报错）。

import { AUDIO_BUS_IDS, DEFAULT_SPATIAL_AUDIO_BUDGET } from './AudioContracts.js';
import {
  createAudioUnlockCoordinator,
  createVoiceLimiterAndCrossfader,
} from './AudioUnlockAndVoicePool.js';

function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clamp(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

/**
 * 计算 3D 距离衰减系数 [0..1]（inverse / linear / exponential）。
 */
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

  if (model === 'linear') {
    return clamp(1 - rolloff * ((d - refD) / (maxD - refD)), 0, 1);
  }
  if (model === 'exponential') {
    return clamp(Math.pow(d / refD, -rolloff), 0, 1);
  }
  // inverse distance（附末段平滑归零避免 maxDistance 突兀截断）
  const inv = refD / (refD + rolloff * (d - refD));
  const edgeFade = clamp((maxD - d) / Math.max(1, maxD * 0.12), 0, 1);
  return clamp(inv * edgeFade, 0, 1);
}

function resolveMixerAudioContext(mixer) {
  if (!mixer || typeof mixer !== 'object') return null;
  if (mixer.audioContext) return mixer.audioContext;
  if (mixer.context) return mixer.context;
  if (typeof mixer.getAudioContext === 'function') {
    return mixer.getAudioContext() || null;
  }
  return null;
}

function resolveMixerBusGain(mixer, busId) {
  if (!mixer || typeof mixer !== 'object') return 1.0;
  if (typeof mixer.getBusGain === 'function') {
    return clamp(sanitizeFinite(mixer.getBusGain(busId), 1.0), 0, 2.0);
  }
  if (mixer.muted) return 0;
  const vols = mixer.volumes;
  if (!vols || typeof vols !== 'object') return 1.0;
  const master = clamp(sanitizeFinite(vols.master, 1.0), 0, 2.0);
  if (busId === AUDIO_BUS_IDS.MASTER) return master;
  if (busId === AUDIO_BUS_IDS.MUSIC) {
    const music = Number.isFinite(vols.effectiveMusicGain)
      ? vols.effectiveMusicGain
      : master * clamp(sanitizeFinite(vols.music, 1.0), 0, 2.0);
    return clamp(music, 0, 2.0);
  }
  const effects = Number.isFinite(vols.effectiveEffectsGain)
    ? vols.effectiveEffectsGain
    : master * clamp(sanitizeFinite(vols.effects, 1.0), 0, 2.0);
  return clamp(effects, 0, 2.0);
}

function resolveMixerOutputNode(mixer, busId, fallbackCtx) {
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

/**
 * 创建 3D 空间音频引擎（零 DOM 强依赖、支持共享外部 audioMixer / AudioContext、WebAudio 缺失或零音频资源自动走程序化回退）。
 */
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
  let disposed = false;

  let linkedMixer = audioMixer || null;
  let webAudioCtx = audioContext || resolveMixerAudioContext(linkedMixer) || null;
  // 若外部显式提供了 audioContext 或 audioMixer，绝不自建第二个孤立 AudioContext，也不在 dispose 时关闭外部上下文
  let ownsAudioContext = false;
  let backendMode = webAudioCtx ? 'webaudio' : 'procedural_headless_fallback';
  if (!webAudioCtx && !linkedMixer && typeof globalThis !== 'undefined') {
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof Ctor === 'function') {
      try {
        webAudioCtx = new Ctor();
        ownsAudioContext = true;
        backendMode = 'webaudio';
      } catch {
        webAudioCtx = null;
        ownsAudioContext = false;
        backendMode = 'procedural_headless_fallback';
      }
    }
  }

  function syncSharedAudioContext() {
    if (disposed) return null;
    if (!webAudioCtx && linkedMixer) {
      const shared = resolveMixerAudioContext(linkedMixer);
      if (shared) {
        webAudioCtx = shared;
        ownsAudioContext = false;
        backendMode = 'webaudio';
      }
    }
    return webAudioCtx;
  }

  function attachAudioMixer(mixer) {
    if (disposed) return null;
    linkedMixer = mixer || null;
    const shared = resolveMixerAudioContext(linkedMixer);
    if (shared && shared !== webAudioCtx) {
      if (ownsAudioContext && webAudioCtx && typeof webAudioCtx.close === 'function') {
        try {
          webAudioCtx.close();
        } catch {
          // 静默清理旧自建上下文
        }
      }
      webAudioCtx = shared;
      ownsAudioContext = false;
      backendMode = 'webaudio';
    }
    return webAudioCtx;
  }

  function getAudioContext() {
    return syncSharedAudioContext();
  }

  const unlockCoordinator = createAudioUnlockCoordinator({
    getAudioContext,
    targetWindow: targetWindow || (autoUnlockOnGesture && typeof globalThis !== 'undefined' ? globalThis.window : null),
  });
  if (autoUnlockOnGesture || targetWindow) {
    unlockCoordinator.attachGestureUnlock();
  }

  function getOutputNode(busId = AUDIO_BUS_IDS.SFX) {
    const ctx = syncSharedAudioContext();
    return resolveMixerOutputNode(linkedMixer, busId, ctx);
  }

  function isSharingExternalAudioContext() {
    const ctx = syncSharedAudioContext();
    return Boolean(ctx && !ownsAudioContext);
  }

  const listener = {
    x: 0,
    y: 1.6,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    forwardX: 0,
    forwardY: 0,
    forwardZ: -1,
    rightX: 1,
    rightY: 0,
    rightZ: 0,
  };

  /** @type {Map<string, object>} */
  const voices = new Map();
  let nextVoiceSeq = 1;
  let originShift = [0, 0, 0];
  let lastCulledCount = 0;
  let lastActiveCount = 0;
  let proceduralFallbackTriggers = 0;

  function setListenerPose({
    x = listener.x,
    y = listener.y,
    z = listener.z,
    vx = listener.vx,
    vy = listener.vy,
    vz = listener.vz,
    forwardX = listener.forwardX,
    forwardY = listener.forwardY,
    forwardZ = listener.forwardZ,
  } = {}) {
    if (disposed) return;
    listener.x = sanitizeFinite(x, listener.x);
    listener.y = sanitizeFinite(y, listener.y);
    listener.z = sanitizeFinite(z, listener.z);
    listener.vx = sanitizeFinite(vx, 0);
    listener.vy = sanitizeFinite(vy, 0);
    listener.vz = sanitizeFinite(vz, 0);

    const fx = sanitizeFinite(forwardX, 0);
    const fy = sanitizeFinite(forwardY, 0);
    const fz = sanitizeFinite(forwardZ, -1);
    const flen = Math.hypot(fx, fy, fz) || 1;
    listener.forwardX = fx / flen;
    listener.forwardY = fy / flen;
    listener.forwardZ = fz / flen;

    // right = normalize(forward x up(0,1,0)) = (-fz, 0, fx)
    const rx = -listener.forwardZ;
    const rz = listener.forwardX;
    const rlen = Math.hypot(rx, rz) || 1;
    listener.rightX = rx / rlen;
    listener.rightY = 0;
    listener.rightZ = rz / rlen;
  }

  function playSpatialVoice({
    id = null,
    busId = AUDIO_BUS_IDS.SFX,
    x = 0,
    y = 0,
    z = 0,
    vx = 0,
    vy = 0,
    vz = 0,
    gain = 1.0,
    priority = 1.0,
    pitch = 1.0,
    refDistance = DEFAULT_SPATIAL_AUDIO_BUDGET.refDistanceMeters,
    maxDistance = DEFAULT_SPATIAL_AUDIO_BUDGET.maxDistanceMeters,
    rolloffFactor = DEFAULT_SPATIAL_AUDIO_BUDGET.rolloffFactor,
    loop = false,
    durationSeconds = 1.5,
    assetUrl = null,
    proceduralToneHz = 220,
  } = {}) {
    if (disposed) return null;
    const voiceId = id ? String(id) : `voice_${nextVoiceSeq++}`;
    const usedProceduralFallback = !assetUrl || backendMode !== 'webaudio';
    if (usedProceduralFallback && enableProceduralFallback) {
      proceduralFallbackTriggers += 1;
    }

    const entry = {
      id: voiceId,
      busId: String(busId || AUDIO_BUS_IDS.SFX),
      x: sanitizeFinite(x, 0),
      y: sanitizeFinite(y, 0),
      z: sanitizeFinite(z, 0),
      vx: sanitizeFinite(vx, 0),
      vy: sanitizeFinite(vy, 0),
      vz: sanitizeFinite(vz, 0),
      baseGain: clamp(sanitizeFinite(gain, 1.0), 0, 2.0),
      priority: Math.max(0, sanitizeFinite(priority, 1.0)),
      pitch: clamp(sanitizeFinite(pitch, 1.0), 0.25, 4.0),
      refDistance: Math.max(0.1, sanitizeFinite(refDistance, 2.5)),
      maxDistance: Math.max(1.0, sanitizeFinite(maxDistance, 80.0)),
      rolloffFactor: Math.max(0, sanitizeFinite(rolloffFactor, 1.15)),
      loop: Boolean(loop),
      remainingSeconds: loop ? Infinity : Math.max(0.05, sanitizeFinite(durationSeconds, 1.5)),
      assetUrl: assetUrl ? String(assetUrl) : null,
      proceduralToneHz: clamp(sanitizeFinite(proceduralToneHz, 220), 40, 4000),
      usedProceduralFallback,
      // 动态求解结果
      active: false,
      culledByTopK: false,
      distanceMeters: 0,
      attenuation: 0,
      effectiveGain: 0,
      pan: 0,
      score: 0,
    };

    voices.set(voiceId, entry);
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
    if (pitch !== undefined) v.pitch = clamp(sanitizeFinite(pitch, v.pitch), 0.25, 4.0);
    return true;
  }

  function stopVoice(voiceId) {
    return voices.delete(String(voiceId));
  }

  /**
   * 推进空间音频帧求解并执行严格 Top-K（<= maxActiveVoices）优先级裁切。
   */
  function update(deltaSeconds = 1 / 60) {
    if (disposed) return { activeVoices: [], culledCount: 0 };
    const dt = Math.max(0, Math.min(0.25, sanitizeFinite(deltaSeconds, 1 / 60)));
    voicePool.stepCrossfades(dt);

    const candidates = [];
    for (const [id, v] of voices.entries()) {
      if (!v.loop) {
        v.remainingSeconds -= dt;
        if (v.remainingSeconds <= 0) {
          voices.delete(id);
          continue;
        }
      }

      const dx = v.x - listener.x;
      const dy = v.y - listener.y;
      const dz = v.z - listener.z;
      const dist = Math.hypot(dx, dy, dz);
      v.distanceMeters = Number(dist.toFixed(4));
      v.attenuation = Number(
        computeDistanceAttenuation(dist, {
          refDistance: v.refDistance,
          maxDistance: v.maxDistance,
          rolloffFactor: v.rolloffFactor,
        }).toFixed(4)
      );

      syncSharedAudioContext();

      const busGain =
        typeof busGainProvider === 'function'
          ? clamp(sanitizeFinite(busGainProvider(v.busId), 1.0), 0, 2.0)
          : linkedMixer
            ? resolveMixerBusGain(linkedMixer, v.busId)
            : 1.0;

      const fadeGain = voicePool.getBusFadeGain(v.busId);
      v.effectiveGain = Number((v.baseGain * v.attenuation * busGain * fadeGain).toFixed(4));

      if (dist > 1e-4) {
        const invD = 1 / dist;
        v.pan = Number(clamp((dx * listener.rightX + dz * listener.rightZ) * invD, -1, 1).toFixed(4));
      } else {
        v.pan = 0;
      }

      // Top-K 重要度打分：显式优先级 + 听感响度权重
      v.score = v.effectiveGain > 1e-4 ? v.priority * 10 + v.effectiveGain * 4 : -1;
      candidates.push(v);
    }

    // 确定性排序：按 score 降序，同分按 id 字典序稳定破平
    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    const { accepted, culledByCategory, culledByGlobal } = voicePool.filterCandidatesWithCategoryCaps(
      candidates,
      voiceCap
    );
    const acceptedSet = new Set(accepted);
    const activeVoices = [];
    const culledCount = culledByCategory + culledByGlobal;

    for (let i = 0; i < candidates.length; i += 1) {
      const v = candidates[i];
      if (acceptedSet.has(v)) {
        v.active = true;
        v.culledByTopK = false;
        activeVoices.push({
          id: v.id,
          busId: v.busId,
          distanceMeters: v.distanceMeters,
          attenuation: v.attenuation,
          effectiveGain: v.effectiveGain,
          pan: v.pan,
          pitch: v.pitch,
          priority: v.priority,
          usedProceduralFallback: v.usedProceduralFallback,
        });
      } else {
        v.active = false;
        v.culledByTopK = v.score > 0;
      }
    }

    lastActiveCount = activeVoices.length;
    lastCulledCount = culledCount;
    return { activeVoices, culledCount };
  }

  /**
   * ±100m 大世界原点漂移同步：监听者与全部声源同步平移，相对声场严格 0.000000m 误差。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (disposed) return;
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShift = [originShift[0] + sx, originShift[1] + sy, originShift[2] + sz];

    listener.x += sx;
    listener.y += sy;
    listener.z += sz;

    for (const v of voices.values()) {
      v.x += sx;
      v.y += sy;
      v.z += sz;
    }
  }

  function getVoiceState(voiceId) {
    const v = voices.get(String(voiceId));
    return v ? { ...v } : null;
  }

  function getDiagnostics() {
    const ctx = syncSharedAudioContext();
    return {
      backendMode,
      maxActiveVoices: voiceCap,
      registeredVoices: voices.size,
      activeVoices: lastActiveCount,
      culledByTopK: lastCulledCount,
      proceduralFallbackTriggers,
      listenerPos: [listener.x, listener.y, listener.z],
      originShift: [...originShift],
      hasAudioContext: Boolean(ctx),
      sharedExternalAudioContext: Boolean(ctx && !ownsAudioContext),
      ownsAudioContext,
      linkedAudioMixer: Boolean(linkedMixer),
      unlock: unlockCoordinator.getStats(),
      voicePool: voicePool.getStats(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    unlockCoordinator.dispose();
    voicePool.dispose();
    voices.clear();
    if (ownsAudioContext && webAudioCtx && typeof webAudioCtx.close === 'function') {
      try {
        webAudioCtx.close();
      } catch {
        // 无头/挂起上下文关闭异常静默吞并
      }
    }
    webAudioCtx = null;
    linkedMixer = null;
    ownsAudioContext = false;
  }

  return {
    setListenerPose,
    playSpatialVoice,
    updateVoiceTransform,
    stopVoice,
    update,
    applyOriginShift,
    attachAudioMixer,
    attachGestureUnlock: unlockCoordinator.attachGestureUnlock,
    whenAudioUnlocked: unlockCoordinator.whenUnlocked,
    tryUnlockAudio: unlockCoordinator.tryUnlockNow,
    setCategoryVoiceCap: voicePool.setCategoryCap,
    crossfadeBus: voicePool.startBusCrossfade,
    getBusFadeGain: voicePool.getBusFadeGain,
    getVoicePoolStats: () => ({ unlock: unlockCoordinator.getStats(), voicePool: voicePool.getStats() }),
    getAudioContext,
    getOutputNode,
    isSharingExternalAudioContext,
    getVoiceState,
    getDiagnostics,
    dispose,
  };
}
