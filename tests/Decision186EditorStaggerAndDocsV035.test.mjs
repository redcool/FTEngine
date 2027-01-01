// Decision186EditorStaggerAndDocsV035.test.mjs — 决策 #186 Wave 1C v1100 四浮窗零遮挡错位与 docs/plan v0.35.0.0 守门单测（<=200L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { computeRectOverlapArea, computeSafeViewportZones, computeStaggeredPanelRects } from '../editor/FtFloatingWindowStaggerLayout.js';
import { FT_V034_SYSTEMS_PANEL_SPECS, mountFtEditorV034SystemsDockKit } from '../editor/FtEditorV034SystemsDockKit.js';
import { createEditorPanelWindowManager } from '../editor/EditorPanelWindowManager.js';
import { applyFtUiTheme, FT_UI_Z_INDEX } from '../editor/ui-core/FtUiTokens.js';
import { runThreeUsageAudit, scanThreeUsage, stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const LEGACY_TRADEMARK_RE = new RegExp(['nia', 'gara'].join(''), 'i');

function createMiniDomEnv(vw = 1440, vh = 810, rectById = {}) {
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
      getBoundingClientRect() { return rectById[this._id] || { left: parseFloat(this.style.left) || 0, top: parseFloat(this.style.top) || 0, right: (parseFloat(this.style.left) || 0) + (parseFloat(this.style.width) || 336), bottom: (parseFloat(this.style.top) || 0) + 320, width: parseFloat(this.style.width) || 336, height: 320 }; },
      querySelector(sel) {
        const hit = (n) => {
          if ((sel === '[data-ft-top-menubar]' && n.dataset?.ftTopMenubar) || (sel === '[data-ft-frame-reset]' && n.dataset?.ftFrameReset)) return n;
          for (const c of n.children || []) { const f = hit(c); if (f) return f; }
          return null;
        };
        return hit(this);
      },
      contains(o) { return o === this || this.children.some((c) => c.contains?.(o)); },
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
    getElementById: (id) => byId.get(id) || null, querySelector: (sel) => html.querySelector(sel),
    addEventListener(t, fn) { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t).add(fn); },
    removeEventListener(t, fn) { docListeners.get(t)?.delete(fn); },
    listenerCount: () => [...docListeners.values()].reduce((s, set) => s + set.size, 0),
  };
  head.ownerDocument = doc; body.ownerDocument = doc; html.ownerDocument = doc;
  const win = {
    innerWidth: vw, innerHeight: vh,
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    listenerCount: () => [...winListeners.values()].reduce((s, set) => s + set.size, 0),
  };
  return { doc, body, head, win };
}

const walkFiles = (dir, out = []) => {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out); else out.push(full);
  }
  return out;
};

