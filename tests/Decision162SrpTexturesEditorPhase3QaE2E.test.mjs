// Decision162SrpTexturesEditorPhase3QaE2E.test.mjs — 决策 #162 Wave 2 (T-20261231-009) 三域集成与红军终验 E2E（<=360L）。
// 覆盖：1) package.json/index.js 三域根导出 + audit:textures(UI压缩违规拦截/双通道法线) + 4 轮 +0/+0 + --release 0 B 剥离；
//       2) 隔离无锁 Chromium 实测 v1130 Bindless Storage(0 逐物 BindGroup)/Per-Material CBUFFER 热改/3 轨对比/--no-commercial 0-404；
//       3) 隔离无锁 Chromium 实测 v1100 布局预设跨刷新持久化 + 多选混合态原子批改/撤销 + LookDev 色球 + Ctrl+/ 速查窗与 8 层 Z-Index；
//       4) 实拍并保留 FTEngine/tmp/d162-verify/ 3 张 1440×810 高清验真图。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SafeCdpClient, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';
import * as rootEngine from '../index.js';
import { runTextureCompressionAudit } from '../tools/audit-textures.mjs';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const TOOLS_ROOT = path.join(WORKSPACE_ROOT, 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd162-verify');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
    s.on('error', rej);
  });
}

function findBrowserExe() {
  const pf = process.env.PROGRAMFILES || '', pf86 = process.env['PROGRAMFILES(X86)'] || '', lad = process.env.LOCALAPPDATA || '';
  for (const p of [
    process.env.CHROME_PATH,
    pf && path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    lad && path.join(lad, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    pf && path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean)) if (fs.existsSync(p)) return p;
  return null;
}

async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(url)).ok) return; } catch (err) { void err; }
    await sleep(120);
  }
  throw new Error(`HTTP timeout: ${url}`);
}

function assertValidPng1440x810(filePath) {
  assert.equal(fs.existsSync(filePath), true, `缺少截图: ${filePath}`);
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.byteLength > 50_000, `截图过小疑似黑屏: ${filePath} (${buf.byteLength}B)`);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `非有效 PNG: ${filePath}`);
  assert.equal(buf.readUInt32BE(16), 1440, `宽度应为 1440: ${filePath}`);
  assert.equal(buf.readUInt32BE(20), 810, `高度应为 810: ${filePath}`);
}

