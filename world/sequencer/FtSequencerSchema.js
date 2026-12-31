// FtSequencerSchema.js — Unity Timeline / UE Sequencer 多轨资产契约与 JSON 确定性校验往返（<= 180L）。

import { sanitizeFinite } from '../../core/NumericGuards.js';

export const FT_SEQUENCER_SCHEMA_VERSION = 'ft.sequencer.sequence/v1';
export const FT_SEQUENCER_SNAPSHOT_SCHEMA = 'ft.sequencer.debug-snapshot/v1';

export const FT_SEQUENCER_TRACK_TYPES = Object.freeze({
  CAMERA: 'camera', ANIMATION: 'animation', AUDIO: 'audio', PROPERTY: 'property', EVENT: 'event',
});

export const FT_SEQUENCER_INTERPOLATIONS = Object.freeze({
  STEP: 'step', LINEAR: 'linear', SMOOTHSTEP: 'smoothstep', HERMITE: 'hermite', CATMULL_ROM: 'catmull_rom',
});

const VALID_TRACK_TYPES = new Set(Object.values(FT_SEQUENCER_TRACK_TYPES));
const VALID_INTERP_SET = new Set(Object.values(FT_SEQUENCER_INTERPOLATIONS));

const deepCloneSafe = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const normalizeInterpolation = (raw, fb = FT_SEQUENCER_INTERPOLATIONS.LINEAR) => {
  const key = String(raw || '').trim().toLowerCase();
  return VALID_INTERP_SET.has(key) ? key : fb;
};
const sanitizeNumOrVec = (v) => (Array.isArray(v) ? v.map((n) => sanitizeFinite(n, 0)) : sanitizeFinite(v, 0));

function normalizeKeyframe(kf, index) {
  const out = {
    timeSec: Math.max(0, sanitizeFinite(kf?.timeSec, 0)),
    interpolation: normalizeInterpolation(kf?.interpolation, FT_SEQUENCER_INTERPOLATIONS.LINEAR),
  };
  if (kf && kf.value !== undefined) out.value = sanitizeNumOrVec(kf.value);
  if (Array.isArray(kf?.position)) out.position = [sanitizeFinite(kf.position[0], 0), sanitizeFinite(kf.position[1], 0), sanitizeFinite(kf.position[2], 0)];
  if (Array.isArray(kf?.target)) out.target = [sanitizeFinite(kf.target[0], 0), sanitizeFinite(kf.target[1], 0), sanitizeFinite(kf.target[2], 0)];
  if (kf?.fov !== undefined) out.fov = Math.max(10, Math.min(140, sanitizeFinite(kf.fov, 55)));
  if (kf?.rollRad !== undefined) out.rollRad = sanitizeFinite(kf.rollRad, 0);
  if (kf?.inTangent !== undefined) out.inTangent = sanitizeNumOrVec(kf.inTangent);
  if (kf?.outTangent !== undefined) out.outTangent = sanitizeNumOrVec(kf.outTangent);
  out.id = kf?.id ? String(kf.id) : `kf_${index ?? 0}`;
  return out;
}

function normalizeClip(clip, trackType, index) {
  const startSec = Math.max(0, sanitizeFinite(clip?.startSec, 0));
  const endSec = Math.max(startSec, sanitizeFinite(clip?.endSec, startSec + 1));
  const maxBlend = Math.max(0, endSec - startSec);
  const payload = clip?.payload && typeof clip.payload === 'object' ? deepCloneSafe(clip.payload) : {};
  if (trackType === FT_SEQUENCER_TRACK_TYPES.CAMERA && Array.isArray(payload.keyframes)) {
    payload.keyframes = payload.keyframes.map((k, idx) => normalizeKeyframe(k, idx)).sort((a, b) => a.timeSec - b.timeSec);
  }
  if (trackType === FT_SEQUENCER_TRACK_TYPES.AUDIO && Array.isArray(payload.envelope)) {
    payload.envelope = payload.envelope.map((k, idx) => normalizeKeyframe(k, idx)).sort((a, b) => a.timeSec - b.timeSec);
  }
  return {
    id: String(clip?.id || `clip_${trackType}_${index}`),
    name: String(clip?.name || clip?.id || `Clip ${index + 1}`),
    startSec, endSec,
    blendInSec: Math.max(0, Math.min(maxBlend, sanitizeFinite(clip?.blendInSec, 0))),
    blendOutSec: Math.max(0, Math.min(maxBlend, sanitizeFinite(clip?.blendOutSec, 0))),
    payload,
  };
}

function normalizeEvent(ev, index) {
  const timeSec = Math.max(0, sanitizeFinite(ev?.timeSec, 0));
  const hasEnd = ev?.endSec !== undefined && ev?.endSec !== null && Number.isFinite(Number(ev.endSec));
  return {
    id: String(ev?.id || `evt_${index}`),
    timeSec,
    endSec: hasEnd ? Math.max(timeSec, Number(ev.endSec)) : null,
    kind: String(ev?.kind || 'custom').trim().toLowerCase(),
    name: String(ev?.name || ev?.id || `Event ${index + 1}`),
    payload: ev?.payload && typeof ev.payload === 'object' ? deepCloneSafe(ev.payload) : {},
  };
}

