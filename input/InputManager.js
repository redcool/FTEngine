// InputManager.js — L2 输入域多端统一输入管理器编排器（<=240L · 决策 #185 瘦身拆分自 586L · 100% API 零回归）。
// 整合键鼠 / 多手柄 / 触屏 / AI Agent 试玩输入、250ms 混合设备提示防抖、无障碍灵敏度档案与失焦防卡键守卫。

import { ACTION_BITS, INPUT_SOURCE_TYPES, createInputCommand } from '../core/InputActionContract.js';
import { detectRuntimeDeviceProfile } from '../core/DeviceDispatchTools.js';
import {
  DEFAULT_MIXED_DEVICE_DEBOUNCE_MS,
  createInputAccessibilityProfile,
  createMixedDevicePromptDebouncer,
} from './InputAccessibilityAndDebounce.js';
import {
  DEFAULT_ACTION_KEY_BINDINGS,
  DEFAULT_DEVICE_PROMPTS,
  DEFAULT_GAMEPAD_BUTTON_BINDINGS,
  INPUT_DEVICE_CHANGED_EVENT,
  INPUT_DEVICE_TYPES,
  applyRadialDeadzone,
  clampScalar,
  sanitizeFinite,
} from './InputBindingsAndPrompts.js';
import {
  bindDomInputGuardListeners,
  evaluateOpticsLookDelta,
  sampleConnectedGamepads,
  sampleKeyboardInputState,
} from './InputDeviceSampler.js';

export {
  INPUT_DEVICE_TYPES,
  INPUT_DEVICE_CHANGED_EVENT,
  DEFAULT_DEVICE_PROMPTS,
  DEFAULT_ACTION_KEY_BINDINGS,
  DEFAULT_GAMEPAD_BUTTON_BINDINGS,
  applyRadialDeadzone,
};

