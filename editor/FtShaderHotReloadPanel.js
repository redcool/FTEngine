// FtShaderHotReloadPanel.js — Unity 风格毫秒级在线 Shader 热修改调试浮动面板（独立零件 · <=240L）。
// 支持即时改 WGSL/GLSL、Ctrl+Enter 毫秒热替换生效（报错保活旧管线并标行号）、关键词跳转、一键还原与复制临时 Diff！

import { clearDomChildren } from './ui-core/FtSafeDom.js';

/** 创建可拖动/缩放/折叠的 Shader 即时热编译浮动面板。 */
export function createFtShaderHotReloadPanel({
  registry,
  windowManager = null,
  container = typeof document !== 'undefined' ? document.body : null,
  initiallyOpen = false,
} = {}) {
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let root = null, bodyEl = null, selEl = null, searchEl = null, editorEl = null, statusEl = null, diagEl = null;
  let open = Boolean(initiallyOpen);
  let activeId = '';

  function syncShaderSelect() {
    if (!selEl || !registry || !doc || typeof doc.createElement !== 'function') return;
    const list = registry.listShaders();
    const prev = activeId || selEl.value;
    clearDomChildren(selEl);
    for (const s of list) {
      const opt = doc.createElement('option');
      opt.value = s.id;
      opt.textContent = `${s.dirty ? '● ' : ''}${s.label} [${s.language.toUpperCase()}]`;
      selEl.appendChild(opt);
    }
    if (list.length > 0) {
      const chosen = list.find((s) => s.id === prev) || list[0];
      activeId = chosen.id;
      selEl.value = activeId;
      if (editorEl && doc.activeElement !== editorEl) editorEl.value = chosen.currentSource;
      renderDiagnostics(chosen.lastOk, chosen.lastCompileMs, chosen.lastDiagnostics, chosen.revision);
    }
  }

  function renderDiagnostics(ok, compileMs, diagnostics = [], revision = 0) {
    if (statusEl) {
      statusEl.textContent = ok
        ? `✅ 热替换成功 (${compileMs}ms · Rev #${revision})`
        : `❌ 编译失败 (${compileMs}ms · 已保活旧管线)`;
      statusEl.style.color = ok ? '#34d399' : '#fca5a5';
    }
    if (!diagEl) return;
    if (!diagnostics.length) {
      diagEl.style.display = 'none';
      diagEl.textContent = '';
      return;
    }
    diagEl.style.display = 'block';
    diagEl.textContent = diagnostics.map((d) => `[${d.type}] L${d.lineNum}:${d.linePos} ${d.message}`).join('\n');
  }

  async function applyCompile() {
    if (!registry || !activeId || !editorEl) return null;
    const res = await registry.recompileShader(activeId, editorEl.value);
    renderDiagnostics(res.ok, res.compileMs, res.diagnostics, res.revision);
    syncShaderSelect();
    return res;
  }

  async function revertActive() {
    if (!registry || !activeId) return null;
    const res = await registry.revertShader(activeId);
    const cur = registry.getShader(activeId);
    if (editorEl && cur) editorEl.value = cur.currentSource;
    renderDiagnostics(res.ok, res.compileMs, res.diagnostics, res.revision);
    syncShaderSelect();
    return res;
  }

  function jumpToSearch(query) {
    if (!editorEl || !query) return;
    const idx = editorEl.value.toLowerCase().indexOf(String(query).toLowerCase());
    if (idx < 0) return;
    editorEl.focus();
    editorEl.setSelectionRange(idx, idx + query.length);
    const linesBefore = editorEl.value.slice(0, idx).split('\n').length;
    editorEl.scrollTop = Math.max(0, (linesBefore - 4) * 16);
  }

  function setOpen(flag) {
    open = Boolean(flag);
    if (root) root.style.display = open ? 'flex' : 'none';
    if (open) syncShaderSelect();
  }

  if (container && doc && typeof doc.createElement === 'function') {
    root = doc.createElement('div');
    root.setAttribute('data-ft-shader-hotreload-panel', '1');
    root.style.cssText = [
      'position:fixed;top:52px;right:18px;width:540px;height:520px;z-index:13500;',
      'display:none;flex-direction:column;border-radius:10px;overflow:hidden;',
      'background:rgba(9,13,24,0.95);border:1px solid rgba(251,191,36,0.5);',
      'box-shadow:0 16px 40px rgba(2,6,23,0.72);backdrop-filter:blur(10px);',
      'font-family:system-ui,-apple-system,sans-serif;color:#e2e8f0;font-size:12px;',
    ].join('');

    const header = doc.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;background:rgba(15,23,42,0.92);border-bottom:1px solid rgba(148,163,184,0.22);cursor:move;user-select:none;';
    const title = doc.createElement('strong');
    title.style.cssText = 'color:#fbbf24;font-size:12px;';
    title.textContent = '⚡ Shader 即时热编译调试 (Unity 级热更)';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.style.cssText = 'padding:1px 7px;border-radius:4px;border:1px solid rgba(148,163,184,0.35);background:rgba(30,41,59,0.85);color:#e2e8f0;cursor:pointer;';
    closeBtn.addEventListener('click', () => setOpen(false));
    header.append(title, closeBtn);

    bodyEl = doc.createElement('div');
    bodyEl.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:8px 10px;flex:1;min-height:0;';

    const bar = doc.createElement('div');
    bar.style.cssText = 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;';
    selEl = doc.createElement('select');
    selEl.style.cssText = 'flex:1;min-width:190px;padding:4px 6px;border-radius:6px;border:1px solid rgba(148,163,184,0.35);background:#0f172a;color:#f8fafc;font-size:11px;';
    selEl.addEventListener('change', () => {
      activeId = selEl.value;
      const cur = registry?.getShader(activeId);
      if (editorEl && cur) editorEl.value = cur.currentSource;
      if (cur) renderDiagnostics(cur.lastOk, cur.lastCompileMs, cur.lastDiagnostics, cur.revision);
    });

    searchEl = doc.createElement('input');
    searchEl.type = 'text';
    searchEl.placeholder = '定位关键词 (如 fog/gtao)…';
    searchEl.style.cssText = 'width:150px;padding:4px 6px;border-radius:6px;border:1px solid rgba(148,163,184,0.35);background:#0f172a;color:#f8fafc;font-size:11px;';
    searchEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') jumpToSearch(searchEl.value); });

    const mkBtn = (text, bg, onClick) => {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.style.cssText = `padding:4px 8px;border-radius:6px;border:1px solid rgba(148,163,184,0.38);background:${bg};color:#f8fafc;font-size:11px;font-weight:600;cursor:pointer;`;
      b.addEventListener('click', onClick);
      return b;
    };
    const btnApply = mkBtn('⚡ 编译生效 (Ctrl+Enter)', 'rgba(5,150,105,0.85)', applyCompile);
    const btnRevert = mkBtn('↺ 还原', 'rgba(30,41,59,0.9)', revertActive);
    const btnDiff = mkBtn('📋 复制Diff', 'rgba(30,41,59,0.9)', () => {
      const diff = registry?.getDiff(activeId) || '(无临时改动)';
      if (navigator?.clipboard?.writeText) navigator.clipboard.writeText(diff).catch((err) => { console.debug?.('[ShaderHotReload] clipboard:', err?.message || err); });
      if (statusEl) { statusEl.textContent = diff === '(无临时改动)' ? '当前 Shader 未改动' : '📋 已复制临时改动 Diff 到剪贴板'; statusEl.style.color = '#7dd3fc'; }
    });
    bar.append(selEl, searchEl, btnApply, btnRevert, btnDiff);

    editorEl = doc.createElement('textarea');
    editorEl.spellcheck = false;
    editorEl.style.cssText = 'flex:1;min-height:180px;width:100%;resize:none;padding:8px;border-radius:6px;border:1px solid rgba(148,163,184,0.28);background:#020617;color:#e2e8f0;font-family:ui-monospace,Consolas,monospace;font-size:11.5px;line-height:1.45;tab-size:2;outline:none;';
    editorEl.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); applyCompile(); }
      else if (e.key === 'Tab') {
        e.preventDefault();
        const s = editorEl.selectionStart, end = editorEl.selectionEnd;
        editorEl.value = `${editorEl.value.slice(0, s)}  ${editorEl.value.slice(end)}`;
        editorEl.selectionStart = editorEl.selectionEnd = s + 2;
      }
    });

    statusEl = doc.createElement('div');
    statusEl.style.cssText = 'font-size:11px;font-family:ui-monospace,Consolas,monospace;color:#94a3b8;';
    statusEl.textContent = '就绪：修改代码后按 Ctrl+Enter 毫秒级热替换 GPU 管线';

    diagEl = doc.createElement('pre');
    diagEl.style.cssText = 'display:none;margin:0;padding:6px 8px;max-height:92px;overflow:auto;border-radius:6px;background:rgba(127,29,29,0.45);border:1px solid rgba(248,113,113,0.5);color:#fecaca;font-size:10.5px;white-space:pre-wrap;';

    bodyEl.append(bar, editorEl, statusEl, diagEl);
    root.append(header, bodyEl);
    container.appendChild(root);

    windowManager?.registerPanel?.('ft_shader_hotreload', root, {
      dragHandleEl: header,
      bodyEl,
      injectHeaderControls: true,
      minWidth: 380,
      minHeight: 280,
      maxWidth: 960,
    });
    setOpen(open);
  }

  const unsub = registry?.onChange?.(() => { if (open) syncShaderSelect(); }) || (() => {});

  return {
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!open),
    setOpen,
    get isOpen() { return open; },
    applyCompile,
    revertActive,
    syncShaderSelect,
    dispose() {
      unsub();
      windowManager?.unregisterPanel?.('ft_shader_hotreload');
      root?.remove?.();
      root = null;
    },
  };
}
