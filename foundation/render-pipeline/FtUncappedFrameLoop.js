// FtUncappedFrameLoop.js — 全引擎通用无锁与护温帧调度器（统一破除 60Hz/120Hz/160Hz rAF 锁 + 真时间戳 VSync 60 / 120 FPS 护温闸门 + 1s 真实完成帧 FPS 统计，L0 foundation/render-pipeline · <=320L）。
// 零 Three.js / 零 DOM 强依赖：一套调度器同时覆盖 WebGPU 离屏队列泵（offscreen_pump）、护温限帧（60/120）与 WebGL2 零延迟通道泵（channel_uncapped）！

export const FT_LOOP_MODES = Object.freeze({
  OFFSCREEN_PUMP: 'offscreen_pump',
  CHANNEL_UNCAPPED: 'channel_uncapped',
  VSYNC_RAF: 'vsync_raf',
});

export const FT_THERMAL_PACING_MODES = Object.freeze({
  VSYNC_60: 'vsync_60',
  PACED_120: 'paced_120',
  UNCAPPED: 'uncapped',
});

function resolveCapFromPacing(pacing, fpsCap, uncappedFlag) {
  if (Number.isFinite(fpsCap) && fpsCap > 0) return Math.max(15, Math.min(480, Math.round(fpsCap)));
  if (pacing === FT_THERMAL_PACING_MODES.VSYNC_60) return 60;
  if (pacing === FT_THERMAL_PACING_MODES.PACED_120) return 120;
  if (pacing === FT_THERMAL_PACING_MODES.UNCAPPED) return 0;
  return uncappedFlag ? 0 : 60;
}

