// Decision162EditorPhase3.test.mjs — FTEditor 3.0 Phase 3 全链路收官专项单测（<=260L · 0 盘符 · 0 空 catch）。
// 覆盖：1) 8 层 Z-Index 令牌大一统与零魔法数；2) 3 套工作台布局预设持久化与 Ctrl+K 联动；
//       3) FtDetailsInspector 多选混合态「— (多值混合)」+ 单次原子批量 Undo + Canvas 2D LookDev 预览色球；
//       4) Ctrl+/ 快捷键速查弹窗 4 轮 +0/+0、v1100/v0920 接线、全库 editor/ 零动态 .innerHTML 与 --release 0 B 物理剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  createFtSceneGraphWorld, createFtComponentRegistry, createFtPrefabLibrary, createFtSceneTransactionBus,
} from '../foundation/scene-graph/index.js';
import {
  FT_UI_Z_LAYERS, FT_UI_Z_INDEX, buildFtUiThemeCss,
  FT_WORKSPACE_LAYOUT_STORAGE_KEY, FT_WORKSPACE_LAYOUT_PRESETS, listFtWorkspaceLayoutPresets,
  createFtWorkspaceLayoutManager, createFtShortcutHelpModal, FT_EDITOR_SHORTCUT_GROUPS,
  FT_MIXED_VALUE_LABEL, computeMultiSelectFieldState, renderLookDevSphere2D,
  createFtDetailsInspector, createFtCommandPalette, buildDefaultEditorCommands,
  mountFtEditorPhase3Kit,
} from '../editor/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMiniDom() {
  const mkLs = () => {
    const m = new Map();
    return {
      add: (t, fn) => { if (!m.has(t)) m.set(t, new Set()); m.get(t).add(fn); }, remove: (t, fn) => m.get(t)?.delete(fn),
      emit: (t, ev = {}) => { const s = m.get(t); if (s) for (const fn of [...s]) fn(ev); return ev; },
      count: () => [...m.values()].reduce((a, s) => a + s.size, 0),
    };
  };
  let docRef = null;
  const mkEl = (tag) => {
    const ls = mkLs(), cls = new Set(), attrs = {};
    return {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', checked: false, title: '', textContent: '', disabled: false, placeholder: '', dataset: {}, children: [], parentNode: null, ownerDocument: docRef,
      style: { cssText: '', display: '', gridTemplateColumns: '' },
      get className() { return [...cls].join(' '); }, set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
      classList: { add: (...cs) => cs.forEach((c) => c && cls.add(c)), remove: (...cs) => cs.forEach((c) => cls.delete(c)), toggle: (c, f) => { const on = f === undefined ? !cls.has(c) : Boolean(f); if (on) cls.add(c); else cls.delete(c); return on; }, contains: (c) => cls.has(c) },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null, get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; }, append(...ns) { for (const n of ns) if (n) this.appendChild(n); },
      replaceChildren(...ns) { this.children.length = 0; for (const n of ns) if (n) this.appendChild(n); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      contains(t) { let cur = t; while (cur) { if (cur === this) return true; cur = cur.parentNode; } return false; },
      focus() {}, click() {}, addEventListener: (t, fn) => ls.add(t, fn), removeEventListener: (t, fn) => ls.remove(t, fn),
      trigger: (t, ex = {}) => ls.emit(t, { type: t, target: ex.target || null, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...ex }), listenerCount: () => ls.count(),
    };
  };
  const walk = (n, out = []) => { if (!n) return out; out.push(n); for (const c of (n.children || [])) walk(c, out); return out; };
  const htmlEl = mkEl('html'), head = mkEl('head'), body = mkEl('body'), winLs = mkLs(), store = new Map();
  docRef = {
    documentElement: htmlEl, head, body,
    createElement: (tag) => { const n = mkEl(tag); n.ownerDocument = docRef; return n; }, createElementNS: (_ns, tag) => { const n = mkEl(tag); n.ownerDocument = docRef; return n; },
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t ?? ''), remove() {} }), getElementById: (id) => [...walk(head), ...walk(body)].find((n) => n.id === id) || null,
  };
  htmlEl.ownerDocument = docRef; head.ownerDocument = docRef; body.ownerDocument = docRef;
  const win = {
    document: docRef, localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    addEventListener: (t, fn) => winLs.add(t, fn), removeEventListener: (t, fn) => winLs.remove(t, fn), dispatchEvent: (ev) => winLs.emit(ev?.type || 'event', ev),
    trigger: (t, ex = {}) => winLs.emit(t, { type: t, preventDefault() { this.defaultPrevented = true; }, ...ex }), listenerCount: () => winLs.count(),
  };
  return { doc: docRef, win, body, htmlEl, store, walk };
}

