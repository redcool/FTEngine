// EditorTransportBar.js — Unity 风格顶部运行控制栏（Play / Pause / Next Frame + 碰撞体线框开关 + 面板与拾取切换，FTEngine v0.6.0.0 · 决策 #84 B1 · <= 270L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 内置运行期时钟拦截器：暂停时冻结业务 step(dt) 保持 3D 视口渲染与点选，点 Next Frame 精确步进 1 帧 (1/60s) 后立即回停。

export const DEFAULT_FIXED_STEP_SECONDS = 1 / 60;

/**
 * 创建 Unity 风格顶部运输控制栏 + 确定性 Play/Pause/Single-Frame 时钟控制器。
 */
export function createEditorTransportBar({
  documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
  fixedStepSeconds = DEFAULT_FIXED_STEP_SECONDS,
  initialPaused = false,
  initialCollidersVisible = false,
  initialOutlinerOpen = false,
  initialInspectorOpen = false,
  initialRenderDebugOpen = false,
  initialConsoleOpen = false,
  initialGizmoMode = 'translate',
  initialPickMode = false,
  initialCameraControlMode = 'unity',
  onPauseChange = null, onStepFrame = null, onToggleColliders = null, onToggleOutliner = null,
  onToggleInspector = null, onToggleRenderDebug = null, onToggleConsole = null, onCycleGizmoMode = null,
  onResetLayout = null, onTogglePickMode = null, onCameraControlModeChange = null, onUndo = null, onRedo = null,
} = {}) {
  const stepDt = Number.isFinite(Number(fixedStepSeconds)) && Number(fixedStepSeconds) > 0
    ? Number(fixedStepSeconds)
    : DEFAULT_FIXED_STEP_SECONDS;

  let paused = Boolean(initialPaused);
  let pendingStepFrames = 0;
  let simFrameCount = 0;
  let simTimeSeconds = 0;
  let collidersVisible = Boolean(initialCollidersVisible);
  let outlinerOpen = Boolean(initialOutlinerOpen), inspectorOpen = Boolean(initialInspectorOpen);
  let renderDebugOpen = Boolean(initialRenderDebugOpen), consoleOpen = Boolean(initialConsoleOpen);
  let gizmoMode = String(initialGizmoMode || 'translate'), gizmoSpace = 'world', pickMode = Boolean(initialPickMode);
  let cameraControlMode = initialCameraControlMode === 'ue' ? 'ue' : 'unity';
  let colliderCount = 0;
  let undoRedoState = { canUndo: false, canRedo: false, undoCount: 0, redoCount: 0, lastUndoLabel: null, lastRedoLabel: null };

  let rootEl = null, btnPlay = null, btnPause = null, btnStep = null, btnUndo = null, btnRedo = null;
  let btnColliders = null, btnPick = null, btnGizmo = null, btnOutliner = null, btnInspector = null;
  let btnRenderDebug = null, btnConsole = null, btnResetLayout = null, btnCamMode = null, statusBadgeEl = null;
  let mounted = false, disposed = false;

  function styleBtn(btn, active, accentColor = '#38bdf8') {
    if (!btn) return;
    Object.assign(btn.style, {
      padding: '3px 6px',
      borderRadius: '5px',
      border: `1px solid ${active ? accentColor : 'rgba(148,163,184,0.32)'}`,
      background: active ? 'rgba(30, 58, 95, 0.92)' : 'rgba(15, 23, 42, 0.85)',
      color: active ? accentColor : '#cbd5e1',
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
      fontSize: '10px',
      fontWeight: active ? '700' : '600',
      cursor: 'pointer',
      whiteSpace: 'nowrap',
    });
  }

  function syncUi() {
    styleBtn(btnPlay, !paused, '#34d399');
    styleBtn(btnPause, paused, '#f59e0b');
    styleBtn(btnStep, pendingStepFrames > 0, '#38bdf8');
    styleBtn(btnUndo, undoRedoState.canUndo, '#38bdf8');
    styleBtn(btnRedo, undoRedoState.canRedo, '#38bdf8');
    if (btnUndo) {
      btnUndo.disabled = !undoRedoState.canUndo;
      btnUndo.style.opacity = undoRedoState.canUndo ? '1' : '0.45';
      btnUndo.textContent = undoRedoState.undoCount > 0 ? `↶(${undoRedoState.undoCount})` : '↶';
      btnUndo.title = undoRedoState.lastUndoLabel ? `撤销上一步编辑：${undoRedoState.lastUndoLabel}（Ctrl+Z）` : '撤销上一步场景编辑（Ctrl+Z）';
    }
    if (btnRedo) {
      btnRedo.disabled = !undoRedoState.canRedo;
      btnRedo.style.opacity = undoRedoState.canRedo ? '1' : '0.45';
      btnRedo.textContent = undoRedoState.redoCount > 0 ? `↷(${undoRedoState.redoCount})` : '↷';
      btnRedo.title = undoRedoState.lastRedoLabel ? `重做编辑：${undoRedoState.lastRedoLabel}（Ctrl+Y / Ctrl+Shift+Z）` : '重做已撤销的场景编辑（Ctrl+Y / Ctrl+Shift+Z）';
    }
    styleBtn(btnColliders, collidersVisible, '#22d3ee');
    styleBtn(btnPick, paused || pickMode, '#fbbf24');
    styleBtn(btnGizmo, gizmoMode !== 'view', '#38bdf8');
    if (btnGizmo) {
      const mLbl = gizmoMode === 'rotate' ? 'E:旋' : (gizmoMode === 'scale' ? 'R:缩' : (gizmoMode === 'view' ? 'Q:选' : 'W:移'));
      btnGizmo.textContent = `⌖${mLbl}`;
      btnGizmo.title = `3D 变换 Gizmo（当前 ${mLbl} · ${gizmoSpace === 'local' ? 'Local' : 'World'}）：点击轮切 Q/W/E/R，快捷键 Q/W/E/R 与 X 切坐标，按住 Ctrl 吸附`;
    }
    styleBtn(btnOutliner, outlinerOpen, '#38bdf8');
    styleBtn(btnInspector, inspectorOpen, '#a78bfa');
    styleBtn(btnRenderDebug, renderDebugOpen, '#34d399');
    styleBtn(btnConsole, consoleOpen, '#fbbf24');
    styleBtn(btnResetLayout, false, '#94a3b8');
    styleBtn(btnCamMode, true, cameraControlMode === 'unity' ? '#34d399' : '#f59e0b');
    if (btnCamMode) {
      btnCamMode.textContent = cameraControlMode === 'unity' ? 'Unity' : 'UE';
      btnCamMode.title = cameraControlMode === 'unity'
        ? '当前 Unity 视角模式（Alt+左键环绕 / Alt+右键线性缩放 / 右键旋转 / 中键平移）；点击切换 UE 飞行模式'
        : '当前 UE 视角模式（右键旋转 + WASD/QE 飞行 / 中键平移）；点击切回 Unity 默认模式';
    }
    if (btnColliders) {
      btnColliders.textContent = collidersVisible ? `⊞ Col(${colliderCount})` : '⊞ Col';
    }
    if (statusBadgeEl) {
      const modeTxt = paused ? (pendingStepFrames > 0 ? 'STEP' : 'PAUSED') : 'PLAYING';
      statusBadgeEl.textContent = `${modeTxt} · F#${simFrameCount}`;
      statusBadgeEl.style.color = paused ? '#f59e0b' : '#34d399';
    }
  }

  function setPaused(nextPaused) {
    const target = Boolean(nextPaused);
    if (paused === target) {
      syncUi();
      return paused;
    }
    paused = target;
    if (!paused) pendingStepFrames = 0;
    syncUi();
    if (typeof onPauseChange === 'function') onPauseChange(paused);
    return paused;
  }

  function play() { return setPaused(false); }
  function pause() { return setPaused(true); }
  function togglePause() { return setPaused(!paused); }

  function stepFrame() {
    if (!paused) setPaused(true);
    pendingStepFrames += 1;
    syncUi();
    return { paused, pendingStepFrames, fixedStepSeconds: stepDt };
  }

  /**
   * 业务主循环时钟拦截器：
   * - 播放态：透传安全裁剪后的 rawDt 并累计帧号；
   * - 暂停态且无单步请求：返回 0（冻结业务 step，编辑器渲染与 3D 点选继续响应）；
   * - 暂停态且有 Next Frame 请求：精确放行 1 帧 (1/60s) 并立即回到暂停态。
   */
  function consumeSimulationDelta(rawDt = stepDt) {
    if (!paused) {
      const safeDt = Math.min(0.05, Math.max(0, Number.isFinite(Number(rawDt)) ? Number(rawDt) : stepDt));
      simFrameCount += 1;
      simTimeSeconds += safeDt;
      if (statusBadgeEl && (simFrameCount % 6 === 0)) {
        statusBadgeEl.textContent = `PLAYING · F#${simFrameCount}`;
      }
      return safeDt;
    }
    if (pendingStepFrames > 0) {
      pendingStepFrames -= 1;
      simFrameCount += 1;
      simTimeSeconds += stepDt;
      syncUi();
      if (typeof onStepFrame === 'function') onStepFrame(stepDt, simFrameCount);
      return stepDt;
    }
    return 0;
  }

  function setCollidersVisible(next, count = colliderCount) {
    collidersVisible = Boolean(next);
    if (Number.isFinite(Number(count))) colliderCount = Math.max(0, Math.trunc(Number(count)));
    syncUi();
    return collidersVisible;
  }

  function setColliderCount(count) {
    colliderCount = Math.max(0, Math.trunc(Number(count) || 0));
    syncUi();
  }

  function setCameraControlMode(nextMode) {
    cameraControlMode = nextMode === 'ue' ? 'ue' : 'unity';
    syncUi();
    return cameraControlMode;
  }

  function setUndoRedoState(summary = {}) {
    undoRedoState = {
      canUndo: Boolean(summary?.canUndo),
      canRedo: Boolean(summary?.canRedo),
      undoCount: Math.max(0, Math.trunc(Number(summary?.undoCount) || 0)),
      redoCount: Math.max(0, Math.trunc(Number(summary?.redoCount) || 0)),
      lastUndoLabel: summary?.lastUndoLabel ? String(summary.lastUndoLabel) : null,
      lastRedoLabel: summary?.lastRedoLabel ? String(summary.lastRedoLabel) : null,
    };
    syncUi();
    return { ...undoRedoState };
  }

  function setPanelStates({ outliner, inspector, renderDebug, console: nextConsole, gizmoMode: nextGizmo, gizmoSpace: nextSpace, pick, cameraControlMode: nextCamMode } = {}) {
    if (outliner !== undefined) outlinerOpen = Boolean(outliner);
    if (inspector !== undefined) inspectorOpen = Boolean(inspector);
    if (renderDebug !== undefined) renderDebugOpen = Boolean(renderDebug);
    if (nextConsole !== undefined) consoleOpen = Boolean(nextConsole);
    if (nextGizmo !== undefined) gizmoMode = String(nextGizmo);
    if (nextSpace !== undefined) gizmoSpace = nextSpace === 'local' ? 'local' : 'world';
    if (pick !== undefined) pickMode = Boolean(pick);
    if (nextCamMode !== undefined) cameraControlMode = nextCamMode === 'ue' ? 'ue' : 'unity';
    syncUi();
  }

  function mount(container = null) {
    if (mounted || disposed || !documentObj) return false;
    const host = container || documentObj.body;
    if (!host) return false;

    rootEl = documentObj.createElement('div');
    rootEl.setAttribute('data-ft-editor-transport', '1');
    Object.assign(rootEl.style, {
      position: 'fixed',
      top: '8px',
      left: '43%',
      transform: 'translateX(-50%)',
      zIndex: '9993',
      display: 'flex',
      alignItems: 'center',
      gap: '3px',
      padding: '3px 5px',
      borderRadius: '8px',
      background: 'rgba(11, 17, 29, 0.94)',
      border: '1px solid rgba(56, 189, 248, 0.45)',
      boxShadow: '0 6px 20px rgba(0, 0, 0, 0.52)',
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
      userSelect: 'none',
    });

    const mkBtn = (label, dataKey, tooltip, handler) => {
      const b = documentObj.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.title = tooltip;
      b.setAttribute('data-ft-transport-btn', dataKey);
      b.addEventListener('click', handler);
      rootEl.appendChild(b);
      return b;
    };

    btnPlay = mkBtn('▶ Play', 'play', '恢复运行游戏主循环并交还游戏相机', () => play());
    btnPause = mkBtn('⏸ Pause', 'pause', '暂停游戏主循环并切换至编辑器自由视角（0 模糊）', () => pause());
    btnStep = mkBtn('⏭ Step', 'step', '暂停状态下精确单帧步进（1/60s）后立即回停', () => stepFrame());
    btnUndo = mkBtn('↶', 'undo', '撤销上一步场景编辑（Ctrl+Z）', () => { if (typeof onUndo === 'function') onUndo(); });
    btnRedo = mkBtn('↷', 'redo', '重做已撤销的场景编辑（Ctrl+Y / Ctrl+Shift+Z）', () => { if (typeof onRedo === 'function') onRedo(); });
    btnColliders = mkBtn('⊞ Col', 'colliders', '显示/隐藏 3D 物理碰撞体线框（开启后支持直接点选碰撞体）', () => {
      const next = !collidersVisible;
      collidersVisible = next;
      if (typeof onToggleColliders === 'function') onToggleColliders(next);
      syncUi();
    });
    btnPick = mkBtn('✦ Pick', 'pick', '开启/关闭 3D 视口鼠标左键点选物体（自动跳过天空盒与雾盒）', () => {
      pickMode = !pickMode;
      if (typeof onTogglePickMode === 'function') onTogglePickMode(pickMode);
      syncUi();
    });
    btnGizmo = mkBtn('⌖W:移', 'gizmo', '轮切 3D 变换 Gizmo：移(W)/旋(E)/缩(R)/选(Q)，X 切世界/局部坐标', () => {
      if (typeof onCycleGizmoMode === 'function') onCycleGizmoMode();
    });
    btnOutliner = mkBtn('☰ Outliner', 'outliner', '显示/隐藏左侧场景层级树面板（可拖拽标题栏移动）', () => {
      outlinerOpen = !outlinerOpen;
      if (typeof onToggleOutliner === 'function') onToggleOutliner(outlinerOpen);
      syncUi();
    });
    btnInspector = mkBtn('⚙ Insp', 'inspector', '显示/隐藏右侧属性检视面板（可折叠区块、右下角缩放）', () => {
      inspectorOpen = !inspectorOpen;
      if (typeof onToggleInspector === 'function') onToggleInspector(inspectorOpen);
      syncUi();
    });
    btnRenderDebug = mkBtn('🎛 Render', 'renderDebug', '显示/隐藏实时渲染、Half-Pixel 抗锯齿、SH16/IBL 与全局 FT_PBR 调试面板（快捷键 F1）', () => {
      renderDebugOpen = !renderDebugOpen;
      if (typeof onToggleRenderDebug === 'function') onToggleRenderDebug(renderDebugOpen);
      syncUi();
    });
    btnConsole = mkBtn('>_', 'console', '打开/收起底部 Console & Log 日志过滤与 UE 指令面板', () => {
      consoleOpen = !consoleOpen;
      if (typeof onToggleConsole === 'function') onToggleConsole(consoleOpen);
      syncUi();
    });
    btnResetLayout = mkBtn('↺', 'resetLayout', '重置所有 FTEditor 面板的位置、尺寸与折叠状态', () => {
      if (typeof onResetLayout === 'function') onResetLayout();
    });
    btnCamMode = mkBtn('Unity', 'camMode', '切换编辑器相机操控：Unity 默认模式 ↔ UE 飞行模式', () => {
      cameraControlMode = cameraControlMode === 'unity' ? 'ue' : 'unity';
      if (typeof onCameraControlModeChange === 'function') onCameraControlModeChange(cameraControlMode);
      syncUi();
    });

    statusBadgeEl = documentObj.createElement('span');
    statusBadgeEl.setAttribute('data-ft-transport-status', '1');
    Object.assign(statusBadgeEl.style, {
      marginLeft: '4px',
      padding: '2px 7px',
      borderRadius: '4px',
      background: 'rgba(15, 23, 42, 0.9)',
      border: '1px solid rgba(148, 163, 184, 0.25)',
      fontSize: '10.5px',
      fontWeight: '700',
      whiteSpace: 'nowrap',
    });
    rootEl.appendChild(statusBadgeEl);

    host.appendChild(rootEl);
    mounted = true;
    syncUi();
    return true;
  }

  function unmount() {
    if (!mounted) return;
    if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
    rootEl = null;
    btnPlay = null; btnPause = null; btnStep = null; btnUndo = null; btnRedo = null; btnColliders = null;
    btnPick = null; btnGizmo = null; btnOutliner = null; btnInspector = null; btnRenderDebug = null; btnConsole = null; btnResetLayout = null; btnCamMode = null; statusBadgeEl = null;
    mounted = false;
  }

  function dispose() {
    if (disposed) return;
    unmount();
    disposed = true;
  }

  return {
    get mounted() { return mounted; },
    get paused() { return paused; },
    get pickMode() { return pickMode; },
    get cameraControlMode() { return cameraControlMode; },
    get collidersVisible() { return collidersVisible; },
    get simFrameCount() { return simFrameCount; },
    get simTimeSeconds() { return simTimeSeconds; },
    get pendingStepFrames() { return pendingStepFrames; },
    isPaused: () => paused,
    shouldStepSimulation: () => !paused || pendingStepFrames > 0,
    play,
    pause,
    togglePause,
    setPaused,
    stepFrame,
    consumeSimulationDelta,
    setCollidersVisible,
    setColliderCount,
    setCameraControlMode,
    setUndoRedoState,
    setPanelStates,
    mount,
    unmount,
    dispose,
  };
}
