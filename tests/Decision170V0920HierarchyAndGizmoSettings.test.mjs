// Decision170V0920HierarchyAndGizmoSettings.test.mjs — 决策 #170 Wave 1C：v0920 多级父子层次大纲树 + GameObject/Components + 实时 Gizmos 设置面板单测（<=220L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_HIERARCHY_SCHEMA,
  FT_HIERARCHY_IDS,
  createV0920HierarchyTreeAdapter,
} from '../examples/v0920-helper/V0920HierarchyTreeAdapter.js';
import {
  FT_GIZMO_SETTINGS_SCHEMA,
  FT_GIZMO_CATEGORY_SPECS,
  createV0920GizmoSettingsStore,
  mountV0920GizmoSettingsPanel,
  resolveV0920GizmoCategoryStyle,
} from '../examples/v0920-helper/V0920GizmoSettingsBridge.js';
import { buildV0920GizmoLightList } from '../examples/v0920-helper/V0920LightGizmoBridge.js';
import { buildCanonicalMenuHandlerMap } from '../examples/v0920-helper/V0920TopBarAndMenus.js';
import { createEditorCommandStack } from '../editor/EditorCommandStack.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const V0920_PATH = path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html');
const SELF_PATH = fileURLToPath(import.meta.url);

test('D170-C1: V0920HierarchyTreeAdapter 4 级父子层次树 + Lighting 父级禁用级联清零光源 + 独立子态恢复', () => {
  const stack = createEditorCommandStack();
  const adapter = createV0920HierarchyTreeAdapter({ sceneName: 'Canyon_Valley_Main', commandStack: stack });
  const lights = [
    { id: 'directional_light_1', type: 'directional', label: 'Directional Light', enabled: true, intensity: 3.5, isPrimarySun: true },
    { id: 'point_light_2', type: 'point', label: 'Shrine_WarmPoint_01', enabled: true, intensity: 11.5, radius: 28 },
    { id: 'spot_light_3', type: 'spot', label: 'Alcove_Spot_Key', enabled: false, intensity: 14.0, radius: 36 },
  ];
  const meshes = [
    { id: 0, label: 'Terrain', assetId: 'canyon_gorge_terrain', materialId: 5 },
    { id: 1, label: 'Lucy_Statue', assetId: 'stanford_lucy', materialId: 0 },
    { id: 50, label: 'Cube_01', assetId: 'primitive_cube', materialId: 0, isDynamic: true },
  ];
  const tree = adapter.buildHierarchyTree({
    lights, meshes,
    emptyNodes: [{ id: 'empty_01', label: 'Empty_01', position: [0, 2, -20], visible: true }],
    cameras: [{ id: 'main_game_camera', label: 'MainCamera', fovDeg: 54 }],
    audioSources: [{ id: 'audio_canyon_wind', label: 'Canyon_Wind_Ambience', muted: false }],
    giVolumes: [{ id: 'givol_canyon_alcove', label: 'Canyon_Alcove_GiVolume', enabled: true }],
  });

  // 校验 >=3 层真实父子嵌套：Canyon_Valley_Main -> Environment -> Statues_Group -> Lucy_Statue；新建动态原语 Cube_01 与 Empty_01 直挂 Environment 一级目录（决策 #189）
  assert.equal(tree.$schema, FT_HIERARCHY_SCHEMA);
  assert.equal(tree.root.name, 'Canyon_Valley_Main');
  const envNode = adapter.getNodeById(FT_HIERARCHY_IDS.ENVIRONMENT);
  const statuesNode = adapter.getNodeById(FT_HIERARCHY_IDS.STATUES);
  assert.equal(envNode.parentId, FT_HIERARCHY_IDS.ROOT);
  assert.equal(statuesNode.parentId, FT_HIERARCHY_IDS.ENVIRONMENT);
  assert.ok(envNode.children.some((c) => c.name === 'Canyon_Terrain_VM'), 'Environment 应挂载 Canyon_Terrain_VM');
  assert.ok(statuesNode.children.some((c) => c.id === 'mesh_1' && c.parentId === FT_HIERARCHY_IDS.STATUES));
  assert.ok(envNode.children.some((c) => c.id === 'mesh_50' && c.name === 'Cube_01' && c.parentId === FT_HIERARCHY_IDS.ENVIRONMENT));
  assert.ok(envNode.children.some((c) => c.id === 'empty_01' && c.nodeKind === 'empty' && c.parentId === FT_HIERARCHY_IDS.ENVIRONMENT));

  // 禁用 Lighting 父组 -> 全部子光 activeInHierarchy===false 且 resolveActiveLights 返回 0 光源
  assert.equal(adapter.resolveActiveLights(lights).length, 2);
  adapter.setNodeActive(FT_HIERARCHY_IDS.LIGHTING, false);
  assert.equal(adapter.getNodeById('directional_light_1').activeInHierarchy, false);
  assert.equal(adapter.getNodeById('point_light_2').activeInHierarchy, false);
  assert.equal(adapter.resolveActiveLights(lights).length, 0, '禁用 Lighting 组必须实时切断全部 GPU 光源');

  // 恢复 Lighting 父组 -> 保持子光各自独立 activeSelf（dir1/pt2 恢复，sp3 保持禁用）
  adapter.setNodeActive(FT_HIERARCHY_IDS.LIGHTING, true);
  assert.equal(adapter.getNodeById('directional_light_1').activeInHierarchy, true);
  assert.equal(adapter.getNodeById('spot_light_3').activeInHierarchy, false);
  assert.deepEqual(adapter.resolveActiveLights(lights).map((l) => l.id), ['directional_light_1', 'point_light_2']);

  // 禁用 Statues_Group -> 子雕塑连带 activeInHierarchy===false，直挂 Environment 的地形与新建原语保持 true；禁用 Environment 全部连带 false
  adapter.setNodeActive(FT_HIERARCHY_IDS.STATUES, false);
  assert.equal(adapter.isNodeActiveInHierarchy('mesh_1'), false);
  assert.equal(adapter.isNodeActiveInHierarchy('mesh_50'), true);
  assert.equal(adapter.isNodeActiveInHierarchy('mesh_0'), true);
  adapter.setNodeActive(FT_HIERARCHY_IDS.ENVIRONMENT, false);
  assert.equal(adapter.isNodeActiveInHierarchy('mesh_50'), false);
  assert.equal(adapter.isNodeActiveInHierarchy('empty_01'), false);
  assert.equal(adapter.isNodeActiveInHierarchy('mesh_0'), false);
});

