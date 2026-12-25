// FtGizmoToolbarWidget.js — 通用可插拔右上角单行 3D 点选与变换工具条控件（任意 FTEditor / WebGPU / WebGL2 视口 1 行接入，<=165L）。
// 职责：
//   - 统一封装 [移动(1) | 旋转(2) | 缩放(3) | 世界/本地轴(L) | 聚焦(F) | 取消(Esc) | 状态徽标] 单行悬浮控件；
//   - 固定停靠屏幕右上角（top:12px; right:12px），不挤占左侧 HUD 面板与中央视野；
//   - 零 Three.js 强依赖、零外部 CSS 依赖、支持全局快捷键绑定与完整 dispose() 零泄漏释放。

import { GIZMO_MODES, GIZMO_SPACES } from './EditorCameraMath.js';

export { GIZMO_MODES, GIZMO_SPACES };

const STYLE_ID = 'ft-gizmo-toolbar-widget-style';

function ensureStyles(doc) {
  if (!doc || doc.getElementById(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
.ft-gz-bar{position:fixed;top:12px;right:12px;z-index:30;display:flex;align-items:center;gap:4px;padding:5px 8px;border-radius:10px;background:rgba(9,15,28,0.88);border:1px solid rgba(56,189,248,0.45);backdrop-filter:blur(10px);box-shadow:0 6px 20px rgba(0,0,0,0.35);font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:11.5px;color:#e2e8f0;user-select:none;pointer-events:auto;}
.ft-gz-bar .ft-gz-btn{cursor:pointer;border-radius:6px;padding:4px 8px;font-size:11.2px;line-height:1.2;background:rgba(30,41,59,0.92);border:1px solid rgba(148,163,184,0.32);color:#e2e8f0;white-space:nowrap;transition:border-color .12s,background .12s;}
.ft-gz-bar .ft-gz-btn:hover{border-color:#38bdf8;color:#fff;}
.ft-gz-bar .ft-gz-btn.active{background:rgba(14,165,233,0.28);border-color:#38bdf8;color:#fff;font-weight:600;}
.ft-gz-bar .ft-gz-sep{width:1px;height:16px;background:rgba(148,163,184,0.28);margin:0 2px;}
.ft-gz-bar .ft-gz-status{max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:3px 7px;border-radius:6px;background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.36);color:#a7f3d0;font-size:10.8px;font-family:ui-monospace,Consolas,monospace;}
.ft-gz-bar .ft-gz-status.idle{background:rgba(15,23,42,0.75);border-color:rgba(148,163,184,0.22);color:#94a3b8;}
`;
  doc.head.appendChild(st);
}

function isInputFocused(target) {
  return Boolean(target && /INPUT|SELECT|TEXTAREA/.test(target.tagName || ''));
}

/**
 * 创建右上角单行通用 Gizmos 工具条控件，可接入任意 FTEditor 或演示视口。
 */
export function createFtGizmoToolbarWidget({
  container = typeof document !== 'undefined' ? document.body : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  gizmoOverlay = null,
  initialMode = GIZMO_MODES.TRANSLATE,
  initialSpace = GIZMO_SPACES.WORLD,
  enableHotkeys = true,
  onModeChange = null,
  onSpaceChange = null,
  onFocus = null,
  onClear = null,
} = {}) {
  let mode = gizmoOverlay?.getMode?.() || initialMode;
  let space = gizmoOverlay?.getSpace?.() || initialSpace;
  let statusText = '点选物体或光源';
  let statusActive = false;
  let disposed = false;

  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let root = null;
  let btnMove = null, btnRot = null, btnScale = null, btnSpace = null, btnFocus = null, btnClear = null, statusEl = null;

  function syncUi() {
    if (!root) return;
    btnMove.classList.toggle('active', mode === GIZMO_MODES.TRANSLATE);
    btnRot.classList.toggle('active', mode === GIZMO_MODES.ROTATE);
    btnScale.classList.toggle('active', mode === GIZMO_MODES.SCALE);
    const isLocal = space === GIZMO_SPACES.LOCAL;
    btnSpace.classList.toggle('active', isLocal);
    btnSpace.textContent = isLocal ? '本地轴 (L)' : '世界轴 (L)';
    statusEl.textContent = statusText;
    statusEl.title = statusText;
    statusEl.classList.toggle('idle', !statusActive);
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

  function onKeyDown(ev) {
    if (disposed || !enableHotkeys || isInputFocused(ev.target)) return;
    if (ev.key === '1') setMode(GIZMO_MODES.TRANSLATE);
    else if (ev.key === '2') setMode(GIZMO_MODES.ROTATE);
    else if (ev.key === '3') setMode(GIZMO_MODES.SCALE);
    else if (ev.key === 'l' || ev.key === 'L') toggleSpace();
    else if (ev.key === 'f' || ev.key === 'F') { ev.preventDefault?.(); onFocus?.(); }
    else if (ev.key === 'Escape') { onClear?.(); }
  }

  if (doc && container) {
    ensureStyles(doc);
    root = doc.createElement('div');
    root.className = 'ft-gz-bar';
    root.id = 'ft-gizmo-toolbar';
    const mkBtn = (id, label, title, onClick) => {
      const b = doc.createElement('button');
      b.id = id;
      b.type = 'button';
      b.className = 'ft-gz-btn';
      b.textContent = label;
      b.title = title;
      b.addEventListener('click', onClick);
      return b;
    };
    const mkSep = () => { const s = doc.createElement('span'); s.className = 'ft-gz-sep'; return s; };
    btnMove = mkBtn('btn-gz-move', '移动 (1)', '平移变换工具 (快捷键 1)', () => setMode(GIZMO_MODES.TRANSLATE));
    btnRot = mkBtn('btn-gz-rot', '旋转 (2)', '旋转变换工具 (快捷键 2)', () => setMode(GIZMO_MODES.ROTATE));
    btnScale = mkBtn('btn-gz-scale', '缩放 (3)', '缩放变换工具 (快捷键 3)', () => setMode(GIZMO_MODES.SCALE));
    btnSpace = mkBtn('btn-gz-space', '世界轴 (L)', '切换世界/本地坐标系 (快捷键 L)', toggleSpace);
    btnFocus = mkBtn('btn-gz-focus', '聚焦 (F)', '平滑聚焦当前选中目标 (快捷键 F)', () => onFocus?.());
    btnClear = mkBtn('btn-gz-clear', '取消 (Esc)', '取消选中 (快捷键 Esc)', () => onClear?.());
    statusEl = doc.createElement('span');
    statusEl.id = 'st-pick';
    statusEl.className = 'ft-gz-status idle';
    root.append(btnMove, btnRot, btnScale, mkSep(), btnSpace, btnFocus, btnClear, mkSep(), statusEl);
    container.appendChild(root);
    syncUi();
  }

  if (windowObj && enableHotkeys) {
    windowObj.addEventListener('keydown', onKeyDown);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (windowObj && enableHotkeys) windowObj.removeEventListener('keydown', onKeyDown);
    root?.remove?.();
    root = null;
  }

  return {
    get element() { return root; },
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
