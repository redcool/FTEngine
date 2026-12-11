// FtEditorWorkbench.js — Unity 风格暗色紧凑三栏场景 & Prefab 独立编辑器工作台（零外网 CDN）。
// 仅在开发态由 mountFtEditorIfDev 按需动态 import 加载；挂载后同步暴露 window.__ftEditor QA 诊断探针。

import { COLLIDER_TYPES, PREFAB_CATEGORIES } from '../world/prefab-assembly/PrefabValidator.js';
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
import { renderStoryCardStream, renderStoryInspector, renderStoryLeftPane } from './StoryEditorPanel.js';
import { createDefaultStoryDemoStage, createStoryStageState } from './StoryStageState.js';

const STYLE_ELEMENT_ID = 'ft-editor-workbench-styles';

const WORKBENCH_CSS = `
  .ft-ed-root {
    position: fixed;
    inset: 0;
    z-index: 9999;
    display: grid;
    grid-template-rows: 42px 1fr 28px;
    grid-template-columns: 236px 1fr 308px;
    background: #11151b;
    color: #e6e9ef;
    font-family: "Microsoft YaHei UI", system-ui, -apple-system, sans-serif;
    font-size: 12px;
    user-select: none;
  }
  .ft-ed-root.ft-ed-hidden { display: none; }
  .ft-ed-root.ft-ed-layout-agent {
    grid-template-rows: 34px 1fr 0px;
    grid-template-columns: 1fr;
  }
  .ft-ed-root.ft-ed-layout-agent .ft-ed-left,
  .ft-ed-root.ft-ed-layout-agent .ft-ed-right,
  .ft-ed-root.ft-ed-layout-agent .ft-ed-footer {
    display: none;
  }
  .ft-ed-root.ft-ed-layout-agent .ft-ed-center-col {
    grid-column: 1 / -1;
  }
  .ft-ed-topbar {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 8px;
    background: #1a2029;
    border-bottom: 1px solid #2e3745;
    overflow: hidden;
  }
  .ft-ed-brand {
    font-weight: 700;
    color: #38bdf8;
    margin-right: 4px;
    white-space: nowrap;
    font-size: 12px;
  }
  .ft-ed-sep {
    width: 1px;
    height: 18px;
    background: #2e3745;
    margin: 0 2px;
    flex-shrink: 0;
  }
  .ft-ed-btn {
    cursor: pointer;
    padding: 3px 6px;
    border-radius: 4px;
    border: 1px solid #354152;
    background: #232b37;
    color: #dfe4ec;
    font-size: 11px;
    white-space: nowrap;
  }
  .ft-ed-btn:hover { border-color: #38bdf8; }
  .ft-ed-btn.active {
    background: #0f3a52;
    border-color: #38bdf8;
    color: #ffffff;
  }
  .ft-ed-btn.green.active {
    background: #0f3f2f;
    border-color: #34d399;
    color: #d1fae5;
  }
  .ft-ed-btn.amber {
    border-color: #b45309;
    color: #fde68a;
  }
  .ft-ed-panel {
    background: #151a22;
    overflow-y: auto;
    overflow-x: hidden;
    display: flex;
    flex-direction: column;
  }
  .ft-ed-left { border-right: 1px solid #2e3745; }
  .ft-ed-right { border-left: 1px solid #2e3745; }
  .ft-ed-panel-header {
    padding: 8px 10px;
    font-weight: 700;
    font-size: 12px;
    color: #93c5fd;
    background: #1a2029;
    border-bottom: 1px solid #2e3745;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .ft-ed-search {
    margin: 8px;
    padding: 5px 8px;
    border-radius: 4px;
    border: 1px solid #354152;
    background: #0f1319;
    color: #e6e9ef;
    font-size: 11px;
    outline: none;
  }
  .ft-ed-search:focus { border-color: #38bdf8; }
  .ft-ed-group-title {
    padding: 5px 10px 3px;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #7c899b;
  }
  .ft-ed-tree-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 5px 10px;
    cursor: pointer;
    border-left: 2px solid transparent;
  }
  .ft-ed-tree-row:hover { background: #1e2632; }
  .ft-ed-tree-row.selected {
    background: #153247;
    border-left-color: #38bdf8;
    color: #ffffff;
  }
  .ft-ed-tree-actions { display: flex; gap: 4px; }
  .ft-ed-icon-btn {
    cursor: pointer;
    background: transparent;
    border: 1px solid #354152;
    color: #94a3b8;
    border-radius: 3px;
    padding: 1px 5px;
    font-size: 10px;
  }
  .ft-ed-icon-btn.on { color: #38bdf8; border-color: #38bdf8; }
  .ft-ed-center-col {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: #0d1117;
  }
  .ft-ed-viewport-wrap {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    background: #0d1117;
    overflow: hidden;
  }
  .ft-ed-subtitle-banner {
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    max-width: 84%;
    padding: 7px 14px;
    border-radius: 6px;
    background: rgba(12, 18, 28, 0.92);
    border: 1px solid #38bdf8;
    color: #f8fafc;
    font-size: 13px;
    line-height: 1.4;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    pointer-events: none;
    display: none;
  }
  .ft-ed-subtitle-banner.show { display: block; }
  .ft-ed-story-stream {
    display: none;
    flex: 0 0 46%;
    min-height: 0;
    flex-direction: column;
    border-top: 1px solid #2e3745;
    background: #121720;
    overflow: hidden;
  }
  .ft-ed-story-stream.show { display: flex; }
  .ft-ed-story-stream-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 6px 10px;
    background: #1a2029;
    border-bottom: 1px solid #2e3745;
    font-size: 11px;
  }
  .ft-ed-story-cards {
    flex: 1 1 auto;
    overflow-y: auto;
    padding: 6px 8px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .ft-ed-story-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 5px;
    background: #18202c;
    border: 1px solid #2c3849;
    cursor: pointer;
  }
  .ft-ed-story-card:hover { border-color: #4b617e; }
  .ft-ed-story-card.selected {
    background: #163046;
    border-color: #38bdf8;
  }
  .ft-ed-story-card.running {
    border-color: #34d399;
    box-shadow: inset 3px 0 0 #34d399;
  }
  .ft-ed-canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
  .ft-ed-vp-badge {
    position: absolute;
    top: 10px;
    right: 10px;
    padding: 5px 9px;
    border-radius: 5px;
    background: rgba(15, 20, 28, 0.88);
    border: 1px solid #334155;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11px;
    color: #cbd5e1;
    pointer-events: none;
  }
  .ft-ed-section {
    padding: 9px 10px;
    border-bottom: 1px solid #26303d;
  }
  .ft-ed-section-title {
    font-size: 11px;
    font-weight: 700;
    color: #f2ae4b;
    margin-bottom: 7px;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .ft-ed-vec3 {
    display: grid;
    grid-template-columns: 52px repeat(3, minmax(0, 1fr));
    gap: 4px;
    align-items: center;
    margin-bottom: 5px;
  }
  .ft-ed-vec3 label { color: #94a3b8; font-size: 11px; }
  .ft-ed-num {
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    padding: 3px 4px;
    border-radius: 3px;
    border: 1px solid #354152;
    background: #0e131a;
    color: #f1f5f9;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .ft-ed-num:focus { border-color: #38bdf8; outline: none; }
  .ft-ed-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
    font-size: 11px;
  }
  .ft-ed-badge-ok {
    padding: 2px 6px;
    border-radius: 3px;
    background: #064e3b;
    color: #6ee7b7;
    font-size: 10px;
    font-weight: 700;
  }
  .ft-ed-badge-err {
    padding: 2px 6px;
    border-radius: 3px;
    background: #7f1d1d;
    color: #fca5a5;
    font-size: 10px;
    font-weight: 700;
  }
  .ft-ed-collider-card {
    padding: 6px;
    margin-bottom: 6px;
    border-radius: 4px;
    background: #10151d;
    border: 1px solid #2b3a4a;
  }
  .ft-ed-footer {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 12px;
    background: #181e27;
    border-top: 1px solid #2e3745;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11px;
    color: #94a3b8;
  }
  .ft-ed-toast { color: #34d399; }
`;

