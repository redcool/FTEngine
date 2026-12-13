import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DAYTIME_ANCHORS,
  WEATHER_STATES,
  WASTELAND_DEFAULT_DAYTIME_PRESET,
  WASTELAND_TOXIC_DUSK_DAYTIME_PRESET,
  WASTELAND_DEFAULT_WEATHER_PRESET,
  validateDayTimePreset,
  validateWeatherPreset,
  createDayTimeSystem,
  createWeatherSystem,
} from '../world/weather-daytime/index.js';
import {
  createDayTimeEditorState,
  createWeatherEditorState,
  buildAudioAttenuationGizmo,
  createAudioInlineInspectorState,
  createEditorLayoutManager,
  createFolderOutlinerState,
  createMultiSceneWorldManager,
  createPlayModeSessionManager,
  createInspectorContextRegistry,
  createFtEditorCommandBridge,
  validateEditorSavePath,
  createEditorSaveBridge,
} from '../editor/index.js';
import { INTERACTIVE_FIELD_KERNELS, createLocalInteractiveField2D } from '../rendering/interactive-field/index.js';
import { createProceduralFoliageScatterer } from '../rendering/foliage/ProceduralFoliageScatterer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('Stage2-1: 独立运行期 weather-daytime/ 零 ft-editor 反向依赖 + DayTimeSystem 多预设单激活 + 6 锚点 + 静态 CSM 0-DC 阈值', () => {
  // 1. 物理分离与零 DOM 静态审计
  const wdDir = path.join(ENGINE_ROOT, 'world', 'weather-daytime');
  for (const file of fs.readdirSync(wdDir)) {
    if (!file.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(wdDir, file), 'utf8');
    assert.equal(/ft-editor/i.test(src), false, `weather-daytime/${file} must NEVER reference ft-editor`);
    assert.equal(/\bdocument\b|\bwindow\b/.test(src), false, `weather-daytime/${file} must be zero-DOM runtime`);
  }
  const rootIndexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.equal(/from\s+['"][^'"]*ft-editor/.test(rootIndexSrc), false, 'FTEngine/index.js must NEVER statically import ft-editor');

  assert.equal(validateDayTimePreset(WASTELAND_DEFAULT_DAYTIME_PRESET).valid, true);
  assert.equal(validateDayTimePreset(WASTELAND_TOXIC_DUSK_DAYTIME_PRESET).valid, true);

  // 2. DayTimeSystem 多预设单激活 + 6 锚点 + Phase C 静态 CSM 太阳角度阈值保护
  const csmEvents = [];
  const dtSys = createDayTimeSystem({
    initialHour: 12.5,
    onCsmStaticRefresh: (ev) => csmEvents.push(ev),
  });
  assert.equal(dtSys.getDiagnostics().activePresetCount, 1);
  assert.equal(dtSys.getDiagnostics().registeredPresetCount, 2);
  assert.equal(dtSys.getDiagnostics().evaluatorRuntimeAllocations, 0);

  // 微调 0.04 小时（太阳角度变化 < 3° 且在同一 noon 锚点内）→ 静态 CSM 严格 0 DrawCall！
  const tinyMove = dtSys.setTimeOfDay(12.54);
  assert.equal(tinyMove.staticShadowDrawCalls, 0, `Expected 0 static CSM DC for <3° shift, got ${tinyMove.staticShadowDrawCalls}`);
  assert.equal(tinyMove.csmRefreshReason, 'none');

  // 跨锚点或大幅移动 >= 3° → 触发静态 CSM 切片刷新
  const duskFrame = dtSys.jumpToAnchor('dusk');
  assert.equal(duskFrame.anchorId, 'dusk');
  assert.equal(duskFrame.staticShadowDrawCalls, 1);
  assert.ok(duskFrame.sunColor[0] > duskFrame.sunColor[2], 'Dusk sun should be warm golden/orange');

  const nightFrame = dtSys.jumpToAnchor('night');
  assert.equal(nightFrame.isNightMoon, true);
  assert.equal(Object.keys(DAYTIME_ANCHORS).length, 6);

  // 多预设单激活平滑切换
  dtSys.setActivePreset('wasteland_toxic_dusk', { transitionSec: 2.0 });
  dtSys.update(1.0);
  assert.equal(dtSys.getDiagnostics().activePresetId, 'wasteland_toxic_dusk');
  assert.equal(dtSys.getDiagnostics().activePresetCount, 1);
  assert.ok(csmEvents.length >= 3);

  dtSys.dispose();
});

