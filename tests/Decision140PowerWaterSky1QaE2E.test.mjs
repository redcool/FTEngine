// Decision140PowerWaterSky1QaE2E.test.mjs — 决策 #140 Wave 2 PowerWater 顶/侧水体与 Sky1 云幕三图对标红军 E2E 验收单测（<=380L）。
// 覆盖：1) 靶点 B FtPowerTexturesLoader NoColorSpace/flipY 与 ComputeShaderTools layout 透传回归 + 3 张 >=1440x810 高清留档核验；
//       2) 靶点 C 顶/侧波高 3D 同步精度 <=1e-5m（含 ±2048m 原点漂移）+ 4 轮 PowerTextures/Sky1/Water2 销毁 +0/+0；
//       3) 隔离无头 Chromium 双模（商业 5/5 真源 + --no-commercial 零 /shared-assets/ 请求零 404）0 错误/0 WebGL2&WebGPU 告警 + 双轨热切终验。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createComputeKernelRegistry, dispatchComputeOrFallback } from '../foundation/compute-shader/ComputeShaderTools.js';
import { createFtSky1CloudDome } from '../foundation/atmosphere/FtSky1CloudDome.js';
import { evaluateSharedWaterSurfaceCpu } from '../foundation/water/FtWaterWaveEvalCommon.js';
import { evaluateSideVolumeVertexCpu } from '../foundation/water/FtWaterSideVolumeMesh.js';
import { loadFtPowerTextures } from '../rendering/water/FtPowerTexturesLoader.js';
import { mountFtWater2ToThree } from '../rendering/water/FtWater2ThreeMounter.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERIFY_DIR = path.join(ENGINE_ROOT, 'tmp', 'd140-powerwater-sky1-verify');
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

function readPngInfo(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length > 24 && buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', `非法 PNG: ${filePath}`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
}

function createTrackingMockThree() {
  const counts = { geoC: 0, geoD: 0, matC: 0, matD: 0, texC: 0, texD: 0 };
  class BufferGeometry {
    constructor() { counts.geoC += 1; this.attrs = {}; }
    setAttribute(k, v) { this.attrs[k] = v; }
    setIndex(v) { this.index = v; }
    dispose() { counts.geoD += 1; }
  }
  class SphereGeometry extends BufferGeometry {}
  class ShaderMaterial {
    constructor(o = {}) { counts.matC += 1; this.uniforms = o.uniforms || {}; }
    dispose() { counts.matD += 1; }
  }
  class DataTexture {
    constructor(d, w, h) { counts.texC += 1; this.image = { data: d, width: w, height: h }; this.flipY = false; this.colorSpace = ''; }
    dispose() { counts.texD += 1; }
  }
  class DataArrayTexture extends DataTexture {}
  class Texture {
    constructor(img) { counts.texC += 1; this.image = img; this.flipY = true; this.colorSpace = 'srgb'; }
    dispose() { counts.texD += 1; }
  }
  class Mesh {
    constructor(g, m) { this.geometry = g; this.material = m; this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }; }
  }
  return {
    counts,
    THREE: {
      RepeatWrapping: 1000, LinearFilter: 1006, LinearMipmapLinearFilter: 1008,
      RGBAFormat: 1023, UnsignedByteType: 1009, BackSide: 1, FrontSide: 0, DoubleSide: 2,
      NormalBlending: 1, NoColorSpace: '', GLSL3: '300 es',
      BufferAttribute: class { constructor(a, n) { this.array = a; this.itemSize = n; } },
      Vector2: class { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } },
      Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
      Vector4: class { constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; } },
      Color: class { constructor(r = 0, g = 0, b = 0) { this.r = r; this.g = g; this.b = b; } },
      Matrix4: class { constructor() { this.elements = new Float32Array(16); } multiplyMatrices() { return this; } },
      BufferGeometry, SphereGeometry, ShaderMaterial, DataTexture, DataArrayTexture, Texture, Mesh,
    },
  };
}

function startDevServer(extraArgs = []) {
  return new Promise((resolve, reject) => {
    const srv = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), ...extraArgs], {
      cwd: ENGINE_ROOT, env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const tm = setTimeout(() => { try { srv.kill(); } catch (err) { console.error(err); } reject(new Error('dev-server timeout')); }, 15000);
    const onData = (d) => {
      const m = String(d).match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/);
      if (m) { clearTimeout(tm); resolve({ srv, port: Number(m[1]) }); }
    };
    srv.stdout.on('data', onData);
    srv.stderr.on('data', onData);
  });
}

