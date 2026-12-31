// EditorPanelWindowManager.js — FTEditor 2.0 统一浮动窗口管理器（点击置顶 + 拖拽 + 右下角缩放 + 双击折叠 + 布局持久化，FTEngine v0.6.7.0 · <= 195L）。
// 严格位于 FTEngine/editor/ 内，正式发包 0 B 剥离；4 轮注销/销毁严格 +0 监听/+0 DOM 泄漏。

import {
  createPanelLayoutStore, applyClampedPanelSize, applyPanelCollapsedState, attachBottomRightResizeGrip,
} from './EditorPanelResizeAndLayout.js';
import {
  createPanelRecord, isInteractiveControlElement, bindPanelHeaderDrag, attachPanelHeaderControls, applyAllPanelsVisibility,
} from './EditorPanelWindowHelpers.js';

export function createEditorPanelWindowManager({
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  storage = null, storageKey = 'ft_editor_panel_layout_v1', persistLayout = true,
  baseZIndex = 9980, minTopPx = 46, edgeMarginPx = 8,
} = {}) {
  const panels = new Map();
  const layoutStore = createPanelLayoutStore({ windowObj, storage, storageKey, persistLayout });
  let topZ = Math.max(100, Math.trunc(Number(baseZIndex) || 9980));
  let topPanelId = null;
  let allPanelsHidden = false;
  let disposed = false;
  const hiddenChangeListeners = new Set();

  function bringToFront(id) {
    const rec = panels.get(String(id));
    if (!rec || disposed) return topZ;
    topZ += 1; rec.zIndex = topZ; topPanelId = rec.id;
    for (const p of panels.values()) {
      if (p.rootEl?.classList?.toggle) p.rootEl.classList.toggle('ft-pframe-focused', p.id === rec.id);
    }
    if (rec.rootEl?.style) rec.rootEl.style.zIndex = String(topZ);
    if (typeof rec.onFocus === 'function') rec.onFocus(rec.id, topZ);
    return topZ;
  }

  function clampPanelCoords(left, top, width, height) {
    const vw = Number(windowObj?.innerWidth || 1280), vh = Number(windowObj?.innerHeight || 800);
    const maxLeft = Math.max(edgeMarginPx, vw - Math.min(Math.max(80, width || 240), vw - edgeMarginPx * 2) - edgeMarginPx);
    const maxTop = Math.max(minTopPx, vh - Math.min(Math.max(44, height || 80), 120) - edgeMarginPx);
    return { left: Math.round(Math.max(edgeMarginPx, Math.min(maxLeft, left))), top: Math.round(Math.max(minTopPx, Math.min(maxTop, top))) };
  }

  function setPanelPosition(id, left, top, { markDragged = false } = {}) {
    const rec = panels.get(String(id));
    if (!rec || !rec.rootEl?.style) return null;
    const rect = typeof rec.rootEl.getBoundingClientRect === 'function' ? rec.rootEl.getBoundingClientRect() : null;
    const c = clampPanelCoords(left, top, rec.width || rect?.width || 280, rec.height || rect?.height || 200);
    rec.rootEl.style.left = `${c.left}px`; rec.rootEl.style.top = `${c.top}px`;
    rec.rootEl.style.right = 'auto'; rec.rootEl.style.bottom = 'auto';
    rec.rootEl.style.transform = 'none';
    rec.left = c.left; rec.top = c.top;
    if (markDragged) rec.userDragged = true;
    return c;
  }

  function setPanelSize(id, width, height, { markResized = false } = {}) {
    return applyClampedPanelSize(panels.get(String(id)), width, height, { windowObj, minTopPx, edgeMarginPx, markResized });
  }

  function setPanelCollapsed(id, nextCollapsed, { persist = true } = {}) {
    const res = applyPanelCollapsedState(panels.get(String(id)), nextCollapsed);
    if (persist) layoutStore.save(panels);
    return res;
  }

  function registerPanel(id, rootEl, options = {}) {
    if (disposed || !id || !rootEl) return () => {};
    const { dragHandleEl = null, injectHeaderControls = false } = options;
    const key = String(id);
    if (panels.has(key)) unregisterPanel(key);
    topZ += 1; if (rootEl.style) rootEl.style.zIndex = String(topZ);
    const rec = createPanelRecord(key, rootEl, topZ, options);
    panels.set(key, rec); topPanelId = key;

    const onDown = () => { bringToFront(key); };
    if (typeof rootEl.addEventListener === 'function') {
      rootEl.addEventListener('pointerdown', onDown, true);
      rec.cleanupFns.push(() => rootEl.removeEventListener('pointerdown', onDown, true));
    }
    const cleanDrag = bindPanelHeaderDrag(rec, {
      windowObj,
      onBringToFront: () => bringToFront(key),
      onMoveTo: (left, top) => setPanelPosition(key, left, top, { markDragged: true }),
      onCommitLayout: () => layoutStore.save(panels),
    });
    if (cleanDrag) rec.cleanupFns.push(cleanDrag);
    if (rec.allowCollapse && dragHandleEl && typeof dragHandleEl.addEventListener === 'function') {
      const onDbl = (ev) => { if (!isInteractiveControlElement(ev?.target)) setPanelCollapsed(key, !rec.collapsed); };
      dragHandleEl.addEventListener('dblclick', onDbl);
      rec.cleanupFns.push(() => dragHandleEl.removeEventListener('dblclick', onDbl));
    }
    const cleanGrip = attachBottomRightResizeGrip(rec, {
      windowObj,
      onBringToFront: () => bringToFront(key),
      onEnsureLeftTop: (l, t) => setPanelPosition(key, l, t, { markDragged: true }),
      onResizeTo: (w, h) => setPanelSize(key, w, h, { markResized: true }),
      onCommitLayout: () => layoutStore.save(panels),
    });
    if (cleanGrip) rec.cleanupFns.push(cleanGrip);

    if (injectHeaderControls && rootEl?.dataset?.ftPanelFrame !== '1') {
      const cleanControls = attachPanelHeaderControls(rec, {
        windowObj,
        onToggleCollapse: () => setPanelCollapsed(key, !rec.collapsed),
        onResetLayout: () => resetPanelLayout(key),
      });
      if (cleanControls) rec.cleanupFns.push(cleanControls);
    }

    const saved = layoutStore.load()[key];
    if (saved && typeof saved === 'object') {
      if (Number.isFinite(saved.left) && Number.isFinite(saved.top)) setPanelPosition(key, saved.left, saved.top, { markDragged: true });
      if (Number.isFinite(saved.width) && Number.isFinite(saved.height)) setPanelSize(key, saved.width, saved.height, { markResized: true });
      if (saved.collapsed === true && rec.allowCollapse) setPanelCollapsed(key, true, { persist: false });
    }
    if (allPanelsHidden && rec.rootEl?.style) {
      rec.savedHiddenDisplay = rec.rootEl.style.display || '';
      rec.rootEl.style.display = 'none';
    }
    return () => unregisterPanel(key);
  }

  function syncNonOverlappingDock(inspectorId, statsId, { gapPx = 8, fallbackTopPx = 72 } = {}) {
    const insp = panels.get(String(inspectorId)), stats = panels.get(String(statsId));
    if (!insp?.rootEl?.style || insp.userDragged) return null;
    let nextTop = Math.max(minTopPx, Math.round(Number(fallbackTopPx) || 72));
    if (stats?.rootEl && stats.rootEl.style?.display !== 'none') {
      const sRect = typeof stats.rootEl.getBoundingClientRect === 'function' ? stats.rootEl.getBoundingClientRect() : null;
      nextTop = Math.max(nextTop, Math.ceil((sRect && sRect.height > 0 ? sRect.bottom : (parseFloat(stats.rootEl.style?.top) || 10) + 58) + gapPx));
    }
    const clampedTop = Math.min(nextTop, Math.max(minTopPx, Number(windowObj?.innerHeight || 800) - 200));
    insp.rootEl.style.top = `${clampedTop}px`;
    if (!insp.userResized && !insp.collapsed) insp.rootEl.style.maxHeight = `calc(100vh - ${clampedTop + 12}px)`;
    insp.top = clampedTop;
    return clampedTop;
  }

  function resetPanelLayout(id, { persist = true } = {}) {
    const rec = panels.get(String(id));
    if (!rec) return false;
    rec.userDragged = false; rec.userResized = false; rec.left = null; rec.top = null; rec.width = null; rec.height = null;
    if (rec.collapsed) setPanelCollapsed(id, false, { persist: false });
    if (rec.rootEl?.style) Object.assign(rec.rootEl.style, rec.defaultStyle);
    if (persist) layoutStore.save(panels);
    return true;
  }

  function resetLayout() {
    layoutStore.clear();
    for (const id of panels.keys()) resetPanelLayout(id, { persist: false });
    return true;
  }

  function setAllPanelsHidden(nextHidden) {
    const wantHidden = Boolean(nextHidden);
    if (wantHidden === allPanelsHidden) return allPanelsHidden;
    allPanelsHidden = wantHidden;
    applyAllPanelsVisibility(panels, allPanelsHidden);
    for (const listener of hiddenChangeListeners) listener(allPanelsHidden);
    return allPanelsHidden;
  }

  function toggleAllPanelsHidden() { return setAllPanelsHidden(!allPanelsHidden); }

  function unregisterPanel(id) {
    const rec = panels.get(String(id));
    if (!rec) return false;
    for (let i = 0; i < rec.cleanupFns.length; i += 1) rec.cleanupFns[i]();
    rec.cleanupFns.length = 0; panels.delete(String(id));
    if (topPanelId === rec.id) topPanelId = null;
    return true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const id of Array.from(panels.keys())) unregisterPanel(id);
    panels.clear(); hiddenChangeListeners.clear(); topPanelId = null;
  }

  return {
    get topZ() { return topZ; }, get topPanelId() { return topPanelId; }, get panelCount() { return panels.size; },
    get allPanelsHidden() { return allPanelsHidden; },
    getPanelState: (id) => {
      const r = panels.get(String(id));
      return r ? { id: r.id, zIndex: r.zIndex, left: r.left, top: r.top, width: r.width, height: r.height, collapsed: r.collapsed, userDragged: r.userDragged, userResized: r.userResized, hasResizeHandle: Boolean(r.resizeHandleEl) } : null;
    },
    registerPanel, unregisterPanel, bringToFront, setPanelPosition, setPanelSize, setPanelCollapsed,
    togglePanelCollapsed: (id) => { const r = panels.get(String(id)); return r ? setPanelCollapsed(id, !r.collapsed) : false; },
    setAllPanelsHidden, toggleAllPanelsHidden,
    onAllPanelsHiddenChange: (cb) => { if (typeof cb === 'function') hiddenChangeListeners.add(cb); return () => hiddenChangeListeners.delete(cb); },
    syncNonOverlappingDock, resetPanelLayout, resetLayout, dispose,
  };
}
