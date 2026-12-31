// FtUnifiedHierarchyPanel.js — FTEditor 3.0 Unity/UE 统一多级父子大纲（纯灰度禁用连带 · 0 行尾状态文字 · 眼/锁双向绑定 editorLocked · <=315L）。
// 同时支持：① GOM / ECS 模式（world + bus，眼/锁双向直连 SET_ACTIVE & GameObject.editorLocked）；② Snapshot 适配器模式。

import { FT_TRANSACTION_OPS } from '../../foundation/scene-graph/index.js';
import { injectFtUiTokens } from '../ui-core/FtUiTokens.js';
import { createFtIcon, resolveEntityIconName } from '../ui-core/FtIconRegistry.js';

const STYLE_ID = 'ft-unified-hierarchy-style-v2';

const CATEGORY_TABS = Object.freeze([
  { id: 'all', label: '全部' },
  { id: 'light', label: '光源' },
  { id: 'mesh', label: '场景' },
  { id: 'volume', label: '体积/后效' },
]);

function ensureUnifiedHierarchyStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const mount = doc.head || doc.documentElement || null;
  if (!mount || typeof mount.appendChild !== 'function') return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = [
    '.ft-uh-root{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--ft-bg-1,#17191C);color:var(--ft-text-1,#DED9CE);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;user-select:none;}',
    '.ft-uh-hdr{height:32px;padding:0 10px;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:6px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));font-weight:600;}',
    '.ft-uh-cnt{font:600 10px ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);}',
    '.ft-uh-sub{padding:6px 8px;flex-shrink:0;display:flex;flex-direction:column;gap:5px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));}',
    '.ft-uh-inp{width:100%;height:24px;padding:0 8px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-size:11.2px;box-sizing:border-box;outline:none;}',
    '.ft-uh-inp:focus{border-color:var(--ft-accent-hi,#72A6B9);}',
    '.ft-uh-chips{display:flex;align-items:center;gap:4px;flex-wrap:wrap;}',
    '.ft-uh-chip{height:20px;padding:0 7px;border-radius:999px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-2,#9A968D);font-size:10.4px;cursor:pointer;}',
    '.ft-uh-chip.active{background:var(--ft-accent-bg,rgba(90,143,163,.22));border-color:var(--ft-border-focus,rgba(90,143,163,.6));color:var(--ft-text-1,#DED9CE);font-weight:600;}',
    '.ft-uh-tree{flex:1;overflow-y:auto;padding:4px 4px 8px;display:flex;flex-direction:column;gap:1px;}',
    '.ft-uh-row{position:relative;display:flex;align-items:center;gap:4px;height:24px;min-height:24px;padding-right:6px;border-radius:4px;border:1px solid transparent;cursor:pointer;}',
    '.ft-uh-row:hover{background:var(--ft-bg-3,#24282D);}',
    '.ft-uh-row.selected{background:var(--ft-accent-bg,rgba(90,143,163,.22));border-color:var(--ft-border-focus,rgba(90,143,163,.62));box-shadow:inset 2px 0 0 var(--ft-accent-hi,#72A6B9);font-weight:600;}',
    '.ft-uh-row.is-disabled-gray{opacity:.44;filter:saturate(.15);}',
    '.ft-uh-guide{position:absolute;top:0;bottom:0;width:1px;background:var(--ft-border-subtle,rgba(222,217,206,.1));pointer-events:none;}',
    '.ft-uh-caret{width:14px;height:14px;padding:0;border:0;border-radius:3px;background:transparent;color:var(--ft-text-2,#9A968D);font-size:10px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;cursor:pointer;}',
    '.ft-uh-caret.leaf{visibility:hidden;cursor:default;}',
    '.ft-uh-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.4px;}',
    '.ft-uh-acts{display:inline-flex;align-items:center;gap:2px;flex-shrink:0;opacity:0;transition:opacity .12s ease;}',
    '.ft-uh-row:hover .ft-uh-acts,.ft-uh-row.selected .ft-uh-acts,.ft-uh-row.has-lock .ft-uh-acts{opacity:1;}',
    '.ft-uh-ibtn{width:18px;height:18px;padding:0;border:0;border-radius:3px;background:transparent;color:var(--ft-text-3,#6D6A63);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;}',
    '.ft-uh-ibtn:hover{background:var(--ft-bg-4,#2D3238);color:var(--ft-text-1,#DED9CE);}',
    '.ft-uh-ibtn.on{color:var(--ft-text-2,#9A968D);}.ft-uh-ibtn.locked{color:var(--ft-gold,#C49B5C);}',
    '.ft-uh-empty{padding:14px 8px;text-align:center;color:var(--ft-text-2,#9A968D);font-size:11.2px;}',
  ].join('\n');
  mount.appendChild(st);
}