test('TC-D186-TA-01: 1440×810 四浮窗与顶栏/FT菜单/#vp-overlay/底部日志严格 0 px² 重叠且互不叠死，窄屏安全斜向级联', () => {
  const obs = {
    topbar: { left: 0, top: 0, right: 1440, bottom: 46, width: 1440, height: 46 },
    ftmenu: { left: 8, top: 8, right: 54, bottom: 36, width: 46, height: 28 },
    'vp-overlay': { left: 302, top: 56, right: 1088, bottom: 120, width: 786, height: 64 },
    'tx-log-pane': { left: 292, top: 688, right: 1098, bottom: 810, width: 806, height: 122 },
  };
  const env = createMiniDomEnv(1440, 810, obs);
  for (const id of ['topbar', 'vp-overlay', 'tx-log-pane']) { const n = env.doc.createElement('div'); n.id = id; env.body.appendChild(n); }
  const ftm = env.doc.createElement('div'); ftm.id = 'ftmenu'; ftm.dataset.ftTopMenubar = '1'; env.body.appendChild(ftm);
  const keys = FT_V034_SYSTEMS_PANEL_SPECS.map((s) => s.key);
  const rects = computeStaggeredPanelRects(keys, computeSafeViewportZones({ doc: env.doc, windowObject: env.win }));

  for (const key of keys) {
    const r = rects[key];
    assert.ok(r && r.width >= 280 && r.maxHeight >= 200);
    for (const [oName, oRect] of Object.entries(obs)) assert.equal(computeRectOverlapArea(r, oRect), 0, `${key} 严禁重叠 ${oName}`);
    assert.ok(r.left >= 8 && r.right <= 1432 && r.top >= 48 && r.bottom <= 802);
  }
  for (let i = 0; i < keys.length; i += 1) {
    for (let j = i + 1; j < keys.length; j += 1) assert.equal(computeRectOverlapArea(rects[keys[i]], rects[keys[j]]), 0);
  }
  const nObs = { topbar: { left: 0, top: 0, right: 1024, bottom: 46, width: 1024, height: 46 }, 'vp-overlay': { left: 260, top: 56, right: 720, bottom: 124, width: 460, height: 68 } };
  const nEnv = createMiniDomEnv(1024, 720, nObs);
  for (const id of ['topbar', 'vp-overlay']) { const n = nEnv.doc.createElement('div'); n.id = id; nEnv.body.appendChild(n); }
  const nRects = computeStaggeredPanelRects(keys, computeSafeViewportZones({ doc: nEnv.doc, windowObject: nEnv.win }));
  keys.forEach((k, i) => {
    assert.equal(computeRectOverlapArea(nRects[k], nObs['vp-overlay']), 0);
    if (i > 0) assert.ok(nRects[k].left - nRects[keys[i - 1]].left >= 30 && nRects[k].top - nRects[keys[i - 1]].top >= 30);
  });
});

test('TC-D186-TA-02: FtEditorV034SystemsDockKit 点击置顶聚焦 + [↺]安全区复位 + windowManager 410层协同 + 4 轮 +0/+0', async () => {
  const obs = { topbar: { left: 0, top: 0, right: 1440, bottom: 46, width: 1440, height: 46 }, 'vp-overlay': { left: 302, top: 56, right: 1088, bottom: 120, width: 786, height: 64 } };
  const env = createMiniDomEnv(1440, 810, obs);
  const topbar = env.doc.createElement('div'); topbar.id = 'topbar'; env.body.appendChild(topbar);
  const vpOv = env.doc.createElement('div'); vpOv.id = 'vp-overlay'; env.body.appendChild(vpOv);

  for (let round = 0; round < 4; round += 1) {
    const wm = round % 2 === 0 ? createEditorPanelWindowManager({ windowObj: env.win, persistLayout: false, baseZIndex: 410 }) : null;
    const kit = mountFtEditorV034SystemsDockKit({ doc: env.doc, windowObject: env.win, parent: env.body, topbarContainer: topbar, windowManager: wm });
    const keys = FT_V034_SYSTEMS_PANEL_SPECS.map((s) => s.key);
    for (const k of keys) assert.equal(kit.openPanel(k), true);
    const panels = { water_stepper: kit.waterStepperPanel, particle_physics: kit.particlePhysicsPanel, input_playtest: kit.inputPlaytestPanel, network_inspector: kit.networkInspectorPanel };
    for (const k of keys) {
      const z = Number(panels[k].root.style.zIndex);
      assert.ok(z >= 400 && z < FT_UI_Z_INDEX.drawer && computeRectOverlapArea(kit.getPanelRects()[k], obs['vp-overlay']) === 0);
    }
    kit.bringPanelToFront('input_playtest');
    assert.equal(kit.getActivePanelKey(), 'input_playtest');
    const zInput = Number(panels.input_playtest.root.style.zIndex);
    for (const k of ['water_stepper', 'particle_physics', 'network_inspector']) assert.ok(zInput > Number(panels[k].root.style.zIndex));
    panels.input_playtest.root.style.left = '999px';
    panels.input_playtest.root.querySelector('[data-ft-frame-reset]').click();
    assert.equal(panels.input_playtest.root.style.left, `${kit.getPanelRects().input_playtest.left}px`);
    for (const t of ['studio_slate', 'celadon_mist', 'song_dunhuang']) {
      applyFtUiTheme(t, { doc: env.doc, win: env.win, persist: false, broadcast: false });
      assert.equal(env.doc.documentElement.dataset.ftTheme, t);
    }
    kit.closeAllPanels(); kit.dispose(); wm?.dispose?.();
    await Promise.resolve();
  }
  assert.equal(topbar.children.length, 0); assert.equal(env.body.children.length, 2);
  assert.equal(env.win.listenerCount(), 0); assert.equal(env.doc.listenerCount(), 0);
});

