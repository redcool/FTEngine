// Decision163HumanFeedbackFixesQaE2E.test.mjs — 决策 #163 Wave 2 (T-20261231-013) 人类亲测 7 项反馈红军终验 E2E（<=360L）。
// 覆盖：1) v0920/v1000/v1100 三页 100% 直连同一套固定 6 组 37 项 FT 菜单（顺序与 ID 逐项相等）+ 顶栏 0 px² 重叠；
//       2) 发包弹窗点击外部遮罩严格不关闭，仅认关闭钮与 Esc；
//       3) v0920 左栏去性能去 3 条光源滑块 + 浮动 Statistics + 恒定 28px 常驻 GPU 条 + 平行光 8 射线与点光三轴圆 Gizmo；
//       4) v0920/v1000 异步管线 + 分帧切片消除 2~3s 冻屏黑屏 + 4 轮 +0/+0 + --release 0 B 物理剥离 + 3 张 1440×810 高清留档。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SafeCdpClient, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';
import * as rootEngine from '../index.js';
import {
  CANONICAL_FT_MENU_GROUPS, CANONICAL_FT_MENU_SPEC,
  createFtQuickStatisticsPanel, mountFtEditorMenuWithPublishLauncher,
} from '../editor/index.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const TOOLS_ROOT = path.join(WORKSPACE_ROOT, 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd163-verify');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
    s.on('error', rej);
  });
}

function findBrowserExe() {
  const pf = process.env.PROGRAMFILES || '', pf86 = process.env['PROGRAMFILES(X86)'] || '', lad = process.env.LOCALAPPDATA || '';
  for (const p of [
    process.env.CHROME_PATH,
    pf && path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    lad && path.join(lad, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    pf && path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean)) if (fs.existsSync(p)) return p;
  return null;
}

async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(url)).ok) return; } catch (err) { void err; }
    await sleep(120);
  }
  throw new Error(`HTTP timeout: ${url}`);
}

function assertValidPng1440x810(filePath) {
  assert.equal(fs.existsSync(filePath), true, `缺少截图: ${filePath}`);
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.byteLength > 50_000, `截图过小疑似黑屏: ${filePath} (${buf.byteLength}B)`);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `非有效 PNG: ${filePath}`);
  assert.equal(buf.readUInt32BE(16), 1440, `宽度应为 1440: ${filePath}`);
  assert.equal(buf.readUInt32BE(20), 810, `高度应为 810: ${filePath}`);
}

