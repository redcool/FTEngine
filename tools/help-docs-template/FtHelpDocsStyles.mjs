// FtHelpDocsStyles.mjs — FTEngine 离线帮助文档站点 CSS 样式总成（<=240L · 0 盘符 · 0 外部 CDN）。
// 与 editor/ui-core/FtUiTokens.js 1:1 对齐宋韵敦煌「玄墨天青」(默认) / 极夜蓝 / 青岚素墨三套护眼主题与滚动条规范。

export function buildHelpDocsStylesheet() {
  return `
:root, [data-ft-theme="song_dunhuang"] {
  --ft-bg-0:#111214; --ft-bg-1:#17191C; --ft-bg-2:#1D2024; --ft-bg-3:#24282D; --ft-bg-4:#2D3238;
  --ft-surface:rgba(23,25,28,0.96); --ft-border:rgba(222,217,206,0.13); --ft-border-subtle:rgba(222,217,206,0.08);
  --ft-border-focus:rgba(90,143,163,0.62); --ft-text-1:#DED9CE; --ft-text-2:#9A968D; --ft-text-3:#6D6A63;
  --ft-accent:#5A8FA3; --ft-accent-hi:#72A6B9; --ft-accent-bg:rgba(90,143,163,0.20);
  --ft-play:#5A9478; --ft-play-bg:rgba(90,148,120,0.18); --ft-gold:#C49B5C; --ft-gold-bg:rgba(196,155,92,0.16);
  --ft-warn:#C68B4E; --ft-danger:#B65B52; --ft-sb-track:#121417; --ft-sb-thumb:#313B42; --ft-sb-hover:#455863; --ft-sb-active:#5A8FA3;
}
[data-ft-theme="studio_slate"] {
  --ft-bg-0:#080d18; --ft-bg-1:#0c1322; --ft-bg-2:#11192b; --ft-bg-3:#162238; --ft-bg-4:#1e2d4a;
  --ft-surface:rgba(13,19,32,0.96); --ft-border:rgba(148,163,184,0.20); --ft-border-subtle:rgba(148,163,184,0.12);
  --ft-border-focus:rgba(75,119,245,0.62); --ft-text-1:#e2e8f0; --ft-text-2:#94a3b8; --ft-text-3:#64748b;
  --ft-accent:#4b77f5; --ft-accent-hi:#6c93ff; --ft-accent-bg:rgba(75,119,245,0.22);
  --ft-play:#34d399; --ft-play-bg:rgba(52,211,153,0.16); --ft-gold:#38bdf8; --ft-gold-bg:rgba(56,189,248,0.16);
  --ft-warn:#fbbf24; --ft-danger:#f87171; --ft-sb-track:#0f1219; --ft-sb-thumb:#2a3754; --ft-sb-hover:#3e5380; --ft-sb-active:#4b77f5;
}
[data-ft-theme="celadon_mist"] {
  --ft-bg-0:#1b1f23; --ft-bg-1:#22272c; --ft-bg-2:#2a3036; --ft-bg-3:#333a42; --ft-bg-4:#3d4650;
  --ft-surface:rgba(34,39,44,0.96); --ft-border:rgba(232,229,220,0.15); --ft-border-subtle:rgba(232,229,220,0.09);
  --ft-border-focus:rgba(100,158,179,0.64); --ft-text-1:#E8E5DC; --ft-text-2:#ADAAA0; --ft-text-3:#7C7A72;
  --ft-accent:#649EB3; --ft-accent-hi:#7DB5C9; --ft-accent-bg:rgba(100,158,179,0.22);
  --ft-play:#63A384; --ft-play-bg:rgba(99,163,132,0.18); --ft-gold:#CFA868; --ft-gold-bg:rgba(207,168,104,0.18);
  --ft-warn:#D49759; --ft-danger:#C76B62; --ft-sb-track:#1a1e22; --ft-sb-thumb:#3b4852; --ft-sb-hover:#4f6370; --ft-sb-active:#649eb3;
}
*, *::before, *::after { box-sizing: border-box; }
* { scrollbar-width: thin; scrollbar-color: var(--ft-sb-thumb) var(--ft-sb-track); }
::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-track { background: var(--ft-sb-track); }
::-webkit-scrollbar-thumb { background: var(--ft-sb-thumb); border-radius: 99px; border: 2px solid var(--ft-sb-track); }
::-webkit-scrollbar-thumb:hover { background: var(--ft-sb-hover); }
::-webkit-scrollbar-thumb:active { background: var(--ft-sb-active); }
html, body { margin:0; padding:0; height:100%; background:var(--ft-bg-0); color:var(--ft-text-1); font:15px/1.68 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif; -webkit-font-smoothing:antialiased; }
a { color:var(--ft-accent-hi); text-decoration:none; }
a:hover { text-decoration:underline; }
button:focus-visible, a:focus-visible, select:focus-visible, input:focus-visible { outline:2px solid var(--ft-accent-hi); outline-offset:2px; }
.ft-topbar { position:sticky; top:0; z-index:400; height:52px; padding:0 16px; display:flex; align-items:center; justify-content:space-between; gap:12px; background:var(--ft-surface); border-bottom:1px solid var(--ft-border); backdrop-filter:blur(10px); }
.ft-brand { display:flex; align-items:center; gap:10px; min-width:0; }
.ft-brand-mark { width:26px; height:26px; border-radius:6px; display:grid; place-items:center; background:var(--ft-accent-bg); border:1px solid var(--ft-border-focus); color:var(--ft-accent-hi); font:700 12px/1 ui-monospace,Consolas,monospace; flex-shrink:0; }
.ft-brand-title { font:600 14.5px/1.2 system-ui,"Microsoft YaHei",sans-serif; color:var(--ft-text-1); white-space:nowrap; }
.ft-ver-badge { padding:2px 7px; border-radius:99px; font:600 11px/1.3 ui-monospace,Consolas,monospace; background:var(--ft-gold-bg); color:var(--ft-gold); border:1px solid rgba(196,155,92,0.32); }
.ft-icon-btn { width:32px; height:32px; border-radius:6px; border:1px solid var(--ft-border); background:var(--ft-bg-2); color:var(--ft-text-1); display:inline-grid; place-items:center; cursor:pointer; flex-shrink:0; transition:background 160ms ease,border-color 160ms ease; }
.ft-icon-btn:hover { background:var(--ft-bg-4); border-color:var(--ft-border-focus); }
.ft-topbar-center { flex:1; max-width:460px; display:flex; justify-content:center; }
.ft-search-trigger { width:100%; height:34px; padding:0 12px; border-radius:7px; border:1px solid var(--ft-border); background:var(--ft-bg-2); color:var(--ft-text-2); display:flex; align-items:center; justify-content:space-between; gap:10px; cursor:pointer; font:13px/1 system-ui,"Microsoft YaHei",sans-serif; transition:border-color 160ms ease,background 160ms ease; }
.ft-search-trigger:hover { border-color:var(--ft-border-focus); background:var(--ft-bg-3); color:var(--ft-text-1); }
.ft-search-trigger-left { display:flex; align-items:center; gap:8px; min-width:0; }
.ft-kbd { padding:2px 6px; border-radius:4px; background:var(--ft-bg-4); border:1px solid var(--ft-border); font:600 11px/1.2 ui-monospace,Consolas,monospace; color:var(--ft-text-2); }
.ft-topbar-right { display:flex; align-items:center; gap:10px; flex-shrink:0; }
.ft-theme-wrap { display:inline-flex; align-items:center; gap:6px; height:32px; padding:0 9px; border-radius:7px; background:var(--ft-bg-2); border:1px solid var(--ft-border); color:var(--ft-text-1); }
.ft-theme-select { border:0; background:transparent; color:var(--ft-text-1); font:500 12.5px/1.2 system-ui,"Microsoft YaHei",sans-serif; cursor:pointer; outline:none; }
.ft-theme-select option { background:var(--ft-bg-1); color:var(--ft-text-1); }
.ft-shell { display:grid; grid-template-columns:288px minmax(0,1fr) 236px; min-height:calc(100vh - 52px); }
.ft-shell.sidebar-collapsed { grid-template-columns:0 minmax(0,1fr) 236px; }
.ft-shell.sidebar-collapsed .ft-sidebar { overflow:hidden; padding:0; border-right:0; opacity:0; pointer-events:none; }
.ft-sidebar { position:sticky; top:52px; height:calc(100vh - 52px); overflow-y:auto; padding:14px 12px 24px; background:var(--ft-bg-1); border-right:1px solid var(--ft-border); transition:opacity 180ms ease; }
.ft-nav-group { margin-bottom:10px; }
.ft-nav-group-btn { width:100%; padding:6px 8px; border:0; border-radius:6px; background:transparent; color:var(--ft-text-2); display:flex; align-items:center; justify-content:space-between; gap:6px; cursor:pointer; font:600 12px/1.3 system-ui,"Microsoft YaHei",sans-serif; letter-spacing:0.02em; text-align:left; }
.ft-nav-group-btn:hover { background:var(--ft-bg-3); color:var(--ft-text-1); }
.ft-nav-group-left { display:flex; align-items:center; gap:6px; min-width:0; }
.ft-nav-count { font:600 10.5px/1 ui-monospace,Consolas,monospace; color:var(--ft-text-3); padding:2px 5px; border-radius:99px; background:var(--ft-bg-2); }
.ft-nav-list { list-style:none; margin:4px 0 0; padding:0 0 0 6px; border-left:1px solid var(--ft-border-subtle); }
.ft-nav-group.collapsed .ft-nav-list { display:none; }
.ft-nav-link { display:flex; align-items:center; justify-content:space-between; gap:6px; padding:6px 9px; margin:2px 0; border-radius:6px; color:var(--ft-text-2); font-size:13px; line-height:1.35; transition:background 140ms ease,color 140ms ease; }
.ft-nav-link:hover { background:var(--ft-bg-3); color:var(--ft-text-1); text-decoration:none; }
.ft-nav-link.active { background:var(--ft-accent-bg); color:var(--ft-text-1); font-weight:600; box-shadow:inset 2px 0 0 var(--ft-accent); }
.ft-nav-link-title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ft-ref-tag { flex-shrink:0; font:600 10px/1.2 ui-monospace,Consolas,monospace; padding:1px 5px; border-radius:4px; background:var(--ft-bg-3); color:var(--ft-text-3); border:1px solid var(--ft-border-subtle); }
.ft-main { min-width:0; padding:26px 40px 56px; background:var(--ft-bg-0); }
.ft-article-wrap { max-width:960px; margin:0 auto; }
.ft-breadcrumb { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:14px; font-size:12.5px; color:var(--ft-text-2); }
.ft-status-pill { padding:2px 8px; border-radius:99px; font:600 11px/1.3 ui-monospace,Consolas,monospace; }
.ft-status-pill.active { background:var(--ft-play-bg); color:var(--ft-play); }
.ft-status-pill.reference { background:var(--ft-gold-bg); color:var(--ft-gold); }
.ft-doc-meta-bar { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; padding:10px 14px; margin-bottom:22px; border-radius:8px; background:var(--ft-bg-1); border:1px solid var(--ft-border-subtle); font-size:12.5px; color:var(--ft-text-2); }
.ft-doc-path { font:12px/1.3 ui-monospace,Consolas,monospace; color:var(--ft-accent-hi); }
.ft-prose h1 { margin:0 0 16px; font-size:28px; line-height:1.28; font-weight:700; color:var(--ft-text-1); letter-spacing:-0.01em; }
.ft-prose h2 { margin:30px 0 12px; padding-bottom:7px; border-bottom:1px solid var(--ft-border-subtle); font-size:20px; line-height:1.35; font-weight:650; color:var(--ft-text-1); scroll-margin-top:68px; }
.ft-prose h3 { margin:22px 0 8px; font-size:16.5px; line-height:1.4; font-weight:600; color:var(--ft-text-1); scroll-margin-top:68px; }
.ft-prose h4 { margin:18px 0 6px; font-size:14.5px; font-weight:600; color:var(--ft-accent-hi); scroll-margin-top:68px; }
.ft-prose p { margin:0 0 13px; color:var(--ft-text-1); }
.ft-prose ul, .ft-prose ol { margin:0 0 14px; padding-left:22px; }
.ft-prose li { margin:5px 0; }
.ft-prose li.ft-indent-1 { margin-left:18px; }
.ft-prose li.ft-indent-2 { margin-left:36px; }
.ft-prose hr { border:0; height:1px; margin:24px 0; background:var(--ft-border); }
.ft-prose code { padding:2px 5px; border-radius:4px; background:var(--ft-bg-3); border:1px solid var(--ft-border-subtle); font:13px/1.4 ui-monospace,Consolas,monospace; color:var(--ft-gold); }
.ft-code-block, .ft-mermaid-card { margin:16px 0; border-radius:8px; overflow:hidden; background:var(--ft-bg-1); border:1px solid var(--ft-border); }
.ft-mermaid-card { border-color:var(--ft-border-focus); }
.ft-code-head { display:flex; align-items:center; justify-content:space-between; padding:6px 12px; background:var(--ft-bg-2); border-bottom:1px solid var(--ft-border-subtle); }
.ft-code-lang { font:600 11px/1.2 ui-monospace,Consolas,monospace; text-transform:uppercase; color:var(--ft-text-2); letter-spacing:0.04em; }
.ft-copy-btn { padding:3px 9px; border-radius:5px; border:1px solid var(--ft-border); background:var(--ft-bg-3); color:var(--ft-text-1); font:500 11.5px/1.3 system-ui,"Microsoft YaHei",sans-serif; cursor:pointer; transition:background 140ms ease,border-color 140ms ease; }
.ft-copy-btn:hover { background:var(--ft-accent-bg); border-color:var(--ft-border-focus); }
.ft-code-block pre, .ft-mermaid-card pre { margin:0; padding:13px 14px; overflow-x:auto; font:13px/1.55 ui-monospace,Consolas,monospace; color:var(--ft-text-1); }
.ft-code-block pre code, .ft-mermaid-card pre code { padding:0; border:0; background:transparent; color:inherit; }
.ft-table-wrap { margin:16px 0; overflow-x:auto; border-radius:8px; border:1px solid var(--ft-border); }
.ft-prose table { width:100%; border-collapse:collapse; font-size:13.5px; line-height:1.5; }
.ft-prose thead { background:var(--ft-bg-2); }
.ft-prose th, .ft-prose td { padding:9px 12px; border-bottom:1px solid var(--ft-border-subtle); vertical-align:top; }
.ft-prose th { font-weight:600; color:var(--ft-text-1); white-space:nowrap; }
.ft-prose tbody tr:hover { background:rgba(255,255,255,0.02); }
.ft-prose blockquote { margin:14px 0; padding:10px 14px; border-left:3px solid var(--ft-accent); border-radius:0 6px 6px 0; background:var(--ft-bg-1); color:var(--ft-text-2); }
.ft-prose blockquote p:last-child, .ft-alert p:last-child { margin-bottom:0; }
.ft-alert { margin:14px 0; padding:11px 14px; border-radius:7px; border:1px solid var(--ft-border); border-left-width:4px; background:var(--ft-bg-1); }
.ft-alert-title { font:600 12.5px/1.3 system-ui,"Microsoft YaHei",sans-serif; margin-bottom:4px; color:var(--ft-accent-hi); }
.ft-alert-tip { border-left-color:var(--ft-play); } .ft-alert-tip .ft-alert-title { color:var(--ft-play); }
.ft-alert-warning { border-left-color:var(--ft-warn); } .ft-alert-warning .ft-alert-title { color:var(--ft-warn); }
.ft-alert-caution { border-left-color:var(--ft-danger); } .ft-alert-caution .ft-alert-title { color:var(--ft-danger); }
.ft-alert-important { border-left-color:var(--ft-gold); } .ft-alert-important .ft-alert-title { color:var(--ft-gold); }
.ft-repo-ref { padding:1px 6px; border-radius:4px; background:var(--ft-bg-2); border:1px dashed var(--ft-border); font:12.5px/1.4 ui-monospace,Consolas,monospace; color:var(--ft-text-2); }
.ft-doc-img { display:block; max-width:100%; height:auto; margin:16px 0; border-radius:8px; border:1px solid var(--ft-border); }
.ft-pager { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-top:34px; padding-top:18px; border-top:1px solid var(--ft-border); }
.ft-pager-card { display:flex; flex-direction:column; gap:3px; padding:12px 14px; border-radius:8px; background:var(--ft-bg-1); border:1px solid var(--ft-border); transition:border-color 150ms ease,background 150ms ease; }
.ft-pager-card:hover { background:var(--ft-bg-2); border-color:var(--ft-border-focus); text-decoration:none; }
.ft-pager-card.next { text-align:right; }
.ft-pager-dir { font-size:11.5px; color:var(--ft-text-2); }
.ft-pager-title { font:600 13.5px/1.35 system-ui,"Microsoft YaHei",sans-serif; color:var(--ft-accent-hi); }
.ft-toc { position:sticky; top:52px; height:calc(100vh - 52px); overflow-y:auto; padding:22px 14px 24px; border-left:1px solid var(--ft-border-subtle); background:var(--ft-bg-0); }
.ft-toc-heading { font:600 11.5px/1.3 system-ui,"Microsoft YaHei",sans-serif; color:var(--ft-text-3); text-transform:uppercase; letter-spacing:0.06em; margin:0 0 10px; }
.ft-toc-list { list-style:none; margin:0; padding:0; }
.ft-toc-link { display:block; padding:4px 8px; border-left:2px solid transparent; font-size:12.5px; line-height:1.4; color:var(--ft-text-2); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ft-toc-link.lvl-3 { padding-left:18px; }
.ft-toc-link.lvl-4 { padding-left:28px; font-size:12px; }
.ft-toc-link:hover { color:var(--ft-text-1); text-decoration:none; }
.ft-toc-link.active { color:var(--ft-accent-hi); border-left-color:var(--ft-accent); font-weight:600; }
.ft-modal-backdrop { position:fixed; inset:0; z-index:900; display:none; align-items:flex-start; justify-content:center; padding-top:9vh; background:rgba(7,9,12,0.72); backdrop-filter:blur(4px); }
.ft-modal-backdrop.open { display:flex; }
.ft-search-modal { width:min(680px,calc(100vw - 32px)); max-height:76vh; display:flex; flex-direction:column; border-radius:10px; overflow:hidden; background:var(--ft-bg-1); border:1px solid var(--ft-border-focus); box-shadow:0 24px 60px rgba(0,0,0,0.62); }
.ft-search-head { display:flex; align-items:center; gap:10px; padding:12px 14px; border-bottom:1px solid var(--ft-border); background:var(--ft-bg-2); }
.ft-search-input { flex:1; border:0; background:transparent; color:var(--ft-text-1); font:15px/1.4 system-ui,"Microsoft YaHei",sans-serif; outline:none; }
.ft-search-results { overflow-y:auto; padding:8px; display:flex; flex-direction:column; gap:4px; }
.ft-search-item { width:100%; border:1px solid transparent; border-radius:7px; padding:9px 12px; background:transparent; color:var(--ft-text-1); text-align:left; cursor:pointer; display:flex; flex-direction:column; gap:4px; }
.ft-search-item:hover, .ft-search-item.selected { background:var(--ft-accent-bg); border-color:var(--ft-border-focus); }
.ft-search-item-head { display:flex; align-items:center; justify-content:space-between; gap:8px; font:600 13.5px/1.3 system-ui,"Microsoft YaHei",sans-serif; }
.ft-search-item-cat { font-size:11px; color:var(--ft-text-2); }
.ft-search-snippet { font-size:12.5px; color:var(--ft-text-2); line-height:1.45; }
.ft-search-snippet mark, .ft-search-item-head mark { background:var(--ft-gold-bg); color:var(--ft-gold); padding:0 2px; border-radius:3px; }
.ft-search-empty { padding:26px 14px; text-align:center; color:var(--ft-text-2); font-size:13.5px; }
@media (max-width:1180px) { .ft-shell { grid-template-columns:260px minmax(0,1fr); } .ft-toc { display:none; } }
@media (max-width:860px) { .ft-shell { grid-template-columns:1fr; } .ft-sidebar { position:fixed; left:0; width:280px; z-index:450; box-shadow:12px 0 36px rgba(0,0,0,0.55); } .ft-main { padding:20px 18px 40px; } .ft-pager { grid-template-columns:1fr; } }
@media (prefers-reduced-motion:reduce) { * { transition:none !important; } }
`.trim();
}