test('TC-D162-01 [C1]: 8 层 Z-Index 令牌单调递增大一统 + 彻底消除视口控条/抽屉/命令面板/剖面浮层硬编码魔法数', () => {
  const ordered = [
    FT_UI_Z_LAYERS.viewportHud, FT_UI_Z_LAYERS.dockPanel, FT_UI_Z_LAYERS.drawer, FT_UI_Z_LAYERS.popover,
    FT_UI_Z_LAYERS.contextMenu, FT_UI_Z_LAYERS.modalCmd, FT_UI_Z_LAYERS.loadingOverlay, FT_UI_Z_LAYERS.toast,
  ];
  assert.deepEqual(ordered, [300, 400, 600, 700, 800, 900, 950, 1000]);
  for (let i = 1; i < ordered.length; i += 1) assert.ok(ordered[i] > ordered[i - 1], 'Z-Index 必须严格递增');
  assert.equal(FT_UI_Z_INDEX.loadingToast, 1000);

  const css = buildFtUiThemeCss();
  for (const tok of ['--z-viewport-hud:300', '--z-dock-panel:400', '--z-drawer:600', '--z-popover:700', '--z-context-menu:800', '--z-modal-cmd:900', '--z-loading-overlay:950', '--z-toast:1000']) {
    assert.ok(css.includes(tok), `FtUiTokens CSS 缺少令牌 ${tok}`);
  }
  const barSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/common/FtShowcaseControlBar.js'), 'utf8');
  const drawerSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'editor/panels/FtContentDrawer.js'), 'utf8');
  const cmdSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'editor/panels/FtCommandPalette.js'), 'utf8');
  const profSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'editor/FtPassProfilerOverlay.js'), 'utf8');
  assert.ok(barSrc.includes('var(--z-viewport-hud,300)') && !/z-index:\s*1200\b/.test(barSrc));
  assert.ok(drawerSrc.includes('var(--z-drawer,600)') && !/z-index:\s*1350\b/.test(drawerSrc));
  assert.ok(cmdSrc.includes('var(--z-modal-cmd,900)') && !/z-index:\s*1450\b/.test(cmdSrc));
  assert.ok(profSrc.includes('var(--z-dock-panel,400)') && !/z-index:\s*31\b/.test(profSrc));
});

