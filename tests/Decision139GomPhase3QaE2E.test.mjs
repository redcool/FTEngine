// Decision139GomPhase3QaE2E.test.mjs — 决策 #139 Wave 2 FtGameObject Phase 3 生产级红军验收 E2E 单测（<=380L）。
// 覆盖：1) 靶点 A raycastFtCollidersSoa 零 GC 标量求交 + stepFtAnimatorsSoa/raycast 非激活过滤 + 新 3 组件非法枚举/NaN/负值/原型污染边界；
//       2) 靶点 A 10,000 实体中段随机销毁 swap-remove 全部数值/字符串引用列 100% 对齐压测；
//       3) 靶点 B 4 轮 Edit→Play(调色板装配+托管定时器)→Stop 无损回滚(0 幽灵定时器/保留 Edit 撤销栈) + --release 0 B 物理剥离；
//       4) 靶点 C 双 1440x810 高清留档图核验 + 隔离无头 Chromium v1100 商业与 --no-commercial 双模零 404 终验。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  FT_FIELD_TYPES, FtScriptBehavior, defineComponentSchema,
  createFtSceneGraphWorld, createFtComponentRegistry, createFtPrefabLibrary, createFtSceneTransactionBus,
  stepFtAnimatorsSoa, raycastFtCollidersSoa,
} from '../foundation/scene-graph/index.js';
import { createFtSchemaInspectorPanel } from '../editor/FtSchemaInspectorPanel.js';
import { createFtAssetPalettePanel } from '../editor/FtAssetPalettePanel.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd139-gom-phase3-verify');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChromeBin() {
  const pf = process.env.PROGRAMFILES || '';
  const pf86 = process.env['PROGRAMFILES(X86)'] || '';
  const lad = process.env.LOCALAPPDATA || '';
  const cands = [
    process.env.CHROME_PATH,
    pf && path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    lad && path.join(lad, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    pf && path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);
  for (const p of cands) if (fs.existsSync(p)) return p;
  return null;
}

function readPngInfo(fp) {
  const buf = fs.readFileSync(fp);
  assert.ok(buf.length > 24 && buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', `非法 PNG: ${fp}`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
}

function startDevServer(extraArgs = []) {
  return new Promise((resolve, reject) => {
    const srv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), ...extraArgs], {
      cwd: ENGINE_ROOT, env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const tm = setTimeout(() => { try { srv.kill(); } catch (err) { console.error(err); } reject(new Error('dev-server timeout')); }, 15000);
    const onD = (d) => { const m = String(d).match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/); if (m) { clearTimeout(tm); resolve({ srv, port: Number(m[1]) }); } };
    srv.stdout.on('data', onD); srv.stderr.on('data', onD);
  });
}

