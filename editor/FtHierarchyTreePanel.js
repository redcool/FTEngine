// FtHierarchyTreePanel.js — L4 零硬编码 FtGameObject 场景大纲树面板（虚拟目录 + 父子树 + GameplayTag + 眼/锁双向绑定 editorLocked + 16px SVG，<=265L）。
// 严格零动态 HTML 拼接，与 AI Agent 共享 FtSceneTransactionBus，--release 0 B 物理剥离。

import { FT_TRANSACTION_OPS } from '../foundation/scene-graph/index.js';
import { injectFtEditorTheme } from './FtEditorTheme.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';

const STYLE_ID = 'ft-gom-hierarchy-style-v1';

function injectHierarchyStyles() {
  if (typeof document === 'undefined') return;
  injectFtEditorTheme(document);
  if (document.getElementById(STYLE_ID)) return;
  const st = document.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-hier-root{display:flex;flex-direction:column;height:100%;background:var(--ft-bg-1);color:var(--ft-text-1);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;border-right:1px solid var(--ft-border);}
.ft-hier-hdr{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;background:var(--ft-bg-2);border-bottom:1px solid var(--ft-border);font-weight:700;color:var(--ft-text-1);}
.ft-hier-bar{display:flex;flex-wrap:wrap;gap:5px;padding:7px 8px;border-bottom:1px solid var(--ft-border-subtle);}
.ft-hier-inp,.ft-hier-sel{flex:1 1 90px;min-width:0;padding:4px 6px;border-radius:5px;border:1px solid var(--ft-border);background:var(--ft-bg-0);color:var(--ft-text-1);font-size:11.5px;box-sizing:border-box;}
.ft-hier-btn{padding:4px 7px;border-radius:5px;border:1px solid var(--ft-border-focus);background:var(--ft-accent-bg);color:var(--ft-text-1);font-size:11px;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:4px;}
.ft-hier-btn:hover{filter:brightness(1.12);}.ft-hier-btn.danger{border-color:rgba(182,91,82,.55);background:rgba(182,91,82,.18);color:var(--ft-danger);}
.ft-hier-tree{flex:1;overflow-y:auto;padding:6px 6px 10px;}.ft-hier-folder{display:flex;align-items:center;gap:5px;font-size:10.5px;font-weight:700;color:var(--ft-text-2);padding:5px 6px 2px;}
.ft-hier-row{display:flex;align-items:center;gap:5px;padding:4px 6px;border-radius:5px;cursor:pointer;user-select:none;}.ft-hier-row:hover{background:var(--ft-bg-3);}
.ft-hier-row.selected{background:var(--ft-accent-bg);outline:1px solid var(--ft-border-focus);}.ft-hier-row.inactive{opacity:.48;}
.ft-hier-eye,.ft-hier-lock{border:none;background:transparent;color:var(--ft-text-2);cursor:pointer;padding:2px;display:inline-flex;align-items:center;border-radius:3px;}
.ft-hier-eye:hover,.ft-hier-lock:hover{background:var(--ft-bg-4);color:var(--ft-text-1);}.ft-hier-lock.locked{color:var(--ft-gold);}
.ft-hier-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;}
.ft-hier-badge{padding:1px 5px;border-radius:999px;font-size:10px;background:var(--ft-bg-2);border:1px solid var(--ft-border);color:var(--ft-text-2);white-space:nowrap;}
.ft-hier-badge.pf{background:var(--ft-gold-bg);border-color:rgba(196,155,92,.48);color:var(--ft-gold);}.ft-hier-empty{padding:12px 8px;color:var(--ft-text-2);font-size:11.5px;text-align:center;}`;
  document.head.appendChild(st);
}

function mkEl(tag, className = '', text = null) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== null && text !== undefined) el.textContent = String(text);
  return el;
}

/** 创建基于 FtSceneTransactionBus 的零硬编码场景大纲树面板（含眼/锁双向绑定 editorLocked）。 */
export function createFtHierarchyTreePanel({
  container = null,
  world,
  bus,
  prefabLibrary = null,
  onSelect = null,
  onSelectionChange = null,
  onFocus = null,
  onNodeContextMenu = null,
  onBlankContextMenu = null,
} = {}) {
  if (!world || !bus) throw new Error('createFtHierarchyTreePanel: 需要 world 与 bus');
  let selectedId = null, anchorId = null, searchQuery = '', tagFilter = '', disposed = false;
  let selectedIds = [], visibleOrder = [];
  let root = null, countBadge = null, treeEl = null, prefabSel = null;

  function matchesFilter(go) {
    if (tagFilter && !go.hasTag(tagFilter)) return false;
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    if (go.name.toLowerCase().includes(q) || go.id.toLowerCase().includes(q)) return true;
    if ((go.editorFolderPath || '').toLowerCase().includes(q)) return true;
    return go.tags.some((t) => t.toLowerCase().includes(q));
  }

  function hasMatchingDescendant(go) {
    if (matchesFilter(go)) return true;
    for (const ch of go.transform.children) {
      if (ch.gameObject && hasMatchingDescendant(ch.gameObject)) return true;
    }
    return false;
  }

  function selectObjects(ids, { silent = false } = {}) {
    const valid = [...new Set((Array.isArray(ids) ? ids : [ids]).filter((x) => x && world.findById(x)).map(String))];
    selectedIds = valid;
    selectedId = valid[0] || null;
    if (selectedId) anchorId = selectedId;
    refresh();
    if (!silent) {
      const gos = valid.map((x) => world.findById(x)).filter(Boolean);
      onSelect?.(gos[0] || null, gos);
      onSelectionChange?.(gos);
    }
  }
  function selectObject(id, opts) { selectObjects(id ? [id] : [], opts); }
  function handleRowClick(goId, ev) {
    if (ev?.shiftKey && anchorId && visibleOrder.includes(anchorId) && visibleOrder.includes(goId)) {
      const a = visibleOrder.indexOf(anchorId), b = visibleOrder.indexOf(goId);
      selectObjects(visibleOrder.slice(Math.min(a, b), Math.max(a, b) + 1));
    } else if (ev?.ctrlKey || ev?.metaKey) {
      const next = selectedIds.includes(goId) ? selectedIds.filter((x) => x !== goId) : [...selectedIds, goId];
      selectObjects(next);
    } else selectObject(goId);
  }

  function refreshPrefabOptions() {
    if (!prefabSel) return;
    const prev = prefabSel.value;
    prefabSel.replaceChildren();
    const list = prefabLibrary?.listPrefabs?.() || [];
    prefabSel.appendChild(Object.assign(mkEl('option', '', list.length ? '-- Prefab 实例化 --' : '-- 无 Prefab --'), { value: '' }));
    for (const pf of list) {
      const opt = Object.assign(mkEl('option', '', pf.label || pf.prefabId), { value: pf.prefabId });
      if (pf.prefabId === prev) opt.selected = true;
      prefabSel.appendChild(opt);
    }
  }

  function appendNodeRow(go, depth) {
    visibleOrder.push(go.id);
    const row = mkEl('div', `ft-hier-row${selectedIds.includes(go.id) ? ' selected' : ''}${go.activeInHierarchy ? '' : ' inactive'}`);
    row.dataset.goId = go.id;
    row.dataset.goLocked = go.editorLocked ? '1' : '0';
    row.style.paddingLeft = `${6 + depth * 14}px`;

    const eyeBtn = mkEl('button', 'ft-hier-eye');
    eyeBtn.type = 'button';
    eyeBtn.title = go.activeSelf ? '隐藏对象' : '显示对象';
    const eIco = createFtIcon(go.activeSelf ? 'eye' : 'eye-off', { size: 13 });
    if (eIco) eyeBtn.appendChild(eIco);
    eyeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation?.();
      bus.execute({ op: FT_TRANSACTION_OPS.SET_ACTIVE, id: go.id, activeSelf: !go.activeSelf }, { source: 'human' });
    });

    const lockBtn = mkEl('button', `ft-hier-lock${go.editorLocked ? ' locked' : ''}`);
    lockBtn.type = 'button';
    lockBtn.dataset.ftHierLock = go.id;
    lockBtn.title = go.editorLocked ? '已锁定（点击解锁）' : '锁定对象 (防误删/误移)';
    const lIco = createFtIcon(go.editorLocked ? 'lock' : 'unlock', { size: 13 });
    if (lIco) lockBtn.appendChild(lIco);
    lockBtn.addEventListener('click', (ev) => {
      ev.stopPropagation?.();
      bus.execute({ op: FT_TRANSACTION_OPS.SET_EDITOR_LOCKED, id: go.id, editorLocked: !go.editorLocked }, { source: 'human' });
    });

    const prefix = go.transform.children.length > 0 ? '▾ ' : '• ';
    const nameEl = mkEl('span', 'ft-hier-name', `${prefix}${go.name}`);
    row.append(eyeBtn, nameEl);
    if (go.prefabLink?.prefabId) {
      const ovCount = Object.keys(go.prefabLink.overrides || {}).length;
      row.appendChild(mkEl('span', 'ft-hier-badge pf', ovCount > 0 ? `PF·${ovCount}` : 'PF'));
    }
    if (go.tags.length > 0) row.appendChild(mkEl('span', 'ft-hier-badge', go.tags[0].split('.').pop()));
    row.appendChild(lockBtn);

    row.addEventListener('click', (ev) => handleRowClick(go.id, ev));
    row.addEventListener('dblclick', () => { selectObject(go.id); onFocus?.(go); });
    row.addEventListener('contextmenu', (ev) => {
      ev.preventDefault?.(); ev.stopPropagation?.();
      selectObject(go.id); onNodeContextMenu?.(go, ev);
    });
    treeEl.appendChild(row);
    for (const ch of go.transform.children) if (ch.gameObject && hasMatchingDescendant(ch.gameObject)) appendNodeRow(ch.gameObject, depth + 1);
  }

  function refresh() {
    if (disposed || !treeEl) return;
    selectedIds = selectedIds.filter((id) => Boolean(world.findById(id)));
    if (selectedId && !world.findById(selectedId)) { selectedId = selectedIds[0] || null; onSelect?.(selectedId ? world.findById(selectedId) : null, selectedIds.map((x) => world.findById(x)).filter(Boolean)); }
    visibleOrder = [];
    if (countBadge) countBadge.textContent = selectedIds.length > 1 ? `多选 ${selectedIds.length}/${world.objectCount}` : `${world.objectCount} 物体`;
    refreshPrefabOptions();
    treeEl.replaceChildren();
    const roots = world.rootObjects.filter((go) => !go.isDestroyed && hasMatchingDescendant(go));
    if (roots.length === 0) {
      treeEl.appendChild(mkEl('div', 'ft-hier-empty', '当前无匹配对象（可点击上方新建或由 AI Agent 事务创建）'));
      return;
    }
    const groups = new Map();
    for (const go of roots) {
      const folder = go.editorFolderPath || 'Scene Root';
      if (!groups.has(folder)) groups.set(folder, []);
      groups.get(folder).push(go);
    }
    for (const [folder, items] of groups.entries()) {
      const fEl = mkEl('div', 'ft-hier-folder');
      const fIco = createFtIcon('folder', { size: 12 });
      if (fIco) fEl.appendChild(fIco);
      fEl.appendChild(mkEl('span', '', folder));
      treeEl.appendChild(fEl);
      for (const go of items) appendNodeRow(go, 0);
    }
  }

  if (container && typeof document !== 'undefined') {
    injectHierarchyStyles();
    root = mkEl('div', 'ft-hier-root');
    const hdr = mkEl('div', 'ft-hier-hdr');
    const hdrTitle = mkEl('span');
    hdrTitle.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
    const hIco = createFtIcon('sidebar', { size: 14 });
    if (hIco) hdrTitle.appendChild(hIco);
    hdrTitle.appendChild(mkEl('span', '', 'Hierarchy 场景大纲'));
    countBadge = mkEl('span', 'ft-hier-badge', '0 物体');
    hdr.append(hdrTitle, countBadge);

    const searchBar = mkEl('div', 'ft-hier-bar');
    const searchInp = Object.assign(mkEl('input', 'ft-hier-inp'), { type: 'text', placeholder: '搜索名称 / ID / 目录...' });
    searchInp.addEventListener('input', () => { searchQuery = searchInp.value.trim(); refresh(); });
    const tagInp = Object.assign(mkEl('input', 'ft-hier-inp'), { type: 'text', placeholder: 'Tag 过滤 (如 Unit.Defense)' });
    tagInp.addEventListener('input', () => { tagFilter = tagInp.value.trim(); refresh(); });
    searchBar.append(searchInp, tagInp);

    const actBar = mkEl('div', 'ft-hier-bar');
    const btnSpawn = mkEl('button', 'ft-hier-btn', '+ 新建对象');
    btnSpawn.type = 'button';
    btnSpawn.addEventListener('click', () => {
      const idx = world.objectCount + 1;
      const res = bus.execute({
        op: FT_TRANSACTION_OPS.SPAWN, name: `Entity_${idx}`, parentId: selectedId || null,
        editorFolderPath: selectedId ? '' : 'Scene Root',
        transform: { position: [(idx % 5 - 2) * 2.5, 0.75, 0] },
        components: [{ type: 'FtMeshRenderer', props: { color: '#5A8FA3', roughness: 0.45 } }],
      }, { source: 'human' });
      if (res.ok) selectObject(res.result.id);
    });

    prefabSel = mkEl('select', 'ft-hier-sel');
    prefabSel.addEventListener('change', () => {
      if (!prefabSel.value) return;
      const idx = world.objectCount + 1;
      const res = bus.execute({
        op: FT_TRANSACTION_OPS.INSTANTIATE_PREFAB, prefabId: prefabSel.value, name: `${prefabSel.value}_${idx}`,
        transform: { position: [(idx % 4 - 1.5) * 3.2, 0, -2.5] },
      }, { source: 'human' });
      prefabSel.value = '';
      if (res.ok) selectObject(res.result.rootId);
    });

    const btnDel = mkEl('button', 'ft-hier-btn danger');
    btnDel.type = 'button';
    const dIco = createFtIcon('trash', { size: 12 });
    if (dIco) btnDel.appendChild(dIco);
    btnDel.appendChild(mkEl('span', '', '删除'));
    btnDel.addEventListener('click', () => {
      if (!selectedId) return;
      bus.execute({ op: FT_TRANSACTION_OPS.DESTROY, id: selectedId }, { source: 'human' });
    });

    actBar.append(btnSpawn, prefabSel, btnDel);
    treeEl = mkEl('div', 'ft-hier-tree');
    treeEl.addEventListener('contextmenu', (ev) => { if (ev.target === treeEl) { ev.preventDefault?.(); onBlankContextMenu?.(ev); } });
    root.append(hdr, searchBar, actBar, treeEl);
    container.appendChild(root);
  }

  const unsubTx = bus.onTransaction(() => refresh());
  refresh();

  return {
    refresh, selectObject, selectObjects, getSelectedId: () => selectedId, getSelectedIds: () => [...selectedIds],
    setSearchQuery(q) { searchQuery = String(q || '').trim(); refresh(); },
    setTagFilter(t) { tagFilter = String(t || '').trim(); refresh(); },
    dispose() {
      if (disposed) return;
      disposed = true; unsubTx?.(); root?.remove?.();
      root = null; treeEl = null; countBadge = null; prefabSel = null;
    },
  };
}