test('D162-QA-01: 三域根导出 + audit:textures(UI压缩/法线策略) + 0-innerHTML + 4 轮 +0/+0 + --release 0 B 剥离', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['audit:textures'], 'node ./tools/audit-textures.mjs');
  assert.equal(pkg.exports['./rendering/pipeline/srp-per-material'], './rendering/pipeline/FtSrpPerMaterialBuffer.js');
  assert.equal(pkg.exports['./rendering/pbr'], './rendering/pbr/index.js');
  assert.equal(pkg.exports['./ui/compressed-texture'], './ui/FtUiCompressedTextureLoader.js');
  assert.equal('editor' in rootEngine, false, 'FTEngine/index.js 严禁导出开发态 editor');

  for (const sym of [
    'FT_SRP_PER_MATERIAL_DEFAULT_BYTES', 'FT_SRP_PER_MATERIAL_MAX_BYTES', 'compileSrpMaterialSchema', 'createFtSrpPerMaterialBuffer',
    'FT_TEXTURE_SEMANTIC_PROFILES', 'UI_TEXTURE_ALLOWED_FORMATS', 'UI_TEXTURE_FORBIDDEN_FORMATS',
    'probeGpuTextureFormatCapabilities', 'resolveDefaultCompressedTexturePolicy', 'validateUiTextureFormat', 'validateDualNormalFormat',
    'FT_UI_TEXTURE_FORMATS', 'FT_UI_FORBIDDEN_VK_FORMATS', 'resolveUiCompressedTarget', 'estimateUiTextureVramBytes', 'createFtUiCompressedTextureLoader',
  ]) assert.ok(sym in rootEngine && rootEngine[sym] !== undefined, `FTEngine/index.js 缺少根导出: ${sym}`);

  // 审计全量 editor/ 零 .innerHTML 与 FtShowcaseHelpModal Z-Index 令牌化
  const badHtmlRe = new RegExp('\\.' + 'inner' + 'HTML\\b');
  const walkJs = (d, out = []) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walkJs(p, out); else if (/\.(?:js|mjs)$/.test(e.name)) out.push(p);
    }
    return out;
  };
  let editorInnerHtmlCount = 0;
  for (const f of walkJs(path.join(ENGINE_ROOT, 'editor'))) {
    const clean = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    if (badHtmlRe.test(clean)) editorInnerHtmlCount += 1;
  }
  assert.equal(editorInnerHtmlCount, 0, 'FTEngine/editor/ 必须严格保持 0 处 .innerHTML');
  const helpModalSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'common', 'FtShowcaseHelpModal.js'), 'utf8');
  assert.ok(helpModalSrc.includes('var(--z-viewport-hud,300)') && helpModalSrc.includes('var(--z-modal-cmd,900)'), 'FtShowcaseHelpModal 须接入 8 层 Z-Index 令牌');

  // 全引擎纹理压缩审计 + UI 压缩合规性硬断言
  const audit = runTextureCompressionAudit();
  assert.equal(audit.ok, true, `audit-textures 失败: ${JSON.stringify(audit.violations)}`);
  assert.equal(audit.uiPolicyPass, true);
  assert.equal(audit.dualNormalPolicyPass, true);
  assert.ok(audit.policyCoveragePct >= 100, `策略默认压缩覆盖率须 100%, 实测 ${audit.policyCoveragePct}%`);
  if (audit.assetSummary?.assetVramSavingPct !== null) {
    assert.ok(audit.assetSummary.assetVramSavingPct >= 70, `桌面 VRAM 节省率须 >= 70%, 实测 ${audit.assetSummary.assetVramSavingPct}%`);
  }
  assert.equal(rootEngine.validateUiTextureFormat('bc7-srgb').valid, true);
  assert.equal(rootEngine.validateUiTextureFormat('astc-4x4-srgb').valid, true);
  for (const bad of ['astc-6x6-srgb', 'astc-8x8-srgb', 'bc5-rg', 'rgba8-srgb']) {
    assert.equal(rootEngine.validateUiTextureFormat(bad).valid, false, `UI 纹理必须拦截违规格式: ${bad}`);
  }

  // 4 轮 SRP Storage + PerMaterial + UI Compressed Loader +0/+0 验证
  for (let r = 0; r < 4; r += 1) {
    let createdBuf = 0, destroyedBuf = 0;
    const mockGpu = {
      queue: { writeBuffer: () => {} },
      createBuffer: (d) => { createdBuf += 1; return { size: d.size, destroy: () => { destroyedBuf += 1; } }; },
      createBindGroup: () => ({}),
    };
    const matBuf = rootEngine.createFtSrpPerMaterialBuffer({ capacity: 16, device: mockGpu });
    matBuf.registerMaterial('m0', { schema: { rimBoost: 'f32', emissiveBoost: 'f32' }, values: { rimBoost: 0.4, emissiveBoost: 0.1 } });
    matBuf.setMaterialParam('m0', 'rimBoost', 1.2);
    assert.ok(matBuf.flushDirtyRanges() > 0);
    assert.equal(matBuf.flushDirtyRanges(), 0, '静止帧 PerMaterial 上传必须为 0 B');
    const batcher = rootEngine.createFtSrpSingleObjectBatcher({ capacity: 64, device: mockGpu, submitMode: 'storage_first_instance' });
    for (let i = 0; i < 48; i += 1) {
      batcher.registerObject(`o_${i}`, { shaderVariantKey: `p${i % 6}`, geometryKey: 'g0', materialBindGroupKey: `m${i % 6}`, materialSlot: i % 6, position: [i, 0, 0] });
    }
    batcher.flushDirtyRanges();
    assert.equal(batcher.flushDirtyRanges(), 0);
    const enc = { setPipeline: () => {}, setBindGroup: () => {}, setVertexBuffer: () => {}, setIndexBuffer: () => {}, drawIndexed: () => {}, draw: () => {} };
    const st = batcher.encodeWebGpuPass(enc, {
      resolvePipeline: () => ({}), resolveMaterialBindGroup: () => ({}),
    });
    assert.equal(st.perObjectBindGroupCalls, 0);
    assert.ok(st.pipelineSwitches <= 6);
    batcher.dispose(); matBuf.dispose();
    assert.equal(createdBuf, destroyedBuf, 'SRP Storage/PerMaterial dispose 后 GPU Buffer 必须 +0');

    const uiLoader = rootEngine.createFtUiCompressedTextureLoader({ capabilities: { bc7: true, astc: false } });
    assert.equal(uiLoader.getTargetFormat().format, 'bc7-srgb');
    const res = await uiLoader.loadUiTexture({ url: 'ui/btn.png', width: 256, height: 256, noCommercial: true });
    assert.equal(res.isFallbackUncompressed, true);
    uiLoader.dispose();
    assert.equal(uiLoader.getStats().liveGpuResources, 0, 'FtUiCompressedTextureLoader dispose 后须 0 残留');
  }

  // --release 真实打包保留运行态三域且 0 B 物理剥离 editor/
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d162-qa-rel-'));
  try {
    const src = path.join(tmpRoot, 'app'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'rendering', 'pipeline'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'rendering', 'common'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'ui'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor', 'panels'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d162-qa');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'rendering', 'pipeline', 'FtSrpPerMaterialBuffer.js'), path.join(src, 'FTEngine', 'rendering', 'pipeline', 'FtSrpPerMaterialBuffer.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'rendering', 'common', 'GpuTextureAndBufferTools.js'), path.join(src, 'FTEngine', 'rendering', 'common', 'GpuTextureAndBufferTools.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'ui', 'FtUiCompressedTextureLoader.js'), path.join(src, 'FTEngine', 'ui', 'FtUiCompressedTextureLoader.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'panels', 'FtShortcutHelpModal.js'), path.join(src, 'FTEngine', 'editor', 'panels', 'FtShortcutHelpModal.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd162-qa', productName: 'D162 QA', appIdentifier: 'com.feitu.d162qa', version: '0.17.0.0', semverVersion: '0.17.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'rendering', 'pipeline', 'FtSrpPerMaterialBuffer.js')), true);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'rendering', 'common', 'GpuTextureAndBufferTools.js')), true);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'ui', 'FtUiCompressedTextureLoader.js')), true);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/');
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

