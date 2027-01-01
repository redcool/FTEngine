// InputDeviceSampler.js — L2 输入域多设备采样器（键鼠汇总、多手柄轮询、望远镜曲线求值与失焦防卡键监听绑定 · <=135L）。

import {
  INPUT_DEVICE_TYPES,
  applyRadialDeadzone,
  sanitizeFinite,
} from './InputBindingsAndPrompts.js';

/** 采样当前按住键位与鼠标按键，输出移动轴与动作位掩码。 */
export function sampleKeyboardInputState(pressedKeys, keyBindings, mouseButtonsMask) {
  const moveX = (pressedKeys.has('KeyD') || pressedKeys.has('ArrowRight') ? 1 : 0)
    - (pressedKeys.has('KeyA') || pressedKeys.has('ArrowLeft') ? 1 : 0);
  const moveZ = (pressedKeys.has('KeyS') || pressedKeys.has('ArrowDown') ? 1 : 0)
    - (pressedKeys.has('KeyW') || pressedKeys.has('ArrowUp') ? 1 : 0);
  let bits = mouseButtonsMask;
  for (const code of pressedKeys) {
    const bit = keyBindings.get(code);
    if (bit) bits |= bit;
  }
  return { moveX, moveZ, bits };
}

/** 采样多手柄状态（支持外部注入测试帧或浏览器 navigator.getGamepads，返回首个活跃手柄状态）。 */
export function sampleConnectedGamepads({
  gamepadsOverride = null,
  connectedGamepads,
  gamepadBindings,
  moveDeadzone,
  opticsDeadzone,
  onGamepadDetected,
}) {
  const pads = Array.isArray(gamepadsOverride)
    ? gamepadsOverride
    : (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
      ? Array.from(navigator.getGamepads() || [])
      : []);

  for (let i = 0; i < pads.length; i += 1) {
    const pad = pads[i];
    if (!pad || pad.connected === false) continue;
    if (!connectedGamepads.has(pad.index)) onGamepadDetected?.(pad);

    const lx = sanitizeFinite(pad.axes?.[0], 0);
    const ly = sanitizeFinite(pad.axes?.[1], 0);
    const rx = sanitizeFinite(pad.axes?.[2], 0);
    const ry = sanitizeFinite(pad.axes?.[3], 0);
    const leftStick = applyRadialDeadzone(lx, ly, { deadzone: moveDeadzone, curvePower: 1.25 });

    let padButtons = 0;
    const btns = Array.isArray(pad.buttons) ? pad.buttons : [];
    for (const [btnIdx, actionBit] of gamepadBindings.entries()) {
      const b = btns[btnIdx];
      if (b && (b.pressed || sanitizeFinite(b.value, 0) > 0.5)) padButtons |= actionBit;
    }

    const hasActivity = !leftStick.inDeadzone || Math.hypot(rx, ry) > opticsDeadzone || padButtons !== 0;
    if (hasActivity) {
      return { hasActivity: true, index: pad.index, moveX: leftStick.x, moveZ: leftStick.y, lookRawX: rx, lookRawY: ry, bits: padButtons };
    }
  }
  return { hasActivity: false, index: -1, moveX: 0, moveZ: 0, lookRawX: 0, lookRawY: 0, bits: 0 };
}

/** 结合当前活跃设备、望远镜模式与无障碍反转/ADS 灵敏度计算最终视角增量。 */
export function evaluateOpticsLookDelta({
  activeDevice, gpLookRawX, gpLookRawY, touchState, mouseDeltaX, mouseDeltaY,
  opticsDeadzone, opticsCurvePower, opticsSensitivity, opticsMode, accessibility,
}) {
  const srcX = activeDevice === INPUT_DEVICE_TYPES.GAMEPAD ? gpLookRawX : (activeDevice === INPUT_DEVICE_TYPES.TOUCH ? touchState.lookX : mouseDeltaX * 0.01);
  const srcY = activeDevice === INPUT_DEVICE_TYPES.GAMEPAD ? gpLookRawY : (activeDevice === INPUT_DEVICE_TYPES.TOUCH ? touchState.lookY : mouseDeltaY * 0.01);
  const raw = applyRadialDeadzone(srcX, srcY, {
    deadzone: activeDevice === INPUT_DEVICE_TYPES.GAMEPAD ? opticsDeadzone : 0.02,
    curvePower: opticsMode ? opticsCurvePower : 1.35,
    sensitivity: opticsSensitivity,
  });
  const adjusted = accessibility.applyLookAdjustments(raw.x, raw.y, { isAiming: Boolean(opticsMode) });
  return {
    x: adjusted.x,
    y: adjusted.y,
    magnitude: Number(Math.hypot(adjusted.x, adjusted.y).toFixed(4)),
    inDeadzone: raw.inDeadzone,
  };
}

/** 挂载浏览器失焦防卡键守卫与手柄热插拔监听（Node 无头环境自动跳过，返回幂等解绑函数）。 */
export function bindDomInputGuardListeners({ targetWindow, targetDocument, handlers }) {
  const onDomKeyDown = (e) => handlers.handleKeyDown(e.code);
  const onDomKeyUp = (e) => handlers.handleKeyUp(e.code);
  const onDomBlur = () => handlers.resetAllInputs('blur');
  const onDomVisibility = () => { if (targetDocument && targetDocument.hidden) handlers.resetAllInputs('visibilitychange'); };
  const onDomPointerCancel = () => handlers.resetAllInputs('pointercancel');
  const onDomGpConn = (e) => handlers.handleGamepadConnected(e.gamepad);
  const onDomGpDisc = (e) => handlers.handleGamepadDisconnected(e.gamepad);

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

  return function unbindDomInputGuardListeners() {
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
  };
}
