// DayTimeEditorPanel.js — FTEditor v2.0 Stage 2 昼夜编辑器面板（直连独立运行期 weather-daytime/DayTimeSystem）。
// 仅开发态按需加载；正式包剥离 ft-editor/ 后 weather-daytime/ 照常运行。
// 功能：24h 实时拖动时间条 + 6 时段锚点标记 + 一键三时辰快切（正午/黄昏/深夜）+ 多预设下拉切换 + 静态 CSM 0-DC 阈值状态显示 + *.daytime.json 原子保存。

import { DAYTIME_ANCHORS } from '../weather-daytime/WeatherDaytimePresets.js';

export const QUICK_DAYTIME_ANCHORS = Object.freeze(['noon', 'dusk', 'night']);

/**
 * 创建昼夜编辑器控制器（纯逻辑可 100% Node 单测）。
 */
export function createDayTimeEditorState({
  dayTimeSystem,
  saveBridge = null,
  targetPath = 'content/data/daytime/wasteland_default.daytime.json',
} = {}) {
  if (!dayTimeSystem) throw new Error('createDayTimeEditorState 需要传入 dayTimeSystem');
  let savePath = String(targetPath || 'content/data/daytime/wasteland_default.daytime.json');

  async function saveActivePreset(relPath = savePath) {
    const id = dayTimeSystem.getFrameState().activePresetId;
    savePath = String(relPath || `content/data/daytime/${id}.daytime.json`);
    const jsonText = dayTimeSystem.exportActivePresetJson();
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
    setTimeOfDay: (h) => dayTimeSystem.setTimeOfDay(h),
    jumpToAnchor: (a) => dayTimeSystem.jumpToAnchor(a),
    setActivePreset: (id) => dayTimeSystem.setActivePreset(id, { transitionSec: 0 }),
    setCsmThresholdDeg: (deg) => dayTimeSystem.setCsmStaticUpdateAngleDeg(deg),
    saveActivePreset,
    getSnapshot: () => ({
      frame: dayTimeSystem.getFrameState(),
      presets: dayTimeSystem.listPresets(),
      diagnostics: dayTimeSystem.getDiagnostics(),
      savePath,
    }),
  };
}

/**
 * 将 DayTime 面板渲染进指定 DOM 容器。
 */
export function renderDayTimeEditorPanel(container, editorState, { onChange = null } = {}) {
  if (!container || !editorState) return;
  const snap = editorState.getSnapshot();
  const f = snap.frame;
  const csmIsZeroDc = f.staticShadowDrawCalls === 0;

  const anchorChips = Object.values(DAYTIME_ANCHORS)
    .map(
      (a) =>
        `<button class="ft-ed-btn ${f.anchorId === a.id ? 'active' : ''}" data-dt-anchor="${a.id}" title="${a.hour}h">${a.label} ${a.hour}h</button>`
    )
    .join('');

  container.innerHTML = `
    <div class="ft-s2-head">
      <span>☀ 昼夜曲线编辑器（多预设单激活 · 复用 ft-animation）</span>
      <span class="ft-s2-badge ${csmIsZeroDc ? 'ok' : 'warn'}">
        静态 CSM: ${csmIsZeroDc ? '0-DC 静止节省' : `触发切片刷新 (${f.csmRefreshReason})`} · Δ${f.sunAngleDeltaSinceBakeDeg.toFixed(2)}° / 阈值 ${f.csmStaticUpdateAngleDeg}°
      </span>
    </div>
    <div class="ft-s2-row">
      <label>预设：</label>
      <select class="ft-s2-select" data-dt-preset>
        ${snap.presets.map((p) => `<option value="${p.daytimeId}" ${p.isActive ? 'selected' : ''}>${p.name} (${p.daytimeId})</option>`).join('')}
      </select>
      <span style="margin-left:8px;">三时辰快切：</span>
      <button class="ft-ed-btn ${f.anchorId === 'noon' ? 'active' : ''}" data-dt-quick="noon">☀ 正午 12:30</button>
      <button class="ft-ed-btn ${f.anchorId === 'dusk' ? 'active' : ''}" data-dt-quick="dusk">🌇 黄昏 18:15</button>
      <button class="ft-ed-btn ${f.anchorId === 'night' ? 'active' : ''}" data-dt-quick="night">🌙 深夜 22:30</button>
      <button class="ft-ed-btn amber" style="margin-left:auto;" data-dt-save>💾 保存 .daytime.json</button>
    </div>
    <div class="ft-s2-row">
      <span style="width:92px;font-family:monospace;">24h: ${f.hour.toFixed(2)}h (${f.anchorLabel})</span>
      <input type="range" min="0" max="24" step="0.05" value="${f.hour.toFixed(2)}" data-dt-slider style="flex:1;" />
      <span style="font-family:monospace;color:#93c5fd;">Elev ${f.elevationDeg.toFixed(1)}° · Az ${f.azimuthDeg.toFixed(1)}° · Exp ${f.exposure.toFixed(2)}</span>
    </div>
    <div class="ft-s2-row" style="gap:4px;">
      <span style="color:#94a3b8;font-size:11px;">6 锚点：</span>
      ${anchorChips}
    </div>
  `;

  const emit = () => {
    renderDayTimeEditorPanel(container, editorState, { onChange });
    if (typeof onChange === 'function') onChange();
  };

  container.querySelector('[data-dt-preset]')?.addEventListener('change', (ev) => {
    editorState.setActivePreset(ev.target.value);
    emit();
  });
  container.querySelector('[data-dt-slider]')?.addEventListener('input', (ev) => {
    editorState.setTimeOfDay(Number(ev.target.value));
    emit();
  });
  container.querySelectorAll('[data-dt-quick], [data-dt-anchor]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-dt-quick') || btn.getAttribute('data-dt-anchor');
      editorState.jumpToAnchor(id);
      emit();
    });
  });
  container.querySelector('[data-dt-save]')?.addEventListener('click', () => {
    editorState.saveActivePreset();
  });
}
