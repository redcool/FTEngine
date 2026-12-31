// V1000AsyncBootToolkit.js — v1000 四轨统一非阻塞冷启工具箱（createRenderPipelineAsync/createComputePipelineAsync 预热 + 分帧切片 + 长帧遥测，<=280L）。
// 零 Emoji / 零空 catch / 零盘符：启动后即刻还原 GPUDevice 原生方法，保证稳态 0 BindGroup 分配与零额外运行时开销。

import { buildV1000PipelinePrewarmSpecs } from './V1000PipelinePrewarmSpecs.js';

/** 让出主线程一帧（优先 requestAnimationFrame 并附 20ms 超时保护，防后台/无头页签挂起）。 */
export function yieldFrame() {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      globalThis.requestAnimationFrame(done);
      setTimeout(done, 20);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function hashWgsl(code) {
  const s = String(code || '');
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return `${s.length}_${(h1 >>> 0).toString(16)}_${(h2 >>> 0).toString(16)}`;
}

/** 创建冷启主线程连续阻塞切片追踪器（输出 window.__v1000BootMetrics 契约对象）。 */
export function createBootMetricsTracker({
  nowFn = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()),
  yieldFn = yieldFrame,
} = {}) {
  const bootStartMs = nowFn();
  let sliceStartMs = bootStartMs, maxBlockingSliceMs = 0, asyncPipelineCount = 0, yieldCount = 0, rafTicksDuringBoot = 0;
  let rafId = 0, rafActive = false;
  const sliceLog = [];

  if (typeof globalThis.requestAnimationFrame === 'function') {
    rafActive = true;
    const tick = () => {
      if (!rafActive) return;
      rafTicksDuringBoot += 1;
      rafId = globalThis.requestAnimationFrame(tick);
    };
    rafId = globalThis.requestAnimationFrame(tick);
  }

  function recordSlice(label) {
    const now = nowFn();
    const dur = Math.max(0, now - sliceStartMs);
    if (dur > maxBlockingSliceMs) maxBlockingSliceMs = dur;
    sliceLog.push({ label: String(label || 'slice'), ms: Number(dur.toFixed(2)) });
    sliceStartMs = now;
    return dur;
  }

  async function yieldSlice(label) {
    recordSlice(label);
    yieldCount += 1;
    await yieldFn();
    sliceStartMs = nowFn();
  }

  const snapshot = () => ({
    maxBlockingSliceMs: Number(maxBlockingSliceMs.toFixed(2)),
    totalBootMs: Number(Math.max(0, nowFn() - bootStartMs).toFixed(2)),
    asyncPipelineCount, yieldCount, rafTicksDuringBoot, sliceLog: sliceLog.slice(),
  });

  return {
    recordSlice, yieldSlice, snapshot,
    resetSliceClock() { sliceStartMs = nowFn(); },
    recordAsyncPipeline(count = 1) { asyncPipelineCount += Math.max(0, Math.trunc(Number(count) || 0)); },
    finalize(finalLabel = 'boot_complete') {
      recordSlice(finalLabel);
      rafActive = false;
      if (rafId && typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(rafId);
      return snapshot();
    },
  };
}

/** 安全调用 WebGPU createRenderPipelineAsync（在不支持异步编译的 mock 设备平滑回退同步）。 */
export async function createRenderPipelineSafeAsync(device, desc, tracker = null) {
  if (typeof device?.createRenderPipelineAsync === 'function') {
    const pipe = await device.createRenderPipelineAsync(desc);
    tracker?.recordAsyncPipeline?.(1);
    return pipe;
  }
  return device.createRenderPipeline(desc);
}

/** 安全调用 WebGPU createComputePipelineAsync（在不支持异步编译的 mock 设备平滑回退同步）。 */
export async function createComputePipelineSafeAsync(device, desc, tracker = null) {
  if (typeof device?.createComputePipelineAsync === 'function') {
    const pipe = await device.createComputePipelineAsync(desc);
    tracker?.recordAsyncPipeline?.(1);
    return pipe;
  }
  return device.createComputePipeline(desc);
}

/** 为冷启阶段在 GPUDevice 上安装临时异步管线预热缓存代理，完工即 restore() 彻底还原零运行时开销。 */
export function installAsyncPrewarmCacheOnDevice(device, tracker = null) {
  const origShader = device.createShaderModule.bind(device);
  const origBgl = typeof device.createBindGroupLayout === 'function' ? device.createBindGroupLayout.bind(device) : null;
  const origPl = typeof device.createPipelineLayout === 'function' ? device.createPipelineLayout.bind(device) : null;
  const origCompute = device.createComputePipeline.bind(device);
  const origRender = device.createRenderPipeline.bind(device);
  const modHash = new WeakMap(), layKey = new WeakMap();
  const shaderCache = new Map(), bglCache = new Map(), plCache = new Map(), computeCache = new Map(), renderCache = new Map();
  let hitCount = 0, missCount = 0, restored = false;

  const getShader = (code) => {
    const key = hashWgsl(code);
    let mod = shaderCache.get(key);
    if (!mod) { mod = origShader({ code }); modHash.set(mod, key); shaderCache.set(key, mod); }
    return mod;
  };
  const getBgl = (desc) => {
    const key = JSON.stringify(desc?.entries || []);
    let bgl = bglCache.get(key);
    if (!bgl && origBgl) { bgl = origBgl(desc); layKey.set(bgl, key); bglCache.set(key, bgl); }
    return bgl;
  };
  const getPl = (desc) => {
    const key = JSON.stringify((desc?.bindGroupLayouts || []).map((b) => layKey.get(b) || 'ext'));
    let pl = plCache.get(key);
    if (!pl && origPl) { pl = origPl(desc); layKey.set(pl, key); plCache.set(key, pl); }
    return pl;
  };
  const cKey = (d) => `${d?.layout === 'auto' ? 'auto' : (layKey.get(d?.layout) || 'c')}|${modHash.get(d?.compute?.module) || 'u'}|${d?.compute?.entryPoint || 'main'}`;
  const rKey = (d) => JSON.stringify([
    d?.layout === 'auto' ? 'auto' : (layKey.get(d?.layout) || 'c'),
    modHash.get(d?.vertex?.module) || 'u', d?.vertex?.entryPoint || '', d?.vertex?.buffers || null,
    d?.fragment ? (modHash.get(d.fragment.module) || 'u') : 'none', d?.fragment?.entryPoint || '', d?.fragment?.targets || null,
    d?.primitive || null, d?.depthStencil || null,
  ]);

  device.createShaderModule = (d) => (d?.code ? getShader(d.code) : origShader(d));
  if (origBgl) device.createBindGroupLayout = (d) => getBgl(d);
  if (origPl) device.createPipelineLayout = (d) => getPl(d);
  device.createComputePipeline = (d) => { const c = computeCache.get(cKey(d)); if (c) { hitCount += 1; return c; } missCount += 1; return origCompute(d); };
  device.createRenderPipeline = (d) => { const c = renderCache.get(rKey(d)); if (c) { hitCount += 1; return c; } missCount += 1; return origRender(d); };

  async function prewarmSpec(sp) {
    if (sp.kind === 'compute') {
      const desc = { layout: 'auto', compute: { module: getShader(sp.code), entryPoint: sp.entryPoint || 'main' } };
      const k = cKey(desc);
      if (!computeCache.has(k)) computeCache.set(k, await createComputePipelineSafeAsync(device, desc, tracker));
      return true;
    }
    const layout = (Array.isArray(sp.bglEntries) && origBgl && origPl) ? getPl({ bindGroupLayouts: [getBgl({ entries: sp.bglEntries })] }) : 'auto';
    const desc = {
      layout,
      vertex: { module: getShader(sp.vertCode), entryPoint: sp.vertEntry, ...(sp.buffers ? { buffers: sp.buffers } : {}) },
      ...(sp.fragCode ? { fragment: { module: getShader(sp.fragCode), entryPoint: sp.fragEntry, targets: sp.targets || [] } } : {}),
      ...(sp.primitive ? { primitive: sp.primitive } : {}), ...(sp.depthStencil ? { depthStencil: sp.depthStencil } : {}),
    };
    const k = rKey(desc);
    if (!renderCache.has(k)) renderCache.set(k, await createRenderPipelineSafeAsync(device, desc, tracker));
    return true;
  }

  async function prewarmSpecsAsync(specs, { batchSize = 3, onProgress = null } = {}) {
    const total = specs.length, step = Math.max(1, Math.trunc(Number(batchSize) || 3));
    for (let i = 0; i < total; i += step) {
      const chunk = specs.slice(i, i + step);
      const promises = chunk.map((sp) => prewarmSpec(sp).catch((err) => { console.warn(`[V1000AsyncBoot] prewarm skip (${sp.label}):`, err?.message || err); return false; }));
      tracker?.recordSlice?.(`prewarm_submit_${Math.min(total, i + chunk.length)}`);
      await Promise.all(promises);
      tracker?.resetSliceClock?.();
      const done = Math.min(total, i + chunk.length);
      onProgress?.({ done, total, progress: done / Math.max(1, total), label: chunk[chunk.length - 1]?.label || '' });
      if (tracker) await tracker.yieldSlice(`prewarm_wave_${done}`); else await yieldFrame();
    }
  }

  function restore() {
    if (restored) return { hitCount, missCount };
    restored = true;
    delete device.createShaderModule;
    if (origBgl) delete device.createBindGroupLayout;
    if (origPl) delete device.createPipelineLayout;
    delete device.createComputePipeline;
    delete device.createRenderPipeline;
    return { hitCount, missCount };
  }

  return { prewarmSpecsAsync, restore, getStats: () => ({ hitCount, missCount, cachedCompute: computeCache.size, cachedRender: renderCache.size }) };
}

/** 预初始化高配 WebGPU Device 并按波次异步预热全部四轨核心管线，返回透传给 VirtualMeshRenderer 的 navigatorObj。 */
export async function initPrewarmedV1000WebGpu({
  canvas, navigatorObj = globalThis.navigator, hdrFormat = 'rgba16float', tracker = null, onDeviceLost = null, onProgress = null,
} = {}) {
  if (!navigatorObj?.gpu || !canvas) return { ok: false, reason: 'webgpu_unavailable' };
  const adapter = await navigatorObj.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return { ok: false, reason: 'no_webgpu_adapter' };
  const reqLimits = {};
  if (adapter.limits?.maxStorageBufferBindingSize) reqLimits.maxStorageBufferBindingSize = Math.min(adapter.limits.maxStorageBufferBindingSize, 512 * 1024 * 1024);
  if (adapter.limits?.maxBufferSize) reqLimits.maxBufferSize = Math.min(adapter.limits.maxBufferSize, 512 * 1024 * 1024);
  const reqFeatures = ['timestamp-query', 'texture-compression-bc', 'texture-compression-astc', 'subgroups'].filter((f) => adapter.features?.has?.(f));
  const devDesc = {};
  if (Object.keys(reqLimits).length) devDesc.requiredLimits = reqLimits;
  if (reqFeatures.length) devDesc.requiredFeatures = reqFeatures;
  const device = await adapter.requestDevice(Object.keys(devDesc).length ? devDesc : undefined);
  tracker?.resetSliceClock?.();
  if (typeof onDeviceLost === 'function') device.lost?.then?.((info) => onDeviceLost(info));
  const canvasFormat = navigatorObj.gpu.getPreferredCanvasFormat();
  if (tracker) await tracker.yieldSlice('webgpu_device_acquired');

  const cache = installAsyncPrewarmCacheOnDevice(device, tracker);
  await cache.prewarmSpecsAsync(buildV1000PipelinePrewarmSpecs({ canvasFormat, hdrFormat }), { batchSize: 6, onProgress });
  const passthroughAdapter = { features: adapter.features, limits: adapter.limits, requestDevice: async () => device };
  const passthroughNavigator = { gpu: { requestAdapter: async () => passthroughAdapter, getPreferredCanvasFormat: () => canvasFormat } };
  return { ok: true, device, canvasFormat, passthroughNavigator, restoreDevice: cache.restore, getPrewarmStats: cache.getStats };
}

/** 分帧生成并打包 50,000 FT-Instance 实例数组（每 sliceSize 个即让出主线程，杜绝一次性大循环卡顿）。 */
export async function buildSlicedInstancesAsync(count = 50000, { sliceSize = 5000, packFn = null, tracker = null, onProgress = null } = {}) {
  const instItems = new Array(count);
  const instancesFloat32 = typeof packFn === 'function' ? new Float32Array(Math.max(1, count) * 16) : null;
  let seed = 1337;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const step = Math.max(500, Math.trunc(Number(sliceSize) || 5000));
  for (let start = 0; start < count; start += step) {
    const end = Math.min(count, start + step);
    const slice = [];
    for (let i = start; i < end; i += 1) {
      const a = rand() * Math.PI * 2, r = 24 + Math.pow(rand(), 0.72) * 410;
      const sx = 0.55 + rand() * 1.45, sy = 0.7 + rand() * 2.6, sz = 0.55 + rand() * 1.45;
      let ix = Math.cos(a) * r, iz = Math.sin(a) * r;
      if (Math.abs(ix) < 11.5 && iz > -35.0 && iz < -13.0) iz -= 26.0;
      const item = {
        x: ix, y: -0.2, z: iz, radius: Math.max(sx, sy, sz) * 1.5, yaw: rand() * Math.PI * 2, sx, sy, sz,
        r: 0.72 + rand() * 0.28, g: 0.68 + rand() * 0.28, b: 0.60 + rand() * 0.35,
        materialId: i % 6, lod0Dist: 65, lod1Dist: 175, visible: true,
      };
      instItems[i] = item;
      slice.push(item);
    }
    if (instancesFloat32) instancesFloat32.set(packFn(slice), start * 16);
    onProgress?.({ done: end, total: count, progress: end / Math.max(1, count) });
    if (tracker) await tracker.yieldSlice(`inst_slice_${end}`); else await yieldFrame();
  }
  return { instItems, instancesFloat32 };
}

/** 分帧构建 320 栋 FT-StaticBatch 建筑，按片让出主线程。 */
export async function buildSlicedStaticBatchAsync(batchMerger, buildBoxMesh, { totalBuildings = 320, sliceSize = 64, tracker = null, onProgress = null } = {}) {
  const staticItemIds = [], staticPickSpecs = [];
  const step = Math.max(16, Math.trunc(Number(sliceSize) || 64));
  for (let start = 0; start < totalBuildings; start += step) {
    const end = Math.min(totalBuildings, start + step);
    for (let i = start; i < end; i += 1) {
      const ring = 22 + (i % 6) * 14, a = (i / totalBuildings) * Math.PI * 2 * 5 + (i % 6) * 0.3;
      const bx = Math.cos(a) * ring, bz = Math.sin(a) * ring;
      if (Math.abs(bx) < 12.5 && bz > -36.0 && bz < -12.0) continue;
      const bw = 2.6 + (i % 3) * 1.1, bh = 3.2 + (i % 5) * 1.9, bd = 2.6 + ((i + 1) % 3) * 1.1;
      const box = buildBoxMesh(bw, bh, bd, 0, bh * 0.5 - 0.2, 0);
      const id = `outpost_${i}`;
      staticItemIds.push(id);
      staticPickSpecs.push({ id, name: `哨站合批建筑 #${i}`, x: bx, y: bh * 0.5 - 0.2, z: bz, hw: bw * 0.5, hh: bh * 0.5, hd: bd * 0.5, matId: i % 6 });
      batchMerger.addStaticMesh({
        itemId: id, x: bx, y: 0, z: bz, materialKey: `mat_${i % 6}`, materialId: i % 6,
        positions: box.positions, normals: box.normals, uvs: box.uvs, indices: box.indices,
      });
    }
    onProgress?.({ done: end, total: totalBuildings, progress: end / Math.max(1, totalBuildings) });
    if (tracker) await tracker.yieldSlice(`static_slice_${end}`); else await yieldFrame();
  }
  return { staticItemIds, staticPickSpecs };
}
