// Decision136Water2QaE2E.test.mjs — 决策 #136 Wave 3 (T-20261229-011) FTEngineQA 红军白盒审计（WGSL/CPU 1:1 等价 + 浮力双线性采样 + --no-commercial 零请求 + 3 张 1440×810 高清实拍，<=400L）。
// 严守：绝不触碰或关闭人类 Chrome！仅启动独立隔离 --user-data-dir 无头子进程并在 finally 先优雅 Browser.close 回收。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  WGSL_OCEAN_FFT_STOCKHAM_COMPUTE,
  WGSL_OCEAN_FFT_ASSEMBLE_COMPUTE,
  buildJonswapInitialSpectrumCpu,
  evaluateOceanFftCascadeCpu,
  buildSyntheticFtw2Buffer,
  FT_WATER2_TRACKS,
  FT_WATER2_BAKED_TIERS,
  createFtWater2DualTrackController,
} from '../rendering/water/index.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd136-water2-verify');

function findFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
    s.on('error', rej);
  });
}

function findIsolatedBrowserExe() {
  const envPath = process.env.CHROME_PATH ? String(process.env.CHROME_PATH).trim() : '';
  if (envPath && fs.existsSync(envPath)) return envPath;
  const pf = process.env.PROGRAMFILES || path.resolve(path.sep, 'Program Files');
  const pf86 = process.env['PROGRAMFILES(X86)'] || path.resolve(path.sep, 'Program Files (x86)');
  for (const p of [
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ]) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(url)).ok) return; } catch (err) { lastErr = err; }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`HTTP timeout: ${url} (${lastErr?.message || 'no response'})`);
}

