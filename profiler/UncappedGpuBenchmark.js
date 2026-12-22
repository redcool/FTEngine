// UncappedGpuBenchmark.js — L1 诚实真上屏 FPS（rAF + 解锁 VSync）与纯 GPU 硅片计时压测工具（FTEngine v0.7.5.0 · <=310L）。
// 严格区分两项指标，杜绝 MessageChannel 刷 Backbuffer 制造假 10k+ FPS 误导：
//   1. runPresentedRafBenchmarkAsync：始终走真实 requestAnimationFrame（确保每帧真走浏览器合成器/SwapChain Present），
//      配合 --disable-frame-rate-limit --disable-gpu-vsync 测出对标 Unity 600+ FPS 的「真实上屏 FPS」+ 独立「纯 GPU 硅片耗时 ms」；
//   2. runUncappedGpuBenchmarkAsync：基于 WebGL2 fenceSync 背压 + EXT_disjoint_timer_query_webgl2 的纯 GPU 硅片 1080p/2K/4K 像素填充率压测；
//   3. createUncappedFrameScheduler：保留主循环调度接口（支持 t.MaxFPS 控制与合成压力测试）。

import { sanitizeFinite } from '../core/NumericGuards.js';
import { createGpuTimerQueryRing, GPU_TIME_SOURCES } from './GpuTimerQueryRing.js';
export { createOneSecondFpsMeter } from './OneSecondFpsMeter.js';

export const CHROMIUM_UNCAPPED_BENCH_FLAGS = Object.freeze([
  '--disable-frame-rate-limit',
  '--disable-gpu-vsync',
]);

const nowMs = () => (typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now());

export function readGpuRendererName(renderer) {
  const gl = typeof renderer?.getContext === 'function' ? renderer.getContext() : null;
  if (!gl || typeof gl.getExtension !== 'function' || typeof gl.getParameter !== 'function') return 'unknown';
  try {
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg && dbg.UNMASKED_RENDERER_WEBGL !== undefined) return String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || 'unknown');
    return String(gl.getParameter(gl.RENDERER) || 'unknown');
  } catch (err) {
    return err ? 'unavailable' : 'unknown';
  }
}

function summarizeSamples(samples) {
  if (!samples.length) return { avg: 0, p50: 0, p95: 0, p99: 0, min: 0, max: 0 };
  const s = Array.from(samples).sort((a, b) => a - b);
  let sum = 0;
  for (let i = 0; i < s.length; i += 1) sum += s[i];
  const n = s.length;
  return {
    avg: Number((sum / n).toFixed(3)),
    p50: Number(s[Math.floor(n * 0.5)].toFixed(3)),
    p95: Number(s[Math.min(n - 1, Math.floor(n * 0.95))].toFixed(3)),
    p99: Number(s[Math.min(n - 1, Math.floor(n * 0.99))].toFixed(3)),
    min: Number(s[0].toFixed(3)),
    max: Number(s[n - 1].toFixed(3)),
  };
}

export function detectLikelyVsyncCap(presentedFps, hardwareGpuAvgMs = 0) {
  const fps = Number(presentedFps) || 0;
  if (fps <= 0) return false;
  const commonRates = [60, 75, 120, 144, 165, 240];
  const nearRefresh = commonRates.some((hz) => Math.abs(fps - hz) <= 3.0);
  if (!nearRefresh) return false;
  return hardwareGpuAvgMs <= 0 || hardwareGpuAvgMs < (1000 / fps) * 0.5;
}

