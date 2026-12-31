// FtNetworkInspectorPanel.js — 统一 FtPanelFrame 风格网络同步诊断面板（<=260L · 0 innerHTML · 0 Emoji · 4 轮 +0/+0）。
// 消费 ft.net.debug-snapshot/v1：连接态、RTT 迷你曲线、丢包率、上下行带宽、CSP 回滚统计与 3 档延迟仿真快捷压测。

import { getActiveFtUiTheme, injectFtUiTokens, subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtSegmentedGroup } from './ui-core/FtUiControls.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

export const FT_NET_DEBUG_SNAPSHOT_SCHEMA = 'ft.net.debug-snapshot/v1';
const STYLE_ID = 'ft-network-inspector-panel-v1-style';
const MAX_RTT_SAMPLES = 48;

export const FT_NET_SIM_PROFILES = Object.freeze([
  Object.freeze({ id: 'none', label: '0ms', latencyMs: 0, jitterMs: 0, packetLossPct: 0 }),
  Object.freeze({ id: 'wan_60', label: '60ms', latencyMs: 60, jitterMs: 12, packetLossPct: 0 }),
  Object.freeze({ id: 'poor_150_5', label: '150ms+5%', latencyMs: 150, jitterMs: 30, packetLossPct: 5 }),
]);

function toNonNegative(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : fallback;
}

export function normalizeFtNetDebugSnapshot(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const rawTransport = String(source.transport ?? source.transportMode ?? source.protocol ?? 'Loopback');
  const rawConn = String(source.connectionState ?? source.state ?? 'disconnected').toLowerCase();
  return {
    schema: String(source.schema || source.$schema || FT_NET_DEBUG_SNAPSHOT_SCHEMA),
    transport: rawTransport,
    connectionState: rawConn,
    lobbyState: String(source.lobbyState ?? source.roomState ?? 'Idle'),
    peerCount: Math.round(toNonNegative(source.peerCount ?? source.playerCount, 0)),
    rttMs: toNonNegative(source.rttMs ?? source.pingMs, 0),
    jitterMs: toNonNegative(source.jitterMs, 0),
    packetLossPct: Math.min(100, toNonNegative(source.packetLossPct ?? source.lossPct, 0)),
    txKbps: toNonNegative(source.txKbps ?? source.uplinkKbps ?? source.upKbps ?? source.uploadKbps, 0),
    rxKbps: toNonNegative(source.rxKbps ?? source.downlinkKbps ?? source.downKbps ?? source.downloadKbps, 0),
    reconcileCount: Math.round(toNonNegative(source.reconcileCount ?? source.rollbackCount, 0)),
    pendingInputCount: Math.round(toNonNegative(source.pendingInputCount ?? source.pendingInputs, 0)),
    lastAckSeq: Math.round(toNonNegative(source.lastAckSeq ?? source.ackSeq, 0)),
    correctionErrorMeters: toNonNegative(source.correctionErrorMeters ?? source.lastCorrectionError, 0),
    rttHistoryMs: Array.isArray(source.rttHistoryMs) ? source.rttHistoryMs.map((v) => toNonNegative(v, 0)).slice(-MAX_RTT_SAMPLES) : null,
  };
}

function injectNetStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const styleEl = doc.createElement('style');
  styleEl.id = STYLE_ID;
  styleEl.textContent = [
    '.ft-pframe.ft-net-win{top:52px;right:356px;width:324px;max-height:calc(100vh - 96px);z-index:var(--z-dock-panel,400);display:none;user-select:none;}',
    '.ft-pframe.ft-net-win.open{display:flex;}',
    '.ft-net-body{padding:8px 9px;display:flex;flex-direction:column;gap:7px;overflow-y:auto;}',
    '.ft-net-sec{padding:7px 8px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));display:flex;flex-direction:column;gap:5px;}',
    '.ft-net-st{display:flex;align-items:center;justify-content:space-between;font-size:10.2px;font-weight:700;color:var(--ft-gold,#C49B5C);letter-spacing:.25px;}',
    '.ft-net-conn{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--ft-text-1,#DED9CE);}',
    '.ft-net-pill{display:inline-flex;align-items:center;gap:5px;padding:2px 7px;border-radius:99px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.14));font:600 10px ui-monospace,Consolas,monospace;}',
    '.ft-net-dot{width:7px;height:7px;border-radius:99px;background:var(--ft-text-3,#6D6A63);display:inline-block;}',
    '.ft-net-dot.ok{background:var(--ft-play,#5A9478);}.ft-net-dot.warn{background:var(--ft-gold,#C49B5C);}.ft-net-dot.err{background:var(--ft-danger,#B65B52);}',
    '.ft-net-grid{display:grid;grid-template-columns:1fr 1fr;gap:5px;}',
    '.ft-net-kpi{padding:5px 7px;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));display:flex;flex-direction:column;gap:1px;}',
    '.ft-net-kl{font-size:9.8px;color:var(--ft-text-2,#9A968D);}.ft-net-kv{font:600 11.4px ui-monospace,Consolas,monospace;color:var(--ft-text-1,#DED9CE);font-variant-numeric:tabular-nums;}',
    '.ft-net-kv.ok{color:var(--ft-play-hi,#70AE90);}.ft-net-kv.warn{color:var(--ft-gold,#C49B5C);}.ft-net-kv.err{color:var(--ft-danger,#B65B52);}',
    '.ft-net-canvas{width:100%;height:74px;display:block;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));}',
    '.ft-net-muted{font-size:10.2px;color:var(--ft-text-2,#9A968D);}',
  ].join('\n');
  (doc.head || doc.documentElement)?.appendChild?.(styleEl);
}

