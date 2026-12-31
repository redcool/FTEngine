// V1000CanonicalMenuAndHud.js — v1000 固定 6 大 FT 主菜单、常驻不跳动 GPU 护温状态条与浮动 Statistics 性能面板（0 DOM HTML 拼接 / 0 Emoji / <=190L）。
// 100% 直连 editor/FtCanonicalEditorMenu.js 与 editor/panels/FtQuickStatisticsPanel.js 单一真源（已移除 Wave 1 并发兜底表）。

import { CANONICAL_FT_MENU_GROUPS } from '../../editor/FtCanonicalEditorMenu.js';
import { createFtQuickStatisticsPanel } from '../../editor/panels/FtQuickStatisticsPanel.js';

const STYLE_ID = 'v1000-canonical-hud-style-v1';

export const V1000_CANONICAL_MENU_GROUP_IDS = Object.freeze(CANONICAL_FT_MENU_GROUPS.map((g) => g.id));

function ensureHudStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
.v1000-menu-mount{position:fixed;top:9px;left:12px;z-index:var(--z-popover,700);display:inline-flex;align-items:center;pointer-events:auto;}
.v1000-topbar-right{position:fixed;top:9px;left:382px;z-index:var(--z-dock-panel,400);display:inline-flex;align-items:center;gap:6px;height:28px;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;user-select:none;}
.v1000-gpu-pill{display:inline-flex;align-items:center;gap:6px;height:28px;min-width:176px;padding:0 10px;border-radius:7px;border:1px solid var(--ft-border,rgba(222,217,206,0.18));background:var(--ft-surface,rgba(23,25,28,0.94));color:var(--ft-text-1,#DED9CE);font:600 11px ui-monospace,Consolas,monospace;cursor:pointer;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.36);}
.v1000-gpu-pill:hover{border-color:var(--ft-border-focus,rgba(90,143,163,0.62));}
.v1000-gpu-dot{width:7px;height:7px;border-radius:999px;background:#70AE90;flex-shrink:0;}
.v1000-gpu-pill[data-load="medium"] .v1000-gpu-dot{background:#C49B5C;}
.v1000-gpu-pill[data-load="high"] .v1000-gpu-dot{background:#D96B62;}
.v1000-stats-btn{height:28px;padding:0 10px;border-radius:7px;border:1px solid var(--ft-border,rgba(222,217,206,0.18));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font-size:11.5px;font-weight:600;cursor:pointer;white-space:nowrap;}
.v1000-stats-btn.active{border-color:var(--ft-border-focus,rgba(90,143,163,0.65));background:var(--ft-accent-bg,rgba(90,143,163,0.28));color:var(--ft-accent-hi,#72A6B9);}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

function mk(doc, tag, cls = '', text = null) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text !== null && text !== undefined) el.textContent = String(text);
  return el;
}

/** 按固定 6 大主菜单规格直连挂载 v1000 FT 菜单与发包/远程调试入口（与 v0920/v1100 100% 逐项相等）。 */
export function mountV1000CanonicalFtMenu({
  editorMod,
  container = typeof document !== 'undefined' ? document.body : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  currentScenePath = 'examples/v1000-unified-4track-webgpu-hybrid-demo.html',
  canonicalHandlers = {},
  extraMenuItems = [],
} = {}) {
  if (!editorMod || typeof editorMod.mountFtEditorMenuWithPublishLauncher !== 'function') {
    throw new TypeError('mountV1000CanonicalFtMenu: missing editorMod.mountFtEditorMenuWithPublishLauncher');
  }
  let menuMount = container;
  if (container && container.ownerDocument && container === container.ownerDocument.body && typeof container.ownerDocument.createElement === 'function') {
    ensureHudStyles(container.ownerDocument);
    menuMount = container.ownerDocument.getElementById?.('v1000-menu-mount');
    if (!menuMount) {
      menuMount = mk(container.ownerDocument, 'div', 'v1000-menu-mount');
      menuMount.id = 'v1000-menu-mount';
      container.appendChild(menuMount);
    }
  }
  return editorMod.mountFtEditorMenuWithPublishLauncher({
    container: menuMount, windowObject, currentScenePath, inline: menuMount !== container ? true : null, useCanonicalMenu: true, canonicalHandlers, extraMenuItems,
  });
}

/** 挂载顶栏右侧固定高度常驻 GPU 护温/负载徽章 + 统一 FtQuickStatisticsPanel 浮动小窗（0 px² 重叠 / 0 动态 HTML / 0 Emoji）。 */
export function createV1000PersistentGpuStatusAndStats({
  editorMod = null,
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  container = doc?.body || null,
  onCyclePacing = null,
  onVisibilityChange = null,
} = {}) {
  let open = false;
  let disposed = false;
  let extPanel = null;
  let barEl = null;
  let gpuPillEl = null;
  let gpuTextEl = null;
  let statsBtnEl = null;
  let themeMountEl = null;

  if (doc && container && typeof doc.createElement === 'function') {
    ensureHudStyles(doc);
    barEl = mk(doc, 'div', 'v1000-topbar-right');
    barEl.id = 'v1000-topbar-right';

    gpuPillEl = mk(doc, 'button', 'v1000-gpu-pill');
    gpuPillEl.type = 'button';
    gpuPillEl.id = 'v1000-gpu-status-pill';
    gpuPillEl.dataset.load = 'normal';
    gpuPillEl.title = '常驻 GPU 护温与负载状态（点击循环切换 60Hz / 120Hz / 无上限）';
    const dot = mk(doc, 'span', 'v1000-gpu-dot');
    gpuTextEl = mk(doc, 'span', '', 'GPU 60Hz 护温 · 正常');
    gpuPillEl.append(dot, gpuTextEl);
    gpuPillEl.addEventListener('click', () => onCyclePacing?.());

    statsBtnEl = mk(doc, 'button', 'v1000-stats-btn', 'Statistics');
    statsBtnEl.type = 'button';
    statsBtnEl.id = 'btn-v1000-stats-toggle';
    statsBtnEl.title = '展开 / 收起浮动性能统计小窗 (F11)';
    statsBtnEl.addEventListener('click', () => toggle());

    themeMountEl = mk(doc, 'div', '');
    themeMountEl.id = 'v1000-theme-slot';

    barEl.append(gpuPillEl, statsBtnEl, themeMountEl);
    container.appendChild(barEl);

    const makeStats = editorMod?.createFtQuickStatisticsPanel || createFtQuickStatisticsPanel;
    extPanel = makeStats({
      container, doc, windowObject: win, initiallyOpen: false, enableHotkeyF11: false,
      title: 'Statistics · 四轨遥测',
      onOpenChange: (nextOpen) => {
        open = Boolean(nextOpen);
        statsBtnEl?.classList?.toggle?.('active', open);
        onVisibilityChange?.(open);
      },
    });
    const statRoot = extPanel?.getElement?.();
    if (statRoot?.style) statRoot.style.top = '88px';
  }

  function setOpen(next) {
    if (disposed) return false;
    open = Boolean(next);
    if (extPanel) {
      if (open) extPanel.open?.();
      else extPanel.close?.();
    }
    statsBtnEl?.classList?.toggle?.('active', open);
    onVisibilityChange?.(open);
    return open;
  }

  function toggle() { return setOpen(!open); }

  function update(snap = {}) {
    if (disposed) return;
    const pacing = snap.thermalPacing || 'vsync_60';
    const paceLabel = pacing === 'vsync_60' ? '60Hz 护温' : (pacing === 'paced_120' ? '120Hz' : '无上限');
    const gpuMs = Number(snap.gpuMs) || 0;
    const frameMs = Number(snap.frameMs) || 0;
    const load = (pacing === 'uncapped' || gpuMs > 12 || frameMs > 24) ? 'high' : ((gpuMs > 6 || frameMs > 14) ? 'medium' : 'normal');
    const loadText = load === 'high' ? '高负载' : (load === 'medium' ? '中载' : '正常');
    if (gpuPillEl) gpuPillEl.dataset.load = load;
    if (gpuTextEl) gpuTextEl.textContent = `GPU ${paceLabel} · ${loadText}${gpuMs > 0 ? ` (${gpuMs.toFixed(1)}ms)` : ''}`;
    extPanel?.update?.(snap);
  }

  const onKeyDown = (ev) => {
    if (disposed || !ev) return;
    if (ev.code === 'F11' || ev.key === 'F11') { ev.preventDefault?.(); toggle(); }
  };
  win?.addEventListener?.('keydown', onKeyDown);

  return {
    toggle, setOpen, open: () => setOpen(true), close: () => setOpen(false),
    isOpen: () => open, update,
    getThemeMountElement: () => themeMountEl,
    getStatusElement: () => gpuPillEl,
    getStatsElement: () => (extPanel?.getElement?.() || null),
    dispose() {
      if (disposed) return;
      disposed = true;
      win?.removeEventListener?.('keydown', onKeyDown);
      extPanel?.dispose?.();
      barEl?.remove?.();
    },
  };
}