const mk = (doc, tag, cls = '', txt = null) => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
};

function classifyItemCategory(item) {
  const k = String(item.kind || '').toLowerCase();
  if (k.includes('light')) return 'light';
  if (k === 'gi_volume' || k === 'postprocess' || k === 'camera' || k === 'audio') return 'volume';
  return 'mesh';
}

function normalizeSnapshotTree(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return [];
  const out = [];
  if (snapshot.directionalLight) {
    const dl = snapshot.directionalLight;
    out.push({ id: String(dl.id || 'main_sun'), name: dl.label || 'DirectionalLight', kind: 'directional_light', visible: dl.enabled !== false, activeInHierarchy: dl.enabled !== false, locked: Boolean(dl.locked), raw: dl, children: [] });
  }
  for (const l of (snapshot.lights || [])) out.push({ id: String(l.id), name: l.label || `Light_${l.id}`, kind: l.type === 'spot' ? 'spot_light' : (l.type === 'directional' ? 'directional_light' : 'point_light'), visible: l.enabled !== false, activeInHierarchy: l.enabled !== false, locked: Boolean(l.locked), raw: l, children: [] });
  for (const g of (snapshot.giVolumes || [])) out.push({ id: String(g.id), name: g.label || `GiVolume_${g.id}`, kind: 'gi_volume', visible: g.enabled !== false, activeInHierarchy: g.enabled !== false, locked: Boolean(g.locked), raw: g, children: [] });
  for (const c of (snapshot.cameras || [])) out.push({ id: String(c.id), name: c.label || `Camera_${c.id}`, kind: 'camera', visible: c.enabled !== false, activeInHierarchy: c.enabled !== false, locked: Boolean(c.locked), raw: c, children: [] });
  for (const a of (snapshot.audioSources || [])) out.push({ id: String(a.id), name: a.label || `Audio_${a.id}`, kind: 'audio', visible: !a.muted, activeInHierarchy: !a.muted, locked: Boolean(a.locked), raw: a, children: [] });
  for (const o of (snapshot.objects || [])) out.push({ id: String(o.id), name: o.label || o.name || `Mesh_${o.id}`, kind: 'mesh', visible: o.visible !== false && o.activeSelf !== false, activeInHierarchy: o.visible !== false && o.activeSelf !== false, locked: Boolean(o.locked), isPrefab: Boolean(o.isPrefab), raw: o, children: [] });
  return out;
}

