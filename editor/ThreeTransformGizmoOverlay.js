// ThreeTransformGizmoOverlay.js — FTEditor 2.0 视口 3D 变换 Gizmo（Q/W/E/R 选/移/旋/缩 + World/Local + Ctrl 吸附 + 接入 Ctrl+Z/Y，FTEngine v0.6.8.0 · <= 340L）。
// 严格位于 FTEngine/editor/ 内，正式发包 0 B 物理剥离；零重复数学实现，100% 复用 GizmoAxisPicker.js 纯核，4 轮挂卸 +0/+0/+0。

import { GIZMO_MODES, GIZMO_SPACES } from './EditorCameraMath.js';
import { createEditorGizmoGeometryFactory } from './FtEditorGizmoGeometryFactory.js';
import {
  GIZMO_HANDLES,
  computeGizmoScreenScale,
  computeGizmoAxesWorld,
  computePickRayFromPointerPx,
  pickGizmoHandle,
  projectRayOntoGizmoAxis,
  projectRayOntoGizmoPlane,
  computeSignedAngleDegreesOnPlane,
  applyGizmoAxisDragDelta,
} from './GizmoAxisPicker.js';

export { GIZMO_MODES, GIZMO_SPACES, GIZMO_HANDLES };

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const AXIS_COLORS = Object.freeze({ x: 0xef4444, y: 0x22c55e, z: 0x3b82f6, uniform: 0xf8fafc, hover: 0xfde047 });

function readTargetTransform(target) {
  return {
    position: [Number(target?.position?.x) || 0, Number(target?.position?.y) || 0, Number(target?.position?.z) || 0],
    rotationDeg: [
      (Number(target?.rotation?.x) || 0) * RAD_TO_DEG,
      (Number(target?.rotation?.y) || 0) * RAD_TO_DEG,
      (Number(target?.rotation?.z) || 0) * RAD_TO_DEG,
    ],
    scale: [Number(target?.scale?.x) || 1, Number(target?.scale?.y) || 1, Number(target?.scale?.z) || 1],
  };
}

export function applyTargetTransformSnapshot(target, snap) {
  if (!target || !snap) return false;
  if (target.position && Array.isArray(snap.position)) {
    if (typeof target.position.set === 'function') target.position.set(snap.position[0], snap.position[1], snap.position[2]);
    else { target.position.x = snap.position[0]; target.position.y = snap.position[1]; target.position.z = snap.position[2]; }
  }
  if (target.rotation && Array.isArray(snap.rotationDeg)) {
    target.rotation.x = (Number(snap.rotationDeg[0]) || 0) * DEG_TO_RAD;
    target.rotation.y = (Number(snap.rotationDeg[1]) || 0) * DEG_TO_RAD;
    target.rotation.z = (Number(snap.rotationDeg[2]) || 0) * DEG_TO_RAD;
  }
  if (target.scale && Array.isArray(snap.scale)) {
    if (typeof target.scale.set === 'function') target.scale.set(snap.scale[0], snap.scale[1], snap.scale[2]);
    else { target.scale.x = snap.scale[0]; target.scale.y = snap.scale[1]; target.scale.z = snap.scale[2]; }
  }
  if (typeof target.syncProxyToInstanceMatrix === 'function') target.syncProxyToInstanceMatrix();
  else if (typeof target.updateMatrixWorld === 'function') target.updateMatrixWorld(true);
  return true;
}

function extractCameraPose(camera) {
  if (!camera) return null;
  if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld();
  const e = camera.matrixWorld?.elements;
  const pos = camera.position || { x: 0, y: 4, z: 10 };
  if (e && e.length >= 16) {
    return {
      position: { x: pos.x, y: pos.y, z: pos.z },
      right: { x: e[0], y: e[1], z: e[2] },
      up: { x: e[4], y: e[5], z: e[6] },
      forward: { x: -e[8], y: -e[9], z: -e[10] },
      fovDegrees: Number(camera.fov) || 54,
    };
  }
  return { position: { x: pos.x, y: pos.y, z: pos.z }, right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, forward: { x: 0, y: 0, z: -1 }, fovDegrees: Number(camera.fov) || 54 };
}

function tagHelper(node) {
  if (!node) return node;
  node.userData = { ...(node.userData || {}), ftEditorHelper: true, ftNonPickable: true, ftSkipPbrConvert: true };
  node.renderOrder = 10000;
  return node;
}

/**
 * 创建视口 3D Transform Gizmo（支持 Translate/Rotate/Scale、World/Local、悬停高亮、1:1 拖拽与单步原子 Undo 提交）。
 */
