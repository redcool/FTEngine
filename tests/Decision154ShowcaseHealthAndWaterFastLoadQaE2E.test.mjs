// Decision154ShowcaseHealthAndWaterFastLoad.test.mjs — 决策 #154 Wave 1 (T-20261230-018) 防黑屏与 FTWater 秒开回归单测（<=340L）。
// 覆盖：1) dev-server.mjs GET /__ft_health + 运行期动态 foundation/* 解析 + 路径穿越 403；
//       2) 双 .bat 启动器 CRLF 与健康自检/陈旧 dev-server 精准重启逻辑；
//       3) v1120 FTWater 2.0 fft_webgpu 默认首屏 0 请求 .ftwater.bin + 首帧 <1500ms + 按需懒加载 blender_baked；
//       4) 核心 6 大 Showcase 页 (v1000/v0920/v0840/v0760/v1120/v1100) 在 showcase.html?feature=...&uncapped=1 下 0-404/0-报错/非黑屏 + 2 张 1440×810 留档核验。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SafeCdpClient, safeCloseBrowserAndServer } from './_shared/FtTestCdpHelper.mjs';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd154-showcase-health-verify');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
    s.on('error', rej);
  });
}

function findBrowserExe() {
  const pf = process.env.PROGRAMFILES || '';
  const pf86 = process.env['PROGRAMFILES(X86)'] || '';
  const lad = process.env.LOCALAPPDATA || '';
  for (const p of [
    process.env.CHROME_PATH,
    pf && path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    lad && path.join(lad, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    pf && path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean)) {
    if (fs.existsSync(p)) return p;
  }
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

function analyzePngCenter(pngBuf, x0, y0, x1, y1) {
  const w = pngBuf.readUInt32BE(16), h = pngBuf.readUInt32BE(20), bpp = pngBuf[25] === 6 ? 4 : 3;
  const idats = [];
  let off = 8;
  while (off + 8 <= pngBuf.length) {
    const len = pngBuf.readUInt32BE(off), type = pngBuf.subarray(off + 4, off + 8).toString('ascii');
    if (type === 'IDAT') idats.push(pngBuf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
    if (type === 'IEND') break;
  }
  const raw = zlib.inflateSync(Buffer.concat(idats)), stride = w * bpp, recon = new Uint8Array(h * stride);
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (stride + 1)], sOff = y * (stride + 1) + 1, dOff = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const xv = raw[sOff + x], a = x >= bpp ? recon[dOff + x - bpp] : 0, b = y > 0 ? recon[dOff - stride + x] : 0;
      const c = (x >= bpp && y > 0) ? recon[dOff - stride + x - bpp] : 0;
      let v = xv;
      if (f === 1) v = (xv + a) & 255;
      else if (f === 2) v = (xv + b) & 255;
      else if (f === 3) v = (xv + ((a + b) >> 1)) & 255;
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (xv + ((pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c))) & 255;
      }
      recon[dOff + x] = v;
    }
  }
  let cnt = 0, nonBlk = 0;
  for (let y = Math.max(0, y0); y < Math.min(h, y1); y += 4) {
    for (let x = Math.max(0, x0); x < Math.min(w, x1); x += 4) {
      const i = y * stride + x * bpp;
      if (recon[i] > 14 || recon[i + 1] > 14 || recon[i + 2] > 14) nonBlk += 1;
      cnt += 1;
    }
  }
  return { w, h, nonBlackRatio: cnt > 0 ? nonBlk / cnt : 0 };
}