test('D139-QA-01 [P0]: 靶点 A 零 GC 标量射线、非激活对象/组件过滤、新 3 组件非法边界与原型污染拦截', () => {
  const schemaSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'foundation', 'scene-graph', 'FtBuiltinComponentSchemas.js'), 'utf8');
  assert.ok(schemaSrc.split(/\r?\n/).length <= 275, 'FtBuiltinComponentSchemas.js 必须 <=275L');
  assert.equal(schemaSrc.includes('const axes ='), false, 'raycastFtCollidersSoa 禁止热循环内临时数组分配');
  assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(schemaSrc), false);
  assert.equal(/\b[A-Za-z]:[\\/]/.test(schemaSrc), false);

  const world = createFtSceneGraphWorld({ worldName: 'BoundaryWorld', isEditMode: false });
  const registry = createFtComponentRegistry();

  // 1) 非法 enum / NaN / 负半径 / 原型污染键校验
  assert.equal(registry.instantiate('FtCollider', { shape: 'pyramid' }).ok, false, '必须拒绝非法 collider shape enum');
  assert.equal(registry.instantiate('FtCollider', { radius: Number.NaN }).ok, false, '必须拒绝 NaN radius');
  assert.equal(registry.instantiate('FtAnimator', { speed: Number.NaN }).ok, false, '必须拒绝 NaN speed');
  assert.equal(registry.instantiate('FtParticleEmitter', { emitRate: Number.NaN }).ok, false, '必须拒绝 NaN emitRate');
  const protoPayload = JSON.parse('{"__proto__":{"polluted":1},"constructor":"bad","radius":1}');
  assert.equal(registry.instantiate('FtCollider', protoPayload).ok, false, '必须阻断原型污染键');
  assert.equal(({}).polluted, undefined);

  const clampedCol = registry.instantiate('FtCollider', { radius: -5, height: -2, size: [-1, 0, -3] });
  assert.equal(clampedCol.ok, true);
  assert.equal(clampedCol.component.props.radius, 0.01);
  assert.equal(clampedCol.component.props.height, 0.01);
  const clampedPtc = registry.instantiate('FtParticleEmitter', { lifetime: -1, maxParticles: 0, startSize: -0.5 });
  assert.equal(clampedPtc.ok, true);
  assert.equal(clampedPtc.component.props.lifetime, 0.05);
  assert.equal(clampedPtc.component.props.maxParticles, 1);

  // 2) 非激活父节点与禁用组件过滤（stepFtAnimatorsSoa & raycastFtCollidersSoa）
  const parentOff = world.createGameObject({ id: 'parent_off', name: 'ParentOff', position: [0, 0, 0] });
  const frontBox = world.createGameObject({ id: 'front_box', name: 'FrontBox', parent: parentOff, position: [0, 0, 3] });
  frontBox.addComponent(registry.instantiate('FtCollider', { shape: 'box', size: [2, 2, 2] }).component);
  frontBox.addComponent(registry.instantiate('FtAnimator', { clipName: 'Run', speed: 1.0, playing: true }).component);

  const backSphere = world.createGameObject({ id: 'back_sphere', name: 'BackSphere', position: [0, 0, 8] });
  backSphere.addComponent(registry.instantiate('FtCollider', { shape: 'sphere', radius: 1.0 }).component);
  const disAnimGo = world.createGameObject({ id: 'dis_anim', name: 'DisAnim', position: [5, 0, 0] });
  const disAnim = registry.instantiate('FtAnimator', { clipName: 'Walk', speed: 1.0, playing: true }, { enabled: false }).component;
  disAnimGo.addComponent(disAnim);

  // 初始全部激活：射线先命中 front_box (t=2)
  const hit1 = raycastFtCollidersSoa(world, [0, 0, 0], [0, 0, 1]);
  assert.equal(hit1?.gameObject?.id, 'front_box');
  assert.ok(Math.abs(hit1.distance - 2.0) < 1e-4);

  // 关闭父节点 active：射线穿透并命中 back_sphere (t=7)，且 front_box 与 dis_anim 的 Animator 均不步进！
  parentOff.setActive(false);
  const hit2 = raycastFtCollidersSoa(world, [0, 0, 0], [0, 0, 1]);
  assert.equal(hit2?.gameObject?.id, 'back_sphere');
  assert.ok(Math.abs(hit2.distance - 7.0) < 1e-4);

  const stepped = stepFtAnimatorsSoa(world, 0.25);
  assert.equal(stepped, 0, '非激活对象与 enabled=false 组件不应推进 Animator');
  assert.equal(frontBox.getComponent('FtAnimator').props.normalizedTime, 0);
  assert.equal(disAnim.props.normalizedTime, 0);

  // 重新激活父节点后正常步进
  parentOff.setActive(true);
  assert.equal(stepFtAnimatorsSoa(world, 0.25), 1);
  assert.ok(Math.abs(frontBox.getComponent('FtAnimator').props.normalizedTime - 0.25) < 1e-5);
  world.dispose();
});

