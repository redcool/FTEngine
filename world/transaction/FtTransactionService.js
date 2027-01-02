// FtTransactionService.js — 对标 UE5 FScopedTransaction 的引擎级作用域事务与撤销/重做核（<=300L，零 DOM/Three/editor 依赖/空 catch）。
// 支持任意深度嵌套合并、首次触碰自动快照、异常自动回滚、PIE 写锁定、120–240Hz 运行态 0-GC 短路及 EditorCommandStack 双向桥接。

import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';

export const FT_TRANSACTION_SERVICE_SCHEMA = 'ft.world.transaction-service/v1';

const NOOP_COMMIT = Object.freeze({ committed: false, bypassed: true, nested: false, recordCount: 0, depth: 0 });
const NOOP_TX_HANDLE = Object.freeze({
  bypassed: true,
  recordObjectBeforeMutation: () => false,
  recordObjectAfterMutation: () => false,
  recordOperation: (op) => { if (op && typeof op.doFn === 'function') op.doFn(); return false; },
});

function cloneSnapshotSafe(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') {
    try { return structuredClone(value); } catch (cloneErr) { void cloneErr; }
  }
  return JSON.parse(JSON.stringify(value));
}

function areSnapshotsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch (serErr) { void serErr; return false; }
}

function rollbackRecords(records) {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i];
    if (rec.kind === 'operation') rec.undoFn();
    else if (rec.kind === 'snapshot') rec.applyFn(cloneSnapshotSafe(rec.before), 'undo');
  }
}

function applyRecordsForward(records) {
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    if (rec.kind === 'operation') rec.doFn();
    else if (rec.kind === 'snapshot') rec.applyFn(cloneSnapshotSafe(rec.after), 'redo');
  }
}

