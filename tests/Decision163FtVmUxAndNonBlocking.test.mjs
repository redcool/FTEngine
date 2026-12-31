// Decision163FtVmUxAndNonBlocking.test.mjs — 决策 #163 FT-VM (v0920) 防冻屏/顶栏去重叠/Statistics/去光滑块/常驻GPU提示/平行光点光Gizmo 专项单测（<=240L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createV0920BootTracker,
  prewarmV0920AsyncPipelines,
  getSceneRequiredAssetIndices,
  buildSculptedStatuePbrLayerAsync,
} from '../examples/v0920-helper/V0920NonBlockingBoot.js';
import {
  V0920_CANONICAL_MENU_GROUPS,
  populateV0920CanonicalMenu,
} from '../examples/v0920-helper/V0920TopBarAndMenus.js';
import {
  createV0920StatisticsPanel,
  syncSteadyThermalStatusBar,
} from '../examples/v0920-helper/V0920StatisticsPanel.js';
import {
  getSceneDefaultSunGizmoPosition,
  buildV0920GizmoLightList,
  dispatchV0920GizmoLightPick,
} from '../examples/v0920-helper/V0920LightGizmoBridge.js';
import { createFtEditorMenuRegistry, populateCanonicalFtEditorMenu } from '../editor/FtEditorMenuRegistry.js';
import { buildGizmoOverlaySvgMarkup } from '../editor/WebGpuGizmo2dSvgRenderer.js';
import { GIZMO_MODES, GIZMO_SPACES } from '../editor/EditorCameraMath.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockDoc() {
  const byId = new Map();
  let liveNodes = 0;
  const makeNode = (tag) => {
    liveNodes += 1;
    const classes = new Set();
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      children: [], parentNode: null, style: {}, dataset: {}, textContent: '',
      _id: '',
      get id() { return this._id; },
      set id(v) { this._id = String(v); if (v) byId.set(this._id, this); },
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true)) : (f ? (classes.add(c), true) : (classes.delete(c), false))),
        contains: (c) => classes.has(c),
      },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      append(...list) { for (const c of list) if (c && typeof c === 'object') this.appendChild(c); },
      remove() {
        if (this.parentNode) {
          const i = this.parentNode.children.indexOf(this);
          if (i >= 0) this.parentNode.children.splice(i, 1);
          this.parentNode = null;
        }
        if (this._id) byId.delete(this._id);
        liveNodes -= 1;
      },
      addEventListener(k, fn) { listeners.set(k, (listeners.get(k) || []).concat(fn)); },
      removeEventListener(k, fn) { listeners.set(k, (listeners.get(k) || []).filter((x) => x !== fn)); },
    };
    return node;
  };
  const head = makeNode('head');
  const body = makeNode('body');
  return {
    head, body,
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => byId.get(id) || null,
    getLiveCount: () => liveNodes,
  };
}

test('D163-1: v0920 异步管线预热、分帧 PBR 切片与 __v0920BootMetrics 遥测', async () => {
  const mockWin = {};
  const tracker = createV0920BootTracker({ windowObj: mockWin });
  let computeAsyncCalls = 0; let renderAsyncCalls = 0;
  const mockDevice = {
    createShaderModule: (d) => ({ code: d.code }),
    async createComputePipelineAsync() { computeAsyncCalls += 1; return {}; },
    async createRenderPipelineAsync() { renderAsyncCalls += 1; return {}; },
  };
  const warm = await prewarmV0920AsyncPipelines(mockDevice, { colorFormat: 'rgba16float', tracker });
  assert.equal(warm.usedAsync, true);
  assert.equal(warm.warmed, 2);
  assert.equal(computeAsyncCalls, 1);
  assert.equal(renderAsyncCalls, 1);

  const pbr = await buildSculptedStatuePbrLayerAsync('marble', 32, { tracker, rowsPerSlice: 16 });
  assert.equal(pbr.albedoRgba.length, 32 * 32 * 4);
  assert.equal(pbr.ormRgba.length, 32 * 32 * 4);
  assert.equal(pbr.normalRgba.length, 32 * 32 * 4);

  const metrics = tracker.markBootComplete();
  assert.equal(metrics.completed, true);
  assert.equal(metrics.asyncPipelineCount, 2);
  assert.ok(metrics.yieldCount >= 3, `期望分帧让出 >= 3 次，实际 ${metrics.yieldCount}`);
  assert.equal(mockWin.__v0920BootMetrics.asyncPipelineCount, 2);
  assert.deepEqual(getSceneRequiredAssetIndices('lucy_forest'), [0, 9, 10]);
  assert.deepEqual(getSceneRequiredAssetIndices('jackie_showcase'), [7, 9, 11]);
});

