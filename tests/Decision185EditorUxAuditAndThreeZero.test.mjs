// Decision185EditorUxAuditAndThreeZero.test.mjs — 决策 #185 Wave 1C 全 editor 0 裸 THREE.* 与 v1100 四面板收编守门单测（<=220L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFtMockWeb3dDriver } from '../backend-adapter/index.js';
import { createAiDebugSnapshotBuffer } from '../core/AiDebugSnapshotContract.js';
import { applyFtUiTheme } from '../editor/ui-core/FtUiTokens.js';
import { createAiDebugGizmosOverlay } from '../editor/AiDebugGizmosOverlay.js';
import { createThreeTransformGizmoOverlay, GIZMO_MODES } from '../editor/ThreeTransformGizmoOverlay.js';
import { FT_V034_SYSTEMS_PANEL_SPECS, mountFtEditorV034SystemsDockKit } from '../editor/FtEditorV034SystemsDockKit.js';
import { CANONICAL_FT_MENU_GROUPS, CANONICAL_FT_MENU_SPEC, createFtEditorMenuRegistry, populateCanonicalFtEditorMenu } from '../editor/FtEditorMenuRegistry.js';
import { runThreeUsageAudit, scanThreeUsage, stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const LEGACY_TRADEMARK_RE = new RegExp(['nia', 'gara'].join(''), 'i');

function createMiniDomEnv() {
  const byId = new Map(), winListeners = new Map(), docListeners = new Map();
  const makeNode = (tag) => {
    const cls = new Set(), listeners = new Map(), attrs = new Map();
    return {
      tagName: String(tag).toUpperCase(), type: '', value: '', title: '', textContent: '', disabled: false,
      width: 292, height: 68, style: {}, dataset: {}, children: [], parentNode: null,
      set id(v) { this._id = v; if (v) byId.set(v, this); }, get id() { return this._id || ''; },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) cls.add(c); },
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      setAttribute(k, v) { if (k === 'id') this.id = v; attrs.set(k, String(v)); }, getAttribute: (k) => attrs.get(k) ?? null,
      contains(other) { if (other === this) return true; return this.children.some((c) => c.contains?.(other)); },
      appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); if (c._id) byId.set(c._id, c); return c; },
      append(...items) { for (const it of items) if (it) this.appendChild(it); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      replaceChildren(...items) { for (const c of this.children.splice(0)) c.parentNode = null; for (const it of items) this.appendChild(it); },
      remove() { this.parentNode?.removeChild(this); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      dispatch(t, ev = {}) { for (const fn of [...(listeners.get(t) || [])]) fn({ target: this, stopPropagation() {}, preventDefault() {}, ...ev }); },
      click() { if (!this.disabled) this.dispatch('click'); },
      getContext: () => ({ clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() {}, fillStyle: '', strokeStyle: '', lineWidth: 1 }),
    };
  };
  const head = makeNode('head'), body = makeNode('body'), html = makeNode('html');
  html.append(head, body);
  const doc = {
    head, body, documentElement: html,
    createElement: (tag) => { const n = makeNode(tag); n.ownerDocument = doc; return n; },
    createElementNS: (_ns, tag) => { const n = makeNode(tag); n.ownerDocument = doc; return n; },
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), children: [], parentNode: null, remove() {} }),
    getElementById: (id) => byId.get(id) || null,
    addEventListener(t, fn) { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t).add(fn); },
    removeEventListener(t, fn) { docListeners.get(t)?.delete(fn); },
    listenerCount: () => [...docListeners.values()].reduce((s, set) => s + set.size, 0),
  };
  head.ownerDocument = doc; body.ownerDocument = doc; html.ownerDocument = doc;
  const win = {
    innerWidth: 1440, innerHeight: 810,
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    listenerCount: () => [...winListeners.values()].reduce((s, set) => s + set.size, 0),
  };
  const walk = (root, out = []) => { if (!root) return out; out.push(root); for (const c of root.children || []) walk(c, out); return out; };
  return { doc, body, head, win, walk };
}

function walkFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out); else out.push(full);
  }
  return out;
}

