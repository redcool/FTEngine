// FtContentDrawer.js — UE5 风格 Ctrl+Space 底部滑出式内容抽屉（260px · 搜索/分类/Pin 钉选/外部点击&Esc 自动收起 · 4轮 +0/+0 · <=260L）。

import { injectFtUiTokens } from '../ui-core/FtUiTokens.js';
import { createFtIcon } from '../ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from '../ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-content-drawer-v3-style';
export const FT_CONTENT_DRAWER_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'all', label: '全部' }),
  Object.freeze({ id: 'model', label: '模型' }),
  Object.freeze({ id: 'material', label: '材质' }),
  Object.freeze({ id: 'script', label: '脚本' }),
  Object.freeze({ id: 'preset', label: '预设' }),
]);

export const DEFAULT_DRAWER_ITEMS = Object.freeze([
  Object.freeze({ id: 'prefab_turret_mk1', category: 'model', icon: 'cube', label: 'Wasteland Turret Mk1', subtitle: 'Prefab · Mesh + Collider + SpinScript' }),
  Object.freeze({ id: 'prefab_supply_crate', category: 'model', icon: 'box', label: 'Supply Crate', subtitle: 'Prefab · 战术补给箱' }),
  Object.freeze({ id: 'mat_dunhuang_stone', category: 'material', icon: 'palette', label: '敦煌砂岩 PBR', subtitle: 'FT_PBR 6变体 · R=0.72 M=0.04' }),
  Object.freeze({ id: 'mat_celadon_glaze', category: 'material', icon: 'spark', label: '汝窑天青釉面', subtitle: 'FT_PBR 6变体 · Clearcoat 釉质' }),
  Object.freeze({ id: 'script_turret_spin', category: 'script', icon: 'code', label: 'TurretSpinScript', subtitle: 'FtScriptBehavior · EditMode 热替换' }),
  Object.freeze({ id: 'script_sentinel_patrol', category: 'script', icon: 'code', label: 'SentinelPatrolScript', subtitle: 'FtScriptBehavior · Play 态巡逻' }),
  Object.freeze({ id: 'preset_canyon_golden', category: 'preset', icon: 'sun', label: '大峡谷黄金时刻', subtitle: 'LookDev · Sky1 + SphereFog' }),
  Object.freeze({ id: 'preset_canyon_overcast', category: 'preset', icon: 'sliders', label: '薄雾阴天考场', subtitle: 'LookDev · SH16 + Soft-Reinhard' }),
]);

function injectDrawerStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-drawer-host{position:fixed;left:0;right:0;bottom:0;height:260px;z-index:var(--z-drawer,600);display:flex;flex-direction:column;background:var(--ft-surface,rgba(23,25,28,.97));border-top:1px solid var(--ft-border-focus,rgba(90,143,163,.62));box-shadow:0 -14px 36px rgba(0,0,0,.55);backdrop-filter:blur(12px);color:var(--ft-text-1,#DED9CE);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;transform:translateY(105%);opacity:0;pointer-events:none;transition:transform .18s ease-out,opacity .15s ease-out;}
.ft-drawer-host.open{transform:translateY(0);opacity:1;pointer-events:auto;}
@media (prefers-reduced-motion:reduce){.ft-drawer-host{transition:none;}}
.ft-drawer-hdr{height:36px;padding:0 12px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.13));display:flex;align-items:center;justify-content:space-between;gap:10px;flex-shrink:0;}
.ft-drawer-hl,.ft-drawer-hr{display:flex;align-items:center;gap:7px;min-width:0;}
.ft-drawer-title{font-weight:700;font-size:12px;color:var(--ft-accent-hi,#72A6B9);white-space:nowrap;}
.ft-drawer-tabs{display:flex;align-items:center;gap:4px;}
.ft-drawer-tab{height:23px;padding:0 8px;border-radius:999px;border:1px solid var(--ft-border,rgba(222,217,206,.13));background:var(--ft-bg-0,#111214);color:var(--ft-text-2,#9A968D);font-size:10.8px;font-weight:600;cursor:pointer;}
.ft-drawer-tab.active{border-color:var(--ft-border-focus,rgba(90,143,163,.62));background:var(--ft-accent-bg,rgba(90,143,163,.22));color:var(--ft-text-1,#DED9CE);}
.ft-drawer-search{width:210px;height:24px;padding:0 8px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-size:11.2px;outline:none;}
.ft-drawer-search:focus{border-color:var(--ft-accent,#5A8FA3);}
.ft-drawer-btn{height:24px;padding:0 8px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font-size:10.8px;font-weight:600;display:inline-flex;align-items:center;gap:4px;cursor:pointer;}
.ft-drawer-btn.active{border-color:var(--ft-gold,#C49B5C);background:var(--ft-gold-bg,rgba(196,155,92,.2));color:var(--ft-gold,#C49B5C);}
.ft-drawer-body{flex:1;overflow-y:auto;padding:10px 12px;display:grid;grid-template-columns:repeat(auto-fill,minmax(196px,1fr));gap:8px;align-content:start;}
.ft-drawer-card{text-align:left;padding:8px 10px;border-radius:7px;border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-1,#DED9CE);display:flex;align-items:center;gap:8px;cursor:pointer;}
.ft-drawer-card:hover{border-color:var(--ft-border-focus,rgba(90,143,163,.62));background:var(--ft-bg-3,#24282D);}
.ft-drawer-ico{width:28px;height:28px;border-radius:6px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.13));display:inline-flex;align-items:center;justify-content:center;color:var(--ft-accent-hi,#72A6B9);flex-shrink:0;}
.ft-drawer-info{min-width:0;flex:1;}
.ft-drawer-name{font-size:11.6px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ft-drawer-sub{font-size:10.2px;color:var(--ft-text-2,#9A968D);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建 UE5 风格 Ctrl+Space 底部滑出内容抽屉（4 轮 mount/dispose 严格 +0/+0）。 */
export function createFtContentDrawer({
  parent = typeof document !== 'undefined' ? document.body : null,
  doc = parent?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  items = DEFAULT_DRAWER_ITEMS,
  enableHotkey = true,
  onSelectItem = null,
  onOpenChange = null,
} = {}) {
  let openState = false, pinned = false, category = 'all', searchQuery = '', disposed = false;
  let itemList = Array.isArray(items) ? [...items] : [...DEFAULT_DRAWER_ITEMS];
  let hostEl = null, bodyEl = null, searchEl = null, pinBtn = null, tabBtns = [];

  const el = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const ico = (name, size = 13) => createFtIcon(name, { doc, size });

  function getVisibleItems() {
    const q = searchQuery.trim().toLowerCase();
    return itemList.filter((it) => {
      if (!it) return false;
      if (category !== 'all' && it.category !== category) return false;
      if (!q) return true;
      return `${it.label || ''} ${it.subtitle || ''} ${it.id || ''} ${it.category || ''}`.toLowerCase().includes(q);
    });
  }

  function renderCards() {
    if (disposed || !bodyEl || !doc) return;
    clearDomChildren(bodyEl);
    for (const tb of tabBtns) tb.className = `ft-drawer-tab${tb.dataset?.drawerCat === category ? ' active' : ''}`;
    if (pinBtn) pinBtn.className = `ft-drawer-btn${pinned ? ' active' : ''}`;
    const visible = getVisibleItems();
    if (!visible.length) {
      bodyEl.appendChild(el('div', { style: 'grid-column:1/-1;color:var(--ft-text-2,#9A968D);padding:12px;' }, '未找到匹配的资产、材质或脚本条目。'));
      return;
    }
    for (const item of visible) {
      const card = el('button', {
        type: 'button', className: 'ft-drawer-card', draggable: true, dataset: { drawerItemId: item.id },
        onClick: () => { onSelectItem?.(item); if (!pinned) close(); },
      },
      el('span', { className: 'ft-drawer-ico' }, ico(item.icon || 'box', 14)),
      el('span', { className: 'ft-drawer-info' }, el('div', { className: 'ft-drawer-name' }, item.label || item.id), el('div', { className: 'ft-drawer-sub' }, item.subtitle || item.category || '')),
      );
      bodyEl.appendChild(card);
    }
  }

  function setOpen(flag) {
    if (disposed) return false;
    const next = Boolean(flag);
    if (next === openState) return openState;
    openState = next;
    hostEl?.classList?.toggle?.('open', openState);
    if (openState) { renderCards(); searchEl?.focus?.(); }
    onOpenChange?.(openState);
    return openState;
  }
  const open = () => setOpen(true);
  const close = () => setOpen(false);
  const toggle = () => setOpen(!openState);

  const onKeyDown = (ev) => {
    if (disposed || !ev) return;
    if (enableHotkey && (ev.ctrlKey || ev.metaKey) && (ev.code === 'Space' || ev.key === ' ')) {
      ev.preventDefault?.(); toggle(); return;
    }
    if (openState && !pinned && (ev.code === 'Escape' || ev.key === 'Escape')) {
      ev.preventDefault?.(); close();
    }
  };
  const onPointerDown = (ev) => {
    if (disposed || !openState || pinned || !hostEl) return;
    if (typeof hostEl.contains === 'function' && hostEl.contains(ev?.target)) return;
    close();
  };

  if (parent && doc) {
    injectDrawerStyles(doc);
    tabBtns = FT_CONTENT_DRAWER_CATEGORIES.map((c) => el('button', {
      type: 'button', className: `ft-drawer-tab${c.id === category ? ' active' : ''}`, dataset: { drawerCat: c.id },
      onClick: () => { category = c.id; renderCards(); },
    }, c.label));
    searchEl = el('input', { className: 'ft-drawer-search', type: 'search', placeholder: '筛选资产 / 材质 / 脚本 / 预设...', onInput: (e) => { searchQuery = String(e.target.value || ''); renderCards(); } });
    pinBtn = el('button', { type: 'button', className: 'ft-drawer-btn', title: '钉选抽屉（点击外部不自动收起）', dataset: { drawerPin: '1' }, onClick: () => { pinned = !pinned; renderCards(); } }, ico('lock', 12), 'Pin');
    const closeBtn = el('button', { type: 'button', className: 'ft-drawer-btn', title: '收起 (Esc)', onClick: () => close() }, ico('close', 12));
    bodyEl = el('div', { className: 'ft-drawer-body' });
    hostEl = el('section', { className: 'ft-drawer-host', dataset: { ftContentDrawer: '1' }, role: 'region', 'aria-label': 'Content Drawer' },
      el('header', { className: 'ft-drawer-hdr' },
        el('div', { className: 'ft-drawer-hl' }, ico('folder', 14), el('span', { className: 'ft-drawer-title' }, 'Content Drawer (Ctrl+Space)'), el('div', { className: 'ft-drawer-tabs' }, ...tabBtns)),
        el('div', { className: 'ft-drawer-hr' }, searchEl, pinBtn, closeBtn),
      ),
      bodyEl,
    );
    parent.appendChild(hostEl);
    renderCards();
  }

  windowObject?.addEventListener?.('keydown', onKeyDown);
  windowObject?.addEventListener?.('pointerdown', onPointerDown);

  return {
    open, close, toggle,
    isOpen: () => openState,
    setPinned(flag) { pinned = Boolean(flag); renderCards(); return pinned; },
    isPinned: () => pinned,
    setCategory(cat) { category = String(cat || 'all'); renderCards(); },
    getCategory: () => category,
    setSearchQuery(q) { searchQuery = String(q || ''); if (searchEl) searchEl.value = searchQuery; renderCards(); },
    setItems(next) { itemList = Array.isArray(next) ? [...next] : []; renderCards(); },
    getVisibleItems,
    dispose() {
      if (disposed) return;
      disposed = true; openState = false;
      windowObject?.removeEventListener?.('keydown', onKeyDown);
      windowObject?.removeEventListener?.('pointerdown', onPointerDown);
      if (hostEl) { if (typeof hostEl.remove === 'function') hostEl.remove(); else hostEl.parentNode?.removeChild?.(hostEl); }
      hostEl = null; bodyEl = null; searchEl = null; pinBtn = null; tabBtns = [];
    },
  };
}