/** 精确镜像 WGSL_OCEAN_FFT_STOCKHAM_COMPUTE + WGSL_OCEAN_FFT_ASSEMBLE_COMPUTE 的 f32 逐纹素参考执行器。 */
function simulateWgslOceanFftPipelineF32(spec, cascadeIdx, timeSec, choppiness, foamThreshold, foamIntensity = 1.65) {
  const N = spec.resolution, halfRes = N >> 1, log2Res = spec.log2Res, L = spec.cascadeLengths[cascadeIdx];
  const dk = 6.28318530718 / Math.max(1.0, L), f = Math.fround;
  const ping = new Float32Array(N * N * 4), pong = new Float32Array(N * N * 4);
  const base4 = cascadeIdx * N * N * 4;

  for (let y = 0; y < N; y += 1) {
    const my = y <= halfRes ? y : y - N;
    for (let x = 0; x < N; x += 1) {
      const mx = x <= halfRes ? x : x - N;
      const kx = f(mx * dk), kz = f(my * dk), kLen = f(Math.sqrt(f(kx * kx + kz * kz)));
      const idx = (y * N + x) * 4;
      if (kLen < 1e-6 || x === halfRes || y === halfRes) continue;
      const o = base4 + idx, w = f(Math.sqrt(f(9.81 * kLen)) * timeSec), c = f(Math.cos(w)), s = f(Math.sin(w));
      const hRe = f(f(spec.h0Data[o] * c - spec.h0Data[o + 1] * s) + f(spec.h0Data[o + 2] * c + spec.h0Data[o + 3] * s));
      const hIm = f(f(spec.h0Data[o] * s + spec.h0Data[o + 1] * c) + f(-spec.h0Data[o + 2] * s + spec.h0Data[o + 3] * c));
      const invK = f(choppiness / kLen);
      const dxRe = f(-f(kx * invK) * hIm), dxIm = f(f(kx * invK) * hRe);
      ping[idx] = f(hRe - dxIm); ping[idx + 1] = f(hIm + dxRe);
      ping[idx + 2] = f(-f(kz * invK) * hIm); ping[idx + 3] = f(f(kz * invK) * hRe);
    }
  }

  function runStockham1d(wg) {
    const nxt = new Float32Array(N * 4);
    for (let s = 0; s < log2Res; s += 1) {
      const m = 1 << s;
      for (let tid = 0; tid < halfRes; tid += 1) {
        const q = tid >> s, r = tid & (m - 1), bi = (tid + halfRes) * 4;
        const ang = f(3.14159265359 * r / m), c = f(Math.cos(ang)), sn = f(Math.sin(ang));
        const wb0 = f(wg[bi] * c - wg[bi + 1] * sn), wb1 = f(wg[bi] * sn + wg[bi + 1] * c);
        const wb2 = f(wg[bi + 2] * c - wg[bi + 3] * sn), wb3 = f(wg[bi + 2] * sn + wg[bi + 3] * c);
        const j0 = ((q << (s + 1)) + r) * 4, j1 = (((q << (s + 1)) + r) + m) * 4;
        nxt[j0] = f(wg[tid * 4] + wb0); nxt[j0 + 1] = f(wg[tid * 4 + 1] + wb1); nxt[j0 + 2] = f(wg[tid * 4 + 2] + wb2); nxt[j0 + 3] = f(wg[tid * 4 + 3] + wb3);
        nxt[j1] = f(wg[tid * 4] - wb0); nxt[j1 + 1] = f(wg[tid * 4 + 1] - wb1); nxt[j1 + 2] = f(wg[tid * 4 + 2] - wb2); nxt[j1 + 3] = f(wg[tid * 4 + 3] - wb3);
      }
      wg.set(nxt);
    }
  }

  const wg = new Float32Array(N * 4);
  for (let y = 0; y < N; y += 1) {
    const row = y * N * 4;
    wg.set(ping.subarray(row, row + N * 4));
    runStockham1d(wg);
    pong.set(wg, row);
  }
  for (let x = 0; x < N; x += 1) {
    for (let y = 0; y < N; y += 1) wg.set(pong.subarray((y * N + x) * 4, (y * N + x) * 4 + 4), y * 4);
    runStockham1d(wg);
    for (let y = 0; y < N; y += 1) ping.set(wg.subarray(y * 4, y * 4 + 4), (y * N + x) * 4);
  }

  const size = N * N, inv2Step = f(0.5 / (L / N));
  const dispX = new Float32Array(size), dispY = new Float32Array(size), dispZ = new Float32Array(size);
  const slopeX = new Float32Array(size), slopeZ = new Float32Array(size), foam = new Float32Array(size);
  const readD = (x, y) => { const o = (y * N + x) * 4; return [ping[o + 1], ping[o], ping[o + 2]]; };
  for (let y = 0; y < N; y += 1) {
    const ym = (y + N - 1) % N, yp = (y + 1) % N;
    for (let x = 0; x < N; x += 1) {
      const xm = (x + N - 1) % N, xp = (x + 1) % N, i = y * N + x;
      const dc = readD(x, y), dxm = readD(xm, y), dxp = readD(xp, y), dym = readD(x, ym), dyp = readD(x, yp);
      dispX[i] = dc[0]; dispY[i] = dc[1]; dispZ[i] = dc[2];
      slopeX[i] = f((dxp[1] - dxm[1]) * inv2Step); slopeZ[i] = f((dyp[1] - dym[1]) * inv2Step);
      const jac = f(f(1.0 + f((dxp[0] - dxm[0]) * inv2Step)) * f(1.0 + f((dyp[2] - dym[2]) * inv2Step))
        - f((dyp[0] - dym[0]) * inv2Step) * f((dxp[2] - dxm[2]) * inv2Step));
      foam[i] = Math.max(0, Math.min(1, f((foamThreshold - jac) * foamIntensity)));
    }
  }
  return { dispX, dispY, dispZ, slopeX, slopeZ, foam };
}

