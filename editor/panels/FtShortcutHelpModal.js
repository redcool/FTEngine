// FtShortcutHelpModal.js — FTEditor 3.0 统一 Ctrl+/ 快捷键速查弹窗（三主题自适应 · 4轮 +0/+0 · <=180L · 0 Emoji · --release 0 B）。

import { injectFtUiTokens } from '../ui-core/FtUiTokens.js';
import { createFtIcon } from '../ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from '../ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-shortcut-help-modal-v3-style';

export const FT_EDITOR_SHORTCUT_GROUPS = Object.freeze([
  Object.freeze({
    id: 'viewport', title: '视口与相机操控', icon: 'camera',
    items: Object.freeze([
      Object.freeze({ keys: 'Alt + 左键拖拽', desc: '围绕焦点 360° 环绕旋转' }),
      Object.freeze({ keys: 'Alt + 右键 / 滚轮', desc: '平滑缩放与推进相机' }),
      Object.freeze({ keys: '中键拖拽', desc: '视口平面平移 (Pan)' }),
      Object.freeze({ keys: '右键按住 + WASD', desc: '第一人称自由飞行（Q/E 升降）' }),
      Object.freeze({ keys: 'F', desc: '一键聚焦定位到选中物体' }),
    ]),
  }),
  Object.freeze({
    id: 'gizmo', title: '变换 Gizmo 与选择', icon: 'move',
    items: Object.freeze([
      Object.freeze({ keys: 'Q / W / E / R', desc: '观察 / 平移 / 旋转 / 缩放工具切换' }),
      Object.freeze({ keys: 'X', desc: '世界坐标系 ↔ 局部坐标系切换' }),
      Object.freeze({ keys: 'Ctrl + 点击', desc: '大纲多选追加 / 取消单个对象' }),
      Object.freeze({ keys: 'Shift + 点击', desc: '大纲连续区间批量多选对象' }),
      Object.freeze({ keys: '右键短按 (<=5px)', desc: '弹出上下文智能操作菜单' }),
    ]),
  }),
  Object.freeze({
    id: 'workbench', title: '工作台、调试与发布', icon: 'command',
    items: Object.freeze([
      Object.freeze({ keys: 'Ctrl + Space', desc: '滑出 / 收起底部内容抽屉 (Content Drawer)' }),
      Object.freeze({ keys: 'Ctrl + K', desc: '打开全局命令面板（主题 / 布局 / 工具检索）' }),
      Object.freeze({ keys: 'Ctrl + /', desc: '打开 / 关闭本快捷键速查弹窗' }),
      Object.freeze({ keys: 'Ctrl + Z / Ctrl + Y', desc: '事务级撤销 / 重做（含多选原子批量编辑）' }),
      Object.freeze({ keys: 'Ctrl + Shift + B / F9', desc: '打包发布配置 / SFC 全帧性能剖面 (Profiler)' }),
    ]),
  }),
]);

function injectShortcutStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-sh-backdrop{position:fixed;inset:0;z-index:var(--z-modal-cmd,900);background:rgba(8,9,11,.58);backdrop-filter:blur(6px);display:none;align-items:center;justify-content:center;padding:20px;font:12px/1.42 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;}
.ft-sh-backdrop.open{display:flex;}
.ft-sh-card{width:min(760px,94vw);max-height:84vh;display:flex;flex-direction:column;border-radius:10px;background:var(--ft-surface-menu,rgba(24,27,31,.98));border:1px solid var(--ft-border-focus,rgba(90,143,163,.62));box-shadow:0 24px 60px rgba(0,0,0,.68);color:var(--ft-text-1,#DED9CE);overflow:hidden;}
.ft-sh-hdr{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.13));}
.ft-sh-title{display:inline-flex;align-items:center;gap:7px;font-weight:700;font-size:13px;color:var(--ft-accent-hi,#72A6B9);}
.ft-sh-close{width:26px;height:26px;border-radius:6px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;}
.ft-sh-close:hover{border-color:var(--ft-border-focus,rgba(90,143,163,.62));background:var(--ft-bg-4,#2D3238);}
.ft-sh-body{padding:12px 14px;overflow-y:auto;display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;}
.ft-sh-grp{padding:10px;border-radius:8px;background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));display:flex;flex-direction:column;gap:6px;}
.ft-sh-gt{display:inline-flex;align-items:center;gap:6px;font-size:11.6px;font-weight:700;color:var(--ft-gold,#C49B5C);padding-bottom:4px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));}
.ft-sh-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11.2px;}
.ft-sh-desc{color:var(--ft-text-2,#9A968D);min-width:0;flex:1;}
.ft-sh-kbd{font:600 10.4px ui-monospace,Consolas,monospace;padding:2px 6px;border-radius:4px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.16));color:var(--ft-text-1,#DED9CE);white-space:nowrap;flex-shrink:0;}
.ft-sh-foot{padding:7px 14px;background:var(--ft-bg-1,#17191C);border-top:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));display:flex;justify-content:space-between;font-size:10.6px;color:var(--ft-text-2,#9A968D);}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建 Ctrl+/ 统一快捷键速查弹窗（Esc / 点击遮罩关闭，4 轮开合与销毁严格 +0/+0）。 */
export function createFtShortcutHelpModal({
  parent = typeof document !== 'undefined' ? document.body : null,
  doc = parent?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  enableHotkey = true,
  extraGroups = [],
  onOpenChange = null,
} = {}) {
  let openState = false, disposed = false;
  let backdrop = null, bodyEl = null;
  const groups = [...FT_EDITOR_SHORTCUT_GROUPS, ...(Array.isArray(extraGroups) ? extraGroups : [])];
  const el = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const ico = (name, size = 14) => createFtIcon(name, { doc, size });

  function renderGroups() {
    if (!bodyEl || !doc) return;
    clearDomChildren(bodyEl);
    for (const grp of groups) {
      const card = el('section', { className: 'ft-sh-grp', dataset: { shortcutGroup: grp.id } },
        el('div', { className: 'ft-sh-gt' }, ico(grp.icon || 'keyboard', 13), grp.title),
        ...(grp.items || []).map((it) => el('div', { className: 'ft-sh-row' },
          el('span', { className: 'ft-sh-desc' }, it.desc),
          el('kbd', { className: 'ft-sh-kbd' }, it.keys),
        )),
      );
      bodyEl.appendChild(card);
    }
  }

  function setOpen(flag) {
    if (disposed) return false;
    const next = Boolean(flag);
    if (next === openState) return openState;
    openState = next;
    backdrop?.classList?.toggle?.('open', openState);
    onOpenChange?.(openState);
    return openState;
  }
  const open = () => setOpen(true);
  const close = () => setOpen(false);
  const toggle = () => setOpen(!openState);

  const onKeyDown = (ev) => {
    if (disposed || !ev) return;
    if (enableHotkey && (ev.ctrlKey || ev.metaKey) && (ev.key === '/' || ev.code === 'Slash')) {
      ev.preventDefault?.(); toggle(); return;
    }
    if (openState && (ev.code === 'Escape' || ev.key === 'Escape')) {
      ev.preventDefault?.(); close();
    }
  };

  if (parent && doc) {
    injectShortcutStyles(doc);
    bodyEl = el('div', { className: 'ft-sh-body' });
    backdrop = el('div', {
      className: 'ft-sh-backdrop', dataset: { ftShortcutHelpModal: '1' }, role: 'dialog', 'aria-modal': 'true', 'aria-label': '快捷键速查表',
      onClick: (e) => { if (e.target === backdrop) close(); },
    },
    el('div', { className: 'ft-sh-card' },
      el('header', { className: 'ft-sh-hdr' },
        el('span', { className: 'ft-sh-title' }, ico('keyboard', 15), 'FTEditor 3.0 快捷键速查表'),
        el('button', { type: 'button', className: 'ft-sh-close', title: '关闭 (Esc)', 'aria-label': '关闭快捷键速查表', onClick: () => close() }, ico('close', 13)),
      ),
      bodyEl,
      el('footer', { className: 'ft-sh-foot' },
        el('span', null, '提示：输入框聚焦时自动避让单键 W / E / R / F / Space'),
        el('span', null, '按 Esc 或点击遮罩关闭 · Ctrl+/ 随时呼出'),
      ),
    ));
    renderGroups();
    parent.appendChild(backdrop);
  }

  windowObject?.addEventListener?.('keydown', onKeyDown);

  return {
    open, close, toggle,
    isOpen: () => openState,
    getGroups: () => groups,
    dispose() {
      if (disposed) return;
      disposed = true; openState = false;
      windowObject?.removeEventListener?.('keydown', onKeyDown);
      if (backdrop) { if (typeof backdrop.remove === 'function') backdrop.remove(); else backdrop.parentNode?.removeChild?.(backdrop); }
      backdrop = null; bodyEl = null;
    },
  };
}
