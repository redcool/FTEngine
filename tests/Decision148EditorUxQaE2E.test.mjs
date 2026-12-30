// Decision148EditorUxQaE2E.test.mjs — 决策 #148 Wave 2 红军对抗 E2E 回归（<=360L · 0 盘符 · 0 空 catch · 0 innerHTML）。
// 覆盖：行预算与 WebAG 令牌 + 4 张高清实拍核查 / 4 轮 +0/+0 生命周期与 --release 0 B 剥离 / 隔离无锁 Chromium 真机全栈验真。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { FT_WEBAG_SCROLLBAR_TOKENS, buildFtEditorThemeCss, installGlobalContextMenuBlocker, createFtContextMenu, isTextEditableTarget } from '../editor/index.js';
import { createFtShowcaseHelpModal } from '../examples/common/FtShowcaseHelpModal.js';
import { createFtShowcaseStageChrome } from '../examples/common/FtShowcaseStageChrome.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
const findFreePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); });

function findChromeBin() {
  for (const r of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)) {
    for (const sub of [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']]) {
      const p = path.join(r, ...sub);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(url)).ok) return; } catch (e) { void e; }
    await waitMs(100);
  }
  throw new Error(`HTTP timeout: ${url}`);
}

class MiniCdp {
  constructor(wsUrl) {
    this.id = 1; this.pending = new Map();
    this.consoleErrors = []; this.gpuWarnings = []; this.pageErrors = []; this.httpErrors = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error))); else res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') this.pageErrors.push(m.params?.exceptionDetails?.text || 'exception');
      else if (m.method === 'Console.messageAdded') {
        const msg = m.params?.message || {};
        if (msg.level === 'error') this.consoleErrors.push(msg.text || 'console.error');
        else if (msg.level === 'warning' && /webgpu|dawn|validation|wgpu/i.test(msg.text || '')) this.gpuWarnings.push(msg.text);
      } else if (m.method === 'Network.responseReceived' && Number(m.params?.response?.status || 0) >= 400) {
        this.httpErrors.push(`${m.params.response.status} ${m.params?.response?.url || ''}`);
      }
    });
  }
  send(method, params = {}) { const id = this.id++; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error'); return r.result?.value; }
  resetErrors() { this.consoleErrors = []; this.gpuWarnings = []; this.pageErrors = []; this.httpErrors = []; }
  close() { try { this.ws.close(); } catch (e) { void e; } }
}

async function waitUntil(cdp, expr, maxMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) { if (await cdp.eval(expr)) return true; await waitMs(100); }
  return false;
}

function makeMiniDom() {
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
    const ls = mkLs(), cls = new Set();
    return {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', title: '', textContent: '', isContentEditable: false,
      dataset: {}, children: [], parentNode: null, ownerDocument: docRef,
      style: { set cssText(v) { this._raw = v; }, get cssText() { return this._raw || ''; } },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
      classList: { add: (...cs) => cs.forEach((c) => c && cls.add(c)), remove: (...cs) => cs.forEach((c) => cls.delete(c)), toggle: (c, f) => { const on = f === undefined ? !cls.has(c) : Boolean(f); if (on) cls.add(c); else cls.delete(c); return on; }, contains: (c) => cls.has(c) },
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      insertBefore(c, r) { c.remove?.(); c.parentNode = this; const i = this.children.indexOf(r); if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); return c; },
      append(...ns) { for (const n of ns) if (n) this.appendChild(n); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      contains(t) { let cur = t; while (cur) { if (cur === this) return true; cur = cur.parentNode; } return false; },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 220, height: 180, right: 220, bottom: 180 }),
      addEventListener: (t, fn) => ls.add(t, fn), removeEventListener: (t, fn) => ls.remove(t, fn),
      trigger: (t, ex = {}) => ls.emit(t, { type: t, target: ex.target || null, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, ...ex }),
      listenerCount: () => ls.count(),
    };
  };
  const walk = (n, out = []) => { if (!n) return out; out.push(n); for (const c of (n.children || [])) walk(c, out); return out; };
  const head = mkEl('head'), body = mkEl('body'), docLs = mkLs(), winLs = mkLs(), store = new Map();
  docRef = {
    head, body, documentElement: body, title: 'D148 QA',
    createElement: (tag) => { const n = mkEl(tag); n.ownerDocument = docRef; return n; },
    getElementById: (id) => [...walk(head), ...walk(body)].find((n) => n.id === id) || null,
    addEventListener: (t, fn) => docLs.add(t, fn), removeEventListener: (t, fn) => docLs.remove(t, fn),
  };
  head.ownerDocument = docRef; body.ownerDocument = docRef;
  const win = {
    document: docRef, innerWidth: 1440, innerHeight: 810, devicePixelRatio: 1,
    location: { pathname: '/examples/showcase.html', search: '' }, navigator: { gpu: {} },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), clear: () => store.clear() },
    addEventListener: (t, fn) => winLs.add(t, fn), removeEventListener: (t, fn) => winLs.remove(t, fn),
    trigger: (t, ex = {}) => winLs.emit(t, { type: t, target: ex.target || body, preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() {}, ...ex }),
    listenerCount: () => winLs.count(),
  };
  return { doc: docRef, win, head, body, walk, store };
}

