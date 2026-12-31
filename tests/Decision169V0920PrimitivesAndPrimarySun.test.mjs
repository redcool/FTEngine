// Decision169V0920PrimitivesAndPrimarySun.test.mjs — 决策 #169 Wave 1：v0920 标准 6 原语生成(含 Undo) + 主太阳最亮/手动互斥指定 + 4 平行光与 Shadow Atlas 联动单测（<=220L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FT_LIGHT_TYPES, createV0920UnifiedLightsStore } from '../examples/v0920-helper/V0920UnifiedLightsStore.js';
import { buildV0920GizmoLightList } from '../examples/v0920-helper/V0920LightGizmoBridge.js';
import { buildCanonicalMenuHandlerMap } from '../examples/v0920-helper/V0920TopBarAndMenus.js';
import {
  FT_STANDARD_PRIMITIVES,
  FT_MESH_PRIMITIVES,
  buildPrimitiveFtvmBank,
  createV0920PrimitiveSpawner,
} from '../examples/v0920-helper/V0920PrimitiveSpawner.js';
import {
  createV0920StatisticsPanel,
  formatShadowAtlasTelemetry,
} from '../examples/v0920-helper/V0920StatisticsPanel.js';
import { encodeMultiLodMeshesToFtvm, parseFtvmHeaderAndTables } from '../foundation/virtual-mesh/index.js';
import { createEditorCommandStack } from '../editor/EditorCommandStack.js';
import { createDynamicSpawnUndoCommand } from '../editor/SceneUndoCommandFactories.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const V0920_PATH = path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html');
const SELF_PATH = fileURLToPath(import.meta.url);

test('D169-C1: 主太阳自动选最亮 + isPrimarySun 手动严格互斥接管 + 其余 3 盏启用平行光带阴影参数导出', () => {
  const store = createV0920UnifiedLightsStore();
  const [d1] = store.resetForScene('ue5_canyon_original'); // 默认 intensity=3.5
  assert.equal(store.resolveActiveSunLight().id, d1.id);
  assert.equal(store.resolveActiveSunLight().sunSelectionMode, 'auto_brightest');

  // 加入更亮的第 2 盏平行光（6.2 > 3.5）-> 自动切换 d2 为主太阳，d1 退为附加投影平行光
  const d2 = store.addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, label: 'Bright Sun', intensity: 6.2, elevationDeg: 52, azimuthDeg: -30, castShadow: true });
  assert.equal(store.resolveActiveSunLight().id, d2.id);
  assert.equal(store.resolveActiveSunLight().sunSelectionMode, 'auto_brightest');
  assert.deepEqual(store.getAdditionalDirectionalLights(3).map((d) => d.id), [d1.id]);

  // 加入第 3/4 盏启用 + 第 5 盏禁用 + 第 6 盏启用平行光 -> 除主太阳外最多导出 3 盏启用且保留 castShadow
  const d3 = store.addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, label: 'Rim Sun', intensity: 4.8, castShadow: true, shadowSoftness: 1.6 });
  const d4 = store.addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, label: 'Fill Sun', intensity: 2.4, castShadow: true });
  const d5 = store.addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, label: 'Off Sun', intensity: 9.0, enabled: false });
  const d6 = store.addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, label: 'Back Sun', intensity: 1.5, castShadow: false });
  assert.ok(d5.id && d6.id);
  assert.equal(store.resolveActiveSunLight().id, d2.id, '禁用平行光即使更亮也不得抢占主太阳');
  const extrasAuto = store.getAdditionalDirectionalLights(3);
  assert.deepEqual(extrasAuto.map((d) => d.id), [d1.id, d3.id, d4.id]);
  assert.equal(extrasAuto[1].castShadow, true);
  assert.equal(extrasAuto[1].shadowSoftness, 1.6);

  // 手动指定 d3 为主太阳 -> 立即接管并严格互斥清除其余 isPrimarySun；附加列表自动排除 d3 并纳入 d2
  store.updateLight(d3.id, { isPrimarySun: true });
  const manualSun = store.resolveActiveSunLight();
  assert.equal(manualSun.id, d3.id);
  assert.equal(manualSun.isPrimarySun, true);
  assert.equal(manualSun.sunSelectionMode, 'manual');
  assert.deepEqual(store.getAdditionalDirectionalLights(3).map((d) => d.id), [d1.id, d2.id, d4.id]);

  // 改指定 d4 为主太阳 -> 自动互斥清除 d3.isPrimarySun
  store.updateLight(d4.id, { isPrimarySun: true });
  assert.equal(store.getById(d3.id).isPrimarySun, false);
  assert.equal(store.getById(d4.id).isPrimarySun, true);
  assert.equal(store.resolveActiveSunLight().id, d4.id);

  // 视口 Gizmo 列表准确将手动主太阳标为 Sun
  const gLights = buildV0920GizmoLightList({ sceneLights: store.listAllLights(), primarySunId: d4.id, lightsOn: false, showLightGizmos: true });
  assert.equal(gLights.find((g) => g.lightId === d4.id)?.isMainSun, true);
  assert.equal(gLights.find((g) => g.lightId === d2.id)?.isMainSun, false);

  // 禁用手动主太阳 d4 -> 立即回落最亮启用平行光 d2；清空后诚实暗夜
  store.updateLight(d4.id, { enabled: false });
  assert.equal(store.resolveActiveSunLight().id, d2.id);
  store.clearAllLights();
  assert.equal(store.resolveActiveSunLight().intensity, 0);
  assert.equal(store.resolveActiveSunLight().sunSelectionMode, 'none');
});

