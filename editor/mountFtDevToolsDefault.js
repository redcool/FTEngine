// mountFtDevToolsDefault.js — FTEditor 非发布态默认常驻极简顶角胶囊 + 抽屉 + Unity 风格工作台挂载入口（FTEngine v0.6.0.0 · 决策 #84 B1 · <= 430L）。
// 架构红线（R2/R6/R7/0 KB 剥离）：
//   1. 严格位于 FTEngine/editor/ 内，正式发包（WebBundlePackager --release）物理剥离至 0 B，零运行期残留；
//   2. 非发布态默认以不挡 3D 视口的极简顶角胶囊常驻；传入 threeScene/threeCamera/canvas 或启用 enableUnityWorkspace 时同步挂载完整 Unity 风格工作台（顶部 Play/Pause/Next Frame/Colliders + 左侧 Outliner + 右侧 Inspector + 暂停 3D 点选拾取）；
//   3. 共载 FT Statistics + UE 风格 FtConsoleCommandRouter，直连 window.__ftEditor 与 window.__ftConsole.exec(...)；
//   4. 4 轮挂载/销毁严格清除全部 DOM 节点、事件监听与 GPU 线框/包围盒资源（+0/+0/+0）。

import { createFtConsoleCommandRouter } from '../profiler/FtConsoleCommandRouter.js';
import { createFtStatisticsOverlay } from '../profiler/FtStatisticsOverlay.js';
import { createRenderDebugInspectorPanel } from './RenderDebugInspectorPanel.js';
import { createUnityEditorWorkspace } from './createUnityEditorWorkspace.js';

function detectNonReleaseHost(locationObj) {
  if (!locationObj) return true;
  const search = String(locationObj.search || '');
  if (/[?&]release=1\b/i.test(search)) return false;
  const host = String(locationObj.hostname || '').toLowerCase();
  return !host || host === '127.0.0.1' || host === 'localhost' || host === '::1' || host.endsWith('.local');
}

/**
 * 非发布态默认常驻挂载 FTEditor 极简顶角胶囊/抽屉 + FT Statistics + UE 指令台。
 */
