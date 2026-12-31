// Decision153Phase1SongDunhuangQaE2E.test.mjs — 决策 #153 Wave 3 FTEditor 3.0 Phase 1 宋韵敦煌多主题红军终验 E2E（<=360L · 0 盘符 · 0 空 catch · 0 innerHTML）。
// 必须接入 FTEngine/tests/_shared/FtTestCdpHelper.mjs 防挂死底座！
// 覆盖：1) Wave 1+2 行预算/卫生红线/showcase 断桶修死链 + 3 张 1440×810 高清实拍留档核查；
//       2) PM_Ops 白盒靶点：静态 data-ft-theme="song_dunhuang" 下刷新页面严格优先恢复 localStorage 持久化主题 + 跨 iframe 实时同步 + 4 轮 +0/+0；
//       3) 隔离无锁 Chromium 真机全栈验真：v0920/v1000/v1100/showcase.html 宋韵敦煌默认、切主题真 Page.reload() 持久化、FtLoadingFlow 恢复卡、editorLocked 防误删与双视口 0 px² 重叠。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  FT_UI_THEME_STORAGE_KEY, FT_UI_THEME_MSG_TYPE,
  getActiveFtUiTheme, bindFtUiThemeSync, createFtThemeSelector,
  createFtLoadingFlowOverlay, createFtEditorDockShell, createFtUnifiedHierarchyPanel,
} from '../editor/index.js';
import { createFtLoadingFlowChannel } from '../foundation/loading/index.js';
import { createFtSceneGraphWorld, createFtComponentRegistry, createFtSceneTransactionBus, FT_TRANSACTION_OPS } from '../foundation/scene-graph/index.js';
import {
  SafeCdpClient, safeCloseBrowserAndServer, findFreePort, findIsolatedBrowserExe, waitHttpOk, waitForCdpPageWsUrl, waitMs,
} from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function waitUntil(cdp, expr, maxMs = 40000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) { if (await cdp.eval(expr)) return true; await waitMs(100); }
  return false;
}

function createFreshReloadDom(savedThemeId) {
  const ls = new Map();
  let docRef = null;
  const mkEl = (tag) => {
    const cls = new Set(), elLs = new Map(), attrs = {};
    return {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', title: '', textContent: '', disabled: false,
      dataset: {}, children: [], parentNode: null, ownerDocument: docRef,
      style: { set cssText(v) { this._r = v; }, get cssText() { return this._r || ''; } },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
      classList: { add: (...cs) => cs.forEach((c) => c && cls.add(c)), remove: (...cs) => cs.forEach((c) => cls.delete(c)), toggle: (c, f) => { if (f === undefined ? !cls.has(c) : Boolean(f)) cls.add(c); else cls.delete(c); }, contains: (c) => cls.has(c) },
      setAttribute: (k, v) => { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null,
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      insertBefore(c, r) { if (!c) return c; c.remove?.(); c.parentNode = this; const i = this.children.indexOf(r); if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); return c; },
      append(...ns) { for (const n of ns) if (n) this.appendChild(n); },
      replaceChildren(...ns) { this.children.length = 0; for (const n of ns) if (n) this.appendChild(n); },
      remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; } },
      addEventListener: (t, f) => { if (!elLs.has(t)) elLs.set(t, new Set()); elLs.get(t).add(f); },
      removeEventListener: (t, f) => elLs.get(t)?.delete(f),
      trigger: (t, ev = {}) => { for (const f of [...(elLs.get(t) || [])]) f({ type: t, target: null, preventDefault() {}, stopPropagation() {}, ...ev }); },
    };
  };
  const htmlEl = mkEl('html'), head = mkEl('head'), body = mkEl('body');
  htmlEl.dataset.ftTheme = 'song_dunhuang'; // 模拟 showcase.html 静态默认属性！
  const store = new Map();
  if (savedThemeId) store.set(FT_UI_THEME_STORAGE_KEY, savedThemeId);
  docRef = {
    documentElement: htmlEl, head, body,
    createElement: (t) => { const e = mkEl(t); e.ownerDocument = docRef; return e; },
    createElementNS: (_n, t) => { const e = mkEl(t); e.ownerDocument = docRef; return e; },
    getElementById: (id) => [...head.children, ...body.children].find((n) => n.id === id) || null,
    querySelectorAll: () => [],
  };
  htmlEl.ownerDocument = docRef; head.ownerDocument = docRef; body.ownerDocument = docRef;
  const win = {
    document: docRef, innerWidth: 1440, innerHeight: 810,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    addEventListener: (t, f) => { if (!ls.has(t)) ls.set(t, new Set()); ls.get(t).add(f); },
    removeEventListener: (t, f) => ls.get(t)?.delete(f),
    trigger: (t, ev = {}) => { for (const f of [...(ls.get(t) || [])]) f(ev); },
    listenerCount: () => [...ls.values()].reduce((a, s) => a + s.size, 0),
  };
  return { doc: docRef, win, htmlEl, body, store };
}

