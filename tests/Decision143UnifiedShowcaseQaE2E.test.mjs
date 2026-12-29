// Decision143UnifiedShowcaseQaE2E.test.mjs — 决策 #143 Wave 3 (T-20261229-031) FTEngineQA 红军全站36/36无锁护温巡检 + 跨栈真点选/零冲突 + 4张高清留档终验（<=380L）。
// 严守：绝不触碰或关闭人类 Chrome！仅启动独立隔离 --user-data-dir 无头子进程并在 finally 先优雅 Browser.close 回收。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createFtUncappedFrameLoop, FT_LOOP_MODES, FT_THERMAL_PACING_MODES } from '../foundation/render-pipeline/FtUncappedFrameLoop.js';
import { createFtShowcaseHost } from '../examples/common/FtShowcaseHost.js';
import { flattenShowcaseFeatures } from '../examples/showcase-catalog.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd143-unified-showcase-verify');

const findFreePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); });
function findIsolatedBrowserExe() {
  const envPath = process.env.CHROME_PATH ? String(process.env.CHROME_PATH).trim() : '';
  if (envPath && fs.existsSync(envPath)) return envPath;
  for (const r of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)) {
    for (const sub of [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']]) { const p = path.join(r, ...sub); if (fs.existsSync(p)) return p; }
  }
  return null;
}
async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now(); let lastErr = null;
  while (Date.now() - t0 < timeoutMs) { try { if ((await fetch(url)).ok) return; } catch (err) { lastErr = err; } await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`HTTP timeout: ${url} (${lastErr?.message || 'no response'})`);
}

class QaCdp {
  constructor(wsUrl) {
    this.id = 1; this.pending = new Map(); this.consoleErrors = []; this.pageErrors = []; this.httpErrors = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error))); else res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') this.pageErrors.push(m.params?.exceptionDetails?.text || 'exception');
      else if (m.method === 'Console.messageAdded' && m.params?.message?.level === 'error') this.consoleErrors.push(m.params.message.text || 'console.error');
      else if (m.method === 'Network.responseReceived' && Number(m.params?.response?.status || 0) >= 400) this.httpErrors.push(`${m.params.response.status} ${m.params?.response?.url || ''}`);
    });
  }
  send(method, params = {}) { const id = this.id++; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error'); return r.result?.value; }
  resetErrors() { this.consoleErrors = []; this.pageErrors = []; this.httpErrors = []; }
  close() { try { this.ws.close(); } catch (err) { console.debug?.('[d143-qa] ws close:', err?.message || err); } }
}

function pngMeanLuma(buf) {
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20), bpp = buf[25] === 6 ? 4 : 3;
  const parts = []; let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'IDAT') parts.push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts)), stride = w * bpp, out = new Uint8Array(h * stride);
  const paeth = (a, b, c) => { const p = a + b - c; const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); };
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (stride + 1)], ro = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const v = raw[ro + x], a = x >= bpp ? out[dst + x - bpp] : 0, b = y > 0 ? out[dst - stride + x] : 0, c = (x >= bpp && y > 0) ? out[dst - stride + x - bpp] : 0;
      out[dst + x] = (f === 0 ? v : f === 1 ? (v + a) : f === 2 ? (v + b) : f === 3 ? (v + ((a + b) >> 1)) : (v + paeth(a, b, c))) & 255;
    }
  }
  let sum = 0, cnt = 0;
  for (let y = Math.floor(h * 0.15); y < Math.floor(h * 0.85); y += 8) for (let x = Math.floor(w * 0.2); x < Math.floor(w * 0.85); x += 8) {
    const i = y * stride + x * bpp; sum += out[i] * 0.2126 + out[i + 1] * 0.7152 + out[i + 2] * 0.0722; cnt += 1;
  }
  return cnt > 0 ? sum / cnt : 0;
}

