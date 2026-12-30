// FtSceneTransactionBus.js — 人类 UI 与 AI Agent 共享的统一纯 JSON 原子事务总线（12 类命令 + 可逆 Undo/Redo + Token 紧凑语义快照，L0 <=160L）。

import { cloneFieldValue } from './FtComponentSchema.js';
import { FT_TRANSACTION_OPS, applyPrimitiveTransactionOp } from './FtSceneTransactionOps.js';

export { FT_TRANSACTION_OPS };

const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

/** 创建人类编辑器与 AI Agent 共用的统一 JSON 场景事务总线。 */
export function createFtSceneTransactionBus({
  world,
  registry = null,
  prefabLibrary = null,
  maxHistory = 200,
} = {}) {
  if (!world) throw new Error('createFtSceneTransactionBus: 必须传入有效的 world');
  const historyLimit = Math.max(1, Math.trunc(Number(maxHistory) || 200));
  const undoStack = [];
  const redoStack = [];
  const listeners = new Set();
  const ctx = { world, registry, prefabLibrary };
  let nextTxId = 1;

  function emit(event) {
    if (listeners.size === 0) return;
    for (const fn of listeners) {
      try { fn(event); } catch (err) { console.debug?.('[FtSceneTransactionBus] listener:', err?.message || err); }
    }
  }

  function execute(command, { source = 'human', recordUndo = true } = {}) {
    if (!command || typeof command !== 'object') return { ok: false, code: 'INVALID_COMMAND', message: '命令必须为对象' };
    const txId = nextTxId++;
    let entry = null;

    if (command.op === FT_TRANSACTION_OPS.BATCH) {
      const subCmds = Array.isArray(command.commands) ? command.commands : [];
      if (subCmds.length === 0) return { ok: false, code: 'EMPTY_BATCH', message: 'batch 命令列表不能为空' };
      const done = [];
      const affected = new Set();
      const results = [];
      for (let i = 0; i < subCmds.length; i += 1) {
        const step = applyPrimitiveTransactionOp(subCmds[i], ctx);
        if (!step.ok) {
          for (let r = done.length - 1; r >= 0; r -= 1) done[r].undo();
          return { ok: false, code: step.code, message: `batch[${i}] 失败并已原子回滚: ${step.message}`, failedIndex: i, allowedValues: step.allowedValues };
        }
        done.push(step);
        results.push(step.result);
        for (const id of step.affectedIds) affected.add(id);
      }
      entry = {
        txId,
        op: FT_TRANSACTION_OPS.BATCH,
        label: String(command.label || `batch(${subCmds.length})`),
        source,
        result: { results },
        affectedIds: [...affected],
        undo: () => { for (let i = done.length - 1; i >= 0; i -= 1) done[i].undo(); },
        redo: () => { for (let i = 0; i < done.length; i += 1) done[i].redo(); },
      };
    } else {
      const step = applyPrimitiveTransactionOp(command, ctx);
      if (!step.ok) return step;
      entry = { txId, op: command.op, label: String(command.label || command.op), source, result: step.result, affectedIds: step.affectedIds, undo: step.undo, redo: step.redo };
    }

    if (recordUndo) {
      undoStack.push(entry);
      if (undoStack.length > historyLimit) undoStack.shift();
      redoStack.length = 0;
    }
    emit({ kind: 'execute', txId: entry.txId, op: entry.op, label: entry.label, source, affectedIds: entry.affectedIds, result: entry.result });
    return { ok: true, txId: entry.txId, op: entry.op, result: entry.result, affectedIds: entry.affectedIds };
  }

  function undo() {
    if (undoStack.length === 0) return { ok: false, code: 'NOTHING_TO_UNDO', message: '撤销栈为空' };
    const entry = undoStack.pop();
    entry.undo();
    redoStack.push(entry);
    emit({ kind: 'undo', txId: entry.txId, op: entry.op, label: entry.label, source: entry.source, affectedIds: entry.affectedIds });
    return { ok: true, txId: entry.txId, op: entry.op, label: entry.label };
  }

  function redo() {
    if (redoStack.length === 0) return { ok: false, code: 'NOTHING_TO_REDO', message: '重做栈为空' };
    const entry = redoStack.pop();
    entry.redo();
    undoStack.push(entry);
    emit({ kind: 'redo', txId: entry.txId, op: entry.op, label: entry.label, source: entry.source, affectedIds: entry.affectedIds });
    return { ok: true, txId: entry.txId, op: entry.op, label: entry.label };
  }

  /** 生成面向 AI Agent 的 Token 紧凑场景语义快照（按需过滤 Tag、限幅对象数、折叠 3 位小数变换）。 */
  function getAgentWorldSnapshot({ maxObjects = 128, filterTag = '', includeProperties = true } = {}) {
    const limit = Math.max(1, Math.trunc(Number(maxObjects) || 128));
    const all = filterTag ? world.findGameObjectsByTag(filterTag) : world.listAllGameObjects();
    const objects = [];
    for (let i = 0; i < all.length && objects.length < limit; i += 1) {
      const go = all[i];
      if (!go || go.isDestroyed) continue;
      const p = go.transform.localPosition;
      const s = go.transform.localScale;
      const item = {
        id: go.id,
        name: go.name,
        parentId: go.transform.parent?.gameObject?.id || null,
        active: go.activeInHierarchy,
        locked: go.editorLocked ? true : undefined,
        folder: go.editorFolderPath || undefined,
        tags: go.tags.length > 0 ? go.tags : undefined,
        pos: [round3(p[0]), round3(p[1]), round3(p[2])],
        scale: (s[0] === 1 && s[1] === 1 && s[2] === 1) ? undefined : [round3(s[0]), round3(s[1]), round3(s[2])],
        prefabId: go.prefabLink?.prefabId || undefined,
        overrides: go.prefabLink?.overrides && Object.keys(go.prefabLink.overrides).length > 0 ? Object.keys(go.prefabLink.overrides) : undefined,
        components: go.components.filter((c) => c && !c.isDestroyed).map((c) => {
          const compSnap = { type: c.componentType, enabled: c.enabled };
          if (includeProperties) compSnap.props = registry ? registry.serializeComponent(c).props : cloneFieldValue(c.props || {});
          return compSnap;
        }),
      };
      objects.push(item);
    }
    return {
      worldName: world.worldName,
      objectCount: all.length,
      truncated: all.length > limit,
      scriptErrorCount: world.getScriptErrors().length,
      objects,
    };
  }

  return {
    execute,
    undo,
    redo,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    getHistoryStats: () => ({ undoDepth: undoStack.length, redoDepth: redoStack.length, maxHistory: historyLimit }),
    clearHistory: () => { undoStack.length = 0; redoStack.length = 0; },
    truncateHistoryTo: (depth = 0) => {
      const target = Math.max(0, Math.trunc(Number(depth) || 0));
      if (undoStack.length > target) undoStack.length = target;
      redoStack.length = 0;
    },
    onTransaction(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getAgentWorldSnapshot,
  };
}
