// createUnityEditorWorkspace.js — FTEditor 2.0 完整工作台装配器（极简默认 + Pause 自动开 + 3D 变换 Gizmo Q/W/E/R + Ctrl+D/Del + Console Log 面板，FTEngine v0.6.8.0 · <= 450L）。
// 严格位于 FTEngine/editor/ 内，正式发包 0 B 物理剥离；4 轮挂载/销毁严格 +0/+0/+0。

import { createEditorTransportBar } from './EditorTransportBar.js';
import { createPhysicsColliderWireframeOverlay } from './PhysicsColliderWireframeOverlay.js';
import { createSceneGraphOutlinerPanel } from './SceneGraphOutlinerPanel.js';
import { createObjectInspectorPanel } from './ObjectInspectorPanel.js';
import { createRenderDebugInspectorPanel } from './RenderDebugInspectorPanel.js';
import { createEditorConsolePanel } from './EditorConsolePanel.js';
import { createThreeTransformGizmoOverlay, applyTargetTransformSnapshot, GIZMO_MODES } from './ThreeTransformGizmoOverlay.js';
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
  createTransformSnapshotUndoCommand, createDuplicateObjectUndoCommand,
  isTextEditingInputTarget, matchUndoRedoShortcut, findSceneObjectByUuid, focusCameraOnTargetObject,
} from './WorkspaceUndoCommands.js';

const GIZMO_CYCLE_ORDER = [GIZMO_MODES.TRANSLATE, GIZMO_MODES.ROTATE, GIZMO_MODES.SCALE, GIZMO_MODES.VIEW];

