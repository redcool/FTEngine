// Decision129AutoUiAndAgentMcpE2E.test.mjs — 决策 #129 Wave 3 (T-20261228-004) L4 零硬编码自动 UI + 5 项 GOM MCP 工具 + --release 0 B 剥离 + 隔离无头 Chromium 双实拍 E2E 门禁。
// 严守：绝不触碰或关闭人类 Chrome！仅启动独立隔离 --user-data-dir 无头子进程并在 finally 优雅 Browser.close 回收。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  FT_FIELD_TYPES,
  FT_TRANSACTION_OPS,
  FtScriptBehavior,
  createFtSceneGraphWorld,
  defineComponentSchema,
  createFtComponentRegistry,
  createFtPrefabLibrary,
  createFtSceneTransactionBus,
} from '../foundation/scene-graph/index.js';
import { createFtHierarchyTreePanel } from '../editor/FtHierarchyTreePanel.js';
import { createFtSchemaInspectorPanel } from '../editor/FtSchemaInspectorPanel.js';
import { createFtEngineMcpBridgeHub } from '../mcp/FtEngineMcpBridgeHub.js';
import { createFtEngineMcpServer } from '../mcp/FtEngineMcpServer.js';
import { FTENGINE_MCP_TOOLS, normalizeMcpToolName } from '../mcp/FtEngineMcpToolsSpec.js';
import { FT_GOM_MCP_TOOL_NAMES, createFtSceneAgentToolExecutor } from '../mcp/FtSceneAgentTools.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'v1100-verify');

function createMockEl(tag) {
  return {
    tagName: String(tag || 'DIV').toUpperCase(),
    className: '', id: '', value: '', title: '', type: '', disabled: false, checked: false, selected: false,
    dataset: {}, style: { cssText: '' }, children: [], listeners: new Map(),
    _text: '', _html: '',
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v ?? ''); },
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v ?? ''); if (this._html === '') this.children = []; },
    appendChild(c) { this.children.push(c); return c; },
    append(...ns) { for (const n of ns) this.children.push(n); },
    replaceChildren(...ns) { this.children = [...ns]; },
    remove() {},
    addEventListener(ev, fn) { if (!this.listeners.has(ev)) this.listeners.set(ev, []); this.listeners.get(ev).push(fn); },
    trigger(ev, payload = {}) { for (const fn of (this.listeners.get(ev) || [])) fn(payload); },
  };
}

function walkNodes(node, out = []) {
  if (!node) return out;
  out.push(node);
  for (const ch of (node.children || [])) walkNodes(ch, out);
  return out;
}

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
  ]) if (fs.existsSync(p)) return p;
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

