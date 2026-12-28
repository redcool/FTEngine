// FlyCameraPoseMath.js — 自由飞行相机纯姿态数学与输入模式解析辅助模块（零 DOM/Three.js 依赖，<=110L）。

export const HALF_PI_SAFE = Math.PI * 0.5 - 0.03; // ±88.3° 防万向节死锁

export function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

export function isEditableElement(el) {
  if (!el || typeof el !== 'object') return false;
  const tag = String(el.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
}

export function shortestAngleDelta(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** 按标准右手系 YXZ 欧拉角重算相机 forward / right / up 正交基。 */
export function recomputeFlyBasis(yaw, pitch, forward, right, up) {
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const sy = Math.sin(yaw);
  const cy = Math.cos(yaw);
  forward[0] = -sy * cp;
  forward[1] = sp;
  forward[2] = -cy * cp;
  right[0] = cy;
  right[1] = 0;
  right[2] = -sy;
  up[0] = right[1] * forward[2] - right[2] * forward[1];
  up[1] = right[2] * forward[0] - right[0] * forward[2];
  up[2] = right[0] * forward[1] - right[1] * forward[0];
}

/** 计算 F 键聚焦目标的理想观察位置与终态 yaw/pitch。 */
export function computeFocusPose(target, distance, forward) {
  const tx = Number(target?.[0] ?? target?.x) || 0;
  const ty = Number(target?.[1] ?? target?.y) || 0;
  const tz = Number(target?.[2] ?? target?.z) || 0;
  const d = clamp(Number(distance) || 8.0, 1.5, 450);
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
  return { pivot: [tx, ty, tz], radius: d, endPos, endYaw, endPitch };
}

/** 统一解析 Unity + UE5 编辑器键鼠组合映射（左键空白留给点选/框选，Alt+左=Orbit，Alt+右=Zoom，右键=Look，中键=Pan）。 */
export function resolveFlyDragKind(editorInputMode, button, altKey) {
  if (button === 1) return 'pan';
  if (editorInputMode === 'unity_ue') {
    if (button === 0 && altKey) return 'orbit';
    if (button === 2 && altKey) return 'zoom';
    if (button === 2 && !altKey) return 'look';
    return null;
  }
  return (button === 0 && altKey) ? 'orbit' : 'look';
}

/** 将内部 pose 同步写入任意兼容 camera 对象（Three.js Camera 或抽象相机句柄）。 */
export function applyPoseToCamera(camera, pos, yaw, pitch, forward) {
  if (!camera) return;
  camera.position?.set?.(pos[0], pos[1], pos[2]);
  if (camera.rotation && typeof camera.rotation.set === 'function') {
    camera.rotation.order = 'YXZ';
    camera.rotation.set(pitch, yaw, 0);
  } else if (typeof camera.lookAt === 'function') {
    camera.lookAt(pos[0] + forward[0], pos[1] + forward[1], pos[2] + forward[2]);
  }
  camera.updateMatrixWorld?.(true);
  if (camera.matrixWorldInverse && camera.matrixWorld) {
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  }
}
