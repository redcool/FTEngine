// FtGraphicsContext.js — FTGraphics 跨 WebGL2/WebGPU 薄 RHI 统一主门面（FTEngine v0.4.0.0 · 决策 #66 Phase G-A · <=450L）。
// 工程铁律（圆桌 M-20261214-GRAPHICS-JOBS 条款 #2/#3）：
//   1. 严格拆分 renderBackend（外部传 Three.js WebGLRenderer 时诚实报 'webgl2'）与 computeBackend（'webgpu'|'webgl2_rtt'|'worker_fallback'|'cpu_fallback'）；
//   2. 同时提供异步 createFTGraphics(...) 与同步 createFTGraphicsSync(...)（首帧/175 条双游同步单测即刻可用）；
//   3. 唯一托管 webglcontextlost/restored 与 WebGPU device.lost 幂等单次广播（0->1，dispose() 严格解绑）；
//   4. 内生采集 sceneDrawCalls / totalDrawCalls / sceneTriangles 直写 FtProfiler；严格 0 导入任何上层渲染子域。

import { ENGINE_EVENTS } from '../../core/EngineEventBus.js';
import {
  GRAPHICS_BACKENDS,
  attachContextLossHandlers,
  probeGraphicsCapabilities,
} from '../device/GraphicsCapabilityProbe.js';
import { createGraphicsTargetsAndPass } from './FtGraphicsTargetsAndPass.js';
import { FT_GRAPHICS_MAX_TEXTURE_UNITS, createGraphicsResources } from './FtGraphicsResources.js';
import { COMPUTE_BACKENDS, createGraphicsComputeAndBatch } from './FtGraphicsComputeAndBatch.js';

export const FT_GRAPHICS_VERSION = '0.39.0.0';
export { FT_GRAPHICS_MAX_TEXTURE_UNITS, COMPUTE_BACKENDS };

function detectHonestRenderBackend({ renderer, canvas, preferredBackend, probeResult }) {
  // 只要外部传入 Three.js WebGLRenderer（含 isWebGLRenderer 或 getContext），绝不伪报 'webgpu'
  if (renderer) {
    if (renderer.isWebGPURenderer === true) return GRAPHICS_BACKENDS.WEBGPU;
    if (renderer.isWebGLRenderer === true || typeof renderer.getContext === 'function' || typeof renderer.setRenderTarget === 'function') {
      return GRAPHICS_BACKENDS.WEBGL2;
    }
  }
  if (preferredBackend === GRAPHICS_BACKENDS.WEBGL2) return GRAPHICS_BACKENDS.WEBGL2;
  if (probeResult?.backend === GRAPHICS_BACKENDS.WEBGPU) return GRAPHICS_BACKENDS.WEBGPU;
  if (probeResult?.backend === GRAPHICS_BACKENDS.WEBGL2 || canvas) return GRAPHICS_BACKENDS.WEBGL2;
  return 'headless';
}

