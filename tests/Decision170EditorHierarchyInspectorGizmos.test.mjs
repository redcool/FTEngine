// Decision170EditorHierarchyInspectorGizmos.test.mjs — 决策 #170 Wave 1B 专项单测（<=255L · 0 盘符 · 0 空 catch）。
// 覆盖：C1 视角球收缩持久化 +0/+0；C2 Gizmos 设置 Store/Panel/Toolbar/Menu/SVG 实时消费；
//       C3 Unity/UE 多级父子层次树与纯灰度连带(0 行尾状态文字)；C4 纯净 GameObject/Components Inspector(0 快捷选择下拉)；C5 卫生与 --release 0 B。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  ORIENTATION_GIZMO_COLLAPSED_KEY, createFtSceneOrientationGizmo,
  FT_GIZMO_SETTINGS_SCHEMA, FT_GIZMO_CATEGORY_SPECS, createFtGizmoSettingsStore, createFtGizmoSettingsPanel,
  createFtGizmoToolbarWidget, CANONICAL_FT_MENU_SPEC, createFtEditorMenuRegistry, populateCanonicalFtEditorMenu,
  buildGizmoOverlaySvgMarkup, createWebGpuGizmo2dOverlay, GIZMO_MODES, GIZMO_SPACES,
  createFtSceneOutlinerPanel, createFtUnifiedHierarchyPanel, createFtInspectorPanel, createEditorPanelWindowManager,
} from '../editor/index.js';
import { createFtSceneGraphWorld, createFtComponentRegistry, createFtSceneTransactionBus } from '../foundation/scene-graph/index.js';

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
    const node = {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', checked: false, disabled: false,
      title: '', textContent: '', dataset: {}, children: [], parentNode: null, ownerDocument: docRef,
      style: { cssText: '', display: '', left: '', top: '', right: '', bottom: '', width: '', height: '', paddingLeft: '', opacity: '' },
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
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
      addEventListener: (t, f) => ls.add(t, f), removeEventListener: (t, f) => ls.remove(t, f),
      trigger: (t, ex = {}) => ls.emit(t, { type: t, target: ex.target ?? node, preventDefault() {}, stopPropagation() {}, ...ex }),
    };
    return node;
  };
  const walk = (n, out = []) => { if (!n) return out; out.push(n); for (const c of (n.children || [])) walk(c, out); return out; };
  const htmlEl = mkEl('html'), head = mkEl('head'), body = mkEl('body'), winLs = mkLs(), store = new Map();
  docRef = {
    documentElement: htmlEl, head, body, querySelectorAll: () => [],
    createElement: (t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; },
    createElementNS: (_ns, t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; },
    getElementById: (id) => [...walk(head), ...walk(body)].find((n) => n.id === id) || null,
  };
  htmlEl.ownerDocument = docRef; head.ownerDocument = docRef; body.ownerDocument = docRef;
  const win = {
    document: docRef, innerWidth: 1920, innerHeight: 1080,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    addEventListener: (t, f) => winLs.add(t, f), removeEventListener: (t, f) => winLs.remove(t, f),
    trigger: (t, ex = {}) => winLs.emit(t, { type: t, target: ex.target ?? body, preventDefault() {}, ...ex }),
    listenerCount: () => winLs.count(),
  };
  return { doc: docRef, win, body, store, walk };
}

test('TC-D170-01 [C1]: 相机视角球右上角 18×18 收缩至 28×28 胶囊 + localStorage 持久化 + 4 轮 +0/+0', () => {
  const env = createMiniDom(), baseBody = env.body.children.length;
  for (let r = 0; r < 4; r += 1) {
    env.store.clear();
    const g1 = createFtSceneOrientationGizmo({ container: env.body, windowObj: env.win });
    assert.equal(g1.isCollapsed(), false);
    const colBtn = env.walk(g1.element).find((n) => n.dataset?.action === 'collapse-orientation-gizmo');
    assert.ok(colBtn && env.walk(g1.element).find((n) => n.dataset?.action === 'expand-orientation-gizmo'));
    colBtn.trigger('click');
    assert.equal(g1.isCollapsed(), true);
    assert.equal(g1.element.classList.contains('is-collapsed'), true);
    assert.equal(env.store.get(ORIENTATION_GIZMO_COLLAPSED_KEY), '1');
    g1.dispose();

    const g2 = createFtSceneOrientationGizmo({ container: env.body, windowObj: env.win });
    assert.equal(g2.isCollapsed(), true);
    g2.toggleProjection(); assert.equal(g2.isOrthographic, true);
    env.walk(g2.element).find((n) => n.dataset?.action === 'expand-orientation-gizmo').trigger('click');
    assert.equal(g2.isCollapsed(), false);
    assert.equal(env.store.get(ORIENTATION_GIZMO_COLLAPSED_KEY), '0');
    g2.dispose();
  }
  assert.equal(env.body.children.length, baseBody);
  assert.equal(env.win.listenerCount(), 0);
});

