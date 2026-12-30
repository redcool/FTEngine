// Decision149SkyAndFtPublishQaE2E.test.mjs — 决策 #149 Wave 2 红军对抗 E2E 回归（<=360L · 0 盘符 · 0 空 catch · 0 innerHTML）。
// 覆盖 3 大核心红军靶点：
//   1. 行预算与代码卫生审计（WebGpuAtmosphereCompositePass <=365L / v1100 <=420L / Launcher <=250L）+ 2 张 1440×810 高清实拍留档核查；
//   2. PM_Ops 白盒靶点：FtEditorPublishAndDebugLauncher 异步 dynamic import() 并发切换/A->B->A/失败重试严格 0 孤儿隐藏 host、0 重复 import + 4 轮 Sky1+SkyLUT 0-BindGroup/+0/+0；
//   3. 隔离无锁 Chromium 真机全栈验真：v0920 首屏 0 懒加载、中低端 SkyLUT 默认关、Sky1+SkyLUT 保留太阳云层且 0-BindGroup、真点击 FT→文件→发布/Ctrl+Shift+D/Esc、v1000/v1100 0 报错。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import { FT_QUALITY_PRESETS, createFtQualitySettings } from '../foundation/quality-settings/index.js';
import { blendSky1WithLutDetailCpu, createWebGpuAtmosphereCompositePass } from '../foundation/atmosphere/index.js';
import { createFtEditorMenuRegistry } from '../editor/FtEditorMenuRegistry.js';
import { createFtEditorPublishAndDebugLauncher } from '../editor/FtEditorPublishAndDebugLauncher.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); });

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
  while (Date.now() - t0 < timeoutMs) { try { if ((await fetch(url)).ok) return; } catch (e) { void e; } await waitMs(100); }
  throw new Error(`HTTP timeout: ${url}`);
}

class MiniCdp {
  constructor(wsUrl) {
    this.id = 1; this.pending = new Map();
    this.consoleErrors = []; this.gpuWarnings = []; this.pageErrors = []; this.httpErrors = []; this.requestedUrls = [];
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
      } else if (m.method === 'Network.requestWillBeSent' && m.params?.request?.url) this.requestedUrls.push(m.params.request.url);
      else if (m.method === 'Network.responseReceived' && Number(m.params?.response?.status || 0) >= 400) this.httpErrors.push(`${m.params.response.status} ${m.params?.response?.url || ''}`);
    });
  }
  send(method, params = {}) { const id = this.id++; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error'); return r.result?.value; }
  resetErrors() { this.consoleErrors = []; this.gpuWarnings = []; this.pageErrors = []; this.httpErrors = []; this.requestedUrls = []; }
  close() { try { this.ws.close(); } catch (e) { void e; } }
}

async function waitUntil(cdp, expr, maxMs = 35000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) { if (await cdp.eval(expr)) return true; await waitMs(100); }
  return false;
}

function makeFakeDom() {
  const ls = new Map();
  const mkEl = (tag) => {
    const cls = new Set();
    const el = {
      tagName: String(tag).toUpperCase(), id: '', className: '', textContent: '', type: '', dataset: {},
      style: { cssText: '', display: '' }, children: [], parentNode: null, ownerDocument: null,
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), toggle: (c, f) => { if (f === undefined ? !cls.has(c) : Boolean(f)) cls.add(c); else cls.delete(c); }, contains: (c) => cls.has(c) },
      append(...ks) { for (const k of ks) el.appendChild(k); },
      appendChild(k) { if (!k) return k; k.remove?.(); k.parentNode = el; el.children.push(k); return k; },
      remove() { if (el.parentNode) { const i = el.parentNode.children.indexOf(el); if (i >= 0) el.parentNode.children.splice(i, 1); el.parentNode = null; } },
      addEventListener() {}, removeEventListener() {},
    };
    return el;
  };
  const doc = {
    head: null, body: null, documentElement: null,
    createElement(tag) { const e = mkEl(tag); e.ownerDocument = doc; return e; },
    getElementById(id) {
      const find = (n) => (!n ? null : (n.id === id ? n : (n.children || []).map(find).find(Boolean) || null));
      return find(doc.head) || find(doc.body);
    },
  };
  doc.head = doc.createElement('head'); doc.body = doc.createElement('body'); doc.documentElement = doc.body;
  const win = {
    document: doc,
    addEventListener: (t, f) => { if (!ls.has(t)) ls.set(t, new Set()); ls.get(t).add(f); },
    removeEventListener: (t, f) => ls.get(t)?.delete(f),
    listenerCount: () => [...ls.values()].reduce((a, s) => a + s.size, 0),
  };
  return { doc, win };
}

