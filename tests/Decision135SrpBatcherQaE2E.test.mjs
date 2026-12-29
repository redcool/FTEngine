// Decision135SrpBatcherQaE2E.test.mjs — 决策 #135 Wave 2 (T-20261229-008) FTEngineQA SRP Batcher 红军压测、3 处局部补丁边界回归、RenderBridge 联调与 v0970 实机 E2E（<=380L）。
// 严守：绝不触碰或关闭人类 Chrome！仅启动独立隔离 --user-data-dir 无头子进程并在 finally 先优雅 Browser.close 回收。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  createFtSrpSingleObjectBatcher,
  createSceneRenderTrackDispatcher,
  SCENE_RENDER_TRACKS,
  createFtSceneGraphRenderBridge,
  FtSceneGraphWorld,
  createFtComponentRegistry,
} from '../index.js';
import { FT_PBR_VARIANT_CATALOG } from '../rendering/pbr/FtPbrVariantMatrix.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');

function findFreePort() { return new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); }); }

function findIsolatedBrowserExe() {
  const envPath = process.env.CHROME_PATH ? String(process.env.CHROME_PATH).trim() : '';
  if (envPath && fs.existsSync(envPath)) return envPath;
  const pf = process.env.PROGRAMFILES || path.resolve(path.sep, 'Program Files');
  const pf86 = process.env['PROGRAMFILES(X86)'] || path.resolve(path.sep, 'Program Files (x86)');
  for (const p of [path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')]) if (fs.existsSync(p)) return p;
  return null;
}

async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now(); let lastErr = null;
  while (Date.now() - t0 < timeoutMs) { try { if ((await fetch(url)).ok) return; } catch (err) { lastErr = err; } await new Promise((r) => setTimeout(r, 150)); }
  throw new Error(`HTTP timeout: ${url} (${lastErr?.message || 'no response'})`);
}

class SrpQaCdp {
  constructor(wsUrl) {
    this.id = 1; this.pending = new Map(); this.consoleErrors = []; this.pageErrors = []; this.httpErrors = [];
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && this.pending.has(m.id)) { const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id); if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error))); else res(m.result); }
      else if (m.method === 'Runtime.exceptionThrown') this.pageErrors.push(m.params?.exceptionDetails?.text || 'exception');
      else if (m.method === 'Console.messageAdded' && m.params?.message?.level === 'error') this.consoleErrors.push(m.params.message.text || 'console.error');
      else if (m.method === 'Network.responseReceived' && Number(m.params?.response?.status || 0) >= 400) this.httpErrors.push(`${m.params.response.status} ${m.params?.response?.url || ''}`);
    });
  }
  send(method, params = {}) { const id = this.id++; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error'); return r.result?.value; }
  close() { try { this.ws.close(); } catch (err) { console.debug?.('[d135-qa-cdp] close:', err?.message || err); } }
}

