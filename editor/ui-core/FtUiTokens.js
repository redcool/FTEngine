// FtUiTokens.js — FTEditor 3.0 & Showcase 共享可套用多主题体系 + 8 层 Z-Index 令牌大一统 + 主题下拉选单（<=260L · 0 盘符 · --release 0 B）。
// 默认主题为宋韵敦煌「玄墨天青」(song_dunhuang)，同时提供 studio_slate(极夜蓝) 与 celadon_mist(青岚素墨)，支持 localStorage 持久化与跨同源 iframe 实时同步。

import { createFtIcon } from './FtIconRegistry.js';

export const FT_UI_THEME_STYLE_ID = 'ft-editor-webag-theme-v1';
export const FT_UI_THEME_STORAGE_KEY = 'ft.editor.theme';
export const FT_UI_THEME_MSG_TYPE = 'ft_ui_theme_sync';
export const FT_UI_DEFAULT_THEME_ID = 'song_dunhuang';

/** 保持既有 WebAG 滚动条基准常量导出（对应 studio_slate 对照主题，单一真源集中于 FtUiTokens.js）。 */
export const FT_WEBAG_SCROLLBAR_TOKENS = Object.freeze({
  widthPx: 10,
  heightPx: 10,
  trackBg: '#0f1219',
  thumbBg: '#2a3754',
  thumbHoverBg: '#3e5380',
  thumbActiveBg: '#4b77f5',
});

export const FT_UI_Z_LAYERS = Object.freeze({
  viewportHud: 300, dockPanel: 400, drawer: 600, popover: 700,
  contextMenu: 800, modalCmd: 900, loadingOverlay: 950, toast: 1000,
});

export const FT_UI_Z_INDEX = Object.freeze({
  canvas: 0, ...FT_UI_Z_LAYERS,
  dockPane: 400, floating: 700, menuCtx: 800, loadingToast: 1000,
  topMenubar: 21000, topMenubarDropdown: 21100, topMenubarSubmenu: 21200,
});

export const FT_UI_THEMES = Object.freeze({
  song_dunhuang: Object.freeze({
    id: 'song_dunhuang', label: '玄墨天青 · 宋韵敦煌（默认）', shortLabel: '玄墨天青',
    bg0: '#111214', bg1: '#17191C', bg2: '#1D2024', bg3: '#24282D', bg4: '#2D3238',
    surface: 'rgba(23, 25, 28, 0.95)', menuSurface: 'rgba(24, 27, 31, 0.97)',
    border: 'rgba(222, 217, 206, 0.13)', borderSubtle: 'rgba(222, 217, 206, 0.08)', borderFocus: 'rgba(90, 143, 163, 0.62)',
    text1: '#DED9CE', text2: '#9A968D', text3: '#6D6A63',
    accent: '#5A8FA3', accentHi: '#72A6B9', accentBg: 'rgba(90, 143, 163, 0.20)',
    play: '#5A9478', playHi: '#70AE90', playBg: 'rgba(90, 148, 120, 0.18)',
    gold: '#C49B5C', goldBg: 'rgba(196, 155, 92, 0.16)', warn: '#C68B4E', danger: '#B65B52',
    sbTrack: '#121417', sbThumb: '#313B42', sbHover: '#455863', sbActive: '#5A8FA3',
  }),
  studio_slate: Object.freeze({
    id: 'studio_slate', label: '极夜蓝 · Studio Slate', shortLabel: '极夜蓝',
    bg0: '#080d18', bg1: '#0c1322', bg2: '#11192b', bg3: '#162238', bg4: '#1e2d4a',
    surface: 'rgba(13, 19, 32, 0.96)', menuSurface: 'rgba(13, 18, 29, 0.97)',
    border: 'rgba(148, 163, 184, 0.20)', borderSubtle: 'rgba(148, 163, 184, 0.12)', borderFocus: 'rgba(75, 119, 245, 0.62)',
    text1: '#e2e8f0', text2: '#94a3b8', text3: '#64748b',
    accent: '#4b77f5', accentHi: '#6c93ff', accentBg: 'rgba(75, 119, 245, 0.22)',
    play: '#34d399', playHi: '#5eead4', playBg: 'rgba(52, 211, 153, 0.16)',
    gold: '#38bdf8', goldBg: 'rgba(56, 189, 248, 0.16)', warn: '#fbbf24', danger: '#f87171',
    sbTrack: '#0f1219', sbThumb: '#2a3754', sbHover: '#3e5380', sbActive: '#4b77f5',
  }),
  celadon_mist: Object.freeze({
    id: 'celadon_mist', label: '青岚素墨 · 日间柔明', shortLabel: '青岚素墨',
    bg0: '#1b1f23', bg1: '#22272c', bg2: '#2a3036', bg3: '#333a42', bg4: '#3d4650',
    surface: 'rgba(34, 39, 44, 0.96)', menuSurface: 'rgba(36, 42, 48, 0.97)',
    border: 'rgba(232, 229, 220, 0.15)', borderSubtle: 'rgba(232, 229, 220, 0.09)', borderFocus: 'rgba(100, 158, 179, 0.64)',
    text1: '#E8E5DC', text2: '#ADAAA0', text3: '#7C7A72',
    accent: '#649EB3', accentHi: '#7DB5C9', accentBg: 'rgba(100, 158, 179, 0.22)',
    play: '#63A384', playHi: '#7AB89A', playBg: 'rgba(99, 163, 132, 0.18)',
    gold: '#CFA868', goldBg: 'rgba(207, 168, 104, 0.18)', warn: '#D49759', danger: '#C76B62',
    sbTrack: '#1a1e22', sbThumb: '#3b4852', sbHover: '#4f6370', sbActive: '#649eb3',
  }),
});

