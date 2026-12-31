// FtUndoHistoryPanel.js — 统一 FtPanelFrame 操作历史面板与撤销/重做轻提示组件（32px [▾][↺][×] + 100% FtUiTokens + 0 Emoji · <=280L）。
// 零 Three.js / 纯消费 EditorCommandStack / 0 动态 HTML 拼接 / 4 轮 +0/+0 / --release 0 B 物理剥离。

import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';

const STYLE_ELEMENT_ID = 'ft-undo-history-panel-style-v2';

function ensureUndoHistoryStyles(documentObject) {
  if (!documentObject || typeof documentObject.createElement !== 'function') return;
  injectFtUiTokens(documentObject);
  if (documentObject.getElementById?.(STYLE_ELEMENT_ID)) return;
  const styleElement = documentObject.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = [
    '.ft-pframe.ft-hist-panel{top:164px;right:14px;width:304px;height:360px;z-index:var(--z-dock-panel,400);display:none;pointer-events:auto;}',
    '.ft-hist-status{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 8px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));background:var(--ft-bg-1,#17191C);flex-shrink:0;}',
    '.ft-hist-badge{font:600 10px/1.4 ui-monospace,Consolas,monospace;padding:1px 7px;border-radius:999px;border:1px solid var(--ft-border,rgba(222,217,206,.16));white-space:nowrap;}',
    '.ft-hist-badge.clean{background:var(--ft-play-bg,rgba(90,148,120,.18));border-color:rgba(90,148,120,.5);color:var(--ft-play-hi,#70AE90);}',
    '.ft-hist-badge.dirty{background:var(--ft-gold-bg,rgba(196,155,92,.18));border-color:rgba(196,155,92,.55);color:var(--ft-gold,#C49B5C);}',
    '.ft-hist-badge.locked{background:rgba(182,91,82,.2);border-color:rgba(182,91,82,.55);color:var(--ft-danger,#B65B52);}',
    '.ft-hist-bar{display:flex;align-items:center;gap:5px;padding:6px 8px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));background:var(--ft-bg-1,#17191C);flex-shrink:0;}',
    '.ft-hist-btn{cursor:pointer;display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.18));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font-size:11px;white-space:nowrap;}',
    '.ft-hist-btn:hover:not(:disabled){border-color:var(--ft-border-focus,rgba(90,143,163,.62));background:var(--ft-accent-bg,rgba(90,143,163,.2));}',
    '.ft-hist-btn:disabled{opacity:.42;cursor:not-allowed;}',
    '.ft-hist-list{flex:1;overflow-y:auto;overflow-x:hidden;padding:6px 8px;display:flex;flex-direction:column;gap:3px;min-height:0;}',
    '.ft-hist-row{cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4.5px 7px;border-radius:5px;background:var(--ft-bg-1,#17191C);border:1px solid transparent;font-size:11.2px;color:var(--ft-text-1,#DED9CE);}',
    '.ft-hist-row:hover{border-color:var(--ft-border-focus,rgba(90,143,163,.48));background:var(--ft-bg-3,#24282D);}',
    '.ft-hist-row.current{background:var(--ft-accent-bg,rgba(90,143,163,.22));border-color:var(--ft-border-focus,rgba(90,143,163,.66));color:var(--ft-text-1,#DED9CE);font-weight:600;}',
    '.ft-hist-row.redo{opacity:.52;border-style:dashed;border-color:var(--ft-border,rgba(222,217,206,.18));}',
    '.ft-hist-tag{display:inline-flex;align-items:center;gap:3px;font:600 9.8px ui-monospace,Consolas,monospace;color:var(--ft-play-hi,#70AE90);white-space:nowrap;flex-shrink:0;}',
    '.ft-hist-toast{position:fixed;bottom:26px;left:50%;transform:translateX(-50%);z-index:var(--z-toast,1000);padding:6px 14px;border-radius:999px;background:var(--ft-surface,rgba(23,25,28,.96));border:1px solid var(--ft-border-focus,rgba(90,143,163,.62));color:var(--ft-text-1,#DED9CE);font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:12px;font-weight:600;box-shadow:0 8px 26px rgba(0,0,0,.55);pointer-events:none;opacity:0;transition:opacity .16s ease;}',
    '.ft-hist-toast.show{opacity:1;}',
  ].join('\n');
  (documentObject.head || documentObject.documentElement)?.appendChild?.(styleElement);
}

