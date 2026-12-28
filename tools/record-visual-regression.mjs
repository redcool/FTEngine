#!/usr/bin/env node
// record-visual-regression.mjs — FTEngine 真机 Chrome WebGPU 动态录屏（.webm）+ 逐帧时序异常体检工具（<=310L）。
// 用法：
//   node ./tools/record-visual-regression.mjs --url "http://127.0.0.1:4181/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html?scene=ue5_canyon_original&scale=clean&orbit=0" --name v0920_canyon --script canyon --uncapped
// 产出：FTEngine/tmp/visual-recordings/<name>.webm 与 <name>.report.json（零 ffmpeg 依赖，AI 与人类均可直接回看）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyzeTemporalSequence } from './VisualTemporalMetrics.mjs';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const DEFAULT_OUT_DIR = path.join(ENGINE_ROOT, 'tmp', 'visual-recordings');

function parseArgs(argv) {
  const out = { url: '', name: 'capture', script: 'generic', uncapped: false, width: 1280, height: 720, outDir: DEFAULT_OUT_DIR };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url') out.url = argv[++i] || '';
    else if (a === '--name') out.name = argv[++i] || 'capture';
    else if (a === '--script') out.script = argv[++i] || 'generic';
    else if (a === '--uncapped') out.uncapped = true;
    else if (a === '--width') out.width = Number(argv[++i]) || 1280;
    else if (a === '--height') out.height = Number(argv[++i]) || 720;
    else if (a === '--out-dir') out.outDir = argv[++i] || DEFAULT_OUT_DIR;
  }
  return out;
}

function findChrome() {
  const envChrome = process.env.CHROME_PATH ? String(process.env.CHROME_PATH).trim() : '';
  if (envChrome && fs.existsSync(envChrome)) return envChrome;
  const pf = process.env.PROGRAMFILES || path.resolve(path.sep, 'Program Files');
  const pf86 = process.env['PROGRAMFILES(X86)'] || path.resolve(path.sep, 'Program Files (x86)');
  const candidates = process.platform === 'win32'
    ? [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ]
    : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error('未找到本机 Chrome 或 Edge 浏览器（可设置 CHROME_PATH 环境变量）');
}

function getFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
    s.on('error', rej);
  });
}

async function waitHttp(url, timeoutMs = 15000) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(url)).ok) return; } catch (err) { lastErr = err; }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`等待调试端口超时: ${url} (${lastErr?.message || 'no response'})`);
}

