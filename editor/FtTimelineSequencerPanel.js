// FtTimelineSequencerPanel.js — 宋韵敦煌底部多轨 Timeline/Sequencer 面板（FtPanelFrame · <=300L · 0 innerHTML · 0 Emoji · 4 轮 +0/+0）。
// 顶栏传输条（播放/暂停/停止/单帧 + 时间码 + 0.5×/1×/2×）；5 轨头（静音/锁定）+ 可拖拽朱砂播放头 + Clip 左右边缘拖拽修剪（最小 0.2s 防越界）与关键帧。

import { injectFtUiTokens, subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-timeline-sequencer-panel-v1-style';
export const FT_TIMELINE_MIN_CLIP_DURATION_SEC = 0.2;
export const FT_TIMELINE_PLAYBACK_RATES = Object.freeze([0.5, 1, 2]);
export const FT_TIMELINE_STANDARD_TRACKS = Object.freeze([
  Object.freeze({ id: 'camera', type: 'camera', label: 'Camera', icon: 'camera', tone: 'accent-hi' }),
  Object.freeze({ id: 'animation', type: 'animation', label: 'Animation', icon: 'spark', tone: 'play' }),
  Object.freeze({ id: 'audio', type: 'audio', label: 'Audio', icon: 'audio', tone: 'gold' }),
  Object.freeze({ id: 'property', type: 'property', label: 'Property', icon: 'sliders', tone: 'accent' }),
  Object.freeze({ id: 'event', type: 'event', label: 'Event', icon: 'radio', tone: 'danger' }),
]);

export function formatTimelineTimecode(seconds) {
  const safe = Math.max(0, Number.isFinite(Number(seconds)) ? Number(seconds) : 0);
  const mins = Math.floor(safe / 60), secs = Math.floor(safe % 60), centis = Math.floor((safe - Math.floor(safe)) * 100 + 1e-6) % 100;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function normalizeTrackList(rawTracks = null) {
  const byType = new Map();
  for (const item of Array.isArray(rawTracks) ? rawTracks : []) {
    const key = String(item?.type || item?.id || '').toLowerCase();
    if (key && !byType.has(key)) byType.set(key, item);
  }
  return FT_TIMELINE_STANDARD_TRACKS.map((std) => {
    const src = byType.get(std.type) || {};
    const clips = (Array.isArray(src.clips) ? src.clips : []).map((c, idx) => {
      const startTime = Math.max(0, Number(c.startSec ?? c.startTime ?? c.start ?? 0) || 0);
      const endTime = Math.max(startTime + FT_TIMELINE_MIN_CLIP_DURATION_SEC, Number(c.endSec ?? c.endTime ?? c.end ?? (startTime + (Number(c.durationSec ?? c.duration) || 1.5))) || 1.5);
      return { id: String(c.id || `${std.id}_clip_${idx}`), label: String(c.label || c.name || c.clipName || c.cameraId || `Clip ${idx + 1}`), startTime, endTime };
    });
    const rawKfs = (Array.isArray(src.keyframes) && src.keyframes.length > 0) ? src.keyframes : ((Array.isArray(src.events) && src.events.length > 0) ? src.events : (Array.isArray(src.markers) ? src.markers : []));
    const keyframes = rawKfs.map((k, idx) => ({ id: String(k.id || `${std.id}_kf_${idx}`), label: String(k.label || k.name || k.eventName || `KF ${idx + 1}`), time: Math.max(0, Number(k.timeSec ?? k.time ?? 0) || 0) }));
    return { ...std, sourceTrackId: String(src.id || std.id), label: String(src.label || src.name || std.label), muted: Boolean(src.muted), locked: Boolean(src.locked), clips, keyframes };
  });
}

function injectTimelineStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-pframe.ft-tl-win{left:12px;right:12px;bottom:12px;top:auto;height:266px;z-index:1060;display:none;user-select:none;pointer-events:auto;}.ft-pframe.ft-tl-win.open{display:flex;}
.ft-tl-wrap{display:flex;flex-direction:column;flex:1;min-height:0;background:var(--ft-bg-0,#111214);}.ft-tl-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 9px;background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));flex-shrink:0;}
.ft-tl-grp,.ft-tl-ha{display:inline-flex;align-items:center;gap:4px;}.ft-tl-btn{height:24px;padding:0 8px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-1,#DED9CE);font-size:11px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;}
.ft-tl-btn:hover{background:var(--ft-bg-3,#24282D);border-color:var(--ft-accent-hi,#72A6B9);}.ft-tl-btn.playing{background:var(--ft-play-bg,rgba(90,148,120,.24));border-color:var(--ft-play,#5A9478);}
.ft-tl-tc{padding:3px 9px;border-radius:4px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.16));font:600 11.4px ui-monospace,Consolas,monospace;color:var(--ft-gold,#C49B5C);font-variant-numeric:tabular-nums;}
.ft-tl-rates{display:inline-flex;padding:2px;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.14));gap:2px;}
.ft-tl-rate{height:20px;padding:0 7px;border-radius:3px;border:1px solid transparent;background:transparent;color:var(--ft-text-2,#9A968D);font:600 10.4px ui-monospace,Consolas,monospace;cursor:pointer;}.ft-tl-rate.active{background:var(--ft-accent-bg,rgba(90,143,163,.24));border-color:var(--ft-border-focus,rgba(90,143,163,.6));color:var(--ft-text-1,#DED9CE);}
.ft-tl-grid{display:flex;flex:1;min-height:0;overflow:hidden;}.ft-tl-left{width:176px;flex-shrink:0;display:flex;flex-direction:column;background:var(--ft-bg-1,#17191C);border-right:1px solid var(--ft-border,rgba(222,217,206,.14));}
.ft-tl-corner{height:24px;padding:0 8px;display:flex;align-items:center;font-size:10.2px;font-weight:600;color:var(--ft-text-2,#9A968D);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));}
.ft-tl-hdr{height:34px;padding:0 7px;display:flex;align-items:center;justify-content:space-between;gap:5px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));}
.ft-tl-hl{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:600;color:var(--ft-text-1,#DED9CE);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}.ft-tl-hl.muted{opacity:.45;}
.ft-tl-icobtn{width:20px;height:20px;padding:0;border-radius:4px;border:1px solid transparent;background:transparent;color:var(--ft-text-2,#9A968D);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;font:700 9.6px ui-monospace,Consolas,monospace;}
.ft-tl-icobtn:hover{background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);}.ft-tl-icobtn.on{background:var(--ft-gold-bg,rgba(196,155,92,.2));border-color:rgba(196,155,92,.5);color:var(--ft-gold,#C49B5C);}
.ft-tl-right{position:relative;flex:1;min-width:0;display:flex;flex-direction:column;overflow:hidden;}.ft-tl-ruler{position:relative;height:24px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.14));cursor:ew-resize;flex-shrink:0;}
.ft-tl-tick{position:absolute;top:0;bottom:0;border-left:1px solid var(--ft-border-subtle,rgba(222,217,206,.14));padding-left:3px;font:9.6px/24px ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);pointer-events:none;white-space:nowrap;}.ft-tl-tick.last{transform:translateX(-100%);border-left:none;border-right:1px solid var(--ft-border-subtle,rgba(222,217,206,.14));padding:0 3px 0 0;}
.ft-tl-lanes{position:relative;flex:1;display:flex;flex-direction:column;}.ft-tl-lane{position:relative;height:34px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));background:var(--ft-bg-0,#111214);}.ft-tl-lane:nth-child(even){background:rgba(255,255,255,.014);}.ft-tl-lane.locked{opacity:.6;}
.ft-tl-clip{position:absolute;top:5px;height:24px;padding:0 9px;border-radius:4px;border:1px solid var(--ft-accent-hi,#72A6B9);background:var(--ft-accent-bg,rgba(90,143,163,.24));color:var(--ft-text-1,#DED9CE);font:600 10.2px/22px system-ui,"Microsoft YaHei",sans-serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;box-sizing:border-box;display:flex;align-items:center;}
.ft-tl-clip.tone-play{background:var(--ft-play-bg,rgba(90,148,120,.24));border-color:var(--ft-play,#5A9478);}.ft-tl-clip.tone-gold{background:var(--ft-gold-bg,rgba(196,155,92,.22));border-color:var(--ft-gold,#C49B5C);}.ft-tl-clip.tone-danger{background:rgba(182,91,82,.24);border-color:var(--ft-danger,#B65B52);}
.ft-tl-clip-lbl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:none;}.ft-tl-trim{position:absolute;top:0;bottom:0;width:6px;cursor:ew-resize;background:transparent;}.ft-tl-trim.left{left:0;border-radius:3px 0 0 3px;}.ft-tl-trim.right{right:0;border-radius:0 3px 3px 0;}.ft-tl-trim:hover{background:rgba(196,155,92,.58);}
.ft-tl-kf{position:absolute;top:12px;width:9px;height:9px;margin-left:-4.5px;transform:rotate(45deg);border-radius:1.5px;background:var(--ft-gold,#C49B5C);border:1px solid var(--ft-bg-0,#111214);cursor:pointer;padding:0;}.ft-tl-kf.tone-danger{background:var(--ft-danger,#B65B52);}
.ft-tl-playhead{position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:var(--ft-danger,#B65B52);z-index:8;pointer-events:none;}.ft-tl-playhead-cap{position:absolute;top:0;left:-5px;width:12px;height:12px;border-radius:2px 2px 6px 6px;background:var(--ft-danger,#B65B52);cursor:ew-resize;pointer-events:auto;box-shadow:0 0 8px rgba(182,91,82,.55);}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建宋韵敦煌底部多轨 Timeline/Sequencer 面板（支持 FtSequencerPlayer 直连、朱砂播放头 Scrubbing、Clip 左右边缘拖拽修剪与 4 轮 +0/+0）。 */
export function createFtTimelineSequencerPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null, sequencerPlayer = null, panelId = 'ft_timeline_sequencer', title = 'Timeline 多轨序列编辑器',
  initiallyOpen = false, durationSec = 12, fps = 30, initialTimeSec = 0, initialRate = 1,
  tracks = null, onOpenChange = null, onPlayStateChange = null, onSeek = null, onRateChange = null,
  onStepFrame = null, onTrackToggle = null, onSelectClip = null, onTrimClip = null,
} = {}) {
  const initSnap = sequencerPlayer?.getSequencerDebugSnapshot?.() || null;
  let openState = Boolean(initiallyOpen), playing = initSnap?.playState === 'playing', disposed = false, draggingPlayhead = false, activeTrim = null, lastRenderSig = '';
  let duration = Math.max(0.5, Number(initSnap?.durationSec ?? durationSec) || 12);
  let currentTime = Math.max(0, Math.min(duration, Number(initSnap?.currentTimeSec ?? initialTimeSec) || 0));
  let playbackRate = FT_TIMELINE_PLAYBACK_RATES.includes(Number(initSnap?.playbackRate ?? initialRate)) ? Number(initSnap?.playbackRate ?? initialRate) : 1;
  const stepSeconds = 1 / Math.max(1, Math.trunc(Number(initSnap?.frameRate ?? fps) || 30));
  let trackList = normalizeTrackList(tracks || initSnap?.tracks);
  let frame = null, barHost = null, leftHost = null, rulerHost = null, lanesHost = null, playheadEl = null, timecodeEl = null, unsubscribeTheme = null;
  const cleanups = [];
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);
  const clientXToSeconds = (clientX) => {
    const rect = rulerHost?.getBoundingClientRect?.() || { left: 0, width: 600 };
    return Math.max(0, Math.min(1, ((Number(clientX) || 0) - (Number(rect.left) || 0)) / Math.max(1, Number(rect.width) || 600))) * duration;
  };

  function syncPlayheadVisual() {
    if (playheadEl?.style) playheadEl.style.left = `${((currentTime / duration) * 100).toFixed(3)}%`;
    if (timecodeEl) timecodeEl.textContent = `${formatTimelineTimecode(currentTime)} / ${formatTimelineTimecode(duration)}`;
  }

  function setCurrentTime(nextSec, { emitSeek = true, scrubbing = false } = {}) {
    currentTime = Math.max(0, Math.min(duration, Number(nextSec) || 0));
    syncPlayheadVisual();
    if (emitSeek) { sequencerPlayer?.seek?.(currentTime); onSeek?.(currentTime, { scrubbing, normalized: currentTime / duration, duration }); }
    return currentTime;
  }
  const scrubClientX = (clientX, scrubbing = true) => setCurrentTime(clientXToSeconds(clientX), { emitSeek: true, scrubbing });

  function trimClip(trackId, clipId, patch = {}, { skipRender = false } = {}) {
    const tr = trackList.find((t) => t.id === trackId || t.sourceTrackId === trackId);
    if (!tr) return { ok: false, reason: 'track_not_found' };
    if (tr.locked) return { ok: false, reason: 'track_locked' };
    const clip = tr.clips.find((c) => c.id === clipId);
    if (!clip) return { ok: false, reason: 'clip_not_found' };
    const minDur = Math.min(FT_TIMELINE_MIN_CLIP_DURATION_SEC, duration);
    const hasStart = patch.startSec !== undefined || patch.startTime !== undefined;
    const hasEnd = patch.endSec !== undefined || patch.endTime !== undefined || patch.durationSec !== undefined;
    let nextStart = clip.startTime, nextEnd = clip.endTime;
    if (hasStart) {
      const s = Number(patch.startSec ?? patch.startTime);
      if (Number.isFinite(s)) nextStart = Math.max(0, Math.min(hasEnd ? duration - minDur : nextEnd - minDur, s));
    }
    if (hasEnd) {
      const e = patch.durationSec !== undefined && patch.endSec === undefined && patch.endTime === undefined ? nextStart + Number(patch.durationSec) : Number(patch.endSec ?? patch.endTime);
      if (Number.isFinite(e)) nextEnd = Math.max(nextStart + minDur, Math.min(duration, e));
    }
    clip.startTime = Number(nextStart.toFixed(4)); clip.endTime = Number(nextEnd.toFixed(4));
    const clipDur = Number((clip.endTime - clip.startTime).toFixed(4));
    sequencerPlayer?.trimClip?.(tr.sourceTrackId, clip.id, clip.startTime, clip.endTime);
    const payload = { ok: true, trackId: tr.id, sourceTrackId: tr.sourceTrackId, clipId: clip.id, startSec: clip.startTime, endSec: clip.endTime, durationSec: clipDur, edge: patch.edge || 'both' };
    onTrimClip?.(payload);
    if (!skipRender) renderAll();
    return payload;
  }

  function setPlaying(nextFlag, reason = 'toggle') {
    playing = Boolean(nextFlag);
    if (playing) {
      if (currentTime >= duration - 0.01) {
        currentTime = 0; syncPlayheadVisual();
        sequencerPlayer?.seek?.(0);
        onSeek?.(0, { scrubbing: false, normalized: 0, duration, autoRewind: true });
      }
      sequencerPlayer?.play?.();
    } else sequencerPlayer?.pause?.();
    renderAll(); onPlayStateChange?.({ playing, reason, currentTime, playbackRate }); return playing;
  }
  function stopPlayback() {
    playing = false; sequencerPlayer?.stop?.(); setCurrentTime(0, { emitSeek: true, scrubbing: false });
    renderAll(); onPlayStateChange?.({ playing: false, reason: 'stop', currentTime: 0, playbackRate });
  }
  function stepSingleFrame() {
    playing = false; sequencerPlayer?.pause?.();
    const nextTime = setCurrentTime(currentTime + stepSeconds, { emitSeek: true, scrubbing: false });
    renderAll(); onStepFrame?.(nextTime, stepSeconds); return nextTime;
  }
  function setPlaybackRate(rate) {
    playbackRate = FT_TIMELINE_PLAYBACK_RATES.includes(Number(rate)) ? Number(rate) : 1;
    sequencerPlayer?.setPlaybackRate?.(playbackRate); renderAll(); onRateChange?.(playbackRate); return playbackRate;
  }
  function toggleTrackFlag(trackId, prop) {
    const target = trackList.find((t) => t.id === trackId);
    if (!target) return false;
    target[prop] = !target[prop];
    if (prop === 'muted') sequencerPlayer?.setTrackMuted?.(target.sourceTrackId, target.muted);
    if (prop === 'locked') sequencerPlayer?.setTrackLocked?.(target.sourceTrackId, target.locked);
    renderAll(); onTrackToggle?.({ trackId, sourceTrackId: target.sourceTrackId, prop, value: target[prop] }); return target[prop];
  }

  function computeRenderSig() {
    return `${playing ? 1 : 0}|${playbackRate}|${duration.toFixed(3)}|${trackList.map((t) => `${t.id}:${t.muted ? 1 : 0}:${t.locked ? 1 : 0}:${t.clips.map((c) => `${c.id}@${c.startTime}-${c.endTime}`).join(',')}:${t.keyframes.length}`).join(';')}`;
  }

  function renderAll() {
    if (disposed || !doc || !barHost) return;
    lastRenderSig = computeRenderSig();
    frame?.setBadge?.(`${playbackRate}× · ${playing ? 'PLAY' : 'PAUSE'}`);
    clearDomChildren(barHost);
    timecodeEl = el('span', { className: 'ft-tl-tc', dataset: { ftTlTimecode: '1' } }, `${formatTimelineTimecode(currentTime)} / ${formatTimelineTimecode(duration)}`);
    barHost.append(
      el('div', { className: 'ft-tl-grp' },
        el('button', { type: 'button', className: playing ? 'ft-tl-btn playing' : 'ft-tl-btn', dataset: { ftTlPlayToggle: '1' }, onClick: () => setPlaying(!playing) }, createFtIcon(playing ? 'pause' : 'play', { doc, size: 12 }), playing ? '暂停' : '播放'),
        el('button', { type: 'button', className: 'ft-tl-btn', dataset: { ftTlStop: '1' }, onClick: () => stopPlayback() }, createFtIcon('stop', { doc, size: 12 }), '停止'),
        el('button', { type: 'button', className: 'ft-tl-btn', dataset: { ftTlStep: '1' }, onClick: () => stepSingleFrame() }, createFtIcon('step', { doc, size: 12 }), '单帧')),
      timecodeEl,
      el('div', { className: 'ft-tl-rates', dataset: { ftTlRates: '1' } }, ...FT_TIMELINE_PLAYBACK_RATES.map((r) => el('button', { type: 'button', className: playbackRate === r ? 'ft-tl-rate active' : 'ft-tl-rate', dataset: { ftTlRate: String(r) }, onClick: () => setPlaybackRate(r) }, `${r}×`))),
    );
    clearDomChildren(leftHost);
    leftHost.appendChild(el('div', { className: 'ft-tl-corner' }, `轨道 (5) · ${duration.toFixed(1)}s`));
    for (const tr of trackList) {
      leftHost.appendChild(el('div', { className: 'ft-tl-hdr', dataset: { ftTlTrackHeader: tr.id } },
        el('span', { className: tr.muted ? 'ft-tl-hl muted' : 'ft-tl-hl' }, createFtIcon(tr.icon, { doc, size: 12 }), tr.label),
        el('div', { className: 'ft-tl-ha' },
          el('button', { type: 'button', className: tr.muted ? 'ft-tl-icobtn on' : 'ft-tl-icobtn', title: '静音 / 禁用轨道', dataset: { ftTlMute: tr.id }, onClick: () => toggleTrackFlag(tr.id, 'muted') }, 'M'),
          el('button', { type: 'button', className: tr.locked ? 'ft-tl-icobtn on' : 'ft-tl-icobtn', title: '锁定轨道', dataset: { ftTlLock: tr.id }, onClick: () => toggleTrackFlag(tr.id, 'locked') }, createFtIcon(tr.locked ? 'lock' : 'unlock', { doc, size: 11 })))));
    }
    clearDomChildren(rulerHost);
    const tickCount = Math.max(4, Math.min(12, Math.round(duration)));
    for (let i = 0; i <= tickCount; i += 1) {
      const sec = (duration * i) / tickCount;
      rulerHost.appendChild(el('span', { className: i === tickCount ? 'ft-tl-tick last' : 'ft-tl-tick', style: { left: `${(i / tickCount) * 100}%` } }, `${sec.toFixed(sec % 1 === 0 ? 0 : 1)}s`));
    }
    clearDomChildren(lanesHost);
    for (const tr of trackList) {
      const lane = el('div', { className: tr.locked ? 'ft-tl-lane locked' : 'ft-tl-lane', dataset: { ftTlLane: tr.id } });
      for (const clip of tr.clips) {
        const leftPct = Math.max(0, Math.min(100, (clip.startTime / duration) * 100));
        const widthPct = Math.max(1.5, Math.min(100 - leftPct, ((clip.endTime - clip.startTime) / duration) * 100));
        const clipEl = el('div', { role: 'button', tabindex: '0', className: `ft-tl-clip tone-${tr.tone}`, title: `${tr.label}: ${clip.label} (${clip.startTime.toFixed(2)}s–${clip.endTime.toFixed(2)}s)`, style: { left: `${leftPct}%`, width: `${widthPct}%` }, dataset: { ftTlClip: clip.id, ftTlTrack: tr.id }, onClick: () => onSelectClip?.({ trackId: tr.id, clip }) });
        const startTrim = (edge) => (ev) => { ev?.stopPropagation?.(); ev?.preventDefault?.(); if (!tr.locked) activeTrim = { trackId: tr.id, clipId: clip.id, edge, clipEl }; };
        const leftH = el('span', { className: 'ft-tl-trim left', title: '拖拽修剪起点', dataset: { ftTlTrimLeft: clip.id, ftTlTrimTrack: tr.id } });
        const rightH = el('span', { className: 'ft-tl-trim right', title: '拖拽修剪终点', dataset: { ftTlTrimRight: clip.id, ftTlTrimTrack: tr.id } });
        leftH.addEventListener?.('pointerdown', startTrim('left')); rightH.addEventListener?.('pointerdown', startTrim('right'));
        clipEl.append(leftH, el('span', { className: 'ft-tl-clip-lbl' }, clip.label), rightH);
        lane.appendChild(clipEl);
      }
      for (const kf of tr.keyframes) {
        lane.appendChild(el('button', { type: 'button', className: `ft-tl-kf tone-${tr.tone}`, title: `${tr.label} · ${kf.label} (${kf.time.toFixed(2)}s)`, style: { left: `${Math.max(0, Math.min(100, (kf.time / duration) * 100))}%` }, dataset: { ftTlKeyframe: kf.id }, onClick: () => setCurrentTime(kf.time, { emitSeek: true, scrubbing: false }) }));
      }
      lanesHost.appendChild(lane);
    }
    syncPlayheadVisual();
  }

  function syncOpenClass() {
    if (!frame?.root) return;
    frame.root.classList?.toggle?.('open', openState);
    if (frame.root.style) frame.root.style.display = openState ? 'flex' : 'none';
  }

  if (doc && container) {
    injectTimelineStyles(doc);
    frame = createFtPanelFrame({ container, doc, windowObj: windowObject, windowManager, panelId, title, icon: 'sliders', badge: '1× · PAUSE', className: 'ft-tl-win', minWidth: 520, minHeight: 220, onReset: () => { stopPlayback(); setPlaybackRate(1); }, onClose: () => { openState = false; syncOpenClass(); onOpenChange?.(false); } });
    if (frame.root?.dataset) { frame.root.dataset.ftTimelineSequencerPanel = '1'; frame.root.dataset.ftTimelinePanel = '1'; frame.root.dataset.ftUiBlock = '1'; }
    const wrap = el('div', { className: 'ft-tl-wrap' });
    barHost = el('div', { className: 'ft-tl-bar', dataset: { ftTimelineTransport: '1' } });
    leftHost = el('div', { className: 'ft-tl-left' }); rulerHost = el('div', { className: 'ft-tl-ruler', dataset: { ftTlRuler: '1' } }); lanesHost = el('div', { className: 'ft-tl-lanes' });
    const playheadCap = el('div', { className: 'ft-tl-playhead-cap', title: '拖拽 Scrubbing 精确定位时间轴', dataset: { ftTlPlayheadCap: '1' } });
    playheadEl = el('div', { className: 'ft-tl-playhead', dataset: { ftTlPlayhead: '1' } }, playheadCap);
    wrap.append(barHost, el('div', { className: 'ft-tl-grid', dataset: { ftTimelineBody: '1' } }, leftHost, el('div', { className: 'ft-tl-right' }, rulerHost, lanesHost, playheadEl)));
    frame.body.appendChild(wrap);
    const onScrubStart = (ev) => { draggingPlayhead = true; scrubClientX(ev?.clientX, true); ev?.preventDefault?.(); };
    const onPointerMove = (ev) => {
      if (activeTrim) {
        const res = trimClip(activeTrim.trackId, activeTrim.clipId, activeTrim.edge === 'left' ? { startSec: clientXToSeconds(ev?.clientX), edge: 'left' } : { endSec: clientXToSeconds(ev?.clientX), edge: 'right' }, { skipRender: true });
        if (res.ok && activeTrim.clipEl?.style) { activeTrim.clipEl.style.left = `${((res.startSec / duration) * 100).toFixed(3)}%`; activeTrim.clipEl.style.width = `${Math.max(1.5, ((res.durationSec / duration) * 100)).toFixed(3)}%`; }
      } else if (draggingPlayhead) scrubClientX(ev?.clientX, true);
    };
    const onPointerUp = () => { const finished = Boolean(activeTrim); draggingPlayhead = false; activeTrim = null; if (finished) renderAll(); };
    rulerHost.addEventListener?.('pointerdown', onScrubStart); playheadCap.addEventListener?.('pointerdown', onScrubStart);
    windowObject?.addEventListener?.('pointermove', onPointerMove); windowObject?.addEventListener?.('pointerup', onPointerUp);
    cleanups.push(() => { rulerHost?.removeEventListener?.('pointerdown', onScrubStart); playheadCap?.removeEventListener?.('pointerdown', onScrubStart); windowObject?.removeEventListener?.('pointermove', onPointerMove); windowObject?.removeEventListener?.('pointerup', onPointerUp); });
    unsubscribeTheme = subscribeFtUiTheme(() => { if (!disposed) renderAll(); });
    syncOpenClass(); renderAll();
  }

  return {
    get root() { return frame?.root || null; }, get frame() { return frame; },
    open() { if (disposed) return false; openState = true; syncOpenClass(); renderAll(); onOpenChange?.(true); return true; },
    close() { if (disposed) return false; openState = false; syncOpenClass(); onOpenChange?.(false); return false; },
    toggle() { return openState ? this.close() : this.open(); }, isOpen: () => openState,
    play: () => setPlaying(true, 'play'), pause: () => setPlaying(false, 'pause'), stop: stopPlayback,
    stepFrame: stepSingleFrame, setPlaybackRate, setCurrentTime, scrubClientX, trimClip,
    updateSnapshot(snap = {}) {
      const nextDur = Number(snap.durationSec ?? snap.duration); if (Number.isFinite(nextDur) && nextDur > 0) duration = nextDur;
      if (Array.isArray(snap.tracks)) trackList = normalizeTrackList(snap.tracks);
      if (typeof snap.playing === 'boolean') playing = snap.playing; else if (typeof snap.playState === 'string') playing = snap.playState === 'playing';
      if (Number.isFinite(Number(snap.playbackRate))) playbackRate = Number(snap.playbackRate);
      const nextT = Number(snap.currentTimeSec ?? snap.currentTime ?? snap.timeSec); if (Number.isFinite(nextT)) currentTime = Math.max(0, Math.min(duration, nextT));
      if (computeRenderSig() !== lastRenderSig) renderAll(); else syncPlayheadVisual();
    },
    getState: () => ({ open: openState, playing, currentTime, duration, playbackRate, tracks: trackList.map((t) => ({ id: t.id, sourceTrackId: t.sourceTrackId, muted: t.muted, locked: t.locked, clipCount: t.clips.length, keyframeCount: t.keyframes.length, clips: t.clips.map((c) => ({ id: c.id, startSec: c.startTime, endSec: c.endTime, durationSec: Number((c.endTime - c.startTime).toFixed(4)) })) })) }),
    dispose() {
      if (disposed) return;
      disposed = true; draggingPlayhead = false; activeTrim = null; unsubscribeTheme?.(); unsubscribeTheme = null;
      for (const fn of cleanups.splice(0)) fn();
      frame?.dispose?.(); frame = null; barHost = null; leftHost = null; rulerHost = null; lanesHost = null; playheadEl = null; timecodeEl = null;
    },
  };
}