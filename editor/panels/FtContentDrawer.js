// FtContentDrawer.js — UE5 风格 Ctrl+Space 底部滑出内容抽屉（缩略图 LRU 缓存 + type:/tag: 结构化筛选 + Pin 钉选 · 4 轮 +0/+0 · <=280L）。

import { injectFtUiTokens, subscribeFtUiTheme } from '../ui-core/FtUiTokens.js';
import { createFtIcon } from '../ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from '../ui-core/FtSafeDom.js';
import { createFtAssetThumbnailBakeCache, resolveAssetThumbnailType } from './FtAssetThumbnailBakeCache.js';

const STYLE_ID = 'ft-content-drawer-v3-style';
export const FT_CONTENT_DRAWER_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'all', label: '全部' }),
  Object.freeze({ id: 'model', label: '模型' }),
  Object.freeze({ id: 'material', label: '材质' }),
  Object.freeze({ id: 'script', label: '脚本' }),
  Object.freeze({ id: 'preset', label: '预设' }),
]);

export const FT_CONTENT_DRAWER_QUICK_TAGS = Object.freeze([
  'type:mesh', 'type:material', 'type:prefab', 'type:terrain', 'type:audio', 'type:sequencer', 'tag:dunhuang', 'tag:pbr',
]);

export const DEFAULT_DRAWER_ITEMS = Object.freeze([
  Object.freeze({ id: 'prefab_turret_mk1', category: 'model', assetType: 'prefab', tags: ['combat', 'prefab'], icon: 'cube', label: 'Wasteland Turret Mk1', subtitle: 'Prefab · Mesh + Collider + SpinScript' }),
  Object.freeze({ id: 'prefab_supply_crate', category: 'model', assetType: 'mesh', tags: ['prop', 'dunhuang'], icon: 'box', label: 'Supply Crate', subtitle: 'Mesh · 战术补给箱' }),
  Object.freeze({ id: 'mat_dunhuang_stone', category: 'material', assetType: 'material', roughness: 0.72, previewColor: '#C49B5C', tags: ['pbr', 'dunhuang'], icon: 'palette', label: '敦煌砂岩 PBR', subtitle: 'FT_PBR 6变体 · R=0.72 M=0.04' }),
  Object.freeze({ id: 'mat_celadon_glaze', category: 'material', assetType: 'material', roughness: 0.18, previewColor: '#72A6B9', tags: ['pbr', 'song'], icon: 'spark', label: '汝窑天青釉面', subtitle: 'FT_PBR 6变体 · Clearcoat 釉质' }),
  Object.freeze({ id: 'terrain_yardang_4splat', category: 'preset', assetType: 'terrain', tags: ['terrain', 'dunhuang'], icon: 'grid', label: '敦煌雅丹四通道地形', subtitle: 'Terrain · Heightmap + 4-Splat' }),
  Object.freeze({ id: 'audio_dunhuang_chime', category: 'preset', assetType: 'audio', tags: ['audio', 'dunhuang'], icon: 'audio', label: '敦煌古磬与低音鼓', subtitle: 'Audio · 空间遮挡声效包' }),
  Object.freeze({ id: 'seq_boss_entrance', category: 'preset', assetType: 'sequencer', tags: ['cutscene', 'boss'], icon: 'sliders', label: 'Boss 登场 5 轨过场', subtitle: 'Sequencer · 12s 导演序列' }),
  Object.freeze({ id: 'script_turret_spin', category: 'script', assetType: 'prefab', tags: ['script', 'hotreload'], icon: 'code', label: 'TurretSpinScript', subtitle: 'FtScriptBehavior · EditMode 热替换' }),
  Object.freeze({ id: 'script_sentinel_patrol', category: 'script', assetType: 'prefab', tags: ['script', 'ai'], icon: 'code', label: 'SentinelPatrolScript', subtitle: 'FtScriptBehavior · Play 态巡逻' }),
  Object.freeze({ id: 'preset_canyon_golden', category: 'preset', assetType: 'terrain', tags: ['lookdev', 'dunhuang'], icon: 'sun', label: '大峡谷黄金时刻', subtitle: 'LookDev · Sky1 + SphereFog' }),
  Object.freeze({ id: 'preset_canyon_overcast', category: 'preset', assetType: 'terrain', tags: ['lookdev'], icon: 'sliders', label: '薄雾阴天考场', subtitle: 'LookDev · SH16 + Soft-Reinhard' }),
]);

