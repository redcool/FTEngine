// FtAudioPerceptionBridge.js — 音频 3D 声源与遮挡衰减 → AI 听觉分层警戒桥接（严守 L2 零兄弟静态导入 · DI 注入 · <=240L · 决策 #173）。

import { clampScalar, sanitizeFinite } from '../core/NumericGuards.js';
import { createPhysicsQueryContract } from '../core/IPhysicsQueryContract.js';
import { AI_PERCEPTION_STATES, AI_SOUND_CATEGORIES } from './AiPerceptionSystem.js';

export const FT_AI_ALERT_LEVELS = Object.freeze({ UNAWARE: 'Unaware', SUSPICIOUS: 'Suspicious', ALERTED: 'Alerted' });

export const FT_AUDIO_EVENT_PROFILES = Object.freeze({
  footstep:  Object.freeze({ loudnessDb: 54, baseRadiusMeters: 12, alertWeight: 0.65, perceptionCategory: AI_SOUND_CATEGORIES.FOOTSTEP }),
  gunshot:   Object.freeze({ loudnessDb: 96, baseRadiusMeters: 44, alertWeight: 1.0,  perceptionCategory: AI_SOUND_CATEGORIES.GUNSHOT }),
  explosion: Object.freeze({ loudnessDb: 112, baseRadiusMeters: 68, alertWeight: 1.35, perceptionCategory: AI_SOUND_CATEGORIES.GRENADE }),
  alarm:     Object.freeze({ loudnessDb: 88, baseRadiusMeters: 38, alertWeight: 0.92, perceptionCategory: AI_SOUND_CATEGORIES.GUNSHOT }),
  ricochet:  Object.freeze({ loudnessDb: 84, baseRadiusMeters: 30, alertWeight: 0.85, perceptionCategory: AI_SOUND_CATEGORIES.RICOCHET_ZERO_DMG }),
});

const NOISE_FLOOR_DB = 38.0;
const ALERT_DYNAMIC_RANGE_DB = 36.0;
const FULL_WALL_OCCLUSION_LOSS_DB = 26.0;
const REF_DISTANCE_METERS = 2.0;
const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

function readPos3(raw, fallback = [0, 0, 0]) {
  if (!raw) return [fallback[0], fallback[1], fallback[2]];
  if (Array.isArray(raw) || ArrayBuffer.isView(raw)) {
    return [sanitizeFinite(raw[0], fallback[0]), sanitizeFinite(raw[1], fallback[1]), sanitizeFinite(raw[2], fallback[2])];
  }
  return [sanitizeFinite(raw.x, fallback[0]), sanitizeFinite(raw.y, fallback[1]), sanitizeFinite(raw.z, fallback[2])];
}

/**
 * 基于声源响度 (dB)、距离平方衰减与墙体遮挡系数 (occlusionFactor ∈ [0,1]) 计算 AI 听觉有效刺激强度。
 */
export function computePerceivedAudioStimulus({
  sourcePosition = [0, 0, 0], listenerPosition = [0, 0, 0],
  loudnessDb = 85, baseRadiusMeters = 36, hearingRangeMeters = 45,
  occlusionFactor = 0, hearingSensitivity = 1.0, alertWeight = 1.0,
} = {}) {
  const source = readPos3(sourcePosition), listener = readPos3(listenerPosition);
  const dist = Math.hypot(source[0] - listener[0], source[1] - listener[1], source[2] - listener[2]);
  const maxRange = Math.max(0.5, Math.min(sanitizeFinite(baseRadiusMeters, 36), sanitizeFinite(hearingRangeMeters, 45)));
  const occ = clampScalar(sanitizeFinite(occlusionFactor, 0), 0, 1);
  if (dist > maxRange) return { audible: false, distance: dist, occlusionFactor: occ, perceivedDb: 0, awarenessGain: 0 };

  const distLossDb = 20 * Math.log10(Math.max(REF_DISTANCE_METERS, dist) / REF_DISTANCE_METERS);
  const perceivedDb = sanitizeFinite(loudnessDb, 85) - distLossDb - occ * FULL_WALL_OCCLUSION_LOSS_DB;
  const rangeTaper = clampScalar(1.0 - (dist / maxRange) * 0.25, 0.2, 1.0);
  const rawGain = (perceivedDb - NOISE_FLOOR_DB) / ALERT_DYNAMIC_RANGE_DB;
  const awarenessGain = rawGain > 0
    ? clampScalar(rawGain * rangeTaper * clampScalar(sanitizeFinite(hearingSensitivity, 1), 0.1, 3.0) * clampScalar(sanitizeFinite(alertWeight, 1), 0.1, 2.5), 0, 1.5)
    : 0;
  return {
    audible: awarenessGain > 0.01, distance: Number(dist.toFixed(3)), occlusionFactor: Number(occ.toFixed(3)),
    perceivedDb: Number(perceivedDb.toFixed(2)), awarenessGain: Number(awarenessGain.toFixed(4)),
  };
}

