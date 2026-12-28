// FtEditorTopMenuBar.js — FTEditor 左上角「FT」展开式顶层菜单栏（零 Three.js / 纯消费 FtEditorMenuRegistry · <=215L）。
// 极简交互设计：
//   - 默认仅在屏幕左上角显示一枚紧凑「FT」徽标按钮，不遮挡 3D 视口；
//   - 点击「FT」（或 Alt+M）横向展开 5 大简洁菜单（文件 / 场景 / 渲染 / 工具 / 视图），再点一键收起；
//   - 完全数据驱动渲染，不耦合任何具体编辑器面板，兼容 Node 无头单测。

const STYLE_ELEMENT_ID = 'ft-editor-top-menu-bar-style';

function ensureMenuBarStyles(documentObject) {
  if (!documentObject || documentObject.getElementById(STYLE_ELEMENT_ID)) return;
  const styleElement = documentObject.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = `
.ft-menu-shell{position:fixed;top:10px;left:10px;z-index:20000;display:flex;align-items:center;gap:4px;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:12px;color:#e2e8f0;user-select:none;pointer-events:auto;}
.ft-logo-button{cursor:pointer;height:28px;padding:0 11px;border-radius:7px;border:1px solid rgba(56,189,248,0.58);background:linear-gradient(135deg,rgba(14,165,233,0.92),rgba(37,99,235,0.92));color:#fff;font-weight:800;letter-spacing:0.8px;font-size:12px;box-shadow:0 4px 14px rgba(2,132,199,0.42);}
.ft-logo-button:hover{filter:brightness(1.1);}
.ft-logo-button.expanded{border-color:#fbbf24;box-shadow:0 4px 16px rgba(245,158,11,0.38);}
.ft-menu-strip{display:flex;align-items:center;gap:2px;height:28px;padding:0 6px;border-radius:7px;background:rgba(10,15,28,0.94);border:1px solid rgba(148,163,184,0.35);backdrop-filter:blur(10px);box-shadow:0 8px 24px rgba(0,0,0,0.48);}
.ft-menu-group{position:relative;}
.ft-menu-trigger{cursor:pointer;height:22px;padding:0 10px;border-radius:5px;border:1px solid transparent;background:transparent;color:#e2e8f0;font-size:11.6px;font-weight:500;}
.ft-menu-trigger:hover,.ft-menu-trigger.open{background:rgba(56,189,248,0.2);border-color:rgba(56,189,248,0.42);color:#fff;}
.ft-menu-dropdown{position:absolute;top:28px;left:0;min-width:218px;padding:5px;border-radius:8px;background:rgba(10,15,28,0.97);border:1px solid rgba(148,163,184,0.38);box-shadow:0 14px 32px rgba(0,0,0,0.62);display:flex;flex-direction:column;gap:2px;z-index:20010;}
.ft-menu-sep{height:1px;margin:3px 4px;background:rgba(148,163,184,0.22);}
.ft-menu-item{cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:5px 8px;border-radius:5px;border:none;background:transparent;color:#e2e8f0;font-size:11.5px;text-align:left;}
.ft-menu-item:hover:not(:disabled){background:rgba(56,189,248,0.22);color:#fff;}
.ft-menu-item:disabled{opacity:0.42;cursor:not-allowed;}
.ft-menu-check{display:inline-block;width:14px;color:#34d399;font-weight:700;}
.ft-menu-shortcut{font-family:ui-monospace,Consolas,monospace;font-size:10.3px;color:#94a3b8;}
`;
  documentObject.head.appendChild(styleElement);
}

