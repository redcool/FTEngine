// InputSourceAdapter.js — 角色控制输入源统一解耦层（本地键鼠 / 多槽位手柄 / 协战 AI / 远端网络快照）。
// 职责：
//   1. 从 v0.2.0.0 起确立「单人即 1 人房间」的 CharacterEntity <- IControlInput 架构，
//      确保 v0.3（四主角即时切换 + 3 队友协战 AI + 本地 2P 同屏）与 v0.4（多人联机）零重构演进。
//   2. 提供 16 字节对齐的紧凑二进制 InputCommand 编解码，直接对齐 GD-GW-NET-001 协议预算。
//   3. 纯逻辑零 DOM 依赖，可选 DOM 键盘绑定器内置失焦清空防卡键。

export const INPUT_SOURCE_TYPES = Object.freeze({
  MANUAL_KEYBOARD_MOUSE: 'manual_keyboard_mouse',
  MANUAL_GAMEPAD: 'manual_gamepad',
  SQUAD_AI: 'squad_ai',
  NETWORK_REMOTE: 'network_remote',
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

/**
 * 将 InputCommand 压缩为 16 字节二进制 Uint8Array，供 FTCommonTools/net-sync 零垃圾网络传输。
 */
export function packInputCommandToBytes(command) {
  const normalized = createInputCommand(command);
  const buffer = new ArrayBuffer(INPUT_COMMAND_BYTE_LENGTH);
  const view = new DataView(buffer);

  view.setUint32(0, normalized.seq, true);
  view.setUint32(4, normalized.tick, true);
  view.setInt8(8, Math.round(clampScalar(normalized.moveX, -1, 1) * 127));
  view.setInt8(9, Math.round(clampScalar(normalized.moveZ, -1, 1) * 127));

  const yawUnsigned = ((normalized.aimYawRadians % TWO_PI) + TWO_PI) % TWO_PI;
  const yawQuantized = Math.round((yawUnsigned / TWO_PI) * 65535) & 0xffff;
  const pitchQuantized = Math.round(
    clampScalar(normalized.aimPitchRadians / HALF_PI, -1, 1) * 32767
  );

  view.setUint16(10, yawQuantized, true);
  view.setInt16(12, pitchQuantized, true);
  view.setUint16(14, normalized.actionBits, true);

  return new Uint8Array(buffer);
}

/**
 * 从 16 字节二进制 Uint8Array 反序列化还原 InputCommand。
 */
export function unpackInputCommandFromBytes(bytes, metadata = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < INPUT_COMMAND_BYTE_LENGTH) {
    throw new Error(`unpackInputCommandFromBytes 需要至少 ${INPUT_COMMAND_BYTE_LENGTH} 字节 Uint8Array`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seq = view.getUint32(0, true);
  const tick = view.getUint32(4, true);
  const moveX = clampScalar(view.getInt8(8) / 127, -1, 1);
  const moveZ = clampScalar(view.getInt8(9) / 127, -1, 1);
  const yawUnsigned = (view.getUint16(10, true) / 65535) * TWO_PI;
  const aimYawRadians = wrapRadiansSigned(yawUnsigned);
  const aimPitchRadians = (view.getInt16(12, true) / 32767) * HALF_PI;
  const actionBits = view.getUint16(14, true);

  return createInputCommand({
    seq,
    tick,
    moveX,
    moveZ,
    aimYawRadians,
    aimPitchRadians,
    actionBits,
    sourceType: metadata.sourceType || INPUT_SOURCE_TYPES.NETWORK_REMOTE,
    slotId: metadata.slotId || 'net_remote',
  });
}

/**
 * 1. 本地手动输入源（键鼠 / 触屏虚拟摇杆通用，支持瞬时脉冲边沿动作与失焦全清空防卡键）。
 */
export function createManualInputSource(options = {}) {
  const id = String(options.id || 'manual_slot_0');
  const slotId = String(options.slotId || 'player_0');
  let seq = 0;
  let moveX = 0;
  let moveZ = 0;
  let aimYawRadians = 0;
  let aimPitchRadians = 0;
  let heldActionBits = 0;
  let pulseActionBits = 0;

  function setMoveAxis(x, z) {
    moveX = clampScalar(sanitizeFinite(x, 0), -1, 1);
    moveZ = clampScalar(sanitizeFinite(z, 0), -1, 1);
  }

  function setAimAngles(yaw, pitch) {
    aimYawRadians = wrapRadiansSigned(yaw);
    aimPitchRadians = clampScalar(sanitizeFinite(pitch, 0), -HALF_PI, HALF_PI);
  }

  function setActionHeld(actionBit, isHeld) {
    if (isHeld) heldActionBits |= actionBit;
    else heldActionBits &= ~actionBit;
  }

  function triggerOneShotAction(actionBit) {
    pulseActionBits |= actionBit;
  }

  function clearAll() {
    moveX = 0;
    moveZ = 0;
    heldActionBits = 0;
    pulseActionBits = 0;
  }

  function resetTransient() {
    pulseActionBits = 0;
  }

  function sample(context = {}) {
    seq += 1;
    const combinedBits = (heldActionBits | pulseActionBits) & 0xffff;
    pulseActionBits = 0;
    return createInputCommand({
      seq,
      tick: sanitizeFinite(context.tick, seq),
      moveX,
      moveZ,
      aimYawRadians,
      aimPitchRadians,
      actionBits: combinedBits,
      sourceType: INPUT_SOURCE_TYPES.MANUAL_KEYBOARD_MOUSE,
      slotId,
    });
  }

  return {
    id,
    slotId,
    sourceType: INPUT_SOURCE_TYPES.MANUAL_KEYBOARD_MOUSE,
    setMoveAxis,
    setAimAngles,
    setActionHeld,
    triggerOneShotAction,
    clearAll,
    resetTransient,
    sample,
  };
}

/**
 * 2. 多槽位手柄输入源（纯快照驱动，无直接 navigator.getGamepads 耦合，专为本地 2P 同屏设计）。
 */
export function createGamepadInputSource(options = {}) {
  const id = String(options.id || `gamepad_${sanitizeFinite(options.gamepadIndex, 0)}`);
  const slotId = String(options.slotId || 'player_1');
  const deadzone = clampScalar(sanitizeFinite(options.deadzone, 0.18), 0.02, 0.6);
  const lookSpeedRadiansPerSec = Math.max(0.5, sanitizeFinite(options.lookSpeedRadiansPerSec, 2.4));

  let seq = 0;
  let connected = false;
  let moveX = 0;
  let moveZ = 0;
  let aimYawRadians = 0;
  let aimPitchRadians = 0;
  let heldActionBits = 0;
  let previousButtonsMask = 0;
  let pulseActionBits = 0;

  function applyDeadzone(value) {
    const absVal = Math.abs(value);
    if (absVal <= deadzone) return 0;
    return Math.sign(value) * ((absVal - deadzone) / (1 - deadzone));
  }

  function updateFromGamepadSnapshot(snapshot, deltaSeconds = 1 / 60) {
    if (!snapshot || !snapshot.connected) {
      connected = false;
      moveX = 0;
      moveZ = 0;
      heldActionBits = 0;
      pulseActionBits = 0;
      previousButtonsMask = 0;
      return;
    }

    connected = true;
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.05);
    const axes = Array.isArray(snapshot.axes) ? snapshot.axes : [];
    const buttons = Array.isArray(snapshot.buttons) ? snapshot.buttons : [];

    moveX = applyDeadzone(sanitizeFinite(axes[0], 0));
    // 标准手柄左摇杆 Y 向上为 -1，映射为前进 +1
    moveZ = applyDeadzone(-sanitizeFinite(axes[1], 0));

    const lookX = applyDeadzone(sanitizeFinite(axes[2], 0));
    const lookY = applyDeadzone(sanitizeFinite(axes[3], 0));
    aimYawRadians = wrapRadiansSigned(aimYawRadians - lookX * lookSpeedRadiansPerSec * dt);
    aimPitchRadians = clampScalar(
      aimPitchRadians + lookY * lookSpeedRadiansPerSec * 0.75 * dt,
      -HALF_PI * 0.85,
      HALF_PI * 0.85
    );

    const isPressed = (idx) => Boolean(buttons[idx]?.pressed ?? buttons[idx]);
    // 标准 XInput/DualSense 映射：A(0)=翻滚, X(2)=攀爬交互, B(1)=速降, LB(4)=光学切换, RB(5)=攻击, LT(6)=望远镜变焦, RT(7)=重击/标定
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

  function resetTransient() {
    pulseActionBits = 0;
  }

  function sample(context = {}) {
    seq += 1;
    const combinedBits = (heldActionBits | pulseActionBits) & 0xffff;
    pulseActionBits = 0;
    return createInputCommand({
      seq,
      tick: sanitizeFinite(context.tick, seq),
      moveX,
      moveZ,
      aimYawRadians,
      aimPitchRadians,
      actionBits: combinedBits,
      sourceType: INPUT_SOURCE_TYPES.MANUAL_GAMEPAD,
      slotId,
    });
  }

  return {
    id,
    slotId,
    sourceType: INPUT_SOURCE_TYPES.MANUAL_GAMEPAD,
    isConnected: () => connected,
    updateFromGamepadSnapshot,
    resetTransient,
    sample,
  };
}

/**
 * 3. 协战 AI 输入源（直供 v0.3 四主角其余 3 名队友的 FOLLOW / FOCUS_FIRE / COVER_HOLD / RESCUE_AID）。
 */
export function createScriptedAiInputSource(policyCallback, options = {}) {
  if (typeof policyCallback !== 'function') {
    throw new Error('createScriptedAiInputSource 需要传入策略回调函数');
  }
  const id = String(options.id || 'squad_ai_default');
  const slotId = String(options.slotId || 'ai_squad');
  let seq = 0;

  return {
    id,
    slotId,
    sourceType: INPUT_SOURCE_TYPES.SQUAD_AI,
    resetTransient() {},
    sample(context = {}) {
      seq += 1;
      const decision = policyCallback(context) || {};
      return createInputCommand({
        ...decision,
        seq,
        tick: sanitizeFinite(context.tick, seq),
        sourceType: INPUT_SOURCE_TYPES.SQUAD_AI,
        slotId,
      });
    },
  };
}

/**
 * 4. 远端网络输入源（支持直接注入 16B 二进制帧或对象，供 v0.4 FTCommonTools/net-sync 零改造对接）。
 */
export function createNetworkInputSource(options = {}) {
  const id = String(options.id || 'network_remote_0');
  const slotId = String(options.slotId || 'net_peer_0');
  const maxQueueSize = Math.max(4, Math.trunc(sanitizeFinite(options.maxQueueSize, 32)));
  const maxStaleTicks = Math.max(1, Math.trunc(sanitizeFinite(options.maxStaleTicks, 15)));

  const commandQueue = [];
  let lastAcceptedCommand = createInputCommand({
    sourceType: INPUT_SOURCE_TYPES.NETWORK_REMOTE,
    slotId,
  });
  let staleTickCount = 0;

  function pushRemoteCommand(commandOrBytes) {
    const decoded =
      commandOrBytes instanceof Uint8Array
        ? unpackInputCommandFromBytes(commandOrBytes, {
            sourceType: INPUT_SOURCE_TYPES.NETWORK_REMOTE,
            slotId,
          })
        : createInputCommand({
            ...commandOrBytes,
            sourceType: INPUT_SOURCE_TYPES.NETWORK_REMOTE,
            slotId,
          });

    // 丢弃旧序号乱序包
    if (decoded.seq > 0 && decoded.seq < lastAcceptedCommand.seq) {
      return false;
    }

    commandQueue.push(decoded);
    commandQueue.sort((a, b) => a.tick - b.tick || a.seq - b.seq);
    if (commandQueue.length > maxQueueSize) {
      commandQueue.splice(0, commandQueue.length - maxQueueSize);
    }
    return true;
  }

  function resetTransient() {
    commandQueue.length = 0;
    staleTickCount = 0;
  }

  function sample(context = {}) {
    const requestedTick = Number.isFinite(context.tick) ? Math.trunc(context.tick) : null;
    let picked = null;

    if (commandQueue.length > 0) {
      if (requestedTick === null) {
        picked = commandQueue.shift();
      } else {
        while (commandQueue.length > 0 && commandQueue[0].tick <= requestedTick) {
          picked = commandQueue.shift();
        }
      }
    }

    if (picked) {
      lastAcceptedCommand = picked;
      staleTickCount = 0;
      return picked;
    }

    staleTickCount += 1;
    if (staleTickCount > maxStaleTicks) {
      // 超时未收到远端帧，自动归零防角色卡死冲出悬崖
      return createInputCommand({
        seq: lastAcceptedCommand.seq,
        tick: requestedTick ?? lastAcceptedCommand.tick,
        aimYawRadians: lastAcceptedCommand.aimYawRadians,
        aimPitchRadians: lastAcceptedCommand.aimPitchRadians,
        sourceType: INPUT_SOURCE_TYPES.NETWORK_REMOTE,
        slotId,
      });
    }

    // 轻量抖动时保持上一帧移动但清掉一次性动作位，防重复触发翻滚/开火
    return createInputCommand({
      seq: lastAcceptedCommand.seq,
      tick: requestedTick ?? lastAcceptedCommand.tick,
      moveX: lastAcceptedCommand.moveX,
      moveZ: lastAcceptedCommand.moveZ,
      aimYawRadians: lastAcceptedCommand.aimYawRadians,
      aimPitchRadians: lastAcceptedCommand.aimPitchRadians,
      actionBits: lastAcceptedCommand.actionBits & (ACTION_BITS.FAST_SLIDE | ACTION_BITS.SPRINT),
      sourceType: INPUT_SOURCE_TYPES.NETWORK_REMOTE,
      slotId,
    });
  }

  return {
    id,
    slotId,
    sourceType: INPUT_SOURCE_TYPES.NETWORK_REMOTE,
    pushRemoteCommand,
    getBufferedCount: () => commandQueue.length,
    resetTransient,
    sample,
  };
}

/**
 * 实体-输入源路由器：
 *   - 保障单人切四主角的 0.35s 防鬼畜冷却；
 *   - 保障本地 2P 同屏下 1P/2P 不可抢控同一主角；
 *   - 切换或 2P 退出时自动将原角色无缝交回协战 AI 输入源。
 */
export function createEntityControlRouter(options = {}) {
  const switchCooldownSeconds = Math.max(0, sanitizeFinite(options.switchCooldownSeconds, 0.35));

  const entities = new Map();
  const slotSources = new Map();
  const slotToEntity = new Map();
  const entityToSlot = new Map();
  const slotLastSwitchTime = new Map();

  function registerEntity(entityId, config = {}) {
    if (!entityId || typeof entityId !== 'string') {
      throw new Error('registerEntity 需要非空字符串 entityId');
    }
    entities.set(entityId, {
      entityId,
      fallbackAiSource: config.fallbackAiSource || null,
    });
  }

  function unregisterEntity(entityId) {
    const ownerSlot = entityToSlot.get(entityId);
    if (ownerSlot) {
      slotToEntity.delete(ownerSlot);
      entityToSlot.delete(entityId);
    }
    return entities.delete(entityId);
  }

  function bindSlotToSource(slotId, inputSource) {
    if (!slotId || !inputSource || typeof inputSource.sample !== 'function') {
      throw new Error('bindSlotToSource 需要合法 slotId 与实现 sample() 的 inputSource');
    }
    slotSources.set(slotId, inputSource);
  }

  function assignSlotToEntity(slotId, entityId, { nowSeconds = 0, force = false } = {}) {
    if (!entities.has(entityId)) {
      return { ok: false, reason: 'ENTITY_NOT_FOUND', previousEntityId: slotToEntity.get(slotId) || null };
    }
    if (!slotSources.has(slotId)) {
      return { ok: false, reason: 'SLOT_SOURCE_UNBOUND', previousEntityId: slotToEntity.get(slotId) || null };
    }

    const currentOwnerSlot = entityToSlot.get(entityId);
    if (currentOwnerSlot && currentOwnerSlot !== slotId) {
      return {
        ok: false,
        reason: 'ENTITY_OCCUPIED_BY_OTHER_SLOT',
        occupiedBySlot: currentOwnerSlot,
        previousEntityId: slotToEntity.get(slotId) || null,
      };
    }

    const previousEntityId = slotToEntity.get(slotId) || null;
    if (previousEntityId === entityId) {
      return { ok: true, reason: 'ALREADY_ASSIGNED', previousEntityId };
    }

    const lastTime = slotLastSwitchTime.get(slotId);
    const now = sanitizeFinite(nowSeconds, 0);
    if (!force && lastTime !== undefined && now - lastTime < switchCooldownSeconds) {
      return {
        ok: false,
        reason: 'SWITCH_COOLDOWN',
        cooldownRemainingSeconds: Number((switchCooldownSeconds - (now - lastTime)).toFixed(3)),
        previousEntityId,
      };
    }

    if (previousEntityId) {
      entityToSlot.delete(previousEntityId);
      const prevFallback = entities.get(previousEntityId)?.fallbackAiSource;
      if (prevFallback && typeof prevFallback.resetTransient === 'function') {
        prevFallback.resetTransient();
      }
    }

    slotToEntity.set(slotId, entityId);
    entityToSlot.set(entityId, slotId);
    slotLastSwitchTime.set(slotId, now);

    const activeSource = slotSources.get(slotId);
    if (typeof activeSource.resetTransient === 'function') {
      activeSource.resetTransient();
    }

    return { ok: true, reason: 'ASSIGNED', previousEntityId, entityId };
  }

  function releaseSlot(slotId) {
    const ownedEntityId = slotToEntity.get(slotId);
    if (!ownedEntityId) return null;
    slotToEntity.delete(slotId);
    entityToSlot.delete(ownedEntityId);
    const fallback = entities.get(ownedEntityId)?.fallbackAiSource;
    if (fallback && typeof fallback.resetTransient === 'function') {
      fallback.resetTransient();
    }
    return ownedEntityId;
  }

  function sampleEntityCommand(entityId, context = {}) {
    const ownerSlot = entityToSlot.get(entityId);
    if (ownerSlot) {
      const source = slotSources.get(ownerSlot);
      if (source) {
        return source.sample({ ...context, entityId, slotId: ownerSlot });
      }
    }

    const entityRecord = entities.get(entityId);
    if (entityRecord?.fallbackAiSource) {
      return entityRecord.fallbackAiSource.sample({ ...context, entityId, slotId: 'ai_fallback' });
    }

    return createInputCommand({
      tick: sanitizeFinite(context.tick, 0),
      sourceType: INPUT_SOURCE_TYPES.SQUAD_AI,
      slotId: 'unassigned',
    });
  }

  function getControlBindingsSnapshot() {
    const bindings = [];
    for (const [entityId, record] of entities.entries()) {
      const slotId = entityToSlot.get(entityId) || null;
      const activeSource = slotId ? slotSources.get(slotId) : record.fallbackAiSource;
      bindings.push({
        entityId,
        controlledBySlot: slotId,
        activeSourceId: activeSource?.id || null,
        activeSourceType: activeSource?.sourceType || 'none',
      });
    }
    return bindings;
  }

  return {
    switchCooldownSeconds,
    registerEntity,
    unregisterEntity,
    bindSlotToSource,
    assignSlotToEntity,
    releaseSlot,
    sampleEntityCommand,
    getControlBindingsSnapshot,
  };
}

/**
 * 可选浏览器 DOM 键鼠输入绑定器（与纯逻辑彻底解耦，内置 window.blur / visibilitychange 清空防卡键）。
 */
export function attachDomKeyboardInput(targetWindow, manualInputSource) {
  if (!targetWindow || !manualInputSource) {
    return { dispose() {} };
  }

  const pressedKeys = new Set();

  function recomputeMoveAxis() {
    const moveX = (pressedKeys.has('KeyD') ? 1 : 0) - (pressedKeys.has('KeyA') ? 1 : 0);
    const moveZ = (pressedKeys.has('KeyW') ? 1 : 0) - (pressedKeys.has('KeyS') ? 1 : 0);
    manualInputSource.setMoveAxis(moveX, moveZ);
    manualInputSource.setActionHeld(
      ACTION_BITS.FAST_SLIDE,
      pressedKeys.has('ShiftLeft') || pressedKeys.has('ShiftRight')
    );
    manualInputSource.setActionHeld(
      ACTION_BITS.SPRINT,
      pressedKeys.has('ShiftLeft') || pressedKeys.has('ShiftRight')
    );
  }

  function onKeyDown(event) {
    const code = event.code;
    if (pressedKeys.has(code)) return;
    pressedKeys.add(code);
    recomputeMoveAxis();

    if (code === 'Space') manualInputSource.triggerOneShotAction(ACTION_BITS.ROLL);
    if (code === 'KeyE') manualInputSource.triggerOneShotAction(ACTION_BITS.INTERACT_CLIMB);
    if (code === 'KeyV') manualInputSource.triggerOneShotAction(ACTION_BITS.OPTICS_TOGGLE);
    if (code === 'KeyZ') manualInputSource.triggerOneShotAction(ACTION_BITS.OPTICS_ZOOM);
    if (code === 'KeyF') manualInputSource.triggerOneShotAction(ACTION_BITS.SPOT_MARK);
  }

  function onKeyUp(event) {
    pressedKeys.delete(event.code);
    recomputeMoveAxis();
  }

  function onBlurOrHidden() {
    pressedKeys.clear();
    manualInputSource.clearAll();
  }

  targetWindow.addEventListener('keydown', onKeyDown);
  targetWindow.addEventListener('keyup', onKeyUp);
  targetWindow.addEventListener('blur', onBlurOrHidden);
  if (targetWindow.document) {
    targetWindow.document.addEventListener('visibilitychange', onBlurOrHidden);
  }

  return {
    dispose() {
      targetWindow.removeEventListener('keydown', onKeyDown);
      targetWindow.removeEventListener('keyup', onKeyUp);
      targetWindow.removeEventListener('blur', onBlurOrHidden);
      if (targetWindow.document) {
        targetWindow.document.removeEventListener('visibilitychange', onBlurOrHidden);
      }
      onBlurOrHidden();
    },
  };
}