/** 创建引擎级统一作用域事务与撤销/重做服务。 */
export function createFtTransactionService({
  maxDepth = 120, mergeWindowMs = 350, nowProvider = () => Date.now(), onError = null,
} = {}) {
  const depthLimit = clampScalar(Math.trunc(sanitizeFinite(maxDepth, 120)), 1, 2000);
  const mergeWindow = Math.max(0, sanitizeFinite(mergeWindowMs, 350));
  const undoStack = [], redoStack = [], listeners = new Set();

  let activeScope = null, scopeDepth = 0, locked = false, lockReason = '', runtimeBypass = false;
  let txSequence = 0, totalCommittedCount = 0, bypassedCallCount = 0;
  let isSyncingBridge = false, attachedStack = null, disposed = false;

  const safeNotify = (fn, arg, tag) => {
    try { fn(arg); } catch (err) { if (typeof onError === 'function') onError(err, tag); }
  };
  const emit = (kind, payload = null) => {
    if (listeners.size === 0) return;
    const history = getHistory();
    for (const listener of listeners) safeNotify(listener, { kind, payload, history }, kind);
  };
  const evictEntry = (entry, reason) => { if (entry && typeof entry.onEvict === 'function') safeNotify(() => entry.onEvict(reason), null, 'evict'); };
  const clearRedo = (reason) => { while (redoStack.length > 0) evictEntry(redoStack.pop(), reason); };
  const pushUndoEntry = (entry) => {
    undoStack.push(entry);
    while (undoStack.length > depthLimit) evictEntry(undoStack.shift(), 'capacity_overflow');
    clearRedo('new_transaction');
  };

  function recordObjectBeforeMutation(key, beforeSnapshot, applyFn, afterSnapshotProvider = null) {
    if (runtimeBypass || !activeScope) return false;
    if (typeof applyFn !== 'function') throw new TypeError('recordObjectBeforeMutation requires applyFn');
    const objectKey = String(key);
    let record = activeScope.snapshotMap.get(objectKey);
    if (!record) {
      record = {
        kind: 'snapshot', key: objectKey, before: cloneSnapshotSafe(beforeSnapshot),
        after: null, hasExplicitAfter: false, applyFn,
        afterSnapshotProvider: typeof afterSnapshotProvider === 'function' ? afterSnapshotProvider : null,
      };
      activeScope.snapshotMap.set(objectKey, record);
      activeScope.records.push(record);
    } else {
      record.applyFn = applyFn;
      if (typeof afterSnapshotProvider === 'function') record.afterSnapshotProvider = afterSnapshotProvider;
    }
    return true;
  }

  function recordObjectAfterMutation(key, afterSnapshot) {
    if (runtimeBypass || !activeScope) return false;
    const record = activeScope.snapshotMap.get(String(key));
    if (!record) return false;
    record.after = cloneSnapshotSafe(afterSnapshot);
    record.hasExplicitAfter = true;
    return true;
  }

  function recordOperation({ label = '', doFn, undoFn, onEvict = null, alreadyExecuted = false } = {}) {
    if (typeof doFn !== 'function' || typeof undoFn !== 'function') throw new TypeError('recordOperation requires doFn and undoFn');
    if (runtimeBypass) { if (!alreadyExecuted) doFn(); return false; }
    if (locked) throw new Error(`FtTransactionService locked (${lockReason || 'PIE'}): cannot record operation`);
    if (!activeScope) throw new Error('recordOperation must be called inside an active transaction');
    if (!alreadyExecuted) doFn();
    activeScope.records.push({ kind: 'operation', label: String(label || ''), doFn, undoFn, onEvict });
    return true;
  }

  const activeHandle = Object.freeze({ bypassed: false, recordObjectBeforeMutation, recordObjectAfterMutation, recordOperation });

  function beginTransaction(label = 'Transaction', { mergeKey = null } = {}) {
    if (runtimeBypass) { bypassedCallCount += 1; return { bypassed: true, depth: 0 }; }
    if (disposed) throw new Error('FtTransactionService is disposed');
    if (locked) throw new Error(`FtTransactionService locked (${lockReason || 'PIE'}): write blocked`);
    if (scopeDepth === 0) {
      activeScope = {
        id: `ft_tx_${++txSequence}`, label: String(label || 'Transaction'),
        mergeKey: mergeKey ? String(mergeKey) : null, startedAtMs: nowProvider(),
        records: [], snapshotMap: new Map(),
      };
    }
    scopeDepth += 1;
    return { bypassed: false, depth: scopeDepth, id: activeScope.id };
  }

  function abortTransaction(reason = 'aborted') {
    if (runtimeBypass || !activeScope) return false;
    const scope = activeScope;
    activeScope = null; scopeDepth = 0;
    rollbackRecords(scope.records);
    emit('abort', { id: scope.id, label: scope.label, reason: String(reason || 'aborted') });
    return true;
  }

  function commitTransaction() {
    if (runtimeBypass) return NOOP_COMMIT;
    if (scopeDepth <= 0 || !activeScope) return { committed: false, nested: false, recordCount: 0, depth: 0 };
    scopeDepth -= 1;
    if (scopeDepth > 0) return { committed: false, nested: true, recordCount: activeScope.records.length, depth: scopeDepth };

    const scope = activeScope;
    activeScope = null;
    const effective = [];
    for (const rec of scope.records) {
      if (rec.kind === 'snapshot') {
        if (!rec.hasExplicitAfter && rec.afterSnapshotProvider) rec.after = cloneSnapshotSafe(rec.afterSnapshotProvider());
        if ((!rec.hasExplicitAfter && !rec.afterSnapshotProvider) || areSnapshotsEqual(rec.before, rec.after)) continue;
      }
      effective.push(rec);
    }
    if (effective.length === 0) return { committed: false, empty: true, nested: false, recordCount: 0, depth: 0 };

    const nowMs = nowProvider(), top = undoStack[undoStack.length - 1];
    if (top && scope.mergeKey && top.mergeKey === scope.mergeKey && nowMs - top.timestampMs <= mergeWindow) {
      for (const nr of effective) {
        const prev = nr.kind === 'snapshot' ? top.records.find((r) => r.kind === 'snapshot' && r.key === nr.key) : null;
        if (prev) { prev.after = nr.after; prev.applyFn = nr.applyFn; } else top.records.push(nr);
      }
      top.label = scope.label; top.timestampMs = nowMs;
      clearRedo('merged_transaction'); totalCommittedCount += 1;
      emit('merge', { id: top.id, label: top.label, recordCount: top.records.length });
      return { committed: true, merged: true, id: top.id, label: top.label, recordCount: top.records.length, depth: 0 };
    }

    const entry = {
      id: scope.id, label: scope.label, mergeKey: scope.mergeKey, timestampMs: nowMs, records: effective,
      do() { applyRecordsForward(this.records); },
      undo() { rollbackRecords(this.records); },
      onEvict(reason) { for (const r of this.records) if (r.kind === 'operation' && typeof r.onEvict === 'function') r.onEvict(reason); },
    };
    pushUndoEntry(entry);
    totalCommittedCount += 1;
    if (attachedStack && !isSyncingBridge) {
      isSyncingBridge = true;
      try {
        attachedStack.recordExecuted({
          id: entry.id, label: entry.label, mergeKey: entry.mergeKey, timestampMs: entry.timestampMs,
          do: () => { if (!isSyncingBridge) replayFromBridge('redo'); },
          undo: () => { if (!isSyncingBridge) replayFromBridge('undo'); },
          onEvict: (reason) => entry.onEvict(reason),
        });
      } finally { isSyncingBridge = false; }
    }
    emit('commit', { id: entry.id, label: entry.label, recordCount: entry.records.length });
    return { committed: true, merged: false, id: entry.id, label: entry.label, recordCount: entry.records.length, depth: 0 };
  }

  function runTransaction(label, fn, opts = {}) {
    if (typeof fn !== 'function') throw new TypeError('runTransaction requires callback fn');
    if (runtimeBypass) { bypassedCallCount += 1; return fn(NOOP_TX_HANDLE); }
    beginTransaction(label, opts);
    try { const res = fn(activeHandle); commitTransaction(); return res; }
    catch (err) { abortTransaction(err?.message || 'exception'); throw err; }
  }

  function replayFromBridge(direction) {
    if (locked || activeScope) return null;
    const src = direction === 'undo' ? undoStack : redoStack;
    const dst = direction === 'undo' ? redoStack : undoStack;
    if (src.length === 0) return null;
    const entry = src.pop();
    if (direction === 'undo') entry.undo(); else entry.do();
    dst.push(entry);
    emit(direction, { id: entry.id, label: entry.label });
    return entry.label;
  }

  function stepHistory(direction) {
    const label = replayFromBridge(direction);
    if (label && attachedStack && !isSyncingBridge) {
      isSyncingBridge = true;
      try { if (direction === 'undo') attachedStack.undo(); else attachedStack.redo(); }
      finally { isSyncingBridge = false; }
    }
    return label;
  }

  function attachToCommandStack(commandStack) {
    if (!commandStack || typeof commandStack.recordExecuted !== 'function') throw new TypeError('attachToCommandStack requires a valid EditorCommandStack');
    attachedStack = commandStack;
    attachedStack.setLocked?.(locked, lockReason);
    return () => { if (attachedStack === commandStack) attachedStack = null; };
  }

  function getHistory() {
    const undoLabels = undoStack.map((e) => e.label);
    const redoLabels = [];
    for (let i = redoStack.length - 1; i >= 0; i -= 1) redoLabels.push(redoStack[i].label);
    return Object.freeze({
      schema: FT_TRANSACTION_SERVICE_SCHEMA, undoLabels, redoLabels,
      undoCount: undoStack.length, redoCount: redoStack.length, cursor: undoStack.length - 1, maxDepth: depthLimit,
      canUndo: !locked && !activeScope && undoStack.length > 0,
      canRedo: !locked && !activeScope && redoStack.length > 0,
      inTransaction: Boolean(activeScope), transactionDepth: scopeDepth,
      locked, lockReason, runtimeBypass, totalCommittedCount, bypassedCallCount, disposed,
    });
  }

  return {
    runTransaction, beginTransaction, commitTransaction, abortTransaction,
    recordObjectBeforeMutation, recordObjectAfterMutation, recordOperation,
    undo: () => stepHistory('undo'),
    redo: () => stepHistory('redo'),
    get canUndo() { return !locked && !activeScope && undoStack.length > 0; },
    get canRedo() { return !locked && !activeScope && redoStack.length > 0; },
    get isLocked() { return locked; },
    get isRuntimeBypass() { return runtimeBypass; },
    get inTransaction() { return Boolean(activeScope); },
    getHistory,
    subscribe(listener) { if (typeof listener !== 'function') return () => {}; listeners.add(listener); return () => listeners.delete(listener); },
    setLocked(flag, reason = '') {
      locked = Boolean(flag); lockReason = locked ? String(reason || 'PIE') : '';
      attachedStack?.setLocked?.(locked, lockReason);
      emit('lock_change', { locked, lockReason });
      return locked;
    },
    setRuntimeBypass(flag) { runtimeBypass = Boolean(flag); return runtimeBypass; },
    attachToCommandStack,
    clear() { while (undoStack.length > 0) evictEntry(undoStack.shift(), 'clear'); clearRedo('clear'); activeScope = null; scopeDepth = 0; emit('clear'); },
    dispose() { while (undoStack.length > 0) evictEntry(undoStack.shift(), 'dispose'); clearRedo('dispose'); activeScope = null; scopeDepth = 0; attachedStack = null; listeners.clear(); disposed = true; },
  };
}
