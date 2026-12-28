// FtCameraStack.js — 独立多相机调度栈与 3D 视锥几何纯数学核（对标 Unity Camera Stack / Depth / ViewportRect / CullingMask，L0 foundation/render-pipeline · <=275L）。
// 零 Three.js / 零 DOM 依赖：按 depth 升序调度多相机依次流经同一套 SFC 渲染管线，天然支持主相机、小地图、武器叠层与 GameCamera 预览小窗。

import { ALL_LAYERS_MASK } from './FtLayerRegistry.js';

export const CAMERA_ROLES = Object.freeze({
  SCENE: 'scene',
  GAME: 'game',
  OVERLAY: 'overlay',
  PREVIEW: 'preview',
  MINIMAP: 'minimap',
  RTT: 'rtt',
});

export const CAMERA_CLEAR_FLAGS = Object.freeze({
  SKYBOX: 'skybox',
  SOLID_COLOR: 'solid_color',
  DEPTH_ONLY: 'depth_only',
  DONT_CLEAR: 'dont_clear',
});

function sanitizeRect(rect) {
  const x = Math.max(0, Math.min(1, Number(rect?.x ?? 0)));
  const y = Math.max(0, Math.min(1, Number(rect?.y ?? 0)));
  const width = Math.max(0.01, Math.min(1 - x, Number(rect?.width ?? 1)));
  const height = Math.max(0.01, Math.min(1 - y, Number(rect?.height ?? 1)));
  return { x, y, width, height };
}

