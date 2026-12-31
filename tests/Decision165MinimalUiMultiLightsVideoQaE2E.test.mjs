// Decision165MinimalUiMultiLightsVideoQaE2E.test.mjs — 决策 #165 Wave 2 全功能录屏红军终验（3 支 1440×810 H.264 MP4 + 3 张高清图 · 0 空 catch · <=380L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer,
} from './_shared/FtTestCdpHelper.mjs';
import { createFtSceneOutlinerPanel } from '../editor/FtSceneOutlinerPanel.js';
import { createFtEditorMenuRegistry } from '../editor/FtEditorMenuRegistry.js';
import { createFtEditorTopMenuBar } from '../editor/FtEditorTopMenuBar.js';
import { createFtInspectorPanel } from '../editor/FtInspectorPanel.js';
import { createFtShowcaseStageChrome } from '../examples/common/FtShowcaseStageChrome.js';
import { createWebGpuAdditionalLightShadowPass } from '../foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd165-verify');
const TARGET_W = 1440, TARGET_H = 810;

function decodePngRgb(buf) {
  const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20), bpp = buf[25] === 2 ? 3 : 4;
  const chunks = [];
  for (let off = 8; off < buf.length;) {
    const len = buf.readUInt32BE(off), type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'IDAT') chunks.push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
    if (type === 'IEND') break;
  }
  const raw = zlib.inflateSync(Buffer.concat(chunks)), stride = width * bpp, out = new Uint8Array(width * height * bpp);
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); };
  for (let y = 0; y < height; y += 1) {
    const ft = raw[y * (stride + 1)], rowIn = y * (stride + 1) + 1, rowOut = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const v = raw[rowIn + x], a = x >= bpp ? out[rowOut + x - bpp] : 0;
      const b = y > 0 ? out[rowOut - stride + x] : 0, c = (x >= bpp && y > 0) ? out[rowOut - stride + x - bpp] : 0;
      out[rowOut + x] = ft === 1 ? ((v + a) & 255) : ft === 2 ? ((v + b) & 255) : ft === 3 ? ((v + ((a + b) >> 1)) & 255) : ft === 4 ? ((v + paeth(a, b, c)) & 255) : v;
    }
  }
  return { width, height, bpp, data: out };
}

function roiDiffStats(imgA, imgB, x0 = 330, y0 = 110, x1 = 1080, y1 = 760) {
  const rx0 = Math.max(0, x0), ry0 = Math.max(0, y0), rx1 = Math.min(imgA.width, imgB.width, x1), ry1 = Math.min(imgA.height, imgB.height, y1);
  let sum = 0, maxD = 0, cnt = 0;
  for (let y = ry0; y < ry1; y += 2) {
    for (let x = rx0; x < rx1; x += 2) {
      const ia = (y * imgA.width + x) * imgA.bpp, ib = (y * imgB.width + x) * imgB.bpp;
      const d = Math.abs(imgA.data[ia] - imgB.data[ib]) + Math.abs(imgA.data[ia + 1] - imgB.data[ib + 1]) + Math.abs(imgA.data[ia + 2] - imgB.data[ib + 2]);
      sum += d; if (d > maxD) maxD = d; cnt += 3;
    }
  }
  return { mean: cnt > 0 ? sum / cnt : 0, maxRgb: maxD / 3 };
}