function buildFTGraphicsInstance({
  THREE = null,
  renderer = null,
  canvas = null,
  gl = null,
  gpuDevice = null,
  preferredBackend = 'auto',
  eventBus = null,
  profiler = null,
  deviceProfile = null,
  capabilities = null,
  probeResult = null,
  maxWidth = 1280,
  maxHeight = 800,
  hasWebgl2Rtt = false,
  workerDispatcher = null,
} = {}) {
  const targetCanvas = canvas || renderer?.domElement || null;
  const targetGl = gl || (renderer && typeof renderer.getContext === 'function' ? renderer.getContext() : null);
  const renderBackend = detectHonestRenderBackend({ renderer, canvas: targetCanvas, preferredBackend, probeResult });

  const targetsAndPass = createGraphicsTargetsAndPass({
    THREE,
    renderer,
    renderBackend,
    maxWidth,
    maxHeight,
  });
  const resources = createGraphicsResources({
    THREE,
    gl: targetGl,
    renderBackend,
    capabilities: capabilities || probeResult?.limits || targetGl || gpuDevice || null,
    deviceProfile,
  });
  const computeAndBatch = createGraphicsComputeAndBatch({
    THREE,
    renderBackend,
    gpuDevice,
    hasWebgl2Rtt,
    workerDispatcher,
  });

  const externalRebuildHooks = new Map();
  let contextLostCount = 0;
  let contextRestoredCount = 0;
  let isContextLost = false;
  let disposed = false;

  // 预分配每帧渲染统计槽（严守热路径 0 GC）
  const frameStats = {
    sceneDrawCalls: 0,
    postDrawCalls: 0,
    totalDrawCalls: 0,
    sceneTriangles: 0,
    totalTriangles: 0,
  };

  function handleRebuildResources(payload) {
    if (disposed) return { geometriesDelta: 0, texturesDelta: 0 };
    const rtRep = targetsAndPass.restoreAllInPlace();
    const resRep = resources.restoreAllInPlace();
    let geoDelta = rtRep.geometriesDelta + resRep.geometriesDelta;
    let texDelta = rtRep.texturesDelta + resRep.texturesDelta;
    for (const fn of externalRebuildHooks.values()) {
      try {
        const r = fn(payload);
        if (r && typeof r === 'object') {
          geoDelta += Number(r.geometriesDelta) || 0;
          texDelta += Number(r.texturesDelta) || 0;
        }
      } catch (err) { void err; }
    }
    return { geometriesDelta: geoDelta, texturesDelta: texDelta };
  }

  // 唯一托管 webglcontextlost / webglcontextrestored（幂等 0->1，dispose() 严格解绑）
  const contextLossCtrl = attachContextLossHandlers({
    canvas: targetCanvas,
    gl: targetGl,
    eventBus,
    profiler,
    onContextLost() {
      isContextLost = true;
      contextLostCount += 1;
    },
    onRebuildResources(payload) {
      isContextLost = false;
      contextRestoredCount += 1;
      return handleRebuildResources(payload);
    },
  });

  // WebGPU device.lost 同步幂等纳管（仅当持有真实 GPUDevice.lost Promise 时监听）
  if (gpuDevice && gpuDevice.lost && typeof gpuDevice.lost.then === 'function') {
    gpuDevice.lost.then((info) => {
      if (disposed || isContextLost) return;
      isContextLost = true;
      contextLostCount += 1;
      computeAndBatch.setGpuDevice(null);
      if (profiler && typeof profiler.recordStability === 'function') {
        profiler.recordStability({ contextLostCount, contextRestoredCount });
      }
      if (eventBus && typeof eventBus.emit === 'function') {
        eventBus.emit(ENGINE_EVENTS.GRAPHICS_CONTEXT_LOST, {
          contextLostCount,
          paused: true,
          reason: info?.reason || 'webgpu_device_lost',
        });
      }
    }).catch(() => {});
  }

  function registerRebuildHook(id, fn) {
    if (typeof fn !== 'function') return () => {};
    const key = String(id || `hook_${externalRebuildHooks.size + 1}`);
    externalRebuildHooks.set(key, fn);
    return () => externalRebuildHooks.delete(key);
  }

  function beginFrame() {
    frameStats.sceneDrawCalls = 0;
    frameStats.postDrawCalls = 0;
    frameStats.totalDrawCalls = 0;
    frameStats.sceneTriangles = 0;
    frameStats.totalTriangles = 0;
  }

  /**
   * 采集并累加渲染阶段 DrawCall / Triangles（直接对接 Three.js renderer.info.render 或批量提交计数），零 GC 直写 FtProfiler。
   */
  function recordRenderPassStats({ phase = 'scene', drawCalls = 0, triangles = 0, rendererObj = renderer } = {}) {
    let calls = Math.max(0, Math.trunc(Number(drawCalls) || 0));
    let tris = Math.max(0, Math.trunc(Number(triangles) || 0));
    if (calls === 0 && rendererObj?.info?.render) {
      calls = Math.max(0, Math.trunc(Number(rendererObj.info.render.calls) || 0));
      tris = Math.max(0, Math.trunc(Number(rendererObj.info.render.triangles) || 0));
    }
    if (phase === 'scene') {
      frameStats.sceneDrawCalls += calls;
      frameStats.sceneTriangles += tris;
    } else {
      frameStats.postDrawCalls += calls;
    }
    frameStats.totalDrawCalls = frameStats.sceneDrawCalls + frameStats.postDrawCalls;
    frameStats.totalTriangles += tris;
    return frameStats;
  }

  function endFrame() {
    if (profiler && typeof profiler.recordRenderStats === 'function') {
      profiler.recordRenderStats({
        backend: renderBackend,
        drawCalls: frameStats.totalDrawCalls,
        triangles: frameStats.totalTriangles,
      });
    }
    if (profiler && typeof profiler.recordExtension === 'function') {
      profiler.recordExtension('sceneDrawCalls', frameStats.sceneDrawCalls);
      profiler.recordExtension('totalDrawCalls', frameStats.totalDrawCalls);
      profiler.recordExtension('sceneTriangles', frameStats.sceneTriangles);
      profiler.recordExtension('computeBackend', computeAndBatch.computeBackend);
    }
    return frameStats;
  }

  function getTotalVramBytes() {
    return (
      targetsAndPass.getTotalVramBytes() +
      resources.getVramLedger().totalVramBytes +
      computeAndBatch.getStats().batchVramBytes
    );
  }

  function getDiagnostics() {
    const resLedger = resources.getVramLedger();
    const rtStats = targetsAndPass.getStats();
    const cmpStats = computeAndBatch.getStats();
    return {
      version: FT_GRAPHICS_VERSION,
      renderBackend,
      computeBackend: computeAndBatch.computeBackend,
      isContextLost,
      contextLostCount,
      contextRestoredCount,
      frameStats: { ...frameStats },
      renderTargets: rtStats,
      resources: resLedger,
      computeAndBatch: cmpStats,
      totalVramBytes: getTotalVramBytes(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    externalRebuildHooks.clear();
    contextLossCtrl.dispose();
    targetsAndPass.dispose();
    resources.dispose();
    computeAndBatch.dispose();
  }

  return {
    version: FT_GRAPHICS_VERSION,
    get renderBackend() { return renderBackend; },
    get computeBackend() { return computeAndBatch.computeBackend; },
    get isContextLost() { return isContextLost; },
    get capabilities() { return resources.capabilities; },
    get probeResult() { return probeResult; },
    // Targets & Pass（免疫 r170 shadowMap / DPR 错乘 + DRS 奇数视口 + Pass 1 NoToneMapping）
    createRenderTarget: targetsAndPass.createRenderTarget,
    disposeRenderTarget: targetsAndPass.disposeRenderTarget,
    setLogicalViewport: targetsAndPass.setLogicalViewport,
    computeTargetSubrectInto: targetsAndPass.computeTargetSubrectInto,
    bindRenderTarget: targetsAndPass.bindRenderTarget,
    // Resources & Blending & Shader（vkFormat 守门 + unpackAlignment=1 + 0-VRAM 休眠 + 显存总账）
    createTexture2D: resources.createTexture2D,
    createTexture2DArray: resources.createTexture2DArray,
    createTexture3D: resources.createTexture3D,
    resolveBlending: resources.resolveBlending,
    createShaderMaterial: resources.createShaderMaterial,
    suspendResource: resources.suspendResource,
    resumeResource: resources.resumeResource,
    disposeResource: resources.disposeResource,
    recordPassTextureBudget: resources.recordPassTextureBudget,
    getVramLedger: resources.getVramLedger,
    // Compute & Batching（WebGPU 原生单 Pass 合批 + WebGL2 RTT / Worker / CPU 诚实降级 + Instanced/Indirect）
    setGpuDevice: computeAndBatch.setGpuDevice,
    beginComputeBatch: computeAndBatch.beginComputeBatch,
    endComputeBatch: computeAndBatch.endComputeBatch,
    dispatchCompute: computeAndBatch.dispatchCompute,
    prewarmComputePipelinesAsync: computeAndBatch.prewarmComputePipelinesAsync,
    getCachedComputePipeline: computeAndBatch.getCachedComputePipeline,
    createGeometryBatch: computeAndBatch.createGeometryBatch,
    submitBatch: computeAndBatch.submitBatch,
    disposeBatch: computeAndBatch.disposeBatch,
    // 生命周期与内生 Profiler 统计
    registerRebuildHook,
    getContextDiagnostics: contextLossCtrl.getDiagnostics,
    simulateContextLost: contextLossCtrl.handleLost,
    simulateContextRestored: contextLossCtrl.handleRestored,
    simulateContextLossAndRestore: contextLossCtrl.simulateContextLossAndRestore,
    beginFrame,
    recordRenderPassStats,
    endFrame,
    getTotalVramBytes,
    getDiagnostics,
    dispose,
  };
}

/**
 * 同步创建 FTGraphics（供双游同步首帧与全部同步单测零等待即刻可用）。
 */
export function createFTGraphicsSync(options = {}) {
  return buildFTGraphicsInstance(options);
}

/**
 * 异步创建 FTGraphics（执行完整三级能力探测并在允许时请求原生 WebGPU GPUDevice 供 Compute 使用；
 * 外部传入 Three.js WebGLRenderer 时 renderBackend 仍诚实报 'webgl2'）。
 */
export async function createFTGraphics(options = {}) {
  const probeResult = await probeGraphicsCapabilities({
    navigatorObj: options.navigatorObj,
    documentObj: options.documentObj,
    locationSearch: options.locationSearch,
    preferredBackend: options.preferredBackend === 'auto' ? null : options.preferredBackend,
    disableWebGpu: Boolean(options.disableWebGpu),
    webgl2ProbeFn: options.webgl2ProbeFn,
  });

  let gpuDevice = options.gpuDevice || null;
  const nav = options.navigatorObj ?? (typeof navigator !== 'undefined' ? navigator : null);
  if (
    !gpuDevice &&
    !options.disableWebGpu &&
    probeResult.backend === GRAPHICS_BACKENDS.WEBGPU &&
    nav?.gpu &&
    typeof nav.gpu.requestAdapter === 'function'
  ) {
    try {
      const adapter = await nav.gpu.requestAdapter();
      if (adapter && typeof adapter.requestDevice === 'function') {
        gpuDevice = await adapter.requestDevice();
      }
    } catch {
      gpuDevice = null;
    }
  }

  return buildFTGraphicsInstance({
    ...options,
    gpuDevice,
    probeResult,
  });
}
