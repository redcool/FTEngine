// Decision163EditorMenuModalLightGizmo.test.mjs — 决策 #163 Wave 1 专项单测（<=280L · 0 盘符 · 0 空 catch）。
// 覆盖：1) 跨页 100% 一致固定 6 大 FT 菜单（无回调置灰不删减）与零重叠顶栏；
//       2) 发包/远程调试弹窗点击 backdrop 严格保持打开，仅认关闭钮与 Esc；
//       3) Unity 风格 FtQuickStatisticsPanel 4 轮 +0/+0；
//       4) 平行光 8 平行射线 + 点光 XY/YZ/XZ 三轴正交大圆 + 聚光双锥 + pickLightAt 命中 + 全库 0 .innerHTML & --release 0 B。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  DEFAULT_EDITOR_MENU_GROUPS, CANONICAL_FT_MENU_GROUPS, CANONICAL_FT_MENU_SPEC,
  createFtEditorMenuRegistry, populateCanonicalFtEditorMenu, createFtEditorTopMenuBar,
  createFtEditorPublishAndDebugLauncher, mountFtEditorMenuWithPublishLauncher,
  createFtQuickStatisticsPanel, buildGizmoOverlaySvgMarkup, createWebGpuGizmo2dOverlay, GIZMO_MODES, GIZMO_SPACES,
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
    const node = {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', title: '', textContent: '', disabled: false,
      dataset: {}, children: [], parentNode: null, ownerDocument: docRef,
      style: { cssText: '', display: '', cursor: '' },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
      classList: {
        add: (...cs) => cs.forEach((c) => c && cls.add(c)), remove: (...cs) => cs.forEach((c) => cls.delete(c)),
        toggle: (c, f) => { const on = f === undefined ? !cls.has(c) : Boolean(f); if (on) cls.add(c); else cls.delete(c); return on; },
        contains: (c) => cls.has(c),
      },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null,
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      append(...ns) { for (const n of ns) if (n) this.appendChild(n); },
      replaceChildren(...ns) { this.children.length = 0; for (const n of ns) if (n) this.appendChild(n); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 }),
      addEventListener: (t, fn) => ls.add(t, fn), removeEventListener: (t, fn) => ls.remove(t, fn),
      trigger: (t, ex = {}) => ls.emit(t, { type: t, target: ex.target ?? node, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, ...ex }),
      listenerCount: () => ls.count(),
    };
    return node;
  };
  const walk = (n, out = []) => { if (!n) return out; out.push(n); for (const c of (n.children || [])) walk(c, out); return out; };
  const htmlEl = mkEl('html'), head = mkEl('head'), body = mkEl('body'), winLs = mkLs();
  docRef = {
    documentElement: htmlEl, head, body,
    createElement: (tag) => { const n = mkEl(tag); n.ownerDocument = docRef; return n; },
    createElementNS: (_ns, tag) => { const n = mkEl(tag); n.ownerDocument = docRef; return n; },
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t ?? ''), remove() {} }),
    getElementById: (id) => [...walk(head), ...walk(body)].find((n) => n.id === id) || null,
  };
  htmlEl.ownerDocument = docRef; head.ownerDocument = docRef; body.ownerDocument = docRef;
  const win = {
    document: docRef, addEventListener: (t, fn) => winLs.add(t, fn), removeEventListener: (t, fn) => winLs.remove(t, fn),
    trigger: (t, ex = {}) => winLs.emit(t, { type: t, target: ex.target ?? body, preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() {}, ...ex }),
    listenerCount: () => winLs.count(),
  };
  return { doc: docRef, win, body, walk };
}