function normalizeVec3(v, fallback) {
  const x = Number(v?.[0] ?? v?.x ?? fallback[0]);
  const y = Number(v?.[1] ?? v?.y ?? fallback[1]);
  const z = Number(v?.[2] ?? v?.z ?? fallback[2]);
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

function cross3(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function computeBasisFromRotationDeg(rotationDeg) {
  const rx = (Number(rotationDeg?.[0]) || 0) * (Math.PI / 180);
  const ry = (Number(rotationDeg?.[1]) || 0) * (Math.PI / 180);
  const rz = (Number(rotationDeg?.[2]) || 0) * (Math.PI / 180);
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // YXZ Euler (matches THREE.Euler('YXZ')): forward = R * (0,0,-1), up = R * (0,1,0)
  const forward = [-(sy * cx), sx, -(cy * cx)];
  const up = [sy * sx * cz - cy * sz, cx * cz, cy * sx * cz + sy * sz];
  return { forward, up };
}

/**
 * 纯数学计算任意透视或正交相机的 8 个世界空间视锥角点（供 SceneView 绘制 3D GameCamera 视锥线框）。
 * 返回顺序：[nearTL, nearTR, nearBR, nearBL, farTL, farTR, farBR, farBL]（每项为 [x,y,z]）。
 */
export function computeCameraFrustumCornersWorld({
  position = [0, 0, 0],
  forward = null,
  up = null,
  rotationDeg = null,
  isOrthographic = false,
  projection = null,
  fovDegrees = null,
  fovDeg = null,
  orthoHalfHeight = 12,
  aspect = 16 / 9,
  near = 0.5,
  far = 28,
} = {}) {
  const pos = [Number(position?.[0] ?? position?.x) || 0, Number(position?.[1] ?? position?.y) || 0, Number(position?.[2] ?? position?.z) || 0];
  const eulerBasis = (!forward && rotationDeg) ? computeBasisFromRotationDeg(rotationDeg) : null;
  const fwd = normalizeVec3(forward || eulerBasis?.forward || [0, 0, -1], [0, 0, -1]);
  const upRef = normalizeVec3(up || eulerBasis?.up || [0, 1, 0], [0, 1, 0]);
  const rightRaw = cross3(fwd, upRef);
  const right = Math.hypot(rightRaw[0], rightRaw[1], rightRaw[2]) > 1e-4 ? normalizeVec3(rightRaw, [1, 0, 0]) : [1, 0, 0];
  const trueUp = normalizeVec3(cross3(right, fwd), [0, 1, 0]);

  const orthoMode = Boolean(isOrthographic || projection === 'orthographic');
  const resolvedFov = Number(fovDegrees ?? fovDeg) || 56;
  const safeAspect = Math.max(0.2, Number(aspect) || 16 / 9);
  const safeNear = Math.max(0.05, Number(near) || 0.5);
  const safeFar = Math.max(safeNear + 0.5, Number(far) || 28);
  const tanHalf = Math.tan((Math.max(10, Math.min(130, resolvedFov)) * Math.PI) / 360);

  const nearHalfH = orthoMode ? Math.max(0.5, Number(orthoHalfHeight) || 12) : safeNear * tanHalf;
  const farHalfH = orthoMode ? nearHalfH : safeFar * tanHalf;
  const nearHalfW = nearHalfH * safeAspect;
  const farHalfW = farHalfH * safeAspect;

  const makePlane = (dist, hw, hh) => {
    const cx = pos[0] + fwd[0] * dist;
    const cy = pos[1] + fwd[1] * dist;
    const cz = pos[2] + fwd[2] * dist;
    const corner = (sx, sy) => [
      cx + right[0] * (sx * hw) + trueUp[0] * (sy * hh),
      cy + right[1] * (sx * hw) + trueUp[1] * (sy * hh),
      cz + right[2] * (sx * hw) + trueUp[2] * (sy * hh),
    ];
    return [corner(-1, 1), corner(1, 1), corner(1, -1), corner(-1, -1)];
  };

  return [...makePlane(safeNear, nearHalfW, nearHalfH), ...makePlane(safeFar, farHalfW, farHalfH)];
}

/** 创建多相机栈调度器（按 depth 排序执行，支持动态开关、cullingMask、viewportRect 与变更订阅）。 */
export function createFtCameraStack() {
  const camerasById = new Map();
  const listeners = new Set();
  let insertSeq = 0;

  function emitChange(reason, cameraId = null) {
    const list = listCameras();
    for (const fn of listeners) fn({ reason, cameraId, cameras: list });
  }

  function registerCamera({
    id,
    name = null,
    label = null,
    role = CAMERA_ROLES.GAME,
    depth = 0,
    enabled = true,
    cullingMask = ALL_LAYERS_MASK,
    clearFlags = CAMERA_CLEAR_FLAGS.SKYBOX,
    viewportRect = { x: 0, y: 0, width: 1, height: 1 },
    position = [0, 0, 0],
    rotationDeg = [0, 0, 0],
    isOrthographic = false,
    projection = null,
    fovDegrees = null,
    fovDeg = null,
    aspect = 16 / 9,
    orthoHalfHeight = 16,
    near = 0.1,
    far = 4000,
    showFrustum = null,
    targetId = 'swapchain',
    poseProvider = null,
  } = {}) {
    const camId = String(id || '').trim();
    if (!camId) throw new Error('FtCameraStack.registerCamera: non-empty id required');
    const resolvedFov = Number(fovDegrees ?? fovDeg) || 56;
    const ortho = Boolean(isOrthographic || projection === 'orthographic');
    const resolvedNear = Number.isFinite(Number(near)) && Number(near) >= 0.01 ? Number(near) : 0.1;
    const resolvedFar = Number.isFinite(Number(far)) && Number(far) > resolvedNear + 0.01 ? Number(far) : Math.max(4000, resolvedNear + 10);
    const resolvedOrthoH = Number.isFinite(Number(orthoHalfHeight)) && Number(orthoHalfHeight) >= 0.1 ? Number(orthoHalfHeight) : 16;
    const record = {
      id: camId,
      name: String(name || label || camId),
      label: String(label || name || camId),
      role: String(role || CAMERA_ROLES.GAME),
      depth: Number.isFinite(Number(depth)) ? Number(depth) : 0,
      enabled: Boolean(enabled),
      cullingMask: (cullingMask >>> 0),
      clearFlags: String(clearFlags || CAMERA_CLEAR_FLAGS.SKYBOX),
      viewportRect: sanitizeRect(viewportRect),
      position: [Number(position?.[0]) || 0, Number(position?.[1]) || 0, Number(position?.[2]) || 0],
      rotationDeg: [Number(rotationDeg?.[0]) || 0, Number(rotationDeg?.[1]) || 0, Number(rotationDeg?.[2]) || 0],
      isOrthographic: ortho,
      projection: ortho ? 'orthographic' : 'perspective',
      fovDegrees: resolvedFov,
      fovDeg: resolvedFov,
      aspect: Math.max(0.2, Number(aspect) || 16 / 9),
      orthoHalfHeight: resolvedOrthoH,
      near: resolvedNear,
      far: resolvedFar,
      showFrustum: showFrustum != null ? Boolean(showFrustum) : (String(role || CAMERA_ROLES.GAME) === CAMERA_ROLES.GAME),
      targetId: String(targetId || 'swapchain'),
      poseProvider: typeof poseProvider === 'function' ? poseProvider : null,
      sequence: insertSeq++,
    };
    camerasById.set(camId, record);
    emitChange('register', camId);
    return record;
  }

  function unregisterCamera(id) {
    const removed = camerasById.delete(String(id || ''));
    if (removed) emitChange('unregister', String(id));
    return removed;
  }

  function updateCamera(id, patch = {}) {
    const rec = camerasById.get(String(id || ''));
    if (!rec || !patch || typeof patch !== 'object') return null;
    if (patch.name !== undefined) { rec.name = String(patch.name); rec.label = rec.name; }
    if (patch.label !== undefined) rec.label = String(patch.label);
    if (patch.role !== undefined) rec.role = String(patch.role);
    if (patch.depth !== undefined && Number.isFinite(Number(patch.depth))) rec.depth = Number(patch.depth);
    if (patch.enabled !== undefined) rec.enabled = Boolean(patch.enabled);
    if (patch.cullingMask !== undefined) rec.cullingMask = (patch.cullingMask >>> 0);
    if (patch.clearFlags !== undefined) rec.clearFlags = String(patch.clearFlags);
    if (patch.viewportRect !== undefined) rec.viewportRect = sanitizeRect(patch.viewportRect);
    if (patch.position !== undefined) rec.position = [Number(patch.position?.[0]) || 0, Number(patch.position?.[1]) || 0, Number(patch.position?.[2]) || 0];
    if (patch.rotationDeg !== undefined) rec.rotationDeg = [Number(patch.rotationDeg?.[0]) || 0, Number(patch.rotationDeg?.[1]) || 0, Number(patch.rotationDeg?.[2]) || 0];
    if (patch.isOrthographic !== undefined || patch.projection !== undefined) {
      rec.isOrthographic = patch.isOrthographic !== undefined ? Boolean(patch.isOrthographic) : (patch.projection === 'orthographic');
      rec.projection = rec.isOrthographic ? 'orthographic' : 'perspective';
    }
    if (patch.fovDegrees !== undefined || patch.fovDeg !== undefined) {
      const f = Number(patch.fovDegrees ?? patch.fovDeg);
      if (Number.isFinite(f) && f > 5) { rec.fovDegrees = f; rec.fovDeg = f; }
    }
    if (patch.aspect !== undefined && Number.isFinite(Number(patch.aspect))) rec.aspect = Math.max(0.2, Number(patch.aspect));
    if (patch.orthoHalfHeight !== undefined) {
      const oh = Number(patch.orthoHalfHeight);
      if (Number.isFinite(oh) && oh >= 0.1) rec.orthoHalfHeight = oh;
    }
    if (patch.near !== undefined) {
      const n = Number(patch.near);
      if (Number.isFinite(n) && n >= 0.01) {
        rec.near = n;
        if (rec.far <= rec.near + 0.01) rec.far = rec.near + 1.0;
      }
    }
    if (patch.far !== undefined) {
      const f = Number(patch.far);
      if (Number.isFinite(f) && f > rec.near + 0.01) rec.far = f;
    }
    if (patch.showFrustum !== undefined) rec.showFrustum = Boolean(patch.showFrustum);
    if (patch.targetId !== undefined) rec.targetId = String(patch.targetId);
    if (patch.poseProvider !== undefined) rec.poseProvider = typeof patch.poseProvider === 'function' ? patch.poseProvider : null;
    emitChange('update', rec.id);
    return rec;
  }

  function listCameras({ onlyEnabled = false, role = null, roles = null, excludeRoles = null } = {}) {
    const roleSet = Array.isArray(roles) ? new Set(roles) : (role ? new Set([role]) : null);
    const exSet = Array.isArray(excludeRoles) ? new Set(excludeRoles) : null;
    return [...camerasById.values()]
      .filter((cam) => (!onlyEnabled || cam.enabled) && (!roleSet || roleSet.has(cam.role)) && (!exSet || !exSet.has(cam.role)))
      .sort((a, b) => (a.depth - b.depth) || (a.sequence - b.sequence));
  }

  function executeCameraStack(renderCameraFn, { role = null, roles = null, excludeRoles = null, frameContext = null } = {}) {
    if (typeof renderCameraFn !== 'function') return [];
    const active = listCameras({ onlyEnabled: true, role, roles, excludeRoles });
    const results = [];
    for (let i = 0; i < active.length; i += 1) {
      const camera = active[i];
      const pose = camera.poseProvider ? camera.poseProvider(frameContext) : null;
      const result = renderCameraFn({
        camera,
        pose,
        orderIndex: i,
        isBaseCamera: i === 0 || camera.clearFlags === CAMERA_CLEAR_FLAGS.SKYBOX || camera.clearFlags === CAMERA_CLEAR_FLAGS.SOLID_COLOR,
        isOverlay: camera.clearFlags === CAMERA_CLEAR_FLAGS.DEPTH_ONLY || camera.clearFlags === CAMERA_CLEAR_FLAGS.DONT_CLEAR,
        frameContext,
      });
      results.push({ cameraId: camera.id, depth: camera.depth, cullingMask: camera.cullingMask, result });
    }
    return results;
  }

  return {
    registerCamera,
    unregisterCamera,
    updateCamera,
    setCameraEnabled: (id, flag) => updateCamera(id, { enabled: Boolean(flag) }),
    getCamera: (id) => camerasById.get(String(id || '')) || null,
    listCameras,
    executeCameraStack,
    onChange(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clear() { camerasById.clear(); emitChange('clear'); },
  };
}