/** 创建可热切 VSync / Uncapped 自由跑帧的统一主循环调度器（t.MaxFPS 0 立即放开锁，4 轮 +0/+0）。 */
export function createUncappedFrameScheduler({ onFrame = null, initialUncapped = false, maxFps = 0 } = {}) {
  let uncapped = Boolean(initialUncapped);
  let targetMaxFps = Math.max(0, Math.trunc(sanitizeFinite(maxFps, 0)));
  let running = false, rafId = 0, timerId = 0, channel = null, lastTs = 0, frameCount = 0, smoothFrameMs = 16.6667, disposed = false;
  const hasRaf = typeof globalThis.requestAnimationFrame === 'function';
  const hasCancelRaf = typeof globalThis.cancelAnimationFrame === 'function';

  function ensureChannel() {
    if (channel || typeof globalThis.MessageChannel !== 'function') return channel;
    channel = new globalThis.MessageChannel();
    channel.port1.onmessage = () => { if (running && !disposed) step(nowMs()); };
    return channel;
  }
  function scheduleNext() {
    if (!running || disposed) return;
    if (uncapped && targetMaxFps === 0) {
      const ch = ensureChannel();
      if (ch) ch.port2.postMessage(null);
      else timerId = globalThis.setTimeout(() => { timerId = 0; if (running && !disposed) step(nowMs()); }, 0);
      return;
    }
    if (hasRaf) {
      rafId = globalThis.requestAnimationFrame((ts) => { rafId = 0; if (running && !disposed) step(ts); });
    } else {
      const delay = targetMaxFps > 0 ? Math.max(1, Math.floor(1000 / targetMaxFps)) : 16;
      timerId = globalThis.setTimeout(() => { timerId = 0; if (running && !disposed) step(nowMs()); }, delay);
    }
  }
  function step(ts) {
    if (!running || disposed) return;
    const now = sanitizeFinite(ts, nowMs());
    const rawDtMs = lastTs > 0 ? Math.max(0.02, now - lastTs) : 16.6667;
    if (!uncapped && targetMaxFps > 0 && rawDtMs < (1000 / targetMaxFps) * 0.92) { scheduleNext(); return; }
    lastTs = now;
    frameCount += 1;
    smoothFrameMs = frameCount === 1 ? rawDtMs : smoothFrameMs * 0.85 + rawDtMs * 0.15;
    if (typeof onFrame === 'function') onFrame(Math.min(0.05, rawDtMs * 0.001), rawDtMs, now);
    scheduleNext();
  }
  function start() { if (disposed || running) return false; running = true; lastTs = nowMs(); scheduleNext(); return true; }
  function stop() {
    running = false;
    if (rafId && hasCancelRaf) globalThis.cancelAnimationFrame(rafId);
    rafId = 0;
    if (timerId) globalThis.clearTimeout(timerId);
    timerId = 0;
  }
  function setUncapped(enabled) { uncapped = Boolean(enabled); if (uncapped) targetMaxFps = 0; return uncapped; }
  function setMaxFps(limit) { targetMaxFps = Math.max(0, Math.trunc(sanitizeFinite(limit, 0))); uncapped = targetMaxFps === 0; return { uncapped, maxFps: targetMaxFps }; }
  function dispose() {
    stop(); disposed = true;
    if (channel) { channel.port1.onmessage = null; channel.port1.close?.(); channel.port2.close?.(); channel = null; }
  }
  return {
    start, stop, setUncapped, setMaxFps, dispose,
    get running() { return running; }, get uncapped() { return uncapped; }, get maxFps() { return targetMaxFps; },
    get frameCount() { return frameCount; },
    get currentFps() { return Number((1000 / Math.max(0.02, smoothFrameMs)).toFixed(1)); },
    get smoothFrameMs() { return Number(smoothFrameMs.toFixed(4)); },
  };
}

function applyResolutionOverride(renderer, camera, resolutionOverride) {
  const prevDpr = typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : 1;
  const prevW = renderer.domElement?.width ? Math.round(renderer.domElement.width / Math.max(0.1, prevDpr)) : 1280;
  const prevH = renderer.domElement?.height ? Math.round(renderer.domElement.height / Math.max(0.1, prevDpr)) : 720;
  const prevAspect = camera.aspect;
  if (!resolutionOverride || typeof renderer.setSize !== 'function') {
    return { physW: renderer.domElement?.width || prevW, physH: renderer.domElement?.height || prevH, restore() {} };
  }
  const w = Math.max(64, Math.trunc(sanitizeFinite(resolutionOverride.width, 2560)));
  const h = Math.max(64, Math.trunc(sanitizeFinite(resolutionOverride.height, 1440)));
  const dpr = Math.max(0.5, sanitizeFinite(resolutionOverride.pixelRatio, 1));
  renderer.setPixelRatio?.(dpr);
  renderer.setSize(w, h, false);
  if (camera.isPerspectiveCamera || 'aspect' in camera) { camera.aspect = w / h; camera.updateProjectionMatrix?.(); }
  return {
    physW: Math.round(w * dpr), physH: Math.round(h * dpr),
    restore() {
      renderer.setPixelRatio?.(prevDpr);
      renderer.setSize(prevW, prevH, false);
      if (prevAspect !== undefined) { camera.aspect = prevAspect; camera.updateProjectionMatrix?.(); }
    },
  };
}

