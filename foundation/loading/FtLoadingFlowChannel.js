// FtLoadingFlowChannel.js — FTEditor 3.0 & Showcase 标准 5 阶段加载流纯数据通道（L0 零 DOM / 零 Three / Import Pure，<=180L）。
// 严格对齐 DESIGN-TA-FTEDITOR-UX-001 §5.4 `ft.loading.state/v1` 契约：Stage 0(skeleton) ~ Stage 4(ready/error_card)，4 轮 dispose() +0/+0。

export const FT_LOADING_STATE_SCHEMA = 'ft.loading.state/v1';
export const FT_LOADING_STAGES = Object.freeze({ SKELETON: 0, CAPABILITY_PROBE: 1, PSO_WARMUP: 2, STREAMING_VISIBLE: 3, READY: 4 });
export const FT_LOADING_MODES = Object.freeze({ COLD_BOOT: 'cold_boot', SCENE_SWITCH: 'scene_switch', SHOWCASE: 'showcase' });
export const FT_LOADING_PRESENTATIONS = Object.freeze({ FULLSCREEN: 'fullscreen', CORNER_PILL: 'corner_pill', ERROR_CARD: 'error_card', HIDDEN: 'hidden' });

const VALID_MODES = new Set(Object.values(FT_LOADING_MODES));
const VALID_PRESENTATIONS = new Set(Object.values(FT_LOADING_PRESENTATIONS));
const VALID_TASK_STATUS = new Set(['pending', 'running', 'done', 'failed']);
let nextFlowSeq = 1;

const clamp01 = (v) => { const n = Number(v); return !Number.isFinite(n) ? 0 : (n < 0 ? 0 : (n > 1 ? 1 : n)); };
const defaultPresentationFor = (stage, hasError) => (
  hasError ? FT_LOADING_PRESENTATIONS.ERROR_CARD
    : (stage >= FT_LOADING_STAGES.READY ? FT_LOADING_PRESENTATIONS.HIDDEN
      : (stage === FT_LOADING_STAGES.STREAMING_VISIBLE ? FT_LOADING_PRESENTATIONS.CORNER_PILL : FT_LOADING_PRESENTATIONS.FULLSCREEN))
);

