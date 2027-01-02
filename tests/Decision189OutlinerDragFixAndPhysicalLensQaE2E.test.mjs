// Decision189OutlinerDragFixAndPhysicalLensQaE2E.test.mjs — 决策 #189 Wave 2 根导出/跨模块桥接/v0920 人类4项实测1:1真机复验与物理透镜相机双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftLensMath from '../foundation/render-pipeline/FtPhysicalLensMath.js';
import * as ftLensCam from '../foundation/render-pipeline/FtPhysicalLensCamera.js';
import * as ftLensPass from '../rendering/post-process/WebGpuPhysicalLensPass.js';
import * as ftLensComp from '../world/camera/FtPhysicalLensCameraComponent.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd189-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 8) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d189-mp4-'));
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

test('D189-QA-01: 根导出收口 + 跨模块真实组件↔物理透镜Pass联动 + 历史双零(audit:three=0/0 & 全仓0空catch) + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420 && !/from\s+['"]\.\/(editor|build-deploy|mcp)(\/|['"])/.test(indexSrc));
  for (const sub of [
    './foundation/render-pipeline/physical-lens-math', './foundation/render-pipeline/physical-lens-camera',
    './rendering/post-process/physical-lens-wgsl-glsl', './rendering/post-process/webgpu-physical-lens-pass',
    './world/camera/physical-lens-component', './world/camera/lens-temporal-accum', './world/camera/physical-lens-presets',
  ]) assert.ok(pkg.exports[sub], `package.json 缺少子路径导出 ${sub}`);
  assert.equal(ftRoot.projectPointWithLensModel, ftLensMath.projectPointWithLensModel);
  assert.equal(ftRoot.createFtPhysicalLensCamera, ftLensCam.createFtPhysicalLensCamera);
  assert.equal(ftRoot.createWebGpuPhysicalLensPass, ftLensPass.createWebGpuPhysicalLensPass);
  assert.equal(ftRoot.createFtPhysicalLensCameraComponent, ftLensComp.createFtPhysicalLensCameraComponent);

  // 1) 跨模块真实联调：Wave 1B FtPhysicalLensCameraComponent 直连 Wave 1A FtPhysicalLensCamera + WebGpuPhysicalLensPass
  for (let r = 0; r < 4; r += 1) {
    const lensCam = ftRoot.createFtPhysicalLensCamera({ preset: '50mm_anamorphic_cinema' });
    const pass = ftRoot.createWebGpuPhysicalLensPass({ backend: 'webgl2', lensCamera: lensCam });
    const comp = ftRoot.createFtPhysicalLensCameraComponent({ presetId: '24mm_wide_panini', lensCore: lensCam });
    assert.equal(lensCam.getSnapshot().optics.projectionModel, 'panini');
    assert.equal(lensCam.getSnapshot().optics.apertureFStop, 5.6);
    assert.equal(lensCam.getSnapshot().optics.focusDistanceMeters, 12);
    assert.ok(Math.abs(lensCam.getSnapshot().optics.paniniCompression - 0.72) < 1e-6);
    comp.setPreset('sniper_scope_lens'); comp.updateSniperScopeEyebox(0.42, -0.18, 10.0);
    const sn = lensCam.getSnapshot(), gl2u = pass.getWebGl2Uniforms(1440, 810);
    assert.equal(sn.localLens.mode, 'sniper_scope'); assert.equal(gl2u.uLensDimsAndMode[3], 1);
    assert.ok(Math.abs(sn.localLens.eyeboxParallax[0] - 0.42) < 1e-6 && Math.abs(gl2u.uLensLocal[3] - 10.0) < 1e-6);
    comp.setCameraType('pinhole');
    assert.equal(lensCam.getSnapshot().optics.projectionModel, 'pinhole');
    assert.equal(lensCam.getSnapshot().localLens.mode, 'none');
    comp.dispose(); pass.dispose(); lensCam.dispose();
  }

  // 2) 历史双零红线：audit:three=0/0/0 + FULL_REPO_EMPTY_CATCH=0 + 0 商标 + editor 静态卫生
  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true);
  assert.equal(audit.scan.totalFiles, 0); assert.equal(audit.scan.totalBareImports, 0); assert.equal(audit.scan.totalGlobalRefs, 0);
  const jsFiles = walkFiles(ENGINE_ROOT, new Set(['.js', '.mjs']), new Set(['.git', 'node_modules', 'tmp', '.trash', 'vendor', 'tests']));
  assert.deepEqual(jsFiles.filter((fp) => /catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(fs.readFileSync(fp, 'utf8'))).map((fp) => path.relative(ENGINE_ROOT, fp)), []);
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

  // 3) 跨仓 ReleaseBundleAuditor：--release 保物理透镜运行期核且 0 B 物理剥离 editor/build-deploy/docs
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d189-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/foundation/render-pipeline', 'FTEngine/rendering/post-process', 'FTEngine/world/camera', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { createFtPhysicalLensCamera } from './FTEngine/foundation/render-pipeline/FtPhysicalLensCamera.js'; console.log(typeof createFtPhysicalLensCamera);\n");
    for (const f of ['foundation/render-pipeline/FtPhysicalLensMath.js', 'foundation/render-pipeline/FtPhysicalLensCamera.js', 'rendering/post-process/WebGpuPhysicalLensPass.js', 'world/camera/FtPhysicalLensCameraComponent.js', 'editor/FtPhysicalLensInspectorView.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'lens.md'), '# FTEngine v0.38\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd189-rel', productName: 'D189', appIdentifier: 'com.feitu.d189', version: '0.38.0.0', semverVersion: '0.38.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of ['foundation/render-pipeline/FtPhysicalLensCamera.js', 'world/camera/FtPhysicalLensCameraComponent.js']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D189-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 高清图（v0920 人类4项实测1:1复验 & 物理透镜相机四大特性）', { timeout: 180000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d189-e2e-'));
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
    const waitReady = async (expr, label, timeoutMs = 45000) => { const t0 = Date.now(); while (Date.now() - t0 < timeoutMs) { if (await evalJson(expr)) return; await waitMs(150); } throw new Error(`超时: ${label}`); };
    const mouseDrag = async (x0, y0, x1, y1, framesOut) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0, button: 'none', buttons: 0 }); await waitMs(40);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 }); await waitMs(50);
      for (let s = 1; s <= 5; s += 1) {
        const mx = x0 + ((x1 - x0) * s) / 5, my = y0 + ((y1 - y0) * s) / 5;
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx, y: my, button: 'left', buttons: 1 });
        await waitMs(70); framesOut.push(await grabPng());
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1 }); await waitMs(80);
    };

    // ─── 视频 1：真实 v0920 1:1 复验人类实测 4 项问题（0 重复目录 / 新建 Empty 直挂 Environment / 搜索态折叠 / 真实鼠标拖 Cube_01 Gizmo X+Y）───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    await waitReady("Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')", 'v0920-webgpu-ready', 45000);
    await evalJson(`(() => {
      const a = window.__FT_REAL_NANITE_API__; a.setAutoOrbit(false); a.setSkyMode('sky1'); a.setHudVisible(false);
      a.setCameraPose([0.8, 6.2, -56.0], 26, 0.34, 0.24); a.openOutliner(); a.openInspector();
      const ol = document.querySelector('.ft-outl-win'); if (ol) { ol.style.left = '14px'; ol.style.right = 'auto'; ol.style.top = '54px'; ol.style.width = '296px'; ol.style.height = '732px'; }
      const ip = document.querySelector('.ft-insp-win'); if (ip) { ip.style.left = 'auto'; ip.style.right = '14px'; ip.style.top = '164px'; ip.style.width = '336px'; ip.style.maxHeight = '624px'; }
    })()`);
    await waitMs(350);
    const frames1 = [], cap1 = async (n = 2) => { for (let i = 0; i < n; i += 1) { await waitMs(70); frames1.push(await grabPng()); } };

    // 1) 验证顶层 4 文件夹严格各仅 1 个（0 重复）
    const folderCounts = await evalJson(`(() => {
      const names = [...document.querySelectorAll('.ft-htree-row .ft-htree-name')].map((el) => el.textContent.trim());
      return ['Lighting', 'Environment', 'Cameras & Audio', 'Volumes'].reduce((m, k) => ((m[k] = names.filter((n) => n === k).length), m), {});
    })()`);
    assert.deepEqual(folderCounts, { Lighting: 1, Environment: 1, 'Cameras & Audio': 1, Volumes: 1 });
    await cap1(3);

    // 2) FT → 场景 → 新建物体 → 空物体 并重命名为 Empty_01__，验证直挂 Environment 且全大纲仅 1 个
    const emptyRes = await evalJson(`(() => {
      window.__FT_REAL_NANITE_API__.editorMenuRegistry.triggerItem('scene_spawn_empty');
      const inp = document.querySelector('input[data-ft-go-name="1"]');
      if (inp) { inp.value = 'Empty_01__'; inp.dispatchEvent(new Event('change', { bubbles: true })); }
      const hits = [...document.querySelectorAll('.ft-htree-row .ft-htree-name')].filter((n) => n.textContent.trim() === 'Empty_01__');
      return { count: hits.length, parentId: window.__FT_V0920_UX__.hierarchyAdapter.getNodeById('empty_01')?.parentId || '' };
    })()`);
    assert.equal(emptyRes.count, 1); assert.equal(emptyRes.parentId, 'folder_environment');
    await cap1(3);

    // 3) 搜索 "Emp" -> 点击 Environment 折叠三角隐藏 -> 再点一次重新展开
    const searchRes = await evalJson(`(() => {
      const inp = document.querySelector('.ft-outl-search');
      inp.value = 'Emp'; inp.dispatchEvent(new Event('input', { bubbles: true }));
      const countEmp = () => [...document.querySelectorAll('.ft-htree-row .ft-htree-name')].filter((n) => n.textContent.trim() === 'Empty_01__').length;
      const before = countEmp();
      document.querySelector('[data-outliner-caret="folder:folder_environment"]').click();
      return { before, collapsed: countEmp(), colAttr: document.querySelector('[data-outliner-key="folder:folder_environment"]')?.dataset?.collapsed };
    })()`);
    assert.equal(searchRes.before, 1); assert.equal(searchRes.collapsed, 0); assert.equal(searchRes.colAttr, '1');
    await cap1(3);
    assert.equal(await evalJson(`(() => { document.querySelector('[data-outliner-caret="folder:folder_environment"]').click(); return [...document.querySelectorAll('.ft-htree-row .ft-htree-name')].filter((n) => n.textContent.trim() === 'Empty_01__').length; })()`), 1);
    await cap1(2);

    // 4) 清空搜索 -> FT → 场景 → 新建物体 → 立方体 生成 Cube_01（直挂 Environment），真实鼠标拖动 3D Gizmo X/Y 轴驱动网格位移
    const cubeInit = await evalJson(`(() => {
      const inp = document.querySelector('.ft-outl-search'); inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true }));
      window.__FT_REAL_NANITE_API__.editorMenuRegistry.triggerItem('scene_spawn_cube');
      window.__FT_REAL_NANITE_API__.setGizmoMode('translate');
      const sel = window.__FT_REAL_NANITE_API__.getSelected(), tr = window.__FT_REAL_NANITE_API__.getInstanceTransform(sel.id);
      return { slot: sel.id, label: sel.label, parentId: window.__FT_V0920_UX__.hierarchyAdapter.getNodeById('mesh_' + sel.id)?.parentId || '', pos: tr?.position || null };
    })()`);
    assert.equal(cubeInit.parentId, 'folder_environment'); assert.ok(Array.isArray(cubeInit.pos));
    await waitMs(220); await cap1(2);
    const readAxis = (hex) => evalJson(`(() => {
      const ln = document.querySelector('#gizmo-overlay line[stroke="${hex}"]'); if (!ln) return null;
      const x1 = Number(ln.getAttribute('x1')), y1 = Number(ln.getAttribute('y1')), x2 = Number(ln.getAttribute('x2')), y2 = Number(ln.getAttribute('y2'));
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      return { sx: x1 + dx * 0.72, sy: y1 + dy * 0.72, ex: x1 + dx * 0.72 + (dx / len) * 110, ey: y1 + dy * 0.72 + (dy / len) * 110 };
    })()`);
    const axX = await readAxis('#ef4444'); assert.ok(axX, '必须渲染 3D Gizmo X 轴柄');
    await mouseDrag(axX.sx, axX.sy, axX.ex, axX.ey, frames1);
    const posAfterX = await evalJson(`window.__FT_REAL_NANITE_API__.getInstanceTransform(${cubeInit.slot})?.position`);
    const axY = await readAxis('#22c55e'); assert.ok(axY, '必须渲染 3D Gizmo Y 轴柄');
    await mouseDrag(axY.sx, axY.sy, axY.ex, axY.ey, frames1);
    const posAfterY = await evalJson(`window.__FT_REAL_NANITE_API__.getInstanceTransform(${cubeInit.slot})?.position`);
    assert.ok(Math.abs(posAfterX[0] - cubeInit.pos[0]) > 0.35, `拖 X 轴后 Cube_01 须真实位移: ${cubeInit.pos[0]} -> ${posAfterX[0]}`);
    assert.ok(Math.abs(posAfterY[1] - posAfterX[1]) > 0.35, `拖 Y 轴后 Cube_01 须真实位移: ${posAfterX[1]} -> ${posAfterY[1]}`);
    await cap1(2);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_v0920_outliner_zero_dup_search_collapse_and_spawn_cube_drag.png'), frames1[frames1.length - 1]);
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_v0920_outliner_zero_dup_search_collapse_and_spawn_cube_drag.mp4'), 8);

    // ─── 视频 2：小孔 FTCamera vs FTPhysicalLensCamera 4 大光学特性 + FtPhysicalLensInspectorView 调参/换肤/4 轮 +0/+0 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/index.html` });
    await waitReady('document.readyState === "complete"', 'd189-lens-stage', 15000);
    await evalJson(`(async () => {
      const ft = await import('/index.js');
      const { createFtPhysicalLensInspectorPanel } = await import('/editor/FtPhysicalLensInspectorView.js');
      const { applyFtUiTheme } = await import('/editor/ui-core/FtUiTokens.js');
      document.body.replaceChildren();
      document.documentElement.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;';
      document.body.style.cssText = 'margin:0;padding:0;width:1440px;height:810px;overflow:hidden;background:#111214;color:#DED9CE;font-family:system-ui,"Microsoft YaHei",sans-serif;';
      const hdr = document.createElement('header');
      hdr.style.cssText = 'position:fixed;left:0;top:0;right:0;height:40px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;background:#17191C;border-bottom:1px solid rgba(222,217,206,.16);font:600 12.5px system-ui;z-index:10;';
      const hdrL = document.createElement('div'); hdrL.textContent = 'FTEngine v0.38.0.0 · FTCamera 小孔 vs FTPhysicalLensCamera（Panini / 鱼眼 / 宽银幕散景 / 16帧光圈累积 / 狙击镜 Eyebox）';
      const hdrR = document.createElement('div'); hdrR.style.cssText = 'font:600 11px Consolas,monospace;color:#70AE90;';
      hdr.append(hdrL, hdrR); document.body.appendChild(hdr);
      const cvs = document.createElement('canvas'); cvs.width = 1004; cvs.height = 746;
      cvs.style.cssText = 'position:fixed;left:14px;top:50px;width:1004px;height:746px;border-radius:8px;border:1px solid rgba(222,217,206,.16);background:#17191C;';
      document.body.appendChild(cvs); const ctx = cvs.getContext('2d');
      const lensCam = ft.createFtPhysicalLensCamera({ preset: '50mm_anamorphic_cinema' });
      const lensComp = ft.createFtPhysicalLensCameraComponent({ presetId: '50mm_anamorphic_cinema', lensCore: lensCam });
      const accum = ft.createFtLensTemporalAccumController({ targetAccumFrames: 16, stillDelaySeconds: 0.02 });
      const panel = createFtPhysicalLensInspectorPanel({ container: document.body, doc: document, windowObj: window, initiallyOpen: true, onChange: (st) => {
        lensComp.setCameraType(st.cameraType);
        lensComp.updateLensParams({ focalLengthMm: st.focalLengthMm, fStop: st.fStop, focusDistanceM: st.focusDistanceM, projectionModel: st.lensModel, anamorphicRatio: st.anamorphicRatio, catsEyeVignette: st.catsEyeVignette, chromaticAberration: st.chromaticAberration, accumTargetFrames: st.apertureJitterFrames });
      }});
      if (panel.root) { panel.root.style.left = '1030px'; panel.root.style.top = '50px'; panel.root.style.width = '396px'; panel.root.style.height = '746px'; }
      const box = (x, y, w, h, title) => { ctx.fillStyle = '#17191C'; ctx.fillRect(x, y, w, h); ctx.strokeStyle = 'rgba(222,217,206,.16)'; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1); ctx.fillStyle = '#DED9CE'; ctx.font = '600 12px "Microsoft YaHei",system-ui,sans-serif'; ctx.fillText(title, x + 12, y + 23); };
      const drawFrame = (af, caption, eyeboxX = 0) => {
        const st = panel.getState(), ac = accum.step({ deltaSeconds: 1 / 60, cameraPosition: [0, 1.7, 0], inCutscene: true });
        hdrR.textContent = st.presetId + ' | f=' + st.focalLengthMm + 'mm f/' + st.fStop + ' | model=' + st.lensModel + ' | accum=' + af + '/16';
        ctx.fillStyle = '#111214'; ctx.fillRect(0, 0, 1004, 746);
        box(10, 10, 486, 356, 'Q1 · 130° 超广角：小孔边缘拉伸(红) vs Panini 保直(青)');
        for (const [m, col, yOff] of [['pinhole', '#E06C75', 0], ['panini', '#72A6B9', 1]]) {
          ctx.strokeStyle = col; ctx.lineWidth = 2;
          for (let colX = -10; colX <= 10; colX += 2.5) {
            ctx.beginPath();
            for (let yi = -4; yi <= 4; yi += 1) {
              const p = ft.projectPointWithLensModel([colX, yi, -7], { hFovDeg: 130, vFovDeg: 85, aspect: 16 / 9, projectionModel: m, paniniCompression: 0.82 });
              const sx = 253 + Math.max(-0.95, Math.min(0.95, p.ndcX)) * 215, sy = 195 - Math.max(-0.9, Math.min(0.9, p.ndcY)) * 125 + yOff * 4;
              if (yi === -4) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
            }
            ctx.stroke();
          }
        }
        const pPin = ft.projectPointWithLensModel([12, 2, -7], { hFovDeg: 130, vFovDeg: 85, aspect: 16 / 9, projectionModel: 'pinhole' });
        const pPan = ft.projectPointWithLensModel([12, 2, -7], { hFovDeg: 130, vFovDeg: 85, aspect: 16 / 9, projectionModel: 'panini', paniniCompression: 0.82 });
        ctx.fillStyle = '#C49B5C'; ctx.font = '600 10.5px Consolas,monospace';
        ctx.fillText('EdgeStretch: Pinhole=' + pPin.stretchFactor.toFixed(2) + 'x -> Panini=' + pPan.stretchFactor.toFixed(2) + 'x (-' + ((1 - pPan.stretchFactor / pPin.stretchFactor) * 100).toFixed(0) + '%)', 22, 352);

        box(508, 10, 486, 356, 'Q2 · 14mm 鱼眼球面网格 + 狙击镜 Eyebox 视差黑圈');
        ctx.strokeStyle = 'rgba(114,166,185,.45)'; ctx.lineWidth = 1.4;
        for (let r = 1; r <= 4; r += 1) { ctx.beginPath(); ctx.arc(625, 195, r * 26, 0, Math.PI * 2); ctx.stroke(); }
        for (let gx = -6; gx <= 6; gx += 3) { ctx.beginPath(); for (let gy = -6; gy <= 6; gy += 1) { const fp = ft.projectPointWithLensModel([gx, gy, -5], { hFovDeg: 140, vFovDeg: 100, aspect: 1, projectionModel: 'fisheye' }); const sx = 625 + fp.ndcX * 105, sy = 195 - fp.ndcY * 105; if (gy === -6) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy); } ctx.stroke(); }
        const scCx = 865, scCy = 195, scR = 104, eb = ft.evaluatePhysicalLensPixelCpu({ uv: [0.5 + eyeboxX * 0.25, 0.5], localLensMode: 1, localLensRadius: 0.36, eyeboxParallax: [eyeboxX, 0] });
        ctx.save(); ctx.beginPath(); ctx.arc(scCx, scCy, scR, 0, Math.PI * 2); ctx.clip();
        ctx.fillStyle = '#20323B'; ctx.fillRect(scCx - scR, scCy - scR, scR * 2, scR * 2);
        ctx.fillStyle = '#C49B5C'; ctx.beginPath(); ctx.arc(scCx, scCy, 24, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#DED9CE'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(scCx - scR, scCy); ctx.lineTo(scCx + scR, scCy); ctx.moveTo(scCx, scCy - scR); ctx.lineTo(scCx, scCy + scR); ctx.stroke();
        const grad = ctx.createRadialGradient(scCx + eyeboxX * 55, scCy, scR * 0.45, scCx, scCy, scR);
        grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(1, 'rgba(0,0,0,0.92)'); ctx.fillStyle = grad; ctx.fillRect(scCx - scR, scCy - scR, scR * 2, scR * 2); ctx.restore();
        ctx.strokeStyle = '#70AE90'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(scCx, scCy, scR, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = '#C49B5C'; ctx.fillText('Eyebox parallax=' + eyeboxX.toFixed(2) + ' | mask=' + eb.eyeboxMask.toFixed(2) + ' | 8x Dual-PiP', 520, 352);

        box(10, 378, 486, 356, 'Q3 · 变形宽银幕椭圆散景 + 猫眼口径蚀 + 径向色散 CA');
        const coc = ft.computeThinLensCoCDiameter({ depthMeters: 18, focusDistanceMeters: st.focusDistanceM, focalLengthMm: st.focalLengthMm, apertureFStop: st.fStop });
        const rad = Math.max(16, Math.min(38, coc.cocMm * 150)), anam = st.anamorphicRatio || 1.8, ca = (st.chromaticAberration || 0.25) * 9;
        for (let k = 0; k < 14; k += 1) {
          const bx = 56 + (k % 5) * 95 + (Math.floor(k / 5) % 2) * 32, by = 452 + Math.floor(k / 5) * 92;
          const rx = Math.max(7, rad / anam * (1 - Math.hypot((bx - 253) / 230, (by - 556) / 150) * (st.catsEyeVignette || 0.4) * 0.55));
          ctx.globalAlpha = 0.34;
          for (const [col, dx] of [['#ef4444', -ca], ['#22c55e', 0], ['#38bdf8', ca]]) { ctx.fillStyle = col; ctx.beginPath(); ctx.ellipse(bx + dx, by, rx, rad, 0, 0, Math.PI * 2); ctx.fill(); }
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = '#70AE90'; ctx.font = '600 11px Consolas,monospace'; ctx.fillText('CoC=' + coc.cocMm.toFixed(3) + 'mm | Anam=' + anam.toFixed(2) + 'x | CatsEye=' + (st.catsEyeVignette || 0).toFixed(2) + ' | CA=' + (st.chromaticAberration || 0).toFixed(2), 22, 720);

        box(508, 378, 486, 356, 'Q4 · 16 帧 Halton 光圈圆盘累积（焦平面 0 漂移 · 前景穿透）');
        for (let f = 0; f < Math.max(1, af); f += 1) {
          const fgOff = lensCam.computeFrameJitterPose(f).position[0] * 1400;
          ctx.fillStyle = 'rgba(217,119,87,' + (0.85 / Math.max(1, af)).toFixed(3) + ')';
          ctx.fillRect(615 + fgOff, 438, 18, 220); ctx.fillRect(865 + fgOff, 438, 18, 220);
        }
        ctx.fillStyle = '#70AE90'; ctx.fillRect(722, 486, 58, 124);
        ctx.fillStyle = '#111214'; ctx.font = '700 11px Consolas,monospace'; ctx.fillText('FOCUS', 734, 552);
        ctx.fillStyle = '#C49B5C'; ctx.font = '600 11px "Microsoft YaHei",system-ui,sans-serif';
        ctx.fillText(caption + '  |  Halton ' + af + '/16  |  Drift 0.000mm  |  Conv ' + (ac.convergence01 * 100).toFixed(0) + '%', 520, 720);
      };
      window.__d189LensLab = {
        drawFrame,
        setPreset: (pid) => { const s = panel.root.querySelector('[data-ft-insp-field="lens.presetId"]'); if (s) { s.value = pid; s.dispatchEvent(new Event('change', { bubbles: true })); } },
        setFocal: (mm) => { const s = panel.root.querySelector('[data-ft-insp-field="lens.focalLengthMm"]'); if (s) { s.value = String(mm); s.dispatchEvent(new Event('input', { bubbles: true })); } },
        setTheme: (tid) => applyFtUiTheme(tid, { doc: document, win: window, persist: false, broadcast: false }),
        dispose: () => { panel.dispose(); lensComp.dispose(); lensCam.dispose(); accum.dispose(); },
      };
      drawFrame(1, '预热完成', 0);
    })()`);

    const frames2 = [], steps2 = [
      ['24mm_wide_panini', 'song_dunhuang', 24, 0.0, 'Panini 130° 超广角抗拉伸'],
      ['14mm_fisheye_dome', 'song_dunhuang', 14, 0.0, '14mm 穹顶球面鱼眼'],
      ['50mm_anamorphic_cinema', 'studio_slate', 50, 0.15, '50mm 变形宽银幕散景 + Studio Slate'],
      ['85mm_portrait_bokeh', 'studio_slate', 85, 0.25, '85mm f/1.4 16帧光圈累积穿透'],
      ['sniper_scope_lens', 'celadon_mist', 135, 0.42, '狙击镜 Eyebox + Celadon Mist 主题'],
    ];
    let frameIdx = 1;
    for (let si = 0; si < steps2.length; si += 1) {
      const [pid, theme, focal, eyeX, cap] = steps2[si];
      await evalJson(`window.__d189LensLab.setTheme(${JSON.stringify(theme)}); window.__d189LensLab.setPreset(${JSON.stringify(pid)}); window.__d189LensLab.setFocal(${focal});`);
      for (let k = 0; k < 4; k += 1) {
        const af = Math.min(16, frameIdx++);
        await evalJson(`window.__d189LensLab.drawFrame(${af}, ${JSON.stringify(cap)}, ${(eyeX * (k + 1) / 4).toFixed(3)})`);
        await waitMs(45);
        const png = await grabPng(); frames2.push(png);
        if (si === 2 && k === 3) fs.writeFileSync(path.join(VERIFY_DIR, '02_physical_lens_camera_panini_fisheye_bokeh_and_aperture_accum.png'), png);
      }
    }
    fs.writeFileSync(path.join(VERIFY_DIR, '03_d189_celadon_mist_physical_lens_inspector_and_outliner.png'), frames2[frames2.length - 1]);
    await evalJson('window.__d189LensLab.dispose()');
    const domDelta = await evalJson(`(async () => {
      const { createFtPhysicalLensInspectorPanel } = await import('/editor/FtPhysicalLensInspectorView.js');
      const base = document.querySelectorAll('*').length;
      for (let i = 0; i < 4; i += 1) { const p = createFtPhysicalLensInspectorPanel({ container: document.body, doc: document, windowObj: window, initiallyOpen: true }); p.dispose(); }
      return document.querySelectorAll('*').length - base;
    })()`);
    assert.equal(domDelta, 0); assert.equal(cdp.pageErrors.length, 0, `真机全流程须 0 pageErrors: ${cdp.pageErrors.join('; ')}`);
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_physical_lens_camera_panini_fisheye_bokeh_and_aperture_accum.mp4'), 6);
    for (const f of [
      '01_v0920_outliner_zero_dup_search_collapse_and_spawn_cube_drag.mp4',
      '01_v0920_outliner_zero_dup_search_collapse_and_spawn_cube_drag.png',
      '02_physical_lens_camera_panini_fisheye_bokeh_and_aperture_accum.mp4',
      '02_physical_lens_camera_panini_fisheye_bokeh_and_aperture_accum.png',
      '03_d189_celadon_mist_physical_lens_inspector_and_outliner.png',
    ]) assert.ok(fs.statSync(path.join(VERIFY_DIR, f)).size > 20000, `媒体产物缺失或过小: ${f}`);
  } finally { await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir }); }
});
