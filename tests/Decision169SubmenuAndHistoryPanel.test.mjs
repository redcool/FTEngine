// Decision169SubmenuAndHistoryPanel.test.mjs — 决策 #169 Wave 1 专项单测（<=240L · 0 盘符 · 0 空 catch）。
// 覆盖：C1 FT 级联二级子菜单（z:21200）+ 场景→新建物体 ▸ 6 标准原语；
//       C2 FtUndoHistoryPanel + EditorConsolePanel + FtShaderHotReloadPanel + FtGameCameraPreviewPanel + FtEcsSoaMemoryInspectorPanel 迁入 FtPanelFrame 清零旧深蓝/Emoji；
//       C3 DirectionalLight Inspector 设为太阳 (isPrimarySun) 手动开关；C4 卫生与 --release 0 B。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  CANONICAL_FT_MENU_SPEC, CANONICAL_SPAWN_OBJECT_SUBMENU, createFtEditorMenuRegistry,
  populateCanonicalFtEditorMenu, createFtEditorTopMenuBar, createEditorCommandStack,
  createEditorPanelWindowManager, createFtUndoHistoryPanel, createEditorConsolePanel,
  createFtShaderHotReloadPanel, createFtInspectorPanel,
} from '../editor/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMiniDom() {
  const mkLs = () => {
    const m = new Map();
    return {
      add: (t, f) => { if (!m.has(t)) m.set(t, new Set()); m.get(t).add(f); }, remove: (t, f) => m.get(t)?.delete(f),
      emit: (t, ev = {}) => { const s = m.get(t); if (s) for (const fn of [...s]) fn(ev); return ev; },
      count: () => [...m.values()].reduce((a, s) => a + s.size, 0),
    };
  };
  let docRef = null;
  const mkEl = (tag) => {
    const ls = mkLs(), cls = new Set(), attrs = {};
    return {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', checked: false, disabled: false,
      title: '', textContent: '', dataset: {}, children: [], parentNode: null, ownerDocument: docRef,
      style: { cssText: '', display: '', left: '', top: '', right: '', bottom: '', width: '', height: '', zIndex: '', position: '' },
      get className() { return [...cls].join(' '); }, set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
      classList: {
        add: (...cs) => cs.forEach((c) => c && cls.add(c)), remove: (...cs) => cs.forEach((c) => cls.delete(c)),
        toggle: (c, f) => { const on = f === undefined ? !cls.has(c) : Boolean(f); if (on) cls.add(c); else cls.delete(c); return on; },
        contains: (c) => cls.has(c),
      },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null, get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      append(...ns) { for (const n of ns) if (n) this.appendChild(n); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      getBoundingClientRect: () => ({ left: 20, top: 60, width: 300, height: 220, right: 320, bottom: 280 }),
      addEventListener: (t, f) => ls.add(t, f), removeEventListener: (t, f) => ls.remove(t, f),
      trigger: (t, ex = {}) => ls.emit(t, { type: t, target: ex.target ?? null, preventDefault() {}, stopPropagation() {}, ...ex }),
    };
  };
  const walk = (n, out = []) => { if (!n) return out; out.push(n); for (const c of (n.children || [])) walk(c, out); return out; };
  const htmlEl = mkEl('html'), head = mkEl('head'), body = mkEl('body'), winLs = mkLs();
  docRef = {
    documentElement: htmlEl, head, body, querySelectorAll: () => [],
    createElement: (t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; },
    createElementNS: (_ns, t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; },
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t ?? ''), remove() {} }),
    getElementById: (id) => [...walk(head), ...walk(body)].find((n) => n.id === id) || null,
  };
  htmlEl.ownerDocument = docRef; head.ownerDocument = docRef; body.ownerDocument = docRef;
  const win = {
    document: docRef, innerWidth: 1920, innerHeight: 1080,
    addEventListener: (t, f) => winLs.add(t, f), removeEventListener: (t, f) => winLs.remove(t, f),
    trigger: (t, ex = {}) => winLs.emit(t, { type: t, target: ex.target ?? body, preventDefault() {}, ...ex }), listenerCount: () => winLs.count(),
  };
  return { doc: docRef, win, body, walk };
}

