// Decision181EditorV030WorkbenchConvergence.test.mjs — 决策 #181 Wave 1C v1100 旗舰工作台全域挂接、Timeline 边缘修剪与 docs/plan v0.30.0.0 守门单测（<=220L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFtSceneGraphWorld, createFtComponentRegistry, createFtPrefabLibrary, createFtSceneTransactionBus, FT_TRANSACTION_OPS, serializeWorld } from '../foundation/scene-graph/index.js';
import { FT_TIMELINE_MIN_CLIP_DURATION_SEC, createFtTimelineSequencerPanel } from '../editor/FtTimelineSequencerPanel.js';
import { mountFtEditorV030WorkbenchKit } from '../editor/panels/FtEditorV030WorkbenchKit.js';
import { CANONICAL_FT_MENU_GROUPS, CANONICAL_FT_MENU_SPEC, CANONICAL_GAMEPLAY_TOOLS_SUBMENU, CANONICAL_WINDOW_SUBMENU, createFtEditorMenuRegistry, populateCanonicalFtEditorMenu } from '../editor/FtEditorMenuRegistry.js';
import { stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMiniDomEnv() {
  const winListeners = new Map();
  const makeNode = (tag) => {
    const cls = new Set(), listeners = new Map(), attrs = new Map();
    return {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', title: '', textContent: '', disabled: false,
      style: {}, dataset: {}, children: [], parentNode: null, get firstChild() { return this.children[0] || null; },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) cls.add(c); },
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      setAttribute(k, v) { attrs.set(k, String(v)); }, getAttribute: (k) => attrs.get(k) ?? null,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 24, right: 600, bottom: 24 }),
      appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; },
      append(...items) { for (const it of items) if (it) this.appendChild(it); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      replaceChildren(...items) { for (const c of this.children.splice(0)) c.parentNode = null; for (const it of items) this.appendChild(it); },
      remove() { this.parentNode?.removeChild(this); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      dispatch(t, ev = {}) { for (const fn of [...(listeners.get(t) || [])]) fn({ target: this, stopPropagation() {}, preventDefault() {}, ...ev }); },
      click() { if (!this.disabled) this.dispatch('click'); },
    };
  };
  const head = makeNode('head'), body = makeNode('body'), html = makeNode('html');
  const doc = {
    head, body, documentElement: html,
    createElement: (tag) => { const n = makeNode(tag); n.ownerDocument = doc; return n; },
    createElementNS: (_ns, tag) => { const n = makeNode(tag); n.ownerDocument = doc; return n; },
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), parentNode: null, remove() {} }),
    getElementById: (id) => [...head.children, ...body.children].find((n) => n.id === id) || null,
  };
  head.ownerDocument = doc; body.ownerDocument = doc; html.ownerDocument = doc;
  const win = {
    innerWidth: 1440, innerHeight: 900,
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    dispatch(t, ev = {}) { for (const fn of [...(winListeners.get(t) || [])]) fn({ stopPropagation() {}, preventDefault() {}, ...ev }); },
    listenerCount: () => [...winListeners.values()].reduce((s, set) => s + set.size, 0),
  };
  const walk = (root, out = []) => { if (!root) return out; out.push(root); for (const c of root.children || []) walk(c, out); return out; };
  return { doc, body, head, win, walk };
}

test('TC-D181-TA-01: FtTimelineSequencerPanel Clip 左右边缘拖拽修剪（防越界/最小 0.2s/锁轨保护）+ 4 轮 +0/+0', () => {
  assert.equal(FT_TIMELINE_MIN_CLIP_DURATION_SEC, 0.2);
  const env = createMiniDomEnv(), trimEvents = [];
  for (let round = 0; round < 4; round += 1) {
    const panel = createFtTimelineSequencerPanel({
      container: env.body, doc: env.doc, windowObject: env.win, initiallyOpen: true, durationSec: 12,
      tracks: [
        { id: 'camera', type: 'camera', clips: [{ id: 'c1', name: '广角推镜', startSec: 2, endSec: 6 }] },
        { id: 'audio', type: 'audio', locked: true, clips: [{ id: 'a1', name: '锁轨音频', startSec: 1, endSec: 5 }] },
      ],
      onTrimClip: (ev) => trimEvents.push(ev),
    });
    const leftH = env.walk(panel.root).find((n) => n.dataset?.ftTlTrimLeft === 'c1');
    const rightH = env.walk(panel.root).find((n) => n.dataset?.ftTlTrimRight === 'c1');
    assert.ok(leftH && rightH, '每个 Clip 须挂载左右修剪手柄');
    leftH.dispatch('pointerdown', { clientX: 100 }); env.win.dispatch('pointermove', { clientX: 150 }); env.win.dispatch('pointerup', {});
    const c1 = panel.getState().tracks.find((t) => t.id === 'camera').clips[0];
    assert.deepEqual([c1.startSec, c1.endSec, c1.durationSec], [3, 6, 3]);
    assert.equal(panel.trimClip('camera', 'c1', { startSec: -5 }).startSec, 0);
    assert.equal(panel.trimClip('camera', 'c1', { startSec: 9.5 }).startSec, 5.8);
    assert.equal(panel.trimClip('camera', 'c1', { endSec: 20 }).endSec, 12);
    assert.equal(panel.trimClip('camera', 'c1', { endSec: 2 }).durationSec, 0.2);
    assert.equal(panel.trimClip('audio', 'a1', { startSec: 2 }).reason, 'track_locked');
    const lockedH = env.walk(panel.root).find((n) => n.dataset?.ftTlTrimLeft === 'a1');
    lockedH.dispatch('pointerdown', { clientX: 50 }); env.win.dispatch('pointermove', { clientX: 200 }); env.win.dispatch('pointerup', {});
    assert.equal(panel.getState().tracks.find((t) => t.id === 'audio').clips[0].startSec, 1);
    panel.dispose();
  }
  assert.ok(trimEvents.length >= 4);
  assert.equal(env.body.children.length, 0); assert.equal(env.win.listenerCount(), 0);
});