test('D139-QA-02 [P0]: 靶点 A 10,000 实体中段随机销毁 swap-remove 引用列与数值列 100% 严格对齐', () => {
  const world = createFtSceneGraphWorld({ worldName: 'Swap10kWorld', isEditMode: false });
  const registry = createFtComponentRegistry();
  const N = 10000;
  const gos = new Array(N);
  for (let i = 0; i < N; i += 1) {
    const go = world.createGameObject({ id: `e_${i}`, name: `E_${i}`, position: [i * 0.1, 0, 0] });
    go.addComponent(registry.instantiate('FtCollider', { shape: i % 2 === 0 ? 'box' : 'sphere', radius: 0.5 + (i % 10) * 0.1, layerMask: (i + 1) >>> 0 }).component);
    go.addComponent(registry.instantiate('FtAnimator', { clipName: `Clip_${i}`, speed: 1 + (i % 5) * 0.25 }).component);
    go.addComponent(registry.instantiate('FtParticleEmitter', { presetId: `vfx_${i}`, emitRate: 10 + (i % 50) }).component);
    gos[i] = go;
  }

  // 确定性随机销毁 3,500 个中段/散列实体，高强度触发所有 SoA 池 onSwapMove
  const removed = new Set();
  for (let k = 0; k < 3500; k += 1) {
    const idx = (k * 2657 + 137) % N;
    if (removed.has(idx)) continue;
    removed.add(idx);
    gos[idx].destroy();
  }
  const expectedAlive = N - removed.size;
  const colPool = world.ecs.getPool('FtCollider');
  const animPool = world.ecs.getPool('FtAnimator');
  const ptcPool = world.ecs.getPool('FtParticleEmitter');
  assert.equal(colPool.count, expectedAlive);
  assert.equal(animPool.count, expectedAlive);
  assert.equal(ptcPool.count, expectedAlive);

  // 全量逐个核查全部存活实体的引用列 (clipName / presetId) 与数值列 100% 无错位
  for (let i = 0; i < N; i += 1) {
    if (removed.has(i)) continue;
    const go = gos[i];
    assert.equal(go.getComponent('FtAnimator').props.clipName, `Clip_${i}`, `FtAnimator.clipName swap-remove 错位 @ ${i}`);
    assert.equal(go.getComponent('FtParticleEmitter').props.presetId, `vfx_${i}`, `FtParticleEmitter.presetId swap-remove 错位 @ ${i}`);
    assert.equal(go.getComponent('FtCollider').props.layerMask, (i + 1) >>> 0, `FtCollider.layerMask swap-remove 错位 @ ${i}`);
  }
  world.dispose();
  assert.equal(colPool.count, 0);
  assert.equal(animPool.count, 0);
  assert.equal(ptcPool.count, 0);
});

