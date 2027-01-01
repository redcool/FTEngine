#!/usr/bin/env node
// audit-demos.mjs — FTEngine 演示大厅（DemoHub）与全量 27+ Demo 零依赖自动化巡检工具（ToolsDev 长期维护 · 决策 #50）。
// 核心能力：
//   1. 解析 examples/index.html 全部 Demo 卡片并与磁盘 examples/*-demo.html 双向核对，防漏登记与坏链；
//   2. 独立起临时 examples/dev-server.mjs（随机空闲端口，不干扰 4181），校验 `/` -> 302 `/examples/index.html`、
//      根路径缺失 `/examples/` 前缀 302 兜底、大厅页 200 及全部 Demo 页面与静态脚本引用 200（0 个 404）；
//   3. 支持 --chromium 模式批量无头 Chromium 冒烟巡检（--all / --limit <N> / --dwell <ms> / --screenshot-dir <dir>），
//      严格断言 console.error === 0、pageerror === 0、HTTP>=400/网络失败 === 0，且浏览器临时配置放在系统 tmp 零膨胀。
//
// 用法：
//   node .\tools\audit-demos.mjs
//   node .\tools\audit-demos.mjs --chromium --all
//   node .\tools\audit-demos.mjs --chromium --all --screenshot-dir .\tmp\demo-audit-verify --screenshot-demos index.html,env-probe-sh-phase-g2-demo.html,ft-editor-v2-stage3-demo.html

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(SCRIPT_DIR, '..');
const EXAMPLES_DIR = path.join(ENGINE_ROOT, 'examples');
const HUB_HTML_PATH = path.join(EXAMPLES_DIR, 'index.html');
const DEV_SERVER_SCRIPT = path.join(EXAMPLES_DIR, 'dev-server.mjs');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCliArgs(argv) {
  const opts = {
    chromium: false,
    all: false,
    limit: 0,
    dwellMs: 1200,
    noCommercial: false,
    chromeBin: '',
    screenshotDir: '',
    screenshotDemos: [],
    screenshotAll: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--chromium') opts.chromium = true;
    else if (a === '--all') opts.all = true;
    else if (a === '--no-commercial') opts.noCommercial = true;
    else if (a === '--screenshot-all') opts.screenshotAll = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--limit' && argv[i + 1]) opts.limit = Math.max(1, Number(argv[++i]) || 0);
    else if (a === '--dwell' && argv[i + 1]) opts.dwellMs = Math.max(200, Number(argv[++i]) || 1200);
    else if (a === '--chrome-bin' && argv[i + 1]) opts.chromeBin = argv[++i];
    else if (a === '--screenshot-dir' && argv[i + 1]) opts.screenshotDir = path.resolve(argv[++i]);
    else if (a === '--screenshot-demos' && argv[i + 1]) {
      opts.screenshotDemos = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return opts;
}

function printHelp() {
  process.stdout.write(
    [
      '用法: node tools/audit-demos.mjs [选项]',
      '选项:',
      '  --chromium                  启用无头 Chrome/Edge CDP 实机运行巡检（0 报错、0 失败请求）',
      '  --all                       配合 --chromium 全量巡检大厅与全部 Demo（默认全量）',
      '  --limit <N>                 配合 --chromium 仅抽检前 N 个 Demo（含大厅）',
      '  --dwell <ms>                每个页面加载后驻留采样毫秒数（默认 1200）',
      '  --no-commercial             以 --no-commercial 模式拉起 dev-server.mjs 巡检干净回退',
      '  --chrome-bin <path>         显式指定 Chrome/Edge 可执行文件路径',
      '  --screenshot-dir <dir>      保存截图的输出目录',
      '  --screenshot-demos <csv>    指定截图文件名列表（如 index.html,env-probe-sh-phase-g2-demo.html）',
      '  --screenshot-all            为所有巡检页面保存截图',
      '  --json                      以 JSON 输出完整巡检报告',
      '  --help                      显示帮助',
    ].join('\n') + '\n'
  );
}

function resolveBrowserBinary(explicitPath = '') {
  const candidates = [
    explicitPath,
    process.env.FT_QA_CHROME_BIN || '',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('未找到可用 Chrome/Edge，请通过 --chrome-bin 或环境变量 FT_QA_CHROME_BIN 指定');
}

function getFreeTcpPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

/**
 * 解析 DemoHub examples/index.html 中的全部 Demo 卡片链接。
 */
function parseDemoHubLinks(htmlText) {
  const links = [];
  const seen = new Set();
  const re = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = re.exec(String(htmlText || ''))) !== null) {
    const rawHref = String(m[1] || '').trim();
    if (!rawHref || /^(?:https?:|mailto:|javascript:|#)/i.test(rawHref)) continue;
    const withoutQuery = rawHref.split(/[?#]/)[0];
    if (!withoutQuery.toLowerCase().endsWith('.html')) continue;
    const normalizedFile = path.posix.basename(withoutQuery);
    if (!seen.has(normalizedFile)) {
      seen.add(normalizedFile);
      links.push({ rawHref, fileName: normalizedFile });
    }
  }
  return links;
}

/**
 * 提取 HTML 中引用的本地脚本/样式/图片与内联 module 静态相对 import 路径。
 */
function extractHtmlLocalReferences(htmlText) {
  const refs = new Set();
  const attrRe = /(?:src|href)\s*=\s*["']([^"'#?]+)(?:[?#][^"']*)?["']/gi;
  let m;
  while ((m = attrRe.exec(htmlText)) !== null) {
    const raw = String(m[1] || '').trim();
    if (!raw || /^(?:https?:|data:|mailto:|tel:|javascript:|blob:|#)/i.test(raw)) continue;
    refs.add(raw);
  }
  const importRe = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+\.(?:js|mjs))['"]/g;
  while ((m = importRe.exec(htmlText)) !== null) {
    const raw = String(m[1] || '').trim();
    if (raw) refs.add(raw);
  }
  return Array.from(refs);
}

/**
 * 拉起临时 FTEngine/examples/dev-server.mjs，自动分配空闲端口。
 */
async function startTemporaryDevServer(noCommercial) {
  const port = await getFreeTcpPort();
  const args = [DEV_SERVER_SCRIPT, '--port', String(port)];
  if (noCommercial) args.push('--no-commercial');
  const child = spawn(process.execPath, args, {
    cwd: ENGINE_ROOT,
    env: Object.assign({}, process.env, { PORT: String(port) }),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdoutBuf = '';
  let stderrBuf = '';
  let exitedEarly = false;
  child.stdout.on('data', (chunk) => { stdoutBuf += String(chunk); });
  child.stderr.on('data', (chunk) => { stderrBuf += String(chunk); });
  child.on('exit', () => { exitedEarly = true; });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 8000;
  let ready = false;
  while (Date.now() < deadline && !exitedEarly) {
    try {
      const resp = await fetch(`${baseUrl}/examples/index.html`);
      if (resp.status === 200) {
        ready = true;
        break;
      }
    } catch {
      // 等待启动
    }
    await sleep(100);
  }
  if (!ready) {
    try { child.kill(); } catch (err) { void err; }
    throw new Error(`临时 dev-server 启动失败（port=${port}）：${stderrBuf || stdoutBuf}`);
  }

  return {
    port,
    baseUrl,
    async close() {
      if (!exitedEarly) {
        try { child.kill(); } catch (err) { void err; }
        const stopDeadline = Date.now() + 2000;
        while (!exitedEarly && Date.now() < stopDeadline) {
          await sleep(50);
        }
      }
    },
  };
}

/**
 * 轻量零依赖 CDP 客户端（复用 Node 22 内置 WebSocket）。
 */
class SimpleCdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventListeners = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (err) => reject(err));
      ws.addEventListener('message', (event) => {
        let msg;
        try { msg = JSON.parse(String(event.data)); } catch { return; }
        if (msg.id && this.pending.has(msg.id)) {
          const { res, rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else res(msg.result);
        } else if (msg.method) {
          const list = this.eventListeners.get(msg.method);
          if (list) {
            for (const fn of list) {
              try { fn(msg.params || {}); } catch (err) { void err; }
            }
          }
        }
      });
      ws.addEventListener('close', () => {
        for (const { rej } of this.pending.values()) {
          rej(new Error('CDP WebSocket closed'));
        }
        this.pending.clear();
      });
    });
  }

  on(method, handler) {
    if (!this.eventListeners.has(method)) this.eventListeners.set(method, []);
    this.eventListeners.get(method).push(handler);
  }

  send(method, params = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout on ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        res: (val) => { clearTimeout(timer); resolve(val); },
        rej: (err) => { clearTimeout(timer); reject(err); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try { this.ws?.close(); } catch (err) { void err; }
  }
}

async function launchHeadlessBrowser(explicitChromeBin) {
  const binary = resolveBrowserBinary(explicitChromeBin);
  const debugPort = await getFreeTcpPort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ftengine-audit-chrome-'));
  const args = [
    '--headless=new',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-extensions',
    '--disable-sync',
    '--disable-webgpu',
    '--disable-features=WebGPU',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--window-size=1280,800',
    'about:blank',
  ];
  const proc = spawn(binary, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let exited = false;
  proc.on('exit', () => { exited = true; });

  const deadline = Date.now() + 12000;
  let pageTarget = null;
  while (Date.now() < deadline && !exited) {
    try {
      const resp = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (resp.ok) {
        const list = await resp.json();
        pageTarget = Array.isArray(list) ? list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) : null;
        if (pageTarget) break;
      }
    } catch {
      // wait
    }
    await sleep(150);
  }
  if (!pageTarget) {
    try { proc.kill(); } catch (err) { void err; }
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
    throw new Error('无头 Chromium CDP 未在超时内就绪');
  }

  const cdp = new SimpleCdpClient(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });

  return {
    binary,
    cdp,
    async close() {
      cdp.close();
      if (!exited) {
        try { proc.kill(); } catch (err) { void err; }
        const stopDeadline = Date.now() + 3000;
        while (!exited && Date.now() < stopDeadline) {
          await sleep(80);
        }
      }
      await rm(profileDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

/**
 * 用已连接的无头 Chromium CDP 访问单个页面，采集 console.error / pageerror / 失败请求并按需截图。
 */
async function auditPageWithChromium(cdp, url, dwellMs, screenshotPath = '') {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const requestUrlById = new Map();
  let active = true;
  let loadResolved = false;
  let onLoadResolve = null;
  const loadPromise = new Promise((resolve) => { onLoadResolve = resolve; });

  const consoleHandler = (params) => {
    if (!active) return;
    if (params.type === 'error') {
      const txt = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').trim();
      consoleErrors.push(txt || 'console.error');
    }
  };
  const logHandler = (params) => {
    if (!active) return;
    const entry = params.entry;
    if (entry && entry.level === 'error') {
      const txt = String(entry.text || 'log.error');
      if (!txt.includes('favicon.ico')) {
        consoleErrors.push(txt);
      }
    }
  };
  const exceptionHandler = (params) => {
    if (!active) return;
    const details = params.exceptionDetails || {};
    const msg = details.exception?.description || details.text || 'uncaught exception';
    pageErrors.push(String(msg));
  };
  const reqWillSendHandler = (params) => {
    if (!active) return;
    if (params.requestId && params.request?.url) {
      requestUrlById.set(params.requestId, params.request.url);
    }
  };
  const respReceivedHandler = (params) => {
    if (!active) return;
    const resp = params.response;
    if (resp && resp.status >= 400 && !String(resp.url || '').endsWith('/favicon.ico')) {
      failedRequests.push({ status: resp.status, url: resp.url });
    }
  };
  const loadFailHandler = (params) => {
    if (!active) return;
    if (params.canceled || params.errorText === 'net::ERR_ABORTED') return;
    const reqUrl = requestUrlById.get(params.requestId) || params.requestId;
    if (String(reqUrl || '').endsWith('/favicon.ico')) return;
    failedRequests.push({ status: 0, error: params.errorText || 'load-failed', url: reqUrl });
  };
  const loadEventHandler = () => {
    if (!active || loadResolved) return;
    loadResolved = true;
    if (onLoadResolve) onLoadResolve();
  };

  cdp.on('Runtime.consoleAPICalled', consoleHandler);
  cdp.on('Log.entryAdded', logHandler);
  cdp.on('Runtime.exceptionThrown', exceptionHandler);
  cdp.on('Network.requestWillBeSent', reqWillSendHandler);
  cdp.on('Network.responseReceived', respReceivedHandler);
  cdp.on('Network.loadingFailed', loadFailHandler);
  cdp.on('Page.loadEventFired', loadEventHandler);

  const startedAt = Date.now();
  await cdp.send('Page.navigate', { url });
  await Promise.race([loadPromise, sleep(8000)]);
  await sleep(dwellMs);

  let savedScreenshot = '';
  if (screenshotPath) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    if (shot && shot.data) {
      await mkdir(path.dirname(screenshotPath), { recursive: true });
      await writeFile(screenshotPath, Buffer.from(shot.data, 'base64'));
      savedScreenshot = screenshotPath;
    }
  }

  active = false;
  // 清理本页监听器避免跨页串扰
  for (const [method, fn] of [
    ['Runtime.consoleAPICalled', consoleHandler],
    ['Log.entryAdded', logHandler],
    ['Runtime.exceptionThrown', exceptionHandler],
    ['Network.requestWillBeSent', reqWillSendHandler],
    ['Network.responseReceived', respReceivedHandler],
    ['Network.loadingFailed', loadFailHandler],
    ['Page.loadEventFired', loadEventHandler],
  ]) {
    const list = cdp.eventListeners.get(method);
    if (list) {
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
  }

  return {
    url,
    durationMs: Date.now() - startedAt,
    consoleErrors,
    pageErrors,
    failedRequests,
    screenshot: savedScreenshot,
    passed: consoleErrors.length === 0 && pageErrors.length === 0 && failedRequests.length === 0,
  };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const hubHtml = await readFile(HUB_HTML_PATH, 'utf8');
  const hubLinks = parseDemoHubLinks(hubHtml);
  const hubFileSet = new Set(hubLinks.map((x) => x.fileName));

  const diskEntries = await readdir(EXAMPLES_DIR, { withFileTypes: true });
  const diskDemoFiles = diskEntries
    .filter((e) => e.isFile() && /(?:-(?:demo|benchmark|showcase)|^showcase)\.html$/i.test(e.name))
    .map((e) => e.name)
    .sort();
  const diskFileSet = new Set(diskDemoFiles);

  const onDiskNotInHub = diskDemoFiles.filter((f) => !hubFileSet.has(f));
  const inHubNotOnDisk = hubLinks.map((x) => x.fileName).filter((f) => !diskFileSet.has(f));

  const server = await startTemporaryDevServer(opts.noCommercial);
  let browser = null;

  try {
    const redirectChecks = [];
    // 1. 校验 GET / -> 302 /examples/index.html
    const rRoot = await fetch(`${server.baseUrl}/`, { redirect: 'manual' });
    redirectChecks.push({
      path: '/',
      status: rRoot.status,
      location: rRoot.headers.get('location') || '',
      passed: rRoot.status === 302 && rRoot.headers.get('location') === '/examples/index.html',
    });

    // 2. 校验 GET /?from=bat -> 302 /examples/index.html?from=bat
    const rRootQuery = await fetch(`${server.baseUrl}/?from=bat`, { redirect: 'manual' });
    redirectChecks.push({
      path: '/?from=bat',
      status: rRootQuery.status,
      location: rRootQuery.headers.get('location') || '',
      passed: rRootQuery.status === 302 && rRootQuery.headers.get('location') === '/examples/index.html?from=bat',
    });

    // 3. 校验 GET /index.html -> 302 /examples/index.html
    const rIndex = await fetch(`${server.baseUrl}/index.html`, { redirect: 'manual' });
    redirectChecks.push({
      path: '/index.html',
      status: rIndex.status,
      location: rIndex.headers.get('location') || '',
      passed: rIndex.status === 302 && rIndex.headers.get('location') === '/examples/index.html',
    });

    // 4. 校验根路径缺失 /examples/ 前缀兜底 302
    const sampleDemo = diskDemoFiles[0] || 'ai-kit-demo.html';
    const rFallback = await fetch(`${server.baseUrl}/${sampleDemo}`, { redirect: 'manual' });
    redirectChecks.push({
      path: `/${sampleDemo}`,
      status: rFallback.status,
      location: rFallback.headers.get('location') || '',
      passed: rFallback.status === 302 && rFallback.headers.get('location') === `/examples/${sampleDemo}`,
    });

    // 5. 校验大厅页 + 全部 Demo HTML 与其静态引用全部 HTTP 200（0 个 404）
    const httpResults = [];
    const checkedAssetCache = new Map();
    const pagesToCheckHttp = ['index.html', ...diskDemoFiles];

    for (const fileName of pagesToCheckHttp) {
      const pageUrl = `${server.baseUrl}/examples/${fileName}`;
      const resp = await fetch(pageUrl);
      const htmlBody = resp.status === 200 ? await resp.text() : '';
      const refs = resp.status === 200 ? extractHtmlLocalReferences(htmlBody) : [];
      const brokenRefs = [];

      for (const ref of refs) {
        const resolvedUrl = new URL(ref, pageUrl).toString();
        let status = checkedAssetCache.get(resolvedUrl);
        if (status == null) {
          const refResp = await fetch(resolvedUrl);
          status = refResp.status;
          checkedAssetCache.set(resolvedUrl, status);
        }
        if (status !== 200) {
          brokenRefs.push({ ref, url: resolvedUrl, status });
        }
      }

      httpResults.push({
        fileName,
        status: resp.status,
        checkedRefs: refs.length,
        brokenRefs,
        passed: resp.status === 200 && brokenRefs.length === 0,
      });
    }

    // 6. 可选 --chromium 实机运行巡检
    const chromiumResults = [];
    if (opts.chromium) {
      browser = await launchHeadlessBrowser(opts.chromeBin);
      const demoTargets = opts.limit > 0 && !opts.all
        ? diskDemoFiles.slice(0, opts.limit)
        : diskDemoFiles;
      const runTargets = ['index.html', ...demoTargets];
      const shotSet = new Set(opts.screenshotDemos);

      for (const fileName of runTargets) {
        const targetUrl = `${server.baseUrl}/examples/${fileName}`;
        let shotPath = '';
        if (opts.screenshotDir && (opts.screenshotAll || shotSet.has(fileName))) {
          const stem = fileName.replace(/\.html$/i, '');
          shotPath = path.join(opts.screenshotDir, `${stem}.png`);
        }
        const pageRes = await auditPageWithChromium(browser.cdp, targetUrl, opts.dwellMs, shotPath);
        chromiumResults.push(Object.assign({ fileName }, pageRes));
      }
    }

    const redirectsPassed = redirectChecks.every((x) => x.passed);
    const registryPassed = onDiskNotInHub.length === 0 && inHubNotOnDisk.length === 0;
    const httpPassed = httpResults.every((x) => x.passed);
    const chromiumPassed = chromiumResults.every((x) => x.passed);
    const overallPassed = redirectsPassed && registryPassed && httpPassed && chromiumPassed;

    const report = {
      ok: overallPassed,
      timestamp: new Date().toISOString(),
      hubCardCount: hubLinks.length,
      diskDemoCount: diskDemoFiles.length,
      onDiskNotInHub,
      inHubNotOnDisk,
      redirectChecks,
      httpSummary: {
        totalPages: httpResults.length,
        passedPages: httpResults.filter((x) => x.passed).length,
        failedPages: httpResults.filter((x) => !x.passed),
        uniqueAssetsChecked: checkedAssetCache.size,
      },
      chromiumSummary: opts.chromium
        ? {
            totalPages: chromiumResults.length,
            passedPages: chromiumResults.filter((x) => x.passed).length,
            failedPages: chromiumResults.filter((x) => !x.passed),
            screenshots: chromiumResults.filter((x) => x.screenshot).map((x) => x.screenshot),
          }
        : null,
    };

    if (opts.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(
        [
          `=== FTEngine DemoHub 全量巡检报告 (${overallPassed ? '✅ PASS' : '❌ FAIL'}) ===`,
          `- 大厅卡片登记: ${hubLinks.length} 个 | 磁盘 Demo 文件: ${diskDemoFiles.length} 个 | 漏登记: ${onDiskNotInHub.length} | 死链: ${inHubNotOnDisk.length}`,
          `- 重定向校验: ${redirectChecks.filter((x) => x.passed).length}/${redirectChecks.length} PASS`,
          `- HTTP 200 与静态引用校验: ${report.httpSummary.passedPages}/${report.httpSummary.totalPages} 页 PASS（去重校验本地资源 ${report.httpSummary.uniqueAssetsChecked} 项）`,
        ].join('\n') + '\n'
      );
      if (onDiskNotInHub.length > 0) process.stdout.write(`  [FAIL] 磁盘存在但大厅未登记: ${onDiskNotInHub.join(', ')}\n`);
      if (inHubNotOnDisk.length > 0) process.stdout.write(`  [FAIL] 大厅登记但磁盘缺失: ${inHubNotOnDisk.join(', ')}\n`);
      for (const rc of redirectChecks.filter((x) => !x.passed)) {
        process.stdout.write(`  [FAIL] 重定向异常 ${rc.path} -> HTTP ${rc.status} Location=${rc.location}\n`);
      }
      for (const fp of report.httpSummary.failedPages) {
        process.stdout.write(`  [FAIL] HTTP 异常 ${fp.fileName}: status=${fp.status} brokenRefs=${JSON.stringify(fp.brokenRefs)}\n`);
      }
      if (report.chromiumSummary) {
        process.stdout.write(
          `- 无头 Chromium 冒烟巡检: ${report.chromiumSummary.passedPages}/${report.chromiumSummary.totalPages} 页 PASS\n`
        );
        for (const cf of report.chromiumSummary.failedPages) {
          process.stdout.write(
            `  [FAIL] Chromium ${cf.fileName}: consoleErrors=${JSON.stringify(cf.consoleErrors)} pageErrors=${JSON.stringify(cf.pageErrors)} failedRequests=${JSON.stringify(cf.failedRequests)}\n`
          );
        }
        if (report.chromiumSummary.screenshots.length > 0) {
          process.stdout.write(`- 已保存截图 (${report.chromiumSummary.screenshots.length} 张):\n`);
          for (const s of report.chromiumSummary.screenshots) {
            process.stdout.write(`  - ${s}\n`);
          }
        }
      }
    }

    process.exitCode = overallPassed ? 0 : 1;
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}

main().catch((error) => {
  process.stderr.write(`[audit-demos] 巡检执行异常：${error && error.stack ? error.stack : error}\n`);
  process.exitCode = 1;
});