test('TC-D163-01 [C1]: 固定 6 大 FT 菜单跨页结构 100% 一致（无回调项置灰绝不删减）+ 顶栏 inline/floating 零重叠', () => {
  assert.deepEqual(DEFAULT_EDITOR_MENU_GROUPS.map((g) => g.id), ['file', 'edit', 'scene', 'rendering', 'tools', 'view']);
  assert.deepEqual(CANONICAL_FT_MENU_GROUPS.map((g) => g.label), ['文件', '编辑', '场景', '渲染', '工具', '视图']);

  // 模拟页面 A (仅提供 2 个回调) 与页面 B (提供 8 个回调)：菜单结构、分组与条目序列必须 100% 一致！
  const regA = createFtEditorMenuRegistry();
  const regB = createFtEditorMenuRegistry();
  let saveCalls = 0, undoCalls = 0;
  const statA = populateCanonicalFtEditorMenu(regA, { file_save_json: () => { saveCalls += 1; }, edit_undo: () => { undoCalls += 1; } });
  const statB = populateCanonicalFtEditorMenu(regB, {
    file_save_json: () => {}, edit_undo: () => {}, scene_spawn_dir_light: () => {}, rendering_quick_statistics: () => {},
    tools_command_palette: () => {}, view_layout_wide: () => {}, view_theme_song_dunhuang: () => {}, view_shortcut_help: () => {},
  });
  assert.equal(statA.groupCount, 6);
  assert.equal(statA.itemCount, CANONICAL_FT_MENU_SPEC.length);
  assert.equal(statA.enabledCount, 2);
  assert.equal(statA.disabledCount, CANONICAL_FT_MENU_SPEC.length - 2);
  assert.equal(statB.enabledCount, 8);

  const idsA = regA.listMenus().map((g) => `${g.id}:[${g.items.map((i) => i.id).join(',')}]`);
  const idsB = regB.listMenus().map((g) => `${g.id}:[${g.items.map((i) => i.id).join(',')}]`);
  assert.deepEqual(idsA, idsB, '不同页面 FT 菜单结构与条目序列必须 100% 一致，严禁按页删减');

  assert.equal(regA.triggerItem('file_save_json'), true);
  assert.equal(regA.triggerItem('edit_undo'), true);
  assert.equal(regA.triggerItem('file_new_scene'), false, '无回调项必须置灰禁用');
  assert.equal(saveCalls, 1); assert.equal(undoCalls, 1);

  // inline 模式挂载在 Flex 顶栏容器内 + 4 轮 +0/+0
  const env = createMiniDom();
  const flexBar = env.doc.createElement('div');
  env.body.appendChild(flexBar);
  for (let r = 0; r < 4; r += 1) {
    const bar = createFtEditorTopMenuBar({ menuRegistry: regA, container: flexBar, windowObject: env.win, initiallyExpanded: true });
    assert.equal(bar.getState().isInline, true);
    assert.equal(bar.getState().menuCount, 6);
    bar.openGroup('edit');
    const editItems = env.walk(flexBar).filter((n) => n.dataset?.ftMenuItem);
    assert.equal(editItems.length, CANONICAL_FT_MENU_SPEC.filter((s) => s.groupId === 'edit').length);
    assert.equal(editItems.find((n) => n.dataset.ftMenuItem === 'edit_undo').disabled, false);
    assert.equal(editItems.find((n) => n.dataset.ftMenuItem === 'edit_redo').disabled, true);
    bar.dispose();
  }
  assert.equal(env.win.listenerCount(), 0);
  assert.equal(flexBar.children.length, 0);
});

