// Decision142BloomAndSoaVisualizerQaE2E.test.mjs — 决策 #142 Wave 2 (T-20261229-028) FTEngineQA 红军白盒回归 + 实机 Dawn WebGPU SimpleBloom & GO↔SoA 透视界面终验（<=380L）。
// 严守：绝不触碰或关闭人类 Chrome！仅启动独立隔离 --user-data-dir 无头子进程并在 finally 先优雅 Browser.close 回收。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import { createWebGpuSimpleBloomPass, createWebGpuSimpleDofPass } from '../foundation/post-process/index.js';
import { DenseSoAStore, createFtSceneGraphWorld, createFtComponentRegistry, createFtSceneTransactionBus } from '../foundation/scene-graph/index.js';
import { createEditorPanelWindowManager } from '../editor/EditorPanelWindowManager.js';
import { SOA_MEMORY_POOL_TABS, inspectSoaPoolSnapshot, createFtEcsSoaMemoryInspectorPanel } from '../editor/FtEcsSoaMemoryInspectorPanel.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd142-bloom-soa-verify');

const findFreePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); });
function findIsolatedBrowserExe() {
  const envPath = process.env.CHROME_PATH ? String(process.env.CHROME_PATH).trim() : '';
  if (envPath && fs.existsSync(envPath)) return envPath;
  for (const r of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)) {
    for (const sub of [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']]) { const p = path.join(r, ...sub); if (fs.existsSync(p)) return p; }
  }
  return null;
}
async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now(); let lastErr = null;
  while (Date.now() - t0 < timeoutMs) { try { if ((await fetch(url)).ok) return; } catch (err) { lastErr = err; } await new Promise((r) => setTimeout(r, 120)); }
  throw new Error(`HTTP timeout: ${url} (${lastErr?.message || 'no response'})`);
}

function createMockWebGpuEnv() {
  globalThis.GPUBufferUsage ||= { UNIFORM: 0x40, COPY_DST: 0x08 };
  globalThis.GPUTextureUsage ||= { STORAGE_BINDING: 0x08, TEXTURE_BINDING: 0x04, COPY_DST: 0x02 };
  let liveTex = 0, liveBuf = 0, bgCalls = 0;
  const pass = { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, draw() {}, end() {} };
  const encoder = { beginComputePass: () => pass, beginRenderPass: () => pass };
  const device = {
    createShaderModule: ({ code }) => ({ code }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createSampler: () => ({ linear: true }),
    createBindGroup: () => { bgCalls += 1; return { id: bgCalls }; },
    createBuffer: ({ size }) => { liveBuf += 1; let d = false; return { size, destroy() { if (!d) { d = true; liveBuf -= 1; } } }; },
    createTexture: ({ size }) => { liveTex += 1; let d = false; return { size, createView: () => ({ size }), destroy() { if (!d) { d = true; liveTex -= 1; } } }; },
    queue: { writeBuffer() {}, writeTexture() {} },
  };
  return { device, encoder, get liveTex() { return liveTex; }, get liveBuf() { return liveBuf; }, get bgCalls() { return bgCalls; }, resetBg() { bgCalls = 0; } };
}

function createMiniDom() {
  const byId = new Map();
  const mkNode = (tag) => {
    const listeners = new Map(), classes = new Set();
    const node = {
      tagName: String(tag).toUpperCase(), id: '', className: '', textContent: '', title: '', type: '',
      dataset: {}, style: {}, children: [], parentElement: null,
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, f) => { const on = f === undefined ? !classes.has(c) : Boolean(f); if (on) classes.add(c); else classes.delete(c); return on; },
        contains: (c) => classes.has(c),
      },
      appendChild(ch) { if (ch) { ch.parentElement = node; node.children.push(ch); if (ch.id) byId.set(ch.id, ch); } return ch; },
      append(...chs) { chs.forEach((c) => node.appendChild(c)); },
      replaceChildren(...chs) { node.children.forEach((c) => { c.parentElement = null; }); node.children = []; node.append(...chs); },
      remove() { if (node.parentElement) { node.parentElement.children = node.parentElement.children.filter((x) => x !== node); node.parentElement = null; } },
      addEventListener(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); },
      removeEventListener(ev, fn) { listeners.get(ev)?.delete(fn); },
      trigger(ev, p = {}) { for (const fn of [...(listeners.get(ev) || [])]) fn({ currentTarget: node, target: node, ...p }); },
    };
    return node;
  };
  const head = mkNode('head'), body = mkNode('body');
  const walk = (n, out = []) => { out.push(n); for (const c of n.children) walk(c, out); return out; };
  return { doc: { head, body, createElement: mkNode, getElementById: (id) => byId.get(id) || null }, body, walk };
}

