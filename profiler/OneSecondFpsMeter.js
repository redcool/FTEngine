// OneSecondFpsMeter.js — 工业级 1 秒窗口真实帧数累加器 + 帧耗时/GPU 硅片耗时 min/avg/max 统计器（FTEngine v0.8.1.0 · <=95L）。
// 响应人类主理人要求：废除抖动 EMA，每满 1.0 秒精确输出该秒真实累计帧数（FPS）以及帧耗时（min/avg/max ms）与 GPU 硅片耗时（min/avg/max ms）。

export function createOneSecondFpsMeter({ windowMs = 1000, onReport = null } = {}) {
  const interval = Math.max(250, Number(windowMs) || 1000);
  let winStart = 0;
  let prevTs = 0;
  let frames = 0;
  let dtSum = 0;
  let dtMin = Infinity;
  let dtMax = 0;
  let gpuSamples = 0;
  let gpuSum = 0;
  let gpuMin = Infinity;
  let gpuMax = 0;

  let lastReport = {
    ready: false,
    fps: 0,
    framesInWindow: 0,
    windowElapsedMs: 0,
    frameMinMs: 0,
    frameAvgMs: 0,
    frameMaxMs: 0,
    gpuSamples: 0,
    gpuMinMs: 0,
    gpuAvgMs: 0,
    gpuMaxMs: 0,
  };

  function reset(nowTs = 0) {
    winStart = nowTs;
    prevTs = nowTs;
    frames = 0;
    dtSum = 0;
    dtMin = Infinity;
    dtMax = 0;
    gpuSamples = 0;
    gpuSum = 0;
    gpuMin = Infinity;
    gpuMax = 0;
  }

  /** 每帧调用一次（传 performance.now() 时间戳与可选单帧 GPU timer_query ms）；满 1 秒返回新快照，否则返回 null。 */
  function tick(nowTs, gpuMs = 0) {
    if (winStart === 0) {
      reset(nowTs);
      return null;
    }
    const dt = Math.max(0.01, nowTs - prevTs);
    prevTs = nowTs;
    frames += 1;
    dtSum += dt;
    if (dt < dtMin) dtMin = dt;
    if (dt > dtMax) dtMax = dt;

    if (gpuMs > 0 && Number.isFinite(gpuMs)) {
      gpuSamples += 1;
      gpuSum += gpuMs;
      if (gpuMs < gpuMin) gpuMin = gpuMs;
      if (gpuMs > gpuMax) gpuMax = gpuMs;
    }

    const elapsed = nowTs - winStart;
    if (elapsed < interval) return null;

    const fps = Number(((frames * 1000) / Math.max(1, elapsed)).toFixed(1));
    lastReport = {
      ready: true,
      fps,
      framesInWindow: frames,
      windowElapsedMs: Number(elapsed.toFixed(1)),
      frameMinMs: Number((dtMin === Infinity ? 0 : dtMin).toFixed(2)),
      frameAvgMs: Number((dtSum / Math.max(1, frames)).toFixed(2)),
      frameMaxMs: Number(dtMax.toFixed(2)),
      gpuSamples,
      gpuMinMs: Number((gpuSamples > 0 ? gpuMin : 0).toFixed(3)),
      gpuAvgMs: Number((gpuSamples > 0 ? gpuSum / gpuSamples : 0).toFixed(3)),
      gpuMaxMs: Number((gpuSamples > 0 ? gpuMax : 0).toFixed(3)),
    };
    reset(nowTs);
    onReport?.(lastReport);
    return lastReport;
  }

  return {
    tick,
    reset,
    get lastReport() { return lastReport; },
  };
}