let activeThemeId = FT_UI_DEFAULT_THEME_ID;
const themeListeners = new Set();
const runtimeAppliedDocs = new WeakSet();

export function resolveFtUiThemeId(raw) {
  const k = String(raw || '').trim();
  return Object.prototype.hasOwnProperty.call(FT_UI_THEMES, k) ? k : FT_UI_DEFAULT_THEME_ID;
}
export function listFtUiThemes() { return Object.values(FT_UI_THEMES); }

export function getActiveFtUiTheme(win = typeof window !== 'undefined' ? window : null, doc = typeof document !== 'undefined' ? document : null) {
  const attr = doc?.documentElement?.dataset?.ftTheme;
  if (doc && runtimeAppliedDocs.has(doc) && attr && Object.prototype.hasOwnProperty.call(FT_UI_THEMES, attr)) {
    return FT_UI_THEMES[attr];
  }
  try {
    const saved = win?.localStorage?.getItem?.(FT_UI_THEME_STORAGE_KEY);
    if (saved && Object.prototype.hasOwnProperty.call(FT_UI_THEMES, saved)) return FT_UI_THEMES[saved];
  } catch (err) { console.debug?.('[FtUiTokens] storage read:', err?.message || err); }
  if (attr && Object.prototype.hasOwnProperty.call(FT_UI_THEMES, attr)) return FT_UI_THEMES[attr];
  return FT_UI_THEMES[activeThemeId] || FT_UI_THEMES[FT_UI_DEFAULT_THEME_ID];
}

function renderThemeVars(t) {
  return `--ft-bg-0:${t.bg0};--ft-bg-1:${t.bg1};--ft-bg-2:${t.bg2};--ft-bg-3:${t.bg3};--ft-bg-4:${t.bg4};--ft-surface:${t.surface};--ft-surface-menu:${t.menuSurface};--ft-border:${t.border};--ft-border-subtle:${t.borderSubtle};--ft-border-focus:${t.borderFocus};--ft-text-1:${t.text1};--ft-text-2:${t.text2};--ft-text-3:${t.text3};--ft-accent:${t.accent};--ft-accent-hi:${t.accentHi};--ft-accent-bg:${t.accentBg};--ft-play:${t.play};--ft-play-hi:${t.playHi};--ft-play-bg:${t.playBg};--ft-gold:${t.gold};--ft-gold-bg:${t.goldBg};--ft-warn:${t.warn};--ft-danger:${t.danger};--ft-sb-track:${t.sbTrack};--ft-sb-thumb:${t.sbThumb};--ft-sb-hover:${t.sbHover};--ft-sb-active:${t.sbActive};--ft-ed-bg:${t.bg0};--ft-ed-surface:${t.surface};--ft-ed-card:${t.bg2};--ft-ed-hover:${t.bg4};--ft-ed-border:${t.border};--ft-ed-border-strong:${t.borderFocus};--ft-ed-text:${t.text1};--ft-ed-muted:${t.text2};--ft-ed-accent:${t.accent};--ft-ed-cyan:${t.accentHi};--ft-ed-ok:${t.play};--ft-ed-warn:${t.warn};--ft-ed-danger:${t.danger};`;
}

