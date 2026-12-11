// WeatherEditorPanel.js — FTEditor v2.0 Stage 2 雨雪风雷天气编辑器面板（直连独立运行期 weather-daytime/WeatherSystem）。
// 功能：Clear/Rain/Snow/Wind/Thunder 一键试看 + 转移概率表权重编辑 + wetness/snowNormalY/windStrength 滑块 + 雷电测试 + 只读 gameplayModifiers JSON + *.weather.json 保存。

import { WEATHER_STATES } from '../world/weather-daytime/WeatherDaytimePresets.js';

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
  const snap = editorState.getSnapshot();
  const f = snap.frame;
  const curRow = snap.transitions[f.currentState] || {};

  const stateLabels = {
    clear: '☀ Clear 晴',
    rain: '🌧 Rain 雨',
    snow: '❄ Snow 雪',
    wind: '💨 Wind 风',
    thunder: '⚡ Thunder 雷暴',
  };

  const stateBtns = Object.values(WEATHER_STATES)
    .map(
      (st) =>
        `<button class="ft-ed-btn ${f.currentState === st ? 'active' : ''}" data-wx-state="${st}">${stateLabels[st] || st}</button>`
    )
    .join('');

  const transChips = Object.values(WEATHER_STATES)
    .map(
      (to) =>
        `<span class="ft-wx-chip">${to}: <input type="number" min="0" max="1" step="0.05" value="${Number(curRow[to] ?? 0).toFixed(2)}" data-wx-tr="${to}" style="width:44px;background:#0d131c;color:#e2e8f0;border:1px solid #334155;border-radius:3px;padding:1px 3px;font-size:10.5px;" /></span>`
    )
    .join('');

  container.innerHTML = `
    <div class="ft-s2-head">
      <span>🌦 天气编辑器（雨雪风雷 + 转移表 + 纯数据 gameplayModifiers 广播）</span>
      <span class="ft-s2-badge ok">当前态: ${f.currentState.toUpperCase()} · 闪电曝光 +${f.thunderExposureBoost.toFixed(2)}</span>
    </div>
    <div class="ft-s2-grid">
      <div>
        <div class="ft-s2-row" style="gap:5px;">
          ${stateBtns}
          <button class="ft-ed-btn amber" data-wx-thunder>⚡ 触发雷电脉冲</button>
          <button class="ft-ed-btn amber" style="margin-left:auto;" data-wx-save>💾 保存 .weather.json</button>
        </div>
        <div class="ft-s2-row">
          <label>湿润 wetness: ${f.wetness.toFixed(2)}</label>
          <input type="range" min="0" max="1" step="0.02" value="${f.wetness.toFixed(2)}" data-wx-param="wetness" style="width:110px;" />
          <label>积雪 snow: ${f.snowCoverage.toFixed(2)}</label>
          <input type="range" min="0" max="1" step="0.02" value="${f.snowCoverage.toFixed(2)}" data-wx-param="snowCoverage" style="width:110px;" />
          <label>风力 wind: ${f.windStrength.toFixed(2)}</label>
          <input type="range" min="0" max="2" step="0.05" value="${f.windStrength.toFixed(2)}" data-wx-param="windStrength" style="width:110px;" />
        </div>
        <div class="ft-s2-row" style="gap:6px;flex-wrap:wrap;">
          <span style="color:#94a3b8;font-size:11px;">转移概率 (${f.currentState}→):</span>
          ${transChips}
        </div>
      </div>
      <div class="ft-wx-mod-box">
        <div style="font-size:10.5px;color:#7dd3fc;margin-bottom:4px;font-weight:700;">gameplayModifiers 实时广播（只读）</div>
        <pre style="font-family:monospace;font-size:10.5px;line-height:1.4;color:#d1fae5;margin:0;">${JSON.stringify(f.gameplayModifiers, null, 2)}</pre>
      </div>
    </div>
  `;

  const emit = () => {
    renderWeatherEditorPanel(container, editorState, { onChange });
    if (typeof onChange === 'function') onChange();
  };

  container.querySelectorAll('[data-wx-state]').forEach((btn) => {
    btn.addEventListener('click', () => {
      editorState.setWeather(btn.getAttribute('data-wx-state'), { instant: true });
      emit();
    });
  });
  container.querySelector('[data-wx-thunder]')?.addEventListener('click', () => {
    editorState.triggerThunder();
    emit();
  });
  container.querySelectorAll('[data-wx-param]').forEach((inp) => {
    inp.addEventListener('input', (ev) => {
      const key = inp.getAttribute('data-wx-param');
      editorState.patchCurrentStateParams({ [key]: Number(ev.target.value) });
      emit();
    });
  });
  container.querySelectorAll('[data-wx-tr]').forEach((inp) => {
    inp.addEventListener('change', (ev) => {
      editorState.setTransitionWeight(f.currentState, inp.getAttribute('data-wx-tr'), Number(ev.target.value));
      emit();
    });
  });
  container.querySelector('[data-wx-save]')?.addEventListener('click', () => {
    editorState.savePreset();
  });
}
