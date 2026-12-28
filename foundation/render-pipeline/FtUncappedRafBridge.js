// FtUncappedRafBridge.js — 全引擎展示台与旧版 rAF 演示通用无锁帧桥接器（L0 foundation/render-pipeline · <=180L）。
// 设计铁律：
// 1) 若页面已使用 createFtUncappedFrameLoop 或声明 window.__ftManagesOwnUncappedLoop=true，绝不劫持原生 rAF，仅代理 Alt+U 统一开关；
// 2) 若页面为旧版手写 requestAnimationFrame Demo，开启无锁模式后以零延迟 MessageChannel 驱动帧回调，每 15.5ms 主动向原生 rAF 让渡 1 拍以保活合成器上屏与键鼠响应；
// 3) 后台页签自动休眠回退原生 rAF，URL 支持 ?uncapped=1 / ?uncapped=0 并跨 DemoHub 会话记忆，随时按 Alt+U 一键在无锁 / VSync 间热切。

const STORAGE_KEY = 'ft_uncapped_mode_v1';

function readInitialUncappedFlag(win, defaultUncapped) {
  try {
    const search = win?.location?.search || '';
    const params = new URLSearchParams(search);
    if (params.has('uncapped')) {
      const val = params.get('uncapped') !== '0' && params.get('uncapped') !== 'false';
      try { win.sessionStorage?.setItem(STORAGE_KEY, val ? '1' : '0'); } catch (err) { console.debug?.('[UncappedBridge] storage:', err?.message || err); }
      return val;
    }
    const saved = win.sessionStorage?.getItem(STORAGE_KEY);
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch (err) {
    console.debug?.('[UncappedBridge] query:', err?.message || err);
  }
  return Boolean(defaultUncapped);
}

/** 安装通用无锁帧桥接器（幂等；同一 window 多次调用返回同一控制句柄）。 */
export function installFtUncappedRafBridge(win = typeof window !== 'undefined' ? window : null, {
  defaultUncapped = true,
  presentIntervalMs = 15.5,
  enableHotkey = true,
  nowFn = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
} = {}) {
  if (!win || typeof win.requestAnimationFrame !== 'function') return null;
  if (win.__ftUncappedBridge) return win.__ftUncappedBridge;

  const rawRaf = win.requestAnimationFrame;
  const rawCancelRaf = win.cancelAnimationFrame;
  const nativeRaf = rawRaf.bind(win);
  const nativeCancelRaf = typeof rawCancelRaf === 'function' ? rawCancelRaf.bind(win) : () => {};
  let uncapped = readInitialUncappedFlag(win, defaultUncapped);
  let nextHandle = 1;
  let lastYieldTs = nowFn();
  let channelPending = false;
  let yieldRafId = 0;
  let disposed = false;
  const pendingCbs = new Map();
  const nativeHandles = new Map();

  let msgChannel = null;
  if (typeof MessageChannel === 'function') {
    msgChannel = new MessageChannel();
    msgChannel.port1.onmessage = () => {
      channelPending = false;
      if (disposed) return;
      flushPendingCallbacks(nowFn());
    };
  }

  function hasSelfManagedLoop() {
    return Boolean(win.__ftManagesOwnUncappedLoop || (globalThis.__ftUncappedLoops && globalThis.__ftUncappedLoops.size > 0));
  }

  function flushPendingCallbacks(ts) {
    if (pendingCbs.size === 0) return;
    const batch = Array.from(pendingCbs.entries());
    pendingCbs.clear();
    for (let i = 0; i < batch.length; i += 1) {
      const cb = batch[i][1];
      try { cb(ts); } catch (err) { console.error?.('[FtUncappedRafBridge] frame callback error:', err); }
    }
  }

  function scheduleChannelFlush() {
    if (disposed || channelPending || yieldRafId) return;
    const now = nowFn();
    if (now - lastYieldTs >= presentIntervalMs) {
      lastYieldTs = now;
      yieldRafId = nativeRaf((ts) => {
        yieldRafId = 0;
        if (!disposed) flushPendingCallbacks(Number.isFinite(ts) ? ts : nowFn());
      });
      return;
    }
    if (msgChannel) {
      channelPending = true;
      msgChannel.port2.postMessage(0);
    }
  }

  win.requestAnimationFrame = function ftBridgedRaf(cb) {
    if (typeof cb !== 'function') return 0;
    const isHidden = Boolean(win.document?.hidden);
    if (!uncapped || isHidden || hasSelfManagedLoop() || !msgChannel) {
      const id = nextHandle++;
      const realId = nativeRaf((ts) => {
        nativeHandles.delete(id);
        cb(ts);
      });
      nativeHandles.set(id, realId);
      return id;
    }
    const id = nextHandle++;
    pendingCbs.set(id, cb);
    scheduleChannelFlush();
    return id;
  };

  win.cancelAnimationFrame = function ftBridgedCancelRaf(id) {
    pendingCbs.delete(id);
    if (nativeHandles.has(id)) {
      nativeCancelRaf(nativeHandles.get(id));
      nativeHandles.delete(id);
    }
  };

  function setUncapped(flag) {
    uncapped = Boolean(flag);
    try { win.sessionStorage?.setItem(STORAGE_KEY, uncapped ? '1' : '0'); } catch (err) { console.debug?.('[UncappedBridge] save:', err?.message || err); }
    if (globalThis.__ftUncappedLoops) {
      for (const loop of globalThis.__ftUncappedLoops) loop?.setUncapped?.(uncapped);
    }
    return uncapped;
  }

  const onKeyDown = (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.code !== 'KeyU') return;
    const tag = (e.target?.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    e.preventDefault();
    const next = setUncapped(!uncapped);
    console.info?.(`[FTEngine] 无锁帧率模式已切换为: ${next ? '🔓 Uncapped 无上限' : '🔒 VSync 同步'} (Alt+U)`);
  };
  if (enableHotkey && typeof win.addEventListener === 'function') {
    win.addEventListener('keydown', onKeyDown);
  }

  const api = {
    isUncapped: () => uncapped,
    setUncapped,
    getStatus: () => ({ uncapped, selfManaged: hasSelfManagedLoop(), registeredLoops: globalThis.__ftUncappedLoops?.size || 0 }),
    dispose() {
      if (disposed) return;
      disposed = true;
      if (yieldRafId) { nativeCancelRaf(yieldRafId); yieldRafId = 0; }
      for (const realId of nativeHandles.values()) nativeCancelRaf(realId);
      nativeHandles.clear();
      pendingCbs.clear();
      win.requestAnimationFrame = rawRaf;
      win.cancelAnimationFrame = rawCancelRaf;
      if (enableHotkey && typeof win.removeEventListener === 'function') win.removeEventListener('keydown', onKeyDown);
      try { msgChannel?.port1?.close?.(); msgChannel?.port2?.close?.(); } catch (err) { console.debug?.('[UncappedBridge] close:', err?.message || err); }
      delete win.__ftUncappedBridge;
    },
  };
  win.__ftUncappedBridge = api;
  return api;
}