/** 创建统一 FtPanelFrame 风格的网络同步诊断面板（4 轮 +0/+0，0 innerHTML，0 Emoji，3 主题同步）。 */
export function createFtNetworkInspectorPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null,
  panelId = 'ft_network_inspector',
  initiallyOpen = false,
  title = '网络同步诊断',
  netChannel = null,
  onSimProfileChange = null,
  onOpenChange = null,
} = {}) {
  let openState = Boolean(initiallyOpen);
  let disposed = false;
  let snapshot = normalizeFtNetDebugSnapshot({});
  let activeSimId = 'none';
  const rttHistory = [];
  let frame = null, bodyWrap = null, metricsHost = null, rttCanvas = null, simGroup = null, unsubscribeTheme = null;
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);

  function drawRttSparkline() {
    if (!rttCanvas || typeof rttCanvas.getContext !== 'function') return;
    const ctx = rttCanvas.getContext('2d');
    if (!ctx) return;
    const theme = getActiveFtUiTheme(windowObject, doc);
    const width = rttCanvas.width || 292;
    const height = rttCanvas.height || 74;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = theme.bg0;
    ctx.fillRect(0, 0, width, height);
    const peak = Math.max(160, ...rttHistory, snapshot.rttMs);
    const toY = (ms) => height - 8 - Math.min(1, ms / peak) * (height - 16);

    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    for (const refMs of [60, 150]) {
      const y = toY(refMs);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
    }
    if (rttHistory.length === 0) return;

    const stepX = width / Math.max(1, MAX_RTT_SAMPLES - 1);
    const startX = width - (rttHistory.length - 1) * stepX;
    ctx.beginPath();
    rttHistory.forEach((ms, index) => {
      const x = startX + index * stepX;
      const y = toY(ms);
      if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = theme.accentHi;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.lineTo(width, height - 4);
    ctx.lineTo(startX, height - 4);
    ctx.closePath();
    ctx.fillStyle = theme.accentBg;
    ctx.fill();
  }

  function resolveRttClass(rttMs) {
    if (rttMs >= 140) return 'ft-net-kv err';
    if (rttMs >= 60) return 'ft-net-kv warn';
    return 'ft-net-kv ok';
  }

  function renderMetrics() {
    if (disposed || !metricsHost || !doc) return;
    clearDomChildren(metricsHost);
    const dotClass = snapshot.connectionState === 'connected' ? 'ft-net-dot ok' : (snapshot.connectionState.includes('connect') ? 'ft-net-dot warn' : 'ft-net-dot err');
    const connSec = el('div', { className: 'ft-net-sec', dataset: { netSection: 'connection' } },
      el('div', { className: 'ft-net-conn' },
        el('span', { className: 'ft-net-pill', dataset: { netTransport: snapshot.transport } }, el('i', { className: dotClass }), `${snapshot.transport} · ${snapshot.connectionState}`),
        el('span', { className: 'ft-net-muted' }, `${snapshot.lobbyState} (${snapshot.peerCount} 人)`),
      ),
    );
    const avgRtt = rttHistory.length > 0 ? rttHistory.reduce((sum, v) => sum + v, 0) / rttHistory.length : snapshot.rttMs;
    const maxRtt = rttHistory.length > 0 ? Math.max(...rttHistory) : snapshot.rttMs;
    rttCanvas = el('canvas', { className: 'ft-net-canvas', width: 292, height: 74, dataset: { netRttCanvas: '1' } });
    const chartSec = el('div', { className: 'ft-net-sec', dataset: { netSection: 'rttChart' } },
      el('div', { className: 'ft-net-st' }, el('span', {}, 'RTT 延迟曲线'), el('span', { className: 'ft-net-muted' }, `均 ${avgRtt.toFixed(0)} / 峰 ${maxRtt.toFixed(0)} ms`)),
      rttCanvas,
    );
    const kpiGrid = el('div', { className: 'ft-net-grid' },
      el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'rttMs' } }, el('span', { className: 'ft-net-kl' }, '实时 RTT'), el('span', { className: resolveRttClass(snapshot.rttMs) }, `${snapshot.rttMs.toFixed(1)} ms`)),
      el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'packetLossPct' } }, el('span', { className: 'ft-net-kl' }, '丢包率'), el('span', { className: snapshot.packetLossPct >= 3 ? 'ft-net-kv err' : 'ft-net-kv' }, `${snapshot.packetLossPct.toFixed(1)} %`)),
      el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'txKbps' } }, el('span', { className: 'ft-net-kl' }, '上行带宽'), el('span', { className: 'ft-net-kv' }, `${snapshot.txKbps.toFixed(1)} KB/s`)),
      el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'rxKbps' } }, el('span', { className: 'ft-net-kl' }, '下行带宽'), el('span', { className: 'ft-net-kv' }, `${snapshot.rxKbps.toFixed(1)} KB/s`)),
      el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'reconcileCount' } }, el('span', { className: 'ft-net-kl' }, 'CSP 回滚纠偏'), el('span', { className: 'ft-net-kv' }, `${snapshot.reconcileCount} 次`)),
      el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'pendingInputCount' } }, el('span', { className: 'ft-net-kl' }, '待确认输入'), el('span', { className: 'ft-net-kv' }, `${snapshot.pendingInputCount} (ack #${snapshot.lastAckSeq})`)),
    );
    metricsHost.append(connSec, chartSec, kpiGrid);
    drawRttSparkline();
  }

  function applySimProfile(profileId, emit = true) {
    const profile = FT_NET_SIM_PROFILES.find((item) => item.id === profileId) || FT_NET_SIM_PROFILES[0];
    activeSimId = profile.id;
    simGroup?.setValue(activeSimId);
    if (emit) {
      netChannel?.setSimulationProfile?.({ ...profile });
      onSimProfileChange?.({ ...profile });
    }
    return { ...profile };
  }

  function syncOpenClass() {
    if (!frame?.root) return;
    frame.root.classList?.toggle?.('open', openState);
    if (frame.root.style) frame.root.style.display = openState ? 'flex' : 'none';
  }

  if (doc && container) {
    injectNetStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj: windowObject, windowManager, panelId, title, icon: 'radio', badge: 'NET',
      className: 'ft-net-win', minWidth: 308, minHeight: 220,
      onClose: () => { openState = false; syncOpenClass(); onOpenChange?.(false); },
    });
    if (frame.root?.dataset) frame.root.dataset.ftNetworkInspectorPanel = '1';
    bodyWrap = el('div', { className: 'ft-net-body' });
    metricsHost = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } });
    simGroup = createFtSegmentedGroup({
      doc, fieldKey: 'netSimProfile', value: activeSimId,
      options: FT_NET_SIM_PROFILES.map((p) => ({ value: p.id, label: p.label })),
      onChange: (nextId) => applySimProfile(nextId, true),
    });
    const simSec = el('div', { className: 'ft-net-sec', dataset: { netSection: 'simulation' } },
      el('div', { className: 'ft-net-st' }, el('span', {}, '弱网延迟仿真压测'), el('span', { className: 'ft-net-muted' }, '一键注入')),
      simGroup.element,
    );
    bodyWrap.append(metricsHost, simSec);
    frame.body.appendChild(bodyWrap);
    unsubscribeTheme = subscribeFtUiTheme(() => { if (!disposed) drawRttSparkline(); });
    syncOpenClass();
    renderMetrics();
  }

  return {
    get root() { return frame?.root || null; },
    get frame() { return frame; },
    open() { if (disposed) return false; openState = true; syncOpenClass(); renderMetrics(); onOpenChange?.(true); return true; },
    close() { if (disposed) return false; openState = false; syncOpenClass(); onOpenChange?.(false); return false; },
    toggle() { return openState ? this.close() : this.open(); },
    isOpen: () => openState,
    updateNetSnapshot(next) {
      snapshot = normalizeFtNetDebugSnapshot(next);
      if (snapshot.rttHistoryMs && snapshot.rttHistoryMs.length > 0) {
        rttHistory.length = 0;
        rttHistory.push(...snapshot.rttHistoryMs.slice(-MAX_RTT_SAMPLES));
      } else {
        rttHistory.push(snapshot.rttMs);
        if (rttHistory.length > MAX_RTT_SAMPLES) rttHistory.shift();
      }
      renderMetrics();
      return snapshot;
    },
    updateSnapshot(next) { return this.updateNetSnapshot(next); },
    setSimProfile: (profileId) => applySimProfile(profileId, true),
    getSimProfile: () => ({ ...(FT_NET_SIM_PROFILES.find((p) => p.id === activeSimId) || FT_NET_SIM_PROFILES[0]) }),
    getRttHistory: () => [...rttHistory],
    getState: () => ({ open: openState, simProfileId: activeSimId, snapshot, rttSamples: rttHistory.length }),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeTheme?.(); unsubscribeTheme = null;
      frame?.dispose?.(); frame = null; bodyWrap = null; metricsHost = null; rttCanvas = null;
    },
  };
}
