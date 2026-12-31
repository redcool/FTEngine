// FtShaderHotReloadPanel.js — 统一 FtPanelFrame 毫秒级在线 Shader 热编译调试面板（0 旧深蓝 · 0 Emoji · <=240L）。
// 支持即时改 WGSL/GLSL、Ctrl+Enter 毫秒热替换生效（报错保活旧管线并标行号）、关键词跳转、一键还原与复制临时 Diff。

import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { clearDomChildren } from './ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-shader-hotreload-panel-v2-style';

function ensureStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = [
    '.ft-pframe.ft-shr-win{top:52px;right:18px;width:540px;height:520px;z-index:13500;display:none;}',
    '.ft-shr-body{display:flex;flex-direction:column;gap:6px;padding:8px 10px;flex:1;min-height:0;}',
    '.ft-shr-bar{display:flex;gap:6px;align-items:center;flex-wrap:wrap;}',
    '.ft-shr-sel,.ft-shr-inp{padding:4px 6px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.18));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-size:11px;outline:none;}',
    '.ft-shr-btn{padding:4px 8px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.18));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font-size:11px;font-weight:600;cursor:pointer;}',
    '.ft-shr-btn.apply{background:var(--ft-play-bg,rgba(90,148,120,.24));border-color:rgba(90,148,120,.6);color:var(--ft-play-hi,#70AE90);}',
    '.ft-shr-code{flex:1;min-height:180px;width:100%;resize:none;padding:8px;border-radius:6px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-family:ui-monospace,Consolas,monospace;font-size:11.5px;line-height:1.45;tab-size:2;outline:none;box-sizing:border-box;}',
    '.ft-shr-diag{display:none;margin:0;padding:6px 8px;max-height:92px;overflow:auto;border-radius:6px;background:rgba(182,91,82,.2);border:1px solid rgba(182,91,82,.55);color:var(--ft-danger,#B65B52);font-size:10.5px;white-space:pre-wrap;}',
  ].join('\n');
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建可拖动/缩放/折叠的 Shader 即时热编译浮动面板（统一 FtPanelFrame 32px [▾][↺][×]）。 */
export function createFtShaderHotReloadPanel({
  registry,
  windowManager = null,
  container = typeof document !== 'undefined' ? document.body : null,
  initiallyOpen = false,
} = {}) {
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let frame = null, root = null, selEl = null, searchEl = null, editorEl = null, statusEl = null, diagEl = null;
  let open = Boolean(initiallyOpen), activeId = '';

  function syncShaderSelect() {
    if (!selEl || !registry || !doc || typeof doc.createElement !== 'function') return;
    const list = registry.listShaders();
    const prev = activeId || selEl.value;
    clearDomChildren(selEl);
    for (const s of list) {
      const opt = doc.createElement('option');
      opt.value = s.id;
      opt.textContent = `${s.dirty ? '* ' : ''}${s.label} [${s.language.toUpperCase()}]`;
      selEl.appendChild(opt);
    }
    if (list.length > 0) {
      const chosen = list.find((s) => s.id === prev) || list[0];
      activeId = chosen.id; selEl.value = activeId;
      if (editorEl && doc.activeElement !== editorEl) editorEl.value = chosen.currentSource;
      renderDiagnostics(chosen.lastOk, chosen.lastCompileMs, chosen.lastDiagnostics, chosen.revision);
    }
  }

  function renderDiagnostics(ok, compileMs, diagnostics = [], revision = 0) {
    if (statusEl) {
      statusEl.textContent = ok
        ? `热替换成功 (${compileMs}ms · Rev #${revision})`
        : `编译失败 (${compileMs}ms · 已保活旧管线)`;
      statusEl.style.color = ok ? 'var(--ft-play-hi,#70AE90)' : 'var(--ft-danger,#B65B52)';
    }
    if (!diagEl) return;
    if (!diagnostics.length) { diagEl.style.display = 'none'; diagEl.textContent = ''; return; }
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
    editorEl.scrollTop = Math.max(0, (editorEl.value.slice(0, idx).split('\n').length - 4) * 16);
  }

  function setOpen(flag) {
    open = Boolean(flag);
    if (root) root.style.display = open ? 'flex' : 'none';
    if (open) syncShaderSelect();
  }

  if (container && doc && typeof doc.createElement === 'function') {
    ensureStyles(doc);
    frame = createFtPanelFrame({
      container, doc, panelId: 'ft_shader_hotreload', title: 'Shader 热编译调试', icon: 'code',
      className: 'ft-shr-win', windowManager, minWidth: 380, minHeight: 280, maxWidth: 960,
      onClose: () => setOpen(false),
    });
    root = frame.root;
    root.setAttribute?.('data-ft-shader-hotreload-panel', '1');

    const bodyEl = doc.createElement('div'); bodyEl.className = 'ft-shr-body';
    const bar = doc.createElement('div'); bar.className = 'ft-shr-bar';
    selEl = doc.createElement('select'); selEl.className = 'ft-shr-sel'; selEl.style.flex = '1'; selEl.style.minWidth = '180px';
    selEl.addEventListener('change', () => {
      activeId = selEl.value;
      const cur = registry?.getShader(activeId);
      if (editorEl && cur) editorEl.value = cur.currentSource;
      if (cur) renderDiagnostics(cur.lastOk, cur.lastCompileMs, cur.lastDiagnostics, cur.revision);
    });

    searchEl = doc.createElement('input'); searchEl.type = 'text'; searchEl.className = 'ft-shr-inp';
    searchEl.placeholder = '定位关键词 (如 fog/gtao)…'; searchEl.style.width = '150px';
    searchEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') jumpToSearch(searchEl.value); });

    const mkBtn = (text, extraCls, onClick) => {
      const b = doc.createElement('button'); b.type = 'button';
      b.className = extraCls ? `ft-shr-btn ${extraCls}` : 'ft-shr-btn'; b.textContent = text;
      b.addEventListener('click', onClick); return b;
    };
    const btnApply = mkBtn('编译生效 (Ctrl+Enter)', 'apply', applyCompile);
    const btnRevert = mkBtn('↺ 还原', '', revertActive);
    const btnDiff = mkBtn('复制 Diff', '', () => {
      const diff = registry?.getDiff(activeId) || '(无临时改动)';
      if (navigator?.clipboard?.writeText) navigator.clipboard.writeText(diff).catch((err) => { console.debug?.('[ShaderHotReload] clipboard:', err?.message || err); });
      if (statusEl) { statusEl.textContent = diff === '(无临时改动)' ? '当前 Shader 未改动' : '已复制临时改动 Diff 到剪贴板'; statusEl.style.color = 'var(--ft-accent-hi,#72A6B9)'; }
    });
    bar.append(selEl, searchEl, btnApply, btnRevert, btnDiff);

    editorEl = doc.createElement('textarea'); editorEl.spellcheck = false; editorEl.className = 'ft-shr-code';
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
    statusEl.style.cssText = 'font-size:11px;font-family:ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);';
    statusEl.textContent = '就绪：修改代码后按 Ctrl+Enter 毫秒级热替换 GPU 管线';
    diagEl = doc.createElement('pre'); diagEl.className = 'ft-shr-diag';

    bodyEl.append(bar, editorEl, statusEl, diagEl);
    frame.body.appendChild(bodyEl);
    setOpen(open);
  }

  const unsub = registry?.onChange?.(() => { if (open) syncShaderSelect(); }) || (() => {});

  return {
    open: () => setOpen(true), close: () => setOpen(false), toggle: () => setOpen(!open), setOpen,
    get isOpen() { return open; }, applyCompile, revertActive, syncShaderSelect,
    dispose() {
      unsub();
      if (frame) frame.dispose();
      else windowManager?.unregisterPanel?.('ft_shader_hotreload');
      frame = null; root = null;
    },
  };
}
