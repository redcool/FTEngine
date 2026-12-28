// FtUndoHistoryPanel.js — 独立可折叠/拖拽/缩放的操作历史面板与撤销/重做轻提示组件（零 Three.js / 纯消费 EditorCommandStack · <=235L）。
// 特性：
//   - 实时列出全部历史操作、当前指针位置、💾 保存点锚点与灰色可重做分支；
//   - 点击任意历史行一键多步跳转（commandStack.jumpTo），支持快捷撤销/重做/清空与 Play 态锁定提示；
//   - 内置屏幕底部非阻塞 Toast 轻提示（1.3s 自动淡隐，pointer-events: none）。

const STYLE_ELEMENT_ID = 'ft-undo-history-panel-style';

function ensureUndoHistoryStyles(documentObject) {
  if (!documentObject || documentObject.getElementById(STYLE_ELEMENT_ID)) return;
  const styleElement = documentObject.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = `
.ft-hist-panel{position:fixed;top:164px;right:14px;width:300px;height:360px;z-index:36;display:flex;flex-direction:column;background:rgba(9,14,26,0.95);backdrop-filter:blur(12px);border:1px solid rgba(56,189,248,0.48);border-radius:11px;box-shadow:0 14px 36px rgba(0,0,0,0.62);color:#e2e8f0;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:11.5px;pointer-events:auto;overflow:hidden;}
.ft-hist-head{display:flex;align-items:center;gap:6px;padding:7px 9px;border-bottom:1px solid rgba(148,163,184,0.22);background:rgba(15,23,42,0.92);}
.ft-hist-head b{color:#38bdf8;font-size:12px;white-space:nowrap;}
.ft-hist-badge{font-size:10px;padding:1px 6px;border-radius:999px;font-family:ui-monospace,Consolas,monospace;}
.ft-hist-badge.clean{background:rgba(16,185,129,0.16);border:1px solid rgba(16,185,129,0.45);color:#34d399;}
.ft-hist-badge.dirty{background:rgba(245,158,11,0.18);border:1px solid rgba(251,191,36,0.55);color:#fbbf24;}
.ft-hist-badge.locked{background:rgba(239,68,68,0.18);border:1px solid rgba(248,113,113,0.5);color:#fca5a5;}
.ft-hist-bar{display:flex;align-items:center;gap:5px;padding:6px 8px;border-bottom:1px solid rgba(148,163,184,0.18);background:rgba(15,23,42,0.65);}
.ft-hist-btn{cursor:pointer;padding:3px 7px;border-radius:5px;border:1px solid rgba(148,163,184,0.34);background:rgba(30,41,59,0.9);color:#e2e8f0;font-size:11px;white-space:nowrap;}
.ft-hist-btn:hover:not(:disabled){border-color:#38bdf8;color:#fff;}
.ft-hist-btn:disabled{opacity:0.4;cursor:not-allowed;}
.ft-hist-list{flex:1;overflow-y:auto;padding:6px 8px;display:flex;flex-direction:column;gap:3px;min-height:0;}
.ft-hist-row{cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 7px;border-radius:5px;background:rgba(15,23,42,0.68);border:1px solid transparent;font-size:11.2px;}
.ft-hist-row:hover{border-color:rgba(56,189,248,0.45);}
.ft-hist-row.current{background:rgba(14,165,233,0.24);border-color:#38bdf8;color:#fff;font-weight:600;}
.ft-hist-row.redo{opacity:0.52;border-style:dashed;border-color:rgba(148,163,184,0.28);}
.ft-hist-tag{font-size:9.8px;color:#34d399;white-space:nowrap;}
.ft-hist-toast{position:fixed;bottom:26px;left:50%;transform:translateX(-50%);z-index:19800;padding:6px 14px;border-radius:999px;background:rgba(15,23,42,0.94);border:1px solid rgba(56,189,248,0.58);color:#f8fafc;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:12px;font-weight:600;box-shadow:0 8px 26px rgba(0,0,0,0.55);pointer-events:none;opacity:0;transition:opacity 0.16s ease;}
.ft-hist-toast.show{opacity:1;}
`;
  documentObject.head.appendChild(styleElement);
}

