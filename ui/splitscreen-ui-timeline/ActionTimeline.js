// ActionTimeline.js — 确定性动作判定窗与过场帧时间轴（直供魂系斩击/翻滚判定窗与序章分镜）。
// 职责：
//   1. 支持 startup / activeHitbox / recovery / cancelWindow / iFrame / vfxEvent / sfxEvent / cameraCue 轨道。
//   2. 支持倍速播放、精准顿帧（hitstop 期间严格冻结判定进度并在结束后无缝接续残余 dt）、暂停与无损回溯 seek。
//   3. 100% 纯逻辑确定性步进：相同序列帧 dt 必然产生完全一致的窗口进入/退出与一次性事件触发。

export const TIMELINE_TRACK_TYPES = Object.freeze({
  STARTUP: 'startup',
  ACTIVE_HITBOX: 'activeHitbox',
  RECOVERY: 'recovery',
  CANCEL_WINDOW: 'cancelWindow',
  IFRAME: 'iFrame',
  VFX_EVENT: 'vfxEvent',
  SFX_EVENT: 'sfxEvent',
  CAMERA_CUE: 'cameraCue',
  CUSTOM: 'custom',
});

export const TIMELINE_STATES = Object.freeze({
  IDLE: 'idle',
  PLAYING: 'playing',
  PAUSED: 'paused',
  COMPLETED: 'completed',
});

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function normalizeTrackSpec(raw, index, fps, durationSeconds) {
  const invFps = 1 / fps;
  const hasStartFrame = Number.isFinite(Number(raw.startFrame));
  const hasEndFrame = Number.isFinite(Number(raw.endFrame));
  const startTime = Math.max(
    0,
    hasStartFrame ? Number(raw.startFrame) * invFps : sanitizeFinite(raw.startTime, 0)
  );
  const rawEnd = hasEndFrame
    ? Number(raw.endFrame) * invFps
    : raw.endTime !== undefined
      ? sanitizeFinite(raw.endTime, startTime)
      : startTime;
  const endTime = Math.min(durationSeconds, Math.max(startTime, rawEnd));

  return {
    id: String(raw.id || `track_${index}`),
    type: String(raw.type || TIMELINE_TRACK_TYPES.CUSTOM),
    startTime,
    endTime,
    isInstant: endTime <= startTime + 1e-6,
    payload: raw.payload ?? null,
  };
}

/**
 * 创建单条确定性动作/过场时间轴控制器。
 */
