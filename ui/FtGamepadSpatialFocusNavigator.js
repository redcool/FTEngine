// FtGamepadSpatialFocusNavigator.js — 2D 空间几何最近邻手柄/键盘焦点导航引擎（<=240L · 0 依赖 editor/ · 0 innerHTML · 4 轮 +0/+0）。
// 方向锥角 + 主轴/正交距离加权评分，支持容器焦点记忆、可选回绕、左摇杆/十字键防连跳节流与 A/B 确认取消路由。

export const FT_FOCUS_DIRECTIONS = Object.freeze({ UP: 'up', DOWN: 'down', LEFT: 'left', RIGHT: 'right' });
const DIRECTION_VECTORS = Object.freeze({ up: { dx: 0, dy: -1 }, down: { dx: 0, dy: 1 }, left: { dx: -1, dy: 0 }, right: { dx: 1, dy: 0 } });

function num(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }

function resolveRectCenter(rect) {
  const x = num(rect?.x ?? rect?.left, 0), y = num(rect?.y ?? rect?.top, 0);
  const width = Math.max(0, num(rect?.width, 0)), height = Math.max(0, num(rect?.height, 0));
  return { cx: x + width * 0.5, cy: y + height * 0.5 };
}

/** 计算 2D 空间方向焦点跳转评分（越小越优先；不在目标方向锥角内返回 Infinity）。 */
export function computeSpatialCandidateScore(originRect, targetRect, direction, { minCosCone = 0.25, perpendicularWeight = 2.4 } = {}) {
  const dir = DIRECTION_VECTORS[direction];
  if (!dir) return Infinity;
  const origin = resolveRectCenter(originRect), target = resolveRectCenter(targetRect);
  const vx = target.cx - origin.cx, vy = target.cy - origin.cy;
  const primaryDist = vx * dir.dx + vy * dir.dy;
  if (primaryDist <= 1e-3) return Infinity;
  const euclideanDist = Math.hypot(vx, vy);
  if (euclideanDist <= 1e-3 || (primaryDist / euclideanDist) < minCosCone) return Infinity;
  const perpDist = Math.abs(vx * -dir.dy + vy * dir.dx);
  return primaryDist + perpDist * perpendicularWeight;
}

