// V0920StatisticsPanel.js — UE5 统一 32px 窗头 [▾][↺][×] Statistics 浮窗 + 120/240Hz 高帧低热红绿灯 + 3D Clustered/Shadow Atlas/UE5 VSM 遥测（<=240L · 决策 #163-#191）。

import { createFtIcon } from '../../editor/ui-core/FtIconRegistry.js';

const STATS_STYLE_ID = 'ft-v0920-stats-panel-style';

function ensureStatsStyles(doc) {
  if (!doc || !doc.head || doc.getElementById?.(STATS_STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STATS_STYLE_ID;
  st.textContent = `#ft-v0920-stats-panel{position:fixed;top:156px;right:12px;width:316px;max-width:calc(100vw - 24px);z-index:var(--z-dock-panel,400);border-radius:8px;background:var(--ft-surface,rgba(23,25,28,.95));border:1px solid var(--ft-border,rgba(222,217,206,.14));box-shadow:0 12px 30px rgba(0,0,0,.48);color:var(--ft-text-1,#DED9CE);font:11.2px/1.38 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;pointer-events:auto;overflow:hidden;}
#ft-v0920-stats-panel.hidden,#ft-v0920-stats-panel.collapsed .ft-stats-body{display:none;}
.ft-stats-hdr{height:32px;min-height:32px;max-height:32px;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:0 8px 0 10px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));cursor:grab;user-select:none;}
.ft-stats-hdr:active{cursor:grabbing;}.ft-stats-hdr-l{display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto;overflow:hidden;}
.ft-stats-title{font-size:12px;font-weight:600;color:var(--ft-text-1,#DED9CE);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ft-stats-kbd{font:600 9.6px/1 ui-monospace,Consolas,monospace;padding:2px 5px;border-radius:4px;background:var(--ft-bg-3,#24282D);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));color:var(--ft-text-2,#9A968D);flex-shrink:0;}
.ft-stats-acts{display:flex;align-items:center;gap:3px;flex:0 0 auto;}.ft-stats-act{width:22px;height:22px;padding:0;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;border:1px solid transparent;background:transparent;color:var(--ft-text-2,#9A968D);font:600 12px/1 system-ui,"Segoe UI",sans-serif;cursor:pointer;}
.ft-stats-act:hover{background:var(--ft-bg-4,#2D3238);border-color:var(--ft-border,rgba(222,217,206,.16));color:var(--ft-text-1,#DED9CE);}.ft-stats-act[data-ft-frame-close="1"]:hover{background:rgba(182,91,82,.22);border-color:var(--ft-danger,#B65B52);color:var(--ft-danger,#B65B52);}
.ft-stats-body{padding:8px 9px;overflow-x:hidden;}.ft-stats-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;margin-bottom:6px;}
.ft-stats-cell{background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));border-radius:6px;padding:4px 7px;min-width:0;overflow:hidden;}
.ft-stats-cell .k{font-size:9.8px;color:var(--ft-text-2,#9A968D);display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}.ft-stats-cell .v{font:600 10.6px/1.35 ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;color:var(--ft-text-1,#DED9CE);display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ft-stats-cluster{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 7px;margin-bottom:6px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));font:10px/1.3 ui-monospace,Consolas,monospace;white-space:nowrap;overflow:hidden;}
.ft-stats-cluster .k{color:var(--ft-text-2,#9A968D);flex-shrink:0;}.ft-stats-cluster .v{color:var(--ft-accent-hi,#72A6B9);font-weight:600;overflow:hidden;text-overflow:ellipsis;}
.ft-stats-budget{display:flex;flex-direction:column;gap:4px;padding:5px 7px;margin-bottom:6px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));font:10px/1.3 ui-monospace,Consolas,monospace;}
.ft-stats-budget-r{display:flex;align-items:center;justify-content:space-between;gap:6px;white-space:nowrap;}.ft-stats-lamp{padding:1px 6px;border-radius:999px;font-weight:700;font-size:9.6px;border:1px solid var(--ft-play,#5A9478);background:var(--ft-play-bg,rgba(90,148,120,.18));color:var(--ft-play-hi,#70AE90);}
.ft-stats-pass{padding:5px 7px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));font:10px/1.35 ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);}
.ft-stats-pass-hdr{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;white-space:nowrap;}.ft-stats-pass-grid{display:flex;flex-direction:column;gap:3px;}
.ft-pass-bar-row{display:grid;grid-template-columns:62px minmax(0,1fr) 56px;align-items:center;gap:6px;white-space:nowrap;}.ft-pass-bar-lbl{color:var(--ft-text-2,#9A968D);overflow:hidden;text-overflow:ellipsis;}
.ft-pass-bar-trk{height:4px;border-radius:99px;background:var(--ft-bg-3,#24282D);overflow:hidden;}.ft-pass-bar-fill{height:100%;border-radius:99px;background:var(--ft-accent,#5A8FA3);min-width:0;}.ft-pass-bar-val{text-align:right;font-variant-numeric:tabular-nums;color:var(--ft-accent-hi,#72A6B9);font-weight:600;}`;
  doc.head.appendChild(st);
}

/** 格式化 120/240Hz 高帧低热预算与热余量遥测（兼容 ft.perf.high-fps-thermal-budget/v1 与零耦合推导）。 */
export function formatHighFpsThermalTelemetry(raw = {}) {
  const tb = (raw?.thermalBudget && typeof raw.thermalBudget === 'object') ? raw.thermalBudget : (raw || {});
  const targetHz = Number(tb.targetHz) >= 200 ? 240 : (Number(tb.targetHz) >= 90 ? 120 : (Number(tb.targetHz) > 0 ? 60 : 120));
  const budgetMs = Number(tb.frameBudgetMs) > 0 ? Number(tb.frameBudgetMs) : (targetHz >= 240 ? 4.16 : (targetHz >= 120 ? 8.33 : 16.67));
  const p95Ms = Number.isFinite(Number(tb.p95FrameMs)) ? Number(tb.p95FrameMs) : (Number(raw.frameMs) || 0);
  const gpuMs = Number(raw.gpuMs) || 0;
  const effMs = gpuMs > 0 ? gpuMs : p95Ms;
  const headroomPct = Number.isFinite(Number(tb.headroomPct))
    ? Math.max(0, Math.min(100, Math.round(Number(tb.headroomPct))))
    : (effMs > 0 ? Math.max(0, Math.min(100, Math.round((1 - effMs / Math.max(1, budgetMs)) * 100))) : 35);
  const stRaw = String(tb.thermalState || '').toUpperCase();
  const thermalState = (stRaw === 'HOT' || stRaw === 'HOT_THROTTLE' || stRaw === 'HIGH') ? 'HOT' : ((stRaw === 'WARM' || stRaw === 'MEDIUM') ? 'WARM' : (stRaw === 'COOL' || stRaw === 'LOW' ? 'COOL' : (headroomPct >= 25 ? 'COOL' : (headroomPct >= 10 ? 'WARM' : 'HOT'))));
  const bsRaw = String(tb.budgetStatus || '').toUpperCase();
  const budgetStatus = ['GREEN_240', 'GREEN_120', 'AMBER_60', 'RED_OVER_BUDGET'].includes(bsRaw)
    ? bsRaw : (p95Ms <= 4.16 ? 'GREEN_240' : (p95Ms <= 8.33 ? 'GREEN_120' : (p95Ms <= 16.67 ? 'AMBER_60' : 'RED_OVER_BUDGET')));
  const tier = Math.max(0, Math.min(3, Math.trunc(Number(tb.mitigationTier ?? tb.tier) || 0)));
  const activeViewports = Math.max(1, Math.trunc(Number(tb.activeViewports ?? tb.playerCount) || 1));
  const savedCsmPasses = Math.max(0, Math.trunc(Number(tb.savedCsmPasses ?? (activeViewports > 1 ? activeViewports - 1 : 0)) || 0));
  const lampLabel = budgetStatus === 'GREEN_240' ? '240Hz' : (budgetStatus === 'GREEN_120' ? '120Hz' : (budgetStatus === 'AMBER_60' ? '60Hz' : 'OVER'));
  const colorVar = thermalState === 'HOT' ? 'var(--ft-danger,#B65B52)' : (thermalState === 'WARM' ? 'var(--ft-gold,#C49B5C)' : 'var(--ft-play-hi,#70AE90)');
  const bgVar = thermalState === 'HOT' ? 'rgba(182,91,82,.20)' : (thermalState === 'WARM' ? 'var(--ft-gold-bg,rgba(196,155,92,.18))' : 'var(--ft-play-bg,rgba(90,148,120,.18))');
  const splitTag = (activeViewports > 1 || savedCsmPasses > 0) ? ` · 分屏省CSM ${savedCsmPasses}次` : '';
  return {
    targetHz, budgetMs, p95Ms, headroomPct, thermalState, budgetStatus, tier, activeViewports, savedCsmPasses, lampLabel, colorVar, bgVar,
    summaryText: `${thermalState} · 余量 ${headroomPct}% · T${tier} · P95 ${p95Ms.toFixed(1)}ms${splitTag}`,
  };
}

/** 格式化 3D Clustered 照明遥测文本（可选读取 vmRenderer.getStats().clusteredLightStats，零耦合）。 */
export function formatClusteredLightTelemetry(clustered) {
  if (!clustered || typeof clustered !== 'object') return '2D Tile (兼容)';
  const dims = Array.isArray(clustered.gridDims) && clustered.gridDims.length === 3 ? clustered.gridDims.join('×') : '32×18×24';
  const kb = Number.isFinite(Number(clustered.vramBytes)) ? Math.round(Number(clustered.vramBytes) / 1024) : 864;
  return `3D Clustered ${dims} (${kb} KB)`;
}

/** 格式化 Shadow Atlas 实时统计（兼容 D169 基础统计与 D171 4K/2K 动静分离双缓存遥测，零耦合）。 */
export function formatShadowAtlasTelemetry(atlas) {
  if (!atlas || typeof atlas !== 'object') return 'CSM 3级联';
  if (atlas.effectiveResolution !== undefined || atlas.staticRedraws !== undefined || atlas.deviceMaxTex2D !== undefined) {
    const eff = Number(atlas.effectiveResolution ?? atlas.atlasSize) || 4096, maxD = Number(atlas.deviceMaxTex2D) || eff;
    const hits = Number(atlas.staticCacheHits) || 0, redraws = Number(atlas.staticRedraws) || 0, dyn = Number(atlas.dynamicOverlayDraws) || 0;
    const rawRate = Number(atlas.staticCacheHitRate);
    const pct = (hits + redraws) > 0 ? Math.round((hits / (hits + redraws)) * 100) : (Number.isFinite(rawRate) ? Math.round(rawRate <= 1 ? rawRate * 100 : rawRate) : 0);
    return `Shadow Atlas ${eff}² (设备上限 ${maxD}) · 静态命中 ${pct}% · 静重绘 ${redraws} / 动叠加 ${dyn}`;
  }
  const sz = Number(atlas.atlasSize) || 4096, dir = Number(atlas.dirShadowCount ?? 1), loc = Number(atlas.localShadowCount ?? 0);
  const used = Number(atlas.usedTiles ?? 0), cap = Number(atlas.totalCapacity ?? 0);
  return `${dir} 平行光 + ${loc} 局部光 Atlas ${sz}²${cap > 0 ? ` (${used}/${cap})` : ''}`;
}

/** 格式化 UE5 VSM 虚拟阴影图实时遥测（16K² 虚拟页表 / 物理页池 / 命中率 / 本帧绘页与动脏页，零耦合）。 */
export function formatVsmTelemetry(vsm) {
  if (!vsm || typeof vsm !== 'object') return 'UE5 VSM 待激活';
  const virtualK = Math.max(1, Math.round((Number(vsm.virtualResolution) || 16384) / 1024));
  const poolSize = Number(vsm.physicalPoolResolution) || 4096;
  const hitPct = Number.isFinite(Number(vsm.cacheHitRatePct)) ? Number(vsm.cacheHitRatePct).toFixed(1) : '0.0';
  const rendered = Math.max(0, Math.trunc(Number(vsm.renderedPagesThisFrame) || 0));
  const totalPages = Math.max(1, Math.trunc(Number(vsm.totalPhysicalPages) || 1024));
  const dirtyPages = Math.max(0, Math.trunc(Number(vsm.dynamicDirtyPages) || 0));
  return `UE5 VSM ${virtualK}K² · 池 ${poolSize}² · 命中率 ${hitPct}% · 本帧绘 ${rendered}/${totalPages} 页 (动脏 ${dirtyPages})`;
}

/** 创建 UE5 统一 32px 窗头 Statistics 浮窗（固定 [▾][↺][×] + 120/240Hz 红绿灯热余量条，0 中文收起钮，4 轮 +0/+0）。 */
export function createV0920StatisticsPanel({
  doc = typeof document !== 'undefined' ? document : null, parent = null, windowManager = null,
  initiallyOpen = true, externalFactory = null, onOpenChange = null,
} = {}) {
  const host = parent || doc?.body || null;
  if (!doc || typeof doc.createElement !== 'function' || !host) {
    return { isOpen: Boolean(initiallyOpen), isCollapsed: false, open() {}, close() {}, toggle() {}, resetLayout() {}, dockForRightSidebar() {}, updateMetrics() {}, rootElement: null, dispose() {} };
  }
  ensureStatsStyles(doc);
  let openState = Boolean(initiallyOpen), collapsed = false, disposed = false, externalPanel = null;
  if (typeof externalFactory === 'function') {
    try { externalPanel = externalFactory({ doc, container: host, initiallyOpen: false }); } catch (err) { console.debug?.('[v0920-stats] external fallback:', err?.message || err); }
  }
  const mk = (t, cls, txt) => { const n = doc.createElement(t); if (cls) n.className = cls; if (txt !== undefined) n.textContent = txt; return n; };
  const root = mk('div'); root.id = 'ft-v0920-stats-panel'; root.dataset.ftPanelId = 'ft_quick_statistics';
  root.dataset.ftPanelFrame = '1'; root.dataset.ftStatisticsPanel = '1';
  if (!openState) root.classList.add('hidden');

  const hdr = mk('div', 'ft-stats-hdr'); hdr.dataset.ftFrameHeader = '1';
  const hdrL = mk('div', 'ft-stats-hdr-l');
  const ico = createFtIcon('sliders', { doc, size: 14, color: 'var(--ft-accent-hi, #72A6B9)' });
  if (ico) hdrL.appendChild(ico);
  hdrL.append(mk('span', 'ft-stats-title', '实时性能统计 · Statistics'), mk('span', 'ft-stats-kbd', 'F11'));

  const acts = mk('div', 'ft-stats-acts');
  const mkBtn = (g, ds, lbl) => { const b = mk('button', 'ft-stats-act', g); b.type = 'button'; b.dataset[ds] = '1'; b.setAttribute?.('aria-label', lbl); b.title = lbl; return b; };
  const btnCol = mkBtn('▾', 'ftFrameCollapse', '折叠 / 展开（双击标题栏）'), btnRst = mkBtn('↺', 'ftFrameReset', '重置默认停靠与尺寸'), btnCls = mkBtn('×', 'ftFrameClose', '关闭性能统计浮窗');
  acts.append(btnCol, btnRst, btnCls); hdr.append(hdrL, acts);

  const body = mk('div', 'ft-stats-body'), grid = mk('div', 'ft-stats-grid'), valueEls = {};
  for (const [id, label, initVal] of [
    ['st-fps', '真实 FPS / 帧耗', '测量中…'], ['st-gpu', 'GPU 耗时 / 分辨率', '-'],
    ['st-src', '源面规模 / 独有面', '-'], ['st-sched', 'HW / SW / 远牌', '-'],
    ['st-cull', '三级 GPU 剔除', '-'], ['st-pool', '页池常驻 / 流式', '-'],
  ]) {
    const cell = mk('div', 'ft-stats-cell'), v = mk('span', 'v', initVal); v.id = id;
    valueEls[id] = v; cell.append(mk('span', 'k', label), v); grid.appendChild(cell);
  }
  const budgetBox = mk('div', 'ft-stats-budget'); budgetBox.id = 'st-budget-box';
  const budgetRow = mk('div', 'ft-stats-budget-r');
  const budgetLamp = mk('span', 'ft-stats-lamp', '120Hz'); budgetLamp.id = 'st-budget-lamp'; budgetLamp.dataset.statBudgetLamp = 'GREEN_120';
  const budgetVal = mk('span', '', 'COOL · 余量 35% · T0'); budgetVal.id = 'st-thermal-budget'; budgetVal.dataset.statThermalState = 'COOL'; budgetVal.style.color = 'var(--ft-play-hi,#70AE90)';
  const headroomTrk = mk('span', 'ft-pass-bar-trk'), headroomFill = mk('span', 'ft-pass-bar-fill'); headroomFill.id = 'st-headroom-fill'; headroomFill.style.cssText = 'width:35%;background:var(--ft-play-hi,#70AE90);';
  headroomTrk.appendChild(headroomFill); budgetRow.append(budgetLamp, budgetVal); budgetBox.append(budgetRow, headroomTrk);
  valueEls['st-budget-lamp'] = budgetLamp; valueEls['st-thermal-budget'] = budgetVal;

  const clusterRow = mk('div', 'ft-stats-cluster'), clusterV = mk('span', 'v', '待检测'); clusterV.id = 'st-clustered';
  valueEls['st-clustered'] = clusterV; clusterRow.append(mk('span', 'k', '照明剔除'), clusterV);
  const atlasRow = mk('div', 'ft-stats-cluster'); atlasRow.style.cssText = 'flex-wrap:wrap;row-gap:2px;white-space:normal;';
  const atlasK = mk('span', 'k', '阴影图集'), atlasV = mk('span', 'v', 'CSM 3级联'); atlasV.id = 'st-shadow-atlas'; atlasV.style.cssText = 'white-space:normal;word-break:keep-all;line-height:1.32;';
  valueEls['st-shadow-atlas'] = atlasV; atlasRow.append(atlasK, atlasV);
  body.append(grid, budgetBox, clusterRow, atlasRow);

  const passStrip = mk('div', 'ft-stats-pass'); passStrip.id = 'st-pass-strip';
  const passHdr = mk('div', 'ft-stats-pass-hdr'), passTitle = mk('span', '', 'Per-Pass GPU 耗时'), halfBadge = mk('span', '', '原生全分辨');
  passTitle.style.cssText = 'color:var(--ft-accent-hi,#72A6B9);font-weight:700;'; halfBadge.id = 'st-halfres-badge'; halfBadge.style.cssText = 'color:var(--ft-play-hi,#70AE90);font-size:9.8px;';
  passHdr.append(passTitle, halfBadge);
  const passGrid = mk('div', 'ft-stats-pass-grid'); passGrid.id = 'st-pass-breakdown';
  for (const label of ['VM光栅', '阴影+AO', '大气+雾', '漫射GI', 'Hi-Z SSR', 'Bloom+DoF']) {
    const row = mk('div', 'ft-pass-bar-row'), trk = mk('span', 'ft-pass-bar-trk'); trk.appendChild(mk('span', 'ft-pass-bar-fill'));
    row.append(mk('span', 'ft-pass-bar-lbl', label), trk, mk('b', 'ft-pass-bar-val', '-')); passGrid.appendChild(row);
  }
  passStrip.append(passHdr, passGrid); body.appendChild(passStrip); root.append(hdr, body); host.appendChild(root);
  const unregWin = windowManager?.registerPanel?.('ft_quick_statistics', root, { dragHandleEl: hdr, bodyEl: body, injectHeaderControls: false, allowCollapse: false, minWidth: 276, minHeight: 160, maxWidth: 420 });

  const setCollapsed = (next) => { if (disposed) return collapsed; collapsed = Boolean(next); root.classList.toggle('collapsed', collapsed); btnCol.textContent = collapsed ? '▸' : '▾'; return collapsed; };
  const setOpen = (next) => { if (disposed) return openState; openState = Boolean(next); root.classList.toggle('hidden', !openState); onOpenChange?.(openState); return openState; };
  const dockForRightSidebar = (occ = false) => { if (!disposed && !windowManager?.getPanelState?.('ft_quick_statistics')?.userDragged) Object.assign(root.style, occ ? { right: 'auto', left: '412px', top: '46px' } : { left: 'auto', right: '12px', top: '156px' }); };
  const resetLayout = () => { if (disposed) return; windowManager?.resetPanelLayout?.('ft_quick_statistics'); Object.assign(root.style, { left: 'auto', right: '12px', top: '156px', width: '316px', height: '' }); setCollapsed(false); };
  const onColClick = (e) => { e?.stopPropagation?.(); setCollapsed(!collapsed); }, onRstClick = (e) => { e?.stopPropagation?.(); resetLayout(); }, onClsClick = (e) => { e?.stopPropagation?.(); setOpen(false); };
  const onHdrDbl = (e) => { if (!e?.target?.closest?.('button') && String(e?.target?.tagName || '').toUpperCase() !== 'BUTTON') setCollapsed(!collapsed); };
  btnCol.addEventListener('click', onColClick); btnRst.addEventListener('click', onRstClick); btnCls.addEventListener('click', onClsClick); hdr.addEventListener('dblclick', onHdrDbl);

  function updateMetrics(metrics = {}) {
    if (disposed) return;
    if (metrics.clusteredLightStats !== undefined) clusterV.textContent = formatClusteredLightTelemetry(metrics.clusteredLightStats);
    const useVsm = metrics.shadowMode === 'vsm_virtual' || Boolean(metrics.vsmStats?.enabled);
    if (useVsm && metrics.vsmStats !== undefined) { atlasK.textContent = '虚拟阴影'; const t = formatVsmTelemetry(metrics.vsmStats); atlasV.textContent = t; atlasV.title = t; }
    else if (metrics.shadowAtlasStats !== undefined) { atlasK.textContent = '阴影图集'; const t = formatShadowAtlasTelemetry(metrics.shadowAtlasStats); atlasV.textContent = t; atlasV.title = t; }
    if (metrics.thermalBudget !== undefined || metrics.fps !== undefined || metrics.frameMs !== undefined || metrics.gpuMs !== undefined) {
      const tb = formatHighFpsThermalTelemetry(metrics);
      budgetLamp.textContent = tb.lampLabel; budgetLamp.dataset.statBudgetLamp = tb.budgetStatus;
      budgetLamp.style.color = tb.colorVar; budgetLamp.style.borderColor = tb.colorVar; budgetLamp.style.background = tb.bgVar;
      budgetVal.textContent = tb.summaryText; budgetVal.dataset.statThermalState = tb.thermalState; budgetVal.style.color = tb.colorVar;
      headroomFill.style.width = `${Math.max(4, tb.headroomPct)}%`; headroomFill.style.background = tb.colorVar;
    }
    if (externalPanel?.update) {
      const pt = metrics.passTimings || {};
      const perPass = [
        { name: 'VM光栅', gpuMs: Number(pt.vmCoreMs) || 0 }, { name: '阴影+AO', gpuMs: Number(pt.shadowAoMs) || 0 }, { name: '大气+雾', gpuMs: Number(pt.atmoFogMs) || 0 },
        { name: '漫射GI', gpuMs: Number(pt.giMs) || 0 }, { name: 'Hi-Z SSR', gpuMs: Number(pt.ssrMs) || 0 }, { name: 'Bloom+DoF', gpuMs: Number(pt.postMs) || 0 },
      ];
      externalPanel.update({ fps: metrics.fps, frameMs: metrics.frameMs, gpuMs: metrics.gpuMs, width: metrics.width, height: metrics.height, renderScale: metrics.renderScale, sourceTris: metrics.sourceTris, uniqueTris: metrics.uniqueTris, hwTris: metrics.hwClusters, swTris: metrics.swClusters, impostorCount: metrics.impostors, cullChunk: metrics.cullChunk, cullInst: metrics.cullInst, cullClu: metrics.cullClu, pagePoolPages: metrics.pagePoolPages, pagePoolMb: metrics.pagePoolMb, clusteredLightStats: metrics.clusteredLightStats, thermalBudget: metrics.thermalBudget, perPass });
    }
  }
  return {
    get isOpen() { return openState; }, get isCollapsed() { return collapsed; },
    rootElement: root, valueEls, open: () => setOpen(true), close: () => setOpen(false), toggle: () => setOpen(!openState),
    setOpen, setCollapsed, resetLayout, dockForRightSidebar, updateMetrics,
    dispose() {
      if (disposed) return; disposed = true;
      btnCol.removeEventListener('click', onColClick); btnRst.removeEventListener('click', onRstClick); btnCls.removeEventListener('click', onClsClick); hdr.removeEventListener('dblclick', onHdrDbl);
      if (typeof unregWin === 'function') unregWin();
      externalPanel?.dispose?.(); externalPanel = null; root.remove?.();
    },
  };
}

/** 估算实时 GPU 使用率百分比（优先真实 hwGpuMs / frameMs 硬件占空比，缺失 timestamp-query 时给出诚实负载估算）。 */
export function computeEstimatedGpuUtilPct({ pacingMode = 'vsync_60', highLoad = false, hwGpuMs = 0, realFps = 0, frameMs = 0 } = {}) {
  const gpuMs = Number(hwGpuMs) || 0, fps = Number(realFps) || 0, effFrameMs = Number(frameMs) > 0 ? Number(frameMs) : (fps > 0 ? 1000 / fps : 0);
  if (gpuMs > 0 && effFrameMs > 0) return { pct: Math.max(1, Math.min(100, Math.round((gpuMs / effFrameMs) * 100))), estimated: false };
  if (gpuMs > 0) { const budget = pacingMode === 'paced_120' ? 8.33 : (pacingMode === 'uncapped' ? Math.max(gpuMs, 1.5) : 16.67); return { pct: Math.max(1, Math.min(100, Math.round((gpuMs / budget) * (pacingMode === 'uncapped' ? 96 : 100)))), estimated: true }; }
  if (pacingMode === 'uncapped') return { pct: highLoad ? 96 : (fps > 0 ? Math.max(72, Math.min(99, Math.round(92 - Math.min(18, fps / 80)))) : 85), estimated: true };
  if (pacingMode === 'paced_120') return { pct: fps > 0 ? Math.max(18, Math.min(95, Math.round(((1000 / Math.max(fps, 1)) / 8.33) * 35))) : 30, estimated: true };
  return { pct: fps > 0 ? Math.max(8, Math.min(90, Math.round(((1000 / Math.max(fps, 1)) / 16.67) * 18))) : 14, estimated: true };
}

/** 固定高度常驻 GPU 使用率/护温状态条刷新器（100% 走 FtUiTokens 三主题令牌，全档位实时附带 GPU %）。 */
export function syncSteadyThermalStatusBar(el, { pacingMode = 'vsync_60', highLoad = false, hwGpuMs = 0, realFps = 0, frameMs = 0 } = {}) {
  if (!el) return null;
  const { pct: gpuUtilPct, estimated } = computeEstimatedGpuUtilPct({ pacingMode, highLoad, hwGpuMs, realFps, frameMs });
  const msTag = hwGpuMs > 0 ? `${hwGpuMs.toFixed(1)}ms` : '估算', fpsTag = realFps > 0 ? ` · ${Math.round(realFps)} FPS` : '';
  let state = 'eco', text = `60Hz 护温模式 · GPU ${estimated ? '~' : ''}${gpuUtilPct}%${hwGpuMs > 0 ? ` (${msTag})` : ''} · 节能运行`;
  let borderColor = 'var(--ft-play, #5A9478)', bgColor = 'var(--ft-play-bg, rgba(90,148,120,0.18))', textColor = 'var(--ft-play-hi, #70AE90)';
  if (pacingMode === 'paced_120') {
    state = 'balanced'; text = `120 FPS 低热模式 · GPU ${estimated ? '~' : ''}${gpuUtilPct}%${hwGpuMs > 0 ? ` (${msTag})` : ''}`;
    borderColor = 'var(--ft-accent, #5A8FA3)'; bgColor = 'var(--ft-accent-bg, rgba(90,143,163,0.20))'; textColor = 'var(--ft-accent-hi, #72A6B9)';
  } else if (pacingMode === 'uncapped' && highLoad) {
    state = 'high_load'; text = `无上限烤机 · GPU 使用率 ${gpuUtilPct}% (${msTag}${fpsTag}) · 高负载建议切回 60/120Hz`;
    borderColor = 'var(--ft-danger, #B65B52)'; bgColor = 'rgba(182,91,82,0.18)'; textColor = 'var(--ft-danger, #B65B52)';
  } else if (pacingMode === 'uncapped') {
    state = 'uncapped'; text = `无上限烤机模式 · GPU 使用率 ${gpuUtilPct}% (${msTag}${fpsTag})`;
    borderColor = 'var(--ft-gold, #C49B5C)'; bgColor = 'var(--ft-gold-bg, rgba(196,155,92,0.16))'; textColor = 'var(--ft-gold, #C49B5C)';
  }
  el.style.display = 'flex'; el.style.borderColor = borderColor; el.style.background = bgColor; el.style.color = textColor;
  el.dataset.thermalState = state; el.dataset.gpuUtilPct = String(gpuUtilPct); el.textContent = text;
  return { state, text, gpuUtilPct, estimated };
}
