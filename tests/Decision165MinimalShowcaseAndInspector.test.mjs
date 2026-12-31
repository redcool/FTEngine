// Decision165MinimalShowcaseAndInspector.test.mjs — 决策 #165 Wave 1 专项单测（<=240L · 0 盘符 · 0 空 catch）。
// 覆盖：C1 极简满屏展示台(0顶黑带/悬浮<</>>/左侧底栏主题与宽屏偏好) + C2 FT菜单z-index>=21000置顶防父容器锁死 +
//       C3 Inspector无截断自由数值输入与UE风格↺复原默认(含DirectionalLight解除[-10,85]死锁) + C4 全库0 innerHTML/0 Emoji/--release 0 B。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  FT_UI_Z_INDEX, buildFtUiThemeCss, createFtEditorMenuRegistry, populateCanonicalFtEditorMenu,
  createFtEditorTopMenuBar, createFtInspectorPanel,
} from '../editor/index.js';
import { createFtShowcaseStageChrome } from '../examples/common/FtShowcaseStageChrome.js';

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
      title: '', textContent: '', min: '', max: '', step: '', dataset: {}, children: [], parentNode: null, ownerDocument: docRef,
      style: { cssText: '', display: '', zIndex: '', position: '' },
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
      addEventListener: (t, f) => ls.add(t, f), removeEventListener: (t, f) => ls.remove(t, f),
      trigger: (t, ex = {}) => ls.emit(t, { type: t, target: ex.target ?? node, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...ex }),
      listenerCount: () => ls.count(),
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
    document: docRef, navigator: { gpu: {} }, getComputedStyle: () => ({ position: 'static' }),
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    addEventListener: (t, f) => winLs.add(t, f), removeEventListener: (t, f) => winLs.remove(t, f),
    trigger: (t, ex = {}) => winLs.emit(t, { type: t, target: ex.target ?? body, preventDefault() {}, ...ex }), listenerCount: () => winLs.count(),
  };
  return { doc: docRef, win, body, htmlEl, store, walk };
}

test('TC-D165-01 [C1]: 极简满屏展示台 0 顶黑带 + 边缘悬浮 << / >> + 左侧底栏收纳主题/宽屏偏好/硬件FPS/重载 + 4 轮 +0/+0', () => {
  const showcaseSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/showcase.html'), 'utf8');
  assert.equal(showcaseSrc.includes('ft-slim-topbar'), false, 'showcase.html 必须彻底取消 40px 顶部黑带 ft-slim-topbar');
  assert.ok(showcaseSrc.includes('ft-edge-toggle-btn') && showcaseSrc.includes('sidebar-foot-controls'));

  const env = createMiniDom(), baseBody = env.body.children.length;
  for (let r = 0; r < 4; r += 1) {
    env.store.clear();
    const app = env.doc.createElement('div'), foot = env.doc.createElement('div');
    app.appendChild(foot); env.body.appendChild(app);
    let reloaded = 0;
    const chrome = createFtShowcaseStageChrome({ doc: env.doc, windowObj: env.win, appRoot: app, footerTarget: foot, floatingTarget: app, onReload: () => { reloaded += 1; } });
    const edgeBtn = chrome.getToggleButton();
    assert.equal(edgeBtn.dataset.ftEdgeToggle, '1'); assert.equal(edgeBtn.textContent, '<<');
    edgeBtn.trigger('click');
    assert.equal(chrome.isSidebarCollapsed(), true); assert.equal(app.classList.contains('sidebar-collapsed'), true); assert.equal(edgeBtn.textContent, '>>');

    const footNodes = env.walk(foot);
    const themeSel = footNodes.find((n) => n.dataset?.ftThemeSelect === '1'), prefChk = footNodes.find((n) => n.dataset?.ftWidescreenPref === '1');
    const hwPill = footNodes.find((n) => n.dataset?.ftHwCapsule === '1'), reloadBtn = footNodes.find((n) => n.id === 'btn-reload');
    assert.ok(themeSel && prefChk && hwPill && reloadBtn, '左侧底栏必须收纳主题、宽屏偏好、硬件胶囊与重载钮');
    prefChk.checked = true; prefChk.trigger('change'); assert.equal(chrome.getWidescreenAutoCollapse(), true);
    chrome.setActiveFeature({ id: 'vm', domainIndex: '01', badge: 'FT-VM', title: 'FT-VM' });
    chrome.updateDemoFps({ fps: 60, gpuMs: 1.2, thermalPacing: 'vsync_60' });
    assert.match(hwPill.textContent, /60 FPS/);
    reloadBtn.trigger('click'); assert.equal(reloaded, 1);
    chrome.dispose(); assert.equal(foot.children.length, 0); app.remove();
  }
  assert.equal(env.win.listenerCount(), 0); assert.equal(env.body.children.length, baseBody);
});