export function buildFtUiThemeCss() {
  const z = FT_UI_Z_INDEX;
  const s = FT_UI_THEMES.studio_slate;
  return `
:root, [data-ft-theme="song_dunhuang"] {
  --z-canvas:${z.canvas};--z-viewport-hud:${z.viewportHud};--z-dock-panel:${z.dockPanel};--z-dock-pane:${z.dockPanel};--z-drawer:${z.drawer};--z-popover:${z.popover};--z-floating:${z.popover};--z-context-menu:${z.contextMenu};--z-menu-ctx:${z.contextMenu};--z-modal-cmd:${z.modalCmd};--z-loading-overlay:${z.loadingOverlay};--z-toast:${z.toast};--z-loading-toast:${z.toast};--z-top-menubar:${z.topMenubar};--z-top-menubar-dropdown:${z.topMenubarDropdown};--z-top-menubar-submenu:${z.topMenubarSubmenu};
  ${renderThemeVars(FT_UI_THEMES.song_dunhuang)}
}
[data-ft-theme="studio_slate"] { ${renderThemeVars(s)} }
[data-ft-theme="celadon_mist"] { ${renderThemeVars(FT_UI_THEMES.celadon_mist)} }
* { scrollbar-width: thin; scrollbar-color: var(--ft-sb-thumb) var(--ft-sb-track); }
[data-ft-theme="studio_slate"] * { scrollbar-color: ${s.sbThumb} ${s.sbTrack}; }
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-track { background: var(--ft-sb-track); border-radius: 99px; }
::-webkit-scrollbar-thumb { background: var(--ft-sb-thumb); border-radius: 99px; border: 2px solid var(--ft-sb-track); }
::-webkit-scrollbar-thumb:hover { background: var(--ft-sb-hover); }
::-webkit-scrollbar-thumb:active { background: var(--ft-sb-active); }
::-webkit-scrollbar-corner { background: var(--ft-sb-track); }
[data-ft-theme="studio_slate"] ::-webkit-scrollbar-thumb:hover { background: ${s.sbHover}; }
[data-ft-theme="studio_slate"] ::-webkit-scrollbar-thumb:active { background: ${s.sbActive}; }
input[type="range"],input[type="checkbox"]{accent-color:var(--ft-accent);}
.ft-outl-win,.ft-insp-win,.ft-hier-root,.ft-sinsp-root,.ft-pal-root,.ft-cfg-panel{background:var(--ft-surface)!important;color:var(--ft-text-1)!important;border-color:var(--ft-border)!important;}
.ft-outl-hdr,.ft-insp-hdr,.ft-sinsp-hdr,.ft-hier-hdr,.ft-pal-hdr,.ft-cfg-head{background:var(--ft-bg-2)!important;color:var(--ft-text-1)!important;border-bottom:1px solid var(--ft-border)!important;}
.ft-outl-grp,.ft-insp-sec,.ft-sinsp-sec,.ft-cfg-row{background:var(--ft-bg-2)!important;border:1px solid var(--ft-border-subtle)!important;border-radius:6px!important;}
.ft-outl-grp-h{background:var(--ft-bg-3)!important;color:var(--ft-text-1)!important;border-bottom:1px solid var(--ft-border-subtle)!important;}
.ft-outl-item.selected,.ft-hier-row.selected{background:var(--ft-accent-bg)!important;border-color:var(--ft-border-focus)!important;outline-color:var(--ft-border-focus)!important;}
.ft-sinsp-row.ft-gom-overridden{border-left-color:var(--ft-gold)!important;background:var(--ft-gold-bg)!important;}
.ft-ctx-menu{position:fixed;z-index:var(--z-context-menu,800);min-width:214px;max-width:288px;padding:5px;border-radius:8px;background:var(--ft-surface-menu);border:1px solid var(--ft-border);box-shadow:0 16px 38px rgba(0,0,0,0.62);backdrop-filter:blur(12px);color:var(--ft-text-1);font:12px/1.38 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;user-select:none;}
.ft-ctx-hdr{padding:4px 8px 5px;margin-bottom:3px;border-bottom:1px solid var(--ft-border-subtle);font-size:10.8px;font-weight:700;color:var(--ft-accent-hi);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.ft-ctx-item{width:100%;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:5px 8px;border:0;border-radius:5px;background:transparent;color:var(--ft-text-1);font:inherit;text-align:left;cursor:pointer;}
.ft-ctx-item:hover:not(:disabled){background:var(--ft-accent-bg);color:var(--ft-text-1);}
.ft-ctx-item.danger{color:var(--ft-danger);}
.ft-ctx-item.danger:hover:not(:disabled){background:rgba(182,91,82,0.22);}
.ft-ctx-item:disabled{opacity:0.42;cursor:not-allowed;}
.ft-ctx-kbd{font:10.5px ui-monospace,Consolas,monospace;color:var(--ft-text-2);flex-shrink:0;}
.ft-ctx-sep{height:1px;margin:4px 6px;background:var(--ft-border-subtle);}
.ft-theme-sel-wrap{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 7px;border-radius:6px;background:var(--ft-bg-3);border:1px solid var(--ft-border);color:var(--ft-text-1);flex-shrink:0;}
.ft-theme-sel-wrap.compact{height:24px;padding:0 6px;}
.ft-theme-sel{border:0;background:transparent;color:var(--ft-text-1);font:500 11.2px/1.2 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;outline:none;cursor:pointer;padding-right:2px;}
.ft-theme-sel option{background:var(--ft-bg-1);color:var(--ft-text-1);}
`.trim();
}

