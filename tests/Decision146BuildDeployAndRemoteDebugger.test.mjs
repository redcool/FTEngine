// Decision146BuildDeployAndRemoteDebugger.test.mjs — 决策 #146 Wave 2 两大独立引擎组件回归测试（<=350L）。
// 覆盖：1) build-deploy 模型与三栏面板；2) remote-debugger <18KB 探针与 5 标签真 WebSocket/HTTP 联调；
//       3) Release 0 B 物理剥离 vs Dev Build 仅注探针；4) package.json 独立导出、静态卫生与 v1140 登记。

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { FT_BUILD_PROFILE_CATALOG, createFtBuildProfileModel, createFtBuildSettingsPanel } from '../build-deploy/index.js';
import { attachFtRemoteDebugClient, createFtRemoteDebuggerPanel } from '../remote-debugger/index.js';
import { packageReleaseWebBundle, validateAndNormalizeShellConfig } from '../../FTCommonTools/cross-platform-shell/index.js';
import { auditReleaseBundle, listBundleFiles } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';
import {
  computeWebSocketAcceptKey,
  createWebSocketFrameReceiver,
  encodeWebSocketFrame,
  startStaticDevServer,
  WS_OPCODES,
} from '../../FTCommonTools/static-dev-server/StaticDevServer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const COMMON_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

/** 极简零依赖 DOM 桩（覆盖 createElement / textContent / style / dataset / 事件与 Canvas 2D）。 */
function createMockDocument() {
  function makeNode(tag) {
    const listeners = new Map();
    return {
      tagName: String(tag || 'DIV').toUpperCase(),
      style: { set cssText(v) { this._css = v; }, get cssText() { return this._css || ''; } },
      dataset: {}, children: [], parentNode: null, textContent: '', value: '', checked: false, disabled: false, src: '', width: 640, height: 176,
      get firstChild() { return this.children[0] || null; },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this; this.children.push(child); return child;
      },
      removeChild(child) {
        const i = this.children.indexOf(child);
        if (i >= 0) { this.children.splice(i, 1); child.parentNode = null; }
        return child;
      },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      dispatchEvent(type, ev = {}) { for (const fn of Array.from(listeners.get(type) || [])) fn({ preventDefault() {}, stopPropagation() {}, ...ev }); },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 176 }),
      getContext: (kind) => (kind === '2d'
        ? { clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fillStyle: '', strokeStyle: '', lineWidth: 1 }
        : null),
    };
  }
  return { body: makeNode('body'), createElement: (t) => makeNode(t) };
}

/** 基于 FtWebSocketCodec 的纯 Node RFC 6455 测试客户端类（实现浏览器 WebSocket 子集接口）。 */
class NodeTestWebSocket {
  constructor(url) {
    this.url = url; this.readyState = 0;
    this._listeners = { open: [], message: [], close: [], error: [] };
    const u = new URL(url);
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      hostname: u.hostname, port: Number(u.port), path: `${u.pathname}${u.search}`,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key },
    });
    req.on('upgrade', (res, socket, head) => {
      if (res.headers['sec-websocket-accept'] !== computeWebSocketAcceptKey(key)) { socket.destroy(); return; }
      this._socket = socket; this.readyState = 1;
      const receiver = createWebSocketFrameReceiver({
        onMessage: ({ opcode, data }) => { if (opcode === WS_OPCODES.TEXT) this._emit('message', { data: data.toString('utf8') }); },
        onClose: () => { this.readyState = 3; socket.end(); this._emit('close', {}); },
      });
      if (head?.length) receiver.pushChunk(head);
      socket.on('data', (chunk) => receiver.pushChunk(chunk));
      socket.on('close', () => { this.readyState = 3; this._emit('close', {}); });
      this._emit('open', {});
    });
    req.on('error', (err) => { this.readyState = 3; this._emit('error', { error: err }); });
    req.end();
  }
  addEventListener(type, fn) { this._listeners[type]?.push(fn); }
  _emit(type, ev) { for (const fn of this._listeners[type] || []) fn(ev); }
  send(text) { if (this.readyState === 1 && this._socket) this._socket.write(encodeWebSocketFrame(String(text), { opcode: WS_OPCODES.TEXT, mask: true })); }
  close() { if (this._socket) { this.readyState = 3; this._socket.destroy(); this._socket = null; } }
}

const waitFor = async (pred, timeoutMs = 4500) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`waitFor 超时 (${timeoutMs}ms)`);
};