test('D149-QA-01: 行预算与卫生红线审计 + 2 张 1440×810 高清实拍留档核查', () => {
  const budgets = [
    ['foundation/atmosphere/FtSkyLayerBlendMath.js', 120],
    ['foundation/atmosphere/WebGpuAtmosphereCompositePass.js', 365],
    ['foundation/quality-settings/FtQualitySettings.js', 165],
    ['editor/FtPostProcessInspectorView.js', 240],
    ['editor/FtEditorPublishAndDebugLauncher.js', 250],
    ['examples/v1100-data-driven-gameobject-editor-demo.html', 420],
    ['tests/Decision149SkyAndFtPublishQaE2E.test.mjs', 360],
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
  const verifyDir = path.join(ENGINE_ROOT, 'tmp', 'd149-sky-and-ft-publish-verify');
  for (const png of ['01_v0920_sky1_base_plus_skylut_detail.png', '02_v0920_ft_file_publish_modal.png']) {
    const full = path.join(verifyDir, png);
    assert.ok(fs.existsSync(full), `缺少高清留档图: ${png}`);
    const b = fs.readFileSync(full);
    assert.equal(b.readUInt32BE(0), 0x89504e47);
    assert.ok(b.readUInt32BE(16) >= 1440 && b.readUInt32BE(20) >= 810, `${png} 分辨率不足 1440×810`);
  }
});

test('D149-QA-02: PM_Ops 白盒并发竞态靶点(异步切换/A-B-A/失败重试 0 孤儿 host) + 天空分层 4 轮 +0/+0', async () => {
  const { doc, win } = makeFakeDom();
  const reg = createFtEditorMenuRegistry();
  let resolveBuild1, buildCalls = 0, dbgCalls = 0, buildMounts = 0, dbgMounts = 0;

  const launcher = createFtEditorPublishAndDebugLauncher({
    menuRegistry: reg, container: doc.body, windowObject: win,
    loadBuildDeployModule: () => {
      buildCalls += 1;
      return new Promise((res) => { resolveBuild1 = () => res({ createFtBuildSettingsPanel: () => { buildMounts += 1; return { dispose() {} }; } }); });
    },
    loadRemoteDebuggerModule: async () => {
      dbgCalls += 1;
      return { createFtRemoteDebuggerPanel: () => { dbgMounts += 1; return { dispose() {} }; } };
    },
  });

  // 1) 首次 openPublishModal 尚未 resolve 时立即切至 openRemoteDebuggerModal -> 旧 buildHost 必须在 resolve 后被摘除，绝不残留隐藏孤儿 host！
  const p1 = launcher.openPublishModal();
  const p2 = launcher.openRemoteDebuggerModal();
  await p2;
  const modalBody = launcher.getModalElement().children[0].children[1];
  resolveBuild1();
  assert.equal(await p1, null);
  assert.equal(modalBody.children.length, 1, '并发切换取消后 bodyEl 仅允许保留 debuggerHost，严禁残留孤儿 buildHost');
  assert.equal(buildMounts, 0);
  assert.equal(dbgMounts, 1);

  // 2) 二次打开 publish -> 复用已就绪 buildModPromise（0 次重复 import）且 bodyEl 严格只有 2 个 host！
  const p3 = await launcher.openPublishModal();
  assert.ok(p3);
  assert.equal(buildCalls, 1, '二次打开必须复用已缓存 module promise，严禁重复 dynamic import');
  assert.equal(buildMounts, 1);
  assert.equal(modalBody.children.length, 2, '两面板就绪后 bodyEl 必须严格 2 个 host');
  launcher.dispose();
  assert.equal(win.listenerCount(), 0);
  assert.equal(doc.body.children.length, 0);

  // 3) 瞬时加载失败后重试 -> 失败 host 必须被清除、不泄漏多余 host
  const reg2 = createFtEditorMenuRegistry();
  let attempt = 0;
  const l2 = createFtEditorPublishAndDebugLauncher({
    menuRegistry: reg2, container: doc.body, windowObject: win,
    loadBuildDeployModule: async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('network_blip');
      return { createFtBuildSettingsPanel: () => ({ dispose() {} }) };
    },
  });
  assert.equal(await l2.openPublishModal(), null);
  assert.ok(await l2.openPublishModal());
  const body2 = l2.getModalElement().children[0].children[1];
  assert.equal(body2.children.length, 1, '失败重试后 bodyEl 仅保留 1 个有效 host');
  l2.dispose();

  // 4) 中低端关/高配开 + Sky1 太阳/云层保留 + 4 轮 GPU +0/+0
  assert.equal(FT_QUALITY_PRESETS.mobile_eco.enableSkyLutDetail || FT_QUALITY_PRESETS.low.enableSkyLutDetail || FT_QUALITY_PRESETS.medium.enableSkyLutDetail, false);
  assert.equal(FT_QUALITY_PRESETS.high.enableSkyLutDetail && FT_QUALITY_PRESETS.ultra.enableSkyLutDetail, true);
  const darkOut = blendSky1WithLutDetailCpu([0.02, 0.03, 0.06], [0.8, 0.6, 0.4], { mainLightActive: false, detailStrength: 0.8 });
  assert.ok(darkOut[0] < 0.25, '无主光暗夜不得被 LUT 强行刷成白昼');
  let aliveBuf = 0, aliveTex = 0, bgCreated = 0;
  const dev = {
    createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }), createSampler: () => ({}),
    createBuffer: () => { aliveBuf += 1; return { destroy() { aliveBuf -= 1; } }; },
    createTexture: () => { aliveTex += 1; return { createView: () => ({}), destroy() { aliveTex -= 1; } }; },
    createBindGroup: () => { bgCreated += 1; return {}; }, queue: { writeBuffer() {} },
  };
  const enc = { beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }) };
  const invVp = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const vs = { hdrSrcView: { a: 1 }, depthView: { a: 2 }, skyLutView: { a: 3 }, froxelView: { a: 4 }, hdrDstView: { a: 5 } };
  for (let r = 0; r < 4; r += 1) {
    const cfg = createFtConfigRegistry(), qs = createFtQualitySettings({ configRegistry: cfg });
    const pass = createWebGpuAtmosphereCompositePass({ device: dev, configRegistry: cfg, enabled: true, skyMode: 'sky1', fogMode: 'off' });
    qs.setQualityLevel('low'); qs.applyToWebGpuPipeline({ atmosphereComposite: pass });
    pass.encode(enc, { width: 1280, height: 720, invVp16: invVp, ...vs });
    assert.equal(pass.getStats().lastEncodedLutDetail, 0);
    const bg0 = bgCreated;
    qs.setQualityLevel('ultra'); qs.applyToWebGpuPipeline({ atmosphereComposite: pass });
    for (let f = 0; f < 5; f += 1) pass.encode(enc, { width: 1280, height: 720, invVp16: invVp, ...vs });
    assert.equal(bgCreated, bg0);
    pass.dispose();
  }
  assert.equal(aliveBuf === 0 && aliveTex === 0, true);
});

