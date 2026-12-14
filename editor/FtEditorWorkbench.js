// FtEditorWorkbench.js — Unity 风格暗色紧凑三栏场景 & Prefab 独立编辑器工作台主控编排器（FTEngine v0.2.5.0 决策 #62 Phase L2B 拆解重构，零外网 CDN）。
// 仅在开发态由 mountFtEditorIfDev 按需动态 import 加载；挂载后同步暴露 window.__ftEditor QA 诊断探针。

import { STORY_RUNNER_STATES, STORY_STEP_TYPES, createStoryRunner, createStoryWorldAdapter } from '../world/story-runtime/index.js';
import { GIZMO_MODES, GIZMO_SPACES } from './EditorCameraMath.js';
import { createEditorCommandStack, createTransformChangeCommand } from './EditorCommandStack.js';
import {
  EDITOR_LAYOUT_PRESETS,
  computeLayoutMetrics,
  createEditorLayoutManager,
} from './EditorLayoutManager.js';
import { createEditorSaveBridge } from './EditorSaveBridge.js';
import { createFtEditorViewportController } from './FtEditorViewportController.js';
import { RIGHT_HAND_PREVIEW_POSES, createPrefabStageState } from './PrefabStageState.js';
import { createDefaultStoryDemoStage, createStoryStageState } from './StoryStageState.js';
import {
  createDefaultDemoDataset,
  createWorkbenchDomSkeleton,
  ensureStylesInjected,
} from './workbench/FtEditorWorkbenchStylesAndDefaults.js';
import { createWorkbenchPanelsRenderer } from './workbench/FtEditorWorkbenchPanelsRenderer.js';
import { createWorkbenchQaProbe } from './workbench/FtEditorWorkbenchQaProbe.js';
import { createRenderDebugInspectorPanel } from './RenderDebugInspectorPanel.js';

export { createDefaultDemoDataset };

/**
 * 创建并挂载 Unity 风格 FTEditor 工作台。
 */
