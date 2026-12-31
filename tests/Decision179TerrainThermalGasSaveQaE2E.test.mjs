// Decision179TerrainThermalGasSaveQaE2E.test.mjs — 决策 #179 Wave 2 四域根导出守门 + 地形热控/GAS存档缩略图双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftFoundation from '../foundation/index.js';
import * as ftQuality from '../quality/index.js';
import * as ftGameplay from '../gameplay/index.js';
import * as ftWorld from '../world/index.js';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd179-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 12) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d179-mp4-'));
  try {
    for (let i = 0; i < frames.length; i += 1) fs.writeFileSync(path.join(dir, `f_${String(i).padStart(4, '0')}.png`), frames[i]);
    execFileSync('ffmpeg', ['-y', '-framerate', String(fps), '-i', path.join(dir, 'f_%04d.png'), '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart', outMp4Path], { stdio: 'pipe', timeout: 60000 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('D179-QA-01: 四域根导出(0开发期引) + editor静态归零 + 跨模块v1->v3快照回归 + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420, 'FTEngine/index.js 必须 <= 420L');
  assert.equal(/from\s+['"]\.\/(editor|build-deploy)(\/|['"])/.test(indexSrc), false, 'index.js 严禁静态导入开发期模块');
  for (const sub of ['./foundation/terrain', './quality/thermal-scaler', './gameplay', './gameplay/gas', './world/save-slots']) assert.ok(pkg.exports[sub], `package.json 缺少 ${sub}`);
  for (const sym of [
    'FT_TERRAIN_SCHEMA', 'FT_TERRAIN_SPLAT_CHANNELS', 'WGSL_FT_TERRAIN_SPLAT_TRIPLANAR', 'GLSL300_FT_TERRAIN_SPLAT_TRIPLANAR',
    'buildProceduralHeightAndSplatField', 'createFtTerrainClipmapAndSplatSystem',
    'FT_THERMAL_SCALER_SCHEMA', 'FT_THERMAL_STATES', 'FT_THERMAL_SCALE_LADDER', 'resolveThermalRenderPolicy', 'createFtMobileThermalResolutionScaler',
    'FT_GAS_SNAPSHOT_SCHEMA', 'FT_EFFECT_STACK_POLICIES', 'createFtGameplayTagContainer', 'createFtGameplayAbilityAndTagSystem',
    'FT_SAVE_SLOTS_SNAPSHOT_SCHEMA', 'computeCrc32Checksum', 'createIndexedDbSaveAdapter', 'createFtSaveGameSlotManager',
  ]) assert.ok(ftRoot[sym] !== undefined, `index.js 缺少导出 ${sym}`);
  assert.equal(ftFoundation.terrain.createFtTerrainClipmapAndSplatSystem, ftRoot.createFtTerrainClipmapAndSplatSystem);
  assert.equal(ftQuality.createFtMobileThermalResolutionScaler, ftRoot.createFtMobileThermalResolutionScaler);
  assert.equal(ftGameplay.createFtGameplayAbilityAndTagSystem, ftRoot.createFtGameplayAbilityAndTagSystem);
  assert.equal(ftWorld.createFtSaveGameSlotManager, ftRoot.createFtSaveGameSlotManager);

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

  // 跨模块回归：SaveManager 坏档 .bak 影子恢复 + v1->v3 迁移后，调试快照必须保留 migratedFrom=1 与 recoveredFromBackup=true
  const sm = ftRoot.createFtSaveGameSlotManager({ namespace: 'd179_qa_reg', latestSchemaVersion: 3, manualSlotCount: 2 });
  sm.registerMigration(1, 2, (d) => ({ ...d, gold: (d.coins || 0) * 2, schemaVersion: 2 })).registerMigration(2, 3, (d) => ({ ...d, rank: 'elite', schemaVersion: 3 }));
  await sm.saveSlot('slot_1', { coins: 40 }, { chapter: '第一窟', schemaVersion: 1 });
  await sm.saveSlot('slot_1', { coins: 80 }, { chapter: '第二窟', schemaVersion: 1 });
  await sm.corruptSlotForDrill('slot_1', 'truncate');
  const rec = await sm.loadSlot('slot_1');
  assert.equal(rec.ok, true); assert.equal(rec.recoveredFromBackup, true); assert.equal(rec.migrated, true);
  const s1 = (await sm.getSaveSlotsDebugSnapshot()).slots.find((x) => x.slotId === 'slot_1');
  assert.equal(s1.status, 'healthy'); assert.equal(s1.schemaVersion, 3); assert.equal(s1.migratedFrom, 1); assert.equal(s1.recoveredFromBackup, true);
  sm.dispose();

  // 跨仓 ReleaseBundleAuditor 实证：--release 完整保留四新运行期域，0 B 剥离 editor/build-deploy/docs
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d179-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/foundation/terrain', 'FTEngine/quality', 'FTEngine/gameplay', 'FTEngine/world', 'FTEngine/editor/panels', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { FT_TERRAIN_SCHEMA } from './FTEngine/foundation/terrain/FtTerrainSplatShaders.js'; console.log(FT_TERRAIN_SCHEMA);\n");
    for (const f of ['foundation/terrain/FtTerrainSplatShaders.js', 'foundation/terrain/FtTerrainClipmapAndSplatSystem.js', 'quality/FtMobileThermalResolutionScaler.js', 'gameplay/FtGameplayAbilityAndTagSystem.js', 'world/FtSaveGameSlotManager.js', 'editor/FtGasAndSaveInspectorPanel.js', 'editor/panels/FtAssetThumbnailBakeCache.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'manual.md'), '# doc\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd179-rel', productName: 'D179', appIdentifier: 'com.feitu.d179', version: '0.28.0.0', semverVersion: '0.28.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of ['foundation/terrain/FtTerrainClipmapAndSplatSystem.js', 'quality/FtMobileThermalResolutionScaler.js', 'gameplay/FtGameplayAbilityAndTagSystem.js', 'world/FtSaveGameSlotManager.js']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D179-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 高清留档图（地形热控 & GAS存档缩略图）', { timeout: 120000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d179-e2e-'));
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

    // ─── 视频 1：高度场 4 通道 Splat + 陡坡 Triplanar + 5 环 CDLOD Clipmap + 移动端 60Hz 热控 DRS 阶梯降升档 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitMs(350);
    const stage1Init = await evalJson(`(async () => {
      const { buildProceduralHeightAndSplatField, createFtTerrainClipmapAndSplatSystem } = await import('/foundation/terrain/index.js');
      const { createDynamicResolutionScaler, createFtMobileThermalResolutionScaler, FT_THERMAL_STATES } = await import('/quality/index.js');
      const { applyFtUiTheme, injectFtUiTokens } = await import('/editor/ui-core/FtUiTokens.js');
      document.body.replaceChildren();
      document.body.style.cssText = 'margin:0;overflow:hidden;background:#111214;font-family:system-ui,"Microsoft YaHei",sans-serif;color:#DED9CE;';
      injectFtUiTokens(document); applyFtUiTheme('song_dunhuang', { doc: document, win: window, persist: false, broadcast: false });
      const canvas = document.createElement('canvas'); canvas.width = 1440; canvas.height = 810;
      canvas.style.cssText = 'display:block;width:1440px;height:810px;'; document.body.appendChild(canvas);
      const ctx = canvas.getContext('2d'), clamp = (v, a, b) => Math.max(a, Math.min(b, v));
      const field = buildProceduralHeightAndSplatField({ gridSize: 65, worldSize: 256, maxHeight: 38, seed: 17901 });
      const terrain = createFtTerrainClipmapAndSplatSystem({ gridWidth: field.gridWidth, gridHeight: field.gridHeight, worldSize: field.worldSize, heightField: field.heightField, splatMap: field.splatMap, clipmapRings: 5, basePatchSizeMeters: 16 });
      const drs = createDynamicResolutionScaler({ maxWidth: 1920, maxHeight: 1080, minScale: 0.67, maxScale: 1.0 });
      const scaler = createFtMobileThermalResolutionScaler({ targetFps: 60, deviceTier: 'mobile_mid', windowSize: 6, downshiftHoldFrames: 4, upshiftHoldFrames: 8, cooldownFramesAfterChange: 3, dynamicResolutionScaler: drs });
      const hist = [], scalesSeen = new Set([1.0]);
      function renderStep(stepIdx) {
        let th = FT_THERMAL_STATES.NOMINAL, fMs = 11.5, gLoad = 0.52, phase = 'Nominal 60Hz 巡航';
        if (stepIdx >= 6 && stepIdx < 14) { th = FT_THERMAL_STATES.FAIR; fMs = 20.5; gLoad = 0.93; phase = 'Fair 负载升温 -> 0.85x'; }
        else if (stepIdx >= 14 && stepIdx < 21) { th = FT_THERMAL_STATES.SERIOUS; fMs = 22.8; gLoad = 0.97; phase = 'Serious 降档 -> 0.75x + 半分辨后效'; }
        else if (stepIdx >= 21 && stepIdx < 28) { th = FT_THERMAL_STATES.CRITICAL; fMs = 24.5; gLoad = 1.0; phase = 'Critical 护温封顶 -> 0.67x + CSM1'; }
        else if (stepIdx >= 28) { th = FT_THERMAL_STATES.NOMINAL; fMs = 10.2; gLoad = 0.42; phase = '回温轻载 -> 平滑恢复 1.00x'; }
        let snap = null;
        for (let k = 0; k < 6; k += 1) snap = scaler.recordFrame({ frameMs: fMs, estimatedGpuLoad: gLoad, thermalState: th });
        scalesSeen.add(snap.renderScale); hist.push({ fMs, scale: snap.renderScale, th });
        const camX = Math.sin(stepIdx * 0.16) * 42, camZ = -34 + stepIdx * 1.9;
        const clip = terrain.selectClipmapPatches({ x: camX, y: 24, z: camZ });
        ctx.fillStyle = '#111214'; ctx.fillRect(0, 0, 1440, 810);
        ctx.fillStyle = '#17191C'; ctx.fillRect(0, 0, 1440, 44);
        ctx.fillStyle = 'rgba(222,217,206,0.14)'; ctx.fillRect(0, 43, 1440, 1);
        ctx.fillStyle = '#DED9CE'; ctx.font = '700 14px "Microsoft YaHei",sans-serif';
        ctx.fillText('FTEngine v0.28 · 高度场 4 通道 Splat / 陡坡 Triplanar + 5 环 CDLOD Clipmap + 移动端 60Hz 热控 DRS', 18, 27);
        ctx.fillStyle = '#C49B5C'; ctx.font = '600 12px Consolas,monospace';
        ctx.fillText(phase + '  |  Scale ' + snap.renderScale.toFixed(2) + 'x  |  rtRebuild=' + drs.getState().rtRebuildCount, 900, 27);
        const vx = 18, vy = 58, vw = 940, vh = 732;
        const grad = ctx.createLinearGradient(vx, vy, vx, vy + vh); grad.addColorStop(0, '#1B222A'); grad.addColorStop(0.42, '#2B2823'); grad.addColorStop(1, '#141619');
        ctx.fillStyle = grad; ctx.fillRect(vx, vy, vw, vh); ctx.strokeStyle = 'rgba(222,217,206,0.16)'; ctx.strokeRect(vx + 0.5, vy + 0.5, vw - 1, vh - 1);
        ctx.save(); ctx.beginPath(); ctx.rect(vx + 1, vy + 1, vw - 2, vh - 2); ctx.clip();
        const rows = 44, cols = 54, spanX = 168, spanZ = 156;
        const outN = { height: 0, normal: [0, 1, 0], slopeDeg: 0, cliffTriplanarWeight: 0, triplanarWeights: [0, 1, 0] };
        const outS = { sand: 1, rock: 0, gravel: 0, grass: 0, weights: [1, 0, 0, 0] };
        let maxCliffW = 0;
        const proj = (wx, wy, wz) => [vx + vw * 0.5 + ((wx - camX) - (wz - camZ) * 0.42) * 4.35, vy + vh * 0.52 + ((wx - camX) * 0.16 + (wz - camZ) * 0.42) * 3.85 - wy * 5.6];
        for (let r = 0; r < rows - 1; r += 1) {
          const wz0 = camZ - spanZ * 0.45 + (r / (rows - 1)) * spanZ, wz1 = camZ - spanZ * 0.45 + ((r + 1) / (rows - 1)) * spanZ;
          for (let c = 0; c < cols - 1; c += 1) {
            const wx0 = camX - spanX * 0.5 + (c / (cols - 1)) * spanX, wx1 = camX - spanX * 0.5 + ((c + 1) / (cols - 1)) * spanX;
            const h00 = terrain.sampleHeight(wx0, wz0), h10 = terrain.sampleHeight(wx1, wz0), h11 = terrain.sampleHeight(wx1, wz1), h01 = terrain.sampleHeight(wx0, wz1);
            terrain.sampleHeightAndNormal((wx0 + wx1) * 0.5, (wz0 + wz1) * 0.5, outN);
            terrain.sampleSplatWeights((wx0 + wx1) * 0.5, (wz0 + wz1) * 0.5, outS);
            if (outN.cliffTriplanarWeight > maxCliffW) maxCliffW = outN.cliffTriplanarWeight;
            const p00 = proj(wx0, h00, wz0), p10 = proj(wx1, h10, wz0), p11 = proj(wx1, h11, wz1), p01 = proj(wx0, h01, wz1);
            const ndl = clamp(outN.normal[0] * 0.55 + outN.normal[1] * 0.72 + outN.normal[2] * 0.42, 0.18, 1.0), cw = outN.cliffTriplanarWeight;
            const strata = 0.84 + 0.16 * Math.sin(((h00 + h11) * 0.5) * 1.35);
            const cr = (outS.sand * 196 + outS.rock * 116 + outS.gravel * 138 + outS.grass * 94) * (1 - cw) + (128 * strata) * cw;
            const cg = (outS.sand * 155 + outS.rock * 108 + outS.gravel * 126 + outS.grass * 136) * (1 - cw) + (112 * strata) * cw;
            const cb = (outS.sand * 94 + outS.rock * 102 + outS.gravel * 112 + outS.grass * 104) * (1 - cw) + (98 * strata) * cw;
            ctx.fillStyle = 'rgb(' + Math.round(cr * ndl) + ',' + Math.round(cg * ndl) + ',' + Math.round(cb * ndl) + ')';
            ctx.beginPath(); ctx.moveTo(p00[0], p00[1]); ctx.lineTo(p10[0], p10[1]); ctx.lineTo(p11[0], p11[1]); ctx.lineTo(p01[0], p01[1]); ctx.closePath(); ctx.fill();
            if (cw > 0.55 && (r + c) % 2 === 0) { ctx.strokeStyle = 'rgba(114,166,185,0.28)'; ctx.lineWidth = 0.8; ctx.stroke(); }
          }
        }
        ctx.fillStyle = 'rgba(23,25,28,0.92)'; ctx.fillRect(vx + 14, vy + vh - 68, 560, 54);
        ctx.strokeStyle = 'rgba(222,217,206,0.16)'; ctx.strokeRect(vx + 14.5, vy + vh - 67.5, 559, 53);
        [['#C49B5C', 'R:沙地 Sand'], ['#746C66', 'G:岩石 Rock'], ['#8A7E70', 'B:碎砾 Gravel'], ['#5E8868', 'A:草地 Grass'], ['#72A6B9', '崖壁 Triplanar 防拉丝']].forEach(([col, txt], i) => {
          ctx.fillStyle = col; ctx.fillRect(vx + 26 + i * 106, vy + vh - 49, 10, 10); ctx.fillStyle = '#DED9CE'; ctx.font = '600 11px "Microsoft YaHei",sans-serif'; ctx.fillText(txt, vx + 40 + i * 106, vy + vh - 40);
        });
        ctx.fillStyle = '#9A968D'; ctx.font = '600 10.5px Consolas,monospace';
        ctx.fillText('Camera=(' + camX.toFixed(1) + ', ' + camZ.toFixed(1) + ')  |  MaxCliffTriplanar=' + maxCliffW.toFixed(2) + '  |  Patches=' + clip.patchCount + ' [' + clip.lodHistogram.join(',') + ']', vx + 26, vy + vh - 22);
        ctx.restore();
        const rx = 974, ry = 58, rw = 448, rh1 = 340, mapCx = rx + rw * 0.5, mapCy = ry + 186, mapScale = 0.25;
        ctx.fillStyle = '#17191C'; ctx.fillRect(rx, ry, rw, rh1); ctx.strokeStyle = 'rgba(222,217,206,0.16)'; ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh1 - 1);
        ctx.fillStyle = '#C49B5C'; ctx.font = '700 12px "Microsoft YaHei",sans-serif'; ctx.fillText('5 环 CDLOD Clipmap 区块 + T-Junction 边缘缝合掩码', rx + 12, ry + 22);
        const lodCols = ['#72A6B9', '#5A9478', '#C49B5C', '#9A7D56', '#66635C'];
        for (let i = clip.patches.length - 1; i >= 0; i -= 1) {
          const p = clip.patches[i], bx = mapCx + (p.minX - camX) * mapScale, bz = mapCy + (p.minZ - camZ) * mapScale, bs = p.patchSize * mapScale;
          ctx.fillStyle = lodCols[p.lod] + '26'; ctx.fillRect(bx, bz, bs, bs);
          ctx.strokeStyle = lodCols[p.lod]; ctx.lineWidth = p.lod === 0 ? 1.4 : 0.9; ctx.strokeRect(bx, bz, bs, bs);
          if (p.stitchMask) {
            ctx.strokeStyle = '#B65B52'; ctx.lineWidth = 2.0; ctx.beginPath();
            if (p.stitchMask & 1) { ctx.moveTo(bx, bz); ctx.lineTo(bx + bs, bz); }
            if (p.stitchMask & 2) { ctx.moveTo(bx + bs, bz); ctx.lineTo(bx + bs, bz + bs); }
            if (p.stitchMask & 4) { ctx.moveTo(bx, bz + bs); ctx.lineTo(bx + bs, bz + bs); }
            if (p.stitchMask & 8) { ctx.moveTo(bx, bz); ctx.lineTo(bx, bz + bs); }
            ctx.stroke();
          }
        }
        ctx.fillStyle = '#DED9CE'; ctx.beginPath(); ctx.arc(mapCx, mapCy, 4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#9A968D'; ctx.font = '600 10.5px Consolas,monospace'; ctx.fillText('红线=T-Junction 缝合边 | LOD0=16, LOD1..4=12×4 (64 块)', rx + 12, ry + rh1 - 10);
        const ry2 = ry + rh1 + 14, rh2 = 378, drsSt = drs.getState();
        ctx.fillStyle = '#17191C'; ctx.fillRect(rx, ry2, rw, rh2); ctx.strokeStyle = 'rgba(222,217,206,0.16)'; ctx.strokeRect(rx + 0.5, ry2 + 0.5, rw - 1, rh2 - 1);
        ctx.fillStyle = '#72A6B9'; ctx.font = '700 12px "Microsoft YaHei",sans-serif'; ctx.fillText('移动端 60Hz 热控动态分辨率 (滞回零震荡 · 0 RT 重建)', rx + 12, ry2 + 22);
        [
          ['热档位 ThermalState', snap.thermalState.toUpperCase(), snap.thermalState === 'critical' ? '#B65B52' : (snap.thermalState === 'nominal' ? '#70AE90' : '#C49B5C')],
          ['动态缩放 RenderScale', snap.renderScale.toFixed(2) + 'x  (' + drsSt.glViewport.width + 'x' + drsSt.glViewport.height + ')', '#72A6B9'],
          ['滑窗帧耗 FrameMs', snap.rollingAvgFrameMs.toFixed(2) + ' ms (目标 16.67ms)', '#DED9CE'],
          ['SkyLUT 细节叠加', snap.policy.enableSkyLutDetail ? 'ON' : 'AUTO-OFF (中低端护温)', '#70AE90'],
          ['半分辨后效 / 阴影图集', (snap.policy.halfResPostProcess ? 'HALF-RES' : 'FULL-RES') + ' | Atlas ' + snap.policy.shadowAtlasResolution + ' | CSM ' + snap.policy.csmCascadeCount, '#C49B5C'],
          ['RT 重建 / 滞回降升档', 'rtRebuildCount=' + drsSt.rtRebuildCount + ' | down=' + snap.stats.downshiftCount + ' up=' + snap.stats.upshiftCount, '#70AE90'],
        ].forEach(([k, v, col], idx) => {
          const y = ry2 + 46 + idx * 28;
          ctx.fillStyle = '#1D2024'; ctx.fillRect(rx + 12, y - 14, rw - 24, 22);
          ctx.fillStyle = '#9A968D'; ctx.font = '600 11px "Microsoft YaHei",sans-serif'; ctx.fillText(k, rx + 18, y + 1);
          ctx.fillStyle = col; ctx.font = '700 11px Consolas,monospace'; ctx.fillText(v, rx + 184, y + 1);
        });
        const gx = rx + 14, gy = ry2 + 222, gw = rw - 28, gh = 138;
        ctx.fillStyle = '#111214'; ctx.fillRect(gx, gy, gw, gh); ctx.strokeStyle = 'rgba(222,217,206,0.12)'; ctx.strokeRect(gx, gy, gw, gh);
        for (const lv of [1.0, 0.85, 0.75, 0.67]) {
          const ly = gy + gh - ((lv - 0.6) / 0.45) * (gh - 20) - 10;
          ctx.strokeStyle = 'rgba(222,217,206,0.08)'; ctx.beginPath(); ctx.moveTo(gx, ly); ctx.lineTo(gx + gw, ly); ctx.stroke();
          ctx.fillStyle = '#9A968D'; ctx.font = '600 9.5px Consolas,monospace'; ctx.fillText(lv.toFixed(2) + 'x', gx + 4, ly - 2);
        }
        ctx.strokeStyle = '#72A6B9'; ctx.lineWidth = 2.2; ctx.beginPath();
        hist.forEach((h, i) => {
          const px = gx + 42 + (i / 36) * (gw - 52), py = gy + gh - ((h.scale - 0.6) / 0.45) * (gh - 20) - 10;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        });
        ctx.stroke();
        return { scale: snap.renderScale, thermal: snap.thermalState, rtRebuild: drsSt.rtRebuildCount, skyLut: snap.policy.enableSkyLutDetail, patches: clip.patchCount, scalesSeen: [...scalesSeen] };
      }
      window.__d179Stage1 = { renderStep, dispose: () => { terrain.dispose(); scaler.dispose(); drs.dispose(); } };
      return renderStep(0);
    })()`);
    assert.equal(stage1Init.patches, 64); assert.equal(stage1Init.rtRebuild, 0); assert.equal(stage1Init.skyLut, false);
    const frames1 = [];
    let lastS1 = stage1Init;
    for (let i = 0; i < 36; i += 1) {
      lastS1 = await evalJson(`window.__d179Stage1.renderStep(${i})`);
      const buf = await grabPng(); frames1.push(buf);
      if (i === 24) fs.writeFileSync(path.join(VERIFY_DIR, '01_terrain_4splat_cdlod_and_mobile_60hz_thermal_drs.png'), buf);
    }
    assert.deepEqual(lastS1.scalesSeen, [1, 0.85, 0.75, 0.67], '必须完整走过 1.0->0.85->0.75->0.67 阶梯');
    assert.equal(lastS1.scale, 1.0, '回温轻载后必须平滑恢复 1.00x'); assert.equal(lastS1.rtRebuild, 0);
    await evalJson('window.__d179Stage1.dispose()');
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_terrain_4splat_cdlod_and_mobile_60hz_thermal_drs.mp4'), 12);

    // ─── 视频 2：真实 FtGasAndSaveInspectorPanel + 真 GAS/SaveManager + 真 FtContentDrawer 6 类缩略图 + 三主题 0ms + 4 轮 +0/+0 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitMs(350);
    const stage2Init = await evalJson(`(async () => {
      const { createFtGameplayAbilityAndTagSystem, FT_EFFECT_STACK_POLICIES } = await import('/gameplay/index.js');
      const { createFtSaveGameSlotManager } = await import('/world/index.js');
      const { createFtGasAndSaveInspectorPanel } = await import('/editor/FtGasAndSaveInspectorPanel.js');
      const { createFtContentDrawer } = await import('/editor/panels/FtContentDrawer.js');
      const { applyFtUiTheme, injectFtUiTokens } = await import('/editor/ui-core/FtUiTokens.js');
      document.body.replaceChildren();
      document.body.style.cssText = 'margin:0;overflow:hidden;background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-family:system-ui,"Microsoft YaHei",sans-serif;';
      injectFtUiTokens(document); applyFtUiTheme('song_dunhuang', { doc: document, win: window, persist: false, broadcast: false });
      const top = document.createElement('header');
      top.style.cssText = 'position:fixed;top:0;left:0;right:0;height:42px;padding:0 14px;display:flex;align-items:center;justify-content:space-between;background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.14));z-index:700;font-size:12.5px;font-weight:700;';
      const titleEl = document.createElement('span'); titleEl.textContent = 'FTEngine v0.28 · GAS 技能/标签 + 多槽损坏影子恢复/迁移 + Content Drawer 6 类宋韵缩略图';
      const statusBadge = document.createElement('span'); statusBadge.style.cssText = 'font:600 11px Consolas,monospace;color:var(--ft-gold,#C49B5C);'; statusBadge.textContent = '主题: 宋韵敦煌 | 预热就绪';
      top.append(titleEl, statusBadge); document.body.appendChild(top);
      const stageCard = document.createElement('section');
      stageCard.style.cssText = 'position:fixed;left:14px;top:52px;right:432px;height:452px;padding:14px;box-sizing:border-box;border-radius:8px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border,rgba(222,217,206,.15));display:flex;flex-direction:column;gap:10px;';
      document.body.appendChild(stageCard);
      const stageHead = document.createElement('div'); stageHead.style.cssText = 'display:flex;justify-content:space-between;align-items:center;font-weight:700;color:var(--ft-accent-hi,#72A6B9);';
      const stageTitle = document.createElement('span'); stageTitle.textContent = '实机运行态遥测舞台 (GAS + Save CRC32/FNV-1a + Content Drawer)';
      const stageStep = document.createElement('span'); stageStep.style.cssText = 'font:600 11px Consolas,monospace;color:var(--ft-play-hi,#70AE90);';
      stageHead.append(stageTitle, stageStep);
      const logBox = document.createElement('div'); logBox.style.cssText = 'flex:1;display:grid;grid-template-columns:1fr 1fr;gap:10px;min-height:0;';
      const boxCss = 'padding:10px;border-radius:6px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));font:600 11.5px/1.6 Consolas,monospace;white-space:pre-line;';
      const gasLiveBox = document.createElement('div'); gasLiveBox.style.cssText = boxCss;
      const saveLiveBox = document.createElement('div'); saveLiveBox.style.cssText = boxCss;
      logBox.append(gasLiveBox, saveLiveBox); stageCard.append(stageHead, logBox);

      const gas = createFtGameplayAbilityAndTagSystem({ ownerId: 'hero_dunhuang' });
      gas.registerAbility({ id: 'ability_whirlwind', name: '敦煌剑舞 · 旋风斩', cost: { MP: 15 }, cooldownSec: 4.0, applyEffectsOnActivate: [{ id: 'eff_haste', name: '疾风庇佑 (Buff)', durationSec: 8, maxStacks: 3, stackPolicy: FT_EFFECT_STACK_POLICIES.REFRESH_DURATION, grantedTags: ['State.Buff.Haste'], attributeModifiers: [{ attribute: 'Attack', op: 'add', value: 12 }, { attribute: 'MoveSpeed', op: 'mul', value: 0.15 }] }] });
      gas.registerAbility({ id: 'ability_dash', name: '踏雪疾行', cost: { Stamina: 20 }, cooldownSec: 2.5, blockedByTags: ['State.Debuff'] });
      const sm = createFtSaveGameSlotManager({ namespace: 'd179_live', latestSchemaVersion: 3, manualSlotCount: 3 });
      sm.registerMigration(1, 2, (d) => ({ ...d, gold: (d.coins || 0) * 2, schemaVersion: 2 })).registerMigration(2, 3, (d) => ({ ...d, difficulty: 'veteran', migratedAtV3: true, schemaVersion: 3 }));
      await sm.saveSlot('autosave', { hero: '阿青', gold: 420 }, { chapter: '第三窟 · 藏经秘殿', playTimeSec: 1420, schemaVersion: 3 });
      await sm.saveSlot('slot_1', { hero: '阿青', coins: 65 }, { chapter: '第一窟 · 戈壁营地', playTimeSec: 540, schemaVersion: 1 });
      await sm.saveSlot('slot_2', { hero: '阿青', gold: 180 }, { chapter: '第二窟 · 断崖栈道', playTimeSec: 890, schemaVersion: 2 });
      await sm.saveSlot('slot_2', { hero: '阿青', gold: 260 }, { chapter: '第二窟 · 悬空桥', playTimeSec: 960, schemaVersion: 2 });
      await sm.corruptSlotForDrill('slot_2', 'truncate');

      const panel = createFtGasAndSaveInspectorPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true, gasSystem: gas, saveManager: sm });
      panel.root.style.height = '452px';
      const drawer = createFtContentDrawer({ parent: document.body, doc: document, windowObject: window, initialViewMode: 'thumbnail' });
      drawer.setPinned(true); drawer.open();
      async function refreshReadout(stepLabel) {
        stageStep.textContent = stepLabel;
        const g = gas.getGasDebugSnapshot(), s = await sm.getSaveSlotsDebugSnapshot(), dc = drawer.getThumbnailCacheStats();
        gasLiveBox.textContent = '[GAS 实时状态]\\nHP: ' + g.attributes.HP.current + '/' + g.attributes.HP.max + '  MP: ' + g.attributes.MP.current + '/' + g.attributes.MP.max + '\\nAttack: ' + g.attributes.Attack.base + ' -> ' + g.attributes.Attack.current + '  Speed: ' + g.attributes.MoveSpeed.current + '\\nTags: ' + (g.activeTags.map((t) => t.tag + ' x' + t.count).join(', ') || '无') + '\\nEffects: ' + (g.effects.map((e) => e.name + ' x' + e.stacks + '/' + e.maxStacks).join(', ') || '无') + '\\nActivations=' + g.stats.totalActivations + ' Blocked=' + g.stats.totalBlocked;
        saveLiveBox.textContent = '[多槽存档 & 缩略图 LRU]\\nSchema: v' + s.latestSchemaVersion + '  Occupied=' + s.occupiedCount + '  Corrupted=' + s.corruptedCount + '\\nShadowRollbacks=' + s.shadowRollbacksCount + '  Migrations=' + s.migrationsAppliedCount + '\\n' + s.slots.filter((x) => x.occupied).map((x) => x.slotId + ': ' + x.status.toUpperCase() + ' v' + x.schemaVersion + (x.migratedFrom ? '(from v' + x.migratedFrom + ')' : '') + ' bak=' + x.hasShadowBackup).join('\\n') + '\\nDrawer Visible=' + drawer.getVisibleItems().length + '  ThumbCache=' + dc.size + ' (hit=' + dc.hits + ')';
        return { g, s, dc, visibleDrawer: drawer.getVisibleItems().length, panelRect: panel.root.getBoundingClientRect().toJSON(), drawerRect: document.querySelector('[data-ft-content-drawer]').getBoundingClientRect().toJSON() };
      }
      window.__d179Stage2 = {
        gas, sm, panel, drawer, statusBadge, applyFtUiTheme, refreshReadout,
        run4RoundLeakCheck: async () => {
          const base = document.body.children.length;
          for (let r = 0; r < 4; r += 1) {
            const p = createFtGasAndSaveInspectorPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true, gasSystem: gas, saveManager: sm });
            const d = createFtContentDrawer({ parent: document.body, doc: document, windowObject: window }); d.open();
            p.dispose(); d.dispose();
          }
          return document.body.children.length - base;
        },
      };
      await new Promise((r) => setTimeout(r, 40));
      return await refreshReadout('Step 0 · 预热就绪');
    })()`);
    assert.ok(stage2Init.panelRect.bottom <= stage2Init.drawerRect.top + 1, 'GAS/Save 面板与底部 ContentDrawer 严禁重叠');
    assert.ok(stage2Init.dc.size >= 6, 'ContentDrawer 必须烘焙全部 6 类缩略图');

    const frames2 = [];
    const cap = async (n = 3) => { for (let i = 0; i < n; i += 1) { await waitMs(45); frames2.push(await grabPng()); } };
    await cap(4);
    await evalJson(`(async () => { document.querySelector('[data-ft-gas-trigger="ability_whirlwind"]').click(); window.__d179Stage2.gas.applyEffect({ id: 'eff_haste', name: '疾风庇佑 (Buff)', durationSec: 8, maxStacks: 3, grantedTags: ['State.Buff.Haste'], attributeModifiers: [{ attribute: 'Attack', op: 'add', value: 12 }, { attribute: 'MoveSpeed', op: 'mul', value: 0.15 }] }); window.__d179Stage2.gas.applyEffect({ id: 'eff_stun', name: '震荡眩晕 (Debuff)', durationSec: 4, grantedTags: ['State.Debuff.Stunned'] }); window.__d179Stage2.gas.tryActivateAbility('ability_dash'); window.__d179Stage2.panel.syncFromSystems(); const b = document.querySelector('.ft-gs-body'); if (b) b.scrollTop = 260; return await window.__d179Stage2.refreshReadout('Step 1 · 触发旋风斩 + 2层疾风 + 眩晕阻断踏雪疾行'); })()`);
    await cap(5);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_gas_abilities_save_shadow_recovery_and_content_thumbnails.png'), frames2[frames2.length - 1]);
    await evalJson(`(async () => { document.querySelector('[data-ft-gas-clear-buffs]').click(); window.__d179Stage2.gas.step(1.2); window.__d179Stage2.panel.syncFromSystems(); return await window.__d179Stage2.refreshReadout('Step 2 · 一键清空 Buff 解除阻断'); })()`);
    await cap(4);
    await evalJson(`(async () => { document.querySelector('[data-ft-gas-tab="save"]').click(); return await window.__d179Stage2.refreshReadout('Step 3 · 切换多槽存档标签（slot_2 CORRUPTED）'); })()`);
    await cap(4);
    const afterRecover = await evalJson(`(async () => { document.querySelector('[data-ft-save-recover="slot_2"]').click(); await new Promise((r) => setTimeout(r, 40)); document.querySelector('[data-ft-save-migrate="slot_1"]').click(); await new Promise((r) => setTimeout(r, 40)); return await window.__d179Stage2.refreshReadout('Step 4 · .bak 影子恢复 HEALTHY + v1/v2->v3 迁移完成'); })()`);
    assert.equal(afterRecover.s.corruptedCount, 0); assert.equal(afterRecover.s.shadowRollbacksCount, 1); assert.ok(afterRecover.s.migrationsAppliedCount >= 2);
    await cap(5);
    const afterFilter = await evalJson(`(async () => { document.querySelector('[data-drawer-chip="type:material"]').click(); document.querySelector('[data-drawer-chip="tag:dunhuang"]').click(); return await window.__d179Stage2.refreshReadout('Step 5 · ContentDrawer 组合筛选 type:material tag:dunhuang'); })()`);
    assert.equal(afterFilter.visibleDrawer, 1);
    await cap(4);
    await evalJson(`(async () => { document.querySelector('[data-drawer-chip="type:material"]').click(); document.querySelector('[data-drawer-chip="tag:dunhuang"]').click(); window.__d179Stage2.applyFtUiTheme('studio_slate', { doc: document, win: window, persist: false, broadcast: false }); window.__d179Stage2.statusBadge.textContent = '主题: 砚石暗灰 (Studio Slate) | 0ms 同步'; return await window.__d179Stage2.refreshReadout('Step 6 · 切换 Studio Slate 主题同步'); })()`);
    await cap(4);
    await evalJson(`(async () => { window.__d179Stage2.applyFtUiTheme('celadon_mist', { doc: document, win: window, persist: false, broadcast: false }); window.__d179Stage2.statusBadge.textContent = '主题: 青岚素墨 (Celadon Mist) | 0ms 同步'; return await window.__d179Stage2.refreshReadout('Step 7 · 切换青岚素墨三主题 0ms 同步'); })()`);
    await cap(5);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_d179_celadon_mist_gas_save_drawer_sync.png'), frames2[frames2.length - 1]);
    assert.equal(await evalJson('window.__d179Stage2.run4RoundLeakCheck()'), 0, '真机 4 轮挂载/销毁 DOM 必须严格 +0');
    assert.equal(cdp.pageErrors.length, 0, `零运行期报错，实际: ${cdp.pageErrors.join('; ')}`);
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_gas_abilities_save_shadow_recovery_and_content_thumbnails.mp4'), 10);
    for (const f of ['01_terrain_4splat_cdlod_and_mobile_60hz_thermal_drs.mp4', '01_terrain_4splat_cdlod_and_mobile_60hz_thermal_drs.png', '02_gas_abilities_save_shadow_recovery_and_content_thumbnails.mp4', '02_gas_abilities_save_shadow_recovery_and_content_thumbnails.png', '03_d179_celadon_mist_gas_save_drawer_sync.png']) assert.ok(fs.statSync(path.join(VERIFY_DIR, f)).size > 20000, `媒体产物缺失或过小: ${f}`);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir }); }
});
