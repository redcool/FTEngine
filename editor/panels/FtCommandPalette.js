// FtCommandPalette.js — Ctrl+K 通用命令面板 + 模糊检索 + 输入框焦点避让快捷键（4轮 +0/+0 · <=240L · 0 Emoji · --release 0 B）。

import { injectFtUiTokens } from '../ui-core/FtUiTokens.js';
import { createFtIcon } from '../ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from '../ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-cmd-palette-v3-style';

function injectPaletteStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-cmd-backdrop{position:fixed;inset:0;z-index:var(--z-modal-cmd,900);background:rgba(8,9,11,.56);backdrop-filter:blur(5px);display:none;align-items:flex-start;justify-content:center;padding-top:11vh;font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;}
.ft-cmd-backdrop.open{display:flex;}
.ft-cmd-box{width:min(560px,92vw);border-radius:10px;background:var(--ft-surface-menu,rgba(24,27,31,.98));border:1px solid var(--ft-border-focus,rgba(90,143,163,.62));box-shadow:0 22px 54px rgba(0,0,0,.68);overflow:hidden;color:var(--ft-text-1,#DED9CE);}
.ft-cmd-top{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--ft-border,rgba(222,217,206,.13));background:var(--ft-bg-2,#1D2024);}
.ft-cmd-inp{flex:1;border:0;background:transparent;color:var(--ft-text-1,#DED9CE);font-size:13px;outline:none;}
.ft-cmd-list{max-height:320px;overflow-y:auto;padding:6px;display:flex;flex-direction:column;gap:2px;}
.ft-cmd-item{width:100%;text-align:left;padding:7px 10px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--ft-text-1,#DED9CE);display:flex;align-items:center;justify-content:space-between;gap:10px;cursor:pointer;}
.ft-cmd-item:hover,.ft-cmd-item.active{background:var(--ft-accent-bg,rgba(90,143,163,.22));border-color:var(--ft-border-focus,rgba(90,143,163,.55));}
.ft-cmd-l{display:inline-flex;align-items:center;gap:8px;min-width:0;flex:1;}
.ft-cmd-cat{font-size:10px;padding:1px 6px;border-radius:999px;background:var(--ft-bg-0,#111214);color:var(--ft-accent-hi,#72A6B9);flex-shrink:0;}
.ft-cmd-kbd{font:600 10.5px ui-monospace,Consolas,monospace;padding:2px 6px;border-radius:4px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.14));color:var(--ft-text-2,#9A968D);flex-shrink:0;}
.ft-cmd-foot{padding:6px 12px;border-top:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));background:var(--ft-bg-1,#17191C);font-size:10.5px;color:var(--ft-text-2,#9A968D);display:flex;justify-content:space-between;}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 判断事件目标是否处于文本输入框内（避免单键快捷键 W/E/R/F/Space 误触发）。 */
export function isCommandShortcutExemptTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.isContentEditable === true || String(target.contentEditable || '').toLowerCase() === 'true') return true;
  const tag = String(target.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/** 轻量模糊匹配打分（子串优先，支持非连续子序列与中英文关键字）。 */
export function fuzzyScoreCommand(query, cmd) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return 100;
  const hay = `${cmd.title || ''} ${cmd.category || ''} ${cmd.keywords || ''} ${cmd.shortcut || ''} ${cmd.id || ''}`.toLowerCase();
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wbIdx = hay.search(new RegExp(`(?:^|[^a-z0-9])${escaped}`));
  if (wbIdx >= 0) return 260 - Math.min(wbIdx, 120);
  const idx = hay.indexOf(q);
  if (idx >= 0) return 180 - Math.min(idx, 120);
  let qi = 0, streak = 0, score = 0;
  for (let i = 0; i < hay.length && qi < q.length; i += 1) {
    if (hay[i] === q[qi]) { qi += 1; streak += 1; score += 5 + streak * 2; }
    else streak = 0;
  }
  return qi === q.length ? score : 0;
}

/** 构造 FTEditor 3.0 标准高频命令集合（主题热切 / 内容抽屉 / 发布与远程调试 / Gizmo / 聚焦 / 存取）。 */
export function buildDefaultEditorCommands(handlers = {}) {
  return [
    handlers.applyTheme && { id: 'theme.song_dunhuang', category: '主题', icon: 'palette', title: '切换主题：宋韵敦煌 · 玄墨天青（默认）', keywords: 'theme song dunhuang dark', run: () => handlers.applyTheme('song_dunhuang') },
    handlers.applyTheme && { id: 'theme.studio_slate', category: '主题', icon: 'palette', title: '切换主题：雅致玄石 · 极夜蓝 (Studio Slate)', keywords: 'theme slate blue', run: () => handlers.applyTheme('studio_slate') },
    handlers.applyTheme && { id: 'theme.celadon_mist', category: '主题', icon: 'palette', title: '切换主题：青瓷日间 · 青岚素墨 (Celadon Mist)', keywords: 'theme celadon light mist', run: () => handlers.applyTheme('celadon_mist') },
    handlers.toggleDrawer && { id: 'view.content_drawer', category: '工作区', icon: 'folder', title: '打开 / 收起内容抽屉 (Content Drawer)', shortcut: 'Ctrl+Space', keywords: 'drawer assets content', run: () => handlers.toggleDrawer() },
    handlers.applyLayoutPreset && { id: 'layout.default', category: '布局', icon: 'layout', title: '切换布局预设：标准均衡 (Default)', keywords: 'layout preset default 布局 标准 均衡', run: () => handlers.applyLayoutPreset('default') },
    handlers.applyLayoutPreset && { id: 'layout.wide_viewport', category: '布局', icon: 'layout', title: '切换布局预设：宽屏专注 (90%+ 视口)', keywords: 'layout preset wide viewport focus 布局 宽屏 专注', run: () => handlers.applyLayoutPreset('wide_viewport') },
    handlers.applyLayoutPreset && { id: 'layout.profiler_debug', category: '布局', icon: 'layout', title: '切换布局预设：性能剖析 (Profiler)', keywords: 'layout preset profiler debug sfc 布局 性能 剖析', run: () => handlers.applyLayoutPreset('profiler_debug') },
    handlers.openShortcuts && { id: 'help.shortcuts', category: '帮助', icon: 'keyboard', title: '打开快捷键速查表 (Shortcuts)', shortcut: 'Ctrl+/', keywords: 'shortcut hotkey keymap help 快捷键 帮助', run: () => handlers.openShortcuts() },
    handlers.openPublish && { id: 'file.publish', category: '文件', icon: 'package', title: 'FT → 文件 → 打包与发布到设备...', shortcut: 'Ctrl+Shift+B', keywords: 'build publish export', run: () => handlers.openPublish() },
    handlers.openDebugger && { id: 'tools.remote_debugger', category: '工具', icon: 'bug', title: '打开远程设备 Debugger 调试台...', keywords: 'debug remote profiler', run: () => handlers.openDebugger() },
    handlers.focusSelection && { id: 'viewport.focus', category: '视口', icon: 'focus', title: '聚焦选中物体', shortcut: 'F', hotkey: 'f', keywords: 'camera frame focus', run: () => handlers.focusSelection() },
    handlers.setGizmoMode && { id: 'gizmo.translate', category: '变换', icon: 'move', title: '切换 Gizmo：平移模式 (Translate)', shortcut: 'W', hotkey: 'w', keywords: 'move translate gizmo', run: () => handlers.setGizmoMode('translate') },
    handlers.setGizmoMode && { id: 'gizmo.rotate', category: '变换', icon: 'rotate', title: '切换 Gizmo：旋转模式 (Rotate)', shortcut: 'E', hotkey: 'e', keywords: 'rotate gizmo', run: () => handlers.setGizmoMode('rotate') },
    handlers.setGizmoMode && { id: 'gizmo.scale', category: '变换', icon: 'scale', title: '切换 Gizmo：缩放模式 (Scale)', shortcut: 'R', hotkey: 'r', keywords: 'scale gizmo', run: () => handlers.setGizmoMode('scale') },
    handlers.saveScene && { id: 'file.save_scene', category: '文件', icon: 'save', title: '保存当前场景 JSON', shortcut: 'Ctrl+S', keywords: 'save export scene json', run: () => handlers.saveScene() },
    handlers.loadScene && { id: 'file.load_scene', category: '文件', icon: 'folder', title: '载入场景 JSON...', keywords: 'load import open scene', run: () => handlers.loadScene() },
    handlers.togglePlay && { id: 'play.toggle', category: '运行', icon: 'play', title: '切换 Play / Stop 运行模式', shortcut: 'Ctrl+P', keywords: 'play stop run preview', run: () => handlers.togglePlay() },
  ].filter(Boolean);
}

/** 创建 Ctrl+K 通用命令面板（带模糊搜索、上下键导航、单键冲突避让与 4 轮 +0/+0 释放）。 */
export function createFtCommandPalette({
  commands = [],
  parent = typeof document !== 'undefined' ? document.body : null,
  doc = parent?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  enableHotkeys = true,
  enableSingleKeyHotkeys = false,
  onExecute = null,
  onOpenChange = null,
} = {}) {
  let openState = false, query = '', activeIdx = 0, disposed = false;
  let cmdList = Array.isArray(commands) ? [...commands] : [];
  let backdrop = null, inpEl = null, listEl = null;

  const el = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const ico = (name, size = 13) => createFtIcon(name, { doc, size });

  function getMatches(q = query) {
    return cmdList
      .map((c) => ({ cmd: c, score: fuzzyScoreCommand(q, c) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.cmd);
  }

  function executeCommand(cmd) {
    if (!cmd || disposed) return false;
    close();
    cmd.run?.(cmd);
    onExecute?.(cmd);
    return true;
  }

  function renderList() {
    if (disposed || !listEl || !doc) return;
    clearDomChildren(listEl);
    const matches = getMatches();
    if (activeIdx >= matches.length) activeIdx = 0;
    if (!matches.length) {
      listEl.appendChild(el('div', { style: 'padding:12px;color:var(--ft-text-2,#9A968D);text-align:center;' }, '无匹配命令，请尝试输入「主题 / 发布 / 抽屉 / 聚焦」。'));
      return;
    }
    matches.forEach((cmd, idx) => {
      const item = el('button', {
        type: 'button', className: `ft-cmd-item${idx === activeIdx ? ' active' : ''}`, dataset: { cmdId: cmd.id },
        onClick: () => executeCommand(cmd),
      },
      el('span', { className: 'ft-cmd-l' }, ico(cmd.icon || 'command', 14), el('span', { className: 'ft-cmd-cat' }, cmd.category || '命令'), el('span', null, cmd.title || cmd.id)),
      cmd.shortcut ? el('span', { className: 'ft-cmd-kbd' }, cmd.shortcut) : null,
      );
      listEl.appendChild(item);
    });
  }

  function setOpen(flag) {
    if (disposed) return false;
    const next = Boolean(flag);
    if (next === openState) return openState;
    openState = next;
    backdrop?.classList?.toggle?.('open', openState);
    if (openState) {
      query = ''; activeIdx = 0;
      if (inpEl) { inpEl.value = ''; inpEl.focus?.(); }
      renderList();
    }
    onOpenChange?.(openState);
    return openState;
  }
  const open = () => setOpen(true);
  const close = () => setOpen(false);
  const toggle = () => setOpen(!openState);

  const onKeyDown = (ev) => {
    if (disposed || !ev) return;
    const key = String(ev.key || '').toLowerCase();
    if (enableHotkeys && (ev.ctrlKey || ev.metaKey) && key === 'k') {
      ev.preventDefault?.(); toggle(); return;
    }
    if (openState) {
      const matches = getMatches();
      if (ev.code === 'Escape' || key === 'escape') { ev.preventDefault?.(); close(); }
      else if (key === 'arrowdown' && matches.length) { ev.preventDefault?.(); activeIdx = (activeIdx + 1) % matches.length; renderList(); }
      else if (key === 'arrowup' && matches.length) { ev.preventDefault?.(); activeIdx = (activeIdx - 1 + matches.length) % matches.length; renderList(); }
      else if (key === 'enter' && matches[activeIdx]) { ev.preventDefault?.(); executeCommand(matches[activeIdx]); }
      return;
    }
    if (!enableSingleKeyHotkeys || ev.ctrlKey || ev.metaKey || ev.altKey || isCommandShortcutExemptTarget(ev.target)) return;
    const hit = cmdList.find((c) => c.hotkey && c.hotkey.toLowerCase() === key);
    if (hit) { ev.preventDefault?.(); executeCommand(hit); }
  };

  if (parent && doc) {
    injectPaletteStyles(doc);
    inpEl = el('input', { className: 'ft-cmd-inp', type: 'text', placeholder: '输入命令关键字（主题 / 抽屉 / 发布 / 远程调试 / 聚焦 / Gizmo）...', onInput: (e) => { query = String(e.target.value || ''); activeIdx = 0; renderList(); } });
    listEl = el('div', { className: 'ft-cmd-list' });
    backdrop = el('div', { className: 'ft-cmd-backdrop', dataset: { ftCommandPalette: '1' }, role: 'dialog', 'aria-modal': 'true', onClick: (e) => { if (e.target === backdrop) close(); } },
      el('div', { className: 'ft-cmd-box' },
        el('div', { className: 'ft-cmd-top' }, ico('search', 14), inpEl, el('span', { className: 'ft-cmd-kbd' }, 'Esc')),
        listEl,
        el('div', { className: 'ft-cmd-foot' }, el('span', null, '↑↓ 选择 · Enter 执行 · 输入框聚焦时自动避让单键 W/E/R/F'), el('span', null, 'Ctrl+K')),
      ),
    );
    parent.appendChild(backdrop);
  }

  windowObject?.addEventListener?.('keydown', onKeyDown);

  return {
    open, close, toggle,
    isOpen: () => openState,
    setQuery(q) { query = String(q || ''); activeIdx = 0; if (inpEl) inpEl.value = query; renderList(); return getMatches(); },
    getMatches,
    executeById(id) { const cmd = cmdList.find((c) => c.id === id); return cmd ? executeCommand(cmd) : false; },
    setCommands(next) { cmdList = Array.isArray(next) ? [...next] : []; renderList(); },
    dispose() {
      if (disposed) return;
      disposed = true; openState = false;
      windowObject?.removeEventListener?.('keydown', onKeyDown);
      if (backdrop) { if (typeof backdrop.remove === 'function') backdrop.remove(); else backdrop.parentNode?.removeChild?.(backdrop); }
      backdrop = null; inpEl = null; listEl = null;
    },
  };
}