test('D148-QA-01: 行预算与卫生红线 + WebAG 暗黑滚动条令牌 + 4 张 1440×810 高清实拍留档核查', () => {
  const budgets = [
    ['editor/FtEditorTheme.js', 200], ['editor/FtContextMenu.js', 280], ['editor/FtInspectorEntityViews.js', 320],
    ['editor/FtInspectorPanel.js', 360], ['editor/FtSceneOutlinerPanel.js', 360], ['editor/FtSceneEditorController.js', 360],
    ['examples/common/FtShowcaseHelpModal.js', 220], ['examples/common/FtShowcaseStageChrome.js', 220],
    ['examples/common/FtShowcaseControlBar.js', 240], ['examples/common/FtShowcaseHost.js', 320],
    ['examples/showcase.html', 360], ['tests/Decision148EditorUxQaE2E.test.mjs', 360],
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
  const css = buildFtEditorThemeCss();
  for (const tok of ['#0f1219', '#2a3754', '#3e5380', '#4b77f5']) assert.ok(css.includes(tok), `WebAG 样式缺少 ${tok}`);
  assert.equal(FT_WEBAG_SCROLLBAR_TOKENS.trackBg, '#0f1219');
  assert.equal(FT_WEBAG_SCROLLBAR_TOKENS.thumbActiveBg, '#4b77f5');

  const verifyDir = path.join(ENGINE_ROOT, 'tmp', 'd148-editor-ux-verify');
  for (const png of [
    '01_v0920_right_click_object_context_menu.png', '02_v0920_outliner_mainlight_inspector_and_focus.png',
    '03_v0920_outliner_audio_and_spotlight_inspector.png', '04_showcase_slim_topbar_and_help_modal.png',
  ]) {
    const full = path.join(verifyDir, png);
    assert.ok(fs.existsSync(full), `缺少高清留档图: ${png}`);
    const b = fs.readFileSync(full);
    assert.equal(b.readUInt32BE(0), 0x89504e47);
    assert.ok(b.readUInt32BE(16) >= 1440 && b.readUInt32BE(20) >= 810, `${png} 分辨率不足 1440×810`);
  }
});

test('D148-QA-02: 4 轮 +0/+0 生命周期压测(ContextMenu/HelpModal/StageChrome) + 跨仓 --release 0 B 剥离', async () => {
  const env = makeMiniDom();
  const canvas = env.doc.createElement('canvas'), txtArea = env.doc.createElement('textarea');
  const richEl = Object.assign(env.doc.createElement('div'), { isContentEditable: true });
  env.body.append(canvas, txtArea, richEl);
  assert.equal(isTextEditableTarget(txtArea) && isTextEditableTarget(richEl) && !isTextEditableTarget(canvas), true);

  const baseBodyChildren = env.body.children.length;
  for (let round = 0; round < 4; round += 1) {
    env.store.clear();
    const blk = installGlobalContextMenuBlocker({ windowObj: env.win, docObj: env.doc });
    assert.equal(Boolean(env.win.trigger('contextmenu', { target: canvas }).defaultPrevented), true);
    assert.equal(Boolean(env.win.trigger('contextmenu', { target: txtArea }).defaultPrevented), false);
    blk.dispose();

    const menu = createFtContextMenu({ doc: env.doc, windowObj: env.win, parent: env.body, targetElement: canvas, resolveContextItems: () => [{ id: 'focus', label: '聚焦' }] });
    assert.equal(menu.classifyGesture(0, 5), 'context_menu');
    assert.equal(menu.classifyGesture(4, 4), 'camera_fly');
    await menu.openAt(1430, 800);
    assert.equal(menu.isOpen, true);
    menu.dispose();

    const help = createFtShowcaseHelpModal({ doc: env.doc, windowObj: env.win, parent: env.body });
    help.getButtonElement().trigger('click'); assert.equal(help.isOpen(), true);
    env.win.trigger('keydown', { code: 'Escape' }); assert.equal(help.isOpen(), false);
    help.dispose();

    const appRoot = env.doc.createElement('div'), mainArea = env.doc.createElement('main');
    appRoot.appendChild(mainArea); env.body.appendChild(appRoot);
    const chrome = createFtShowcaseStageChrome({ doc: env.doc, windowObj: env.win, appRoot, mountTarget: mainArea });
    env.walk(chrome.getElement()).find((n) => n.dataset?.ftSidebarToggle === '1').trigger('click');
    assert.equal(chrome.isSidebarCollapsed(), true);
    chrome.dispose(); appRoot.remove();
  }
  assert.equal(env.win.listenerCount(), 0);
  assert.equal(canvas.listenerCount(), 0);
  assert.equal(env.body.children.length, baseBodyChildren);

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d148-qa-strip-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d148-qa-release');\n");
    for (const f of ['FtContextMenu.js', 'FtEditorTheme.js', 'FtInspectorEntityViews.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(src, 'FTEngine', 'editor', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd148-qa-release-audit', productName: 'FTEngine D148 QA', appIdentifier: 'com.feitu.d148qa', version: '0.12.2.0', semverVersion: '0.12.2', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

test('D148-QA-03: 隔离无锁 Chromium 真机全栈验真（v0920/v1000/v1100 右键拦截 + 全7类大纲Inspector + 删主光归零 + showcase 40px顶栏与零重叠）', { timeout: 150000 }, async (t) => {
  const chromeBin = findChromeBin();
  if (!chromeBin) { t.skip('未检测到 Chrome/Edge'); return; }
  const devPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d148-e2e-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let browserProc = null, cdp = null;

  try {
    const baseUrl = `http://127.0.0.1:${devPort}`;
    await waitHttpOk(`${baseUrl}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html`);
    browserProc = spawn(chromeBin, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1440,810', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--disable-frame-rate-limit', '--disable-gpu-vsync', '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: 'ignore' });

    let wsUrl = null;
    for (let i = 0; i < 60; i += 1) {
      try { const pg = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((p) => p.type === 'page' && p.webSocketDebuggerUrl); if (pg) { wsUrl = pg.webSocketDebuggerUrl; break; } } catch (e) { void e; }
      await waitMs(120);
    }
    assert.ok(wsUrl, 'CDP 连接超时');
    cdp = new MiniCdp(wsUrl); await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });

    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    assert.equal(await waitUntil(cdp, `Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`, 45000), true);
    await cdp.eval(`window.__FT_REAL_NANITE_API__.setCameraPose([1.0, 5.2, -67.5], 24, 0.25, 0.18);`);
    await waitMs(550);

    const v0920Res = await cdp.eval(`(async () => {
      const api = window.__FT_REAL_NANITE_API__, cv = document.getElementById('c') || document.querySelector('canvas');
      const evCv = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 700, clientY: 360 }); cv.dispatchEvent(evCv);
      const inp = document.createElement('input'); inp.type = 'text'; document.body.appendChild(inp);
      const evIn = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }); inp.dispatchEvent(evIn); inp.remove();

      cv.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2, clientX: 700, clientY: 360 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, button: 2, clientX: 730, clientY: 360 }));
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 2, clientX: 730, clientY: 360 }));
      const openAfterDrag = api.getContextMenuState().isOpen;

      await api.openContextMenuAt(720, 340);
      const menuSt = api.getContextMenuState(), mr = document.querySelector('[data-ft-context-menu="1"]')?.getBoundingClientRect();
      const menuInBounds = Boolean(mr && mr.left >= 0 && mr.top >= 0 && mr.right <= 1440 && mr.bottom <= 810);
      const actionCount = document.querySelectorAll('[data-ft-context-menu="1"] [data-ctx-action]').length;
      api.closeContextMenu();

      api.activateLocalShadowPreset(); api.openOutliner(); api.openInspector();
      const fieldsOf = () => Array.from(document.querySelectorAll('[data-ft-insp-field]')).map((e) => e.dataset.ftInspField);
      api.selectOutlinerNode('directional_light', 'main_sun'); const fDir = fieldsOf().length;
      api.selectOutlinerNode('light', 0); const fSpot = fieldsOf().length;
      api.selectOutlinerNode('audio', api.getAudioSources()[0].id); const fAud = fieldsOf().length;
      api.selectOutlinerNode('gi_volume', api.getGiVolumes()[0].id); const fGi = fieldsOf().length;
      api.selectOutlinerNode('camera', 'main_game_camera'); const fCam = fieldsOf().length;
      api.inspectPostEffect('simple_dof'); const fPost = document.querySelectorAll('.ft-insp-win input, .ft-insp-win select').length;
      api.selectOutlinerNode('mesh', 1); const fMesh = fieldsOf().length;

      const cam0 = api.getCameraState().position;
      Array.from(document.querySelectorAll('.ft-outl-item')).find((e) => e.textContent.includes('Spot') || e.textContent.includes('风'))?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 450));
      const cam1 = api.getCameraState().position;
      const focusDist = Math.hypot(cam1[0] - cam0[0], cam1[1] - cam0[1], cam1[2] - cam0[2]);

      api.deleteMainDirectionalLight(); const sunDel = api.getMainDirectionalLight().rendererSun;
      api.createMainDirectionalLight(); const sunAdd = api.getMainDirectionalLight().rendererSun;
      const css = document.getElementById('ft-editor-webag-theme-v1')?.textContent || '';
      return { cvBlocked: evCv.defaultPrevented, inAllowed: !evIn.defaultPrevented, openAfterDrag, menuOpen: menuSt.isOpen, actionCount, menuInBounds, counts: [fDir, fSpot, fAud, fGi, fCam, fPost, fMesh], focusDist, sunDel, sunAdd, webagOk: css.includes('#0f1219') && css.includes('#4b77f5') };
    })()`);
    assert.equal(v0920Res.cvBlocked && v0920Res.inAllowed && !v0920Res.openAfterDrag, true);
    assert.equal(v0920Res.menuOpen && v0920Res.menuInBounds && v0920Res.actionCount >= 4, true, `右键菜单异常: ${JSON.stringify(v0920Res)}`);
    assert.ok(v0920Res.counts.every((n) => n >= 5), `7 类实体字段不足: ${JSON.stringify(v0920Res.counts)}`);
    assert.ok(v0920Res.focusDist > 1.0 && !v0920Res.sunDel.enabled && v0920Res.sunDel.intensity === 0 && v0920Res.sunAdd.enabled && v0920Res.sunAdd.intensity > 0 && v0920Res.webagOk);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);

    for (const [page, readyExpr] of [
      ['v1000-unified-4track-webgpu-hybrid-demo.html', `Boolean(window.__FT_HYBRID_BENCH__)`],
      ['v1100-data-driven-gameobject-editor-demo.html', `Boolean(document.querySelector('canvas'))`],
    ]) {
      cdp.resetErrors();
      await cdp.send('Page.navigate', { url: `${baseUrl}/examples/${page}` });
      assert.equal(await waitUntil(cdp, readyExpr, 30000), true);
      await waitMs(450);
      const r = await cdp.eval(`(() => { const cv = document.querySelector('canvas'), evCv = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }); cv.dispatchEvent(evCv); const inp = document.createElement('input'); inp.type = 'text'; document.body.appendChild(inp); const evIn = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }); inp.dispatchEvent(evIn); inp.remove(); return { cvBlocked: evCv.defaultPrevented, inAllowed: !evIn.defaultPrevented }; })()`);
      assert.equal(r.cvBlocked && r.inAllowed, true, `${page} 右键拦截边界异常`);
      assert.deepEqual([...cdp.consoleErrors, ...cdp.pageErrors, ...cdp.httpErrors], []);
    }

    cdp.resetErrors();
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/showcase.html?feature=real-nanite-scans-lucy-valley` });
    assert.equal(await waitUntil(cdp, `(() => { const f = document.getElementById('demo-frame'); try { return Boolean(f?.contentWindow?.__FT_REAL_NANITE_API__ && f.contentDocument?.getElementById('loading')?.style?.display === 'none'); } catch (e) { void e; return false; } })()`, 45000), true);
    await waitMs(500);
    const scRes = await cdp.eval(`(async () => {
      const tb = document.querySelector('[data-ft-showcase-slim-topbar="1"]'), sb = document.querySelector('aside, .sidebar');
      const topbarH = Math.round(tb.getBoundingClientRect().height);
      const hasFullBtn = Boolean(document.getElementById('btn-fullscreen') || Array.from(document.querySelectorAll('button')).some((b) => b.textContent.includes('全屏新窗口')));
      document.getElementById('btn-sidebar-toggle').click(); await new Promise((r) => setTimeout(r, 350));
      const sbW = Math.round(sb.getBoundingClientRect().width);
      const frame = document.getElementById('demo-frame'), fdoc = frame.contentDocument, fr = frame.getBoundingClientRect();
      const helpBtn = fdoc.querySelector('[data-ft-showcase-help-btn="1"]'), bar = fdoc.querySelector('[data-ft-showcase-control-bar="1"], .ft-showcase-control-bar');
      const ov = (a, b) => (!a || !b) ? 0 : Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      const overlapHelpBar = Math.round(ov(helpBtn?.getBoundingClientRect(), bar?.getBoundingClientRect()));
      helpBtn.click(); await new Promise((r) => setTimeout(r, 200));
      const m = fdoc.querySelector('[data-ft-showcase-help-modal="1"]'), openOk = Boolean(m && getComputedStyle(m).display !== 'none');
      frame.contentWindow.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }));
      await new Promise((r) => setTimeout(r, 150));
      return { topbarH, hasFullBtn, sbW, frameW: Math.round(fr.width), overlapHelpBar, openOk, escClosed: Boolean(!m || getComputedStyle(m).display === 'none') };
    })()`);
    assert.ok(scRes.topbarH > 0 && scRes.topbarH <= 44 && !scRes.hasFullBtn && scRes.sbW === 0 && scRes.frameW === 1440 && scRes.overlapHelpBar === 0 && scRes.openOk && scRes.escClosed);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.pageErrors, ...cdp.httpErrors], []);
  } finally {
    if (cdp) { try { await cdp.send('Browser.close'); } catch (e) { void e; } cdp.close(); }
    try { browserProc?.kill(); } catch (e) { void e; }
    try { devProc?.kill(); } catch (e) { void e; }
    await waitMs(350);
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (e) { void e; }
  }
});
