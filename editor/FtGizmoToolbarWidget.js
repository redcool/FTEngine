// FtGizmoToolbarWidget.js — 宋韵敦煌统一右上角 TSR / 全能变换工具条 + Unity 风格 Gizmos | ▾ 分体按钮（100% FtUiTokens · 0 旧深蓝 · <=275L）。
// 快捷键策略（严格防撞 WASD 自由飞控）：
//   - 按住鼠标右键（或 isCameraFlying() 返回 true）时，W/A/S/D/E/Q 完全让渡给相机自由飞行；
//   - 正常编辑选择态下：Q/4=全能合一 · T/1=平移 · E/2=旋转 · R/3=缩放 · W/L=世界/本地轴 · F=聚焦 · Esc=取消选中。

import { GIZMO_MODES, GIZMO_SPACES } from './EditorCameraMath.js';
import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';

export { GIZMO_MODES, GIZMO_SPACES };

const STYLE_ELEMENT_ID = 'ft-gizmo-toolbar-widget-style-v2';

function ensureToolbarStyles(documentObject) {
  if (!documentObject || typeof documentObject.createElement !== 'function') return;
  injectFtUiTokens(documentObject);
  if (documentObject.getElementById?.(STYLE_ELEMENT_ID)) return;
  const styleElement = documentObject.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = [
    '.ft-gz-bar{position:fixed;top:10px;right:12px;z-index:19400;display:flex;align-items:center;gap:4px;padding:4px 7px;border-radius:8px;background:var(--ft-surface,rgba(23,25,28,.94));border:1px solid var(--ft-border,rgba(222,217,206,.16));backdrop-filter:blur(10px);box-shadow:0 8px 22px rgba(0,0,0,.44);font:11.2px/1.2 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;color:var(--ft-text-1,#DED9CE);user-select:none;pointer-events:auto;}',
    '.ft-gz-bar .ft-gz-btn{cursor:pointer;border-radius:5px;height:24px;padding:0 7px;font-size:11px;line-height:22px;background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border,rgba(222,217,206,.15));color:var(--ft-text-2,#9A968D);white-space:nowrap;display:inline-flex;align-items:center;gap:4px;transition:border-color .12s,background .12s,color .12s;}',
    '.ft-gz-bar .ft-gz-btn:hover{border-color:var(--ft-border-focus,rgba(90,143,163,.6));color:var(--ft-text-1,#DED9CE);background:var(--ft-bg-3,#24282D);}',
    '.ft-gz-bar .ft-gz-btn.active{background:var(--ft-accent-bg,rgba(90,143,163,.24));border-color:var(--ft-border-focus,rgba(90,143,163,.66));color:var(--ft-text-1,#DED9CE);font-weight:600;}',
    '.ft-gz-bar .ft-gz-sep{width:1px;height:15px;background:var(--ft-border-subtle,rgba(222,217,206,.14));margin:0 2px;}',
    '.ft-gz-split{display:inline-flex;align-items:center;border-radius:5px;overflow:hidden;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);}',
    '.ft-gz-split.active{border-color:var(--ft-border-focus,rgba(90,143,163,.62));}',
    '.ft-gz-split-main,.ft-gz-split-caret{cursor:pointer;height:22px;border:0;background:transparent;color:var(--ft-text-2,#9A968D);font-size:11px;display:inline-flex;align-items:center;gap:4px;transition:background .12s,color .12s;}',
    '.ft-gz-split-main{padding:0 7px;}.ft-gz-split-caret{padding:0 5px;border-left:1px solid var(--ft-border-subtle,rgba(222,217,206,.12));}',
    '.ft-gz-split.active .ft-gz-split-main{background:var(--ft-accent-bg,rgba(90,143,163,.22));color:var(--ft-text-1,#DED9CE);font-weight:600;}',
    '.ft-gz-split-main:hover,.ft-gz-split-caret:hover{background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);}',
    '.ft-gz-bar .ft-gz-status{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:3px 7px;border-radius:5px;background:var(--ft-play-bg,rgba(90,148,120,.18));border:1px solid rgba(90,148,120,.42);color:var(--ft-play-hi,#70AE90);font:10.4px/1.2 ui-monospace,Consolas,monospace;}',
    '.ft-gz-bar .ft-gz-status.idle{background:var(--ft-bg-1,#17191C);border-color:var(--ft-border-subtle,rgba(222,217,206,.12));color:var(--ft-text-2,#9A968D);}',
  ].join('\n');
  (documentObject.head || documentObject.documentElement)?.appendChild?.(styleElement);
}