/** 创建独立的操作历史浮动面板与撤销/重做轻提示控件。 */
export function createFtUndoHistoryPanel({
  commandStack,
  container = typeof document !== 'undefined' ? document.body : null,
  windowManager = null,
  panelId = 'ft_undo_history',
  initiallyOpen = false,
  onVisibilityChange = null,
} = {}) {
  if (!commandStack || typeof commandStack.listHistory !== 'function') {
    throw new TypeError('FtUndoHistoryPanel: missing valid commandStack');
  }

  let isOpen = Boolean(initiallyOpen);
  let disposed = false;
  let toastTimer = null;

  const documentObject = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let panelElement = null;
  let bodyWrapElement = null;
  let statusBadgeElement = null;
  let undoButton = null;
  let redoButton = null;
  let clearButton = null;
  let listElement = null;
  let toastElement = null;

  function showToast(message, durationMs = 1350) {
    if (!toastElement || disposed || !message) return;
    toastElement.textContent = String(message);
    toastElement.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastElement?.classList?.remove('show');
      toastTimer = null;
    }, Math.max(400, Number(durationMs) || 1350));
  }

  function renderPanel() {
    if (!panelElement || disposed) return;
    panelElement.style.display = isOpen ? 'flex' : 'none';
    if (!isOpen) return;

    const history = commandStack.listHistory();
    const summary = commandStack.getHistorySummary();

    if (history.locked) {
      statusBadgeElement.className = 'ft-hist-badge locked';
      statusBadgeElement.textContent = history.lockReason ? `🔒 ${history.lockReason}` : '🔒 已锁定';
    } else if (history.isDirty) {
      statusBadgeElement.className = 'ft-hist-badge dirty';
      statusBadgeElement.textContent = '* 未保存';
    } else {
      statusBadgeElement.className = 'ft-hist-badge clean';
      statusBadgeElement.textContent = '✓ 已保存';
    }

    undoButton.disabled = !summary.canUndo;
    undoButton.title = summary.lastUndoLabel ? `撤销：${summary.lastUndoLabel} (Ctrl+Z)` : '无可撤销操作';
    redoButton.disabled = !summary.canRedo;
    redoButton.title = summary.lastRedoLabel ? `重做：${summary.lastRedoLabel} (Ctrl+Y)` : '无可重做操作';
    clearButton.disabled = history.locked || history.entries.length === 0;

    listElement.textContent = '';

    const appendRow = ({ index, label, isCurrent, isSaved, isRedo }) => {
      const row = documentObject.createElement('div');
      row.className = `ft-hist-row${isCurrent ? ' current' : ''}${isRedo ? ' redo' : ''}`;
      const textSpan = documentObject.createElement('span');
      textSpan.textContent = index < 0 ? '0. 初始场景状态' : `${index + 1}. ${label}`;
      row.appendChild(textSpan);
      if (isSaved) {
        const savedTag = documentObject.createElement('span');
        savedTag.className = 'ft-hist-tag';
        savedTag.textContent = '💾 保存点';
        row.appendChild(savedTag);
      }
      row.addEventListener('click', () => {
        if (history.locked) return;
        const result = commandStack.jumpTo(index);
        if (result.movedSteps > 0) {
          showToast(result.direction === 'undo'
            ? `↶ 已回退 ${result.movedSteps} 步`
            : `↷ 已重做 ${result.movedSteps} 步`);
        }
      });
      listElement.appendChild(row);
    };

    appendRow({
      index: -1,
      label: '初始场景状态',
      isCurrent: history.currentIndex === -1,
      isSaved: history.savedIndex === -1,
      isRedo: false,
    });
    for (const entry of history.entries) {
      appendRow(entry);
    }
  }

  function open() {
    isOpen = true;
    if (windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false);
    onVisibilityChange?.(true);
    renderPanel();
    windowManager?.bringToFront?.(panelId);
  }

  function close() {
    isOpen = false;
    onVisibilityChange?.(false);
    renderPanel();
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  const unsubscribeStack = commandStack.onChange(() => {
    if (isOpen && !disposed) renderPanel();
  });

  if (documentObject && container) {
    ensureUndoHistoryStyles(documentObject);
    panelElement = documentObject.createElement('div');
    panelElement.className = 'ft-hist-panel';
    panelElement.id = 'ft-undo-history-panel';

    const headerElement = documentObject.createElement('div');
    headerElement.className = 'ft-hist-head';
    const titleElement = documentObject.createElement('b');
    titleElement.textContent = '🕘 操作历史';
    statusBadgeElement = documentObject.createElement('span');
    statusBadgeElement.className = 'ft-hist-badge clean';
    const closeButton = documentObject.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'ft-hist-btn';
    closeButton.textContent = '✕';
    closeButton.addEventListener('click', () => close());
    headerElement.append(titleElement, statusBadgeElement, closeButton);

    bodyWrapElement = documentObject.createElement('div');
    bodyWrapElement.style.cssText = 'display:flex;flex-direction:column;flex:1;min-height:0;';

    const toolbar = documentObject.createElement('div');
    toolbar.className = 'ft-hist-bar';
    undoButton = documentObject.createElement('button');
    undoButton.type = 'button';
    undoButton.className = 'ft-hist-btn';
    undoButton.textContent = '↶ 撤销';
    undoButton.addEventListener('click', () => {
      const label = commandStack.undo();
      if (label) showToast(`↶ 已撤销：${label}`);
    });
    redoButton = documentObject.createElement('button');
    redoButton.type = 'button';
    redoButton.className = 'ft-hist-btn';
    redoButton.textContent = '↷ 重做';
    redoButton.addEventListener('click', () => {
      const label = commandStack.redo();
      if (label) showToast(`↷ 已重做：${label}`);
    });
    clearButton = documentObject.createElement('button');
    clearButton.type = 'button';
    clearButton.className = 'ft-hist-btn';
    clearButton.style.marginLeft = 'auto';
    clearButton.textContent = '清空';
    clearButton.addEventListener('click', () => {
      commandStack.clear();
      showToast('已清空操作历史');
    });
    toolbar.append(undoButton, redoButton, clearButton);

    listElement = documentObject.createElement('div');
    listElement.className = 'ft-hist-list';
    bodyWrapElement.append(toolbar, listElement);

    panelElement.append(headerElement, bodyWrapElement);
    container.appendChild(panelElement);

    toastElement = documentObject.createElement('div');
    toastElement.className = 'ft-hist-toast';
    container.appendChild(toastElement);

    windowManager?.registerPanel?.(panelId, panelElement, {
      dragHandleEl: headerElement,
      bodyEl: bodyWrapElement,
      injectHeaderControls: true,
      minWidth: 250,
      minHeight: 190,
      maxWidth: 460,
    });
    renderPanel();
  }

  return {
    open, close, toggle, showToast, refresh: renderPanel,
    get isOpen() { return isOpen; },
    getSnapshot: () => ({ isOpen, ...commandStack.listHistory() }),
    dispose() {
      if (disposed) return;
      disposed = true;
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
      unsubscribeStack?.();
      windowManager?.unregisterPanel?.(panelId);
      panelElement?.remove?.();
      toastElement?.remove?.();
      panelElement = null;
      toastElement = null;
    },
  };
}