class QaCdpClient {
  constructor(wsUrl) {
    this.id = 1; this.pending = new Map();
    this.consoleErrors = []; this.pageErrors = []; this.httpErrors = []; this.sharedAssetRequests = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error))); else res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') this.pageErrors.push(m.params?.exceptionDetails?.text || 'exception');
      else if (m.method === 'Console.messageAdded' && m.params?.message?.level === 'error') this.consoleErrors.push(m.params.message.text || 'console.error');
      else if (m.method === 'Network.requestWillBeSent' && String(m.params?.request?.url || '').includes('/shared-assets/')) this.sharedAssetRequests.push(String(m.params.request.url));
      else if (m.method === 'Network.responseReceived' && Number(m.params?.response?.status || 0) >= 400) this.httpErrors.push(`${m.params.response.status} ${m.params.response.url || ''}`);
    });
  }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error');
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch (err) { console.debug?.('[d136-qa-cdp] close:', err?.message || err); } }
}

async function withIsolatedWater2Page({ noCommercial = false, width = 1440, height = 810 }, fn) {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行隔离无头实机验收');
  const httpPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d136-water2-qa-'));
  const serverArgs = [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(httpPort)];
  if (noCommercial) serverArgs.push('--no-commercial');
  const devProc = spawn(process.execPath, serverArgs, { cwd: ENGINE_ROOT, stdio: 'pipe' });
  const browserProc = spawn(browserExe, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--enable-webgl', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
    `--window-size=${width},${height}`, `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`, 'about:blank',
  ], { stdio: 'pipe' });
  let cdp = null;
  try {
    await waitHttpOk(`http://127.0.0.1:${httpPort}/__demo-capabilities.json`, 15000);
    await waitHttpOk(`http://127.0.0.1:${cdpPort}/json/version`, 15000);
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || list[0];
    assert.ok(page?.webSocketDebuggerUrl, '未找到隔离无头页面 WebSocket 句柄');
    cdp = new QaCdpClient(page.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Console.enable'); await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/examples/v1120-ftwater2-crest-fft-and-baked-demo.html` });
    const t0 = Date.now();
    let ready = false;
    while (Date.now() - t0 < 20000) {
      ready = Boolean(await cdp.eval('Boolean(window.__FT_WATER2_API__ && window.__FT_WATER2_API__.ready)'));
      if (ready) break;
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.equal(ready, true, 'v1120 FTWater 2.0 演示未在 20s 内就绪');
    return await fn(cdp);
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close'); } catch (err) { console.debug?.('[d136-qa] Browser.close:', err?.message || err); }
      cdp.close();
    }
    try { browserProc.kill(); } catch (err) { console.debug?.('[d136-qa] kill browser:', err?.message || err); }
    try { devProc.kill(); } catch (err) { console.debug?.('[d136-qa] kill server:', err?.message || err); }
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (err) { console.debug?.('[d136-qa] rm profile:', err?.message || err); }
  }
}

