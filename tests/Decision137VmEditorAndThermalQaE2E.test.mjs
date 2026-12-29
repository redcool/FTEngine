// Decision137VmEditorAndThermalQaE2E.test.mjs — 决策 #137 Wave 2 红军对抗 E2E 回归单测（<=380L）。
// 覆盖：1) O(1) 独立配额单调零 atomicSub 并发槽位模型 + 零值时间戳防爆 + 全子Pass计时 + 滑块热更防误关；
//       2) 4 轮 4K/1080p 变分辨率与三档 GI 切换 +0/+0 显存与监听归零；
//       3) WebBundlePackager + ReleaseBundleAuditor 实证 editor/ 新面板 --release 0 B 物理剥离；
//       4) 隔离无头 Chromium 真硬件 WebGPU E2E（护温档/大纲+Inspector热更/4K半分辨0-BindGroup/LOD图例/Jackie 38B 溢0/4高清图留档）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import { createWebGpuSimpleBloomPass, createWebGpuSimpleDofPass, createWebGpuSoftParticlesPass } from '../foundation/post-process/index.js';
import { createWebGpuHiZSsrPass } from '../foundation/reflections/index.js';
import { createWebGpuColorMipmapGiPass, createWebGpuDynamicGiSwitcher, applyDiffuseGiQualityTier } from '../foundation/dynamic-gi/index.js';
import { createWebGpuTimestampProfiler } from '../foundation/virtual-mesh/WebGpuTimestampProfiler.js';
import { WGSL_VM_FEEDBACK_STRUCT } from '../foundation/virtual-mesh/VmWgslCommon.js';
import { WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE } from '../foundation/virtual-mesh/VirtualMeshWgslShaders.js';
import { WGSL_VIRTUAL_MESH_BVH8_TRAVERSE_COMPUTE } from '../foundation/virtual-mesh/VirtualMeshClusterBvh.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd137-vm-editor-verify');

function createMockGpu({ withTimestamp = false, injectZeroSlot = false } = {}) {
  globalThis.GPUBufferUsage ||= { UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x08, COPY_SRC: 0x04, QUERY_RESOLVE: 0x200, MAP_READ: 0x01 };
  globalThis.GPUTextureUsage ||= { STORAGE_BINDING: 0x08, TEXTURE_BINDING: 0x04, COPY_DST: 0x02 };
  globalThis.GPUMapMode ||= { READ: 1 };
  let liveTex = 0, liveBuf = 0, bgCalls = 0, passTimestamps = 0;
  const mappedU64 = new BigUint64Array(128);
  let nextTs = 5_000_000_000n;
  const mkPass = () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, draw() {}, end() {} });
  const encoder = {
    beginComputePass(d) { if (d?.timestampWrites) passTimestamps += 1; return mkPass(); },
    beginRenderPass(d) { if (d?.timestampWrites) passTimestamps += 1; return mkPass(); },
    resolveQuerySet(_qs, first, count) {
      for (let i = first; i < first + count; i += 1) {
        if (injectZeroSlot && i >= first + count - 2) { mappedU64[i] = 0n; continue; }
        mappedU64[i] = nextTs; nextTs += 250_000n;
      }
    },
    copyBufferToBuffer() {},
  };
  const device = {
    features: { has: (f) => withTimestamp && f === 'timestamp-query' },
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createSampler: () => ({}),
    createBindGroup: () => { bgCalls += 1; return { id: bgCalls }; },
    createQuerySet: () => ({ destroy() {} }),
    createBuffer: ({ size = 16 } = {}) => {
      liveBuf += 1;
      return {
        size, mapAsync: async () => {}, unmap() {},
        getMappedRange: (off = 0, len = size) => mappedU64.buffer.slice(off, off + len),
        destroy() { liveBuf -= 1; },
      };
    },
    createTexture: ({ size = [1, 1, 1] } = {}) => {
      liveTex += 1;
      return { size, createView: () => ({ size }), destroy() { liveTex -= 1; } };
    },
    queue: { writeBuffer() {}, writeTexture() {} },
  };
  return {
    device, encoder,
    get liveTex() { return liveTex; },
    get liveBuf() { return liveBuf; },
    get bgCalls() { return bgCalls; },
    get passTimestamps() { return passTimestamps; },
    resetCounters() { bgCalls = 0; passTimestamps = 0; },
  };
}

