// FtQuickStatisticsPanel.js — Unity/UE 风格统一实时性能统计浮窗（FtPanelFrame 32px [▾][↺][×] + 3D Clustered 遥测 + 防窄列断字 · <=260L · 4轮 +0/+0）。

import { injectFtUiTokens } from '../ui-core/FtUiTokens.js';
import { createFtPanelFrame } from '../ui-core/FtPanelFrame.js';
import { clearDomChildren, createDomEl } from '../ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-quick-statistics-panel-v4-style';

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
    totalClusters,
    maxLightsPerCluster: Math.max(0, Math.round(Number(raw.maxLightsPerCluster) || 0)),
    totalLightRefs: Math.max(0, Math.round(Number(raw.totalLightRefs) || 0)),
    lightCount: Math.max(0, Math.round(Number(raw.lightCount) || 0)),
  };
}

function normalizeStats(raw = {}) {
  const fps = Math.max(0, Number(raw.fps) || 0);
  const frameMs = Number.isFinite(Number(raw.frameMs)) ? Number(raw.frameMs) : (fps > 0 ? 1000 / fps : 0);
  const cpuMs = Number.isFinite(Number(raw.cpuMs)) ? Number(raw.cpuMs) : 0;
  const gpuMs = Number.isFinite(Number(raw.gpuMs)) ? Number(raw.gpuMs) : 0;
  const gpuUtilPct = Number.isFinite(Number(raw.gpuUtilPct)) ? Math.max(0, Math.min(100, Math.round(Number(raw.gpuUtilPct)))) : null;
  const width = Math.max(0, Math.round(Number(raw.width) || 0));
  const height = Math.max(0, Math.round(Number(raw.height) || 0));
  const renderScale = Number.isFinite(Number(raw.renderScale)) ? Number(raw.renderScale) : 1;
  const drawCalls = Math.max(0, Math.round(Number(raw.drawCalls) || 0));
  const sourceTris = Math.max(0, Number(raw.sourceTris) || 0);
  const uniqueTris = Math.max(0, Number(raw.uniqueTris) || 0);
  const hwTris = Math.max(0, Number(raw.hwTris) || 0);
  const swTris = Math.max(0, Number(raw.swTris) || 0);
  const impostorCount = Math.max(0, Math.round(Number(raw.impostorCount) || 0));
  const cullChunk = Math.max(0, Math.round(Number(raw.cullChunk) || 0));
  const cullInst = Math.max(0, Math.round(Number(raw.cullInst) || 0));
  const cullClu = Math.max(0, Math.round(Number(raw.cullClu) || 0));
  const pagePoolPages = Math.max(0, Math.round(Number(raw.pagePoolPages) || 0));
  const pagePoolMb = Math.max(0, Number(raw.pagePoolMb) || 0);
  let passes = [];
  if (Array.isArray(raw.perPass)) {
    passes = raw.perPass.filter((p) => p && p.name).map((p) => ({ name: String(p.name), gpuMs: Math.max(0, Number(p.gpuMs ?? p.ms) || 0) }));
  } else if (raw.perPass && typeof raw.perPass === 'object') {
    passes = Object.entries(raw.perPass).map(([name, ms]) => ({ name, gpuMs: Math.max(0, Number(ms) || 0) }));
  }
  const clusteredLightStats = normalizeClusteredStats(raw.clusteredLightStats);
  return {
    fps: Number(fps.toFixed(1)), frameMs: Number(frameMs.toFixed(2)), cpuMs: Number(cpuMs.toFixed(2)), gpuMs: Number(gpuMs.toFixed(2)),
    gpuUtilPct, width, height, renderScale: Number(renderScale.toFixed(2)), drawCalls, sourceTris, uniqueTris, hwTris, swTris, impostorCount,
    cullChunk, cullInst, cullClu, pagePoolPages, pagePoolMb: Number(pagePoolMb.toFixed(1)), perPass: passes, clusteredLightStats,
  };
}

function injectStatsStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-pframe.ft-stat-panel{top:52px;right:12px;width:306px;max-height:calc(100vh - 110px);z-index:var(--z-dock-panel,400);display:none;user-select:none;}
.ft-pframe.ft-stat-panel.open{display:flex;}
.ft-stat-body{padding:8px 9px;display:flex;flex-direction:column;gap:6px;overflow-y:auto;overflow-x:hidden;}
.ft-stat-sec{padding:6px 8px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));display:flex;flex-direction:column;gap:3px;}
.ft-stat-st{font-size:10px;font-weight:700;color:var(--ft-gold,#C49B5C);text-transform:uppercase;letter-spacing:.3px;margin-bottom:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ft-stat-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;}
.ft-stat-k{color:var(--ft-text-2,#9A968D);font-size:10.6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex-shrink:0;}
.ft-stat-v{font:600 10.6px ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;color:var(--ft-text-1,#DED9CE);text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ft-stat-v.hi{color:var(--ft-play-hi,#70AE90);font-size:11.8px;}
.ft-stat-pass{display:flex;flex-direction:column;gap:2px;margin-top:2px;}
.ft-stat-bar-bg{height:4px;border-radius:99px;background:var(--ft-bg-0,#111214);overflow:hidden;}
.ft-stat-bar-fill{height:100%;border-radius:99px;background:linear-gradient(90deg,var(--ft-accent,#5A8FA3),var(--ft-play-hi,#70AE90));}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建统一 FtPanelFrame 实时性能统计浮动小窗（支持 3D Clustered 遥测、防中文断字、4 轮 +0/+0，0 Emoji）。 */
export function createFtQuickStatisticsPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null,
  panelId = 'ft_quick_statistics',
  initiallyOpen = false,
  enableHotkeyF11 = false,
  title = '实时性能统计 · Statistics',
  onOpenChange = null,
} = {}) {
  let openState = Boolean(initiallyOpen), disposed = false;
  let snapshot = normalizeStats({});
  let frame = null, rootEl = null, bodyEl = null;
  const el = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);

  function mkRow(label, value, hi = false, keyAttr = '') {
    return el('div', { className: 'ft-stat-row', dataset: keyAttr ? { statField: keyAttr } : {} },
      el('span', { className: 'ft-stat-k' }, label),
      el('span', { className: hi ? 'ft-stat-v hi' : 'ft-stat-v' }, value),
    );
  }

  function renderBody() {
    if (disposed || !bodyEl || !doc) return;
    clearDomChildren(bodyEl);
    const s = snapshot;
    const resStr = s.width > 0 && s.height > 0 ? `${s.width}×${s.height} · ${Math.round(s.renderScale * 100)}%` : `${Math.round(s.renderScale * 100)}%`;
    const gpuStr = s.gpuUtilPct !== null ? `${formatMs(s.gpuMs)} (${s.gpuUtilPct}%)` : formatMs(s.gpuMs);

    bodyEl.append(
      el('div', { className: 'ft-stat-sec', dataset: { statSection: 'timing' } },
        el('div', { className: 'ft-stat-st' }, 'Frame & Timing'),
        mkRow('FPS / 帧耗', `${s.fps.toFixed(1)} FPS (${s.frameMs.toFixed(2)} ms)`, true, 'fps'),
        mkRow('CPU / GPU', `${formatMs(s.cpuMs)} | ${gpuStr}`, false, 'cpu_gpu'),
        mkRow('分辨率与缩放', resStr, false, 'resolution'),
      ),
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

    const passSec = el('div', { className: 'ft-stat-sec', dataset: { statSection: 'perpass' } },
      el('div', { className: 'ft-stat-st' }, 'Per-Pass GPU 耗时'),
    );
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
    openState = next;
    rootEl?.classList?.toggle?.('open', openState);
    if (openState) renderBody();
    onOpenChange?.(openState);
    return openState;
  }

  const onKeyDown = (ev) => {
    if (disposed || !ev) return;
    if (enableHotkeyF11 && ev.key === 'F11') { ev.preventDefault?.(); setOpen(!openState); }
  };

  if (container && doc && typeof doc.createElement === 'function') {
    injectStatsStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj: windowObject, panelId, title, icon: 'sliders', shortcut: 'F11',
      className: `ft-stat-panel${openState ? ' open' : ''}`, windowManager, minWidth: 268, minHeight: 170, maxWidth: 440,
      onClose: () => setOpen(false),
    });
    rootEl = frame.root;
    if (rootEl?.dataset) rootEl.dataset.ftQuickStatistics = '1';
    rootEl?.setAttribute?.('role', 'region');
    rootEl?.setAttribute?.('aria-label', title);
    if (frame.closeBtn?.dataset) frame.closeBtn.dataset.ftStatClose = '1';
    bodyEl = el('div', { className: 'ft-stat-body' });
    frame.body.appendChild(bodyEl);
    renderBody();
  }

  windowObject?.addEventListener?.('keydown', onKeyDown);

  return {
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!openState),
    isOpen: () => openState,
    update(nextStats = {}) {
      if (disposed) return snapshot;
      snapshot = normalizeStats({ ...snapshot, ...nextStats });
      if (openState) renderBody();
      return snapshot;
    },
    getSnapshot: () => ({
      ...snapshot,
      perPass: snapshot.perPass.map((p) => ({ ...p })),
      clusteredLightStats: snapshot.clusteredLightStats ? { ...snapshot.clusteredLightStats } : null,
    }),
    getElement: () => rootEl,
    dispose() {
      if (disposed) return;
      disposed = true; openState = false;
      windowObject?.removeEventListener?.('keydown', onKeyDown);
      frame?.dispose?.();
      frame = null; rootEl = null; bodyEl = null;
    },
  };
}
