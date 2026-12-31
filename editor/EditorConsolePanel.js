// EditorConsolePanel.js — FTEditor 统一 FtPanelFrame 底部可折叠 Console & Log 指令台（<=320L · 0 旧深蓝 · 0 Emoji · --release 0 B）。

import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';

const STYLE_ID = 'ft-editor-console-panel-v2-style';
const LEVEL_STYLES = Object.freeze({
  info: { color: 'var(--ft-accent-hi,#72A6B9)', badge: 'INFO' },
  warn: { color: 'var(--ft-gold,#C49B5C)', badge: 'WARN' },
  error: { color: 'var(--ft-danger,#B65B52)', badge: 'ERR' },
  cmd: { color: 'var(--ft-play-hi,#70AE90)', badge: 'CMD' },
});

function formatTimeStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function ensureConsoleStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = [
    '.ft-pframe.ft-console-win{left:10px;bottom:10px;width:620px;height:218px;z-index:9988;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;}',
    '.ft-con-bar{display:flex;align-items:center;gap:4px;padding:4px 7px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));background:var(--ft-bg-1,#17191C);flex-wrap:wrap;flex-shrink:0;}',
    '.ft-con-list{flex:1;min-height:0;overflow-y:auto;padding:3px 4px;}',
    '.ft-con-cmd{display:flex;align-items:center;gap:5px;padding:4px 18px 5px 7px;border-top:1px solid var(--ft-border,rgba(222,217,206,.14));background:var(--ft-bg-2,#1D2024);flex-shrink:0;}',
    '.ft-con-inp{flex:1;padding:3px 6px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-size:10.5px;font-family:inherit;outline:none;}',
    '.ft-con-inp:focus{border-color:var(--ft-accent-hi,#72A6B9);}',
  ].join('\n');
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建统一 FtPanelFrame 底部 Console & Log 过滤与指令面板（4 轮 +0/+0）。 */
export function createEditorConsolePanel({
  documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
  windowManager = null,
  panelId = 'ft_editor_console',
  consoleRouter = null,
  onExecCommand = null,
  onClose = null,
  initialVisible = false,
  maxEntries = 300,
} = {}) {
  const cap = Math.max(20, Math.trunc(Number(maxEntries) || 300));
  const entries = [];
  const cmdHistory = [];
  let historyCursor = -1, activeLevelFilter = 'all', collapseDuplicates = true, searchFilter = '';
  let visible = Boolean(initialVisible), mounted = false, disposed = false;
  let frame = null, rootEl = null, headerEl = null, bodyEl = null, listEl = null, cmdInputEl = null, searchInputEl = null;
  let btnAll = null, btnInfo = null, btnWarn = null, btnErr = null, btnCollapse = null, interceptRestore = null;

  function countByLevel() {
    let info = 0, warn = 0, error = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const lv = entries[i].level;
      if (lv === 'warn') warn += 1; else if (lv === 'error') error += 1; else info += 1;
    }
    return { total: entries.length, info, warn, error };
  }

  function getFilteredEntries() {
    const q = searchFilter.trim().toLowerCase();
    const matched = [];
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      if (activeLevelFilter === 'info' && e.level !== 'info' && e.level !== 'cmd') continue;
      if (activeLevelFilter === 'warn' && e.level !== 'warn') continue;
      if (activeLevelFilter === 'error' && e.level !== 'error') continue;
      if (q && !`${e.message} ${e.source}`.toLowerCase().includes(q)) continue;
      matched.push(e);
    }
    if (!collapseDuplicates) return matched.map((e) => ({ ...e, count: 1 }));
    const grouped = [], byKey = new Map();
    for (let i = 0; i < matched.length; i += 1) {
      const e = matched[i], key = `${e.level}|${e.message}`;
      if (byKey.has(key)) { const rec = byKey.get(key); rec.count += 1; rec.time = e.time; }
      else { const rec = { ...e, count: 1 }; byKey.set(key, rec); grouped.push(rec); }
    }
    return grouped;
  }

  function styleChip(btn, active, color) {
    if (!btn?.style) return;
    Object.assign(btn.style, {
      padding: '2px 6px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontFamily: 'inherit',
      border: `1px solid ${active ? color : 'var(--ft-border,rgba(222,217,206,.16))'}`,
      background: active ? 'var(--ft-accent-bg,rgba(90,143,163,.22))' : 'var(--ft-bg-2,#1D2024)',
      color: active ? color : 'var(--ft-text-2,#9A968D)', fontWeight: active ? '700' : '500',
    });
  }

  function refresh() {
    const counts = countByLevel();
    if (btnAll) { btnAll.textContent = `All(${counts.total})`; styleChip(btnAll, activeLevelFilter === 'all', 'var(--ft-accent-hi,#72A6B9)'); }
    if (btnInfo) { btnInfo.textContent = `Info(${counts.info})`; styleChip(btnInfo, activeLevelFilter === 'info', 'var(--ft-accent-hi,#72A6B9)'); }
    if (btnWarn) { btnWarn.textContent = `Warn(${counts.warn})`; styleChip(btnWarn, activeLevelFilter === 'warn', 'var(--ft-gold,#C49B5C)'); }
    if (btnErr) { btnErr.textContent = `Err(${counts.error})`; styleChip(btnErr, activeLevelFilter === 'error', 'var(--ft-danger,#B65B52)'); }
    if (btnCollapse) styleChip(btnCollapse, collapseDuplicates, 'var(--ft-play-hi,#70AE90)');

    const rows = getFilteredEntries();
    if (!listEl || !documentObj) return rows;
    listEl.textContent = '';
    if (rows.length === 0) {
      const empty = documentObj.createElement('div');
      empty.textContent = '（暂无日志，可在下方输入 UE 控制台指令如 stat rhi / r.ShMode 16，按 Tab 补全）';
      Object.assign(empty.style, { color: 'var(--ft-text-3,#6D6A63)', padding: '8px 6px', fontSize: '10.4px' });
      listEl.appendChild(empty);
      return rows;
    }
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i], meta = LEVEL_STYLES[r.level] || LEVEL_STYLES.info;
      const line = documentObj.createElement('div');
      line.setAttribute('data-ft-console-row', r.level);
      Object.assign(line.style, { display: 'flex', alignItems: 'baseline', gap: '6px', padding: '2px 6px', borderBottom: '1px solid var(--ft-border-subtle,rgba(222,217,206,.08))', fontSize: '10.4px', lineHeight: '1.4' });
      const ts = documentObj.createElement('span'); ts.textContent = r.time; ts.style.color = 'var(--ft-text-3,#6D6A63)'; ts.style.flexShrink = '0';
      const tag = documentObj.createElement('span'); tag.textContent = meta.badge;
      Object.assign(tag.style, { color: meta.color, fontWeight: '700', fontSize: '9.4px', minWidth: '30px', flexShrink: '0' });
      const msg = documentObj.createElement('span'); msg.textContent = r.source ? `[${r.source}] ${r.message}` : r.message;
      Object.assign(msg.style, { color: r.level === 'error' ? 'var(--ft-danger,#B65B52)' : (r.level === 'warn' ? 'var(--ft-gold,#C49B5C)' : 'var(--ft-text-1,#DED9CE)'), flex: '1', wordBreak: 'break-word' });
      line.appendChild(ts); line.appendChild(tag); line.appendChild(msg);
      if (r.count > 1) {
        const cnt = documentObj.createElement('span'); cnt.textContent = `×${r.count}`;
        cnt.setAttribute('data-ft-console-collapse-count', String(r.count));
        Object.assign(cnt.style, { padding: '0 5px', borderRadius: '999px', background: 'var(--ft-accent-bg,rgba(90,143,163,.2))', color: 'var(--ft-accent-hi,#72A6B9)', fontSize: '9.5px', flexShrink: '0' });
        line.appendChild(cnt);
      }
      listEl.appendChild(line);
    }
    if ('scrollTop' in listEl && 'scrollHeight' in listEl) listEl.scrollTop = listEl.scrollHeight;
    return rows;
  }

  function pushLog(level = 'info', message = '', source = '') {
    if (disposed) return null;
    const lv = level === 'warn' || level === 'error' || level === 'cmd' ? level : 'info';
    const entry = { level: lv, message: String(message ?? ''), source: String(source || ''), time: formatTimeStamp() };
    entries.push(entry);
    if (entries.length > cap) entries.shift();
    if (visible && mounted) refresh();
    return entry;
  }

  function clear() { entries.length = 0; refresh(); return true; }

  function executeCommand(rawLine) {
    const line = String(rawLine || '').trim();
    if (!line) return { ok: false, message: 'empty_command' };
    if (cmdHistory[cmdHistory.length - 1] !== line) cmdHistory.push(line);
    if (cmdHistory.length > 50) cmdHistory.shift();
    historyCursor = cmdHistory.length;
    pushLog('cmd', `> ${line}`);
    let res = { ok: false, message: 'no_console_router' };
    if (typeof onExecCommand === 'function') res = onExecCommand(line) || res;
    else if (consoleRouter && typeof consoleRouter.exec === 'function') res = consoleRouter.exec(line) || res;
    pushLog(res.ok ? 'info' : 'warn', res.message ?? JSON.stringify(res));
    return res;
  }

  function autocompleteCommand(prefix) {
    const p = String(prefix || '').trim().toLowerCase();
    if (!p || !consoleRouter || typeof consoleRouter.listCommands !== 'function') return null;
    const hit = (consoleRouter.listCommands() || []).find((item) => String(item?.name || item || '').toLowerCase().startsWith(p));
    return hit ? String(hit.name || hit) : null;
  }

  function attachConsoleIntercept(consoleObj = globalThis.console) {
    if (interceptRestore || !consoleObj || disposed) return () => {};
    const origLog = consoleObj.log, origWarn = consoleObj.warn, origErr = consoleObj.error;
    const fmt = (args) => args.map((a) => (typeof a === 'string' ? a : (a instanceof Error ? a.message : String(a)))).join(' ');
    consoleObj.log = (...args) => { pushLog('info', fmt(args)); return origLog.apply(consoleObj, args); };
    consoleObj.warn = (...args) => { pushLog('warn', fmt(args)); return origWarn.apply(consoleObj, args); };
    consoleObj.error = (...args) => { pushLog('error', fmt(args)); return origErr.apply(consoleObj, args); };
    interceptRestore = () => { consoleObj.log = origLog; consoleObj.warn = origWarn; consoleObj.error = origErr; interceptRestore = null; };
    return interceptRestore;
  }

  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    if (rootEl) rootEl.style.display = visible ? 'flex' : 'none';
    if (visible) refresh();
    return visible;
  }

  function mount(container = null) {
    if (mounted || disposed || !documentObj) return false;
    const host = container || documentObj.body;
    if (!host) return false;
    ensureConsoleStyles(documentObj);
    frame = createFtPanelFrame({
      container: host, doc: documentObj, panelId, title: 'Console & Log', icon: 'terminal',
      className: 'ft-console-win', windowManager, minWidth: 360, minHeight: 160,
      onClose: () => { setVisible(false); onClose?.(); },
    });
    rootEl = frame.root; headerEl = frame.header; bodyEl = frame.body;
    rootEl.setAttribute('data-ft-editor-console', '1');
    rootEl.style.display = visible ? 'flex' : 'none';

    const bar = documentObj.createElement('div'); bar.className = 'ft-con-bar';
    const mkBtn = (txt, tip, attr, fn) => {
      const b = documentObj.createElement('button'); b.type = 'button'; b.textContent = txt; b.title = tip;
      if (attr) b.setAttribute('data-ft-console-btn', attr);
      b.addEventListener('click', fn); bar.appendChild(b); return b;
    };
    btnAll = mkBtn('All(0)', '显示全部日志', 'all', () => { activeLevelFilter = 'all'; refresh(); });
    btnInfo = mkBtn('Info(0)', '仅显示普通与指令日志', 'info', () => { activeLevelFilter = 'info'; refresh(); });
    btnWarn = mkBtn('Warn(0)', '仅显示警告日志', 'warn', () => { activeLevelFilter = 'warn'; refresh(); });
    btnErr = mkBtn('Err(0)', '仅显示错误日志', 'error', () => { activeLevelFilter = 'error'; refresh(); });
    btnCollapse = mkBtn('Collapse', '合并相同重复日志（Unity Collapse）', 'collapse', () => { collapseDuplicates = !collapseDuplicates; refresh(); });
    const btnClear = mkBtn('Clear', '清空日志流', 'clear', () => clear());
    styleChip(btnClear, false, 'var(--ft-text-1,#DED9CE)');

    searchInputEl = documentObj.createElement('input');
    searchInputEl.type = 'search'; searchInputEl.placeholder = '过滤日志...'; searchInputEl.className = 'ft-con-inp';
    searchInputEl.style.minWidth = '100px';
    searchInputEl.addEventListener('input', () => { searchFilter = searchInputEl.value; refresh(); });
    bar.appendChild(searchInputEl);

    listEl = documentObj.createElement('div'); listEl.className = 'ft-con-list';

    const cmdRow = documentObj.createElement('div'); cmdRow.className = 'ft-con-cmd';
    const promptSp = documentObj.createElement('span'); promptSp.textContent = '>'; promptSp.style.color = 'var(--ft-play-hi,#70AE90)'; promptSp.style.fontWeight = '700';
    cmdInputEl = documentObj.createElement('input');
    cmdInputEl.type = 'text'; cmdInputEl.className = 'ft-con-inp';
    cmdInputEl.placeholder = '输入 UE 指令（如 stat rhi / r.ShMode 16），Enter 执行，↑/↓ 历史，Tab 补全';
    cmdInputEl.setAttribute('data-ft-console-cmd-input', '1');
    cmdInputEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault?.(); const line = cmdInputEl.value; cmdInputEl.value = ''; executeCommand(line); }
      else if (ev.key === 'ArrowUp' && cmdHistory.length > 0) { ev.preventDefault?.(); historyCursor = Math.max(0, historyCursor - 1); cmdInputEl.value = cmdHistory[historyCursor] || ''; }
      else if (ev.key === 'ArrowDown' && cmdHistory.length > 0) { ev.preventDefault?.(); historyCursor = Math.min(cmdHistory.length, historyCursor + 1); cmdInputEl.value = cmdHistory[historyCursor] || ''; }
      else if (ev.key === 'Tab') { const hit = autocompleteCommand(cmdInputEl.value); if (hit) { ev.preventDefault?.(); cmdInputEl.value = `${hit} `; } }
    });
    cmdRow.appendChild(promptSp); cmdRow.appendChild(cmdInputEl);
    bodyEl.appendChild(bar); bodyEl.appendChild(listEl); bodyEl.appendChild(cmdRow);
    mounted = true;
    refresh();
    return true;
  }

  function unmount() {
    if (!mounted) return;
    frame?.dispose?.();
    frame = null; rootEl = null; headerEl = null; bodyEl = null; listEl = null; cmdInputEl = null; searchInputEl = null;
    btnAll = null; btnInfo = null; btnWarn = null; btnErr = null; btnCollapse = null;
    mounted = false;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (interceptRestore) interceptRestore();
    unmount();
    entries.length = 0; cmdHistory.length = 0;
  }

  return {
    get mounted() { return mounted; }, get visible() { return visible; },
    get rootEl() { return rootEl; }, get headerEl() { return headerEl; }, get bodyEl() { return bodyEl; },
    get entryCount() { return entries.length; }, get activeLevelFilter() { return activeLevelFilter; },
    get collapseDuplicates() { return collapseDuplicates; },
    setFilterLevel: (lv) => { activeLevelFilter = ['all', 'info', 'warn', 'error'].includes(lv) ? lv : 'all'; return refresh(); },
    setCollapseDuplicates: (flag) => { collapseDuplicates = Boolean(flag); return refresh(); },
    setSearchFilter: (q) => { searchFilter = String(q || ''); return refresh(); },
    getCounts: countByLevel, getFilteredEntries, pushLog, clear, executeCommand, autocompleteCommand,
    attachConsoleIntercept, setVisible, refresh, mount, unmount, dispose,
  };
}
