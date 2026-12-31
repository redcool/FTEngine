// V0920StatisticsPanel.js — Unity 风格浮动 Statistics 性能统计小窗与常驻固定高度 GPU 护温/使用率状态条（0 .innerHTML / <=240L · 决策 #163/#165）。
// 将 v0920 左侧栏整块性能与 Per-Pass GPU 耗时迁入可一键开关的浮动 Statistics 小窗，保留全部原 DOM ID 100% 兼容。

const STATS_STYLE_ID = 'ft-v0920-stats-panel-style';

function ensureStatsStyles(doc) {
  if (!doc || !doc.head || doc.getElementById?.(STATS_STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STATS_STYLE_ID;
  st.textContent = `
#ft-v0920-stats-panel{position:fixed;top:156px;right:12px;width:296px;max-width:calc(100vw - 24px);z-index:var(--z-dock-panel,400);border-radius:9px;background:var(--ft-surface,rgba(20,23,28,0.93));border:1px solid var(--ft-border,rgba(222,217,206,0.18));box-shadow:0 10px 28px rgba(0,0,0,0.48);color:var(--ft-text-1,#DED9CE);font:11.2px/1.4 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;pointer-events:auto;overflow:hidden;}
#ft-v0920-stats-panel.hidden{display:none;}
.ft-stats-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,0.12));cursor:move;user-select:none;}
.ft-stats-title{font-size:11.4px;font-weight:700;color:var(--ft-gold,#C49B5C);letter-spacing:0.3px;}
.ft-stats-close{border:1px solid var(--ft-border,rgba(222,217,206,0.18));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);border-radius:5px;padding:1px 7px;font-size:10.5px;cursor:pointer;}
.ft-stats-body{padding:8px 9px;}
.ft-stats-grid{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-bottom:6px;}
.ft-stats-cell{background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,0.1));border-radius:6px;padding:4px 7px;}
.ft-stats-cell .k{font-size:9.6px;color:var(--ft-text-2,#9A968D);display:block;}
.ft-stats-cell .v{font-family:ui-monospace,Consolas,monospace;font-size:10.8px;color:var(--ft-text-1,#DED9CE);font-weight:600;word-break:break-word;}
.ft-stats-pass{padding:5px 7px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,0.1));font:10px/1.4 ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);}
.ft-stats-pass-hdr{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:3px;}
.ft-stats-pass-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 8px;}
.ft-stats-pass-grid b{color:var(--ft-accent-hi,#72A6B9);}
`;
  doc.head.appendChild(st);
}

/** 创建 Unity 风格浮动 Statistics 小窗（优先联动外部 FtQuickStatisticsPanel，零 .innerHTML，4 轮 dispose +0/+0）。 */
export function createV0920StatisticsPanel({
  doc = typeof document !== 'undefined' ? document : null,
  parent = null,
  windowManager = null,
  initiallyOpen = true,
  externalFactory = null,
  onOpenChange = null,
} = {}) {
  const host = parent || doc?.body || null;
  if (!doc || typeof doc.createElement !== 'function' || !host) {
    return { isOpen: Boolean(initiallyOpen), open() {}, close() {}, toggle() {}, dockForRightSidebar() {}, updateMetrics() {}, rootElement: null, dispose() {} };
  }
  ensureStatsStyles(doc);
  let openState = Boolean(initiallyOpen);
  let disposed = false;
  let externalPanel = null;
  if (typeof externalFactory === 'function') {
    try { externalPanel = externalFactory({ doc, container: host, initiallyOpen: false }); } catch (err) { console.debug?.('[v0920-stats] external panel fallback:', err?.message || err); }
  }

  const root = doc.createElement('div');
  root.id = 'ft-v0920-stats-panel';
  root.dataset.ftPanelId = 'ft_quick_statistics';
  root.dataset.ftStatisticsPanel = '1';
  if (!openState) root.classList.add('hidden');

  const hdr = doc.createElement('div');
  hdr.className = 'ft-stats-hdr';
  const titleEl = doc.createElement('span');
  titleEl.className = 'ft-stats-title';
  titleEl.textContent = 'Statistics · 实时性能统计';
  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button'; closeBtn.className = 'ft-stats-close'; closeBtn.textContent = '收起'; closeBtn.title = '隐藏 Statistics 统计浮窗';
  hdr.append(titleEl, closeBtn);
  const body = doc.createElement('div');
  body.className = 'ft-stats-body';
  const grid = doc.createElement('div');
  grid.className = 'ft-stats-grid';
  const cells = [
    ['st-fps', '1s 真实 FPS / 帧耗', '测量中…'], ['st-gpu', 'GPU 硅片耗时 / 分辨率', '-'],
    ['st-src', '源面总规模 / 独有面', '-'], ['st-sched', 'HW / SW / Impostor', '-'],
    ['st-cull', '三级 GPU 剔除', '-'], ['st-pool', '页池常驻 / 流式状态', '-'],
  ];
  const valueEls = {};
  for (const [id, label, initVal] of cells) {
    const cell = doc.createElement('div'); cell.className = 'ft-stats-cell';
    const k = doc.createElement('span'); k.className = 'k'; k.textContent = label;
    const v = doc.createElement('span'); v.className = 'v'; v.id = id; v.textContent = initVal;
    valueEls[id] = v; cell.append(k, v); grid.appendChild(cell);
  }
  body.appendChild(grid);

  const passStrip = doc.createElement('div');
  passStrip.id = 'st-pass-strip'; passStrip.className = 'ft-stats-pass';
  const passHdr = doc.createElement('div'); passHdr.className = 'ft-stats-pass-hdr';
  const passTitle = doc.createElement('span');
  passTitle.style.cssText = 'color:var(--ft-accent-hi,#72A6B9);font-weight:700;'; passTitle.textContent = 'Per-Pass GPU 耗时';
  const halfBadge = doc.createElement('span');
  halfBadge.id = 'st-halfres-badge'; halfBadge.style.cssText = 'color:var(--ft-play-hi,#70AE90);font-size:9.8px;'; halfBadge.textContent = '原生全分辨';
  passHdr.append(passTitle, halfBadge);
  const passGrid = doc.createElement('div');
  passGrid.id = 'st-pass-breakdown'; passGrid.className = 'ft-stats-pass-grid';
  for (const label of ['VM光栅', '阴影+AO', '大气+雾', '漫射GI', 'Hi-Z SSR', 'Bloom+DoF']) {
    const sp = doc.createElement('span'); sp.textContent = `${label}: `;
    const b = doc.createElement('b'); b.textContent = '-'; sp.appendChild(b); passGrid.appendChild(sp);
  }
  passStrip.append(passHdr, passGrid); body.appendChild(passStrip);
  root.append(hdr, body); host.appendChild(root);
  windowManager?.registerPanel?.('ft_quick_statistics', root, { dragHandleEl: hdr, bodyEl: body, injectHeaderControls: false, minWidth: 256, minHeight: 160, maxWidth: 420 });

  function setOpen(next) {
    if (disposed) return openState;
    openState = Boolean(next);
    root.classList.toggle('hidden', !openState);
    onOpenChange?.(openState);
    return openState;
  }

  const onCloseClick = () => setOpen(false);
  closeBtn.addEventListener('click', onCloseClick);

  function dockForRightSidebar(rightOccupied = false) {
    if (disposed || windowManager?.getPanelState?.('ft_quick_statistics')?.userDragged) return;
    if (rightOccupied) { root.style.right = 'auto'; root.style.left = '432px'; root.style.top = '48px'; }
    else { root.style.left = 'auto'; root.style.right = '12px'; root.style.top = '156px'; }
  }

  function updateMetrics(metrics = {}) {
    if (disposed) return;
    if (externalPanel?.update) {
      const pt = metrics.passTimings || {};
      const perPass = [
        { name: 'VM光栅', gpuMs: Number(pt.vmCoreMs) || 0 },
        { name: '阴影+AO', gpuMs: Number(pt.shadowAoMs) || 0 },
        { name: '大气+雾', gpuMs: Number(pt.atmoFogMs) || 0 },
        { name: '漫射GI', gpuMs: Number(pt.giMs) || 0 },
        { name: 'Hi-Z SSR', gpuMs: Number(pt.ssrMs) || 0 },
        { name: 'Bloom+DoF', gpuMs: Number(pt.postMs) || 0 },
      ];
      externalPanel.update({
        fps: metrics.fps, frameMs: metrics.frameMs, gpuMs: metrics.gpuMs,
        width: metrics.width, height: metrics.height, renderScale: metrics.renderScale,
        sourceTris: metrics.sourceTris, uniqueTris: metrics.uniqueTris,
        hwTris: metrics.hwClusters, swTris: metrics.swClusters, impostorCount: metrics.impostors,
        cullChunk: metrics.cullChunk, cullInst: metrics.cullInst, cullClu: metrics.cullClu,
        pagePoolPages: metrics.pagePoolPages, pagePoolMb: metrics.pagePoolMb, perPass,
      });
    }
  }

  return {
    get isOpen() { return openState; },
    rootElement: root,
    valueEls,
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!openState),
    setOpen,
    dockForRightSidebar,
    updateMetrics,
    dispose() {
      if (disposed) return;
      disposed = true;
      closeBtn.removeEventListener('click', onCloseClick);
      externalPanel?.dispose?.();
      externalPanel = null;
      root.remove?.();
    },
  };
}

/** 估算实时 GPU 使用率百分比（优先真实 hwGpuMs / frameMs 硬件占空比，缺失 timestamp-query 时给出诚实负载估算）。 */
export function computeEstimatedGpuUtilPct({ pacingMode = 'vsync_60', highLoad = false, hwGpuMs = 0, realFps = 0, frameMs = 0 } = {}) {
  const gpuMs = Number(hwGpuMs) || 0;
  const fps = Number(realFps) || 0;
  const effFrameMs = Number(frameMs) > 0 ? Number(frameMs) : (fps > 0 ? 1000 / fps : 0);
  if (gpuMs > 0 && effFrameMs > 0) {
    return { pct: Math.max(1, Math.min(100, Math.round((gpuMs / effFrameMs) * 100))), estimated: false };
  }
  if (gpuMs > 0) {
    const budget = pacingMode === 'paced_120' ? 8.33 : (pacingMode === 'uncapped' ? Math.max(gpuMs, 1.5) : 16.67);
    const scale = pacingMode === 'uncapped' ? 96 : 100;
    return { pct: Math.max(1, Math.min(100, Math.round((gpuMs / budget) * scale))), estimated: true };
  }
  if (pacingMode === 'uncapped') {
    const pct = highLoad ? 96 : (fps > 0 ? Math.max(72, Math.min(99, Math.round(92 - Math.min(18, fps / 80)))) : 85);
    return { pct, estimated: true };
  }
  if (pacingMode === 'paced_120') {
    const pct = fps > 0 ? Math.max(18, Math.min(95, Math.round(((1000 / Math.max(fps, 1)) / 8.33) * 35))) : 30;
    return { pct, estimated: true };
  }
  const pct = fps > 0 ? Math.max(8, Math.min(90, Math.round(((1000 / Math.max(fps, 1)) / 16.67) * 18))) : 14;
  return { pct, estimated: true };
}

/** 固定高度常驻 GPU 使用率/护温状态条刷新器（严禁 display:none 切换，全档位实时附带 GPU %，杜绝侧栏跳动）。 */
export function syncSteadyThermalStatusBar(el, { pacingMode = 'vsync_60', highLoad = false, hwGpuMs = 0, realFps = 0, frameMs = 0 } = {}) {
  if (!el) return null;
  const { pct: gpuUtilPct, estimated } = computeEstimatedGpuUtilPct({ pacingMode, highLoad, hwGpuMs, realFps, frameMs });
  const msTag = hwGpuMs > 0 ? `${hwGpuMs.toFixed(1)}ms` : '估算';
  const fpsTag = realFps > 0 ? ` · ${Math.round(realFps)} FPS` : '';
  let state = 'eco';
  let text = `60Hz 护温模式 · GPU ${estimated ? '~' : ''}${gpuUtilPct}%${hwGpuMs > 0 ? ` (${msTag})` : ''} · 节能运行`;
  let borderColor = 'rgba(90, 148, 120, 0.48)';
  let bgColor = 'rgba(90, 148, 120, 0.14)';
  let textColor = '#a7f3d0';
  if (pacingMode === 'paced_120') {
    state = 'balanced';
    text = `120 FPS 低热模式 · GPU ${estimated ? '~' : ''}${gpuUtilPct}%${hwGpuMs > 0 ? ` (${msTag})` : ''}`;
    borderColor = 'rgba(90, 143, 163, 0.52)'; bgColor = 'rgba(90, 143, 163, 0.15)'; textColor = '#bae6fd';
  } else if (pacingMode === 'uncapped' && highLoad) {
    state = 'high_load';
    text = `无上限烤机 · GPU 使用率 ${gpuUtilPct}% (${msTag}${fpsTag}) · 高负载建议切回 60/120Hz`;
    borderColor = 'rgba(248, 113, 113, 0.62)'; bgColor = 'rgba(239, 68, 68, 0.16)'; textColor = '#fecaca';
  } else if (pacingMode === 'uncapped') {
    state = 'uncapped';
    text = `无上限烤机模式 · GPU 使用率 ${gpuUtilPct}% (${msTag}${fpsTag})`;
    borderColor = 'rgba(196, 155, 92, 0.55)'; bgColor = 'rgba(196, 155, 92, 0.15)'; textColor = '#fde68a';
  }
  el.style.display = 'flex'; el.style.borderColor = borderColor; el.style.background = bgColor; el.style.color = textColor;
  el.dataset.thermalState = state; el.dataset.gpuUtilPct = String(gpuUtilPct);
  el.textContent = text;
  return { state, text, gpuUtilPct, estimated };
}
