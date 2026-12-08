// LayeredUiFocusStack.js — 分层 UI 焦点栈（hud / dialogue / modal / pause / cutscene）与 1P/2P 独立面板路由。
// 职责：
//   1. 按优先级管理多层 UI 面板（hud < dialogue < modal < pause < cutscene），推入高层面板时自动记忆下层焦点并在弹出时无损复焦。
//   2. 严格执行模态输入拦截（防穿透至下层面板与底层角色操控），并提供 isGameplayInputBlocked(slotId) 查询口。
//   3. 原生支持本地 2P 同屏独立面板槽位（p1 / p2 各自打开背包/制造台互不抢焦），同时全局暂停/过场层统一覆盖全员。

export const UI_LAYERS = Object.freeze({
  HUD: 'hud',
  DIALOGUE: 'dialogue',
  MODAL: 'modal',
  PAUSE: 'pause',
  CUTSCENE: 'cutscene',
});

export const UI_LAYER_PRIORITY = Object.freeze({
  [UI_LAYERS.HUD]: 10,
  [UI_LAYERS.DIALOGUE]: 30,
  [UI_LAYERS.MODAL]: 50,
  [UI_LAYERS.PAUSE]: 70,
  [UI_LAYERS.CUTSCENE]: 90,
});

export const UI_NAV_ACTIONS = Object.freeze({
  UP: 'up',
  DOWN: 'down',
  LEFT: 'left',
  RIGHT: 'right',
  CONFIRM: 'confirm',
  CANCEL: 'cancel',
  TAB_NEXT: 'tab_next',
  TAB_PREV: 'tab_prev',
});

const DEFAULT_BLOCKS_GAMEPLAY = Object.freeze({
  [UI_LAYERS.HUD]: false,
  [UI_LAYERS.DIALOGUE]: true,
  [UI_LAYERS.MODAL]: true,
  [UI_LAYERS.PAUSE]: true,
  [UI_LAYERS.CUTSCENE]: true,
});

const DEFAULT_BLOCKS_LOWER = Object.freeze({
  [UI_LAYERS.HUD]: false,
  [UI_LAYERS.DIALOGUE]: true,
  [UI_LAYERS.MODAL]: true,
  [UI_LAYERS.PAUSE]: true,
  [UI_LAYERS.CUTSCENE]: true,
});

/**
 * 创建分层 UI 焦点栈管理器。
 */
