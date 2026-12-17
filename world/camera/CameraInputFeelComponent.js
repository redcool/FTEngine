// CameraInputFeelComponent.js — 三端舒适控镜输入组件（FTEngine v0.5.1.0 · Phase M2 · <= 290L）。
// 核心哲学（DESIGN-ENG-WORLD-CAMERA-002 v2.1）：
//   1. 玩家完全主导、零多余强制自动化：自由态 0 追尾甩镜、0 坡度改 Pitch、0 静止回正；
//   2. PC 支持 drag（右键/左键拖拽）与 pointer_lock（自由鼠标）双模切换，内置 maxMouseDeltaPx=120 首帧防尖峰保护；
//   3. 手柄采用径向死区 0.12 + 幂次非线性曲线 sign(u)·|u|^1.65，松手 0 惯性即停；
//   4. 仅当玩家主动按 R3 / C 触发 ~0.22s 平滑回正角色背后，且任意手动输入当帧立刻打断；
//   5. dispose() 100% 卸载全部 DOM 事件监听，4 轮创建/销毁严格 0 泄漏。

import { Component } from '@ft/common/scene-graph/index.js';
import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';

export const CAMERA_INPUT_MODES = Object.freeze({
  DRAG: 'drag',
  POINTER_LOCK: 'pointer_lock',
});

export const CAMERA_INPUT_DEFAULTS = Object.freeze({
  // 决策 #87：提高默认鼠标旋转灵敏度与纯线性滚轮缩放步长，手感更干脆跟手
  mouseSensitivityRadPerPx: 0.0068,
  maxMouseDeltaPx: 120,
  gamepadDeadzone: 0.12,
  gamepadCurveExponent: 1.65,
  gamepadYawSpeedRadPerSec: 2.8,
  gamepadPitchSpeedRadPerSec: 2.1,
  wheelZoomStepMeters: 0.65,
  recenterDurationSeconds: 0.22,
});

function wrapAngleRad(a) {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/**
 * 手柄右摇杆径向死区 + 幂次曲线（零 GC 原地写入 out）。
 */
export function evaluateGamepadStickCurveInto(rawX, rawY, deadzone = 0.12, exponent = 1.65, out = { x: 0, y: 0 }) {
  const x = sanitizeFinite(rawX, 0);
  const y = sanitizeFinite(rawY, 0);
  const mag = Math.hypot(x, y);
  const dz = clampScalar(sanitizeFinite(deadzone, 0.12), 0, 0.5);
  if (mag <= dz) {
    out.x = 0;
    out.y = 0;
    return out;
  }
  const scaled = clampScalar((mag - dz) / Math.max(1e-4, 1 - dz), 0, 1);
  const curved = Math.pow(scaled, Math.max(1.0, sanitizeFinite(exponent, 1.65)));
  const inv = curved / mag;
  out.x = x * inv;
  out.y = y * inv;
  return out;
}

function isEditableInputTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable === true;
}

