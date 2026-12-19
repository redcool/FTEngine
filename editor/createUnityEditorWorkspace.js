// createUnityEditorWorkspace.js — Unity 风格 FTEditor 完整闭环工作台装配器（FTEngine v0.6.0.0 · 决策 #84 B1 · <= 230L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 统一编排：顶部 Play/Pause/Next Frame/Colliders 工具栏 + 左侧独立 Outliner + 右侧独立 Inspector + 暂停 3D 点选拾取与 BoxHelper + 物理碰撞体线框，100% 双向实时同步且 4 轮挂载/销毁严格 +0/+0/+0 GPU。

import { createEditorTransportBar } from './EditorTransportBar.js';
import { createPhysicsColliderWireframeOverlay } from './PhysicsColliderWireframeOverlay.js';
import { createSceneGraphOutlinerPanel } from './SceneGraphOutlinerPanel.js';
import { createObjectInspectorPanel } from './ObjectInspectorPanel.js';
import { createViewportObjectPicker } from './ViewportObjectPicker.js';
import { createEditorSceneCamera, EDITOR_CAMERA_MODES } from './EditorSceneCamera.js';
import { createEditorContextMenu } from './EditorContextMenu.js';
import { createDualWindowEditorBridge, DUAL_EDITOR_MSG_TYPES } from './DualWindowEditorBridge.js';
import { createEditorPanelWindowManager } from './EditorPanelWindowManager.js';
import { createEditorCommandStack } from './EditorCommandStack.js';
import { PAUSE_REASONS } from '../core/TimeManager.js';
import { extractObjectInspectionSnapshot, applyObjectInspectorEdit } from './ObjectInspectionModel.js';
import {
  readObjectInspectorFieldValue, createPropertyEditUndoCommand, createBatchVisibilityUndoCommand,
  isTextEditingInputTarget, matchUndoRedoShortcut, findSceneObjectByUuid, focusCameraOnTargetObject,
} from './WorkspaceUndoCommands.js';

/**
 * 创建 Unity 风格运行期/开发期 3D 编辑器工作台（支持独立调用或由 mountFtDevToolsDefault 自动挂载）。
 */
