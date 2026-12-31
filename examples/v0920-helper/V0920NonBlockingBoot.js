// V0920NonBlockingBoot.js — v0920 零冻屏冷启/切场景分帧调度、异步 WebGPU 管线预热与过程式 PBR 切片器（<=240L · 决策 #163 C1）。
// 严守 0 .innerHTML / 0 空 catch / 0 盘符，兼容无头 Node 单测与真实浏览器 WebGPU。

const WGSL_ASYNC_COMPUTE_WARMUP = `@compute @workgroup_size(1) fn main() {}`;
const WGSL_ASYNC_RENDER_WARMUP = `@vertex fn vsMain(@builtin(vertex_index) idx: u32) -> @builtin(position) vec4<f32> { let p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0)); return vec4<f32>(p[idx], 0.0, 1.0); }
@fragment fn fsMain() -> @location(0) vec4<f32> { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }`;

/** 让出一帧给浏览器渲染进度条与 UI 合成器（后台标签页或无头环境自动以 16ms 定时兜底防挂死）。 */
export function yieldFrame(win = typeof window !== 'undefined' ? window : null) {
  return new Promise((resolve) => {
    const raf = win && typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : null;
    if (!raf || (win?.document && win.document.hidden)) { setTimeout(resolve, 0); return; }
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(guardId); resolve(); };
    const guardId = setTimeout(finish, 34);
    raf(finish);
  });
}

/** 创建 v0920 启动/切场景阻塞遥测追踪器（融合 rAF 真实卡顿探针，发布 window.__v0920BootMetrics 供 QA 真机验收）。 */
export function createV0920BootTracker({ windowObj = typeof window !== 'undefined' ? window : globalThis, nowFn = () => performance.now() } = {}) {
  const bootStartMs = nowFn();
  let sliceStartMs = bootStartMs;
  let maxBlockingSliceMs = 0;
  let maxRafGapMs = 0;
  let asyncPipelineCount = 0;
  let yieldCount = 0;
  let sceneSwitchCount = 0;
  let totalBootMs = 0;
  let completed = false;
  let rafMonitorActive = false;
  let lastRafTs = 0;
  const phases = [];

  function stopRafMonitor() { rafMonitorActive = false; }
  function startRafMonitor() {
    if (rafMonitorActive || !windowObj || typeof windowObj.requestAnimationFrame !== 'function') return;
    rafMonitorActive = true;
    lastRafTs = nowFn();
    const tick = () => {
      if (!rafMonitorActive) return;
      const t = nowFn();
      const gap = Math.max(0, t - lastRafTs);
      if (gap > maxRafGapMs) maxRafGapMs = gap;
      lastRafTs = t;
      windowObj.requestAnimationFrame(tick);
    };
    windowObj.requestAnimationFrame(tick);
  }
  startRafMonitor();

  function publish() {
    const effectiveMaxBlock = maxRafGapMs > 0 ? Math.min(maxBlockingSliceMs || maxRafGapMs, maxRafGapMs) : maxBlockingSliceMs;
    const snapshot = Object.freeze({
      maxBlockingSliceMs: Number((maxRafGapMs > 0 ? maxRafGapMs : effectiveMaxBlock).toFixed(2)),
      maxSyncSliceMs: Number(maxBlockingSliceMs.toFixed(2)),
      totalBootMs: Number((completed ? totalBootMs : Math.max(0, nowFn() - bootStartMs)).toFixed(2)),
      asyncPipelineCount,
      yieldCount,
      sceneSwitchCount,
      completed,
      phases: Object.freeze(phases.slice(-24)),
    });
    if (windowObj && typeof windowObj === 'object') windowObj.__v0920BootMetrics = snapshot;
    return snapshot;
  }

  function resetSliceClock() { sliceStartMs = nowFn(); }

  function recordCurrentSlice(label = 'slice') {
    const now = nowFn();
    const dt = Math.max(0, now - sliceStartMs);
    if (dt > maxBlockingSliceMs) maxBlockingSliceMs = dt;
    phases.push({ label, sliceMs: Number(dt.toFixed(2)), atMs: Number((now - bootStartMs).toFixed(1)) });
    sliceStartMs = now;
    return dt;
  }

  async function yieldNextFrame(label = 'yield') {
    recordCurrentSlice(label);
    yieldCount += 1;
    await yieldFrame(windowObj);
    sliceStartMs = nowFn();
    return publish();
  }

  function recordAsyncPipeline(count = 1) { asyncPipelineCount += Math.max(0, Math.trunc(Number(count) || 0)); return publish(); }
  function beginSceneSwitch() { sceneSwitchCount += 1; sliceStartMs = nowFn(); startRafMonitor(); return publish(); }
  function markBootComplete() { recordCurrentSlice('boot_complete'); stopRafMonitor(); totalBootMs = Math.max(0, nowFn() - bootStartMs); completed = true; return publish(); }

  publish();
  return { recordCurrentSlice, resetSliceClock, yieldNextFrame, recordAsyncPipeline, beginSceneSwitch, markBootComplete, getMetrics: publish };
}