/** 创建 FTEditor 3.0 唯一统一多级父子大纲面板（纯灰度禁用连带、0 行尾状态文字、眼/锁双向绑定 editorLocked）。 */
export function createFtUnifiedHierarchyPanel({
  container = null, doc = null, world = null, bus = null, getSceneSnapshot = null,
  onSelect = null, onFocus = null, onToggleVisible = null, onToggleLocked = null,
  onNodeContextMenu = null, onBlankContextMenu = null,
} = {}) {
  const d = doc || container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let selectedId = null, searchQuery = '', activeCategory = 'all', disposed = false;
  let root = null, countEl = null, treeEl = null, searchInp = null;
  const chipBtns = [], collapsedIds = new Set();

  function matchesSelf(item) {
    if (activeCategory !== 'all' && classifyItemCategory(item) !== activeCategory) return false;
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return String(item.name || '').toLowerCase().includes(q)
      || String(item.id || '').toLowerCase().includes(q)
      || (Array.isArray(item.tags) && item.tags.some((t) => String(t).toLowerCase().includes(q)));
  }

  function buildWorldTree() {
    const visit = (go, parentActive) => {
      if (!go || go.isDestroyed) return null;
      const comps = go.listComponents?.() || [];
      let kind = 'mesh';
      if (comps.some((c) => c.type === 'FtLightComponent')) kind = 'directional_light';
      else if (comps.some((c) => c.type === 'FtAudioSource')) kind = 'audio';
      else if (comps.some((c) => c.type === 'FtGiVolume')) kind = 'gi_volume';
      else if (comps.some((c) => c.type === 'FtCameraComponent')) kind = 'camera';
      const selfOn = Boolean(go.activeSelf);
      const hierOn = go.activeInHierarchy !== undefined ? Boolean(go.activeInHierarchy && parentActive) : Boolean(parentActive && selfOn);
      const children = [];
      for (const ch of (go.transform?.children || [])) {
        if (ch?.gameObject) { const sub = visit(ch.gameObject, hierOn); if (sub) children.push(sub); }
      }
      return {
        id: String(go.id), name: go.name, kind, visible: selfOn, activeInHierarchy: hierOn,
        locked: Boolean(go.editorLocked), isPrefab: Boolean(go.prefabLink?.prefabId),
        tags: go.tags || [], raw: go, isGo: true, children,
      };
    };
    return world.rootObjects.map((r) => visit(r, true)).filter(Boolean);
  }

  function collectTree() {
    if (world && Array.isArray(world.rootObjects)) return buildWorldTree();
    return typeof getSceneSnapshot === 'function' ? normalizeSnapshotTree(getSceneSnapshot()) : [];
  }

  function filterTree(nodes) {
    if (!searchQuery && activeCategory === 'all') return nodes;
    const walk = (n) => {
      const kids = (n.children || []).map(walk).filter(Boolean);
      if (matchesSelf(n) || kids.length > 0) return { ...n, children: kids, _forceExpand: kids.length > 0 };
      return null;
    };
    return nodes.map(walk).filter(Boolean);
  }

  function flattenNodes(nodes, out = []) {
    for (const n of nodes) { out.push(n); if (n.children?.length) flattenNodes(n.children, out); }
    return out;
  }

  function handleToggleVisible(item) {
    if (item.isGo && bus) {
      bus.execute({ op: FT_TRANSACTION_OPS.SET_ACTIVE, id: item.id, activeSelf: !item.visible }, { source: 'human' });
      return;
    }
    onToggleVisible?.(item.raw || item, !item.visible);
    refresh();
  }

  function handleToggleLocked(item) {
    const nextLocked = !item.locked;
    if (item.isGo && bus) {
      bus.execute({ op: FT_TRANSACTION_OPS.SET_EDITOR_LOCKED, id: item.id, editorLocked: nextLocked }, { source: 'human' });
      return;
    }
    if (item.raw && typeof item.raw === 'object') item.raw.locked = nextLocked;
    onToggleLocked?.(item.raw || item, nextLocked);
    refresh();
  }

  function selectById(id, { silent = false } = {}) {
    selectedId = id ? String(id) : null;
    refresh();
    if (!silent) {
      const hit = flattenNodes(collectTree()).find((it) => String(it.id) === selectedId) || null;
      onSelect?.(hit ? (hit.raw || hit) : null);
    }
  }

  function renderNode(item, depth) {
    const hasKids = Array.isArray(item.children) && item.children.length > 0;
    const isCol = hasKids && !item._forceExpand && collapsedIds.has(item.id);
    const isDisabledGray = !item.activeInHierarchy;
    const rowCls = [
      'ft-uh-row',
      String(item.id) === selectedId ? 'selected' : '',
      isDisabledGray ? 'is-disabled-gray' : '',
      item.locked ? 'has-lock' : '',
    ].filter(Boolean).join(' ');

    const row = mk(d, 'div', rowCls);
    row.style.paddingLeft = `${6 + depth * 14}px`;
    if (row.dataset) {
      row.dataset.ftHierId = String(item.id);
      row.dataset.ftHierLocked = item.locked ? '1' : '0';
      row.dataset.disabledGray = isDisabledGray ? '1' : '0';
      row.dataset.nodeDepth = String(depth);
    }
    for (let g = 0; g < depth; g += 1) {
      const gd = mk(d, 'span', 'ft-uh-guide');
      gd.style.left = `${12 + g * 14}px`;
      row.appendChild(gd);
    }
    const caret = mk(d, 'button', hasKids ? 'ft-uh-caret' : 'ft-uh-caret leaf', hasKids ? (isCol ? '▸' : '▾') : '');
    caret.type = 'button';
    if (hasKids) caret.addEventListener?.('click', (ev) => { ev?.stopPropagation?.(); if (collapsedIds.has(item.id)) collapsedIds.delete(item.id); else collapsedIds.add(item.id); refresh(); });
    row.appendChild(caret);

    const typeIco = createFtIcon(resolveEntityIconName(item.kind, { isPrefab: item.isPrefab }), { doc: d, size: 14 });
    if (typeIco) row.appendChild(typeIco);
    row.appendChild(mk(d, 'span', 'ft-uh-name', item.name));

    const acts = mk(d, 'span', 'ft-uh-acts');
    const eyeBtn = mk(d, 'button', `ft-uh-ibtn${item.visible ? ' on' : ''}`);
    eyeBtn.type = 'button'; eyeBtn.title = item.visible ? '禁用对象' : '启用对象';
    if (eyeBtn.dataset) eyeBtn.dataset.ftHierEye = String(item.id);
    const eIco = createFtIcon(item.visible ? 'eye' : 'eye-off', { doc: d, size: 13 });
    if (eIco) eyeBtn.appendChild(eIco);
    eyeBtn.addEventListener?.('click', (ev) => { ev?.stopPropagation?.(); handleToggleVisible(item); });

    const lockBtn = mk(d, 'button', `ft-uh-ibtn${item.locked ? ' locked' : ''}`);
    lockBtn.type = 'button'; lockBtn.title = item.locked ? '已锁定（点击解锁）' : '点击锁定';
    if (lockBtn.dataset) lockBtn.dataset.ftHierLock = String(item.id);
    const lIco = createFtIcon(item.locked ? 'lock' : 'unlock', { doc: d, size: 13 });
    if (lIco) lockBtn.appendChild(lIco);
    lockBtn.addEventListener?.('click', (ev) => { ev?.stopPropagation?.(); handleToggleLocked(item); });

    acts.appendChild(eyeBtn); acts.appendChild(lockBtn);
    row.appendChild(acts);
    row.addEventListener?.('click', () => selectById(item.id));
    row.addEventListener?.('dblclick', () => { selectById(item.id); onFocus?.(item.raw || item); });
    row.addEventListener?.('contextmenu', (ev) => { ev?.preventDefault?.(); ev?.stopPropagation?.(); selectById(item.id); onNodeContextMenu?.(item.raw || item, ev); });
    treeEl.appendChild(row);
    if (hasKids && !isCol) for (const ch of item.children) renderNode(ch, depth + 1);
  }

  function refresh() {
    if (disposed || !treeEl || !d) return;
    const rawTree = collectTree();
    const visibleTree = filterTree(rawTree);
    if (countEl) countEl.textContent = String(flattenNodes(rawTree).length);
    while (treeEl.firstChild) treeEl.removeChild(treeEl.firstChild);
    if (visibleTree.length === 0) { treeEl.appendChild(mk(d, 'div', 'ft-uh-empty', '当前无匹配场景节点')); return; }
    for (const r of visibleTree) renderNode(r, 0);
  }

  const onTreeContext = (ev) => { if (ev.target === treeEl) { ev.preventDefault?.(); onBlankContextMenu?.(ev); } };
  const onSearchInput = () => { searchQuery = searchInp?.value?.trim?.() || ''; refresh(); };

  if (d && container) {
    ensureUnifiedHierarchyStyles(d);
    root = mk(d, 'div', 'ft-uh-root');
    if (root.dataset) root.dataset.ftUnifiedHierarchy = '1';
    const hdr = mk(d, 'div', 'ft-uh-hdr');
    const hdrL = mk(d, 'span'); hdrL.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
    const hIco = createFtIcon('sidebar', { doc: d, size: 14 });
    if (hIco) hdrL.appendChild(hIco);
    hdrL.appendChild(mk(d, 'span', '', 'Hierarchy'));
    countEl = mk(d, 'span', 'ft-uh-cnt', '0');
    hdr.appendChild(hdrL); hdr.appendChild(countEl);

    const sub = mk(d, 'div', 'ft-uh-sub');
    searchInp = mk(d, 'input', 'ft-uh-inp');
    searchInp.type = 'search'; searchInp.placeholder = '搜索节点或 Tag...';
    searchInp.addEventListener?.('input', onSearchInput);
    const chips = mk(d, 'div', 'ft-uh-chips');
    for (const c of CATEGORY_TABS) {
      const cb = mk(d, 'button', `ft-uh-chip${c.id === activeCategory ? ' active' : ''}`, c.label);
      cb.type = 'button';
      if (cb.dataset) cb.dataset.ftHierCat = c.id;
      const onCat = () => { activeCategory = c.id; for (const [el, id] of chipBtns) el.classList?.toggle?.('active', id === activeCategory); refresh(); };
      cb.addEventListener?.('click', onCat);
      chipBtns.push([cb, c.id, onCat]);
      chips.appendChild(cb);
    }
    sub.appendChild(searchInp); sub.appendChild(chips);
    treeEl = mk(d, 'div', 'ft-uh-tree');
    treeEl.addEventListener?.('contextmenu', onTreeContext);
    root.appendChild(hdr); root.appendChild(sub); root.appendChild(treeEl);
    container.appendChild(root);
  }

  const unsubTx = bus?.onTransaction?.(() => refresh()) || (() => {});
  refresh();

  return {
    refresh, selectById,
    setSearchQuery(q) { searchQuery = String(q || '').trim(); refresh(); },
    setCategory(c) { activeCategory = String(c || 'all'); refresh(); },
    getSelectedId: () => selectedId,
    getRootElement: () => root,
    get isDisposed() { return disposed; },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubTx();
      searchInp?.removeEventListener?.('input', onSearchInput);
      treeEl?.removeEventListener?.('contextmenu', onTreeContext);
      for (const [el, , fn] of chipBtns) el.removeEventListener?.('click', fn);
      if (root?.remove) root.remove();
      else root?.parentNode?.removeChild?.(root);
      root = null; treeEl = null; countEl = null; searchInp = null;
    },
  };
}
