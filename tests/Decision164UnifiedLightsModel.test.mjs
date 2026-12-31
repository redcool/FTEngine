// Decision164UnifiedLightsModel.test.mjs — 决策 #164 Wave 1：v0920 统一 Unity/UE 平等光源架构与取消侧栏特殊主光单测（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_LIGHT_TYPES,
  createV0920UnifiedLightsStore,
  directionFromSunAngles,
  sunAnglesFromDirection,
} from '../examples/v0920-helper/V0920UnifiedLightsStore.js';
import {
  buildV0920GizmoLightList,
  dispatchV0920GizmoLightPick,
} from '../examples/v0920-helper/V0920LightGizmoBridge.js';
import { buildGizmoOverlaySvgMarkup, GIZMO_MODES, GIZMO_SPACES } from '../editor/WebGpuGizmo2dOverlay.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const V0920_PATH = path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html');
const STORE_PATH = path.join(ENGINE_ROOT, 'examples/v0920-helper/V0920UnifiedLightsStore.js');
const BRIDGE_PATH = path.join(ENGINE_ROOT, 'examples/v0920-helper/V0920LightGizmoBridge.js');
const SELF_PATH = fileURLToPath(import.meta.url);

test('D164-C2: V0920UnifiedLightsStore 平等管理 directional/point/spot + 首盏启用平行光驱动天空/CSM + 删光即诚实暗夜', () => {
  const store = createV0920UnifiedLightsStore();
  const initList = store.resetForScene('ue5_canyon_original');
  assert.equal(initList.length, 1);
  assert.equal(initList[0].type, FT_LIGHT_TYPES.DIRECTIONAL);
  assert.equal(initList[0].label, 'Directional Light');

  const initSun = store.resolveActiveSunLight();
  assert.equal(initSun.exists, true);
  assert.equal(initSun.enabled, true);
  assert.ok(initSun.intensity > 0);

  // 添加普通 point / spot / 第 2 盏 directional，三类光源完全平等共存
  const pt = store.addLight({ type: FT_LIGHT_TYPES.POINT, x: 4, y: 5, z: -30, intensity: 12, castShadow: true });
  const sp = store.addLight({ type: FT_LIGHT_TYPES.SPOT, x: -6, y: 8, z: -40, outerAngleDeg: 55, innerAngleDeg: 32, castShadow: true });
  const dir2 = store.addLight({
    type: FT_LIGHT_TYPES.DIRECTIONAL,
    label: 'Rim Sun',
    elevationDeg: 48,
    azimuthDeg: -40,
    intensity: 2.2,
    color: [0.85, 0.92, 1.0],
  });

  const counts = store.getCounts();
  assert.equal(counts.total, 4);
  assert.equal(new Set(store.listAllLights().map((l) => l.id)).size, 4, '全部光源 ID 必须严格唯一');
  assert.notEqual(dir2.id, initList[0].id, '新增第 2 盏平行光 ID 不得与默认平行光冲突');
  assert.equal(counts.directional, 2);
  assert.equal(counts.point, 1);
  assert.equal(counts.spot, 1);
  assert.equal(counts.local, 2);
  assert.equal(store.getLocalLights().length, 2);

  // 禁用第 1 盏 directional -> 第 2 盏 Rim Sun 自动接管天空与 CSM
  store.updateLight(initList[0].id, { enabled: false });
  const promoted = store.resolveActiveSunLight();
  assert.equal(promoted.exists, true);
  assert.equal(promoted.id, dir2.id);
  assert.equal(promoted.label, 'Rim Sun');
  assert.equal(promoted.intensity, 2.2);
  assert.ok(Math.abs(promoted.elevationDeg - 48) < 0.2);

  // 删除第 1 盏 directional -> 第 2 盏仍正常驱动太阳
  assert.equal(store.removeLight(initList[0].id), true);
  assert.equal(store.resolveActiveSunLight().id, dir2.id);

  // 删除剩余全部 directional -> 诚实暗夜态（intensity = 0, castShadow = false, exists = false）
  assert.equal(store.removeLight(dir2.id), true);
  const nightSun = store.resolveActiveSunLight();
  assert.equal(nightSun.exists, false);
  assert.equal(nightSun.enabled, false);
  assert.equal(nightSun.intensity, 0);
  assert.equal(nightSun.castShadow, false);
  assert.equal(store.getPrimaryDirectionalLight(), null);

  // 重新添加一盏 directional -> 立即恢复太阳光照与方向角换算一致性
  const dirBack = store.addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, elevationDeg: 30, azimuthDeg: 60, intensity: 3.4 });
  const backSun = store.resolveActiveSunLight();
  assert.equal(backSun.exists, true);
  assert.equal(backSun.id, dirBack.id);
  assert.equal(backSun.intensity, 3.4);
  const backAng = sunAnglesFromDirection(directionFromSunAngles(30, 60));
  assert.ok(Math.abs(backAng.elevationDeg - 30) < 0.05);
  assert.ok(Math.abs(backAng.azimuthDeg - 60) < 0.05);

  // 点光与聚光参数更新平等生效
  const updPt = store.updateLight(pt.id, { radius: 44, falloff: 8.5, x: 9, y: 7, z: -22 });
  assert.equal(updPt.radius, 44);
  assert.equal(updPt.falloff, 8.5);
  assert.deepEqual(updPt.position, [9, 7, -22]);
  const updSp = store.updateLight(sp.id, { outerAngleDeg: 72, innerAngleDeg: 40 });
  assert.equal(updSp.outerAngleDeg, 72);
  assert.equal(updSp.innerAngleDeg, 40);

  // clearAllLights 平等清空全部光源（含平行光/点光/聚光）
  assert.equal(store.clearAllLights(), 3);
  assert.equal(store.getCounts().total, 0);
  assert.equal(store.resolveActiveSunLight().intensity, 0);
});

