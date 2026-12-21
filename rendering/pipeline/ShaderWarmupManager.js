// ShaderWarmupManager.js — 首帧着⾊器异步/分片预编译管理器（FTEngine v0.6.9.0 · <=260L）。
// 职责：
//   1. 优先使用 Three.js r163+ `renderer.compileAsync(scene, camera)` 异步无卡顿预热；
//   2. WebGL2 无 `compileAsync` 或按对象批次分片时，自动切至每帧预算 <= maxFrameBudgetMs(默认 4ms) 的时间切片编译；
//   3. 无头/单元测试环境诚实降级为 `headless_noop`（绝不伪报或抛错），支持进度回调、手动 stepSlice 与安全取消/销毁。

import {
  createProgramRecompileGuard,
  runPsoMicroDrawWarmup,
} from './PsoPrewarmRegistry.js';

export const WARMUP_MODES = Object.freeze({
  COMPILE_ASYNC: 'compile_async',
  TIME_SLICED_SYNC: 'time_sliced_sync',
  HEADLESS_NOOP: 'headless_noop',
});

function nowMs() {
  return typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now();
}

function collectRenderableTargets(scene, explicitTargets) {
  if (Array.isArray(explicitTargets) && explicitTargets.length > 0) {
    return explicitTargets.filter(Boolean);
  }
  const collected = [];
  if (!scene || typeof scene.traverse !== 'function') {
    return scene ? [scene] : [];
  }
  const seenMaterials = new Set();
  scene.traverse((obj) => {
    if (!obj || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    let hasNewMaterial = false;
    for (let i = 0; i < mats.length; i += 1) {
      const m = mats[i];
      if (m && !seenMaterials.has(m)) {
        seenMaterials.add(m);
        hasNewMaterial = true;
      }
    }
    if (hasNewMaterial) {
      collected.push(obj);
    }
  });
  return collected.length > 0 ? collected : [scene];
}

function scheduleNextFrameYield(useRaf = true) {
  if (useRaf && typeof globalThis.requestAnimationFrame === 'function') {
    return new Promise((resolve) => { globalThis.requestAnimationFrame(() => resolve()); });
  }
  return new Promise((resolve) => { setTimeout(resolve, 0); });
}

/**
 * 创建着⾊器预热管理器，彻底消除首帧/首见材质编译卡顿。
 * @param {object} [options]
 */
export function createShaderWarmupManager(options = {}) {
  const renderer = options.renderer || null;
  const scene = options.scene || null;
  const camera = options.camera || null;
  const maxFrameBudgetMs = Math.max(0.5, Number.isFinite(Number(options.maxFrameBudgetMs)) ? Number(options.maxFrameBudgetMs) : 4.0);
  const preferAsync = options.preferAsync !== false;
  const useRafYield = options.useRafYield !== false;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const clockFn = typeof options.now === 'function' ? options.now : nowMs;
  const THREE = options.THREE || null;
  const psoRegistry = options.psoRegistry || null;
  const enableWarmupDraw = options.warmupDraw === true;
  const programGuard = createProgramRecompileGuard({ renderer, onRecompileWarning: options.onRecompileWarning || null });

  let mode = WARMUP_MODES.HEADLESS_NOOP;
  if (renderer && typeof renderer.compileAsync === 'function' && preferAsync) {
    mode = WARMUP_MODES.COMPILE_ASYNC;
  } else if (renderer && typeof renderer.compile === 'function') {
    mode = WARMUP_MODES.TIME_SLICED_SYNC;
  }

  let targets = [];
  let cursor = 0;
  let slicesExecuted = 0;
  let totalElapsedMs = 0;
  let maxSliceMs = 0;
  let cancelled = false;
  let completed = false;
  let disposed = false;
  let lastError = null;

  function emitProgress(ratioOverride = null) {
    if (!onProgress) return;
    const total = targets.length;
    const ratio = ratioOverride !== null ? ratioOverride : total > 0 ? Math.min(1, cursor / total) : 1;
    try {
      onProgress({ mode, completed: cursor, total, ratio, slicesExecuted, elapsedMs: totalElapsedMs });
    } catch (err) {
      lastError = err;
    }
  }

  function prepare(explicitTargets = null) {
    if (disposed) return 0;
    targets = collectRenderableTargets(scene, explicitTargets || options.targets);
    cursor = 0;
    slicesExecuted = 0;
    totalElapsedMs = 0;
    maxSliceMs = 0;
    cancelled = false;
    completed = targets.length === 0;
    lastError = null;
    return targets.length;
  }

  function compileSingleTarget(target) {
    if (!renderer || typeof renderer.compile !== 'function') return;
    if (target === scene) {
      renderer.compile(scene, camera);
      return;
    }
    // Three.js r163+ 支持 compile(object, camera, targetScene) 增量编译单对象而不污染整场景可见性
    if (renderer.compile.length >= 3 || scene) {
      renderer.compile(target, camera, scene);
    } else {
      renderer.compile(target, camera);
    }
  }

  /**
   * 手动推进单个时间切片（严格遵守 budgetMs，适合游戏主循环逐帧预热或单元测试确定性验证）。
   */
  function stepSlice(budgetMs = maxFrameBudgetMs) {
    if (disposed || cancelled) {
      return { done: true, compiledInSlice: 0, cursor, total: targets.length, sliceMs: 0, cancelled };
    }
    if (targets.length === 0 && !completed) {
      prepare();
    }
    if (cursor >= targets.length) {
      completed = true;
      return { done: true, compiledInSlice: 0, cursor, total: targets.length, sliceMs: 0, cancelled: false };
    }

    const budget = Math.max(0.1, Number.isFinite(Number(budgetMs)) ? Number(budgetMs) : maxFrameBudgetMs);
    const sliceStart = clockFn();
    let compiledInSlice = 0;

    while (cursor < targets.length && !cancelled && !disposed) {
      const target = targets[cursor];
      if (mode === WARMUP_MODES.TIME_SLICED_SYNC) {
        compileSingleTarget(target);
      }
      cursor += 1;
      compiledInSlice += 1;
      const sliceElapsed = Math.max(0, clockFn() - sliceStart);
      if (sliceElapsed >= budget && cursor < targets.length) {
        break;
      }
    }

    const sliceMs = Math.max(0, clockFn() - sliceStart);
    slicesExecuted += 1;
    totalElapsedMs += sliceMs;
    if (sliceMs > maxSliceMs) maxSliceMs = sliceMs;
    completed = cursor >= targets.length;
    emitProgress();

    return { done: completed, compiledInSlice, cursor, total: targets.length, sliceMs, cancelled };
  }

  /**
   * 执行完整预热流程：支持 compileAsync 异步直通或时间切片无卡顿预编译。
   */
  async function warmupAll(explicitTargets = null) {
    if (disposed) {
      return { mode, totalTargets: 0, compiledCount: 0, slicesExecuted: 0, elapsedMs: 0, cancelled: true };
    }
    prepare(explicitTargets);
    emitProgress(0);

    if (targets.length === 0 || mode === WARMUP_MODES.HEADLESS_NOOP) {
      cursor = targets.length;
      completed = true;
      slicesExecuted = targets.length > 0 ? 1 : 0;
      emitProgress(1);
      return {
        mode,
        totalTargets: targets.length,
        compiledCount: cursor,
        slicesExecuted,
        elapsedMs: totalElapsedMs,
        cancelled: false,
      };
    }

    if (mode === WARMUP_MODES.COMPILE_ASYNC) {
      const proxyHandle = psoRegistry && THREE ? psoRegistry.mountWarmupProxies(scene, THREE) : null;
      const t0 = clockFn();
      try {
        await renderer.compileAsync(scene || targets[0], camera);
        if (enableWarmupDraw) runPsoMicroDrawWarmup({ renderer, scene, camera, THREE });
      } finally {
        proxyHandle?.dispose?.();
      }
      programGuard.snapshotBaseline();
      const dt = Math.max(0, clockFn() - t0);
      totalElapsedMs += dt;
      maxSliceMs = Math.max(maxSliceMs, dt);
      slicesExecuted += 1;
      if (!cancelled && !disposed) {
        cursor = targets.length;
        completed = true;
        emitProgress(1);
      }
      return {
        mode,
        totalTargets: targets.length,
        compiledCount: cursor,
        slicesExecuted,
        elapsedMs: totalElapsedMs,
        psoProxiesWarmed: proxyHandle?.mountedCount || 0,
        baselinePrograms: programGuard.getStats().baselinePrograms,
        cancelled: cancelled || disposed,
      };
    }

    const proxyHandle = psoRegistry && THREE ? psoRegistry.mountWarmupProxies(scene, THREE) : null;
    try {
      while (!completed && !cancelled && !disposed) {
        const res = stepSlice(maxFrameBudgetMs);
        if (res.done || cancelled || disposed) break;
        await scheduleNextFrameYield(useRafYield);
      }
      if (!cancelled && !disposed && enableWarmupDraw) {
        runPsoMicroDrawWarmup({ renderer, scene, camera, THREE });
      }
    } finally {
      proxyHandle?.dispose?.();
    }
    programGuard.snapshotBaseline();

    return {
      mode,
      totalTargets: targets.length,
      compiledCount: cursor,
      slicesExecuted,
      elapsedMs: totalElapsedMs,
      maxSliceMs,
      cancelled: cancelled || disposed,
    };
  }

  function cancel() {
    cancelled = true;
  }

  function getStats() {
    return {
      mode,
      maxFrameBudgetMs,
      totalTargets: targets.length,
      compiledCount: cursor,
      slicesExecuted,
      totalElapsedMs,
      maxSliceMs,
      completed,
      cancelled,
      disposed,
      hasError: Boolean(lastError),
    };
  }

  function dispose() {
    if (disposed) return;
    cancelled = true;
    disposed = true;
    targets.length = 0;
  }

  return {
    mode,
    prepare,
    stepSlice,
    warmupAll,
    cancel,
    checkProgramStability: programGuard.checkStability,
    snapshotProgramBaseline: programGuard.snapshotBaseline,
    getStats,
    dispose,
  };
}
