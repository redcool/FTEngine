// AnimationTimelinePanel.js — FTEditor v2.0 Stage 1 底部抽屉 FTAnimation 轨道时间轴状态与 UI 渲染器。
// 直连独立运行期 FTEngine/ft-animation/（仅编辑期加载本文件；正式包物理剥离 ft-editor/ 后 ft-animation/ 照常运行）。
// 功能：播放/暂停/进度拖动实时预览、关键帧增删改（接入 EditorCommandStack Undo/Redo）、4 种插值切换、SVG 曲线预览与 *.anim.json 保存。

import {
  FT_ANIMATION_INTERPOLATIONS,
  FT_ANIMATION_LOOP_MODES,
  normalizeAnimationClip,
  serializeAnimationClip,
} from '../animation/ft-animation/FtAnimationClip.js';
import { createFtAnimationEvaluator } from '../animation/ft-animation/FtAnimationEvaluator.js';
import { createFtAnimationPlayer } from '../animation/ft-animation/FtAnimationPlayer.js';
import { clearDomChildren, createDomEl, createSvgEl } from './ui-core/FtSafeDom.js';

function deepClone(v) {
  return JSON.parse(JSON.stringify(v));
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 创建 FTAnimation 底部时间轴编辑器状态控制器（纯逻辑可 100% Node 单测）。
 */
export function createAnimationTimelineState({
  initialClip,
  binder = null,
  commandStack = null,
  saveBridge = null,
  targetPath = 'content/data/animations/default.anim.json',
} = {}) {
  let clipData = deepClone(
    initialClip || {
      version: 1,
      animId: 'demo_scene_orbit',
      name: 'Scene Daylight & Lift',
      duration: 4.0,
      loopMode: FT_ANIMATION_LOOP_MODES.LOOP,
      tracks: [
        {
          id: 'tr_lift_y',
          targetPath: 'lift.position.y',
          valueType: 'number',
          interpolation: FT_ANIMATION_INTERPOLATIONS.CUBIC_BEZIER,
          keyframes: [
            { time: 0, value: 0.5, bezier: [0.42, 0, 0.58, 1] },
            { time: 2.0, value: 3.5, bezier: [0.42, 0, 0.58, 1] },
            { time: 4.0, value: 0.5, bezier: [0.42, 0, 0.58, 1] },
          ],
        },
      ],
      events: [{ time: 2.0, name: 'peak_reached', payload: { height: 3.5 } }],
    }
  );

  let selectedTrackIndex = 0;
  let selectedKeyframeIndex = 0;
  let currentSavePath = String(targetPath || 'content/data/animations/default.anim.json');
  const player = createFtAnimationPlayer({ clip: clipData, binder });

  function rebuildPlayer({ keepTime = true } = {}) {
    const t = player.getState().currentTime;
    player.setClip(clipData, { resetTime: !keepTime });
    if (keepTime) player.seek(t, { fireEvents: false });
  }

  function applyClipMutation(label, mutateFn) {
    const before = deepClone(clipData);
    mutateFn(clipData);
    normalizeAnimationClip(clipData); // 提前校验合法性
    const after = deepClone(clipData);

    if (commandStack && typeof commandStack.execute === 'function') {
      // 还原至 before 再交由 commandStack 统一执行一次，保证 Undo/Redo 完全对称
      clipData = before;
      commandStack.execute({
        label,
        do: () => {
          clipData = deepClone(after);
          rebuildPlayer({ keepTime: true });
        },
        undo: () => {
          clipData = deepClone(before);
          rebuildPlayer({ keepTime: true });
        },
      });
    } else {
      rebuildPlayer({ keepTime: true });
    }
    return clipData;
  }

  function addOrUpdateKeyframe(trackIndex, keyframe) {
    const idx = Math.max(0, Math.min(clipData.tracks.length - 1, Math.floor(trackIndex)));
    const time = Math.max(0, Math.min(clipData.duration, sanitizeFinite(keyframe.time, 0)));
    return applyClipMutation(`Edit Keyframe (${clipData.tracks[idx].targetPath} @ ${time.toFixed(2)}s)`, (draft) => {
      const tr = draft.tracks[idx];
      const existing = tr.keyframes.findIndex((k) => Math.abs(k.time - time) < 1e-4);
      const nextKf = {
        time,
        value: keyframe.value,
        ...(keyframe.inTangent !== undefined ? { inTangent: keyframe.inTangent } : {}),
        ...(keyframe.outTangent !== undefined ? { outTangent: keyframe.outTangent } : {}),
        ...(keyframe.bezier !== undefined ? { bezier: keyframe.bezier } : {}),
      };
      if (existing >= 0) {
        tr.keyframes[existing] = { ...tr.keyframes[existing], ...nextKf };
      } else {
        tr.keyframes.push(nextKf);
        tr.keyframes.sort((a, b) => a.time - b.time);
      }
    });
  }

  function deleteKeyframe(trackIndex, keyframeIndex) {
    const idx = Math.max(0, Math.min(clipData.tracks.length - 1, Math.floor(trackIndex)));
    if (clipData.tracks[idx].keyframes.length <= 1) {
      return clipData; // 至少保留 1 个关键帧防空轨
    }
    return applyClipMutation(`Delete Keyframe (${clipData.tracks[idx].targetPath})`, (draft) => {
      draft.tracks[idx].keyframes.splice(keyframeIndex, 1);
    });
  }

  function setTrackInterpolation(trackIndex, interpolation) {
    if (!Object.values(FT_ANIMATION_INTERPOLATIONS).includes(interpolation)) return clipData;
    const idx = Math.max(0, Math.min(clipData.tracks.length - 1, Math.floor(trackIndex)));
    return applyClipMutation(`Set Interpolation (${interpolation})`, (draft) => {
      draft.tracks[idx].interpolation = interpolation;
    });
  }

  /**
   * 采样指定轨道的 1D 预览曲线点集（用于绘制轻量 SVG 曲线预览图）。
   */
  function sampleTrackCurveSvgPoints(trackIndex = selectedTrackIndex, sampleCount = 32, width = 220, height = 56) {
    const norm = normalizeAnimationClip(clipData);
    const idx = Math.max(0, Math.min(norm.tracks.length - 1, Math.floor(trackIndex)));
    const ev = createFtAnimationEvaluator(norm);
    const vals = [];
    let minV = Infinity;
    let maxV = -Infinity;
    const n = Math.max(4, Math.floor(sampleCount));
    for (let i = 0; i <= n; i += 1) {
      const t = (i / n) * norm.duration;
      const slot = ev.evaluateAt(t)[idx];
      const v = slot.valueType === 'vec3' || slot.valueType === 'color' ? slot.vec3[0] : slot.scalar;
      vals.push(v);
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const span = Math.max(1e-4, maxV - minV);
    const pts = vals.map((v, i) => {
      const x = Number(((i / n) * width).toFixed(1));
      const y = Number((height - 4 - ((v - minV) / span) * (height - 8)).toFixed(1));
      return `${x},${y}`;
    });
    return {
      polylinePoints: pts.join(' '),
      minValue: Number(minV.toFixed(3)),
      maxValue: Number(maxV.toFixed(3)),
      trackPath: norm.tracks[idx].targetPath,
      interpolation: norm.tracks[idx].interpolation,
    };
  }

  async function saveAnimation(relPath = currentSavePath) {
    currentSavePath = String(relPath || currentSavePath);
    const jsonText = serializeAnimationClip(clipData);
    if (saveBridge && typeof saveBridge.saveDocument === 'function') {
      return saveBridge.saveDocument({
        targetPath: currentSavePath,
        content: jsonText,
        kind: 'animation',
      });
    }
    return { saved: false, mode: 'memory_only', path: currentSavePath, jsonText };
  }

  function loadClip(nextRawClip, nextSavePath = null) {
    clipData = deepClone(nextRawClip);
    if (nextSavePath) currentSavePath = String(nextSavePath);
    selectedTrackIndex = 0;
    selectedKeyframeIndex = 0;
    rebuildPlayer({ keepTime: false });
    return clipData;
  }

  return {
    player,
    getClipData: () => deepClone(clipData),
    getSelectedTrackIndex: () => selectedTrackIndex,
    setSelectedTrackIndex: (i) => {
      selectedTrackIndex = Math.max(0, Math.min(clipData.tracks.length - 1, Math.floor(i)));
    },
    getSelectedKeyframeIndex: () => selectedKeyframeIndex,
    setSelectedKeyframeIndex: (k) => {
      selectedKeyframeIndex = Math.max(0, Math.floor(k));
    },
    addOrUpdateKeyframe,
    deleteKeyframe,
    setTrackInterpolation,
    sampleTrackCurveSvgPoints,
    saveAnimation,
    loadClip,
    exportJson: () => serializeAnimationClip(clipData),
  };
}

/**
 * 将 FTAnimation 底部时间轴渲染进给定 DOM 容器（供 Demo 与 FTEditor 底部抽屉复用）。
 */
export function renderAnimationTimelinePanel(container, timelineState, { onChange = null } = {}) {
  if (!container || !timelineState) return;
  const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const h = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const clip = timelineState.getClipData();
  const pState = timelineState.player.getState();
  const selTrackIdx = timelineState.getSelectedTrackIndex();
  const curve = timelineState.sampleTrackCurveSvgPoints(selTrackIdx, 36, 210, 52);
  const durSafe = Math.max(0.01, clip.duration);
  const playheadPct = ((pState.currentTime / durSafe) * 100).toFixed(1);

  const emit = () => {
    renderAnimationTimelinePanel(container, timelineState, { onChange });
    if (typeof onChange === 'function') onChange();
  };

  const trackRows = clip.tracks.map((tr, ti) => {
    const isSel = ti === selTrackIdx;
    const diamonds = tr.keyframes.map((kf, ki) => {
      const pct = Math.max(0, Math.min(100, (kf.time / durSafe) * 100));
      return h('span', {
        className: 'ft-tl-kf',
        'data-track': ti,
        'data-kf': ki,
        dataset: { track: ti, kf: ki },
        title: `t=${kf.time.toFixed(2)}s`,
        style: `left:${pct.toFixed(1)}%;`,
      });
    });
    return h('div', {
      className: `ft-tl-row ${isSel ? 'selected' : ''}`,
      'data-select-track': ti,
      dataset: { selectTrack: ti },
      onClick: () => { timelineState.setSelectedTrackIndex(ti); emit(); },
    },
    h('div', { className: 'ft-tl-label' }, `${tr.targetPath} `, h('span', { className: 'ft-tl-interp' }, tr.interpolation)),
    h('div', { className: 'ft-tl-lane' }, diamonds, h('span', { className: 'ft-tl-playhead', style: `left:${playheadPct}%;` }))
    );
  });

  clearDomChildren(container);
  const bar = h('div', { className: 'ft-tl-bar' },
    h('button', {
      className: 'ft-ed-btn', 'data-tl-action': 'toggle-play',
      onClick: () => {
        if (timelineState.player.getState().playing) timelineState.player.pause();
        else timelineState.player.play();
        emit();
      },
    }, pState.playing ? '⏸ Pause' : '▶ Play'),
    h('button', {
      className: 'ft-ed-btn', 'data-tl-action': 'stop',
      onClick: () => { timelineState.player.stop(); emit(); },
    }, '⏹ Stop'),
    h('input', {
      type: 'range', min: 0, max: clip.duration, step: 0.02, value: pState.currentTime.toFixed(2),
      'data-tl-action': 'scrub', style: 'width:160px;',
      onInput: (ev) => { timelineState.player.seek(Number(ev.target.value), { fireEvents: false }); emit(); },
    }),
    h('span', { className: 'ft-tl-time' }, `${pState.currentTime.toFixed(2)}s / ${clip.duration.toFixed(2)}s`),
    h('select', {
      className: 'ft-tl-select', 'data-tl-action': 'interp',
      onChange: (ev) => { timelineState.setTrackInterpolation(selTrackIdx, ev.target.value); emit(); },
    }, Object.values(FT_ANIMATION_INTERPOLATIONS).map((m) => h('option', {
      value: m, selected: clip.tracks[selTrackIdx]?.interpolation === m,
    }, m))),
    h('button', {
      className: 'ft-ed-btn', 'data-tl-action': 'add-kf',
      onClick: () => {
        const tr = clip.tracks[selTrackIdx];
        const nowT = Number(timelineState.player.getState().currentTime.toFixed(2));
        const slot = timelineState.player.outputSlots[selTrackIdx];
        const val = tr.valueType === 'vec3' || tr.valueType === 'color'
          ? [slot.vec3[0], slot.vec3[1], slot.vec3[2]]
          : tr.valueType === 'bool' ? slot.bool : Number(slot.scalar.toFixed(3));
        timelineState.addOrUpdateKeyframe(selTrackIdx, { time: nowT, value: val });
        emit();
      },
    }, '+ Keyframe'),
    h('button', {
      className: 'ft-ed-btn amber', 'data-tl-action': 'save-anim',
      onClick: () => { timelineState.saveAnimation(); },
    }, '💾 Save .anim.json')
  );

  const svg = createSvgEl('svg', { _doc: doc, width: '210', height: '52', viewBox: '0 0 210 52' },
    createSvgEl('polyline', { _doc: doc, fill: 'none', stroke: '#72A6B9', 'stroke-width': '2', points: curve.polylinePoints })
  );
  const body = h('div', { className: 'ft-tl-body' },
    h('div', { className: 'ft-tl-tracks' }, trackRows),
    h('div', { className: 'ft-tl-curve' },
      h('div', { className: 'ft-tl-curve-title' }, `${curve.trackPath} [${curve.minValue}..${curve.maxValue}]`),
      svg
    )
  );
  if (bar) container.appendChild(bar);
  if (body) container.appendChild(body);
}