function resolveAlertLevel(awareness, suspiciousThreshold, alertThreshold) {
  if (awareness >= alertThreshold) return FT_AI_ALERT_LEVELS.ALERTED;
  if (awareness >= suspiciousThreshold) return FT_AI_ALERT_LEVELS.SUSPICIOUS;
  return FT_AI_ALERT_LEVELS.UNAWARE;
}

function toCanonicalState(alertLevel) {
  if (alertLevel === FT_AI_ALERT_LEVELS.ALERTED) return AI_PERCEPTION_STATES.ALERT;
  if (alertLevel === FT_AI_ALERT_LEVELS.SUSPICIOUS) return AI_PERCEPTION_STATES.SUSPICIOUS;
  return AI_PERCEPTION_STATES.UNAWARE;
}

/**
 * 创建音频 3D 声源与遮挡衰减 → AI 听觉感知桥接器（零 L2 兄弟静态导入，DI 兼容 FtAudioOcclusionSolver / AiPerceptionSystem）。
 */
export function createFtAudioPerceptionBridge({
  perceptionSystem = null,
  physicsQuery = null,
  occlusionSolver = null,
  resolveOcclusion = null,
  suspiciousThreshold = 0.35,
  alertThreshold = 0.85,
  awarenessDecayPerSec = 0.18,
  maxRecentPulses = 32,
  pulseTtlSec = 4.0,
} = {}) {
  const phys = physicsQuery ? createPhysicsQueryContract(physicsQuery) : null;
  const susTh = clampScalar(sanitizeFinite(suspiciousThreshold, 0.35), 0.05, 0.9);
  const alrtTh = clampScalar(sanitizeFinite(alertThreshold, 0.85), susTh + 0.05, 1.0);
  const decayRate = Math.max(0, sanitizeFinite(awarenessDecayPerSec, 0.18));
  const maxPulses = Math.max(4, Math.trunc(sanitizeFinite(maxRecentPulses, 32)));
  const ttlSec = Math.max(0.25, sanitizeFinite(pulseTtlSec, 4.0));

  const listeners = new Map();
  const recentPulses = [];
  let pulseSeq = 1, totalEventsProcessed = 0, disposed = false;

  function registerListener({ id, position = [0, 0, 0], hearingRangeMeters = 45, hearingSensitivity = 1.0 } = {}) {
    if (disposed) return null;
    const key = String(id || `listener_${listeners.size + 1}`), pos = readPos3(position);
    const rec = {
      id: key, x: pos[0], y: pos[1], z: pos[2],
      hearingRangeMeters: Math.max(1, sanitizeFinite(hearingRangeMeters, 45)),
      hearingSensitivity: clampScalar(sanitizeFinite(hearingSensitivity, 1.0), 0.1, 3.0),
      awareness: 0, alertLevel: FT_AI_ALERT_LEVELS.UNAWARE, canonicalState: AI_PERCEPTION_STATES.UNAWARE,
      lastHeardPosition: null, lastHeardCategory: null, lastPerceivedDb: 0, lastOcclusionFactor: 0,
    };
    listeners.set(key, rec);
    return rec;
  }

  function unregisterListener(id) { return listeners.delete(String(id)); }

  function updateListenerPosition(id, position) {
    const rec = listeners.get(String(id));
    if (!rec) return false;
    const pos = readPos3(position, [rec.x, rec.y, rec.z]);
    rec.x = pos[0]; rec.y = pos[1]; rec.z = pos[2];
    return true;
  }

  function queryOcclusionFactor(listenerId, listenerPos, sourcePos, event) {
    if (event && event.occlusionFactor !== null && event.occlusionFactor !== undefined && Number.isFinite(Number(event.occlusionFactor))) {
      return clampScalar(Number(event.occlusionFactor), 0, 1);
    }
    if (typeof resolveOcclusion === 'function') {
      const val = resolveOcclusion(listenerPos, sourcePos, event);
      if (val !== null && val !== undefined && Number.isFinite(Number(val))) return clampScalar(Number(val), 0, 1);
    }
    if (occlusionSolver && typeof occlusionSolver.evaluateSource === 'function') {
      // 按 (listenerId, sourceId) 独立键求解并读取即时 targetOcclusion，避免多听者共享平滑状态互相串扰
      const probeKey = `${listenerId}::${event?.sourceId || 'probe'}`;
      const res = occlusionSolver.evaluateSource(probeKey, listenerPos, sourcePos, 1.0);
      const rawOcc = res?.targetOcclusion ?? res?.occlusion;
      if (rawOcc !== null && rawOcc !== undefined && Number.isFinite(Number(rawOcc))) return clampScalar(Number(rawOcc), 0, 1);
    }
    if (phys) return phys.hasLineOfSight(listenerPos, sourcePos) ? 0 : 1.0;
    return 0;
  }

  /** 广播 3D 音频事件，自动结合距离衰减与遮挡系数驱动范围内智能体分层警戒并同步至 AiPerceptionSystem。 */
  function emitAudioEvent({
    sourceId = null, category = 'gunshot', position = [0, 0, 0],
    loudnessDb = null, radiusMeters = null, occlusionFactor = null, alertWeight = null,
  } = {}) {
    if (disposed) return null;
    const catKey = String(category || 'gunshot').toLowerCase();
    const profile = FT_AUDIO_EVENT_PROFILES[catKey] || FT_AUDIO_EVENT_PROFILES.gunshot;
    const srcPos = readPos3(position);
    const effDb = loudnessDb != null && Number.isFinite(Number(loudnessDb)) ? Number(loudnessDb) : profile.loudnessDb;
    const effRadius = radiusMeters != null && Number.isFinite(Number(radiusMeters)) ? Math.max(1, Number(radiusMeters)) : profile.baseRadiusMeters;
    const effWeight = alertWeight != null && Number.isFinite(Number(alertWeight)) ? Number(alertWeight) : profile.alertWeight;
    const pulseId = `audio_pulse_${pulseSeq++}`;

    let heardByCount = 0, sumOcclusion = 0, peakPerceivedDb = 0;
    const reactions = [];

    for (const rec of listeners.values()) {
      const lstPos = [rec.x, rec.y, rec.z];
      const occ = queryOcclusionFactor(rec.id, lstPos, srcPos, { sourceId: sourceId || pulseId, category: catKey, occlusionFactor });
      const stim = computePerceivedAudioStimulus({
        sourcePosition: srcPos, listenerPosition: lstPos, loudnessDb: effDb, baseRadiusMeters: effRadius,
        hearingRangeMeters: rec.hearingRangeMeters, occlusionFactor: occ, hearingSensitivity: rec.hearingSensitivity, alertWeight: effWeight,
      });
      if (!stim.audible) continue;
      heardByCount += 1; sumOcclusion += stim.occlusionFactor;
      if (stim.perceivedDb > peakPerceivedDb) peakPerceivedDb = stim.perceivedDb;
      rec.awareness = clampScalar(rec.awareness + stim.awarenessGain, 0, 1);
      rec.alertLevel = resolveAlertLevel(rec.awareness, susTh, alrtTh);
      rec.canonicalState = toCanonicalState(rec.alertLevel);
      rec.lastHeardPosition = [srcPos[0], srcPos[1], srcPos[2]];
      rec.lastHeardCategory = catKey; rec.lastPerceivedDb = stim.perceivedDb; rec.lastOcclusionFactor = stim.occlusionFactor;
      reactions.push({ listenerId: rec.id, alertLevel: rec.alertLevel, awareness: Number(rec.awareness.toFixed(4)), perceivedDb: stim.perceivedDb, occlusionFactor: stim.occlusionFactor });
    }

    if (perceptionSystem && typeof perceptionSystem.emitSoundEvent === 'function') {
      const avgOcc = heardByCount > 0 ? sumOcclusion / heardByCount : clampScalar(sanitizeFinite(occlusionFactor, 0), 0, 1);
      const effLoudness = clampScalar(((effDb - avgOcc * FULL_WALL_OCCLUSION_LOSS_DB) - NOISE_FLOOR_DB) / ALERT_DYNAMIC_RANGE_DB, 0.1, 2.5);
      perceptionSystem.emitSoundEvent({
        x: srcPos[0], y: srcPos[1], z: srcPos[2], radiusMeters: effRadius, loudness: effLoudness,
        category: profile.perceptionCategory, sourceId: sourceId || pulseId,
      });
    }

    const pulseRecord = {
      id: pulseId, sourceId: sourceId || pulseId, category: catKey,
      x: srcPos[0], y: srcPos[1], z: srcPos[2], loudnessDb: effDb, radiusMeters: effRadius, heardByCount,
      avgOcclusion: heardByCount > 0 ? Number((sumOcclusion / heardByCount).toFixed(3)) : clampScalar(sanitizeFinite(occlusionFactor, 0), 0, 1),
      peakPerceivedDb, ageSec: 0, timestampMs: nowMs(),
    };
    recentPulses.unshift(pulseRecord);
    if (recentPulses.length > maxPulses) recentPulses.length = maxPulses;
    totalEventsProcessed += 1;
    return { pulse: pulseRecord, reactions };
  }

  function stepDecay(dt = 1 / 60) {
    const safeDt = Math.max(0, Math.min(1.0, sanitizeFinite(dt, 1 / 60)));
    for (const rec of listeners.values()) {
      if (rec.awareness > 0) {
        rec.awareness = Math.max(0, rec.awareness - decayRate * safeDt);
        rec.alertLevel = resolveAlertLevel(rec.awareness, susTh, alrtTh);
        rec.canonicalState = toCanonicalState(rec.alertLevel);
      }
    }
    for (let index = recentPulses.length - 1; index >= 0; index -= 1) {
      recentPulses[index].ageSec = Number((recentPulses[index].ageSec + safeDt).toFixed(3));
      if (recentPulses[index].ageSec > ttlSec) recentPulses.splice(index, 1);
    }
  }

  function getAlertDistribution() {
    let unaware = 0, suspicious = 0, alerted = 0;
    for (const rec of listeners.values()) {
      if (rec.alertLevel === FT_AI_ALERT_LEVELS.ALERTED) alerted += 1;
      else if (rec.alertLevel === FT_AI_ALERT_LEVELS.SUSPICIOUS) suspicious += 1;
      else unaware += 1;
    }
    return { unaware, suspicious, alerted, searching: 0, total: listeners.size };
  }

  return {
    registerListener, unregisterListener, updateListenerPosition, emitAudioEvent, stepDecay,
    getListenerState: (id) => { const r = listeners.get(String(id)); return r ? { ...r, lastHeardPosition: r.lastHeardPosition ? [...r.lastHeardPosition] : null } : null; },
    getAlertDistribution,
    getRecentAudioPulses: (limit = maxPulses) => recentPulses.slice(0, Math.max(0, limit)).map((pulse) => ({ ...pulse })),
    getStats: () => ({ listenerCount: listeners.size, activePulseCount: recentPulses.length, totalEventsProcessed, alertDistribution: getAlertDistribution(), disposed }),
    dispose() { disposed = true; listeners.clear(); recentPulses.length = 0; },
  };
}
