// Decision165V0920MinimalBarAndLights.test.mjs — 决策 #165 Wave 1：v0920 极简顶栏(21000) / GPU使用率% / 多平行光 / 360°自由旋转 / 点聚光Enabled单测（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeEstimatedGpuUtilPct,
  syncSteadyThermalStatusBar,
} from '../examples/v0920-helper/V0920StatisticsPanel.js';
import {
  FT_LIGHT_TYPES,
  createV0920UnifiedLightsStore,
  eulerDegToSunDirection,
} from '../examples/v0920-helper/V0920UnifiedLightsStore.js';
import { buildV0920GizmoLightList } from '../examples/v0920-helper/V0920LightGizmoBridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const V0920_PATH = path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html');
const STATS_PATH = path.join(ENGINE_ROOT, 'examples/v0920-helper/V0920StatisticsPanel.js');
const STORE_PATH = path.join(ENGINE_ROOT, 'examples/v0920-helper/V0920UnifiedLightsStore.js');
const BRIDGE_PATH = path.join(ENGINE_ROOT, 'examples/v0920-helper/V0920LightGizmoBridge.js');
const TOPBAR_PATH = path.join(ENGINE_ROOT, 'examples/v0920-helper/V0920TopBarAndMenus.js');
const SELF_PATH = fileURLToPath(import.meta.url);

test('D165-C2: syncSteadyThermalStatusBar 在无上限烤机与 60/120Hz 护温档实时输出估算 GPU 使用率 %', () => {
  const bar = { style: {}, dataset: {}, textContent: '' };

  // 无上限烤机 + 真实硬件时间戳（1.8ms / 2.08ms ≈ 87%）
  const uncapHw = syncSteadyThermalStatusBar(bar, {
    pacingMode: 'uncapped', highLoad: false, hwGpuMs: 1.8, realFps: 480, frameMs: 2.08,
  });
  assert.equal(bar.style.display, 'flex');
  assert.equal(uncapHw.estimated, false);
  assert.ok(uncapHw.gpuUtilPct >= 85 && uncapHw.gpuUtilPct <= 89, `实测占空比应约 87%，实得 ${uncapHw.gpuUtilPct}`);
  assert.ok(bar.textContent.includes('GPU 使用率') && bar.textContent.includes('%') && bar.textContent.includes('480 FPS'), `无上限文案须含 GPU 使用率 %: ${bar.textContent}`);
  assert.equal(bar.dataset.gpuUtilPct, String(uncapHw.gpuUtilPct));

  // 无上限高负载告警态
  const uncapHigh = syncSteadyThermalStatusBar(bar, {
    pacingMode: 'uncapped', highLoad: true, hwGpuMs: 5.4, realFps: 175, frameMs: 5.71,
  });
  assert.equal(uncapHigh.state, 'high_load');
  assert.ok(uncapHigh.gpuUtilPct >= 90 && bar.textContent.includes(`${uncapHigh.gpuUtilPct}%`));

  // 无硬件时间戳兜底估算（诚实注明估算 + 输出 %）
  const uncapEst = syncSteadyThermalStatusBar(bar, { pacingMode: 'uncapped', highLoad: false, hwGpuMs: 0, realFps: 240 });
  assert.equal(uncapEst.estimated, true);
  assert.ok(uncapEst.gpuUtilPct >= 70 && uncapEst.gpuUtilPct <= 100);
  assert.ok(bar.textContent.includes('GPU 使用率') && bar.textContent.includes('%') && bar.textContent.includes('估算'));

  // 60Hz / 120Hz 护温档同样附带紧凑 GPU %
  const eco = syncSteadyThermalStatusBar(bar, { pacingMode: 'vsync_60', hwGpuMs: 2.4, realFps: 60, frameMs: 16.67 });
  assert.equal(eco.gpuUtilPct, 14);
  assert.ok(bar.textContent.includes('GPU 14%'));
  const bal = syncSteadyThermalStatusBar(bar, { pacingMode: 'paced_120', hwGpuMs: 2.5, realFps: 120, frameMs: 8.33 });
  assert.equal(bal.gpuUtilPct, 30);
  assert.ok(bar.textContent.includes('GPU 30%'));

  const direct = computeEstimatedGpuUtilPct({ pacingMode: 'uncapped', hwGpuMs: 4.0, frameMs: 4.0 });
  assert.equal(direct.pct, 100);
});