export function mountFtDevToolsDefault(options = {}) {
  const locationObj = options.locationObj ?? (typeof globalThis.location !== 'undefined' ? globalThis.location : null);
  const winObj = options.windowObj ?? (typeof globalThis.window !== 'undefined' ? globalThis.window : null);
  const docObj = options.documentObj ?? (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  const isRelease = options.isRelease === true || options.isDev === false || (!('isDev' in options) && !detectNonReleaseHost(locationObj));

  if (isRelease) {
    return {
      isDev: false,
      isRelease: true,
      mounted: false,
      drawerOpen: false,
      toggle: () => false,
      setDrawerOpen: () => false,
      execCommand: () => ({ ok: false, message: 'release_mode_stripped' }),
      dispose: () => {},
    };
  }

  const consoleRouter = options.consoleRouter || createFtConsoleCommandRouter();
  const hasUnityScene = Boolean(options.threeScene || options.enableUnityWorkspace === true);
  let unityWorkspace = null;
  const statisticsOverlay = options.statisticsOverlay || createFtStatisticsOverlay({
    title: options.statisticsTitle || 'FT Statistics · v0.6.5.1',
    initialStatView: options.initialStatView || 'all',
    initialAutoCollapsed: options.initialAutoCollapsed ?? hasUnityScene,
    consoleRouter,
    onLayoutChange: () => { unityWorkspace?.windowManager?.syncNonOverlappingDock('inspector', 'statistics', { gapPx: 8, fallbackTopPx: 74 }); },
  });
  const renderInspector = options.renderDebugInspector || createRenderDebugInspectorPanel({
    pipeline: options.pipeline || null,
    scene: options.threeScene || null,
    skyAndProbes: options.skyAndProbes || null,
    pbrAdapter: options.pbrAdapter || null,
    sunLight: options.sunLight || null,
    hemiLight: options.hemiLight || null,
    ambientLight: options.ambientLight || null,
    cameraRig: options.cameraRig || null,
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
        initialOutlinerOpen: options.initialOutlinerOpen ?? true,
        initialInspectorOpen: options.initialInspectorOpen ?? true,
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
  let drawerEl = null;
  let outlinerListEl = null;
  let pbrStatusEl = null;
  let drawerOpen = Boolean(options.initialDrawerOpen);
  let mounted = false;
  let disposed = false;
  let selectedGameObject = null;
  const pbrState = {
    rainWetness: Number(options.initialPbrState?.rainWetness ?? 0.0),
    snowAmount: Number(options.initialPbrState?.snowAmount ?? 0.0),
    detailNormalStrength: Number(options.initialPbrState?.detailNormalStrength ?? 0.0),
    sssStrength: Number(options.initialPbrState?.sssStrength ?? 0.0),
    ditherOpacity: Number(options.initialPbrState?.ditherOpacity ?? 1.0),
    interiorFloor: Number(options.initialPbrState?.interiorFloor ?? 0.0),
  };

  function applyDrawerVisibility() {
    if (drawerEl) drawerEl.style.display = drawerOpen ? 'block' : 'none';
    if (capsuleEl) capsuleEl.style.borderColor = drawerOpen ? '#34d399' : 'rgba(56, 189, 248, 0.55)';
  }

  function refreshSceneGraphList() {
    if (!outlinerListEl || !docObj) return;
    outlinerListEl.textContent = '';
    const objs = sceneGraphWorld?.rootObjects || [];
    if (objs.length === 0) {
      outlinerListEl.textContent = '(无已绑定 SceneGraphWorld 对象)';
      return;
    }
    const visit = (go, depth) => {
      if (!go || go.isDestroyed) return;
      if (!selectedGameObject) selectedGameObject = go;
      const item = docObj.createElement('div');
      const pos = go.transform.localPosition;
      const folder = go.editorFolderPath ? `[${go.editorFolderPath}] ` : '';
      item.textContent = `${'  '.repeat(depth)}▸ ${folder}${go.name} (${pos[0].toFixed(1)}, ${pos[1].toFixed(1)}, ${pos[2].toFixed(1)})`;
      Object.assign(item.style, {
        padding: '2px 5px', borderRadius: '4px', cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        background: selectedGameObject === go ? 'rgba(56, 189, 248, 0.22)' : 'transparent',
        color: selectedGameObject === go ? '#38bdf8' : '#cbd5e1',
      });
      item.addEventListener('click', () => {
        selectedGameObject = go;
        refreshSceneGraphList();
      });
      outlinerListEl.appendChild(item);
      const children = go.transform.children || [];
      for (let i = 0; i < children.length; i += 1) {
        if (children[i].gameObject) visit(children[i].gameObject, depth + 1);
      }
    };
    for (let i = 0; i < objs.length; i += 1) visit(objs[i], 0);
  }

  function refreshPbrStatus() {
    if (!pbrStatusEl) return;
    const slots = pbrAdapter?.maxTextureSlotsUsed ?? 0;
    const modeTag = pbrAdapter?.diagnosticMode ? String(pbrAdapter.diagnosticMode).toUpperCase() : 'FT_PBR';
    pbrStatusEl.textContent = `${modeTag}(${pbrAdapter?.convertedCount ?? 0} mats · ${slots}/16 slots) · wet=${pbrState.rainWetness.toFixed(2)} snow=${pbrState.snowAmount.toFixed(2)} dither=${pbrState.ditherOpacity.toFixed(2)}`;
  }

  function applyPbrParam(key, value) {
    pbrState[key] = Number(value);
    if (pbrAdapter && typeof pbrAdapter.setGlobalParams === 'function') {
      pbrAdapter.setGlobalParams({ [key]: pbrState[key] });
    }
    refreshPbrStatus();
  }

  function setDrawerOpen(nextOpen) {
    drawerOpen = Boolean(nextOpen);
    applyDrawerVisibility();
    if (drawerOpen) {
      refreshSceneGraphList();
      refreshPbrStatus();
    }
    return drawerOpen;
  }

  function toggle() {
    return setDrawerOpen(!drawerOpen);
  }

  function onKeyDown(ev) {
    if (!ev) return;
    if (ev.key === 'F1') {
      ev.preventDefault?.();
      toggle();
    }
  }

  function buildSliderRow(label, key, min, max, step) {
    const wrap = docObj.createElement('div');
    Object.assign(wrap.style, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', marginTop: '4px' });
    const lab = docObj.createElement('span');
    lab.textContent = label;
    lab.style.color = '#94a3b8';
    const valSpan = docObj.createElement('span');
    valSpan.textContent = pbrState[key].toFixed(2);
    valSpan.style.color = '#34d399';
    valSpan.style.minWidth = '34px';
    valSpan.style.textAlign = 'right';
    const inp = docObj.createElement('input');
    inp.type = 'range'; inp.min = String(min); inp.max = String(max); inp.step = String(step); inp.value = String(pbrState[key]);
    inp.style.flex = '1';
    inp.addEventListener('input', () => {
      valSpan.textContent = Number(inp.value).toFixed(2);
      applyPbrParam(key, inp.value);
    });
    wrap.appendChild(lab);
    wrap.appendChild(inp);
    wrap.appendChild(valSpan);
    return wrap;
  }

  function mount(container = null) {
    if (mounted || disposed || !docObj) return false;
    const host = container || docObj.body;
    if (!host) return false;

    // 极简顶角胶囊（非发布态默认常驻，不遮挡视口）
    capsuleEl = docObj.createElement('button');
    capsuleEl.type = 'button';
    capsuleEl.setAttribute('data-ft-editor-capsule', '1');
    capsuleEl.textContent = 'FTEditor [F1] · FT_PBR · Console [`]';
    capsuleEl.title = '点击或按 F1 展开/收起 FTEditor 材质与场景快捷抽屉（按 ` 呼出 UE 控制台）';
    Object.assign(capsuleEl.style, {
      position: 'fixed', top: '10px', left: '10px', zIndex: '9992', padding: '5px 11px',
      borderRadius: '999px', background: 'rgba(11, 17, 29, 0.92)', color: '#38bdf8',
      border: '1px solid rgba(56, 189, 248, 0.55)', fontFamily: 'ui-monospace, Consolas, monospace',
      fontSize: '11px', fontWeight: '700', cursor: 'pointer', boxShadow: '0 4px 16px rgba(0,0,0,0.45)',
    });
    capsuleEl.addEventListener('click', toggle);
    host.appendChild(capsuleEl);

    // 折叠抽屉（SceneGraph Transform + FT_PBR 实时参数 + RenderDebugInspector 联动）
    drawerEl = docObj.createElement('aside');
    drawerEl.setAttribute('data-ft-editor-drawer', '1');
    Object.assign(drawerEl.style, {
      position: 'fixed', top: '44px', left: '10px', zIndex: '9991', width: '326px', maxHeight: 'calc(100vh - 64px)',
      overflowY: 'auto', padding: '10px 12px', borderRadius: '8px', background: 'rgba(11, 17, 29, 0.94)',
      border: '1px solid rgba(52, 211, 153, 0.45)', color: '#e2e8f0',
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: '10.8px', lineHeight: '1.45',
      boxShadow: '0 10px 28px rgba(0,0,0,0.52)',
    });

    const sec1 = docObj.createElement('div');
    sec1.textContent = 'SceneGraph Outliner (Transform SSOT)';
    Object.assign(sec1.style, { color: '#38bdf8', fontWeight: '700', marginBottom: '4px', borderBottom: '1px solid rgba(148,163,184,0.22)' });
    drawerEl.appendChild(sec1);
    outlinerListEl = docObj.createElement('div');
    Object.assign(outlinerListEl.style, { maxHeight: '120px', overflowY: 'auto', marginBottom: '8px' });
    drawerEl.appendChild(outlinerListEl);

    const sec2 = docObj.createElement('div');
    sec2.textContent = 'FT_PBR Live Material Inspector';
    Object.assign(sec2.style, { color: '#34d399', fontWeight: '700', marginBottom: '4px', borderBottom: '1px solid rgba(148,163,184,0.22)' });
    drawerEl.appendChild(sec2);
    pbrStatusEl = docObj.createElement('div');
    pbrStatusEl.style.color = '#fbbf24';
    pbrStatusEl.style.fontSize = '10px';
    pbrStatusEl.style.marginBottom = '4px';
    drawerEl.appendChild(pbrStatusEl);
    drawerEl.appendChild(buildSliderRow('Rain Wetness', 'rainWetness', 0, 1, 0.05));
    drawerEl.appendChild(buildSliderRow('Snow Amount', 'snowAmount', 0, 1, 0.05));
    drawerEl.appendChild(buildSliderRow('Detail Normal', 'detailNormalStrength', 0, 1, 0.05));
    drawerEl.appendChild(buildSliderRow('3-Layer 4S SSS', 'sssStrength', 0, 1, 0.05));
    drawerEl.appendChild(buildSliderRow('IGN Dither Op', 'ditherOpacity', 0.15, 1, 0.05));
    drawerEl.appendChild(buildSliderRow('Interior Floor', 'interiorFloor', 0, 0.45, 0.02));

    const sec3 = docObj.createElement('div');
    sec3.textContent = 'RenderDebug & AB Diagnostic';
    Object.assign(sec3.style, { color: '#f59e0b', fontWeight: '700', marginTop: '8px', marginBottom: '4px', borderBottom: '1px solid rgba(148,163,184,0.22)' });
    drawerEl.appendChild(sec3);

    const btnRow = docObj.createElement('div');
    Object.assign(btnRow.style, { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' });
    const makeBtn = (label, cmd) => {
      const b = docObj.createElement('button');
      b.type = 'button'; b.textContent = label;
      Object.assign(b.style, {
        padding: '4px 6px', borderRadius: '5px', cursor: 'pointer', fontSize: '10.2px',
        background: 'rgba(30, 58, 95, 0.8)', color: '#e2e8f0', border: '1px solid rgba(56, 189, 248, 0.4)',
      });
      b.addEventListener('click', () => statisticsOverlay.execCommand(cmd));
      return b;
    };
    btnRow.appendChild(makeBtn('r.PbrMode ft_pbr', 'r.PbrMode ft_pbr'));
    btnRow.appendChild(makeBtn('r.PbrMode standard', 'r.PbrMode standard'));
    btnRow.appendChild(makeBtn('stat rhi', 'stat rhi'));
    btnRow.appendChild(makeBtn('stat unit', 'stat unit'));
    drawerEl.appendChild(btnRow);

    host.appendChild(drawerEl);
    statisticsOverlay.mount(host);
    if (unityWorkspace) {
      unityWorkspace.mount(host);
      if (statisticsOverlay.rootEl) {
        unityWorkspace.windowManager.registerPanel('statistics', statisticsOverlay.rootEl, { dragHandleEl: statisticsOverlay.headerEl });
      }
      if (drawerEl) unityWorkspace.windowManager.registerPanel('drawer', drawerEl, { dragHandleEl: sec1 });
      unityWorkspace.windowManager.syncNonOverlappingDock('inspector', 'statistics', { gapPx: 8, fallbackTopPx: 74 });
    }
    applyPbrParam('rainWetness', pbrState.rainWetness);
    refreshSceneGraphList();
    applyDrawerVisibility();
    syncNarrowViewportStack();

    if (winObj && typeof winObj.addEventListener === 'function') {
      winObj.addEventListener('keydown', onKeyDown);
      winObj.addEventListener('resize', syncNarrowViewportStack);
    }
    mounted = true;
    return true;
  }

  function syncNarrowViewportStack() {
    if (!docObj || !capsuleEl) return;
    const vw = Number(winObj?.innerWidth || 1280);
    const isNarrow = vw < 480;
    const statsEl = docObj.querySelector?.('[data-ft-statistics-overlay="1"]') || null;
    if (isNarrow) {
      Object.assign(capsuleEl.style, { top: '8px', left: '10px', padding: '4px 10px', fontSize: '10px' });
      if (statsEl) Object.assign(statsEl.style, { top: '38px', left: '10px', right: '10px', width: 'auto' });
      if (drawerEl) Object.assign(drawerEl.style, { top: '76px', left: '10px', width: 'calc(100vw - 20px)' });
    } else {
      Object.assign(capsuleEl.style, { top: '10px', left: '10px', padding: '5px 11px', fontSize: '11px' });
      if (statsEl) Object.assign(statsEl.style, { top: '10px', left: 'auto', right: '10px', width: '326px' });
      if (drawerEl) Object.assign(drawerEl.style, { top: '44px', left: '10px', width: '326px' });
    }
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
      toggle,
      setDrawerOpen,
      getDrawerOpen: () => drawerOpen,
      pause: () => unityWorkspace?.pause?.(),
      play: () => unityWorkspace?.play?.(),
      stepFrame: () => unityWorkspace?.stepFrame?.(),
    },
    onCommandExecuted: typeof options.onCommandExecuted === 'function' ? options.onCommandExecuted : null,
  });
  consoleRouter.attachWindow(winObj);

  if (winObj) {
    winObj.__ftEditor = Object.freeze({
      version: '0.6.5.1',
      mode: unityWorkspace ? 'unity_workspace_editor' : 'dev_resident_capsule',
      toggle,
      setDrawerOpen,
      getDrawerOpen: () => drawerOpen,
      setPbrParam: applyPbrParam,
      getPbrState: () => ({ ...pbrState }),
      getRenderDebugState: () => renderInspector.getState(),
      execConsole: (cmd) => statisticsOverlay.execCommand(cmd),
      play: () => unityWorkspace?.play?.() ?? false,
      pause: () => unityWorkspace?.pause?.() ?? false,
      togglePause: () => unityWorkspace?.togglePause?.() ?? false,
      stepFrame: () => unityWorkspace?.stepFrame?.() ?? null,
      isPaused: () => unityWorkspace?.isPaused?.() ?? false,
      consumeSimulationDelta: (dt) => unityWorkspace ? unityWorkspace.consumeSimulationDelta(dt) : dt,
      setColliderWireframeVisible: (v) => unityWorkspace?.setColliderWireframeVisible?.(v) ?? null,
      selectObject: (obj) => unityWorkspace?.selectObject?.(obj) ?? null,
      getSelectedObject: () => unityWorkspace?.selectedObject ?? null,
    });
  }

  if (options.autoMount !== false && docObj) {
    mount(options.container || null);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (winObj && typeof winObj.removeEventListener === 'function') {
      winObj.removeEventListener('keydown', onKeyDown);
      winObj.removeEventListener('resize', syncNarrowViewportStack);
    }
    if (winObj && (winObj.__ftEditor?.mode === 'dev_resident_capsule' || winObj.__ftEditor?.mode === 'unity_workspace_editor')) {
      delete winObj.__ftEditor;
    }
    if (unityWorkspace) unityWorkspace.dispose();
    if (capsuleEl && capsuleEl.parentNode) capsuleEl.parentNode.removeChild(capsuleEl);
    if (drawerEl && drawerEl.parentNode) drawerEl.parentNode.removeChild(drawerEl);
    capsuleEl = null; drawerEl = null; outlinerListEl = null; pbrStatusEl = null;
    statisticsOverlay.unmount();
    consoleRouter.dispose();
    renderInspector.dispose();
    mounted = false;
  }

  return {
    isDev: true,
    isRelease: false,
    statisticsOverlay,
    consoleRouter,
    renderInspector,
    unityWorkspace,
    mount,
    toggle,
    setDrawerOpen,
    applyPbrParam,
    refreshPbrStatus,
    refreshSceneGraphList,
    play: () => unityWorkspace?.play?.() ?? false,
    pause: () => unityWorkspace?.pause?.() ?? false,
    togglePause: () => unityWorkspace?.togglePause?.() ?? false,
    stepFrame: () => unityWorkspace?.stepFrame?.() ?? null,
    isPaused: () => unityWorkspace?.isPaused?.() ?? false,
    consumeSimulationDelta: (dt) => unityWorkspace ? unityWorkspace.consumeSimulationDelta(dt) : dt,
    setColliderWireframeVisible: (v) => unityWorkspace?.setColliderWireframeVisible?.(v) ?? null,
    selectObject: (obj) => unityWorkspace?.selectObject?.(obj) ?? null,
    updateEditorVisuals: () => unityWorkspace?.updateVisuals?.(),
    execCommand: (line) => {
      const res = statisticsOverlay.execCommand(line);
      if (drawerOpen) refreshPbrStatus();
      return res;
    },
    get mounted() { return mounted; },
    get drawerOpen() { return drawerOpen; },
    dispose,
  };
}