test('TC-D169-01 [C1]: FT 菜单原生级联子菜单 (z:21200) + 场景→新建物体 ▸ 6 项标准原语 + 4 轮 +0/+0', () => {
  assert.equal(CANONICAL_FT_MENU_SPEC.length, 37, '顶层 37 项固定契约向后兼容');
  assert.deepEqual(
    CANONICAL_SPAWN_OBJECT_SUBMENU.map((c) => c.id),
    ['scene_spawn_empty', 'scene_spawn_cube', 'scene_spawn_sphere', 'scene_spawn_capsule', 'scene_spawn_cylinder', 'scene_spawn_plane'],
  );
  const env = createMiniDom(), baseBody = env.body.children.length;
  for (let r = 0; r < 4; r += 1) {
    const reg = createFtEditorMenuRegistry();
    const fired = [];
    populateCanonicalFtEditorMenu(reg, {
      scene_spawn_cube: () => fired.push('cube'),
      scene_spawn_sphere: () => fired.push('sphere'),
    });
    const bar = createFtEditorTopMenuBar({ menuRegistry: reg, container: env.body, windowObject: env.win, initiallyExpanded: true });
    assert.equal(bar.getState().submenuZIndex, 21200);
    bar.openGroup('scene');
    const spawnParent = env.walk(bar.getElement()).find((n) => n.dataset?.ftMenuItem === 'scene_spawn_object');
    assert.equal(spawnParent.dataset.ftHasSubmenu, '1');
    spawnParent.trigger('mouseenter');
    const submenu = env.walk(bar.getElement()).find((n) => n.dataset?.ftMenuSubmenu === 'scene_spawn_object');
    assert.ok(submenu, '悬停新建物体必须展开 .ft-menu-submenu');
    const subBtns = env.walk(submenu).filter((n) => n.tagName === 'BUTTON');
    assert.equal(subBtns.length, 6, '二级子菜单必须严格渲染 6 项标准原语');
    assert.equal(subBtns.find((b) => b.dataset?.ftMenuItem === 'scene_spawn_empty').disabled, true, '无回调子项原位保留置灰');
    const cubeBtn = subBtns.find((b) => b.dataset?.ftMenuItem === 'scene_spawn_cube');
    assert.equal(cubeBtn.disabled, false);
    cubeBtn.trigger('click');
    assert.deepEqual(fired, ['cube']);

    // Esc 优先收起子菜单
    bar.openSubmenu('scene', 'scene_spawn_object');
    assert.equal(bar.getState().activeSubmenuId, 'scene_spawn_object');
    env.win.trigger('keydown', { key: 'Escape' });
    assert.equal(bar.getState().activeSubmenuId, null);
    assert.equal(bar.getState().activeGroupId, 'scene');
    bar.dispose();
  }
  assert.equal(env.win.listenerCount(), 0);
  assert.equal(env.body.children.length, baseBody);
});

test('TC-D169-02 [C2]: FtUndoHistoryPanel 及残余漏网浮窗统一 FtPanelFrame 32px [▾][↺][×] + 4 轮 +0/+0', () => {
  const env = createMiniDom(), baseBody = env.body.children.length;
  for (let r = 0; r < 4; r += 1) {
    const stack = createEditorCommandStack();
    const wm = createEditorPanelWindowManager({ windowObj: env.win, persistLayout: false });
    const hist = createFtUndoHistoryPanel({ commandStack: stack, container: env.body, windowObject: env.win, windowManager: wm, initiallyOpen: true });
    let val = 0;
    stack.execute({ label: '平移立方体', do: () => { val = 1; }, undo: () => { val = 0; } });
    assert.equal(val, 1);

    const root = env.doc.getElementById('ft-undo-history-panel');
    assert.equal(root.dataset.ftPanelFrame, '1');
    const hdr = env.walk(root).find((n) => n.dataset?.ftPanelHeader === '1');
    assert.deepEqual(env.walk(hdr).filter((n) => n.tagName === 'BUTTON').map((b) => b.textContent), ['▾', '↺', '×']);
    assert.equal(env.walk(root).some((n) => /[\u{1F300}-\u{1FAFF}]/u.test(String(n.textContent || ''))), false);

    // 验证同步迁入 FtPanelFrame 的控制台与 Shader 热编译面板
    const con = createEditorConsolePanel({ documentObj: env.doc, windowManager: wm, initialVisible: true });
    con.mount(env.body);
    assert.equal(con.rootEl.dataset.ftPanelFrame, '1');
    const shr = createFtShaderHotReloadPanel({ registry: { listShaders: () => [], onChange: () => () => {} }, container: env.body, windowManager: wm, initiallyOpen: true });
    assert.ok(env.walk(env.body).some((n) => n.getAttribute?.('data-ft-shader-hotreload-panel') === '1' && n.dataset?.ftPanelFrame === '1'));

    shr.dispose(); con.dispose(); hist.dispose(); wm.dispose();
  }
  assert.equal(env.win.listenerCount(), 0);
  assert.equal(env.body.children.length, baseBody);
});