export function createThreeTransformGizmoOverlay({
  backendAdapter = null,
  THREE = null,
  scene = null,
  camera = null,
  canvas = null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  initialMode = GIZMO_MODES.TRANSLATE,
  initialSpace = GIZMO_SPACES.WORLD,
  isActive = () => true,
  onModeChange = null,
  onSpaceChange = null,
  onDragLive = null,
  onDragCommit = null,
} = {}) {
  const gizmoFactory = createEditorGizmoGeometryFactory({ backendAdapter, THREE });
  let mode = Object.values(GIZMO_MODES).includes(initialMode) ? initialMode : GIZMO_MODES.TRANSLATE;
  let space = initialSpace === GIZMO_SPACES.LOCAL ? GIZMO_SPACES.LOCAL : GIZMO_SPACES.WORLD;
  let target = null;
  let hoveredHandle = GIZMO_HANDLES.NONE;
  let dragState = null;
  let attached = false;
  let disposed = false;

  let rootGroup = null;
  let translateGroup = null;
  let rotateGroup = null;
  let scaleGroup = null;
  const handleMaterials = new Map();
  const ownedGeometries = [];
  const ownedMaterials = [];

  function makeMat(hex, opacity = 0.94) {
    const m = gizmoFactory.createBasicMaterial({ color: hex, depthTest: false, depthWrite: false, transparent: true, opacity, fog: false, doubleSide: true });
    m.userData = { ftEditorHelper: true, ftSkipPbrConvert: true, baseHex: hex };
    ownedMaterials.push(m);
    return m;
  }

  function regMat(handleKey, mat) {
    if (!handleMaterials.has(handleKey)) handleMaterials.set(handleKey, []);
    handleMaterials.get(handleKey).push(mat);
  }

  function buildVisuals() {
    if (!gizmoFactory.canBuildTransformGizmo() || !scene || rootGroup) return;
    rootGroup = tagHelper(gizmoFactory.createGroup('__FtEditorTransformGizmo__'));
    rootGroup.visible = false;

    const addShaft = (parent, axis, mat, endGeo, endDist) => {
      const shaftGeo = gizmoFactory.createPrimitiveGeometry('cylinder', [0.028, 0.028, 0.88, 10]);
      ownedGeometries.push(shaftGeo);
      const shaft = tagHelper(gizmoFactory.createMesh(shaftGeo, mat));
      const tip = tagHelper(gizmoFactory.createMesh(endGeo, mat));
      if (axis === 'x') { shaft.rotation.z = -Math.PI / 2; shaft.position.x = 0.44; tip.rotation.z = -Math.PI / 2; tip.position.x = endDist; }
      else if (axis === 'y') { shaft.position.y = 0.44; tip.position.y = endDist; }
      else { shaft.rotation.x = Math.PI / 2; shaft.position.z = 0.44; tip.rotation.x = Math.PI / 2; tip.position.z = endDist; }
      parent.add(shaft); parent.add(tip);
    };

    // 1) Translate (W)：三轴箭头 + 3 块双轴平面片
    translateGroup = tagHelper(gizmoFactory.createGroup());
    const coneGeo = gizmoFactory.createPrimitiveGeometry('cone', [0.085, 0.24, 12]);
    ownedGeometries.push(coneGeo);
    for (const ax of ['x', 'y', 'z']) {
      const mat = makeMat(AXIS_COLORS[ax]);
      regMat(ax, mat);
      addShaft(translateGroup, ax, mat, coneGeo, 1.0);
    }
    const planeGeo = gizmoFactory.createPrimitiveGeometry('plane', [0.28, 0.28]);
    ownedGeometries.push(planeGeo);
    const planes = [
      { k: 'xy', hex: 0x60a5fa, pos: [0.34, 0.34, 0], rot: [0, 0, 0] },
      { k: 'xz', hex: 0x4ade80, pos: [0.34, 0, 0.34], rot: [-Math.PI / 2, 0, 0] },
      { k: 'yz', hex: 0xf87171, pos: [0, 0.34, 0.34], rot: [0, Math.PI / 2, 0] },
    ];
    for (const p of planes) {
      const pm = makeMat(p.hex, 0.32); regMat(p.k, pm);
      const quad = tagHelper(gizmoFactory.createMesh(planeGeo, pm));
      quad.position.set(p.pos[0], p.pos[1], p.pos[2]); quad.rotation.set(p.rot[0], p.rot[1], p.rot[2]);
      translateGroup.add(quad);
    }
    rootGroup.add(translateGroup);

    // 2) Rotate (E)：三轴 36 段圆环
    rotateGroup = tagHelper(gizmoFactory.createGroup());
    const torusGeo = gizmoFactory.createPrimitiveGeometry('torus', [0.95, 0.026, 8, 36]);
    if (torusGeo) {
      ownedGeometries.push(torusGeo);
      const rings = [
        { k: 'x', hex: AXIS_COLORS.x, rot: [0, Math.PI / 2, 0] },
        { k: 'y', hex: AXIS_COLORS.y, rot: [Math.PI / 2, 0, 0] },
        { k: 'z', hex: AXIS_COLORS.z, rot: [0, 0, 0] },
      ];
      for (const r of rings) {
        const rm = makeMat(r.hex); regMat(r.k, rm);
        const mesh = tagHelper(gizmoFactory.createMesh(torusGeo, rm));
        mesh.rotation.set(r.rot[0], r.rot[1], r.rot[2]);
        rotateGroup.add(mesh);
      }
    }
    rootGroup.add(rotateGroup);

    // 3) Scale (R)：三轴末端方块 + 中心等比白块
    scaleGroup = tagHelper(gizmoFactory.createGroup());
    const boxGeo = gizmoFactory.createPrimitiveGeometry('box', [0.14, 0.14, 0.14]);
    ownedGeometries.push(boxGeo);
    for (const ax of ['x', 'y', 'z']) {
      const mat = makeMat(AXIS_COLORS[ax]); regMat(ax, mat);
      addShaft(scaleGroup, ax, mat, boxGeo, 0.96);
    }
    const uniMat = makeMat(AXIS_COLORS.uniform, 0.9); regMat('uniform', uniMat);
    scaleGroup.add(tagHelper(gizmoFactory.createMesh(boxGeo, uniMat)));
    rootGroup.add(scaleGroup);

    scene.add(rootGroup);
  }

  function applyHighlightColors() {
    const activeH = dragState?.handle || hoveredHandle;
    for (const [k, mats] of handleMaterials.entries()) {
      for (let i = 0; i < mats.length; i += 1) {
        const m = mats[i];
        const hex = k === activeH ? AXIS_COLORS.hover : (m.userData?.baseHex ?? AXIS_COLORS.uniform);
        m.color?.setHex?.(hex);
      }
    }
  }

  function update() {
    if (disposed || !rootGroup) return;
    const active = Boolean(target && target.visible !== false && mode !== GIZMO_MODES.VIEW && (typeof isActive !== 'function' || isActive()));
    rootGroup.visible = active;
    if (!active) return;
    const tr = readTargetTransform(target);
    rootGroup.position.set(tr.position[0], tr.position[1], tr.position[2]);
    if (space === GIZMO_SPACES.LOCAL) {
      rootGroup.rotation.set(tr.rotationDeg[0] * DEG_TO_RAD, tr.rotationDeg[1] * DEG_TO_RAD, tr.rotationDeg[2] * DEG_TO_RAD);
    } else {
      rootGroup.rotation.set(0, 0, 0);
    }
    const sc = camera ? computeGizmoScreenScale(camera.position, tr.position) : 1.0;
    rootGroup.scale.set(sc, sc, sc);
    translateGroup.visible = mode === GIZMO_MODES.TRANSLATE;
    rotateGroup.visible = mode === GIZMO_MODES.ROTATE;
    scaleGroup.visible = mode === GIZMO_MODES.SCALE;
    applyHighlightColors();
  }

  function getPointerLocalPx(clientX, clientY) {
    if (!canvas || typeof canvas.getBoundingClientRect !== 'function') return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return { x: clientX - rect.left, y: clientY - rect.top, width: rect.width, height: rect.height };
  }

  function resolveDragAxisAndPlane(handle, axes) {
    if (handle === GIZMO_HANDLES.XY) return { isPlane: true, normal: axes.z, axis: axes.x };
    if (handle === GIZMO_HANDLES.XZ) return { isPlane: true, normal: axes.y, axis: axes.x };
    if (handle === GIZMO_HANDLES.YZ) return { isPlane: true, normal: axes.x, axis: axes.y };
    const axis = handle === GIZMO_HANDLES.Y ? axes.y : (handle === GIZMO_HANDLES.Z ? axes.z : axes.x);
    return { isPlane: mode === GIZMO_MODES.ROTATE, normal: axis, axis };
  }

  function beginDragAtClientPoint(clientX, clientY) {
    if (disposed || !target || mode === GIZMO_MODES.VIEW) return null;
    if (typeof isActive === 'function' && !isActive()) return null;
    const p = getPointerLocalPx(clientX, clientY);
    const camPose = extractCameraPose(camera);
    if (!p || !camPose) return null;
    const startTransform = readTargetTransform(target);
    const pick = pickGizmoHandle({
      pointerPx: p, viewportWidth: p.width, viewportHeight: p.height,
      cameraPose: camPose, gizmoCenter: startTransform.position, gizmoRotationDeg: startTransform.rotationDeg,
      mode, space, hitThresholdPx: 12,
    });
    if (!pick.hit) return null;
    const axes = computeGizmoAxesWorld(startTransform.rotationDeg, space);
    const ray = computePickRayFromPointerPx(p, p.width, p.height, camPose);
    const geom = resolveDragAxisAndPlane(pick.handle, axes);
    const origin = { x: startTransform.position[0], y: startTransform.position[1], z: startTransform.position[2] };
    const startAxisProj = projectRayOntoGizmoAxis({ ray, gizmoOrigin: origin, axisDir: geom.axis, cameraForward: camPose.forward });
    const startPlaneProj = geom.isPlane ? projectRayOntoGizmoPlane({ ray, gizmoOrigin: origin, planeNormal: geom.normal }) : null;
    dragState = {
      handle: pick.handle, startTransform, latestTransform: startTransform,
      origin, axes, geom,
      startAxisT: startAxisProj?.scalarDistance ?? 0,
      startPlanePt: startPlaneProj?.hit ? startPlaneProj.worldPoint : null,
      startClientX: clientX, startClientY: clientY, moved: false,
    };
    applyHighlightColors();
    return pick;
  }

  function updateDragAtClientPoint(clientX, clientY, { snapEnabled = false } = {}) {
    if (!dragState || !target) return null;
    const p = getPointerLocalPx(clientX, clientY);
    const camPose = extractCameraPose(camera);
    if (!p || !camPose) return null;
    const ray = computePickRayFromPointerPx(p, p.width, p.height, camPose);
    let delta = 0;
    let planeOffset = null;

    if (mode === GIZMO_MODES.TRANSLATE && dragState.geom.isPlane && dragState.startPlanePt) {
      const curProj = projectRayOntoGizmoPlane({ ray, gizmoOrigin: dragState.origin, planeNormal: dragState.geom.normal });
      if (curProj?.hit && curProj.worldPoint) {
        planeOffset = { x: curProj.worldPoint.x - dragState.startPlanePt.x, y: curProj.worldPoint.y - dragState.startPlanePt.y, z: curProj.worldPoint.z - dragState.startPlanePt.z };
      }
    } else if (mode === GIZMO_MODES.ROTATE && dragState.startPlanePt) {
      const curProj = projectRayOntoGizmoPlane({ ray, gizmoOrigin: dragState.origin, planeNormal: dragState.geom.normal });
      if (curProj?.hit && curProj.worldPoint) {
        const sOff = { x: dragState.startPlanePt.x - dragState.origin.x, y: dragState.startPlanePt.y - dragState.origin.y, z: dragState.startPlanePt.z - dragState.origin.z };
        const cOff = { x: curProj.worldPoint.x - dragState.origin.x, y: curProj.worldPoint.y - dragState.origin.y, z: curProj.worldPoint.z - dragState.origin.z };
        delta = computeSignedAngleDegreesOnPlane(sOff, cOff, dragState.geom.normal);
      }
    } else if (mode === GIZMO_MODES.SCALE && dragState.handle === GIZMO_HANDLES.UNIFORM) {
      delta = ((clientX - dragState.startClientX) - (clientY - dragState.startClientY)) * 0.008;
    } else {
      const curProj = projectRayOntoGizmoAxis({ ray, gizmoOrigin: dragState.origin, axisDir: dragState.geom.axis, cameraForward: camPose.forward });
      delta = (curProj?.scalarDistance ?? dragState.startAxisT) - dragState.startAxisT;
    }

    const nextTransform = applyGizmoAxisDragDelta({
      startTransform: dragState.startTransform, mode, handle: dragState.handle,
      delta, planeOffset, space, snapEnabled, gridStepMeters: 0.5, angleStepDegrees: 15, scaleStep: 0.1,
    });
    dragState.latestTransform = nextTransform;
    dragState.moved = true;
    applyTargetTransformSnapshot(target, nextTransform);
    update();
    if (typeof onDragLive === 'function') onDragLive(target, nextTransform);
    return nextTransform;
  }

  function endDrag() {
    if (!dragState) return null;
    const finished = dragState;
    dragState = null;
    applyHighlightColors();
    if (finished.moved && typeof onDragCommit === 'function') {
      onDragCommit(target, finished.startTransform, finished.latestTransform, mode);
    }
    return finished;
  }

  function onCanvasPointerDown(ev) {
    if (disposed || !ev || ev.button !== 0 || ev.altKey) return;
    const hit = beginDragAtClientPoint(Number(ev.clientX) || 0, Number(ev.clientY) || 0);
    if (hit) { ev.preventDefault?.(); ev.stopImmediatePropagation?.(); }
  }

  function onWinPointerMove(ev) {
    if (disposed || !ev) return;
    if (dragState) {
      updateDragAtClientPoint(Number(ev.clientX) || 0, Number(ev.clientY) || 0, { snapEnabled: Boolean(ev.ctrlKey) });
      return;
    }
    if (!target || mode === GIZMO_MODES.VIEW || (typeof isActive === 'function' && !isActive())) return;
    const p = getPointerLocalPx(Number(ev.clientX) || 0, Number(ev.clientY) || 0);
    const camPose = extractCameraPose(camera);
    if (!p || !camPose) return;
    const tr = readTargetTransform(target);
    const pick = pickGizmoHandle({
      pointerPx: p, viewportWidth: p.width, viewportHeight: p.height,
      cameraPose: camPose, gizmoCenter: tr.position, gizmoRotationDeg: tr.rotationDeg, mode, space, hitThresholdPx: 12,
    });
    const nextHover = pick.hit ? pick.handle : GIZMO_HANDLES.NONE;
    if (nextHover !== hoveredHandle) { hoveredHandle = nextHover; applyHighlightColors(); }
  }

  function onWinPointerUp() { if (dragState) endDrag(); }

  function attach() {
    if (attached || disposed) return false;
    buildVisuals();
    if (canvas && typeof canvas.addEventListener === 'function') canvas.addEventListener('pointerdown', onCanvasPointerDown, true);
    if (windowObj && typeof windowObj.addEventListener === 'function') {
      windowObj.addEventListener('pointermove', onWinPointerMove);
      windowObj.addEventListener('pointerup', onWinPointerUp);
    }
    attached = true;
    update();
    return true;
  }

  function detach() {
    if (!attached) return;
    if (canvas && typeof canvas.removeEventListener === 'function') canvas.removeEventListener('pointerdown', onCanvasPointerDown, true);
    if (windowObj && typeof windowObj.removeEventListener === 'function') {
      windowObj.removeEventListener('pointermove', onWinPointerMove);
      windowObj.removeEventListener('pointerup', onWinPointerUp);
    }
    attached = false; dragState = null; hoveredHandle = GIZMO_HANDLES.NONE;
  }

  function setMode(nextMode) {
    if (!Object.values(GIZMO_MODES).includes(nextMode)) return mode;
    mode = nextMode;
    update();
    if (typeof onModeChange === 'function') onModeChange(mode);
    return mode;
  }

  function setSpace(nextSpace) {
    space = nextSpace === GIZMO_SPACES.LOCAL ? GIZMO_SPACES.LOCAL : GIZMO_SPACES.WORLD;
    update();
    if (typeof onSpaceChange === 'function') onSpaceChange(space);
    return space;
  }

  function setTarget(nextTarget) { target = nextTarget || null; dragState = null; update(); return target; }

  function dispose() {
    if (disposed) return;
    disposed = true;
    detach();
    if (rootGroup && scene && typeof scene.remove === 'function') scene.remove(rootGroup);
    for (let i = 0; i < ownedGeometries.length; i += 1) ownedGeometries[i].dispose?.();
    for (let i = 0; i < ownedMaterials.length; i += 1) ownedMaterials[i].dispose?.();
    ownedGeometries.length = 0; ownedMaterials.length = 0; handleMaterials.clear();
    rootGroup = null; translateGroup = null; rotateGroup = null; scaleGroup = null; target = null;
  }

  attach();

  return {
    get mode() { return mode; }, get space() { return space; }, get target() { return target; },
    get hoveredHandle() { return hoveredHandle; }, get rootGroup() { return rootGroup; },
    isDragging: () => Boolean(dragState),
    setMode, setSpace, toggleSpace: () => setSpace(space === GIZMO_SPACES.WORLD ? GIZMO_SPACES.LOCAL : GIZMO_SPACES.WORLD),
    setTarget, update, beginDragAtClientPoint, updateDragAtClientPoint, endDrag, attach, detach, dispose,
  };
}
