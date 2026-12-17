// EditorSceneCamera.js — 单画布 FTEditor 暂停态自由观察相机接管器（FTEngine v0.6.2.0 · 决策 #86 Wave 1A · <= 230L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 暂停后接管单画布：右键拖拽(>5px)环绕 / WASD+QE 自由飞行(由 FtTime.unscaledDeltaTime 驱动永不冻结) / 滚轮缩放 / F 聚焦；
// 右键短按(<5px)不消费环绕，回抛 onRightClickShort 弹出 FTEditor 自定义右键菜单；点击 Play 精确恢复游戏相机位姿。

import { sanitizeFinite, clampScalar } from '../core/NumericGuards.js';
import { computeCameraBasisFromYawPitch, computeFocusCameraState } from './EditorCameraMath.js';

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
}

/**
 * 创建单画布 FTEditor 暂停自由相机接管器。
 */
export function createEditorSceneCamera({
  THREE = null,
  threeCamera = null,
  canvas = null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  orbitSensitivity = 0.0055,
  flySpeedMetersPerSec = 7.5,
  zoomStepRatio = 0.12,
  rightDragThresholdPx = 5,
  onRightClickShort = null,
} = {}) {
  const dragLimitSq = Math.max(4, Number(rightDragThresholdPx) * Number(rightDragThresholdPx));
  const keysDown = new Set();

  let active = false;
  let attached = false;
  let disposed = false;
  let cameraRef = threeCamera || null;
  let savedPose = null;

  let yawRad = 0;
  let pitchRad = -0.35;
  let distance = 6.0;
  const target = { x: 0, y: 1.0, z: 0 };

  let rmbDown = false;
  let rmbStartX = 0;
  let rmbStartY = 0;
  let rmbLastX = 0;
  let rmbLastY = 0;
  let rmbDragged = false;

  function applyPoseToThreeCamera() {
    if (!cameraRef || !cameraRef.position) return;
    const basis = computeCameraBasisFromYawPitch(yawRad, pitchRad);
    cameraRef.position.x = target.x - basis.forward.x * distance;
    cameraRef.position.y = target.y - basis.forward.y * distance;
    cameraRef.position.z = target.z - basis.forward.z * distance;
    if (typeof cameraRef.lookAt === 'function') {
      cameraRef.lookAt(target.x, target.y, target.z);
    }
    cameraRef.updateMatrixWorld?.(true);
  }

  function syncFromThreeCamera(cam) {
    if (!cam?.position) return;
    const px = sanitizeFinite(cam.position.x, 0);
    const py = sanitizeFinite(cam.position.y, 2);
    const pz = sanitizeFinite(cam.position.z, 6);
    let fx = 0, fy = -0.25, fz = -1;
    if (typeof cam.getWorldDirection === 'function' && THREE?.Vector3) {
      const dir = cam.getWorldDirection(new THREE.Vector3());
      fx = sanitizeFinite(dir.x, 0); fy = sanitizeFinite(dir.y, -0.25); fz = sanitizeFinite(dir.z, -1);
    }
    const len = Math.hypot(fx, fy, fz) || 1;
    fx /= len; fy /= len; fz /= len;
    distance = 6.0;
    target.x = px + fx * distance;
    target.y = py + fy * distance;
    target.z = pz + fz * distance;
    yawRad = Math.atan2(fx, -fz);
    pitchRad = clampScalar(Math.asin(clampScalar(fy, -0.99, 0.99)), -1.48, 1.48);
  }

  function enter(cam = cameraRef) {
    if (disposed) return false;
    if (cam) cameraRef = cam;
    if (!cameraRef || !cameraRef.position) { active = true; return true; }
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
    rmbDown = false;
    rmbDragged = false;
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

  function zoomByWheel(deltaY) {
    if (!active) return false;
    const sign = Math.sign(sanitizeFinite(deltaY, 0));
    if (sign === 0) return false;
    distance = clampScalar(distance * (1 + sign * zoomStepRatio), 0.75, 160);
    applyPoseToThreeCamera();
    return true;
  }

  function focusObject(obj) {
    if (!obj) return false;
    if (THREE?.Box3 && THREE?.Vector3 && obj.position) {
      const box = new THREE.Box3().setFromObject(obj);
      if (!box.isEmpty()) {
        const res = computeFocusCameraState({
          boundsMin: box.min,
          boundsMax: box.max,
          fovDegrees: Number(cameraRef?.fov) || 55,
          aspect: Number(cameraRef?.aspect) || 1.6,
        });
        target.x = res.target.x; target.y = res.target.y; target.z = res.target.z;
        distance = res.distance;
        applyPoseToThreeCamera();
        return true;
      }
    }
    if (obj.position) {
      target.x = sanitizeFinite(obj.position.x, 0);
      target.y = sanitizeFinite(obj.position.y, 1);
      target.z = sanitizeFinite(obj.position.z, 0);
      distance = Math.max(2.5, Math.min(distance, 12));
      applyPoseToThreeCamera();
      return true;
    }
    return false;
  }

  function update(unscaledDeltaSeconds = 1 / 60) {
    if (!active || disposed) return false;
    const dt = clampScalar(sanitizeFinite(unscaledDeltaSeconds, 1 / 60), 0, 0.1);
    if (dt <= 0 || keysDown.size === 0) return false;
    const basis = computeCameraBasisFromYawPitch(yawRad, pitchRad);
    const boost = keysDown.has('ShiftLeft') || keysDown.has('ShiftRight') ? 2.4 : 1.0;
    const step = flySpeedMetersPerSec * boost * dt;
    let mx = 0, my = 0, mz = 0;
    if (keysDown.has('KeyW')) { mx += basis.forward.x; my += basis.forward.y; mz += basis.forward.z; }
    if (keysDown.has('KeyS')) { mx -= basis.forward.x; my -= basis.forward.y; mz -= basis.forward.z; }
    if (keysDown.has('KeyD')) { mx += basis.right.x; mz += basis.right.z; }
    if (keysDown.has('KeyA')) { mx -= basis.right.x; mz -= basis.right.z; }
    if (keysDown.has('KeyE')) my += 1;
    if (keysDown.has('KeyQ')) my -= 1;
    if (mx !== 0 || my !== 0 || mz !== 0) {
      target.x += mx * step; target.y += my * step; target.z += mz * step;
      applyPoseToThreeCamera();
      return true;
    }
    return false;
  }

  const onPointerDown = (ev) => {
    if (!active || !ev || ev.button !== 2) return;
    rmbDown = true;
    rmbDragged = false;
    rmbStartX = Number(ev.clientX) || 0;
    rmbStartY = Number(ev.clientY) || 0;
    rmbLastX = rmbStartX;
    rmbLastY = rmbStartY;
  };
  const onPointerMove = (ev) => {
    if (!active || !rmbDown || !ev) return;
    const cx = Number(ev.clientX) || 0;
    const cy = Number(ev.clientY) || 0;
    const totalDx = cx - rmbStartX;
    const totalDy = cy - rmbStartY;
    if (!rmbDragged && (totalDx * totalDx + totalDy * totalDy > dragLimitSq)) rmbDragged = true;
    if (rmbDragged) orbitByPixels(cx - rmbLastX, cy - rmbLastY);
    rmbLastX = cx;
    rmbLastY = cy;
  };
  const onPointerUp = (ev) => {
    if (!rmbDown || !ev || ev.button !== 2) return;
    const wasDrag = rmbDragged;
    rmbDown = false;
    rmbDragged = false;
    if (active && !wasDrag && typeof onRightClickShort === 'function') {
      onRightClickShort(Number(ev.clientX) || 0, Number(ev.clientY) || 0, ev);
    }
  };
  const onWheel = (ev) => {
    if (!active || !ev) return;
    ev.preventDefault?.();
    zoomByWheel(ev.deltaY);
  };
  const onKeyDown = (ev) => {
    if (!active || !ev || isEditableTarget(ev.target)) return;
    if (ev.code) keysDown.add(ev.code);
  };
  const onKeyUp = (ev) => { if (ev?.code) keysDown.delete(ev.code); };

  function attach() {
    if (attached || disposed) return false;
    if (canvas && typeof canvas.addEventListener === 'function') {
      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('wheel', onWheel, { passive: false });
    }
    if (windowObj && typeof windowObj.addEventListener === 'function') {
      windowObj.addEventListener('pointermove', onPointerMove);
      windowObj.addEventListener('pointerup', onPointerUp);
      windowObj.addEventListener('keydown', onKeyDown);
      windowObj.addEventListener('keyup', onKeyUp);
    }
    attached = true;
    return true;
  }

  function detach() {
    if (!attached) return;
    if (canvas && typeof canvas.removeEventListener === 'function') {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('wheel', onWheel);
    }
    if (windowObj && typeof windowObj.removeEventListener === 'function') {
      windowObj.removeEventListener('pointermove', onPointerMove);
      windowObj.removeEventListener('pointerup', onPointerUp);
      windowObj.removeEventListener('keydown', onKeyDown);
      windowObj.removeEventListener('keyup', onKeyUp);
    }
    keysDown.clear();
    attached = false;
  }

  function dispose() {
    if (disposed) return;
    exit();
    detach();
    disposed = true;
  }

  attach();

  return {
    get active() { return active; },
    get attached() { return attached; },
    get yawRad() { return yawRad; },
    get pitchRad() { return pitchRad; },
    get distance() { return distance; },
    get target() { return { ...target }; },
    enter, exit, update, orbitByPixels, zoomByWheel, focusObject, attach, detach, dispose,
    getDiagnostics: () => ({ active, attached, yawRad, pitchRad, distance, target: { ...target }, hasSavedPose: savedPose !== null, disposed }),
  };
}
