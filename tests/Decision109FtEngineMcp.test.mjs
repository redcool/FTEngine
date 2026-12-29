// Decision109FtEngineMcp.test.mjs — 决策 #109（FTEngine v0.7.1.0）FTEngine MCP Server & Live Runtime Bridge 专项单测 + 真实隔离 Chromium E2E 闭环。
// 严守：绝不触碰或关闭人类 Chrome！仅使用独立隔离 --user-data-dir 临时无头进程并严格回收自身子进程。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { createFtEngineMcpBridgeHub } from '../mcp/FtEngineMcpBridgeHub.js';
import { createFtEngineMcpServer } from '../mcp/FtEngineMcpServer.js';
import { FTENGINE_MCP_TOOLS, normalizeMcpToolName } from '../mcp/FtEngineMcpToolsSpec.js';
import { createFtEngineMcpBridge } from '../editor/FtEngineMcpBridge.js';
import { createEditorCommandStack } from '../editor/EditorCommandStack.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function findFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

function findIsolatedBrowserExe() {
  for (const p of [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ]) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch (err) {
      if (Date.now() - start >= timeoutMs) throw err;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`HTTP timeout: ${url}`);
}

test('TC-MCP-01: 纯 Node MCP stdio JSON-RPC 2.0 协议、15工具清单、前缀兼容、参数校验与双帧格式', async () => {
  const hub = createFtEngineMcpBridgeHub({ port: 0 });
  await hub.start();
  try {
    const input = new PassThrough();
    const output = new PassThrough();
    const responses = [];
    let outBuf = '';
    output.on('data', (chunk) => {
      outBuf += chunk.toString('utf8');
      const lines = outBuf.split('\n');
      outBuf = lines.pop() || '';
      for (const line of lines) {
        if (line.trim()) responses.push(JSON.parse(line));
      }
    });

    const server = createFtEngineMcpServer({ bridgeHub: hub, input, output, engineVersion: '0.7.1.0' });
    server.attachStdio();

    // 1) initialize + notifications/initialized + ping + tools/list
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'ftengine.health', arguments: {} } })}\n`);
    // 2) 非法参数与未知工具必须显式报错（绝不静默吞错）
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'ftengine.object.transform', arguments: { name: 'Box' } } })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'ftengine.nonexistent', arguments: {} } })}\n`);

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(responses.length, 6, '通知不回包，其余 6 条请求必须精确回 6 包');
    assert.equal(responses[0].result.serverInfo.name, 'ftengine-mcp');
    assert.deepEqual(responses[1].result, {});
    assert.equal(responses[2].result.tools.length, FTENGINE_MCP_TOOLS.length);
    assert.ok(responses[2].result.tools.length >= 15 && responses[2].result.tools.length <= 24);

    const healthPayload = JSON.parse(responses[3].result.content[0].text);
    assert.equal(healthPayload.ok, true);
    assert.equal(healthPayload.connected, false);

    assert.equal(responses[4].result.isError, true, '缺失变换参数必须拒绝');
    assert.equal(responses[5].result.isError, true, '未知工具必须拒绝');

    // 前缀归一化兼容 SimpleMcpServer toolsPrefix
    assert.equal(normalizeMcpToolName('health'), 'ftengine.health');
    assert.equal(normalizeMcpToolName('ftengine.ftengine.scene.tree'), 'ftengine.scene.tree');

    server.detachStdio();
  } finally {
    await hub.close();
  }
});

test('TC-MCP-02: FtEngineMcpBridge 本地执行 9分类树、可撤销 Transform/显隐、命令白名单与 4轮 +0/+0', () => {
  const vec3 = (x = 0, y = 0, z = 0) => ({ x, y, z, set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; } });
  const box = {
    uuid: 'u-b01', name: 'B01_Watchtower', type: 'Mesh', isMesh: true, visible: true,
    position: vec3(1, 2, 3), rotation: vec3(0, 0, 0), scale: vec3(1, 1, 1), userData: { isBuilding: true }, children: [],
  };
  const scene = {
    name: 'UnitScene', children: [box],
    traverse(fn) { fn(this); fn(box); },
  };
  const commandStack = createEditorCommandStack();
  let paused = false;
  const fakeWorkspace = {
    commandStack,
    isPaused: () => paused,
    pause: () => { paused = true; },
    play: () => { paused = false; },
    undo: () => commandStack.undo(),
    redo: () => commandStack.redo(),
  };

  for (let round = 0; round < 4; round += 1) {
    const fakeWin = { console: { warn() {}, error() {} } };
    const origWarn = fakeWin.console.warn;
    const bridge = createFtEngineMcpBridge({
      scene,
      unityWorkspace: fakeWorkspace,
      autoConnect: false,
      windowObj: fakeWin,
    });

    const tree = bridge.executeLocal('ftengine.scene.tree', { category: 'buildings_terrain' });
    assert.equal(tree.totalNodes, 1);
    assert.equal(tree.categories[0].nodes[0].name, 'B01_Watchtower');

    const tr = bridge.executeLocal('ftengine.object.transform', { name: 'B01_Watchtower', position: [10, 5, -4] });
    assert.equal(tr.recordedUndo, true);
    assert.deepEqual([box.position.x, box.position.y, box.position.z], [10, 5, -4]);

    const undoRes = bridge.executeLocal('ftengine.playmode.toggle', { action: 'undo' });
    assert.equal(undoRes.applied, true);
    assert.deepEqual([box.position.x, box.position.y, box.position.z], [1, 2, 3]);

    const vis = bridge.executeLocal('ftengine.object.set_visibility', { name: 'B01_Watchtower', visible: false });
    assert.equal(vis.visible, false);
    assert.equal(box.visible, false);
    bridge.executeLocal('ftengine.playmode.toggle', { action: 'undo' });
    assert.equal(box.visible, true);

    assert.throws(
      () => bridge.executeLocal('ftengine.console.exec', { command: 'window.location = "bad"' }),
      /COMMAND_NOT_ALLOWLISTED/,
      '非白名单命令必须被拦截'
    );

    bridge.dispose();
    assert.equal(fakeWin.console.warn, origWarn, `第 ${round + 1} 轮 dispose 必须还原 console.warn`);
    assert.equal('__ftMcpBridge' in fakeWin, false);
  }

  // Release 态返回纯空壳
  const rel = createFtEngineMcpBridge({ isRelease: true });
  assert.equal(rel.enabled, false);
});

