// Decision153Phase1ThemeAndLoadingFlow.test.mjs — 决策 #153 Wave 2 (T-20261230-016) FTEditor 3.0 Phase 1 专项单测（<=260L）。
// 覆盖：3 套护眼主题(默认 song_dunhuang)与下拉选单持久化/跨帧同步、16px SVG 图标 0 Emoji、5 阶段 FtLoadingFlowOverlay 4 轮 +0/+0、
// FtEditorDockShell、FtUnifiedHierarchyPanel(眼/锁双向绑定 editorLocked)、EditorContextMenu->FtContextMenu 收口、showcase 断桶修死链与 --release 0 B。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  FT_UI_THEMES, FT_UI_DEFAULT_THEME_ID, FT_UI_THEME_STORAGE_KEY, FT_UI_THEME_MSG_TYPE, FT_UI_Z_INDEX,
  listFtUiThemes, applyFtUiTheme, getActiveFtUiTheme, createFtThemeSelector,
  listFtIconNames, createFtIcon, createFtLoadingFlowOverlay,
  createFtEditorDockShell, createFtUnifiedHierarchyPanel,
  buildStandardEntityMenuItems, createEditorContextMenu,
} from '../editor/index.js';
import { createFtLoadingFlowChannel, FT_LOADING_STAGES } from '../foundation/loading/index.js';
import { createFtSceneGraphWorld, createFtComponentRegistry, createFtSceneTransactionBus, FT_TRANSACTION_OPS } from '../foundation/scene-graph/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMiniDom() {
  const mkLs = () => {
    const m = new Map();
    return {
      add: (t, f) => { if (!m.has(t)) m.set(t, new Set()); m.get(t).add(f); },
      remove: (t, f) => m.get(t)?.delete(f),
      emit: (t, ev = {}) => { const s = m.get(t); if (s) for (const fn of [...s]) fn(ev); return ev; },
      count: () => [...m.values()].reduce((a, s) => a + s.size, 0),
    };
  };
  let docRef = null;
  const mkEl = (tag) => {
    const ls = mkLs(), cls = new Set(), attrs = {};
    return {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', title: '', textContent: '', disabled: false,
      dataset: {}, children: [], parentNode: null, ownerDocument: docRef,
      style: { set cssText(v) { this._raw = v; }, get cssText() { return this._raw || ''; } },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
      classList: {
        add: (...cs) => cs.forEach((c) => c && cls.add(c)),
        remove: (...cs) => cs.forEach((c) => cls.delete(c)),
        toggle: (c, f) => { const on = f === undefined ? !cls.has(c) : Boolean(f); if (on) cls.add(c); else cls.delete(c); return on; },
        contains: (c) => cls.has(c),
      },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null,
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      insertBefore(c, r) { c.remove?.(); c.parentNode = this; const i = this.children.indexOf(r); if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); return c; },
      append(...ns) { for (const n of ns) if (n) this.appendChild(n); },
      replaceChildren(...ns) { this.children.length = 0; for (const n of ns) if (n) this.appendChild(n); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      contains(t) { let cur = t; while (cur) { if (cur === this) return true; cur = cur.parentNode; } return false; },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 240, height: 180, right: 240, bottom: 180 }),
      addEventListener: (t, fn) => ls.add(t, fn), removeEventListener: (t, fn) => ls.remove(t, fn),
      trigger: (t, ex = {}) => ls.emit(t, { type: t, target: ex.target || null, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...ex }),
      listenerCount: () => ls.count(),
    };
  };
  const walk = (n, out = []) => { if (!n) return out; out.push(n); for (const c of (n.children || [])) walk(c, out); return out; };
  const htmlEl = mkEl('html'), head = mkEl('head'), body = mkEl('body'), winLs = mkLs(), store = new Map(), posted = [];
  docRef = {
    documentElement: htmlEl, head, body,
    createElement: (tag) => { const n = mkEl(tag); n.ownerDocument = docRef; return n; },
    createElementNS: (_ns, tag) => { const n = mkEl(tag); n.ownerDocument = docRef; return n; },
    getElementById: (id) => [...walk(head), ...walk(body)].find((n) => n.id === id) || null,
    querySelectorAll: (sel) => (sel === 'iframe' ? [{ contentWindow: { postMessage: (msg) => posted.push(msg) } }] : []),
  };
  htmlEl.ownerDocument = docRef; head.ownerDocument = docRef; body.ownerDocument = docRef;
  const win = {
    document: docRef, innerWidth: 1440, innerHeight: 810,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    addEventListener: (t, fn) => winLs.add(t, fn), removeEventListener: (t, fn) => winLs.remove(t, fn),
    trigger: (t, ex = {}) => winLs.emit(t, ex),
    listenerCount: () => winLs.count(),
  };
  return { doc: docRef, win, body, htmlEl, store, posted, walk };
}

