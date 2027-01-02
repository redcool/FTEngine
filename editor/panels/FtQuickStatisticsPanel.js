// FtQuickStatisticsPanel.js — Unity/UE 风格统一实时性能统计浮窗（FtPanelFrame 32px [▾][↺][×] + 120/240Hz 高帧低热红绿灯 + 3D Clustered 遥测 · <=260L · 4轮 +0/+0）。

import { injectFtUiTokens } from '../ui-core/FtUiTokens.js';
import { createFtPanelFrame } from '../ui-core/FtPanelFrame.js';
import { clearDomChildren, createDomEl } from '../ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-quick-statistics-panel-v5-style';
export const FT_HIGH_FPS_THERMAL_SCHEMA = 'ft.perf.high-fps-thermal-budget/v1';

function formatCount(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '0';
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

function formatMs(n) {
  const v = Number(n);
  return Number.isFinite(v) && v >= 0 ? `${v.toFixed(2)} ms` : '--';
}

function normalizeClusteredStats(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const dims = Array.isArray(raw.gridDims) && raw.gridDims.length === 3
    ? raw.gridDims.map((x) => Math.max(0, Math.round(Number(x) || 0)))
    : [Math.round(Number(raw.tilesX) || 0), Math.round(Number(raw.tilesY) || 0), Math.round(Number(raw.slicesZ) || 0)];
  const totalClusters = Math.max(0, Math.round(Number(raw.totalClusters) || (dims[0] * dims[1] * dims[2]) || 0));
  return {
    mode: String(raw.mode || 'clustered_3d'),
    gridLabel: dims[0] > 0 && dims[1] > 0 && dims[2] > 0 ? `${dims[0]}×${dims[1]}×${dims[2]}` : (totalClusters > 0 ? `${totalClusters} 簇` : '--'),
    activeClusters: Math.max(0, Math.round(Number(raw.activeClusters) || 0)),
    totalClusters, maxLightsPerCluster: Math.max(0, Math.round(Number(raw.maxLightsPerCluster) || 0)),
    totalLightRefs: Math.max(0, Math.round(Number(raw.totalLightRefs) || 0)), lightCount: Math.max(0, Math.round(Number(raw.lightCount) || 0)),
  };
}

/** 归一化 ft.perf.high-fps-thermal-budget/v1 快照（兼容缺省推导 120/240Hz 红绿灯、P95 帧时、热态余量与分屏共享 CSM）。 */
export function normalizeHighFpsThermalBudget(raw = {}, frameMs = 0, gpuMs = 0) {
  const src = (raw?.thermalBudget && typeof raw.thermalBudget === 'object') ? raw.thermalBudget : (raw?.highFpsBudget && typeof raw.highFpsBudget === 'object' ? raw.highFpsBudget : raw);
  const targetHz = Number(src?.targetHz) >= 200 ? 240 : (Number(src?.targetHz) >= 90 ? 120 : (Number(src?.targetHz) > 0 ? 60 : 120));
  const frameBudgetMs = Number.isFinite(Number(src?.frameBudgetMs)) && Number(src.frameBudgetMs) > 0
    ? Number(src.frameBudgetMs) : (targetHz >= 240 ? 4.16 : (targetHz >= 120 ? 8.33 : 16.67));
  const p95FrameMs = Number.isFinite(Number(src?.p95FrameMs)) && Number(src.p95FrameMs) >= 0 ? Number(src.p95FrameMs) : Math.max(0, Number(frameMs) || 0);
  const effMs = gpuMs > 0 ? gpuMs : p95FrameMs;
  const headroomPct = Number.isFinite(Number(src?.headroomPct))
    ? Math.max(0, Math.min(100, Math.round(Number(src.headroomPct))))
    : (effMs > 0 ? Math.max(0, Math.min(100, Math.round((1 - effMs / Math.max(1, frameBudgetMs)) * 100))) : 35);
  const rawState = String(src?.thermalState || '').toUpperCase();
  const thermalState = rawState === 'HOT' || rawState === 'HOT_THROTTLE' || rawState === 'HIGH' ? 'HOT'
    : (rawState === 'WARM' || rawState === 'MEDIUM' ? 'WARM'
      : (rawState === 'COOL' || rawState === 'LOW' ? 'COOL' : (headroomPct >= 25 ? 'COOL' : (headroomPct >= 10 ? 'WARM' : 'HOT'))));
  const rawStatus = String(src?.budgetStatus || '').toUpperCase();
  const budgetStatus = ['GREEN_240', 'GREEN_120', 'AMBER_60', 'RED_OVER_BUDGET'].includes(rawStatus)
    ? rawStatus
    : (p95FrameMs <= 4.16 ? 'GREEN_240' : (p95FrameMs <= 8.33 ? 'GREEN_120' : (p95FrameMs <= 16.67 ? 'AMBER_60' : 'RED_OVER_BUDGET')));
  const mitigationTier = Math.max(0, Math.min(3, Math.trunc(Number(src?.mitigationTier ?? src?.tier) || 0)));
  const activeViewports = Math.max(1, Math.trunc(Number(src?.activeViewports ?? src?.playerCount) || 1));
  const savedCsmPasses = Math.max(0, Math.trunc(Number(src?.savedCsmPasses ?? (activeViewports > 1 ? activeViewports - 1 : 0)) || 0));
  return {
    schema: FT_HIGH_FPS_THERMAL_SCHEMA, targetHz, frameBudgetMs: Number(frameBudgetMs.toFixed(2)),
    p95FrameMs: Number(p95FrameMs.toFixed(2)), headroomPct, thermalState, budgetStatus, mitigationTier, activeViewports, savedCsmPasses,
  };
}

function normalizeStats(raw = {}) {
  const fps = Math.max(0, Number(raw.fps) || 0);
  const frameMs = Number.isFinite(Number(raw.frameMs)) ? Number(raw.frameMs) : (fps > 0 ? 1000 / fps : 0);
  const cpuMs = Number.isFinite(Number(raw.cpuMs)) ? Number(raw.cpuMs) : 0;
  const gpuMs = Number.isFinite(Number(raw.gpuMs)) ? Number(raw.gpuMs) : 0;
  const gpuUtilPct = Number.isFinite(Number(raw.gpuUtilPct)) ? Math.max(0, Math.min(100, Math.round(Number(raw.gpuUtilPct)))) : null;
  let passes = [];
  if (Array.isArray(raw.perPass)) passes = raw.perPass.filter((p) => p && p.name).map((p) => ({ name: String(p.name), gpuMs: Math.max(0, Number(p.gpuMs ?? p.ms) || 0) }));
  else if (raw.perPass && typeof raw.perPass === 'object') passes = Object.entries(raw.perPass).map(([name, ms]) => ({ name, gpuMs: Math.max(0, Number(ms) || 0) }));
  return {
    fps: Number(fps.toFixed(1)), frameMs: Number(frameMs.toFixed(2)), cpuMs: Number(cpuMs.toFixed(2)), gpuMs: Number(gpuMs.toFixed(2)),
    gpuUtilPct, width: Math.max(0, Math.round(Number(raw.width) || 0)), height: Math.max(0, Math.round(Number(raw.height) || 0)),
    renderScale: Number((Number.isFinite(Number(raw.renderScale)) ? Number(raw.renderScale) : 1).toFixed(2)),
    drawCalls: Math.max(0, Math.round(Number(raw.drawCalls) || 0)), sourceTris: Math.max(0, Math.round(Number(raw.sourceTris) || 0)),
    uniqueTris: Math.max(0, Math.round(Number(raw.uniqueTris) || 0)), hwTris: Math.max(0, Math.round(Number(raw.hwTris) || 0)),
    swTris: Math.max(0, Math.round(Number(raw.swTris) || 0)), impostorCount: Math.max(0, Math.round(Number(raw.impostorCount) || 0)),
    cullChunk: Math.max(0, Math.round(Number(raw.cullChunk) || 0)), cullInst: Math.max(0, Math.round(Number(raw.cullInst) || 0)),
    cullClu: Math.max(0, Math.round(Number(raw.cullClu) || 0)), pagePoolPages: Math.max(0, Math.round(Number(raw.pagePoolPages) || 0)),
    pagePoolMb: Number(Math.max(0, Number(raw.pagePoolMb) || 0).toFixed(1)), perPass: passes,
    clusteredLightStats: normalizeClusteredStats(raw.clusteredLightStats),
    thermalBudget: normalizeHighFpsThermalBudget(raw, frameMs, gpuMs),
  };
}

function injectStatsStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-pframe.ft-stat-panel{top:52px;right:12px;width:306px;max-height:calc(100vh - 110px);z-index:var(--z-dock-panel,400);display:none;user-select:none;}
.ft-pframe.ft-stat-panel.open{display:flex;}.ft-stat-body{padding:8px 9px;display:flex;flex-direction:column;gap:6px;overflow-y:auto;overflow-x:hidden;}
.ft-stat-sec{padding:6px 8px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));display:flex;flex-direction:column;gap:3px;}
.ft-stat-st{font-size:10px;font-weight:700;color:var(--ft-gold,#C49B5C);text-transform:uppercase;letter-spacing:.3px;margin-bottom:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ft-stat-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;}
.ft-stat-k{color:var(--ft-text-2,#9A968D);font-size:10.6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex-shrink:0;}
.ft-stat-v{font:600 10.6px ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;color:var(--ft-text-1,#DED9CE);text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ft-stat-v.hi{color:var(--ft-play-hi,#70AE90);font-size:11.8px;}
.ft-stat-pill{display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border-radius:999px;font:700 9.8px ui-monospace,Consolas,monospace;border:1px solid var(--ft-border-subtle,rgba(222,217,206,.14));white-space:nowrap;}
.ft-stat-pill.cool{background:var(--ft-play-bg,rgba(90,148,120,.18));border-color:var(--ft-play,#5A9478);color:var(--ft-play-hi,#70AE90);}
.ft-stat-pill.warm{background:var(--ft-gold-bg,rgba(196,155,92,.18));border-color:var(--ft-gold,#C49B5C);color:var(--ft-gold,#C49B5C);}
.ft-stat-pill.hot{background:rgba(182,91,82,.2);border-color:var(--ft-danger,#B65B52);color:var(--ft-danger,#B65B52);}
.ft-stat-pass{display:flex;flex-direction:column;gap:2px;margin-top:2px;}
.ft-stat-bar-bg{height:4px;border-radius:99px;background:var(--ft-bg-0,#111214);overflow:hidden;}
.ft-stat-bar-fill{height:100%;border-radius:99px;background:linear-gradient(90deg,var(--ft-accent,#5A8FA3),var(--ft-play-hi,#70AE90));}
.ft-stat-bar-fill.warm{background:var(--ft-gold,#C49B5C);}.ft-stat-bar-fill.hot{background:var(--ft-danger,#B65B52);}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建统一 FtPanelFrame 实时性能统计浮动小窗（含 120/240Hz 红绿灯、热余量、分屏 CSM 与 3D Clustered 遥测，4 轮 +0/+0，0 Emoji）。 */
export function createFtQuickStatisticsPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null, panelId = 'ft_quick_statistics', initiallyOpen = false, enableHotkeyF11 = false,
  title = '实时性能统计 · Statistics', onOpenChange = null,
} = {}) {
  let openState = Boolean(initiallyOpen), disposed = false, snapshot = normalizeStats({});
  let frame = null, rootEl = null, bodyEl = null;
  const el = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const mkRow = (label, value, hi = false, keyAttr = '') => el('div', { className: 'ft-stat-row', dataset: keyAttr ? { statField: keyAttr } : {} },
    el('span', { className: 'ft-stat-k' }, label), el('span', { className: hi ? 'ft-stat-v hi' : 'ft-stat-v' }, value));

  function renderBody() {
    if (disposed || !bodyEl || !doc) return;
    clearDomChildren(bodyEl);
    const s = snapshot, tb = s.thermalBudget;
    const resStr = s.width > 0 && s.height > 0 ? `${s.width}×${s.height} · ${Math.round(s.renderScale * 100)}%` : `${Math.round(s.renderScale * 100)}%`;
    const gpuStr = s.gpuUtilPct !== null ? `${formatMs(s.gpuMs)} (${s.gpuUtilPct}%)` : formatMs(s.gpuMs);
    const lampCls = tb.budgetStatus === 'RED_OVER_BUDGET' ? 'hot' : (tb.budgetStatus === 'AMBER_60' ? 'warm' : 'cool');
    const lampTxt = tb.budgetStatus === 'GREEN_240' ? '240Hz (<=4.16ms)' : (tb.budgetStatus === 'GREEN_120' ? '120Hz (<=8.33ms)' : (tb.budgetStatus === 'AMBER_60' ? '60Hz (<=16.67ms)' : `OVER >${tb.frameBudgetMs}ms`));
    const thermCls = tb.thermalState === 'HOT' ? 'hot' : (tb.thermalState === 'WARM' ? 'warm' : 'cool');

    const thermSec = el('div', { className: 'ft-stat-sec', dataset: { statSection: 'thermal_budget' } },
      el('div', { className: 'ft-stat-st' }, `高帧低热预算 · ${tb.targetHz}Hz`),
      el('div', { className: 'ft-stat-row', dataset: { statField: 'budget_lamp' } },
        el('span', { className: 'ft-stat-k' }, '目标帧预算灯'),
        el('span', { className: `ft-stat-pill ${lampCls}`, dataset: { statBudgetLamp: tb.budgetStatus } }, lampTxt),
      ),
      el('div', { className: 'ft-stat-row', dataset: { statField: 'thermal_state' } },
        el('span', { className: 'ft-stat-k' }, `热态 · Tier ${tb.mitigationTier}`),
        el('span', { className: `ft-stat-pill ${thermCls}`, dataset: { statThermalState: tb.thermalState } }, `${tb.thermalState} · 余量 ${tb.headroomPct}%`),
      ),
      mkRow('P95 帧时 / 预算', `${formatMs(tb.p95FrameMs)} / ${tb.frameBudgetMs.toFixed(2)} ms`, false, 'p95_budget'),
      el('div', { className: 'ft-stat-bar-bg' },
        el('div', { className: `ft-stat-bar-fill ${thermCls}`, style: `width:${Math.max(4, tb.headroomPct)}%;`, dataset: { statHeadroomBar: String(tb.headroomPct) } }),
      ),
    );
    if (tb.activeViewports > 1 || tb.savedCsmPasses > 0) {
      thermSec.appendChild(mkRow('分屏共享 CSM', `省 ${tb.savedCsmPasses} 次 (${tb.activeViewports}P)`, true, 'split_csm'));
    }

    bodyEl.append(
      el('div', { className: 'ft-stat-sec', dataset: { statSection: 'timing' } },
        el('div', { className: 'ft-stat-st' }, 'Frame & Timing'),
        mkRow('FPS / 帧耗', `${s.fps.toFixed(1)} FPS (${s.frameMs.toFixed(2)} ms)`, true, 'fps'),
        mkRow('CPU / GPU', `${formatMs(s.cpuMs)} | ${gpuStr}`, false, 'cpu_gpu'),
        mkRow('分辨率与缩放', resStr, false, 'resolution'),
      ),
      thermSec,
      el('div', { className: 'ft-stat-sec', dataset: { statSection: 'geometry' } },
        el('div', { className: 'ft-stat-st' }, 'Draw & Geometry'),
        mkRow('DrawCalls', formatCount(s.drawCalls), false, 'drawcalls'),
        mkRow('源面 / 独有面', `${formatCount(s.sourceTris)} / ${formatCount(s.uniqueTris)}`, false, 'tris'),
        mkRow('HW · SW · Impostor', `${formatCount(s.hwTris)} · ${formatCount(s.swTris)} · ${formatCount(s.impostorCount)}`, false, 'hw_sw_imp'),
      ),
      el('div', { className: 'ft-stat-sec', dataset: { statSection: 'culling' } },
        el('div', { className: 'ft-stat-st' }, '三级 GPU 剔除 & 页池'),
        mkRow('Chunk / Inst / Clu', `${formatCount(s.cullChunk)} / ${formatCount(s.cullInst)} / ${formatCount(s.cullClu)}`, false, 'culling'),
        mkRow('页池常驻', `${s.pagePoolPages} 页 · ${s.pagePoolMb.toFixed(1)} MB`, false, 'pagepool'),
      ),
    );

    if (s.clusteredLightStats) {
      const cl = s.clusteredLightStats;
      bodyEl.appendChild(el('div', { className: 'ft-stat-sec', dataset: { statSection: 'clustered' } },
        el('div', { className: 'ft-stat-st' }, '3D Clustered 光照剔除'),
        mkRow('网格 / 活跃簇', `${cl.gridLabel} · ${cl.activeClusters}/${cl.totalClusters}`, false, 'clustered_grid'),
        mkRow('峰值光/簇 · 引用', `Max ${cl.maxLightsPerCluster} · Refs ${formatCount(cl.totalLightRefs)}`, false, 'clustered_refs'),
      ));
    }

    const passSec = el('div', { className: 'ft-stat-sec', dataset: { statSection: 'perpass' } }, el('div', { className: 'ft-stat-st' }, 'Per-Pass GPU 耗时'));
    if (!s.perPass.length) {
      passSec.appendChild(mkRow('状态', '等待首帧采样...', false, 'perpass_empty'));
    } else {
      const maxMs = Math.max(0.2, ...s.perPass.map((p) => p.gpuMs));
      for (const p of s.perPass.slice(0, 8)) {
        const pct = Math.max(4, Math.min(100, (p.gpuMs / maxMs) * 100));
        passSec.appendChild(el('div', { className: 'ft-stat-pass', dataset: { statPass: p.name } },
          mkRow(p.name, formatMs(p.gpuMs)),
          el('div', { className: 'ft-stat-bar-bg' }, el('div', { className: 'ft-stat-bar-fill', style: `width:${pct.toFixed(1)}%;` })),
        ));
      }
    }
    bodyEl.appendChild(passSec);
  }

  function setOpen(flag) {
    if (disposed) return false;
    const next = Boolean(flag);
    if (next === openState) return openState;
    openState = next; rootEl?.classList?.toggle?.('open', openState);
    if (openState) renderBody();
    onOpenChange?.(openState);
    return openState;
  }
  const onKeyDown = (ev) => { if (!disposed && ev && enableHotkeyF11 && ev.key === 'F11') { ev.preventDefault?.(); setOpen(!openState); } };

  if (container && doc && typeof doc.createElement === 'function') {
    injectStatsStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj: windowObject, panelId, title, icon: 'sliders', shortcut: 'F11',
      className: `ft-stat-panel${openState ? ' open' : ''}`, windowManager, minWidth: 268, minHeight: 170, maxWidth: 440,
      onClose: () => setOpen(false),
    });
    rootEl = frame.root;
    if (rootEl?.dataset) rootEl.dataset.ftQuickStatistics = '1';
    rootEl?.setAttribute?.('role', 'region'); rootEl?.setAttribute?.('aria-label', title);
    if (frame.closeBtn?.dataset) frame.closeBtn.dataset.ftStatClose = '1';
    bodyEl = el('div', { className: 'ft-stat-body' }); frame.body.appendChild(bodyEl); renderBody();
  }
  windowObject?.addEventListener?.('keydown', onKeyDown);

  return {
    open: () => setOpen(true), close: () => setOpen(false), toggle: () => setOpen(!openState), isOpen: () => openState,
    update(nextStats = {}) {
      if (disposed) return snapshot;
      snapshot = normalizeStats({ ...snapshot, ...nextStats });
      if (openState) renderBody();
      return snapshot;
    },
    getSnapshot: () => ({
      ...snapshot, perPass: snapshot.perPass.map((p) => ({ ...p })),
      clusteredLightStats: snapshot.clusteredLightStats ? { ...snapshot.clusteredLightStats } : null,
      thermalBudget: snapshot.thermalBudget ? { ...snapshot.thermalBudget } : null,
    }),
    getElement: () => rootEl,
    dispose() {
      if (disposed) return;
      disposed = true; openState = false; windowObject?.removeEventListener?.('keydown', onKeyDown);
      frame?.dispose?.(); frame = null; rootEl = null; bodyEl = null;
    },
  };
}
