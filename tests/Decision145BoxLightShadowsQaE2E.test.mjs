// Decision145BoxLightShadowsQaE2E.test.mjs — 决策 #145 Wave 2 红军对抗 E2E 回归（<=360L · 0 盘符 · 0 空 catch）。
// 独立覆盖 PM_Ops 4 大白盒靶点：
//   1. v1000 混合三轨 Depth Prepass 先于 l5_tile_depth_lights（0 深度合流盲区）+ 核心模块行数/卫生门禁 + 3 张留档高清实拍；
//   2. FtUnifiedLightMath 跨端 <1e-4 + buildPerspectiveLightViewProj 与 WebGL2 透视 ViewProj 1:1 对齐 + ThreeAdditionalLightShadowAtlas 零每帧 Matrix4 分配 & 4 轮 +0/+0；
//   3. 隔离无锁 Chromium 真机 Dawn WebGPU 验真 v0920 & v1000：稳态 0-BindGroup、静态 0 重绘、拖动脏失效重绘→回落 0、护温 <=68 FPS、4 轮切换 0 报错。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  evalLisyarusFalloffCpu,
  evalUnifiedLocalLightAttenCpu,
  spotConeAnglesDegToCos,
} from '../foundation/pbr-core/FtUnifiedLightMath.js';
import { buildPerspectiveLightViewProj, computeDualSpotAxes } from '../foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js';
import {
  FT_PBR_VARIANT_CATALOG,
  FT_PBR_MAX_VARIANT_BUDGET,
  auditOpaqueVariantEarlyZ,
  createStandaloneFtPbrMaterial,
  disposeSharedFallbackPbrTextures,
} from '../rendering/pbr/index.js';
import { createThreeAdditionalLightShadowAtlas } from '../rendering/shadows/ThreeAdditionalLightShadowAtlas.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if ((await fetch(url)).ok) return; } catch (e) { void e; }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`HTTP timeout: ${url}`);
}

class MiniCdp {
  constructor(wsUrl) {
    this.id = 1;
    this.pending = new Map();
    this.consoleErrors = []; this.gpuWarnings = []; this.pageErrors = []; this.httpErrors = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error))); else res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') this.pageErrors.push(m.params?.exceptionDetails?.text || 'exception');
      else if (m.method === 'Console.messageAdded') {
        const msg = m.params?.message || {};
        if (msg.level === 'error') this.consoleErrors.push(msg.text || 'console.error');
        else if (msg.level === 'warning' && /webgpu|dawn|validation|wgpu/i.test(msg.text || '')) this.gpuWarnings.push(msg.text);
      } else if (m.method === 'Network.responseReceived' && Number(m.params?.response?.status || 0) >= 400) {
        this.httpErrors.push(`${m.params.response.status} ${m.params?.response?.url || ''}`);
      }
    });
  }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error');
    return r.result?.value;
  }
  resetErrors() { this.consoleErrors = []; this.gpuWarnings = []; this.pageErrors = []; this.httpErrors = []; }
  close() { try { this.ws.close(); } catch (e) { void e; } }
}

function buildReferenceOpenGlPerspectiveVp(pos, dir, fovRad, near, far) {
  const dl = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  const fx = dir[0] / dl, fy = dir[1] / dl, fz = dir[2] / dl;
  const upRef = Math.abs(fy) > 0.97 ? [0, 0, -1] : [0, 1, 0];
  let rx = fy * upRef[2] - fz * upRef[1], ry = fz * upRef[0] - fx * upRef[2], rz = fx * upRef[1] - fy * upRef[0];
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl; ry /= rl; rz /= rl;
  const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
  const v = [
    rx, ux, -fx, 0, ry, uy, -fy, 0, rz, uz, -fz, 0,
    -(rx * pos[0] + ry * pos[1] + rz * pos[2]), -(ux * pos[0] + uy * pos[1] + uz * pos[2]), (fx * pos[0] + fy * pos[1] + fz * pos[2]), 1,
  ];
  const f = 1 / Math.tan(fovRad * 0.5), nf = 1 / (near - far);
  const p = [f, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      out[c * 4 + r] = p[r] * v[c * 4] + p[4 + r] * v[c * 4 + 1] + p[8 + r] * v[c * 4 + 2] + p[12 + r] * v[c * 4 + 3];
    }
  }
  return out;
}

