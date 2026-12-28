// EditorCameraMath.js — Unity 风格场景编辑器相机数学与 Gizmo 吸附算法（Three.js 标准右手 Y-up 坐标系）。
// 坐标系约定：+X 右（红）、+Y 上（绿）、-Z 前（蓝虚线参考）；零 DOM / 零 Three.js 硬依赖。

export const THREE_STANDARD_AXES = Object.freeze({
  HANDEDNESS: 'right-handed',
  RIGHT: Object.freeze([1, 0, 0]),
  UP: Object.freeze([0, 1, 0]),
  FORWARD: Object.freeze([0, 0, -1]),
});

export const GIZMO_MODES = Object.freeze({
  VIEW: 'view',
  TRANSLATE: 'translate',
  ROTATE: 'rotate',
  SCALE: 'scale',
  UNIVERSAL: 'universal',
});

export const GIZMO_SPACES = Object.freeze({
  WORLD: 'world',
  LOCAL: 'local',
});

/**
 * 计算 3D Gizmo 的屏幕恒定缩放因子：clamp(dist * 0.14, 0.35, 25.0)。
 */
export function computeConstantGizmoScale(cameraPos, gizmoCenter) {
  const cx = sanitizeFinite(Array.isArray(cameraPos) ? cameraPos[0] : cameraPos?.x, 0);
  const cy = sanitizeFinite(Array.isArray(cameraPos) ? cameraPos[1] : cameraPos?.y, 0);
  const cz = sanitizeFinite(Array.isArray(cameraPos) ? cameraPos[2] : cameraPos?.z, 0);
  const gx = sanitizeFinite(Array.isArray(gizmoCenter) ? gizmoCenter[0] : gizmoCenter?.x, 0);
  const gy = sanitizeFinite(Array.isArray(gizmoCenter) ? gizmoCenter[1] : gizmoCenter?.y, 0);
  const gz = sanitizeFinite(Array.isArray(gizmoCenter) ? gizmoCenter[2] : gizmoCenter?.z, 0);
  return clamp(Math.hypot(cx - gx, cy - gy, cz - gz) * 0.14, 0.35, 25.0);
}

