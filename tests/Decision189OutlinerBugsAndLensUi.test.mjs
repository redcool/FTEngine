// Decision189OutlinerBugsAndLensUi.test.mjs — 决策 #189 Wave 1C 大纲 0 重复/搜索可折叠/新建放 Environment + 物理透镜 Inspector + docs v0.38.0.0 单测（<=220L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildHierarchyForest } from '../editor/FtHierarchyTreeView.js';
import { createFtSceneOutlinerPanel } from '../editor/FtSceneOutlinerPanel.js';
import { createFtInspectorPanel } from '../editor/FtInspectorPanel.js';
import {
  FT_PHYSICAL_LENS_PRESETS, FT_PHYSICAL_LENS_UI_SCHEMA, computePhysicalVerticalFovDeg, createFtPhysicalLensInspectorPanel,
} from '../editor/FtPhysicalLensInspectorView.js';
import { applyFtUiTheme, FT_UI_THEMES } from '../editor/ui-core/FtUiTokens.js';
import { FT_HIERARCHY_IDS, createV0920HierarchyTreeAdapter } from '../examples/v0920-helper/V0920HierarchyTreeAdapter.js';
import { runThreeUsageAudit, scanThreeUsage, stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const LEGACY_TRADEMARK_RE = new RegExp(['nia', 'gara'].join(''), 'i');

function createMiniDom() {
  const byId = new Map(), docLs = new Map(), winLs = new Map();
  const makeNode = (tag) => {
    const cls = new Set(), attrs = new Map(), ls = new Map();
    const n = {
      tagName: String(tag).toUpperCase(), style: {}, dataset: {}, children: [], textContent: '', value: '', checked: false,
      get id() { return attrs.get('id') || ''; }, set id(v) { attrs.set('id', String(v)); byId.set(String(v), n); },
      get firstChild() { return n.children[0] || null; },
      get className() { return [...cls].join(' '); }, set className(v) { cls.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) cls.add(c); },
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      setAttribute(k, v) { if (k === 'id') n.id = v; attrs.set(k, String(v)); }, getAttribute: (k) => attrs.get(k) ?? null, removeAttribute: (k) => attrs.delete(k),
      appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = n; n.children.push(c); return c; },
      append(...items) { for (const it of items) if (it) n.appendChild(it); },
      removeChild(c) { const i = n.children.indexOf(c); if (i >= 0) { n.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { n.parentNode?.removeChild?.(n); },
      addEventListener(t, fn) { if (!ls.has(t)) ls.set(t, new Set()); ls.get(t).add(fn); },
      removeEventListener(t, fn) { ls.get(t)?.delete(fn); },
      trigger(t, ev = {}) { for (const fn of [...(ls.get(t) || [])]) fn({ target: n, stopPropagation() {}, preventDefault() {}, ...ev }); },
      querySelector: () => null, querySelectorAll: () => [], contains: (o) => o === n || n.children.some((c) => c.contains?.(o)),
    };
    return n;
  };
  const head = makeNode('head'), body = makeNode('body'), html = makeNode('html');
  html.append(head, body);
  const doc = {
    head, body, documentElement: html,
    createElement: (t) => { const x = makeNode(t); x.ownerDocument = doc; return x; },
    createElementNS: (_ns, t) => { const x = makeNode(t); x.ownerDocument = doc; return x; },
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t), children: [], remove() {} }),
    getElementById: (id) => byId.get(id) || null,
    addEventListener(t, fn) { if (!docLs.has(t)) docLs.set(t, new Set()); docLs.get(t).add(fn); },
    removeEventListener(t, fn) { docLs.get(t)?.delete(fn); },
  };
  head.ownerDocument = doc; body.ownerDocument = doc; html.ownerDocument = doc;
  const win = {
    innerWidth: 1440, innerHeight: 810,
    addEventListener(t, fn) { if (!winLs.has(t)) winLs.set(t, new Set()); winLs.get(t).add(fn); },
    removeEventListener(t, fn) { winLs.get(t)?.delete(fn); },
    listenerCount: () => [...winLs.values()].reduce((s, set) => s + set.size, 0),
  };
  const walk = (r, out = []) => { if (!r) return out; out.push(r); for (const c of r.children || []) walk(c, out); return out; };
  return { doc, body, win, walk };
}

