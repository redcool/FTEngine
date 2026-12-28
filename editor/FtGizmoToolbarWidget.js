// FtGizmoToolbarWidget.js — 通用右上角单行 TSR / 全能变换工具条控件（UE/Unity 风格，飞控按键零冲突 · <=190L）。
// 快捷键策略（严格防撞 WASD 自由飞控）：
//   - 按住鼠标右键（或 isCameraFlying() 返回 true）时，W/A/S/D/E/Q 完全让渡给相机自由飞行；
//   - 正常编辑选择态下：Q/4=全能合一(All) · T/1=平移 · E/2=旋转 · R/3=缩放 · W/L=切换世界/本地坐标 · F=聚焦 · Esc=取消选中。

import { GIZMO_MODES, GIZMO_SPACES } from './EditorCameraMath.js';

export { GIZMO_MODES, GIZMO_SPACES };

const STYLE_ELEMENT_ID = 'ft-gizmo-toolbar-widget-style';

function ensureToolbarStyles(documentObject) {
  if (!documentObject || documentObject.getElementById(STYLE_ELEMENT_ID)) return;
  const styleElement = documentObject.createElement('style');
  styleElement.id = STYLE_ELEMENT_ID;
  styleElement.textContent = `
.ft-gz-bar{position:fixed;top:10px;right:12px;z-index:19400;display:flex;align-items:center;gap:4px;padding:4px 8px;border-radius:9px;background:rgba(9,15,28,0.9);border:1px solid rgba(56,189,248,0.45);backdrop-filter:blur(10px);box-shadow:0 6px 20px rgba(0,0,0,0.38);font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:11.2px;color:#e2e8f0;user-select:none;pointer-events:auto;}
.ft-gz-bar .ft-gz-btn{cursor:pointer;border-radius:6px;padding:4px 7px;font-size:11px;line-height:1.2;background:rgba(30,41,59,0.92);border:1px solid rgba(148,163,184,0.32);color:#e2e8f0;white-space:nowrap;transition:border-color .12s,background .12s;}
.ft-gz-bar .ft-gz-btn:hover{border-color:#38bdf8;color:#fff;}
.ft-gz-bar .ft-gz-btn.active{background:rgba(14,165,233,0.3);border-color:#38bdf8;color:#fff;font-weight:600;}
.ft-gz-bar .ft-gz-sep{width:1px;height:15px;background:rgba(148,163,184,0.28);margin:0 2px;}
.ft-gz-bar .ft-gz-status{max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:3px 7px;border-radius:6px;background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.36);color:#a7f3d0;font-size:10.5px;font-family:ui-monospace,Consolas,monospace;}
.ft-gz-bar .ft-gz-status.idle{background:rgba(15,23,42,0.75);border-color:rgba(148,163,184,0.22);color:#94a3b8;}
`;
  documentObject.head.appendChild(styleElement);
}

function isInputFocused(target) {
  return Boolean(target && /INPUT|SELECT|TEXTAREA/.test(target.tagName || ''));
}