/** 创建统一 FtPanelFrame 的操作历史浮动面板与撤销/重做轻提示控件。 */
export function createFtUndoHistoryPanel({
  commandStack,
  container = typeof document !== 'undefined' ? document.body : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null,
  panelId = 'ft_undo_history',
  initiallyOpen = false,
  onVisibilityChange = null,
} = {}) {
  if (!commandStack || typeof commandStack.listHistory !== 'function') {
    throw new TypeError('FtUndoHistoryPanel: missing valid commandStack');
  }

  let isOpen = Boolean(initiallyOpen), disposed = false, toastTimer = null;
  const documentObject = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let frame = null, panelElement = null, statusBadgeElement = null, countLabelElement = null;
  let undoButton = null, redoButton = null, clearButton = null, listElement = null, toastElement = null;

  function showToast(message, durationMs = 1350) {
    if (!toastElement || disposed || !message) return;
    toastElement.textContent = String(message);
    toastElement.classList?.add?.('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastElement?.classList?.remove?.('show');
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
      statusBadgeElement.textContent = history.lockReason ? `已锁定 · ${history.lockReason}` : '已锁定';
      frame?.setBadge?.('锁定');
    } else if (history.isDirty) {
      statusBadgeElement.className = 'ft-hist-badge dirty';
      statusBadgeElement.textContent = '* 未保存';
      frame?.setBadge?.('未保存');
    } else {
      statusBadgeElement.className = 'ft-hist-badge clean';
      statusBadgeElement.textContent = '已保存';
      frame?.setBadge?.('已保存');
    }
    if (countLabelElement) countLabelElement.textContent = `${history.entries.length} 步`;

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
        const saveIco = createFtIcon('save', { doc: documentObject, size: 11 });
        if (saveIco) savedTag.appendChild(saveIco);
        const saveTxt = documentObject.createElement('span'); saveTxt.textContent = '保存点';
        savedTag.appendChild(saveTxt);
        row.appendChild(savedTag);
      }
      row.addEventListener('click', () => {
        if (history.locked) return;
        const result = commandStack.jumpTo(index);
        if (result.movedSteps > 0) {
          showToast(result.direction === 'undo' ? `已回退 ${result.movedSteps} 步` : `已重做 ${result.movedSteps} 步`);
        }
      });
      listElement.appendChild(row);
    };

    appendRow({ index: -1, label: '初始场景状态', isCurrent: history.currentIndex === -1, isSaved: history.savedIndex === -1, isRedo: false });
    for (const entry of history.entries) appendRow(entry);
  }

  function open() {
    isOpen = true;
    if (windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false);
    onVisibilityChange?.(true);
    renderPanel();
    windowManager?.bringToFront?.(panelId);
  }
  function close() { isOpen = false; onVisibilityChange?.(false); renderPanel(); }
  function toggle() { if (isOpen) close(); else open(); }

  const unsubscribeStack = commandStack.onChange(() => { if (isOpen && !disposed) renderPanel(); });

  if (documentObject && container) {
    ensureUndoHistoryStyles(documentObject);
    frame = createFtPanelFrame({
      container, doc: documentObject, windowObj: windowObject, panelId, title: '操作历史', icon: 'history',
      shortcut: 'Ctrl+H', badge: '已保存', className: 'ft-hist-panel', windowManager,
      minWidth: 250, minHeight: 190, maxWidth: 460, onClose: () => close(),
    });
    panelElement = frame.root;
    panelElement.id = 'ft-undo-history-panel';

    const statusBar = documentObject.createElement('div');
    statusBar.className = 'ft-hist-status';
    statusBadgeElement = documentObject.createElement('span');
    statusBadgeElement.className = 'ft-hist-badge clean';
    countLabelElement = documentObject.createElement('span');
    countLabelElement.style.cssText = 'font:10.4px ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);';
    statusBar.append(statusBadgeElement, countLabelElement);

    const toolbar = documentObject.createElement('div');
    toolbar.className = 'ft-hist-bar';
    const mkBtn = (iconName, label, onClick) => {
      const b = documentObject.createElement('button');
      b.type = 'button'; b.className = 'ft-hist-btn';
      if (iconName) { const ic = createFtIcon(iconName, { doc: documentObject, size: 12 }); if (ic) b.appendChild(ic); }
      const sp = documentObject.createElement('span'); sp.textContent = label;
      b.appendChild(sp);
      b.addEventListener('click', onClick);
      return b;
    };
    undoButton = mkBtn('undo', '撤销', () => { const label = commandStack.undo(); if (label) showToast(`已撤销：${label}`); });
    redoButton = mkBtn('redo', '重做', () => { const label = commandStack.redo(); if (label) showToast(`已重做：${label}`); });
    clearButton = mkBtn(null, '清空', () => { commandStack.clear(); showToast('已清空操作历史'); });
    clearButton.style.marginLeft = 'auto';
    toolbar.append(undoButton, redoButton, clearButton);

    listElement = documentObject.createElement('div');
    listElement.className = 'ft-hist-list';
    frame.body.append(statusBar, toolbar, listElement);

    toastElement = documentObject.createElement('div');
    toastElement.className = 'ft-hist-toast';
    container.appendChild(toastElement);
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
      frame?.dispose?.();
      toastElement?.remove?.();
      frame = null; panelElement = null; toastElement = null;
    },
  };
}
