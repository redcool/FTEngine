// Decision170HierarchyAndGizmoContracts.test.mjs — 决策 #170 Wave 1A 专项单测（GameObject 多级层次快照 + L0 FtGizmoSettingsSpec 数据交集契约 · <=240L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as foundation from '../foundation/index.js';
import {
  GameObject,
  createFtSceneGraphWorld,
  createFtComponentRegistry,
  createFtSceneTransactionBus,
  FT_TRANSACTION_OPS,
  serializeWorld,
  deserializeWorld,
  FT_HIERARCHY_NODE_SCHEMA,
  computeActiveInHierarchyMap,
  buildFtHierarchyTreeSnapshot,
  flattenFtHierarchySnapshot,
  FT_GIZMO_SETTINGS_SCHEMA,
  FT_GIZMO_CATEGORY_KEYS,
  FT_GIZMO_COLOR_MODES,
  createDefaultFtGizmoSettings,
  normalizeFtGizmoSettings,
  resolveFtGizmoCategoryStyle,
} from '../foundation/scene-graph/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D170-01: 3+ 层父子嵌套 activeSelf 级联 activeInHierarchy、Reparent 重算与环引用熔断', () => {
  assert.equal(typeof foundation.sceneGraph.buildFtHierarchyTreeSnapshot, 'function');
  const world = createFtSceneGraphWorld({ worldName: 'CanyonWorld' });
  const reg = createFtComponentRegistry();

  const root = world.createGameObject({ id: 'scene_root', name: 'Canyon_Valley_Main', isStatic: true, tag: 'Environment', layer: 0 });
  const env = world.createGameObject({ id: 'grp_env', name: 'Environment', parent: root, isStatic: true, layer: 1 });
  const statues = world.createGameObject({ id: 'grp_statues', name: 'Statues_Group', parent: env, layer: 2 });
  const lucy = world.createGameObject({ id: 'go_lucy', name: 'Lucy_Marble_Hero', parent: statues, tag: 'HeroAsset', layer: 2, isStatic: true });
  const pillar = world.createGameObject({ id: 'go_pillar', name: 'Guardian_Pillar_01', parent: statues, activeSelf: false, layer: 2 });
  const crown = world.createGameObject({ id: 'go_crown', name: 'Lucy_Crown', parent: lucy, layer: 2 });
  const meshRes = reg.instantiate('FtMeshRenderer', {});
  assert.equal(meshRes.ok, true);
  lucy.addComponent(meshRes.component);

  // 1. 初始状态：pillar 独立禁用，lucy/crown 均激活
  let snap = buildFtHierarchyTreeSnapshot(world);
  assert.equal(snap.length, 1);
  assert.equal(snap[0].$schema, FT_HIERARCHY_NODE_SCHEMA);
  const byId = (roots) => new Map(flattenFtHierarchySnapshot(roots).map((n) => [n.id, n]));
  let m = byId(snap);
  assert.equal(m.get('go_lucy').activeInHierarchy, true);
  assert.equal(m.get('go_lucy').nodeKind, 'mesh');
  assert.equal(m.get('go_lucy').tag, 'HeroAsset');
  assert.equal(m.get('go_lucy').isStatic, true);
  assert.equal(m.get('go_crown').depth, 4);
  assert.equal(m.get('go_pillar').activeSelf, false);
  assert.equal(m.get('go_pillar').activeInHierarchy, false);

  // 2. 禁用祖父节点 grp_env → 全部子孙（statues / lucy / crown / pillar）级联灰显 activeInHierarchy=false
  env.setActive(false);
  m = byId(buildFtHierarchyTreeSnapshot(world));
  assert.equal(m.get('grp_env').activeSelf, false);
  assert.equal(m.get('grp_statues').activeSelf, true);
  assert.equal(m.get('grp_statues').activeInHierarchy, false);
  assert.equal(m.get('go_lucy').activeInHierarchy, false);
  assert.equal(m.get('go_crown').activeInHierarchy, false);

  // 3. Reparent go_lucy 至激活的 scene_root → lucy & crown 立刻恢复 activeInHierarchy=true
  lucy.transform.setParent(root.transform, false);
  assert.equal(lucy.activeInHierarchy, true);
  assert.equal(crown.activeInHierarchy, true);

  // 4. 重新开启 grp_env → statues 恢复激活，但原本独立禁用的 pillar 保持 activeSelf=false / activeInHierarchy=false
  env.setActive(true);
  m = byId(buildFtHierarchyTreeSnapshot(world));
  assert.equal(m.get('grp_statues').activeInHierarchy, true);
  assert.equal(m.get('go_pillar').activeSelf, false);
  assert.equal(m.get('go_pillar').activeInHierarchy, false);

  // 5. 纯描述列表 + 环引用防死循环
  const plainNodes = [
    { id: 'n_root', name: 'Root', parentId: null, activeSelf: false, nodeKind: 'folder' },
    { id: 'n_a', name: 'A', parentId: 'n_root', activeSelf: true },
    { id: 'n_b', name: 'B', parentId: 'n_a', activeSelf: true },
    { id: 'cyc_1', name: 'Cyc1', parentId: 'cyc_2', activeSelf: true },
    { id: 'cyc_2', name: 'Cyc2', parentId: 'cyc_1', activeSelf: true },
  ];
  const actMap = computeActiveInHierarchyMap(plainNodes);
  assert.equal(actMap.get('n_root'), false);
  assert.equal(actMap.get('n_a'), false);
  assert.equal(actMap.get('n_b'), false);
  assert.equal(actMap.get('cyc_1'), false, '环引用必须安全熔断不死循环');
  assert.equal(actMap.get('cyc_2'), false);
  const plainTree = buildFtHierarchyTreeSnapshot(plainNodes);
  assert.ok(plainTree.length >= 2);
  world.dispose();
});

