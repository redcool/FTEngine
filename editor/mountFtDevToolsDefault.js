// mountFtDevToolsDefault.js — FTEditor 2.0 非发布态默认常驻极简入口（默认不挡视野 + Pause 自动开面板 + F1 直开 Render & Lighting，FTEngine v0.6.7.0 · <= 280L）。
// 架构红线（R2/R6/R7/0 KB 剥离）：
//   1. 严格位于 FTEngine/editor/ 内，正式发包（WebBundlePackager --release）物理剥离至 0 B，零运行期残留；
//   2. 彻底废除历史遗留假小三角 Transform SSOT 抽屉，全部能力统一收归 Unity 风格顶栏 + 可缩放/可折叠 Render & Lighting / Outliner / Inspector / FT Statistics；
//   3. 默认极简不挡视野（Outliner/Inspector 默认隐藏，FT Statistics 默认折叠），点击 Pause 自动展开 Outliner + Inspector，点击 Play 自动收起；
//   4. 4 轮挂载/销毁严格清除全部 DOM 节点、事件监听与 GPU 线框/包围盒资源（+0/+0/+0）。

import { createFtConsoleCommandRouter } from '../profiler/FtConsoleCommandRouter.js';
import { createFtStatisticsOverlay } from '../profiler/FtStatisticsOverlay.js';
import { createRenderDebugInspectorPanel } from './RenderDebugInspectorPanel.js';
import { createEditorPanelWindowManager } from './EditorPanelWindowManager.js';
import { createUnityEditorWorkspace } from './createUnityEditorWorkspace.js';
import { createFtEngineMcpBridge, shouldAutoEnableMcpBridge } from './FtEngineMcpBridge.js';

function detectNonReleaseHost(locationObj) {
  if (!locationObj) return true;
  const search = String(locationObj.search || '');
  if (/[?&]release=1\b/i.test(search)) return false;
  const host = String(locationObj.hostname || '').toLowerCase();
  return !host || host === '127.0.0.1' || host === 'localhost' || host === '::1' || host.endsWith('.local');
}

/**
 * 非发布态默认常驻挂载 FTEditor 2.0（极简顶栏 + Render & Lighting + FT Statistics + UE 指令台）。
 */