export function createFtEditorWorkbench(options = {}) {
  ensureStylesInjected();
  const defaults = createDefaultDemoDataset();
  const sceneObjects = Array.isArray(options.sceneObjects)
    ? options.sceneObjects
    : structuredClone(defaults.sceneObjects);
  const prefabDefinitions = Array.isArray(options.prefabs)
    ? options.prefabs
    : structuredClone(defaults.prefabs);

  const prefabStagesById = new Map();
  for (let i = 0; i < prefabDefinitions.length; i += 1) {
    const def = prefabDefinitions[i];
    const isWeapon = def.id.startsWith('weapon_');
    prefabStagesById.set(
      def.id,
      createPrefabStageState(def, {
        showRightHandPreview: isWeapon,
        rightHandPose: RIGHT_HAND_PREVIEW_POSES.IDLE,
        showFallbackOverlay: false,
        showColliderWireframes: true,
      })
    );
  }

  let activeTab =
    options.initialTab === 'prefab' || options.initialTab === 'story' ? options.initialTab : 'scene';
  let selectedObjectId = sceneObjects[1]?.id || sceneObjects[0]?.id || null;
  let activePrefabId = prefabDefinitions[0]?.id || null;
  let searchQuery = '';
  let visible = true;
  let statusToast = '就绪 · Three.js 标准右手 Y-up 坐标系（自由朝向零锁定）';

  const flags = {
    gizmoMode: GIZMO_MODES.TRANSLATE,
    gizmoSpace: GIZMO_SPACES.WORLD,
    snapEnabled: false,
    showColliderOverlay: true,
    showWalkableOverlay: true,
  };

  const commandStack = createEditorCommandStack({ maxHistory: 120, mergeWindowMs: 300 });
  const saveBridge = createEditorSaveBridge(options.saveBridgeOptions || {});
  const versionLabel = String(options.versionLabel || 'v0.4.3.0');
  const renderDebugPanel = createRenderDebugInspectorPanel({
    pipeline: options.pipeline || null,
    renderDebugBridge: options.renderDebugBridge || null,
    scene: options.scene || null,
    renderer: options.renderer || null,
    visible: Boolean(options.showRenderDebugPanel),
  });
  const customToolbarActions = [
    ...(Array.isArray(options.customToolbarActions) ? options.customToolbarActions : []),
    {
      id: 'toggle-render-debug',
      label: '🎨 渲染调参',
      onClick() {
        if (!renderDebugPanel.mounted) renderDebugPanel.mount(root);
        else renderDebugPanel.setVisible(!renderDebugPanel.visible);
        setToast(renderDebugPanel.visible ? '已打开实时渲染与后效调参面板' : '已收起实时渲染调参面板');
      },
    },
  ];
  const layoutManager =
    options.layoutManager ||
    createEditorLayoutManager({
      initialPreset: options.initialLayout || null,
      locationSearch:
        options.locationSearch !== undefined
          ? options.locationSearch
          : typeof globalThis.location !== 'undefined'
            ? globalThis.location.search
            : '',
    });
  const hostCommandBridge = options.commandBridge || null;

  const storyStage = createStoryStageState({
    stories: Array.isArray(options.stories) ? options.stories : undefined,
    commandStack,
  });
  const storyDemoStage = createDefaultStoryDemoStage();
  let storyActors = structuredClone(storyDemoStage.initialActors);
  let storyPickModeActive = false;
  let lastStoryRunnerSnapshot = null;

  const storyWorldAdapter = createStoryWorldAdapter({
    navGrid: storyDemoStage.navGrid,
    resolveAnchor: (name) => storyDemoStage.anchors[name] || null,
    getActor: (id) => storyActors[id] || null,
  });

  const dom = createWorkbenchDomSkeleton(options.container);
  const { root, leftEl, rightEl, canvasEl, toastEl } = dom;

  function setToast(msg) {
    statusToast = String(msg || '');
    toastEl.textContent = statusToast;
  }

  function resetStoryActors() {
    storyActors = structuredClone(storyDemoStage.initialActors);
  }

  function syncObjectToExternalThree(obj) {
    if (typeof options.onObjectMutated === 'function') {
      options.onObjectMutated(obj);
    }
  }

  function getSelectedObject() {
    return sceneObjects.find((o) => o.id === selectedObjectId) || null;
  }

  function getActivePrefabStage() {
    return activePrefabId ? prefabStagesById.get(activePrefabId) || null : null;
  }

  function getHighlightedStoryTargetPoint() {
    const story = storyStage.getActiveStory();
    const sel = storyStage.getSelection();
    const st = story?.steps?.[sel.selectedStepIndex];
    if (!st) return null;
    let target = st;
    if (st.type === STORY_STEP_TYPES.PARALLEL && Array.isArray(st.tracks)) {
      target = st.tracks[sel.selectedSubTrackIndex] || st.tracks.find((t) => t.type === STORY_STEP_TYPES.ACTOR_MOVE);
    }
    if (target?.type === STORY_STEP_TYPES.ACTOR_MOVE) {
      if (Array.isArray(target.to)) return target.to;
      if (typeof target.to === 'string' && storyDemoStage.anchors[target.to]) {
        return storyDemoStage.anchors[target.to];
      }
    }
    return null;
  }

  let panels = null;
  const renderPanels = () => panels && panels.renderPanels();
  const renderTopbar = () => panels && panels.renderTopbar();
  const renderInspector = () => panels && panels.renderInspector();
  const renderStoryStreamAndSubtitle = () => panels && panels.renderStoryStreamAndSubtitle();

  const storyRunner = createStoryRunner({
    worldAdapter: storyWorldAdapter,
    validateOnRegister: false,
    onStepChange: () => {
      if (activeTab === 'story') renderStoryStreamAndSubtitle();
    },
    onStoryComplete: ({ storyId, skipped }) => {
      setToast(skipped ? `已跳过剧情 ${storyId}（剩余 state 已保底提交）` : `剧情试演完结：${storyId}`);
      renderPanels();
    },
  });

  function startStoryRehearsal(fromStepIndex = null) {
    const story = storyStage.getActiveStory();
    if (!story) return null;
    resetStoryActors();
    const sel = storyStage.getSelection();
    const startIdx = fromStepIndex !== null && fromStepIndex !== undefined ? fromStepIndex : sel.selectedStepIndex;
    lastStoryRunnerSnapshot = storyRunner.playFromStep(story, startIdx);
    setToast(`▶ 正在从 #${startIdx} 试演：${story.title}`);
    renderPanels();
    return lastStoryRunnerSnapshot;
  }

  function stopStoryRehearsal() {
    storyRunner.stop();
    resetStoryActors();
    lastStoryRunnerSnapshot = storyRunner.getSnapshot();
    setToast('⏹ 已停止剧情试演并复位角色站位');
    renderPanels();
  }

  let gizmoDragTargetId = null;

  const viewport = createFtEditorViewportController({
    canvas: canvasEl,
    getActiveTab: () => activeTab,
    getSceneObjects: () => sceneObjects,
    getSelectedObject,
    getPrefabStageState: getActivePrefabStage,
    getStoryRenderContext: () => ({
      pickModeActive: storyPickModeActive,
      obstacles: storyDemoStage.obstacles,
      anchors: storyDemoStage.anchors,
      actors: storyActors,
      activePaths: storyWorldAdapter.getActivePaths(),
      highlightedTargetPoint: getHighlightedStoryTargetPoint(),
      speakingActorIds: (lastStoryRunnerSnapshot?.activeDialogues || []).map((d) => d.actor).filter(Boolean),
    }),
    getEditorFlags: () => flags,
    onSelectObject(id) {
      selectedObjectId = id;
      renderPanels();
    },
    onStoryGroundPicked(xyz) {
      const sel = storyStage.getSelection();
      const ok = storyStage.setActorMoveTargetPoint(sel.selectedStepIndex, xyz, sel.selectedSubTrackIndex);
      storyPickModeActive = false;
      setToast(ok ? `📍 已拾取地面坐标 [${xyz.join(', ')}] 并写入 Undo 栈` : '当前选中步骤不含 actor_move');
      renderPanels();
    },
    onBeginGizmoDrag(id, mode) {
      const obj = sceneObjects.find((o) => o.id === id);
      if (!obj) return;
      gizmoDragTargetId = id;
      commandStack.beginTransaction(`Gizmo ${mode} ${obj.name}`);
    },
    onUpdateGizmoTransform(nextTransform) {
      const obj = sceneObjects.find((o) => o.id === gizmoDragTargetId);
      if (!obj) return;
      const before = structuredClone(obj.transform);
      commandStack.execute(
        createTransformChangeCommand({
          objectId: obj.id,
          label: `Transform ${obj.name}`,
          beforeTransform: before,
          afterTransform: nextTransform,
          applyTransform(t) {
            obj.transform = t;
            syncObjectToExternalThree(obj);
          },
        })
      );
      renderInspector();
    },
    onCommitGizmoDrag() {
      const res = commandStack.commitTransaction();
      gizmoDragTargetId = null;
      if (res.committed) setToast(`已记录撤销事务：${res.label}`);
      renderTopbar();
    },
  });

  function applyObjectTransformWithUndo(obj, nextTransform, label = 'Edit Transform') {
    const before = structuredClone(obj.transform);
    commandStack.execute(
      createTransformChangeCommand({
        objectId: obj.id,
        label,
        beforeTransform: before,
        afterTransform: nextTransform,
        applyTransform(t) {
          obj.transform = t;
          syncObjectToExternalThree(obj);
          renderInspector();
        },
      })
    );
    renderTopbar();
  }

  async function triggerSaveCurrent() {
    if (activeTab === 'story') {
      const story = storyStage.getActiveStory();
      if (!story) return null;
      const targetPath = `content/data/stories/${story.id}.story.json`;
      const res = await saveBridge.saveDocument({
        targetPath,
        content: storyStage.serializeActiveStoryJson(true),
        kind: 'story',
      });
      setToast(res.saved ? `剧情已写回磁盘：${targetPath}` : `离线模式：已生成 ${story.id}.story.json（可点右侧复制/导出）`);
      return res;
    }

    if (activeTab === 'prefab') {
      const stage = getActivePrefabStage();
      if (!stage) return null;
      const def = stage.getDefinition();
      const targetPath = `content/data/prefabs/${def.id}.prefab.json`;
      const res = await saveBridge.saveDocument({
        targetPath,
        content: stage.serializeToJson(true),
        kind: 'prefab',
      });
      setToast(res.saved ? `已写回磁盘：${targetPath}` : `离线模式：已生成 ${def.id}.prefab.json（可点右侧复制/导出）`);
      return res;
    }

    const targetPath = 'content/data/scenes/active-scene.scene.json';
    const res = await saveBridge.saveDocument({
      targetPath,
      content: JSON.stringify(
        { schemaVersion: 1, coordinateSystem: 'threejs-right-handed-y-up', objects: sceneObjects },
        null,
        2
      ),
      kind: 'scene',
    });
    setToast(res.saved ? `场景已写回：${targetPath}` : '离线模式：场景 JSON 已就绪（无写回服务自动兜底）');
    return res;
  }

  function applyLayoutToDom(layoutSnap = layoutManager.getState()) {
    const isAgent = layoutSnap?.preset === EDITOR_LAYOUT_PRESETS.AGENT;
    root.classList.toggle('ft-ed-layout-agent', isAgent);
    root.dataset.layoutPreset = isAgent ? EDITOR_LAYOUT_PRESETS.AGENT : EDITOR_LAYOUT_PRESETS.HUMAN;
    if (!isAgent) {
      const leftPx = layoutSnap?.leftCollapsed ? 0 : Math.round(layoutSnap?.leftWidthPx || 236);
      const rightPx = layoutSnap?.rightCollapsed ? 0 : Math.round(layoutSnap?.rightWidthPx || 308);
      root.style.gridTemplateColumns = `${leftPx}px 1fr ${rightPx}px`;
      leftEl.style.display = layoutSnap?.leftCollapsed ? 'none' : '';
      rightEl.style.display = layoutSnap?.rightCollapsed ? 'none' : '';
    } else {
      root.style.gridTemplateColumns = '';
      leftEl.style.display = '';
      rightEl.style.display = '';
    }
    if (viewport && typeof viewport.stepAndRender === 'function') {
      viewport.stepAndRender(1 / 60);
    }
  }

  function getRealViewportMetrics() {
    const winW = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
    const winH = typeof window !== 'undefined' ? window.innerHeight || 800 : 800;
    const rect = typeof canvasEl?.getBoundingClientRect === 'function' ? canvasEl.getBoundingClientRect() : null;
    if (rect && rect.width > 0 && rect.height > 0 && winW > 0 && winH > 0) {
      const ratio = (rect.width * rect.height) / (winW * winH);
      return {
        windowWidth: winW,
        windowHeight: winH,
        canvasWidth: Math.round(rect.width),
        canvasHeight: Math.round(rect.height),
        viewportAreaRatio: Number(ratio.toFixed(4)),
        meetsAgentViewportGate: ratio >= 0.8,
        preset: layoutManager.getState().preset,
      };
    }
    const calc = computeLayoutMetrics(layoutManager.getState(), winW, winH);
    return {
      windowWidth: winW,
      windowHeight: winH,
      canvasWidth: calc.viewportWidthPx,
      canvasHeight: calc.viewportHeightPx,
      viewportAreaRatio: calc.viewportAreaRatio,
      meetsAgentViewportGate: calc.meetsAgentViewportGate,
      preset: layoutManager.getState().preset,
    };
  }

  function setTab(nextTab) {
    activeTab = nextTab === 'prefab' || nextTab === 'story' ? nextTab : 'scene';
    if (activeTab !== 'story') storyPickModeActive = false;
    if (activeTab === 'prefab' || activeTab === 'story') viewport.focusSelected(true);
    renderPanels();
  }

  function setGizmoMode(mode) {
    if (Object.values(GIZMO_MODES).includes(mode)) {
      flags.gizmoMode = mode;
      renderPanels();
    }
  }

  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    root.classList.toggle('ft-ed-hidden', !visible);
  }

  let mergedEditorProbe = null;
  const sharedCtx = {
    ...dom,
    versionLabel,
    sceneObjects,
    prefabDefinitions,
    prefabStagesById,
    commandStack,
    saveBridge,
    layoutManager,
    customToolbarActions,
    hostCommandBridge,
    preserveHostBridge: options.preserveHostBridge,
    flags,
    viewport,
    storyStage,
    storyRunner,
    storyWorldAdapter,
    getActiveTab: () => activeTab,
    getSelectedObjectId: () => selectedObjectId,
    setSelectedObjectId: (id) => { selectedObjectId = id; },
    getActivePrefabId: () => activePrefabId,
    setActivePrefabId: (id) => { activePrefabId = id; },
    getSearchQuery: () => searchQuery,
    setSearchQuery: (q) => { searchQuery = q; },
    getVisible: () => visible,
    getStatusToast: () => statusToast,
    getStoryPickModeActive: () => storyPickModeActive,
    setStoryPickModeActive: (v) => { storyPickModeActive = Boolean(v); },
    getLastStoryRunnerSnapshot: () => lastStoryRunnerSnapshot,
    setLastStoryRunnerSnapshot: (snap) => { lastStoryRunnerSnapshot = snap; },
    getStoryActors: () => storyActors,
    getSelectedObject,
    getActivePrefabStage,
    getRealViewportMetrics,
    getMergedEditorProbe: () => mergedEditorProbe,
    setToast,
    setTab,
    setGizmoMode,
    setVisible,
    applyLayoutToDom,
    applyObjectTransformWithUndo,
    syncObjectToExternalThree,
    triggerSaveCurrent,
    startStoryRehearsal,
    stopStoryRehearsal,
    renderPanels,
    renderTopbar,
    renderStoryStreamAndSubtitle,
  };

  panels = createWorkbenchPanelsRenderer(sharedCtx);
  const probeBundle = createWorkbenchQaProbe(sharedCtx);
  mergedEditorProbe = probeBundle.mergedEditorProbe;

  const unsubscribeLayout = layoutManager.subscribe((snap) => {
    applyLayoutToDom(snap);
    renderTopbar();
  });

  function onGlobalKeyDown(e) {
    if (!visible) return;
    const tag = e.target?.tagName?.toLowerCase();
    const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      triggerSaveCurrent();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) commandStack.redo();
      else commandStack.undo();
      renderPanels();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      commandStack.redo();
      renderPanels();
      return;
    }
    if (isTyping || e.buttons === 2) return;
    const key = e.key.toLowerCase();
    if (key === 'q') setGizmoMode(GIZMO_MODES.VIEW);
    else if (key === 'w') setGizmoMode(GIZMO_MODES.TRANSLATE);
    else if (key === 'e') setGizmoMode(GIZMO_MODES.ROTATE);
    else if (key === 'r') setGizmoMode(GIZMO_MODES.SCALE);
    else if (key === 'f') {
      viewport.focusSelected(false);
      setToast('F 键聚焦选中包围盒');
    }
  }

  function onWindowResize() {
    applyLayoutToDom(layoutManager.getState());
  }

  window.addEventListener('keydown', onGlobalKeyDown);
  window.addEventListener('resize', onWindowResize);

  let rafId = 0;
  let lastTs = performance.now();
  function frameLoop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    if (visible) {
      if (activeTab === 'story' && lastStoryRunnerSnapshot?.state === STORY_RUNNER_STATES.RUNNING) {
        const prevStep = lastStoryRunnerSnapshot.currentStepIndex;
        const prevDlgCount = lastStoryRunnerSnapshot.activeDialogues.length;
        lastStoryRunnerSnapshot = storyRunner.step(dt);
        if (
          lastStoryRunnerSnapshot.currentStepIndex !== prevStep ||
          lastStoryRunnerSnapshot.activeDialogues.length !== prevDlgCount ||
          lastStoryRunnerSnapshot.state !== STORY_RUNNER_STATES.RUNNING
        ) {
          renderStoryStreamAndSubtitle();
          renderTopbar();
        }
      }
      viewport.stepAndRender(dt);
    }
    rafId = requestAnimationFrame(frameLoop);
  }

  applyLayoutToDom(layoutManager.getState());
  renderPanels();
  rafId = requestAnimationFrame(frameLoop);

  if (typeof window !== 'undefined') {
    window.__ftEditor = mergedEditorProbe;
  }

  return {
    root,
    layoutManager,
    commandStack,
    viewport,
    saveBridge,
    renderDebugPanel,
    qaProbe: mergedEditorProbe,
    isVisible: () => visible,
    setVisible,
    setTab,
    setLayout: (preset) => mergedEditorProbe.setLayout(preset),
    getViewportMetrics: () => getRealViewportMetrics(),
    dispose() {
      cancelAnimationFrame(rafId);
      unsubscribeLayout();
      window.removeEventListener('keydown', onGlobalKeyDown);
      window.removeEventListener('resize', onWindowResize);
      renderDebugPanel.dispose();
      viewport.dispose();
      root.remove();
      if (typeof window !== 'undefined' && window.__ftEditor === mergedEditorProbe) {
        if (probeBundle.previousWindowBridge) window.__ftEditor = probeBundle.previousWindowBridge;
        else delete window.__ftEditor;
      }
    },
  };
}
