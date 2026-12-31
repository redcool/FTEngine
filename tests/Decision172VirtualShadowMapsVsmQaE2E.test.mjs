// Decision172VirtualShadowMapsVsmQaE2E.test.mjs — 决策 #172 Wave 2 红军终验与双支 1440×810 H.264 MP4 录屏（<=370L）。
// 覆盖：1) VSM/BlendTree/LayerMask 根导出(0 静态引 editor) + docs:check/docs:build + 4 轮 +0/+0 + --release 0 B 剥离 docs/&editor/；
//       2) 隔离无锁 Dawn WebGPU Chromium 实录 2 支 MP4 + 3 高清图（Atlas↔VSM 16K² 对比 + 页表可视化平移/动态 >80% 命中率 + 离线帮助站 file:// 验证）。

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
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd172-verify');
const HELP_SITE_DIR = path.join(ENGINE_ROOT, 'tmp', 'help-docs');

function decodePngMeanLum(buf, x0 = 300, y0 = 110, x1 = 1140, y1 = 720) {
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d172-mp4-'));
  try {
    frames.forEach((b, idx) => fs.writeFileSync(path.join(tmpDir, `f_${String(idx + 1).padStart(3, '0')}.png`), b));
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(tmpDir, 'f_%03d.png'), '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', outMp4Path], { stdio: 'pipe' });
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
}

test('D172-QA-01: VSM/BlendTree 根导出(0静态引editor) + docs:check/docs:build + 边界审计 + --release 0 B 剥离', async () => {
  // 1. 根导出与 package.json scripts/exports 完备性
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.equal(/from\s+['"]\.\/editor/.test(indexSrc), false, 'FTEngine/index.js 严禁静态引 editor/');
  for (const sym of [
    'VSM_SHADOW_MODES', 'VSM_VIRTUAL_RESOLUTION', 'VSM_PAGE_SIZE', 'VSM_CLIPMAP_LEVELS',
    'normalizeVsmShadowMode', 'createFtVirtualShadowMapAllocator', 'createWebGpuVirtualShadowMapPass',
    'WGSL_VSM_PAGE_REQUEST_COMPUTE', 'WGSL_VSM_PAGE_COPY_SHADER', 'WGSL_VSM_SHADOW_SAMPLER_HELPER',
    'FT_BLEND_TREE_2D_MODES', 'createFtBlendTreeOutSlot', 'createFtBlendTree1D', 'createFtBlendTree2D',
    'FT_LAYER_BLEND_MODES', 'createFtAnimLayerMask', 'createFtAnimNotifyTrack', 'extractRootMotionDelta',
  ]) assert.ok(rootPkg[sym] !== undefined, `FTEngine/index.js 缺少根导出: ${sym}`);

  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.scripts['docs:build']?.includes('build-help-docs.mjs'));
  assert.ok(pkg.scripts['docs:check']?.includes('build-help-docs.mjs') && pkg.scripts['docs:check']?.includes('--check'));
  for (const k of ['./foundation/virtual-mesh/vsm-allocator', './foundation/virtual-mesh/vsm-wgsl', './foundation/virtual-mesh/vsm-pass', './animation/blend-tree', './animation/layer-mask']) {
    assert.ok(pkg.exports[k], `package.json exports 缺少 ${k}`);
  }

  // 2. 零非法 depth32float 拷贝 + 动画 BlendTree/LayerMask 极端边界防 NaN
  const vsmPassSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'foundation/virtual-mesh/WebGpuVirtualShadowMapPass.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
  assert.equal(vsmPassSrc.includes('copyTextureToTexture'), false, 'WebGpuVirtualShadowMapPass 严禁对 depth32float 调用局部 copyTextureToTexture');

  const bt1 = rootPkg.createFtBlendTree1D({ samples: [{ clip: 'Idle', threshold: 0, duration: 1 }, { clip: 'Run', threshold: 5, duration: 0.7 }] });
  const slot1 = rootPkg.createFtBlendTreeOutSlot(2);
  bt1.evaluate(NaN, NaN, slot1);
  assert.equal(Number.isFinite(slot1.weights[0]) && Number.isFinite(slot1.weights[1]), true, 'BlendTree1D 面对 NaN 不得产出 NaN');
  const bt2 = rootPkg.createFtBlendTree2D({ samples: [{ clip: 'Idle', x: 0, y: 0 }, { clip: 'Fwd', x: 0, y: 1 }] });
  const slot2 = rootPkg.createFtBlendTreeOutSlot(2);
  bt2.evaluate(NaN, Infinity, 0, slot2);
  assert.equal(Number.isFinite(slot2.weights[0]) && Number.isFinite(slot2.weights[1]), true, 'BlendTree2D 面对 NaN/Infinity 不得产出 NaN');

  // 3. 实跑 docs:check 与 docs:build 生成离线站点
  const chkOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(chkOut.includes('PASS') && chkOut.includes('断链: 0') && chkOut.includes('盘符泄漏: 0'));
  const bldOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs')], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(bldOut.includes('PASS') && fs.existsSync(path.join(HELP_SITE_DIR, 'index.html')));

  // 4. 跨仓 --release 0 B 物理剥离 docs/ & editor/ 且保留 VSM + BlendTree 运行期代码
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d172-qa-rel-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine/docs/plan'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine/editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine/foundation/virtual-mesh'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine/animation/state-machine'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { VSM_VIRTUAL_RESOLUTION } from './FTEngine/foundation/virtual-mesh/FtVirtualShadowMapAllocator.js'; import { createFtBlendTree1D } from './FTEngine/animation/state-machine/FtBlendTree.js'; console.log(VSM_VIRTUAL_RESOLUTION, typeof createFtBlendTree1D);\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/plan/ROADMAP.md'), path.join(src, 'FTEngine/docs/plan/ROADMAP.md'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtInspectorPanel.js'), path.join(src, 'FTEngine/editor/FtInspectorPanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'foundation/virtual-mesh/FtVirtualShadowMapAllocator.js'), path.join(src, 'FTEngine/foundation/virtual-mesh/FtVirtualShadowMapAllocator.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'animation/state-machine/FtBlendTree.js'), path.join(src, 'FTEngine/animation/state-machine/FtBlendTree.js'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd172-qa', productName: 'FTEngine D172', appIdentifier: 'com.feitu.d172qa', version: '0.21.0.0', semverVersion: '0.21.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/docs')), false);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/editor')), false);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/foundation/virtual-mesh/FtVirtualShadowMapAllocator.js')), true);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/animation/state-machine/FtBlendTree.js')), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