test('TC-D153-W2-01 [P0]: 3 套护眼主题默认 song_dunhuang + 7 层 Z-Index + 下拉切换持久化/跨 iframe 广播 + 4 轮 +0/+0', () => {
  assert.equal(FT_UI_DEFAULT_THEME_ID, 'song_dunhuang');
  assert.deepEqual(listFtUiThemes().map((t) => t.id), ['song_dunhuang', 'studio_slate', 'celadon_mist']);
  assert.equal(FT_UI_THEMES.song_dunhuang.accent, '#5A8FA3');
  assert.equal(FT_UI_Z_INDEX.loadingToast, 1000);

  const env = createMiniDom();
  for (let r = 0; r < 4; r += 1) {
    env.store.clear(); env.posted.length = 0; delete env.htmlEl.dataset.ftTheme;
    applyFtUiTheme('song_dunhuang', { doc: env.doc, win: env.win, persist: false, broadcast: false });
    const changes = [];
    const sel = createFtThemeSelector({ doc: env.doc, win: env.win, container: env.body, onChange: (t) => changes.push(t.id) });
    assert.equal(sel.getThemeId(), 'song_dunhuang');
    assert.equal(getActiveFtUiTheme(env.win, env.doc).id, 'song_dunhuang');

    sel.selectEl.value = 'studio_slate';
    sel.selectEl.trigger('change');
    assert.equal(env.htmlEl.dataset.ftTheme, 'studio_slate');
    assert.equal(env.store.get(FT_UI_THEME_STORAGE_KEY), 'studio_slate');
    assert.equal(env.posted[0]?.type, FT_UI_THEME_MSG_TYPE);
    assert.equal(env.posted[0]?.themeId, 'studio_slate');
    assert.deepEqual(changes, ['studio_slate']);

    env.win.trigger('message', { data: { type: FT_UI_THEME_MSG_TYPE, themeId: 'celadon_mist' } });
    assert.equal(sel.getThemeId(), 'celadon_mist');
    assert.equal(env.htmlEl.dataset.ftTheme, 'celadon_mist');
    sel.dispose();
  }
  assert.equal(env.win.listenerCount(), 0);
  assert.equal(env.body.children.length, 0);
});

test('TC-D153-W2-02 [P0]: FtIconRegistry 16px SVG 零 Emoji + FtLoadingFlowOverlay 5 阶段/恢复按钮与 4 轮 +0/+0', () => {
  assert.ok(listFtIconNames().length >= 25);
  const env = createMiniDom();
  const svg = createFtIcon('sun', { doc: env.doc, size: 16 });
  assert.equal(svg.tagName, 'SVG');
  assert.equal(svg.getAttribute('viewBox'), '0 0 16 16');
  assert.equal(svg.getAttribute('data-ft-icon'), 'sun');

  // 菜单项严格 0 Emoji 图标
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}]/u;
  const menuItems = buildStandardEntityMenuItems({ kind: 'mesh', id: 1, label: 'Lucy', position: [0, 0, 0] }, {
    onFocus() {}, onInspect() {}, onSetGizmoMode() {}, onToggleVisible() {}, onToggleLocked() {}, onCopyCoords() {}, onDelete() {},
  });
  for (const it of menuItems) if (it.label) assert.equal(emojiRe.test(it.label), false, `菜单项含 Emoji: ${it.label}`);

  for (let r = 0; r < 4; r += 1) {
    const ch = createFtLoadingFlowChannel({ flowId: `f_${r}`, initialMessage: '骨架就位' });
    const actions = [];
    const ov = createFtLoadingFlowOverlay({ channel: ch, container: env.body, doc: env.doc, windowObj: env.win, onRecoveryAction: (id) => actions.push(id) });
    assert.equal(ov.getOverlayElement().classList.contains('visible'), true);

    ch.setCapability({ backend: 'webgl2', degraded: true, reason: '无 WebGPU 适配器' });
    ch.updateSubTask('pso', { label: 'PSO', done: 9, total: 18, stage: FT_LOADING_STAGES.PSO_WARMUP });
    assert.equal(ov.getOverlayElement().dataset.ftLoadingStage, '2');

    ch.setStage(FT_LOADING_STAGES.STREAMING_VISIBLE, { progress: 0.8, message: '后台流式簇 742/911' });
    assert.equal(ov.getOverlayElement().classList.contains('visible'), false);
    assert.equal(ov.getCornerPillElement().classList.contains('visible'), true);

    ch.fail({ code: 'ERR_ASSET_404', message: '缺少扫描包', target: '/assets/a.ftvm', fallbackReady: true });
    assert.equal(ov.getOverlayElement().classList.contains('visible'), true);
    const recBtns = env.walk(ov.getOverlayElement()).filter((n) => n.dataset?.ftRecoveryAction);
    assert.equal(recBtns.length, 3);
    recBtns[1].trigger('click');
    assert.deepEqual(actions, ['no-commercial']);

    ch.complete('就绪');
    assert.equal(ov.getOverlayElement().classList.contains('visible'), false);
    assert.equal(ov.getCornerPillElement().classList.contains('visible'), false);
    ov.dispose(); ch.dispose();
  }
  assert.equal(env.body.children.length, 0);
});

