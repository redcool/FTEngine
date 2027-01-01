// InputSourceAdapter.js — 角色控制输入源路由器与 DOM 键鼠绑定器（<=210L · 决策 #186 瘦身拆分自 635L · 100% API 零回归）。
// 聚合导出 16B InputCommand 编解码与 4 类输入源，并提供实体-槽位防鬼畜切换路由与浏览器失焦防卡键绑定。

import {
  INPUT_SOURCE_TYPES,
  ACTION_BITS,
  INPUT_COMMAND_BYTE_LENGTH,
  createInputCommand,
  hasActionBit,
} from '../core/InputActionContract.js';
import {
  sanitizeFinite,
  packInputCommandToBytes,
  unpackInputCommandFromBytes,
  createManualInputSource,
  createGamepadInputSource,
  createScriptedAiInputSource,
  createNetworkInputSource,
} from './InputCommandCodecAndSources.js';

export {
  INPUT_SOURCE_TYPES,
  ACTION_BITS,
  INPUT_COMMAND_BYTE_LENGTH,
  createInputCommand,
  hasActionBit,
  packInputCommandToBytes,
  unpackInputCommandFromBytes,
  createManualInputSource,
  createGamepadInputSource,
  createScriptedAiInputSource,
  createNetworkInputSource,
};

/**
 * 实体-输入源路由器：
 *   - 保障单人切四主角的 0.35s 防鬼畜冷却；
 *   - 保障本地 2P 同屏下 1P/2P 不可抢控同一主角；
 *   - 切换或 2P 退出时自动将原角色无缝交回协战 AI 输入源。
 */
export function createEntityControlRouter(options = {}) {
  const switchCooldownSeconds = Math.max(0, sanitizeFinite(options.switchCooldownSeconds, 0.35));
  const entities = new Map(), slotSources = new Map(), slotToEntity = new Map(), entityToSlot = new Map(), slotLastSwitchTime = new Map();

  function registerEntity(entityId, config = {}) {
    if (!entityId || typeof entityId !== 'string') throw new Error('registerEntity 需要非空字符串 entityId');
    entities.set(entityId, { entityId, fallbackAiSource: config.fallbackAiSource || null });
  }

  function unregisterEntity(entityId) {
    const ownerSlot = entityToSlot.get(entityId);
    if (ownerSlot) { slotToEntity.delete(ownerSlot); entityToSlot.delete(entityId); }
    return entities.delete(entityId);
  }

  function bindSlotToSource(slotId, inputSource) {
    if (!slotId || !inputSource || typeof inputSource.sample !== 'function') {
      throw new Error('bindSlotToSource 需要合法 slotId 与实现 sample() 的 inputSource');
    }
    slotSources.set(slotId, inputSource);
  }

  function assignSlotToEntity(slotId, entityId, { nowSeconds = 0, force = false } = {}) {
    if (!entities.has(entityId)) return { ok: false, reason: 'ENTITY_NOT_FOUND', previousEntityId: slotToEntity.get(slotId) || null };
    if (!slotSources.has(slotId)) return { ok: false, reason: 'SLOT_SOURCE_UNBOUND', previousEntityId: slotToEntity.get(slotId) || null };

    const currentOwnerSlot = entityToSlot.get(entityId);
    if (currentOwnerSlot && currentOwnerSlot !== slotId) {
      return { ok: false, reason: 'ENTITY_OCCUPIED_BY_OTHER_SLOT', occupiedBySlot: currentOwnerSlot, previousEntityId: slotToEntity.get(slotId) || null };
    }

    const previousEntityId = slotToEntity.get(slotId) || null;
    if (previousEntityId === entityId) return { ok: true, reason: 'ALREADY_ASSIGNED', previousEntityId };

    const lastTime = slotLastSwitchTime.get(slotId), now = sanitizeFinite(nowSeconds, 0);
    if (!force && lastTime !== undefined && now - lastTime < switchCooldownSeconds) {
      return { ok: false, reason: 'SWITCH_COOLDOWN', cooldownRemainingSeconds: Number((switchCooldownSeconds - (now - lastTime)).toFixed(3)), previousEntityId };
    }

    if (previousEntityId) {
      entityToSlot.delete(previousEntityId);
      entities.get(previousEntityId)?.fallbackAiSource?.resetTransient?.();
    }
    slotToEntity.set(slotId, entityId);
    entityToSlot.set(entityId, slotId);
    slotLastSwitchTime.set(slotId, now);
    slotSources.get(slotId)?.resetTransient?.();
    return { ok: true, reason: 'ASSIGNED', previousEntityId, entityId };
  }

  function releaseSlot(slotId) {
    const ownedEntityId = slotToEntity.get(slotId);
    if (!ownedEntityId) return null;
    slotToEntity.delete(slotId); entityToSlot.delete(ownedEntityId);
    entities.get(ownedEntityId)?.fallbackAiSource?.resetTransient?.();
    return ownedEntityId;
  }

  function sampleEntityCommand(entityId, context = {}) {
    const ownerSlot = entityToSlot.get(entityId);
    if (ownerSlot) {
      const source = slotSources.get(ownerSlot);
      if (source) return source.sample({ ...context, entityId, slotId: ownerSlot });
    }
    const entityRecord = entities.get(entityId);
    if (entityRecord?.fallbackAiSource) return entityRecord.fallbackAiSource.sample({ ...context, entityId, slotId: 'ai_fallback' });
    return createInputCommand({ tick: sanitizeFinite(context.tick, 0), sourceType: INPUT_SOURCE_TYPES.SQUAD_AI, slotId: 'unassigned' });
  }

  function getControlBindingsSnapshot() {
    const bindings = [];
    for (const [entityId, record] of entities.entries()) {
      const slotId = entityToSlot.get(entityId) || null;
      const activeSource = slotId ? slotSources.get(slotId) : record.fallbackAiSource;
      bindings.push({ entityId, controlledBySlot: slotId, activeSourceId: activeSource?.id || null, activeSourceType: activeSource?.sourceType || 'none' });
    }
    return bindings;
  }

  return {
    switchCooldownSeconds, registerEntity, unregisterEntity, bindSlotToSource,
    assignSlotToEntity, releaseSlot, sampleEntityCommand, getControlBindingsSnapshot,
  };
}

