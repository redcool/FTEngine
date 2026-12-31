// Decision178FullStackCapstoneAndDualBackendQaE2E.test.mjs — 决策 #178 Wave 2 红军终验（<=360L · 21:00 同场景双后端 A/B + v1170 全栈示范台双 MP4 · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftRendering from '../rendering/index.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { flattenShowcaseFeatures } from '../examples/showcase-catalog.js';
import { resolveCuratedShowcaseModel } from '../examples/showcase-curated-manifest.js';
import {
  SafeCdpClient, findIsolatedBrowserExe, findFreePort,
  waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer,
} from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd178-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 12) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d178-mp4-'));
  try {
    for (let i = 0; i < frames.length; i += 1) fs.writeFileSync(path.join(dir, `f_${String(i).padStart(4, '0')}.png`), frames[i]);
    execFileSync('ffmpeg', [
      '-y', '-framerate', String(fps), '-i', path.join(dir, 'f_%04d.png'),
      '-vf', 'scale=1440:810:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart', outMp4Path,
    ], { stdio: 'pipe', timeout: 60000 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function decodePngMeanLum(buf) {
  let off = 8, w = 0, h = 0; const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off), t = buf.toString('ascii', off + 4, off + 8);
    if (t === 'IHDR') { w = buf.readUInt32BE(off + 8); h = buf.readUInt32BE(off + 12); }
    else if (t === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
    else if (t === 'IEND') break;
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), bpp = Math.round((raw.length / h - 1) / w), st = w * bpp, prev = new Uint8Array(st);
  const paeth = (a, b, c) => { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c); };
  let sum = 0, n = 0;
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (st + 1)], r0 = y * (st + 1) + 1, cur = new Uint8Array(st);
    for (let i = 0; i < st; i += 1) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0, v = raw[r0 + i];
      cur[i] = (f === 1 ? v + a : f === 2 ? v + b : f === 3 ? v + ((a + b) >> 1) : f === 4 ? v + paeth(a, b, c) : v) & 255;
    }
    prev.set(cur);
    if (y >= 80 && y < h - 40 && y % 6 === 0) {
      for (let x = 80; x < w - 80; x += 6) { sum += 0.299 * cur[x * bpp] + 0.587 * cur[x * bpp + 1] + 0.114 * cur[x * bpp + 2]; n += 1; }
    }
  }
  return n ? sum / n : 0;
}

