// FtEditorTopMenuBar.js — FTEditor 左上角「FT」展开式固定 6 大菜单栏与级联二级子菜单（零重叠 0 px² / z:21200 / 0 动态 HTML 拼接 · <=260L）。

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
  styleElement.textContent = [
    '.ft-menu-shell{position:fixed;top:9px;left:10px;z-index:var(--z-top-menubar,21000);display:inline-flex;align-items:center;gap:4px;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:12px;color:var(--ft-text-1,#DED9CE);user-select:none;pointer-events:auto;}',
    '.ft-menu-shell.inline{position:relative;top:auto;left:auto;flex-shrink:0;z-index:var(--z-top-menubar,21000);}',
    '.ft-logo-button{cursor:pointer;height:28px;padding:0 11px;border-radius:7px;border:1px solid var(--ft-border-focus,rgba(90,143,163,0.62));background:var(--ft-accent-bg,rgba(90,143,163,0.28));color:var(--ft-text-1,#DED9CE);font-weight:800;letter-spacing:0.8px;font-size:12px;box-shadow:0 4px 14px rgba(0,0,0,0.42);}',
    '.ft-logo-button:hover{filter:brightness(1.12);}.ft-logo-button.expanded{border-color:var(--ft-gold,#C49B5C);box-shadow:0 4px 16px rgba(0,0,0,0.48);}',
    '.ft-menu-strip{position:absolute;top:34px;left:0;display:flex;align-items:center;gap:2px;height:30px;padding:0 6px;border-radius:7px;background:var(--ft-surface-menu,rgba(24,27,31,0.97));border:1px solid var(--ft-border,rgba(222,217,206,0.18));backdrop-filter:blur(10px);box-shadow:0 10px 26px rgba(0,0,0,0.52);white-space:nowrap;z-index:var(--z-top-menubar,21000);}',
    '.ft-menu-shell.inline .ft-menu-strip{position:relative;top:auto;left:auto;height:28px;box-shadow:none;}',
    '.ft-menu-group{position:relative;}',
    '.ft-menu-trigger{cursor:pointer;height:22px;padding:0 10px;border-radius:5px;border:1px solid transparent;background:transparent;color:var(--ft-text-1,#DED9CE);font-size:11.6px;font-weight:500;white-space:nowrap;}',
    '.ft-menu-trigger:hover,.ft-menu-trigger.open{background:var(--ft-accent-bg,rgba(90,143,163,0.22));border-color:var(--ft-border-focus,rgba(90,143,163,0.55));}',
    '.ft-menu-dropdown,.ft-menu-submenu{min-width:224px;padding:5px;border-radius:8px;background:var(--ft-surface-menu,rgba(24,27,31,0.98));border:1px solid var(--ft-border,rgba(222,217,206,0.2));box-shadow:0 14px 32px rgba(0,0,0,0.62);display:flex;flex-direction:column;gap:2px;}',
    '.ft-menu-dropdown{position:absolute;top:30px;left:0;z-index:var(--z-top-menubar-dropdown,21100);}',
    '.ft-menu-subwrap{position:relative;display:flex;flex-direction:column;}',
    '.ft-menu-submenu{position:absolute;top:-5px;left:calc(100% + 2px);min-width:196px;z-index:var(--z-top-menubar-submenu,21200);}',
    '.ft-menu-sep{height:1px;margin:3px 4px;background:var(--ft-border-subtle,rgba(222,217,206,0.1));}',
    '.ft-menu-item{cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:5px 8px;border-radius:5px;border:none;background:transparent;color:var(--ft-text-1,#DED9CE);font-size:11.5px;text-align:left;}',
    '.ft-menu-item:hover:not(:disabled),.ft-menu-item.sub-open{background:var(--ft-accent-bg,rgba(90,143,163,0.22));}',
    '.ft-menu-item:disabled{opacity:0.4;cursor:not-allowed;color:var(--ft-text-3,#6D6A63);}',
    '.ft-menu-left{display:inline-flex;align-items:center;gap:6px;min-width:0;}',
    '.ft-menu-check{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;color:var(--ft-play-hi,#70AE90);flex-shrink:0;}',
    '.ft-menu-shortcut{font-family:ui-monospace,Consolas,monospace;font-size:10.3px;color:var(--ft-text-2,#9A968D);white-space:nowrap;flex-shrink:0;}',
    '.ft-menu-caret{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;color:var(--ft-text-2,#9A968D);flex-shrink:0;}',
  ].join('\n');
  (documentObject.head || documentObject.documentElement)?.appendChild?.(styleElement);
}

