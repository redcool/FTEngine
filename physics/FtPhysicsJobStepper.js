// FtPhysicsJobStepper.js — 固定步长物理累加器 + WorkerJobSystem 分块异步批步进调度器（零 DOM/Three · <=240L · 决策 #171）。
// 支持 KCC / FtVehicleSuspensionPhysics / 刚体数组分块并跑；无 Worker 环境零痛回退同步，确保跨端确定性与零泄漏。

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

export const PHYSICS_BATCH_JOB_TYPE = 'physics_batch_step';

/** 创建固定步长累加器 + WorkerJobSystem 异步物理批步进调度器。 */
export function createFtPhysicsJobStepper({
  fixedDt = 1 / 60,
  maxSubSteps = 4,
  maxFrameDt = 0.1,
  defaultChunkSize = 8,
  workerJobSystem = null,
} = {}) {
  const safeFixedDt = clamp(Number(fixedDt) || (1 / 60), 1 / 240, 1 / 15);
  const safeMaxSub = Math.max(1, Math.min(16, Math.trunc(Number(maxSubSteps) || 4)));
  const safeMaxFrameDt = clamp(Number(maxFrameDt) || 0.1, safeFixedDt, 0.5);
  const safeChunkSize = Math.max(1, Math.trunc(Number(defaultChunkSize) || 8));

  const tasks = new Map();
  let accumulator = 0;
  let disposed = false;
  let totalFrames = 0, totalSubSteps = 0, lastSubSteps = 0, lastBatchMs = 0, lastAlpha = 0;
  let workerDispatches = 0, mainFallbacks = 0, lastProcessedEntities = 0;

  // 若外部传入了支持主线程兜底注册的 WorkerJobSystem，自动注册 physics_batch_step 处理器
  if (workerJobSystem && typeof workerJobSystem.registerMainFallbackHandler === 'function') {
    workerJobSystem.registerMainFallbackHandler(PHYSICS_BATCH_JOB_TYPE, (payload) => {
      const task = tasks.get(payload?.taskId);
      if (!task) return { processed: 0, start: payload?.start || 0, end: payload?.end || 0 };
      return runTaskSliceSync(task, payload.start, payload.end, payload.dt, payload.subStepIndex);
    });
  }

  function runTaskSliceSync(task, start, end, dt, subStepIndex) {
    if (typeof task.stepSlice === 'function') {
      task.stepSlice(start, end, dt, subStepIndex);
      return { processed: Math.max(0, end - start), start, end };
    }
    const list = task.getEntities ? task.getEntities() : task.entities;
    const n = Array.isArray(list) ? Math.min(end, list.length) : 0;
    let processed = 0;
    for (let i = start; i < n; i += 1) {
      task.stepEntity?.(list[i], i, dt, subStepIndex);
      processed += 1;
    }
    return { processed, start, end };
  }

  function addTask(id, spec = {}) {
    const key = String(id || `phys_task_${tasks.size + 1}`);
    if (typeof spec.stepEntity !== 'function' && typeof spec.stepSlice !== 'function' && typeof spec.stepAll !== 'function') {
      throw new TypeError(`FtPhysicsJobStepper.addTask(${key}) requires stepEntity, stepSlice, or stepAll`);
    }
    tasks.set(key, {
      id: key,
      entities: Array.isArray(spec.entities) ? spec.entities : null,
      getEntities: typeof spec.getEntities === 'function' ? spec.getEntities : null,
      getCount: typeof spec.getCount === 'function' ? spec.getCount : null,
      stepEntity: spec.stepEntity || null,
      stepSlice: spec.stepSlice || null,
      stepAll: spec.stepAll || null,
      chunkSize: Math.max(1, Math.trunc(Number(spec.chunkSize) || safeChunkSize)),
      priority: Number.isFinite(Number(spec.priority)) ? Number(spec.priority) : 1,
    });
    return key;
  }

  function removeTask(id) { return tasks.delete(String(id)); }
  function clearTasks() { tasks.clear(); }

  function resolveTaskCount(task) {
    if (task.getCount) return Math.max(0, Math.trunc(Number(task.getCount()) || 0));
    const list = task.getEntities ? task.getEntities() : task.entities;
    return Array.isArray(list) ? list.length : (task.stepAll ? 1 : 0);
  }

  /** 同步固定步长推进（零 Promise 分配，适合纯同步热循环或回退路径）。 */
  function stepSync(frameDt) {
    if (disposed) return { subSteps: 0, alpha: 0, processedEntities: 0, elapsedMs: 0 };
    const t0 = nowMs();
    accumulator += clamp(Number(frameDt) || 0, 0, safeMaxFrameDt);
    let subSteps = 0, processed = 0;
    while (accumulator >= safeFixedDt - 1e-9 && subSteps < safeMaxSub) {
      accumulator = Math.max(0, accumulator - safeFixedDt);
      for (const task of tasks.values()) {
        if (task.stepAll) { task.stepAll(safeFixedDt, subSteps); processed += Math.max(1, resolveTaskCount(task)); }
        else {
          const count = resolveTaskCount(task);
          for (let start = 0; start < count; start += task.chunkSize) {
            const end = Math.min(count, start + task.chunkSize);
            processed += runTaskSliceSync(task, start, end, safeFixedDt, subSteps).processed;
          }
        }
        mainFallbacks += 1;
      }
      subSteps += 1;
    }
    if (accumulator > safeFixedDt * safeMaxSub) accumulator = 0;
    totalFrames += 1; totalSubSteps += subSteps; lastSubSteps = subSteps;
    lastAlpha = clamp(accumulator / safeFixedDt, 0, 1);
    lastBatchMs = Number((nowMs() - t0).toFixed(3));
    lastProcessedEntities = processed;
    return { subSteps, alpha: lastAlpha, processedEntities: processed, elapsedMs: lastBatchMs, mode: 'sync' };
  }

  /** 异步分块批步进：有 WorkerJobSystem 时将每个任务分块派发至作业池并行执行，无 Worker 时零痛回退同步。 */
  async function stepAsync(frameDt) {
    if (disposed) return { subSteps: 0, alpha: 0, processedEntities: 0, elapsedMs: 0, mode: 'disposed' };
    if (!workerJobSystem || typeof workerJobSystem.enqueue !== 'function') return stepSync(frameDt);
    const t0 = nowMs();
    accumulator += clamp(Number(frameDt) || 0, 0, safeMaxFrameDt);
    let subSteps = 0, processed = 0;
    while (accumulator >= safeFixedDt - 1e-9 && subSteps < safeMaxSub) {
      accumulator = Math.max(0, accumulator - safeFixedDt);
      const jobs = [];
      for (const task of tasks.values()) {
        if (task.stepAll) {
          task.stepAll(safeFixedDt, subSteps);
          processed += Math.max(1, resolveTaskCount(task));
          mainFallbacks += 1;
          continue;
        }
        const count = resolveTaskCount(task);
        for (let start = 0; start < count; start += task.chunkSize) {
          const end = Math.min(count, start + task.chunkSize);
          workerDispatches += 1;
          jobs.push(
            workerJobSystem.enqueue(
              PHYSICS_BATCH_JOB_TYPE,
              { taskId: task.id, start, end, dt: safeFixedDt, subStepIndex: subSteps },
              { priority: task.priority },
            ).then((res) => (Number(res?.processed) || (end - start)))
              .catch((err) => {
                console.debug?.('[FtPhysicsJobStepper] worker slice fallback:', err?.message || err);
                mainFallbacks += 1;
                return runTaskSliceSync(task, start, end, safeFixedDt, subSteps).processed;
              })
          );
        }
      }
      if (jobs.length > 0) {
        const counts = await Promise.all(jobs);
        for (let i = 0; i < counts.length; i += 1) processed += counts[i];
      }
      subSteps += 1;
    }
    if (accumulator > safeFixedDt * safeMaxSub) accumulator = 0;
    totalFrames += 1; totalSubSteps += subSteps; lastSubSteps = subSteps;
    lastAlpha = clamp(accumulator / safeFixedDt, 0, 1);
    lastBatchMs = Number((nowMs() - t0).toFixed(3));
    lastProcessedEntities = processed;
    return { subSteps, alpha: lastAlpha, processedEntities: processed, elapsedMs: lastBatchMs, mode: 'worker_async' };
  }

  function resetAccumulator() { accumulator = 0; lastAlpha = 0; }
  function getStats() {
    return {
      fixedDt: safeFixedDt, maxSubSteps: safeMaxSub, taskCount: tasks.size,
      totalFrames, totalSubSteps, lastSubSteps, lastAlpha, lastBatchMs,
      lastProcessedEntities, workerDispatches, mainFallbacks, disposed,
    };
  }
  function dispose() { disposed = true; tasks.clear(); accumulator = 0; }

  return { addTask, removeTask, clearTasks, stepSync, stepAsync, resetAccumulator, getStats, dispose };
}
