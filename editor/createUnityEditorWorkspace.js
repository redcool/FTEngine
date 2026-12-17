// createUnityEditorWorkspace.js — Unity 风格 FTEditor 完整闭环工作台装配器（FTEngine v0.6.0.0 · 决策 #84 B1 · <= 230L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 统一编排：顶部 Play/Pause/Next Frame/Colliders 工具栏 + 左侧独立 Outliner + 右侧独立 Inspector + 暂停 3D 点选拾取与 BoxHelper + 物理碰撞体线框，100% 双向实时同步且 4 轮挂载/销毁严格 +0/+0/+0 GPU。

import { createEditorTransportBar } from './EditorTransportBar.js';
import { createPhysicsColliderWireframeOverlay } from './PhysicsColliderWireframeOverlay.js';
import { createSceneGraphOutlinerPanel } from './SceneGraphOutlinerPanel.js';
import { createObjectInspectorPanel } from './ObjectInspectorPanel.js';
import { createViewportObjectPicker } from './ViewportObjectPicker.js';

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
  documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  initialPaused = false,
  initialCollidersVisible = false,
  initialOutlinerOpen = true,
  initialInspectorOpen = true,
  inspectorTopOffsetPx = 50,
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

  const colliderWireframe = createPhysicsColliderWireframeOverlay({
    THREE,
    scene: threeScene,
    physicsWorld,
    extraColliders,
    initialEnabled: initialCollidersVisible,
  });

  function syncSelection(obj, { fromPicker = false } = {}) {
    selectedObject = obj || null;
    if (!fromPicker) viewportPicker.setSelectedObject(selectedObject, { notify: false });
    outlinerPanel.setSelectedObject(selectedObject);
    inspectorPanel.setSelectedObject(selectedObject);
    if (selectedObject && !inspectorPanel.visible) {
      inspectorPanel.setVisible(true);
      transportBar.setPanelStates({ inspector: true });
    }
    if (typeof onSelectObject === 'function') onSelectObject(selectedObject);
    return selectedObject;
  }

  function handleFocusObject(obj) {
    const target = obj || selectedObject;
    if (!target) return false;
    if (typeof onFocusObject === 'function') {
      onFocusObject(target);
      return true;
    }
    if (THREE?.Box3 && threeCamera && target.position) {
      const box = new THREE.Box3().setFromObject(target);
      const center = box.isEmpty() ? target.position.clone() : box.getCenter(new THREE.Vector3());
      const size = box.isEmpty() ? new THREE.Vector3(2, 2, 2) : box.getSize(new THREE.Vector3());
      const dist = Math.max(3.2, size.length() * 1.35);
      const offset = threeCamera.position.clone().sub(center);
      if (offset.lengthSq() < 0.01) offset.set(1, 0.7, 1);
      offset.normalize().multiplyScalar(dist);
      threeCamera.position.copy(center).add(offset);
      threeCamera.lookAt(center);
      return true;
    }
    return false;
  }

  const transportBar = createEditorTransportBar({
    documentObj,
    fixedStepSeconds,
    initialPaused,
    initialCollidersVisible,
    initialOutlinerOpen,
    initialInspectorOpen,
    onPauseChange: (isPaused) => {
      if (typeof onPauseChange === 'function') onPauseChange(isPaused);
    },
    onStepFrame: (dt, frame) => {
      if (colliderWireframe.enabled) colliderWireframe.refresh();
      viewportPicker.updateHighlight();
      if (typeof onStepFrame === 'function') onStepFrame(dt, frame);
    },
    onToggleColliders: (next) => {
      const stats = colliderWireframe.setEnabled(next);
      transportBar.setColliderCount(stats.colliderCount);
    },
    onToggleOutliner: (next) => outlinerPanel.setVisible(next),
    onToggleInspector: (next) => inspectorPanel.setVisible(next),
  });

  const outlinerPanel = createSceneGraphOutlinerPanel({
    documentObj,
    windowObj,
    threeScene,
    sceneGraphWorld,
    initialVisible: initialOutlinerOpen,
    onSelectObject: (obj) => syncSelection(obj),
    onFocusObject: (obj) => handleFocusObject(obj),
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
    onPropertyChanged: (obj, field) => {
      viewportPicker.updateHighlight();
      if (field === 'name' || field === 'visible') outlinerPanel.refresh();
      if (field === 'collider.enabled' && colliderWireframe.enabled) {
        const stats = colliderWireframe.refresh();
        transportBar.setColliderCount(stats.colliderCount);
      }
    },
    onTogglePbrMode,
    onClose: () => transportBar.setPanelStates({ inspector: false }),
  });

  const viewportPicker = createViewportObjectPicker({
    THREE,
    scene: threeScene,
    camera: threeCamera,
    canvas,
    isPickingAllowed: () => transportBar.paused || transportBar.pickMode,
    onSelectObject: (obj) => syncSelection(obj, { fromPicker: true }),
  });

  function mount(hostContainer = null) {
    if (mounted || disposed || !documentObj) return false;
    const host = hostContainer || container || documentObj.body;
    if (!host) return false;
    transportBar.mount(host);
    outlinerPanel.mount(host);
    inspectorPanel.mount(host);
    const stats = colliderWireframe.refresh();
    transportBar.setColliderCount(stats.colliderCount);
    mounted = true;
    return true;
  }

  function updateVisuals() {
    if (disposed) return;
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
