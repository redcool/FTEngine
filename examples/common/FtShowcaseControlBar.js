// FtShowcaseControlBar.js — 全景展示台统一底部极简悬浮操控条（相机提示 + 60/120/无上限护温三档 + 实时 FPS · <=240L）。
// 兼容 data-ft-showcase-cam-hud="1" 检测标记，纯 DOM textContent 创建，支持一键折叠不挡画面。

import { FT_THERMAL_PACING_MODES } from '../../foundation/render-pipeline/FtUncappedFrameLoop.js';

const PACING_ITEMS = [
  { mode: FT_THERMAL_PACING_MODES.VSYNC_60, label: '60护温' },
  { mode: FT_THERMAL_PACING_MODES.PACED_120, label: '120Hz' },
  { mode: FT_THERMAL_PACING_MODES.UNCAPPED, label: '无上限' },
];

const SHORT_CAM_HINT =
  'Alt+左 环绕 · Alt+右 缩放 · 中键 平移 · 右键+WASD 飞行 · 滚轮 推进 · 左键 点选 · F 聚焦';

/** 创建全景展示台统一底部悬浮操控条。 */
export function createFtShowcaseControlBar({
  doc = typeof document !== 'undefined' ? document : null,
  parent = null,
  bottomPx = 10,
  cameraMode = 'ft_vm',
  pickingEnabled = true,
  initialPacing = FT_THERMAL_PACING_MODES.VSYNC_60,
  showPacingControls = true,
  onPacingChange = null,
  onFocusSelected = null,
} = {}) {
  const hostEl = parent || doc?.body || null;
  if (!doc || typeof doc.createElement !== 'function' || !hostEl) {
    return {
      setPacing() {},
      updateStats() {},
      updateSelection() {},
      setCollapsed() {},
      getElement: () => null,
      dispose() {},
    };
  }

  // 移除可能残留的旧版独立相机提示条，避免底部双条重叠
  if (cameraMode === 'ft_vm' && typeof doc.querySelector === 'function') {
    const oldCamHud = doc.querySelector('[data-ft-showcase-cam-hud="1"]');
    if (oldCamHud) oldCamHud.remove?.();
  }

  let disposed = false;
  let collapsed = false;
  let curPacing = initialPacing;
  const posMode = (doc.body && hostEl !== doc.body) ? 'absolute' : 'fixed';

  const bar = doc.createElement('div');
  bar.dataset.ftShowcaseControlBar = '1';
  if (cameraMode === 'ft_vm') bar.dataset.ftShowcaseCamHud = '1';
  bar.style.cssText = `position:${posMode};bottom:${Math.max(4, Number(bottomPx) || 10)}px;left:50%;transform:translateX(-50%);z-index:var(--z-viewport-hud,300);display:inline-flex;align-items:center;gap:8px;max-width:${posMode === 'absolute' ? 'calc(100% - 196px)' : 'calc(100vw - 196px)'};overflow:hidden;padding:4px 10px;border-radius:999px;background:rgba(10,16,29,0.84);border:1px solid rgba(56,189,248,0.38);box-shadow:0 6px 22px rgba(0,0,0,0.48);backdrop-filter:blur(7px);color:#cbd5e1;font:11px/1.35 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;white-space:nowrap;pointer-events:auto;user-select:none;`;

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.title = '折叠/展开底部操控提示';
  toggleBtn.style.cssText = 'border:none;background:rgba(56,189,248,0.16);color:#38bdf8;border-radius:999px;padding:2px 7px;cursor:pointer;font-size:10.5px;font-weight:700;';
  toggleBtn.textContent = cameraMode === 'ft_vm' ? '🎥 FT-VM' : '🎮 操控';
  bar.appendChild(toggleBtn);

  const hintSpan = doc.createElement('span');
  hintSpan.style.cssText = 'color:#cbd5e1;overflow:hidden;text-overflow:ellipsis;';
  hintSpan.textContent = cameraMode === 'ft_vm'
    ? (pickingEnabled ? SHORT_CAM_HINT : 'Alt+左 环绕 · Alt+右 缩放 · 中键 平移 · 右键+WASD 飞行 · F 聚焦')
    : '保留原生角色操控键位';
  bar.appendChild(hintSpan);

  const paceWrap = doc.createElement('div');
  paceWrap.dataset.ftShowcasePaceGroup = '1';
  paceWrap.style.cssText = showPacingControls ? 'display:inline-flex;align-items:center;gap:3px;padding-left:6px;border-left:1px solid rgba(148,163,184,0.25);' : 'display:none;';
  const paceBtns = new Map();
  const btnCleanups = [];

  for (const item of PACING_ITEMS) {
    const b = doc.createElement('button');
    b.type = 'button';
    b.dataset.ftPaceMode = item.mode;
    b.textContent = item.label;
    const onClick = () => {
      setPacing(item.mode);
      onPacingChange?.(item.mode);
    };
    b.addEventListener('click', onClick);
    btnCleanups.push(() => b.removeEventListener('click', onClick));
    paceWrap.appendChild(b);
    paceBtns.set(item.mode, b);
  }
  bar.appendChild(paceWrap);

  const fpsBadge = doc.createElement('span');
  fpsBadge.dataset.ftShowcaseFpsBadge = '1';
  fpsBadge.style.cssText = 'padding:1px 7px;border-radius:999px;background:rgba(16,185,129,0.16);border:1px solid rgba(16,185,129,0.42);color:#6ee7b7;font:700 10.5px/1.35 Consolas,monospace;';
  fpsBadge.textContent = '60 FPS';
  bar.appendChild(fpsBadge);

  const selChip = doc.createElement('button');
  selChip.type = 'button';
  selChip.dataset.ftShowcaseSelChip = '1';
  selChip.style.cssText = 'display:none;border:1px solid rgba(250,204,21,0.45);background:rgba(250,204,21,0.14);color:#fde047;border-radius:999px;padding:1px 8px;font-size:10.5px;cursor:pointer;max-width:140px;overflow:hidden;text-overflow:ellipsis;';
  const onSelClick = () => onFocusSelected?.();
  selChip.addEventListener('click', onSelClick);
  bar.appendChild(selChip);

  const onToggleClick = () => setCollapsed(!collapsed);
  toggleBtn.addEventListener('click', onToggleClick);
  hostEl.appendChild(bar);

  function syncPaceStyles() {
    for (const [mode, b] of paceBtns.entries()) {
      const active = mode === curPacing;
      const isHot = mode === FT_THERMAL_PACING_MODES.UNCAPPED && active;
      b.style.cssText = active
        ? `border:1px solid ${isHot ? '#f59e0b' : '#38bdf8'};background:${isHot ? 'rgba(245,158,11,0.25)' : 'rgba(14,165,233,0.28)'};color:${isHot ? '#fde68a' : '#e0f2fe'};border-radius:999px;padding:1px 7px;font-size:10px;font-weight:700;cursor:pointer;`
        : 'border:1px solid rgba(148,163,184,0.22);background:rgba(15,23,42,0.6);color:#94a3b8;border-radius:999px;padding:1px 7px;font-size:10px;cursor:pointer;';
    }
  }

  function setPacing(nextMode) {
    if (!PACING_ITEMS.some((x) => x.mode === nextMode)) return;
    curPacing = nextMode;
    syncPaceStyles();
  }
  syncPaceStyles();

  function setCollapsed(flag) {
    collapsed = Boolean(flag);
    hintSpan.style.display = collapsed ? 'none' : '';
  }

  function updateStats(stats = {}) {
    if (disposed) return;
    if (stats.thermalPacing && stats.thermalPacing !== curPacing) setPacing(stats.thermalPacing);
    const fps = Number(stats.fps) || 0;
    const ms = Number(stats.frameMs) || (fps > 0 ? 1000 / fps : 0);
    const isHot = curPacing === FT_THERMAL_PACING_MODES.UNCAPPED;
    fpsBadge.style.borderColor = isHot ? 'rgba(245,158,11,0.5)' : 'rgba(16,185,129,0.42)';
    fpsBadge.style.background = isHot ? 'rgba(245,158,11,0.16)' : 'rgba(16,185,129,0.16)';
    fpsBadge.style.color = isHot ? '#fcd34d' : '#6ee7b7';
    fpsBadge.textContent = fps > 0 ? `${Math.round(fps)} FPS · ${ms.toFixed(1)}ms` : '-- FPS';
  }

  function updateSelection(sel) {
    if (disposed) return;
    if (!sel) { selChip.style.display = 'none'; return; }
    selChip.style.display = 'inline-block';
    selChip.textContent = `🎯 ${String(sel.name || sel.id || '选中')}`;
  }

  return {
    setPacing,
    updateStats,
    updateSelection,
    setCollapsed,
    getElement: () => bar,
    dispose() {
      if (disposed) return;
      disposed = true;
      toggleBtn.removeEventListener('click', onToggleClick);
      selChip.removeEventListener('click', onSelClick);
      for (const fn of btnCleanups) fn();
      bar.remove?.();
    },
  };
}
