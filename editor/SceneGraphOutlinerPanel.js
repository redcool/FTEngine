// SceneGraphOutlinerPanel.js — Unity 风格独立左侧 SceneGraph Outliner（9大分类 + 3D点选居中滚屏定位，FTEngine v0.6.6.0 · 决策 #100 · <= 360L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 消费 OutlinerCategoryClassifier 纯核，支持 9 大标准可折叠分类 / 原生树视图切换、InstancedElementPickProxy 高亮定位与 RAF 居中滚屏。

import {
  OUTLINER_CATEGORIES, getOutlinerNodeId, classifySceneNodeBadge, isOutlinerNodeVisible,
  setOutlinerNodeVisible, classifyOutlinerCategory, resolveOutlinerSelectionChain,
  buildOutlinerTreeModel, buildCategorizedOutlinerModel,
} from './OutlinerCategoryClassifier.js';

export { OUTLINER_CATEGORIES, classifySceneNodeBadge, classifyOutlinerCategory, resolveOutlinerSelectionChain, buildOutlinerTreeModel, buildCategorizedOutlinerModel };

export function createSceneGraphOutlinerPanel({
  documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  threeScene = null,
  sceneGraphWorld = null,
  initialVisible = true,
  initialViewMode = 'category',
  onSelectObject = null,
  onFocusObject = null,
  onVisibilityChanged = null,
  onToggleNodeVisibility = null,
  onToggleCategoryVisibility = null,
  onClose = null,
} = {}) {
  const expandedIds = new Set();
  const collapsedCategories = new Set();
  let visible = Boolean(initialVisible);
  let viewMode = initialViewMode === 'tree' ? 'tree' : 'category';
  let filterText = '';
  let selectedObject = null;
  let rootEl = null, headerEl = null, bodyEl = null, listEl = null, searchInput = null, countBadgeEl = null, viewModeBtn = null, lastSelectedRowEl = null;
  let lastScrollRequestCount = 0, mounted = false, disposed = false;

  const resolveRoots = () => (Array.isArray(threeScene?.children) ? threeScene.children : (Array.isArray(sceneGraphWorld?.rootObjects) ? sceneGraphWorld.rootObjects : []));

  function scheduleScrollToRow(rowEl) {
    if (!rowEl || typeof rowEl.scrollIntoView !== 'function') return;
    const doScroll = () => {
      if (disposed || !rowEl) return;
      rowEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
      lastScrollRequestCount += 1;
    };
    const raf = windowObj?.requestAnimationFrame || globalThis.requestAnimationFrame;
    if (typeof raf === 'function') raf(doScroll);
    else doScroll();
  }

  function renderCategoryHeader(cat) {
    const catEl = documentObj.createElement('div');
    catEl.setAttribute('data-ft-outliner-category', cat.key);
    catEl.setAttribute('data-ft-outliner-category-collapsed', cat.collapsed ? '1' : '0');
    Object.assign(catEl.style, {
      display: 'flex', alignItems: 'center', gap: '5px', padding: '4px 6px', marginTop: '3px',
      borderRadius: '4px', cursor: 'pointer', fontSize: '10.6px', fontWeight: '700', userSelect: 'none',
      background: 'rgba(30, 41, 59, 0.88)', borderLeft: `3px solid ${cat.color}`, color: '#f1f5f9',
    });
    const caret = documentObj.createElement('span');
    caret.textContent = cat.collapsed ? '▸' : '▾';
    Object.assign(caret.style, { width: '10px', color: '#94a3b8', flexShrink: '0' });

    const labelEl = documentObj.createElement('span');
    labelEl.textContent = `${cat.label}`;
    Object.assign(labelEl.style, { flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: cat.color });

    const cntEl = documentObj.createElement('span');
    cntEl.textContent = `${cat.count}`;
    Object.assign(cntEl.style, { fontSize: '9.5px', padding: '0 5px', borderRadius: '999px', background: 'rgba(15,23,42,0.85)', color: '#cbd5e1' });

    const eyeBtn = documentObj.createElement('button');
    eyeBtn.type = 'button'; eyeBtn.textContent = cat.allVisible ? '◉' : '◌';
    eyeBtn.title = `一键${cat.allVisible ? '隐藏' : '显示'}「${cat.label}」分类下全部对象`;
    eyeBtn.setAttribute('data-ft-outliner-cat-eye', cat.key);
    Object.assign(eyeBtn.style, {
      border: 'none', background: 'transparent', cursor: 'pointer', padding: '0 3px', fontSize: '11px',
      color: cat.allVisible ? '#34d399' : '#64748b',
    });
    eyeBtn.addEventListener('click', (ev) => {
      ev?.stopPropagation?.();
      const nextVis = !cat.allVisible;
      if (typeof onToggleCategoryVisibility === 'function') {
        onToggleCategoryVisibility(cat.key, cat.nodes, nextVis);
      } else {
        for (let i = 0; i < cat.nodes.length; i += 1) {
          setOutlinerNodeVisible(cat.nodes[i], nextVis);
          if (typeof onVisibilityChanged === 'function') onVisibilityChanged(cat.nodes[i], nextVis);
        }
      }
      refresh();
    });

    catEl.addEventListener('click', () => {
      if (collapsedCategories.has(cat.key)) collapsedCategories.delete(cat.key);
      else collapsedCategories.add(cat.key);
      refresh();
    });
    catEl.appendChild(caret); catEl.appendChild(labelEl); catEl.appendChild(cntEl); catEl.appendChild(eyeBtn);
    return catEl;
  }

  function renderRow(r, indentBase = 6) {
    const rowEl = documentObj.createElement('div');
    rowEl.setAttribute('data-ft-outliner-node', r.label);
    rowEl.setAttribute('data-ft-outliner-id', r.id);
    rowEl.setAttribute('data-ft-outliner-selected', r.selected ? '1' : '0');
    if (r.isInstanceProxy) rowEl.setAttribute('data-ft-outliner-instance-id', String(r.instanceId));
    Object.assign(rowEl.style, {
      display: 'flex', alignItems: 'center', gap: '4px', padding: '3px 6px', paddingLeft: `${indentBase + r.depth * 13}px`,
      borderRadius: '4px', cursor: 'pointer', fontSize: '11px', userSelect: 'none',
      background: r.selected ? 'rgba(245, 158, 11, 0.28)' : 'transparent',
      border: r.selected ? '1px solid rgba(245, 158, 11, 0.85)' : '1px solid transparent',
      boxShadow: r.selected ? '0 0 0 1px rgba(251, 191, 36, 0.32) inset' : 'none',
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
      const nextVis = !isOutlinerNodeVisible(r.node);
      if (typeof onToggleNodeVisibility === 'function') {
        onToggleNodeVisibility(r.node, nextVis);
      } else {
        setOutlinerNodeVisible(r.node, nextVis);
        if (typeof onVisibilityChanged === 'function') onVisibilityChanged(r.node, nextVis);
      }
      refresh();
    });

    const isLocked = Boolean(r.node?.userData?.ftEditorLocked);
    const lockBtn = documentObj.createElement('button');
    lockBtn.type = 'button'; lockBtn.textContent = isLocked ? '🔒' : '🔓';
    lockBtn.title = isLocked ? '已锁定（3D 视口防误选），点击解锁' : '锁定节点防 3D 视口误点选中';
    lockBtn.setAttribute('data-ft-outliner-lock', r.label);
    Object.assign(lockBtn.style, { border: 'none', background: 'transparent', cursor: 'pointer', padding: '0 2px', fontSize: '9.5px', flexShrink: '0', opacity: isLocked ? '1' : '0.45' });
    lockBtn.addEventListener('click', (ev) => {
      ev?.stopPropagation?.();
      if (r.node && typeof r.node === 'object') { if (!r.node.userData) r.node.userData = {}; r.node.userData.ftEditorLocked = !r.node.userData.ftEditorLocked; }
      refresh();
    });

    rowEl.addEventListener('click', () => { selectedObject = r.node; if (onSelectObject) onSelectObject(r.node); refresh(); });
    rowEl.addEventListener('dblclick', () => { selectedObject = r.node; if (onFocusObject) onFocusObject(r.node); });
    rowEl.appendChild(caret); rowEl.appendChild(badge); rowEl.appendChild(nameEl); rowEl.appendChild(lockBtn); rowEl.appendChild(eyeBtn);
    return rowEl;
  }

  function refresh({ scrollToSelected = false } = {}) {
    const roots = resolveRoots();
    const isCatView = viewMode === 'category';
    const catModel = isCatView
      ? buildCategorizedOutlinerModel(roots, { filterText, expandedIds, collapsedCategories, selectedObject })
      : null;
    const rows = isCatView ? catModel.rows : buildOutlinerTreeModel(roots, { filterText, expandedIds, selectedObject });
    if (countBadgeEl) countBadgeEl.textContent = `${rows.length}`;
    if (viewModeBtn) {
      viewModeBtn.textContent = isCatView ? '分类' : '树形';
      viewModeBtn.title = isCatView ? '当前为 9 大标准分类视图，点击切换为原生层级树视图' : '当前为原生层级树视图，点击切换为 9 大标准分类视图';
    }
    if (!listEl || !documentObj) return rows;
    listEl.textContent = '';
    lastSelectedRowEl = null;

    if ((isCatView ? catModel.categories.length : rows.length) === 0) {
      const empty = documentObj.createElement('div');
      empty.textContent = filterText ? '（无匹配节点）' : '（当前场景无节点）';
      Object.assign(empty.style, { color: '#64748b', padding: '8px 6px', fontSize: '11px' });
      listEl.appendChild(empty);
      return rows;
    }

    if (isCatView) {
      for (let c = 0; c < catModel.categories.length; c += 1) {
        const cat = catModel.categories[c];
        listEl.appendChild(renderCategoryHeader(cat));
        for (let i = 0; i < cat.rows.length; i += 1) {
          const rowEl = renderRow(cat.rows[i], 14);
          listEl.appendChild(rowEl);
          if (cat.rows[i].selected) lastSelectedRowEl = rowEl;
        }
      }
    } else {
      for (let i = 0; i < rows.length; i += 1) {
        const rowEl = renderRow(rows[i], 6);
        listEl.appendChild(rowEl);
        if (rows[i].selected) lastSelectedRowEl = rowEl;
      }
    }
    if (scrollToSelected && lastSelectedRowEl) scheduleScrollToRow(lastSelectedRowEl);
    return rows;
  }

  function setSelectedObject(obj, { scrollIntoView = true } = {}) {
    selectedObject = obj || null;
    if (selectedObject) {
      const chain = resolveOutlinerSelectionChain(selectedObject);
      if (chain.categoryKey) collapsedCategories.delete(chain.categoryKey);
      for (let i = 0; i < chain.ancestorIds.length; i += 1) expandedIds.add(chain.ancestorIds[i]);
    }
    refresh({ scrollToSelected: Boolean(selectedObject && scrollIntoView) });
    return selectedObject;
  }

  function setViewMode(nextMode) {
    viewMode = nextMode === 'tree' ? 'tree' : 'category';
    return refresh({ scrollToSelected: Boolean(selectedObject) });
  }

  function setFilter(text) {
    filterText = String(text || '');
    if (searchInput && searchInput.value !== filterText) searchInput.value = filterText;
    return refresh();
  }

  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    if (rootEl) rootEl.style.display = visible ? 'flex' : 'none';
    if (visible) refresh({ scrollToSelected: Boolean(selectedObject) });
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
      if (roots[i] && roots[i].userData?.ftEditorHelper !== true) expandedIds.add(getOutlinerNodeId(roots[i], i + 1));
    }

    rootEl = documentObj.createElement('aside');
    rootEl.setAttribute('data-ft-editor-outliner', '1');
    Object.assign(rootEl.style, {
      position: 'fixed', top: '50px', left: '10px', zIndex: '9990', width: '274px', maxHeight: 'calc(100vh - 64px)',
      display: visible ? 'flex' : 'none', flexDirection: 'column', borderRadius: '8px',
      background: 'rgba(11, 17, 29, 0.94)', border: '1px solid rgba(56, 189, 248, 0.45)', color: '#e2e8f0',
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', boxShadow: '0 10px 28px rgba(0, 0, 0, 0.54)', overflow: 'hidden',
    });

    const header = documentObj.createElement('div');
    headerEl = header;
    header.title = '按住标题栏拖拽移动 · 双击折叠/展开（点击置顶）';
    Object.assign(header.style, {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px', padding: '6px 8px',
      background: 'rgba(15, 23, 42, 0.96)', borderBottom: '1px solid rgba(148,163,184,0.22)',
      fontSize: '11px', fontWeight: '700', color: '#38bdf8',
    });
    const titleWrap = documentObj.createElement('span');
    titleWrap.textContent = 'Outliner ';
    countBadgeEl = documentObj.createElement('span');
    Object.assign(countBadgeEl.style, { padding: '1px 5px', borderRadius: '999px', background: 'rgba(56,189,248,0.18)', color: '#7dd3fc', fontSize: '10px' });
    titleWrap.appendChild(countBadgeEl);

    const actions = documentObj.createElement('div');
    Object.assign(actions.style, { display: 'flex', gap: '3px' });
    const mkHdrBtn = (txt, tip, attr, fn) => {
      const b = documentObj.createElement('button');
      b.type = 'button'; b.textContent = txt; b.title = tip;
      if (attr) b.setAttribute('data-ft-outliner-btn', attr);
      Object.assign(b.style, { border: '1px solid rgba(148,163,184,0.28)', background: 'rgba(30,41,59,0.85)', color: '#cbd5e1', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', padding: '1px 5px' });
      b.addEventListener('click', fn);
      return b;
    };
    viewModeBtn = mkHdrBtn(viewMode === 'category' ? '分类' : '树形', '一键切换 9 大标准分类视图 / 原生层级树视图', 'viewMode', () => setViewMode(viewMode === 'category' ? 'tree' : 'category'));
    actions.appendChild(viewModeBtn);
    actions.appendChild(mkHdrBtn('F', '将编辑器相机聚焦至当前选中物体（快捷键 F）', 'focus', () => { if (selectedObject && onFocusObject) onFocusObject(selectedObject); }));
    actions.appendChild(mkHdrBtn('↻', '刷新场景树节点列表', 'refresh', () => refresh()));
    actions.appendChild(mkHdrBtn('✕', '隐藏 SceneGraph Outliner 面板', 'close', () => { setVisible(false); if (onClose) onClose(); }));
    header.appendChild(titleWrap); header.appendChild(actions);
    rootEl.appendChild(header);

    const searchWrap = documentObj.createElement('div');
    Object.assign(searchWrap.style, { padding: '6px 8px', borderBottom: '1px solid rgba(148,163,184,0.18)' });
    searchInput = documentObj.createElement('input');
    searchInput.type = 'search'; searchInput.placeholder = '搜索节点名称 / 分类 / 类型...';
    searchInput.title = '输入关键字按名称或类型徽标实时过滤场景树';
    searchInput.setAttribute('data-ft-outliner-search', '1');
    Object.assign(searchInput.style, {
      width: '100%', boxSizing: 'border-box', padding: '4px 7px', borderRadius: '5px',
      border: '1px solid rgba(148,163,184,0.3)', background: 'rgba(15,23,42,0.9)', color: '#f8fafc', fontSize: '10.8px', fontFamily: 'inherit',
    });
    searchInput.addEventListener('input', () => { filterText = searchInput.value; refresh(); });
    searchWrap.appendChild(searchInput);
    bodyEl = documentObj.createElement('div');
    Object.assign(bodyEl.style, { flex: '1', minHeight: '0', display: 'flex', flexDirection: 'column', overflow: 'hidden' });
    bodyEl.appendChild(searchWrap);

    listEl = documentObj.createElement('div');
    Object.assign(listEl.style, { flex: '1', minHeight: '0', overflowY: 'auto', padding: '5px 6px 14px', display: 'flex', flexDirection: 'column', gap: '2px' });
    bodyEl.appendChild(listEl);
    rootEl.appendChild(bodyEl);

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
    rootEl = null; headerEl = null; bodyEl = null; listEl = null; searchInput = null; countBadgeEl = null; viewModeBtn = null; lastSelectedRowEl = null;
    mounted = false;
  }

  function dispose() { if (disposed) return; unmount(); expandedIds.clear(); collapsedCategories.clear(); selectedObject = null; disposed = true; }

  return {
    get mounted() { return mounted; }, get visible() { return visible; }, get viewMode() { return viewMode; },
    get selectedObject() { return selectedObject; }, get rootEl() { return rootEl; }, get headerEl() { return headerEl; }, get bodyEl() { return bodyEl; },
    get expandedIds() { return expandedIds; }, get collapsedCategories() { return collapsedCategories; },
    get lastSelectedRowEl() { return lastSelectedRowEl; }, get lastScrollRequestCount() { return lastScrollRequestCount; },
    setVisible, setSelectedObject, setViewMode, setFilter, refresh, mount, unmount, dispose,
  };
}
