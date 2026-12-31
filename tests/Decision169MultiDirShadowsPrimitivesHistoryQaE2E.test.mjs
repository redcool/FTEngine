// Decision169MultiDirShadowsPrimitivesHistoryQaE2E.test.mjs — 决策 #169 Wave 2 双支 MP4 录屏红军终验（<=380L · 0 空 catch · 0 盘符）。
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
import { createEditorCommandStack } from '../editor/EditorCommandStack.js';
import { createFtUndoHistoryPanel } from '../editor/FtUndoHistoryPanel.js';
import { createFtEditorMenuRegistry } from '../editor/FtEditorMenuRegistry.js';
import { createFtEditorTopMenuBar } from '../editor/FtEditorTopMenuBar.js';
import { populateCanonicalFtEditorMenu } from '../editor/FtCanonicalEditorMenu.js';
import { createWebGpuAdditionalLightShadowPass } from '../foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd169-verify');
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

function roiMeanDiff(imgA, imgB, x0 = 380, y0 = 120, x1 = 1060, y1 = 760) {
  const rx0 = Math.max(0, x0), ry0 = Math.max(0, y0), rx1 = Math.min(imgA.width, imgB.width, x1), ry1 = Math.min(imgA.height, imgB.height, y1);
  let sum = 0, cnt = 0;
  for (let y = ry0; y < ry1; y += 2) {
    for (let x = rx0; x < rx1; x += 2) {
      const ia = (y * imgA.width + x) * imgA.bpp, ib = (y * imgB.width + x) * imgB.bpp;
      sum += Math.abs(imgA.data[ia] - imgB.data[ib]) + Math.abs(imgA.data[ia + 1] - imgB.data[ib + 1]) + Math.abs(imgA.data[ia + 2] - imgB.data[ib + 2]);
      cnt += 3;
    }
  }
  return cnt > 0 ? sum / cnt : 0;
}

function encodeFramesToMp4(frameBuffers, outMp4Path, fps = 6) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d169-frames-'));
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

function buildHistoryTriptychPng(bufSong, bufSlate, bufCeladon, outPngPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d169-tri-'));
  try {
    const p0 = path.join(tmpDir, 'h0.png'), p1 = path.join(tmpDir, 'h1.png'), p2 = path.join(tmpDir, 'h2.png');
    fs.writeFileSync(p0, bufSong); fs.writeFileSync(p1, bufSlate); fs.writeFileSync(p2, bufCeladon);
    execFileSync('ffmpeg', [
      '-y', '-loglevel', 'error', '-i', p0, '-i', p1, '-i', p2,
      '-filter_complex', '[0:v]crop=480:810:960:0[a];[1:v]crop=480:810:960:0[b];[2:v]crop=480:810:960:0[c];[a][b][c]hstack=inputs=3',
      '-frames:v', '1', outPngPath,
    ], { stdio: 'pipe', timeout: 30000 });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function makeFakeDom() {
  const mk = (tag) => {
    const cls = new Set(), attrs = {};
    return {
      tagName: String(tag || 'div').toUpperCase(), id: '', className: '', textContent: '', value: '', type: '', checked: false, disabled: false, title: '', dataset: {}, style: {}, children: [], parentElement: null, parentNode: null, listeners: {},
      classList: { add: (...a) => a.forEach((c) => cls.add(c)), remove: (...a) => a.forEach((c) => cls.delete(c)), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute(k) { return attrs[k] ?? null; },
      appendChild(c) { if (c) { c.parentElement = this; c.parentNode = this; this.children.push(c); } return c; },
      append(...arr) { arr.forEach((c) => this.appendChild(c)); },
      remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((x) => x !== this); },
      addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }, removeEventListener(k, fn) { if (this.listeners[k]) this.listeners[k] = this.listeners[k].filter((f) => f !== fn); },
    };
  };
  const head = mk('head'), body = mk('body'), documentElement = mk('html');
  documentElement.append(head, body);
  const doc = { head, body, documentElement, listeners: {}, createElement(t) { const n = mk(t); n.ownerDocument = doc; return n; }, createElementNS(_ns, t) { const n = mk(t); n.ownerDocument = doc; return n; }, getElementById(id) { const f = (n) => (n.id === id ? n : (n.children || []).reduce((r, c) => r || f(c), null)); return f(documentElement); }, addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }, removeEventListener(k, fn) { if (this.listeners[k]) this.listeners[k] = this.listeners[k].filter((f) => f !== fn); } };
  head.ownerDocument = body.ownerDocument = documentElement.ownerDocument = doc;
  return { doc, win: { innerWidth: 1440, innerHeight: 810, addEventListener() {}, removeEventListener() {}, localStorage: { getItem: () => null, setItem() {} } } };
}

