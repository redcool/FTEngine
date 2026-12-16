// PlayerInputComponent.js — FTEngine v0.5.6.0 L2 统一严格单向输入组件（<= 360L，零拷贝直引 @ft/common/input-actions）。
// 架构铁律（DESIGN-ENG-INPUT-SYSTEM-001 v1.1 & TC-INP-01）：
//   1. 严格单向数据流：硬件/触屏/无头输入 -> PlayerInputComponent -> 只读零 GC InputSnapshot（含 assist）；
//   2. 本文件及整个 FTEngine/input/ 域严禁 import animation/、world/、physics/、physics-gpu/、rendering/、editor/；
//   3. 承载 6 层标准优先级栈、亚帧快按零 GC 锁存（ENG-V055-01）、设备分层 AssistProfile 薄透传与 4 轮 +0/+0。

import { Component } from '@ft/common/scene-graph/index.js';
import {
  ASSIST_KEYS,
  DEFAULT_ASSIST_BY_DEVICE,
  INPUT_CONTEXT_PRIORITY,
  TABLET_MIN_SHORT_EDGE_PX,
  TOUCH_LAYOUT_MODE,
  createDefaultWastelandInputContexts,
  createInputAssistProfile,
  createInputMappingContextStack,
  createTouchSingleButtonGestureEngine,
  resolveTouchLayoutMode,
  validateActiveContextCollisions,
} from '@ft/common/input-actions/index.js';

export {
  ASSIST_KEYS,
  DEFAULT_ASSIST_BY_DEVICE,
  INPUT_CONTEXT_PRIORITY,
  TABLET_MIN_SHORT_EDGE_PX,
  TOUCH_LAYOUT_MODE,
  createDefaultWastelandInputContexts,
  createInputAssistProfile,
  createTouchSingleButtonGestureEngine,
  resolveTouchLayoutMode,
  validateActiveContextCollisions,
};

const MOUSE_BUTTON_CODES = Object.freeze(['MouseLeft', 'MouseMiddle', 'MouseRight', 'Mouse4', 'Mouse5']);
const GAMEPAD_BUTTON_CODES = Object.freeze([
  'GamepadSouth', 'GamepadEast', 'GamepadWest', 'GamepadNorth',
  'GamepadLB', 'GamepadRB', 'GamepadLT', 'GamepadRT',
  'GamepadSelect', 'GamepadStart', 'GamepadL3', 'GamepadR3',
  'GamepadDPadUp', 'GamepadDPadDown', 'GamepadDPadLeft', 'GamepadDPadRight',
]);

export class PlayerInputComponent extends Component {
  constructor(options = {}) {
    super({ componentType: 'PlayerInputComponent', enabled: options.enabled !== false });
    this._pointerLockMode = options.pointerLockMode !== false;
    this._touchSimulated = Boolean(options.touchSimulated);
    this._stack = createInputMappingContextStack({
      contexts: options.contexts || createDefaultWastelandInputContexts(),
      modifiers: options.modifiers,
      triggers: options.triggers,
      pointerLockMode: this._pointerLockMode,
      viewportWidth: options.viewportWidth,
      viewportHeight: options.viewportHeight,
      assistOverrides: options.assistOverrides,
    });
    if (this._touchSimulated) this.setTouchSimulated(true);
    this._attachedWindow = null;
    this._attachedElement = null;
    this._listeners = null;
    this._gamepadSource = typeof options.getGamepads === 'function' ? options.getGamepads : null;

    this._domPressedKeys = new Set();
    this._latchedPressedKeys = new Set();
    this._combinedPressedKeys = new Set();
    this._pendingMouseDx = 0;
    this._pendingMouseDy = 0;
    this._lastDeviceHint = 'keyboard_mouse';
    this._stepCount = 0;

    this._rawFrameScratch = {
      pressedKeys: this._combinedPressedKeys,
      mouseDx: 0,
      mouseDy: 0,
      leftStickX: 0,
      leftStickY: 0,
      rightStickX: 0,
      rightStickY: 0,
      deviceHint: null,
    };

    this._telemetryScratch = {
      activeDevice: 'keyboard_mouse',
      activeContextIds: this._stack.snapshot.activeContextIds,
      pointerLockMode: this._pointerLockMode,
      validStack: true,
      collisionCount: 0,
      dodgeRollTriggered: false,
      sprintActive: false,
      charging: false,
      chargeRatio: 0,
      stepCount: 0,
    };

    if (options.autoAttach && typeof window !== 'undefined') {
      this.attach(options.targetWindow || window, options.targetElement || window);
    }
  }

  get snapshot() { return this._stack.snapshot; }
  getSnapshot() { return this._stack.snapshot; }
  get assist() { return this._stack.snapshot.assist; }
  get stack() { return this._stack; }
  get isAttached() { return this._listeners !== null; }
  get isTouchSimulated() { return this._touchSimulated; }

