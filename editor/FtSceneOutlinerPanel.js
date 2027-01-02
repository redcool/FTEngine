// FtSceneOutlinerPanel.js — Unity/UE 对标多级父子层次大纲（FtPanelFrame 32px [▾][↺][×] + 纯灰度禁用 + 0 行尾状态文字胶囊 · <=240L）。
// 严格位于 FTEngine/editor/ 内，0 动态 HTML 拼接 / 0 Emoji / 0 旧深蓝硬编码 / 0 盘符，--release 0 B 物理剥离。

import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { POST_PROCESS_EFFECT_SPECS } from './FtPostProcessInspectorView.js';
import {
  injectFtHierarchyTreeStyles, buildHierarchyForest, filterHierarchyForest, renderHierarchyTreeNodes,
} from './FtHierarchyTreeView.js';

const STYLE_ID = 'ft-scene-outliner-panel-style-v3';

function injectOutlinerStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  injectFtHierarchyTreeStyles(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = [
    '.ft-pframe.ft-outl-win{top:158px;right:14px;width:300px;height:368px;max-height:calc(100vh - 176px);z-index:1645;display:none;}',
    '.ft-pframe.ft-outl-win.open{display:flex;}',
    '.ft-outl-bar{padding:6px 7px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));display:flex;align-items:center;gap:4px;flex-shrink:0;}',
    '.ft-outl-search{flex:1;min-width:0;height:24px;padding:0 8px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-size:11.2px;outline:none;}',
    '.ft-outl-search:focus{border-color:var(--ft-accent-hi,#72A6B9);}',
    '.ft-outl-tool-btn{width:24px;height:24px;padding:0;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-2,#9A968D);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0;}',
    '.ft-outl-tool-btn:hover{background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);border-color:var(--ft-border-focus,rgba(90,143,163,.55));}',
  ].join('\n');
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

const mk = (doc, tag, cls = '', txt = null) => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
};
const clearChildren = (el) => { while (el && el.firstChild) el.removeChild(el.firstChild); };
const countForestNodes = (roots) => {
  let total = 0;
  const walk = (list) => {
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length; i += 1) {
      total += 1;
      if (Array.isArray(list[i]?.children) && list[i].children.length > 0) walk(list[i].children);
    }
  };
  walk(roots);
  return total;
};

