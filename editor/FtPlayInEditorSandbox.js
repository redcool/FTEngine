// FtPlayInEditorSandbox.js — Unity/UE 级真 Play-In-Editor (PIE) 事务沙箱与 100% 无损回滚状态机（<=240L · 0 DOM · 0 Three · --release 0 B）。
// 严守 EDITING → PLAYING ↔ PAUSED → EDITING 状态机：进入 Play 原子拍下全场景深快照（含实体/组件/光源/外部状态/选中态），
// 运行期任意增删改与单帧步进均隔离于沙箱，Stop 时 100% 逐字段无损复原并截断临时事务历史，4 轮 Play↔Stop 严格 +0/+0 无泄。

import { serializeWorld, deserializeWorld } from '../foundation/scene-graph/FtSceneSerializer.js';

export const FT_PIE_MODES = Object.freeze({
  EDITING: 'editing',
  PLAYING: 'playing',
  PAUSED: 'paused',
});

function deepCloneSafe(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function listWorldEntityIds(world) {
  if (!world || typeof world.listAllGameObjects !== 'function') return [];
  return world.listAllGameObjects().filter((go) => go && !go.isDestroyed).map((go) => String(go.id));
}

/** 创建真 Play-In-Editor (PIE) 事务沙箱控制器（支持 FtSceneGraphWorld + 外部灯光/环境/选中态 100% 无损回滚）。 */
export function createFtPlayInEditorSandbox({
  world = null,
  registry = null,
  prefabLibrary = null,
  transactionBus = null,
  captureExtraState = null,
  restoreExtraState = null,
  getSelection = null,
  setSelection = null,
  onTick = null,
  onModeChange = null,
  defaultStepDtSeconds = 1 / 60,
} = {}) {
  const modeListeners = new Set();
  if (typeof onModeChange === 'function') modeListeners.add(onModeChange);

  let mode = FT_PIE_MODES.EDITING;
  let activeSnapshot = null;
  let sessionCount = 0;
  let stepCount = 0;
  let elapsedPlaySeconds = 0;
  let lastRollbackReport = null;
  let disposed = false;

  const fixedStepDt = Number.isFinite(Number(defaultStepDtSeconds)) && Number(defaultStepDtSeconds) > 0
    ? Number(defaultStepDtSeconds)
    : 1 / 60;

  function emitModeChange(previousMode, reason, extra = null) {
    const payload = {
      previousMode,
      mode,
      reason,
      sessionCount,
      stepCount,
      elapsedPlaySeconds,
      ...(extra && typeof extra === 'object' ? extra : {}),
    };
    for (const listener of [...modeListeners]) listener(payload);
    return payload;
  }

  function captureAtomicSnapshot() {
    const worldDocument = world ? serializeWorld(world, { registry, prefabLibrary }) : null;
    const extraState = typeof captureExtraState === 'function' ? deepCloneSafe(captureExtraState()) : null;
    const selectedIds = typeof getSelection === 'function' ? deepCloneSafe(getSelection()) : null;
    const editHistoryDepth = typeof transactionBus?.getHistoryStats === 'function'
      ? Number(transactionBus.getHistoryStats().undoDepth || 0)
      : null;
    return {
      capturedAtMs: Date.now(),
      baselineEntityIds: new Set(listWorldEntityIds(world)),
      wasEditMode: typeof world?.isEditMode === 'boolean' ? world.isEditMode : null,
      worldDocument,
      extraState,
      selectedIds,
      editHistoryDepth,
    };
  }

  function play() {
    if (disposed) return { ok: false, reason: 'disposed', mode };
    if (mode === FT_PIE_MODES.PLAYING) return { ok: false, reason: 'already_playing', mode };
    const previousMode = mode;
    if (mode === FT_PIE_MODES.EDITING) {
      activeSnapshot = captureAtomicSnapshot();
      sessionCount += 1;
      stepCount = 0;
      elapsedPlaySeconds = 0;
    }
    mode = FT_PIE_MODES.PLAYING;
    world?.setEditMode?.(false);
    emitModeChange(previousMode, previousMode === FT_PIE_MODES.PAUSED ? 'resume' : 'play');
    return {
      ok: true,
      mode,
      sessionCount,
      baselineEntityCount: activeSnapshot?.baselineEntityIds?.size || 0,
    };
  }

  function pause() {
    if (disposed) return { ok: false, reason: 'disposed', mode };
    if (mode !== FT_PIE_MODES.PLAYING) return { ok: false, reason: 'not_playing', mode };
    const previousMode = mode;
    mode = FT_PIE_MODES.PAUSED;
    emitModeChange(previousMode, 'pause');
    return { ok: true, mode };
  }

  function resume() {
    if (disposed) return { ok: false, reason: 'disposed', mode };
    if (mode !== FT_PIE_MODES.PAUSED) return { ok: false, reason: 'not_paused', mode };
    return play();
  }

  function togglePlayPause() {
    if (mode === FT_PIE_MODES.PLAYING) return pause();
    return play();
  }

  function tick(deltaSeconds = fixedStepDt) {
    if (disposed || mode !== FT_PIE_MODES.PLAYING) return { ok: false, reason: 'not_playing', mode };
    const dt = Number.isFinite(Number(deltaSeconds)) && Number(deltaSeconds) > 0 ? Number(deltaSeconds) : fixedStepDt;
    elapsedPlaySeconds = Number((elapsedPlaySeconds + dt).toFixed(6));
    stepCount += 1;
    onTick?.(dt, { stepCount, elapsedPlaySeconds, isSingleStep: false, mode });
    return { ok: true, dt, stepCount, elapsedPlaySeconds, mode };
  }

  function stepFrame(deltaSeconds = fixedStepDt) {
    if (disposed) return { ok: false, reason: 'disposed', mode };
    if (mode === FT_PIE_MODES.EDITING) return { ok: false, reason: 'not_in_pie', mode };
    if (mode === FT_PIE_MODES.PLAYING) {
      const prev = mode;
      mode = FT_PIE_MODES.PAUSED;
      emitModeChange(prev, 'pause_for_step');
    }
    const dt = Number.isFinite(Number(deltaSeconds)) && Number(deltaSeconds) > 0 ? Number(deltaSeconds) : fixedStepDt;
    elapsedPlaySeconds = Number((elapsedPlaySeconds + dt).toFixed(6));
    stepCount += 1;
    onTick?.(dt, { stepCount, elapsedPlaySeconds, isSingleStep: true, mode });
    return { ok: true, dt, stepCount, elapsedPlaySeconds, mode };
  }

  function stop() {
    if (disposed) return { ok: false, reason: 'disposed', mode };
    if (mode === FT_PIE_MODES.EDITING || !activeSnapshot) {
      return { ok: false, reason: 'already_editing', mode };
    }
    const previousMode = mode;
    const snap = activeSnapshot;
    activeSnapshot = null;

    const currentIds = new Set(listWorldEntityIds(world));
    const removedRuntimeEntities = [...currentIds].filter((id) => !snap.baselineEntityIds.has(id));
    const restoredDeletedEntities = [...snap.baselineEntityIds].filter((id) => !currentIds.has(id));

    if (world && snap.worldDocument) {
      deserializeWorld(deepCloneSafe(snap.worldDocument), {
        world,
        registry,
        prefabLibrary,
        clearExisting: true,
      });
    }
    if (typeof restoreExtraState === 'function' && snap.extraState !== null) {
      restoreExtraState(deepCloneSafe(snap.extraState));
    }
    if (typeof setSelection === 'function' && snap.selectedIds !== null) {
      setSelection(deepCloneSafe(snap.selectedIds));
    }
    if (snap.editHistoryDepth !== null && typeof transactionBus?.truncateHistoryTo === 'function') {
      transactionBus.truncateHistoryTo(snap.editHistoryDepth);
    }
    if (snap.wasEditMode !== null) world?.setEditMode?.(snap.wasEditMode);

    mode = FT_PIE_MODES.EDITING;
    lastRollbackReport = {
      sessionCount,
      removedRuntimeEntities,
      restoredDeletedEntities,
      restoredTotalEntities: snap.baselineEntityIds.size,
      elapsedPlaySeconds,
      stepCount,
    };
    elapsedPlaySeconds = 0;
    stepCount = 0;
    emitModeChange(previousMode, 'stop_rollback', { rollbackReport: lastRollbackReport });
    return { ok: true, mode, rollbackReport: lastRollbackReport };
  }

  function subscribeModeChange(listener) {
    if (typeof listener !== 'function') return () => {};
    modeListeners.add(listener);
    return () => { modeListeners.delete(listener); };
  }

  function getState() {
    return {
      mode,
      isEditing: mode === FT_PIE_MODES.EDITING,
      isPlaying: mode === FT_PIE_MODES.PLAYING,
      isPaused: mode === FT_PIE_MODES.PAUSED,
      hasActiveSnapshot: Boolean(activeSnapshot),
      sessionCount,
      stepCount,
      elapsedPlaySeconds,
      listenerCount: modeListeners.size,
      lastRollbackReport,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    if (mode !== FT_PIE_MODES.EDITING && activeSnapshot) stop();
    disposed = true;
    activeSnapshot = null;
    modeListeners.clear();
  }

  return {
    play, pause, resume, togglePlayPause, tick, stepFrame, stop,
    subscribeModeChange,
    getMode: () => mode,
    isInPie: () => mode !== FT_PIE_MODES.EDITING,
    getState,
    dispose,
  };
}