test('D170-02: GameObject tag / layer (0..31 钳位) / isStatic / activeSelf / editorLocked 双向序列化往返零丢字段', () => {
  const world = createFtSceneGraphWorld({ worldName: 'MetaWorld' });
  const reg = createFtComponentRegistry();
  const bus = createFtSceneTransactionBus({ world, registry: reg });

  const sun = world.createGameObject({
    id: 'go_sun', name: 'MainSun', tag: 'MainLight', layer: 99, isStatic: true, activeSelf: false, editorLocked: true, position: [1, 12, 3],
  });
  const child = world.createGameObject({
    id: 'go_fill', name: 'FillBounce', parent: sun, tag: '', layer: -8, isStatic: false, activeSelf: true,
  });
  assert.equal(sun.tag, 'MainLight');
  assert.equal(sun.layer, 31, 'layer > 31 必须钳位至 31');
  assert.equal(sun.isStatic, true);
  assert.equal(child.tag, 'Untagged', '空 tag 必须回退 Untagged');
  assert.equal(child.layer, 0, 'layer < 0 必须钳位至 0');
  assert.equal(child.activeSelf, true);
  assert.equal(child.activeInHierarchy, false, '父节点关闭时子级 activeInHierarchy 必须为 false');

  // 单对象 toJSON / fromJSON 往返
  const singleJson = sun.toJSON();
  assert.equal(singleJson.tag, 'MainLight');
  assert.equal(singleJson.layer, 31);
  assert.equal(singleJson.isStatic, true);
  assert.equal(singleJson.editorLocked, true);
  const cloned = GameObject.fromJSON(singleJson);
  assert.equal(cloned.tag, 'MainLight');
  assert.equal(cloned.layer, 31);
  assert.equal(cloned.isStatic, true);
  assert.equal(cloned.activeSelf, false);
  assert.equal(cloned.editorLocked, true);

  // SPAWN 事务支持 isStatic 与 layer 钳位
  const sp = bus.execute({ op: FT_TRANSACTION_OPS.SPAWN, id: 'go_rock', name: 'StaticRock', tag: 'Props', layer: 42, isStatic: true });
  assert.equal(sp.ok, true);
  assert.equal(world.findById('go_rock').layer, 31);
  assert.equal(world.findById('go_rock').isStatic, true);

  // 整世界 JSON 序列化与乱序反序列化（子先于父）+ 旧 JSON 缺省兼容
  const doc = JSON.parse(JSON.stringify(serializeWorld(world, { registry: reg })));
  doc.objects.reverse(); // 逆序验证 Phase A2 父子链接与 activeInHierarchy 精确恢复
  doc.objects.push({ id: 'legacy_go', name: 'LegacyBox', parentId: null, activeSelf: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, components: [] });
  const restored = deserializeWorld(doc, { registry: reg });

  const rSun = restored.findById('go_sun');
  const rChild = restored.findById('go_fill');
  const rRock = restored.findById('go_rock');
  const rLegacy = restored.findById('legacy_go');
  assert.equal(rSun.tag, 'MainLight'); assert.equal(rSun.layer, 31); assert.equal(rSun.isStatic, true); assert.equal(rSun.editorLocked, true);
  assert.equal(rChild.activeSelf, true); assert.equal(rChild.activeInHierarchy, false);
  assert.equal(rRock.isStatic, true); assert.equal(rRock.layer, 31);
  assert.equal(rLegacy.tag, 'Untagged'); assert.equal(rLegacy.layer, 0); assert.equal(rLegacy.isStatic, false);
  world.dispose(); restored.dispose();
});