test('D164-C2/C3: V0920LightGizmoBridge 统一 sceneLights 单遍历注入平行光+点光+聚光 Gizmo 并平等路由 Inspector', () => {
  const store = createV0920UnifiedLightsStore();
  store.resetForScene('ue5_canyon_original');
  const d2 = store.addLight({ type: 'directional', label: 'Fill Sun', position: [15, 18, -75], elevationDeg: 35, azimuthDeg: -50 });
  const dOff = store.addLight({ type: 'directional', label: 'Disabled Sun', enabled: false });
  const pt = store.addLight({ type: 'point', x: 1, y: 4, z: -20, radius: 18 });
  const sp = store.addLight({ type: 'spot', x: -3, y: 6, z: -24, radius: 22, outerAngleDeg: 60, innerAngleDeg: 36 });
  assert.ok(dOff.id);

  // 模拟拖拽点光修改 x/y/z 后 bridge 读取最新坐标
  const rawPt = store.getRawById(pt.id);
  rawPt.x = 7.5; rawPt.y = 5.5; rawPt.z = -18.5;

  const gizmoLights = buildV0920GizmoLightList({
    sceneLights: store.listAllLights(),
    lightsOn: true,
    showLightGizmos: true,
    sceneKey: 'ue5_canyon_original',
  });
  assert.equal(gizmoLights.length, 4, '应跳过禁用平行光并平等输出 2 平行光 + 1 点光 + 1 聚光');
  assert.deepEqual(gizmoLights.map((g) => g.type), ['directional', 'directional', 'point', 'spot']);
  assert.equal(gizmoLights[0].isMainSun, true);
  assert.equal(gizmoLights[1].lightId, d2.id);
  assert.equal(gizmoLights[2].x, 7.5);
  assert.equal(gizmoLights[3].lightId, sp.id);

  const camPose = { position: { x: 0, y: 12, z: 0 }, right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, forward: { x: 0, y: 0, z: -1 }, fovDegrees: 56 };
  const svg = buildGizmoOverlaySvgMarkup({
    lights: gizmoLights, selection: null, camPose, w: 1440, h: 810,
    mode: GIZMO_MODES.UNIVERSAL, space: GIZMO_SPACES.WORLD, activeH: 'none', activeHoverId: 'none', hoveredLabel: '', hoveredLightIdx: -1, dragState: null,
  });
  assert.ok(svg.includes('data-gizmo-light="directional"') && svg.includes('data-dir-ray="7"') && svg.includes('data-dir-main-ray="1"'), '平行光应输出 8 射线 + 主箭头 Gizmo');
  assert.ok(svg.includes('data-gizmo-light="point"'), '点光源应输出三轴圆 Gizmo');
  assert.ok(svg.includes('data-gizmo-light="spot"'), '聚光灯应输出聚光锥体 Gizmo');

  const pickedIds = [];
  let openedCount = 0;
  for (let i = 0; i < gizmoLights.length; i += 1) {
    const res = dispatchV0920GizmoLightPick(gizmoLights, i, {
      onSelectSceneLight: (lightId) => pickedIds.push(lightId),
      onOpenInspector: () => { openedCount += 1; },
    });
    assert.equal(res.handled, true);
  }
  assert.deepEqual(pickedIds, ['directional_light_1', d2.id, pt.id, sp.id]);
  assert.equal(openedCount, 4);
});