test('D146-W2-01: FtBuildProfileModel 5 平台切换/场景排序/Dev联动/JSON往返与 FtBuildSettingsPanel 三栏渲染', async () => {
  assert.equal(FT_BUILD_PROFILE_CATALOG.length, 5);
  const model = createFtBuildProfileModel();
  model.selectProfile('android_capacitor');
  assert.equal(model.getState().activeProfileId, 'web_static');
  model.switchActivePlatform();
  assert.equal(model.getState().activeProfileId, 'android_capacitor');
  assert.equal(model.getState().deployTarget.mode, 'adb_device');

  model.addScene('examples/v1000-unified-4track-webgpu-hybrid-demo.html', 'v1000');
  model.moveScene(2, -2);
  assert.equal(model.getState().entryScenePath, 'examples/v1000-unified-4track-webgpu-hybrid-demo.html');

  model.updateBuildOptions({ autoconnectDebugger: true });
  assert.equal(model.getState().buildOptions.developmentBuild, true);
  model.updateBuildOptions({ developmentBuild: false });
  assert.equal(model.getState().buildOptions.autoconnectDebugger, false);

  assert.equal(model.incrementVersion(), '0.16.0.1');
  const restored = createFtBuildProfileModel();
  restored.importJson(model.exportJson());
  assert.equal(restored.getState().playerSettings.version, '0.16.0.1');
  assert.equal(restored.getState().activeProfileId, 'android_capacitor');

  const doc = createMockDocument();
  let openedUrl = '';
  const fakeFetch = async (url) => (String(url).endsWith('/__ft_build/devices')
    ? { ok: true, json: async () => ({ lan: { primaryIp: '192.168.31.88', addresses: ['192.168.31.88'] }, adb: { adbAvailable: true, devices: [{ serial: 'PIXEL8', model: 'Pixel_8', reverseCommand: 'adb -s PIXEL8 reverse tcp:4181 tcp:4181' }] } }) }
    : {
        ok: true,
        json: async () => ({
          ok: true, buildId: 'android_capacitor_test', webBundle: { zeroCopyClosure: { jsonFileCount: 8 } }, lan: { primaryIp: '192.168.31.88' },
          preview: { localUrl: 'http://127.0.0.1:4181/__ft_build_preview/b1/index.html', lanUrl: 'http://192.168.31.88:4181/__ft_build_preview/b1/index.html', qrDataUri: '' },
          sizeReport: {
            totalFiles: 12, totalFormatted: '1.42 MB', budget: { status: 'warning', warnings: ['接近主包预警阈值'] },
            categories: { engineJs: { bytes: 800000, percent: 56, formatted: '781 KB', fileCount: 6 } },
            topFiles: [{ path: '_ft_engine/index.js', formatted: '420 KB', percent: 29.5 }],
          },
        }),
      });

  for (let round = 0; round < 4; round += 1) {
    const panel = createFtBuildSettingsPanel({ doc, container: doc.body, model, fetchImpl: fakeFetch, onOpenPreview: (u) => { openedUrl = u; } });
    const res = await panel.triggerBuild(true);
    assert.equal(res.ok, true);
    assert.match(openedUrl, /192\.168\.31\.88/);
    panel.dispose();
    assert.equal(doc.body.children.length, 0);
  }
  model.dispose();
  restored.dispose();
});

