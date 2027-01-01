// InputActionContract.js — L1 核心层统一控制输入位掩码与指令包契约（零 DOM / 零 L2 耦合）。
// 供 input/、animation/、ai/、network/ 共同消费，杜绝 L2 兄弟域互相静态 import。

export const INPUT_SOURCE_TYPES = Object.freeze({
  MANUAL_KEYBOARD_MOUSE: 'manual_keyboard_mouse',
  MANUAL_GAMEPAD: 'manual_gamepad',
  SQUAD_AI: 'squad_ai',
  NETWORK_REMOTE: 'network_remote',
  AGENT_PLAYTEST: 'agent_playtest',
});

export const ACTION_BITS = Object.freeze({
  ROLL: 1 << 0,
  INTERACT_CLIMB: 1 << 1,
  FAST_SLIDE: 1 << 2,
  MANTLE: 1 << 3,
  OPTICS_TOGGLE: 1 << 4,
  OPTICS_ZOOM: 1 << 5,
  SPOT_MARK: 1 << 6,
  ATTACK_LIGHT: 1 << 7,
  ATTACK_HEAVY: 1 << 8,
  SPRINT: 1 << 9,
  SWITCH_NEXT: 1 << 10,
  SWITCH_PREV: 1 << 11,
});

// 16 字节对齐布局：seq(u32:4) + tick(u32:4) + moveX(i8:1) + moveZ(i8:1) + aimYaw(u16:2) + aimPitch(i16:2) + actionBits(u16:2)
export const INPUT_COMMAND_BYTE_LENGTH = 16;

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;

function sanitizeFinite(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

function wrapRadiansSigned(radians) {
  let wrapped = (sanitizeFinite(radians, 0) + Math.PI) % TWO_PI;
  if (wrapped <= 0) wrapped += TWO_PI;
  return wrapped - Math.PI;
}

/**
 * 构建标准化、冻结的统一角色控制指令包（IControlInput 输出契约）。
 */
export function createInputCommand(partial = {}) {
  let moveX = clampScalar(sanitizeFinite(partial.moveX, 0), -1, 1);
  let moveZ = clampScalar(sanitizeFinite(partial.moveZ, 0), -1, 1);
  const moveLen = Math.hypot(moveX, moveZ);
  if (moveLen > 1) {
    moveX /= moveLen;
    moveZ /= moveLen;
  }

  return Object.freeze({
    seq: Math.max(0, Math.trunc(sanitizeFinite(partial.seq, 0))) >>> 0,
    tick: Math.max(0, Math.trunc(sanitizeFinite(partial.tick, 0))) >>> 0,
    moveX: Number(moveX.toFixed(4)),
    moveZ: Number(moveZ.toFixed(4)),
    aimYawRadians: wrapRadiansSigned(partial.aimYawRadians),
    aimPitchRadians: clampScalar(sanitizeFinite(partial.aimPitchRadians, 0), -HALF_PI, HALF_PI),
    actionBits: Math.trunc(sanitizeFinite(partial.actionBits, 0)) & 0xffff,
    sourceType: String(partial.sourceType || INPUT_SOURCE_TYPES.MANUAL_KEYBOARD_MOUSE),
    slotId: String(partial.slotId || 'player_0'),
  });
}

export function hasActionBit(command, actionBit) {
  return Boolean((Number(command?.actionBits || 0) & actionBit) !== 0);
}