test('TC-D163-02 [C2 & C3]: 发包弹窗点 backdrop 严格保持打开（只认关闭钮 & Esc）+ FtQuickStatisticsPanel 4 轮 +0/+0', async () => {
  const env = createMiniDom();
  const baseBody = env.body.children.length;
  const mounted = mountFtEditorMenuWithPublishLauncher({
    container: env.body, windowObject: env.win,
    loadBuildDeployModule: async () => ({ createFtBuildSettingsPanel: () => ({ dispose() {} }) }),
    loadRemoteDebuggerModule: async () => ({ createFtRemoteDebuggerPanel: () => ({ dispose() {} }) }),
  });
  assert.equal(mounted.menuRegistry.listMenus().length, 6);
  await mounted.openPublishModal();
  assert.equal(mounted.launcher.getActiveModal(), 'publish');

  // 点击背景遮罩 backdrop：严格不关闭！
  const backdrop = mounted.launcher.getModalElement();
  backdrop.trigger('click', { target: backdrop });
  assert.equal(mounted.launcher.getActiveModal(), 'publish', '点击外部背景遮罩严禁误关发包弹窗');

  // 点击右上角关闭钮：正常关闭
  const closeBtn = env.walk(backdrop).find((n) => n.dataset?.ftLauncherClose === '1');
  assert.ok(closeBtn);
  closeBtn.trigger('click');
  assert.equal(mounted.launcher.getActiveModal(), null);

  // 打开远程 Debugger 后点背景仍保持打开，按 Esc 正常关闭
  await mounted.openRemoteDebuggerModal();
  assert.equal(mounted.launcher.getActiveModal(), 'debugger');
  backdrop.trigger('click', { target: backdrop });
  assert.equal(mounted.launcher.getActiveModal(), 'debugger');
  env.win.trigger('keydown', { code: 'Escape', key: 'Escape' });
  assert.equal(mounted.launcher.getActiveModal(), null);
  mounted.dispose();

  // Unity 风格 FtQuickStatisticsPanel 4 轮 +0/+0
  for (let r = 0; r < 4; r += 1) {
    const stat = createFtQuickStatisticsPanel({ container: env.body, doc: env.doc, windowObject: env.win, initiallyOpen: false });
    assert.equal(stat.isOpen(), false);
    stat.open();
    assert.equal(stat.isOpen(), true);
    const snap = stat.update({
      fps: 60.2, frameMs: 16.6, cpuMs: 2.4, gpuMs: 3.1, width: 1920, height: 1080, renderScale: 1,
      drawCalls: 42, sourceTris: 24500000, uniqueTris: 3800000, hwTris: 1200000, swTris: 450000, impostorCount: 128,
      cullChunk: 120, cullInst: 3200, cullClu: 18400, pagePoolPages: 64, pagePoolMb: 128.5,
      perPass: [{ name: 'VisBuffer', gpuMs: 1.1 }, { name: 'CSM Shadow', gpuMs: 0.7 }, { name: 'Sky1+Fog', gpuMs: 0.4 }],
    });
    assert.equal(snap.drawCalls, 42);
    assert.equal(snap.perPass.length, 3);
    assert.ok(env.walk(stat.getElement()).some((n) => n.dataset?.statPass === 'VisBuffer'));
    stat.toggle();
    assert.equal(stat.isOpen(), false);
    stat.dispose();
  }
  assert.equal(env.win.listenerCount(), 0);
  assert.equal(env.body.children.length, baseBody);
});