/** 严格校验多轨时间轴资产结构，确保轨道类型、时间范围与关键帧完全合法。 */
export function validateFtSequenceAsset(rawAsset) {
  const errors = [];
  if (!rawAsset || typeof rawAsset !== 'object') return { valid: false, errors: ['时间轴资产必须为非空对象'] };
  if (rawAsset.schemaVersion !== undefined && rawAsset.schemaVersion !== FT_SEQUENCER_SCHEMA_VERSION) {
    errors.push(`不支持的 schemaVersion: ${String(rawAsset.schemaVersion)}`);
  }
  if (rawAsset.durationSec !== undefined && (!Number.isFinite(Number(rawAsset.durationSec)) || Number(rawAsset.durationSec) <= 0)) {
    errors.push(`durationSec 必须为正有限数: ${String(rawAsset.durationSec)}`);
  }
  if (!Array.isArray(rawAsset.tracks)) { errors.push('tracks 必须为数组'); return { valid: false, errors }; }

  const seenTrackIds = new Set();
  for (let i = 0; i < rawAsset.tracks.length; i += 1) {
    const tr = rawAsset.tracks[i];
    if (!tr || typeof tr !== 'object') { errors.push(`tracks[${i}] 必须为对象`); continue; }
    const type = String(tr.type || '').trim().toLowerCase();
    if (!VALID_TRACK_TYPES.has(type)) errors.push(`tracks[${i}] 不支持的轨道类型: ${String(tr.type)}`);
    const trId = String(tr.id || `track_${i}`);
    if (seenTrackIds.has(trId)) errors.push(`存在重复轨道 id: ${trId}`);
    seenTrackIds.add(trId);
    if (Array.isArray(tr.clips)) {
      for (let c = 0; c < tr.clips.length; c += 1) {
        const s = Number(tr.clips[c]?.startSec), e = Number(tr.clips[c]?.endSec);
        if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e < s) errors.push(`tracks[${i}].clips[${c}] 时间区间非法`);
      }
    }
    if (Array.isArray(tr.keyframes)) {
      for (let k = 0; k < tr.keyframes.length; k += 1) {
        const t = Number(tr.keyframes[k]?.timeSec);
        if (!Number.isFinite(t) || t < 0) errors.push(`tracks[${i}].keyframes[${k}].timeSec 非法`);
      }
    }
    if (Array.isArray(tr.events)) {
      for (let eIdx = 0; eIdx < tr.events.length; eIdx += 1) {
        const t = Number(tr.events[eIdx]?.timeSec);
        if (!Number.isFinite(t) || t < 0) errors.push(`tracks[${i}].events[${eIdx}].timeSec 非法`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/** 规范化多轨时间轴资产：补齐默认值并按时间升序排列所有 Clip / Keyframe / Event。 */
export function normalizeFtSequenceAsset(rawAsset) {
  const validation = validateFtSequenceAsset(rawAsset);
  if (!validation.valid) throw new Error(`时间轴资产校验失败: ${validation.errors.join('; ')}`);

  let inferredMaxSec = 0;
  const tracks = rawAsset.tracks.map((tr, idx) => {
    const type = String(tr.type).trim().toLowerCase();
    const clips = Array.isArray(tr.clips) ? tr.clips.map((c, ci) => normalizeClip(c, type, ci)).sort((a, b) => a.startSec - b.startSec) : [];
    const keyframes = Array.isArray(tr.keyframes) ? tr.keyframes.map((k, ki) => normalizeKeyframe(k, ki)).sort((a, b) => a.timeSec - b.timeSec) : [];
    const events = Array.isArray(tr.events) ? tr.events.map((e, ei) => normalizeEvent(e, ei)).sort((a, b) => a.timeSec - b.timeSec) : [];
    for (const c of clips) if (c.endSec > inferredMaxSec) inferredMaxSec = c.endSec;
    for (const k of keyframes) if (k.timeSec > inferredMaxSec) inferredMaxSec = k.timeSec;
    for (const e of events) if ((e.endSec ?? e.timeSec) > inferredMaxSec) inferredMaxSec = e.endSec ?? e.timeSec;
    return {
      id: String(tr.id || `track_${type}_${idx}`),
      type,
      name: String(tr.name || tr.id || `${type}_${idx}`),
      targetId: tr.targetId != null ? String(tr.targetId) : null,
      propertyPath: tr.propertyPath != null ? String(tr.propertyPath) : null,
      muted: Boolean(tr.muted),
      locked: Boolean(tr.locked),
      clips, keyframes, events,
    };
  });

  const durationSec = rawAsset.durationSec !== undefined ? Math.max(0.001, Number(rawAsset.durationSec)) : Math.max(0.1, inferredMaxSec);
  return {
    schemaVersion: FT_SEQUENCER_SCHEMA_VERSION,
    id: String(rawAsset.id || 'sequence_default'),
    name: String(rawAsset.name || rawAsset.id || 'Untitled Sequence'),
    durationSec,
    frameRate: Math.max(1, Math.min(240, Math.round(sanitizeFinite(rawAsset.frameRate, 60)))),
    loop: Boolean(rawAsset.loop),
    tracks,
  };
}

export const createFtSequenceAsset = (spec = {}) => normalizeFtSequenceAsset({ schemaVersion: FT_SEQUENCER_SCHEMA_VERSION, tracks: [], ...spec });
export const serializeFtSequenceAsset = (asset) => JSON.stringify(normalizeFtSequenceAsset(asset));
export const deserializeFtSequenceAsset = (jsonOrObject) => normalizeFtSequenceAsset(typeof jsonOrObject === 'string' ? JSON.parse(jsonOrObject) : jsonOrObject);
