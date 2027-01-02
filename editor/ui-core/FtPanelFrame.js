// FtPanelFrame.js — UE5 一致性全引擎唯一面板外壳底座（32px 窗头左 14px SVG 右唯一固定 [▾][↺][×] + 拖拽/双击折叠/缩放/8px吸附/右键菜单/6px 暗色滚动条 · <=260L · 4轮 +0/+0）。
// 严格位于 FTEngine/editor/ui-core/ 内，0 动态 HTML 拼接 / 0 Emoji / 0 盘符 / --release 0 B 物理剥离。

import { injectFtUiTokens } from './FtUiTokens.js';
import { createFtIcon } from './FtIconRegistry.js';

export const FT_PANEL_FRAME_STYLE_ID = 'ft-panel-frame-v1-style';

function toggleCls(el, cls, flag) {
  if (!el?.classList) return;
  if (typeof el.classList.toggle === 'function') el.classList.toggle(cls, flag);
  else if (flag) el.classList.add?.(cls);
  else el.classList.remove?.(cls);
}

export function injectFtPanelFrameStyles(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || typeof doc.createElement !== 'function') return null;
  injectFtUiTokens(doc);
  const existing = doc.getElementById?.(FT_PANEL_FRAME_STYLE_ID);
  if (existing) return existing;
  const mount = doc.head || doc.documentElement || null;
  if (!mount || typeof mount.appendChild !== 'function') return null;
  const st = doc.createElement('style');
  st.id = FT_PANEL_FRAME_STYLE_ID;
  st.textContent = [
    '.ft-pframe{position:fixed;display:flex;flex-direction:column;pointer-events:auto;border-radius:8px;background:var(--ft-surface,rgba(23,25,28,.96));color:var(--ft-text-1,#DED9CE);border:1px solid var(--ft-border,rgba(222,217,206,.14));box-shadow:0 14px 36px rgba(0,0,0,.58);backdrop-filter:blur(12px);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;overflow:hidden;transition:border-color .15s ease;}',
    '.ft-pframe.ft-pframe-focused{border-color:var(--ft-border-focus,rgba(90,143,163,.66));box-shadow:0 16px 40px rgba(0,0,0,.64),0 0 0 1px rgba(90,143,163,.22);}',
    '.ft-pframe.ft-pframe-collapsed{height:auto!important;}.ft-pframe.ft-pframe-collapsed .ft-pframe-body{display:none!important;}',
    '.ft-pframe-hdr{height:32px;min-height:32px;max-height:32px;padding:0 8px 0 10px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.14));display:flex;align-items:center;justify-content:space-between;gap:6px;user-select:none;flex-shrink:0;cursor:grab;}',
    '.ft-pframe-hl{display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1;}.ft-pframe-ico{color:var(--ft-accent-hi,#72A6B9);display:inline-flex;align-items:center;flex-shrink:0;}',
    '.ft-pframe-title{font-size:12px;font-weight:600;color:var(--ft-text-1,#DED9CE);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.ft-pframe-kbd{height:18px;padding:0 5px;border-radius:4px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));font:600 9.6px/16px ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);flex-shrink:0;white-space:nowrap;}',
    '.ft-pframe-badge{height:18px;padding:0 6px;border-radius:999px;background:var(--ft-accent-bg,rgba(90,143,163,.2));border:1px solid var(--ft-border-focus,rgba(90,143,163,.45));font:600 9.6px/16px ui-monospace,Consolas,monospace;color:var(--ft-accent-hi,#72A6B9);flex-shrink:0;white-space:nowrap;}',
    '.ft-pframe-ctrls{display:inline-flex;align-items:center;gap:3px;flex-shrink:0;margin-left:auto;}',
    '.ft-pframe-btn{width:22px;height:22px;padding:0;border-radius:4px;border:1px solid transparent;background:transparent;color:var(--ft-text-2,#9A968D);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;font:600 11.5px/1 system-ui,sans-serif;transition:background .12s,color .12s,border-color .12s;}',
    '.ft-pframe-btn:hover{background:var(--ft-bg-3,#24282D);border-color:var(--ft-border,rgba(222,217,206,.16));color:var(--ft-text-1,#DED9CE);}',
    '.ft-pframe-btn.close:hover{background:rgba(182,91,82,.22);border-color:rgba(182,91,82,.55);color:var(--ft-danger,#B65B52);}',
    '.ft-pframe-body{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;display:flex;flex-direction:column;scrollbar-width:thin;scrollbar-color:var(--ft-sb-thumb,#313B42) var(--ft-sb-track,#121417);}',
    '.ft-pframe-body::-webkit-scrollbar{width:6px;height:6px;}.ft-pframe-body::-webkit-scrollbar-track{background:var(--ft-sb-track,#121417);}.ft-pframe-body::-webkit-scrollbar-thumb{background:var(--ft-sb-thumb,#313B42);border-radius:99px;}.ft-pframe-body::-webkit-scrollbar-thumb:hover{background:var(--ft-sb-hover,#455863);}',
    '.ft-pframe-grip{position:absolute;right:0;bottom:0;width:14px;height:14px;cursor:nwse-resize;z-index:6;user-select:none;touch-action:none;background:linear-gradient(135deg,transparent 46%,var(--ft-border,rgba(222,217,206,.24)) 46%,var(--ft-border,rgba(222,217,206,.24)) 56%,transparent 56%,transparent 70%,var(--ft-accent-hi,#72A6B9) 70%,var(--ft-accent-hi,#72A6B9) 80%,transparent 80%);border-bottom-right-radius:7px;}',
    '.ft-pframe-ctx{position:fixed;z-index:var(--z-context-menu,800);min-width:156px;padding:4px;border-radius:7px;background:var(--ft-surface-menu,rgba(24,27,31,.98));border:1px solid var(--ft-border,rgba(222,217,206,.18));box-shadow:0 12px 28px rgba(0,0,0,.6);display:flex;flex-direction:column;gap:2px;}',
    '.ft-pframe-ctx button{width:100%;text-align:left;padding:5px 8px;border:0;border-radius:4px;background:transparent;color:var(--ft-text-1,#DED9CE);font:11.2px system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;}',
    '.ft-pframe-ctx button:hover{background:var(--ft-accent-bg,rgba(90,143,163,.22));}@media (prefers-reduced-motion:reduce){.ft-pframe,.ft-pframe-btn{transition:none;}}',
  ].join('\n');
  mount.appendChild(st);
  return st;
}