  setViewportSize(width, height) { return this._stack.setViewportSize(width, height); }
  setAssistOverride(key, value) { return this._stack.setAssistOverride(key, value); }
  clearAssistOverride(key) { return this._stack.clearAssistOverride(key); }
  exportAssistJson() { return this._stack.exportAssistJson(); }
  importAssistJson(jsonText) { return this._stack.importAssistJson(jsonText); }
  setTouchSimulated(enabled) {
    this._touchSimulated = Boolean(enabled);
    const nextDev = this._touchSimulated ? 'touch' : (this._stack.snapshot.activeDevice === 'touch' ? 'keyboard_mouse' : this._stack.snapshot.activeDevice);
    this._stack.snapshot.activeDevice = nextDev;
    return this._stack.assistProfile.resolveForDevice(nextDev);
  }

  setContextActive(contextId, isActive) { this._stack.setContextActive(contextId, Boolean(isActive)); return this.validateCurrentStack(); }
  setPointerLockMode(isPointerLock) {
    this._pointerLockMode = Boolean(isPointerLock);
    this._stack.setPointerLockMode(this._pointerLockMode);
    this._telemetryScratch.pointerLockMode = this._pointerLockMode;
    return this.validateCurrentStack();
  }
  setAllowChargeUpgrade(allow) { this._stack.triggerProcessor.setAllowChargeUpgrade(Boolean(allow)); }
  validateCurrentStack() {
    const res = this._stack.validateCurrentStack();
    this._telemetryScratch.validStack = res.valid;
    this._telemetryScratch.collisionCount = res.collisions.length;
    return res;
  }
  exportBindingsJson() { return this._stack.exportBindingsJson(); }
  importBindingsJson(jsonText) {
    const res = this._stack.importBindingsJson(jsonText);
    this._telemetryScratch.validStack = res.valid;
    this._telemetryScratch.collisionCount = res.collisions.length;
    return res;
  }
  injectVirtualAxis(actionId, x, y) { this._stack.injectVirtualAxis(actionId, x, y); }
  injectVirtualButton(actionId, pressed, value = 1) { this._stack.injectVirtualButton(actionId, pressed, value); }
  handleWindowBlur() {
    this._domPressedKeys.clear();
    this._latchedPressedKeys.clear();
    this._combinedPressedKeys.clear();
    this._pendingMouseDx = 0;
    this._pendingMouseDy = 0;
    this._stack.handleWindowBlur();
  }
  resetAll() { this.handleWindowBlur(); }

  attach(targetWindow, targetElement = targetWindow) {
    if (this._listeners) this.detach();
    if (!targetWindow || typeof targetWindow.addEventListener !== 'function') return false;
    const elem = targetElement && typeof targetElement.addEventListener === 'function' ? targetElement : targetWindow;

    const onKeyDown = (ev) => {
      if (ev && ev.code) {
        this._domPressedKeys.add(ev.code);
        this._latchedPressedKeys.add(ev.code);
        this._lastDeviceHint = 'keyboard_mouse';
      }
    };
    const onKeyUp = (ev) => {
      if (ev && ev.code) this._domPressedKeys.delete(ev.code);
    };
    const onMouseDown = (ev) => {
      const code = MOUSE_BUTTON_CODES[ev?.button];
      if (code) {
        this._domPressedKeys.add(code);
        this._latchedPressedKeys.add(code);
        this._lastDeviceHint = 'keyboard_mouse';
      }
    };
    const onMouseUp = (ev) => {
      const code = MOUSE_BUTTON_CODES[ev?.button];
      if (code) this._domPressedKeys.delete(code);
    };
    const onMouseMove = (ev) => {
      const dx = Number(ev?.movementX);
      const dy = Number(ev?.movementY);
      if (Number.isFinite(dx)) this._pendingMouseDx += dx;
      if (Number.isFinite(dy)) this._pendingMouseDy += dy;
    };
    const onBlur = () => {
      this.handleWindowBlur();
    };
    const onVisibilityChange = () => {
      if (targetWindow.document && targetWindow.document.hidden) this.handleWindowBlur();
    };

    targetWindow.addEventListener('keydown', onKeyDown);
    targetWindow.addEventListener('keyup', onKeyUp);
    targetWindow.addEventListener('blur', onBlur);
    elem.addEventListener('mousedown', onMouseDown);
    targetWindow.addEventListener('mouseup', onMouseUp);
    elem.addEventListener('mousemove', onMouseMove);
    if (targetWindow.document && typeof targetWindow.document.addEventListener === 'function') {
      targetWindow.document.addEventListener('visibilitychange', onVisibilityChange);
    }

    this._attachedWindow = targetWindow;
    this._attachedElement = elem;
    this._listeners = { onKeyDown, onKeyUp, onMouseDown, onMouseUp, onMouseMove, onBlur, onVisibilityChange };
    return true;
  }

