// Decision134GiTripleQaE2E.test.mjs — 决策 #134 Wave 2 (T-20261229-006) FTEngineQA GI 三联红军白盒对抗审计 + 4 轮 +0/+0 显存归零 + 实机 WebGPU 3 图高清对比与 8 帧 SSGI 时域稳定验证（<=420L）。
// 严守：绝不触碰或关闭人类 Chrome！仅启动独立隔离 --user-data-dir 无头子进程并在 finally 先优雅 Browser.close 回收。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import {
  WGSL_CLIPMAP_DDGI_SAMPLE_HELPER,
  WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE,
  WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER,
  GLSL300_COLOR_MIPMAP_GI_HELPER,
  WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE,
  WGSL_WEBGPU_SSGI_TRACE_COMPUTE,
  WGSL_WEBGPU_SSGI_TEMPORAL_COMPUTE,
  WGSL_WEBGPU_SSGI_BILATERAL_COMPOSITE_COMPUTE,
  octEncodeDdgiCpu,
  octDecodeDdgiCpu,
  resolveDdgiGutterSourceCoordCpu,
  mapDdgiProbeAtlasUvCpu,
  createColorMipmapGiTemporalSolver,
  varianceClampTemporalGiCpu,
  DYNAMIC_GI_MODES,
  createWebGpuDynamicGiSwitcher,
} from '../foundation/dynamic-gi/index.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const GI_DIR = path.join(ENGINE_ROOT, 'foundation', 'dynamic-gi');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd134-gi-verify');

function findFreePort() { return new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); }); }

function findIsolatedBrowserExe() {
  const envPath = process.env.CHROME_PATH ? String(process.env.CHROME_PATH).trim() : '';
  if (envPath && fs.existsSync(envPath)) return envPath;
  const pf = process.env.PROGRAMFILES || path.resolve(path.sep, 'Program Files');
  const pf86 = process.env['PROGRAMFILES(X86)'] || path.resolve(path.sep, 'Program Files (x86)');
  for (const p of [path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')]) if (fs.existsSync(p)) return p;
  return null;
}

async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now(); let lastErr = null;
  while (Date.now() - t0 < timeoutMs) { try { if ((await fetch(url)).ok) return; } catch (err) { lastErr = err; } await new Promise((r) => setTimeout(r, 150)); }
  throw new Error(`HTTP timeout: ${url} (${lastErr?.message || 'no response'})`);
}

class GiQaCdp {
  constructor(wsUrl) {
    this.id = 1; this.pending = new Map(); this.consoleErrors = []; this.pageErrors = []; this.httpErrors = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) { const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id); if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error))); else res(m.result); }
      else if (m.method === 'Runtime.exceptionThrown') this.pageErrors.push(m.params?.exceptionDetails?.text || 'exception');
      else if (m.method === 'Console.messageAdded' && m.params?.message?.level === 'error') this.consoleErrors.push(m.params.message.text || 'console.error');
      else if (m.method === 'Network.responseReceived' && Number(m.params?.response?.status || 0) >= 400) this.httpErrors.push(`${m.params.response.status} ${m.params?.response?.url || ''}`);
    });
  }
  send(method, params = {}) { const id = this.id++; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error'); return r.result?.value; }
  close() { try { this.ws.close(); } catch (err) { console.debug?.('[d134-qa-cdp] close:', err?.message || err); } }
}

/** 完整解码 PNG 扫描线滤波（None/Sub/Up/Avg/Paeth）并计算中下部 3D 视口区域真实 RGB 像素均值绝对差。 */
function decodePngRgbUnfiltered(buf) {
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  const colorType = buf[25];
  const bpp = colorType === 6 ? 4 : 3;
  const parts = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'IDAT') parts.push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const stride = w * bpp;
  const out = new Uint8Array(h * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
  };
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (stride + 1)];
    const rOff = y * (stride + 1) + 1;
    const oOff = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const v = raw[rOff + x];
      const a = x >= bpp ? out[oOff + x - bpp] : 0;
      const b = y > 0 ? out[oOff - stride + x] : 0;
      const c = (x >= bpp && y > 0) ? out[oOff - stride + x - bpp] : 0;
      if (f === 0) out[oOff + x] = v;
      else if (f === 1) out[oOff + x] = (v + a) & 255;
      else if (f === 2) out[oOff + x] = (v + b) & 255;
      else if (f === 3) out[oOff + x] = (v + ((a + b) >> 1)) & 255;
      else out[oOff + x] = (v + paeth(a, b, c)) & 255;
    }
  }
  return { w, h, bpp, data: out };
}

