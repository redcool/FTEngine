// FtPassProfilerOverlay.js — FTEditor 通用 SFC 14 阶段全帧管线微剖面、Queue 徽章、真 GPU 耗时、单步断点与配方保存浮层（F9，<=360L）。
// 零 Three.js 强依赖、零 DOM HTML 字符串拼接、Release `--release 0 B` 物理剥离（兼容 Node 无头单测）：
//   - 实时读取 FtRenderPipelineControl.getPassTimings()，清晰显示 14 阶段标签、Queue [min..max] 徽章与硬件 GPU/CPU 耗时；
//   - 支持行内一键热开关（enabled）、单步断点中断（interrupt）、上下重排（moveFeature）与一键保存管线 JSON。

import { DEFAULT_ENGINE_CONFIG_BASE_PATH } from '../foundation/config-system/index.js';
import { createEditorSaveBridge } from './EditorSaveBridge.js';
import { injectFtUiTokens } from './ui-core/FtUiTokens.js';

const STYLE_ID = 'ft-pass-profiler-overlay-style';

function formatStageBadge(stageName, queueRange, transparentMode) {
  const base = (Array.isArray(queueRange) && queueRange[0] >= 4000) ? 'BoxRender' : (stageName || 'Opaques');
  if (transparentMode === 'wboit') return `${base}·WBOIT`;
  if (transparentMode === 'sorted_alpha') return `${base}·SortedAlpha`;
  return base;
}

function formatQueueBadge(queueRange) {
  if (!Array.isArray(queueRange) || queueRange.length < 2) return '';
  return `Queue [${queueRange[0]}..${queueRange[1]}]`;
}