export function createUnityEditorWorkspace({
  THREE = null,
  threeScene = null,
  threeCamera = null,
  canvas = null,
  sceneGraphWorld = null,
  physicsWorld = null,
  extraColliders = null,
  pbrAdapter = null,
  timeManager = null,
  commandStack: externalCommandStack = null,
  dualWindowBridge: externalBridge = null,
  dualWindowRole = null,
  dualWindowChannel = 'ft-engine-dual-editor-v1',
  dualWindowSyncEndpoint = null,
  dualWindowSaveEndpoint = '/api/editor/save-json',
  documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  initialPaused = false,
  initialCollidersVisible = false,
  initialOutlinerOpen = true,
  initialInspectorOpen = true,
  initialCameraControlMode = EDITOR_CAMERA_MODES.UNITY,
  inspectorTopOffsetPx = 74,
  fixedStepSeconds = 1 / 60,
  autoMount = true,
  container = null,
  onPauseChange = null,
  onStepFrame = null,
  onSelectObject = null,
  onFocusObject = null,
  onTogglePbrMode = null,
} = {}) {
  let selectedObject = null;
  let mounted = false;
  let disposed = false;
  const windowManager = createEditorPanelWindowManager({ windowObj });
  const commandStack = externalCommandStack || createEditorCommandStack({ maxHistory: 100, mergeWindowMs: 380 });

  const ownsBridge = !externalBridge && Boolean(dualWindowRole);
  const dualBridge = externalBridge || (dualWindowRole
    ? createDualWindowEditorBridge({
        role: dualWindowRole,
        channelName: dualWindowChannel,
        syncEndpoint: dualWindowSyncEndpoint,
        saveEndpoint: dualWindowSaveEndpoint,
      })
    : null);

  const findObjectByUuid = (uuid) => findSceneObjectByUuid(threeScene, uuid);

  const colliderWireframe = createPhysicsColliderWireframeOverlay({
    THREE,
    scene: threeScene,
    physicsWorld,
    extraColliders,
    initialEnabled: initialCollidersVisible,
  });

  function syncSelection(obj, { fromPicker = false, fromBridge = false } = {}) {
    selectedObject = obj || null;
    if (!fromPicker) viewportPicker.setSelectedObject(selectedObject, { notify: false });
    outlinerPanel.setSelectedObject(selectedObject);
    inspectorPanel.setSelectedObject(selectedObject);
    if (selectedObject && !inspectorPanel.visible) {
      inspectorPanel.setVisible(true);
      transportBar.setPanelStates({ inspector: true });
    }
    if (!fromBridge && dualBridge && selectedObject) {
      const snap = extractObjectInspectionSnapshot(selectedObject, physicsWorld);
      dualBridge.sendSelectObject(selectedObject.uuid || selectedObject.id || '', selectedObject.name || '', snap);
    }
    if (typeof onSelectObject === 'function') onSelectObject(selectedObject);
    return selectedObject;
  }

  function handleFocusObject(obj) {
    const target = obj || selectedObject;
    if (!target) return false;
    if (typeof onFocusObject === 'function') { onFocusObject(target); return true; }
    if (editorSceneCamera.active) return editorSceneCamera.focusObject(target);
    return focusCameraOnTargetObject(THREE, threeCamera, target);
  }

  function notifyAfterPropertyMutation(obj, field, value, { refreshInspector = false, broadcastBridge = true } = {}) {
    viewportPicker.updateHighlight();
    if (field === 'name' || field === 'visible') outlinerPanel.refresh();
    if (field === 'collider.enabled' && colliderWireframe.enabled) {
      const stats = colliderWireframe.refresh();
      transportBar.setColliderCount(stats.colliderCount);
    }
    if (refreshInspector && obj === selectedObject) inspectorPanel.refresh();
    if (broadcastBridge && dualBridge && obj) dualBridge.sendPropertyEdit(obj.uuid || obj.id || '', field, value);
  }

  function executePropertyEditWithUndo(obj, field, value, { refreshInspectorOnDo = false } = {}) {
    if (!obj) return false;
    const beforeValue = readObjectInspectorFieldValue(obj, field, { physicsWorld });
    if (Object.is(beforeValue, value)) return false;
    commandStack.execute(createPropertyEditUndoCommand({
      obj,
      field,
      beforeValue,
      afterValue: value,
      physicsWorld,
      onAfterApply: (target, f, v, phase) => notifyAfterPropertyMutation(target, f, v, {
        refreshInspector: phase === 'undo' || refreshInspectorOnDo,
      }),
    }));
    return true;
  }

  function executeBatchVisibilityWithUndo(label, nodes, nextVisible) {
    if (!Array.isArray(nodes) || nodes.length === 0) return false;
    commandStack.execute(createBatchVisibilityUndoCommand({
      label,
      nodes,
      nextVisible,
      onAfterApply: (records, vis) => {
        outlinerPanel.refresh();
        inspectorPanel.refresh();
        viewportPicker.updateHighlight();
        if (dualBridge) {
          for (let i = 0; i < records.length; i += 1) {
            const n = records[i].node;
            dualBridge.sendPropertyEdit(n.uuid || n.id || '', 'visible', vis ?? records[i].prev);
          }
        }
      },
    }));
    return true;
  }

  function handleUndo() {
    const label = commandStack.undo();
    if (label) { outlinerPanel.refresh(); inspectorPanel.refresh(); viewportPicker.updateHighlight(); }
    return label;
  }

  function handleRedo() {
    const label = commandStack.redo();
    if (label) { outlinerPanel.refresh(); inspectorPanel.refresh(); viewportPicker.updateHighlight(); }
    return label;
  }

  const contextMenu = createEditorContextMenu({
    documentObj,
    windowObj,
    onAction: (actionId, targetObj) => {
      const obj = targetObj || selectedObject;
      if (actionId === 'focus' && obj) handleFocusObject(obj);
      else if (actionId === 'toggle_visible' && obj) {
        const nextVis = 'visible' in obj ? !obj.visible : !(obj.active !== false);
        executePropertyEditWithUndo(obj, 'visible', nextVis, { refreshInspectorOnDo: true });
      } else if (actionId === 'toggle_colliders') {
        const stats = colliderWireframe.toggle();
        transportBar.setCollidersVisible(stats.enabled, stats.colliderCount);
      } else if (actionId === 'toggle_pbr') {
        const nextMode = pbrAdapter?.diagnosticMode === 'standard' ? 'ft_pbr' : 'standard';
        if (typeof onTogglePbrMode === 'function') onTogglePbrMode(nextMode);
        else if (pbrAdapter?.setPbrDiagnosticMode) pbrAdapter.setPbrDiagnosticMode(nextMode);
        inspectorPanel.refresh();
      }
    },
  });

  const editorSceneCamera = createEditorSceneCamera({
    THREE,
    threeCamera,
    canvas,
    windowObj,
    initialControlMode: initialCameraControlMode,
    onRightClickShort: (clientX, clientY) => {
      if (!transportBar.paused) return;
      const picked = viewportPicker.pickAtClientPoint(clientX, clientY);
      contextMenu.openAt(clientX, clientY, picked?.object || selectedObject);
    },
    onControlModeChange: (mode) => transportBar.setCameraControlMode(mode),
  });

  const transportBar = createEditorTransportBar({
    documentObj,
    fixedStepSeconds,
    initialPaused,
    initialCollidersVisible,
    initialOutlinerOpen,
    initialInspectorOpen,
    initialCameraControlMode,
    onPauseChange: (isPaused) => {
      if (timeManager) {
        if (isPaused) timeManager.pushPause(PAUSE_REASONS.EDITOR_PAUSE);
        else timeManager.popPause(PAUSE_REASONS.EDITOR_PAUSE);
      }
      if (isPaused) editorSceneCamera.enter(threeCamera);
      else { contextMenu.close(); editorSceneCamera.exit(); }
      if (dualBridge) dualBridge.sendTransportState({ paused: isPaused, simFrameCount: transportBar.simFrameCount });
      if (typeof onPauseChange === 'function') onPauseChange(isPaused);
    },
    onStepFrame: (dt, frame) => {
      if (timeManager) timeManager.stepOneFrame(dt);
      if (colliderWireframe.enabled) colliderWireframe.refresh();
      viewportPicker.updateHighlight();
      if (dualBridge) dualBridge.sendTransportState({ paused: transportBar.paused, simFrameCount: frame, stepRequested: true });
      if (typeof onStepFrame === 'function') onStepFrame(dt, frame);
    },
    onToggleColliders: (next) => {
      const stats = colliderWireframe.setEnabled(next);
      transportBar.setColliderCount(stats.colliderCount);
    },
    onToggleOutliner: (next) => { outlinerPanel.setVisible(next); if (next) windowManager.bringToFront('outliner'); },
    onToggleInspector: (next) => { inspectorPanel.setVisible(next); if (next) windowManager.bringToFront('inspector'); },
    onCameraControlModeChange: (mode) => editorSceneCamera.setControlMode(mode),
    onUndo: () => handleUndo(),
    onRedo: () => handleRedo(),
  });
  const unsubHistory = commandStack.onChange(({ summary }) => transportBar.setUndoRedoState(summary));
  transportBar.setUndoRedoState(commandStack.getHistorySummary());

  if (initialPaused) {
    if (timeManager) timeManager.pushPause(PAUSE_REASONS.EDITOR_PAUSE);
    editorSceneCamera.enter(threeCamera);
  }

  const outlinerPanel = createSceneGraphOutlinerPanel({
    documentObj,
    windowObj,
    threeScene,
    sceneGraphWorld,
    initialVisible: initialOutlinerOpen,
    onSelectObject: (obj) => syncSelection(obj),
    onFocusObject: (obj) => handleFocusObject(obj),
    onToggleNodeVisibility: (obj, nextVis) => executePropertyEditWithUndo(obj, 'visible', nextVis, { refreshInspectorOnDo: true }),
    onToggleCategoryVisibility: (catKey, nodes, nextVis) => executeBatchVisibilityWithUndo(`分类显隐 · ${catKey}`, nodes, nextVis),
    onVisibilityChanged: (obj) => {
      viewportPicker.updateHighlight();
      if (obj === selectedObject) inspectorPanel.refresh();
    },
    onClose: () => transportBar.setPanelStates({ outliner: false }),
  });

  const inspectorPanel = createObjectInspectorPanel({
    documentObj,
    physicsWorld,
    pbrAdapter,
    initialVisible: initialInspectorOpen,
    topOffsetPx: inspectorTopOffsetPx,
    onApplyPropertyEdit: (obj, field, value) => executePropertyEditWithUndo(obj, field, value),
    onPropertyChanged: (obj, field, value) => notifyAfterPropertyMutation(obj, field, value),
    onTogglePbrMode,
    onClose: () => transportBar.setPanelStates({ inspector: false }),
  });

  const viewportPicker = createViewportObjectPicker({
    THREE,
    scene: threeScene,
    camera: threeCamera,
    canvas,
    physicsWorld,
    extraColliders,
    isPickingAllowed: () => transportBar.paused || transportBar.pickMode,
    isCollidersPickable: () => transportBar.collidersVisible,
    onSelectObject: (obj) => syncSelection(obj, { fromPicker: true }),
  });

  const unsubBridge = dualBridge
    ? dualBridge.subscribe((msg) => {
        if (!msg || disposed) return;
        if (msg.type === DUAL_EDITOR_MSG_TYPES.SELECT_OBJECT && msg.payload?.uuid) {
          const obj = findObjectByUuid(msg.payload.uuid);
          if (obj) syncSelection(obj, { fromBridge: true });
        } else if (msg.type === DUAL_EDITOR_MSG_TYPES.FOCUS_OBJECT) {
          const reqUuid = msg.payload?.uuid ? String(msg.payload.uuid) : '';
          const reqName = msg.payload?.name ? String(msg.payload.name) : '';
          const selUuid = selectedObject ? String(selectedObject.uuid || selectedObject.id || '') : '';
          const selName = selectedObject ? String(selectedObject.name || '') : '';
          let obj = (selectedObject && ((reqUuid && selUuid === reqUuid) || (!reqUuid && reqName && selName === reqName)))
            ? selectedObject
            : (reqUuid ? findObjectByUuid(reqUuid) : null);
          if (!obj && selectedObject && reqName && selName === reqName) obj = selectedObject;
          if (obj) {
            if (obj !== selectedObject) syncSelection(obj, { fromBridge: true });
            handleFocusObject(obj);
          } else if (msg.payload?.targetPos) {
            handleFocusObject({ position: msg.payload.targetPos });
          }
        } else if (msg.type === DUAL_EDITOR_MSG_TYPES.PROPERTY_EDIT && msg.payload?.uuid) {
          const obj = (selectedObject && String(selectedObject.uuid || selectedObject.id || '') === String(msg.payload.uuid))
            ? selectedObject : findObjectByUuid(msg.payload.uuid);
          if (obj) {
            applyObjectInspectorEdit(obj, msg.payload.field, msg.payload.value, { physicsWorld });
            if (obj === selectedObject) inspectorPanel.refresh();
            outlinerPanel.refresh(); viewportPicker.updateHighlight();
          }
        } else if (msg.type === DUAL_EDITOR_MSG_TYPES.TRANSPORT_STATE) {
          if (msg.payload?.stepRequested) transportBar.stepFrame();
          else if (msg.payload?.paused && !transportBar.paused) transportBar.pause();
          else if (msg.payload?.paused === false && transportBar.paused) transportBar.play();
        }
      })
    : null;

  function onWorkspaceKeyDown(ev) {
    if (disposed || !ev || isTextEditingInputTarget(ev.target)) return;
    const action = matchUndoRedoShortcut(ev);
    if (!action) return;
    ev.preventDefault?.();
    if (action === 'undo') handleUndo();
    else handleRedo();
  }

  function mount(hostContainer = null) {
    if (mounted || disposed || !documentObj) return false;
    const host = hostContainer || container || documentObj.body;
    if (!host) return false;
    transportBar.mount(host);
    outlinerPanel.mount(host);
    inspectorPanel.mount(host);
    contextMenu.mount(host);
    if (outlinerPanel.rootEl) windowManager.registerPanel('outliner', outlinerPanel.rootEl, { dragHandleEl: outlinerPanel.headerEl });
    if (inspectorPanel.rootEl) windowManager.registerPanel('inspector', inspectorPanel.rootEl, { dragHandleEl: inspectorPanel.headerEl });
    const stats = colliderWireframe.refresh();
    transportBar.setColliderCount(stats.colliderCount);
    transportBar.setUndoRedoState(commandStack.getHistorySummary());
    if (windowObj && typeof windowObj.addEventListener === 'function') windowObj.addEventListener('keydown', onWorkspaceKeyDown);
    mounted = true;
    return true;
  }

  function updateVisuals(unscaledDeltaSeconds = 1 / 60) {
    if (disposed) return;
    if (editorSceneCamera.active) editorSceneCamera.update(unscaledDeltaSeconds);
    viewportPicker.updateHighlight();
    if (colliderWireframe.enabled) colliderWireframe.refresh();
  }

  function setWorkspaceVisible(nextVisible) {
    const v = Boolean(nextVisible);
    outlinerPanel.setVisible(v);
    inspectorPanel.setVisible(v);
    transportBar.setPanelStates({ outliner: v, inspector: v });
    return v;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (windowObj && typeof windowObj.removeEventListener === 'function') windowObj.removeEventListener('keydown', onWorkspaceKeyDown);
    if (typeof unsubHistory === 'function') unsubHistory();
    if (typeof unsubBridge === 'function') unsubBridge();
    if (ownsBridge && dualBridge) dualBridge.dispose();
    if (timeManager) timeManager.popPause(PAUSE_REASONS.EDITOR_PAUSE);
    windowManager.dispose();
    editorSceneCamera.dispose();
    contextMenu.dispose();
    viewportPicker.dispose();
    colliderWireframe.dispose();
    outlinerPanel.dispose();
    inspectorPanel.dispose();
    transportBar.dispose();
    selectedObject = null;
    mounted = false;
  }

  if (autoMount && documentObj) mount(container);

  return {
    get mounted() { return mounted; },
    get paused() { return transportBar.paused; },
    get selectedObject() { return selectedObject; },
    transportBar,
    outlinerPanel,
    inspectorPanel,
    viewportPicker,
    colliderWireframe,
    editorSceneCamera,
    contextMenu,
    commandStack,
    dualWindowBridge: dualBridge,
    windowManager,
    undo: handleUndo,
    redo: handleRedo,
    getUndoRedoState: () => commandStack.getHistorySummary(),
    editObjectProperty: (obj, field, value) => executePropertyEditWithUndo(obj, field, value, { refreshInspectorOnDo: true }),
    setCameraControlMode: (m) => editorSceneCamera.setControlMode(m),
    toggleCameraControlMode: () => editorSceneCamera.toggleControlMode(),
    play: () => transportBar.play(),
    pause: () => transportBar.pause(),
    togglePause: () => transportBar.togglePause(),
    stepFrame: () => transportBar.stepFrame(),
    isPaused: () => transportBar.isPaused(),
    shouldStepSimulation: () => transportBar.shouldStepSimulation(),
    consumeSimulationDelta: (rawDt) => transportBar.consumeSimulationDelta(rawDt),
    setColliderWireframeVisible: (next) => {
      const stats = colliderWireframe.setEnabled(next);
      transportBar.setCollidersVisible(stats.enabled, stats.colliderCount);
      return stats;
    },
    toggleColliderWireframe: () => {
      const stats = colliderWireframe.toggle();
      transportBar.setCollidersVisible(stats.enabled, stats.colliderCount);
      return stats;
    },
    selectObject: (obj) => syncSelection(obj),
    focusSelected: () => handleFocusObject(selectedObject),
    setOutlinerOpen: (v) => { outlinerPanel.setVisible(v); transportBar.setPanelStates({ outliner: v }); return v; },
    setInspectorOpen: (v) => { inspectorPanel.setVisible(v); transportBar.setPanelStates({ inspector: v }); return v; },
    setWorkspaceVisible,
    updateVisuals,
    refreshAll: () => { outlinerPanel.refresh(); inspectorPanel.refresh(); updateVisuals(); },
    mount,
    dispose,
  };
}