test('TC-D170-02 [C2]: Gizmos 设置 Store/Panel(Shift+G)/Toolbar 分体钮/菜单项与 SVG 实时消费 + 4 轮 +0/+0', () => {
  assert.equal(FT_GIZMO_CATEGORY_SPECS.length, 8);
  assert.equal(CANONICAL_FT_MENU_SPEC.length, 37);
  const reg = createFtEditorMenuRegistry();
  let opened = 0;
  populateCanonicalFtEditorMenu(reg, { view_gizmos_settings: () => { opened += 1; } });
  const gzItem = reg.listMenus().find((g) => g.id === 'view').items.find((i) => i.id === 'view_gizmos_settings');
  assert.ok(gzItem && gzItem.shortcut === 'Shift+G');
  assert.equal(reg.triggerItem('view_gizmos_settings'), true); assert.equal(opened, 1);

  const env = createMiniDom(), baseBody = env.body.children.length;
  for (let r = 0; r < 4; r += 1) {
    env.store.clear();
    const gStore = createFtGizmoSettingsStore({ windowObj: env.win });
    assert.equal(gStore.getSettings().$schema, FT_GIZMO_SETTINGS_SCHEMA);
    const wm = createEditorPanelWindowManager({ windowObj: env.win, persistLayout: false });
    const panel = createFtGizmoSettingsPanel({ container: env.body, windowObj: env.win, windowManager: wm, store: gStore, initiallyOpen: false });
    const bar = createFtGizmoToolbarWidget({ container: env.body, windowObj: env.win, gizmoSettingsStore: gStore, gizmoSettingsPanel: panel });

    env.win.trigger('keydown', { key: 'G', shiftKey: true, target: env.body });
    assert.equal(panel.isOpen, true);
    assert.equal(env.walk(panel.rootElement).filter((n) => n.dataset?.ftGizmoCatRow).length, 8);

    env.walk(bar.element).find((n) => n.dataset?.action === 'open-gizmos-settings').trigger('click');
    assert.equal(panel.isOpen, false);
    env.walk(bar.element).find((n) => n.dataset?.action === 'toggle-gizmos').trigger('click');
    assert.equal(gStore.getSettings().enabled, false); assert.equal(bar.isGizmosEnabled(), false);

    const camPose = { position: { x: 0, y: 4, z: 12 }, right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, forward: { x: 0, y: 0, z: -1 }, fovDegrees: 54 };
    const lights = [
      { type: 'directional', x: 0, y: 5, z: 0, direction: [0, -1, 0], color: [1, 0.9, 0.5], shortLabel: 'SUN' },
      { type: 'point', x: 2, y: 2, z: 0, radius: 10, color: [0.3, 0.8, 1], shortLabel: 'P1' },
    ];
    assert.equal(buildGizmoOverlaySvgMarkup({ lights, selection: null, camPose, w: 1280, h: 720, mode: GIZMO_MODES.TRANSLATE, space: GIZMO_SPACES.WORLD, gizmoSettings: gStore.getSettings() }), '');

    gStore.updateSettings({ enabled: true, colorMode: 'custom', customColor: '#FF6600', showLabels: false });
    gStore.setCategoryVisible('pointLight', false);
    const svgC = buildGizmoOverlaySvgMarkup({ lights, selection: null, camPose, w: 1280, h: 720, mode: GIZMO_MODES.TRANSLATE, space: GIZMO_SPACES.WORLD, gizmoSettings: gStore.getSettings() });
    assert.ok(svgC.includes('data-gizmo-light="directional"') && !svgC.includes('data-gizmo-light="point"') && svgC.includes('rgba(255,102,0,') && !svgC.includes('<text '));

    gStore.resetDefaults();
    assert.equal(gStore.getSettings().colorMode, 'original');
    const prevWin = globalThis.window; globalThis.window = env.win;
    try { createWebGpuGizmo2dOverlay({ overlayElement: env.doc.createElement('svg'), eventTarget: env.doc.createElement('div'), camera: { position: { x: 0, y: 4, z: 12 } }, gizmoSettingsStore: gStore, getLights: () => lights }).dispose(); }
    finally { globalThis.window = prevWin; }
    bar.dispose(); panel.dispose(); wm.dispose(); gStore.dispose();
  }
  assert.equal(env.body.children.length, baseBody);
  assert.equal(env.win.listenerCount(), 0);
});