test('D154-01 [P0]: dev-server.mjs /__ft_health + 运行期动态 foundation/* 零重启热挂载 + 路径穿越 403', async () => {
  const port = await findFreePort();
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(port)], {
    cwd: ENGINE_ROOT, stdio: 'pipe',
  });
  const tmpSubdir = `_d154_dyn_probe_${process.pid}_${Date.now()}`;
  const tmpDirPath = path.join(ENGINE_ROOT, 'foundation', tmpSubdir);
  try {
    await waitHttpOk(`http://127.0.0.1:${port}/__ft_health`, 15000);
    const pkgVer = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8')).version;
    const h1 = await (await fetch(`http://127.0.0.1:${port}/__ft_health`)).json();
    assert.equal(h1.ok, true);
    assert.equal(h1.dynamicCommonMount, true);
    assert.equal(h1.engineVersion, pkgVer);
    assert.ok(Number.isFinite(h1.devServerMtimeMs) && h1.devServerMtimeMs > 0);
    assert.ok(Array.isArray(h1.foundationDirs) && h1.foundationDirs.includes('loading'));

    // 服务器启动后再动态新建 foundation 子目录，验证零重启立即 200
    fs.mkdirSync(tmpDirPath, { recursive: true });
    fs.writeFileSync(path.join(tmpDirPath, 'probe.js'), 'export const D154_OK = true;\n', 'utf8');
    const dynResp = await fetch(`http://127.0.0.1:${port}/@ft-common/${tmpSubdir}/probe.js`);
    assert.equal(dynResp.status, 200, '运行期新建 foundation 目录必须零重启 200 命中');
    assert.ok((await dynResp.text()).includes('D154_OK'));
    const h2 = await (await fetch(`http://127.0.0.1:${port}/__ft_health`)).json();
    assert.ok(h2.foundationDirs.includes(tmpSubdir), '/__ft_health.foundationDirs 应实时反映新增目录');

    // 路径穿越守门必须返回 403（使用原生 http.get 避免 fetch 客户端提前归一化 %2e%2e）
    const travStatus = await new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path: '/@ft-common/%2e%2e/%2e%2e/package.json' }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.equal(travStatus, 403, '路径穿越必须严格返回 403 Forbidden');
  } finally {
    try { fs.rmSync(tmpDirPath, { recursive: true, force: true }); } catch (err) { void err; }
    await safeCloseBrowserAndServer({ devServerProc: devProc });
  }
});

test('D154-02 [P0]: 双 .bat 启动器 CRLF/健康自检/精准重启逻辑 + 文档与代码卫生预算', () => {
  for (const batRel of ['启动_FTEngine全景展示台.bat', '启动_FTEngine全景展示台_解除60FPS锁.bat']) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, batRel), 'utf8');
    assert.equal((raw.match(/(?<!\r)\n/g) || []).length, 0, `${batRel} 必须保持 Windows CRLF`);
    assert.ok(raw.includes('/__ft_health'), `${batRel} 必须校验 /__ft_health`);
    assert.ok(raw.includes('engineVersion') && raw.includes('devServerMtimeMs'), `${batRel} 必须核对版本与 mtime`);
    assert.ok(raw.includes('dev-server.mjs') && raw.includes("node.exe"), `${batRel} 必须仅精准重启 dev-server.mjs Node 进程`);
    assert.equal(/taskkill\s+\/im\s+chrome/i.test(raw), false, `${batRel} 严禁关闭人类 Chrome`);
  }

  const budgets = [
    ['examples/dev-server.mjs', 360],
    ['rendering/water/FtWater2DualTrackController.js', 360],
    ['rendering/water/FtPowerTexturesLoader.js', 230],
    ['examples/v1120-ftwater2-crest-fft-and-baked-demo.html', 420],
    ['docs/qa/SHOWCASE_ALL_PAGES_AUDIT_20261230.md', 240],
  ];
  for (const [rel, maxL] of budgets) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(raw.split(/\r?\n/).length <= maxL, `${rel} 超出行预算 ${maxL}L`);
    assert.equal(/\b[A-Za-z]:[\\/]/.test(raw), false, `${rel} 严禁出现硬编码盘符`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false, `${rel} 严禁出现空 catch`);
  }
});

