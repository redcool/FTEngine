// Decision176PrefabStageAndOverrides.test.mjs — 决策 #176 Wave 1C 3 层嵌套 Prefab 隔离舞台与 Override 覆写守门单测（<=220L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFtSceneGraphWorld, createFtPrefabLibrary, FtDataComponent } from '../foundation/scene-graph/index.js';
import { FT_PREFAB_OVERRIDE_KINDS, createFtPrefabOverrideController } from '../editor/FtPrefabOverrideDiffModel.js';
import { createFtPrefabStageEditorPanel } from '../editor/FtPrefabStageEditorPanel.js';
import { CANONICAL_FT_MENU_SPEC, CANONICAL_HISTORY_SUBMENU, populateCanonicalFtEditorMenu } from '../editor/FtCanonicalEditorMenu.js';
import { createFtEditorMenuRegistry } from '../editor/FtEditorMenuRegistry.js';
import { stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMiniDomEnv() {
  const winListeners = new Map();
  const makeNode = (tag) => {
    const cls = new Set(), listeners = new Map(), attrs = new Map();
    return {
      tagName: String(tag).toUpperCase(), id: '', className: '', textContent: '', title: '', type: '', disabled: false,
      style: {}, dataset: {}, children: [], parentNode: null, get firstChild() { return this.children[0] || null; },
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      setAttribute(k, v) { attrs.set(k, String(v)); }, getAttribute: (k) => attrs.get(k) ?? null,
      appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; },
      append(...items) { for (const it of items) if (it) this.appendChild(it); },
      removeChild(c) { const idx = this.children.indexOf(c); if (idx >= 0) { this.children.splice(idx, 1); c.parentNode = null; } return c; },
      replaceChildren(...items) { for (const c of this.children.splice(0)) c.parentNode = null; for (const it of items) this.appendChild(it); },
      remove() { this.parentNode?.removeChild(this); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      click() { if (this.disabled) return; for (const fn of [...(listeners.get('click') || [])]) fn({ target: this, stopPropagation() {}, preventDefault() {} }); },
    };
  };
  const head = makeNode('head'), body = makeNode('body');
  const doc = {
    head, body, documentElement: makeNode('html'), createElement: (tag) => makeNode(tag),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), parentNode: null }),
    getElementById: (id) => [...head.children, ...body.children].find((n) => n.id === id) || null,
  };
  const win = {
    innerWidth: 1440, innerHeight: 900,
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    listenerCount: () => [...winListeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
  const walk = (root, out = []) => { if (!root) return out; out.push(root); for (const c of root.children || []) walk(c, out); return out; };
  return { doc, body, head, win, walk };
}

function buildThreeLevelNestedPrefabFixture() {
  const world = createFtSceneGraphWorld({ worldName: 'PrefabStageWorld' });
  const prefabLibrary = createFtPrefabLibrary();
  prefabLibrary.registerPrefab({
    prefabId: 'Barrel_MicroPrefab', label: 'Barrel_MicroPrefab',
    root: { localId: 'root', name: 'Barrel', components: [{ type: 'WeaponBarrel', enabled: true, props: { fireRate: 2.5, caliberMm: 120 } }, { type: 'LaserSight', enabled: true, props: { rangeMeters: 80 } }], children: [] },
  });
  prefabLibrary.registerPrefab({
    prefabId: 'Turret_NestedPrefab', label: 'Turret_NestedPrefab',
    root: { localId: 'root', name: 'Turret', components: [{ type: 'TurretMotor', enabled: true, props: { turnSpeed: 45 } }], children: [{ localId: 'barrel_slot', nestedPrefabId: 'Barrel_MicroPrefab' }] },
  });
  prefabLibrary.registerPrefab({
    prefabId: 'Tank_Prefab', label: 'Tank_Prefab',
    root: { localId: 'root', name: 'TankRoot', components: [{ type: 'TankArmor', enabled: true, props: { hp: 100, armor: 50 } }], children: [{ localId: 'turret_slot', nestedPrefabId: 'Turret_NestedPrefab' }] },
  });
  const tankA = prefabLibrary.instantiatePrefab(world, 'Tank_Prefab', { name: 'Tank_Alpha' }).root;
  const tankB = prefabLibrary.instantiatePrefab(world, 'Tank_Prefab', { name: 'Tank_Beta' }).root;
  const turretA = tankA.transform.children[0].gameObject;
  const barrelA = turretA.transform.children[0].gameObject;
  const barrelB = tankB.transform.children[0].gameObject.transform.children[0].gameObject;
  tankA.getComponent('TankArmor').props.hp = 160;
  turretA.getComponent('TurretMotor').props.turnSpeed = 90;
  turretA.addComponent(new FtDataComponent({ componentType: 'ReactiveShield', enabled: true, props: { charge: 300 } }));
  barrelA.getComponent('WeaponBarrel').props.fireRate = 6.0;
  barrelA.removeComponent(barrelA.getComponent('LaserSight'));
  return { world, prefabLibrary, tankA, tankB, turretA, barrelA, barrelB };
}

test('TC-D176-TA-01: 3 层嵌套 Prefab 属性/增删组件 Diff + 单项与全量 Apply/Revert 原子 Undo/Redo 往返', () => {
  const { world, prefabLibrary, tankA, turretA, barrelA, barrelB } = buildThreeLevelNestedPrefabFixture();
  const ctrl = createFtPrefabOverrideController({ world, prefabLibrary });
  assert.deepEqual(ctrl.buildBreadcrumbs(tankA, barrelA).map((c) => c.label), ['主场景', 'Tank_Prefab', 'Turret_NestedPrefab', 'Barrel_MicroPrefab']);

  const diffs = ctrl.computeDiff(tankA);
  assert.equal(diffs.length, 5, '应检出 3 层嵌套全部 5 项覆写（3 改属性 + 1 新增组件 + 1 移除组件）');
  assert.deepEqual(diffs.map((d) => d.nestingDepth).sort(), [0, 1, 1, 2, 2]);
  const fireRateDiff = diffs.find((d) => d.componentType === 'WeaponBarrel' && d.field === 'fireRate');
  const addedDiff = diffs.find((d) => d.kind === FT_PREFAB_OVERRIDE_KINDS.ADDED_COMPONENT);
  const removedDiff = diffs.find((d) => d.kind === FT_PREFAB_OVERRIDE_KINDS.REMOVED_COMPONENT);
  assert.equal(fireRateDiff.cdoValue, 2.5); assert.equal(fireRateDiff.instanceValue, 6.0);

  // 单属性 Apply 写回源 CDO 并传播至兄弟实例，随后 Undo 精确还原 CDO 与兄弟实例
  assert.equal(ctrl.applyPropertyOverride(fireRateDiff).ok, true);
  assert.equal(barrelB.getComponent('WeaponBarrel').props.fireRate, 6.0);
  assert.equal(ctrl.undo().ok, true);
  assert.equal(barrelB.getComponent('WeaponBarrel').props.fireRate, 2.5);
  assert.equal(barrelA.getComponent('WeaponBarrel').props.fireRate, 6.0);
  assert.equal(ctrl.redo().ok, true);
  assert.equal(barrelB.getComponent('WeaponBarrel').props.fireRate, 6.0);

  // 单组件 Revert (新增组件删除 & 移除组件恢复) + Undo 往返
  assert.equal(ctrl.revertPropertyOverride(addedDiff).ok, true);
  assert.equal(turretA.getComponent('ReactiveShield'), null);
  assert.equal(ctrl.undo().ok, true);
  assert.ok(turretA.getComponent('ReactiveShield'));
  assert.equal(ctrl.revertPropertyOverride(removedDiff).ok, true);
  assert.ok(barrelA.getComponent('LaserSight'));

  // Apply All + Undo + Revert All + Undo 全量往返
  assert.equal(ctrl.applyAllOverrides(tankA).ok, true); assert.equal(ctrl.computeDiff(tankA).length, 0);
  assert.equal(ctrl.undo().ok, true); assert.ok(ctrl.computeDiff(tankA).length >= 2);
  assert.equal(ctrl.revertAllOverrides(tankA).ok, true); assert.equal(ctrl.computeDiff(tankA).length, 0);
  assert.equal(ctrl.undo().ok, true); assert.ok(ctrl.computeDiff(tankA).length >= 2);
});

test('TC-D176-TA-02: FtPrefabStageEditorPanel 面包屑/天青导引条/自动保存/交互 Apply-Revert + 4 轮 +0/+0', () => {
  const { world, prefabLibrary, tankA } = buildThreeLevelNestedPrefabFixture();
  const env = createMiniDomEnv();
  const autoSaveEvents = [];

  for (let round = 0; round < 4; round += 1) {
    const panel = createFtPrefabStageEditorPanel({
      container: env.body, doc: env.doc, windowObject: env.win, world, prefabLibrary,
      initiallyOpen: true, onAutoSave: (evt) => autoSaveEvents.push(evt),
    });
    assert.equal(panel.enterPrefabStage(tankA), true);
    assert.equal(panel.getState().overrideCount, 5);
    const nodes = env.walk(panel.root);
    assert.equal(nodes.filter((n) => n.dataset?.ftOverrideRow).length, 5);
    nodes.find((n) => n.dataset?.ftPrefabDrill === 'Turret_NestedPrefab').click();
    assert.deepEqual(panel.getState().breadcrumbs.map((c) => c.label), ['主场景', 'Tank_Prefab', 'Turret_NestedPrefab']);
    if (round === 0) {
      env.walk(panel.root).find((n) => n.dataset?.ftPrefabAutosave).click(); assert.equal(panel.getAutoSave(), false);
      env.walk(panel.root).find((n) => n.dataset?.ftPrefabAutosave).click(); assert.equal(panel.getAutoSave(), true);
      env.walk(panel.root).find((n) => n.dataset?.ftOverrideRevertAll).click(); assert.equal(panel.getState().overrideCount, 0);
      assert.ok(autoSaveEvents.length >= 1);
      env.walk(panel.root).find((n) => n.dataset?.ftPrefabUndo).click(); assert.equal(panel.getState().overrideCount, 4);
    }
    env.walk(panel.root).find((n) => n.dataset?.ftPrefabExitStage).click();
    assert.equal(panel.getState().inPrefabStage, false);
    panel.dispose();
  }
  assert.equal(env.body.children.length, 0, '4 轮销毁后 DOM 子节点须严格 +0');
  assert.equal(env.win.listenerCount(), 0, '4 轮销毁后 window 监听须严格 +0');
});

test('TC-D176-TA-03: FT → 场景菜单挂接 scene_prefab_stage (保 37 项契约) + docs/plan 同步 + docs:check 全绿', () => {
  assert.equal(CANONICAL_FT_MENU_SPEC.length, 37);
  assert.equal(CANONICAL_FT_MENU_SPEC.find((item) => item.id === 'scene_prefab_stage')?.groupId, 'scene');
  assert.deepEqual(CANONICAL_HISTORY_SUBMENU.map((c) => c.id), ['edit_history_panel', 'edit_clear_history']);
  const reg = createFtEditorMenuRegistry(); let openedStage = 0;
  populateCanonicalFtEditorMenu(reg, { scene_prefab_stage: () => { openedStage += 1; } });
  assert.equal(reg.triggerItem('scene_prefab_stage'), true); assert.equal(openedStage, 1);

  assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'plan', 'ROADMAP.md'), 'utf8').includes('FtPrefabStageEditorPanel'));
  assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'plan', 'NEXT_PLANS.md'), 'utf8').includes('FtPrefabOverrideDiffModel'));
  const checkOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools', 'build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(checkOut.includes('PASS') && checkOut.includes('断链: 0') && checkOut.includes('盘符泄漏: 0'));
});

