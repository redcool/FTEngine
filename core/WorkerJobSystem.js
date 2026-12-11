// WorkerJobSystem.js — L1 核心层多线程纯 Transferable 作业池调度器（FTEngine v0.1.1.0 Stage R2）。
// 绝对红线（圆桌 M-20261211-001 §4.2）：
//   1. 严格仅依赖标准 Transferable ArrayBuffer 归还池，零 SharedArrayBuffer / COOP / COEP 依赖；
//   2. Worker 脚本 100% 纯相对路径 ESM，严禁 bare specifier（如 'three'）；
//   3. new Worker(new URL('./WorkerJobPoolWorker.js', import.meta.url), { type: 'module' }) 统一 try/catch，
//      在 Node / file:// / 受限浏览器环境无缝降级为主线程时间片执行（workerMode: 'worker' | 'main_fallback'）；
//   4. 原生支持 AbortToken 取消在途/排队任务并自动归还 Transferable 缓冲。

import { runBuiltinTask } from './WorkerJobPoolWorker.js';

export const WORKER_MODES = Object.freeze({
  WORKER: 'worker',
  MAIN_FALLBACK: 'main_fallback',
});

export const WORKER_JOB_PRIORITIES = Object.freeze({
  CRITICAL: 0,
  HIGH: 1,
  NORMAL: 2,
  LOW: 3,
});

/**
 * 创建轻量可取消令牌（供 WorkerJobSystem 与 AssetStreamingScheduler 共用）。
 */
