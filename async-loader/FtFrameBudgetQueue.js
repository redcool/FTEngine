// FtFrameBudgetQueue.js — 主线程 1.5ms/帧 + 4MB/帧硬预算分帧上传闸门（L1 零 DOM / 零 Three / Import Pure，<=150L）。
// 彻底根治解码完成后集中上传 GPU 纹理/Buffer 造成的主线程长帧冻结与掉帧尖峰。

const defaultNowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
const makeAbortErr = (msg) => { const e = new Error(msg); e.name = 'AbortError'; e.aborted = true; return e; };

/** 创建主线程每帧硬时间片 + 字节上限分帧上传队列。 */
export function createFtFrameBudgetQueue({
  budgetMs = 1.5, maxBytesPerFrame = 4 * 1024 * 1024, nowMs = defaultNowMs,
} = {}) {
  let frameBudgetMs = Math.max(0.1, Number(budgetMs) || 1.5);
  let frameMaxBytes = Math.max(4096, Math.trunc(Number(maxBytesPerFrame) || (4 * 1024 * 1024)));
  const queue = [];
  let seqCounter = 1, totalUploadedCount = 0, totalUploadedBytes = 0, totalCanceledCount = 0, totalFailedCount = 0;
  let lastFrameUploadMs = 0, maxFrameUploadMs = 0, lastFrameUploadedCount = 0, lastFrameUploadedBytes = 0, budgetStops = 0;
  let disposed = false;

  const sortQueue = () => queue.sort((a, b) => (a.priority - b.priority) || (b.score - a.score) || (a.seq - b.seq));

  function enqueue({ id = '', priority = 2, score = 0, byteLength = 0, estimatedMs = 0, uploadFn, signal = null } = {}) {
    if (disposed) return Promise.reject(new Error('FtFrameBudgetQueue is disposed'));
    if (typeof uploadFn !== 'function') return Promise.reject(new TypeError('FtFrameBudgetQueue.enqueue: uploadFn required'));
    if (signal?.aborted) { totalCanceledCount += 1; return Promise.reject(makeAbortErr('Upload aborted')); }
    return new Promise((resolve, reject) => {
      queue.push({
        id: String(id || `up_${seqCounter}`), seq: seqCounter++,
        priority: Math.max(0, Math.min(3, Math.trunc(Number(priority) || 0))),
        score: Number(score) || 0, byteLength: Math.max(0, Math.trunc(Number(byteLength) || 0)),
        estimatedMs: Math.max(0, Number(estimatedMs) || 0), uploadFn, signal, resolve, reject,
      });
      sortQueue();
    });
  }

  function cancel(id) {
    const key = String(id || '');
    let removed = 0;
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (queue[i].id === key) {
        const [item] = queue.splice(i, 1);
        totalCanceledCount += 1;
        item.reject(makeAbortErr(`Upload canceled: ${key}`));
        removed += 1;
      }
    }
    return removed;
  }

  function reprioritize(id, priority, score) {
    const key = String(id || '');
    let changed = false;
    for (let i = 0; i < queue.length; i += 1) {
      if (queue[i].id === key) {
        if (priority !== undefined) queue[i].priority = Math.max(0, Math.min(3, Math.trunc(Number(priority) || 0)));
        if (score !== undefined) queue[i].score = Number(score) || 0;
        changed = true;
      }
    }
    if (changed) sortQueue();
    return changed;
  }

  /** 在单帧内严格按 budgetMs 与 maxBytesPerFrame 分帧消化待上传任务，绝不冻结主线程。 */
  function pump(overrideBudgetMs = frameBudgetMs, overrideMaxBytes = frameMaxBytes) {
    if (disposed) return { uploadedCount: 0, uploadedBytes: 0, elapsedMs: 0, remainingCount: 0, budgetHit: false };
    const limitMs = Math.max(0.05, Number(overrideBudgetMs) || frameBudgetMs);
    const limitBytes = Math.max(1024, Math.trunc(Number(overrideMaxBytes) || frameMaxBytes));
    const t0 = nowMs();
    let uploadedCount = 0, uploadedBytes = 0, budgetHit = false;

    while (queue.length > 0) {
      const next = queue[0];
      const elapsedSoFar = Math.max(0, nowMs() - t0);
      if (uploadedCount > 0 && (elapsedSoFar + next.estimatedMs > limitMs || uploadedBytes + next.byteLength > limitBytes)) {
        budgetHit = true; budgetStops += 1; break;
      }
      queue.shift();
      if (next.signal?.aborted) { totalCanceledCount += 1; next.reject(makeAbortErr('Upload aborted')); continue; }
      try {
        const result = next.uploadFn();
        uploadedCount += 1; uploadedBytes += next.byteLength;
        totalUploadedCount += 1; totalUploadedBytes += next.byteLength;
        next.resolve(result);
      } catch (err) {
        totalFailedCount += 1; next.reject(err);
      }
      if (queue.length > 0 && (Math.max(0, nowMs() - t0) >= limitMs || uploadedBytes >= limitBytes)) {
        budgetHit = true; budgetStops += 1; break;
      }
    }

    const elapsedMs = Number(Math.max(0, nowMs() - t0).toFixed(4));
    lastFrameUploadMs = elapsedMs;
    if (elapsedMs > maxFrameUploadMs) maxFrameUploadMs = elapsedMs;
    lastFrameUploadedCount = uploadedCount; lastFrameUploadedBytes = uploadedBytes;
    return { uploadedCount, uploadedBytes, elapsedMs, remainingCount: queue.length, budgetHit };
  }

  function setBudget({ budgetMs: nextMs, maxBytesPerFrame: nextBytes } = {}) {
    if (Number.isFinite(Number(nextMs)) && Number(nextMs) > 0) frameBudgetMs = Number(nextMs);
    if (Number.isFinite(Number(nextBytes)) && Number(nextBytes) >= 4096) frameMaxBytes = Math.trunc(Number(nextBytes));
  }

  function getStats() {
    let pendingBytes = 0;
    for (let i = 0; i < queue.length; i += 1) pendingBytes += queue[i].byteLength;
    return {
      budgetMs: frameBudgetMs, maxBytesPerFrame: frameMaxBytes,
      pendingCount: queue.length, pendingBytes,
      totalUploadedCount, totalUploadedBytes, totalCanceledCount, totalFailedCount,
      lastFrameUploadMs, maxFrameUploadMs, lastFrameUploadedCount, lastFrameUploadedBytes, budgetStops, disposed,
    };
  }

  function dispose() {
    disposed = true;
    while (queue.length > 0) { totalCanceledCount += 1; queue.shift().reject(makeAbortErr('Upload queue disposed')); }
  }

  return { enqueue, cancel, reprioritize, pump, setBudget, getStats, dispose };
}