test('D153-QA-01: Wave 1+2 行预算/卫生红线/showcase断桶修死链 + 3 张 1440×810 高清实拍留档核查', () => {
  const budgets = [
    ['foundation/loading/FtLoadingFlowChannel.js', 180], ['foundation/config-system/FtConfigPresetPatcher.js', 200],
    ['editor/ui-core/FtUiTokens.js', 260], ['editor/ui-core/FtIconRegistry.js', 150],
    ['editor/ui-core/FtLoadingFlowOverlay.js', 260], ['editor/shell/FtEditorDockShell.js', 240],
    ['editor/panels/FtUnifiedHierarchyPanel.js', 320], ['editor/EditorContextMenu.js', 140],
    ['examples/showcase.html', 360], ['examples/v1100-data-driven-gameobject-editor-demo.html', 420],
    ['tests/Decision153Phase1SongDunhuangQaE2E.test.mjs', 360],
  ];
  const badHtmlProp = new RegExp('\\.' + 'inner' + 'HTML\\b');
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= cap, `${rel} 超出行预算 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 严禁空 catch`);
    assert.equal(/(?:^|[^A-Za-z0-9_])[A-Za-z]:\\/.test(src) || /file:\/\/\/[A-Za-z]:\//.test(src), false, `${rel} 严禁硬编码盘符`);
    const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(badHtmlProp.test(noComments), false, `${rel} 严禁动态 innerHTML`);
  }
  const sc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'showcase.html'), 'utf8');
  assert.equal(sc.includes('../editor/index.js'), false);
  assert.equal(sc.includes('build-deploy-and-remote-debugger'), false);
  assert.equal(sc.includes('build-deploy-remote-debugger'), true);

  const verifyDir = path.join(ENGINE_ROOT, 'tmp', 'd153-phase1-song-dunhuang-verify');
  for (const png of [
    '01_v0920_song_dunhuang_default_and_dropdown.png',
    '02_v1100_unified_hierarchy_dock_and_slate_switch.png',
    '03_showcase_song_dunhuang_theme_and_loadingflow.png',
  ]) {
    const full = path.join(verifyDir, png);
    assert.ok(fs.existsSync(full), `缺少高清留档图: ${png}`);
    const b = fs.readFileSync(full);
    assert.equal(b.readUInt32BE(0), 0x89504e47);
    assert.ok(b.readUInt32BE(16) >= 1440 && b.readUInt32BE(20) >= 810, `${png} 分辨率不足 1440×810`);
  }
});

test('D153-QA-02: PM_Ops 白盒靶点 — 静态 data-ft-theme="song_dunhuang" 刷新恢复 localStorage + 跨 iframe 同步 + 4 轮 +0/+0', () => {
  // 1) 模拟刷新带有静态 data-ft-theme="song_dunhuang" 的页面，localStorage 已存 studio_slate -> 必须恢复 studio_slate！
  const envReload = createFreshReloadDom('studio_slate');
  assert.equal(getActiveFtUiTheme(envReload.win, envReload.doc).id, 'studio_slate', '首次读取必须优先 localStorage 而非静态 HTML 默认属性');
  const sync = bindFtUiThemeSync({ doc: envReload.doc, win: envReload.win });
  assert.equal(envReload.htmlEl.dataset.ftTheme, 'studio_slate');

  // 2) 运行期跨 iframe postMessage 同步为 celadon_mist -> 必须即时覆盖当前 doc
  envReload.win.trigger('message', { data: { type: FT_UI_THEME_MSG_TYPE, themeId: 'celadon_mist' } });
  assert.equal(envReload.htmlEl.dataset.ftTheme, 'celadon_mist');
  assert.equal(getActiveFtUiTheme(envReload.win, envReload.doc).id, 'celadon_mist');
  sync.dispose();

  // 3) 4 轮挂载/销毁 ThemeSelector + LoadingFlowOverlay + DockShell + UnifiedHierarchy 严格 +0/+0
  const env = createFreshReloadDom(null);
  for (let r = 0; r < 4; r += 1) {
    const sel = createFtThemeSelector({ doc: env.doc, win: env.win, container: env.body, compact: true });
    const ch = createFtLoadingFlowChannel({ flowId: `qa_${r}` });
    const ov = createFtLoadingFlowOverlay({ channel: ch, container: env.body, doc: env.doc, windowObj: env.win });
    const shell = createFtEditorDockShell({ container: env.body, doc: env.doc, windowObj: env.win });
    const world = createFtSceneGraphWorld({ worldName: `Q_${r}` });
    const bus = createFtSceneTransactionBus({ world, registry: createFtComponentRegistry() });
    const go = world.createGameObject({ id: 'obj_1', name: 'Statue', editorLocked: true });
    const hier = createFtUnifiedHierarchyPanel({ container: shell.slots.left, doc: env.doc, world, bus });
    assert.equal(go.editorLocked, true);
    assert.equal(bus.execute({ op: FT_TRANSACTION_OPS.DESTROY, id: 'obj_1' }).code, 'OBJECT_LOCKED');
    hier.dispose(); world.dispose(); shell.dispose(); ov.dispose(); ch.dispose(); sel.dispose();
  }
  assert.equal(env.win.listenerCount(), 0);
  assert.equal(env.body.children.length, 0);
});