test('D146-W2-02: FtRemoteDebugClient + FtRemoteDebuggerPanel 5 标签真 WebSocket 双向联调、HTTP 降级与 console 100% 还原', async () => {
  const tmpSite = await mkdtemp(path.join(os.tmpdir(), 'ft-d146-hub-'));
  await writeFile(path.join(tmpSite, 'index.html'), '<!doctype html><title>ok</title>', 'utf8');
  const server = await startStaticDevServer({
    rootDirectory: tmpSite, allowedWorkspaceRoot: tmpSite, port: 4972, onReady: () => {},
    remoteDebugOptions: { requireToken: false },
  });
  const wsBase = `ws://127.0.0.1:${server.port}/__ft_debug_ws`;
  const httpBase = `http://127.0.0.1:${server.port}`;

  const fakeConsole = { log: () => {}, warn: () => {}, error: () => {} };
  const origLog = fakeConsole.log, origWarn = fakeConsole.warn, origErr = fakeConsole.error;
  let tunedBloom = 0.85, nodeVisible = true;

  const doc = createMockDocument();
  const panel = createFtRemoteDebuggerPanel({
    doc, container: doc.body, wsUrl: wsBase, apiBaseUrl: httpBase,
    WebSocketImpl: NodeTestWebSocket, fetchImpl: fetch, autoReconnect: false,
  });

  const fakeGlobal = {
    location: { search: `?ftDebugHost=${encodeURIComponent(wsBase)}&ftDebugDevice=pixel_sim_01`, href: `${httpBase}/examples/v1140.html` },
    navigator: { userAgent: 'Pixel8-WebGPU', platform: 'Android' }, console: fakeConsole,
  };
  const probe = attachFtRemoteDebugClient({
    globalObject: fakeGlobal, WebSocketImpl: NodeTestWebSocket, fetchImpl: fetch, appName: 'FT Test Target', metricsIntervalMs: 120, autoReconnect: false,
    getMetrics: (out) => Object.assign(out, { fps: 60, frameMs: 16.6, drawCalls: 14, triangles: 4800, vramMb: 38.5, heapMb: 22.1, perPassMs: { shadow: 0.4, forward: 1.2 } }),
    getHierarchy: () => ({ nodes: [{ id: 'EnergyCore', name: 'EnergyCore', type: 'FtGameObject', depth: 1, visible: nodeVisible }], soaPools: [{ name: 'TransformSoA', count: 8 }] }),
    onHierarchyAction: (action, args) => { if (action === 'set_node_visible') nodeVisible = Boolean(args.visible); return { visible: nodeVisible }; },
    applyConfigPatch: (args) => { if (args.key === 'bloomIntensity') tunedBloom = Number(args.value); return { tunedBloom }; },
    onConsoleCommand: (cmd) => `PONG:${cmd}`,
    captureCanvas: () => ({ imageDataUrl: 'data:image/jpeg;base64,FFD8FFE0', rhi: { backend: 'WebGPU' } }),
  });

  try {
    await waitFor(() => probe.isConnected() && panel.getSelectedDeviceId() === 'pixel_sim_01');
    probe.pushMetricsNow(); probe.pushMetricsNow();
    await waitFor(() => panel.profilerView.getSamples().length >= 2);
    panel.profilerView.selectFrameIndex(0);
    assert.equal(panel.profilerView.getInspectedFrame()?.fps, 60);

    panel.switchTab('console');
    fakeConsole.warn('Thermal throttling guard active');
    fakeConsole.warn('Thermal throttling guard active');
    panel.sendCommand('console_exec', { command: 'stats' });

    panel.switchTab('hierarchy');
    panel.sendCommand('request_hierarchy', {});
    panel.sendCommand('set_node_visible', { nodeId: 'EnergyCore', visible: false });
    await waitFor(() => nodeVisible === false);

    panel.switchTab('tuning');
    panel.sendCommand('config_patch', { key: 'bloomIntensity', value: 1.65 });
    await waitFor(() => Math.abs(tunedBloom - 1.65) < 1e-6);

    panel.switchTab('capture');
    panel.sendCommand('request_capture', { quality: 0.8 });
    await waitFor(() => {
      const diag = panel.exportDiagnosticReport();
      return diag.latestCaptureMeta?.hasImage === true && diag.latestHierarchy?.nodes?.[0]?.visible === false && diag.consoleLogs.some((l) => l.message.includes('PONG:stats'));
    });

    const httpProbe = attachFtRemoteDebugClient({
      globalObject: { location: { search: '' } }, httpFallbackUrl: `${httpBase}/__ft_debug`, deviceId: 'http_fallback_dev',
      WebSocketImpl: null, fetchImpl: fetch, interceptConsole: false, autoReconnect: false,
    });
    assert.equal(httpProbe.getTransport(), 'http');
    await waitFor(async () => ((await (await fetch(`${httpBase}/__ft_debug/devices`)).json()).devices || []).some((x) => x.deviceId === 'http_fallback_dev'));
    httpProbe.dispose();
  } finally {
    probe.dispose(); panel.dispose();
    await server.close();
    await rm(tmpSite, { recursive: true, force: true });
  }

  assert.equal(fakeConsole.log, origLog);
  assert.equal(fakeConsole.warn, origWarn);
  assert.equal(fakeConsole.error, origErr);
  assert.equal(fakeGlobal.__FT_REMOTE_DEBUG_CLIENT__, undefined);
  assert.equal(doc.body.children.length, 0);
});