test('Stage2-2: WeatherSystem 雨雪风雷 5 态 + 转移表确定性 + 湿润/积雪/全局风/Wave雨涟漪/雷电 ft-animation 曲线 + gameplayModifiers 广播', () => {
  assert.equal(validateWeatherPreset(WASTELAND_DEFAULT_WEATHER_PRESET).valid, true);

  const waveField = createLocalInteractiveField2D({ kernel: INTERACTIVE_FIELD_KERNELS.WAVE, resolution: 128, worldSizeMeters: 32 });
  const scatterer = createProceduralFoliageScatterer({ maxRadiusMeters: 20, fadeStartMeters: 16, maxInstances: 512 });

  const modEvents = [];
  const wxEvents = [];
  const wx = createWeatherSystem({
    seed: 424242,
    mobilePowerSave: true,
    waveField,
    foliageScatterer: scatterer,
    onGameplayModifiersChanged: (e) => modEvents.push(e),
    onWeatherEvent: (e) => wxEvents.push(e),
  });

  // 1. 雨天：驱动湿润压暗降糙 + 移动省电关法线提示 + 向 Wave 场注入雨滴涟漪 + 玩法修正广播
  wx.setWeather(WEATHER_STATES.RAIN, { instant: true });
  for (let i = 0; i < 60; i += 1) wx.update(1 / 30);
  const rainFrame = wx.getFrameState();
  assert.ok(rainFrame.wetness >= 0.85);
  assert.equal(rainFrame.mobileNoNormalFallback, true);
  assert.ok(wx.getDiagnostics().totalRainRipplesInjected > 0);
  assert.ok(rainFrame.gameplayModifiers.enemyPatrolRateScale < 0.8);
  assert.ok(rainFrame.gameplayModifiers.playerExploreSenseScale > 1.1);
  assert.ok(modEvents.length >= 1);

  // 2. 雪天：驱动 snowCoverage 与 snowNormalYThreshold（每步 <=0.25s 推进至 1.0s 中间过渡态）
  wx.setWeather(WEATHER_STATES.SNOW, { instant: false, transitionSec: 2.0 });
  for (let i = 0; i < 4; i += 1) wx.update(0.25);
  assert.ok(wx.getFrameState().snowCoverage > 0.2 && wx.getFrameState().snowCoverage < 0.85);
  for (let i = 0; i < 5; i += 1) wx.update(0.25);
  assert.ok(wx.getFrameState().snowCoverage >= 0.88);
  assert.ok(wx.getFrameState().snowNormalYThreshold <= 0.65);

  // 3. 风场同步直驱 Phase C ProceduralFoliageScatterer
  wx.setWeather(WEATHER_STATES.WIND, { instant: true });
  wx.update(0.1);
  assert.ok(scatterer.getStats().windState.windStrength >= 1.3);

  // 4. 雷电：复用 ft-animation 执行曝光脉冲曲线并触发雷声延迟事件
  wx.setWeather(WEATHER_STATES.THUNDER, { instant: true });
  const strike = wx.triggerThunder();
  assert.ok(strike.exposureBoost > 1.0, `Expected thunder exposure boost > 1.0, got ${strike.exposureBoost}`);
  for (let i = 0; i < 30; i += 1) wx.update(1 / 30);
  assert.ok(wxEvents.some((e) => e.type === 'thunder_clap_audio'));
  assert.equal(wx.getDiagnostics().thunderEvaluatorAllocations, 0);

  // 5. 同一种子转移表抽样 100% 确定性
  const wxA = createWeatherSystem({ seed: 9999 });
  const wxB = createWeatherSystem({ seed: 9999 });
  assert.equal(wxA.pickNextWeatherByTransitionTable(), wxB.pickNextWeatherByTransitionTable());

  wx.dispose();
  wxA.dispose();
  wxB.dispose();
  waveField.dispose();
});