export function createAbortToken() {
  let aborted = false;
  let reason = null;
  const listeners = new Set();

  return {
    get aborted() {
      return aborted;
    },
    get reason() {
      return reason;
    },
    abort(abortReason = 'aborted') {
      if (aborted) return false;
      aborted = true;
      reason = String(abortReason || 'aborted');
      for (const fn of listeners) {
        try {
          fn(reason);
        } catch {}
      }
      listeners.clear();
      return true;
    },
    onAbort(fn) {
      if (typeof fn !== 'function') return () => {};
      if (aborted) {
        fn(reason);
        return () => {};
      }
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * 创建标准 Transferable ArrayBuffer 归还池（零 SAB、零 GC 抖动）。
 */
export function createTransferableBufferPool({ maxBuffersPerBucket = 16 } = {}) {
  /** @type {Map<number, ArrayBuffer[]>} */
  const buckets = new Map();
  let acquiredCount = 0;
  let recycledCount = 0;
  let allocatedCount = 0;

  function acquire(byteLength) {
    const size = Math.max(16, Math.ceil(Number(byteLength) || 16));
    acquiredCount += 1;
    const list = buckets.get(size);
    if (list && list.length > 0) {
      recycledCount += 1;
      return list.pop();
    }
    allocatedCount += 1;
    return new ArrayBuffer(size);
  }

  function release(buffer) {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) return false;
    const size = buffer.byteLength;
    let list = buckets.get(size);
    if (!list) {
      list = [];
      buckets.set(size, list);
    }
    if (list.length >= maxBuffersPerBucket) return false;
    list.push(buffer);
    return true;
  }

  function clear() {
    buckets.clear();
  }

  function getStats() {
    let pooledBuffers = 0;
    let pooledBytes = 0;
    for (const [size, list] of buckets.entries()) {
      pooledBuffers += list.length;
      pooledBytes += size * list.length;
    }
    return {
      acquiredCount,
      recycledCount,
      allocatedCount,
      pooledBuffers,
      pooledBytes,
    };
  }

  return { acquire, release, clear, getStats };
}

/**
 * 创建跨平台多线程 WorkerJobSystem（浏览器优先 Module Worker，Node/file:// 自动回退主线程分片）。
 */
export function createWorkerJobSystem({
  maxWorkers = null,
  forceMainThreadFallback = false,
  workerUrl = null,
  mainThreadSliceBudgetMs = 2.5,
} = {}) {
  const hwConcurrency = typeof navigator !== 'undefined' && Number.isFinite(Number(navigator.hardwareConcurrency))
    ? Number(navigator.hardwareConcurrency)
    : 2;
  const desiredCount = maxWorkers !== null && maxWorkers !== undefined
    ? Math.max(1, Math.min(8, Math.trunc(Number(maxWorkers) || 1)))
    : Math.max(1, Math.min(4, hwConcurrency - 1));

  const bufferPool = createTransferableBufferPool();
  const customHandlers = new Map();
  /** @type {Array<{ id: number, taskType: string, payload: any, transferables: ArrayBuffer[], priority: number, abortToken: any, resolve: Function, reject: Function, enqueuedAt: number }>} */
  const queue = [];
  /** @type {Array<{ worker: any, busy: boolean, activeJob: any }>} */
  const slots = [];

  let workerMode = WORKER_MODES.MAIN_FALLBACK;
  let fallbackReason = 'main_fallback_requested';
  let nextJobId = 1;
  let completedJobs = 0;
  let canceledJobs = 0;
  let failedJobs = 0;
  let disposed = false;

  const canTryBrowserWorker =
    !forceMainThreadFallback &&
    typeof Worker === 'function' &&
    typeof window !== 'undefined' &&
    typeof location !== 'undefined' &&
    location.protocol !== 'file:';

  if (canTryBrowserWorker) {
    try {
      const scriptUrl = workerUrl || new URL('./WorkerJobPoolWorker.js', import.meta.url);
      for (let i = 0; i < desiredCount; i += 1) {
        const w = new Worker(scriptUrl, { type: 'module' });
        const slot = { worker: w, busy: false, activeJob: null };
        w.onmessage = (ev) => handleWorkerMessage(slot, ev.data);
        w.onerror = (err) => handleWorkerError(slot, err);
        slots.push(slot);
      }
      workerMode = WORKER_MODES.WORKER;
      fallbackReason = null;
    } catch (err) {
      // 任何创建失败立即安全清理并回退主线程
      for (const s of slots) {
        try { s.worker.terminate(); } catch {}
      }
      slots.length = 0;
      workerMode = WORKER_MODES.MAIN_FALLBACK;
      fallbackReason = String(err?.message || 'worker_init_failed');
    }
  } else if (!forceMainThreadFallback) {
    fallbackReason = typeof Worker !== 'function' ? 'no_web_worker_api' : 'restricted_origin_or_node';
  }

  function registerMainFallbackHandler(taskType, handlerFn) {
    if (typeof handlerFn !== 'function') throw new Error('handlerFn 必须为函数');
    customHandlers.set(String(taskType), handlerFn);
  }

  function returnTransferablesToPool(transferables, value = null) {
    if (Array.isArray(transferables)) {
      for (let i = 0; i < transferables.length; i += 1) {
        if (transferables[i] instanceof ArrayBuffer && transferables[i].byteLength > 0) {
          bufferPool.release(transferables[i]);
        }
      }
    }
    if (value?.returnedBuffer instanceof ArrayBuffer && value.returnedBuffer.byteLength > 0) {
      bufferPool.release(value.returnedBuffer);
    }
    if (value?.decodedBuffer instanceof ArrayBuffer && value.decodedBuffer.byteLength > 0) {
      bufferPool.release(value.decodedBuffer);
    }
  }

  function handleWorkerMessage(slot, msg) {
    const job = slot.activeJob;
    slot.busy = false;
    slot.activeJob = null;
    if (job) {
      if (job.abortToken?.aborted) {
        canceledJobs += 1;
        returnTransferablesToPool([], msg?.value);
        job.reject(createAbortError(job.abortToken.reason));
      } else if (msg?.ok) {
        completedJobs += 1;
        job.resolve(msg.value);
      } else {
        failedJobs += 1;
        job.reject(new Error(msg?.error || 'worker_job_failed'));
      }
    }
    pumpQueue();
  }

  function handleWorkerError(slot, err) {
    const job = slot.activeJob;
    slot.busy = false;
    slot.activeJob = null;
    if (job) {
      failedJobs += 1;
      job.reject(new Error(err?.message || 'worker_runtime_error'));
    }
    pumpQueue();
  }

  function createAbortError(reason) {
    const err = new Error(`WorkerJob aborted: ${reason || 'aborted'}`);
    err.name = 'AbortError';
    err.aborted = true;
    return err;
  }

  let fallbackDrainScheduled = false;
  function scheduleFallbackDrain() {
    if (fallbackDrainScheduled || disposed || queue.length === 0) return;
    fallbackDrainScheduled = true;
    const runner = () => {
      fallbackDrainScheduled = false;
      drainMainThreadSlice(mainThreadSliceBudgetMs);
      if (queue.length > 0 && !disposed) scheduleFallbackDrain();
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(runner);
    else Promise.resolve().then(runner);
  }

  function drainMainThreadSlice(budgetMs = mainThreadSliceBudgetMs) {
    if (disposed) return 0;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let executed = 0;
    while (queue.length > 0) {
      const job = queue.shift();
      if (job.abortToken?.aborted) {
        canceledJobs += 1;
        returnTransferablesToPool(job.transferables);
        job.reject(createAbortError(job.abortToken.reason));
        continue;
      }
      try {
        const customFn = customHandlers.get(job.taskType);
        const result = customFn
          ? customFn(job.payload, job.abortToken)
          : runBuiltinTask(job.taskType, job.payload).value;
        if (job.abortToken?.aborted) {
          canceledJobs += 1;
          returnTransferablesToPool(job.transferables, result);
          job.reject(createAbortError(job.abortToken.reason));
        } else {
          completedJobs += 1;
          job.resolve(result);
        }
      } catch (err) {
        failedJobs += 1;
        job.reject(err);
      }
      executed += 1;
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      if (elapsed >= budgetMs) break;
    }
    return executed;
  }

  function pumpQueue() {
    if (disposed || queue.length === 0) return;
    if (workerMode === WORKER_MODES.WORKER && slots.length > 0) {
      for (let i = 0; i < slots.length && queue.length > 0; i += 1) {
        const slot = slots[i];
        if (slot.busy) continue;
        // 若存在自定义仅主线程回调，直接交由主线程执行
        if (customHandlers.has(queue[0].taskType)) {
          scheduleFallbackDrain();
          continue;
        }
        const job = queue.shift();
        if (job.abortToken?.aborted) {
          canceledJobs += 1;
          returnTransferablesToPool(job.transferables);
          job.reject(createAbortError(job.abortToken.reason));
          i -= 1;
          continue;
        }
        slot.busy = true;
        slot.activeJob = job;
        slot.worker.postMessage(
          { jobId: job.id, taskType: job.taskType, payload: job.payload },
          job.transferables
        );
      }
    } else {
      scheduleFallbackDrain();
    }
  }

  function enqueue(
    taskType,
    payload = null,
    {
      priority = WORKER_JOB_PRIORITIES.NORMAL,
      transferables = [],
      abortToken = null,
    } = {}
  ) {
    if (disposed) {
      return Promise.reject(new Error('WorkerJobSystem 已销毁'));
    }
    const cleanTransferables = Array.isArray(transferables)
      ? transferables.filter((b) => b instanceof ArrayBuffer && b.byteLength > 0)
      : [];

    if (abortToken?.aborted) {
      canceledJobs += 1;
      returnTransferablesToPool(cleanTransferables);
      return Promise.reject(createAbortError(abortToken.reason));
    }

    return new Promise((resolve, reject) => {
      const job = {
        id: nextJobId++,
        taskType: String(taskType || 'echo'),
        payload,
        transferables: cleanTransferables,
        priority: Number.isFinite(Number(priority)) ? Number(priority) : WORKER_JOB_PRIORITIES.NORMAL,
        abortToken,
        resolve,
        reject,
        enqueuedAt: Date.now(),
      };
      queue.push(job);
      queue.sort((a, b) => (a.priority - b.priority) || (a.id - b.id));

      if (abortToken && typeof abortToken.onAbort === 'function') {
        abortToken.onAbort((reason) => {
          const idx = queue.indexOf(job);
          if (idx >= 0) {
            queue.splice(idx, 1);
            canceledJobs += 1;
            returnTransferablesToPool(job.transferables);
            job.reject(createAbortError(reason));
          }
        });
      }

      pumpQueue();
    });
  }

  function getDiagnostics() {
    let busyWorkers = 0;
    for (let i = 0; i < slots.length; i += 1) {
      if (slots[i].busy) busyWorkers += 1;
    }
    return {
      workerMode,
      fallbackReason,
      usesSharedArrayBuffer: false,
      workerCount: slots.length,
      busyWorkers,
      queuedJobs: queue.length,
      completedJobs,
      canceledJobs,
      failedJobs,
      bufferPool: bufferPool.getStats(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    while (queue.length > 0) {
      const job = queue.shift();
      canceledJobs += 1;
      returnTransferablesToPool(job.transferables);
      job.reject(createAbortError('disposed'));
    }
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      try { slot.worker.terminate(); } catch {}
      if (slot.activeJob) {
        canceledJobs += 1;
        slot.activeJob.reject(createAbortError('disposed'));
      }
    }
    slots.length = 0;
    customHandlers.clear();
    bufferPool.clear();
  }

  return {
    bufferPool,
    registerMainFallbackHandler,
    enqueue,
    drainMainThreadSlice,
    getDiagnostics,
    dispose,
  };
}
