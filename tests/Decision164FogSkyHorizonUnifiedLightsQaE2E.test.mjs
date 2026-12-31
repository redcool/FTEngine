// Decision164FogSkyHorizonUnifiedLightsQaE2E.test.mjs — 决策 #164 Wave 2 (T-20261231-016) 雾效三模式/Sky1地平线去白线/统一平等光源红军终验 E2E（<=360L）。
// 覆盖：1) 清理旧 V1040 断言与迁移注释 + 4 轮大气/雾效/光源仓库 +0/+0 + --release 0 B 剥离；
//       2) 隔离无锁 Chromium 真机 WebGPU 像素级验证：-1°/8° 日落 Sky1 地平线平滑零纯白激光线；
//       3) 像素级验证 off 零雾 vs sphere_fog 远景球雾 vs froxel_3d 真可见体积雾与 mieG 前向散射响应 + 0-BindGroup；
//       4) 验证 v0920 左侧无特殊主光 + 大纲/Gizmo/Inspector 平等管理 directional/point/spot + 顺位接管/删光暗夜/+平行光恢复 + 3 张 1440×810 高清留档。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SafeCdpClient, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';
import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import {
  FT_FOG_MODES, FT_SKY_MODES,
  createWebGpuAtmosphericSkyLutSystem, createWebGpuAtmosphereCompositePass,
} from '../foundation/atmosphere/index.js';
import { createV0920UnifiedLightsStore, FT_LIGHT_TYPES } from '../examples/v0920-helper/V0920UnifiedLightsStore.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const TOOLS_ROOT = path.join(WORKSPACE_ROOT, 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd164-verify');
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

async function analyzePngRegion(cdp, b64, rectNorm) {
  return cdp.eval(`(async () => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + ${JSON.stringify(b64)};
    await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
    const [rx, ry, rw, rh] = ${JSON.stringify(rectNorm)};
    const x0 = Math.floor(rx * img.width), y0 = Math.floor(ry * img.height);
    const w = Math.max(1, Math.floor(rw * img.width)), h = Math.max(1, Math.floor(rh * img.height));
    const d = ctx.getImageData(x0, y0, w, h).data;
    let sumR = 0, sumG = 0, sumB = 0, sumL = 0, whitePx = 0, maxRowL = 0, maxRowJump = 0, prevRowL = -1;
    const n = w * h;
    for (let y = 0; y < h; y += 1) {
      let rowL = 0;
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        sumR += r; sumG += g; sumB += b; sumL += lum; rowL += lum;
        if (r >= 250 && g >= 250 && b >= 250) whitePx += 1;
      }
      rowL /= w;
      if (rowL > maxRowL) maxRowL = rowL;
      if (prevRowL >= 0) maxRowJump = Math.max(maxRowJump, Math.abs(rowL - prevRowL));
      prevRowL = rowL;
    }
    return { meanR: sumR / n, meanG: sumG / n, meanB: sumB / n, meanL: sumL / n, whiteRatio: whitePx / n, maxRowL, maxRowJump };
  })()`);
}

async function diffPngRegion(cdp, b64A, b64B, rectNorm) {
  return cdp.eval(`(async () => {
    const load = async (s) => { const im = new Image(); im.src = 'data:image/png;base64,' + s; await im.decode(); return im; };
    const [imA, imB] = await Promise.all([load(${JSON.stringify(b64A)}), load(${JSON.stringify(b64B)})]);
    const cA = document.createElement('canvas'); cA.width = imA.width; cA.height = imA.height; cA.getContext('2d').drawImage(imA, 0, 0);
    const cB = document.createElement('canvas'); cB.width = imB.width; cB.height = imB.height; cB.getContext('2d').drawImage(imB, 0, 0);
    const [rx, ry, rw, rh] = ${JSON.stringify(rectNorm)};
    const x0 = Math.floor(rx * imA.width), y0 = Math.floor(ry * imA.height);
    const w = Math.max(1, Math.floor(rw * imA.width)), h = Math.max(1, Math.floor(rh * imA.height));
    const dA = cA.getContext('2d').getImageData(x0, y0, w, h).data;
    const dB = cB.getContext('2d').getImageData(x0, y0, w, h).data;
    let diff = 0, sumLA = 0, sumLB = 0;
    const n = w * h;
    for (let i = 0; i < dA.length; i += 4) {
      diff += (Math.abs(dA[i] - dB[i]) + Math.abs(dA[i + 1] - dB[i + 1]) + Math.abs(dA[i + 2] - dB[i + 2])) / 3;
      sumLA += 0.2126 * dA[i] + 0.7152 * dA[i + 1] + 0.0722 * dA[i + 2];
      sumLB += 0.2126 * dB[i] + 0.7152 * dB[i + 1] + 0.0722 * dB[i + 2];
    }
    return { meanDiff: diff / n, meanLA: sumLA / n, meanLB: sumLB / n };
  })()`);
}

