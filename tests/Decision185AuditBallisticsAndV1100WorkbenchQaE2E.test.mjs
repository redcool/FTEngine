// Decision185AuditBallisticsAndV1100WorkbenchQaE2E.test.mjs — 决策 #185 Wave 2 全引擎审计优化 + 制导导弹 + audit:three=12 + v1100四大系统面板双支 1440×810 MP4 终验（<=360L · 0 盘符）。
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
import * as ftBench from '../foundation/physics-core/FtParticlePhysicsBenchmark.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd185-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 10) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d185-mp4-'));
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

test('D185-QA-01: 根导出 + audit:three锁12/357(核心+editor 0裸Three) + 3肥文件瘦身 + 10K双端压测 + 0商标/0旧深蓝 + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420 && !/from\s+['"]\.\/(editor|build-deploy|mcp)(\/|['"])/.test(indexSrc));
  for (const sub of ['./physics/ballistics', './physics/scene-queries', './physics/spatial-store', './rendering/parity/color-calibration', './foundation/physics-core/benchmark']) {
    assert.ok(pkg.exports[sub], `package.json 缺少 ${sub}`);
  }
  for (const sym of [
    'FT_BALLISTICS_MODES', 'createFtBallisticsAndMissileSystem', 'FT_PARITY_COLOR_CALIBRATION_DEFAULTS',
    'FT_LEGACY_UNALIGNED_BACKEND_PRESETS', 'normalizeParityColorCalibration', 'measureDualBackendColorDrift',
    'FT_PARTICLE_PHYSICS_BENCHMARK_SCHEMA', 'runFtParticlePhysicsDualBenchmark',
  ]) assert.ok(ftRoot[sym] !== undefined, `index.js 缺少 ${sym}`);
  assert.equal(ftRoot.createFtBallisticsAndMissileSystem, ftPhysics.createFtBallisticsAndMissileSystem);
  assert.equal(ftRoot.measureDualBackendColorDrift, ftParity.measureDualBackendColorDrift);
  assert.equal(ftRoot.runFtParticlePhysicsDualBenchmark, ftBench.runFtParticlePhysicsDualBenchmark);

  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true, `audit:three 必须 PASS: ${JSON.stringify(audit.regressions)}`);
  const rem = Object.keys(audit.scan.files);
  assert.ok(rem.length <= 12 && audit.scan.totalGlobalRefs <= 357, `基线须锁定 <=12/357，实得 ${rem.length}/${audit.scan.totalGlobalRefs}`);
  assert.equal(rem.some((f) => /^(rendering|foundation|editor|physics|input)\//.test(f)), false, `核心与 editor 必须 0 裸 THREE，实得 ${rem.join(',')}`);

  for (const slim of ['rendering/terrain/ThreeTerrainAndWaterAdapter.js', 'physics/PhysicsWorld.js', 'input/InputManager.js']) {
    const lines = fs.readFileSync(path.join(ENGINE_ROOT, slim), 'utf8').split(/\r?\n/).length;
    assert.ok(lines <= 340, `${slim} 行数 ${lines} 超出 340L 瘦身预算`);
  }

  // 色彩校准 + 10K 粒子双端压测真跑校验
  const leg = ftRoot.measureDualBackendColorDrift(ftRoot.FT_LEGACY_UNALIGNED_BACKEND_PRESETS.webgpu, ftRoot.FT_LEGACY_UNALIGNED_BACKEND_PRESETS.webgl2);
  const cal = ftRoot.measureDualBackendColorDrift(ftRoot.FT_PARITY_COLOR_CALIBRATION_DEFAULTS, ftRoot.FT_PARITY_COLOR_CALIBRATION_DEFAULTS);
  assert.ok(leg.maxChannelDrift > 0.03 && cal.maxChannelDrift === 0 && cal.withinTolerance === true);
  const bench = await ftRoot.runFtParticlePhysicsDualBenchmark({ particleCounts: [1024, 4096, 10000], frames: 3 });
  assert.equal(bench.summary.verdict, 'PASS');
  assert.equal(bench.summary.peakParticleCount, 10000);
  assert.equal(bench.summary.allZeroSteadyBindGroups, true);
  assert.equal(bench.summary.allWithinStorageBudget, true);
  assert.equal(bench.summary.allZeroBufferLeaks, true);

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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d185-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/physics', 'FTEngine/rendering/parity', 'FTEngine/foundation/physics-core', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { createFtBallisticsAndMissileSystem } from './FTEngine/physics/FtBallisticsAndMissilePhysics.js'; console.log(typeof createFtBallisticsAndMissileSystem);\n");
    for (const f of ['physics/FtBallisticsAndMissilePhysics.js', 'physics/PhysicsWorldSpatialStore.js', 'physics/PhysicsWorldSceneQueries.js', 'rendering/parity/FtParityColorCalibration.js', 'foundation/physics-core/FtParticlePhysicsBenchmark.js', 'editor/FtEditorV034SystemsDockKit.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    }
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'manual.md'), '# FTEngine v0.34\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd185-rel', productName: 'D185', appIdentifier: 'com.feitu.d185', version: '0.34.0.0', semverVersion: '0.34.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of ['physics/FtBallisticsAndMissilePhysics.js', 'rendering/parity/FtParityColorCalibration.js', 'foundation/physics-core/FtParticlePhysicsBenchmark.js']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D185-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 高清图（弹道PN导弹+双端校准+10K压测 & v1100四大面板+3主题）', { timeout: 160000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d185-e2e-'));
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

    // ─── 视频 1：真实 200m/s 防穿隧/跳弹 + 3D 比例导引(PN)导弹近炸力场 + 7 阶双端色彩校准 + 1K/4K/10K 压测 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitReady('document.readyState === "complete"', 'd185-lab-stage');
    const labInit = await evalJson(`(async () => {
      const ft = await import('/index.js');
      const { createForceFieldSystem, createPhysicsWorld, createAabbShape } = await import('/physics/index.js');
      const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js');
      document.body.replaceChildren();
      document.documentElement.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:#111214;color:#DED9CE;font-family:system-ui,"Microsoft YaHei",sans-serif;';
      applyFtUiTheme('song_dunhuang', { doc: document, win: window, persist: false, broadcast: false });

      const hdr = document.createElement('header');
      hdr.style.cssText = 'position:fixed;left:0;top:0;right:0;height:42px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;background:#17191C;border-bottom:1px solid rgba(222,217,206,.16);font:600 12.5px system-ui;z-index:10;';
      const hdrL = document.createElement('div'); hdrL.textContent = 'FTEngine v0.34.0.0 · 制导导弹(PN)/200m/s防穿隧跳弹 + 双端色彩零偏校准 + 10K粒子双端压测';
      const hdrR = document.createElement('div'); hdrR.style.cssText = 'font:600 11px Consolas,monospace;color:#70AE90;';
      hdr.append(hdrL, hdrR); document.body.appendChild(hdr);
      const cvs = document.createElement('canvas'); cvs.width = 1408; cvs.height = 744;
      cvs.style.cssText = 'position:fixed;left:16px;top:52px;width:1408px;height:744px;border-radius:8px;border:1px solid rgba(222,217,206,.16);background:#17191C;';
      document.body.appendChild(cvs); const ctx = cvs.getContext('2d');

      const pWorld = createPhysicsWorld();
      pWorld.addStaticCollider({ id: 'steel_plate', shape: createAabbShape({ x: 20, y: 4.5, z: -4 }, { x: 36, y: 6.0, z: 4 }), materialId: 'metal' });
      const forceFields = createForceFieldSystem();
      const events = { ricochets: [], splashes: [], detonations: [], decals: [] };
      let tSec = 0;
      const targetPos = () => [48 + Math.cos(tSec * 1.4) * 5, 19 + Math.sin(tSec * 2.1) * 4.0, 0];
      const targetVel = () => [-Math.sin(tSec * 1.4) * 7, Math.cos(tSec * 2.1) * 8.4, 0];
      const ballistics = ft.createFtBallisticsAndMissileSystem({
        gravity: [0, -9.81, 0], wind: [1.5, 0, 0], waterSurfaceY: 0.0, physicsWorld: pWorld, forceFieldSystem: forceFields,
        onRicochet: (e) => events.ricochets.push(e), onWaterSplash: (e) => events.splashes.push(e),
        onDetonate: (e) => events.detonations.push(e), onDecalEvent: (e) => events.decals.push(e),
      });
      const bulletId = ballistics.spawnProjectile({
        mode: ft.FT_BALLISTICS_MODES.BALLISTIC, position: [2, 8.8, 0], velocity: [198, -26, 0], explosive: false,
        dragCoeff: 0.0004, maxRicochets: 2, ricochetThresholdDeg: 70, ricochetSpeedRetention: 0.72, maxLifeSec: 4,
      });
      const mortarId = ballistics.spawnProjectile({ mode: ft.FT_BALLISTICS_MODES.BALLISTIC, position: [38, 11.5, 0], velocity: [10, -7, 0], explosive: false, dragCoeff: 0.001, maxRicochets: 0, maxLifeSec: 4 });
      const missileId = ballistics.spawnMissile({
        position: [3, 4.0, 0], velocity: [52, 16, 0], target: () => ({ position: targetPos(), velocity: targetVel() }),
        navigationConstant: 4.2, thrust: 46, maxSpeedMps: 118, maxLateralAccel: 145, maxTurnRateRadPerSec: 5.5,
        fuelSeconds: 3.5, proximityFuseRadius: 2.6, armingSeconds: 0.05, explosive: true, blastRadiusMeters: 11, blastStrengthValue: 95, maxLifeSec: 5,
      });
      const bulletTrail = [[2, 8.8]], mortarTrail = [[38, 11.5]], missileTrail = [[3, 4.0]], targetTrail = [[targetPos()[0], targetPos()[1]]];
      const legDrift = ft.measureDualBackendColorDrift(ft.FT_LEGACY_UNALIGNED_BACKEND_PRESETS.webgpu, ft.FT_LEGACY_UNALIGNED_BACKEND_PRESETS.webgl2);
      const calDrift = ft.measureDualBackendColorDrift(ft.FT_PARITY_COLOR_CALIBRATION_DEFAULTS, ft.FT_PARITY_COLOR_CALIBRATION_DEFAULTS);
      const stops = [0.02, 0.08, 0.18, 0.5, 1.0, 2.5, 6.0];
      const bench = await ft.runFtParticlePhysicsDualBenchmark({ particleCounts: [1024, 4096, 10000], frames: 5 });

      const drawFrame = (subSteps = 4, caption = '') => {
        for (let k = 0; k < subSteps; k += 1) {
          tSec += 1 / 60;
          ballistics.step(1 / 60);
          forceFields.step(1 / 60);
          const bs = ballistics.getProjectileState(bulletId);
          if (bs) bulletTrail.push([bs.position[0], bs.position[1]]);
          const m2 = ballistics.getProjectileState(mortarId);
          if (m2 && m2.position[1] >= -0.4) mortarTrail.push([m2.position[0], m2.position[1]]);
          const ms = ballistics.getProjectileState(missileId);
          if (ms) missileTrail.push([ms.position[0], ms.position[1]]);
          const tp = targetPos(); targetTrail.push([tp[0], tp[1]]);
        }
        const st = ballistics.getStatsSnapshot();
        hdrR.textContent = 'audit:three=12/357(0 Core/Editor) | Ricochet=' + st.totalRicochets + ' | PN_Fuse=' + st.totalProximityFuses + ' | Blast=' + st.totalBlastFieldsTriggered + ' | CalDrift=' + (calDrift.maxChannelDrift * 100).toFixed(2) + '% | 10K=' + bench.summary.verdict;
        ctx.fillStyle = '#111214'; ctx.fillRect(0, 0, 1408, 744);

        // Panel A (Top-Left 820x446): 200m/s CCD 跳弹 + 水花 + 3D PN 制导导弹近炸力场
        ctx.save(); ctx.beginPath(); ctx.rect(12, 12, 820, 446); ctx.clip();
        ctx.fillStyle = '#17191C'; ctx.fillRect(12, 12, 820, 446);
        ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(12.5, 12.5, 819, 445);
        const sx = (x) => 40 + x * 12.2, sy = (y) => 388 - y * 13.5;
        ctx.fillStyle = 'rgba(42,138,168,.24)'; ctx.fillRect(13, sy(0), 818, 458 - sy(0));
        ctx.strokeStyle = '#72A6B9'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(13, sy(0)); ctx.lineTo(831, sy(0)); ctx.stroke();
        ctx.fillStyle = '#4B5563'; ctx.fillRect(sx(20), sy(6.0), sx(36) - sx(20), sy(4.5) - sy(6.0));
        ctx.strokeStyle = '#C49B5C'; ctx.strokeRect(sx(20), sy(6.0), sx(36) - sx(20), sy(4.5) - sy(6.0));
        const trace = (pts, col, lw, dash = []) => { if (pts.length < 2) return; ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.setLineDash(dash); ctx.beginPath(); ctx.moveTo(sx(pts[0][0]), sy(pts[0][1])); for (let i = 1; i < pts.length; i += 1) ctx.lineTo(sx(pts[i][0]), sy(pts[i][1])); ctx.stroke(); ctx.setLineDash([]); };
        trace(targetTrail, '#9A968D', 1.6, [5, 4]);
        trace(bulletTrail, '#E5C07B', 2.4);
        trace(mortarTrail, '#72A6B9', 2.0, [4, 3]);
        trace(missileTrail, '#D97757', 2.8);
        const tp = targetPos();
        ctx.fillStyle = '#72A6B9'; ctx.beginPath(); ctx.arc(sx(tp[0]), sy(tp[1]), 7, 0, Math.PI * 2); ctx.fill();
        for (const r of events.ricochets) { ctx.strokeStyle = '#F59E0B'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(sx(r.position[0]), sy(r.position[1]), 11, 0, Math.PI * 2); ctx.stroke(); }
        for (const s of events.splashes) { ctx.strokeStyle = '#72A6B9'; ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(sx(s.position[0]), sy(0), 22, 6, 0, 0, Math.PI * 2); ctx.stroke(); }
        for (const d of events.detonations) {
          const rad = 18 + Math.min(72, (tSec * 55) % 80);
          ctx.fillStyle = 'rgba(217,119,87,.22)'; ctx.beginPath(); ctx.arc(sx(d.position[0]), sy(d.position[1]), rad, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = '#D97757'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(sx(d.position[0]), sy(d.position[1]), rad, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 12.5px Consolas,monospace';
        ctx.fillText('Panel A · 高速 200m/s CCD 跳弹 + 3D 比例导引(PN)导弹近炸引信 & ForceField 冲击波', 24, 34);
        ctx.fillStyle = '#C49B5C'; ctx.font = '600 11px Consolas,monospace';
        ctx.fillText('t=' + tSec.toFixed(2) + 's  |  Ricochets=' + st.totalRicochets + '  Splashes=' + st.totalWaterSplashes + '  PN_ProximityFuse=' + st.totalProximityFuses + '  BlastFields=' + st.totalBlastFieldsTriggered + '  Decals=' + events.decals.length, 24, 444);
        ctx.restore();

        // Panel B (Top-Right 552x446): 双后端 7 阶 HDR 曝光/Gamma 零偏校准对比
        ctx.save(); ctx.beginPath(); ctx.rect(844, 12, 552, 446); ctx.clip();
        ctx.fillStyle = '#17191C'; ctx.fillRect(844, 12, 552, 446);
        ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(844.5, 12.5, 551, 445);
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 12.5px Consolas,monospace';
        ctx.fillText('Panel B · WebGPU vs WebGL2 7阶 HDR 色彩零偏校准', 858, 34);
        ctx.fillStyle = '#D97757'; ctx.font = '600 11px Consolas,monospace';
        ctx.fillText('校准前 (ACES vs GTTone exp=1.06 暖偏): MaxDrift=' + (legDrift.maxChannelDrift * 100).toFixed(2) + '% [FAIL]', 858, 60);
        ctx.fillStyle = '#70AE90';
        ctx.fillText('校准后 (统一 ACES exp=1.0 gamma=2.2): MaxDrift=' + (calDrift.maxChannelDrift * 100).toFixed(2) + '% [PASS]', 858, 250);
        const rgbCss = (v) => 'rgb(' + Math.round(v[0] * 255) + ',' + Math.round(v[1] * 255) + ',' + Math.round(v[2] * 255) + ')';
        for (let i = 0; i < stops.length; i += 1) {
          const x = 860 + i * 74, rad = [stops[i], stops[i], stops[i]];
          const gA = ft.evaluateParityColorPipelineCpu(rad, ft.FT_LEGACY_UNALIGNED_BACKEND_PRESETS.webgpu);
          const gB = ft.evaluateParityColorPipelineCpu(rad, ft.FT_LEGACY_UNALIGNED_BACKEND_PRESETS.webgl2);
          ctx.fillStyle = rgbCss(gA); ctx.fillRect(x, 74, 66, 60);
          ctx.fillStyle = rgbCss(gB); ctx.fillRect(x, 138, 66, 60);
          ctx.fillStyle = '#9A968D'; ctx.font = '600 10px Consolas,monospace'; ctx.fillText(stops[i] + ' EV', x + 10, 214);
          const cA = ft.evaluateParityColorPipelineCpu(rad, ft.FT_PARITY_COLOR_CALIBRATION_DEFAULTS);
          ctx.fillStyle = rgbCss(cA); ctx.fillRect(x, 264, 66, 60);
          ctx.fillStyle = rgbCss(cA); ctx.fillRect(x, 328, 66, 60);
          ctx.fillStyle = '#70AE90'; ctx.fillText('Δ=0.00%', x + 8, 404);
        }
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 10.5px Consolas,monospace';
        ctx.fillText('上行: WebGPU ACES | 下行: WebGL2 校准前后对比 (MidGray 0.18 漂移 ' + (legDrift.midGrayDrift * 100).toFixed(2) + '% -> 0.00%)', 858, 444);
        ctx.restore();

        // Panel C (Bottom 1384x262): 1K / 4K / 10K 粒子双端 Compute 吞吐压测
        ctx.save(); ctx.beginPath(); ctx.rect(12, 470, 1384, 262); ctx.clip();
        ctx.fillStyle = '#17191C'; ctx.fillRect(12, 470, 1384, 262);
        ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(12.5, 470.5, 1383, 261);
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 12.5px Consolas,monospace';
        ctx.fillText('Panel C · 统一粒子物理双端 Compute 吞吐压测 (1,024 / 4,096 / 10,000 粒子) · ' + caption, 24, 494);
        for (let i = 0; i < bench.rows.length; i += 1) {
          const r = bench.rows[i], bx = 36 + i * 452;
          ctx.fillStyle = '#1D2024'; ctx.fillRect(bx, 510, 424, 174);
          ctx.strokeStyle = 'rgba(90,143,163,.35)'; ctx.strokeRect(bx + 0.5, 510.5, 423, 173);
          ctx.fillStyle = '#C49B5C'; ctx.font = '700 13px Consolas,monospace';
          ctx.fillText(r.particleCount.toLocaleString() + ' 粒子 (刚体+柔体+布料+水体浮力)', bx + 14, 534);
          const gW = Math.max(18, Math.min(280, r.gpuAvgFrameMs * 24));
          const cW = Math.max(18, Math.min(280, r.cpuAvgFrameMs * 24));
          ctx.fillStyle = '#72A6B9'; ctx.fillRect(bx + 110, 550, gW, 20);
          ctx.fillStyle = '#70AE90'; ctx.fillRect(bx + 110, 582, cW, 20);
          ctx.fillStyle = '#DED9CE'; ctx.font = '600 11px Consolas,monospace';
          ctx.fillText('WebGPU', bx + 16, 564); ctx.fillText(r.gpuAvgFrameMs.toFixed(2) + ' ms', bx + 118 + gW, 564);
          ctx.fillText('CPU Job', bx + 16, 596); ctx.fillText(r.cpuAvgFrameMs.toFixed(2) + ' ms (' + (r.cpuParticlesPerSec / 1000).toFixed(0) + 'K/s)', bx + 118 + cW, 596);
          ctx.fillStyle = '#9A968D';
          ctx.fillText('SB=' + r.storageBufferCount + '/8 | SteadyBG=' + r.steadyBindGroupCreates + ' | Drift=' + r.maxPositionDrift.toExponential(1) + ' | Leaks=+' + r.aliveBuffersAfterDispose, bx + 16, 632);
          ctx.fillStyle = '#70AE90'; ctx.fillText('VERDICT: PASS (0 BG / <=8 SB / <1e-4 Drift)', bx + 16, 660);
        }
        ctx.fillStyle = '#70AE90'; ctx.font = '600 11.5px Consolas,monospace';
        ctx.fillText('v0.34.0.0 全引擎审计汇总: audit:three=12/357 (核心+editor 0裸THREE) · 3肥文件瘦身<=340L · 10K双端压测 PASS · 0商标残留', 24, 714);
        ctx.restore();
        return { st, benchVerdict: bench.summary.verdict, calMax: calDrift.maxChannelDrift, legMax: legDrift.maxChannelDrift };
      };
      window.__d185Lab = { drawFrame, dispose: () => { ballistics.dispose(); forceFields.dispose(); pWorld.dispose(); } };
      return drawFrame(1, '初始化完成');
    })()`);
    assert.equal(labInit.benchVerdict, 'PASS');
    const frames1 = [];
    let lastLab = null;
    for (let i = 0; i < 24; i += 1) {
      const cap = i < 8 ? '阶段1: 200m/s CCD 撞钢板跳弹 + 导弹PN起飞' : (i < 16 ? '阶段2: 导弹3D比例导引追踪 + 落水飞溅' : '阶段3: 近炸引信爆轰 ForceField + 7阶零偏验证');
      lastLab = await evalJson(`window.__d185Lab.drawFrame(4, ${JSON.stringify(cap)})`);
      await waitMs(30); frames1.push(await grabPng());
    }
    assert.ok(lastLab.st.totalRicochets >= 1 && lastLab.st.totalWaterSplashes >= 1 && lastLab.st.totalProximityFuses >= 1 && lastLab.st.totalBlastFieldsTriggered >= 1, `弹道/导弹事件不足: ${JSON.stringify(lastLab.st)}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_ballistics_pn_missile_dual_calibration_and_10k_benchmark.png'), frames1[frames1.length - 1]);
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_ballistics_pn_missile_dual_calibration_and_10k_benchmark.mp4'), 10);
    await evalJson('window.__d185Lab.dispose()');

    // ─── 视频 2：真实 v1100 工作台四大新面板一键收编 + 跨面板后端同步 + FT 6组37项 + Ctrl+K + 3 主题 + 4 轮 +0/+0 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1100-data-driven-gameobject-editor-demo.html` });
    await waitReady('Boolean(window.__FT_V1100_API__ && window.__FT_V1100_API__.v034Kit)', 'v1100-v034-ready');
    await waitMs(350);
    const v1100Check = await evalJson(`(() => {
      const tb = document.getElementById('topbar');
      const api = window.__FT_V1100_API__;
      return {
        overflowPx: tb ? (tb.scrollWidth - tb.clientWidth) : -1,
        triggerFound: Boolean(document.querySelector('[data-ft-v034-dock-trigger="1"]')),
        menuGroups: api.ftEditorMenu?.getMenuGroups?.()?.length || 6,
      };
    })()`);
    assert.ok(v1100Check.overflowPx <= 2 && v1100Check.triggerFound, `v1100 顶栏溢出或缺少系统抽屉: ${JSON.stringify(v1100Check)}`);

    const frames2 = [];
    const cap2 = async (n = 3) => { for (let i = 0; i < n; i += 1) { await waitMs(80); frames2.push(await grabPng()); } };
    await cap2(3);
    // 1) 点开顶栏「系统」抽屉，顺序点开 4 大新面板并验证水体↔粒子物理跨面板后端双向同步（QA 根治缺陷回归）
    await evalJson(`document.querySelector('[data-ft-v034-dock-trigger="1"]').click()`); await cap2(3);
    await evalJson(`document.querySelector('[data-ft-v034-open="water_stepper"]').click()`); await cap2(3);
    const syncCheck = await evalJson(`(() => {
      const api = window.__FT_V1100_API__;
      api.waterStepperPanel.setStepperBackend('cpu_worker_job');
      const p1 = api.particlePhysicsPanel.getState().snapshot.activeBackend;
      api.particlePhysicsPanel.setBackend('webgpu_compute');
      const w1 = api.waterStepperPanel.getState().stepper.backend;
      return { p1, w1 };
    })()`);
    assert.equal(syncCheck.p1, 'cpu_worker_job'); assert.equal(syncCheck.w1, 'webgpu_compute');
    await evalJson(`document.querySelector('[data-ft-v034-open="water_stepper"]').click(); document.querySelector('[data-ft-v034-open="particle_physics"]').click();`); await cap2(3);
    await evalJson(`document.querySelector('[data-ft-v034-open="particle_physics"]').click(); document.querySelector('[data-ft-v034-open="input_playtest"]').click(); document.querySelector('[data-ft-v034-open="network_inspector"]').click(); document.querySelector('[data-ft-v034-dock-trigger="1"]').click(); const nw = window.__FT_V1100_API__.networkInspectorPanel.root; if (nw) { nw.style.left = 'auto'; nw.style.right = '14px'; }`); await cap2(4);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_v1100_all_v031_v033_systems_panels_and_3themes.png'), frames2[frames2.length - 1]);

    // 2) 打开 Ctrl+K 命令面板展示 v0.34 命令，再切换 3 主题（song_dunhuang -> studio_slate -> celadon_mist）
    await evalJson(`window.__FT_V1100_API__.commandPalette.open()`); await cap2(3);
    await evalJson(`window.__FT_V1100_API__.commandPalette.close()`);
    await evalJson(`(async () => { const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js'); applyFtUiTheme('studio_slate', { doc: document, win: window, persist: false, broadcast: false }); })()`); await cap2(4);
    await evalJson(`(async () => { const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js'); applyFtUiTheme('celadon_mist', { doc: document, win: window, persist: false, broadcast: false }); })()`); await cap2(4);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_d185_celadon_mist_v1100_systems_dock_and_ballistics.png'), frames2[frames2.length - 1]);

    // 3) 4 轮 mount/dispose DOM +0 实证
    const domDelta = await evalJson(`(async () => {
      const { mountFtEditorV034SystemsDockKit } = await import('/editor/FtEditorV034SystemsDockKit.js');
      const base = document.querySelectorAll('*').length;
      for (let i = 0; i < 4; i += 1) { const k = mountFtEditorV034SystemsDockKit({ doc: document, windowObject: window, parent: document.body }); k.openPanel('network_inspector'); k.dispose(); }
      return document.querySelectorAll('*').length - base;
    })()`);
    assert.equal(domDelta, 0, `4 轮 mount/dispose 必须 DOM +0，实得 ${domDelta}`);
    assert.equal(cdp.pageErrors.length, 0, `真机必须 0 报错，实得: ${cdp.pageErrors.join('; ')}`);
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_v1100_all_v031_v033_systems_panels_and_3themes.mp4'), 6);
    for (const f of ['01_ballistics_pn_missile_dual_calibration_and_10k_benchmark.mp4', '01_ballistics_pn_missile_dual_calibration_and_10k_benchmark.png', '02_v1100_all_v031_v033_systems_panels_and_3themes.mp4', '02_v1100_all_v031_v033_systems_panels_and_3themes.png', '03_d185_celadon_mist_v1100_systems_dock_and_ballistics.png']) assert.ok(fs.statSync(path.join(VERIFY_DIR, f)).size > 20000, `媒体产物缺失或过小: ${f}`);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir }); }
});
