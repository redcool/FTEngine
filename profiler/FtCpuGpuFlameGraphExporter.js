// FtCpuGpuFlameGraphExporter.js — L1 CPU+GPU 分层微秒级火焰图采样器与标准 Chrome Trace Event Format (traceEvents JSON) 导出器（零 GC 环形缓冲 · 0 DOM/Three · <=240L）。

export const FT_FLAME_PROCESS_IDS = Object.freeze({ CPU: 1, GPU: 2 });

export const FT_FLAME_CPU_THREADS = Object.freeze({
  MAIN: 101, PHYSICS: 102, AI: 103,
  ANIMATION: 104, SCENE_UPDATE: 105, CULLING: 106,
});

export const FT_FLAME_GPU_THREADS = Object.freeze({
  GPU_MAIN: 201, VIRTUAL_MESH: 202, SHADOWS: 203, LIGHTING: 204,
  GI: 205, ATMOSPHERE: 206, POST_PROCESS: 207,
});

const THREAD_LABELS = Object.freeze({
  [FT_FLAME_CPU_THREADS.MAIN]: 'CPU · Main Loop',
  [FT_FLAME_CPU_THREADS.PHYSICS]: 'CPU · Physics',
  [FT_FLAME_CPU_THREADS.AI]: 'CPU · AI & Crowd',
  [FT_FLAME_CPU_THREADS.ANIMATION]: 'CPU · Animation',
  [FT_FLAME_CPU_THREADS.SCENE_UPDATE]: 'CPU · Scene Update',
  [FT_FLAME_CPU_THREADS.CULLING]: 'CPU · Frustum/Hi-Z Cull',
  [FT_FLAME_GPU_THREADS.GPU_MAIN]: 'GPU · Queue Main',
  [FT_FLAME_GPU_THREADS.VIRTUAL_MESH]: 'GPU · VirtualMesh',
  [FT_FLAME_GPU_THREADS.SHADOWS]: 'GPU · Shadows (CSM/VSM/Atlas)',
  [FT_FLAME_GPU_THREADS.LIGHTING]: 'GPU · Clustered Lighting',
  [FT_FLAME_GPU_THREADS.GI]: 'GPU · Dynamic GI / GTAO',
  [FT_FLAME_GPU_THREADS.ATMOSPHERE]: 'GPU · Atmosphere / Sky / Fog',
  [FT_FLAME_GPU_THREADS.POST_PROCESS]: 'GPU · PostProcess / TSR',
});

function finiteNonNeg(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : fallback;
}

function resolveGpuThreadForBucket(passName, explicitThreadId) {
  if (Number.isFinite(Number(explicitThreadId))) return Math.trunc(Number(explicitThreadId));
  const lower = String(passName || '').toLowerCase();
  if (/shadow|csm|vsm|atlas/.test(lower)) return FT_FLAME_GPU_THREADS.SHADOWS;
  if (/light|cluster|tile_depth/.test(lower)) return FT_FLAME_GPU_THREADS.LIGHTING;
  if (/gi|ddgi|gtao|ssgi|colormip/.test(lower)) return FT_FLAME_GPU_THREADS.GI;
  if (/sky|fog|atmo|froxel|cloud/.test(lower)) return FT_FLAME_GPU_THREADS.ATMOSPHERE;
  if (/bloom|dof|post|tsr|framegen|blit/.test(lower)) return FT_FLAME_GPU_THREADS.POST_PROCESS;
  if (/vm|vis|cull|raster|resolve|mesh/.test(lower)) return FT_FLAME_GPU_THREADS.VIRTUAL_MESH;
  return FT_FLAME_GPU_THREADS.GPU_MAIN;
}

