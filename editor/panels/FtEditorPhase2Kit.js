// FtEditorPhase2Kit.js — FTEditor 3.0 Phase 2/3 一键挂载桥（抽屉 + Ctrl+K + Ctrl+/ 快捷键 + 3套布局预设 · <=95L · --release 0 B）。

import { applyFtUiTheme } from '../ui-core/FtUiTokens.js';
import { createFtIcon } from '../ui-core/FtIconRegistry.js';
import { createDomEl } from '../ui-core/FtSafeDom.js';
import { createFtContentDrawer, DEFAULT_DRAWER_ITEMS } from './FtContentDrawer.js';
import { createFtCommandPalette, buildDefaultEditorCommands } from './FtCommandPalette.js';
import { createFtWorkspaceLayoutManager } from './FtWorkspaceLayoutPresets.js';
import { createFtShortcutHelpModal } from './FtShortcutHelpModal.js';

/** 为编辑器工作台一键挂入内容抽屉、Ctrl+K 命令面板、Ctrl+/ 快捷键速查与布局预设（dispose 严格 +0/+0）。 */
export function mountFtEditorPhase2Kit({
  doc = typeof document !== 'undefined' ? document : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  parent = doc?.body || null,
  triggerContainer = null,
  drawerItems = DEFAULT_DRAWER_ITEMS,
  onSelectDrawerItem = null,
  layoutOptions = null,
  extraShortcutGroups = [],
  commandHandlers = {},
  extraCommands = [],
} = {}) {
  let disposed = false;
  const createdBtns = [];
  const drawer = createFtContentDrawer({ parent, doc, windowObject, items: drawerItems, onSelectItem: onSelectDrawerItem });
  const shortcutModal = createFtShortcutHelpModal({ parent, doc, windowObject, extraGroups: extraShortcutGroups });
  const layoutManager = layoutOptions
    ? createFtWorkspaceLayoutManager({ doc, windowObject, container: triggerContainer, compact: true, ...layoutOptions })
    : null;

  const commands = [
    ...buildDefaultEditorCommands({
      applyTheme: (id) => applyFtUiTheme(id, { doc, win: windowObject }),
      toggleDrawer: () => drawer.toggle(),
      openShortcuts: () => shortcutModal.open(),
      ...(layoutManager ? { applyLayoutPreset: (id) => layoutManager.applyPreset(id, { persist: true }) } : {}),
      ...commandHandlers,
    }),
    ...(Array.isArray(extraCommands) ? extraCommands : []),
  ];
  const palette = createFtCommandPalette({ commands, parent, doc, windowObject, enableHotkeys: true });

  if (triggerContainer && doc) {
    const mkTrigger = (iconName, label, title, onClick, ds = {}) => {
      const btn = createDomEl('button', {
        _doc: doc, type: 'button', title, dataset: ds,
        style: 'display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 7px;border-radius:6px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font:600 10.8px/1 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;cursor:pointer;white-space:nowrap;',
        onClick,
      }, createFtIcon(iconName, { doc, size: 12 }), label);
      triggerContainer.appendChild(btn);
      createdBtns.push(btn);
    };
    mkTrigger('folder', '抽屉', '打开/收起 Content Drawer (Ctrl+Space)', () => drawer.toggle(), { ftTriggerDrawer: '1' });
    mkTrigger('command', 'Ctrl+K', '打开全局命令面板 (Ctrl+K)', () => palette.toggle(), { ftTriggerCmd: '1' });
    mkTrigger('keyboard', '快捷键', '打开快捷键速查表 (Ctrl+/)', () => shortcutModal.toggle(), { ftTriggerShortcuts: '1' });
  }

  return {
    drawer, palette, layoutManager, shortcutModal,
    dispose() {
      if (disposed) return;
      disposed = true;
      drawer.dispose(); palette.dispose(); shortcutModal.dispose(); layoutManager?.dispose?.();
      for (const b of createdBtns) { if (typeof b.remove === 'function') b.remove(); else b.parentNode?.removeChild?.(b); }
      createdBtns.length = 0;
    },
  };
}

export const mountFtEditorPhase3Kit = mountFtEditorPhase2Kit;