/** 创建游戏内运行时 2D 空间手柄/键盘焦点导航器（零 editor 依赖，4 轮注册/销毁严格 +0/+0）。 */
export function createFtGamepadSpatialFocusNavigator({
  defaultScopeId = 'default', wrapAround = false, minCosCone = 0.25, perpendicularWeight = 2.4,
  stickDeadzone = 0.45, initialRepeatDelayMs = 240, repeatIntervalMs = 110, focusClassName = 'ft-focus-active',
  onFocusChange = null, onConfirm = null, onCancel = null,
} = {}) {
  const itemsById = new Map();
  const lastFocusedByScope = new Map();
  let activeScopeId = String(defaultScopeId || 'default');
  let focusedId = null, disposed = false;
  let heldDirection = null, lastMoveTimestampMs = -1e9, repeatArmed = false;
  let prevConfirmDown = false, prevCancelDown = false;
  let attachedWindow = null, attachedKeyHandler = null;

  function readItemRect(item) {
    if (typeof item.getRect === 'function') return item.getRect();
    if (item.element && typeof item.element.getBoundingClientRect === 'function') {
      const box = item.element.getBoundingClientRect();
      if ((box.width || 0) > 0 || (box.height || 0) > 0 || !item.rect) return box;
    }
    return item.rect || { x: 0, y: 0, width: 1, height: 1 };
  }

  function applyDomFocusState(item, isFocused) {
    const el = item?.element;
    if (!el) return;
    el.classList?.toggle?.(focusClassName, Boolean(isFocused));
    if (el.dataset) el.dataset.ftFocused = isFocused ? '1' : '0';
    el.setAttribute?.('aria-selected', isFocused ? 'true' : 'false');
    if (isFocused && typeof el.focus === 'function') el.focus();
  }

  function getEnabledScopeItems(scopeId = activeScopeId) {
    const list = [];
    for (const item of itemsById.values()) if (item.scopeId === scopeId && !item.disabled) list.push(item);
    return list;
  }

  function focus(targetId) {
    if (disposed) return null;
    const nextItem = targetId ? itemsById.get(String(targetId)) : null;
    if (!nextItem || nextItem.disabled) return focusedId;
    if (focusedId === nextItem.id) { activeScopeId = nextItem.scopeId; lastFocusedByScope.set(activeScopeId, nextItem.id); return focusedId; }
    const prevItem = focusedId ? itemsById.get(focusedId) : null;
    if (prevItem) { applyDomFocusState(prevItem, false); prevItem.onBlur?.(prevItem); }
    activeScopeId = nextItem.scopeId;
    focusedId = nextItem.id;
    lastFocusedByScope.set(activeScopeId, focusedId);
    applyDomFocusState(nextItem, true);
    nextItem.onFocus?.(nextItem);
    onFocusChange?.({ focusedId, previousId: prevItem?.id || null, scopeId: activeScopeId, item: nextItem });
    return focusedId;
  }

  function unregisterFocusable(id) {
    const key = String(id || ''), existing = itemsById.get(key);
    if (!existing) return false;
    applyDomFocusState(existing, false);
    itemsById.delete(key);
    if (lastFocusedByScope.get(existing.scopeId) === key) lastFocusedByScope.delete(existing.scopeId);
    if (focusedId === key) {
      focusedId = null;
      const fallback = getEnabledScopeItems(activeScopeId)[0];
      if (fallback) focus(fallback.id);
    }
    return true;
  }

  function registerFocusable(spec) {
    if (disposed || !spec || !spec.id) throw new Error('registerFocusable requires a non-empty id');
    const id = String(spec.id), scopeId = String(spec.scopeId || defaultScopeId || 'default');
    const record = {
      id, scopeId, element: spec.element || null, rect: spec.rect || null,
      getRect: typeof spec.getRect === 'function' ? spec.getRect : null,
      disabled: Boolean(spec.disabled), data: spec.data ?? null,
      onFocus: typeof spec.onFocus === 'function' ? spec.onFocus : null,
      onBlur: typeof spec.onBlur === 'function' ? spec.onBlur : null,
      onConfirm: typeof spec.onConfirm === 'function' ? spec.onConfirm : null,
      onCancel: typeof spec.onCancel === 'function' ? spec.onCancel : null,
    };
    itemsById.set(id, record);
    if (!focusedId && scopeId === activeScopeId && !record.disabled) focus(id);
    return () => unregisterFocusable(id);
  }

  function setActiveScope(scopeId) {
    activeScopeId = String(scopeId || defaultScopeId || 'default');
    const remembered = itemsById.get(lastFocusedByScope.get(activeScopeId));
    if (remembered && !remembered.disabled && remembered.scopeId === activeScopeId) return focus(remembered.id);
    const first = getEnabledScopeItems(activeScopeId)[0];
    return first ? focus(first.id) : null;
  }

  function move(direction) {
    if (disposed || !DIRECTION_VECTORS[direction]) return focusedId;
    const candidates = getEnabledScopeItems(activeScopeId);
    if (candidates.length === 0) return null;
    const current = focusedId ? itemsById.get(focusedId) : null;
    if (!current || current.scopeId !== activeScopeId || current.disabled) return focus(candidates[0].id);

    const originRect = readItemRect(current);
    let bestItem = null, bestScore = Infinity;
    for (const candidate of candidates) {
      if (candidate.id === current.id) continue;
      const score = computeSpatialCandidateScore(originRect, readItemRect(candidate), direction, { minCosCone, perpendicularWeight });
      if (score < bestScore) { bestScore = score; bestItem = candidate; }
    }
    if (bestItem) return focus(bestItem.id);
    if (wrapAround && candidates.length > 1) {
      const dir = DIRECTION_VECTORS[direction], originCenter = resolveRectCenter(originRect);
      let wrapItem = null, bestWrapRank = Infinity;
      for (const candidate of candidates) {
        if (candidate.id === current.id) continue;
        const center = resolveRectCenter(readItemRect(candidate));
        const proj = center.cx * dir.dx + center.cy * dir.dy;
        const perp = Math.abs((center.cx - originCenter.cx) * -dir.dy + (center.cy - originCenter.cy) * dir.dx);
        const rank = perp * 8 + proj;
        if (rank < bestWrapRank) { bestWrapRank = rank; wrapItem = candidate; }
      }
      if (wrapItem) return focus(wrapItem.id);
    }
    return focusedId;
  }

  function moveTab(reverse = false) {
    const candidates = getEnabledScopeItems(activeScopeId);
    if (candidates.length === 0) return null;
    const currentIndex = candidates.findIndex((item) => item.id === focusedId);
    const nextIndex = currentIndex < 0 ? 0 : (currentIndex + (reverse ? -1 : 1) + candidates.length) % candidates.length;
    return focus(candidates[nextIndex].id);
  }

  function confirm() {
    const current = focusedId ? itemsById.get(focusedId) : null;
    if (!current || current.disabled) return false;
    current.onConfirm?.(current); onConfirm?.(current); return true;
  }

  function cancel() {
    const current = focusedId ? itemsById.get(focusedId) : null;
    current?.onCancel?.(current); onCancel?.({ scopeId: activeScopeId, focusedItem: current }); return true;
  }

  function consumeGamepadAxes({ stickX = 0, stickY = 0, dpadUp = false, dpadDown = false, dpadLeft = false, dpadRight = false, confirmPressed = false, cancelPressed = false, nowMs = Date.now() } = {}) {
    if (disposed) return { moved: false, confirmed: false, cancelled: false, focusedId: null };
    const desiredDir = (dpadUp || stickY <= -stickDeadzone) ? FT_FOCUS_DIRECTIONS.UP
      : (dpadDown || stickY >= stickDeadzone) ? FT_FOCUS_DIRECTIONS.DOWN
      : (dpadLeft || stickX <= -stickDeadzone) ? FT_FOCUS_DIRECTIONS.LEFT
      : (dpadRight || stickX >= stickDeadzone) ? FT_FOCUS_DIRECTIONS.RIGHT : null;
    let moved = false;
    if (!desiredDir) { heldDirection = null; repeatArmed = false; }
    else if (desiredDir !== heldDirection) {
      heldDirection = desiredDir; lastMoveTimestampMs = nowMs; repeatArmed = false;
      const before = focusedId; move(desiredDir); moved = focusedId !== before;
    } else if (nowMs - lastMoveTimestampMs >= (repeatArmed ? repeatIntervalMs : initialRepeatDelayMs)) {
      lastMoveTimestampMs = nowMs; repeatArmed = true;
      const before = focusedId; move(desiredDir); moved = focusedId !== before;
    }
    const confirmed = Boolean(confirmPressed) && !prevConfirmDown ? confirm() : false;
    const cancelled = Boolean(cancelPressed) && !prevCancelDown ? cancel() : false;
    prevConfirmDown = Boolean(confirmPressed); prevCancelDown = Boolean(cancelPressed);
    return { moved, confirmed, cancelled, focusedId };
  }

  function detachKeyboard() {
    if (attachedWindow && attachedKeyHandler) attachedWindow.removeEventListener?.('keydown', attachedKeyHandler);
    attachedWindow = null; attachedKeyHandler = null;
  }

  function attachKeyboard(windowObject) {
    detachKeyboard();
    if (!windowObject || typeof windowObject.addEventListener !== 'function') return () => {};
    attachedWindow = windowObject;
    attachedKeyHandler = (event) => {
      if (disposed) return;
      const key = String(event?.key || '');
      if (key === 'ArrowUp') { event.preventDefault?.(); move(FT_FOCUS_DIRECTIONS.UP); }
      else if (key === 'ArrowDown') { event.preventDefault?.(); move(FT_FOCUS_DIRECTIONS.DOWN); }
      else if (key === 'ArrowLeft') { event.preventDefault?.(); move(FT_FOCUS_DIRECTIONS.LEFT); }
      else if (key === 'ArrowRight') { event.preventDefault?.(); move(FT_FOCUS_DIRECTIONS.RIGHT); }
      else if (key === 'Tab') { event.preventDefault?.(); moveTab(Boolean(event.shiftKey)); }
      else if (key === 'Enter' || key === ' ') { event.preventDefault?.(); confirm(); }
      else if (key === 'Escape') { event.preventDefault?.(); cancel(); }
    };
    windowObject.addEventListener('keydown', attachedKeyHandler);
    return detachKeyboard;
  }

  return {
    registerFocusable, unregisterFocusable, focus, move, moveTab, confirm, cancel,
    setActiveScope, getActiveScope: () => activeScopeId,
    setFocusableDisabled(id, flag) { const item = itemsById.get(String(id || '')); if (item) item.disabled = Boolean(flag); },
    getFocusedId: () => focusedId, getFocusedItem: () => (focusedId ? itemsById.get(focusedId) || null : null),
    getRegisteredCount: () => itemsById.size, consumeGamepadAxes, attachKeyboard, detachKeyboard,
    dispose() {
      if (disposed) return;
      disposed = true; detachKeyboard();
      for (const item of itemsById.values()) applyDomFocusState(item, false);
      itemsById.clear(); lastFocusedByScope.clear(); focusedId = null;
    },
  };
}