test('TC-D165-02 [C2]: FT 菜单 z-index >= 21000 高于 Outliner(1645)/Inspector(1650) 且低于发包模态(22500) + inline 逃逸父容器锁死', () => {
  assert.equal(FT_UI_Z_INDEX.topMenubar, 21000); assert.equal(FT_UI_Z_INDEX.topMenubarDropdown, 21100);
  assert.ok(FT_UI_Z_INDEX.topMenubar > 1650 && FT_UI_Z_INDEX.topMenubar > 1645 && FT_UI_Z_INDEX.topMenubarDropdown < 22500);
  const tokenCss = buildFtUiThemeCss(), menuBarSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'editor/FtEditorTopMenuBar.js'), 'utf8');
  assert.ok(tokenCss.includes('--z-top-menubar:21000') && tokenCss.includes('--z-top-menubar-dropdown:21100'));
  assert.ok(menuBarSrc.includes('var(--z-top-menubar,21000)') && menuBarSrc.includes('var(--z-top-menubar-dropdown,21100)'));

  const env = createMiniDom(), reg = createFtEditorMenuRegistry();
  populateCanonicalFtEditorMenu(reg, { file_save_json: () => {} });
  for (let r = 0; r < 4; r += 1) {
    const dockTop = env.doc.createElement('div'), slot = env.doc.createElement('div');
    dockTop.style.zIndex = '200'; dockTop.appendChild(slot); env.body.appendChild(dockTop);
    const bar = createFtEditorTopMenuBar({ menuRegistry: reg, container: slot, windowObject: env.win, initiallyExpanded: true });
    assert.equal(bar.getState().zIndex, 21000);
    assert.equal(slot.style.zIndex, 'var(--z-top-menubar, 21000)');
    assert.equal(dockTop.style.zIndex, 'var(--z-top-menubar, 21000)');
    bar.dispose(); assert.equal(dockTop.style.zIndex, '200'); dockTop.remove();
  }
  assert.equal(env.win.listenerCount(), 0);
});