/** 创建左上角「FT」按钮与可展开固定 6 大主菜单栏（支持原生级联二级菜单 z:21200 与 inline / floating 零重叠布局）。 */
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
  let activeSubmenuId = null;
  let disposed = false;

  const documentObject = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const isInline = inline !== null
    ? Boolean(inline)
    : Boolean(container && documentObject && container !== documentObject.body && container !== documentObject.documentElement);
  let shellElement = null, logoButton = null, menuStripElement = null;
  const elevatedAncestors = [];

  function buildItemButton(item, { hasChildren = false, isSubOpen = false } = {}) {
    const btn = documentObject.createElement('button');
    btn.type = 'button';
    btn.className = isSubOpen ? 'ft-menu-item sub-open' : 'ft-menu-item';
    if (btn.dataset) { btn.dataset.ftMenuItem = item.id; if (hasChildren) btn.dataset.ftHasSubmenu = '1'; }
    btn.disabled = hasChildren ? false : !item.enabled;

    const leftPart = documentObject.createElement('span'); leftPart.className = 'ft-menu-left';
    const checkSpan = documentObject.createElement('span'); checkSpan.className = 'ft-menu-check';
    if (item.checked === true) { const chkIco = createFtIcon('check', { doc: documentObject, size: 12 }); if (chkIco) checkSpan.appendChild(chkIco); }
    const lblSpan = documentObject.createElement('span'); lblSpan.textContent = item.label;
    leftPart.append(checkSpan, lblSpan);
    btn.appendChild(leftPart);

    if (hasChildren) {
      const caret = documentObject.createElement('span'); caret.className = 'ft-menu-caret';
      const chevIco = createFtIcon('chevron-right', { doc: documentObject, size: 12 });
      if (chevIco) caret.appendChild(chevIco); else caret.textContent = '▸';
      btn.appendChild(caret);
    } else {
      const shortcutSpan = documentObject.createElement('span'); shortcutSpan.className = 'ft-menu-shortcut';
      shortcutSpan.textContent = item.shortcut || '';
      btn.appendChild(shortcutSpan);
    }
    return btn;
  }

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
      if (groupWrapper.dataset) groupWrapper.dataset.ftMenuGroup = group.id;

      const triggerButton = documentObject.createElement('button');
      triggerButton.type = 'button';
      triggerButton.className = `ft-menu-trigger${activeGroupId === group.id ? ' open' : ''}`;
      if (triggerButton.dataset) triggerButton.dataset.ftMenuTrigger = group.id;
      triggerButton.textContent = group.label;
      triggerButton.addEventListener('click', (event) => {
        event.stopPropagation();
        activeGroupId = activeGroupId === group.id ? null : group.id;
        activeSubmenuId = null;
        renderMenuBar();
      });
      triggerButton.addEventListener('mouseenter', () => {
        if (activeGroupId && activeGroupId !== group.id) { activeGroupId = group.id; activeSubmenuId = null; renderMenuBar(); }
      });
      groupWrapper.appendChild(triggerButton);

      if (activeGroupId === group.id) {
        const dropdownElement = documentObject.createElement('div');
        dropdownElement.className = 'ft-menu-dropdown';
        if (dropdownElement.dataset) dropdownElement.dataset.ftMenuDropdown = group.id;
        for (const item of group.items) {
          if (item.separatorBefore) { const sep = documentObject.createElement('div'); sep.className = 'ft-menu-sep'; dropdownElement.appendChild(sep); }
          const hasChildren = Array.isArray(item.children) && item.children.length > 0;
          if (!hasChildren) {
            const itemButton = buildItemButton(item);
            itemButton.addEventListener('mouseenter', () => { if (activeSubmenuId) { activeSubmenuId = null; renderMenuBar(); } });
            itemButton.addEventListener('click', (event) => {
              event.stopPropagation();
              if (!item.enabled) return;
              activeGroupId = null; activeSubmenuId = null;
              menuRegistry.triggerItem(item.id);
              renderMenuBar();
            });
            dropdownElement.appendChild(itemButton);
          } else {
            const subWrap = documentObject.createElement('div'); subWrap.className = 'ft-menu-subwrap';
            const isSubOpen = activeSubmenuId === item.id;
            const parentBtn = buildItemButton(item, { hasChildren: true, isSubOpen });
            parentBtn.addEventListener('mouseenter', () => { if (activeSubmenuId !== item.id) { activeSubmenuId = item.id; renderMenuBar(); } });
            parentBtn.addEventListener('click', (event) => { event.stopPropagation(); activeSubmenuId = isSubOpen ? null : item.id; renderMenuBar(); });
            subWrap.appendChild(parentBtn);
            if (isSubOpen) {
              const subEl = documentObject.createElement('div');
              subEl.className = 'ft-menu-submenu';
              if (subEl.dataset) subEl.dataset.ftMenuSubmenu = item.id;
              for (const child of item.children) {
                if (child.separatorBefore) { const sep = documentObject.createElement('div'); sep.className = 'ft-menu-sep'; subEl.appendChild(sep); }
                const childBtn = buildItemButton(child);
                childBtn.addEventListener('click', (event) => {
                  event.stopPropagation();
                  if (!child.enabled) return;
                  activeSubmenuId = null; activeGroupId = null;
                  menuRegistry.triggerItem(child.id);
                  renderMenuBar();
                });
                subEl.appendChild(childBtn);
              }
              subWrap.appendChild(subEl);
            }
            dropdownElement.appendChild(subWrap);
          }
        }
        groupWrapper.appendChild(dropdownElement);
      }
      menuStripElement.appendChild(groupWrapper);
    }
  }

  const expandMenuBar = () => { isExpanded = true; renderMenuBar(); };
  const collapseMenuBar = () => { isExpanded = false; activeGroupId = null; activeSubmenuId = null; renderMenuBar(); };
  const toggleMenuBar = () => { if (isExpanded) collapseMenuBar(); else expandMenuBar(); };
  const openGroup = (groupId) => { isExpanded = true; activeGroupId = String(groupId || '') || null; activeSubmenuId = null; renderMenuBar(); };
  const openSubmenu = (groupId, itemId) => { isExpanded = true; activeGroupId = String(groupId || '') || null; activeSubmenuId = String(itemId || '') || null; renderMenuBar(); };
  const closeDropdown = () => { if (!activeGroupId && !activeSubmenuId) return; activeGroupId = null; activeSubmenuId = null; renderMenuBar(); };

  const unsubscribeRegistry = menuRegistry.onChange(() => { if (!disposed) renderMenuBar(); });
  const handleWindowClick = () => closeDropdown();
  const handleKeyDown = (event) => {
    if (disposed) return;
    if (enableAltMHotkey && event?.altKey && String(event.key || '').toLowerCase() === 'm') { event.preventDefault?.(); toggleMenuBar(); }
    else if (event?.key === 'Escape') {
      if (activeSubmenuId) { activeSubmenuId = null; renderMenuBar(); }
      else if (activeGroupId) closeDropdown();
    }
  };

  if (documentObject && container) {
    ensureMenuBarStyles(documentObject);
    shellElement = documentObject.createElement('div');
    shellElement.className = isInline ? 'ft-menu-shell inline' : 'ft-menu-shell';
    shellElement.id = 'ft-editor-top-menu-bar';
    if (shellElement.dataset) shellElement.dataset.ftMenuLayout = isInline ? 'inline' : 'floating';

    logoButton = documentObject.createElement('button');
    logoButton.type = 'button'; logoButton.className = 'ft-logo-button'; logoButton.id = 'btn-ft-menu-logo';
    logoButton.title = '展开 / 收起 FT 固定 6 大菜单栏 (Alt+M)'; logoButton.textContent = brandLabel;
    logoButton.addEventListener('click', (event) => { event.stopPropagation(); toggleMenuBar(); });

    menuStripElement = documentObject.createElement('div');
    menuStripElement.className = 'ft-menu-strip';
    if (menuStripElement.dataset) menuStripElement.dataset.ftMenuStrip = '1';

    shellElement.append(logoButton, menuStripElement);
    container.appendChild(shellElement);
    if (isInline) {
      let anc = container;
      for (let depth = 0; depth < 2 && anc && anc !== documentObject.body && anc !== documentObject.documentElement; depth += 1) {
        if (anc.style) {
          elevatedAncestors.push({ el: anc, prevZ: anc.style.zIndex || '', prevPos: anc.style.position || '' });
          anc.style.zIndex = 'var(--z-top-menubar, 21000)';
          if (!anc.style.position && windowObject?.getComputedStyle?.(anc)?.position === 'static') anc.style.position = 'relative';
        }
        anc = anc.parentNode;
      }
    }
    renderMenuBar();
  }

  windowObject?.addEventListener?.('click', handleWindowClick);
  windowObject?.addEventListener?.('keydown', handleKeyDown);

  return {
    expandMenuBar, collapseMenuBar, toggleMenuBar, openGroup, openSubmenu, closeDropdown, refresh: renderMenuBar,
    getState: () => ({ isExpanded, activeGroupId, activeSubmenuId, isInline, menuCount: menuRegistry.listMenus().length, zIndex: 21000, dropdownZIndex: 21100, submenuZIndex: 21200 }),
    getElement: () => shellElement,
    dispose() {
      if (disposed) return;
      disposed = true; unsubscribeRegistry();
      windowObject?.removeEventListener?.('click', handleWindowClick);
      windowObject?.removeEventListener?.('keydown', handleKeyDown);
      for (const rec of elevatedAncestors.splice(0)) if (rec.el?.style) { rec.el.style.zIndex = rec.prevZ; rec.el.style.position = rec.prevPos; }
      shellElement?.remove?.();
      shellElement = null; logoButton = null; menuStripElement = null;
    },
  };
}