class MiniCdp {
  constructor(wsUrl) {
    this.id = 1; this.pending = new Map(); this.consoleErrors = []; this.pageErrors = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((r, j) => { this.ws.addEventListener('open', r); this.ws.addEventListener('error', j); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const { r, j } = this.pending.get(m.id); this.pending.delete(m.id);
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
    return new Promise((r, j) => { this.pending.set(id, { r, j }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expr) {
    const res = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (res?.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res?.result?.value;
  }
  close() { try { this.ws.close(); } catch (err) { console.debug?.('[v1100-cdp] close:', err?.message || err); } }
}

test('D129W3-01: FtHierarchyTreePanel + FtSchemaInspectorPanel 零硬编码自动 UI、XSS 安全、Prefab 覆写蓝条、Edit/Play 回滚与 Ctrl+Z 撤销 AI 事务', () => {
  const prevDoc = globalThis.document;
  const mockHostL = createMockEl('div');
  const mockHostR = createMockEl('div');
  const keyListeners = new Map();
  const mockWin = {
    addEventListener(ev, fn) { keyListeners.set(ev, fn); },
    removeEventListener(ev) { keyListeners.delete(ev); },
  };
  globalThis.document = {
    head: createMockEl('head'),
    body: createMockEl('body'),
    createElement: (t) => createMockEl(t),
    getElementById: () => null,
  };
  try {
    const world = createFtSceneGraphWorld({ worldName: 'AutoUiWorld', isEditMode: true });
    const registry = createFtComponentRegistry();
    const prefabLib = createFtPrefabLibrary({ registry });
    prefabLib.registerPrefab({
      prefabId: 'pf_box',
      root: { localId: 'r', name: 'Crate', components: [{ type: 'FtMeshRenderer', props: { roughness: 0.6, color: '#aa7744' } }] },
    });
    const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary: prefabLib });

    const insp = createFtSchemaInspectorPanel({ container: mockHostR, world, registry, prefabLibrary: prefabLib, bus, windowObject: mockWin });
    const hier = createFtHierarchyTreePanel({ container: mockHostL, world, bus, prefabLibrary: prefabLib, onSelect: (go) => insp.setSelection(go) });

    // AI Agent 创建带 XSS 尖括号载荷名称的 Prefab 实例并覆写字段，验证 UI 秒同步且 0 注入 <img>
    const xssName = '<img src=x onerror=alert(1)>';
    const instRes = bus.execute({
      op: FT_TRANSACTION_OPS.INSTANTIATE_PREFAB,
      prefabId: 'pf_box',
      name: xssName,
      overrides: { 'FtMeshRenderer.roughness': 0.12 },
    }, { source: 'agent' });
    assert.equal(instRes.ok, true);
    const goId = instRes.result.rootId;
    hier.selectObject(goId);

    const allNodes = [...walkNodes(mockHostL), ...walkNodes(mockHostR)];
    assert.equal(allNodes.some((n) => n.tagName === 'IMG'), false, '绝不可由恶意物体名注入 IMG 标签');
    assert.equal(allNodes.some((n) => n.textContent.includes(xssName)), true, '名称应作为纯文本安全呈现');
    assert.equal(allNodes.some((n) => n.className.includes('ft-gom-overridden')), true, '覆写字段必须带蓝条高亮类 ft-gom-overridden');

    // Edit/Play 回滚验证：Play 中改属性，退回 Edit 自动回滚
    insp.setPlayMode(true);
    world.findById(goId).getComponent('FtMeshRenderer').setProp('roughness', 0.99);
    insp.setPlayMode(false);
    assert.equal(world.findById(goId).getComponent('FtMeshRenderer').props.roughness, 0.12, '退出 Play 必须回滚到 Edit 快照');

    // 模拟人类按 Ctrl+Z 撤销 AI Agent 刚创建的 Prefab 实例
    keyListeners.get('keydown')?.({ ctrlKey: true, key: 'z', target: { tagName: 'BODY' }, preventDefault() {} });
    assert.equal(world.findById(goId), null, 'Ctrl+Z 必须撤销 AI Agent 事务');
    keyListeners.get('keydown')?.({ ctrlKey: true, key: 'y', target: { tagName: 'BODY' }, preventDefault() {} });
    assert.ok(world.findById(goId), 'Ctrl+Y 必须精确重做');

    hier.dispose();
    insp.dispose();
    world.dispose();
  } finally {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  }
});

test('D129W3-02: FtEngineMcpServer 暴露 20 工具（15 原有 + 5 GOM）并端到端执行全部 5 项 ftengine.gom.* 事务工具', async () => {
  const world = createFtSceneGraphWorld({ worldName: 'McpGomWorld' });
  const registry = createFtComponentRegistry();
  const spinSchema = defineComponentSchema({
    type: 'DemoSpin',
    fields: { speed: { type: FT_FIELD_TYPES.NUMBER, default: 10 }, angle: { type: FT_FIELD_TYPES.NUMBER, default: 0 } },
  });
  class SpinA extends FtScriptBehavior {
    static componentType = 'DemoSpin'; static schema = spinSchema;
    update(dt) { this.props.angle += this.props.speed * dt; }
  }
  class SpinB extends FtScriptBehavior {
    static componentType = 'DemoSpin'; static schema = spinSchema;
    update(dt) { this.props.angle += this.props.speed * dt * 5; }
  }
  registry.register(SpinA);
  const prefabLib = createFtPrefabLibrary({ registry });
  prefabLib.registerPrefab({
    prefabId: 'turret_pf',
    root: { localId: 'r', name: 'Turret', components: [{ type: 'DemoSpin', props: { speed: 4, angle: 12 } }] },
  });
  const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary: prefabLib });
  const gomExecutor = createFtSceneAgentToolExecutor({ world, registry, prefabLibrary: prefabLib, bus, scriptVariants: { SpinA, SpinB } });

  const hub = createFtEngineMcpBridgeHub({ port: 0 });
  await hub.start();
  try {
    const server = createFtEngineMcpServer({ bridgeHub: hub, gomExecutor, engineVersion: '1.1.0.0' });
    const listResp = await server.handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(listResp.result.tools.length, FTENGINE_MCP_TOOLS.length);
    assert.equal(listResp.result.tools.length, 20, '应完整暴露 15 项既有工具 + 5 项 GOM 工具 = 20 项');
    assert.equal(normalizeMcpToolName('gom.transact'), FT_GOM_MCP_TOOL_NAMES.GOM_TRANSACT);

    const call = async (name, args) => {
      const resp = await server.handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });
      return { isError: resp.result.isError, body: JSON.parse(resp.result.content[0].text) };
    };

    const sch = await call(FT_GOM_MCP_TOOL_NAMES.GOM_SCHEMA_LIST, {});
    assert.equal(sch.isError, false);
    assert.ok(sch.body.schemas.some((s) => s.type === 'DemoSpin'));
    assert.deepEqual(sch.body.scriptVariants, ['SpinA', 'SpinB']);

    const ins = await call(FT_GOM_MCP_TOOL_NAMES.GOM_PREFAB_INSTANTIATE, { prefabId: 'turret_pf', name: 'AgentTurret' });
    assert.equal(ins.isError, false);
    const id = ins.body.result.rootId;

    const tx = await call(FT_GOM_MCP_TOOL_NAMES.GOM_TRANSACT, {
      command: { op: FT_TRANSACTION_OPS.SET_PROPERTY, id, componentType: 'DemoSpin', field: 'speed', value: 10 },
    });
    assert.equal(tx.isError, false);

    const swap = await call(FT_GOM_MCP_TOOL_NAMES.GOM_SCRIPT_HOTSWAP, { componentType: 'DemoSpin', variantId: 'SpinB' });
    assert.equal(swap.isError, false);
    assert.equal(swap.body.swappedCount, 1);
    world.stepUpdate(1.0);
    assert.equal(world.findById(id).getComponent('DemoSpin').props.angle, 62, '热替换保留原 angle=12 并按 SpinB 5倍速推进 +50');

    const snap = await call(FT_GOM_MCP_TOOL_NAMES.GOM_SNAPSHOT, { maxObjects: 10 });
    assert.equal(snap.isError, false);
    assert.equal(snap.body.snapshot.objectCount, 1);

    const bad = await call(FT_GOM_MCP_TOOL_NAMES.GOM_TRANSACT, { action: 'execute' });
    assert.equal(bad.isError, true, '缺少 command 必须拒绝');
  } finally {
    await hub.close();
    world.dispose();
  }
});