export class CameraInputFeelComponent extends Component {
  constructor(options = {}) {
    super({ componentType: 'CameraInputFeelComponent', enabled: options.enabled !== false });
    // 决策 #86：PC 默认 POINTER_LOCK（点击画布后移动鼠标直接控制相机旋转，解放左键攻击与右键防御）；显式传入 DRAG 时切回拖拽
    this.mode = options.mode === CAMERA_INPUT_MODES.DRAG ? CAMERA_INPUT_MODES.DRAG : CAMERA_INPUT_MODES.POINTER_LOCK;
    this.mouseSensitivity = Math.max(0.0005, sanitizeFinite(options.mouseSensitivityRadPerPx, CAMERA_INPUT_DEFAULTS.mouseSensitivityRadPerPx));
    this.maxMouseDeltaPx = Math.max(16, sanitizeFinite(options.maxMouseDeltaPx, CAMERA_INPUT_DEFAULTS.maxMouseDeltaPx));
    this.gamepadDeadzone = clampScalar(sanitizeFinite(options.gamepadDeadzone, CAMERA_INPUT_DEFAULTS.gamepadDeadzone), 0.02, 0.45);
    this.gamepadExponent = clampScalar(sanitizeFinite(options.gamepadCurveExponent, CAMERA_INPUT_DEFAULTS.gamepadCurveExponent), 1.0, 3.0);
    this.gamepadYawSpeed = Math.max(0.5, sanitizeFinite(options.gamepadYawSpeedRadPerSec, CAMERA_INPUT_DEFAULTS.gamepadYawSpeedRadPerSec));
    this.gamepadPitchSpeed = Math.max(0.5, sanitizeFinite(options.gamepadPitchSpeedRadPerSec, CAMERA_INPUT_DEFAULTS.gamepadPitchSpeedRadPerSec));
    this.wheelZoomStep = Math.max(0.05, sanitizeFinite(options.wheelZoomStepMeters, CAMERA_INPUT_DEFAULTS.wheelZoomStepMeters));
    this.recenterDurationSeconds = Math.max(0.08, sanitizeFinite(options.recenterDurationSeconds, CAMERA_INPUT_DEFAULTS.recenterDurationSeconds));
    this.invertY = Boolean(options.invertY);
    // 防 3D 眩晕最高铁律：自由探索态默认严禁自动旋转与自动回正（旋转权 100% 归玩家）
    this.enableAutoFollowYaw = options.enableAutoFollowYaw === true;
    this.enableAutoRecenter = options.enableAutoRecenter === true;

    // 显式主动回正状态（自由态默认绝不自动触发）
    this._recenterActive = false;
    this._recenterElapsed = 0;
    this._recenterStartYaw = 0;
    this._recenterTargetYaw = 0;
    this._recenterStartPitch = 0.28;
    this._recenterTargetPitch = 0.28;

    this._pendingYawDelta = 0;
    this._pendingPitchDelta = 0;
    this._pendingZoomDelta = 0;
    this._manualInputThisFrame = false;
    this._skipFirstPointerLockDelta = false;
    this._activeAttachments = new Set();
    this._scratchStick = { x: 0, y: 0 };
    this._frameOut = {
      deltaYawRad: 0,
      deltaPitchRad: 0,
      deltaDistanceMeters: 0,
      manualInputActive: false,
      recenterActive: false,
      recenterYawRad: null,
      recenterPitchRad: null,
    };
  }

  setInputMode(nextMode) {
    this.mode = nextMode === CAMERA_INPUT_MODES.POINTER_LOCK ? CAMERA_INPUT_MODES.POINTER_LOCK : CAMERA_INPUT_MODES.DRAG;
    if (this.mode === CAMERA_INPUT_MODES.POINTER_LOCK) {
      this._skipFirstPointerLockDelta = true;
    }
    return this.mode;
  }

  feedMouseDeltaPixels(dxPx, dyPx, { isPointerLock = false } = {}) {
    if (isPointerLock && this._skipFirstPointerLockDelta) { this._skipFirstPointerLockDelta = false; return false; }
    const rawDx = sanitizeFinite(dxPx, 0);
    const rawDy = sanitizeFinite(dyPx, 0);
    // 防指针锁定/切窗首帧大跳变尖峰
    const clampedDx = clampScalar(rawDx, -this.maxMouseDeltaPx, this.maxMouseDeltaPx);
    const clampedDy = clampScalar(rawDy, -this.maxMouseDeltaPx, this.maxMouseDeltaPx);
    this._pendingYawDelta -= clampedDx * this.mouseSensitivity;
    this._pendingPitchDelta += (this.invertY ? -clampedDy : clampedDy) * this.mouseSensitivity;
    if (Math.abs(rawDx) > 0.01 || Math.abs(rawDy) > 0.01) { this._manualInputThisFrame = true; this.cancelRecenter(); }
    return true;
  }