test('QA-D136-01: WGSL Stockham IFFT vs CPU 1:1 逐纹素数学等价 + 浪尖折浪 Jacobian 物理符号回归', () => {
  assert.ok(WGSL_OCEAN_FFT_STOCKHAM_COMPUTE.includes('let dxRe = -(kx * invK) * hIm;'));
  assert.ok(WGSL_OCEAN_FFT_STOCKHAM_COMPUTE.includes('let dxIm = (kx * invK) * hRe;'));
  assert.ok(WGSL_OCEAN_FFT_STOCKHAM_COMPUTE.includes('let dzRe = -(kz * invK) * hIm;'));
  assert.ok(WGSL_OCEAN_FFT_STOCKHAM_COMPUTE.includes('let dzIm = (kz * invK) * hRe;'));
  assert.ok(WGSL_OCEAN_FFT_ASSEMBLE_COMPUTE.includes('return vec3<f32>(v.y, v.x, v.z);'));

  const spec = buildJonswapInitialSpectrumCpu({ resolution: 64, windSpeed: 13.5, seed: 1362026 });
  for (let c = 0; c < 3; c += 1) {
    const cpu = evaluateOceanFftCascadeCpu(spec, c, 2.5, 1.22, 0.78);
    const wgsl = simulateWgslOceanFftPipelineF32(spec, c, 2.5, 1.22, 0.78, 1.65);
    let maxDispErr = 0, maxSlopeErr = 0, maxFoamErr = 0, crestFoam = 0, crestCnt = 0, troughFoam = 0, troughCnt = 0;
    for (let i = 0; i < cpu.dispY.length; i += 1) {
      maxDispErr = Math.max(maxDispErr, Math.abs(cpu.dispX[i] - wgsl.dispX[i]), Math.abs(cpu.dispY[i] - wgsl.dispY[i]), Math.abs(cpu.dispZ[i] - wgsl.dispZ[i]));
      maxSlopeErr = Math.max(maxSlopeErr, Math.abs(cpu.slopeX[i] - wgsl.slopeX[i]), Math.abs(cpu.slopeZ[i] - wgsl.slopeZ[i]));
      maxFoamErr = Math.max(maxFoamErr, Math.abs(cpu.jacobianFoam[i] - wgsl.foam[i]));
      if (cpu.dispY[i] > 0) { crestFoam += cpu.jacobianFoam[i]; crestCnt += 1; } else { troughFoam += cpu.jacobianFoam[i]; troughCnt += 1; }
    }
    assert.ok(maxDispErr < 1e-4, `Cascade ${c} WGSL vs CPU 位移偏差 ${maxDispErr}`);
    assert.ok(maxSlopeErr < 5e-4, `Cascade ${c} WGSL vs CPU 斜率偏差 ${maxSlopeErr}`);
    assert.ok(maxFoamErr < 5e-4, `Cascade ${c} WGSL vs CPU 白沫偏差 ${maxFoamErr}`);
    assert.ok(crestFoam / Math.max(1, crestCnt) > 0.004, `Cascade ${c} 浪尖均值白沫必须显著大于 0`);
    assert.equal(troughFoam / Math.max(1, troughCnt), 0, `Cascade ${c} 波谷不应产生反向挤压白沫`);
  }
});