test('D170-C1: GameObject 元数据（重命名 / Tag / Layer / Static）与 + Add Component 撤销重做闭环', () => {
  const stack = createEditorCommandStack();
  const adapter = createV0920HierarchyTreeAdapter({ commandStack: stack });
  adapter.buildHierarchyTree({
    lights: [{ id: 'directional_light_1', type: 'directional', label: 'Directional Light', enabled: true, isPrimarySun: true }],
    meshes: [{ id: 1, label: 'Lucy_Statue', assetId: 'stanford_lucy', materialId: 0 }],
  });

  // 重命名 + tag/layer/isStatic 修改 + 越界 layer 钳位 [0..31]
  const upd = adapter.updateNodeMetadata('mesh_1', { name: 'Lucy_Hero_Main', tag: 'HeroAsset', layer: 99, isStatic: true }, { recordUndo: true });
  assert.equal(upd.name, 'Lucy_Hero_Main');
  assert.equal(upd.tag, 'HeroAsset');
  assert.equal(upd.layer, 31);
  assert.equal(upd.isStatic, true);

  // + Add Component 并通过 EditorCommandStack 撤销/重做
  const added = adapter.addComponent('mesh_1', 'BoxCollider', { size: [2, 4, 2] }, { recordUndo: true });
  assert.equal(added.type, 'BoxCollider');
  assert.ok(adapter.getNodeById('mesh_1').componentTypes.includes('BoxCollider'));
  assert.ok(stack.undo().includes('Box Collider'));
  assert.equal(adapter.getNodeById('mesh_1').componentTypes.includes('BoxCollider'), false);
  assert.ok(stack.redo().includes('Box Collider'));
  assert.ok(adapter.getNodeById('mesh_1').componentTypes.includes('BoxCollider'));

  // enrichSelection 补齐完整 GameObject/Components 字段；防环引用 Reparent
  const enriched = adapter.enrichSelection({ kind: 'mesh', id: 1 });
  assert.equal(enriched.name, 'Lucy_Hero_Main');
  assert.equal(enriched.layer, 31);
  assert.ok(enriched.componentTypes.includes('Transform') && enriched.componentTypes.includes('BoxCollider'));
  assert.equal(adapter.reparentNode(FT_HIERARCHY_IDS.ENVIRONMENT, FT_HIERARCHY_IDS.STATUES), false, '禁止父节点挂入自身子节点成环');
});

