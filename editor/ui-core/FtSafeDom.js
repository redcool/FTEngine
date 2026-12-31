// FtSafeDom.js — FTEditor 3.0 零动态 HTML 拼接纯 DOM / SVG 构造工具（<=65L · 0 盘符 · --release 0 B 物理剥离）。

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 安全清空容器全部子节点（兼容无头 Mock DOM，无需 replaceChildren 也零泄漏）。 */
export function clearDomChildren(node) {
  if (!node) return;
  if (typeof node.replaceChildren === 'function') { node.replaceChildren(); return; }
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** 纯 createElement 节点构造器（attrs 支持 style/dataset/on* 事件，children 支持字符串/节点/数组）。 */
export function createDomEl(tag, attrs = null, ...children) {
  const doc = (attrs && attrs._doc) || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.createElement !== 'function') return null;
  const el = doc.createElement(tag);
  if (attrs && typeof attrs === 'object') {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === '_doc' || v === undefined || v === null || v === false) continue;
      if (k === 'className' || k === 'class') el.className = String(v);
      else if (k === 'style' && el.style) { if (typeof v === 'object') Object.assign(el.style, v); else el.style.cssText = String(v); }
      else if (k === 'dataset' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (el.dataset) el.dataset[dk] = String(dv);
          else el.setAttribute?.(`data-${dk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(dv));
        }
      } else if (k.startsWith('on') && typeof v === 'function') el.addEventListener?.(k.slice(2).toLowerCase(), v);
      else if (k in el && k !== 'list' && k !== 'type' && k !== 'for') el[k] = v;
      else el.setAttribute?.(k, v === true ? '' : String(v));
    }
  }
  const appendChildSafe = (c) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { for (const x of c) appendChildSafe(x); return; }
    if (typeof c === 'string' || typeof c === 'number') el.appendChild(doc.createTextNode(String(c)));
    else el.appendChild(c);
  };
  for (const ch of children) appendChildSafe(ch);
  return el;
}

/** 纯 createElementNS SVG 节点构造器（零字符串拼接）。 */
export function createSvgEl(tag, attrs = null, ...children) {
  const doc = (attrs && attrs._doc) || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.createElementNS !== 'function') return null;
  const el = doc.createElementNS(SVG_NS, tag);
  if (attrs && typeof attrs === 'object') {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === '_doc' || v === undefined || v === null) continue;
      if (k === 'textContent') el.textContent = String(v);
      else el.setAttribute(k, String(v));
    }
  }
  for (const ch of children) {
    if (!ch) continue;
    if (Array.isArray(ch)) { for (const x of ch) if (x) el.appendChild(x); }
    else if (typeof ch === 'string' || typeof ch === 'number') el.textContent = (el.textContent || '') + String(ch);
    else el.appendChild(ch);
  }
  return el;
}
