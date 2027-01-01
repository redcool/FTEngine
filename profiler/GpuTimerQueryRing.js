// GpuTimerQueryRing.js — L1 WebGL2 EXT_disjoint_timer_query_webgl2 异步非阻塞 GPU 耗时环形查询池（FTEngine v0.4.3.0 · 决策 #67 · <=250L）。
// 硬红线：严禁调用 gl.finish() / gl.flush() 或任何同步回读；无扩展或无头环境诚实降级为 'cpu_estimate'。

export const GPU_TIME_SOURCES = Object.freeze({
  TIMER_QUERY: 'timer_query',
  CPU_ESTIMATE: 'cpu_estimate',
});

function sanitizeMs(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * 创建 WebGL2 非阻塞 GPU 帧耗时环形查询器（ringSize 默认 4 槽，避免管线停顿）。
 */
export function createGpuTimerQueryRing({ gl = null, ringSize = 4 } = {}) {
  const capacity = Math.max(2, Math.min(8, Math.trunc(Number(ringSize) || 4)));
  let boundGl = null;
  let ext = null;
  let queries = [];
  let pendingQueue = [];
  let activeQuery = null;
  let lastGpuMs = 0;
  let source = GPU_TIME_SOURCES.CPU_ESTIMATE;
  let disjointCount = 0;
  let completedSamples = 0;
  let disposed = false;

  function releaseQueries() {
    if (boundGl && typeof boundGl.deleteQuery === 'function') {
      for (let i = 0; i < queries.length; i += 1) {
        try { boundGl.deleteQuery(queries[i]); } catch (err) { void err; }
      }
    }
    queries = [];
    pendingQueue = [];
    activeQuery = null;
  }

  function bindGl(nextGl) {
    if (disposed) return false;
    if (nextGl === boundGl && boundGl !== null) return source === GPU_TIME_SOURCES.TIMER_QUERY;
    releaseQueries();
    boundGl = nextGl || null;
    ext = null;
    source = GPU_TIME_SOURCES.CPU_ESTIMATE;

    if (
      boundGl &&
      typeof boundGl.getExtension === 'function' &&
      typeof boundGl.createQuery === 'function' &&
      typeof boundGl.beginQuery === 'function' &&
      typeof boundGl.endQuery === 'function' &&
      typeof boundGl.getQueryParameter === 'function'
    ) {
      const candidate = boundGl.getExtension('EXT_disjoint_timer_query_webgl2');
      if (candidate && candidate.TIME_ELAPSED_EXT !== undefined) {
        ext = candidate;
        for (let i = 0; i < capacity; i += 1) {
          const q = boundGl.createQuery();
          if (q) queries.push(q);
        }
        if (queries.length > 0) {
          source = GPU_TIME_SOURCES.TIMER_QUERY;
          return true;
        }
      }
    }
    return false;
  }

  if (gl) bindGl(gl);

  function pollCompletedMs() {
    if (disposed || source !== GPU_TIME_SOURCES.TIMER_QUERY || !boundGl || !ext) {
      return lastGpuMs;
    }
    let disjoint = false;
    if (ext.GPU_DISJOINT_EXT !== undefined && typeof boundGl.getParameter === 'function') {
      try { disjoint = Boolean(boundGl.getParameter(ext.GPU_DISJOINT_EXT)); } catch (err) { void err; }
    }
    if (disjoint) {
      disjointCount += 1;
      // 驱动时钟跳变时丢弃在途查询结果，绝不阻塞
      pendingQueue.length = 0;
      return lastGpuMs;
    }

    const availEnum = boundGl.QUERY_RESULT_AVAILABLE;
    const resEnum = boundGl.QUERY_RESULT;
    while (pendingQueue.length > 0) {
      const oldest = pendingQueue[0];
      let available = false;
      try { available = Boolean(boundGl.getQueryParameter(oldest, availEnum)); } catch { available = false; }
      if (!available) break;
      pendingQueue.shift();
      try {
        const ns = Number(boundGl.getQueryParameter(oldest, resEnum));
        if (Number.isFinite(ns) && ns >= 0) {
          lastGpuMs = Number((ns * 1e-6).toFixed(4));
          completedSamples += 1;
        }
      } catch (err) { void err; }
    }
    return lastGpuMs;
  }

  function beginFrameQuery() {
    if (disposed || source !== GPU_TIME_SOURCES.TIMER_QUERY || !boundGl || !ext || activeQuery) return false;
    pollCompletedMs();
    for (let i = 0; i < queries.length; i += 1) {
      const q = queries[i];
      if (!pendingQueue.includes(q)) {
        try {
          boundGl.beginQuery(ext.TIME_ELAPSED_EXT, q);
          activeQuery = q;
          return true;
        } catch {
          return false;
        }
      }
    }
    return false;
  }

  function endFrameQuery() {
    if (disposed || !activeQuery || !boundGl || !ext) return false;
    try {
      boundGl.endQuery(ext.TIME_ELAPSED_EXT);
      pendingQueue.push(activeQuery);
      activeQuery = null;
      return true;
    } catch {
      activeQuery = null;
      return false;
    }
  }

  function recordCpuEstimateMs(ms) {
    if (disposed) return lastGpuMs;
    if (source !== GPU_TIME_SOURCES.TIMER_QUERY || completedSamples === 0) {
      lastGpuMs = Number(sanitizeMs(ms, lastGpuMs).toFixed(4));
    }
    return lastGpuMs;
  }

  function reset() {
    pendingQueue.length = 0;
    activeQuery = null;
    lastGpuMs = 0;
    disjointCount = 0;
    completedSamples = 0;
  }

  function getState() {
    return {
      source,
      supported: source === GPU_TIME_SOURCES.TIMER_QUERY,
      lastGpuMs,
      ringSize: queries.length || capacity,
      inFlightQueries: pendingQueue.length,
      completedSamples,
      disjointCount,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    releaseQueries();
    boundGl = null;
    ext = null;
  }

  return {
    get source() { return source; },
    get lastGpuMs() { return lastGpuMs; },
    bindGl,
    beginFrameQuery,
    endFrameQuery,
    pollCompletedMs,
    recordCpuEstimateMs,
    reset,
    getState,
    dispose,
  };
}
