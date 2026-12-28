// FtUncappedFrameLoop.js — 全引擎通用无锁帧调度器（统一破除 60Hz/120Hz/160Hz 显示器 rAF 锁 + 60Hz UI/上屏节流 + 1s 真实完成帧 FPS 统计，L0 foundation/render-pipeline · <=250L）。
// 零 Three.js / 零 DOM 强依赖：一套调度器同时覆盖 WebGPU 离屏队列泵（offscreen_pump）与 WebGL2/Three.js 零延迟通道泵（channel_uncapped），彻底告别每个 Demo 重复踩 160Hz 锁与假帧率坑！

export const FT_LOOP_MODES = Object.freeze({
  OFFSCREEN_PUMP: 'offscreen_pump',
  CHANNEL_UNCAPPED: 'channel_uncapped',
  VSYNC_RAF: 'vsync_raf',
});

/** 创建通用无锁主循环与 1s 真实 FPS 统计器。 */
export function createFtUncappedFrameLoop({
  mode = FT_LOOP_MODES.OFFSCREEN_PUMP,
  uncapped = true,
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
  let isUncapped = Boolean(uncapped);
  let running = false;
  let pumpPaused = false;
  let disposed = false;
  let rafId = 0;
  let channelScheduled = false;
  let prevStepTs = nowFn();
  let lastPresentTs = 0;
  let needsCompositorYield = false;
  let winStartTs = prevStepTs;
  let winRenderedFrames = 0;
  let winPresentFrames = 0;
  let winStartGpuDone = typeof getCompletedGpuFrames === 'function' ? (Number(getCompletedGpuFrames()) || 0) : 0;
  let lastStats = { fps: 0, frameMs: 0, presentFps: 0, renderedFrames: 0, elapsedMs: 0, uncapped: isUncapped, mode: activeMode };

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
    lastStats = { fps, frameMs, presentFps, renderedFrames: dFrames, elapsedMs: Math.round(elapsedMs), uncapped: isUncapped, mode: activeMode };
    winStartTs = now;
    winRenderedFrames = 0;
    winPresentFrames = 0;
    onStats1s?.(lastStats);
  }

  function pumpOffscreen() {
    if (!running || disposed || pumpPaused || isHidden()) return 0;
    if (activeMode !== FT_LOOP_MODES.OFFSCREEN_PUMP || !isUncapped) return 0;
    let count = 0;
    while (count < maxPumpBurst) {
      if (typeof canPumpMore === 'function' && !canPumpMore()) break;
      const now = nowFn();
      const dt = Math.min(maxDtSec, Math.max(0.0001, (now - prevStepTs) * 0.001));
      prevStepTs = now;
      const res = onRenderFrame(dt, now, { isOffscreenPump: true });
      if (res === false || (res && typeof res === 'object' && res.submitted === false)) break;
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
    if (activeMode === FT_LOOP_MODES.OFFSCREEN_PUMP) {
      if (isUncapped) {
        pumpOffscreen();
        if (now - lastPresentTs >= presentIntervalMs) {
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
    if (rafId) { cancelRafFn(rafId); rafId = 0; }
    channelScheduled = false;
  }

  function setUncapped(flag) {
    const next = Boolean(flag);
    if (next === isUncapped) return;
    isUncapped = next;
    resetFpsWindow();
    if (running) {
      if (rafId) { cancelRafFn(rafId); rafId = 0; }
      scheduleNextChannelOrRaf();
    }
  }

  const loopApi = {
    start,
    stop,
    notifyGpuFrameDone: () => pumpOffscreen(),
    setPumpPaused: (flag) => { pumpPaused = Boolean(flag); if (!pumpPaused && running) pumpOffscreen(); },
    setUncapped,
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
