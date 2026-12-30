// FtHierarchyTreePanel.js — L4 零硬编码 FtGameObject 场景大纲树面板（虚拟目录 + 父子树 + GameplayTag 过滤 + 事务总线实时同步，<=270L）。
// 严格零动态 innerHTML：全部文本经 textContent 安全写入，与 AI Agent 共享 FtSceneTransactionBus，--release 0 B 物理剥离。

import { FT_TRANSACTION_OPS } from '../foundation/scene-graph/index.js';
import { injectFtEditorTheme } from './FtEditorTheme.js';

const STYLE_ID = 'ft-gom-hierarchy-style-v1';

function injectHierarchyStyles() {
  if (typeof document === 'undefined') return;
  injectFtEditorTheme(document);
  if (document.getElementById(STYLE_ID)) return;
  const st = document.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
    .ft-hier-root{display:flex;flex-direction:column;height:100%;background:rgba(10,16,28,.94);color:#e2e8f0;
      font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;border-right:1px solid rgba(56,189,248,.28);}
    .ft-hier-hdr{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;
      background:rgba(15,23,42,.96);border-bottom:1px solid rgba(56,189,248,.22);font-weight:700;color:#38bdf8;}
    .ft-hier-bar{display:flex;flex-wrap:wrap;gap:5px;padding:7px 8px;border-bottom:1px solid rgba(148,163,184,.16);}
    .ft-hier-inp,.ft-hier-sel{flex:1 1 90px;min-width:0;padding:4px 6px;border-radius:5px;border:1px solid rgba(148,163,184,.3);
      background:#0f172a;color:#f8fafc;font-size:11.5px;box-sizing:border-box;}
    .ft-hier-btn{padding:4px 7px;border-radius:5px;border:1px solid rgba(56,189,248,.45);background:rgba(14,165,233,.18);
      color:#e0f2fe;font-size:11px;cursor:pointer;white-space:nowrap;}
    .ft-hier-btn:hover{background:rgba(14,165,233,.34);}
    .ft-hier-btn.danger{border-color:rgba(248,113,113,.45);background:rgba(239,68,68,.16);color:#fecaca;}
    .ft-hier-tree{flex:1;overflow-y:auto;padding:6px 6px 10px;}
    .ft-hier-folder{font-size:10.5px;font-weight:700;color:#93c5fd;padding:5px 6px 2px;letter-spacing:.3px;opacity:.92;}
    .ft-hier-row{display:flex;align-items:center;gap:5px;padding:4px 6px;border-radius:5px;cursor:pointer;user-select:none;}
    .ft-hier-row:hover{background:rgba(56,189,248,.12);}
    .ft-hier-row.selected{background:rgba(14,165,233,.28);outline:1px solid rgba(56,189,248,.65);}
    .ft-hier-row.inactive{opacity:.48;}
    .ft-hier-eye{border:none;background:transparent;color:#cbd5e1;cursor:pointer;font-size:11px;padding:0 2px;}
    .ft-hier-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;}
    .ft-hier-badge{padding:1px 5px;border-radius:999px;font-size:10px;background:rgba(56,189,248,.16);
      border:1px solid rgba(56,189,248,.35);color:#7dd3fc;white-space:nowrap;}
    .ft-hier-badge.pf{background:rgba(99,102,241,.2);border-color:rgba(129,140,248,.45);color:#c7d2fe;}
    .ft-hier-empty{padding:12px 8px;color:#94a3b8;font-size:11.5px;text-align:center;}
  `;
  document.head.appendChild(st);
}

function mkEl(tag, className = '', text = null) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== null && text !== undefined) el.textContent = String(text);
  return el;
}

/** 创建基于 FtSceneTransactionBus 的零硬编码场景大纲树面板。 */
export function createFtHierarchyTreePanel({
  container = null,
  world,
  bus,
  prefabLibrary = null,
  onSelect = null,
  onFocus = null,
  onNodeContextMenu = null,
  onBlankContextMenu = null,
} = {}) {
  if (!world || !bus) throw new Error('createFtHierarchyTreePanel: 需要 world 与 bus');
  let selectedId = null;
  let searchQuery = '';
  let tagFilter = '';
  let disposed = false;

  let root = null;
  let countBadge = null;
  let treeEl = null;
  let prefabSel = null;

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

  function selectObject(id, { silent = false } = {}) {
    const nextId = id && world.findById(id) ? String(id) : null;
    selectedId = nextId;
    refresh();
    if (!silent) onSelect?.(selectedId ? world.findById(selectedId) : null);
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
    const row = mkEl('div', `ft-hier-row${go.id === selectedId ? ' selected' : ''}${go.activeInHierarchy ? '' : ' inactive'}`);
    row.dataset.goId = go.id;
    row.style.paddingLeft = `${6 + depth * 14}px`;

    const eyeBtn = mkEl('button', 'ft-hier-eye', go.activeSelf ? '👁' : '🚫');
    eyeBtn.title = go.activeSelf ? '隐藏对象' : '显示对象';
    eyeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation?.();
      bus.execute({ op: FT_TRANSACTION_OPS.SET_ACTIVE, id: go.id, activeSelf: !go.activeSelf }, { source: 'human' });
    });

    const prefix = go.transform.children.length > 0 ? '▾ ' : '• ';
    const nameEl = mkEl('span', 'ft-hier-name', `${prefix}${go.name}`);
    row.append(eyeBtn, nameEl);

    if (go.prefabLink?.prefabId) {
      const ovCount = Object.keys(go.prefabLink.overrides || {}).length;
      row.appendChild(mkEl('span', 'ft-hier-badge pf', ovCount > 0 ? `PF·${ovCount}` : 'PF'));
    }
    if (go.tags.length > 0) {
      row.appendChild(mkEl('span', 'ft-hier-badge', go.tags[0].split('.').pop()));
    }

    row.addEventListener('click', () => selectObject(go.id));
    row.addEventListener('dblclick', () => { selectObject(go.id); onFocus?.(go); });
    row.addEventListener('contextmenu', (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      selectObject(go.id);
      onNodeContextMenu?.(go, ev);
    });
    treeEl.appendChild(row);

    for (const ch of go.transform.children) {
      if (ch.gameObject && hasMatchingDescendant(ch.gameObject)) {
        appendNodeRow(ch.gameObject, depth + 1);
      }
    }
  }

  function refresh() {
    if (disposed || !treeEl) return;
    if (selectedId && !world.findById(selectedId)) {
      selectedId = null;
      onSelect?.(null);
    }
    if (countBadge) countBadge.textContent = `${world.objectCount} 物体`;
    refreshPrefabOptions();
    treeEl.replaceChildren();

    const roots = world.rootObjects.filter((go) => !go.isDestroyed && hasMatchingDescendant(go));
    if (roots.length === 0) {
      treeEl.appendChild(mkEl('div', 'ft-hier-empty', '当前无匹配对象（可点击上方新建或由 AI Agent 事务创建）'));
      return;
    }

    // 按 editorFolderPath 虚拟目录分组，零运行时矩阵开销
    const groups = new Map();
    for (const go of roots) {
      const folder = go.editorFolderPath || 'Scene Root';
      if (!groups.has(folder)) groups.set(folder, []);
      groups.get(folder).push(go);
    }
    for (const [folder, items] of groups.entries()) {
      treeEl.appendChild(mkEl('div', 'ft-hier-folder', `📁 ${folder}`));
      for (const go of items) appendNodeRow(go, 0);
    }
  }

  if (container && typeof document !== 'undefined') {
    injectHierarchyStyles();
    root = mkEl('div', 'ft-hier-root');
    const hdr = mkEl('div', 'ft-hier-hdr');
    countBadge = mkEl('span', 'ft-hier-badge', '0 物体');
    hdr.append(mkEl('span', '', '🌳 Hierarchy 场景大纲'), countBadge);

    const searchBar = mkEl('div', 'ft-hier-bar');
    const searchInp = Object.assign(mkEl('input', 'ft-hier-inp'), { type: 'text', placeholder: '搜索名称 / ID / 目录...' });
    searchInp.addEventListener('input', () => { searchQuery = searchInp.value.trim(); refresh(); });
    const tagInp = Object.assign(mkEl('input', 'ft-hier-inp'), { type: 'text', placeholder: 'Tag 过滤 (如 Unit.Defense)' });
    tagInp.addEventListener('input', () => { tagFilter = tagInp.value.trim(); refresh(); });
    searchBar.append(searchInp, tagInp);

    const actBar = mkEl('div', 'ft-hier-bar');
    const btnSpawn = mkEl('button', 'ft-hier-btn', '+ 新建对象');
    btnSpawn.addEventListener('click', () => {
      const idx = world.objectCount + 1;
      const res = bus.execute({
        op: FT_TRANSACTION_OPS.SPAWN,
        name: `Entity_${idx}`,
        parentId: selectedId || null,
        editorFolderPath: selectedId ? '' : 'Scene Root',
        transform: { position: [(idx % 5 - 2) * 2.5, 0.75, 0] },
        components: [{ type: 'FtMeshRenderer', props: { color: '#38bdf8', roughness: 0.45 } }],
      }, { source: 'human' });
      if (res.ok) selectObject(res.result.id);
    });

    prefabSel = mkEl('select', 'ft-hier-sel');
    prefabSel.addEventListener('change', () => {
      if (!prefabSel.value) return;
      const idx = world.objectCount + 1;
      const res = bus.execute({
        op: FT_TRANSACTION_OPS.INSTANTIATE_PREFAB,
        prefabId: prefabSel.value,
        name: `${prefabSel.value}_${idx}`,
        transform: { position: [(idx % 4 - 1.5) * 3.2, 0, -2.5] },
      }, { source: 'human' });
      prefabSel.value = '';
      if (res.ok) selectObject(res.result.rootId);
    });

    const btnDel = mkEl('button', 'ft-hier-btn danger', '🗑 删除');
    btnDel.addEventListener('click', () => {
      if (!selectedId) return;
      bus.execute({ op: FT_TRANSACTION_OPS.DESTROY, id: selectedId }, { source: 'human' });
    });

    actBar.append(btnSpawn, prefabSel, btnDel);
    treeEl = mkEl('div', 'ft-hier-tree');
    treeEl.addEventListener('contextmenu', (ev) => {
      if (ev.target === treeEl) { ev.preventDefault?.(); onBlankContextMenu?.(ev); }
    });
    root.append(hdr, searchBar, actBar, treeEl);
    container.appendChild(root);
  }

  const unsubTx = bus.onTransaction(() => refresh());
  refresh();

  return {
    refresh,
    selectObject,
    getSelectedId: () => selectedId,
    setSearchQuery(q) { searchQuery = String(q || '').trim(); refresh(); },
    setTagFilter(t) { tagFilter = String(t || '').trim(); refresh(); },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubTx?.();
      root?.remove?.();
      root = null; treeEl = null; countBadge = null; prefabSel = null;
    },
  };
}