export function createActionTimeline(clipSpec, callbacks = {}) {
  if (!clipSpec || typeof clipSpec.id !== 'string' || !clipSpec.id.trim()) {
    throw new Error('createActionTimeline 需要包含非空 id 的 clipSpec');
  }

  const fps = Math.max(1, sanitizeFinite(clipSpec.fps, 60));
  const durationSeconds = Math.max(1 / fps, sanitizeFinite(clipSpec.durationSeconds, 1.0));
  const loop = Boolean(clipSpec.loop);
  const tracks = Array.isArray(clipSpec.tracks)
    ? clipSpec.tracks.map((t, i) => normalizeTrackSpec(t, i, fps, durationSeconds))
    : [];

  const onWindowEnter = typeof callbacks.onWindowEnter === 'function' ? callbacks.onWindowEnter : null;
  const onWindowExit = typeof callbacks.onWindowExit === 'function' ? callbacks.onWindowExit : null;
  const onEvent = typeof callbacks.onEvent === 'function' ? callbacks.onEvent : null;
  const onComplete = typeof callbacks.onComplete === 'function' ? callbacks.onComplete : null;

  let state = TIMELINE_STATES.IDLE;
  let timeSeconds = 0;
  let playbackRate = Math.max(0.05, sanitizeFinite(clipSpec.playbackRate, 1.0));
  let hitstopRemainingSeconds = 0;
  const activeTrackIds = new Set();
  const firedEventIds = new Set();

  function isTimeInsideWindow(t, track) {
    if (track.isInstant) return false;
    return t >= track.startTime - 1e-7 && t < track.endTime - 1e-7;
  }

  function buildSnapshot(enteredWindows = [], exitedWindows = [], triggeredEvents = []) {
    const activeWindows = [];
    const activeTypes = new Set();
    for (let i = 0; i < tracks.length; i += 1) {
      const tr = tracks[i];
      if (activeTrackIds.has(tr.id)) {
        activeWindows.push({ id: tr.id, type: tr.type, payload: tr.payload });
        activeTypes.add(tr.type);
      }
    }

    return {
      clipId: clipSpec.id,
      state,
      timeSeconds: Number(timeSeconds.toFixed(6)),
      durationSeconds,
      frameIndex: Math.floor(timeSeconds * fps + 1e-6),
      normalizedTime: Number(Math.min(1, timeSeconds / durationSeconds).toFixed(6)),
      playbackRate,
      hitstopRemainingSeconds: Number(hitstopRemainingSeconds.toFixed(6)),
      activeWindows,
      activeTrackTypes: [...activeTypes],
      isHitboxActive: activeTypes.has(TIMELINE_TRACK_TYPES.ACTIVE_HITBOX),
      isCancelable: activeTypes.has(TIMELINE_TRACK_TYPES.CANCEL_WINDOW),
      isInvulnerable: activeTypes.has(TIMELINE_TRACK_TYPES.IFRAME),
      enteredWindows,
      exitedWindows,
      triggeredEvents,
    };
  }

  function resetTrackRuntime() {
    activeTrackIds.clear();
    firedEventIds.clear();
  }

  function play({ fromSeconds = 0 } = {}) {
    resetTrackRuntime();
    timeSeconds = Math.max(0, Math.min(durationSeconds, sanitizeFinite(fromSeconds, 0)));
    hitstopRemainingSeconds = 0;
    state = TIMELINE_STATES.PLAYING;
    // 评估起始时刻即生效的窗口与 t=0 瞬时事件
    const entered = [];
    const triggered = [];
    for (let i = 0; i < tracks.length; i += 1) {
      const tr = tracks[i];
      if (tr.isInstant && Math.abs(tr.startTime - timeSeconds) <= 1e-6) {
        firedEventIds.add(tr.id);
        triggered.push(tr);
        onEvent?.(tr, timeSeconds);
      } else if (isTimeInsideWindow(timeSeconds, tr)) {
        activeTrackIds.add(tr.id);
        entered.push(tr);
        onWindowEnter?.(tr, timeSeconds);
      }
    }
    return buildSnapshot(entered, [], triggered);
  }

  function pause() {
    if (state === TIMELINE_STATES.PLAYING) state = TIMELINE_STATES.PAUSED;
  }

  function resume() {
    if (state === TIMELINE_STATES.PAUSED) state = TIMELINE_STATES.PLAYING;
  }

  function stop() {
    state = TIMELINE_STATES.IDLE;
    timeSeconds = 0;
    hitstopRemainingSeconds = 0;
    resetTrackRuntime();
  }

  function setPlaybackRate(rate) {
    playbackRate = Math.max(0.05, Math.min(8.0, sanitizeFinite(rate, 1.0)));
  }

  function triggerHitstop(seconds) {
    const dur = Math.max(0, sanitizeFinite(seconds, 0));
    hitstopRemainingSeconds = Math.max(hitstopRemainingSeconds, dur);
  }

  /**
   * 精确跳转/回溯至指定时间点（自动重算活跃窗口并重置该时刻之后的瞬时事件标记）。
   */
  function seek(targetTimeSeconds) {
    const clamped = Math.max(0, Math.min(durationSeconds, sanitizeFinite(targetTimeSeconds, 0)));
    timeSeconds = clamped;
    activeTrackIds.clear();
    firedEventIds.clear();
    for (let i = 0; i < tracks.length; i += 1) {
      const tr = tracks[i];
      if (tr.isInstant) {
        if (tr.startTime < clamped - 1e-6) {
          firedEventIds.add(tr.id);
        }
      } else if (isTimeInsideWindow(clamped, tr)) {
        activeTrackIds.add(tr.id);
      }
    }
    if (state === TIMELINE_STATES.COMPLETED && clamped < durationSeconds) {
      state = TIMELINE_STATES.PAUSED;
    }
    return buildSnapshot();
  }

  /**
   * 确定性推进时间轴（含顿帧消费、跨帧窗口/事件精准捕获与循环/完结收尾）。
   */
  function step(deltaSeconds) {
    const rawDt = Math.max(0, sanitizeFinite(deltaSeconds, 0));
    if (state !== TIMELINE_STATES.PLAYING || rawDt === 0) {
      return buildSnapshot();
    }

    let effectiveDt = rawDt;
    if (hitstopRemainingSeconds > 0) {
      if (effectiveDt <= hitstopRemainingSeconds) {
        hitstopRemainingSeconds -= effectiveDt;
        return buildSnapshot();
      }
      effectiveDt -= hitstopRemainingSeconds;
      hitstopRemainingSeconds = 0;
    }

    const prevTime = timeSeconds;
    const scaledDt = effectiveDt * playbackRate;
    let nextTime = prevTime + scaledDt;
    let completedThisStep = false;

    if (nextTime >= durationSeconds - 1e-7) {
      if (loop) {
        nextTime = nextTime % durationSeconds;
      } else {
        nextTime = durationSeconds;
        completedThisStep = true;
      }
    }

    const entered = [];
    const exited = [];
    const triggered = [];

    // 若发生非循环结束，先评估 [prevTime, durationSeconds] 内事件与窗口关闭
    const evalEnd = loop && nextTime < prevTime ? durationSeconds : nextTime;

    for (let i = 0; i < tracks.length; i += 1) {
      const tr = tracks[i];
      if (tr.isInstant) {
        const crossed = tr.startTime > prevTime - 1e-7 && tr.startTime <= evalEnd + 1e-7;
        if (crossed && !firedEventIds.has(tr.id)) {
          firedEventIds.add(tr.id);
          triggered.push(tr);
          onEvent?.(tr, tr.startTime);
        }
      } else {
        const wasActive = activeTrackIds.has(tr.id);
        const nowActive = !completedThisStep && isTimeInsideWindow(evalEnd, tr);
        // 处理单步大 dt 直接跨过整段短窗口的情况
        const passedThrough = !wasActive && !nowActive && tr.startTime >= prevTime - 1e-7 && tr.endTime <= evalEnd + 1e-7;
        if (passedThrough) {
          entered.push(tr);
          exited.push(tr);
          onWindowEnter?.(tr, tr.startTime);
          onWindowExit?.(tr, tr.endTime);
        } else if (!wasActive && nowActive) {
          activeTrackIds.add(tr.id);
          entered.push(tr);
          onWindowEnter?.(tr, tr.startTime);
        } else if (wasActive && !nowActive) {
          activeTrackIds.delete(tr.id);
          exited.push(tr);
          onWindowExit?.(tr, tr.endTime);
        }
      }
    }

    timeSeconds = nextTime;
    if (loop && nextTime < prevTime) {
      // 跨循环边界：重置新周期瞬时事件与起始窗口
      firedEventIds.clear();
      activeTrackIds.clear();
      for (let i = 0; i < tracks.length; i += 1) {
        const tr = tracks[i];
        if (tr.isInstant && tr.startTime <= nextTime + 1e-7) {
          firedEventIds.add(tr.id);
          triggered.push(tr);
          onEvent?.(tr, tr.startTime);
        } else if (!tr.isInstant && isTimeInsideWindow(nextTime, tr)) {
          activeTrackIds.add(tr.id);
          entered.push(tr);
          onWindowEnter?.(tr, tr.startTime);
        }
      }
    }

    if (completedThisStep) {
      state = TIMELINE_STATES.COMPLETED;
      onComplete?.(clipSpec.id);
    }

    return buildSnapshot(entered, exited, triggered);
  }

  return {
    clipId: clipSpec.id,
    durationSeconds,
    fps,
    tracks,
    play,
    pause,
    resume,
    stop,
    seek,
    step,
    setPlaybackRate,
    triggerHitstop,
    isTrackActive: (trackType) => {
      for (let i = 0; i < tracks.length; i += 1) {
        if (tracks[i].type === trackType && activeTrackIds.has(tracks[i].id)) return true;
      }
      return false;
    },
    getSnapshot: () => buildSnapshot(),
  };
}

