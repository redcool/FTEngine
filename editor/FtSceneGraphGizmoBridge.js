// FtSceneGraphGizmoBridge.js — L4 数据驱动 FtGameObject 3D 视口拾取 + 3D Gizmo (Q/W/E/R/X) → FtSceneTransactionBus 事务桥（<=320L）。
// 严格位于 FTEngine/editor/（--release 0 B 物理剥离）：支持父子节点世界↔局部矩阵无损换算、拖拽 60FPS 实时预览、松手单条原子事务入栈与 Ctrl+Z/Y 四向同步。

import { FT_TRANSACTION_OPS } from '../foundation/scene-graph/index.js';
import { isEditableElement } from '../world/camera/FlyCameraPoseMath.js';
import { GIZMO_MODES, GIZMO_SPACES, applyTargetTransformSnapshot, createThreeTransformGizmoOverlay } from './ThreeTransformGizmoOverlay.js';
import { eulerDegToQuat, quatToEulerDeg } from './FtSchemaInspectorPanel.js';
import { resolveEditorBackendAdapter } from './FtEditorBackendBridge.js';

const RAD_TO_DEG = 180 / Math.PI;
const EPS = 1e-5;

function readTfWorldMat16(tf) {
  const d = tf.denseIndex;
  return d >= 0 ? tf.soaStore.getFieldArray('worldMatrix').subarray(d * 16, d * 16 + 16) : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function readGoLocalTrs(go) {
  const tf = go.transform;
  const p = tf.localPosition, r = tf.localRotation, s = tf.localScale;
  return { position: [p[0], p[1], p[2]], rotation: [r[0], r[1], r[2], r[3]], scale: [s[0], s[1], s[2]] };
}

function writeGoLocalTrs(go, trs) {
  const tf = go.transform;
  if (Array.isArray(trs.position)) tf.setLocalPosition(trs.position[0], trs.position[1], trs.position[2]);
  if (Array.isArray(trs.rotation)) tf.setLocalRotation(trs.rotation[0], trs.rotation[1], trs.rotation[2], trs.rotation[3]);
  if (Array.isArray(trs.scale)) tf.setLocalScale(trs.scale[0], trs.scale[1], trs.scale[2]);
}

function composeMat16FromTrs(pos, quat, scale) {
  const x = quat[0], y = quat[1], z = quat[2], w = quat[3];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const sx = scale[0], sy = scale[1], sz = scale[2];
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    pos[0], pos[1], pos[2], 1,
  ];
}

