// FtFloatingWindowsToggleButton.js — 屏幕最右上角「🪟 窗口」浮动面板显隐总控按钮（与最左上角「FT」按钮对称 · <=115L）。
// 零 Three.js 依赖、兼容 Node 无头单测：
//   - 点击或按 Tab 一键隐藏 / 恢复全部已注册的浮动窗口（记忆隐藏前哪些窗口处于打开态，再次点击原样恢复）；
//   - 右键支持快速触发「还原全部面板默认位置与尺寸」。

const STYLE_ELEMENT_ID = 'ft-floating-windows-toggle-style';

function ensureButtonStyles(documentObject) {
  if (!documentObject || documentObject.getElementById(STYLE_ELEMENT_ID)) return;
  const styleElement = documentObject.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = `
.ft-win-toggle{position:fixed;top:10px;right:10px;z-index:19500;height:28px;padding:0 11px;border-radius:7px;cursor:pointer;border:1px solid rgba(56,189,248,0.55);background:rgba(15,23,42,0.92);color:#7dd3fc;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:11.6px;font-weight:700;box-shadow:0 4px 14px rgba(0,0,0,0.42);backdrop-filter:blur(10px);user-select:none;pointer-events:auto;}
.ft-win-toggle:hover{background:rgba(14,165,233,0.26);color:#fff;}
.ft-win-toggle.hidden-all{border-color:rgba(148,163,184,0.4);color:#94a3b8;background:rgba(15,23,42,0.72);}
`;
  documentObject.head.appendChild(styleElement);
}

function isEditableElement(target) {
  if (!target || typeof target !== 'object') return false;
  const tagName = String(target.tagName || '').toUpperCase();
  return tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT' || Boolean(target.isContentEditable);
}

/** 创建屏幕最右上角「🪟 窗口」一键显隐全部浮动面板按钮。 */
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
  let buttonElement = null;

  function syncButtonState(allHidden = windowManager.allPanelsHidden) {
    if (!buttonElement) return;
    buttonElement.classList.toggle('hidden-all', Boolean(allHidden));
    buttonElement.textContent = allHidden ? '🪟 窗口:隐' : '🪟 窗口';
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

  const unsubscribeHidden = windowManager.onAllPanelsHiddenChange?.((hidden) => {
    syncButtonState(hidden);
  });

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
    buttonElement.type = 'button';
    buttonElement.id = 'btn-ft-windows-toggle';
    buttonElement.className = 'ft-win-toggle';
    buttonElement.addEventListener('click', () => toggleAllWindows());
    buttonElement.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      windowManager.resetLayout();
    });
    container.appendChild(buttonElement);
    syncButtonState();
  }

  if (windowObject && typeof windowObject.addEventListener === 'function') {
    windowObject.addEventListener('keydown', handleKeyDown);
  }

  return {
    toggleAllWindows,
    setHidden: (flag) => {
      const result = windowManager.setAllPanelsHidden(Boolean(flag));
      syncButtonState(result);
      return result;
    },
    get isAllHidden() { return Boolean(windowManager.allPanelsHidden); },
    get element() { return buttonElement; },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeHidden?.();
      if (windowObject && typeof windowObject.removeEventListener === 'function') {
        windowObject.removeEventListener('keydown', handleKeyDown);
      }
      buttonElement?.remove?.();
      buttonElement = null;
    },
  };
}