/**
 * 诚实真上屏 FPS 基准（始终走真实 requestAnimationFrame 确保每帧真走浏览器合成器 Present + 硬件 GPU 硅片计时）。
 * 在开启 --disable-frame-rate-limit --disable-gpu-vsync 时，结果直接对标 Unity Editor vSyncCount=0 实测帧率！
 */
export async function runPresentedRafBenchmarkAsync({
  renderer, scene, camera, durationMs = 1000, warmupFrames = 8, onBeforeFrame = null, resolutionOverride = null,
} = {}) {
  if (!renderer || !scene || !camera || typeof renderer.render !== 'function') {
    return { ok: false, reason: 'missing_renderer_or_scene', presentedFps: 0 };
  }
  const targetDuration = Math.max(150, Math.min(10000, sanitizeFinite(durationMs, 1000)));
  const warmCount = Math.max(0, Math.min(60, Math.trunc(sanitizeFinite(warmupFrames, 8))));
  const gl = typeof renderer.getContext === 'function' ? renderer.getContext() : null;
  const timerRing = createGpuTimerQueryRing({ gl, ringSize: 6 });
  const resGuard = applyResolutionOverride(renderer, camera, resolutionOverride);
  const nextRaf = () => new Promise((resolve) => {
    if (typeof globalThis.requestAnimationFrame === 'function') globalThis.requestAnimationFrame((ts) => resolve(ts));
    else globalThis.setTimeout(() => resolve(nowMs()), 1);
  });

  const frameDeltas = [];
  const gpuSamples = [];
  let wallMs = 0;

  try {
    for (let w = 0; w < warmCount; w += 1) {
      await nextRaf();
      onBeforeFrame?.(w, true);
      renderer.render(scene, camera);
    }
    let prevTs = await nextRaf();
    const tStart = prevTs;
    let f = 0;
    while (prevTs - tStart < targetDuration && f < 4000) {
      onBeforeFrame?.(f, false);
      timerRing.beginFrameQuery();
      renderer.render(scene, camera);
      timerRing.endFrameQuery();
      const prevCount = timerRing.getState().completedSamples;
      const gMs = timerRing.pollCompletedMs();
      if (timerRing.getState().completedSamples > prevCount && gMs > 0) gpuSamples.push(gMs);
      const nextTs = await nextRaf();
      frameDeltas.push(Math.max(0.05, nextTs - prevTs));
      prevTs = nextTs;
      f += 1;
    }
    wallMs = Math.max(1, prevTs - tStart);
  } finally {
    timerRing.dispose();
    resGuard.restore();
  }

  const pStat = summarizeSamples(frameDeltas);
  const gStat = summarizeSamples(gpuSamples);
  const presentedFps = Number((frameDeltas.length / (wallMs * 0.001)).toFixed(1));
  return {
    ok: true,
    syncMode: 'presented_raf',
    frames: frameDeltas.length,
    wallMs: Number(wallMs.toFixed(1)),
    presentedFps,
    presentedAvgMs: pStat.avg,
    presentedP95Ms: pStat.p95,
    presentedP99Ms: pStat.p99,
    hardwareGpuAvgMs: gStat.avg,
    hardwareGpuP95Ms: gStat.p95,
    gpuTimerSource: gpuSamples.length > 0 ? GPU_TIME_SOURCES.TIMER_QUERY : GPU_TIME_SOURCES.CPU_ESTIMATE,
    gpuTimerSamples: gpuSamples.length,
    isLikelyVsyncCapped: detectLikelyVsyncCap(presentedFps, gStat.avg),
    gpuRenderer: readGpuRendererName(renderer),
    resolution: { width: resGuard.physW, height: resGuard.physH },
    drawCalls: renderer.info?.render?.calls ?? 0,
    triangles: renderer.info?.render?.triangles ?? 0,
    programs: Array.isArray(renderer.info?.programs) ? renderer.info.programs.length : 0,
  };
}