test('D162-QA-02: 隔离无锁 Chromium 实测 v1130 Bindless Storage/PerMaterial + v1100 Phase 3 全链路 + 3 张 1440×810 高清留档', async () => {
  const chromeExe = findBrowserExe();
  assert.ok(chromeExe, '未找到本机 Chrome/Edge 可执行文件');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const portFull = await findFreePort(), portNoCom = await findFreePort(), cdpPort = await findFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d162-cdp-'));
  const srvFull = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(portFull)], { cwd: ENGINE_ROOT, stdio: 'pipe' });
  const srvNoCom = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(portNoCom), '--no-commercial'], { cwd: ENGINE_ROOT, stdio: 'pipe' });
  let chrome = null, cdp = null;

  try {
    chrome = spawn(chromeExe, [
      '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-frame-rate-limit', '--disable-gpu-vsync', '--enable-webgl', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--window-size=1440,810', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`, 'about:blank',
    ], { stdio: 'pipe' });
    await Promise.all([
      waitHttpOk(`http://127.0.0.1:${portFull}/__ft_health`, 15000),
      waitHttpOk(`http://127.0.0.1:${portNoCom}/__ft_health`, 15000),
      waitHttpOk(`http://127.0.0.1:${cdpPort}/json/version`, 15000),
    ]);
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || list[0];
    const errors = [], httpErrors = [], reqUrls = [];
    cdp = new SafeCdpClient(target.webSocketDebuggerUrl, {
      defaultTimeoutMs: 30000,
      onEvent: (m) => {
        if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.text || 'exception');
        if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push((m.params.args || []).map((a) => a.value ?? a.description).join(' '));
        if (m.method === 'Network.requestWillBeSent') reqUrls.push(m.params?.request?.url || '');
        if (m.method === 'Network.responseReceived' && m.params?.response?.status >= 400) httpErrors.push(`${m.params.response.status}:${m.params.response.url}`);
      },
    });
    await cdp.ready;
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });

    const evalJs = (expression) => cdp.eval(expression);
    const capturePng = async (name) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const out = path.join(VERIFY_DIR, name);
      fs.writeFileSync(out, Buffer.from(data, 'base64'));
      assertValidPng1440x810(out);
      return out;
    };

    // === Part 1: v1130 Bindless Storage + Per-Material CBUFFER + 3 轨对比 ===
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${portFull}/examples/v1130-ft-srp-batcher-statues-demo.html` });
    for (let i = 0; i < 60; i += 1) { if (await evalJs('Boolean(window.__FT_SRP_STATUES_API__)')) break; await sleep(150); }
    const v1130 = await evalJs(`(async () => {
      const api = window.__FT_SRP_STATUES_API__;
      api.setDynamicRotation(false); api.setCameraPreset('plaza_overview');
      api.stepFrames(10);
      const idle0 = api.getStats();
      const afterMat = api.setMaterialCustomParam(0, 'rimBoost', 1.35);
      api.setMaterialCustomParam(0, 'emissiveBoost', 0.42);
      const idle1 = api.stepFrames(2);
      const dyn = api.setSubmitMode('dynamic_offset');
      const leg = api.setSubmitMode('legacy_scattered');
      const back = api.setSubmitMode('storage_first_instance');
      api.stepFrames(4);
      return { idle0, afterMat, idle1, dyn, leg, back: api.getStats() };
    })()`);
    assert.equal(v1130.idle0.submitMode, 'storage_first_instance');
    assert.equal(v1130.idle0.perObjectBindGroupCalls, 0);
    assert.equal(v1130.idle0.firstInstanceVerified, true);
    assert.ok(v1130.idle0.pipelineSwitches <= 6);
    assert.equal(v1130.idle0.dirtyUploadBytes, 0);
    assert.equal(v1130.idle0.perMaterialDirtyUploadBytes, 0);
    assert.equal(v1130.afterMat.perMaterialDirtyUploadBytes, 256, '单材质热改须仅脏上传 256B CBUFFER');
    assert.equal(v1130.idle1.perMaterialDirtyUploadBytes, 0, '次帧静止 PerMaterial 上传须归零');
    assert.ok(v1130.dyn.perObjectBindGroupCalls > 0, 'dynamic_offset 轨应触发逐物 BindGroup');
    assert.ok(v1130.leg.pipelineSwitches > 100, 'legacy_scattered 轨应呈大量管线切换');
    assert.equal(v1130.back.perObjectBindGroupCalls, 0);
    assert.equal(v1130.back.glError, 0);
    await capturePng('01_v1130_srp_bindless_storage_and_per_material.png');

    // 验证 v1130 --no-commercial 严守 0 /shared-assets/* 与 0-404
    const reqStartNoCom = reqUrls.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${portNoCom}/examples/v1130-ft-srp-batcher-statues-demo.html?mode=no-commercial` });
    for (let i = 0; i < 40; i += 1) { if (await evalJs('Boolean(window.__FT_SRP_STATUES_API__)')) break; await sleep(150); }
    await sleep(350);
    const sharedReqs = reqUrls.slice(reqStartNoCom).filter((u) => u.includes('/shared-assets/'));
    assert.equal(sharedReqs.length, 0, `--no-commercial 严禁请求 /shared-assets/: ${sharedReqs.join(',')}`);

    // === Part 2: v1100 FTEditor 3.0 Phase 3 (布局持久化 + 多选/LookDev/原子撤销 + Ctrl+/ + Z-Index) ===
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${portFull}/examples/v1100-data-driven-gameobject-editor-demo.html` });
    for (let i = 0; i < 60; i += 1) { if (await evalJs('Boolean(window.__FT_V1100_API__)')) break; await sleep(150); }
    await sleep(450);

    // 校验 8 层 Z-Index 令牌与布局预设切换 + 真 reload 持久化
    const layoutCheck = await evalJs(`(() => {
      const api = window.__FT_V1100_API__;
      const cs = getComputedStyle(document.documentElement);
      const tokens = ['--z-viewport-hud','--z-dock-panel','--z-drawer','--z-popover','--z-context-menu','--z-modal-cmd','--z-loading-overlay','--z-toast'].map((k) => Number(cs.getPropertyValue(k).trim()));
      api.layoutManager.applyPreset('wide_viewport');
      const vpW = document.getElementById('viewport-wrap').getBoundingClientRect().width;
      return { theme: document.documentElement.dataset.ftTheme, tokens, vpRatio: vpW / window.innerWidth, stored: localStorage.getItem('ft.editor.layoutPreset') };
    })()`);
    assert.equal(layoutCheck.theme, 'song_dunhuang');
    assert.deepEqual(layoutCheck.tokens, [300, 400, 600, 700, 800, 900, 950, 1000]);
    assert.ok(layoutCheck.vpRatio >= 0.9, `wide_viewport 视口占比须 >=90%, 实测 ${(layoutCheck.vpRatio * 100).toFixed(1)}%`);
    assert.equal(layoutCheck.stored, 'wide_viewport');

    await cdp.send('Page.reload', { ignoreCache: false });
    for (let i = 0; i < 60; i += 1) { if (await evalJs('Boolean(window.__FT_V1100_API__)')) break; await sleep(150); }
    await sleep(400);
    const afterReloadPreset = await evalJs(`(() => {
      const api = window.__FT_V1100_API__;
      const id = api.layoutManager.getActivePresetId();
      api.layoutManager.applyPreset('default');
      return id;
    })()`);
    assert.equal(afterReloadPreset, 'wide_viewport', '页面刷新后必须完整恢复持久化的 wide_viewport 布局预设');

    // 多选混合态 + LookDev 预览色球渲染 + 截图 #2 + 单次原子批量编辑与撤销
    const multiPrep = await evalJs(`(() => {
      const api = window.__FT_V1100_API__;
      const meshes = api.world.listAllGameObjects().filter((g) => !g.isDestroyed && g.getComponent('FtMeshRenderer'));
      let a = meshes[0], b = meshes.find((g) => g.id !== a.id && Math.abs((g.getComponent('FtMeshRenderer').props.roughness ?? 0.5) - (a.getComponent('FtMeshRenderer').props.roughness ?? 0.5)) > 0.05) || meshes[1];
      if (Math.abs((a.getComponent('FtMeshRenderer').props.roughness ?? 0.5) - (b.getComponent('FtMeshRenderer').props.roughness ?? 0.5)) < 0.05) {
        api.bus.execute({ op: 'SET_PROPERTY', id: b.id, componentType: 'FtMeshRenderer', field: 'roughness', value: 0.85 }, { source: 'human' });
      }
      api.inspector.setSelection([a.id, b.id]);
      const rA0 = a.getComponent('FtMeshRenderer').props.roughness;
      const rB0 = b.getComponent('FtMeshRenderer').props.roughness;
      const ldCard = document.querySelector('[data-ft-lookdev-card="1"]');
      const ldCanvas = ldCard?.querySelector('canvas');
      let nonZeroPx = 0;
      if (ldCanvas) {
        const d = ldCanvas.getContext('2d').getImageData(0, 0, ldCanvas.width, ldCanvas.height).data;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 20) nonZeroPx += 1;
      }
      const mixedCount = document.querySelectorAll('[data-det-mixed="1"]').length;
      const hasMixedText = (document.querySelector('[data-ft-details-inspector="1"]')?.textContent || '').includes('— (多值混合)');
      return { idA: a.id, idB: b.id, rA0, rB0, hasLdCard: Boolean(ldCard), nonZeroPx, mixedCount, hasMixedText };
    })()`);
    assert.equal(multiPrep.hasLdCard, true, '多选 PBR 物体须渲染 LookDev 预览卡片');
    assert.ok(multiPrep.nonZeroPx > 500, `LookDev 2D 色球画布须非空白 (${multiPrep.nonZeroPx}px)`);
    assert.ok(multiPrep.mixedCount >= 1 && multiPrep.hasMixedText, '多选不同属性须展示 — (多值混合)');
    await sleep(300);
    await capturePng('02_v1100_fteditor_phase3_multiselect_lookdev_layout.png');

    const batchUndo = await evalJs(`(() => {
      const api = window.__FT_V1100_API__;
      const a = api.world.findById(${JSON.stringify(multiPrep.idA)}), b = api.world.findById(${JSON.stringify(multiPrep.idB)});
      const depth0 = api.bus.getHistoryStats().undoDepth;
      const res = api.inspector.setFieldValue('FtMeshRenderer', 'roughness', 0.37);
      const depth1 = api.bus.getHistoryStats().undoDepth;
      const midA = a.getComponent('FtMeshRenderer').props.roughness, midB = b.getComponent('FtMeshRenderer').props.roughness;
      api.bus.undo();
      const endA = a.getComponent('FtMeshRenderer').props.roughness, endB = b.getComponent('FtMeshRenderer').props.roughness;
      return { ok: res.ok, depthDelta: depth1 - depth0, midA, midB, endA, endB };
    })()`);
    assert.equal(batchUndo.ok, true);
    assert.equal(batchUndo.depthDelta, 1, '多选批量编辑须打包为单次原子 BATCH 事务');
    assert.ok(Math.abs(batchUndo.midA - 0.37) < 1e-4 && Math.abs(batchUndo.midB - 0.37) < 1e-4);
    assert.ok(Math.abs(batchUndo.endA - multiPrep.rA0) < 1e-4 && Math.abs(batchUndo.endB - multiPrep.rB0) < 1e-4, '单次 Undo 须精准还原多选原始各自属性值');

    // Ctrl+/ 快捷键速查弹窗 + Z-Index 层级实证 + 截图 #3 + Esc 关闭
    const scOpen = await evalJs(`(() => {
      const api = window.__FT_V1100_API__;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', code: 'Slash', ctrlKey: true, bubbles: true, cancelable: true }));
      const modalEl = document.querySelector('[data-ft-shortcut-help-modal="1"]');
      const barEl = document.querySelector('[data-ft-control-bar="1"], .ft-sc-bar');
      const zModal = modalEl ? Number(getComputedStyle(modalEl).zIndex) : 0;
      const zBar = barEl ? Number(getComputedStyle(barEl).zIndex) : 300;
      return { open: api.shortcutModal.isOpen(), zModal, zBar, groups: document.querySelectorAll('[data-shortcut-group]').length };
    })()`);
    assert.equal(scOpen.open, true, 'Ctrl+/ 必须呼出快捷键速查弹窗');
    assert.equal(scOpen.zModal, 900);
    assert.ok(scOpen.zModal > scOpen.zBar, `快捷键弹窗 zIndex(${scOpen.zModal}) 须高于视口控条(${scOpen.zBar})`);
    assert.ok(scOpen.groups >= 3);
    await sleep(250);
    await capturePng('03_v1100_fteditor_phase3_shortcuts_and_tokens.png');

    const scClosed = await evalJs(`(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      return window.__FT_V1100_API__.shortcutModal.isOpen();
    })()`);
    assert.equal(scClosed, false, 'Esc 必须关闭快捷键速查弹窗');

    assert.equal(errors.length, 0, `页面存在控制台/异常报错: ${errors.join(' | ')}`);
    assert.equal(httpErrors.length, 0, `页面存在 HTTP >= 400 报错: ${httpErrors.join(' | ')}`);
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc: chrome, devServerProc: srvFull, userDataDir });
    try { srvNoCom.kill(); srvNoCom.unref?.(); } catch (err) { void err; }
  }
});