/** 创建右上角通用 TSR / 全能 Gizmos 工具条控件（零 Three.js 强依赖、兼容 Node 无头单测）。 */
export function createFtGizmoToolbarWidget({
  container = typeof document !== 'undefined' ? document.body : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  gizmoOverlay = null,
  initialMode = GIZMO_MODES.UNIVERSAL,
  initialSpace = GIZMO_SPACES.WORLD,
  rightOffsetPx = 12,
  enableHotkeys = true,
  isCameraFlying = null,
  onModeChange = null,
  onSpaceChange = null,
  onFocus = null,
  onClear = null,
} = {}) {
  let mode = gizmoOverlay?.getMode?.() || initialMode;
  let space = gizmoOverlay?.getSpace?.() || initialSpace;
  let statusText = '点选物体或光源';
  let statusActive = false;
  let rightMousePressed = false;
  let disposed = false;

  const documentObject = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let rootElement = null;
  let universalButton = null;
  let moveButton = null;
  let rotateButton = null;
  let scaleButton = null;
  let spaceButton = null;
  let focusButton = null;
  let clearButton = null;
  let statusElement = null;

  function syncUi() {
    if (!rootElement) return;
    universalButton.classList.toggle('active', mode === GIZMO_MODES.UNIVERSAL);
    moveButton.classList.toggle('active', mode === GIZMO_MODES.TRANSLATE);
    rotateButton.classList.toggle('active', mode === GIZMO_MODES.ROTATE);
    scaleButton.classList.toggle('active', mode === GIZMO_MODES.SCALE);
    const isLocal = space === GIZMO_SPACES.LOCAL;
    spaceButton.classList.toggle('active', isLocal);
    spaceButton.textContent = isLocal ? '本地轴 (W)' : '世界轴 (W)';
    statusElement.textContent = statusText;
    statusElement.title = statusText;
    statusElement.classList.toggle('idle', !statusActive);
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

  function toggleSpace() {
    setSpace(space === GIZMO_SPACES.WORLD ? GIZMO_SPACES.LOCAL : GIZMO_SPACES.WORLD);
  }

  function setStatus(text, active = true) {
    statusText = String(text || '点选物体或光源');
    statusActive = Boolean(active);
    syncUi();
  }

  function handlePointerDown(event) {
    if (event?.button === 2) rightMousePressed = true;
  }
  function handlePointerUp(event) {
    if (event?.button === 2) rightMousePressed = false;
  }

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

    // 仅在未按住右键飞控时，响应 UE/自定义单键快捷键（W=世界/本地，E=旋转，R=缩放，T=平移，Q=全能）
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
    const createButton = (id, label, title, onClick) => {
      const button = documentObject.createElement('button');
      button.id = id;
      button.type = 'button';
      button.className = 'ft-gz-btn';
      button.textContent = label;
      button.title = title;
      button.addEventListener('click', onClick);
      return button;
    };
    const createSeparator = () => {
      const separator = documentObject.createElement('span');
      separator.className = 'ft-gz-sep';
      return separator;
    };
    universalButton = createButton('btn-gz-all', '全能 (Q)', '全能合一变换工具：同屏平移+旋转弧+轴向/整体缩放 (Q/4)', () => setMode(GIZMO_MODES.UNIVERSAL));
    moveButton = createButton('btn-gz-move', '平移 (T)', '平移变换工具 (T/1)', () => setMode(GIZMO_MODES.TRANSLATE));
    rotateButton = createButton('btn-gz-rot', '旋转 (E)', '旋转变换工具 (E/2)', () => setMode(GIZMO_MODES.ROTATE));
    scaleButton = createButton('btn-gz-scale', '缩放 (R)', '缩放变换工具 (R/3)', () => setMode(GIZMO_MODES.SCALE));
    spaceButton = createButton('btn-gz-space', '世界轴 (W)', '切换世界/本地坐标系 (W/L，右键飞控时不触发)', toggleSpace);
    focusButton = createButton('btn-gz-focus', '聚焦 (F)', '平滑聚焦当前选中目标 (F)', () => onFocus?.());
    clearButton = createButton('btn-gz-clear', '取消', '取消选中 (Esc)', () => onClear?.());
    statusElement = documentObject.createElement('span');
    statusElement.id = 'st-pick';
    statusElement.className = 'ft-gz-status idle';
    rootElement.append(
      universalButton, moveButton, rotateButton, scaleButton,
      createSeparator(), spaceButton, focusButton, clearButton,
      createSeparator(), statusElement
    );
    container.appendChild(rootElement);
    syncUi();
  }

  if (windowObj && enableHotkeys) {
    windowObj.addEventListener('keydown', handleKeyDown);
    windowObj.addEventListener('pointerdown', handlePointerDown, true);
    windowObj.addEventListener('pointerup', handlePointerUp, true);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (windowObj && enableHotkeys) {
      windowObj.removeEventListener('keydown', handleKeyDown);
      windowObj.removeEventListener('pointerdown', handlePointerDown, true);
      windowObj.removeEventListener('pointerup', handlePointerUp, true);
    }
    rootElement?.remove?.();
    rootElement = null;
  }

  return {
    get element() { return rootElement; },
    getMode: () => mode,
    getSpace: () => space,
    setMode,
    setSpace,
    toggleSpace,
    setStatus,
    syncFromOverlay() {
      if (gizmoOverlay?.getMode) mode = gizmoOverlay.getMode();
      if (gizmoOverlay?.getSpace) space = gizmoOverlay.getSpace();
      syncUi();
    },
    dispose,
  };
}