/** 创建多端热插拔统一输入管理器（键鼠 / SteamDeck 多手柄 / 触屏 / AI Agent 试玩 + 失焦清键守卫）。 */
export function createInputManager({
  eventBus = null,
  targetWindow = typeof window !== 'undefined' ? window : null,
  targetDocument = typeof document !== 'undefined' ? document : null,
  slotId = 'player_0',
  moveDeadzone = 0.14,
  opticsDeadzone = 0.18,
  opticsCurvePower = 1.8,
  opticsSensitivity = 1.0,
  deviceSwitchDebounceMs = DEFAULT_MIXED_DEVICE_DEBOUNCE_MS,
  nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  accessibilityProfile = null,
  agentPlaytestProvider = null,
} = {}) {
  const keyBindings = new Map(Object.entries(DEFAULT_ACTION_KEY_BINDINGS));
  const gamepadBindings = new Map(Object.entries(DEFAULT_GAMEPAD_BUTTON_BINDINGS).map(([k, v]) => [Number(k), v]));
  const deviceDebouncer = createMixedDevicePromptDebouncer({ debounceMs: deviceSwitchDebounceMs, nowMs });
  const accessibility = createInputAccessibilityProfile(accessibilityProfile);
  let agentProvider = agentPlaytestProvider || null;

  const pressedKeys = new Set();
  const connectedGamepads = new Map();
  let activeGamepadIndex = -1, activeDevice = INPUT_DEVICE_TYPES.KEYBOARD;
  let deviceSwitchCount = 0, blurResetCount = 0, seq = 0;
  let mouseDeltaX = 0, mouseDeltaY = 0, mouseButtonsMask = 0, aimYawRadians = 0, aimPitchRadians = 0;
  const touchState = { moveX: 0, moveZ: 0, lookX: 0, lookY: 0, actionBits: 0, activePointers: new Set() };
  let lastOpticsLook = { x: 0, y: 0, magnitude: 0, inDeadzone: true };
  let disposed = false;

  const getActivePrompts = (device = activeDevice) => DEFAULT_DEVICE_PROMPTS[device] || DEFAULT_DEVICE_PROMPTS[INPUT_DEVICE_TYPES.KEYBOARD];

  function setActiveDevice(nextDevice, reason = 'input', { force = false } = {}) {
    if (nextDevice !== INPUT_DEVICE_TYPES.KEYBOARD && nextDevice !== INPUT_DEVICE_TYPES.GAMEPAD && nextDevice !== INPUT_DEVICE_TYPES.TOUCH) return false;
    if (!deviceDebouncer.canSwitchDevice(activeDevice, nextDevice, { force })) return false;
    const previousDevice = activeDevice;
    activeDevice = nextDevice;
    deviceSwitchCount += 1;
    deviceDebouncer.recordSwitchAccepted();
    eventBus?.emit?.(INPUT_DEVICE_CHANGED_EVENT, { previousDevice, device: activeDevice, prompts: getActivePrompts(activeDevice), reason, activeGamepadIndex });
    return true;
  }

  /** 失焦 / 切后台 / pointercancel 全键与摇杆归零防卡键守卫。 */
  function resetAllInputs(reason = 'manual_reset') {
    pressedKeys.clear();
    mouseDeltaX = 0; mouseDeltaY = 0; mouseButtonsMask = 0;
    touchState.moveX = 0; touchState.moveZ = 0; touchState.lookX = 0; touchState.lookY = 0;
    touchState.actionBits = 0; touchState.activePointers.clear();
    accessibility.resetToggleLatches();
    agentProvider?.clearAllInputs?.();
    lastOpticsLook = { x: 0, y: 0, magnitude: 0, inDeadzone: true };
    if (reason === 'blur' || reason === 'visibilitychange' || reason === 'pointercancel') blurResetCount += 1;
    eventBus?.emit?.('input:guard_reset', { reason, blurResetCount });
  }

  function handleKeyDown(code) {
    if (disposed || !code) return;
    pressedKeys.add(String(code));
    agentProvider?.notifyHumanInput?.('keydown');
    setActiveDevice(INPUT_DEVICE_TYPES.KEYBOARD, 'keydown');
  }

  function handleKeyUp(code) {
    if (disposed || !code) return;
    pressedKeys.delete(String(code));
  }

  function handlePointerMove(dx, dy, pointerType = 'mouse') {
    if (disposed) return;
    const ndx = sanitizeFinite(dx, 0), ndy = sanitizeFinite(dy, 0);
    if (Math.hypot(ndx, ndy) < 1e-4) return;
    if (pointerType === 'touch') {
      touchState.lookX = clampScalar(ndx, -1, 1); touchState.lookY = clampScalar(ndy, -1, 1);
      agentProvider?.notifyHumanInput?.('touch_look');
      setActiveDevice(INPUT_DEVICE_TYPES.TOUCH, 'touch_look');
    } else {
      mouseDeltaX += ndx; mouseDeltaY += ndy;
      agentProvider?.notifyHumanInput?.('mousemove');
      setActiveDevice(INPUT_DEVICE_TYPES.KEYBOARD, 'mousemove');
    }
  }

  function handleMouseButton(button, isDown) {
    if (disposed) return;
    const bit = button === 0 ? ACTION_BITS.ATTACK_LIGHT : button === 2 ? ACTION_BITS.ATTACK_HEAVY : 0;
    if (!bit) return;
    if (isDown) {
      mouseButtonsMask |= bit;
      agentProvider?.notifyHumanInput?.('mousedown');
      setActiveDevice(INPUT_DEVICE_TYPES.KEYBOARD, 'mousedown');
    } else {
      mouseButtonsMask &= ~bit;
    }
  }

  function setTouchVirtualStick(moveX = 0, moveZ = 0, pointerId = 'stick_left') {
    if (disposed) return;
    const mx = clampScalar(sanitizeFinite(moveX, 0), -1, 1), mz = clampScalar(sanitizeFinite(moveZ, 0), -1, 1);
    touchState.moveX = mx; touchState.moveZ = mz;
    if (Math.hypot(mx, mz) > 0.05) {
      touchState.activePointers.add(String(pointerId));
      agentProvider?.notifyHumanInput?.('touch_stick');
      setActiveDevice(INPUT_DEVICE_TYPES.TOUCH, 'touch_stick');
    } else {
      touchState.activePointers.delete(String(pointerId));
    }
  }

  function setTouchActionButton(actionBit, isDown) {
    if (disposed) return;
    const bit = Math.trunc(sanitizeFinite(actionBit, 0)) & 0xffff;
    if (isDown) {
      touchState.actionBits |= bit;
      agentProvider?.notifyHumanInput?.('touch_button');
      setActiveDevice(INPUT_DEVICE_TYPES.TOUCH, 'touch_button');
    } else {
      touchState.actionBits &= ~bit;
    }
  }

  function handleGamepadConnected(gamepad) {
    if (disposed || !gamepad) return;
    const idx = Math.trunc(sanitizeFinite(gamepad.index, 0));
    const gpId = String(gamepad.id || `Gamepad-${idx}`);
    const gpProfile = detectRuntimeDeviceProfile({ gamepadId: gpId, userAgent: '', platform: '' });
    connectedGamepads.set(idx, { index: idx, id: gpId, isSteamDeck: gpProfile.isSteamDeck });
    if (activeGamepadIndex < 0) activeGamepadIndex = idx;
  }

  function handleGamepadDisconnected(gamepad) {
    if (disposed || !gamepad) return;
    const idx = Math.trunc(sanitizeFinite(gamepad.index, 0));
    connectedGamepads.delete(idx);
    if (activeGamepadIndex === idx) {
      const next = connectedGamepads.keys().next();
      activeGamepadIndex = next.done ? -1 : next.value;
    }
  }

  /** 轮询多端输入（键鼠/手柄/触屏/AI Agent 试玩），输出标准 InputCommand 并应用无障碍与防抖策略。 */
  function poll(tick = 0, { gamepadsOverride = null, opticsMode = false, dtSec = 1 / 60, observation = null } = {}) {
    if (disposed) return createInputCommand({ seq, tick, slotId });
    seq += 1;

    const kb = sampleKeyboardInputState(pressedKeys, keyBindings, mouseButtonsMask);
    const gp = sampleConnectedGamepads({
      gamepadsOverride, connectedGamepads, gamepadBindings, moveDeadzone, opticsDeadzone,
      onGamepadDetected: handleGamepadConnected,
    });
    if (gp.hasActivity) {
      activeGamepadIndex = gp.index;
      agentProvider?.notifyHumanInput?.('gamepad_poll');
      setActiveDevice(INPUT_DEVICE_TYPES.GAMEPAD, 'gamepad_poll');
    }

    lastOpticsLook = evaluateOpticsLookDelta({
      activeDevice, gpLookRawX: gp.lookRawX, gpLookRawY: gp.lookRawY, touchState,
      mouseDeltaX, mouseDeltaY, opticsDeadzone, opticsCurvePower, opticsSensitivity, opticsMode, accessibility,
    });
    aimYawRadians += lastOpticsLook.x * 0.12;
    aimPitchRadians = clampScalar(aimPitchRadians + lastOpticsLook.y * 0.1, -1.45, 1.45);
    mouseDeltaX = 0; mouseDeltaY = 0;

    const hasHumanActivity = pressedKeys.size > 0 || mouseButtonsMask !== 0 || touchState.activePointers.size > 0
      || touchState.actionBits !== 0 || gp.bits !== 0 || Math.hypot(gp.moveX, gp.moveZ) > 0.01;
    if (agentProvider && !hasHumanActivity && agentProvider.hasActiveOutput?.()) {
      const agentCmd = agentProvider.sample({ tick, dtSec, observation });
      return createInputCommand({ ...agentCmd, seq, tick, slotId, sourceType: INPUT_SOURCE_TYPES.AGENT_PLAYTEST });
    }

    const finalBits = accessibility.applyActionToggleModes(kb.bits | gp.bits | touchState.actionBits);
    const finalMoveX = activeDevice === INPUT_DEVICE_TYPES.GAMEPAD ? gp.moveX : (activeDevice === INPUT_DEVICE_TYPES.TOUCH ? touchState.moveX : kb.moveX);
    const finalMoveZ = activeDevice === INPUT_DEVICE_TYPES.GAMEPAD ? gp.moveZ : (activeDevice === INPUT_DEVICE_TYPES.TOUCH ? touchState.moveZ : kb.moveZ);
    const sourceType = activeDevice === INPUT_DEVICE_TYPES.GAMEPAD ? INPUT_SOURCE_TYPES.MANUAL_GAMEPAD : INPUT_SOURCE_TYPES.MANUAL_KEYBOARD_MOUSE;

    const cmd = createInputCommand({ seq, tick, moveX: finalMoveX, moveZ: finalMoveZ, aimYawRadians, aimPitchRadians, actionBits: finalBits, sourceType, slotId });
    agentProvider?.recordExternalCommand?.(cmd, dtSec);
    return cmd;
  }

  function rebindKeyAction(keyCode, actionBit) {
    if (!keyCode) return false;
    keyBindings.set(String(keyCode), Math.trunc(sanitizeFinite(actionBit, 0)) & 0xffff);
    return true;
  }

  function rebindGamepadAction(buttonIndex, actionBit) {
    const idx = Math.trunc(sanitizeFinite(buttonIndex, -1));
    if (idx < 0) return false;
    gamepadBindings.set(idx, Math.trunc(sanitizeFinite(actionBit, 0)) & 0xffff);
    return true;
  }

  const unbindDomListeners = bindDomInputGuardListeners({
    targetWindow, targetDocument,
    handlers: { handleKeyDown, handleKeyUp, resetAllInputs, handleGamepadConnected, handleGamepadDisconnected },
  });

  function getDiagnostics() {
    return {
      activeDevice, prompts: getActivePrompts(activeDevice), deviceSwitchCount, blurResetCount,
      debounce: deviceDebouncer.getStats(), accessibilityProfile: accessibility.getProfile(),
      agentPlaytest: agentProvider?.getStateSnapshot?.() || null,
      connectedGamepads: Array.from(connectedGamepads.values()), activeGamepadIndex,
      pressedKeyCount: pressedKeys.size, lastOpticsLook: { ...lastOpticsLook }, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    resetAllInputs('dispose');
    unbindDomListeners();
  }

  return {
    handleKeyDown, handleKeyUp, handlePointerMove, handleMouseButton,
    setTouchVirtualStick, setTouchActionButton, handleGamepadConnected, handleGamepadDisconnected,
    setActiveDevice, getActiveDevice: () => activeDevice, getActivePrompts, resetAllInputs,
    rebindKeyAction, rebindGamepadAction,
    attachAgentPlaytestProvider: (provider) => { agentProvider = provider || null; return Boolean(agentProvider); },
    detachAgentPlaytestProvider: () => { const prev = agentProvider; agentProvider = null; return prev; },
    getAgentPlaytestProvider: () => agentProvider,
    setAccessibilityProfile: (patch) => accessibility.update(patch),
    updateAccessibility: (patch) => accessibility.update(patch),
    getAccessibilityProfile: () => accessibility.getProfile(),
    setDeviceSwitchDebounceMs: (ms) => deviceDebouncer.setDebounceMs(ms),
    getActionMap: () => ({ keys: Object.fromEntries(keyBindings.entries()), gamepadButtons: Object.fromEntries(gamepadBindings.entries()) }),
    poll, getDiagnostics, getDebugSnapshot: getDiagnostics, dispose,
  };
}
