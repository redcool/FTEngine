// FtHelpDocsDomRenderer.mjs — 客户端零 innerHTML 纯 DOM 正文渲染与剪贴板片段（<=180L · 0 盘符）。

export function buildHelpDocsDomRendererSnippet() {
  return `
  function createSvgIcon(pathCommands, size) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', String(size || 15));
    svg.setAttribute('height', String(size || 15));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const command of pathCommands) {
      const pathNode = document.createElementNS(SVG_NS, 'path');
      pathNode.setAttribute('d', command);
      svg.appendChild(pathNode);
    }
    return svg;
  }

  function fallbackCopy(text, onDone) {
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.setAttribute('readonly', 'readonly');
    helper.style.position = 'fixed';
    helper.style.opacity = '0';
    document.body.appendChild(helper);
    helper.select();
    try { document.execCommand('copy'); onDone(); } catch (copyError) { console.debug(copyError); }
    helper.remove();
  }

  function copyPlainText(text, buttonEl) {
    const markCopied = () => {
      const original = buttonEl.textContent;
      buttonEl.textContent = '已复制';
      window.setTimeout(() => { buttonEl.textContent = original; }, 1400);
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(markCopied).catch(() => fallbackCopy(text, markCopied));
      return;
    }
    fallbackCopy(text, markCopied);
  }

  function appendHighlightedText(parentNode, text, queryLower) {
    if (!queryLower) { parentNode.appendChild(document.createTextNode(text)); return; }
    const lowerText = text.toLowerCase();
    let cursor = 0;
    let foundIndex = lowerText.indexOf(queryLower, cursor);
    while (foundIndex !== -1) {
      if (foundIndex > cursor) parentNode.appendChild(document.createTextNode(text.slice(cursor, foundIndex)));
      const mark = document.createElement('mark');
      mark.textContent = text.slice(foundIndex, foundIndex + queryLower.length);
      parentNode.appendChild(mark);
      cursor = foundIndex + queryLower.length;
      foundIndex = lowerText.indexOf(queryLower, cursor);
    }
    if (cursor < text.length) parentNode.appendChild(document.createTextNode(text.slice(cursor)));
  }

  function renderInlineNodes(tokens, container) {
    for (const token of tokens) {
      if (token.type === 'text') container.appendChild(document.createTextNode(token.value));
      else if (token.type === 'break') container.appendChild(document.createElement('br'));
      else if (token.type === 'code') {
        const codeEl = document.createElement('code');
        codeEl.textContent = token.value;
        container.appendChild(codeEl);
      } else if (token.type === 'strong' || token.type === 'em' || token.type === 'del') {
        const node = document.createElement(token.type);
        renderInlineNodes(token.children || [], node);
        container.appendChild(node);
      } else if (token.type === 'image') {
        const img = document.createElement('img');
        img.className = 'ft-doc-img';
        img.src = token.src;
        img.alt = token.alt || '';
        img.loading = 'lazy';
        container.appendChild(img);
      } else if (token.type === 'link') {
        if (token.kind === 'repo-source') {
          const badge = document.createElement('span');
          badge.className = 'ft-repo-ref';
          badge.title = '仓库源码路径: ' + (token.repoPath || token.href);
          renderInlineNodes(token.children || [], badge);
          container.appendChild(badge);
        } else {
          const anchor = document.createElement('a');
          anchor.href = token.href;
          if (token.kind === 'external') { anchor.target = '_blank'; anchor.rel = 'noopener noreferrer'; }
          if (token.docId) {
            anchor.addEventListener('click', (event) => {
              event.preventDefault();
              openDocument(token.docId, token.anchor || null, true);
            });
          }
          renderInlineNodes(token.children || [], anchor);
          container.appendChild(anchor);
        }
      }
    }
  }

  function createCodePanel(languageLabel, codeText, cardClassName, copyLabel) {
    const wrapper = document.createElement('div');
    wrapper.className = cardClassName;
    const header = document.createElement('div');
    header.className = 'ft-code-head';
    const langTag = document.createElement('span');
    langTag.className = 'ft-code-lang';
    langTag.textContent = languageLabel;
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'ft-copy-btn';
    copyBtn.textContent = copyLabel;
    copyBtn.addEventListener('click', () => copyPlainText(codeText, copyBtn));
    header.append(langTag, copyBtn);
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = codeText;
    pre.appendChild(code);
    wrapper.append(header, pre);
    return wrapper;
  }

  function renderArticleBlocks(blocks, targetContainer) {
    targetContainer.replaceChildren();
    for (const block of blocks) {
      if (block.type === 'heading') {
        const headingEl = document.createElement('h' + block.level);
        headingEl.id = block.id;
        renderInlineNodes(block.children || [], headingEl);
        targetContainer.appendChild(headingEl);
      } else if (block.type === 'paragraph') {
        const paragraphEl = document.createElement('p');
        renderInlineNodes(block.children || [], paragraphEl);
        targetContainer.appendChild(paragraphEl);
      } else if (block.type === 'hr') {
        targetContainer.appendChild(document.createElement('hr'));
      } else if (block.type === 'code') {
        targetContainer.appendChild(createCodePanel(block.language || 'text', block.code, 'ft-code-block', '复制代码'));
      } else if (block.type === 'mermaid') {
        targetContainer.appendChild(createCodePanel('MERMAID DIAGRAM', block.code, 'ft-mermaid-card', '复制源码'));
      } else if (block.type === 'blockquote' || block.type === 'alert') {
        const box = document.createElement(block.type === 'alert' ? 'div' : 'blockquote');
        if (block.type === 'alert') {
          box.className = 'ft-alert ft-alert-' + block.kind;
          const titleEl = document.createElement('div');
          titleEl.className = 'ft-alert-title';
          titleEl.textContent = block.label;
          box.appendChild(titleEl);
        }
        for (const paraTokens of block.paragraphs) {
          const paraEl = document.createElement('p');
          renderInlineNodes(paraTokens, paraEl);
          box.appendChild(paraEl);
        }
        targetContainer.appendChild(box);
      } else if (block.type === 'list') {
        const listEl = document.createElement(block.ordered ? 'ol' : 'ul');
        for (const item of block.items) {
          const li = document.createElement('li');
          li.className = 'ft-indent-' + (item.indent || 0);
          renderInlineNodes(item.children || [], li);
          listEl.appendChild(li);
        }
        targetContainer.appendChild(listEl);
      } else if (block.type === 'table') {
        const wrap = document.createElement('div');
        wrap.className = 'ft-table-wrap';
        const table = document.createElement('table');
        const thead = document.createElement('thead');
        const headTr = document.createElement('tr');
        block.headers.forEach((cellTokens, columnIndex) => {
          const th = document.createElement('th');
          th.style.textAlign = block.alignments[columnIndex] || 'left';
          renderInlineNodes(cellTokens, th);
          headTr.appendChild(th);
        });
        thead.appendChild(headTr);
        const tbody = document.createElement('tbody');
        for (const row of block.rows) {
          const tr = document.createElement('tr');
          row.forEach((cellTokens, columnIndex) => {
            const td = document.createElement('td');
            td.style.textAlign = block.alignments[columnIndex] || 'left';
            renderInlineNodes(cellTokens, td);
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        }
        table.append(thead, tbody);
        wrap.appendChild(table);
        targetContainer.appendChild(wrap);
      }
    }
  }`;
}