export function createUnityEditorWorkspace({
  THREE = null, threeScene = null, threeCamera = null, canvas = null, sceneGraphWorld = null,
  physicsWorld = null, extraColliders = null, pbrAdapter = null, pipeline = null, skyAndProbes = null,
  sunLight = null, hemiLight = null, ambientLight = null, renderDebugInspector = null, consoleRouter = null,
  timeManager = null, commandStack: externalCommandStack = null, dualWindowBridge: externalBridge = null,
  dualWindowRole = null, dualWindowChannel = 'ft-engine-dual-editor-v1', dualWindowSyncEndpoint = null,
  dualWindowSaveEndpoint = '/api/editor/save-json',
  documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  initialPaused = false, initialCollidersVisible = false, initialOutlinerOpen = undefined,
  initialInspectorOpen = undefined, initialRenderDebugOpen = false, initialConsoleOpen = false,
  autoOpenPanelsOnPause = true, initialCameraControlMode = EDITOR_CAMERA_MODES.UNITY,
  inspectorTopOffsetPx = 74, fixedStepSeconds = 1 / 60, autoMount = true, container = null,
  onPauseChange = null, onStepFrame = null, onSelectObject = null, onFocusObject = null,
  onTogglePbrMode = null, onExecCommand = null,
} = {}) {
  const startOutlinerOpen = initialOutlinerOpen !== undefined ? Boolean(initialOutlinerOpen) : Boolean(initialPaused);
  const startInspectorOpen = initialInspectorOpen !== undefined ? Boolean(initialInspectorOpen) : Boolean(initialPaused);
  const startRenderDebugOpen = Boolean(initialRenderDebugOpen);
  const startConsoleOpen = Boolean(initialConsoleOpen);
  let selectedObject = null, mounted = false, disposed = false;
  const autoOpenedOnPause = { outliner: false, inspector: false };

  const windowManager = createEditorPanelWindowManager({ windowObj });
  const commandStack = externalCommandStack || createEditorCommandStack({ maxHistory: 100, mergeWindowMs: 380 });
  const ownsBridge = !externalBridge && Boolean(dualWindowRole);
  const dualBridge = externalBridge || (dualWindowRole
    ? createDualWindowEditorBridge({ role: dualWindowRole, channelName: dualWindowChannel, syncEndpoint: dualWindowSyncEndpoint, saveEndpoint: dualWindowSaveEndpoint })
    : null);

  const findObjectByUuid = (uuid) => findSceneObjectByUuid(threeScene, uuid);
  const colliderWireframe = createPhysicsColliderWireframeOverlay({ THREE, scene: threeScene, physicsWorld, extraColliders, initialEnabled: initialCollidersVisible });

  const ownsRenderDebug = !renderDebugInspector;
  const renderDebugPanel = renderDebugInspector || createRenderDebugInspectorPanel({
    documentObj, pipeline, scene: threeScene, skyAndProbes, pbrAdapter, sunLight, hemiLight, ambientLight,
    visible: startRenderDebugOpen, onTogglePbrMode,
    onClose: () => transportBar.setPanelStates({ renderDebug: false }),
  });

  const consolePanel = createEditorConsolePanel({
    documentObj, consoleRouter, onExecCommand, initialVisible: startConsoleOpen,
    onClose: () => transportBar.setPanelStates({ console: false }),
  });

  function syncSelection(obj, { fromPicker = false, fromBridge = false } = {}) {
    selectedObject = obj || null;
    if (!fromPicker) viewportPicker.setSelectedObject(selectedObject, { notify: false });
    transformGizmo.setTarget(selectedObject);
    outlinerPanel.setSelectedObject(selectedObject);
    inspectorPanel.setSelectedObject(selectedObject);
    renderDebugPanel.inspectObject?.(selectedObject);
    if (selectedObject && !inspectorPanel.visible) {
      inspectorPanel.setVisible(true);
      transportBar.setPanelStates({ inspector: true });
    }
    if (!fromBridge && dualBridge && selectedObject) {
      dualBridge.sendSelectObject(selectedObject.uuid || selectedObject.id || '', selectedObject.name || '', extractObjectInspectionSnapshot(selectedObject, physicsWorld));
    }
    onSelectObject?.(selectedObject);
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
    viewportPicker.updateHighlight(); transformGizmo.update();
    if (field === 'name' || field === 'visible') outlinerPanel.refresh();
    if (field === 'collider.enabled' && colliderWireframe.enabled) transportBar.setColliderCount(colliderWireframe.refresh().colliderCount);
    if (refreshInspector && obj === selectedObject) inspectorPanel.refresh();
    if (broadcastBridge && dualBridge && obj) dualBridge.sendPropertyEdit(obj.uuid || obj.id || '', field, value);
  }

  function executePropertyEditWithUndo(obj, field, value, { refreshInspectorOnDo = false } = {}) {
    if (!obj) return false;
    const beforeValue = readObjectInspectorFieldValue(obj, field, { physicsWorld });
    if (Object.is(beforeValue, value)) return false;
    commandStack.execute(createPropertyEditUndoCommand({
      obj, field, beforeValue, afterValue: value, physicsWorld,
      onAfterApply: (t, f, v, phase) => notifyAfterPropertyMutation(t, f, v, { refreshInspector: phase === 'undo' || refreshInspectorOnDo }),
    }));
    return true;
  }

  function executeBatchVisibilityWithUndo(label, nodes, nextVisible) {
    if (!Array.isArray(nodes) || nodes.length === 0) return false;
    commandStack.execute(createBatchVisibilityUndoCommand({
      label, nodes, nextVisible,
      onAfterApply: (records, vis) => {
        outlinerPanel.refresh(); inspectorPanel.refresh(); viewportPicker.updateHighlight(); transformGizmo.update();
        if (dualBridge) for (let i = 0; i < records.length; i += 1) dualBridge.sendPropertyEdit(records[i].node.uuid || records[i].node.id || '', 'visible', vis ?? records[i].prev);
      },
    }));
    return true;
  }

  function duplicateSelectedObject() {
    if (!selectedObject) return null;
    const cmd = createDuplicateObjectUndoCommand({
      sourceObj: selectedObject, parent: selectedObject.parent || threeScene,
      onAfterApply: (nextSel) => { outlinerPanel.refresh(); syncSelection(nextSel); },
    });
    if (!cmd) { consolePanel.pushLog('warn', 'InstancedMesh 单实例不支持直接克隆整网格，请用属性/Gizmo 调整', 'Editor'); return null; }
    commandStack.execute(cmd);
    consolePanel.pushLog('info', `已复制节点: ${cmd.clone.name}（可 Ctrl+Z 撤销）`, 'Editor');
    return cmd.clone;
  }

  function softDeleteSelectedObject() {
    if (!selectedObject) return false;
    const ok = executePropertyEditWithUndo(selectedObject, 'visible', false, { refreshInspectorOnDo: true });
    if (ok) consolePanel.pushLog('info', `已隐藏/软删除: ${selectedObject.name || 'Object'}（可 Ctrl+Z 撤销）`, 'Editor');
    return ok;
  }

  function handleUndo() {
    const label = commandStack.undo();
    if (label) { outlinerPanel.refresh(); inspectorPanel.refresh(); viewportPicker.updateHighlight(); transformGizmo.update(); }
    return label;
  }

  function handleRedo() {
    const label = commandStack.redo();
    if (label) { outlinerPanel.refresh(); inspectorPanel.refresh(); viewportPicker.updateHighlight(); transformGizmo.update(); }
    return label;
  }

  function applyPausePanelAutoToggle(isPaused) {
    if (!autoOpenPanelsOnPause) return;
    if (isPaused) {
      if (!outlinerPanel.visible) { outlinerPanel.setVisible(true); autoOpenedOnPause.outliner = true; }
      if (!inspectorPanel.visible) { inspectorPanel.setVisible(true); autoOpenedOnPause.inspector = true; }
      windowManager.syncNonOverlappingDock('inspector', 'statistics', { gapPx: 8, fallbackTopPx: inspectorTopOffsetPx });
    } else {
      if (autoOpenedOnPause.outliner) { outlinerPanel.setVisible(false); autoOpenedOnPause.outliner = false; }
      if (autoOpenedOnPause.inspector) { inspectorPanel.setVisible(false); autoOpenedOnPause.inspector = false; }
    }
    transportBar.setPanelStates({ outliner: outlinerPanel.visible, inspector: inspectorPanel.visible });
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
        const s = colliderWireframe.toggle(); transportBar.setCollidersVisible(s.enabled, s.colliderCount);
      } else if (actionId === 'toggle_pbr') {
        const nextMode = pbrAdapter?.diagnosticMode === 'standard' ? 'ft_pbr' : 'standard';
        if (typeof onTogglePbrMode === 'function') onTogglePbrMode(nextMode);
        else pbrAdapter?.setPbrDiagnosticMode?.(nextMode);
        inspectorPanel.refresh(); renderDebugPanel.refreshPbrStatus?.();
      }
    },
  });

  const editorSceneCamera = createEditorSceneCamera({
    THREE, threeCamera, canvas, windowObj, initialControlMode: initialCameraControlMode,
    onRightClickShort: (cx, cy) => {
      if (!transportBar.paused) return;
      const picked = viewportPicker.pickAtClientPoint(cx, cy);
      contextMenu.openAt(cx, cy, picked?.object || selectedObject);
    },
    onControlModeChange: (m) => transportBar.setCameraControlMode(m),
  });

  const transportBar = createEditorTransportBar({
    documentObj, fixedStepSeconds, initialPaused, initialCollidersVisible,
    initialOutlinerOpen: startOutlinerOpen, initialInspectorOpen: startInspectorOpen,
    initialRenderDebugOpen: startRenderDebugOpen, initialConsoleOpen: startConsoleOpen,
    initialCameraControlMode,
    onPauseChange: (isPaused) => {
      if (timeManager) { if (isPaused) timeManager.pushPause(PAUSE_REASONS.EDITOR_PAUSE); else timeManager.popPause(PAUSE_REASONS.EDITOR_PAUSE); }
      if (isPaused) editorSceneCamera.enter(threeCamera); else { contextMenu.close(); editorSceneCamera.exit(); }
      applyPausePanelAutoToggle(isPaused); transformGizmo.update();
      dualBridge?.sendTransportState({ paused: isPaused, simFrameCount: transportBar.simFrameCount });
      onPauseChange?.(isPaused);
    },
    onStepFrame: (dt, frame) => {
      timeManager?.stepOneFrame(dt);
      if (colliderWireframe.enabled) colliderWireframe.refresh();
      viewportPicker.updateHighlight(); transformGizmo.update();
      dualBridge?.sendTransportState({ paused: transportBar.paused, simFrameCount: frame, stepRequested: true });
      onStepFrame?.(dt, frame);
    },
    onToggleColliders: (next) => { transportBar.setColliderCount(colliderWireframe.setEnabled(next).colliderCount); },
    onToggleOutliner: (next) => { autoOpenedOnPause.outliner = false; outlinerPanel.setVisible(next); if (next) windowManager.bringToFront('outliner'); },
    onToggleInspector: (next) => { autoOpenedOnPause.inspector = false; inspectorPanel.setVisible(next); if (next) windowManager.bringToFront('inspector'); },
    onToggleRenderDebug: (next) => { renderDebugPanel.setVisible(next); if (next) windowManager.bringToFront('renderDebug'); },
    onToggleConsole: (next) => { consolePanel.setVisible(next); if (next) windowManager.bringToFront('console'); },
    onCycleGizmoMode: () => {
      const idx = GIZMO_CYCLE_ORDER.indexOf(transformGizmo.mode);
      transformGizmo.setMode(GIZMO_CYCLE_ORDER[(idx + 1) % GIZMO_CYCLE_ORDER.length]);
    },
    onResetLayout: () => { windowManager.resetLayout(); windowManager.syncNonOverlappingDock('inspector', 'statistics', { gapPx: 8, fallbackTopPx: inspectorTopOffsetPx }); },
    onCameraControlModeChange: (m) => editorSceneCamera.setControlMode(m),
    onUndo: () => handleUndo(), onRedo: () => handleRedo(),
  });
  const unsubHistory = commandStack.onChange(({ summary }) => transportBar.setUndoRedoState(summary));
  transportBar.setUndoRedoState(commandStack.getHistorySummary());

  const transformGizmo = createThreeTransformGizmoOverlay({
    THREE, scene: threeScene, camera: threeCamera, canvas, windowObj,
    isActive: () => transportBar.paused || transportBar.pickMode,
    onModeChange: (m) => transportBar.setPanelStates({ gizmoMode: m }),
    onSpaceChange: (s) => transportBar.setPanelStates({ gizmoSpace: s }),
    onDragLive: () => { viewportPicker.updateHighlight(); inspectorPanel.refresh(); },
    onDragCommit: (obj, beforeT, afterT, gMode) => {
      commandStack.execute(createTransformSnapshotUndoCommand({
        obj, beforeTransform: beforeT, afterTransform: afterT, mode: gMode,
        applySnapshot: applyTargetTransformSnapshot,
        onAfterApply: (t) => { viewportPicker.updateHighlight(); transformGizmo.update(); if (t === selectedObject) inspectorPanel.refresh(); },
      }));
    },
  });

  if (initialPaused) { timeManager?.pushPause(PAUSE_REASONS.EDITOR_PAUSE); editorSceneCamera.enter(threeCamera); }

  const outlinerPanel = createSceneGraphOutlinerPanel({
    documentObj, windowObj, threeScene, sceneGraphWorld, initialVisible: startOutlinerOpen,
    onSelectObject: (obj) => syncSelection(obj), onFocusObject: (obj) => handleFocusObject(obj),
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
    isPickingAllowed: () => (transportBar.paused || transportBar.pickMode) && !transformGizmo.isDragging(),
    isCollidersPickable: () => transportBar.collidersVisible,
    onSelectObject: (obj) => syncSelection(obj, { fromPicker: true }),
  });

  const unsubBridge = dualBridge
    ? dualBridge.subscribe((msg) => {
        if (!msg || disposed) return;
        if (msg.type === DUAL_EDITOR_MSG_TYPES.SELECT_OBJECT && msg.payload?.uuid) {
          const obj = findObjectByUuid(msg.payload.uuid); if (obj) syncSelection(obj, { fromBridge: true });
        } else if (msg.type === DUAL_EDITOR_MSG_TYPES.FOCUS_OBJECT) {
          const reqUuid = msg.payload?.uuid ? String(msg.payload.uuid) : '', reqName = msg.payload?.name ? String(msg.payload.name) : '';
          const selUuid = selectedObject ? String(selectedObject.uuid || selectedObject.id || '') : '', selName = selectedObject ? String(selectedObject.name || '') : '';
          let obj = (selectedObject && ((reqUuid && selUuid === reqUuid) || (!reqUuid && reqName && selName === reqName))) ? selectedObject : (reqUuid ? findObjectByUuid(reqUuid) : null);
          if (!obj && selectedObject && reqName && selName === reqName) obj = selectedObject;
          if (obj) { if (obj !== selectedObject) syncSelection(obj, { fromBridge: true }); handleFocusObject(obj); }
          else if (msg.payload?.targetPos) handleFocusObject({ position: msg.payload.targetPos });
        } else if (msg.type === DUAL_EDITOR_MSG_TYPES.PROPERTY_EDIT && msg.payload?.uuid) {
          const obj = (selectedObject && String(selectedObject.uuid || selectedObject.id || '') === String(msg.payload.uuid)) ? selectedObject : findObjectByUuid(msg.payload.uuid);
          if (obj) { applyObjectInspectorEdit(obj, msg.payload.field, msg.payload.value, { physicsWorld }); if (obj === selectedObject) inspectorPanel.refresh(); outlinerPanel.refresh(); viewportPicker.updateHighlight(); transformGizmo.update(); }
        } else if (msg.type === DUAL_EDITOR_MSG_TYPES.TRANSPORT_STATE) {
          if (msg.payload?.stepRequested) transportBar.stepFrame();
          else if (msg.payload?.paused && !transportBar.paused) transportBar.pause();
          else if (msg.payload?.paused === false && transportBar.paused) transportBar.play();
        }
      })
    : null;

  function onWorkspaceKeyDown(ev) {
    if (disposed || !ev || isTextEditingInputTarget(ev.target)) return;
    const undoAction = matchUndoRedoShortcut(ev);
    if (undoAction) { ev.preventDefault?.(); if (undoAction === 'undo') handleUndo(); else handleRedo(); return; }
    if (!transportBar.paused) return;
    const k = String(ev.key || '').toLowerCase();
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && k === 'd') { ev.preventDefault?.(); duplicateSelectedObject(); return; }
    if (!ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      if (k === 'q') transformGizmo.setMode(GIZMO_MODES.VIEW);
      else if (k === 'w') transformGizmo.setMode(GIZMO_MODES.TRANSLATE);
      else if (k === 'e') transformGizmo.setMode(GIZMO_MODES.ROTATE);
      else if (k === 'r') transformGizmo.setMode(GIZMO_MODES.SCALE);
      else if (k === 'x') transformGizmo.toggleSpace();
      else if (k === 'delete' || k === 'backspace') { ev.preventDefault?.(); softDeleteSelectedObject(); }
    }
  }

  function mount(hostContainer = null) {
    if (mounted || disposed || !documentObj) return false;
    const host = hostContainer || container || documentObj.body;
    if (!host) return false;
    transportBar.mount(host); outlinerPanel.mount(host); inspectorPanel.mount(host);
    if (!renderDebugPanel.mounted) renderDebugPanel.mount(host);
    renderDebugPanel.setVisible(startRenderDebugOpen);
    consolePanel.mount(host); contextMenu.mount(host);
    if (outlinerPanel.rootEl) windowManager.registerPanel('outliner', outlinerPanel.rootEl, { dragHandleEl: outlinerPanel.headerEl, bodyEl: outlinerPanel.bodyEl, minWidth: 220, minHeight: 160 });
    if (inspectorPanel.rootEl) windowManager.registerPanel('inspector', inspectorPanel.rootEl, { dragHandleEl: inspectorPanel.headerEl, bodyEl: inspectorPanel.bodyEl, minWidth: 250, minHeight: 160 });
    if (renderDebugPanel.rootEl) windowManager.registerPanel('renderDebug', renderDebugPanel.rootEl, { dragHandleEl: renderDebugPanel.headerEl, bodyEl: renderDebugPanel.bodyEl, minWidth: 260, minHeight: 180 });
    if (consolePanel.rootEl) windowManager.registerPanel('console', consolePanel.rootEl, { dragHandleEl: consolePanel.headerEl, bodyEl: consolePanel.bodyEl, minWidth: 320, minHeight: 140 });
    transportBar.setColliderCount(colliderWireframe.refresh().colliderCount);
    transportBar.setUndoRedoState(commandStack.getHistorySummary());
    if (windowObj && typeof windowObj.addEventListener === 'function') windowObj.addEventListener('keydown', onWorkspaceKeyDown);
    mounted = true;
    return true;
  }

  function updateVisuals(unscaledDeltaSeconds = 1 / 60) {
    if (disposed) return;
    if (editorSceneCamera.active) editorSceneCamera.update(unscaledDeltaSeconds);
    viewportPicker.updateHighlight(); transformGizmo.update();
    if (colliderWireframe.enabled) colliderWireframe.refresh();
  }

  function setRenderDebugOpen(v) { const next = Boolean(v); renderDebugPanel.setVisible(next); if (next) windowManager.bringToFront('renderDebug'); transportBar.setPanelStates({ renderDebug: next }); return next; }
  function setConsoleOpen(v) { const next = Boolean(v); consolePanel.setVisible(next); if (next) windowManager.bringToFront('console'); transportBar.setPanelStates({ console: next }); return next; }
  function setWorkspaceVisible(v) { const nv = Boolean(v); autoOpenedOnPause.outliner = false; autoOpenedOnPause.inspector = false; outlinerPanel.setVisible(nv); inspectorPanel.setVisible(nv); transportBar.setPanelStates({ outliner: nv, inspector: nv }); return nv; }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (windowObj && typeof windowObj.removeEventListener === 'function') windowObj.removeEventListener('keydown', onWorkspaceKeyDown);
    unsubHistory?.(); unsubBridge?.();
    if (ownsBridge && dualBridge) dualBridge.dispose();
    timeManager?.popPause(PAUSE_REASONS.EDITOR_PAUSE);
    windowManager.dispose(); transformGizmo.dispose(); editorSceneCamera.dispose(); contextMenu.dispose();
    viewportPicker.dispose(); colliderWireframe.dispose();
    if (ownsRenderDebug) renderDebugPanel.dispose();
    consolePanel.dispose(); outlinerPanel.dispose(); inspectorPanel.dispose(); transportBar.dispose();
    selectedObject = null; mounted = false;
  }

  if (autoMount && documentObj) mount(container);

  return {
    get mounted() { return mounted; }, get paused() { return transportBar.paused; }, get selectedObject() { return selectedObject; },
    transportBar, outlinerPanel, inspectorPanel, renderDebugPanel, consolePanel, transformGizmo,
    viewportPicker, colliderWireframe, editorSceneCamera, contextMenu, commandStack, dualWindowBridge: dualBridge, windowManager,
    undo: handleUndo, redo: handleRedo, getUndoRedoState: () => commandStack.getHistorySummary(),
    duplicateSelected: duplicateSelectedObject, deleteSelected: softDeleteSelectedObject,
    setGizmoMode: (m) => transformGizmo.setMode(m), setGizmoSpace: (s) => transformGizmo.setSpace(s),
    editObjectProperty: (obj, field, value) => executePropertyEditWithUndo(obj, field, value, { refreshInspectorOnDo: true }),
    setCameraControlMode: (m) => editorSceneCamera.setControlMode(m), toggleCameraControlMode: () => editorSceneCamera.toggleControlMode(),
    play: () => transportBar.play(), pause: () => transportBar.pause(), togglePause: () => transportBar.togglePause(),
    stepFrame: () => transportBar.stepFrame(), isPaused: () => transportBar.isPaused(),
    shouldStepSimulation: () => transportBar.shouldStepSimulation(), consumeSimulationDelta: (rawDt) => transportBar.consumeSimulationDelta(rawDt),
    setColliderWireframeVisible: (next) => { const s = colliderWireframe.setEnabled(next); transportBar.setCollidersVisible(s.enabled, s.colliderCount); return s; },
    toggleColliderWireframe: () => { const s = colliderWireframe.toggle(); transportBar.setCollidersVisible(s.enabled, s.colliderCount); return s; },
    selectObject: (obj) => syncSelection(obj), focusSelected: () => handleFocusObject(selectedObject),
    setOutlinerOpen: (v) => { autoOpenedOnPause.outliner = false; outlinerPanel.setVisible(v); transportBar.setPanelStates({ outliner: v }); return v; },
    setInspectorOpen: (v) => { autoOpenedOnPause.inspector = false; inspectorPanel.setVisible(v); transportBar.setPanelStates({ inspector: v }); return v; },
    setRenderDebugOpen, setConsoleOpen, resetPanelLayout: () => windowManager.resetLayout(),
    setWorkspaceVisible, updateVisuals,
    refreshAll: () => { outlinerPanel.refresh(); inspectorPanel.refresh(); renderDebugPanel.refreshPbrStatus?.(); updateVisuals(); },
    mount, dispose,
  };
}