function encodeFramesToMp4(frameBuffers, outMp4Path, fps = 6) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d165-frames-'));
  try {
    for (let i = 0; i < frameBuffers.length; i += 1) fs.writeFileSync(path.join(tmpDir, `f_${String(i).padStart(3, '0')}.png`), frameBuffers[i]);
    execFileSync('ffmpeg', [
      '-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(tmpDir, 'f_%03d.png'),
      '-vf', `scale=${TARGET_W}:${TARGET_H}:flags=lanczos`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', outMp4Path,
    ], { stdio: 'pipe', timeout: 60000 });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function makeFakeDoc() {
  const makeEl = (tag) => {
    const cls = new Set();
    return {
      tagName: String(tag || 'div').toUpperCase(), id: '', className: '', textContent: '', value: '', type: '',
      checked: false, disabled: false, title: '', dataset: {}, style: {}, children: [], parentElement: null, listeners: {},
      classList: { add: (...a) => a.forEach((c) => cls.add(c)), remove: (...a) => a.forEach((c) => cls.delete(c)), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      appendChild(c) { if (c) { c.parentElement = this; this.children.push(c); } return c; },
      append(...arr) { arr.forEach((c) => this.appendChild(c)); },
      remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((x) => x !== this); },
      addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); },
      removeEventListener(k, fn) { if (this.listeners[k]) this.listeners[k] = this.listeners[k].filter((f) => f !== fn); },
      querySelectorAll(sel) { const out = []; const w = (n) => { for (const ch of (n.children || [])) { if (sel === '.ft-htree-row' && String(ch.className).includes('ft-htree-row')) out.push(ch); if (sel === '.ft-outl-pill' && String(ch.className).includes('ft-outl-pill')) out.push(ch); w(ch); } }; w(this); return out; },
    };
  };
  const head = makeEl('head'), body = makeEl('body'), documentElement = makeEl('html');
  documentElement.append(head, body);
  const doc = { head, body, documentElement, listeners: {}, createElement(t) { const n = makeEl(t); n.ownerDocument = doc; return n; }, getElementById(id) { const f = (n) => (n.id === id ? n : (n.children || []).reduce((r, c) => r || f(c), null)); return f(documentElement); }, addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }, removeEventListener(k, fn) { if (this.listeners[k]) this.listeners[k] = this.listeners[k].filter((f) => f !== fn); } };
  head.ownerDocument = body.ownerDocument = documentElement.ownerDocument = doc;
  return doc;
}