test('TC-D162-02 [C2 & C4]: 3 套布局预设 localStorage 持久化 + Ctrl+K 联动 + Ctrl+/ 快捷键速查弹窗 4 轮 +0/+0', () => {
  assert.deepEqual(listFtWorkspaceLayoutPresets().map((p) => p.id), ['default', 'wide_viewport', 'profiler_debug']);
  assert.ok(FT_EDITOR_SHORTCUT_GROUPS.length >= 3);

  const env = createMiniDom();
  const baseBody = env.body.children.length;
  for (let round = 0; round < 4; round += 1) {
    env.store.clear();
    const topbar = env.doc.createElement('div');
    const ws = env.doc.createElement('div'), left = env.doc.createElement('div'), right = env.doc.createElement('div'), bottom = env.doc.createElement('div');
    env.body.append(topbar, ws, left, right, bottom);
    const applied = [];

    const mgr = createFtWorkspaceLayoutManager({
      doc: env.doc, windowObject: env.win, container: topbar,
      workspaceEl: ws, leftPaneEl: left, rightPaneEl: right, bottomPaneEl: bottom,
      onApply: (p) => applied.push(p.id),
    });
    assert.equal(mgr.getActivePresetId(), 'default');

    // 通过 Ctrl+K 命令面板检索并切换宽屏专注布局
    const modal = createFtShortcutHelpModal({ parent: env.body, doc: env.doc, windowObject: env.win });
    const palette = createFtCommandPalette({
      parent: env.body, doc: env.doc, windowObject: env.win,
      commands: buildDefaultEditorCommands({ applyLayoutPreset: (id) => mgr.applyPreset(id), openShortcuts: () => modal.open() }),
    });
    const layoutHits = palette.setQuery('宽屏');
    assert.equal(layoutHits[0]?.id, 'layout.wide_viewport');
    assert.equal(palette.executeById('layout.wide_viewport'), true);
    assert.equal(env.store.get(FT_WORKSPACE_LAYOUT_STORAGE_KEY), 'wide_viewport');
    assert.equal(left.style.display, 'none');
    assert.equal(right.style.display, 'none');
    assert.equal(ws.style.gridTemplateColumns, 'minmax(0, 1fr)');
    assert.ok(FT_WORKSPACE_LAYOUT_PRESETS.wide_viewport.viewportRatioHint >= 0.9);

    // 二次挂载应自动恢复 localStorage 中的 wide_viewport 布局
    mgr.dispose();
    const mgr2 = createFtWorkspaceLayoutManager({ doc: env.doc, windowObject: env.win, container: topbar, workspaceEl: ws, leftPaneEl: left, rightPaneEl: right, bottomPaneEl: bottom });
    assert.equal(mgr2.getActivePresetId(), 'wide_viewport');
    mgr2.applyPreset('profiler_debug');
    assert.equal(env.store.get(FT_WORKSPACE_LAYOUT_STORAGE_KEY), 'profiler_debug');
    assert.equal(right.style.display, '');

    // Ctrl+/ 弹出快捷键速查表 -> Esc 关闭
    assert.equal(modal.isOpen(), false);
    env.win.trigger('keydown', { key: '/', code: 'Slash', ctrlKey: true });
    assert.equal(modal.isOpen(), true);
    env.win.trigger('keydown', { key: 'Escape', code: 'Escape' });
    assert.equal(modal.isOpen(), false);

    // Phase 3 一键挂载套件 4 轮完整释放
    const kit = mountFtEditorPhase3Kit({ doc: env.doc, windowObject: env.win, parent: env.body, triggerContainer: topbar, layoutOptions: { workspaceEl: ws } });
    assert.ok(kit.layoutManager && kit.shortcutModal && kit.drawer && kit.palette);
    kit.dispose(); palette.dispose(); modal.dispose(); mgr2.dispose();
    for (const el of [topbar, ws, left, right, bottom]) el.remove();
  }
  assert.equal(env.win.listenerCount(), 0, 'Phase 3 组件 4 轮后 window 监听必须严格归零');
  assert.equal(env.body.children.length, baseBody, 'Phase 3 组件 4 轮后 body DOM 必须严格 +0');
});

test('TC-D162-03 [C3]: FtDetailsInspector 多选批量检视(— 多值混合 + 单次原子 Undo) + 材质 LookDev 实时预览色球', () => {
  const mixedRes = computeMultiSelectFieldState([0.2, 0.8], (a, b) => Math.abs(a - b) > 1e-4);
  assert.equal(mixedRes.mixed, true);
  assert.equal(mixedRes.displayLabel, FT_MIXED_VALUE_LABEL);

  const env = createMiniDom();
  const world = createFtSceneGraphWorld({ worldName: 'D162Multi' });
  const registry = createFtComponentRegistry();
  const prefabLibrary = createFtPrefabLibrary({ registry });
  const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary });

  const goA = world.createGameObject({ id: 'obj_a', name: 'Wall_A', position: [-2, 1, 0] });
  goA.addComponent(registry.instantiate('FtMeshRenderer', { color: '#5a8fa3', roughness: 0.25, metallic: 0.7 }).component);
  const goB = world.createGameObject({ id: 'obj_b', name: 'Wall_B', position: [4, 1, 0] });
  goB.addComponent(registry.instantiate('FtMeshRenderer', { color: '#d97706', roughness: 0.85, metallic: 0.7 }).component);
  const host = env.doc.createElement('div'); env.body.appendChild(host);
  const insp = createFtDetailsInspector({ container: host, world, registry, prefabLibrary, bus, doc: env.doc, windowObject: env.win });

  // 多选 obj_a + obj_b：metallic 相同(0.7)，roughness/color/position 混合显示「— (多值混合)」
  insp.setSelection([goA.id, goB.id]);
  assert.deepEqual(insp.getSelectedIds(), ['obj_a', 'obj_b']);
  const snap = insp.getVisibleFieldsSnapshot();
  const roughSnap = snap.find((x) => x.componentType === 'FtMeshRenderer' && x.field === 'roughness');
  const metalSnap = snap.find((x) => x.componentType === 'FtMeshRenderer' && x.field === 'metallic');
  assert.equal(roughSnap?.mixed, true); assert.equal(roughSnap?.displayValue, FT_MIXED_VALUE_LABEL);
  assert.equal(metalSnap?.mixed, false); assert.equal(metalSnap?.value, 0.7);
  assert.ok(env.walk(host).some((n) => String(n.textContent || '').includes(FT_MIXED_VALUE_LABEL)));

  // LookDev 预览卡片就绪并响应材质变更
  const ldBefore = insp.getLookDevSnapshot();
  assert.equal(ldBefore.found, true); assert.equal(ldBefore.anyMixed, true);
  assert.ok(env.walk(host).some((n) => n.dataset?.ftLookdevCard === '1'));
  const sphereMetrics = renderLookDevSphere2D(null, { baseColor: '#c49b5c', roughness: 0.18, metallic: 0.88 });
  assert.equal(sphereMetrics.baseColor, '#c49b5c'); assert.ok(sphereMetrics.specAlpha > 0.7);

  // 多选批量修改 roughness=0.40 -> 单次原子 BATCH 事务 -> 一次 Ctrl+Z (bus.undo) 整体还原！
  const depthBefore = bus.getHistoryStats().undoDepth;
  assert.equal(insp.setFieldValue('FtMeshRenderer', 'roughness', 0.4).ok, true);
  assert.equal(bus.getHistoryStats().undoDepth, depthBefore + 1, '多选批量编辑必须打包为单次原子事务');
  assert.equal(goA.getComponent('FtMeshRenderer').props.roughness, 0.4); assert.equal(goB.getComponent('FtMeshRenderer').props.roughness, 0.4);
  assert.equal(bus.undo().ok, true);
  assert.equal(goA.getComponent('FtMeshRenderer').props.roughness, 0.25); assert.equal(goB.getComponent('FtMeshRenderer').props.roughness, 0.85);
  insp.dispose(); assert.equal(env.win.listenerCount(), 0); assert.equal(host.children.length, 0);
});