/**
 * 动作时间轴播放器（管理多段招式/分镜，支持基于 cancelWindow 的连招/翻滚取消校验）。
 */
export function createActionTimelinePlayer(clipsById = {}, callbacks = {}) {
  const clipMap = new Map();
  for (const [id, spec] of Object.entries(clipsById || {})) {
    clipMap.set(id, createActionTimeline({ ...spec, id: spec.id || id }, callbacks));
  }

  let activeTimeline = null;

  function registerClip(spec) {
    const tl = createActionTimeline(spec, callbacks);
    clipMap.set(tl.clipId, tl);
    return tl;
  }

  function playClip(clipId, { force = false } = {}) {
    const next = clipMap.get(clipId);
    if (!next) throw new Error(`未知动作时间轴剪辑: ${String(clipId)}`);
    if (!force && activeTimeline) {
      const snap = activeTimeline.getSnapshot();
      const canInterrupt =
        snap.state === TIMELINE_STATES.IDLE ||
        snap.state === TIMELINE_STATES.COMPLETED ||
        snap.isCancelable;
      if (!canInterrupt) {
        return { started: false, reason: 'not_in_cancel_window', snapshot: snap };
      }
    }
    activeTimeline?.stop();
    activeTimeline = next;
    return { started: true, reason: 'ok', snapshot: activeTimeline.play() };
  }

  function step(deltaSeconds) {
    if (!activeTimeline) return null;
    return activeTimeline.step(deltaSeconds);
  }

  return {
    registerClip,
    playClip,
    step,
    triggerHitstop: (sec) => activeTimeline?.triggerHitstop(sec),
    seek: (sec) => activeTimeline?.seek(sec) || null,
    getActiveTimeline: () => activeTimeline,
    getSnapshot: () => activeTimeline?.getSnapshot() || null,
  };
}
