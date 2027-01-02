// Decision192ShadowColorAndUndoTransactionQaE2E.test.mjs — 决策 #192 Wave 2 第50连里程碑：根导出/0-GC事务短路/Shadow Color/双模透光镂空阴影 & 真实 v0920 双支 1440×810 MP4 终验（<=360L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as ftRoot from '../index.js';
import * as ftFound from '../foundation/index.js';
import * as ftWorld from '../world/index.js';
import * as ftShColor from '../foundation/shadows/FtShadowColorMath.js';
import * as ftShDual from '../foundation/shadows/FtShadowTransmittanceAndCutoff.js';
import * as ftTxSvc from '../world/transaction/FtTransactionService.js';
import * as ftTxGw from '../world/transaction/FtSceneMutationGateway.js';
import * as ftTxGuard from '../world/transaction/FtTransactionAuditGuard.js';
import { createEditorCommandStack } from '../editor/EditorCommandStack.js';
import { createV0920DeleteUndoBridge } from '../examples/v0920-helper/V0920DeleteUndoBridge.js';
import { createV0920UnifiedLightsStore } from '../examples/v0920-helper/V0920UnifiedLightsStore.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { SafeCdpClient, findIsolatedBrowserExe, findFreePort, waitForCdpPageWsUrl, waitHttpOk, waitMs, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd192-verify');

function encodeFramesToMp4(frames, outMp4Path, fps = 5) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d192-mp4-'));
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