test('TC-D181-TA-02: FtEditorV030WorkbenchKit 五大能力联动（PIE 原子回滚/Timeline/Prefab 舞台/GAS 存档/任务多语言）+ 4 轮 +0/+0', async () => {
  const env = createMiniDomEnv(), topbar = env.doc.createElement('div');
  env.body.appendChild(topbar);
  for (let round = 0; round < 4; round += 1) {
    const world = createFtSceneGraphWorld({ worldName: 'V030KitWorld', isEditMode: true });
    const registry = createFtComponentRegistry(), prefabLibrary = createFtPrefabLibrary({ registry });
    prefabLibrary.registerPrefab({ prefabId: 'prefab_turret', label: 'Turret Mk1', root: { localId: 'root', name: 'Turret', components: [{ type: 'FtMeshRenderer', props: { color: '#d97706', roughness: 0.4 } }] } });
    const inst = prefabLibrary.instantiatePrefab(world, 'prefab_turret', { name: 'NorthTurret', overrides: { 'FtMeshRenderer.roughness': 0.8 } }).root;
    const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary });
    const baselineDoc = serializeWorld(world, { registry, prefabLibrary });
    let sel = [inst.id];
    const kit = mountFtEditorV030WorkbenchKit({ doc: env.doc, windowObject: env.win, parent: env.body, topbarContainer: topbar, playButtonId: 'btn-play-toggle', world, registry, prefabLibrary, bus, getSelection: () => sel, setSelection: (ids) => { sel = ids; } });
    env.walk(topbar).find((n) => n.dataset?.ftPiePlay).click(); assert.equal(kit.pieSandbox.getMode(), 'playing');
    bus.execute({ op: FT_TRANSACTION_OPS.SPAWN, id: 'rt_temp', name: 'RuntimeTemp' }); inst.transform.setLocalPosition(88, 9, -77);
    env.walk(topbar).find((n) => n.dataset?.ftPieStep).click(); assert.equal(kit.pieSandbox.getMode(), 'paused');
    env.walk(topbar).find((n) => n.dataset?.ftPieStop).click(); assert.equal(kit.pieSandbox.getMode(), 'editing');
    assert.deepEqual(serializeWorld(world, { registry, prefabLibrary }), baselineDoc);
    assert.equal(kit.openPanel('timeline'), true); assert.equal(kit.openPanel('prefab'), true); assert.equal(kit.prefabStagePanel.getState().overrideCount, 1);
    assert.equal(kit.openPanel('gas_save'), true); assert.equal(kit.gasSystem.tryActivateAbility('ability_overdrive').activated, true);
    assert.equal(kit.openPanel('quest_l10n'), true); assert.equal(kit.questL10nPanel.setLocale('ja-JP'), 'ja-JP');
    assert.ok(kit.questL10nPanel.getState().missingKeyCount >= 1 && kit.getCommandPaletteExtras().length >= 4);
    await Promise.resolve();
    kit.dispose();
  }
  assert.equal(topbar.children.length, 0); assert.equal(env.body.children.length, 1); assert.equal(env.win.listenerCount(), 0);
});