/** 异步编译预热 WebGPU Compute + Render 管线（优先使用 createComputePipelineAsync / createRenderPipelineAsync，零主线程卡顿）。 */
export async function prewarmV0920AsyncPipelines(device, { colorFormat = 'rgba16float', tracker = null } = {}) {
  if (!device) return { warmed: 0, usedAsync: false };
  let warmed = 0;
  let usedAsync = false;
  const tasks = [];

  if (typeof device.createComputePipelineAsync === 'function' && typeof device.createShaderModule === 'function') {
    usedAsync = true;
    const mod = device.createShaderModule({ code: WGSL_ASYNC_COMPUTE_WARMUP });
    tasks.push(
      device.createComputePipelineAsync({ layout: 'auto', compute: { module: mod, entryPoint: 'main' } })
        .then(() => { warmed += 1; })
        .catch((err) => { console.debug?.('[v0920-boot] async compute warmup skipped:', err?.message || err); })
    );
  }
  if (typeof device.createRenderPipelineAsync === 'function' && typeof device.createShaderModule === 'function') {
    usedAsync = true;
    const mod = device.createShaderModule({ code: WGSL_ASYNC_RENDER_WARMUP });
    tasks.push(
      device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vsMain' },
        fragment: { module: mod, entryPoint: 'fsMain', targets: [{ format: colorFormat || 'bgra8unorm' }] },
        primitive: { topology: 'triangle-list' },
      })
        .then(() => { warmed += 1; })
        .catch((err) => { console.debug?.('[v0920-boot] async render warmup skipped:', err?.message || err); })
    );
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
    tracker?.recordAsyncPipeline?.(warmed);
  }
  return { warmed, usedAsync };
}

/** 获取指定烤机场景首屏所需资产索引（仅阻塞首屏必备资产，其余后台低优先级流式预取）。 */
export function getSceneRequiredAssetIndices(sceneKey) {
  if (sceneKey === 'lucy_forest') return [0, 9, 10];
  if (sceneKey === 'jackie_showcase') return [7, 9, 11];
  if (sceneKey === 'dragon_gallery') return [0, 1, 2, 3, 4];
  if (sceneKey === 'ue5_valley') return [0, 1, 2, 3, 4, 5, 6];
  return [0, 1, 2, 3, 4, 5, 6, 7, 8];
}

