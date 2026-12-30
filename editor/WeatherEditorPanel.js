// WeatherEditorPanel.js — FTEditor v2.0 Stage 2 雨雪风雷天气编辑器面板（直连独立运行期 weather-daytime/WeatherSystem）。
// 功能：Clear/Rain/Snow/Wind/Thunder 一键试看 + 转移概率表权重编辑 + wetness/snowNormalY/windStrength 滑块 + 雷电测试 + 只读 gameplayModifiers JSON + *.weather.json 保存。

import { WEATHER_STATES } from '../world/weather-daytime/WeatherDaytimePresets.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

/**
 * 创建天气编辑器状态控制器（纯逻辑可 100% Node 单测）。
 */
export function createWeatherEditorState({
  weatherSystem,
  saveBridge = null,
  targetPath = 'content/data/weather/wasteland_weather.weather.json',
} = {}) {
  if (!weatherSystem) throw new Error('createWeatherEditorState 需要传入 weatherSystem');
  let savePath = String(targetPath || 'content/data/weather/wasteland_weather.weather.json');

  async function savePreset(relPath = savePath) {
    const id = weatherSystem.config.weatherSetId || 'wasteland_weather';
    savePath = String(relPath || `content/data/weather/${id}.weather.json`);
    const jsonText = weatherSystem.exportPresetJson();
    if (saveBridge && typeof saveBridge.saveDocument === 'function') {
      return saveBridge.saveDocument({
        targetPath: savePath,
        content: jsonText,
        kind: 'weather',
      });
    }
    return { saved: false, mode: 'memory_only', path: savePath, jsonText };
  }

  return {
    weatherSystem,
    setWeather: (st, opts = { instant: true }) => weatherSystem.setWeather(st, opts),
    triggerThunder: () => weatherSystem.triggerThunder(),
    setTransitionWeight: (from, to, w) => weatherSystem.setTransitionWeight(from, to, w),
    patchCurrentStateParams: (patch) => weatherSystem.patchStateParams(weatherSystem.getFrameState().currentState, patch),
    savePreset,
    getSnapshot: () => ({
      frame: weatherSystem.getFrameState(),
      transitions: weatherSystem.config.transitions,
      diagnostics: weatherSystem.getDiagnostics(),
      savePath,
    }),
  };
}

/**
 * 将 Weather 编辑器面板渲染进指定 DOM 容器。
 */
export function renderWeatherEditorPanel(container, editorState, { onChange = null } = {}) {
  if (!container || !editorState) return;
  const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.createElement !== 'function') return;
  const el = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const snap = editorState.getSnapshot();
  const f = snap.frame;
  const curRow = snap.transitions[f.currentState] || {};
  const emit = () => {
    renderWeatherEditorPanel(container, editorState, { onChange });
    if (typeof onChange === 'function') onChange();
  };

  const stateLabels = {
    clear: '☀ Clear 晴',
    rain: '🌧 Rain 雨',
    snow: '❄ Snow 雪',
    wind: '💨 Wind 风',
    thunder: '⚡ Thunder 雷暴',
  };

  const paramDefs = [
    ['wetness', `湿润 wetness: ${f.wetness.toFixed(2)}`, '0', '1', '0.02', f.wetness.toFixed(2)],
    ['snowCoverage', `积雪 snow: ${f.snowCoverage.toFixed(2)}`, '0', '1', '0.02', f.snowCoverage.toFixed(2)],
    ['windStrength', `风力 wind: ${f.windStrength.toFixed(2)}`, '0', '2', '0.05', f.windStrength.toFixed(2)],
  ];

  const headEl = el('div', { className: 'ft-s2-head' },
    el('span', null, '🌦 天气编辑器（雨雪风雷 + 转移表 + 纯数据 gameplayModifiers 广播）'),
    el('span', { className: 'ft-s2-badge ok' }, `当前态: ${f.currentState.toUpperCase()} · 闪电曝光 +${f.thunderExposureBoost.toFixed(2)}`),
  );

  const gridEl = el('div', { className: 'ft-s2-grid' },
    el('div', null,
      el('div', { className: 'ft-s2-row', style: 'gap:5px;' },
        Object.values(WEATHER_STATES).map((st) => el('button', {
          type: 'button',
          className: `ft-ed-btn${f.currentState === st ? ' active' : ''}`,
          'data-wx-state': st,
          onclick: () => { editorState.setWeather(st, { instant: true }); emit(); },
        }, stateLabels[st] || st)),
        el('button', {
          type: 'button', className: 'ft-ed-btn amber', 'data-wx-thunder': '',
          onclick: () => { editorState.triggerThunder(); emit(); },
        }, '⚡ 触发雷电脉冲'),
        el('button', {
          type: 'button', className: 'ft-ed-btn amber', style: 'margin-left:auto;', 'data-wx-save': '',
          onclick: () => { editorState.savePreset(); },
        }, '💾 保存 .weather.json'),
      ),
      el('div', { className: 'ft-s2-row' },
        paramDefs.flatMap(([key, lbl, min, max, step, val]) => [
          el('label', null, lbl),
          el('input', {
            type: 'range', min, max, step, value: val, 'data-wx-param': key, style: 'width:110px;',
            oninput: (ev) => { editorState.patchCurrentStateParams({ [key]: Number(ev.target.value) }); emit(); },
          }),
        ]),
      ),
      el('div', { className: 'ft-s2-row', style: 'gap:6px;flex-wrap:wrap;' },
        el('span', { style: 'color:#94a3b8;font-size:11px;' }, `转移概率 (${f.currentState}→):`),
        Object.values(WEATHER_STATES).map((to) => el('span', { className: 'ft-wx-chip' },
          `${to}: `,
          el('input', {
            type: 'number', min: '0', max: '1', step: '0.05', value: Number(curRow[to] ?? 0).toFixed(2),
            'data-wx-tr': to,
            style: 'width:44px;background:#0d131c;color:#e2e8f0;border:1px solid #334155;border-radius:3px;padding:1px 3px;font-size:10.5px;',
            onchange: (ev) => { editorState.setTransitionWeight(f.currentState, to, Number(ev.target.value)); emit(); },
          }),
        )),
      ),
    ),
    el('div', { className: 'ft-wx-mod-box' },
      el('div', { style: 'font-size:10.5px;color:#7dd3fc;margin-bottom:4px;font-weight:700;' }, 'gameplayModifiers 实时广播（只读）'),
      el('pre', { style: 'font-family:monospace;font-size:10.5px;line-height:1.4;color:#d1fae5;margin:0;' }, JSON.stringify(f.gameplayModifiers, null, 2)),
    ),
  );

  clearDomChildren(container);
  for (const node of [headEl, gridEl]) {
    if (node) container.appendChild(node);
  }
}