test('TC-D181-TA-03: 跨页固定 6 组 37 项 FT 菜单 100% 一致无重复 + v1100 挂接 + docs/plan v0.30.0.0 & docs:check 全绿', () => {
  assert.deepEqual(CANONICAL_FT_MENU_GROUPS.map((g) => g.id), ['file', 'edit', 'scene', 'rendering', 'tools', 'view']);
  assert.equal(CANONICAL_FT_MENU_SPEC.length, 37);
  assert.equal(CANONICAL_GAMEPLAY_TOOLS_SUBMENU.length, 2); assert.equal(CANONICAL_WINDOW_SUBMENU.length, 3);
  const seen = new Set();
  for (const item of CANONICAL_FT_MENU_SPEC) {
    assert.equal(seen.has(item.id), false, `重复菜单 ID: ${item.id}`); seen.add(item.id);
    for (const ch of item.children || []) { assert.equal(seen.has(ch.id), false, `重复子菜单 ID: ${ch.id}`); seen.add(ch.id); }
  }
  const regA = createFtEditorMenuRegistry(), regB = createFtEditorMenuRegistry();
  let tlHits = 0, gasHits = 0, qHits = 0, winHits = 0;
  populateCanonicalFtEditorMenu(regA, { view_timeline_sequencer: () => { tlHits += 1; }, tools_gas_save_inspector: () => { gasHits += 1; }, tools_quest_l10n_inspector: () => { qHits += 1; }, toggle_all_floating_windows: () => { winHits += 1; } });
  populateCanonicalFtEditorMenu(regB, {});
  assert.deepEqual(regA.listMenus().map((g) => `${g.id}:[${g.items.map((i) => i.id).join(',')}]`), regB.listMenus().map((g) => `${g.id}:[${g.items.map((i) => i.id).join(',')}]`));
  assert.equal(regA.triggerItem('view_timeline_sequencer'), true); assert.equal(regA.triggerItem('tools_gas_save_inspector'), true);
  assert.equal(regA.triggerItem('tools_quest_l10n_inspector'), true); assert.equal(regA.triggerItem('toggle_all_floating_windows'), true);
  assert.deepEqual([tlHits, gasHits, qHits, winHits], [1, 1, 1, 1]);

  const v1100 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1100-data-driven-gameobject-editor-demo.html'), 'utf8');
  assert.ok(v1100.includes('mountFtEditorV030WorkbenchKit') && v1100.includes('__FT_V1100_V030_KIT__') && v1100.includes('getCanonicalMenuHandlers'));
  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), 'utf8'));
  assert.match(String(manifest.version || ''), /^0\.[3-9]\d\.\d+\.\d+$/, 'docs-manifest.json 须同步至 >= 0.30.0.0');
  const roadmap = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/ROADMAP.md'), 'utf8');
  assert.ok(roadmap.includes('v0.30.0.0') && roadmap.includes('FtEditorV030WorkbenchKit'));
  assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/NEXT_PLANS.md'), 'utf8').includes('#181') && fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/COMPLETED_MILESTONES.md'), 'utf8').includes('v0.29.0.0'));
  const checkOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(checkOut.includes('PASS') && checkOut.includes('断链: 0') && checkOut.includes('盘符泄漏: 0'));
});

test('TC-D181-TA-04: 行预算 / 0 innerHTML / 0 旧深蓝 / 0 Emoji / 0 裸 THREE / 0 盘符 + --release 0 B 物理剥离', async () => {
  const budgets = [
    ['editor/FtTimelineSequencerPanel.js', 300], ['editor/FtCanonicalEditorMenu.js', 160],
    ['editor/panels/FtEditorV030WorkbenchKit.js', 260], ['examples/v1100-data-driven-gameobject-editor-demo.html', 420],
    ['tests/Decision181EditorV030WorkbenchConvergence.test.mjs', 220],
  ];
  const legacyBlue = /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa|#38bdf8/i, emoji = /[\u{1F300}-\u{1FAFF}]/u;
  const drive = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, innerTok = ['.', 'inner', 'HTML'].join('');
  for (const [rel, cap] of budgets) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8'), clean = stripJsComments(raw);
    assert.ok(raw.split(/\r?\n/).length <= cap, `${rel} 超出行预算 ${cap}L`);
    assert.equal(clean.includes(innerTok), false, `${rel} 严禁动态 HTML 注入`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false, `${rel} 严禁空 catch`);
    assert.equal(drive.test(raw), false, `${rel} 严禁盘符`);
    if (rel.startsWith('editor/')) {
      assert.equal(legacyBlue.test(raw), false, `${rel} 严禁旧深蓝`);
      assert.equal(emoji.test(raw), false, `${rel} 严禁 Emoji`);
      assert.equal(/\bTHREE\.[A-Za-z_]\w*/.test(clean), false, `${rel} 严禁裸 THREE.*`);
    }
  }
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d181-ta-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor', 'panels'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'docs', 'plan'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d181-v030');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/panels/FtEditorV030WorkbenchKit.js'), path.join(src, 'FTEngine/editor/panels/FtEditorV030WorkbenchKit.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), path.join(src, 'FTEngine/docs/docs-manifest.json'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd181-ta', productName: 'FTEngine D181', appIdentifier: 'com.feitu.d181', version: '0.30.0.0', semverVersion: '0.30.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'docs')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});
