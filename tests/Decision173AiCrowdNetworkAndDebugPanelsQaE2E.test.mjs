// Decision173AiCrowdNetworkAndDebugPanelsQaE2E.test.mjs — 决策 #173 Wave 2 红军终验与双支 1440×810 H.264 MP4 实操录屏（<=360L）。
// 覆盖：1) ai/network 根导出(0静态引editor) + 全 editor/ 静态归零 + 4 轮 +0/+0 + --release 0 B 剥离；
//       2) 隔离无锁 Chromium 真机联调 T-041+T-042→T-043 双面板实录 2 支 MP4 + 3 高清图（起录前预热遥测零空占位）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SafeCdpClient, findIsolatedBrowserExe, findFreePort,
  waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer,
} from './_shared/FtTestCdpHelper.mjs';
import * as RootApi from '../index.js';
import { createFtAiWorkerBatchScheduler, createFtAudioPerceptionBridge, buildFtAiDebugSnapshot, validateFtAiDebugSnapshot } from '../ai/index.js';
import { createFtLoopbackNetPair, createFtClientPredictionReconciler, createFtLobbyMatchmaker } from '../network/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd173-verify');
function listJsFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, ent.name); if (ent.isDirectory()) listJsFiles(full, out); else if (/\.(js|mjs)$/.test(ent.name)) out.push(full); }
  return out;
}
function encodeFramesToMp4(frames, outMp4Path, fps = 6) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d173-mp4-'));
  try {
    for (let i = 0; i < frames.length; i += 1) fs.writeFileSync(path.join(tmpDir, `f_${String(i).padStart(4, '0')}.png`), frames[i]);
    execFileSync('ffmpeg', ['-y', '-framerate', String(fps), '-i', path.join(tmpDir, 'f_%04d.png'), '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart', outMp4Path], { stdio: 'pipe' });
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
}