test('Stage2-3: DayTime/Weather/AudioInlineInspectorPanel 内联小编辑器 + 3D 衰减球 Gizmo + 九目录保存白名单', async () => {
  // 1. 保存白名单校验（新增 daytime / weather / audio，并拦截穿越与绝对盘符）
  assert.equal(validateEditorSavePath('content/data/daytime/wasteland_default.daytime.json', 'daytime').valid, true);
  assert.equal(validateEditorSavePath('content/data/weather/wasteland_weather.weather.json', 'weather').valid, true);
  assert.equal(validateEditorSavePath('content/data/audio/sfx_gen.audio.json', 'audio').valid, true);
  assert.equal(validateEditorSavePath('content/data/audio/../evil.audio.json', 'audio').valid, false);
  assert.equal(validateEditorSavePath('H:/evil/a.weather.json', 'weather').valid, false);

  const saved = [];
  const saveBridge = createEditorSaveBridge({
    fetchImpl: async (_url, init) => {
      saved.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  // 2. DayTime & Weather 编辑器控制器保存
  const dtSys = createDayTimeSystem();
  const dtEd = createDayTimeEditorState({ dayTimeSystem: dtSys, saveBridge });
  dtEd.jumpToAnchor('dusk');
  assert.equal((await dtEd.saveActivePreset()).saved, true);

  const wxSys = createWeatherSystem();
  const wxEd = createWeatherEditorState({ weatherSystem: wxSys, saveBridge });
  wxEd.setWeather('rain', { instant: true });
  wxEd.setTransitionWeight('rain', 'thunder', 0.4);
  assert.equal((await wxEd.savePreset()).saved, true);

  // 3. AudioInlineInspectorPanel（严格内联零独立大窗 + 3D refDist/maxDist 衰减球 Gizmo + 无头安全试听）
  const audioEd = createAudioInlineInspectorState({
    initialCue: {
      cueId: 'sfx_diesel_gen',
      bus: 'Ambient',
      volume: 0.75,
      pitchJitter: [0.95, 1.05],
      spatial3d: { enabled: true, refDist: 5, maxDist: 22 },
    },
    saveBridge,
  });
  assert.equal(audioEd.inlineOnly, true);
  const audRes = audioEd.audition();
  assert.equal(audRes.played, true);
  const gizmo = buildAudioAttenuationGizmo(
    { id: 'gen_01', transform: { position: [4, 1, -6] } },
    audioEd.getCue()
  );
  assert.equal(gizmo.inlineOnly, true);
  assert.equal(gizmo.innerSphere.radius, 5);
  assert.equal(gizmo.outerSphere.radius, 22);
  assert.equal((await audioEd.saveAudioCue()).saved, true);
  assert.deepEqual(saved.map((s) => s.kind), ['daytime', 'weather', 'audio']);

  dtSys.dispose();
  wxSys.dispose();
});

test('Stage2-4: window.__ftEditor 新增 Stage 2 指令（setTimeOfDay/jumpDayTimeAnchor/setWeather/triggerThunder/inspectAudioCue）', async () => {
  const layoutManager = createEditorLayoutManager();
  const outliner = createFolderOutlinerState();
  const worldManager = createMultiSceneWorldManager({
    manifest: { worldId: 's2_world', subScenes: [{ id: 'main', path: 'content/data/scenes/main.scene.json' }] },
  });
  worldManager.addEntityToActiveScene({
    id: 'radio_tower_audio',
    name: '广播塔音源',
    type: 'audio',
    folderId: 'folder_audio',
    transform: { position: [6, 1.5, -4] },
    components: {
      audio: { cueId: 'amb_radio_static', bus: 'Ambient', volume: 0.9, spatial3d: { enabled: true, refDist: 4.5, maxDist: 18 } },
    },
  });
  for (const e of worldManager.getAllEntities()) outliner.registerEntity(e);

  const dayTimeSystem = createDayTimeSystem();
  const weatherSystem = createWeatherSystem();
  const audioInspectorState = createAudioInlineInspectorState();
  const contextRegistry = createInspectorContextRegistry();
  const playSessionManager = createPlayModeSessionManager({
    captureWorldSnapshot: () => ({ entities: worldManager.getAllEntities() }),
    restoreWorldSnapshot: () => {},
  });

  const bridge = createFtEditorCommandBridge({
    layoutManager,
    worldManager,
    outlinerState: outliner,
    playSessionManager,
    dayTimeSystem,
    weatherSystem,
    audioInspectorState,
    contextRegistry,
  });

  assert.equal(bridge.setTimeOfDay(18.25).anchorId, 'dusk');
  assert.equal(bridge.jumpDayTimeAnchor('night').isNightMoon, true);
  assert.equal(bridge.setWeather('rain').currentState, 'rain');
  assert.ok(bridge.triggerThunder().exposureBoost > 1.0);
  const inspected = bridge.inspectAudioCue('radio_tower_audio');
  assert.equal(inspected.inlineOnly, true);
  assert.equal(inspected.cue.cueId, 'amb_radio_static');
  assert.equal(inspected.gizmo.outerSphere.radius, 18);

  // 通过 dispatch(cmd) 统一路由调用
  assert.equal(bridge.dispatch({ type: 'jumpDayTimeAnchor', anchor: 'noon' }).anchorId, 'noon');
  assert.equal(bridge.dispatch({ type: 'setWeather', state: 'snow' }).currentState, 'snow');

  const diag = bridge.getDiagnostics();
  assert.equal(diag.dayTime.anchorId, 'noon');
  assert.equal(diag.weather.currentState, 'snow');
  assert.equal(diag.audioCue.cueId, 'amb_radio_static');

  dayTimeSystem.dispose();
  weatherSystem.dispose();
});

test('Stage2-5: 4 轮高频昼夜/天气切态零 GC 稳定性（+0/+0）与零 readPixels/mapAsync 静态红线审计', () => {
  const dtSys = createDayTimeSystem();
  const wxSys = createWeatherSystem();
  const states = ['clear', 'rain', 'snow', 'wind', 'thunder'];

  for (let round = 0; round < 4; round += 1) {
    for (let i = 0; i < states.length; i += 1) {
      dtSys.setTimeOfDay((round * 6 + i * 2.5) % 24);
      wxSys.setWeather(states[i], { instant: false, transitionSec: 0.5 });
      if (states[i] === 'thunder') wxSys.triggerThunder();
      for (let f = 0; f < 10; f += 1) {
        dtSys.update(1 / 30);
        wxSys.update(1 / 30);
      }
    }
  }
  assert.equal(dtSys.getDiagnostics().evaluatorRuntimeAllocations, 0);
  assert.equal(wxSys.getDiagnostics().thunderEvaluatorAllocations, 0);

  // 静态审计 Stage 2 全部新增文件零 .readPixels( / .mapAsync(
  const files = [
    path.join(ENGINE_ROOT, 'world', 'weather-daytime', 'WeatherDaytimePresets.js'),
    path.join(ENGINE_ROOT, 'world', 'weather-daytime', 'DayTimeSystem.js'),
    path.join(ENGINE_ROOT, 'world', 'weather-daytime', 'WeatherSystem.js'),
    path.join(ENGINE_ROOT, 'editor', 'DayTimeEditorPanel.js'),
    path.join(ENGINE_ROOT, 'editor', 'WeatherEditorPanel.js'),
    path.join(ENGINE_ROOT, 'editor', 'AudioInlineInspectorPanel.js'),
  ];
  for (const fp of files) {
    const src = fs.readFileSync(fp, 'utf8');
    assert.equal(/\.readPixels\s*\(|\.mapAsync\s*\(/.test(src), false, `Forbidden GPU readback in ${fp}`);
  }

  dtSys.dispose();
  wxSys.dispose();
});