test('D192-QA-01: 根导出收口 + 0-GC 10k事务短路 + V0920DeleteUndoBridge单源同步 + ShadowColor/双模阴影 + 双零与--release 0 B', async () => {
  const indexSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(indexSrc.split(/\r?\n/).length <= 420 && !/from\s+['"]\.\/(editor|build-deploy|mcp)(\/|['"])/.test(indexSrc));
  for (const sub of [
    './foundation/shadows', './foundation/shadows/color-math', './foundation/shadows/cutout-shaders', './foundation/shadows/transmittance-and-cutoff',
    './world/transaction', './world/transaction/service', './world/transaction/gateway', './world/transaction/store', './world/transaction/audit-guard',
  ]) assert.ok(pkg.exports[sub], `package.json 缺少子路径导出 ${sub}`);

  assert.equal(ftRoot.evaluateShadowColorFactorCpu, ftShColor.evaluateShadowColorFactorCpu);
  assert.equal(ftRoot.createFtShadowTransmittanceAndCutoffPass, ftShDual.createFtShadowTransmittanceAndCutoffPass);
  assert.equal(ftRoot.createFtTransactionService, ftTxSvc.createFtTransactionService);
  assert.equal(ftRoot.createFtSceneMutationGateway, ftTxGw.createFtSceneMutationGateway);
  assert.equal(ftRoot.auditSourceForUntrackedDeletes, ftTxGuard.auditSourceForUntrackedDeletes);
  assert.equal(ftFound.shadows.normalizeShadowColor, ftShColor.normalizeShadowColor);
  assert.equal(ftWorld.transaction.createFtTransactionService, ftTxSvc.createFtTransactionService);

  // 1) 白盒靶点 1：运行态 0-GC 10,000 次短路压测 < 4ms（0 历史增长）
  const tx = ftRoot.createFtTransactionService();
  const gw = ftRoot.createFtSceneMutationGateway({ transactionService: tx });
  gw.createEntity('mesh', { id: 'perf_mesh', position: [0, 0, 0] });
  const beforeUndo = tx.getHistory().undoCount;
  tx.setRuntimeBypass(true);
  const patch = { position: [0, 1, 2] };
  const t0 = performance.now();
  for (let i = 0; i < 10000; i += 1) { patch.position[0] = i * 0.01; gw.updateEntity({ kind: 'mesh', id: 'perf_mesh' }, patch); }
  const bypassMs = performance.now() - t0;
  tx.setRuntimeBypass(false);
  assert.ok(bypassMs < 4.0, `0-GC 10k bypass took ${bypassMs.toFixed(2)}ms`);
  assert.equal(tx.getHistory().undoCount, beforeUndo);
  gw.dispose(); tx.dispose();

  // 2) 白盒靶点 2a：V0920DeleteUndoBridge + 真实 FtTransactionService + EditorCommandStack 单源无双入栈
  const realTx = ftRoot.createFtTransactionService(), stack = createEditorCommandStack();
  const detach = realTx.attachToCommandStack(stack);
  const lights = createV0920UnifiedLightsStore(); lights.resetForScene('ue5_canyon_original');
  const sun = lights.resolveActiveSunLight();
  const bridge = createV0920DeleteUndoBridge({ commandStack: stack, transactionService: realTx, lightStore: lights });
  assert.equal(bridge.deleteDirectionalLightWithUndo(sun.id), true);
  assert.equal(realTx.getHistory().undoCount, 1);
  assert.equal(stack.getHistorySummary().undoCount, 1);
  assert.equal(lights.getById(sun.id), null);
  assert.ok(stack.undo());
  assert.equal(realTx.getHistory().undoCount, 0);
  assert.equal(realTx.getHistory().redoCount, 1);
  assert.ok(lights.getById(sun.id));
  assert.ok(stack.redo());
  assert.equal(realTx.getHistory().undoCount, 1);
  assert.equal(lights.getById(sun.id), null);
  detach(); realTx.dispose();

  // 3) Shadow Color 受光面零污染 + Mode 1 零 discard / 1024² r8unorm <= 1.05MB / Mode 2 默认关 + 4 轮 +0/+0
  assert.deepEqual(ftRoot.evaluateShadowColorFactorCpu(1.0, [0.1, 0.2, 0.5]), [1, 1, 1]);
  assert.deepEqual(ftRoot.evaluateShadowColorFactorCpu(0.0, [0, 0, 0]), [0, 0, 0]);
  assert.deepEqual(ftRoot.evaluateShadowColorFactorCpu(0.0, [1, 1, 1]), [1, 1, 1]);
  assert.ok(Math.abs(ftRoot.evaluateShadowColorFactorCpu(0.0, undefined, 0.65)[0] - 0.35) < 1e-6);
  assert.equal(/\bdiscard\b/.test(ftRoot.WGSL_FT_SHADOW_TRANSMITTANCE_PASS), false);
  assert.equal(/\bdiscard\b/.test(ftRoot.GLSL300_FT_SHADOW_TRANSMITTANCE_FRAG), false);
  assert.ok(ftRoot.FT_SHADOW_TRANSMITTANCE_VRAM_BYTES <= 1.05 * 1024 * 1024);
  assert.equal(ftRoot.shouldRunShadowCasterCutoff({ shadowCasterCutoff: 0, cascadeIndex: 0 }).active, false);
  assert.equal(ftRoot.shouldRunShadowCasterCutoff({ shadowCasterCutoff: 0.5, cascadeIndex: 0 }).active, true);
  assert.equal(ftRoot.shouldRunShadowCasterCutoff({ shadowCasterCutoff: 0.5, cascadeIndex: 1 }).active, false);
  for (let r = 0; r < 4; r += 1) {
    const p = ftRoot.createFtShadowTransmittanceAndCutoffPass({ backend: 'webgpu' });
    assert.equal(p.encodeTransmittancePass(null, { casters: [] }).skippedEmptyQueue, true);
    p.dispose();
  }

  // 4) 双零红线 + 60 文档 + 0 商标 + editor 静态归零 + --release 0 B
  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true); assert.equal(audit.scan.totalFiles, 0); assert.equal(audit.scan.totalBareImports, 0); assert.equal(audit.scan.totalGlobalRefs, 0);
  const jsFiles = walkFiles(ENGINE_ROOT, new Set(['.js', '.mjs']), new Set(['.git', 'node_modules', 'tmp', '.trash', 'vendor', 'tests']));
  assert.deepEqual(jsFiles.filter((fp) => /catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(fs.readFileSync(fp, 'utf8'))).map((fp) => path.relative(ENGINE_ROOT, fp)), []);
  assert.equal(/\b[A-Za-z]:\\/.test(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/AUDIT_2027_UNDO_REDO_SYSTEM.md'), 'utf8')), false);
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

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d192-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), outDir = path.join(tmpDir, 'dist-web');
    for (const d of ['FTEngine/foundation/shadows', 'FTEngine/world/transaction', 'FTEngine/editor', 'FTEngine/build-deploy', 'FTEngine/docs/plan']) fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "import { normalizeShadowColor } from './FTEngine/foundation/shadows/FtShadowColorMath.js'; console.log(normalizeShadowColor([0,0,0]));\n");
    const keepFiles = ['foundation/shadows/FtShadowColorMath.js', 'foundation/shadows/FtShadowCutoutShaders.js', 'foundation/shadows/FtShadowTransmittanceAndCutoff.js', 'world/transaction/FtTransactionService.js', 'world/transaction/FtSceneMutationGateway.js', 'world/transaction/FtInMemorySceneStore.js', 'world/transaction/FtTransactionAuditGuard.js'];
    for (const f of [...keepFiles, 'editor/FtInspectorEntityViews.js', 'build-deploy/FtAssetCompressionBudgetAdvisor.js']) fs.copyFileSync(path.join(ENGINE_ROOT, f), path.join(src, 'FTEngine', f));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/plan/AUDIT_2027_UNDO_REDO_SYSTEM.md'), path.join(src, 'FTEngine/docs/plan/AUDIT_2027_UNDO_REDO_SYSTEM.md'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd192-rel', productName: 'D192', appIdentifier: 'com.feitu.d192', version: '0.41.0.0', semverVersion: '0.41.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    for (const rm of ['docs', 'editor', 'build-deploy']) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', rm)), false);
    for (const keep of keepFiles) assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', keep)), true);
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('D192-QA-02: 隔离 WebGPU Chromium 实录双支 1440×810 MP4 + 3 高清图（v0920 统一Undo删除全复活 & Shadow Color实时染色+双模透光镂空）', { timeout: 180000 }, async () => {
  const exe = findIsolatedBrowserExe(); assert.ok(exe, '缺少本机 Chromium/Edge');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  const srvPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d192-e2e-'));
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
    const waitReady = async (expr, label, timeoutMs = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < timeoutMs) { if (await evalJson(expr)) return; await waitMs(150); } throw new Error(`超时: ${label}`); };
    const waitRaf = (n = 4) => evalJson(`new Promise((r) => { let k = ${n}; const f = () => (--k <= 0 ? r(true) : requestAnimationFrame(f)); requestAnimationFrame(f); })`);

    await cdp.send('Page.navigate', { url: `${baseUrl}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    await waitReady(`Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`, 'v0920 WebGPU ready', 60000);
    await evalJson(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      api.setAutoOrbit?.(false); api.setHudVisible?.(false);
      const bOut = document.getElementById('btn-top-outliner');
      if (bOut && !bOut.classList.contains('active')) bOut.click();
      const bInsp = document.getElementById('btn-top-inspector');
      if (bInsp && !bInsp.classList.contains('active')) bInsp.click();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', ctrlKey: true, bubbles: true }));
    })()`);
    await waitMs(180); await waitRaf(6);

    // ═══ Video 1: 净洁 Inspector（无冗余 focus/delete）+ 5 类实体删除 + 历史面板记录 + 连续 Ctrl+Z 原位复活 + Ctrl+Y 重做 ═══
    const f1 = [];
    const setupRes = await evalJson(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      const cube = api.spawnPrimitive('cube', { position: [0, 6.2, -32] });
      const empty = api.spawnPrimitive('empty', { position: [3, 6.5, -34] });
      const pt = api.addSceneLight({ type: 'point', label: 'PointLight_D192', position: [-2.5, 8.5, -28], color: [1.0, 0.86, 0.55], intensity: 14, radius: 34, castShadow: true, shadowColor: [0.15, 0.32, 0.62] });
      const aud = api.addAudioSource();
      const sun = api.getPrimarySunLight();
      const focusBtns = document.querySelectorAll('[data-ft-insp-action="focus"]').length;
      const delBtns = document.querySelectorAll('[data-ft-insp-action="delete"]').length;
      return { cubeId: cube?.id, emptyId: empty?.id, ptId: pt?.id, audId: aud?.id, sunId: sun?.id, focusBtns, delBtns, initLights: api.getSceneLights().length, initAudios: api.getAudioSources().length, initEmpties: api.getEmptyNodes().length };
    })()`);
    assert.equal(setupRes.focusBtns, 0, 'Inspector 不得含冗余 focus 钮');
    assert.equal(setupRes.delBtns, 0, 'Inspector 不得含冗余 delete 钮');
    assert.ok(setupRes.cubeId != null && setupRes.emptyId && setupRes.ptId && setupRes.audId && setupRes.sunId);
    await waitRaf(6); f1.push(await grabPng(), await grabPng());

    // 依次删除 Cube_01 -> Empty_01 -> PointLight -> AudioSource -> Primary DirectionalLight
    const delSteps = [
      `window.__FT_REAL_NANITE_API__.deleteSceneEntityWithUndo({ kind: 'mesh', id: ${JSON.stringify(setupRes.cubeId)}, label: 'Cube_01' })`,
      `window.__FT_REAL_NANITE_API__.deleteSceneEntityWithUndo({ kind: 'empty', id: ${JSON.stringify(setupRes.emptyId)}, label: 'Empty_01' })`,
      `(() => { const api = window.__FT_REAL_NANITE_API__; const locs = api.getSceneLights().filter((l) => l.type !== 'directional'); const idx = locs.findIndex((l) => l.id === ${JSON.stringify(setupRes.ptId)}); return api.deleteSceneEntityWithUndo({ kind: 'point_light', id: Math.max(0, idx), lightId: ${JSON.stringify(setupRes.ptId)}, label: 'PointLight_D192' }); })()`,
      `window.__FT_REAL_NANITE_API__.deleteSceneEntityWithUndo({ kind: 'audio', id: ${JSON.stringify(setupRes.audId)}, label: 'Audio_D192' })`,
      `window.__FT_REAL_NANITE_API__.deleteSceneEntityWithUndo({ kind: 'directional_light', id: ${JSON.stringify(setupRes.sunId)} })`,
    ];
    for (const expr of delSteps) {
      assert.equal(await evalJson(expr), true, `删除失败: ${expr}`);
      await waitRaf(5); f1.push(await grabPng(), await grabPng());
    }
    const afterDel = await evalJson(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      return {
        sunExists: Boolean(api.getPrimarySunLight()?.exists),
        sunInt: Number(api.getPrimarySunLight()?.intensity || 0),
        audios: api.getAudioSources().length,
        empties: api.getEmptyNodes().length,
        undoCount: api.getUndoHistorySummary()?.undoCount || 0,
        txUndoCount: api.transactionService?.getHistory?.()?.undoCount || 0,
      };
    })()`);
    assert.equal(afterDel.sunExists, false, '删除主平行光后场景应无主太阳');
    assert.equal(afterDel.audios, setupRes.initAudios - 1);
    assert.equal(afterDel.empties, setupRes.initEmpties - 1);
    assert.ok(afterDel.undoCount >= 5 && afterDel.txUndoCount >= 2, `撤销历史未记录: ${JSON.stringify(afterDel)}`);
    const png1Buf = await grabPng(); f1.push(png1Buf, png1Buf);

    // 连续 5 次 Ctrl+Z 原位完整复活全部 5 类实体
    for (let u = 0; u < 5; u += 1) {
      assert.ok(await evalJson(`window.__FT_REAL_NANITE_API__.undo()`));
      await waitRaf(5); f1.push(await grabPng());
    }
    const afterUndo = await evalJson(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      return { sunExists: Boolean(api.getPrimarySunLight()?.exists), audios: api.getAudioSources().length, empties: api.getEmptyNodes().length, lights: api.getSceneLights().length, redoCount: api.getUndoHistorySummary()?.redoCount || 0 };
    })()`);
    assert.equal(afterUndo.sunExists, true, 'Ctrl+Z 后主平行光必须原位复活');
    assert.equal(afterUndo.audios, setupRes.initAudios);
    assert.equal(afterUndo.empties, setupRes.initEmpties);
    assert.equal(afterUndo.lights, setupRes.initLights);
    assert.equal(afterUndo.redoCount, 5);
    f1.push(await grabPng());

    // 连续 2 次 Ctrl+Y 干净重做，再 Undo 回完整态供 Video 2 使用
    for (let r = 0; r < 2; r += 1) { assert.ok(await evalJson(`window.__FT_REAL_NANITE_API__.redo()`)); await waitRaf(4); f1.push(await grabPng()); }
    for (let u = 0; u < 2; u += 1) { assert.ok(await evalJson(`window.__FT_REAL_NANITE_API__.undo()`)); await waitRaf(3); }
    const mp4_1 = path.join(VERIFY_DIR, '01_v0920_undo_transaction_delete_all_entities_and_clean_inspector.mp4');
    const png_1 = path.join(VERIFY_DIR, '01_v0920_undo_transaction_delete_all_entities_and_clean_inspector.png');
    fs.writeFileSync(png_1, png1Buf); encodeFramesToMp4(f1, mp4_1, 5);

    // ═══ Video 2: 真实 WebGPU 3D 大峡谷全光源 Shadow Color 实时染色 + 双模透光/镂空阴影 Inspector 控件 ═══
    const f2 = [];
    await evalJson(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', ctrlKey: true, bubbles: true }));
      const bOut = document.getElementById('btn-top-outliner');
      if (bOut && bOut.classList.contains('active')) bOut.click();
      const sun = api.getPrimarySunLight();
      if (sun?.id) api.selectSceneLight(sun.id);
    })()`);
    await waitMs(150); await waitRaf(6);
    const dirUi = await evalJson(`(() => {
      const inp = document.querySelector('[data-ft-insp-field="dirLight.shadowColor"]');
      const lbl = inp?.closest?.('.ft-insp-row')?.querySelector?.('label')?.textContent || '';
      return { val: inp?.value || '', lbl };
    })()`);
    assert.equal(dirUi.val, '#000000');
    assert.equal(dirUi.lbl, 'Shadow 阴影色');

    const setSunShadowHex = async (hex) => {
      await evalJson(`(() => {
        const inp = document.querySelector('[data-ft-insp-field="dirLight.shadowColor"]');
        inp.value = ${JSON.stringify(hex)}; inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitMs(120); await waitRaf(6);
    };
    const shotBlack = await grabPng(); f2.push(shotBlack, shotBlack);
    await setSunShadowHex('#808080'); f2.push(await grabPng(), await grabPng());
    await setSunShadowHex('#1b3b6f');
    const shotBlue = await grabPng(); f2.push(shotBlue, shotBlue, shotBlue);
    await setSunShadowHex('#ffffff');
    const shotWhite = await grabPng(); f2.push(shotWhite, shotWhite);
    assert.ok(!shotBlack.equals(shotBlue) && !shotBlue.equals(shotWhite), 'Shadow Color 切换必须在真实 WebGPU 画面产生像素级差异');

    // 点击 ↺ 恢复默认 #000000，再选中 PointLight 验局部光 Shadow Color + 选中 Cube 展示双模透光/镂空阴影控件
    await evalJson(`document.querySelector('[data-ft-insp-reset="dirLight.shadowColor"]')?.click()`);
    await waitMs(100); await waitRaf(5);
    assert.equal(await evalJson(`document.querySelector('[data-ft-insp-field="dirLight.shadowColor"]')?.value`), '#000000');
    f2.push(await grabPng());

    await evalJson(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      api.selectSceneLight(${JSON.stringify(setupRes.ptId)});
    })()`);
    await waitMs(100); await waitRaf(5);
    assert.ok(await evalJson(`Boolean(document.querySelector('[data-ft-insp-field="light.shadowColor"]'))`), '局部光 Inspector 必须展示 Shadow Color');
    f2.push(await grabPng(), await grabPng());

    await evalJson(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      const sun = api.getPrimarySunLight();
      if (sun?.id) api.updateSceneLight(sun.id, { shadowColor: [0.11, 0.23, 0.44] });
      api.selectInstanceById?.(${JSON.stringify(setupRes.cubeId)});
    })()`);
    await waitMs(120); await waitRaf(6);
    const meshDual = await evalJson(`(() => {
      const r8 = document.querySelector('[data-ft-insp-field="mesh.shadowTransmittanceEnabled"]');
      const cut = document.querySelector('[data-ft-insp-field="mesh.shadowCasterCutoffEnabled"]');
      const defR8 = Boolean(r8?.checked), defCut = Boolean(cut?.checked);
      if (cut && !cut.checked) { cut.checked = true; cut.dispatchEvent(new Event('change', { bubbles: true })); }
      return { hasR8: Boolean(r8), hasCut: Boolean(cut), defR8, defCut };
    })()`);
    assert.equal(meshDual.hasR8, true); assert.equal(meshDual.hasCut, true);
    assert.equal(meshDual.defR8, true, 'r8 透光软影必须默认开启');
    assert.equal(meshDual.defCut, false, 'Shadow Cutoff 镂空阴影必须默认关闭');
    await waitRaf(6);
    const shotMeshDual = await grabPng(); f2.push(shotMeshDual, shotMeshDual, shotMeshDual);

    assert.equal(cdp.pageErrors.length, 0, `页面 JS 异常: ${cdp.pageErrors.join(' | ')}`);
    const mp4_2 = path.join(VERIFY_DIR, '02_v0920_shadow_color_live_tint_and_dual_mode_transmittance_cutoff.mp4');
    const png_2 = path.join(VERIFY_DIR, '02_v0920_shadow_color_live_tint_and_dual_mode_transmittance_cutoff.png');
    const png_3 = path.join(VERIFY_DIR, '03_d192_shadow_color_inspector_and_r8_transmittance_panel.png');
    fs.writeFileSync(png_2, shotBlue); fs.writeFileSync(png_3, shotMeshDual);
    encodeFramesToMp4(f2, mp4_2, 5);

    for (const f of [mp4_1, mp4_2, png_1, png_2, png_3]) assert.ok(fs.existsSync(f) && fs.statSync(f).size > 20 * 1024, `实录媒体缺失或过小: ${path.basename(f)}`);
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc, profileDir });
  }
});
