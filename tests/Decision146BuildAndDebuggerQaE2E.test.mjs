// Decision146BuildAndDebuggerQaE2E.test.mjs — 决策 #146 Wave 3 双端实机红军终验 E2E（<=380L · 0 盘符 · 0 空 catch）。
// 覆盖全部 5 大红军靶点：
//   1. 真实含 ESM `with { type: 'json' }` 6 份 defaults/*.json 项目离线打包（纯静态 127.0.0.1 0-404 + Release 0 B 剥离 + DevBuild 仅轻量探针）；
//   2. 4 轮模拟设备断线重连 & FtRemoteDebugClient.dispose() 原生 console 100% 还原 + 监听/定时器 +0/+0 + 行预算/3 张高清图留档核查；
//   3. 隔离无锁 Chromium 真双页 WebSocket 联调（Page A ?deviceOnly=1 ⇄ FtRemoteDebugHub ⇄ Page B v1140）：上线/Profiler/<500ms 报错含栈/Live Tuning/非纯黑 Capture/路径穿越 403/护温 <=68 FPS。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { packageReleaseWebBundle } from '@ft/common/cross-platform-shell/WebBundlePackager.js';
import { buildDefaultShellConfigTemplate } from '@ft/common/cross-platform-shell/ShellConfigContract.js';
import { auditReleaseBundle } from '@ft/common/qa-automation-toolkit/ReleaseBundleAuditor.js';
import { createFtRemoteDebugHub } from '@ft/common/static-dev-server/FtRemoteDebugHub.js';
import { attachFtRemoteDebugClient } from '../remote-debugger/FtRemoteDebugClient.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const COMMON_ROOT = path.join(WORKSPACE_ROOT, 'FTCommonTools');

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
    this.consoleErrors = []; this.pageErrors = []; this.httpErrors = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error))); else res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') this.pageErrors.push(m.params?.exceptionDetails?.text || 'exception');
      else if (m.method === 'Console.messageAdded' && m.params?.message?.level === 'error') this.consoleErrors.push(m.params.message.text || 'console.error');
      else if (m.method === 'Network.responseReceived' && Number(m.params?.response?.status || 0) >= 400) this.httpErrors.push(`${m.params.response.status} ${m.params?.response?.url || ''}`);
    });
  }
  send(method, params = {}) { const id = this.id++; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error'); return r.result?.value; }
  close() { try { this.ws.close(); } catch (e) { void e; } }
}

async function waitUntil(cdp, expr, maxMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    if (await cdp.eval(expr)) return true;
    await waitMs(80);
  }
  return false;
}

function listFilesRec(dir, base = dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...listFilesRec(full, base));
    else out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
  return out;
}

