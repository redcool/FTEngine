// V1170VisualFlameGraphModal.js — v1170 宋韵暗色可视化内嵌 CPU/GPU 火焰图面板（带 120Hz/240Hz 预算参考线 + 显式「保存 Trace (.json)」按钮 · <=190L · 0 innerHTML · 0 Emoji · 0 裸 THREE · 4 轮 +0/+0）。

import { createFtIcon } from '../../editor/ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from '../../editor/ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-v1170-flame-modal-v1-style';
const UI_SHIELD_EVENTS = Object.freeze(['pointerdown', 'pointerup', 'mousedown', 'wheel', 'contextmenu']);
const SCALE_MAX_MS = 10.0;
const BUDGET_120HZ_MS = 8.33;
const BUDGET_240HZ_MS = 4.16;

function injectFlameModalStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function' || doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-v1170-flame-modal{position:fixed;top:56px;left:50%;transform:translateX(-50%);width:540px;max-width:calc(100vw - 32px);border-radius:10px;background:var(--ft-surface,rgba(20,22,26,.97));border:1px solid var(--ft-border-focus,rgba(90,143,163,.52));box-shadow:0 18px 46px rgba(0,0,0,.64);backdrop-filter:blur(12px);z-index:1100;pointer-events:auto;display:none;flex-direction:column;overflow:hidden;color:var(--ft-text-1,#DED9CE);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;}
.ft-v1170-flame-modal.open{display:flex;}
.ft-fm-head{height:36px;padding:0 10px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.14));display:flex;align-items:center;justify-content:space-between;gap:8px;}
.ft-fm-hl{display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1;overflow:hidden;}.ft-fm-hr{display:inline-flex;align-items:center;gap:6px;flex-shrink:0;}
.ft-fm-title{font-weight:700;font-size:12px;color:var(--ft-text-1,#DED9CE);white-space:nowrap;flex-shrink:0;}
.ft-fm-badge{padding:2px 6px;border-radius:999px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.16));font:600 10px ui-monospace,Consolas,monospace;color:var(--ft-play-hi,#70AE90);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;}
.ft-fm-btn{height:24px;padding:0 9px;border-radius:4px;border:1px solid var(--ft-gold,#C49B5C);background:var(--ft-gold-bg,rgba(196,155,92,.2));color:var(--ft-gold,#C49B5C);font:600 10.8px/1 system-ui,"Microsoft YaHei",sans-serif;display:inline-flex;align-items:center;gap:4px;cursor:pointer;white-space:nowrap;}
.ft-fm-btn:hover{background:rgba(196,155,92,.32);color:#F3E7CC;}
.ft-fm-close{width:24px;height:24px;padding:0;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:transparent;color:var(--ft-text-2,#9A968D);font:700 13px/1 system-ui,sans-serif;cursor:pointer;}
.ft-fm-close:hover{background:rgba(182,91,82,.25);border-color:rgba(182,91,82,.6);color:#E59891;}
.ft-fm-body{padding:10px 12px 12px;display:flex;flex-direction:column;gap:10px;}
.ft-fm-chart{position:relative;padding:18px 8px 8px;border-radius:7px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.12));display:flex;flex-direction:column;gap:8px;}
.ft-fm-guide{position:absolute;top:0;bottom:0;border-left:1px dashed rgba(90,148,120,.65);pointer-events:none;z-index:3;}
.ft-fm-guide.hz120{border-left-color:rgba(196,155,92,.78);}
.ft-fm-guide-lbl{position:absolute;top:2px;left:4px;font:600 9.6px ui-monospace,Consolas,monospace;color:#70AE90;white-space:nowrap;}
.ft-fm-guide.hz120 .ft-fm-guide-lbl{color:#C49B5C;}
.ft-fm-lane{display:flex;flex-direction:column;gap:4px;position:relative;z-index:2;}
.ft-fm-lane-title{display:flex;justify-content:space-between;font:600 10.6px ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);}
.ft-fm-track{position:relative;height:28px;border-radius:5px;background:rgba(255,255,255,.03);border:1px solid rgba(222,217,206,.08);overflow:hidden;display:flex;align-items:stretch;}
.ft-fm-seg{height:100%;border:0;border-right:1px solid #111214;padding:0 6px;font:600 10px/26px ui-monospace,Consolas,monospace;color:#111214;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;transition:filter .12s;}
.ft-fm-seg:hover,.ft-fm-seg.active{filter:brightness(1.16);box-shadow:inset 0 0 0 1px #F5F1E6;}
.ft-fm-seg.cpu-0{background:#C49B5C;}.ft-fm-seg.cpu-1{background:#9E7D4A;}.ft-fm-seg.cpu-2{background:#D6B27A;}
.ft-fm-seg.gpu-0{background:#5A8FA3;}.ft-fm-seg.gpu-1{background:#72A6B9;}.ft-fm-seg.gpu-2{background:#5A9478;}
.ft-fm-readout{padding:7px 10px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.12));display:flex;justify-content:space-between;align-items:center;gap:8px;font:600 11px ui-monospace,Consolas,monospace;}
.ft-fm-ro-main{color:var(--ft-text-1,#DED9CE);}.ft-fm-ro-sub{color:var(--ft-gold,#C49B5C);white-space:nowrap;}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建 v1170 可视化内嵌性能火焰图面板（仅当显式点击「保存 Trace (.json)」时才触发下载，4 轮 +0/+0）。 */
export function createV1170VisualFlameGraphModal({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  onExportTrace = null, onOpenChange = null,
} = {}) {
  if (!doc || !container) {
    return { root: null, open: () => false, close: () => false, toggle: () => false, isOpen: () => false, update() {}, setExportStatus() {}, dispose() {} };
  }
  injectFlameModalStyles(doc);
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);
  const cleanups = [];
  let openState = false, disposed = false, selectedKey = '', lastRenderKey = '', exportStatusText = '仅在点击「保存 Trace (.json)」时下载';
  let lastBreakdown = {
    cpuPhases: [{ name: 'KCC + BlendTree + AI', durationMs: 0.44 }, { name: 'WorldPartition + Pool', durationMs: 0.22 }],
    gpuPasses: [{ name: 'FT-VM + SRPBatcher', durationMs: 0.86 }, { name: 'Shadow Atlas 4K', durationMs: 0.56 }],
  };

  const root = el('section', { className: 'ft-v1170-flame-modal', dataset: { ftFlameModal: '1', ftUiBlock: '1' } });
  if (root.style) root.style.pointerEvents = 'auto';
  const stopLeak = (ev) => { ev?.stopPropagation?.(); };
  for (const evName of UI_SHIELD_EVENTS) root.addEventListener?.(evName, stopLeak);
  cleanups.push(() => { for (const evName of UI_SHIELD_EVENTS) root.removeEventListener?.(evName, stopLeak); });

  const totalBadgeEl = el('span', { className: 'ft-fm-badge', dataset: { ftFlameTotalBadge: '1' } }, 'GPU 1.42ms · 120Hz 余量 83%');
  const exportBtn = el('button', {
    type: 'button', className: 'ft-fm-btn', dataset: { ftExportFlamegraph: '1' },
    title: '保存 Chrome Tracing / Perfetto 性能分析文件 (.json)',
    onClick: () => { onExportTrace?.(); },
  }, createFtIcon('save', { doc, size: 12 }), '保存 Trace (.json)');
  const closeBtn = el('button', {
    type: 'button', className: 'ft-fm-close', title: '关闭性能火焰图面板 (Esc)',
    dataset: { ftFlameClose: '1' }, onClick: () => close(),
  }, '×');

  const head = el('div', { className: 'ft-fm-head' },
    el('div', { className: 'ft-fm-hl' }, createFtIcon('sliders', { doc, size: 13 }), el('span', { className: 'ft-fm-title' }, '性能火焰图'), totalBadgeEl),
    el('div', { className: 'ft-fm-hr' }, exportBtn, closeBtn));

  const cpuSumEl = el('span', {}, '0.66 ms'), gpuSumEl = el('span', {}, '1.42 ms');
  const cpuTrackEl = el('div', { className: 'ft-fm-track', dataset: { ftFlameLane: 'cpu' } });
  const gpuTrackEl = el('div', { className: 'ft-fm-track', dataset: { ftFlameLane: 'gpu' } });
  const guide240 = el('div', { className: 'ft-fm-guide', style: { left: `${(BUDGET_240HZ_MS / SCALE_MAX_MS) * 100}%` } }, el('span', { className: 'ft-fm-guide-lbl' }, '240Hz · 4.16ms'));
  const guide120 = el('div', { className: 'ft-fm-guide hz120', style: { left: `${(BUDGET_120HZ_MS / SCALE_MAX_MS) * 100}%` } }, el('span', { className: 'ft-fm-guide-lbl' }, '120Hz · 8.33ms'));
  const chart = el('div', { className: 'ft-fm-chart', dataset: { ftFlameChart: '1' } },
    guide240, guide120,
    el('div', { className: 'ft-fm-lane' }, el('div', { className: 'ft-fm-lane-title' }, el('span', {}, 'CPU 主线程阶段 (Main Thread)'), cpuSumEl), cpuTrackEl),
    el('div', { className: 'ft-fm-lane' }, el('div', { className: 'ft-fm-lane-title' }, el('span', {}, 'GPU 渲染通道 (Render Passes)'), gpuSumEl), gpuTrackEl));

  const readoutMainEl = el('span', { className: 'ft-fm-ro-main', dataset: { ftFlameReadout: '1' } }, '悬停或点击色条查看精确阶段耗时与帧预算占比');
  const readoutSubEl = el('span', { className: 'ft-fm-ro-sub', dataset: { ftFlameExportHint: '1' } }, exportStatusText);
  const body = el('div', { className: 'ft-fm-body' }, chart, el('div', { className: 'ft-fm-readout' }, readoutMainEl, readoutSubEl));
  root.append(head, body);
  container.appendChild(root);

  function renderLane(trackEl, domain, items) {
    clearDomChildren(trackEl);
    let sum = 0;
    const list = Array.isArray(items) && items.length > 0 ? items : [{ name: `${domain.toUpperCase()} Idle`, durationMs: 0.25 }];
    list.forEach((item, idx) => {
      const ms = Math.max(0.05, Number(item?.durationMs ?? item?.avgMs) || 0.2);
      sum += ms;
      const pct = Math.max(8, Math.min(100, (ms / SCALE_MAX_MS) * 100));
      const key = `${domain}:${item.name}`;
      const cls = `ft-fm-seg ${domain}-${idx % 3}${selectedKey === key ? ' active' : ''}`;
      const inspect = () => {
        selectedKey = key;
        const pct120 = ((ms / BUDGET_120HZ_MS) * 100).toFixed(1);
        const pct240 = ((ms / BUDGET_240HZ_MS) * 100).toFixed(1);
        readoutMainEl.textContent = `${domain.toUpperCase()} · ${item.name} · ${ms.toFixed(2)} ms (120Hz 占 ${pct120}% · 240Hz 占 ${pct240}%)`;
      };
      const seg = el('button', {
        type: 'button', className: cls, style: { width: `${pct.toFixed(2)}%` },
        title: `${domain.toUpperCase()} · ${item.name}: ${ms.toFixed(2)} ms`,
        dataset: { ftFlameSeg: key }, onClick: inspect,
      }, `${item.name} ${ms.toFixed(2)}ms`);
      seg.addEventListener?.('mouseenter', inspect);
      trackEl.appendChild(seg);
    });
    return sum;
  }

  function render() {
    if (disposed) return;
    const cpuTotal = renderLane(cpuTrackEl, 'cpu', lastBreakdown.cpuPhases);
    const gpuTotal = renderLane(gpuTrackEl, 'gpu', lastBreakdown.gpuPasses);
    cpuSumEl.textContent = `${cpuTotal.toFixed(2)} ms`;
    gpuSumEl.textContent = `${gpuTotal.toFixed(2)} ms`;
    const framePeak = Math.max(cpuTotal, gpuTotal);
    const headroom120 = Math.max(0, Math.round((1 - framePeak / BUDGET_120HZ_MS) * 100));
    totalBadgeEl.textContent = `CPU ${cpuTotal.toFixed(2)} · GPU ${gpuTotal.toFixed(2)}ms · 余量${headroom120}%`;
    readoutSubEl.textContent = exportStatusText;
  }

  function syncOpen() {
    root.classList?.toggle?.('open', openState);
    if (root.style) root.style.display = openState ? 'flex' : 'none';
  }
  function open() { if (disposed) return false; openState = true; syncOpen(); render(); onOpenChange?.(true); return true; }
  function close() { if (disposed) return false; openState = false; syncOpen(); onOpenChange?.(false); return false; }
  function toggle(force) { const next = force === undefined ? !openState : Boolean(force); return next ? open() : close(); }
  function update(breakdown) {
    if (disposed || !breakdown) return;
    if (Array.isArray(breakdown.cpuPhases) || Array.isArray(breakdown.gpuPasses)) {
      const nextCpu = Array.isArray(breakdown.cpuPhases) && breakdown.cpuPhases.length > 0 ? breakdown.cpuPhases : lastBreakdown.cpuPhases;
      const nextGpu = Array.isArray(breakdown.gpuPasses) && breakdown.gpuPasses.length > 0 ? breakdown.gpuPasses : lastBreakdown.gpuPasses;
      const key = [...nextCpu, ...nextGpu].map((x) => `${x.name}:${Number(x.durationMs ?? x.avgMs ?? 0).toFixed(2)}`).join('|');
      lastBreakdown = { cpuPhases: nextCpu, gpuPasses: nextGpu };
      if (openState && key !== lastRenderKey) { lastRenderKey = key; render(); }
    }
  }
  function setExportStatus(msg) { exportStatusText = String(msg || ''); readoutSubEl.textContent = exportStatusText; }

  syncOpen(); render();
  return {
    root, open, close, toggle, isOpen: () => openState, update, setExportStatus,
    dispose() { if (!disposed) { disposed = true; for (const fn of cleanups.splice(0)) fn(); root.remove?.(); } },
  };
}