test('D169-C2: 6 项原语菜单全映射 + 5 种 3D 原语真实 .ftvm 编码 + 相机前生成与 Undo/Redo 闭环', () => {
  const triggered = [];
  const menuMap = buildCanonicalMenuHandlerMap({
    createObject: () => triggered.push('fallback_object'),
    spawnPrimitive: (kind) => triggered.push(kind),
  });
  for (const id of ['scene_spawn_object', 'scene_spawn_empty', 'scene_spawn_cube', 'scene_spawn_sphere', 'scene_spawn_capsule', 'scene_spawn_cylinder', 'scene_spawn_plane']) {
    assert.equal(typeof menuMap[id]?.onAction, 'function', `缺少菜单动作映射: ${id}`);
    menuMap[id].onAction();
  }
  assert.deepEqual(triggered, ['fallback_object', ...FT_STANDARD_PRIMITIVES]);

  // 5 种 3D 原语全部成功编码为有效 .ftvm v2 二进制并可被解析器解码
  const bank = buildPrimitiveFtvmBank(encodeMultiLodMeshesToFtvm);
  assert.deepEqual(bank.keys, [...FT_MESH_PRIMITIVES]);
  for (let i = 0; i < bank.keys.length; i += 1) {
    const parsed = parseFtvmHeaderAndTables(bank.buffers[i]);
    assert.ok(parsed.header.clusterCount >= 1, `${bank.keys[i]} 应至少包含 1 个簇`);
    assert.ok(parsed.header.totalLod0Tris >= 12, `${bank.keys[i]} LOD0 三角面数过少`);
  }

  // 真实接入 EditorCommandStack：6 种原语全部生成、命名、空物体变换、Undo 隐藏/移除、Redo 复活
  const stack = createEditorCommandStack();
  const meshPool = new Map();
  let nextSlot = 100;
  let selected = null;
  const assetIndexMap = Object.fromEntries(bank.keys.map((k, i) => [k, i]));
  const spawner = createV0920PrimitiveSpawner({
    getCameraPose: () => ({ position: [0, 8, -40], forward: [0, 0, -1], sceneKey: 'ue5_canyon_original' }),
    getPrimitiveAssetIndex: (k) => assetIndexMap[k] ?? -1,
    commandStack: stack,
    spawnDynamicInstanceWithUndo: (spec, label) => {
      const cmd = createDynamicSpawnUndoCommand({
        label, spawnSpec: spec,
        spawnInstance: (sp) => { const slot = nextSlot++; meshPool.set(slot, { spec: sp, visible: true }); return slot; },
        setInstanceVisible: (slot, vis) => { const it = meshPool.get(slot); if (it) it.visible = vis; },
        onSelectSlot: (slot) => { selected = { kind: 'mesh', id: slot }; },
        onClearSelection: (slot) => { if (selected?.kind === 'mesh' && selected.id === slot) selected = null; },
      });
      stack.execute(cmd);
      return cmd.slot;
    },
    onSelectEmpty: (id) => { selected = { kind: 'empty', id }; },
    onClearEmptySelection: (id) => { if (selected?.kind === 'empty' && selected.id === id) selected = null; },
  });

  const spawned = FT_STANDARD_PRIMITIVES.map((k) => spawner.spawn(k));
  assert.deepEqual(spawned.map((s) => s.label), ['Empty_01', 'Cube_01', 'Sphere_01', 'Capsule_01', 'Cylinder_01', 'Plane_01']);
  assert.equal(spawner.listEmptyNodes().length, 1);
  assert.equal(meshPool.size, 5);
  assert.equal(selected.kind, 'mesh');

  // 撤销最后生成的 Plane_01 -> 墓碑隐藏 + 重做恢复
  const planeSlot = spawned[5].slot;
  assert.ok(stack.undo().includes('Plane_01'));
  assert.equal(meshPool.get(planeSlot).visible, false);
  assert.ok(stack.redo().includes('Plane_01'));
  assert.equal(meshPool.get(planeSlot).visible, true);

  // 空物体 Transform 更新 + 删除 + Ctrl+Z 撤销恢复
  spawner.updateEmptyNode('empty_01', { position: [3, 4, -20], rotationDeg: [0, 45, 0], scale: [2, 2, 2] });
  assert.deepEqual(spawner.getEmptyNode('empty_01').position, [3, 4, -20]);
  assert.equal(spawner.deleteEmptyNode('empty_01'), true);
  assert.equal(spawner.listEmptyNodes().length, 0);
  assert.ok(stack.undo().includes('Empty_01'));
  assert.equal(spawner.listEmptyNodes().length, 1);
});