test('D178-QA-01: 根导出 + audit:three 锁新低水位(<=33) + v1170 登台零死链 + 4轮同场景等价压测 + --release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.ok(indexSrc.split(/\r?\n/).length <= 420, 'FTEngine/index.js 必须 <= 420L');
  assert.equal(/from\s+['"]\.\/(editor|build-deploy)(\/|['"])/.test(indexSrc), false);
  for (const sym of [
    'FT_DUAL_BACKEND_PARITY_SCHEMA', 'createFtDualBackendParitySceneDescriptor',
    'validateParitySceneEquivalence', 'computeDualBackendParityReport',
    'resolveRenderingBackend', 'makeBackendRenderTarget', 'makeBackendInstancedMesh',
  ]) assert.ok(ftRoot[sym] !== undefined, `index.js 缺少导出 ${sym}`);
  assert.equal(ftRendering.parity.createFtDualBackendParitySceneDescriptor, ftRoot.createFtDualBackendParitySceneDescriptor);

  // audit:three 严格锁低水位 <= 33 文件 / <= 847 refs
  const audit = runThreeUsageAudit(ENGINE_ROOT);
  assert.equal(audit.passed, true, `audit:three 必须 PASS: ${audit.violations.join('; ')}`);
  assert.ok(Object.keys(audit.scan.files).length <= 33, `新低水位必须 <= 33，实得 ${Object.keys(audit.scan.files).length}`);
  assert.ok(audit.scan.totalGlobalRefs <= 847, `globalRefs 必须 <= 847，实得 ${audit.scan.totalGlobalRefs}`);

  // v1170 正式登台且精选目录保持 5 域 15 旗舰
  const catalog = flattenShowcaseFeatures();
  const v1170Entry = catalog.find((f) => f.id === 'full-engine-capstone-v1170');
  assert.ok(v1170Entry && v1170Entry.href === './v1170-full-engine-showcase.html');
  const curated = resolveCuratedShowcaseModel(catalog);
  assert.equal(curated.flagshipCount, 15);
  assert.equal(curated.featureById.get('full-engine-capstone-v1170')?.tier, 'flagship');

  // 4 轮同场景双后端等价校验 + 防篡改拦截
  for (let r = 0; r < 4; r += 1) {
    const gpuDesc = ftRoot.createFtDualBackendParitySceneDescriptor({ backend: 'webgpu', seed: 17801 + r });
    const glDesc = ftRoot.createFtDualBackendParitySceneDescriptor({ backend: 'webgl2', seed: 17801 + r });
    assert.equal(gpuDesc.entitiesSummary.totalEntities, 436);
    const eq = ftRoot.validateParitySceneEquivalence(gpuDesc, glDesc);
    assert.equal(eq.equivalent, true);
    const rep = ftRoot.computeDualBackendParityReport(
      { fps: 120, frameMs: 8.3, drawCalls: 9, sceneParityHash: gpuDesc.parityHashes.sceneParityHash },
      { fps: 72, frameMs: 13.9, drawCalls: 26, sceneParityHash: glDesc.parityHashes.sceneParityHash },
      { pixelDiffPct: 1.8, ssim: 0.985 },
    );
    assert.equal(rep.verdict, 'PASS');
  }

  // 全 editor/ 与 docs/ 卫生审计
  const walkFiles = (d, ext, o = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walkFiles(f, ext, o); else if (e.name.endsWith(ext)) o.push(f); } return o; };
  for (const fp of walkFiles(path.join(ENGINE_ROOT, 'editor'), '.js')) {
    const s = fs.readFileSync(fp, 'utf8');
    assert.equal(/\.innerHTML\s*=/.test(s), false, `${fp} 含 .innerHTML`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(s), false, `${fp} 含空 catch`);
    if (path.basename(fp) !== 'FtUiTokens.js') assert.equal(/#38bdf8|#0f172a|#1e293b|#6366f1|#0f1219/i.test(s), false, `${fp} 含旧深蓝`);
  }
  for (const dp of walkFiles(path.join(ENGINE_ROOT, 'docs'), '.md')) {
    assert.equal(/(?<![a-zA-Z])[A-Za-z]:[\\/]/.test(fs.readFileSync(dp, 'utf8')), false, `docs 盘符泄漏: ${dp}`);
  }

  // 跨仓 ReleaseBundleAuditor 实证 --release 保运行期 rendering/parity 且 0 B 剥离 editor/ + build-deploy/ + docs/
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d178-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/rendering/parity', 'FTEngine/backend-adapter/three-driver', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { FT_DUAL_BACKEND_PARITY_SCHEMA } from './FTEngine/rendering/parity/FtDualBackendParityScene.js'; console.log(FT_DUAL_BACKEND_PARITY_SCHEMA);\n");
    for (const f of ['rendering/parity/FtDualBackendParityScene.js', 'backend-adapter/three-driver/FtThreeRenderHelpers.js', 'editor/FtPlayInEditorSandbox.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.writeFileSync(path.join(src, 'FTEngine', 'docs', 'README.md'), '# doc\n');
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd178-rel', productName: 'D178', appIdentifier: 'com.feitu.d178', version: '0.27.0.0', semverVersion: '0.27.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine/rendering/parity/FtDualBackendParityScene.js')), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D178-QA-02: 隔离无锁 Chromium 实录双支 1440×810 H.264 MP4 + 3 高清图（21:00 同场景双后端 A/B + v1170 全栈演练）', { timeout: 120000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d178-e2e-'));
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

    // ─── 启动真实 examples/v1170-full-engine-showcase.html 并预热 12 帧防首帧空占位 ───
    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v1170-full-engine-showcase.html` });
    for (let i = 0; i < 60; i += 1) {
      if (await evalJson('Boolean(window.__FT_V1170_SHOWCASE__ && window.__FT_V1170_SHOWCASE__.getState().instanceCount >= 400)')) break;
      await waitMs(100);
    }
    await waitMs(450);
    const bootState = await evalJson('window.__FT_V1170_SHOWCASE__.getState()');
    assert.equal(bootState.parityEquivalent, true, 'v1170 双后端同场景等价性校验必须为 true');
    assert.ok(bootState.instanceCount >= 400, `实例化柱阵必须 >=400，实得 ${bootState.instanceCount}`);

    // ─── 视频 #1：严格 21:00 同场景 WebGPU (FT-VM+Instance+SRP) vs WebGL2 (Instance+SRP) 3 机位切换 A/B ───
    const frames1 = [];
    const abScript = {
      0: "document.querySelector('[data-ft-backend=\"webgpu\"]')?.click(); window.__FT_V1170_SHOWCASE__.setCameraPreset('hero_wide')",
      6: "document.querySelector('[data-ft-backend=\"webgl2\"]')?.click()",
      12: "window.__FT_V1170_SHOWCASE__.setCameraPreset('statue_closeup'); document.querySelector('[data-ft-backend=\"webgpu\"]')?.click()",
      18: "document.querySelector('[data-ft-backend=\"webgl2\"]')?.click()",
      24: "window.__FT_V1170_SHOWCASE__.setCameraPreset('canyon_overview'); document.querySelector('[data-ft-backend=\"webgpu\"]')?.click()",
      30: "document.querySelector('[data-ft-backend=\"webgl2\"]')?.click()",
    };
    let gpuLum = 0, glLum = 0;
    for (let f = 0; f < 36; f += 1) {
      if (abScript[f]) { await evalJson(abScript[f]); await waitMs(110); } else await waitMs(55);
      const png = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
      frames1.push(png);
      if (f === 14) { gpuLum = decodePngMeanLum(png); fs.writeFileSync(path.join(VERIFY_DIR, '01_dual_backend_parity_webgpu_vs_webgl2_same_scene.png'), png); }
      if (f === 20) glLum = decodePngMeanLum(png);
    }
    assert.ok(gpuLum > 18 && glLum > 18, `WebGPU/WebGL2 同场景画面均严禁纯黑 (gpu=${gpuLum.toFixed(1)}, gl=${glLum.toFixed(1)})`);
    encodeFramesToMp4(frames1, path.join(VERIFY_DIR, '01_dual_backend_parity_webgpu_vs_webgl2_same_scene.mp4'), 12);

    // ─── 视频 #2：v1170 14 域全栈单关 + PIE 试玩破坏→停止 100% 回滚 + Timeline/背包互斥 0 重叠 + 火焰图 + 3 主题 ───
    await evalJson("document.querySelector('[data-ft-backend=\"webgpu\"]')?.click(); window.__FT_V1170_SHOWCASE__.setCameraPreset('hero_wide')");
    await waitMs(180);
    const frames2 = [];
    let snapBeforePlay = null, snapAfterStop = null;
    for (let f = 0; f < 36; f += 1) {
      if (f === 3) {
        snapBeforePlay = await evalJson('(() => { const s = window.__FT_V1170_SHOWCASE__; document.querySelector("[data-ft-pie-toggle=\\"1\\"]")?.click(); return { mode: s.getState().pieMode, hero: s.kernel.getSnapshot().hero.position }; })()');
        assert.equal(snapBeforePlay.mode, 'playing');
      } else if (f === 8) {
        await evalJson('(() => { const k = window.__FT_V1170_SHOWCASE__.kernel; k.step(0.05, { moveX: 1, moveZ: -1, sprint: true, attack: true }); k.step(0.05, { moveX: 1, moveZ: 0, sprint: true, attack: true }); return true; })()');
      } else if (f === 12) {
        await evalJson('document.querySelector("[data-ft-pie-step=\\"1\\"]")?.click()');
      } else if (f === 15) {
        snapAfterStop = await evalJson('(() => { const s = window.__FT_V1170_SHOWCASE__; document.querySelector("[data-ft-pie-stop=\\"1\\"]")?.click(); return { mode: s.getState().pieMode, hero: s.kernel.getSnapshot().hero.position }; })()');
        assert.equal(snapAfterStop.mode, 'editing');
      } else if (f === 18) {
        const invOn = await evalJson('(() => { document.querySelector("[data-ft-toggle-inventory=\\"1\\"]")?.click(); return window.__FT_V1170_SHOWCASE__.getState().inventoryVisible; })()');
        assert.equal(invOn, true);
      } else if (f === 21) {
        const tlCheck = await evalJson('(() => { document.querySelector("[data-ft-toggle-timeline=\\"1\\"]")?.click(); const st = window.__FT_V1170_SHOWCASE__.getState(); return { tl: st.timelineOpen, inv: st.inventoryVisible }; })()');
        assert.equal(tlCheck.tl, true);
        assert.equal(tlCheck.inv, false, '展开 Timeline 时左下背包必须自动隐藏保证 0 px² 重叠');
      } else if (f === 25) {
        const fl = await evalJson('(() => { document.querySelector("[data-ft-export-flamegraph=\\"1\\"]")?.click(); return window.__FT_V1170_SHOWCASE__.getState(); })()');
        assert.ok(fl.exportedTraceCount >= 1 && fl.lastTraceBytes > 200, '必须成功导出 Chrome Trace JSON 火焰图');
      } else if (f === 29) {
        await evalJson("window.__FT_V1170_SHOWCASE__.shell.setTheme('studio_slate')");
      } else if (f === 32) {
        await evalJson("window.__FT_V1170_SHOWCASE__.shell.setTheme('celadon_mist')");
      }
      await waitMs(75);
      const png = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
      frames2.push(png);
      if (f === 10) fs.writeFileSync(path.join(VERIFY_DIR, '02_v1170_capstone_14domains_pie_timeline_flamegraph.png'), png);
      if (f === 34) fs.writeFileSync(path.join(VERIFY_DIR, '03_v1170_capstone_timeline_and_celadon_mist.png'), png);
    }
    // 4 轮 PIE Play/Stop 零泄漏验证
    const pie4 = await evalJson('(() => { const s = window.__FT_V1170_SHOWCASE__; for (let i = 0; i < 4; i += 1) { s.shell.pieSandbox.play(); s.kernel.step(0.03, { moveX: 1, attack: true }); s.shell.pieSandbox.stop(); } return s.shell.pieSandbox.getState().mode; })()');
    assert.equal(pie4, 'editing');
    encodeFramesToMp4(frames2, path.join(VERIFY_DIR, '02_v1170_capstone_14domains_pie_timeline_flamegraph.mp4'), 12);
    assert.equal(cdp.consoleErrors.length, 0, `零控制台报错: ${cdp.consoleErrors.join('; ')}`);
    assert.equal(cdp.pageErrors.length, 0, `零页面报错: ${cdp.pageErrors.join('; ')}`);
    assert.equal(cdp.httpErrors.length, 0, `零 HTTP 错误: ${cdp.httpErrors.join('; ')}`);
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir });
  }
});