test('D139-QA-03 [P0]: 靶点 B 4 轮 Edit→Play(调色板装配+托管定时器)→Stop 0 幽灵定时器无损回滚 + --release 0 B 物理剥离', async () => {
  // 1) 4 轮 Edit -> Play(含重复定时器与调色板新增实体) -> Stop 回滚验证
  let timerFiresAfterStop = 0;
  let inPlay = false;
  const TIMER_SCHEMA = defineComponentSchema({
    type: 'QaTimerProbeScript', runInEditMode: false,
    fields: { ticks: { type: FT_FIELD_TYPES.NUMBER, default: 0 } },
  });
  class QaTimerProbeScript extends FtScriptBehavior {
    static componentType = 'QaTimerProbeScript'; static schema = TIMER_SCHEMA; static runInEditMode = false;
    onEnable() {
      this.scheduleTimer(0.05, () => {
        this.props.ticks += 1;
        if (!inPlay) timerFiresAfterStop += 1;
      }, { repeat: true });
    }
  }

  const world = createFtSceneGraphWorld({ worldName: 'RollbackWorld', isEditMode: true });
  const registry = createFtComponentRegistry();
  registry.register(QaTimerProbeScript);
  const prefabLibrary = createFtPrefabLibrary({ registry });
  const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary });
  const inspector = createFtSchemaInspectorPanel({ world, registry, prefabLibrary, bus, windowObject: null });
  const palette = createFtAssetPalettePanel({ world, bus, prefabLibrary });

  const probeGo = world.createGameObject({ id: 'probe_01', name: 'Probe', position: [1, 2, 3] });
  probeGo.addComponent(registry.instantiate('QaTimerProbeScript').component);
  // Edit 期压入 1 条事务
  palette.spawnItem('builtin_fortress_wall', { position: [4, 0.7, 0] });
  const baseCount = world.objectCount;
  const baseUndo = bus.getHistoryStats().undoDepth;
  assert.equal(baseUndo, 1);

  for (let r = 0; r < 4; r += 1) {
    inPlay = true;
    inspector.setPlayMode(true);
    palette.spawnItem('builtin_ember_brazier', { position: [-2, 0.5, r] });
    world.findById('probe_01').transform.setLocalPosition(99, 99, 99);
    world.stepUpdate(0.12);
    assert.equal(world.objectCount, baseCount + 1);

    inPlay = false;
    inspector.setPlayMode(false);
    assert.equal(world.objectCount, baseCount, `第 ${r + 1} 轮 Stop 后未清退 Play 期实体`);
    assert.equal(bus.getHistoryStats().undoDepth, baseUndo, `第 ${r + 1} 轮 Stop 后 Edit 撤销栈深度受损`);
    assert.deepEqual([...world.findById('probe_01').transform.localPosition], [1, 2, 3], 'Stop 后位置未还原');
    world.stepUpdate(0.2);
    assert.equal(timerFiresAfterStop, 0, 'Stop 后严禁存在残留幽灵定时器回调');
  }
  assert.equal(bus.undo().ok, true, '4 轮 Play/Stop 后 Edit 期撤销栈仍须完整可用');
  assert.equal(world.objectCount, baseCount - 1);
  palette.dispose();
  inspector.dispose();

  // 2) 跨仓 WebBundlePackager + ReleaseBundleAuditor 实证 FtAssetPalettePanel --release 0 B 物理剥离
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d139-rel-'));
  try {
    const src = path.join(tmpRoot, 'game'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d139-release-clean');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtAssetPalettePanel.js'), path.join(src, 'FTEngine', 'editor', 'FtAssetPalettePanel.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: {
        projectId: 'd139-palette-strip', productName: 'FTEngine D139 Audit', appIdentifier: 'com.feitu.d139audit',
        version: '0.11.0.0', semverVersion: '0.11.0', commercialMode: 'no-commercial',
        entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, '--release 必须 0 B 剥离 editor/FtAssetPalettePanel.js');
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 失败: ${JSON.stringify(audit.violations || audit.errors)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('D139-QA-04 [P0]: 靶点 C 双 1440x810 高清图留档 + 隔离无头 Chromium v1100 商业/无商业双模与 4 轮回滚终验', { timeout: 90000 }, async () => {
  for (const fn of ['01_v1100_level_assembler_palette_and_8comps.png', '02_v1100_play_mode_and_stop_restore.png']) {
    const fp = path.join(VERIFY_DIR, fn);
    assert.equal(fs.existsSync(fp), true, `高清留档图缺失: ${fn}`);
    const info = readPngInfo(fp);
    assert.ok(info.width >= 1440 && info.height >= 810 && info.bytes > 100_000, `${fn} 规格不足: ${JSON.stringify(info)}`);
  }
  const chromeBin = findChromeBin();
  if (!chromeBin) return;

  const comm = await startDevServer([]);
  const nocomm = await startDevServer(['--no-commercial']);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d139-e2e-'));
  let chrome = null, ws = null;

  try {
    chrome = spawn(chromeBin, [
      '--headless=new', '--use-angle=d3d11', '--enable-webgl', '--ignore-gpu-blocklist',
      '--window-size=1440,810', '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`,
      '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const dbgPort = await new Promise((resolve, reject) => {
      const tm = setTimeout(() => reject(new Error('chrome timeout')), 20000);
      chrome.stderr.on('data', (d) => { const m = String(d).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//); if (m) { clearTimeout(tm); resolve(Number(m[1])); } });
    });
    const targets = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${dbgPort}/json`, (r) => { let s = ''; r.on('data', (c) => s += c); r.on('end', () => resolve(JSON.parse(s))); }).on('error', reject);
    });
    ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

    let nextId = 1;
    const pending = new Map(), events = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      } else if (msg.method) events.push(msg);
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++; pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evalJs = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
      return r.result?.value;
    };
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');

    const collectNet = (from) => {
      const errors = [], httpBad = [], reqUrls = [];
      for (let i = from; i < events.length; i += 1) {
        const e = events[i];
        if (e.method === 'Runtime.exceptionThrown') errors.push(e.params?.exceptionDetails?.text || 'exception');
        if (e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error') errors.push((e.params.args || []).map((a) => a.value ?? a.description).join(' '));
        if (e.method === 'Network.requestWillBeSent') reqUrls.push(e.params?.request?.url || '');
        if (e.method === 'Network.responseReceived' && e.params?.response?.status >= 400) httpBad.push({ status: e.params.response.status, url: e.params.response.url });
      }
      return { errors, httpBad, reqUrls };
    };

    // 1) 商业模式：Vault 挂载 + 4 轮 Edit->Play->Stop + Undo
    const ev1 = events.length;
    await send('Page.navigate', { url: `http://127.0.0.1:${comm.port}/examples/v1100-data-driven-gameobject-editor-demo.html` });
    let r1 = false;
    for (let i = 0; i < 150; i += 1) { r1 = await evalJs('Boolean(window.__FT_V1100_API__?.palette)'); if (r1) break; await sleep(100); }
    assert.equal(r1, true, 'v1100 未就绪');
    const cRes = await evalJs(`(() => {
      const api = window.__FT_V1100_API__;
      api.palette.spawnItem('builtin_ember_brazier', { position: [2, 0.55, -2] });
      const n0 = api.world.objectCount, u0 = api.bus.getHistoryStats().undoDepth;
      const p0 = [...api.world.findById('go_sentinel_01').transform.localPosition];
      for (let k = 0; k < 4; k += 1) {
        api.setPlayMode(true);
        api.palette.spawnItem('builtin_fortress_wall', { position: [-2, 0.7, -3] });
        api.world.stepUpdate(0.4);
        api.setPlayMode(false);
      }
      const nAfter = api.world.objectCount, uAfter = api.bus.getHistoryStats().undoDepth;
      const pAfter = [...api.world.findById('go_sentinel_01').transform.localPosition];
      const undoOk = api.bus.undo().ok;
      return { vault: api.palette.getVaultSource(), n0, u0, p0, nAfter, uAfter, pAfter, undoOk, nUndo: api.world.objectCount };
    })()`);
    const d1 = collectNet(ev1);
    assert.deepEqual(d1.errors, [], `v1100 商业模式报错: ${JSON.stringify(d1.errors)}`);
    assert.deepEqual(d1.httpBad, [], `v1100 商业模式 HTTP 错误: ${JSON.stringify(d1.httpBad)}`);
    assert.equal(cRes.nAfter, cRes.n0);
    assert.equal(cRes.uAfter, cRes.u0);
    assert.deepEqual(cRes.pAfter, cRes.p0);
    assert.equal(cRes.undoOk, true);
    assert.equal(cRes.nUndo, cRes.n0 - 1);

    // 2) --no-commercial 零 /shared-assets/ 请求 & 零 404
    const ev2 = events.length;
    await send('Page.navigate', { url: `http://127.0.0.1:${nocomm.port}/examples/v1100-data-driven-gameobject-editor-demo.html` });
    let r2 = false;
    for (let i = 0; i < 150; i += 1) { r2 = await evalJs('Boolean(window.__FT_V1100_API__?.palette)'); if (r2) break; await sleep(100); }
    assert.equal(r2, true, '--no-commercial v1100 未就绪');
    const ncVault = await evalJs('window.__FT_V1100_API__.palette.getVaultSource()');
    const d2 = collectNet(ev2);
    const sharedReqs = d2.reqUrls.filter((u) => /\/shared-assets\//i.test(u));
    assert.notEqual(ncVault, 'asset_vault_mounted');
    assert.deepEqual(sharedReqs, [], `--no-commercial 禁止请求 /shared-assets/: ${JSON.stringify(sharedReqs)}`);
    assert.deepEqual(d2.httpBad, [], `--no-commercial HTTP 错误: ${JSON.stringify(d2.httpBad)}`);
    assert.deepEqual(d2.errors, [], `--no-commercial 控制台报错: ${JSON.stringify(d2.errors)}`);
  } finally {
    try { if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ id: 999999, method: 'Browser.close' })); await sleep(120); ws.close(); } } catch (err) { console.error(err); }
    try { if (chrome && !chrome.killed) chrome.kill(); } catch (err) { console.error(err); }
    try { comm.srv.kill(); } catch (err) { console.error(err); }
    try { nocomm.srv.kill(); } catch (err) { console.error(err); }
    await sleep(200);
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (err) { console.error(err); }
  }
});
