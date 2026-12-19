// createUnityEditorWorkspace.js — FTEditor 2.0 统一工作台装配器（默认极简不挡视野 + Pause 自动开面板 + 全面板缩放/折叠 + Render&Lighting 上屏，FTEngine v0.6.7.0 · <= 450L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；4 轮挂载/销毁严格 +0/+0/+0。

import { createEditorTransportBar } from './EditorTransportBar.js';
import { createPhysicsColliderWireframeOverlay } from './PhysicsColliderWireframeOverlay.js';
import { createSceneGraphOutlinerPanel } from './SceneGraphOutlinerPanel.js';
import { createObjectInspectorPanel } from './ObjectInspectorPanel.js';
import { createRenderDebugInspectorPanel } from './RenderDebugInspectorPanel.js';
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
 * 创建 FTEditor 2.0 Unity 风格工作台（默认极简不挡视野，点 Pause 自动展开 Outliner + Inspector，点 Play 自动收起）。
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
  pipeline = null,
  skyAndProbes = null,
  sunLight = null,
  hemiLight = null,
  ambientLight = null,
  renderDebugInspector = null,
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
  initialOutlinerOpen = undefined,
  initialInspectorOpen = undefined,
  initialRenderDebugOpen = false,
  autoOpenPanelsOnPause = true,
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
  const startOutlinerOpen = initialOutlinerOpen !== undefined ? Boolean(initialOutlinerOpen) : Boolean(initialPaused);
  const startInspectorOpen = initialInspectorOpen !== undefined ? Boolean(initialInspectorOpen) : Boolean(initialPaused);
  const startRenderDebugOpen = Boolean(initialRenderDebugOpen);
  let selectedObject = null;
  let mounted = false;
  let disposed = false;
  const autoOpenedOnPause = { outliner: false, inspector: false };

  const windowManager = createEditorPanelWindowManager({ windowObj });
  const commandStack = externalCommandStack || createEditorCommandStack({ maxHistory: 100, mergeWindowMs: 380 });
  const ownsBridge = !externalBridge && Boolean(dualWindowRole);
  const dualBridge = externalBridge || (dualWindowRole
    ? createDualWindowEditorBridge({
        role: dualWindowRole, channelName: dualWindowChannel,
        syncEndpoint: dualWindowSyncEndpoint, saveEndpoint: dualWindowSaveEndpoint,
      })
    : null);

  const findObjectByUuid = (uuid) => findSceneObjectByUuid(threeScene, uuid);
  const colliderWireframe = createPhysicsColliderWireframeOverlay({
    THREE, scene: threeScene, physicsWorld, extraColliders, initialEnabled: initialCollidersVisible,
  });

  const ownsRenderDebug = !renderDebugInspector;
  const renderDebugPanel = renderDebugInspector || createRenderDebugInspectorPanel({
    documentObj, pipeline, scene: threeScene, skyAndProbes, pbrAdapter, sunLight, hemiLight, ambientLight,
    visible: startRenderDebugOpen,
    onTogglePbrMode,
    onClose: () => transportBar.setPanelStates({ renderDebug: false }),
  });

  function syncSelection(obj, { fromPicker = false, fromBridge = false } = {}) {
    selectedObject = obj || null;
    if (!fromPicker) viewportPicker.setSelectedObject(selectedObject, { notify: false });
    outlinerPanel.setSelectedObject(selectedObject);
    inspectorPanel.setSelectedObject(selectedObject);
    renderDebugPanel.inspectObject?.(selectedObject);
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
      obj, field, beforeValue, afterValue: value, physicsWorld,
      onAfterApply: (target, f, v, phase) => notifyAfterPropertyMutation(target, f, v, {
        refreshInspector: phase === 'undo' || refreshInspectorOnDo,
      }),
    }));
    return true;
  }

  function executeBatchVisibilityWithUndo(label, nodes, nextVisible) {
    if (!Array.isArray(nodes) || nodes.length === 0) return false;
    commandStack.execute(createBatchVisibilityUndoCommand({
      label, nodes, nextVisible,
      onAfterApply: (records, vis) => {
        outlinerPanel.refresh(); inspectorPanel.refresh(); viewportPicker.updateHighlight();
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

  function applyPausePanelAutoToggle(isPaused) {
    if (!autoOpenPanelsOnPause) return;
    if (isPaused) {
      if (!outlinerPanel.visible) { outlinerPanel.setVisible(true); autoOpenedOnPause.outliner = true; }
      if (!inspectorPanel.visible) { inspectorPanel.setVisible(true); autoOpenedOnPause.inspector = true; }
      windowManager.syncNonOverlappingDock('inspector', 'statistics', { gapPx: 8, fallbackTopPx: inspectorTopOffsetPx });
      transportBar.setPanelStates({ outliner: outlinerPanel.visible, inspector: inspectorPanel.visible });
    } else {
      if (autoOpenedOnPause.outliner) { outlinerPanel.setVisible(false); autoOpenedOnPause.outliner = false; }
      if (autoOpenedOnPause.inspector) { inspectorPanel.setVisible(false); autoOpenedOnPause.inspector = false; }
      transportBar.setPanelStates({ outliner: outlinerPanel.visible, inspector: inspectorPanel.visible });
    }
  }

  const contextMenu = createEditorContextMenu({
    documentObj, windowObj,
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
        inspectorPanel.refresh(); renderDebugPanel.refreshPbrStatus?.();
      }
    },
  });

  const editorSceneCamera = createEditorSceneCamera({
    THREE, threeCamera, canvas, windowObj, initialControlMode: initialCameraControlMode,
    onRightClickShort: (clientX, clientY) => {
      if (!transportBar.paused) return;
      const picked = viewportPicker.pickAtClientPoint(clientX, clientY);
      contextMenu.openAt(clientX, clientY, picked?.object || selectedObject);
    },
    onControlModeChange: (mode) => transportBar.setCameraControlMode(mode),
  });

  const transportBar = createEditorTransportBar({
    documentObj, fixedStepSeconds, initialPaused, initialCollidersVisible,
    initialOutlinerOpen: startOutlinerOpen,
    initialInspectorOpen: startInspectorOpen,
    initialRenderDebugOpen: startRenderDebugOpen,
    initialCameraControlMode,
    onPauseChange: (isPaused) => {
      if (timeManager) {
        if (isPaused) timeManager.pushPause(PAUSE_REASONS.EDITOR_PAUSE);
        else timeManager.popPause(PAUSE_REASONS.EDITOR_PAUSE);
      }
      if (isPaused) editorSceneCamera.enter(threeCamera);
      else { contextMenu.close(); editorSceneCamera.exit(); }
      applyPausePanelAutoToggle(isPaused);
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
    onToggleOutliner: (next) => { autoOpenedOnPause.outliner = false; outlinerPanel.setVisible(next); if (next) windowManager.bringToFront('outliner'); },
    onToggleInspector: (next) => { autoOpenedOnPause.inspector = false; inspectorPanel.setVisible(next); if (next) windowManager.bringToFront('inspector'); },
    onToggleRenderDebug: (next) => { renderDebugPanel.setVisible(next); if (next) windowManager.bringToFront('renderDebug'); },
    onResetLayout: () => {
      windowManager.resetLayout();
      windowManager.syncNonOverlappingDock('inspector', 'statistics', { gapPx: 8, fallbackTopPx: inspectorTopOffsetPx });
    },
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
    documentObj, windowObj, threeScene, sceneGraphWorld, initialVisible: startOutlinerOpen,
    onSelectObject: (obj) => syncSelection(obj),
    onFocusObject: (obj) => handleFocusObject(obj),
    onToggleNodeVisibility: (obj, nextVis) => executePropertyEditWithUndo(obj, 'visible', nextVis, { refreshInspectorOnDo: true }),
    onToggleCategoryVisibility: (catKey, nodes, nextVis) => executeBatchVisibilityWithUndo(`分类显隐 · ${catKey}`, nodes, nextVis),
    onVisibilityChanged: (obj) => { viewportPicker.updateHighlight(); if (obj === selectedObject) inspectorPanel.refresh(); },
    onClose: () => { autoOpenedOnPause.outliner = false; transportBar.setPanelStates({ outliner: false }); },
  });

  const inspectorPanel = createObjectInspectorPanel({
    documentObj, windowObj, physicsWorld, pbrAdapter, initialVisible: startInspectorOpen, topOffsetPx: inspectorTopOffsetPx,
    onApplyPropertyEdit: (obj, field, value) => executePropertyEditWithUndo(obj, field, value),
    onPropertyChanged: (obj, field, value) => notifyAfterPropertyMutation(obj, field, value),
    onTogglePbrMode,
    onClose: () => { autoOpenedOnPause.inspector = false; transportBar.setPanelStates({ inspector: false }); },
  });

  const viewportPicker = createViewportObjectPicker({
    THREE, scene: threeScene, camera: threeCamera, canvas, physicsWorld, extraColliders,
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
            ? selectedObject : (reqUuid ? findObjectByUuid(reqUuid) : null);
          if (!obj && selectedObject && reqName && selName === reqName) obj = selectedObject;
          if (obj) { if (obj !== selectedObject) syncSelection(obj, { fromBridge: true }); handleFocusObject(obj); }
          else if (msg.payload?.targetPos) handleFocusObject({ position: msg.payload.targetPos });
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
    if (!renderDebugPanel.mounted) renderDebugPanel.mount(host);
    renderDebugPanel.setVisible(startRenderDebugOpen);
    contextMenu.mount(host);
    if (outlinerPanel.rootEl) windowManager.registerPanel('outliner', outlinerPanel.rootEl, { dragHandleEl: outlinerPanel.headerEl, bodyEl: outlinerPanel.bodyEl, minWidth: 220, minHeight: 160 });
    if (inspectorPanel.rootEl) windowManager.registerPanel('inspector', inspectorPanel.rootEl, { dragHandleEl: inspectorPanel.headerEl, bodyEl: inspectorPanel.bodyEl, minWidth: 250, minHeight: 160 });
    if (renderDebugPanel.rootEl) windowManager.registerPanel('renderDebug', renderDebugPanel.rootEl, { dragHandleEl: renderDebugPanel.headerEl, bodyEl: renderDebugPanel.bodyEl, minWidth: 260, minHeight: 180 });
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

  function setRenderDebugOpen(v) {
    const next = Boolean(v);
    renderDebugPanel.setVisible(next);
    if (next) windowManager.bringToFront('renderDebug');
    transportBar.setPanelStates({ renderDebug: next });
    return next;
  }

  function setWorkspaceVisible(nextVisible) {
    const v = Boolean(nextVisible);
    autoOpenedOnPause.outliner = false; autoOpenedOnPause.inspector = false;
    outlinerPanel.setVisible(v); inspectorPanel.setVisible(v);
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
    if (ownsRenderDebug) renderDebugPanel.dispose();
    outlinerPanel.dispose();
    inspectorPanel.dispose();
    transportBar.dispose();
    selectedObject = null;
    mounted = false;
  }

  if (autoMount && documentObj) mount(container);

  return {
    get mounted() { return mounted; }, get paused() { return transportBar.paused; },
    get selectedObject() { return selectedObject; },
    transportBar, outlinerPanel, inspectorPanel, renderDebugPanel, viewportPicker,
    colliderWireframe, editorSceneCamera, contextMenu, commandStack, dualWindowBridge: dualBridge, windowManager,
    undo: handleUndo, redo: handleRedo,
    getUndoRedoState: () => commandStack.getHistorySummary(),
    editObjectProperty: (obj, field, value) => executePropertyEditWithUndo(obj, field, value, { refreshInspectorOnDo: true }),
    setCameraControlMode: (m) => editorSceneCamera.setControlMode(m),
    toggleCameraControlMode: () => editorSceneCamera.toggleControlMode(),
    play: () => transportBar.play(), pause: () => transportBar.pause(), togglePause: () => transportBar.togglePause(),
    stepFrame: () => transportBar.stepFrame(), isPaused: () => transportBar.isPaused(),
    shouldStepSimulation: () => transportBar.shouldStepSimulation(),
    consumeSimulationDelta: (rawDt) => transportBar.consumeSimulationDelta(rawDt),
    setColliderWireframeVisible: (next) => { const s = colliderWireframe.setEnabled(next); transportBar.setCollidersVisible(s.enabled, s.colliderCount); return s; },
    toggleColliderWireframe: () => { const s = colliderWireframe.toggle(); transportBar.setCollidersVisible(s.enabled, s.colliderCount); return s; },
    selectObject: (obj) => syncSelection(obj),
    focusSelected: () => handleFocusObject(selectedObject),
    setOutlinerOpen: (v) => { autoOpenedOnPause.outliner = false; outlinerPanel.setVisible(v); transportBar.setPanelStates({ outliner: v }); return v; },
    setInspectorOpen: (v) => { autoOpenedOnPause.inspector = false; inspectorPanel.setVisible(v); transportBar.setPanelStates({ inspector: v }); return v; },
    setRenderDebugOpen,
    resetPanelLayout: () => windowManager.resetLayout(),
    setWorkspaceVisible, updateVisuals,
    refreshAll: () => { outlinerPanel.refresh(); inspectorPanel.refresh(); renderDebugPanel.refreshPbrStatus?.(); updateVisuals(); },
    mount, dispose,
  };
}