test('QA-D136-02: FtWater2DualTrackController 默认档位自适应 + setBakedTier 热切 + fft_webgpu 浮力双线性采样等价', async () => {
  const mobileCtrl = createFtWater2DualTrackController({ isMobileOrIntegrated: true, noCommercial: true });
  const desktopCtrl = createFtWater2DualTrackController({ isMobileOrIntegrated: false, noCommercial: true });
  const explicitCtrl = createFtWater2DualTrackController({ isMobileOrIntegrated: false, bakedTier: FT_WATER2_BAKED_TIERS.CALM_COASTAL, noCommercial: true });
  assert.equal(mobileCtrl.activeBakedTier, FT_WATER2_BAKED_TIERS.CALM_COASTAL);
  assert.equal(desktopCtrl.activeBakedTier, FT_WATER2_BAKED_TIERS.OPEN_OCEAN);
  assert.equal(explicitCtrl.activeBakedTier, FT_WATER2_BAKED_TIERS.CALM_COASTAL);
  mobileCtrl.dispose(); desktopCtrl.dispose(); explicitCtrl.dispose();

  const calmDisp = buildSyntheticFtw2Buffer({ width: 16, height: 16, layerCount: 64, channelPackId: 1, tileMeters: 32 });
  const openDisp = buildSyntheticFtw2Buffer({ width: 32, height: 32, layerCount: 64, channelPackId: 1, tileMeters: 64 });
  const tierCtrl = createFtWater2DualTrackController({
    preferredTrack: FT_WATER2_TRACKS.BLENDER_BAKED,
    bakedTier: FT_WATER2_BAKED_TIERS.CALM_COASTAL,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('__demo-capabilities')) return { ok: true, status: 200, json: async () => ({ noCommercialMode: false, water2BakedAvailable: true }) };
      if (u.includes('manifest.json')) return {
        ok: true, status: 200, json: async () => ({
          tiers: [
            { id: 'calm_coastal', files: { dispFoam: { url: '/mock/calm.bin' } } },
            { id: 'open_ocean', files: { dispFoam: { url: '/mock/open.bin' } } },
          ],
        }),
      };
      if (u.includes('calm.bin')) return { ok: true, status: 200, arrayBuffer: async () => calmDisp };
      if (u.includes('open.bin')) return { ok: true, status: 200, arrayBuffer: async () => openDisp };
      return { ok: false, status: 404 };
    },
  });
  await tierCtrl.probeCapabilitiesAndLoadBaked(FT_WATER2_BAKED_TIERS.CALM_COASTAL);
  assert.equal(tierCtrl.oceanSeq.getFtw2Packs().dispPack.tileMeters, 32);
  await tierCtrl.setBakedTier(FT_WATER2_BAKED_TIERS.OPEN_OCEAN);
  assert.equal(tierCtrl.activeBakedTier, FT_WATER2_BAKED_TIERS.OPEN_OCEAN);
  assert.equal(tierCtrl.oceanSeq.getFtw2Packs().dispPack.tileMeters, 64);
  tierCtrl.dispose();

  const fftCtrl = createFtWater2DualTrackController({
    preferredTrack: FT_WATER2_TRACKS.FFT_WEBGPU, noCommercial: true, liveCpuFftBridgeResolution: 32, windSpeed: 14.0, waveAmplitude: 1.25,
  });
  fftCtrl.update(1.75, 0, 0);
  const live = fftCtrl.getLiveFftBridgeBuffers(), N = live.resolution, testX = 7.35, testZ = -11.8;
  const sFft = fftCtrl.sampleSurfaceCpu(testX, testZ);
  let refDy = 0;
  for (let c = 0; c < 3; c += 1) {
    const L = live.cascadeLengths[c], u = testX / L - Math.floor(testX / L), v = testZ / L - Math.floor(testZ / L);
    const fx = u * N - 0.5, fy = v * N - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
    const x0 = ((ix % N) + N) % N, y0 = ((iy % N) + N) % N, x1 = (x0 + 1) % N, y1 = (y0 + 1) % N, base = c * N * N * 4;
    const g00 = live.dispRgba[base + (y0 * N + x0) * 4 + 1], g10 = live.dispRgba[base + (y0 * N + x1) * 4 + 1];
    const g01 = live.dispRgba[base + (y1 * N + x0) * 4 + 1], g11 = live.dispRgba[base + (y1 * N + x1) * 4 + 1];
    refDy += ((((g00 * (1 - tx) + g10 * tx) * (1 - ty) + (g01 * (1 - tx) + g11 * tx) * ty) / 255) * 2 - 1) * live.maxRange[c];
  }
  assert.ok(Math.abs(sFft.height - refDy * 1.25) < 1e-4, `fft_webgpu 浮力高度 ${sFft.height} 应与实时 FFT 双线性解码 ${refDy * 1.25} 一致`);
  fftCtrl.applyOriginShift(500, 12, -800);
  const sShifted = fftCtrl.sampleSurfaceCpu(testX + 500, testZ - 800);
  assert.ok(Math.abs((sShifted.height - 12) - sFft.height) < 1e-5, 'fft_webgpu 采样必须满足 FP64 原点漂移不变性');
  fftCtrl.setWaveParams({ windSpeed: 4.0 });
  fftCtrl.update(0.016, 500, -800);
  assert.ok(Math.abs(fftCtrl.sampleSurfaceCpu(testX + 500, testZ - 800).height - sShifted.height) > 1e-3, '调整风速必须立即驱动 fft_webgpu 浮力变化');
  fftCtrl.dispose();
});