test('D129W3-03: 跨仓 ReleaseBundleAuditor 实证 editor/FtHierarchyTreePanel + FtSchemaInspectorPanel 与 mcp/FtSceneAgentTools --release 0 B 物理剥离', async () => {
  const packagerPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'cross-platform-shell', 'WebBundlePackager.js');
  const auditorPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'qa-automation-toolkit', 'ReleaseBundleAuditor.js');
  const { packageReleaseWebBundle } = await import(`file:///${packagerPath.replace(/\\/g, '/')}`);
  const { auditReleaseBundle } = await import(`file:///${auditorPath.replace(/\\/g, '/')}`);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d129-w3-strip-'));
  try {
    const src = path.join(tmpRoot, 'game');
    const out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d129-release');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtHierarchyTreePanel.js'), path.join(src, 'FTEngine', 'editor', 'FtHierarchyTreePanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtSchemaInspectorPanel.js'), path.join(src, 'FTEngine', 'editor', 'FtSchemaInspectorPanel.js'));

    await packageReleaseWebBundle({
      projectRootDirectory: src,
      outputDirectory: out,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: path.join(WORKSPACE_ROOT, 'FTCommonTools'),
      shellConfig: {
        projectId: 'd129-gom-strip-check',
        productName: 'FTEngine v1.1.0',
        appIdentifier: 'com.feitu.d129',
        version: '1.1.0.0',
        semverVersion: '1.1.0',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'mcp')), false);
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 未通过: ${JSON.stringify(audit.violations || audit.errors)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('D129W3-04: Wave 3 静态卫生门禁（<=420L / 0 空 catch / 0 盘符 / 0 动态 innerHTML / 运行期零反向导入 editor&mcp）', () => {
  const files = [
    'editor/FtHierarchyTreePanel.js',
    'editor/FtSchemaInspectorPanel.js',
    'mcp/FtSceneAgentTools.js',
    'mcp/FtEngineMcpToolsSpec.js',
    'mcp/FtEngineMcpServer.js',
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
  const driveRe = /(?:^|[\s"'`(,=])[A-Za-z]:[/\\]/;
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= 420, `${rel} 行数 ${lines}L 超出 <=420L 上限`);
    assert.equal((src.match(emptyCatchRe) || []).length, 0, `${rel} 存在空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 存在 Windows 盘符`);
  }
  for (const uiRel of ['editor/FtHierarchyTreePanel.js', 'editor/FtSchemaInspectorPanel.js']) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, uiRel), 'utf8');
    assert.doesNotMatch(src, /\.innerHTML\b/, `${uiRel} 严禁使用任何 innerHTML（须 100% 走 DOM API + textContent）`);
  }
  const rootIdx = fs.readFileSync(path.join(ENGINE_ROOT, 'index.js'), 'utf8');
  assert.doesNotMatch(rootIdx, /from\s+['"]\.\/(?:editor|mcp)\//, 'FTEngine/index.js 严禁反向导入 editor/ 或 mcp/');
});

test('D129W3-05: 隔离无头 Chromium 真拍 v1100 双向共编 Demo 双高清图（0 报错 + 实时双向联动 + 撤销验证）', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行真实无头实拍验证');
  fs.mkdirSync(VERIFY_DIR, { recursive: true });

  const devPort = await findFreePort();
  const cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-v1100-e2e-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], {
    cwd: ENGINE_ROOT, stdio: 'ignore',
  });
  let browserProc = null;
  let cdp = null;
  try {
    await waitHttpOk(`http://127.0.0.1:${devPort}/examples/v1100-data-driven-gameobject-editor-demo.html`);
    const url = `http://127.0.0.1:${devPort}/examples/v1100-data-driven-gameobject-editor-demo.html`;
    browserProc = spawn(browserExe, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1440,900', '--enable-webgl', '--ignore-gpu-blocklist', '--no-first-run', '--no-default-browser-check', url,
    ], { stdio: 'ignore' });

    await waitHttpOk(`http://127.0.0.1:${cdpPort}/json/version`);
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const page = targets.find((t) => t.type === 'page');
    cdp = new MiniCdp(page.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

    for (let i = 0; i < 40; i += 1) {
      const ok = await cdp.eval(`Boolean(window.__FT_V1100_API__ && document.querySelectorAll('.ft-hier-row').length >= 4)`);
      if (ok) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    await new Promise((r) => setTimeout(r, 600));

    // 图 1：初始人类自动 UI（左侧 Hierarchy + 右侧 Schema Inspector 含 Prefab 蓝条 + 3D 视口）
    const shot1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const shot1Path = path.join(VERIFY_DIR, '01-v1100-human-ui-schema-inspector.png');
    fs.writeFileSync(shot1Path, Buffer.from(shot1.data, 'base64'));
    assert.ok(fs.statSync(shot1Path).size > 15000, '图 1 过小疑似异常');

    // 触发模拟 AI Agent 发送 JSON 事务（Prefab 实例化 + Batch 调参 + 脚本热替换）
    const afterAgent = await cdp.eval(`(() => {
      document.getElementById('btn-agent-demo').click();
      return {
        objects: window.__FT_V1100_API__.world.objectCount,
        variant: window.__FT_V1100_API__.getActiveScriptVariant(),
        overriddenRows: document.querySelectorAll('.ft-gom-overridden').length,
        agentLogs: document.querySelectorAll('.tx-src-agent').length,
      };
    })()`);
    await new Promise((r) => setTimeout(r, 500));
    assert.ok(afterAgent.objects >= 7, 'Agent 实例化 Prefab 后场景对象应增加');
    assert.equal(afterAgent.variant, 'TurboSpinV2', 'Agent 应成功热替换脚本为 TurboSpinV2');
    assert.ok(afterAgent.overriddenRows >= 2, 'Schema Inspector 必须高亮 Agent 覆写的蓝条字段');
    assert.ok(afterAgent.agentLogs >= 2, '事务日志必须实时记录 [agent] 事务');

    // 图 2：AI Agent 事务共编后实拍（新紫色炮塔 + 右侧蓝条高亮 + TurboSpinV2 + [agent] 日志）
    const shot2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const shot2Path = path.join(VERIFY_DIR, '02-v1100-agent-transact-live-sync.png');
    fs.writeFileSync(shot2Path, Buffer.from(shot2.data, 'base64'));
    assert.ok(fs.statSync(shot2Path).size > 15000, '图 2 过小疑似异常');

    assert.deepEqual(cdp.consoleErrors, [], `页面存在 console.error: ${cdp.consoleErrors.join('; ')}`);
    assert.deepEqual(cdp.pageErrors, [], `页面存在异常: ${cdp.pageErrors.join('; ')}`);
  } finally {
    try { if (cdp) await Promise.race([cdp.send('Browser.close'), new Promise((r) => setTimeout(r, 1500))]); } catch (err) { console.debug?.('[v1100-e2e] Browser.close:', err?.message || err); }
    cdp?.close();
    try { browserProc?.kill(); } catch (err) { console.debug?.('[v1100-e2e] browser kill:', err?.message || err); }
    try { devProc?.kill(); } catch (err) { console.debug?.('[v1100-e2e] dev kill:', err?.message || err); }
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 }); } catch (err) { console.debug?.('[v1100-e2e] rm profile:', err?.message || err); }
  }
});