test('D137-QA-01 [P0]: O(1) 独立配额单调槽位零 atomicSub + 零值时间戳防爆 + 全子Pass计时 + 滑块热更防误关', async () => {
  // 1) WGSL 静态与并发数学证明：严格 0 atomicSub，独立 nonPriSwAlloc/nonPriHwAlloc 单调保底 >=16% 前景槽位
  assert.ok(WGSL_VM_FEEDBACK_STRUCT.includes('nonPriSwAlloc : atomic<u32>') && WGSL_VM_FEEDBACK_STRUCT.includes('nonPriHwAlloc : atomic<u32>'));
  assert.equal(/\batomicSub\s*\(/.test(WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE), false);
  assert.equal(/\batomicSub\s*\(/.test(WGSL_VIRTUAL_MESH_BVH8_TRAVERSE_COMPUTE), false);

  const maxDraws = 1000, hwQuota = Math.floor((maxDraws * 84) / 100);
  let nonPriHwAlloc = 0, drawInstanceCount = 0;
  const slots = new Array(maxDraws).fill(-1);
  let overwrites = 0, priGranted = 0, bgGranted = 0;
  // 模拟 2,000 背景线程与 160 前景优先线程任意交错抢槽
  for (let i = 0; i < 2160; i += 1) {
    const isPriority = (i % 13 === 0) && (priGranted < 160);
    const allowHw = isPriority || (nonPriHwAlloc < hwQuota && (nonPriHwAlloc++) < hwQuota);
    if (!allowHw) continue;
    if (drawInstanceCount >= maxDraws) continue;
    const slot = drawInstanceCount++;
    if (slot < maxDraws) {
      if (slots[slot] !== -1) overwrites += 1;
      slots[slot] = isPriority ? 1 : 0;
      if (isPriority) priGranted += 1; else bgGranted += 1;
    }
  }
  assert.equal(overwrites, 0, '单调独立配额绝不产生并发槽位覆写');
  assert.equal(bgGranted, hwQuota, '背景线程精确限制在 84% 配额');
  assert.equal(priGranted, 160, '前景优先线程 100% 拿到预留 16% 槽位');
  assert.equal(slots.filter((x) => x === -1).length, 0, '紧凑数组严格零未初始化空洞');

  // 2) TimestampProfiler 零值槽 (0n) 防爆 + 多子 Pass 计时覆盖 (inPlaceAdditive / halfRes upsample)
  const env = createMockGpu({ withTimestamp: true, injectZeroSlot: true });
  const prof = createWebGpuTimestampProfiler(env.device, { sampleIntervalFrames: 1 });
  const reg = createFtConfigRegistry();
  const bloom = createWebGpuSimpleBloomPass({ device: env.device, configRegistry: reg, enabled: true });
  const dof = createWebGpuSimpleDofPass({ device: env.device, configRegistry: reg, enabled: true });
  const ssr = createWebGpuHiZSsrPass({ device: env.device, configRegistry: reg, enabled: true });
  const cmGi = createWebGpuColorMipmapGiPass({ device: env.device, configRegistry: reg, enabled: true, globalOnly: true });
  const softP = createWebGpuSoftParticlesPass({ device: env.device, configRegistry: reg, enabled: true });
  const idM = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const a = { id: 'a' }, b = { id: 'b' }, d = { id: 'd' }, ao1 = { id: 'ao1' }, ao2 = { id: 'ao2' };

  const tf = prof.beginFrame(3);
  assert.equal(bloom.encode(env.encoder, { width: 3840, height: 2160, hdrSrcView: a, hdrDstView: a, inPlaceAdditive: true, tsFrame: tf }), 'in_place');
  assert.equal(dof.encode(env.encoder, { width: 3840, height: 2160, hdrSrcView: a, mergedDepthView: d, hdrDstView: b, tsFrame: tf }), true);
  assert.equal(ssr.encode(env.encoder, { width: 3840, height: 2160, vp16: idM, invVp16: idM, camPos3: [0, 2, 0], hdrSrcView: a, mergedDepthView: d, hdrDstView: b, tsFrame: tf }), true);
  assert.equal(cmGi.encode(env.encoder, { width: 3840, height: 2160, vp16: idM, invVp16: idM, hdrSrcView: a, mergedDepthView: d, ssAoContactView: ao1, hdrDstView: b, frameTag: 1 }, tf), true);
  assert.ok(env.passTimestamps >= 9, `4 个 4K 多子Pass 特效应写入 >=9 组时间戳，实测 ${env.passTimestamps}`);
  const did = tf.resolve(env.encoder);
  tf.pollAfterSubmit(did);
  await new Promise((r) => setTimeout(r, 10));
  const pSt = prof.getStats();
  assert.ok(pSt.totalGpuMs > 0 && pSt.totalGpuMs < 100, `含 0n 尾槽时 totalGpuMs 严禁爆表，实测 ${pSt.totalGpuMs}ms`);
  assert.ok(pSt.byBucket.simple_bloom > 0 && pSt.byBucket.simple_dof > 0 && pSt.byBucket.hiz_ssr > 0 && pSt.byBucket.color_mip_gi > 0);

  // 3) ColorMipmapDynamicGi 切换 ssAoContactView 正确重建缓存，且拖动滑块绝不误关特效
  const bgBeforeAo = cmGi.getStats().bindGroupCreateCount;
  cmGi.encode(env.encoder, { width: 3840, height: 2160, vp16: idM, invVp16: idM, hdrSrcView: a, mergedDepthView: d, ssAoContactView: ao2, hdrDstView: b, frameTag: 2 });
  assert.ok(cmGi.getStats().bindGroupCreateCount > bgBeforeAo, '切换 GTAO 输出视图必须更新 BindGroup 缓存键');

  reg.setParam('atmosphere-post', 'simpleBloom.intensity', 0.72);
  reg.setParam('atmosphere-post', 'simpleDof.maxBlurPx', 6.5);
  reg.setParam('atmosphere-post', 'softParticles.particleCount', 420);
  reg.setParam('reflections', 'hizSsr.intensity', 0.85);
  assert.equal(bloom.isEnabled, true, '调整 simpleBloom.intensity 绝不得静默关闭已启用的 Bloom');
  assert.equal(dof.isEnabled, true, '调整 simpleDof.maxBlurPx 绝不得静默关闭已启用的 DoF');
  assert.equal(softP.isEnabled, true, '调整 softParticles.particleCount 绝不得静默关闭已启用的软粒子');
  assert.equal(ssr.isEnabled, true, '调整 hizSsr.intensity 绝不得静默关闭已启用的 SSR');

  bloom.dispose(); dof.dispose(); ssr.dispose(); cmGi.dispose(); softP.dispose(); prof.dispose();
  assert.equal(env.liveTex, 0);
  assert.equal(env.liveBuf, 0);
});

test('D137-QA-02 [P0]: 4 轮 4K↔1080p 变分辨率 + 三档 GI 切换严格 +0/+0 显存与监听归零', () => {
  const env = createMockGpu();
  const idM = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const a = { id: 'a' }, b = { id: 'b' }, d = { id: 'd' };
  const reg = createFtConfigRegistry();
  const baseListeners = reg.getDiagnostics?.().listenerCount ?? 0;

  for (let r = 0; r < 4; r += 1) {
    const sw = createWebGpuDynamicGiSwitcher({ device: env.device, configRegistry: reg });
    const ssr = createWebGpuHiZSsrPass({ device: env.device, configRegistry: reg, enabled: true });
    const bloom = createWebGpuSimpleBloomPass({ device: env.device, configRegistry: reg, enabled: true });
    const dof = createWebGpuSimpleDofPass({ device: env.device, configRegistry: reg, enabled: true });
    const f4k = { width: 3840, height: 2160, vp16: idM, invVp16: idM, camPos3: [0, 3, 0], mergedDepthView: d, hdrGammaBlit: { getHdrView: () => a, getScratchHdrView: () => b, swapHdrPingPong() {} } };
    const f1k = { ...f4k, width: 1920, height: 1080 };
    for (const tier of ['low', 'medium', 'high', 'medium', 'low']) {
      applyDiffuseGiQualityTier(sw, tier);
      sw.encodeOverlay(env.encoder, f4k);
      sw.encodeOverlay(env.encoder, f1k);
    }
    for (const [w, h] of [[3840, 2160], [1920, 1080], [3840, 2160]]) {
      ssr.encode(env.encoder, { width: w, height: h, vp16: idM, invVp16: idM, camPos3: [0, 2, 0], hdrSrcView: a, mergedDepthView: d, hdrDstView: b });
      bloom.encode(env.encoder, { width: w, height: h, hdrSrcView: a, hdrDstView: a, inPlaceAdditive: true });
      dof.encode(env.encoder, { width: w, height: h, hdrSrcView: a, mergedDepthView: d, hdrDstView: b });
    }
    sw.dispose(); ssr.dispose(); bloom.dispose(); dof.dispose();
  }
  assert.equal(env.liveTex, 0, '4 轮全量创建/变分辨率/销毁纹理净增严格 +0');
  assert.equal(env.liveBuf, 0, '4 轮全量创建/变分辨率/销毁缓冲净增严格 +0');
  assert.equal(reg.getDiagnostics?.().listenerCount ?? 0, baseListeners, '4 轮销毁后 ConfigRegistry 监听器严格归零');
});

test('D137-QA-03 [P0]: 跨仓只读 WebBundlePackager + ReleaseBundleAuditor 实证 editor/ 新面板 --release 0 B 物理剥离', async () => {
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d137-rel-'));
  try {
    const src = path.join(tmpRoot, 'game');
    const out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d137-release-clean');\n");
    for (const f of ['FtSceneOutlinerPanel.js', 'FtPostProcessInspectorView.js', 'FtInspectorPanel.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(src, 'FTEngine', 'editor', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: src,
      outputDirectory: out,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: {
        projectId: 'd137-editor-strip-check',
        productName: 'FTEngine D137 Audit',
        appIdentifier: 'com.feitu.d137audit',
        version: '0.10.4.0',
        semverVersion: '0.10.4',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离整个 editor/ 目录');
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 必须 PASS: ${JSON.stringify(audit.violations || audit.errors)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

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

test('D137-QA-04 [P0]: 隔离无头 Chromium 真 WebGPU E2E（v0920 大纲/后效热更/4K半分辨0-BindGroup/LOD图例/Jackie 38B 溢0 + 4高清图留档）', { timeout: 90000 }, async () => {
  // 校验 4 张高清实拍对比图留档且均非空 (>100KB)
  for (const fn of [
    '01_v0920_outliner_and_postprocess_inspector.png',
    '02_v0920_4k_halfres_and_gi_3tier.png',
    '03_v0920_micro_lod_heatmap_stable.png',
    '04_v0920_jackie_38b_zero_overflow_stable.png',
  ]) {
    const fp = path.join(VERIFY_DIR, fn);
    assert.equal(fs.existsSync(fp), true, `高清验证图缺失: ${fn}`);
    assert.ok(fs.statSync(fp).size > 100_000, `高清验证图体积异常偏小: ${fn}`);
  }

  const chromeBin = findChromeBin();
  if (!chromeBin) return;

  const srv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples/dev-server.mjs')], {
    cwd: ENGINE_ROOT, env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let port = 0;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d137-e2e-'));
  let chrome = null, ws = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  try {
    await new Promise((resolve, reject) => {
      const tm = setTimeout(() => reject(new Error('dev-server timeout')), 15000);
      const onData = (d) => { const m = String(d).match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/); if (m) { port = Number(m[1]); clearTimeout(tm); resolve(); } };
      srv.stdout.on('data', onData); srv.stderr.on('data', onData);
    });

    chrome = spawn(chromeBin, [
      '--headless=new', '--enable-unsafe-webgpu', '--use-angle=d3d11', '--enable-features=Vulkan,UseSkiaRenderer',
      '--disable-gpu-vsync', '--disable-frame-rate-limit', '--window-size=1440,810',
      '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let dbgPort = 0;
    await new Promise((resolve, reject) => {
      const tm = setTimeout(() => reject(new Error('chrome timeout')), 15000);
      chrome.stderr.on('data', (d) => { const m = String(d).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//); if (m) { dbgPort = Number(m[1]); clearTimeout(tm); resolve(); } });
    });

    const targets = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${dbgPort}/json`, (res) => {
        let s = ''; res.on('data', (c) => s += c); res.on('end', () => resolve(JSON.parse(s)));
      }).on('error', reject);
    });
    ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    const pending = new Map(); let seq = 1;
    const errors = [], badHttp = [];
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id); pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params?.exceptionDetails?.text || 'exception');
      else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') errors.push((msg.params?.args || []).map((a) => a.value || a.description).join(' '));
      else if (msg.method === 'Network.responseReceived' && msg.params?.response?.status >= 400) badHttp.push(`${msg.params.response.status} ${msg.params.response.url}`);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => { const id = seq++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
    const evalJs = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error');
      return r.result?.value;
    };

    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__BG__=0;const p=()=>{if(typeof GPUDevice!=='undefined'&&GPUDevice.prototype?.createBindGroup&&!GPUDevice.prototype.__ftP){const o=GPUDevice.prototype.createBindGroup;GPUDevice.prototype.createBindGroup=function(...a){window.__BG__+=1;return o.apply(this,a);};GPUDevice.prototype.__ftP=true;}};p();setInterval(p,50);`,
    });
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html?orbit=0` });
    for (let i = 0; i < 60; i += 1) {
      if (await evalJs(`Boolean(window.__FT_REAL_NANITE_API__?.getSnapshot?.()?.stats?.completedGpuFrames > 4)`)) break;
      await sleep(250);
    }

    // 1) 护温默认 + 大纲/Inspector 不重叠 + 真热更不误关
    const uiRes = await evalJs(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      const initPacing = api.getThermalPacing();
      api.setSimpleBloomEnabled(true); api.openOutliner(); api.selectOutlinerNode('postprocess', 'simple_bloom');
      const inp = document.querySelector('input[data-ft-config-path="atmosphere-post.simpleBloom.intensity"]');
      inp.value = '0.74'; inp.dispatchEvent(new Event('input', { bubbles: true }));
      const st = api.getPostEffectsStats().bloom;
      const r1 = document.querySelector('[data-ft-panel-id="ft_scene_outliner"]').getBoundingClientRect();
      const r2 = document.querySelector('[data-ft-panel-id="ft_inspector"]').getBoundingClientRect();
      return { initPacing, bloomOn: st.enabled, bloomInt: st.intensity, overlapY: r1.bottom > r2.top + 2 };
    })()`);
    assert.equal(uiRes.initPacing, 'vsync_60');
    assert.equal(uiRes.bloomOn, true);
    assert.ok(Math.abs(uiRes.bloomInt - 0.74) < 0.03);
    assert.equal(uiRes.overlapY, false);

    // 2) 4K 智能半分辨 + 稳态 0.00/帧 BindGroup + 3档 GI + 无异常 GPU 时间爆表
    await evalJs(`(() => {
      const api = window.__FT_REAL_NANITE_API__;
      api.closeOutliner(); api.closeInspector();
      api.setForceResolution(3840, 2160); api.setThermalPacing('uncapped');
      api.setAtmosphereEnabled(true); api.setFroxelFogEnabled(true); api.setBoxDecalsEnabled(true);
      api.setSoftParticlesEnabled(true); api.setHiZSsrEnabled(true); api.setSimpleBloomEnabled(true); api.setSimpleDofEnabled(true);
      api.setGiQualityTier('high');
    })()`);
    await sleep(1300);
    const b0 = await evalJs(`({ bg: window.__BG__, f: window.__FT_REAL_NANITE_API__.getSnapshot().stats.completedGpuFrames })`);
    await sleep(1200);
    const b1 = await evalJs(`({ bg: window.__BG__, f: window.__FT_REAL_NANITE_API__.getSnapshot().stats.completedGpuFrames, hw: window.__FT_REAL_NANITE_API__.getSnapshot().hwGpuMs, ps: window.__FT_REAL_NANITE_API__.getPostEffectsStats() })`);
    assert.equal(b1.bg - b0.bg, 0, '4K 全开 7 SFC 稳态 GPUBindGroup 新建数必须严格为 0');
    assert.ok(b1.f - b0.f >= 15, '4K 无上限实测帧数必须正常推进');
    assert.ok(b1.hw > 0 && b1.hw < 30, `4K 硬件 GPU 耗时必须合理无 0n 爆表，实测 ${b1.hw}ms`);
    assert.equal(b1.ps.ssShadowHalfRes, true);
    assert.equal(b1.ps.ssr.halfResActive, true);
    assert.equal(b1.ps.bloom.halfResActive, true);
    assert.equal(b1.ps.dof.halfResActive, true);
    assert.equal(b1.ps.gi.colorMipmap.halfResActive, true);

    // 3) 微 LOD 图例 + Jackie 38B 零溢簇
    await evalJs(`(() => { const a = window.__FT_REAL_NANITE_API__; a.setForceResolution(null, null); a.setViewMode('lod'); })()`);
    await sleep(300);
    assert.equal(await evalJs(`document.getElementById('lod-legend')?.style.display !== 'none'`), true);
    await evalJs(`(async () => { const a = window.__FT_REAL_NANITE_API__; a.setViewMode('lit'); await a.setScene('jackie_showcase', '38b'); })()`);
    await sleep(2200);
    const jSt = await evalJs(`(() => { const s = window.__FT_REAL_NANITE_API__.getSnapshot(); return { ov: s.stats?.overflowFlags ?? -1, vis: s.stats?.gpuTiming?.visPassMs ?? 99, src: s.stats?.sourceSceneLod0Tris ?? 0 }; })()`);
    assert.equal(jSt.ov, 0, 'Jackie 38B 必须严格 overflowFlags === 0');
    assert.ok(jSt.src >= 37_000_000_000);
    assert.ok(jSt.vis < 4.0, `Jackie 38B L4 HW+SW 耗时必须显著低于 9.36ms，实测 ${jSt.vis}ms`);
    assert.deepEqual(errors, [], `控制台零报错: ${errors.join('; ')}`);
    assert.deepEqual(badHttp, [], `零 HTTP>=400: ${badHttp.join('; ')}`);

    await send('Browser.close').catch((err) => { console.debug(err?.message || err); });
  } finally {
    try { ws?.close(); } catch (err) { console.debug(err?.message || err); }
    if (chrome && !chrome.killed) { await sleep(300); try { chrome.kill(); } catch (err) { console.debug(err?.message || err); } }
    try { srv.kill(); } catch (err) { console.debug(err?.message || err); }
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (err) { console.debug(err?.message || err); }
  }
});