test('D146-QA-01: 真实 ESM with { type: "json" } 6 份 defaults/*.json 离线打包 0-404 + Release 0 B 剥离 + DevBuild 仅轻量探针', async () => {
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d146-json-closure-'));
  let staticSrv = null;
  try {
    fs.writeFileSync(path.join(tmpProj, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><script type="importmap">{"imports":{"@ft/engine/":"/@ft-engine/","@ft/common/":"/@ft-common/"}}</script></head><body><script type="module" src="./main.js"></script></body></html>`, 'utf8');
    fs.writeFileSync(path.join(tmpProj, 'main.js'), `import { createFtConfigRegistry } from '@ft/engine/foundation/config-system/FtConfigRegistry.js';\nexport const reg = createFtConfigRegistry();\n`, 'utf8');

    const baseCfg = buildDefaultShellConfigTemplate({ projectId: 'qa_json_app', productName: 'QA JSON App', version: '0.1.0.0' });
    baseCfg.entryHtml = 'index.html';
    baseCfg.runtimeEntries = ['index.html', 'main.js'];

    // 1. Release 模式：6 份 defaults/*.json 全入包 + 0 B 剥离 editor/build-deploy/remote-debugger
    const relOut = path.join(tmpProj, 'dist-release');
    await packageReleaseWebBundle({
      projectRootDirectory: tmpProj, shellConfig: { ...baseCfg, developmentBuild: false },
      outputDirectory: relOut, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: COMMON_ROOT,
      developmentBuild: false,
    });
    const relFiles = listFilesRec(relOut);
    const jsonDefaults = relFiles.filter((f) => f.startsWith('_ft_engine/foundation/config-system/defaults/') && f.endsWith('.json'));
    assert.ok(jsonDefaults.length >= 6, `应自动打入 6 份 defaults/*.json，实际仅 ${jsonDefaults.length}`);
    assert.equal(relFiles.some((f) => /(?:^|\/)(?:editor|ft-editor|build-deploy|remote-debugger)\//.test(f)), false, 'Release 包严禁残留开发期或调试模块');
    const audit = await auditReleaseBundle({ bundleDirectory: relOut, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 失败: ${JSON.stringify(audit)}`);

    // 纯静态 127.0.0.1 HTTP 校验全部打包后的 JSON 与入口 0-404
    const staticPort = await findFreePort();
    staticSrv = http.createServer((req, res) => {
      const rel = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname).replace(/^\/+/, '') || 'index.html';
      const target = path.resolve(relOut, rel);
      if (!target.startsWith(relOut) || !fs.existsSync(target)) { res.writeHead(404); res.end('404'); return; }
      res.writeHead(200, { 'Content-Type': target.endsWith('.json') ? 'application/json' : 'text/plain' });
      res.end(fs.readFileSync(target));
    });
    await new Promise((r) => staticSrv.listen(staticPort, '127.0.0.1', r));
    for (const f of ['index.html', 'main.js', ...jsonDefaults]) {
      const r = await fetch(`http://127.0.0.1:${staticPort}/${f}`);
      assert.equal(r.status, 200, `静态离线包访问 ${f} 应为 200 零 404`);
    }

    // 2. Development Build 模式：仅注入轻量探针 (<18KB)，仍不含桌面面板/编辑器
    const devOut = path.join(tmpProj, 'dist-dev');
    await packageReleaseWebBundle({
      projectRootDirectory: tmpProj, shellConfig: { ...baseCfg, developmentBuild: true },
      outputDirectory: devOut, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: COMMON_ROOT,
      developmentBuild: true, remoteDebugConfig: { enabled: true, hostUrl: 'ws://127.0.0.1:4181/__ft_debug_ws', autoconnect: true },
    });
    const devFiles = listFilesRec(devOut);
    assert.ok(devFiles.includes('_ft_engine/remote-debugger/FtRemoteDebugClient.js'), 'DevBuild 须注入轻量 FtRemoteDebugClient.js');
    assert.ok(fs.statSync(path.join(devOut, '_ft_engine/remote-debugger/FtRemoteDebugClient.js')).size < 18 * 1024, '轻量探针体积须 < 18KB');
    assert.equal(devFiles.some((f) => /FtRemoteDebuggerPanel|FtBuildSettingsPanel|(?:^|\/)(?:editor|build-deploy)\//.test(f)), false, 'DevBuild 严禁混入桌面面板或编辑器');
  } finally {
    if (staticSrv) await new Promise((r) => staticSrv.close(r));
    try { fs.rmSync(tmpProj, { recursive: true, force: true }); } catch (e) { void e; }
  }
});

test('D146-QA-02: 4 轮断线重连 & dispose() console 100% 还原 + 监听 +0/+0 + 行预算与 3 张留档高清图核查', async () => {
  const hub = createFtRemoteDebugHub({ requireToken: false });
  const srv = http.createServer((req, res) => { hub.handleHttpRequest(req, res); });
  hub.attachToServer(srv);
  const port = await findFreePort();
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));

  try {
    for (let round = 0; round < 4; round += 1) {
      const origLog = () => {};
      const origWarn = () => {};
      const origErr = () => {};
      const fakeConsole = { log: origLog, warn: origWarn, error: origErr };
      let addedListeners = 0, removedListeners = 0;
      const fakeGlobal = {
        WebSocket: globalThis.WebSocket,
        fetch: globalThis.fetch,
        console: fakeConsole,
        location: { origin: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, protocol: 'http:', pathname: '/test.html', search: '', href: `http://127.0.0.1:${port}/test.html` },
        addEventListener() { addedListeners += 1; },
        removeEventListener() { removedListeners += 1; },
      };
      const client = attachFtRemoteDebugClient({
        globalObject: fakeGlobal,
        consoleObject: fakeConsole,
        hubUrl: `ws://127.0.0.1:${port}/__ft_debug_ws`,
        deviceId: `qa_reconn_${round}`,
        metricsIntervalMs: 120,
      });
      const t0 = Date.now();
      while (!client.isConnected() && Date.now() - t0 < 3000) await waitMs(25);
      assert.equal(client.isConnected(), true, `第 ${round + 1} 轮探针应连上 Hub`);
      fakeConsole.error(`[QA_ROUND_${round}] plain string err`);
      await waitMs(80);
      const logs = hub.getLogs(`qa_reconn_${round}`, 10);
      const hit = logs.find((l) => String(l.message || '').includes(`[QA_ROUND_${round}]`));
      assert.ok(hit && hit.stack && hit.stack.length > 10, '字符串形式 console.error 须自动携带调用堆栈');

      client.dispose();
      assert.equal(fakeConsole.log, origLog, 'dispose 后 console.log 须 100% 还原');
      assert.equal(fakeConsole.warn, origWarn, 'dispose 后 console.warn 须 100% 还原');
      assert.equal(fakeConsole.error, origErr, 'dispose 后 console.error 须 100% 还原');
      assert.equal(addedListeners, removedListeners, 'window 事件监听必须 +0/+0 归零');
    }
  } finally {
    hub.dispose();
    await new Promise((r) => srv.close(r));
  }

  // 行预算 / 卫生门禁 / 3 张 1440×810 留档图校验
  const budgets = [
    [path.join(COMMON_ROOT, 'cross-platform-shell/FtBuildDeployService.js'), 320],
    [path.join(COMMON_ROOT, 'cross-platform-shell/WorkspaceClosurePacker.js'), 360],
    [path.join(COMMON_ROOT, 'static-dev-server/FtRemoteDebugHub.js'), 360],
    [path.join(ENGINE_ROOT, 'remote-debugger/FtRemoteDebugClient.js'), 320],
    [path.join(ENGINE_ROOT, 'remote-debugger/FtRemoteDebuggerPanel.js'), 360],
    [path.join(ENGINE_ROOT, 'build-deploy/FtBuildSettingsPanel.js'), 350],
  ];
  for (const [full, cap] of budgets) {
    const src = fs.readFileSync(full, 'utf8');
    assert.ok(src.split(/\r?\n/).length <= cap, `${path.basename(full)} 超出 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${path.basename(full)} 严禁空 catch`);
    assert.equal(/(?:^|[^A-Za-z0-9_])[A-Za-z]:\\/.test(src) || /file:\/\/\/[A-Za-z]:\//.test(src), false, `${path.basename(full)} 严禁盘符`);
    const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(/\.innerHTML\b/.test(noComments), false, `${path.basename(full)} 严禁动态 innerHTML`);
  }
  const verifyDir = path.join(ENGINE_ROOT, 'tmp', 'd146-build-deploy-debugger-verify');
  for (const png of [
    '01_v1140_unity_build_settings_and_qr_report.png',
    '02_v1140_remote_debugger_profiler_console.png',
    '03_v1140_remote_debugger_live_tuning_capture.png',
  ]) {
    const p = path.join(verifyDir, png);
    assert.ok(fs.existsSync(p), `缺少高清留档图: ${png}`);
    const b = fs.readFileSync(p);
    assert.equal(b.readUInt32BE(0), 0x89504e47);
    assert.ok(b.readUInt32BE(16) >= 1440 && b.readUInt32BE(20) >= 810, `${png} 分辨率低于 1440×810`);
  }
});

test('D146-QA-03: 隔离无锁 Chromium 真双页 WebSocket 联调（上线/Profiler/<500ms报错含栈/LiveTuning/非纯黑Capture/403防穿越/护温<=68FPS）', { timeout: 120000 }, async (t) => {
  const chromeBin = findChromeBin();
  if (!chromeBin) { t.skip('未检测到 Chrome/Edge'); return; }

  const devPort = await findFreePort();
  const cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d146-e2e-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let browserProc = null, cdpB = null, cdpA = null;

  try {
    const baseUrl = `http://127.0.0.1:${devPort}`;
    const urlV1140 = `${baseUrl}/examples/v1140-build-and-remote-debugger-demo.html`;
    await waitHttpOk(urlV1140);

    // 路径穿越 403 硬拦截
    assert.equal((await fetch(`${baseUrl}/__ft_build/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: 'web_static', projectRootDirectory: '../../etc' }) })).status, 403);
    assert.equal((await fetch(`${baseUrl}/__ft_build/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: 'web_static', entryHtml: '../../etc/passwd' }) })).status, 403);
    assert.equal((await fetch(`${baseUrl}/__ft_build_preview/%E0%A4%A/index.html`)).status, 403);

    browserProc = spawn(chromeBin, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1280,720', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--disable-frame-rate-limit', '--disable-gpu-vsync', '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: 'ignore' });

    let wsUrlB = null;
    for (let i = 0; i < 60; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const pg = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (pg) { wsUrlB = pg.webSocketDebuggerUrl; break; }
      } catch (e) { void e; }
      await waitMs(120);
    }
    assert.ok(wsUrlB, 'CDP 连接超时');

    cdpB = new MiniCdp(wsUrlB);
    await cdpB.ready;
    await cdpB.send('Runtime.enable'); await cdpB.send('Console.enable'); await cdpB.send('Network.enable'); await cdpB.send('Page.enable');
    await cdpB.send('Page.navigate', { url: urlV1140 });
    assert.equal(await waitUntil(cdpB, `Boolean(window.__FT_V1140_API__?.debuggerPanel)`, 30000), true);
    await waitMs(1200);

    const pace = await cdpB.eval(`({ pacing: window.__FT_V1140_API__.host.getThermalPacing(), fps: window.__FT_V1140_API__.host.loop.getStats().fps })`);
    assert.equal(pace.pacing, 'vsync_60');
    assert.ok(pace.fps <= 68, `v1140 无锁 Chrome 护温 FPS 超限: ${pace.fps}`);

    // 打开独立真机模拟页 Page A
    const wsHostUrl = `ws://127.0.0.1:${devPort}/__ft_debug_ws`;
    const urlA = `${urlV1140}?deviceOnly=1&ftDebugHost=${encodeURIComponent(wsHostUrl)}&ftDebugDevice=qa_phone_e2e`;
    const { targetId } = await cdpB.send('Target.createTarget', { url: urlA });
    await waitMs(300);
    const pgA = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((p) => p.id === targetId && p.webSocketDebuggerUrl);
    assert.ok(pgA, 'Page A 创建失败');
    cdpA = new MiniCdp(pgA.webSocketDebuggerUrl);
    await cdpA.ready;
    await cdpA.send('Runtime.enable'); await cdpA.send('Console.enable'); await cdpA.send('Network.enable'); await cdpA.send('Page.enable');
    assert.equal(await waitUntil(cdpA, `Boolean(window.__FT_V1140_API__?.debugClient?.isConnected?.())`, 20000), true);

    assert.equal(await waitUntil(cdpB, `Array.from(document.querySelectorAll('[data-ft-remote-debugger-panel="1"] select option')).some((o) => o.value === 'qa_phone_e2e')`, 12000), true);
    await cdpB.eval(`window.__FT_V1140_API__.debuggerPanel.selectDevice('qa_phone_e2e');`);
    assert.equal(await waitUntil(cdpB, `window.__FT_V1140_API__.debuggerPanel.profilerView.getSamples().length >= 3`, 12000), true);
    const optText = await cdpB.eval(`Array.from(document.querySelectorAll('[data-ft-remote-debugger-panel="1"] select option')).find((o) => o.value === 'qa_phone_e2e')?.textContent || ''`);
    assert.ok(/FPS/.test(optText) && /\d+x\d+/.test(optText), `设备下拉栏须显示真实 GPU/分辨率/FPS，实际: ${optText}`);

    // Console 报错 <500ms 秒达且含堆栈
    const t0 = Date.now();
    await cdpA.eval(`console.error('[QA_REMOTE_ERR] simulated crash');`);
    let errObj = null, lat = 9999;
    while (Date.now() - t0 < 2000) {
      errObj = await cdpB.eval(`(window.__FT_V1140_API__.debuggerPanel.exportDiagnosticReport().consoleLogs || []).find((l) => String(l.message || '').includes('[QA_REMOTE_ERR] simulated crash')) || null`);
      if (errObj) { lat = Date.now() - t0; break; }
      await waitMs(15);
    }
    assert.ok(errObj, '远端报错未送达 Page B');
    assert.ok(lat < 500, `远端报错延迟 ${lat}ms >= 500ms`);
    assert.ok(errObj.stack && errObj.stack.length > 10, '远端报错必须携带堆栈');

    // Live Tuning 即时同步 Page A 3D 参数
    await cdpB.eval(`window.__FT_V1140_API__.debuggerPanel.sendCommand('config_patch', { key: 'bloomIntensity', value: 2.35 });`);
    assert.equal(await waitUntil(cdpA, `Math.abs((window.__FT_V1140_API__?.targetScene?.liveParams?.bloomIntensity || 0) - 2.35) < 0.01`, 6000), true);

    // Remote Capture 非纯黑真抓帧
    await cdpB.eval(`(() => { window.__FT_V1140_API__.debuggerPanel.switchTab('capture'); window.__FT_V1140_API__.debuggerPanel.sendCommand('request_capture', { quality: 0.8 }); })()`);
    assert.equal(await waitUntil(cdpB, `(() => { const i = document.querySelector('[data-ft-remote-debugger-panel="1"] img[alt="Remote Device Frame Capture"]'); return Boolean(i && i.src.startsWith('data:image/jpeg;base64,') && i.complete && i.naturalWidth > 100); })()`, 10000), true);
    const luma = await cdpB.eval(`(() => { const i = document.querySelector('[data-ft-remote-debugger-panel="1"] img[alt="Remote Device Frame Capture"]'); const c = document.createElement('canvas'); c.width = 96; c.height = 54; const x = c.getContext('2d'); x.drawImage(i, 0, 0, 96, 54); const d = x.getImageData(0, 0, 96, 54).data; let s = 0; for (let k = 0; k < d.length; k += 4) s += 0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2]; return s / (96 * 54); })()`);
    assert.ok(luma > 5, `Remote Capture 图像疑似纯黑 (meanLuma=${luma})`);

    assert.deepEqual(cdpB.consoleErrors, []);
    assert.deepEqual(cdpB.pageErrors, []);
    assert.deepEqual(cdpB.httpErrors, []);
    assert.deepEqual(cdpA.consoleErrors.filter((e) => !e.includes('[QA_REMOTE_ERR]')), []);
    assert.deepEqual(cdpA.pageErrors, []);
    assert.deepEqual(cdpA.httpErrors, []);
  } finally {
    if (cdpA) { try { cdpA.close(); } catch (e) { void e; } }
    if (cdpB) { try { await cdpB.send('Browser.close'); } catch (e) { void e; } cdpB.close(); }
    try { browserProc?.kill(); } catch (e) { void e; }
    try { devProc?.kill(); } catch (e) { void e; }
    await waitMs(350);
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (e) { void e; }
  }
});