class CdpClient {
  constructor(wsUrl) {
    this.id = 1; this.p = new Map();
    this.consoleErrors = []; this.pageErrors = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((r, j) => { this.ws.addEventListener('open', r); this.ws.addEventListener('error', j); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.p.has(m.id)) {
        const { r, j } = this.p.get(m.id); this.p.delete(m.id);
        m.error ? j(new Error(m.error.message)) : r(m.result);
      } else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
        this.consoleErrors.push(m.params.args?.map((a) => a.value ?? a.description).join(' ') || 'console.error');
      } else if (m.method === 'Runtime.exceptionThrown') {
        this.pageErrors.push(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || 'exception');
      }
    });
  }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((r, j) => { this.p.set(id, { r, j }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expr) {
    const res = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (res?.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res?.result?.value;
  }
  close() {
    try {
      this.ws.close();
    } catch (err) {
      console.debug?.('[record-visual-regression] ws.close:', err?.message || err);
    }
  }
}

/** 注入浏览器内录屏 + 160×90 缩略帧采样器（基于原生 MediaRecorder + Offscreen 2D 采样，零外部依赖）。 */
const IN_PAGE_RECORDER_BOOTSTRAP = `(() => {
  const src = document.querySelector('canvas#stage-webgpu, canvas#c, canvas');
  if (!src) return { ok: false, reason: 'no_canvas' };
  const sampleW = 160, sampleH = 90;
  const probe = document.createElement('canvas');
  probe.width = sampleW; probe.height = sampleH;
  const pCtx = probe.getContext('2d', { willReadFrequently: true });
  const chunks = [];
  const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ? 'video/webm;codecs=vp8' : 'video/webm';
  const stream = src.captureStream(24);
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2_800_000 });
  recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
  recorder.start(250);
  const t0 = performance.now();
  window.__FT_REC__ = {
    canvas: src, sampleW, sampleH,
    async sampleFromJpegBase64(b64, phase) {
      const img = new Image();
      img.src = 'data:image/jpeg;base64,' + b64;
      await img.decode();
      pCtx.drawImage(img, 0, 0, sampleW, sampleH);
      const rgba = Array.from(pCtx.getImageData(0, 0, sampleW, sampleH).data);
      const api = window.__FT_REAL_NANITE_API__;
      const hyb = window.__FT_HYBRID_BENCH__;
      const snap = api?.getSnapshot?.() || null;
      const vmSt = snap?.stats || hyb?.getStats?.()?.vm || null;
      const fpsText = document.getElementById('st-fps')?.textContent || document.getElementById('hud')?.textContent || '';
      const fpsMatch = String(fpsText).match(/(\\d+(?:\\.\\d+)?)\\s*FPS/i);
      const fps = snap?.fps > 0 ? snap.fps : (fpsMatch ? Number(fpsMatch[1]) : 0);
      return {
        tMs: Math.round(performance.now() - t0),
        phase,
        width: sampleW,
        height: sampleH,
        rgba,
        fps,
        hwGpuMs: snap?.hwGpuMs || vmSt?.gpuTiming?.totalGpuMs || 0,
        inFlightFrames: vmSt?.inFlightFrames ?? 0,
        maxFramesInFlight: vmSt?.maxFramesInFlight ?? 3,
        cameraPose: api?.getCameraState?.() || null,
      };
    },
    async stopAndExportBase64() {
      await new Promise((resolve) => {
        recorder.onstop = resolve;
        try { recorder.stop(); } catch { resolve(); }
      });
      const blob = new Blob(chunks, { type: mime });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 8192) {
        bin += String.fromCharCode(...buf.subarray(i, i + 8192));
      }
      return { base64: btoa(bin), bytes: buf.length, mime };
    },
  };
  return { ok: true, width: src.width, height: src.height, mime };
})()`;

async function captureRealSample(cdp, phase) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 65 });
  return cdp.eval(`window.__FT_REC__.sampleFromJpegBase64(${JSON.stringify(data)}, ${JSON.stringify(phase)})`);
}

async function dispatchDrag(cdp, { x0, y0, x1, y1, steps = 10, button = 0, altKey = false, holdExtraButton = -1, phase = 'orbit', samples }) {
  const buttonsMask = button === 2 ? 2 : (button === 1 ? 4 : 1);
  await cdp.eval(`(() => {
    const c = window.__FT_REC__.canvas;
    c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1, button: ${button}, buttons: ${buttonsMask}, altKey: ${altKey}, clientX: ${x0}, clientY: ${y0} }));
    ${holdExtraButton >= 0 ? `c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 2, button: ${holdExtraButton}, buttons: ${buttonsMask | 1}, altKey: ${altKey}, clientX: ${x0}, clientY: ${y0} }));` : ''}
  })()`);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const cx = Math.round(x0 + (x1 - x0) * t);
    const cy = Math.round(y0 + (y1 - y0) * t);
    await cdp.eval(`window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, button: ${button}, buttons: ${buttonsMask}, altKey: ${altKey}, clientX: ${cx}, clientY: ${cy} }))`);
    await new Promise((r) => setTimeout(r, 95));
    samples.push(await captureRealSample(cdp, phase));
  }
  await cdp.eval(`window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, button: ${button}, altKey: ${altKey}, clientX: ${x1}, clientY: ${y1} }))`);
}

async function sampleStatic(cdp, phase, count, intervalMs, samples) {
  for (let i = 0; i < count; i += 1) {
    await new Promise((r) => setTimeout(r, intervalMs));
    samples.push(await captureRealSample(cdp, phase));
  }
}

