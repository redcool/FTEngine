// SceneGraphOutlinerPanel.js — Unity 风格独立左侧可交互 SceneGraph Outliner 面板（FTEngine v0.6.0.0 · 决策 #84 B1 · <= 340L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 支持 Three.js Scene / FT SceneGraphWorld 节点树展开折叠、关键字搜索、眼睛显隐开关、点击选中 + F 键相机聚焦、节点类型徽标及 3D 点选双向定位高亮。

function getNodeId(node, fallbackIdx = 0) { return String(node?.uuid || node?.id || `node_${fallbackIdx}`); }

export function classifySceneNodeBadge(node) {
  if (!node || typeof node !== 'object') return { tag: 'OBJ', color: '#94a3b8' };
  if (node.isSkinnedMesh) return { tag: 'SKN', color: '#f472b6' };
  if (node.isInstancedMesh) return { tag: 'INS', color: '#c084fc' };
  if (node.isMesh) return { tag: 'MSH', color: '#38bdf8' };
  if (node.isLight) return { tag: 'LGT', color: '#fbbf24' };
  if (node.isCamera) return { tag: 'CAM', color: '#34d399' };
  if (node.userData?.physicsColliderId) return { tag: 'COL', color: '#22d3ee' };
  if (node.transform && node.components) return { tag: 'GO', color: '#60a5fa' };
  return { tag: 'GRP', color: '#94a3b8' };
}

function getNodeChildren(node) {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node.children)) return node.children;
  if (Array.isArray(node.transform?.children)) return node.transform.children.map((t) => t.gameObject).filter(Boolean);
  return [];
}

function isNodeVisible(node) {
  if (!node) return false;
  return 'visible' in node ? node.visible !== false : node.active !== false;
}

function setNodeVisible(node, next) {
  if (!node) return;
  if ('visible' in node) node.visible = Boolean(next);
  else if ('active' in node) node.active = Boolean(next);
}

/**
 * 纯函数构建过滤后的树形展示模型（零 DOM，供单测与 DOM 面板共用单一真源）。
 */
export function buildOutlinerTreeModel(roots = [], { filterText = '', expandedIds = new Set(), selectedObject = null } = {}) {
  const query = String(filterText || '').trim().toLowerCase();
  const flatRows = [];
  let seq = 0;

  function visit(node, depth) {
    if (!node || typeof node !== 'object' || node.isDestroyed || node.userData?.ftEditorHelper === true) return false;
    seq += 1;
    const id = getNodeId(node, seq);
    const badge = classifySceneNodeBadge(node);
    const label = String(node.name || node.id || `${badge.tag}_${seq}`);
    const rawChildren = getNodeChildren(node).filter((c) => c && !c.isDestroyed && c.userData?.ftEditorHelper !== true);
    const selfMatch = !query || label.toLowerCase().includes(query) || badge.tag.toLowerCase().includes(query);

    const startIdx = flatRows.length;
    const isExpanded = Boolean(query) || expandedIds.has(id);
    flatRows.push({
      id, node, depth, label, badge,
      hasChildren: rawChildren.length > 0, expanded: isExpanded,
      visible: isNodeVisible(node), selected: node === selectedObject,
    });

    let anyChildMatched = false;
    if (rawChildren.length > 0 && (isExpanded || query)) {
      for (let i = 0; i < rawChildren.length; i += 1) {
        if (visit(rawChildren[i], depth + 1)) anyChildMatched = true;
      }
    }
    if (!selfMatch && !anyChildMatched) { flatRows.length = startIdx; return false; }
    return true;
  }

  for (let i = 0; i < roots.length; i += 1) visit(roots[i], 0);
  return flatRows;
}

/**
 * 创建 Unity 风格独立左侧 SceneGraph Outliner 面板。
 */
