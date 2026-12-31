// Decision170HierarchyInspectorGizmosQaE2E.test.mjs — 决策 #170 Wave 2 红军终验与双支 1440×810 H.264 MP4 实操录屏（<=380L）。
// 覆盖：1) FtGizmoSettingsStore 直连 L0 单一真源 + 根导出(0 静态引 editor/) + 全 editor 静态归零 + 4 轮 +0/+0 + --release 0 B；
//       2) 隔离无锁 WebGPU Chromium 实录 2 支 MP4 + 3 张高清图（多级层次纯灰度连带 + GameObject/Components + 视角球收缩 + Gizmos 设置面板 + 3 主题同步）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  SafeCdpClient, findIsolatedBrowserExe, findFreePort,
  waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer,
} from './_shared/FtTestCdpHelper.mjs';
import * as rootPkg from '../index.js';
import * as l0Gizmo from '../foundation/scene-graph/FtGizmoSettingsSpec.js';
import * as edGizmo from '../editor/FtGizmoSettingsStore.js';
import {
  createFtGizmoSettingsPanel, createFtSceneOrientationGizmo,
  createFtSceneOutlinerPanel, createFtInspectorPanel, createEditorPanelWindowManager,
} from '../editor/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd170-verify');

function decodePngRgb(buf) {
  let off = 8, w = 0, h = 0; const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off), t = buf.toString('ascii', off + 4, off + 8);
    if (t === 'IHDR') { w = buf.readUInt32BE(off + 8); h = buf.readUInt32BE(off + 12); }
    else if (t === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
    else if (t === 'IEND') break;
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), bpp = Math.round(raw.length / h - 1) / w, st = w * bpp, out = new Uint8Array(w * h * 3), p = new Uint8Array(st);
  const paeth = (a, b, c) => { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c); };
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (st + 1)], r0 = y * (st + 1) + 1, cur = new Uint8Array(st);
    for (let i = 0; i < st; i += 1) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = p[i], c = i >= bpp ? p[i - bpp] : 0, v = raw[r0 + i];
      cur[i] = (f === 1 ? v + a : f === 2 ? v + b : f === 3 ? v + ((a + b) >> 1) : f === 4 ? v + paeth(a, b, c) : v) & 255;
    }
    p.set(cur);
    for (let x = 0; x < w; x += 1) { out[(y * w + x) * 3] = cur[x * bpp]; out[(y * w + x) * 3 + 1] = cur[x * bpp + 1]; out[(y * w + x) * 3 + 2] = cur[x * bpp + 2]; }
  }
  return { w, h, rgb: out };
}

function roiDiffMean(imgA, imgB, x0 = 330, y0 = 120, x1 = 1040, y1 = 740) {
  let sum = 0, n = 0;
  for (let y = y0; y < y1; y += 3) {
    for (let x = x0; x < x1; x += 3) {
      const k = (y * imgA.w + x) * 3;
      sum += (Math.abs(imgA.rgb[k] - imgB.rgb[k]) + Math.abs(imgA.rgb[k + 1] - imgB.rgb[k + 1]) + Math.abs(imgA.rgb[k + 2] - imgB.rgb[k + 2])) / 3;
      n += 1;
    }
  }
  return sum / Math.max(1, n);
}

function encodeFramesToMp4(frames, outMp4Path, fps = 6) {
  fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d170-mp4-'));
  try {
    frames.forEach((b, idx) => fs.writeFileSync(path.join(tmpDir, `f_${String(idx + 1).padStart(3, '0')}.png`), b));
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(tmpDir, 'f_%03d.png'), '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', outMp4Path], { stdio: 'pipe' });
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
}

