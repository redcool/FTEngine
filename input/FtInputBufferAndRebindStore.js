// FtInputBufferAndRebindStore.js — 动作游戏输入缓冲 + 土狼时间 CoyoteTime + 长按/双击 + 持久化改键表（零 DOM · <=240L · 决策 #171）。

export const FT_INPUT_REBIND_STORAGE_KEY = 'ft.input.rebind.v1';
export const DEFAULT_FT_REBIND_MAP = Object.freeze({
  jump:        Object.freeze({ keyboard: 'Space',     gamepad: 'south' }),
  roll:        Object.freeze({ keyboard: 'ShiftLeft', gamepad: 'east' }),
  attackLight: Object.freeze({ keyboard: 'Mouse0',    gamepad: 'rb' }),
  attackHeavy: Object.freeze({ keyboard: 'Mouse2',    gamepad: 'rt' }),
  interact:    Object.freeze({ keyboard: 'KeyE',      gamepad: 'west' }),
  sprint:      Object.freeze({ keyboard: 'KeyC',      gamepad: 'ls' }),
  skill1:      Object.freeze({ keyboard: 'KeyQ',      gamepad: 'lb' }),
  pause:       Object.freeze({ keyboard: 'Escape',    gamepad: 'start' }),
});

const nowDefault = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
const cloneBindings = (src) => {
  const out = {};
  for (const [act, b] of Object.entries(src || {})) {
    if (!b || typeof b !== 'object') continue;
    out[act] = { keyboard: b.keyboard ? String(b.keyboard) : '', gamepad: b.gamepad ? String(b.gamepad) : '' };
  }
  return out;
};

/** 创建动作输入缓冲器 + 土狼时间 CoyoteTime + 长按/双击判定（彻底根治动作游戏硬直吃键）。 */
export function createFtInputBuffer({
  defaultWindowMs = 160,
  coyoteTimeMs = 120,
  holdThresholdMs = 320,
  doubleTapWindowMs = 260,
  nowProvider = nowDefault,
} = {}) {
  const defWin = Math.max(16, Number(defaultWindowMs) || 160);
  const coyoteWin = Math.max(0, Number(coyoteTimeMs) || 120);
  const holdWin = Math.max(50, Number(holdThresholdMs) || 320);
  const dblWin = Math.max(60, Number(doubleTapWindowMs) || 260);

  const buffered = new Map();     // action -> { pressedAt, expiresAt, consumed }
  const heldStart = new Map();    // action -> pressedAt
  const lastTapAt = new Map();    // action -> timestamp
  const doubleTapExp = new Map(); // action -> expiresAt

  let grounded = false;
  let lastGroundedAt = -Infinity;
  let coyoteConsumed = false;
  const safeNow = (v) => { const n = Number(v); return Number.isFinite(n) ? n : nowProvider(); };

  function press(action, nowMs = nowProvider(), windowMs = defWin) {
    const key = String(action || '');
    if (!key) return null;
    const t = safeNow(nowMs);
    const win = Math.max(1, Number.isFinite(Number(windowMs)) && Number(windowMs) > 0 ? Number(windowMs) : defWin);
    const prevTap = lastTapAt.get(key);
    const isDoubleTap = Number.isFinite(prevTap) && (t - prevTap) > 0 && (t - prevTap) <= dblWin;
    if (isDoubleTap) { doubleTapExp.set(key, t + win); lastTapAt.delete(key); }
    else lastTapAt.set(key, t);

    const entry = { action: key, pressedAt: t, expiresAt: t + win, consumed: false };
    buffered.set(key, entry);
    if (!heldStart.has(key)) heldStart.set(key, t);
    return { ...entry, isDoubleTap };
  }

  function release(action, nowMs = nowProvider()) {
    const key = String(action || '');
    const start = heldStart.get(key);
    heldStart.delete(key);
    const durationMs = Number.isFinite(start) ? Math.max(0, Number(nowMs) - start) : 0;
    return { action: key, durationMs, wasHold: durationMs >= holdWin };
  }

  function hasBuffered(action, nowMs = nowProvider()) {
    const entry = buffered.get(String(action || ''));
    if (!entry || entry.consumed) return false;
    if (safeNow(nowMs) > entry.expiresAt) { buffered.delete(entry.action); return false; }
    return true;
  }

  function consume(action, nowMs = nowProvider()) {
    const key = String(action || '');
    const entry = buffered.get(key);
    if (!entry || entry.consumed) return false;
    if (safeNow(nowMs) > entry.expiresAt) { buffered.delete(key); return false; }
    entry.consumed = true;
    buffered.delete(key);
    return true;
  }

  function isHolding(action, nowMs = nowProvider()) {
    const start = heldStart.get(String(action || ''));
    return Number.isFinite(start) && (Number(nowMs) - start) >= holdWin;
  }

  function getHoldDurationMs(action, nowMs = nowProvider()) {
    const start = heldStart.get(String(action || ''));
    return Number.isFinite(start) ? Math.max(0, Number(nowMs) - start) : 0;
  }

  function consumeDoubleTap(action, nowMs = nowProvider()) {
    const key = String(action || '');
    const exp = doubleTapExp.get(key);
    if (!Number.isFinite(exp)) return false;
    doubleTapExp.delete(key);
    return Number(nowMs) <= exp;
  }

  function notifyGrounded(isGroundedNow, nowMs = nowProvider()) {
    const t = Number(nowMs);
    if (isGroundedNow) { grounded = true; lastGroundedAt = t; coyoteConsumed = false; }
    else grounded = false;
  }

  function canCoyoteJump(nowMs = nowProvider()) {
    if (grounded) return true;
    if (coyoteConsumed) return false;
    return (Number(nowMs) - lastGroundedAt) <= coyoteWin;
  }

  function consumeCoyoteJump(nowMs = nowProvider()) {
    if (!canCoyoteJump(nowMs)) return false;
    coyoteConsumed = true;
    grounded = false;
    return true;
  }

  function prune(nowMs = nowProvider()) {
    const t = Number(nowMs);
    for (const [k, e] of buffered.entries()) if (e.consumed || t > e.expiresAt) buffered.delete(k);
    for (const [k, exp] of doubleTapExp.entries()) if (t > exp) doubleTapExp.delete(k);
  }

  function clear() { buffered.clear(); heldStart.clear(); lastTapAt.clear(); doubleTapExp.clear(); grounded = false; lastGroundedAt = -Infinity; coyoteConsumed = false; }

  return {
    press, release, hasBuffered, consume, isHolding, getHoldDurationMs, consumeDoubleTap,
    notifyGrounded, canCoyoteJump, consumeCoyoteJump, prune, clear,
    getPendingCount: (nowMs = nowProvider()) => { prune(nowMs); return buffered.size; },
  };
}

