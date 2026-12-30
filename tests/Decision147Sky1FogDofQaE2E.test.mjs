// Decision147Sky1FogDofQaE2E.test.mjs — 决策 #147 Wave 2 红军对抗 E2E 回归（<=360L · 0 盘符 · 0 空 catch）。
// 覆盖 4 大硬核验收靶点：
//   1. 行预算（含 WebGpuVirtualMeshRenderer <=450L）/ 卫生门禁 / 4 张 1440×810 高清实拍留档核查；
//   2. SimpleDOF 全/半分辨 4 轮 +0/+0 与 AtmosphereComposite/Froxel 三模热切 4 轮 +0/+0；
//   3. 隔离无锁 Chromium 真机 Dawn WebGPU 验真：SimpleDOF 两头对称模糊 + _Debug + 全/半分辨 0-BindGroup、Froxel mieG (0.15 vs 0.85) 真迎光增亮、SphereFog 热切、Sky1 主光联动与无主光归零。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import { createWebGpuSimpleDofPass, evaluatePowerSimpleDofRateCpu } from '../foundation/post-process/index.js';
import {
  createWebGpuAtmosphericSkyLutSystem,
  createWebGpuAtmosphereCompositePass,
  deriveSky1EnvironmentFromMainLight,
  evaluateFtSphereFogCpu,
} from '../foundation/atmosphere/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const findFreePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
  s.on('error', rej);
});

function findChromeBin() {
  for (const r of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)) {
    for (const sub of [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']]) {
      const p = path.join(r, ...sub);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(url)).ok) return; } catch (e) { void e; }
    await waitMs(100);
  }
  throw new Error(`HTTP timeout: ${url}`);
}

class MiniCdp {
  constructor(wsUrl) {
    this.id = 1; this.pending = new Map();
    this.consoleErrors = []; this.gpuWarnings = []; this.pageErrors = []; this.httpErrors = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error))); else res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') this.pageErrors.push(m.params?.exceptionDetails?.text || 'exception');
      else if (m.method === 'Console.messageAdded') {
        const msg = m.params?.message || {};
        if (msg.level === 'error') this.consoleErrors.push(msg.text || 'console.error');
        else if (msg.level === 'warning' && /webgpu|dawn|validation|wgpu/i.test(msg.text || '')) this.gpuWarnings.push(msg.text);
      } else if (m.method === 'Network.responseReceived' && Number(m.params?.response?.status || 0) >= 400) {
        this.httpErrors.push(`${m.params.response.status} ${m.params?.response?.url || ''}`);
      }
    });
  }
  send(method, params = {}) { const id = this.id++; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error'); return r.result?.value; }
  close() { try { this.ws.close(); } catch (e) { void e; } }
}

async function waitUntil(cdp, expr, maxMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    if (await cdp.eval(expr)) return true;
    await waitMs(100);
  }
  return false;
}

async function samplePngRegions(cdp, b64, regions) {
  return cdp.eval(`(async () => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + ${JSON.stringify(b64)};
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const out = {};
    for (const [name, [rx, ry, rw, rh]] of Object.entries(${JSON.stringify(regions)})) {
      const x0 = Math.floor(rx * c.width), y0 = Math.floor(ry * c.height);
      const w = Math.max(4, Math.floor(rw * c.width)), h = Math.max(4, Math.floor(rh * c.height));
      const d = ctx.getImageData(x0, y0, w, h).data;
      let sumL = 0, sumR = 0, sumG = 0, edge = 0, cnt = 0;
      const luma = (px, py) => { const i = (py * w + px) * 4; return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; };
      for (let py = 0; py < h; py += 1) {
        for (let px = 0; px < w; px += 1) {
          const i = (py * w + px) * 4;
          sumR += d[i]; sumG += d[i + 1]; sumL += luma(px, py);
          if (px + 1 < w && py + 1 < h) edge += Math.abs(luma(px + 1, py) - luma(px, py)) + Math.abs(luma(px, py + 1) - luma(px, py));
          cnt += 1;
        }
      }
      out[name] = { meanLuma: sumL / cnt, meanR: sumR / cnt, meanG: sumG / cnt, edgeEnergy: edge / cnt };
    }
    return out;
  })()`);
}