export function injectFtUiTokens(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || typeof doc.createElement !== 'function') return null;
  if (typeof doc.getElementById === 'function') {
    const existing = doc.getElementById(FT_UI_THEME_STYLE_ID);
    if (existing) return existing;
  }
  const mount = doc.head || doc.documentElement || null;
  if (!mount || typeof mount.appendChild !== 'function') return null;
  const st = doc.createElement('style');
  st.id = FT_UI_THEME_STYLE_ID;
  st.textContent = buildFtUiThemeCss();
  mount.appendChild(st);
  return st;
}

export function applyFtUiTheme(themeId = FT_UI_DEFAULT_THEME_ID, docOrOpts = null) {
  const opts = (docOrOpts && typeof docOrOpts.createElement === 'function') ? { doc: docOrOpts } : (docOrOpts || {});
  const doc = opts.doc !== undefined ? opts.doc : (typeof document !== 'undefined' ? document : null);
  const win = opts.win !== undefined ? opts.win : (typeof window !== 'undefined' ? window : null);
  const id = resolveFtUiThemeId(themeId);
  activeThemeId = id;
  if (doc) {
    injectFtUiTokens(doc);
    if (doc.documentElement?.dataset) doc.documentElement.dataset.ftTheme = id;
    runtimeAppliedDocs.add(doc);
  }
  if (opts.persist !== false) {
    try { win?.localStorage?.setItem?.(FT_UI_THEME_STORAGE_KEY, id); } catch (err) { console.debug?.('[FtUiTokens] persist:', err?.message || err); }
  }
  if (opts.broadcast !== false) {
    try {
      const frames = doc?.querySelectorAll?.('iframe');
      if (frames) for (const fr of frames) fr.contentWindow?.postMessage?.({ type: FT_UI_THEME_MSG_TYPE, themeId: id }, '*');
      if (win?.parent && win.parent !== win) win.parent.postMessage?.({ type: FT_UI_THEME_MSG_TYPE, themeId: id }, '*');
    } catch (err) { console.debug?.('[FtUiTokens] broadcast:', err?.message || err); }
  }
  const theme = FT_UI_THEMES[id];
  for (const fn of [...themeListeners]) {
    try { fn(theme); } catch (err) { console.debug?.('[FtUiTokens] listener:', err?.message || err); }
  }
  return theme;
}

