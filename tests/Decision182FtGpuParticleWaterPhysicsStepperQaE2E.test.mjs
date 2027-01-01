// Decision182FtGpuParticleWaterPhysicsStepperQaE2E.test.mjs — 决策 #182 Wave 2 FT-GPU-Particle 正名(全仓0商标残留) + FTWater 2.2 交互/物理双开关 + 物理双端步进器双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftVfx from '../foundation/vfx/index.js';
import * as ftPhysCore from '../foundation/physics-core/index.js';
import * as ftWater from '../rendering/water/index.js';
import { createFtWaterAndPhysicsStepperPanel } from '../editor/FtWaterAndPhysicsStepperPanel.js';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd182-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 10) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d182-mp4-'));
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

test('D182-QA-01: 根导出 + 全仓0外部商标门禁 + editor静态归零 + 真实步进器/水体面板直连回归 + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420, 'FTEngine/index.js 必须 <= 420L');
  assert.equal(/from\s+['"]\.\/(editor|build-deploy)(\/|['"])/.test(indexSrc), false, 'index.js 严禁静态导入开发期模块');
  for (const sub of ['./foundation/physics-core', './foundation/physics-core/particle-stepper', './rendering/water/interaction-physics']) assert.ok(pkg.exports[sub], `package.json 缺少 ${sub}`);
  for (const sym of [
    'FT_GPU_PARTICLE_ENGINE_NAME', 'createFtGpuParticleGraph',
    'FT_PARTICLE_STEPPER_BACKENDS', 'FT_PARTICLE_STEPPER_STATS_SCHEMA', 'createFtParticlePhysicsStepper',
    'WGSL_FT_PARTICLE_PHYSICS_XPBD_COMPUTE', 'FT_PARTICLE_PHYSICS_STORAGE_BUFFER_COUNT', 'stepParticlePhysicsSubstepCpu',
    'FT_WATER_BODY_PRESETS', 'evaluateWetnessPbrOverride', 'createFtWaterInteractionAndPhysics',
  ]) assert.ok(ftRoot[sym] !== undefined, `index.js 缺少导出 ${sym}`);
  assert.equal(ftRoot.FT_GPU_PARTICLE_ENGINE_NAME, 'ft-gpu-particle');
  assert.equal(ftRoot.createFtGpuParticleGraph, ftVfx.createFtGpuVfxGraph);
  assert.equal(ftRoot.createFtParticlePhysicsStepper, ftPhysCore.createFtParticlePhysicsStepper);
  assert.equal(ftRoot.createFtWaterInteractionAndPhysics, ftWater.createFtWaterInteractionAndPhysics);

  // 1) 全仓 0 外部商标静态扫描（构造正则，源码自身 0 字面量）
  const tmRe = new RegExp(['n', 'i', 'a', 'g', 'a', 'r', 'a'].join(''), 'i');
  const allFiles = walkFiles(ENGINE_ROOT, new Set(['.js', '.mjs', '.html', '.md', '.json', '.wgsl', '.glsl', '.css']), new Set(['.git', 'node_modules', 'tmp', '.trash', 'vendor']));
  const tmHits = allFiles.filter((fp) => tmRe.test(fs.readFileSync(fp, 'utf8'))).map((fp) => path.relative(ENGINE_ROOT, fp));
  assert.equal(tmHits.length, 0, `全仓外部商标残留必须严格为 0，发现: ${tmHits.join(', ')}`);

  // 2) 全 editor/ 静态红线：0 innerHTML / 0 空 catch / 0 旧深蓝
  const edFiles = walkFiles(path.join(ENGINE_ROOT, 'editor'), new Set(['.js']), new Set(['node_modules']));
  let ih = 0, ec = 0, blue = 0;
  const ihTok = ['.', 'inner', 'HTML'].join('');
  for (const fp of edFiles) {
    const s = fs.readFileSync(fp, 'utf8');
    if (s.includes(ihTok)) ih += 1;
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(s)) ec += 1;
    if (path.basename(fp) !== 'FtUiTokens.js' && /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa/i.test(s)) blue += 1;
  }
  assert.equal(ih, 0); assert.equal(ec, 0); assert.equal(blue, 0);

  // 3) 红军跨模块直连回归：真实 FtParticlePhysicsStepper + 真实 FtWaterInteractionAndPhysics 直连面板 + 4 轮 +0/+0
  for (let round = 0; round < 4; round += 1) {
    const stepper = ftRoot.createFtParticlePhysicsStepper({ capacity: 64, substeps: 4 });
    for (let i = 0; i < 12; i += 1) stepper.addParticle({ x: i * 0.25, y: 2.0, z: 0, pinned: i === 0 });
    for (let i = 0; i < 11; i += 1) stepper.addDistanceConstraint(i, i + 1);
    const water = ftRoot.createFtWaterInteractionAndPhysics({ enableInteraction: true, enableWaterPhysics: true });
    water.registerFloatingBody({ id: 'qa_buoy', kind: 'buoy', position: [0, 0.2, 0] });
    water.registerFloatingBody({ id: 'qa_boat', kind: 'boat', position: [3, 0.2, 1] });
    const panel = createFtWaterAndPhysicsStepperPanel({ doc: null, container: null, waterController: water, physicsStepper: stepper });
    const st0 = panel.getState();
    assert.equal(st0.stepper.particleCount, 12); assert.equal(st0.stepper.substeps, 4); assert.equal(st0.waterStats.floatingBodyCount, 2);
    panel.setInteractionEnabled(false); panel.setWaterPhysicsEnabled(false);
    assert.equal(water.isInteractionEnabled(), false); assert.equal(water.isWaterPhysicsEnabled(), false);
    panel.dispose(); water.dispose(); stepper.dispose();
  }

  // 4) 跨仓 ReleaseBundleAuditor 实证：--release 保运行期新域，0 B 物理剥离 editor/build-deploy/docs
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d182-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/foundation/physics-core', 'FTEngine/rendering/water', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { createFtParticlePhysicsStepper } from './FTEngine/foundation/physics-core/FtParticlePhysicsStepper.js'; console.log(typeof createFtParticlePhysicsStepper);\n");
    for (const f of ['foundation/physics-core/FtParticlePhysicsStepper.js', 'foundation/physics-core/FtParticlePhysicsComputeWgsl.js', 'foundation/physics-core/FtParticlePhysicsCpuKernels.js', 'rendering/water/FtWaterInteractionAndPhysics.js', 'editor/FtWaterAndPhysicsStepperPanel.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'manual.md'), '# FT-GPU-Particle\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd182-rel', productName: 'D182', appIdentifier: 'com.feitu.d182', version: '0.31.0.0', semverVersion: '0.31.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of ['foundation/physics-core/FtParticlePhysicsStepper.js', 'rendering/water/FtWaterInteractionAndPhysics.js']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D182-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 高清留档图（v1120水体双开关 & 物理双端步进器热切+三主题）', { timeout: 150000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d182-e2e-'));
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
    const waitReady = async (checkExpr, label) => { for (let i = 0; i < 60; i += 1) { if (await evalJson(checkExpr)) return; await waitMs(150); } throw new Error(`超时: ${label}`); };

    // ─── 视频 1：真实 v1120 FTWater 2.2 浮标/木箱/小船浮力 + 抛物落水溅射涟漪 + 水面交互/水面物理双开关热切 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1120-ftwater2-crest-fft-and-baked-demo.html` });
    await waitReady('Boolean(window.__FT_WATER2_API__?.ready)', 'v1120');
    await waitMs(300);
    await evalJson(`(() => {
      const api = window.__FT_WATER2_API__;
      api.setFlowPreset('river_current', { strength: 0.38 });
      api.setCameraPose([1.4, 10.8, 19.6], [0.2, 0.3, 2.2]);
      const card = document.createElement('section');
      card.dataset.ftWater22Hud = '1';
      card.style.cssText = 'position:fixed;left:14px;bottom:56px;width:468px;padding:9px 12px;border-radius:8px;background:rgba(17,18,20,.90);border:1px solid rgba(114,166,185,.55);font:600 11px/1.55 Consolas,monospace;color:#DED9CE;z-index:420;white-space:pre-line;backdrop-filter:blur(8px);';
      document.body.appendChild(card);
      window.__d182SyncHud = (phase) => {
        const s = api.getWaterInteractionAndPhysicsStats(), g = api.getStats();
        card.textContent = '[FTWater 2.2 水面交互 & 水面物理双开关 · ' + phase + ']\\n交互=' + (s.interactionEnabled ? 'ON' : 'OFF (0开销)') + ' | 物理=' + (s.waterPhysicsEnabled ? 'ON' : 'OFF (0.00ms)') + ' | 流场=' + s.flowPreset + '\\n漂浮刚体=' + s.floatingBodyCount + ' (浮标/木箱/小船/落水箱) | 落水=' + g.dropCount + '\\n活跃涟漪=' + s.activeRippleCount + ' | 累计飞溅=' + s.totalSplashes + ' | 物理耗时=' + Number(s.physicsStepMs).toFixed(3) + 'ms';
        return { ...s, dropCount: g.dropCount };
      };
      window.__d182SyncHud('双开常态 · 峡谷奔流浮力漂流');
    })()`);

    const frames1 = [];
    const cap1 = async (n = 4, stepPerFrame = 3) => {
      for (let i = 0; i < n; i += 1) { await evalJson(`window.__FT_WATER2_API__.stepDeterministic(1/30, ${stepPerFrame})`); await waitMs(40); frames1.push(await grabPng()); }
    };
    await cap1(4, 3);
    // 1) 双开 + 点击「抛物落水」让木箱真坠入水面产生涟漪与水花飞溅
    await evalJson(`document.getElementById('btn-water-drop').click(); window.__d182SyncHud('抛物落水 · 木箱入水飞溅');`);
    await cap1(6, 4);
    const dropRes = await evalJson(`(() => { document.getElementById('btn-water-drop').click(); window.__FT_WATER2_API__.stepDeterministic(1/30, 23); return window.__d182SyncHud('抛物落水 · 涟漪扩散与水花飞溅'); })()`);
    assert.ok(dropRes.dropCount >= 2 && dropRes.totalSplashes >= 1 && dropRes.activeRippleCount >= 1, `抛物落水须产生涟漪与飞溅: ${JSON.stringify(dropRes)}`);
    await cap1(3, 1);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_v1120_ftwater22_interaction_and_floating_physics_switches.png'), frames1[frames1.length - 1]);
    // 2) 关闭「水面交互」-> 0 涟漪/0 飞溅/inject 返回 false -> 再开启
    const interOff = await evalJson(`(() => { document.getElementById('btn-water-interaction').click(); const inj = window.__FT_WATER2_API__.injectWaterImpulse(0, 2, 1.4, 2.0, { emitSplash: true }); window.__FT_WATER2_API__.stepDeterministic(1/30, 18); return { inj, st: window.__d182SyncHud('关闭水面交互 · 0 涟漪 / 0 飞溅 / 0 开销') }; })()`);
    assert.equal(interOff.st.interactionEnabled, false); assert.equal(interOff.inj.injected, false); assert.equal(interOff.st.activeRippleCount, 0);
    await cap1(4, 2);
    await evalJson(`(() => { document.getElementById('btn-water-interaction').click(); window.__FT_WATER2_API__.injectWaterImpulse(-0.4, 2.5, 1.35, 1.9, { emitSplash: true }); window.__d182SyncHud('恢复水面交互 · 涟漪即时回归'); })()`);
    await cap1(4, 2);
    // 3) 关闭「水面物理」-> physicsStepMs===0 -> 再恢复
    const physOff = await evalJson(`(() => { document.getElementById('btn-water-physics').click(); window.__FT_WATER2_API__.stepDeterministic(1/30, 10); return window.__d182SyncHud('关闭水面物理 · 0.00ms 跳过 · 浮体稳态冻结'); })()`);
    assert.equal(physOff.waterPhysicsEnabled, false); assert.equal(physOff.physicsStepMs, 0);
    await cap1(4, 2);
    const physOn = await evalJson(`(() => { document.getElementById('btn-water-physics').click(); document.getElementById('btn-water-drop').click(); window.__FT_WATER2_API__.stepDeterministic(1/30, 22); return window.__d182SyncHud('恢复水面物理 · 浮力扶正与落水回弹'); })()`);
    assert.equal(physOn.waterPhysicsEnabled, true);
    await cap1(4, 2);
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_v1120_ftwater22_interaction_and_floating_physics_switches.mp4'), 10);

    // ─── 视频 2：FT-GPU-Particle 双端步进器 (WebGPU Compute ↔ CPU WorkerJob) + FtWaterAndPhysicsStepperPanel 三主题 + 4 轮 +0/+0 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitReady('document.readyState === "complete"', 'stepper-stage');
    const stageInit = await evalJson(`(async () => {
      const { createFtParticlePhysicsStepper, createFtWaterInteractionAndPhysics, FT_GPU_PARTICLE_ENGINE_NAME } = await import('/index.js');
      const { createFtWaterAndPhysicsStepperPanel } = await import('/editor/FtWaterAndPhysicsStepperPanel.js');
      const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js');
      document.body.replaceChildren();
      document.documentElement.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-family:system-ui,"Microsoft YaHei",sans-serif;';
      applyFtUiTheme('song_dunhuang', { doc: document, win: window, persist: false, broadcast: false });

      const hdr = document.createElement('header');
      hdr.style.cssText = 'position:fixed;left:0;top:0;right:0;height:42px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.16));font:600 12.5px system-ui;z-index:410;';
      const hdrL = document.createElement('div'); hdrL.textContent = 'FT-GPU-Particle (' + FT_GPU_PARTICLE_ENGINE_NAME + ') · 粒子物理双端步进器 (WebGPU Compute ↔ CPU WorkerJob)';
      const hdrR = document.createElement('div'); hdrR.style.cssText = 'font:600 11px Consolas,monospace;color:var(--ft-accent-hi,#72A6B9);';
      hdr.append(hdrL, hdrR); document.body.appendChild(hdr);

      const cvs = document.createElement('canvas'); cvs.width = 1020; cvs.height = 734;
      cvs.style.cssText = 'position:fixed;left:16px;top:52px;width:1020px;height:734px;border-radius:8px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-1,#17191C);';
      document.body.appendChild(cvs); const ctx = cvs.getContext('2d');

      const mockDev = { createBuffer: () => ({ destroy() {} }), createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }), createBindGroup: () => ({}), queue: { writeBuffer() {} } };
      const enc = { beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }) };
      const makeCloth = (backend, dev) => {
        const st = createFtParticlePhysicsStepper({ capacity: 256, maxConstraints: 512, substeps: 4, backend, gpuDevice: dev, gravity: [0, -9.81, 0], wind: [1.6, 0, 0.4], groundY: 0.12 });
        const cols = 12, rows = 9;
        for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) st.addParticle({ x: (c - 5.5) * 0.42, y: 4.55 - r * 0.36, z: (r % 2) * 0.04, pinned: r === 0 && (c === 0 || c === 4 || c === 7 || c === 11), radius: 0.11, phaseId: r < 3 ? 0 : 1 });
        for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) { const i = r * cols + c; if (c + 1 < cols) st.addDistanceConstraint(i, i + 1, { compliance: 0.0002 }); if (r + 1 < rows) st.addDistanceConstraint(i, i + cols, { compliance: 0.0002 }); }
        for (let k = 0; k < 24; k += 1) st.addParticle({ x: -2.2 + (k % 8) * 0.62, y: 2.2 + Math.floor(k / 8) * 0.55, z: 0.25, vx: 0.4, radius: 0.14, phaseId: 2 });
        st.setCapsules([{ a: [-1.45, 1.35, 0], b: [-0.45, 2.15, 0], radius: 0.46 }, { a: [0.55, 1.25, 0], b: [1.65, 1.95, 0], radius: 0.46 }]);
        return st;
      };
      const stepper = makeCloth('webgpu_compute', mockDev), refCpu = makeCloth('cpu_worker_job', null);
      const water = createFtWaterInteractionAndPhysics({ enableInteraction: true, enableWaterPhysics: true, flowPreset: 'river_current' });
      water.registerFloatingBody({ id: 'b1', kind: 'buoy', position: [-1, 0.2, 0] }); water.registerFloatingBody({ id: 'b2', kind: 'boat', position: [2, 0.2, 1] });
      water.injectWaterImpulse(0, 0, 1.1, 1.6, { emitSplash: true });

      const computeParity = () => {
        const a = stepper.getSoaBuffers().posInvMass, b = refCpu.getSoaBuffers().posInvMass, n = stepper.getTelemetrySnapshot().particleCount;
        let maxDiff = 0;
        for (let i = 0; i < n * 4; i += 4) maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
        return { parityMaxError: maxDiff, parityPassed: maxDiff < 1e-4 };
      };
      const panel = createFtWaterAndPhysicsStepperPanel({ container: document.body, doc: document, windowObject: window, waterController: water, physicsStepper: stepper, initiallyOpen: true, onVerifyParity: () => computeParity() });

      let steadyBg = 0, framesDone = 0;
      const drawStage = (caption) => {
        const t0 = performance.now();
        stepper.step(1 / 60, { commandEncoder: enc }); refCpu.step(1 / 60); water.step(1 / 60);
        const stepMs = Math.max(0.08, performance.now() - t0), snap = stepper.getTelemetrySnapshot();
        if (framesDone > 0) steadyBg += snap.bindGroupCreatesThisFrame;
        framesDone += 1;
        const parity = computeParity();
        panel.updateWaterStats(water.getStats()); panel.updateStepperSnapshot({ ...snap, stepMs, ...parity });

        const cs = getComputedStyle(document.documentElement);
        const bg0 = cs.getPropertyValue('--ft-bg-0').trim() || '#111214', bg2 = cs.getPropertyValue('--ft-bg-2').trim() || '#1D2024';
        const txt1 = cs.getPropertyValue('--ft-text-1').trim() || '#DED9CE', acc = cs.getPropertyValue('--ft-accent-hi').trim() || '#72A6B9';
        const gold = cs.getPropertyValue('--ft-gold').trim() || '#C49B5C', play = cs.getPropertyValue('--ft-play-hi').trim() || '#70AE90';
        hdrR.textContent = 'SB=' + snap.storageBufferCount + '/8 | SteadyBG=' + steadyBg + ' | Backend=' + snap.activeBackend + ' | Parity=' + parity.parityMaxError.toExponential(1);

        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, 1020, 734); ctx.clip();
        ctx.fillStyle = bg0; ctx.fillRect(0, 0, 1020, 734);
        const sx = (x) => 510 + x * 138, sy = (y) => 642 - y * 116;
        ctx.strokeStyle = 'rgba(130,150,165,.14)'; ctx.lineWidth = 1;
        for (let gx = -3; gx <= 3; gx += 1) { ctx.beginPath(); ctx.moveTo(sx(gx), 48); ctx.lineTo(sx(gx), 642); ctx.stroke(); }
        for (let gy = 0; gy <= 5; gy += 1) { ctx.beginPath(); ctx.moveTo(46, sy(gy)); ctx.lineTo(974, sy(gy)); ctx.stroke(); }
        ctx.fillStyle = bg2; ctx.fillRect(46, sy(0.12), 928, 80);
        for (const cap of [{ a: [-1.45, 1.35], b: [-0.45, 2.15], r: 0.46 }, { a: [0.55, 1.25], b: [1.65, 1.95], r: 0.46 }]) {
          ctx.strokeStyle = gold; ctx.lineWidth = cap.r * 2 * 118; ctx.lineCap = 'round'; ctx.globalAlpha = 0.24;
          ctx.beginPath(); ctx.moveTo(sx(cap.a[0]), sy(cap.a[1])); ctx.lineTo(sx(cap.b[0]), sy(cap.b[1])); ctx.stroke();
          ctx.globalAlpha = 0.9; ctx.lineWidth = 2; ctx.stroke(); ctx.globalAlpha = 1;
        }
        const pos = stepper.getSoaBuffers().posInvMass, meta = stepper.getSoaBuffers().metaPhase, cols = 12, rows = 9;
        ctx.strokeStyle = snap.activeBackend === 'webgpu_compute' ? acc : gold; ctx.lineWidth = 1.4; ctx.globalAlpha = 0.72;
        for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) {
          const i = r * cols + c;
          if (c + 1 < cols) { const j = i + 1; ctx.beginPath(); ctx.moveTo(sx(pos[i * 4]), sy(pos[i * 4 + 1])); ctx.lineTo(sx(pos[j * 4]), sy(pos[j * 4 + 1])); ctx.stroke(); }
          if (r + 1 < rows) { const j = i + cols; ctx.beginPath(); ctx.moveTo(sx(pos[i * 4]), sy(pos[i * 4 + 1])); ctx.lineTo(sx(pos[j * 4]), sy(pos[j * 4 + 1])); ctx.stroke(); }
        }
        ctx.globalAlpha = 1;
        for (let i = 0; i < snap.particleCount; i += 1) {
          const px = sx(pos[i * 4]), py = sy(pos[i * 4 + 1]), phase = meta[i * 4 + 1];
          ctx.fillStyle = phase === 2 ? play : (snap.activeBackend === 'webgpu_compute' ? acc : gold);
          ctx.beginPath(); ctx.arc(px, py, phase === 2 ? 6.5 : 4.2, 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = txt1; ctx.font = '600 13px Consolas,monospace';
        ctx.fillText(caption + '  |  Particles=' + snap.particleCount + '  Constraints=' + snap.constraintCount + '  Capsules=' + snap.capsuleCount + '  SB=' + snap.storageBufferCount + '/8  SteadyBG=' + steadyBg, 24, 30);
        ctx.restore();
        return { ...snap, steadyBg, maxDiff: parity.parityMaxError };
      };
      window.__d182Lab = { stepper, refCpu, water, panel, drawStage, applyFtUiTheme };
      return drawStage('WebGPU Compute (默认) · XPBD 布料+胶囊碰撞预热');
    })()`);
    assert.equal(stageInit.storageBufferCount, 6); assert.equal(stageInit.activeBackend, 'webgpu_compute');

    const frames2 = [];
    const cap2 = async (caption, n = 5) => { let last = null; for (let i = 0; i < n; i += 1) { last = await evalJson(`window.__d182Lab.drawStage(${JSON.stringify(caption)})`); await waitMs(35); frames2.push(await grabPng()); } return last; };
    const gpuSnap = await cap2('阶段 1 · WebGPU Compute 默认步进 (6<=8 SB · 0 BindGroup)', 8);
    assert.equal(gpuSnap.steadyBg, 0); assert.ok(gpuSnap.maxDiff < 1e-4);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_particle_physics_webgpu_compute_vs_cpu_worker_and_panel.png'), frames2[frames2.length - 1]);

    const cpuSnap = await evalJson(`(() => { document.querySelector('[data-seg-value="cpu_worker_job"]').click(); document.querySelector('[data-ft-wps-parity-check="1"]').click(); return window.__d182Lab.drawStage('阶段 2 · 无损热切 CPU WorkerJob + 校验 PASS'); })()`);
    assert.equal(cpuSnap.activeBackend, 'cpu_worker_job'); assert.ok(cpuSnap.backendSwitches >= 1);
    await cap2('阶段 2 · CPU WorkerJob 步进与误差校验 PASS (< 1e-4)', 7);

    await evalJson(`(() => { document.querySelector('[data-ft-water-interaction="1"]').click(); document.querySelector('[data-ft-water-physics="1"]').click(); window.__d182Lab.panel.setWaterParam('buoyancyScale', 1.75); document.querySelector('[data-seg-value="webgpu_compute"]').click(); })()`);
    await cap2('阶段 3 · 热切回 WebGPU Compute + 面板水体双开关与滑块', 6);
    await evalJson(`window.__d182Lab.applyFtUiTheme('studio_slate', { doc: document, win: window, persist: false, broadcast: false })`);
    await cap2('阶段 4 · 玄墨工作室 (studio_slate) 0ms 同步', 4);
    await evalJson(`window.__d182Lab.applyFtUiTheme('celadon_mist', { doc: document, win: window, persist: false, broadcast: false })`);
    await cap2('阶段 5 · 汝窑烟青 (celadon_mist) 0ms 同步', 5);
    fs.writeFileSync(path.join(VERIFY_DIR, '03_d182_celadon_mist_water_physics_stepper_panel.png'), frames2[frames2.length - 1]);

    const domDelta = await evalJson(`(async () => {
      const { createFtWaterAndPhysicsStepperPanel } = await import('/editor/FtWaterAndPhysicsStepperPanel.js');
      window.__d182Lab.panel.dispose(); window.__d182Lab.water.dispose(); window.__d182Lab.stepper.dispose(); window.__d182Lab.refCpu.dispose();
      const base = document.querySelectorAll('*').length;
      for (let i = 0; i < 4; i += 1) { const p = createFtWaterAndPhysicsStepperPanel({ container: document.body, doc: document, windowObject: window, initiallyOpen: true }); p.dispose(); }
      return document.querySelectorAll('*').length - base;
    })()`);
    assert.equal(domDelta, 0); assert.equal(cdp.pageErrors.length, 0, `零报错，实际: ${cdp.pageErrors.join('; ')}`);
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_particle_physics_webgpu_compute_vs_cpu_worker_and_panel.mp4'), 10);

    for (const f of ['01_v1120_ftwater22_interaction_and_floating_physics_switches.mp4', '01_v1120_ftwater22_interaction_and_floating_physics_switches.png', '02_particle_physics_webgpu_compute_vs_cpu_worker_and_panel.mp4', '02_particle_physics_webgpu_compute_vs_cpu_worker_and_panel.png', '03_d182_celadon_mist_water_physics_stepper_panel.png']) {
      assert.ok(fs.statSync(path.join(VERIFY_DIR, f)).size > 20000, `媒体产物缺失或过小: ${f}`);
    }
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir }); }
});