function makeV0920LikeSnapshot() {
  const adapter = createV0920HierarchyTreeAdapter({ sceneName: 'Canyon_Valley_Main' });
  const treeSnap = adapter.buildHierarchyTree({
    lights: [{ id: 'dir_1', type: 'directional', label: 'Directional Light', enabled: true, isPrimarySun: true }],
    meshes: [
      { id: 0, label: 'Terrain', assetId: 'canyon_gorge_terrain', materialId: 5, isDynamic: false },
      { id: 1, label: 'Lucy_Statue', assetId: 'stanford_lucy', materialId: 0, isDynamic: false },
      { id: 50, label: 'Cube_01', assetId: 'primitive_cube', materialId: 0, isDynamic: true },
    ],
    emptyNodes: [{ id: 'empty_01', label: 'Empty_01__', position: [1, 2, -10], visible: true }],
    cameras: [{ id: 'main_game_camera', label: 'MainCamera', fovDeg: 54 }],
    audioSources: [{ id: 'aud_1', label: 'Wind', muted: false }], giVolumes: [{ id: 'gi_1', label: 'Alcove_GI', enabled: true }],
  });
  return { adapter, treeSnap, snap: { hierarchyTree: treeSnap.roots, rootNode: treeSnap.root, nodes: treeSnap.flatNodes } };
}
const flattenForest = (roots, out = []) => { for (const n of roots) { out.push(n); flattenForest(n.children || [], out); } return out; };

test('TC-D189-TA-01: 根治大纲二次建树重复(2套目录/4个Empty) + 新建动态原语与 Empty 直挂 Environment', () => {
  const { adapter, treeSnap, snap } = makeV0920LikeSnapshot();
  for (const variant of [snap, { nodes: treeSnap.flatNodes }, { rootNode: treeSnap.root }]) {
    const flat = flattenForest(buildHierarchyForest(variant));
    for (const folderLabel of ['Lighting', 'Environment', 'Cameras & Audio', 'Volumes', 'Statues_Group']) {
      assert.equal(flat.filter((n) => n.label === folderLabel).length, 1, `${folderLabel} 必须严格仅出现 1 次`);
    }
    assert.equal(flat.filter((n) => n.label === 'Empty_01__').length, 1, 'Empty_01__ 必须严格仅出现 1 次（绝非 4 个）');
    assert.equal(flat.filter((n) => n.label === 'Cube_01').length, 1, 'Cube_01 必须严格仅出现 1 次');
  }
  assert.equal(adapter.getNodeById('empty_01').parentId, FT_HIERARCHY_IDS.ENVIRONMENT);
  assert.equal(adapter.getNodeById('mesh_50').parentId, FT_HIERARCHY_IDS.ENVIRONMENT);
  assert.equal(adapter.getNodeById('mesh_1').parentId, FT_HIERARCHY_IDS.STATUES);
});

test('TC-D189-TA-02: 根治搜索态目录无法折叠（独立 searchCollapsedKeys 自由折叠/展开 + 换词重置）', () => {
  const env = createMiniDom();
  const { snap } = makeV0920LikeSnapshot();
  const outl = createFtSceneOutlinerPanel({ container: env.body, windowObj: env.win, initiallyOpen: true, getSceneSnapshot: () => snap });
  const getRows = () => env.walk(outl.rootElement).filter((n) => n.dataset?.outlinerKey);

  // 搜索 "Emp" -> 默认自动展开并仅显示 1 个 Empty_01__
  outl.setFilter('Emp');
  assert.equal(getRows().filter((r) => r.dataset.outlinerKey === 'empty:empty_01').length, 1);

  // 在搜索态下点击 Environment 折叠三角 -> 立即折叠隐藏 Empty_01__
  const envCaret1 = env.walk(outl.rootElement).find((n) => n.dataset?.outlinerCaret === 'folder:folder_environment');
  assert.ok(envCaret1);
  envCaret1.trigger('click');
  assert.equal(getRows().some((r) => r.dataset.outlinerKey === 'empty:empty_01'), false, '搜索态点击折叠后子项必须隐藏');
  assert.equal(getRows().find((r) => r.dataset.outlinerKey === 'folder:folder_environment').dataset.collapsed, '1');

  // 再次点击 Environment 折叠三角 -> 立即重新展开
  env.walk(outl.rootElement).find((n) => n.dataset?.outlinerCaret === 'folder:folder_environment').trigger('click');
  assert.equal(getRows().filter((r) => r.dataset.outlinerKey === 'empty:empty_01').length, 1);

  // 折叠后更换搜索词 "Cube" -> searchCollapsedKeys 自动清空，Cube_01 默认展开可见
  env.walk(outl.rootElement).find((n) => n.dataset?.outlinerCaret === 'folder:folder_environment').trigger('click');
  outl.setFilter('Cube');
  assert.equal(getRows().filter((r) => r.dataset.outlinerKey === 'mesh:50').length, 1);
  outl.setFilter('');
  assert.equal(getRows().filter((r) => r.dataset.outlinerKey === 'folder:folder_environment').length, 1);
  outl.dispose();
});

