// Decision157EditorPhase2.test.mjs — FTEditor 3.0 Phase 2 专项单测（<=260L · 0 盘符 · 0 空 catch）。
// 覆盖：1) FtDetailsInspector（FtComponentSchema.ui / 搜索 / Modified Only / 单字段&组件 Reset 齿轮 / 4轮 +0/+0）；
//       2) FtContentDrawer（Ctrl+Space / 搜索分类 / Pin 钉选 / Esc&外点收起 / 4轮 +0/+0）与 FtCommandPalette（Ctrl+K / 模糊检索 / 输入框焦点避让 / 4轮 +0/+0）；
//       3) 全量 FTEngine/editor/ 零动态 HTML 拼接 + 零 foundation/ 反向依赖 + v1100/v0920 接线 + --release 0 B 物理剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  FT_FIELD_TYPES, FT_TRANSACTION_OPS,
  createFtSceneGraphWorld, defineComponentSchema, createFtComponentRegistry,
  createFtPrefabLibrary, createFtSceneTransactionBus,
} from '../foundation/scene-graph/index.js';
import {
  createFtDetailsInspector, isFieldModifiedFromDefault,
  createFtContentDrawer, createFtCommandPalette, buildDefaultEditorCommands,
  isCommandShortcutExemptTarget, mountFtEditorPhase2Kit,
} from '../editor/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMiniDom() {
  const mkLs = () => {
    const m = new Map();
    return {
      add: (t, fn) => { if (!m.has(t)) m.set(t, new Set()); m.get(t).add(fn); },
      remove: (t, fn) => m.get(t)?.delete(fn),
      emit: (t, ev = {}) => { const s = m.get(t); if (s) for (const fn of [...s]) fn(ev); return ev; },
      count: () => [...m.values()].reduce((a, s) => a + s.size, 0),
    };
  };
  let docRef = null;
  const mkEl = (tag) => {
    const ls = mkLs(), cls = new Set(), attrs = {};
    return {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', title: '', textContent: '', disabled: false,
      isContentEditable: false, dataset: {}, children: [], parentNode: null, ownerDocument: docRef,
      style: { set cssText(v) { this._raw = v; }, get cssText() { return this._raw || ''; } },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
      classList: { add: (...cs) => cs.forEach((c) => c && cls.add(c)), remove: (...cs) => cs.forEach((c) => cls.delete(c)), toggle: (c, f) => { const on = f === undefined ? !cls.has(c) : Boolean(f); if (on) cls.add(c); else cls.delete(c); return on; }, contains: (c) => cls.has(c) },
      setAttribute: (k, v) => { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null,
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      append(...ns) { for (const n of ns) if (n) this.appendChild(n); },
      replaceChildren(...ns) { for (const c of [...this.children]) this.removeChild(c); for (const n of ns) if (n) this.appendChild(n); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      contains(t) { let cur = t; while (cur) { if (cur === this) return true; cur = cur.parentNode; } return false; },
      focus() {},
      addEventListener: (t, fn) => ls.add(t, fn), removeEventListener: (t, fn) => ls.remove(t, fn),
      trigger: (t, ex = {}) => ls.emit(t, { type: t, target: ex.target || null, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...ex }),
      listenerCount: () => ls.count(),
    };
  };
  const head = mkEl('head'), body = mkEl('body'), winLs = mkLs();
  const walk = (n, out = []) => { if (!n) return out; out.push(n); for (const c of (n.children || [])) walk(c, out); return out; };
  docRef = {
    head, body, documentElement: body,
    createElement: (tag) => { const n = mkEl(tag); n.ownerDocument = docRef; return n; },
    createElementNS: (_ns, tag) => { const n = mkEl(tag); n.ownerDocument = docRef; return n; },
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), parentNode: null, remove() { this.parentNode?.removeChild?.(this); } }),
    getElementById: (id) => [...walk(head), ...walk(body)].find((n) => n.id === id) || null,
  };
  head.ownerDocument = docRef; body.ownerDocument = docRef;
  const win = {
    document: docRef,
    addEventListener: (t, fn) => winLs.add(t, fn), removeEventListener: (t, fn) => winLs.remove(t, fn),
    trigger: (t, ex = {}) => winLs.emit(t, { type: t, target: ex.target || body, preventDefault() { this.defaultPrevented = true; }, ...ex }),
    listenerCount: () => winLs.count(),
  };
  return { doc: docRef, win, body, walk };
}