function makeMiniDom() {
  const mkLs = () => {
    const m = new Map();
    return { add: (t, f) => { if (!m.has(t)) m.set(t, new Set()); m.get(t).add(f); }, remove: (t, f) => m.get(t)?.delete(f), count: () => [...m.values()].reduce((a, s) => a + s.size, 0) };
  };
  let docRef = null;
  const mkEl = (tag) => {
    const cls = new Set(), attrs = {};
    return {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', checked: false, disabled: false, title: '', textContent: '', dataset: {},
      children: [], parentNode: null, ownerDocument: docRef, style: { cssText: '', display: '', left: '', top: '', right: '', bottom: '', paddingLeft: '' },
      get className() { return [...cls].join(' '); }, set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
      classList: { add: (...a) => a.forEach((c) => c && cls.add(c)), remove: (...a) => a.forEach((c) => cls.delete(c)), toggle: (c, f) => { const on = f === undefined ? !cls.has(c) : Boolean(f); if (on) cls.add(c); else cls.delete(c); return on; }, contains: (c) => cls.has(c) },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null, get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      append(...ns) { for (const n of ns) if (n) this.appendChild(n); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }), addEventListener() {}, removeEventListener() {},
    };
  };
  const head = mkEl('head'), body = mkEl('body'), html = mkEl('html'), winLs = mkLs(), store = new Map();
  docRef = { documentElement: html, head, body, querySelectorAll: () => [], createElement: (t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; }, createElementNS: (_ns, t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; }, getElementById: () => null };
  html.ownerDocument = head.ownerDocument = body.ownerDocument = docRef;
  const win = { document: docRef, innerWidth: 1440, innerHeight: 810, localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }, addEventListener: (t, f) => winLs.add(t, f), removeEventListener: (t, f) => winLs.remove(t, f), listenerCount: () => winLs.count() };
  return { doc: docRef, win, body };
}

test('D170-QA-01: L0 Gizmo 单一真源 + 根导出(0静态引editor) + 全editor静态归零 + 4轮+0/+0 + --release 0 B', async () => {
  // 1. FtGizmoSettingsStore 直连 L0 FtGizmoSettingsSpec 单一真源
  const storeSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'editor/FtGizmoSettingsStore.js'), 'utf8');
  assert.ok(storeSrc.includes("from '../foundation/scene-graph/FtGizmoSettingsSpec.js'"), 'FtGizmoSettingsStore 必须直连 L0 FtGizmoSettingsSpec');
  assert.ok(storeSrc.split(/\r?\n/).length <= 165, 'FtGizmoSettingsStore 应精简至 <=165L');
  assert.equal(edGizmo.FT_GIZMO_SETTINGS_SCHEMA, l0Gizmo.FT_GIZMO_SETTINGS_SCHEMA);
  assert.equal(edGizmo.createDefaultFtGizmoSettings, l0Gizmo.createDefaultFtGizmoSettings);
  assert.equal(edGizmo.normalizeFtGizmoSettings, l0Gizmo.normalizeFtGizmoSettings);
  assert.equal(edGizmo.resolveFtGizmoCategoryStyle, l0Gizmo.resolveFtGizmoCategoryStyle);

  // 2. 根导出收口与严禁静态引入 editor/
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.equal(/from\s+['"]\.\/editor/.test(indexSrc), false, 'FTEngine/index.js 严禁静态引入 editor/');
  for (const sym of ['FT_HIERARCHY_NODE_SCHEMA', 'buildFtHierarchyTreeSnapshot', 'computeActiveInHierarchyMap', 'flattenFtHierarchySnapshot', 'FT_GIZMO_SETTINGS_SCHEMA', 'createDefaultFtGizmoSettings', 'normalizeFtGizmoSettings', 'resolveFtGizmoCategoryStyle']) {
    assert.ok(rootPkg[sym] !== undefined, `FTEngine/index.js 缺少根导出: ${sym}`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./foundation/scene-graph'], './foundation/scene-graph/index.js');
  assert.equal(pkg.exports['./foundation/scene-graph/hierarchy'], './foundation/scene-graph/FtHierarchyNodeSnapshot.js');
  assert.equal(pkg.exports['./foundation/scene-graph/gizmo-settings'], './foundation/scene-graph/FtGizmoSettingsSpec.js');

  // 3. 全 editor/ 静态红线归零审计
  const walkJs = (dir, out = []) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walkJs(p, out); else if (/\.(?:js|mjs)$/.test(e.name)) out.push(p); } return out; };
  const badInnerHtml = new RegExp('\\.' + 'inner' + 'HTML\\b');
  const legacyBlueRe = /#(?:090f1c|090e1a|111829|38bdf8|4b77f5|a78bfa|0f172a)\b/gi;
  let totalInnerHtml = 0, legacyBlueHits = 0, quickSelectHits = 0, pillHits = 0;
  for (const f of walkJs(path.join(ENGINE_ROOT, 'editor'))) {
    const src = fs.readFileSync(f, 'utf8');
    const nc = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    if (badInnerHtml.test(nc)) totalInnerHtml += 1;
    if (!f.endsWith('FtUiTokens.js') && legacyBlueRe.test(nc)) legacyBlueHits += 1;
    if (nc.includes('场景对象快速选择')) quickSelectHits += 1;
    if (nc.includes('ft-outl-pill')) pillHits += 1;
  }
  assert.equal(totalInnerHtml, 0, 'TOTAL_EDITOR_INNERHTML 必须严格为 0');
  assert.equal(legacyBlueHits, 0, '除 FtUiTokens.js 外全 editor/ 旧深蓝/亮蓝字面量必须为 0');
  assert.equal(quickSelectHits, 0, 'QUICK_SELECT_HITS 必须严格为 0');
  assert.equal(pillHits, 0, 'OUTLINER_STATUS_PILL_HITS 必须严格为 0');

  // 4. 4 轮挂载销毁 +0/+0
  const env = makeMiniDom(), baseNodes = env.body.children.length;
  for (let r = 0; r < 4; r += 1) {
    const wm = createEditorPanelWindowManager({ windowObj: env.win, persistLayout: false });
    const st = edGizmo.createFtGizmoSettingsStore({ windowObj: env.win, persist: false });
    const gp = createFtGizmoSettingsPanel({ container: env.body, windowObj: env.win, windowManager: wm, store: st });
    const og = createFtSceneOrientationGizmo({ container: env.body, windowObj: env.win, persistCollapsed: false });
    const ol = createFtSceneOutlinerPanel({ container: env.body, windowObj: env.win, windowManager: wm, initiallyOpen: true });
    const ip = createFtInspectorPanel({ container: env.body, windowObj: env.win, windowManager: wm, initiallyOpen: true });
    gp.dispose(); og.dispose(); ol.dispose(); ip.dispose(); wm.dispose(); st.dispose();
  }
  assert.equal(env.body.children.length, baseNodes);
  assert.equal(env.win.listenerCount(), 0);

  // 5. 跨仓 --release 0 B 剥离 editor/ 且保留 L0 新契约
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d170-qa-rel-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'foundation', 'scene-graph'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { FT_HIERARCHY_NODE_SCHEMA } from './FTEngine/foundation/scene-graph/FtHierarchyNodeSnapshot.js'; console.log(FT_HIERARCHY_NODE_SCHEMA);\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtGizmoSettingsStore.js'), path.join(src, 'FTEngine/editor/FtGizmoSettingsStore.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'foundation/scene-graph/FtHierarchyNodeSnapshot.js'), path.join(src, 'FTEngine/foundation/scene-graph/FtHierarchyNodeSnapshot.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'foundation/scene-graph/FtGizmoSettingsSpec.js'), path.join(src, 'FTEngine/foundation/scene-graph/FtGizmoSettingsSpec.js'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd170-qa', productName: 'FTEngine D170', appIdentifier: 'com.feitu.d170qa', version: '0.20.0.0', semverVersion: '0.20.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/editor')), false, '--release 必须 0 B 物理剥离 editor/');
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/foundation/scene-graph/FtGizmoSettingsSpec.js')), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

