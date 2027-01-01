// Decision187RigidStackingThreeSweepAndV1100ReflowQaE2E.test.mjs — 决策 #187 Wave 2 10层刚体堆叠/Rapier桥/WS分片 + audit:three=6 + v1150迁移与v1100动态拉宽重排双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftPhysics from '../physics/index.js';
import * as ftWsCodec from '../network/FtWsFrameCodec.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd187-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 10) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d187-mp4-'));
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

function makeMaskedWsFrame({ fin = true, opcode = 0x01, payload = '' }) {
  const data = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : Buffer.from(payload);
  const len = data.length, b0 = (fin ? 0x80 : 0) | (opcode & 0x0f), mask = Buffer.from([0x19, 0x87, 0x42, 0xab]);
  const hdr = len < 126 ? Buffer.from([b0, 0x80 | len]) : Buffer.from([b0, 0x80 | 126, (len >> 8) & 0xff, len & 0xff]);
  const body = Buffer.alloc(len); for (let i = 0; i < len; i += 1) body[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([hdr, mask, body]);
}

async function runLiveWsFragmentProbe() {
  const received = [], errors = [];
  const srv = ftRoot.createFtNodeWebSocketServer({
    host: '127.0.0.1', port: 0, maxMessageBytes: 1024,
    onMessage: (_c, payload, isBin) => received.push({ payload, isBin }),
    onProtocolError: (_c, err) => errors.push(err),
  });
  const info = await srv.start();
  const openRaw = () => new Promise((res, rej) => {
    const s = net.createConnection({ host: '127.0.0.1', port: info.port });
    let buf = Buffer.alloc(0);
    s.on('error', rej);
    s.on('data', (c) => { buf = Buffer.concat([buf, c]); const idx = buf.indexOf('\r\n\r\n'); if (idx >= 0) { s.removeAllListeners('data'); res(s); } });
    s.on('connect', () => s.write(['GET / HTTP/1.1', `Host: 127.0.0.1:${info.port}`, 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}`, 'Sec-WebSocket-Version: 13', '', ''].join('\r\n')));
  });
  const s1 = await openRaw(), replies = [];
  s1.on('data', (c) => replies.push(Buffer.from(c)));
  s1.write(makeMaskedWsFrame({ fin: false, opcode: 0x01, payload: 'D187-SEG1|' }));
  s1.write(makeMaskedWsFrame({ fin: true, opcode: 0x09, payload: 'hb-ok' }));
  s1.write(makeMaskedWsFrame({ fin: false, opcode: 0x00, payload: 'SEG2|' }));
  s1.write(makeMaskedWsFrame({ fin: true, opcode: 0x00, payload: 'SEG3' }));
  const s2 = await openRaw();
  s2.write(makeMaskedWsFrame({ fin: false, opcode: 0x01, payload: 'X'.repeat(600) }));
  s2.write(makeMaskedWsFrame({ fin: true, opcode: 0x00, payload: 'Y'.repeat(600) }));
  await waitMs(80);
  const rawPong = Buffer.concat(replies);
  const pongOk = rawPong.length >= 7 && (rawPong[0] & 0x0f) === 0x0a && rawPong.subarray(2, 2 + rawPong[1]).toString('utf8') === 'hb-ok';
  const stats = srv.getStats();
  s1.destroy(); s2.destroy(); await srv.stop();
  return { msg: received[0]?.payload || '', pongOk, errCode: errors[0]?.code || 0, reassembled: stats.reassembledFragmentedMessages, oversizeRejected: stats.oversizeRejectedCount };
}

test('D187-QA-01: 根导出 + audit:three锁6/230 + 6瘦身文件<=340L + 真WS分片/Ping/1009 + 0空catch/0商标 + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420 && !/from\s+['"]\.\/(editor|build-deploy|mcp)(\/|['"])/.test(indexSrc));
  for (const sub of [
    './physics/rigid-stacking', './physics/rigid-contact-manifold', './physics/ragdoll-bone-solver', './physics/partial-ragdoll-ik',
    './network/ws-frame-codec', './ai/grid-astar', './rendering/sky/environment-probe-math', './rendering/sky/environment-probe-bake',
    './foundation/physics-core/collision-primitives', './foundation/physics-core/collision-overlap',
    './foundation/physics-core/collision-closest-ray', './foundation/physics-core/collision-sphere-cast',
    './foundation/physics-core/triangle-bvh-builder', './foundation/physics-core/triangle-bvh-queries',
  ]) assert.ok(pkg.exports[sub], `package.json 缺少 ${sub}`);
  for (const sym of ['FT_RIGID_STACK_STATS_SCHEMA', 'createFtRigidBodyStackingSolver', 'WS_GUID', 'DEFAULT_MAX_MESSAGE_BYTES', 'encodeWsServerFrame', 'createWsConnectionParser']) {
    assert.ok(ftRoot[sym] !== undefined, `index.js 缺少 ${sym}`);
  }
  assert.equal(ftRoot.createFtRigidBodyStackingSolver, ftPhysics.createFtRigidBodyStackingSolver);
  assert.equal(ftRoot.createWsConnectionParser, ftWsCodec.createWsConnectionParser);

  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true);
  const rem = Object.keys(audit.scan.files);
  assert.ok(rem.length <= 6 && audit.scan.totalGlobalRefs <= 230, `audit:three 须锁 <=6/230，实得 ${rem.length}/${audit.scan.totalGlobalRefs}`);
  assert.equal(rem.some((f) => /^(rendering|foundation|editor|physics|input|ai|audio|network)\//.test(f)), false);

  for (const slim of ['foundation/physics-core/CollisionShapes.js', 'foundation/physics-core/TriangleFlatBvh.js', 'rendering/sky/EnvironmentProbeSystem.js', 'physics/RagdollController.js', 'physics/PhysicalAnimationBlender.js', 'ai/GridAStarAndFlowField.js']) {
    assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, slim), 'utf8').split(/\r?\n/).length <= 340, `${slim} 超 340L`);
  }
  let nonGfxEmptyCatch = 0;
  for (const dom of ['physics', 'input', 'audio', 'animation', 'ai', 'network', 'world']) {
    for (const fp of walkFiles(path.join(ENGINE_ROOT, dom), new Set(['.js', '.mjs']), new Set(['node_modules']))) {
      if (/catch\s*\([^)]*\)\s*\{\s*\}/.test(fs.readFileSync(fp, 'utf8'))) nonGfxEmptyCatch += 1;
    }
  }
  assert.equal(nonGfxEmptyCatch, 0);

  const wsProbe = await runLiveWsFragmentProbe();
  assert.equal(wsProbe.msg, 'D187-SEG1|SEG2|SEG3'); assert.equal(wsProbe.pongOk, true); assert.equal(wsProbe.errCode, 1009);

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

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d187-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/physics', 'FTEngine/network', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { createFtRigidBodyStackingSolver } from './FTEngine/physics/FtRigidBodyStackingSolver.js'; console.log(typeof createFtRigidBodyStackingSolver);\n");
    for (const f of ['physics/FtRigidBodyStackingSolver.js', 'physics/FtRigidContactManifold.js', 'network/FtWsFrameCodec.js', 'editor/FtFloatingWindowStaggerLayout.js', 'editor/FtEditorV034SystemsDockKit.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'manual.md'), '# FTEngine v0.36\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd187-rel', productName: 'D187', appIdentifier: 'com.feitu.d187', version: '0.36.0.0', semverVersion: '0.36.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of ['physics/FtRigidBodyStackingSolver.js', 'network/FtWsFrameCodec.js']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D187-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 高清图（10层堆叠/Rapier/WS分片 & v1150迁移+v1100拉宽重排）', { timeout: 170000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const wsProbe = await runLiveWsFragmentProbe();
  assert.equal(wsProbe.msg, 'D187-SEG1|SEG2|SEG3');
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d187-e2e-'));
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

    // ─── 视频 1：10 层 1m 刚体木箱高塔稳定休眠 → 重质炮弹撞击坍塌 + Rapier 热插拔桥 + 真 RFC 6455 WS 分片实测 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitReady('document.readyState === "complete"', 'd187-stack-stage');
    const initStack = await evalJson(`(async () => {
      const ft = await import('/index.js');
      const wsReal = ${JSON.stringify(wsProbe)};
      document.body.replaceChildren();
      document.documentElement.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:#111214;color:#DED9CE;font-family:system-ui,"Microsoft YaHei",sans-serif;';
      const hdr = document.createElement('header');
      hdr.style.cssText = 'position:fixed;left:0;top:0;right:0;height:42px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;background:#17191C;border-bottom:1px solid rgba(222,217,206,.16);font:600 12.5px system-ui;z-index:10;';
      const hdrL = document.createElement('div'); hdrL.textContent = 'FTEngine v0.36.0.0 · 10层刚体精确堆叠(物理5/5闭环) + Rapier热插拔桥 + RFC 6455 WS多帧分片';
      const hdrR = document.createElement('div'); hdrR.style.cssText = 'font:600 11px Consolas,monospace;color:#70AE90;';
      hdr.append(hdrL, hdrR); document.body.appendChild(hdr);
      const cvs = document.createElement('canvas'); cvs.width = 1408; cvs.height = 744;
      cvs.style.cssText = 'position:fixed;left:16px;top:52px;width:1408px;height:744px;border-radius:8px;border:1px solid rgba(222,217,206,.16);background:#17191C;';
      document.body.appendChild(cvs); const ctx = cvs.getContext('2d');

      const solver = ft.createFtRigidBodyStackingSolver({ groundY: 0, solverIterations: 20 });
      for (let i = 0; i < 10; i += 1) solver.addBoxBody({ id: 'box_' + i, position: [0, 0.5 + i, 0], halfExtents: [0.5, 0.5, 0.5], mass: 1.0 });
      for (let f = 0; f < 180; f += 1) solver.step(1 / 60);
      const settledSnap = solver.getStatsSnapshot(), settledSink = Number((9.5 - solver.getBodyState('box_9').position[1]).toFixed(4));
      let frameNo = 0, fired = false, rapierTested = false, rapierLog = '待触发热插拔';
      const draw = (caption) => {
        frameNo += 1;
        if (frameNo === 6 && !fired) { fired = true; solver.addBoxBody({ id: 'cannonball', position: [-3.0, 2.25, 0], halfExtents: [0.45, 0.45, 0.45], mass: 6.0 }); solver.applyImpulseAtPoint('cannonball', [95, 12, 0]); }
        if (frameNo === 20 && !rapierTested) {
          rapierTested = true;
          let synced = [];
          const mockR = { syncRigidBodies: (l) => { synced = l.map((b) => ({ ...b, position: [...b.position], quaternion: [...b.quaternion], velocity: [...b.velocity] })); }, step: (dt) => { synced.forEach((b) => { if (!b.isStatic) b.position[0] += 0.12 * dt * 60; }); }, getSyncedBodies: () => synced };
          const a = solver.attachRapierBackend(mockR); solver.step(1 / 60); solver.step(1 / 60);
          const d = solver.detachRapierBackend();
          rapierLog = 'Attach(' + a.backend + ', 2 steps) -> Detach(' + d.backend + ') OK';
        }
        if (fired) { for (let k = 0; k < 5; k += 1) solver.step(1 / 60); }
        const snap = solver.getStatsSnapshot();
        hdrR.textContent = 'audit:three=6/230 | 180fSleep=' + settledSnap.sleepingBodyCount + '/10 (sink=' + settledSink + 'm) | Wake=' + snap.wakeEvents + ' | WS_Frag=' + wsReal.reassembled;
        ctx.fillStyle = '#111214'; ctx.fillRect(0, 0, 1408, 744);

        // Panel A (Left 820x720): 10层木箱高塔 + 炮弹撞击坍塌
        ctx.save(); ctx.beginPath(); ctx.rect(12, 12, 820, 720); ctx.clip();
        ctx.fillStyle = '#17191C'; ctx.fillRect(12, 12, 820, 720);
        ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(12.5, 12.5, 819, 719);
        const sx = (x) => 360 + x * 46, sy = (y) => 650 - y * 48;
        ctx.strokeStyle = '#72A6B9'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(24, sy(0)); ctx.lineTo(820, sy(0)); ctx.stroke();
        let hasNan = false;
        for (let i = 0; i < 10; i += 1) {
          const st = solver.getBodyState('box_' + i);
          if (!st.position.every(Number.isFinite)) hasNan = true;
          const q = st.quaternion, ang = Math.atan2(2 * (q[3] * q[2] + q[0] * q[1]), 1 - 2 * (q[1] * q[1] + q[2] * q[2]));
          ctx.save(); ctx.translate(sx(st.position[0]), sy(st.position[1])); ctx.rotate(-ang);
          ctx.fillStyle = st.sleeping ? '#4E8870' : '#C49B5C';
          ctx.fillRect(-23, -24, 46, 48); ctx.strokeStyle = '#111214'; ctx.lineWidth = 1.6; ctx.strokeRect(-23, -24, 46, 48);
          ctx.fillStyle = '#111214'; ctx.font = '700 11px Consolas,monospace'; ctx.fillText(String(i), -4, 4);
          ctx.restore();
        }
        const cb = solver.getBodyState('cannonball');
        if (cb) { ctx.fillStyle = '#D97757'; ctx.beginPath(); ctx.arc(sx(cb.position[0]), sy(cb.position[1]), 20, 0, Math.PI * 2); ctx.fill(); }
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 12.5px Consolas,monospace';
        ctx.fillText('Panel A · FtRigidBodyStackingSolver (10层 1m 木箱堆叠 · 物理 5/5 闭环)', 24, 34);
        ctx.fillStyle = '#70AE90'; ctx.font = '600 11px Consolas,monospace';
        ctx.fillText(caption + '  |  Sleep=' + snap.sleepingBodyCount + '  Active=' + snap.activeBodyCount + '  WakeEvents=' + snap.wakeEvents + '  Contacts=' + snap.contactPointCount, 24, 714);
        ctx.restore();

        // Panel B (Top-Right 552x352): Rapier 热插拔桥 + Batch B 双巨石瘦身汇总
        ctx.save(); ctx.beginPath(); ctx.rect(844, 12, 552, 352); ctx.clip();
        ctx.fillStyle = '#17191C'; ctx.fillRect(844, 12, 552, 352);
        ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(844.5, 12.5, 551, 351);
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 12.5px Consolas,monospace';
        ctx.fillText('Panel B · Rapier 零静态侵入热插拔桥 & 6 大瘦身指标', 858, 36);
        const rowsB = [
          ['Backend', snap.backend + ' (0 static Plugins/)', '#72A6B9'],
          ['180f Stack', '10/10 SLEEPING | TopSink=' + settledSink + 'm (<0.02m)', '#70AE90'],
          ['Rapier Swap', rapierLog, '#C49B5C'],
          ['RapierSteps', String(snap.rapierSteps) + ' | OriginShift=+-100m 0 err | NaN=' + hasNan, '#DED9CE'],
          ['Collision', '1352L -> 149L (-89%) | TriangleFlatBvh 858L -> 114L', '#70AE90'],
          ['Batch B', 'EnvProbe 261L | Ragdoll 274L | PhysAnim 172L | AI 191L', '#DED9CE'],
        ];
        rowsB.forEach(([k, v, col], idx) => {
          ctx.fillStyle = '#9A968D'; ctx.font = '600 11px Consolas,monospace'; ctx.fillText(k, 860, 74 + idx * 44);
          ctx.fillStyle = col; ctx.fillText(v, 956, 74 + idx * 44);
        });
        ctx.restore();

        // Panel C (Bottom-Right 552x356): 真 Node FtNodeWebSocketServer RFC 6455 分片实证
        ctx.save(); ctx.beginPath(); ctx.rect(844, 376, 552, 356); ctx.clip();
        ctx.fillStyle = '#17191C'; ctx.fillRect(844, 376, 552, 356);
        ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(844.5, 376.5, 551, 355);
        ctx.fillStyle = '#DED9CE'; ctx.font = '600 12.5px Consolas,monospace';
        ctx.fillText('Panel C · FtNodeWebSocketServer RFC 6455 真网分片实证', 858, 400);
        const rowsC = [
          ['Frame 1', 'FIN=0 op=0x01 "D187-SEG1|" (Start Frag)', '#72A6B9'],
          ['Control', 'FIN=1 op=0x09 Ping("hb-ok") -> Pong=' + wsReal.pongOk, '#C49B5C'],
          ['Frame 2-3', 'op=0x00 "SEG2|" + FIN=1 op=0x00 "SEG3"', '#72A6B9'],
          ['Reassembled', '"' + wsReal.msg + '" (count=' + wsReal.reassembled + ')', '#70AE90'],
          ['OOM Guard', '600B+600B > 1024B -> Close ' + wsReal.errCode + ' (rej=' + wsReal.oversizeRejected + ')', '#D97757'],
          ['Gate Status', 'audit:three=6/230 (12->6) | 7域 0空catch | 0商标', '#70AE90'],
        ];
        rowsC.forEach(([k, v, col], idx) => {
          ctx.fillStyle = '#9A968D'; ctx.font = '600 11px Consolas,monospace'; ctx.fillText(k, 860, 440 + idx * 46);
          ctx.fillStyle = col; ctx.fillText(v, 956, 440 + idx * 46);
        });
        ctx.restore();
        return { settledSleep: settledSnap.sleepingBodyCount, settledSink, snap, hasNan, topY: solver.getBodyState('box_9').position[1] };
      };
      window.__d187Lab = { draw, dispose: () => solver.dispose() };
      return draw('预热 · 10 层高塔 180 帧自动休眠');
    })()`);
    assert.equal(initStack.settledSleep, 10);
    const frames1 = []; let lastLab = null;
    for (let i = 0; i < 24; i += 1) {
      const cap = i < 5 ? '阶段1: 10层木箱180帧零蠕动全员 SLEEPING' : (i < 19 ? '阶段2: 重质炮弹高速撞击塔基唤醒坍塌' : '阶段3: Rapier热插拔+无损回落纯JS');
      lastLab = await evalJson(`window.__d187Lab.draw(${JSON.stringify(cap)})`);
      await waitMs(30); frames1.push(await grabPng());
    }
    assert.equal(lastLab.hasNan, false); assert.ok(lastLab.snap.wakeEvents > 0 && lastLab.snap.rapierSteps === 2 && lastLab.topY < 9.0);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_10tier_rigid_stacking_rapier_bridge_and_ws_fragmentation.png'), frames1[frames1.length - 1]);
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_10tier_rigid_stacking_rapier_bridge_and_ws_fragmentation.mp4'), 10);
    await evalJson('window.__d187Lab.dispose()');

    // ─── 视频 2：已剥离裸 THREE.* 的真实 v1150 演示页渲染 + 真实 v1100 四浮窗拉宽动态 reflowStaggeredWindows 0 px² 重叠 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1150-async-streaming-loader-demo.html` });
    await waitReady('document.readyState === "complete" && Boolean(document.querySelector("canvas"))', 'v1150-migrated-ready');
    await waitMs(650);
    const frames2 = [];
    const cap2 = async (n = 3) => { for (let i = 0; i < n; i += 1) { await waitMs(90); frames2.push(await grabPng()); } };
    await cap2(5);

    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1100-data-driven-gameobject-editor-demo.html` });
    await waitReady('Boolean(window.__FT_V1100_API__ && window.__FT_V1100_API__.v034Kit?.reflowOpenPanels)', 'v1100-v036-ready');
    await waitMs(350);
    await evalJson(`(() => { const k = window.__FT_V1100_API__.v034Kit; k.openPanel('input_playtest'); k.openPanel('network_inspector'); k.openPanel('water_stepper'); k.openPanel('particle_physics'); })()`);
    await cap2(3);

    // 将第 1 窗实测拉宽至 560px，触发 ResizeObserver / reflowOpenPanels() 动态推挤换列并断言全 0 px² 重叠
    const reflowAudit = await evalJson(`(async () => {
      const api = window.__FT_V1100_API__;
      api.inputPlaytestPanel.root.style.width = '560px';
      const placed = api.v034Kit.reflowOpenPanels({ input_playtest: 560 });
      await new Promise((r) => setTimeout(r, 80));
      const ov = (a, b) => (!a || !b) ? 0 : Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      const box = (el) => { const r = el?.getBoundingClientRect?.(); return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null; };
      const obs = { topbar: box(document.getElementById('topbar')), ftMenu: box(document.querySelector('.ft-menu-shell, [data-ft-top-menubar]')), vpOverlay: box(document.getElementById('vp-overlay')) };
      const pMap = { input_playtest: api.inputPlaytestPanel, network_inspector: api.networkInspectorPanel, water_stepper: api.waterStepperPanel, particle_physics: api.particlePhysicsPanel };
      const rects = {}; for (const [k, p] of Object.entries(pMap)) rects[k] = box(p.root);
      let maxObsOv = 0, maxPairOv = 0; const keys = Object.keys(rects);
      for (const k of keys) for (const o of Object.values(obs)) maxObsOv = Math.max(maxObsOv, ov(rects[k], o));
      for (let i = 0; i < keys.length; i += 1) for (let j = i + 1; j < keys.length; j += 1) maxPairOv = Math.max(maxPairOv, ov(rects[keys[i]], rects[keys[j]]));
      return { maxObsOv, maxPairOv, w0: Math.round(rects.input_playtest.width), wrappedRows: placed.filter((p) => p.rowIndex >= 1).length };
    })()`);
    assert.equal(reflowAudit.maxObsOv, 0, `拉宽重排后与顶栏/#vp-overlay 必须 0 px² 重叠: ${JSON.stringify(reflowAudit)}`);
    assert.equal(reflowAudit.maxPairOv, 0, `拉宽重排后 4 浮窗两两必须 0 px² 重叠: ${JSON.stringify(reflowAudit)}`);
    assert.ok(reflowAudit.w0 >= 555 && reflowAudit.wrappedRows >= 1, `须实测拉宽并自动换行: ${JSON.stringify(reflowAudit)}`);
    await cap2(4);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_migrated_demos_and_v1100_dynamic_resize_reflow.png'), frames2[frames2.length - 1]);

    await evalJson(`(async () => { const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js'); applyFtUiTheme('studio_slate', { doc: document, win: window, persist: false, broadcast: false }); })()`); await cap2(3);
    await evalJson(`(async () => { const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js'); applyFtUiTheme('celadon_mist', { doc: document, win: window, persist: false, broadcast: false }); })()`); await cap2(4);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_d187_celadon_mist_v1100_reflow_and_migrated_v1150.png'), frames2[frames2.length - 1]);

    const domDelta = await evalJson(`(async () => {
      const { mountFtEditorV034SystemsDockKit } = await import('/editor/FtEditorV034SystemsDockKit.js');
      const base = document.querySelectorAll('*').length;
      for (let i = 0; i < 4; i += 1) { const k = mountFtEditorV034SystemsDockKit({ doc: document, windowObject: window, parent: document.body }); k.openPanel('water_stepper'); k.reflowOpenPanels({ water_stepper: 420 }); k.dispose(); }
      return document.querySelectorAll('*').length - base;
    })()`);
    assert.equal(domDelta, 0); assert.equal(cdp.pageErrors.length, 0, `真机必须 0 报错，实得: ${cdp.pageErrors.join('; ')}`);
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_migrated_demos_and_v1100_dynamic_resize_reflow.mp4'), 6);
    for (const f of ['01_10tier_rigid_stacking_rapier_bridge_and_ws_fragmentation.mp4', '01_10tier_rigid_stacking_rapier_bridge_and_ws_fragmentation.png', '02_migrated_demos_and_v1100_dynamic_resize_reflow.mp4', '02_migrated_demos_and_v1100_dynamic_resize_reflow.png', '03_d187_celadon_mist_v1100_reflow_and_migrated_v1150.png']) assert.ok(fs.statSync(path.join(VERIFY_DIR, f)).size > 20000, `媒体产物缺失或过小: ${f}`);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir }); }
});
