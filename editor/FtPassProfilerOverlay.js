// FtPassProfilerOverlay.js — FTEditor 通用 SFC 全帧管线微剖面瀑布条、真 GPU 耗时、单步断点与配方保存浮层（F9 热键，<=305L）。
// 零 Three.js 强依赖、支持任意页面或 FTEditor 工作台 1 行挂载（兼容 Node 无头单测）：
//   - 实时读取 FtRenderPipelineControl.getPassTimings()，并排显示真硬件 GPU ms 与 CPU 编码 ms；
//   - 支持行内一键热开关（enabled）、单步断点中断（interrupt -> 画面实时冻结在该 Pass 中间 RT）、上下重排（moveFeature）；
//   - 内置「💾 保存管线 JSON」直连 EditorSaveBridge，将调整后的 SFC 渲染管线一键落盘至项目 render-pipeline.json！

import { DEFAULT_ENGINE_CONFIG_BASE_PATH } from '../foundation/config-system/index.js';
import { createEditorSaveBridge } from './EditorSaveBridge.js';

const STYLE_ID = 'ft-pass-profiler-overlay-style';

function ensureStyles(doc) {
  if (!doc || doc.getElementById(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
.ft-sfc-wrap{position:fixed;top:90px;right:12px;z-index:31;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;color:#e2e8f0;font-size:11px;pointer-events:auto;}
.ft-sfc-toggle{cursor:pointer;padding:5px 10px;border-radius:8px;background:rgba(15,23,42,0.92);border:1px solid rgba(167,139,250,0.52);color:#c4b5fd;font-weight:600;box-shadow:0 6px 18px rgba(0,0,0,0.4);}
.ft-sfc-toggle:hover{background:rgba(124,58,237,0.28);color:#fff;}
.ft-sfc-panel{width:410px;max-height:calc(100vh - 116px);display:flex;flex-direction:column;background:rgba(9,14,26,0.94);backdrop-filter:blur(12px);border:1px solid rgba(167,139,250,0.48);border-radius:11px;box-shadow:0 14px 36px rgba(0,0,0,0.62);overflow:hidden;}
.ft-sfc-head{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid rgba(148,163,184,0.2);background:rgba(15,23,42,0.88);}
.ft-sfc-head b{color:#c4b5fd;font-size:12px;}
.ft-sfc-summary{padding:5px 10px;font-family:ui-monospace,Consolas,monospace;font-size:10.3px;color:#94a3b8;background:rgba(15,23,42,0.65);border-bottom:1px solid rgba(148,163,184,0.14);}
.ft-sfc-list{overflow-y:auto;padding:7px 9px;display:flex;flex-direction:column;gap:5px;flex:1;}
.ft-sfc-row{padding:5px 7px;border-radius:7px;background:rgba(15,23,42,0.78);border:1px solid rgba(148,163,184,0.16);}
.ft-sfc-row.interrupted{border-color:rgba(245,158,11,0.78);background:rgba(120,53,15,0.24);}
.ft-sfc-row.skipped{opacity:0.58;}
.ft-sfc-top{display:flex;align-items:center;justify-content:space-between;gap:6px;}
.ft-sfc-name{font-weight:600;color:#e2e8f0;font-size:10.8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:220px;}
.ft-sfc-ms{font-family:ui-monospace,Consolas,monospace;font-size:10.2px;color:#34d399;white-space:nowrap;}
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

/** 创建 SFC 渲染管线微剖面瀑布条与交互调度浮层（F9 显隐，支持真 GPU 耗时、动态重排、单步断点与保存 JSON）。 */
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
  let lastStatus = '就绪：支持重排/断点并一键保存管线配方';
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
    unsubPipeline = activePipeline.onChange(() => {
      if (isOpen && !disposed) renderDom();
    });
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
      return {
        index,
        id: f.id,
        type: f.type,
        label: f.label,
        enabled: f.enabled,
        interrupt: f.interrupt,
        frameInterval: f.frameInterval,
        status: t.status,
        reason: t.reason || '',
        cpuMs: t.cpuMs || 0,
        gpuMs: t.gpuMs || 0,
      };
    });
    return {
      totalPassCount: rows.length,
      executedCount,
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
    const hasGpu = snap.totalGpuMs > 0.001;
    const maxMs = Math.max(0.25, ...snap.rows.map((r) => (r.gpuMs > 0 ? r.gpuMs : r.cpuMs)));
    const gpuTxt = hasGpu ? ` · GPU ${snap.totalGpuMs.toFixed(2)}ms` : '';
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
      nameEl.title = `${r.id} (${r.type})`;
      const msEl = doc.createElement('span');
      msEl.className = 'ft-sfc-ms';
      if (r.status === 'skipped') {
        msEl.textContent = 'SKIP';
      } else if (r.gpuMs > 0.001) {
        msEl.textContent = `GPU ${r.gpuMs.toFixed(2)}ms · CPU ${r.cpuMs.toFixed(2)}ms`;
      } else {
        msEl.textContent = `CPU ${r.cpuMs.toFixed(2)}ms`;
      }
      top.append(nameEl, msEl);

      const barBg = doc.createElement('div');
      barBg.className = 'ft-sfc-bar-bg';
      const bar = doc.createElement('div');
      bar.className = `ft-sfc-bar${r.interrupt ? ' break' : (r.gpuMs > 0.001 ? ' gpu' : '')}`;
      const val = r.gpuMs > 0.001 ? r.gpuMs : r.cpuMs;
      const pct = r.status === 'skipped' ? 0 : Math.max(4, Math.min(100, (val / maxMs) * 100));
      bar.style.width = `${pct.toFixed(1)}%`;
      barBg.appendChild(bar);

      const actionsBar = doc.createElement('div');
      actionsBar.className = 'ft-sfc-actions';

      const enableButton = doc.createElement('button');
      enableButton.className = `ft-sfc-btn${r.enabled ? ' on' : ''}`;
      enableButton.textContent = r.enabled ? '开' : '关';
      enableButton.addEventListener('click', () => togglePassEnabled(r.id));

      const breakpointButton = doc.createElement('button');
      breakpointButton.className = `ft-sfc-btn${r.interrupt ? ' brk' : ''}`;
      breakpointButton.textContent = r.interrupt ? '断点●' : '断点';
      breakpointButton.addEventListener('click', () => togglePassInterrupt(r.id));

      const moveUpButton = doc.createElement('button');
      moveUpButton.className = 'ft-sfc-btn';
      moveUpButton.textContent = '↑';
      moveUpButton.disabled = r.index <= 0;
      moveUpButton.addEventListener('click', () => movePass(r.id, r.index - 1));

      const moveDownButton = doc.createElement('button');
      moveDownButton.className = 'ft-sfc-btn';
      moveDownButton.textContent = '↓';
      moveDownButton.disabled = r.index >= snap.rows.length - 1;
      moveDownButton.addEventListener('click', () => movePass(r.id, r.index + 1));

      const passIdBadge = doc.createElement('span');
      passIdBadge.className = 'ft-sfc-tag';
      passIdBadge.textContent = r.id;

      actionsBar.append(enableButton, breakpointButton, moveUpButton, moveDownButton, passIdBadge);
      rowEl.append(top, barBg, actionsBar);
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
    if (enableHotkeyF9 && e?.key === 'F9') {
      e.preventDefault?.();
      toggle();
    }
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
    title.textContent = '📊 SFC 全帧管线瀑布 · GPU 耗时 & 断点 (F9)';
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
      wrap.style.width = '410px';
      panel.style.width = '100%';
      panel.style.height = '100%';
      windowManager.registerPanel(panelId, wrap, {
        dragHandleEl: head,
        bodyEl: contentWrap,
        injectHeaderControls: true,
        minWidth: 320,
        minHeight: 200,
      });
    }
    syncVisibility();

    if (refreshIntervalMs > 0 && typeof setInterval === 'function') {
      timerId = setInterval(() => {
        if (isOpen && !disposed) renderDom();
      }, Math.max(80, refreshIntervalMs | 0));
    }
  }

  if (windowObj && typeof windowObj.addEventListener === 'function') {
    windowObj.addEventListener('keydown', onKeyDown);
  }

  function open() { isOpen = true; syncVisibility(); }
  function close() { isOpen = false; syncVisibility(); }
  function toggle() { isOpen = !isOpen; syncVisibility(); }

  return {
    open,
    close,
    toggle,
    refresh: renderDom,
    setPipelineControl: bindPipeline,
    togglePassEnabled,
    togglePassInterrupt,
    movePass,
    savePipelineRecipe,
    getSnapshot,
    get lastStatus() { return lastStatus; },
    get isOpen() { return isOpen; },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubPipeline?.();
      windowManager?.unregisterPanel?.(panelId);
      if (timerId !== null && typeof clearInterval === 'function') clearInterval(timerId);
      timerId = null;
      if (windowObj && typeof windowObj.removeEventListener === 'function') {
        windowObj.removeEventListener('keydown', onKeyDown);
      }
      wrap?.remove?.();
      wrap = null; panel = null; btnToggle = null;
    },
  };
}
