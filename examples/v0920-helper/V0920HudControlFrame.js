// V0920HudControlFrame.js — v0920 左侧主控台 #hud UE5 统一 32px 窗头（[▾][↺][×] · 拖拽/双击折叠/重置/热键H · 0 Emoji · 0 .innerHTML · <=200L · 决策 #167）。

import { createFtIcon } from '../../editor/ui-core/FtIconRegistry.js';

const HUD_FRAME_STYLE_ID = 'ft-v0920-hud-frame-style';

function ensureHudFrameStyles(doc) {
  if (!doc || !doc.head || doc.getElementById?.(HUD_FRAME_STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = HUD_FRAME_STYLE_ID;
  st.textContent = `
#hud[data-ft-panel-frame="1"]{padding:0!important;overflow:hidden!important;display:flex;flex-direction:column;width:388px;max-width:calc(100vw - 24px);max-height:calc(100vh - 58px);border-radius:8px;background:var(--ft-surface,rgba(23,25,28,0.95));border:1px solid var(--ft-border,rgba(222,217,206,0.14));box-shadow:0 12px 32px rgba(0,0,0,0.48);color:var(--ft-text-1,#DED9CE);transition:border-color 150ms ease-out;}
#hud[data-ft-panel-frame="1"].ft-frame-focused{border-color:var(--ft-border-focus,rgba(90,143,163,0.62));}
#hud[data-ft-panel-frame="1"].hidden{display:none!important;}
#hud[data-ft-panel-frame="1"].collapsed{width:280px!important;height:auto!important;max-height:34px!important;}
#hud[data-ft-panel-frame="1"].collapsed .hud-body{display:none!important;}
.ft-hud-frame-hdr{height:32px;min-height:32px;max-height:32px;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:0 8px 0 10px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,0.08));cursor:grab;user-select:none;flex-shrink:0;}
.ft-hud-frame-hdr:active{cursor:grabbing;}
.ft-hud-frame-left{display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto;overflow:hidden;}
.ft-hud-frame-title{font-size:12px;font-weight:600;color:var(--ft-text-1,#DED9CE);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:0.2px;}
.ft-hud-frame-kbd{font:600 9.6px/1 ui-monospace,Consolas,monospace;padding:2px 5px;border-radius:4px;background:var(--ft-bg-3,#24282D);border:1px solid var(--ft-border-subtle,rgba(222,217,206,0.1));color:var(--ft-text-2,#9A968D);flex-shrink:0;}
.ft-hud-frame-actions{display:flex;align-items:center;gap:3px;flex:0 0 auto;}
.ft-frame-act-btn{width:22px;height:22px;padding:0;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;border:1px solid transparent;background:transparent;color:var(--ft-text-2,#9A968D);font:600 12px/1 system-ui,"Segoe UI",sans-serif;cursor:pointer;flex-shrink:0;transition:background-color 120ms ease-out,color 120ms ease-out,border-color 120ms ease-out;}
.ft-frame-act-btn:hover{background:var(--ft-bg-4,#2D3238);border-color:var(--ft-border,rgba(222,217,206,0.16));color:var(--ft-text-1,#DED9CE);}
.ft-frame-act-btn[data-ft-frame-close="1"]:hover{background:rgba(182,91,82,0.22);border-color:var(--ft-danger,#B65B52);color:var(--ft-danger,#B65B52);}
#hud[data-ft-panel-frame="1"] .hud-body{padding:9px 10px 10px;overflow-y:auto;overflow-x:hidden;flex:1 1 auto;scrollbar-width:thin;scrollbar-color:var(--ft-sb-thumb,#313B42) var(--ft-sb-track,#121417);}
#hud[data-ft-panel-frame="1"] .hud-body::-webkit-scrollbar{width:6px;height:6px;}
#hud[data-ft-panel-frame="1"] .hud-body::-webkit-scrollbar-track{background:var(--ft-sb-track,#121417);border-radius:99px;}
#hud[data-ft-panel-frame="1"] .hud-body::-webkit-scrollbar-thumb{background:var(--ft-sb-thumb,#313B42);border-radius:99px;}
#hud[data-ft-panel-frame="1"] .hud-body::-webkit-scrollbar-thumb:hover{background:var(--ft-sb-hover,#455863);}
@media (prefers-reduced-motion:reduce){#hud[data-ft-panel-frame="1"],.ft-frame-act-btn{transition:none!important;}}
`;
  doc.head.appendChild(st);
}

/** 为 v0920 左侧 #hud 挂载 UE5 统一 32px 窗头（左 14px SVG + 标题 + 徽章，右固定 [▾][↺][×]，热键 H 呼出，4 轮 +0/+0）。 */
export function mountV0920HudControlFrame({
  hudEl,
  doc = hudEl?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObj = typeof window !== 'undefined' ? window : null,
  windowManager = null,
  panelId = 'ft_scene_hud',
  title = '场景与渲染控制',
  shortcut = 'H',
  defaultLeftPx = 12,
  defaultTopPx = 46,
  defaultWidthPx = 388,
  isHotkeyBlocked = null,
  onVisibilityChange = null,
} = {}) {
  if (!hudEl || !doc || typeof doc.createElement !== 'function') {
    return { headerEl: null, isVisible: false, isCollapsed: false, show() {}, hide() {}, toggleVisible() {}, setCollapsed() {}, resetLayout() {}, dispose() {} };
  }
  ensureHudFrameStyles(doc);
  let disposed = false, visible = !hudEl.classList?.contains('hidden'), collapsed = Boolean(hudEl.classList?.contains('collapsed'));
  const bodyEl = hudEl.querySelector?.('.hud-body') || null;
  const legacyH1 = hudEl.querySelector?.('h1') || null;
  const badgeEl = hudEl.querySelector?.('#st-badge') || null;
  hudEl.dataset.ftPanelFrame = '1'; hudEl.dataset.ftPanelId = panelId;

  const hdr = doc.createElement('div'); hdr.className = 'ft-hud-frame-hdr'; hdr.dataset.ftFrameHeader = '1';
  const left = doc.createElement('div'); left.className = 'ft-hud-frame-left';
  const ico = createFtIcon('sliders', { doc, size: 14, color: 'var(--ft-accent-hi, #72A6B9)' });
  if (ico) left.appendChild(ico);
  const titleEl = doc.createElement('span'); titleEl.className = 'ft-hud-frame-title'; titleEl.textContent = title;
  left.appendChild(titleEl);
  if (badgeEl) { if (badgeEl.style) badgeEl.style.flexShrink = '0'; left.appendChild(badgeEl); }
  if (shortcut) {
    const kbd = doc.createElement('span'); kbd.className = 'ft-hud-frame-kbd'; kbd.textContent = shortcut;
    kbd.title = `按 ${shortcut} 键切换主控台显示/隐藏`; left.appendChild(kbd);
  }

  const actions = doc.createElement('div'); actions.className = 'ft-hud-frame-actions';
  const mkAct = (glyph, dsKey, aria, tip, id = '') => {
    const b = doc.createElement('button');
    b.type = 'button'; if (id) b.id = id;
    b.className = 'ft-frame-act-btn'; b.dataset[dsKey] = '1';
    b.setAttribute?.('aria-label', aria); b.title = tip; b.textContent = glyph;
    return b;
  };
  const btnCollapse = mkAct(collapsed ? '▸' : '▾', 'ftFrameCollapse', '折叠或展开主控台', '折叠 / 展开（双击标题栏）', 'btn-collapse');
  const btnReset = mkAct('↺', 'ftFrameReset', '重置主控台位置与尺寸', '重置默认位置与尺寸');
  const btnClose = mkAct('×', 'ftFrameClose', '隐藏主控台', `隐藏面板（按 ${shortcut} 键重新呼出）`);
  actions.append(btnCollapse, btnReset, btnClose);
  hdr.append(left, actions);

  if (legacyH1 && legacyH1.parentNode === hudEl) { hudEl.insertBefore(hdr, legacyH1); legacyH1.remove(); }
  else if (hudEl.firstChild) hudEl.insertBefore(hdr, hudEl.firstChild);
  else hudEl.appendChild(hdr);

  const unregWin = windowManager?.registerPanel?.(panelId, hudEl, {
    dragHandleEl: hdr, bodyEl, injectHeaderControls: false, allowCollapse: false, minWidth: 320, minHeight: 180, maxWidth: 680,
  });

  function setCollapsed(next) {
    if (disposed) return collapsed;
    collapsed = Boolean(next); hudEl.classList?.toggle('collapsed', collapsed); btnCollapse.textContent = collapsed ? '▸' : '▾';
    return collapsed;
  }
  function setVisible(next) {
    if (disposed) return visible;
    visible = Boolean(next); hudEl.classList?.toggle('hidden', !visible);
    if (visible) windowManager?.bringToFront?.(panelId);
    onVisibilityChange?.(visible);
    return visible;
  }
  function resetLayout() {
    if (disposed) return;
    windowManager?.resetPanelLayout?.(panelId);
    if (hudEl.style) {
      hudEl.style.left = `${defaultLeftPx}px`; hudEl.style.top = `${defaultTopPx}px`;
      hudEl.style.right = 'auto'; hudEl.style.bottom = 'auto';
      hudEl.style.width = `${defaultWidthPx}px`; hudEl.style.height = ''; hudEl.style.transform = 'none';
    }
    setCollapsed(false);
    if (!visible) setVisible(true);
  }

  const onCollapseClick = (ev) => { ev?.stopPropagation?.(); setCollapsed(!collapsed); };
  const onResetClick = (ev) => { ev?.stopPropagation?.(); resetLayout(); };
  const onCloseClick = (ev) => { ev?.stopPropagation?.(); setVisible(false); };
  const onHdrDblClick = (ev) => {
    const tag = String(ev?.target?.tagName || '').toUpperCase();
    if (tag === 'BUTTON' || ev?.target?.closest?.('button')) return;
    setCollapsed(!collapsed);
  };
  const onHudDown = () => { hudEl.classList?.add('ft-frame-focused'); };
  const onKeyDown = (ev) => {
    if (!ev || ev.code !== 'KeyH' || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
    const tag = String(ev.target?.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || isHotkeyBlocked?.()) return;
    ev.preventDefault?.();
    setVisible(!visible);
  };

  btnCollapse.addEventListener('click', onCollapseClick); btnReset.addEventListener('click', onResetClick);
  btnClose.addEventListener('click', onCloseClick); hdr.addEventListener('dblclick', onHdrDblClick);
  hudEl.addEventListener?.('pointerdown', onHudDown, true); windowObj?.addEventListener?.('keydown', onKeyDown);

  return {
    headerEl: hdr, get isVisible() { return visible; }, get isCollapsed() { return collapsed; },
    show: () => setVisible(true), hide: () => setVisible(false), toggleVisible: () => setVisible(!visible),
    setVisible, setCollapsed, toggleCollapsed: () => setCollapsed(!collapsed), resetLayout,
    dispose() {
      if (disposed) return;
      disposed = true;
      btnCollapse.removeEventListener('click', onCollapseClick); btnReset.removeEventListener('click', onResetClick);
      btnClose.removeEventListener('click', onCloseClick); hdr.removeEventListener('dblclick', onHdrDblClick);
      hudEl.removeEventListener?.('pointerdown', onHudDown, true); windowObj?.removeEventListener?.('keydown', onKeyDown);
      if (typeof unregWin === 'function') unregWin();
      hdr.remove?.();
    },
  };
}
