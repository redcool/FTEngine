// Decision171ShadowFoundationSplitAndWebGl2QaE2E.test.mjs — 决策 #171 Wave 2 红军终验与双支 1440×810 H.264 MP4 录屏（<=360L）。
// 覆盖：1) Dawn depth32float 规范合规 scissored 深度恢复 + 根导出(0 静态引 editor) + KCC/InputBuffer 极端边界 + docs/plan 48/48 与 --release 0 B；
//       2) 隔离无锁 Chromium 实录 2 支 MP4 + 3 高清图（WebGPU 4K↔2K + 动态阴影球 staticRedraws===0 0 Dawn 报错无黑屏；WebGL2 CSM 3↔1 退化 + 8 切片局部阴影）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  SafeCdpClient, findIsolatedBrowserExe, findFreePort,
  waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer,
} from './_shared/FtTestCdpHelper.mjs';
import * as rootPkg from '../index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd171-verify');

function decodePngMeanLum(buf, x0 = 320, y0 = 120, x1 = 1120, y1 = 720) {
  let off = 8, w = 0, h = 0; const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off), t = buf.toString('ascii', off + 4, off + 8);
    if (t === 'IHDR') { w = buf.readUInt32BE(off + 8); h = buf.readUInt32BE(off + 12); }
    else if (t === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
    else if (t === 'IEND') break;
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), bpp = Math.round(raw.length / h - 1) / w, st = w * bpp, p = new Uint8Array(st);
  const paeth = (a, b, c) => { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c); };
  let lumSum = 0, n = 0;
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (st + 1)], r0 = y * (st + 1) + 1, cur = new Uint8Array(st);
    for (let i = 0; i < st; i += 1) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = p[i], c = i >= bpp ? p[i - bpp] : 0, v = raw[r0 + i];
      cur[i] = (f === 1 ? v + a : f === 2 ? v + b : f === 3 ? v + ((a + b) >> 1) : f === 4 ? v + paeth(a, b, c) : v) & 255;
    }
    p.set(cur);
    if (y >= y0 && y < y1 && (y % 4 === 0)) {
      for (let x = x0; x < x1; x += 4) { lumSum += 0.299 * cur[x * bpp] + 0.587 * cur[x * bpp + 1] + 0.114 * cur[x * bpp + 2]; n += 1; }
    }
  }
  return lumSum / Math.max(1, n);
}

function encodeFramesToMp4(frames, outMp4Path, fps = 6) {
  fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d171-mp4-'));
  try {
    frames.forEach((b, idx) => fs.writeFileSync(path.join(tmpDir, `f_${String(idx + 1).padStart(3, '0')}.png`), b));
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(tmpDir, 'f_%03d.png'), '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', outMp4Path], { stdio: 'pipe' });
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
}