test('D165-C3/C4: V0920UnifiedLightsStore 无 [-10,85] 截断 360° 自由旋转 + 4 平行光全量列出 + 无多余上限 + Enabled 过滤', () => {
  const store = createV0920UnifiedLightsStore();
  const [d1] = store.resetForScene('ue5_canyon_original');

  // 360° 任意角度旋转不回弹、不截断（Pitch = -60° / 120° / 200° / -150°）
  for (const [pitch, yaw, roll] of [[-60, 45, 0], [120, -30, 15], [200, 175, -20], [-150, 310, 5]]) {
    const upd = store.updateLight(d1.id, { rotationDeg: [pitch, yaw, roll] });
    assert.deepEqual(upd.rotationDeg, [pitch, yaw, roll], `旋转 [${pitch},${yaw},${roll}] 不得被截断`);
    assert.equal(upd.elevationDeg, Number((-pitch).toFixed(2)), 'elevationDeg 不得折叠回 [-10, 85]');
    const expectDir = eulerDegToSunDirection([pitch, yaw, roll]);
    for (let i = 0; i < 3; i += 1) {
      assert.ok(Math.abs(upd.direction[i] - expectDir[i]) < 1e-6);
    }
  }
  // 校验 120° 与 60° 朝向相反（未发生 asin 折叠）
  const dirAt120 = store.updateLight(d1.id, { elevationDeg: 120, azimuthDeg: 0 });
  const dirAt60 = store.updateLight(d1.id, { elevationDeg: 60, azimuthDeg: 0 });
  assert.ok(dirAt120.direction[0] < -0.4 && dirAt60.direction[0] > 0.4, '120° 仰角应越过天顶指向反侧半球而非折回 60°');

  // 添加第 2/3/4/5 盏平行光，验证首盏归 resolveActiveSunLight，第 2~4 盏归 resolveAdditionalDirectionalLights(3)
  const d2 = store.addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, label: 'Dir2', intensity: 1.8, elevationDeg: 45, azimuthDeg: -120 });
  const d3 = store.addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, label: 'Dir3', intensity: 1.2, elevationDeg: 15, azimuthDeg: 160 });
  const d4 = store.addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, label: 'Dir4', intensity: 0.9, enabled: false });
  const d5 = store.addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, label: 'Dir5', intensity: 1.1 });
  assert.equal(store.resolveActiveSunLight().id, d1.id);
  const extraDirs = store.resolveAdditionalDirectionalLights(3);
  assert.deepEqual(extraDirs.map((d) => d.id), [d2.id, d3.id, d5.id], '应跳过禁用平行光并精确返回第 2~4 盏启用平行光');
  assert.ok(d4.id);

  // 局部点光/聚光放开 radius / intensity / falloff / outerAngleDeg 多余上限，并验证 Enabled 切换与 Gizmo 过滤
  const pt = store.addLight({ type: FT_LIGHT_TYPES.POINT, radius: 420, intensity: 180, falloff: 60 });
  assert.equal(pt.radius, 420);
  assert.equal(pt.intensity, 180);
  assert.equal(pt.falloff, 60);
  const sp = store.addLight({ type: FT_LIGHT_TYPES.SPOT, outerAngleDeg: 175, innerAngleDeg: 165, radius: 300 });
  assert.equal(sp.outerAngleDeg, 175);
  assert.equal(sp.innerAngleDeg, 165);

  store.updateLight(pt.id, { enabled: false });
  assert.equal(store.getCounts().enabledLocal, 1);
  const gizmoList = buildV0920GizmoLightList({ sceneLights: store.listAllLights(), lightsOn: true, showLightGizmos: true });
  assert.equal(gizmoList.some((g) => g.lightId === pt.id), false, '禁用点光必须即时从视口 Gizmo 列表隐藏');
  assert.equal(gizmoList.some((g) => g.lightId === sp.id), true, '启用聚光应保持显示');
  store.updateLight(pt.id, { enabled: true });
  assert.equal(store.getCounts().enabledLocal, 2);
});

