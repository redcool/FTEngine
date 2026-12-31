// FtDocsMarkdownParser.mjs — 零外部依赖安全 Markdown 解析器（<=280L · 0 盘符 · 0 未转义 HTML）。
// 专注将 Markdown 解析为结构化安全 AST、右侧目录 TOC 与纯文本检索串，并重导出 HTML 序列化与链接提取原语。

import {
  escapeHtml,
  extractMarkdownRelativeLinks,
  renderBlocksToHtml,
  sanitizeHref,
} from './FtDocsHtmlSerializer.mjs';

export { escapeHtml, extractMarkdownRelativeLinks, renderBlocksToHtml, sanitizeHref };

const ALERT_KIND_LABELS = Object.freeze({
  NOTE: '说明', TIP: '建议', IMPORTANT: '重要', WARNING: '注意', CAUTION: '警戒',
});

export function createHeadingSlugger() {
  const usedSlugs = new Map();
  return function createSlug(headingText) {
    const cleaned = String(headingText ?? '')
      .toLowerCase()
      .replace(/[`*_~[\]()]/g, '')
      .replace(/[^\p{L}\p{N}\u4e00-\u9fff]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'section';
    const nextCount = (usedSlugs.get(cleaned) || 0) + 1;
    usedSlugs.set(cleaned, nextCount);
    return nextCount === 1 ? cleaned : `${cleaned}-${nextCount}`;
  };
}

export function stripInlineMarkdown(rawText) {
  return String(rawText ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseInlineTokens(rawText, linkResolver = null) {
  const source = String(rawText ?? '');
  const tokens = [];
  const pattern = /<br\s*\/?>|`([^`]+)`|!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*/gi;
  let lastIndex = 0;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    if (match.index > lastIndex) tokens.push({ type: 'text', value: source.slice(lastIndex, match.index) });
    if (/^<br\s*\/?>$/i.test(match[0])) {
      tokens.push({ type: 'break' });
    } else if (match[1] !== undefined) {
      tokens.push({ type: 'code', value: match[1] });
    } else if (match[2] !== undefined) {
      const resolvedImage = typeof linkResolver === 'function'
        ? linkResolver(match[3], true)
        : { href: sanitizeHref(match[3]), kind: 'external' };
      tokens.push({ type: 'image', alt: match[2], src: resolvedImage.href || sanitizeHref(match[3]) });
    } else if (match[4] !== undefined) {
      const resolvedLink = typeof linkResolver === 'function'
        ? linkResolver(match[5], false)
        : { href: sanitizeHref(match[5]), kind: 'external' };
      tokens.push({
        type: 'link',
        label: match[4],
        children: parseInlineTokens(match[4], linkResolver),
        href: sanitizeHref(resolvedLink.href || match[5]),
        kind: resolvedLink.kind || 'external',
        docId: resolvedLink.docId || null,
        anchor: resolvedLink.anchor || null,
        repoPath: resolvedLink.repoPath || null,
      });
    } else if (match[6] !== undefined) {
      tokens.push({ type: 'strong', children: parseInlineTokens(match[6], linkResolver) });
    } else if (match[7] !== undefined) {
      tokens.push({ type: 'del', children: parseInlineTokens(match[7], linkResolver) });
    } else if (match[8] !== undefined) {
      tokens.push({ type: 'em', children: parseInlineTokens(match[8], linkResolver) });
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < source.length) tokens.push({ type: 'text', value: source.slice(lastIndex) });
  return tokens;
}

function splitTableCells(lineText) {
  const trimmed = lineText.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let currentCell = '';
  let escaped = false;
  for (let index = 0; index < trimmed.length; index += 1) {
    const character = trimmed[index];
    if (escaped) { currentCell += character; escaped = false; continue; }
    if (character === '\\') { escaped = true; continue; }
    if (character === '|') { cells.push(currentCell.trim()); currentCell = ''; continue; }
    currentCell += character;
  }
  cells.push(currentCell.trim());
  return cells;
}

function parseTableAlignments(separatorLine) {
  const trimmed = separatorLine.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return null;
  const cells = splitTableCells(trimmed);
  if (cells.length === 0) return null;
  const alignments = [];
  for (const cellText of cells) {
    if (!/^:?-{1,}:?$/.test(cellText)) return null;
    if (cellText.startsWith(':') && cellText.endsWith(':')) alignments.push('center');
    else if (cellText.endsWith(':')) alignments.push('right');
    else alignments.push('left');
  }
  return alignments;
}

function isBlockStarter(lines, lineIndex) {
  const currentLine = lines[lineIndex];
  if (currentLine === undefined) return true;
  const trimmed = currentLine.trim();
  if (!trimmed || /^(```|~~~)/.test(trimmed) || /^#{1,6}\s+/.test(trimmed) || /^>\s?/.test(trimmed)) return true;
  if (/^([-*_])\1{2,}$/.test(trimmed.replace(/\s+/g, ''))) return true;
  if (/^(\s*)([-*+]|\d+\.)\s+/.test(currentLine)) return true;
  return trimmed.includes('|') && Boolean(lines[lineIndex + 1] && parseTableAlignments(lines[lineIndex + 1]));
}

export function parseMarkdownDocument(markdownSource, options = {}) {
  const linkResolver = typeof options.resolveLink === 'function' ? options.resolveLink : null;
  const lines = String(markdownSource ?? '').replace(/\r\n/g, '\n').split('\n');
  const nextSlug = createHeadingSlugger();
  const blocks = [];
  const toc = [];
  const plainSegments = [];
  let lineIndex = 0;

  while (lineIndex < lines.length) {
    const rawLine = lines[lineIndex];
    const trimmed = rawLine.trim();
    if (!trimmed) { lineIndex += 1; continue; }

    const fenceMatch = trimmed.match(/^(```+|~~~+)\s*([A-Za-z0-9_+-]*)/);
    if (fenceMatch) {
      const fenceMarker = fenceMatch[1];
      const language = (fenceMatch[2] || '').toLowerCase();
      const codeLines = [];
      lineIndex += 1;
      while (lineIndex < lines.length && !lines[lineIndex].trim().startsWith(fenceMarker)) {
        codeLines.push(lines[lineIndex]);
        lineIndex += 1;
      }
      if (lineIndex < lines.length) lineIndex += 1;
      const codeText = codeLines.join('\n');
      blocks.push(language === 'mermaid' ? { type: 'mermaid', code: codeText } : { type: 'code', language: language || 'text', code: codeText });
      plainSegments.push(codeText.replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').slice(0, 320));
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawTitle = headingMatch[2];
      const cleanTitle = stripInlineMarkdown(rawTitle);
      const id = nextSlug(cleanTitle);
      blocks.push({ type: 'heading', level, id, text: cleanTitle, children: parseInlineTokens(rawTitle, linkResolver) });
      if (level >= 2 && level <= 4) toc.push({ level, id, text: cleanTitle });
      plainSegments.push(cleanTitle);
      lineIndex += 1;
      continue;
    }

    if (/^([-*_])\1{2,}$/.test(trimmed.replace(/\s+/g, ''))) {
      blocks.push({ type: 'hr' });
      lineIndex += 1;
      continue;
    }

    if (trimmed.includes('|') && lines[lineIndex + 1]) {
      const alignments = parseTableAlignments(lines[lineIndex + 1]);
      if (alignments) {
        const headers = splitTableCells(rawLine).map((cell) => parseInlineTokens(cell, linkResolver));
        plainSegments.push(splitTableCells(rawLine).map(stripInlineMarkdown).join(' '));
        lineIndex += 2;
        const rows = [];
        while (lineIndex < lines.length && lines[lineIndex].trim().includes('|')) {
          const rawCells = splitTableCells(lines[lineIndex]);
          rows.push(rawCells.map((cell) => parseInlineTokens(cell, linkResolver)));
          plainSegments.push(rawCells.map(stripInlineMarkdown).join(' '));
          lineIndex += 1;
        }
        blocks.push({ type: 'table', alignments, headers, rows });
        continue;
      }
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (lineIndex < lines.length && /^>\s?/.test(lines[lineIndex].trim())) {
        quoteLines.push(lines[lineIndex].trim().replace(/^>\s?/, ''));
        lineIndex += 1;
      }
      const alertMatch = quoteLines[0]?.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i);
      const bodyText = (alertMatch ? quoteLines.slice(1) : quoteLines).join('\n').trim();
      const paragraphs = bodyText.split(/\n{2,}/).filter(Boolean).map((item) => parseInlineTokens(item.replace(/\n/g, ' '), linkResolver));
      if (alertMatch) {
        const alertKind = alertMatch[1].toUpperCase();
        blocks.push({ type: 'alert', kind: alertKind.toLowerCase(), label: ALERT_KIND_LABELS[alertKind] || alertKind, paragraphs });
      } else {
        blocks.push({ type: 'blockquote', paragraphs });
      }
      plainSegments.push(stripInlineMarkdown(bodyText));
      continue;
    }

    const listMatch = rawLine.match(/^(\s*)([-*+]|\d+\.)\s+(.+)$/);
    if (listMatch) {
      const ordered = /^\d+\.$/.test(listMatch[2]);
      const items = [];
      while (lineIndex < lines.length) {
        const itemMatch = lines[lineIndex].match(/^(\s*)([-*+]|\d+\.)\s+(.+)$/);
        if (!itemMatch) break;
        const itemOrdered = /^\d+\.$/.test(itemMatch[2]);
        if (itemOrdered !== ordered && itemMatch[1].length === 0) break;
        items.push({ indent: Math.min(2, Math.floor(itemMatch[1].length / 2)), children: parseInlineTokens(itemMatch[3], linkResolver) });
        plainSegments.push(stripInlineMarkdown(itemMatch[3]));
        lineIndex += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    const paragraphLines = [trimmed];
    lineIndex += 1;
    while (lineIndex < lines.length && !isBlockStarter(lines, lineIndex)) {
      paragraphLines.push(lines[lineIndex].trim());
      lineIndex += 1;
    }
    const paragraphText = paragraphLines.join(' ');
    blocks.push({ type: 'paragraph', children: parseInlineTokens(paragraphText, linkResolver) });
    plainSegments.push(stripInlineMarkdown(paragraphText));
  }

  return { blocks, toc, plainText: plainSegments.join(' ').replace(/\s+/g, ' ').trim() };
}