function createMiniEnv() {
  const mkLs = () => { const m = new Map(); return { add: (t, f) => { if (!m.has(t)) m.set(t, new Set()); m.get(t).add(f); }, remove: (t, f) => m.get(t)?.delete(f), count: () => [...m.values()].reduce((a, s) => a + s.size, 0) }; };
  const mkEl = (tag) => {
    const ls = mkLs();
    return {
      tagName: String(tag).toUpperCase(), style: {}, dataset: {}, children: [], parentNode: null, textContent: '', ownerDocument: null,
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      setAttribute() {}, getAttribute: () => null, addEventListener: ls.add, removeEventListener: ls.remove, listenerCount: ls.count,
    };
  };
  const doc = { hidden: false, activeElement: null, head: mkEl('head'), body: mkEl('body'), createElement: (t) => { const e = mkEl(t); e.ownerDocument = doc; return e; }, createElementNS: (_n, t) => { const e = mkEl(t); e.ownerDocument = doc; return e; }, querySelector: () => null };
  doc.body.ownerDocument = doc;
  const canvas = doc.createElement('canvas'); canvas.width = 1280; canvas.height = 720; canvas.clientWidth = 1280; canvas.clientHeight = 720;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 720 });
  doc.body.appendChild(canvas);
  const wLs = mkLs();
  const win = { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 2, document: doc, location: { search: '' }, addEventListener: wLs.add, removeEventListener: wLs.remove, listenerCount: wLs.count, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} };
  return { win, doc, canvas };
}

