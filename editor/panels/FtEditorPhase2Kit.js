// FtEditorPhase2Kit.js — FTEditor 3.0 Phase 2 便捷一键挂载桥（Ctrl+Space 抽屉 + Ctrl+K 命令面板 + 顶栏微触发钮 · <=95L · --release 0 B）。

import { applyFtUiTheme } from '../ui-core/FtUiTokens.js';
import { createFtIcon } from '../ui-core/FtIconRegistry.js';
import { createDomEl } from '../ui-core/FtSafeDom.js';
import { createFtContentDrawer, DEFAULT_DRAWER_ITEMS } from './FtContentDrawer.js';
import { createFtCommandPalette, buildDefaultEditorCommands } from './FtCommandPalette.js';

/** 为编辑器工作台一键挂入 Ctrl+Space 内容抽屉、Ctrl+K 命令面板与轻量按钮入口（dispose 严格 +0/+0）。 */
export function mountFtEditorPhase2Kit({
  doc = typeof document !== 'undefined' ? document : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  parent = doc?.body || null,
  triggerContainer = null,
  drawerItems = DEFAULT_DRAWER_ITEMS,
  onSelectDrawerItem = null,
  commandHandlers = {},
  extraCommands = [],
} = {}) {
  let disposed = false;
  const createdBtns = [];
  const drawer = createFtContentDrawer({ parent, doc, windowObject, items: drawerItems, onSelectItem: onSelectDrawerItem });
  const commands = [
    ...buildDefaultEditorCommands({
      applyTheme: (id) => applyFtUiTheme(id, { doc, win: windowObject }),
      toggleDrawer: () => drawer.toggle(),
      ...commandHandlers,
    }),
    ...(Array.isArray(extraCommands) ? extraCommands : []),
  ];
  const palette = createFtCommandPalette({ commands, parent, doc, windowObject, enableHotkeys: true });

  if (triggerContainer && doc) {
    const mkTrigger = (iconName, label, title, onClick) => {
      const btn = createDomEl('button', {
        _doc: doc, type: 'button', title,
        style: 'display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 7px;border-radius:6px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font:600 10.8px/1 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;cursor:pointer;white-space:nowrap;',
        onClick,
      }, createFtIcon(iconName, { doc, size: 12 }), label);
      triggerContainer.appendChild(btn);
      createdBtns.push(btn);
    };
    mkTrigger('folder', '抽屉', '打开/收起 Content Drawer (Ctrl+Space)', () => drawer.toggle());
    mkTrigger('command', 'Ctrl+K', '打开全局命令面板 (Ctrl+K)', () => palette.toggle());
  }

  return {
    drawer, palette,
    dispose() {
      if (disposed) return;
      disposed = true;
      drawer.dispose(); palette.dispose();
      for (const b of createdBtns) { if (typeof b.remove === 'function') b.remove(); else b.parentNode?.removeChild?.(b); }
      createdBtns.length = 0;
    },
  };
}
