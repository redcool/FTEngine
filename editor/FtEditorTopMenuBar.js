// FtEditorTopMenuBar.js — FTEditor 左上角「FT」展开式固定 6 大菜单栏（零 Three / 零重叠 0 px² / CSS 令牌 / 0 .innerHTML · <=250L）。
// 布局纪律：
//   - inline 模式（内嵌 Flex 顶栏）：自然参与 Flex 流式排布，与同级按钮严格 0 px² 重叠；
//   - floating 模式（挂于 body）：点击「FT」后菜单条锚定于按钮正下方（top: 34px; left: 0），绝不遮挡同行顶栏快捷钮与标题。

import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { clearDomChildren } from './ui-core/FtSafeDom.js';

const STYLE_ELEMENT_ID = 'ft-editor-top-menu-bar-style';

function ensureMenuBarStyles(documentObject) {
  if (!documentObject || typeof documentObject.createElement !== 'function') return;
  injectFtUiTokens(documentObject);
  if (documentObject.getElementById?.(STYLE_ELEMENT_ID)) return;
  const styleElement = documentObject.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = `
.ft-menu-shell{position:fixed;top:9px;left:10px;z-index:var(--z-top-menubar,21000);display:inline-flex;align-items:center;gap:4px;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:12px;color:var(--ft-text-1,#DED9CE);user-select:none;pointer-events:auto;}
.ft-menu-shell.inline{position:relative;top:auto;left:auto;flex-shrink:0;z-index:var(--z-top-menubar,21000);}
.ft-logo-button{cursor:pointer;height:28px;padding:0 11px;border-radius:7px;border:1px solid var(--ft-border-focus,rgba(90,143,163,0.62));background:var(--ft-accent-bg,rgba(90,143,163,0.28));color:var(--ft-text-1,#DED9CE);font-weight:800;letter-spacing:0.8px;font-size:12px;box-shadow:0 4px 14px rgba(0,0,0,0.42);}
.ft-logo-button:hover{filter:brightness(1.12);}
.ft-logo-button.expanded{border-color:var(--ft-gold,#C49B5C);box-shadow:0 4px 16px rgba(0,0,0,0.48);}
.ft-menu-strip{position:absolute;top:34px;left:0;display:flex;align-items:center;gap:2px;height:30px;padding:0 6px;border-radius:7px;background:var(--ft-surface-menu,rgba(24,27,31,0.97));border:1px solid var(--ft-border,rgba(222,217,206,0.18));backdrop-filter:blur(10px);box-shadow:0 10px 26px rgba(0,0,0,0.52);white-space:nowrap;z-index:var(--z-top-menubar,21000);}
.ft-menu-shell.inline .ft-menu-strip{position:relative;top:auto;left:auto;height:28px;box-shadow:none;}
.ft-menu-group{position:relative;}
.ft-menu-trigger{cursor:pointer;height:22px;padding:0 10px;border-radius:5px;border:1px solid transparent;background:transparent;color:var(--ft-text-1,#DED9CE);font-size:11.6px;font-weight:500;white-space:nowrap;}
.ft-menu-trigger:hover,.ft-menu-trigger.open{background:var(--ft-accent-bg,rgba(90,143,163,0.22));border-color:var(--ft-border-focus,rgba(90,143,163,0.55));}
.ft-menu-dropdown{position:absolute;top:30px;left:0;min-width:228px;padding:5px;border-radius:8px;background:var(--ft-surface-menu,rgba(24,27,31,0.98));border:1px solid var(--ft-border,rgba(222,217,206,0.2));box-shadow:0 14px 32px rgba(0,0,0,0.62);display:flex;flex-direction:column;gap:2px;z-index:var(--z-top-menubar-dropdown,21100);}
.ft-menu-sep{height:1px;margin:3px 4px;background:var(--ft-border-subtle,rgba(222,217,206,0.1));}
.ft-menu-item{cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:5px 8px;border-radius:5px;border:none;background:transparent;color:var(--ft-text-1,#DED9CE);font-size:11.5px;text-align:left;}
.ft-menu-item:hover:not(:disabled){background:var(--ft-accent-bg,rgba(90,143,163,0.22));}
.ft-menu-item:disabled{opacity:0.4;cursor:not-allowed;color:var(--ft-text-3,#6D6A63);}
.ft-menu-left{display:inline-flex;align-items:center;gap:6px;min-width:0;}
.ft-menu-check{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;color:var(--ft-play-hi,#70AE90);flex-shrink:0;}
.ft-menu-shortcut{font-family:ui-monospace,Consolas,monospace;font-size:10.3px;color:var(--ft-text-2,#9A968D);white-space:nowrap;flex-shrink:0;}
`;
  (documentObject.head || documentObject.documentElement)?.appendChild?.(styleElement);
}