/** 异步纯 GPU 硅片耗时压测（WebGL2 fenceSync 背压 + EXT_disjoint_timer_query_webgl2，严禁 readPixels；专测 1080p/2K/4K 硅片开销）。 */
export async function runUncappedGpuBenchmarkAsync({
  renderer, scene, camera, frames = 120, warmupFrames = 15, onBeforeFrame = null, resolutionOverride = null, maxInFlightFences = 2,
} = {}) {
  if (!renderer || !scene || !camera || typeof renderer.render !== 'function') {
    return { ok: false, reason: 'missing_renderer_or_scene', uncappedFps: 0 };
  }
  const totalFrames = Math.max(10, Math.min(2000, Math.trunc(sanitizeFinite(frames, 120))));
  const warmCount = Math.max(0, Math.min(120, Math.trunc(sanitizeFinite(warmupFrames, 15))));
  const gl = typeof renderer.getContext === 'function' ? renderer.getContext() : null;
  const timerRing = createGpuTimerQueryRing({ gl, ringSize: 6 });
  const canFence = Boolean(gl && typeof gl.fenceSync === 'function' && typeof gl.getSyncParameter === 'function' && gl.SYNC_GPU_COMMANDS_COMPLETE !== undefined);
  const resGuard = applyResolutionOverride(renderer, camera, resolutionOverride);
  const yieldTurn = () => new Promise((resolve) => {
    if (typeof globalThis.MessageChannel === 'function') {
      const ch = new globalThis.MessageChannel();
      ch.port1.onmessage = () => { ch.port1.close?.(); ch.port2.close?.(); resolve(); };
      ch.port2.postMessage(null);
    } else globalThis.setTimeout(resolve, 0);
  });

  const frameWallSamples = [], gpuTimerSamples = [], fences = [];
  let wallMs = 0;
  async function waitFenceBudget(limit) {
    if (!canFence) return;
    while (fences.length > limit) {
      const oldest = fences[0];
      if (gl.getSyncParameter(oldest, gl.SYNC_STATUS) === gl.SIGNALED) { gl.deleteSync(oldest); fences.shift(); }
      else { gl.flush?.(); await yieldTurn(); }
    }
  }
  try {
    for (let w = 0; w < warmCount; w += 1) {
      onBeforeFrame?.(w, true); renderer.render(scene, camera);
      if (canFence) { fences.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)); gl.flush?.(); await waitFenceBudget(maxInFlightFences); }
      else await yieldTurn();
    }
    await waitFenceBudget(0);
    const tWall0 = nowMs();
    let prevFrameTs = tWall0;
    for (let f = 0; f < totalFrames; f += 1) {
      onBeforeFrame?.(f, false);
      timerRing.beginFrameQuery(); renderer.render(scene, camera); timerRing.endFrameQuery();
      if (canFence) { fences.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)); gl.flush?.(); await waitFenceBudget(maxInFlightFences); }
      else await yieldTurn();
      const prevCount = timerRing.getState().completedSamples;
      const gMs = timerRing.pollCompletedMs();
      if (timerRing.getState().completedSamples > prevCount && gMs > 0) gpuTimerSamples.push(gMs);
      const tNow = nowMs();
      frameWallSamples.push(Math.max(0.01, tNow - prevFrameTs));
      prevFrameTs = tNow;
    }
    await waitFenceBudget(0);
    for (let p = 0; p < 8 && timerRing.getState().inFlightQueries > 0; p += 1) {
      await yieldTurn();
      const prevCount = timerRing.getState().completedSamples;
      const gMs = timerRing.pollCompletedMs();
      if (timerRing.getState().completedSamples > prevCount && gMs > 0) gpuTimerSamples.push(gMs);
    }
    wallMs = Math.max(0.01, nowMs() - tWall0);
  } finally {
    if (canFence) { for (const f of fences) gl.deleteSync(f); fences.length = 0; }
    timerRing.dispose(); resGuard.restore();
  }
  const wallStat = summarizeSamples(frameWallSamples);
  const gpuStat = summarizeSamples(gpuTimerSamples);
  const loopUncappedFps = Number((totalFrames / (wallMs * 0.001)).toFixed(1));
  const hardwareGpuFps = gpuStat.avg > 0.001 ? Number((1000 / gpuStat.avg).toFixed(1)) : 0;
  return {
    ok: true, frames: totalFrames, syncMode: canFence ? 'fence_sync_backpressure' : 'async_present_loop',
    gpuTimerSource: gpuTimerSamples.length > 0 ? GPU_TIME_SOURCES.TIMER_QUERY : GPU_TIME_SOURCES.CPU_ESTIMATE,
    gpuTimerSamples: gpuTimerSamples.length, gpuRenderer: readGpuRendererName(renderer),
    resolution: { width: resGuard.physW, height: resGuard.physH },
    wallMs: Number(wallMs.toFixed(2)), uncappedFps: loopUncappedFps,
    hardwareGpuAvgMs: gpuStat.avg, hardwareGpuP95Ms: gpuStat.p95, hardwareGpuFps,
    gpuTotalAvgMs: gpuStat.avg > 0 ? gpuStat.avg : wallStat.avg,
    p50Ms: wallStat.p50, p95Ms: wallStat.p95, p99Ms: wallStat.p99,
    mpixelsPerSec: Number(((resGuard.physW * resGuard.physH * loopUncappedFps) / 1e6).toFixed(1)),
    drawCalls: renderer.info?.render?.calls ?? 0, triangles: renderer.info?.render?.triangles ?? 0,
    programs: Array.isArray(renderer.info?.programs) ? renderer.info.programs.length : 0,
  };
}