async function runChoreography(cdp, scriptName, samples) {
  // 1. 静置 1.5s 检测静态闪烁（高光/TSR/阴影）
  await sampleStatic(cdp, 'static_idle', 8, 170, samples);

  // 2. 平滑 Alt+左键 环绕运镜（抓 Hi-Z 误剔 / 切边 / 阴影爬行）
  await dispatchDrag(cdp, { x0: 640, y0: 360, x1: 860, y1: 330, steps: 10, button: 0, altKey: true, phase: 'orbit_sweep', samples });

  // 3. Alt+右键 平滑推拉 + 并发按左键连招（验 0 瞬移 + 远近剔除稳定）
  await dispatchDrag(cdp, { x0: 640, y0: 360, x1: 520, y1: 420, steps: 8, button: 2, altKey: true, holdExtraButton: 0, phase: 'chord_zoom', samples });

  if (scriptName === 'canyon') {
    await cdp.eval(`window.__FT_REAL_NANITE_API__?.selectGameCamera?.('main_game_camera')`);
    await sampleStatic(cdp, 'preview_open', 5, 180, samples);
    await cdp.eval(`window.__FT_REAL_NANITE_API__?.setOrthographicMode?.(true); window.__FT_REAL_NANITE_API__?.zoomOrtho?.(0.5);`);
    await sampleStatic(cdp, 'ortho_closeup', 5, 180, samples);
    await cdp.eval(`window.__FT_REAL_NANITE_API__?.setOrthographicMode?.(false)`);
  } else if (scriptName === 'v1000') {
    await cdp.eval(`window.__FT_HYBRID_BENCH__?.setZenith?.()`);
    await sampleStatic(cdp, 'zenith_far', 6, 180, samples);
    await cdp.eval(`window.__FT_HYBRID_BENCH__?.setTrackHeatmap?.()`);
    await sampleStatic(cdp, 'track_heatmap', 4, 180, samples);
  }
}

export async function recordVisualRegression(opts) {
  const { url, name, script, uncapped, width, height, outDir } = opts;
  if (!url) throw new Error('必须提供 --url');
  fs.mkdirSync(outDir, { recursive: true });
  const chrome = findChrome();
  const port = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-rec-'));
  const chromeArgs = [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`, '--enable-unsafe-webgpu', '--enable-webgl', '--ignore-gpu-blocklist',
    '--no-first-run', '--no-default-browser-check',
  ];
  if (uncapped) chromeArgs.push('--disable-frame-rate-limit', '--disable-gpu-vsync');
  chromeArgs.push(url);

  const proc = spawn(chrome, chromeArgs, { stdio: 'ignore' });
  let cdp = null;
  try {
    await waitHttp(`http://127.0.0.1:${port}/json/version`);
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find((t) => t.type === 'page');
    cdp = new CdpClient(page.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

    // 等待加载遮罩消失 + 首帧 PSO 预热完成（至少拿到 1s 稳态帧率）
    for (let i = 0; i < 60; i += 1) {
      const ready = await cdp.eval(`(() => {
        const ld = document.getElementById('loading');
        const hasCanvas = Boolean(document.querySelector('canvas'));
        return hasCanvas && (!ld || ld.style.display === 'none');
      })()`);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    await new Promise((r) => setTimeout(r, 2600));

    const recInit = await cdp.eval(IN_PAGE_RECORDER_BOOTSTRAP);
    if (!recInit?.ok) throw new Error(`页面录屏初始化失败: ${recInit?.reason}`);

    const samples = [];
    await runChoreography(cdp, script, samples);
    const video = await cdp.eval(`window.__FT_REC__.stopAndExportBase64()`);
    const videoPath = path.join(outDir, `${name}.webm`);
    fs.writeFileSync(videoPath, Buffer.from(video.base64, 'base64'));

    const report = analyzeTemporalSequence(samples, {
      consoleErrors: cdp.consoleErrors,
      pageErrors: cdp.pageErrors,
    });
    const fullReport = {
      name, url, script, uncapped, resolution: `${width}x${height}`,
      videoPath, videoBytes: video.bytes,
      ...report,
      consoleErrors: cdp.consoleErrors,
      pageErrors: cdp.pageErrors,
    };
    const reportPath = path.join(outDir, `${name}.report.json`);
    fs.writeFileSync(reportPath, JSON.stringify(fullReport, null, 2));
    return fullReport;
  } finally {
    try {
      if (cdp) await Promise.race([cdp.send('Browser.close'), new Promise((r) => setTimeout(r, 1500))]);
    } catch (err) {
      console.debug?.('[record-visual-regression] Browser.close:', err?.message || err);
    }
    cdp?.close();
    proc.kill();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch (err) {
      console.debug?.('[record-visual-regression] cleanup userDataDir:', err?.message || err);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const rep = await recordVisualRegression(args);
  console.log(JSON.stringify({
    name: rep.name,
    verdict: rep.verdict,
    passed: rep.passed,
    videoPath: rep.videoPath,
    videoKB: Math.round(rep.videoBytes / 1024),
    metrics: rep.metrics,
    summaryByPhase: rep.summaryByPhase,
    issues: rep.issues,
  }, null, 2));
  if (!rep.passed) process.exit(1);
}