class QaCdp {
  constructor(wsUrl) {
    this.id = 1; this.pending = new Map(); this.consoleErrors = []; this.gpuWarnings = []; this.pageErrors = []; this.httpErrors = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error))); else res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') this.pageErrors.push(m.params?.exceptionDetails?.text || 'exception');
      else if (m.method === 'Console.messageAdded') {
        if (m.params?.message?.level === 'error') this.consoleErrors.push(m.params.message.text || 'console.error');
        else if (m.params?.message?.level === 'warning' && /webgpu|dawn|validation|wgpu/i.test(m.params.message.text || '')) this.gpuWarnings.push(m.params.message.text);
      } else if (m.method === 'Network.responseReceived' && Number(m.params?.response?.status || 0) >= 400) {
        this.httpErrors.push(`${m.params.response.status} ${m.params?.response?.url || ''}`);
      }
    });
  }
  send(method, params = {}) { const id = this.id++; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error'); return r.result?.value; }
  close() { try { this.ws.close(); } catch (err) { console.debug?.('[d142-qa] ws close:', err?.message || err); } }
}

test('D142-QA-01 [P0]: 靶点A — SimpleBloom/DoF applyConfig 防 undefined→NaN 与合法 0 保护 + 4轮奇偶变分辨率 +0/+0 + 双高清图留档', () => {
  const env = createMockWebGpuEnv();
  const reg = createFtConfigRegistry({ logger: { info: () => {}, warn: () => {} } });
  const bloom = createWebGpuSimpleBloomPass({ device: env.device, configRegistry: reg, enabled: true, intensity: 1.36, threshold: 0.50, softKnee: 0.45, bloomClamp: 1.00 });

  // 1) 部分配置更新仅传 threshold：intensity/softKnee/bloomClamp/scatter 绝不得变 NaN 或被重置
  bloom.applyConfig({ threshold: 0.62 }, false);
  let st = bloom.getStats();
  assert.ok(Number.isFinite(st.intensity) && Math.abs(st.intensity - 1.36) < 1e-6, `未传 intensity 不得变 NaN: ${st.intensity}`);
  assert.ok(Math.abs(st.threshold - 0.62) < 1e-6 && Math.abs(st.softKnee - 0.45) < 1e-6 && Math.abs(st.bloomClamp - 1.00) < 1e-6);

  // 2) 合法 0 与非法 NaN/undefined 边界保护
  bloom.applyConfig({ intensity: 0, threshold: 0, softKnee: 0, bloomClamp: 0, scatter: 0 }, false);
  st = bloom.getStats();
  assert.equal(st.intensity, 0, '合法 intensity=0 必须精确生效');
  assert.equal(st.threshold, 0.2);
  assert.equal(st.softKnee, 0.05);
  assert.equal(st.bloomClamp, 0.5);
  assert.equal(st.scatter, 0.1);
  bloom.setIntensity(undefined); bloom.setIntensity(NaN);
  assert.equal(bloom.getStats().intensity, 0, 'setIntensity 传入 undefined/NaN 须保留原值防 NaN');
  bloom.dispose();

  // 3) SimpleDoF 部分配置更新不覆写 mode / tapCount 为 0
  const dof = createWebGpuSimpleDofPass({ device: env.device, configRegistry: reg, enabled: true, mode: 2, tapCount: 6, maxBlurPx: 5.0 });
  dof.applyConfig({ maxBlurPx: 7.5 }, false);
  assert.equal(dof.getStats().mode, 2, 'SimpleDoF 部分更新不得误将 mode 清零');
  assert.equal(dof.getStats().tapCount, 6, 'SimpleDoF 部分更新不得误将 tapCount 清零');
  assert.equal(dof.getStats().maxBlurPx, 7.5);
  dof.dispose();

  // 4) 4 轮含奇偶宽高变分辨率（1921x1081 -> 3840x2160 -> 1440x810 -> 641x363）严格 +0/+0
  const hdrA = { id: 'a' }, hdrB = { id: 'b' };
  for (let r = 0; r < 4; r += 1) {
    const bp = createWebGpuSimpleBloomPass({ device: env.device, configRegistry: reg, enabled: true });
    for (const [w, h] of [[1921, 1081], [3840, 2160], [1440, 810], [641, 363]]) {
      assert.equal(bp.encode(env.encoder, { width: w, height: h, hdrSrcView: hdrA, hdrDstView: hdrA, inPlaceAdditive: true }), 'in_place');
      assert.equal(bp.encode(env.encoder, { width: w, height: h, hdrSrcView: hdrA, hdrDstView: hdrB, inPlaceAdditive: false }), true);
    }
    bp.dispose();
  }
  assert.equal(env.liveTex, 0, '4 轮奇偶变分辨率后 GPUTexture 须严格归零');
  assert.equal(env.liveBuf, 0, '4 轮奇偶变分辨率后 GPUBuffer 须严格归零');
  assert.equal(reg.listenerCount, 0, '4 轮销毁后监听器须严格归零');

  // 5) 代码卫生与双 1440x810 高清留档图核验
  for (const [rel, maxL] of [
    ['foundation/post-process/WebGpuSimplePostPasses.js', 415],
    ['foundation/post-process/WebGpuSimplePostShaders.js', 320],
    ['foundation/post-process/SimpleBloomPyramidMath.js', 160],
    ['editor/FtEcsSoaMemoryInspectorPanel.js', 360],
    ['editor/FtEcsSoaMemorySnapshot.js', 175],
  ]) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= maxL, `${rel} 超出 ${maxL}L 上限`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(/(?:file:\/\/\/[A-Za-z]:|[A-Za-z]:\\)/.test(src), false, `${rel} 含硬编码盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 含 .innerHTML`);
  }
  assert.ok(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).length <= 380, 'QA 测试超出 380L');
  for (const fn of ['01_v0920_simplebloom_far_golden_buddha_smooth.png', '02_v1100_go_vs_soa_memory_visualizer.png']) {
    const p = path.join(VERIFY_DIR, fn);
    assert.ok(fs.existsSync(p), `缺少高清留档图: ${fn}`);
    const buf = fs.readFileSync(p);
    assert.ok(buf.length > 100000 && buf.readUInt32BE(16) >= 1440 && buf.readUInt32BE(20) >= 810, `${fn} 规格不足`);
  }
});