export function createSceneGraphOutlinerPanel({
  documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  threeScene = null,
  sceneGraphWorld = null,
  initialVisible = true,
  onSelectObject = null,
  onFocusObject = null,
  onVisibilityChanged = null,
  onClose = null,
} = {}) {
  const expandedIds = new Set();
  let visible = Boolean(initialVisible);
  let filterText = '';
  let selectedObject = null;
  let rootEl = null;
  let headerEl = null;
  let listEl = null;
  let searchInput = null;
  let countBadgeEl = null;
  let mounted = false;
  let disposed = false;

  const resolveRoots = () => (Array.isArray(threeScene?.children) ? threeScene.children : (Array.isArray(sceneGraphWorld?.rootObjects) ? sceneGraphWorld.rootObjects : []));

  function expandAncestorsOf(target) {
    let cur = target?.parent || target?.transform?.parent?.gameObject || null;
    for (let guard = 0; cur && guard < 32; guard += 1) {
      expandedIds.add(getNodeId(cur));
      cur = cur.parent || cur.transform?.parent?.gameObject || null;
    }
  }

  function renderRow(r) {
    const rowEl = documentObj.createElement('div');
    rowEl.setAttribute('data-ft-outliner-node', r.label);
    rowEl.setAttribute('data-ft-outliner-selected', r.selected ? '1' : '0');
    Object.assign(rowEl.style, {
      display: 'flex', alignItems: 'center', gap: '4px', padding: '3px 6px', paddingLeft: `${6 + r.depth * 14}px`,
      borderRadius: '4px', cursor: 'pointer', fontSize: '11px', userSelect: 'none',
      background: r.selected ? 'rgba(245, 158, 11, 0.24)' : 'transparent',
      border: r.selected ? '1px solid rgba(245, 158, 11, 0.72)' : '1px solid transparent',
      color: r.visible ? (r.selected ? '#fef3c7' : '#e2e8f0') : '#64748b',
    });

    const caret = documentObj.createElement('span');
    caret.textContent = r.hasChildren ? (r.expanded ? '▾' : '▸') : '·';
    Object.assign(caret.style, { width: '12px', textAlign: 'center', color: '#94a3b8', flexShrink: '0' });
    if (r.hasChildren) {
      caret.addEventListener('click', (ev) => {
        ev?.stopPropagation?.();
        if (expandedIds.has(r.id)) expandedIds.delete(r.id);
        else expandedIds.add(r.id);
        refresh();
      });
    }

    const badge = documentObj.createElement('span');
    badge.textContent = r.badge.tag;
    Object.assign(badge.style, {
      fontSize: '9px', fontWeight: '700', padding: '0 4px', borderRadius: '3px', flexShrink: '0',
      background: 'rgba(15, 23, 42, 0.9)', border: `1px solid ${r.badge.color}`, color: r.badge.color,
    });

    const nameEl = documentObj.createElement('span');
    nameEl.textContent = r.label;
    Object.assign(nameEl.style, {
      flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      textDecoration: r.visible ? 'none' : 'line-through',
    });

    const eyeBtn = documentObj.createElement('button');
    eyeBtn.type = 'button'; eyeBtn.textContent = r.visible ? '◉' : '◌';
    eyeBtn.title = r.visible ? '点击隐藏该场景节点' : '点击显示该场景节点';
    eyeBtn.setAttribute('data-ft-outliner-eye', r.label);
    Object.assign(eyeBtn.style, {
      border: 'none', background: 'transparent', cursor: 'pointer', padding: '0 3px', fontSize: '11px', flexShrink: '0',
      color: r.visible ? '#34d399' : '#475569',
    });
    eyeBtn.addEventListener('click', (ev) => {
      ev?.stopPropagation?.();
      const nextVis = !isNodeVisible(r.node);
      setNodeVisible(r.node, nextVis);
      if (typeof onVisibilityChanged === 'function') onVisibilityChanged(r.node, nextVis);
      refresh();
    });

    rowEl.addEventListener('click', () => { selectedObject = r.node; if (onSelectObject) onSelectObject(r.node); refresh(); });
    rowEl.addEventListener('dblclick', () => { selectedObject = r.node; if (onFocusObject) onFocusObject(r.node); });
    rowEl.appendChild(caret); rowEl.appendChild(badge); rowEl.appendChild(nameEl); rowEl.appendChild(eyeBtn);
    return rowEl;
  }

  function refresh() {
    const rows = buildOutlinerTreeModel(resolveRoots(), { filterText, expandedIds, selectedObject });
    if (countBadgeEl) countBadgeEl.textContent = `${rows.length}`;
    if (!listEl || !documentObj) return rows;
    listEl.textContent = '';

    if (rows.length === 0) {
      const empty = documentObj.createElement('div');
      empty.textContent = filterText ? '（无匹配节点）' : '（当前场景无节点）';
      Object.assign(empty.style, { color: '#64748b', padding: '8px 6px', fontSize: '11px' });
      listEl.appendChild(empty);
      return rows;
    }

    let selectedRowEl = null;
    for (let i = 0; i < rows.length; i += 1) {
      const rowEl = renderRow(rows[i]);
      listEl.appendChild(rowEl);
      if (rows[i].selected) selectedRowEl = rowEl;
    }
    if (selectedRowEl && typeof selectedRowEl.scrollIntoView === 'function') selectedRowEl.scrollIntoView({ block: 'nearest' });
    return rows;
  }

  function setSelectedObject(obj) {
    selectedObject = obj || null;
    if (selectedObject) expandAncestorsOf(selectedObject);
    refresh();
    return selectedObject;
  }

  function setFilter(text) {
    filterText = String(text || '');
    if (searchInput && searchInput.value !== filterText) searchInput.value = filterText;
    return refresh();
  }

  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    if (rootEl) rootEl.style.display = visible ? 'flex' : 'none';
    if (visible) refresh();
    return visible;
  }

  function onKeyDown(ev) {
    if (!ev || !visible || !selectedObject) return;
    const tag = String(ev.target?.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (ev.key === 'f' || ev.key === 'F') { ev.preventDefault?.(); if (onFocusObject) onFocusObject(selectedObject); }
  }

  function mount(container = null) {
    if (mounted || disposed || !documentObj) return false;
    const host = container || documentObj.body;
    if (!host) return false;
    const roots = resolveRoots();
    for (let i = 0; i < roots.length; i += 1) {
      if (roots[i] && roots[i].userData?.ftEditorHelper !== true) expandedIds.add(getNodeId(roots[i], i + 1));
    }

    rootEl = documentObj.createElement('aside');
    rootEl.setAttribute('data-ft-editor-outliner', '1');
    Object.assign(rootEl.style, {
      position: 'fixed', top: '50px', left: '10px', zIndex: '9990', width: '266px', maxHeight: 'calc(100vh - 64px)',
      display: visible ? 'flex' : 'none', flexDirection: 'column', borderRadius: '8px',
      background: 'rgba(11, 17, 29, 0.94)', border: '1px solid rgba(56, 189, 248, 0.45)', color: '#e2e8f0',
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', boxShadow: '0 10px 28px rgba(0, 0, 0, 0.54)', overflow: 'hidden',
    });

    const header = documentObj.createElement('div');
    headerEl = header;
    header.title = '按住标题栏拖拽移动 SceneGraph Outliner（点击置顶）';
    Object.assign(header.style, {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', padding: '6px 9px',
      background: 'rgba(15, 23, 42, 0.96)', borderBottom: '1px solid rgba(148,163,184,0.22)',
      fontSize: '11.2px', fontWeight: '700', color: '#38bdf8',
    });
    const titleWrap = documentObj.createElement('span');
    titleWrap.textContent = 'SceneGraph Outliner ';
    countBadgeEl = documentObj.createElement('span');
    Object.assign(countBadgeEl.style, { padding: '1px 5px', borderRadius: '999px', background: 'rgba(56,189,248,0.18)', color: '#7dd3fc', fontSize: '10px' });
    titleWrap.appendChild(countBadgeEl);

    const actions = documentObj.createElement('div');
    Object.assign(actions.style, { display: 'flex', gap: '4px' });
    const mkHdrBtn = (txt, tip, fn) => {
      const b = documentObj.createElement('button');
      b.type = 'button'; b.textContent = txt; b.title = tip;
      Object.assign(b.style, { border: '1px solid rgba(148,163,184,0.28)', background: 'rgba(30,41,59,0.85)', color: '#cbd5e1', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', padding: '1px 5px' });
      b.addEventListener('click', fn);
      return b;
    };
    actions.appendChild(mkHdrBtn('F 聚焦', '将编辑器相机聚焦至当前选中物体（快捷键 F）', () => { if (selectedObject && onFocusObject) onFocusObject(selectedObject); }));
    actions.appendChild(mkHdrBtn('↻', '刷新场景树节点列表', () => refresh()));
    actions.appendChild(mkHdrBtn('✕', '隐藏 SceneGraph Outliner 面板', () => { setVisible(false); if (onClose) onClose(); }));
    header.appendChild(titleWrap); header.appendChild(actions);
    rootEl.appendChild(header);

    const searchWrap = documentObj.createElement('div');
    Object.assign(searchWrap.style, { padding: '6px 8px', borderBottom: '1px solid rgba(148,163,184,0.18)' });
    searchInput = documentObj.createElement('input');
    searchInput.type = 'search'; searchInput.placeholder = '搜索节点名称 / 类型 (MSH/LGT)...';
    searchInput.title = '输入关键字按名称或类型徽标实时过滤场景树';
    searchInput.setAttribute('data-ft-outliner-search', '1');
    Object.assign(searchInput.style, {
      width: '100%', boxSizing: 'border-box', padding: '4px 7px', borderRadius: '5px',
      border: '1px solid rgba(148,163,184,0.3)', background: 'rgba(15,23,42,0.9)', color: '#f8fafc', fontSize: '10.8px', fontFamily: 'inherit',
    });
    searchInput.addEventListener('input', () => { filterText = searchInput.value; refresh(); });
    searchWrap.appendChild(searchInput);
    rootEl.appendChild(searchWrap);

    listEl = documentObj.createElement('div');
    Object.assign(listEl.style, { flex: '1', overflowY: 'auto', padding: '5px 6px', display: 'flex', flexDirection: 'column', gap: '2px' });
    rootEl.appendChild(listEl);

    host.appendChild(rootEl);
    if (windowObj && typeof windowObj.addEventListener === 'function') windowObj.addEventListener('keydown', onKeyDown);
    mounted = true;
    refresh();
    return true;
  }

  function unmount() {
    if (!mounted) return;
    if (windowObj && typeof windowObj.removeEventListener === 'function') windowObj.removeEventListener('keydown', onKeyDown);
    if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
    rootEl = null; headerEl = null; listEl = null; searchInput = null; countBadgeEl = null;
    mounted = false;
  }

  function dispose() { if (disposed) return; unmount(); expandedIds.clear(); selectedObject = null; disposed = true; }

  return {
    get mounted() { return mounted; },
    get visible() { return visible; },
    get selectedObject() { return selectedObject; },
    get rootEl() { return rootEl; },
    get headerEl() { return headerEl; },
    get expandedIds() { return expandedIds; },
    setVisible, setSelectedObject, setFilter, refresh, mount, unmount, dispose,
  };
}
