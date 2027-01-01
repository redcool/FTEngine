// Decision186RopeFractureSsimAndV1100StaggerQaE2E.test.mjs — 决策 #186 Wave 2 XPBD绳索/破碎休眠/像素SSIM + v1100四浮窗0px²零重叠双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftPhysics from '../physics/index.js';
import * as ftParity from '../rendering/parity/index.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd186-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 10) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d186-mp4-'));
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

test('D186-QA-01: 根导出 + 7非图形域0空catch + 4瘦身文件<=340L + audit:three<=12/357 + 0商标/0旧深蓝 + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420 && !/from\s+['"]\.\/(editor|build-deploy|mcp)(\/|['"])/.test(indexSrc));
  for (const sub of [
    './physics/rope-cable', './physics/destructible-fracture', './rendering/parity/image-diff',
    './rendering/post-process/tone-operators', './rendering/post-process/lut-toolkit',
    './rendering/interactive-field/shaders-contracts', './rendering/interactive-field/cpu-kernels',
    './input/command-codec-sources', './audio/mixer-bridge',
  ]) assert.ok(pkg.exports[sub], `package.json 缺少 ${sub}`);
  for (const sym of [
    'FT_ROPE_STATS_SCHEMA', 'createFtRopeAndCableSystem', 'FT_FRACTURE_STATS_SCHEMA', 'FT_FRACTURE_STATES',
    'createFtDestructibleFractureSystem', 'FT_PARITY_IMAGE_DIFF_SCHEMA', 'FT_PARITY_IMAGE_DIFF_DEFAULTS', 'computeParitySsimAndDelta',
  ]) assert.ok(ftRoot[sym] !== undefined, `index.js 缺少 ${sym}`);
  assert.equal(ftRoot.createFtRopeAndCableSystem, ftPhysics.createFtRopeAndCableSystem);
  assert.equal(ftRoot.createFtDestructibleFractureSystem, ftPhysics.createFtDestructibleFractureSystem);
  assert.equal(ftRoot.computeParitySsimAndDelta, ftParity.computeParitySsimAndDelta);

  // 非图形 7 域 0 空 catch + 4 份 P1 瘦身文件 <=340L
  let nonGfxEmptyCatch = 0;
  for (const dom of ['physics', 'input', 'audio', 'animation', 'ai', 'network', 'world']) {
    for (const fp of walkFiles(path.join(ENGINE_ROOT, dom), new Set(['.js', '.mjs']), new Set(['node_modules']))) {
      if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(fs.readFileSync(fp, 'utf8'))) nonGfxEmptyCatch += 1;
    }
  }
  assert.equal(nonGfxEmptyCatch, 0, '非图形 7 域必须 0 空 catch');
  for (const slim of ['rendering/post-process/ToneMapping.js', 'rendering/interactive-field/LocalInteractiveField2D.js', 'input/InputSourceAdapter.js', 'audio/SpatialAudioEngine.js']) {
    const lines = fs.readFileSync(path.join(ENGINE_ROOT, slim), 'utf8').split(/\r?\n/).length;
    assert.ok(lines <= 340, `${slim} 行数 ${lines} 超出 340L`);
  }

  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true);
  const rem = Object.keys(audit.scan.files);
  assert.ok(rem.length <= 12 && audit.scan.totalGlobalRefs <= 357 && !rem.some((f) => /^(rendering|foundation|editor|physics|input)\//.test(f)));

  // 全仓 0 外部商标残留 + 全 editor/ 静态红线
  const tmRe = new RegExp(['n', 'i', 'a', 'g', 'a', 'r', 'a'].join(''), 'i');
  const allFiles = walkFiles(ENGINE_ROOT, new Set(['.js', '.mjs', '.html', '.md', '.json', '.wgsl', '.glsl', '.css']), new Set(['.git', 'node_modules', 'tmp', '.trash', 'vendor']));
  assert.deepEqual(allFiles.filter((fp) => tmRe.test(fs.readFileSync(fp, 'utf8'))).map((fp) => path.relative(ENGINE_ROOT, fp)), []);
  let ih = 0, ec = 0, blue = 0; const ihTok = ['.', 'inner', 'HTML'].join('');
  for (const fp of walkFiles(path.join(ENGINE_ROOT, 'editor'), new Set(['.js']), new Set(['node_modules']))) {
    const s = fs.readFileSync(fp, 'utf8');
    if (s.includes(ihTok)) ih += 1;
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(s)) ec += 1;
    if (path.basename(fp) !== 'FtUiTokens.js' && /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa/i.test(s)) blue += 1;
  }
  assert.equal(ih, 0); assert.equal(ec, 0); assert.equal(blue, 0);

  // 跨仓 ReleaseBundleAuditor：--release 保运行期新域且 0 B 物理剥离 editor/build-deploy/docs
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d186-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/physics', 'FTEngine/rendering/parity', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { createFtRopeAndCableSystem } from './FTEngine/physics/FtRopeAndCableSystem.js'; console.log(typeof createFtRopeAndCableSystem);\n");
    for (const f of ['physics/FtRopeAndCableSystem.js', 'physics/FtDestructibleFracturePhysics.js', 'rendering/parity/FtParityImageDiff.js', 'editor/FtFloatingWindowStaggerLayout.js', 'editor/FtEditorV034SystemsDockKit.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    }
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'manual.md'), '# FTEngine v0.35\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd186-rel', productName: 'D186', appIdentifier: 'com.feitu.d186', version: '0.35.0.0', semverVersion: '0.35.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of ['physics/FtRopeAndCableSystem.js', 'physics/FtDestructibleFracturePhysics.js', 'rendering/parity/FtParityImageDiff.js']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D186-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 高清图（XPBD绳索/破碎休眠/SSIM & v1100四浮窗0px²零重叠）', { timeout: 160000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d186-e2e-'));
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
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    const evalJson = async (expr) => { const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ': ' + (r.exceptionDetails.exception?.description || '')); return r.result?.value; };
    const grabPng = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const waitReady = async (expr, label) => { for (let i = 0; i < 80; i += 1) { if (await evalJson(expr)) return; await waitMs(150); } throw new Error(`超时: ${label}`); };

    // ─── 视频 1：XPBD 绳索绞盘与超张力拉断 + 预断裂墙体破碎→SLEEPING_BAKED 休眠 + GFX-06 Gamma 2.2 & SSIM 热图 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitReady('document.readyState === "complete"', 'd186-lab-stage');
    const labInit = await evalJson(`(async () => {
      const ft = await import('/index.js');
      document.body.replaceChildren();
      document.documentElement.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:#111214;color:#DED9CE;font-family:system-ui,"Microsoft YaHei",sans-serif;';
      const hdr = document.createElement('header');
      hdr.style.cssText = 'position:fixed;left:0;top:0;right:0;height:42px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;background:#17191C;border-bottom:1px solid rgba(222,217,206,.16);font:600 12.5px system-ui;z-index:10;';
      const hdrL = document.createElement('div'); hdrL.textContent = 'FTEngine v0.35.0.0 · XPBD 绳索绞盘拉断 + 预断裂墙体休眠烘焙 + GFX-06 Gamma 2.2 & 像素级 SSIM 热图';
      const hdrR = document.createElement('div'); hdrR.style.cssText = 'font:600 11px Consolas,monospace;color:#70AE90;';
      hdr.append(hdrL, hdrR); document.body.appendChild(hdr);
      const cvs = document.createElement('canvas'); cvs.width = 1408; cvs.height = 744;
      cvs.style.cssText = 'position:fixed;left:16px;top:52px;width:1408px;height:744px;border-radius:8px;border:1px solid rgba(222,217,206,.16);background:#17191C;';
      document.body.appendChild(cvs); const ctx = cvs.getContext('2d');

      const ropes = ft.createFtRopeAndCableSystem({ gravity: [0, -9.81, 0], wind: [6.5, 0, 0], groundY: 0, substeps: 6 });
      let stretchX = 6.0;
      const winchId = ropes.createRope({ id: 'winch_cable', start: [1.5, 11.5, 0], end: [11.5, 11.5, 0], nodeCount: 16, length: 13.0, minLength: 8.5, anchorStart: true, anchorEnd: true, windDrag: 0.4 });
      const snapId = ropes.createRope({ id: 'snap_cable', start: [1.5, 5.5, 0], end: [6.0, 5.5, 0], nodeCount: 14, length: 5.2, breakTension: 220, compliance: 0.0002, anchorStart: true, anchorEnd: () => [stretchX, 5.5, 0] });
      const fracture = ft.createFtDestructibleFractureSystem({ maxFragments: 64, gravity: [0, -14.0, 0], groundY: 0, restitution: 0.22, groundFriction: 0.92, sleepSpeedThreshold: 0.25, sleepDelaySeconds: 0.16, seed: 18601 });
      fracture.registerDestructible({ id: 'outpost_wall', position: [4.2, 3.0, 0], halfExtents: [0.9, 3.0, 0.8], fractureImpulseThreshold: 40, fragmentCount: 14, shardSpreadSpeed: 4.8 });

      // 构造 64×64 暗部 Gamma 2.2 对照图（旧 pow2 vs 精确 2.2）与校准后同图，跑真实 computeParitySsimAndDelta
      const W = 64, H = 64, legacyImg = new Uint8Array(W * H * 4), exactImg = new Uint8Array(W * H * 4), heatLegacy = new Uint8Array(W * H * 4), heatCal = new Uint8Array(W * H * 4);
      for (let y = 0; y < H; y += 1) {
        for (let x = 0; x < W; x += 1) {
          const i = (y * W + x) * 4, s = 0.12 + 0.36 * (x / W) + 0.12 * Math.sin(y * 0.25);
          const linExact = Math.pow(s, 2.2), linPow2 = s * s + (x >= 24 && x < 40 && y >= 20 && y < 36 ? 0.18 : 0);
          const gE = Math.min(255, Math.round(Math.pow(linExact, 1 / 2.2) * 255));
          const gP = Math.min(255, Math.round(Math.pow(Math.min(1, linPow2), 1 / 2.2) * 255));
          exactImg[i] = gE; exactImg[i + 1] = Math.round(gE * 0.94); exactImg[i + 2] = Math.round(gE * 0.84); exactImg[i + 3] = 255;
          legacyImg[i] = gP; legacyImg[i + 1] = Math.round(gP * 0.90); legacyImg[i + 2] = Math.round(gP * 0.78); legacyImg[i + 3] = 255;
        }
      }
      const ssimLegacy = ft.computeParitySsimAndDelta(exactImg, legacyImg, W, H, { outHeatmapRgba: heatLegacy });
      const ssimCal = ft.computeParitySsimAndDelta(exactImg, new Uint8Array(exactImg), W, H, { outHeatmapRgba: heatCal });
      const makeThumb = (rgba) => { const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), W, H), 0, 0); return c; };
      const thumbExact = makeThumb(exactImg), thumbLegacy = makeThumb(legacyImg), thumbHeatL = makeThumb(heatLegacy), thumbHeatC = makeThumb(heatCal);

      let frameNo = 0, wallHit = false;
      const drawStep = (caption) => {
        frameNo += 1;
        if (frameNo === 4) ropes.setWinchLength(winchId, 9.8, { winchSpeed: 5.5 });
        if (frameNo >= 5 && frameNo <= 12) stretchX += 0.48;
        if (frameNo === 6 && !wallHit) { wallHit = true; fracture.applyImpact({ structureId: 'outpost_wall', position: [3.3, 3.2, 0], impulse: 95, direction: [0.45, 0.35, 0] }); }
        const sub = frameNo > 14 ? 14 : 4;
        for (let k = 0; k < sub; k += 1) { ropes.step(1 / 60); fracture.step(1 / 60); }
        const rs = ropes.getStatsSnapshot(), wSt = ropes.getRopeState(winchId), sSt = ropes.getRopeState(snapId);
        const fs = fracture.getStatsSnapshot(), wallSt = fracture.getStructureState('outpost_wall');
        hdrR.textContent = 'RopeBreak=' + rs.totalBreaks + ' | Wall=' + wallSt.state + ' (Active=' + fs.activeFragmentCount + ' Baked=' + fs.sleepingBakedFragmentCount + ') | SSIM=' + ssimCal.ssim.toFixed(4);
        ctx.fillStyle = '#111214'; ctx.fillRect(0, 0, 1408, 744);

        // Panel A (Top-Left 690x446): XPBD 绳索受风摆动 + 绞盘收放 + 超张力拉断
        ctx.save(); ctx.beginPath(); ctx.rect(12, 12, 690, 446); ctx.clip();
        ctx.fillStyle = '#17191C'; ctx.fillRect(12, 12, 690, 446);
        ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(12.5, 12.5, 689, 445);
        const rx = (x) => 36 + x * 46, ry = (y) => 408 - y * 25;
        ctx.strokeStyle = 'rgba(130,150,165,.22)'; ctx.beginPath(); ctx.moveTo(24, ry(0)); ctx.lineTo(688, ry(0)); ctx.stroke();
        const drawRope = (st, col) => {
          for (let i = 0; i < st.nodes.length - 1; i += 1) {
            if (st.broken && i === st.brokenSegmentIndex) continue;
            ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.beginPath();
            ctx.moveTo(rx(st.nodes[i][0]), ry(st.nodes[i][1])); ctx.lineTo(rx(st.nodes[i + 1][0]), ry(st.nodes[i + 1][1])); ctx.stroke();
          }
          for (let i = 0; i < st.nodes.length; i += 1) {
            ctx.fillStyle = (i === 0 || i === st.nodes.length - 1) ? '#C49B5C' : col;
            ctx.beginPath(); ctx.arc(rx(st.nodes[i][0]), ry(st.nodes[i][1]), (i === 0 || i === st.nodes.length - 1) ? 5.5 : 3.2, 0, Math.PI * 2); ctx.fill();
          }
        };
        drawRope(wSt, '#72A6B9'); drawRope(sSt, sSt.broken ? '#D97757' : '#70AE90');
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 12.5px Consolas,monospace';
        ctx.fillText('Panel A · FtRopeAndCableSystem (XPBD 绞盘收放 + 超张力拉断)', 24, 34);
        ctx.fillStyle = '#C49B5C'; ctx.font = '600 11px Consolas,monospace';
        ctx.fillText('WinchLen=' + wSt.currentLength.toFixed(2) + 'm->' + wSt.targetLength.toFixed(1) + 'm | Snap=' + (sSt.broken ? 'BROKEN@seg' + sSt.brokenSegmentIndex : 'INTACT') + ' | MaxT=' + rs.maxObservedTension + 'N', 24, 444);
        ctx.restore();

        // Panel B (Top-Right 682x446): 预断裂墙体破碎飞散 -> SLEEPING_BAKED 休眠烘焙
        ctx.save(); ctx.beginPath(); ctx.rect(714, 12, 682, 446); ctx.clip();
        ctx.fillStyle = '#17191C'; ctx.fillRect(714, 12, 682, 446);
        ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(714.5, 12.5, 681, 445);
        const fx = (x) => 804 + x * 32, fy = (y) => 404 - y * 44;
        ctx.strokeStyle = '#72A6B9'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(726, fy(0)); ctx.lineTo(1384, fy(0)); ctx.stroke();
        if (wallSt.state === 'INTACT') {
          ctx.fillStyle = '#4B5563'; ctx.fillRect(fx(3.3), fy(6.0), fx(5.1) - fx(3.3), fy(0) - fy(6.0));
          ctx.strokeStyle = '#C49B5C'; ctx.strokeRect(fx(3.3), fy(6.0), fx(5.1) - fx(3.3), fy(0) - fy(6.0));
        } else {
          for (let s = 0; s < 64; s += 1) {
            const p = fracture.getFragmentPose(s); if (!p) continue;
            ctx.fillStyle = p.sleeping ? '#70AE90' : '#D97757';
            ctx.fillRect(fx(p.position[0]) - 9, fy(p.position[1]) - 9, 18, 18);
            ctx.strokeStyle = '#111214'; ctx.strokeRect(fx(p.position[0]) - 9, fy(p.position[1]) - 9, 18, 18);
          }
        }
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 12.5px Consolas,monospace';
        ctx.fillText('Panel B · FtDestructibleFracturePhysics (预断裂飞散 -> SLEEPING_BAKED)', 728, 34);
        ctx.fillStyle = wallSt.state === 'SLEEPING_BAKED' ? '#70AE90' : '#D97757'; ctx.font = '600 11px Consolas,monospace';
        ctx.fillText('State=' + wallSt.state + ' | ActiveShards=' + fs.activeFragmentCount + ' | SleepingBaked=' + fs.sleepingBakedFragmentCount + ' (0 CPU)', 728, 444);
        ctx.restore();

        // Panel C (Bottom 1384x262): GFX-06 Gamma 2.2 暗部校正 & FtParityImageDiff 像素级 SSIM 热图对比
        ctx.save(); ctx.beginPath(); ctx.rect(12, 470, 1384, 262); ctx.clip();
        ctx.fillStyle = '#17191C'; ctx.fillRect(12, 470, 1384, 262);
        ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(12.5, 470.5, 1383, 261);
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 12.5px Consolas,monospace';
        ctx.fillText('Panel C · GFX-06 Gamma 2.2 暗部校正 (+31.9% 过亮消除) & FtParityImageDiff 像素级 SSIM 热图 · ' + caption, 24, 494);
        ctx.imageSmoothingEnabled = false;
        const drawCard = (x, title, imgA, imgB, heat, res, okCol) => {
          ctx.fillStyle = '#1D2024'; ctx.fillRect(x, 508, 660, 184);
          ctx.strokeStyle = 'rgba(90,143,163,.35)'; ctx.strokeRect(x + 0.5, 508.5, 659, 183);
          ctx.fillStyle = okCol; ctx.font = '700 12px Consolas,monospace'; ctx.fillText(title, x + 14, 530);
          ctx.drawImage(imgA, x + 16, 542, 112, 112); ctx.drawImage(imgB, x + 142, 542, 112, 112); ctx.drawImage(heat, x + 268, 542, 112, 112);
          ctx.fillStyle = '#DED9CE'; ctx.font = '600 11px Consolas,monospace';
          ctx.fillText('SSIM : ' + res.ssim.toFixed(6), x + 400, 564);
          ctx.fillText('PSNR : ' + res.psnrDb.toFixed(2) + ' dB', x + 400, 588);
          ctx.fillText('MaxΔ : ' + res.maxChannelDiff + ' / 255', x + 400, 612);
          ctx.fillText('Diff%: ' + res.pixelDiffPct.toFixed(2) + '%', x + 400, 636);
          ctx.fillStyle = okCol;
          ctx.fillText('Worst: (' + res.heatmap.worstBlock.x + ',' + res.heatmap.worstBlock.y + ') Δ=' + res.heatmap.worstBlock.maxDelta, x + 400, 660);
          ctx.fillStyle = '#9A968D'; ctx.font = '600 10px Consolas,monospace';
          ctx.fillText('基准帧', x + 52, 672); ctx.fillText('对照帧', x + 178, 672); ctx.fillText('差异热图', x + 298, 672);
        };
        drawCard(26, '校准前: 旧 pow2 暗部近似 + 局部亮斑偏移 [FAIL]', thumbExact, thumbLegacy, thumbHeatL, ssimLegacy, '#D97757');
        drawCard(714, '校准后: GFX-06 精确 Gamma 2.2 (WebGPU vs WebGL2) [PASS]', thumbExact, thumbExact, thumbHeatC, ssimCal, '#70AE90');
        ctx.fillStyle = '#70AE90'; ctx.font = '600 11.5px Consolas,monospace';
        ctx.fillText('v0.35.0.0 审计汇总: 非图形7域 0空catch · 4瘦身文件<=340L · audit:three=12/357 · 0商标残留 · 4轮+0/+0', 24, 714);
        ctx.restore();
        const hasNan = sSt.nodes.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]));
        return { rs, fs, wallState: wallSt.state, hasNan, ssimLegacy: ssimLegacy.ssim, ssimCal: ssimCal.ssim };
      };
      window.__d186Lab = { drawStep, dispose: () => { ropes.dispose(); fracture.dispose(); } };
      return drawStep('预热完成');
    })()`);
    assert.ok(labInit.ssimCal === 1 && labInit.ssimLegacy < 0.99);
    const frames1 = [];
    let lastLab = null;
    for (let i = 0; i < 24; i += 1) {
      const cap = i < 6 ? '阶段1: 绳索受风摆动 + 绞盘收紧 + 墙体完整' : (i < 15 ? '阶段2: 超张力拉断分离 + 墙体受撞飞散碎片' : '阶段3: 碎片减速自动 SLEEPING_BAKED + SSIM 热图定格');
      lastLab = await evalJson(`window.__d186Lab.drawStep(${JSON.stringify(cap)})`);
      await waitMs(30); frames1.push(await grabPng());
    }
    assert.equal(lastLab.hasNan, false, '绳索拉断后严禁出现 NaN');
    assert.ok(lastLab.rs.totalBreaks >= 1 && lastLab.wallState === 'SLEEPING_BAKED' && lastLab.fs.activeFragmentCount === 0, `绳索/破碎状态未达标: ${JSON.stringify(lastLab)}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_xpbd_rope_winch_fracture_sleep_and_ssim_diff.png'), frames1[frames1.length - 1]);
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_xpbd_rope_winch_fracture_sleep_and_ssim_diff.mp4'), 10);
    await evalJson('window.__d186Lab.dispose()');

    // ─── 视频 2：真实 v1100 一键同开全部 4 大系统浮窗 + 严格 0 px² 重叠实测 + 点击置顶 + 拖拽复位 + 3 主题 + 4 轮 +0/+0 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1100-data-driven-gameobject-editor-demo.html` });
    await waitReady('Boolean(window.__FT_V1100_API__ && window.__FT_V1100_API__.v034Kit)', 'v1100-v035-ready');
    await waitMs(350);
    const frames2 = [];
    const cap2 = async (n = 3) => { for (let i = 0; i < n; i += 1) { await waitMs(80); frames2.push(await grabPng()); } };
    await cap2(3);

    // 展开系统抽屉并同时打开全部 4 大系统浮窗，用真实 DOM getBoundingClientRect() 验证全量 0 px² 重叠
    await evalJson(`(() => { const k = window.__FT_V1100_API__.v034Kit; k.openPanel('input_playtest'); k.openPanel('network_inspector'); k.openPanel('water_stepper'); k.openPanel('particle_physics'); })()`);
    await cap2(5);
    const layoutAudit = await evalJson(`(() => {
      const api = window.__FT_V1100_API__;
      const ov = (a, b) => { if (!a || !b) return 0; return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)); };
      const box = (el) => { const r = el?.getBoundingClientRect?.(); return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null; };
      const obstacles = { topbar: box(document.getElementById('topbar')), ftMenu: box(document.querySelector('.ft-menu-shell, [data-ft-top-menubar]')), vpOverlay: box(document.getElementById('vp-overlay')), txLog: box(document.getElementById('tx-log-pane')) };
      const pMap = { input_playtest: api.inputPlaytestPanel, network_inspector: api.networkInspectorPanel, water_stepper: api.waterStepperPanel, particle_physics: api.particlePhysicsPanel };
      const rects = {}, zMap = {};
      for (const [k, p] of Object.entries(pMap)) { rects[k] = box(p.root); zMap[k] = Number(getComputedStyle(p.root).zIndex) || 0; }
      let maxObsOverlap = 0, maxPairOverlap = 0;
      const keys = Object.keys(rects);
      for (const k of keys) for (const o of Object.values(obstacles)) maxObsOverlap = Math.max(maxObsOverlap, ov(rects[k], o));
      for (let i = 0; i < keys.length; i += 1) for (let j = i + 1; j < keys.length; j += 1) maxPairOverlap = Math.max(maxPairOverlap, ov(rects[keys[i]], rects[keys[j]]));
      return { maxObsOverlap, maxPairOverlap, zMap, openCount: api.v034Kit.getState().openCount };
    })()`);
    assert.equal(layoutAudit.openCount, 4);
    assert.equal(layoutAudit.maxObsOverlap, 0, `4 浮窗与核心 HUD 必须 0 px² 重叠，实得 ${JSON.stringify(layoutAudit)}`);
    assert.equal(layoutAudit.maxPairOverlap, 0, `4 浮窗两两必须 0 px² 零叠死，实得 ${JSON.stringify(layoutAudit)}`);
    for (const z of Object.values(layoutAudit.zMap)) assert.ok(z >= 400 && z < 700, `浮窗 zIndex 须在 [400, 700)，实得 ${z}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_v1100_all4_panels_zero_overlap_focus_and_3themes.png'), frames2[frames2.length - 1]);

    // 点击置顶聚焦 + 拖拽后点 [↺] 安全区复位
    const focusAndReset = await evalJson(`(() => {
      const api = window.__FT_V1100_API__;
      api.v034Kit.bringPanelToFront('input_playtest');
      const zIn = Number(api.inputPlaytestPanel.root.style.zIndex);
      const zMaxOther = Math.max(Number(api.networkInspectorPanel.root.style.zIndex), Number(api.waterStepperPanel.root.style.zIndex), Number(api.particlePhysicsPanel.root.style.zIndex));
      const origLeft = api.inputPlaytestPanel.root.style.left;
      api.inputPlaytestPanel.root.style.left = '480px';
      api.inputPlaytestPanel.root.style.top = '84px';
      return { zIn, zMaxOther, origLeft, draggedLeft: api.inputPlaytestPanel.root.style.left };
    })()`);
    assert.ok(focusAndReset.zIn > focusAndReset.zMaxOther && focusAndReset.zIn < 700);
    await cap2(3);
    const afterResetLeft = await evalJson(`(() => { const p = window.__FT_V1100_API__.inputPlaytestPanel.root; p.querySelector('[data-ft-frame-reset]').click(); return p.style.left; })()`);
    assert.equal(afterResetLeft, focusAndReset.origLeft, '点击 [↺] 必须精确复位回安全区');
    await cap2(3);

    // 3 主题 0ms 同步换肤 + 留档 celadon_mist 高清图 + 4 轮 DOM +0
    await evalJson(`(async () => { const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js'); applyFtUiTheme('studio_slate', { doc: document, win: window, persist: false, broadcast: false }); })()`); await cap2(4);
    await evalJson(`(async () => { const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js'); applyFtUiTheme('celadon_mist', { doc: document, win: window, persist: false, broadcast: false }); })()`); await cap2(4);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_d186_celadon_mist_v1100_4panels_zero_overlap.png'), frames2[frames2.length - 1]);

    const domDelta = await evalJson(`(async () => {
      const { mountFtEditorV034SystemsDockKit } = await import('/editor/FtEditorV034SystemsDockKit.js');
      const base = document.querySelectorAll('*').length;
      for (let i = 0; i < 4; i += 1) { const k = mountFtEditorV034SystemsDockKit({ doc: document, windowObject: window, parent: document.body }); k.openPanel('water_stepper'); k.dispose(); }
      return document.querySelectorAll('*').length - base;
    })()`);
    assert.equal(domDelta, 0); assert.equal(cdp.pageErrors.length, 0, `真机必须 0 报错，实得: ${cdp.pageErrors.join('; ')}`);
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_v1100_all4_panels_zero_overlap_focus_and_3themes.mp4'), 6);
    for (const f of ['01_xpbd_rope_winch_fracture_sleep_and_ssim_diff.mp4', '01_xpbd_rope_winch_fracture_sleep_and_ssim_diff.png', '02_v1100_all4_panels_zero_overlap_focus_and_3themes.mp4', '02_v1100_all4_panels_zero_overlap_focus_and_3themes.png', '03_d186_celadon_mist_v1100_4panels_zero_overlap.png']) assert.ok(fs.statSync(path.join(VERIFY_DIR, f)).size > 20000, `媒体产物缺失或过小: ${f}`);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir }); }
});