test('D173-QA-01: 三域根导出(0静态引editor) + 全 editor/ 静态归零 + 4 轮 +0/+0 + --release 0 B 剥离', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.ok(!/from\s+['"]\.\/editor/i.test(indexSrc), 'FTEngine/index.js 严禁静态引入 editor/');
  for (const sym of [
    'FT_AI_CROWD_JOB_TYPE', 'createFtAiWorkerBatchScheduler', 'FT_AI_ALERT_LEVELS', 'FT_AUDIO_EVENT_PROFILES',
    'computePerceivedAudioStimulus', 'createFtAudioPerceptionBridge', 'FT_AI_DEBUG_SNAPSHOT_SCHEMA',
    'buildFtAiDebugSnapshot', 'validateFtAiDebugSnapshot',
    'FT_NET_TRANSPORT_MODES', 'FT_NET_CHANNEL_STATES', 'FT_NET_FRAME_TYPES', 'FT_NET_DEBUG_SNAPSHOT_SCHEMA',
    'encodeNetFrame', 'decodeNetFrame', 'createFtNetTransportChannel', 'createFtLoopbackNetPair', 'FtLoopbackNetPair',
    'defaultFtPredictionStep', 'createFtClientPredictionReconciler', 'createFtLagCompensationHistory',
    'FT_LOBBY_STATES', 'createFtLobbyMatchmaker',
  ]) assert.ok(sym in RootApi, `FTEngine/index.js 缺少根导出: ${sym}`);

  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  for (const sub of ['./ai/crowd-worker', './ai/audio-perception', './ai/debug-snapshot', './network/transport', './network/prediction', './network/lobby']) {
    assert.ok(pkg.exports[sub], `package.json exports 缺少 ${sub}`);
  }

  const legacyBlueRe = /#(?:090f1c|090e1a|111829|38bdf8|4b77f5|a78bfa|0f172a)\b/gi;
  let editorIh = 0, legacyBlue = 0, emptyCatch = 0;
  for (const file of listJsFiles(path.join(ENGINE_ROOT, 'editor'))) {
    const src = fs.readFileSync(file, 'utf8');
    if (/\.innerHTML\s*=/.test(src)) editorIh += 1;
    if (/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src)) emptyCatch += 1;
    if (!file.endsWith('FtUiTokens.js') && legacyBlueRe.test(src)) legacyBlue += 1;
  }
  assert.equal(editorIh, 0, '全 editor/ .innerHTML 必须归零');
  assert.equal(legacyBlue, 0, '全 editor/ (除 FtUiTokens) 旧深蓝硬编码必须归零');
  assert.equal(emptyCatch, 0, '全 editor/ 严禁空 catch');

  for (const domain of ['ai', 'network']) {
    for (const file of listJsFiles(path.join(ENGINE_ROOT, domain))) {
      assert.ok(!/from\s+['"][^'"]*editor\//i.test(fs.readFileSync(file, 'utf8')), `${domain}/ 严禁静态导入 editor/`);
    }
  }

  // 4 轮 AI + Network 核心运行期创建/销毁零泄漏
  for (let r = 0; r < 4; r += 1) {
    const crowd = createFtAiWorkerBatchScheduler({ capacity: 128 });
    crowd.spawnAgent({ x: 0, z: 0, goalX: 10, goalZ: 5 }); crowd.stepSync(1 / 60);
    const bridge = createFtAudioPerceptionBridge();
    bridge.registerListener({ id: 'g1', position: [6, 0, 0] });
    bridge.emitAudioEvent({ category: 'gunshot', position: [0, 0, 0], occlusionFactor: 0 });
    assert.equal(validateFtAiDebugSnapshot(buildFtAiDebugSnapshot({ crowdScheduler: crowd, audioBridge: bridge, frameIndex: r })).valid, true);
    const pair = createFtLoopbackNetPair({ latencyMs: 60, packetLossPct: 10, seed: 100 + r });
    pair.connectBoth();
    const rec = createFtClientPredictionReconciler(); rec.pushLocalInput({ moveX: 1, moveZ: 0 }, 1 / 60, 16);
    const lobby = createFtLobbyMatchmaker({ maxPlayers: 4, minPlayersToStart: 2 });
    lobby.createRoom({ roomId: `rm_${r}`, hostPlayerId: 'p1' });
    crowd.dispose(); bridge.dispose(); pair.dispose(); lobby.dispose();
  }

  // 跨仓 ReleaseBundleAuditor 实证 --release 0 B 物理剥离 editor/ 与 docs/ 且保留 ai/ 与 network/
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d173-rel-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    for (const d of ['FTEngine/docs/plan', 'FTEngine/editor', 'FTEngine/ai', 'FTEngine/network']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { createFtAiWorkerBatchScheduler } from './FTEngine/ai/FtAiWorkerBatchScheduler.js'; import { createFtLobbyMatchmaker } from './FTEngine/network/FtLobbyMatchmaker.js'; console.log(typeof createFtAiWorkerBatchScheduler, typeof createFtLobbyMatchmaker);\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/plan/ROADMAP.md'), path.join(src, 'FTEngine/docs/plan/ROADMAP.md'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtAiAndAnimDebugPanel.js'), path.join(src, 'FTEngine/editor/FtAiAndAnimDebugPanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtNetworkInspectorPanel.js'), path.join(src, 'FTEngine/editor/FtNetworkInspectorPanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'ai/FtAiWorkerBatchScheduler.js'), path.join(src, 'FTEngine/ai/FtAiWorkerBatchScheduler.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'network/FtLobbyMatchmaker.js'), path.join(src, 'FTEngine/network/FtLobbyMatchmaker.js'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd173-qa', productName: 'FTEngine D173', appIdentifier: 'com.feitu.d173qa', version: '0.22.0.0', semverVersion: '0.22.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/docs')), false);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/editor')), false);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/ai/FtAiWorkerBatchScheduler.js')), true);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/network/FtLobbyMatchmaker.js')), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