test('D170-C2/C3: Gizmos 设置 Store/面板(Shift+G/4轮+0/+0) + 光源 Gizmo 类别显隐/配色联动 + v0920 接线与卫生红线', () => {
  const store = createV0920GizmoSettingsStore({ storage: null });
  assert.equal(store.getSettings().$schema, FT_GIZMO_SETTINGS_SCHEMA);
  assert.equal(FT_GIZMO_CATEGORY_SPECS.length, 8);

  const sampleLights = [
    { id: 'd1', type: 'directional', enabled: true, color: [1, 0.85, 0.6], direction: [0.7, 0.4, 0.5] },
    { id: 'p1', type: 'point', enabled: true, x: 1, y: 2, z: -3, color: [1, 0.5, 0.2], radius: 16 },
    { id: 's1', type: 'spot', enabled: true, x: -2, y: 5, z: -4, color: [0.2, 0.8, 1], radius: 22 },
  ];
  store.setCategoryVisible('pointLight', false);
  const filtered = buildV0920GizmoLightList({ sceneLights: sampleLights, gizmoSettings: store.getSettings() });
  assert.deepEqual(filtered.map((g) => g.type), ['directional', 'spot']);

  store.updateSettings({ colorMode: 'custom', customColor: '#33CC99', lineOpacity: 0.42 });
  const styled = resolveV0920GizmoCategoryStyle(store.getSettings(), 'directionalLight', '#FFE099', '#72A6B9');
  assert.equal(styled.color, '#33CC99');
  assert.equal(styled.opacity, 0.42);
  store.updateSettings({ enabled: false });
  assert.equal(buildV0920GizmoLightList({ sceneLights: sampleLights, gizmoSettings: store.getSettings() }).length, 0);
  store.resetDefaults();
  assert.equal(store.getSettings().enabled, true);

  // 菜单映射 view_gizmos_settings & view_orientation_gizmo_collapse
  let openedMenu = 0, toggledOrient = 0;
  const menuMap = buildCanonicalMenuHandlerMap({
    toggleGizmoSettings: () => { openedMenu += 1; },
    toggleOrientationGizmoCollapse: () => { toggledOrient += 1; },
  });
  menuMap.view_gizmos_settings.onAction();
  menuMap.view_orientation_gizmo_collapse.onAction();
  assert.equal(openedMenu, 1);
  assert.equal(toggledOrient, 1);

  // 4 轮挂载/销毁 + Shift+G 快捷键开关严格 +0/+0
  const winListeners = new Set();
  const makeEl = (tag) => {
    const classes = new Set();
    const el = {
      tagName: String(tag).toUpperCase(), id: '', className: '', textContent: '', title: '', type: '', value: '', checked: false,
      style: {}, dataset: {}, children: [], parentNode: null, get firstChild() { return this.children[0] || null; },
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (f ? classes.add(c) : classes.delete(c))), contains: (c) => classes.has(c) },
      setAttribute() {}, getAttribute() { return null; }, querySelector() { return null; },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; }, append(...a) { for (const c of a) this.appendChild(c); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); }, addEventListener() {}, removeEventListener() {},
    };
    return el;
  };
  const doc = { head: makeEl('head'), body: makeEl('body'), createElement: makeEl, getElementById() { return null; } };
  const win = { addEventListener: (_, fn) => winListeners.add(fn), removeEventListener: (_, fn) => winListeners.delete(fn) };
  for (let r = 0; r < 4; r += 1) {
    const panel = mountV0920GizmoSettingsPanel({ store, doc, windowObj: win, container: doc.body, toolbarEl: makeEl('div') });
    assert.equal(panel.isOpen, false);
    for (const fn of [...winListeners]) fn({ shiftKey: true, code: 'KeyG', target: { tagName: 'DIV' }, preventDefault() {} });
    assert.equal(panel.isOpen, true);
    panel.dispose();
    assert.equal(doc.body.children.length, 0);
    assert.equal(winListeners.size, 0);
  }

  // v0920 接线 + 全本域卫生红线
  const html = fs.readFileSync(V0920_PATH, 'utf8');
  for (const sym of ['createV0920HierarchyTreeAdapter', 'createV0920GizmoSettingsStore', 'mountV0920GizmoSettingsPanel', 'createFtGizmoSettingsPanel', 'hierarchyTree', 'setHierarchyNodeActive', 'addHierarchyComponent', 'toggleGizmoSettings', 'onCollapsedChange']) {
    assert.ok(html.includes(sym), `v0920 必须接线 ${sym}`);
  }
  const budgets = [
    ['examples/v0920-helper/V0920HierarchyTreeAdapter.js', 240],
    ['examples/v0920-helper/V0920GizmoSettingsBridge.js', 220],
    ['examples/v0920-helper/V0920LightGizmoBridge.js', 130],
    ['examples/v0920-helper/V0920TopBarAndMenus.js', 200],
    ['tests/Decision170V0920HierarchyAndGizmoSettings.test.mjs', 220],
  ];
  const driveRe = /\b[A-Za-z]:\\/, emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const innerHtmlRe = new RegExp('\\.inner' + 'HTML\\s*='), emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  for (const [rel, maxL] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= maxL, `${rel} 行数超出上限 ${maxL}`);
    assert.equal(emptyCatchRe.test(src), false, `${rel} 不得含空 catch`);
    assert.equal(innerHtmlRe.test(src), false, `${rel} 不得含动态 HTML 注入`);
    assert.equal(driveRe.test(src), false, `${rel} 不得含盘符`);
    if (rel.includes('V0920Hierarchy') || rel.includes('V0920GizmoSettings')) assert.equal(emojiRe.test(src), false, `${rel} 不得含 Emoji`);
  }
});