test('D170-QA-02: 隔离无锁 Chromium 实录 2 支 1440×810 H.264 MP4 + 3 张高清留档图', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '未找到隔离 Chromium/Edge 浏览器');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d170-chrome-'));
  let srv = null, chrome = null, cdp = null;
  try {
    srv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples/dev-server.mjs'), '--port', String(srvPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
    await waitHttpOk(`http://127.0.0.1:${srvPort}/__ft_health`, 15000);
    chrome = spawn(browserExe, [`--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`, '--no-first-run', '--no-default-browser-check', '--headless=new', '--window-size=1440,810', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--disable-frame-rate-limit', '--disable-gpu-vsync', 'about:blank'], { stdio: 'ignore' });
    cdp = new SafeCdpClient(await waitForCdpPageWsUrl(cdpPort, 20000));
    await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });

    const waitUntil = async (expr, ms = 45000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await cdp.eval(expr)) return true; } catch (e) { void e; } await waitMs(140); } return false; };
    const waitRaf = (n = 3) => cdp.eval(`new Promise((r) => { let k = ${n}; const s = () => (--k <= 0 ? r(1) : requestAnimationFrame(s)); requestAnimationFrame(s); })`);
    const snapBuf = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');

    // ═══ 视频 #1: 多级父子层次大纲折叠 + 禁用纯灰度连带切光 + GameObject/Components 纯净 Inspector + Add Component ═══
    const f1 = [], p1 = async (n = 3) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f1.push(b); return b; };
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${srvPort}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    assert.equal(await waitUntil(`Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`, 45000), true);
    await cdp.eval(`(() => {
      localStorage.removeItem('ft.editor.orientationGizmoCollapsed'); localStorage.removeItem('ft.editor.gizmoSettings.v1');
      const a = window.__FT_REAL_NANITE_API__; a.setAutoOrbit(false); a.setSkyMode('sky1'); a.setHudVisible(false);
      a.activateLocalShadowPreset(); a.setCameraPose([0.8, 6.2, -56.0], 28, 0.34, 0.24);
      a.openOutliner(); a.openInspector();
      const ol = document.querySelector('.ft-outl-win'); if (ol) { ol.style.left = '14px'; ol.style.right = 'auto'; ol.style.top = '54px'; ol.style.width = '296px'; ol.style.height = '732px'; }
      const ip = document.querySelector('.ft-insp-win'); if (ip) { ip.style.left = 'auto'; ip.style.right = '14px'; ip.style.top = '164px'; ip.style.width = '340px'; ip.style.maxHeight = '624px'; }
      a.selectDirectionalLight();
    })()`);
    await waitRaf(6);
    const treeCheck = await cdp.eval(`(() => {
      const rows = Array.from(document.querySelectorAll('.ft-htree-row'));
      return {
        rowCount: rows.length, maxDepth: Math.max(0, ...rows.map((r) => Number(r.dataset.nodeDepth || 0))),
        pills: document.querySelectorAll('.ft-outl-pill').length,
        hasStatues: rows.some((r) => r.textContent.includes('Statues_Group')),
        hasLighting: rows.some((r) => r.textContent.includes('Lighting')),
        hasQuickSelect: (document.querySelector('.ft-insp-win')?.textContent || '').includes('场景对象快速选择'),
      };
    })()`);
    assert.ok(treeCheck.maxDepth >= 3 && treeCheck.pills === 0 && treeCheck.hasStatues && treeCheck.hasLighting && !treeCheck.hasQuickSelect, `层次树/Inspector初态异常: ${JSON.stringify(treeCheck)}`);
    const litFrame = await p1(4);

    // 折叠 & 展开 Statues_Group 与 Environment 嵌套子树
    for (const sel of ['[data-outliner-caret*="group_statues"]', '[data-outliner-caret*="folder_environment"]', '[data-outliner-caret*="folder_environment"]', '[data-outliner-caret*="group_statues"]']) {
      await cdp.eval(`document.querySelector('${sel}')?.click()`);
      await waitRaf(3); await p1(3);
    }

    // 禁用 Lighting 父组 -> 整组与全部子光源连带纯灰度 + 实时熄灭 3D 视口光照
    await cdp.eval(`document.querySelector('[data-outliner-eye*="folder_lighting"]')?.click()`);
    await waitRaf(6);
    const grayState = await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__;
      const lightFolder = document.querySelector('[data-node-id="folder_lighting"]');
      const dirRow = Array.from(document.querySelectorAll('.ft-htree-row')).find((r) => r.dataset.outlinerKey?.startsWith('directional_light:'));
      const ptRow = Array.from(document.querySelectorAll('.ft-htree-row')).find((r) => r.dataset.outlinerKey?.startsWith('light:'));
      return {
        folderGray: lightFolder?.dataset?.disabledGray, dirGray: dirRow?.dataset?.disabledGray, ptGray: ptRow?.dataset?.disabledGray,
        sunInten: a.getMainDirectionalLight()?.rendererSun?.intensity ?? -1, pills: document.querySelectorAll('.ft-outl-pill').length,
      };
    })()`);
    assert.ok(grayState.folderGray === '1' && grayState.dirGray === '1' && grayState.ptGray === '1' && grayState.sunInten === 0 && grayState.pills === 0, `父组禁用纯灰度连带或切光异常: ${JSON.stringify(grayState)}`);
    const darkFrame = await p1(5);
    assert.ok(roiDiffMean(decodePngRgb(litFrame), decodePngRgb(darkFrame)) > 3.0, '禁用 Lighting 父组后 3D 视口必须出现真实亮度变化');
    fs.writeFileSync(path.join(VERIFY_DIR, '01_hierarchy_tree_and_grayscale_disabled.png'), darkFrame);

    // 重新启用 Lighting 父组，切换选中对象并演示纯 GameObject/Components Inspector 与 + Add Component
    await cdp.eval(`document.querySelector('[data-outliner-eye*="folder_lighting"]')?.click()`);
    await waitRaf(5); await p1(3);
    await cdp.eval(`(() => { window.__FT_REAL_NANITE_API__.selectLight(0); })()`);
    await waitRaf(4); await p1(3);
    await cdp.eval(`(() => { window.__FT_REAL_NANITE_API__.selectInstanceById(1); })()`);
    await waitRaf(4); await p1(3);
    await cdp.eval(`(() => {
      const inp = document.querySelector('[data-ft-go-name="1"]');
      if (inp) { inp.value = 'Lucy_Hero_Statue'; inp.dispatchEvent(new Event('change', { bubbles: true })); }
      const tagSel = document.querySelector('[data-ft-go-tag="1"]');
      if (tagSel) { tagSel.value = 'HeroAsset'; tagSel.dispatchEvent(new Event('change', { bubbles: true })); }
      const body = document.querySelector('.ft-insp-body'); if (body) body.scrollTop = body.scrollHeight;
      document.querySelector('[data-ft-add-component-btn="1"]')?.click();
    })()`);
    await waitRaf(4);
    const cover2 = await p1(5);
    const inspCheck = await cdp.eval(`(() => ({
      hasGoHeader: Boolean(document.querySelector('[data-ft-inspector-go-header="1"]')),
      hasQuickSelect: (document.querySelector('.ft-insp-win')?.textContent || '').includes('场景对象快速选择'),
      pickerOpen: document.querySelectorAll('[data-ft-add-comp-item]').length,
      compCards: document.querySelectorAll('[data-ft-component-card]').length,
    }))()`);
    assert.ok(inspCheck.hasGoHeader && !inspCheck.hasQuickSelect && inspCheck.pickerOpen >= 3 && inspCheck.compCards >= 2, `Inspector 结构异常: ${JSON.stringify(inspCheck)}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_inspector_gameobject_and_components.png'), cover2);
    await cdp.eval(`document.querySelector('[data-ft-add-comp-item="FtAudioSource"]')?.click()`);
    await waitRaf(4); await p1(4);
    encodeFramesToMp4(f1, path.join(VERIFY_DIR, '01_hierarchy_grayscale_and_go_components_inspector.mp4'), 6);

    // ═══ 视频 #2: 视角球 18×18 收缩至 28×28 + Statistics 0 重叠 + Gizmos|▾ 实时调参 + 0 BindGroup + 3 主题同步 ═══
    const f2 = [], p2 = async (n = 3) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f2.push(b); return b; };
    await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__; a.closeOutliner(); a.closeInspector(); a.selectLight(0); a.statisticsPanel.open();
      a.setCameraPose([0.8, 7.5, -52.0], 30, 0.42, 0.26);
    })()`);
    await waitRaf(5); await p2(4);

    // 点击视角球右上角 18×18 收缩图标 -> 缩为 28×28 胶囊并实测与 Statistics 0 px² 重叠
    await cdp.eval(`document.querySelector('[data-action="collapse-orientation-gizmo"]')?.click()`);
    await waitMs(220); await waitRaf(4);
    const colRes = await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__;
      const og = document.getElementById('ft-scene-orientation-gizmo')?.getBoundingClientRect();
      const stEl = a.statisticsPanel?.rootElement || document.querySelector('[data-ft-quick-statistics="1"]');
      const st = stEl?.getBoundingClientRect();
      const ov = (og && st && st.width > 120 && st.height > 60) ? Math.round(Math.max(0, Math.min(og.right, st.right) - Math.max(og.left, st.left)) * Math.max(0, Math.min(og.bottom, st.bottom) - Math.max(og.top, st.top))) : -1;
      return { w: Math.round(og?.width || 0), h: Math.round(og?.height || 0), stW: Math.round(st?.width || 0), ov, collapsed: a.getOrientationGizmoState().collapsed };
    })()`);
    assert.ok(colRes.collapsed && colRes.w <= 30 && colRes.h <= 30 && colRes.stW > 180 && colRes.ov === 0, `视角球收缩或 Statistics 重叠异常: ${JSON.stringify(colRes)}`);
    await p2(4);

    // 展开回 88×104 并切换 Persp ↔ Iso，再收起 Statistics & 视角球打开 Gizmos|▾ 设置面板
    await cdp.eval(`document.querySelector('[data-action="expand-orientation-gizmo"]')?.click()`);
    await waitMs(220); await waitRaf(3); await p2(3);
    await cdp.eval(`document.querySelector('.ft-orient-mode')?.click()`);
    await waitRaf(4); await p2(3);
    await cdp.eval(`document.querySelector('.ft-orient-mode')?.click()`);
    await waitRaf(4); await p2(2);
    await cdp.eval(`(() => { const a = window.__FT_REAL_NANITE_API__; a.setCameraPose([0.8, 6.2, -56.0], 28, 0.34, 0.24); a.statisticsPanel.close(); document.querySelector('[data-action="collapse-orientation-gizmo"]')?.click(); })()`);
    await waitMs(220);
    await cdp.eval(`document.getElementById('btn-gz-settings')?.click()`);
    await waitRaf(5);
    const gzPanelState = await cdp.eval(`(() => {
      const og = document.getElementById('ft-scene-orientation-gizmo')?.getBoundingClientRect();
      const gp = document.querySelector('[data-ft-gizmo-settings-panel="1"].open')?.getBoundingClientRect();
      const ov = (og && gp) ? Math.round(Math.max(0, Math.min(og.right, gp.right) - Math.max(og.left, gp.left)) * Math.max(0, Math.min(og.bottom, gp.bottom) - Math.max(og.top, gp.top))) : -1;
      return { open: Boolean(gp && gp.width > 260), ov, cats: document.querySelectorAll('[data-ft-gizmo-cat-row]').length };
    })()`);
    assert.ok(gzPanelState.open && gzPanelState.ov === 0 && gzPanelState.cats === 8, `Gizmos 设置面板打开或重叠异常: ${JSON.stringify(gzPanelState)}`);
    const cover3 = await p2(4);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_viewcube_collapsed_and_gizmos_panel.png'), cover3);

    // 实时调透明度 0.78 -> 0.25 -> 1.0 + 切配色模式 original -> theme -> custom + 逐类开关平行光/点光/聚光/相机 + 验主开关与 0 BindGroup
    for (const op of [0.25, 1.0, 0.78]) { await cdp.eval(`window.__FT_REAL_NANITE_API__.updateGizmoSettings({ lineOpacity: ${op} })`); await waitRaf(3); await p2(2); }
    for (const mode of ['theme', 'custom', 'original']) { await cdp.eval(`window.__FT_REAL_NANITE_API__.updateGizmoSettings({ colorMode: '${mode}', customColor: '#E07A5F' })`); await waitRaf(3); await p2(3); }
    await cdp.eval(`(() => { const a = window.__FT_REAL_NANITE_API__; a.setGizmoCategoryVisible('pointLight', false); a.setGizmoCategoryVisible('spotLight', false); a.setGizmoCategoryVisible('camera', false); })()`);
    await waitRaf(4); await p2(3);
    const catCheck = await cdp.eval(`(() => { const svg = document.getElementById('gizmo-overlay'); return { dir: svg?.querySelectorAll('[data-gizmo-light="directional"]').length || 0, pt: svg?.querySelectorAll('[data-gizmo-light="point"]').length || 0, sp: svg?.querySelectorAll('[data-gizmo-light="spot"]').length || 0 }; })()`);
    assert.ok(catCheck.dir >= 1 && catCheck.pt === 0 && catCheck.sp === 0, `类别显隐未实时同步 3D SVG Gizmo: ${JSON.stringify(catCheck)}`);
    await cdp.eval(`(() => { const a = window.__FT_REAL_NANITE_API__; a.resetGizmoSettings(); document.getElementById('btn-gz-toggle')?.click(); })()`);
    await waitRaf(3);
    assert.equal(await cdp.eval(`window.__FT_REAL_NANITE_API__.getGizmoSettings().enabled`), false, '工具栏 Gizmos 主开关点击须单次翻转而非双翻');
    await cdp.eval(`document.getElementById('btn-gz-toggle')?.click()`);
    await waitRaf(4);
    const bgPerFrame = await cdp.eval(`window.__FT_REAL_NANITE_API__.getSnapshot()?.stats?.createBindGroupPerFrame ?? 0`);
    assert.equal(bgPerFrame, 0, `稳态 createBindGroupPerFrame 必须为 0, 实测 ${bgPerFrame}`);

    // 3 套主题 0ms 同步换肤
    for (const [id, expected] of [['view_theme_studio_slate', 'studio_slate'], ['view_theme_celadon_mist', 'celadon_mist'], ['view_theme_song_dunhuang', 'song_dunhuang']]) {
      await cdp.eval(`window.__FT_REAL_NANITE_API__.editorMenuRegistry.triggerItem('${id}')`);
      await waitRaf(3);
      assert.equal(await cdp.eval(`document.documentElement.dataset.ftTheme`), expected);
      await p2(3);
    }
    encodeFramesToMp4(f2, path.join(VERIFY_DIR, '02_viewcube_collapse_and_gizmos_settings_live.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc: chrome, devServerProc: srv, userDataDir });
  }
});