test('TC-D176-TA-04: 行预算/0 innerHTML/0 旧深蓝/0 Emoji/0 裸 THREE/0 盘符 + --release 0 B 物理剥离', async () => {
  const budgets = [['editor/FtPrefabOverrideDiffModel.js', 220], ['editor/FtPrefabStageEditorPanel.js', 300], ['tests/Decision176PrefabStageAndOverrides.test.mjs', 220]];
  const legacyBlueRe = /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa/i, emojiRe = /[\u{1F300}-\u{1FAFF}]/u;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//;
  const innerHtmlToken = ['.', 'inner', 'HTML'].join('');
  for (const [rel, maxLines] of budgets) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const clean = stripJsComments(raw);
    assert.ok(raw.split(/\r?\n/).length <= maxLines, `${rel} 超出行预算 ${maxLines}L`);
    assert.equal(clean.includes(innerHtmlToken), false, `${rel} 严禁动态 HTML 注入`);
    assert.equal(emojiRe.test(raw), false); assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false);
    assert.equal(driveRe.test(raw), false);
    if (rel.startsWith('editor/')) {
      assert.equal(legacyBlueRe.test(raw), false, `${rel} 严禁旧深蓝色值`);
      assert.equal(/\bTHREE\.[A-Za-z_]\w*/.test(clean), false, `${rel} 严禁裸 THREE.*`);
    }
  }
  assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, 'editor/FtPrefabStageEditorPanel.js'), 'utf8').includes('border-left:2px solid var(--ft-accent-hi'));

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d176-prefab-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d176-ta');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtPrefabOverrideDiffModel.js'), path.join(src, 'FTEngine', 'editor', 'FtPrefabOverrideDiffModel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtPrefabStageEditorPanel.js'), path.join(src, 'FTEngine', 'editor', 'FtPrefabStageEditorPanel.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd176-ta', productName: 'FTEngine D176 TA', appIdentifier: 'com.feitu.d176ta', version: '0.25.0.0', semverVersion: '0.25.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/');
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});
