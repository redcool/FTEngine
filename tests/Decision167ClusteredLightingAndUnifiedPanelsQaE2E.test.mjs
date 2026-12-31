// Decision167ClusteredLightingAndUnifiedPanelsQaE2E.test.mjs — 决策 #167 Wave 2 双支 MP4 录屏红军终验（<=380L · 0 空 catch · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer,
} from './_shared/FtTestCdpHelper.mjs';
import { createFtPanelFrame } from '../editor/ui-core/FtPanelFrame.js';
import { createFtSliderRow, createFtToggleRow } from '../editor/ui-core/FtUiControls.js';
import { mountV0920HudControlFrame } from '../examples/v0920-helper/V0920HudControlFrame.js';
import { createV0920StatisticsPanel } from '../examples/v0920-helper/V0920StatisticsPanel.js';
import { createWebGpuTileLightCuller } from '../foundation/virtual-mesh/WebGpuTileLightCuller.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd167-verify');
const TARGET_W = 1440, TARGET_H = 810;

function encodeFramesToMp4(frameBuffers, outMp4Path, fps = 6) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d167-frames-'));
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

function buildThemeTriptychPng(bufSong, bufSlate, bufCeladon, outPngPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d167-tri-'));
  try {
    const p0 = path.join(tmpDir, 't0.png'), p1 = path.join(tmpDir, 't1.png'), p2 = path.join(tmpDir, 't2.png');
    fs.writeFileSync(p0, bufSong); fs.writeFileSync(p1, bufSlate); fs.writeFileSync(p2, bufCeladon);
    execFileSync('ffmpeg', [
      '-y', '-loglevel', 'error', '-i', p0, '-i', p1, '-i', p2,
      '-filter_complex', '[0:v]crop=480:810:0:0[a];[1:v]crop=480:810:480:0[b];[2:v]crop=480:810:960:0[c];[a][b][c]hstack=inputs=3',
      '-frames:v', '1', outPngPath,
    ], { stdio: 'pipe', timeout: 30000 });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function makeFakeDom() {
  const mk = (tag) => {
    const cls = new Set(), attrs = {};
    const node = {
      tagName: String(tag || 'div').toUpperCase(), id: '', className: '', textContent: '', value: '', type: '',
      checked: false, title: '', dataset: {}, style: {}, children: [], parentElement: null, parentNode: null, listeners: {},
      classList: { add: (...a) => a.forEach((c) => cls.add(c)), remove: (...a) => a.forEach((c) => cls.delete(c)), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute(k) { return attrs[k] ?? null; },
      appendChild(c) { if (c) { c.parentElement = this; c.parentNode = this; this.children.push(c); } return c; },
      insertBefore(c, ref) { if (!c) return c; c.parentElement = this; c.parentNode = this; const i = this.children.indexOf(ref); if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); return c; },
      append(...arr) { arr.forEach((c) => this.appendChild(c)); },
      remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((x) => x !== this); },
      addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); },
      removeEventListener(k, fn) { if (this.listeners[k]) this.listeners[k] = this.listeners[k].filter((f) => f !== fn); },
      querySelector(sel) {
        const find = (n) => { for (const c of (n.children || [])) { if ((sel === '.hud-body' && c.className.includes('hud-body')) || (sel === 'h1' && c.tagName === 'H1')) return c; const r = find(c); if (r) return r; } return null; };
        return find(this);
      },
      get firstChild() { return this.children[0] || null; },
    };
    return node;
  };
  const head = mk('head'), body = mk('body'), documentElement = mk('html');
  documentElement.append(head, body);
  const doc = {
    head, body, documentElement, listeners: {},
    createElement(t) { const n = mk(t); n.ownerDocument = doc; return n; },
    createElementNS(_ns, t) { const n = mk(t); n.ownerDocument = doc; return n; },
    getElementById(id) { const f = (n) => (n.id === id ? n : (n.children || []).reduce((r, c) => r || f(c), null)); return f(documentElement); },
    addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); },
    removeEventListener(k, fn) { if (this.listeners[k]) this.listeners[k] = this.listeners[k].filter((f) => f !== fn); },
  };
  head.ownerDocument = body.ownerDocument = documentElement.ownerDocument = doc;
  const win = { innerWidth: 1440, innerHeight: 810, addEventListener() {}, removeEventListener() {}, localStorage: { getItem: () => null, setItem() {} } };
  return { doc, win };
}