test('TC-D170-03 [C3]: Unity/UE 多级父子层次大纲禁用连带纯灰度 + 0 行尾状态文字胶囊 + 统一大纲对齐', () => {
  const env = createMiniDom();
  const snap = { nodes: [{ id: 'root_env', kind: 'folder', label: 'Canyon_Root', activeSelf: true, children: [{ id: 'grp_lights', kind: 'folder', label: 'Night_Lights', activeSelf: false, children: [{ id: 'pt_child', kind: 'light', type: 'point', label: 'Cave_Lamp_01', activeSelf: true }] }, { id: 'sun_main', kind: 'directional_light', label: 'DirectionalLight', activeSelf: true }] }] };
  const outl = createFtSceneOutlinerPanel({ container: env.body, windowObj: env.win, initiallyOpen: true, getSceneSnapshot: () => snap });
  const rows = env.walk(outl.rootElement).filter((n) => n.dataset?.outlinerKey);
  const childRow = rows.find((r) => r.dataset.outlinerKey === 'light:pt_child');
  assert.equal(childRow.dataset.nodeDepth, '2'); assert.equal(childRow.dataset.disabledGray, '1');
  assert.equal(rows.find((r) => r.dataset.outlinerKey === 'directional_light:sun_main').dataset.disabledGray, '0');
  assert.equal(env.walk(outl.rootElement).some((n) => String(n.className || '').includes('ft-outl-pill')), false);
  const treeText = env.walk(outl.rootElement).map((n) => n.textContent || '').join(' ');
  for (const banned of ['已禁用', '静音', '总表', '点光', '聚光']) assert.equal(treeText.includes(banned), false);
  outl.dispose();

  const world = createFtSceneGraphWorld({ worldName: 'D170H' });
  const bus = createFtSceneTransactionBus({ world, registry: createFtComponentRegistry() });
  const p = world.createGameObject({ id: 'p_go', name: 'ParentRig', activeSelf: false });
  const c = world.createGameObject({ id: 'c_go', name: 'ChildLamp', activeSelf: true });
  c.transform.setParent(p.transform);
  const uh = createFtUnifiedHierarchyPanel({ container: env.body, doc: env.doc, world, bus });
  const uhC = env.walk(uh.getRootElement()).find((n) => n.dataset?.ftHierId === 'c_go');
  assert.equal(uhC.dataset.disabledGray, '1'); assert.equal(uhC.dataset.nodeDepth, '1');
  uh.dispose(); world.dispose();
});