test('TC-D189-TA-03: FtPhysicalLensInspectorView 小孔↔物理透镜切换、6 套预设、3 主题与 4 轮 +0/+0', () => {
  assert.equal(Object.keys(FT_PHYSICAL_LENS_PRESETS).length, 6);
  assert.equal(computePhysicalVerticalFovDeg(24, 'full_frame'), 53.1);
  const env = createMiniDom();
  const patches = [];
  const camSel = { id: 'main_game_camera', kind: 'camera', label: 'MainCamera', fovDeg: 54, near: 0.25, far: 6000, projection: 'perspective', cameraType: 'pinhole' };
  const insp = createFtInspectorPanel({
    container: env.body, windowObj: env.win, initiallyOpen: true,
    onCameraChange: (_id, patch) => { patches.push(patch); Object.assign(camSel, patch); },
  });
  insp.setSelection(camSel);
  assert.ok(env.walk(insp.rootElement).find((n) => n.dataset?.ftPhysicalLensPinholeHint === '1'));

  // 切换至物理透镜模式并选择 24mm_wide_panini 预设
  const physBtn = env.walk(insp.rootElement).find((n) => n.dataset?.segValue === 'physical_lens');
  assert.ok(physBtn); physBtn.trigger('click');
  assert.equal(patches.at(-1).cameraType, 'physical_lens'); assert.equal(patches.at(-1).physicalLens.$schema, FT_PHYSICAL_LENS_UI_SCHEMA);
  const presetSel = env.walk(insp.rootElement).find((n) => n.dataset?.ftInspField === 'lens.presetId');
  assert.ok(presetSel); presetSel.value = '24mm_wide_panini'; presetSel.trigger('change');
  assert.equal(patches.at(-1).physicalLens.lensModel, 'panini'); assert.equal(patches.at(-1).fovDeg, 53.1);
  insp.dispose();

  // 独立 FtPanelFrame 面板 × 3 套主题 × 4 轮 +0/+0
  const baseKids = env.body.children.length;
  for (let r = 0; r < 4; r += 1) {
    const panel = createFtPhysicalLensInspectorPanel({ container: env.body, doc: env.doc, windowObj: env.win, initiallyOpen: true });
    for (const themeId of Object.keys(FT_UI_THEMES)) applyFtUiTheme(themeId, { doc: env.doc, persist: false, broadcast: false });
    assert.equal(panel.getState().cameraType, 'physical_lens');
    panel.dispose();
  }
  assert.equal(env.body.children.length, baseKids);
  assert.equal(env.win.listenerCount(), 0);
});

test('TC-D189-TA-04: PHYSICAL_LENS_CAMERA_PLAN + docs v0.38.0.0 + audit:three=0/0 + 全仓卫生与 --release 0 B', async () => {
  const scan = scanThreeUsage({ engineRoot: ENGINE_ROOT });
  assert.equal(runThreeUsageAudit({ engineRoot: ENGINE_ROOT }).passed, true);
  assert.equal(scan.totalFiles, 0); assert.equal(scan.totalBareImports, 0); assert.equal(scan.totalGlobalRefs, 0);

  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), 'utf8'));
  assert.match(String(manifest.version || ''), /^0\.(?:3[8-9]|[4-9]\d)\.\d+\.\d+$/);
  assert.ok(manifest.documents.some((d) => d.path === 'plan/PHYSICAL_LENS_CAMERA_PLAN.md'));
  const lensDoc = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/PHYSICAL_LENS_CAMERA_PLAN.md'), 'utf8');
  for (const kw of ['FTCamera', 'FTPhysicalLensCamera', 'Panini', 'Halton', 'Eyebox']) assert.ok(lensDoc.includes(kw));
  const out = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(out.includes('PASS') && out.includes('断链: 0') && out.includes('盘符泄漏: 0'));

  const legacyBlue = /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa|#38bdf8/i;
  const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
  const drive = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, innerTok = ['.', 'inner', 'HTML'].join('');
  for (const [rel, cap] of [
    ['editor/FtHierarchyTreeView.js', 280], ['editor/FtSceneOutlinerPanel.js', 360],
    ['editor/FtPhysicalLensInspectorView.js', 260], ['editor/FtInspectorEntityViews.js', 320],
    ['examples/v0920-helper/V0920HierarchyTreeAdapter.js', 240], ['tests/Decision189OutlinerBugsAndLensUi.test.mjs', 220],
  ]) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(raw.split(/\r?\n/).length <= cap, `${rel} 超 ${cap}L (${raw.split(/\r?\n/).length}L)`);
    assert.equal(stripJsComments(raw).includes(innerTok), false);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false);
    assert.equal(drive.test(raw), false);
    assert.equal(LEGACY_TRADEMARK_RE.test(raw), false);
    if (rel.startsWith('editor/')) { assert.equal(legacyBlue.test(raw), false); assert.equal(emoji.test(raw), false); }
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d189-ta-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true }); fs.mkdirSync(path.join(src, 'FTEngine', 'docs', 'plan'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d189-v038');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtPhysicalLensInspectorView.js'), path.join(src, 'FTEngine/editor/FtPhysicalLensInspectorView.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/plan/PHYSICAL_LENS_CAMERA_PLAN.md'), path.join(src, 'FTEngine/docs/plan/PHYSICAL_LENS_CAMERA_PLAN.md'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd189-ta', productName: 'FTEngine D189', appIdentifier: 'com.feitu.d189', version: '0.38.0.0', semverVersion: '0.38.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false); assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'docs')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});