function computeViewportRgbDiff(imgA, imgB) {
  const { w, h, bpp, data: a } = imgA;
  const b = imgB.data;
  const x0 = Math.floor(w * 0.35), x1 = Math.floor(w * 0.95);
  const y0 = Math.floor(h * 0.15), y1 = Math.floor(h * 0.92);
  let sumAbs = 0, count = 0;
  for (let y = y0; y < y1; y += 4) {
    for (let x = x0; x < x1; x += 4) {
      const o = (y * w + x) * bpp;
      sumAbs += Math.abs(a[o] - b[o]) + Math.abs(a[o + 1] - b[o + 1]) + Math.abs(a[o + 2] - b[o + 2]);
      count += 3;
    }
  }
  return count > 0 ? sumAbs / count : 0;
}

test('D134QA-01: 红军白盒审计 — DDGI 36/36 无重复方向与八面体边界连续性 + ColorMip v2/SSGI Reversed-Z 修复 + 剪影近邻法线 + 代码卫生', () => {
  // 1) DDGI 6×6+1px 标准 NVIDIA texel-center (lid-0.5)/6 + [1.0/8.0, 7.0/8.0] 数学完备性
  assert.match(WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE, /\-\s*vec2<f32>\(0\.5\)\)\s*\/\s*6\.0/, 'DDGI 更新核须采用标准 texel-center (lid-0.5)/6');
  assert.match(WGSL_CLIPMAP_DDGI_SAMPLE_HELPER, /1\.0\s*\/\s*8\.0[\s\S]*6\.0\s*\/\s*8\.0/, 'DDGI 采样核须采用标准 [1.0/8.0, 7.0/8.0] 区间');

  const uniqueDirs = new Set();
  const f = (d) => 0.5 + 0.35 * d[1] + 0.25 * d[0] + 0.15 * d[2];
  const grid = Array.from({ length: 8 }, () => new Float64Array(8));
  for (let ly = 1; ly <= 6; ly += 1) {
    for (let lx = 1; lx <= 6; lx += 1) {
      const d = octDecodeDdgiCpu((lx - 0.5) / 6, (ly - 0.5) / 6);
      uniqueDirs.add(d.map((v) => v.toFixed(3)).join(','));
      grid[ly][lx] = f(d);
    }
  }
  assert.equal(uniqueDirs.size, 36, '6×6 探针内部全部 36 纹素须映射为 36 个互不重复的球面方向');

  // 全部 4 边 + 4 角 Gutter 映射校验（每个 Gutter 纹素必须回落到内部 [1..6]×[1..6] 且对称无错位）
  for (let ly = 0; ly < 8; ly += 1) {
    for (let lx = 0; lx < 8; lx += 1) {
      const [sx, sy] = resolveDdgiGutterSourceCoordCpu(lx, ly);
      assert.ok(sx >= 1 && sx <= 6 && sy >= 1 && sy <= 6, `Gutter (${lx},${ly}) 越界 -> (${sx},${sy})`);
      grid[ly][lx] = grid[sy][sx];
    }
  }
  // 校验四条八面体折边连续性（跨 x=0/y=0, z<0 接缝跳变 < 0.002）
  const sampleProbe = (u, v) => {
    const fx = u * 8 - 0.5, fy = v * 8 - 0.5;
    const x0 = Math.max(0, Math.min(7, Math.floor(fx))), y0 = Math.max(0, Math.min(7, Math.floor(fy)));
    const x1 = Math.min(7, x0 + 1), y1 = Math.min(7, y0 + 1);
    const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0));
    return (grid[y0][x0] * (1 - tx) + grid[y0][x1] * tx) * (1 - ty) + (grid[y1][x0] * (1 - tx) + grid[y1][x1] * tx) * ty;
  };
  for (const [dA, dB] of [
    [[-0.001, 0.5, -0.5], [0.001, 0.5, -0.5]],
    [[0.5, -0.001, -0.5], [0.5, 0.001, -0.5]],
    [[-0.001, -0.5, -0.5], [0.001, -0.5, -0.5]],
    [[-0.5, -0.001, -0.5], [-0.5, 0.001, -0.5]],
  ]) {
    const uvA = mapDdgiProbeAtlasUvCpu(0, 0, octEncodeDdgiCpu(dA), 1, 1);
    const uvB = mapDdgiProbeAtlasUvCpu(0, 0, octEncodeDdgiCpu(dB), 1, 1);
    assert.ok(Math.abs(sampleProbe(...uvA) - sampleProbe(...uvB)) < 0.002, '八面体折边采样必须连续无跳变');
  }

  // 2) 红军捕获 P1 回归：SSGI 时域重投影与 ColorMipmap v2 伪 SSR 均必须转换 OpenGL ndc.z -> Reversed-Z (0.5 - 0.5 * ndc.z)
  assert.match(WGSL_WEBGPU_SSGI_TEMPORAL_COMPUTE, /0\.5\s*-\s*0\.5\s*\*\s*prevNdc\.z/, 'SSGI 时域重投影必须将 prevNdc.z 转为 Reversed-Z 后与 histSample.a 比对');
  assert.match(WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER, /0\.5\s*-\s*0\.5\s*\*\s*ndc\.z/, 'WGSL ColorMipmap 伪 SSR 必须将 ndc.z 转为 Reversed-Z 后与 sceneRz 比对');
  assert.match(GLSL300_COLOR_MIPMAP_GI_HELPER, /0\.5\s*-\s*0\.5\s*\*\s*ndc\.z/, 'GLSL ColorMipmap 伪 SSR 必须将 ndc.z 转为 Reversed-Z 后与 sceneRz 比对');

  // 3) PM_Ops 靶点 (b)：剪影深度断崖选更近深度邻点法线重构（三处全齐：SSGI Trace / ssgiBiNormal / ColorMipmap Composite）
  assert.match(WGSL_WEBGPU_SSGI_TRACE_COMPUTE, /abs\(dR\s*-\s*cDepth\)\s*<=\s*abs\(cDepth\s*-\s*dL\)/, 'SSGI Trace 必须采用近邻深度法线防剪影尖峰');
  assert.match(WGSL_WEBGPU_SSGI_BILATERAL_COMPOSITE_COMPUTE, /abs\(dR\s*-\s*dC\)\s*<=\s*abs\(dC\s*-\s*dL\)/, 'ssgiBiNormal 必须采用近邻深度法线防剪影尖峰');
  assert.match(WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE, /abs\(dR\s*-\s*dC\)\s*<=\s*abs\(dC\s*-\s*dL\)/, 'ColorMipmap Composite 必须采用近邻深度法线防剪影尖峰');

  // 4) ColorMipmap 能量上界严格收敛 + 留档伪 SSR 显式启用时边界单调平滑退回（无黑边跳变）
  const solver = createColorMipmapGiTemporalSolver({
    gain: 0.35, secondBounceGain: 0.18, maxBounceLum: 1.8, pseudoSsrEnabled: true, pseudoSsrIntensity: 0.28,
  });
  let cur = [1.0, 0.9, 0.8];
  for (let i = 0; i < 200; i += 1) {
    solver.stepFrame({ topRgb: cur, bottomRgb: cur, leftRgb: cur, rightRgb: cur, centerRgb: cur });
    const bounce = solver.evalDiffuseV2([0, 1, 0], cur, 1.0);
    cur = [Math.min(1.8, 0.5 + bounce[0]), Math.min(1.8, 0.5 + bounce[1]), Math.min(1.8, 0.5 + bounce[2])];
  }
  assert.ok(cur[0] <= 1.8 && cur[0] < 1.2, `200 轮反馈后双弹射必须收敛不发白: ${cur[0]}`);
  let prevW = -1;
  for (const edge of [0.005, 0.01, 0.03, 0.07, 0.11, 0.14, 0.25]) {
    const r = solver.evalSpecularPseudoSsr({ roughness: 0.12, ndv: 0.3, hitUv: [edge, 0.5] });
    assert.ok(r.weight >= prevW - 1e-7, `伪 SSR 边界淡出须单调平滑: edge=${edge}, w=${r.weight}, prev=${prevW}`);
    prevW = r.weight;
  }
  solver.dispose();

  // 5) SSGI 8 帧静态时域方差收敛
  let h = [0.4, 0.4, 0.4];
  const raw8 = [];
  const fil8 = [];
  for (let fIdx = 0; fIdx < 8; fIdx += 1) {
    const jitter = (fIdx % 2 === 0 ? 1 : -1) * 0.22;
    const raw = 0.4 + jitter;
    raw8.push(raw);
    const nb = Array.from({ length: 9 }, (_, k) => [0.4 + ((k % 3) - 1) * 0.12, 0.4, 0.4]);
    nb[4] = [raw, raw, raw];
    h = varianceClampTemporalGiCpu(nb, h, 0.12, 1.25);
    fil8.push(h[0]);
  }
  const variance = (arr) => { const m = arr.reduce((a, b) => a + b, 0) / arr.length; return arr.reduce((s, x) => s + (x - m) * (x - m), 0) / arr.length; };
  assert.ok(variance(fil8) < variance(raw8) * 0.15, 'SSGI 8 帧静态时域方差须收敛 > 85%');

  // 6) foundation/dynamic-gi 全模块 <=420L + 首行预算对齐 + 0 空 catch + 0 盘符 + 0 DOM/Three
  for (const name of fs.readdirSync(GI_DIR).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(GI_DIR, name), 'utf8');
    const lines = src.split(/\r?\n/);
    assert.ok(lines.length <= 420, `${name} 超出 420L (${lines.length}L)`);
    const budget = lines[0].match(/<=(\d+)L/);
    if (budget) assert.ok(lines.length <= Number(budget[1]), `${name} (${lines.length}L) 超出首行预算 <=${budget[1]}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${name} 存在空 catch`);
    assert.equal(/(?:^|[\s"'`(,=])[A-Za-z]:[/\\]/.test(src), false, `${name} 存在盘符`);
  }
});