  feedGamepadStick(rawX, rawY, deltaSeconds = 1 / 60) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.1);
    const stick = evaluateGamepadStickCurveInto(rawX, rawY, this.gamepadDeadzone, this.gamepadExponent, this._scratchStick);
    if (stick.x === 0 && stick.y === 0) return false;
    this._pendingYawDelta -= stick.x * this.gamepadYawSpeed * dt;
    this._pendingPitchDelta += (this.invertY ? -stick.y : stick.y) * this.gamepadPitchSpeed * dt;
    this._manualInputThisFrame = true;
    this.cancelRecenter();
    return true;
  }

  feedWheelDelta(deltaY) {
    const step = Math.sign(sanitizeFinite(deltaY, 0)) * this.wheelZoomStep;
    if (step !== 0) { this._pendingZoomDelta += step; this._manualInputThisFrame = true; }
  }

  requestActiveRecenter(currentYawRad, currentPitchRad, characterBehindYawRad, targetPitchRad = 0.28) {
    this._recenterActive = true; this._recenterElapsed = 0;
    this._recenterStartYaw = wrapAngleRad(sanitizeFinite(currentYawRad, 0));
    this._recenterTargetYaw = wrapAngleRad(sanitizeFinite(characterBehindYawRad, 0));
    this._recenterStartPitch = sanitizeFinite(currentPitchRad, 0.28);
    this._recenterTargetPitch = clampScalar(sanitizeFinite(targetPitchRad, 0.28), -0.45, 1.15);
    return true;
  }

  cancelRecenter() { this._recenterActive = false; this._recenterElapsed = 0; }

  consumeFrameInput(deltaSeconds = 1 / 60) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.1);
    const out = this._frameOut;
    out.deltaYawRad = this._pendingYawDelta;
    out.deltaPitchRad = this._pendingPitchDelta;
    out.deltaDistanceMeters = this._pendingZoomDelta;
    out.manualInputActive = this._manualInputThisFrame;
    out.recenterActive = false;
    out.recenterYawRad = null;
    out.recenterPitchRad = null;

    this._pendingYawDelta = 0;
    this._pendingPitchDelta = 0;
    this._pendingZoomDelta = 0;
    this._manualInputThisFrame = false;

    if (out.manualInputActive) {
      this.cancelRecenter();
      return out;
    }

    if (this._recenterActive) {
      this._recenterElapsed += dt;
      const t = clampScalar(this._recenterElapsed / this.recenterDurationSeconds, 0, 1);
      // 平滑三次缓出（zero overshoot）
      const ease = 1 - Math.pow(1 - t, 3);
      const shortest = wrapAngleRad(this._recenterTargetYaw - this._recenterStartYaw);
      out.recenterActive = true;
      out.recenterYawRad = wrapAngleRad(this._recenterStartYaw + shortest * ease);
      out.recenterPitchRad = this._recenterStartPitch + (this._recenterTargetPitch - this._recenterStartPitch) * ease;
      if (t >= 1) this._recenterActive = false;
    }
    return out;
  }

  attachDomElement(domElement, {
    requireRightButton = false,
    onRecenterKey = null,
    onLockToggleKey = null,
    isEditorPaused = null,
    isGameplayPaused = null,
    timeManager = null,
    blockGlobalContextMenu = true,
  } = {}) {
    if (!domElement || typeof domElement.addEventListener !== 'function') {
      return () => {};
    }
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    const isInputBlockedByPause = () => {
      if (typeof isEditorPaused === 'function' && isEditorPaused()) return true;
      if (typeof isGameplayPaused === 'function' && isGameplayPaused()) return true;
      if (timeManager && typeof timeManager.isPaused === 'function' && timeManager.isPaused()) return true;
      return false;
    };
    const onGlobalContextMenu = (ev) => {
      if (!blockGlobalContextMenu || !ev) return;
      if (isEditableInputTarget(ev.target)) return;
      ev.preventDefault?.();
    };
    const onPointerDown = (ev) => {
      if (isInputBlockedByPause()) return;
      if (this.mode === CAMERA_INPUT_MODES.POINTER_LOCK) {
        if (ev.button !== 0) return;
        this._skipFirstPointerLockDelta = true;
        if (typeof domElement.requestPointerLock === 'function') {
          try { domElement.requestPointerLock(); } catch (err) { console.warn('[CameraInputFeel] pointerLock rejected:', err?.message || err); }
        }
        return;
      }
      if (requireRightButton && ev.button !== 2) return;
      dragging = true;
      lastX = ev.clientX;
      lastY = ev.clientY;
    };
    const onPointerMove = (ev) => {
      if (isInputBlockedByPause()) return;
      const doc = domElement.ownerDocument;
      const locked = Boolean(doc && doc.pointerLockElement === domElement);
      if (locked) {
        this.feedMouseDeltaPixels(ev.movementX || 0, ev.movementY || 0, { isPointerLock: true });
        return;
      }
      if (!dragging) return;
      const dx = ev.clientX - lastX;
      const dy = ev.clientY - lastY;
      lastX = ev.clientX;
      lastY = ev.clientY;
      this.feedMouseDeltaPixels(dx, dy, { isPointerLock: false });
    };
    const onPointerUp = () => { dragging = false; };
    const onWheel = (ev) => {
      if (isInputBlockedByPause()) return;
      ev.preventDefault();
      this.feedWheelDelta(ev.deltaY);
    };
    const onKeyDown = (ev) => {
      if (isInputBlockedByPause()) return;
      if (ev.code === 'KeyC' && typeof onRecenterKey === 'function') onRecenterKey(ev);
      if ((ev.code === 'KeyQ' || ev.code === 'Tab') && typeof onLockToggleKey === 'function') onLockToggleKey(ev);
    };

    const win = domElement.ownerDocument?.defaultView || (typeof window !== 'undefined' ? window : null);
    domElement.addEventListener('contextmenu', onGlobalContextMenu);
    domElement.addEventListener('pointerdown', onPointerDown);
    domElement.addEventListener('wheel', onWheel, { passive: false });
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('contextmenu', onGlobalContextMenu, true);
      win.addEventListener('pointermove', onPointerMove);
      win.addEventListener('pointerup', onPointerUp);
      win.addEventListener('keydown', onKeyDown);
    }

    const detach = () => {
      domElement.removeEventListener('contextmenu', onGlobalContextMenu);
      domElement.removeEventListener('pointerdown', onPointerDown);
      domElement.removeEventListener('wheel', onWheel);
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('contextmenu', onGlobalContextMenu, true);
        win.removeEventListener('pointermove', onPointerMove);
        win.removeEventListener('pointerup', onPointerUp);
        win.removeEventListener('keydown', onKeyDown);
      }
      this._activeAttachments.delete(detach);
    };
    this._activeAttachments.add(detach);
    return detach;
  }

  onDestroy() {
    for (const detach of Array.from(this._activeAttachments)) {
      detach();
    }
    this._activeAttachments.clear();
    this.cancelRecenter();
  }

  getDiagnostics() {
    return {
      mode: this.mode,
      maxMouseDeltaPx: this.maxMouseDeltaPx,
      gamepadDeadzone: this.gamepadDeadzone,
      gamepadExponent: this.gamepadExponent,
      recenterActive: this._recenterActive,
      activeAttachmentCount: this._activeAttachments.size,
      enableAutoFollowYaw: this.enableAutoFollowYaw,
      enableAutoRecenter: this.enableAutoRecenter,
      forcedAutomationEnabled: Boolean(this.enableAutoFollowYaw || this.enableAutoRecenter),
    };
  }
}

export function createCameraInputFeelComponent(options = {}) {
  return new CameraInputFeelComponent(options);
}