test('TC-D185-TA-01: 全 editor/ 0 裸 THREE.* (audit:three 14→12) + AiDebugGizmos & TransformGizmo 双驱动 4 轮 +0/+0', () => {
  const scan = scanThreeUsage({ engineRoot: ENGINE_ROOT });
  const editorHits = Object.keys(scan.files).filter((rel) => rel.startsWith('editor/'));
  assert.deepEqual(editorHits, [], `editor/ 必须严格 0 裸 THREE.*，残留: ${editorHits.join(', ')}`);
  assert.ok(scan.totalFiles <= 12, `全仓裸 THREE 文件须 <= 12，实得 ${scan.totalFiles}`);
  const audit = runThreeUsageAudit({ engineRoot: ENGINE_ROOT });
  assert.equal(audit.passed, true, `audit:three 失败: ${audit.violations.join('; ')}`);

  for (let round = 0; round < 4; round += 1) {
    const driver = createFtMockWeb3dDriver();
    const aiGroup = driver.createGroup('ai_debug');
    const aiSnap = createAiDebugSnapshotBuffer({ debugEnabled: true });
    aiSnap.beginFrame();
    aiSnap.pushPerceptionCone(0, 0, 0, 0, 1, 8, 0.5, 2, 0.8, true, 2, 3);
    aiSnap.pushCombatSlot(1, 1, 0, 0, 2, 2, 0, true, 0, 0);
    const aiOverlay = createAiDebugGizmosOverlay();
    const drawn = aiOverlay.syncToBackendGroup(driver, aiGroup, aiSnap.getReadOnlyView());
    assert.ok(drawn >= 4 && aiGroup.children.length >= 4, 'Mock 驱动应成功生成 AI 调试图元');
    aiSnap.dispose();

    const scene = driver.createGroup('scene');
    const target = { visible: true, position: { x: 1, y: 2, z: 3, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; } } };
    const gz = createThreeTransformGizmoOverlay({ backendAdapter: driver, scene, camera: { position: { x: 0, y: 4, z: 10 }, fov: 54 }, initialMode: GIZMO_MODES.TRANSLATE });
    gz.setTarget(target);
    gz.update();
    assert.ok(gz.rootGroup && gz.rootGroup.visible === true);
    gz.dispose();
    assert.equal(scene.children.length, 0, 'Gizmo dispose 后场景子节点须归零');
  }
});

test('TC-D185-TA-02: FtEditorV034SystemsDockKit 四大新面板一键收编 + 固定 6 组 37 项 FT 菜单 + 3 主题 + 4 轮 +0/+0', async () => {
  assert.equal(FT_V034_SYSTEMS_PANEL_SPECS.length, 4);
  assert.deepEqual(CANONICAL_FT_MENU_GROUPS.map((g) => g.id), ['file', 'edit', 'scene', 'rendering', 'tools', 'view']);
  assert.equal(CANONICAL_FT_MENU_SPEC.length, 37);
  const env = createMiniDomEnv(), topbar = env.doc.createElement('div');
  env.body.appendChild(topbar);

  for (let round = 0; round < 4; round += 1) {
    const kit = mountFtEditorV034SystemsDockKit({ doc: env.doc, windowObject: env.win, parent: env.body, topbarContainer: topbar });
    assert.ok(env.walk(topbar).some((n) => n.dataset?.ftV034DockTrigger === '1'));
    kit.openDrawer();
    assert.equal(kit.getState().drawerOpen, true);
    for (const spec of FT_V034_SYSTEMS_PANEL_SPECS) {
      assert.equal(kit.openPanel(spec.key), true, `打开面板失败: ${spec.key}`);
    }
    assert.equal(kit.getState().openCount, 4);
    assert.ok(kit.networkInspectorPanel.getRoomServerSnapshot().tick >= 6);
    assert.equal(kit.getCommandPaletteExtras().length, 4);

    const reg = createFtEditorMenuRegistry();
    populateCanonicalFtEditorMenu(reg, kit.getCanonicalMenuHandlers());
    assert.equal(reg.listMenus().reduce((s, g) => s + g.items.length, 0), 37);
    assert.equal(reg.triggerItem('tools_network_inspector'), true);
    assert.equal(kit.networkInspectorPanel.isOpen(), false);

    for (const themeId of ['studio_slate', 'celadon_mist', 'song_dunhuang']) {
      applyFtUiTheme(themeId, { doc: env.doc, win: env.win, persist: false, broadcast: false });
      assert.equal(env.doc.documentElement.dataset.ftTheme, themeId);
    }
    kit.closeAllPanels();
    assert.equal(kit.getState().openCount, 0);
    kit.dispose();
    await Promise.resolve();
  }
  assert.equal(topbar.children.length, 0, '4 轮后 topbar 子节点须严格 +0');
  assert.equal(env.body.children.length, 1, '4 轮后 body 仅留 topbar');
  assert.equal(env.win.listenerCount(), 0, '4 轮后 window 监听须严格 +0');
  assert.equal(env.doc.listenerCount(), 0, '4 轮后 document 监听须严格 +0');
});