test('D167-QA-01: 根导出收口 + 全 editor/ 0 旧深蓝/0 innerHTML/0 收起/0 Emoji + 4 轮 +0/+0 + --release 0 B', async () => {
  // 1. 根导出与零静态引 editor/ 验证
  const rootSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.equal(/from\s+['"]\.\/editor\//.test(rootSrc), false, 'FTEngine/index.js 严禁静态引入 editor/');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./foundation/pbr-core'], './foundation/pbr-core/index.js');
  assert.equal(pkg.exports['./foundation/virtual-mesh'], './foundation/virtual-mesh/index.js');

  const rootMod = await import('../index.js');
  assert.equal(rootMod.CLUSTER_GRID_X, 32);
  assert.equal(rootMod.CLUSTER_GRID_Y, 18);
  assert.equal(rootMod.CLUSTER_GRID_Z, 24);
  assert.equal(rootMod.CLUSTER_VRAM_BYTES, 884736);
  assert.equal(typeof rootMod.WGSL_FT_CLUSTERED_LIGHT_LOOKUP, 'string');
  assert.equal(typeof rootMod.createDepthOnlyBoxLightSpec, 'function');
  assert.equal(rootMod.evalDepthOnlyBoxLightCpu({ position: [0, 0, 0], halfExtents: [4, 4, 4], intensity: 1.0 }, [0, 0, 0]).inside, true);

  // 2. 全 editor/ 目录（除 FtUiTokens.js）旧深蓝/亮紫 === 0 & TOTAL_EDITOR_INNERHTML === 0
  const reLegacy = /(#111829|#090e1a|#0b111e|#4b77f5|#a78bfa)/i;
  const badInnerHtml = new RegExp('\\.' + 'inner' + 'HTML\\s*[+]?=', 'g');
  let legacyHits = 0, totalInnerHtml = 0;
  const walkEditor = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkEditor(full);
      else if (/\.(js|mjs)$/.test(ent.name)) {
        const src = fs.readFileSync(full, 'utf8');
        const noC = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
        if (ent.name !== 'FtUiTokens.js' && reLegacy.test(src)) legacyHits += 1;
        const m = noC.match(badInnerHtml);
        if (m) totalInnerHtml += m.length;
      }
    }
  };
  walkEditor(path.join(ENGINE_ROOT, 'editor'));
  assert.equal(legacyHits, 0, '全 editor/（除 FtUiTokens.js）旧深蓝/亮紫孤岛色必须严格归零');
  assert.equal(totalInnerHtml, 0, '全 editor/ 必须严格 0 处 .innerHTML');

  // 3. 10 大主力面板严格 0 #0f172a / 0 中文「收起」按钮 / 0 彩色 Emoji
  const reEmoji = /[\u{1F300}-\u{1FAFF}]/u;
  for (const rel of [
    'editor/FtSceneOutlinerPanel.js', 'editor/FtInspectorPanel.js', 'editor/FtInspectorEntityViews.js',
    'editor/FtPostProcessInspectorView.js', 'editor/panels/FtQuickStatisticsPanel.js',
    'editor/FtPassProfilerOverlay.js', 'editor/FtFrameDebuggerPanel.js', 'editor/FtConfigEditorPanel.js',
    'examples/v0920-helper/V0920StatisticsPanel.js', 'examples/v0920-helper/V0920HudControlFrame.js',
  ]) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.equal(src.includes('#0f172a'), false, `${rel} 不得含 #0f172a`);
    assert.equal(/textContent\s*=\s*['"]收起['"]/.test(src), false, `${rel} 窗头不得残留中文「收起」按钮`);
    assert.equal(reEmoji.test(src), false, `${rel} 不得含彩色 Emoji`);
  }

  // 4. 4 轮 +0/+0 生命周期压测（FtPanelFrame / FtUiControls / V0920HudControlFrame / V0920StatisticsPanel / WebGpuTileLightCuller）
  globalThis.GPUBufferUsage ||= { UNIFORM: 64, COPY_DST: 8, STORAGE: 128 };
  globalThis.GPUTextureUsage ||= { TEXTURE_BINDING: 4, STORAGE_BINDING: 8, COPY_DST: 2 };
  let aliveGpu = 0;
  const mockDev = {
    createBuffer: () => { aliveGpu += 1; return { destroy: () => { aliveGpu -= 1; } }; },
    createTexture: () => { aliveGpu += 1; return { createView: () => ({}), destroy: () => { aliveGpu -= 1; } }; },
    createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}), queue: { writeBuffer: () => {}, writeTexture: () => {} },
  };
  for (let r = 0; r < 4; r += 1) {
    const { doc, win } = makeFakeDom();
    const pf = createFtPanelFrame({ container: doc.body, doc, windowObj: win, panelId: `p_${r}`, title: 'Test', icon: 'sliders' });
    const sl = createFtSliderRow({ doc, container: pf.body, label: 'Gain', value: 1, min: 0, max: 5, step: 0.1, defaultValue: 1 });
    const tg = createFtToggleRow({ doc, container: pf.body, label: 'On', checked: true });
    const hud = doc.createElement('div'); hud.id = 'hud';
    const b = doc.createElement('div'); b.className = 'hud-body'; hud.appendChild(b); doc.body.appendChild(hud);
    const hf = mountV0920HudControlFrame({ hudEl: hud, doc, windowObj: win });
    const st = createV0920StatisticsPanel({ doc, parent: doc.body, initiallyOpen: true });
    const culler = createWebGpuTileLightCuller({ device: mockDev });
    assert.equal(culler.getClusteredStats().vramBytes, 884736);
    sl.dispose?.(); tg.dispose?.(); pf.dispose(); hf.dispose(); hud.remove(); st.dispose(); culler.dispose();
    assert.equal(aliveGpu, 0, `第 ${r + 1} 轮 Clustered Culler GPU 资源泄漏: ${aliveGpu}`);
    assert.equal(doc.body.children.length, 0, `第 ${r + 1} 轮 DOM 残留`);
  }

  // 5. 跨仓 --release 0 B 物理剥离验证
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const relDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d167-rel-'));
  try {
    const src = path.join(relDir, 'game'), out = path.join(relDir, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor', 'ui-core'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d167');\n");
    for (const f of ['ui-core/FtPanelFrame.js', 'ui-core/FtUiControls.js', 'FtInspectorPanel.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(src, 'FTEngine', 'editor', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd167-qa', productName: 'FTEngine D167 QA', appIdentifier: 'com.feitu.d167', version: '0.19.0.0', semverVersion: '0.19.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally {
    fs.rmSync(relDir, { recursive: true, force: true });
  }
});

