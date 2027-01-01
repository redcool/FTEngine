// DeviceDispatchTools.js — L1 核心层跨端设备画像、统一减动效策略中心与 Worker/主线程透明分发工具（FTEngine v0.2.1.0 · 决策 #61 Phase K1）。
// 职责：
//   1. 严格位于 L1 core/（零 DOM 硬依赖、零图形 API 依赖、热路径零 GC）；
//   2. 收口分散在 InputManager / QualityPresetMatrix / SimpleBloom / SharedVfxPool / Weathering / SafeArea 中的设备识别与减动效判断；
//   3. 提供统一并发任务分发入口 dispatchParallelOrSync，调用方无需手写 Worker 降级分支。

import { clampScalar, sanitizeFinite } from './NumericGuards.js';

export const PLATFORM_TIERS = Object.freeze({
  DESKTOP: 'desktop',
  STEAMDECK: 'steamdeck',
  MOBILE: 'mobile',
});

export const REDUCED_MOTION_DEFAULTS = Object.freeze({
  bloomScale: 0.5,
  hitFlashCap: 0.45,
  vfxSpawnScale: 0.5,
  uiTransitionMs: 0,
  normalUiTransitionMs: 180,
});

let lastMatchMediaFallbackReason = null;

function detectReducedMotionFromWindow(win) {
  try {
    if (win && typeof win.matchMedia === 'function') {
      return Boolean(win.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
  } catch (err) {
    lastMatchMediaFallbackReason = String(err?.message || err);
  }
  return false;
}

/**
 * 一次性生成只读冻结的跨端运行设备画像（兼容浏览器、Tauri、Capacitor 与 Node 无头环境，支持确定性注入覆写）。
 * @param {object} [envOverrides] - 可选环境/测试覆写参数。
 */
export function detectRuntimeDeviceProfile(envOverrides = {}) {
  const nav = envOverrides.navigatorObj ?? (typeof navigator !== 'undefined' ? navigator : null);
  const win = envOverrides.windowObj ?? (typeof window !== 'undefined' ? window : null);

  const userAgent = String(envOverrides.userAgent ?? nav?.userAgent ?? '');
  const platformStr = String(envOverrides.platform ?? nav?.platform ?? '');
  const gamepadHint = String(envOverrides.gamepadId ?? '');

  const maxTouchPoints = Math.max(
    0,
    Math.trunc(sanitizeFinite(envOverrides.maxTouchPoints ?? nav?.maxTouchPoints, 0))
  );

  const isIos =
    envOverrides.isIos !== undefined
      ? Boolean(envOverrides.isIos)
      : /iPad|iPhone|iPod/i.test(userAgent) ||
        (/Macintosh/i.test(userAgent) && maxTouchPoints > 1);

  const isAndroid =
    envOverrides.isAndroid !== undefined
      ? Boolean(envOverrides.isAndroid)
      : /Android/i.test(userAgent);

  const isSteamDeck =
    envOverrides.isSteamDeck !== undefined
      ? Boolean(envOverrides.isSteamDeck)
      : /SteamDeck|Valve|Neptune|SteamOS/i.test(`${userAgent} ${platformStr} ${gamepadHint}`);

  const isMobile =
    envOverrides.isMobile !== undefined
      ? Boolean(envOverrides.isMobile)
      : !isSteamDeck &&
        (isIos || isAndroid || /Mobile|Tablet|HarmonyOS/i.test(userAgent));

  const hasTouch =
    envOverrides.hasTouch !== undefined
      ? Boolean(envOverrides.hasTouch)
      : isMobile || maxTouchPoints > 0 || Boolean(win && 'ontouchstart' in win);

  const hardwareConcurrency = Math.max(
    1,
    Math.trunc(sanitizeFinite(envOverrides.hardwareConcurrency ?? nav?.hardwareConcurrency, 4))
  );

  const rawDpr = sanitizeFinite(envOverrides.devicePixelRatio ?? win?.devicePixelRatio, 1);
  const platformTier = isMobile
    ? PLATFORM_TIERS.MOBILE
    : isSteamDeck
      ? PLATFORM_TIERS.STEAMDECK
      : PLATFORM_TIERS.DESKTOP;

  const devicePixelRatioCap =
    envOverrides.devicePixelRatioCap !== undefined
      ? clampScalar(sanitizeFinite(envOverrides.devicePixelRatioCap, 1.5), 1, 3)
      : platformTier === PLATFORM_TIERS.MOBILE
        ? Math.min(2.0, Math.max(1.0, rawDpr))
        : platformTier === PLATFORM_TIERS.STEAMDECK
          ? 1.0
          : Math.min(2.0, Math.max(1.0, rawDpr));

  const prefersReducedMotion =
    envOverrides.prefersReducedMotion !== undefined
      ? Boolean(envOverrides.prefersReducedMotion)
      : detectReducedMotionFromWindow(win);

  const source =
    Object.keys(envOverrides).length > 0
      ? 'override'
      : nav
        ? 'browser'
        : 'headless_node';

  return Object.freeze({
    platformTier,
    isMobile,
    isSteamDeck,
    isIos,
    isAndroid,
    hasTouch,
    hardwareConcurrency,
    maxTouchPoints,
    devicePixelRatioCap: Number(devicePixelRatioCap.toFixed(2)),
    prefersReducedMotion,
    source,
  });
}

/**
 * 创建全引擎统一减动效策略中心（收口 Bloom / VFX / Weathering / SafeArea 4 处分散限幅）。
 * @param {object | null} [deviceProfile] - 来自 detectRuntimeDeviceProfile 的只读画像。
 * @param {object | null} [eventBus] - 可选 EngineEventBus（状态变化时广播 'device:reduced_motion_changed'）。
 */
export function createReducedMotionPolicy(deviceProfile = null, eventBus = null) {
  let enabled = Boolean(deviceProfile?.prefersReducedMotion);
  let listenerErrorCount = 0;
  let lastListenerError = null;
  const listeners = new Set();

  // 零 GC 只读复写快照
  const state = {
    enabled,
    bloomScale: enabled ? REDUCED_MOTION_DEFAULTS.bloomScale : 1.0,
    hitFlashCap: enabled ? REDUCED_MOTION_DEFAULTS.hitFlashCap : 1.0,
    vfxSpawnScale: enabled ? REDUCED_MOTION_DEFAULTS.vfxSpawnScale : 1.0,
    uiTransitionMs: enabled
      ? REDUCED_MOTION_DEFAULTS.uiTransitionMs
      : REDUCED_MOTION_DEFAULTS.normalUiTransitionMs,
  };

  function syncStateFields() {
    state.enabled = enabled;
    state.bloomScale = enabled ? REDUCED_MOTION_DEFAULTS.bloomScale : 1.0;
    state.hitFlashCap = enabled ? REDUCED_MOTION_DEFAULTS.hitFlashCap : 1.0;
    state.vfxSpawnScale = enabled ? REDUCED_MOTION_DEFAULTS.vfxSpawnScale : 1.0;
    state.uiTransitionMs = enabled
      ? REDUCED_MOTION_DEFAULTS.uiTransitionMs
      : REDUCED_MOTION_DEFAULTS.normalUiTransitionMs;
  }

  function setEnabled(nextFlag) {
    const normalized = Boolean(nextFlag);
    if (normalized === enabled) return state;
    enabled = normalized;
    syncStateFields();
    for (const fn of listeners) {
      try {
        fn(state);
      } catch (err) {
        listenerErrorCount += 1;
        lastListenerError = String(err?.message || err);
      }
    }
    if (eventBus && typeof eventBus.emit === 'function') {
      eventBus.emit('device:reduced_motion_changed', { ...state });
    }
    return state;
  }

  function onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    getState: () => state,
    setEnabled,
    applyBloomIntensity: (rawIntensity) =>
      Math.max(0, sanitizeFinite(rawIntensity, 0)) * state.bloomScale,
    applyHitFlash: (rawFlash) =>
      Math.min(state.hitFlashCap, Math.max(0, sanitizeFinite(rawFlash, 0))),
    applyVfxCount: (rawCount) => {
      const count = Math.max(0, Math.trunc(sanitizeFinite(rawCount, 0)));
      if (!enabled || count <= 1) return count;
      return Math.max(1, Math.round(count * state.vfxSpawnScale));
    },
    onChange,
    getDiagnostics: () => ({
      listenerErrorCount,
      lastListenerError,
      lastMatchMediaFallbackReason,
    }),
    dispose: () => {
      listeners.clear();
    },
  };
}

/**
 * 统一并发任务分发入口：有可用 WorkerJobSystem 且规模达到阈值时走纯 Transferable Worker 池，
 * 否则在 Node / 小批量 / 受限浏览器环境下透明同步执行 syncFallback（贯通 AbortToken）。
 * @param {object | null} workerJobSystem - core/WorkerJobSystem 实例（可为 null）。
 * @param {{ taskType?: string, payload?: any, transferables?: ArrayBuffer[], itemCount?: number, minBatchForWorker?: number, priority?: number, abortToken?: object | null, syncFallback?: Function }} taskSpec
 */
export async function dispatchParallelOrSync(workerJobSystem, taskSpec = {}) {
  const {
    taskType = 'generic_job',
    payload = null,
    transferables = [],
    itemCount = 0,
    minBatchForWorker = 256,
    priority = 2,
    abortToken = null,
    syncFallback = null,
  } = taskSpec;

  if (abortToken?.aborted) {
    return {
      mode: 'aborted',
      aborted: true,
      result: null,
      durationMs: 0,
    };
  }

  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const poolStats =
    workerJobSystem && typeof workerJobSystem.getStats === 'function'
      ? workerJobSystem.getStats()
      : null;
  const workerAvailable = Boolean(
    workerJobSystem &&
      typeof workerJobSystem.submit === 'function' &&
      !poolStats?.disposed &&
      (poolStats?.workerMode === 'worker' || typeof syncFallback !== 'function')
  );
  const meetsBatchThreshold =
    Number(itemCount) >= Math.max(0, Math.trunc(sanitizeFinite(minBatchForWorker, 256)));

  if (workerAvailable && (meetsBatchThreshold || typeof syncFallback !== 'function')) {
    const res = await workerJobSystem.submit({
      taskType,
      payload,
      transferables,
      priority,
      abortToken,
    });
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      mode: poolStats?.workerMode === 'worker' ? 'worker' : 'worker_fallback',
      aborted: Boolean(abortToken?.aborted || res?.aborted),
      result: res?.result !== undefined ? res.result : res,
      durationMs: Number(Math.max(0, t1 - t0).toFixed(4)),
    };
  }

  if (typeof syncFallback !== 'function') {
    return {
      mode: 'noop',
      aborted: false,
      result: null,
      durationMs: 0,
    };
  }

  const syncResult = await syncFallback(payload);
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    mode: abortToken?.aborted ? 'aborted' : 'sync',
    aborted: Boolean(abortToken?.aborted),
    result: abortToken?.aborted ? null : syncResult,
    durationMs: Number(Math.max(0, t1 - t0).toFixed(4)),
  };
}