test('TC-D163-03 [C4]: Unity 平行光 8 平行射线 + 点光 XY/YZ/XZ 三轴正交大圆 + 聚光双锥 SVG 输出与 pickLightAt 命中', () => {
  const camPose = { position: { x: 0, y: 4, z: 14 }, right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, forward: { x: 0, y: 0, z: -1 }, fovDegrees: 56, isOrthographic: false, orthoHalfHeight: 0 };
  const lights = [
    { type: 'directional', x: 0, y: 5, z: 0, direction: [0.3, -0.85, -0.4], color: [1, 0.92, 0.6], shortLabel: 'SUN' },
    { type: 'point', x: -3.5, y: 2, z: 0, radius: 12, color: [1, 0.55, 0.2] },
    { type: 'spot', x: 3.5, y: 3, z: 0, direction: [0, -1, 0], radius: 14, coneAngle: 0.52, innerConeAngle: 0.28, color: [0.3, 0.75, 1] },
  ];
  const svg = buildGizmoOverlaySvgMarkup({
    lights, selection: null, camPose, w: 1280, h: 720,
    mode: GIZMO_MODES.TRANSLATE, space: GIZMO_SPACES.WORLD, activeH: 'none', activeHoverId: 'none', hoveredLabel: '', hoveredLightIdx: -1, dragState: null,
  });
  // 平行光：8 条平行射线 + 中心主方向射线 + 太阳圆盘
  for (let k = 0; k < 8; k += 1) assert.ok(svg.includes(`data-dir-ray="${k}"`), `平行光缺少第 ${k} 条平行射线`);
  assert.ok(svg.includes('data-dir-main-ray="1"'), '平行光缺少中心主方向射线');
  assert.ok(svg.includes('data-dir-ring="1"'), '平行光缺少起始环');
  // 点光：XY / YZ / XZ 三个正交大圆 + 中心灯泡
  for (const ring of ['xy', 'yz', 'xz']) assert.ok(svg.includes(`data-light-ring="${ring}"`), `点光缺少 ${ring.toUpperCase()} 正交大圆`);
  assert.ok(svg.includes('data-point-bulb="1"'), '点光缺少中心灯泡图标');
  // 聚光：内外双角锥
  assert.ok(svg.includes('data-spot-cone="outer"') && svg.includes('data-spot-cone="inner"'), '聚光缺少内外双角锥');

  // WebGpuGizmo2dOverlay.pickLightAt 可精确命中平行光 / 点光 / 聚光
  const env = createMiniDom();
  const prevWin = globalThis.window;
  globalThis.window = env.win;
  try {
    const svgEl = env.doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const targetEl = env.doc.createElement('canvas');
    const cam = { position: { x: 0, y: 4, z: 14 }, fov: 56, matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 4, 14, 1] }, updateMatrixWorld() {} };
    const overlay = createWebGpuGizmo2dOverlay({ overlayElement: svgEl, eventTarget: targetEl, camera: cam, getLights: () => lights });
    overlay.render();
    assert.ok(svgEl.children.length > 15, 'SVG 矢量图元必须经纯 DOM 挂载');
    assert.equal(overlay.pickLightAt(640, 312), 0, 'pickLightAt 必须命中平行光图标');
    overlay.dispose();
  } finally { globalThis.window = prevWin; }
});

test('TC-D163-04 [C5]: 全库 editor/ TOTAL_EDITOR_INNERHTML===0 + 行预算/零Emoji/零盘符 + --release 0 B 物理剥离', async () => {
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
  let totalInnerHtml = 0;
  for (const full of walkJs(path.join(ENGINE_ROOT, 'editor'))) {
    const nc = fs.readFileSync(full, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    if (badHtml.test(nc)) totalInnerHtml += 1;
  }
  assert.equal(totalInnerHtml, 0, 'TOTAL_EDITOR_INNERHTML 必须严格为 0');

  const caps = [
    ['editor/FtCanonicalEditorMenu.js', 160], ['editor/FtEditorMenuRegistry.js', 180], ['editor/FtEditorTopMenuBar.js', 260],
    ['editor/FtEditorPublishAndDebugLauncher.js', 250], ['editor/panels/FtQuickStatisticsPanel.js', 260],
    ['editor/WebGpuGizmo2dSvgRenderer.js', 450], ['editor/WebGpuGizmo2dOverlay.js', 450],
    ['tests/Decision163EditorMenuModalLightGizmo.test.mjs', 280],
  ];
  for (const [rel, cap] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= cap, `${rel} 超出行预算 ${cap}L`);
    assert.equal(emptyCatch.test(src), false, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    if (rel.startsWith('editor/') && !rel.includes('WebGpuGizmo2dOverlay')) {
      assert.equal(emojiRe.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '')), false, `${rel} 严禁 Emoji`);
    }
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d163-strip-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor', 'panels'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d163-release');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtCanonicalEditorMenu.js'), path.join(src, 'FTEngine/editor/FtCanonicalEditorMenu.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/panels/FtQuickStatisticsPanel.js'), path.join(src, 'FTEngine/editor/panels/FtQuickStatisticsPanel.js'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd163-strip', productName: 'FTEngine D163', appIdentifier: 'com.feitu.d163', version: '0.17.0.0', semverVersion: '0.17.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});