test('D163-2: 固定 6 大 FT 主菜单（无回调置灰不删项）+ 顶栏 0 重叠结构校验', () => {
  const regExt = createFtEditorMenuRegistry();
  const resExt = populateV0920CanonicalMenu(regExt, { saveJson: () => {}, toggleStatistics: () => {} }, populateCanonicalFtEditorMenu);
  assert.equal(resExt.usedExternalCanonical, true);
  const groups = regExt.listMenus();
  assert.equal(groups.length, 6);
  assert.deepEqual(groups.map((g) => g.label), ['文件', '编辑', '场景', '渲染', '工具', '视图']);
  const editUndo = groups.find((g) => g.id === 'edit').items.find((i) => i.id === 'edit_undo');
  assert.equal(editUndo.enabled, false, '未传回调的菜单项应原位保留并置灰');

  const regFb = createFtEditorMenuRegistry();
  const resFb = populateV0920CanonicalMenu(regFb, { toggleStatistics: () => {} }, null);
  assert.equal(resFb.usedExternalCanonical, false);
  assert.equal(resFb.groupCount, V0920_CANONICAL_MENU_GROUPS.length);
});

test('D163-3: Statistics 浮窗 4 轮 +0/+0、常驻 GPU 状态条无 display:none 跳动与左侧栏去光滑块', () => {
  const doc = createMockDoc();
  const baseBodyChildren = doc.body.children.length;
  for (let r = 0; r < 4; r += 1) {
    const panel = createV0920StatisticsPanel({ doc, parent: doc.body, initiallyOpen: true });
    assert.equal(panel.isOpen, true);
    assert.ok(doc.getElementById('st-fps'));
    assert.ok(doc.getElementById('st-pass-strip'));
    panel.toggle();
    assert.equal(panel.isOpen, false);
    panel.dockForRightSidebar(true);
    panel.dockForRightSidebar(false);
    panel.dispose();
    assert.equal(doc.body.children.length, baseBodyChildren);
  }

  const bar = { style: {}, dataset: {}, textContent: '' };
  for (const cfg of [
    { pacingMode: 'vsync_60', highLoad: false },
    { pacingMode: 'paced_120', highLoad: false },
    { pacingMode: 'uncapped', highLoad: false },
    { pacingMode: 'uncapped', highLoad: true, hwGpuMs: 7.4, realFps: 180 },
  ]) {
    syncSteadyThermalStatusBar(bar, cfg);
    assert.equal(bar.style.display, 'flex', '常驻 GPU 状态条严禁切换 display:none');
    assert.ok(bar.textContent.length > 6);
  }

  const v0920 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html'), 'utf8');
  const hudStart = v0920.indexOf('<div id="hud">');
  const scriptStart = v0920.indexOf('<script type="module">');
  const hudHtml = v0920.slice(hudStart, scriptStart);
  assert.equal(/id=["']rng-light-falloff["']/.test(hudHtml), false, '左侧 HUD 必须彻底移除 rng-light-falloff 滑块');
  assert.equal(/id=["']rng-spot-outer["']/.test(hudHtml), false, '左侧 HUD 必须彻底移除 rng-spot-outer 滑块');
  assert.equal(/id=["']rng-spot-inner["']/.test(hudHtml), false, '左侧 HUD 必须彻底移除 rng-spot-inner 滑块');
  assert.equal(hudHtml.includes('id="st-fps"') || hudHtml.includes('id="st-pass-strip"'), false, '性能统计与 Per-Pass 必须迁出左侧 HUD');
  assert.equal(/id="st-thermal-warn"[^>]*display\s*:\s*none/i.test(hudHtml), false, 'GPU 提示条必须常驻可见无 display:none');
  assert.ok(v0920.includes('id="ft-v0920-topbar"') && v0920.includes('id="ft-menu-mount"') && v0920.includes('id="btn-top-stats"'));
  assert.ok(v0920.includes('prewarmV0920AsyncPipelines') && v0920.includes('buildSculptedStatuePbrLayerAsync'));
});

test('D163-4: 主太阳平行光 + 点光三轴圆 Gizmo 真实注入、点击路由与静态卫生红线', () => {
  const mainSun = {
    id: 'main_directional_light', label: 'DirectionalLight (Main Sun)',
    exists: true, enabled: true, position: getSceneDefaultSunGizmoPosition('ue5_canyon_original'),
    direction: [0.76, 0.36, 0.54], color: [1.0, 0.86, 0.68], intensity: 3.5, elevationDeg: 21.1, azimuthDeg: 35.4,
  };
  const localLights = [{ type: 'point', x: 0, y: 8, z: -78, radius: 18, color: [0.2, 0.8, 1.0], intensity: 10 }];
  const sunOnly = buildV0920GizmoLightList({ mainLightState: mainSun, activeLights: localLights, lightsOn: false, showLightGizmos: true });
  assert.equal(sunOnly.length, 1);
  assert.equal(sunOnly[0].type, 'directional');
  assert.equal(sunOnly[0].name, 'MainSun');

  const combined = buildV0920GizmoLightList({ mainLightState: mainSun, activeLights: localLights, lightsOn: true, showLightGizmos: true });
  assert.equal(combined.length, 2);
  const camPose = { position: { x: 0, y: 12, z: -45 }, right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, forward: { x: 0, y: 0, z: -1 }, fovDegrees: 56 };
  const svg = buildGizmoOverlaySvgMarkup({
    lights: combined, selection: null, camPose, w: 1440, h: 810,
    mode: GIZMO_MODES.UNIVERSAL, space: GIZMO_SPACES.WORLD, activeH: 'none', activeHoverId: 'none', hoveredLabel: '', hoveredLightIdx: -1, dragState: null,
  });
  assert.ok(svg.includes('data-gizmo-light="directional"') && svg.includes('data-dir-ray="7"') && svg.includes('data-dir-main-ray="1"'), '视口必须输出平行光 8 射线 + 主箭头 Gizmo');
  assert.ok(svg.includes('data-gizmo-light="point"'), '视口必须输出点光三轴圆 Gizmo');

  let sunPicked = 0; let localPicked = -1; let inspectorOpened = 0;
  dispatchV0920GizmoLightPick(combined, 0, { onSelectDirectionalLight: () => { sunPicked += 1; }, onOpenInspector: () => { inspectorOpened += 1; } });
  dispatchV0920GizmoLightPick(combined, 1, { onSelectLocalLight: (i) => { localPicked = i; }, onOpenInspector: () => { inspectorOpened += 1; } });
  assert.equal(sunPicked, 1);
  assert.equal(localPicked, 0);
  assert.equal(inspectorOpened, 2);

  const budgets = [
    ['examples/v0920-helper/V0920NonBlockingBoot.js', 240],
    ['examples/v0920-helper/V0920TopBarAndMenus.js', 200],
    ['examples/v0920-helper/V0920StatisticsPanel.js', 240],
    ['examples/v0920-helper/V0920LightGizmoBridge.js', 130],
    ['tests/Decision163FtVmUxAndNonBlocking.test.mjs', 240],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /(?:^|[^A-Za-z0-9_])[CDEFGH]:[\\/]/;
  for (const [rel, maxL] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= maxL, `${rel} 超出行预算 <= ${maxL}`);
    assert.equal(emptyCatchRe.test(src), false, `${rel} 含空 catch`);
    if (!rel.startsWith('tests/')) {
      assert.equal(driveRe.test(src), false, `${rel} 含硬编码盘符`);
      assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 严禁 .innerHTML`);
    }
  }
});
