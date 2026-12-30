// AudioInlineInspectorPanel.js — FTEditor v2.0 Stage 2 右侧 FTInspector 内联音频小编辑器（严禁新建臃肿独立大窗口！）。
// 职责：
//   1. 选中挂载音频组件的物体时，经 Stage 1 InspectorContextRegistry 直接在右侧 FTInspector 内联展开；
//   2. 编辑 cueId、bus（BGM/SFX/Ambient/Voice）、volume、pitchJitter [min, max]、spatial3d { enabled, refDist, maxDist }；
//   3. 输出 Scene 内 3D 衰减球体线框 Gizmo 描述（内圈 refDist 青色 / 外圈 maxDist 琥珀色）+ 内联波形预览 + 无头安全试听；
//   4. 经 EditorSaveBridge 原子保存至 content/data/audio/*.audio.json。

import { clearDomChildren, createDomEl, createSvgEl } from './ui-core/FtSafeDom.js';

export const AUDIO_BUS_OPTIONS = Object.freeze(['BGM', 'SFX', 'Ambient', 'Voice']);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 归一化 *.audio.json 音频提示配置（兼容 audio-mixer 协议）。
 */
export function normalizeAudioCueConfig(raw = {}) {
  const pitchMin = clamp(sanitizeFinite(raw.pitchJitter?.[0], 0.94), 0.25, 2.0);
  const pitchMax = clamp(sanitizeFinite(raw.pitchJitter?.[1], 1.06), pitchMin, 2.5);
  const refDist = Math.max(0.5, sanitizeFinite(raw.spatial3d?.refDist, 4.0));
  const maxDist = Math.max(refDist + 0.5, sanitizeFinite(raw.spatial3d?.maxDist, 24.0));
  return {
    schemaVersion: 1,
    cueId: String(raw.cueId || 'sfx_generator_hum'),
    bus: AUDIO_BUS_OPTIONS.includes(raw.bus) ? raw.bus : 'SFX',
    clips: Array.isArray(raw.clips) && raw.clips.length > 0 ? [...raw.clips] : ['audio/sfx/generator_loop.ogg'],
    volume: clamp(sanitizeFinite(raw.volume, 0.85), 0, 1.5),
    loop: raw.loop !== false,
    pitchJitter: [Number(pitchMin.toFixed(3)), Number(pitchMax.toFixed(3))],
    spatial3d: {
      enabled: raw.spatial3d?.enabled !== false,
      refDist: Number(refDist.toFixed(2)),
      maxDist: Number(maxDist.toFixed(2)),
    },
  };
}

/**
 * 构建供 Scene 3D 视口绘制的音频衰减球体线框 Gizmo 数据（内圈 refDist / 外圈 maxDist）。
 */
export function buildAudioAttenuationGizmo(entity, audioCue = null) {
  const cue = normalizeAudioCueConfig(audioCue || entity?.components?.audio || {});
  const pos = entity?.transform?.position || [0, 0, 0];
  return {
    kind: 'audio_attenuation_spheres',
    inlineOnly: true,
    entityId: String(entity?.id || 'audio_entity'),
    cueId: cue.cueId,
    enabled: cue.spatial3d.enabled,
    center: [sanitizeFinite(pos[0], 0), sanitizeFinite(pos[1], 0), sanitizeFinite(pos[2], 0)],
    innerSphere: {
      role: 'refDist',
      radius: cue.spatial3d.refDist,
      colorHex: '#38bdf8',
      label: `refDist ${cue.spatial3d.refDist}m`,
    },
    outerSphere: {
      role: 'maxDist',
      radius: cue.spatial3d.maxDist,
      colorHex: '#f59e0b',
      label: `maxDist ${cue.spatial3d.maxDist}m`,
    },
  };
}

/**
 * 生成确定性内联音频波形柱高度（用于 Inspector 小编辑器视觉预览，零外部音频解码依赖）。
 */
export function buildInlineWaveformBars(cueId = 'sfx', barCount = 28) {
  let h = 2166136261;
  const s = String(cueId || 'sfx');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const bars = [];
  for (let i = 0; i < barCount; i += 1) {
    h = (Math.imul(h, 1664525) + 1013904223) >>> 0;
    const env = Math.sin(((i + 0.5) / barCount) * Math.PI);
    const amp = 0.2 + ((h & 255) / 255) * 0.8 * (0.45 + 0.55 * env);
    bars.push(Number(clamp(amp, 0.12, 1.0).toFixed(3)));
  }
  return bars;
}

