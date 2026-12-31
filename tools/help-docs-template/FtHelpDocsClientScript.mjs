// FtHelpDocsClientScript.mjs — FTEngine 离线帮助文档客户端路由、导航、TOC 与 Ctrl+K 搜索脚本（<=240L · 0 innerHTML · 0 盘符）。

import { buildHelpDocsDomRendererSnippet } from './FtHelpDocsDomRenderer.mjs';

export function buildHelpDocsClientScript() {
  return `(function () {
  'use strict';
  const BUNDLE = window.__FT_HELP_DOCS_BUNDLE__;
  if (!BUNDLE || !Array.isArray(BUNDLE.documents)) return;

  const THEME_STORAGE_KEY = 'ft.editor.theme';
  const VALID_THEMES = { song_dunhuang: true, studio_slate: true, celadon_mist: true };
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const documentsById = new Map(BUNDLE.documents.map((doc) => [doc.id, doc]));
  const categoriesById = new Map(BUNDLE.categories.map((cat) => [cat.id, cat]));
  const orderedIds = BUNDLE.documents.map((doc) => doc.id);

  let activeDocId = BUNDLE.meta.defaultDocId || orderedIds[0];
  let searchSelectedIndex = 0;
  let currentSearchHits = [];

  function applyTheme(themeId) {
    const resolved = VALID_THEMES[themeId] ? themeId : 'song_dunhuang';
    document.documentElement.dataset.ftTheme = resolved;
    const selectEl = document.getElementById('ft-theme-select');
    if (selectEl && selectEl.value !== resolved) selectEl.value = resolved;
    try { window.localStorage.setItem(THEME_STORAGE_KEY, resolved); } catch (storageError) { console.debug(storageError); }
  }
${buildHelpDocsDomRendererSnippet()}

  function renderSidebarNavigation() {
    const sidebar = document.getElementById('ft-sidebar');
    if (!sidebar) return;
    sidebar.replaceChildren();
    for (const category of BUNDLE.categories) {
      const groupDocs = BUNDLE.documents.filter((doc) => doc.category === category.id);
      const groupEl = document.createElement('section');
      groupEl.className = 'ft-nav-group';
      groupEl.dataset.categoryId = category.id;

      const headerBtn = document.createElement('button');
      headerBtn.type = 'button';
      headerBtn.className = 'ft-nav-group-btn';
      const leftSpan = document.createElement('span');
      leftSpan.className = 'ft-nav-group-left';
      leftSpan.appendChild(createSvgIcon(['M6 9l6 6 6-6'], 13));
      const labelSpan = document.createElement('span');
      labelSpan.textContent = category.label;
      leftSpan.appendChild(labelSpan);
      const countBadge = document.createElement('span');
      countBadge.className = 'ft-nav-count';
      countBadge.textContent = String(groupDocs.length);
      headerBtn.append(leftSpan, countBadge);
      headerBtn.addEventListener('click', () => groupEl.classList.toggle('collapsed'));

      const listEl = document.createElement('ul');
      listEl.className = 'ft-nav-list';
      for (const doc of groupDocs) {
        const li = document.createElement('li');
        const link = document.createElement('a');
        link.className = 'ft-nav-link';
        link.href = '#doc=' + encodeURIComponent(doc.id);
        link.dataset.docId = doc.id;
        link.title = doc.title;
        const titleSpan = document.createElement('span');
        titleSpan.className = 'ft-nav-link-title';
        titleSpan.textContent = doc.title;
        link.appendChild(titleSpan);
        if (doc.status === 'reference') {
          const refTag = document.createElement('span');
          refTag.className = 'ft-ref-tag';
          refTag.textContent = 'REF';
          link.appendChild(refTag);
        }
        link.addEventListener('click', (event) => { event.preventDefault(); openDocument(doc.id, null, true); });
        li.appendChild(link);
        listEl.appendChild(li);
      }
      groupEl.append(headerBtn, listEl);
      sidebar.appendChild(groupEl);
    }
  }

  function updateActiveTocLink(headingId) {
    for (const link of document.querySelectorAll('#ft-toc-list .ft-toc-link[data-heading-id]')) {
      link.classList.toggle('active', link.dataset.headingId === headingId);
    }
  }

  function renderToc(tocItems) {
    const tocList = document.getElementById('ft-toc-list');
    if (!tocList) return;
    tocList.replaceChildren();
    if (!tocItems || tocItems.length === 0) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'ft-toc-link';
      emptyLi.textContent = '本页无二级目录';
      tocList.appendChild(emptyLi);
      return;
    }
    for (const item of tocItems) {
      const li = document.createElement('li');
      const link = document.createElement('a');
      link.className = 'ft-toc-link lvl-' + item.level;
      link.href = '#doc=' + encodeURIComponent(activeDocId) + '&h=' + encodeURIComponent(item.id);
      link.dataset.headingId = item.id;
      link.textContent = item.text;
      link.addEventListener('click', (event) => {
        event.preventDefault();
        document.getElementById(item.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        updateActiveTocLink(item.id);
      });
      li.appendChild(link);
      tocList.appendChild(li);
    }
    updateActiveTocLink(tocItems[0].id);
  }

  function renderPager(currentIndex) {
    const pager = document.getElementById('ft-pager');
    if (!pager) return;
    pager.replaceChildren();
    const prevDoc = currentIndex > 0 ? documentsById.get(orderedIds[currentIndex - 1]) : null;
    const nextDoc = currentIndex < orderedIds.length - 1 ? documentsById.get(orderedIds[currentIndex + 1]) : null;
    const buildCard = (doc, directionLabel, extraClass) => {
      if (!doc) return document.createElement('div');
      const link = document.createElement('a');
      link.className = 'ft-pager-card ' + extraClass;
      link.href = '#doc=' + encodeURIComponent(doc.id);
      const dir = document.createElement('span'); dir.className = 'ft-pager-dir'; dir.textContent = directionLabel;
      const title = document.createElement('span'); title.className = 'ft-pager-title'; title.textContent = doc.title;
      link.append(dir, title);
      link.addEventListener('click', (event) => { event.preventDefault(); openDocument(doc.id, null, true); });
      return link;
    };
    pager.append(buildCard(prevDoc, '上一篇', 'prev'), buildCard(nextDoc, '下一篇', 'next'));
  }

  function openDocument(docId, headingAnchor, pushHash) {
    const doc = documentsById.get(docId) || documentsById.get(orderedIds[0]);
    if (!doc) return;
    activeDocId = doc.id;
    document.title = doc.title + ' — FTEngine 帮助文档';
    const category = categoriesById.get(doc.category);
    const breadcrumb = document.getElementById('ft-breadcrumb');
    if (breadcrumb) {
      breadcrumb.replaceChildren();
      const homeLink = document.createElement('a');
      homeLink.href = '#doc=' + encodeURIComponent(BUNDLE.meta.defaultDocId);
      homeLink.textContent = 'FTEngine 帮助中心';
      homeLink.addEventListener('click', (event) => { event.preventDefault(); openDocument(BUNDLE.meta.defaultDocId, null, true); });
      const sep1 = document.createElement('span'); sep1.textContent = '/';
      const catSpan = document.createElement('span'); catSpan.textContent = category ? category.label : doc.category;
      const sep2 = document.createElement('span'); sep2.textContent = '/';
      const pill = document.createElement('span');
      pill.className = 'ft-status-pill ' + doc.status;
      pill.textContent = doc.status === 'active' ? 'ACTIVE' : 'HISTORICAL REF';
      breadcrumb.append(homeLink, sep1, catSpan, sep2, pill);
    }
    const metaPath = document.getElementById('ft-doc-path');
    const metaStaticLink = document.getElementById('ft-static-page-link');
    if (metaPath) metaPath.textContent = 'docs/' + doc.path;
    if (metaStaticLink) { metaStaticLink.href = doc.staticRoute; metaStaticLink.textContent = '独立静态页'; }
    const prose = document.getElementById('ft-prose');
    if (prose) renderArticleBlocks(doc.blocks, prose);
    renderToc(doc.toc);
    renderPager(orderedIds.indexOf(doc.id));
    for (const navLink of document.querySelectorAll('#ft-sidebar .ft-nav-link')) {
      const isCurrent = navLink.dataset.docId === doc.id;
      navLink.classList.toggle('active', isCurrent);
      if (isCurrent) navLink.closest('.ft-nav-group')?.classList.remove('collapsed');
    }
    if (pushHash) {
      const nextHash = '#doc=' + encodeURIComponent(doc.id) + (headingAnchor ? '&h=' + encodeURIComponent(headingAnchor) : '');
      if (window.location.hash !== nextHash) window.history.replaceState(null, '', nextHash);
    }
    if (headingAnchor) {
      const targetHeading = document.getElementById(headingAnchor);
      if (targetHeading) { targetHeading.scrollIntoView({ behavior: 'auto', block: 'start' }); updateActiveTocLink(headingAnchor); return; }
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function buildSnippet(plainText, queryLower) {
    if (!queryLower) return plainText.slice(0, 110);
    const matchIndex = plainText.toLowerCase().indexOf(queryLower);
    if (matchIndex < 0) return plainText.slice(0, 110);
    const start = Math.max(0, matchIndex - 32);
    const end = Math.min(plainText.length, matchIndex + queryLower.length + 76);
    return (start > 0 ? '...' : '') + plainText.slice(start, end) + (end < plainText.length ? '...' : '');
  }

  function renderSearchResults(queryLower) {
    const resultsBox = document.getElementById('ft-search-results');
    if (!resultsBox) return;
    resultsBox.replaceChildren();
    if (currentSearchHits.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'ft-search-empty';
      emptyEl.textContent = '未检索到匹配文档，请尝试切换关键词（如 VirtualMesh / 阴影 / KCC / FtPanelFrame）。';
      resultsBox.appendChild(emptyEl);
      return;
    }
    currentSearchHits.forEach((hit, hitIndex) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ft-search-item' + (hitIndex === searchSelectedIndex ? ' selected' : '');
      const head = document.createElement('div');
      head.className = 'ft-search-item-head';
      const titleSpan = document.createElement('span');
      appendHighlightedText(titleSpan, hit.title, queryLower);
      const catSpan = document.createElement('span');
      catSpan.className = 'ft-search-item-cat';
      catSpan.textContent = hit.categoryLabel;
      head.append(titleSpan, catSpan);
      const snippet = document.createElement('div');
      snippet.className = 'ft-search-snippet';
      appendHighlightedText(snippet, buildSnippet(hit.summary + ' — ' + hit.plainText, queryLower), queryLower);
      button.append(head, snippet);
      button.addEventListener('click', () => { closeSearchModal(); openDocument(hit.id, null, true); });
      resultsBox.appendChild(button);
    });
  }

  function runSearch(rawQuery) {
    const queryLower = String(rawQuery || '').trim().toLowerCase();
    const scored = [];
    for (const item of BUNDLE.searchIndex) {
      if (!queryLower) { scored.push({ item, score: 1 }); continue; }
      let score = 0;
      if (item.title.toLowerCase().includes(queryLower)) score += 100;
      if (item.path.toLowerCase().includes(queryLower)) score += 50;
      if (item.headings.some((heading) => heading.toLowerCase().includes(queryLower))) score += 45;
      if (item.summary.toLowerCase().includes(queryLower)) score += 30;
      if (item.plainText.toLowerCase().includes(queryLower)) score += 15;
      if (score > 0) scored.push({ item, score });
    }
    scored.sort((left, right) => right.score - left.score);
    currentSearchHits = scored.slice(0, 18).map((entry) => entry.item);
    searchSelectedIndex = 0;
    renderSearchResults(queryLower);
  }

  function openSearchModal() {
    const backdrop = document.getElementById('ft-search-backdrop');
    const input = document.getElementById('ft-search-input');
    if (!backdrop || !input) return;
    backdrop.classList.add('open');
    input.value = '';
    runSearch('');
    window.setTimeout(() => input.focus(), 20);
  }

  function closeSearchModal() { document.getElementById('ft-search-backdrop')?.classList.remove('open'); }
  function parseRouteFromHash() {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    return { docId: params.get('doc') || BUNDLE.meta.defaultDocId, heading: params.get('h') || null };
  }

  function wireEvents() {
    let savedTheme = 'song_dunhuang';
    try { savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY) || 'song_dunhuang'; } catch (readError) { console.debug(readError); }
    applyTheme(savedTheme);
    document.getElementById('ft-theme-select')?.addEventListener('change', (event) => applyTheme(event.target.value));
    document.getElementById('ft-sidebar-toggle')?.addEventListener('click', () => document.getElementById('ft-shell')?.classList.toggle('sidebar-collapsed'));
    document.getElementById('ft-search-trigger')?.addEventListener('click', openSearchModal);
    document.getElementById('ft-search-close')?.addEventListener('click', closeSearchModal);
    document.getElementById('ft-search-backdrop')?.addEventListener('click', (event) => { if (event.target === event.currentTarget) closeSearchModal(); });
    document.getElementById('ft-search-input')?.addEventListener('input', (event) => runSearch(event.target.value));
    window.addEventListener('keydown', (event) => {
      const isModalOpen = Boolean(document.getElementById('ft-search-backdrop')?.classList.contains('open'));
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); if (isModalOpen) closeSearchModal(); else openSearchModal(); return; }
      if (!isModalOpen) return;
      if (event.key === 'Escape') { event.preventDefault(); closeSearchModal(); }
      else if (event.key === 'ArrowDown' && currentSearchHits.length > 0) {
        event.preventDefault();
        searchSelectedIndex = (searchSelectedIndex + 1) % currentSearchHits.length;
        renderSearchResults((document.getElementById('ft-search-input')?.value || '').trim().toLowerCase());
      } else if (event.key === 'ArrowUp' && currentSearchHits.length > 0) {
        event.preventDefault();
        searchSelectedIndex = (searchSelectedIndex - 1 + currentSearchHits.length) % currentSearchHits.length;
        renderSearchResults((document.getElementById('ft-search-input')?.value || '').trim().toLowerCase());
      } else if (event.key === 'Enter' && currentSearchHits[searchSelectedIndex]) {
        event.preventDefault();
        const chosen = currentSearchHits[searchSelectedIndex];
        closeSearchModal();
        openDocument(chosen.id, null, true);
      }
    });
    window.addEventListener('scroll', () => {
      let activeId = null;
      for (const heading of document.querySelectorAll('#ft-prose h2[id], #ft-prose h3[id], #ft-prose h4[id]')) {
        if (heading.getBoundingClientRect().top <= 104) activeId = heading.id;
      }
      if (activeId) updateActiveTocLink(activeId);
    }, { passive: true });
    window.addEventListener('hashchange', () => { const route = parseRouteFromHash(); openDocument(route.docId, route.heading, false); });
  }

  renderSidebarNavigation();
  wireEvents();
  const initialRoute = parseRouteFromHash();
  openDocument(initialRoute.docId, initialRoute.heading, false);
})();`;
}