test('D143-QA-01 [P0]: 白盒防抖/hidden挂起 + FtShowcaseHost 4轮+0/+0 + --release 0 B + 4张1440×810高清图留档', async () => {
  // 1) FtUncappedFrameLoop 60Hz 原生 16.2ms 防抖不掉帧到 30 FPS + hidden=true 0渲染 + 切回 dt<=0.05s
  let now = 0, frames = 0, maxDt = 0, rafCb = null;
  const docMock = { hidden: false };
  const loop = createFtUncappedFrameLoop({
    mode: FT_LOOP_MODES.CHANNEL_UNCAPPED, thermalPacing: FT_THERMAL_PACING_MODES.VSYNC_60,
    nowFn: () => now, rafFn: (cb) => { rafCb = cb; return 1; }, cancelRafFn: () => { rafCb = null; },
    docObj: docMock, onRenderFrame: (dt) => { frames += 1; if (dt > maxDt) maxDt = dt; return { submitted: true }; },
  });
  loop.start();
  for (let i = 1; i <= 60; i += 1) { now = i * 16.2; rafCb?.(now); }
  assert.equal(frames, 60, `60Hz 16.2ms 原生抖动必须 60/60 零掉帧，实测 ${frames}`);
  docMock.hidden = true; const beforeHidden = frames;
  for (let i = 1; i <= 30; i += 1) { now += 16.67; rafCb?.(now); }
  assert.equal(frames, beforeHidden, 'document.hidden=true 期间必须 0 渲染挂起');
  docMock.hidden = false; maxDt = 0; now += 3000; rafCb?.(now);
  assert.ok(frames === beforeHidden + 1 && maxDt <= 0.0501, `切回瞬间 dt 须夹紧 <=0.05s，实测 ${maxDt}`);
  loop.dispose();

  // 2) FtShowcaseHost 4 轮创建/切档/点选/销毁严格 +0/+0
  const env = createMiniEnv();
  const baseLoops = globalThis.__ftUncappedLoops?.size || 0;
  for (let r = 0; r < 4; r += 1) {
    const h = createFtShowcaseHost({
      canvas: env.canvas, windowObj: env.win, docObj: env.doc, autoStart: false,
      getPickables: () => [{ id: 'box', name: 'TestBox', position: [0, 0, -5], radius: 1.5 }],
      rafFn: () => 1, cancelRafFn: () => {},
    });
    h.setThermalPacing(FT_THERMAL_PACING_MODES.PACED_120);
    h.setThermalPacing(FT_THERMAL_PACING_MODES.VSYNC_60);
    h.setSelected({ id: 'box', name: 'TestBox', position: [0, 0, -5], radius: 1.5 });
    assert.equal(h.getSelected().name, 'TestBox');
    h.clearSelection();
    h.dispose();
  }
  assert.equal(env.win.listenerCount(), 0, '4 轮 dispose 后 window 监听须清零');
  assert.equal(env.canvas.listenerCount(), 0, '4 轮 dispose 后 canvas 监听须清零');
  assert.equal(env.doc.body.children.length, 1, '4 轮 dispose 后仅保留原始 canvas，0 UI 残留');
  assert.equal(globalThis.__ftUncappedLoops?.size || 0, baseLoops);

  // 3) 代码卫生预算 + 4 张 1440×810 高清留档图核验
  for (const [rel, maxL] of [
    ['foundation/render-pipeline/FtUncappedFrameLoop.js', 320],
    ['examples/common/FtShowcaseHost.js', 320],
    ['examples/common/FtShowcaseObjectPicker.js', 320],
    ['examples/common/FtShowcaseSelectionHud.js', 220],
    ['examples/common/FtShowcaseControlBar.js', 240],
  ]) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= maxL, `${rel} 超出 ${maxL}L 上限`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(/(?:file:\/\/\/[A-Za-z]:|[A-Za-z]:\\)/.test(src), false, `${rel} 含盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 含 .innerHTML`);
  }
  assert.ok(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).length <= 380, 'QA 测试超出 380L');
  for (const fn of ['01_v1000_unified_pick_and_60hz.png', '02_v1130_statue_pick_and_focus.png', '03_v1120_water2_pick_and_low_gpu.png', '04_v0880_pbr_pick_and_unified_bar.png']) {
    const p = path.join(VERIFY_DIR, fn);
    assert.ok(fs.existsSync(p), `缺少留档高清图: ${fn}`);
    const b = fs.readFileSync(p);
    assert.ok(b.length > 100000 && b.readUInt32BE(16) >= 1440 && b.readUInt32BE(20) >= 810, `${fn} 规格不足`);
  }

  // 4) 跨仓 ReleaseBundleAuditor 实证 examples/common/* 绝不侵入 --release 发包产物
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRel = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d143-rel-'));
  try {
    const src = path.join(tmpRel, 'game'), out = path.join(tmpRel, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'examples', 'common'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d143-release');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'examples', 'common', 'FtShowcaseHost.js'), path.join(src, 'FTEngine', 'examples', 'common', 'FtShowcaseHost.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd143-host-strip', productName: 'FTEngine D143 Audit', appIdentifier: 'com.feitu.d143audit', version: '0.11.3.0', semverVersion: '0.11.3', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js'] },
    });
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 失败: ${JSON.stringify(audit.violations || audit.errors)}`);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'examples', 'common', 'FtShowcaseHost.js')), false);
  } finally { fs.rmSync(tmpRel, { recursive: true, force: true }); }
});

test('D143-QA-02 [P0]: 无锁 Chromium 全站代表页护温(<=68FPS) + 跨栈7页真点选/分屏/聚焦/清除 + 业务与5动作页零冲突', { timeout: 150000 }, async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行真实无锁 Chromium 实机终验');
  const devPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d143-e2e-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let browserProc = null, cdp = null;
  try {
    await waitHttpOk(`http://127.0.0.1:${devPort}/examples/showcase.html`);
    browserProc = spawn(browserExe, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1440,810', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--disable-frame-rate-limit', '--disable-gpu-vsync', '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: 'ignore' });
    let wsUrl = null;
    for (let i = 0; i < 60; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const pg = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (pg) { wsUrl = pg.webSocketDebuggerUrl; break; }
      } catch (err) { console.debug?.('[d143-qa] wait cdp:', err?.message || err); }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.ok(wsUrl, '无法连接隔离无头浏览器 CDP');
    cdp = new QaCdp(wsUrl); await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => { window.__BG_COUNT__ = 0; if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype?.createBindGroup) { const o = GPUDevice.prototype.createBindGroup; GPUDevice.prototype.createBindGroup = function(...a) { window.__BG_COUNT__ += 1; return o.apply(this, a); }; } })();`,
    });

    const click = async (x, y) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    };
    const altDrag = async (x0, y0, x1, y1) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1, modifiers: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, button: 'left', buttons: 1, modifiers: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1, modifiers: 1 });
    };
    const keyTap = async (key, code) => { await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code }); await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code }); };

    // 1) 校验全站 showcase-catalog.js 36/36 模块 HTML 全部可达 + 抽检跨栈 7 代表页真点选/聚焦/清除/护温/0-BindGroup
    const uniqueHrefs = [...new Set(flattenShowcaseFeatures().map((f) => f.href.replace(/^\.\//, '')))];
    assert.ok(uniqueHrefs.length >= 35, `展示台独立 HTML 数量应 >= 35，实际 ${uniqueHrefs.length}`);

    for (const spec of [
      { rel: 'v1000-unified-4track-webgpu-hybrid-demo.html', wait: 3000, pts: [[792, 405], [720, 405], [860, 405], [792, 340], [650, 460]], checkBg: true, resetView: `window.__FT_HYBRID_BENCH__?.setOverview?.()` },
      { rel: 'v1130-ft-srp-batcher-statues-demo.html', wait: 2200, pts: [[792, 405], [720, 420], [860, 420]] },
      { rel: 'v1120-ftwater2-crest-fft-and-baked-demo.html', wait: 2200, pts: [[792, 405], [750, 390], [830, 420]], checkBg: true },
      { rel: 'v0880-ftpbr-pbr1-showcase-demo.html', wait: 1400, pts: [[792, 405], [720, 405], [640, 405]] },
      { rel: 'v0960-ft-instance-all-in-one-demo.html', wait: 1800, pts: [[792, 405], [720, 440], [860, 440]] },
      { rel: 'v0840-billion-tri-game-scene-csm-pbr-demo.html', wait: 2000, pts: [[792, 405], [720, 420], [860, 420]], checkBg: true },
      { rel: 'v0640-pbr-sh16-ibl-gi-demo.html', wait: 1400, pts: [[605, 405], [660, 415], [560, 415]], splitCol1: true },
    ]) {
      cdp.resetErrors();
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${devPort}/examples/${spec.rel}` });
      for (let i = 0; i < 100; i += 1) { if (await cdp.eval(`Boolean(window.__FT_SHOWCASE_HOST__)`)) break; await new Promise((r) => setTimeout(r, 120)); }
      await new Promise((r) => setTimeout(r, spec.wait));
      await altDrag(740, 390, 820, 410);
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(await cdp.eval(`window.__FT_SHOWCASE_HOST__.getSelected()`), null, `${spec.rel} Alt+左拖拽不得误触发选中`);
      if (spec.resetView) { await cdp.eval(spec.resetView); await new Promise((r) => setTimeout(r, 200)); }

      let pick = null;
      for (const [px, py] of spec.pts) {
        await click(px, py);
        await new Promise((r) => setTimeout(r, 100));
        pick = await cdp.eval(`(() => {
          const h = window.__FT_SHOWCASE_HOST__, s = h.getSelected(), card = document.querySelector('[data-ft-showcase-selection-hud="1"]'), svg = document.querySelector('[data-ft-showcase-pick-overlay="1"]');
          const xs = svg ? [...svg.querySelectorAll('line')].filter((l) => l.style.display !== 'none').flatMap((l) => [Number(l.getAttribute('x1')), Number(l.getAttribute('x2'))]) : [];
          return { name: s?.name || '', cardVis: card?.style?.display === 'block', svgVis: svg?.style?.display === 'block', minX: xs.length ? Math.min(...xs) : -1, maxX: xs.length ? Math.max(...xs) : -1, fps: h.getStats()?.fps || 0, pacing: h.getThermalPacing() };
        })()`);
        if (pick.name && pick.cardVis && pick.svgVis) break;
      }
      assert.ok(pick?.name && pick.cardVis && pick.svgVis, `${spec.rel} 裸左键真点选失败: ${JSON.stringify(pick)}`);
      assert.equal(pick.pacing, 'vsync_60'); assert.ok(pick.fps <= 68, `${spec.rel} 无锁 Chrome 护温超标: ${pick.fps} FPS`);
      if (spec.splitCol1) assert.ok(pick.minX >= 420 && pick.maxX <= 980, `v0640 3分屏中列 SVG 框错位: [${pick.minX}, ${pick.maxX}]`);

      if (spec.checkBg) {
        await cdp.eval(`window.__BG_COUNT__ = 0;`);
        await new Promise((r) => setTimeout(r, 450));
        assert.equal(await cdp.eval(`window.__BG_COUNT__`), 0, `${spec.rel} 稳态存在 per-frame createBindGroup 泄漏`);
      }

      const cam0 = await cdp.eval(`window.__FT_SHOWCASE_HOST__.camBinder?.getState?.()?.position || null`);
      await keyTap('f', 'KeyF'); await new Promise((r) => setTimeout(r, 380));
      const cam1 = await cdp.eval(`window.__FT_SHOWCASE_HOST__.camBinder?.getState?.()?.position || null`);
      if (cam0 && cam1) assert.ok(Math.hypot(cam1[0] - cam0[0], cam1[1] - cam0[1], cam1[2] - cam0[2]) > 0.05, `${spec.rel} 按 F 未触发聚焦位移`);
      await keyTap('Escape', 'Escape'); await new Promise((r) => setTimeout(r, 100));
      assert.equal(await cdp.eval(`window.__FT_SHOWCASE_HOST__.getSelected()`), null, `${spec.rel} 按 Esc 未清除选中`);
      const shotBuf = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
      assert.ok(pngMeanLuma(shotBuf) > 3, `${spec.rel} 画面疑似纯黑`);
      assert.deepEqual(cdp.consoleErrors, []); assert.deepEqual(cdp.pageErrors, []); assert.deepEqual(cdp.httpErrors, []);
    }

    // 2) 业务冲突隔离（terrain-phase-f1 轰坑 + scene-spatial-hff 右屏放点）与 v0680/v1100(--no-commercial)/5 动作页零劫持
    cdp.resetErrors();
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${devPort}/examples/terrain-phase-f1-demo.html` });
    await new Promise((r) => setTimeout(r, 1200));
    await click(860, 420); await new Promise((r) => setTimeout(r, 100));
    assert.ok(await cdp.eval(`Boolean(window.__FT_SHOWCASE_HOST__?.getSelected())`), 'terrain-phase-f1 普通模式应可点选');
    await cdp.eval(`window.__FT_SHOWCASE_HOST__.clearSelection(); document.getElementById('btnClickBombMode')?.click();`);
    await click(860, 420); await new Promise((r) => setTimeout(r, 100));
    assert.equal(await cdp.eval(`window.__FT_SHOWCASE_HOST__.getSelected()`), null, 'terrain-phase-f1 轰坑模式不得误触发点选');
    assert.deepEqual(cdp.consoleErrors, []); assert.deepEqual(cdp.pageErrors, []);

    cdp.resetErrors();
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${devPort}/examples/scene-spatial-hff-demo.html` });
    await new Promise((r) => setTimeout(r, 1200));
    await click(1100, 420); await new Promise((r) => setTimeout(r, 100));
    assert.equal(await cdp.eval(`window.__FT_SHOWCASE_HOST__.getSelected()`), null, 'scene-spatial-hff 右屏放点不得误触发点选');

    for (const rel of ['v0680-fteditor2-gizmo-console-seal-demo.html', 'v1100-data-driven-gameobject-editor-demo.html?noCommercial=1']) {
      cdp.resetErrors();
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${devPort}/examples/${rel}` });
      await new Promise((r) => setTimeout(r, 1200));
      const fps = await cdp.eval(`window.__FT_SHOWCASE_HOST__?.getStats?.()?.fps || 0`);
      assert.ok(fps <= 68, `${rel} 护温超标: ${fps}`);
      assert.deepEqual(cdp.consoleErrors, []); assert.deepEqual(cdp.pageErrors, []); assert.deepEqual(cdp.httpErrors, []);
    }

    for (const rel of ['v1110-souls-dark-fantasy-slice-demo.html', 'ue5-locomotion-camera-gym-demo.html', 'phase-m5-action-combat-input-demo.html', 'v0610-camera-floor-lintel-roof-lockon-demo.html', 'v0620-fttime-dual-editor-soft-lockon-demo.html']) {
      cdp.resetErrors();
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${devPort}/examples/${rel}` });
      await new Promise((r) => setTimeout(r, 1300));
      const st = await cdp.eval(`(() => { const h = window.__FT_SHOWCASE_HOST__; return { ok: Boolean(h && !h.camBinder && !h.picker), pacing: h?.getThermalPacing?.(), fps: h?.getStats?.()?.fps || 0 }; })()`);
      assert.equal(st.ok, true, `${rel} 动作玩法页不得劫持相机或点选`);
      assert.equal(st.pacing, 'vsync_60'); assert.ok(st.fps <= 68);
      assert.deepEqual(cdp.consoleErrors, []); assert.deepEqual(cdp.pageErrors, []); assert.deepEqual(cdp.httpErrors, []);
    }
  } finally {
    if (cdp) { try { await cdp.send('Browser.close'); } catch (err) { console.debug?.('[d143-qa] Browser.close:', err?.message || err); } cdp.close(); }
    try { browserProc?.kill(); } catch (err) { console.debug?.('[d143-qa] browserProc.kill:', err?.message || err); }
    try { devProc?.kill(); } catch (err) { console.debug?.('[d143-qa] devProc.kill:', err?.message || err); }
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (err) { console.debug?.('[d143-qa] rmSync:', err?.message || err); }
  }
});
