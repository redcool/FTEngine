// InputBindingsAndPrompts.js — L2 输入域设备枚举、多端按键提示表、默认键位映射与径向死区响应曲线（零 DOM/Three · <=125L）。

import { ACTION_BITS } from '../core/InputActionContract.js';

export const INPUT_DEVICE_TYPES = Object.freeze({
  KEYBOARD: 'keyboard',
  GAMEPAD: 'gamepad',
  TOUCH: 'touch',
});

export const INPUT_DEVICE_CHANGED_EVENT = 'input:device_changed';

export const DEFAULT_DEVICE_PROMPTS = Object.freeze({
  [INPUT_DEVICE_TYPES.KEYBOARD]: Object.freeze({
    device: INPUT_DEVICE_TYPES.KEYBOARD,
    interact: '[E]', roll: '[Space]', sprint: '[Shift]',
    attackLight: '[LMB]', attackHeavy: '[RMB]',
    opticsToggle: '[F]', opticsZoom: '[Wheel]', spotMark: '[Q]', switchNext: '[Tab]',
  }),
  [INPUT_DEVICE_TYPES.GAMEPAD]: Object.freeze({
    device: INPUT_DEVICE_TYPES.GAMEPAD,
    interact: '(A)', roll: '(B)', sprint: '(LB)',
    attackLight: '(RB)', attackHeavy: '(RT)',
    opticsToggle: '(RS)', opticsZoom: '(D-Pad Up)', spotMark: '(Y)', switchNext: '(D-Pad Right)',
  }),
  [INPUT_DEVICE_TYPES.TOUCH]: Object.freeze({
    device: INPUT_DEVICE_TYPES.TOUCH,
    interact: '点击交互', roll: '翻滚键', sprint: '冲刺键',
    attackLight: '轻击键', attackHeavy: '重击键',
    opticsToggle: '望远镜', opticsZoom: '变焦', spotMark: '标记', switchNext: '切人',
  }),
});

export const DEFAULT_ACTION_KEY_BINDINGS = Object.freeze({
  KeyE: ACTION_BITS.INTERACT_CLIMB, Space: ACTION_BITS.ROLL,
  ShiftLeft: ACTION_BITS.SPRINT, ShiftRight: ACTION_BITS.SPRINT,
  KeyF: ACTION_BITS.OPTICS_TOGGLE, KeyZ: ACTION_BITS.OPTICS_ZOOM,
  KeyQ: ACTION_BITS.SPOT_MARK, KeyJ: ACTION_BITS.ATTACK_LIGHT,
  KeyK: ACTION_BITS.ATTACK_HEAVY, KeyV: ACTION_BITS.MANTLE,
  KeyC: ACTION_BITS.FAST_SLIDE, Tab: ACTION_BITS.SWITCH_NEXT,
});

export const DEFAULT_GAMEPAD_BUTTON_BINDINGS = Object.freeze({
  0: ACTION_BITS.INTERACT_CLIMB, 1: ACTION_BITS.ROLL,
  2: ACTION_BITS.MANTLE, 3: ACTION_BITS.SPOT_MARK,
  4: ACTION_BITS.SPRINT, 5: ACTION_BITS.ATTACK_LIGHT,
  7: ACTION_BITS.ATTACK_HEAVY, 11: ACTION_BITS.OPTICS_TOGGLE,
  12: ACTION_BITS.OPTICS_ZOOM, 15: ACTION_BITS.SWITCH_NEXT,
});

export function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

/** 望远镜 / 右摇杆独立径向死区 + 幂次灵敏度响应曲线（输入模长 <= deadzone 严格归零，防摇杆漂移）。 */
export function applyRadialDeadzone(
  rawX = 0,
  rawY = 0,
  { deadzone = 0.16, outerDeadzone = 0.96, curvePower = 1.65, sensitivity = 1.0 } = {}
) {
  const x = sanitizeFinite(rawX, 0);
  const y = sanitizeFinite(rawY, 0);
  const dz = clampScalar(sanitizeFinite(deadzone, 0.16), 0, 0.7);
  const outer = clampScalar(sanitizeFinite(outerDeadzone, 0.96), dz + 0.05, 1.0);
  const power = clampScalar(sanitizeFinite(curvePower, 1.65), 1.0, 4.0);
  const sens = clampScalar(sanitizeFinite(sensitivity, 1.0), 0.1, 5.0);

  const mag = Math.hypot(x, y);
  if (mag <= dz || mag < 1e-6) return { x: 0, y: 0, magnitude: 0, inDeadzone: true };

  const normalized = clampScalar((mag - dz) / Math.max(1e-4, outer - dz), 0, 1);
  const curved = Math.pow(normalized, power) * sens;
  const invMag = 1 / mag;
  return {
    x: Number((x * invMag * curved).toFixed(4)),
    y: Number((y * invMag * curved).toFixed(4)),
    magnitude: Number(curved.toFixed(4)),
    inDeadzone: false,
  };
}