/** 可选浏览器 DOM 键鼠输入绑定器（与纯逻辑解耦，内置 window.blur / visibilitychange 清空防卡键）。 */
export function attachDomKeyboardInput(targetWindow, manualInputSource) {
  if (!targetWindow || !manualInputSource) return { dispose() {} };
  const pressedKeys = new Set();

  function recomputeMoveAxis() {
    const moveX = (pressedKeys.has('KeyD') ? 1 : 0) - (pressedKeys.has('KeyA') ? 1 : 0);
    const moveZ = (pressedKeys.has('KeyW') ? 1 : 0) - (pressedKeys.has('KeyS') ? 1 : 0);
    const shiftDown = pressedKeys.has('ShiftLeft') || pressedKeys.has('ShiftRight');
    manualInputSource.setMoveAxis(moveX, moveZ);
    manualInputSource.setActionHeld(ACTION_BITS.FAST_SLIDE, shiftDown);
    manualInputSource.setActionHeld(ACTION_BITS.SPRINT, shiftDown);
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

  function onKeyUp(event) { pressedKeys.delete(event.code); recomputeMoveAxis(); }
  function onBlurOrHidden() { pressedKeys.clear(); manualInputSource.clearAll(); }

  targetWindow.addEventListener('keydown', onKeyDown);
  targetWindow.addEventListener('keyup', onKeyUp);
  targetWindow.addEventListener('blur', onBlurOrHidden);
  targetWindow.document?.addEventListener('visibilitychange', onBlurOrHidden);

  return {
    dispose() {
      targetWindow.removeEventListener('keydown', onKeyDown);
      targetWindow.removeEventListener('keyup', onKeyUp);
      targetWindow.removeEventListener('blur', onBlurOrHidden);
      targetWindow.document?.removeEventListener('visibilitychange', onBlurOrHidden);
      onBlurOrHidden();
    },
  };
}
