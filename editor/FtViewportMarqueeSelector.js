// FtViewportMarqueeSelector.js — Unity 风格左键拖拽矩形框选独立零件（零 Three.js 硬依赖 / 可独立单测 · <=135L）。
// 仅在未按 Alt、未命中 Gizmo 的空白处左键拖拽超过 6px 时激活，框选结束后自动投影筛选屏幕矩形内的全部候选实体。

import { projectWorldToScreenPx } from './GizmoAxisPicker.js';

/** 纯数学框选筛选：返回世界坐标投影落在 [minX..maxX, minY..maxY] 矩形内的所有候选物体。 */
export function selectCandidatesInMarqueeRect(candidates, rectPx, cameraPose = null, viewportWidth = 0, viewportHeight = 0) {
  if (!Array.isArray(candidates) || !rectPx) return [];
  const minX = Math.min(rectPx.x0, rectPx.x1);
  const maxX = Math.max(rectPx.x0, rectPx.x1);
  const minY = Math.min(rectPx.y0, rectPx.y1);
  const maxY = Math.max(rectPx.y0, rectPx.y1);
  const matched = [];
  for (const item of candidates) {
    if (!item) continue;
    let sx = null, sy = null;
    if (Number.isFinite(item.screenX) && Number.isFinite(item.screenY)) {
      sx = item.screenX; sy = item.screenY;
    } else if (item.position && cameraPose) {
      const p = Array.isArray(item.position)
        ? { x: item.position[0], y: item.position[1], z: item.position[2] }
        : item.position;
      const screenPos = projectWorldToScreenPx(p, cameraPose, viewportWidth, viewportHeight);
      if (screenPos && screenPos.visible) { sx = screenPos.x; sy = screenPos.y; }
    }
    if (sx != null && sy != null && sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) {
      matched.push(item);
    }
  }
  return matched;
}

/** 创建视口左键拖拽矩形框选控件（自动避让 Alt 相机操作与 Gizmo 拖拽）。 */
export function createFtViewportMarqueeSelector({
  eventTarget,
  container = typeof document !== 'undefined' ? document.body : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  isBlocked = () => false,
  getCameraPose = () => null,
  getCandidates = () => [],
  onMarqueeSelect = null,
} = {}) {
  const documentObject = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let boxElement = null;
  let drag = null;
  let disposed = false;

  if (documentObject && container) {
    boxElement = documentObject.createElement('div');
    boxElement.style.cssText = 'position:fixed;display:none;pointer-events:none;z-index:19200;border:1px solid rgba(56,189,248,0.92);background:rgba(14,165,233,0.18);border-radius:2px;box-shadow:inset 0 0 0 1px rgba(255,255,255,0.18);';
    container.appendChild(boxElement);
  }

  function hideBox() {
    if (boxElement) boxElement.style.display = 'none';
  }

  function handlePointerDown(event) {
    if (disposed || !eventTarget || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || isBlocked()) return;
    const rect = eventTarget.getBoundingClientRect();
    drag = {
      pointerId: event.pointerId,
      rect,
      startClientX: event.clientX,
      startClientY: event.clientY,
      curClientX: event.clientX,
      curClientY: event.clientY,
      active: false,
    };
  }

  function handlePointerMove(event) {
    if (disposed || !drag) return;
    if (isBlocked()) { drag = null; hideBox(); return; }
    drag.curClientX = event.clientX;
    drag.curClientY = event.clientY;
    const dist = Math.hypot(drag.curClientX - drag.startClientX, drag.curClientY - drag.startClientY);
    if (!drag.active && dist >= 7) drag.active = true;
    if (drag.active && boxElement) {
      const left = Math.min(drag.startClientX, drag.curClientX);
      const top = Math.min(drag.startClientY, drag.curClientY);
      const width = Math.abs(drag.curClientX - drag.startClientX);
      const height = Math.abs(drag.curClientY - drag.startClientY);
      boxElement.style.display = 'block';
      boxElement.style.left = `${left}px`;
      boxElement.style.top = `${top}px`;
      boxElement.style.width = `${width}px`;
      boxElement.style.height = `${height}px`;
    }
  }

  function handlePointerUp(event) {
    if (disposed || !drag) return;
    const finished = drag;
    drag = null;
    hideBox();
    if (!finished.active) return;
    const camPose = getCameraPose();
    if (!camPose) return;
    const rectPx = {
      x0: finished.startClientX - finished.rect.left,
      y0: finished.startClientY - finished.rect.top,
      x1: event.clientX - finished.rect.left,
      y1: event.clientY - finished.rect.top,
    };
    const matched = selectCandidatesInMarqueeRect(
      getCandidates(),
      rectPx,
      camPose,
      Math.max(1, finished.rect.width),
      Math.max(1, finished.rect.height)
    );
    onMarqueeSelect?.(matched, rectPx);
  }

  eventTarget?.addEventListener?.('pointerdown', handlePointerDown);
  windowObject?.addEventListener?.('pointermove', handlePointerMove);
  windowObject?.addEventListener?.('pointerup', handlePointerUp);

  return {
    get isSelecting() { return Boolean(drag?.active); },
    dispose() {
      if (disposed) return;
      disposed = true;
      drag = null;
      eventTarget?.removeEventListener?.('pointerdown', handlePointerDown);
      windowObject?.removeEventListener?.('pointermove', handlePointerMove);
      windowObject?.removeEventListener?.('pointerup', handlePointerUp);
      boxElement?.remove?.();
      boxElement = null;
    },
  };
}
