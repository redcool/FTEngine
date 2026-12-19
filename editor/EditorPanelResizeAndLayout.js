// EditorPanelResizeAndLayout.js — FTEditor 2.0 面板右下角自由缩放、双击标题栏折叠与 localStorage 布局持久化子单元（FTEngine v0.6.7.0 · <= 210L）。
// 严格位于 FTEngine/editor/ 内，正式发包 0 B 物理剥离；零循环依赖，供 EditorPanelWindowManager 组合调用。

function resolveDoc(rootEl, windowObj) {
  return rootEl?.ownerDocument || windowObj?.document || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
}

/**
 * 创建面板布局持久化存储辅助（安全兜底隐私模式/配额异常，零空 catch）。
 */
export function createPanelLayoutStore({ windowObj = null, storage = null, storageKey = 'ft_editor_panel_layout_v1', persistLayout = true } = {}) {
  const resolveStorage = () => {
    if (!persistLayout) return null;
    if (storage) return storage;
    try { return windowObj?.localStorage || null; } catch (err) {
      if (typeof console !== 'undefined' && console.debug) console.debug('[FTEditor] localStorage 不可用:', err?.message || err);
      return null;
    }
  };

  function load() {
    const store = resolveStorage();
    if (!store || typeof store.getItem !== 'function') return {};
    try {
      const raw = store.getItem(storageKey);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (err) {
      if (typeof console !== 'undefined' && console.debug) console.debug('[FTEditor] 读取面板布局失败:', err?.message || err);
      return {};
    }
  }

  function save(panels) {
    const store = resolveStorage();
    if (!store || typeof store.setItem !== 'function') return false;
    const data = load();
    for (const [id, rec] of panels.entries()) {
      const entry = {};
      if (rec.userDragged && Number.isFinite(rec.left) && Number.isFinite(rec.top)) { entry.left = rec.left; entry.top = rec.top; }
      if (rec.userResized && Number.isFinite(rec.width) && Number.isFinite(rec.height)) { entry.width = rec.width; entry.height = rec.height; }
      if (rec.collapsed) entry.collapsed = true;
      if (Object.keys(entry).length > 0) data[id] = entry; else delete data[id];
    }
    try { store.setItem(storageKey, JSON.stringify(data)); return true; } catch (err) {
      if (typeof console !== 'undefined' && console.debug) console.debug('[FTEditor] 持久化面板布局失败:', err?.message || err);
      return false;
    }
  }

  function clear() {
    const store = resolveStorage();
    if (!store || typeof store.removeItem !== 'function') return false;
    try { store.removeItem(storageKey); return true; } catch (err) {
      if (typeof console !== 'undefined' && console.debug) console.debug('[FTEditor] 清除面板布局失败:', err?.message || err);
      return false;
    }
  }

  return { load, save, clear };
}

/**
 * 钳制并应用面板宽高尺寸（右下角缩放）。
 */
export function applyClampedPanelSize(rec, width, height, { windowObj = null, minTopPx = 46, edgeMarginPx = 8, markResized = false } = {}) {
  if (!rec?.rootEl?.style) return null;
  const vw = Number(windowObj?.innerWidth || 1280);
  const vh = Number(windowObj?.innerHeight || 800);
  const rect = typeof rec.rootEl.getBoundingClientRect === 'function' ? rec.rootEl.getBoundingClientRect() : null;
  const curLeft = Number.isFinite(rec.left) ? rec.left : (rect?.left ?? edgeMarginPx);
  const curTop = Number.isFinite(rec.top) ? rec.top : (rect?.top ?? minTopPx);
  const maxAvailW = Math.max(rec.minWidth, Math.min(rec.maxWidth, vw - curLeft - edgeMarginPx));
  const maxAvailH = Math.max(rec.minHeight, Math.min(rec.maxHeight, vh - curTop - edgeMarginPx));
  const nextW = Math.round(Math.max(rec.minWidth, Math.min(maxAvailW, Number(width) || rec.minWidth)));
  const nextH = Math.round(Math.max(rec.minHeight, Math.min(maxAvailH, Number(height) || rec.minHeight)));
  rec.rootEl.style.width = `${nextW}px`;
  if (!rec.collapsed) { rec.rootEl.style.height = `${nextH}px`; rec.rootEl.style.maxHeight = 'none'; }
  rec.width = nextW; rec.height = nextH;
  if (markResized) rec.userResized = true;
  if (typeof rec.onResize === 'function') rec.onResize(nextW, nextH);
  return { width: nextW, height: nextH };
}

/**
 * 切换面板折叠态（隐藏主体、收起为标题栏胶囊，隐藏右下角缩放控点）。
 */
export function applyPanelCollapsedState(rec, nextCollapsed) {
  if (!rec || !rec.allowCollapse) return false;
  rec.collapsed = Boolean(nextCollapsed);
  if (rec.rootEl?.setAttribute) rec.rootEl.setAttribute('data-ft-panel-collapsed', rec.collapsed ? '1' : '0');
  if (rec.bodyEl?.style) {
    if (rec.collapsed) {
      if (rec.bodyEl.style.display && rec.bodyEl.style.display !== 'none') rec.savedBodyDisplay = rec.bodyEl.style.display;
      rec.bodyEl.style.display = 'none';
    } else {
      rec.bodyEl.style.display = rec.savedBodyDisplay || '';
    }
  }
  if (rec.rootEl?.style) {
    if (rec.collapsed) rec.rootEl.style.height = 'auto';
    else if (rec.userResized && Number.isFinite(rec.height)) { rec.rootEl.style.height = `${rec.height}px`; rec.rootEl.style.maxHeight = 'none'; }
    else { rec.rootEl.style.height = rec.defaultStyle.height; rec.rootEl.style.maxHeight = rec.defaultStyle.maxHeight; }
  }
  if (rec.resizeHandleEl?.style) rec.resizeHandleEl.style.display = rec.collapsed ? 'none' : 'block';
  if (typeof rec.onCollapseChange === 'function') rec.onCollapseChange(rec.collapsed);
  return rec.collapsed;
}

/**
 * 为面板注入右下角缩放控点并绑定 pointer 拖拽缩放监听，返回清理函数。
 */
export function attachBottomRightResizeGrip(rec, { windowObj = null, onBringToFront, onEnsureLeftTop, onResizeTo, onCommitLayout } = {}) {
  const rootEl = rec?.rootEl;
  const docObj = resolveDoc(rootEl, windowObj);
  if (!rec?.allowResize || !docObj || typeof docObj.createElement !== 'function' || typeof rootEl?.appendChild !== 'function') return null;

  const grip = docObj.createElement('div');
  grip.setAttribute('data-ft-panel-resize-handle', '1');
  grip.setAttribute('data-ft-panel-resize-id', rec.id);
  grip.title = '拖拽右下角自由缩放面板大小';
  Object.assign(grip.style, {
    position: 'absolute', right: '0px', bottom: '0px', width: '15px', height: '15px',
    cursor: 'nwse-resize', zIndex: '6', userSelect: 'none', touchAction: 'none',
    background: 'linear-gradient(135deg, transparent 42%, rgba(148,163,184,0.55) 42%, rgba(148,163,184,0.55) 54%, transparent 54%, transparent 68%, rgba(56,189,248,0.85) 68%, rgba(56,189,248,0.85) 80%, transparent 80%)',
    borderBottomRightRadius: '6px',
  });

  const onDown = (ev) => {
    if (!ev || (ev.button !== undefined && ev.button !== 0)) return;
    onBringToFront?.();
    const rect = typeof rootEl.getBoundingClientRect === 'function'
      ? rootEl.getBoundingClientRect()
      : { left: parseFloat(rootEl.style?.left) || 10, top: parseFloat(rootEl.style?.top) || 60, width: parseFloat(rootEl.style?.width) || 280, height: parseFloat(rootEl.style?.height) || 320 };
    if (rootEl.style?.right && rootEl.style.right !== 'auto' && Number.isFinite(rect.left) && Number.isFinite(rect.top)) {
      onEnsureLeftTop?.(rect.left, rect.top);
    }
    rec.resizing = true;
    rec.resizeStartX = Number(ev.clientX) || 0; rec.resizeStartY = Number(ev.clientY) || 0;
    rec.resizeStartW = rect.width || parseFloat(rootEl.style?.width) || rec.minWidth;
    rec.resizeStartH = rect.height || parseFloat(rootEl.style?.height) || rec.minHeight;
    ev.preventDefault?.(); ev.stopPropagation?.();
  };
  const onMove = (ev) => {
    if (!rec.resizing || !ev) return;
    onResizeTo?.(rec.resizeStartW + ((Number(ev.clientX) || 0) - rec.resizeStartX), rec.resizeStartH + ((Number(ev.clientY) || 0) - rec.resizeStartY));
  };
  const onUp = () => { if (!rec.resizing) return; rec.resizing = false; onCommitLayout?.(); };

  grip.addEventListener('pointerdown', onDown);
  rootEl.appendChild(grip);
  rec.resizeHandleEl = grip;
  if (windowObj && typeof windowObj.addEventListener === 'function') {
    windowObj.addEventListener('pointermove', onMove);
    windowObj.addEventListener('pointerup', onUp);
  }
  return () => {
    grip.removeEventListener('pointerdown', onDown);
    if (grip.parentNode) grip.parentNode.removeChild(grip);
    if (windowObj && typeof windowObj.removeEventListener === 'function') {
      windowObj.removeEventListener('pointermove', onMove);
      windowObj.removeEventListener('pointerup', onUp);
    }
    rec.resizeHandleEl = null;
  };
}