test('D169-C3/C4: Shadow Atlas 遥测格式化与 Statistics 渲染 + v0920 接线与卫生红线', () => {
  assert.equal(
    formatShadowAtlasTelemetry({ atlasSize: 4096, usedTiles: 28, totalCapacity: 64, dirShadowCount: 4, localShadowCount: 6 }),
    '4 平行光 + 6 局部光 Atlas 4096² (28/64)'
  );
  assert.equal(formatShadowAtlasTelemetry(null), 'CSM 3级联');

  const byId = new Map();
  const makeEl = (tag) => {
    const classes = new Set();
    const el = {
      tagName: String(tag).toUpperCase(), _id: '', className: '', textContent: '', style: {}, dataset: {}, children: [], parentNode: null,
      get id() { return this._id; }, set id(v) { this._id = String(v); if (v) byId.set(this._id, this); },
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)) },
      setAttribute() {}, appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      append(...a) { for (const c of a) this.appendChild(c); },
      remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); } },
      addEventListener() {}, removeEventListener() {},
    };
    return el;
  };
  const doc = { head: makeEl('head'), body: makeEl('body'), createElement: makeEl, getElementById: (id) => byId.get(id) || null };
  const panel = createV0920StatisticsPanel({ doc, parent: doc.body, initiallyOpen: true });
  panel.updateMetrics({ shadowAtlasStats: { atlasSize: 4096, usedTiles: 16, totalCapacity: 64, dirShadowCount: 4, localShadowCount: 2 } });
  assert.equal(doc.getElementById('st-shadow-atlas').textContent, '4 平行光 + 2 局部光 Atlas 4096² (16/64)');
  panel.dispose();
  assert.equal(doc.body.children.length, 0);

  const html = fs.readFileSync(V0920_PATH, 'utf8');
  for (const sym of ['buildPrimitiveFtvmBank', 'createV0920PrimitiveSpawner', 'createCube', 'createEmpty', 'shadowAtlasStats', 'getAdditionalDirectionalLights', 'setPrimarySunLight']) {
    assert.ok(html.includes(sym), `v0920 必须接线 ${sym}`);
  }

  const budgets = [
    ['examples/v0920-helper/V0920UnifiedLightsStore.js', 220],
    ['examples/v0920-helper/V0920LightGizmoBridge.js', 130],
    ['examples/v0920-helper/V0920TopBarAndMenus.js', 200],
    ['examples/v0920-helper/V0920PrimitiveSpawner.js', 200],
    ['examples/v0920-helper/V0920StatisticsPanel.js', 240],
    ['tests/Decision169V0920PrimitivesAndPrimarySun.test.mjs', 220],
  ];
  const driveRe = /\b[A-Za-z]:\\/;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const innerHtmlRe = new RegExp('\\.inner' + 'HTML\\s*=');
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  for (const [rel, maxL] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= maxL, `${rel} 行数超出上限 ${maxL}`);
    assert.equal(emptyCatchRe.test(src), false, `${rel} 不得含空 catch`);
    assert.equal(innerHtmlRe.test(src), false, `${rel} 不得含动态 HTML 注入`);
    assert.equal(driveRe.test(src), false, `${rel} 不得含盘符`);
    if (rel === 'examples/v0920-helper/V0920PrimitiveSpawner.js') assert.equal(emojiRe.test(src), false, `${rel} 不得含 Emoji`);
  }
});
