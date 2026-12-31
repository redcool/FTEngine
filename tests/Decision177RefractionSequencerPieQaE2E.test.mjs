// Decision177RefractionSequencerPieQaE2E.test.mjs — 决策 #177 Wave 2 红军终验与双支 1440×810 MP4 录屏（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js'; import * as ftFoundation from '../foundation/index.js';
import * as ftPbrCore from '../foundation/pbr-core/index.js'; import * as ftWorld from '../world/index.js';
import { createFtSceneGraphWorld, FtDataComponent } from '../foundation/scene-graph/index.js';
import { createFtPlayInEditorSandbox, FT_PIE_MODES } from '../editor/FtPlayInEditorSandbox.js';
import { createFtTimelineSequencerPanel } from '../editor/FtTimelineSequencerPanel.js';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd177-verify');
function encodeFramesToMp4(frames, outMp4Path, fps = 15) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d177-mp4-'));
  try {
    for (let i = 0; i < frames.length; i += 1) fs.writeFileSync(path.join(dir, `f_${String(i).padStart(4, '0')}.png`), frames[i]);
    execFileSync('ffmpeg', ['-y', '-framerate', String(fps), '-i', path.join(dir, 'f_%04d.png'), '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart', outMp4Path], { stdio: 'pipe', timeout: 60000 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('D177-QA-01: 三域根导出(0开发期引) + editor静态归零 + Sequencer快照关键帧回归 + 4轮+0/+0 + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.ok(indexSrc.split(/\r?\n/).length <= 420, 'FTEngine/index.js 必须 <= 420L');
  assert.equal(/from\s+['"]\.\/(editor|build-deploy)(\/|['"])/.test(indexSrc), false);
  for (const sym of [
    'FT_TRANSLUCENCY_PRESETS', 'computeRefractionScreenUvCpu', 'evalTranslucencyWboitCpu', 'WGSL_FT_TRANSLUCENCY_REFRACTION_WBOIT',
    'FT_TEXTURE_PRIORITY', 'createFtTextureMipmapBudgeter', 'createFtSequenceAsset', 'createFtSequencerPlayer', 'evaluateFtSequenceAtTime',
  ]) assert.ok(ftRoot[sym] !== undefined, `index.js 缺少导出 ${sym}`);
  assert.equal(ftPbrCore.computeRefractionScreenUvCpu, ftRoot.computeRefractionScreenUvCpu);
  assert.equal(ftFoundation.streaming.createFtTextureMipmapBudgeter, ftRoot.createFtTextureMipmapBudgeter);
  assert.equal(ftWorld.createFtSequencerPlayer, ftRoot.createFtSequencerPlayer);

  const walkJs = (d, o = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walkJs(f, o); else if (e.name.endsWith('.js')) o.push(f); } return o; };
  let ih = 0, ec = 0, blue = 0;
  for (const fp of walkJs(path.join(ENGINE_ROOT, 'editor'))) {
    const s = fs.readFileSync(fp, 'utf8');
    if (/\.innerHTML\s*=/.test(s)) ih += 1;
    if (/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(s)) ec += 1;
    if (path.basename(fp) !== 'FtUiTokens.js' && /#38bdf8|#0f172a|#1e293b|#6366f1|#0f1219/i.test(s)) blue += 1;
  }
  assert.equal(ih, 0, 'editor/ 0 innerHTML'); assert.equal(ec, 0, 'editor/ 0 空 catch'); assert.equal(blue, 0, 'editor/ 0 旧深蓝');

  // 透明折射深度防前景穿帮 + 64×4K 128MB Mipmap 预算护栏 + Sequencer 关键帧快照回归 + PIE 4 轮 +0/+0
  const fgRef = ftRoot.computeRefractionScreenUvCpu({ screenUv: [0.5, 0.5], viewNormal: [0.4, 0.2, 0.9], surfaceLinearDepth: 6, backgroundLinearDepth: 3 });
  assert.equal(fgRef.foregroundBlocked, true); assert.deepEqual(fgRef.refractedOffset, [0, 0]);
  const bgRef = ftRoot.computeRefractionScreenUvCpu({ screenUv: [0.5, 0.5], viewNormal: [0.4, 0.2, 0.9], surfaceLinearDepth: 6, backgroundLinearDepth: 15 });
  assert.equal(bgRef.foregroundBlocked, false); assert.notDeepEqual(bgRef.uvR, bgRef.uvB);

  for (let round = 0; round < 4; round += 1) {
    const pool = ftRoot.createFtTextureMipmapBudgeter({ budgetMB: 128, protectHeroMip0: true });
    for (let i = 0; i < 64; i += 1) pool.registerTexture({ id: `tex_${i}`, width: 4096, height: 4096, bytesPerPixel: 1, priority: i < 3 ? 3 : (i < 24 ? 2 : 1), distanceMeters: i < 3 ? 4 : 18 + i * 2.5, screenAreaPixels: i < 3 ? 420000 : 120000, visible: true });
    const st = pool.evaluateBudget();
    assert.ok(st.residentBytes <= st.budgetBytes, `128MB 预算绝不可超限，实得 ${st.residentMB}MB`); assert.equal(st.heroAtMip0Count, 3);
    pool.dispose(); assert.equal(pool.getStreamingPoolStats().textureCount, 0);
    const seq = ftRoot.createFtSequenceAsset({ id: `seq_r${round}`, durationSec: 10, frameRate: 30, loop: true, tracks: [
      { id: 'cam', type: 'camera', clips: [{ id: 'c1', startSec: 0, endSec: 5, payload: { cameraId: 'Wide', fov: 55 } }, { id: 'c2', startSec: 4.5, endSec: 10, blendInSec: 0.5, payload: { cameraId: 'Close', fov: 36 } }] },
      { id: 'prop', type: 'property', targetId: 'Sun', propertyPath: 'intensity', keyframes: [{ id: 'k0', timeSec: 0, value: 0.8, interpolation: 'smoothstep' }, { id: 'k1', timeSec: 5, value: 2.6, interpolation: 'hermite' }, { id: 'k2', timeSec: 10, value: 1.0 }] },
      { id: 'evt', type: 'event', events: [{ id: 'e1', timeSec: 2, endSec: 6, kind: 'subtitle', name: 'Sub1', payload: { text: 'Enter Canyon' } }] },
    ] });
    const player = ftRoot.createFtSequencerPlayer(seq);
    assert.equal(player.getSequencerDebugSnapshot().tracks.find((t) => t.id === 'prop').keyframes.length, 3, '快照必须暴露 Property 关键帧');
    const a = player.seek(6.2).state; player.seek(1.5); assert.deepEqual(a, player.seek(6.2).state, '来回 Scrubbing 必须幂等');
    player.dispose();
    const world = createFtSceneGraphWorld({ worldName: `PieR${round}` });
    const hero = world.createGameObject({ name: 'Hero', position: [1, 0, 2] });
    hero.addComponent(new FtDataComponent({ componentType: 'Stats', props: { hp: 100 } }));
    const crate = world.createGameObject({ name: 'Crate', position: [-3, 0, 0] });
    let lightPos = [4, 6, 2];
    const pie = createFtPlayInEditorSandbox({ world, captureExtraState: () => ({ lightPos }), restoreExtraState: (s) => { lightPos = s.lightPos; } });
    assert.equal(pie.play().mode, FT_PIE_MODES.PLAYING);
    crate.destroy(); world.createGameObject({ name: 'TempDebris' }); hero.getComponent('Stats').props.hp = 12; lightPos = [-9, 1, -4];
    pie.stepFrame(); assert.equal(pie.getMode(), FT_PIE_MODES.PAUSED);
    assert.equal(pie.stop().ok, true); assert.equal(world.listAllGameObjects().length, 2);
    assert.equal(world.findByName('Hero').getComponent('Stats').props.hp, 100); assert.deepEqual(lightPos, [4, 6, 2]);
    pie.dispose();
  }

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d177-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/foundation/pbr-core', 'FTEngine/foundation/streaming', 'FTEngine/world/sequencer', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { FT_REFRACTION_STORAGE_BUFFER_COUNT } from './FTEngine/foundation/pbr-core/FtTranslucencyRefractionWgsl.js'; console.log(FT_REFRACTION_STORAGE_BUFFER_COUNT);\n");
    for (const f of ['foundation/pbr-core/FtTranslucencyRefractionWgsl.js', 'foundation/streaming/FtTextureMipmapBudgeter.js', 'world/sequencer/FtSequencerPlayer.js', 'editor/FtPlayInEditorSandbox.js', 'editor/FtTimelineSequencerPanel.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'manual.md'), '# doc\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd177-rel', productName: 'D177', appIdentifier: 'com.feitu.d177', version: '0.26.0.0', semverVersion: '0.26.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine/foundation/streaming/FtTextureMipmapBudgeter.js')), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D177-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 高清留档图（PIE沙箱/折射/Mipmap & 5轨Timeline）', { timeout: 120000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d177-e2e-'));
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
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    const evalJson = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r?.result?.value;
    };
    const nav = async (url) => { await cdp.send('Page.navigate', { url }); await waitMs(450); };

    // ─── 视频 #1：PIE 破坏性运行与 100% 无损回滚 + 透明折射防前景穿帮 + 64×4K 128MB Mipmap 预算 ───
    await nav(`${baseUrl}/examples/index.html`);
    const pieInit = await evalJson(`(async () => {
      const sg = await import('/foundation/scene-graph/index.js'), pbr = await import('/foundation/pbr-core/index.js');
      const strm = await import('/foundation/streaming/index.js'), pieMod = await import('/editor/FtPlayInEditorSandbox.js');
      document.documentElement.style.cssText = 'margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#111214;';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:#111214;font-family:"Segoe UI",sans-serif;';
      while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
      const c = document.createElement('canvas'); c.width = 1440; c.height = 810; c.style.cssText = 'display:block;width:1440px;height:810px;'; document.body.appendChild(c);
      const ctx = c.getContext('2d');
      const world = sg.createFtSceneGraphWorld({ worldName: 'PieShowcaseWorld' });
      const hero = world.createGameObject({ name: 'Hero_Statue', position: [-180, 0, 0] });
      hero.addComponent(new sg.FtDataComponent({ componentType: 'Health', props: { hp: 100, shield: 50 } }));
      const prism = world.createGameObject({ name: 'Glass_Prism', position: [30, 0, 0] });
      prism.addComponent(new sg.FtDataComponent({ componentType: 'Material', props: { preset: 'glass', ior: 1.52 } }));
      const crate = world.createGameObject({ name: 'Crate_Prop', position: [240, 0, 0] });
      crate.addComponent(new sg.FtDataComponent({ componentType: 'Rigid', props: { intact: true } }));
      let extra = { lightX: 280, lightY: 165, lightColor: '#E8C47A', fgBlocker: false, budgetMB: 256 };
      const pie = pieMod.createFtPlayInEditorSandbox({ world, captureExtraState: () => ({ ...extra }), restoreExtraState: (s) => { extra = { ...s }; } });
      const pool = strm.createFtTextureMipmapBudgeter({ budgetMB: 256, protectHeroMip0: true });
      for (let i = 0; i < 64; i += 1) pool.registerTexture({ id: 'T' + i, width: 4096, height: 4096, bytesPerPixel: 1, priority: i < 3 ? 3 : (i < 24 ? 2 : 1), distanceMeters: i < 3 ? 4 : 16 + i * 2.2, screenAreaPixels: i < 3 ? 480000 : 140000, visible: true });
      pool.evaluateBudget();
      let stepLabel = 'EDITING Baseline: 3 Entities Intact | Light Warm Gold | Mipmap Pool 256MB';

      window.__d177PieStep = (act, lbl) => {
        if (lbl) stepLabel = lbl;
        if (act === 'play') pie.play();
        else if (act === 'tick') pie.tick(1 / 30);
        else if (act === 'destroy_crate') { const cr = world.findByName('Crate_Prop'); if (cr) cr.destroy(); }
        else if (act === 'drag_light') { extra.lightX = 680; extra.lightY = 230; extra.lightColor = '#D95B52'; }
        else if (act === 'spawn_debris') { world.createGameObject({ name: 'Debris_1', position: [190, 65, 0] }); world.createGameObject({ name: 'Debris_2', position: [290, -45, 0] }); }
        else if (act === 'mutate_hero') { const h = world.findByName('Hero_Statue'); if (h) { h.transform.setLocalPosition(-40, -35, 0); h.getComponent('Health').props.hp = 15; } extra.fgBlocker = true; extra.budgetMB = 128; }
        else if (act === 'step_pause') pie.stepFrame(1 / 30);
        else if (act === 'stop') pie.stop();
        pool.setBudgetMB(extra.budgetMB);
        const mSt = pool.evaluateBudget();
        const ref = pbr.computeRefractionScreenUvCpu({ screenUv: [0.5, 0.5], viewNormal: [0.42, 0.18, 0.88], surfaceLinearDepth: 6.0, backgroundLinearDepth: extra.fgBlocker ? 3.2 : 14.0, ior: 1.52, dispersion: 0.045 });
        const pSt = pie.getState(), ents = world.listAllGameObjects().filter((g) => !g.isDestroyed);

        ctx.fillStyle = '#111214'; ctx.fillRect(0, 0, 1440, 810);
        ctx.fillStyle = '#17191C'; ctx.fillRect(0, 0, 1440, 48);
        const modeCol = pSt.isPlaying ? '#5A9478' : (pSt.isPaused ? '#C49B5C' : '#72A6B9');
        ctx.fillStyle = modeCol; ctx.fillRect(16, 11, 108, 26);
        ctx.fillStyle = '#111214'; ctx.font = '700 13px Consolas,monospace'; ctx.fillText(pSt.mode.toUpperCase(), 34, 29);
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 14.5px "Segoe UI",sans-serif';
        ctx.fillText('FTEngine v0.26.0.0 · PIE Sandbox & Refraction/Mipmap · ' + stepLabel, 138, 29);

        // 主视口场景舞台
        ctx.fillStyle = '#15181D'; ctx.strokeStyle = modeCol; ctx.lineWidth = 2;
        ctx.fillRect(20, 66, 940, 720); ctx.strokeRect(20, 66, 940, 720);
        const lg = ctx.createRadialGradient(extra.lightX, extra.lightY, 12, extra.lightX, extra.lightY, 260);
        lg.addColorStop(0, extra.lightColor + '66'); lg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = lg; ctx.fillRect(22, 68, 936, 716);
        ctx.fillStyle = extra.lightColor; ctx.beginPath(); ctx.arc(extra.lightX, extra.lightY, 18, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#DED9CE'; ctx.font = '12px Consolas,monospace'; ctx.fillText('KeyLight (' + extra.lightX + ',' + extra.lightY + ')', extra.lightX - 52, extra.lightY - 26);

        // 绘制场景实体与透明折射棱镜
        for (const go of ents) {
          const lp = go.transform.localPosition; const cx = 490 + lp[0], cy = 430 + lp[1];
          if (go.name === 'Hero_Statue') {
            const hp = go.getComponent('Health')?.props?.hp ?? 0;
            ctx.fillStyle = hp > 50 ? '#5A8FA3' : '#B65B52'; ctx.fillRect(cx - 46, cy - 64, 92, 128);
            ctx.strokeStyle = '#DED9CE'; ctx.strokeRect(cx - 46, cy - 64, 92, 128);
            ctx.fillStyle = '#DED9CE'; ctx.fillText('Hero_Statue HP=' + hp, cx - 54, cy + 84);
          } else if (go.name === 'Glass_Prism') {
            // 透明折射 + RGB 色散 + 前景防穿帮示意
            const dx = ref.refractedOffset[0] * 420;
            ctx.fillStyle = 'rgba(220,90,82,0.55)'; ctx.fillRect(cx - 56 + dx * 0.85, cy - 42, 112, 84);
            ctx.fillStyle = 'rgba(90,180,140,0.55)'; ctx.fillRect(cx - 56 + dx, cy - 42, 112, 84);
            ctx.fillStyle = 'rgba(114,166,185,0.62)'; ctx.fillRect(cx - 56 + dx * 1.15, cy - 42, 112, 84);
            ctx.strokeStyle = '#A6D7E8'; ctx.lineWidth = 2; ctx.strokeRect(cx - 60, cy - 56, 120, 112);
            if (extra.fgBlocker) { ctx.fillStyle = 'rgba(196,155,92,0.88)'; ctx.fillRect(cx - 24, cy - 28, 48, 56); ctx.fillStyle = '#111214'; ctx.fillText('FG', cx - 8, cy + 4); }
            ctx.fillStyle = '#A6D7E8'; ctx.fillText('Glass_Prism fgGuard=' + (ref.foregroundBlocked ? 'BLOCKED(0px)' : 'REFRACT'), cx - 86, cy + 78);
          } else if (go.name === 'Crate_Prop') {
            ctx.fillStyle = '#8C6E48'; ctx.fillRect(cx - 44, cy - 44, 88, 88); ctx.strokeStyle = '#C49B5C'; ctx.strokeRect(cx - 44, cy - 44, 88, 88);
            ctx.fillStyle = '#DED9CE'; ctx.fillText('Crate_Prop (Intact)', cx - 58, cy + 64);
          } else {
            ctx.fillStyle = '#B65B52'; ctx.beginPath(); ctx.arc(cx, cy, 22, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#DED9CE'; ctx.fillText(go.name, cx - 28, cy + 38);
          }
        }

        // 右侧 PIE + Refraction + 64×4K Mipmap 预算遥测面板
        ctx.fillStyle = '#17191C'; ctx.strokeStyle = 'rgba(90,143,163,0.45)'; ctx.lineWidth = 1;
        ctx.fillRect(980, 66, 440, 720); ctx.strokeRect(980, 66, 440, 720);
        const h0 = pool.getTextureState('T0'), w10 = pool.getTextureState('T10'), p40 = pool.getTextureState('T40');
        [
          ['[1] Play-In-Editor (PIE) Transaction Sandbox', '#72A6B9'],
          ['Mode: ' + pSt.mode.toUpperCase() + ' | Session: #' + pSt.sessionCount + ' | Step: ' + pSt.stepCount, modeCol],
          ['Live Entities: ' + ents.length + ' (' + ents.map((e) => e.name).join(', ') + ')', '#DED9CE'],
          ['Snapshot Locked: ' + pSt.hasActiveSnapshot + ' | Rollbacks: ' + (pSt.lastRollbackReport ? 'RESTORED ' + pSt.lastRollbackReport.restoredTotalEntities : '0'), '#9A968D'],
          ['[2] Translucency Refraction & WBOIT (0 StorageBuf)', '#72A6B9'],
          ['IOR=1.52 | FG Depth Guard: ' + (ref.foregroundBlocked ? 'ACTIVE (0 Ghosting)' : 'PASS (RGB Dispersed)'), '#5A9478'],
          ['UV_R=' + ref.uvR[0].toFixed(4) + '  UV_B=' + ref.uvB[0].toFixed(4), '#DED9CE'],
          ['[3] 64x4K Texture Mipmap Hard Budget (0 OOM)', '#72A6B9'],
          ['Budget: ' + mSt.budgetMB + ' MB | Resident: ' + mSt.residentMB + ' MB (' + mSt.utilizationPct + '%)', mSt.residentBytes <= mSt.budgetBytes ? '#5A9478' : '#B65B52'],
          ['Hero Protected: ' + mSt.heroAtMip0Count + '/' + mSt.heroTotalCount + ' at Mip 0 | Demoted: ' + mSt.mipDemotedCount, '#C49B5C'],
          ['Sample Mips -> Hero(T0):Mip' + h0.currentMipLevel + ' World(T10):Mip' + w10.currentMipLevel + ' Prop(T40):Mip' + p40.currentMipLevel, '#DED9CE'],
        ].forEach(([txt, col], i) => { ctx.fillStyle = col; ctx.font = (txt.startsWith('[') ? '600 ' : '') + '12px Consolas,monospace'; ctx.fillText(txt, 996, 98 + i * 28); });
        // 64 张 4K 纹理 Mip 等级热图（8×8 格子）
        ctx.fillStyle = '#72A6B9'; ctx.font = '600 12px Consolas,monospace'; ctx.fillText('[4] 64x4K Pool Mip Heatmap (Green=Mip0, Gold=Mip1-2, Cyan=Mip3+)', 996, 430);
        for (let i = 0; i < 64; i += 1) {
          const ts = pool.getTextureState('T' + i), gx = 996 + (i % 8) * 51, gy = 448 + Math.floor(i / 8) * 38;
          ctx.fillStyle = ts.currentMipLevel === 0 ? 'rgba(90,148,120,0.82)' : (ts.currentMipLevel <= 2 ? 'rgba(196,155,92,0.75)' : 'rgba(90,143,163,0.45)');
          ctx.fillRect(gx, gy, 44, 30);
          ctx.fillStyle = '#111214'; ctx.font = '700 11px Consolas,monospace'; ctx.fillText((i < 3 ? 'H' : 'M') + ts.currentMipLevel, gx + 10, gy + 19);
        }
        return { mode: pSt.mode, entityCount: ents.length, heroHp: world.findByName('Hero_Statue')?.getComponent('Health')?.props?.hp, crateExists: Boolean(world.findByName('Crate_Prop')), residentMB: mSt.residentMB, budgetMB: mSt.budgetMB, heroMip0: mSt.heroAtMip0Count, fgBlocked: ref.foregroundBlocked };
      };
      return window.__d177PieStep(null);
    })()`);
    assert.equal(pieInit.entityCount, 3); assert.equal(pieInit.heroMip0, 3);

    const frames1 = [];
    const piePlan = {
      5: ['play', 'Step 2/5: Click PLAY -> Atomic Snapshot Captured, Enter Live PIE'],
      10: ['destroy_crate', 'Step 3/5: Destructive Play -> Delete Crate_Prop'],
      14: ['drag_light', 'Step 3/5: Destructive Play -> Drag KeyLight + Tint Crimson'],
      17: ['spawn_debris', 'Step 3/5: Destructive Play -> Spawn 2 Runtime Debris Entities'],
      20: ['mutate_hero', 'Step 4/5: Mutate Hero HP=15 + FG Guard ON + Squeeze Mipmap -> 128MB'],
      25: ['step_pause', 'Step 4/5: Pause & Single-Frame Step in PIE'],
      29: ['stop', 'Step 5/5: Click STOP -> 100% Instant Lossless Restore to Baseline!'],
    };
    for (let f = 0; f < 36; f += 1) {
      const plan = piePlan[f];
      const st = await evalJson(`window.__d177PieStep(${JSON.stringify(plan ? plan[0] : (f > 5 && f < 25 ? 'tick' : null))}, ${JSON.stringify(plan ? plan[1] : null)})`);
      if (f === 20) { assert.equal(st.heroHp, 15); assert.equal(st.crateExists, false); assert.equal(st.fgBlocked, true); assert.ok(st.residentMB <= 128 && st.heroMip0 === 3); }
      if (f === 29) { assert.equal(st.mode, 'editing'); assert.equal(st.entityCount, 3); assert.equal(st.heroHp, 100); assert.equal(st.crateExists, true); }
      const png = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
      frames1.push(png);
      if (f === 21) fs.writeFileSync(path.join(VERIFY_DIR, '01_pie_sandbox_destructive_play_and_lossless_stop.png'), png);
    }
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_pie_sandbox_destructive_play_and_lossless_stop.mp4'), 15);

    // ─── 视频 #2：底部宋韵敦煌 Timeline 5 轨面板播放 + 朱砂播放头正反 Scrubbing + 3 主题 0ms 换肤 ───
    await nav(`${baseUrl}/examples/index.html`);
    const tlInit = await evalJson(`(async () => {
      const seqMod = await import('/world/sequencer/index.js'), tok = await import('/editor/ui-core/FtUiTokens.js'), tlMod = await import('/editor/FtTimelineSequencerPanel.js');
      tok.injectFtUiTokens(document); tok.applyFtUiTheme('song_dunhuang', document);
      document.documentElement.style.cssText = 'margin:0;padding:0;width:100%;height:100%;overflow:hidden;';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-family:"Segoe UI",sans-serif;';
      while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
      const c = document.createElement('canvas'); c.width = 1440; c.height = 532; c.style.cssText = 'position:fixed;top:0;left:0;width:1440px;height:532px;z-index:1;'; document.body.appendChild(c);
      const ctx = c.getContext('2d');
      const seq = seqMod.createFtSequenceAsset({
        id: 'canyon_intro', name: 'Canyon Intro', durationSec: 12, frameRate: 30, loop: true,
        tracks: [
          { id: 'cam', type: 'camera', name: 'Camera', clips: [{ id: 'cam_wide', name: 'Cam_Wide 58°', startSec: 0, endSec: 5.5, payload: { cameraId: 'Cam_Wide', fov: 58, position: [0, 3, 12] } }, { id: 'cam_hero', name: 'Cam_Hero 36°', startSec: 5.0, endSec: 12, blendInSec: 0.5, payload: { cameraId: 'Cam_Hero', fov: 36, position: [2, 1.8, 4.5] } }] },
          { id: 'anim', type: 'animation', name: 'Animation', clips: [{ id: 'walk', name: 'Hero_Stride', startSec: 0.5, endSec: 6.0, payload: { clipName: 'Hero_Stride' } }, { id: 'salute', name: 'Sword_Draw', startSec: 6.0, endSec: 11.2, payload: { clipName: 'Sword_Draw' } }] },
          { id: 'aud', type: 'audio', name: 'Audio', clips: [{ id: 'bgm', name: 'Dunhuang_Bgm', startSec: 0, endSec: 11.5, payload: { cueId: 'Dunhuang_Bgm', volume: 0.85 } }, { id: 'sfx', name: 'Blade_Ring', startSec: 6.2, endSec: 8.8, payload: { cueId: 'Blade_Ring', volume: 1.0 } }] },
          { id: 'prop', type: 'property', name: 'Property', targetId: 'SunLight', propertyPath: 'intensity', keyframes: [{ id: 'k0', timeSec: 0, value: 0.4, interpolation: 'smoothstep' }, { id: 'k1', timeSec: 3.5, value: 2.2, interpolation: 'hermite' }, { id: 'k2', timeSec: 7.5, value: 3.4, interpolation: 'smoothstep' }, { id: 'k3', timeSec: 11.5, value: 1.0 }] },
          { id: 'evt', type: 'event', name: 'Event', events: [{ id: 'sub1', timeSec: 1.0, endSec: 4.8, kind: 'subtitle', name: '序幕：大漠孤烟直', payload: { text: '序幕：大漠孤烟直，星渊遗迹现' } }, { id: 'sub2', timeSec: 6.2, endSec: 10.6, kind: 'subtitle', name: '高潮：双刃出鞘', payload: { text: '高潮：双刃出鞘，主光拉满 3.4x' } }] },
        ],
      });
      const player = seqMod.createFtSequencerPlayer(seq);
      const panel = tlMod.createFtTimelineSequencerPanel({ container: document.body, doc: document, windowObject: window, sequencerPlayer: player, initiallyOpen: true });
      let activeTheme = 'song_dunhuang', banner = 'Step 1/4: 5-Track Timeline Playback (1x -> 2x) with Real Diamond Keyframes';
      window.__d177DrawTl = (lbl) => {
        if (lbl) banner = lbl;
        const st = player.getEvaluatedState(), cs = getComputedStyle(document.documentElement);
        const bg0 = cs.getPropertyValue('--ft-bg-0').trim() || '#111214', bg1 = cs.getPropertyValue('--ft-bg-1').trim() || '#17191C';
        const acc = cs.getPropertyValue('--ft-accent-hi').trim() || '#72A6B9', gold = cs.getPropertyValue('--ft-gold').trim() || '#C49B5C', txt = cs.getPropertyValue('--ft-text-1').trim() || '#DED9CE';
        const sun = Number(st.properties['SunLight.intensity'] ?? 1.0), fov = st.camera?.fov ?? 55;
        ctx.fillStyle = bg0; ctx.fillRect(0, 0, 1440, 532);
        const sky = ctx.createLinearGradient(0, 44, 0, 470);
        sky.addColorStop(0, bg1); sky.addColorStop(1, 'rgba(' + Math.round(45 + sun * 38) + ',' + Math.round(38 + sun * 26) + ',' + Math.round(30 + sun * 12) + ',0.95)');
        ctx.fillStyle = sky; ctx.fillRect(24, 58, 920, 456); ctx.strokeStyle = acc; ctx.lineWidth = 1.5; ctx.strokeRect(24, 58, 920, 456);
        const camScale = 58 / Math.max(24, fov);
        ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(180 + sun * 120, 160 - sun * 18, 24 + sun * 7, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#2B3138'; ctx.fillRect(484 - 45 * camScale, 340 - 95 * camScale, 90 * camScale, 115 * camScale);
        ctx.strokeStyle = acc; ctx.strokeRect(484 - 45 * camScale, 340 - 95 * camScale, 90 * camScale, 115 * camScale);
        const subEv = st.activeRangeEvents[0];
        if (subEv) {
          ctx.fillStyle = 'rgba(17,18,20,0.84)'; ctx.fillRect(150, 444, 668, 46); ctx.strokeStyle = gold; ctx.strokeRect(150, 444, 668, 46);
          ctx.fillStyle = '#DED9CE'; ctx.font = '600 16px "Microsoft YaHei",sans-serif'; ctx.fillText(subEv.payload?.text || subEv.name, 260, 473);
        }
        ctx.fillStyle = bg1; ctx.fillRect(0, 0, 1440, 44); ctx.fillStyle = txt; ctx.font = '600 14.5px "Segoe UI",sans-serif';
        ctx.fillText('FTEditor 3.0 · 5-Track Sequencer & Timeline (' + activeTheme + ') · ' + banner, 18, 28);
        ctx.fillStyle = bg1; ctx.strokeStyle = 'rgba(90,143,163,0.45)'; ctx.fillRect(964, 58, 456, 456); ctx.strokeRect(964, 58, 456, 456);
        const kfsCount = document.querySelectorAll('[data-ft-tl-keyframe]').length;
        [
          ['[1] Camera Track', (st.camera?.cameraId || 'NONE') + ' | FOV ' + fov.toFixed(1) + '°'],
          ['[2] Animation Track', st.animations.map((a) => a.clipName + ' (' + a.localTimeSec.toFixed(2) + 's)').join(', ') || 'Idle'],
          ['[3] Audio Track', st.audio.map((a) => a.cueId + ' v=' + a.volume.toFixed(2)).join(', ') || 'Silent'],
          ['[4] Property Track', 'SunLight.intensity = ' + sun.toFixed(3) + 'x'],
          ['[5] Event Subtitle', subEv ? subEv.name : '(No Active Subtitle)'],
          ['[6] Timeline UI State', 'Time ' + player.getCurrentTimeSec().toFixed(2) + 's / 12.00s | Diamonds: ' + kfsCount],
        ].forEach(([h, v], i) => { ctx.fillStyle = acc; ctx.font = '600 12.5px Consolas,monospace'; ctx.fillText(h, 982, 92 + i * 68); ctx.fillStyle = txt; ctx.font = '13px Consolas,monospace'; ctx.fillText(v, 982, 116 + i * 68); });
        return { t: player.getCurrentTimeSec(), cam: st.camera?.cameraId, sun, kfsCount, sub: subEv?.name || null };
      };
      window.__d177TlAct = (cmd, arg) => {
        if (cmd === 'play') { document.querySelector('[data-ft-tl-play-toggle="1"]')?.click(); }
        else if (cmd === 'rate2') { document.querySelector('[data-ft-tl-rate="2"]')?.click(); }
        else if (cmd === 'tick') { player.update(1 / 4); panel.setCurrentTime(player.getCurrentTimeSec(), { emitSeek: false }); }
        else if (cmd === 'scrub') { const r = document.querySelector('[data-ft-tl-ruler="1"]').getBoundingClientRect(); panel.scrubClientX(r.left + r.width * arg, true); }
        else if (cmd === 'step') { document.querySelector('[data-ft-tl-step="1"]')?.click(); }
        else if (cmd === 'mute_aud') { document.querySelector('[data-ft-tl-mute="audio"]')?.click(); }
        else if (cmd === 'theme') { activeTheme = arg; tok.applyFtUiTheme(arg, document); }
        return window.__d177DrawTl();
      };
      window.__d177TlDispose4 = () => { panel.dispose(); const b = document.body.children.length; for (let r = 0; r < 4; r += 1) { const p = tlMod.createFtTimelineSequencerPanel({ container: document.body, doc: document, windowObject: window, sequencerPlayer: player, initiallyOpen: true }); p.dispose(); } return document.body.children.length - b; };
      player.seek(1.5); panel.setCurrentTime(1.5, { emitSeek: false });
      return window.__d177DrawTl();
    })()`);
    assert.ok(tlInit.kfsCount >= 6, `Timeline 必须渲染 Property 4 菱形 + Event 2 菱形，实得 ${tlInit.kfsCount}`);

    const frames2 = []; let scrubFwd = null, scrubAgain = null;
    for (let f = 0; f < 36; f += 1) {
      if (f === 2) await evalJson(`window.__d177DrawTl('Step 1/4: Playing 5 Tracks Live (1x)'); window.__d177TlAct('play')`);
      else if (f === 6) await evalJson(`window.__d177DrawTl('Step 1/4: Speed Up to 2x Playback Rate'); window.__d177TlAct('rate2')`);
      else if (f > 2 && f < 11) await evalJson(`window.__d177TlAct('tick')`);
      else if (f === 12) scrubFwd = await evalJson(`window.__d177DrawTl('Step 2/4: Scrub Forward Playhead -> 8.4s (Cam_Hero + Climax Subtitle)'); window.__d177TlAct('scrub', 0.70)`);
      else if (f === 16) await evalJson(`window.__d177DrawTl('Step 2/4: Scrub Backward Playhead -> 2.4s (Cam_Wide + Intro Subtitle)'); window.__d177TlAct('scrub', 0.20)`);
      else if (f === 20) scrubAgain = await evalJson(`window.__d177DrawTl('Step 2/4: Scrub Back to 8.4s -> 100% Idempotent Reconstruction'); window.__d177TlAct('scrub', 0.70)`);
      else if (f === 24) await evalJson(`window.__d177DrawTl('Step 3/4: Mute Audio Track & Single-Frame Step'); window.__d177TlAct('mute_aud'); window.__d177TlAct('step')`);
      else if (f === 28) await evalJson(`window.__d177DrawTl('Step 4/4: 0ms Live Theme Switch -> studio_slate'); window.__d177TlAct('theme', 'studio_slate')`);
      else if (f === 32) await evalJson(`window.__d177DrawTl('Step 4/4: 0ms Live Theme Switch -> celadon_mist'); window.__d177TlAct('theme', 'celadon_mist')`);
      const png = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
      frames2.push(png);
      if (f === 13) fs.writeFileSync(path.join(VERIFY_DIR, '02_timeline_sequencer_5track_scrubbing_and_3themes.png'), png);
      if (f === 33) fs.writeFileSync(path.join(VERIFY_DIR, '03_timeline_sequencer_celadon_mist_theme.png'), png);
    }
    assert.deepEqual(scrubFwd, scrubAgain, '正反 Scrubbing 同一时刻 5 轨实机状态必须完全幂等');
    assert.equal(await evalJson('window.__d177TlDispose4()'), 0, 'Timeline 实机 4 轮挂载/销毁 DOM 净增必须 +0');
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_timeline_sequencer_5track_scrubbing_and_3themes.mp4'), 15);
    assert.equal(cdp.consoleErrors.length, 0, `零控制台报错: ${cdp.consoleErrors.join('; ')}`);
    assert.equal(cdp.pageErrors.length, 0, `零页面报错: ${cdp.pageErrors.join('; ')}`);
    assert.equal(cdp.httpErrors.length, 0, `零 HTTP 错误: ${cdp.httpErrors.join('; ')}`);
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir });
  }
});