test('TC-D153-W2-03 [P0]: FtEditorDockShell + FtUnifiedHierarchyPanel(眼/锁双向绑定 editorLocked) + EditorContextMenu 收口 4 轮 +0/+0', () => {
  const env = createMiniDom();
  for (let r = 0; r < 4; r += 1) {
    const shell = createFtEditorDockShell({ container: env.body, doc: env.doc, windowObj: env.win, sceneName: 'Canyon.ftscene' });
    assert.equal(shell.getState().isPlaying, false);
    shell.setPlaying(true);
    assert.equal(shell.slots.viewport.classList.contains('is-playing'), true);
    shell.setLeftCollapsed(true);
    assert.equal(shell.getState().leftCollapsed, true);

    const world = createFtSceneGraphWorld({ worldName: 'D153W2' });
    const reg = createFtComponentRegistry();
    const bus = createFtSceneTransactionBus({ world, registry: reg });
    const sun = world.createGameObject({ id: 'sun_1', name: 'MainSun', editorFolderPath: 'Lighting' });

    const hier = createFtUnifiedHierarchyPanel({ container: shell.slots.left, doc: env.doc, world, bus });
    const lockBtn = env.walk(hier.getRootElement()).find((n) => n.dataset?.ftHierLock === 'sun_1');
    assert.ok(lockBtn, '必须渲染行内锁定按钮');
    lockBtn.trigger('click');
    assert.equal(sun.editorLocked, true, '点击锁图标必须双向同步 GameObject.editorLocked=true');
    assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.DESTROY, id: 'sun_1' }).code, 'OBJECT_LOCKED');

    const ctxProxy = createEditorContextMenu({ documentObj: env.doc, windowObj: env.win });
    ctxProxy.mount(env.body);
    assert.equal(ctxProxy.openAt(120, 120, { name: 'MainSun' }), true);
    ctxProxy.dispose();
    hier.dispose(); world.dispose(); shell.dispose();
  }
  assert.equal(env.win.listenerCount(), 0);
  assert.equal(env.body.children.length, 0);
});

test('TC-D153-W2-04 [P0]: showcase.html 断桶修死链 + 新增文件行预算与 0 动态 HTML 拼接 + --release 0 B 剥离', async () => {
  const showcaseSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'showcase.html'), 'utf8');
  assert.equal(showcaseSrc.includes('../editor/index.js'), false, 'showcase.html 严禁导入 editor/index.js 全量桶');
  assert.equal(showcaseSrc.includes('../editor/ui-core/FtUiTokens.js'), true);
  assert.equal(showcaseSrc.includes('build-deploy-and-remote-debugger'), false, '死跳链必须修复');
  assert.equal(showcaseSrc.includes('build-deploy-remote-debugger'), true);

  const budgets = [
    ['editor/ui-core/FtUiTokens.js', 260], ['editor/ui-core/FtIconRegistry.js', 180], ['editor/ui-core/FtLoadingFlowOverlay.js', 280],
    ['editor/shell/FtEditorDockShell.js', 320], ['editor/panels/FtUnifiedHierarchyPanel.js', 340],
    ['editor/FtEditorTheme.js', 200], ['editor/FtContextMenu.js', 280], ['editor/EditorContextMenu.js', 220],
    ['editor/FtHierarchyTreePanel.js', 270], ['examples/common/FtShowcaseStageChrome.js', 220],
    ['examples/showcase.html', 360], ['examples/v1100-data-driven-gameobject-editor-demo.html', 420],
    ['tests/Decision153Phase1ThemeAndLoadingFlow.test.mjs', 260],
  ];
  const badHtmlProp = new RegExp('\\.' + 'inner' + 'HTML\\b');
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
  const driveRe = /(?:file:\/\/\/[A-Za-z]:|(?:^|[\s"'`(,=])[A-Za-z]:[/\\])/;
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= cap, `${rel} 超出行预算 ${cap}L`);
    assert.equal((src.match(emptyCatchRe) || []).length, 0, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    if (!rel.startsWith('tests/')) assert.doesNotMatch(src, badHtmlProp, `${rel} 严禁动态 HTML 拼接`);
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d153-w2-strip-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    for (const sub of ['ui-core', 'shell', 'panels']) fs.mkdirSync(path.join(src, 'FTEngine', 'editor', sub), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d153-w2-release');\n");
    for (const rel of ['ui-core/FtUiTokens.js', 'ui-core/FtIconRegistry.js', 'ui-core/FtLoadingFlowOverlay.js', 'shell/FtEditorDockShell.js', 'panels/FtUnifiedHierarchyPanel.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', rel), path.join(src, 'FTEngine', 'editor', rel));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd153-w2-strip', productName: 'D153 W2', appIdentifier: 'com.feitu.d153w2', version: '0.12.4.0', semverVersion: '0.12.4', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});