/** 创建通用无锁/护温主循环与 1s 真实 FPS 统计器。 */
export function createFtUncappedFrameLoop({
  mode = FT_LOOP_MODES.OFFSCREEN_PUMP,
  uncapped = true,
  fpsCap = undefined,
  thermalPacing = undefined,
  presentIntervalMs = 15.5,
  statsWindowMs = 1000,
  maxDtSec = 0.05,
  maxPumpBurst = 4,
  canPumpMore = null,
  getCompletedGpuFrames = null,
  onRenderFrame,
  onPresent = null,
  onUiOverlay = null,
  onStats1s = null,
  nowFn = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  rafFn = (cb) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : setTimeout(() => cb(nowFn()), 16)),
  cancelRafFn = (id) => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id)),
  docObj = typeof document !== 'undefined' ? document : null,
} = {}) {
  if (typeof onRenderFrame !== 'function') {
    throw new TypeError('FtUncappedFrameLoop: onRenderFrame(dt, now) function required');
  }

  let activeMode = Object.values(FT_LOOP_MODES).includes(mode) ? mode : FT_LOOP_MODES.OFFSCREEN_PUMP;
  let curFpsCap = resolveCapFromPacing(thermalPacing, fpsCap, Boolean(uncapped));
  let isUncapped = curFpsCap === 0;
  let running = false;
  let pumpPaused = false;
  let disposed = false;
  let rafId = 0;
  let paceTimerId = 0;
  let channelScheduled = false;
  let prevStepTs = nowFn();
  let prevRafTickTs = -Infinity;
  let nextPacedRafTs = -Infinity;
  let lastPumpSubmitTs = 0;
  let lastPresentTs = 0;
  let needsCompositorYield = false;
  let winStartTs = prevStepTs;
  let winRenderedFrames = 0;
  let winPresentFrames = 0;
  let winStartGpuDone = typeof getCompletedGpuFrames === 'function' ? (Number(getCompletedGpuFrames()) || 0) : 0;
  const getThermalMode = () => (curFpsCap === 0 ? FT_THERMAL_PACING_MODES.UNCAPPED : (curFpsCap <= 60 ? FT_THERMAL_PACING_MODES.VSYNC_60 : FT_THERMAL_PACING_MODES.PACED_120));
  let lastStats = { fps: 0, frameMs: 0, presentFps: 0, renderedFrames: 0, elapsedMs: 0, uncapped: isUncapped, fpsCap: curFpsCap, thermalPacing: getThermalMode(), mode: activeMode };

  // 零延迟 MessageChannel（比 setTimeout(0) 少 4ms 浏览器夹紧，不锁 60Hz/160Hz 显示器刷新率）
  let msgChannel = null;
  if (typeof MessageChannel === 'function') {
    msgChannel = new MessageChannel();
    msgChannel.port1.onmessage = () => {
      channelScheduled = false;
      if (!running || disposed || !isUncapped || activeMode !== FT_LOOP_MODES.CHANNEL_UNCAPPED) return;
      if (docObj?.hidden) { scheduleNextChannelOrRaf(); return; }
      stepOneChannelFrame();
      scheduleNextChannelOrRaf();
    };
  }

  function isHidden() {
    return Boolean(docObj?.hidden);
  }

  function flushStatsIfReady(now) {
    const elapsedMs = now - winStartTs;
    if (elapsedMs < statsWindowMs) return;
    let dFrames = winRenderedFrames;
    if (typeof getCompletedGpuFrames === 'function') {
      const curDone = Number(getCompletedGpuFrames()) || 0;
      dFrames = Math.max(0, curDone - winStartGpuDone);
      winStartGpuDone = curDone;
    }
    const fps = Number(((dFrames * 1000) / Math.max(1, elapsedMs)).toFixed(1));
    const presentFps = Number(((winPresentFrames * 1000) / Math.max(1, elapsedMs)).toFixed(1));
    const frameMs = fps > 0 ? Number((1000 / fps).toFixed(2)) : 0;
    lastStats = {
      fps, frameMs, presentFps, renderedFrames: dFrames, elapsedMs: Math.round(elapsedMs),
      uncapped: isUncapped, fpsCap: curFpsCap, thermalPacing: getThermalMode(), mode: activeMode,
    };
    winStartTs = now;
    winRenderedFrames = 0;
    winPresentFrames = 0;
    onStats1s?.(lastStats);
  }

  function clearPaceTimer() {
    if (paceTimerId) { clearTimeout(paceTimerId); paceTimerId = 0; }
  }

  function pumpOffscreen() {
    if (!running || disposed || pumpPaused || isHidden()) return 0;
    if (activeMode !== FT_LOOP_MODES.OFFSCREEN_PUMP) return 0;
    if (!isUncapped && curFpsCap <= 60) return 0; // VSync 60 档由 rAF 单拍驱动，0 丢弃离屏空烧帧
    const minIntervalMs = curFpsCap > 60 ? Math.max(1.5, (1000 / curFpsCap) - 0.22) : 0;
    let count = 0;
    const burstLimit = curFpsCap > 60 ? 1 : maxPumpBurst;
    while (count < burstLimit) {
      if (typeof canPumpMore === 'function' && !canPumpMore()) break;
      const now = nowFn();
      if (minIntervalMs > 0 && lastPumpSubmitTs > 0) {
        const remain = minIntervalMs - (now - lastPumpSubmitTs);
        if (remain > 0.25) {
          if (!paceTimerId) paceTimerId = setTimeout(() => { paceTimerId = 0; pumpOffscreen(); }, Math.ceil(remain));
          break;
        }
      }
      const dt = Math.min(maxDtSec, Math.max(0.0001, (now - prevStepTs) * 0.001));
      prevStepTs = now;
      const res = onRenderFrame(dt, now, { isOffscreenPump: true });
      if (res === false || (res && typeof res === 'object' && res.submitted === false)) break;
      lastPumpSubmitTs = now;
      winRenderedFrames += 1;
      count += 1;
    }
    return count;
  }

  function stepOneChannelFrame() {
    const now = nowFn();
    const dt = Math.min(maxDtSec, Math.max(0.0001, (now - prevStepTs) * 0.001));
    prevStepTs = now;
    const res = onRenderFrame(dt, now, { isOffscreenPump: false });
    if (res !== false && !(res && typeof res === 'object' && res.submitted === false)) {
      winRenderedFrames += 1;
    }
    if (now - lastPresentTs >= presentIntervalMs) {
      lastPresentTs = now;
      winPresentFrames += 1;
      onPresent?.(now);
      onUiOverlay?.(now);
      needsCompositorYield = true;
    }
    flushStatsIfReady(now);
  }

  function scheduleNextChannelOrRaf() {
    if (!running || disposed) return;
    if (isUncapped && activeMode === FT_LOOP_MODES.CHANNEL_UNCAPPED && msgChannel && !isHidden()) {
      // 每 15.5ms 向浏览器原生 rAF 主动让渡 1 拍，保障合成器上屏、键鼠事件与录屏永不饥饿
      if (needsCompositorYield) {
        needsCompositorYield = false;
        if (!rafId) rafId = rafFn(onRafTick);
        return;
      }
      if (!channelScheduled) {
        channelScheduled = true;
        msgChannel.port2.postMessage(0);
      }
      return;
    }
    if (!rafId) rafId = rafFn(onRafTick);
  }

  function onRafTick(ts) {
    rafId = 0;
    if (!running || disposed) return;
    const now = Number.isFinite(ts) ? ts : nowFn();
    if (isHidden()) {
      prevStepTs = now;
      prevRafTickTs = now;
      nextPacedRafTs = -Infinity;
      flushStatsIfReady(now);
      rafId = rafFn(onRafTick);
      return;
    }
    const rafDt = Number.isFinite(prevRafTickTs) ? Math.max(0, now - prevRafTickTs) : Infinity;
    prevRafTickTs = now;
    if (!isUncapped && curFpsCap > 0 && !(activeMode === FT_LOOP_MODES.OFFSCREEN_PUMP && curFpsCap > 60)) {
      const targetMs = 1000 / curFpsCap;
      if (Number.isFinite(nextPacedRafTs) && now < nextPacedRafTs - 1.6) {
        flushStatsIfReady(now);
        rafId = rafFn(onRafTick);
        return;
      }
      if (!Number.isFinite(nextPacedRafTs) || rafDt >= targetMs - 1.6 || now > nextPacedRafTs + targetMs) {
        nextPacedRafTs = now + targetMs;
      } else {
        nextPacedRafTs += targetMs;
      }
    }
    if (activeMode === FT_LOOP_MODES.OFFSCREEN_PUMP) {
      if (isUncapped || curFpsCap > 60) {
        pumpOffscreen();
        const effPresentMs = curFpsCap > 60 ? Math.min(presentIntervalMs, Math.max(7.8, (1000 / curFpsCap) - 0.3)) : presentIntervalMs;
        if (now - lastPresentTs >= effPresentMs) {
          lastPresentTs = now;
          winPresentFrames += 1;
          onPresent?.(now);
          onUiOverlay?.(now);
        }
      } else {
        stepOneChannelFrame();
      }
      flushStatsIfReady(now);
      rafId = rafFn(onRafTick);
      return;
    }
    if (isUncapped && activeMode === FT_LOOP_MODES.CHANNEL_UNCAPPED && msgChannel && !isHidden()) {
      scheduleNextChannelOrRaf();
      return;
    }
    stepOneChannelFrame();
    rafId = rafFn(onRafTick);
  }

  function resetFpsWindow() {
    const now = nowFn();
    winStartTs = now;
    prevStepTs = now;
    prevRafTickTs = -Infinity;
    nextPacedRafTs = -Infinity;
    winRenderedFrames = 0;
    winPresentFrames = 0;
    if (typeof getCompletedGpuFrames === 'function') winStartGpuDone = Number(getCompletedGpuFrames()) || 0;
  }

  function start() {
    if (disposed || running) return;
    running = true;
    resetFpsWindow();
    if (activeMode === FT_LOOP_MODES.OFFSCREEN_PUMP && isUncapped) pumpOffscreen();
    scheduleNextChannelOrRaf();
  }

  function stop() {
    running = false;
    clearPaceTimer();
    if (rafId) { cancelRafFn(rafId); rafId = 0; }
    channelScheduled = false;
  }

  function setFpsCap(nextCap) {
    const cleanCap = Number(nextCap) > 0 ? Math.max(15, Math.min(480, Math.round(Number(nextCap)))) : 0;
    if (cleanCap === curFpsCap && (cleanCap === 0) === isUncapped) return curFpsCap;
    curFpsCap = cleanCap;
    isUncapped = curFpsCap === 0;
    clearPaceTimer();
    lastPumpSubmitTs = 0;
    resetFpsWindow();
    if (running) {
      if (rafId) { cancelRafFn(rafId); rafId = 0; }
      if (activeMode === FT_LOOP_MODES.OFFSCREEN_PUMP && (isUncapped || curFpsCap > 60)) pumpOffscreen();
      scheduleNextChannelOrRaf();
    }
    return curFpsCap;
  }

  function setThermalPacing(pacingMode) {
    if (pacingMode === FT_THERMAL_PACING_MODES.VSYNC_60) return setFpsCap(60);
    if (pacingMode === FT_THERMAL_PACING_MODES.PACED_120) return setFpsCap(120);
    return setFpsCap(0);
  }

  function setUncapped(flag) {
    setFpsCap(flag ? 0 : 60);
  }

  const loopApi = {
    start,
    stop,
    notifyGpuFrameDone: () => pumpOffscreen(),
    setPumpPaused: (flag) => { pumpPaused = Boolean(flag); if (!pumpPaused && running) pumpOffscreen(); },
    setUncapped,
    setFpsCap,
    getFpsCap: () => curFpsCap,
    setThermalPacing,
    getThermalPacing: getThermalMode,
    isHighThermalLoad: ({ gpuMs = 0, fps = lastStats.fps, threshold = 0.85 } = {}) => {
      if (!isUncapped) return false;
      const g = Number(gpuMs) || 0;
      const f = Number(fps) || 0;
      return (g > 0 && f > 0 && (g * f) / 1000 >= threshold) || g >= 14.2;
    },
    isUncapped: () => isUncapped,
    isRunning: () => running,
    resetFpsWindow,
    getStats: () => ({ ...lastStats }),
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      globalThis.__ftUncappedLoops?.delete?.(loopApi);
      try { msgChannel?.port1?.close?.(); msgChannel?.port2?.close?.(); } catch (err) { console.debug?.('[UncappedLoop] close:', err?.message || err); }
      msgChannel = null;
    },
  };
  if (typeof globalThis !== 'undefined') {
    if (!globalThis.__ftUncappedLoops) globalThis.__ftUncappedLoops = new Set();
    globalThis.__ftUncappedLoops.add(loopApi);
  }
  return loopApi;
}