function makeMockGpuDevice() {
  const tracker = { bufAlive: 0, texAlive: 0, bgCreated: 0 };
  const device = {
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createSampler: () => ({}),
    createBuffer: () => { tracker.bufAlive += 1; return { destroy() { tracker.bufAlive -= 1; } }; },
    createTexture: () => { tracker.texAlive += 1; return { createView: () => ({}), destroy() { tracker.texAlive -= 1; } }; },
    createBindGroup: () => { tracker.bgCreated += 1; return {}; },
    queue: { writeBuffer() {} },
  };
  const encoder = { beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }) };
  return { device, encoder, tracker };
}

test('D147-QA-01: 行预算守门 + 卫生审计 + 4 张 1440×810 高清实拍留档核查', () => {
  const budgets = [
    ['foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js', 450],
    ['foundation/post-process/WebGpuSimpleDofPass.js', 260],
    ['foundation/post-process/WebGpuSimplePostShaders.js', 320],
    ['foundation/atmosphere/FtSphereFogMath.js', 220],
    ['foundation/atmosphere/FtSky1ProceduralWgsl.js', 320],
    ['foundation/atmosphere/WebGpuAtmosphereCompositePass.js', 365],
    ['foundation/atmosphere/AtmosphericSkyLutSystem.js', 360],
  ];
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出预算 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 严禁空 catch`);
    assert.equal(/(?:^|[^A-Za-z0-9_])[A-Za-z]:\\/.test(src) || /file:\/\/\/[A-Za-z]:\//.test(src), false, `${rel} 严禁盘符`);
    const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(/\.innerHTML\b/.test(noComments), false, `${rel} 严禁动态 innerHTML`);
  }
  const verifyDir = path.join(ENGINE_ROOT, 'tmp', 'd147-sky1-fog-dof-verify');
  for (const png of [
    '01_v0920_simpledof_mid_sharp_near_far_blur.png',
    '02_v0920_simpledof_debug_focus_band.png',
    '03_v0920_spherefog_vs_froxel_mieg.png',
    '04_v0920_sky1_sun_clouds_mainlight_sync.png',
  ]) {
    const full = path.join(verifyDir, png);
    assert.ok(fs.existsSync(full), `缺少高清留档图: ${png}`);
    const b = fs.readFileSync(full);
    assert.equal(b.readUInt32BE(0), 0x89504e47);
    assert.ok(b.readUInt32BE(16) >= 1440 && b.readUInt32BE(20) >= 810, `${png} 分辨率不足 1440×810`);
  }
});

test('D147-QA-02: SimpleDOF 全/半分辨 4 轮 +0/+0 + Sky1/SphereFog/Froxel 三模热切 4 轮 +0/+0 与无主光归零', () => {
  assert.equal(evaluatePowerSimpleDofRateCpu(26, { focusDistance: 26, depthRange: 6, transitionMeters: 10 }), 0);
  const nearR = evaluatePowerSimpleDofRateCpu(14, { focusDistance: 26, depthRange: 6, transitionMeters: 10 });
  const farR = evaluatePowerSimpleDofRateCpu(38, { focusDistance: 26, depthRange: 6, transitionMeters: 10 });
  assert.ok(Math.abs(nearR - farR) < 1e-6 && nearR > 0.5, 'SimpleDOF 前景与远景必须严格对称');

  const noSunEnv = deriveSky1EnvironmentFromMainLight({ enabled: false, intensity: 3.1, direction: [0, 1, 0] });
  assert.equal(noSunEnv.mainLightEnabled, false);
  assert.equal(noSunEnv.sunIntensity, 0);
  const nearFog = evaluateFtSphereFogCpu([0.8, 0.4, 0.2], [0, 2, 10], [0, 2, 0]);
  const farFog = evaluateFtSphereFogCpu([0.8, 0.4, 0.2], [0, 2, 260], [0, 2, 0]);
  assert.ok(farFog.depthFactor > nearFog.depthFactor + 0.5);

  const { device, encoder, tracker } = makeMockGpuDevice();
  const invVp = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const vSrc = { id: 's' }, vDep = { id: 'd' }, vDst = { id: 'o' };

  for (let round = 0; round < 4; round += 1) {
    const reg = createFtConfigRegistry();
    const dof = createWebGpuSimpleDofPass({ device, configRegistry: reg, enabled: true, mode: 2, tapCount: 8 });
    dof.encode(encoder, { width: 1440, height: 810, hdrSrcView: vSrc, mergedDepthView: vDep, hdrDstView: vDst });
    const bgFull0 = tracker.bgCreated;
    for (let f = 0; f < 6; f += 1) dof.encode(encoder, { width: 1440, height: 810, hdrSrcView: vSrc, mergedDepthView: vDep, hdrDstView: vDst });
    assert.equal(tracker.bgCreated, bgFull0, 'SimpleDOF 全分辨稳态必须 0-BindGroup');

    dof.encode(encoder, { width: 2560, height: 1440, hdrSrcView: vSrc, mergedDepthView: vDep, hdrDstView: vDst });
    assert.equal(dof.getStats().halfResActive, true);
    const bgHalf0 = tracker.bgCreated;
    for (let f = 0; f < 6; f += 1) dof.encode(encoder, { width: 2560, height: 1440, hdrSrcView: vSrc, mergedDepthView: vDep, hdrDstView: vDst });
    assert.equal(tracker.bgCreated, bgHalf0, 'SimpleDOF 2K/4K 半分辨稳态必须 0-BindGroup');
    dof.dispose();

    const atmo = createWebGpuAtmosphericSkyLutSystem({ device, configRegistry: reg, enableFroxelFog: true, mieG: 0.15 });
    const comp = createWebGpuAtmosphereCompositePass({ device, configRegistry: reg, enabled: true, skyMode: 'sky1', fogMode: 'froxel_3d' });
    atmo.encode(encoder, { invVp16: invVp, camPos3: [0, 5, 0], mainLight: { enabled: true, direction: [0, 0.5, -0.86], intensity: 3.1 } });
    assert.ok(Math.abs(atmo.getLastFroxelUniforms()[23] - 0.15) < 1e-5);
    atmo.setMieG(0.85);
    atmo.encode(encoder, { invVp16: invVp, camPos3: [0, 5, 0], mainLight: { enabled: true, direction: [0, 0.5, -0.86], intensity: 3.1 } });
    assert.ok(Math.abs(atmo.getLastFroxelUniforms()[23] - 0.85) < 1e-5);

    comp.encode(encoder, { width: 1280, height: 720, invVp16: invVp, hdrSrcView: vSrc, depthView: vDep, skyLutView: atmo.getSkyLutView(), froxelView: atmo.getFroxelView(), hdrDstView: vDst });
    comp.setFogMode('sphere_fog');
    comp.encode(encoder, { width: 1280, height: 720, invVp16: invVp, hdrSrcView: vSrc, depthView: vDep, skyLutView: atmo.getSkyLutView(), froxelView: atmo.getFroxelView(), hdrDstView: vDst });
    comp.encode(encoder, { width: 1280, height: 720, invVp16: invVp, mainLight: { enabled: false }, hdrSrcView: vSrc, depthView: vDep, skyLutView: atmo.getSkyLutView(), froxelView: atmo.getFroxelView(), hdrDstView: vDst });
    assert.equal(comp.getStats().mainLightActive, false);
    comp.dispose();
    atmo.dispose();
  }
  assert.equal(tracker.bufAlive, 0, '4 轮销毁后 GPUBuffer 必须 +0/+0');
  assert.equal(tracker.texAlive, 0, '4 轮销毁后 GPUTexture 必须 +0/+0');
});

test('D147-QA-03: 隔离无锁 Chromium 真机 WebGPU 回归（SimpleDOF两头模糊+Debug / Froxel mieG真增亮 / SphereFog / Sky1无主光归零）', { timeout: 120000 }, async (t) => {
  const chromeBin = findChromeBin();
  if (!chromeBin) { t.skip('未检测到 Chrome/Edge'); return; }

  const devPort = await findFreePort();
  const cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d147-e2e-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let browserProc = null, cdp = null;

  try {
    const url = `http://127.0.0.1:${devPort}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html`;
    await waitHttpOk(url);
    browserProc = spawn(chromeBin, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1280,720', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--disable-frame-rate-limit', '--disable-gpu-vsync', '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: 'ignore' });

    let wsUrl = null;
    for (let i = 0; i < 60; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const pg = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (pg) { wsUrl = pg.webSocketDebuggerUrl; break; }
      } catch (e) { void e; }
      await waitMs(120);
    }
    assert.ok(wsUrl, 'CDP 连接超时');

    cdp = new MiniCdp(wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__BG_COUNT__ = 0; window.__GPU_ERRORS__ = [];
        if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype?.createBindGroup) {
          const orig = GPUDevice.prototype.createBindGroup;
          GPUDevice.prototype.createBindGroup = function(...a) { window.__BG_COUNT__ += 1; return orig.apply(this, a); };
        }
        if (typeof GPUAdapter !== 'undefined' && GPUAdapter.prototype?.requestDevice) {
          const origReq = GPUAdapter.prototype.requestDevice;
          GPUAdapter.prototype.requestDevice = async function(...a) {
            const dev = await origReq.apply(this, a);
            dev.addEventListener?.('uncapturederror', (ev) => window.__GPU_ERRORS__.push(ev?.error?.message || String(ev)));
            return dev;
          };
        }
      })();`,
    });

    await cdp.send('Page.navigate', { url });
    assert.equal(await waitUntil(cdp, `Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`, 45000), true);
    await waitMs(450);

    // 1. SimpleDOF 两头模糊 + _Debug + 0-BindGroup
    await cdp.eval(`(() => { const a = window.__FT_REAL_NANITE_API__; a.setSkyMode('sky1'); a.setFogMode('off'); a.setMainDirectionalLight({ enabled: true, elevationDeg: 28, azimuthDeg: 38, intensity: 3.2 }); a.setCameraPose([0.5, 5.2, -67.5], 24, 0.28, 0.16); a.setSimpleDofEnabled(false); })()`);
    await waitMs(450);
    const dofOff = await samplePngRegions(cdp, (await cdp.send('Page.captureScreenshot', { format: 'png' })).data, { near: [0.33, 0.72, 0.10, 0.24], far: [0.70, 0.14, 0.24, 0.24] });

    await cdp.eval(`window.__FT_REAL_NANITE_API__.setSimpleDofParams({ enabled: true, mode: 2, focusDistance: 22, depthRange: 4.5, transitionMeters: 8, blurSize: 5.2, tapCount: 8, debugMode: false });`);
    await waitMs(450);
    await cdp.eval(`window.__BG_COUNT__ = 0;`);
    await waitMs(400);
    assert.equal(await cdp.eval(`window.__BG_COUNT__`), 0, 'SimpleDOF 稳态必须 0-BindGroup');
    const dofOn = await samplePngRegions(cdp, (await cdp.send('Page.captureScreenshot', { format: 'png' })).data, { near: [0.33, 0.72, 0.10, 0.24], far: [0.70, 0.14, 0.24, 0.24] });
    assert.ok(dofOn.near.edgeEnergy < dofOff.near.edgeEnergy * 0.75, 'SimpleDOF 前景必须明显变模糊');
    assert.ok(dofOn.far.edgeEnergy < dofOff.far.edgeEnergy * 0.75, 'SimpleDOF 远景必须明显变模糊');

    await cdp.eval(`window.__FT_REAL_NANITE_API__.setSimpleDofParams({ debugMode: true });`);
    await waitMs(400);
    const dofDbg = await samplePngRegions(cdp, (await cdp.send('Page.captureScreenshot', { format: 'png' })).data, { far: [0.70, 0.14, 0.24, 0.24] });
    assert.ok(dofDbg.far.meanR - dofDbg.far.meanG > 60, 'SimpleDOF Debug 模糊带必须叠加鲜明红色提示');
    await cdp.eval(`window.__FT_REAL_NANITE_API__.setSimpleDofParams({ enabled: false, debugMode: false });`);

    // 2. Froxel mieG (0.15 vs 0.85) 真迎光增亮 + SphereFog 热切 0-BindGroup
    await cdp.eval(`(() => { const a = window.__FT_REAL_NANITE_API__; a.setMainDirectionalLight({ enabled: true, elevationDeg: 14, azimuthDeg: -75, intensity: 3.4 }); a.setCameraPose([-2, 16.5, -72], 24, -0.22, 0.04); a.setFogMode('froxel_3d'); a.setFroxelMieG(0.15); })()`);
    await waitMs(450);
    const fLow = await samplePngRegions(cdp, (await cdp.send('Page.captureScreenshot', { format: 'png' })).data, { ridge: [0.46, 0.22, 0.28, 0.34] });
    await cdp.eval(`window.__FT_REAL_NANITE_API__.setFroxelMieG(0.85);`);
    await waitMs(450);
    const fHigh = await samplePngRegions(cdp, (await cdp.send('Page.captureScreenshot', { format: 'png' })).data, { ridge: [0.46, 0.22, 0.28, 0.34] });
    assert.ok(fHigh.ridge.meanLuma > fLow.ridge.meanLuma + 2.0, `Froxel mieG 0.85 迎光像素必须真实增亮 (${fLow.ridge.meanLuma} -> ${fHigh.ridge.meanLuma})`);

    await cdp.eval(`window.__FT_REAL_NANITE_API__.setFogMode('sphere_fog');`);
    await waitMs(350);
    await cdp.eval(`window.__BG_COUNT__ = 0;`);
    await waitMs(400);
    assert.equal(await cdp.eval(`window.__BG_COUNT__`), 0, 'SphereFog 稳态必须 0-BindGroup');

    // 3. Sky1 无主光诚实归零（无默认假太阳）
    const daySky = await samplePngRegions(cdp, (await cdp.send('Page.captureScreenshot', { format: 'png' })).data, { sky: [0.35, 0.05, 0.60, 0.30] });
    const dis = await cdp.eval(`(() => { const a = window.__FT_REAL_NANITE_API__; a.setFogMode('off'); a.setMainDirectionalLight({ enabled: false }); return a.getMainDirectionalLight(); })()`);
    assert.equal(dis.rendererSun.enabled, false);
    assert.equal(dis.rendererSun.intensity, 0);
    await waitMs(450);
    const darkSky = await samplePngRegions(cdp, (await cdp.send('Page.captureScreenshot', { format: 'png' })).data, { sky: [0.35, 0.05, 0.60, 0.30] });
    assert.ok(darkSky.sky.meanLuma < daySky.sky.meanLuma * 0.4, '禁用主方向光后 Sky1 必须诚实转入暗夜态');

    assert.deepEqual(await cdp.eval(`window.__GPU_ERRORS__ || []`), []);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.gpuWarnings, []);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.httpErrors, []);
  } finally {
    if (cdp) { try { await cdp.send('Browser.close'); } catch (e) { void e; } cdp.close(); }
    try { browserProc?.kill(); } catch (e) { void e; }
    try { devProc?.kill(); } catch (e) { void e; }
    await waitMs(350);
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (e) { void e; }
  }
});
