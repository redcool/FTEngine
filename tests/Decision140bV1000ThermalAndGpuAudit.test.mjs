// Decision140bV1000ThermalAndGpuAudit.test.mjs — 决策 #140B v1000 四轨 Demo 高 GPU 占用根治与全站护温收口回归单测（<=340L）。
// 覆盖：1) WebGpuUnifiedHybridPass.js depthSlotBgs / shadeSlotBgs 拆分防抖回归（稳态严格 0 createBindGroup/帧）；
//       2) v1000 / v0960 / v0970 静态契约（默认 VSYNC_60、三档护温 UI、?uncapped=1 逃生口、0 空 catch、0 盘符）；
//       3) 隔离无头 Chromium 实机验证 v1000 默认护温 + 0 BindGroup/帧 + GPU 占空比 <15% + ?uncapped=1 + v0960/v0970 护温三档切换。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createWebGpuUnifiedHybridPass } from '../foundation/virtual-mesh/WebGpuUnifiedHybridPass.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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

function createMockWebGpuDevice() {
  globalThis.GPUShaderStage = globalThis.GPUShaderStage || { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  globalThis.GPUBufferUsage = globalThis.GPUBufferUsage || { VERTEX: 0x20, INDEX: 0x10, UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x08 };
  globalThis.GPUTextureUsage = globalThis.GPUTextureUsage || { TEXTURE_BINDING: 0x04, COPY_DST: 0x02 };
  let bgCount = 0;
  const device = {
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createBuffer: () => ({ destroy() {} }),
    createTexture: () => ({ createView: () => ({ id: Math.random() }), destroy() {} }),
    createBindGroup: () => { bgCount += 1; return { id: bgCount }; },
    queue: { writeBuffer() {}, writeTexture() {} },
    getBgCount: () => bgCount,
    resetBgCount: () => { bgCount = 0; },
  };
  return device;
}

test('D140B-01 [P0]: v1000 / v0960 / v0970 默认 VSYNC_60 护温契约、三档 UI 与 WebGpuUnifiedHybridPass 卫生红线', () => {
  const passSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'foundation', 'virtual-mesh', 'WebGpuUnifiedHybridPass.js'), 'utf8');
  assert.ok(passSrc.split(/\r?\n/).length <= 420, 'WebGpuUnifiedHybridPass.js 超出 420L 预算');
  assert.ok(passSrc.includes('ensureDepthBindGroups') && passSrc.includes('ensureShadeBindGroups'), '必须独立缓存 depthSlotBgs 与 shadeSlotBgs');
  assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(passSrc), false);
  assert.equal(/\b[A-Za-z]:[\\/]/.test(passSrc), false);

  for (const rel of [
    'examples/v1000-unified-4track-webgpu-hybrid-demo.html',
    'examples/v0960-ft-instance-all-in-one-demo.html',
    'examples/v0970-ft-staticbatch-singleobject-demo.html',
  ]) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.includes('FT_THERMAL_PACING_MODES.VSYNC_60'), `${rel} 必须默认使用 VSYNC_60 护温档`);
    assert.ok(src.includes('id="grp-pace"'), `${rel} 缺少护温三档切换 UI (#grp-pace)`);
    assert.ok(src.includes("params.get('uncapped') === '1'") || src.includes("urlParams.get('uncapped') === '1'"), `${rel} 必须保留 ?uncapped=1 满帧压测入口`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(/\b[A-Za-z]:[\\/]/.test(src), false, `${rel} 含硬编码盘符`);
  }
});

test('D140B-02 [P0]: WebGpuUnifiedHybridPass 连续 10 帧 depth+shade 稳态严格 0 createBindGroup/帧（根治 10/帧 抖动黑洞）', () => {
  const device = createMockWebGpuDevice();
  const pass = createWebGpuUnifiedHybridPass({ device, hdrFormat: 'rgba16float', instanceCuller: null });
  const mockPassEnc = { setPipeline() {}, setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {}, drawIndexed() {}, drawIndexedIndirect() {}, end() {} };
  const encoder = { beginRenderPass: () => mockPassEnc };
  const frame = {
    vp16: new Float32Array(16), camPos3: [0, 10, 20], sunDir3: [0.4, 0.8, 0.4],
    width: 1280, height: 720, depthView: { id: 'd' }, hdrView: { id: 'h' },
    ssShadowView: { id: 's1' }, ssAoContactView: { id: 'a1' }, mergedDepthView: { id: 'm1' },
  };

  // 第 1 帧初始化缓存（5 depth + 5 shade = 10）
  pass.encodeDepthPrepass(encoder, frame);
  pass.encodeOpaqueShade(encoder, frame);
  assert.equal(device.getBgCount(), 10, '首帧应仅构建 5 depth + 5 shade 两组缓存');

  // 第 2..10 帧视图句柄不变 -> 严格 0 次 createBindGroup！
  device.resetBgCount();
  for (let i = 0; i < 9; i += 1) {
    pass.encodeDepthPrepass(encoder, frame);
    pass.encodeOpaqueShade(encoder, frame);
  }
  assert.equal(device.getBgCount(), 0, '稳态连续 9 帧必须严格 0 次 createBindGroup');

  // 仅 resize 换新 shadowView -> 仅重建 5 个 shadeSlotBgs，随后继续 0 分配
  frame.ssShadowView = { id: 's2' };
  pass.encodeDepthPrepass(encoder, frame);
  pass.encodeOpaqueShade(encoder, frame);
  assert.equal(device.getBgCount(), 5, '视图变更仅应重建 5 个 shade BindGroup');
  device.resetBgCount();
  pass.encodeDepthPrepass(encoder, frame);
  pass.encodeOpaqueShade(encoder, frame);
  assert.equal(device.getBgCount(), 0, '视图变更后下一帧恢复 0 次 createBindGroup');
  pass.dispose();
});

