// FtAsyncWorkerPool.js — 可配置 2~4 并发真 Web Worker 零拷贝解码池 + 无 Worker 环境无缝降级通道（L1 零 DOM / 零 Three，<=240L）。

import { runAsyncDecodeTask } from './FtAsyncDecodeWorker.js';

function makeAbortError(reason = 'aborted') {
  const err = new Error(`FtAsyncWorkerPool aborted: ${reason}`);
  err.name = 'AbortError';
  err.aborted = true;
  return err;
}

function defaultWorkerCount() {
  const hc = typeof navigator !== 'undefined' ? Number(navigator.hardwareConcurrency || 4) : 2;
  return Math.max(2, Math.min(4, Math.floor(hc / 2) || 2));
}

function resolveWorkerTaskUrl(rawUrl, baseHref = globalThis.location?.href || '') {
  const u = String(rawUrl || '').trim();
  if (!u || /^(?:https?:|blob:|data:)/i.test(u) || !baseHref) return u;
  try { return new URL(u, baseHref).href; } catch (err) { console.debug?.('[FtAsyncWorkerPool] url resolve:', err?.message || err); return u; }
}

/**
 * 创建 2~4 并发真 Web Worker 零拷贝解码池（无 Worker 环境或 forceFallback 时自动走微任务降级，接口 100% 一致）。
 */
