// FtGamepadAndHapticsAdapter.js — 跨端 4 手柄（标准/Xbox/DualSense/SteamDeck）径向死区幂次曲线与震动适配器（零 DOM 强依赖 · <=240L · 决策 #171）。

export const MAX_GAMEPADS = 4;
export const FT_GAMEPAD_PROFILES = Object.freeze({
  STANDARD: 'standard', XBOX: 'xbox', DUALSENSE: 'dualsense', STEAMDECK: 'steamdeck', SWITCH: 'switch',
});
export const FT_STANDARD_BUTTON_MAP = Object.freeze([
  'south', 'east', 'west', 'north', 'lb', 'rb', 'lt', 'rt',
  'select', 'start', 'ls', 'rs', 'dpadUp', 'dpadDown', 'dpadLeft', 'dpadRight', 'home',
]);
export const FT_GAMEPAD_GLYPHS = Object.freeze({
  xbox:      Object.freeze({ south: 'A', east: 'B', west: 'X', north: 'Y', lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT' }),
  steamdeck: Object.freeze({ south: 'A', east: 'B', west: 'X', north: 'Y', lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2' }),
  dualsense: Object.freeze({ south: 'Cross', east: 'Circle', west: 'Square', north: 'Triangle', lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2' }),
  switch:    Object.freeze({ south: 'B', east: 'A', west: 'Y', north: 'X', lb: 'L', rb: 'R', lt: 'ZL', rt: 'ZR' }),
  standard:  Object.freeze({ south: 'A', east: 'B', west: 'X', north: 'Y', lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT' }),
});

const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));

/** 识别手柄硬件轮廓（SteamDeck / DualSense / Xbox / Switch / Standard）。 */
export function detectGamepadProfile(idString = '') {
  const s = String(idString || '').toLowerCase();
  if (/steam\s*deck|valve|28de/.test(s)) return FT_GAMEPAD_PROFILES.STEAMDECK;
  if (/xbox|xinput|045e|microsoft/.test(s)) return FT_GAMEPAD_PROFILES.XBOX;
  if (/nintendo|pro controller|joy-con|057e/.test(s)) return FT_GAMEPAD_PROFILES.SWITCH;
  if (/dualsense|dualshock|playstation|054c|sony|wireless controller/.test(s)) return FT_GAMEPAD_PROFILES.DUALSENSE;
  return FT_GAMEPAD_PROFILES.STANDARD;
}

/** 径向死区 + 幂次非线性响应曲线（防零点漂移，细微瞄准平滑且满偏精确达 1.0；写入 out2 零 GC）。 */
export function applyRadialDeadzoneCurve(rawX = 0, rawY = 0, deadzone = 0.14, exponent = 1.65, out2 = [0, 0]) {
  const x = Number(rawX) || 0, y = Number(rawY) || 0;
  const dz = Math.max(0, Math.min(0.85, Number(deadzone) || 0));
  const exp = Math.max(0.5, Math.min(4.0, Number(exponent) || 1.0));
  const mag = Math.hypot(x, y);
  if (mag <= dz || mag < 1e-7) { out2[0] = 0; out2[1] = 0; return out2; }
  const normMag = Math.min(1, (mag - dz) / Math.max(1e-6, 1 - dz));
  const shaped = Math.pow(normMag, exp);
  const scale = shaped / mag;
  out2[0] = Math.max(-1, Math.min(1, x * scale));
  out2[1] = Math.max(-1, Math.min(1, y * scale));
  return out2;
}

function readButtonValue(btn) {
  if (btn == null) return 0;
  if (typeof btn === 'number') return clamp01(btn);
  if (typeof btn.value === 'number') return clamp01(btn.value);
  return btn.pressed ? 1 : 0;
}

function createPadSlot(index) {
  return {
    index, connected: false, id: '', profile: FT_GAMEPAD_PROFILES.STANDARD,
    leftStick: [0, 0], rightStick: [0, 0], lt: 0, rt: 0,
    buttons: new Uint8Array(FT_STANDARD_BUTTON_MAP.length),
    prevButtons: new Uint8Array(FT_STANDARD_BUTTON_MAP.length),
    justPressed: new Uint8Array(FT_STANDARD_BUTTON_MAP.length),
    justReleased: new Uint8Array(FT_STANDARD_BUTTON_MAP.length),
    rawPad: null,
  };
}

/** 创建跨端 4 手柄适配器与震动控制器（兼容无 Gamepad API / 无 vibrationActuator 环境静默降级）。 */
export function createFtGamepadAndHapticsAdapter({
  maxPads = MAX_GAMEPADS,
  leftDeadzone = 0.14,
  rightDeadzone = 0.12,
  leftExponent = 1.65,
  rightExponent = 1.85,
  triggerDeadzone = 0.08,
  triggerThreshold = 0.25,
  getGamepads = null,
  navigatorObj = typeof navigator !== 'undefined' ? navigator : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  onConnectionChange = null,
} = {}) {
  const padCount = Math.max(1, Math.min(MAX_GAMEPADS, Math.trunc(Number(maxPads) || MAX_GAMEPADS)));
  const slots = Array.from({ length: padCount }, (_, i) => createPadSlot(i));
  const btnIndexByName = new Map(FT_STANDARD_BUTTON_MAP.map((n, i) => [n, i]));
  let activePadIndex = -1, disposed = false;

  const readPads = () => {
    if (typeof getGamepads === 'function') return getGamepads() || [];
    if (typeof navigatorObj?.getGamepads === 'function') {
      try { return navigatorObj.getGamepads() || []; } catch (err) { console.debug?.('[FtGamepad] getGamepads error:', err?.message || err); return []; }
    }
    return [];
  };

  function poll() {
    if (disposed) return slots;
    const rawList = readPads();
    for (let i = 0; i < padCount; i += 1) {
      const slot = slots[i];
      const pad = rawList?.[i] || null;
      const wasConn = slot.connected;
      const isConn = Boolean(pad && pad.connected !== false);
      slot.connected = isConn;
      slot.rawPad = isConn ? pad : null;
      if (!isConn) {
        if (wasConn) {
          slot.leftStick[0] = 0; slot.leftStick[1] = 0; slot.rightStick[0] = 0; slot.rightStick[1] = 0;
          slot.lt = 0; slot.rt = 0; slot.buttons.fill(0); slot.prevButtons.fill(0); slot.justPressed.fill(0); slot.justReleased.fill(0);
          onConnectionChange?.({ index: i, connected: false, profile: slot.profile, id: slot.id });
        }
        continue;
      }
      slot.id = String(pad.id || `Gamepad_${i}`);
      slot.profile = detectGamepadProfile(slot.id);
      if (!wasConn) onConnectionChange?.({ index: i, connected: true, profile: slot.profile, id: slot.id });

      const axes = pad.axes || [];
      applyRadialDeadzoneCurve(axes[0] || 0, axes[1] || 0, leftDeadzone, leftExponent, slot.leftStick);
      applyRadialDeadzoneCurve(axes[2] || 0, axes[3] || 0, rightDeadzone, rightExponent, slot.rightStick);
      const btns = pad.buttons || [];
      const rawLt = readButtonValue(btns[6]), rawRt = readButtonValue(btns[7]);
      slot.lt = rawLt <= triggerDeadzone ? 0 : clamp01((rawLt - triggerDeadzone) / Math.max(1e-5, 1 - triggerDeadzone));
      slot.rt = rawRt <= triggerDeadzone ? 0 : clamp01((rawRt - triggerDeadzone) / Math.max(1e-5, 1 - triggerDeadzone));

      let anyActivity = Math.abs(slot.leftStick[0]) > 0.01 || Math.abs(slot.leftStick[1]) > 0.01 || Math.abs(slot.rightStick[0]) > 0.01 || Math.abs(slot.rightStick[1]) > 0.01 || slot.lt > 0.05 || slot.rt > 0.05;
      for (let b = 0; b < FT_STANDARD_BUTTON_MAP.length; b += 1) {
        const prev = slot.buttons[b];
        slot.prevButtons[b] = prev;
        const val = b === 6 ? slot.lt : (b === 7 ? slot.rt : readButtonValue(btns[b]));
        const cur = (b === 6 || b === 7) ? (val >= triggerThreshold ? 1 : 0) : (val >= 0.5 ? 1 : 0);
        slot.buttons[b] = cur;
        slot.justPressed[b] = (cur === 1 && prev === 0) ? 1 : 0;
        slot.justReleased[b] = (cur === 0 && prev === 1) ? 1 : 0;
        if (cur === 1) anyActivity = true;
      }
      if (anyActivity || activePadIndex < 0) activePadIndex = i;
    }
    return slots;
  }

  /** 触发双马达手柄震动（无 vibrationActuator / hapticActuators 时静默安全降级，永不抛错）。 */
  async function playHaptics(padIndex = 0, { durationMs = 120, weakMagnitude = 0.4, strongMagnitude = 0.6, startDelayMs = 0 } = {}) {
    const slot = slots[Math.trunc(Number(padIndex) || 0)];
    const pad = slot?.rawPad || readPads()?.[Math.trunc(Number(padIndex) || 0)] || null;
    const dur = Math.max(0, Math.min(5000, Number(durationMs) || 0));
    const weak = clamp01(weakMagnitude), strong = clamp01(strongMagnitude);
    if (!pad || dur <= 0) return { supported: false, played: false, reason: 'unavailable' };
    try {
      const act = pad.vibrationActuator;
      if (act && typeof act.playEffect === 'function') {
        await act.playEffect('dual-rumble', { startDelay: Math.max(0, Number(startDelayMs) || 0), duration: dur, weakMagnitude: weak, strongMagnitude: strong });
        return { supported: true, played: true, mode: 'dual-rumble' };
      }
      const legacy = Array.isArray(pad.hapticActuators) ? pad.hapticActuators[0] : null;
      if (legacy && typeof legacy.pulse === 'function') {
        await legacy.pulse(Math.max(weak, strong), dur);
        return { supported: true, played: true, mode: 'pulse' };
      }
    } catch (err) {
      console.debug?.('[FtGamepad] haptics skipped:', err?.message || err);
    }
    return { supported: false, played: false, reason: 'no_actuator' };
  }

  const onConnEv = () => poll();
  windowObj?.addEventListener?.('gamepadconnected', onConnEv);
  windowObj?.addEventListener?.('gamepaddisconnected', onConnEv);

  function getPadState(padIndex = 0) { return slots[Math.trunc(Number(padIndex) || 0)] || null; }
  function isButtonDown(padIndex, name) { const i = btnIndexByName.get(name); return i !== undefined ? Boolean(slots[padIndex]?.buttons[i]) : false; }
  function wasButtonJustPressed(padIndex, name) { const i = btnIndexByName.get(name); return i !== undefined ? Boolean(slots[padIndex]?.justPressed[i]) : false; }
  function getGlyphMap(padIndex = 0) { return FT_GAMEPAD_GLYPHS[slots[padIndex]?.profile] || FT_GAMEPAD_GLYPHS.standard; }
  function getConnectedCount() { let n = 0; for (const s of slots) if (s.connected) n += 1; return n; }

  return {
    poll, playHaptics, getPadState, isButtonDown, wasButtonJustPressed, getGlyphMap, getConnectedCount,
    getActivePadIndex: () => activePadIndex,
    dispose() {
      if (disposed) return; disposed = true;
      windowObj?.removeEventListener?.('gamepadconnected', onConnEv);
      windowObj?.removeEventListener?.('gamepaddisconnected', onConnEv);
      for (const s of slots) { s.connected = false; s.rawPad = null; }
    },
  };
}