  detach() {
    if (!this._listeners || !this._attachedWindow) return false;
    const win = this._attachedWindow;
    const elem = this._attachedElement || win;
    const l = this._listeners;

    win.removeEventListener('keydown', l.onKeyDown);
    win.removeEventListener('keyup', l.onKeyUp);
    win.removeEventListener('blur', l.onBlur);
    elem.removeEventListener('mousedown', l.onMouseDown);
    win.removeEventListener('mouseup', l.onMouseUp);
    elem.removeEventListener('mousemove', l.onMouseMove);
    if (win.document && typeof win.document.removeEventListener === 'function') {
      win.document.removeEventListener('visibilitychange', l.onVisibilityChange);
    }

    this._attachedWindow = null;
    this._attachedElement = null;
    this._listeners = null;
    this.handleWindowBlur();
    return true;
  }

  _pollGamepadsIntoRaw(raw) {
    let pads = null;
    if (this._gamepadSource) {
      pads = this._gamepadSource();
    } else if (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
      pads = navigator.getGamepads();
    }
    if (!pads) return;

    let anyGamepadActive = false;
    for (let p = 0; p < pads.length; p += 1) {
      const pad = pads[p];
      if (!pad || pad.connected === false) continue;
      const axes = pad.axes || [];
      const lx = Number(axes[0]) || 0;
      const ly = -(Number(axes[1]) || 0);
      const rx = Number(axes[2]) || 0;
      const ry = -(Number(axes[3]) || 0);
      raw.leftStickX += lx;
      raw.leftStickY += ly;
      raw.rightStickX += rx;
      raw.rightStickY += ry;
      if (Math.abs(lx) > 0.15 || Math.abs(ly) > 0.15 || Math.abs(rx) > 0.15 || Math.abs(ry) > 0.15) {
        anyGamepadActive = true;
      }
      const buttons = pad.buttons || [];
      const btnCount = Math.min(buttons.length, GAMEPAD_BUTTON_CODES.length);
      for (let b = 0; b < btnCount; b += 1) {
        const btn = buttons[b];
        if (btn && (btn.pressed || Number(btn.value) > 0.35)) {
          this._combinedPressedKeys.add(GAMEPAD_BUTTON_CODES[b]);
          anyGamepadActive = true;
        }
      }
    }
    if (anyGamepadActive) raw.deviceHint = 'gamepad';
  }

  /**
   * 推进单帧输入采样并更新常驻零 GC InputSnapshot。
   * rawOverride 供无头单测与确定性回放使用（不依赖 DOM）。
   */
  step(deltaSeconds = 1 / 60, rawOverride = null) {
    const dt = Number.isFinite(Number(deltaSeconds)) ? Math.max(0, Number(deltaSeconds)) : 0;
    const raw = this._rawFrameScratch;
    this._combinedPressedKeys.clear();
    raw.leftStickX = 0;
    raw.leftStickY = 0;
    raw.rightStickX = 0;
    raw.rightStickY = 0;
    raw.mouseDx = 0;
    raw.mouseDy = 0;
    raw.deviceHint = null;

    if (rawOverride) {
      if (rawOverride.pressedKeys) {
        for (const k of rawOverride.pressedKeys) this._combinedPressedKeys.add(k);
      }
      raw.mouseDx = Number(rawOverride.mouseDx) || 0;
      raw.mouseDy = Number(rawOverride.mouseDy) || 0;
      raw.leftStickX = Number(rawOverride.leftStickX) || 0;
      raw.leftStickY = Number(rawOverride.leftStickY) || 0;
      raw.rightStickX = Number(rawOverride.rightStickX) || 0;
      raw.rightStickY = Number(rawOverride.rightStickY) || 0;
      raw.deviceHint = rawOverride.deviceHint || null;
    } else {
      for (const k of this._domPressedKeys) this._combinedPressedKeys.add(k);
      for (const k of this._latchedPressedKeys) this._combinedPressedKeys.add(k);
      raw.mouseDx = this._pendingMouseDx;
      raw.mouseDy = this._pendingMouseDy;
      this._pendingMouseDx = 0;
      this._pendingMouseDy = 0;
      raw.deviceHint = (this._domPressedKeys.size > 0 || this._latchedPressedKeys.size > 0) ? this._lastDeviceHint : null;
      this._latchedPressedKeys.clear();
      this._pollGamepadsIntoRaw(raw);
    }

    const snap = this._stack.step(raw, dt);
    this._stepCount += 1;
    this._telemetryScratch.activeDevice = snap.activeDevice;
    this._telemetryScratch.dodgeRollTriggered = snap.dodgeRollTriggered;
    this._telemetryScratch.sprintActive = snap.sprintActive;
    this._telemetryScratch.charging = snap.primaryAttack.charging;
    this._telemetryScratch.chargeRatio = snap.primaryAttack.chargeRatio;
    this._telemetryScratch.stepCount = this._stepCount;
    return snap;
  }

  update(deltaSeconds) {
    this.step(deltaSeconds);
  }

  getTelemetry() {
    return this._telemetryScratch;
  }

  onDestroy() {
    this.detach();
  }

  dispose() {
    this.detach();
  }
}

export function createPlayerInputComponent(options = {}) {
  return new PlayerInputComponent(options);
}