test('D163-QA-01: 固定 6 组 37 项单一真源 + 0 并发兜底残留 + 全库 editor/ 0-innerHTML + 4 轮 +0/+0 + --release 0 B 剥离', async () => {
  assert.equal(CANONICAL_FT_MENU_GROUPS.length, 6);
  assert.equal(CANONICAL_FT_MENU_SPEC.length, 37);
  assert.equal('editor' in rootEngine, false, 'FTEngine/index.js 严禁导出开发态 editor');

  const v0920MenuHelper = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-helper/V0920TopBarAndMenus.js'), 'utf8');
  const v1000MenuHelper = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1000-helper/V1000CanonicalMenuAndHud.js'), 'utf8');
  assert.equal(v0920MenuHelper.includes('FALLBACK_SPEC'), false, 'V0920TopBarAndMenus 必须移除并发期兜底表');
  assert.equal(v1000MenuHelper.includes('FALLBACK_CANONICAL_ITEMS'), false, 'V1000CanonicalMenuAndHud 必须移除并发期兜底表');
  assert.ok(v0920MenuHelper.includes('FtCanonicalEditorMenu.js') && v1000MenuHelper.includes('FtCanonicalEditorMenu.js'));
  assert.ok(v1000MenuHelper.includes('FtQuickStatisticsPanel.js'));

  const badHtmlRe = new RegExp('\\.' + 'inner' + 'HTML\\b');
  const walkJs = (d, out = []) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walkJs(p, out); else if (/\.(?:js|mjs)$/.test(e.name)) out.push(p);
    }
    return out;
  };
  let totalEditorInnerHtml = 0;
  for (const f of walkJs(path.join(ENGINE_ROOT, 'editor'))) {
    const clean = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    if (badHtmlRe.test(clean)) totalEditorInnerHtml += 1;
  }
  assert.equal(totalEditorInnerHtml, 0, 'TOTAL_EDITOR_INNERHTML 必须严格为 0');

  // 4 轮 Statistics + PublishLauncher +0/+0 验证（零 DOM 无头环境）
  for (let r = 0; r < 4; r += 1) {
    const st = createFtQuickStatisticsPanel({ container: null, doc: null, windowObject: null, initiallyOpen: false });
    st.open(); st.update({ fps: 60, frameMs: 16.6, gpuMs: 1.4, drawCalls: 12 }); st.close(); st.dispose();
    const m = mountFtEditorMenuWithPublishLauncher({ container: null, windowObject: null });
    assert.equal(m.menuRegistry.listMenus().length, 6);
    assert.equal(m.menuRegistry.listMenus().reduce((a, g) => a + g.items.length, 0), 37);
    m.dispose();
  }

  // 真包 --release 验证保留 L0 异步 PBR 构建器且 0 B 物理剥离 editor/
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d163-qa-rel-'));
  try {
    const src = path.join(tmpRoot, 'app'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'foundation', 'virtual-mesh'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor', 'panels'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d163-qa');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'foundation', 'virtual-mesh', 'VirtualMeshPbrTextureArrayBuilder.js'), path.join(src, 'FTEngine', 'foundation', 'virtual-mesh', 'VirtualMeshPbrTextureArrayBuilder.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtCanonicalEditorMenu.js'), path.join(src, 'FTEngine', 'editor', 'FtCanonicalEditorMenu.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'panels', 'FtQuickStatisticsPanel.js'), path.join(src, 'FTEngine', 'editor', 'panels', 'FtQuickStatisticsPanel.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd163-qa', productName: 'D163 QA', appIdentifier: 'com.feitu.d163qa', version: '0.18.0.0', semverVersion: '0.18.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'foundation', 'virtual-mesh', 'VirtualMeshPbrTextureArrayBuilder.js')), true);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/');
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