test('D134QA-02: 4 轮创建/五模式全切/销毁 GPU 资源与事件监听严格 +0/+0 归零', () => {
  globalThis.GPUBufferUsage ??= { UNIFORM: 0x40, COPY_DST: 0x08 };
  globalThis.GPUTextureUsage ??= { COPY_DST: 0x02, TEXTURE_BINDING: 0x04, STORAGE_BINDING: 0x08 };
  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });

  for (let round = 0; round < 4; round += 1) {
    let liveBufs = 0, liveTexs = 0;
    const device = {
      createShaderModule: ({ code }) => ({ code }),
      createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createSampler: () => ({}),
      createBuffer: ({ size }) => { liveBufs += 1; let dead = false; return { size, destroy: () => { if (!dead) { dead = true; liveBufs -= 1; } } }; },
      createTexture: ({ size }) => { liveTexs += 1; let dead = false; return { size, createView: () => ({ size }), destroy: () => { if (!dead) { dead = true; liveTexs -= 1; } } }; },
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {}, writeTexture: () => {} },
    };
    const enc = { beginComputePass: () => ({ setPipeline: () => {}, setBindGroup: () => {}, dispatchWorkgroups: () => {}, end: () => {} }) };
    const idMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const blit = { getHdrView: () => ({ id: 'a' }), getScratchHdrView: () => ({ id: 'b' }), swapHdrPingPong: () => {} };

    const sw = createWebGpuDynamicGiSwitcher({ device, configRegistry: reg });
    for (const [idx, m] of [DYNAMIC_GI_MODES.SH16, DYNAMIC_GI_MODES.COLOR_MIPMAP, DYNAMIC_GI_MODES.CLIPMAP_DDGI, DYNAMIC_GI_MODES.SSRC, DYNAMIC_GI_MODES.SSGI].entries()) {
      sw.setMode(m);
      sw.encodeOverlay(enc, {
        width: 320, height: 180, vp16: idMat, prevVp16: idMat, invVp16: idMat,
        camPos3: [0, 5, 10], sunDir3: [0.5, 0.7, 0.5], hdrGammaBlit: blit, mergedDepthView: { id: 'd' }, frameCounter: idx + 1,
      });
    }
    assert.ok(liveBufs > 0 && liveTexs > 0, '激活全部 GI 模式后应存在在役 GPU 资源');
    sw.dispose();
    assert.equal(liveBufs, 0, `第 ${round + 1} 轮 dispose 后残留未释放 GPUBuffer: ${liveBufs}`);
    assert.equal(liveTexs, 0, `第 ${round + 1} 轮 dispose 后残留未释放 GPUTexture: ${liveTexs}`);
  }
  assert.equal(reg.listenerCount, 0, '4 轮销毁后 configRegistry 监听器必须严格清零');
});

