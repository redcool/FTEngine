// CharacterAnimClipPanel.js — FTEditor v2.0 Stage 3：角色动作裁剪与事件帧预览器（开发态，严禁修改二进制 .glb）。
// 职责：
//   1. 编辑角色动作纯数据元信息（trimStartSec / trimEndSec / playbackSpeed / loopMode / events）；
//   2. 支持 footstep / hitFrame / vfxTrigger 关键事件帧标记与确定性 seek(t) / 区间回放触发；
//   3. 导出对齐 FTEngine/ft-animation 与 HumanoidAnimationClipPlayer 的 content/data/animations/*.anim.json。

import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

export const CHAR_ANIM_EVENT_KINDS = Object.freeze(['footstep', 'hitFrame', 'vfxTrigger']);

function sanitizeFinite(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

export const DEFAULT_CHARACTER_ANIM_CLIPS = Object.freeze({
  anim_hero_run_loop: {
    schemaVersion: '1.0.0',
    clipId: 'anim_hero_run_loop',
    sourceGlbClipName: 'Run_Forward_Loop',
    rawDurationSec: 0.92,
    trimStartSec: 0.06,
    trimEndSec: 0.84,
    playbackSpeed: 1.0,
    loopMode: 'loop',
    events: [
      { id: 'ev_step_l', timeSec: 0.22, kind: 'footstep', payload: { foot: 'L', cueId: 'sfx_step_gravel' } },
      { id: 'ev_step_r', timeSec: 0.61, kind: 'footstep', payload: { foot: 'R', cueId: 'sfx_step_gravel' } },
    ],
  },
  anim_mech_melee_slash: {
    schemaVersion: '1.0.0',
    clipId: 'anim_mech_melee_slash',
    sourceGlbClipName: 'Mech_Heavy_Slash',
    rawDurationSec: 1.25,
    trimStartSec: 0.08,
    trimEndSec: 1.12,
    playbackSpeed: 1.15,
    loopMode: 'once',
    events: [
      { id: 'ev_vfx_arc', timeSec: 0.42, kind: 'vfxTrigger', payload: { recipeId: 'vfx_mech_muzzle_sparks' } },
      { id: 'ev_hit_01', timeSec: 0.48, kind: 'hitFrame', payload: { damageScale: 1.4, hitstopSec: 0.06 } },
      { id: 'ev_step_plant', timeSec: 0.88, kind: 'footstep', payload: { foot: 'R', cueId: 'sfx_mech_stomp' } },
    ],
  },
});

function normalizeClipMeta(raw) {
  const rawDurationSec = Math.max(0.1, sanitizeFinite(raw?.rawDurationSec, 1.0));
  const trimStartSec = clamp(sanitizeFinite(raw?.trimStartSec, 0), 0, rawDurationSec - 0.05);
  const trimEndSec = clamp(sanitizeFinite(raw?.trimEndSec, rawDurationSec), trimStartSec + 0.05, rawDurationSec);
  const events = (Array.isArray(raw?.events) ? raw.events : [])
    .map((ev, idx) => ({
      id: String(ev?.id || `ev_${idx + 1}`),
      timeSec: clamp(sanitizeFinite(ev?.timeSec, trimStartSec), 0, rawDurationSec),
      kind: CHAR_ANIM_EVENT_KINDS.includes(ev?.kind) ? ev.kind : 'footstep',
      payload: ev?.payload && typeof ev.payload === 'object' ? { ...ev.payload } : {},
    }))
    .sort((a, b) => a.timeSec - b.timeSec);

  return {
    schemaVersion: '1.0.0',
    clipId: String(raw?.clipId || 'anim_clip_custom'),
    sourceGlbClipName: String(raw?.sourceGlbClipName || 'Clip_0'),
    rawDurationSec,
    trimStartSec,
    trimEndSec,
    effectiveDurationSec: Number((trimEndSec - trimStartSec).toFixed(4)),
    playbackSpeed: clamp(sanitizeFinite(raw?.playbackSpeed, 1.0), 0.1, 4.0),
    loopMode: raw?.loopMode === 'once' || raw?.loopMode === 'pingpong' ? raw.loopMode : 'loop',
    events,
  };
}

/**
 * 创建角色动作裁剪与事件帧预览状态机（不改二进制 .glb，纯元数据保存）。
 */
export function createCharacterAnimClipEditorState({
  initialClip = DEFAULT_CHARACTER_ANIM_CLIPS.anim_mech_melee_slash,
  saveBridge = null,
  onEventTriggered = null,
} = {}) {
  let clip = normalizeClipMeta(initialClip);
  let currentTimeSec = clip.trimStartSec;
  let playing = false;
  const firedHistory = [];

  function loadClip(nextMeta) {
    clip = normalizeClipMeta(nextMeta);
    currentTimeSec = clip.trimStartSec;
    firedHistory.length = 0;
    return getState();
  }

  function setTrimRange(trimStartSec, trimEndSec, { playbackSpeed = clip.playbackSpeed, loopMode = clip.loopMode } = {}) {
    clip = normalizeClipMeta({
      ...clip,
      trimStartSec,
      trimEndSec,
      playbackSpeed,
      loopMode,
    });
    currentTimeSec = clamp(currentTimeSec, clip.trimStartSec, clip.trimEndSec);
    return getState();
  }

  function addEventMarker({ id, timeSec, kind = 'footstep', payload = {} }) {
    const ev = {
      id: String(id || `ev_${clip.events.length + 1}`),
      timeSec: clamp(sanitizeFinite(timeSec, currentTimeSec), 0, clip.rawDurationSec),
      kind: CHAR_ANIM_EVENT_KINDS.includes(kind) ? kind : 'footstep',
      payload: { ...payload },
    };
    const nextEvents = clip.events.filter((x) => x.id !== ev.id);
    nextEvents.push(ev);
    clip = normalizeClipMeta({ ...clip, events: nextEvents });
    return ev;
  }

  function removeEventMarker(id) {
    clip = normalizeClipMeta({ ...clip, events: clip.events.filter((e) => e.id !== String(id)) });
    return clip.events;
  }

  function seek(timeSec, { fireEvents = false } = {}) {
    const prevTime = currentTimeSec;
    const clamped = clamp(sanitizeFinite(timeSec, clip.trimStartSec), clip.trimStartSec, clip.trimEndSec);
    const triggered = [];
    if (fireEvents) {
      const lo = Math.min(prevTime, clamped);
      const hi = Math.max(prevTime, clamped);
      for (const ev of clip.events) {
        if (ev.timeSec < clip.trimStartSec || ev.timeSec > clip.trimEndSec) continue;
        if ((ev.timeSec >= lo && ev.timeSec <= hi) || Math.abs(ev.timeSec - clamped) <= 1e-4) {
          triggered.push({ ...ev });
          firedHistory.push({ ...ev, atTimeSec: clamped });
          if (typeof onEventTriggered === 'function') onEventTriggered(ev, clamped);
        }
      }
    }
    currentTimeSec = clamped;
    return {
      currentTimeSec,
      normalizedPhase: Number(((currentTimeSec - clip.trimStartSec) / Math.max(1e-5, clip.trimEndSec - clip.trimStartSec)).toFixed(4)),
      triggeredEvents: triggered,
    };
  }

  function step(dtSec) {
    const dt = clamp(sanitizeFinite(dtSec, 0), 0, 0.2) * clip.playbackSpeed;
    if (dt <= 0) return { currentTimeSec, triggeredEvents: [] };
    const prev = currentTimeSec;
    let next = prev + dt;
    const triggered = [];

    for (const ev of clip.events) {
      if (ev.timeSec < clip.trimStartSec || ev.timeSec > clip.trimEndSec) continue;
      if (ev.timeSec > prev && ev.timeSec <= Math.min(next, clip.trimEndSec)) {
        triggered.push({ ...ev });
        firedHistory.push({ ...ev, atTimeSec: ev.timeSec });
        if (typeof onEventTriggered === 'function') onEventTriggered(ev, ev.timeSec);
      }
    }

    if (next > clip.trimEndSec) {
      if (clip.loopMode === 'loop') {
        const span = Math.max(0.05, clip.trimEndSec - clip.trimStartSec);
        next = clip.trimStartSec + ((next - clip.trimStartSec) % span);
      } else {
        next = clip.trimEndSec;
        playing = false;
      }
    }
    currentTimeSec = next;
    return { currentTimeSec, triggeredEvents: triggered };
  }

  function exportAnimMetadataJson() {
    const payload = {
      schemaVersion: '1.0.0',
      clipId: clip.clipId,
      kind: 'character_clip_metadata',
      sourceGlbClipName: clip.sourceGlbClipName,
      durationSec: clip.effectiveDurationSec,
      rawDurationSec: clip.rawDurationSec,
      trimStartSec: clip.trimStartSec,
      trimEndSec: clip.trimEndSec,
      playbackSpeed: clip.playbackSpeed,
      loop: clip.loopMode === 'loop',
      loopMode: clip.loopMode,
      tracks: [],
      events: clip.events.filter((e) => e.timeSec >= clip.trimStartSec && e.timeSec <= clip.trimEndSec),
    };
    return JSON.stringify(payload, null, 2);
  }

  async function saveClipMetadata(relPath = null) {
    if (!saveBridge) return { saved: false, reason: 'no_save_bridge' };
    const targetPath = relPath || `content/data/animations/${clip.clipId}.anim.json`;
    return saveBridge.saveDocument({
      targetPath,
      kind: 'animation',
      content: exportAnimMetadataJson(),
    });
  }

  function getState() {
    return {
      clip: { ...clip, events: clip.events.map((e) => ({ ...e })) },
      currentTimeSec,
      playing,
      firedHistory: firedHistory.map((h) => ({ ...h })),
    };
  }

  return {
    getState,
    loadClip,
    setTrimRange,
    addEventMarker,
    removeEventMarker,
    seek,
    step,
    setPlaying: (flag) => { playing = Boolean(flag); return playing; },
    exportAnimMetadataJson,
    saveClipMetadata,
  };
}

/**
 * 挂载角色动作裁剪与事件帧预览面板 DOM。
 */
export function mountCharacterAnimClipPanel({ container, charAnimState, onChanged = null } = {}) {
  if (!container || !charAnimState) return { render: () => {}, dispose: () => {} };
  const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const h = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);

  function render() {
    const st = charAnimState.getState();
    const c = st.clip;
    const startPct = (c.trimStartSec / c.rawDurationSec) * 100;
    const widthPct = ((c.trimEndSec - c.trimStartSec) / c.rawDurationSec) * 100;
    const playheadPct = (st.currentTimeSec / c.rawDurationSec) * 100;

    const eventDots = c.events.map((ev) => {
      const left = (ev.timeSec / c.rawDurationSec) * 100;
      const color = ev.kind === 'hitFrame' ? '#ef4444' : ev.kind === 'vfxTrigger' ? '#f59e0b' : '#38bdf8';
      return h('span', {
        title: `${ev.kind} @ ${ev.timeSec.toFixed(2)}s`,
        style: `position:absolute;left:${left.toFixed(1)}%;top:2px;width:8px;height:14px;margin-left:-4px;background:${color};border-radius:2px;`,
      });
    });

    clearDomChildren(container);
    const root = h('div', { style: 'display:flex;flex-direction:column;gap:5px;font-size:11px;color:#e5eef8;' },
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center;' },
        h('strong', { style: 'color:#fbbf24;' }, `🎬 角色动作裁剪 (${c.clipId})`),
        h('span', { style: 'font-family:monospace;color:#93c5fd;' }, `[${c.trimStartSec.toFixed(2)}s ~ ${c.trimEndSec.toFixed(2)}s] ×${c.playbackSpeed.toFixed(2)}`)
      ),
      h('div', { style: 'position:relative;height:20px;background:#0a111a;border:1px solid #24354a;border-radius:4px;overflow:hidden;' },
        h('div', { style: `position:absolute;left:${startPct.toFixed(1)}%;width:${widthPct.toFixed(1)}%;top:0;bottom:0;background:rgba(56,189,248,0.22);border-left:2px solid #38bdf8;border-right:2px solid #38bdf8;` }),
        eventDots,
        h('div', { style: `position:absolute;left:${playheadPct.toFixed(1)}%;top:0;bottom:0;width:2px;background:#ffffff;` })
      ),
      h('div', { style: 'display:flex;gap:8px;font-size:10px;color:#cbd5e1;flex-wrap:wrap;' },
        h('span', null, h('b', { style: 'color:#38bdf8;' }, '■'), ' footstep'),
        h('span', null, h('b', { style: 'color:#ef4444;' }, '■'), ' hitFrame'),
        h('span', null, h('b', { style: 'color:#f59e0b;' }, '■'), ' vfxTrigger'),
        h('span', { style: 'margin-left:auto;color:#6ee7b7;' }, '不改 .glb · 仅存 .anim.json')
      )
    );
    if (root) container.appendChild(root);
  }

  render();
  return {
    render,
    dispose: () => {
      clearDomChildren(container);
    },
  };
}