const DEG_TO_RAD = Math.PI / 180;
const MIN_PITCH_RAD = (-86 * Math.PI) / 180;
const MAX_PITCH_RAD = (86 * Math.PI) / 180;

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clamp(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

/**
 * 根据球坐标 (yaw, pitch) 计算相机前向、右向、上向单位基向量（Three.js 右手系，yaw=0 朝向 -Z）。
 */
export function computeCameraBasisFromYawPitch(yawRadians, pitchRadians) {
  const yaw = sanitizeFinite(yawRadians, 0);
  const pitch = clamp(sanitizeFinite(pitchRadians, -0.45), MIN_PITCH_RAD, MAX_PITCH_RAD);
  const cosPitch = Math.cos(pitch);

  // yaw=0, pitch=0 -> forward = (0, 0, -1), right = (1, 0, 0), up = (0, 1, 0)
  const forward = {
    x: Math.sin(yaw) * cosPitch,
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * cosPitch,
  };
  const right = {
    x: Math.cos(yaw),
    y: 0,
    z: Math.sin(yaw),
  };
  // up = cross(right, forward)
  const up = {
    x: right.y * forward.z - right.z * forward.y,
    y: right.z * forward.x - right.x * forward.z,
    z: right.x * forward.y - right.y * forward.x,
  };

  return { forward, right, up, yawRadians: yaw, pitchRadians: pitch };
}

/**
 * Unity 风格 `F` 键包围盒聚焦算法：计算包围盒中心与保证完整入镜的最佳相机距离。
 */
export function computeFocusCameraState({
  boundsMin = { x: -0.5, y: 0, z: -0.5 },
  boundsMax = { x: 0.5, y: 1, z: 0.5 },
  fovDegrees = 55,
  aspect = 16 / 10,
  paddingFactor = 1.35,
  minDistance = 0.85,
  maxDistance = 120,
} = {}) {
  const minX = sanitizeFinite(boundsMin?.x, -0.5);
  const minY = sanitizeFinite(boundsMin?.y, 0);
  const minZ = sanitizeFinite(boundsMin?.z, -0.5);
  const maxX = sanitizeFinite(boundsMax?.x, 0.5);
  const maxY = sanitizeFinite(boundsMax?.y, 1);
  const maxZ = sanitizeFinite(boundsMax?.z, 0.5);

  const center = {
    x: (minX + maxX) * 0.5,
    y: (minY + maxY) * 0.5,
    z: (minZ + maxZ) * 0.5,
  };
  const halfX = Math.max(0.05, Math.abs(maxX - minX) * 0.5);
  const halfY = Math.max(0.05, Math.abs(maxY - minY) * 0.5);
  const halfZ = Math.max(0.05, Math.abs(maxZ - minZ) * 0.5);
  const boundingRadius = Math.hypot(halfX, halfY, halfZ);

  const vFovRad = clamp(sanitizeFinite(fovDegrees, 55), 15, 110) * DEG_TO_RAD;
  const safeAspect = clamp(sanitizeFinite(aspect, 1.6), 0.35, 3.5);
  const hFovRad = 2 * Math.atan(Math.tan(vFovRad * 0.5) * safeAspect);
  const limitingHalfFov = Math.min(vFovRad, hFovRad) * 0.5;
  const rawDistance = (boundingRadius / Math.max(0.1, Math.sin(limitingHalfFov))) * sanitizeFinite(paddingFactor, 1.35);

  return {
    target: center,
    boundingRadius: Number(boundingRadius.toFixed(4)),
    distance: clamp(rawDistance, minDistance, maxDistance),
  };
}

/**
 * 标量网格/角度吸附函数（用于按住 Ctrl 时的精确移动/旋转/缩放）。
 */
export function snapScalarValue(value, step) {
  const v = sanitizeFinite(value, 0);
  const s = Math.abs(sanitizeFinite(step, 0));
  if (s <= 1e-6) return v;
  return Math.round(v / s) * s;
}

/**
 * 统一 Gizmo 吸附变换计算（支持 Q/W/E/R 模式与 Ctrl 网格/角度/缩放步进吸附）。
 */
export function snapTransformValues({
  mode = GIZMO_MODES.TRANSLATE,
  values = [0, 0, 0],
  snapEnabled = false,
  gridStepMeters = 0.25,
  angleStepDegrees = 15,
  scaleStep = 0.1,
} = {}) {
  const vec = [
    sanitizeFinite(values?.[0], 0),
    sanitizeFinite(values?.[1], 0),
    sanitizeFinite(values?.[2], 0),
  ];
  if (!snapEnabled) return vec;

  if (mode === GIZMO_MODES.TRANSLATE) {
    return vec.map((v) => Number(snapScalarValue(v, gridStepMeters).toFixed(4)));
  }
  if (mode === GIZMO_MODES.ROTATE) {
    return vec.map((v) => Number(snapScalarValue(v, angleStepDegrees).toFixed(4)));
  }
  if (mode === GIZMO_MODES.SCALE) {
    return vec.map((v) => {
      const snapped = snapScalarValue(v, scaleStep);
      return Math.abs(snapped) < 0.05 ? (v < 0 ? -0.1 : 0.1) : Number(snapped.toFixed(4));
    });
  }
  return vec;
}

/**
 * 创建 Unity 风格场景编辑器相机控制器：
 * - Alt+左键 绕焦点轨道旋转
 * - 中键平移
 * - 滚轮缩放
 * - 右键+拖拽 原地转头 + WASD/QE 飞行漫游
 * - F 键平滑聚焦至选中包围盒
 */
export function createEditorCameraController(initial = {}) {
  const state = {
    target: {
      x: sanitizeFinite(initial.target?.x, 0),
      y: sanitizeFinite(initial.target?.y, 1.0),
      z: sanitizeFinite(initial.target?.z, 0),
    },
    desiredTarget: {
      x: sanitizeFinite(initial.target?.x, 0),
      y: sanitizeFinite(initial.target?.y, 1.0),
      z: sanitizeFinite(initial.target?.z, 0),
    },
    yawRadians: sanitizeFinite(initial.yawRadians, -0.58),
    pitchRadians: clamp(sanitizeFinite(initial.pitchRadians, -0.44), MIN_PITCH_RAD, MAX_PITCH_RAD),
    distance: clamp(sanitizeFinite(initial.distance, 11.5), 0.6, 200),
    desiredDistance: clamp(sanitizeFinite(initial.distance, 11.5), 0.6, 200),
    fovDegrees: clamp(sanitizeFinite(initial.fovDegrees, 55), 15, 110),
    focusDampingLambda: Math.max(1, sanitizeFinite(initial.focusDampingLambda, 14)),
    flySpeedMetersPerSec: Math.max(1, sanitizeFinite(initial.flySpeedMetersPerSec, 7.5)),
  };

  function getCameraPose() {
    const basis = computeCameraBasisFromYawPitch(state.yawRadians, state.pitchRadians);
    // 相机位于 target 沿 -forward 退后 distance 处
    const position = {
      x: state.target.x - basis.forward.x * state.distance,
      y: state.target.y - basis.forward.y * state.distance,
      z: state.target.z - basis.forward.z * state.distance,
    };
    return {
      position,
      target: { ...state.target },
      forward: basis.forward,
      right: basis.right,
      up: basis.up,
      yawRadians: basis.yawRadians,
      pitchRadians: basis.pitchRadians,
      distance: state.distance,
      fovDegrees: state.fovDegrees,
    };
  }

  function focusOnBounds(boundsMin, boundsMax, { aspect = 1.6, immediate = false } = {}) {
    const res = computeFocusCameraState({
      boundsMin,
      boundsMax,
      fovDegrees: state.fovDegrees,
      aspect,
    });
    state.desiredTarget.x = res.target.x;
    state.desiredTarget.y = res.target.y;
    state.desiredTarget.z = res.target.z;
    state.desiredDistance = res.distance;
    if (immediate) {
      state.target.x = res.target.x;
      state.target.y = res.target.y;
      state.target.z = res.target.z;
      state.distance = res.distance;
    }
    return res;
  }

  function orbitByDelta(deltaXPixels, deltaYPixels, sensitivity = 0.0065) {
    state.yawRadians += sanitizeFinite(deltaXPixels, 0) * sensitivity;
    state.pitchRadians = clamp(
      state.pitchRadians - sanitizeFinite(deltaYPixels, 0) * sensitivity,
      MIN_PITCH_RAD,
      MAX_PITCH_RAD
    );
  }

  function panByDelta(deltaXPixels, deltaYPixels, sensitivity = 0.0018) {
    const basis = computeCameraBasisFromYawPitch(state.yawRadians, state.pitchRadians);
    const scale = state.distance * sensitivity;
    const dx = -sanitizeFinite(deltaXPixels, 0) * scale;
    const dy = sanitizeFinite(deltaYPixels, 0) * scale;
    const moveX = basis.right.x * dx + basis.up.x * dy;
    const moveY = basis.right.y * dx + basis.up.y * dy;
    const moveZ = basis.right.z * dx + basis.up.z * dy;

    state.target.x += moveX;
    state.target.y += moveY;
    state.target.z += moveZ;
    state.desiredTarget.x = state.target.x;
    state.desiredTarget.y = state.target.y;
    state.desiredTarget.z = state.target.z;
  }

  function zoomByWheel(wheelDeltaY) {
    const factor = Math.exp(clamp(sanitizeFinite(wheelDeltaY, 0), -400, 400) * 0.0012);
    state.desiredDistance = clamp(state.desiredDistance * factor, 0.65, 180);
    state.distance = state.desiredDistance;
  }

  /**
   * 右键 FPS 视角旋转：保持相机眼睛位置不动，同步重算焦点 target。
   */
  function lookAroundByDelta(deltaXPixels, deltaYPixels, sensitivity = 0.0045) {
    const before = getCameraPose();
    state.yawRadians += sanitizeFinite(deltaXPixels, 0) * sensitivity;
    state.pitchRadians = clamp(
      state.pitchRadians - sanitizeFinite(deltaYPixels, 0) * sensitivity,
      MIN_PITCH_RAD,
      MAX_PITCH_RAD
    );
    const basis = computeCameraBasisFromYawPitch(state.yawRadians, state.pitchRadians);
    state.target.x = before.position.x + basis.forward.x * state.distance;
    state.target.y = before.position.y + basis.forward.y * state.distance;
    state.target.z = before.position.z + basis.forward.z * state.distance;
    state.desiredTarget.x = state.target.x;
    state.desiredTarget.y = state.target.y;
    state.desiredTarget.z = state.target.z;
  }

  /**
   * 右键 + WASD/QE Unity 风格自由飞行漫游。
   */
  function flyMove({ forward = 0, right = 0, up = 0, sprint = false } = {}, deltaSeconds = 1 / 60) {
    const dt = Math.max(0, Math.min(0.1, sanitizeFinite(deltaSeconds, 1 / 60)));
    const basis = computeCameraBasisFromYawPitch(state.yawRadians, state.pitchRadians);
    const speed = state.flySpeedMetersPerSec * (sprint ? 2.4 : 1.0);
    const f = sanitizeFinite(forward, 0);
    const r = sanitizeFinite(right, 0);
    const u = sanitizeFinite(up, 0);

    const mx = (basis.forward.x * f + basis.right.x * r) * speed * dt;
    const my = (basis.forward.y * f + u) * speed * dt;
    const mz = (basis.forward.z * f + basis.right.z * r) * speed * dt;

    state.target.x += mx;
    state.target.y += my;
    state.target.z += mz;
    state.desiredTarget.x = state.target.x;
    state.desiredTarget.y = state.target.y;
    state.desiredTarget.z = state.target.z;
  }

  function step(deltaSeconds = 1 / 60) {
    const dt = Math.max(0, Math.min(0.1, sanitizeFinite(deltaSeconds, 1 / 60)));
    const alpha = 1 - Math.exp(-state.focusDampingLambda * dt);
    state.target.x += (state.desiredTarget.x - state.target.x) * alpha;
    state.target.y += (state.desiredTarget.y - state.target.y) * alpha;
    state.target.z += (state.desiredTarget.z - state.target.z) * alpha;
    state.distance += (state.desiredDistance - state.distance) * alpha;
    return getCameraPose();
  }

  function setPose({ target, yawRadians, pitchRadians, distance } = {}) {
    if (target) {
      state.target.x = state.desiredTarget.x = sanitizeFinite(target.x, state.target.x);
      state.target.y = state.desiredTarget.y = sanitizeFinite(target.y, state.target.y);
      state.target.z = state.desiredTarget.z = sanitizeFinite(target.z, state.target.z);
    }
    if (yawRadians !== undefined) state.yawRadians = sanitizeFinite(yawRadians, state.yawRadians);
    if (pitchRadians !== undefined) {
      state.pitchRadians = clamp(sanitizeFinite(pitchRadians, state.pitchRadians), MIN_PITCH_RAD, MAX_PITCH_RAD);
    }
    if (distance !== undefined) {
      state.distance = state.desiredDistance = clamp(sanitizeFinite(distance, state.distance), 0.6, 200);
    }
  }

  return {
    focusOnBounds,
    orbitByDelta,
    panByDelta,
    zoomByWheel,
    lookAroundByDelta,
    flyMove,
    step,
    setPose,
    getCameraPose,
  };
}
