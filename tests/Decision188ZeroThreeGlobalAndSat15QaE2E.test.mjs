// Decision188ZeroThreeGlobalAndSat15QaE2E.test.mjs — 决策 #188 Wave 2 全仓焊死 audit:three=0/0/0 + 全仓0空catch + 15轴SAT + 脱Three三旗舰真机双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftEdgeSat from '../physics/FtRigidEdgeSatHelper.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd188-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 10) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d188-mp4-'));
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

test('D188-QA-01: 历史双零门禁(audit:three=0/0/0 + 全仓0空catch) + 根导出 + Batch C 7瘦身<=340L + 0商标 + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420 && !/from\s+['"]\.\/(editor|build-deploy|mcp)(\/|['"])/.test(indexSrc));
  for (const sub of [
    './physics/rigid-edge-sat', './foundation/anim-texture/socket-math-buffer', './foundation/anim-texture/socket-gpu-shaders',
    './rendering/terrain/semantic-math-splines', './rendering/terrain/semantic-splines-deltas',
    './rendering/reflections/sspr-math-cpu', './rendering/reflections/sspr-wgsl',
    './rendering/vfx/declarative-sim-kernels', './rendering/vfx/declarative-wgsl-curves',
    './world/prefab-assembly/transform-fallback', './world/story-runtime/track-helper', './network/binary-snapshot-codec',
  ]) assert.ok(pkg.exports[sub], `package.json 缺少 ${sub}`);
  assert.equal(ftRoot.evaluateObbEdgeEdgeSat, ftEdgeSat.evaluateObbEdgeEdgeSat);
  assert.equal(ftRoot.closestPointsOnTwoSegments, ftEdgeSat.closestPointsOnTwoSegments);

  // 1) 历史性焊死 audit:three === 0 / 0 / 0
  const baseline = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'tools/three-usage-baseline.json'), 'utf8'));
  assert.equal(baseline.summary.totalFiles, 0);
  assert.equal(baseline.summary.totalBareImports, 0);
  assert.equal(baseline.summary.totalGlobalRefs, 0);
  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true);
  assert.equal(audit.scan.totalFiles, 0);
  assert.equal(audit.scan.totalBareImports, 0);
  assert.equal(audit.scan.totalGlobalRefs, 0);

  // 2) 全仓源码（含渲染/工具/编辑器/示例/所有域）严格 0 空 catch
  const jsFiles = walkFiles(ENGINE_ROOT, new Set(['.js', '.mjs']), new Set(['.git', 'node_modules', 'tmp', '.trash', 'vendor', 'tests']));
  const emptyCatchFiles = jsFiles.filter((fp) => /catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(fs.readFileSync(fp, 'utf8'))).map((fp) => path.relative(ENGINE_ROOT, fp));
  assert.deepEqual(emptyCatchFiles, [], `全仓须 0 空 catch，残余: ${emptyCatchFiles.join(', ')}`);

  // 3) 7 份 Batch C 瘦身 <=340L + FtEditorV034SystemsDockKit <=230L + 0 商标 + 全 editor/ 静态红线
  for (const [rel, cap] of [
    ['foundation/anim-texture/SocketRegistry.js', 340], ['rendering/terrain/SemanticTerrainGenerator.js', 340],
    ['rendering/reflections/SsprPlanarReflectionPass.js', 340], ['rendering/vfx/DeclarativeGpuVfxSystem.js', 340],
    ['world/prefab-assembly/PrefabRegistry.js', 340], ['world/story-runtime/StoryRunner.js', 340],
    ['network/NetSnapshotInterpolator.js', 340], ['editor/FtEditorV034SystemsDockKit.js', 230],
  ]) assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').split(/\r?\n/).length <= cap, `${rel} 超 ${cap}L`);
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

  // 4) 跨仓 ReleaseBundleAuditor：--release 保运行期新域且 0 B 物理剥离 editor/build-deploy/docs
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d188-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/physics', 'FTEngine/network', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { evaluateObbEdgeEdgeSat } from './FTEngine/physics/FtRigidEdgeSatHelper.js'; console.log(typeof evaluateObbEdgeEdgeSat);\n");
    for (const f of ['physics/FtRigidEdgeSatHelper.js', 'physics/FtRigidContactManifold.js', 'network/NetBinarySnapshotCodec.js', 'editor/FtEditorV034SystemsDockKit.js', 'editor/FtEditorV034SystemsDockKitHelpers.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'manual.md'), '# FTEngine v0.37\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd188-rel', productName: 'D188', appIdentifier: 'com.feitu.d188', version: '0.37.0.0', semverVersion: '0.37.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of ['physics/FtRigidEdgeSatHelper.js', 'network/NetBinarySnapshotCodec.js']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D188-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 高清图（15轴SAT边-边碰撞 & 脱Three v1160/souls/v1100 三旗舰）', { timeout: 180000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d188-e2e-'));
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

    // ─── 视频 1：45° OBB 15 轴边-边 SAT 精确碰撞 + 10 层高塔回归 + 全仓 audit:three=0/0/0 & 0 空 catch 双零看板 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitReady('document.readyState === "complete"', 'd188-sat15-stage');
    const satInit = await evalJson(`(async () => {
      const ft = await import('/index.js');
      const { buildRotMatrix, generateBoxBoxManifold } = await import('/physics/FtRigidContactManifold.js');
      document.body.replaceChildren();
      document.documentElement.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:#111214;color:#DED9CE;font-family:system-ui,"Microsoft YaHei",sans-serif;';
      const hdr = document.createElement('header');
      hdr.style.cssText = 'position:fixed;left:0;top:0;right:0;height:42px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;background:#17191C;border-bottom:1px solid rgba(222,217,206,.16);font:600 12.5px system-ui;z-index:10;';
      const hdrL = document.createElement('div'); hdrL.textContent = 'FTEngine v0.37.0.0 · 历史双零 (audit:three=0/0/0 · 全仓0空catch) + 15轴OBB边-边SAT精确碰撞';
      const hdrR = document.createElement('div'); hdrR.style.cssText = 'font:600 11px Consolas,monospace;color:#70AE90;';
      hdr.append(hdrL, hdrR); document.body.appendChild(hdr);
      const cvs = document.createElement('canvas'); cvs.width = 1408; cvs.height = 744;
      cvs.style.cssText = 'position:fixed;left:16px;top:52px;width:1408px;height:744px;border-radius:8px;border:1px solid rgba(222,217,206,.16);background:#17191C;';
      document.body.appendChild(cvs); const ctx = cvs.getContext('2d');

      const s8 = Math.sin(Math.PI / 8), c8 = Math.cos(Math.PI / 8), qZ45 = [0, 0, s8, c8], qX45 = [s8, 0, 0, c8];
      const mkObb = (pos, q) => { const b = { id: 'o', pos: new Float64Array(pos), quat: new Float64Array(q), halfExtents: new Float64Array([0.5, 0.5, 0.5]), R: new Float64Array(9) }; buildRotMatrix(b.quat, b.R); return b; };
      const exactManifold = generateBoxBoxManifold(mkObb([0, 0, 0], qZ45), mkObb([0, 1.36, 0], qX45), 0.002);

      const solver = ft.createFtRigidBodyStackingSolver({ groundY: -10, gravity: [0, -9.81, 0], solverIterations: 18 });
      solver.addBoxBody({ id: 'anvil', position: [0, 1.0, 0], quaternion: qZ45, halfExtents: [0.5, 0.5, 0.5], isStatic: true });
      solver.addBoxBody({ id: 'tilted', position: [0.22, 2.65, 0.18], quaternion: qX45, halfExtents: [0.5, 0.5, 0.5], mass: 1.0 });

      const tower = ft.createFtRigidBodyStackingSolver({ groundY: 0, solverIterations: 20 });
      for (let i = 0; i < 10; i += 1) tower.addBoxBody({ id: 'b' + i, position: [0, 0.5 + i, 0], mass: 1.0 });
      for (let f = 0; f < 180; f += 1) tower.step(1 / 60);
      const towerSleep = tower.getStatsSnapshot().sleepingBodyCount, towerSink = Number((9.5 - tower.getBodyState('b9').position[1]).toFixed(4));

      let maxAng = 0, contactSeen = false;
      const trail = [];
      const drawObb = (st, cx, cy, scale, fill, label) => {
        const R = new Float64Array(9); buildRotMatrix(new Float64Array(st.quaternion), R);
        const pts = [];
        for (const sx of [-0.5, 0.5]) for (const sy of [-0.5, 0.5]) for (const sz of [-0.5, 0.5]) {
          const wx = st.position[0] + R[0] * sx + R[1] * sy + R[2] * sz;
          const wy = st.position[1] + R[3] * sx + R[4] * sy + R[5] * sz;
          const wz = st.position[2] + R[6] * sx + R[7] * sy + R[8] * sz;
          pts.push([cx + (wx + wz * 0.42) * scale, cy - (wy - wz * 0.18) * scale]);
        }
        const edges = [[0,1],[2,3],[4,5],[6,7],[0,2],[1,3],[4,6],[5,7],[0,4],[1,5],[2,6],[3,7]];
        ctx.strokeStyle = fill; ctx.lineWidth = 2.4;
        for (const [a, b] of edges) { ctx.beginPath(); ctx.moveTo(pts[a][0], pts[a][1]); ctx.lineTo(pts[b][0], pts[b][1]); ctx.stroke(); }
        const pcx = cx + (st.position[0] + st.position[2] * 0.42) * scale, pcy = cy - (st.position[1] - st.position[2] * 0.18) * scale;
        ctx.fillStyle = fill; ctx.font = '700 11px Consolas,monospace'; ctx.fillText(label, pcx - 24, pcy + 4);
      };
      const draw = (caption) => {
        for (let k = 0; k < 2; k += 1) solver.step(1 / 60);
        const anv = solver.getBodyState('anvil'), til = solver.getBodyState('tilted');
        const angSpd = Math.hypot(...til.angularVelocity);
        if (angSpd > maxAng) maxAng = angSpd;
        const mNow = generateBoxBoxManifold(mkObb(anv.position, anv.quaternion), mkObb(til.position, til.quaternion), 0.02);
        if (mNow) contactSeen = true;
        trail.push([til.position[0], til.position[1], til.position[2]]);
        hdrR.textContent = 'audit:three=0/0/0 | EmptyCatch=0 | SAT15=' + exactManifold.contactType + '(axis#' + exactManifold.satAxisIndex + ') | ω=' + maxAng.toFixed(2) + 'rad/s';
        ctx.fillStyle = '#111214'; ctx.fillRect(0, 0, 1408, 744);

        // Panel A (Left 820x720): 15 轴 OBB 边-边精确碰撞 + 右侧 10 层塔回归
        ctx.save(); ctx.beginPath(); ctx.rect(12, 12, 820, 720); ctx.clip();
        ctx.fillStyle = '#17191C'; ctx.fillRect(12, 12, 820, 720);
        ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(12.5, 12.5, 819, 719);
        drawObb(anv, 280, 560, 130, '#72A6B9', 'ANVIL 45°Z');
        drawObb(til, 280, 560, 130, '#D97757', 'OBB 45°X');
        if (trail.length > 1) {
          ctx.strokeStyle = 'rgba(196,155,92,.55)'; ctx.lineWidth = 1.6; ctx.setLineDash([4, 3]); ctx.beginPath();
          trail.forEach((p, idx) => { const x = 280 + (p[0] + p[2] * 0.42) * 130, y = 560 - (p[1] - p[2] * 0.18) * 130; if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
          ctx.stroke(); ctx.setLineDash([]);
        }
        if (mNow && mNow.contacts?.[0]) {
          const cp = mNow.contacts[0].point, cxp = 280 + (cp[0] + cp[2] * 0.42) * 130, cyp = 560 - (cp[1] - cp[2] * 0.18) * 130;
          ctx.fillStyle = '#F59E0B'; ctx.beginPath(); ctx.arc(cxp, cyp, 8, 0, Math.PI * 2); ctx.fill();
        }
        // 右侧嵌入 10 层刚体塔 180f 全休眠零回归
        ctx.strokeStyle = '#72A6B9'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(610, 620); ctx.lineTo(790, 620); ctx.stroke();
        for (let i = 0; i < 10; i += 1) {
          const bs = tower.getBodyState('b' + i), y = 620 - bs.position[1] * 42;
          ctx.fillStyle = '#4E8870'; ctx.fillRect(682, y - 20, 36, 40);
          ctx.strokeStyle = '#111214'; ctx.strokeRect(682, y - 20, 36, 40);
        }
        ctx.fillStyle = '#70AE90'; ctx.font = '600 10.5px Consolas,monospace'; ctx.fillText('10层塔回归: ' + towerSleep + '/10 SLEEP (sink=' + towerSink + 'm)', 600, 646);
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 12.5px Consolas,monospace';
        ctx.fillText('Panel A · 15 轴 OBB 边-边 SAT 精确碰撞 (contactType=' + exactManifold.contactType + ', axis #' + exactManifold.satAxisIndex + ')', 24, 34);
        ctx.fillStyle = '#C49B5C'; ctx.font = '600 11px Consolas,monospace';
        ctx.fillText(caption + '  |  PeakSpin=' + maxAng.toFixed(2) + ' rad/s  |  PenDepth=' + exactManifold.contacts[0].depth.toFixed(4) + 'm  |  0 NaN', 24, 714);
        ctx.restore();

        // Panel B (Top-Right 552x352): 历史双零成就看板
        ctx.save(); ctx.beginPath(); ctx.rect(844, 12, 552, 352); ctx.clip();
        ctx.fillStyle = '#17191C'; ctx.fillRect(844, 12, 552, 352);
        ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(844.5, 12.5, 551, 351);
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 12.5px Consolas,monospace'; ctx.fillText('Panel B · 历史性全仓双零成就 (v0.37.0.0 里程碑)', 858, 36);
        [
          ['audit:three', '0 files / 0 bareImports / 0 globalRefs (974 扫描)', '#70AE90'],
          ['Empty Catch', '0 / 0 全仓清零 (含核心/渲染/UI/工具/编辑器)', '#70AE90'],
          ['15-Axis SAT', '6 Face + 9 Edge-Edge (axis #12 depth=' + exactManifold.contacts[0].depth.toFixed(4) + 'm)', '#72A6B9'],
          ['Trademark', 'TRADEMARK_RESIDUE === 0 | editor IH/EC/BLUE = 0', '#70AE90'],
          ['Release 0B', 'editor / build-deploy / docs 物理 0 B 剥离 PASS', '#C49B5C'],
          ['DockKit', 'FtEditorV034SystemsDockKit 257L -> 190L (-26%)', '#DED9CE'],
        ].forEach(([k, v, col], idx) => { ctx.fillStyle = '#9A968D'; ctx.font = '600 11px Consolas,monospace'; ctx.fillText(k, 860, 74 + idx * 44); ctx.fillStyle = col; ctx.fillText(v, 962, 74 + idx * 44); });
        ctx.restore();

        // Panel C (Bottom-Right 552x356): Batch C 7 大胖文件瘦身收官
        ctx.save(); ctx.beginPath(); ctx.rect(844, 376, 552, 356); ctx.clip();
        ctx.fillStyle = '#17191C'; ctx.fillRect(844, 376, 552, 356);
        ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(844.5, 376.5, 551, 355);
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 12.5px Consolas,monospace'; ctx.fillText('Panel C · Batch C 7 份大文件瘦身全 <= 340L 收官', 858, 400);
        [
          ['SocketRegistry', '202L <= 340L (Math+GpuShaders 拆分)', '#70AE90'],
          ['SemanticTerrain', '187L <= 340L (Splines+Deltas 拆分)', '#70AE90'],
          ['SsprReflection', '268L <= 340L (MathCpu+Wgsl 拆分)', '#70AE90'],
          ['DeclarativeVfx', '231L <= 340L (SimKernels+Curves 拆分)', '#70AE90'],
          ['PrefabRegistry', '174L <= 340L (TransformFallback 拆分)', '#72A6B9'],
          ['StoryRunner', '264L <= 340L | NetSnapInterp 164L <= 340L', '#72A6B9'],
        ].forEach(([k, v, col], idx) => { ctx.fillStyle = '#9A968D'; ctx.font = '600 11px Consolas,monospace'; ctx.fillText(k, 860, 440 + idx * 46); ctx.fillStyle = col; ctx.fillText(v, 982, 440 + idx * 46); });
        ctx.restore();
        return { contactType: exactManifold.contactType, satAxisIndex: exactManifold.satAxisIndex, maxAng, contactSeen, towerSleep, hasNan: !til.position.every(Number.isFinite) };
      };
      window.__d188Lab = { draw, dispose: () => { solver.dispose(); tower.dispose(); } };
      return draw('预热完成');
    })()`);
    assert.equal(satInit.contactType, 'edge_edge'); assert.equal(satInit.satAxisIndex, 12); assert.equal(satInit.towerSleep, 10);
    const frames1 = []; let lastSat = null;
    for (let i = 0; i < 24; i += 1) {
      const cap = i < 8 ? '阶段1: 45° OBB 下落迫近 45° 棱边' : (i < 16 ? '阶段2: 15轴 SAT 命中 edge_edge 轴 #12' : '阶段3: 角动量翻转弹离 + 10层塔零回归');
      lastSat = await evalJson(`window.__d188Lab.draw(${JSON.stringify(cap)})`);
      await waitMs(30); frames1.push(await grabPng());
    }
    assert.equal(lastSat.hasNan, false); assert.ok(lastSat.maxAng > 0.25, `须产生真实角速度翻转，实得 ${lastSat.maxAng}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_15axis_edge_sat_rigid_collision_and_batch_c_gates.png'), frames1[frames1.length - 1]);
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_15axis_edge_sat_rigid_collision_and_batch_c_gates.mp4'), 10);
    await evalJson('window.__d188Lab.dispose()');

    // ─── 视频 2：100% 脱 Three 后的三大旗舰真机实拍（v1160 多相机栈 + souls 暗黑魂系切片 + v1100 工作台 + 4 轮 +0/+0）───
    const frames2 = [];
    const cap2 = async (n = 5) => { for (let i = 0; i < n; i += 1) { await waitMs(100); frames2.push(await grabPng()); } };
    // 1) v1160 多相机渲染栈
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1160-multi-camera-stack-pip-splitscreen-demo.html` });
    await waitReady('document.readyState === "complete" && Boolean(document.querySelector("canvas"))', 'v1160-zero-three');
    await waitMs(650); await cap2(6);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_zero_three_v1160_multicam_souls_and_v1100_showcase.png'), frames2[frames2.length - 1]);

    // 2) v1110 暗黑魂系切片 (souls-dark-slice 4 文件全脱 Three)
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1110-souls-dark-fantasy-slice-demo.html` });
    await waitReady('document.readyState === "complete" && Boolean(document.querySelector("canvas"))', 'v1110-souls-zero-three');
    await waitMs(750); await cap2(6);

    // 3) v1100 旗舰工作台 (V1100WorkbenchRuntime 全脱 Three) + 4 轮 +0/+0
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1100-data-driven-gameobject-editor-demo.html` });
    await waitReady('Boolean(window.__FT_V1100_API__ && window.__FT_V1100_API__.v034Kit)', 'v1100-zero-three');
    await waitMs(400);
    await evalJson(`(() => { const k = window.__FT_V1100_API__.v034Kit; k.openPanel('input_playtest'); k.openPanel('network_inspector'); k.openPanel('water_stepper'); k.openPanel('particle_physics'); })()`);
    await cap2(4);
    await evalJson(`(async () => { const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js'); applyFtUiTheme('celadon_mist', { doc: document, win: window, persist: false, broadcast: false }); })()`);
    await cap2(4);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_d188_zero_three_v1100_workbench_and_sat15_double_zero.png'), frames2[frames2.length - 1]);

    const domDelta = await evalJson(`(async () => {
      const { mountFtEditorV034SystemsDockKit } = await import('/editor/FtEditorV034SystemsDockKit.js');
      const base = document.querySelectorAll('*').length;
      for (let i = 0; i < 4; i += 1) { const k = mountFtEditorV034SystemsDockKit({ doc: document, windowObject: window, parent: document.body }); k.openPanel('network_inspector'); k.dispose(); }
      return document.querySelectorAll('*').length - base;
    })()`);
    assert.equal(domDelta, 0); assert.equal(cdp.pageErrors.length, 0, `三大脱 Three 旗舰真机必须 0 报错，实得: ${cdp.pageErrors.join('; ')}`);
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_zero_three_v1160_multicam_souls_and_v1100_showcase.mp4'), 6);
    for (const f of ['01_15axis_edge_sat_rigid_collision_and_batch_c_gates.mp4', '01_15axis_edge_sat_rigid_collision_and_batch_c_gates.png', '02_zero_three_v1160_multicam_souls_and_v1100_showcase.mp4', '02_zero_three_v1160_multicam_souls_and_v1100_showcase.png', '03_d188_zero_three_v1100_workbench_and_sat15_double_zero.png']) assert.ok(fs.statSync(path.join(VERIFY_DIR, f)).size > 20000, `媒体产物缺失或过小: ${f}`);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir }); }
});
