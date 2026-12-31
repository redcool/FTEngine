// EditorSceneCamera.js — 单画布 FTEditor 暂停自由相机（默认 Unity 模式 + 可切 UE 模式，FTEngine v0.6.3.0 · 决策 #87 B2 · <= 290L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// Unity 默认模式：Alt+LMB 围绕旋转 / Alt+RMB 纯线性推拉缩放 / RMB(>5px) 原地旋转 / MMB 平移 / 滚轮线性缩放；
// UE 飞行模式：RMB(>5px) 旋转 + WASD/QE 飞行（FtTime.unscaledDeltaTime 驱动）；RMB 短按(<5px) 弹 FTEditor 右键菜单。

import { sanitizeFinite, clampScalar } from '../core/NumericGuards.js';
import { computeCameraBasisFromYawPitch, computeFocusCameraState } from './EditorCameraMath.js';
import { resolveEditorBackendAdapter } from './FtEditorBackendBridge.js';

export const EDITOR_CAMERA_MODES = Object.freeze({ UNITY: 'unity', UE: 'ue' });

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
}

/** 创建单画布 FTEditor 暂停自由相机接管器（默认 Unity 操控模式，支持一键切 UE 模式）。 */
export function createEditorSceneCamera({
  backendAdapter = null,
  THREE = null,
  threeCamera = null,
  canvas = null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  initialControlMode = EDITOR_CAMERA_MODES.UNITY,
  orbitSensitivity = 0.0065,
  dollyLinearMetersPerPx = 0.035,
  panLinearScale = 0.0022,
  wheelLinearStepMeters = 0.85,
  flySpeedMetersPerSec = 7.5,
  rightDragThresholdPx = 5,
  onRightClickShort = null,
  onControlModeChange = null,
} = {}) {
  const backend = resolveEditorBackendAdapter({ backendAdapter, THREE });
  const dragLimitSq = Math.max(4, Number(rightDragThresholdPx) * Number(rightDragThresholdPx));
  const keysDown = new Set();

  let controlMode = initialControlMode === EDITOR_CAMERA_MODES.UE ? EDITOR_CAMERA_MODES.UE : EDITOR_CAMERA_MODES.UNITY;
  let active = false;
  let attached = false;
  let disposed = false;
  let cameraRef = threeCamera || null;
  let savedPose = null;

  let yawRad = 0;
  let pitchRad = -0.35;
  let distance = 6.0;
  const target = { x: 0, y: 1.0, z: 0 };

  // 鼠标多按键交互状态（orbit | dolly | look | pan | null）
  let dragAction = null;
  let dragButton = -1;
  let downX = 0, downY = 0, lastX = 0, lastY = 0;
  let movedBeyondThreshold = false;

  function applyPoseToThreeCamera() {
    if (!cameraRef?.position) return;
    const basis = computeCameraBasisFromYawPitch(yawRad, pitchRad);
    cameraRef.position.x = target.x - basis.forward.x * distance;
    cameraRef.position.y = target.y - basis.forward.y * distance;
    cameraRef.position.z = target.z - basis.forward.z * distance;
    if (typeof cameraRef.lookAt === 'function') cameraRef.lookAt(target.x, target.y, target.z);
    cameraRef.updateMatrixWorld?.(true);
  }

  function syncFromThreeCamera(cam) {
    if (!cam?.position) return;
    const px = sanitizeFinite(cam.position.x, 0), py = sanitizeFinite(cam.position.y, 2), pz = sanitizeFinite(cam.position.z, 6);
    let fx = 0, fy = -0.25, fz = -1;
    if (typeof cam.getWorldDirection === 'function' && backend.hasBackend) {
      const dir = cam.getWorldDirection(backend.math.createVec3());
      fx = sanitizeFinite(dir.x, 0); fy = sanitizeFinite(dir.y, -0.25); fz = sanitizeFinite(dir.z, -1);
    }
    const len = Math.hypot(fx, fy, fz) || 1;
    fx /= len; fy /= len; fz /= len;
    distance = 6.0;
    target.x = px + fx * distance; target.y = py + fy * distance; target.z = pz + fz * distance;
    yawRad = Math.atan2(fx, -fz);
    pitchRad = clampScalar(Math.asin(clampScalar(fy, -0.99, 0.99)), -1.48, 1.48);
  }

  function setControlMode(nextMode) {
    const m = nextMode === EDITOR_CAMERA_MODES.UE ? EDITOR_CAMERA_MODES.UE : EDITOR_CAMERA_MODES.UNITY;
    if (controlMode !== m) {
      controlMode = m;
      if (typeof onControlModeChange === 'function') onControlModeChange(controlMode);
    }
    return controlMode;
  }

  function toggleControlMode() {
    return setControlMode(controlMode === EDITOR_CAMERA_MODES.UNITY ? EDITOR_CAMERA_MODES.UE : EDITOR_CAMERA_MODES.UNITY);
  }

  function enter(cam = cameraRef) {
    if (disposed) return false;
    if (cam) cameraRef = cam;
    if (!cameraRef?.position) { active = true; return true; }
    if (!active) {
      savedPose = {
        pos: [cameraRef.position.x, cameraRef.position.y, cameraRef.position.z],
        quat: cameraRef.quaternion ? [cameraRef.quaternion.x, cameraRef.quaternion.y, cameraRef.quaternion.z, cameraRef.quaternion.w] : null,
        fov: Number.isFinite(Number(cameraRef.fov)) ? Number(cameraRef.fov) : null,
      };
      syncFromThreeCamera(cameraRef);
      active = true;
    }
    return true;
  }

  function exit() {
    if (!active) return false;
    active = false;
    dragAction = null; dragButton = -1; movedBeyondThreshold = false;
    keysDown.clear();
    if (cameraRef && savedPose) {
      cameraRef.position?.set?.(savedPose.pos[0], savedPose.pos[1], savedPose.pos[2]);
      if (savedPose.quat && cameraRef.quaternion?.set) {
        cameraRef.quaternion.set(savedPose.quat[0], savedPose.quat[1], savedPose.quat[2], savedPose.quat[3]);
      }
      if (savedPose.fov !== null && 'fov' in cameraRef) {
        cameraRef.fov = savedPose.fov;
        cameraRef.updateProjectionMatrix?.();
      }
      cameraRef.updateMatrixWorld?.(true);
    }
    savedPose = null;
    return true;
  }

  function orbitByPixels(dxPx, dyPx) {
    if (!active) return false;
    yawRad += sanitizeFinite(dxPx, 0) * orbitSensitivity;
    pitchRad = clampScalar(pitchRad - sanitizeFinite(dyPx, 0) * orbitSensitivity, -1.48, 1.48);
    applyPoseToThreeCamera();
    return true;
  }

  function lookInPlaceByPixels(dxPx, dyPx) {
    if (!active) return false;
    const oldB = computeCameraBasisFromYawPitch(yawRad, pitchRad);
    const camX = target.x - oldB.forward.x * distance;
    const camY = target.y - oldB.forward.y * distance;
    const camZ = target.z - oldB.forward.z * distance;
    yawRad += sanitizeFinite(dxPx, 0) * orbitSensitivity;
    pitchRad = clampScalar(pitchRad - sanitizeFinite(dyPx, 0) * orbitSensitivity, -1.48, 1.48);
    const newB = computeCameraBasisFromYawPitch(yawRad, pitchRad);
    target.x = camX + newB.forward.x * distance;
    target.y = camY + newB.forward.y * distance;
    target.z = camZ + newB.forward.z * distance;
    applyPoseToThreeCamera();
    return true;
  }

  function dollyLinearByPixels(dxPx, dyPx) {
    if (!active) return false;
    const delta = (-sanitizeFinite(dxPx, 0) + sanitizeFinite(dyPx, 0)) * dollyLinearMetersPerPx;
    distance = clampScalar(distance + delta, 0.75, 160);
    applyPoseToThreeCamera();
    return true;
  }

  function panByPixels(dxPx, dyPx) {
    if (!active) return false;
    const b = computeCameraBasisFromYawPitch(yawRad, pitchRad);
    const scale = Math.max(0.004, distance * panLinearScale);
    const sx = -sanitizeFinite(dxPx, 0) * scale, sy = sanitizeFinite(dyPx, 0) * scale;
    target.x += b.right.x * sx + b.up.x * sy;
    target.y += b.right.y * sx + b.up.y * sy;
    target.z += b.right.z * sx + b.up.z * sy;
    applyPoseToThreeCamera();
    return true;
  }

  function zoomByWheel(deltaY) {
    if (!active) return false;
    const sign = Math.sign(sanitizeFinite(deltaY, 0));
    if (sign === 0) return false;
    distance = clampScalar(distance + sign * wheelLinearStepMeters, 0.75, 160);
    applyPoseToThreeCamera();
    return true;
  }

  function applyFocusBounds(boundsMin, boundsMax) {
    const res = computeFocusCameraState({
      boundsMin, boundsMax,
      fovDegrees: Number(cameraRef?.fov) || 55,
      aspect: Number(cameraRef?.aspect) || 1.6,
    });
    target.x = res.target.x; target.y = res.target.y; target.z = res.target.z;
    distance = res.distance;
    applyPoseToThreeCamera();
    return true;
  }

  function focusObject(obj) {
    if (!obj) return false;
    const proxyAabb = obj.userData?.ftInstanceWorldAabb || obj.userData?.ftColliderAabb || null;
    if (proxyAabb) return applyFocusBounds(proxyAabb.min, proxyAabb.max);
    if (backend.hasBackend && obj.position) {
      const box = backend.computeObjectWorldBox(obj);
      if (box && !box.isEmpty?.()) return applyFocusBounds(box.min, box.max);
    }
    if (!obj.position) return false;
    target.x = sanitizeFinite(obj.position.x, 0);
    target.y = sanitizeFinite(obj.position.y, 1);
    target.z = sanitizeFinite(obj.position.z, 0);
    distance = Math.max(2.5, Math.min(distance, 12));
    applyPoseToThreeCamera();
    return true;
  }

  function update(unscaledDeltaSeconds = 1 / 60) {
    if (!active || disposed) return false;
    const dt = clampScalar(sanitizeFinite(unscaledDeltaSeconds, 1 / 60), 0, 0.1);
    if (dt <= 0 || keysDown.size === 0) return false;
    const b = computeCameraBasisFromYawPitch(yawRad, pitchRad);
    const step = flySpeedMetersPerSec * (keysDown.has('ShiftLeft') || keysDown.has('ShiftRight') ? 2.4 : 1.0) * dt;
    let mx = 0, my = 0, mz = 0;
    if (keysDown.has('KeyW')) { mx += b.forward.x; my += b.forward.y; mz += b.forward.z; }
    if (keysDown.has('KeyS')) { mx -= b.forward.x; my -= b.forward.y; mz -= b.forward.z; }
    if (keysDown.has('KeyD')) { mx += b.right.x; mz += b.right.z; }
    if (keysDown.has('KeyA')) { mx -= b.right.x; mz -= b.right.z; }
    if (keysDown.has('KeyE')) my += 1;
    if (keysDown.has('KeyQ')) my -= 1;
    if (mx === 0 && my === 0 && mz === 0) return false;
    target.x += mx * step; target.y += my * step; target.z += mz * step;
    applyPoseToThreeCamera();
    return true;
  }

  const onPointerDown = (ev) => {
    if (!active || !ev) return;
    const btn = ev.button, alt = Boolean(ev.altKey);
    if (controlMode === EDITOR_CAMERA_MODES.UNITY) {
      dragAction = alt && btn === 0 ? 'orbit' : alt && btn === 2 ? 'dolly' : btn === 2 ? 'look' : btn === 1 ? 'pan' : null;
    } else {
      dragAction = btn === 2 ? 'look' : btn === 1 ? 'pan' : null;
    }
    if (!dragAction) return;
    if (btn === 1 || alt) ev.preventDefault?.();
    dragButton = btn; movedBeyondThreshold = false;
    downX = lastX = Number(ev.clientX) || 0;
    downY = lastY = Number(ev.clientY) || 0;
  };
  const onPointerMove = (ev) => {
    if (!active || !dragAction || !ev) return;
    const cx = Number(ev.clientX) || 0, cy = Number(ev.clientY) || 0;
    if (!movedBeyondThreshold && ((cx - downX) ** 2 + (cy - downY) ** 2 > dragLimitSq)) movedBeyondThreshold = true;
    const dx = cx - lastX, dy = cy - lastY;
    if (dragAction === 'orbit') orbitByPixels(dx, dy);
    else if (dragAction === 'dolly') dollyLinearByPixels(dx, dy);
    else if (dragAction === 'pan') panByPixels(dx, dy);
    else if (dragAction === 'look' && movedBeyondThreshold) lookInPlaceByPixels(dx, dy);
    lastX = cx; lastY = cy;
  };
  const onPointerUp = (ev) => {
    if (!dragAction || !ev || ev.button !== dragButton) return;
    const fireMenu = active && dragAction === 'look' && !movedBeyondThreshold && typeof onRightClickShort === 'function';
    dragAction = null; dragButton = -1; movedBeyondThreshold = false;
    if (fireMenu) onRightClickShort(Number(ev.clientX) || 0, Number(ev.clientY) || 0, ev);
  };
  const onWheel = (ev) => { if (active && ev) { ev.preventDefault?.(); zoomByWheel(ev.deltaY); } };
  const onKeyDown = (ev) => { if (active && ev && !isEditableTarget(ev.target) && ev.code) keysDown.add(ev.code); };
  const onKeyUp = (ev) => { if (ev?.code) keysDown.delete(ev.code); };

  function bindEvents(add) {
    const fn = add ? 'addEventListener' : 'removeEventListener';
    if (canvas && typeof canvas[fn] === 'function') {
      canvas[fn]('pointerdown', onPointerDown);
      canvas[fn]('wheel', onWheel, add ? { passive: false } : undefined);
    }
    if (windowObj && typeof windowObj[fn] === 'function') {
      windowObj[fn]('pointermove', onPointerMove);
      windowObj[fn]('pointerup', onPointerUp);
      windowObj[fn]('keydown', onKeyDown);
      windowObj[fn]('keyup', onKeyUp);
    }
  }

  function attach() { if (attached || disposed) return false; bindEvents(true); attached = true; return true; }
  function detach() { if (!attached) return; bindEvents(false); keysDown.clear(); dragAction = null; dragButton = -1; attached = false; }
  function dispose() { if (disposed) return; exit(); detach(); disposed = true; }
  attach();

  return {
    get active() { return active; }, get attached() { return attached; }, get controlMode() { return controlMode; },
    get yawRad() { return yawRad; }, get pitchRad() { return pitchRad; }, get distance() { return distance; },
    get target() { return { ...target }; },
    setControlMode, toggleControlMode, enter, exit, update,
    orbitByPixels, lookInPlaceByPixels, dollyLinearByPixels, panByPixels, zoomByWheel, focusObject,
    attach, detach, dispose,
    getDiagnostics: () => ({ active, attached, controlMode, yawRad, pitchRad, distance, target: { ...target }, hasSavedPose: savedPose !== null, disposed }),
  };
}
