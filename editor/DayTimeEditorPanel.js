// DayTimeEditorPanel.js — FTEditor v2.0 Stage 2 昼夜编辑器面板（直连独立运行期 weather-daytime/DayTimeSystem）。
// 仅开发态按需加载；正式包剥离 ft-editor/ 后 weather-daytime/ 照常运行。
// 功能：24h 实时拖动时间条 + 6 时段锚点标记 + 一键三时辰快切（正午/黄昏/深夜）+ 多预设下拉切换 + 静态 CSM 0-DC 阈值状态显示 + *.daytime.json 原子保存。

import { DAYTIME_ANCHORS } from '../world/weather-daytime/WeatherDaytimePresets.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

export const QUICK_DAYTIME_ANCHORS = Object.freeze(['noon', 'dusk', 'night']);

/**
 * 创建昼夜编辑器控制器（纯逻辑可 100% Node 单测）。
 */
export function createDayTimeEditorState({
  dayTimeSystem,
  skySystem = null,
  saveBridge = null,
  targetPath = 'content/data/daytime/wasteland_default.daytime.json',
} = {}) {
  if (!dayTimeSystem) throw new Error('createDayTimeEditorState 需要传入 dayTimeSystem');
  let savePath = String(targetPath || 'content/data/daytime/wasteland_default.daytime.json');

  const skyAndClouds = {
    domeProjection: [0.032, 0.06],
    cloudDistribution: [0.28, 0.62],
    atmosphereThickness: 1.0,
    sunSizeRange: [0.9, 1.0],
    moonSizeRange: [0.996, 1.0],
  };

  function setSkyCloudParams(patch = {}) {
    if (Array.isArray(patch.domeProjection) && patch.domeProjection.length >= 2) {
      skyAndClouds.domeProjection = [Number(patch.domeProjection[0]) || 0.032, Number(patch.domeProjection[1]) || 0.06];
    }
    if (Array.isArray(patch.cloudDistribution) && patch.cloudDistribution.length >= 2) {
      skyAndClouds.cloudDistribution = [Number(patch.cloudDistribution[0]) || 0.28, Number(patch.cloudDistribution[1]) || 0.62];
    }
    if (patch.atmosphereThickness !== undefined) {
      skyAndClouds.atmosphereThickness = Math.max(0.05, Math.min(5.0, Number(patch.atmosphereThickness) || 1.0));
    }
    if (Array.isArray(patch.sunSizeRange) && patch.sunSizeRange.length >= 2) {
      skyAndClouds.sunSizeRange = [Number(patch.sunSizeRange[0]) || 0.9, Number(patch.sunSizeRange[1]) || 1.0];
    }
    if (Array.isArray(patch.moonSizeRange) && patch.moonSizeRange.length >= 2) {
      skyAndClouds.moonSizeRange = [Number(patch.moonSizeRange[0]) || 0.996, Number(patch.moonSizeRange[1]) || 1.0];
    }
    if (skySystem && typeof skySystem.applySkyAndCloudsPreset === 'function') {
      skySystem.applySkyAndCloudsPreset(skyAndClouds);
    }
    return { ...skyAndClouds };
  }

  async function saveActivePreset(relPath = savePath) {
    const id = dayTimeSystem.getFrameState().activePresetId;
    savePath = String(relPath || `content/data/daytime/${id}.daytime.json`);
    const parsed = JSON.parse(dayTimeSystem.exportActivePresetJson());
    parsed.skyAndClouds = JSON.parse(JSON.stringify(skyAndClouds));
    const jsonText = JSON.stringify(parsed, null, 2);
    if (saveBridge && typeof saveBridge.saveDocument === 'function') {
      return saveBridge.saveDocument({
        targetPath: savePath,
        content: jsonText,
        kind: 'daytime',
      });
    }
    return { saved: false, mode: 'memory_only', path: savePath, jsonText };
  }

  return {
    dayTimeSystem,
    skySystem,
    setTimeOfDay: (h) => dayTimeSystem.setTimeOfDay(h),
    jumpToAnchor: (a) => dayTimeSystem.jumpToAnchor(a),
    setActivePreset: (id) => dayTimeSystem.setActivePreset(id, { transitionSec: 0 }),
    setCsmThresholdDeg: (deg) => dayTimeSystem.setCsmStaticUpdateAngleDeg(deg),
    setSkyCloudParams,
    getSkyCloudParams: () => JSON.parse(JSON.stringify(skyAndClouds)),
    saveActivePreset,
    getSnapshot: () => ({
      frame: dayTimeSystem.getFrameState(),
      presets: dayTimeSystem.listPresets(),
      diagnostics: dayTimeSystem.getDiagnostics(),
      skyAndClouds: JSON.parse(JSON.stringify(skyAndClouds)),
      savePath,
    }),
  };
}

/**
 * 将 DayTime 面板渲染进指定 DOM 容器。
 */