test('QA-D136-03: 隔离无头 Chromium --no-commercial 严格 0 次 /shared-assets/* 请求、0 条 404 与平滑保底', async () => {
  await withIsolatedWater2Page({ noCommercial: true, width: 1280, height: 720 }, async (cdp) => {
    const s0 = await cdp.eval('window.__FT_WATER2_API__.getStats()');
    assert.equal(s0.noCommercial, true);
    assert.equal(s0.bakedServerAvailable, false);
    assert.equal(s0.drawCalls, 1);
    assert.equal(await cdp.eval('window.__FT_WATER2_API__.setTrack("blender_baked")'), 'gerstner_fallback');
    await cdp.eval('window.__FT_WATER2_API__.setBakedTier("open_ocean")');
    await cdp.eval('window.__FT_WATER2_API__.stepDeterministic(0.033, 3)');
    assert.deepEqual(cdp.sharedAssetRequests, [], '--no-commercial 下严禁产生任何 /shared-assets/* 网络请求');
    assert.deepEqual(cdp.httpErrors, [], '--no-commercial 下严禁出现任何 HTTP 404/500');
    assert.deepEqual(cdp.consoleErrors, [], '--no-commercial 下严禁控制台错误');
    assert.deepEqual(cdp.pageErrors, [], '--no-commercial 下严禁未捕获页面异常');
  });
});

test('QA-D136-04: 隔离无头 Chromium 全量商业资产双轨热切 + 3 张 1440×810 高清对比图落盘保留', async () => {
  fs.mkdirSync(VERIFY_DIR, { recursive: true });
  await withIsolatedWater2Page({ noCommercial: false, width: 1440, height: 810 }, async (cdp) => {
    await cdp.eval('window.__FT_WATER2_API__.setHudCollapsed(true)');
    await cdp.eval('window.__FT_WATER2_API__.setTrack("fft_webgpu")');
    await cdp.eval('window.__FT_WATER2_API__.setCameraPreset("vista")');
    const st1 = await cdp.eval('window.__FT_WATER2_API__.stepDeterministic(0.12, 20)');
    assert.equal(st1.activeTrack, 'fft_webgpu');
    assert.equal(st1.clipmapRings, 7);
    assert.equal(st1.drawCalls, 1);
    const p1 = path.join(VERIFY_DIR, '01_water2_fft_high_sss_caustics.png');
    fs.writeFileSync(p1, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    await cdp.eval('window.__FT_WATER2_API__.setTrack("blender_baked")');
    await cdp.eval('window.__FT_WATER2_API__.setCameraPreset("baked_cove")');
    const st2 = await cdp.eval('window.__FT_WATER2_API__.stepDeterministic(0.12, 12)');
    assert.equal(st2.activeTrack, 'blender_baked');
    assert.equal(st2.hasBakedGpuTextures, true);
    assert.ok(st2.memoryBytes >= 8 * 1024 * 1024, `Calm Coastal 64 帧双纹理应占用 >=8MB，实得 ${st2.memoryBytes}`);
    const p2 = path.join(VERIFY_DIR, '02_water2_blender_baked_fallback.png');
    fs.writeFileSync(p2, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    await cdp.eval('window.__FT_WATER2_API__.setBakedTier("open_ocean")');
    const stOcean = await cdp.eval('window.__FT_WATER2_API__.stepDeterministic(0.05, 2)');
    assert.equal(stOcean.activeBakedTier, 'open_ocean');
    assert.ok(stOcean.memoryBytes >= 32 * 1024 * 1024, `Open Ocean 256²×64 双纹理应占用 >=32MB，实得 ${stOcean.memoryBytes}`);

    await cdp.eval('window.__FT_WATER2_API__.setTrack("fft_webgpu")');
    await cdp.eval('window.__FT_WATER2_API__.setCameraPreset("shoreline_closeup")');
    await cdp.eval('window.__FT_WATER2_API__.stepDeterministic(0.08, 6)');
    const p3 = path.join(VERIFY_DIR, '03_water2_shoreline_refraction_closeup.png');
    fs.writeFileSync(p3, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    for (const p of [p1, p2, p3]) {
      const buf = fs.readFileSync(p);
      assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(buf.readUInt32BE(16), 1440);
      assert.equal(buf.readUInt32BE(20), 810);
      assert.ok(buf.byteLength > 80_000);
    }
    assert.deepEqual(cdp.httpErrors, []);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.pageErrors, []);
  });
});
