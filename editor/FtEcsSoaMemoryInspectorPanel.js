// FtEcsSoaMemoryInspectorPanel.js — L4 顶层 FtGameObject 薄门面 ↔ 底层类 ECS 连续 SoA 扁平数组实时内存透视面板（<=360L）。
// 工程铁律：1) 严格零 innerHTML（全 createElement + textContent + replaceChildren）；2) 0 空 catch / 0 盘符；
//           3) 接入 EditorPanelWindowManager 浮动拖拽缩放，随 editor/ 在 --release 构建中严格 0 B 物理剥离。

import { FT_TRANSACTION_OPS } from '../foundation/scene-graph/index.js';
import { injectFtEditorTheme } from './FtEditorTheme.js';
import {
  SOA_MEMORY_POOL_TABS,
  formatEntityMask64,
  resolveSoaDenseStore,
  inspectWorldGoFacadeList,
  inspectSoaPoolSnapshot,
  injectSoaInspectorStyles,
} from './FtEcsSoaMemorySnapshot.js';

export { SOA_MEMORY_POOL_TABS, formatEntityMask64, inspectWorldGoFacadeList, inspectSoaPoolSnapshot };

function mkEl(doc, tag, cls = '', text = null) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text !== null && text !== undefined) el.textContent = String(text);
  return el;
}

