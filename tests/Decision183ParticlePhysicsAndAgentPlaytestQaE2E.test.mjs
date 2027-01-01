// Decision183ParticlePhysicsAndAgentPlaytestQaE2E.test.mjs — 决策 #183 Wave 2 统一粒子物理全核(4态双端) + AI Agent试玩输入(录放/接管/防抖/MCP桥)双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftPhysCore from '../foundation/physics-core/index.js';
import * as ftInput from '../input/index.js';
import { createFtParticlePhysicsInspectorPanel } from '../editor/FtParticlePhysicsInspectorPanel.js';
import { createFtEngineMcpHandlers } from '../editor/FtEngineMcpHandlers.js';
import { FT_AGENT_PLAYTEST_MCP_TOOL_NAMES } from '../mcp/FtAgentPlaytestMcpTools.js';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd183-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 10) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d183-mp4-'));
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

test('D183-QA-01: 根导出 + 面板真实步进器字段对齐 + MCP试玩桥接线 + 全仓0商标/0旧深蓝/0innerHTML + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420 && !/from\s+['"]\.\/(editor|build-deploy|mcp)(\/|['"])/.test(indexSrc));
  for (const sub of ['./foundation/physics-core/body-wgsl', './foundation/physics-core/body-kernels', './foundation/physics-core/rotation-math', './foundation/physics-core/fluid-collision', './input/accessibility-debounce', './input/agent-playtest', './mcp/agent-playtest']) assert.ok(pkg.exports[sub], `缺少 ${sub}`);
  for (const sym of [
    'FT_PARTICLE_BODY_TYPES', 'FT_PARTICLE_EXTENDED_STORAGE_BUFFER_COUNT', 'WGSL_FT_PARTICLE_BODY_SOLVE_COMPUTE',
    'buildRigidBoxIntoStepper', 'buildSoftBodyIntoStepper', 'buildClothGridIntoStepper', 'extractRotation3x3', 'solvePbfFluidDensityKernel',
    'DEFAULT_MIXED_DEVICE_DEBOUNCE_MS', 'createMixedDevicePromptDebouncer', 'createInputAccessibilityProfile',
    'FT_AGENT_PLAYTEST_RECORDING_SCHEMA', 'createFtAgentPlaytestInputProvider',
  ]) assert.ok(ftRoot[sym] !== undefined, `index.js 缺少 ${sym}`);
  assert.equal(ftRoot.buildRigidBoxIntoStepper, ftPhysCore.buildRigidBoxIntoStepper);
  assert.equal(ftRoot.createFtAgentPlaytestInputProvider, ftInput.createFtAgentPlaytestInputProvider);

  // 1) 靶点 1 回归：FtParticlePhysicsInspectorPanel 直连真实 4 形态步进器，验证 clothConstraintCount/waterCouplingEnabled/8SB 与滑块联动
  for (let round = 0; round < 4; round += 1) {
    const st = ftRoot.createFtParticlePhysicsStepper({ capacity: 256, maxConstraints: 1024, substeps: 4, water: { enabled: true, surfaceY: 0.5 } });
    st.addRigidBoxCluster({ center: [-1.2, 1.4, 0], buoyant: true }); st.addSoftBodyCluster({ center: [0.0, 1.6, 0], buoyant: true }); st.addClothGrid({ cols: 5, rows: 5, origin: [1.4, 2.2, 0] });
    const panel = createFtParticlePhysicsInspectorPanel({ doc: null, container: null, physicsStepper: st });
    const s0 = panel.getState().snapshot;
    assert.equal(s0.rigidClusterCount, 1); assert.equal(s0.softBodyCount, 1);
    assert.ok(s0.clothConstraintCount > 0 && s0.clothCount === s0.clothConstraintCount && s0.waterCouplingEnabled && s0.fluidParticleCount > 0 && s0.storageBufferCount === 8);
    panel.setParam('rigidStiffness', 0.62); panel.setParam('buoyancyDamping', 2.25);
    assert.ok(Math.abs(st.getSoaBuffers().bodyStateData[3] - 0.62) < 1e-4);
    panel.dispose(); st.dispose();
  }

  // 2) 靶点 2 回归：FtEngineMcpHandlers 浏览器端直连转发 3 项 ftengine.agent_playtest.* 工具
  const prov = ftRoot.createFtAgentPlaytestInputProvider({ id: 'qa_mcp_agent' });
  const handlers = createFtEngineMcpHandlers({ agentPlaytestProvider: prov });
  assert.equal(handlers.execute(FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_TOGGLE_RECORD, { action: 'start' }).recording, true);
  assert.equal(handlers.execute(FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_ENQUEUE_SCRIPT, { steps: [{ type: 'moveAxis', x: 1, z: 0, ms: 200 }, { type: 'pressAction', action: 'Attack' }] }).enqueuedCount, 2);
  prov.step(1 / 60); prov.step(1 / 60);
  const stRes = handlers.execute(FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_GET_STATE, { includeRecordingJson: true });
  assert.ok(stRes.ok && stRes.state.recordedFrames >= 2 && typeof stRes.recordingJson === 'string');
  assert.equal(handlers.execute(FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_TOGGLE_RECORD, { action: 'stop' }).recording, false);
  assert.throws(() => createFtEngineMcpHandlers({}).execute(FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_GET_STATE, {}), /NO_PLAYTEST_EXECUTOR/);
  prov.dispose();

  // 3) 全仓 0 外部商标残留 + 全 editor/ 静态红线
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d183-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/foundation/physics-core', 'FTEngine/input', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { createFtAgentPlaytestInputProvider } from './FTEngine/input/FtAgentPlaytestInputProvider.js'; console.log(typeof createFtAgentPlaytestInputProvider);\n");
    for (const f of ['foundation/physics-core/FtParticlePhysicsBodyWgsl.js', 'foundation/physics-core/FtParticlePhysicsBodyKernels.js', 'input/FtAgentPlaytestInputProvider.js', 'input/InputAccessibilityAndDebounce.js', 'editor/FtParticlePhysicsInspectorPanel.js', 'editor/FtInputAndAgentPlaytestPanel.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'manual.md'), '# FT-GPU-Particle\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd183-rel', productName: 'D183', appIdentifier: 'com.feitu.d183', version: '0.32.0.0', semverVersion: '0.32.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of ['foundation/physics-core/FtParticlePhysicsBodyWgsl.js', 'input/FtAgentPlaytestInputProvider.js']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D183-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 高清留档图（4形态粒子物理双端 & AI Agent试玩录放接管防抖）', { timeout: 150000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d183-e2e-'));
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

    // ─── 视频 1：统一粒子物理 4 形态（刚体/柔体/布料/水体浮力）+ FtParticlePhysicsInspectorPanel 双端热切与滑块复位 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitReady('document.readyState === "complete"', 'd183-phys-stage');
    const pInit = await evalJson(`(async () => {
      const { createFtParticlePhysicsStepper } = await import('/index.js');
      const { createFtParticlePhysicsInspectorPanel } = await import('/editor/FtParticlePhysicsInspectorPanel.js');
      const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js');
      document.body.replaceChildren();
      document.documentElement.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-family:system-ui,"Microsoft YaHei",sans-serif;';
      applyFtUiTheme('song_dunhuang', { doc: document, win: window, persist: false, broadcast: false });

      const hdr = document.createElement('header');
      hdr.style.cssText = 'position:fixed;left:0;top:0;right:0;height:42px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.16));font:600 12.5px system-ui;z-index:410;';
      const hdrL = document.createElement('div'); hdrL.textContent = 'FT-GPU-Particle v0.32 · 统一粒子物理四形态 (刚体 / 柔体 / 布料 / 水面浮力)';
      const hdrR = document.createElement('div'); hdrR.style.cssText = 'font:600 11px Consolas,monospace;color:var(--ft-accent-hi,#72A6B9);';
      hdr.append(hdrL, hdrR); document.body.appendChild(hdr);
      const cvs = document.createElement('canvas'); cvs.width = 1020; cvs.height = 734;
      cvs.style.cssText = 'position:fixed;left:16px;top:52px;width:1020px;height:734px;border-radius:8px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-1,#17191C);';
      document.body.appendChild(cvs); const ctx = cvs.getContext('2d');

      const mockDev = { createBuffer: () => ({ destroy() {} }), createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }), createBindGroup: () => ({}), queue: { writeBuffer() {} } };
      const enc = { beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }) };
      const build4Morph = (backend, dev) => {
        const st = createFtParticlePhysicsStepper({ capacity: 320, maxConstraints: 1024, substeps: 4, backend, gpuDevice: dev, gravity: [0, -9.81, 0], wind: [2.2, 0, 0.3], groundY: 0.08, water: { enabled: true, surfaceY: 1.05, buoyancyGain: 2.35, linearDrag: 1.25, flowX: 0.65, waveAmp: 0.12, waveFreq: 1.2 } });
        const rigid = st.addRigidBoxCluster({ center: [-2.15, 2.35, 0], halfExtents: [0.42, 0.42, 0.42], stiffness: 0.94, buoyant: true });
        const soft = st.addSoftBodyCluster({ center: [-0.35, 2.55, 0], radius: 0.52, volumeStiffness: 0.72, compliance: 0.001, buoyant: true });
        const cloth = st.addClothGrid({ cols: 8, rows: 7, spacing: 0.24, origin: [1.05, 3.85, 0], pinTopRow: true });
        st.setCapsules([{ a: [1.55, 2.15, 0], b: [2.35, 2.45, 0], radius: 0.42 }]);
        return { st, rigid, soft, cloth };
      };
      const main = build4Morph('webgpu_compute', mockDev), ref = build4Morph('cpu_worker_job', null);
      const panel = createFtParticlePhysicsInspectorPanel({ container: document.body, doc: document, windowObject: window, physicsStepper: main.st, initiallyOpen: true });

      let steadyBg = 0, stepNo = 0;
      const drawPhys = (caption) => {
        const t0 = performance.now();
        for (let k = 0; k < 2; k += 1) { main.st.step(1 / 60, { commandEncoder: enc }); ref.st.step(1 / 60); }
        const stepMs = Math.max(0.12, performance.now() - t0), snap = main.st.getTelemetrySnapshot();
        if (stepNo > 0) steadyBg += snap.bindGroupCreatesThisFrame;
        stepNo += 1;
        const a = main.st.getSoaBuffers().posInvMass, b = ref.st.getSoaBuffers().posInvMass;
        let maxDiff = 0;
        for (let i = 0; i < snap.particleCount * 4; i += 4) maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
        panel.syncFromSystems();
        const liveSnap = panel.getState().snapshot;
        panel.updateSnapshot({ ...snap, fluidParticleCount: liveSnap.fluidParticleCount, stepMs, parityMaxError: maxDiff, parityPassed: maxDiff < 1e-4 });

        const cs = getComputedStyle(document.documentElement);
        const bg0 = cs.getPropertyValue('--ft-bg-0').trim() || '#111214', txt1 = cs.getPropertyValue('--ft-text-1').trim() || '#DED9CE';
        const acc = cs.getPropertyValue('--ft-accent-hi').trim() || '#72A6B9', gold = cs.getPropertyValue('--ft-gold').trim() || '#C49B5C', play = cs.getPropertyValue('--ft-play-hi').trim() || '#70AE90';
        hdrR.textContent = 'SB=' + snap.storageBufferCount + '/8 | SteadyBG=' + steadyBg + ' | Backend=' + snap.activeBackend + ' | Parity=' + maxDiff.toExponential(1);

        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, 1020, 734); ctx.clip();
        ctx.fillStyle = bg0; ctx.fillRect(0, 0, 1020, 734);
        const sx = (x) => 490 + x * 136, sy = (y) => 650 - y * 132;
        ctx.strokeStyle = 'rgba(130,150,165,.13)'; ctx.lineWidth = 1;
        for (let gx = -3; gx <= 3; gx += 1) { ctx.beginPath(); ctx.moveTo(sx(gx), 48); ctx.lineTo(sx(gx), 650); ctx.stroke(); }
        for (let gy = 0; gy <= 4; gy += 1) { ctx.beginPath(); ctx.moveTo(42, sy(gy)); ctx.lineTo(978, sy(gy)); ctx.stroke(); }
        const waterY = 1.05 + Math.sin(stepNo * 0.2) * 0.08;
        ctx.fillStyle = 'rgba(42,138,168,.24)'; ctx.fillRect(42, sy(waterY), 936, 650 - sy(waterY));
        ctx.strokeStyle = acc; ctx.lineWidth = 2; ctx.beginPath();
        for (let x = -3.3; x <= 3.6; x += 0.15) { const wy = 1.05 + Math.sin(x * 1.6 + stepNo * 0.22) * 0.09; if (x < -3.2) ctx.moveTo(sx(x), sy(wy)); else ctx.lineTo(sx(x), sy(wy)); }
        ctx.stroke();
        ctx.strokeStyle = gold; ctx.lineWidth = 0.42 * 2 * 132; ctx.lineCap = 'round'; ctx.globalAlpha = 0.24;
        ctx.beginPath(); ctx.moveTo(sx(1.55), sy(2.15)); ctx.lineTo(sx(2.35), sy(2.45)); ctx.stroke();
        ctx.globalAlpha = 0.9; ctx.lineWidth = 2; ctx.stroke(); ctx.globalAlpha = 1;
        // 刚体框边与柔体轮廓 + 布料网格 + 粒子
        const meta = main.st.getSoaBuffers().metaPhase, rS = main.rigid.startIndex, sS = main.soft.startIndex, cS = main.cloth.startIndex;
        ctx.strokeStyle = '#D97757'; ctx.lineWidth = 2;
        for (const [p, q] of [[0, 1], [1, 3], [3, 2], [2, 0], [4, 5], [5, 7], [7, 6], [6, 4]]) { ctx.beginPath(); ctx.moveTo(sx(a[(rS + p) * 4]), sy(a[(rS + p) * 4 + 1])); ctx.lineTo(sx(a[(rS + q) * 4]), sy(a[(rS + q) * 4 + 1])); ctx.stroke(); }
        ctx.strokeStyle = play; ctx.lineWidth = 1.4; ctx.globalAlpha = 0.7;
        for (let k = 1; k < main.soft.count; k += 1) { ctx.beginPath(); ctx.moveTo(sx(a[sS * 4]), sy(a[sS * 4 + 1])); ctx.lineTo(sx(a[(sS + k) * 4]), sy(a[(sS + k) * 4 + 1])); ctx.stroke(); }
        ctx.strokeStyle = snap.activeBackend === 'webgpu_compute' ? acc : gold; ctx.lineWidth = 1.3;
        for (let r = 0; r < 7; r += 1) for (let c = 0; c < 8; c += 1) {
          const i = cS + r * 8 + c;
          if (c + 1 < 8) { ctx.beginPath(); ctx.moveTo(sx(a[i * 4]), sy(a[i * 4 + 1])); ctx.lineTo(sx(a[(i + 1) * 4]), sy(a[(i + 1) * 4 + 1])); ctx.stroke(); }
          if (r + 1 < 7) { ctx.beginPath(); ctx.moveTo(sx(a[i * 4]), sy(a[i * 4 + 1])); ctx.lineTo(sx(a[(i + 8) * 4]), sy(a[(i + 8) * 4 + 1])); ctx.stroke(); }
        }
        ctx.globalAlpha = 1;
        for (let i = 0; i < snap.particleCount; i += 1) {
          const fl = meta[i * 4]; ctx.fillStyle = (fl & 4) ? '#D97757' : ((fl & 8) ? play : (snap.activeBackend === 'webgpu_compute' ? acc : gold));
          ctx.beginPath(); ctx.arc(sx(a[i * 4]), sy(a[i * 4 + 1]), (fl & 4) ? 6.5 : ((fl & 8) ? 5.2 : 3.8), 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = txt1; ctx.font = '600 12.8px Consolas,monospace';
        ctx.fillText(caption + '  |  Rigid=1 Soft=1 Cloth=' + snap.clothConstraintCount + 'c Water=ON  SB=' + snap.storageBufferCount + '/8  SteadyBG=' + steadyBg, 22, 30);
        ctx.fillStyle = '#D97757'; ctx.fillText('● Shape-Matching 刚体', 46, 686); ctx.fillStyle = play; ctx.fillText('● 体积保持柔体', 256, 686);
        ctx.fillStyle = acc; ctx.fillText('● 迎风布料+胶囊防穿模', 416, 686); ctx.fillStyle = '#72A6B9'; ctx.fillText('≈ 水体浮力/流场耦合', 638, 686);
        ctx.restore();
        return { ...snap, steadyBg, maxDiff, panelSnap: panel.getState().snapshot };
      };
      window.__d183Phys = { main, ref, panel, drawPhys };
      return drawPhys('预热 · 4 形态同屏');
    })()`);
    assert.equal(pInit.storageBufferCount, 8); assert.ok(pInit.panelSnap.fluidParticleCount > 0 && pInit.panelSnap.clothConstraintCount > 0);

    const frames1 = [];
    const cap1 = async (caption, n = 6) => { let last = null; for (let i = 0; i < n; i += 1) { last = await evalJson(`window.__d183Phys.drawPhys(${JSON.stringify(caption)})`); await waitMs(35); frames1.push(await grabPng()); } return last; };
    const gpuRes = await cap1('阶段 1 · WebGPU Compute 默认步进 (8/8 SB · 0 BindGroup)', 10);
    assert.equal(gpuRes.steadyBg, 0); assert.ok(gpuRes.maxDiff < 1e-4);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_unified_particle_physics_rigid_soft_cloth_water_dual_backend.png'), frames1[frames1.length - 1]);

    const cpuRes = await evalJson(`(() => { document.querySelector('[data-seg-value="cpu_worker_job"]').click(); return window.__d183Phys.drawPhys('阶段 2 · 热切 CPU WorkerJob (偏差 < 1e-4 · 0 炸体)'); })()`);
    assert.equal(cpuRes.activeBackend, 'cpu_worker_job'); assert.ok(cpuRes.backendSwitches >= 1);
    await cap1('阶段 2 · CPU WorkerJob 无损热切与四形态步进', 8);
    await evalJson(`(() => { const p = window.__d183Phys.panel; p.setParam('rigidStiffness', 0.65); p.setParam('buoyancyDamping', 2.4); document.querySelector('[data-ft-insp-reset="buoyancyDamping"]').click(); document.querySelector('[data-seg-value="webgpu_compute"]').click(); })()`);
    await cap1('阶段 3 · 滑块调参 + 金亮 ↺ 复原 + 热切回 WebGPU Compute', 7);
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_unified_particle_physics_rigid_soft_cloth_water_dual_backend.mp4'), 10);

    // ─── 视频 2：AI Agent 试玩输入 + 确定性录制回放 + 人类 0ms 接管 + 250ms 混合设备防抖 + 无障碍 + 三主题 + 4 轮 +0/+0 ───
    await evalJson(`(async () => {
      window.__d183Phys.panel.dispose(); window.__d183Phys.main.st.dispose(); window.__d183Phys.ref.st.dispose();
      const { createFtAgentPlaytestInputProvider, createMixedDevicePromptDebouncer, createInputAccessibilityProfile } = await import('/index.js');
      const { createFtInputAndAgentPlaytestPanel } = await import('/editor/FtInputAndAgentPlaytestPanel.js');
      const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js');
      document.body.replaceChildren(); applyFtUiTheme('song_dunhuang', { doc: document, win: window, persist: false, broadcast: false });

      const hdr = document.createElement('header');
      hdr.style.cssText = 'position:fixed;left:0;top:0;right:0;height:42px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.16));font:600 12.5px system-ui;z-index:410;';
      const hdrL = document.createElement('div'); hdrL.textContent = 'FT-Input v0.32 · AI Agent 试玩 / 确定性录制回放 / 人类 0ms 接管 / 250ms 防抖';
      const hdrR = document.createElement('div'); hdrR.style.cssText = 'font:600 11px Consolas,monospace;color:var(--ft-gold,#C49B5C);';
      hdr.append(hdrL, hdrR); document.body.appendChild(hdr);
      const cvs = document.createElement('canvas'); cvs.width = 1018; cvs.height = 734;
      cvs.style.cssText = 'position:fixed;left:406px;top:52px;width:1018px;height:734px;border-radius:8px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-1,#17191C);';
      document.body.appendChild(cvs); const ctx = cvs.getContext('2d');

      let fakeClockMs = 0, currentDevice = 'keyboard';
      const debouncer = createMixedDevicePromptDebouncer({ debounceMs: 250, nowMs: () => fakeClockMs }), accProf = createInputAccessibilityProfile();
      const provider = createFtAgentPlaytestInputProvider({ id: 'd183_agent', yieldOnHumanInput: true });
      const panel = createFtInputAndAgentPlaytestPanel({ container: document.body, doc: document, windowObject: window, playtestProvider: provider, inputManager: { setAccessibilityProfile: (p) => accProf.update(p) }, initiallyOpen: true });
      const avatar = { x: 0, z: 0, yaw: 0, attacking: 0 }, trails = { live: [], replay: [], human: [] };

      const drawArena = (caption, trailKey = 'live', humanMove = null) => {
        for (let k = 0; k < 2; k += 1) {
          const cmd = provider.step(1 / 24, { position: [avatar.x, 0, avatar.z], cameraPos: [avatar.x, 1.6, avatar.z] });
          const mx = humanMove ? humanMove[0] : cmd.moveX, mz = humanMove ? humanMove[1] : cmd.moveZ, spd = (cmd.actionBits & 16) ? 6.2 : 4.2;
          avatar.x += mx * spd * (1 / 24); avatar.z += mz * spd * (1 / 24);
          if (Math.hypot(mx, mz) > 0.05) avatar.yaw = Math.atan2(mx, -mz);
          avatar.attacking = (cmd.actionBits & 256) ? 4 : Math.max(0, avatar.attacking - 1);
          trails[trailKey].push([avatar.x, avatar.z]);
        }
        const snap = provider.getStateSnapshot(), acts = {};
        for (const a of snap.activeActions) { if (a === 'ATTACK_LIGHT') acts.Attack = true; if (a === 'SPRINT') acts.Sprint = true; if (a === 'ROLL') acts.Dodge = true; }
        panel.updateSnapshot({ ...snap, activeDevice: humanMove ? (currentDevice === 'gamepad' ? 'gamepad' : 'keyboard_mouse') : snap.activeDevice, actions: acts, moveX: humanMove ? humanMove[0] : snap.moveX, moveY: humanMove ? -humanMove[1] : snap.moveY });

        const cs = getComputedStyle(document.documentElement), bg0 = cs.getPropertyValue('--ft-bg-0').trim() || '#111214', txt1 = cs.getPropertyValue('--ft-text-1').trim() || '#DED9CE';
        const acc = cs.getPropertyValue('--ft-accent-hi').trim() || '#72A6B9', gold = cs.getPropertyValue('--ft-gold').trim() || '#C49B5C', play = cs.getPropertyValue('--ft-play-hi').trim() || '#70AE90';
        const ds = debouncer.getStats(), ap = accProf.getProfile();
        hdrR.textContent = 'Dev=' + currentDevice + ' | DebounceDrop=' + ds.debouncedDropCount + ' | InvertY=' + ap.invertY + ' | Sprint=' + ap.sprintMode;

        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, 1018, 734); ctx.clip();
        ctx.fillStyle = bg0; ctx.fillRect(0, 0, 1018, 734);
        const sx = (x) => 180 + x * 102, sy = (z) => 560 + z * 98;
        ctx.strokeStyle = 'rgba(130,150,165,.13)'; ctx.lineWidth = 1;
        for (let gx = -1; gx <= 7; gx += 1) { ctx.beginPath(); ctx.moveTo(sx(gx), 50); ctx.lineTo(sx(gx), 690); ctx.stroke(); }
        for (let gz = -5; gz <= 1; gz += 1) { ctx.beginPath(); ctx.moveTo(40, sy(gz)); ctx.lineTo(978, sy(gz)); ctx.stroke(); }
        ctx.strokeStyle = gold; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(sx(6), sy(-4), 24, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = gold; ctx.font = '600 11px Consolas,monospace'; ctx.fillText('目标点 [6, -4]', sx(6) - 42, sy(-4) - 30);
        const drawPath = (pts, color, dash = []) => { if (pts.length < 2) return; ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.setLineDash(dash); ctx.beginPath(); ctx.moveTo(sx(pts[0][0]), sy(pts[0][1])); for (let i = 1; i < pts.length; i += 1) ctx.lineTo(sx(pts[i][0]), sy(pts[i][1])); ctx.stroke(); ctx.restore(); };
        drawPath(trails.live, gold); drawPath(trails.replay, play, [7, 5]); drawPath(trails.human, acc);
        const px = sx(avatar.x), py = sy(avatar.z);
        if (avatar.attacking > 0) { ctx.fillStyle = 'rgba(217,119,87,.36)'; ctx.beginPath(); ctx.arc(px, py, 44, 0, Math.PI * 2); ctx.fill(); }
        ctx.fillStyle = snap.humanTakeover ? acc : (snap.replaying ? play : gold);
        ctx.beginPath(); ctx.arc(px, py, 14, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = txt1; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + Math.sin(avatar.yaw) * 28, py - Math.cos(avatar.yaw) * 28); ctx.stroke();
        ctx.fillStyle = txt1; ctx.font = '600 12.6px Consolas,monospace';
        ctx.fillText(caption + '  |  Pos=(' + avatar.x.toFixed(2) + ',' + avatar.z.toFixed(2) + ')  Rec=' + snap.recordedFrames + 'f  Mode=' + snap.mode, 22, 30);
        ctx.restore();
        return { snap, pos: [avatar.x, avatar.z], debounce: ds, acc: ap };
      };
      window.__d183In = { provider, panel, debouncer, accProf, avatar, trails, drawArena, applyFtUiTheme, setClock: (ms) => { fakeClockMs = ms; }, trySwitchDev: (next) => { if (debouncer.canSwitchDevice(currentDevice, next)) { debouncer.recordSwitchAccepted(); currentDevice = next; return true; } return false; } };
    })()`);

    const frames2 = [];
    const cap2 = async (caption, n = 5, trailKey = 'live', humanMove = null) => { let last = null; for (let i = 0; i < n; i += 1) { last = await evalJson(`window.__d183In.drawArena(${JSON.stringify(caption)}, ${JSON.stringify(trailKey)}, ${JSON.stringify(humanMove)})`); await waitMs(35); frames2.push(await grabPng()); } return last; };
    await evalJson(`document.querySelector('[data-ft-btn-record="1"]').click(); document.querySelector('[data-ft-btn-run-agent="1"]').click();`);
    const liveEnd = await cap2('阶段 1 · AI Agent 自主巡逻 + 冲刺 + 攻击（录制中）', 10, 'live');
    assert.ok(liveEnd.pos[0] > 2.0, 'Agent 脚本必须真实驱动角色前进');
    await evalJson(`(() => { document.querySelector('[data-ft-btn-stop="1"]').click(); window.__d183In.avatar.x = 0; window.__d183In.avatar.z = 0; document.querySelector('[data-ft-btn-replay="1"]').click(); })()`);
    const repEnd = await cap2('阶段 2 · 100% 确定性回放（轨迹逐帧重合）', 10, 'replay');
    assert.ok(Math.hypot(repEnd.pos[0] - liveEnd.pos[0], repEnd.pos[1] - liveEnd.pos[1]) < 1e-4, `录制与回放须重合: ${liveEnd.pos} vs ${repEnd.pos}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_ai_agent_playtest_record_replay_human_takeover_and_debounce.png'), frames2[frames2.length - 1]);

    const tkRes = await evalJson(`(() => {
      document.querySelector('[data-ft-btn-human-takeover="1"]').click();
      document.querySelector('[data-ft-acc-invert-y="1"]').click();
      document.querySelector('[data-ft-acc-toggle-sprint="1"]').click();
      window.__d183In.setClock(100); const s1 = window.__d183In.trySwitchDev('gamepad');
      window.__d183In.setClock(180); const s2 = window.__d183In.trySwitchDev('keyboard');
      window.__d183In.setClock(420); const s3 = window.__d183In.trySwitchDev('keyboard');
      return { s1, s2, s3, drop: window.__d183In.debouncer.getStats().debouncedDropCount, acc: window.__d183In.accProf.getProfile() };
    })()`);
    assert.equal(tkRes.s1, true); assert.equal(tkRes.s2, false); assert.equal(tkRes.s3, true); assert.equal(tkRes.drop, 1);
    assert.equal(tkRes.acc.invertY, true); assert.equal(tkRes.acc.sprintMode, 'toggle');
    await cap2('阶段 3 · 人类 0ms 接管 + 250ms 防抖零闪烁 + 无障碍', 5, 'human', [-0.7, 0.55]);
    await evalJson(`window.__d183In.applyFtUiTheme('studio_slate', { doc: document, win: window, persist: false, broadcast: false })`);
    await cap2('阶段 4 · 玄墨工作室 (studio_slate) 0ms 同步', 4, 'human', [-0.6, 0.4]);
    await evalJson(`window.__d183In.applyFtUiTheme('celadon_mist', { doc: document, win: window, persist: false, broadcast: false })`);
    await cap2('阶段 5 · 汝窑烟青 (celadon_mist) 0ms 同步', 4, 'human', [-0.5, 0.3]);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_d183_celadon_mist_particle_physics_and_agent_playtest_panels.png'), frames2[frames2.length - 1]);

    const domDelta = await evalJson(`(async () => {
      const { createFtInputAndAgentPlaytestPanel } = await import('/editor/FtInputAndAgentPlaytestPanel.js');
      const { createFtParticlePhysicsInspectorPanel } = await import('/editor/FtParticlePhysicsInspectorPanel.js');
      window.__d183In.panel.dispose(); window.__d183In.provider.dispose();
      const base = document.querySelectorAll('*').length;
      for (let i = 0; i < 4; i += 1) { const a = createFtInputAndAgentPlaytestPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true }); const b = createFtParticlePhysicsInspectorPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true }); a.dispose(); b.dispose(); }
      return document.querySelectorAll('*').length - base;
    })()`);
    assert.equal(domDelta, 0); assert.equal(cdp.pageErrors.length, 0, `零报错，实际: ${cdp.pageErrors.join('; ')}`);
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_ai_agent_playtest_record_replay_human_takeover_and_debounce.mp4'), 10);
    for (const f of ['01_unified_particle_physics_rigid_soft_cloth_water_dual_backend.mp4', '01_unified_particle_physics_rigid_soft_cloth_water_dual_backend.png', '02_ai_agent_playtest_record_replay_human_takeover_and_debounce.mp4', '02_ai_agent_playtest_record_replay_human_takeover_and_debounce.png', '03_d183_celadon_mist_particle_physics_and_agent_playtest_panels.png']) assert.ok(fs.statSync(path.join(VERIFY_DIR, f)).size > 20000, `媒体产物缺失或过小: ${f}`);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir }); }
});