test('TC-D157-01 [C1]: FtDetailsInspector 搜索过滤 / Modified Only / 单字段&组件 Reset 齿轮 / FtComponentSchema.ui + 4 轮 +0/+0', () => {
  assert.equal(isFieldModifiedFromDefault(1.0, 1.0), false);
  assert.equal(isFieldModifiedFromDefault(2.5, 1.0), true);
  assert.equal(isFieldModifiedFromDefault([1, 2, 3], [1, 2, 3]), false);

  const env = createMiniDom();
  const world = createFtSceneGraphWorld({ worldName: 'D157Test' });
  const registry = createFtComponentRegistry();
  const lightSchema = defineComponentSchema({
    type: 'TestSunComp', label: 'Sun Light', category: 'Lighting',
    fields: {
      intensity: { type: FT_FIELD_TYPES.NUMBER, label: 'Intensity', default: 1.0, min: 0, max: 10, ui: { unit: 'lux', order: 1, searchTags: ['sun', '亮度'], modifiedDefault: 1.0 } },
      temperature: { type: FT_FIELD_TYPES.NUMBER, label: 'Temp', default: 5500, min: 1500, max: 12000, ui: { unit: 'K', order: 2, searchTags: ['kelvin'] } },
      castShadow: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Shadow', default: true, ui: { order: 3 } },
    },
  });
  registry.register(lightSchema);
  const prefabLibrary = createFtPrefabLibrary({ registry });
  const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary });
  const go = world.createGameObject({ id: 'sun_01', name: 'MainSun', position: [0, 5, 0] });
  go.addComponent(registry.instantiate('TestSunComp', { intensity: 3.4, temperature: 5500, castShadow: true }).component);

  const host = env.doc.createElement('div');
  env.body.appendChild(host);

  for (let round = 0; round < 4; round += 1) {
    const insp = createFtDetailsInspector({ container: host, world, registry, prefabLibrary, bus, doc: env.doc, windowObject: env.win });
    insp.setSelection(go.id);
    // 搜索标签命中 '亮度'
    insp.setSearchQuery('亮度');
    assert.deepEqual(insp.getVisibleFieldsSnapshot().map((x) => x.field), ['intensity']);
    insp.setSearchQuery('');
    // Modified Only 仅保留偏离默认值的字段 (Transform.position + TestSunComp.intensity)
    insp.setModifiedOnly(true);
    const modFields = insp.getVisibleFieldsSnapshot().map((x) => `${x.componentType}.${x.field}`);
    assert.deepEqual(modFields, ['Transform.position', 'TestSunComp.intensity']);
    // 单字段 Reset 齿轮还原 intensity -> 1.0，再 Ctrl+Z 撤销恢复 3.4
    assert.equal(insp.resetField('TestSunComp', 'intensity').ok, true);
    assert.equal(go.getComponent('TestSunComp').props.intensity, 1.0);
    assert.equal(bus.undo().ok, true);
    assert.equal(go.getComponent('TestSunComp').props.intensity, 3.4);
    // 整组件 Reset 齿轮原子还原
    bus.execute({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: go.id, componentType: 'TestSunComp', field: 'temperature', value: 3200 });
    assert.equal(insp.resetComponent('TestSunComp').ok, true);
    assert.equal(go.getComponent('TestSunComp').props.intensity, 1.0);
    assert.equal(go.getComponent('TestSunComp').props.temperature, 5500);
    bus.undo(); bus.undo();
    insp.dispose();
  }
  assert.equal(env.win.listenerCount(), 0, 'FtDetailsInspector 4 轮后 window 监听必须归零');
  assert.equal(host.children.length, 0, 'FtDetailsInspector 4 轮后容器 DOM 必须归零');
});

test('TC-D157-02 [C2 & C3]: FtContentDrawer (Ctrl+Space/Pin/分类) + FtCommandPalette (Ctrl+K/模糊搜索/输入框焦点避让) 4 轮 +0/+0', () => {
  const env = createMiniDom();
  const baseBodyCount = env.body.children.length;
  const inputNode = env.doc.createElement('input');
  assert.equal(isCommandShortcutExemptTarget(inputNode), true);
  assert.equal(isCommandShortcutExemptTarget(env.body), false);

  for (let round = 0; round < 4; round += 1) {
    const picked = [];
    const drawer = createFtContentDrawer({ parent: env.body, doc: env.doc, windowObject: env.win, onSelectItem: (it) => picked.push(it.id) });
    assert.equal(drawer.isOpen(), false);
    env.win.trigger('keydown', { ctrlKey: true, code: 'Space', key: ' ' });
    assert.equal(drawer.isOpen(), true);
    drawer.setCategory('material');
    assert.ok(drawer.getVisibleItems().every((i) => i.category === 'material'));
    drawer.setPinned(true);
    env.win.trigger('pointerdown', { target: env.body });
    assert.equal(drawer.isOpen(), true, 'Pin 钉选态点击外部不得收起');
    drawer.setPinned(false);
    env.win.trigger('keydown', { code: 'Escape', key: 'Escape' });
    assert.equal(drawer.isOpen(), false, '非 Pin 态按 Esc 自动收起');
    drawer.dispose();

    const executed = [];
    const cmds = buildDefaultEditorCommands({ applyTheme: (id) => executed.push(`theme:${id}`), toggleDrawer: () => executed.push('drawer'), openPublish: () => executed.push('publish'), openDebugger: () => executed.push('debugger'), focusSelection: () => executed.push('focus'), setGizmoMode: (m) => executed.push(`gizmo:${m}`), saveScene: () => executed.push('save') });
    const pal = createFtCommandPalette({ commands: cmds, parent: env.body, doc: env.doc, windowObject: env.win, enableSingleKeyHotkeys: true });
    // 输入框聚焦时不误触 W/F 单键
    env.win.trigger('keydown', { key: 'w', target: inputNode });
    env.win.trigger('keydown', { key: 'f', target: inputNode });
    assert.equal(executed.length, 0, '输入框聚焦时单键快捷键必须避让');
    // 视口画布焦点正常触发单键
    env.win.trigger('keydown', { key: 'f', target: env.body });
    assert.deepEqual(executed, ['focus']);
    // Ctrl+K 打开 + 模糊搜索「宋韵」+ Enter 执行
    env.win.trigger('keydown', { ctrlKey: true, key: 'k' });
    assert.equal(pal.isOpen(), true);
    const hits = pal.setQuery('宋韵');
    assert.equal(hits[0]?.id, 'theme.song_dunhuang');
    env.win.trigger('keydown', { key: 'Enter' });
    assert.equal(pal.isOpen(), false);
    assert.deepEqual(executed, ['focus', 'theme:song_dunhuang']);
    pal.dispose();

    const kit = mountFtEditorPhase2Kit({ doc: env.doc, windowObject: env.win, parent: env.body, triggerContainer: env.body });
    kit.dispose();
  }
  assert.equal(env.win.listenerCount(), 0, 'Drawer/Palette/Kit 4 轮后 window 监听必须严格 +0');
  assert.equal(env.body.children.length, baseBodyCount, 'Drawer/Palette/Kit 4 轮后 body DOM 必须严格 +0');
});

