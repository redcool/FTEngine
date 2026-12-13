// FtEditorViewportController.js — Unity 风格 3D 视口渲染与交互主调度器（FTEngine v0.2.6.0 · SPEC-ENG-KISS-001 拆解重构）。
// 正交核心子单元（均位于 editor/viewport/，正式包自动随 editor/ 严格 0 KB 物理剥离）：
//   - ViewportMathAndPicking.js：纯数学矩阵、包围盒与射线点选；
//   - ViewportMeshBatcher.js：预分配 6 通道顶点批处理与 3D 箭头/圆环 Gizmo 图元构建；
//   - ViewportStageBuilders.js：Scene / Prefab / Story 三舞台装填；
//   - ViewportWebGl2Backend.js：WebGL2 GPU 资源执行单元（init/resizeAndClear/execute/dispose）。

import {
  GIZMO_MODES,
  GIZMO_SPACES,
  createEditorCameraController,
} from './EditorCameraMath.js';
import {
  GIZMO_HANDLES,
  applyGizmoAxisDragDelta,
  computeGizmoAxesWorld,
  computeSignedAngleDegreesOnPlane,
  pickGizmoHandle,
  projectRayOntoGizmoAxis,
  projectRayOntoGizmoPlane,
} from './GizmoAxisPicker.js';
import {
  computeObjectGizmoCenter,
  computeObjectWorldBounds,
  computeViewportPickRay,
  mat4LookAt,
  mat4Mul,
  mat4Perspective,
  pickSceneObjectsAlongRay,
} from './viewport/ViewportMathAndPicking.js';
import { createViewportMeshBatcher } from './viewport/ViewportMeshBatcher.js';
import { createViewportWebGl2Backend } from './viewport/ViewportWebGl2Backend.js';
import {
  populatePrefabStageBatch,
  populateSceneStageBatch,
  populateStoryStageBatch,
} from './viewport/ViewportStageBuilders.js';

const DEG_TO_RAD = Math.PI / 180;

export { computeObjectWorldBounds };

/**
 * 创建 FTEditor 3D 视口控制器（主调度器：统筹相机、输入/Gizmo 交互与帧渲染管线）。
 */