test('TC-D185-TA-03: v1100 挂接 + docs/plan v0.34.0.0 登记 2 份审计报告 + 全 editor 卫生与 --release 0 B 剥离', async () => {
  const v1100 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1100-data-driven-gameobject-editor-demo.html'), 'utf8');
  assert.ok(v1100.includes('mountFtEditorV034SystemsDockKit') && v1100.includes('__FT_V1100_V034_KIT__'));
  assert.ok(v1100.split(/\r?\n/).length <= 420);

  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), 'utf8'));
  assert.match(String(manifest.version || ''), /^0\.(?:3[4-9]|[4-9]\d)\.\d+\.\d+$/, 'docs-manifest.json 须同步至 >= v0.34.0.0');
  const paths = new Set(manifest.documents.map((d) => d.path));
  assert.equal(paths.has('plan/AUDIT_2027_GRAPHICS_OPTIMIZATION.md'), true);
  assert.equal(paths.has('plan/AUDIT_2027_SYSTEMS_OPTIMIZATION.md'), true);
  const planReadme = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/README.md'), 'utf8');
  assert.ok(planReadme.includes('AUDIT_2027_GRAPHICS_OPTIMIZATION.md') && planReadme.includes('AUDIT_2027_SYSTEMS_OPTIMIZATION.md'));
  if (fs.existsSync(path.join(ENGINE_ROOT, 'docs/plan/AUDIT_2027_GRAPHICS_OPTIMIZATION.md')) && fs.existsSync(path.join(ENGINE_ROOT, 'docs/plan/AUDIT_2027_SYSTEMS_OPTIMIZATION.md'))) {
    const out = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
    assert.ok(out.includes('PASS') && out.includes('断链: 0') && out.includes('盘符泄漏: 0'));
  }

  const legacyBlue = /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa|#38bdf8/i, emoji = /[\u{1F300}-\u{1FAFF}]/u;
  const drive = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, innerTok = ['.', 'inner', 'HTML'].join('');
  for (const [rel, cap] of [
    ['editor/FtEditorGizmoGeometryFactory.js', 180], ['editor/FtEditorV034SystemsDockKit.js', 260],
    ['editor/ThreeTransformGizmoOverlay.js', 420], ['tests/Decision185EditorUxAuditAndThreeZero.test.mjs', 220],
  ]) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8'), clean = stripJsComments(raw);
    assert.ok(raw.split(/\r?\n/).length <= cap, `${rel} 超出行预算 ${cap}L`);
    assert.equal(clean.includes(innerTok), false); assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false);
    assert.equal(drive.test(raw), false);
    if (rel.startsWith('editor/')) { assert.equal(legacyBlue.test(raw), false); assert.equal(emoji.test(raw), false); }
  }
  const editorInnerHits = walkFiles(path.join(ENGINE_ROOT, 'editor')).filter((fp) => fp.endsWith('.js') && stripJsComments(fs.readFileSync(fp, 'utf8')).includes(innerTok)).length;
  assert.equal(editorInnerHits, 0, 'TOTAL_EDITOR_INNERHTML 必须严格为 0');
  const tmHits = walkFiles(path.join(ENGINE_ROOT, 'docs')).filter((fp) => /\.(?:md|json|txt)$/i.test(fp) && LEGACY_TRADEMARK_RE.test(fs.readFileSync(fp, 'utf8')));
  assert.deepEqual(tmHits, [], 'docs/ 严禁外部粒子商标词残留');

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d185-ta-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'docs', 'plan'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d185-v034');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtEditorV034SystemsDockKit.js'), path.join(src, 'FTEngine/editor/FtEditorV034SystemsDockKit.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtEditorGizmoGeometryFactory.js'), path.join(src, 'FTEngine/editor/FtEditorGizmoGeometryFactory.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), path.join(src, 'FTEngine/docs/docs-manifest.json'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd185-ta', productName: 'FTEngine D185', appIdentifier: 'com.feitu.d185', version: '0.34.0.0', semverVersion: '0.34.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'docs')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});
