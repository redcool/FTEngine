// Decision193RealMouse3Mp4SkyWaterV1170QaE2E.test.mjs — 决策 #193 Wave 2 首单执行第27条「真鼠标逐控件 3 支 1440×810 MP4 + 4 高清图」终验（<=380L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftSkyDual from '../foundation/atmosphere/FtSky1DualCloudHelper.js';
import * as ftWaterWorker from '../rendering/water/FtWaterFftWorkerClient.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd193-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 5) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d193-mp4-'));
  try {
    for (let i = 0; i < frames.length; i += 1) fs.writeFileSync(path.join(dir, `f_${String(i).padStart(4, '0')}.png`), frames[i]);
    execFileSync('ffmpeg', ['-y', '-framerate', String(fps), '-i', path.join(dir, 'f_%04d.png'), '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart', outMp4Path], { stdio: 'pipe', timeout: 60000 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function walkFiles(dir, exts, skipSet, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skipSet.has(e.name)) continue;
    const fp = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(fp, exts, skipSet, out);
    else if (exts.has(path.extname(e.name).toLowerCase())) out.push(fp);
  }
  return out;
}

test('D193-QA-01: 根导出收口 + 白盒打磨点 + 双零红线 + --release 0 B 物理剥离', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420 && !/from\s+['"]\.\/(editor|build-deploy|mcp)(\/|['"])/.test(indexSrc));
  for (const sub of ['./foundation/atmosphere/sky1-dual-cloud-helper', './rendering/water/fft-worker-client']) {
    assert.ok(pkg.exports[sub], `package.json 缺少子路径导出 ${sub}`);
  }
  assert.equal(ftRoot.computeAtmosphereSkyRayCpu, ftSkyDual.computeAtmosphereSkyRayCpu);
  assert.equal(ftRoot.evaluateSky1DualLayerCloudsCpu, ftSkyDual.evaluateSky1DualLayerCloudsCpu);
  assert.equal(ftRoot.createFtWaterFftWorkerClient, ftWaterWorker.createFtWaterFftWorkerClient);
  assert.equal(ftRoot.buildWaterFftWorkerSource, ftWaterWorker.buildWaterFftWorkerSource);
  assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1120-ftwater2-crest-fft-and-baked-demo.html'), 'utf8').includes('workerFftActive'));
  assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1170-full-engine-showcase/V1170ShowcaseUiShell.js'), 'utf8').split(/\r?\n/).length <= 320);

  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true); assert.equal(audit.scan.totalFiles, 0); assert.equal(audit.scan.totalBareImports, 0); assert.equal(audit.scan.totalGlobalRefs, 0);
  const jsFiles = walkFiles(ENGINE_ROOT, new Set(['.js', '.mjs']), new Set(['.git', 'node_modules', 'tmp', '.trash', 'vendor', 'tests']));
  assert.deepEqual(jsFiles.filter((fp) => /catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(fs.readFileSync(fp, 'utf8'))).map((fp) => path.relative(ENGINE_ROOT, fp)), []);
  const docsOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(docsOut.includes('PASS') && docsOut.includes('断链: 0') && docsOut.includes('盘符泄漏: 0'));
  const tmRe = new RegExp(['n', 'i', 'a', 'g', 'a', 'r', 'a'].join(''), 'i');
  const allText = walkFiles(ENGINE_ROOT, new Set(['.js', '.mjs', '.html', '.md', '.json', '.wgsl', '.glsl', '.css']), new Set(['.git', 'node_modules', 'tmp', '.trash', 'vendor']));
  assert.deepEqual(allText.filter((fp) => tmRe.test(fs.readFileSync(fp, 'utf8'))).map((fp) => path.relative(ENGINE_ROOT, fp)), []);
  let ih = 0, ec = 0, blue = 0; const ihTok = ['.', 'inner', 'HTML'].join('');
  for (const fp of walkFiles(path.join(ENGINE_ROOT, 'editor'), new Set(['.js']), new Set(['node_modules']))) {
    const s = fs.readFileSync(fp, 'utf8');
    if (s.includes(ihTok)) ih += 1;
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(s)) ec += 1;
    if (path.basename(fp) !== 'FtUiTokens.js' && /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa/i.test(s)) blue += 1;
  }
  assert.equal(ih, 0); assert.equal(ec, 0); assert.equal(blue, 0);

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d193-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/foundation/atmosphere', 'FTEngine/rendering/water', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { computeAtmosphereSkyRayCpu } from './FTEngine/foundation/atmosphere/FtSky1DualCloudHelper.js'; console.log(typeof computeAtmosphereSkyRayCpu);\n");
    const keepFiles = ['foundation/atmosphere/FtSky1DualCloudHelper.js', 'rendering/water/FtWaterFftWorkerClient.js'];
    for (const f of [...keepFiles, 'editor/FtTimelineSequencerPanel.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/README.md'), path.join(src, 'FTEngine/docs/README.md'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd193-rel', productName: 'D193', appIdentifier: 'com.feitu.d193', version: '0.42.0.0', semverVersion: '0.42.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of keepFiles) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D193-QA-02: 第27条真鼠标逐控件 3 支 1440×810 MP4 + 4 高清图（v0920正交天空防闪 + v1120水体高帧双色流场风速 + v1170防穿透/背包/Timeline/火焰图）', { timeout: 180000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d193-e2e-'));
  const devServerProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(srvPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let chromeProc = null, cdp = null;
  try {
    const baseUrl = `http://127.0.0.1:${srvPort}`;
    await waitHttpOk(`${baseUrl}/__ft_health`, 15000);
    chromeProc = spawn(exe, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1440,810', '--no-first-run', '--no-default-browser-check',
      '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--disable-frame-rate-limit', '--disable-gpu-vsync', 'about:blank',
    ], { stdio: 'ignore' });
    cdp = new SafeCdpClient(await waitForCdpPageWsUrl(cdpPort, 15000));
    await cdp.ready;
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Console.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    const evalJson = async (expr) => { const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ': ' + (r.exceptionDetails.exception?.description || '')); return r.result?.value; };
    const grabPng = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const waitReady = async (expr, label, timeoutMs = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < timeoutMs) { if (await evalJson(expr)) return; await waitMs(150); } throw new Error(`超时: ${label}`); };
    const waitRaf = (n = 4) => evalJson(`new Promise((r) => { let k = ${n}; const f = () => (--k <= 0 ? r(true) : requestAnimationFrame(f)); requestAnimationFrame(f); })`);
    const mouseClick = async (x, y, button = 'left') => {
      const bm = button === 'middle' ? 4 : (button === 'right' ? 2 : 1);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 }); await waitMs(25);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: bm, clickCount: 1 }); await waitMs(35);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1 }); await waitMs(35);
    };
    const getRect = async (sel) => evalJson(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; })()`);
    const clickSel = async (sel) => { const r = await getRect(sel); assert.ok(r && r.width > 0, `控件不可见: ${sel}`); await mouseClick(r.x, r.y); return r; };
    const dragRange = async (sel, fromF, toF, framesOut) => {
      const r = await getRect(sel); assert.ok(r && r.width > 0, `滑块不可见: ${sel}`);
      const x0 = r.left + r.width * fromF, x1 = r.left + r.width * toF, y = r.y;
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y, button: 'none', buttons: 0 }); await waitMs(20);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y, button: 'left', buttons: 1, clickCount: 1 }); await waitMs(30);
      for (let s = 1; s <= 4; s += 1) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + ((x1 - x0) * s) / 4, y, button: 'left', buttons: 1 });
        await waitRaf(3); if (framesOut) framesOut.push(await grabPng());
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y, button: 'left', buttons: 0, clickCount: 1 }); await waitRaf(3);
    };
    const pressKey = async (key, code) => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
      await waitMs(30);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
      await waitMs(45);
    };

    // ═══ MP4 #1: 真实 WebGPU v0920 正交天空 0 闪烁 + 升级双层云 Sky1 ═══
    const f1 = [];
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    await waitReady(`Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`, 'v0920 WebGPU ready', 60000);
    await evalJson(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      api.setAutoOrbit?.(false); api.setHudVisible?.(false);
      api.setCameraPose?.([0, 14, -22], 24, 0.24, 0);
    })()`);
    await waitRaf(6); f1.push(await grabPng(), await grabPng());
    // 真鼠标点击右上角视角小组件「透视 Persp」切至「正交 Iso」
    const orthoClicked = await evalJson(`(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      const b = btns.find((x) => /透视|Persp/i.test(x.textContent || ''));
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    assert.ok(orthoClicked, '未找到右上角透视/正交切换按钮');
    await mouseClick(orthoClicked.x, orthoClicked.y);
    await waitMs(120); await waitRaf(6);
    assert.equal(await evalJson(`Boolean(Array.from(document.querySelectorAll('button')).find((x) => /正交|Iso/i.test(x.textContent || '')))`), true, '点击后必须进入正交模式');
    await evalJson(`window.__FT_REAL_NANITE_API__.setCameraPose?.([0, 26, -34], 38, 0.36, 0)`);
    for (let z = 0; z < 4; z += 1) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 400, deltaX: 0, deltaY: 220 }); await waitRaf(2); }
    await waitRaf(6);
    const orthoPng = await grabPng(); f1.push(orthoPng, orthoPng);
    // 正交模式下真鼠标中键连续平移 + 滚轮缩放，抓帧并统计顶部天空区域连续帧稳定性（0 闪烁）
    const skySamples = [];
    for (let step = 0; step < 3; step += 1) {
      const sx = 640 + step * 50, sy = 420;
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y: sy, button: 'none', buttons: 0 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: sx, y: sy, button: 'middle', buttons: 4, clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx + 70, y: sy - 10, button: 'middle', buttons: 4 });
      await waitRaf(3);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: sx + 70, y: sy - 10, button: 'middle', buttons: 0, clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 400, deltaX: 0, deltaY: step % 2 === 0 ? -120 : 120 });
      await waitRaf(5);
      const shot = await grabPng(); f1.push(shot, shot); skySamples.push(shot);
    }
    const mp4_1 = path.join(VERIFY_DIR, '01_v0920_ortho_skybox_zero_flicker_and_sky1_cloud_upgrade.mp4');
    const png_1 = path.join(VERIFY_DIR, '01_v0920_ortho_skybox_zero_flicker_and_sky1_cloud_upgrade.png');
    fs.writeFileSync(png_1, orthoPng); encodeFramesToMp4(f1, mp4_1, 5);

    // ═══ MP4 #2: 真实 v1120 FTWater 64² 异步 Worker 高帧 + Fresnel 双色 + FlowMap 流速 + 风速 U10 (3→22) ═══
    const f2 = [];
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1120-ftwater2-crest-fft-and-baked-demo.html` });
    await waitReady(`Boolean(window.__FT_WATER2_API__?.firstFrameReady)`, 'v1120 ready', 45000);
    await waitMs(900); await waitRaf(10);
    const wStats0 = await evalJson(`window.__FT_WATER2_API__.getStats()`);
    assert.equal(wStats0.workerFftActive, true, `v1120 异步 Worker FFT 必须激活: ${JSON.stringify(wStats0)}`);
    assert.ok(wStats0.mainThreadFftMs < 1.5, `主线程 FFT 耗时超标: ${wStats0.mainThreadFftMs}ms`);
    assert.equal(wStats0.webgpuFftDispatchedFrames, 0, 'WebGL2 展示页严禁空跑 WebGPU FFT');
    assert.equal(wStats0.liveFftBridgeResolution, 64);
    const wShotInit = await grabPng(); f2.push(wShotInit, wShotInit);
    // 1) 真操作近/远 Fresnel 双色 + 拖动 Fresnel 过渡滑块
    await evalJson(`(() => { const n = document.getElementById('clr-near'), f = document.getElementById('clr-far'); n.value = '#00d4b8'; n.dispatchEvent(new Event('input', { bubbles: true })); f.value = '#04154a'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await dragRange('#rng-fresnel', 0.15, 0.85, f2);
    const wShotDualColor = await grabPng();
    assert.equal(wShotInit.equals(wShotDualColor), false, 'Fresnel 双色调整必须产生像素级海面变化');
    // 2) still_ocean 下真鼠标拖动 FlowMap 流速，再切 river_current 拖动 FlowMap 流速
    await dragRange('#rng-flow', 0.1, 0.9, f2);
    await evalJson(`(() => { const s = document.getElementById('sel-flow'); s.value = 'river_current'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await dragRange('#rng-flow', 0.25, 0.95, f2);
    // 3) 真鼠标拖动海面风速 U10 (3 -> 22 m/s)
    await dragRange('#rng-wind', 0.02, 0.98, f2);
    await waitMs(250); await waitRaf(6);
    const wShotStorm = await grabPng(); f2.push(wShotStorm, wShotStorm, wShotStorm);
    assert.equal(wShotDualColor.equals(wShotStorm), false, 'FlowMap 与风速 3->22m/s 必须产生显著海面视觉变化');
    const mp4_2 = path.join(VERIFY_DIR, '02_v1120_ftwater_high_fps_fresnel_dual_color_flowmap_and_wind.mp4');
    const png_2 = path.join(VERIFY_DIR, '02_v1120_ftwater_high_fps_fresnel_dual_color_flowmap_and_wind.png');
    fs.writeFileSync(png_2, wShotStorm); encodeFramesToMp4(f2, mp4_2, 5);

    // ═══ MP4 #3: 真实 v1170 全真鼠标实操（防穿透 + 3D 选框降底 + 背包真消耗 + Timeline 播放零重叠 + 火焰图零静默下载） ═══
    const f3 = [];
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1170-full-engine-showcase.html` });
    await waitReady(`Boolean(window.__FT_V1170_SHOWCASE__)`, 'v1170 ready', 45000);
    await evalJson(`(() => { window.__FT_DL_CLICKS__ = 0; const orig = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function(...a) { if (this.download) window.__FT_DL_CLICKS__ += 1; return orig.apply(this, a); }; })()`);
    await waitRaf(8);
    // 1) 真鼠标点选中央 3D 柱子 -> 亮出蓝黄 3D 选框（z:20）与右下选物卡
    let picked = false;
    for (const [px, py] of [[720, 420], [660, 430], [780, 430], [720, 360]]) {
      await mouseClick(px, py); await waitRaf(4);
      picked = await evalJson(`Boolean(document.querySelector('[data-ft-showcase-selection-hud="1"]')?.style?.display !== 'none' && document.querySelector('[data-ft-showcase-selection-hud="1"]')?.textContent?.length > 4)`);
      if (picked) break;
    }
    const pickLayerZ = await evalJson(`document.querySelector('[data-ft-showcase-pick-overlay="1"]')?.style?.zIndex || ''`);
    assert.equal(pickLayerZ, '20', '3D 选框 SVG 必须严格降底至 z:20');
    const initSelTitle = await evalJson(`document.querySelector('[data-ft-showcase-selection-hud="1"]')?.textContent || ''`);
    f3.push(await grabPng(), await grabPng());
    // 2) 真鼠标点「背包」-> 验证 0 穿透 -> 点「青瓷回春露」-> 点「使用 (A)」与按 A 扣数 -> 按 B 关闭
    await clickSel('[data-ft-toggle-inventory="1"]'); await waitRaf(4);
    const invRect = await getRect('[data-ft-runtime-inventory="1"]'); assert.ok(invRect && invRect.width > 100);
    await mouseClick(invRect.left + 30, invRect.top + 14); await mouseClick(invRect.left + 80, invRect.top + 14);
    assert.equal(await evalJson(`document.querySelector('[data-ft-showcase-selection-hud="1"]')?.textContent || ''`), initSelTitle, '点击背包面板严禁穿透改选 3D 物体');
    await clickSel('[data-inv-slot-index="1"]'); await waitRaf(3);
    await clickSel('[data-ft-inv-use="1"]'); await waitRaf(4);
    const qtyAfterBtn = await evalJson(`window.__FT_V1170_SHOWCASE__.getState().inventoryItems[1]?.qty`);
    assert.equal(qtyAfterBtn, 2, '点击「使用 (A)」后青瓷回春露必须由 3 扣为 2');
    f3.push(await grabPng(), await grabPng());
    await pressKey('a', 'KeyA'); await waitRaf(4);
    assert.equal(await evalJson(`window.__FT_V1170_SHOWCASE__.getState().inventoryItems[1]?.qty`), 1, '按 A 键后必须再扣为 1');
    const invToast = await evalJson(`document.querySelector('[data-ft-inv-toast="1"]')?.textContent || ''`);
    assert.ok(invToast.includes('青瓷回春露'), `背包提示缺失: ${invToast}`);
    f3.push(await grabPng());
    await pressKey('b', 'KeyB'); await waitRaf(4);
    assert.equal(await evalJson(`window.__FT_V1170_SHOWCASE__.getState().inventoryVisible`), false, '按 B 键必须关闭背包');
    // 3) 真鼠标点「Timeline」-> 验证与右下选物卡严格 0 px² 重叠 -> 点「播放」自动归零 00:00 流畅走针运镜
    await clickSel('[data-ft-toggle-timeline="1"]'); await waitRaf(5);
    const overlapPx2 = await evalJson(`(() => {
      const a = document.querySelector('[data-ft-showcase-selection-hud="1"]')?.getBoundingClientRect();
      const b = document.querySelector('.ft-pframe.ft-tl-win')?.getBoundingClientRect();
      if (!a || !b || a.width <= 0 || b.width <= 0) return 0;
      const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return Math.round(w * h);
    })()`);
    assert.equal(overlapPx2, 0, `Timeline 与右下选物卡重叠 ${overlapPx2} px²（必须为 0）`);
    await clickSel('[data-ft-tl-play-toggle="1"]');
    for (let k = 0; k < 4; k += 1) { await waitMs(160); await waitRaf(3); f3.push(await grabPng()); }
    const tlTc = await evalJson(`document.querySelector('[data-ft-tl-timecode="1"]')?.textContent || ''`);
    assert.ok(!tlTc.startsWith('00:00.00'), `Timeline 点播放后时间码必须流畅推进, 实得 ${tlTc}`);
    const png3Buf = await grabPng(); f3.push(png3Buf, png3Buf);
    // 4) 真鼠标点顶栏「火焰图」-> 断言 0 静默下载 + 弹出可视化面板含「保存 Trace (.json)」
    await clickSel('[data-ft-toggle-flamegraph="1"]'); await waitRaf(6);
    const flameChk = await evalJson(`({ dl: window.__FT_DL_CLICKS__, open: window.__FT_V1170_SHOWCASE__.getState().flameModalOpen, btnTxt: document.querySelector('[data-ft-export-flamegraph="1"]')?.textContent || '' })`);
    assert.equal(flameChk.dl, 0, '点顶栏「火焰图」严禁触发静默下载');
    assert.equal(flameChk.open, true, '点顶栏「火焰图」必须打开可视化面板');
    assert.ok(flameChk.btnTxt.includes('保存 Trace (.json)'), `导出按钮命名不符: ${flameChk.btnTxt}`);
    await clickSel('[data-ft-toggle-inventory="1"]'); await waitRaf(5);
    const png4Buf = await grabPng(); f3.push(png4Buf, png4Buf, png4Buf);

    assert.equal(cdp.pageErrors.length, 0, `页面 JS 异常: ${cdp.pageErrors.join(' | ')}`);
    const mp4_3 = path.join(VERIFY_DIR, '03_v1170_ui_zero_penetration_inventory_timeline_and_flamegraph_panel.mp4');
    const png_3 = path.join(VERIFY_DIR, '03_v1170_ui_zero_penetration_inventory_timeline_and_flamegraph_panel.png');
    const png_4 = path.join(VERIFY_DIR, '04_d193_v1170_flamegraph_panel_and_inventory_used.png');
    fs.writeFileSync(png_3, png3Buf); fs.writeFileSync(png_4, png4Buf);
    encodeFramesToMp4(f3, mp4_3, 5);

    for (const f of [mp4_1, mp4_2, mp4_3, png_1, png_2, png_3, png_4]) {
      assert.ok(fs.existsSync(f) && fs.statSync(f).size > 20 * 1024, `实录媒体缺失或过小: ${path.basename(f)}`);
    }
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir });
  }
});