export function createFtEditorViewportController({
  canvas,
  getActiveTab,
  getSceneObjects,
  getSelectedObject,
  getPrefabStageState,
  getStoryRenderContext,
  getEditorFlags,
  onSelectObject,
  onStoryGroundPicked,
  onBeginGizmoDrag,
  onUpdateGizmoTransform,
  onCommitGizmoDrag,
} = {}) {
  const gpuBackend = createViewportWebGl2Backend(canvas);
  const batcher = createViewportMeshBatcher();
  const projMatScratch = new Float32Array(16);
  const viewMatScratch = new Float32Array(16);
  const viewProjMatScratch = new Float32Array(16);

  const sceneCamera = createEditorCameraController({
    target: { x: 0, y: 1.0, z: 0 },
    yawRadians: -0.62,
    pitchRadians: -0.42,
    distance: 13.5,
  });
  const prefabCamera = createEditorCameraController({
    target: { x: 0, y: 0.2, z: 0 },
    yawRadians: -0.68,
    pitchRadians: -0.32,
    distance: 2.35,
  });
  const storyCamera = createEditorCameraController({
    target: { x: -1.0, y: 0.5, z: -0.5 },
    yawRadians: 0.08,
    pitchRadians: -0.62,
    distance: 22.5,
  });

  function getActiveCamera() {
    const tab = getActiveTab?.();
    if (tab === 'prefab') return prefabCamera;
    if (tab === 'story') return storyCamera;
    return sceneCamera;
  }

  const keysDown = new Set();
  let pointerMode = null;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let lastPickPixel = { x: -999, y: -999 };
  let lastPickHits = [];
  let lastPickCycleIndex = 0;
  let gizmoStartTransform = null;
  let hoveredGizmoHandle = GIZMO_HANDLES.NONE;
  let activeGizmoDrag = null;
  let simTimeSeconds = 0;

  function computePickRay(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return computeViewportPickRay(
      clientX - rect.left,
      clientY - rect.top,
      rect.width,
      rect.height,
      getActiveCamera().getCameraPose()
    );
  }

  function pickCurrentGizmoAtClient(clientX, clientY) {
    const selected = getSelectedObject?.();
    const flags = getEditorFlags?.() || {};
    if (
      getActiveTab?.() !== 'scene' ||
      !selected ||
      selected.locked ||
      !flags.gizmoMode ||
      flags.gizmoMode === GIZMO_MODES.VIEW
    ) {
      return { hit: false, handle: GIZMO_HANDLES.NONE, label: '' };
    }
    const rect = canvas.getBoundingClientRect();
    return pickGizmoHandle({
      pointerPx: { x: clientX - rect.left, y: clientY - rect.top },
      viewportWidth: Math.max(1, rect.width),
      viewportHeight: Math.max(1, rect.height),
      cameraPose: getActiveCamera().getCameraPose(),
      gizmoCenter: computeObjectGizmoCenter(selected),
      gizmoRotationDeg: selected.transform?.rotationDeg || [0, 0, 0],
      mode: flags.gizmoMode || GIZMO_MODES.TRANSLATE,
      space: flags.gizmoSpace || GIZMO_SPACES.WORLD,
      hitThresholdPx: 10,
    });
  }

  function handleLeftClickPick(clientX, clientY) {
    const tab = getActiveTab?.();
    if (tab === 'story') {
      const ctx = getStoryRenderContext?.();
      if (ctx?.pickModeActive) {
        const ray = computePickRay(clientX, clientY);
        if (Math.abs(ray.dir.y) > 1e-4) {
          const t = -ray.origin.y / ray.dir.y;
          if (t > 0 && t < 300) {
            onStoryGroundPicked?.([
              Number((ray.origin.x + ray.dir.x * t).toFixed(2)),
              0,
              Number((ray.origin.z + ray.dir.z * t).toFixed(2)),
            ]);
          }
        }
      }
      return;
    }
    if (tab !== 'scene') return;

    const hits = pickSceneObjectsAlongRay(computePickRay(clientX, clientY), getSceneObjects?.() || []);
    if (hits.length === 0) {
      onSelectObject?.(null);
      return;
    }
    const samePixel = Math.hypot(clientX - lastPickPixel.x, clientY - lastPickPixel.y) <= 4;
    const sameList =
      samePixel && hits.length === lastPickHits.length && hits.every((h, idx) => h.id === lastPickHits[idx]?.id);
    if (sameList) {
      lastPickCycleIndex = (lastPickCycleIndex + 1) % hits.length;
    } else {
      lastPickPixel = { x: clientX, y: clientY };
      lastPickHits = hits;
      lastPickCycleIndex = 0;
    }
    onSelectObject?.(hits[lastPickCycleIndex].id);
  }

  function startGizmoDrag(e, selected, flags, pick) {
    const mode = flags.gizmoMode || GIZMO_MODES.TRANSLATE;
    const space = flags.gizmoSpace || GIZMO_SPACES.WORLD;
    const gizmoOrigin = computeObjectGizmoCenter(selected);
    const pose = getActiveCamera().getCameraPose();
    const ray = computePickRay(e.clientX, e.clientY);
    const axes = computeGizmoAxesWorld(selected.transform?.rotationDeg || [0, 0, 0], space);

    pointerMode = 'gizmo';
    gizmoStartTransform = structuredClone(selected.transform);
    hoveredGizmoHandle = pick.handle;
    activeGizmoDrag = {
      handle: pick.handle,
      label: pick.label,
      mode,
      space,
      gizmoOrigin,
      axisVec: pick.axisVec,
      planeNormal: pick.planeNormal,
      startScalar: 0,
      startPlaneOffset: { x: 0, y: 0, z: 0 },
      startClientX: e.clientX,
      currentAngleDeg: 0,
      startRingAngleRad: 0,
    };

    if (mode === GIZMO_MODES.TRANSLATE || mode === GIZMO_MODES.SCALE) {
      if (pick.planeNormal && (pick.handle === GIZMO_HANDLES.XY || pick.handle === GIZMO_HANDLES.XZ || pick.handle === GIZMO_HANDLES.YZ)) {
        const pHit = projectRayOntoGizmoPlane({ ray, gizmoOrigin, planeNormal: pick.planeNormal });
        if (pHit.hit) activeGizmoDrag.startPlaneOffset = pHit.offset;
      } else if (pick.axisVec) {
        const aHit = projectRayOntoGizmoAxis({ ray, gizmoOrigin, axisDir: pick.axisVec, cameraForward: pose.forward });
        if (aHit.hit) activeGizmoDrag.startScalar = aHit.scalarDistance;
      }
    } else if (mode === GIZMO_MODES.ROTATE && pick.planeNormal) {
      const pHit = projectRayOntoGizmoPlane({ ray, gizmoOrigin, planeNormal: pick.planeNormal });
      if (pHit.hit) {
        activeGizmoDrag.startPlaneOffset = pHit.offset;
        const u = pick.handle === GIZMO_HANDLES.X ? axes.y : axes.x;
        const v = pick.handle === GIZMO_HANDLES.Z ? axes.y : axes.z;
        activeGizmoDrag.startRingAngleRad = Math.atan2(
          pHit.offset.x * v.x + pHit.offset.y * v.y + pHit.offset.z * v.z,
          pHit.offset.x * u.x + pHit.offset.y * u.y + pHit.offset.z * u.z
        );
      }
    }

    canvas.style.cursor = 'grabbing';
    onBeginGizmoDrag?.(selected.id, mode, pick.handle);
  }

  function updateGizmoDragFromEvent(e, cam) {
    const flags = getEditorFlags?.() || {};
    const snap = Boolean(e.ctrlKey || flags.snapEnabled);
    const pose = cam.getCameraPose();
    const ray = computePickRay(e.clientX, e.clientY);
    const drag = activeGizmoDrag;
    let nextTransform = null;

    if (drag.mode === GIZMO_MODES.TRANSLATE) {
      if (drag.planeNormal && (drag.handle === GIZMO_HANDLES.XY || drag.handle === GIZMO_HANDLES.XZ || drag.handle === GIZMO_HANDLES.YZ)) {
        const pHit = projectRayOntoGizmoPlane({ ray, gizmoOrigin: drag.gizmoOrigin, planeNormal: drag.planeNormal });
        if (pHit.hit) {
          nextTransform = applyGizmoAxisDragDelta({
            startTransform: gizmoStartTransform,
            mode: GIZMO_MODES.TRANSLATE,
            handle: drag.handle,
            planeOffset: {
              x: pHit.offset.x - drag.startPlaneOffset.x,
              y: pHit.offset.y - drag.startPlaneOffset.y,
              z: pHit.offset.z - drag.startPlaneOffset.z,
            },
            space: drag.space,
            snapEnabled: snap,
          });
        }
      } else if (drag.axisVec) {
        const aHit = projectRayOntoGizmoAxis({ ray, gizmoOrigin: drag.gizmoOrigin, axisDir: drag.axisVec, cameraForward: pose.forward });
        if (aHit.hit) {
          nextTransform = applyGizmoAxisDragDelta({
            startTransform: gizmoStartTransform,
            mode: GIZMO_MODES.TRANSLATE,
            handle: drag.handle,
            delta: aHit.scalarDistance - drag.startScalar,
            space: drag.space,
            snapEnabled: snap,
          });
        }
      }
    } else if (drag.mode === GIZMO_MODES.ROTATE && drag.planeNormal) {
      const pHit = projectRayOntoGizmoPlane({ ray, gizmoOrigin: drag.gizmoOrigin, planeNormal: drag.planeNormal });
      if (pHit.hit) {
        drag.currentAngleDeg = computeSignedAngleDegreesOnPlane(drag.startPlaneOffset, pHit.offset, drag.planeNormal);
        nextTransform = applyGizmoAxisDragDelta({
          startTransform: gizmoStartTransform,
          mode: GIZMO_MODES.ROTATE,
          handle: drag.handle,
          delta: drag.currentAngleDeg,
          space: drag.space,
          snapEnabled: snap,
        });
      }
    } else if (drag.mode === GIZMO_MODES.SCALE) {
      let deltaScale = (e.clientX - drag.startClientX) * 0.01;
      if (drag.axisVec) {
        const aHit = projectRayOntoGizmoAxis({ ray, gizmoOrigin: drag.gizmoOrigin, axisDir: drag.axisVec, cameraForward: pose.forward });
        if (aHit.hit) deltaScale = aHit.scalarDistance - drag.startScalar;
      }
      nextTransform = applyGizmoAxisDragDelta({
        startTransform: gizmoStartTransform,
        mode: GIZMO_MODES.SCALE,
        handle: drag.handle,
        delta: deltaScale,
        space: drag.space,
        snapEnabled: snap,
      });
    }

    if (nextTransform) onUpdateGizmoTransform?.(nextTransform);
  }

  function onPointerDown(e) {
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    const flags = getEditorFlags?.() || {};
    if (e.button === 1) { pointerMode = 'pan'; e.preventDefault(); return; }
    if (e.button === 2) { pointerMode = 'look'; e.preventDefault(); return; }
    if (e.button === 0 && e.altKey) { pointerMode = 'orbit'; e.preventDefault(); return; }
    if (e.button === 0) {
      const selected = getSelectedObject?.();
      if (getActiveTab?.() === 'scene' && selected && !selected.locked && flags.gizmoMode && flags.gizmoMode !== GIZMO_MODES.VIEW) {
        const pick = pickCurrentGizmoAtClient(e.clientX, e.clientY);
        if (pick.hit) {
          startGizmoDrag(e, selected, flags, pick);
          e.preventDefault();
          return;
        }
      }
      handleLeftClickPick(e.clientX, e.clientY);
    }
  }

  function onPointerMove(e) {
    if (!pointerMode) {
      const pick = pickCurrentGizmoAtClient(e.clientX, e.clientY);
      hoveredGizmoHandle = pick.hit ? pick.handle : GIZMO_HANDLES.NONE;
      canvas.style.cursor = pick.hit ? 'pointer' : '';
      return;
    }
    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    const cam = getActiveCamera();
    if (pointerMode === 'orbit') cam.orbitByDelta(dx, dy);
    else if (pointerMode === 'pan') cam.panByDelta(dx, dy);
    else if (pointerMode === 'look') cam.lookAroundByDelta(dx, dy);
    else if (pointerMode === 'gizmo' && gizmoStartTransform && activeGizmoDrag) updateGizmoDragFromEvent(e, cam);
  }

  function onPointerUp() {
    if (pointerMode === 'gizmo') {
      onCommitGizmoDrag?.();
      gizmoStartTransform = null;
      activeGizmoDrag = null;
      canvas.style.cursor = hoveredGizmoHandle !== GIZMO_HANDLES.NONE ? 'pointer' : '';
    }
    pointerMode = null;
  }

  const onWheel = (e) => { e.preventDefault(); getActiveCamera().zoomByWheel(e.deltaY); };
  const onContextMenu = (e) => e.preventDefault();
  const onKeyDown = (e) => keysDown.add(e.code);
  const onKeyUp = (e) => keysDown.delete(e.code);

  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  function focusSelected(immediate = false) {
    const tab = getActiveTab?.() || 'scene';
    const aspect = canvas.width / Math.max(1, canvas.height);
    if (tab === 'prefab') return prefabCamera.focusOnBounds({ x: -0.42, y: -0.22, z: -0.42 }, { x: 0.42, y: 0.62, z: 0.42 }, { aspect, immediate });
    if (tab === 'story') return storyCamera.focusOnBounds({ x: -10.5, y: 0, z: -4.5 }, { x: 8.5, y: 2.6, z: 4.5 }, { aspect, immediate });
    const sel = getSelectedObject?.();
    if (!sel) return sceneCamera.focusOnBounds({ x: -5, y: 0, z: -4.5 }, { x: 4.5, y: 3.2, z: 4.5 }, { aspect, immediate });
    const bounds = computeObjectWorldBounds(sel);
    return sceneCamera.focusOnBounds(bounds.min, bounds.max, { aspect, immediate });
  }

  function stepAndRender(deltaSeconds) {
    simTimeSeconds += deltaSeconds;
    const cam = getActiveCamera();
    if (pointerMode === 'look') {
      const forward = (keysDown.has('KeyW') ? 1 : 0) - (keysDown.has('KeyS') ? 1 : 0);
      const right = (keysDown.has('KeyD') ? 1 : 0) - (keysDown.has('KeyA') ? 1 : 0);
      const up = (keysDown.has('KeyE') ? 1 : 0) - (keysDown.has('KeyQ') ? 1 : 0);
      if (forward || right || up) {
        cam.flyMove({ forward, right, up, sprint: keysDown.has('ShiftLeft') || keysDown.has('ShiftRight') }, deltaSeconds);
      }
    }
    const pose = cam.step(deltaSeconds);
    const tab = getActiveTab?.() || 'scene';
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();

    gpuBackend.resizeAndClear(rect.width * dpr, rect.height * dpr, tab === 'prefab');
    batcher.resetFrame();

    if (tab === 'prefab') populatePrefabStageBatch(batcher, getPrefabStageState?.(), simTimeSeconds);
    else if (tab === 'story') populateStoryStageBatch(batcher, getStoryRenderContext?.());
    else {
      populateSceneStageBatch(
        batcher,
        getSceneObjects?.(),
        getSelectedObject?.(),
        getEditorFlags?.() || {},
        pose,
        activeGizmoDrag,
        hoveredGizmoHandle
      );
    }

    mat4Perspective(pose.fovDegrees * DEG_TO_RAD, canvas.width / Math.max(1, canvas.height), 0.05, 250, projMatScratch);
    mat4LookAt(pose.position, pose.target, undefined, viewMatScratch);
    mat4Mul(projMatScratch, viewMatScratch, viewProjMatScratch);
    gpuBackend.execute(viewProjMatScratch, batcher.state);
  }

  function dispose() {
    canvas.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('contextmenu', onContextMenu);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    gpuBackend.dispose();
  }

  return {
    sceneCamera,
    prefabCamera,
    storyCamera,
    focusSelected,
    stepAndRender,
    getHoveredGizmoHandle: () => hoveredGizmoHandle,
    getActiveGizmoDrag: () => activeGizmoDrag,
    dispose,
  };
}
