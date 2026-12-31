// FtHelpDocsTemplate.mjs — FTEngine 离线帮助文档站点 HTML 模板生成器（<=300L · 0 外部依赖 · 0 盘符）。
// 产出：① 离线可双击直开的 index.html 门户壳；② 每篇文档独立静态页 pages/<id>.html；③ 安全防注入的 docs-bundle.js 数据包。

import { escapeHtml } from './FtDocsMarkdownParser.mjs';
import { buildHelpDocsStylesheet } from './FtHelpDocsStyles.mjs';
import { buildHelpDocsClientScript } from './FtHelpDocsClientScript.mjs';

const SIDEBAR_ICON_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg>';
const SEARCH_ICON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></svg>';
const PALETTE_ICON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.5" cy="6.5" r=".8" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".8" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".8" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".8" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.6-.7 1.6-1.6 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16c3.3 0 6-2.7 6-6 0-4.9-4.5-8.6-10-8.6z"/></svg>';

function renderThemeOptionsHtml() {
  return [
    '<option value="song_dunhuang">玄墨天青 · 宋韵敦煌</option>',
    '<option value="studio_slate">极夜蓝 · Studio Slate</option>',
    '<option value="celadon_mist">青岚素墨 · 日间柔明</option>',
  ].join('');
}

export function serializeSafeDocsBundleScript(bundlePayload) {
  const safeJson = JSON.stringify(bundlePayload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `// FTEngine 离线帮助文档数据包（自动生成，支持 file:// 零 CORS 双击离线浏览）\nwindow.__FT_HELP_DOCS_BUNDLE__ = ${safeJson};\n`;
}

export function renderPortalIndexHtml({ meta }) {
  const engineTitle = escapeHtml(`${meta.engine} 官方帮助文档`);
  const versionBadge = escapeHtml(`v${meta.version}`);
  const stylesheet = buildHelpDocsStylesheet();
  const clientScript = buildHelpDocsClientScript();

  return `<!DOCTYPE html>
<html lang="zh-CN" data-ft-theme="song_dunhuang">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${engineTitle} (${versionBadge})</title>
  <style>${stylesheet}</style>
</head>
<body>
  <header class="ft-topbar">
    <div class="ft-brand">
      <button type="button" id="ft-sidebar-toggle" class="ft-icon-btn" title="展开或折叠左侧导航栏" aria-label="切换导航栏">${SIDEBAR_ICON_SVG}</button>
      <span class="ft-brand-mark">FT</span>
      <span class="ft-brand-title">${engineTitle}</span>
      <span class="ft-ver-badge">${versionBadge}</span>
    </div>
    <div class="ft-topbar-center">
      <button type="button" id="ft-search-trigger" class="ft-search-trigger" aria-label="全文搜索帮助文档">
        <span class="ft-search-trigger-left">${SEARCH_ICON_SVG}<span>搜索文档标题、架构与 API 关键词...</span></span>
        <span class="ft-kbd">Ctrl+K</span>
      </button>
    </div>
    <div class="ft-topbar-right">
      <label class="ft-theme-wrap" title="切换护眼配色主题（与 FTEditor 持久化同步）">
        ${PALETTE_ICON_SVG}
        <select id="ft-theme-select" class="ft-theme-select" aria-label="帮助文档配色主题">${renderThemeOptionsHtml()}</select>
      </label>
    </div>
  </header>

  <div id="ft-shell" class="ft-shell">
    <aside id="ft-sidebar" class="ft-sidebar" aria-label="帮助文档分类导航"></aside>
    <main class="ft-main">
      <div class="ft-article-wrap">
        <nav id="ft-breadcrumb" class="ft-breadcrumb" aria-label="面包屑导航"></nav>
        <div class="ft-doc-meta-bar">
          <span id="ft-doc-path" class="ft-doc-path">docs/README.md</span>
          <a id="ft-static-page-link" href="./pages/docs-home.html">独立静态页</a>
        </div>
        <article id="ft-prose" class="ft-prose"></article>
        <nav id="ft-pager" class="ft-pager" aria-label="上下篇文档导航"></nav>
      </div>
    </main>
    <aside class="ft-toc" aria-label="本页目录">
      <h2 class="ft-toc-heading">本页目录</h2>
      <ul id="ft-toc-list" class="ft-toc-list"></ul>
    </aside>
  </div>

  <div id="ft-search-backdrop" class="ft-modal-backdrop" role="dialog" aria-modal="true" aria-label="全文检索弹窗">
    <div class="ft-search-modal">
      <div class="ft-search-head">
        ${SEARCH_ICON_SVG}
        <input id="ft-search-input" class="ft-search-input" type="search" placeholder="输入关键词搜索全部 ${escapeHtml(String(meta.documentCount))} 篇文档（如 VirtualMesh / 阴影 / KCC / FtPanelFrame）..." autocomplete="off">
        <button type="button" id="ft-search-close" class="ft-copy-btn">Esc 关闭</button>
      </div>
      <div id="ft-search-results" class="ft-search-results"></div>
    </div>
  </div>

  <script src="./docs-bundle.js"></script>
  <script>${clientScript}</script>
</body>
</html>
`;
}

export function renderStaticDocumentPageHtml({ meta, categories, documents, currentDoc, articleHtml, prevDoc, nextDoc }) {
  const stylesheet = buildHelpDocsStylesheet();
  const category = categories.find((item) => item.id === currentDoc.category);
  const categoryLabel = escapeHtml(category ? category.label : currentDoc.category);
  const portalRoute = `../index.html#doc=${encodeURIComponent(currentDoc.id)}`;

  const sidebarHtml = categories.map((cat) => {
    const groupDocs = documents.filter((doc) => doc.category === cat.id);
    const itemsHtml = groupDocs.map((doc) => {
      const activeClass = doc.id === currentDoc.id ? ' active' : '';
      const refTag = doc.status === 'reference' ? '<span class="ft-ref-tag">REF</span>' : '';
      return `<li><a class="ft-nav-link${activeClass}" href="./${escapeHtml(doc.id)}.html" title="${escapeHtml(doc.title)}"><span class="ft-nav-link-title">${escapeHtml(doc.title)}</span>${refTag}</a></li>`;
    }).join('');
    return `<section class="ft-nav-group"><div class="ft-nav-group-btn"><span class="ft-nav-group-left"><span>${escapeHtml(cat.label)}</span></span><span class="ft-nav-count">${groupDocs.length}</span></div><ul class="ft-nav-list">${itemsHtml}</ul></section>`;
  }).join('');

  const tocHtml = currentDoc.toc.length > 0
    ? currentDoc.toc.map((item) => `<li><a class="ft-toc-link lvl-${item.level}" href="#${escapeHtml(item.id)}">${escapeHtml(item.text)}</a></li>`).join('')
    : '<li><span class="ft-toc-link">本页无二级目录</span></li>';

  const prevHtml = prevDoc
    ? `<a class="ft-pager-card prev" href="./${escapeHtml(prevDoc.id)}.html"><span class="ft-pager-dir">上一篇</span><span class="ft-pager-title">${escapeHtml(prevDoc.title)}</span></a>`
    : '<div></div>';
  const nextHtml = nextDoc
    ? `<a class="ft-pager-card next" href="./${escapeHtml(nextDoc.id)}.html"><span class="ft-pager-dir">下一篇</span><span class="ft-pager-title">${escapeHtml(nextDoc.title)}</span></a>`
    : '<div></div>';

  const staticPageScript = `(function(){
    var KEY='ft.editor.theme', OK={song_dunhuang:1,studio_slate:1,celadon_mist:1};
    function setTheme(id){ var v=OK[id]?id:'song_dunhuang'; document.documentElement.dataset.ftTheme=v; var s=document.getElementById('ft-theme-select'); if(s)s.value=v; try{localStorage.setItem(KEY,v);}catch(e){console.debug(e);} }
    try{ setTheme(localStorage.getItem(KEY)||'song_dunhuang'); }catch(e){ setTheme('song_dunhuang'); }
    var sel=document.getElementById('ft-theme-select'); if(sel)sel.addEventListener('change',function(e){setTheme(e.target.value);});
    document.querySelectorAll('[data-copy-code="1"]').forEach(function(btn){
      btn.addEventListener('click',function(){
        var code=btn.closest('.ft-code-block,.ft-mermaid-card')?.querySelector('code')?.textContent||'';
        if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(code).then(function(){btn.textContent='已复制';setTimeout(function(){btn.textContent='复制代码';},1200);}).catch(function(err){console.debug(err);});}
      });
    });
  })();`;

  return `<!DOCTYPE html>
<html lang="zh-CN" data-ft-theme="song_dunhuang">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(currentDoc.title)} — ${escapeHtml(meta.engine)} 帮助文档</title>
  <style>${stylesheet}</style>
</head>
<body>
  <header class="ft-topbar">
    <div class="ft-brand">
      <a class="ft-brand-mark" href="${escapeHtml(portalRoute)}" title="返回帮助文档主门户">FT</a>
      <a class="ft-brand-title" href="${escapeHtml(portalRoute)}">${escapeHtml(meta.engine)} 官方帮助文档</a>
      <span class="ft-ver-badge">v${escapeHtml(meta.version)}</span>
    </div>
    <div class="ft-topbar-right">
      <a class="ft-copy-btn" href="${escapeHtml(portalRoute)}">打开全文搜索门户 (Ctrl+K)</a>
      <label class="ft-theme-wrap">
        ${PALETTE_ICON_SVG}
        <select id="ft-theme-select" class="ft-theme-select" aria-label="帮助文档配色主题">${renderThemeOptionsHtml()}</select>
      </label>
    </div>
  </header>
  <div class="ft-shell">
    <aside class="ft-sidebar" aria-label="帮助文档导航">${sidebarHtml}</aside>
    <main class="ft-main">
      <div class="ft-article-wrap">
        <nav class="ft-breadcrumb">
          <a href="${escapeHtml(portalRoute)}">FTEngine 帮助中心</a><span>/</span><span>${categoryLabel}</span><span>/</span>
          <span class="ft-status-pill ${escapeHtml(currentDoc.status)}">${currentDoc.status === 'active' ? 'ACTIVE' : 'HISTORICAL REF'}</span>
        </nav>
        <div class="ft-doc-meta-bar">
          <span class="ft-doc-path">docs/${escapeHtml(currentDoc.path)}</span>
          <a href="${escapeHtml(portalRoute)}">在交互门户中查看</a>
        </div>
        <article class="ft-prose">${articleHtml}</article>
        <nav class="ft-pager">${prevHtml}${nextHtml}</nav>
      </div>
    </main>
    <aside class="ft-toc"><h2 class="ft-toc-heading">本页目录</h2><ul class="ft-toc-list">${tocHtml}</ul></aside>
  </div>
  <script>${staticPageScript}</script>
</body>
</html>
`;
}
