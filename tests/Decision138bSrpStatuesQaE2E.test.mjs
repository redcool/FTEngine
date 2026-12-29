// Decision138bSrpStatuesQaE2E.test.mjs — 决策 #138B Wave 2 FT-SRPBatcher 雕像演示台红军实机 E2E 验收单测（<=380L）。
// 覆盖：1) SrpStatuesDemoRuntime.js dispose()/beforeunload 生命周期清理契约与卫生红线 + 2 张 >=1440x810 高清实拍留档核验；
//       2) 隔离无头 Chromium 底层 WebGL2 gl.useProgram/gl.drawElements/gl.bufferSubData 硬件插桩：1,000 & 2,000 尊真逐物 DrawCall、
//          SRP ON(<=6 雕像切管/总<=9/静止 0B) vs SRP OFF(数百~近两千次切管)、10% 动态旋转 <=2 合并脏段、4 轮重建 +0/+0/+0 与 dispose()；
//       3) dev-server --no-commercial 零 .ftvm 请求、零 /shared-assets/ 请求、零 404 程序化降级实机终验。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME_FILE = path.join(ENGINE_ROOT, 'examples', 'srp-statues', 'SrpStatuesDemoRuntime.js');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd138b-srp-statues-verify');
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

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length > 24, `PNG 文件过小: ${filePath}`);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `非法 PNG 头: ${filePath}`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
}

function startDevServer(extraArgs = []) {
  return new Promise((resolve, reject) => {
    const srv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), ...extraArgs], {
      cwd: ENGINE_ROOT, env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const tm = setTimeout(() => {
      try { srv.kill(); } catch (err) { console.error(err); }
      reject(new Error('dev-server startup timeout'));
    }, 15000);
    const onData = (chunk) => {
      const m = String(chunk).match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/);
      if (m) { clearTimeout(tm); resolve({ srv, port: Number(m[1]) }); }
    };
    srv.stdout.on('data', onData);
    srv.stderr.on('data', onData);
  });
}

const GL_PROBE_INJECT = `(() => {
  const p = {
    useProgramCalls: 0, useProgramTransitions: 0, drawElementsCalls: 0,
    drawElementsInstancedCalls: 0, bindBufferRangeCalls: 0, bufferSubDataCalls: 0,
    bufferSubDataBytes: 0, lastProg: null,
    reset() {
      this.useProgramCalls = 0; this.useProgramTransitions = 0; this.drawElementsCalls = 0;
      this.drawElementsInstancedCalls = 0; this.bindBufferRangeCalls = 0;
      this.bufferSubDataCalls = 0; this.bufferSubDataBytes = 0; this.lastProg = null;
    },
    snap() {
      return {
        useProgramCalls: this.useProgramCalls, useProgramTransitions: this.useProgramTransitions,
        drawElementsCalls: this.drawElementsCalls, drawElementsInstancedCalls: this.drawElementsInstancedCalls,
        bindBufferRangeCalls: this.bindBufferRangeCalls, bufferSubDataCalls: this.bufferSubDataCalls,
        bufferSubDataBytes: this.bufferSubDataBytes,
      };
    },
  };
  window.__GL_PROBE__ = p;
  const proto = window.WebGL2RenderingContext && window.WebGL2RenderingContext.prototype;
  if (!proto || proto.__ftQaProbed) return;
  proto.__ftQaProbed = true;
  const oUse = proto.useProgram;
  proto.useProgram = function(prog) {
    p.useProgramCalls += 1;
    if (prog !== p.lastProg) { p.useProgramTransitions += 1; p.lastProg = prog; }
    return oUse.apply(this, arguments);
  };
  const oDraw = proto.drawElements;
  proto.drawElements = function() { p.drawElementsCalls += 1; return oDraw.apply(this, arguments); };
  const oDrawInst = proto.drawElementsInstanced;
  proto.drawElementsInstanced = function() { p.drawElementsInstancedCalls += 1; return oDrawInst.apply(this, arguments); };
  const oBindRange = proto.bindBufferRange;
  proto.bindBufferRange = function() { p.bindBufferRangeCalls += 1; return oBindRange.apply(this, arguments); };
  const oSub = proto.bufferSubData;
  proto.bufferSubData = function(target, dstOff, src, srcOff, len) {
    p.bufferSubDataCalls += 1;
    if (src && typeof src.byteLength === 'number') {
      p.bufferSubDataBytes += (typeof len === 'number' && len > 0) ? len * (src.BYTES_PER_ELEMENT || 1) : src.byteLength;
    }
    return oSub.apply(this, arguments);
  };
})();`;