/** 创建定长环形缓冲、零 GC 热路径的 CPU+GPU 分层火焰图采集与 Chrome Trace JSON 导出器。 */
export function createFtCpuGpuFlameGraphExporter({
  capacity = 4096,
  maxScopeDepth = 32,
  nowMicroseconds = () => (typeof performance !== 'undefined' ? performance.now() * 1000 : Date.now() * 1000),
} = {}) {
  const ringCapacity = Math.max(16, Math.min(65536, Math.trunc(finiteNonNeg(capacity, 4096))));
  const stackLimit = Math.max(4, Math.min(64, Math.trunc(finiteNonNeg(maxScopeDepth, 32))));

  // 预分配平行 TypedArray + 固定槽位，保证采集热路径零对象分配（0 GC）
  const startUsRing = new Float64Array(ringCapacity);
  const durationUsRing = new Float64Array(ringCapacity);
  const pidRing = new Uint16Array(ringCapacity);
  const tidRing = new Uint16Array(ringCapacity);
  const frameRing = new Uint32Array(ringCapacity);
  const depthRing = new Uint8Array(ringCapacity);
  const nameRing = new Array(ringCapacity).fill('');
  const categoryRing = new Array(ringCapacity).fill('');

  // 预分配嵌套 CPU 作用域栈（零 GC）
  const scopeNames = new Array(stackLimit).fill('');
  const scopeCats = new Array(stackLimit).fill('');
  const scopeTids = new Uint16Array(stackLimit);
  const scopeStartUs = new Float64Array(stackLimit);

  let writeCursor = 0, bufferedCount = 0, totalRecordedSamples = 0, overwrittenSamples = 0;
  let activeFrameIndex = 0, openCpuDepth = 0, originTimestampUs = null;

  function pushRecord(pid, tid, name, category, startUs, durationUs, depth) {
    const cleanStart = finiteNonNeg(startUs, 0);
    const cleanDur = finiteNonNeg(durationUs, 0);
    if (originTimestampUs === null || cleanStart < originTimestampUs) originTimestampUs = cleanStart;

    const slot = writeCursor;
    pidRing[slot] = pid & 0xffff;
    tidRing[slot] = tid & 0xffff;
    nameRing[slot] = String(name || 'unnamed_span');
    categoryRing[slot] = String(category || (pid === FT_FLAME_PROCESS_IDS.GPU ? 'gpu' : 'cpu'));
    startUsRing[slot] = cleanStart;
    durationUsRing[slot] = cleanDur;
    frameRing[slot] = activeFrameIndex >>> 0;
    depthRing[slot] = Math.min(255, Math.max(0, Math.trunc(depth)));

    writeCursor = (writeCursor + 1) % ringCapacity;
    totalRecordedSamples += 1;
    if (bufferedCount < ringCapacity) bufferedCount += 1;
    else overwrittenSamples += 1;
  }

  function beginFrame(frameIndex = activeFrameIndex + 1) {
    activeFrameIndex = Math.max(0, Math.trunc(finiteNonNeg(frameIndex, activeFrameIndex + 1)));
    openCpuDepth = 0;
    return activeFrameIndex;
  }

  function beginCpuScope(name, category = 'cpu', threadId = FT_FLAME_CPU_THREADS.MAIN, startUs = nowMicroseconds()) {
    if (openCpuDepth >= stackLimit) return -1;
    const idx = openCpuDepth;
    scopeNames[idx] = String(name || 'cpu_scope');
    scopeCats[idx] = String(category || 'cpu');
    scopeTids[idx] = Math.trunc(finiteNonNeg(threadId, FT_FLAME_CPU_THREADS.MAIN));
    scopeStartUs[idx] = finiteNonNeg(startUs, 0);
    openCpuDepth += 1;
    return idx;
  }

  function endCpuScope(endUs = nowMicroseconds()) {
    if (openCpuDepth <= 0) return 0;
    openCpuDepth -= 1;
    const idx = openCpuDepth;
    const start = scopeStartUs[idx];
    const dur = Math.max(0, finiteNonNeg(endUs, start) - start);
    pushRecord(FT_FLAME_PROCESS_IDS.CPU, scopeTids[idx], scopeNames[idx], scopeCats[idx], start, dur, idx);
    return dur;
  }

  function recordCpuSpan({ name, category = 'cpu', threadId = FT_FLAME_CPU_THREADS.MAIN, startUs = nowMicroseconds(), durationUs = 0, depth = 0 } = {}) {
    pushRecord(FT_FLAME_PROCESS_IDS.CPU, Math.trunc(finiteNonNeg(threadId, FT_FLAME_CPU_THREADS.MAIN)), name, category, startUs, durationUs, depth);
  }

  function recordGpuPass({ name, category = 'gpu', threadId = undefined, startUs = nowMicroseconds(), durationUs = 0, depth = 0 } = {}) {
    const resolvedTid = resolveGpuThreadForBucket(name, threadId);
    pushRecord(FT_FLAME_PROCESS_IDS.GPU, resolvedTid, name, category, startUs, durationUs, depth);
  }

  /** 批量采集单帧 CPU 阶段与 GPU Pass 耗时分布（输入单位支持微秒 us 或毫秒 ms）。 */
  function ingestFrameBreakdown({ frameIndex, frameStartUs = nowMicroseconds(), cpuPhases = [], gpuPasses = [] } = {}) {
    beginFrame(frameIndex !== undefined ? frameIndex : activeFrameIndex + 1);
    let cpuCursor = finiteNonNeg(frameStartUs, 0);
    for (let i = 0; i < cpuPhases.length; i += 1) {
      const phase = cpuPhases[i]; if (!phase) continue;
      const durUs = phase.durationUs !== undefined ? finiteNonNeg(phase.durationUs, 0) : finiteNonNeg(phase.durationMs, 0) * 1000;
      const start = phase.startUs !== undefined ? finiteNonNeg(phase.startUs, cpuCursor) : cpuCursor;
      recordCpuSpan({ name: phase.name, category: phase.category || 'cpu', threadId: phase.threadId ?? FT_FLAME_CPU_THREADS.MAIN, startUs: start, durationUs: durUs, depth: phase.depth || 0 });
      cpuCursor = start + durUs;
    }
    let gpuCursor = finiteNonNeg(frameStartUs, 0);
    for (let i = 0; i < gpuPasses.length; i += 1) {
      const pass = gpuPasses[i]; if (!pass) continue;
      const durUs = pass.durationUs !== undefined ? finiteNonNeg(pass.durationUs, 0) : finiteNonNeg(pass.durationMs, 0) * 1000;
      const start = pass.startUs !== undefined ? finiteNonNeg(pass.startUs, gpuCursor) : gpuCursor;
      recordGpuPass({ name: pass.name, category: pass.category || 'gpu', threadId: pass.threadId, startUs: start, durationUs: durUs, depth: pass.depth || 0 });
      gpuCursor = start + durUs;
    }
  }

  function buildChromeTraceObject({ includeMetadata = true, normalizeTimestamps = true } = {}) {
    const startIdx = bufferedCount === ringCapacity ? writeCursor : 0;
    const baseUs = normalizeTimestamps && originTimestampUs !== null ? originTimestampUs : 0;
    const seenThreads = new Map();
    const spanEvents = new Array(bufferedCount);

    for (let i = 0; i < bufferedCount; i += 1) {
      const slot = (startIdx + i) % ringCapacity;
      const pid = pidRing[slot], tid = tidRing[slot];
      seenThreads.set(`${pid}:${tid}`, { pid, tid });
      spanEvents[i] = {
        name: nameRing[slot], cat: categoryRing[slot], ph: 'X',
        ts: Math.max(0, Number((startUsRing[slot] - baseUs).toFixed(3))),
        dur: Number(durationUsRing[slot].toFixed(3)),
        pid, tid, args: { frame: frameRing[slot], depth: depthRing[slot] },
      };
    }
    spanEvents.sort((a, b) => a.ts - b.ts || a.pid - b.pid || a.args.depth - b.args.depth);

    const traceEvents = [];
    if (includeMetadata) {
      traceEvents.push({ name: 'process_name', ph: 'M', pid: FT_FLAME_PROCESS_IDS.CPU, tid: 0, args: { name: 'FTEngine CPU' } });
      traceEvents.push({ name: 'process_name', ph: 'M', pid: FT_FLAME_PROCESS_IDS.GPU, tid: 0, args: { name: 'FTEngine GPU' } });
      for (const { pid, tid } of seenThreads.values()) {
        traceEvents.push({ name: 'thread_name', ph: 'M', pid, tid, args: { name: THREAD_LABELS[tid] || `Track ${tid}` } });
      }
    }
    for (let i = 0; i < spanEvents.length; i += 1) traceEvents.push(spanEvents[i]);
    return { displayTimeUnit: 'ms', metadata: { exporter: 'FTEngine.FtCpuGpuFlameGraphExporter', bufferedSamples: bufferedCount, ringCapacity, totalRecordedSamples, overwrittenSamples }, traceEvents };
  }

  function exportChromeTraceJson(options = {}) {
    const traceObject = buildChromeTraceObject(options);
    return options.pretty ? JSON.stringify(traceObject, null, 2) : JSON.stringify(traceObject);
  }

  /** 聚合计算 Top-N CPU/GPU 热点耗时摘要表（总耗时/均值/峰值/P95/占比）。 */
  function getHotspotSummary({ topN = 10, domain = 'all' } = {}) {
    const startIdx = bufferedCount === ringCapacity ? writeCursor : 0;
    const groups = new Map();
    let totalDurationUs = 0;
    for (let i = 0; i < bufferedCount; i += 1) {
      const slot = (startIdx + i) % ringCapacity;
      const dom = pidRing[slot] === FT_FLAME_PROCESS_IDS.GPU ? 'gpu' : 'cpu';
      if (domain !== 'all' && dom !== domain) continue;
      const key = `${dom}:${nameRing[slot]}`;
      let entry = groups.get(key);
      if (!entry) { entry = { name: nameRing[slot], domain: dom, category: categoryRing[slot], samples: [], totalUs: 0, maxUs: 0 }; groups.set(key, entry); }
      const d = durationUsRing[slot];
      entry.samples.push(d); entry.totalUs += d; if (d > entry.maxUs) entry.maxUs = d;
      totalDurationUs += d;
    }
    const list = [];
    for (const g of groups.values()) {
      g.samples.sort((a, b) => a - b);
      const p95Us = g.samples[Math.min(g.samples.length - 1, Math.floor((g.samples.length - 1) * 0.95))] || 0;
      list.push({
        name: g.name, domain: g.domain, category: g.category, count: g.samples.length,
        totalMs: Number((g.totalUs / 1000).toFixed(3)), avgMs: Number((g.totalUs / g.samples.length / 1000).toFixed(3)),
        maxMs: Number((g.maxUs / 1000).toFixed(3)), p95Ms: Number((p95Us / 1000).toFixed(3)),
        sharePct: totalDurationUs > 0 ? Number(((g.totalUs / totalDurationUs) * 100).toFixed(2)) : 0,
      });
    }
    list.sort((a, b) => b.totalMs - a.totalMs || a.name.localeCompare(b.name));
    return list.slice(0, Math.max(1, Math.trunc(finiteNonNeg(topN, 10))));
  }

  function reset() { writeCursor = 0; bufferedCount = 0; totalRecordedSamples = 0; overwrittenSamples = 0; openCpuDepth = 0; originTimestampUs = null; }

  return {
    beginFrame, beginCpuScope, endCpuScope, recordCpuSpan, recordGpuPass, ingestFrameBreakdown,
    buildChromeTraceObject, exportChromeTraceJson, getHotspotSummary, reset, dispose: reset,
    getBufferStats: () => ({ capacity: ringCapacity, bufferedCount, totalRecordedSamples, overwrittenSamples, activeFrameIndex, openCpuDepth }),
  };
}
