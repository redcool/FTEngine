// FrameStageScheduler.js — L1 核心层固定顺序帧阶段调度器（FTEngine v0.1.1.0 Stage R2）。
// 严格锁死 9 大单帧执行阶段：
//   input -> fixed_physics -> ai -> animation -> world -> render_prep -> render -> ui -> profiler
// 原地复用耗时记录结构（零每帧 GC），可直连 profiler/ 写入各域毫秒耗时。

export const FRAME_STAGES = Object.freeze([
  'input',
  'fixed_physics',
  'ai',
  'animation',
  'world',
  'render_prep',
  'render',
  'ui',
  'profiler',
]);

const STAGE_TO_DOMAIN_KEY = Object.freeze({
  fixed_physics: 'physicsMs',
  ai: 'aiMs',
  render_prep: 'renderMs',
  render: 'renderMs',
});

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * 创建确定性固定顺序帧阶段调度器。
 */
export function createFrameStageScheduler({ onStageTimings = null, fixedStepSeconds = 1 / 60, maxFixedSubsteps = 4 } = {}) {
  /** @type {Map<string, Array<{ id: string, fn: Function, priority: number, order: number }>>} */
  const stageTasks = new Map();
  const stageTimingsMs = {};
  for (let i = 0; i < FRAME_STAGES.length; i += 1) {
    stageTasks.set(FRAME_STAGES[i], []);
    stageTimingsMs[FRAME_STAGES[i]] = 0;
  }

  const domainTimings = {
    physicsMs: 0,
    aiMs: 0,
    renderMs: 0,
    audioMs: 0,
    streamingMs: 0,
    workerQueueDepth: 0,
  };

  let orderCounter = 1;
  let frameIndex = 0;
  let fixedAccumulator = 0;
  let lastFixedSubsteps = 0;
  let paused = false;
  let disposed = false;

  function registerStageTask(stageName, taskFn, { id = null, priority = 0 } = {}) {
    if (disposed) return () => {};
    if (!stageTasks.has(stageName)) {
      throw new Error(`未知帧阶段: ${stageName}（合法值：${FRAME_STAGES.join(', ')}）`);
    }
    if (typeof taskFn !== 'function') {
      throw new Error('registerStageTask 需要函数类型 taskFn');
    }
    const list = stageTasks.get(stageName);
    const entry = {
      id: id ? String(id) : `${stageName}#${orderCounter}`,
      fn: taskFn,
      priority: Number.isFinite(Number(priority)) ? Number(priority) : 0,
      order: orderCounter++,
    };
    list.push(entry);
    list.sort((a, b) => (b.priority - a.priority) || (a.order - b.order));
    return () => unregisterStageTask(stageName, entry.id);
  }

  function unregisterStageTask(stageName, taskId) {
    const list = stageTasks.get(stageName);
    if (!list) return false;
    const idx = list.findIndex((t) => t.id === taskId);
    if (idx < 0) return false;
    list.splice(idx, 1);
    return true;
  }

  function stepFrame(deltaSeconds = 1 / 60, frameContext = {}) {
    if (disposed) return null;
    const dt = Math.max(0, Math.min(0.1, Number.isFinite(Number(deltaSeconds)) ? Number(deltaSeconds) : 1 / 60));
    frameIndex += 1;

    domainTimings.physicsMs = 0;
    domainTimings.aiMs = 0;
    domainTimings.renderMs = 0;

    // 固定步长累计（供 fixed_physics 消费）
    fixedAccumulator += dt;
    let substeps = 0;
    while (fixedAccumulator >= fixedStepSeconds && substeps < maxFixedSubsteps) {
      fixedAccumulator -= fixedStepSeconds;
      substeps += 1;
    }
    if (substeps === maxFixedSubsteps && fixedAccumulator > fixedStepSeconds) {
      fixedAccumulator = 0;
    }
    lastFixedSubsteps = substeps;

    const frameStart = nowMs();
    for (let s = 0; s < FRAME_STAGES.length; s += 1) {
      const stage = FRAME_STAGES[s];
      if (paused && (stage === 'render_prep' || stage === 'render')) {
        stageTimingsMs[stage] = 0;
        continue;
      }
      const list = stageTasks.get(stage);
      const t0 = nowMs();
      if (stage === 'fixed_physics') {
        const stepsToRun = Math.max(1, substeps);
        for (let k = 0; k < stepsToRun; k += 1) {
          for (let i = 0; i < list.length; i += 1) {
            list[i].fn(fixedStepSeconds, frameContext, k);
          }
        }
      } else {
        for (let i = 0; i < list.length; i += 1) {
          list[i].fn(dt, frameContext, frameIndex);
        }
      }
      const elapsed = nowMs() - t0;
      stageTimingsMs[stage] = elapsed;
      const domKey = STAGE_TO_DOMAIN_KEY[stage];
      if (domKey) {
        domainTimings[domKey] += elapsed;
      }
    }

    const totalFrameMs = nowMs() - frameStart;
    if (typeof onStageTimings === 'function') {
      onStageTimings(stageTimingsMs, domainTimings, totalFrameMs);
    }
    return {
      frameIndex,
      deltaSeconds: dt,
      fixedSubsteps: lastFixedSubsteps,
      totalFrameMs,
      stageTimingsMs,
      domainTimings,
    };
  }

  function setPaused(flag) {
    paused = Boolean(flag);
  }

  function getDiagnostics() {
    let totalTasks = 0;
    for (const list of stageTasks.values()) totalTasks += list.length;
    return {
      frameIndex,
      paused,
      totalTasks,
      lastFixedSubsteps,
      stageTimingsMs: { ...stageTimingsMs },
      domainTimings: { ...domainTimings },
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    for (const list of stageTasks.values()) list.length = 0;
  }

  return {
    stages: FRAME_STAGES,
    registerStageTask,
    unregisterStageTask,
    stepFrame,
    setPaused,
    getDiagnostics,
    dispose,
  };
}