test('D145-QA-01: 混合三轨 tileLightTex 深度合流顺序 + 红军行数/卫生门禁 + 3 张高清实拍留档核查', () => {
  const rgSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'foundation/virtual-mesh/VirtualMeshRenderGraph.js'), 'utf8');
  const hybridPrepassIdx = rgSrc.indexOf('f.onHybridDepthPrepass');
  const tileLightsIdx = rgSrc.indexOf("'l5_tile_depth_lights'");
  assert.ok(hybridPrepassIdx > 0 && tileLightsIdx > hybridPrepassIdx, 'onHybridDepthPrepass 必须先于 l5_tile_depth_lights 执行');

  const lineBudgets = [
    ['foundation/pbr-core/FtUnifiedLightMath.js', 260],
    ['foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js', 360],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js', 450],
    ['foundation/virtual-mesh/WebGpuTileMaterialResolve.js', 450],
    ['rendering/shadows/ThreeAdditionalLightShadowAtlas.js', 330],
    ['rendering/pbr/FtPbrLocalLightsSnippet.js', 220],
  ];
  for (const [rel, cap] of lineBudgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出预算 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 严禁空 catch`);
    assert.equal(/(?:file:\/\/\/)?[A-Za-z]:[\\/]/.test(src), false, `${rel} 严禁盘符路径`);
    const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(/\.innerHTML\b/.test(noComments), false, `${rel} 严禁动态 innerHTML`);
  }

  const verifyDir = path.join(ENGINE_ROOT, 'tmp', 'd145-boxlight-local-shadows-verify');
  for (const png of [
    '01_v0920_spotlight_shadow_and_boxlight_falloff.png',
    '02_v0920_dual_spot_point_shadow_and_gizmo.png',
    '03_v1000_4track_local_lights_and_shadows.png',
  ]) {
    const full = path.join(verifyDir, png);
    assert.ok(fs.existsSync(full), `缺少留档高清实拍图: ${png}`);
    const buf = fs.readFileSync(full);
    assert.ok(buf.length > 100_000, `${png} 体积过小 (${buf.length} B)`);
    assert.equal(buf.readUInt32BE(0), 0x89504e47, `${png} 非有效 PNG`);
    assert.ok(buf.readUInt32BE(16) >= 1440 && buf.readUInt32BE(20) >= 810, `${png} 分辨率低于 1440x810`);
  }
});

test('D145-QA-02: BoxLight f32 精度 + 透视矩阵 1:1 对齐 + ThreeAdditionalLightShadowAtlas 零每帧 Matrix4 分配与 4 轮 +0/+0', () => {
  const { outerCos } = spotConeAnglesDegToCos(58, 34);
  for (const f of [0, 2, 4, 6, 12]) {
    for (const d of [0.25, 2.5, 9.0, 15.9, 16.0, 22.0]) {
      const cpu = evalLisyarusFalloffCpu(d * d, 16.0, f);
      const r2 = Math.fround(16.0 * 16.0);
      const s2 = Math.fround(Math.fround(d * d) / r2);
      const f32 = s2 >= 1.0 ? 0.0 : Math.fround(Math.fround((1 - s2) * (1 - s2)) / Math.fround(1 + Math.fround(f * s2)));
      assert.ok(Math.abs(cpu - f32) < 1e-4, `falloff=${f}, d=${d} 偏差超限`);
    }
  }
  assert.equal(evalUnifiedLocalLightAttenCpu({
    toLight3: [0, 5, 0], radius: 12, intensity: 10, falloff: 4,
    spotDir3: [0, -1, 0], outerCos, innerCos: outerCos,
  }) > 0, true, 'innerCos===outerCos 退化边界不得产生 NaN 或误归零');

  const dualAxes = computeDualSpotAxes(null);
  const cases = [
    [[12, 18, 10], [-0.45, -0.78, -0.43], 62 * Math.PI / 180, 0.35, 60],
    [[-6, 12, -4], dualAxes.dir0, 148 * Math.PI / 180, 0.35, 48],
    [[-6, 12, -4], dualAxes.dir1, 148 * Math.PI / 180, 0.35, 48],
    [[5, 5, 5], [1, 0, 0], 90 * Math.PI / 180, 0.5, 30],
  ];
  for (const [pos, dir, fov, near, far] of cases) {
    const got = buildPerspectiveLightViewProj(pos, dir, fov, near, far);
    const ref = buildReferenceOpenGlPerspectiveVp(pos, dir, fov, near, far);
    let maxDiff = 0;
    for (let i = 0; i < 16; i += 1) maxDiff = Math.max(maxDiff, Math.abs(got[i] - ref[i]));
    assert.ok(maxDiff < 1e-5, `透视阴影矩阵偏差 ${maxDiff} 超出 1e-5`);
  }

  assert.equal(FT_PBR_VARIANT_CATALOG.length, 6);
  assert.ok(FT_PBR_VARIANT_CATALOG.length <= FT_PBR_MAX_VARIANT_BUDGET);
  for (const v of FT_PBR_VARIANT_CATALOG) {
    if (v.alphaMode === 'opaque') assert.equal(auditOpaqueVariantEarlyZ(v.fragmentShader).passed, true);
  }

  let mat4CtorCalls = 0, rtAlive = 0, depthAlive = 0, matAlive = 0;
  const mockThree = {
    GLSL3: '300 es', FrontSide: 0, DoubleSide: 2, NearestFilter: 1003, NoColorSpace: '',
    Vector2: class { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } },
    Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
    Vector4: class { constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; } },
    Matrix4: class { constructor() { mat4CtorCalls += 1; this.elements = new Float32Array(16); } fromArray(a, o = 0) { this.elements.set(a.subarray(o, o + 16)); return this; } multiplyMatrices() { return this; } },
    DataTexture: class { constructor() { this.needsUpdate = false; } dispose() {} },
    DepthTexture: class { constructor(w, h) { depthAlive += 1; this.width = w; this.height = h; } dispose() { depthAlive -= 1; } },
    WebGLRenderTarget: class { constructor(w, h, o) { rtAlive += 1; this.depthTexture = o?.depthTexture || null; } dispose() { rtAlive -= 1; } },
    MeshDepthMaterial: class { constructor() { matAlive += 1; } dispose() { matAlive -= 1; } },
    PerspectiveCamera: class { constructor() { this.position = { set() {} }; this.up = { set() {} }; this.projectionMatrix = { elements: new Float32Array(16) }; this.matrixWorldInverse = { elements: new Float32Array(16) }; } lookAt() {} updateProjectionMatrix() {} updateMatrixWorld() {} },
    ShaderMaterial: class { constructor(o) { matAlive += 1; Object.assign(this, o); this.userData = {}; } dispose() { matAlive -= 1; } },
  };
  const mockRenderer = { autoClear: true, getRenderTarget: () => null, setRenderTarget() {}, setViewport() {}, setScissor() {}, setScissorTest() {}, clearDepth() {}, render() {} };

  for (let round = 0; round < 4; round += 1) {
    const atlas = createThreeAdditionalLightShadowAtlas({ THREE: mockThree, maxAtlasResolution: 2048 });
    const pbr = createStandaloneFtPbrMaterial({ THREE: mockThree });
    const ctorsAfterInit = mat4CtorCalls;
    for (let f = 0; f < 10; f += 1) {
      atlas.upsertLight({ id: 'dyn_spot', type: 'spot', position: [1 + f * 0.2, 8, 2], direction: [0, -1, 0], radius: 24, intensity: 14, castShadow: true, isStatic: false });
      atlas.renderShadowAtlas({ renderer: mockRenderer, scene: {} });
      atlas.syncToFtPbrMaterials([pbr]);
    }
    assert.equal(mat4CtorCalls, ctorsAfterInit, '动态阴影帧更新期间严禁每帧 new THREE.Matrix4()');
    pbr.dispose();
    atlas.dispose();
  }
  disposeSharedFallbackPbrTextures(mockThree);
  assert.equal(rtAlive, 0);
  assert.equal(depthAlive, 0);
  assert.equal(matAlive, 0);
});

test('D145-QA-03: 隔离无锁 Chromium 真机 WebGPU 回归（v0920 & v1000 0-BindGroup + 静态 0 重绘 + 脏失效回落 + 护温 <=68 FPS）', { timeout: 120000 }, async (t) => {
  const chromeBin = findChromeBin();
  if (!chromeBin) { t.skip('未检测到本机 Chrome/Edge'); return; }

  const devPort = await findFreePort();
  const cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d145-e2e-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let browserProc = null;
  let cdp = null;

  try {
    const urlV0920 = `http://127.0.0.1:${devPort}/examples/v0920-real-nanite-scans-lucy-valley-benchmark.html`;
    await waitHttpOk(urlV0920);
    browserProc = spawn(chromeBin, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1280,720', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--disable-frame-rate-limit', '--disable-gpu-vsync', '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: 'ignore' });

    let wsUrl = null;
    for (let i = 0; i < 60; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const pg = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (pg) { wsUrl = pg.webSocketDebuggerUrl; break; }
      } catch (e) { void e; }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.ok(wsUrl, '隔离 Chromium CDP 连接超时');

    cdp = new MiniCdp(wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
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
    const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
    const waitUntil = async (expr, maxMs = 20000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < maxMs) {
        if (await cdp.eval(expr)) return true;
        await waitMs(100);
      }
      return false;
    };

    await cdp.send('Page.navigate', { url: urlV0920 });
    assert.equal(await waitUntil(`Boolean(window.__FT_REAL_NANITE_API__ && document.getElementById('loading')?.style?.display === 'none')`, 45000), true, 'v0920 加载超时');
    await cdp.eval(`window.__FT_REAL_NANITE_API__.activateLocalShadowPreset();`);
    assert.equal(await waitUntil(`(() => { const s = window.__FT_REAL_NANITE_API__?.getAdditionalShadowStats?.(); return s?.activeSlices === 3 && s?.renderedSlices === 0; })()`, 15000), true, 'v0920 局部光阴影未进入稳态');
    await cdp.eval(`window.__BG_COUNT__ = 0;`);
    await waitMs(500);
    const v0920 = await cdp.eval(`({ bg: window.__BG_COUNT__, sh: window.__FT_REAL_NANITE_API__.getAdditionalShadowStats(), gpuErrs: window.__GPU_ERRORS__ || [] })`);
    assert.equal(v0920.bg, 0, 'v0920 局部光阴影稳态 500ms 必须 0-BindGroup');
    assert.equal(v0920.sh?.activeSlices, 3);
    assert.equal(v0920.sh?.renderedSlices, 0, 'v0920 静态局部光阴影稳态必须 0 重绘');
    assert.deepEqual(v0920.gpuErrs, []);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.gpuWarnings, []);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.httpErrors, []);

    cdp.resetErrors();
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${devPort}/examples/v1000-unified-4track-webgpu-hybrid-demo.html` });
    assert.equal(await waitUntil(`Boolean(window.__FT_HYBRID_BENCH__)`, 30000), true, 'v1000 加载超时');
    await cdp.eval(`(() => { window.__FT_HYBRID_BENCH__.enableLocalShadowPreset(); window.__FT_HYBRID_BENCH__.setHeroesAnimating(false); })()`);
    assert.equal(await waitUntil(`(() => { const s = window.__FT_HYBRID_BENCH__?.getAdditionalShadowStats?.(); return s?.activeSlices === 3 && s?.renderedSlices === 0; })()`, 15000), true, 'v1000 局部光阴影未进入稳态');
    await waitMs(800);
    await cdp.eval(`window.__BG_COUNT__ = 0;`);
    await waitMs(500);
    const v1000Static = await cdp.eval(`(() => {
      const b = window.__FT_HYBRID_BENCH__;
      const st = b.getStats();
      return { bg: window.__BG_COUNT__, sh: b.getAdditionalShadowStats(), fps: st.loopStats?.fps || 0, pacing: b.getThermalPacing(), gpuErrs: window.__GPU_ERRORS__ || [] };
    })()`);
    assert.equal(v1000Static.bg, 0, 'v1000 四轨局部阴影稳态 500ms 必须 0-BindGroup');
    assert.equal(v1000Static.sh?.activeSlices, 3);
    assert.equal(v1000Static.sh?.renderedSlices, 0, 'v1000 静止稳态必须 0 重绘');
    assert.equal(v1000Static.pacing, 'vsync_60');
    assert.ok(v1000Static.fps <= 68, `v1000 无锁 Chrome 默认护温 FPS 超限: ${v1000Static.fps}`);

    const dirtyPeak = await cdp.eval(`(async () => {
      const b = window.__FT_HYBRID_BENCH__;
      b.setLocalLightParams({ offsetX: 3.5 });
      let peak = 0;
      for (let i = 0; i < 80; i += 1) {
        const s = b.getAdditionalShadowStats();
        if ((s?.renderedSlices || 0) > peak) peak = s.renderedSlices;
        if (peak >= 3) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      return peak;
    })()`);
    assert.equal(dirtyPeak, 3, '拖动局部光源必须触发 3 层脏失效重绘');
    assert.equal(await waitUntil(`window.__FT_HYBRID_BENCH__?.getAdditionalShadowStats?.()?.renderedSlices === 0`, 10000), true, '停止拖动后必须回落静态 0 重绘');

    for (let round = 0; round < 4; round += 1) {
      await cdp.eval(`window.__FT_HYBRID_BENCH__.clearLocalLights();`);
      await waitMs(60);
      await cdp.eval(`window.__FT_HYBRID_BENCH__.enableLocalShadowPreset();`);
      await waitMs(80);
    }
    assert.deepEqual(await cdp.eval(`window.__GPU_ERRORS__ || []`), []);
    assert.deepEqual(cdp.consoleErrors, []);
    assert.deepEqual(cdp.gpuWarnings, []);
    assert.deepEqual(cdp.pageErrors, []);
    assert.deepEqual(cdp.httpErrors, []);
  } finally {
    if (cdp) { try { await cdp.send('Browser.close'); } catch (e) { void e; } cdp.close(); }
    try { browserProc?.kill(); } catch (e) { void e; }
    try { devProc?.kill(); } catch (e) { void e; }
    await new Promise((r) => setTimeout(r, 350));
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (e) { void e; }
  }
});