test('D171-QA-01: Dawn depth32float 规范修复审计 + 根导出(0 静态引 editor) + KCC/InputBuffer 极端防 NaN + docs/plan 与 --release 0 B', async () => {
  // 1. 核验 WebGpuAdditionalLightShadowPass 已彻底消除 depth32float 局部 copyTextureToTexture，改用 scissored RenderPass
  const passSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js'), 'utf8');
  const passNoC = passSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
  assert.equal(passNoC.includes('copyTextureToTexture'), false, '严禁对 depth32float 执行局部 copyTextureToTexture');
  assert.ok(passSrc.includes('WGSL_SHADOW_ATLAS_TILE_COPY_SHADER') && passSrc.includes('textureLoad(srcStaticDepthAtlas'));
  assert.ok(passSrc.split(/\r?\n/).length <= 360, `WebGpuAdditionalLightShadowPass 行数超限: ${passSrc.split(/\r?\n/).length}`);

  // 2. 根导出收口（严禁静态引入 editor/）与 package.json 子路径
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.equal(/from\s+['"]\.\/editor/.test(indexSrc), false, 'FTEngine/index.js 严禁静态引 editor/');
  for (const sym of [
    'FT_SHADOW_TIER_POLICY', 'resolveAdaptiveShadowAtlasResolution', 'getShadowTierSpec', 'selectWebGl2LocalShadowLights',
    'testCasterIntersectsShadowTile', 'createFtShadowStaticDynamicCache', 'WGSL_SHADOW_ATLAS_TILE_COPY_SHADER',
    'createKccSweepFromColliders', 'createFtKinematicCharacterController', 'createFtPhysicsJobStepper',
    'FT_GAMEPAD_PROFILES', 'detectGamepadProfile', 'applyRadialDeadzoneCurve', 'createFtGamepadAndHapticsAdapter',
    'FT_INPUT_REBIND_STORAGE_KEY', 'createFtInputBuffer', 'createFtInputRebindStore',
  ]) assert.ok(rootPkg[sym] !== undefined, `FTEngine/index.js 缺少根导出: ${sym}`);
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  for (const k of ['./foundation/virtual-mesh/shadow-tier', './foundation/virtual-mesh/shadow-cache', './physics/kcc', './physics/job-stepper', './input/gamepad', './input/buffer-rebind']) {
    assert.ok(pkg.exports[k], `package.json exports 缺少 ${k}`);
  }

  // 3. KCC 极端斜坡(89°) / dt=0 / NaN / Infinity 防 NaN + InputBuffer NaN/边界守门
  const steepSweep = rootPkg.createKccSweepFromColliders([{ kind: 'slope', point: [0, 0, 0], normal: [-Math.sin(89 * Math.PI / 180), Math.cos(89 * Math.PI / 180), 0] }]);
  const kcc = rootPkg.createFtKinematicCharacterController({ position: [NaN, 1.2, Infinity], collideFn: steepSweep });
  kcc.moveAndSlide([Infinity, -NaN, 2.0], 0);
  kcc.moveAndSlide([5.0, -9.8, 0], NaN);
  for (let i = 0; i < 8; i += 1) kcc.moveAndSlide([3.0, -9.8, 0], 1 / 60);
  assert.equal(kcc.getPosition().every(Number.isFinite), true, `KCC 极端输入出现 NaN: ${kcc.getPosition()}`);
  assert.equal(kcc.getGroundState().isGrounded, false, '89° 近垂直崖壁不得判定 grounded');

  const ib = rootPkg.createFtInputBuffer({ defaultWindowMs: 150, nowProvider: () => 5000 });
  ib.press('roll', NaN, NaN);
  assert.equal(ib.hasBuffered('roll', 5100), true);
  assert.equal(ib.consume('roll', NaN), true);
  ib.press('roll', 5000);
  assert.equal(ib.hasBuffered('roll', 5200), false);

  // 4. docs/plan 4 文件 + docs-manifest.json 零孤儿零断链 + --release 0 B 物理剥离 docs/ & editor/
  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), 'utf8'));
  assert.ok(manifest.documents.length >= 48, `docs-manifest 文档数异常: ${manifest.documents.length}`);
  for (const f of ['README.md', 'ROADMAP.md', 'NEXT_PLANS.md', 'COMPLETED_MILESTONES.md']) {
    assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'docs/plan', f)), true);
  }
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d171-qa-rel-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine/docs/plan'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine/editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine/physics'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { createFtKinematicCharacterController } from './FTEngine/physics/FtKinematicCharacterController.js'; console.log(typeof createFtKinematicCharacterController);\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/plan/ROADMAP.md'), path.join(src, 'FTEngine/docs/plan/ROADMAP.md'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtInspectorPanel.js'), path.join(src, 'FTEngine/editor/FtInspectorPanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'physics/FtKinematicCharacterController.js'), path.join(src, 'FTEngine/physics/FtKinematicCharacterController.js'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd171-qa', productName: 'FTEngine D171', appIdentifier: 'com.feitu.d171qa', version: '0.20.1.0', semverVersion: '0.20.1', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/docs')), false);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/editor')), false);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/physics/FtKinematicCharacterController.js')), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

