// InputManager.js — L2 输入域多端统一输入管理器（FTEngine v0.1.4.0 Stage R3C）。
// 职责：
//   1. 整合键鼠 / SteamDeck 内置与外接多手柄（Gamepad API 热插拔）/ 390×844 移动端虚拟摇杆与触屏按钮；
//   2. 圆桌硬需求 #1：last-input-wins 活跃设备提示图标广播（经 L1 core/EngineEventBus 派发 'input:device_changed'），
//      输出 keyboard('[E]') / gamepad('(A)') / touch('点击交互') 标准化提示；
//   3. 圆桌硬需求 #2：望远镜/右摇杆独立径向死区与非线性灵敏度响应曲线；
//   4. 圆桌硬需求 #3：内置与 WindowInputGuard 同源的 blur / visibilitychange / pointercancel 全键归零防卡键守卫；
//   5. 动作重映射（Action Map）与 L1 core/InputActionContract.js 100% 对齐（零跨 L2 依赖）。

import {
  ACTION_BITS,
  INPUT_SOURCE_TYPES,
  createInputCommand,
} from '../core/InputActionContract.js';
import { detectRuntimeDeviceProfile } from '../core/DeviceDispatchTools.js';
import {
  DEFAULT_MIXED_DEVICE_DEBOUNCE_MS,
  createInputAccessibilityProfile,
  createMixedDevicePromptDebouncer,
} from './InputAccessibilityAndDebounce.js';

export const INPUT_DEVICE_TYPES = Object.freeze({
  KEYBOARD: 'keyboard',
  GAMEPAD: 'gamepad',
  TOUCH: 'touch',
});

export const INPUT_DEVICE_CHANGED_EVENT = 'input:device_changed';

export const DEFAULT_DEVICE_PROMPTS = Object.freeze({
  [INPUT_DEVICE_TYPES.KEYBOARD]: Object.freeze({
    device: INPUT_DEVICE_TYPES.KEYBOARD,
    interact: '[E]',
    roll: '[Space]',
    sprint: '[Shift]',
    attackLight: '[LMB]',
    attackHeavy: '[RMB]',
    opticsToggle: '[F]',
    opticsZoom: '[Wheel]',
    spotMark: '[Q]',
    switchNext: '[Tab]',
  }),
  [INPUT_DEVICE_TYPES.GAMEPAD]: Object.freeze({
    device: INPUT_DEVICE_TYPES.GAMEPAD,
    interact: '(A)',
    roll: '(B)',
    sprint: '(LB)',
    attackLight: '(RB)',
    attackHeavy: '(RT)',
    opticsToggle: '(RS)',
    opticsZoom: '(D-Pad Up)',
    spotMark: '(Y)',
    switchNext: '(D-Pad Right)',
  }),
  [INPUT_DEVICE_TYPES.TOUCH]: Object.freeze({
    device: INPUT_DEVICE_TYPES.TOUCH,
    interact: '点击交互',
    roll: '翻滚键',
    sprint: '冲刺键',
    attackLight: '轻击键',
    attackHeavy: '重击键',
    opticsToggle: '望远镜',
    opticsZoom: '变焦',
    spotMark: '标记',
    switchNext: '切人',
  }),
});

export const DEFAULT_ACTION_KEY_BINDINGS = Object.freeze({
  KeyE: ACTION_BITS.INTERACT_CLIMB,
  Space: ACTION_BITS.ROLL,
  ShiftLeft: ACTION_BITS.SPRINT,
  ShiftRight: ACTION_BITS.SPRINT,
  KeyF: ACTION_BITS.OPTICS_TOGGLE,
  KeyZ: ACTION_BITS.OPTICS_ZOOM,
  KeyQ: ACTION_BITS.SPOT_MARK,
  KeyJ: ACTION_BITS.ATTACK_LIGHT,
  KeyK: ACTION_BITS.ATTACK_HEAVY,
  KeyV: ACTION_BITS.MANTLE,
  KeyC: ACTION_BITS.FAST_SLIDE,
  Tab: ACTION_BITS.SWITCH_NEXT,
});