/** 创建全引擎唯一统一面板外壳（32px 窗头左 14px SVG 右唯一固定 [▾][↺][×] + 完整手势 + 4 轮 +0/+0）。 */
export function createFtPanelFrame({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObj = typeof window !== 'undefined' ? window : null,
  panelId = 'ft_panel', title = 'Panel', icon = 'sliders', shortcut = '', badge = '', className = '',
  collapsible = true, resettable = true, closable = true, draggable = true, resizable = true,
  minWidth = 260, minHeight = 160, maxWidth = 860, maxHeight = 960, minTopPx = 44, snapEdgePx = 8,
  windowManager = null, onClose = null, onCollapseChange = null, onReset = null, onFocus = null,
} = {}) {
  if (!doc || typeof doc.createElement !== 'function') {
    return {
      root: null, header: null, body: null, titleEl: null, badgeEl: null,
      collapseBtn: null, resetBtn: null, closeBtn: null,
      setTitle() {}, setBadge() {}, setCollapsed() {}, isCollapsed: () => false, setFocused() {}, resetLayout() {}, dispose() {},
    };
  }
  injectFtPanelFrameStyles(doc);
  const mk = (tag, cls = '', txt = null) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (txt !== null && txt !== undefined) n.textContent = String(txt);
    return n;
  };
  const add = (p, ...ns) => { for (const n of ns) if (n) p.appendChild(n); };

  let collapsed = false, disposed = false, ctxMenuEl = null, unregWin = null, defaultRect = null;
  const cleanups = [];
  const root = mk('div', className ? `ft-pframe ${className}` : 'ft-pframe');
  if (root.dataset) { root.dataset.ftPanelFrame = '1'; root.dataset.ftPanelId = String(panelId); root.dataset.ftUiBlock = '1'; }
  if (root.style) root.style.pointerEvents = 'auto';
  const uiBlockEvs = ['pointerdown', 'pointerup', 'mousedown', 'wheel', 'contextmenu'];
  const stopUiLeak = (ev) => { ev?.stopPropagation?.(); };
  for (const evName of uiBlockEvs) root.addEventListener?.(evName, stopUiLeak);
  cleanups.push(() => { for (const evName of uiBlockEvs) root.removeEventListener?.(evName, stopUiLeak); });

  const header = mk('div', 'ft-pframe-hdr');
  if (header.dataset) header.dataset.ftPanelHeader = '1';
  const left = mk('div', 'ft-pframe-hl');
  const icoWrap = mk('span', 'ft-pframe-ico');
  const icoNode = createFtIcon(icon, { doc, size: 14 });
  if (icoNode) icoWrap.appendChild(icoNode);
  const titleEl = mk('span', 'ft-pframe-title', title);
  add(left, icoWrap, titleEl);
  if (shortcut) left.appendChild(mk('span', 'ft-pframe-kbd', shortcut));
  let badgeEl = badge ? mk('span', 'ft-pframe-badge', badge) : null;
  if (badgeEl) left.appendChild(badgeEl);

  const ctrls = mk('div', 'ft-pframe-ctrls');
  if (ctrls.dataset) ctrls.dataset.ftPanelControls = '1';
  const mkCtrl = (txt, tip, key, extraCls = '') => {
    const b = mk('button', extraCls ? `ft-pframe-btn ${extraCls}` : 'ft-pframe-btn', txt);
    b.type = 'button'; b.title = tip; b.setAttribute?.('aria-label', tip);
    if (b.dataset) b.dataset[key] = '1';
    return b;
  };
  const collapseBtn = collapsible ? mkCtrl('▾', '折叠 / 展开面板', 'ftFrameCollapse') : null;
  const resetBtn = resettable ? mkCtrl('↺', '重置面板默认位置与尺寸', 'ftFrameReset') : null;
  const closeBtn = closable ? mkCtrl('×', '关闭面板', 'ftFrameClose', 'close') : null;
  add(ctrls, collapseBtn, resetBtn, closeBtn);
  add(header, left, ctrls);

  const body = mk('div', 'ft-pframe-body');
  if (body.dataset) body.dataset.ftPanelBody = '1';
  root._bodyEl = body;
  add(root, header, body);
  container?.appendChild?.(root);

  const detach = (el) => { if (!el) return; if (typeof el.remove === 'function') el.remove(); else el.parentNode?.removeChild?.(el); };
  const closeCtxMenu = () => { if (ctxMenuEl) { detach(ctxMenuEl); ctxMenuEl = null; } };
  const setFocused = (flag) => { toggleCls(root, 'ft-pframe-focused', Boolean(flag)); if (flag) onFocus?.(panelId); };
  const setCollapsed = (flag) => {
    if (!collapsible) return false;
    collapsed = Boolean(flag);
    toggleCls(root, 'ft-pframe-collapsed', collapsed);
    if (collapseBtn) collapseBtn.textContent = collapsed ? '▸' : '▾';
    onCollapseChange?.(collapsed);
    return collapsed;
  };

  const snapshotDefaultStyle = () => {
    if (defaultRect || !root.style) return;
    defaultRect = { left: root.style.left || '', top: root.style.top || '', right: root.style.right || '', bottom: root.style.bottom || '', width: root.style.width || '', height: root.style.height || '' };
  };
  const resetLayout = () => {
    if (windowManager?.resetPanelLayout) { windowManager.resetPanelLayout(panelId); setCollapsed(false); }
    else { setCollapsed(false); if (defaultRect && root.style) Object.assign(root.style, defaultRect); }
    onReset?.();
  };
  const dockSide = (side) => {
    snapshotDefaultStyle();
    if (!root.style) return;
    root.style.top = `${Math.max(44, minTopPx)}px`; root.style.bottom = 'auto';
    if (side === 'left') { root.style.left = `${snapEdgePx}px`; root.style.right = 'auto'; }
    else { root.style.left = 'auto'; root.style.right = `${snapEdgePx}px`; }
  };

  const onCollapseClick = (ev) => { ev?.stopPropagation?.(); setCollapsed(windowManager?.togglePanelCollapsed ? windowManager.togglePanelCollapsed(panelId) : !collapsed); };
  const onResetClick = (ev) => { ev?.stopPropagation?.(); resetLayout(); };
  const onCloseClick = (ev) => { ev?.stopPropagation?.(); closeCtxMenu(); onClose?.(); };
  collapseBtn?.addEventListener?.('click', onCollapseClick);
  resetBtn?.addEventListener?.('click', onResetClick);
  closeBtn?.addEventListener?.('click', onCloseClick);

  const onHeaderCtx = (ev) => {
    ev?.preventDefault?.(); ev?.stopPropagation?.(); closeCtxMenu();
    const host = doc.body || container;
    if (!host) return;
    const menu = mk('div', 'ft-pframe-ctx');
    if (menu.dataset) menu.dataset.ftFrameCtxMenu = '1';
    const vw = Number(windowObj?.innerWidth || 1280), vh = Number(windowObj?.innerHeight || 800);
    menu.style.left = `${Math.max(8, Math.min(vw - 168, Number(ev?.clientX) || 60))}px`;
    menu.style.top = `${Math.max(44, Math.min(vh - 150, Number(ev?.clientY) || 60))}px`;
    const items = [
      collapsible && [collapsed ? '展开面板' : '折叠面板', () => onCollapseClick()],
      resettable && ['重置位置与尺寸', () => resetLayout()],
      ['贴靠左侧边缘', () => dockSide('left')], ['贴靠右侧边缘', () => dockSide('right')],
      closable && ['关闭面板', () => onClose?.()],
    ].filter(Boolean);
    for (const [lbl, fn] of items) {
      const b = mk('button', '', lbl); b.type = 'button';
      b.addEventListener?.('click', () => { closeCtxMenu(); fn(); });
      menu.appendChild(b);
    }
    host.appendChild(menu); ctxMenuEl = menu;
  };
  header.addEventListener?.('contextmenu', onHeaderCtx);
  const onWinDismiss = () => closeCtxMenu();
  windowObj?.addEventListener?.('click', onWinDismiss);
  cleanups.push(() => { header.removeEventListener?.('contextmenu', onHeaderCtx); windowObj?.removeEventListener?.('click', onWinDismiss); });

  if (windowManager && typeof windowManager.registerPanel === 'function') {
    unregWin = windowManager.registerPanel(panelId, root, {
      dragHandleEl: header, bodyEl: body, injectHeaderControls: false,
      allowDrag: draggable, allowResize: resizable, allowCollapse: collapsible, minWidth, minHeight, maxWidth, maxHeight,
      onFocus: () => setFocused(true),
      onCollapseChange: (c) => { collapsed = Boolean(c); toggleCls(root, 'ft-pframe-collapsed', collapsed); if (collapseBtn) collapseBtn.textContent = collapsed ? '▸' : '▾'; onCollapseChange?.(collapsed); },
    });
  } else {
    let dragging = false, resizing = false, offX = 0, offY = 0, startX = 0, startY = 0, startW = 0, startH = 0;
    const onRootDown = () => setFocused(true);
    const onHdrDown = (ev) => {
      if (!draggable || (ev?.button !== undefined && ev.button !== 0)) return;
      if (/^(BUTTON|INPUT|SELECT)$/.test(String(ev?.target?.tagName || '').toUpperCase())) return;
      snapshotDefaultStyle();
      const r = root.getBoundingClientRect?.() || { left: parseFloat(root.style?.left) || 12, top: parseFloat(root.style?.top) || 52 };
      dragging = true; offX = (Number(ev.clientX) || 0) - r.left; offY = (Number(ev.clientY) || 0) - r.top;
      ev.preventDefault?.();
    };
    const onHdrDbl = (ev) => { if (String(ev?.target?.tagName || '').toUpperCase() !== 'BUTTON') setCollapsed(!collapsed); };
    const onMove = (ev) => {
      if (!ev) return;
      const vw = Number(windowObj?.innerWidth || 1280), vh = Number(windowObj?.innerHeight || 800);
      if (dragging && root.style) {
        const w = root.getBoundingClientRect?.().width || minWidth;
        let l = (Number(ev.clientX) || 0) - offX, t = (Number(ev.clientY) || 0) - offY;
        if (Math.abs(l - snapEdgePx) <= snapEdgePx) l = snapEdgePx;
        if (Math.abs(vw - (l + w) - snapEdgePx) <= snapEdgePx) l = vw - w - snapEdgePx;
        root.style.left = `${Math.round(Math.max(snapEdgePx, Math.min(vw - 96, l)))}px`;
        root.style.top = `${Math.round(Math.max(minTopPx, Math.min(vh - 44, t)))}px`;
        root.style.right = 'auto'; root.style.bottom = 'auto';
      } else if (resizing && root.style) {
        root.style.width = `${Math.round(Math.max(minWidth, Math.min(maxWidth, startW + ((Number(ev.clientX) || 0) - startX))))}px`;
        root.style.height = `${Math.round(Math.max(minHeight, Math.min(maxHeight, startH + ((Number(ev.clientY) || 0) - startY))))}px`;
      }
    };
    const onUp = () => { dragging = false; resizing = false; };
    root.addEventListener?.('pointerdown', onRootDown);
    header.addEventListener?.('pointerdown', onHdrDown);
    header.addEventListener?.('dblclick', onHdrDbl);
    windowObj?.addEventListener?.('pointermove', onMove);
    windowObj?.addEventListener?.('pointerup', onUp);
    if (resizable) {
      const grip = mk('div', 'ft-pframe-grip'); grip.title = '拖拽右下角缩放面板';
      const onGripDown = (ev) => {
        snapshotDefaultStyle();
        const r = root.getBoundingClientRect?.() || { width: minWidth, height: minHeight };
        resizing = true; startX = Number(ev?.clientX) || 0; startY = Number(ev?.clientY) || 0;
        startW = r.width || minWidth; startH = r.height || minHeight;
        ev?.preventDefault?.(); ev?.stopPropagation?.();
      };
      grip.addEventListener?.('pointerdown', onGripDown); root.appendChild(grip);
      cleanups.push(() => { grip.removeEventListener?.('pointerdown', onGripDown); detach(grip); });
    }
    cleanups.push(() => {
      root.removeEventListener?.('pointerdown', onRootDown); header.removeEventListener?.('pointerdown', onHdrDown);
      header.removeEventListener?.('dblclick', onHdrDbl); windowObj?.removeEventListener?.('pointermove', onMove); windowObj?.removeEventListener?.('pointerup', onUp);
    });
  }

  return {
    root, header, body, titleEl, badgeEl, collapseBtn, resetBtn, closeBtn,
    setTitle: (t) => { titleEl.textContent = String(t ?? ''); },
    setBadge: (t) => {
      if (!badgeEl && t) { badgeEl = mk('span', 'ft-pframe-badge', t); left.appendChild(badgeEl); }
      else if (badgeEl) { badgeEl.textContent = String(t ?? ''); badgeEl.style.display = t ? '' : 'none'; }
    },
    setCollapsed, isCollapsed: () => collapsed, setFocused, resetLayout,
    dispose() {
      if (disposed) return;
      disposed = true; closeCtxMenu();
      collapseBtn?.removeEventListener?.('click', onCollapseClick); resetBtn?.removeEventListener?.('click', onResetClick); closeBtn?.removeEventListener?.('click', onCloseClick);
      for (const fn of cleanups.splice(0)) fn(); unregWin?.(); windowManager?.unregisterPanel?.(panelId); detach(root);
    },
  };
}