/**
 * 创建内联音频小编辑器状态控制器（零独立大窗口，安全无头试听降级）。
 */
export function createAudioInlineInspectorState({
  initialCue = null,
  audioMixer = null,
  saveBridge = null,
} = {}) {
  let cue = normalizeAudioCueConfig(initialCue || {});
  let lastAuditionInfo = null;
  let auditionCount = 0;

  function setCue(nextRaw) {
    cue = normalizeAudioCueConfig(nextRaw || {});
    return getCue();
  }

  function updateCue(patch = {}) {
    cue = normalizeAudioCueConfig({
      ...cue,
      ...patch,
      spatial3d: {
        ...cue.spatial3d,
        ...(patch.spatial3d || {}),
      },
      pitchJitter: patch.pitchJitter || cue.pitchJitter,
    });
    return getCue();
  }

  /**
   * 试听触发：若挂载 audioMixer 则直接发声；无头环境/无 WebAudio 时安全降级返回试听诊断，绝不抛错。
   */
  function audition() {
    auditionCount += 1;
    const pitchSample =
      cue.pitchJitter[0] + ((auditionCount * 0.37) % 1) * Math.max(0, cue.pitchJitter[1] - cue.pitchJitter[0]);
    if (audioMixer && typeof audioMixer.playCue === 'function') {
      try {
        audioMixer.playCue(cue.cueId, { bus: cue.bus, volume: cue.volume, pitch: pitchSample });
        lastAuditionInfo = { played: true, mode: 'audio_mixer', cueId: cue.cueId, bus: cue.bus, pitch: Number(pitchSample.toFixed(3)) };
        return lastAuditionInfo;
      } catch (err) {
        console.debug?.('[AudioInlineInspectorPanel] audition fallback:', err?.message || err);
      }
    }
    lastAuditionInfo = {
      played: true,
      mode: 'headless_safe_preview',
      cueId: cue.cueId,
      bus: cue.bus,
      volume: cue.volume,
      pitch: Number(pitchSample.toFixed(3)),
    };
    return lastAuditionInfo;
  }

  async function saveAudioCue(relPath = null) {
    const safeName = cue.cueId.replace(/[^a-zA-Z0-9._-]/g, '_');
    const targetPath = String(relPath || `content/data/audio/${safeName}.audio.json`);
    const jsonText = JSON.stringify(cue, null, 2);
    if (saveBridge && typeof saveBridge.saveDocument === 'function') {
      return saveBridge.saveDocument({
        targetPath,
        content: jsonText,
        kind: 'audio',
      });
    }
    return { saved: false, mode: 'memory_only', path: targetPath, jsonText };
  }

  function getCue() {
    return normalizeAudioCueConfig(cue);
  }

  return {
    inlineOnly: true,
    getCue,
    setCue,
    updateCue,
    audition,
    saveAudioCue,
    buildGizmoForEntity: (ent) => buildAudioAttenuationGizmo(ent, cue),
    getLastAuditionInfo: () => lastAuditionInfo,
  };
}

/**
 * 将音频小编辑器直接内联渲染到右侧 FTInspector 容器内（绝不弹窗或新建独立大窗）。
 */