/** 创建左上角「FT」按钮与可展开顶部菜单栏组件。 */
export function createFtEditorTopMenuBar({
  menuRegistry,
  container = typeof document !== 'undefined' ? document.body : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  initiallyExpanded = false,
  enableAltMHotkey = true,
  brandLabel = 'FT',
} = {}) {
  if (!menuRegistry || typeof menuRegistry.listMenus !== 'function') {
    throw new TypeError('FtEditorTopMenuBar: missing valid menuRegistry');
  }

  let isExpanded = Boolean(initiallyExpanded);
  let activeGroupId = null;
  let disposed = false;

  const documentObject = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let shellElement = null;
  let logoButton = null;
  let menuStripElement = null;

  function renderMenuBar() {
    if (!shellElement || !logoButton || !menuStripElement || disposed) return;
    logoButton.classList.toggle('expanded', isExpanded);
    menuStripElement.style.display = isExpanded ? 'flex' : 'none';
    if (!isExpanded) return;

    const menus = menuRegistry.listMenus();
    menuStripElement.textContent = '';

    for (const group of menus) {
      if (group.items.length === 0) continue;
      const groupWrapper = documentObject.createElement('div');
      groupWrapper.className = 'ft-menu-group';

      const triggerButton = documentObject.createElement('button');
      triggerButton.type = 'button';
      triggerButton.className = `ft-menu-trigger${activeGroupId === group.id ? ' open' : ''}`;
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
        for (const item of group.items) {
          if (item.separatorBefore) {
            const separator = documentObject.createElement('div');
            separator.className = 'ft-menu-sep';
            dropdownElement.appendChild(separator);
          }
          const itemButton = documentObject.createElement('button');
          itemButton.type = 'button';
          itemButton.className = 'ft-menu-item';
          itemButton.disabled = !item.enabled;

          const leftPart = documentObject.createElement('span');
          const checkSpan = documentObject.createElement('span');
          checkSpan.className = 'ft-menu-check';
          checkSpan.textContent = item.checked === true ? '✓' : '';
          leftPart.append(checkSpan, documentObject.createTextNode(item.label));

          const shortcutSpan = documentObject.createElement('span');
          shortcutSpan.className = 'ft-menu-shortcut';
          shortcutSpan.textContent = item.shortcut;

          itemButton.append(leftPart, shortcutSpan);
          itemButton.addEventListener('click', (event) => {
            event.stopPropagation();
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

  function expandMenuBar() {
    isExpanded = true;
    renderMenuBar();
  }

  function collapseMenuBar() {
    isExpanded = false;
    activeGroupId = null;
    renderMenuBar();
  }

  function toggleMenuBar() {
    if (isExpanded) collapseMenuBar();
    else expandMenuBar();
  }

  function openGroup(groupId) {
    isExpanded = true;
    activeGroupId = String(groupId || '') || null;
    renderMenuBar();
  }

  function closeDropdown() {
    if (!activeGroupId) return;
    activeGroupId = null;
    renderMenuBar();
  }

  const unsubscribeRegistry = menuRegistry.onChange(() => {
    if (!disposed) renderMenuBar();
  });

  function handleWindowClick() {
    closeDropdown();
  }

  function handleKeyDown(event) {
    if (disposed) return;
    if (enableAltMHotkey && event?.altKey && String(event.key || '').toLowerCase() === 'm') {
      event.preventDefault?.();
      toggleMenuBar();
    } else if (event?.key === 'Escape' && activeGroupId) {
      closeDropdown();
    }
  }

  if (documentObject && container) {
    ensureMenuBarStyles(documentObject);
    shellElement = documentObject.createElement('div');
    shellElement.className = 'ft-menu-shell';
    shellElement.id = 'ft-editor-top-menu-bar';

    logoButton = documentObject.createElement('button');
    logoButton.type = 'button';
    logoButton.className = 'ft-logo-button';
    logoButton.id = 'btn-ft-menu-logo';
    logoButton.title = '展开 / 收起 FT 编辑器菜单栏 (Alt+M)';
    logoButton.textContent = brandLabel;
    logoButton.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleMenuBar();
    });

    menuStripElement = documentObject.createElement('div');
    menuStripElement.className = 'ft-menu-strip';

    shellElement.append(logoButton, menuStripElement);
    container.appendChild(shellElement);
    renderMenuBar();
  }

  if (windowObject && typeof windowObject.addEventListener === 'function') {
    windowObject.addEventListener('click', handleWindowClick);
    windowObject.addEventListener('keydown', handleKeyDown);
  }

  return {
    expandMenuBar,
    collapseMenuBar,
    toggleMenuBar,
    openGroup,
    closeDropdown,
    refresh: renderMenuBar,
    getState: () => ({ isExpanded, activeGroupId, menuCount: menuRegistry.listMenus().length }),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeRegistry();
      if (windowObject && typeof windowObject.removeEventListener === 'function') {
        windowObject.removeEventListener('click', handleWindowClick);
        windowObject.removeEventListener('keydown', handleKeyDown);
      }
      shellElement?.remove?.();
      shellElement = null;
      logoButton = null;
      menuStripElement = null;
    },
  };
}