test('D165-QA-01: Outliner 第2+平行光药丸 + Helper 别名 + 0 innerHTML + 4 轮 +0/+0 + --release 0 B 剥离', async () => {
  const doc = makeFakeDoc();
  const outl = createFtSceneOutlinerPanel({
    container: doc.body, initiallyOpen: true,
    getSceneSnapshot: () => ({
      directionalLight: { id: 'dir_1', label: 'Directional Light', enabled: true, elevationDeg: 28 },
      lights: [
        { id: 'dir_2', type: 'directional', label: 'Directional Light (2)', enabled: true },
        { id: 'pt_1', type: 'point', label: 'PointLight_01', enabled: true },
        { id: 'sp_1', type: 'spot', label: 'SpotLight_01', enabled: true },
      ],
      lightsEnabled: true, audioSources: [], giVolumes: [], cameras: [], meshes: [], postEffects: {},
    }),
  });
  const rows = doc.body.querySelectorAll('.ft-htree-row').map((n) => (n.children || []).map((c) => c.textContent).join(''));
  const pills = doc.body.querySelectorAll('.ft-outl-pill');
  assert.ok(rows.some((t) => t.includes('Directional Light (2)')) && rows.some((t) => t.includes('PointLight_01')) && rows.some((t) => t.includes('SpotLight_01')) && pills.length === 0, `Outliner 多级层次节点异常: ${JSON.stringify(rows)}`);
  outl.dispose();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d165-alias-'));
  let killed = 0;
  const mkP = () => ({ exitCode: null, killed: false, kill() { this.killed = true; this.exitCode = 0; killed += 1; }, unref() {} });
  await safeCloseBrowserAndServer({ chrome: mkP(), server: mkP(), profileDir: tmpDir });
  assert.equal(killed, 2);
  assert.equal(fs.existsSync(tmpDir), false);

  let totalInnerHtml = 0;
  const badProp = new RegExp('\\.' + 'inner' + 'HTML\\s*[+]?=', 'g');
  const walkEditor = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkEditor(full);
      else if (ent.name.endsWith('.js') || ent.name.endsWith('.mjs')) {
        const noC = fs.readFileSync(full, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
        const m = noC.match(badProp);
        if (m) totalInnerHtml += m.length;
      }
    }
  };
  walkEditor(path.join(ENGINE_ROOT, 'editor'));
  assert.equal(totalInnerHtml, 0, 'editor/ 必须严格 0 处 .innerHTML');

  globalThis.GPUBufferUsage ||= { STORAGE: 128, UNIFORM: 64, COPY_DST: 8, INDIRECT: 256 };
  globalThis.GPUTextureUsage ||= { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4, COPY_DST: 2 };
  let aliveGpu = 0;
  const mockPipe = { getBindGroupLayout: () => ({}) };
  const mockDev = {
    limits: { maxTextureDimension2D: 8192 },
    createTexture: () => { aliveGpu += 1; return { createView: () => ({}), destroy: () => { aliveGpu -= 1; } }; },
    createBuffer: () => { aliveGpu += 1; return { destroy: () => { aliveGpu -= 1; } }; },
    createSampler: () => ({}), createShaderModule: () => ({}), createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}), createRenderPipeline: () => mockPipe,
    createBindGroup: () => ({}), queue: { writeBuffer: () => {}, writeTexture: () => {} },
  };
  for (let r = 0; r < 4; r += 1) {
    const d = makeFakeDoc(), appEl = d.createElement('div'), footEl = d.createElement('div');
    d.body.append(appEl, footEl);
    const win = { addEventListener() {}, removeEventListener() {}, localStorage: { getItem: () => null, setItem() {} }, navigator: {} };
    const chrome = createFtShowcaseStageChrome({ doc: d, windowObj: win, appRoot: appEl, sidebarFooterEl: footEl });
    const reg = createFtEditorMenuRegistry();
    reg.registerItem('file', { id: 'f_save', label: '保存', onAction: () => {} });
    const bar = createFtEditorTopMenuBar({ menuRegistry: reg, container: d.body, windowObject: win });
    const insp = createFtInspectorPanel({ container: d.body, initiallyOpen: true });
    insp.setSelection({ kind: 'directional_light', id: 'd1', elevationDeg: 135, azimuthDeg: 40, intensity: 5 });
    const sp = createWebGpuAdditionalLightShadowPass({ device: mockDev, csm: { additionalLayerViews: [{}, {}], shadowRenderPipeline: mockPipe, shadowCullPipeline: mockPipe }, instanceCullPipeline: mockPipe, meshesGpu: {}, instancesGpu: {}, clustersGpu: {}, verticesGpu: {}, indicesGpu: {}, pageTableGpu: {}, boneTexView: {}, dummyHiZView: {} });
    chrome.dispose(); bar.dispose(); insp.dispose(); sp.dispose();
    assert.equal(aliveGpu, 0, `第 ${r + 1} 轮 GPU 泄漏: ${aliveGpu}`);
    assert.equal(d.body.children.length, 2, `第 ${r + 1} 轮 DOM 残留`);
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const relDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d165-rel-'));
  try {
    const src = path.join(relDir, 'game'), out = path.join(relDir, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d165');\n");
    for (const f of ['FtEditorTopMenuBar.js', 'FtInspectorPanel.js', 'FtSceneOutlinerPanel.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(src, 'FTEngine', 'editor', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd165-qa', productName: 'FTEngine D165 QA', appIdentifier: 'com.feitu.d165', version: '0.18.2.0', semverVersion: '0.18.2', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `Release 物理剥离失败: ${JSON.stringify(audit)}`);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
  } finally {
    fs.rmSync(relDir, { recursive: true, force: true });
  }
});

test('D165-QA-02: 隔离无锁 Chromium 全功能实操录屏（3 支 1440×810 H.264 MP4 + 3 张高清封面图）', async () => {
  const chromeBin = findIsolatedBrowserExe();
  assert.ok(chromeBin, '未找到可用 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const port = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d165-chrome-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(port)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let browserProc = null, cdp = null;

  try {
    await waitHttpOk(`http://127.0.0.1:${port}/__ft_health`, 15000);
    browserProc = spawn(chromeBin, [
      `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`, '--headless=new', '--no-first-run', '--no-default-browser-check',
      '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--disable-frame-rate-limit', '--disable-gpu-vsync', `--window-size=${TARGET_W},${TARGET_H}`, 'about:blank',
    ], { stdio: 'ignore' });
    cdp = new SafeCdpClient(await waitForCdpPageWsUrl(cdpPort, 20000));
    await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: TARGET_W, height: TARGET_H, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => { window.__D165_BG_COUNT__ = 0; const P = window.GPUDevice?.prototype; if (P && !P.__ftD165Patched) { const o = P.createBindGroup; P.createBindGroup = function(...a) { window.__D165_BG_COUNT__ += 1; return o.apply(this, a); }; P.__ftD165Patched = true; } })();`,
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    const snapBuf = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const waitRaf = async (n = 3) => cdp.eval(`new Promise((r) => { let c = ${n}; const s = () => (--c <= 0 ? r(1) : requestAnimationFrame(s)); requestAnimationFrame(s); })`);
    const waitUntil = async (expr, ms = 45000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { try { if (await cdp.eval(expr)) return true; } catch (e) { void e; } await waitMs(140); }
      return false;
    };

    // ═══ 视频 #1: 极简无顶栏展示台 + 贴边 << / >> 折叠 + 主题切换 + FT 6 大菜单全局置顶 ═══
    const f1 = [], p1 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f1.push(b); return b; };
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/showcase.html` });
    assert.equal(await waitUntil(`Boolean(window.__ftShowcase && document.querySelector('[data-ft-edge-toggle="1"]'))`, 20000), true);
    await waitMs(300); await p1(3);

    const sc = await cdp.eval(`(() => ({
      hasTop: Boolean(document.querySelector('.ft-slim-topbar, [data-ft-showcase-slim-topbar="1"]')),
      hasTheme: Boolean(document.getElementById('sidebar-foot-controls')?.querySelector('[data-ft-theme-select="1"]')),
      hasHw: Boolean(document.getElementById('sidebar-foot-controls')?.querySelector('[data-ft-hw-capsule="1"]')),
    }))()`);
    assert.deepEqual(sc, { hasTop: false, hasTheme: true, hasHw: true });

    await cdp.eval(`document.querySelector('[data-ft-edge-toggle="1"]').click()`);
    await waitMs(280);
    assert.equal(await cdp.eval(`Math.round(document.querySelector('aside.sidebar').getBoundingClientRect().width)`), 0);
    await p1(3);
    await cdp.eval(`document.querySelector('[data-ft-edge-toggle="1"]').click()`);
    await waitMs(280); await p1(2);
    await cdp.eval(`(() => { const s = document.querySelector('[data-ft-theme-select="1"]'); s.value = 'celadon_mist'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitMs(200); await p1(3);
    await cdp.eval(`(() => { const s = document.querySelector('[data-ft-theme-select="1"]'); s.value = 'song_dunhuang'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitMs(200); await p1(2);

    await cdp.eval(`window.__ftShowcase.selectFeature('real-nanite-scans-lucy-valley'); window.__ftShowcase.setSidebarCollapsed(true);`);
    assert.equal(await waitUntil(`(() => { const f = document.getElementById('demo-frame'); try { return Boolean(f?.contentWindow?.__FT_REAL_NANITE_API__ && f.contentDocument?.getElementById('loading')?.style?.display === 'none'); } catch (e) { void e; return false; } })()`, 45000), true);
    await waitMs(350);
    assert.deepEqual(await cdp.eval(`(() => { const r = document.getElementById('demo-frame').getBoundingClientRect(); return { top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; })()`), { top: 0, w: TARGET_W, h: TARGET_H });

    const mz = await cdp.eval(`(() => {
      const f = document.getElementById('demo-frame'), fw = f.contentWindow, fd = f.contentDocument;
      fw.__FT_REAL_NANITE_API__.setAutoOrbit(false); fw.__FT_REAL_NANITE_API__.openOutliner(); fw.__FT_REAL_NANITE_API__.openInspector();
      const tb = fd.getElementById('ft-v0920-topbar');
      fd.querySelector('.ft-logo-button').click();
      return {
        hasTheme: Boolean(tb.querySelector('[data-ft-theme-select="1"]')),
        hasP2: Array.from(tb.querySelectorAll('button,select')).some((el) => /布局预设|工作区|主题/.test(el.textContent || '')),
        topZ: Number(getComputedStyle(tb).zIndex) || 0,
        outlZ: Number(getComputedStyle(fd.querySelector('.ft-outl-win')).zIndex) || 0,
        inspZ: Number(getComputedStyle(fd.querySelector('.ft-insp-win')).zIndex) || 0,
      };
    })()`);
    assert.ok(!mz.hasTheme && !mz.hasP2 && mz.topZ >= 21000 && mz.topZ > mz.inspZ && mz.topZ > mz.outlZ, `FT 顶栏异常: ${JSON.stringify(mz)}`);

    let cover1 = null;
    for (const gid of ['file', 'edit', 'scene', 'rendering', 'tools', 'view']) {
      const dd = await cdp.eval(`(() => { const fd = document.getElementById('demo-frame').contentDocument; fd.querySelector('[data-ft-menu-trigger="${gid}"]')?.click(); const el = fd.querySelector('[data-ft-menu-dropdown="${gid}"]'); return el ? { z: Number(getComputedStyle(el).zIndex) || 0, h: Math.round(el.getBoundingClientRect().height), n: el.querySelectorAll('.ft-menu-item').length } : null; })()`);
      assert.ok(dd && dd.z >= 21100 && dd.h >= 60 && dd.n >= 3, `FT 下拉 [${gid}] 异常: ${JSON.stringify(dd)}`);
      const b = await p1(2);
      if (gid === 'view') cover1 = b;
    }
    fs.writeFileSync(path.join(VERIFY_DIR, '01_minimal_showcase_and_ft_menu_zindex.png'), cover1);
    encodeFramesToMp4(f1, path.join(VERIFY_DIR, '01_minimal_showcase_and_ft_menu_zindex.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.pageErrors, ...cdp.httpErrors], []);

    // ═══ 视频 #2: 多平行光真照亮 + 360° 无截断旋转 + UE ↺ 复原 + 实时 GPU 使用率 % ═══
    cdp.resetErrors();
    const f2 = [], p2 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f2.push(b); return b; };
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    assert.equal(await waitUntil(`Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`, 45000), true);
    await cdp.eval(`(() => { const a = window.__FT_REAL_NANITE_API__; a.setAutoOrbit(false); a.setSkyMode('sky1'); a.setThermalPacing('uncapped'); a.openOutliner(); a.openInspector(); })()`);
    await waitMs(750);
    const thTxt = await cdp.eval(`document.getElementById('st-thermal-warn')?.textContent || ''`);
    assert.ok(thTxt.includes('GPU') && thTxt.includes('%'), `护温栏缺 GPU 使用率 %: ${thTxt}`);
    const base1 = await p2(3);

    const d2 = await cdp.eval(`(() => { const a = window.__FT_REAL_NANITE_API__; a.addDirectionalLight({ label: 'Directional Light (SkyFill)', elevationDeg: 42, azimuthDeg: -135, color: [0.25, 0.72, 1.0], intensity: 4.8 }); return { extra: a.getAdditionalDirectionalLights().length, rows: Array.from(document.querySelectorAll('.ft-htree-row')).map((n) => n.textContent), pills: document.querySelectorAll('.ft-outl-pill').length }; })()`);
    assert.ok(d2.extra === 1 && d2.rows.some((t) => t.includes('Directional Light (SkyFill)')) && d2.pills === 0, `第 2 盏平行光同步异常: ${JSON.stringify(d2)}`);
    await waitRaf(4);
    const twoDir = await p2(3);
    assert.ok(roiDiffStats(decodePngRgb(base1), decodePngRgb(twoDir)).mean > 3.0, '第 2 盏平行光未产生像素级真实照明');

    await cdp.eval(`(() => { window.__FT_REAL_NANITE_API__.selectDirectionalLight(); const b = document.querySelector('.ft-insp-body'); if (b) b.scrollTop = 190; })()`);
    await waitMs(100);
    let cover2 = null;
    for (const [elDeg, inten] of [[-45, 3.8], [15, 4.2], [95, 5.0], [150, 9.5], [210, 16]]) {
      await cdp.eval(`(() => { const s = (k, v) => { const i = document.querySelector('[data-ft-insp-number="' + k + '"]'); i.value = String(v); i.dispatchEvent(new Event('input', { bubbles: true })); }; s('dirLight.elevationDeg', ${elDeg}); s('dirLight.intensity', ${inten}); })()`);
      await waitRaf(3);
      const b = await p2(3);
      if (elDeg === 210) cover2 = b;
    }
    const unc = await cdp.eval(`(() => ({ el: window.__FT_REAL_NANITE_API__.getPrimaryDirectionalLight().elevationDeg, inten: window.__FT_REAL_NANITE_API__.getPrimaryDirectionalLight().intensity, m1: document.querySelector('[data-ft-insp-reset="dirLight.elevationDeg"]')?.classList.contains('is-modified'), m2: document.querySelector('[data-ft-insp-reset="dirLight.intensity"]')?.classList.contains('is-modified') }))()`);
    assert.ok(Math.abs(unc.el - 210) < 0.5 && Math.abs(unc.inten - 16) < 0.5 && unc.m1 && unc.m2, `无截断输入或 ↺ 高亮异常: ${JSON.stringify(unc)}`);
    await cdp.eval(`document.querySelector('[data-ft-insp-reset="dirLight.elevationDeg"]').click(); document.querySelector('[data-ft-insp-reset="dirLight.intensity"]').click();`);
    await waitRaf(4); await p2(4);
    const rst = await cdp.eval(`({ el: window.__FT_REAL_NANITE_API__.getPrimaryDirectionalLight().elevationDeg, inten: window.__FT_REAL_NANITE_API__.getPrimaryDirectionalLight().intensity, m1: document.querySelector('[data-ft-insp-reset="dirLight.elevationDeg"]')?.classList.contains('is-modified') })`);
    assert.ok(Math.abs(rst.el - 210) > 20 && rst.inten < 10 && !rst.m1, `UE ↺ 复原失败: ${JSON.stringify(rst)}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_multidir_unclamped_rot_ue_reset_gpu_util.png'), cover2);
    encodeFramesToMp4(f2, path.join(VERIFY_DIR, '02_multidir_unclamped_rot_ue_reset_gpu_util.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);

    // ═══ 视频 #3: 点光/聚光 Enabled 彻底归零 + 24 帧微小移动(含赤道穿越)零突变平滑阴影 + 0 BindGroup ═══
    cdp.resetErrors();
    const f3 = [], p3 = async (n = 1) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f3.push(b); return b; };
    const pre = await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__, dirs = a.getSceneLights().filter((l) => l.type === 'directional');
      for (let i = 1; i < dirs.length; i += 1) a.deleteSceneLight(dirs[i].id);
      a.setMainDirectionalLight({ elevationDeg: 18, azimuthDeg: 35, intensity: 0.28 }); a.setSkyMode('off'); a.setThermalPacing('vsync_60'); a.activateLocalShadowPreset();
      const loc = a.getActiveLights(), ptIdx = loc.findIndex((l) => l.type === 'point'), spIdx = loc.findIndex((l) => l.type === 'spot');
      return { ptIdx, spIdx, pt: loc[ptIdx], sp: loc[spIdx] };
    })()`);
    assert.ok(pre.ptIdx >= 0 && pre.spIdx >= 0);
    await waitRaf(4); await p3(3);

    for (const [idx, name] of [[pre.ptIdx, 'PointLight'], [pre.spIdx, 'SpotLight']]) {
      await cdp.eval(`(() => { window.__FT_REAL_NANITE_API__.selectLight(${idx}); const b = document.querySelector('.ft-insp-body'); if (b) b.scrollTop = 180; })()`);
      await waitRaf(3);
      const onB = await p3(2);
      await cdp.eval(`(() => { const c = document.querySelector('[data-ft-insp-field="light.enabled"]'); c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitRaf(4);
      const offB = await p3(3);
      const st = roiDiffStats(decodePngRgb(onB), decodePngRgb(offB));
      const enAfter = await cdp.eval(`window.__FT_REAL_NANITE_API__.getActiveLights()[${idx}]?.enabled`);
      assert.ok(enAfter === false && (st.mean > 0.6 || st.maxRgb > 20), `${name} 取消 Enabled 未熄灭: en=${enAfter}, mean=${st.mean.toFixed(2)}, maxRgb=${st.maxRgb.toFixed(1)}`);
      await cdp.eval(`(() => { const c = document.querySelector('[data-ft-insp-field="light.enabled"]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitRaf(4); await p3(2);
    }

    await cdp.eval(`(() => { window.__FT_REAL_NANITE_API__.selectLight(${pre.ptIdx}); const b = document.querySelector('.ft-insp-body'); if (b) b.scrollTop = 170; window.__D165_BG_COUNT__ = 0; })()`);
    const dragImgs = []; let cover3 = null;
    for (let step = 0; step < 24; step += 1) {
      await cdp.eval(`(() => {
        const a = window.__FT_REAL_NANITE_API__, loc = a.getActiveLights();
        a.updateSceneLight(loc[${pre.ptIdx}].id, { position: [${(pre.pt.x + step * 0.06).toFixed(3)}, ${Math.max(1.2, pre.pt.y - 0.9 + step * 0.11).toFixed(3)}, ${pre.pt.z.toFixed(3)}] });
        if (${step} >= 14) a.updateSceneLight(loc[${pre.spIdx}].id, { position: [${(pre.sp.x - (step - 14) * 0.12).toFixed(3)}, ${pre.sp.y.toFixed(3)}, ${pre.sp.z.toFixed(3)}] });
      })()`);
      await waitRaf(2);
      const b = await p3(1);
      dragImgs.push(decodePngRgb(b));
      if (step === 12) cover3 = b;
    }
    const diffs = dragImgs.slice(1).map((im, i) => roiDiffStats(dragImgs[i], im).mean);
    const maxD = Math.max(...diffs), avgD = diffs.reduce((s, v) => s + v, 0) / diffs.length;
    const endSt = await cdp.eval(`({ bg: window.__D165_BG_COUNT__, sh: window.__FT_REAL_NANITE_API__.getAdditionalShadowStats() })`);
    assert.ok(maxD < 10.0 && avgD > 0.05, `点光 24 帧微移阴影突变或静止: max=${maxD.toFixed(2)}, avg=${avgD.toFixed(3)}`);
    assert.equal(endSt.bg, 0, `局部光拖拽期间禁止新建 BindGroup，实测 ${endSt.bg}`);

    fs.writeFileSync(path.join(VERIFY_DIR, '03_point_spot_enable_and_smooth_shadow_drag.png'), cover3);
    encodeFramesToMp4(f3, path.join(VERIFY_DIR, '03_point_spot_enable_and_smooth_shadow_drag.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);

    for (const base of ['01_minimal_showcase_and_ft_menu_zindex', '02_multidir_unclamped_rot_ue_reset_gpu_util', '03_point_spot_enable_and_smooth_shadow_drag']) {
      const mp4 = fs.readFileSync(path.join(VERIFY_DIR, `${base}.mp4`)), png = fs.readFileSync(path.join(VERIFY_DIR, `${base}.png`));
      assert.ok(mp4.length > 30000 && mp4.subarray(4, 8).toString('ascii') === 'ftyp', `${base}.mp4 异常`);
      assert.ok(png.readUInt32BE(16) === TARGET_W && png.readUInt32BE(20) === TARGET_H && png.length > 50000, `${base}.png 异常`);
    }
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc: browserProc, devServerProc: devProc, userDataDir: profileDir });
  }
});