test('D153-QA-03: 隔离无锁 Chromium 真机全栈验真（宋韵敦煌默认 + 四页下拉切换真 reload 持久化 + 跨 iframe 同步 + 锁定防误删 + 双视口 0 px² 重叠）', { timeout: 150000 }, async (t) => {
  const chromeBin = findIsolatedBrowserExe();
  if (!chromeBin) { t.skip('未检测到 Chrome/Edge'); return; }
  const devPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d153-e2e-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let browserProc = null, cdp = null;

  try {
    const baseUrl = `http://127.0.0.1:${devPort}`;
    await waitHttpOk(`${baseUrl}/examples/showcase.html`);
    browserProc = spawn(chromeBin, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1440,810', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--disable-frame-rate-limit', '--disable-gpu-vsync', '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: 'ignore' });

    const wsUrl = await waitForCdpPageWsUrl(cdpPort, 20000);
    cdp = new SafeCdpClient(wsUrl); await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });

    // 1. v0920 默认 song_dunhuang + FtLoadingFlow 恢复卡 + 切 studio_slate 真 reload 持久化
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    assert.equal(await waitUntil(cdp, `Boolean(window.__FT_V0920_UX__ && window.__FT_V0920_UX__.loadingChannel.getSnapshot().stage === 4)`, 45000), true);
    const v0920Ok = await cdp.eval(`(() => {
      const ux = window.__FT_V0920_UX__;
      ux.loadingChannel.fail({ code: 'SIM', message: 'test', fallbackReady: true, actions: ['retry', 'no-commercial', 'webgl2'] });
      const rec = document.querySelectorAll('[data-ft-recovery-action]').length;
      ux.loadingChannel.complete('ok');
      const defTheme = document.documentElement.dataset.ftTheme;
      const s = document.querySelector('[data-ft-theme-select="1"]');
      if (s) { s.value = 'studio_slate'; s.dispatchEvent(new Event('change', { bubbles: true })); }
      else { window.__FT_REAL_NANITE_API__?.editorMenuRegistry?.triggerItem?.('view_theme_studio_slate'); }
      return { defTheme, rec, accent: getComputedStyle(document.documentElement).getPropertyValue('--ft-accent').trim() };
    })()`);
    assert.equal(v0920Ok.defTheme, 'song_dunhuang');
    assert.equal(v0920Ok.rec, 3);
    await cdp.eval(`window.__BEFORE_RELOAD__ = 1;`);
    await cdp.send('Page.reload', { ignoreCache: false });
    assert.equal(await waitUntil(cdp, `Boolean(!window.__BEFORE_RELOAD__ && window.__FT_V0920_UX__ && window.__FT_V0920_UX__.loadingChannel.getSnapshot().stage === 4)`, 45000), true);
    assert.equal(await cdp.eval(`document.documentElement.dataset.ftTheme`), 'studio_slate');
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);

    // 2. v1000 继承 studio_slate -> 切 celadon_mist 真 reload 持久化
    cdp.resetErrors();
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1000-unified-4track-webgpu-hybrid-demo.html` });
    assert.equal(await waitUntil(cdp, `Boolean(window.__FT_HYBRID_BENCH__ && document.querySelector('[data-ft-theme-select="1"]'))`, 35000), true);
    assert.equal(await cdp.eval(`document.documentElement.dataset.ftTheme`), 'studio_slate');
    await cdp.eval(`(() => { const s = document.querySelector('[data-ft-theme-select="1"]'); s.value = 'celadon_mist'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await cdp.send('Page.reload', { ignoreCache: false });
    assert.equal(await waitUntil(cdp, `Boolean(window.__FT_HYBRID_BENCH__ && document.querySelector('[data-ft-theme-select="1"]'))`, 35000), true);
    assert.equal(await cdp.eval(`document.documentElement.dataset.ftTheme`), 'celadon_mist');
    assert.deepEqual([...cdp.consoleErrors, ...cdp.pageErrors, ...cdp.httpErrors], []);

    // 3. v1100 切 studio_slate 真 reload + 行内锁防误删 OBJECT_LOCKED
    cdp.resetErrors();
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1100-data-driven-gameobject-editor-demo.html` });
    assert.equal(await waitUntil(cdp, `Boolean(window.__FT_V1100_API__ && document.querySelector('[data-ft-hier-lock]'))`, 30000), true);
    const lockOk = await cdp.eval(`(() => {
      const api = window.__FT_V1100_API__, btn = document.querySelector('[data-ft-hier-lock]');
      const id = btn.dataset.ftHierLock; btn.click();
      const go = api.world.findById(id), del = api.bus.execute({ op: 'destroy', id }, { source: 'human' });
      return { locked: Boolean(go?.editorLocked), code: del.code, exists: Boolean(api.world.findById(id)) };
    })()`);
    assert.equal(lockOk.locked && lockOk.code === 'OBJECT_LOCKED' && lockOk.exists, true);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.pageErrors, ...cdp.httpErrors], []);

    // 4. showcase.html 默认 song_dunhuang -> 切 studio_slate 跨 iframe 同步 -> 真 reload 双方保持 studio_slate + 双视口 0 px² 重叠
    cdp.resetErrors();
    await cdp.eval(`localStorage.removeItem('ft.editor.theme');`);
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/showcase.html?feature=real-nanite-scans-lucy-valley` });
    assert.equal(await waitUntil(cdp, `(() => { const f = document.getElementById('demo-frame'); try { return Boolean(f?.contentWindow?.__FT_V0920_UX__ && f.contentWindow.__FT_V0920_UX__.loadingChannel.getSnapshot().stage === 4); } catch (e) { void e; return false; } })()`, 45000), true);
    assert.equal(await cdp.eval(`document.documentElement.dataset.ftTheme === 'song_dunhuang' && document.getElementById('demo-frame').contentDocument.documentElement.dataset.ftTheme === 'song_dunhuang'`), true);

    await cdp.eval(`(() => { const s = document.querySelector('[data-ft-theme-select="1"]'); s.value = 'studio_slate'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitMs(150);
    assert.equal(await cdp.eval(`document.getElementById('demo-frame').contentDocument.documentElement.dataset.ftTheme`), 'studio_slate');

    await cdp.eval(`window.__BEFORE_RELOAD__ = 1;`);
    await cdp.send('Page.reload', { ignoreCache: false });
    assert.equal(await waitUntil(cdp, `(() => { const f = document.getElementById('demo-frame'); try { return !window.__BEFORE_RELOAD__ && Boolean(document.querySelector('[data-ft-theme-select="1"]') && f?.contentWindow?.__FT_V0920_UX__ && f.contentWindow.__FT_V0920_UX__.loadingChannel.getSnapshot().stage === 4); } catch (e) { void e; return false; } })()`, 45000), true);
    await waitMs(200);
    const scReload = await cdp.eval(`({ p: document.documentElement.dataset.ftTheme, s: document.querySelector('[data-ft-theme-select="1"]')?.value, f: document.getElementById('demo-frame').contentDocument.documentElement.dataset.ftTheme })`);
    assert.deepEqual(scReload, { p: 'studio_slate', s: 'studio_slate', f: 'studio_slate' });

    for (const [w, h] of [[1440, 810], [1280, 720]]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
      await waitMs(150);
      const ov = await cdp.eval(`(() => {
        const tb = document.querySelector('[data-ft-showcase-slim-topbar="1"], .ft-slim-topbar');
        const sel = document.querySelector('[data-ft-theme-selector="1"]')?.getBoundingClientRect();
        const cap = document.querySelector('[data-ft-hw-capsule="1"]')?.getBoundingClientRect();
        const fd = document.getElementById('demo-frame').contentDocument;
        const hb = fd.querySelector('[data-ft-showcase-help-btn="1"]')?.getBoundingClientRect();
        const bar = fd.querySelector('[data-ft-showcase-control-bar="1"], .ft-showcase-control-bar')?.getBoundingClientRect();
        const area = (a, b) => (!a || !b) ? 0 : Math.round(Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)));
        return { topH: tb ? Math.round(tb.getBoundingClientRect().height) : 0, ov1: area(sel, cap), ov2: area(hb, bar) };
      })()`);
      assert.equal(ov.topH === 0 && ov.ov1 === 0 && ov.ov2 === 0, true, `${w}x${h} 重叠异常: ${JSON.stringify(ov)}`);
    }
    assert.deepEqual([...cdp.consoleErrors, ...cdp.pageErrors, ...cdp.httpErrors], []);
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc: browserProc, devServerProc: devProc, userDataDir: profileDir });
  }
});