test('D154-03 [P0]: 隔离无锁 Chromium 实测 v1120 首帧 <1500ms 0拉.ftwater.bin + 核心 6 页零黑屏零报错', { timeout: 120000 }, async () => {
  const browserExe = findBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行真机防黑屏验收');
  const httpPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d154-e2e-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(httpPort)], {
    cwd: ENGINE_ROOT, stdio: 'pipe',
  });
  const chromeProc = spawn(browserExe, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-frame-rate-limit', '--disable-gpu-vsync', '--enable-webgl', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
    '--window-size=1440,810', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`, 'about:blank',
  ], { stdio: 'pipe' });

  let cdp = null;
  try {
    await waitHttpOk(`http://127.0.0.1:${httpPort}/__ft_health`, 15000);
    await waitHttpOk(`http://127.0.0.1:${cdpPort}/json/version`, 15000);
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || list[0];
    const events = [];
    cdp = new SafeCdpClient(page.webSocketDebuggerUrl, {
      defaultTimeoutMs: 30000,
      onEvent: (msg) => { if (msg.method) events.push(msg); },
    });
    await cdp.ready;
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Network.enable'); await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });

    const sliceDiag = (from) => {
      const errs = [], httpBad = [], urls = [];
      for (let i = from; i < events.length; i += 1) {
        const e = events[i];
        if (e.method === 'Runtime.exceptionThrown') errs.push(e.params?.exceptionDetails?.text || 'exception');
        if (e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error') {
          errs.push((e.params.args || []).map((a) => a.value ?? a.description).join(' '));
        }
        if (e.method === 'Network.requestWillBeSent') urls.push(e.params?.request?.url || '');
        if (e.method === 'Network.responseReceived' && e.params?.response?.status >= 400) {
          httpBad.push({ status: e.params.response.status, url: e.params.response.url });
        }
      }
      return { errs, httpBad, urls };
    };

    // 1) v1120 FTWater 2.0 瞬开 + 0 拉 .ftwater.bin + 按需懒加载验证
    const evW = events.length;
    const tW0 = Date.now();
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/examples/v1120-ftwater2-crest-fft-and-baked-demo.html` });
    let firstFrameWallMs = 0, readyOk = false;
    for (let i = 0; i < 120; i += 1) {
      const st = await cdp.eval('({ ff: Boolean(window.__FT_WATER2_API__?.firstFrameReady), ready: Boolean(window.__FT_WATER2_API__?.ready) })');
      if (!firstFrameWallMs && (st?.ff || st?.ready)) firstFrameWallMs = Math.max(1, Date.now() - tW0);
      if (st?.ready) { readyOk = true; break; }
      await sleep(60);
    }
    assert.equal(readyOk, true, 'v1120 未在预期时间内就绪');
    const stInit = await cdp.eval('window.__FT_WATER2_API__.getStats()');
    assert.ok(stInit.firstFrameMs > 0 && stInit.firstFrameMs < 1500, `v1120 页内首帧耗时超标: ${stInit.firstFrameMs}ms`);
    assert.ok(firstFrameWallMs > 0 && firstFrameWallMs < 4000, `v1120 端到端首帧耗时超标: ${firstFrameWallMs}ms`);
    assert.equal(stInit.activeTrack, 'fft_webgpu');
    assert.equal(stInit.powerTexturesLoadedCount, 5);
    const diagInit = sliceDiag(evW);
    assert.deepEqual(diagInit.urls.filter((u) => /\.ftwater\.bin/i.test(u)), [], 'fft_webgpu 默认首屏严禁下载 .ftwater.bin');
    assert.deepEqual(diagInit.errs, []);
    assert.deepEqual(diagInit.httpBad, []);

    // 切至 blender_baked 按需懒加载（经真实 Web Worker 零拷贝解码或主线程回退均应装入 >=8MB FTW2 纹理）
    const evBake = events.length;
    await cdp.eval('window.__FT_WATER2_API__.setTrack("blender_baked")');
    const stBake = await cdp.eval('window.__FT_WATER2_API__.getStats()');
    const asyncBytes = await cdp.eval('window.__FT_WATER2_API__.getAsyncLoaderTelemetry?.()?.totalBytesLoaded || 0');
    assert.equal(stBake.activeTrack, 'blender_baked');
    assert.equal(stBake.hasBakedGpuTextures, true);
    assert.ok(
      sliceDiag(evBake).urls.some((u) => /\.ftwater\.bin/i.test(u)) || (stBake.memoryBytes >= 8 * 1024 * 1024 && asyncBytes >= 8 * 1024 * 1024),
      '切换 blender_baked 应触发按需懒加载 .ftwater.bin（主线程或 Worker 轨）',
    );

    // 2) 核心 6 页在 showcase.html?feature=...&uncapped=1 下全部 0-404 / 0 报错 / 非黑屏
    const coreSix = [
      'unified-4track-webgpu-hybrid',
      'real-nanite-scans-lucy-valley',
      'virtual-mesh-billion-csm-pbr',
      'bench-100k-3mode',
      'ftwater2-dual-track',
      'gom-data-driven-editor',
    ];
    for (const fid of coreSix) {
      const ev0 = events.length;
      const t0 = Date.now();
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/examples/showcase.html?feature=${fid}&uncapped=1` });
      while (Date.now() - t0 < 8000) {
        const ok = await cdp.eval(`(() => {
          const f = document.getElementById('demo-frame');
          const d = f?.contentDocument;
          if (!d || d.readyState !== 'complete') return false;
          const cs = Array.from(d.querySelectorAll('canvas'));
          return cs.some((c) => c.width > 0 && c.height > 0);
        })()`);
        if (ok) break;
        await sleep(120);
      }
      await sleep(fid.startsWith('unified') || fid.startsWith('real') || fid.startsWith('virtual') ? 2200 : 1000);
      const png = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
      const pix = analyzePngCenter(png, 340, 70, 1400, 770);
      const diag = sliceDiag(ev0);
      assert.deepEqual(diag.errs, [], `${fid} 存在控制台/页面错误: ${JSON.stringify(diag.errs)}`);
      assert.deepEqual(diag.httpBad, [], `${fid} 存在 HTTP 404/500: ${JSON.stringify(diag.httpBad)}`);
      assert.ok(pix.nonBlackRatio >= 0.2, `${fid} 疑似黑屏: nonBlackRatio=${pix.nonBlackRatio}`);
      if (fid === 'bench-100k-3mode') {
        const frameHref = await cdp.eval('document.getElementById("demo-frame")?.src || ""');
        assert.ok(frameHref.includes('uncapped=1'), 'showcase.html 必须透传 uncapped=1 至子 iframe');
      }
      if (fid === 'ftwater2-dual-track') {
        assert.deepEqual(diag.urls.filter((u) => /\.ftwater\.bin/i.test(u)), [], 'Showcase 打开 v1120 默认首屏严禁拉取 .ftwater.bin');
      }
    }

    // 3) 校验 2 张 1440×810 高清实拍留档图存在且尺寸合规
    for (const fn of ['01_showcase_v0760_100k_and_v0840_live_no_blackscreen.png', '02_v1120_ftwater2_fast_first_frame.png']) {
      const fp = path.join(VERIFY_DIR, fn);
      assert.equal(fs.existsSync(fp), true, `留档图缺失: ${fn}`);
      const buf = fs.readFileSync(fp);
      assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(buf.readUInt32BE(16), 1440);
      assert.equal(buf.readUInt32BE(20), 810);
      assert.ok(buf.byteLength > 80_000);
    }
  } finally {
    await safeCloseBrowserAndServer({ cdp, chromeProc, devServerProc: devProc, userDataDir: profileDir });
  }
});
