// PlayModeSessionManager.js — FTEditor v2.0 Stage 1 Play 运行态会话管理器。
// 核心行为：
//   1. 进入 Play 前拍下 Edit 世界轻量快照，运行态改动默认不落盘，顶部亮起警示条。
//   2. 退出 Play 时默认 100% 完整回滚至快照。
//   3. 支持 UE 风格单物体「Apply to Edit」：Play 中将任意物体的当前 Transform / 组件属性打标进入待写回列表，
//      退出 Play 后自动写入 Edit 态，且通过 EditorCommandStack 入栈支持 Ctrl+Z 撤销与 Ctrl+Y 重做！

function deepCloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * 创建 Play 模式会话管理器（支持默认 100% 回滚与单物体 Apply to Edit + 撤销栈集成）。
 */
export function createPlayModeSessionManager({
  captureWorldSnapshot,
  restoreWorldSnapshot,
  captureEntityState,
  applyEntityState,
  commandStack = null,
} = {}) {
  if (typeof captureWorldSnapshot !== 'function' || typeof restoreWorldSnapshot !== 'function') {
    throw new Error('PlayModeSessionManager 需要 captureWorldSnapshot 与 restoreWorldSnapshot 回调');
  }

  let playing = false;
  let editSnapshot = null;
  let playStartedAtMs = 0;
  // entityId -> { entityId, playState, editBeforeState, markedAtMs }
  const pendingApplyMap = new Map();
  let lastExitSummary = null;

  function enterPlay() {
    if (playing) return { entered: false, reason: 'already_playing' };
    editSnapshot = deepCloneJson(captureWorldSnapshot());
    pendingApplyMap.clear();
    playing = true;
    playStartedAtMs = Date.now();
    return {
      entered: true,
      bannerText: 'PLAYING（运行态改动默认不保存 · 可选中物体点 Apply to Edit 保留变更）',
    };
  }

  /**
   * UE 风格单物体 Apply to Edit：记录该物体在 Play 态的当前属性，待退出 Play 后保留回编辑态。
   */
  function applyPlayObjectToEdit(entityId, explicitPlayState = null) {
    if (!playing) {
      return { marked: false, reason: 'not_in_play_mode' };
    }
    const id = String(entityId);
    const playState =
      explicitPlayState !== null
        ? deepCloneJson(explicitPlayState)
        : typeof captureEntityState === 'function'
          ? deepCloneJson(captureEntityState(id))
          : null;
    if (!playState) {
      return { marked: false, reason: 'entity_not_found' };
    }

    // 从进入 Play 前的 Edit 快照中提取该物体原始状态，供退出后生成可 Ctrl+Z 的撤销命令
    let editBeforeState = null;
    if (editSnapshot && Array.isArray(editSnapshot.entities)) {
      const found = editSnapshot.entities.find((e) => String(e.id) === id);
      if (found) editBeforeState = deepCloneJson(found);
    } else if (editSnapshot && editSnapshot[id]) {
      editBeforeState = deepCloneJson(editSnapshot[id]);
    }

    pendingApplyMap.set(id, {
      entityId: id,
      playState,
      editBeforeState,
      markedAtMs: Date.now(),
    });

    return {
      marked: true,
      entityId: id,
      pendingApplyCount: pendingApplyMap.size,
    };
  }

  function unmarkApplyObject(entityId) {
    return pendingApplyMap.delete(String(entityId));
  }

  /**
   * 退出 Play 模式：先 100% 还原至 Edit 快照，再将所有标记 Apply to Edit 的物体通过命令栈写入（支持 Ctrl+Z 撤销）。
   */
  function exitPlay() {
    if (!playing) return { exited: false, appliedIds: [] };
    playing = false;

    // 1. 100% 完整回滚全部运行期临时改动
    restoreWorldSnapshot(deepCloneJson(editSnapshot));

    // 2. 仅将显式标记 Apply to Edit 的物体变更回写至 Edit 态，并纳入 Undo/Redo 栈
    const appliedIds = [];
    if (pendingApplyMap.size > 0 && typeof applyEntityState === 'function') {
      const entries = [...pendingApplyMap.values()];
      for (const item of entries) {
        const { entityId, playState, editBeforeState } = item;
        if (commandStack && typeof commandStack.execute === 'function' && editBeforeState) {
          const afterSnap = deepCloneJson(playState);
          const beforeSnap = deepCloneJson(editBeforeState);
          commandStack.execute({
            label: `Apply Play Changes: ${entityId}`,
            do: () => applyEntityState(entityId, deepCloneJson(afterSnap)),
            undo: () => applyEntityState(entityId, deepCloneJson(beforeSnap)),
          });
        } else {
          applyEntityState(entityId, deepCloneJson(playState));
        }
        appliedIds.push(entityId);
      }
    }

    editSnapshot = null;
    pendingApplyMap.clear();
    lastExitSummary = {
      exited: true,
      rolledBackAllOthers: true,
      appliedIds,
      appliedCount: appliedIds.length,
    };
    return lastExitSummary;
  }

  function getState() {
    return {
      playing,
      playStartedAtMs,
      pendingApplyIds: [...pendingApplyMap.keys()],
      pendingApplyCount: pendingApplyMap.size,
      lastExitSummary,
    };
  }

  return {
    isPlaying: () => playing,
    enterPlay,
    exitPlay,
    applyPlayObjectToEdit,
    unmarkApplyObject,
    getState,
  };
}
