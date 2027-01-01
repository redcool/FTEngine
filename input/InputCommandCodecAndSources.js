// InputCommandCodecAndSources.js — 16B InputCommand 编解码与 4 类标准控制输入源（本地键鼠/多槽手柄/协战 AI/远端网络 · 0 DOM/Three · <=260L）。

import {
  INPUT_SOURCE_TYPES,
  ACTION_BITS,
  INPUT_COMMAND_BYTE_LENGTH,
  createInputCommand,
} from '../core/InputActionContract.js';

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;

export function sanitizeFinite(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

export function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

export function wrapRadiansSigned(radians) {
  let wrapped = (sanitizeFinite(radians, 0) + Math.PI) % TWO_PI;
  if (wrapped <= 0) wrapped += TWO_PI;
  return wrapped - Math.PI;
}

/** 将 InputCommand 压缩为 16 字节二进制 Uint8Array，供网络同步零垃圾传输。 */
export function packInputCommandToBytes(command) {
  const normalized = createInputCommand(command);
  const buffer = new ArrayBuffer(INPUT_COMMAND_BYTE_LENGTH);
  const view = new DataView(buffer);
  view.setUint32(0, normalized.seq, true);
  view.setUint32(4, normalized.tick, true);
  view.setInt8(8, Math.round(clampScalar(normalized.moveX, -1, 1) * 127));
  view.setInt8(9, Math.round(clampScalar(normalized.moveZ, -1, 1) * 127));
  const yawUnsigned = ((normalized.aimYawRadians % TWO_PI) + TWO_PI) % TWO_PI;
  view.setUint16(10, Math.round((yawUnsigned / TWO_PI) * 65535) & 0xffff, true);
  view.setInt16(12, Math.round(clampScalar(normalized.aimPitchRadians / HALF_PI, -1, 1) * 32767), true);
  view.setUint16(14, normalized.actionBits, true);
  return new Uint8Array(buffer);
}

/** 从 16 字节二进制 Uint8Array 反序列化还原 InputCommand。 */
export function unpackInputCommandFromBytes(bytes, metadata = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < INPUT_COMMAND_BYTE_LENGTH) {
    throw new Error(`unpackInputCommandFromBytes 需要至少 ${INPUT_COMMAND_BYTE_LENGTH} 字节 Uint8Array`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return createInputCommand({
    seq: view.getUint32(0, true),
    tick: view.getUint32(4, true),
    moveX: clampScalar(view.getInt8(8) / 127, -1, 1),
    moveZ: clampScalar(view.getInt8(9) / 127, -1, 1),
    aimYawRadians: wrapRadiansSigned((view.getUint16(10, true) / 65535) * TWO_PI),
    aimPitchRadians: (view.getInt16(12, true) / 32767) * HALF_PI,
    actionBits: view.getUint16(14, true),
    sourceType: metadata.sourceType || INPUT_SOURCE_TYPES.NETWORK_REMOTE,
    slotId: metadata.slotId || 'net_remote',
  });
}

/** 1. 本地手动输入源（键鼠 / 触屏虚拟摇杆通用，支持瞬时脉冲动作与失焦全清空防卡键）。 */
export function createManualInputSource(options = {}) {
  const id = String(options.id || 'manual_slot_0');
  const slotId = String(options.slotId || 'player_0');
  let seq = 0, moveX = 0, moveZ = 0, aimYawRadians = 0, aimPitchRadians = 0, heldActionBits = 0, pulseActionBits = 0;

  return {
    id, slotId, sourceType: INPUT_SOURCE_TYPES.MANUAL_KEYBOARD_MOUSE,
    setMoveAxis(x, z) { moveX = clampScalar(sanitizeFinite(x, 0), -1, 1); moveZ = clampScalar(sanitizeFinite(z, 0), -1, 1); },
    setAimAngles(yaw, pitch) { aimYawRadians = wrapRadiansSigned(yaw); aimPitchRadians = clampScalar(sanitizeFinite(pitch, 0), -HALF_PI, HALF_PI); },
    setActionHeld(actionBit, isHeld) { if (isHeld) heldActionBits |= actionBit; else heldActionBits &= ~actionBit; },
    triggerOneShotAction(actionBit) { pulseActionBits |= actionBit; },
    clearAll() { moveX = 0; moveZ = 0; heldActionBits = 0; pulseActionBits = 0; },
    resetTransient() { pulseActionBits = 0; },
    sample(context = {}) {
      seq += 1;
      const combinedBits = (heldActionBits | pulseActionBits) & 0xffff;
      pulseActionBits = 0;
      return createInputCommand({
        seq, tick: sanitizeFinite(context.tick, seq), moveX, moveZ, aimYawRadians, aimPitchRadians,
        actionBits: combinedBits, sourceType: INPUT_SOURCE_TYPES.MANUAL_KEYBOARD_MOUSE, slotId,
      });
    },
  };
}

/** 2. 多槽位手柄输入源（纯快照驱动，无直接 navigator.getGamepads 耦合，支持本地 2P 同屏）。 */
export function createGamepadInputSource(options = {}) {
  const id = String(options.id || `gamepad_${sanitizeFinite(options.gamepadIndex, 0)}`);
  const slotId = String(options.slotId || 'player_1');
  const deadzone = clampScalar(sanitizeFinite(options.deadzone, 0.18), 0.02, 0.6);
  const lookSpeedRadiansPerSec = Math.max(0.5, sanitizeFinite(options.lookSpeedRadiansPerSec, 2.4));

  let seq = 0, connected = false, moveX = 0, moveZ = 0, aimYawRadians = 0, aimPitchRadians = 0;
  let heldActionBits = 0, previousButtonsMask = 0, pulseActionBits = 0;

  function applyDeadzone(value) {
    const absVal = Math.abs(value);
    return absVal <= deadzone ? 0 : Math.sign(value) * ((absVal - deadzone) / (1 - deadzone));
  }

  function updateFromGamepadSnapshot(snapshot, deltaSeconds = 1 / 60) {
    if (!snapshot || !snapshot.connected) {
      connected = false; moveX = 0; moveZ = 0; heldActionBits = 0; pulseActionBits = 0; previousButtonsMask = 0;
      return;
    }
    connected = true;
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.05);
    const axes = Array.isArray(snapshot.axes) ? snapshot.axes : [];
    const buttons = Array.isArray(snapshot.buttons) ? snapshot.buttons : [];

    moveX = applyDeadzone(sanitizeFinite(axes[0], 0));
    moveZ = applyDeadzone(-sanitizeFinite(axes[1], 0));
    const lookX = applyDeadzone(sanitizeFinite(axes[2], 0)), lookY = applyDeadzone(sanitizeFinite(axes[3], 0));
    aimYawRadians = wrapRadiansSigned(aimYawRadians - lookX * lookSpeedRadiansPerSec * dt);
    aimPitchRadians = clampScalar(aimPitchRadians + lookY * lookSpeedRadiansPerSec * 0.75 * dt, -HALF_PI * 0.85, HALF_PI * 0.85);

    const isPressed = (idx) => Boolean(buttons[idx]?.pressed ?? buttons[idx]);
    let currentMask = 0;
    if (isPressed(0)) currentMask |= ACTION_BITS.ROLL;
    if (isPressed(2)) currentMask |= ACTION_BITS.INTERACT_CLIMB;
    if (isPressed(1)) currentMask |= ACTION_BITS.FAST_SLIDE;
    if (isPressed(4)) currentMask |= ACTION_BITS.OPTICS_TOGGLE;
    if (isPressed(6)) currentMask |= ACTION_BITS.OPTICS_ZOOM;
    if (isPressed(3)) currentMask |= ACTION_BITS.SPOT_MARK;
    if (isPressed(5)) currentMask |= ACTION_BITS.ATTACK_LIGHT;
    if (isPressed(7)) currentMask |= ACTION_BITS.ATTACK_HEAVY;

    const risingEdges = currentMask & ~previousButtonsMask;
    previousButtonsMask = currentMask;
    heldActionBits = currentMask & (ACTION_BITS.FAST_SLIDE | ACTION_BITS.SPRINT);
    pulseActionBits |= risingEdges;
  }

  return {
    id, slotId, sourceType: INPUT_SOURCE_TYPES.MANUAL_GAMEPAD,
    isConnected: () => connected, updateFromGamepadSnapshot,
    resetTransient() { pulseActionBits = 0; },
    sample(context = {}) {
      seq += 1;
      const combinedBits = (heldActionBits | pulseActionBits) & 0xffff;
      pulseActionBits = 0;
      return createInputCommand({
        seq, tick: sanitizeFinite(context.tick, seq), moveX, moveZ, aimYawRadians, aimPitchRadians,
        actionBits: combinedBits, sourceType: INPUT_SOURCE_TYPES.MANUAL_GAMEPAD, slotId,
      });
    },
  };
}

/** 3. 协战 AI 输入源（直供小队队友 FOLLOW / FOCUS_FIRE / COVER_HOLD / RESCUE_AID 策略）。 */
export function createScriptedAiInputSource(policyCallback, options = {}) {
  if (typeof policyCallback !== 'function') throw new Error('createScriptedAiInputSource 需要传入策略回调函数');
  const id = String(options.id || 'squad_ai_default'), slotId = String(options.slotId || 'ai_squad');
  let seq = 0;
  return {
    id, slotId, sourceType: INPUT_SOURCE_TYPES.SQUAD_AI,
    resetTransient() {},
    sample(context = {}) {
      seq += 1;
      const decision = policyCallback(context) || {};
      return createInputCommand({ ...decision, seq, tick: sanitizeFinite(context.tick, seq), sourceType: INPUT_SOURCE_TYPES.SQUAD_AI, slotId });
    },
  };
}

/** 4. 远端网络输入源（支持注入 16B 二进制帧或对象，乱序丢弃与断流安全归零）。 */
export function createNetworkInputSource(options = {}) {
  const id = String(options.id || 'network_remote_0'), slotId = String(options.slotId || 'net_peer_0');
  const maxQueueSize = Math.max(4, Math.trunc(sanitizeFinite(options.maxQueueSize, 32)));
  const maxStaleTicks = Math.max(1, Math.trunc(sanitizeFinite(options.maxStaleTicks, 15)));
  const commandQueue = [];
  let lastAcceptedCommand = createInputCommand({ sourceType: INPUT_SOURCE_TYPES.NETWORK_REMOTE, slotId });
  let staleTickCount = 0;

  function pushRemoteCommand(commandOrBytes) {
    const decoded = commandOrBytes instanceof Uint8Array
      ? unpackInputCommandFromBytes(commandOrBytes, { sourceType: INPUT_SOURCE_TYPES.NETWORK_REMOTE, slotId })
      : createInputCommand({ ...commandOrBytes, sourceType: INPUT_SOURCE_TYPES.NETWORK_REMOTE, slotId });
    if (decoded.seq > 0 && decoded.seq < lastAcceptedCommand.seq) return false;
    commandQueue.push(decoded);
    commandQueue.sort((a, b) => a.tick - b.tick || a.seq - b.seq);
    if (commandQueue.length > maxQueueSize) commandQueue.splice(0, commandQueue.length - maxQueueSize);
    return true;
  }

  function sample(context = {}) {
    const requestedTick = Number.isFinite(context.tick) ? Math.trunc(context.tick) : null;
    let picked = null;
    if (commandQueue.length > 0) {
      if (requestedTick === null) picked = commandQueue.shift();
      else while (commandQueue.length > 0 && commandQueue[0].tick <= requestedTick) picked = commandQueue.shift();
    }
    if (picked) { lastAcceptedCommand = picked; staleTickCount = 0; return picked; }

    staleTickCount += 1;
    if (staleTickCount > maxStaleTicks) {
      return createInputCommand({
        seq: lastAcceptedCommand.seq, tick: requestedTick ?? lastAcceptedCommand.tick,
        aimYawRadians: lastAcceptedCommand.aimYawRadians, aimPitchRadians: lastAcceptedCommand.aimPitchRadians,
        sourceType: INPUT_SOURCE_TYPES.NETWORK_REMOTE, slotId,
      });
    }
    return createInputCommand({
      seq: lastAcceptedCommand.seq, tick: requestedTick ?? lastAcceptedCommand.tick,
      moveX: lastAcceptedCommand.moveX, moveZ: lastAcceptedCommand.moveZ,
      aimYawRadians: lastAcceptedCommand.aimYawRadians, aimPitchRadians: lastAcceptedCommand.aimPitchRadians,
      actionBits: lastAcceptedCommand.actionBits & (ACTION_BITS.FAST_SLIDE | ACTION_BITS.SPRINT),
      sourceType: INPUT_SOURCE_TYPES.NETWORK_REMOTE, slotId,
    });
  }

  return {
    id, slotId, sourceType: INPUT_SOURCE_TYPES.NETWORK_REMOTE,
    pushRemoteCommand, getBufferedCount: () => commandQueue.length,
    resetTransient() { commandQueue.length = 0; staleTickCount = 0; },
    sample,
  };
}
