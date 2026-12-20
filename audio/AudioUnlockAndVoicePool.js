// AudioUnlockAndVoicePool.js — WebAudio 首次手势自动解锁队列 + 分类/全局并发限流抢占 + 总线平滑淡入淡出（FTEngine v0.6.9.0 · <=210L）。
// 职责：
//   1. 浏览器自动播放策略无感解锁：监听一次 pointerdown/keydown/touchstart/click，调用 ctx.resume() 后排空挂起队列并立即解绑；
//   2. 并发限流（Voice Limiting）与优先级抢占（Voice Stealing）：同时约束单分类上限（如 SFX<=12）与全局总上限；
//   3. 场景切图/音频总线平滑淡入淡出（Crossfade），零热路径对象分配。

const DEFAULT_UNLOCK_EVENTS = Object.freeze(['pointerdown', 'keydown', 'touchstart', 'click']);

function clampNum(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

/**
 * 创建 WebAudio 首次交互手势自动解锁协调器。
 * @param {object} [options]
 */
export function createAudioUnlockCoordinator(options = {}) {
  const getAudioContext = typeof options.getAudioContext === 'function' ? options.getAudioContext : () => null;
  let targetWindow = options.targetWindow || null;

  /** @type {Array<Function>} */
  const pendingCallbacks = [];
  let unlocked = false;
  let unlockAttempts = 0;
  let listenersAttached = false;
  let disposed = false;

  function flushQueue() {
    while (pendingCallbacks.length > 0) {
      const cb = pendingCallbacks.shift();
      try {
        cb(getAudioContext());
      } catch (err) {
        if (typeof options.onCallbackError === 'function') options.onCallbackError(err);
      }
    }
  }

  function detachListeners() {
    if (!listenersAttached || !targetWindow || typeof targetWindow.removeEventListener !== 'function') {
      listenersAttached = false;
      return;
    }
    for (let i = 0; i < DEFAULT_UNLOCK_EVENTS.length; i += 1) {
      targetWindow.removeEventListener(DEFAULT_UNLOCK_EVENTS[i], onUserGesture, true);
    }
    listenersAttached = false;
  }

  function markUnlocked() {
    unlocked = true;
    detachListeners();
    flushQueue();
  }

  function tryUnlockNow() {
    if (disposed) return Promise.resolve(false);
    const ctx = getAudioContext();
    if (!ctx) {
      // 无头环境或尚未挂载 AudioContext：若显式标记无硬件上下文则保持挂起等待
      return Promise.resolve(false);
    }
    if (ctx.state === 'running') {
      markUnlocked();
      return Promise.resolve(true);
    }
    if (typeof ctx.resume !== 'function') {
      markUnlocked();
      return Promise.resolve(true);
    }
    unlockAttempts += 1;
    try {
      const result = ctx.resume();
      return Promise.resolve(result).then(
        () => {
          if (!disposed && (!ctx.state || ctx.state === 'running')) {
            markUnlocked();
            return true;
          }
          return false;
        },
        () => false
      );
    } catch (err) {
      if (typeof options.onCallbackError === 'function') options.onCallbackError(err);
      return Promise.resolve(false);
    }
  }

  function onUserGesture() {
    tryUnlockNow();
  }

  function attachGestureUnlock(win = targetWindow) {
    if (disposed) return false;
    if (win) targetWindow = win;
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'running') {
      markUnlocked();
      return true;
    }
    if (listenersAttached || !targetWindow || typeof targetWindow.addEventListener !== 'function') {
      return listenersAttached;
    }
    for (let i = 0; i < DEFAULT_UNLOCK_EVENTS.length; i += 1) {
      targetWindow.addEventListener(DEFAULT_UNLOCK_EVENTS[i], onUserGesture, { capture: true, passive: true });
    }
    listenersAttached = true;
    return true;
  }

  function whenUnlocked(cb) {
    if (disposed || typeof cb !== 'function') return false;
    const ctx = getAudioContext();
    if (unlocked || (ctx && ctx.state === 'running')) {
      markUnlocked();
      cb(ctx);
      return true;
    }
    pendingCallbacks.push(cb);
    return false;
  }

  function getStats() {
    return {
      unlocked,
      unlockAttempts,
      listenersAttached,
      pendingQueueSize: pendingCallbacks.length,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    detachListeners();
    pendingCallbacks.length = 0;
    targetWindow = null;
  }

  return {
    attachGestureUnlock,
    tryUnlockNow,
    whenUnlocked,
    getStats,
    dispose,
  };
}

/**
 * 分类并发限流与总线平滑淡入淡出控制器。
 */
export function createVoiceLimiterAndCrossfader(options = {}) {
  const categoryCaps = Object.assign({}, options.categoryCaps || {});
  /** @type {Map<string, { current: number, start: number, target: number, elapsed: number, duration: number, active: boolean }>} */
  const busFades = new Map();
  let totalCategoryCulled = 0;
  let totalPrioritySteals = 0;

  function setCategoryCap(busId, maxCount) {
    const key = String(busId || 'sfx');
    const cap = Math.max(1, Math.floor(clampNum(maxCount, 1, 256, 32)));
    categoryCaps[key] = cap;
    return cap;
  }

  function getCategoryCap(busId) {
    const key = String(busId || 'sfx');
    return Number.isFinite(categoryCaps[key]) ? categoryCaps[key] : Infinity;
  }

  /**
   * 在排序后的候选声源列表中执行分类上限与全局上限双层裁切（高优先级自动抢占低优先级声道）。
   * 假定 candidates 已按 score 降序排列。
   */
  function filterCandidatesWithCategoryCaps(sortedCandidates, globalCap) {
    const accepted = [];
    const categoryCounts = Object.create(null);
    let culledByCategory = 0;
    let culledByGlobal = 0;

    for (let i = 0; i < sortedCandidates.length; i += 1) {
      const v = sortedCandidates[i];
      if (v.score <= 0) continue;
      const cat = String(v.busId || 'sfx');
      const catCap = getCategoryCap(cat);
      const usedInCat = categoryCounts[cat] || 0;

      if (usedInCat >= catCap) {
        culledByCategory += 1;
        totalCategoryCulled += 1;
        continue;
      }
      if (accepted.length >= globalCap) {
        culledByGlobal += 1;
        continue;
      }
      categoryCounts[cat] = usedInCat + 1;
      accepted.push(v);
    }

    if (culledByCategory > 0 || culledByGlobal > 0) {
      totalPrioritySteals += culledByCategory + culledByGlobal;
    }
    return { accepted, culledByCategory, culledByGlobal, categoryCounts };
  }

  function startBusCrossfade(busId, targetGain, durationSeconds = 0.5, initialGain = null) {
    const key = String(busId || 'music');
    const target = clampNum(targetGain, 0, 2, 1);
    const dur = Math.max(0, clampNum(durationSeconds, 0, 60, 0.5));
    let entry = busFades.get(key);
    if (!entry) {
      entry = { current: initialGain !== null ? clampNum(initialGain, 0, 2, 1) : 1, start: 1, target, elapsed: 0, duration: dur, active: false };
      busFades.set(key, entry);
    } else if (initialGain !== null) {
      entry.current = clampNum(initialGain, 0, 2, entry.current);
    }
    entry.start = entry.current;
    entry.target = target;
    entry.elapsed = 0;
    entry.duration = dur;
    if (dur <= 1e-6) {
      entry.current = target;
      entry.active = false;
    } else {
      entry.active = true;
    }
    return entry.current;
  }

  function stepCrossfades(dtSeconds) {
    const dt = Math.max(0, clampNum(dtSeconds, 0, 1, 0));
    for (const entry of busFades.values()) {
      if (!entry.active) continue;
      entry.elapsed += dt;
      const t = entry.duration > 1e-6 ? Math.min(1, entry.elapsed / entry.duration) : 1;
      // 平滑 S 曲线（smoothstep）避免切歌/切场景音量突兀
      const smooth = t * t * (3 - 2 * t);
      entry.current = entry.start + (entry.target - entry.start) * smooth;
      if (t >= 1) {
        entry.current = entry.target;
        entry.active = false;
      }
    }
  }

  function getBusFadeGain(busId) {
    const entry = busFades.get(String(busId || 'music'));
    return entry ? entry.current : 1.0;
  }

  function getStats() {
    const activeFades = {};
    for (const [k, entry] of busFades.entries()) {
      activeFades[k] = Number(entry.current.toFixed(4));
    }
    return {
      categoryCaps: { ...categoryCaps },
      totalCategoryCulled,
      totalPrioritySteals,
      busFadeGains: activeFades,
    };
  }

  function dispose() {
    busFades.clear();
  }

  return {
    setCategoryCap,
    getCategoryCap,
    filterCandidatesWithCategoryCaps,
    startBusCrossfade,
    stepCrossfades,
    getBusFadeGain,
    getStats,
    dispose,
  };
}