export function renderAudioInlineInspectorPanel(container, audioState, { onChange = null } = {}) {
  if (!container || !audioState) return;
  const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.createElement !== 'function') return;
  const el = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const svg = (tag, attrs, ...ch) => createSvgEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const cue = audioState.getCue();
  const bars = buildInlineWaveformBars(cue.cueId, 28);
  const lastAud = audioState.getLastAuditionInfo();
  const emit = () => {
    renderAudioInlineInspectorPanel(container, audioState, { onChange });
    if (typeof onChange === 'function') onChange();
  };

  const waveSvg = svg(
    'svg',
    { width: '256', height: '38', viewBox: '0 0 256 38', style: 'display:block;width:100%;height:38px;' },
    bars.map((amp, i) => {
      const h = Math.max(4, Math.round(amp * 34));
      return svg('rect', {
        x: String(i * 9 + 2), y: String(36 - h), width: '6', height: String(h),
        rx: '2', fill: '#38bdf8', opacity: (0.55 + amp * 0.45).toFixed(2),
      });
    }),
  );

  const root = el('div', { className: 'ft-audio-inline', 'data-inline-audio': 'true' },
    el('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;' },
      el('span', { style: 'font-weight:700;color:#7dd3fc;' }, '🔊 音频小编辑器（Inspector 内联）'),
      el('span', { style: 'font-size:10px;color:#34d399;' }, '零独立大窗'),
    ),
    el('div', { style: 'background:#0c1118;border:1px solid #263244;border-radius:6px;padding:6px;margin-bottom:7px;' },
      waveSvg,
      el('div', { style: 'display:flex;gap:6px;margin-top:5px;align-items:center;' },
        el('button', {
          type: 'button', className: 'ft-ed-btn green', 'data-au-play': '',
          onclick: () => { audioState.audition(); emit(); },
        }, '▶ 试听 Cue'),
        el('span', { style: 'font-size:10.5px;color:#94a3b8;font-family:monospace;' }, lastAud ? `已试听 pitch=${lastAud.pitch}` : `${cue.bus} · ${cue.cueId}`),
      ),
    ),
    el('div', { className: 'insp-kv' },
      el('span', null, 'cueId'),
      el('input', {
        type: 'text', 'data-au-field': 'cueId', value: cue.cueId,
        style: 'width:146px;background:#0d131c;color:#e2e8f0;border:1px solid #334155;border-radius:3px;padding:1px 5px;font-size:11px;',
        onchange: (ev) => { audioState.updateCue({ cueId: ev.target.value }); emit(); },
      }),
    ),
    el('div', { className: 'insp-kv' },
      el('span', null, '混音总线 Bus'),
      el('select', {
        'data-au-field': 'bus',
        style: 'width:146px;background:#0d131c;color:#e2e8f0;border:1px solid #334155;border-radius:3px;padding:1px 4px;font-size:11px;',
        onchange: (ev) => { audioState.updateCue({ bus: ev.target.value }); emit(); },
      }, AUDIO_BUS_OPTIONS.map((b) => el('option', { value: b, selected: cue.bus === b }, b))),
    ),
    el('div', { className: 'insp-kv' },
      el('span', null, `音量 (${cue.volume.toFixed(2)})`),
      el('input', {
        type: 'range', min: '0', max: '1.5', step: '0.02', value: String(cue.volume),
        'data-au-field': 'volume', style: 'width:136px;',
        oninput: (ev) => { audioState.updateCue({ volume: Number(ev.target.value) }); emit(); },
      }),
    ),
    el('div', { className: 'insp-kv' },
      el('span', null, '音高抖动'),
      el('span', { style: 'color:#bae6fd;' }, `[${cue.pitchJitter[0].toFixed(2)}, ${cue.pitchJitter[1].toFixed(2)}]`),
    ),
    el('div', { className: 'insp-kv' },
      el('span', null, `3D 内圈 refDist (${cue.spatial3d.refDist}m)`),
      el('input', {
        type: 'range', min: '1', max: '16', step: '0.5', value: String(cue.spatial3d.refDist),
        'data-au-field': 'refDist', style: 'width:110px;',
        oninput: (ev) => { audioState.updateCue({ spatial3d: { refDist: Number(ev.target.value) } }); emit(); },
      }),
    ),
    el('div', { className: 'insp-kv' },
      el('span', null, `3D 外圈 maxDist (${cue.spatial3d.maxDist}m)`),
      el('input', {
        type: 'range', min: '4', max: '48', step: '1', value: String(cue.spatial3d.maxDist),
        'data-au-field': 'maxDist', style: 'width:110px;',
        oninput: (ev) => { audioState.updateCue({ spatial3d: { maxDist: Number(ev.target.value) } }); emit(); },
      }),
    ),
    el('button', {
      type: 'button', className: 'ft-ed-btn amber', 'data-au-save': '',
      style: 'width:100%;margin-top:7px;padding:5px;',
      onclick: () => { audioState.saveAudioCue(); },
    }, `💾 保存 content/data/audio/${cue.cueId}.audio.json`),
  );

  clearDomChildren(container);
  if (root) container.appendChild(root);
}
