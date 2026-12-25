// FlyCameraController.js — 通用第一人称本地旋转自由飞行相机控制器（UE5/Unity Scene View 风格，FTEngine L3 world/camera · <=220L）。
// 零 Three.js 硬依赖：鼠标拖拽仅绕相机自身局部原点旋转 (yaw/pitch)，绝不绕远方锚点公转；WASD 沿视线 3D 飞行，EQ 垂直升降，Shift 加速/Alt 微速。

const HALF_PI_SAFE = Math.PI * 0.5 - 0.03; // ±88.3° 防万向节死锁

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function isEditableElement(el) {
  if (!el || typeof el !== 'object') return false;
  const tag = String(el.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
}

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
  let dragKind = 'look'; // 'look' | 'pan' | 'orbit'
  let activePointerId = null;
  let lastX = 0;
  let lastY = 0;
  let focusAnim = null;

  function recomputeBasis() {
    const cp = Math.cos(curPitch);
    const sp = Math.sin(curPitch);
    const sy = Math.sin(curYaw);
    const cy = Math.cos(curYaw);
    // 右手系标准 YXZ：yaw=0 朝向 -Z，pitch>0 抬头 (+Y)，pitch<0 低头 (-Y)
    forward[0] = -sy * cp;
    forward[1] = sp;
    forward[2] = -cy * cp;
    right[0] = cy;
    right[1] = 0;
    right[2] = -sy;
    // up = right × forward
    up[0] = right[1] * forward[2] - right[2] * forward[1];
    up[1] = right[2] * forward[0] - right[0] * forward[2];
    up[2] = right[0] * forward[1] - right[1] * forward[0];
  }
  recomputeBasis();

  function notifyInteract(kind) {
    focusAnim = null;
    if (curAutoOrbit) curAutoOrbit = false;
    onUserInteract?.(kind);
  }

  function shortestAngleDelta(from, to) {
    let d = (to - from) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  /**
   * 编辑器标准 F 键平滑聚焦选中目标：沿当前视角退后至合理构图距离并平滑转向目标中心，
   * 同时将 orbitPivot 锁定到该目标（支持随后 Alt+左键环绕检视），任意键鼠输入随时打断！
   */
  function focusTarget(target, distance = 8.0, { durationSec = 0.28 } = {}) {
    const tx = Number(target?.[0] ?? target?.x) || 0;
    const ty = Number(target?.[1] ?? target?.y) || 0;
    const tz = Number(target?.[2] ?? target?.z) || 0;
    const d = clamp(Number(distance) || 8.0, 1.5, 450);
    // 沿当前相机朝向向量反推理想观察点；若当前平视/仰视过猛则微抬俯角确保正面清晰俯瞰
    let vx = -forward[0], vy = -forward[1], vz = -forward[2];
    const vl = Math.hypot(vx, vy, vz);
    if (vl < 1e-4) { vx = 0; vy = 0.28; vz = 0.96; }
    else { vx /= vl; vy /= vl; vz /= vl; }
    if (vy < 0.10) {
      vy = 0.24;
      const hl = Math.hypot(vx, vz) || 1;
      const hs = Math.sqrt(1 - vy * vy);
      vx = (vx / hl) * hs;
      vz = (vz / hl) * hs;
    }
    const endPos = [tx + vx * d, ty + vy * d, tz + vz * d];
    const fx = (tx - endPos[0]) / d, fy = (ty - endPos[1]) / d, fz = (tz - endPos[2]) / d;
    const endPitch = clamp(Math.asin(clamp(fy, -1, 1)), -HALF_PI_SAFE, HALF_PI_SAFE);
    const endYaw = Math.atan2(-fx, -fz);

    curAutoOrbit = false;
    orbitPivot = [tx, ty, tz];
    orbitRadius = d;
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

  function setPose({ position: p, yaw: y, pitch: pi } = {}) {
    if (p && p.length >= 3) {
      pos[0] = Number(p[0]) || 0;
      pos[1] = Number(p[1]) || 0;
      pos[2] = Number(p[2]) || 0;
    }
    if (typeof y === 'number' && Number.isFinite(y)) curYaw = y;
    if (typeof pi === 'number' && Number.isFinite(pi)) curPitch = clamp(pi, -HALF_PI_SAFE, HALF_PI_SAFE);
    recomputeBasis();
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
  }

  function moveLocal(forwardDelta, rightDelta, worldUpDelta = 0) {
    pos[0] += forward[0] * forwardDelta + right[0] * rightDelta;
    pos[1] += forward[1] * forwardDelta + worldUpDelta;
    pos[2] += forward[2] * forwardDelta + right[2] * rightDelta;
  }

  function applyToCamera(camera) {
    if (!camera) return;
    camera.position?.set?.(pos[0], pos[1], pos[2]);
    if (camera.rotation && typeof camera.rotation.set === 'function') {
      camera.rotation.order = 'YXZ';
      camera.rotation.set(curPitch, curYaw, 0);
    } else if (typeof camera.lookAt === 'function') {
      camera.lookAt(pos[0] + forward[0], pos[1] + forward[1], pos[2] + forward[2]);
    }
    camera.updateMatrixWorld?.(true);
    if (camera.matrixWorldInverse && camera.matrixWorld) {
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    }
  }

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
    } else if (keysDown.size > 0 && safeDt > 0) {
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
      if (fwd !== 0 || rgt !== 0 || upMove !== 0) moveLocal(fwd, rgt, upMove);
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

  const onPointerDown = (e) => {
    if (disposed || (e.button !== undefined && e.button !== 0 && e.button !== 1 && e.button !== 2)) return;
    dragging = true;
    dragKind = e.button === 1 ? 'pan' : ((e.button === 0 && e.altKey) ? 'orbit' : 'look');
    if (dragKind === 'pan') e.preventDefault?.();
    activePointerId = e.pointerId ?? null;
    lastX = e.clientX;
    lastY = e.clientY;
    try { domElement?.setPointerCapture?.(e.pointerId); } catch { /* synthetic event */ }
    notifyInteract('pointer');
  };
  const onPointerMove = (e) => {
    if (disposed || !dragging) return;
    if (activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (dragKind === 'pan') {
      const panScale = Math.max(0.01, orbitRadius * 0.0018);
      pos[0] += (-right[0] * dx + up[0] * dy) * panScale;
      pos[1] += (-right[1] * dx + up[1] * dy) * panScale;
      pos[2] += (-right[2] * dx + up[2] * dy) * panScale;
      orbitPivot[0] += (-right[0] * dx + up[0] * dy) * panScale;
      orbitPivot[1] += (-right[1] * dx + up[1] * dy) * panScale;
      orbitPivot[2] += (-right[2] * dx + up[2] * dy) * panScale;
    } else if (dragKind === 'orbit') {
      const rx = pos[0] - orbitPivot[0], ry = pos[1] - orbitPivot[1], rz = pos[2] - orbitPivot[2];
      const dist = Math.max(1.0, Math.hypot(rx, ry, rz));
      const curO_Pitch = Math.asin(clamp(ry / dist, -0.99, 0.99));
      const curO_Yaw = Math.atan2(rx, rz);
      const nYaw = curO_Yaw - dx * lookSensitivity * 1.35;
      const nPitch = clamp(curO_Pitch + dy * lookSensitivity * 1.35, -HALF_PI_SAFE, HALF_PI_SAFE);
      const cp = Math.cos(nPitch), sp = Math.sin(nPitch);
      lookAt([orbitPivot[0] + Math.sin(nYaw) * cp * dist, orbitPivot[1] + sp * dist, orbitPivot[2] + Math.cos(nYaw) * cp * dist], orbitPivot);
    } else {
      rotateLocal(dx, dy);
    }
  };
  const onPointerUp = (e) => {
    if (!dragging) return;
    if (activePointerId !== null && e?.pointerId !== undefined && e.pointerId !== activePointerId) return;
    dragging = false;
    activePointerId = null;
  };
  const onContextMenu = (e) => { e.preventDefault?.(); };
  const onWheel = (e) => {
    if (disposed) return;
    notifyInteract('wheel');
    if (dragging) {
      // 按住鼠标拖拽时滚轮调节飞行速度（UE5 / Unity Scene View 标准手感）
      curSpeed = clamp(curSpeed * (e.deltaY < 0 ? 1.2 : 0.83), minSpeed, maxSpeed);
    } else {
      // 直接滚轮沿相机自身视线前进/后退（绝不环绕公转）
      const dolly = -e.deltaY * curSpeed * wheelDollyScale;
      moveLocal(dolly, 0, 0);
    }
  };
  const onKeyDown = (e) => {
    if (disposed || isEditableElement(e.target)) return;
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
    update,
    getState,
    dispose,
    get isDisposed() { return disposed; },
  };
}