/** 创建 FTEditor Unity/UE 多级父子层次大纲浮动面板（纯灰度禁用连带、0 行尾状态文字、悬停幽灵眼/锁图标、多选与双击聚焦）。 */
export function createFtSceneOutlinerPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  windowManager = null,
  panelId = 'ft_scene_outliner',
  initiallyOpen = false,
  enableHotkeyO = true,
  isCameraFlying = () => false,
  getSceneSnapshot = () => ({ directionalLight: null, lights: [], audioSources: [], giVolumes: [], cameras: [], objects: [], postEffects: {} }),
  onSelectNode = null,
  onMultiSelectChange = null,
  onFocusNode = null,
  onTogglePostEffect = null,
  onToggleNodeEnabled = null,
  onToggleNodeLocked = null,
  onAddLight = null,
  onAddEntity = null,
  onNodeContextMenu = null,
  onBlankContextMenu = null,
  onOpenStateChange = null,
} = {}) {
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let isOpen = Boolean(initiallyOpen), filterKeyword = '', curSelection = null, lastFlatOrder = [];
  let lastTotalCount = 0, lastVisibleCount = 0;
  let frame = null, root = null, searchInp = null, addSunBtn = null, treeEl = null, disposed = false;
  const collapsedKeys = new Set();
  const searchCollapsedKeys = new Set();
  const selectedKeys = new Set();

  function selectItem(nodeSpec, { focus = false, multiEvent = null } = {}) {
    if (!nodeSpec) {
      curSelection = null;
      selectedKeys.clear();
      onSelectNode?.(null);
      onMultiSelectChange?.([]);
      renderTree();
      return;
    }
    const key = nodeSpec.outlinerKey || `${nodeSpec.kind}:${nodeSpec.id}`;
    const isCtrl = Boolean(multiEvent?.ctrlKey || multiEvent?.metaKey);
    const isShift = Boolean(multiEvent?.shiftKey);
    if (isShift && curSelection && lastFlatOrder.length > 0) {
      const prevKey = `${curSelection.kind}:${curSelection.id}`;
      const iA = lastFlatOrder.findIndex((n) => n.outlinerKey === prevKey);
      const iB = lastFlatOrder.findIndex((n) => n.outlinerKey === key);
      if (iA >= 0 && iB >= 0) {
        selectedKeys.clear();
        const [lo, hi] = iA < iB ? [iA, iB] : [iB, iA];
        for (let i = lo; i <= hi; i += 1) {
          if (!lastFlatOrder[i].isFolder) selectedKeys.add(lastFlatOrder[i].outlinerKey);
        }
      }
    } else if (isCtrl) {
      if (selectedKeys.has(key)) selectedKeys.delete(key); else selectedKeys.add(key);
    } else {
      selectedKeys.clear();
      selectedKeys.add(key);
    }
    curSelection = { kind: nodeSpec.kind, id: nodeSpec.id };
    const payload = nodeSpec.raw || nodeSpec;
    onSelectNode?.(payload);
    onMultiSelectChange?.([...selectedKeys]);
    if (focus) onFocusNode?.(payload);
    renderTree();
  }

  function handleToggleActive(node, nextActive) {
    if (node.kind === 'postprocess') {
      if (node.id !== 'postprocess_volume') onTogglePostEffect?.(node.id, nextActive);
    } else if (onToggleNodeEnabled) {
      onToggleNodeEnabled(node.kind, node.id, nextActive, node.raw);
    } else if (node.raw && typeof node.raw === 'object') {
      node.raw.activeSelf = nextActive;
      node.raw.enabled = nextActive;
    }
    renderTree();
  }

  function handleToggleLocked(node, nextLocked) {
    if (node.raw && typeof node.raw === 'object') node.raw.locked = nextLocked;
    onToggleNodeLocked?.(node.kind, node.id, nextLocked, node.raw);
    renderTree();
  }

  function updateCountBadge(totalCount, visibleCount) {
    lastTotalCount = Math.max(0, Math.trunc(Number(totalCount) || 0));
    lastVisibleCount = Math.max(0, Math.trunc(Number(visibleCount) || 0));
    const text = filterKeyword ? `${lastVisibleCount}/${lastTotalCount}` : String(lastTotalCount);
    frame?.setBadge?.(text);
    const badgeEl = frame?.badgeEl || root?.querySelector?.('.ft-pframe-badge') || null;
    if (badgeEl) {
      badgeEl.title = filterKeyword
        ? `匹配 ${lastVisibleCount} / 场景总计 ${lastTotalCount} 个节点（快捷键 O 开关大纲）`
        : `当前场景节点总数：${lastTotalCount}（快捷键 O 开关大纲）`;
      if (badgeEl.dataset) {
        badgeEl.dataset.outlinerNodeCount = String(lastTotalCount);
        badgeEl.dataset.outlinerVisibleCount = String(lastVisibleCount);
      }
    }
    if (root?.dataset) {
      root.dataset.outlinerNodeCount = String(lastTotalCount);
      root.dataset.outlinerVisibleCount = String(lastVisibleCount);
    }
  }

  function renderTree() {
    if (!treeEl || !doc || disposed) return;
    clearChildren(treeEl);
    const snap = getSceneSnapshot() || {};
    if (addSunBtn?.style) {
      const hasMainSun = Boolean(snap.directionalLight || snap.sunElevationDeg !== undefined);
      addSunBtn.style.display = hasMainSun ? 'none' : 'inline-flex';
    }
    const forest = buildHierarchyForest(snap);
    const totalCount = countForestNodes(forest);
    const filtered = filterHierarchyForest(forest, filterKeyword);
    const matchedCount = countForestNodes(filtered);
    updateCountBadge(totalCount, matchedCount);
    if (filtered.length === 0) {
      treeEl.appendChild(mk(doc, 'div', 'ft-htree-empty', filterKeyword ? '无匹配场景节点' : '当前场景为空'));
      lastFlatOrder = [];
      return;
    }
    const hasSearch = Boolean(filterKeyword);
    lastFlatOrder = renderHierarchyTreeNodes({
      doc, container: treeEl, roots: filtered, collapsedKeys,
      searchCollapsedKeys: hasSearch ? searchCollapsedKeys : null,
      searchActive: hasSearch,
      selectedKeys,
      onToggleExpand: (key) => {
        const targetSet = filterKeyword ? searchCollapsedKeys : collapsedKeys;
        if (targetSet.has(key)) targetSet.delete(key); else targetSet.add(key);
        renderTree();
      },
      onSelect: (node, ev) => selectItem(node, { multiEvent: ev }),
      onFocus: (node) => selectItem(node, { focus: true }),
      onToggleActive: handleToggleActive,
      onToggleLocked: handleToggleLocked,
      onContextMenu: (node, ev) => onNodeContextMenu?.(node.raw || node, ev),
    });
  }

  function open() {
    if (disposed) return;
    isOpen = true;
    if (windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false);
    root?.classList?.add?.('open');
    windowManager?.bringToFront?.(panelId);
    renderTree();
    onOpenStateChange?.(true);
  }
  function close() {
    if (disposed) return;
    isOpen = false;
    root?.classList?.remove?.('open');
    onOpenStateChange?.(false);
  }
  const toggle = () => (isOpen ? (close(), false) : (open(), true));

  function onKeyDown(ev) {
    if (disposed || !enableHotkeyO || ev.code !== 'KeyO' || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
    const tag = String(ev.target?.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || isCameraFlying()) return;
    ev.preventDefault?.();
    toggle();
  }

  if (doc && container) {
    injectOutlinerStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj, panelId, title: '层次大纲 · Hierarchy', icon: 'folder', badge: '0',
      className: `ft-outl-win${isOpen ? ' open' : ''}`, windowManager, minWidth: 240, minHeight: 190, maxWidth: 480,
      onClose: () => close(),
    });
    root = frame.root;
    const bar = mk(doc, 'div', 'ft-outl-bar');
    searchInp = Object.assign(mk(doc, 'input', 'ft-outl-search'), { type: 'search', placeholder: '搜索层次节点...' });
    searchInp.addEventListener?.('input', () => {
      const nextQ = String(searchInp.value || '').trim();
      if (nextQ !== filterKeyword) { filterKeyword = nextQ; searchCollapsedKeys.clear(); }
      renderTree();
    });
    bar.appendChild(searchInp);

    if (onAddEntity || onAddLight) {
      addSunBtn = mk(doc, 'button', 'ft-outl-tool-btn');
      addSunBtn.type = 'button'; addSunBtn.title = '放置主方向光 (DirectionalLight)';
      if (addSunBtn.dataset) addSunBtn.dataset.outlinerAdd = 'directional_light';
      const sIco = createFtIcon('sun', { doc, size: 13 });
      if (sIco) addSunBtn.appendChild(sIco);
      addSunBtn.addEventListener?.('click', () => {
        if (onAddEntity) onAddEntity('directional_light'); else onAddLight?.('directional_light');
        renderTree();
      });
      bar.appendChild(addSunBtn);

      const addBtn = mk(doc, 'button', 'ft-outl-tool-btn');
      addBtn.type = 'button'; addBtn.title = '新建场景物体 / 光源';
      if (addBtn.dataset) addBtn.dataset.outlinerAdd = 'entity';
      const pIco = createFtIcon('plus', { doc, size: 13 });
      if (pIco) addBtn.appendChild(pIco);
      addBtn.addEventListener?.('click', () => {
        if (onAddEntity) onAddEntity('point'); else onAddLight?.('point');
        renderTree();
      });
      bar.appendChild(addBtn);
    }

    treeEl = mk(doc, 'div', 'ft-htree');
    treeEl.addEventListener?.('contextmenu', (ev) => {
      if (ev.target === treeEl) { ev.preventDefault?.(); onBlankContextMenu?.(ev); }
    });
    frame.body.appendChild(bar);
    frame.body.appendChild(treeEl);
    windowObj?.addEventListener?.('keydown', onKeyDown);
    if (isOpen) renderTree();
  }

  return {
    open, close, toggle,
    refresh: () => { if (isOpen) renderTree(); },
    setFilter: (q) => {
      const nextQ = String(q || '').trim();
      if (nextQ !== filterKeyword) { filterKeyword = nextQ; searchCollapsedKeys.clear(); }
      if (searchInp) searchInp.value = filterKeyword;
      if (isOpen) renderTree();
    },
    setSelection: (sel, { silent = true } = {}) => {
      curSelection = sel ? { kind: sel.kind, id: sel.id } : null;
      selectedKeys.clear();
      if (curSelection) selectedKeys.add(`${curSelection.kind}:${curSelection.id}`);
      if (!silent && sel) onSelectNode?.(sel);
      if (isOpen) renderTree();
    },
    selectNode: (kind, id, { focus = false } = {}) => selectItem({ kind, id, label: POST_PROCESS_EFFECT_SPECS[id]?.label || String(id) }, { focus }),
    getSelection: () => (curSelection ? { ...curSelection } : null),
    getSelectedKeys: () => [...selectedKeys],
    collapseNode: (key, flag = true) => {
      if (flag) (filterKeyword ? searchCollapsedKeys : collapsedKeys).add(key);
      else { collapsedKeys.delete(key); searchCollapsedKeys.delete(key); }
      if (isOpen) renderTree();
    },
    expandAll: () => { collapsedKeys.clear(); searchCollapsedKeys.clear(); if (isOpen) renderTree(); },
    getNodeCounts: () => ({ total: lastTotalCount, visible: lastVisibleCount }),
    get isOpen() { return isOpen; },
    get rootElement() { return root; },
    dispose() {
      if (disposed) return;
      disposed = true;
      windowObj?.removeEventListener?.('keydown', onKeyDown);
      frame?.dispose?.();
      frame = null; root = null; treeEl = null;
    },
  };
}