/** 创建左上角「FT」按钮与可展开固定 6 大主菜单栏（支持 inline / floating 零重叠布局）。 */
export function createFtEditorTopMenuBar({
  menuRegistry,
  container = typeof document !== 'undefined' ? document.body : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  initiallyExpanded = false,
  enableAltMHotkey = true,
  brandLabel = 'FT',
  inline = null,
} = {}) {
  if (!menuRegistry || typeof menuRegistry.listMenus !== 'function') {
    throw new TypeError('FtEditorTopMenuBar: missing valid menuRegistry');
  }

  let isExpanded = Boolean(initiallyExpanded);
  let activeGroupId = null;
  let disposed = false;

  const documentObject = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const isInline = inline !== null
    ? Boolean(inline)
    : Boolean(container && documentObject && container !== documentObject.body && container !== documentObject.documentElement);
  let shellElement = null;
  let logoButton = null;
  let menuStripElement = null;
  const elevatedAncestors = [];

  function renderMenuBar() {
    if (!shellElement || !logoButton || !menuStripElement || disposed) return;
    logoButton.classList.toggle('expanded', isExpanded);
    menuStripElement.style.display = isExpanded ? 'flex' : 'none';
    if (!isExpanded) return;

    const menus = menuRegistry.listMenus();
    clearDomChildren(menuStripElement);

    for (const group of menus) {
      if (group.items.length === 0) continue;
      const groupWrapper = documentObject.createElement('div');
      groupWrapper.className = 'ft-menu-group';
      groupWrapper.dataset.ftMenuGroup = group.id;

      const triggerButton = documentObject.createElement('button');
      triggerButton.type = 'button';
      triggerButton.className = `ft-menu-trigger${activeGroupId === group.id ? ' open' : ''}`;
      triggerButton.dataset.ftMenuTrigger = group.id;
      triggerButton.textContent = group.label;
      triggerButton.addEventListener('click', (event) => {
        event.stopPropagation();
        activeGroupId = activeGroupId === group.id ? null : group.id;
        renderMenuBar();
      });
      triggerButton.addEventListener('mouseenter', () => {
        if (activeGroupId && activeGroupId !== group.id) {
          activeGroupId = group.id;
          renderMenuBar();
        }
      });
      groupWrapper.appendChild(triggerButton);

      if (activeGroupId === group.id) {
        const dropdownElement = documentObject.createElement('div');
        dropdownElement.className = 'ft-menu-dropdown';
        dropdownElement.dataset.ftMenuDropdown = group.id;
        for (const item of group.items) {
          if (item.separatorBefore) {
            const separator = documentObject.createElement('div');
            separator.className = 'ft-menu-sep';
            dropdownElement.appendChild(separator);
          }
          const itemButton = documentObject.createElement('button');
          itemButton.type = 'button';
          itemButton.className = 'ft-menu-item';
          itemButton.dataset.ftMenuItem = item.id;
          itemButton.disabled = !item.enabled;

          const leftPart = documentObject.createElement('span');
          leftPart.className = 'ft-menu-left';
          const checkSpan = documentObject.createElement('span');
          checkSpan.className = 'ft-menu-check';
          if (item.checked === true) {
            const chkIco = createFtIcon('check', { doc: documentObject, size: 12 });
            if (chkIco) checkSpan.appendChild(chkIco);
          }
          const lblSpan = documentObject.createElement('span');
          lblSpan.textContent = item.label;
          leftPart.append(checkSpan, lblSpan);

          const shortcutSpan = documentObject.createElement('span');
          shortcutSpan.className = 'ft-menu-shortcut';
          shortcutSpan.textContent = item.shortcut;

          itemButton.append(leftPart, shortcutSpan);
          itemButton.addEventListener('click', (event) => {
            event.stopPropagation();
            if (!item.enabled) return;
            activeGroupId = null;
            menuRegistry.triggerItem(item.id);
            renderMenuBar();
          });
          dropdownElement.appendChild(itemButton);
        }
        groupWrapper.appendChild(dropdownElement);
      }

      menuStripElement.appendChild(groupWrapper);
    }
  }

  function expandMenuBar() { isExpanded = true; renderMenuBar(); }
  function collapseMenuBar() { isExpanded = false; activeGroupId = null; renderMenuBar(); }
  function toggleMenuBar() { if (isExpanded) collapseMenuBar(); else expandMenuBar(); }
  function openGroup(groupId) { isExpanded = true; activeGroupId = String(groupId || '') || null; renderMenuBar(); }
  function closeDropdown() { if (!activeGroupId) return; activeGroupId = null; renderMenuBar(); }

  const unsubscribeRegistry = menuRegistry.onChange(() => { if (!disposed) renderMenuBar(); });
  function handleWindowClick() { closeDropdown(); }
  function handleKeyDown(event) {
    if (disposed) return;
    if (enableAltMHotkey && event?.altKey && String(event.key || '').toLowerCase() === 'm') {
      event.preventDefault?.(); toggleMenuBar();
    } else if (event?.key === 'Escape' && activeGroupId) {
      closeDropdown();
    }
  }

  if (documentObject && container) {
    ensureMenuBarStyles(documentObject);
    shellElement = documentObject.createElement('div');
    shellElement.className = isInline ? 'ft-menu-shell inline' : 'ft-menu-shell';
    shellElement.id = 'ft-editor-top-menu-bar';
    shellElement.dataset.ftMenuLayout = isInline ? 'inline' : 'floating';

    logoButton = documentObject.createElement('button');
    logoButton.type = 'button';
    logoButton.className = 'ft-logo-button';
    logoButton.id = 'btn-ft-menu-logo';
    logoButton.title = '展开 / 收起 FT 固定 6 大菜单栏 (Alt+M)';
    logoButton.textContent = brandLabel;
    logoButton.addEventListener('click', (event) => { event.stopPropagation(); toggleMenuBar(); });

    menuStripElement = documentObject.createElement('div');
    menuStripElement.className = 'ft-menu-strip';
    menuStripElement.dataset.ftMenuStrip = '1';

    shellElement.append(logoButton, menuStripElement);
    container.appendChild(shellElement);
    // Inline 模式下抬升宿主顶栏堆叠上下文至 --z-top-menubar (21000)，确保下拉菜单绝不被 Outliner/Inspector/侧栏截断
    if (isInline) {
      let anc = container;
      for (let depth = 0; depth < 2 && anc && anc !== documentObject.body && anc !== documentObject.documentElement; depth += 1) {
        if (anc.style) {
          const prevZ = anc.style.zIndex || '';
          const prevPos = anc.style.position || '';
          elevatedAncestors.push({ el: anc, prevZ, prevPos });
          anc.style.zIndex = 'var(--z-top-menubar, 21000)';
          if (!prevPos && windowObject?.getComputedStyle?.(anc)?.position === 'static') anc.style.position = 'relative';
        }
        anc = anc.parentNode;
      }
    }
    renderMenuBar();
  }

  windowObject?.addEventListener?.('click', handleWindowClick);
  windowObject?.addEventListener?.('keydown', handleKeyDown);

  return {
    expandMenuBar, collapseMenuBar, toggleMenuBar, openGroup, closeDropdown, refresh: renderMenuBar,
    getState: () => ({ isExpanded, activeGroupId, isInline, menuCount: menuRegistry.listMenus().length, zIndex: 21000, dropdownZIndex: 21100 }),
    getElement: () => shellElement,
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeRegistry();
      windowObject?.removeEventListener?.('click', handleWindowClick);
      windowObject?.removeEventListener?.('keydown', handleKeyDown);
      for (const rec of elevatedAncestors.splice(0)) {
        if (rec.el?.style) { rec.el.style.zIndex = rec.prevZ; rec.el.style.position = rec.prevPos; }
      }
      shellElement?.remove?.();
      shellElement = null; logoButton = null; menuStripElement = null;
    },
  };
}
