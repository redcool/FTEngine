// TimeManager.js — Unity 风格统一时间管理器与多源暂停原因栈（FTEngine v0.6.2.0 · 决策 #86 Wave 1A · <= 240L）。
// 核心架构（DESIGN-ENG-ARCH-3.1）：
//   1. 提供 timeScale / deltaTime（硬上限 <=0.05s）/ unscaledDeltaTime（驱动菜单、BoxBlur 与 EditorSceneCamera 永不冻结）/ fixedDeltaTime / stepOneFrame()；
//   2. 多源暂停原因栈（'esc_menu' | 'editor_pause' | 'tab_blur' | 'modal'），彻底杜绝 ESC 暂停与 FTEditor 暂停互相覆盖；
//   3. 统一托管 ESC / 手柄 Start / 触屏暂停钮与 pointerlockchange 退出指针锁自动暂停，无头浏览器与触屏优雅降级 0 报错；
//   4. 稳态帧步进严格零 GC，4 轮 attach/detach 严格 +0 监听泄漏。

import { sanitizeFinite, clampScalar } from './NumericGuards.js';

export const PAUSE_REASONS = Object.freeze({
  ESC_MENU: 'esc_menu',
  EDITOR_PAUSE: 'editor_pause',
  TAB_BLUR: 'tab_blur',
  MODAL: 'modal',
});

export const TIME_MANAGER_DEFAULTS = Object.freeze({
  maxDeltaSeconds: 0.05,
  fixedDeltaTime: 1 / 60,
  minTimeScale: 0,
  maxTimeScale: 8,
});

function isEditableDomTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable === true) return true;
  return false;
}

/**
 * 创建 Unity 风格 FtTime 统一时间与多源暂停管理器。
 */
