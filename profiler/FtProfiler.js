// FtProfiler.js — L1 全引擎唯一性能与诊断中枢统一门面（FTEngine v0.1.1.0 Stage R2）。
// 严格落实圆桌 M-20261211-001 冻结的 window.__ftProfiler.getSnapshot() 6 组零 GC 契约（schemaVersion: 2）：
//   1. 渲染与画质：backend / qualityPreset / drsScale / resolutionScale / fps / frameTimeMs.{avg,p95,p99} / drawCalls / triangles / activeTextureUnits / normalMrtMode / aaMode / terrainTextureMode
//   2. 显存与稳态：memory.{geometries,textures,programs,textureSlotsUsed} / gpuMemory.{geometries,textures,programs} / soakDelta.{geometriesDelta,texturesDelta}
//   3. 真实 DOM 视口：viewport.{cssW,cssH,canvasW,canvasH,dpr,domCanvasRatio,pixelMatch1to1}（绑定真 Canvas 实读 getBoundingClientRect()）
//   4. 流式与异步：streaming.{mainThreadUploadMs,queuedJobs,canceledJobs,workerMode,activeChunks} / originShiftCount
//   5. AI 与域耗时：ai.{activeCount,lodBuckets,activeTokenHolders,maxTokens,stuckRecoveries,flowFieldRebuildMs} / domains.{physicsMs,aiMs,renderMs,audioMs,streamingMs,workerQueueDepth}
//   6. 稳定性与现有诊断并轨：contextLostCount / contextRestoredCount / runtimeDomAllocations / warningCount / errorCount + 扩展槽

import { createFrameTimingTracker } from './FrameTimingTracker.js';
import { GPU_TIME_SOURCES, createGpuTimerQueryRing } from './GpuTimerQueryRing.js';
import { createMemoryTracker } from './MemoryTracker.js';
import { createPerfOverlayHud } from './PerfOverlayHud.js';
import { createRenderStatsCollector } from './RenderStatsCollector.js';

export const FT_PROFILER_SCHEMA_VERSION = 2;