test('TC-MCP-03: 隔离 Chromium + 真实 FTEngine/mcp/cli.mjs stdio 子进程全链路 E2E 闭环（含 PNG 落盘与撤销）', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '本机必须具备可用于隔离无头验证的 Edge/Chromium');

  const devPort = await findFreePort();
  const bridgePort = await findFreePort();
  const verifyDir = path.join(ENGINE_ROOT, 'tmp', 'v0710-verify');
  fs.mkdirSync(verifyDir, { recursive: true });
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-v0710-mcp-e2e-'));

  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], {
    cwd: ENGINE_ROOT,
    stdio: 'ignore',
  });
  const mcpProc = spawn(
    process.execPath,
    [path.join(ENGINE_ROOT, 'mcp', 'cli.mjs'), '--port', String(bridgePort), '--screenshot-dir', verifyDir],
    { cwd: ENGINE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }
  );

  let browserProc = null;
  let seqId = 1;
  const pendingRpc = new Map();
  let stdoutAcc = '';

  mcpProc.stdout.on('data', (chunk) => {
    stdoutAcc += chunk.toString('utf8');
    const lines = stdoutAcc.split('\n');
    stdoutAcc = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id && pendingRpc.has(msg.id)) {
        const { resolve, reject } = pendingRpc.get(msg.id);
        pendingRpc.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    }
  });

  function sendRpc(method, params = {}) {
    const id = seqId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        reject(new Error(`RPC timeout: ${method}`));
      }, 20000);
      pendingRpc.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      mcpProc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async function callTool(name, args = {}) {
    const res = await sendRpc('tools/call', { name, arguments: args });
    const parsed = JSON.parse(res.content[0].text);
    assert.equal(res.isError, false, `Tool ${name} failed: ${res.content[0].text}`);
    return parsed;
  }

  try {
    await waitForHttp(`http://127.0.0.1:${devPort}/examples/v0710-ftengine-mcp-demo.html`);
    await waitForHttp(`http://127.0.0.1:${bridgePort}/bridge/health`);

    const initRes = await sendRpc('initialize', { protocolVersion: '2024-11-05' });
    assert.equal(initRes.serverInfo.name, 'ftengine-mcp');
    const listRes = await sendRpc('tools/list');
    assert.equal(listRes.tools.length, FTENGINE_MCP_TOOLS.length);

    const demoUrl = `http://127.0.0.1:${devPort}/examples/v0710-ftengine-mcp-demo.html?ftmcp=1&ftmcpPort=${bridgePort}`;
    browserProc = spawn(
      browserExe,
      [
        '--headless=new',
        `--user-data-dir=${profileDir}`,
        '--window-size=1280,720',
        '--enable-webgl',
        '--ignore-gpu-blocklist',
        '--disable-gpu-sandbox',
        '--no-first-run',
        '--no-default-browser-check',
        demoUrl,
      ],
      { stdio: 'ignore' }
    );

    // 等待浏览器会话连入 MCP Bridge Hub
    let health = null;
    for (let i = 0; i < 60; i += 1) {
      health = await callTool('ftengine.health', {});
      if (health.connected) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(health?.connected, true, '隔离 Chromium 必须成功连入 FTEngine MCP Bridge');
    assert.equal(health.live.sceneName, 'SteelboneOutpost_MCP');

    // 依次真调：scene.tree -> object.inspect -> camera.set_pose -> lighting.set_env -> object.transform -> perf.snapshot -> screenshot -> undo -> screenshot
    const tree = await callTool('ftengine.scene.tree', { limit: 50 });
    assert.ok(tree.totalNodes >= 5);

    const beforeInspect = await callTool('ftengine.object.inspect', { name: 'B01_Watchtower' });
    assert.deepEqual(beforeInspect.position, [0, 4.3, 0]);

    const camRes = await callTool('ftengine.camera.set_pose', { position: [12, 8.5, 18], target: [0, 3.8, 0], fov: 50 });
    assert.equal(camRes.fov, 50);

    const lightRes = await callTool('ftengine.lighting.set_env', { sunIntensity: 3.1, sunAzimuthDeg: 35, sunElevationDeg: 52, exposure: 1.12 });
    assert.ok(Math.abs(lightRes.sun.intensity - 3.1) < 0.01);

    const trRes = await callTool('ftengine.object.transform', {
      name: 'B01_Watchtower',
      position: [4.5, 4.3, -2.5],
      rotationDeg: [0, 35, 0],
    });
    assert.equal(trRes.recordedUndo, true);
    assert.deepEqual(trRes.after.position, [4.5, 4.3, -2.5]);

    const perf = await callTool('ftengine.perf.snapshot', {});
    assert.ok(perf.drawCalls > 0 && perf.triangles > 0, 'perf.snapshot 必须采到真实渲染 DrawCalls/Triangles');

    const shot1 = await callTool('ftengine.screenshot.capture', { filename: '01-v0710-mcp-live-transformed.png' });
    assert.equal(fs.existsSync(shot1.filePath), true, 'MCP 截图 PNG 必须原子落盘');
    assert.ok(shot1.bytes > 10000, `PNG 字节数过小 (${shot1.bytes}B)，疑似黑屏或无效`);
    const pngHead = fs.readFileSync(shot1.filePath).subarray(0, 4);
    assert.deepEqual(Array.from(pngHead), [0x89, 0x50, 0x4e, 0x47]);

    // 撤销变换，确认 B01_Watchtower 精确回归 [0, 4.3, 0]
    const undoRes = await callTool('ftengine.playmode.toggle', { action: 'undo' });
    assert.equal(undoRes.applied, true);
    const afterUndoInspect = await callTool('ftengine.object.inspect', { name: 'B01_Watchtower' });
    assert.deepEqual(afterUndoInspect.position, [0, 4.3, 0]);

    const shot2 = await callTool('ftengine.screenshot.capture', { filename: '02-v0710-mcp-after-undo.png' });
    assert.equal(fs.existsSync(shot2.filePath), true);
    assert.ok(shot2.bytes > 10000);
  } finally {
    if (browserProc) { try { browserProc.kill(); } catch (err) { assert.ok(err !== undefined); } }
    try { mcpProc.kill(); } catch (err) { assert.ok(err !== undefined); }
    try { devProc.kill(); } catch (err) { assert.ok(err !== undefined); }
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (err) { assert.ok(err !== undefined); }
  }
});