test('D140B-03 [P0]: 隔离无头 Chromium 实机验证 v1000 默认护温 + 0 BindGroup/帧 + GPU 占空比 <15% + ?uncapped=1 + v0960/v0970', { timeout: 90000 }, async () => {
  const chromeBin = findChromeBin();
  if (!chromeBin) return;

  const srv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs')], {
    cwd: ENGINE_ROOT, env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d140b-qa-'));
  let chrome = null, ws = null;

  try {
    const port = await new Promise((resolve, reject) => {
      const tm = setTimeout(() => reject(new Error('dev-server timeout')), 15000);
      const onD = (d) => { const m = String(d).match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/); if (m) { clearTimeout(tm); resolve(Number(m[1])); } };
      srv.stdout.on('data', onD); srv.stderr.on('data', onD);
    });

    chrome = spawn(chromeBin, [
      '--headless=new', '--enable-unsafe-webgpu', '--use-angle=d3d11', '--ignore-gpu-blocklist',
      '--window-size=1280,720', '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`,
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
    const pending = new Map();
    const events = [];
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
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__BG_CNT__ = 0;
        if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype) {
          const orig = GPUDevice.prototype.createBindGroup;
          GPUDevice.prototype.createBindGroup = function() { window.__BG_CNT__ += 1; return orig.apply(this, arguments); };
        }
      })();`,
    });

    const collectErrs = (from) => {
      const errors = [], httpBad = [];
      for (let i = from; i < events.length; i += 1) {
        const e = events[i];
        if (e.method === 'Runtime.exceptionThrown') errors.push(e.params?.exceptionDetails?.text || 'exception');
        if (e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error') {
          errors.push((e.params.args || []).map((a) => a.value ?? a.description).join(' '));
        }
        if (e.method === 'Network.responseReceived' && e.params?.response?.status >= 400) {
          httpBad.push({ status: e.params.response.status, url: e.params.response.url });
        }
      }
      return { errors, httpBad };
    };

    // 1) v1000 默认护温 + 0 BindGroup/帧 + GPU 占空比 < 15%
    const ev1 = events.length;
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/examples/v1000-unified-4track-webgpu-hybrid-demo.html` });
    let r1 = false;
    for (let i = 0; i < 150; i += 1) { r1 = await evalJs('Boolean(window.__FT_HYBRID_BENCH__)'); if (r1) break; await sleep(100); }
    assert.equal(r1, true, 'v1000 未就绪');
    // 等待首 2 帧管线编译与缓存初始化完成，再清零计数器实测连续 5+ 稳态帧严格 0 BindGroup
    let f0 = 0;
    for (let i = 0; i < 120; i += 1) {
      f0 = await evalJs('window.__FT_HYBRID_BENCH__.getStats().vm.completedGpuFrames || 0');
      if (f0 >= 2) break;
      await sleep(80);
    }
    assert.ok(f0 >= 2, `v1000 首帧预热超时: f0=${f0}`);
    await evalJs('window.__BG_CNT__ = 0;');
    let f1 = f0;
    for (let i = 0; i < 120; i += 1) {
      f1 = await evalJs('window.__FT_HYBRID_BENCH__.getStats().vm.completedGpuFrames || 0');
      if (f1 >= f0 + 5) break;
      await sleep(80);
    }
    const v1000Res = await evalJs(`(() => {
      const b = window.__FT_HYBRID_BENCH__;
      const st = b.getStats();
      const bg = window.__BG_CNT__;
      const p120 = b.setThermalPacing('paced_120');
      const pUnc = b.setThermalPacing('uncapped');
      const p60 = b.setThermalPacing('vsync_60');
      return {
        defaultPace: st.thermalPacing,
        frames1: st.vm.completedGpuFrames || 0,
        hwGpuMs: st.vm.gpuTiming?.totalGpuMs || 0,
        bgDelta: bg,
        switched: [p120, pUnc, p60],
      };
    })()`);
    const e1 = collectErrs(ev1);
    assert.deepEqual(e1.errors, [], `v1000 报错: ${JSON.stringify(e1.errors)}`);
    assert.deepEqual(e1.httpBad, [], `v1000 HTTP 错误: ${JSON.stringify(e1.httpBad)}`);
    assert.equal(v1000Res.defaultPace, 'vsync_60', 'v1000 必须默认进入 vsync_60 护温档');
    assert.ok(v1000Res.frames1 > f0, 'v1000 应正常推进帧');
    assert.equal(v1000Res.bgDelta, 0, `v1000 稳态 createBindGroup 必须为 0，实测 ${v1000Res.bgDelta}`);
    assert.ok((v1000Res.hwGpuMs / 16.67) < 0.15, `v1000 60Hz 估算 GPU 占空比超 15%: hwGpuMs=${v1000Res.hwGpuMs}ms`);
    assert.deepEqual(v1000Res.switched, ['paced_120', 'uncapped', 'vsync_60']);

    // 2) v1000?uncapped=1 逃生口验证
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/examples/v1000-unified-4track-webgpu-hybrid-demo.html?uncapped=1` });
    let r1u = false;
    for (let i = 0; i < 150; i += 1) { r1u = await evalJs('Boolean(window.__FT_HYBRID_BENCH__)'); if (r1u) break; await sleep(100); }
    assert.equal(r1u, true);
    const uncPace = await evalJs('window.__FT_HYBRID_BENCH__.getThermalPacing()');
    assert.equal(uncPace, 'uncapped', '?uncapped=1 必须进入无上限压测模式');

    // 3) v0960 默认护温验证
    const ev2 = events.length;
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/examples/v0960-ft-instance-all-in-one-demo.html` });
    let r2 = false;
    for (let i = 0; i < 150; i += 1) { r2 = await evalJs('Boolean(window.__FT_INSTANCE_SHOWCASE_API__)'); if (r2) break; await sleep(100); }
    assert.equal(r2, true, 'v0960 未就绪');
    const v0960Pace = await evalJs(`(() => {
      const api = window.__FT_INSTANCE_SHOWCASE_API__;
      const def = api.getThermalPacing();
      const s1 = api.setThermalPacing('paced_120');
      const s2 = api.setThermalPacing('vsync_60');
      return { def, s1, s2 };
    })()`);
    const e2 = collectErrs(ev2);
    assert.deepEqual(e2.errors, [], `v0960 报错: ${JSON.stringify(e2.errors)}`);
    assert.deepEqual(e2.httpBad, [], `v0960 HTTP 错误: ${JSON.stringify(e2.httpBad)}`);
    assert.deepEqual(v0960Pace, { def: 'vsync_60', s1: 'paced_120', s2: 'vsync_60' });

    // 4) v0970 默认护温验证
    const ev3 = events.length;
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/examples/v0970-ft-staticbatch-singleobject-demo.html` });
    let r3 = false;
    for (let i = 0; i < 150; i += 1) { r3 = await evalJs('Boolean(window.__V0970_STATIC_SINGLE__)'); if (r3) break; await sleep(100); }
    assert.equal(r3, true, 'v0970 未就绪');
    const v0970Pace = await evalJs(`(() => {
      const api = window.__V0970_STATIC_SINGLE__;
      const def = api.getThermalPacing();
      const s1 = api.setThermalPacing('uncapped');
      const s2 = api.setThermalPacing('vsync_60');
      return { def, s1, s2 };
    })()`);
    const e3 = collectErrs(ev3);
    assert.deepEqual(e3.errors, [], `v0970 报错: ${JSON.stringify(e3.errors)}`);
    assert.deepEqual(e3.httpBad, [], `v0970 HTTP 错误: ${JSON.stringify(e3.httpBad)}`);
    assert.deepEqual(v0970Pace, { def: 'vsync_60', s1: 'uncapped', s2: 'vsync_60' });
  } finally {
    try { if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ id: 999999, method: 'Browser.close' })); await sleep(120); ws.close(); } } catch (err) { console.error(err); }
    try { if (chrome && !chrome.killed) chrome.kill(); } catch (err) { console.error(err); }
    try { srv.kill(); } catch (err) { console.error(err); }
    await sleep(200);
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (err) { console.error(err); }
  }
});
