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
} = {}) {
  const historyLimit = sanitizePositiveInt(maxHistory, 100);
  const mergeWindow = Math.max(0, Number.isFinite(Number(mergeWindowMs)) ? Number(mergeWindowMs) : 350);

  const undoStack = [];
  const redoStack = [];
  const listeners = new Set();

  // 显式事务批处理缓冲（用于 Gizmo 连续拖拽开始 -> 结束合成单条 Undo）
  let activeTransaction = null;

  function emitChange(reason, command = null) {
    const summary = getHistorySummary();
    for (const fn of listeners) {
      fn({ reason, commandLabel: command?.label || null, summary });
    }
  }

  function pushToUndoStack(entry) {
    undoStack.push(entry);
    while (undoStack.length > historyLimit) {
      undoStack.shift();
    }
    redoStack.length = 0;
  }

  /**
   * 执行并入栈命令；若同 mergeKey 且在合并时间窗内，自动合并为单条撤销记录。
   */
  function execute(command) {
    if (!command || typeof command.do !== 'function' || typeof command.undo !== 'function') {
      throw new Error('EditorCommandStack.execute 需要包含 do() 与 undo() 方法的命令对象');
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
      do: command.do,
      undo: command.undo,
      merge: typeof command.merge === 'function' ? command.merge : null,
    };

    record.do();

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
        // 默认合并策略：保留首次 undo，替换为最新 do
        top.do = record.do;
      }
      top.timestampMs = timestampMs;
      top.label = record.label;
      redoStack.length = 0;
      emitChange('merged', top);
      return { merged: true, inTransaction: false, label: top.label };
    }

    pushToUndoStack(record);
    emitChange('execute', record);
    return { merged: false, inTransaction: false, label: record.label };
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
    if (undoStack.length === 0) return null;
    const cmd = undoStack.pop();
    cmd.undo();
    redoStack.push(cmd);
    emitChange('undo', cmd);
    return cmd.label;
  }

  function redo() {
    if (redoStack.length === 0) return null;
    const cmd = redoStack.pop();
    cmd.do();
    undoStack.push(cmd);
    emitChange('redo', cmd);
    return cmd.label;
  }

  function clear() {
    undoStack.length = 0;
    redoStack.length = 0;
    activeTransaction = null;
    emitChange('clear');
  }

  function getHistorySummary() {
    return {
      undoCount: undoStack.length,
      redoCount: redoStack.length,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
      lastUndoLabel: undoStack[undoStack.length - 1]?.label || null,
      lastRedoLabel: redoStack[redoStack.length - 1]?.label || null,
      inTransaction: Boolean(activeTransaction),
    };
  }

  function onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    execute,
    beginTransaction,
    commitTransaction,
    cancelTransaction,
    undo,
    redo,
    clear,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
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