/** 创建 L4 顶层 FtGameObject ↔ 底层 ECS SoA 连续内存可视化透视面板。 */
export function createFtEcsSoaMemoryInspectorPanel({
  container = null,
  world,
  bus = null,
  registry = null,
  windowManager = null,
  panelId = 'ft_ecs_soa_memory_inspector',
  documentObject = typeof document !== 'undefined' ? document : null,
  defaultOpen = false,
  defaultPoolType = 'Transform',
  liveRefreshIntervalMs = 80,
  onSelectGameObject = null,
  onOpenChange = null,
} = {}) {
  if (!world) throw new Error('createFtEcsSoaMemoryInspectorPanel: 需要 world');
  const doc = documentObject;
  if (doc) injectFtEditorTheme(doc);
  let activePool = String(defaultPoolType || 'Transform');
  let selectedId = world.rootObjects[0]?.id || null;
  let isOpen = Boolean(defaultOpen);
  let liveRefresh = true;
  let lastSwapEvent = null;
  let timerId = null;
  let disposed = false;

  let rootEl = null, goListEl = null, goCountEl = null, tabsEl = null;
  let memLine1 = null, memLine2 = null, bannerEl = null, tblWrapEl = null, btnLive = null;
  const cleanupFns = [];

  function listAllTabSpecs() {
    const known = new Set(SOA_MEMORY_POOL_TABS.map((t) => t.type));
    const extras = (world.ecs?.listPoolTypes?.() || []).filter((t) => !known.has(t)).map((t) => ({
      type: t, label: t.replace(/^Ft/, ''), short: t.replace(/^Ft/, '').slice(0, 6), cols: [],
    }));
    return [...SOA_MEMORY_POOL_TABS, ...extras];
  }

  function renderDom() {
    if (!doc || !rootEl || disposed || !isOpen) return;
    const facades = inspectWorldGoFacadeList(world, activePool, registry);
    const snap = inspectSoaPoolSnapshot(world, activePool, { registry });

    goCountEl.textContent = `${facades.length} GOs`;
    const goCards = facades.map((f) => {
      const card = mkEl(doc, 'div', `ft-soa-gocard${f.id === selectedId ? ' sel' : ''}`);
      card.dataset.goId = f.id;
      card.dataset.entityId = String(f.entityId);
      const r1 = mkEl(doc, 'div', 'ft-soa-gorow1');
      r1.append(mkEl(doc, 'span', '', f.name), mkEl(doc, 'span', 'ft-soa-chip eid', `eid #${f.entityId}`));
      const meta = mkEl(doc, 'div', 'ft-soa-gometa', `UUID: ${f.id.slice(0, 18)} · mask64: ${f.maskHex} [${f.maskBin}]`);
      meta.title = `UUID=${f.id} | mask64=${f.maskHex}`;
      const badges = mkEl(doc, 'div', 'ft-soa-badges');
      if (f.denseIndex >= 0) badges.append(mkEl(doc, 'span', 'ft-soa-chip dense', `dense[${f.denseIndex}]`));
      for (let i = 0; i < f.badges.length; i += 1) badges.append(mkEl(doc, 'span', 'ft-soa-chip', f.badges[i]));
      card.append(r1, meta, badges);
      card.addEventListener('click', () => setSelectedObject(f.id, { notify: true }));
      return card;
    });
    goListEl.replaceChildren(...goCards);

    const tabs = listAllTabSpecs().map((spec) => {
      const poolCnt = spec.type === 'Transform' ? world.transformStore.count : (world.ecs.getPool(spec.type)?.count ?? 0);
      const btn = mkEl(doc, 'button', `ft-soa-tab${spec.type === activePool ? ' active' : ''}`, `${spec.short}(${poolCnt})`);
      btn.type = 'button';
      btn.dataset.poolType = spec.type;
      btn.title = `${spec.type} (${spec.label})`;
      btn.addEventListener('click', () => setActivePool(spec.type));
      return btn;
    });
    tabsEl.replaceChildren(...tabs);

    memLine1.textContent = `Pool: ${snap.poolType} · count/cap: ${snap.count}/${snap.capacity} · 16B Aligned: ${snap.totalAlignedBytes} B (${snap.all16ByteAligned ? '16B OK' : 'UNALIGNED'}) · Views: [${snap.viewTypes.join(', ')}]`;
    memLine2.textContent = `SparseSet (entityId → denseIndex, cap=${snap.sparseCapacity}): ${snap.sparseSummary}`;
    if (lastSwapEvent) {
      bannerEl.style.display = '';
      bannerEl.textContent = lastSwapEvent.summary;
    } else {
      bannerEl.style.display = 'none';
    }

    const tbl = mkEl(doc, 'table', 'ft-soa-tbl');
    const thead = mkEl(doc, 'thead'), hr = mkEl(doc, 'tr');
    hr.append(mkEl(doc, 'th', '', 'denseIdx'), mkEl(doc, 'th', '', 'entityId'), mkEl(doc, 'th', '', 'GO 薄门面'));
    for (let i = 0; i < snap.columns.length; i += 1) {
      const c = snap.columns[i];
      hr.append(mkEl(doc, 'th', '', `${c.name} (${c.viewType.replace('Array', '')}×${c.components})`));
    }
    thead.append(hr);
    const tbody = mkEl(doc, 'tbody');
    for (let i = 0; i < snap.rows.length; i += 1) {
      const r = snap.rows[i];
      const tr = mkEl(doc, 'tr', r.goId && r.goId === selectedId ? 'sel' : '');
      tr.dataset.denseIndex = String(r.denseIndex);
      tr.dataset.entityId = String(r.entityId);
      tr.append(mkEl(doc, 'td', '', `[${r.denseIndex}]`), mkEl(doc, 'td', '', `#${r.entityId}`), mkEl(doc, 'td', '', r.goName));
      for (let c = 0; c < snap.columns.length; c += 1) {
        tr.append(mkEl(doc, 'td', '', r.cells[snap.columns[c].name] ?? ''));
      }
      tr.addEventListener('click', () => { if (r.goId) setSelectedObject(r.goId, { notify: true }); });
      tbody.append(tr);
    }
    tbl.append(thead, tbody);
    tblWrapEl.replaceChildren(tbl);
  }

  function syncLiveBtn() {
    if (!btnLive) return;
    btnLive.textContent = liveRefresh ? '🔄 实时采样: ON' : '⏸ 实时采样: OFF';
    btnLive.classList.toggle('active', liveRefresh);
  }

  function syncTimer() {
    if (timerId !== null) { clearInterval(timerId); timerId = null; }
    if (!disposed && isOpen && liveRefresh && doc) {
      timerId = setInterval(() => { if (!disposed && isOpen) renderDom(); }, Math.max(40, Number(liveRefreshIntervalMs) || 80));
    }
  }

  function setOpen(nextOpen) {
    if (disposed) return false;
    isOpen = Boolean(nextOpen);
    if (rootEl?.style) rootEl.style.display = isOpen ? 'flex' : 'none';
    if (isOpen) {
      windowManager?.bringToFront?.(panelId);
      renderDom();
    }
    syncTimer();
    onOpenChange?.(isOpen);
    return isOpen;
  }

  function setActivePool(poolType) {
    activePool = String(poolType || 'Transform');
    renderDom();
    return activePool;
  }

  function setSelectedObject(goOrId, { notify = false } = {}) {
    const go = typeof goOrId === 'string' ? world.findById(goOrId) : goOrId;
    selectedId = go?.id || null;
    renderDom();
    if (notify && typeof onSelectGameObject === 'function') onSelectGameObject(go || null);
    return go || null;
  }

  function triggerSwapRemoveDemo() {
    let { store } = resolveSoaDenseStore(world, activePool, registry);
    if ((!store || store.count < 3) && bus && activePool !== 'Transform') {
      const need = 3 - (store ? store.count : 0);
      for (let k = 0; k < need; k += 1) {
        bus.execute({ op: FT_TRANSACTION_OPS.SPAWN, name: `SoA_Probe_${k + 1}`, components: [{ type: activePool, props: {} }] }, { source: 'human' });
      }
      store = resolveSoaDenseStore(world, activePool, registry).store;
    }
    if (!store || store.count < 2) return null;
    const countBefore = store.count;
    const midDense = Math.max(0, Math.min(countBefore - 2, Math.floor((countBefore - 1) / 2)));
    const tailDense = countBefore - 1;
    const removedEntityId = store.getEntityId(midDense);
    const movedTailEntityId = store.getEntityId(tailDense);
    const removedGo = world.findByEntityId(removedEntityId);
    const movedGo = world.findByEntityId(movedTailEntityId);
    if (!removedGo) return null;

    if (bus) bus.execute({ op: FT_TRANSACTION_OPS.DESTROY, id: removedGo.id, label: `SoA_SwapRemove_dense_${midDense}` }, { source: 'human' });
    else world.removeGameObject(removedGo);

    const newDenseOfTail = store.getDenseIndex(movedTailEntityId);
    lastSwapEvent = {
      poolType: activePool,
      removedEntityId,
      removedName: removedGo.name,
      removedFromDense: midDense,
      movedTailEntityId,
      movedTailName: movedGo?.name || `Entity_${movedTailEntityId}`,
      tailPrevDense: tailDense,
      tailNewDense: newDenseOfTail,
      countBefore,
      countAfter: store.count,
      summary: `⚡ O(1) swap-remove 实证 [${activePool}]：释放中间槽 dense[${midDense}] (eid#${removedEntityId} "${removedGo.name}") ← 原尾槽 dense[${tailDense}] (eid#${movedTailEntityId} "${movedGo?.name || ''}") 原位搬移至 dense[${newDenseOfTail}]，count ${countBefore}→${store.count} 连续零空洞（可 Ctrl+Z 撤销）`,
    };
    if (movedGo) setSelectedObject(movedGo, { notify: true });
    else renderDom();
    return lastSwapEvent;
  }

  if (doc) {
    injectSoaInspectorStyles(doc);
    rootEl = mkEl(doc, 'section', container ? 'ft-soa-win ft-soa-docked' : 'ft-soa-win');
    rootEl.dataset.panelId = panelId;
    rootEl.style.display = isOpen ? 'flex' : 'none';

    const hdr = mkEl(doc, 'header', 'ft-soa-hdr');
    const titleEl = mkEl(doc, 'div', 'ft-soa-title', '🧬 顶层 FtGameObject 薄门面 ↔ 底层 ECS SoA 扁平连续 TypedArray 透视');
    const acts = mkEl(doc, 'div', 'ft-soa-acts');
    const btnSwap = mkEl(doc, 'button', 'ft-soa-btn warn', '⚡ 演示中间删除 swap-remove');
    btnSwap.type = 'button';
    btnSwap.dataset.action = 'demo-swap-remove';
    const onSwapClick = () => triggerSwapRemoveDemo();
    btnSwap.addEventListener('click', onSwapClick);
    cleanupFns.push(() => btnSwap.removeEventListener('click', onSwapClick));

    btnLive = mkEl(doc, 'button', 'ft-soa-btn active', '🔄 实时采样: ON');
    btnLive.type = 'button';
    const onLiveClick = () => {
      liveRefresh = !liveRefresh;
      syncLiveBtn();
      syncTimer();
    };
    btnLive.addEventListener('click', onLiveClick);
    cleanupFns.push(() => btnLive.removeEventListener('click', onLiveClick));

    const btnClose = mkEl(doc, 'button', 'ft-soa-btn', '✕ 关闭');
    btnClose.type = 'button';
    const onCloseClick = () => setOpen(false);
    btnClose.addEventListener('click', onCloseClick);
    cleanupFns.push(() => btnClose.removeEventListener('click', onCloseClick));

    acts.append(btnSwap, btnLive, btnClose);
    hdr.append(titleEl, acts);

    const body = mkEl(doc, 'div', 'ft-soa-body');
    const left = mkEl(doc, 'div', 'ft-soa-left');
    const leftHdr = mkEl(doc, 'div', 'ft-soa-subhdr');
    goCountEl = mkEl(doc, 'span', '', '0 GOs');
    leftHdr.append(mkEl(doc, 'span', '', 'Top-Level FtGameObject 薄门面'), goCountEl);
    goListEl = mkEl(doc, 'div', 'ft-soa-golist');
    left.append(leftHdr, goListEl);

    const right = mkEl(doc, 'div', 'ft-soa-right');
    tabsEl = mkEl(doc, 'div', 'ft-soa-tabs');
    const memBar = mkEl(doc, 'div', 'ft-soa-membar');
    memLine1 = mkEl(doc, 'div', '', '');
    memLine2 = mkEl(doc, 'div', '', '');
    memBar.append(memLine1, memLine2);
    bannerEl = mkEl(doc, 'div', 'ft-soa-banner', '');
    bannerEl.style.display = 'none';
    tblWrapEl = mkEl(doc, 'div', 'ft-soa-tblwrap');
    right.append(tabsEl, memBar, bannerEl, tblWrapEl);

    body.append(left, right);
    rootEl.append(hdr, body);
    (container || doc.body)?.appendChild(rootEl);

    if (windowManager && typeof windowManager.registerPanel === 'function' && !container) {
      const unreg = windowManager.registerPanel(panelId, rootEl, {
        title: 'GO ↔ ECS SoA 内存透视', dragHandleEl: hdr, minWidth: 560, minHeight: 240, allowCollapse: true,
      });
      cleanupFns.push(() => { if (typeof unreg === 'function') unreg(); else windowManager.unregisterPanel?.(panelId); });
    }
  }

  if (bus && typeof bus.onTransaction === 'function') {
    cleanupFns.push(bus.onTransaction(() => {
      if (selectedId && !world.findById(selectedId)) selectedId = world.rootObjects[0]?.id || null;
      if (isOpen) renderDom();
    }));
  }
  if (isOpen) { renderDom(); syncTimer(); }

  return {
    rootElement: rootEl,
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!isOpen),
    isOpen: () => isOpen,
    setActivePool,
    getActivePool: () => activePool,
    setSelectedObject,
    getSelectedId: () => selectedId,
    setLiveRefresh: (v) => { liveRefresh = Boolean(v); syncLiveBtn(); syncTimer(); return liveRefresh; },
    isLiveRefresh: () => liveRefresh,
    triggerSwapRemoveDemo,
    getLastSwapEvent: () => lastSwapEvent,
    refresh: renderDom,
    getSnapshot: () => ({
      isOpen, activePool, selectedId, lastSwapEvent,
      facades: inspectWorldGoFacadeList(world, activePool, registry),
      pool: inspectSoaPoolSnapshot(world, activePool, { registry }),
    }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      isOpen = false;
      syncTimer();
      while (cleanupFns.length > 0) cleanupFns.pop()?.();
      rootEl?.remove?.();
      rootEl = null;
    },
  };
}
