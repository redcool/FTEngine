// FtUnifiedHierarchyPanel.js — FTEditor 3.0 唯一统一场景大纲真源（3 套大纲 → 1 套收敛 · <=340L · 0 Emoji · 16px SVG · --release 0 B）。
// 同时支持：① GOM / ECS 模式（world + bus，眼/锁双向直连 SET_ACTIVE & GameObject.editorLocked / SET_EDITOR_LOCKED）；② Snapshot 适配器模式（v0920 7 类实体大纲）。

import { FT_TRANSACTION_OPS } from '../../foundation/scene-graph/index.js';
import { injectFtUiTokens } from '../ui-core/FtUiTokens.js';
import { createFtIcon, resolveEntityIconName } from '../ui-core/FtIconRegistry.js';

const STYLE_ID = 'ft-unified-hierarchy-style-v1';

const CATEGORY_TABS = Object.freeze([
  { id: 'all', label: '全部' },
  { id: 'light', label: '光源' },
  { id: 'mesh', label: '场景' },
  { id: 'volume', label: '体积/后效' },
]);

function ensureUnifiedHierarchyStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
  const mount = doc.head || doc.documentElement || null;
  if (!mount || typeof mount.appendChild !== 'function') return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
.ft-uh-root{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--ft-bg-1);color:var(--ft-text-1);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;user-select:none;}
.ft-uh-hdr{height:32px;padding:0 10px;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:6px;background:var(--ft-bg-2);border-bottom:1px solid var(--ft-border-subtle);font-weight:600;}
.ft-uh-sub{padding:7px 8px;flex-shrink:0;display:flex;flex-direction:column;gap:6px;border-bottom:1px solid var(--ft-border-subtle);}
.ft-uh-inp{width:100%;height:26px;padding:0 8px;border-radius:4px;border:1px solid var(--ft-border);background:var(--ft-bg-0);color:var(--ft-text-1);font-size:11.5px;box-sizing:border-box;outline:none;}
.ft-uh-inp:focus{border-color:var(--ft-accent);}
.ft-uh-chips{display:flex;align-items:center;gap:4px;flex-wrap:wrap;}
.ft-uh-chip{height:21px;padding:0 7px;border-radius:999px;border:1px solid var(--ft-border);background:var(--ft-bg-2);color:var(--ft-text-2);font-size:10.6px;cursor:pointer;}
.ft-uh-chip.active{background:var(--ft-accent-bg);border-color:var(--ft-border-focus);color:var(--ft-text-1);font-weight:600;}
.ft-uh-tree{flex:1;overflow-y:auto;padding:6px;display:flex;flex-direction:column;gap:2px;}
.ft-uh-folder{display:flex;align-items:center;gap:5px;padding:5px 6px 2px;font-size:10.6px;font-weight:600;color:var(--ft-text-2);}
.ft-uh-row{display:grid;grid-template-columns:16px minmax(0,1fr) auto 20px 20px;align-items:center;gap:5px;height:26px;padding:0 6px;border-radius:4px;border:1px solid transparent;cursor:pointer;}
.ft-uh-row:hover{background:var(--ft-bg-3);}
.ft-uh-row.selected{background:var(--ft-accent-bg);border-color:var(--ft-border-focus);box-shadow:inset 2px 0 0 var(--ft-accent-hi);}
.ft-uh-row.inactive{opacity:.48;}
.ft-uh-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.6px;}
.ft-uh-badge{font:10px ui-monospace,Consolas,monospace;padding:1px 5px;border-radius:3px;background:var(--ft-bg-2);border:1px solid var(--ft-border-subtle);color:var(--ft-text-2);}
.ft-uh-badge.pf{background:var(--ft-gold-bg);border-color:rgba(196,155,92,.45);color:var(--ft-gold);}
.ft-uh-ibtn{width:20px;height:20px;padding:0;border:0;border-radius:3px;background:transparent;color:var(--ft-text-3);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;}
.ft-uh-ibtn:hover{background:var(--ft-bg-4);color:var(--ft-text-1);}
.ft-uh-ibtn.on{color:var(--ft-text-2);}
.ft-uh-ibtn.locked{color:var(--ft-gold);}
.ft-uh-empty{padding:14px 8px;text-align:center;color:var(--ft-text-2);font-size:11.4px;}
`.trim();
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

function normalizeSnapshotItems(snapshot) {
  const out = [];
  if (!snapshot || typeof snapshot !== 'object') return out;
  if (snapshot.directionalLight) {
    out.push({ id: snapshot.directionalLight.id || 'main_sun', name: snapshot.directionalLight.label || 'DirectionalLight (Main Sun)', kind: 'directional_light', folder: 'Environment & Lighting', visible: snapshot.directionalLight.enabled !== false, locked: Boolean(snapshot.directionalLight.locked), raw: snapshot.directionalLight });
  }
  for (const l of (snapshot.lights || [])) out.push({ id: String(l.id), name: l.label || `Light_${l.id}`, kind: 'light', folder: 'Environment & Lighting', visible: l.enabled !== false, locked: Boolean(l.locked), raw: l });
  for (const g of (snapshot.giVolumes || [])) out.push({ id: String(g.id), name: g.label || `GiVolume_${g.id}`, kind: 'gi_volume', folder: 'Environment & Lighting', visible: g.enabled !== false, locked: Boolean(g.locked), badge: 'GI', raw: g });
  for (const c of (snapshot.cameras || [])) out.push({ id: String(c.id), name: c.label || `Camera_${c.id}`, kind: 'camera', folder: 'Cameras & Audio', visible: c.enabled !== false, locked: Boolean(c.locked), raw: c });
  for (const a of (snapshot.audioSources || [])) out.push({ id: String(a.id), name: a.label || `Audio_${a.id}`, kind: 'audio', folder: 'Cameras & Audio', visible: !a.muted, locked: Boolean(a.locked), badge: '3D', raw: a });
  for (const o of (snapshot.objects || [])) out.push({ id: String(o.id), name: o.label || o.name || `Mesh_${o.id}`, kind: 'mesh', folder: o.folder || 'Scene Objects', visible: o.visible !== false, locked: Boolean(o.locked), isPrefab: Boolean(o.isPrefab), raw: o });
  return out;
}

/** 创建 FTEditor 3.0 唯一统一场景大纲面板（支持 GOM world+bus 与 Snapshot 双源，眼/锁双向绑定 editorLocked）。 */
export function createFtUnifiedHierarchyPanel({
  container = null,
  doc = null,
  world = null,
  bus = null,
  getSceneSnapshot = null,
  onSelect = null,
  onFocus = null,
  onToggleVisible = null,
  onToggleLocked = null,
  onNodeContextMenu = null,
  onBlankContextMenu = null,
} = {}) {
  const d = doc || container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let selectedId = null;
  let searchQuery = '';
  let activeCategory = 'all';
  let disposed = false;
  let root = null, countEl = null, treeEl = null, searchInp = null;
  const chipBtns = [];

  function matches(item) {
    if (activeCategory !== 'all' && classifyItemCategory(item) !== activeCategory) return false;
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return String(item.name || '').toLowerCase().includes(q)
      || String(item.id || '').toLowerCase().includes(q)
      || String(item.folder || '').toLowerCase().includes(q)
      || (Array.isArray(item.tags) && item.tags.some((t) => String(t).toLowerCase().includes(q)));
  }

  function collectItems() {
    if (world && Array.isArray(world.rootObjects)) {
      const flat = [];
      const visit = (go, depth, folder) => {
        if (!go || go.isDestroyed) return;
        const comps = go.listComponents?.() || [];
        let kind = 'mesh';
        if (comps.some((c) => c.type === 'FtLightComponent')) kind = 'directional_light';
        else if (comps.some((c) => c.type === 'FtAudioSource')) kind = 'audio';
        else if (comps.some((c) => c.type === 'FtGiVolume')) kind = 'gi_volume';
        else if (comps.some((c) => c.type === 'FtCameraComponent')) kind = 'camera';
        flat.push({
          id: go.id, name: go.name, kind, folder: go.editorFolderPath || folder || 'Scene Root',
          depth, visible: Boolean(go.activeSelf), activeInHierarchy: Boolean(go.activeInHierarchy),
          locked: Boolean(go.editorLocked), isPrefab: Boolean(go.prefabLink?.prefabId),
          badge: go.prefabLink?.prefabId ? 'Prefab' : (go.tags?.[0]?.split('.').pop() || ''),
          tags: go.tags || [], raw: go, isGo: true,
        });
        for (const ch of (go.transform?.children || [])) if (ch?.gameObject) visit(ch.gameObject, depth + 1, go.editorFolderPath || folder);
      };
      for (const r of world.rootObjects) visit(r, 0, r.editorFolderPath || 'Scene Root');
      return flat;
    }
    return typeof getSceneSnapshot === 'function' ? normalizeSnapshotItems(getSceneSnapshot()) : [];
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
      const hit = collectItems().find((it) => String(it.id) === selectedId) || null;
      onSelect?.(hit ? (hit.raw || hit) : null);
    }
  }

  function refresh() {
    if (disposed || !treeEl || !d) return;
    const all = collectItems();
    const visibleItems = all.filter(matches);
    if (countEl) countEl.textContent = String(all.length);
    while (treeEl.firstChild) treeEl.removeChild(treeEl.firstChild);

    if (visibleItems.length === 0) {
      treeEl.appendChild(mk(d, 'div', 'ft-uh-empty', '当前无匹配场景节点'));
      return;
    }
    const groups = new Map();
    for (const item of visibleItems) {
      const f = item.folder || 'Scene Root';
      if (!groups.has(f)) groups.set(f, []);
      groups.get(f).push(item);
    }
    for (const [folder, items] of groups.entries()) {
      const fRow = mk(d, 'div', 'ft-uh-folder');
      const fIco = createFtIcon('folder', { doc: d, size: 13 });
      if (fIco) fRow.appendChild(fIco);
      fRow.appendChild(mk(d, 'span', '', folder));
      treeEl.appendChild(fRow);

      for (const item of items) {
        const row = mk(d, 'div', `ft-uh-row${String(item.id) === selectedId ? ' selected' : ''}${item.visible === false || item.activeInHierarchy === false ? ' inactive' : ''}`);
        row.dataset.ftHierId = String(item.id);
        row.dataset.ftHierLocked = item.locked ? '1' : '0';
        if (item.depth > 0) row.style.paddingLeft = `${6 + item.depth * 14}px`;

        const typeIco = createFtIcon(resolveEntityIconName(item.kind, { isPrefab: item.isPrefab }), { doc: d, size: 14 });
        const nameEl = mk(d, 'span', 'ft-uh-name', item.name);
        const badgeEl = item.badge ? mk(d, 'span', `ft-uh-badge${item.isPrefab ? ' pf' : ''}`, item.badge) : mk(d, 'span');

        const eyeBtn = mk(d, 'button', `ft-uh-ibtn${item.visible ? ' on' : ''}`);
        eyeBtn.type = 'button';
        eyeBtn.title = item.visible ? '隐藏对象' : '显示对象';
        eyeBtn.dataset.ftHierEye = String(item.id);
        const eIco = createFtIcon(item.visible ? 'eye' : 'eye-off', { doc: d, size: 13 });
        if (eIco) eyeBtn.appendChild(eIco);
        eyeBtn.addEventListener('click', (ev) => { ev.stopPropagation?.(); handleToggleVisible(item); });

        const lockBtn = mk(d, 'button', `ft-uh-ibtn${item.locked ? ' locked' : ''}`);
        lockBtn.type = 'button';
        lockBtn.title = item.locked ? '已锁定（点击解锁）' : '点击锁定防误删/误移';
        lockBtn.dataset.ftHierLock = String(item.id);
        const lIco = createFtIcon(item.locked ? 'lock' : 'unlock', { doc: d, size: 13 });
        if (lIco) lockBtn.appendChild(lIco);
        lockBtn.addEventListener('click', (ev) => { ev.stopPropagation?.(); handleToggleLocked(item); });

        if (typeIco) row.appendChild(typeIco);
        row.append(nameEl, badgeEl, eyeBtn, lockBtn);
        row.addEventListener('click', () => selectById(item.id));
        row.addEventListener('dblclick', () => { selectById(item.id); onFocus?.(item.raw || item); });
        row.addEventListener('contextmenu', (ev) => { ev.preventDefault?.(); ev.stopPropagation?.(); selectById(item.id); onNodeContextMenu?.(item.raw || item, ev); });
        treeEl.appendChild(row);
      }
    }
  }

  const onTreeContext = (ev) => { if (ev.target === treeEl) { ev.preventDefault?.(); onBlankContextMenu?.(ev); } };
  const onSearchInput = () => { searchQuery = searchInp?.value?.trim?.() || ''; refresh(); };

  if (d && container) {
    ensureUnifiedHierarchyStyles(d);
    root = mk(d, 'div', 'ft-uh-root');
    root.dataset.ftUnifiedHierarchy = '1';
    const hdr = mk(d, 'div', 'ft-uh-hdr');
    const hdrL = mk(d, 'span');
    hdrL.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
    const hIco = createFtIcon('sidebar', { doc: d, size: 14 });
    if (hIco) hdrL.appendChild(hIco);
    hdrL.appendChild(mk(d, 'span', '', 'Unified Hierarchy'));
    countEl = mk(d, 'span', 'ft-uh-badge', '0');
    hdr.append(hdrL, countEl);

    const sub = mk(d, 'div', 'ft-uh-sub');
    searchInp = mk(d, 'input', 'ft-uh-inp');
    searchInp.type = 'search';
    searchInp.placeholder = '搜索节点、目录或 Tag...';
    searchInp.addEventListener('input', onSearchInput);

    const chips = mk(d, 'div', 'ft-uh-chips');
    for (const c of CATEGORY_TABS) {
      const cb = mk(d, 'button', `ft-uh-chip${c.id === activeCategory ? ' active' : ''}`, c.label);
      cb.type = 'button';
      cb.dataset.ftHierCat = c.id;
      const onCat = () => {
        activeCategory = c.id;
        for (const [el, id] of chipBtns) el.classList.toggle('active', id === activeCategory);
        refresh();
      };
      cb.addEventListener('click', onCat);
      chipBtns.push([cb, c.id, onCat]);
      chips.appendChild(cb);
    }
    sub.append(searchInp, chips);

    treeEl = mk(d, 'div', 'ft-uh-tree');
    treeEl.addEventListener('contextmenu', onTreeContext);
    root.append(hdr, sub, treeEl);
    container.appendChild(root);
  }

  const unsubTx = bus?.onTransaction?.(() => refresh()) || (() => {});
  refresh();

  return {
    refresh,
    selectById,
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
      root?.remove?.();
      root = null; treeEl = null; countEl = null; searchInp = null;
    },
  };
}