export function renderDayTimeEditorPanel(container, editorState, { onChange = null } = {}) {
  if (!container || !editorState) return;
  const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.createElement !== 'function') return;
  const el = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const snap = editorState.getSnapshot();
  const f = snap.frame;
  const csmIsZeroDc = f.staticShadowDrawCalls === 0;
  const emit = () => {
    renderDayTimeEditorPanel(container, editorState, { onChange });
    if (typeof onChange === 'function') onChange();
  };

  const quickDefs = [
    ['noon', '☀ 正午 12:30'],
    ['dusk', '🌇 黄昏 18:15'],
    ['night', '🌙 深夜 22:30'],
  ];

  const headEl = el('div', { className: 'ft-s2-head' },
    el('span', null, '☀ 昼夜曲线编辑器（多预设单激活 · 复用 ft-animation）'),
    el('span', { className: `ft-s2-badge ${csmIsZeroDc ? 'ok' : 'warn'}` },
      `静态 CSM: ${csmIsZeroDc ? '0-DC 静止节省' : `触发切片刷新 (${f.csmRefreshReason})`} · Δ${f.sunAngleDeltaSinceBakeDeg.toFixed(2)}° / 阈值 ${f.csmStaticUpdateAngleDeg}°`),
  );

  const rowPreset = el('div', { className: 'ft-s2-row' },
    el('label', null, '预设：'),
    el('select', {
      className: 'ft-s2-select',
      'data-dt-preset': '',
      onchange: (ev) => { editorState.setActivePreset(ev.target.value); emit(); },
    }, snap.presets.map((p) => el('option', { value: p.daytimeId, selected: Boolean(p.isActive) }, `${p.name} (${p.daytimeId})`))),
    el('span', { style: 'margin-left:8px;' }, '三时辰快切：'),
    quickDefs.map(([id, text]) => el('button', {
      type: 'button',
      className: `ft-ed-btn${f.anchorId === id ? ' active' : ''}`,
      'data-dt-quick': id,
      onclick: () => { editorState.jumpToAnchor(id); emit(); },
    }, text)),
    el('button', {
      type: 'button',
      className: 'ft-ed-btn amber',
      style: 'margin-left:auto;',
      'data-dt-save': '',
      onclick: () => { editorState.saveActivePreset(); },
    }, '💾 保存 .daytime.json'),
  );

  const rowSlider = el('div', { className: 'ft-s2-row' },
    el('span', { style: 'width:92px;font-family:monospace;' }, `24h: ${f.hour.toFixed(2)}h (${f.anchorLabel})`),
    el('input', {
      type: 'range', min: '0', max: '24', step: '0.05', value: f.hour.toFixed(2),
      'data-dt-slider': '', style: 'flex:1;',
      oninput: (ev) => { editorState.setTimeOfDay(Number(ev.target.value)); emit(); },
    }),
    el('span', { style: 'font-family:monospace;color:#93c5fd;' }, `Elev ${f.elevationDeg.toFixed(1)}° · Az ${f.azimuthDeg.toFixed(1)}° · Exp ${f.exposure.toFixed(2)}`),
  );

  const rowAnchors = el('div', { className: 'ft-s2-row', style: 'gap:4px;' },
    el('span', { style: 'color:#94a3b8;font-size:11px;' }, '6 锚点：'),
    Object.values(DAYTIME_ANCHORS).map((a) => el('button', {
      type: 'button',
      className: `ft-ed-btn${f.anchorId === a.id ? ' active' : ''}`,
      'data-dt-anchor': a.id,
      title: `${a.hour}h`,
      onclick: () => { editorState.jumpToAnchor(a.id); emit(); },
    }, `${a.label} ${a.hour}h`)),
  );

  const rowSky = el('div', { className: 'ft-s2-row', style: 'gap:8px;margin-top:4px;font-size:11px;flex-wrap:wrap;' },
    el('span', { style: 'color:#38bdf8;font-weight:600;' }, '☁ 天空与 1-Tap 远景云：'),
    el('label', null,
      `大气厚度 (${snap.skyAndClouds.atmosphereThickness.toFixed(2)}) `,
      el('input', {
        type: 'range', min: '0.2', max: '3.0', step: '0.05', value: String(snap.skyAndClouds.atmosphereThickness),
        'data-sky-atmo': '', style: 'width:72px;',
        oninput: (ev) => { editorState.setSkyCloudParams({ atmosphereThickness: Number(ev.target.value) }); emit(); },
      })),
    el('label', null,
      `穹顶投影 (${snap.skyAndClouds.domeProjection[0].toFixed(3)} / ${snap.skyAndClouds.domeProjection[1].toFixed(3)}) `,
      el('input', {
        type: 'range', min: '0.01', max: '0.08', step: '0.002', value: String(snap.skyAndClouds.domeProjection[0]),
        'data-sky-dome0': '', style: 'width:70px;',
        oninput: (ev) => {
          const cur = editorState.getSkyCloudParams();
          editorState.setSkyCloudParams({ domeProjection: [Number(ev.target.value), cur.domeProjection[1]] });
          emit();
        },
      })),
    el('label', null,
      `云量阈值 (${snap.skyAndClouds.cloudDistribution[0].toFixed(2)}) `,
      el('input', {
        type: 'range', min: '0.05', max: '0.55', step: '0.02', value: String(snap.skyAndClouds.cloudDistribution[0]),
        'data-sky-cloud-min': '', style: 'width:70px;',
        oninput: (ev) => {
          const cur = editorState.getSkyCloudParams();
          editorState.setSkyCloudParams({ cloudDistribution: [Number(ev.target.value), cur.cloudDistribution[1]] });
          emit();
        },
      })),
  );

  clearDomChildren(container);
  for (const node of [headEl, rowPreset, rowSlider, rowAnchors, rowSky]) {
    if (node) container.appendChild(node);
  }
}