test('D134QA-03: 隔离无头 Chromium 真实 WebGPU 实拍 3 张 GI 高清对比图落盘 FTEngine/tmp/d134-gi-verify/ + 8 帧 SSGI 时域稳定实测', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行真实 WebGPU 实机验收');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const devPort = await findFreePort();
  const cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d134-qa-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], {
    cwd: ENGINE_ROOT, stdio: 'ignore',
  });
  let browserProc = null;
  let cdp = null;
  try {
    const url = `http://127.0.0.1:${devPort}/examples/v1000-unified-4track-webgpu-hybrid-demo.html`;
    await waitHttpOk(url);
    browserProc = spawn(browserExe, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1440,810', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: 'ignore' });

    let wsUrl = null;
    for (let i = 0; i < 45; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const page = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
      } catch (err) { console.debug?.('[d134-qa] wait cdp:', err?.message || err); }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(wsUrl, '无法连接隔离无头浏览器 CDP');

    cdp = new GiQaCdp(wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Console.enable');
    await cdp.send('Network.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url });

    let ready = false;
    for (let i = 0; i < 120; i += 1) {
      try {
        const st = await cdp.eval(`(() => ({ ok: Boolean(window.__FT_HYBRID_BENCH__), err: document.getElementById('err')?.textContent || '' }))()`);
        if (st?.err) throw new Error(`WebGPU 页面报错: ${st.err}`);
        if (st?.ok) { ready = true; break; }
      } catch (err) {
        if (String(err?.message || '').includes('WebGPU 页面报错')) throw err;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'v1000 WebGPU 页面未在超时前就绪');
    await cdp.eval(`window.__FT_HYBRID_BENCH__.setOverview();`);
    await new Promise((r) => setTimeout(r, 1100));

    const captureShot = async (filename) => {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const buf = Buffer.from(shot.data, 'base64');
      const outPath = path.join(VERIFY_DIR, filename);
      fs.writeFileSync(outPath, buf);
      assert.ok(buf.length > 30000, `${filename} 截图异常过小 (${buf.length} B)`);
      return buf;
    };

    // 图 1：Clipmap DDGI（6×6+1px 标准八面体 Gutter + 3 级平滑过渡零条带；放宽至 80 次轮询防并发冷编译超时）
    await cdp.eval(`window.__FT_HYBRID_BENCH__.setGiMode('clipmap_ddgi');`);
    let stDdgi = null;
    for (let i = 0; i < 80; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      stDdgi = await cdp.eval(`window.__FT_HYBRID_BENCH__.getGiStats()`);
      if (stDdgi?.clipmapDdgi) break;
    }
    assert.equal(stDdgi.mode, 'clipmap_ddgi');
    assert.equal(stDdgi.clipmapDdgi?.probeInnerTexels, 6);
    assert.equal(stDdgi.clipmapDdgi?.gutterPx, 1);
    await new Promise((r) => setTimeout(r, 350));
    await captureShot('01_ddgi_no_banding.png');

    // 图 2A vs 图 2B：同机位 ColorMipmap 1-Bounce GI 一键 A/B 对比（OFF 纯 SH16 vs ON 简洁 1 次漫射反弹，默认关 2-Bounce & 伪 SSR）
    await cdp.eval(`(() => { const h = document.getElementById('hud'); if (h) h.scrollTop = h.scrollHeight; window.__FT_GI_DEBUG__.setColorMip1Bounce(false); })()`);
    await new Promise((r) => setTimeout(r, 400));
    const stOff = await cdp.eval(`window.__FT_GI_DEBUG__.getStats()`);
    assert.equal(stOff.mode, 'sh16');
    const offShotBuf = await captureShot('02_colormip_1bounce_off_sh16.png');

    await cdp.eval(`window.__FT_GI_DEBUG__.setColorMip1Bounce(true);`);
    await new Promise((r) => setTimeout(r, 500));
    const stCm = await cdp.eval(`window.__FT_GI_DEBUG__.getStats()`);
    assert.equal(stCm.mode, 'color_mipmap');
    assert.equal(stCm.colorMipmap?.secondBounceGain, 0);
    assert.equal(stCm.colorMipmap?.pseudoSsrEnabled, false);
    assert.equal(stCm.colorMipmap?.pseudoSsrIntensity, 0);
    assert.equal(stCm.colorMipmap?.edgeFallbackMix, 0.85);
    assert.ok((stCm.colorMipmap?.downPassExecCount || 0) >= 1);
    assert.ok((stCm.colorPyramid?.mipCount || 0) >= 5);
    const onShotBuf = await captureShot('02b_colormip_1bounce_on.png');
    const abDiff = computeViewportRgbDiff(decodePngRgbUnfiltered(offShotBuf), decodePngRgbUnfiltered(onShotBuf));
    assert.ok(abDiff > 0.25 && abDiff < 40.0, `1-Bounce ON vs OFF 应有真实环境漫射补光且绝不过曝发白 (abDiff=${abDiff.toFixed(3)})`);

    // 图 3：SSGI v2（连续 8 帧静态视角真实像素方差收敛 + 双边保边降噪零闪烁）
    await cdp.eval(`window.__FT_HYBRID_BENCH__.setGiMode('ssgi');`);
    await new Promise((r) => setTimeout(r, 650));
    const stSsgi = await cdp.eval(`window.__FT_HYBRID_BENCH__.getGiStats()`);
    assert.equal(stSsgi.mode, 'ssgi');
    const ssgiDecoded = [];
    let lastSsgiBuf = null;
    for (let f = 0; f < 8; f += 1) {
      await new Promise((r) => setTimeout(r, 60));
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      lastSsgiBuf = Buffer.from(shot.data, 'base64');
      ssgiDecoded.push(decodePngRgbUnfiltered(lastSsgiBuf));
    }
    fs.writeFileSync(path.join(VERIFY_DIR, '03_ssgi_denoised_stable.png'), lastSsgiBuf);
    let maxFrameDiff = 0;
    for (let i = 1; i < ssgiDecoded.length; i += 1) {
      maxFrameDiff = Math.max(maxFrameDiff, computeViewportRgbDiff(ssgiDecoded[i - 1], ssgiDecoded[i]));
    }
    assert.ok(maxFrameDiff < 2.0, `SSGI 8 帧静态视角真实 RGB 帧间抖动偏大 (meanAbsDiff=${maxFrameDiff.toFixed(3)} / 255)`);

    assert.deepEqual(cdp.httpErrors, [], `页面存在 HTTP>=400: ${cdp.httpErrors.join('; ')}`);
    assert.deepEqual(cdp.consoleErrors, [], `页面存在 console.error: ${cdp.consoleErrors.join('; ')}`);
    assert.deepEqual(cdp.pageErrors, [], `页面存在异常: ${cdp.pageErrors.join('; ')}`);
  } finally {
    try { if (cdp) await Promise.race([cdp.send('Browser.close'), new Promise((r) => setTimeout(r, 1500))]); }
    catch (err) { console.debug?.('[d134-qa] Browser.close:', err?.message || err); }
    cdp?.close();
    try { browserProc?.kill(); } catch (err) { console.debug?.('[d134-qa] browser kill:', err?.message || err); }
    try { devProc?.kill(); } catch (err) { console.debug?.('[d134-qa] dev kill:', err?.message || err); }
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 }); }
    catch (err) { console.debug?.('[d134-qa] rm profile:', err?.message || err); }
  }
});