export function subscribeFtUiTheme(listener) {
  if (typeof listener !== 'function') return () => {};
  themeListeners.add(listener);
  return () => { themeListeners.delete(listener); };
}

/** 轻量绑定跨同源页面/iframe 主题同步，并在启动时立即套用已存主题（默认 song_dunhuang）。 */
export function bindFtUiThemeSync({ doc = typeof document !== 'undefined' ? document : null, win = typeof window !== 'undefined' ? window : null } = {}) {
  const initial = getActiveFtUiTheme(win, doc);
  applyFtUiTheme(initial.id, { doc, win, persist: false, broadcast: false });
  const onStorage = (ev) => {
    if (ev?.key === FT_UI_THEME_STORAGE_KEY && ev.newValue) applyFtUiTheme(ev.newValue, { doc, win, persist: false, broadcast: false });
  };
  const onMessage = (ev) => {
    const d = ev?.data;
    if (d && d.type === FT_UI_THEME_MSG_TYPE && d.themeId) applyFtUiTheme(d.themeId, { doc, win, persist: false, broadcast: false });
  };
  win?.addEventListener?.('storage', onStorage);
  win?.addEventListener?.('message', onMessage);
  return {
    getTheme: () => getActiveFtUiTheme(win, doc),
    dispose() { win?.removeEventListener?.('storage', onStorage); win?.removeEventListener?.('message', onMessage); },
  };
}

/** 创建即插即用多主题下拉选单组件（含 16px SVG 调色板图标 + 持久化 + 跨 iframe 同步，dispose 严守 +0/+0）。 */
export function createFtThemeSelector({
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  container = null, compact = false, onChange = null,
} = {}) {
  if (!doc || typeof doc.createElement !== 'function') {
    return { element: null, selectEl: null, getThemeId: () => activeThemeId, setThemeId: (id) => applyFtUiTheme(id, { doc, win }).id, dispose() {} };
  }
  const syncer = bindFtUiThemeSync({ doc, win });
  const wrap = doc.createElement('label');
  wrap.className = compact ? 'ft-theme-sel-wrap compact' : 'ft-theme-sel-wrap';
  wrap.dataset.ftThemeSelector = '1';
  wrap.title = '切换界面护眼主题（默认：玄墨天青 · 宋韵敦煌）';
  const ico = createFtIcon('palette', { doc, size: 14 });
  if (ico) wrap.appendChild(ico);

  const selectEl = doc.createElement('select');
  selectEl.className = 'ft-theme-sel';
  selectEl.dataset.ftThemeSelect = '1';
  selectEl.setAttribute?.('aria-label', '界面配色主题');
  for (const t of listFtUiThemes()) {
    const opt = doc.createElement('option');
    opt.value = t.id;
    opt.textContent = compact ? t.shortLabel : t.label;
    selectEl.appendChild(opt);
  }
  selectEl.value = getActiveFtUiTheme(win, doc).id;
  wrap.appendChild(selectEl);
  container?.appendChild?.(wrap);

  const onSelChange = () => {
    const applied = applyFtUiTheme(selectEl.value, { doc, win, persist: true, broadcast: true });
    onChange?.(applied);
  };
  selectEl.addEventListener('change', onSelChange);
  const unsub = subscribeFtUiTheme((t) => { if (selectEl.value !== t.id) selectEl.value = t.id; });
  return {
    element: wrap, selectEl,
    getThemeId: () => selectEl.value,
    setThemeId: (id) => { const t = applyFtUiTheme(id, { doc, win }); selectEl.value = t.id; return t.id; },
    dispose() { selectEl.removeEventListener('change', onSelChange); unsub(); syncer.dispose(); wrap.remove?.(); },
  };
}
