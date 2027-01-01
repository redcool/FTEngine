// Decision184UeRoomServerAndV033ConvergenceQaE2E.test.mjs — 决策 #184 Wave 2 UE房间服状态同步 + audit:three<=14锁定 + 7域合流桥双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftNet from '../network/index.js';
import * as ftParity from '../rendering/parity/index.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd184-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 10) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d184-mp4-'));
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

test('D184-QA-01: 根导出 + audit:three锁定<=14/394 + 真Node WS双客户端重连 + 全仓0商标/0旧深蓝 + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420 && !/from\s+['"]\.\/(editor|build-deploy|mcp)(\/|['"])/.test(indexSrc));
  for (const sub of ['./network/delta-codec', './network/replication-graph', './network/rpc-router', './network/node-ws-server', './network/room-server', './backend-adapter/scene-rt-helpers', './rendering/parity/water-particle-bridge']) {
    assert.ok(pkg.exports[sub], `package.json 缺少 ${sub}`);
  }
  for (const sym of [
    'FT_NET_ROLES', 'createFtNetReplicationGraph', 'FT_NET_RPC_TYPES', 'createFtNetRpcRouter',
    'createFtNodeWebSocketServer', 'FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA', 'createFtAuthoritativeRoomServer',
    'encodeReplicationDeltaBinary', 'decodeReplicationDeltaBinary', 'makeBackendRgbaArrayTexture', 'createFtWaterAndParticleBridgeExt',
  ]) assert.ok(ftRoot[sym] !== undefined, `index.js 缺少 ${sym}`);
  assert.equal(ftRoot.createFtAuthoritativeRoomServer, ftNet.createFtAuthoritativeRoomServer);
  assert.equal(ftRoot.createFtWaterAndParticleBridgeExt, ftParity.createFtWaterAndParticleBridgeExt);

  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true, `audit:three 必须 PASS: ${JSON.stringify(audit.regressions)}`);
  const rem = Object.keys(audit.scan.files);
  assert.ok(rem.length <= 14 && audit.scan.totalGlobalRefs <= 394, `基线须锁定 <=14/394，实得 ${rem.length}/${audit.scan.totalGlobalRefs}`);
  assert.equal(rem.some((f) => f.startsWith('rendering/') || f.startsWith('foundation/')), false);

  // 真 Node.js WebSocket 双客户端加入 + 16B 输入同步 + 断线宽限令牌 1 帧重连
  const wsRoom = ftRoot.createFtAuthoritativeRoomServer({ roomId: 'qa_ws_d184', tickRateHz: 20 });
  const wsInfo = await wsRoom.startWebSocketServer({ port: 0, startLoop: false });
  const openWs = (url) => new Promise((res, rej) => { const w = new WebSocket(url); w.binaryType = 'arraybuffer'; w.onopen = () => res(w); w.onerror = rej; });
  const nextText = (w) => new Promise((res) => { const h = (ev) => { if (typeof ev.data === 'string') { w.removeEventListener('message', h); res(JSON.parse(ev.data)); } }; w.addEventListener('message', h); });
  const wsA = await openWs(wsInfo.url), wsB = await openWs(wsInfo.url);
  try {
    const pA = nextText(wsA), pB = nextText(wsB);
    wsA.send(JSON.stringify({ type: 'join', clientId: 'ws_p1', spawnPos: [0, 0, 0] }));
    wsB.send(JSON.stringify({ type: 'join', clientId: 'ws_p2', spawnPos: [5, 0, 0] }));
    const ackA = await pA, ackB = await pB;
    assert.ok(ackA.ok && ackB.ok && ackB.reconnectToken);
    wsA.send(ftRoot.encodeInputCommand16B({ seq: 1, moveX: 1, moveZ: 0 }));
    await waitMs(40); wsRoom.stepTick();
    wsB.close(); await waitMs(40);
    const wsB2 = await openWs(wsInfo.url);
    const pB2 = nextText(wsB2);
    wsB2.send(JSON.stringify({ type: 'join', clientId: 'ws_p2', reconnectToken: ackB.reconnectToken }));
    const ackB2 = await pB2;
    assert.equal(ackB2.ok, true); assert.equal(ackB2.reconnected, true);
    wsB2.close();
  } finally { wsA.close(); wsB.close(); await wsRoom.dispose(); }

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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d184-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/network', 'FTEngine/rendering/parity', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { createFtAuthoritativeRoomServer } from './FTEngine/network/FtAuthoritativeRoomServer.js'; console.log(typeof createFtAuthoritativeRoomServer);\n");
    for (const f of ['network/FtAuthoritativeRoomServer.js', 'network/FtNetReplicationGraph.js', 'network/FtNetRpcRouter.js', 'rendering/parity/FtWaterAndParticleBridgeExt.js', 'editor/FtNetworkInspectorPanel.js', 'editor/FtNetRoomReplicationView.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'manual.md'), '# FTEngine v0.33\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd184-rel', productName: 'D184', appIdentifier: 'com.feitu.d184', version: '0.33.0.0', semverVersion: '0.33.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of ['network/FtAuthoritativeRoomServer.js', 'rendering/parity/FtWaterAndParticleBridgeExt.js']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D184-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 高清留档图（UE房间服同步 & v0.33 7域合流桥+三主题）', { timeout: 150000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d184-e2e-'));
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
    const evalJson = async (expr) => { const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result?.value; };
    const grabPng = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const waitReady = async (expr, label) => { for (let i = 0; i < 60; i += 1) { if (await evalJson(expr)) return; await waitMs(150); } throw new Error(`超时: ${label}`); };

    // ─── 视频 1：UE 房间服状态同步（Delta >=60% + NetCull + RPC 鉴权/限流 + 1 帧重连）+ FtNetworkInspectorPanel ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitReady('document.readyState === "complete"', 'd184-net-stage');
    const netInit = await evalJson(`(async () => {
      const { createFtAuthoritativeRoomServer, FT_NET_RPC_TYPES, encodeInputCommand16B } = await import('/index.js');
      const { createFtNetworkInspectorPanel } = await import('/editor/FtNetworkInspectorPanel.js');
      const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js');
      document.body.replaceChildren();
      document.documentElement.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-family:system-ui,"Microsoft YaHei",sans-serif;';
      applyFtUiTheme('song_dunhuang', { doc: document, win: window, persist: false, broadcast: false });

      const hdr = document.createElement('header');
      hdr.style.cssText = 'position:fixed;left:0;top:0;right:0;height:42px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.16));font:600 12.5px system-ui;z-index:410;';
      const hdrL = document.createElement('div'); hdrL.textContent = 'FTEngine v0.33 · UE 权威房间服 (Delta 省流 / NetCull 空间剔除 / 类型化 RPC / 1 帧重连)';
      const hdrR = document.createElement('div'); hdrR.style.cssText = 'font:600 11px Consolas,monospace;color:var(--ft-play-hi,#70AE90);';
      hdr.append(hdrL, hdrR); document.body.appendChild(hdr);
      const cvs = document.createElement('canvas'); cvs.width = 1044; cvs.height = 734;
      cvs.style.cssText = 'position:fixed;left:16px;top:52px;width:1044px;height:734px;border-radius:8px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-1,#17191C);';
      document.body.appendChild(cvs); const ctx = cvs.getContext('2d');

      const room = createFtAuthoritativeRoomServer({ roomId: 'ROOM_V033_QA', tickRateHz: 20, defaultNetCullDistance: 45 });
      room.rpcRouter.registerRpc('ServerFire', { type: FT_NET_RPC_TYPES.SERVER, reliable: true, maxCallsPerSecond: 10, burst: 2, handler: ({ actor }) => { actor.props.ammo = Math.max(0, (actor.props.ammo || 30) - 1); } });
      room.rpcRouter.registerRpc('MulticastExplosion', { type: FT_NET_RPC_TYPES.NET_MULTICAST, reliable: false });
      const j1 = room.joinClient({ clientId: 'p1_alpha', displayName: 'Alpha(AUTO)', spawnPos: [0, 0, 0] });
      const j2 = room.joinClient({ clientId: 'p2_bravo', displayName: 'Bravo(SIM)', spawnPos: [14, 0, -6] });
      const guardNear = room.spawnActor({ name: 'Sentry_Near', props: { pos: [-16, 0, 8] } });
      const patrolFar = room.spawnActor({ name: 'Patrol_Far', props: { pos: [58, 0, -10] } });
      const bossFar = room.spawnActor({ name: 'Outpost_Far', props: { pos: [-62, 0, 18] } });
      const panel = createFtNetworkInspectorPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true, title: 'UE 房间服与网络诊断' });
      panel.root.style.right = '14px'; panel.root.style.width = '352px';

      let inputSeq = 1, simStep = 0, bannerText = '';
      const drawNet = (caption, { movePatrolIn = false } = {}) => {
        simStep += 1;
        room.submitInputCommand('p1_alpha', encodeInputCommand16B({ seq: inputSeq++, moveX: Math.cos(simStep * 0.16) * 0.7, moveZ: Math.sin(simStep * 0.16) * 0.5 }));
        if (movePatrolIn) {
          const cur = room.replicationGraph.getActor(patrolFar.netId);
          room.replicationGraph.updateActorProps(patrolFar.netId, { pos: [Math.max(22, cur.x - 6), 0, -4] }, room.getServerTick() + 1);
        }
        const tickRes = room.stepTick(null, { autoAck: (simStep % 20) !== 0 }); // 5% 丢包模拟
        const snap = room.getRoomServerSnapshot();
        const rttMs = 96 + Math.sin(simStep * 0.5) * 14;
        panel.updateNetSnapshot({ ...snap, rttMs, jitterMs: 12, packetLossPct: 5.0, txKbps: 2.8, rxKbps: Number(snap.budgetUsedKbps.toFixed(1)), reconcileCount: Math.floor(simStep / 6), pendingInputCount: 2, lastAckSeq: inputSeq - 1 });
        hdrR.textContent = 'Tick=#' + snap.tick + ' | Delta省流=' + snap.deltaSavingsPct.toFixed(1) + '% | Cull=' + snap.culledActors + '/' + snap.totalActors + ' | RTT=' + rttMs.toFixed(0) + 'ms 5%Loss';

        const cs = getComputedStyle(document.documentElement), bg0 = cs.getPropertyValue('--ft-bg-0').trim() || '#111214', txt1 = cs.getPropertyValue('--ft-text-1').trim() || '#DED9CE';
        const acc = cs.getPropertyValue('--ft-accent-hi').trim() || '#72A6B9', gold = cs.getPropertyValue('--ft-gold').trim() || '#C49B5C', play = cs.getPropertyValue('--ft-play-hi').trim() || '#70AE90';
        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, 1044, 734); ctx.clip();
        ctx.fillStyle = bg0; ctx.fillRect(0, 0, 1044, 734);
        const sx = (x) => 522 + x * 6.8, sy = (z) => 380 + z * 6.8;
        ctx.strokeStyle = 'rgba(130,150,165,.12)'; ctx.lineWidth = 1;
        for (let gx = -60; gx <= 60; gx += 20) { ctx.beginPath(); ctx.moveTo(sx(gx), 56); ctx.lineTo(sx(gx), 690); ctx.stroke(); }
        for (let gz = -40; gz <= 40; gz += 20) { ctx.beginPath(); ctx.moveTo(42, sy(gz)); ctx.lineTo(1002, sy(gz)); ctx.stroke(); }
        const p1 = room.replicationGraph.getActor(j1.actorNetId);
        // NetCullDistance 45m 相关性圆环
        ctx.strokeStyle = acc; ctx.lineWidth = 2; ctx.setLineDash([8, 6]);
        ctx.beginPath(); ctx.arc(sx(p1.x), sy(p1.z), 45 * 6.8, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = acc; ctx.font = '600 11px Consolas,monospace'; ctx.fillText('NetCullDistance = 45m (Alpha 相关性圈)', sx(p1.x) - 125, sy(p1.z) - 45 * 6.8 + 18);
        for (const a of snap.actors) {
          const ax = sx(a.x), ay = sy(a.z);
          ctx.fillStyle = a.culled ? '#6D6A63' : (a.ownerClientId === 'p1_alpha' ? gold : (a.ownerClientId ? acc : play));
          ctx.beginPath(); ctx.arc(ax, ay, a.ownerClientId ? 11 : 8.5, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = a.culled ? '#9A968D' : txt1; ctx.font = '600 11px Consolas,monospace';
          ctx.fillText(a.name + (a.culled ? ' [CULLED]' : ' [' + (a.remoteRole === 'AutonomousProxy' ? 'AUTO' : 'SIM') + ']'), ax + 14, ay + 4);
        }
        ctx.fillStyle = txt1; ctx.font = '600 12.6px Consolas,monospace';
        ctx.fillText(caption + '  |  Delta=' + snap.deltaSavingsPct.toFixed(1) + '%  RPC(OK=' + snap.rpc.acceptedCalls + ' DENIED=' + snap.rpc.rejectedCount + ' LIMIT=' + snap.rpc.throttledCount + ')', 22, 30);
        if (bannerText) { ctx.fillStyle = gold; ctx.fillText(bannerText, 22, 706); }
        ctx.restore();
        return { snap, tickRes };
      };
      window.__d184Net = { room, panel, j1, j2, guardNear, patrolFar, bossFar, drawNet, setBanner: (t) => { bannerText = t; }, applyFtUiTheme };
      for (let i = 0; i < 14; i += 1) drawNet('预热 · 建立全量基线后切入 Delta 省流');
      return room.getRoomServerSnapshot();
    })()`);
    assert.ok(netInit.totalActors >= 5 && netInit.deltaSavingsPct >= 60, `Delta 省流须 >=60%，实得 ${netInit.deltaSavingsPct}`);

    const frames1 = [];
    const cap1 = async (caption, n = 5, opts = {}) => { let last = null; for (let i = 0; i < n; i += 1) { last = await evalJson(`window.__d184Net.drawNet(${JSON.stringify(caption)}, ${JSON.stringify(opts)})`); await waitMs(35); frames1.push(await grabPng()); } return last; };
    await cap1('阶段 1 · 100ms+5% 弱网 Delta 省流 >=60% 与 NetCull 空间剔除', 6);
    // 触发合法 Server RPC + 越权 DENIED + 防刷屏 LIMIT + NetMulticast，并切至 UE 复制视图
    const rpcRes = await evalJson(`(() => {
      const { room, j1, j2, setBanner } = window.__d184Net;
      const ok1 = room.rpcRouter.invokeServerRpc({ rpcName: 'ServerFire', actorNetId: j1.actorNetId, senderClientId: 'p1_alpha', nowMs: 1000 });
      const denied = room.rpcRouter.invokeServerRpc({ rpcName: 'ServerFire', actorNetId: j1.actorNetId, senderClientId: 'p2_bravo', nowMs: 1010 });
      room.rpcRouter.invokeServerRpc({ rpcName: 'ServerFire', actorNetId: j1.actorNetId, senderClientId: 'p1_alpha', nowMs: 1020 });
      const limited = room.rpcRouter.invokeServerRpc({ rpcName: 'ServerFire', actorNetId: j1.actorNetId, senderClientId: 'p1_alpha', nowMs: 1030 });
      room.rpcRouter.invokeMulticastRpc({ rpcName: 'MulticastExplosion', actorNetId: j1.actorNetId, nowMs: 1040 });
      document.querySelector('[data-seg-value="replication"]').click();
      setBanner('RPC 实证: 合法 ServerFire=OK | 越权 p2→p1=DENIED | 连发防刷屏=LIMIT | Multicast=AOI');
      return { ok1: ok1.ok, denied: denied.reason, limited: limited.reason };
    })()`);
    assert.equal(rpcRes.ok1, true); assert.equal(rpcRes.denied, 'unauthorized_not_owner'); assert.equal(rpcRes.limited, 'rate_limited');
    await cap1('阶段 2 · 类型化 RPC 鉴权 (DENIED / LIMIT) + Patrol_Far 进圈补全量', 6, { movePatrolIn: true });
    fs.writeFileSync(path.join(VERIFY_DIR, '01_ue_room_server_ws_delta_netcull_rpc_and_reconnect.png'), frames1[frames1.length - 1]);

    // 断线宽限令牌 1 帧全量重连 + 角色筛选切换（同时断言真实驼峰 AutonomousProxy/SimulatedProxy 归一正确）
    const recRes = await evalJson(`(() => {
      const { room, panel, j2, setBanner } = window.__d184Net;
      const rc = panel.getRoomServerSnapshot().roleCounts;
      room.disconnectClient('p2_bravo', 2000);
      window.__d184Net.drawNet('阶段 3 · Bravo 断线进入宽限保留期');
      document.querySelector('[data-net-role-filter="AUTONOMOUS_PROXY"]')?.click();
      const autoRows = document.querySelectorAll('[data-net-actor-id]').length;
      const rej = room.joinClient({ clientId: 'p2_bravo', reconnectToken: j2.reconnectToken, nowMs: 5000 });
      setBanner('断线 3 秒令牌重连: reconnected=' + rej.reconnected + ' · 1 帧全量恢复 Actor#' + rej.actorNetId);
      return { reconnected: rej.reconnected, full: Boolean(rej.fullSnapshotPacket), rc, autoRows };
    })()`);
    assert.equal(recRes.reconnected, true); assert.equal(recRes.full, true);
    assert.ok(recRes.rc.AUTONOMOUS_PROXY >= 2 && recRes.rc.SIMULATED_PROXY >= 3 && recRes.autoRows >= 2, `真实房间服驼峰角色须正确归一并可筛选: ${JSON.stringify(recRes)}`);
    await cap1('阶段 3 · 断线令牌 1 帧全量重连 + 面板 AUTO/ALL 角色筛选', 6);
    await evalJson(`document.querySelector('[data-net-role-filter="ALL"]')?.click(); document.querySelector('[data-seg-value="all"]')?.click();`);
    await cap1('阶段 4 · 切回总览视图（RTT 曲线 + UE 复制同屏）', 4);
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_ue_room_server_ws_delta_netcull_rpc_and_reconnect.mp4'), 10);

    // ─── 视频 2：v0.33 七域合流渲染桥 (FTWater 2.2 双开关 + 粒子物理双端热切 + 0 裸 THREE) + 3 主题 0ms 同步 + 4 轮 +0/+0 ───
    const bInit = await evalJson(`(async () => {
      await window.__d184Net.room.dispose();
      const { createFtEnvironmentAndFxRenderBridge, FT_PARTICLE_STEPPER_BACKENDS, FT_WATER_BODY_PRESETS } = await import('/index.js');
      const { panel, applyFtUiTheme } = window.__d184Net;
      const hdrL = document.querySelector('header div');
      const hdrR = document.querySelector('header div:last-child');
      hdrL.textContent = 'FTEngine v0.33 · 七域合流桥 (FTWater 2.2 × 双端粒子物理) + rendering/foundation 0 裸 THREE';
      const ctx = document.querySelector('canvas').getContext('2d');
      const mockDev = { createBuffer: () => ({ destroy() {} }), createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }), createBindGroup: () => ({}), queue: { writeBuffer() {} } };
      const enc = { beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }) };
      const bridge = createFtEnvironmentAndFxRenderBridge({
        backend: 'webgpu', gpuDevice: mockDev, foliageOptions: { initialCount: 1024 }, vfxOptions: { capacity: 512 },
        waterOptions: { waterLevelY: 1.0, flowStrength: 0.7 }, particlePhysicsOptions: { capacity: 256, maxConstraints: 1024 },
      });
      const { water22, particlePhysics } = bridge.getSubsystems();
      bridge.registerFloatingBody({ id: 'buoy_v033', kind: FT_WATER_BODY_PRESETS.BUOY, position: [-2.0, 1.4, 0] });
      bridge.registerFloatingBody({ id: 'boat_v033', kind: FT_WATER_BODY_PRESETS.BOAT, position: [1.8, 1.4, 0] });
      particlePhysics.addRigidBoxCluster({ center: [-0.8, 2.3, 0], buoyant: true });
      particlePhysics.addSoftBodyCluster({ center: [0.8, 2.5, 0], buoyant: true });
      bridge.injectWaterImpulse(0, 0, 1.25, 1.8, { emitSplash: true });

      let steadyBg = 0, stepNo = 0;
      const drawBridge = (caption) => {
        const snap = bridge.stepFrame({ dtSec: 1 / 60, frameMs: 10.6, cameraPos: [0, 6, 12], foliageBindGroupLayout: {}, commandEncoder: enc });
        if (stepNo > 0) steadyBg += snap.bindGroupCreatesThisFrame;
        stepNo += 1;
        const w = snap.domains.water22, pp = snap.domains.particlePhysics;
        hdrR.textContent = 'audit:three=14/394 (0 rendering/foundation) | SB=' + snap.storageBuffers.total + '/8 | SteadyBG=' + steadyBg + ' | PP=' + pp.activeBackend;
        const cs = getComputedStyle(document.documentElement), bg0 = cs.getPropertyValue('--ft-bg-0').trim() || '#111214', txt1 = cs.getPropertyValue('--ft-text-1').trim() || '#DED9CE';
        const acc = cs.getPropertyValue('--ft-accent-hi').trim() || '#72A6B9', gold = cs.getPropertyValue('--ft-gold').trim() || '#C49B5C', play = cs.getPropertyValue('--ft-play-hi').trim() || '#70AE90';
        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, 1044, 734); ctx.clip();
        ctx.fillStyle = bg0; ctx.fillRect(0, 0, 1044, 734);
        const sx = (x) => 522 + x * 136, sy = (y) => 610 - y * 130;
        ctx.fillStyle = 'rgba(42,138,168,.25)'; ctx.fillRect(42, sy(1.05), 960, 680 - sy(1.05));
        ctx.strokeStyle = acc; ctx.lineWidth = 2; ctx.beginPath();
        for (let x = -3.4; x <= 3.4; x += 0.14) { const wy = 1.05 + Math.sin(x * 1.5 + stepNo * 0.2) * 0.1; if (x < -3.3) ctx.moveTo(sx(x), sy(wy)); else ctx.lineTo(sx(x), sy(wy)); }
        ctx.stroke();
        // 渲染漂浮刚体与粒子物理形态
        for (const fb of water22.listFloatingBodies()) {
          ctx.fillStyle = fb.kind === 'buoy' ? '#D97757' : gold;
          ctx.fillRect(sx(fb.position[0]) - 22, sy(fb.position[1]) - 14, 44, 28);
          ctx.fillStyle = txt1; ctx.font = '600 10.5px Consolas,monospace'; ctx.fillText(fb.id, sx(fb.position[0]) - 28, sy(fb.position[1]) - 20);
        }
        const pos = particlePhysics.getSoaBuffers().posInvMass, meta = particlePhysics.getSoaBuffers().metaPhase;
        for (let i = 0; i < pp.particleCount; i += 1) {
          const fl = meta[i * 4]; ctx.fillStyle = (fl & 4) ? '#D97757' : ((fl & 8) ? play : acc);
          ctx.beginPath(); ctx.arc(sx(pos[i * 4]), sy(pos[i * 4 + 1]), 6, 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = txt1; ctx.font = '600 12.6px Consolas,monospace';
        ctx.fillText(caption + '  |  Water(I=' + w.interactionEnabled + ' P=' + w.waterPhysicsEnabled + ')  PP=' + pp.activeBackend + '  SB=' + snap.storageBuffers.total + '/8  SteadyBG=' + steadyBg, 22, 30);
        ctx.fillStyle = play; ctx.fillText('7 Domains: Terrain(' + snap.domains.terrain.patchCount + 'p) · Foliage(' + snap.domains.foliage.visibleInstances + ') · VFX(' + snap.domains.vfx.capacity + ') · Decals · Thermal · FTWater2.2(' + w.floatingBodyCount + '体) · ParticlePhysics(' + pp.particleCount + 'P)', 22, 706);
        ctx.restore();
        return { sb: snap.storageBuffers.total, steadyBg, w, pp };
      };
      window.__d184Bridge = { bridge, drawBridge, applyFtUiTheme, FT_PARTICLE_STEPPER_BACKENDS };
      return drawBridge('预热 · v0.33 七域合流渲染桥');
    })()`);
    assert.ok(bInit.sb <= 8 && bInit.pp.activeBackend === 'webgpu_compute');

    const frames2 = [];
    const cap2 = async (caption, n = 5) => { let last = null; for (let i = 0; i < n; i += 1) { last = await evalJson(`window.__d184Bridge.drawBridge(${JSON.stringify(caption)})`); await waitMs(35); frames2.push(await grabPng()); } return last; };
    const rGpu = await cap2('阶段 1 · 七域合流 WebGPU Compute + FTWater 2.2 双开', 7);
    assert.equal(rGpu.steadyBg, 0);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_v033_7domain_bridge_water22_particle_physics_and_3themes.png'), frames2[frames2.length - 1]);
    await evalJson(`window.__d184Bridge.bridge.setWaterSwitches({ enableInteraction: false, enableWaterPhysics: false }); window.__d184Bridge.bridge.setParticlePhysicsBackend('cpu_worker_job');`);
    await cap2('阶段 2 · 水体双开关热关 + 粒子物理热切 CPU WorkerJob', 6);
    await evalJson(`window.__d184Bridge.bridge.setWaterSwitches({ enableInteraction: true, enableWaterPhysics: true }); window.__d184Bridge.bridge.setParticlePhysicsBackend('webgpu_compute'); window.__d184Bridge.applyFtUiTheme('studio_slate', { doc: document, win: window, persist: false, broadcast: false });`);
    await cap2('阶段 3 · 恢复水体双开 + WebGPU + 玄墨工作室 (studio_slate)', 5);
    await evalJson(`window.__d184Bridge.applyFtUiTheme('celadon_mist', { doc: document, win: window, persist: false, broadcast: false })`);
    await cap2('阶段 4 · 汝窑烟青 (celadon_mist) 0ms 同步换肤', 5);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_d184_celadon_mist_ue_net_inspector_and_v033_bridge.png'), frames2[frames2.length - 1]);

    const domDelta = await evalJson(`(async () => {
      const { createFtNetworkInspectorPanel } = await import('/editor/FtNetworkInspectorPanel.js');
      window.__d184Bridge.bridge.dispose(); window.__d184Net.panel.dispose();
      const base = document.querySelectorAll('*').length;
      for (let i = 0; i < 4; i += 1) { const p = createFtNetworkInspectorPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true }); p.dispose(); }
      return document.querySelectorAll('*').length - base;
    })()`);
    assert.equal(domDelta, 0); assert.equal(cdp.pageErrors.length, 0, `零报错，实际: ${cdp.pageErrors.join('; ')}`);
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_v033_7domain_bridge_water22_particle_physics_and_3themes.mp4'), 10);
    for (const f of ['01_ue_room_server_ws_delta_netcull_rpc_and_reconnect.mp4', '01_ue_room_server_ws_delta_netcull_rpc_and_reconnect.png', '02_v033_7domain_bridge_water22_particle_physics_and_3themes.mp4', '02_v033_7domain_bridge_water22_particle_physics_and_3themes.png', '03_d184_celadon_mist_ue_net_inspector_and_v033_bridge.png']) assert.ok(fs.statSync(path.join(VERIFY_DIR, f)).size > 20000, `媒体产物缺失或过小: ${f}`);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir }); }
});
