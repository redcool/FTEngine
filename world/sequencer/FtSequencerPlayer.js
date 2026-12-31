// FtSequencerPlayer.js — Unity Timeline / UE Sequencer 商业级多轨导演播放器（精确幂等 Scrubbing + 0 漏发事件 · <= 300L）。
// 职责：
//   1. 提供 play / pause / stop / seek / stepFrame / setPlaybackRate / setLoop / jumpToSkipPoint 与轨道静音/锁定；
//   2. 任意正向、倍速、循环回绕与反拖 Scrubbing 严格委托无状态求值器精确重建 5 轨状态，彻底杜绝状态漂移；
//   3. 事件轨采用精确半开区间穿越求解（含 t=0 起点与跨多圈循环回绕），保障 0 漏发、0 重复；
//   4. 输出只读 getSequencerDebugSnapshot() 供编辑器底部 Timeline 面板零耦合渲染。

import { clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';
import {
  FT_SEQUENCER_SNAPSHOT_SCHEMA,
  FT_SEQUENCER_TRACK_TYPES,
  normalizeFtSequenceAsset,
} from './FtSequencerSchema.js';
import {
  evaluateCatmullRomScalar,
  evaluateFtSequenceAtTime,
  evaluateHermiteScalar,
  evaluateKeyframeTrackAtTime,
} from './FtSequencerTrackEvaluators.js';

export { evaluateCatmullRomScalar, evaluateHermiteScalar, evaluateKeyframeTrackAtTime, evaluateFtSequenceAtTime };

export const FT_SEQUENCER_PLAY_STATES = Object.freeze({
  STOPPED: 'stopped',
  PLAYING: 'playing',
  PAUSED: 'paused',
});

/** 创建商业级多轨导演播放器。 */
export function createFtSequencerPlayer(rawSequenceAsset, options = {}) {
  const sequence = normalizeFtSequenceAsset(rawSequenceAsset);
  const mutedTrackIds = new Set(sequence.tracks.filter((t) => t.muted).map((t) => t.id));
  const lockedTrackIds = new Set(sequence.tracks.filter((t) => t.locked).map((t) => t.id));

  let playState = FT_SEQUENCER_PLAY_STATES.STOPPED;
  let currentTimeSec = 0;
  let playbackRate = clampScalar(sanitizeFinite(options.playbackRate, 1.0), 0.05, 8.0);
  let loop = options.loop !== undefined ? Boolean(options.loop) : sequence.loop;
  let loopCount = 0;
  let hasFiredStartWindow = false;
  let totalUpdates = 0, totalSeeks = 0, totalEventsFired = 0;
  let disposed = false;

  const recentTriggeredEvents = [];
  const maxRecentEvents = Math.max(8, Math.trunc(sanitizeFinite(options.maxRecentEvents, 32)));
  const eventSubscribers = new Set();
  if (typeof options.onEvent === 'function') eventSubscribers.add(options.onEvent);

  const evaluateAt = (timeSec) => evaluateFtSequenceAtTime(sequence, timeSec, mutedTrackIds);
  let lastEvaluated = evaluateAt(0);

  function collectAndFireEvents(fromSec, toSec, includeStart, firedOut) {
    const lo = Math.min(fromSec, toSec), hi = Math.max(fromSec, toSec);
    for (let i = 0; i < sequence.tracks.length; i += 1) {
      const tr = sequence.tracks[i];
      if (tr.type !== FT_SEQUENCER_TRACK_TYPES.EVENT || mutedTrackIds.has(tr.id)) continue;
      for (let e = 0; e < tr.events.length; e += 1) {
        const ev = tr.events[e];
        const hit = includeStart ? (ev.timeSec >= lo && ev.timeSec <= hi) : (ev.timeSec > lo && ev.timeSec <= hi);
        if (!hit) continue;
        const record = { trackId: tr.id, id: ev.id, kind: ev.kind, name: ev.name, timeSec: ev.timeSec, endSec: ev.endSec, payload: ev.payload, loopCount };
        firedOut.push(record);
        recentTriggeredEvents.unshift(record);
        if (recentTriggeredEvents.length > maxRecentEvents) recentTriggeredEvents.length = maxRecentEvents;
        totalEventsFired += 1;
        for (const fn of eventSubscribers) fn(record);
      }
    }
  }

  function dispatchEvaluationHooks(state) {
    if (typeof options.onCameraUpdate === 'function' && state.camera) options.onCameraUpdate(state.camera);
    if (typeof options.onAnimationUpdate === 'function') options.onAnimationUpdate(state.animations);
    if (typeof options.onAudioUpdate === 'function') options.onAudioUpdate(state.audio);
    if (typeof options.onPropertyUpdate === 'function') options.onPropertyUpdate(state.properties);
  }

  function play() { if (!disposed) playState = FT_SEQUENCER_PLAY_STATES.PLAYING; return playState; }
  function pause() { if (!disposed && playState === FT_SEQUENCER_PLAY_STATES.PLAYING) playState = FT_SEQUENCER_PLAY_STATES.PAUSED; return playState; }

  function stop() {
    if (disposed) return lastEvaluated;
    playState = FT_SEQUENCER_PLAY_STATES.STOPPED;
    currentTimeSec = 0;
    loopCount = 0;
    hasFiredStartWindow = false;
    lastEvaluated = evaluateAt(0);
    dispatchEvaluationHooks(lastEvaluated);
    return lastEvaluated;
  }

  /** 精确幂等 Scrubbing 定位：正向/反拖任意次数严格产生逐字段一致的 5 轨状态。 */
  function seek(targetTimeSec, { fireEvents = false } = {}) {
    if (disposed) return { state: lastEvaluated, firedEvents: [] };
    const prev = currentTimeSec;
    const clamped = clampScalar(sanitizeFinite(targetTimeSec, 0), 0, sequence.durationSec);
    const firedEvents = [];
    if (fireEvents && clamped !== prev) collectAndFireEvents(prev, clamped, prev === 0 && !hasFiredStartWindow, firedEvents);
    currentTimeSec = clamped;
    hasFiredStartWindow = clamped > 0;
    totalSeeks += 1;
    lastEvaluated = evaluateAt(currentTimeSec);
    dispatchEvaluationHooks(lastEvaluated);
    return { state: lastEvaluated, firedEvents };
  }

  function update(deltaSeconds = 1 / 60) {
    if (disposed || playState !== FT_SEQUENCER_PLAY_STATES.PLAYING) return { state: lastEvaluated, firedEvents: [], completed: false };
    const dt = Math.max(0, sanitizeFinite(deltaSeconds, 0)) * playbackRate;
    totalUpdates += 1;
    const firedEvents = [];
    let completed = false;
    const prev = currentTimeSec;
    const rawNext = prev + dt;
    const dur = sequence.durationSec;

    if (rawNext <= dur) {
      collectAndFireEvents(prev, rawNext, !hasFiredStartWindow && prev === 0, firedEvents);
      hasFiredStartWindow = true;
      currentTimeSec = rawNext;
      if (!loop && currentTimeSec >= dur) { playState = FT_SEQUENCER_PLAY_STATES.STOPPED; completed = true; }
    } else if (loop) {
      collectAndFireEvents(prev, dur, !hasFiredStartWindow && prev === 0, firedEvents);
      hasFiredStartWindow = true;
      let remainder = rawNext - dur;
      loopCount += 1;
      // 单帧大步长跨越多整圈时逐圈发射，杜绝循环事件漏发
      while (remainder > dur) {
        collectAndFireEvents(0, dur, true, firedEvents);
        remainder -= dur;
        loopCount += 1;
      }
      collectAndFireEvents(0, remainder, true, firedEvents);
      currentTimeSec = remainder;
    } else {
      collectAndFireEvents(prev, dur, !hasFiredStartWindow && prev === 0, firedEvents);
      hasFiredStartWindow = true;
      currentTimeSec = dur;
      playState = FT_SEQUENCER_PLAY_STATES.STOPPED;
      completed = true;
    }

    lastEvaluated = evaluateAt(currentTimeSec);
    dispatchEvaluationHooks(lastEvaluated);
    if (completed && typeof options.onComplete === 'function') options.onComplete({ sequenceId: sequence.id, durationSec: dur });
    return { state: lastEvaluated, firedEvents, completed };
  }

  function stepFrame(frames = 1) {
    const stepSec = sanitizeFinite(frames, 1) / sequence.frameRate;
    if (playState === FT_SEQUENCER_PLAY_STATES.PLAYING) return update(Math.max(0, stepSec) / playbackRate);
    return seek(currentTimeSec + stepSec, { fireEvents: true });
  }

  function jumpToSkipPoint(nameOrIndex = 0) {
    const skipEvents = [];
    for (const tr of sequence.tracks) {
      if (tr.type !== FT_SEQUENCER_TRACK_TYPES.EVENT || mutedTrackIds.has(tr.id)) continue;
      for (const ev of tr.events) if (ev.kind === 'skip_point') skipEvents.push(ev);
    }
    skipEvents.sort((a, b) => a.timeSec - b.timeSec);
    const hit = typeof nameOrIndex === 'string'
      ? skipEvents.find((e) => e.name === nameOrIndex || e.id === nameOrIndex)
      : skipEvents[Math.max(0, Math.trunc(sanitizeFinite(nameOrIndex, 0)))];
    return hit ? seek(hit.timeSec, { fireEvents: false }) : null;
  }

  function getSequencerDebugSnapshot() {
    return {
      schemaVersion: FT_SEQUENCER_SNAPSHOT_SCHEMA,
      sequenceId: sequence.id,
      sequenceName: sequence.name,
      playState,
      currentTimeSec: Number(currentTimeSec.toFixed(4)),
      durationSec: sequence.durationSec,
      normalizedProgress: Number((currentTimeSec / sequence.durationSec).toFixed(4)),
      frameRate: sequence.frameRate,
      currentFrame: Math.round(currentTimeSec * sequence.frameRate),
      totalFrames: Math.round(sequence.durationSec * sequence.frameRate),
      playbackRate,
      loop,
      loopCount,
      tracks: sequence.tracks.map((tr) => ({
        id: tr.id, type: tr.type, name: tr.name, targetId: tr.targetId, propertyPath: tr.propertyPath,
        muted: mutedTrackIds.has(tr.id), locked: lockedTrackIds.has(tr.id),
        clipCount: tr.clips.length, keyframeCount: tr.keyframes.length, eventCount: tr.events.length,
        clips: tr.clips.map((c) => ({ id: c.id, name: c.name, startSec: c.startSec, endSec: c.endSec })),
        keyframes: tr.keyframes.map((k) => ({ id: k.id, timeSec: k.timeSec, interpolation: k.interpolation })),
        events: tr.events.map((e) => ({ id: e.id, kind: e.kind, name: e.name, timeSec: e.timeSec, endSec: e.endSec })),
      })),
      evaluated: lastEvaluated,
      recentTriggeredEvents: recentTriggeredEvents.slice(),
      stats: { totalUpdates, totalSeeks, totalEventsFired, disposed },
    };
  }

  return {
    play, pause, stop, seek, update, stepFrame, evaluateAt, jumpToSkipPoint,
    setPlaybackRate: (r) => { playbackRate = clampScalar(sanitizeFinite(r, 1), 0.05, 8.0); return playbackRate; },
    setLoop: (flag) => { loop = Boolean(flag); return loop; },
    setTrackMuted: (id, muted) => { if (muted) mutedTrackIds.add(String(id)); else mutedTrackIds.delete(String(id)); lastEvaluated = evaluateAt(currentTimeSec); },
    setTrackLocked: (id, locked) => { if (locked) lockedTrackIds.add(String(id)); else lockedTrackIds.delete(String(id)); },
    subscribeEvents: (fn) => { if (typeof fn === 'function') eventSubscribers.add(fn); return () => eventSubscribers.delete(fn); },
    getPlayState: () => playState,
    getCurrentTimeSec: () => currentTimeSec,
    getEvaluatedState: () => lastEvaluated,
    getSequencerDebugSnapshot,
    dispose() { disposed = true; playState = FT_SEQUENCER_PLAY_STATES.STOPPED; eventSubscribers.clear(); recentTriggeredEvents.length = 0; },
  };
}