test('TC-D165-03 [C3]: Inspector 数字框无硬截断自由输入(突破滑块上限/任意角度) + UE 风格 ↺ 一键恢复默认值', () => {
  const env = createMiniDom();
  const dirState = { id: 'sun', kind: 'directional_light', label: 'MainSun', enabled: true, position: [0, 26, -70], rotationDeg: [0, 0, 0], elevationDeg: 26, azimuthDeg: 35, intensity: 3.1, temperatureK: 5600, shadowSoftness: 1.2 };
  const lightState = { id: 0, kind: 'light', type: 'point', label: 'Point_01', position: [2, 4, -8], intensity: 8.5, radius: 20, falloff: 4 };
  const trUpdates = [];
  const insp = createFtInspectorPanel({
    container: env.body, initiallyOpen: true, onTransformChange: (_s, p) => trUpdates.push(p),
    onDirectionalLightChange: (_id, p) => Object.assign(dirState, p), onLightChange: (_id, p) => Object.assign(lightState, p),
  });
  const findNum = (k) => env.walk(insp.rootElement).find((n) => n.dataset?.ftInspNumber === k);
  const findRst = (k) => env.walk(insp.rootElement).find((n) => n.dataset?.ftInspReset === k);
  const findField = (k) => env.walk(insp.rootElement).find((n) => n.dataset?.ftInspField === k);

  // 1) DirectionalLight：解除 [-10, 85] 死锁 + 任意角/超限强度自由输入 + ↺ 复原
  insp.setSelection(dirState);
  assert.equal(Number(findField('dirLight.elevationDeg').min), -180); assert.equal(Number(findField('dirLight.elevationDeg').max), 180);
  const elevNum = findNum('dirLight.elevationDeg'), intNum = findNum('dirLight.intensity');
  assert.equal(elevNum.min === '' && elevNum.max === '' && intNum.min === '' && intNum.max === '', true);

  elevNum.value = '-120'; elevNum.trigger('input'); assert.equal(dirState.elevationDeg, -120);
  elevNum.value = '540'; elevNum.trigger('change'); assert.equal(dirState.elevationDeg, 540);
  assert.equal(findRst('dirLight.elevationDeg').classList.contains('is-modified'), true);
  findRst('dirLight.elevationDeg').trigger('click');
  assert.equal(dirState.elevationDeg, 26); assert.equal(findRst('dirLight.elevationDeg').classList.contains('is-modified'), false);

  intNum.value = '150'; intNum.trigger('input'); assert.equal(dirState.intensity, 150);
  findRst('dirLight.intensity').trigger('click'); assert.equal(dirState.intensity, 3.1);

  const rotX = env.walk(insp.rootElement).find((n) => n.dataset?.ftInspVec === 'transform.rotationDeg.0');
  const rotY = env.walk(insp.rootElement).find((n) => n.dataset?.ftInspVec === 'transform.rotationDeg.1');
  rotX.value = '540'; rotX.trigger('input'); rotY.value = '-120'; rotY.trigger('change');
  assert.deepEqual(trUpdates.at(-1).rotationDeg, [540, -120, 0]);
  findRst('transform.rotationDeg').trigger('click'); assert.deepEqual(trUpdates.at(-1).rotationDeg, [0, 0, 0]);

  // 2) PointLight：Radius=400 突破滑块上限不被截断 + ↺ 复原
  insp.setSelection(lightState);
  const radNum = findNum('light.radius'); radNum.value = '400'; radNum.trigger('input'); assert.equal(lightState.radius, 400);
  findRst('light.radius').trigger('click'); assert.equal(lightState.radius, 20);
  insp.dispose();
});

test('TC-D165-04 [C4]: 全库 TOTAL_EDITOR_INNERHTML===0 + 0 Emoji/0 盘符/行预算 + --release 0 B 物理剥离', async () => {
  const badHtml = new RegExp('\\.' + 'inner' + 'HTML\\b'), emptyCatch = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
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
    ['examples/showcase.html', 360], ['examples/common/FtShowcaseStageChrome.js', 220], ['editor/ui-core/FtUiTokens.js', 260],
    ['editor/FtEditorTopMenuBar.js', 260], ['editor/FtInspectorPanel.js', 360], ['editor/FtInspectorEntityViews.js', 320],
    ['tests/Decision165MinimalShowcaseAndInspector.test.mjs', 240],
  ];
  for (const [rel, cap] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= cap, `${rel} 超出行预算 ${cap}L`);
    assert.equal(emptyCatch.test(src), false, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在硬编码盘符`);
    if (!rel.startsWith('tests/')) {
      const nc = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
      assert.equal(badHtml.test(nc), false, `${rel} 严禁动态 innerHTML`);
      assert.equal(emojiRe.test(nc), false, `${rel} 严禁 Emoji 图标`);
    }
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d165-strip-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor', 'ui-core'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d165-release');\n");
    for (const rel of ['FtEditorTopMenuBar.js', 'FtInspectorPanel.js', 'FtInspectorEntityViews.js', 'ui-core/FtUiTokens.js']) fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', rel), path.join(src, 'FTEngine', 'editor', rel));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd165-strip', productName: 'FTEngine D165', appIdentifier: 'com.feitu.d165', version: '0.18.1.0', semverVersion: '0.18.1', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});