test('D142-QA-02 [P0]: 靶点B — setLiveRefresh UI同步 + 小容量16B对齐精确分量数 + 4轮10池/swap-remove/Ctrl+Z +0/+0 + --release 0 B', async () => {
  const tinyStore = new DenseSoAStore({ flagU8: { type: 'u8', components: 1, defaultValue: 1 }, pairU16: { type: 'u16', components: 2, defaultValue: [3, 7] }, vec3F32: { type: 'f32', components: 3, defaultValue: [1, 2, 3] } }, { initialCapacity: 3, initialSparseCapacity: 8 });
  tinyStore.allocate(1);
  const tinySnap = inspectSoaPoolSnapshot({ transformStore: { denseStore: tinyStore }, findByEntityId: () => ({ id: 'tiny_go', name: 'TinyGo' }) }, 'Transform');
  assert.equal(tinySnap.all16ByteAligned, true);
  assert.deepEqual(tinySnap.columns.map((c) => [c.name, c.components]), [['flagU8', 1], ['pairU16', 2], ['vec3F32', 3]]);

  const dom = createMiniDom(), registry = createFtComponentRegistry();
  const world = createFtSceneGraphWorld({ worldName: 'D142SoaQaWorld', isEditMode: true });
  const bus = createFtSceneTransactionBus({ world, registry });
  for (let i = 0; i < 4; i += 1) {
    const go = world.createGameObject({ id: `go_${i}`, name: `Unit_${i}`, position: [i * 2, 1, 0] });
    go.addComponent(registry.instantiate('FtMeshRenderer', { color: '#38bdf8', roughness: 0.2 + i * 0.1 }).component);
    go.addComponent(registry.instantiate('FtCollider', { shape: 'box' }).component);
    if (i === 0) for (const [t, p] of [['FtLightComponent', { intensity: 10 }], ['FtCameraComponent', { fovDeg: 55 }], ['FtAudioSource', { volume: 0.7 }], ['FtAnimator', { clipName: 'Idle' }], ['FtParticleEmitter', { emitRate: 20 }], ['FtRenderTrackBridgeComponent', { instanceCount: 16 }], ['FtGiVolume', { priority: 4 }]]) go.addComponent(registry.instantiate(t, p).component);
  }
  const wm = createEditorPanelWindowManager({ persistLayout: false });
  for (let r = 0; r < 4; r += 1) {
    const panel = createFtEcsSoaMemoryInspectorPanel({ world, bus, registry, windowManager: wm, documentObject: dom.doc, defaultOpen: true, liveRefreshIntervalMs: 500 });
    const liveBtn = dom.walk(panel.rootElement).find((n) => n.tagName === 'BUTTON' && n.textContent.includes('实时采样'));
    assert.ok(liveBtn);
    panel.setLiveRefresh(false); assert.equal(liveBtn.textContent, '⏸ 实时采样: OFF'); assert.equal(liveBtn.classList.contains('active'), false);
    panel.setLiveRefresh(true); assert.equal(liveBtn.textContent, '🔄 实时采样: ON'); assert.equal(liveBtn.classList.contains('active'), true);
    for (const tab of SOA_MEMORY_POOL_TABS) { panel.setActivePool(tab.type); assert.equal(panel.getSnapshot().pool.all16ByteAligned, true); }
    panel.setActivePool('FtMeshRenderer');
    const ev = panel.triggerSwapRemoveDemo();
    assert.ok(ev && ev.countAfter === ev.countBefore - 1 && bus.undo().ok && world.objectCount === 4);
    panel.dispose();
  }
  assert.equal(dom.body.children.length, 0, '4 轮 dispose 后 body 残留 DOM 须为 0');
  wm.dispose?.(); world.dispose();

  // 3) 跨仓 WebBundlePackager + ReleaseBundleAuditor 实证双编辑器文件 --release 0 B 物理剥离
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRel = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d142-rel-'));
  try {
    const src = path.join(tmpRel, 'game'), out = path.join(tmpRel, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d142-release');\n");
    for (const f of ['FtEcsSoaMemoryInspectorPanel.js', 'FtEcsSoaMemorySnapshot.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(src, 'FTEngine', 'editor', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: {
        projectId: 'd142-soa-strip', productName: 'FTEngine D142 Audit', appIdentifier: 'com.feitu.d142audit',
        version: '0.11.2.0', semverVersion: '0.11.2', commercialMode: 'no-commercial',
        entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 失败: ${JSON.stringify(audit.violations || audit.errors)}`);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor', 'FtEcsSoaMemoryInspectorPanel.js')), false);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor', 'FtEcsSoaMemorySnapshot.js')), false);
  } finally {
    fs.rmSync(tmpRel, { recursive: true, force: true });
  }
});

test('D142-QA-03 [P0]: 隔离无头 Chromium 实机 Dawn WebGPU — v0920 SimpleBloom 同参 0-BindGroup/<=0.25ms/0告警 + v1100 GO↔SoA 联动与 0 404', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行真实 WebGPU 实机验收');
  const devPort = await findFreePort(), cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d142-e2e-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let browserProc = null, cdp = null;
  try {
    const urlV0920 = `http://127.0.0.1:${devPort}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html`;
    await waitHttpOk(urlV0920);
    browserProc = spawn(browserExe, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1440,810', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: 'ignore' });

    let wsUrl = null;
    for (let i = 0; i < 60; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const pg = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (pg) { wsUrl = pg.webSocketDebuggerUrl; break; }
      } catch (err) { console.debug?.('[d142-qa] wait cdp:', err?.message || err); }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.ok(wsUrl, '无法连接隔离无头浏览器 CDP');

    cdp = new QaCdp(wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 810, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__BG_COUNT__ = 0; window.__GPU_ERRORS__ = [];
        if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype?.createBindGroup) {
          const orig = GPUDevice.prototype.createBindGroup;
          GPUDevice.prototype.createBindGroup = function(...a) { window.__BG_COUNT__ += 1; return orig.apply(this, a); };
        }
        if (typeof GPUAdapter !== 'undefined' && GPUAdapter.prototype?.requestDevice) {
          const origReq = GPUAdapter.prototype.requestDevice;
          GPUAdapter.prototype.requestDevice = async function(...a) {
            const dev = await origReq.apply(this, a);
            dev.addEventListener?.('uncapturederror', (ev) => window.__GPU_ERRORS__.push(ev?.error?.message || String(ev)));
            return dev;
          };
        }
      })();`,
    });

    // 1) v0920 实机验真 SimpleBloom 人类同参 (1.36 / 0.50 / 0.45 / 1.00)
    await cdp.send('Page.navigate', { url: urlV0920 });
    let ready920 = false;
    for (let i = 0; i < 200; i += 1) {
      const ok = await cdp.eval(`Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`);
      if (ok) { ready920 = true; break; }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready920, true, 'v0920 未在超时前就绪');
    const waitFrames = (n) => cdp.eval(`new Promise((r) => { let i = 0; const f = () => { if (++i >= ${n}) r(true); else requestAnimationFrame(f); }; requestAnimationFrame(f); })`);

    await cdp.eval(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      api.setSimpleBloomEnabled(true); api.inspectPostEffect('simple_bloom');
      const setP = (k, v) => { for (const inp of document.querySelectorAll('input[type="range"], input[type="number"]')) { const row = inp.closest('div'); if (row && (row.textContent || '').startsWith(k)) { if (inp.type === 'range') { if (Number(inp.max) < v) inp.max = String(Math.max(2, v)); inp.step = '0.01'; } inp.value = String(v); inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true })); return; } } };
      setP('intensity', 1.36); setP('threshold', 0.50); setP('softKnee', 0.45); setP('bloomClamp', 1.00);
      api.setCameraPose([-4, 8.5, -86], 58, 0.14, 0.15);
    })()`);
    await waitFrames(18);
    await cdp.eval(`window.__BG_COUNT__ = 0;`);
    await waitFrames(25);
    const m920 = await cdp.eval(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      return { bg25: window.__BG_COUNT__, bloom: api.getPostEffectsStats().bloom, passMs: api.getPerPassGpuTimings(), gpuErr: window.__GPU_ERRORS__ || [] };
    })()`);
    assert.equal(m920.bg25, 0, `v0920 SimpleBloom 稳态 25 帧 createBindGroup 须为 0，实测 ${m920.bg25}`);
    assert.equal(m920.bloom.pyramidLevels, 4);
    assert.ok(Math.abs(m920.bloom.intensity - 1.36) < 1e-3 && Math.abs(m920.bloom.threshold - 0.50) < 1e-3);
    assert.deepEqual(m920.gpuErr, []);
    if (m920.passMs?.supported && m920.passMs.rawBuckets?.simple_bloom > 0) {
      assert.ok(m920.passMs.rawBuckets.simple_bloom <= 0.25, `simple_bloom 硬件耗时须 <= 0.25ms，实测 ${m920.passMs.rawBuckets.simple_bloom}ms`);
    }
    assert.deepEqual(cdp.consoleErrors, []); assert.deepEqual(cdp.gpuWarnings, []); assert.deepEqual(cdp.pageErrors, []);

    // 2) v1100 实机 --no-commercial 零 404 + GO↔SoA 内存透视 + swap-remove + Ctrl+Z 无损还原
    cdp.consoleErrors = []; cdp.pageErrors = []; cdp.httpErrors = [];
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${devPort}/examples/v1100-data-driven-gameobject-editor-demo.html?noCommercial=1` });
    let ready1100 = false;
    for (let i = 0; i < 120; i += 1) {
      if (await cdp.eval(`Boolean(window.__FT_V1100_API__?.soaMemoryInspector)`)) { ready1100 = true; break; }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.equal(ready1100, true, 'v1100 未在超时前就绪');
    const r1100 = await cdp.eval(`(() => {
      const api = window.__FT_V1100_API__, p = api.soaMemoryInspector;
      p.open(); p.setActivePool('FtMeshRenderer');
      p.setLiveRefresh(false);
      const lb = [...p.rootElement.querySelectorAll('button')].find((b) => b.textContent.includes('实时采样'));
      const offOk = lb?.textContent === '⏸ 实时采样: OFF' && !lb.classList.contains('active');
      p.setLiveRefresh(true);
      const onOk = lb?.textContent === '🔄 实时采样: ON' && lb.classList.contains('active');
      const before = p.getSnapshot().pool.count;
      const ev = p.triggerSwapRemoveDemo();
      const after = p.getSnapshot().pool.count;
      const undoOk = api.bus.undo().ok;
      const restored = p.getSnapshot().pool.count;
      return { offOk, onOk, before, after, evOk: Boolean(ev && ev.tailNewDense === ev.removedFromDense), undoOk, restored };
    })()`);
    assert.equal(r1100.offOk, true); assert.equal(r1100.onOk, true); assert.equal(r1100.evOk, true);
    assert.equal(r1100.after, r1100.before - 1); assert.equal(r1100.undoOk, true); assert.equal(r1100.restored, r1100.before);
    assert.deepEqual(cdp.consoleErrors, []); assert.deepEqual(cdp.pageErrors, []); assert.deepEqual(cdp.httpErrors, []);
  } finally {
    if (cdp) { try { await cdp.send('Browser.close'); } catch (err) { console.debug?.('[d142-qa] Browser.close:', err?.message || err); } cdp.close(); }
    try { browserProc?.kill(); } catch (err) { console.debug?.('[d142-qa] browserProc.kill:', err?.message || err); }
    try { devProc?.kill(); } catch (err) { console.debug?.('[d142-qa] devProc.kill:', err?.message || err); }
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (err) { console.debug?.('[d142-qa] rmSync:', err?.message || err); }
  }
});
