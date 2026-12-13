// FtEditorWorkbenchQaProbe.js — FTEditor window.__ftEditor QA 诊断探针与宿主 commandBridge 双向合并器（L4 开发期专用，正式包 0 KB 剥离）。

import { RIGHT_HAND_PREVIEW_POSES } from '../PrefabStageState.js';

export function createWorkbenchQaProbe(ctx) {
  const {
    versionLabel,
    sceneObjects,
    hostCommandBridge,
    layoutManager,
    viewport,
    flags,
    prefabStagesById,
    commandStack,
    storyStage,
    storyRunner,
    storyWorldAdapter,
    preserveHostBridge = true,
  } = ctx;

  const qaProbe = {
    version: versionLabel,
    getObjects: () => sceneObjects.map((o) => ({ id: o.id, name: o.name, category: o.category, visible: o.visible })),
    getSelected: () => ctx.getSelectedObject(),
    selectById(id) {
      ctx.setSelectedObjectId(id);
      if (hostCommandBridge && typeof hostCommandBridge.select === 'function') {
        hostCommandBridge.select(id);
      }
      ctx.renderPanels();
      return ctx.getSelectedObject();
    },
    select(id) {
      ctx.setSelectedObjectId(id);
      const bridgeRes =
        hostCommandBridge && typeof hostCommandBridge.select === 'function'
          ? hostCommandBridge.select(id)
          : null;
      ctx.renderPanels();
      return bridgeRes || { selected: ctx.getSelectedObjectId(), entity: ctx.getSelectedObject() };
    },
    getLayoutState: () => layoutManager.getState(),
    getViewportMetrics: () => ctx.getRealViewportMetrics(),
    setLayout(preset) {
      const next = layoutManager.setPreset(preset);
      if (hostCommandBridge && typeof hostCommandBridge.setLayout === 'function') {
        hostCommandBridge.setLayout(next.preset);
      }
      ctx.applyLayoutToDom(next);
      return next;
    },
    toggleLayout() {
      const next = layoutManager.togglePreset();
      if (hostCommandBridge && typeof hostCommandBridge.setLayout === 'function') {
        hostCommandBridge.setLayout(next.preset);
      }
      ctx.applyLayoutToDom(next);
      return next;
    },
    focusSelected(immediate = true) {
      const res = viewport.focusSelected(immediate);
      viewport.stepAndRender(1 / 60);
      return res;
    },
    setTab(tab) {
      ctx.setTab(tab);
      viewport.stepAndRender(1 / 60);
      return ctx.getActiveTab();
    },
    setGizmoMode(mode) {
      ctx.setGizmoMode(mode);
      viewport.stepAndRender(1 / 60);
      return flags.gizmoMode;
    },
    setColliderOverlay(on) {
      flags.showColliderOverlay = Boolean(on);
      ctx.renderPanels();
      viewport.stepAndRender(1 / 60);
    },
    setWalkableOverlay(on) {
      flags.showWalkableOverlay = Boolean(on);
      ctx.renderPanels();
      viewport.stepAndRender(1 / 60);
    },
    selectPrefab(id) {
      if (prefabStagesById.has(id)) {
        ctx.setActivePrefabId(id);
        viewport.focusSelected(true);
        ctx.renderPanels();
        viewport.stepAndRender(1 / 60);
      }
      return ctx.getActivePrefabStage()?.getDefinition() || null;
    },
    setRightHandPreview(enabled, pose = RIGHT_HAND_PREVIEW_POSES.IDLE) {
      const stage = ctx.getActivePrefabStage();
      if (!stage) return null;
      const out = stage.setPreviewOptions({ showRightHandPreview: enabled, rightHandPose: pose });
      ctx.renderPanels();
      viewport.stepAndRender(0.22);
      return out;
    },
    setFallbackOverlay(enabled) {
      const stage = ctx.getActivePrefabStage();
      if (!stage) return null;
      const out = stage.setPreviewOptions({ showFallbackOverlay: enabled });
      ctx.renderPanels();
      viewport.stepAndRender(1 / 60);
      return out;
    },
    setPrefabVisualTransform(patch) {
      const stage = ctx.getActivePrefabStage();
      if (!stage) return null;
      const out = stage.setVisualTransform(patch);
      ctx.renderPanels();
      viewport.stepAndRender(1 / 60);
      return out;
    },
    undo() {
      const lbl = commandStack.undo();
      ctx.renderPanels();
      return lbl;
    },
    redo() {
      const lbl = commandStack.redo();
      ctx.renderPanels();
      return lbl;
    },
    exportPrefabJson: () => ctx.getActivePrefabStage()?.serializeToJson(true) || null,
    getStoryState: () => ({
      selection: storyStage.getSelection(),
      activeStory: storyStage.getActiveStory(),
      validation: storyStage.validateActiveStory(),
      pickModeActive: ctx.getStoryPickModeActive(),
    }),
    selectStory(storyId) {
      const ok = storyStage.selectStory(storyId);
      ctx.renderPanels();
      return ok;
    },
    selectStoryStep(stepIndex, subTrackIndex = 0) {
      const sel = storyStage.selectStep(stepIndex, subTrackIndex);
      ctx.renderPanels();
      viewport.stepAndRender(1 / 60);
      return sel;
    },
    insertStoryStep(stepTypeOrObj, idx = null) {
      const insertedIdx = storyStage.insertStep(stepTypeOrObj, idx);
      ctx.renderPanels();
      return insertedIdx;
    },
    simulateStoryGroundPick(xyz, subTrackIndex = null) {
      const sel = storyStage.getSelection();
      const ok = storyStage.setActorMoveTargetPoint(sel.selectedStepIndex, xyz, subTrackIndex);
      ctx.setStoryPickModeActive(false);
      ctx.renderPanels();
      viewport.stepAndRender(1 / 60);
      return ok;
    },
    playStoryFromCurrentStep(stepIndex = null) {
      const snap = ctx.startStoryRehearsal(stepIndex);
      viewport.stepAndRender(1 / 60);
      return snap;
    },
    stopStoryRehearsal() {
      ctx.stopStoryRehearsal();
      viewport.stepAndRender(1 / 60);
    },
    stepStoryRehearsal(totalSeconds = 1.0, stepDt = 0.05) {
      const steps = Math.max(1, Math.round(totalSeconds / stepDt));
      let snap = ctx.getLastStoryRunnerSnapshot();
      for (let i = 0; i < steps; i += 1) {
        snap = storyRunner.step(stepDt);
      }
      ctx.setLastStoryRunnerSnapshot(snap);
      ctx.renderStoryStreamAndSubtitle();
      ctx.renderTopbar();
      viewport.stepAndRender(1 / 60);
      return {
        runner: snap,
        actors: structuredClone(ctx.getStoryActors()),
        activePaths: storyWorldAdapter.getActivePaths(),
      };
    },
    getStoryRunnerSnapshot: () => storyRunner.getSnapshot(),
    exportStoryJson: () => storyStage.serializeActiveStoryJson(true),
    getDiagnostics: () => ({
      version: versionLabel,
      activeTab: ctx.getActiveTab(),
      visible: ctx.getVisible(),
      selectedObjectId: ctx.getSelectedObjectId(),
      activePrefabId: ctx.getActivePrefabId(),
      layout: layoutManager.getState(),
      viewportMetrics: ctx.getRealViewportMetrics(),
      flags: { ...flags },
      history: commandStack.getHistorySummary(),
      prefabValidation: ctx.getActivePrefabStage()?.validate() || null,
      prefabPreview: ctx.getActivePrefabStage()?.getPreviewOptions() || null,
      storyValidation: storyStage.validateActiveStory(),
      storySelection: storyStage.getSelection(),
      storyRunner: storyRunner.getSnapshot(),
      commandBridgeDiagnostics:
        hostCommandBridge && typeof hostCommandBridge.getDiagnostics === 'function'
          ? hostCommandBridge.getDiagnostics()
          : null,
    }),
  };

  const previousWindowBridge =
    typeof window !== 'undefined' &&
    preserveHostBridge !== false &&
    window.__ftEditor &&
    typeof window.__ftEditor === 'object'
      ? window.__ftEditor
      : null;

  const baseBridge = hostCommandBridge || previousWindowBridge || null;
  const mergedEditorProbe = baseBridge
    ? Object.assign({}, baseBridge, qaProbe, {
        commandBridge: baseBridge,
        workbenchProbe: qaProbe,
        setLayout(preset) {
          const next = layoutManager.setPreset(preset);
          if (typeof baseBridge.setLayout === 'function' && baseBridge !== qaProbe) {
            baseBridge.setLayout(next.preset);
          }
          ctx.applyLayoutToDom(next);
          return next;
        },
        select(id) {
          ctx.setSelectedObjectId(id);
          const res =
            typeof baseBridge.select === 'function' && baseBridge !== qaProbe
              ? baseBridge.select(id)
              : { selected: ctx.getSelectedObjectId(), entity: ctx.getSelectedObject() };
          ctx.renderPanels();
          return res;
        },
      })
    : Object.assign({}, qaProbe, {
        commandBridge: qaProbe,
        workbenchProbe: qaProbe,
      });

  return { qaProbe, mergedEditorProbe, previousWindowBridge };
}
