// FrameTimingTracker.js — L1 性能监控域零 GC 环形帧耗时与分位统计器（FTEngine v0.1.1.0 Stage R2）。
// 预分配 Float64Array 环形样本缓冲与排序暂存缓冲，每帧 recordFrameMs() / writeStatsInto() 严格 0 对象分配。

export function createFrameTimingTracker({ windowSize = 120 } = {}) {
  const capacity = Math.max(16, Math.min(600, Math.trunc(Number(windowSize) || 120)));
  const ring = new Float64Array(capacity);
  const scratch = new Float64Array(capacity);

  let writeIdx = 0;
  let sampleCount = 0;
  let sumMs = 0;
  let lastFrameMs = 0;
  let totalFrames = 0;

  function recordFrameMs(frameMs) {
    const ms = Math.max(0.001, Number.isFinite(Number(frameMs)) ? Number(frameMs) : 16.6667);
    if (sampleCount === capacity) {
      sumMs -= ring[writeIdx];
    } else {
      sampleCount += 1;
    }
    ring[writeIdx] = ms;
    sumMs += ms;
    writeIdx = (writeIdx + 1) % capacity;
    lastFrameMs = ms;
    totalFrames += 1;
  }

  function writeStatsInto(targetFrameTimeObj) {
    if (sampleCount === 0) {
      targetFrameTimeObj.avg = 0;
      targetFrameTimeObj.p95 = 0;
      targetFrameTimeObj.p99 = 0;
      return 0;
    }
    for (let i = 0; i < sampleCount; i += 1) {
      scratch[i] = ring[i];
    }
    // 仅对有效切片 [0..sampleCount) 原地插入/快速排序（TypedArray.subarray.sort 零额外堆分配）
    const activeSlice = scratch.subarray(0, sampleCount);
    activeSlice.sort();

    const avg = sumMs / sampleCount;
    const p95Idx = Math.min(sampleCount - 1, Math.floor(sampleCount * 0.95));
    const p99Idx = Math.min(sampleCount - 1, Math.floor(sampleCount * 0.99));

    targetFrameTimeObj.avg = Number(avg.toFixed(3));
    targetFrameTimeObj.p95 = Number(activeSlice[p95Idx].toFixed(3));
    targetFrameTimeObj.p99 = Number(activeSlice[p99Idx].toFixed(3));
    return avg > 1e-4 ? Number((1000 / avg).toFixed(2)) : 0;
  }

  function reset() {
    ring.fill(0);
    scratch.fill(0);
    writeIdx = 0;
    sampleCount = 0;
    sumMs = 0;
    lastFrameMs = 0;
    totalFrames = 0;
  }

  return {
    recordFrameMs,
    writeStatsInto,
    reset,
    get sampleCount() {
      return sampleCount;
    },
    get lastFrameMs() {
      return lastFrameMs;
    },
    get totalFrames() {
      return totalFrames;
    },
  };
}