test('D172-QA-02: 隔离无锁 Dawn WebGPU Chromium 实录 2 支 1440×810 H.264 MP4 + 3 张高清图（0 Validation Error / 0 黑屏）', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '未找到隔离 Chromium/Edge 浏览器');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d172-chrome-'));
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
      source: `window.__FT_BG_CNT__=0;window.__FT_GPU_VAL_ERRS__=[];const h=()=>{if(typeof GPUDevice!=='undefined'&&!GPUDevice.prototype.__ftD172){const o=GPUDevice.prototype.createBindGroup;GPUDevice.prototype.createBindGroup=function(...a){window.__FT_BG_CNT__+=1;return o.apply(this,a);};GPUDevice.prototype.__ftD172=true;}if(typeof GPUAdapter!=='undefined'&&!GPUAdapter.prototype.__ftD172){const rd=GPUAdapter.prototype.requestDevice;GPUAdapter.prototype.requestDevice=async function(...a){const d=await rd.apply(this,a);d.addEventListener('uncapturederror',(e)=>window.__FT_GPU_VAL_ERRS__.push(e.error?.message||String(e)));return d;};GPUAdapter.prototype.__ftD172=true;}};h();setInterval(h,40);`,
    });

    const waitUntil = async (expr, ms = 45000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await cdp.eval(expr)) return true; } catch (e) { void e; } await waitMs(140); } return false; };
    const waitRaf = (n = 3) => cdp.eval(`new Promise((r) => { let k = ${n}; const s = () => (--k <= 0 ? r(1) : requestAnimationFrame(s)); requestAnimationFrame(s); })`);
    const snapBuf = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');

    // ═══ 视频 #1: 近景雕像特写 + 全景实时切换 Adaptive Atlas ↔ UE5 VSM 16K² (4 轮热切 + 稳态 0 BindGroup + 0 Dawn 报错) ═══
    const f1 = [], p1 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f1.push(b); return b; };
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${srvPort}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    assert.equal(await waitUntil(`Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`, 45000), true);
    await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__; a.setAutoOrbit(false); a.setSkyMode('sky1'); a.closeInspector(); a.closeOutliner();
      a.setCameraPose([-2.8, 4.8, -74.0], 15, 0.36, 0.28); a.statisticsPanel.open();
    })()`);
    await waitRaf(8);
    await waitMs(700);
    await waitRaf(4);

    // 4 轮 atlas_adaptive ↔ vsm_virtual 热切实证无报错无黑屏
    let cover1 = null;
    for (let r = 0; r < 4; r += 1) {
      await cdp.eval(`document.getElementById('btn-shadow-mode-atlas')?.click()`);
      await waitRaf(4);
      const bAt = await p1(r === 0 ? 4 : 1);
      assert.ok(decodePngMeanLum(bAt) > 25, `第 ${r + 1} 轮 Atlas 切回后不得黑屏`);

      await cdp.eval(`document.getElementById('btn-shadow-mode-vsm')?.click()`);
      await waitRaf(6);
      const bVsm = await p1(r === 0 ? 4 : (r === 3 ? 4 : 1));
      assert.ok(decodePngMeanLum(bVsm) > 25, `第 ${r + 1} 轮 VSM 切入后不得黑屏`);
      if (r === 3) cover1 = bVsm;
    }
    // VSM 稳态 15 帧零 createBindGroup 校验
    await waitRaf(6);
    const bg0 = await cdp.eval(`window.__FT_BG_CNT__`);
    await waitRaf(15);
    const vsmSteady = await cdp.eval(`({ bg: window.__FT_BG_CNT__, vsm: window.__FT_REAL_NANITE_API__.getVsmStats(), errs: window.__FT_GPU_VAL_ERRS__ })`);
    assert.deepEqual(vsmSteady.errs, [], `VSM 切换存在 Dawn GPU Validation Error: ${JSON.stringify(vsmSteady.errs)}`);
    assert.equal(vsmSteady.bg - bg0, 0, `VSM 稳态 createBindGroup 增量必须为 0, 实测 +${vsmSteady.bg - bg0}`);
    assert.ok(vsmSteady.vsm?.enabled && vsmSteady.vsm.virtualResolution === 16384 && vsmSteady.vsm.cacheHitRatePct >= 80, `VSM 稳态指标异常: ${JSON.stringify(vsmSteady.vsm)}`);

    // 拉远全景对照 Atlas ↔ VSM
    await cdp.eval(`window.__FT_REAL_NANITE_API__.setCameraPose([0.5, 7.0, -76.0], 34, 0.25, 0.34)`);
    await waitRaf(6); await p1(3);
    await cdp.eval(`document.getElementById('btn-shadow-mode-atlas')?.click()`);
    await waitRaf(5); await p1(3);
    await cdp.eval(`document.getElementById('btn-shadow-mode-vsm')?.click()`);
    await waitRaf(6); await p1(3);
    fs.writeFileSync(path.join(VERIFY_DIR, '01_atlas_vs_ue5_vsm_16k_crisp_shadow.png'), cover1);
    encodeFramesToMp4(f1, path.join(VERIFY_DIR, '01_atlas_vs_ue5_vsm_16k_crisp_shadow_compare.mp4'), 6);

    // ═══ 视频 #2: VSM 页表可视化 + 动态物体穿行 + 相机平移 (>80% 静态缓存命中率) + 4096²↔2048² 物理池切换 ═══
    const f2 = [], p2 = async (n = 2) => { const b = await snapBuf(); for (let i = 0; i < n; i += 1) f2.push(b); return b; };
    await cdp.eval(`(() => {
      const a = window.__FT_REAL_NANITE_API__; a.setCameraPose([-4.0, 5.2, -82.0], 22, 0.35, 0.32);
      a.setVsmDebugOverlay(true); document.getElementById('btn-shadow-dyn-caster')?.click();
    })()`);
    await waitRaf(10);
    await p2(3);

    let cover2 = null, minHitDuringPan = 100;
    for (let step = 0; step < 8; step += 1) {
      const px = -4.0 + step * 0.42;
      await cdp.eval(`window.__FT_REAL_NANITE_API__.setCameraPose([${px.toFixed(2)}, 5.2, -82.0], 22, 0.35, 0.32)`);
      await waitRaf(4);
      const fr = await p2(2);
      assert.ok(decodePngMeanLum(fr) > 20, `VSM 页表可视化第 ${step + 1} 步黑屏`);
      const st = await cdp.eval(`window.__FT_REAL_NANITE_API__.getVsmStats()`);
      assert.ok(st.renderedPagesThisFrame <= st.maxPagesPerFrame, `VSM 单帧脏页超预算: ${st.renderedPagesThisFrame}/${st.maxPagesPerFrame}`);
      if (step >= 2) minHitDuringPan = Math.min(minHitDuringPan, st.cacheHitRatePct);
      if (step === 4) cover2 = fr;
    }
    assert.ok(minHitDuringPan >= 80, `VSM 平移+动态穿行缓存命中率须 >=80%, 实测最低 ${minHitDuringPan}%`);

    // 4096² ↔ 2048² VSM 稀疏物理池热切实证
    const pool2k = await cdp.eval(`window.__FT_REAL_NANITE_API__.setVsmPhysicalPoolResolution(2048)`);
    assert.equal(pool2k.effectiveResolution, 2048);
    await waitRaf(6); await p2(3);
    const st2k = await cdp.eval(`window.__FT_REAL_NANITE_API__.getVsmStats()`);
    assert.equal(st2k.physicalPoolResolution, 2048); assert.equal(st2k.totalPhysicalPages, 256);

    const pool4k = await cdp.eval(`window.__FT_REAL_NANITE_API__.setVsmPhysicalPoolResolution(4096)`);
    assert.equal(pool4k.effectiveResolution, 4096);
    await waitRaf(6); await p2(3);
    const finalCheck = await cdp.eval(`({ vsm: window.__FT_REAL_NANITE_API__.getVsmStats(), errs: window.__FT_GPU_VAL_ERRS__ })`);
    assert.deepEqual(finalCheck.errs, [], `VSM 物理池热切存在 Dawn 报错: ${JSON.stringify(finalCheck.errs)}`);
    assert.equal(finalCheck.vsm.physicalPoolResolution, 4096); assert.equal(finalCheck.vsm.totalPhysicalPages, 1024);
    fs.writeFileSync(path.join(VERIFY_DIR, '02_vsm_page_cache_debug_pan_and_dynamic.png'), cover2);
    encodeFramesToMp4(f2, path.join(VERIFY_DIR, '02_vsm_page_cache_debug_camera_pan_and_dynamic.mp4'), 6);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.gpuWarnings, ...cdp.pageErrors, ...cdp.httpErrors], []);

    // ═══ 高清留档 #3: 离线帮助文档站点 file:// 协议零报错验证图 ═══
    cdp.resetErrors();
    const helpUrl = pathToFileURL(path.join(HELP_SITE_DIR, 'index.html')).href;
    await cdp.send('Page.navigate', { url: helpUrl });
    assert.equal(await waitUntil(`Boolean(document.querySelector('#ft-prose h1') && document.querySelectorAll('.ft-nav-link').length >= 40)`, 20000), true);
    await cdp.eval(`(() => { const lnk = Array.from(document.querySelectorAll('.ft-nav-link')).find((a) => a.textContent.includes('ROADMAP') || a.textContent.includes('路线图')); lnk?.click(); })()`);
    await waitMs(350);
    const helpCheck = await cdp.eval(`(() => ({ theme: document.documentElement.dataset.ftTheme, links: document.querySelectorAll('.ft-nav-link').length, title: document.querySelector('#ft-prose h1')?.textContent || '', toc: document.querySelectorAll('#ft-toc-list a').length }))()`);
    assert.ok(helpCheck.theme === 'song_dunhuang' && helpCheck.links >= 48 && helpCheck.title.length > 0 && helpCheck.toc >= 2, `离线帮助站校验失败: ${JSON.stringify(helpCheck)}`);
    const cover3 = await snapBuf();
    fs.writeFileSync(path.join(VERIFY_DIR, '03_offline_help_docs_site_file_protocol.png'), cover3);
    assert.deepEqual([...cdp.consoleErrors, ...cdp.pageErrors, ...cdp.httpErrors], []);
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc: chrome, devServerProc: srv, userDataDir });
  }
});