export function mountFtDevToolsDefault(options = {}) {
  const locationObj = options.locationObj ?? (typeof globalThis.location !== 'undefined' ? globalThis.location : null);
  const winObj = options.windowObj ?? (typeof globalThis.window !== 'undefined' ? globalThis.window : null);
  const docObj = options.documentObj ?? (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  const isRelease = options.isRelease === true || options.isDev === false || (!('isDev' in options) && !detectNonReleaseHost(locationObj));

  if (isRelease) {
    return {
      isDev: false, isRelease: true, mounted: false, drawerOpen: false,
      toggle: () => false, setDrawerOpen: () => false,
      execCommand: () => ({ ok: false, message: 'release_mode_stripped' }),
      dispose: () => {},
    };
  }

  const consoleRouter = options.consoleRouter || createFtConsoleCommandRouter();
  const hasUnityScene = Boolean(options.threeScene || options.enableUnityWorkspace === true);
  let unityWorkspace = null;
  let standaloneWinMgr = null;

  const statisticsOverlay = options.statisticsOverlay || createFtStatisticsOverlay({
    title: options.statisticsTitle || 'FT Statistics · v0.8.1.0',
    initialStatView: options.initialStatView || 'all',
    initialAutoCollapsed: options.initialAutoCollapsed ?? true,
    consoleRouter,
    onLayoutChange: () => { unityWorkspace?.windowManager?.syncNonOverlappingDock('inspector', 'statistics', { gapPx: 8, fallbackTopPx: 74 }); },
  });

  const initialRenderOpen = Boolean(options.initialDrawerOpen || options.initialRenderDebugOpen);
  const renderInspector = options.renderDebugInspector || createRenderDebugInspectorPanel({
    documentObj: docObj,
    pipeline: options.pipeline || null,
    renderDebugBridge: options.renderDebugBridge || null,
    scene: options.threeScene || null,
    renderer: options.renderer || null,
    skyAndProbes: options.skyAndProbes || null,
    pbrAdapter: options.pbrAdapter || null,
    sunLight: options.sunLight || null,
    hemiLight: options.hemiLight || null,
    ambientLight: options.ambientLight || null,
    initialState: options.initialPbrState || {},
    visible: initialRenderOpen,
    onTogglePbrMode: (mode) => statisticsOverlay.execCommand(`r.PbrMode ${mode}`),
    onExecCommand: (cmd) => statisticsOverlay.execCommand(cmd),
    onClose: () => {
      drawerOpen = false;
      applyCapsuleState();
      unityWorkspace?.transportBar?.setPanelStates({ renderDebug: false });
    },
  });

  const sceneGraphWorld = options.sceneGraphWorld || null;
  const pbrAdapter = options.pbrAdapter || null;
  unityWorkspace = hasUnityScene
    ? createUnityEditorWorkspace({
        THREE: options.THREE || null,
        threeScene: options.threeScene || null,
        threeCamera: options.threeCamera || null,
        canvas: options.canvas || null,
        sceneGraphWorld,
        physicsWorld: options.physicsWorld || null,
        extraColliders: options.extraColliders || null,
        pbrAdapter,
        pipeline: options.pipeline || null,
        skyAndProbes: options.skyAndProbes || null,
        sunLight: options.sunLight || null,
        hemiLight: options.hemiLight || null,
        ambientLight: options.ambientLight || null,
        renderDebugInspector: renderInspector,
        consoleRouter,
        onExecCommand: (cmd) => statisticsOverlay.execCommand(cmd),
        timeManager: options.timeManager || null,
        dualWindowBridge: options.dualWindowBridge || null,
        dualWindowRole: options.dualWindowRole || null,
        dualWindowChannel: options.dualWindowChannel || 'ft-engine-dual-editor-v1',
        dualWindowSyncEndpoint: options.dualWindowSyncEndpoint || null,
        dualWindowSaveEndpoint: options.dualWindowSaveEndpoint || '/api/editor/save-json',
        documentObj: docObj,
        windowObj: winObj,
        initialPaused: Boolean(options.initialPaused),
        initialCollidersVisible: Boolean(options.initialCollidersVisible),
        initialOutlinerOpen: options.initialOutlinerOpen,
        initialInspectorOpen: options.initialInspectorOpen,
        initialRenderDebugOpen: initialRenderOpen,
        autoOpenPanelsOnPause: options.autoOpenPanelsOnPause ?? true,
        inspectorTopOffsetPx: options.inspectorTopOffsetPx ?? 68,
        autoMount: false,
        onPauseChange: options.onPauseChange || null,
        onStepFrame: options.onStepFrame || null,
        onSelectObject: options.onSelectObject || null,
        onFocusObject: options.onFocusObject || null,
        onTogglePbrMode: (mode) => statisticsOverlay.execCommand(`r.PbrMode ${mode}`),
      })
    : null;

  let capsuleEl = null;
  let drawerOpen = initialRenderOpen;
  let mounted = false;
  let disposed = false;

  function applyCapsuleState() {
    if (capsuleEl) capsuleEl.style.borderColor = drawerOpen ? '#34d399' : 'rgba(56, 189, 248, 0.55)';
  }

  function setDrawerOpen(nextOpen) {
    drawerOpen = Boolean(nextOpen);
    if (unityWorkspace) unityWorkspace.setRenderDebugOpen(drawerOpen);
    else {
      renderInspector.setVisible(drawerOpen);
      if (drawerOpen) standaloneWinMgr?.bringToFront('renderDebug');
    }
    applyCapsuleState();
    return drawerOpen;
  }

  function toggle() { return setDrawerOpen(!drawerOpen); }

  function onKeyDown(ev) {
    if (!ev) return;
    if (ev.key === 'F1') {
      ev.preventDefault?.();
      toggle();
    }
  }

  function syncNarrowViewportStack() {
    if (!docObj || !capsuleEl) return;
    const vw = Number(winObj?.innerWidth || 1280);
    const isNarrow = vw < 480;
    const statsEl = docObj.querySelector?.('[data-ft-statistics-overlay="1"]') || null;
    if (isNarrow) {
      Object.assign(capsuleEl.style, { top: '8px', left: '10px', padding: '4px 10px', fontSize: '10px' });
      if (statsEl) Object.assign(statsEl.style, { top: '38px', left: '10px', right: '10px', width: 'auto' });
    } else {
      Object.assign(capsuleEl.style, { top: '10px', left: '10px', padding: '5px 11px', fontSize: '11px' });
      if (statsEl) Object.assign(statsEl.style, { top: '10px', left: 'auto', right: '10px', width: '326px' });
    }
  }

  function mount(container = null) {
    if (mounted || disposed || !docObj) return false;
    const host = container || docObj.body;
    if (!host) return false;

    capsuleEl = docObj.createElement('button');
    capsuleEl.type = 'button';
    capsuleEl.setAttribute('data-ft-editor-capsule', '1');
    capsuleEl.textContent = unityWorkspace ? 'FTEditor [F1]' : 'FTEditor [F1] · Render · [`]';
    capsuleEl.title = '点击或按 F1 打开/收起 Render & Lighting 渲染与全局 FT_PBR 调试面板（按 ` 呼出 UE 控制台）';
    Object.assign(capsuleEl.style, {
      position: 'fixed', top: '10px', left: '10px', zIndex: '9992', padding: '5px 11px',
      borderRadius: '999px', background: 'rgba(11, 17, 29, 0.92)', color: '#38bdf8',
      border: '1px solid rgba(56, 189, 248, 0.55)', fontFamily: 'ui-monospace, Consolas, monospace',
      fontSize: '11px', fontWeight: '700', cursor: 'pointer', boxShadow: '0 4px 16px rgba(0,0,0,0.45)',
    });
    capsuleEl.addEventListener('click', toggle);
    host.appendChild(capsuleEl);

    statisticsOverlay.mount(host);
    if (unityWorkspace) {
      unityWorkspace.mount(host);
      if (statisticsOverlay.rootEl) {
        unityWorkspace.windowManager.registerPanel('statistics', statisticsOverlay.rootEl, {
          dragHandleEl: statisticsOverlay.headerEl, allowResize: true, allowCollapse: false, minWidth: 250, minHeight: 110,
        });
      }
      unityWorkspace.windowManager.syncNonOverlappingDock('inspector', 'statistics', { gapPx: 8, fallbackTopPx: 74 });
    } else {
      renderInspector.mount(host);
      standaloneWinMgr = createEditorPanelWindowManager({ windowObj: winObj });
      if (renderInspector.rootEl) {
        standaloneWinMgr.registerPanel('renderDebug', renderInspector.rootEl, {
          dragHandleEl: renderInspector.headerEl, bodyEl: renderInspector.bodyEl, minWidth: 260, minHeight: 180,
        });
      }
      if (statisticsOverlay.rootEl) {
        standaloneWinMgr.registerPanel('statistics', statisticsOverlay.rootEl, {
          dragHandleEl: statisticsOverlay.headerEl, allowResize: true, allowCollapse: false, minWidth: 250, minHeight: 110,
        });
      }
    }
    setDrawerOpen(drawerOpen);
    syncNarrowViewportStack();

    if (winObj && typeof winObj.addEventListener === 'function') {
      winObj.addEventListener('keydown', onKeyDown);
      winObj.addEventListener('resize', syncNarrowViewportStack);
    }
    mounted = true;
    return true;
  }

  consoleRouter.bindTargets({
    statisticsOverlay,
    pbrAdapter,
    skyAndProbes: options.skyAndProbes || options.pipeline?.skyAndProbes || null,
    pipeline: options.pipeline || null,
    cameraRig: options.cameraRig || null,
    physicsDebugger: options.physicsDebugger || (unityWorkspace ? {
      setToggles: (patch) => unityWorkspace.setColliderWireframeVisible(typeof patch === 'boolean' ? patch : Boolean(patch?.enabled)),
    } : null),
    animController: options.animController || null,
    inputController: options.inputController || null,
    touchOverlay: options.touchOverlay || null,
    feelPresetStore: options.feelPresetStore || null,
    locomotionKernel: options.locomotionKernel || null,
    editorHost: {
      toggle, setDrawerOpen, getDrawerOpen: () => drawerOpen,
      pause: () => unityWorkspace?.pause?.(),
      play: () => unityWorkspace?.play?.(),
      stepFrame: () => unityWorkspace?.stepFrame?.(),
    },
    onCommandExecuted: typeof options.onCommandExecuted === 'function' ? options.onCommandExecuted : null,
  });
  consoleRouter.attachWindow(winObj);

  if (winObj) {
    winObj.__ftEditor = Object.freeze({
      version: '0.8.1.0',
      mode: unityWorkspace ? 'unity_workspace_editor_v2' : 'dev_resident_capsule_v2',
      toggle, setDrawerOpen,
      getDrawerOpen: () => drawerOpen,
      execCommand: (line) => statisticsOverlay.execCommand(line),
      setStatView: (v) => statisticsOverlay.setStatView(v),
      setCollapsed: (flag) => statisticsOverlay.setOverlayAutoCollapsed(flag),
      pause: () => unityWorkspace?.pause?.(),
      play: () => unityWorkspace?.play?.(),
      stepFrame: () => unityWorkspace?.stepFrame?.(),
      selectObject: (obj) => unityWorkspace?.selectObject?.(obj),
      toggleColliders: () => unityWorkspace?.toggleColliderWireframe?.(),
      setRenderDebugOpen: (flag) => setDrawerOpen(flag),
      resetPanelLayout: () => (unityWorkspace ? unityWorkspace.resetPanelLayout() : standaloneWinMgr?.resetLayout?.()),
      getRenderDebugState: () => renderInspector.getState(),
      setRenderDebugParam: (k, v) => renderInspector.setParam(k, v),
      getWorkspace: () => unityWorkspace,
    });
  }

  const mcpBridge = shouldAutoEnableMcpBridge({ enableMcpBridge: options.enableMcpBridge, locationObj })
    ? createFtEngineMcpBridge({
        THREE: options.THREE || null, scene: options.threeScene || null, camera: options.threeCamera || null,
        renderer: options.renderer || null, canvas: options.canvas || null,
        unityWorkspace, renderInspector, consoleRouter, statisticsOverlay,
        timeManager: options.timeManager || null, sunLight: options.sunLight || null,
        hemiLight: options.hemiLight || null, ambientLight: options.ambientLight || null,
        skyAndProbes: options.skyAndProbes || null, pipeline: options.pipeline || null,
        physicsWorld: options.physicsWorld || null, renderOnce: options.renderOnce || null,
        sceneName: options.sceneName || options.threeScene?.name || 'ActiveScene',
        port: options.mcpBridgePort, bridgeUrl: options.mcpBridgeUrl,
        autoConnect: options.mcpAutoConnect, windowObj: winObj, locationObj, engineVersion: '0.8.1.0',
      })
    : null;

  if (options.autoMount !== false && docObj) mount(options.container || null);

  function dispose() {
    if (disposed) return;
    disposed = true;
    mcpBridge?.dispose?.();
    if (winObj && typeof winObj.removeEventListener === 'function') {
      winObj.removeEventListener('keydown', onKeyDown);
      winObj.removeEventListener('resize', syncNarrowViewportStack);
    }
    if (unityWorkspace) unityWorkspace.dispose();
    if (standaloneWinMgr) { standaloneWinMgr.dispose(); standaloneWinMgr = null; }
    statisticsOverlay.dispose();
    renderInspector.dispose();
    if (capsuleEl?.parentNode) capsuleEl.parentNode.removeChild(capsuleEl);
    capsuleEl = null;
    if (winObj && winObj.__ftEditor) delete winObj.__ftEditor;
    if (winObj && winObj.__ftConsole) delete winObj.__ftConsole;
    mounted = false;
  }

  return {
    isDev: true, isRelease: false,
    get mounted() { return mounted; },
    get drawerOpen() { return drawerOpen; },
    consoleRouter, statisticsOverlay, renderInspector, unityWorkspace, mcpBridge,
    mount, toggle, setDrawerOpen,
    setRenderDebugOpen: setDrawerOpen,
    execCommand: (line) => statisticsOverlay.execCommand(line),
    updateStatistics: (snapshot) => statisticsOverlay.update(snapshot),
    sampleStatistics: (dtMs) => statisticsOverlay.sampleAndUpdate(dtMs),
    bindRenderer: (renderer, providers) => statisticsOverlay.bindRenderer(renderer, providers),
    updateEditorVisuals: (dt) => unityWorkspace?.updateVisuals?.(dt),
    consumeSimulationDelta: (rawDt) => (unityWorkspace ? unityWorkspace.consumeSimulationDelta(rawDt) : rawDt),
    isPaused: () => Boolean(unityWorkspace?.isPaused?.()),
    pause: () => unityWorkspace?.pause?.(),
    play: () => unityWorkspace?.play?.(),
    stepFrame: () => unityWorkspace?.stepFrame?.(),
    dispose,
  };
}