test('D165-C1/C3/C4: v0920 极简顶栏（无主题/布局/抽屉胶囊 + z-index 21000）+ 多平行光同步 + 无硬截断与半径保护', () => {
  const html = fs.readFileSync(V0920_PATH, 'utf8');

  // 1. 顶栏最高层级 >= 21000
  const topbarCssMatch = html.match(/#ft-v0920-topbar\s*\{[^}]*z-index\s*:\s*var\(--z-top-menubar,\s*(\d+)\)/);
  assert.ok(topbarCssMatch, '#ft-v0920-topbar 必须使用 z-index: var(--z-top-menubar, 21000)');
  assert.ok(Number(topbarCssMatch[1]) >= 21000, `顶栏 z-index 兜底值须 >= 21000，实得 ${topbarCssMatch[1]}`);

  // 2. 游戏场景顶栏不再往 #ft-top-quickbar 塞入主题下拉或 Phase2Kit 抽屉/Ctrl+K/快捷键按钮
  assert.ok(!html.includes("createFtThemeSelector({ doc: document, win: window, container: document.getElementById('ft-top-quickbar')"), '不得再向 #ft-top-quickbar 挂载主题下拉');
  assert.ok(html.includes('triggerContainer: null'), 'mountFtEditorPhase2Kit 必须传 triggerContainer: null 保留热键但撤出顶栏冗余胶囊');
  assert.ok(html.includes('bindFtUiThemeSync'), '必须通过 bindFtUiThemeSync 保持与展示台/FT 菜单主题联动');

  // 3. 拆除平行光 [-10, 85] 硬截断，接入多平行光 setAdditionalDirectionalLights，过滤禁用局部光且移动不误篡改半径
  assert.ok(!html.includes('Math.max(-10, Math.min(85'), '必须彻底删除平行光 [-10, 85] 旋转硬截断');
  assert.ok(html.includes('setAdditionalDirectionalLights?.(lightStore.resolveAdditionalDirectionalLights(3))'), 'v0920 必须将第 2~4 盏启用平行光同步至渲染器');
  assert.ok(html.includes('activeLights.filter((L) => L && L.enabled !== false)'), 'pushLightsToGpu 必须严格过滤 enabled === false 的点光/聚光');
  assert.ok(!html.includes('Math.min(120.0, (sel.baseRadius'), '移动点光/聚光时不得用旧 120m 上限或默认半径误覆写用户半径');
  assert.ok(html.includes('Math.abs(avgScale - 1) > 1e-4'), '仅缩放变化时才缩放局部光半径，纯平移 0 篡改');
});

test('D165-Hygiene: 行数红线 / 0 空 catch / 0 动态 innerHTML / 0 盘符检查', () => {
  const budgets = [
    [STATS_PATH, 240],
    [STORE_PATH, 220],
    [BRIDGE_PATH, 130],
    [TOPBAR_PATH, 200],
    [SELF_PATH, 240],
  ];
  const driveRe = /\b[A-Za-z]:\\/;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const innerHtmlRe = new RegExp('\\.inner' + 'HTML\\s*=');
  for (const [fp, maxLines] of budgets) {
    const src = fs.readFileSync(fp, 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${path.basename(fp)} 行数 ${lines} 超出上限 ${maxLines}`);
    assert.ok(!emptyCatchRe.test(src), `${path.basename(fp)} 存在空 catch`);
    assert.ok(!innerHtmlRe.test(src), `${path.basename(fp)} 不得使用动态 HTML 注入`);
    assert.ok(!driveRe.test(src), `${path.basename(fp)} 不得包含本机盘符`);
  }
});