test('TC-D170-04 [C4]: 纯净 GameObject/Components Inspector (0 快捷下拉) + Active 同步 + isPrimarySun + Add Component', () => {
  const inspSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'editor/FtInspectorPanel.js'), 'utf8');
  assert.equal(inspSrc.includes('场景对象快速选择'), false);

  const env = createMiniDom(), added = [], actives = [];
  const dir = { id: 'sun_1', kind: 'directional_light', label: 'MainSun', activeSelf: true, enabled: true, isPrimarySun: false, position: [0, 20, -40], rotationDeg: [26, 35, 0], elevationDeg: 26, azimuthDeg: 35, intensity: 3.1 };
  const insp = createFtInspectorPanel({
    container: env.body, windowObj: env.win, initiallyOpen: true,
    listQuickTargets: () => [{ kind: 'directional_light', id: 'sun_1', label: 'MainSun' }],
    onToggleActive: (_s, v) => actives.push(v), onDirectionalLightChange: (_id, p) => Object.assign(dir, p), onAddComponent: (_s, sp) => added.push(sp.type),
  });
  assert.ok(env.walk(insp.rootElement).find((n) => n.dataset?.ftInspectorEmpty === '1'));
  assert.equal(env.walk(insp.rootElement).some((n) => String(n.textContent || '').includes('场景对象快速选择')), false);

  insp.setSelection(dir);
  assert.ok(env.walk(insp.rootElement).find((n) => n.dataset?.ftInspectorGoHeader === '1'));
  const activeChk = env.walk(insp.rootElement).find((n) => n.dataset?.ftGoActive === '1');
  activeChk.checked = false; activeChk.trigger('change');
  assert.deepEqual(actives, [false]); assert.equal(dir.enabled, false);

  const sunChk = env.walk(insp.rootElement).find((n) => n.dataset?.ftInspField === 'dirLight.isPrimarySun');
  assert.ok(sunChk); sunChk.checked = true; sunChk.trigger('change'); assert.equal(dir.isPrimarySun, true);

  env.walk(insp.rootElement).find((n) => n.dataset?.ftAddComponentBtn === '1').trigger('click');
  env.walk(insp.rootElement).find((n) => n.dataset?.ftAddCompItem === 'FtAudioSource').trigger('click');
  assert.deepEqual(added, ['FtAudioSource']);
  assert.ok(env.walk(insp.rootElement).find((n) => n.dataset?.ftComponentCard === 'FtAudioSource'));
  insp.dispose();
});

test('TC-D170-05 [C5]: 全库 TOTAL_EDITOR_INNERHTML===0 + 0 旧深蓝/0 Emoji/行预算 + --release 0 B 物理剥离', async () => {
  const badHtml = new RegExp('\\.' + 'inner' + 'HTML\\b'), emptyCatch = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
  const legacyHexRe = /#(?:111829|090e1a|0b111e|0f172a|4b77f5|a78bfa|7dd3fc|38bdf8|0284c7|1e293b)\b|rgba\(\s*9\s*,\s*15\s*,\s*28/i;
  const walkJs = (dir, out = []) => { for (const ent of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, ent.name); if (ent.isDirectory()) walkJs(p, out); else if (/\.(?:js|mjs)$/.test(ent.name)) out.push(p); } return out; };
  let totalInnerHtml = 0;
  for (const f of walkJs(path.join(ENGINE_ROOT, 'editor'))) {
    if (badHtml.test(fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, ''))) totalInnerHtml += 1;
  }
  assert.equal(totalInnerHtml, 0, 'TOTAL_EDITOR_INNERHTML 必须严格为 0');

  const caps = [
    ['editor/ui-core/FtIconRegistry.js', 180], ['editor/FtSceneOrientationGizmo.js', 270], ['editor/FtGizmoSettingsStore.js', 200],
    ['editor/FtGizmoSettingsPanel.js', 300], ['editor/FtGizmoToolbarWidget.js', 290], ['editor/FtCanonicalEditorMenu.js', 160],
    ['editor/WebGpuGizmo2dSvgRenderer.js', 450], ['editor/WebGpuGizmo2dOverlay.js', 450], ['editor/FtSceneCameraFrustumOverlay.js', 260],
    ['editor/FtHierarchyTreeView.js', 280], ['editor/FtSceneOutlinerPanel.js', 360], ['editor/panels/FtUnifiedHierarchyPanel.js', 320],
    ['editor/FtInspectorGameObjectHeader.js', 240], ['editor/FtInspectorEntityViews.js', 320], ['editor/FtInspectorPanel.js', 360],
    ['tests/Decision170EditorHierarchyInspectorGizmos.test.mjs', 260],
  ];
  for (const [rel, cap] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines}L 超出行预算 ${cap}L`);
    assert.equal(emptyCatch.test(src), false, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    if (!rel.startsWith('tests/')) {
      const nc = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
      assert.equal(badHtml.test(nc), false); assert.equal(emojiRe.test(nc), false); assert.equal(legacyHexRe.test(nc), false, `${rel} 残存旧深蓝`);
    }
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d170-strip-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d170-release');\n");
    for (const rel of ['FtGizmoSettingsStore.js', 'FtGizmoSettingsPanel.js', 'FtHierarchyTreeView.js', 'FtInspectorGameObjectHeader.js']) fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', rel), path.join(src, 'FTEngine', 'editor', rel));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd170-strip', productName: 'FTEngine D170', appIdentifier: 'com.feitu.d170', version: '0.19.2.0', semverVersion: '0.19.2', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});