/** 创建持久化改键表（支持键鼠/手柄改键、冲突交换检测、复原默认与 localStorage['ft.input.rebind.v1'] 持久化）。 */
export function createFtInputRebindStore({
  defaults = DEFAULT_FT_REBIND_MAP,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
  storageKey = FT_INPUT_REBIND_STORAGE_KEY,
} = {}) {
  const baseDefaults = cloneBindings(defaults);
  let bindings = cloneBindings(baseDefaults);
  const subs = new Set();

  function load() {
    try {
      const raw = storage?.getItem?.(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          for (const [act, b] of Object.entries(parsed)) {
            if (Object.prototype.hasOwnProperty.call(bindings, act) && b && typeof b === 'object') {
              if (typeof b.keyboard === 'string') bindings[act].keyboard = b.keyboard;
              if (typeof b.gamepad === 'string') bindings[act].gamepad = b.gamepad;
            }
          }
        }
      }
    } catch (err) { console.debug?.('[FtInputRebindStore] load skipped:', err?.message || err); }
    return getAll();
  }
  load();

  function persistAndEmit() {
    try { storage?.setItem?.(storageKey, JSON.stringify(bindings)); }
    catch (err) { console.debug?.('[FtInputRebindStore] save skipped:', err?.message || err); }
    const snap = getAll();
    for (const fn of subs) fn(snap);
    return snap;
  }

  function findConflict(device, code, excludeAction = null) {
    const dev = device === 'gamepad' ? 'gamepad' : 'keyboard';
    const c = String(code || '').trim();
    if (!c) return null;
    for (const [act, b] of Object.entries(bindings)) {
      if (act !== excludeAction && b[dev] === c) return act;
    }
    return null;
  }

  function rebind(action, device, code, { swapOnConflict = true } = {}) {
    const act = String(action || ''), dev = device === 'gamepad' ? 'gamepad' : 'keyboard', nextCode = String(code || '').trim();
    if (!Object.prototype.hasOwnProperty.call(bindings, act) || !nextCode) return { ok: false, conflictWith: null };
    const prevCode = bindings[act][dev];
    const conflictWith = findConflict(dev, nextCode, act);
    if (conflictWith && !swapOnConflict) return { ok: false, conflictWith };
    if (conflictWith && swapOnConflict) bindings[conflictWith][dev] = prevCode;
    bindings[act][dev] = nextCode;
    persistAndEmit();
    return { ok: true, action: act, device: dev, code: nextCode, conflictWith, swapped: Boolean(conflictWith && swapOnConflict) };
  }

  function resetAction(action) {
    const act = String(action || '');
    if (!Object.prototype.hasOwnProperty.call(baseDefaults, act)) return false;
    bindings[act] = { ...baseDefaults[act] };
    persistAndEmit();
    return true;
  }

  function resetAll() { bindings = cloneBindings(baseDefaults); return persistAndEmit(); }
  function getAll() { return cloneBindings(bindings); }
  function getBinding(action, device = null) {
    const b = bindings[String(action || '')];
    if (!b) return null;
    return device ? (b[device === 'gamepad' ? 'gamepad' : 'keyboard'] || '') : { ...b };
  }
  function getActionForCode(device, code) { return findConflict(device, code, null); }
  function exportJson() { return JSON.stringify(bindings); }
  function importJson(jsonStr) {
    const parsed = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
    if (!parsed || typeof parsed !== 'object') return false;
    for (const [act, b] of Object.entries(parsed)) {
      if (Object.prototype.hasOwnProperty.call(bindings, act) && b && typeof b === 'object') {
        if (typeof b.keyboard === 'string') bindings[act].keyboard = b.keyboard;
        if (typeof b.gamepad === 'string') bindings[act].gamepad = b.gamepad;
      }
    }
    persistAndEmit();
    return true;
  }
  function subscribe(fn) { if (typeof fn === 'function') subs.add(fn); return () => subs.delete(fn); }

  return { rebind, findConflict, resetAction, resetAll, getAll, getBinding, getActionForCode, exportJson, importJson, subscribe };
}