function ensureStylesInjected() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = WORKBENCH_CSS;
  document.head.appendChild(style);
}

/**
 * 创建内置默认演示场景物体与 Prefab（当调用方未传入外部场景对象时开箱可用）。
 */
export function createDefaultDemoDataset() {
  const sceneObjects = [
    {
      id: 'bldg_outpost_01',
      name: '钢骨村哨塔底座',
      category: PREFAB_CATEGORIES.BUILDING,
      visible: true,
      locked: false,
      pivotBottom: true,
      size: [3.2, 2.8, 3.2],
      transform: { position: [-3.5, 0, -2.5], rotationDeg: [0, 15, 0], scale: [1, 1, 1] },
      material: { baseColorHex: '#596575', roughness: 0.78, metalness: 0.25, doubleSided: false },
      colliders: [
        { type: COLLIDER_TYPES.BOX, offset: [0, 1.4, 0], size: [3.2, 2.8, 3.2] },
        { type: COLLIDER_TYPES.WALKABLE_PLATFORM, offset: [0, 2.82, 0], size: [3.4, 0.08, 3.4] },
      ],
    },
    {
      id: 'furn_workbench_01',
      name: '废土武器工作台',
      category: PREFAB_CATEGORIES.FURNITURE,
      visible: true,
      locked: false,
      pivotBottom: true,
      size: [1.8, 0.92, 0.9],
      transform: { position: [1.5, 0, 0.8], rotationDeg: [0, -22, 0], scale: [1, 1, 1] },
      material: { baseColorHex: '#8d6543', roughness: 0.68, metalness: 0.32, doubleSided: false },
      colliders: [{ type: COLLIDER_TYPES.BOX, offset: [0, 0.46, 0], size: [1.82, 0.94, 0.92] }],
    },
    {
      id: 'prop_fuel_drum_01',
      name: '旧钢油桶',
      category: PREFAB_CATEGORIES.PROP,
      visible: true,
      locked: false,
      pivotBottom: true,
      size: [0.75, 1.15, 0.75],
      transform: { position: [3.2, 0, -1.6], rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
      material: { baseColorHex: '#9e3b33', roughness: 0.55, metalness: 0.62, doubleSided: false },
      colliders: [{ type: COLLIDER_TYPES.CYLINDER, offset: [0, 0.58, 0], radius: 0.42, height: 1.16 }],
    },
    {
      id: 'prop_ramp_access_01',
      name: '钢板斜坡踏板',
      category: PREFAB_CATEGORIES.BUILDING,
      visible: true,
      locked: false,
      pivotBottom: true,
      size: [2.2, 0.25, 3.6],
      transform: { position: [-0.8, 0.65, 2.6], rotationDeg: [-18, 0, 0], scale: [1, 1, 1] },
      material: { baseColorHex: '#636d7a', roughness: 0.72, metalness: 0.45, doubleSided: true },
      colliders: [
        { type: COLLIDER_TYPES.WALKABLE_PLATFORM, offset: [0, 0.28, 0], size: [2.2, 0.08, 3.6] },
      ],
    },
    {
      id: 'light_sun_01',
      name: '废土正午主光源',
      category: 'light',
      visible: true,
      locked: false,
      pivotBottom: false,
      size: [0.45, 0.45, 0.45],
      transform: { position: [4.0, 4.2, 3.0], rotationDeg: [-42, 35, 0], scale: [1, 1, 1] },
      material: { baseColorHex: '#facc15', roughness: 0.2, metalness: 0.0, doubleSided: false },
      light: { intensity: 1.65, range: 45, colorHex: '#fff3d6' },
      colliders: [],
    },
  ];

  const prefabs = [
    {
      id: 'weapon_scrap_machete',
      name: '废土钢板砍刀（右手试握）',
      category: PREFAB_CATEGORIES.PROP,
      isPassThrough: true,
      visual: {
        glbUrl: '/shared-assets/weapons/SM_Wep_Machete_01.glb',
        proceduralFallback: { shape: 'scrap_machete', lengthMeters: 0.72 },
        offset: [0.01, -0.02, 0.0],
        rotationDeg: [-72, 8, 4],
        scale: [1, 1, 1],
        doubleSided: false,
        roughness: 0.52,
        metalness: 0.82,
        baseColorHex: '#8d99a8',
      },
      colliders: [{ type: COLLIDER_TYPES.BOX, offset: [0, 0.36, 0], size: [0.12, 0.72, 0.05] }],
      sockets: {
        grip_origin: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        blade_tip: { position: [0, 0.7, 0], rotationDeg: [0, 0, 0] },
      },
    },
    {
      id: 'weapon_pipe_wrench',
      name: '重型红漆管钳',
      category: PREFAB_CATEGORIES.PROP,
      isPassThrough: true,
      visual: {
        glbUrl: '/shared-assets/weapons/SM_Wep_PipeWrench_01.glb',
        proceduralFallback: { shape: 'pipe_wrench', lengthMeters: 0.56 },
        offset: [0.0, 0.0, 0.0],
        rotationDeg: [-65, 18, 0],
        scale: [1, 1, 1],
        doubleSided: false,
        roughness: 0.6,
        metalness: 0.75,
        baseColorHex: '#b94435',
      },
      colliders: [{ type: COLLIDER_TYPES.BOX, offset: [0, 0.28, 0], size: [0.18, 0.56, 0.07] }],
      sockets: {
        grip_origin: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      },
    },
    {
      id: 'furn_scrap_table',
      name: '加固木铁工作台',
      category: PREFAB_CATEGORIES.FURNITURE,
      isPassThrough: false,
      visual: {
        glbUrl: '/shared-assets/furniture/SM_Prop_Table_01.glb',
        proceduralFallback: { shape: 'box', size: [1.5, 0.86, 0.82] },
        offset: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        doubleSided: false,
        roughness: 0.74,
        metalness: 0.2,
        baseColorHex: '#8d6543',
      },
      colliders: [{ type: COLLIDER_TYPES.BOX, offset: [0, 0.43, 0], size: [1.52, 0.86, 0.84] }],
      sockets: {},
    },
  ];

  return { sceneObjects, prefabs };
}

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

  const flags = {
    gizmoMode: GIZMO_MODES.TRANSLATE,
    gizmoSpace: GIZMO_SPACES.WORLD,
    snapEnabled: false,
    showColliderOverlay: true,
    showWalkableOverlay: true,
  };

  const commandStack = createEditorCommandStack({ maxHistory: 120, mergeWindowMs: 300 });
  const saveBridge = createEditorSaveBridge(options.saveBridgeOptions || {});
  const versionLabel = String(options.versionLabel || 'v0.1.0.0');
  const customToolbarActions = Array.isArray(options.customToolbarActions) ? options.customToolbarActions : [];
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

  function resetStoryActors() {
    storyActors = structuredClone(storyDemoStage.initialActors);
  }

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

  let statusToast = '就绪 · Three.js 标准右手 Y-up 坐标系（自由朝向零锁定）';

  // 若外部注入了 Three.js 对象映射，可在每次修改时同步写回真实 Three.js 节点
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

  // 构建三栏 DOM 骨架（中栏支持 Story 模式上 3D 视口 + 下竖向卡片流）
  const root = document.createElement('div');
  root.className = 'ft-ed-root';
  root.innerHTML = `
    <header class="ft-ed-topbar" id="ftEdTopbar"></header>
    <aside class="ft-ed-panel ft-ed-left" id="ftEdLeft"></aside>
    <div class="ft-ed-center-col">
      <main class="ft-ed-viewport-wrap">
        <canvas class="ft-ed-canvas" id="ftEdCanvas"></canvas>
        <div class="ft-ed-vp-badge" id="ftEdVpBadge">Three.js Y-Up · +X红 / +Y绿 / -Z蓝前</div>
        <div class="ft-ed-subtitle-banner" id="ftEdSubtitle"></div>
      </main>
      <section class="ft-ed-story-stream" id="ftEdStoryStream"></section>
    </div>
    <aside class="ft-ed-panel ft-ed-right" id="ftEdRight"></aside>
    <footer class="ft-ed-footer">
      <span>快捷键：左键循环选 | F 聚焦 | 右键+WASD/QE 漫游 | Alt+左键 轨道 | 中键平移 | Q/W/E/R Gizmo | Ctrl+Z/Y | Ctrl+S</span>
      <span class="ft-ed-toast" id="ftEdToast"></span>
    </footer>
  `;
  (options.container || document.body).appendChild(root);

  const topbarEl = root.querySelector('#ftEdTopbar');
  const leftEl = root.querySelector('#ftEdLeft');
  const rightEl = root.querySelector('#ftEdRight');
  const canvasEl = root.querySelector('#ftEdCanvas');
  const vpBadgeEl = root.querySelector('#ftEdVpBadge');
  const subtitleEl = root.querySelector('#ftEdSubtitle');
  const storyStreamEl = root.querySelector('#ftEdStoryStream');
  const toastEl = root.querySelector('#ftEdToast');

  function setToast(msg) {
    statusToast = String(msg || '');
    toastEl.textContent = statusToast;
  }

  let gizmoDragTargetId = null;
  let gizmoDragBefore = null;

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
      gizmoDragBefore = structuredClone(obj.transform);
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
      gizmoDragBefore = null;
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
      const jsonText = storyStage.serializeActiveStoryJson(true);
      const res = await saveBridge.saveDocument({ targetPath, content: jsonText, kind: 'story' });
      setToast(
        res.saved
          ? `剧情已写回磁盘：${targetPath}`
          : `离线模式：已生成 ${story.id}.story.json（可点右侧复制/导出）`
      );
      return res;
    }

    if (activeTab === 'prefab') {
      const stage = getActivePrefabStage();
      if (!stage) return null;
      const def = stage.getDefinition();
      const targetPath = `content/data/prefabs/${def.id}.prefab.json`;
      const jsonText = stage.serializeToJson(true);
      const res = await saveBridge.saveDocument({ targetPath, content: jsonText, kind: 'prefab' });
      if (res.saved) {
        setToast(`已写回磁盘：${targetPath}`);
      } else {
        setToast(`离线模式：已生成 ${def.id}.prefab.json（可点右侧复制/导出）`);
      }
      return res;
    }

    const scenePayload = {
      schemaVersion: 1,
      coordinateSystem: 'threejs-right-handed-y-up',
      objects: sceneObjects,
    };
    const targetPath = 'content/data/scenes/active-scene.scene.json';
    const res = await saveBridge.saveDocument({
      targetPath,
      content: JSON.stringify(scenePayload, null, 2),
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

  const unsubscribeLayout = layoutManager.subscribe((snap) => {
    applyLayoutToDom(snap);
    renderTopbar();
  });

  function renderTopbar() {
    const hist = commandStack.getHistorySummary();
    const isStoryPlaying = lastStoryRunnerSnapshot?.state === STORY_RUNNER_STATES.RUNNING;
    const currentLayoutPreset = layoutManager.getState().preset;
    const isAgentLayout = currentLayoutPreset === EDITOR_LAYOUT_PRESETS.AGENT;
    const customActionButtonsHtml = customToolbarActions
      .map(
        (item, idx) =>
          `<button class="ft-ed-btn ${item.className ? String(item.className) : ''}" data-custom-act="${idx}" title="${String(item.title || item.label || '').replace(/"/g, '&quot;')}">${String(item.label || item.id || `Action ${idx + 1}`)}</button>`
      )
      .join('');
    topbarEl.innerHTML = `
      <span class="ft-ed-brand">FTEditor ${versionLabel}</span>
      <button class="ft-ed-btn ${activeTab === 'scene' ? 'active' : ''}" data-act="tab-scene">Scene</button>
      <button class="ft-ed-btn ${activeTab === 'prefab' ? 'active' : ''}" data-act="tab-prefab">Prefab</button>
      <button class="ft-ed-btn ${activeTab === 'story' ? 'active' : ''}" data-act="tab-story">Story 剧情</button>
      <span class="ft-ed-sep"></span>
      ${
        activeTab === 'story'
          ? `
        <button class="ft-ed-btn green ${isStoryPlaying ? 'active' : ''}" data-act="story-play">▶ 从当前节点试演</button>
        <button class="ft-ed-btn" data-act="story-stop">⏹ 停止试演</button>
        <button class="ft-ed-btn" data-act="story-skip">⏭ 跳过保底提交</button>
        <button class="ft-ed-btn" data-act="focus">F 聚焦舞台</button>
      `
          : `
        <button class="ft-ed-btn ${flags.gizmoMode === GIZMO_MODES.VIEW ? 'active' : ''}" data-act="gizmo-view">Q</button>
        <button class="ft-ed-btn ${flags.gizmoMode === GIZMO_MODES.TRANSLATE ? 'active' : ''}" data-act="gizmo-translate">W 移</button>
        <button class="ft-ed-btn ${flags.gizmoMode === GIZMO_MODES.ROTATE ? 'active' : ''}" data-act="gizmo-rotate">E 旋</button>
        <button class="ft-ed-btn ${flags.gizmoMode === GIZMO_MODES.SCALE ? 'active' : ''}" data-act="gizmo-scale">R 缩</button>
        <button class="ft-ed-btn" data-act="toggle-space">${flags.gizmoSpace === GIZMO_SPACES.WORLD ? 'World' : 'Local'}</button>
        <button class="ft-ed-btn ${flags.snapEnabled ? 'active' : ''}" data-act="toggle-snap">Ctrl吸附</button>
        <span class="ft-ed-sep"></span>
        <button class="ft-ed-btn green ${flags.showColliderOverlay ? 'active' : ''}" data-act="toggle-collider">绿框Collider</button>
        <button class="ft-ed-btn ${flags.showWalkableOverlay ? 'active' : ''}" data-act="toggle-walkable">蓝面Walkable</button>
        <button class="ft-ed-btn" data-act="focus">F 聚焦</button>
      `
      }
      <span class="ft-ed-sep"></span>
      <button class="ft-ed-btn ${isAgentLayout ? 'active' : ''}" data-act="toggle-layout" title="一键切换 Human / Agent(>=80%视口) 双布局">${isAgentLayout ? 'Agent视口' : 'Human布局'}</button>
      ${customActionButtonsHtml}
      <span class="ft-ed-sep"></span>
      <button class="ft-ed-btn" data-act="undo" ${hist.canUndo ? '' : 'disabled'}>撤销(${hist.undoCount})</button>
      <button class="ft-ed-btn" data-act="redo" ${hist.canRedo ? '' : 'disabled'}>重做(${hist.redoCount})</button>
      <button class="ft-ed-btn amber" data-act="save">Ctrl+S 保存</button>
      <button class="ft-ed-btn" data-act="hide" style="margin-left:auto;">隐藏(F1)</button>
    `;

    topbarEl.querySelectorAll('button[data-custom-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.customAct);
        const item = customToolbarActions[idx];
        if (item && typeof item.onClick === 'function') {
          item.onClick({
            workbenchApi: mergedEditorProbe,
            selectedObject: getSelectedObject(),
            activeTab,
            layoutState: layoutManager.getState(),
          });
        }
      });
    });

    topbarEl.querySelectorAll('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.act;
        if (act === 'tab-scene') setTab('scene');
        else if (act === 'tab-prefab') setTab('prefab');
        else if (act === 'tab-story') setTab('story');
        else if (act === 'toggle-layout') {
          const next = layoutManager.togglePreset();
          setToast(`已切换布局预设：${next.preset}（3D视口占比 ${(getRealViewportMetrics().viewportAreaRatio * 100).toFixed(1)}%）`);
        }
        else if (act === 'story-play') startStoryRehearsal();
        else if (act === 'story-stop') stopStoryRehearsal();
        else if (act === 'story-skip') {
          storyRunner.skip();
          lastStoryRunnerSnapshot = storyRunner.getSnapshot();
          renderPanels();
        }
        else if (act === 'gizmo-view') setGizmoMode(GIZMO_MODES.VIEW);
        else if (act === 'gizmo-translate') setGizmoMode(GIZMO_MODES.TRANSLATE);
        else if (act === 'gizmo-rotate') setGizmoMode(GIZMO_MODES.ROTATE);
        else if (act === 'gizmo-scale') setGizmoMode(GIZMO_MODES.SCALE);
        else if (act === 'toggle-space') {
          flags.gizmoSpace = flags.gizmoSpace === GIZMO_SPACES.WORLD ? GIZMO_SPACES.LOCAL : GIZMO_SPACES.WORLD;
          renderTopbar();
        } else if (act === 'toggle-snap') {
          flags.snapEnabled = !flags.snapEnabled;
          renderTopbar();
        } else if (act === 'toggle-collider') {
          flags.showColliderOverlay = !flags.showColliderOverlay;
          renderTopbar();
        } else if (act === 'toggle-walkable') {
          flags.showWalkableOverlay = !flags.showWalkableOverlay;
          renderTopbar();
        } else if (act === 'focus') {
          viewport.focusSelected(false);
          setToast('已 F 键聚焦选中目标');
        } else if (act === 'undo') {
          const lbl = commandStack.undo();
          if (lbl) setToast(`已撤销：${lbl}`);
          renderPanels();
        } else if (act === 'redo') {
          const lbl = commandStack.redo();
          if (lbl) setToast(`已重做：${lbl}`);
          renderPanels();
        } else if (act === 'save') {
          triggerSaveCurrent();
        } else if (act === 'hide') {
          setVisible(false);
        }
      });
    });
  }

  function renderLeftPane() {
    if (activeTab === 'story') {
      renderStoryLeftPane({
        container: leftEl,
        storyStage,
        onChanged(msg) {
          if (msg) setToast(msg);
          renderPanels();
        },
      });
      return;
    }

    if (activeTab === 'prefab') {
      leftEl.innerHTML = `
        <div class="ft-ed-panel-header"><span>Prefab 独立库</span><span>${prefabDefinitions.length} 项</span></div>
        <div id="ftEdPrefabList"></div>
      `;
      const listEl = leftEl.querySelector('#ftEdPrefabList');
      prefabDefinitions.forEach((def) => {
        const row = document.createElement('div');
        row.className = `ft-ed-tree-row ${def.id === activePrefabId ? 'selected' : ''}`;
        row.innerHTML = `<span>${def.name}</span><span style="color:#7c899b;font-size:10px;">${def.category}</span>`;
        row.addEventListener('click', () => {
          activePrefabId = def.id;
          viewport.focusSelected(true);
          renderPanels();
        });
        listEl.appendChild(row);
      });
      return;
    }

    const q = searchQuery.trim().toLowerCase();
    const filtered = sceneObjects.filter(
      (o) => !q || o.name.toLowerCase().includes(q) || o.id.toLowerCase().includes(q) || String(o.category).toLowerCase().includes(q)
    );
    const groups = new Map();
    filtered.forEach((o) => {
      const cat = String(o.category || 'other');
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat).push(o);
    });

    leftEl.innerHTML = `
      <div class="ft-ed-panel-header"><span>Hierarchy 层级树</span><span>${filtered.length}/${sceneObjects.length}</span></div>
      <input class="ft-ed-search" id="ftEdSearchInput" placeholder="搜索名称 / 类别..." value="${searchQuery.replace(/"/g, '&quot;')}" />
      <div id="ftEdTreeBody"></div>
    `;
    const searchInput = leftEl.querySelector('#ftEdSearchInput');
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      renderLeftPane();
    });

    const bodyEl = leftEl.querySelector('#ftEdTreeBody');
    for (const [cat, items] of groups.entries()) {
      const title = document.createElement('div');
      title.className = 'ft-ed-group-title';
      title.textContent = `${cat} (${items.length})`;
      bodyEl.appendChild(title);

      items.forEach((obj) => {
        const row = document.createElement('div');
        row.className = `ft-ed-tree-row ${obj.id === selectedObjectId ? 'selected' : ''}`;
        row.innerHTML = `
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${obj.name}</span>
          <span class="ft-ed-tree-actions">
            <button class="ft-ed-icon-btn ${obj.visible !== false ? 'on' : ''}" data-eye="1" title="显隐">${obj.visible !== false ? '显' : '隐'}</button>
            <button class="ft-ed-icon-btn ${obj.locked ? 'on' : ''}" data-lock="1" title="锁定">${obj.locked ? '锁' : '开'}</button>
          </span>
        `;
        row.addEventListener('click', (e) => {
          if (e.target.dataset.eye) {
            e.stopPropagation();
            obj.visible = obj.visible === false;
            syncObjectToExternalThree(obj);
            renderLeftPane();
            return;
          }
          if (e.target.dataset.lock) {
            e.stopPropagation();
            obj.locked = !obj.locked;
            renderLeftPane();
            return;
          }
          selectedObjectId = obj.id;
          renderPanels();
        });
        bodyEl.appendChild(row);
      });
    }
  }

  function makeVec3InputHtml(prefix, label, vec) {
    return `
      <div class="ft-ed-vec3">
        <label>${label}</label>
        <input class="ft-ed-num" type="number" step="0.05" data-vec="${prefix}" data-axis="0" value="${Number(vec[0]).toFixed(2)}" />
        <input class="ft-ed-num" type="number" step="0.05" data-vec="${prefix}" data-axis="1" value="${Number(vec[1]).toFixed(2)}" />
        <input class="ft-ed-num" type="number" step="0.05" data-vec="${prefix}" data-axis="2" value="${Number(vec[2]).toFixed(2)}" />
      </div>
    `;
  }

  function renderInspector() {
    if (activeTab === 'story') {
      renderStoryInspector({
        container: rightEl,
        storyStage,
        pickModeActive: storyPickModeActive,
        onTogglePickMode() {
          storyPickModeActive = !storyPickModeActive;
          setToast(storyPickModeActive ? '📍 场景拾点已激活：请在 3D 视口地面点击目标坐标' : '已取消场景拾点');
          renderPanels();
        },
        onSaveStory: () => triggerSaveCurrent(),
        onCopyJson: async () => {
          const res = await saveBridge.copyJsonToClipboard(storyStage.serializeActiveStoryJson(true));
          setToast(res.copied ? 'Story JSON 已复制到剪贴板' : '剪贴板受限，请点导出文件');
        },
        onExportJson: () => {
          const st = storyStage.getActiveStory();
          saveBridge.downloadJsonFile(`${st?.id || 'story'}.story.json`, storyStage.serializeActiveStoryJson(true));
          setToast(`已导出 ${st?.id || 'story'}.story.json`);
        },
        onChanged(msg) {
          if (msg) setToast(msg);
          renderPanels();
        },
      });
      return;
    }

    if (activeTab === 'prefab') {
      const stage = getActivePrefabStage();
      if (!stage) {
        rightEl.innerHTML = '<div class="ft-ed-panel-header"><span>FTInspector (Prefab)</span></div>';
        return;
      }
      const def = stage.getDefinition();
      const preview = stage.getPreviewOptions();
      const valRes = stage.validate();

      rightEl.innerHTML = `
        <div class="ft-ed-panel-header">
          <span>FTInspector · Prefab 舞台</span>
          <span class="${valRes.valid ? 'ft-ed-badge-ok' : 'ft-ed-badge-err'}">${valRes.valid ? 'Validator PASS' : 'Validator ERR'}</span>
        </div>
        <div class="ft-ed-section">
          <div class="ft-ed-section-title">
            <span>Visual Transform（任意朝向零锁定）</span>
            <button class="ft-ed-btn" data-act="reset-prefab-trs">Reset</button>
          </div>
          ${makeVec3InputHtml('p_off', 'Offset m', def.visual.offset)}
          ${makeVec3InputHtml('p_rot', 'Rot °', def.visual.rotationDeg)}
          ${makeVec3InputHtml('p_scl', 'Scale', def.visual.scale)}
        </div>
        <div class="ft-ed-section">
          <div class="ft-ed-section-title"><span>主角右手实时试握预览</span></div>
          <div class="ft-ed-row">
            <label><input type="checkbox" id="chkRightHand" ${preview.showRightHandPreview ? 'checked' : ''} /> 挂载原点右手参考模型</label>
          </div>
          <div class="ft-ed-row" style="justify-content:flex-start;gap:5px;">
            <button class="ft-ed-btn ${preview.rightHandPose === RIGHT_HAND_PREVIEW_POSES.IDLE ? 'active' : ''}" data-pose="idle">Idle 待机</button>
            <button class="ft-ed-btn ${preview.rightHandPose === RIGHT_HAND_PREVIEW_POSES.ATTACK ? 'active' : ''}" data-pose="attack">Attack 挥砍</button>
            <button class="ft-ed-btn ${preview.rightHandPose === RIGHT_HAND_PREVIEW_POSES.ROLL ? 'active' : ''}" data-pose="roll">Roll 翻滚</button>
          </div>
          <div class="ft-ed-row" style="margin-top:6px;">
            <label><input type="checkbox" id="chkFallbackOverlay" ${preview.showFallbackOverlay ? 'checked' : ''} /> 商资/无商资程序化回退叠层对比</label>
          </div>
          <div class="ft-ed-row">
            <label><input type="checkbox" id="chkPrefabCollider" ${preview.showColliderWireframes ? 'checked' : ''} /> 显示绿色 Collider 线框</label>
          </div>
        </div>
        <div class="ft-ed-section">
          <div class="ft-ed-section-title">
            <span>Colliders (${def.colliders.length})</span>
            <button class="ft-ed-btn" data-act="add-prefab-box">+ Box</button>
          </div>
          ${def.colliders
            .map(
              (c, idx) => `
            <div class="ft-ed-collider-card">
              <div class="ft-ed-row">
                <strong style="color:#6ee7b7;">#${idx} ${c.type}</strong>
                <button class="ft-ed-icon-btn" data-del-pcol="${idx}">删</button>
              </div>
              <div style="font-size:10px;color:#94a3b8;">offset: [${(c.offset || [0, 0, 0]).join(', ')}] · size: [${(c.size || [c.radius || 0.5]).join(', ')}]</div>
            </div>
          `
            )
            .join('')}
        </div>
        <div class="ft-ed-section">
          <div class="ft-ed-section-title"><span>JSON 单一真源写回</span></div>
          <div class="ft-ed-row" style="justify-content:flex-start;gap:6px;">
            <button class="ft-ed-btn amber" data-act="save-prefab">Ctrl+S 保存</button>
            <button class="ft-ed-btn" data-act="copy-prefab-json">复制 JSON</button>
            <button class="ft-ed-btn" data-act="export-prefab-json">导出文件</button>
          </div>
        </div>
      `;

      rightEl.querySelectorAll('input[data-vec]').forEach((inp) => {
        inp.addEventListener('change', () => {
          const vecKey = inp.dataset.vec;
          const axis = Number(inp.dataset.axis);
          const val = Number(inp.value);
          if (!Number.isFinite(val)) return;
          const cur = stage.getDefinition().visual;
          if (vecKey === 'p_off') {
            const next = [...cur.offset];
            next[axis] = val;
            stage.setVisualTransform({ offset: next });
          } else if (vecKey === 'p_rot') {
            const next = [...cur.rotationDeg];
            next[axis] = val;
            stage.setVisualTransform({ rotationDeg: next });
          } else if (vecKey === 'p_scl') {
            const next = [...cur.scale];
            next[axis] = val;
            stage.setVisualTransform({ scale: next });
          }
          setToast(`已更新 Prefab ${def.id} 自由变换`);
          renderInspector();
        });
      });

      rightEl.querySelector('[data-act="reset-prefab-trs"]')?.addEventListener('click', () => {
        stage.setVisualTransform({ offset: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] });
        renderInspector();
      });
      rightEl.querySelector('#chkRightHand')?.addEventListener('change', (e) => {
        stage.setPreviewOptions({ showRightHandPreview: e.target.checked });
        renderInspector();
      });
      rightEl.querySelectorAll('button[data-pose]').forEach((b) => {
        b.addEventListener('click', () => {
          stage.setPreviewOptions({ showRightHandPreview: true, rightHandPose: b.dataset.pose });
          setToast(`右手试握姿态切换为 ${b.dataset.pose}`);
          renderInspector();
        });
      });
      rightEl.querySelector('#chkFallbackOverlay')?.addEventListener('change', (e) => {
        stage.setPreviewOptions({ showFallbackOverlay: e.target.checked });
        renderInspector();
      });
      rightEl.querySelector('#chkPrefabCollider')?.addEventListener('change', (e) => {
        stage.setPreviewOptions({ showColliderWireframes: e.target.checked });
      });
      rightEl.querySelector('[data-act="add-prefab-box"]')?.addEventListener('click', () => {
        stage.addCollider({ type: COLLIDER_TYPES.BOX, offset: [0, 0.3, 0], size: [0.3, 0.3, 0.3] });
        renderInspector();
      });
      rightEl.querySelectorAll('button[data-del-pcol]').forEach((b) => {
        b.addEventListener('click', () => {
          stage.removeCollider(Number(b.dataset.delPcol));
          renderInspector();
        });
      });
      rightEl.querySelector('[data-act="save-prefab"]')?.addEventListener('click', () => triggerSaveCurrent());
      rightEl.querySelector('[data-act="copy-prefab-json"]')?.addEventListener('click', async () => {
        const res = await saveBridge.copyJsonToClipboard(stage.serializeToJson(true));
        setToast(res.copied ? 'Prefab JSON 已复制到剪贴板' : '剪贴板受限，请点导出文件');
      });
      rightEl.querySelector('[data-act="export-prefab-json"]')?.addEventListener('click', () => {
        saveBridge.downloadJsonFile(`${def.id}.prefab.json`, stage.serializeToJson(true));
        setToast(`已触发导出 ${def.id}.prefab.json`);
      });
      return;
    }

    // Scene 模式 FTInspector
    const obj = getSelectedObject();
    if (!obj) {
      rightEl.innerHTML = `
        <div class="ft-ed-panel-header"><span>FTInspector</span></div>
        <div class="ft-ed-section" style="color:#94a3b8;">左键点选场景物体或在左侧 Hierarchy 选择对象以检查属性。</div>
      `;
      return;
    }

    const mat = obj.material || { baseColorHex: '#778899', roughness: 0.7, metalness: 0.2, doubleSided: false };
    rightEl.innerHTML = `
      <div class="ft-ed-panel-header">
        <span>FTInspector · ${obj.name}</span>
        <span style="color:#94a3b8;font-size:10px;">${obj.category}</span>
      </div>
      <div class="ft-ed-section">
        <div class="ft-ed-section-title">
          <span>Transform</span>
          <button class="ft-ed-btn" data-act="reset-trs">Reset</button>
        </div>
        ${makeVec3InputHtml('s_pos', 'Pos m', obj.transform.position)}
        ${makeVec3InputHtml('s_rot', 'Rot °', obj.transform.rotationDeg)}
        ${makeVec3InputHtml('s_scl', 'Scale', obj.transform.scale)}
      </div>
      <div class="ft-ed-section">
        <div class="ft-ed-section-title"><span>Material PBR</span></div>
        <div class="ft-ed-row">
          <span>Roughness</span>
          <input class="ft-ed-num" style="width:90px;" type="number" step="0.05" min="0" max="1" id="inpRough" value="${mat.roughness}" />
        </div>
        <div class="ft-ed-row">
          <span>Metalness</span>
          <input class="ft-ed-num" style="width:90px;" type="number" step="0.05" min="0" max="1" id="inpMetal" value="${mat.metalness}" />
        </div>
        <div class="ft-ed-row">
          <label><input type="checkbox" id="chkDoubleSide" ${mat.doubleSided ? 'checked' : ''} /> DoubleSided 双面防破面</label>
        </div>
      </div>
      ${
        obj.light
          ? `
        <div class="ft-ed-section">
          <div class="ft-ed-section-title"><span>Light 参数</span></div>
          <div class="ft-ed-row">
            <span>Intensity</span>
            <input class="ft-ed-num" style="width:90px;" type="number" step="0.1" min="0" max="20" id="inpLightInt" value="${obj.light.intensity}" />
          </div>
          <div class="ft-ed-row">
            <span>Range (m)</span>
            <input class="ft-ed-num" style="width:90px;" type="number" step="1" min="1" max="200" id="inpLightRange" value="${obj.light.range}" />
          </div>
        </div>
      `
          : ''
      }
      <div class="ft-ed-section">
        <div class="ft-ed-section-title">
          <span>Colliders & Walkable (${(obj.colliders || []).length})</span>
          <button class="ft-ed-btn green" data-act="add-scene-box">+ 绿框 Box</button>
        </div>
        ${(obj.colliders || [])
          .map(
            (c, idx) => `
          <div class="ft-ed-collider-card">
            <div class="ft-ed-row">
              <strong style="color:${c.type === COLLIDER_TYPES.WALKABLE_PLATFORM ? '#38bdf8' : '#6ee7b7'};">#${idx} ${c.type}</strong>
              <button class="ft-ed-icon-btn" data-del-scol="${idx}">删</button>
            </div>
            ${
              c.size
                ? `
              <div class="ft-ed-vec3">
                <label>Size</label>
                <input class="ft-ed-num" type="number" step="0.1" data-scol="${idx}" data-saxis="0" value="${c.size[0]}" />
                <input class="ft-ed-num" type="number" step="0.1" data-scol="${idx}" data-saxis="1" value="${c.size[1]}" />
                <input class="ft-ed-num" type="number" step="0.1" data-scol="${idx}" data-saxis="2" value="${c.size[2]}" />
              </div>
            `
                : `<div style="font-size:10px;color:#94a3b8;">radius=${c.radius}m · height=${c.height}m</div>`
            }
          </div>
        `
          )
          .join('')}
      </div>
    `;

    rightEl.querySelectorAll('input[data-vec]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const vecKey = inp.dataset.vec;
        const axis = Number(inp.dataset.axis);
        const val = Number(inp.value);
        if (!Number.isFinite(val)) return;
        const next = structuredClone(obj.transform);
        if (vecKey === 's_pos') next.position[axis] = val;
        else if (vecKey === 's_rot') next.rotationDeg[axis] = val;
        else if (vecKey === 's_scl') next.scale[axis] = Math.abs(val) < 0.01 ? 0.01 : val;
        applyObjectTransformWithUndo(obj, next, `Edit ${obj.name}`);
      });
    });

    rightEl.querySelector('[data-act="reset-trs"]')?.addEventListener('click', () => {
      applyObjectTransformWithUndo(
        obj,
        { position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
        `Reset ${obj.name}`
      );
    });
    rightEl.querySelector('#inpRough')?.addEventListener('change', (e) => {
      obj.material.roughness = Math.min(1, Math.max(0, Number(e.target.value) || 0));
      syncObjectToExternalThree(obj);
    });
    rightEl.querySelector('#inpMetal')?.addEventListener('change', (e) => {
      obj.material.metalness = Math.min(1, Math.max(0, Number(e.target.value) || 0));
      syncObjectToExternalThree(obj);
    });
    rightEl.querySelector('#chkDoubleSide')?.addEventListener('change', (e) => {
      obj.material.doubleSided = e.target.checked;
      syncObjectToExternalThree(obj);
    });
    rightEl.querySelector('#inpLightInt')?.addEventListener('change', (e) => {
      if (obj.light) obj.light.intensity = Math.max(0, Number(e.target.value) || 0);
    });
    rightEl.querySelector('#inpLightRange')?.addEventListener('change', (e) => {
      if (obj.light) obj.light.range = Math.max(1, Number(e.target.value) || 1);
    });
    rightEl.querySelector('[data-act="add-scene-box"]')?.addEventListener('click', () => {
      obj.colliders = obj.colliders || [];
      obj.colliders.push({ type: COLLIDER_TYPES.BOX, offset: [0, 0.5, 0], size: [1.0, 1.0, 1.0] });
      renderInspector();
    });
    rightEl.querySelectorAll('button[data-del-scol]').forEach((b) => {
      b.addEventListener('click', () => {
        obj.colliders.splice(Number(b.dataset.delScol), 1);
        renderInspector();
      });
    });
    rightEl.querySelectorAll('input[data-scol]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const idx = Number(inp.dataset.scol);
        const axis = Number(inp.dataset.saxis);
        const val = Math.max(0.05, Number(inp.value) || 0.1);
        if (obj.colliders[idx]?.size) {
          obj.colliders[idx].size[axis] = val;
        }
      });
    });
  }

  function renderStoryStreamAndSubtitle() {
    const isStoryTab = activeTab === 'story';
    storyStreamEl.classList.toggle('show', isStoryTab);
    if (isStoryTab) {
      renderStoryCardStream({
        container: storyStreamEl,
        storyStage,
        runnerSnapshot: lastStoryRunnerSnapshot,
        onChanged(msg) {
          if (msg) setToast(msg);
          renderPanels();
        },
        onPlayFromStep(idx) {
          startStoryRehearsal(idx);
        },
      });
    }

    const activeDlgs = isStoryTab ? lastStoryRunnerSnapshot?.activeDialogues || [] : [];
    if (activeDlgs.length > 0) {
      const dlg = activeDlgs[activeDlgs.length - 1];
      subtitleEl.innerHTML = `<strong style="color:#facc15;">${dlg.speaker || dlg.actor || '旁白'}：</strong>${dlg.text}`;
      subtitleEl.classList.add('show');
    } else {
      subtitleEl.classList.remove('show');
    }
  }

  function renderPanels() {
    vpBadgeEl.textContent =
      activeTab === 'prefab'
        ? 'Prefab 舞台 · 1m 网格 · Three.js +X红/+Y绿/-Z蓝前（自由朝向零锁定）'
        : activeTab === 'story'
          ? storyPickModeActive
            ? '📍 场景拾点模式：点击 3D 地面自动填入 [x, 0, z]'
            : 'Story 试演舞台 · B04 诊所 / 东村口障碍墙 · 绿线=ai-kit A* 绕墙路径'
          : `Scene 视图 · ${flags.gizmoMode.toUpperCase()} (${flags.gizmoSpace}) · 绿框=${flags.showColliderOverlay ? '开' : '关'}`;
    renderTopbar();
    renderLeftPane();
    renderInspector();
    renderStoryStreamAndSubtitle();
    toastEl.textContent = statusToast;
  }

  function setTab(nextTab) {
    activeTab = nextTab === 'prefab' || nextTab === 'story' ? nextTab : 'scene';
    if (activeTab !== 'story') storyPickModeActive = false;
    if (activeTab === 'prefab' || activeTab === 'story') {
      viewport.focusSelected(true);
    }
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

  // 轻量 QA 诊断探针（与宿主 commandBridge 无缝双向合并，严禁覆盖冲掉宿主命令桥方法）
  const qaProbe = {
    version: versionLabel,
    getObjects: () => sceneObjects.map((o) => ({ id: o.id, name: o.name, category: o.category, visible: o.visible })),
    getSelected: () => getSelectedObject(),
    selectById(id) {
      selectedObjectId = id;
      if (hostCommandBridge && typeof hostCommandBridge.select === 'function') {
        hostCommandBridge.select(id);
      }
      renderPanels();
      return getSelectedObject();
    },
    select(id) {
      selectedObjectId = id;
      const bridgeRes = hostCommandBridge && typeof hostCommandBridge.select === 'function'
        ? hostCommandBridge.select(id)
        : null;
      renderPanels();
      return bridgeRes || { selected: selectedObjectId, entity: getSelectedObject() };
    },
    getLayoutState: () => layoutManager.getState(),
    getViewportMetrics: () => getRealViewportMetrics(),
    setLayout(preset) {
      const next = layoutManager.setPreset(preset);
      if (hostCommandBridge && typeof hostCommandBridge.setLayout === 'function') {
        hostCommandBridge.setLayout(next.preset);
      }
      applyLayoutToDom(next);
      return next;
    },
    toggleLayout() {
      const next = layoutManager.togglePreset();
      if (hostCommandBridge && typeof hostCommandBridge.setLayout === 'function') {
        hostCommandBridge.setLayout(next.preset);
      }
      applyLayoutToDom(next);
      return next;
    },
    focusSelected(immediate = true) {
      const res = viewport.focusSelected(immediate);
      viewport.stepAndRender(1 / 60);
      return res;
    },
    setTab(tab) {
      setTab(tab);
      viewport.stepAndRender(1 / 60);
      return activeTab;
    },
    setGizmoMode(mode) {
      setGizmoMode(mode);
      viewport.stepAndRender(1 / 60);
      return flags.gizmoMode;
    },
    setColliderOverlay(on) {
      flags.showColliderOverlay = Boolean(on);
      renderPanels();
      viewport.stepAndRender(1 / 60);
    },
    setWalkableOverlay(on) {
      flags.showWalkableOverlay = Boolean(on);
      renderPanels();
      viewport.stepAndRender(1 / 60);
    },
    selectPrefab(id) {
      if (prefabStagesById.has(id)) {
        activePrefabId = id;
        viewport.focusSelected(true);
        renderPanels();
        viewport.stepAndRender(1 / 60);
      }
      return getActivePrefabStage()?.getDefinition() || null;
    },
    setRightHandPreview(enabled, pose = RIGHT_HAND_PREVIEW_POSES.IDLE) {
      const stage = getActivePrefabStage();
      if (!stage) return null;
      const out = stage.setPreviewOptions({ showRightHandPreview: enabled, rightHandPose: pose });
      renderPanels();
      viewport.stepAndRender(0.22);
      return out;
    },
    setFallbackOverlay(enabled) {
      const stage = getActivePrefabStage();
      if (!stage) return null;
      const out = stage.setPreviewOptions({ showFallbackOverlay: enabled });
      renderPanels();
      viewport.stepAndRender(1 / 60);
      return out;
    },
    setPrefabVisualTransform(patch) {
      const stage = getActivePrefabStage();
      if (!stage) return null;
      const out = stage.setVisualTransform(patch);
      renderPanels();
      viewport.stepAndRender(1 / 60);
      return out;
    },
    undo() {
      const lbl = commandStack.undo();
      renderPanels();
      return lbl;
    },
    redo() {
      const lbl = commandStack.redo();
      renderPanels();
      return lbl;
    },
    exportPrefabJson: () => getActivePrefabStage()?.serializeToJson(true) || null,
    // Story 轻量剧情编辑器探针扩展
    getStoryState: () => ({
      selection: storyStage.getSelection(),
      activeStory: storyStage.getActiveStory(),
      validation: storyStage.validateActiveStory(),
      pickModeActive: storyPickModeActive,
    }),
    selectStory(storyId) {
      const ok = storyStage.selectStory(storyId);
      renderPanels();
      return ok;
    },
    selectStoryStep(stepIndex, subTrackIndex = 0) {
      const sel = storyStage.selectStep(stepIndex, subTrackIndex);
      renderPanels();
      viewport.stepAndRender(1 / 60);
      return sel;
    },
    insertStoryStep(stepTypeOrObj, idx = null) {
      const insertedIdx = storyStage.insertStep(stepTypeOrObj, idx);
      renderPanels();
      return insertedIdx;
    },
    simulateStoryGroundPick(xyz, subTrackIndex = null) {
      const sel = storyStage.getSelection();
      const ok = storyStage.setActorMoveTargetPoint(sel.selectedStepIndex, xyz, subTrackIndex);
      storyPickModeActive = false;
      renderPanels();
      viewport.stepAndRender(1 / 60);
      return ok;
    },
    playStoryFromCurrentStep(stepIndex = null) {
      const snap = startStoryRehearsal(stepIndex);
      viewport.stepAndRender(1 / 60);
      return snap;
    },
    stopStoryRehearsal() {
      stopStoryRehearsal();
      viewport.stepAndRender(1 / 60);
    },
    stepStoryRehearsal(totalSeconds = 1.0, stepDt = 0.05) {
      const steps = Math.max(1, Math.round(totalSeconds / stepDt));
      for (let i = 0; i < steps; i += 1) {
        lastStoryRunnerSnapshot = storyRunner.step(stepDt);
      }
      renderStoryStreamAndSubtitle();
      renderTopbar();
      viewport.stepAndRender(1 / 60);
      return {
        runner: lastStoryRunnerSnapshot,
        actors: structuredClone(storyActors),
        activePaths: storyWorldAdapter.getActivePaths(),
      };
    },
    getStoryRunnerSnapshot: () => storyRunner.getSnapshot(),
    exportStoryJson: () => storyStage.serializeActiveStoryJson(true),
    getDiagnostics: () => ({
      version: versionLabel,
      activeTab,
      visible,
      selectedObjectId,
      activePrefabId,
      layout: layoutManager.getState(),
      viewportMetrics: getRealViewportMetrics(),
      flags: { ...flags },
      history: commandStack.getHistorySummary(),
      prefabValidation: getActivePrefabStage()?.validate() || null,
      prefabPreview: getActivePrefabStage()?.getPreviewOptions() || null,
      storyValidation: storyStage.validateActiveStory(),
      storySelection: storyStage.getSelection(),
      storyRunner: storyRunner.getSnapshot(),
      commandBridgeDiagnostics:
        hostCommandBridge && typeof hostCommandBridge.getDiagnostics === 'function'
          ? hostCommandBridge.getDiagnostics()
          : null,
    }),
  };

  // 与宿主 commandBridge / 既有 window.__ftEditor 合并挂载（不冲掉宿主命令桥方法，保持双向同步）
  const previousWindowBridge =
    typeof window !== 'undefined' &&
    options.preserveHostBridge !== false &&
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
          applyLayoutToDom(next);
          return next;
        },
        select(id) {
          selectedObjectId = id;
          const res = typeof baseBridge.select === 'function' && baseBridge !== qaProbe
            ? baseBridge.select(id)
            : { selected: selectedObjectId, entity: getSelectedObject() };
          renderPanels();
          return res;
        },
      })
    : qaProbe;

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
      viewport.dispose();
      root.remove();
      if (typeof window !== 'undefined' && window.__ftEditor === mergedEditorProbe) {
        if (previousWindowBridge) window.__ftEditor = previousWindowBridge;
        else delete window.__ftEditor;
      }
    },
  };
}