/** 创建符合 `ft.loading.state/v1` 契约的 L0 纯数据 5 阶段加载流事件通道。 */
export function createFtLoadingFlowChannel({
  flowId = '', mode = FT_LOADING_MODES.COLD_BOOT, initialMessage = '', onProgress = null,
} = {}) {
  const listeners = new Set();
  const subTaskMap = new Map();
  const subTaskList = [];
  let disposed = false;

  const state = {
    flowId: String(flowId || `ft_load_${nextFlowSeq++}`),
    mode: VALID_MODES.has(mode) ? mode : FT_LOADING_MODES.COLD_BOOT,
    stage: FT_LOADING_STAGES.SKELETON,
    presentation: FT_LOADING_PRESENTATIONS.FULLSCREEN,
    progress: 0,
    message: String(initialMessage || ''),
    capability: { backend: 'unknown', degraded: false, reason: '' },
    error: null,
  };

  function getSnapshot() {
    return {
      $schema: FT_LOADING_STATE_SCHEMA,
      flowId: state.flowId, mode: state.mode, stage: state.stage,
      presentation: state.presentation, progress: state.progress, message: state.message,
      capability: { backend: state.capability.backend, degraded: state.capability.degraded, reason: state.capability.reason },
      subTasks: subTaskList.map((t) => ({ id: t.id, label: t.label, done: t.done, total: t.total, status: t.status })),
      error: state.error ? { ...state.error, actions: state.error.actions ? [...state.error.actions] : undefined } : null,
    };
  }

  function emit() {
    if (disposed || listeners.size === 0) return null;
    const snap = getSnapshot();
    for (const fn of listeners) {
      try { fn(snap); } catch (err) { console.debug?.('[FtLoadingFlowChannel] listener:', err?.message || err); }
    }
    return snap;
  }

  function recomputeProgressFromTasks() {
    let sumDone = 0, sumTotal = 0;
    for (let i = 0; i < subTaskList.length; i += 1) {
      const t = subTaskList[i];
      if (t.total > 0) { sumDone += Math.min(t.done, t.total); sumTotal += t.total; }
    }
    if (sumTotal > 0) state.progress = Number(clamp01(sumDone / sumTotal).toFixed(4));
  }

  function setStage(nextStage, { message, progress, presentation, mode: nextMode } = {}) {
    if (disposed) return getSnapshot();
    const s = Math.max(0, Math.min(4, Math.trunc(Number(nextStage) || 0)));
    state.stage = s;
    if (nextMode && VALID_MODES.has(nextMode)) state.mode = nextMode;
    if (s < FT_LOADING_STAGES.READY) state.error = null;
    if (message !== undefined) state.message = String(message);
    if (progress !== undefined) state.progress = Number(clamp01(progress).toFixed(4));
    state.presentation = (presentation && VALID_PRESENTATIONS.has(presentation)) ? presentation : defaultPresentationFor(s, Boolean(state.error));
    emit(); return getSnapshot();
  }
  function setCapability({ backend = 'unknown', degraded = false, reason = '', message } = {}) {
    if (disposed) return getSnapshot();
    state.capability.backend = String(backend || 'unknown'); state.capability.degraded = Boolean(degraded); state.capability.reason = String(reason || '');
    if (state.stage < FT_LOADING_STAGES.CAPABILITY_PROBE) state.stage = FT_LOADING_STAGES.CAPABILITY_PROBE;
    if (message !== undefined) state.message = String(message);
    state.presentation = defaultPresentationFor(state.stage, Boolean(state.error));
    emit(); return getSnapshot();
  }
  function updateSubTask(id, { label, done, total, status, message, stage } = {}) {
    if (disposed) return getSnapshot();
    const key = String(id || '').trim();
    if (!key) throw new Error('FtLoadingFlowChannel.updateSubTask: missing non-empty id');
    let entry = subTaskMap.get(key);
    if (!entry) { entry = { id: key, label: String(label || key), done: 0, total: 0, status: 'pending' }; subTaskMap.set(key, entry); subTaskList.push(entry); }
    if (label !== undefined) entry.label = String(label);
    if (total !== undefined) entry.total = Math.max(0, Math.trunc(Number(total) || 0));
    if (done !== undefined) entry.done = Math.max(0, Math.trunc(Number(done) || 0));
    if (status && VALID_TASK_STATUS.has(status)) entry.status = status;
    else if (entry.total > 0 && entry.done >= entry.total) entry.status = 'done';
    else if (entry.done > 0 || entry.total > 0) entry.status = 'running';
    if (stage !== undefined && state.stage < FT_LOADING_STAGES.READY) { const s = Math.max(0, Math.min(4, Math.trunc(Number(stage) || 0))); state.stage = s; state.presentation = defaultPresentationFor(s, false); }
    if (message !== undefined) state.message = String(message);
    state.error = null; recomputeProgressFromTasks(); emit(); return getSnapshot();
  }
  function fail({ code = 'LOAD_FAILED', message = '', target = '', fallbackReady = false, actions = null } = {}) {
    if (disposed) return getSnapshot();
    state.stage = FT_LOADING_STAGES.READY; state.presentation = FT_LOADING_PRESENTATIONS.ERROR_CARD;
    state.error = { code: String(code || 'LOAD_FAILED'), message: String(message || ''), target: String(target || ''), fallbackReady: Boolean(fallbackReady), actions: Array.isArray(actions) ? actions.map((a) => String(a)) : undefined };
    if (message) state.message = String(message);
    emit(); return getSnapshot();
  }
  function complete(message = '') {
    if (disposed) return getSnapshot();
    state.stage = FT_LOADING_STAGES.READY; state.presentation = FT_LOADING_PRESENTATIONS.HIDDEN; state.progress = 1; state.error = null;
    if (message) state.message = String(message);
    emit(); return getSnapshot();
  }
  function reset({ flowId: nextFlowId, mode: nextMode, message = '' } = {}) {
    if (disposed) return getSnapshot();
    if (nextFlowId) state.flowId = String(nextFlowId);
    if (nextMode && VALID_MODES.has(nextMode)) state.mode = nextMode;
    state.stage = FT_LOADING_STAGES.SKELETON; state.presentation = FT_LOADING_PRESENTATIONS.FULLSCREEN;
    state.progress = 0; state.message = String(message || ''); state.error = null;
    subTaskMap.clear(); subTaskList.length = 0; emit(); return getSnapshot();
  }

  function subscribe(fn, { emitCurrent = false } = {}) {
    if (disposed || typeof fn !== 'function') return () => {};
    listeners.add(fn);
    if (emitCurrent) {
      try { fn(getSnapshot()); } catch (err) { console.debug?.('[FtLoadingFlowChannel] emitCurrent:', err?.message || err); }
    }
    return () => { listeners.delete(fn); };
  }
  if (typeof onProgress === 'function') subscribe(onProgress);

  return {
    setStage, setCapability, updateSubTask, fail, complete, reset, subscribe, onProgress: subscribe, getSnapshot,
    createPsoProgressHandler: ({ taskId = 'pso', label = 'Shader/PSO', stage = FT_LOADING_STAGES.PSO_WARMUP } = {}) => (ev) => {
      const done = Number(ev?.completed || 0) + Number(ev?.failed || 0), total = Number(ev?.total || 0);
      updateSubTask(taskId, {
        label, done, total, stage,
        status: Number(ev?.failed || 0) > 0 && done >= total ? 'failed' : (total > 0 && done >= total ? 'done' : 'running'),
        message: ev?.key ? `预热管线: ${ev.key} (${done}/${total})` : undefined,
      });
    },
    createStreamingProgressHandler: ({ taskId = 'streaming', label = 'Streaming Assets', stage = FT_LOADING_STAGES.STREAMING_VISIBLE } = {}) => (ev) => {
      const done = Number(ev?.completed ?? ev?.done ?? 0), total = Number(ev?.total ?? Math.max(done, 0));
      updateSubTask(taskId, { label, done, total, stage, message: ev?.assetId ? `流式加载: ${ev.assetId}` : undefined });
    },
    get listenerCount() { return listeners.size; },
    get isDisposed() { return disposed; },
    dispose() { disposed = true; listeners.clear(); subTaskMap.clear(); subTaskList.length = 0; },
  };
}