test('TC-D157-03 [C4 & C5]: 全量 editor/ 零动态 HTML 拼接 + 行预算 + 零 foundation 反向依赖 + v1100/v0920 接线 + --release 0 B 物理剥离', async () => {
  const badHtml = new RegExp('\\.' + 'inner' + 'HTML\\b');
  const emptyCatch = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//;
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;

  // 1) 递归扫描 FTEngine/editor/ 全部 .js/.mjs 源码：严格 0 处动态 innerHTML
  const walkJs = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkJs(full, out);
      else if (/\.(?:js|mjs)$/.test(ent.name)) out.push(full);
    }
    return out;
  };
  const editorFiles = walkJs(path.join(ENGINE_ROOT, 'editor'));
  assert.ok(editorFiles.length >= 80);
  const badFiles = [];
  for (const full of editorFiles) {
    const src = fs.readFileSync(full, 'utf8');
    const nc = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    if (badHtml.test(nc)) badFiles.push(path.relative(ENGINE_ROOT, full));
  }
  assert.deepEqual(badFiles, [], `FTEngine/editor/ 严禁残留动态 HTML 拼接: ${badFiles.join(', ')}`);

  // 2) 新建 Phase 2 模块与测试行预算 + 卫生红线 + 0 Emoji
  const caps = [
    ['editor/ui-core/FtSafeDom.js', 70], ['editor/panels/FtDetailsInspector.js', 340],
    ['editor/panels/FtContentDrawer.js', 260], ['editor/panels/FtCommandPalette.js', 240],
    ['editor/panels/FtEditorPhase2Kit.js', 100], ['examples/v1100-data-driven-gameobject-editor-demo.html', 420],
    ['tests/Decision157EditorPhase2.test.mjs', 260],
  ];
  for (const [rel, cap] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= cap, `${rel} 超出行预算 ${cap}L`);
    assert.equal(emptyCatch.test(src), false, `${rel} 严禁空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 严禁硬编码盘符`);
    if (rel.startsWith('editor/')) {
      const nc = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
      assert.equal(emojiRe.test(nc), false, `${rel} 严禁 Emoji 结构图标`);
    }
  }

  // 3) foundation/ 零反向依赖 editor/ + v1100/v0920 接线断言
  for (const full of walkJs(path.join(ENGINE_ROOT, 'foundation'))) {
    const src = fs.readFileSync(full, 'utf8');
    assert.equal(/from\s+['"][^'"]*\/editor\//.test(src), false, `foundation 严禁反向导入 editor/: ${full}`);
  }
  const v1100 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1100-data-driven-gameobject-editor-demo.html'), 'utf8');
  const v0920 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html'), 'utf8');
  assert.ok(v1100.includes('createFtDetailsInspector') && v1100.includes('mountFtEditorPhase2Kit'));
  assert.ok(v0920.includes('mountFtEditorPhase2Kit'));

  // 4) --release 0 B 物理剥离
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d157-strip-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor', 'panels'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d157-release');\n");
    for (const f of ['FtDetailsInspector.js', 'FtContentDrawer.js', 'FtCommandPalette.js', 'FtEditorPhase2Kit.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'panels', f), path.join(src, 'FTEngine', 'editor', 'panels', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd157-release-check', productName: 'FTEngine D157', appIdentifier: 'com.feitu.d157', version: '0.14.0.0', semverVersion: '0.14.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});