test('D164-QA-01: 清理 V1040 旧断言与迁移注释 + 4 轮大气/雾效/光源仓库 +0/+0 + --release 0 B 剥离', async () => {
  const v0920Src = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html'), 'utf8');
  assert.equal(v0920Src.includes('rng-sun-el'), false, 'v0920 全文须彻底清零 rng-sun-el 残留与迁移注释');
  assert.equal(v0920Src.includes('btn-main-sun'), false, 'v0920 全文须彻底清零 btn-main-sun');
  assert.equal(v0920Src.includes('mainLightState'), false, 'v0920 全文须彻底清零特权单例 mainLightState');
  const v1040TestSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'tests/V1040SfcRenderPipelineAndSoftParticles.test.mjs'), 'utf8');
  assert.equal(v1040TestSrc.includes('id="rng-sun-el"'), false, 'V1040 单测旧 id="rng-sun-el" 断言须升级清理');
  assert.ok(v1040TestSrc.includes('createV0920UnifiedLightsStore'));

  // 4 轮大气 + 雾效三模 + 平等光源集合创建销毁 +0/+0
  for (let r = 0; r < 4; r += 1) {
    let created = 0, destroyed = 0;
    const mockDev = {
      createShaderModule: ({ code }) => ({ code }),
      createComputePipeline: (d) => ({ d, getBindGroupLayout: () => ({}) }),
      createSampler: (d) => ({ d }),
      createBuffer: (d) => { created += 1; return { size: d.size, destroy: () => { destroyed += 1; } }; },
      createTexture: (d) => { created += 1; return { d, createView: () => ({ id: created }), destroy: () => { destroyed += 1; } }; },
      createBindGroup: (d) => ({ d }),
      queue: { writeBuffer() {} },
    };
    const mockEnc = { beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }) };
    const reg = createFtConfigRegistry();
    const atmo = createWebGpuAtmosphericSkyLutSystem({ device: mockDev, configRegistry: reg, enableFroxelFog: true, mieG: 0.25 });
    const comp = createWebGpuAtmosphereCompositePass({ device: mockDev, configRegistry: reg, enabled: true, skyMode: FT_SKY_MODES.SKY1, fogMode: FT_FOG_MODES.OFF });
    const idMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    for (const fm of [FT_FOG_MODES.OFF, FT_FOG_MODES.SPHERE_FOG, FT_FOG_MODES.FROXEL_3D]) {
      comp.setFogMode(fm);
      atmo.setMieG(fm === FT_FOG_MODES.FROXEL_3D ? 0.85 : 0.2);
      atmo.encode(mockEnc, { invVp16: idMat, camPos3: [0, 12, 0], mainLight: { enabled: true, direction: [0.99, -0.017, 0.14], color: [1, 0.9, 0.8], intensity: 3.1 } });
      comp.encode(mockEnc, { width: 640, height: 360, invVp16: idMat, mainLight: { enabled: true, direction: [0.99, -0.017, 0.14], color: [1, 0.9, 0.8], intensity: 3.1 }, hdrSrcView: { id: 'a' }, depthView: { id: 'd' }, skyLutView: atmo.getSkyLutView(), froxelView: atmo.getFroxelView(), hdrDstView: { id: 'b' } });
    }
    comp.dispose(); atmo.dispose();
    assert.equal(created, destroyed, '大气/雾效 dispose 后 GPU 资源计数必须严格 +0');

    const store = createV0920UnifiedLightsStore();
    store.resetForScene('ue5_canyon_original');
    const d2 = store.addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, elevationDeg: 35, azimuthDeg: -20, intensity: 2.5 });
    store.removeLight('directional_light_1');
    assert.equal(store.resolveActiveSunLight().id, d2.id);
    store.clearAllLights();
    assert.equal(store.resolveActiveSunLight().intensity, 0);
  }

  // 真包 --release 保留 L0 大气/雾效核心并 0 B 物理剥离 editor/
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d164-qa-rel-'));
  try {
    const src = path.join(tmpRoot, 'app'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'foundation', 'atmosphere'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d164-qa');\n");
    for (const f of ['FtSky1ProceduralWgsl.js', 'AtmosphericSkyLutSystem.js', 'WebGpuAtmosphereCompositePass.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'foundation', 'atmosphere', f), path.join(src, 'FTEngine', 'foundation', 'atmosphere', f));
    }
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtInspectorPanel.js'), path.join(src, 'FTEngine', 'editor', 'FtInspectorPanel.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd164-qa', productName: 'D164 QA', appIdentifier: 'com.feitu.d164qa', version: '0.18.1.0', semverVersion: '0.18.1', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'foundation', 'atmosphere', 'FtSky1ProceduralWgsl.js')), true);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

test('D164-QA-02: 隔离无锁 Chromium 真机 WebGPU 实锤 Sky1 -1° 日落去白线 + 雾效三模像素对比 + 平等光源全链路 + 3 高清留档', async () => {
  const chromeExe = findBrowserExe();
  assert.ok(chromeExe, '未找到本机 Chrome/Edge 可执行文件');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const port = await findFreePort(), cdpPort = await findFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d164-cdp-'));
  const srv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(port)], { cwd: ENGINE_ROOT, stdio: 'pipe' });
  let chrome = null, cdp = null;

  try {
    chrome = spawn(chromeExe, [
      '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-frame-rate-limit', '--disable-gpu-vsync', '--enable-webgl', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--window-size=1440,810', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`, 'about:blank',
    ], { stdio: 'pipe' });
    await Promise.all([waitHttpOk(`http://127.0.0.1:${port}/__ft_health`, 15000), waitHttpOk(`http://127.0.0.1:${cdpPort}/json/version`, 15000)]);
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || list[0];
    const errors = [], httpErrors = [];
    cdp = new SafeCdpClient(target.webSocketDebuggerUrl, {
      defaultTimeoutMs: 30000,
      onEvent: (m) => {
        if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.text || 'exception');
        if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push((m.params.args || []).map((a) => a.value ?? a.description).join(' '));
        if (m.method === 'Network.responseReceived' && m.params?.response?.status >= 400) httpErrors.push(`${m.params.response.status}:${m.params.response.url}`);
      },
    });
    await cdp.ready;
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => { window.__BG_COUNT__ = 0; if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype?.createBindGroup) { const o = GPUDevice.prototype.createBindGroup; GPUDevice.prototype.createBindGroup = function(...a) { window.__BG_COUNT__ += 1; return o.apply(this, a); }; } })();`,
    });

    const snapPng = async (saveName = null) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      if (saveName) {
        const out = path.join(VERIFY_DIR, saveName);
        fs.writeFileSync(out, Buffer.from(data, 'base64'));
        assertValidPng1440x810(out);
      }
      return data;
    };

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html` });
    for (let i = 0; i < 120; i += 1) {
      if (await cdp.eval(`Boolean(window.__FT_REAL_NANITE_API__ && window.__v0920BootMetrics?.completed && document.getElementById('loading')?.style?.display === 'none')`)) break;
      await sleep(150);
    }
    await sleep(450);

    // === Part 1: 精准复现人类 -1° / 8° 日落场景，验证 Sky1 地平线柔和无纯白激光线 + 截图 #1 ===
    await cdp.eval(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      api.setAutoOrbit(false);
      api.setSkyMode('sky1');
      api.setFogMode('off');
      const dir = api.getPrimaryDirectionalLight();
      api.updateSceneLight(dir.id, { elevationDeg: -1, azimuthDeg: 8, intensity: 3.1 });
      // 抬升机位越过峡谷岩壁，平视面向 8° 方位开阔地平线（完整暴露 ray.y = 0 水平线验证无白刺）
      api.setCameraPose([-4, 78.0, -76], 18, 1.43, 0.02);
    })()`);
    await sleep(450);
    const b64Sunset = await snapPng('01_v0920_sky1_sunset_horizon_clean.png');
    const sunsetStats = await analyzePngRegion(cdp, b64Sunset, [0.35, 0.14, 0.58, 0.34]);
    assert.ok(sunsetStats.whiteRatio < 0.01, `Sky1 -1° 日落地平线严禁出现纯白过曝激光带: whiteRatio=${sunsetStats.whiteRatio.toFixed(4)}`);
    assert.ok(sunsetStats.maxRowL < 238, `Sky1 -1° 日落地平线行最大亮度须柔和无白刺: maxRowL=${sunsetStats.maxRowL.toFixed(1)}`);

    // === Part 2: 雾效三模式像素级实锤（off 零雾 vs sphere_fog vs froxel_3d + mieG 响应 + 0-BindGroup + 截图 #2） ===
    await cdp.eval(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      const dir = api.getPrimaryDirectionalLight();
      api.updateSceneLight(dir.id, { elevationDeg: 18, azimuthDeg: -68, intensity: 3.4 });
      api.setCameraPose([-2, 16.5, -72], 24, -0.22, 0.04);
      api.setFogMode('off');
    })()`);
    await sleep(450);
    const fogOffCheck = await cdp.eval(`({ mode: window.__FT_REAL_NANITE_API__.getFogMode(), atmoFog: window.__FT_REAL_NANITE_API__.getSkyLayerState().atmoComposite?.fogMode })`);
    assert.equal(fogOffCheck.mode, 'off');
    assert.equal(fogOffCheck.atmoFog, 'off');
    const b64Off = await snapPng();

    await cdp.eval(`window.__FT_REAL_NANITE_API__.setFogMode('sphere_fog');`);
    await sleep(450);
    const b64Sphere = await snapPng();
    const diffSphere = await diffPngRegion(cdp, b64Off, b64Sphere, [0.35, 0.25, 0.55, 0.50]);
    assert.ok(diffSphere.meanDiff > 2.5, `sphere_fog 相对 off 须呈现可见远景球雾差异: meanDiff=${diffSphere.meanDiff.toFixed(2)}`);

    await cdp.eval(`(() => { const a = window.__FT_REAL_NANITE_API__; a.setFogMode('froxel_3d'); a.setFroxelMieG(0.15); })()`);
    await sleep(450);
    const b64FroxLow = await snapPng();
    const diffFrox = await diffPngRegion(cdp, b64Off, b64FroxLow, [0.35, 0.25, 0.55, 0.50]);
    assert.ok(diffFrox.meanDiff > 3.5, `froxel_3d 相对 off 须呈现明显可见 3D 体积雾散射: meanDiff=${diffFrox.meanDiff.toFixed(2)}`);

    await cdp.eval(`window.__FT_REAL_NANITE_API__.setFroxelMieG(0.85);`);
    await sleep(450);
    await cdp.eval(`window.__BG_COUNT__ = 0;`);
    await sleep(350);
    assert.equal(await cdp.eval(`window.__BG_COUNT__`), 0, 'froxel_3d 稳态必须 0-BindGroup');
    const b64FroxHigh = await snapPng('02_v0920_fog_froxel_visible_vs_off.png');
    const diffMie = await diffPngRegion(cdp, b64FroxLow, b64FroxHigh, [0.35, 0.20, 0.55, 0.50]);
    assert.ok(diffMie.meanLB > diffMie.meanLA + 1.5, `Froxel mieG 0.15→0.85 迎光前向散射须真实变亮: ${diffMie.meanLA.toFixed(2)} -> ${diffMie.meanLB.toFixed(2)}`);

    // === Part 3: Unity/UE 统一平等光源模型全链路实锤（去左栏特殊主光 + 顺位接管 + 删光暗夜 + 一键恢复 + 截图 #3） ===
    const lightFlow = await cdp.eval(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      api.setFogMode('off');
      api.setCameraPose([-4, 15.5, -75], 24, 0.06, -0.04);
      const hud = document.getElementById('hud');
      const hasLegacySunUi = Boolean(hud?.querySelector('#btn-main-sun, #rng-sun-el, #rng-sun-az'));
      const hasEqualBtns = Boolean(hud?.querySelector('#btn-add-dir') && hud?.querySelector('#btn-add-point') && hud?.querySelector('#btn-add-spot'));
      const dir1 = api.getPrimaryDirectionalLight();
      const dir2 = api.addDirectionalLight({ label: 'Rim Directional', elevationDeg: 40, azimuthDeg: -30, intensity: 2.6 });
      const pt = api.addSceneLight({ type: 'point', x: -5, y: 8, z: -78, radius: 24, intensity: 14 });
      const sp = api.addSceneLight({ type: 'spot', x: 5, y: 10, z: -78, radius: 28, intensity: 16 });
      const counts4 = api.getSceneLightCounts();

      // 禁用第 1 盏 -> 第 2 盏自动顺位接管天空与 CSM
      api.updateSceneLight(dir1.id, { enabled: false });
      const promoted = api.getMainDirectionalLight();

      // 删除全部平行光 -> 诚实暗夜态
      api.deleteSceneLight(dir1.id);
      api.deleteSceneLight(dir2.id);
      const darkNight = api.getMainDirectionalLight();

      // 点击左侧 + 平行光 按钮 -> 立即恢复平行光与天空
      document.getElementById('btn-add-dir').click();
      const restored = api.getPrimaryDirectionalLight();
      api.updateSceneLight(restored.id, { elevationDeg: 22, azimuthDeg: 35, intensity: 3.5 });
      const afterRestore = api.getMainDirectionalLight();

      // 打开光源 Gizmo、右侧大纲与检视器并选中平等的 Directional Light
      const btnGz = document.getElementById('btn-light-gizmo');
      if (btnGz && !btnGz.classList.contains('active')) btnGz.click();
      const btnOut = document.getElementById('btn-top-outliner');
      if (btnOut && !btnOut.classList.contains('active')) btnOut.click();
      api.selectSceneLight(restored.id);
      return { hasLegacySunUi, hasEqualBtns, counts4, dir2Id: dir2.id, promotedId: promoted.id, promotedInt: promoted.effectiveIntensity, darkNight, afterRestore, restoredId: restored.id, ptId: pt.id, spId: sp.id };
    })()`);
    assert.equal(lightFlow.hasLegacySunUi, false, '左侧 #hud 严禁残留特殊主光按钮或高度方位滑块');
    assert.equal(lightFlow.hasEqualBtns, true, '左侧 #hud 须提供平等 +平行光 / +点光 / +聚光 按钮');
    assert.equal(lightFlow.counts4.directional, 2);
    assert.ok(lightFlow.counts4.point >= 1 && lightFlow.counts4.spot >= 1);
    assert.equal(lightFlow.promotedId, lightFlow.dir2Id, '禁用首盏平行光后次盏平行光须自动顺位接管');
    assert.ok(lightFlow.promotedInt > 0);
    assert.equal(lightFlow.darkNight.exists, false, '删光全部平行光后须诚实无平行光');
    assert.equal(lightFlow.darkNight.effectiveIntensity, 0, '无平行光时有效强度必须严格归零');
    assert.equal(lightFlow.darkNight.rendererSun?.intensity, 0, '无平行光时渲染器太阳光强度必须严格归零');
    assert.equal(lightFlow.afterRestore.exists, true, '点击 +平行光 后须立即恢复太阳光');
    assert.ok(lightFlow.afterRestore.effectiveIntensity > 3.0 && lightFlow.afterRestore.rendererSun?.intensity > 3.0);

    await sleep(450);
    const inspAndGizmo = await cdp.eval(`(() => {
      const svg = document.getElementById('gizmo-overlay');
      const dirRays = svg?.querySelectorAll('[data-dir-ray]').length || 0;
      const inspText = document.querySelector('.ft-insp-win')?.textContent || '';
      const outlText = document.querySelector('.ft-outl-win')?.textContent || '';
      return { dirRays, hasDirInInsp: inspText.includes('Directional Light') || inspText.includes('仰角'), hasDirInOutl: outlText.includes('Directional Light') };
    })()`);
    assert.equal(inspAndGizmo.dirRays, 8, '恢复后的平等平行光须实绘 8 条平行方向射线 Gizmo');
    assert.equal(inspAndGizmo.hasDirInInsp, true, '右侧 Inspector 须展示所选 Directional Light 属性');
    assert.equal(inspAndGizmo.hasDirInOutl, true, '大纲须平等列出 Directional Light');
    await snapPng('03_v0920_unified_directional_light_inspector.png');

    assert.equal(errors.length, 0, `页面存在控制台/异常报错: ${errors.join(' | ')}`);
    assert.equal(httpErrors.length, 0, `页面存在 HTTP >= 400 报错: ${httpErrors.join(' | ')}`);
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc: chrome, devServerProc: srv, userDataDir });
  }
});