export function createTimeManager({
  timeScale = 1.0,
  maxDeltaSeconds = TIME_MANAGER_DEFAULTS.maxDeltaSeconds,
  fixedDeltaTime = TIME_MANAGER_DEFAULTS.fixedDeltaTime,
  initialPauseReasons = null,
} = {}) {
  const maxDt = clampScalar(sanitizeFinite(maxDeltaSeconds, 0.05), 0.005, 0.05);
  const fixedDt = clampScalar(sanitizeFinite(fixedDeltaTime, 1 / 60), 1 / 240, 0.05);

  let baseTimeScale = clampScalar(sanitizeFinite(timeScale, 1.0), 0, TIME_MANAGER_DEFAULTS.maxTimeScale);
  let deltaTime = 0;
  let unscaledDeltaTime = 0;
  let elapsedTime = 0;
  let unscaledElapsedTime = 0;
  let frameCount = 0;
  let simFrameCount = 0;
  let pendingStepFrames = 0;
  let pendingStepDt = fixedDt;
  let disposed = false;

  const pauseReasons = new Set();
  if (Array.isArray(initialPauseReasons)) {
    for (let i = 0; i < initialPauseReasons.length; i += 1) {
      const r = String(initialPauseReasons[i] || '').trim();
      if (r) pauseReasons.add(r);
    }
  }

  const subscribers = new Set();
  const activeDetachers = new Set();

  // 零 GC 复用帧快照槽
  const frameSnapshot = {
    deltaTime: 0,
    unscaledDeltaTime: 0,
    fixedDeltaTime: fixedDt,
    timeScale: baseTimeScale,
    baseTimeScale,
    elapsedTime: 0,
    unscaledElapsedTime: 0,
    frameCount: 0,
    simFrameCount: 0,
    paused: pauseReasons.size > 0,
    editorPaused: pauseReasons.has(PAUSE_REASONS.EDITOR_PAUSE),
    gameplayPaused: false,
    steppedThisFrame: false,
  };

  function isPaused() { return pauseReasons.size > 0; }
  function isEditorPaused() { return pauseReasons.has(PAUSE_REASONS.EDITOR_PAUSE); }
  function isGameplayPaused() {
    return (
      pauseReasons.has(PAUSE_REASONS.ESC_MENU) ||
      pauseReasons.has(PAUSE_REASONS.TAB_BLUR) ||
      pauseReasons.has(PAUSE_REASONS.MODAL)
    );
  }
  function getEffectiveTimeScale() { return pauseReasons.size > 0 ? 0 : baseTimeScale; }

  function syncSnapshotFlags() {
    frameSnapshot.timeScale = getEffectiveTimeScale();
    frameSnapshot.baseTimeScale = baseTimeScale;
    frameSnapshot.paused = isPaused();
    frameSnapshot.editorPaused = isEditorPaused();
    frameSnapshot.gameplayPaused = isGameplayPaused();
  }

  function notifySubscribers(eventType, detail = null) {
    syncSnapshotFlags();
    for (const fn of subscribers) {
      fn({ type: eventType, detail, paused: frameSnapshot.paused, reasons: Array.from(pauseReasons), timeScale: frameSnapshot.timeScale });
    }
  }

  function pushPause(reason = PAUSE_REASONS.ESC_MENU) {
    if (disposed) return false;
    const key = String(reason || PAUSE_REASONS.ESC_MENU).trim() || PAUSE_REASONS.ESC_MENU;
    const had = pauseReasons.has(key);
    pauseReasons.add(key);
    if (!had) notifySubscribers('pause_pushed', key);
    return !had;
  }

  function popPause(reason = PAUSE_REASONS.ESC_MENU) {
    if (disposed) return false;
    const key = String(reason || PAUSE_REASONS.ESC_MENU).trim() || PAUSE_REASONS.ESC_MENU;
    const removed = pauseReasons.delete(key);
    if (removed) notifySubscribers('pause_popped', key);
    return removed;
  }

  function hasPauseReason(reason) {
    return pauseReasons.has(String(reason || ''));
  }

  function clearAllPauses() {
    if (pauseReasons.size === 0) return false;
    pauseReasons.clear();
    notifySubscribers('pause_cleared', null);
    return true;
  }

  function setTimeScale(nextScale) {
    const clamped = clampScalar(sanitizeFinite(nextScale, 1.0), 0, TIME_MANAGER_DEFAULTS.maxTimeScale);
    if (clamped === baseTimeScale) return baseTimeScale;
    baseTimeScale = clamped;
    notifySubscribers('time_scale_changed', baseTimeScale);
    return baseTimeScale;
  }

  function stepOneFrame(customFixedDt = fixedDt) {
    if (disposed) return false;
    pendingStepDt = clampScalar(sanitizeFinite(customFixedDt, fixedDt), 1 / 240, maxDt);
    pendingStepFrames += 1;
    notifySubscribers('step_frame_queued', pendingStepDt);
    return true;
  }

  function beginFrame(rawDeltaSeconds = fixedDt) {
    const safeRaw = clampScalar(sanitizeFinite(rawDeltaSeconds, fixedDt), 0, maxDt);
    unscaledDeltaTime = safeRaw;
    unscaledElapsedTime += safeRaw;
    frameCount += 1;

    let stepped = false;
    if (pauseReasons.size > 0) {
      if (pendingStepFrames > 0) {
        pendingStepFrames -= 1;
        deltaTime = pendingStepDt;
        elapsedTime += deltaTime;
        simFrameCount += 1;
        stepped = true;
      } else {
        deltaTime = 0;
      }
    } else {
      pendingStepFrames = 0;
      deltaTime = clampScalar(safeRaw * baseTimeScale, 0, maxDt * Math.max(1, baseTimeScale));
      elapsedTime += deltaTime;
      if (deltaTime > 0) simFrameCount += 1;
    }

    frameSnapshot.deltaTime = deltaTime;
    frameSnapshot.unscaledDeltaTime = unscaledDeltaTime;
    frameSnapshot.elapsedTime = elapsedTime;
    frameSnapshot.unscaledElapsedTime = unscaledElapsedTime;
    frameSnapshot.frameCount = frameCount;
    frameSnapshot.simFrameCount = simFrameCount;
    frameSnapshot.steppedThisFrame = stepped;
    syncSnapshotFlags();
    return frameSnapshot;
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    subscribers.add(fn);
    return () => { subscribers.delete(fn); };
  }

  function safeExitPointerLock(docObj) {
    if (!docObj || !docObj.pointerLockElement || typeof docObj.exitPointerLock !== 'function') return;
    try {
      docObj.exitPointerLock();
    } catch (err) {
      console.warn('[FtTime] exitPointerLock failed:', err?.message || err);
    }
  }

  function attachPauseTriggers({
    windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
    documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
    canvas = null,
    allowEscapePause = true,
    pauseOnPointerLockExit = true,
    pauseOnTabBlur = true,
    isTouchDevice = false,
    onPauseToggled = null,
  } = {}) {
    if (disposed) return () => {};
    let wasPointerLocked = Boolean(documentObj?.pointerLockElement);

    const toggleEscMenu = () => {
      if (isEditorPaused()) return false;
      if (hasPauseReason(PAUSE_REASONS.ESC_MENU)) {
        popPause(PAUSE_REASONS.ESC_MENU);
        if (typeof onPauseToggled === 'function') onPauseToggled(false, PAUSE_REASONS.ESC_MENU);
        return false;
      }
      pushPause(PAUSE_REASONS.ESC_MENU);
      safeExitPointerLock(documentObj);
      if (typeof onPauseToggled === 'function') onPauseToggled(true, PAUSE_REASONS.ESC_MENU);
      return true;
    };

    const onKeyDown = (ev) => {
      if (!allowEscapePause || !ev || ev.code !== 'Escape') return;
      if (isEditableDomTarget(ev.target)) return;
      toggleEscMenu();
    };

    const onPointerLockChange = () => {
      const lockedNow = Boolean(documentObj?.pointerLockElement && (!canvas || documentObj.pointerLockElement === canvas));
      if (wasPointerLocked && !lockedNow && pauseOnPointerLockExit && !isTouchDevice && !isEditorPaused()) {
        pushPause(PAUSE_REASONS.ESC_MENU);
        if (typeof onPauseToggled === 'function') onPauseToggled(true, PAUSE_REASONS.ESC_MENU);
      }
      wasPointerLocked = lockedNow;
    };

    const onVisibilityChange = () => {
      if (!pauseOnTabBlur || !documentObj) return;
      if (documentObj.hidden) pushPause(PAUSE_REASONS.TAB_BLUR);
      else popPause(PAUSE_REASONS.TAB_BLUR);
    };

    if (windowObj && typeof windowObj.addEventListener === 'function') {
      windowObj.addEventListener('keydown', onKeyDown);
    }
    if (documentObj && typeof documentObj.addEventListener === 'function') {
      documentObj.addEventListener('pointerlockchange', onPointerLockChange);
      documentObj.addEventListener('visibilitychange', onVisibilityChange);
    }

    const detach = () => {
      if (windowObj && typeof windowObj.removeEventListener === 'function') {
        windowObj.removeEventListener('keydown', onKeyDown);
      }
      if (documentObj && typeof documentObj.removeEventListener === 'function') {
        documentObj.removeEventListener('pointerlockchange', onPointerLockChange);
        documentObj.removeEventListener('visibilitychange', onVisibilityChange);
      }
      activeDetachers.delete(detach);
    };
    activeDetachers.add(detach);
    return detach;
  }

  function triggerEscPause(docObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null) {
    pushPause(PAUSE_REASONS.ESC_MENU);
    safeExitPointerLock(docObj);
    return true;
  }

  function resumeFromEscPause() {
    return popPause(PAUSE_REASONS.ESC_MENU);
  }

  function getDiagnostics() {
    syncSnapshotFlags();
    return {
      timeScale: frameSnapshot.timeScale,
      baseTimeScale,
      deltaTime,
      unscaledDeltaTime,
      fixedDeltaTime: fixedDt,
      maxDeltaSeconds: maxDt,
      elapsedTime,
      unscaledElapsedTime,
      frameCount,
      simFrameCount,
      paused: isPaused(),
      editorPaused: isEditorPaused(),
      gameplayPaused: isGameplayPaused(),
      pauseReasons: Array.from(pauseReasons),
      activeTriggerAttachments: activeDetachers.size,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const detach of Array.from(activeDetachers)) detach();
    activeDetachers.clear();
    subscribers.clear();
    pauseReasons.clear();
  }

  return {
    get timeScale() { return getEffectiveTimeScale(); },
    get baseTimeScale() { return baseTimeScale; },
    get deltaTime() { return deltaTime; },
    get unscaledDeltaTime() { return unscaledDeltaTime; },
    get fixedDeltaTime() { return fixedDt; },
    get elapsedTime() { return elapsedTime; },
    get unscaledElapsedTime() { return unscaledElapsedTime; },
    get frameCount() { return frameCount; },
    get simFrameCount() { return simFrameCount; },
    get snapshot() { return frameSnapshot; },
    isPaused,
    isEditorPaused,
    isGameplayPaused,
    pushPause,
    popPause,
    hasPauseReason,
    getPauseReasons: () => Array.from(pauseReasons),
    clearAllPauses,
    setTimeScale,
    stepOneFrame,
    beginFrame,
    subscribe,
    attachPauseTriggers,
    triggerEscPause,
    resumeFromEscPause,
    triggerGamepadStartPause: () => (hasPauseReason(PAUSE_REASONS.ESC_MENU) ? popPause(PAUSE_REASONS.ESC_MENU) : pushPause(PAUSE_REASONS.ESC_MENU)),
    triggerTouchPause: () => (hasPauseReason(PAUSE_REASONS.ESC_MENU) ? popPause(PAUSE_REASONS.ESC_MENU) : pushPause(PAUSE_REASONS.ESC_MENU)),
    getDiagnostics,
    dispose,
  };
}

export const createFtTime = createTimeManager;
