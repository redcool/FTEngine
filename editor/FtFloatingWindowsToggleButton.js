// FtFloatingWindowsToggleButton.js — 屏幕最右上角「窗口」浮动面板显隐总控按钮（100% FtUiTokens + SVG 0 Emoji · <=115L）。
// 点击或按 Tab 一键隐藏 / 恢复全部已注册浮动窗口；右键支持快速触发「还原全部面板默认位置与尺寸」。

import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';

const STYLE_ELEMENT_ID = 'ft-floating-windows-toggle-style-v2';

function ensureButtonStyles(documentObject) {
  if (!documentObject || typeof documentObject.createElement !== 'function') return;
  injectFtUiTokens(documentObject);
  if (documentObject.getElementById?.(STYLE_ELEMENT_ID)) return;
  const styleElement = documentObject.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = [
    '.ft-win-toggle{position:fixed;top:10px;right:10px;z-index:19500;height:28px;padding:0 10px;border-radius:7px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;border:1px solid var(--ft-border-focus,rgba(90,143,163,.55));background:var(--ft-surface,rgba(23,25,28,.95));color:var(--ft-accent-hi,#72A6B9);font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:11.6px;font-weight:700;box-shadow:0 4px 14px rgba(0,0,0,.42);backdrop-filter:blur(10px);user-select:none;pointer-events:auto;}',
    '.ft-win-toggle:hover{background:var(--ft-accent-bg,rgba(90,143,163,.24));color:var(--ft-text-1,#DED9CE);}',
    '.ft-win-toggle.hidden-all{border-color:var(--ft-border,rgba(222,217,206,.18));color:var(--ft-text-2,#9A968D);background:var(--ft-bg-1,#17191C);}',
  ].join('\n');
  (documentObject.head || documentObject.documentElement)?.appendChild?.(styleElement);
}

function isEditableElement(target) {
  if (!target || typeof target !== 'object') return false;
  const tagName = String(target.tagName || '').toUpperCase();
  return tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT' || Boolean(target.isContentEditable);
}

/** 创建屏幕最右上角「窗口」一键显隐全部浮动面板按钮（零 Emoji，支持 3 主题同步）。 */
export function createFtFloatingWindowsToggleButton({
  windowManager,
  container = typeof document !== 'undefined' ? document.body : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  enableTabHotkey = true,
  onToggle = null,
} = {}) {
  if (!windowManager || typeof windowManager.toggleAllPanelsHidden !== 'function') {
    throw new TypeError('FtFloatingWindowsToggleButton: missing valid windowManager');
  }

  let disposed = false;
  const documentObject = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let buttonElement = null, labelSpan = null;

  function syncButtonState(allHidden = windowManager.allPanelsHidden) {
    if (!buttonElement) return;
    buttonElement.classList?.toggle?.('hidden-all', Boolean(allHidden));
    if (labelSpan) labelSpan.textContent = allHidden ? '窗口:隐' : '窗口';
    else buttonElement.textContent = allHidden ? '窗口:隐' : '窗口';
    buttonElement.title = allHidden
      ? '已隐藏全部浮动窗口，点击或按 Tab 原样恢复（右键还原默认布局）'
      : '点击或按 Tab 一键隐藏全部浮动窗口（右键还原默认布局）';
  }

  function toggleAllWindows() {
    const nextHidden = windowManager.toggleAllPanelsHidden();
    syncButtonState(nextHidden);
    onToggle?.(nextHidden);
    return nextHidden;
  }

  const unsubscribeHidden = windowManager.onAllPanelsHiddenChange?.((hidden) => syncButtonState(hidden));
  function handleKeyDown(event) {
    if (disposed || !enableTabHotkey || isEditableElement(event?.target)) return;
    if (event?.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault?.();
      toggleAllWindows();
    }
  }

  if (documentObject && container) {
    ensureButtonStyles(documentObject);
    buttonElement = documentObject.createElement('button');
    buttonElement.type = 'button'; buttonElement.id = 'btn-ft-windows-toggle'; buttonElement.className = 'ft-win-toggle';
    const ico = createFtIcon('layout', { doc: documentObject, size: 13 });
    if (ico) buttonElement.appendChild(ico);
    labelSpan = documentObject.createElement('span');
    buttonElement.appendChild(labelSpan);
    buttonElement.addEventListener('click', () => toggleAllWindows());
    buttonElement.addEventListener('contextmenu', (event) => { event.preventDefault(); windowManager.resetLayout(); });
    container.appendChild(buttonElement);
    syncButtonState();
  }

  windowObject?.addEventListener?.('keydown', handleKeyDown);

  return {
    toggleAllWindows,
    setHidden: (flag) => { const r = windowManager.setAllPanelsHidden(Boolean(flag)); syncButtonState(r); return r; },
    get isAllHidden() { return Boolean(windowManager.allPanelsHidden); },
    get element() { return buttonElement; },
    dispose() {
      if (disposed) return;
      disposed = true; unsubscribeHidden?.();
      windowObject?.removeEventListener?.('keydown', handleKeyDown);
      buttonElement?.remove?.();
      buttonElement = null; labelSpan = null;
    },
  };
}
