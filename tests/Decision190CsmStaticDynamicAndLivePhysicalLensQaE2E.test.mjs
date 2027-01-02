// Decision190CsmStaticDynamicAndLivePhysicalLensQaE2E.test.mjs — 决策 #190 Wave 2 根导出/Reversed-Z精度/CSM真动静双层阴影 & v0920 3D物理透镜实时双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftTracker from '../physics/FtShadowMobilityTracker.js';
import * as ftCsmLayer from '../foundation/virtual-mesh/WebGpuVirtualMeshCsmStaticLayer.js';
import * as ftLensBind from '../world/camera/FtPhysicalLensBindingHelper.js';
import { reconstructLinearEyeDepthCpu } from '../foundation/post-process/WebGpuSimpleDofPass.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd190-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 8) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d190-mp4-'));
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

test('D190-QA-01: 根导出收口 + Reversed-Z 深度精确对齐 + 双零红线 + Power包引用说明 + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420 && !/from\s+['"]\.\/(editor|build-deploy|mcp)(\/|['"])/.test(indexSrc));
  for (const sub of ['./foundation/virtual-mesh/csm-static-layer', './physics/shadow-mobility-tracker', './world/camera/physical-lens-binding-helper']) {
    assert.ok(pkg.exports[sub], `package.json 缺少子路径导出 ${sub}`);
  }
  assert.equal(ftRoot.createFtShadowMobilityTracker, ftTracker.createFtShadowMobilityTracker);
  assert.equal(ftRoot.planCsmCascadeActions, ftCsmLayer.planCsmCascadeActions);
  assert.equal(ftRoot.createWebGpuVirtualMeshCsmStaticLayer, ftCsmLayer.createCsmStaticLayerResources);
  assert.equal(ftRoot.VM_INSTANCE_FLAG_DYNAMIC, 8);
  assert.equal(ftRoot.syncPhysicalLensExternalBindings, ftLensBind.syncPhysicalLensExternalBindings);

  // 1) Reversed-Z 与正向 Z 深度线性化精度 1:1 对齐 WebGpuSimpleDofPass（零 Uniform 扩容）
  for (const d of [0.0, 0.002, 0.041587, 0.25, 0.9999]) {
    const revLens = ftRoot.linearizePhysicalLensDepthCpu(d, 0.5, 6000, true);
    const revDof = reconstructLinearEyeDepthCpu(d, 0.5, 6000, true);
    assert.ok(Math.abs(revLens - revDof) < 1e-3, `Reversed-Z d=${d} 误差超标: ${revLens} vs ${revDof}`);
  }
  const fwdMid = ftRoot.linearizePhysicalLensDepthCpu(0.5, 0.5, 100, false);
  assert.ok(Math.abs(fwdMid - (0.5 * 100) / (100 - 0.5 * 99.5)) < 1e-4);
  const passRev = ftRoot.createWebGpuPhysicalLensPass({ backend: 'webgl2', reversedZ: true });
  assert.equal(passRev.getDiagnostics().reversedZ, true);
  assert.ok(passRev.getWebGl2Uniforms(1440, 810).uLensAberration[3] < 0, 'Reversed-Z 必须以负 zFar 编码传入着色器');
  passRev.setReversedZ(false);
  assert.ok(passRev.getWebGl2Uniforms(1440, 810).uLensAberration[3] > 0);
  passRev.dispose();

  // 2) 历史双零红线 + docs/Power包的引用说明.md + 0 外部商标 + editor 静态归零
  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true);
  assert.equal(audit.scan.totalFiles, 0); assert.equal(audit.scan.totalBareImports, 0); assert.equal(audit.scan.totalGlobalRefs, 0);
  const jsFiles = walkFiles(ENGINE_ROOT, new Set(['.js', '.mjs']), new Set(['.git', 'node_modules', 'tmp', '.trash', 'vendor', 'tests']));
  assert.deepEqual(jsFiles.filter((fp) => /catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(fs.readFileSync(fp, 'utf8'))).map((fp) => path.relative(ENGINE_ROOT, fp)), []);
  const powerDoc = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/Power包的引用说明.md'), 'utf8');
  assert.equal(/\b[A-Za-z]:\\/.test(powerDoc), false);
  const docsOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(docsOut.includes('PASS') && docsOut.includes('断链: 0') && docsOut.includes('盘符泄漏: 0'));
  const tmRe = new RegExp(['n', 'i', 'a', 'g', 'a', 'r', 'a'].join(''), 'i');
  const allText = walkFiles(ENGINE_ROOT, new Set(['.js', '.mjs', '.html', '.md', '.json', '.wgsl', '.glsl', '.css']), new Set(['.git', 'node_modules', 'tmp', '.trash', 'vendor']));
  assert.deepEqual(allText.filter((fp) => tmRe.test(fs.readFileSync(fp, 'utf8'))).map((fp) => path.relative(ENGINE_ROOT, fp)), []);
  let ih = 0, ec = 0, blue = 0; const ihTok = ['.', 'inner', 'HTML'].join('');
  for (const fp of walkFiles(path.join(ENGINE_ROOT, 'editor'), new Set(['.js']), new Set(['node_modules']))) {
    const s = fs.readFileSync(fp, 'utf8');
    if (s.includes(ihTok)) ih += 1;
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(s)) ec += 1;
    if (path.basename(fp) !== 'FtUiTokens.js' && /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa/i.test(s)) blue += 1;
  }
  assert.equal(ih, 0); assert.equal(ec, 0); assert.equal(blue, 0);

  // 3) 跨仓 ReleaseBundleAuditor：--release 保新运行期核且 0 B 剥离 editor/build-deploy/docs
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d190-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/foundation/virtual-mesh', 'FTEngine/physics', 'FTEngine/world/camera', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { createFtShadowMobilityTracker } from './FTEngine/physics/FtShadowMobilityTracker.js'; console.log(typeof createFtShadowMobilityTracker);\n");
    for (const f of ['foundation/virtual-mesh/WebGpuVirtualMeshCsmStaticLayer.js', 'physics/FtShadowMobilityTracker.js', 'world/camera/FtPhysicalLensBindingHelper.js', 'editor/FtSceneOutlinerPanel.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/Power包的引用说明.md'), path.join(src, 'FTEngine/docs/Power包的引用说明.md'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd190-rel', productName: 'D190', appIdentifier: 'com.feitu.d190', version: '0.39.0.0', semverVersion: '0.39.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of ['physics/FtShadowMobilityTracker.js', 'foundation/virtual-mesh/WebGpuVirtualMeshCsmStaticLayer.js']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D190-QA-02: 隔离无锁 WebGPU Chromium 实录双支 1440×810 MP4 + 3 高清图（v0920 CSM真动静双层阴影 & 3D物理透镜实时渲染）', { timeout: 180000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d190-e2e-'));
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
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Console.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    const evalJson = async (expr) => { const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ': ' + (r.exceptionDetails.exception?.description || '')); return r.result?.value; };
    const grabPng = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const waitReady = async (expr, label, timeoutMs = 45000) => { const t0 = Date.now(); while (Date.now() - t0 < timeoutMs) { if (await evalJson(expr)) return; await waitMs(150); } throw new Error(`超时: ${label}`); };
    const waitRaf = (n = 4) => evalJson(`new Promise((r) => { let k = ${n}; const f = () => (--k <= 0 ? r(true) : requestAnimationFrame(f)); requestAnimationFrame(f); })`);
    const mouseDrag = async (x0, y0, x1, y1, framesOut) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0, button: 'none', buttons: 0 }); await waitMs(35);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 }); await waitMs(45);
      for (let s = 1; s <= 5; s += 1) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + ((x1 - x0) * s) / 5, y: y0 + ((y1 - y0) * s) / 5, button: 'left', buttons: 1 });
        await waitRaf(2); framesOut.push(await grabPng());
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1 }); await waitRaf(2);
    };

    // ─── 视频 1：真实 WebGPU v0920 相机静止 + 大纲徽章非0 + 拖动态 Cube 影随物动(静0重绘) + 休眠0DC + Static重绘 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    await waitReady("Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')", 'v0920-webgpu-ready', 45000);
    await evalJson(`(() => {
      const a = window.__FT_REAL_NANITE_API__; a.setAutoOrbit(false); a.setSkyMode('sky1'); a.setHudVisible(false);
      a.setCameraPose([0.8, 7.2, -50.0], 24, 0.28, 0.36); a.openOutliner(); a.openInspector();
      const ol = document.querySelector('.ft-outl-win'); if (ol) { ol.style.left = '14px'; ol.style.right = 'auto'; ol.style.top = '54px'; ol.style.width = '286px'; ol.style.height = '732px'; }
      const ip = document.querySelector('.ft-insp-win'); if (ip) { ip.style.left = 'auto'; ip.style.right = '14px'; ip.style.top = '164px'; ip.style.width = '328px'; ip.style.maxHeight = '624px'; }
    })()`);
    await waitRaf(8);
    const frames1 = [], cap1 = async (n = 2) => { for (let i = 0; i < n; i += 1) { await waitRaf(2); frames1.push(await grabPng()); } };

    // 1) 验证大纲标题栏计数徽章真实非 0 且搜索态显示 命中/总数
    const badgeInfo = await evalJson(`(() => {
      const b = document.querySelector('.ft-outl-win .ft-pframe-badge'), inp = document.querySelector('.ft-outl-search');
      const totalTxt = b?.textContent?.trim() || '0';
      inp.value = 'Lucy'; inp.dispatchEvent(new Event('input', { bubbles: true }));
      const filtTxt = b?.textContent?.trim() || '0';
      inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true }));
      return { total: Number(totalTxt), totalTxt, filtTxt, restored: b?.textContent?.trim() || '0' };
    })()`);
    assert.ok(badgeInfo.total >= 15, `大纲徽章须真实非 0，实得: ${badgeInfo.totalTxt}`);
    assert.ok(badgeInfo.filtTxt.includes(`/${badgeInfo.total}`), `搜索态须显 命中/总数，实得: ${badgeInfo.filtTxt}`);
    await cap1(2);

    // 2) 新建 Cube_01（默认 Dynamic），记录初始 CSM 统计并真实鼠标拖动 X/Y 轴
    const cube = await evalJson(`(() => {
      const a = window.__FT_REAL_NANITE_API__;
      a.editorMenuRegistry.triggerItem('scene_spawn_cube'); a.setGizmoMode('translate');
      const sel = a.getSelected(), tr = a.getInstanceTransform(sel.id);
      return { slot: sel.id, pos: tr?.position, isStatic: tr?.isStatic };
    })()`);
    assert.equal(cube.isStatic, false, '新建动态 Cube_01 默认须为 Dynamic');
    await waitRaf(6); await cap1(2);
    const csmPre = await evalJson('window.__FT_REAL_NANITE_API__.getCsmStats()');
    const readAxis = (hex) => evalJson(`(() => {
      const ln = document.querySelector('#gizmo-overlay line[stroke="${hex}"]'); if (!ln) return null;
      const x1 = Number(ln.getAttribute('x1')), y1 = Number(ln.getAttribute('y1')), x2 = Number(ln.getAttribute('x2')), y2 = Number(ln.getAttribute('y2'));
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      return { sx: x1 + dx * 0.72, sy: y1 + dy * 0.72, ex: x1 + dx * 0.72 + (dx / len) * 115, ey: y1 + dy * 0.72 + (dy / len) * 115 };
    })()`);
    const axX = await readAxis('#ef4444'); assert.ok(axX);
    await mouseDrag(axX.sx, axX.sy, axX.ex, axX.ey, frames1);
    const axY = await readAxis('#22c55e'); assert.ok(axY);
    await mouseDrag(axY.sx, axY.sy, axY.ex, axY.ey, frames1);
    const afterDyn = await evalJson(`({ pos: window.__FT_REAL_NANITE_API__.getInstanceTransform(${cube.slot})?.position, csm: window.__FT_REAL_NANITE_API__.getCsmStats() })`);
    assert.ok(Math.abs(afterDyn.pos[0] - cube.pos[0]) > 0.35 && Math.abs(afterDyn.pos[1] - cube.pos[1]) > 0.35);
    assert.equal(afterDyn.csm.staticRenders, csmPre.staticRenders, `拖动态 Cube 期间静态 CSM 必须 0 重绘: ${csmPre.staticRenders} -> ${afterDyn.csm.staticRenders}`);
    assert.ok(afterDyn.csm.dynamicOnlyRenders > csmPre.dynamicOnlyRenders, `拖动态 Cube 期间动态层必须更新: ${csmPre.dynamicOnlyRenders} -> ${afterDyn.csm.dynamicOnlyRenders}`);

    // 3) 停手静止数帧实锤进入休眠跳过态（lastRenderedCascades === 0）
    await waitRaf(8);
    const csmSleep = await evalJson('window.__FT_REAL_NANITE_API__.getCsmStats()');
    assert.equal(csmSleep.lastRenderedCascades, 0, `停手静止须进入 0 Shadow DC 休眠态，实得 ${csmSleep.lastRenderedCascades}`);
    assert.ok(csmSleep.fullSkips > afterDyn.csm.fullSkips);
    await cap1(2);

    // 4) Inspector 勾选 Static 再拖动 X 轴 -> 实锤自动触发 invalidateStaticShadows() 重绘静态层
    await evalJson(`(() => { const chk = document.querySelector('input[data-ft-go-static="1"]'); chk.checked = true; chk.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitRaf(4);
    const csmAfterToggle = await evalJson('window.__FT_REAL_NANITE_API__.getCsmStats()');
    const axX2 = await readAxis('#ef4444'); assert.ok(axX2);
    await mouseDrag(axX2.sx, axX2.sy, axX2.sx - (axX2.ex - axX2.sx) * 0.6, axX2.sy - (axX2.ey - axX2.sy) * 0.6, frames1);
    const csmAfterStaticDrag = await evalJson('window.__FT_REAL_NANITE_API__.getCsmStats()');
    assert.ok(csmAfterStaticDrag.staticRenders > csmAfterToggle.staticRenders, `拖动已勾选 Static 物体必须触发静态层重绘: ${csmAfterToggle.staticRenders} -> ${csmAfterStaticDrag.staticRenders}`);
    await cap1(2);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_v0920_csm_static_dynamic_split_live_drag_shadow_and_badge.png'), frames1[frames1.length - 1]);
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_v0920_csm_static_dynamic_split_live_drag_shadow_and_badge.mp4'), 8);

    // ─── 视频 2：真实 WebGPU v0920 3D 大峡谷实机物理透镜（小孔 ↔ Panini / 50mm 宽银幕散景+色散 / 14mm 鱼眼 / 狙击镜 Eyebox）───
    await evalJson(`(() => {
      const a = window.__FT_REAL_NANITE_API__;
      a.closeOutliner(); a.clearDynamic(); a.setPreset('eye'); a.setAutoOrbit(false);
      a.selectCameraById('scene_camera'); a.openInspector();
      const ip = document.querySelector('.ft-insp-win'); if (ip) { ip.style.left = 'auto'; ip.style.right = '14px'; ip.style.top = '164px'; ip.style.width = '334px'; ip.style.maxHeight = '624px'; }
      a.setPhysicalLensState('scene_camera', { cameraType: 'pinhole' });
    })()`);
    await waitRaf(6);
    const frames2 = [];
    const cap2 = async (n = 4) => { for (let i = 0; i < n; i += 1) { await waitRaf(2); frames2.push(await grabPng()); } };
    const sampleImgMean = (buf) => { let s = 0; for (let i = 64; i < buf.length; i += 97) s += buf[i]; return s; };

    await cap2(4); // 阶段 0：经典小孔 FTCamera 基线（enabled === false，0 额外开销）
    const pinBuf = frames2[frames2.length - 1];
    assert.equal(await evalJson('window.__FT_REAL_NANITE_API__.getPhysicalLensPassDiagnostics().enabled'), false);

    // 阶段 1..4：热切 FTPhysicalLensCamera 4 大预设在真实 WebGPU 3D 大峡谷实时生效（Lucy 雕像正对狙击镜准心）
    const lensModes = [
      { presetId: '24mm_wide_panini', lensModel: 'panini', focalLengthMm: 24, fStop: 4.0, focusDistanceM: 21, paniniCompression: 0.85, distortionK1: -0.06, chromaticAberration: 0.14, localLensMode: 'none' },
      { presetId: '50mm_anamorphic_cinema', lensModel: 'pinhole', focalLengthMm: 50, fStop: 1.4, focusDistanceM: 21, anamorphicRatio: 2.0, catsEyeVignette: 0.58, chromaticAberration: 0.48, distortionK1: -0.08, localLensMode: 'none' },
      { presetId: '14mm_fisheye_dome', lensModel: 'fisheye', focalLengthMm: 14, fStop: 4.0, focusDistanceM: 21, distortionK1: -0.46, chromaticAberration: 0.36, catsEyeVignette: 0.48, localLensMode: 'none' },
      { presetId: 'sniper_scope_lens', lensModel: 'pinhole', focalLengthMm: 135, fStop: 2.8, focusDistanceM: 21, catsEyeVignette: 0.55, chromaticAberration: 0.28, localLensMode: 'sniper_scope', localLensRadius: 0.38, scopeMagnification: 4.0, eyeboxParallax: [0.18, -0.08] },
    ];
    for (let mi = 0; mi < lensModes.length; mi += 1) {
      await evalJson(`(() => {
        const a = window.__FT_REAL_NANITE_API__;
        a.setPhysicalLensState('scene_camera', { cameraType: 'physical_lens', physicalLens: ${JSON.stringify(lensModes[mi])} });
        a.selectCameraById('scene_camera');
        const body = document.querySelector('.ft-insp-win .ft-pframe-body'); if (body) body.scrollTop = body.scrollHeight;
      })()`);
      await waitRaf(6); await cap2(5);
      if (mi === 1) fs.writeFileSync(path.join(VERIFY_DIR, '02_v0920_live_physical_lens_panini_anamorphic_sniper_3d.png'), frames2[frames2.length - 1]);
      if (mi === 3) fs.writeFileSync(path.join(VERIFY_DIR, '03_d190_v0920_live_sniper_scope_eyebox_and_inspector.png'), frames2[frames2.length - 1]);
    }
    const sniperBuf = frames2[frames2.length - 1];
    assert.notEqual(sampleImgMean(pinBuf), sampleImgMean(sniperBuf), '物理透镜切狙击镜后真实 3D 视口像素必须显著变化');
    const lensDiag = await evalJson('window.__FT_REAL_NANITE_API__.getPhysicalLensPassDiagnostics()');
    assert.equal(lensDiag.enabled, true);
    assert.equal(lensDiag.pass.reversedZ, true);
    assert.ok(lensDiag.pass.dispatchCount >= 12, `真实 WebGPU 物理透镜须持续派发，实得 ${lensDiag.pass.dispatchCount}`);
    assert.equal(lensDiag.pass.steadyStateBindGroupCreations, 0, '稳态物理透镜 Pass 须 0 BindGroup 创建');

    // 阶段 5：切回经典小孔 FTCamera 零开销恢复 + 4 轮 +0/+0 验证
    await evalJson(`window.__FT_REAL_NANITE_API__.setPhysicalLensState('scene_camera', { cameraType: 'pinhole' })`);
    await waitRaf(5); await cap2(3);
    assert.equal(await evalJson('window.__FT_REAL_NANITE_API__.getPhysicalLensPassDiagnostics().enabled'), false);
    const passLeak = await evalJson(`(async () => {
      const { createWebGpuPhysicalLensPass } = await import('/rendering/post-process/WebGpuPhysicalLensPass.js');
      for (let i = 0; i < 4; i += 1) { const p = createWebGpuPhysicalLensPass({ backend: 'webgl2', reversedZ: true }); p.execute({ width: 640, height: 360 }); p.dispose(); if (p.getDiagnostics().allocatedGpuResources !== 0) return -1; }
      return 0;
    })()`);
    assert.equal(passLeak, 0);
    assert.equal(cdp.gpuWarnings.length, 0, `Dawn WebGPU 须 0 验证告警，实得: ${cdp.gpuWarnings.join('; ')}`);
    assert.equal(cdp.pageErrors.length, 0, `真机全流程须 0 pageErrors: ${cdp.pageErrors.join('; ')}`);

    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_v0920_live_physical_lens_panini_anamorphic_sniper_3d.mp4'), 6);
    for (const f of [
      '01_v0920_csm_static_dynamic_split_live_drag_shadow_and_badge.mp4',
      '01_v0920_csm_static_dynamic_split_live_drag_shadow_and_badge.png',
      '02_v0920_live_physical_lens_panini_anamorphic_sniper_3d.mp4',
      '02_v0920_live_physical_lens_panini_anamorphic_sniper_3d.png',
      '03_d190_v0920_live_sniper_scope_eyebox_and_inspector.png',
    ]) assert.ok(fs.statSync(path.join(VERIFY_DIR, f)).size > 20000, `媒体产物缺失或过小: ${f}`);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir }); }
});