async function createIsolatedCdpSession(chromeBin) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d138b-qa-'));
  const chrome = spawn(chromeBin, [
    '--headless=new', '--use-angle=d3d11', '--enable-webgl', '--ignore-gpu-blocklist',
    '--window-size=1440,810', '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`,
    '--no-first-run', '--no-default-browser-check', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const dbgPort = await new Promise((resolve, reject) => {
    const tm = setTimeout(() => reject(new Error('chrome devtools timeout')), 20000);
    chrome.stderr.on('data', (d) => {
      const m = String(d).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) { clearTimeout(tm); resolve(Number(m[1])); }
    });
  });

  const targets = await new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${dbgPort}/json`, (r) => {
      let s = ''; r.on('data', (c) => s += c); r.on('end', () => resolve(JSON.parse(s)));
    }).on('error', reject);
  });
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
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
    } else if (msg.method) {
      events.push(msg);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result?.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: GL_PROBE_INJECT });

  const collectNet = (fromIdx) => {
    const errors = [], httpBad = [], reqUrls = [];
    for (let i = fromIdx; i < events.length; i += 1) {
      const e = events[i];
      if (e.method === 'Runtime.exceptionThrown') errors.push(e.params?.exceptionDetails?.text || 'exception');
      if (e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error') {
        errors.push((e.params.args || []).map((a) => a.value ?? a.description).join(' '));
      }
      if (e.method === 'Network.requestWillBeSent') reqUrls.push(e.params?.request?.url || '');
      if (e.method === 'Network.responseReceived' && e.params?.response?.status >= 400) {
        httpBad.push({ status: e.params.response.status, url: e.params.response.url });
      }
    }
    return { errors, httpBad, reqUrls };
  };

  const close = async () => {
    try {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ id: 999999, method: 'Browser.close' }));
        await sleep(120);
        ws.close();
      }
    } catch (err) { console.error(err); }
    try { if (!chrome.killed) chrome.kill(); } catch (err) { console.error(err); }
    await sleep(200);
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (err) { console.error(err); }
  };

  return { send, evalJs, events, collectNet, close };
}

test('D138B-QA-01 [P0]: SrpStatuesDemoRuntime.js 补齐 dispose()/beforeunload 清理契约与卫生红线 + 2 张高清实拍留档核验', () => {
  const src = fs.readFileSync(RUNTIME_FILE, 'utf8');
  const lines = src.split(/\r?\n/).length;
  assert.ok(lines <= 310, `SrpStatuesDemoRuntime.js 超预算: ${lines}L > 310L`);
  assert.equal(/\.innerHTML\s*=/.test(src), false, '禁止 .innerHTML');
  assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, '禁止空 catch');
  assert.equal(/\b[A-Za-z]:[\\/]/.test(src), false, '禁止硬编码盘符路径');
  for (const token of ['dispose()', 'beforeunload', 'env.dispose()', 'batcher.dispose()', 'frameLoop.dispose()', 'camBinder.dispose()', 'gl.deleteBuffer(naiveScratchUbo)', 'renderer.dispose()']) {
    assert.ok(src.includes(token), `SrpStatuesDemoRuntime.js 缺少生命周期清理项: ${token}`);
  }
  for (const fn of ['01_v1130_srp_statues_pbr_1000.png', '02_v1130_srp_variant_buckets_ab.png']) {
    const fp = path.join(VERIFY_DIR, fn);
    assert.equal(fs.existsSync(fp), true, `高清留档图缺失: ${fn}`);
    const info = readPngDimensions(fp);
    assert.ok(info.width >= 1440 && info.height >= 810, `分辨率不足 1440x810: ${fn} (${info.width}x${info.height})`);
    assert.ok(info.bytes > 100_000, `高清图体积异常偏小: ${fn} (${info.bytes}B)`);
  }
});

test('D138B-QA-02 [P0]: 隔离 Chromium 硬件 WebGL2 插桩验证 1,000/2,000 尊真逐物 DrawCall + SRP ON/OFF + 10% 合并脏段 + 4 轮 +0/+0/+0 + dispose()', { timeout: 90000 }, async () => {
  const chromeBin = findChromeBin();
  if (!chromeBin) return;

  const comm = await startDevServer([]);
  const nocomm = await startDevServer(['--no-commercial']);
  const cdp = await createIsolatedCdpSession(chromeBin);

  try {
    // 1) 商业资产真扫描模式
    const evStart1 = cdp.events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${comm.port}/examples/v1130-ft-srp-batcher-statues-demo.html` });
    let ready = false;
    for (let i = 0; i < 150; i += 1) {
      ready = await cdp.evalJs('Boolean(window.__FT_SRP_STATUES_API__?.ready)');
      if (ready) break;
      await sleep(100);
    }
    assert.equal(ready, true, 'v1130 未在超时内就绪');

    const res = await cdp.evalJs(`(() => {
      const api = window.__FT_SRP_STATUES_API__;
      api.setSrpEnabled(true); api.setDynamicRotation(false); api.setViewMode('pbr');
      api.stepFrames(2, 0.016);
      window.__GL_PROBE__.reset();
      const s1kOn = api.stepFrames(1, 0.016), gl1kOn = window.__GL_PROBE__.snap();

      api.setSrpEnabled(false);
      window.__GL_PROBE__.reset();
      const s1kOff = api.stepFrames(1, 0.016), gl1kOff = window.__GL_PROBE__.snap();

      api.setSrpEnabled(true); api.setViewMode('variant_buckets'); api.setDynamicRotation(true);
      api.stepFrames(2, 0.016);
      window.__GL_PROBE__.reset();
      const s1kDyn = api.stepFrames(1, 0.016), gl1kDyn = window.__GL_PROBE__.snap();

      api.setDynamicRotation(false); api.setViewMode('pbr'); api.setCount(2000); api.setSrpEnabled(true);
      api.stepFrames(2, 0.016);
      window.__GL_PROBE__.reset();
      const s2kOn = api.stepFrames(1, 0.016), gl2kOn = window.__GL_PROBE__.snap();

      api.setSrpEnabled(false);
      window.__GL_PROBE__.reset();
      const s2kOff = api.stepFrames(1, 0.016), gl2kOff = window.__GL_PROBE__.snap();
      api.setSrpEnabled(true);

      const memSnaps = [];
      for (let r = 0; r < 4; r += 1) {
        api.setCount(240); api.setCount(1000); api.setCount(2000);
        memSnaps.push(api.setCount(1000).threeMemory);
      }
      api.setCameraPreset('hero_closeup');
      api.setCameraPreset('plaza_overview');
      api.dispose();
      return { s1kOn, gl1kOn, s1kOff, gl1kOff, s1kDyn, gl1kDyn, s2kOn, gl2kOn, s2kOff, gl2kOff, memSnaps, apiAfter: typeof window.__FT_SRP_STATUES_API__ };
    })()`);

    const net1 = cdp.collectNet(evStart1);
    assert.deepEqual(net1.errors, [], `商业模式控制台/运行期报错: ${JSON.stringify(net1.errors)}`);
    assert.deepEqual(net1.httpBad, [], `商业模式存在 HTTP 错误: ${JSON.stringify(net1.httpBad)}`);

    // 1,000 尊 SRP ON vs OFF 硬件级实证
    assert.equal(res.s1kOn.assetSource, 'ftvm_real_scans');
    assert.equal(res.s1kOn.glError, 0);
    assert.ok(res.s1kOn.pipelineSwitches <= 6, `1,000 SRP ON 雕像切管超标: ${res.s1kOn.pipelineSwitches}`);
    assert.ok(res.gl1kOn.useProgramTransitions <= 9, `1,000 SRP ON 硬件 gl.useProgram 超标: ${res.gl1kOn.useProgramTransitions}`);
    assert.ok(res.gl1kOn.drawElementsCalls >= res.s1kOn.visibleStatues, `非真逐物 DrawCall: gl.drawElements=${res.gl1kOn.drawElementsCalls}`);
    assert.ok(res.gl1kOn.drawElementsInstancedCalls <= 2, `禁止雕像伪装 Instancing: instanced=${res.gl1kOn.drawElementsInstancedCalls}`);
    assert.equal(res.s1kOn.dirtyUploadBytes, 0);
    assert.equal(res.gl1kOn.bufferSubDataCalls, 0);
    assert.ok(res.gl1kOff.useProgramTransitions >= 500, `1,000 SRP OFF 应触发数百次硬件切管: ${res.gl1kOff.useProgramTransitions}`);
    assert.ok(res.gl1kOff.bufferSubDataCalls >= 500, `1,000 SRP OFF 应触发逐物上传: ${res.gl1kOff.bufferSubDataCalls}`);

    // 10% 动态旋转合并脏段实证
    assert.ok(res.s1kDyn.dirtyRangeCount >= 1 && res.s1kDyn.dirtyRangeCount <= 2, `10% 动态应合并为 <=2 脏段: ${res.s1kDyn.dirtyRangeCount}`);
    assert.ok(res.gl1kDyn.bufferSubDataCalls >= 1 && res.gl1kDyn.bufferSubDataCalls <= 2);
    assert.equal(res.s1kDyn.dirtyUploadBytes, res.s1kDyn.dynamicCount * res.s1kDyn.slotStrideBytes);

    // 2,000 尊 SRP ON vs OFF 硬件级实证
    assert.equal(res.s2kOn.glError, 0);
    assert.ok(res.s2kOn.pipelineSwitches <= 6);
    assert.ok(res.gl2kOn.useProgramTransitions <= 9);
    assert.ok(res.gl2kOn.drawElementsCalls >= res.s2kOn.visibleStatues);
    assert.equal(res.s2kOn.dirtyUploadBytes, 0);
    assert.equal(res.gl2kOn.bufferSubDataCalls, 0);
    assert.ok(res.gl2kOff.useProgramTransitions >= 1000, `2,000 SRP OFF 应触发上千次硬件切管: ${res.gl2kOff.useProgramTransitions}`);

    // 4 轮重建显存 +0/+0/+0 与 dispose()
    const [m0, , , m3] = res.memSnaps;
    assert.equal(m3.geometries - m0.geometries, 0, '4 轮重建 geometries 非 +0');
    assert.equal(m3.textures - m0.textures, 0, '4 轮重建 textures 非 +0');
    assert.equal(m3.programs - m0.programs, 0, '4 轮重建 programs 非 +0');
    assert.equal(m3.programDelta, 0, 'programDelta 必须为 0');
    assert.equal(res.apiAfter, 'undefined', 'dispose() 必须清除全局 API 句柄');

    // 2) --no-commercial 零 .ftvm 请求 & 零 404 程序化降级实证
    const evStart2 = cdp.events.length;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${nocomm.port}/examples/v1130-ft-srp-batcher-statues-demo.html` });
    let ready2 = false;
    for (let i = 0; i < 150; i += 1) {
      ready2 = await cdp.evalJs('Boolean(window.__FT_SRP_STATUES_API__?.ready)');
      if (ready2) break;
      await sleep(100);
    }
    assert.equal(ready2, true, '--no-commercial 下 v1130 未就绪');
    const nc = await cdp.evalJs(`(() => {
      const api = window.__FT_SRP_STATUES_API__;
      api.stepFrames(2, 0.016);
      window.__GL_PROBE__.reset();
      const st = api.stepFrames(1, 0.016), gl = window.__GL_PROBE__.snap();
      api.dispose();
      return { st, gl, apiAfter: typeof window.__FT_SRP_STATUES_API__ };
    })()`);
    const net2 = cdp.collectNet(evStart2);
    const commercialReqs = net2.reqUrls.filter((u) => /\.ftvm(\?|$)/i.test(u) || /\/shared-assets\//i.test(u));
    assert.equal(nc.st.assetSource, 'procedural_fallback');
    assert.deepEqual(commercialReqs, [], `--no-commercial 禁止发起商业资产请求: ${JSON.stringify(commercialReqs)}`);
    assert.deepEqual(net2.httpBad, [], `--no-commercial 存在 HTTP 错误: ${JSON.stringify(net2.httpBad)}`);
    assert.deepEqual(net2.errors, [], `--no-commercial 控制台报错: ${JSON.stringify(net2.errors)}`);
    assert.ok(nc.st.pipelineSwitches <= 6 && nc.gl.useProgramTransitions <= 9);
    assert.ok(nc.gl.drawElementsCalls >= nc.st.visibleStatues);
    assert.equal(nc.gl.bufferSubDataCalls, 0);
    assert.equal(nc.st.glError, 0);
    assert.equal(nc.apiAfter, 'undefined');
  } finally {
    await cdp.close();
    try { comm.srv.kill(); } catch (err) { console.error(err); }
    try { nocomm.srv.kill(); } catch (err) { console.error(err); }
  }
});