export function createFtAsyncWorkerPool({
  concurrency = defaultWorkerCount(),
  forceFallback = false,
  workerFactory = null,
  fetchImpl = null,
  createImageBitmapImpl = null,
  baseUrl = '',
} = {}) {
  const maxWorkers = Math.max(1, Math.min(8, Math.trunc(Number(concurrency) || 2)));
  const canUseRealWorker = !forceFallback && (typeof workerFactory === 'function' || typeof Worker === 'function');
  const workers = [];
  const idleSlots = [];
  const pendingJobs = [];
  const inflightByJobId = new Map();

  let mode = canUseRealWorker ? 'worker' : 'fallback';
  let nextJobId = 1;
  let activeJobs = 0;
  let completedJobs = 0;
  let canceledJobs = 0;
  let failedJobs = 0;
  let totalBytesDecoded = 0;
  let zeroCopyTransferCount = 0;
  let disposed = false;

  function initWorkersIfNeeded() {
    if (mode !== 'worker' || workers.length > 0 || disposed) return;
    try {
      for (let i = 0; i < maxWorkers; i += 1) {
        const w = typeof workerFactory === 'function'
          ? workerFactory(i)
          : new Worker(new URL('./FtAsyncDecodeWorker.js', import.meta.url), { type: 'module' });
        const slot = { index: i, worker: w, currentJobId: 0 };
        w.onmessage = (ev) => handleWorkerReply(slot, ev?.data || {});
        w.onerror = (err) => handleWorkerError(slot, err);
        workers.push(slot);
        idleSlots.push(slot);
      }
    } catch (err) {
      for (const s of workers) { try { s.worker?.terminate?.(); } catch (e) { void e; } }
      workers.length = 0;
      idleSlots.length = 0;
      mode = 'fallback';
      console.debug?.('[FtAsyncWorkerPool] Worker init fallback:', err?.message || err);
    }
  }

  function finishJob(job, { ok, value, error, aborted, status, transferredCount = 0 }) {
    if (job.settled) return;
    job.settled = true;
    inflightByJobId.delete(job.jobId);
    job.abortCleanup?.();
    activeJobs = Math.max(0, activeJobs - 1);
    if (ok) {
      completedJobs += 1;
      totalBytesDecoded += Number(value?.byteLength || 0);
      zeroCopyTransferCount += Number(transferredCount || 0);
      job.resolve(value);
    } else if (aborted) {
      canceledJobs += 1;
      job.reject(makeAbortError(error || 'canceled'));
    } else {
      failedJobs += 1;
      const e = new Error(error || 'Worker decode failed');
      if (status) e.status = status;
      job.reject(e);
    }
    pumpNext();
  }

  function handleWorkerReply(slot, msg) {
    const job = inflightByJobId.get(msg.jobId);
    slot.currentJobId = 0;
    if (!disposed && !idleSlots.includes(slot)) idleSlots.push(slot);
    if (!job) { pumpNext(); return; }
    finishJob(job, msg);
  }

  function handleWorkerError(slot, err) {
    const job = inflightByJobId.get(slot.currentJobId);
    slot.currentJobId = 0;
    if (!disposed && !idleSlots.includes(slot)) idleSlots.push(slot);
    if (job) finishJob(job, { ok: false, error: err?.message || 'Worker runtime error' });
    else pumpNext();
  }

  function dispatchFallbackJob(job) {
    const ac = new AbortController();
    job.fallbackAbort = ac;
    if (job.signal?.aborted) { finishJob(job, { ok: false, aborted: true, error: 'pre-aborted' }); return; }
    Promise.resolve().then(async () => {
      try {
        const res = await runAsyncDecodeTask(job.task, {
          fetchImpl: fetchImpl || globalThis.fetch,
          createImageBitmapImpl: createImageBitmapImpl || globalThis.createImageBitmap,
          signal: ac.signal,
        });
        finishJob(job, { ok: true, value: res.value, transferredCount: res.transferables.length });
      } catch (err) {
        finishJob(job, {
          ok: false,
          aborted: Boolean(err?.aborted || err?.name === 'AbortError' || ac.signal.aborted),
          status: Number(err?.status || 0),
          error: String(err?.message || err),
        });
      }
    });
  }

  function pumpNext() {
    if (disposed) return;
    if (mode === 'worker') {
      initWorkersIfNeeded();
      if (mode === 'worker') {
        while (idleSlots.length > 0 && pendingJobs.length > 0) {
          const job = pendingJobs.shift();
          if (job.settled || job.signal?.aborted) {
            if (!job.settled) { job.settled = true; canceledJobs += 1; job.abortCleanup?.(); job.reject(makeAbortError('aborted-in-queue')); }
            continue;
          }
          const slot = idleSlots.shift();
          slot.currentJobId = job.jobId;
          job.slot = slot;
          activeJobs += 1;
          inflightByJobId.set(job.jobId, job);
          const xfer = job.task.rawBytes instanceof ArrayBuffer && job.task.rawBytes.byteLength > 0 ? [job.task.rawBytes] : [];
          const normalizedTask = job.task?.url ? { ...job.task, url: resolveWorkerTaskUrl(job.task.url, baseUrl || globalThis.location?.href || '') } : job.task;
          slot.worker.postMessage({ cmd: 'run', jobId: job.jobId, task: normalizedTask }, xfer);
        }
        return;
      }
    }
    while (activeJobs < maxWorkers && pendingJobs.length > 0) {
      const job = pendingJobs.shift();
      if (job.settled || job.signal?.aborted) {
        if (!job.settled) { job.settled = true; canceledJobs += 1; job.abortCleanup?.(); job.reject(makeAbortError('aborted-in-queue')); }
        continue;
      }
      activeJobs += 1;
      inflightByJobId.set(job.jobId, job);
      dispatchFallbackJob(job);
    }
  }

  function cancelJob(jobId) {
    const qIdx = pendingJobs.findIndex((j) => j.jobId === jobId);
    if (qIdx >= 0) {
      const [job] = pendingJobs.splice(qIdx, 1);
      if (!job.settled) { job.settled = true; canceledJobs += 1; job.abortCleanup?.(); job.reject(makeAbortError('canceled')); }
      return true;
    }
    const inflight = inflightByJobId.get(jobId);
    if (!inflight || inflight.settled) return false;
    if (inflight.slot?.worker) inflight.slot.worker.postMessage({ cmd: 'cancel', jobId });
    if (inflight.fallbackAbort) inflight.fallbackAbort.abort();
    return true;
  }

  /** 提交一项离主线程拉取+解码作业，返回 { jobId, promise, cancel }。 */
  function submit(task, { signal = null } = {}) {
    if (disposed) return { jobId: 0, promise: Promise.reject(new Error('FtAsyncWorkerPool is disposed')), cancel: () => false };
    const jobId = nextJobId++;
    let resolveFn, rejectFn;
    const promise = new Promise((res, rej) => { resolveFn = res; rejectFn = rej; });
    const job = { jobId, task, signal, resolve: resolveFn, reject: rejectFn, settled: false, slot: null, fallbackAbort: null, abortCleanup: null };
    if (signal) {
      if (signal.aborted) {
        canceledJobs += 1;
        return { jobId, promise: Promise.reject(makeAbortError('already-aborted')), cancel: () => false };
      }
      const onAbort = () => cancelJob(jobId);
      signal.addEventListener('abort', onAbort, { once: true });
      job.abortCleanup = () => signal.removeEventListener('abort', onAbort);
    }
    pendingJobs.push(job);
    pumpNext();
    return { jobId, promise, cancel: () => cancelJob(jobId) };
  }

  function getStats() {
    return {
      mode, concurrency: maxWorkers, spawnedWorkers: workers.length,
      activeJobs, activeWorkers: activeJobs, pendingJobs: pendingJobs.length,
      completedJobs, canceledJobs, failedJobs,
      totalBytesDecoded, zeroCopyTransferCount, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    while (pendingJobs.length > 0) {
      const j = pendingJobs.shift();
      if (!j.settled) { j.settled = true; canceledJobs += 1; j.abortCleanup?.(); j.reject(makeAbortError('disposed')); }
    }
    for (const j of Array.from(inflightByJobId.values())) {
      if (j.fallbackAbort) j.fallbackAbort.abort();
      if (!j.settled) { j.settled = true; canceledJobs += 1; j.abortCleanup?.(); j.reject(makeAbortError('disposed')); }
    }
    inflightByJobId.clear();
    activeJobs = 0;
    for (const s of workers) { try { s.worker?.terminate?.(); } catch (e) { void e; } }
    workers.length = 0;
    idleSlots.length = 0;
  }

  return { submit, cancelJob, getStats, dispose };
}