test('D170-03: FtGizmoSettingsSpec 默认值、补丁合并钳位、防原型污染、配色优先级与全局总开关', () => {
  assert.equal(FT_GIZMO_SETTINGS_SCHEMA, 'ft.editor.gizmo-settings/v1');
  assert.equal(FT_GIZMO_CATEGORY_KEYS.length, 8);
  assert.deepEqual([...FT_GIZMO_COLOR_MODES], ['original', 'theme', 'custom']);

  const def = createDefaultFtGizmoSettings();
  assert.equal(def.$schema, FT_GIZMO_SETTINGS_SCHEMA);
  assert.equal(def.enabled, true);
  assert.equal(def.lineOpacity, 0.78);
  assert.equal(def.colorMode, 'original');
  assert.equal(def.customColor, '#72A6B9');
  assert.equal(def.lineWidthPx, 1.5);
  assert.equal(def.iconScale, 1.0);
  assert.equal(def.categories.camera.colorOverride, '#72A6B9');
  assert.equal(def.categories.audio.colorOverride, '#5A9478');
  assert.equal(def.categories.giVolume.colorOverride, '#C49B5C');

  // 局部补丁 + 越界钳位 + 非法 colorMode 回退 + 原型污染免疫
  const polluted = JSON.parse('{"lineOpacity":9.9,"lineWidthPx":0.1,"iconScale":5,"colorMode":"neon_bad","customColor":"#ff8844","__proto__":{"polluted":1},"categories":{"pointLight":{"visible":false,"colorOverride":"#aa55ff"},"__proto__":{"bad":2},"evil":{"visible":false}}}');
  const merged = normalizeFtGizmoSettings(polluted, def);
  assert.equal(merged.lineOpacity, 1.0);
  assert.equal(merged.lineWidthPx, 0.5);
  assert.equal(merged.iconScale, 2.0);
  assert.equal(merged.colorMode, 'original', '非法 colorMode 必须回退基值 original');
  assert.equal(merged.customColor, '#FF8844');
  assert.equal(merged.categories.pointLight.visible, false);
  assert.equal(merged.categories.pointLight.colorOverride, '#AA55FF');
  assert.equal('evil' in merged.categories, false);
  assert.equal(({}).polluted, undefined);
  assert.equal(({}).bad, undefined);

  // 样式解析：original / theme / custom + 单类 colorOverride 优先级 + 全局 enabled=false 全隐
  const orig = resolveFtGizmoCategoryStyle(def, 'spotLight', '#F5C451', '#72A6B9');
  assert.equal(orig.visible, true); assert.equal(orig.color, '#F5C451'); assert.equal(orig.opacity, 0.78);

  const themeSt = resolveFtGizmoCategoryStyle(normalizeFtGizmoSettings({ colorMode: 'theme' }, def), 'spotLight', '#F5C451', '#67B8C8');
  assert.equal(themeSt.color, '#67B8C8');

  const customSt = resolveFtGizmoCategoryStyle(normalizeFtGizmoSettings({ colorMode: 'custom', customColor: '#D97736' }, def), 'spotLight', '#F5C451', '#67B8C8');
  assert.equal(customSt.color, '#D97736');

  const overrideSt = resolveFtGizmoCategoryStyle(
    normalizeFtGizmoSettings({ colorMode: 'custom', customColor: '#D97736', categories: { spotLight: { colorOverride: '#22CC88' } } }, def),
    'spotLight', '#F5C451', '#67B8C8',
  );
  assert.equal(overrideSt.color, '#22CC88', '单类 colorOverride 必须优先于全局 colorMode');

  const allOff = normalizeFtGizmoSettings({ enabled: false }, def);
  for (const k of FT_GIZMO_CATEGORY_KEYS) {
    assert.equal(resolveFtGizmoCategoryStyle(allOff, k).visible, false, `全局 enabled=false 时类别 ${k} 必须隐藏`);
  }
});

test('D170-04: 全新增/改动 L0 文件行预算、零 DOM/Three、0 空 catch、0 盘符与 0 动态 HTML 门禁', () => {
  const budgets = [
    ['foundation/scene-graph/GameObject.js', 270],
    ['foundation/scene-graph/FtSceneSerializer.js', 230],
    ['foundation/scene-graph/FtSceneTransactionOps.js', 340],
    ['foundation/scene-graph/FtHierarchyNodeSnapshot.js', 240],
    ['foundation/scene-graph/FtGizmoSettingsSpec.js', 220],
    ['tests/Decision170HierarchyAndGizmoContracts.test.mjs', 240],
  ];
  const driveRe = new RegExp('(?:^|[\\s(\'"`])[A-Za-z]:[\\\\/]');
  const htmlRe = new RegExp('\\.inner' + 'HTML\\b');
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出预算 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 含硬编码盘符`);
    const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(htmlRe.test(noComments), false, `${rel} 含动态 innerHTML`);
    if (rel.startsWith('foundation/')) {
      assert.equal(/\bdocument\.|\bwindow\.|from\s+['"]three['"]|from\s+['"][^'"]*editor\//.test(noComments), false, `${rel} L0 违禁依赖 DOM/Three/editor`);
    }
  }
});
