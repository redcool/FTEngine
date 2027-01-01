// InputAccessibilityAndDebounce.js — L2 输入域混合设备 250ms 提示防抖与无障碍/手感灵敏度档案辅助模块（0 DOM/Three · <=140L · 决策 #183）。
import { ACTION_BITS } from '../core/InputActionContract.js';
import { clampScalar, sanitizeFinite } from '../core/NumericGuards.js';

export const DEFAULT_MIXED_DEVICE_DEBOUNCE_MS = 250;

export const DEFAULT_INPUT_ACCESSIBILITY_PROFILE = Object.freeze({
  invertX: false,
  invertY: false,
  lookSensitivity: 1.0,
  adsSensitivityMultiplier: 0.65,
  sprintMode: 'hold', // 'hold' | 'toggle'
  aimMode: 'hold',    // 'hold' | 'toggle'
  crouchMode: 'hold', // 'hold' | 'toggle'
});

const normToggleMode = (v) => (String(v || '').toLowerCase() === 'toggle' ? 'toggle' : 'hold');

/** 创建键鼠 + 手柄混用 250ms 提示防抖器（消除 SteamDeck/PC 同时轻碰摇杆与鼠标的图标高频闪烁）。 */
export function createMixedDevicePromptDebouncer({
  debounceMs = DEFAULT_MIXED_DEVICE_DEBOUNCE_MS,
  nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
} = {}) {
  let windowMs = Math.max(0, sanitizeFinite(debounceMs, DEFAULT_MIXED_DEVICE_DEBOUNCE_MS));
  let lastSwitchAtMs = -Infinity;
  let debouncedDropCount = 0;

  function canSwitchDevice(currentDevice, nextDevice, { force = false } = {}) {
    if (currentDevice === nextDevice) return false;
    if (force || windowMs <= 0) return true;
    // 键鼠 <-> 手柄混用执行严格 250ms 防抖；显式触屏或首次切换放行以保持移动端即时响应
    const isMixedKbGp =
      (currentDevice === 'keyboard' && nextDevice === 'gamepad') ||
      (currentDevice === 'gamepad' && nextDevice === 'keyboard');
    if (!isMixedKbGp) return true;
    const now = sanitizeFinite(nowMs(), 0);
    if (now - lastSwitchAtMs < windowMs) {
      debouncedDropCount += 1;
      return false;
    }
    return true;
  }

  function recordSwitchAccepted() {
    lastSwitchAtMs = sanitizeFinite(nowMs(), 0);
  }

  function reset() {
    lastSwitchAtMs = -Infinity;
    debouncedDropCount = 0;
  }

  return {
    canSwitchDevice,
    recordSwitchAccepted,
    setDebounceMs: (ms) => { windowMs = Math.max(0, sanitizeFinite(ms, DEFAULT_MIXED_DEVICE_DEBOUNCE_MS)); return windowMs; },
    getDebounceMs: () => windowMs,
    getStats: () => ({ debounceMs: windowMs, debouncedDropCount, lastSwitchAtMs: Number.isFinite(lastSwitchAtMs) ? lastSwitchAtMs : null }),
    reset,
  };
}

/** 创建统一无障碍与手感灵敏度档案（Invert X/Y、ADS 开镜灵敏度倍率、冲刺/瞄准/蹲伏 Hold vs Toggle 锁存）。 */
export function createInputAccessibilityProfile(initial = null) {
  const profile = { ...DEFAULT_INPUT_ACCESSIBILITY_PROFILE };
  let prevRawBits = 0;
  let toggledBits = 0;

  function update(patch = {}) {
    if (!patch || typeof patch !== 'object') return getProfile();
    if (patch.invertX !== undefined) profile.invertX = Boolean(patch.invertX);
    if (patch.invertY !== undefined) profile.invertY = Boolean(patch.invertY);
    if (patch.lookSensitivity !== undefined) profile.lookSensitivity = Number(clampScalar(sanitizeFinite(patch.lookSensitivity, 1.0), 0.1, 5.0).toFixed(3));
    const adsVal = patch.adsSensitivityMultiplier !== undefined ? patch.adsSensitivityMultiplier : patch.adsSensitivity;
    if (adsVal !== undefined) profile.adsSensitivityMultiplier = Number(clampScalar(sanitizeFinite(adsVal, 0.65), 0.1, 2.0).toFixed(3));
    if (patch.toggleSprint !== undefined) { profile.sprintMode = patch.toggleSprint ? 'toggle' : 'hold'; if (profile.sprintMode === 'hold') toggledBits &= ~ACTION_BITS.SPRINT; }
    if (patch.sprintMode !== undefined) { profile.sprintMode = normToggleMode(patch.sprintMode); if (profile.sprintMode === 'hold') toggledBits &= ~ACTION_BITS.SPRINT; }
    if (patch.aimMode !== undefined) { profile.aimMode = normToggleMode(patch.aimMode); if (profile.aimMode === 'hold') toggledBits &= ~ACTION_BITS.OPTICS_TOGGLE; }
    if (patch.crouchMode !== undefined) { profile.crouchMode = normToggleMode(patch.crouchMode); if (profile.crouchMode === 'hold') toggledBits &= ~ACTION_BITS.FAST_SLIDE; }
    return getProfile();
  }

  if (initial && typeof initial === 'object') update(initial);

  function getProfile() {
    return { ...profile };
  }

  function applyLookAdjustments(lookX, lookY, { isAiming = false } = {}) {
    const mult = profile.lookSensitivity * (isAiming ? profile.adsSensitivityMultiplier : 1.0);
    return {
      x: Number((sanitizeFinite(lookX, 0) * mult * (profile.invertX ? -1 : 1)).toFixed(4)),
      y: Number((sanitizeFinite(lookY, 0) * mult * (profile.invertY ? -1 : 1)).toFixed(4)),
    };
  }

  /** 将原始动作位应用 Hold vs Toggle 锁存语义（上升沿翻转锁存位，失焦重置自动归零）。 */
  function applyActionToggleModes(rawBits) {
    const bits = Math.trunc(sanitizeFinite(rawBits, 0)) & 0xffff;
    const rising = bits & ~prevRawBits;
    prevRawBits = bits;
    let out = bits;
    const pairs = [
      [ACTION_BITS.SPRINT, profile.sprintMode],
      [ACTION_BITS.OPTICS_TOGGLE, profile.aimMode],
      [ACTION_BITS.FAST_SLIDE, profile.crouchMode],
    ];
    for (let i = 0; i < pairs.length; i += 1) {
      const [bit, mode] = pairs[i];
      if (mode === 'toggle') {
        if ((rising & bit) !== 0) toggledBits ^= bit;
        out = (toggledBits & bit) !== 0 ? (out | bit) : (out & ~bit);
      }
    }
    return out;
  }

  function resetToggleLatches() {
    prevRawBits = 0;
    toggledBits = 0;
  }

  return { update, getProfile, applyLookAdjustments, applyActionToggleModes, resetToggleLatches, getToggledBits: () => toggledBits };
}