test('D167-QA-02: 隔离无锁 Chromium 实操录屏（2 支 1440×810 H.264 MP4 + 3 张高清图）', async () => {
  const chromeBin = findIsolatedBrowserExe();
  assert.ok(chromeBin, '未找到可用 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const port = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d167-chrome-'));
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
      source: `(() => { window.__D167_BG_COUNT__ = 0; const P = window.GPUDevice?.prototype; if (P && !P.__ftD167Patched) { const o = P.createBindGroup; P.createBindGroup = function(...a) { window.__D167_BG_COUNT__ += 1; return o.apply(this, a); }; P.__ftD167Patched = true; } })();`,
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
    await waitMs(400);

    // ═══ 视频 #1: 3D Clustered 32×18×24 照明与深度隔离 + 恒定 884,736 B / 0 Storage / 0 BindGroup ═══
    const f1 = [], p1 = async (n = 1) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f1.push(b); return b; };
    await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__;
      a.setAutoOrbit(false); a.setMainDirectionalLight({ elevationDeg: 18, azimuthDeg: 35, intensity: 0.28 });
      a.activateLocalShadowPreset();
      const base = a.getActiveLights()[1] || { x: 4, y: 5, z: -67 };
      a.addSceneLight({ type: 'point', position: [base.x - 11, base.y + 1.2, base.z + 5], radius: 26, color: [1.0, 0.45, 0.18], intensity: 16, falloff: 5 });
      a.addSceneLight({ type: 'point', position: [base.x + 7, base.y + 2.0, base.z - 14], radius: 30, color: [0.22, 0.95, 0.52], intensity: 15, falloff: 5 });
      a.statisticsPanel.open();
      a.closeOutliner(); a.closeInspector();
    })()`);
    assert.equal(await waitUntil(`Boolean(window.__FT_REAL_NANITE_API__.getSnapshot()?.stats?.clusteredLightStats && document.getElementById('st-clustered')?.textContent?.includes('3D Clustered'))`, 15000), true);
    await waitRaf(3);

    const clu = await cdp.eval(`(() => ({
      stats: window.__FT_REAL_NANITE_API__.getSnapshot()?.stats?.clusteredLightStats || null,
      hudTxt: document.getElementById('st-clustered')?.textContent || '',
      lightCnt: window.__FT_REAL_NANITE_API__.getActiveLights().length,
    }))()`);
    assert.equal(clu.stats?.mode, '3d_clustered', `必须运行在 3D Clustered 模式: ${JSON.stringify(clu)}`);
    assert.deepEqual(clu.stats?.gridDims, [32, 18, 24]);
    assert.equal(clu.stats?.clusterCount, 13824);
    assert.equal(clu.stats?.vramBytes, 884736);
    assert.equal(clu.stats?.storageBufferSlotsUsed, 0);
    assert.ok(clu.hudTxt.includes('3D Clustered') && clu.hudTxt.includes('32×18×24') && clu.hudTxt.includes('864 KB'), `Statistics 3D Clustered 文本异常: ${clu.hudTxt}`);
    assert.ok(clu.lightCnt >= 4);

    // 稳态漫游 + 局部光动态移动 20 帧，实锤 createBindGroup === 0
    await cdp.eval(`window.__D167_BG_COUNT__ = 0; window.__FT_REAL_NANITE_API__.setAutoOrbit(true);`);
    let cover1 = null;
    for (let s = 0; s < 20; s += 1) {
      await cdp.eval(`(() => {
        const a = window.__FT_REAL_NANITE_API__, loc = a.getActiveLights();
        if (loc[2]) a.updateSceneLight(loc[2].id, { position: [loc[2].x + ${(Math.sin(s * 0.35) * 0.35).toFixed(3)}, loc[2].y, loc[2].z] });
      })()`);
      await waitRaf(2);
      const b = await p1(1);
      if (s === 8) cover1 = b;
    }
    const bgCnt1 = await cdp.eval(`window.__D167_BG_COUNT__`);
    assert.equal(bgCnt1, 0, `3D Clustered 动态漫游与光源移动期间严禁新建 BindGroup，实测 ${bgCnt1}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_3d_clustered_lighting_and_depth_isolation.png'), cover1);
    encodeFramesToMp4(f1, path.join(VERIFY_DIR, '01_3d_clustered_lighting_and_depth_isolation.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);

    // ═══ 视频 #2: UE5 4 大面板同屏统一窗头 + 折叠/拖拽/重置 + Inspector 搜索/金↺ + 3 主题 0ms 同步换肤 ═══
    cdp.resetErrors();
    const f2 = [], p2 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f2.push(b); return b; };
    await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__;
      a.setAutoOrbit(false); a.setMainDirectionalLight({ elevationDeg: 24, azimuthDeg: 35, intensity: 3.4 });
      a.openOutliner(); a.openInspector(); a.selectDirectionalLight(); a.statisticsPanel.open();
      const sp = document.getElementById('ft-v0920-stats-panel');
      if (sp) { sp.style.left = '412px'; sp.style.top = '54px'; sp.style.right = 'auto'; }
    })()`);
    await waitRaf(4);

    // 1. 严核 4 大面板同屏统一 32px 窗头、[▾][↺][×] 顺序、0 中文收起、0 彩色 Emoji
    const pAudit = await cdp.eval(`(() => {
      const ids = ['#hud', '.ft-outl-win', '.ft-insp-win', '#ft-v0920-stats-panel'];
      return ids.map((sel) => {
        const el = document.querySelector(sel), hdr = el?.querySelector('[data-ft-frame-header="1"], [data-ft-panel-header="1"], .ft-pframe-hdr');
        const acts = Array.from(hdr?.querySelectorAll('button') || []).map((b) => b.textContent.trim());
        const r = hdr?.getBoundingClientRect();
        return { sel, ok: Boolean(el && hdr), h: r ? Math.round(r.height) : 0, acts, hasShouqi: (hdr?.textContent || '').includes('收起'), hasEmoji: /[\u{1F300}-\u{1FAFF}]/u.test(hdr?.textContent || '') };
      });
    })()`);
    for (const p of pAudit) {
      assert.ok(p.ok && p.h >= 31 && p.h <= 33 && !p.hasShouqi && !p.hasEmoji, `面板窗头规范失败: ${JSON.stringify(p)}`);
      assert.deepEqual(p.acts.slice(-3), ['▾', '↺', '×'], `${p.sel} 右侧按钮顺序须为 [▾][↺][×]: ${JSON.stringify(p.acts)}`);
    }
    const songBuf = await p2(3);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_ue5_4panels_unified_ops_and_3themes_sync.png'), songBuf);

    // 2. 折叠 ▾ -> 展开 ▸（#hud 与 Statistics）
    await cdp.eval(`document.querySelector('#hud [data-ft-frame-collapse="1"]').click(); document.querySelector('#ft-v0920-stats-panel [data-ft-frame-collapse="1"]').click();`);
    await waitMs(220);
    const colH = await cdp.eval(`({ hud: Math.round(document.getElementById('hud').getBoundingClientRect().height), st: Math.round(document.getElementById('ft-v0920-stats-panel').getBoundingClientRect().height) })`);
    assert.ok(colH.hud <= 38 && colH.st <= 38, `面板折叠后高度应 <=38px: ${JSON.stringify(colH)}`);
    await p2(2);
    await cdp.eval(`document.querySelector('#hud [data-ft-frame-collapse="1"]').click(); document.querySelector('#ft-v0920-stats-panel [data-ft-frame-collapse="1"]').click();`);
    await waitMs(220); await p2(2);

    // 3. 拖拽 Statistics 面板再点 ↺ 一键重置
    const dragRes = await cdp.eval(`(() => {
      const sp = document.getElementById('ft-v0920-stats-panel'), hdr = sp.querySelector('[data-ft-frame-header="1"]');
      const r0 = sp.getBoundingClientRect();
      hdr.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r0.left + 40, clientY: r0.top + 14, button: 0, pointerId: 1 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r0.left + 160, clientY: r0.top + 94, pointerId: 1 }));
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r0.left + 160, clientY: r0.top + 94, pointerId: 1 }));
      const r1 = sp.getBoundingClientRect();
      return { x0: Math.round(r0.left), y0: Math.round(r0.top), x1: Math.round(r1.left), y1: Math.round(r1.top) };
    })()`);
    assert.ok(Math.abs(dragRes.x1 - dragRes.x0) >= 60, `面板拖拽未生效: ${JSON.stringify(dragRes)}`);
    await p2(2);
    await cdp.eval(`document.querySelector('#ft-v0920-stats-panel [data-ft-frame-reset="1"]').click();`);
    await waitMs(180); await p2(2);
    await cdp.eval(`(() => { const sp = document.getElementById('ft-v0920-stats-panel'); if (sp) { sp.style.left = '412px'; sp.style.top = '54px'; sp.style.right = 'auto'; } })()`);

    // 4. Inspector 搜索过滤 + 金亮 ↺ 复原
    const inspRes = await cdp.eval(`(() => {
      const s = document.querySelector('[data-ft-insp-search="1"]');
      s.value = 'Intensity'; s.dispatchEvent(new Event('input', { bubbles: true }));
      const rows = Array.from(document.querySelectorAll('[data-ft-ctrl-row]'));
      const vis = rows.filter((r) => r.style.display !== 'none').length, hid = rows.length - vis;
      s.value = ''; s.dispatchEvent(new Event('input', { bubbles: true }));
      const inp = document.querySelector('[data-ft-insp-number="dirLight.intensity"]');
      inp.value = '12'; inp.dispatchEvent(new Event('input', { bubbles: true }));
      const rst = document.querySelector('[data-ft-insp-reset="dirLight.intensity"]');
      const modBefore = rst?.classList.contains('is-modified');
      return { vis, hid, modBefore };
    })()`);
    assert.ok(inspRes.vis >= 1 && inspRes.hid >= 1 && inspRes.modBefore, `Inspector 搜索/修改高亮失败: ${JSON.stringify(inspRes)}`);
    await p2(2);
    await cdp.eval(`document.querySelector('[data-ft-insp-reset="dirLight.intensity"]').click();`);
    await waitRaf(3); await p2(2);

    // 5. 3 套主题 0ms 同步换肤（玄墨天青 -> 极夜蓝 -> 青岚素墨 -> 玄墨天青）
    const readHdrBgs = () => cdp.eval(`['#hud','.ft-outl-win','.ft-insp-win','#ft-v0920-stats-panel'].map((s) => getComputedStyle(document.querySelector(s + ' [data-ft-frame-header="1"], ' + s + ' .ft-pframe-hdr')).backgroundColor)`);
    const bgSong = await readHdrBgs();
    assert.equal(new Set(bgSong).size, 1, `玄墨天青下 4 面板窗头底色不一致: ${JSON.stringify(bgSong)}`);

    await cdp.eval(`window.__FT_REAL_NANITE_API__.editorMenuRegistry.triggerItem('view_theme_studio_slate')`);
    await waitMs(120);
    const bgSlate = await readHdrBgs();
    assert.ok(new Set(bgSlate).size === 1 && bgSlate[0] !== bgSong[0], `极夜蓝同步换肤失败: ${JSON.stringify(bgSlate)}`);
    const slateBuf = await p2(3);

    await cdp.eval(`window.__FT_REAL_NANITE_API__.editorMenuRegistry.triggerItem('view_theme_celadon_mist')`);
    await waitMs(120);
    const bgCeladon = await readHdrBgs();
    assert.ok(new Set(bgCeladon).size === 1 && bgCeladon[0] !== bgSlate[0], `青岚素墨同步换肤失败: ${JSON.stringify(bgCeladon)}`);
    const celadonBuf = await p2(3);

    await cdp.eval(`window.__FT_REAL_NANITE_API__.editorMenuRegistry.triggerItem('view_theme_song_dunhuang')`);
    await waitMs(120); await p2(2);

    buildThemeTriptychPng(songBuf, slateBuf, celadonBuf, path.join(VERIFY_DIR, '03_3themes_sync_compare.png'));
    encodeFramesToMp4(f2, path.join(VERIFY_DIR, '02_ue5_4panels_unified_ops_and_3themes_sync.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);

    for (const mp4Name of ['01_3d_clustered_lighting_and_depth_isolation.mp4', '02_ue5_4panels_unified_ops_and_3themes_sync.mp4']) {
      const b = fs.readFileSync(path.join(VERIFY_DIR, mp4Name));
      assert.ok(b.length > 30000 && b.subarray(4, 8).toString('ascii') === 'ftyp', `${mp4Name} 异常`);
    }
    for (const pngName of ['01_3d_clustered_lighting_and_depth_isolation.png', '02_ue5_4panels_unified_ops_and_3themes_sync.png', '03_3themes_sync_compare.png']) {
      const b = fs.readFileSync(path.join(VERIFY_DIR, pngName));
      assert.ok(b.readUInt32BE(16) === TARGET_W && b.readUInt32BE(20) === TARGET_H && b.length > 50000, `${pngName} 异常`);
    }
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc: browserProc, devServerProc: devProc, userDataDir: profileDir });
  }
});