function mulMat16(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c += 1) {
    const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    o[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    o[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    o[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    o[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return o;
}

function invertAffineMat16(m) {
  const a00 = m[0], a01 = m[1], a02 = m[2], a10 = m[4], a11 = m[5], a12 = m[6], a20 = m[8], a21 = m[9], a22 = m[10];
  const b01 = a22 * a11 - a12 * a21, b11 = -a22 * a10 + a12 * a20, b21 = a21 * a10 - a11 * a20;
  const det = a00 * b01 + a01 * b11 + a02 * b21;
  if (Math.abs(det) < 1e-11) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -m[12], -m[13], -m[14], 1];
  const invDet = 1 / det;
  const i00 = b01 * invDet, i01 = (-a22 * a01 + a02 * a21) * invDet, i02 = (a12 * a01 - a02 * a11) * invDet;
  const i10 = b11 * invDet, i11 = (a22 * a00 - a02 * a20) * invDet, i12 = (-a12 * a00 + a02 * a10) * invDet;
  const i20 = b21 * invDet, i21 = (-a21 * a00 + a01 * a20) * invDet, i22 = (a11 * a00 - a01 * a10) * invDet;
  const tx = m[12], ty = m[13], tz = m[14];
  return [
    i00, i01, i02, 0,
    i10, i11, i12, 0,
    i20, i21, i22, 0,
    -(i00 * tx + i10 * ty + i20 * tz), -(i01 * tx + i11 * ty + i21 * tz), -(i02 * tx + i12 * ty + i22 * tz), 1,
  ];
}

function decomposeMat16(m) {
  const position = [m[12], m[13], m[14]];
  let sx = Math.hypot(m[0], m[1], m[2]) || 1;
  const sy = Math.hypot(m[4], m[5], m[6]) || 1;
  const sz = Math.hypot(m[8], m[9], m[10]) || 1;
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
  if (det < 0) sx = -sx;
  const r11 = m[0] / sx, r21 = m[1] / sx, r31 = m[2] / sx;
  const r12 = m[4] / sy, r22 = m[5] / sy, r32 = m[6] / sy;
  const r13 = m[8] / sz, r23 = m[9] / sz, r33 = m[10] / sz;
  const ry = Math.asin(Math.max(-1, Math.min(1, r13)));
  const rx = Math.abs(r13) < 0.9999999 ? Math.atan2(-r23, r33) : Math.atan2(r32, r22);
  const rz = Math.abs(r13) < 0.9999999 ? Math.atan2(-r12, r11) : 0;
  const rotationDeg = [rx * RAD_TO_DEG, ry * RAD_TO_DEG, rz * RAD_TO_DEG];
  return { position, rotationDeg, rotation: eulerDegToQuat(rotationDeg[0], rotationDeg[1], rotationDeg[2]), scale: [sx, sy, sz] };
}

function alignQuatHemisphere(q, ref) {
  if (!Array.isArray(q) || !Array.isArray(ref)) return q;
  const d = q[0] * ref[0] + q[1] * ref[1] + q[2] * ref[2] + q[3] * ref[3];
  return d < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
}

function isolateLocalTrsByMode(rawLocal, baseLocal, dragMode) {
  if (dragMode === GIZMO_MODES.TRANSLATE) return { position: rawLocal.position, rotation: baseLocal.rotation, scale: baseLocal.scale };
  if (dragMode === GIZMO_MODES.ROTATE) return { position: baseLocal.position, rotation: alignQuatHemisphere(rawLocal.rotation, baseLocal.rotation), scale: baseLocal.scale };
  if (dragMode === GIZMO_MODES.SCALE) return { position: baseLocal.position, rotation: baseLocal.rotation, scale: rawLocal.scale };
  return { position: rawLocal.position, rotation: alignQuatHemisphere(rawLocal.rotation, baseLocal.rotation), scale: rawLocal.scale };
}

function arraysDiffer(a, b, eps = EPS) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return true;
  for (let i = 0; i < a.length; i += 1) if (Math.abs(Number(a[i]) - Number(b[i])) > eps) return true;
  return false;
}

export function createFtSceneGraphGizmoBridge({
  backendAdapter = null,
  THREE = null,
  world,
  bus,
  scene = null,
  camera = null,
  canvas = null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  getPickableMeshes = null,
  initialMode = GIZMO_MODES.TRANSLATE,
  initialSpace = GIZMO_SPACES.WORLD,
  isCameraFlying = () => false,
  onSelectObject = null,
  onModeChange = null,
  onSpaceChange = null,
  onLivePreview = null,
} = {}) {
  if (!world || !bus) throw new Error('createFtSceneGraphGizmoBridge: 需要 world 与 bus');
  let selectedId = null;
  let liveDragStartLocal = null;
  let disposed = false;

  const backend = resolveEditorBackendAdapter({ backendAdapter, THREE });
  const proxyTarget = backend.createObject3D();
  if (proxyTarget.rotation) proxyTarget.rotation.order = 'XYZ';
  const raycaster = backend.createRaycaster();
  const ndcVec = backend.math.createVec2();

  function readWorldSnapFromGo(go) {
    world.flushTransforms();
    if (!go.transform.parent) {
      const loc = readGoLocalTrs(go);
      return { position: loc.position, rotationDeg: quatToEulerDeg(loc.rotation), scale: loc.scale };
    }
    const d = decomposeMat16(readTfWorldMat16(go.transform));
    return { position: d.position, rotationDeg: d.rotationDeg, scale: d.scale };
  }

  function worldSnapToLocalTrs(go, snap, dragMode = null) {
    const pos = [Number(snap.position?.[0]) || 0, Number(snap.position?.[1]) || 0, Number(snap.position?.[2]) || 0];
    if (go.transform.parent && dragMode === GIZMO_MODES.TRANSLATE) {
      world.flushTransforms();
      const pi = invertAffineMat16(readTfWorldMat16(go.transform.parent));
      return {
        position: [pi[0] * pos[0] + pi[4] * pos[1] + pi[8] * pos[2] + pi[12], pi[1] * pos[0] + pi[5] * pos[1] + pi[9] * pos[2] + pi[13], pi[2] * pos[0] + pi[6] * pos[1] + pi[10] * pos[2] + pi[14]],
        rotation: null, scale: null,
      };
    }
    const quat = eulerDegToQuat(snap.rotationDeg?.[0], snap.rotationDeg?.[1], snap.rotationDeg?.[2]);
    const scl = [Number(snap.scale?.[0]) || 1, Number(snap.scale?.[1]) || 1, Number(snap.scale?.[2]) || 1];
    if (!go.transform.parent) return { position: pos, rotation: quat, scale: scl };
    world.flushTransforms();
    const childWorld = composeMat16FromTrs(pos, quat, scl);
    const parentInv = invertAffineMat16(readTfWorldMat16(go.transform.parent));
    const d = decomposeMat16(mulMat16(parentInv, childWorld));
    return { position: d.position, rotation: d.rotation, scale: d.scale };
  }

  function applyLiveWorldSnap(nextSnap) {
    const go = selectedId ? world.findById(selectedId) : null;
    if (!go || !nextSnap) return null;
    if (!liveDragStartLocal) liveDragStartLocal = readGoLocalTrs(go);
    const m = gizmo.mode;
    const rawLocal = worldSnapToLocalTrs(go, nextSnap, m);
    const nextLocal = isolateLocalTrsByMode(rawLocal, liveDragStartLocal, m);
    writeGoLocalTrs(go, nextLocal);
    world.flushTransforms();
    onLivePreview?.(go, nextLocal);
    return nextLocal;
  }

  function commitWorldSnapTransaction(startSnap, endSnap, dragMode = gizmo.mode) {
    const go = selectedId ? world.findById(selectedId) : null;
    if (!go || !endSnap) { liveDragStartLocal = null; return null; }
    const startLocal = liveDragStartLocal || (startSnap ? worldSnapToLocalTrs(go, startSnap) : readGoLocalTrs(go));
    liveDragStartLocal = null;
    const rawEndLocal = worldSnapToLocalTrs(go, endSnap, dragMode);
    const endLocal = isolateLocalTrsByMode(rawEndLocal, startLocal, dragMode);
    const cmds = [];
    if (arraysDiffer(startLocal.position, endLocal.position)) {
      cmds.push({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: go.id, componentType: 'Transform', field: 'position', value: endLocal.position });
    }
    if (arraysDiffer(startLocal.rotation, endLocal.rotation)) {
      cmds.push({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: go.id, componentType: 'Transform', field: 'rotation', value: endLocal.rotation });
    }
    if (arraysDiffer(startLocal.scale, endLocal.scale)) {
      cmds.push({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: go.id, componentType: 'Transform', field: 'scale', value: endLocal.scale });
    }
    writeGoLocalTrs(go, startLocal);
    world.flushTransforms();
    if (cmds.length === 0) return { ok: true, noop: true };
    const txCmd = cmds.length === 1
      ? cmds[0]
      : { op: FT_TRANSACTION_OPS.BATCH, label: `Gizmo_${dragMode}_${go.name}`, commands: cmds };
    const res = bus.execute(txCmd, { source: 'human', label: `Gizmo_${dragMode}_${go.name}` });
    syncProxyFromSelection();
    onLivePreview?.(go, endLocal);
    return res;
  }

  const gizmo = createThreeTransformGizmoOverlay({
    THREE, scene, camera, canvas, windowObj, initialMode, initialSpace,
    onModeChange, onSpaceChange,
    onDragLive: (_t, nextSnap) => applyLiveWorldSnap(nextSnap),
    onDragCommit: (_t, startSnap, endSnap, dragMode) => commitWorldSnapTransaction(startSnap, endSnap, dragMode),
  });

  function syncProxyFromSelection() {
    if (disposed || gizmo.isDragging()) return;
    const go = selectedId ? world.findById(selectedId) : null;
    if (!go) {
      selectedId = null;
      if (gizmo.target) gizmo.setTarget(null);
      return;
    }
    applyTargetTransformSnapshot(proxyTarget, readWorldSnapFromGo(go));
    if (gizmo.target !== proxyTarget) gizmo.setTarget(proxyTarget);
    else gizmo.update();
  }

  function setSelectedObject(idOrGo, { notify = false } = {}) {
    const go = typeof idOrGo === 'string' ? world.findById(idOrGo) : (idOrGo ? world.findById(idOrGo.id) : null);
    selectedId = go ? go.id : null;
    liveDragStartLocal = null;
    syncProxyFromSelection();
    if (notify) onSelectObject?.(go);
    return go;
  }

  function pickObjectAtNdc(ndcX, ndcY) {
    if (!raycaster || !camera || typeof getPickableMeshes !== 'function') return null;
    camera.updateMatrixWorld?.(true);
    if (typeof ndcVec.set === 'function') ndcVec.set(ndcX, ndcY); else { ndcVec.x = ndcX; ndcVec.y = ndcY; }
    raycaster.setFromCamera(ndcVec, camera);
    const meshes = getPickableMeshes().filter((m) => m && m.visible !== false);
    const hits = raycaster.intersectObjects(meshes, true);
    for (let i = 0; i < hits.length; i += 1) {
      let cur = hits[i].object;
      while (cur) {
        if (cur.userData?.ftEditorHelper || cur.userData?.ftNonPickable) break;
        if (Number.isInteger(cur.userData?.ftEntityId)) {
          const go = world.findByEntityId(cur.userData.ftEntityId);
          if (go) { setSelectedObject(go, { notify: true }); return go; }
        }
        cur = cur.parent;
      }
    }
    return null;
  }

  function pickObjectAtClientPoint(clientX, clientY) {
    const rect = canvas?.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((clientY - rect.top) / rect.height) * 2 - 1);
    return pickObjectAtNdc(nx, ny);
  }

  const onCanvasPointerDown = (ev) => {
    if (disposed || !ev || ev.button !== 0 || ev.altKey || ev.ctrlKey || ev.metaKey || gizmo.isDragging()) return;
    pickObjectAtClientPoint(Number(ev.clientX) || 0, Number(ev.clientY) || 0);
  };

  const onKeyDown = (ev) => {
    if (disposed || !ev || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const doc = windowObj?.document;
    if (isEditableElement(ev.target) || isEditableElement(doc?.activeElement)) return;
    if (typeof isCameraFlying === 'function' && isCameraFlying()) return;
    if (ev.code === 'KeyQ') { ev.preventDefault?.(); gizmo.setMode(GIZMO_MODES.VIEW); }
    else if (ev.code === 'KeyW') { ev.preventDefault?.(); gizmo.setMode(GIZMO_MODES.TRANSLATE); }
    else if (ev.code === 'KeyE') { ev.preventDefault?.(); gizmo.setMode(GIZMO_MODES.ROTATE); }
    else if (ev.code === 'KeyR') { ev.preventDefault?.(); gizmo.setMode(GIZMO_MODES.SCALE); }
    else if (ev.code === 'KeyX') { ev.preventDefault?.(); gizmo.toggleSpace(); }
  };

  canvas?.addEventListener?.('pointerdown', onCanvasPointerDown);
  windowObj?.addEventListener?.('keydown', onKeyDown);
  const unsubTx = bus.onTransaction(() => { syncProxyFromSelection(); });

  return {
    gizmo,
    proxyTarget,
    getSelectedId: () => selectedId,
    getSelectedWorldPosition: () => (selectedId && world.findById(selectedId) ? readWorldSnapFromGo(world.findById(selectedId)).position : null),
    isDragging: () => gizmo.isDragging(),
    setMode: (m) => gizmo.setMode(m),
    setSpace: (s) => gizmo.setSpace(s),
    toggleSpace: () => gizmo.toggleSpace(),
    setSelectedObject,
    syncProxyFromSelection,
    pickObjectAtNdc,
    pickObjectAtClientPoint,
    applyLiveWorldSnap,
    commitWorldSnapTransaction,
    update: () => { syncProxyFromSelection(); gizmo.update(); },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubTx?.();
      canvas?.removeEventListener?.('pointerdown', onCanvasPointerDown);
      windowObj?.removeEventListener?.('keydown', onKeyDown);
      gizmo.dispose();
    },
  };
}