export function createLayeredUiFocusStack(options = {}) {
  const onStackChange = typeof options.onStackChange === 'function' ? options.onStackChange : null;
  const panels = [];
  let insertionSeq = 0;

  function sortPanels() {
    panels.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.seq - b.seq;
    });
  }

  function getPanelsForSlot(slotId = 'global') {
    const targetSlot = String(slotId || 'global');
    return panels.filter((p) => p.slotId === 'global' || p.slotId === targetSlot);
  }

  function getActivePanelInternal(slotId = 'global') {
    const list = getPanelsForSlot(slotId);
    return list.length > 0 ? list[list.length - 1] : null;
  }

  function notifyStackChange(eventType, panel) {
    if (!onStackChange) return;
    onStackChange({
      eventType,
      panelId: panel?.id || null,
      slotId: panel?.slotId || 'global',
      stackDepth: panels.length,
    });
  }

  /**
   * 推入 UI 面板并自动记录被压栈的同域焦点。
   */
  function pushPanel(spec) {
    if (!spec || typeof spec.id !== 'string' || !spec.id.trim()) {
      throw new Error('pushPanel 需要非空字符串 id');
    }
    const id = spec.id.trim();
    const layer = Object.values(UI_LAYERS).includes(spec.layer) ? spec.layer : UI_LAYERS.MODAL;
    const slotId = String(spec.slotId || 'global');

    // 若同 ID 面板已在栈中，先静默移除再重推置顶
    const existingIdx = panels.findIndex((p) => p.id === id);
    if (existingIdx !== -1) {
      panels.splice(existingIdx, 1);
    }

    const prevTop = getActivePanelInternal(slotId);
    const focusableIds = Array.isArray(spec.focusableIds)
      ? spec.focusableIds.map((item) => String(item))
      : [];
    const initialFocusId =
      spec.initialFocusId && focusableIds.includes(String(spec.initialFocusId))
        ? String(spec.initialFocusId)
        : focusableIds[0] || null;

    const entry = {
      id,
      layer,
      priority: UI_LAYER_PRIORITY[layer],
      seq: ++insertionSeq,
      slotId,
      blocksLowerInput:
        typeof spec.blocksLowerInput === 'boolean' ? spec.blocksLowerInput : DEFAULT_BLOCKS_LOWER[layer],
      blocksGameplayInput:
        typeof spec.blocksGameplayInput === 'boolean'
          ? spec.blocksGameplayInput
          : DEFAULT_BLOCKS_GAMEPLAY[layer],
      cancellable: spec.cancellable !== false && layer !== UI_LAYERS.HUD && layer !== UI_LAYERS.CUTSCENE,
      focusableIds,
      focusedId: initialFocusId,
      savedUnderneathFocus: prevTop
        ? { panelId: prevTop.id, focusedId: prevTop.focusedId }
        : null,
      onFocusChange: typeof spec.onFocusChange === 'function' ? spec.onFocusChange : null,
      onAction: typeof spec.onAction === 'function' ? spec.onAction : null,
      onClose: typeof spec.onClose === 'function' ? spec.onClose : null,
      metadata: spec.metadata || null,
    };

    panels.push(entry);
    sortPanels();

    if (entry.focusedId && entry.onFocusChange) {
      entry.onFocusChange({ panelId: entry.id, focusedId: entry.focusedId, slotId: entry.slotId, reason: 'push' });
    }
    notifyStackChange('push', entry);
    return {
      id: entry.id,
      layer: entry.layer,
      slotId: entry.slotId,
      focusedId: entry.focusedId,
    };
  }

  /**
   * 弹出指定 ID 或当前槽位栈顶面板，并自动恢复下层面板此前记忆的焦点。
   */
  function popPanel(panelId = null, { slotId = 'global', reason = 'pop' } = {}) {
    let idx = -1;
    if (panelId) {
      idx = panels.findIndex((p) => p.id === panelId);
    } else {
      const top = getActivePanelInternal(slotId);
      if (top) idx = panels.findIndex((p) => p.id === top.id);
    }
    if (idx === -1) return null;

    const [removed] = panels.splice(idx, 1);
    removed.onClose?.({ panelId: removed.id, slotId: removed.slotId, reason });

    // 自动恢复下层面板焦点（优先恢复压栈前保存的聚焦项）
    const nextTop = getActivePanelInternal(removed.slotId);
    if (nextTop) {
      if (
        removed.savedUnderneathFocus &&
        removed.savedUnderneathFocus.panelId === nextTop.id &&
        removed.savedUnderneathFocus.focusedId &&
        nextTop.focusableIds.includes(removed.savedUnderneathFocus.focusedId)
      ) {
        nextTop.focusedId = removed.savedUnderneathFocus.focusedId;
      }
      nextTop.onFocusChange?.({
        panelId: nextTop.id,
        focusedId: nextTop.focusedId,
        slotId: nextTop.slotId,
        reason: 'restore',
      });
    }

    notifyStackChange('pop', removed);
    return {
      removedId: removed.id,
      restoredPanelId: nextTop?.id || null,
      restoredFocusId: nextTop?.focusedId || null,
    };
  }

  function setFocus(panelId, itemId) {
    const panel = panels.find((p) => p.id === panelId);
    if (!panel) return false;
    const target = String(itemId);
    if (panel.focusableIds.length > 0 && !panel.focusableIds.includes(target)) {
      return false;
    }
    if (panel.focusedId === target) return true;
    panel.focusedId = target;
    panel.onFocusChange?.({ panelId: panel.id, focusedId: target, slotId: panel.slotId, reason: 'set' });
    return true;
  }

  function getActivePanel(slotId = 'global') {
    const top = getActivePanelInternal(slotId);
    if (!top) return null;
    return {
      id: top.id,
      layer: top.layer,
      priority: top.priority,
      slotId: top.slotId,
      focusedId: top.focusedId,
      blocksLowerInput: top.blocksLowerInput,
      blocksGameplayInput: top.blocksGameplayInput,
    };
  }

  function getFocusedItem(slotId = 'global') {
    const top = getActivePanelInternal(slotId);
    return top ? top.focusedId : null;
  }

  function isGameplayInputBlocked(slotId = 'global') {
    const list = getPanelsForSlot(slotId);
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].blocksGameplayInput) return true;
    }
    return false;
  }

  /**
   * 路由键盘/手柄 UI 导航动作：严格按槽位与模态优先级派发，阻止下层输入穿透。
   */
  function routeNavigationInput({ slotId = 'p1', action, payload = null } = {}) {
    const list = getPanelsForSlot(slotId);
    if (list.length === 0) {
      return {
        handled: false,
        targetPanelId: null,
        focusedId: null,
        blockedLower: false,
        slotId,
      };
    }

    for (let i = list.length - 1; i >= 0; i -= 1) {
      const panel = list[i];
      let handled = false;

      if (
        action === UI_NAV_ACTIONS.UP ||
        action === UI_NAV_ACTIONS.LEFT ||
        action === UI_NAV_ACTIONS.TAB_PREV
      ) {
        if (panel.focusableIds.length > 0) {
          const curIdx = Math.max(0, panel.focusableIds.indexOf(panel.focusedId));
          const nextIdx = (curIdx - 1 + panel.focusableIds.length) % panel.focusableIds.length;
          panel.focusedId = panel.focusableIds[nextIdx];
          panel.onFocusChange?.({
            panelId: panel.id,
            focusedId: panel.focusedId,
            slotId,
            reason: action,
          });
          handled = true;
        }
      } else if (
        action === UI_NAV_ACTIONS.DOWN ||
        action === UI_NAV_ACTIONS.RIGHT ||
        action === UI_NAV_ACTIONS.TAB_NEXT
      ) {
        if (panel.focusableIds.length > 0) {
          const curIdx = panel.focusableIds.indexOf(panel.focusedId);
          const nextIdx = (curIdx + 1) % panel.focusableIds.length;
          panel.focusedId = panel.focusableIds[nextIdx];
          panel.onFocusChange?.({
            panelId: panel.id,
            focusedId: panel.focusedId,
            slotId,
            reason: action,
          });
          handled = true;
        }
      } else if (action === UI_NAV_ACTIONS.CONFIRM) {
        if (panel.onAction) {
          const res = panel.onAction({
            panelId: panel.id,
            action,
            focusedId: panel.focusedId,
            slotId,
            payload,
          });
          handled = res !== false;
        } else if (panel.focusedId !== null) {
          handled = true;
        }
      } else if (action === UI_NAV_ACTIONS.CANCEL) {
        if (panel.cancellable) {
          const popResult = popPanel(panel.id, { slotId, reason: 'cancel' });
          return {
            handled: true,
            targetPanelId: panel.id,
            focusedId: popResult?.restoredFocusId || null,
            restoredPanelId: popResult?.restoredPanelId || null,
            blockedLower: true,
            slotId,
          };
        }
        if (panel.onAction) {
          handled = panel.onAction({ panelId: panel.id, action, focusedId: panel.focusedId, slotId, payload }) !== false;
        }
      } else if (panel.onAction) {
        handled = panel.onAction({ panelId: panel.id, action, focusedId: panel.focusedId, slotId, payload }) !== false;
      }

      // 只要当前层消费了输入或开启了模态阻断，立即停止向更低层传递（严格防穿透）
      if (handled || panel.blocksLowerInput) {
        return {
          handled: handled || panel.blocksLowerInput,
          consumedByAction: handled,
          targetPanelId: panel.id,
          focusedId: panel.focusedId,
          blockedLower: panel.blocksLowerInput,
          slotId,
        };
      }
    }

    return {
      handled: false,
      targetPanelId: null,
      focusedId: null,
      blockedLower: false,
      slotId,
    };
  }

  function listPanels(slotId = null) {
    const src = slotId ? getPanelsForSlot(slotId) : panels;
    return src.map((p) => ({
      id: p.id,
      layer: p.layer,
      priority: p.priority,
      slotId: p.slotId,
      focusedId: p.focusedId,
      blocksLowerInput: p.blocksLowerInput,
      blocksGameplayInput: p.blocksGameplayInput,
    }));
  }

  return {
    pushPanel,
    popPanel,
    setFocus,
    getActivePanel,
    getFocusedItem,
    isGameplayInputBlocked,
    routeNavigationInput,
    listPanels,
    getStackDepth: () => panels.length,
  };
}