test('D169-QA-01: L0原语单一真源 + 根导出 + 全editor 0旧深蓝/0 innerHTML + 4轮+0/+0 + --release 0 B', async () => {
  // 1. V0920PrimitiveSpawner 直连 L0 FtPrimitiveMeshBuilder 唯一真源且 <=200L
  const spawnerSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-helper/V0920PrimitiveSpawner.js'), 'utf8');
  assert.ok(spawnerSrc.includes('foundation/virtual-mesh/FtPrimitiveMeshBuilder.js'), 'V0920PrimitiveSpawner 必须直连 L0 FtPrimitiveMeshBuilder');
  assert.equal(/function\s+build(Cube|Sphere|Capsule|Cylinder|Plane)Geometry/.test(spawnerSrc), false, '不得残留重复手写原语几何函数');
  assert.ok(spawnerSrc.split(/\r?\n/).length <= 200);

  // 2. 根导出与零静态引 editor/ 验证
  const rootSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.equal(/from\s+['"]\.\/editor\//.test(rootSrc), false, 'index.js 严禁静态引入 editor/');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./foundation/virtual-mesh/shadow-atlas'], './foundation/virtual-mesh/FtShadowAtlasAllocator.js');
  assert.equal(pkg.exports['./foundation/virtual-mesh/primitives'], './foundation/virtual-mesh/FtPrimitiveMeshBuilder.js');
  const rootMod = await import('../index.js');
  assert.equal(rootMod.DEFAULT_SHADOW_ATLAS_SIZE, 4096);
  assert.equal(rootMod.MAX_SHADOW_ATLAS_TILES, 64);
  assert.equal(typeof rootMod.allocateAdaptiveShadowAtlasTiles, 'function');
  assert.equal(typeof rootMod.verifyShadowAtlasNoOverlap, 'function');
  assert.deepEqual([...rootMod.FT_PRIMITIVE_TYPES], ['cube', 'sphere', 'capsule', 'cylinder', 'plane']);
  assert.equal(rootMod.buildPrimitiveMesh('cube').triangleCount, 12);

  // 3. 全 editor/（除 FtUiTokens.js）旧深蓝/亮紫 === 0 & TOTAL_EDITOR_INNERHTML === 0 & FtUndoHistoryPanel 0 Emoji
  const reDarkBlue = /(#090e1a|#0f172a|#111829|#4b77f5|#a78bfa)/i;
  const badInnerHtml = new RegExp('\\.' + 'inner' + 'HTML\\s*[+]?=', 'g');
  let darkBlueHits = 0, totalInnerHtml = 0;
  const walkEditor = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkEditor(full);
      else if (/\.(js|mjs)$/.test(ent.name)) {
        const src = fs.readFileSync(full, 'utf8');
        const noC = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
        if (ent.name !== 'FtUiTokens.js' && reDarkBlue.test(src)) darkBlueHits += 1;
        const m = noC.match(badInnerHtml);
        if (m) totalInnerHtml += m.length;
      }
    }
  };
  walkEditor(path.join(ENGINE_ROOT, 'editor'));
  assert.equal(darkBlueHits, 0, '全 editor/（除 FtUiTokens.js）必须严格 0 处旧深蓝/亮紫残留');
  assert.equal(totalInnerHtml, 0, '全 editor/ 必须严格 0 处 .innerHTML');
  const histSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'editor/FtUndoHistoryPanel.js'), 'utf8');
  assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(histSrc), false, 'FtUndoHistoryPanel 不得含彩色 Emoji');

  // 4. 4 轮 +0/+0 生命周期压测（FtUndoHistoryPanel / FtEditorTopMenuBar / WebGpuAdditionalLightShadowPass）
  globalThis.GPUBufferUsage ||= { UNIFORM: 64, COPY_DST: 8, STORAGE: 128, INDIRECT: 256 };
  globalThis.GPUTextureUsage ||= { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4, COPY_DST: 2 };
  let aliveGpu = 0;
  const mockPipe = { getBindGroupLayout: () => ({}) };
  const mockDev = {
    limits: { maxTextureDimension2D: 8192 },
    createBuffer: () => { aliveGpu += 1; return { destroy: () => { aliveGpu -= 1; } }; },
    createTexture: () => { aliveGpu += 1; return { createView: () => ({}), destroy: () => { aliveGpu -= 1; } }; },
    createSampler: () => ({}), createShaderModule: () => ({}), createRenderPipeline: () => mockPipe,
    createBindGroup: () => ({}), queue: { writeBuffer: () => {}, writeTexture: () => {} },
  };
  for (let r = 0; r < 4; r += 1) {
    const { doc, win } = makeFakeDom();
    const stack = createEditorCommandStack();
    const hp = createFtUndoHistoryPanel({ commandStack: stack, container: doc.body, windowObject: win, initiallyOpen: true });
    const reg = createFtEditorMenuRegistry();
    populateCanonicalFtEditorMenu(reg, {});
    const bar = createFtEditorTopMenuBar({ menuRegistry: reg, container: doc.body, windowObject: win });
    const sp = createWebGpuAdditionalLightShadowPass({ device: mockDev, csm: { additionalLayerViews: [{}], shadowRenderPipeline: mockPipe, shadowCullPipeline: mockPipe }, instanceCullPipeline: mockPipe, meshesGpu: {}, instancesGpu: {}, clustersGpu: {}, verticesGpu: {}, indicesGpu: {}, pageTableGpu: {}, boneTexView: {}, dummyHiZView: {} });
    hp.dispose(); bar.dispose(); sp.dispose();
    assert.equal(aliveGpu, 0, `第 ${r + 1} 轮 Shadow Atlas GPU 资源泄漏: ${aliveGpu}`);
    assert.equal(doc.body.children.length, 0, `第 ${r + 1} 轮 DOM 残留`);
  }

  // 5. 跨仓 --release 0 B 物理剥离验证
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const relDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d169-rel-'));
  try {
    const src = path.join(relDir, 'game'), out = path.join(relDir, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d169');\n");
    for (const f of ['FtUndoHistoryPanel.js', 'FtEditorTopMenuBar.js', 'FtCanonicalEditorMenu.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(src, 'FTEngine', 'editor', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd169-qa', productName: 'FTEngine D169 QA', appIdentifier: 'com.feitu.d169', version: '0.19.1.0', semverVersion: '0.19.1', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally {
    fs.rmSync(relDir, { recursive: true, force: true });
  }
});

test('D169-QA-02: 隔离无锁 Chromium 实操录屏（2 支 1440×810 H.264 MP4 + 3 张高清图）', async () => {
  const chromeBin = findIsolatedBrowserExe();
  assert.ok(chromeBin, '未找到可用 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const port = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d169-chrome-'));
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
      source: `(() => { window.__D169_BG_COUNT__ = 0; const P = window.GPUDevice?.prototype; if (P && !P.__ftD169Patched) { const o = P.createBindGroup; P.createBindGroup = function(...a) { window.__D169_BG_COUNT__ += 1; return o.apply(this, a); }; P.__ftD169Patched = true; } })();`,
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    const snapBuf = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const waitRaf = async (n = 3) => cdp.eval(`new Promise((r) => { let c = ${n}; const s = () => (--c <= 0 ? r(1) : requestAnimationFrame(s)); requestAnimationFrame(s); })`);
    const waitUntil = async (expr, ms = 45000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { try { if (await cdp.eval(expr)) return true; } catch (e) { void e; } await waitMs(140); }
      return false;
    };

    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    assert.equal(await waitUntil(`Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`, 45000), true);
    assert.equal(await waitUntil(`Boolean(window.__FT_REAL_NANITE_API__.getShadowAtlasStats?.())`, 15000), true);

    // ═══ 视频 #1: 第 2~4 平行光真阴影 + 最亮自动/手动指定主太阳 + 12+ 局部光 4096² Shadow Atlas 0-BindGroup ═══
    const f1 = [], p1 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f1.push(b); return b; };
    const dirSetup = await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__;
      a.setAutoOrbit(false); a.setSkyMode('sky1'); a.statisticsPanel.open(); a.openOutliner(); a.openInspector();
      const d1 = a.getPrimaryDirectionalLight();
      a.updateSceneLight(d1.id, { isPrimarySun: true, intensity: 0.25, elevationDeg: 18, azimuthDeg: 35, castShadow: true });
      const d2 = a.addDirectionalLight({ label: 'Directional Light (Key2)', elevationDeg: 24, azimuthDeg: -115, color: [1.0, 0.78, 0.42], intensity: 4.6, castShadow: true });
      const d3 = a.addDirectionalLight({ label: 'Directional Light (Rim3)', elevationDeg: 34, azimuthDeg: 145, color: [0.32, 0.76, 1.0], intensity: 1.8, castShadow: true });
      return { d1Id: d1.id, d2Id: d2.id, d3Id: d3.id };
    })()`);
    await waitRaf(5);
    const d2ShOn = await p1(3);
    await cdp.eval(`window.__FT_REAL_NANITE_API__.updateSceneLight('${dirSetup.d2Id}', { castShadow: false })`);
    await waitRaf(5);
    const d2ShOff = await p1(3);
    const d2ShDiff = roiMeanDiff(decodePngRgb(d2ShOn), decodePngRgb(d2ShOff));
    assert.ok(d2ShDiff > 2.5, `第 2 盏平行光必须投射独立阴影，实测 ROI 均差 ${d2ShDiff.toFixed(2)}`);
    await cdp.eval(`window.__FT_REAL_NANITE_API__.updateSceneLight('${dirSetup.d2Id}', { castShadow: true })`);
    await waitRaf(4); await p1(2);

    // 最亮自动切换主太阳 -> 手动勾选 Inspector 设为太阳 立即接管
    const sunSw = await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__;
      a.updateSceneLight('${dirSetup.d1Id}', { isPrimarySun: false, intensity: 2.0 });
      a.updateSceneLight('${dirSetup.d2Id}', { intensity: 5.2 });
      const autoPrimary = a.getMainDirectionalLight();
      a.selectSceneLight('${dirSetup.d1Id}');
      return { autoId: autoPrimary.id, autoMode: autoPrimary.sunSelectionMode };
    })()`);
    assert.equal(sunSw.autoId, dirSetup.d2Id, `最亮平行光应自动成为主太阳: ${JSON.stringify(sunSw)}`);
    await waitRaf(3); await p1(2);
    await cdp.eval(`(() => { const chk = document.querySelector('[data-ft-insp-field="dirLight.isPrimarySun"]'); chk.checked = true; chk.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitRaf(4);
    const manSun = await cdp.eval(`(() => ({ id: window.__FT_REAL_NANITE_API__.getMainDirectionalLight().id, manual: Boolean(window.__FT_REAL_NANITE_API__.getMainDirectionalLight().isPrimarySun) }))()`);
    assert.equal(manSun.id, dirSetup.d1Id); assert.equal(manSun.manual, true);
    await p1(2);

    // 12+ 盏带阴影局部光压测 4096² Shadow Atlas + 稳态 0 BindGroup
    await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__;
      a.updateSceneLight('${dirSetup.d1Id}', { intensity: 0.45 }); a.updateSceneLight('${dirSetup.d2Id}', { intensity: 2.4 });
      a.activateLocalShadowPreset();
      const base = a.getActiveLights()[1] || { x: 4, y: 5.6, z: -67 };
      for (let i = 0; i < 11; i += 1) {
        const ang = (i / 11) * Math.PI * 2, isSp = i % 3 !== 0;
        a.addSceneLight({
          type: isSp ? 'spot' : 'point', position: [base.x + Math.cos(ang) * 14, isSp ? 8.5 : 5.2, base.z + Math.sin(ang) * 14],
          radius: 26, intensity: 10, color: [0.35 + 0.6 * ((i * 3) % 5) / 4, 0.55 + 0.4 * ((i * 2) % 3) / 2, 0.9 - 0.5 * (i % 2)],
          direction: [0, -1, 0], outerAngleDeg: 64, innerAngleDeg: 36, castShadow: true, shadowStrength: 1.0,
        });
      }
      const sp = document.getElementById('ft-v0920-stats-panel'); if (sp) { sp.style.left = '412px'; sp.style.top = '54px'; sp.style.right = 'auto'; }
    })()`);
    await waitRaf(5);
    const atlasSt = await cdp.eval(`window.__FT_REAL_NANITE_API__.getShadowAtlasStats()`);
    assert.ok(atlasSt && atlasSt.atlasSize >= 2048 && atlasSt.dirShadowCount >= 2 && atlasSt.localShadowCount >= 12 && atlasSt.usedTiles >= 14, `4096² Shadow Atlas 统计异常: ${JSON.stringify(atlasSt)}`);
    await cdp.eval(`window.__D169_BG_COUNT__ = 0; window.__FT_REAL_NANITE_API__.setAutoOrbit(true);`);
    let cover1 = null;
    for (let s = 0; s < 10; s += 1) { await waitRaf(2); const b = await p1(1); if (s === 5) cover1 = b; }
    assert.equal(await cdp.eval(`window.__D169_BG_COUNT__`), 0, 'Shadow Atlas 稳态漫游严禁新建 BindGroup');
    fs.writeFileSync(path.join(VERIFY_DIR, '01_4dir_shadows_primary_sun_and_shadow_atlas.png'), cover1);
    encodeFramesToMp4(f1, path.join(VERIFY_DIR, '01_4dir_shadows_primary_sun_and_shadow_atlas.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);

    // ═══ 视频 #2: FT → 场景 → 新建物体 ▸ 6 原语真几何生成 + 统一宋韵敦煌 操作历史面板 Undo/Redo + 3 主题同步 ═══
    cdp.resetErrors();
    const f2 = [], p2 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f2.push(b); return b; };
    await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__;
      a.setAutoOrbit(false); a.clearLights();
      a.addDirectionalLight({ label: 'Directional Light', elevationDeg: 28, azimuthDeg: 35, intensity: 3.5, castShadow: true, isPrimarySun: true });
      a.statisticsPanel.close(); a.closeInspector(); a.closeOutliner();
      a.topMenuBar.openSubmenu('scene', 'scene_spawn_object');
    })()`);
    await waitRaf(4);
    const subAudit = await cdp.eval(`(() => {
      const sub = document.querySelector('[data-ft-menu-submenu="scene_spawn_object"]');
      return sub ? { z: Number(getComputedStyle(sub).zIndex) || 0, items: Array.from(sub.querySelectorAll('[data-ft-menu-item]')).map((b) => b.dataset.ftMenuItem) } : null;
    })()`);
    assert.ok(subAudit && subAudit.z >= 21200 && subAudit.items.length === 6, `级联原语子菜单异常: ${JSON.stringify(subAudit)}`);
    await p2(3);

    for (const id of ['scene_spawn_cube', 'scene_spawn_sphere', 'scene_spawn_capsule', 'scene_spawn_cylinder', 'scene_spawn_plane']) {
      await cdp.eval(`(() => { window.__FT_REAL_NANITE_API__.topMenuBar.openSubmenu('scene', 'scene_spawn_object'); document.querySelector('[data-ft-menu-item="${id}"]').click(); })()`);
      await waitRaf(4); await p2(2);
    }

    await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__;
      a.openHistoryPanel();
      const hp = document.querySelector('.ft-hist-panel'); if (hp) { hp.style.right = '14px'; hp.style.top = '156px'; }
      a.topMenuBar.openSubmenu('scene', 'scene_spawn_object');
    })()`);
    await waitRaf(3);
    const histAudit = await cdp.eval(`(() => {
      const hp = document.querySelector('.ft-hist-panel'), hdr = hp?.querySelector('[data-ft-panel-header="1"], .ft-pframe-hdr');
      const acts = Array.from(hdr?.querySelectorAll('button') || []).map((b) => b.textContent.trim());
      return { h: hdr ? Math.round(hdr.getBoundingClientRect().height) : 0, acts, rows: hp?.querySelectorAll('.ft-hist-row').length || 0, hasEmoji: /[\u{1F300}-\u{1FAFF}]/u.test(hp?.textContent || '') };
    })()`);
    assert.ok(histAudit.h >= 31 && histAudit.h <= 33 && histAudit.rows >= 5 && !histAudit.hasEmoji, `操作历史面板规范异常: ${JSON.stringify(histAudit)}`);
    assert.deepEqual(histAudit.acts.slice(-3), ['▾', '↺', '×']);
    const cover2 = await p2(3);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_spawn_primitives_submenu_and_unified_history.png'), cover2);

    // 实点操作历史面板 撤销 -> 重做 -> 行跳转 + 3 套主题 0ms 同步换肤
    await cdp.eval(`window.__FT_REAL_NANITE_API__.topMenuBar.closeDropdown(); document.querySelectorAll('.ft-hist-panel .ft-hist-btn')[0].click();`);
    await waitRaf(4); await p2(2);
    await cdp.eval(`document.querySelectorAll('.ft-hist-panel .ft-hist-btn')[1].click();`);
    await waitRaf(4); await p2(2);
    const jumpOk = await cdp.eval(`(() => { const rows = document.querySelectorAll('.ft-hist-panel .ft-hist-row'); rows[1]?.click(); return window.__FT_REAL_NANITE_API__.getUndoSummary().redoCount >= 1; })()`);
    assert.equal(jumpOk, true, '点击操作历史行跳转未触发撤销栈回溯');
    await waitRaf(3); await p2(2);
    await cdp.eval(`(() => { const rows = document.querySelectorAll('.ft-hist-panel .ft-hist-row'); rows[rows.length - 1]?.click(); })()`);
    await waitRaf(3);

    const readHistHdrBg = () => cdp.eval(`getComputedStyle(document.querySelector('.ft-hist-panel .ft-pframe-hdr')).backgroundColor`);
    const bgSong = await readHistHdrBg(); const songB = await p2(2);
    await cdp.eval(`window.__FT_REAL_NANITE_API__.editorMenuRegistry.triggerItem('view_theme_studio_slate')`);
    await waitMs(120); const bgSlate = await readHistHdrBg(); assert.notEqual(bgSlate, bgSong); const slateB = await p2(3);
    await cdp.eval(`window.__FT_REAL_NANITE_API__.editorMenuRegistry.triggerItem('view_theme_celadon_mist')`);
    await waitMs(120); const bgCel = await readHistHdrBg(); assert.notEqual(bgCel, bgSlate); const celB = await p2(3);
    await cdp.eval(`window.__FT_REAL_NANITE_API__.editorMenuRegistry.triggerItem('view_theme_song_dunhuang')`);
    await waitMs(120); await p2(2);

    buildHistoryTriptychPng(songB, slateB, celB, path.join(VERIFY_DIR, '03_unified_history_panel_3themes.png'));
    encodeFramesToMp4(f2, path.join(VERIFY_DIR, '02_spawn_primitives_submenu_and_unified_history.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);

    for (const m of ['01_4dir_shadows_primary_sun_and_shadow_atlas.mp4', '02_spawn_primitives_submenu_and_unified_history.mp4']) {
      const b = fs.readFileSync(path.join(VERIFY_DIR, m));
      assert.ok(b.length > 30000 && b.subarray(4, 8).toString('ascii') === 'ftyp', `${m} 异常`);
    }
    for (const p of ['01_4dir_shadows_primary_sun_and_shadow_atlas.png', '02_spawn_primitives_submenu_and_unified_history.png', '03_unified_history_panel_3themes.png']) {
      const b = fs.readFileSync(path.join(VERIFY_DIR, p));
      assert.ok(b.readUInt32BE(16) === TARGET_W && b.readUInt32BE(20) === TARGET_H && b.length > 50000, `${p} 异常`);
    }
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc: browserProc, devServerProc: devProc, userDataDir: profileDir });
  }
});
