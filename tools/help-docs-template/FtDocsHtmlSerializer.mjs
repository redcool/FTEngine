// FtDocsHtmlSerializer.mjs — 安全 HTML 转义、AST 静态 HTML 序列化与相对链接提取（<=140L · 0 盘符）。

export function escapeHtml(rawText) {
  return String(rawText ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeHref(rawHref) {
  const trimmed = String(rawHref ?? '').trim();
  if (!trimmed) return '#';
  const normalizedScheme = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (normalizedScheme.startsWith('javascript:') || normalizedScheme.startsWith('vbscript:') || normalizedScheme.startsWith('data:')) {
    return '#';
  }
  return trimmed;
}

export function renderInlineToHtml(tokens) {
  return tokens.map((token) => {
    if (token.type === 'text') return escapeHtml(token.value);
    if (token.type === 'break') return '<br>';
    if (token.type === 'code') return `<code>${escapeHtml(token.value)}</code>`;
    if (token.type === 'strong') return `<strong>${renderInlineToHtml(token.children)}</strong>`;
    if (token.type === 'em') return `<em>${renderInlineToHtml(token.children)}</em>`;
    if (token.type === 'del') return `<del>${renderInlineToHtml(token.children)}</del>`;
    if (token.type === 'image') {
      return `<img class="ft-doc-img" src="${escapeHtml(sanitizeHref(token.src))}" alt="${escapeHtml(token.alt)}" loading="lazy">`;
    }
    if (token.type === 'link') {
      if (token.kind === 'repo-source') {
        return `<span class="ft-repo-ref" title="${escapeHtml(token.repoPath || token.href)}">${renderInlineToHtml(token.children)}</span>`;
      }
      const attrs = token.kind === 'external' ? ' target="_blank" rel="noopener noreferrer"' : '';
      return `<a href="${escapeHtml(sanitizeHref(token.href))}"${attrs}>${renderInlineToHtml(token.children)}</a>`;
    }
    return '';
  }).join('');
}

export function renderBlocksToHtml(blocks) {
  return blocks.map((block) => {
    if (block.type === 'heading') {
      return `<h${block.level} id="${escapeHtml(block.id)}">${renderInlineToHtml(block.children)}</h${block.level}>`;
    }
    if (block.type === 'paragraph') return `<p>${renderInlineToHtml(block.children)}</p>`;
    if (block.type === 'hr') return '<hr>';
    if (block.type === 'code') {
      return `<div class="ft-code-block"><div class="ft-code-head"><span class="ft-code-lang">${escapeHtml(block.language)}</span><button type="button" class="ft-copy-btn" data-copy-code="1">复制代码</button></div><pre><code>${escapeHtml(block.code)}</code></pre></div>`;
    }
    if (block.type === 'mermaid') {
      return `<div class="ft-mermaid-card"><div class="ft-code-head"><span class="ft-code-lang">MERMAID DIAGRAM</span><button type="button" class="ft-copy-btn" data-copy-code="1">复制源码</button></div><pre class="ft-mermaid-src"><code>${escapeHtml(block.code)}</code></pre></div>`;
    }
    if (block.type === 'blockquote') {
      return `<blockquote>${block.paragraphs.map((paragraph) => `<p>${renderInlineToHtml(paragraph)}</p>`).join('')}</blockquote>`;
    }
    if (block.type === 'alert') {
      return `<div class="ft-alert ft-alert-${escapeHtml(block.kind)}"><div class="ft-alert-title">${escapeHtml(block.label)}</div>${block.paragraphs.map((paragraph) => `<p>${renderInlineToHtml(paragraph)}</p>`).join('')}</div>`;
    }
    if (block.type === 'list') {
      const listTag = block.ordered ? 'ol' : 'ul';
      const itemsHtml = block.items.map((item) => `<li class="ft-indent-${item.indent}">${renderInlineToHtml(item.children)}</li>`).join('');
      return `<${listTag}>${itemsHtml}</${listTag}>`;
    }
    if (block.type === 'table') {
      const headRow = block.headers.map((cell, columnIndex) => `<th style="text-align:${block.alignments[columnIndex] || 'left'}">${renderInlineToHtml(cell)}</th>`).join('');
      const bodyRows = block.rows.map((row) => `<tr>${row.map((cell, columnIndex) => `<td style="text-align:${block.alignments[columnIndex] || 'left'}">${renderInlineToHtml(cell)}</td>`).join('')}</tr>`).join('');
      return `<div class="ft-table-wrap"><table><thead><tr>${headRow}</tr></thead><tbody>${bodyRows}</tbody></table></div>`;
    }
    return '';
  }).join('\n');
}

export function extractMarkdownRelativeLinks(markdownSource) {
  const lines = String(markdownSource ?? '').replace(/\r\n/g, '\n').split('\n');
  const results = [];
  let inFence = false;
  let fenceMarker = '';
  const linkPattern = /!?\[[^\]]*\]\(([^)]+)\)/g;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const fenceMatch = trimmed.match(/^(```+|~~~+)/);
    if (fenceMatch) {
      if (!inFence) { inFence = true; fenceMarker = fenceMatch[1]; }
      else if (trimmed.startsWith(fenceMarker)) { inFence = false; fenceMarker = ''; }
      continue;
    }
    if (inFence) continue;
    const withoutInlineCode = rawLine.replace(/`[^`]*`/g, '');
    let match;
    while ((match = linkPattern.exec(withoutInlineCode)) !== null) {
      const rawTarget = match[1].trim();
      const targetPath = rawTarget.split('#')[0].trim();
      if (!targetPath || /^(https?:|mailto:|#)/i.test(targetPath)) continue;
      results.push({ rawTarget, targetPath });
    }
  }
  return results;
}