function numOr(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 创建全引擎统一零 GC FtProfiler（支持挂载/卸载只读 window.__ftProfiler）。
 */
export function createFtProfiler({
  windowSize = 120,
  canvas = null,
  renderer = null,
  attachWindow = false,
  hudTitle = 'FTProfiler v2 · FTEngine',
} = {}) {
  const frameTiming = createFrameTimingTracker({ windowSize });
  const renderStats = createRenderStatsCollector();
  const memoryTracker = createMemoryTracker();
  const gpuTimer = createGpuTimerQueryRing({ gl: renderer && typeof renderer.getContext === 'function' ? renderer.getContext() : null });
  const hud = createPerfOverlayHud({ title: hudTitle });

  let boundCanvas = canvas || null;
  let boundRenderer = renderer || null;
  let windowTarget = null;
  let installedHandle = null;
  let disposed = false;

  // 单一预分配常驻快照对象：每次 getSnapshot() 原地刷新并返回同一引用，严格 0 GC 堆分配
  const snapshot = {
    schemaVersion: FT_PROFILER_SCHEMA_VERSION,
    // Group 1: 渲染与画质
    backend: 'webgl2',
    qualityPreset: 'high',
    drsScale: 1.0,
    resolutionScale: 1.0,
    fps: 0,
    frameTimeMs: { avg: 0, p95: 0, p99: 0 },
    drawCalls: 0,
    triangles: 0,
    activeTextureUnits: 0,
    passTextureUnits: { forward: 0, water: 0, box: 0, post: 0 },
    maxPassTextureUnits: 0,
    passTextureUnitsWithinLimit: true,
    normalMrtMode: 'full',
    aaMode: 'edge_luma',
    terrainTextureMode: 'splat4_orm',
    // Group 2: 显存与稳态
    memory: { geometries: 0, textures: 0, programs: 0, textureSlotsUsed: 0 },
    gpuMemory: { geometries: 0, textures: 0, programs: 0 },
    soakDelta: { geometriesDelta: 0, texturesDelta: 0 },
    // Group 3: 真实 DOM 视口
    viewport: { cssW: 0, cssH: 0, canvasW: 0, canvasH: 0, dpr: 1, domCanvasRatio: 0, pixelMatch1to1: false },
    // Group 4: 流式与异步
    streaming: { mainThreadUploadMs: 0, queuedJobs: 0, canceledJobs: 0, workerMode: 'main_fallback', activeChunks: 0 },
    originShiftCount: 0,
    // Group 5: AI 与域耗时
    ai: { activeCount: 0, lodBuckets: { near: 0, mid: 0, far: 0 }, activeTokenHolders: 0, maxTokens: 0, stuckRecoveries: 0, flowFieldRebuildMs: 0 },
    domains: { physicsMs: 0, aiMs: 0, renderMs: 0, audioMs: 0, streamingMs: 0, workerQueueDepth: 0 },
    // Unity Statistics 风格零 GC 细分槽（v0.4.3.0 决策 #67，完全兼容 schemaVersion: 2）
    cpu: {
      mainMs: 0,
      simMs: 0,
      physicsMs: 0,
      aiMs: 0,
      renderSubmitMs: 0,
      audioMs: 0,
    },
    gpu: {
      frameMs: 0,
      source: GPU_TIME_SOURCES.CPU_ESTIMATE,
      batches: 0,
      setPassCalls: 0,
      vertices: 0,
      vramEstMb: 0,
      shadowMapSize: 0,
    },
    jsHeapMb: 0,
    activeParticles: 0,
    // Group 6: 稳定性与现有诊断并轨
    contextLostCount: 0,
    contextRestoredCount: 0,
    runtimeDomAllocations: 0,
    warningCount: 0,
    errorCount: 0,
    // Phase I-3 零 GC 后效与反射诊断槽（与 FTCommonTools QaProbeProtocol v1.2+ 完全对齐）
    postProcess: {
      bloomLevels: 0,
      bloomMs: 0,
      gtaoActive: false,
      gtaoMs: 0,
      dofEnabled: false,
      ssprMode: 'webgl2_ibl_fallback',
      ssprMs: 0,
      rtRebuildCount: 0,
      drsUvClampActive: true,
    },
    // Phase I-4 零 GC 3D 动态 SDF 文字诊断槽（与 FTCommonTools QaProbeProtocol v1.2+ 完全对齐）
    sdfText: {
      atlasBytes: 0,
      atlasOccupancy: 0,
      activeGlyphCount: 0,
      lruEvictions: 0,
      drawCalls: 0,
      backpressureSkips: 0,
    },
    anim: {
      gpuVatInstances: 0,
      cpuSkinnedCount: 0,
      rigidProceduralCount: 0,
      animMs: 0,
      cpuFallbackWarning: false,
    },
    physics: {
      cpuQueryMs: 0,
      gpuParticleCount: 0,
    },
    extensions: {
      suppressedOverheadInFogCount: 0,
      lastPlayerDitherOpacity: 1.0,
    },
  };

  function bindCanvas(canvasEl) {
    boundCanvas = canvasEl || null;
  }

  function bindRenderer(rendererObj) {
    boundRenderer = rendererObj || null;
    if (boundRenderer && typeof boundRenderer.getContext === 'function') {
      gpuTimer.bindGl(boundRenderer.getContext());
    }
  }

  function recordCpuBreakdown(patch = {}) {
    if (disposed || !patch || typeof patch !== 'object') return;
    const c = snapshot.cpu;
    if (patch.mainMs !== undefined) c.mainMs = Number(Math.max(0, numOr(patch.mainMs, 0)).toFixed(4));
    if (patch.simMs !== undefined) c.simMs = Number(Math.max(0, numOr(patch.simMs, 0)).toFixed(4));
    if (patch.physicsMs !== undefined) { c.physicsMs = Number(Math.max(0, numOr(patch.physicsMs, 0)).toFixed(4)); snapshot.domains.physicsMs = c.physicsMs; }
    if (patch.aiMs !== undefined) { c.aiMs = Number(Math.max(0, numOr(patch.aiMs, 0)).toFixed(4)); snapshot.domains.aiMs = c.aiMs; }
    if (patch.renderSubmitMs !== undefined) { c.renderSubmitMs = Number(Math.max(0, numOr(patch.renderSubmitMs, 0)).toFixed(4)); snapshot.domains.renderMs = c.renderSubmitMs; }
    if (patch.audioMs !== undefined) { c.audioMs = Number(Math.max(0, numOr(patch.audioMs, 0)).toFixed(4)); snapshot.domains.audioMs = c.audioMs; }
  }

  function recordGpuStats(patch = {}) {
    if (disposed || !patch || typeof patch !== 'object') return;
    const g = snapshot.gpu;
    if (patch.frameMs !== undefined) {
      g.frameMs = Number(Math.max(0, numOr(patch.frameMs, 0)).toFixed(4));
      gpuTimer.recordCpuEstimateMs(g.frameMs);
    }
    if (patch.source !== undefined) g.source = String(patch.source);
    if (patch.batches !== undefined) g.batches = Math.max(0, Math.trunc(numOr(patch.batches, 0)));
    if (patch.setPassCalls !== undefined) g.setPassCalls = Math.max(0, Math.trunc(numOr(patch.setPassCalls, 0)));
    if (patch.vertices !== undefined) g.vertices = Math.max(0, Math.trunc(numOr(patch.vertices, 0)));
    if (patch.vramEstMb !== undefined) g.vramEstMb = Number(Math.max(0, numOr(patch.vramEstMb, 0)).toFixed(2));
    if (patch.shadowMapSize !== undefined) g.shadowMapSize = Math.max(0, Math.trunc(numOr(patch.shadowMapSize, 0)));
    if (patch.activeParticles !== undefined) snapshot.activeParticles = Math.max(0, Math.trunc(numOr(patch.activeParticles, 0)));
  }

  function recordFrame(frameMs) {
    if (disposed) return;
    frameTiming.recordFrameMs(frameMs);
    if (boundRenderer) {
      renderStats.readFromThreeRenderer(boundRenderer);
      memoryTracker.readFromThreeRenderer(boundRenderer);
    }
    if (hud.mounted && hud.visible) {
      refreshSnapshotInPlace();
      hud.update(snapshot);
    }
  }

  function recordRenderStats(patch) {
    if (disposed) return;
    renderStats.update(patch);
  }

  function recordPassTextureUnits(passPatch = {}) {
    if (disposed || !passPatch || typeof passPatch !== 'object') return;
    renderStats.update({ passTextureUnits: passPatch });
  }

  function recordMemory(patch) {
    if (disposed) return;
    memoryTracker.update(patch);
  }

  function markSoakBaseline() {
    if (boundRenderer) memoryTracker.readFromThreeRenderer(boundRenderer);
    return memoryTracker.markSoakBaseline();
  }

  function recordStreaming(patch = {}) {
    if (disposed || !patch) return;
    if (patch.mainThreadUploadMs !== undefined) snapshot.streaming.mainThreadUploadMs = Number(Math.max(0, numOr(patch.mainThreadUploadMs, 0)).toFixed(4));
    if (patch.queuedJobs !== undefined) snapshot.streaming.queuedJobs = Math.max(0, Math.trunc(numOr(patch.queuedJobs, 0)));
    if (patch.canceledJobs !== undefined) snapshot.streaming.canceledJobs = Math.max(0, Math.trunc(numOr(patch.canceledJobs, 0)));
    if (patch.workerMode !== undefined) snapshot.streaming.workerMode = String(patch.workerMode);
    if (patch.activeChunks !== undefined) snapshot.streaming.activeChunks = Math.max(0, Math.trunc(numOr(patch.activeChunks, 0)));
    if (patch.originShiftCount !== undefined) snapshot.originShiftCount = Math.max(0, Math.trunc(numOr(patch.originShiftCount, 0)));
  }

  function recordOriginShift(countDelta = 1) {
    if (disposed) return;
    snapshot.originShiftCount += Math.max(0, Math.trunc(numOr(countDelta, 1)));
  }

  function recordAi(patch = {}) {
    if (disposed || !patch) return;
    if (patch.activeCount !== undefined) snapshot.ai.activeCount = Math.max(0, Math.trunc(numOr(patch.activeCount, 0)));
    if (patch.lodBuckets && typeof patch.lodBuckets === 'object') {
      if (patch.lodBuckets.near !== undefined) snapshot.ai.lodBuckets.near = Math.max(0, Math.trunc(numOr(patch.lodBuckets.near, 0)));
      if (patch.lodBuckets.mid !== undefined) snapshot.ai.lodBuckets.mid = Math.max(0, Math.trunc(numOr(patch.lodBuckets.mid, 0)));
      if (patch.lodBuckets.far !== undefined) snapshot.ai.lodBuckets.far = Math.max(0, Math.trunc(numOr(patch.lodBuckets.far, 0)));
    }
    if (patch.activeTokenHolders !== undefined) snapshot.ai.activeTokenHolders = Math.max(0, Math.trunc(numOr(patch.activeTokenHolders, 0)));
    if (patch.maxTokens !== undefined) snapshot.ai.maxTokens = Math.max(0, Math.trunc(numOr(patch.maxTokens, 0)));
    if (patch.stuckRecoveries !== undefined) snapshot.ai.stuckRecoveries = Math.max(0, Math.trunc(numOr(patch.stuckRecoveries, 0)));
    if (patch.flowFieldRebuildMs !== undefined) snapshot.ai.flowFieldRebuildMs = Number(Math.max(0, numOr(patch.flowFieldRebuildMs, 0)).toFixed(4));
  }

  function recordDomains(patch = {}) {
    if (disposed || !patch) return;
    if (patch.physicsMs !== undefined) snapshot.domains.physicsMs = Number(Math.max(0, numOr(patch.physicsMs, 0)).toFixed(4));
    if (patch.aiMs !== undefined) snapshot.domains.aiMs = Number(Math.max(0, numOr(patch.aiMs, 0)).toFixed(4));
    if (patch.renderMs !== undefined) snapshot.domains.renderMs = Number(Math.max(0, numOr(patch.renderMs, 0)).toFixed(4));
    if (patch.audioMs !== undefined) snapshot.domains.audioMs = Number(Math.max(0, numOr(patch.audioMs, 0)).toFixed(4));
    if (patch.streamingMs !== undefined) snapshot.domains.streamingMs = Number(Math.max(0, numOr(patch.streamingMs, 0)).toFixed(4));
    if (patch.workerQueueDepth !== undefined) snapshot.domains.workerQueueDepth = Math.max(0, Math.trunc(numOr(patch.workerQueueDepth, 0)));
  }

  function recordStability(patch = {}) {
    if (disposed || !patch) return;
    if (patch.contextLostCount !== undefined) snapshot.contextLostCount = Math.max(0, Math.trunc(numOr(patch.contextLostCount, 0)));
    if (patch.contextRestoredCount !== undefined) snapshot.contextRestoredCount = Math.max(0, Math.trunc(numOr(patch.contextRestoredCount, 0)));
    if (patch.runtimeDomAllocations !== undefined) snapshot.runtimeDomAllocations = Math.max(0, Math.trunc(numOr(patch.runtimeDomAllocations, 0)));
    if (patch.warningCount !== undefined) snapshot.warningCount = Math.max(0, Math.trunc(numOr(patch.warningCount, 0)));
    if (patch.errorCount !== undefined) snapshot.errorCount = Math.max(0, Math.trunc(numOr(patch.errorCount, 0)));
  }

  function recordPostProcess(patch = {}) {
    if (disposed || !patch || typeof patch !== 'object') return;
    const pp = snapshot.postProcess;
    if (patch.bloomLevels !== undefined) pp.bloomLevels = Math.max(0, Math.trunc(numOr(patch.bloomLevels, 0)));
    if (patch.bloomMs !== undefined) pp.bloomMs = Number(Math.max(0, numOr(patch.bloomMs, 0)).toFixed(4));
    if (patch.gtaoActive !== undefined) pp.gtaoActive = Boolean(patch.gtaoActive);
    if (patch.gtaoMs !== undefined) pp.gtaoMs = Number(Math.max(0, numOr(patch.gtaoMs, 0)).toFixed(4));
    if (patch.dofEnabled !== undefined) pp.dofEnabled = Boolean(patch.dofEnabled);
    if (patch.ssprMode !== undefined) pp.ssprMode = String(patch.ssprMode);
    if (patch.ssprMs !== undefined) pp.ssprMs = Number(Math.max(0, numOr(patch.ssprMs, 0)).toFixed(4));
    if (patch.rtRebuildCount !== undefined) pp.rtRebuildCount = Math.max(0, Math.trunc(numOr(patch.rtRebuildCount, 0)));
    if (patch.drsUvClampActive !== undefined) pp.drsUvClampActive = Boolean(patch.drsUvClampActive);
  }

  function recordSdfText(patch = {}) {
    if (disposed || !patch || typeof patch !== 'object') return;
    const st = snapshot.sdfText;
    if (patch.atlasBytes !== undefined) st.atlasBytes = Math.max(0, Math.trunc(numOr(patch.atlasBytes, 0)));
    if (patch.atlasOccupancy !== undefined) st.atlasOccupancy = Number(Math.max(0, Math.min(1, numOr(patch.atlasOccupancy, 0))).toFixed(4));
    if (patch.activeGlyphCount !== undefined) st.activeGlyphCount = Math.max(0, Math.trunc(numOr(patch.activeGlyphCount, 0)));
    if (patch.lruEvictions !== undefined) st.lruEvictions = Math.max(0, Math.trunc(numOr(patch.lruEvictions, 0)));
    if (patch.drawCalls !== undefined) st.drawCalls = Math.max(0, Math.trunc(numOr(patch.drawCalls, 0)));
    if (patch.backpressureSkips !== undefined) st.backpressureSkips = Math.max(0, Math.trunc(numOr(patch.backpressureSkips, 0)));
  }

  function recordExtension(key, value) {
    if (disposed || !key) return;
    snapshot.extensions[String(key)] = value;
  }

  /**
   * 实读绑定 Canvas 的 getBoundingClientRect() 与 window 宽高（严禁凭公式臆测）。
   */
  function sampleRealViewportInPlace() {
    const vp = snapshot.viewport;
    const winW = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 0;
    const winH = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 0;
    const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1;

    if (boundCanvas && typeof boundCanvas.getBoundingClientRect === 'function') {
      const rect = boundCanvas.getBoundingClientRect();
      const cssW = Math.max(0, Math.round(numOr(rect?.width, 0)));
      const cssH = Math.max(0, Math.round(numOr(rect?.height, 0)));
      const canvasW = Math.max(0, Math.trunc(numOr(boundCanvas.width, cssW * dpr)));
      const canvasH = Math.max(0, Math.trunc(numOr(boundCanvas.height, cssH * dpr)));
      const denom = winW > 0 && winH > 0 ? winW * winH : cssW * cssH;
      const ratio = denom > 0 ? (cssW * cssH) / denom : 0;
      const expectedW = Math.round(cssW * dpr);
      const expectedH = Math.round(cssH * dpr);

      vp.cssW = cssW;
      vp.cssH = cssH;
      vp.canvasW = canvasW;
      vp.canvasH = canvasH;
      vp.dpr = Number(dpr.toFixed(3));
      vp.domCanvasRatio = Number(Math.min(1, ratio).toFixed(4));
      vp.pixelMatch1to1 = cssW > 0 && Math.abs(canvasW - expectedW) <= 2 && Math.abs(canvasH - expectedH) <= 2;
      return;
    }

    vp.cssW = winW;
    vp.cssH = winH;
    vp.canvasW = Math.round(winW * dpr);
    vp.canvasH = Math.round(winH * dpr);
    vp.dpr = Number(dpr.toFixed(3));
    vp.domCanvasRatio = winW > 0 && winH > 0 ? 1 : 0;
    vp.pixelMatch1to1 = winW > 0 && winH > 0;
  }

  function refreshSnapshotInPlace() {
    snapshot.fps = frameTiming.writeStatsInto(snapshot.frameTimeMs);
    renderStats.writeInto(snapshot);
    memoryTracker.writeInto(snapshot);
    sampleRealViewportInPlace();
    const polledGpuMs = gpuTimer.pollCompletedMs();
    snapshot.gpu.source = gpuTimer.source;
    if (gpuTimer.source === GPU_TIME_SOURCES.TIMER_QUERY && polledGpuMs > 0) snapshot.gpu.frameMs = polledGpuMs;
    else if (snapshot.gpu.frameMs <= 0) snapshot.gpu.frameMs = snapshot.domains.renderMs || snapshot.frameTimeMs.avg;
    if (snapshot.gpu.batches <= 0) snapshot.gpu.batches = snapshot.drawCalls;
    if (snapshot.gpu.vertices <= 0) snapshot.gpu.vertices = snapshot.triangles * 3;
    if (snapshot.cpu.mainMs <= 0) snapshot.cpu.mainMs = snapshot.frameTimeMs.avg;
    const perfMem = typeof performance !== 'undefined' ? performance.memory : null;
    if (perfMem && Number.isFinite(perfMem.usedJSHeapSize)) {
      snapshot.jsHeapMb = Number((perfMem.usedJSHeapSize / 1048576).toFixed(2));
    }
    snapshot.runtimeDomAllocations = Math.max(snapshot.runtimeDomAllocations, hud.runtimeDomAllocations);
    return snapshot;
  }

  /**
   * 零 GC 获取常驻快照对象引用（多次调用严格返回同一对象引用，0 堆分配）。
   */
  function getSnapshot() {
    return refreshSnapshotInPlace();
  }

  function attachToWindow(target = typeof window !== 'undefined' ? window : globalThis) {
    if (!target || typeof target !== 'object') return false;
    windowTarget = target;
    installedHandle = Object.freeze({
      schemaVersion: FT_PROFILER_SCHEMA_VERSION,
      getSnapshot,
      markSoakBaseline,
      setHudVisible: (v) => hud.setVisible(v),
    });
    try {
      Object.defineProperty(target, '__ftProfiler', {
        value: installedHandle,
        writable: false,
        configurable: true,
        enumerable: true,
      });
    } catch {
      target.__ftProfiler = installedHandle;
    }
    return true;
  }

  function detachFromWindow() {
    if (windowTarget && windowTarget.__ftProfiler === installedHandle) {
      try {
        delete windowTarget.__ftProfiler;
      } catch {
        windowTarget.__ftProfiler = undefined;
      }
    }
    windowTarget = null;
    installedHandle = null;
  }

  function reset() {
    frameTiming.reset(); renderStats.reset(); memoryTracker.reset(); gpuTimer.reset();
    snapshot.originShiftCount = 0; snapshot.contextLostCount = 0; snapshot.contextRestoredCount = 0;
    snapshot.warningCount = 0; snapshot.errorCount = 0;
    Object.assign(snapshot.postProcess, {
      bloomLevels: 0, bloomMs: 0, gtaoActive: false, gtaoMs: 0, dofEnabled: false,
      ssprMode: 'webgl2_ibl_fallback', ssprMs: 0, rtRebuildCount: 0, drsUvClampActive: true,
    });
    Object.assign(snapshot.sdfText, {
      atlasBytes: 0, atlasOccupancy: 0, activeGlyphCount: 0, lruEvictions: 0, drawCalls: 0, backpressureSkips: 0,
    });
    Object.assign(snapshot.cpu, { mainMs: 0, simMs: 0, physicsMs: 0, aiMs: 0, renderSubmitMs: 0, audioMs: 0 });
    Object.assign(snapshot.gpu, { frameMs: 0, batches: 0, setPassCalls: 0, vertices: 0, vramEstMb: 0, shadowMapSize: 0 });
    snapshot.jsHeapMb = 0; snapshot.activeParticles = 0;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    gpuTimer.dispose();
    hud.unmount();
    detachFromWindow();
    boundCanvas = null;
    boundRenderer = null;
  }

  if (attachWindow) {
    attachToWindow();
  }

  function recordAnimStats({ gpuVatInstances, cpuSkinnedCount, rigidProceduralCount, animMs, cpuFallbackWarning } = {}) {
    if (gpuVatInstances !== undefined) snapshot.anim.gpuVatInstances = Math.max(0, Math.trunc(numOr(gpuVatInstances, 0)));
    if (cpuSkinnedCount !== undefined) snapshot.anim.cpuSkinnedCount = Math.max(0, Math.trunc(numOr(cpuSkinnedCount, 0)));
    if (rigidProceduralCount !== undefined) snapshot.anim.rigidProceduralCount = Math.max(0, Math.trunc(numOr(rigidProceduralCount, 0)));
    if (animMs !== undefined) snapshot.anim.animMs = Math.max(0, numOr(animMs, 0));
    snapshot.anim.cpuFallbackWarning = cpuFallbackWarning !== undefined
      ? Boolean(cpuFallbackWarning)
      : (snapshot.anim.cpuSkinnedCount > 0 && snapshot.anim.gpuVatInstances === 0);
  }
  function recordPhysicsStats({ cpuQueryMs, gpuParticleCount } = {}) {
    if (cpuQueryMs !== undefined) snapshot.physics.cpuQueryMs = Math.max(0, numOr(cpuQueryMs, 0));
    if (gpuParticleCount !== undefined) snapshot.physics.gpuParticleCount = Math.max(0, Math.trunc(numOr(gpuParticleCount, 0)));
  }

  return {
    schemaVersion: FT_PROFILER_SCHEMA_VERSION, hud, gpuTimer,
    bindCanvas, bindRenderer, recordFrame, recordRenderStats, recordPassTextureUnits,
    recordMemory, markSoakBaseline, recordStreaming, recordOriginShift, recordAi,
    recordDomains, recordCpuBreakdown, recordGpuStats, recordStability,
    recordPostProcess, recordSdfText, recordAnimStats, recordPhysicsStats, recordExtension,
    getSnapshot, attachToWindow, detachFromWindow, reset, dispose,
  };
}
