// FtPassProfilerOverlay.js — FTEditor SFC 14 阶段全帧管线微剖面（接入 FtPanelFrame 32px [▾][↺][×] + 100% FtUiTokens 零亮紫旧蓝 · F9 · <=360L）。
// 零 Three.js 强依赖、0 动态 HTML 拼接、0 Emoji、--release 0 B 物理剥离（兼容 Node 无头单测）。

import { DEFAULT_ENGINE_CONFIG_BASE_PATH } from '../foundation/config-system/index.js';
import { createEditorSaveBridge } from './EditorSaveBridge.js';
import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';

const STYLE_ID = 'ft-pass-profiler-overlay-style-v2';

function formatStageBadge(stageName, queueRange, transparentMode) {
  const base = (Array.isArray(queueRange) && queueRange[0] >= 4000) ? 'BoxRender' : (stageName || 'Opaques');
  if (transparentMode === 'wboit') return `${base}·WBOIT`;
  if (transparentMode === 'sorted_alpha') return `${base}·SortedAlpha`;
  return base;
}

function formatQueueBadge(queueRange) {
  return (Array.isArray(queueRange) && queueRange.length >= 2) ? `Queue [${queueRange[0]}..${queueRange[1]}]` : '';
}

function ensureStyles(doc) {
  if (!doc) return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
.ft-sfc-wrap{position:fixed;top:158px;right:12px;z-index:var(--z-dock-panel,400);font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;color:var(--ft-text-1,#DED9CE);font-size:11px;pointer-events:auto;}
.ft-sfc-toggle{cursor:pointer;padding:5px 10px;border-radius:7px;background:var(--ft-surface,rgba(23,25,28,.95));border:1px solid var(--ft-border-focus,rgba(90,143,163,.55));color:var(--ft-accent-hi,#72A6B9);font-weight:600;box-shadow:0 6px 18px rgba(0,0,0,.4);}
.ft-sfc-toggle:hover{background:var(--ft-accent-bg,rgba(90,143,163,.22));color:var(--ft-text-1,#DED9CE);}
.ft-pframe.ft-sfc-panel{position:relative;width:416px;max-height:calc(100vh - 206px);}
.ft-sfc-summary{padding:5px 10px;font-family:ui-monospace,Consolas,monospace;font-size:10.3px;color:var(--ft-text-2,#9A968D);background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));flex-shrink:0;}
.ft-sfc-list{overflow-y:auto;overflow-x:hidden;padding:7px 9px;display:flex;flex-direction:column;gap:5px;flex:1;}
.ft-sfc-row{padding:6px 7px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));}
.ft-sfc-row.interrupted{border-color:rgba(196,155,92,.75);background:var(--ft-gold-bg,rgba(196,155,92,.16));}
.ft-sfc-row.skipped{opacity:.54;}
.ft-sfc-top{display:flex;align-items:center;justify-content:space-between;gap:6px;}
.ft-sfc-name{font-weight:600;color:var(--ft-text-1,#DED9CE);font-size:10.8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:225px;}
.ft-sfc-ms{font-family:ui-monospace,Consolas,monospace;font-size:10.2px;color:var(--ft-play-hi,#70AE90);white-space:nowrap;}
.ft-sfc-meta{display:flex;align-items:center;gap:5px;margin-top:3px;flex-wrap:wrap;}
.ft-sfc-stage{font-family:ui-monospace,Consolas,monospace;font-size:9.3px;padding:1px 5px;border-radius:4px;background:var(--ft-accent-bg,rgba(90,143,163,.2));border:1px solid var(--ft-border-focus,rgba(90,143,163,.45));color:var(--ft-accent-hi,#72A6B9);}
.ft-sfc-stage.wboit{background:var(--ft-gold-bg,rgba(196,155,92,.18));border-color:rgba(196,155,92,.48);color:var(--ft-gold,#C49B5C);}
.ft-sfc-queue{font-family:ui-monospace,Consolas,monospace;font-size:9.3px;padding:1px 5px;border-radius:4px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.14));color:var(--ft-text-2,#9A968D);}
.ft-sfc-bar-bg{height:5px;border-radius:99px;background:var(--ft-bg-0,#111214);margin:4px 0;overflow:hidden;}
.ft-sfc-bar{height:100%;border-radius:99px;background:linear-gradient(90deg,var(--ft-accent,#5A8FA3),var(--ft-accent-hi,#72A6B9));transition:width .12s;}
.ft-sfc-bar.gpu{background:linear-gradient(90deg,var(--ft-play,#5A9478),var(--ft-accent-hi,#72A6B9));}
.ft-sfc-bar.break{background:linear-gradient(90deg,var(--ft-gold,#C49B5C),var(--ft-danger,#B65B52));}
.ft-sfc-actions{display:flex;align-items:center;gap:4px;}
.ft-sfc-btn{cursor:pointer;padding:2px 6px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font-size:10px;}
.ft-sfc-btn.on{background:var(--ft-play-bg,rgba(90,148,120,.22));border-color:rgba(90,148,120,.55);color:var(--ft-play-hi,#70AE90);}
.ft-sfc-btn.brk{background:var(--ft-gold-bg,rgba(196,155,92,.24));border-color:var(--ft-gold,#C49B5C);color:var(--ft-gold,#C49B5C);}
.ft-sfc-btn.save{background:var(--ft-accent-bg,rgba(90,143,163,.24));border-color:var(--ft-border-focus,rgba(90,143,163,.62));color:var(--ft-text-1,#DED9CE);font-weight:600;padding:4px 9px;}
.ft-sfc-tag{font-family:ui-monospace,Consolas,monospace;font-size:9.3px;padding:1px 4px;border-radius:4px;background:var(--ft-bg-0,#111214);color:var(--ft-text-2,#9A968D);margin-left:auto;}
.ft-sfc-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 10px;border-top:1px solid var(--ft-border,rgba(222,217,206,.14));background:var(--ft-bg-2,#1D2024);flex-shrink:0;}
.ft-sfc-msg{font-family:ui-monospace,Consolas,monospace;font-size:10px;color:var(--ft-play-hi,#70AE90);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建 SFC 渲染管线微剖面瀑布条与交互调度浮层（统一 FtPanelFrame 32px [▾][↺][×] + 宋韵敦煌令牌，F9 显隐）。 */
export function createFtPassProfilerOverlay({
  pipelineControl,
  saveBridge = null,
  savePath = `${DEFAULT_ENGINE_CONFIG_BASE_PATH}/render-pipeline.json`,
  container = typeof document !== 'undefined' ? document.body : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  windowManager = null,
  panelId = 'ft_sfc_profiler',
  initiallyOpen = false,
  showFloatingToggle = true,
  enableHotkeyF9 = true,
  refreshIntervalMs = 250,
} = {}) {
  if (!pipelineControl || typeof pipelineControl.listFeatures !== 'function') {
    throw new TypeError('FtPassProfilerOverlay: missing valid pipelineControl');
  }

  let activePipeline = pipelineControl;
  const bridge = saveBridge || createEditorSaveBridge();
  let isOpen = Boolean(initiallyOpen), disposed = false, timerId = null;
  let lastStatus = '就绪：支持 14 阶段检查、重排/断点与一键保存管线配方';
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let wrap = null, btnToggle = null, frame = null, panel = null, summaryEl = null, listEl = null, msgEl = null;
  let unsubPipeline = null;

  function setStatus(text) { lastStatus = String(text || ''); if (msgEl) msgEl.textContent = lastStatus; }
  function bindPipeline(nextPipeline) {
    unsubPipeline?.();
    activePipeline = nextPipeline;
    unsubPipeline = activePipeline.onChange(() => { if (isOpen && !disposed) renderDom(); });
    if (isOpen && !disposed) renderDom();
  }

  function getSnapshot() {
    const features = activePipeline.listFeatures();
    const timingMap = new Map(activePipeline.getPassTimings().map((t) => [t.id, t]));
    let totalCpuMs = 0, totalGpuMs = 0, executedCount = 0;
    const rows = features.map((f, index) => {
      const t = timingMap.get(f.id) || { status: f.enabled ? 'pending' : 'skipped', reason: f.enabled ? '' : 'disabled', cpuMs: 0, gpuMs: 0 };
      totalCpuMs += t.cpuMs || 0; totalGpuMs += t.gpuMs || 0;
      if (t.status === 'executed' || t.status === 'interrupted') executedCount += 1;
      const queueRange = f.params?.queueRange || t.queueRange || null;
      const transparentMode = f.params?.transparentMode || t.transparentMode || null;
      const stageName = f.stageName || t.stageName || 'Opaques';
      return {
        index, id: f.id, type: f.type, label: f.label, stage: f.stage ?? t.stage ?? 400, stageName,
        stageBadge: formatStageBadge(stageName, queueRange, transparentMode),
        queueRange, queueBadge: formatQueueBadge(queueRange), transparentMode,
        enabled: f.enabled, interrupt: f.interrupt, frameInterval: f.frameInterval,
        status: t.status, reason: t.reason || '', cpuMs: t.cpuMs || 0, gpuMs: t.gpuMs || 0,
      };
    });
    return { totalPassCount: rows.length, executedCount, interruptedAtId: activePipeline.lastInterruptedId, totalCpuMs: Number(totalCpuMs.toFixed(3)), totalGpuMs: Number(totalGpuMs.toFixed(3)), rows };
  }

  async function savePipelineRecipe() {
    const recipe = activePipeline.exportPipelineRecipe();
    const res = await bridge.saveJson(savePath, recipe);
    setStatus(res?.ok ? `已保存 ${savePath}` : `已触发离线下载 (${res?.reason || 'local'})`);
    return { ok: Boolean(res?.ok), path: savePath, recipe, saveResult: res };
  }

  function renderDom() {
    if (!panel || !listEl || !summaryEl || !isOpen || disposed) return;
    const snap = getSnapshot();
    const maxMs = Math.max(0.25, ...snap.rows.map((r) => (r.gpuMs > 0 ? r.gpuMs : r.cpuMs)));
    const gpuTxt = snap.totalGpuMs > 0.001 ? ` · GPU ${snap.totalGpuMs.toFixed(2)}ms` : '';
    const brkTxt = snap.interruptedAtId ? ` · 断点:${snap.interruptedAtId}` : '';
    summaryEl.textContent = `执行 ${snap.executedCount}/${snap.totalPassCount} Pass · CPU ${snap.totalCpuMs.toFixed(2)}ms${gpuTxt}${brkTxt}`;
    listEl.textContent = '';

    for (const r of snap.rows) {
      const rowEl = doc.createElement('div');
      rowEl.className = `ft-sfc-row${r.status === 'interrupted' ? ' interrupted' : (r.status === 'skipped' ? ' skipped' : '')}`;
      const top = doc.createElement('div'); top.className = 'ft-sfc-top';
      const nameEl = doc.createElement('span'); nameEl.className = 'ft-sfc-name'; nameEl.textContent = `${r.index + 1}. ${r.label}`; nameEl.title = `${r.id} (${r.type}) · ${r.stageBadge}`;
      const msEl = doc.createElement('span'); msEl.className = 'ft-sfc-ms';
      msEl.textContent = r.status === 'skipped' ? 'SKIP' : (r.gpuMs > 0.001 ? `GPU ${r.gpuMs.toFixed(2)}ms · CPU ${r.cpuMs.toFixed(2)}ms` : `CPU ${r.cpuMs.toFixed(2)}ms`);
      top.append(nameEl, msEl);

      const meta = doc.createElement('div'); meta.className = 'ft-sfc-meta';
      const stageBadgeEl = doc.createElement('span'); stageBadgeEl.className = `ft-sfc-stage${r.transparentMode === 'wboit' ? ' wboit' : ''}`; stageBadgeEl.textContent = r.stageBadge;
      meta.appendChild(stageBadgeEl);
      if (r.queueBadge) { const q = doc.createElement('span'); q.className = 'ft-sfc-queue'; q.textContent = r.queueBadge; meta.appendChild(q); }

      const barBg = doc.createElement('div'); barBg.className = 'ft-sfc-bar-bg';
      const bar = doc.createElement('div'); bar.className = `ft-sfc-bar${r.interrupt ? ' break' : (r.gpuMs > 0.001 ? ' gpu' : '')}`;
      const val = r.gpuMs > 0.001 ? r.gpuMs : r.cpuMs;
      bar.style.width = `${(r.status === 'skipped' ? 0 : Math.max(4, Math.min(100, (val / maxMs) * 100))).toFixed(1)}%`;
      barBg.appendChild(bar);

      const actionsBar = doc.createElement('div'); actionsBar.className = 'ft-sfc-actions';
      const mkBtn = (cls, txt, fn, disabled = false) => { const b = doc.createElement('button'); b.className = cls; b.textContent = txt; b.disabled = disabled; b.addEventListener('click', fn); return b; };
      const passIdBadge = doc.createElement('span'); passIdBadge.className = 'ft-sfc-tag'; passIdBadge.textContent = r.id;
      actionsBar.append(
        mkBtn(`ft-sfc-btn${r.enabled ? ' on' : ''}`, r.enabled ? '开' : '关', () => togglePassEnabled(r.id)),
        mkBtn(`ft-sfc-btn${r.interrupt ? ' brk' : ''}`, r.interrupt ? '断点中' : '断点', () => togglePassInterrupt(r.id)),
        mkBtn('ft-sfc-btn', '↑', () => movePass(r.id, r.index - 1), r.index <= 0),
        mkBtn('ft-sfc-btn', '↓', () => movePass(r.id, r.index + 1), r.index >= snap.rows.length - 1),
        passIdBadge,
      );
      rowEl.append(top, meta, barBg, actionsBar);
      listEl.appendChild(rowEl);
    }
  }

  function syncVisibility() {
    if (isOpen && windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false);
    if (btnToggle) btnToggle.style.display = (!isOpen && showFloatingToggle) ? 'inline-block' : 'none';
    if (panel) panel.style.display = isOpen ? 'flex' : 'none';
    if (wrap && windowManager && !showFloatingToggle) {
      wrap.style.display = isOpen ? 'block' : 'none';
      if (isOpen) windowManager.bringToFront?.(panelId);
    }
    if (isOpen) renderDom();
  }

  function togglePassEnabled(id) { const f = activePipeline.getFeature(id); if (!f) return false; const ok = activePipeline.setFeatureEnabled(id, !f.enabled); if (isOpen) renderDom(); return ok; }
  function togglePassInterrupt(id) { const f = activePipeline.getFeature(id); if (!f) return false; const ok = activePipeline.setFeatureInterrupt(id, !f.interrupt); if (isOpen) renderDom(); return ok; }
  function movePass(id, targetIndex) { const ok = activePipeline.moveFeature(id, targetIndex); if (isOpen) renderDom(); return ok; }

  bindPipeline(pipelineControl);
  function onKeyDown(e) { if (enableHotkeyF9 && e?.key === 'F9') { e.preventDefault?.(); toggle(); } }

  if (doc && container) {
    ensureStyles(doc);
    wrap = doc.createElement('div');
    wrap.className = 'ft-sfc-wrap';
    if (wrap.dataset) wrap.dataset.ftPanelFrame = '1';
    btnToggle = doc.createElement('button'); btnToggle.className = 'ft-sfc-toggle'; btnToggle.textContent = 'SFC 全帧剖面 (F9)';
    btnToggle.addEventListener('click', () => open());
    wrap.appendChild(btnToggle);

    frame = createFtPanelFrame({
      container: wrap, doc, windowObj, panelId, title: 'SFC 14 阶段管线剖析', icon: 'layout', shortcut: 'F9',
      className: 'ft-sfc-panel', windowManager: null, draggable: false, resizable: false, onClose: () => close(),
    });
    panel = frame.root;
    panel.style.position = 'relative';
    summaryEl = doc.createElement('div'); summaryEl.className = 'ft-sfc-summary';
    listEl = doc.createElement('div'); listEl.className = 'ft-sfc-list';
    const foot = doc.createElement('div'); foot.className = 'ft-sfc-foot';
    msgEl = doc.createElement('span'); msgEl.className = 'ft-sfc-msg'; msgEl.textContent = lastStatus;
    const saveBtn = doc.createElement('button'); saveBtn.className = 'ft-sfc-btn save'; saveBtn.textContent = '保存管线 JSON';
    saveBtn.addEventListener('click', () => { savePipelineRecipe(); });
    foot.append(msgEl, saveBtn);
    frame.body.append(summaryEl, listEl, foot);
    container.appendChild(wrap);

    if (windowManager && typeof windowManager.registerPanel === 'function') {
      wrap.style.width = '416px'; panel.style.width = '100%'; panel.style.height = '100%';
      windowManager.registerPanel(panelId, wrap, {
        dragHandleEl: frame.header, bodyEl: frame.body, injectHeaderControls: false, minWidth: 320, minHeight: 200,
      });
      frame.collapseBtn?.addEventListener('click', () => windowManager.togglePanelCollapsed?.(panelId));
      frame.resetBtn?.addEventListener('click', () => windowManager.resetPanelLayout?.(panelId));
    }
    syncVisibility();
    if (refreshIntervalMs > 0 && typeof setInterval === 'function') {
      timerId = setInterval(() => { if (isOpen && !disposed) renderDom(); }, Math.max(80, refreshIntervalMs | 0));
    }
  }

  if (windowObj && typeof windowObj.addEventListener === 'function') windowObj.addEventListener('keydown', onKeyDown);
  const open = () => { isOpen = true; syncVisibility(); };
  const close = () => { isOpen = false; syncVisibility(); };
  const toggle = () => { isOpen = !isOpen; syncVisibility(); };

  return {
    open, close, toggle, refresh: renderDom, setPipelineControl: bindPipeline,
    togglePassEnabled, togglePassInterrupt, movePass, savePipelineRecipe, getSnapshot,
    get lastStatus() { return lastStatus; },
    get isOpen() { return isOpen; },
    dispose() {
      if (disposed) return;
      disposed = true; unsubPipeline?.();
      windowManager?.unregisterPanel?.(panelId);
      if (timerId !== null && typeof clearInterval === 'function') clearInterval(timerId);
      timerId = null;
      if (windowObj && typeof windowObj.removeEventListener === 'function') windowObj.removeEventListener('keydown', onKeyDown);
      frame?.dispose?.(); wrap?.remove?.();
      wrap = null; frame = null; panel = null; btnToggle = null;
    },
  };
}
