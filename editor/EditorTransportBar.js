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
  initialOutlinerOpen = true,
  initialInspectorOpen = true,
  initialPickMode = false,
  onPauseChange = null,
  onStepFrame = null,
  onToggleColliders = null,
  onToggleOutliner = null,
  onToggleInspector = null,
  onTogglePickMode = null,
} = {}) {
  const stepDt = Number.isFinite(Number(fixedStepSeconds)) && Number(fixedStepSeconds) > 0
    ? Number(fixedStepSeconds)
    : DEFAULT_FIXED_STEP_SECONDS;

  let paused = Boolean(initialPaused);
  let pendingStepFrames = 0;
  let simFrameCount = 0;
  let simTimeSeconds = 0;
  let collidersVisible = Boolean(initialCollidersVisible);
  let outlinerOpen = Boolean(initialOutlinerOpen);
  let inspectorOpen = Boolean(initialInspectorOpen);
  let pickMode = Boolean(initialPickMode);
  let colliderCount = 0;

  let rootEl = null;
  let btnPlay = null;
  let btnPause = null;
  let btnStep = null;
  let btnColliders = null;
  let btnPick = null;
  let btnOutliner = null;
  let btnInspector = null;
  let statusBadgeEl = null;
  let mounted = false;
  let disposed = false;

  function styleBtn(btn, active, accentColor = '#38bdf8') {
    if (!btn) return;
    Object.assign(btn.style, {
      padding: '3px 7px',
      borderRadius: '5px',
      border: `1px solid ${active ? accentColor : 'rgba(148,163,184,0.32)'}`,
      background: active ? 'rgba(30, 58, 95, 0.92)' : 'rgba(15, 23, 42, 0.85)',
      color: active ? accentColor : '#cbd5e1',
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
      fontSize: '10.4px',
      fontWeight: active ? '700' : '600',
      cursor: 'pointer',
      whiteSpace: 'nowrap',
    });
  }

  function syncUi() {
    styleBtn(btnPlay, !paused, '#34d399');
    styleBtn(btnPause, paused, '#f59e0b');
    styleBtn(btnStep, pendingStepFrames > 0, '#38bdf8');
    styleBtn(btnColliders, collidersVisible, '#22d3ee');
    styleBtn(btnPick, paused || pickMode, '#fbbf24');
    styleBtn(btnOutliner, outlinerOpen, '#38bdf8');
    styleBtn(btnInspector, inspectorOpen, '#a78bfa');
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

  function setPanelStates({ outliner, inspector, pick } = {}) {
    if (outliner !== undefined) outlinerOpen = Boolean(outliner);
    if (inspector !== undefined) inspectorOpen = Boolean(inspector);
    if (pick !== undefined) pickMode = Boolean(pick);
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
      left: '50%',
      transform: 'translateX(-50%)',
      zIndex: '9993',
      display: 'flex',
      alignItems: 'center',
      gap: '4px',
      padding: '3px 6px',
      borderRadius: '8px',
      background: 'rgba(11, 17, 29, 0.94)',
      border: '1px solid rgba(56, 189, 248, 0.45)',
      boxShadow: '0 6px 20px rgba(0, 0, 0, 0.52)',
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
      userSelect: 'none',
    });

    const mkBtn = (label, dataKey, handler) => {
      const b = documentObj.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.setAttribute('data-ft-transport-btn', dataKey);
      b.addEventListener('click', handler);
      rootEl.appendChild(b);
      return b;
    };

    btnPlay = mkBtn('▶ Play', 'play', () => play());
    btnPause = mkBtn('⏸ Pause', 'pause', () => pause());
    btnStep = mkBtn('⏭ Step', 'step', () => stepFrame());
    btnColliders = mkBtn('⊞ Col', 'colliders', () => {
      const next = !collidersVisible;
      collidersVisible = next;
      if (typeof onToggleColliders === 'function') onToggleColliders(next);
      syncUi();
    });
    btnPick = mkBtn('✦ Pick', 'pick', () => {
      pickMode = !pickMode;
      if (typeof onTogglePickMode === 'function') onTogglePickMode(pickMode);
      syncUi();
    });
    btnOutliner = mkBtn('☰ Outliner', 'outliner', () => {
      outlinerOpen = !outlinerOpen;
      if (typeof onToggleOutliner === 'function') onToggleOutliner(outlinerOpen);
      syncUi();
    });
    btnInspector = mkBtn('⚙ Insp', 'inspector', () => {
      inspectorOpen = !inspectorOpen;
      if (typeof onToggleInspector === 'function') onToggleInspector(inspectorOpen);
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
    btnPlay = null; btnPause = null; btnStep = null; btnColliders = null;
    btnPick = null; btnOutliner = null; btnInspector = null; statusBadgeEl = null;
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
    setPanelStates,
    mount,
    unmount,
    dispose,
  };
}
