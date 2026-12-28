// EditorCommandStack.js — FTEditor 撤销/重做命令栈（支持 Ctrl+Z / Ctrl+Y 与连续拖拽事务合并 Transaction Merge）。
// 纯逻辑零依赖，100% Node 可单测。

function sanitizePositiveInt(value, fallback) {
  const num = Math.floor(Number(value));
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

/**
 * 创建编辑器撤销/重做命令栈。
 */
export function createEditorCommandStack({
  maxHistory = 100,
  mergeWindowMs = 350,
  nowProvider = () => Date.now(),
  onCommandError = null,
} = {}) {
  const historyLimit = sanitizePositiveInt(maxHistory, 100);
  const mergeWindow = Math.max(0, Number.isFinite(Number(mergeWindowMs)) ? Number(mergeWindowMs) : 350);

  const undoStack = [];
  const redoStack = [];
  const listeners = new Set();

  let activeTransaction = null;
  let revisionCounter = 0;
  let savedRevision = 0;
  let locked = false;
  let lockReason = '';

  function getCurrentRevision() {
    return undoStack.length > 0 ? undoStack[undoStack.length - 1].revision : 0;
  }

  function evictCommand(entry, reason) {
    if (!entry || typeof entry.onEvict !== 'function') return;
    try {
      entry.onEvict(reason);
    } catch (error) {
      if (typeof onCommandError === 'function') onCommandError(error, entry, 'evict');
      else console.warn('[EditorCommandStack] onEvict 清理失败:', entry.label, error);
    }
  }

  function clearRedoStack(reason = 'branch_overwritten') {
    while (redoStack.length > 0) {
      const dropped = redoStack.pop();
      if (dropped.revision === savedRevision) savedRevision = -1;
      evictCommand(dropped, reason);
    }
  }

  function emitChange(reason, command = null) {
    const summary = getHistorySummary();
    for (const fn of listeners) {
      fn({ reason, commandLabel: command?.label || null, summary });
    }
  }

  function pushToUndoStack(entry) {
    undoStack.push(entry);
    while (undoStack.length > historyLimit) {
      const dropped = undoStack.shift();
      if (dropped.revision === savedRevision) savedRevision = -1;
      evictCommand(dropped, 'capacity_overflow');
    }
    clearRedoStack('new_command');
  }

  /**
   * 执行并入栈命令；若同 mergeKey 且在合并时间窗内，自动合并为单条撤销记录。
   */
  function execute(command, { skipDo = false } = {}) {
    if (!command || typeof command.do !== 'function' || typeof command.undo !== 'function') {
      throw new Error('EditorCommandStack.execute 需要包含 do() 与 undo() 方法的命令对象');
    }

    if (locked) {
      if (!skipDo) command.do();
      return { merged: false, inTransaction: false, skippedHistory: true, label: String(command.label || 'Edit') };
    }

    const timestampMs = Number.isFinite(Number(command.timestampMs))
      ? Number(command.timestampMs)
      : nowProvider();
    const record = {
      ...command,
      id: String(command.id || `cmd_${timestampMs}_${undoStack.length}`),
      label: String(command.label || 'Edit'),
      mergeKey: command.mergeKey ? String(command.mergeKey) : null,
      timestampMs,
      revision: ++revisionCounter,
      do: command.do,
      undo: command.undo,
      merge: typeof command.merge === 'function' ? command.merge : null,
      onEvict: typeof command.onEvict === 'function' ? command.onEvict : null,
    };

    if (!skipDo) record.do();

    if (activeTransaction) {
      activeTransaction.commands.push(record);
      emitChange('transaction_step', record);
      return { merged: false, inTransaction: true, label: record.label };
    }

    const top = undoStack[undoStack.length - 1];
    const canMerge =
      top &&
      record.mergeKey &&
      top.mergeKey === record.mergeKey &&
      timestampMs - top.timestampMs <= mergeWindow;

    if (canMerge) {
      if (top.merge) {
        top.merge(record);
      } else {
        top.do = record.do;
      }
      if (top.revision === savedRevision) savedRevision = -1;
      top.revision = record.revision;
      top.timestampMs = timestampMs;
      top.label = record.label;
      clearRedoStack('merged_command');
      emitChange('merged', top);
      return { merged: true, inTransaction: false, label: top.label };
    }

    pushToUndoStack(record);
    emitChange('execute', record);
    return { merged: false, inTransaction: false, label: record.label };
  }

  /**
   * 仅将已由实时交互完成的操作压入历史栈（不再重复执行 do()，适用于 Gizmo 拖拽松手提交）。
   */
  function recordExecuted(command) {
    return execute(command, { skipDo: true });
  }

  /**
   * 开启显式连续操作事务（如 Gizmo 指针按下拖拽），commit 后折叠为 1 条撤销记录。
   */
  function beginTransaction(label = 'Transform Drag') {
    if (activeTransaction) return false;
    activeTransaction = {
      label: String(label || 'Transaction'),
      commands: [],
      startedAtMs: nowProvider(),
    };
    return true;
  }

  function commitTransaction() {
    if (!activeTransaction) return { committed: false, count: 0 };
    const batch = activeTransaction;
    activeTransaction = null;
    if (batch.commands.length === 0) {
      return { committed: false, count: 0 };
    }
    const compound = {
      id: `tx_${batch.startedAtMs}_${batch.commands.length}`,
      label: batch.label,
      mergeKey: null,
      timestampMs: nowProvider(),
      revision: ++revisionCounter,
      do() {
        for (let i = 0; i < batch.commands.length; i += 1) {
          batch.commands[i].do();
        }
      },
      undo() {
        for (let i = batch.commands.length - 1; i >= 0; i -= 1) {
          batch.commands[i].undo();
        }
      },
      onEvict(reason) {
        for (let i = 0; i < batch.commands.length; i += 1) {
          evictCommand(batch.commands[i], reason);
        }
      },
    };
    pushToUndoStack(compound);
    emitChange('transaction_commit', compound);
    return { committed: true, count: batch.commands.length, label: compound.label };
  }

  function cancelTransaction() {
    if (!activeTransaction) return false;
    const batch = activeTransaction;
    activeTransaction = null;
    for (let i = batch.commands.length - 1; i >= 0; i -= 1) {
      batch.commands[i].undo();
    }
    emitChange('transaction_cancel');
    return true;
  }

  function undo() {
    if (locked || undoStack.length === 0) return null;
    const cmd = undoStack.pop();
    try {
      cmd.undo();
    } catch (error) {
      undoStack.push(cmd);
      if (typeof onCommandError === 'function') onCommandError(error, cmd, 'undo');
      else console.warn('[EditorCommandStack] undo 执行异常，已回滚栈指针:', cmd.label, error);
      return null;
    }
    redoStack.push(cmd);
    emitChange('undo', cmd);
    return cmd.label;
  }

  function redo() {
    if (locked || redoStack.length === 0) return null;
    const cmd = redoStack.pop();
    try {
      cmd.do();
    } catch (error) {
      redoStack.push(cmd);
      if (typeof onCommandError === 'function') onCommandError(error, cmd, 'redo');
      else console.warn('[EditorCommandStack] redo 执行异常，已回滚栈指针:', cmd.label, error);
      return null;
    }
    undoStack.push(cmd);
    emitChange('redo', cmd);
    return cmd.label;
  }

  /** 按历史索引一次性多步回退或前进（targetIndex=-1 表示回到初始干净态）。 */
  function jumpTo(targetIndex) {
    if (locked) return { movedSteps: 0, direction: 'none', currentIndex: undoStack.length - 1 };
    const totalCount = undoStack.length + redoStack.length;
    const clampedTarget = Math.max(-1, Math.min(totalCount - 1, Math.trunc(Number(targetIndex))));
    const currentIndex = undoStack.length - 1;
    if (clampedTarget === currentIndex) {
      return { movedSteps: 0, direction: 'none', currentIndex };
    }
    let movedSteps = 0;
    const direction = clampedTarget < currentIndex ? 'undo' : 'redo';
    while (undoStack.length - 1 > clampedTarget) {
      if (undo() === null) break;
      movedSteps += 1;
    }
    while (undoStack.length - 1 < clampedTarget) {
      if (redo() === null) break;
      movedSteps += 1;
    }
    return { movedSteps, direction, currentIndex: undoStack.length - 1 };
  }

  function markSaved() {
    savedRevision = getCurrentRevision();
    emitChange('mark_saved');
    return savedRevision;
  }

  function isDirty() {
    return getCurrentRevision() !== savedRevision;
  }

  function setLocked(nextLocked, reason = '') {
    const flag = Boolean(nextLocked);
    if (flag === locked && reason === lockReason) return locked;
    locked = flag;
    lockReason = flag ? String(reason || '') : '';
    emitChange('lock_change');
    return locked;
  }

  function listHistory() {
    const entries = [];
    const currentIndex = undoStack.length - 1;
    let savedIndex = savedRevision === 0 ? -1 : null;
    for (let i = 0; i < undoStack.length; i += 1) {
      const cmd = undoStack[i];
      if (cmd.revision === savedRevision) savedIndex = i;
      entries.push({
        index: i, id: cmd.id, label: cmd.label, timestampMs: cmd.timestampMs, revision: cmd.revision,
        isCurrent: i === currentIndex, isSaved: cmd.revision === savedRevision, isRedo: false,
      });
    }
    for (let r = redoStack.length - 1; r >= 0; r -= 1) {
      const cmd = redoStack[r];
      const index = entries.length;
      if (cmd.revision === savedRevision) savedIndex = index;
      entries.push({
        index, id: cmd.id, label: cmd.label, timestampMs: cmd.timestampMs, revision: cmd.revision,
        isCurrent: false, isSaved: cmd.revision === savedRevision, isRedo: true,
      });
    }
    return { entries, currentIndex, savedIndex, isDirty: isDirty(), locked, lockReason };
  }

  function clear() {
    while (undoStack.length > 0) evictCommand(undoStack.shift(), 'clear');
    clearRedoStack('clear');
    activeTransaction = null;
    savedRevision = 0;
    emitChange('clear');
  }

  function getHistorySummary() {
    return {
      undoCount: undoStack.length,
      redoCount: redoStack.length,
      canUndo: !locked && undoStack.length > 0,
      canRedo: !locked && redoStack.length > 0,
      lastUndoLabel: undoStack[undoStack.length - 1]?.label || null,
      lastRedoLabel: redoStack[redoStack.length - 1]?.label || null,
      inTransaction: Boolean(activeTransaction),
      isDirty: isDirty(),
      locked,
      lockReason,
      currentRevision: getCurrentRevision(),
      savedRevision,
    };
  }

  function onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    execute,
    recordExecuted,
    beginTransaction,
    commitTransaction,
    cancelTransaction,
    undo,
    redo,
    jumpTo,
    markSaved,
    isDirty,
    setLocked,
    listHistory,
    clear,
    canUndo: () => !locked && undoStack.length > 0,
    canRedo: () => !locked && redoStack.length > 0,
    get isLocked() { return locked; },
    getHistorySummary,
    onChange,
  };
}

/**
 * 辅助构造可合并的 Transform 修改命令（兼容任意对象 snapshot 读写）。
 */
export function createTransformChangeCommand({
  objectId,
  label = 'Move/Rotate/Scale',
  beforeTransform,
  afterTransform,
  applyTransform,
  mergeKey = null,
  timestampMs,
}) {
  const initialSnapshot = structuredClone(beforeTransform);
  let latestSnapshot = structuredClone(afterTransform);

  return {
    label,
    mergeKey: mergeKey ?? `transform:${objectId}`,
    timestampMs,
    do() {
      applyTransform(structuredClone(latestSnapshot));
    },
    undo() {
      applyTransform(structuredClone(initialSnapshot));
    },
    merge(nextCmd) {
      if (nextCmd && nextCmd._getLatestSnapshot) {
        latestSnapshot = structuredClone(nextCmd._getLatestSnapshot());
      }
    },
    _getLatestSnapshot: () => latestSnapshot,
  };
}