/** 同步快速压测入口（兼容 Node 无头单测与即时 stat.Bench 指令）。 */
export function runUncappedGpuBenchmark({
  renderer, scene, camera, frames = 120, warmupFrames = 12, syncGpu = true, onBeforeFrame = null, resolutionOverride = null,
} = {}) {
  if (!renderer || !scene || !camera || typeof renderer.render !== 'function') return { ok: false, reason: 'missing_renderer_or_scene', uncappedFps: 0 };
  const totalFrames = Math.max(10, Math.min(2000, Math.trunc(sanitizeFinite(frames, 120))));
  const warmCount = Math.max(0, Math.min(120, Math.trunc(sanitizeFinite(warmupFrames, 12))));
  const gl = typeof renderer.getContext === 'function' ? renderer.getContext() : null;
  const canGlFinish = Boolean(syncGpu && gl && typeof gl.finish === 'function');
  const resGuard = applyResolutionOverride(renderer, camera, resolutionOverride);
  const submitSamples = new Float64Array(totalFrames), totalSamples = new Float64Array(totalFrames);
  let wallMs = 0;
  try {
    for (let w = 0; w < warmCount; w += 1) { onBeforeFrame?.(w, true); renderer.render(scene, camera); }
    if (canGlFinish) gl.finish();
    const tWall0 = nowMs();
    for (let f = 0; f < totalFrames; f += 1) {
      onBeforeFrame?.(f, false);
      const t0 = nowMs(); renderer.render(scene, camera); const tSub = nowMs();
      if (canGlFinish) gl.finish();
      const t1 = nowMs();
      submitSamples[f] = Math.max(0.001, tSub - t0); totalSamples[f] = Math.max(0.001, t1 - t0);
    }
    wallMs = Math.max(0.01, nowMs() - tWall0);
  } finally { resGuard.restore(); }
  const subStat = summarizeSamples(submitSamples), totStat = summarizeSamples(totalSamples);
  const uncappedFps = Number((totalFrames / (wallMs * 0.001)).toFixed(1));
  return {
    ok: true, frames: totalFrames, syncMode: canGlFinish ? 'gl_finish' : 'cpu_only',
    gpuRenderer: readGpuRendererName(renderer), resolution: { width: resGuard.physW, height: resGuard.physH },
    wallMs: Number(wallMs.toFixed(2)), uncappedFps,
    cpuSubmitAvgMs: subStat.avg, gpuTotalAvgMs: totStat.avg,
    p50Ms: totStat.p50, p95Ms: totStat.p95, p99Ms: totStat.p99, minMs: totStat.min, maxMs: totStat.max,
    mpixelsPerSec: Number(((resGuard.physW * resGuard.physH * uncappedFps) / 1e6).toFixed(1)),
    drawCalls: renderer.info?.render?.calls ?? 0, triangles: renderer.info?.render?.triangles ?? 0,
    programs: Array.isArray(renderer.info?.programs) ? renderer.info.programs.length : 0,
  };
}
