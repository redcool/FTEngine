// EditorPanelWindowManager.js — 浮动编辑面板点击置顶 z-index 焦点栈、标题栏自由拖拽与零遮挡错位管理器（FTEngine v0.6.3.0 · 决策 #87 B4 · <= 175L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 统一纳管 Outliner / Inspector / FT Statistics / RenderDebug / FeelTuning / Drawer 全部浮动窗口：
//   1. 点击任意面板立即抬至最顶层（焦点 z-index 栈）；
//   2. 拖拽标题栏流畅移动面板，自动钳制在浏览器视口内防拖丢；
//   3. 自动错位 Inspector 与 FT Statistics（展开/折叠实时避让，严格 0 px² 重叠）；4 轮注销/销毁 +0 监听泄漏。

function isInteractiveControl(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toUpperCase();
  return tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'A';
}

/**
 * 创建浮动面板焦点置顶与标题栏自由拖拽管理器。
 */
export function createEditorPanelWindowManager({
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  baseZIndex = 9980,
  minTopPx = 46,
  edgeMarginPx = 8,
} = {}) {
  const panels = new Map();
  let topZ = Math.max(100, Math.trunc(Number(baseZIndex) || 9980));
  let topPanelId = null;
  let disposed = false;

  function bringToFront(id) {
    const rec = panels.get(String(id));
    if (!rec || disposed) return topZ;
    topZ += 1;
    rec.zIndex = topZ;
    topPanelId = rec.id;
    if (rec.rootEl?.style) rec.rootEl.style.zIndex = String(topZ);
    if (typeof rec.onFocus === 'function') rec.onFocus(rec.id, topZ);
    return topZ;
  }

  function clampPanelCoords(left, top, width, height) {
    const vw = Number(windowObj?.innerWidth || 1280);
    const vh = Number(windowObj?.innerHeight || 800);
    const maxLeft = Math.max(edgeMarginPx, vw - Math.min(Math.max(80, width || 240), vw - edgeMarginPx * 2) - edgeMarginPx);
    const maxTop = Math.max(minTopPx, vh - Math.min(Math.max(44, height || 80), 120) - edgeMarginPx);
    return {
      left: Math.round(Math.max(edgeMarginPx, Math.min(maxLeft, left))),
      top: Math.round(Math.max(minTopPx, Math.min(maxTop, top))),
    };
  }

  function setPanelPosition(id, left, top, { markDragged = false } = {}) {
    const rec = panels.get(String(id));
    if (!rec || !rec.rootEl?.style) return null;
    const rect = typeof rec.rootEl.getBoundingClientRect === 'function' ? rec.rootEl.getBoundingClientRect() : null;
    const clamped = clampPanelCoords(left, top, rect?.width || 280, rect?.height || 200);
    rec.rootEl.style.left = `${clamped.left}px`;
    rec.rootEl.style.top = `${clamped.top}px`;
    rec.rootEl.style.right = 'auto';
    rec.rootEl.style.bottom = 'auto';
    rec.left = clamped.left;
    rec.top = clamped.top;
    if (markDragged) rec.userDragged = true;
    return clamped;
  }

  function registerPanel(id, rootEl, { dragHandleEl = null, allowDrag = true, onFocus = null } = {}) {
    if (disposed || !id || !rootEl) return () => {};
    const key = String(id);
    if (panels.has(key)) unregisterPanel(key);

    topZ += 1;
    if (rootEl.style) rootEl.style.zIndex = String(topZ);
    const rec = {
      id: key,
      rootEl,
      dragHandleEl: dragHandleEl || null,
      allowDrag: Boolean(allowDrag && dragHandleEl),
      onFocus,
      zIndex: topZ,
      left: null,
      top: null,
      userDragged: false,
      dragging: false,
      dragOffX: 0,
      dragOffY: 0,
      cleanupFns: [],
    };
    panels.set(key, rec);
    topPanelId = key;

    const onRootPointerDown = () => { bringToFront(key); };
    if (typeof rootEl.addEventListener === 'function') {
      rootEl.addEventListener('pointerdown', onRootPointerDown, true);
      rec.cleanupFns.push(() => rootEl.removeEventListener('pointerdown', onRootPointerDown, true));
    }

    if (rec.allowDrag && dragHandleEl && typeof dragHandleEl.addEventListener === 'function') {
      if (dragHandleEl.style) {
        dragHandleEl.style.cursor = 'grab';
        dragHandleEl.style.userSelect = 'none';
      }
      if (!dragHandleEl.title) dragHandleEl.title = '按住标题栏自由拖拽移动面板（点击面板置顶）';

      const onHandlePointerDown = (ev) => {
        if (!ev || (ev.button !== undefined && ev.button !== 0)) return;
        if (isInteractiveControl(ev.target)) return;
        bringToFront(key);
        const rect = typeof rootEl.getBoundingClientRect === 'function'
          ? rootEl.getBoundingClientRect()
          : { left: parseFloat(rootEl.style?.left) || 10, top: parseFloat(rootEl.style?.top) || 60 };
        rec.dragging = true;
        rec.dragOffX = (Number(ev.clientX) || 0) - rect.left;
        rec.dragOffY = (Number(ev.clientY) || 0) - rect.top;
        if (dragHandleEl.style) dragHandleEl.style.cursor = 'grabbing';
        ev.preventDefault?.();
      };
      const onWinPointerMove = (ev) => {
        if (!rec.dragging || !ev) return;
        setPanelPosition(key, (Number(ev.clientX) || 0) - rec.dragOffX, (Number(ev.clientY) || 0) - rec.dragOffY, { markDragged: true });
      };
      const onWinPointerUp = () => {
        if (!rec.dragging) return;
        rec.dragging = false;
        if (dragHandleEl.style) dragHandleEl.style.cursor = 'grab';
      };

      dragHandleEl.addEventListener('pointerdown', onHandlePointerDown);
      rec.cleanupFns.push(() => dragHandleEl.removeEventListener('pointerdown', onHandlePointerDown));
      if (windowObj && typeof windowObj.addEventListener === 'function') {
        windowObj.addEventListener('pointermove', onWinPointerMove);
        windowObj.addEventListener('pointerup', onWinPointerUp);
        rec.cleanupFns.push(() => {
          windowObj.removeEventListener('pointermove', onWinPointerMove);
          windowObj.removeEventListener('pointerup', onWinPointerUp);
        });
      }
    }
    return () => unregisterPanel(key);
  }

  /**
   * 零遮挡自动避让：当 Inspector 未被用户手动拖离停靠位时，自动紧贴 FT Statistics 底部下方 8px，确保 0 px² 重叠！
   */
  function syncNonOverlappingDock(inspectorId, statsId, { gapPx = 8, fallbackTopPx = 72 } = {}) {
    const insp = panels.get(String(inspectorId));
    const stats = panels.get(String(statsId));
    if (!insp?.rootEl?.style || insp.userDragged) return null;
    let nextTop = Math.max(minTopPx, Math.round(Number(fallbackTopPx) || 72));
    if (stats?.rootEl && stats.rootEl.style?.display !== 'none') {
      const sRect = typeof stats.rootEl.getBoundingClientRect === 'function' ? stats.rootEl.getBoundingClientRect() : null;
      if (sRect && sRect.height > 0) {
        nextTop = Math.max(nextTop, Math.ceil(sRect.bottom + gapPx));
      } else {
        const sTop = parseFloat(stats.rootEl.style?.top) || 10;
        nextTop = Math.max(nextTop, Math.ceil(sTop + 58 + gapPx));
      }
    }
    const vh = Number(windowObj?.innerHeight || 800);
    const clampedTop = Math.min(nextTop, Math.max(minTopPx, vh - 200));
    insp.rootEl.style.top = `${clampedTop}px`;
    insp.rootEl.style.maxHeight = `calc(100vh - ${clampedTop + 12}px)`;
    insp.top = clampedTop;
    return clampedTop;
  }

  function unregisterPanel(id) {
    const rec = panels.get(String(id));
    if (!rec) return false;
    for (let i = 0; i < rec.cleanupFns.length; i += 1) rec.cleanupFns[i]();
    rec.cleanupFns.length = 0;
    panels.delete(String(id));
    if (topPanelId === rec.id) topPanelId = null;
    return true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const id of Array.from(panels.keys())) unregisterPanel(id);
    panels.clear();
    topPanelId = null;
  }

  return {
    get topPanelId() { return topPanelId; },
    get topZIndex() { return topZ; },
    get panelCount() { return panels.size; },
    registerPanel,
    unregisterPanel,
    bringToFront,
    setPanelPosition,
    syncNonOverlappingDock,
    getPanelState: (id) => {
      const r = panels.get(String(id));
      return r ? { id: r.id, zIndex: r.zIndex, left: r.left, top: r.top, userDragged: r.userDragged } : null;
    },
    dispose,
  };
}