test('TC-D162-04 [C5]: 全库 editor/ TOTAL_EDITOR_INNERHTML===0 + 行预算/零Emoji/接线 + --release 0 B 物理剥离', async () => {
  const badHtml = new RegExp('\\.' + 'inner' + 'HTML\\b');
  const emptyCatch = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//;
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
  const walkJs = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkJs(full, out);
      else if (/\.(?:js|mjs)$/.test(ent.name)) out.push(full);
    }
    return out;
  };
  let totalEditorInnerHtml = 0;
  for (const full of walkJs(path.join(ENGINE_ROOT, 'editor'))) {
    const nc = fs.readFileSync(full, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    if (badHtml.test(nc)) totalEditorInnerHtml += 1;
  }
  assert.equal(totalEditorInnerHtml, 0, 'TOTAL_EDITOR_INNERHTML 必须严格为 0');

  const caps = [
    ['editor/ui-core/FtUiTokens.js', 260], ['editor/ui-core/FtIconRegistry.js', 180], ['editor/panels/FtWorkspaceLayoutPresets.js', 200],
    ['editor/panels/FtShortcutHelpModal.js', 180], ['editor/panels/FtMaterialLookDevPreview.js', 165], ['editor/panels/FtDetailsInspector.js', 340],
    ['editor/panels/FtEditorPhase2Kit.js', 100], ['editor/FtHierarchyTreePanel.js', 270], ['editor/FtPassProfilerOverlay.js', 360],
    ['examples/common/FtShowcaseControlBar.js', 240], ['examples/v1100-data-driven-gameobject-editor-demo.html', 420], ['tests/Decision162EditorPhase3.test.mjs', 260],
  ];
  for (const [rel, cap] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= cap, `${rel} 超出行预算 ${cap}L`);
    assert.equal(emptyCatch.test(src), false, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    if (rel.startsWith('editor/panels/') || rel.startsWith('editor/ui-core/')) assert.equal(emojiRe.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '')), false, `${rel} 严禁 Emoji`);
  }
  const v1100 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1100-data-driven-gameobject-editor-demo.html'), 'utf8');
  const v0920 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html'), 'utf8');
  assert.ok(v1100.includes('layoutOptions:') && v1100.includes('shortcutModal:') && v0920.includes('layoutOptions:') && v0920.includes('shortcutModal:'));

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d162-strip-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor', 'panels'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d162-release');\n");
    for (const f of ['FtWorkspaceLayoutPresets.js', 'FtShortcutHelpModal.js', 'FtMaterialLookDevPreview.js', 'FtDetailsInspector.js']) fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'panels', f), path.join(src, 'FTEngine', 'editor', 'panels', f));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd162-strip', productName: 'FTEngine D162', appIdentifier: 'com.feitu.d162', version: '0.16.0.0', semverVersion: '0.16.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});