function ensureStyles(doc) {
  if (!doc) return;
  injectFtUiTokens(doc);
  if (doc.getElementById(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
.ft-sfc-wrap{position:fixed;top:158px;right:12px;z-index:var(--z-dock-panel,400);font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;color:var(--ft-text-1,#e2e8f0);font-size:11px;pointer-events:auto;}
.ft-sfc-toggle{cursor:pointer;padding:5px 10px;border-radius:8px;background:rgba(15,23,42,0.92);border:1px solid rgba(167,139,250,0.52);color:#c4b5fd;font-weight:600;box-shadow:0 6px 18px rgba(0,0,0,0.4);}
.ft-sfc-toggle:hover{background:rgba(124,58,237,0.28);color:#fff;}
.ft-sfc-panel{width:420px;max-height:calc(100vh - 206px);display:flex;flex-direction:column;background:rgba(9,14,26,0.94);backdrop-filter:blur(12px);border:1px solid rgba(167,139,250,0.48);border-radius:11px;box-shadow:0 14px 36px rgba(0,0,0,0.62);overflow:hidden;}
.ft-sfc-head{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid rgba(148,163,184,0.2);background:rgba(15,23,42,0.88);}
.ft-sfc-head b{color:#c4b5fd;font-size:12px;}
.ft-sfc-summary{padding:5px 10px;font-family:ui-monospace,Consolas,monospace;font-size:10.3px;color:#94a3b8;background:rgba(15,23,42,0.65);border-bottom:1px solid rgba(148,163,184,0.14);}
.ft-sfc-list{overflow-y:auto;padding:7px 9px;display:flex;flex-direction:column;gap:5px;flex:1;}
.ft-sfc-row{padding:5px 7px;border-radius:7px;background:rgba(15,23,42,0.78);border:1px solid rgba(148,163,184,0.16);}
.ft-sfc-row.interrupted{border-color:rgba(245,158,11,0.78);background:rgba(120,53,15,0.24);}
.ft-sfc-row.skipped{opacity:0.58;}
.ft-sfc-top{display:flex;align-items:center;justify-content:space-between;gap:6px;}
.ft-sfc-name{font-weight:600;color:#e2e8f0;font-size:10.8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:225px;}
.ft-sfc-ms{font-family:ui-monospace,Consolas,monospace;font-size:10.2px;color:#34d399;white-space:nowrap;}
.ft-sfc-meta{display:flex;align-items:center;gap:5px;margin-top:3px;flex-wrap:wrap;}
.ft-sfc-stage{font-family:ui-monospace,Consolas,monospace;font-size:9.3px;padding:1px 5px;border-radius:4px;background:rgba(56,189,248,0.18);border:1px solid rgba(56,189,248,0.36);color:#7dd3fc;}
.ft-sfc-stage.wboit{background:rgba(167,139,250,0.22);border-color:rgba(167,139,250,0.45);color:#ddd6fe;}
.ft-sfc-queue{font-family:ui-monospace,Consolas,monospace;font-size:9.3px;padding:1px 5px;border-radius:4px;background:rgba(245,158,11,0.16);border:1px solid rgba(245,158,11,0.35);color:#fcd34d;}
.ft-sfc-bar-bg{height:5px;border-radius:3px;background:rgba(30,41,59,0.9);margin:4px 0;overflow:hidden;}
.ft-sfc-bar{height:100%;border-radius:3px;background:linear-gradient(90deg,#38bdf8,#a78bfa);transition:width 0.12s;}
.ft-sfc-bar.gpu{background:linear-gradient(90deg,#10b981,#38bdf8);}
.ft-sfc-bar.break{background:linear-gradient(90deg,#f59e0b,#ef4444);}
.ft-sfc-actions{display:flex;align-items:center;gap:4px;}
.ft-sfc-btn{cursor:pointer;padding:2px 6px;border-radius:5px;border:1px solid rgba(148,163,184,0.3);background:rgba(30,41,59,0.9);color:#cbd5e1;font-size:10px;}
.ft-sfc-btn.on{background:#047857;border-color:#34d399;color:#fff;}
.ft-sfc-btn.brk{background:#b45309;border-color:#fbbf24;color:#fff;}
.ft-sfc-btn.save{background:#4f46e5;border-color:#818cf8;color:#fff;font-weight:600;padding:4px 9px;}
.ft-sfc-tag{font-family:ui-monospace,Consolas,monospace;font-size:9.3px;padding:1px 4px;border-radius:4px;background:rgba(51,65,85,0.8);color:#94a3b8;margin-left:auto;}
.ft-sfc-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 10px;border-top:1px solid rgba(148,163,184,0.2);background:rgba(15,23,42,0.9);}
.ft-sfc-msg{font-family:ui-monospace,Consolas,monospace;font-size:10px;color:#a7f3d0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;}
`;
  doc.head.appendChild(st);
}

/** 创建 SFC 渲染管线微剖面瀑布条与交互调度浮层（F9 显隐，支持 14 阶段标签、Queue 徽章、真 GPU 耗时、重排与保存 JSON）。 */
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
  let isOpen = Boolean(initiallyOpen);
  let disposed = false;
  let timerId = null;
  let lastStatus = '就绪：支持 14 阶段检查、重排/断点与一键保存管线配方';
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let wrap = null, btnToggle = null, panel = null, summaryEl = null, listEl = null, msgEl = null;
  let unsubPipeline = null;

  function setStatus(text) {
    lastStatus = String(text || '');
    if (msgEl) msgEl.textContent = lastStatus;
  }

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
      totalCpuMs += t.cpuMs || 0;
      totalGpuMs += t.gpuMs || 0;
      if (t.status === 'executed' || t.status === 'interrupted') executedCount += 1;
      const queueRange = f.params?.queueRange || t.queueRange || null;
      const transparentMode = f.params?.transparentMode || t.transparentMode || null;
      const stageName = f.stageName || t.stageName || 'Opaques';
      return {
        index, id: f.id, type: f.type, label: f.label,
        stage: f.stage ?? t.stage ?? 400, stageName,
        stageBadge: formatStageBadge(stageName, queueRange, transparentMode),
        queueRange, queueBadge: formatQueueBadge(queueRange), transparentMode,
        enabled: f.enabled, interrupt: f.interrupt, frameInterval: f.frameInterval,
        status: t.status, reason: t.reason || '', cpuMs: t.cpuMs || 0, gpuMs: t.gpuMs || 0,
      };
    });
    return {
      totalPassCount: rows.length, executedCount,
      interruptedAtId: activePipeline.lastInterruptedId,
      totalCpuMs: Number(totalCpuMs.toFixed(3)),
      totalGpuMs: Number(totalGpuMs.toFixed(3)),
      rows,
    };
  }

  async function savePipelineRecipe() {
    const recipe = activePipeline.exportPipelineRecipe();
    const res = await bridge.saveJson(savePath, recipe);
    setStatus(res?.ok ? `✅ 已保存 ${savePath}` : `⚠️ 已触发离线下载 (${res?.reason || 'local'})`);
    return { ok: Boolean(res?.ok), path: savePath, recipe, saveResult: res };
  }

  function renderDom() {
    if (!panel || !listEl || !summaryEl || !isOpen || disposed) return;
    const snap = getSnapshot();
    const maxMs = Math.max(0.25, ...snap.rows.map((r) => (r.gpuMs > 0 ? r.gpuMs : r.cpuMs)));
    const gpuTxt = snap.totalGpuMs > 0.001 ? ` · GPU ${snap.totalGpuMs.toFixed(2)}ms` : '';
    const brkTxt = snap.interruptedAtId ? ` · ⏸断点:${snap.interruptedAtId}` : '';
    summaryEl.textContent = `执行 ${snap.executedCount}/${snap.totalPassCount} Pass · CPU ${snap.totalCpuMs.toFixed(2)}ms${gpuTxt}${brkTxt}`;

    listEl.textContent = '';
    for (const r of snap.rows) {
      const rowEl = doc.createElement('div');
      rowEl.className = `ft-sfc-row${r.status === 'interrupted' ? ' interrupted' : (r.status === 'skipped' ? ' skipped' : '')}`;

      const top = doc.createElement('div');
      top.className = 'ft-sfc-top';
      const nameEl = doc.createElement('span');
      nameEl.className = 'ft-sfc-name';
      nameEl.textContent = `${r.index + 1}. ${r.label}`;
      nameEl.title = `${r.id} (${r.type}) · ${r.stageBadge}`;
      const msEl = doc.createElement('span');
      msEl.className = 'ft-sfc-ms';
      msEl.textContent = r.status === 'skipped'
        ? 'SKIP'
        : (r.gpuMs > 0.001 ? `GPU ${r.gpuMs.toFixed(2)}ms · CPU ${r.cpuMs.toFixed(2)}ms` : `CPU ${r.cpuMs.toFixed(2)}ms`);
      top.append(nameEl, msEl);

      const meta = doc.createElement('div');
      meta.className = 'ft-sfc-meta';
      const stageBadgeEl = doc.createElement('span');
      stageBadgeEl.className = `ft-sfc-stage${r.transparentMode === 'wboit' ? ' wboit' : ''}`;
      stageBadgeEl.textContent = r.stageBadge;
      meta.appendChild(stageBadgeEl);
      if (r.queueBadge) {
        const queueBadgeEl = doc.createElement('span');
        queueBadgeEl.className = 'ft-sfc-queue';
        queueBadgeEl.textContent = r.queueBadge;
        meta.appendChild(queueBadgeEl);
      }

      const barBg = doc.createElement('div');
      barBg.className = 'ft-sfc-bar-bg';
      const bar = doc.createElement('div');
      bar.className = `ft-sfc-bar${r.interrupt ? ' break' : (r.gpuMs > 0.001 ? ' gpu' : '')}`;
      const val = r.gpuMs > 0.001 ? r.gpuMs : r.cpuMs;
      bar.style.width = `${(r.status === 'skipped' ? 0 : Math.max(4, Math.min(100, (val / maxMs) * 100))).toFixed(1)}%`;
      barBg.appendChild(bar);

      const actionsBar = doc.createElement('div');
      actionsBar.className = 'ft-sfc-actions';
      const mkBtn = (cls, txt, fn, disabled = false) => {
        const b = doc.createElement('button');
        b.className = cls;
        b.textContent = txt;
        b.disabled = disabled;
        b.addEventListener('click', fn);
        return b;
      };
      const passIdBadge = doc.createElement('span');
      passIdBadge.className = 'ft-sfc-tag';
      passIdBadge.textContent = r.id;

      actionsBar.append(
        mkBtn(`ft-sfc-btn${r.enabled ? ' on' : ''}`, r.enabled ? '开' : '关', () => togglePassEnabled(r.id)),
        mkBtn(`ft-sfc-btn${r.interrupt ? ' brk' : ''}`, r.interrupt ? '断点●' : '断点', () => togglePassInterrupt(r.id)),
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

  function togglePassEnabled(id) {
    const f = activePipeline.getFeature(id);
    if (!f) return false;
    const ok = activePipeline.setFeatureEnabled(id, !f.enabled);
    if (isOpen) renderDom();
    return ok;
  }

  function togglePassInterrupt(id) {
    const f = activePipeline.getFeature(id);
    if (!f) return false;
    const ok = activePipeline.setFeatureInterrupt(id, !f.interrupt);
    if (isOpen) renderDom();
    return ok;
  }

  function movePass(id, targetIndex) {
    const ok = activePipeline.moveFeature(id, targetIndex);
    if (isOpen) renderDom();
    return ok;
  }

  bindPipeline(pipelineControl);

  function onKeyDown(e) {
    if (enableHotkeyF9 && e?.key === 'F9') { e.preventDefault?.(); toggle(); }
  }

  if (doc && container) {
    ensureStyles(doc);
    wrap = doc.createElement('div');
    wrap.className = 'ft-sfc-wrap';
    btnToggle = doc.createElement('button');
    btnToggle.className = 'ft-sfc-toggle';
    btnToggle.textContent = '📊 SFC 全帧剖面 (F9)';
    btnToggle.addEventListener('click', () => open());

    panel = doc.createElement('div');
    panel.className = 'ft-sfc-panel';
    const head = doc.createElement('div');
    head.className = 'ft-sfc-head';
    const title = doc.createElement('b');
    title.textContent = '📊 SFC 14 阶段管线瀑布 · Queue & 断点 (F9)';
    const closeBtn = doc.createElement('button');
    closeBtn.className = 'ft-sfc-btn';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => close());
    head.append(title, closeBtn);

    summaryEl = doc.createElement('div');
    summaryEl.className = 'ft-sfc-summary';
    listEl = doc.createElement('div');
    listEl.className = 'ft-sfc-list';

    const foot = doc.createElement('div');
    foot.className = 'ft-sfc-foot';
    msgEl = doc.createElement('span');
    msgEl.className = 'ft-sfc-msg';
    msgEl.textContent = lastStatus;
    const saveBtn = doc.createElement('button');
    saveBtn.className = 'ft-sfc-btn save';
    saveBtn.textContent = '💾 保存管线 JSON';
    saveBtn.addEventListener('click', () => { savePipelineRecipe(); });
    foot.append(msgEl, saveBtn);

    const contentWrap = doc.createElement('div');
    contentWrap.style.cssText = 'display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;';
    contentWrap.append(summaryEl, listEl, foot);
    panel.append(head, contentWrap);
    wrap.append(btnToggle, panel);
    container.appendChild(wrap);
    if (windowManager && typeof windowManager.registerPanel === 'function') {
      wrap.style.width = '420px';
      panel.style.width = '100%';
      panel.style.height = '100%';
      windowManager.registerPanel(panelId, wrap, {
        dragHandleEl: head, bodyEl: contentWrap, injectHeaderControls: true, minWidth: 320, minHeight: 200,
      });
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
      disposed = true;
      unsubPipeline?.();
      windowManager?.unregisterPanel?.(panelId);
      if (timerId !== null && typeof clearInterval === 'function') clearInterval(timerId);
      timerId = null;
      if (windowObj && typeof windowObj.removeEventListener === 'function') windowObj.removeEventListener('keydown', onKeyDown);
      wrap?.remove?.();
      wrap = null; panel = null; btnToggle = null;
    },
  };
}