test('TC-D186-TA-03: docs/plan & 明日清单同步 v0.35.0.0 + docs:check + audit:three 0 裸 Three + 全卫生与 --release 0 B', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), 'utf8'));
  assert.match(String(manifest.version || ''), /^0\.(?:3[5-9]|[4-9]\d)\.\d+\.\d+$/);
  const checklist = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/TOMORROW_HUMAN_TEST_CHECKLIST.md'), 'utf8');
  for (const kw of ['v0.34.0.0', 'v0.35.0.0', 'FtBallisticsAndMissilePhysics', 'FtRopeAndCableSystem', 'FtDestructibleFracturePhysics', 'FtParityImageDiff', '0 px²', 'AUDIT_2027_GRAPHICS_OPTIMIZATION.md']) {
    assert.ok(checklist.includes(kw), `缺少关键词: ${kw}`);
  }
  const out = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(out.includes('PASS') && out.includes('断链: 0') && out.includes('盘符泄漏: 0'));
  const scan = scanThreeUsage({ engineRoot: ENGINE_ROOT });
  assert.deepEqual(Object.keys(scan.files).filter((r) => r.startsWith('editor/')), []);
  assert.ok(scan.totalFiles <= 12 && runThreeUsageAudit({ engineRoot: ENGINE_ROOT }).passed);

  const legacyBlue = /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa|#38bdf8/i, emoji = /[\u{1F300}-\u{1FAFF}]/u;
  const drive = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, innerTok = ['.', 'inner', 'HTML'].join('');
  for (const [rel, cap] of [['editor/FtFloatingWindowStaggerLayout.js', 140], ['editor/FtEditorV034SystemsDockKit.js', 260], ['tests/Decision186EditorStaggerAndDocsV035.test.mjs', 200]]) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(raw.split(/\r?\n/).length <= cap, `${rel} 超预算 ${cap}L`);
    assert.equal(stripJsComments(raw).includes(innerTok), false);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false);
    assert.equal(drive.test(raw), false);
    if (rel.startsWith('editor/')) { assert.equal(legacyBlue.test(raw), false); assert.equal(emoji.test(raw), false); }
  }
  assert.equal(walkFiles(path.join(ENGINE_ROOT, 'editor')).filter((fp) => fp.endsWith('.js') && stripJsComments(fs.readFileSync(fp, 'utf8')).includes(innerTok)).length, 0);
  assert.deepEqual(walkFiles(path.join(ENGINE_ROOT, 'docs')).filter((fp) => /\.(?:md|json|txt)$/i.test(fp) && LEGACY_TRADEMARK_RE.test(fs.readFileSync(fp, 'utf8'))), []);

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d186-ta-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'docs', 'plan'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d186-v035');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtFloatingWindowStaggerLayout.js'), path.join(src, 'FTEngine/editor/FtFloatingWindowStaggerLayout.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/plan/TOMORROW_HUMAN_TEST_CHECKLIST.md'), path.join(src, 'FTEngine/docs/plan/TOMORROW_HUMAN_TEST_CHECKLIST.md'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd186-ta', productName: 'FTEngine D186', appIdentifier: 'com.feitu.d186', version: '0.35.0.0', semverVersion: '0.35.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'docs')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});