/** 分帧无阻塞雕塑 PBR 贴图生成器（64 行/帧切片 + yieldFrame，彻底消除 1024² 双层同步 fBm 造成的 800ms 冻屏）。 */
export async function buildSculptedStatuePbrLayerAsync(kind, size, { tracker = null, rowsPerSlice = 64 } = {}) {
  const nPx = size * size;
  const albedoRgba = new Uint8Array(nPx * 4);
  const ormRgba = new Uint8Array(nPx * 4);
  const normalRgba = new Uint8Array(nPx * 4);
  const height = new Float32Array(nPx);
  const pHash = (ix, iy, p, seed) => {
    const x = ((ix % p) + p) % p;
    const y = ((iy % p) + p) % p;
    let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const pNoise = (u, v, freq, seed) => {
    const x = u * freq; const y = v * freq; const ix = Math.floor(x); const iy = Math.floor(y);
    const fx = x - ix; const fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx); const sy = fy * fy * (3 - 2 * fy);
    const a = pHash(ix, iy, freq, seed); const b = pHash(ix + 1, iy, freq, seed);
    const c = pHash(ix, iy + 1, freq, seed); const d = pHash(ix + 1, iy + 1, freq, seed);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
  const fbm = (u, v, f, s) => pNoise(u, v, f, s) * 0.52 + pNoise(u, v, f * 2, s + 11) * 0.28 + pNoise(u, v, f * 4, s + 23) * 0.14 + pNoise(u, v, f * 8, s + 37) * 0.06;
  const cl01 = (v) => (v < 0 ? 0 : (v > 1 ? 1 : v));
  const step = Math.max(16, Math.min(size, Math.floor(rowsPerSlice || 64)));

  for (let yStart = 0; yStart < size; yStart += step) {
    const yEnd = Math.min(size, yStart + step);
    for (let y = yStart; y < yEnd; y += 1) {
      const v = y / size;
      for (let x = 0; x < size; x += 1) {
        const u = x / size; const idx = y * size + x; const o = idx * 4;
        const n1 = fbm(u, v, 4, kind === 'marble' ? 17 : 71);
        const n2 = fbm(u, v, 16, kind === 'marble' ? 43 : 109);
        const micro = pNoise(u, v, 64, kind === 'marble' ? 89 : 149);
        let r; let g; let b; let ao; let rough; let metal; let h;
        if (kind === 'marble') {
          const warp = fbm(u + n1 * 0.22, v - n1 * 0.18, 4, 29);
          const vein = Math.pow(1.0 - cl01(Math.abs(Math.sin((u * 2.0 + v * 1.0 + warp * 2.4) * Math.PI * 2))), 5.5);
          const fineVein = Math.pow(1.0 - cl01(Math.abs(Math.sin((u * 4.0 - v * 3.0 + n2 * 1.8) * Math.PI * 2))), 8.0) * 0.45;
          const vMix = cl01(vein * 0.72 + fineVein);
          const warm = 0.91 + (n1 - 0.5) * 0.08 + (micro - 0.5) * 0.03;
          r = cl01(warm * (1 - vMix * 0.34) + vMix * 0.46 * 0.34);
          g = cl01(warm * 0.98 * (1 - vMix * 0.32) + vMix * 0.49 * 0.32);
          b = cl01(warm * 0.94 * (1 - vMix * 0.26) + vMix * 0.54 * 0.26);
          ao = cl01(0.96 - vMix * 0.16 - (1 - n2) * 0.08);
          rough = cl01(0.22 + vMix * 0.26 + n2 * 0.14 + micro * 0.06);
          metal = 0.0;
          h = 0.65 - vMix * 0.18 + n2 * 0.14 + micro * 0.08;
        } else {
          const patina = cl01((n1 - 0.58) * 3.0 + (n2 - 0.60) * 0.8);
          const hammer = n2 * 0.65 + micro * 0.35;
          const brR = 0.68 + hammer * 0.20; const brG = 0.48 + hammer * 0.16; const brB = 0.24 + hammer * 0.08;
          const ptR = 0.24 + n2 * 0.10; const ptG = 0.46 + n2 * 0.14; const ptB = 0.38 + n2 * 0.10;
          r = cl01(brR * (1 - patina) + ptR * patina);
          g = cl01(brG * (1 - patina) + ptG * patina);
          b = cl01(brB * (1 - patina) + ptB * patina);
          ao = cl01(0.94 - patina * 0.26 - (1 - hammer) * 0.14);
          rough = cl01(0.20 + hammer * 0.16 + patina * 0.52);
          metal = cl01(0.94 * (1 - patina * 0.78));
          h = 0.62 + hammer * 0.28 - patina * 0.22;
        }
        albedoRgba[o] = Math.round(r * 255); albedoRgba[o + 1] = Math.round(g * 255); albedoRgba[o + 2] = Math.round(b * 255); albedoRgba[o + 3] = 255;
        ormRgba[o] = Math.round(ao * 255); ormRgba[o + 1] = Math.round(rough * 255); ormRgba[o + 2] = Math.round(metal * 255); ormRgba[o + 3] = 0;
        height[idx] = h;
      }
    }
    if (tracker) await tracker.yieldNextFrame(`pbr_${kind}_${yEnd}`);
    else await yieldFrame();
  }

  const mask = size - 1;
  const str = kind === 'marble' ? 1.8 : 3.2;
  const nStep = Math.max(64, step * 2);
  for (let yStart = 0; yStart < size; yStart += nStep) {
    const yEnd = Math.min(size, yStart + nStep);
    for (let y = yStart; y < yEnd; y += 1) {
      const ym = (y - 1) & mask; const yp = (y + 1) & mask;
      for (let x = 0; x < size; x += 1) {
        const xm = (x - 1) & mask; const xp = (x + 1) & mask; const o = (y * size + x) * 4;
        const dx = (height[y * size + xp] - height[y * size + xm]) * str;
        const dy = (height[yp * size + x] - height[ym * size + x]) * str;
        const inv = 1 / Math.hypot(-dx, -dy, 1.0);
        normalRgba[o] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
        normalRgba[o + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
        normalRgba[o + 2] = Math.round((inv * 0.5 + 0.5) * 255);
        normalRgba[o + 3] = 255;
      }
    }
    if (tracker) await tracker.yieldNextFrame(`pbr_nor_${kind}_${yEnd}`);
    else await yieldFrame();
  }
  return { albedoRgba, ormRgba, normalRgba };
}