function createMockThreeLite() {
  class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } setScalar(s) { this.x = s; this.y = s; this.z = s; return this; } }
  class Quaternion { constructor() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; } }
  class Matrix4 {
    constructor(arr = null) { this.elements = new Float32Array(arr || [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
    fromArray(a) { this.elements.set(a); return this; }
    decompose(p, _q, s) { const e = this.elements; p.set(e[12], e[13], e[14]); s.set(Math.hypot(e[0], e[1], e[2]) || 1, Math.hypot(e[4], e[5], e[6]) || 1, Math.hypot(e[8], e[9], e[10]) || 1); return this; }
    multiplyMatrices(a, b) {
      const ae = a.elements, be = b.elements, te = this.elements;
      for (let c = 0; c < 4; c += 1) for (let r = 0; r < 4; r += 1) te[c * 4 + r] = ae[r] * be[c * 4] + ae[4 + r] * be[c * 4 + 1] + ae[8 + r] * be[c * 4 + 2] + ae[12 + r] * be[c * 4 + 3];
      return this;
    }
  }
  class Group {
    constructor() { this.name = ''; this.children = []; this.parent = null; }
    add(o) { if (!o) return this; o.parent = this; if (!this.children.includes(o)) this.children.push(o); return this; }
    remove(o) { const i = this.children.indexOf(o); if (i >= 0) { this.children.splice(i, 1); o.parent = null; } return this; }
  }
  class Mesh extends Group {
    constructor(g, m) { super(); this.geometry = g; this.material = m; this.position = new Vector3(); this.quaternion = new Quaternion(); this.rotation = { x: 0, y: 0, z: 0 }; this.scale = new Vector3(1, 1, 1); this.visible = true; this.renderOrder = 0; this.userData = {}; }
  }
  return { Vector3, Quaternion, Matrix4, Group, Mesh };
}

function createMockGpuTracker() {
  globalThis.GPUBufferUsage ??= { UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x08 };
  let liveBuffers = 0;
  const writes = [];
  const device = {
    createBuffer: ({ size }) => { liveBuffers += 1; let dead = false; return { size, destroy: () => { if (!dead) { dead = true; liveBuffers -= 1; } } }; },
    queue: { writeBuffer: (_b, dstOffset, _src, _sOff, byteLength) => writes.push({ dstOffset, byteLength }) },
  };
  return { device, writes, getLiveBuffers: () => liveBuffers };
}

test('D135QA-01: PM_Ops 3 处局部补丁边界靶点 + ECS materialId 变体切换红军回归', () => {
  const THREE = createMockThreeLite();
  const scene = new THREE.Group();
  const gpu = createMockGpuTracker();
  const batcher = createFtSrpSingleObjectBatcher({ THREE, scene, device: gpu.device, initialCapacity: 16 });

  // 靶点 (a)：FtSrpPerObjectBuffer.writeSlot 局部补丁不覆写未传字段
  const slot = batcher.registerObject({
    itemId: 'hero_a', x: 12, y: 5, z: -8, scale: 2.5, rotY: 0.7, radius: 1.8,
    r: 0.2, g: 0.4, b: 0.8, a: 0.9, roughness: 0.35, metallic: 0.9, castShadow: false,
    materialKey: 'mat_A', geometryKey: 'geo_A', variantIndex: 0,
  });
  const base = slot * 64;
  const view = batcher.getPerObjectBufferView();
  const m0Before = view[base + 0], m5Before = view[base + 5], m8Before = view[base + 8];

  // (a1) 仅改 PBR roughness -> 变换矩阵、坐标、缩放与其余 PBR 严禁被覆写！
  batcher.updateObject('hero_a', { roughness: 0.2 });
  assert.ok(Math.abs(view[base + 12] - 12) < 1e-5 && Math.abs(view[base + 13] - 5) < 1e-5 && Math.abs(view[base + 14] - (-8)) < 1e-5);
  assert.ok(Math.abs(view[base + 0] - m0Before) < 1e-5 && Math.abs(view[base + 5] - m5Before) < 1e-5 && Math.abs(view[base + 8] - m8Before) < 1e-5);
  assert.ok(Math.abs(view[base + 28] - 0.2) < 1e-5 && Math.abs(view[base + 29] - 0.4) < 1e-5 && Math.abs(view[base + 30] - 0.8) < 1e-5);
  assert.ok(Math.abs(view[base + 31] - 0.9) < 1e-5 && Math.abs(view[base + 32] - 0.2) < 1e-5 && Math.abs(view[base + 33] - 0.9) < 1e-5 && view[base + 34] === 0);

  // (a2) 仅改坐标 x -> 保留 y/z/scale/rotY 及全部 PBR 槽值与 Three.js Mesh 缩放！
  batcher.updateObject('hero_a', { x: 42 });
  assert.ok(Math.abs(view[base + 12] - 42) < 1e-5 && Math.abs(view[base + 13] - 5) < 1e-5 && Math.abs(view[base + 14] - (-8)) < 1e-5);
  assert.ok(Math.abs(view[base + 5] - 2.5) < 1e-5 && Math.abs(view[base + 28] - 0.2) < 1e-5 && Math.abs(view[base + 32] - 0.2) < 1e-5 && Math.abs(view[base + 33] - 0.9) < 1e-5);
  assert.ok(Math.abs(batcher.group.children[0].scale.x - 2.5) < 1e-5, '仅改坐标不得重置 THREE.Mesh 缩放');

  // 靶点 (b)：仅改 materialKey / materialBindGroupKey / geometryKey 同步标脏 bucketsDirty
  batcher.registerObject({ itemId: 'hero_b', materialKey: 'mat_A', geometryKey: 'geo_A', variantIndex: 0 });
  batcher.registerObject({ itemId: 'hero_c', materialKey: 'mat_B', geometryKey: 'geo_B', variantIndex: 0 });
  const bgBound = [];
  const makePass = () => ({
    setPipeline: () => {}, setBindGroup: (idx, bg) => { if (idx === 1) bgBound.push(bg); },
    setVertexBuffer: () => {}, setIndexBuffer: () => {}, drawIndexed: () => {}, draw: () => {},
  });
  batcher.encodeWebGpuPass(makePass(), { resolveMaterialBindGroup: (k) => k });
  assert.deepEqual(bgBound, ['mat_A', 'mat_B'], '初始应聚合为 mat_A -> mat_B 仅 2 次材质绑定');
  bgBound.length = 0;
  assert.equal(batcher.updateObject('hero_a', { materialKey: 'mat_B' }), true, '仅改 materialKey 必须返回 true 并标脏桶');
  batcher.encodeWebGpuPass(makePass(), { resolveMaterialBindGroup: (k) => k });
  assert.deepEqual(bgBound, ['mat_A', 'mat_B'], 'hero_a 迁入 mat_B 桶后仍仅 2 次材质绑定（无 mat_B->mat_A->mat_B 抖动）');
  bgBound.length = 0;
  assert.equal(batcher.updateObject('hero_b', { materialBindGroupKey: 'mat_Z' }), true);
  assert.equal(batcher.updateObject('hero_b', { geometryKey: 'geo_Z' }), true);
  batcher.encodeWebGpuPass(makePass(), { resolveMaterialBindGroup: (k) => k });
  assert.deepEqual(bgBound, ['mat_B', 'mat_Z']);

  // 靶点 (c)：初始 visible:false 经 setItemVisible(id, true) 后直接 encodeWebGpuPass 不得误跳过！
  batcher.registerObject({ itemId: 'hidden_start', visible: false, variantIndex: 1 });
  let draws = 0;
  const countPass = { setPipeline: () => {}, setBindGroup: () => {}, setVertexBuffer: () => {}, setIndexBuffer: () => {}, drawIndexed: () => { draws += 1; }, draw: () => { draws += 1; } };
  batcher.encodeWebGpuPass(countPass);
  assert.equal(draws, 3, 'hidden_start 初始隐藏不应绘制');
  batcher.setItemVisible('hidden_start', true);
  draws = 0;
  batcher.encodeWebGpuPass(countPass);
  assert.equal(draws, 4, 'setItemVisible(true) 后直接 encodeWebGpuPass 必须立即绘制该物体');

  // 红军额外捕获：syncFromEcsWorld 修改 materialId 后变体桶同步迁移
  const reg = createFtComponentRegistry();
  const world = new FtSceneGraphWorld({ worldName: 'EcsMatSwitch' });
  const go = world.createGameObject({ name: 'SwitchObj', position: [1, 2, 3] });
  go.addComponent(reg.instantiate('FtMeshRenderer', { materialId: 0 }).component);
  const ecsBatcher = createFtSrpSingleObjectBatcher({ device: gpu.device });
  ecsBatcher.syncFromEcsWorld(world);
  assert.equal(ecsBatcher.getBuckets()[0].shaderVariantKey, FT_PBR_VARIANT_CATALOG[0].variantKey);
  go.getComponent('FtMeshRenderer').props.materialId = 3;
  ecsBatcher.syncFromEcsWorld(world);
  assert.equal(ecsBatcher.getBuckets()[0].shaderVariantKey, FT_PBR_VARIANT_CATALOG[3].variantKey);

  ecsBatcher.dispose(); batcher.dispose();
  assert.equal(gpu.getLiveBuffers(), 0);
});

test('D135QA-02: 2,000 异构单物体极限压测（pipelineSwitches<=6 / 静止 0 B / 跨 32 位词脏段合并 / 1,000 帧 0 堆对象 / 4 轮 +0/+0）', () => {
  const gpu = createMockGpuTracker();
  for (let round = 0; round < 4; round += 1) {
    gpu.writes.length = 0;
    const batcher = createFtSrpSingleObjectBatcher({ device: gpu.device, initialCapacity: 16, cullDistance: 2000 });
    const list = Array.from({ length: 2000 }, (_, i) => ({
      itemId: i, x: (i % 50) * 3, y: 0, z: -Math.floor(i / 50) * 3,
      variantIndex: (i * 5 + 1) % 6, materialKey: `m_${i % 24}`, geometryKey: `g_${i % 16}`,
      r: (i % 7) / 7, g: 0.6, b: 0.3, roughness: 0.4, metallic: 0.25,
    }));
    batcher.setInstances(list);
    const cam = { position: { x: 75, y: 20, z: -60 } };
    const st0 = batcher.update(cam, { enableFrustum: false });
    assert.equal(st0.visibleTotal, 2000);
    assert.equal(st0.drawCalls, 2000);
    assert.equal(st0.pipelineSwitches, 6);
    assert.equal(st0.dirtyUploadBytes, 2000 * 256);

    // 1,000 帧稳态 0 B 上传、0 writeBuffer、复用同一 stats 返回对象
    gpu.writes.length = 0;
    const refStats = batcher.update(cam, { enableFrustum: false });
    for (let f = 0; f < 1000; f += 1) {
      const cur = batcher.update(cam, { enableFrustum: false });
      assert.equal(cur, refStats);
      assert.equal(cur.dirtyUploadBytes, 0);
    }
    assert.equal(gpu.writes.length, 0, '1,000 静止帧必须严格 0 次 writeBuffer');

    // 跨 32 位词边界 (slot 31 + 32) 连续脏槽合并验证 -> 必须合并为 1 次 512B 上传
    batcher.updateObject(31, { y: 9 });
    batcher.updateObject(32, { y: 9 });
    const stWordCross = batcher.update(cam, { enableFrustum: false });
    assert.equal(stWordCross.dirtyRangeCount, 1, '跨 32 位词边界相邻槽 31+32 须合并为 1 段');
    assert.equal(stWordCross.dirtyUploadBytes, 512);
    assert.deepEqual(gpu.writes, [{ dstOffset: 31 * 256, byteLength: 512 }]);

    batcher.dispose();
    assert.equal(gpu.getLiveBuffers(), 0, `第 ${round + 1} 轮 dispose 后 GPUBuffer 必须归 0`);
  }
});

test('D135QA-03: FtSceneGraphRenderBridge + FtEcsComponentPool 零拷贝联调 + 真实视锥裁剪跳过 + ±500m 原点漂移 0 误差', () => {
  const THREE = createMockThreeLite();
  const scene = new THREE.Group();
  const gpu = createMockGpuTracker();
  const reg = createFtComponentRegistry();
  const world = new FtSceneGraphWorld({ worldName: 'SrpFrustumWorld' });
  const mats = FT_PBR_VARIANT_CATALOG.map((v, i) => ({ id: `m${i}`, userData: { ftShaderVariantKey: v.variantKey } }));
  const disp = createSceneRenderTrackDispatcher({
    THREE, scene, geometries: [{ id: 'g0', indexCount: 36 }], materials: mats, device: gpu.device,
    cullDistance: 500, preferredTrack: SCENE_RENDER_TRACKS.SINGLE_OBJECT,
  });
  const bridge = createFtSceneGraphRenderBridge({ world, dispatcher: disp, resolveMaterial: (s) => mats[s.materialId % 6] });

  // 前方 150 个物体 (z = -20) + 相机背后 150 个物体 (z = +50)
  for (let i = 0; i < 300; i += 1) {
    const go = world.createGameObject({ name: `F_${i}`, position: [(i % 15) - 7, 0, i < 150 ? -20 : 50] });
    go.addComponent(reg.instantiate('FtMeshRenderer', { materialId: i % 6, roughness: 0.45 }).component);
  }
  // 简易标准正交/透视投影矩阵（相机位于原点看 -Z，覆盖 [-30..30]×[-30..30], near=1, far=200）
  const cam = {
    position: { x: 0, y: 0, z: 0 },
    projectionMatrix: new THREE.Matrix4([1 / 30, 0, 0, 0, 0, 1 / 30, 0, 0, 0, 0, -2 / 199, 0, 0, 0, -201 / 199, 1]),
    matrixWorldInverse: new THREE.Matrix4(),
  };
  const s1 = bridge.sync(cam);
  assert.equal(s1.trackStats.visibleTotal, 150, '视锥裁剪应精确剔除背后 150 个实体');
  assert.equal(s1.trackStats.culledCount, 150);
  let drawn = 0;
  disp.srpSingleBatcher.encodeWebGpuPass({ setPipeline: () => {}, setBindGroup: () => {}, setVertexBuffer: () => {}, setIndexBuffer: () => {}, drawIndexed: () => { drawn += 1; }, draw: () => { drawn += 1; } });
  assert.equal(drawn, 150, 'WebGPU 编码必须严格跳过视锥外 150 个实体');

  const slot0 = disp.srpSingleBatcher.getSlotIndex(world.findByName('F_0').entityId);
  const view = disp.srpSingleBatcher.getPerObjectBufferView();
  const x0 = view[slot0 * 64 + 12];
  bridge.applyOriginShift(500, -120, 500);
  bridge.applyOriginShift(-500, 120, -500);
  assert.equal(Math.abs(view[slot0 * 64 + 12] - x0), 0);

  bridge.dispose(); disp.dispose(); world.dispose();
  assert.equal(gpu.getLiveBuffers(), 0);
});

test('D135QA-04: 隔离无头 Chromium 实机回归 v0970-ft-staticbatch-singleobject-demo.html（SRP 变体分桶 + 动画暂停 0 B 脏传 + 0 报错）', async () => {
  const browserExe = findIsolatedBrowserExe();
  assert.ok(browserExe, '必须存在本机 Chrome/Edge 以执行 v0970 实机回归');
  const devPort = await findFreePort();
  const cdpPort = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d135-qa-'));
  const devProc = spawn(process.execPath, [path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), '--port', String(devPort)], { cwd: ENGINE_ROOT, stdio: 'ignore' });
  let browserProc = null, cdp = null;
  try {
    const url = `http://127.0.0.1:${devPort}/examples/v0970-ft-staticbatch-singleobject-demo.html`;
    await waitHttpOk(url);
    browserProc = spawn(browserExe, [
      '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
      '--window-size=1280,720', '--enable-webgl', '--ignore-gpu-blocklist', '--no-first-run', '--no-default-browser-check', 'about:blank',
    ], { stdio: 'ignore' });

    let wsUrl = null;
    for (let i = 0; i < 45; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const page = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
      } catch (err) { console.debug?.('[d135-qa] wait cdp:', err?.message || err); }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(wsUrl, '无法连接隔离无头浏览器 CDP');

    cdp = new SrpQaCdp(wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable'); await cdp.send('Console.enable'); await cdp.send('Network.enable'); await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url });

    let ready = false;
    for (let i = 0; i < 80; i += 1) {
      try {
        ready = Boolean(await cdp.eval(`Boolean(window.__V0970_STATIC_SINGLE__ && window.__LAST_SRP_STATS__)`));
        if (ready) break;
      } catch (err) { console.debug?.('[d135-qa] wait v0970:', err?.message || err); }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'v0970 页面未在超时前就绪');

    const activeSnap = await cdp.eval(`(() => ({ api: window.__V0970_STATIC_SINGLE__.getStats(), last: window.__LAST_SRP_STATS__ }))()`);
    assert.equal(activeSnap.api.heroCount, 6);
    assert.equal(activeSnap.last.totalActive, 18, '6 英雄 × 3 部件 = 18 SRP 单物体');
    assert.equal(activeSnap.last.bucketCount, 2, 'v0970 双变体英雄部件应精确聚为 2 个 SRP 变体桶');
    assert.ok(activeSnap.last.pipelineSwitches <= 2);

    // 暂停单物体动画 -> 连续静止帧 SRP Batcher 脏上传字节必须精确归零 (0 B)！
    await cdp.eval(`(() => { document.getElementById('btn-so-anim')?.click(); })()`);
    await new Promise((r) => setTimeout(r, 350));
    const staticSnap = await cdp.eval(`window.__LAST_SRP_STATS__`);
    assert.equal(staticSnap.dirtyUploadBytes, 0, 'v0970 关闭单物体动画后静止帧必须 0 B 脏上传');

    assert.deepEqual(cdp.httpErrors, [], `v0970 HTTP>=400: ${cdp.httpErrors.join('; ')}`);
    assert.deepEqual(cdp.consoleErrors, [], `v0970 console.error: ${cdp.consoleErrors.join('; ')}`);
    assert.deepEqual(cdp.pageErrors, [], `v0970 pageerror: ${cdp.pageErrors.join('; ')}`);
  } finally {
    try { if (cdp) await Promise.race([cdp.send('Browser.close'), new Promise((r) => setTimeout(r, 1500))]); } catch (err) { console.debug?.('[d135-qa] Browser.close:', err?.message || err); }
    cdp?.close();
    try { browserProc?.kill(); } catch (err) { console.debug?.('[d135-qa] browser kill:', err?.message || err); }
    try { devProc?.kill(); } catch (err) { console.debug?.('[d135-qa] dev kill:', err?.message || err); }
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 }); } catch (err) { console.debug?.('[d135-qa] rm profile:', err?.message || err); }
  }
});