export const DEFAULT_GAMEPAD_BUTTON_BINDINGS = Object.freeze({
  0: ACTION_BITS.INTERACT_CLIMB, // A / Cross
  1: ACTION_BITS.ROLL,           // B / Circle
  2: ACTION_BITS.MANTLE,         // X / Square
  3: ACTION_BITS.SPOT_MARK,      // Y / Triangle
  4: ACTION_BITS.SPRINT,         // LB
  5: ACTION_BITS.ATTACK_LIGHT,   // RB
  7: ACTION_BITS.ATTACK_HEAVY,   // RT
  11: ACTION_BITS.OPTICS_TOGGLE, // RS click
  12: ACTION_BITS.OPTICS_ZOOM,   // D-Pad Up
  15: ACTION_BITS.SWITCH_NEXT,   // D-Pad Right
});

function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clamp(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

/**
 * 望远镜 / 右摇杆独立径向死区 + 幂次灵敏度响应曲线：
 *   输入模长 <= deadzone 时严格归零（零微漂移），超出后按平滑重映射曲线输出。
 */
export function applyRadialDeadzone(
  rawX = 0,
  rawY = 0,
  {
    deadzone = 0.16,
    outerDeadzone = 0.96,
    curvePower = 1.65,
    sensitivity = 1.0,
  } = {}
) {
  const x = sanitizeFinite(rawX, 0);
  const y = sanitizeFinite(rawY, 0);
  const dz = clamp(sanitizeFinite(deadzone, 0.16), 0, 0.7);
  const outer = clamp(sanitizeFinite(outerDeadzone, 0.96), dz + 0.05, 1.0);
  const power = clamp(sanitizeFinite(curvePower, 1.65), 1.0, 4.0);
  const sens = clamp(sanitizeFinite(sensitivity, 1.0), 0.1, 5.0);

  const mag = Math.hypot(x, y);
  if (mag <= dz || mag < 1e-6) {
    return { x: 0, y: 0, magnitude: 0, inDeadzone: true };
  }

  const normalized = clamp((mag - dz) / Math.max(1e-4, outer - dz), 0, 1);
  const curved = Math.pow(normalized, power) * sens;
  const invMag = 1 / mag;
  return {
    x: Number((x * invMag * curved).toFixed(4)),
    y: Number((y * invMag * curved).toFixed(4)),
    magnitude: Number(curved.toFixed(4)),
    inDeadzone: false,
  };
}

/**
 * 创建多端热插拔统一输入管理器（键鼠 / SteamDeck 多手柄 / 390×844 触屏 + last-input-wins + 失焦清键守卫）。
 */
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
  const gamepadBindings = new Map(
    Object.entries(DEFAULT_GAMEPAD_BUTTON_BINDINGS).map(([k, v]) => [Number(k), v])
  );
  const deviceDebouncer = createMixedDevicePromptDebouncer({ debounceMs: deviceSwitchDebounceMs, nowMs });
  const accessibility = createInputAccessibilityProfile(accessibilityProfile);
  let agentProvider = agentPlaytestProvider || null;

  const pressedKeys = new Set();
  const connectedGamepads = new Map();
  let activeGamepadIndex = -1;
  let activeDevice = INPUT_DEVICE_TYPES.KEYBOARD;
  let deviceSwitchCount = 0;
  let blurResetCount = 0;
  let seq = 0;

  let mouseDeltaX = 0;
  let mouseDeltaY = 0;
  let mouseButtonsMask = 0;
  let aimYawRadians = 0;
  let aimPitchRadians = 0;

  const touchState = {
    moveX: 0,
    moveZ: 0,
    lookX: 0,
    lookY: 0,
    actionBits: 0,
    activePointers: new Set(),
  };

  let lastOpticsLook = { x: 0, y: 0, magnitude: 0, inDeadzone: true };
  let disposed = false;

  function getActivePrompts(device = activeDevice) {
    return DEFAULT_DEVICE_PROMPTS[device] || DEFAULT_DEVICE_PROMPTS[INPUT_DEVICE_TYPES.KEYBOARD];
  }

  function setActiveDevice(nextDevice, reason = 'input', { force = false } = {}) {
    if (
      nextDevice !== INPUT_DEVICE_TYPES.KEYBOARD &&
      nextDevice !== INPUT_DEVICE_TYPES.GAMEPAD &&
      nextDevice !== INPUT_DEVICE_TYPES.TOUCH
    ) {
      return false;
    }
    if (!deviceDebouncer.canSwitchDevice(activeDevice, nextDevice, { force })) return false;
    const previousDevice = activeDevice;
    activeDevice = nextDevice;
    deviceSwitchCount += 1;
    deviceDebouncer.recordSwitchAccepted();

    const payload = {
      previousDevice,
      device: activeDevice,
      prompts: getActivePrompts(activeDevice),
      reason,
      activeGamepadIndex,
    };
    if (eventBus && typeof eventBus.emit === 'function') {
      eventBus.emit(INPUT_DEVICE_CHANGED_EVENT, payload);
    }
    return true;
  }

  /**
   * 失焦 / 切后台 / pointercancel 全键与摇杆归零防卡键守卫（与 WindowInputGuard 同源）。
   */
  function resetAllInputs(reason = 'manual_reset') {
    pressedKeys.clear();
    mouseDeltaX = 0;
    mouseDeltaY = 0;
    mouseButtonsMask = 0;
    touchState.moveX = 0;
    touchState.moveZ = 0;
    touchState.lookX = 0;
    touchState.lookY = 0;
    touchState.actionBits = 0;
    touchState.activePointers.clear();
    accessibility.resetToggleLatches();
    agentProvider?.clearAllInputs?.();
    lastOpticsLook = { x: 0, y: 0, magnitude: 0, inDeadzone: true };
    if (reason === 'blur' || reason === 'visibilitychange' || reason === 'pointercancel') {
      blurResetCount += 1;
    }
    if (eventBus && typeof eventBus.emit === 'function') {
      eventBus.emit('input:guard_reset', { reason, blurResetCount });
    }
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
    const ndx = sanitizeFinite(dx, 0);
    const ndy = sanitizeFinite(dy, 0);
    if (Math.hypot(ndx, ndy) < 1e-4) return;
    if (pointerType === 'touch') {
      touchState.lookX = clamp(ndx, -1, 1);
      touchState.lookY = clamp(ndy, -1, 1);
      agentProvider?.notifyHumanInput?.('touch_look');
      setActiveDevice(INPUT_DEVICE_TYPES.TOUCH, 'touch_look');
    } else {
      mouseDeltaX += ndx;
      mouseDeltaY += ndy;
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
    const mx = clamp(sanitizeFinite(moveX, 0), -1, 1);
    const mz = clamp(sanitizeFinite(moveZ, 0), -1, 1);
    touchState.moveX = mx;
    touchState.moveZ = mz;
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
    connectedGamepads.set(idx, {
      index: idx,
      id: gpId,
      isSteamDeck: gpProfile.isSteamDeck,
    });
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

  /**
   * 轮询多手柄（支持 SteamDeck 内置 + 外接手柄热切），返回标准化控制指令与望远镜死区输出。
   */
  function poll(tick = 0, { gamepadsOverride = null, opticsMode = false, dtSec = 1 / 60, observation = null } = {}) {
    if (disposed) return createInputCommand({ seq, tick, slotId });
    seq += 1;

    // 1) 汇总键鼠
    let kbMoveX = (pressedKeys.has('KeyD') || pressedKeys.has('ArrowRight') ? 1 : 0)
      - (pressedKeys.has('KeyA') || pressedKeys.has('ArrowLeft') ? 1 : 0);
    let kbMoveZ = (pressedKeys.has('KeyS') || pressedKeys.has('ArrowDown') ? 1 : 0)
      - (pressedKeys.has('KeyW') || pressedKeys.has('ArrowUp') ? 1 : 0);
    let kbBits = mouseButtonsMask;
    for (const code of pressedKeys) {
      const b = keyBindings.get(code);
      if (b) kbBits |= b;
    }

    // 2) 汇总多手柄（支持外部注入测试帧或浏览器 navigator.getGamepads）
    let gpMoveX = 0;
    let gpMoveZ = 0;
    let gpBits = 0;
    let gpLookRawX = 0;
    let gpLookRawY = 0;

    const pads = Array.isArray(gamepadsOverride)
      ? gamepadsOverride
      : (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
          ? Array.from(navigator.getGamepads() || [])
          : []);

    for (let i = 0; i < pads.length; i += 1) {
      const pad = pads[i];
      if (!pad || pad.connected === false) continue;
      if (!connectedGamepads.has(pad.index)) handleGamepadConnected(pad);

      const lx = sanitizeFinite(pad.axes?.[0], 0);
      const ly = sanitizeFinite(pad.axes?.[1], 0);
      const rx = sanitizeFinite(pad.axes?.[2], 0);
      const ry = sanitizeFinite(pad.axes?.[3], 0);

      const leftStick = applyRadialDeadzone(lx, ly, { deadzone: moveDeadzone, curvePower: 1.25 });
      let padButtons = 0;
      const btns = Array.isArray(pad.buttons) ? pad.buttons : [];
      for (const [btnIdx, actionBit] of gamepadBindings.entries()) {
        const b = btns[btnIdx];
        if (b && (b.pressed || sanitizeFinite(b.value, 0) > 0.5)) {
          padButtons |= actionBit;
        }
      }

      const rightMag = Math.hypot(rx, ry);
      const hasActivity = !leftStick.inDeadzone || rightMag > opticsDeadzone || padButtons !== 0;
      if (hasActivity) {
        activeGamepadIndex = pad.index;
        agentProvider?.notifyHumanInput?.('gamepad_poll');
        setActiveDevice(INPUT_DEVICE_TYPES.GAMEPAD, 'gamepad_poll');
        gpMoveX = leftStick.x;
        gpMoveZ = leftStick.y;
        gpLookRawX = rx;
        gpLookRawY = ry;
        gpBits |= padButtons;
        break;
      }
    }

    // 3) 望远镜/右摇杆独立径向死区与曲线求值
    const lookSrcX = activeDevice === INPUT_DEVICE_TYPES.GAMEPAD
      ? gpLookRawX
      : activeDevice === INPUT_DEVICE_TYPES.TOUCH
        ? touchState.lookX
        : mouseDeltaX * 0.01;
    const lookSrcY = activeDevice === INPUT_DEVICE_TYPES.GAMEPAD
      ? gpLookRawY
      : activeDevice === INPUT_DEVICE_TYPES.TOUCH
        ? touchState.lookY
        : mouseDeltaY * 0.01;

    const rawOptics = applyRadialDeadzone(lookSrcX, lookSrcY, {
      deadzone: activeDevice === INPUT_DEVICE_TYPES.GAMEPAD ? opticsDeadzone : 0.02,
      curvePower: opticsMode ? opticsCurvePower : 1.35,
      sensitivity: opticsSensitivity,
    });
    const adjLook = accessibility.applyLookAdjustments(rawOptics.x, rawOptics.y, { isAiming: Boolean(opticsMode) });
    lastOpticsLook = { x: adjLook.x, y: adjLook.y, magnitude: Number(Math.hypot(adjLook.x, adjLook.y).toFixed(4)), inDeadzone: rawOptics.inDeadzone };

    aimYawRadians += lastOpticsLook.x * 0.12;
    aimPitchRadians = clamp(aimPitchRadians + lastOpticsLook.y * 0.1, -1.45, 1.45);
    mouseDeltaX = 0;
    mouseDeltaY = 0;

    // 4) 若已挂载 AI Agent 试玩驱动且未被人类接管，经完全相同语义通道输出标准 InputCommand
    const hasHumanActivity = pressedKeys.size > 0 || mouseButtonsMask !== 0 || touchState.activePointers.size > 0 || touchState.actionBits !== 0 || gpBits !== 0 || Math.hypot(gpMoveX, gpMoveZ) > 0.01;
    if (agentProvider && !hasHumanActivity && agentProvider.hasActiveOutput?.()) {
      const agentCmd = agentProvider.sample({ tick, dtSec, observation });
      return createInputCommand({ ...agentCmd, seq, tick, slotId, sourceType: INPUT_SOURCE_TYPES.AGENT_PLAYTEST });
    }

    // 5) 按 last-input-wins 选择最终移动轴与动作位（应用 Hold vs Toggle 锁存语义）
    let finalMoveX = kbMoveX;
    let finalMoveZ = kbMoveZ;
    let finalBits = accessibility.applyActionToggleModes(kbBits | gpBits | touchState.actionBits);
    let sourceType = INPUT_SOURCE_TYPES.MANUAL_KEYBOARD_MOUSE;

    if (activeDevice === INPUT_DEVICE_TYPES.GAMEPAD) {
      finalMoveX = gpMoveX;
      finalMoveZ = gpMoveZ;
      sourceType = INPUT_SOURCE_TYPES.MANUAL_GAMEPAD;
    } else if (activeDevice === INPUT_DEVICE_TYPES.TOUCH) {
      finalMoveX = touchState.moveX;
      finalMoveZ = touchState.moveZ;
      sourceType = INPUT_SOURCE_TYPES.MANUAL_KEYBOARD_MOUSE;
    }

    const cmd = createInputCommand({
      seq,
      tick,
      moveX: finalMoveX,
      moveZ: finalMoveZ,
      aimYawRadians,
      aimPitchRadians,
      actionBits: finalBits,
      sourceType,
      slotId,
    });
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

  // 挂载浏览器失焦防卡键守卫与热插拔事件（Node 无头环境自动跳过）
  const onDomKeyDown = (e) => handleKeyDown(e.code);
  const onDomKeyUp = (e) => handleKeyUp(e.code);
  const onDomBlur = () => resetAllInputs('blur');
  const onDomVisibility = () => {
    if (targetDocument && targetDocument.hidden) resetAllInputs('visibilitychange');
  };
  const onDomPointerCancel = () => resetAllInputs('pointercancel');
  const onDomGpConn = (e) => handleGamepadConnected(e.gamepad);
  const onDomGpDisc = (e) => handleGamepadDisconnected(e.gamepad);

  if (targetWindow && typeof targetWindow.addEventListener === 'function') {
    targetWindow.addEventListener('keydown', onDomKeyDown);
    targetWindow.addEventListener('keyup', onDomKeyUp);
    targetWindow.addEventListener('blur', onDomBlur);
    targetWindow.addEventListener('pointercancel', onDomPointerCancel);
    targetWindow.addEventListener('gamepadconnected', onDomGpConn);
    targetWindow.addEventListener('gamepaddisconnected', onDomGpDisc);
  }
  if (targetDocument && typeof targetDocument.addEventListener === 'function') {
    targetDocument.addEventListener('visibilitychange', onDomVisibility);
  }

  function attachAgentPlaytestProvider(provider) {
    agentProvider = provider || null;
    return Boolean(agentProvider);
  }

  function detachAgentPlaytestProvider() {
    const prev = agentProvider;
    agentProvider = null;
    return prev;
  }

  function getDiagnostics() {
    return {
      activeDevice,
      prompts: getActivePrompts(activeDevice),
      deviceSwitchCount,
      blurResetCount,
      debounce: deviceDebouncer.getStats(),
      accessibilityProfile: accessibility.getProfile(),
      agentPlaytest: agentProvider?.getStateSnapshot?.() || null,
      connectedGamepads: Array.from(connectedGamepads.values()),
      activeGamepadIndex,
      pressedKeyCount: pressedKeys.size,
      lastOpticsLook: { ...lastOpticsLook },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    resetAllInputs('dispose');
    if (targetWindow && typeof targetWindow.removeEventListener === 'function') {
      targetWindow.removeEventListener('keydown', onDomKeyDown);
      targetWindow.removeEventListener('keyup', onDomKeyUp);
      targetWindow.removeEventListener('blur', onDomBlur);
      targetWindow.removeEventListener('pointercancel', onDomPointerCancel);
      targetWindow.removeEventListener('gamepadconnected', onDomGpConn);
      targetWindow.removeEventListener('gamepaddisconnected', onDomGpDisc);
    }
    if (targetDocument && typeof targetDocument.removeEventListener === 'function') {
      targetDocument.removeEventListener('visibilitychange', onDomVisibility);
    }
  }

  return {
    handleKeyDown,
    handleKeyUp,
    handlePointerMove,
    handleMouseButton,
    setTouchVirtualStick,
    setTouchActionButton,
    handleGamepadConnected,
    handleGamepadDisconnected,
    setActiveDevice,
    getActiveDevice: () => activeDevice,
    getActivePrompts,
    resetAllInputs,
    rebindKeyAction,
    rebindGamepadAction,
    attachAgentPlaytestProvider,
    detachAgentPlaytestProvider,
    getAgentPlaytestProvider: () => agentProvider,
    setAccessibilityProfile: (patch) => accessibility.update(patch),
    updateAccessibility: (patch) => accessibility.update(patch),
    getAccessibilityProfile: () => accessibility.getProfile(),
    setDeviceSwitchDebounceMs: (ms) => deviceDebouncer.setDebounceMs(ms),
    getActionMap: () => ({
      keys: Object.fromEntries(keyBindings.entries()),
      gamepadButtons: Object.fromEntries(gamepadBindings.entries()),
    }),
    poll,
    getDiagnostics,
    getDebugSnapshot: getDiagnostics,
    dispose,
  };
}