test('D140-QA-01 [P0]: 靶点 B FtPowerTexturesLoader NoColorSpace/flipY、ComputeShaderTools layout 透传、卫生红线与 3 张高清留档核验', () => {
  const loaderSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering', 'water', 'FtPowerTexturesLoader.js'), 'utf8');
  assert.ok(loaderSrc.includes('tex.flipY = false'), '必须显式设置 tex.flipY = false');
  assert.ok(loaderSrc.includes('THREE.NoColorSpace'), '必须显式设置 THREE.NoColorSpace');
  assert.ok(loaderSrc.includes("imageOrientation: 'none'"), 'createImageBitmap 须指定 imageOrientation: none');

  const opticsSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering', 'water', 'FtWater2OpticalShaders.js'), 'utf8');
  assert.equal(opticsSrc.includes('ftCausticFilament'), false, '禁止残留生硬 Voronoi 网格焦散');

  const budgets = [
    ['foundation/atmosphere/FtSky1CloudDome.js', 320],
    ['foundation/water/FtWaterWaveEvalCommon.js', 170],
    ['foundation/water/FtWaterSideVolumeMesh.js', 280],
    ['rendering/water/FtPowerTexturesLoader.js', 230],
    ['rendering/water/FtWater2OpticalShaders.js', 340],
    ['rendering/water/FtWater2ThreeMounter.js', 400],
    ['examples/water2-benchmark/Water2BenchmarkScene.js', 260],
    ['examples/v1120-ftwater2-crest-fft-and-baked-demo.html', 420],
  ];
  for (const [rel, maxLines] of budgets) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lc = raw.split(/\r?\n/).length;
    assert.ok(lc <= maxLines, `${rel} 超行数预算: ${lc}L > ${maxLines}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false, `${rel} 含空 catch`);
    assert.equal(/\b[A-Za-z]:[\\/]/.test(raw), false, `${rel} 含硬编码盘符`);
    assert.equal(/\.innerHTML\s*=/.test(raw), false, `${rel} 含 .innerHTML`);
  }

  for (const fn of [
    '01_sky1_cloud_dome_compare.png',
    '02_powerwater_top_sparkles_turquoise.png',
    '03_powerwater_side_volume_cutaway.png',
  ]) {
    const fp = path.join(VERIFY_DIR, fn);
    assert.equal(fs.existsSync(fp), true, `高清对标留档图缺失: ${fn}`);
    const info = readPngInfo(fp);
    assert.ok(info.width >= 1440 && info.height >= 810, `${fn} 分辨率不足 1440x810: ${info.width}x${info.height}`);
    assert.ok(info.bytes > 100_000, `${fn} 文件体积过小: ${info.bytes}B`);
  }
});

test('D140-QA-02 [P0]: 顶/侧波高 <=1e-5m（含 ±2048m 原点漂移）+ 4 轮 dispose() +0/+0 + ComputeShaderTools layout 透传', async () => {
  // 1) 顶面 vs 侧面顶缘 wallV=1 跨时刻/波高/大坐标漂移精确同步
  let maxErr = 0;
  for (const originOffset of [[0, 0], [2048, -2048], [-1536, 1024]]) {
    for (const timeSeconds of [0, 3.7, 14.25, 25.8]) {
      for (const waveAmplitude of [0.25, 0.78, 1.35]) {
        for (const [x, z] of [[-19.6, 11.2], [-4.2, 11.2], [18.5, 11.2], [56.0, -24.0]]) {
          const opts = { timeSeconds, waveAmplitude, choppiness: 1.24, originOffset, waterLevelY: 0 };
          const top = evaluateSharedWaterSurfaceCpu(x, z, opts);
          const side = evaluateSideVolumeVertexCpu(x, 1.0, z, { bottomY: -6.6, ...opts });
          const err = Math.hypot(top.worldPos[0] - side.worldPos[0], top.worldPos[1] - side.worldPos[1], top.worldPos[2] - side.worldPos[2]);
          if (err > maxErr) maxErr = err;
        }
      }
    }
  }
  assert.ok(maxErr <= 1e-5, `顶/侧波高误差超标: ${maxErr}m`);

  // 2) 4 轮 PowerTextures + Sky1 + Water2(含 SideVolume) 创建/销毁严格 +0/+0
  const { THREE, counts } = createTrackingMockThree();
  const mockScene = { nodes: new Set(), add(o) { this.nodes.add(o); }, remove(o) { this.nodes.delete(o); } };
  for (let r = 0; r < 4; r += 1) {
    const pack = await loadFtPowerTextures({ THREE, noCommercial: true, fallbackSize: 16 });
    for (const k of Object.keys(pack.textures)) {
      assert.equal(pack.textures[k].flipY, false, `${k} flipY 必须为 false`);
      assert.equal(pack.textures[k].colorSpace, THREE.NoColorSpace, `${k} colorSpace 必须为 NoColorSpace`);
    }
    const sky = createFtSky1CloudDome({ THREE, scene: mockScene, fractalSimplexTex: pack.textures.fractalSimplex, noise4LayersTex: pack.textures.noise4layers });
    const water = mountFtWater2ToThree({ THREE, scene: mockScene, enabled: true, powerTextures: pack.textures, cutawayBox: { enabled: true } });
    water.update(1 / 60, { position: { x: 0, y: 10, z: 12 } });
    water.dispose();
    sky.dispose();
    pack.dispose();
  }
  assert.equal(mockScene.nodes.size, 0, '4 轮销毁后场景节点必须归零');
  assert.equal(counts.geoC - counts.geoD, 0, `Geometry 泄漏: +${counts.geoC - counts.geoD}`);
  assert.equal(counts.matC - counts.matD, 0, `Material 泄漏: +${counts.matC - counts.matD}`);
  assert.equal(counts.texC - counts.texD, 0, `Texture 泄漏: +${counts.texC - counts.texD}`);

  // 3) ComputeShaderTools layout 显式透传回归验证（杜绝真机 WebGPU BindGroupLayout 不兼容告警）
  const seenLayouts = [];
  const fakeLayout = { label: 'explicit_bgl' };
  const mockDevice = {
    createShaderModule: () => ({}),
    createComputePipeline: (desc) => { seenLayouts.push(desc.layout); return { label: desc.label }; },
  };
  const mockPass = { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
  const mockEncoder = { beginComputePass: () => mockPass };
  const reg = createComputeKernelRegistry(mockDevice, { backend: 'webgpu', labelPrefix: 'qa_layout' });
  dispatchComputeOrFallback(reg, { kernelId: 'k1', wgsl: '@compute fn main(){}', entryPoint: 'main', layout: fakeLayout, commandEncoder: mockEncoder, dispatchCount: [8, 8, 1], workgroupSize: [8, 8, 1] });
  assert.equal(seenLayouts[0], fakeLayout, 'dispatchComputeOrFallback 必须透传显式 GPUPipelineLayout');
  reg.dispose();
});

test('D140-QA-03 [P0]: 隔离无头 Chromium 双模实机验证 5/5 真源 + 0 告警/0 报错 + 双轨热切 + --no-commercial 零请求零 404', { timeout: 90000 }, async () => {
  const chromeBin = findChromeBin();
  if (!chromeBin) return;

  const comm = await startDevServer([]);
  const nocomm = await startDevServer(['--no-commercial']);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d140-qa-'));
  let chrome = null, ws = null;

  try {
    chrome = spawn(chromeBin, [
      '--headless=new', '--use-angle=d3d11', '--enable-webgl', '--ignore-gpu-blocklist',
      '--window-size=1440,810', '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`,
      '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const dbgPort = await new Promise((resolve, reject) => {
      const tm = setTimeout(() => reject(new Error('chrome timeout')), 20000);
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
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable'); await send('Log.enable');

    const collectDiag = (fromIdx) => {
      const errors = [], warnings = [], httpBad = [], reqUrls = [];
      for (let i = fromIdx; i < events.length; i += 1) {
        const e = events[i];
        if (e.method === 'Runtime.exceptionThrown') errors.push(e.params?.exceptionDetails?.text || 'exception');
        if (e.method === 'Runtime.consoleAPICalled') {
          const txt = (e.params.args || []).map((a) => a.value ?? a.description).join(' ');
          if (e.params.type === 'error') errors.push(txt);
          if (e.params.type === 'warning') warnings.push(txt);
        }
        if (e.method === 'Log.entryAdded') {
          if (e.params?.entry?.level === 'error') errors.push(e.params.entry.text);
          if (e.params?.entry?.level === 'warning') warnings.push(e.params.entry.text);
        }
        if (e.method === 'Network.requestWillBeSent') reqUrls.push(e.params?.request?.url || '');
        if (e.method === 'Network.responseReceived' && e.params?.response?.status >= 400) {
          httpBad.push({ status: e.params.response.status, url: e.params.response.url });
        }
      }
      return { errors, warnings, httpBad, reqUrls };
    };

    // 1) 商业模式全预设 + 双轨热切
    const ev1 = events.length;
    await send('Page.navigate', { url: `http://127.0.0.1:${comm.port}/examples/v1120-ftwater2-crest-fft-and-baked-demo.html` });
    let ready1 = false;
    for (let i = 0; i < 150; i += 1) { ready1 = await evalJs('Boolean(window.__FT_WATER2_API__?.ready)'); if (ready1) break; await sleep(100); }
    assert.equal(ready1, true, '商业模式 v1120 未就绪');
    const cRes = await evalJs(`(async () => {
      const api = window.__FT_WATER2_API__;
      api.setCameraPreset('sky1_clouds'); const sSky = api.stepDeterministic(1/30, 3);
      api.setCameraPreset('powerwater_top'); const sTop = api.stepDeterministic(1/30, 3);
      api.setCameraPreset('powerwater_side'); const sSide = api.stepDeterministic(1/30, 3);
      await api.setTrack('blender_baked'); const sBaked = api.stepDeterministic(1/30, 2);
      await api.setBakedTier('open_ocean'); const sOcean = api.stepDeterministic(1/30, 2);
      await api.setTrack('fft_webgpu');
      api.setCameraPreset('vista'); api.stepDeterministic(1/30, 1);
      api.setCameraPreset('baked_cove'); api.stepDeterministic(1/30, 1);
      api.setCameraPreset('shoreline_closeup'); const sClose = api.stepDeterministic(1/30, 1);
      const gl = document.getElementById('stage').getContext('webgl2');
      return { sSky, sTop, sSide, sBaked, sOcean, sClose, glError: gl ? gl.getError() : -1 };
    })()`);
    const d1 = collectDiag(ev1);
    assert.deepEqual(d1.errors, [], `商业模式报错: ${JSON.stringify(d1.errors)}`);
    assert.deepEqual(d1.warnings, [], `商业模式存在 WebGL2/WebGPU 告警: ${JSON.stringify(d1.warnings)}`);
    assert.deepEqual(d1.httpBad, [], `商业模式存在 HTTP 错误: ${JSON.stringify(d1.httpBad)}`);
    assert.equal(cRes.sTop.powerTexturesSource, 'shared_power_textures');
    assert.equal(cRes.sTop.powerTexturesLoadedCount, 5);
    assert.equal(cRes.sSide.sideVolumeEnabled, true);
    assert.equal(cRes.sBaked.activeTrack, 'blender_baked');
    assert.equal(cRes.sBaked.hasBakedGpuTextures, true);
    assert.equal(cRes.sOcean.activeBakedTier, 'open_ocean');
    assert.equal(cRes.sClose.activeTrack, 'fft_webgpu');
    assert.equal(cRes.glError, 0);

    // 2) --no-commercial 零 /shared-assets/ 请求 & 零 404
    const ev2 = events.length;
    await send('Page.navigate', { url: `http://127.0.0.1:${nocomm.port}/examples/v1120-ftwater2-crest-fft-and-baked-demo.html` });
    let ready2 = false;
    for (let i = 0; i < 150; i += 1) { ready2 = await evalJs('Boolean(window.__FT_WATER2_API__?.ready)'); if (ready2) break; await sleep(100); }
    assert.equal(ready2, true, '--no-commercial v1120 未就绪');
    const ncRes = await evalJs(`(() => {
      const api = window.__FT_WATER2_API__;
      api.setCameraPreset('powerwater_side');
      const st = api.stepDeterministic(1/30, 3);
      const gl = document.getElementById('stage').getContext('webgl2');
      return { st, glError: gl ? gl.getError() : -1 };
    })()`);
    const d2 = collectDiag(ev2);
    const sharedReqs = d2.reqUrls.filter((u) => /\/shared-assets\//i.test(u));
    assert.equal(ncRes.st.powerTexturesSource, 'procedural_fallback');
    assert.equal(ncRes.st.powerTexturesLoadedCount, 0);
    assert.deepEqual(sharedReqs, [], `--no-commercial 禁止请求 /shared-assets/: ${JSON.stringify(sharedReqs)}`);
    assert.deepEqual(d2.httpBad, [], `--no-commercial HTTP 错误: ${JSON.stringify(d2.httpBad)}`);
    assert.deepEqual(d2.errors, [], `--no-commercial 控制台报错: ${JSON.stringify(d2.errors)}`);
    assert.deepEqual(d2.warnings, [], `--no-commercial 控制台告警: ${JSON.stringify(d2.warnings)}`);
    assert.equal(ncRes.glError, 0);
  } finally {
    try { if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ id: 999999, method: 'Browser.close' })); await sleep(120); ws.close(); } } catch (err) { console.error(err); }
    try { if (chrome && !chrome.killed) chrome.kill(); } catch (err) { console.error(err); }
    try { comm.srv.kill(); } catch (err) { console.error(err); }
    try { nocomm.srv.kill(); } catch (err) { console.error(err); }
    await sleep(200);
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (err) { console.error(err); }
  }
});
