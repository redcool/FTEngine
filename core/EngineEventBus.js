// EngineEventBus.js — L1 核心层零依赖优先级事件总线（FTEngine v0.1.1.0 Stage R2）。
// 职责：作为兄弟域（L2/L3）之间解耦通信的唯一标准通道，零 DOM 依赖、支持优先级排序、once 自动清理与防泄漏 dispose()。

export const ENGINE_EVENTS = Object.freeze({
  GRAPHICS_CONTEXT_LOST: 'graphics:context_lost',
  GRAPHICS_CONTEXT_RESTORED: 'graphics:context_restored',
  QUALITY_PRESET_CHANGED: 'quality:preset_changed',
  DRS_SCALE_CHANGED: 'quality:drs_changed',
  STREAMING_BUDGET_HIT: 'streaming:budget_hit',
  STREAMING_ASSET_READY: 'streaming:asset_ready',
  ORIGIN_SHIFTED: 'world:origin_shifted',
});

/**
 * 创建零依赖优先级事件总线（支持 on / once / off / emit / dispose）。
 */
export function createEngineEventBus() {
  /** @type {Map<string, Array<{ fn: Function, priority: number, once: boolean, id: number }>>} */
  const listenersByEvent = new Map();
  let nextListenerId = 1;
  let disposed = false;

  function on(eventName, handler, { priority = 0, once = false } = {}) {
    if (disposed || typeof handler !== 'function') return () => {};
    const key = String(eventName || '');
    if (!key) return () => {};
    let list = listenersByEvent.get(key);
    if (!list) {
      list = [];
      listenersByEvent.set(key, list);
    }
    const entry = {
      fn: handler,
      priority: Number.isFinite(Number(priority)) ? Number(priority) : 0,
      once: Boolean(once),
      id: nextListenerId++,
    };
    list.push(entry);
    // 优先级高的先触发，同优先级保持注册 FIFO 顺序
    list.sort((a, b) => (b.priority - a.priority) || (a.id - b.id));
    return () => off(key, handler);
  }

  function once(eventName, handler, options = {}) {
    return on(eventName, handler, { ...options, once: true });
  }

  function off(eventName, handler) {
    const key = String(eventName || '');
    const list = listenersByEvent.get(key);
    if (!list) return false;
    const before = list.length;
    const kept = handler ? list.filter((item) => item.fn !== handler) : [];
    if (kept.length === 0) listenersByEvent.delete(key);
    else listenersByEvent.set(key, kept);
    return kept.length !== before;
  }

  function emit(eventName, payload = undefined) {
    if (disposed) return 0;
    const key = String(eventName || '');
    const list = listenersByEvent.get(key);
    if (!list || list.length === 0) return 0;
    // 复制轻量引用切片以允许回调内安全 off/once
    const snapshot = list.slice();
    let invoked = 0;
    for (let i = 0; i < snapshot.length; i += 1) {
      const entry = snapshot[i];
      if (entry.once) {
        const cur = listenersByEvent.get(key);
        if (cur) {
          const idx = cur.indexOf(entry);
          if (idx >= 0) cur.splice(idx, 1);
          if (cur.length === 0) listenersByEvent.delete(key);
        }
      }
      entry.fn(payload);
      invoked += 1;
    }
    return invoked;
  }

  function listenerCount(eventName = null) {
    if (eventName !== null && eventName !== undefined) {
      return listenersByEvent.get(String(eventName))?.length || 0;
    }
    let total = 0;
    for (const list of listenersByEvent.values()) total += list.length;
    return total;
  }

  function clear() {
    listenersByEvent.clear();
  }

  function dispose() {
    disposed = true;
    listenersByEvent.clear();
  }

  return {
    on,
    once,
    off,
    emit,
    listenerCount,
    clear,
    dispose,
    get disposed() {
      return disposed;
    },
  };
}