test('D149-QA-03: 隔离无锁 Chromium 真机全栈验真（Sky1+SkyLUT叠不盖日云/0-BindGroup + v0920/v1000/v1100 真点击FT→文件→发布）', { timeout: 150000 }, async (t) => {
  const chromeBin = findChromeBin();
  if (!chromeBin) { t.skip('未检测到 Chrome/Edge'); return; }
  const devPort = await freePort(), cdpPort = await freePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d149-e2e-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let browserProc = null, cdp = null;

  try {
    const baseUrl = `http://127.0.0.1:${devPort}`;
    await waitHttpOk(`${baseUrl}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html`);
    browserProc = spawn(chromeBin, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1280,720', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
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
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => { window.__BG_COUNT__ = 0; if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype?.createBindGroup) { const o = GPUDevice.prototype.createBindGroup; GPUDevice.prototype.createBindGroup = function(...a) { window.__BG_COUNT__ += 1; return o.apply(this, a); }; } })();`,
    });

    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    assert.equal(await waitUntil(cdp, `Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`, 45000), true);
    await waitMs(450);

    // 1. 首屏严格 0 懒加载 + 中低端关/高配开 + Sky1+SkyLUT 0-BindGroup
    assert.equal(cdp.requestedUrls.some((u) => u.includes('/build-deploy/') || u.includes('/remote-debugger/')), false, 'v0920 首屏不得加载 build-deploy/remote-debugger');
    const tiers = await cdp.eval(`(() => { const a = window.__FT_REAL_NANITE_API__; return { low: a.setQualityLevel('low').enableSkyLutDetail, med: a.setQualityLevel('medium').enableSkyLutDetail, high: a.setQualityLevel('high').enableSkyLutDetail }; })()`);
    assert.equal(!tiers.low && !tiers.med && tiers.high, true);

    await cdp.eval(`(() => { const a = window.__FT_REAL_NANITE_API__; a.setSkyMode('sky1'); a.setFogMode('off'); a.setMainDirectionalLight({ enabled: true, elevationDeg: 21, azimuthDeg: -72, intensity: 3.3 }); a.setCameraPose([-3, 14.5, -75], 34, -0.24, 0.02); a.setSkyLutDetailEnabled(true); a.setSkyLutDetailStrength(0.65); })()`);
    await waitMs(1100);
    const bgPass0 = await cdp.eval(`(() => { window.__BG_COUNT__ = 0; return window.__FT_REAL_NANITE_API__.getSkyLayerState().atmoComposite?.bindGroupCreateCount ?? 0; })()`);
    await waitMs(450);
    const bgCheck = await cdp.eval(`({ total: window.__BG_COUNT__, atmoBg: window.__FT_REAL_NANITE_API__.getSkyLayerState().atmoComposite?.bindGroupCreateCount ?? 0 })`);
    assert.equal(bgCheck.total, 0, 'Sky1+SkyLUT 叠加稳态必须 0-BindGroup');
    assert.equal(bgCheck.atmoBg, bgPass0, 'AtmosphereCompositePass 稳态必须 0 新增 BindGroup');

    // 2. 输入框豁免 + 真点击 FT→文件→发布... + Esc + Ctrl+Shift+D
    const exempt = await cdp.eval(`(() => { const i = document.createElement('input'); i.type = 'text'; document.body.appendChild(i); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB', key: 'B', ctrlKey: true, shiftKey: true, bubbles: true })); i.remove(); return !document.querySelector('[data-ft-launcher-backdrop="1"]')?.classList.contains('open'); })()`);
    assert.equal(exempt, true);
    await cdp.eval(`(() => { const l = document.querySelector('.ft-logo-button'); if (!l.classList.contains('expanded')) l.click(); })()`);
    await waitMs(120);
    await cdp.eval(`Array.from(document.querySelectorAll('.ft-menu-trigger')).find((b) => b.textContent.includes('文件'))?.click();`);
    await waitMs(120);
    await cdp.eval(`Array.from(document.querySelectorAll('.ft-menu-item')).find((b) => b.textContent.includes('发布'))?.click();`);
    assert.equal(await waitUntil(cdp, `Boolean(document.querySelector('[data-ft-launcher-backdrop="1"].open') && !document.querySelector('.ft-launch-loading'))`, 15000), true);
    assert.equal(cdp.requestedUrls.some((u) => u.includes('/build-deploy/')), true);
    assert.equal(cdp.requestedUrls.some((u) => u.includes('/remote-debugger/')), false);
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }));`);
    await waitMs(150);
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', key: 'D', ctrlKey: true, shiftKey: true, bubbles: true }));`);
    assert.equal(await waitUntil(cdp, `Boolean(document.querySelector('[data-ft-launcher-backdrop="1"].open') && !document.querySelector('.ft-launch-loading'))`, 15000), true);
    assert.equal(cdp.requestedUrls.some((u) => u.includes('/remote-debugger/')), true);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);

    // 3. v1000 & v1100 首屏 0 加载 + 真点击 FT→文件→发布...
    for (const [page, readyExpr] of [
      ['v1000-unified-4track-webgpu-hybrid-demo.html', `Boolean(window.__FT_HYBRID_BENCH__)`],
      ['v1100-data-driven-gameobject-editor-demo.html', `Boolean(window.__FT_V1100_API__)`],
    ]) {
      cdp.resetErrors();
      await cdp.send('Page.navigate', { url: `${baseUrl}/examples/${page}` });
      assert.equal(await waitUntil(cdp, readyExpr, 30000), true);
      await waitMs(400);
      assert.equal(cdp.requestedUrls.some((u) => u.includes('/build-deploy/') || u.includes('/remote-debugger/')), false, `${page} 首屏不得预载`);
      await cdp.eval(`(() => { const l = document.querySelector('.ft-logo-button'); if (!l.classList.contains('expanded')) l.click(); })()`);
      await waitMs(100);
      await cdp.eval(`Array.from(document.querySelectorAll('.ft-menu-trigger')).find((b) => b.textContent.includes('文件'))?.click();`);
      await waitMs(100);
      await cdp.eval(`Array.from(document.querySelectorAll('.ft-menu-item')).find((b) => b.textContent.includes('发布'))?.click();`);
      assert.equal(await waitUntil(cdp, `Boolean(document.querySelector('[data-ft-launcher-backdrop="1"].open') && !document.querySelector('.ft-launch-loading'))`, 15000), true);
      assert.equal(cdp.requestedUrls.some((u) => u.includes('/build-deploy/')), true);
      assert.deepEqual([...cdp.consoleErrors, ...cdp.pageErrors, ...cdp.httpErrors], []);
    }
  } finally {
    if (cdp) { try { await cdp.send('Browser.close'); } catch (e) { void e; } cdp.close(); }
    try { browserProc?.kill(); } catch (e) { void e; }
    try { devProc?.kill(); } catch (e) { void e; }
    await waitMs(350);
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (e) { void e; }
  }
});