test('TC-MCP-04: v0.7.1.0 版本对齐 + 全新/改动模块 <=420L / 0 空 catch + 跨仓 ReleaseBundleAuditor 0 B 物理剥离', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[7-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['mcp/FtEngineMcpToolsSpec.js', 300],
    ['mcp/FtEngineMcpBridgeHub.js', 380],
    ['mcp/FtEngineMcpServer.js', 260],
    ['mcp/cli.mjs', 110],
    ['editor/FtEngineMcpSceneAndObjectHandlers.js', 280],
    ['editor/FtEngineMcpHandlers.js', 250],
    ['editor/FtEngineMcpBridge.js', 220],
    ['editor/mountFtDevToolsDefault.js', 340],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch`);
  }

  // 跨仓只读验证 WebBundlePackager + ReleaseBundleAuditor 实证 editor/FtEngineMcpBridge.js 严格 0 B 物理剥离
  const packagerPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'cross-platform-shell', 'WebBundlePackager.js');
  const auditorPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'qa-automation-toolkit', 'ReleaseBundleAuditor.js');
  const { packageReleaseWebBundle } = await import(`file:///${packagerPath.replace(/\\/g, '/')}`);
  const { auditReleaseBundle } = await import(`file:///${auditorPath.replace(/\\/g, '/')}`);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-v071-mcp-strip-'));
  try {
    const src = path.join(tmpRoot, 'game');
    const out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('release-clean');\n");
    for (const f of ['FtEngineMcpBridge.js', 'FtEngineMcpHandlers.js', 'FtEngineMcpSceneAndObjectHandlers.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(src, 'FTEngine', 'editor', f));
    }

    await packageReleaseWebBundle({
      projectRootDirectory: src,
      outputDirectory: out,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: path.join(WORKSPACE_ROOT, 'FTCommonTools'),
      shellConfig: {
        projectId: 'v0710-mcp-strip-check',
        productName: 'FTEngine v0.7.1.0',
        appIdentifier: 'com.feitu.v0710',
        version: '0.7.1.0',
        semverVersion: '0.7.1',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, '--release 必须物理剥离整个 editor/ 目录');
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'mcp')), false, '--release 绝不打包 mcp/');

    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 未通过: ${JSON.stringify(audit.violations || audit.errors)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