function isInputFocused(target) {
  return Boolean(target && /INPUT|SELECT|TEXTAREA/.test(target.tagName || ''));
}

/** 创建右上角通用 TSR / 全能 Gizmos 工具条控件（含 Unity 风格 Gizmos | ▾ 分体钮，兼容 Node 无头单测）。 */
export function createFtGizmoToolbarWidget({
  container = typeof document !== 'undefined' ? document.body : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  gizmoOverlay = null,
  gizmoSettingsStore = null,
  gizmoSettingsPanel = null,
  initialMode = GIZMO_MODES.UNIVERSAL,
  initialSpace = GIZMO_SPACES.WORLD,
  initialGizmosEnabled = true,
  rightOffsetPx = 12,
  enableHotkeys = true,
  isCameraFlying = null,
  onModeChange = null,
  onSpaceChange = null,
  onFocus = null,
  onClear = null,
  onToggleGizmos = null,
  onToggleGizmoSettings = null,
} = {}) {
  let mode = gizmoOverlay?.getMode?.() || initialMode;
  let space = gizmoOverlay?.getSpace?.() || initialSpace;
  let gizmosEnabled = gizmoSettingsStore ? Boolean(gizmoSettingsStore.getSettings().enabled) : Boolean(initialGizmosEnabled);
  let statusText = '点选物体或光源';
  let statusActive = false;
  let rightMousePressed = false;
  let disposed = false;

  const documentObject = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let rootElement = null, universalButton = null, moveButton = null, rotateButton = null, scaleButton = null;
  let spaceButton = null, focusButton = null, clearButton = null, statusElement = null;
  let gizmoSplitWrap = null, gizmoToggleBtn = null, gizmoCaretBtn = null;

  function syncUi() {
    if (!rootElement) return;
    universalButton.classList?.toggle?.('active', mode === GIZMO_MODES.UNIVERSAL);
    moveButton.classList?.toggle?.('active', mode === GIZMO_MODES.TRANSLATE);
    rotateButton.classList?.toggle?.('active', mode === GIZMO_MODES.ROTATE);
    scaleButton.classList?.toggle?.('active', mode === GIZMO_MODES.SCALE);
    const isLocal = space === GIZMO_SPACES.LOCAL;
    spaceButton.classList?.toggle?.('active', isLocal);
    spaceButton.textContent = isLocal ? '本地轴 (W)' : '世界轴 (W)';
    gizmoSplitWrap?.classList?.toggle?.('active', gizmosEnabled);
    if (gizmoToggleBtn) {
      gizmoToggleBtn.setAttribute?.('aria-pressed', String(gizmosEnabled));
      gizmoToggleBtn.title = gizmosEnabled ? '关闭场景 Gizmos 显示' : '开启场景 Gizmos 显示';
    }
    statusElement.textContent = statusText;
    statusElement.title = statusText;
    statusElement.classList?.toggle?.('idle', !statusActive);
  }

  function setMode(nextMode) {
    if (!Object.values(GIZMO_MODES).includes(nextMode)) return;
    mode = nextMode;
    gizmoOverlay?.setMode?.(mode);
    onModeChange?.(mode);
    syncUi();
  }

  function setSpace(nextSpace) {
    space = nextSpace === GIZMO_SPACES.LOCAL ? GIZMO_SPACES.LOCAL : GIZMO_SPACES.WORLD;
    gizmoOverlay?.setSpace?.(space);
    onSpaceChange?.(space);
    syncUi();
  }

  function toggleSpace() { setSpace(space === GIZMO_SPACES.WORLD ? GIZMO_SPACES.LOCAL : GIZMO_SPACES.WORLD); }

  function setGizmosEnabled(flag, { notify = true } = {}) {
    gizmosEnabled = Boolean(flag);
    if (gizmoSettingsStore && gizmoSettingsStore.getSettings().enabled !== gizmosEnabled) {
      gizmoSettingsStore.updateSettings({ enabled: gizmosEnabled });
    }
    if (notify) onToggleGizmos?.(gizmosEnabled);
    syncUi();
    return gizmosEnabled;
  }

  function setStatus(text, active = true) {
    statusText = String(text || '点选物体或光源');
    statusActive = Boolean(active);
    syncUi();
  }

  const handlePointerDown = (event) => { if (event?.button === 2) rightMousePressed = true; };
  const handlePointerUp = (event) => { if (event?.button === 2) rightMousePressed = false; };

  function handleKeyDown(event) {
    if (disposed || !enableHotkeys || isInputFocused(event.target)) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const flyingNow = rightMousePressed || Boolean(isCameraFlying?.());
    const key = String(event.key || '').toLowerCase();

    if (key === '1') { setMode(GIZMO_MODES.TRANSLATE); return; }
    if (key === '2') { setMode(GIZMO_MODES.ROTATE); return; }
    if (key === '3') { setMode(GIZMO_MODES.SCALE); return; }
    if (key === '4') { setMode(GIZMO_MODES.UNIVERSAL); return; }
    if (key === 'l') { toggleSpace(); return; }
    if (key === 'f') { event.preventDefault?.(); onFocus?.(); return; }
    if (event.key === 'Escape') { onClear?.(); return; }
    if (flyingNow) return;
    if (key === 'w') toggleSpace();
    else if (key === 'e') setMode(GIZMO_MODES.ROTATE);
    else if (key === 'r') setMode(GIZMO_MODES.SCALE);
    else if (key === 't') setMode(GIZMO_MODES.TRANSLATE);
    else if (key === 'q') setMode(GIZMO_MODES.UNIVERSAL);
  }

  if (documentObject && container) {
    ensureToolbarStyles(documentObject);
    rootElement = documentObject.createElement('div');
    rootElement.className = 'ft-gz-bar';
    rootElement.id = 'ft-gizmo-toolbar';
    if (Number.isFinite(Number(rightOffsetPx))) rootElement.style.right = `${Math.max(8, Number(rightOffsetPx))}px`;
    const mkBtn = (id, label, title, onClick) => {
      const b = documentObject.createElement('button');
      b.id = id; b.type = 'button'; b.className = 'ft-gz-btn'; b.textContent = label; b.title = title;
      b.addEventListener?.('click', onClick);
      return b;
    };
    const mkSep = () => { const s = documentObject.createElement('span'); s.className = 'ft-gz-sep'; return s; };

    universalButton = mkBtn('btn-gz-all', '全能 (Q)', '全能合一变换工具 (Q/4)', () => setMode(GIZMO_MODES.UNIVERSAL));
    moveButton = mkBtn('btn-gz-move', '平移 (T)', '平移变换工具 (T/1)', () => setMode(GIZMO_MODES.TRANSLATE));
    rotateButton = mkBtn('btn-gz-rot', '旋转 (E)', '旋转变换工具 (E/2)', () => setMode(GIZMO_MODES.ROTATE));
    scaleButton = mkBtn('btn-gz-scale', '缩放 (R)', '缩放变换工具 (R/3)', () => setMode(GIZMO_MODES.SCALE));
    spaceButton = mkBtn('btn-gz-space', '世界轴 (W)', '切换世界/本地坐标系 (W/L)', toggleSpace);
    focusButton = mkBtn('btn-gz-focus', '聚焦 (F)', '平滑聚焦当前选中目标 (F)', () => onFocus?.());
    clearButton = mkBtn('btn-gz-clear', '取消', '取消选中 (Esc)', () => onClear?.());

    gizmoSplitWrap = documentObject.createElement('div');
    gizmoSplitWrap.className = 'ft-gz-split';
    if (gizmoSplitWrap.dataset) gizmoSplitWrap.dataset.ftGizmoSplit = '1';
    gizmoToggleBtn = documentObject.createElement('button');
    gizmoToggleBtn.id = 'btn-gz-toggle'; gizmoToggleBtn.type = 'button'; gizmoToggleBtn.className = 'ft-gz-split-main';
    if (gizmoToggleBtn.dataset) gizmoToggleBtn.dataset.action = 'toggle-gizmos';
    const gzIco = createFtIcon('gizmo', { doc: documentObject, size: 13 });
    if (gzIco) gizmoToggleBtn.appendChild(gzIco);
    const gzLbl = documentObject.createElement('span'); gzLbl.textContent = 'Gizmos';
    gizmoToggleBtn.appendChild(gzLbl);
    gizmoToggleBtn.addEventListener?.('click', () => setGizmosEnabled(!gizmosEnabled));

    gizmoCaretBtn = documentObject.createElement('button');
    gizmoCaretBtn.id = 'btn-gz-settings'; gizmoCaretBtn.type = 'button'; gizmoCaretBtn.className = 'ft-gz-split-caret';
    gizmoCaretBtn.textContent = '▾'; gizmoCaretBtn.title = '打开 / 收起 Gizmos 设置面板 (Shift+G)';
    if (gizmoCaretBtn.dataset) gizmoCaretBtn.dataset.action = 'open-gizmos-settings';
    gizmoCaretBtn.addEventListener?.('click', () => {
      if (gizmoSettingsPanel?.toggle) gizmoSettingsPanel.toggle();
      onToggleGizmoSettings?.();
    });
    gizmoSplitWrap.appendChild(gizmoToggleBtn);
    gizmoSplitWrap.appendChild(gizmoCaretBtn);

    statusElement = documentObject.createElement('span');
    statusElement.id = 'st-pick';
    statusElement.className = 'ft-gz-status idle';

    for (const node of [
      universalButton, moveButton, rotateButton, scaleButton, mkSep(),
      spaceButton, focusButton, clearButton, mkSep(),
      gizmoSplitWrap, mkSep(), statusElement,
    ]) rootElement.appendChild(node);
    container.appendChild(rootElement);
    syncUi();
  }

  const unsubStore = gizmoSettingsStore?.subscribe?.((st) => {
    gizmosEnabled = Boolean(st.enabled);
    syncUi();
  }) || (() => {});

  if (windowObj && enableHotkeys) {
    windowObj.addEventListener('keydown', handleKeyDown);
    windowObj.addEventListener('pointerdown', handlePointerDown, true);
    windowObj.addEventListener('pointerup', handlePointerUp, true);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubStore();
    if (windowObj && enableHotkeys) {
      windowObj.removeEventListener('keydown', handleKeyDown);
      windowObj.removeEventListener('pointerdown', handlePointerDown, true);
      windowObj.removeEventListener('pointerup', handlePointerUp, true);
    }
    if (rootElement?.remove) rootElement.remove();
    else rootElement?.parentNode?.removeChild?.(rootElement);
    rootElement = null;
  }

  return {
    get element() { return rootElement; },
    getMode: () => mode,
    getSpace: () => space,
    isGizmosEnabled: () => gizmosEnabled,
    setMode, setSpace, toggleSpace, setGizmosEnabled, setStatus,
    syncFromOverlay() {
      if (gizmoOverlay?.getMode) mode = gizmoOverlay.getMode();
      if (gizmoOverlay?.getSpace) space = gizmoOverlay.getSpace();
      syncUi();
    },
    dispose,
  };
}
