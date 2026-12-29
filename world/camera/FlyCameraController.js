// FlyCameraController.js — 通用第一人称本地旋转自由飞行相机控制器（UE5/Unity Scene View 风格，FTEngine L3 world/camera · <=410L）。
// 零 Three.js 硬依赖：鼠标拖拽仅绕相机自身局部原点旋转 (yaw/pitch)，绝不绕远方锚点公转；WASD 沿视线 3D 飞行，EQ 垂直升降，Shift 加速/Alt 微速。

import {
  HALF_PI_SAFE,
  clamp,
  isEditableElement,
  shortestAngleDelta,
  recomputeFlyBasis,
  computeFocusPose,
  resolveFlyDragKind,
  applyPoseToCamera,
} from './FlyCameraPoseMath.js';

/**
 * 创建通用自由飞行相机控制器（鼠标局部原地转向 + WASD 视线飞行 + EQ 升降 + 滚轮推进/调速）。
 */
export function createFlyCameraController({
  domElement = null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  position = [0, 6, 20],
  yaw = 0,
  pitch = 0,
  moveSpeed = 32,
  minSpeed = 2,
  maxSpeed = 600,
  boostMultiplier = 4.0,
  slowMultiplier = 0.25,
  lookSensitivity = 0.0038,
  wheelDollyScale = 0.012,
  autoOrbit = false,
  autoOrbitSpeed = 0.12,
  editorInputMode = 'unity_ue', // 引擎全场景统一 Unity + UE5 飞控默认模式（传 'legacy' 可兼容旧左键转向）
  isOrthographic = () => false,
  getOrthoHalfHeight = () => 24,
  onOrthoZoom = null,
  isKeyboardFlyAllowed = null,
  onUserInteract = null,
} = {}) {
  const pos = [Number(position[0]) || 0, Number(position[1]) || 0, Number(position[2]) || 0];
  let curYaw = Number(yaw) || 0;
  let curPitch = clamp(Number(pitch) || 0, -HALF_PI_SAFE, HALF_PI_SAFE);
  let curSpeed = clamp(Number(moveSpeed) || 32, minSpeed, maxSpeed);
  let curAutoOrbit = Boolean(autoOrbit);
  let orbitPivot = [0, 0, 0];
  let orbitRadius = 30;
  let disposed = false;

  const forward = new Float32Array(3);
  const right = new Float32Array(3);
  const up = new Float32Array(3);
  const keysDown = new Set();
  let dragging = false;
  let dragKind = 'look'; // 'look' | 'pan' | 'orbit' | 'zoom'
  let activePointerId = null;
  let activeButton = -1;
  let lastX = 0;
  let lastY = 0;
  let focusAnim = null;

  function syncOrthoSafeAnchor() {
    if (!isOrthographic()) return;
    const safeDist = Math.max(180, (Number(getOrthoHalfHeight?.()) || 24) * 3.5);
    orbitRadius = safeDist;
    pos[0] = orbitPivot[0] - forward[0] * safeDist;
    pos[1] = orbitPivot[1] - forward[1] * safeDist;
    pos[2] = orbitPivot[2] - forward[2] * safeDist;
  }

  const recomputeBasis = () => recomputeFlyBasis(curYaw, curPitch, forward, right, up);
  recomputeBasis();

  function notifyInteract(kind) {
    focusAnim = null;
    if (curAutoOrbit) curAutoOrbit = false;
    onUserInteract?.(kind);
  }

  /**
   * 编辑器标准 F 键平滑聚焦选中目标：沿当前视角退后至合理构图距离并平滑转向目标中心，
   * 同时将 orbitPivot 锁定到该目标（支持随后 Alt+左键环绕检视），任意键鼠输入随时打断！
   */
  function focusTarget(target, distance = 8.0, { durationSec = 0.28 } = {}) {
    const { pivot, radius, endPos, endYaw, endPitch } = computeFocusPose(target, distance, forward);
    curAutoOrbit = false;
    orbitPivot = pivot;
    orbitRadius = radius;
    const dur = Math.max(0, Number(durationSec) || 0);
    if (dur <= 1e-4) {
      focusAnim = null;
      setPose({ position: endPos, yaw: endYaw, pitch: endPitch });
      return getState();
    }
    focusAnim = {
      elapsed: 0,
      duration: dur,
      startPos: [pos[0], pos[1], pos[2]],
      endPos,
      startYaw: curYaw,
      deltaYaw: shortestAngleDelta(curYaw, endYaw),
      startPitch: curPitch,
      deltaPitch: endPitch - curPitch,
    };
    return getState();
  }

  function syncOrbitPivotAhead() {
    const r = Math.max(1.0, orbitRadius);
    orbitPivot[0] = pos[0] + forward[0] * r;
    orbitPivot[1] = pos[1] + forward[1] * r;
    orbitPivot[2] = pos[2] + forward[2] * r;
  }

  function setPose({ position: p, yaw: y, pitch: pi } = {}) {
    if (p && p.length >= 3) {
      pos[0] = Number(p[0]) || 0;
      pos[1] = Number(p[1]) || 0;
      pos[2] = Number(p[2]) || 0;
    }
    if (typeof y === 'number' && Number.isFinite(y)) curYaw = y;
    if (typeof pi === 'number' && Number.isFinite(pi)) curPitch = clamp(pi, -HALF_PI_SAFE, HALF_PI_SAFE);
    recomputeBasis();
    syncOrbitPivotAhead();
  }

  /** 将相机放到 eye 位置并精确对准 target，内部转换为本地 (position, yaw, pitch)，后续旋转均原地绕 eye。 */
  function lookAt(eye, target) {
    pos[0] = Number(eye[0]) || 0;
    pos[1] = Number(eye[1]) || 0;
    pos[2] = Number(eye[2]) || 0;
    const dx = (Number(target[0]) || 0) - pos[0];
    const dy = (Number(target[1]) || 0) - pos[1];
    const dz = (Number(target[2]) || 0) - pos[2];
    const dist = Math.hypot(dx, dy, dz);
    orbitPivot = [Number(target[0]) || 0, Number(target[1]) || 0, Number(target[2]) || 0];
    orbitRadius = Math.max(1.0, dist);
    if (dist > 1e-6) {
      const fx = dx / dist, fy = dy / dist, fz = dz / dist;
      curPitch = clamp(Math.asin(clamp(fy, -1, 1)), -HALF_PI_SAFE, HALF_PI_SAFE);
      curYaw = Math.atan2(-fx, -fz);
    }
    recomputeBasis();
  }

  /** 兼容历史 Orbit 视角预设参数 (target, dist, orbitYaw, orbitPitch)：换算为精确 eye 坐标与本地朝向。 */
  function setFromOrbit(target, dist, orbitYaw, orbitPitch) {
    const d = Math.max(0.5, Number(dist) || 10);
    const cp = Math.cos(orbitPitch);
    const sp = Math.sin(orbitPitch);
    const eye = [
      target[0] + Math.sin(orbitYaw) * cp * d,
      target[1] + sp * d,
      target[2] + Math.cos(orbitYaw) * cp * d,
    ];
    lookAt(eye, target);
  }

  function rotateLocal(deltaX, deltaY) {
    curYaw -= deltaX * lookSensitivity;
    curPitch = clamp(curPitch - deltaY * lookSensitivity, -HALF_PI_SAFE, HALF_PI_SAFE);
    recomputeBasis();
    syncOrbitPivotAhead();
  }

  function moveLocal(forwardDelta, rightDelta, worldUpDelta = 0) {
    pos[0] += forward[0] * forwardDelta + right[0] * rightDelta;
    pos[1] += forward[1] * forwardDelta + worldUpDelta;
    pos[2] += forward[2] * forwardDelta + right[2] * rightDelta;
  }

  const applyToCamera = (camera) => applyPoseToCamera(camera, pos, curYaw, curPitch, forward);

  function update(dt, camera = null) {
    const safeDt = clamp(Number(dt) || 0, 0, 0.1);
    if (focusAnim && safeDt > 0) {
      focusAnim.elapsed += safeDt;
      const t = clamp(focusAnim.elapsed / focusAnim.duration, 0, 1);
      const ease = 1 - Math.pow(1 - t, 3);
      pos[0] = focusAnim.startPos[0] + (focusAnim.endPos[0] - focusAnim.startPos[0]) * ease;
      pos[1] = focusAnim.startPos[1] + (focusAnim.endPos[1] - focusAnim.startPos[1]) * ease;
      pos[2] = focusAnim.startPos[2] + (focusAnim.endPos[2] - focusAnim.startPos[2]) * ease;
      curYaw = focusAnim.startYaw + focusAnim.deltaYaw * ease;
      curPitch = clamp(focusAnim.startPitch + focusAnim.deltaPitch * ease, -HALF_PI_SAFE, HALF_PI_SAFE);
      recomputeBasis();
      if (t >= 1) focusAnim = null;
    } else if (curAutoOrbit && safeDt > 0) {
      // 可选演示巡航模式：绕上次预设焦点缓慢公转；一旦鼠标/键盘介入自动切回纯本地自由飞行
      const relX = pos[0] - orbitPivot[0];
      const relZ = pos[2] - orbitPivot[2];
      const ang = autoOrbitSpeed * safeDt;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const nx = orbitPivot[0] + relX * ca + relZ * sa;
      const nz = orbitPivot[2] - relX * sa + relZ * ca;
      lookAt([nx, pos[1], nz], orbitPivot);
    } else if (
      keysDown.size > 0
      && safeDt > 0
      && !isEditableElement(windowObj?.document?.activeElement)
      && (typeof isKeyboardFlyAllowed !== 'function' || isKeyboardFlyAllowed())
    ) {
      const mul = (keysDown.has('ShiftLeft') || keysDown.has('ShiftRight'))
        ? boostMultiplier
        : ((keysDown.has('AltLeft') || keysDown.has('AltRight') || keysDown.has('ControlLeft') || keysDown.has('ControlRight')) ? slowMultiplier : 1.0);
      const step = curSpeed * mul * safeDt;
      let fwd = 0, rgt = 0, upMove = 0;
      if (keysDown.has('KeyW') || keysDown.has('ArrowUp')) fwd += step;
      if (keysDown.has('KeyS') || keysDown.has('ArrowDown')) fwd -= step;
      if (keysDown.has('KeyD') || keysDown.has('ArrowRight')) rgt += step;
      if (keysDown.has('KeyA') || keysDown.has('ArrowLeft')) rgt -= step;
      if (keysDown.has('KeyE') || keysDown.has('Space')) upMove += step * 0.8;
      if (keysDown.has('KeyQ') || keysDown.has('KeyC')) upMove -= step * 0.8;
      if (isOrthographic()) {
        if (fwd !== 0) {
          onOrthoZoom?.(Math.exp(-fwd * 0.025));
          syncOrthoSafeAnchor();
        }
        if (rgt !== 0 || upMove !== 0) {
          const panUnit = Math.max(0.25, (Number(getOrthoHalfHeight?.()) || 24) * 0.045);
          const dxW = right[0] * rgt * panUnit + up[0] * upMove * panUnit;
          const dyW = right[1] * rgt * panUnit + up[1] * upMove * panUnit;
          const dzW = right[2] * rgt * panUnit + up[2] * upMove * panUnit;
          orbitPivot[0] += dxW; orbitPivot[1] += dyW; orbitPivot[2] += dzW;
          syncOrthoSafeAnchor();
        }
      } else if (fwd !== 0 || rgt !== 0 || upMove !== 0) {
        moveLocal(fwd, rgt, upMove);
        orbitPivot[0] += forward[0] * fwd + right[0] * rgt;
        orbitPivot[1] += forward[1] * fwd + upMove;
        orbitPivot[2] += forward[2] * fwd + right[2] * rgt;
      }
    }
    if (camera) applyToCamera(camera);
    return getState();
  }

  function getState() {
    return {
      position: [pos[0], pos[1], pos[2]],
      yaw: curYaw,
      pitch: curPitch,
      forward: [forward[0], forward[1], forward[2]],
      right: [right[0], right[1], right[2]],
      up: [up[0], up[1], up[2]],
      moveSpeed: curSpeed,
      autoOrbit: curAutoOrbit,
      orbitPivot: [...orbitPivot],
      isFocusing: Boolean(focusAnim),
    };
  }

  const resolveDragKind = (button, altKey) => resolveFlyDragKind(editorInputMode, button, altKey);

  const onPointerDown = (e) => {
    if (disposed || (e.button !== undefined && e.button !== 0 && e.button !== 1 && e.button !== 2)) return;
    const btn = e.button ?? 0;
    // 防多键同时按下冲突（如按住 Alt 时同时按右键+左键）：保持当前活跃拖拽，绝不中途劫持模式导致相机跳变！
    if (dragging && activeButton >= 0 && activeButton !== btn) {
      e.preventDefault?.();
      return;
    }
    const nextKind = resolveDragKind(btn, Boolean(e.altKey));
    if (!nextKind) return;
    dragging = true;
    dragKind = nextKind;
    activeButton = btn;
    if (dragKind === 'pan' || dragKind === 'zoom' || dragKind === 'orbit') e.preventDefault?.();
    activePointerId = e.pointerId ?? null;
    lastX = e.clientX;
    lastY = e.clientY;
    try { domElement?.setPointerCapture?.(e.pointerId); } catch (err) { console.debug?.('[FlyCam] setPointerCapture:', err?.message || err); }
    notifyInteract('pointer');
  };
  const onPointerMove = (e) => {
    if (disposed || !dragging) return;
    if (activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) return;
    const dx = clamp(e.clientX - lastX, -120, 120);
    const dy = clamp(e.clientY - lastY, -120, 120);
    lastX = e.clientX;
    lastY = e.clientY;
    if (dragKind === 'pan') {
      const panScale = isOrthographic()
        ? Math.max(0.005, (Number(getOrthoHalfHeight?.()) || 24) * 0.0024)
        : Math.max(0.01, orbitRadius * 0.0018);
      const mx = (-right[0] * dx + up[0] * dy) * panScale;
      const my = (-right[1] * dx + up[1] * dy) * panScale;
      const mz = (-right[2] * dx + up[2] * dy) * panScale;
      pos[0] += mx; pos[1] += my; pos[2] += mz;
      orbitPivot[0] += mx; orbitPivot[1] += my; orbitPivot[2] += mz;
    } else if (dragKind === 'zoom') {
      // Unity Alt + 右键拖拽：平滑缩放（绝不旋转、绝不抖动）
      const zoomDelta = dx - dy;
      if (isOrthographic()) {
        onOrthoZoom?.(Math.exp(-zoomDelta * 0.0055));
        syncOrthoSafeAnchor();
      } else {
        const dolly = zoomDelta * Math.max(0.04, orbitRadius * 0.0045);
        moveLocal(dolly, 0, 0);
        orbitRadius = Math.max(1.0, Math.hypot(pos[0] - orbitPivot[0], pos[1] - orbitPivot[1], pos[2] - orbitPivot[2]));
      }
    } else if (dragKind === 'orbit') {
      const rx = pos[0] - orbitPivot[0], ry = pos[1] - orbitPivot[1], rz = pos[2] - orbitPivot[2];
      const dist = isOrthographic() ? Math.max(180, (Number(getOrthoHalfHeight?.()) || 24) * 3.5) : Math.max(1.0, Math.hypot(rx, ry, rz));
      const curO_Pitch = Math.asin(clamp(ry / Math.max(1e-4, Math.hypot(rx, ry, rz)), -0.99, 0.99));
      const curO_Yaw = Math.atan2(rx, rz);
      const nYaw = curO_Yaw - dx * lookSensitivity * 1.35;
      const nPitch = clamp(curO_Pitch + dy * lookSensitivity * 1.35, -HALF_PI_SAFE, HALF_PI_SAFE);
      const cp = Math.cos(nPitch), sp = Math.sin(nPitch);
      lookAt([orbitPivot[0] + Math.sin(nYaw) * cp * dist, orbitPivot[1] + sp * dist, orbitPivot[2] + Math.cos(nYaw) * cp * dist], orbitPivot);
    } else {
      rotateLocal(dx, dy);
      if (isOrthographic()) syncOrthoSafeAnchor();
    }
  };
  const onPointerUp = (e) => {
    if (!dragging) return;
    if (activePointerId !== null && e?.pointerId !== undefined && e.pointerId !== activePointerId) return;
    if (e?.button !== undefined && activeButton >= 0 && e.button !== activeButton) return;
    dragging = false;
    activePointerId = null;
    activeButton = -1;
  };
  const onContextMenu = (e) => { e.preventDefault?.(); };
  const onWheel = (e) => {
    if (disposed) return;
    notifyInteract('wheel');
    if (dragging && dragKind === 'look') {
      curSpeed = clamp(curSpeed * (e.deltaY < 0 ? 1.2 : 0.83), minSpeed, maxSpeed);
    } else if (isOrthographic()) {
      onOrthoZoom?.(e.deltaY > 0 ? 1.12 : 0.89);
      syncOrthoSafeAnchor();
    } else {
      const dolly = -e.deltaY * curSpeed * wheelDollyScale;
      moveLocal(dolly, 0, 0);
      orbitRadius = Math.max(1.0, Math.hypot(pos[0] - orbitPivot[0], pos[1] - orbitPivot[1], pos[2] - orbitPivot[2]));
    }
  };
  const onKeyDown = (e) => {
    if (disposed || isEditableElement(e?.target) || isEditableElement(windowObj?.document?.activeElement)) return;
    if ((e?.ctrlKey || e?.metaKey) && e?.code !== 'ControlLeft' && e?.code !== 'ControlRight') return;
    keysDown.add(e.code);
    if (e.code === 'KeyW' || e.code === 'KeyS' || e.code === 'KeyA' || e.code === 'KeyD' || e.code === 'KeyQ' || e.code === 'KeyE') {
      notifyInteract('key');
    }
  };
  const onKeyUp = (e) => { keysDown.delete(e.code); };
  const onBlur = () => { keysDown.clear(); dragging = false; activePointerId = null; };

  if (domElement) {
    domElement.addEventListener('pointerdown', onPointerDown);
    domElement.addEventListener('contextmenu', onContextMenu);
    domElement.addEventListener('wheel', onWheel, { passive: true });
  }
  if (windowObj) {
    windowObj.addEventListener('pointermove', onPointerMove);
    windowObj.addEventListener('pointerup', onPointerUp);
    windowObj.addEventListener('pointercancel', onPointerUp);
    windowObj.addEventListener('keydown', onKeyDown);
    windowObj.addEventListener('keyup', onKeyUp);
    windowObj.addEventListener('blur', onBlur);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    keysDown.clear();
    dragging = false;
    if (domElement) {
      domElement.removeEventListener('pointerdown', onPointerDown);
      domElement.removeEventListener('contextmenu', onContextMenu);
      domElement.removeEventListener('wheel', onWheel);
    }
    if (windowObj) {
      windowObj.removeEventListener('pointermove', onPointerMove);
      windowObj.removeEventListener('pointerup', onPointerUp);
      windowObj.removeEventListener('pointercancel', onPointerUp);
      windowObj.removeEventListener('keydown', onKeyDown);
      windowObj.removeEventListener('keyup', onKeyUp);
      windowObj.removeEventListener('blur', onBlur);
    }
  }

  return {
    setPose,
    lookAt,
    setFromOrbit,
    focusTarget,
    rotateLocal,
    moveLocal,
    setMoveSpeed(s) { curSpeed = clamp(Number(s) || 32, minSpeed, maxSpeed); },
    setAutoOrbit(flag) { curAutoOrbit = Boolean(flag); },
    applyToCamera,
    syncOrthoSafeAnchor,
    update,
    getState,
    isDragging: () => dragging,
    isRightMouseFlying: () => dragging && dragKind === 'look',
    getDragKind: () => (dragging ? dragKind : null),
    dispose,
    get isDisposed() { return disposed; },
  };
}