test('TC-D169-03 [C3]: DirectionalLight Inspector 新增「设为太阳 (isPrimarySun)」开关与回调透传', () => {
  const env = createMiniDom();
  const patches = [];
  const insp = createFtInspectorPanel({
    container: env.body, windowObj: env.win, initiallyOpen: true,
    onDirectionalLightChange: (id, patch) => patches.push({ id, patch }),
  });
  insp.setSelection({ id: 'dir_2', kind: 'directional_light', label: 'Directional Light #2', enabled: true, isPrimarySun: false, elevationDeg: 30, azimuthDeg: 110, intensity: 2.5 });
  const sunChk = env.walk(insp.rootElement).find((n) => n.dataset?.ftInspField === 'dirLight.isPrimarySun');
  assert.ok(sunChk, 'DirectionalLight 必须渲染 dirLight.isPrimarySun 勾选框');
  assert.equal(sunChk.checked, false);
  sunChk.checked = true;
  sunChk.trigger('change');
  assert.deepEqual(patches[0], { id: 'dir_2', patch: { isPrimarySun: true } });
  insp.dispose();
  assert.equal(env.win.listenerCount(), 0);
});

test('TC-D169-04 [C4]: 全库 TOTAL_EDITOR_INNERHTML===0 + 清零旧蓝/Emoji + 行预算 + --release 0 B 剥离', async () => {
  const badHtml = new RegExp('\\.' + 'inner' + 'HTML\\b'), emptyCatch = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
  const legacyHexRe = /#(?:111829|090e1a|0b111e|0f172a|4b77f5|a78bfa|7dd3fc|38bdf8|0284c7|1e293b)\b/i;

  const walkJs = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkJs(full, out); else if (/\.(?:js|mjs)$/.test(ent.name)) out.push(full);
    }
    return out;
  };
  let totalInnerHtml = 0;
  for (const f of walkJs(path.join(ENGINE_ROOT, 'editor'))) {
    if (badHtml.test(fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, ''))) totalInnerHtml += 1;
  }
  assert.equal(totalInnerHtml, 0, 'TOTAL_EDITOR_INNERHTML 必须严格为 0');

  const caps = [
    ['editor/FtCanonicalEditorMenu.js', 160], ['editor/FtEditorMenuRegistry.js', 180], ['editor/FtEditorTopMenuBar.js', 260],
    ['editor/FtUndoHistoryPanel.js', 280], ['editor/EditorConsolePanel.js', 320], ['editor/FtShaderHotReloadPanel.js', 240],
    ['editor/FtGameCameraPreviewPanel.js', 200], ['editor/FtFloatingWindowsToggleButton.js', 115], ['editor/FtEcsSoaMemoryInspectorPanel.js', 360],
    ['editor/FtEcsSoaMemorySnapshot.js', 175], ['editor/FtAssetPalettePanel.js', 280], ['editor/FtInspectorEntityViews.js', 320],
    ['editor/ui-core/FtIconRegistry.js', 180], ['editor/ui-core/FtUiTokens.js', 260],
    ['tests/Decision169SubmenuAndHistoryPanel.test.mjs', 240],
  ];
  for (const [rel, cap] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines}L 超出行预算 ${cap}L`);
    assert.equal(emptyCatch.test(src), false, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    if (!rel.startsWith('tests/') && !rel.endsWith('FtUiTokens.js')) {
      const nc = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
      assert.equal(badHtml.test(nc), false, `${rel} 严禁动态 HTML 拼接`);
      assert.equal(emojiRe.test(nc), false, `${rel} 严禁 Emoji`);
      assert.equal(legacyHexRe.test(nc), false, `${rel} 残存旧深蓝/亮青/亮紫孤岛色`);
    }
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d169-strip-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d169-release');\n");
    for (const rel of ['FtUndoHistoryPanel.js', 'FtEditorTopMenuBar.js', 'FtCanonicalEditorMenu.js']) fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', rel), path.join(src, 'FTEngine', 'editor', rel));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd169-strip', productName: 'FTEngine D169', appIdentifier: 'com.feitu.d169', version: '0.19.1.0', semverVersion: '0.19.1', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});