test('D146-W2-03: 真实 FTEngine 打包校验 — Release 严格 0 B 剥离 build-deploy/remote-debugger vs Dev Build 仅注 <18KB 探针', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ft-d146-w2-'));
  try {
    const projDir = path.join(tmpRoot, 'proj');
    await mkdir(path.join(projDir, 'src'), { recursive: true });
    await writeFile(path.join(projDir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module" src="./src/main.js"></script></body></html>', 'utf8');
    await writeFile(path.join(projDir, 'src', 'main.js'), "import { createFtConfigRegistry } from '@ft/engine/foundation/config-system/FtConfigRegistry.js';\nconsole.log(typeof createFtConfigRegistry);\n", 'utf8');

    const relOut = path.join(tmpRoot, 'out-release');
    const relCfg = validateAndNormalizeShellConfig({ projectId: 'D146Rel', entryHtml: 'index.html', runtimeEntries: ['index.html', 'src'], developmentBuild: false }).config;
    const relRes = await packageReleaseWebBundle({ projectRootDirectory: projDir, shellConfig: relCfg, outputDirectory: relOut, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: COMMON_ROOT });
    assert.equal(relRes.zeroCopyClosure.jsonFileCount, 6, 'ESM JSON 静态闭包须打入全部 6 份默认配置 JSON');
    const relAudit = auditReleaseBundle({ bundleDirectory: relOut });
    assert.equal(relAudit.passed, true, JSON.stringify(relAudit.issues));
    const relFiles = listBundleFiles(relOut);
    assert.equal(relFiles.some((f) => /(^|\/)(build-deploy|remote-debugger|editor)(\/|$)/i.test(f)), false);

    const devOut = path.join(tmpRoot, 'out-dev');
    const devCfg = validateAndNormalizeShellConfig({
      projectId: 'D146Dev', entryHtml: 'index.html', runtimeEntries: ['index.html', 'src'], developmentBuild: true,
      remoteDebugConfig: { enabled: true, hostUrl: 'ws://127.0.0.1:4181/__ft_debug_ws', token: 'tok', autoconnect: true },
    }).config;
    await packageReleaseWebBundle({ projectRootDirectory: projDir, shellConfig: devCfg, outputDirectory: devOut, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: COMMON_ROOT });
    const devFiles = listBundleFiles(devOut);
    assert.equal(devFiles.includes('_ft_engine/remote-debugger/FtRemoteDebugClient.js'), true);
    assert.equal(devFiles.some((f) => /FtBuildSettingsPanel|FtRemoteDebuggerPanel|build-deploy|\/editor\//i.test(f)), false);
    assert.match(readFileSync(path.join(devOut, 'index.html'), 'utf8'), /__FT_DEV_BUILD_CONFIG__/);
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

test('D146-W2-04: 独立导出契约、探针体积/行数红线、0 innerHTML/0 盘符/0 空 catch 与 v1140 目录登记校验', () => {
  const pkg = JSON.parse(readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./build-deploy'], './build-deploy/index.js');
  assert.equal(pkg.exports['./remote-debugger'], './remote-debugger/index.js');
  const rootIndex = readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.equal(/build-deploy|remote-debugger/.test(rootIndex), false);

  const clientBytes = Buffer.byteLength(readFileSync(path.join(ENGINE_ROOT, 'remote-debugger/FtRemoteDebugClient.js'), 'utf8'), 'utf8');
  assert.ok(clientBytes < 18 * 1024, `FtRemoteDebugClient.js 须 <18KB，当前 ${clientBytes}B`);

  const budgets = [
    ['build-deploy/FtBuildProfileModel.js', 260],
    ['build-deploy/FtBuildReportView.js', 350],
    ['build-deploy/FtBuildSettingsPanel.js', 350],
    ['build-deploy/index.js', 60],
    ['remote-debugger/FtRemoteDebugClient.js', 320],
    ['remote-debugger/FtProfilerChartView.js', 360],
    ['remote-debugger/FtRemoteDebuggerTabs.js', 360],
    ['remote-debugger/FtRemoteDebuggerPanel.js', 360],
    ['remote-debugger/index.js', 60],
    ['examples/build-debug-workbench/V1140SceneAndProbe.js', 360],
    ['examples/v1140-build-and-remote-debugger-demo.html', 360],
    ['docs/design/DESIGN-ENG-BUILD-DEPLOY-DEBUGGER-001.md', 180],
  ];
  for (const [rel, maxLines] of budgets) {
    const full = path.join(ENGINE_ROOT, rel);
    assert.equal(existsSync(full), true, `缺少交付文件 ${rel}`);
    const text = readFileSync(full, 'utf8');
    const lineCount = text.split(/\r?\n/).length;
    assert.ok(lineCount <= maxLines, `${rel} 行数 ${lineCount} 超过上限 ${maxLines}`);
    assert.equal(/\b[A-Za-z]:[\\/]|file:\/\/\/[A-Za-z]:/i.test(text.replace(/https?:\/\/|wss?:\/\//gi, '')), false, `${rel} 含硬编码盘符`);
    if (!rel.endsWith('.md')) {
      assert.equal(/\.innerHTML\b/.test(text), false, `${rel} 严禁使用 .innerHTML`);
      assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(text), false, `${rel} 严禁空 catch`);
    }
  }
  assert.match(readFileSync(path.join(ENGINE_ROOT, 'examples/showcase-catalog.js'), 'utf8'), /v1140-build-and-remote-debugger-demo\.html/);
  assert.match(readFileSync(path.join(ENGINE_ROOT, 'examples/index.html'), 'utf8'), /v1140-build-and-remote-debugger-demo\.html/);
});
