// CameraPoseSnapshot.js — FTEngine L3 world/camera 零 GC 纯只读相机位姿快照（v0.1.10.0 Phase J-3A）。
// 核心职责：
//   1. 预分配所有向量槽与 4x4 View/Projection Float32Array(16) 矩阵，稳态每帧更新严格 0 堆对象分配；
//   2. 向 rendering / ui / audio 提供纯只读位姿视图，彻底切断各域对可变相机控制器的隐式耦合；
//   3. 原生支持 ±100m 原点漂移（applyOriginShift）与 Three.js PerspectiveCamera 零 GC 同步。

const DEG_TO_RAD = Math.PI / 180;

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 在预分配的 Float32Array(16) 中原地计算列主序右手 LookAt 视图矩阵（零临时数组分配）。
 */
export function writeLookAtMatrix(out, eyeX, eyeY, eyeZ, targetX, targetY, targetZ, upX, upY, upZ) {
  let zx = eyeX - targetX;
  let zy = eyeY - targetY;
  let zz = eyeZ - targetZ;
  let zLen = Math.hypot(zx, zy, zz);
  if (zLen < 1e-6) {
    zx = 0;
    zy = 0;
    zz = 1;
  } else {
    const inv = 1 / zLen;
    zx *= inv;
    zy *= inv;
    zz *= inv;
  }

  let xx = upY * zz - upZ * zy;
  let xy = upZ * zx - upX * zz;
  let xz = upX * zy - upY * zx;
  let xLen = Math.hypot(xx, xy, xz);
  if (xLen < 1e-6) {
    xx = 1;
    xy = 0;
    xz = 0;
  } else {
    const inv = 1 / xLen;
    xx *= inv;
    xy *= inv;
    xz *= inv;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;

  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;

  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;

  out[12] = -(xx * eyeX + xy * eyeY + xz * eyeZ);
  out[13] = -(yx * eyeX + yy * eyeY + yz * eyeZ);
  out[14] = -(zx * eyeX + zy * eyeY + zz * eyeZ);
  out[15] = 1;
  return out;
}

/**
 * 在预分配的 Float32Array(16) 中原地计算列主序右手透视投影矩阵（OpenGL/WebGL2 NDC [-1, 1]）。
 */
export function writePerspectiveMatrix(out, fovDegrees, aspect, near, far) {
  const safeFov = Math.max(10, Math.min(140, sanitizeFinite(fovDegrees, 54)));
  const safeAspect = Math.max(0.25, Math.min(4.0, sanitizeFinite(aspect, 16 / 10)));
  const safeNear = Math.max(0.01, sanitizeFinite(near, 0.08));
  const safeFar = Math.max(safeNear + 1.0, sanitizeFinite(far, 1500));

  const f = 1.0 / Math.tan(safeFov * 0.5 * DEG_TO_RAD);
  const nf = 1.0 / (safeNear - safeFar);

  out[0] = f / safeAspect;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;

  out[4] = 0;
  out[5] = f;
  out[6] = 0;
  out[7] = 0;

  out[8] = 0;
  out[9] = 0;
  out[10] = (safeFar + safeNear) * nf;
  out[11] = -1;

  out[12] = 0;
  out[13] = 0;
  out[14] = 2 * safeFar * safeNear * nf;
  out[15] = 0;
  return out;
}

/**
 * 创建零 GC 预分配相机位姿快照容器。
 * 对外仅暴露不可篡改属性的只读视图对象（所有写操作均经 writePose 原地更新）。
 */
export function createCameraPoseSnapshot(initial = {}) {
  const position = { x: 0, y: 1.6, z: 5.2 };
  const target = { x: 0, y: 1.55, z: 0 };
  const up = { x: 0, y: 1, z: 0 };
  const forwardXZ = { x: 0, z: -1 };
  const rightXZ = { x: 1, z: 0 };
  const viewMatrix = new Float32Array(16);
  const projectionMatrix = new Float32Array(16);

  const state = {
    frameId: 0,
    fovDegrees: sanitizeFinite(initial.fovDegrees, 54),
    near: sanitizeFinite(initial.near, 0.08),
    far: sanitizeFinite(initial.far, 1500),
    aspect: sanitizeFinite(initial.aspect, 16 / 10),
    mode: String(initial.mode || 'exploration'),
    mountPreset: String(initial.mountPreset || 'on_foot'),
    currentDistance: sanitizeFinite(initial.currentDistance, 5.2),
    desiredDistance: sanitizeFinite(initial.desiredDistance, 5.2),
    isWallBlocked: false,
    isInterior: false,
    playerFadeOpacity: 1.0,
    occludedDitherCount: 0,
    partAimUiLiftMeters: 0.0,
    activeTrackId: null,
    activeTrackWeight: 0.0,
    singleStageSpringArmActive: false,
  };

  function recomputeMatrices() {
    writeLookAtMatrix(
      viewMatrix,
      position.x,
      position.y,
      position.z,
      target.x,
      target.y,
      target.z,
      up.x,
      up.y,
      up.z
    );
    writePerspectiveMatrix(projectionMatrix, state.fovDegrees, state.aspect, state.near, state.far);
  }

  recomputeMatrices();

  // 预创建只读代理视图，稳态每帧读取 0 分配
  const readOnlyPosition = Object.freeze({
    get x() { return position.x; },
    get y() { return position.y; },
    get z() { return position.z; },
  });
  const readOnlyTarget = Object.freeze({
    get x() { return target.x; },
    get y() { return target.y; },
    get z() { return target.z; },
  });
  const readOnlyUp = Object.freeze({
    get x() { return up.x; },
    get y() { return up.y; },
    get z() { return up.z; },
  });
  const readOnlyForwardXZ = Object.freeze({
    get x() { return forwardXZ.x; },
    get z() { return forwardXZ.z; },
  });
  const readOnlyRightXZ = Object.freeze({
    get x() { return rightXZ.x; },
    get z() { return rightXZ.z; },
  });

  const readOnlyView = Object.freeze({
    get frameId() { return state.frameId; },
    get position() { return readOnlyPosition; },
    get target() { return readOnlyTarget; },
    get up() { return readOnlyUp; },
    get forwardXZ() { return readOnlyForwardXZ; },
    get rightXZ() { return readOnlyRightXZ; },
    get viewMatrix() { return viewMatrix; },
    get projectionMatrix() { return projectionMatrix; },
    get fovDegrees() { return state.fovDegrees; },
    get near() { return state.near; },
    get far() { return state.far; },
    get aspect() { return state.aspect; },
    get mode() { return state.mode; },
    get mountPreset() { return state.mountPreset; },
    get currentDistance() { return state.currentDistance; },
    get desiredDistance() { return state.desiredDistance; },
    get isWallBlocked() { return state.isWallBlocked; },
    get isInterior() { return state.isInterior; },
    get playerFadeOpacity() { return state.playerFadeOpacity; },
    get occludedDitherCount() { return state.occludedDitherCount; },
    get partAimUiLiftMeters() { return state.partAimUiLiftMeters; },
    get activeTrackId() { return state.activeTrackId; },
    get activeTrackWeight() { return state.activeTrackWeight; },
    get singleStageSpringArmActive() { return state.singleStageSpringArmActive; },
  });

  function writePose({
    posX,
    posY,
    posZ,
    targetX,
    targetY,
    targetZ,
    upX = 0,
    upY = 1,
    upZ = 0,
    forwardX = 0,
    forwardZ = -1,
    rightX = 1,
    rightZ = 0,
    fovDegrees = state.fovDegrees,
    near = state.near,
    far = state.far,
    aspect = state.aspect,
    mode = state.mode,
    mountPreset = state.mountPreset,
    currentDistance = state.currentDistance,
    desiredDistance = state.desiredDistance,
    isWallBlocked = false,
    isInterior = false,
    playerFadeOpacity = 1.0,
    occludedDitherCount = 0,
    partAimUiLiftMeters = 0.0,
    activeTrackId = null,
    activeTrackWeight = 0.0,
    singleStageSpringArmActive = false,
  }) {
    state.frameId += 1;
    position.x = sanitizeFinite(posX, position.x);
    position.y = sanitizeFinite(posY, position.y);
    position.z = sanitizeFinite(posZ, position.z);

    target.x = sanitizeFinite(targetX, target.x);
    target.y = sanitizeFinite(targetY, target.y);
    target.z = sanitizeFinite(targetZ, target.z);

    up.x = sanitizeFinite(upX, 0);
    up.y = sanitizeFinite(upY, 1);
    up.z = sanitizeFinite(upZ, 0);

    forwardXZ.x = sanitizeFinite(forwardX, forwardXZ.x);
    forwardXZ.z = sanitizeFinite(forwardZ, forwardXZ.z);
    rightXZ.x = sanitizeFinite(rightX, rightXZ.x);
    rightXZ.z = sanitizeFinite(rightZ, rightXZ.z);

    state.fovDegrees = sanitizeFinite(fovDegrees, state.fovDegrees);
    state.near = Math.max(0.01, sanitizeFinite(near, state.near));
    state.far = Math.max(state.near + 1, sanitizeFinite(far, state.far));
    state.aspect = Math.max(0.25, sanitizeFinite(aspect, state.aspect));
    state.mode = String(mode);
    state.mountPreset = String(mountPreset);
    state.currentDistance = sanitizeFinite(currentDistance, state.currentDistance);
    state.desiredDistance = sanitizeFinite(desiredDistance, state.desiredDistance);
    state.isWallBlocked = Boolean(isWallBlocked);
    state.isInterior = Boolean(isInterior);
    state.playerFadeOpacity = sanitizeFinite(playerFadeOpacity, 1.0);
    state.occludedDitherCount = Math.max(0, Math.floor(sanitizeFinite(occludedDitherCount, 0)));
    state.partAimUiLiftMeters = sanitizeFinite(partAimUiLiftMeters, 0.0);
    state.activeTrackId = activeTrackId || null;
    state.activeTrackWeight = sanitizeFinite(activeTrackWeight, 0.0);
    state.singleStageSpringArmActive = Boolean(singleStageSpringArmActive);

    recomputeMatrices();
    return readOnlyView;
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    position.x += sx;
    position.y += sy;
    position.z += sz;
    target.x += sx;
    target.y += sy;
    target.z += sz;
    recomputeMatrices();
    return readOnlyView;
  }

  function syncToThreeCamera(threeCamera) {
    if (!threeCamera || !threeCamera.position) return false;
    threeCamera.position.set(position.x, position.y, position.z);
    if (threeCamera.up && typeof threeCamera.up.set === 'function') {
      threeCamera.up.set(up.x, up.y, up.z);
    }
    if (typeof threeCamera.lookAt === 'function') {
      threeCamera.lookAt(target.x, target.y, target.z);
    }
    let projDirty = false;
    if (typeof threeCamera.fov === 'number' && Math.abs(threeCamera.fov - state.fovDegrees) > 0.02) {
      threeCamera.fov = state.fovDegrees;
      projDirty = true;
    }
    if (typeof threeCamera.near === 'number' && Math.abs(threeCamera.near - state.near) > 1e-4) {
      threeCamera.near = state.near;
      projDirty = true;
    }
    if (typeof threeCamera.far === 'number' && Math.abs(threeCamera.far - state.far) > 0.1) {
      threeCamera.far = state.far;
      projDirty = true;
    }
    if (projDirty && typeof threeCamera.updateProjectionMatrix === 'function') {
      threeCamera.updateProjectionMatrix();
    }
    return true;
  }

  return {
    view: readOnlyView,
    writePose,
    applyOriginShift,
    syncToThreeCamera,
    getReadOnlyView() {
      return readOnlyView;
    },
  };
}
