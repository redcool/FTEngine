// FtSequencerTrackEvaluators.js — 多轨导演引擎纯数学曲线插值与 5 轨无状态求值器（<= 180L · 零副作用幂等）。

import { clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';
import { FT_SEQUENCER_INTERPOLATIONS, FT_SEQUENCER_TRACK_TYPES } from './FtSequencerSchema.js';

/** 标准三次 Catmull-Rom 样条标量求值：严格穿过 p1(t=0) 与 p2(t=1)。 */
export function evaluateCatmullRomScalar(p0, p1, p2, p3, t) {
  const u = clampScalar(sanitizeFinite(t, 0), 0, 1);
  const u2 = u * u, u3 = u2 * u;
  return 0.5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}

/** 标准三次 Hermite 样条标量求值（带切线斜率 m0/m1 与时间跨度 dt）。 */
export function evaluateHermiteScalar(v0, m0, v1, m1, dt, t) {
  const u = clampScalar(sanitizeFinite(t, 0), 0, 1);
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * v0 + (u3 - 2 * u2 + u) * dt * m0 + (-2 * u3 + 3 * u2) * v1 + (u3 - u2) * dt * m1;
}

function interpScalarSegment(kfs, idx, dt, u, readFn) {
  const k1 = kfs[idx], k2 = kfs[idx + 1];
  const v1 = readFn(k1), v2 = readFn(k2);
  const mode = k1.interpolation || FT_SEQUENCER_INTERPOLATIONS.LINEAR;
  if (mode === FT_SEQUENCER_INTERPOLATIONS.STEP) return v1;
  if (mode === FT_SEQUENCER_INTERPOLATIONS.SMOOTHSTEP) return v1 + (v2 - v1) * (u * u * (3 - 2 * u));
  if (mode === FT_SEQUENCER_INTERPOLATIONS.HERMITE) {
    const m0 = typeof k1.outTangent === 'number' ? k1.outTangent : (v2 - v1) / dt;
    const m1 = typeof k2.inTangent === 'number' ? k2.inTangent : (v2 - v1) / dt;
    return evaluateHermiteScalar(v1, m0, v2, m1, dt, u);
  }
  if (mode === FT_SEQUENCER_INTERPOLATIONS.CATMULL_ROM) {
    return evaluateCatmullRomScalar(readFn(kfs[Math.max(0, idx - 1)]), v1, v2, readFn(kfs[Math.min(kfs.length - 1, idx + 2)]), u);
  }
  return v1 + (v2 - v1) * u;
}

function findSegmentIndex(keyframes, timeSec) {
  let lo = 0, hi = keyframes.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (keyframes[mid].timeSec <= timeSec) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** 对标量或向量关键帧轨道按指定时刻做确定性插值求值（支持 step/linear/smoothstep/hermite/catmull_rom）。 */
export function evaluateKeyframeTrackAtTime(keyframes, timeSec, fieldKey = 'value') {
  if (!Array.isArray(keyframes) || keyframes.length === 0) return null;
  const t = sanitizeFinite(timeSec, 0);
  const first = keyframes[0], last = keyframes[keyframes.length - 1];
  if (keyframes.length === 1 || t <= first.timeSec) return Array.isArray(first[fieldKey]) ? first[fieldKey].slice() : first[fieldKey];
  if (t >= last.timeSec) return Array.isArray(last[fieldKey]) ? last[fieldKey].slice() : last[fieldKey];

  const idx = findSegmentIndex(keyframes, t);
  const k1 = keyframes[idx], k2 = keyframes[idx + 1];
  const dt = k2.timeSec - k1.timeSec;
  if (dt <= 1e-9) return Array.isArray(k2[fieldKey]) ? k2[fieldKey].slice() : k2[fieldKey];
  const u = clampScalar((t - k1.timeSec) / dt, 0, 1);

  if (Array.isArray(k1[fieldKey])) {
    const out = new Array(k1[fieldKey].length);
    for (let axis = 0; axis < out.length; axis += 1) {
      out[axis] = interpScalarSegment(keyframes, idx, dt, u, (kf) => sanitizeFinite(kf[fieldKey]?.[axis], 0));
    }
    return out;
  }
  return interpScalarSegment(keyframes, idx, dt, u, (kf) => sanitizeFinite(kf[fieldKey], 0));
}

function computeClipEnvelopeWeight(clip, timeSec) {
  let w = 1.0;
  if (clip.blendInSec > 1e-6) {
    const inT = clampScalar((timeSec - clip.startSec) / clip.blendInSec, 0, 1);
    w = Math.min(w, inT * inT * (3 - 2 * inT));
  }
  if (clip.blendOutSec > 1e-6) {
    const outT = clampScalar((clip.endSec - timeSec) / clip.blendOutSec, 0, 1);
    w = Math.min(w, outT * outT * (3 - 2 * outT));
  }
  return Number(clampScalar(w, 0, 1).toFixed(4));
}

const lerpVec3 = (a, b, alpha) => [a[0] + (b[0] - a[0]) * alpha, a[1] + (b[1] - a[1]) * alpha, a[2] + (b[2] - a[2]) * alpha];

function evaluateCameraClipPose(clip, timeSec) {
  const payload = clip.payload || {};
  const localTime = Math.max(0, timeSec - clip.startSec);
  const kfs = Array.isArray(payload.keyframes) ? payload.keyframes : [];
  const hasKfs = kfs.length > 0;
  return {
    cameraId: String(payload.cameraId || clip.id),
    clipId: clip.id,
    position: (hasKfs ? evaluateKeyframeTrackAtTime(kfs, localTime, 'position') : null) || (Array.isArray(payload.position) ? payload.position.slice() : [0, 2, 5]),
    target: (hasKfs ? evaluateKeyframeTrackAtTime(kfs, localTime, 'target') : null) || (Array.isArray(payload.target) ? payload.target.slice() : [0, 1, 0]),
    fov: hasKfs && kfs[0].fov !== undefined ? evaluateKeyframeTrackAtTime(kfs, localTime, 'fov') : sanitizeFinite(payload.fov, 55),
    rollRad: hasKfs && kfs[0].rollRad !== undefined ? evaluateKeyframeTrackAtTime(kfs, localTime, 'rollRad') : sanitizeFinite(payload.rollRad, 0),
    weight: computeClipEnvelopeWeight(clip, timeSec),
  };
}

/** 对整份 5 轨时间轴资产在给定时刻执行 100% 无状态确定性求值（保证来回 Scrubbing 严格幂等）。 */
export function evaluateFtSequenceAtTime(sequence, timeSec, mutedTrackIds = null) {
  const t = clampScalar(sanitizeFinite(timeSec, 0), 0, sequence.durationSec);
  const activeCameras = [], animations = [], audio = [], activeRangeEvents = [];
  const properties = {};

  for (let i = 0; i < sequence.tracks.length; i += 1) {
    const tr = sequence.tracks[i];
    if (mutedTrackIds && mutedTrackIds.has(tr.id)) continue;

    if (tr.type === FT_SEQUENCER_TRACK_TYPES.CAMERA) {
      for (const cl of tr.clips) {
        if (t >= cl.startSec && (t < cl.endSec || (t === sequence.durationSec && cl.endSec === sequence.durationSec))) {
          activeCameras.push(evaluateCameraClipPose(cl, t));
        }
      }
    } else if (tr.type === FT_SEQUENCER_TRACK_TYPES.ANIMATION) {
      for (const cl of tr.clips) {
        if (t < cl.startSec || t > cl.endSec) continue;
        const timeScale = sanitizeFinite(cl.payload?.timeScale, 1.0);
        const clipDur = Math.max(1e-4, sanitizeFinite(cl.payload?.clipDurationSec, cl.endSec - cl.startSec));
        const rawLocal = (t - cl.startSec) * timeScale;
        const localTimeSec = cl.payload?.loop ? ((rawLocal % clipDur) + clipDur) % clipDur : clampScalar(rawLocal, 0, clipDur);
        const envWeight = computeClipEnvelopeWeight(cl, t) * clampScalar(sanitizeFinite(cl.payload?.weight, 1.0), 0, 1);
        animations.push({
          trackId: tr.id, targetId: tr.targetId, clipId: cl.id, clipName: String(cl.payload?.clipName || cl.name),
          layer: String(cl.payload?.layer || 'base'), localTimeSec: Number(localTimeSec.toFixed(4)), weight: Number(envWeight.toFixed(4)),
        });
      }
    } else if (tr.type === FT_SEQUENCER_TRACK_TYPES.AUDIO) {
      for (const cl of tr.clips) {
        if (t < cl.startSec || t > cl.endSec) continue;
        const localTimeSec = Math.max(0, t - cl.startSec);
        const baseVol = clampScalar(sanitizeFinite(cl.payload?.volume, 1.0), 0, 2.0);
        const envVal = Array.isArray(cl.payload?.envelope) && cl.payload.envelope.length > 0
          ? clampScalar(sanitizeFinite(evaluateKeyframeTrackAtTime(cl.payload.envelope, localTimeSec, 'value'), 1), 0, 2) : 1.0;
        audio.push({
          trackId: tr.id, clipId: cl.id, cueId: String(cl.payload?.cueId || cl.name), bus: String(cl.payload?.bus || 'sfx'),
          localTimeSec: Number(localTimeSec.toFixed(4)),
          volume: Number((baseVol * envVal * computeClipEnvelopeWeight(cl, t)).toFixed(4)),
          pitch: clampScalar(sanitizeFinite(cl.payload?.pitch, 1.0), 0.25, 4.0),
        });
      }
    } else if (tr.type === FT_SEQUENCER_TRACK_TYPES.PROPERTY) {
      const val = evaluateKeyframeTrackAtTime(tr.keyframes, t, 'value');
      if (val !== null) {
        properties[tr.targetId && tr.propertyPath ? `${tr.targetId}.${tr.propertyPath}` : (tr.propertyPath || tr.id)] = val;
      }
    } else if (tr.type === FT_SEQUENCER_TRACK_TYPES.EVENT) {
      for (const ev of tr.events) {
        if (ev.endSec !== null && t >= ev.timeSec && t <= ev.endSec) {
          activeRangeEvents.push({ trackId: tr.id, id: ev.id, kind: ev.kind, name: ev.name, timeSec: ev.timeSec, endSec: ev.endSec, payload: ev.payload });
        }
      }
    }
  }

  // 多机位重叠区按后置镜头 blendIn 权重平滑插值过渡
  let camera = activeCameras.length === 1 ? activeCameras[0] : null;
  if (activeCameras.length > 1) {
    const fromCam = activeCameras[activeCameras.length - 2], toCam = activeCameras[activeCameras.length - 1];
    const alpha = clampScalar(toCam.weight, 0, 1);
    camera = {
      cameraId: alpha >= 0.5 ? toCam.cameraId : fromCam.cameraId,
      clipId: toCam.clipId, blendFromClipId: fromCam.clipId, blendAlpha: alpha,
      position: lerpVec3(fromCam.position, toCam.position, alpha), target: lerpVec3(fromCam.target, toCam.target, alpha),
      fov: fromCam.fov + (toCam.fov - fromCam.fov) * alpha, rollRad: fromCam.rollRad + (toCam.rollRad - fromCam.rollRad) * alpha, weight: 1.0,
    };
  }
  return { timeSec: Number(t.toFixed(6)), camera, animations, audio, properties, activeRangeEvents };
}