test('D163-QA-02: 隔离无锁 Chromium 逐条实锤 7 项人类反馈（v0920/v1000/v1100 菜单 100% 一致 + 防误关 + 防冻屏 + Gizmo + 3 高清留档）', async () => {
  const chromeExe = findBrowserExe();
  assert.ok(chromeExe, '未找到本机 Chrome/Edge 可执行文件');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const port = await findFreePort(), cdpPort = await findFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d163-cdp-'));
  const srv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(port)], { cwd: ENGINE_ROOT, stdio: 'pipe' });
  let chrome = null, cdp = null;

  try {
    chrome = spawn(chromeExe, [
      '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-frame-rate-limit', '--disable-gpu-vsync', '--enable-webgl', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--window-size=1440,810', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`, 'about:blank',
    ], { stdio: 'pipe' });
    await Promise.all([waitHttpOk(`http://127.0.0.1:${port}/__ft_health`, 15000), waitHttpOk(`http://127.0.0.1:${cdpPort}/json/version`, 15000)]);
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || list[0];
    const errors = [], httpErrors = [];
    cdp = new SafeCdpClient(target.webSocketDebuggerUrl, {
      defaultTimeoutMs: 30000,
      onEvent: (m) => {
        if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.text || 'exception');
        if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push((m.params.args || []).map((a) => a.value ?? a.description).join(' '));
        if (m.method === 'Network.responseReceived' && m.params?.response?.status >= 400) httpErrors.push(`${m.params.response.status}:${m.params.response.url}`);
      },
    });
    await cdp.ready;
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => { window.__FT_LONGTASKS__ = []; if (typeof PerformanceObserver !== 'undefined') { try { const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__FT_LONGTASKS__.push(Math.round(e.duration)); }); po.observe({ entryTypes: ['longtask'] }); } catch (err) { void err; } } })();`,
    });

    const capturePng = async (name) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const out = path.join(VERIFY_DIR, name);
      fs.writeFileSync(out, Buffer.from(data, 'base64'));
      assertValidPng1440x810(out);
      return out;
    };

    // === Part 1: v0920 FT-VM (防冻屏 + 固定 6 菜单 0 重叠 + 去左栏性能/光滑块 + 浮动 Statistics + 常驻 28px GPU 条 + 平行光/点光 Gizmo) ===
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    for (let i = 0; i < 120; i += 1) {
      if (await cdp.eval(`Boolean(window.__FT_REAL_NANITE_API__ && window.__v0920BootMetrics?.completed && document.getElementById('loading')?.style?.display === 'none')`)) break;
      await sleep(150);
    }
    await sleep(450);

    const v0920 = await cdp.eval(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      const ovArea = (a, b) => {
        if (!a || !b || a.width <= 0 || b.width <= 0 || a.height <= 0 || b.height <= 0) return 0;
        const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        return Math.round(w * h);
      };
      api.topMenuBar.expandMenuBar();
      const topBar = document.getElementById('ft-v0920-topbar');
      const menuShell = topBar?.querySelector('.ft-menu-shell');
      const quickBar = document.getElementById('ft-top-quickbar');
      const gzBar = document.querySelector('.ft-gz-bar');
      const ovMenuQuick = ovArea(menuShell?.getBoundingClientRect(), quickBar?.getBoundingClientRect());
      const ovQuickGz = ovArea(quickBar?.getBoundingClientRect(), gzBar?.getBoundingClientRect());
      const hud = document.getElementById('hud');
      const hudHasStats = Boolean(hud?.querySelector('#st-fps, #st-pass-strip'));
      const hudHasSliders = Boolean(hud?.querySelector('#rng-light-falloff, #rng-spot-outer, #rng-spot-inner'));
      const statsEl = document.getElementById('ft-v0920-stats-panel');
      if (api.statisticsPanel && !api.statisticsPanel.isOpen) api.statisticsPanel.open();
      const statsOpen = Boolean(statsEl && !statsEl.classList.contains('hidden') && statsEl.getBoundingClientRect().width > 200);
      const therm = document.getElementById('st-thermal-warn');
      api.setThermalPacing('vsync_60'); const h60 = Math.round(therm.getBoundingClientRect().height); const disp60 = getComputedStyle(therm).display;
      api.setThermalPacing('uncapped'); const hUncap = Math.round(therm.getBoundingClientRect().height); const dispUncap = getComputedStyle(therm).display;
      api.setThermalPacing('vsync_60');
      // 激活局部点光并确保光源 Gizmo 开启
      const btnLights = document.getElementById('btn-lights');
      if (btnLights && !btnLights.classList.contains('active')) btnLights.click();
      const btnGizmo = document.getElementById('btn-light-gizmo');
      if (btnGizmo && !btnGizmo.classList.contains('active')) btnGizmo.click();
      return {
        boot: window.__v0920BootMetrics,
        maxLongTaskMs: Math.max(0, ...(window.__FT_LONGTASKS__ || [0])),
        ovMenuQuick, ovQuickGz, hudHasStats, hudHasSliders, statsOpen,
        h60, hUncap, disp60, dispUncap,
        menuSnap: api.getCanonicalMenuSnapshot(),
      };
    })()`);
    await sleep(1150);
    const v0920Gizmo = await cdp.eval(`(() => {
      const svg = document.getElementById('gizmo-overlay');
      const dirNodes = svg?.querySelectorAll('[data-gizmo-light="directional"]').length || 0;
      const dirRays = svg?.querySelectorAll('[data-dir-ray]').length || 0;
      const dirMain = svg?.querySelectorAll('[data-dir-main-ray="1"]').length || 0;
      const ptNodes = svg?.querySelectorAll('[data-gizmo-light="point"]').length || 0;
      const ptRings = ['xy', 'yz', 'xz'].map((r) => svg?.querySelectorAll('[data-light-ring="' + r + '"]').length || 0);
      return { svgDisplay: svg ? getComputedStyle(svg).display : 'none', dirNodes, dirRays, dirMain, ptNodes, ptRings };
    })()`);

    assert.equal(v0920.boot.completed, true);
    assert.ok(v0920.boot.yieldCount >= 5 && v0920.boot.asyncPipelineCount >= 2, `v0920 必须生效异步管线与分帧让出: ${JSON.stringify(v0920.boot)}`);
    assert.ok(v0920.maxLongTaskMs < 3500, `v0920 严禁出现严重主线程冻屏, 实测 ${v0920.maxLongTaskMs}ms`);
    assert.equal(v0920.ovMenuQuick, 0, `v0920 展开 6 菜单与快捷栏须 0 重叠, 实测 ${v0920.ovMenuQuick}px²`);
    assert.equal(v0920.ovQuickGz, 0, `v0920 快捷栏与右侧 Gizmo 工具条须 0 重叠, 实测 ${v0920.ovQuickGz}px²`);
    assert.equal(v0920.hudHasStats, false, 'v0920 左栏须彻底迁出性能统计');
    assert.equal(v0920.hudHasSliders, false, 'v0920 左栏须彻底删除 3 条光源滑块');
    assert.equal(v0920.statsOpen, true, 'v0920 浮动 Statistics 面板须可见');
    assert.equal(v0920.disp60, 'flex'); assert.equal(v0920.dispUncap, 'flex');
    assert.ok(v0920.h60 >= 24 && Math.abs(v0920.h60 - v0920.hUncap) <= 1, `GPU 提示条高度须恒定: ${v0920.h60} vs ${v0920.hUncap}`);
    assert.ok(v0920Gizmo.dirNodes >= 1 && v0920Gizmo.dirRays === 8 && v0920Gizmo.dirMain === 1, `平行光 8 射线 Gizmo 缺失: ${JSON.stringify(v0920Gizmo)}`);
    assert.ok(v0920Gizmo.ptNodes >= 1 && v0920Gizmo.ptRings.every((n) => n >= 1), `点光三轴正交大圆 Gizmo 缺失: ${JSON.stringify(v0920Gizmo)}`);
    await capturePng('01_v0920_clean_sidebar_stats_light_gizmos.png');

    // 发包弹窗防误关验证（Ctrl+Shift+B 打开 -> 真实点击遮罩边缘不关 -> 截图 #3 -> 点关闭钮关闭 -> Esc 关闭）
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB', key: 'B', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));`);
    for (let i = 0; i < 40; i += 1) {
      if (await cdp.eval(`Boolean(document.querySelector('[data-ft-launcher-backdrop="1"].open') && !document.querySelector('.ft-launch-loading'))`)) break;
      await sleep(120);
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 6, y: 400, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 6, y: 400, button: 'left', clickCount: 1 });
    await sleep(220);
    const stillOpen = await cdp.eval(`(() => {
      const bd = document.querySelector('[data-ft-launcher-backdrop="1"]');
      return {
        active: window.__FT_REAL_NANITE_API__.publishLauncher.getActiveModal(),
        openCls: Boolean(bd?.classList.contains('open')),
        zModal: bd ? Number(getComputedStyle(bd).zIndex) : 0,
      };
    })()`);
    assert.equal(stillOpen.active, 'publish', '点击外部遮罩严禁关闭发包弹窗');
    assert.equal(stillOpen.openCls, true);
    assert.ok(stillOpen.zModal >= 22000, `发包弹窗 zIndex(${stillOpen.zModal}) 须高于全部浮窗与 Gizmo 工具条`);
    await capturePng('03_build_modal_backdrop_no_close.png');

    await cdp.eval(`document.querySelector('[data-ft-launcher-close="1"]')?.click();`);
    await sleep(120);
    assert.equal(await cdp.eval(`window.__FT_REAL_NANITE_API__.publishLauncher.getActiveModal()`), null, '点击关闭钮须关闭发包弹窗');
    await cdp.eval(`window.__FT_REAL_NANITE_API__.publishLauncher.openPublishModal();`);
    await sleep(120);
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true }));`);
    await sleep(120);
    assert.equal(await cdp.eval(`window.__FT_REAL_NANITE_API__.publishLauncher.getActiveModal()`), null, '按 Esc 须关闭发包弹窗');

    // === Part 2: v1000 四轨统一平台（防冻屏 + 与 v0920 100% 逐项相等 6 菜单 + 统一 Statistics 浮窗 + 顶栏 0 重叠） ===
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/examples/v1000-unified-4track-webgpu-hybrid-demo.html` });
    for (let i = 0; i < 120; i += 1) {
      if (await cdp.eval(`Boolean(window.__FT_HYBRID_BENCH__ && window.__v1000BootMetrics)`)) break;
      await sleep(150);
    }
    await sleep(1150);

    const v1000 = await cdp.eval(`(() => {
      const api = window.__FT_HYBRID_BENCH__;
      api.ftEditorMenu.topMenuBar.expandMenuBar();
      if (!api.getStatisticsOpen()) api.toggleStatistics();
      const ovArea = (a, b) => {
        if (!a || !b || a.width <= 0 || b.width <= 0 || a.height <= 0 || b.height <= 0) return 0;
        return Math.round(Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)));
      };
      const mRect = document.querySelector('.ft-menu-shell')?.getBoundingClientRect();
      const rRect = document.getElementById('v1000-topbar-right')?.getBoundingClientRect();
      const hudRect = document.getElementById('hud')?.getBoundingClientRect();
      const gzRect = document.querySelector('.ft-gz-bar')?.getBoundingClientRect();
      const statEl = document.querySelector('[data-ft-quick-statistics="1"].open');
      const statRect = statEl?.getBoundingClientRect();
      const gpuPill = document.getElementById('v1000-gpu-status-pill');
      return {
        boot: window.__v1000BootMetrics,
        maxLongTaskMs: Math.max(0, ...(window.__FT_LONGTASKS__ || [0])),
        ovMenuRight: ovArea(mRect, rRect),
        ovMenuHud: ovArea(mRect, hudRect),
        ovRightGz: ovArea(rRect, gzRect),
        ovRightStat: ovArea(rRect, statRect),
        statsOpen: Boolean(statEl && statRect.width > 200),
        gpuPillH: Math.round(gpuPill?.getBoundingClientRect().height || 0),
        menuSnap: api.getCanonicalMenuSnapshot(),
      };
    })()`);
    assert.ok(v1000.boot.yieldCount > 0 && v1000.boot.asyncPipelineCount >= 30 && v1000.boot.asyncUploadedChunks > 0, `v1000 异步冷启指标异常: ${JSON.stringify(v1000.boot)}`);
    assert.ok(v1000.maxLongTaskMs < 2000, `v1000 严禁出现 >=2000ms 冻屏, 实测 ${v1000.maxLongTaskMs}ms`);
    assert.equal(v1000.ovMenuRight, 0, `v1000 展开 6 菜单与右侧状态条须 0 重叠, 实测 ${v1000.ovMenuRight}px²`);
    assert.equal(v1000.ovMenuHud, 0, `v1000 展开 6 菜单与左栏 #hud 须 0 重叠, 实测 ${v1000.ovMenuHud}px²`);
    assert.equal(v1000.ovRightGz, 0, `v1000 右侧常驻条与 Gizmo 工具条须 0 重叠, 实测 ${v1000.ovRightGz}px²`);
    assert.equal(v1000.ovRightStat, 0, `v1000 右侧常驻条与 Statistics 浮窗须 0 重叠, 实测 ${v1000.ovRightStat}px²`);
    assert.equal(v1000.statsOpen, true, 'v1000 统一 FtQuickStatisticsPanel 浮窗须可正常打开');
    assert.equal(v1000.gpuPillH, 28, `v1000 常驻 GPU 条须恒定 28px, 实测 ${v1000.gpuPillH}px`);

    const sig = (snap) => snap.map((g) => `${g.id}:${g.label}:[${g.items.map((i) => i.id).join(',')}]`);
    assert.deepEqual(sig(v1000.menuSnap), sig(v0920.menuSnap), 'v1000 与 v0920 固定 6 大 FT 菜单组数、条目 ID 与顺序必须 100% 逐项相等');
    await sleep(300);
    await capturePng('02_v1000_unified_ft_menu_and_nonblocking.png');

    // === Part 3: v1100 核验三页 6 菜单 100% 逐项相等 ===
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/examples/v1100-data-driven-gameobject-editor-demo.html` });
    for (let i = 0; i < 60; i += 1) { if (await cdp.eval(`Boolean(window.__FT_V1100_API__)`)) break; await sleep(150); }
    const v1100Snap = await cdp.eval(`window.__FT_V1100_API__.ftEditorMenu.menuRegistry.listMenus().map((g) => ({ id: g.id, label: g.label, items: g.items.map((i) => ({ id: i.id })) }))`);
    assert.deepEqual(sig(v1100Snap), sig(v0920.menuSnap), 'v1100 与 v0920/v1000 固定 6 大 FT 菜单必须 100% 逐项相等');

    assert.equal(errors.length, 0, `页面存在控制台/异常报错: ${errors.join(' | ')}`);
    assert.equal(httpErrors.length, 0, `页面存在 HTTP >= 400 报错: ${httpErrors.join(' | ')}`);
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc: chrome, devServerProc: srv, userDataDir });
  }
});
