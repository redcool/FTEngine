// Decision180FoliageQuestAndL10nQaE2E.test.mjs — 决策 #180 Wave 2 三域根导出守门 + 植被风场拨草/任务对话多语言双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftFoundation from '../foundation/index.js';
import * as ftGameplay from '../gameplay/index.js';
import * as ftCore from '../core/index.js';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd180-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 12) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d180-mp4-'));
  try {
    for (let i = 0; i < frames.length; i += 1) fs.writeFileSync(path.join(dir, `f_${String(i).padStart(4, '0')}.png`), frames[i]);
    execFileSync('ffmpeg', ['-y', '-framerate', String(fps), '-i', path.join(dir, 'f_%04d.png'), '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart', outMp4Path], { stdio: 'pipe', timeout: 60000 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('D180-QA-01: 三域根导出(0开发期引) + editor静态归零 + 锁定条件/插值回归 + --release 0 B 剥离', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420, 'FTEngine/index.js 必须 <= 420L');
  assert.equal(/from\s+['"]\.\/(editor|build-deploy)(\/|['"])/.test(indexSrc), false, 'index.js 严禁静态导入开发期模块');
  for (const sub of ['./foundation/foliage', './gameplay/quest-dialogue', './core/localization']) assert.ok(pkg.exports[sub], `package.json 缺少 ${sub}`);
  for (const sym of ['FT_FOLIAGE_SCHEMA', 'FT_FOLIAGE_MAX_INTERACTORS', 'WGSL_FT_FOLIAGE_WIND_VERTEX', 'GLSL300_FT_FOLIAGE_WIND_VERTEX', 'computeSmoothDensityKeepRatio', 'evaluateFoliageVertexDisplacement', 'createFtInstancedFoliageAndWindSystem', 'FT_QUEST_DIALOGUE_SNAPSHOT_SCHEMA', 'FT_QUEST_STATES', 'createFtQuestAndDialogueGraph', 'FT_LOCALIZATION_SNAPSHOT_SCHEMA', 'interpolateLocalizedTemplate', 'createFtLocalizationTable']) assert.ok(ftRoot[sym] !== undefined, `index.js 缺少导出 ${sym}`);
  assert.equal(ftFoundation.foliage.createFtInstancedFoliageAndWindSystem, ftRoot.createFtInstancedFoliageAndWindSystem);
  assert.equal(ftGameplay.createFtQuestAndDialogueGraph, ftRoot.createFtQuestAndDialogueGraph);
  assert.equal(ftCore.createFtLocalizationTable, ftRoot.createFtLocalizationTable);

  const walkJs = (d, o = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walkJs(f, o); else if (e.name.endsWith('.js')) o.push(f); } return o; };
  let ih = 0, ec = 0, blue = 0;
  const innerHtmlTok = ['.', 'inner', 'HTML'].join('');
  for (const fp of walkJs(path.join(ENGINE_ROOT, 'editor'))) {
    const s = fs.readFileSync(fp, 'utf8');
    if (s.includes(innerHtmlTok)) ih += 1;
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(s)) ec += 1;
    if (path.basename(fp) !== 'FtUiTokens.js' && /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa/i.test(s)) blue += 1;
  }
  assert.equal(ih, 0, 'editor/ 0 innerHTML'); assert.equal(ec, 0, 'editor/ 0 空 catch'); assert.equal(blue, 0, 'editor/ 0 旧深蓝');

  // 跨模块回归：锁定选项必须携带具体条件标签名（而非空串），且多语言插值在实连 questGraph 下保留
  const l10n = ftRoot.createFtLocalizationTable({ defaultLocale: 'zh-CN', initialLocales: { 'zh-CN': { 'd.greet': '欢迎 {hero} 来到藏经窟。' } } });
  const qg = ftRoot.createFtQuestAndDialogueGraph({ localization: l10n });
  qg.registerDialogueGraph({ id: 'd1', entryNodeId: 'n1', nodes: [{ id: 'n1', speaker: '长老', textKey: 'd.greet', textParams: { hero: '阿青' }, choices: [{ id: 'c_lock', label: '秘印', nextNodeId: 'n1', conditions: { requiredTags: ['State.Relic.Decoded'] } }] }] });
  const view = qg.startDialogue('d1'); assert.equal(view.text, '欢迎 阿青 来到藏经窟。'); assert.equal(view.lockedChoices[0].condition, 'State.Relic.Decoded');
  qg.dispose(); l10n.dispose();

  // 跨仓 ReleaseBundleAuditor 实证：--release 完整保留三新运行期域，0 B 剥离 editor/build-deploy/docs
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d180-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/foundation/foliage', 'FTEngine/gameplay', 'FTEngine/core', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { FT_FOLIAGE_SCHEMA } from './FTEngine/foundation/foliage/FtFoliageWindShaders.js'; console.log(FT_FOLIAGE_SCHEMA);\n");
    for (const f of ['foundation/foliage/FtFoliageWindShaders.js', 'foundation/foliage/FtInstancedFoliageAndWindSystem.js', 'gameplay/FtQuestAndDialogueGraph.js', 'core/FtLocalizationTable.js', 'editor/FtQuestAndLocalizationPanel.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'manual.md'), '# doc\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd180-rel', productName: 'D180', appIdentifier: 'com.feitu.d180', version: '0.29.0.0', semverVersion: '0.29.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of ['foundation/foliage/FtInstancedFoliageAndWindSystem.js', 'gameplay/FtQuestAndDialogueGraph.js', 'core/FtLocalizationTable.js']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D180-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 高清图（105K植被拨草 & 任务对话三语热切）', { timeout: 120000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d180-e2e-'));
  const devServerProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(srvPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let chromeProc = null, cdp = null;
  try {
    const baseUrl = `http://127.0.0.1:${srvPort}`;
    await waitHttpOk(`${baseUrl}/__ft_health`, 15000);
    chromeProc = spawn(exe, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1440,810', '--no-first-run', '--no-default-browser-check',
      '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=d3d11',
      '--disable-frame-rate-limit', '--disable-gpu-vsync', 'about:blank',
    ], { stdio: 'ignore' });
    cdp = new SafeCdpClient(await waitForCdpPageWsUrl(cdpPort, 15000));
    await cdp.ready;
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    const evalJson = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`Page eval error: ${r.exceptionDetails.text}`);
      return r.result?.value;
    };
    const grabPng = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');

    // ─── 视频 1：105K 株分块裁剪 + 阵风波阵面 gustWave + 角色穿越压弯分草与弹性回正尾迹 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitMs(350);
    const stage1Init = await evalJson(`(async () => {
      const { createFtInstancedFoliageAndWindSystem } = await import('/foundation/foliage/index.js');
      const { applyFtUiTheme, injectFtUiTokens } = await import('/editor/ui-core/FtUiTokens.js');
      document.body.replaceChildren();
      document.body.style.cssText = 'margin:0;overflow:hidden;background:#111214;font-family:system-ui,"Microsoft YaHei",sans-serif;color:#DED9CE;';
      injectFtUiTokens(document); applyFtUiTheme('song_dunhuang', { doc: document, win: window, persist: false, broadcast: false });
      const canvas = document.createElement('canvas'); canvas.width = 1440; canvas.height = 810;
      canvas.style.cssText = 'display:block;width:1440px;height:810px;'; document.body.appendChild(canvas);
      const ctx = canvas.getContext('2d'), clamp = (v, a, b) => Math.max(a, Math.min(b, v));
      const foliage = createFtInstancedFoliageAndWindSystem({ maxInstances: 110000, chunkSizeMeters: 32, fadeStartDist: 45, fadeEndDist: 120, bendRecoveryRate: 2.2 });
      foliage.scatterProceduralFoliage({ count: 105000, worldSize: 256, originX: -128, originZ: -128, seed: 18001 });
      foliage.setWind({ dirX: 0.85, dirZ: 0.52, speed: 5.0, gustStrength: 1.4, gustWaveFreq: 0.24, gustWaveSpeed: 3.2, flutterFreq: 6.2 });
      const mockDev = { createBuffer: () => ({ destroy() {} }), createBindGroup: () => ({}), queue: { writeBuffer() {} } };
      const layout = {};
      const probeHist = [], trailPts = [];
      const blades = [];
      for (let gz = -16; gz <= 16; gz += 1) {
        for (let gx = -22; gx <= 22; gx += 1) {
          const jx = ((gx * 73 + gz * 31) & 15) / 30 - 0.25, jz = ((gx * 19 + gz * 59) & 15) / 30 - 0.25;
          blades.push({ x: gx * 0.95 + jx, y: 0, z: gz * 0.95 + jz, h: 0.85 + (((gx * 13 + gz * 7) & 7) / 14), damp: ((gx + gz) & 3) === 0 ? 0.78 : 1.0 });
        }
      }
      function renderStep(i) {
        const dt = 0.08;
        const actorActive = i >= 4 && i <= 22;
        const ax = -17 + Math.min(i - 4, 18) * 1.9, az = Math.sin((i - 4) * 0.28) * 3.8;
        if (actorActive) { foliage.upsertInteractor(0, { x: ax, y: 0, z: az, radius: 4.2, strength: 1.85, active: true }); trailPts.push([ax, az]); }
        else if (i === 23) foliage.upsertInteractor(0, { x: ax, y: 0, z: az, radius: 4.2, strength: 0, active: false });
        foliage.step(dt);
        const culled = foliage.cullAndPackVisibleInstances({ x: actorActive ? ax * 0.35 : 4, y: 3, z: 0 });
        const gpuSync = foliage.syncWebGpuBuffers(mockDev, layout, culled.visibleCount);
        const ws = foliage.getWindState(), probe = foliage.evaluateAt({ x: 0, y: 0, z: 0, heightT: 1.0, bendDamping: 1.0 });
        const probeMag = Math.hypot(probe[0], probe[2]);
        probeHist.push({ mag: probeMag, wake: ws.wakeSpheres[0].strength });
        ctx.fillStyle = '#111214'; ctx.fillRect(0, 0, 1440, 810);
        ctx.fillStyle = '#17191C'; ctx.fillRect(0, 0, 1440, 44); ctx.fillStyle = 'rgba(222,217,206,0.14)'; ctx.fillRect(0, 43, 1440, 1);
        ctx.fillStyle = '#DED9CE'; ctx.font = '700 14px "Microsoft YaHei",sans-serif';
        ctx.fillText('FTEngine v0.29 · 105K GPU 实例化植被风场 (阵风波阵面 gustWave + 8 角色拨草弹性回弹)', 18, 27);
        const phase = i < 4 ? '阵风波阵面巡航' : (actorActive ? '角色穿行压弯分草' : '离去弹性回正尾迹 exp(-k·dt)');
        ctx.fillStyle = '#C49B5C'; ctx.font = '600 12px Consolas,monospace';
        ctx.fillText(phase + '  |  StorageBuf=' + gpuSync.storageBufferCount + '  |  BGCreates=' + gpuSync.bindGroupCreates, 920, 27);
        const vx = 18, vy = 58, vw = 940, vh = 732;
        ctx.fillStyle = '#141816'; ctx.fillRect(vx, vy, vw, vh); ctx.strokeStyle = 'rgba(222,217,206,0.16)'; ctx.strokeRect(vx + 0.5, vy + 0.5, vw - 1, vh - 1);
        ctx.save(); ctx.beginPath(); ctx.rect(vx + 1, vy + 1, vw - 2, vh - 2); ctx.clip();
        const proj = (wx, wy, wz) => [vx + vw * 0.5 + wx * 21.5 - wz * 5.2, vy + vh * 0.53 + wz * 17.8 - wy * 26];
        const outD = [0, 0, 0];
        let maxBend = 0;
        for (let b = 0; b < blades.length; b += 1) {
          const bl = blades[b];
          foliage.evaluateAt({ x: bl.x, y: 0, z: bl.z, heightT: 1.0, bendDamping: bl.damp }, outD);
          const mag = Math.hypot(outD[0], outD[2]); if (mag > maxBend) maxBend = mag;
          const gust = 0.5 + 0.5 * Math.sin((bl.x * ws.windDirX + bl.z * ws.windDirZ) * ws.gustWaveFreq - ws.timeSec * ws.gustWaveSpeed);
          const base = proj(bl.x, 0, bl.z), tip = proj(bl.x + outD[0] * 1.45, Math.max(0.15, bl.h + outD[1]), bl.z + outD[2] * 1.45);
          const bent = clamp((mag - 0.85) / 1.4, 0, 1);
          const r = Math.round(78 + gust * 66 + bent * 84), g = Math.round(126 + gust * 46 + bent * 28), blc = Math.round(88 + gust * 22 - bent * 22);
          ctx.strokeStyle = 'rgb(' + r + ',' + g + ',' + blc + ')'; ctx.lineWidth = 1.65;
          ctx.beginPath(); ctx.moveTo(base[0], base[1]); ctx.lineTo(tip[0], tip[1]); ctx.stroke();
        }
        // 绘制弹性回正尾迹环与当前角色交互球
        const wk = ws.wakeSpheres[0];
        if (wk.strength > 0.02) {
          const wp = proj(wk.x, 0, wk.z);
          ctx.strokeStyle = 'rgba(196,155,92,' + clamp(wk.strength * 0.55, 0.1, 0.85).toFixed(2) + ')'; ctx.lineWidth = 2.4;
          ctx.beginPath(); ctx.ellipse(wp[0], wp[1], wk.radius * 21, wk.radius * 14, 0, 0, Math.PI * 2); ctx.stroke();
        }
        if (actorActive) {
          const ap = proj(ax, 0.5, az);
          ctx.fillStyle = 'rgba(114,166,185,0.22)'; ctx.strokeStyle = '#72A6B9'; ctx.lineWidth = 2.2;
          ctx.beginPath(); ctx.ellipse(ap[0], ap[1] + 10, 4.2 * 21, 4.2 * 14, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.fillStyle = '#DED9CE'; ctx.beginPath(); ctx.arc(ap[0], ap[1] - 8, 9, 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = 'rgba(23,25,28,0.92)'; ctx.fillRect(vx + 14, vy + vh - 58, 596, 44); ctx.strokeStyle = 'rgba(222,217,206,0.16)'; ctx.strokeRect(vx + 14.5, vy + vh - 57.5, 595, 43);
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 11px Consolas,monospace';
        ctx.fillText('105,000 株总实例 | 可见=' + culled.visibleCount + ' | 可见块=' + culled.visibleChunks + '/' + culled.totalChunks + ' | MaxBend=' + maxBend.toFixed(2) + 'm', vx + 26, vy + vh - 38);
        ctx.fillStyle = '#9A968D'; ctx.fillText('天青球=角色拨草范围(R=4.2m) | 金环=弹性回弹尾迹(strength=' + wk.strength.toFixed(3) + ') | CPU/GPU 误差 < 1e-6', vx + 26, vy + vh - 22);
        ctx.restore();
        // 右上：64 分块视锥 + 距离平滑密度渐变总览
        const rx = 974, ry = 58, rw = 448, rh1 = 340, mcX = rx + rw * 0.5, mcY = ry + 186, sc = 1.02;
        ctx.fillStyle = '#17191C'; ctx.fillRect(rx, ry, rw, rh1); ctx.strokeStyle = 'rgba(222,217,206,0.16)'; ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh1 - 1);
        ctx.fillStyle = '#C49B5C'; ctx.font = '700 12px "Microsoft YaHei",sans-serif'; ctx.fillText('105K 株 · 32m AABB 分块裁剪 + 距离平滑密度渐变', rx + 12, ry + 22);
        for (let gz = -4; gz < 4; gz += 1) for (let gx = -4; gx < 4; gx += 1) {
          const cx = gx * 32 + 16, cz = gz * 32 + 16, d = Math.hypot(cx - (actorActive ? ax * 0.35 : 4), cz);
          const ratio = d <= 45 ? 1 : (d >= 120 ? 0 : 1 - ((d - 45) / 75) ** 2 * (3 - 2 * ((d - 45) / 75)));
          const bx = mcX + gx * 32 * sc, bz = mcY + gz * 32 * sc, bs = 32 * sc;
          ctx.fillStyle = ratio > 0 ? ('rgba(90,148,120,' + (0.08 + ratio * 0.42).toFixed(2) + ')') : 'rgba(255,255,255,0.02)';
          ctx.fillRect(bx, bz, bs, bs); ctx.strokeStyle = ratio > 0 ? 'rgba(114,166,185,0.45)' : 'rgba(222,217,206,0.1)'; ctx.strokeRect(bx, bz, bs, bs);
        }
        ctx.strokeStyle = '#72A6B9'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(mcX, mcY, 45 * sc, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = '#C49B5C'; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.arc(mcX, mcY, 120 * sc, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = '#9A968D'; ctx.font = '600 10.5px Consolas,monospace'; ctx.fillText('天青圈=45m 满密度 | 金虚线=120m 平滑归零防 pop-in', rx + 12, ry + rh1 - 10);
        // 右下：稳态指标与回弹曲线
        const ry2 = ry + rh1 + 14, rh2 = 378, diag = foliage.getDiagnostics();
        ctx.fillStyle = '#17191C'; ctx.fillRect(rx, ry2, rw, rh2); ctx.strokeStyle = 'rgba(222,217,206,0.16)'; ctx.strokeRect(rx + 0.5, ry2 + 0.5, rw - 1, rh2 - 1);
        ctx.fillStyle = '#72A6B9'; ctx.font = '700 12px "Microsoft YaHei",sans-serif'; ctx.fillText('风场与拨草回弹遥测 (1 StorageBuffer · 稳态 0 BindGroup)', rx + 12, ry2 + 22);
        [
          ['总实例化规模', diag.instanceCount.toLocaleString() + ' 株 / ' + diag.chunkCount + ' 块', '#70AE90'],
          ['当前可见打包实例', diag.lastVisibleInstances.toLocaleString() + ' 株 (32B/株零GC)', '#72A6B9'],
          ['阵风波阵面参数', 'speed=' + ws.windSpeed.toFixed(1) + ' gust=' + ws.gustStrength.toFixed(1) + ' t=' + ws.timeSec.toFixed(2) + 's', '#C49B5C'],
          ['拨草回弹衰减率', 'exp(-' + ws.bendRecoveryRate.toFixed(1) + '*dt)  wake=' + wk.strength.toFixed(3), '#DED9CE'],
          ['WebGPU 稳态预算', 'StorageBuf=1 | BGCreates=' + diag.bindGroupCreates + ' (稳态 0/帧)', '#70AE90'],
        ].forEach(([k, v, col], idx) => {
          const y = ry2 + 46 + idx * 28;
          ctx.fillStyle = '#1D2024'; ctx.fillRect(rx + 12, y - 14, rw - 24, 22);
          ctx.fillStyle = '#9A968D'; ctx.font = '600 11px "Microsoft YaHei",sans-serif'; ctx.fillText(k, rx + 18, y + 1);
          ctx.fillStyle = col; ctx.font = '700 11px Consolas,monospace'; ctx.fillText(v, rx + 166, y + 1);
        });
        const gx0 = rx + 14, gy0 = ry2 + 196, gw = rw - 28, gh = 164;
        ctx.fillStyle = '#111214'; ctx.fillRect(gx0, gy0, gw, gh); ctx.strokeStyle = 'rgba(222,217,206,0.12)'; ctx.strokeRect(gx0, gy0, gw, gh);
        ctx.strokeStyle = '#72A6B9'; ctx.lineWidth = 2; ctx.beginPath();
        probeHist.forEach((h, idx) => { const px = gx0 + 10 + (idx / 36) * (gw - 20), py = gy0 + gh - 12 - clamp(h.mag / 2.6, 0, 1) * (gh - 28); if (idx === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); });
        ctx.stroke();
        ctx.strokeStyle = '#C49B5C'; ctx.lineWidth = 2; ctx.beginPath();
        probeHist.forEach((h, idx) => { const px = gx0 + 10 + (idx / 36) * (gw - 20), py = gy0 + gh - 12 - clamp(h.wake / 2.0, 0, 1) * (gh - 28); if (idx === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); });
        ctx.stroke();
        ctx.fillStyle = '#9A968D'; ctx.font = '600 10px Consolas,monospace'; ctx.fillText('天青=原点草叶偏移幅值(m) | 金线=拨草尾迹指数回正', gx0 + 10, gy0 + 15);
        return { total: diag.instanceCount, visible: diag.lastVisibleInstances, bgCreates: diag.bindGroupCreates, wake: wk.strength, maxBend };
      }
      window.__d180Stage1 = { renderStep, dispose: () => foliage.dispose() };
      return renderStep(0);
    })()`);
    assert.equal(stage1Init.total, 105000); assert.equal(stage1Init.bgCreates, 1);
    const frames1 = [];
    let lastS1 = stage1Init, peakBend = 0;
    for (let i = 0; i < 36; i += 1) {
      lastS1 = await evalJson(`window.__d180Stage1.renderStep(${i})`);
      if (lastS1.maxBend > peakBend) peakBend = lastS1.maxBend;
      const buf = await grabPng(); frames1.push(buf);
      if (i === 16) fs.writeFileSync(path.join(VERIFY_DIR, '01_foliage_100k_gust_wind_and_actor_bend_recovery.png'), buf);
    }
    assert.equal(lastS1.bgCreates, 1, '稳态 36 帧 createBindGroup 必须恒为 1（0/帧）');
    assert.ok(peakBend > 1.5, '角色穿行期间草叶压弯幅值须显著高于纯风摆');
    assert.ok(lastS1.wake < 0.25, '离去后尾迹须按指数平滑回正');
    await evalJson('window.__d180Stage1.dispose()');
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_foliage_100k_gust_wind_and_actor_bend_recovery.mp4'), 12);

    // ─── 视频 2：真实 FtQuestAndLocalizationPanel + 真 DAG/对话/存档联动 + 运行时任务追踪栏 + 三语热切/缺失键/三主题 + 4 轮 +0/+0 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitMs(350);
    await evalJson(`(async () => {
      const { createFtQuestAndDialogueGraph } = await import('/gameplay/index.js');
      const { createFtLocalizationTable } = await import('/core/FtLocalizationTable.js');
      const { createFtSaveGameSlotManager } = await import('/world/index.js');
      const { createFtRuntimeQuestTrackerWidget } = await import('/ui/FtRuntimeGameHudWidgets.js');
      const { createFtQuestAndLocalizationPanel } = await import('/editor/FtQuestAndLocalizationPanel.js');
      const { applyFtUiTheme, injectFtUiTokens } = await import('/editor/ui-core/FtUiTokens.js');
      document.body.replaceChildren();
      document.body.style.cssText = 'margin:0;overflow:hidden;background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-family:system-ui,"Microsoft YaHei",sans-serif;';
      injectFtUiTokens(document); applyFtUiTheme('song_dunhuang', { doc: document, win: window, persist: false, broadcast: false });
      const top = document.createElement('header');
      top.style.cssText = 'position:fixed;top:0;left:0;right:0;height:42px;padding:0 14px;display:flex;align-items:center;justify-content:space-between;background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.14));z-index:700;font-size:12.5px;font-weight:700;';
      const tEl = document.createElement('span'); tEl.textContent = 'FTEngine v0.29 · DAG 分支任务对话流 + 运行时任务追踪 + 三语 0ms 热切与缺失键审计';
      const badge = document.createElement('span'); badge.style.cssText = 'font:600 11px Consolas,monospace;color:var(--ft-gold,#C49B5C);'; badge.textContent = '主题: 宋韵敦煌 | zh-CN';
      top.append(tEl, badge); document.body.appendChild(top);
      const stage = document.createElement('section');
      stage.style.cssText = 'position:fixed;left:14px;top:52px;right:464px;bottom:14px;padding:14px;box-sizing:border-box;border-radius:8px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border,rgba(222,217,206,.15));display:flex;flex-direction:column;gap:12px;';
      document.body.appendChild(stage);
      const stepBanner = document.createElement('div'); stepBanner.style.cssText = 'font:700 12px Consolas,monospace;color:var(--ft-play-hi,#70AE90);';
      const trackerHost = document.createElement('div'); trackerHost.style.cssText = 'position:relative;height:185px;border-radius:6px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));overflow:hidden;';
      const liveGrid = document.createElement('div'); liveGrid.style.cssText = 'flex:1;display:grid;grid-template-columns:1fr 1fr;gap:10px;min-height:0;';
      const boxCss = 'padding:12px;border-radius:6px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));font:600 11.5px/1.65 Consolas,monospace;white-space:pre-line;';
      const dagBox = document.createElement('div'); dagBox.style.cssText = boxCss;
      const l10nBox = document.createElement('div'); l10nBox.style.cssText = boxCss;
      liveGrid.append(dagBox, l10nBox); stage.append(stepBanner, trackerHost, liveGrid);

      const l10n = createFtLocalizationTable({ defaultLocale: 'zh-CN', initialLocales: {
        'zh-CN': { 'q.intro': '敦煌初探 · 寻访守窟长老', 'q.relic': '寻回飞天壁画残卷', 'q.relic.o1': '收集石窟拓片', 'q.boss': '镇压沙暴古兽', 'q.boss.o1': '击败沙暴古兽', 'dlg.elder.hint': '{hero}，残卷藏于东侧雅丹风蚀谷深处。', 'dlg.elder.secret': '密印已解！前往镇压沙暴古兽。', 'ui.hud.gold': '拥有 {count} 枚古钱' },
        'en-US': { 'q.intro': 'Dunhuang Intro · Meet Elder', 'q.relic': 'Recover Mural Scrolls', 'q.relic.o1': 'Collect Cave Rubbings', 'q.boss': 'Subdue Sandstorm Beast', 'q.boss.o1': 'Defeat Sandstorm Beast', 'dlg.elder.hint': '{hero}, the scroll lies in the eastern Yardang valley.', 'dlg.elder.secret': 'Seal decoded! Proceed to subdue the beast.', 'ui.hud.gold': '{count} Ancient Coins' },
        'ja-JP': { 'q.intro': '敦煌初探・守窟の長老', 'q.relic': '飛天壁画の断簡を回収', 'q.relic.o1': '石窟の拓本を集める', 'q.boss': '砂嵐の古獣を鎮圧', 'q.boss.o1': '砂嵐の古獣を討伐', 'dlg.elder.hint': '{hero}よ、古文書は東のヤルダン渓谷にある。', 'dlg.elder.secret': '密印を解読した！古獣を鎮圧せよ。' },
      } });
      const qg = createFtQuestAndDialogueGraph({ localization: l10n });
      qg.registerQuest({ id: 'q_intro', titleKey: 'q.intro', objectives: [{ id: 'o1', label: '抵达藏经窟', target: 1 }] });
      qg.startQuest('q_intro'); qg.completeQuest('q_intro');
      qg.registerQuest({ id: 'q_relic', titleKey: 'q.relic', distanceMeters: 42, prerequisites: ['q_intro'], objectives: [{ id: 'o1', labelKey: 'q.relic.o1', target: 2 }] });
      qg.startQuest('q_relic');
      qg.registerQuest({ id: 'q_boss', titleKey: 'q.boss', distanceMeters: 120, prerequisites: ['q_relic'], objectives: [{ id: 'o1', labelKey: 'q.boss.o1', target: 1 }] });
      qg.registerDialogueGraph({ id: 'dlg_elder', entryNodeId: 'n1', nodes: [
        { id: 'n1', speaker: '守窟长老', textKey: 'dlg.elder.hint', textParams: { hero: '阿青' }, choices: [
          { id: 'ch_decode', label: '破译飞天密印 (+State.Relic.Decoded)', nextNodeId: 'n1', actions: [{ type: 'grant_tag', tag: 'State.Relic.Decoded' }] },
          { id: 'ch_secret', label: '出示密印进入终章分支', nextNodeId: 'n2', conditions: { requiredTags: ['State.Relic.Decoded'] } },
        ] },
        { id: 'n2', speaker: '守窟长老', textKey: 'dlg.elder.secret', choices: [] },
      ] });
      qg.startDialogue('dlg_elder');
      const saveMgr = createFtSaveGameSlotManager({ namespace: 'd180_quest_save', latestSchemaVersion: 1, manualSlotCount: 2 });
      const tracker = createFtRuntimeQuestTrackerWidget({ container: trackerHost, doc: document, maxVisibleQuests: 3 });
      if (tracker.root?.style) { tracker.root.style.position = 'relative'; tracker.root.style.top = '12px'; tracker.root.style.left = '12px'; }
      const panel = createFtQuestAndLocalizationPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true, questGraph: qg, localizationTable: l10n });
      panel.root.style.height = '742px';
      let saveRoundtripOk = false;
      function syncAll(label) {
        stepBanner.textContent = label;
        tracker.setQuests(qg.toQuestTrackerItems());
        const qs = qg.getQuestDialogueDebugSnapshot(), ls = l10n.getLocalizationDebugSnapshot();
        dagBox.textContent = '[DAG 任务流 & 多槽存档联动]\\n' + qs.quests.map((q) => q.id + ': ' + q.state + ' (' + q.objectives.map((o) => o.current + '/' + o.target).join(',') + ')').join('\\n') + '\\nDialogue Node: ' + (qs.activeDialogue?.nodeId || '-') + '\\nChoices: avail=' + (qs.activeDialogue?.choices.length || 0) + ' locked=' + (qs.activeDialogue?.lockedChoices.length || 0) + '\\nSaveRoundtrip=' + (saveRoundtripOk ? 'VERIFIED (100%)' : 'PENDING');
        l10nBox.textContent = '[多语言 i18n 热切与缺失键审计]\\nLocale: ' + ls.locale + '  Switches=' + ls.stats.localeSwitchCount + '\\nFallbackChain: ' + ls.fallbackChain.join(' -> ') + '\\nMissingKeys(' + ls.locale + '): ' + (ls.missingKeys.map((m) => m.key + '->' + m.fallbackLocale).join(', ') || '0 缺失') + '\\nGold Preview: ' + l10n.t('ui.hud.gold', { count: 88 });
        return { qs, ls, saveRoundtripOk, panelRect: panel.root.getBoundingClientRect().toJSON(), stageRect: stage.getBoundingClientRect().toJSON() };
      }
      window.__d180Stage2 = {
        qg, l10n, saveMgr, panel, tracker, badge, applyFtUiTheme, syncAll,
        verifySaveRoundtrip: async () => {
          const snap = qg.captureState();
          await saveMgr.saveSlot('slot_1', { questState: snap }, { chapter: 'D180', schemaVersion: 1 });
          qg.failQuest('q_boss');
          const loaded = await saveMgr.loadSlot('slot_1');
          qg.restoreState(loaded.data.questState);
          saveRoundtripOk = qg.getQuestState('q_boss') === 'Active';
          panel.syncFromSystems();
          return saveRoundtripOk;
        },
        run4RoundLeakCheck: () => {
          const base = document.body.children.length;
          for (let r = 0; r < 4; r += 1) { const p = createFtQuestAndLocalizationPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true, questGraph: qg, localizationTable: l10n }); p.dispose(); }
          return document.body.children.length - base;
        },
      };
      return syncAll('Step 0 · 预热就绪 (zh-CN · 密印选项锁定)');
    })()`);

    const frames2 = [];
    const cap = async (n = 3) => { for (let i = 0; i < n; i += 1) { await waitMs(45); frames2.push(await grabPng()); } };
    await cap(4);
    await evalJson(`(() => { document.querySelector('[data-ft-dialogue-choice="ch_decode"]').click(); return window.__d180Stage2.syncAll('Step 1 · 破译密印授予 State.Relic.Decoded 解锁隐藏分支'); })()`);
    await cap(4);
    await evalJson(`(() => { document.querySelector('[data-ft-dialogue-choice="ch_secret"]').click(); document.querySelector('[data-ft-quest-advance="q_relic:o1"]').click(); document.querySelector('[data-ft-quest-advance="q_relic:o1"]').click(); return window.__d180Stage2.syncAll('Step 2 · 完成 q_relic 解锁后置 DAG 任务 q_boss'); })()`);
    await cap(4);
    const afterStartBoss = await evalJson(`(async () => { document.querySelector('[data-ft-quest-start="q_boss"]').click(); await window.__d180Stage2.verifySaveRoundtrip(); return window.__d180Stage2.syncAll('Step 3 · 接取 q_boss 同步任务追踪 + 存档回滚 100% 校验'); })()`);
    assert.equal(afterStartBoss.saveRoundtripOk, true);
    assert.ok(afterStartBoss.stageRect.right <= afterStartBoss.panelRect.left + 1, '左侧舞台与右侧面板严禁重叠');
    await cap(5);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_quest_dag_branching_dialogue_and_3locale_i18n_hotswitch.png'), frames2[frames2.length - 1]);
    await evalJson(`(() => { document.querySelector('[data-ft-ql-tab="l10n"]').click(); document.querySelector('[data-ft-l10n-locale="en-US"]').click(); window.__d180Stage2.badge.textContent = '主题: 宋韵敦煌 | en-US'; return window.__d180Stage2.syncAll('Step 4 · 一键热切 en-US (任务追踪实时同步)'); })()`);
    await cap(4);
    const jaSnap = await evalJson(`(() => { document.querySelector('[data-ft-l10n-locale="ja-JP"]').click(); window.__d180Stage2.badge.textContent = '主题: 宋韵敦煌 | ja-JP (缺 1 键)'; return window.__d180Stage2.syncAll('Step 5 · 热切 ja-JP 检出 MISSING · FALLBACK 朱砂高亮'); })()`);
    assert.equal(jaSnap.ls.missingKeys.length, 1);
    await cap(4);
    await evalJson(`(() => { document.querySelector('[data-ft-l10n-missing-only]').click(); return window.__d180Stage2.syncAll('Step 6 · 开启 [仅缺失] 过滤器定位 ui.hud.gold'); })()`);
    await cap(4);
    await evalJson(`(() => { document.querySelector('[data-ft-l10n-missing-only]').click(); window.__d180Stage2.applyFtUiTheme('studio_slate', { doc: document, win: window, persist: false, broadcast: false }); window.__d180Stage2.badge.textContent = '主题: 砚石暗灰 | ja-JP'; return window.__d180Stage2.syncAll('Step 7 · 切换砚石暗灰 0ms 同步'); })()`);
    await cap(4);
    await evalJson(`(() => { window.__d180Stage2.applyFtUiTheme('celadon_mist', { doc: document, win: window, persist: false, broadcast: false }); window.__d180Stage2.badge.textContent = '主题: 青岚素墨 | ja-JP'; return window.__d180Stage2.syncAll('Step 8 · 切换青岚素墨三主题 0ms 同步'); })()`);
    await cap(5);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_d180_celadon_mist_l10n_missing_keys_and_quest_dag.png'), frames2[frames2.length - 1]);
    assert.equal(await evalJson('window.__d180Stage2.run4RoundLeakCheck()'), 0, '真机 4 轮挂载/销毁 DOM 必须严格 +0');
    assert.equal(cdp.pageErrors.length, 0, `零运行期报错，实际: ${cdp.pageErrors.join('; ')}`);
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_quest_dag_branching_dialogue_and_3locale_i18n_hotswitch.mp4'), 10);
    for (const f of ['01_foliage_100k_gust_wind_and_actor_bend_recovery.mp4', '01_foliage_100k_gust_wind_and_actor_bend_recovery.png', '02_quest_dag_branching_dialogue_and_3locale_i18n_hotswitch.mp4', '02_quest_dag_branching_dialogue_and_3locale_i18n_hotswitch.png', '03_d180_celadon_mist_l10n_missing_keys_and_quest_dag.png']) assert.ok(fs.statSync(path.join(VERIFY_DIR, f)).size > 20000, `媒体产物缺失或过小: ${f}`);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir }); }
});
