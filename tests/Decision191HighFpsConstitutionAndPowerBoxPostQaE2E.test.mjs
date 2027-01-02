// Decision191HighFpsConstitutionAndPowerBoxPostQaE2E.test.mjs — 决策 #191 Wave 2 根导出/高帧低热宪法/Power Box_PostEffects/云影 & v1160 4P分屏 + v0920 低热默认双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftWorld from '../world/index.js';
import * as ftPresets from '../foundation/render-pipeline/FtHighFpsQualityPresets.js';
import * as ftCloud from '../foundation/atmosphere/FtCloudShadowProjection.js';
import * as ftBoxPost from '../rendering/box-render/FtBoxPostEffectsPass.js';
import * as ftGov from '../world/performance/FtHighFpsThermalBudgetGovernor.js';
import * as ftSplit from '../world/performance/FtSplitScreenBudgetPolicy.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd191-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 6) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d191-mp4-'));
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

test('D191-QA-01: 根导出收口 + 跨模块高帧低热/Box_PostEffects/云影/分屏联调 + 双零红线 + --release 0 B 物理剥离', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420 && !/from\s+['"]\.\/(editor|build-deploy|mcp)(\/|['"])/.test(indexSrc));
  for (const sub of [
    './foundation/render-pipeline/high-fps-presets', './foundation/atmosphere/cloud-shadow-projection',
    './rendering/box-render', './rendering/box-render/box-post-effects', './rendering/box-render/box-post-effects-shaders',
    './world/performance', './world/performance/thermal-governor', './world/performance/split-screen-policy',
  ]) assert.ok(pkg.exports[sub], `package.json 缺少子路径导出 ${sub}`);

  assert.equal(ftRoot.resolveHighFpsQualityPreset, ftPresets.resolveHighFpsQualityPreset);
  assert.equal(ftRoot.createFtCloudShadowController, ftCloud.createFtCloudShadowController);
  assert.equal(ftRoot.createFtBoxPostEffectsPass, ftBoxPost.createFtBoxPostEffectsPass);
  assert.equal(ftRoot.createFtHighFpsThermalBudgetGovernor, ftGov.createFtHighFpsThermalBudgetGovernor);
  assert.equal(ftRoot.FT_HIGH_FPS_THERMAL_STATES, ftGov.FT_THERMAL_STATES);
  assert.equal(ftRoot.createFtSplitScreenBudgetPolicy, ftSplit.createFtSplitScreenBudgetPolicy);
  assert.equal(ftWorld.performance.createFtHighFpsThermalBudgetGovernor, ftGov.createFtHighFpsThermalBudgetGovernor);

  // 1) 高帧低热 5 档 + 热控 Tier 0->3->0 滞回无重建 + 4P 分屏共享单 CSM + Box_PostEffects 0ms 跳过 + 云影 ±100m 零跳变
  for (const id of ['esports_240hz', 'high_fps_cool', 'split_screen_120hz', 'balanced_quality']) assert.equal(ftRoot.assertLowThermalDefaults(id).valid, true);
  assert.equal(ftRoot.assertLowThermalDefaults('photo_ultra').valid, false);
  const gov = ftRoot.createFtHighFpsThermalBudgetGovernor({ targetHz: 120, downshiftHoldFrames: 2, upshiftHoldFrames: 2, cooldownFrames: 0 });
  let snap = null;
  for (let i = 0; i < 4; i += 1) snap = gov.step({ frameMs: 5.5, gpuMs: 4.9 });
  assert.equal(snap.budgetStatus, 'GREEN_120'); assert.equal(snap.tier, 0);
  for (let i = 0; i < 16; i += 1) snap = gov.step({ frameMs: 11.4, gpuMs: 10.6 });
  assert.equal(snap.tier, 3); assert.equal(snap.requiresRtRebuild, false);
  for (let i = 0; i < 80; i += 1) snap = gov.step({ frameMs: 4.2, gpuMs: 3.8 });
  assert.equal(snap.tier, 0); gov.dispose();
  const split4 = ftRoot.computeSplitScreenBudgetPolicy({ playerCount: 4, targetHz: 120 });
  assert.equal(split4.sharedPrimaryCsm, true); assert.equal(split4.savedCsmPasses, 3); assert.equal(split4.secondaryPostScale, 0.5);
  const boxPass = ftRoot.createFtBoxPostEffectsPass({ backend: 'webgl2' });
  assert.equal(boxPass.execute({ cameraPos3: [0, 0, 0] }).skippedZeroCost, true); boxPass.dispose();
  const cloud = ftRoot.createFtCloudShadowController();
  const c0 = cloud.evaluateAt([80, 4, -60], { cameraPos: [70, 4, -55] }); cloud.applyOriginShift(-100, 0, 100);
  assert.ok(Math.abs(c0.attenuation - cloud.evaluateAt([-20, 4, 40], { cameraPos: [-30, 4, 45] }).attenuation) < 1e-12);
  assert.equal(cloud.evaluateAt([0, 0, 0], { isInterior: 1 }).attenuation, 1.0); cloud.dispose();

  // 2) 历史双零红线 + 59 文档 0 断链 + 宪法/Power 文档 0 盘符 + 0 商标 + editor 静态归零
  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true); assert.equal(audit.scan.totalFiles, 0); assert.equal(audit.scan.totalBareImports, 0); assert.equal(audit.scan.totalGlobalRefs, 0);
  const jsFiles = walkFiles(ENGINE_ROOT, new Set(['.js', '.mjs']), new Set(['.git', 'node_modules', 'tmp', '.trash', 'vendor', 'tests']));
  assert.deepEqual(jsFiles.filter((fp) => /catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(fs.readFileSync(fp, 'utf8'))).map((fp) => path.relative(ENGINE_ROOT, fp)), []);
  for (const docRel of ['docs/plan/HIGH_FPS_LOW_THERMAL_CONSTITUTION.md', 'docs/Power包的引用说明.md']) {
    assert.equal(/\b[A-Za-z]:\\/.test(fs.readFileSync(path.join(ENGINE_ROOT, docRel), 'utf8')), false, `${docRel} 含盘符`);
  }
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

  // 3) 跨仓 ReleaseBundleAuditor：--release 保 6 份运行期新核且 0 B 剥离 editor/build-deploy/docs
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d191-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/foundation/render-pipeline', 'FTEngine/foundation/atmosphere', 'FTEngine/rendering/box-render', 'FTEngine/world/performance', 'FTEngine/editor/panels', 'FTEngine/build-deploy', 'FTEngine/docs/plan']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { resolveHighFpsQualityPreset } from './FTEngine/foundation/render-pipeline/FtHighFpsQualityPresets.js'; console.log(resolveHighFpsQualityPreset().id);\n");
    const keepFiles = ['foundation/render-pipeline/FtHighFpsQualityPresets.js', 'foundation/atmosphere/FtCloudShadowProjection.js', 'rendering/box-render/FtBoxPostEffectsShaders.js', 'rendering/box-render/FtBoxPostEffectsPass.js', 'world/performance/FtHighFpsThermalBudgetGovernor.js', 'world/performance/FtSplitScreenBudgetPolicy.js'];
    for (const f of [...keepFiles, 'editor/panels/FtQuickStatisticsPanel.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/plan/HIGH_FPS_LOW_THERMAL_CONSTITUTION.md'), path.join(src, 'FTEngine/docs/plan/HIGH_FPS_LOW_THERMAL_CONSTITUTION.md'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd191-rel', productName: 'D191', appIdentifier: 'com.feitu.d191', version: '0.40.0.0', semverVersion: '0.40.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of keepFiles) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D191-QA-02: 隔离 WebGPU Chromium 实录双支 1440×810 MP4 + 3 高清图（高帧低热宪法/Box_PostEffects/云影 & v1160 4P分屏 + v0920 低热默认）', { timeout: 180000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d191-e2e-'));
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
    const waitReady = async (expr, label, timeoutMs = 45000) => { const t0 = Date.now(); while (Date.now() - t0 < timeoutMs) { if (await evalJson(expr)) return; await waitMs(150); } throw new Error(`超时: ${label}`); };
    const waitRaf = (n = 4) => evalJson(`new Promise((r) => { let k = ${n}; const f = () => (--k <= 0 ? r(true) : requestAnimationFrame(f)); requestAnimationFrame(f); })`);

    // ═══ Video 1: 高帧低热 5 档 + 热控 Tier 0->3->0 + Power Box_PostEffects 4 预设 + 双层云影 + 真实 FtQuickStatisticsPanel ═══
    const f1 = [];
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitReady('document.readyState === "complete"', 'examples/index.html');
    const v1Init = await evalJson(`(async () => {
      const [presets, govMod, splitMod, boxMod, cloudMod, statsMod, tokensMod] = await Promise.all([
        import('/foundation/render-pipeline/FtHighFpsQualityPresets.js'), import('/world/performance/FtHighFpsThermalBudgetGovernor.js'),
        import('/world/performance/FtSplitScreenBudgetPolicy.js'), import('/rendering/box-render/FtBoxPostEffectsShaders.js'),
        import('/foundation/atmosphere/FtCloudShadowProjection.js'), import('/editor/panels/FtQuickStatisticsPanel.js'), import('/editor/ui-core/FtUiTokens.js'),
      ]);
      tokensMod.applyFtUiTheme('song_dunhuang', { doc: document, win: window, persist: false, broadcast: false });
      document.body.textContent = '';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:#111214;font-family:"Microsoft YaHei",system-ui,sans-serif;color:#DED9CE;';
      const hdr = document.createElement('div'); hdr.style.cssText = 'position:fixed;top:0;left:0;right:0;height:42px;box-sizing:border-box;padding:0 16px;display:flex;align-items:center;justify-content:space-between;background:#17191C;border-bottom:1px solid rgba(222,217,206,.14);z-index:20;';
      const title = document.createElement('span'); title.textContent = 'FTEngine v0.40.0.0 · 决策 #191 高帧低热宪法 (120–240Hz) · Power Box_PostEffects · 双层云影 · 分屏共享 CSM';
      title.style.cssText = 'font-size:13px;font-weight:700;color:#C49B5C;line-height:1.2;white-space:nowrap;';
      const badge = document.createElement('span'); badge.style.cssText = 'font-size:12px;color:#70AE90;font-weight:700;line-height:1.2;white-space:nowrap;';
      hdr.append(title, badge); document.body.appendChild(hdr);
      const cv = document.createElement('canvas'); cv.width = 1094; cv.height = 750;
      cv.style.cssText = 'position:fixed;left:12px;top:50px;width:1094px;height:750px;border-radius:8px;border:1px solid rgba(222,217,206,.12);';
      document.body.appendChild(cv);
      const panel = statsMod.createFtQuickStatisticsPanel({ container: document.body, initiallyOpen: true, title: 'FT Statistics · 高帧低热红绿灯' });
      const gov = govMod.createFtHighFpsThermalBudgetGovernor({ targetHz: 120, downshiftHoldFrames: 1, upshiftHoldFrames: 1, cooldownFrames: 0 });
      const cloud = cloudMod.createFtCloudShadowController();
      const history = [], FNT = '600 12px "Microsoft YaHei",system-ui,sans-serif', FNT_SM = '500 11px "Microsoft YaHei",system-ui,sans-serif';
      window.__D191_V1__ = {
        step(cfg) {
          if (cfg.targetHz) gov.setTargetHz(cfg.targetHz);
          let snap = null; for (let i = 0; i < (cfg.ticks || 3); i += 1) snap = gov.step({ frameMs: cfg.frameMs, gpuMs: cfg.gpuMs, activeViewports: cfg.players || 1 });
          history.push({ frameMs: cfg.frameMs, tier: snap.tier });
          const splitPol = splitMod.computeSplitScreenBudgetPolicy({ playerCount: cfg.players || 1, targetHz: snap.targetHz });
          badge.textContent = cfg.banner;
          panel.update({
            fps: Math.round(1000 / Math.max(1, cfg.frameMs)), frameMs: cfg.frameMs, cpuMs: Number((cfg.frameMs * 0.25).toFixed(2)), gpuMs: cfg.gpuMs, gpuUtilPct: cfg.util,
            width: 1440, height: 810, renderScale: splitPol.effectiveRenderScale, drawCalls: 42 + (cfg.players || 1) * 14, sourceTris: 2800000, uniqueTris: 310000, hwTris: 240000, swTris: 70000,
            perPass: [{ name: 'Depth+Opaque', gpuMs: Number((cfg.gpuMs * 0.44).toFixed(2)) }, { name: 'Shared CSM', gpuMs: Number((cfg.gpuMs * 0.22).toFixed(2)) }, { name: 'Box_PostEffects', gpuMs: cfg.outsideBox ? 0 : 0.32 }, { name: 'CloudShadow', gpuMs: 0.06 }],
            thermalBudget: { ...snap, mitigationTier: snap.tier, activeViewports: splitPol.playerCount, savedCsmPasses: splitPol.savedCsmPasses },
          });
          const ctx = cv.getContext('2d'); ctx.fillStyle = '#111214'; ctx.fillRect(0, 0, cv.width, cv.height);
          const drawCard = (x, y, w, h, h1, sub) => {
            ctx.fillStyle = '#17191C'; ctx.fillRect(x, y, w, h); ctx.strokeStyle = 'rgba(222,217,206,.14)'; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
            ctx.fillStyle = '#C49B5C'; ctx.font = FNT; ctx.fillText(h1, x + 12, y + 22); ctx.fillStyle = '#9A968D'; ctx.font = FNT_SM; ctx.fillText(sub, x + 12, y + 40);
          };
          drawCard(8, 8, 534, 360, '1. 120–240Hz 高帧低热预算治理器 (FtHighFpsThermalBudgetGovernor)', '当前: ' + snap.budgetStatus + ' · 热态 ' + snap.thermalState + ' · Tier ' + snap.tier + ' · RT重建=' + String(snap.requiresRtRebuild));
          const gx = 24, gy = 58, gw = 498, gh = 160, yOf = (ms) => gy + gh - Math.min(1, ms / 14) * (gh - 12) - 6;
          ctx.fillStyle = '#0F1113'; ctx.fillRect(gx, gy, gw, gh);
          for (const [ms, col, tag] of [[4.16, '#5A9478', '240Hz 4.16ms'], [8.33, '#C49B5C', '120Hz 8.33ms']]) {
            const yy = yOf(ms); ctx.strokeStyle = col; ctx.setLineDash([5, 4]); ctx.beginPath(); ctx.moveTo(gx, yy); ctx.lineTo(gx + gw, yy); ctx.stroke(); ctx.setLineDash([]);
            ctx.fillStyle = col; ctx.font = FNT_SM; ctx.fillText(tag, gx + gw - 96, yy - 4);
          }
          ctx.strokeStyle = '#70AE90'; ctx.lineWidth = 2.5; ctx.beginPath();
          history.forEach((pt, i) => { const px = gx + 14 + (i / 15) * (gw - 28), py = yOf(pt.frameMs); if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); });
          ctx.stroke(); ctx.lineWidth = 1;
          history.forEach((pt, i) => { const px = gx + 14 + (i / 15) * (gw - 28), py = yOf(pt.frameMs); ctx.fillStyle = pt.tier >= 2 ? '#B65B52' : (pt.frameMs <= 4.16 ? '#70AE90' : '#C49B5C'); ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.fill(); });
          presets.listHighFpsQualityPresets().forEach((item, idx) => {
            const p = presets.resolveHighFpsQualityPreset(item.id), ry = 232 + idx * 25, act = p.id === cfg.presetId;
            ctx.fillStyle = act ? 'rgba(90,148,120,.22)' : '#1E2126'; ctx.fillRect(24, ry, 498, 21);
            ctx.fillStyle = act ? '#70AE90' : '#DED9CE'; ctx.font = FNT_SM; ctx.fillText(p.id + ' (' + p.targetFps + 'Hz / ' + p.frameBudgetMs + 'ms)', 32, ry + 14);
            ctx.fillStyle = p.isDefaultFactory ? '#C49B5C' : '#9A968D'; ctx.fillText('热余量>=' + p.thermalHeadroomPct + '% · 雾=' + p.fogMode + ' · 共享CSM=' + (p.sharedPrimaryCsm ? 'ON' : 'OFF'), 250, ry + 14);
          });
          const bp = boxMod.FT_BOX_POST_EFFECT_PRESETS[cfg.boxPreset], bx = 572, by = 58, bw = 494, bh = 286, rect = [0.14, 0.14, 0.86, 0.86];
          drawCard(552, 8, 534, 360, '2. Power Box_PostEffects 单 Pass 局部后效 (0 StorageBuffer)', '预设: ' + bp.label + ' (' + bp.id + ') · ' + (cfg.outsideBox ? '盒外 0ms 跳过' : '裁剪区内单 Pass 生效'));
          const cols = 64, rows = 36, cw = bw / cols, ch = bh / rows;
          for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) {
            const u = (c + 0.5) / cols, v = (r + 0.5) / rows, ck = ((Math.floor(u * 12) + Math.floor(v * 8)) & 1) ? 0.58 : 0.34;
            let R = 0.22 + u * 0.45 * ck, G = 0.26 + (1 - v) * 0.42 * ck, B = 0.32 + (1 - u) * 0.38 * ck;
            if (!cfg.outsideBox) {
              const ev = boxMod.evaluateBoxPostEffectPixelCpu({ uv: [u, v], screenRect: rect, preset: bp, masterWeight: 1.0 });
              if (ev.insideRect) {
                const fd = bp.localFogDensity * Math.min(1, Math.max(0, v * 0.85 + 0.15)), va = ev.vignetteAlpha;
                R = (R * (1 - fd) + bp.tintColor[0] * fd + ev.chromaticOffset[0] * 12) * (1 - va) + bp.vignetteColor[0] * va;
                G = (G * (1 - fd) + bp.tintColor[1] * fd) * (1 - va) + bp.vignetteColor[1] * va;
                B = (B * (1 - fd) + bp.tintColor[2] * fd - ev.chromaticOffset[1] * 12) * (1 - va) + bp.vignetteColor[2] * va;
              }
            }
            ctx.fillStyle = 'rgb(' + Math.round(Math.max(0, Math.min(1, R)) * 255) + ',' + Math.round(Math.max(0, Math.min(1, G)) * 255) + ',' + Math.round(Math.max(0, Math.min(1, B)) * 255) + ')';
            ctx.fillRect(bx + c * cw, by + r * ch, Math.ceil(cw), Math.ceil(ch));
          }
          ctx.strokeStyle = cfg.outsideBox ? '#9A968D' : '#C49B5C'; ctx.lineWidth = 2; ctx.strokeRect(bx + rect[0] * bw, by + rect[1] * bh, (rect[2] - rect[0]) * bw, (rect[3] - rect[1]) * bh); ctx.lineWidth = 1;
          ctx.fillStyle = 'rgba(17,18,20,.84)'; ctx.fillRect(bx + 10, by + bh - 30, 360, 22); ctx.fillStyle = '#DED9CE'; ctx.font = FNT_SM;
          ctx.fillText(cfg.outsideBox ? '相机位于盒体之外 -> Execute 跳过 (0ms / 0 Dispatch)' : 'WGSL Compute + GLSL300 双端同源 · 稳态 0 BindGroup', bx + 18, by + bh - 15);
          drawCard(8, 380, 534, 360, '3. FtCloudShadowProjection 零光源双层流动云影 (<0.08ms)', 't=' + cfg.timeSec.toFixed(1) + 's · 室内屋顶 isInterior=1 恒 1.000 · ±100m 原点漂移 0 跳变');
          const cx0 = 24, cy0 = 430, cw0 = 498, ch0 = 294, gC = 52, gR = 30, tc = cw0 / gC, tr = ch0 / gR;
          for (let r = 0; r < gR; r += 1) for (let c = 0; c < gC; c += 1) {
            const wx = (c - gC * 0.5) * 3.8, wz = (r - gR * 0.5) * 3.8, isIn = (c >= 36 && c <= 47 && r >= 6 && r <= 15) ? 1 : 0;
            const res = cloud.evaluateAt([wx, Math.sin(wx * 0.05) * 6, wz], { cameraPos: [0, 12, 0], timeSec: cfg.timeSec, isInterior: isIn });
            const bR = isIn ? 186 : 112, bG = isIn ? 162 : 148, bB = isIn ? 118 : 110;
            ctx.fillStyle = 'rgb(' + Math.round(bR * res.shadowRgb[0]) + ',' + Math.round(bG * res.shadowRgb[1]) + ',' + Math.round(bB * res.shadowRgb[2]) + ')';
            ctx.fillRect(cx0 + c * tc, cy0 + r * tr, Math.ceil(tc), Math.ceil(tr));
          }
          ctx.strokeStyle = '#C49B5C'; ctx.lineWidth = 2; ctx.strokeRect(cx0 + 36 * tc, cy0 + 6 * tr, 12 * tc, 10 * tr); ctx.lineWidth = 1;
          ctx.fillStyle = 'rgba(17,18,20,.84)'; ctx.fillRect(cx0 + 36 * tc, cy0 + 6 * tr + 2, 114, 18); ctx.fillStyle = '#DED9CE'; ctx.font = FNT_SM; ctx.fillText('室内屋顶 1.000', cx0 + 36 * tc + 6, cy0 + 6 * tr + 15);
          drawCard(552, 380, 534, 360, '4. FtSplitScreenBudgetPolicy 2P/4P 分屏共享主光 CSM', '单套主光 CSM 全视口复用 · 次视口半分辨后效 (0.5×) · 高帧不降频');
          [1, 2, 4].forEach((pc, idx) => {
            const pol = splitMod.computeSplitScreenBudgetPolicy({ playerCount: pc, targetHz: 120 }), yy = 450 + idx * 88;
            ctx.fillStyle = (cfg.players === pc) ? 'rgba(90,148,120,.2)' : '#1E2126'; ctx.fillRect(572, yy, 494, 72);
            ctx.strokeStyle = (cfg.players === pc) ? '#5A9478' : 'rgba(222,217,206,.12)'; ctx.strokeRect(572.5, yy + 0.5, 493, 71);
            ctx.fillStyle = '#DED9CE'; ctx.font = FNT; ctx.fillText(pc + 'P 分屏 (' + pol.layoutId + ') · 共享主光 CSM: ON (省 ' + pol.savedCsmPasses + ' 次 Pass)', 586, yy + 24);
            ctx.fillStyle = '#9A968D'; ctx.font = FNT_SM; ctx.fillText('渲染缩放=' + pol.effectiveRenderScale + '× · 次视口后效=' + pol.secondaryPostScale + '× · 阴影图集=' + pol.shadowAtlasSize + 'px · 单视口=' + pol.perViewportFrameBudgetMs.toFixed(2) + 'ms', 586, yy + 44);
            ctx.fillStyle = '#111214'; ctx.fillRect(586, yy + 54, 466, 8); ctx.fillStyle = pc === 4 ? '#70AE90' : (pc === 2 ? '#5A8FA3' : '#C49B5C'); ctx.fillRect(586, yy + 54, Math.round(466 * Math.min(1, 1 - pol.savedCsmPasses * 0.2)), 8);
          });
          return { tier: snap.tier, status: snap.budgetStatus };
        },
        disposeAndCheck4Rounds() {
          panel.dispose(); gov.dispose(); cloud.dispose();
          const before = document.querySelectorAll('.ft-stat-panel').length;
          for (let r = 0; r < 4; r += 1) {
            const p = statsMod.createFtQuickStatisticsPanel({ container: document.body, initiallyOpen: true });
            p.update({ fps: 120, frameMs: 6.2, gpuMs: 5.1, thermalBudget: { targetHz: 120, p95FrameMs: 6.2, headroomPct: 38, thermalState: 'COOL', budgetStatus: 'GREEN_120', activeViewports: 4, savedCsmPasses: 3 } });
            p.dispose();
          }
          return { before, after: document.querySelectorAll('.ft-stat-panel').length };
        },
      };
      return true;
    })()`);
    assert.equal(v1Init, true);
    const v1Seq = [
      { targetHz: 240, frameMs: 3.1, gpuMs: 2.7, util: 42, presetId: 'esports_240hz', boxPreset: 'underwater', outsideBox: true, players: 1, timeSec: 0, banner: 'Stage 1 · 240Hz 竞技档 GREEN_240 · 盒外 0ms 跳过' },
      { targetHz: 240, frameMs: 3.4, gpuMs: 2.9, util: 45, presetId: 'esports_240hz', boxPreset: 'underwater', outsideBox: false, players: 1, timeSec: 4, banner: 'Stage 1 · 240Hz 竞技档 · 水下折射盒生效' },
      { targetHz: 120, frameMs: 5.8, gpuMs: 5.0, util: 56, presetId: 'high_fps_cool', boxPreset: 'underwater', outsideBox: false, players: 2, timeSec: 9, banner: 'Stage 2 · 默认 120Hz 高帧低热档 GREEN_120 · 2P 省 1 CSM' },
      { targetHz: 120, frameMs: 6.1, gpuMs: 5.3, util: 59, presetId: 'high_fps_cool', boxPreset: 'poison_mist', outsideBox: false, players: 2, timeSec: 15, banner: 'Stage 2 · 120Hz 高帧低热档 · 毒雾局部盒生效' },
      { targetHz: 120, frameMs: 9.8, gpuMs: 9.2, util: 88, presetId: 'balanced_quality', boxPreset: 'portal_warp', outsideBox: false, players: 2, timeSec: 21, banner: 'Stage 3 · 帧时超标触发自动降级 Tier 1 (0 RT 重建)' },
      { targetHz: 120, frameMs: 11.6, gpuMs: 10.9, util: 96, presetId: 'photo_ultra', boxPreset: 'portal_warp', outsideBox: false, players: 4, timeSec: 27, ticks: 8, banner: 'Stage 3 · HOT 过载自动逐级降级至 Tier 3 · 传送门空间扭曲盒' },
      { targetHz: 120, frameMs: 4.8, gpuMs: 4.2, util: 50, presetId: 'split_screen_120hz', boxPreset: 'blink_vignette', outsideBox: false, players: 4, timeSec: 34, ticks: 65, banner: 'Stage 4 · 降温滞回恢复 -> 4P 分屏共享单 CSM (省 3 次)' },
      { targetHz: 120, frameMs: 4.5, gpuMs: 3.9, util: 48, presetId: 'split_screen_120hz', boxPreset: 'blink_vignette', outsideBox: false, players: 4, timeSec: 42, ticks: 90, banner: 'Stage 4 · COOL 恢复 Tier 0 · 眨眼椭圆暗角 + 4P 省 3 次 CSM' },
    ];
    let png1Buf = null;
    for (let i = 0; i < v1Seq.length; i += 1) {
      await evalJson(`window.__D191_V1__.step(${JSON.stringify(v1Seq[i])})`);
      await waitRaf(2);
      const shot = await grabPng(); f1.push(shot, shot);
      if (i === 7) png1Buf = shot;
    }
    const leakRes = await evalJson('window.__D191_V1__.disposeAndCheck4Rounds()');
    assert.equal(leakRes.before, 0); assert.equal(leakRes.after, 0);
    const mp4_1 = path.join(VERIFY_DIR, '01_high_fps_120_240hz_budget_power_box_post_and_cloud_shadow.mp4');
    const png_1 = path.join(VERIFY_DIR, '01_high_fps_120_240hz_budget_power_box_post_and_cloud_shadow.png');
    fs.writeFileSync(png_1, png1Buf); encodeFramesToMp4(f1, mp4_1, 6);

    // ═══ Video 2: 真 v1160 1P->2P->4P 共享单 CSM + 真 WebGPU v0920 低热默认开机 & 5档画质/3主题切换 ═══
    const f2 = [];
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1160-multi-camera-stack-pip-splitscreen-demo.html` });
    await waitReady('Boolean(window.__FT_V1160_API__?.getHighFpsBudget)', 'v1160 ready');
    await waitRaf(6); f2.push(await grabPng(), await grabPng());
    await evalJson(`window.__FT_V1160_API__.setMode('split_2p')`); await waitMs(180); await waitRaf(6);
    const b2p = await evalJson(`window.__FT_V1160_API__.getHighFpsBudget()`);
    assert.equal(b2p.activeViewports, 2); assert.equal(b2p.sharedPrimaryCsm, true); assert.equal(b2p.savedCsmPasses, 1);
    f2.push(await grabPng(), await grabPng());
    await evalJson(`window.__FT_V1160_API__.setMode('split_4p')`); await waitMs(180); await waitRaf(8);
    const b4p = await evalJson(`window.__FT_V1160_API__.getHighFpsBudget()`);
    assert.equal(b4p.schema, 'ft.perf.high-fps-thermal-budget/v1'); assert.equal(b4p.activeViewports, 4);
    assert.equal(b4p.sharedPrimaryCsm, true); assert.equal(b4p.savedCsmPasses, 3); assert.equal(b4p.secondaryPostScale, 0.5);
    const hud4pTxt = await evalJson(`document.getElementById('badge-csm')?.textContent || ''`);
    assert.ok(hud4pTxt.includes('省 3'), `v1160 4P HUD 应实时显示省 3 次 CSM, 实得 ${hud4pTxt}`);
    const png2Buf = await grabPng(); f2.push(png2Buf, png2Buf, png2Buf);

    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    await waitReady(`Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`, 'v0920 WebGPU ready', 60000);
    await evalJson(`document.getElementById('btn-top-stats')?.click()`);
    await waitMs(220); await waitRaf(8);
    const v0920Def = await evalJson(`(() => {
      const api = window.__FT_REAL_NANITE_API__; api.setAutoOrbit?.(false);
      return { sw: api.getDefaultLowThermalSwitches(), tb: api.getHighFpsThermalTelemetry(), lamp: document.getElementById('st-budget-lamp')?.textContent || '', therm: document.getElementById('st-thermal-budget')?.textContent || '' };
    })()`);
    for (const k of ['froxel3d', 'skyLut', 'ssr', 'vsm16k', 'physicalLens']) assert.equal(v0920Def.sw[k], false, `v0920 默认开机重型开关 ${k} 必须关闭`);
    assert.ok(/sh16/i.test(String(v0920Def.sw.giMode)), `v0920 默认 GI 应为 SH16, 实得 ${v0920Def.sw.giMode}`);
    assert.equal(v0920Def.sw.staticDynamicShadowSplit, true);
    assert.equal(v0920Def.tb.schema, 'ft.perf.high-fps-thermal-budget/v1');
    assert.ok(v0920Def.lamp.length > 0 && v0920Def.therm.length > 0);
    f2.push(await grabPng(), await grabPng());

    for (const presetId of ['esports_240hz', 'split_screen_120hz', 'balanced_quality', 'photo_ultra', 'high_fps_cool']) {
      await evalJson(`window.__FT_REAL_NANITE_API__.setHighFpsQualityPreset(${JSON.stringify(presetId)})`);
      await waitRaf(5); f2.push(await grabPng());
    }
    const restoredSw = await evalJson('window.__FT_REAL_NANITE_API__.getDefaultLowThermalSwitches()');
    assert.equal(restoredSw.froxel3d, false); assert.equal(restoredSw.skyLut, false); assert.equal(restoredSw.ssr, false); assert.equal(restoredSw.vsm16k, false);

    for (const th of ['studio_slate', 'celadon_mist']) {
      await evalJson(`window.__FT_V0920_UX__?.themeSelector?.setTheme?.(${JSON.stringify(th)})`);
      await waitMs(120); await waitRaf(5); f2.push(await grabPng());
    }
    assert.equal(await evalJson(`document.documentElement.getAttribute('data-ft-theme')`), 'celadon_mist');
    const png3Buf = await grabPng(); f2.push(png3Buf, png3Buf);

    assert.equal(cdp.pageErrors.length, 0, `页面 JS 异常: ${cdp.pageErrors.join(' | ')}`);
    const mp4_2 = path.join(VERIFY_DIR, '02_v1160_4p_splitscreen_shared_csm_and_v0920_cool_default.mp4');
    const png_2 = path.join(VERIFY_DIR, '02_v1160_4p_splitscreen_shared_csm_and_v0920_cool_default.png');
    const png_3 = path.join(VERIFY_DIR, '03_d191_v0920_cool_default_stats_and_celadon_mist.png');
    fs.writeFileSync(png_2, png2Buf); fs.writeFileSync(png_3, png3Buf);
    encodeFramesToMp4(f2, mp4_2, 6);

    for (const f of [mp4_1, mp4_2, png_1, png_2, png_3]) assert.ok(fs.existsSync(f) && fs.statSync(f).size > 20 * 1024, `实录媒体缺失或过小: ${path.basename(f)}`);
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir });
  }
});
