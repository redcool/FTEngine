// EditorConsolePanel.js — FTEditor 2.0 Unity/UE 风格底部可折叠 Console & Log 过滤与指令台（FTEngine v0.6.8.0 · <= 320L）。
// 严格位于 FTEngine/editor/ 内，正式发包 0 B 物理剥离；支持 Info/Warn/Error 计数过滤、Collapse 合并重复日志、UE 指令历史(↑/↓)与 Tab 补全、4 轮挂卸 +0/+0。

const LEVEL_STYLES = Object.freeze({
  info: { color: '#93c5fd', badge: 'INFO' },
  warn: { color: '#fbbf24', badge: 'WARN' },
  error: { color: '#f87171', badge: 'ERR' },
  cmd: { color: '#34d399', badge: 'CMD' },
});

function formatTimeStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 创建 Unity/UE 风格底部 Console & Log 过滤与指令面板（接入 EditorPanelWindowManager 拖拽/缩放/折叠）。
 */
export function createEditorConsolePanel({
  documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
  consoleRouter = null,
  onExecCommand = null,
  onClose = null,
  initialVisible = false,
  maxEntries = 300,
} = {}) {
  const cap = Math.max(20, Math.trunc(Number(maxEntries) || 300));
  const entries = [];
  const cmdHistory = [];
  let historyCursor = -1;
  let activeLevelFilter = 'all';
  let collapseDuplicates = true;
  let searchFilter = '';
  let visible = Boolean(initialVisible);
  let mounted = false;
  let disposed = false;

  let rootEl = null, headerEl = null, bodyEl = null, listEl = null, cmdInputEl = null, searchInputEl = null;
  let btnAll = null, btnInfo = null, btnWarn = null, btnErr = null, btnCollapse = null;
  let interceptRestore = null;

  function countByLevel() {
    let info = 0, warn = 0, error = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const lv = entries[i].level;
      if (lv === 'warn') warn += 1;
      else if (lv === 'error') error += 1;
      else info += 1;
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
    const grouped = [];
    const byKey = new Map();
    for (let i = 0; i < matched.length; i += 1) {
      const e = matched[i];
      const key = `${e.level}|${e.message}`;
      if (byKey.has(key)) {
        const rec = byKey.get(key);
        rec.count += 1;
        rec.time = e.time;
      } else {
        const rec = { ...e, count: 1 };
        byKey.set(key, rec);
        grouped.push(rec);
      }
    }
    return grouped;
  }

  function styleChip(btn, active, color) {
    if (!btn) return;
    Object.assign(btn.style, {
      padding: '2px 6px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontFamily: 'inherit',
      border: `1px solid ${active ? color : 'rgba(148,163,184,0.28)'}`,
      background: active ? 'rgba(30,58,95,0.92)' : 'rgba(15,23,42,0.85)',
      color: active ? color : '#94a3b8', fontWeight: active ? '700' : '500',
    });
  }

  function refresh() {
    const counts = countByLevel();
    if (btnAll) { btnAll.textContent = `All(${counts.total})`; styleChip(btnAll, activeLevelFilter === 'all', '#38bdf8'); }
    if (btnInfo) { btnInfo.textContent = `Info(${counts.info})`; styleChip(btnInfo, activeLevelFilter === 'info', '#93c5fd'); }
    if (btnWarn) { btnWarn.textContent = `Warn(${counts.warn})`; styleChip(btnWarn, activeLevelFilter === 'warn', '#fbbf24'); }
    if (btnErr) { btnErr.textContent = `Err(${counts.error})`; styleChip(btnErr, activeLevelFilter === 'error', '#f87171'); }
    if (btnCollapse) styleChip(btnCollapse, collapseDuplicates, '#34d399');

    const rows = getFilteredEntries();
    if (!listEl || !documentObj) return rows;
    listEl.textContent = '';
    if (rows.length === 0) {
      const empty = documentObj.createElement('div');
      empty.textContent = '（暂无日志，可在下方输入 UE 控制台指令如 stat rhi / r.ShMode 16，按 Tab 补全）';
      Object.assign(empty.style, { color: '#64748b', padding: '8px 6px', fontSize: '10.4px' });
      listEl.appendChild(empty);
      return rows;
    }
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      const meta = LEVEL_STYLES[r.level] || LEVEL_STYLES.info;
      const line = documentObj.createElement('div');
      line.setAttribute('data-ft-console-row', r.level);
      Object.assign(line.style, {
        display: 'flex', alignItems: 'baseline', gap: '6px', padding: '2px 6px',
        borderBottom: '1px solid rgba(148,163,184,0.1)', fontSize: '10.4px', lineHeight: '1.4',
      });
      const ts = documentObj.createElement('span'); ts.textContent = r.time; ts.style.color = '#64748b'; ts.style.flexShrink = '0';
      const tag = documentObj.createElement('span'); tag.textContent = meta.badge;
      Object.assign(tag.style, { color: meta.color, fontWeight: '700', fontSize: '9.4px', minWidth: '30px', flexShrink: '0' });
      const msg = documentObj.createElement('span'); msg.textContent = r.source ? `[${r.source}] ${r.message}` : r.message;
      Object.assign(msg.style, { color: r.level === 'error' ? '#fecaca' : (r.level === 'warn' ? '#fde68a' : '#e2e8f0'), flex: '1', wordBreak: 'break-word' });
      line.appendChild(ts); line.appendChild(tag); line.appendChild(msg);
      if (r.count > 1) {
        const cnt = documentObj.createElement('span'); cnt.textContent = `×${r.count}`;
        cnt.setAttribute('data-ft-console-collapse-count', String(r.count));
        Object.assign(cnt.style, { padding: '0 5px', borderRadius: '999px', background: 'rgba(56,189,248,0.2)', color: '#7dd3fc', fontSize: '9.5px', flexShrink: '0' });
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
    const list = consoleRouter.listCommands() || [];
    const hit = list.find((item) => String(item?.name || item || '').toLowerCase().startsWith(p));
    return hit ? String(hit.name || hit) : null;
  }

  function attachConsoleIntercept(consoleObj = globalThis.console) {
    if (interceptRestore || !consoleObj || disposed) return () => {};
    const origLog = consoleObj.log, origWarn = consoleObj.warn, origErr = consoleObj.error;
    const fmt = (args) => args.map((a) => (typeof a === 'string' ? a : (a instanceof Error ? a.message : String(a)))).join(' ');
    consoleObj.log = (...args) => { pushLog('info', fmt(args)); return origLog.apply(consoleObj, args); };
    consoleObj.warn = (...args) => { pushLog('warn', fmt(args)); return origWarn.apply(consoleObj, args); };
    consoleObj.error = (...args) => { pushLog('error', fmt(args)); return origErr.apply(consoleObj, args); };
    interceptRestore = () => {
      consoleObj.log = origLog; consoleObj.warn = origWarn; consoleObj.error = origErr;
      interceptRestore = null;
    };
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

    rootEl = documentObj.createElement('aside');
    rootEl.setAttribute('data-ft-editor-console', '1');
    Object.assign(rootEl.style, {
      position: 'fixed', left: '10px', bottom: '10px', zIndex: '9988',
      width: '620px', height: '210px', display: visible ? 'flex' : 'none', flexDirection: 'column',
      borderRadius: '8px', background: 'rgba(11, 17, 29, 0.95)', border: '1px solid rgba(56, 189, 248, 0.45)',
      color: '#e2e8f0', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
      boxShadow: '0 10px 28px rgba(0,0,0,0.55)', overflow: 'hidden',
    });

    headerEl = documentObj.createElement('div');
    headerEl.title = '按住标题栏拖拽移动 · 双击折叠/展开（点击置顶）';
    Object.assign(headerEl.style, {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px',
      padding: '5px 8px', background: 'rgba(15, 23, 42, 0.96)', borderBottom: '1px solid rgba(148,163,184,0.22)',
      fontSize: '11px', fontWeight: '700', color: '#38bdf8',
    });
    const titleSp = documentObj.createElement('span'); titleSp.textContent = '>_ Console & Log';
    const closeBtn = documentObj.createElement('button'); closeBtn.type = 'button'; closeBtn.textContent = '✕'; closeBtn.title = '隐藏控制台面板';
    Object.assign(closeBtn.style, { border: '1px solid rgba(148,163,184,0.28)', background: 'rgba(30,41,59,0.85)', color: '#cbd5e1', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', padding: '1px 5px' });
    closeBtn.addEventListener('click', () => { setVisible(false); onClose?.(); });
    headerEl.appendChild(titleSp); headerEl.appendChild(closeBtn);
    rootEl.appendChild(headerEl);

    bodyEl = documentObj.createElement('div');
    Object.assign(bodyEl.style, { flex: '1', minHeight: '0', display: 'flex', flexDirection: 'column', overflow: 'hidden' });

    const bar = documentObj.createElement('div');
    Object.assign(bar.style, { display: 'flex', alignItems: 'center', gap: '4px', padding: '4px 7px', borderBottom: '1px solid rgba(148,163,184,0.16)', flexWrap: 'wrap' });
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
    styleChip(btnClear, false, '#cbd5e1');
    searchInputEl = documentObj.createElement('input');
    searchInputEl.type = 'search'; searchInputEl.placeholder = '过滤日志...';
    Object.assign(searchInputEl.style, { flex: '1', minWidth: '100px', padding: '2px 6px', borderRadius: '4px', border: '1px solid rgba(148,163,184,0.28)', background: 'rgba(15,23,42,0.9)', color: '#f8fafc', fontSize: '10.2px', fontFamily: 'inherit' });
    searchInputEl.addEventListener('input', () => { searchFilter = searchInputEl.value; refresh(); });
    bar.appendChild(searchInputEl);
    bodyEl.appendChild(bar);

    listEl = documentObj.createElement('div');
    Object.assign(listEl.style, { flex: '1', minHeight: '0', overflowY: 'auto', padding: '3px 4px' });
    bodyEl.appendChild(listEl);

    const cmdRow = documentObj.createElement('div');
    Object.assign(cmdRow.style, { display: 'flex', alignItems: 'center', gap: '5px', padding: '4px 18px 5px 7px', borderTop: '1px solid rgba(148,163,184,0.2)', background: 'rgba(15,23,42,0.92)' });
    const promptSp = documentObj.createElement('span'); promptSp.textContent = '>'; promptSp.style.color = '#34d399'; promptSp.style.fontWeight = '700';
    cmdInputEl = documentObj.createElement('input');
    cmdInputEl.type = 'text'; cmdInputEl.placeholder = '输入 UE 指令（如 stat rhi / r.ShMode 16），Enter 执行，↑/↓ 历史，Tab 补全';
    cmdInputEl.setAttribute('data-ft-console-cmd-input', '1');
    Object.assign(cmdInputEl.style, { flex: '1', padding: '3px 6px', borderRadius: '4px', border: '1px solid rgba(52,211,153,0.35)', background: 'rgba(2,6,23,0.9)', color: '#f8fafc', fontSize: '10.5px', fontFamily: 'inherit' });
    cmdInputEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault?.(); const line = cmdInputEl.value; cmdInputEl.value = ''; executeCommand(line); }
      else if (ev.key === 'ArrowUp' && cmdHistory.length > 0) { ev.preventDefault?.(); historyCursor = Math.max(0, historyCursor - 1); cmdInputEl.value = cmdHistory[historyCursor] || ''; }
      else if (ev.key === 'ArrowDown' && cmdHistory.length > 0) { ev.preventDefault?.(); historyCursor = Math.min(cmdHistory.length, historyCursor + 1); cmdInputEl.value = cmdHistory[historyCursor] || ''; }
      else if (ev.key === 'Tab') { const hit = autocompleteCommand(cmdInputEl.value); if (hit) { ev.preventDefault?.(); cmdInputEl.value = `${hit} `; } }
    });
    cmdRow.appendChild(promptSp); cmdRow.appendChild(cmdInputEl);
    bodyEl.appendChild(cmdRow);

    rootEl.appendChild(bodyEl);
    host.appendChild(rootEl);
    mounted = true;
    refresh();
    return true;
  }

  function unmount() {
    if (!mounted) return;
    if (rootEl?.parentNode) rootEl.parentNode.removeChild(rootEl);
    rootEl = null; headerEl = null; bodyEl = null; listEl = null; cmdInputEl = null; searchInputEl = null;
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
    get entryCount() { return entries.length; },
    get activeLevelFilter() { return activeLevelFilter; },
    get collapseDuplicates() { return collapseDuplicates; },
    setFilterLevel: (lv) => { activeLevelFilter = ['all', 'info', 'warn', 'error'].includes(lv) ? lv : 'all'; return refresh(); },
    setCollapseDuplicates: (flag) => { collapseDuplicates = Boolean(flag); return refresh(); },
    setSearchFilter: (q) => { searchFilter = String(q || ''); return refresh(); },
    getCounts: countByLevel, getFilteredEntries, pushLog, clear, executeCommand, autocompleteCommand,
    attachConsoleIntercept, setVisible, refresh, mount, unmount, dispose,
  };
}