test('D171-QA-02: 隔离无锁 Chromium 实录 2 支 1440×810 H.264 MP4 + 3 张高清图（0 Dawn 报错无黑屏）', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '未找到隔离 Chromium/Edge 浏览器');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d171-chrome-'));
  let srv = null, chrome = null, cdp = null;
  try {
    srv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples/dev-server.mjs'), '--port', String(srvPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
    await waitHttpOk(`http://127.0.0.1:${srvPort}/__ft_health`, 15000);
    chrome = spawn(browserExe, [`--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`, '--no-first-run', '--no-default-browser-check', '--headless=new', '--window-size=1440,810', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--disable-frame-rate-limit', '--disable-gpu-vsync', 'about:blank'], { stdio: 'ignore' });
    cdp = new SafeCdpClient(await waitForCdpPageWsUrl(cdpPort, 20000));
    await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__FT_BG_CNT__=0;window.__FT_GPU_VAL_ERRS__=[];const h=()=>{if(typeof GPUDevice!=='undefined'&&!GPUDevice.prototype.__ftD171){const o=GPUDevice.prototype.createBindGroup;GPUDevice.prototype.createBindGroup=function(...a){window.__FT_BG_CNT__+=1;return o.apply(this,a);};GPUDevice.prototype.__ftD171=true;}if(typeof GPUAdapter!=='undefined'&&!GPUAdapter.prototype.__ftD171){const rd=GPUAdapter.prototype.requestDevice;GPUAdapter.prototype.requestDevice=async function(...a){const d=await rd.apply(this,a);d.addEventListener('uncapturederror',(e)=>window.__FT_GPU_VAL_ERRS__.push(e.error?.message||String(e)));return d;};GPUAdapter.prototype.__ftD171=true;}};h();setInterval(h,40);`,
    });

    const waitUntil = async (expr, ms = 45000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await cdp.eval(expr)) return true; } catch (e) { void e; } await waitMs(140); } return false; };
    const waitRaf = (n = 3) => cdp.eval(`new Promise((r) => { let k = ${n}; const s = () => (--k <= 0 ? r(1) : requestAnimationFrame(s)); requestAnimationFrame(s); })`);
    const snapBuf = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');

    // ═══ 视频 #1: WebGPU v0920 4096²↔2048² 热切(4轮) + 开启「动态阴影测试体」连续巡游 30 帧 (staticRedraws===0 / 0 Dawn 报错 / 非黑屏) ═══
    const f1 = [], p1 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f1.push(b); return b; };
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${srvPort}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    assert.equal(await waitUntil(`Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`, 45000), true);
    await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__; a.setAutoOrbit(false); a.setSkyMode('sky1'); a.activateLocalShadowPreset();
      a.addDirectionalLight({ label: 'DirFill_2', elevationDeg: 38, azimuthDeg: -120, color: [0.45, 0.78, 1.0], intensity: 2.2 });
      a.closeInspector(); a.closeOutliner();
      a.setCameraPose([-4.0, 5.2, -82.0], 20, 0.35, 0.32); a.statisticsPanel.open();
    })()`);
    await waitRaf(8);

    // 4 轮 4096² ↔ 2048² 热切换实测
    let cover1 = null;
    for (let r = 0; r < 4; r += 1) {
      const s2k = await cdp.eval(`(() => { const r = window.__FT_REAL_NANITE_API__.setShadowAtlasResolution(2048); return r.effectiveResolution; })()`);
      assert.equal(s2k, 2048);
      await waitRaf(4);
      const b2k = await p1(r === 0 ? 3 : 1);
      assert.ok(decodePngMeanLum(b2k) > 25, '2048² 热切后视口不得黑屏');
      const s4k = await cdp.eval(`(() => { const r = window.__FT_REAL_NANITE_API__.setShadowAtlasResolution(4096); return r.effectiveResolution; })()`);
      assert.equal(s4k, 4096);
      await waitRaf(4);
      const b4k = await p1(r === 0 ? 3 : 1);
      assert.ok(decodePngMeanLum(b4k) > 25, '4096² 热切后视口不得黑屏');
      if (r === 3) cover1 = b4k;
    }
    fs.writeFileSync(path.join(VERIFY_DIR, '01_webgpu_shadow_4k_2k_compare.png'), cover1);

    // 开启「动态阴影测试体」：先静待静态烘焙稳定，再连续巡游 30+ 帧实锤 staticRedrawsDelta===0 / dynamicOverlayDraws>0 / 0 BindGroup / 0 Dawn 报错 / 非黑屏
    await cdp.eval(`document.getElementById('btn-shadow-dyn-caster')?.click()`);
    await waitRaf(6);
    const snap0 = await cdp.eval(`({ sa: window.__FT_REAL_NANITE_API__.getShadowAtlasStats(), bg: window.__FT_BG_CNT__ })`);
    let cover2 = null;
    for (let k = 0; k < 10; k += 1) {
      await waitRaf(3);
      const fr = await p1(2);
      assert.ok(decodePngMeanLum(fr) > 25, `动态阴影巡游第 ${k + 1} 段出现黑屏!`);
      if (k === 5) cover2 = fr;
    }
    const snap1 = await cdp.eval(`({ sa: window.__FT_REAL_NANITE_API__.getShadowAtlasStats(), bg: window.__FT_BG_CNT__, gpuErrs: window.__FT_GPU_VAL_ERRS__ })`);
    assert.deepEqual(snap1.gpuErrs, [], `Dawn WebGPU Validation Error 未清零: ${JSON.stringify(snap1.gpuErrs)}`);
    assert.equal(snap1.sa.staticRedraws - snap0.sa.staticRedraws, 0, `动态巡游 30 帧期间 staticRedraws 增量必须为 0: ${snap0.sa.staticRedraws} -> ${snap1.sa.staticRedraws}`);
    assert.ok(snap1.sa.dynamicOverlayDraws > snap0.sa.dynamicOverlayDraws, `dynamicOverlayDraws 必须递增: ${snap0.sa.dynamicOverlayDraws} -> ${snap1.sa.dynamicOverlayDraws}`);
    assert.ok(snap1.sa.staticTileRestorePasses > snap0.sa.staticTileRestorePasses, `必须走规范 scissored 深度恢复: ${snap0.sa.staticTileRestorePasses} -> ${snap1.sa.staticTileRestorePasses}`);
    assert.equal(snap1.bg - snap0.bg, 0, `动静分离 30 帧稳态 createBindGroup 增量必须为 0, 实测 +${snap1.bg - snap0.bg}`);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_webgpu_static_dynamic_split_orb.png'), cover2);
    encodeFramesToMp4(f1, path.join(VERIFY_DIR, '01_webgpu_shadow_4k_2k_and_static_dynamic_split.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);

    // ═══ 视频 #2: WebGL2 演示页 CSM 3→1→3 实时退化 + 4点光/8聚光/10溢出 8 切片封顶渲染 ═══
    cdp.resetErrors();
    const f2 = [], p2 = async (n = 3) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f2.push(b); return b; };
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${srvPort}/examples/v0690-warmup-csm-vram-audio-demo.html` });
    assert.equal(await waitUntil(`Boolean(window.__v0690Demo && window.__v0690Demo.getCsmStats()?.activeCascadeCount === 3)`, 30000), true);
    await waitRaf(6);
    const b3c = await p2(4);
    assert.ok(decodePngMeanLum(b3c) > 20, 'WebGL2 3 级 CSM 首帧不得黑屏');

    // CSM 3 -> 1 实时退化（能量守恒）
    const d1 = await cdp.eval(`(() => { document.getElementById('btn-csm1')?.click(); return window.__v0690Demo.getCsmStats(); })()`);
    assert.equal(d1.activeCascadeCount, 1); assert.equal(d1.isDegradedToSingleCascade, true);
    assert.ok(Math.abs(d1.activeIntensitySum - d1.totalIntensity) < 1e-4, `退化 1 级联须能量守恒: ${JSON.stringify(d1)}`);
    await waitRaf(6); await p2(4);

    // 恢复 3 级联
    const d3 = await cdp.eval(`(() => { document.getElementById('btn-csm3')?.click(); return window.__v0690Demo.getCsmStats(); })()`);
    assert.equal(d3.activeCascadeCount, 3); assert.equal(d3.isDegradedToSingleCascade, false);
    await waitRaf(5); await p2(3);

    // 4 点光 (8 切片) -> 8 聚光 (8 切片) -> 10 聚光溢出严格封顶 8 切片 (丢弃 2 灯)
    const r4p = await cdp.eval(`(() => { document.getElementById('btn-local-4pt')?.click(); return window.__v0690Demo.getLocalShadowStats(); })()`);
    assert.equal(r4p.usedShadowSlices, 8); assert.equal(r4p.droppedShadowLightCount, 0);
    await waitRaf(5); await p2(4);

    const r8s = await cdp.eval(`(() => { document.getElementById('btn-local-8sp')?.click(); return window.__v0690Demo.getLocalShadowStats(); })()`);
    assert.equal(r8s.usedShadowSlices, 8); assert.equal(r8s.droppedShadowLightCount, 0);
    await waitRaf(5);
    const cover3 = await p2(5);
    assert.ok(decodePngMeanLum(cover3) > 20, 'WebGL2 8 切片局部阴影渲染不得黑屏');

    const r10 = await cdp.eval(`window.__v0690Demo.applyLocalShadowPreset('10overflow')`);
    assert.equal(r10.usedSlices, 8); assert.equal(r10.droppedShadowLights, 2);
    await waitRaf(5); await p2(4);

    fs.writeFileSync(path.join(VERIFY_DIR, '03_webgl2_csm_degrade_and_8slice_local_shadows.png'), cover3);
    encodeFramesToMp4(f2, path.join(VERIFY_DIR, '02_webgl2_csm_degrade_1cascade_and_8local_shadows.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc: chrome, devServerProc: srv, userDataDir });
  }
});
