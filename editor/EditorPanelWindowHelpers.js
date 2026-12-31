// EditorPanelWindowHelpers.js — 浮动面板拖拽、标题栏折叠/还原按钮注入与全局显隐辅助（FTEngine v1.0.6.0 · <=130L）。
// 严格位于 FTEngine/editor/ 内，正式发包 0 B 物理剥离；供 EditorPanelWindowManager 组合调用。

export function createPanelRecord(key, rootEl, topZ, options) {
  const {
    dragHandleEl = null, bodyEl = null, allowDrag = true, allowResize = true, allowCollapse = true,
    minWidth = 220, minHeight = 140, maxWidth = 860, maxHeight = 960,
    onFocus = null, onResize = null, onCollapseChange = null,
  } = options;
  return {
    id: key, rootEl, dragHandleEl, bodyEl, resizeHandleEl: null,
    allowDrag: Boolean(allowDrag && dragHandleEl), allowResize: Boolean(allowResize),
    allowCollapse: Boolean(allowCollapse && dragHandleEl && bodyEl),
    minWidth: Math.max(160, Math.trunc(Number(minWidth) || 220)),
    minHeight: Math.max(96, Math.trunc(Number(minHeight) || 140)),
    maxWidth: Math.max(320, Math.trunc(Number(maxWidth) || 860)),
    maxHeight: Math.max(240, Math.trunc(Number(maxHeight) || 960)),
    onFocus, onResize, onCollapseChange, zIndex: topZ, left: null, top: null, width: null, height: null,
    collapsed: false, savedBodyDisplay: bodyEl?.style?.display || '', savedHiddenDisplay: null,
    defaultStyle: {
      left: rootEl.style?.left ?? '', top: rootEl.style?.top ?? '', right: rootEl.style?.right ?? '',
      bottom: rootEl.style?.bottom ?? '', width: rootEl.style?.width ?? '', height: rootEl.style?.height ?? '',
      maxHeight: rootEl.style?.maxHeight ?? '', transform: rootEl.style?.transform ?? '',
    },
    userDragged: false, userResized: false, dragging: false, resizing: false,
    dragOffX: 0, dragOffY: 0, resizeStartX: 0, resizeStartY: 0, resizeStartW: 0, resizeStartH: 0, cleanupFns: [],
  };
}

export function isInteractiveControlElement(target) {
  if (!target || typeof target !== 'object') return false;
  const tagName = String(target.tagName || '').toUpperCase();
  return tagName === 'BUTTON' || tagName === 'INPUT' || tagName === 'SELECT' || tagName === 'TEXTAREA' || tagName === 'A';
}

export function bindPanelHeaderDrag(record, { windowObj = null, onBringToFront, onMoveTo, onCommitLayout } = {}) {
  const { rootEl, dragHandleEl } = record;
  if (!record.allowDrag || !dragHandleEl || typeof dragHandleEl.addEventListener !== 'function') return null;
  if (dragHandleEl.style) {
    dragHandleEl.style.cursor = 'grab';
    dragHandleEl.style.userSelect = 'none';
  }
  if (!dragHandleEl.title) dragHandleEl.title = '按住标题栏拖拽移动 · 双击折叠/展开（点击置顶）';

  const handleHeaderPointerDown = (event) => {
    if (!event || (event.button !== undefined && event.button !== 0) || isInteractiveControlElement(event.target)) return;
    onBringToFront?.();
    const rect = typeof rootEl.getBoundingClientRect === 'function'
      ? rootEl.getBoundingClientRect()
      : { left: parseFloat(rootEl.style?.left) || 10, top: parseFloat(rootEl.style?.top) || 60 };
    record.dragging = true;
    record.dragOffX = (Number(event.clientX) || 0) - rect.left;
    record.dragOffY = (Number(event.clientY) || 0) - rect.top;
    if (dragHandleEl.style) dragHandleEl.style.cursor = 'grabbing';
    event.preventDefault?.();
  };
  const handleWindowPointerMove = (event) => {
    if (!record.dragging || !event) return;
    onMoveTo?.((Number(event.clientX) || 0) - record.dragOffX, (Number(event.clientY) || 0) - record.dragOffY);
  };
  const handleWindowPointerUp = () => {
    if (!record.dragging) return;
    record.dragging = false;
    if (dragHandleEl.style) dragHandleEl.style.cursor = 'grab';
    onCommitLayout?.();
  };

  dragHandleEl.addEventListener('pointerdown', handleHeaderPointerDown);
  if (windowObj && typeof windowObj.addEventListener === 'function') {
    windowObj.addEventListener('pointermove', handleWindowPointerMove);
    windowObj.addEventListener('pointerup', handleWindowPointerUp);
  }
  return () => {
    dragHandleEl.removeEventListener('pointerdown', handleHeaderPointerDown);
    if (windowObj && typeof windowObj.removeEventListener === 'function') {
      windowObj.removeEventListener('pointermove', handleWindowPointerMove);
      windowObj.removeEventListener('pointerup', handleWindowPointerUp);
    }
  };
}

export function attachPanelHeaderControls(record, { windowObj = null, onToggleCollapse, onResetLayout } = {}) {
  const { rootEl, dragHandleEl } = record;
  const documentObject = rootEl?.ownerDocument || windowObj?.document || null;
  if (!dragHandleEl || !documentObject || typeof documentObject.createElement !== 'function') return null;

  // 若面板已由 FtPanelFrame 渲染原生 [▾][↺][×]，直接复用绝不重复拼装第二套按钮
  if (rootEl?.dataset?.ftPanelFrame === '1') return () => {};

  const controlsGroup = documentObject.createElement('span');
  controlsGroup.style.cssText = 'display:inline-flex;align-items:center;gap:3px;margin-left:auto;';
  const createMiniButton = (label, title, onClick) => {
    const button = documentObject.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = title;
    button.style.cssText = 'cursor:pointer;width:22px;height:22px;padding:0;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,0.16));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font-size:11px;line-height:1;';
    button.addEventListener('click', (event) => { event.stopPropagation(); onClick(button); });
    return button;
  };
  if (record.allowCollapse) {
    controlsGroup.appendChild(createMiniButton('▾', '折叠 / 展开面板', (button) => {
      const collapsed = Boolean(onToggleCollapse?.());
      button.textContent = collapsed ? '▸' : '▾';
    }));
  }
  controlsGroup.appendChild(createMiniButton('↺', '还原该面板默认位置与尺寸', () => onResetLayout?.()));
  dragHandleEl.appendChild(controlsGroup);
  return () => controlsGroup.remove?.();
}

export function applyAllPanelsVisibility(panelsMap, wantHidden) {
  for (const record of panelsMap.values()) {
    if (!record.rootEl?.style) continue;
    if (wantHidden) {
      record.savedHiddenDisplay = record.rootEl.style.display;
      record.rootEl.style.display = 'none';
    } else if (record.savedHiddenDisplay !== null) {
      record.rootEl.style.display = record.savedHiddenDisplay;
      record.savedHiddenDisplay = null;
    }
  }
}