/** 解析 Content Drawer 搜索表达式（支持 type:<类别>、tag:<标签> 与自由关键词组合过滤）。 */
export function parseContentDrawerQuery(rawQuery = '') {
  const types = [], tags = [], terms = [];
  for (const token of String(rawQuery || '').trim().toLowerCase().split(/\s+/).filter(Boolean)) {
    if (token.startsWith('type:') && token.length > 5) types.push(token.slice(5));
    else if (token.startsWith('tag:') && token.length > 4) tags.push(token.slice(4));
    else terms.push(token);
  }
  return { types, tags, terms };
}

function injectDrawerStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-drawer-host{position:fixed;left:0;right:0;bottom:0;height:286px;z-index:var(--z-drawer,600);display:flex;flex-direction:column;background:var(--ft-surface,rgba(23,25,28,.97));border-top:1px solid var(--ft-border-focus,rgba(90,143,163,.62));box-shadow:0 -14px 36px rgba(0,0,0,.55);backdrop-filter:blur(12px);color:var(--ft-text-1,#DED9CE);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;transform:translateY(105%);opacity:0;pointer-events:none;transition:transform .18s ease-out,opacity .15s ease-out;}
.ft-drawer-host.open{transform:translateY(0);opacity:1;pointer-events:auto;}
@media (prefers-reduced-motion:reduce){.ft-drawer-host{transition:none;}}
.ft-drawer-hdr{height:36px;padding:0 12px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.13));display:flex;align-items:center;justify-content:space-between;gap:10px;flex-shrink:0;}
.ft-drawer-hl,.ft-drawer-hr{display:flex;align-items:center;gap:7px;min-width:0;}
.ft-drawer-title{font-weight:700;font-size:12px;color:var(--ft-accent-hi,#72A6B9);white-space:nowrap;}
.ft-drawer-tabs,.ft-drawer-chips{display:flex;align-items:center;gap:4px;flex-wrap:wrap;}
.ft-drawer-chips{padding:5px 12px;background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));flex-shrink:0;}
.ft-drawer-tab,.ft-drawer-chip{height:22px;padding:0 8px;border-radius:999px;border:1px solid var(--ft-border,rgba(222,217,206,.13));background:var(--ft-bg-0,#111214);color:var(--ft-text-2,#9A968D);font-size:10.5px;font-weight:600;cursor:pointer;}
.ft-drawer-tab.active,.ft-drawer-chip.active{border-color:var(--ft-border-focus,rgba(90,143,163,.62));background:var(--ft-accent-bg,rgba(90,143,163,.22));color:var(--ft-text-1,#DED9CE);}
.ft-drawer-search{width:230px;height:24px;padding:0 8px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-size:11.2px;outline:none;}
.ft-drawer-search:focus{border-color:var(--ft-accent,#5A8FA3);}
.ft-drawer-btn{height:24px;padding:0 8px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font-size:10.8px;font-weight:600;display:inline-flex;align-items:center;gap:4px;cursor:pointer;}
.ft-drawer-btn.active{border-color:var(--ft-gold,#C49B5C);background:var(--ft-gold-bg,rgba(196,155,92,.2));color:var(--ft-gold,#C49B5C);}
.ft-drawer-body{flex:1;overflow-y:auto;padding:10px 12px;display:grid;grid-template-columns:repeat(auto-fill,minmax(212px,1fr));gap:8px;align-content:start;}
.ft-drawer-card{text-align:left;padding:7px 9px;border-radius:7px;border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-1,#DED9CE);display:flex;align-items:center;gap:9px;cursor:pointer;}
.ft-drawer-card:hover{border-color:var(--ft-border-focus,rgba(90,143,163,.62));background:var(--ft-bg-3,#24282D);}
.ft-drawer-ico{width:28px;height:28px;border-radius:6px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.13));display:inline-flex;align-items:center;justify-content:center;color:var(--ft-accent-hi,#72A6B9);flex-shrink:0;}
.ft-thumb-box{width:46px;height:46px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;object-fit:cover;font:700 9.5px ui-monospace,Consolas,monospace;color:var(--ft-accent-hi,#72A6B9);}
.ft-drawer-info{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px;}
.ft-drawer-name{font-size:11.6px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ft-drawer-sub{font-size:10.1px;color:var(--ft-text-2,#9A968D);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ft-drawer-tags{display:flex;gap:3px;flex-wrap:wrap;}.ft-drawer-tag{padding:0 5px;border-radius:3px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));font:600 9.4px ui-monospace,Consolas,monospace;color:var(--ft-gold,#C49B5C);}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建 UE5 风格 Ctrl+Space 底部滑出内容抽屉（缩略图 LRU + type:/tag: 筛选 · 4 轮 +0/+0）。 */
export function createFtContentDrawer({
  parent = typeof document !== 'undefined' ? document.body : null,
  doc = parent?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  items = DEFAULT_DRAWER_ITEMS,
  thumbnailCache = null,
  initialViewMode = 'thumbnail',
  enableHotkey = true,
  onSelectItem = null,
  onOpenChange = null,
} = {}) {
  let openState = false, pinned = false, category = 'all', searchQuery = '', disposed = false;
  let viewMode = initialViewMode === 'compact' ? 'compact' : 'thumbnail';
  let itemList = Array.isArray(items) ? [...items] : [...DEFAULT_DRAWER_ITEMS];
  const ownsThumbCache = !thumbnailCache;
  const thumbCache = thumbnailCache || createFtAssetThumbnailBakeCache({ maxEntries: 96, sizePx: 64, doc });
  let hostEl = null, bodyEl = null, searchEl = null, pinBtn = null, viewBtn = null, tabBtns = [], chipBtns = [], unsubTheme = null;

  const el = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const ico = (name, size = 13) => createFtIcon(name, { doc, size });

  function getVisibleItems() {
    const { types, tags, terms } = parseContentDrawerQuery(searchQuery);
    return itemList.filter((it) => {
      if (!it) return false;
      if (category !== 'all' && it.category !== category) return false;
      const itemType = resolveAssetThumbnailType(it);
      const itemTags = (Array.isArray(it.tags) ? it.tags : []).map((t) => String(t).toLowerCase());
      if (types.length > 0 && !types.includes(itemType)) return false;
      if (tags.length > 0 && !tags.every((tg) => itemTags.includes(tg))) return false;
      if (terms.length === 0) return true;
      const hay = `${it.label || ''} ${it.subtitle || ''} ${it.id || ''} ${it.category || ''} ${itemType} ${itemTags.join(' ')}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }

  function renderCards() {
    if (disposed || !bodyEl || !doc) return;
    clearDomChildren(bodyEl);
    for (const tb of tabBtns) tb.className = `ft-drawer-tab${tb.dataset?.drawerCat === category ? ' active' : ''}`;
    const qLower = searchQuery.toLowerCase();
    for (const cb of chipBtns) cb.className = `ft-drawer-chip${qLower.includes(cb.dataset?.drawerChip || '') ? ' active' : ''}`;
    if (pinBtn) pinBtn.className = `ft-drawer-btn${pinned ? ' active' : ''}`;
    if (viewBtn) viewBtn.className = `ft-drawer-btn${viewMode === 'thumbnail' ? ' active' : ''}`;
    const visible = getVisibleItems();
    if (!visible.length) {
      bodyEl.appendChild(el('div', { style: 'grid-column:1/-1;color:var(--ft-text-2,#9A968D);padding:12px;' }, '未找到匹配的资产、材质、地形、音频或过场条目。'));
      return;
    }
    for (const item of visible) {
      const visualNode = viewMode === 'thumbnail'
        ? thumbCache.createThumbnailNode(item, { targetDoc: doc, className: 'ft-thumb-box' })
        : el('span', { className: 'ft-drawer-ico' }, ico(item.icon || 'box', 14));
      const tagRow = Array.isArray(item.tags) && item.tags.length > 0
        ? el('div', { className: 'ft-drawer-tags' }, ...item.tags.slice(0, 3).map((t) => el('span', { className: 'ft-drawer-tag' }, `#${t}`)))
        : null;
      const card = el('button', {
        type: 'button', className: 'ft-drawer-card', draggable: true, dataset: { drawerItemId: item.id, drawerAssetType: resolveAssetThumbnailType(item) },
        onClick: () => { onSelectItem?.(item); if (!pinned) close(); },
      }, visualNode, el('span', { className: 'ft-drawer-info' }, el('div', { className: 'ft-drawer-name' }, item.label || item.id), el('div', { className: 'ft-drawer-sub' }, item.subtitle || item.category || ''), tagRow));
      bodyEl.appendChild(card);
    }
  }

  function toggleFilterToken(token) {
    const parts = searchQuery.trim().split(/\s+/).filter(Boolean);
    const idx = parts.findIndex((p) => p.toLowerCase() === token.toLowerCase());
    if (idx >= 0) parts.splice(idx, 1); else parts.push(token);
    searchQuery = parts.join(' ');
    if (searchEl) searchEl.value = searchQuery;
    renderCards();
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
    if (enableHotkey && (ev.ctrlKey || ev.metaKey) && (ev.code === 'Space' || ev.key === ' ')) { ev.preventDefault?.(); toggle(); return; }
    if (openState && !pinned && (ev.code === 'Escape' || ev.key === 'Escape')) { ev.preventDefault?.(); close(); }
  };
  const onPointerDown = (ev) => {
    if (disposed || !openState || pinned || !hostEl) return;
    if (typeof hostEl.contains === 'function' && hostEl.contains(ev?.target)) return;
    close();
  };

  if (parent && doc) {
    injectDrawerStyles(doc);
    tabBtns = FT_CONTENT_DRAWER_CATEGORIES.map((c) => el('button', { type: 'button', className: `ft-drawer-tab${c.id === category ? ' active' : ''}`, dataset: { drawerCat: c.id }, onClick: () => { category = c.id; renderCards(); } }, c.label));
    chipBtns = FT_CONTENT_DRAWER_QUICK_TAGS.map((tok) => el('button', { type: 'button', className: 'ft-drawer-chip', dataset: { drawerChip: tok }, onClick: () => toggleFilterToken(tok) }, tok));
    searchEl = el('input', { className: 'ft-drawer-search', type: 'search', placeholder: '筛选资产 · 支持 type:material tag:dunhuang', onInput: (e) => { searchQuery = String(e.target.value || ''); renderCards(); } });
    viewBtn = el('button', { type: 'button', className: 'ft-drawer-btn active', dataset: { drawerViewMode: '1' }, title: '切换缩略图 / 紧凑视图', onClick: () => { viewMode = viewMode === 'thumbnail' ? 'compact' : 'thumbnail'; renderCards(); } }, ico('grid', 12), '缩略图');
    pinBtn = el('button', { type: 'button', className: 'ft-drawer-btn', title: '钉选抽屉（点击外部不自动收起）', dataset: { drawerPin: '1' }, onClick: () => { pinned = !pinned; renderCards(); } }, ico('lock', 12), 'Pin');
    const closeBtn = el('button', { type: 'button', className: 'ft-drawer-btn', title: '收起 (Esc)', onClick: () => close() }, ico('close', 12));
    bodyEl = el('div', { className: 'ft-drawer-body' });
    hostEl = el('section', { className: 'ft-drawer-host', dataset: { ftContentDrawer: '1' }, role: 'region', 'aria-label': 'Content Drawer' },
      el('header', { className: 'ft-drawer-hdr' },
        el('div', { className: 'ft-drawer-hl' }, ico('folder', 14), el('span', { className: 'ft-drawer-title' }, 'Content Drawer (Ctrl+Space)'), el('div', { className: 'ft-drawer-tabs' }, ...tabBtns)),
        el('div', { className: 'ft-drawer-hr' }, searchEl, viewBtn, pinBtn, closeBtn)),
      el('div', { className: 'ft-drawer-chips', dataset: { drawerFilterChips: '1' } }, ...chipBtns),
      bodyEl);
    parent.appendChild(hostEl);
    unsubTheme = subscribeFtUiTheme(() => { if (!disposed) renderCards(); });
    renderCards();
  }

  windowObject?.addEventListener?.('keydown', onKeyDown);
  windowObject?.addEventListener?.('pointerdown', onPointerDown);

  return {
    open, close, toggle, isOpen: () => openState,
    setPinned(flag) { pinned = Boolean(flag); renderCards(); return pinned; }, isPinned: () => pinned,
    setCategory(cat) { category = String(cat || 'all'); renderCards(); }, getCategory: () => category,
    setViewMode(mode) { viewMode = mode === 'compact' ? 'compact' : 'thumbnail'; renderCards(); return viewMode; }, getViewMode: () => viewMode,
    setSearchQuery(q) { searchQuery = String(q || ''); if (searchEl) searchEl.value = searchQuery; renderCards(); },
    setItems(next) { itemList = Array.isArray(next) ? [...next] : []; renderCards(); },
    getVisibleItems, getThumbnailCacheStats: () => thumbCache.getStats(),
    dispose() {
      if (disposed) return;
      disposed = true; openState = false;
      unsubTheme?.(); unsubTheme = null;
      windowObject?.removeEventListener?.('keydown', onKeyDown);
      windowObject?.removeEventListener?.('pointerdown', onPointerDown);
      if (ownsThumbCache) thumbCache.dispose();
      if (hostEl) { if (typeof hostEl.remove === 'function') hostEl.remove(); else hostEl.parentNode?.removeChild?.(hostEl); }
      hostEl = null; bodyEl = null; searchEl = null; pinBtn = null; viewBtn = null; tabBtns = []; chipBtns = [];
    },
  };
}