test('D173-QA-02: 隔离无锁 Chromium 真机联调 T-041+T-042→T-043 双面板实录 2 支 MP4 + 3 张高清图（4 轮 +0/+0）', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '未找到隔离 Chromium/Edge 浏览器');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d173-chrome-'));
  let srv = null, chrome = null, cdp = null;
  try {
    srv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples/dev-server.mjs'), '--port', String(srvPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
    await waitHttpOk(`http://127.0.0.1:${srvPort}/__ft_health`, 15000);
    chrome = spawn(browserExe, [
      `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`,
      '--no-first-run', '--no-default-browser-check', '--headless=new', '--window-size=1440,810',
      '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--disable-frame-rate-limit', '--disable-gpu-vsync', 'about:blank',
    ], { stdio: 'ignore' });
    cdp = new SafeCdpClient(await waitForCdpPageWsUrl(cdpPort, 20000));
    await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });

    const snapBuf = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const waitRaf = (n = 2) => cdp.eval(`new Promise((r)=>{let k=${n};const t=()=>(--k<=0?r(1):requestAnimationFrame(t));requestAnimationFrame(t);})`);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${srvPort}/examples/index.html` });
    await waitMs(400);

    // 真机同源加载 T-041 + T-042 + T-043 生产模块，并先做 4 轮双面板 +0/+0 验证与 8 帧首帧遥测预热
    const bootRes = await cdp.eval(`(async () => {
      const [aiMod, netMod, animMod, edMod, tokMod] = await Promise.all([
        import('/ai/index.js'), import('/network/index.js'), import('/animation/index.js'),
        import('/editor/index.js'), import('/editor/ui-core/FtUiTokens.js'),
      ]);
      document.body.replaceChildren();
      tokMod.injectFtUiTokens(document);
      tokMod.applyFtUiTheme('song_dunhuang', { doc: document, win: window, persist: false, broadcast: false });
      Object.assign(document.body.style, { margin: '0', padding: '0', overflow: 'hidden', background: 'var(--ft-bg-0)', color: 'var(--ft-text-1)', fontFamily: 'system-ui,"Microsoft YaHei",sans-serif' });

      const hd = document.createElement('div');
      Object.assign(hd.style, { height: '42px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 16px', background: 'var(--ft-bg-1)', borderBottom: '1px solid var(--ft-border)', fontSize: '13px', fontWeight: '600' });
      const pill = document.createElement('span');
      Object.assign(pill.style, { padding: '3px 10px', borderRadius: '99px', background: 'var(--ft-accent-bg)', color: 'var(--ft-accent-hi)', fontFamily: 'ui-monospace,Consolas,monospace', fontSize: '11.5px' });
      hd.append(Object.assign(document.createElement('span'), { textContent: 'FTEngine v0.22.0.0 · 决策 #173 真机联调台（1,000 AI 群集/穿墙听觉 × 120ms CSP 预测回滚联机）' }), pill);
      const canvas = Object.assign(document.createElement('canvas'), { width: 740, height: 736 });
      Object.assign(canvas.style, { position: 'fixed', left: '14px', top: '54px', width: '740px', height: '736px', borderRadius: '8px', border: '1px solid var(--ft-border)', background: 'var(--ft-bg-1)' });
      document.body.append(hd, canvas);

      const baseChildren = document.body.children.length;
      for (let r = 0; r < 4; r += 1) {
        const pA = edMod.createFtAiAndAnimDebugPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true });
        const pN = edMod.createFtNetworkInspectorPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true });
        pA.dispose(); pN.dispose();
      }
      const domLeakDelta = document.body.children.length - baseChildren;

      const aiPanel = edMod.createFtAiAndAnimDebugPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true });
      const netPanel = edMod.createFtNetworkInspectorPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true });
      Object.assign(aiPanel.root.style, { right: '12px', top: '54px', width: '334px' });
      Object.assign(netPanel.root.style, { right: '356px', top: '54px', width: '322px' });

      const crowd = aiMod.createFtAiWorkerBatchScheduler({ capacity: 1024, cellSizeMeters: 2.5, chunkSize: 128 });
      const audioBridge = aiMod.createFtAudioPerceptionBridge({ resolveOcclusion: (l, s) => ((l[0] < 0 && s[0] > 0) || (l[0] > 0 && s[0] < 0) ? 0.92 : 0) });
      for (let i = 0; i < 1000; i += 1) {
        const c = i % 32, rw = Math.floor(i / 32), x = (c - 15.5) * 1.9, z = (rw - 15.5) * 1.9;
        crowd.spawnAgent({ x, z, goalX: c < 16 ? x + 22 : x - 22, goalZ: rw < 16 ? z + 8 : z - 8, radius: 0.36, maxSpeed: 4.0 });
        if (i % 10 === 0) audioBridge.registerListener({ id: 'ag_' + i, position: [x, 1, z], hearingRangeMeters: 46 });
      }
      const tree2d = animMod.createFtBlendTree2D({ samples: [{ clip: 'Idle', x: 0, y: 0 }, { clip: 'Run_Fwd', x: 0, y: 1 }, { clip: 'Strafe_R', x: 1, y: 0.2 }, { clip: 'Sprint', x: 0, y: 1.8 }] });
      const upperMask = animMod.createFtAnimLayerMask({ boneNames: ['Hips', 'Spine', 'Chest', 'RightArm'], includePatterns: ['Spine', 'Chest', 'RightArm'] });
      const notifyTrack = animMod.createFtAnimNotifyTrack({ notifies: [{ name: 'Footstep_L', time: 0.18 }, { name: 'HitWindowBegin', time: 0.42 }, { name: 'Gunshot_VFX', time: 0.68 }, { name: 'Footstep_R', time: 0.86 }] });
      const netPair = netMod.createFtLoopbackNetPair({ latencyMs: 60, jitterMs: 14, packetLossPct: 10, seed: 9527 });
      netPair.connectBoth();
      const enc = new TextEncoder(), dec = new TextDecoder();
      let serverState = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0 }, serverAckSeq = 0;
      const clientRec = netMod.createFtClientPredictionReconciler({ initialState: serverState, simulateStep: netMod.defaultFtPredictionStep, reconcileThreshold: 0.05, visualSmoothingRate: 14.0 });
      const sentWindow = [], predTrail = [], authTrail = [], renderTrail = [], notifyLog = [];
      netPair.server.onMessage((payload) => {
        for (const cmd of JSON.parse(dec.decode(payload)).batch) { if (cmd.seq <= serverAckSeq) continue; const nxt = netMod.defaultFtPredictionStep(serverState, cmd.input, cmd.dt); if (nxt.x > 11.5) { nxt.x = 11.5; nxt.vx = 0; } serverState = nxt; serverAckSeq = cmd.seq; }
        netPair.server.send(enc.encode(JSON.stringify({ ackSeq: serverAckSeq, serverState })), { reliable: false });
      });
      netPair.client.onMessage((payload) => clientRec.reconcileServerState(JSON.parse(dec.decode(payload))));
      const lobby = netMod.createFtLobbyMatchmaker({ maxPlayers: 4, minPlayersToStart: 2, countdownSeconds: 1.0 });
      const hostCreate = lobby.createRoom({ roomId: 'ROOM_D173', hostPlayerId: 'P1_Host', displayName: '主机 P1' });
      for (const [id, name] of [['P2_Vanguard', '先锋 P2'], ['P3_Scout', '侦察 P3'], ['P4_Medic', '医疗 P4']]) lobby.joinRoom({ roomId: 'ROOM_D173', playerId: id, displayName: name });
      for (const id of ['P1_Host', 'P2_Vanguard', 'P3_Scout', 'P4_Medic']) lobby.setPlayerReady(id, true);
      lobby.tick(1.2, 1200);
      let frameTick = 0, viewMode = 'ai';
      for (const btn of netPanel.root.querySelectorAll('button')) btn.addEventListener('click', () => { const p = netPanel.getSimProfile(); if (p) netPair.setSimulationProfile({ latencyMs: p.latencyMs * 0.5, jitterMs: p.jitterMs * 0.5, packetLossPct: p.packetLossPct }); });

      function drawStage() {
        const ctx = canvas.getContext('2d'), th = tokMod.getActiveFtUiTheme(window, document), W = canvas.width, H = canvas.height;
        ctx.fillStyle = th.bg0; ctx.fillRect(0, 0, W, H);
        ctx.strokeStyle = th.border; ctx.lineWidth = 1;
        for (let g = 40; g < W; g += 40) { ctx.beginPath(); ctx.moveTo(g, 0); ctx.lineTo(g, H); ctx.stroke(); }
        for (let g = 40; g < H; g += 40) { ctx.beginPath(); ctx.moveTo(0, g); ctx.lineTo(W, g); ctx.stroke(); }
        if (viewMode === 'ai') {
          const cx = W * 0.5, cy = H * 0.52, sc = 9.8;
          ctx.fillStyle = th.bg3; ctx.fillRect(cx - 5, 58, 10, H - 96); ctx.strokeStyle = th.gold; ctx.strokeRect(cx - 5, 58, 10, H - 96);
          ctx.fillStyle = th.gold; ctx.font = '600 12px system-ui,"Microsoft YaHei"'; ctx.fillText('混凝土声学隔墙 (x=0 · 穿墙 -24dB)', cx - 102, 46);
          for (const p of audioBridge.getRecentAudioPulses(8)) {
            ctx.strokeStyle = p.category === 'gunshot' ? th.danger : th.gold; ctx.lineWidth = 2; ctx.beginPath();
            ctx.arc(cx + p.x * sc, cy + p.z * sc, Math.max(14, (p.radiusMeters * 0.55 + p.ageSec * 24) * 3.5), 0, Math.PI * 2); ctx.stroke();
          }
          const soa = crowd.getSoaBuffers();
          for (let i = 0; i < soa.highWaterMark; i += 1) {
            if (!soa.active[i]) continue;
            const st = audioBridge.getListenerState('ag_' + (Math.floor(i / 10) * 10))?.alertLevel || 'Unaware';
            ctx.fillStyle = st === 'Alerted' ? th.danger : (st === 'Suspicious' ? th.gold : th.play);
            ctx.fillRect(cx + soa.posX[i] * sc - 2, cy + soa.posZ[i] * sc - 2, 4, 4);
          }
          const d = audioBridge.getAlertDistribution();
          ctx.fillStyle = th.text1; ctx.font = '700 14px ui-monospace,Consolas,monospace';
          ctx.fillText('1,000 AGENTS ORCA CROWD · 平稳 ' + d.unaware + ' / 怀疑 ' + d.suspicious + ' / 警戒 ' + d.alerted, 18, 28);
        } else {
          const ox = 60, oy = 310, sx = 34, sy = 28, wx = ox + 11.5 * sx;
          ctx.fillStyle = th.danger; ctx.globalAlpha = 0.2; ctx.fillRect(wx, 90, 12, 340); ctx.globalAlpha = 1;
          ctx.strokeStyle = th.danger; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(wx, 90); ctx.lineTo(wx, 430); ctx.stroke();
          ctx.fillStyle = th.danger; ctx.font = '600 12px system-ui,"Microsoft YaHei"'; ctx.fillText('服务端权威护栏 (x=11.5m)', wx - 74, 80);
          for (const [pts, col, lbl, ly] of [[predTrail, th.accentHi, '客户端预测 Predicted', 58], [authTrail, th.gold, '权威服务端 Authoritative', 78], [renderTrail, th.play, '平滑视觉收敛 Smoothed', 98]]) {
            if (pts.length < 2) continue;
            ctx.strokeStyle = col; ctx.lineWidth = 2.6; ctx.beginPath();
            pts.forEach((p, idx) => { const px = ox + p.x * sx, py = oy + p.z * sy; if (idx === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); }); ctx.stroke();
            const last = pts[pts.length - 1];
            ctx.fillStyle = col; ctx.beginPath(); ctx.arc(ox + last.x * sx, oy + last.z * sy, 6, 0, Math.PI * 2); ctx.fill();
            ctx.font = '600 12px ui-monospace,Consolas,monospace'; ctx.fillText(lbl + ' (' + last.x.toFixed(2) + 'm)', 22, ly);
          }
          const rm = lobby.getRoomSnapshot();
          ctx.fillStyle = th.bg2; ctx.fillRect(22, 468, W - 44, 240); ctx.strokeStyle = th.border; ctx.strokeRect(22, 468, W - 44, 240);
          ctx.fillStyle = th.gold; ctx.font = '700 14px system-ui,"Microsoft YaHei"';
          ctx.fillText('房间大厅 ' + rm.roomId + ' · 状态: ' + rm.state + ' · 当前房主: ' + rm.hostPlayerId, 38, 498);
          rm.players.forEach((pl, idx) => {
            const py = 534 + idx * 40;
            ctx.fillStyle = pl.connected ? th.bg1 : th.bg0; ctx.fillRect(38, py - 20, W - 76, 30);
            ctx.fillStyle = pl.isHost ? th.gold : (pl.connected ? th.text1 : th.danger);
            ctx.font = '600 13px ui-monospace,Consolas,monospace';
            ctx.fillText((pl.isHost ? '[HOST] ' : '       ') + pl.playerId + ' · ' + pl.displayName + ' · ' + (pl.connected ? '在线' : '已掉线(令牌宽限中)'), 50, py);
          });
        }
      }

      function step({ emitSound = null, disconnectHost = false, reconnectHost = false, switchView = null } = {}) {
        frameTick += 1;
        if (switchView) viewMode = switchView;
        crowd.stepSync(1 / 60);
        const soa = crowd.getSoaBuffers();
        for (let i = 0; i < 1000; i += 10) audioBridge.updateListenerPosition('ag_' + i, [soa.posX[i], 1, soa.posZ[i]]);
        if (emitSound) audioBridge.emitAudioEvent(emitSound);
        audioBridge.stepDecay(0.05);
        const aiSnap = aiMod.buildFtAiDebugSnapshot({ crowdScheduler: crowd, audioBridge, frameIndex: frameTick, maxRadarSamples: 120 });
        const enriched = aiSnap.radarAgents.map((a) => ({ ...a, state: (audioBridge.getListenerState('ag_' + (Math.floor(a.id / 10) * 10))?.alertLevel || 'Unaware').toLowerCase() }));
        aiPanel.updateAiSnapshot({ ...aiSnap, radarAgents: enriched, agents: enriched });

        const prevPh = ((frameTick - 1) * 0.09) % 1, nextPh = (frameTick * 0.09) % 1;
        notifyTrack.evaluate(prevPh, nextPh, { looping: true, onNotify: (ev) => { notifyLog.unshift({ name: ev.name, kind: 'Trigger', timeSec: frameTick * 0.05 }); if (notifyLog.length > 8) notifyLog.length = 8; } });
        const bt = tree2d.evaluate(Math.sin(frameTick * 0.25) * 0.8, 0.75 + Math.cos(frameTick * 0.2) * 0.7, 0.05);
        const clips = [];
        for (let i = 0; i < bt.sampleCount; i += 1) if (bt.weights[i] > 0.01) clips.push({ name: bt.clips[i], weight: bt.weights[i] });
        aiPanel.updateAnimSnapshot({
          stateName: 'Locomotion', nextState: frameTick % 6 > 3 ? 'CombatAim' : '', transitionProgress: (frameTick % 6) / 6, syncPhase: bt.syncPhase,
          blendMode: '2D Freeform BlendTree', blendClips: clips,
          layerMasks: [{ name: 'UpperBody (' + upperMask.weights.filter((w) => w > 0).length + '骨)', mode: 'Override', weight: 0.85 }],
          recentNotifies: notifyLog,
        });

        for (let k = 0; k < 3; k += 1) {
          const pushed = clientRec.pushLocalInput({ moveX: 1.0, moveZ: Math.sin(frameTick * 0.18) * 0.35, speed: 6.5 }, 1 / 60, netPair.getClockMs());
          sentWindow.push({ seq: pushed.seq, dt: pushed.dt, input: pushed.input });
          if (sentWindow.length > 14) sentWindow.shift();
          netPair.client.send(enc.encode(JSON.stringify({ batch: sentWindow })), { reliable: false });
          if (k === 0) netPair.client.sendPing();
          netPair.stepMs(16); clientRec.stepVisualSmoothing(1 / 60);
        }
        if (disconnectHost) lobby.markPlayerDisconnected('P1_Host', 2500);
        if (reconnectHost) lobby.reconnectPlayer({ playerId: 'P1_Host', reconnectToken: hostCreate.reconnectToken, nowMs: 4000 });
        predTrail.push(clientRec.getState()); authTrail.push({ ...serverState }); renderTrail.push(clientRec.getRenderState());
        if (predTrail.length > 48) { predTrail.shift(); authTrail.shift(); renderTrail.shift(); }

        const rm = lobby.getRoomSnapshot();
        netPanel.updateNetSnapshot({ ...netPair.client.getNetTelemetrySnapshot(clientRec.getReconcilerStats()), lobbyState: rm.state + ' · ' + rm.hostPlayerId, peerCount: rm.connectedCount });
        pill.textContent = (viewMode === 'ai' ? 'AI 1000 ORCA + 穿墙听觉' : 'NET 120ms+10%Loss CSP') + ' · 主题: ' + document.documentElement.dataset.ftTheme;
        drawStage();
        return { ai: aiPanel.getState().aiSnapshot, net: netPanel.getState().snapshot, lobby: rm, rec: clientRec.getReconcilerStats() };
      }

      window.__D173_QA__ = {
        step, setAiTab: (t) => aiPanel.setTab(t),
        setTheme: (id) => { tokMod.applyFtUiTheme(id, { doc: document, win: window, persist: false, broadcast: false }); pill.textContent = (viewMode === 'ai' ? 'AI 1000 ORCA + 穿墙听觉' : 'NET 120ms+10%Loss CSP') + ' · 主题: ' + document.documentElement.dataset.ftTheme; drawStage(); },
        clickSim: (idx) => { netPanel.root.querySelectorAll('[data-ft-insp-field="netSimProfile"] button')[idx]?.click(); return netPanel.getSimProfile(); },
        getBarWidths: () => ({ alertW: aiPanel.root.querySelector('.ft-ai-seg-alert')?.style?.width || '', fillWs: Array.from(aiPanel.root.querySelectorAll('.ft-ai-bar-fill')).map((n) => n.style.width) }),
        getRects: () => ({ ai: aiPanel.root.getBoundingClientRect().toJSON(), net: netPanel.root.getBoundingClientRect().toJSON(), stage: canvas.getBoundingClientRect().toJSON() }),
      };
      for (let w = 0; w < 8; w += 1) step({});
      return { domLeakDelta, ready: true };
    })()`);
    assert.equal(bootRes.ready, true);
    assert.equal(bootRes.domLeakDelta, 0, `4 轮双面板挂载/销毁必须严格 +0/+0 DOM`);

    // ═══ 视频 #1: 1,000 AI 群集 ORCA 避障 + 穿墙枪声/脚步声警戒态切换 + FtAiAndAnimDebugPanel 雷达与 BlendTree ═══
    const f1 = [], p1 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f1.push(b); return b; };
    for (let i = 0; i < 6; i += 1) { await cdp.eval(`window.__D173_QA__.step({ switchView: 'ai' })`); await waitRaf(1); await p1(2); }
    await cdp.eval(`window.__D173_QA__.step({ emitSound: { sourceId: 'Rifle_East', category: 'gunshot', position: [12, 1, 0] } })`);
    await cdp.eval(`window.__D173_QA__.step({ emitSound: { sourceId: 'Step_North', category: 'footstep', position: [6, 1, -8] } })`);
    let cover1 = null, aiPeak = null;
    for (let i = 0; i < 8; i += 1) { aiPeak = await cdp.eval(`window.__D173_QA__.step({ switchView: 'ai' })`); await waitRaf(1); const fr = await p1(2); if (i === 3) cover1 = fr; }
    assert.equal(aiPeak.ai.agentCount, 1000);
    assert.ok(aiPeak.ai.alertness.alerted > 0 && aiPeak.ai.alertness.suspicious > 0, `穿墙枪声须同时产生 Alerted 与 Suspicious: ${JSON.stringify(aiPeak.ai.alertness)}`);
    assert.ok(aiPeak.ai.soundPulses.length >= 2);
    const aiBars = await cdp.eval(`window.__D173_QA__.getBarWidths()`);
    assert.ok(parseFloat(aiBars.alertW) > 1, `警戒态堆叠条 style.width 不得丢失: ${aiBars.alertW}`);
    await cdp.eval(`window.__D173_QA__.setAiTab('anim')`);
    for (let i = 0; i < 6; i += 1) { await cdp.eval(`window.__D173_QA__.step({ switchView: 'ai' })`); await waitRaf(1); await p1(2); }
    const animBars = await cdp.eval(`window.__D173_QA__.getBarWidths()`);
    assert.ok(animBars.fillWs.some((w) => parseFloat(w) > 0 && parseFloat(w) < 99), `BlendTree 权重条须按真实比例渲染: ${JSON.stringify(animBars.fillWs)}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_ai_1000_crowd_audio_perception.png'), cover1);
    encodeFramesToMp4(f1, path.join(VERIFY_DIR, '01_ai_1000_crowd_audio_perception_and_debug_panel.mp4'), 6);

    // ═══ 视频 #2: 120ms RTT + 10% 丢包 CSP 回滚收敛 + 房主迁移 + 3 档弱网按钮 + 3 主题 0ms 同步换肤 ═══
    const f2 = [], p2 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f2.push(b); return b; };
    await cdp.eval(`window.__D173_QA__.setAiTab('ai')`);
    let netMid = null, cover2 = null;
    for (let i = 0; i < 10; i += 1) {
      netMid = await cdp.eval(`window.__D173_QA__.step({ switchView: 'net', disconnectHost: ${i === 5}, reconnectHost: ${i === 8} })`);
      await waitRaf(1); const fr = await p2(2); if (i === 6) cover2 = fr;
    }
    assert.ok(netMid.rec.rollbackCount >= 1 && netMid.net.reconcileCount >= 1, `120ms+护栏必须触发真实 CSP 回滚: ${JSON.stringify(netMid.rec)}`);
    assert.ok(netMid.net.rttMs >= 80, `120ms RTT 曲线必须非零: ${netMid.net.rttMs}`);
    assert.equal(netMid.lobby.hostPlayerId, 'P2_Vanguard');

    const simPoor = await cdp.eval(`window.__D173_QA__.clickSim(2)`);
    assert.equal(simPoor.id, 'poor_150_5');
    for (let k = 0; k < 4; k += 1) { await cdp.eval(`window.__D173_QA__.step({ switchView: 'net' })`); await waitRaf(1); }
    await p2(2);
    await cdp.eval(`window.__D173_QA__.setTheme('studio_slate')`); await waitRaf(1); await p2(3);
    await cdp.eval(`window.__D173_QA__.setAiTab('anim'); window.__D173_QA__.setTheme('celadon_mist')`); await waitRaf(1);
    const cover3 = await p2(3);
    const simZero = await cdp.eval(`window.__D173_QA__.clickSim(0)`);
    assert.equal(simZero.id, 'none');
    await cdp.eval(`window.__D173_QA__.setTheme('song_dunhuang')`); await waitRaf(1); await p2(2);

    const rects = await cdp.eval(`window.__D173_QA__.getRects()`);
    assert.ok(rects.stage.right <= rects.net.left + 1 && rects.net.right <= rects.ai.left + 1, `三区布局重叠: ${JSON.stringify(rects)}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_net_csp_reconciliation_120ms_loss.png'), cover2);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_anim_blendtree_and_3themes_sync.png'), cover3);
    encodeFramesToMp4(f2, path.join(VERIFY_DIR, '02_net_csp_reconciliation_120ms_loss_and_inspector.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.pageErrors, ...cdp.httpErrors], []);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc: chrome, devServerProc: srv, userDataDir }); }
});