test('D164-C1: v0920 左侧栏彻底移除特殊主光控件并切换平等工具条 + 雾效关闭零反转', () => {
  const html = fs.readFileSync(V0920_PATH, 'utf8');
  const hudStart = html.indexOf('<div id="hud">');
  const scriptStart = html.indexOf('<script type="module">');
  assert.ok(hudStart > 0 && scriptStart > hudStart, '应能定位 #hud 与模块脚本区');
  const hudHtml = html.slice(hudStart, scriptStart);

  // 左侧 HUD 严禁再出现特殊「主光」开关/高度/方位硬编码控件
  assert.ok(!hudHtml.includes('id="btn-main-sun"'), '左侧 #hud 不得残留特殊 btn-main-sun');
  assert.ok(!hudHtml.includes('id="rng-sun-el"'), '左侧 #hud 不得残留特殊 rng-sun-el');
  assert.ok(!hudHtml.includes('id="rng-sun-az"'), '左侧 #hud 不得残留特殊 rng-sun-az');
  assert.ok(!hudHtml.includes('id="lbl-sun-el"'), '左侧 #hud 不得残留特殊 lbl-sun-el');
  assert.ok(!hudHtml.includes('id="lbl-sun-az"'), '左侧 #hud 不得残留特殊 lbl-sun-az');

  // 左侧光源区保留 Unity/UE 通用平等工具条
  for (const reqId of ['id="btn-add-dir"', 'id="btn-add-point"', 'id="btn-add-spot"', 'id="btn-light-gizmo"', 'id="btn-clear-lights"']) {
    assert.ok(hudHtml.includes(reqId), `左侧 #hud 必须提供平等光源工具按钮 ${reqId}`);
  }

  // 脚本区接入 V0920UnifiedLightsStore 并彻底根治 curFogMode === 'off' 时反转开启 VM 距离雾的缺陷
  const scriptCode = html.slice(scriptStart);
  assert.ok(scriptCode.includes('createV0920UnifiedLightsStore'), 'v0920 必须接入 createV0920UnifiedLightsStore');
  assert.ok(scriptCode.includes('sceneLights: lightStore.listAllLights()'), 'Gizmo 桥必须消费统一 sceneLights');
  assert.ok(scriptCode.includes('clearAllSceneLights'), 'v0920 必须暴露并接线平等 clearAllSceneLights');
  assert.ok(scriptCode.includes('addDirectionalLightInScene'), 'v0920 必须支持 + 平行光平等新增');
  assert.ok(scriptCode.includes('vmRenderer.setFogDensity(0.0)'), '雾效同步不得在 off 时反转打开 VM 雾');
  assert.ok(!scriptCode.includes("curFogMode === 'off' ? (curSceneKey"), '必须彻底删除旧雾效反转三目表达式');
  assert.ok(!scriptCode.includes('mainLightState'), 'v0920 不得再残留特权单例 mainLightState');
});

test('D164-Hygiene: 行数红线 / 0 空 catch / 0 innerHTML / 0 盘符检查', () => {
  const budgets = [
    [STORE_PATH, 220],
    [BRIDGE_PATH, 130],
    [SELF_PATH, 240],
  ];
  const driveRe = /\b[A-Za-z]:\\/;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const innerHtmlRe = new RegExp('\\.inner' + 'HTML');
  for (const [fp, maxLines] of budgets) {
    const src = fs.readFileSync(fp, 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${path.basename(fp)} 行数 ${lines} 超出上限 ${maxLines}`);
    assert.ok(!emptyCatchRe.test(src), `${path.basename(fp)} 存在空 catch`);
    assert.ok(!innerHtmlRe.test(src), `${path.basename(fp)} 不得使用动态 HTML 注入`);
    assert.ok(!driveRe.test(src), `${path.basename(fp)} 不得包含本机盘符`);
  }
});
