// FtNetworkInspectorPanel.js — 统一 FtPanelFrame 风格网络同步与 UE 房间服复制诊断面板（<=260L · 0 innerHTML · 0 Emoji · 4 轮 +0/+0）。
// 兼容 ft.net.debug-snapshot/v1 与 ft.net.room-server-snapshot/v1：RTT 曲线、CSP 回滚、弱网仿真、房间服 Tick/NetRole/Delta 省流/RPC 日志。

import { getActiveFtUiTheme, injectFtUiTokens, subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtSegmentedGroup } from './ui-core/FtUiControls.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';
import {
  FT_NET_ROLE_META, FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA, getFtNetReplicationStyles,
  hasFtRoomServerPayload, normalizeFtRoomServerSnapshot, renderFtRoomReplicationView,
} from './FtNetRoomReplicationView.js';

export { FT_NET_ROLE_META, FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA, normalizeFtRoomServerSnapshot };
export const FT_NET_DEBUG_SNAPSHOT_SCHEMA = 'ft.net.debug-snapshot/v1';
const STYLE_ID = 'ft-network-inspector-panel-v2-style';
const MAX_RTT_SAMPLES = 48;

export const FT_NET_SIM_PROFILES = Object.freeze([
  Object.freeze({ id: 'none', label: '0ms', latencyMs: 0, jitterMs: 0, packetLossPct: 0 }),
  Object.freeze({ id: 'wan_60', label: '60ms', latencyMs: 60, jitterMs: 12, packetLossPct: 0 }),
  Object.freeze({ id: 'poor_150_5', label: '150ms+5%', latencyMs: 150, jitterMs: 30, packetLossPct: 5 }),
]);

export const FT_NET_VIEW_MODES = Object.freeze([
  Object.freeze({ value: 'all', label: '总览' }),
  Object.freeze({ value: 'link', label: '链路' }),
  Object.freeze({ value: 'replication', label: 'UE 复制' }),
]);

function toNonNegative(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : fallback;
}

export function normalizeFtNetDebugSnapshot(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const rawTransport = String(source.transport ?? source.transportMode ?? source.protocol ?? source.serverMode ?? 'Loopback');
  const rawConn = String(source.connectionState ?? source.state ?? 'disconnected').toLowerCase();
  return {
    schema: String(source.schema || source.$schema || FT_NET_DEBUG_SNAPSHOT_SCHEMA),
    transport: rawTransport,
    connectionState: rawConn,
    lobbyState: String(source.lobbyState ?? source.roomState ?? 'Idle'),
    peerCount: Math.round(toNonNegative(source.peerCount ?? source.playerCount ?? source.onlineClients, 0)),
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
  styleEl.textContent = getFtNetReplicationStyles();
  (doc.head || doc.documentElement)?.appendChild?.(styleEl);
}

/** 创建统一 FtPanelFrame 风格的网络同步与 UE 房间服复制诊断面板（4 轮 +0/+0，0 innerHTML，0 Emoji，3 主题同步）。 */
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
  let openState = Boolean(initiallyOpen), disposed = false;
  let snapshot = normalizeFtNetDebugSnapshot({}), roomSnapshot = normalizeFtRoomServerSnapshot({});
  let hasRoomSnapshot = false, activeSimId = 'none', viewMode = 'all', roleFilter = 'ALL';
  const rttHistory = [];
  let frame = null, bodyWrap = null, linkHost = null, simSec = null, roomHost = null, rttCanvas = null;
  let viewGroup = null, simGroup = null, unsubscribeTheme = null;
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);

  function drawRttSparkline() {
    if (!rttCanvas || typeof rttCanvas.getContext !== 'function') return;
    const ctx = rttCanvas.getContext('2d');
    if (!ctx) return;
    const theme = getActiveFtUiTheme(windowObject, doc);
    const width = rttCanvas.width || 292, height = rttCanvas.height || 68;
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
      const x = startX + index * stepX, y = toY(ms);
      if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = theme.accentHi; ctx.lineWidth = 1.8; ctx.stroke();
    ctx.lineTo(width, height - 4); ctx.lineTo(startX, height - 4); ctx.closePath();
    ctx.fillStyle = theme.accentBg; ctx.fill();
  }

  function renderPanelContent() {
    if (disposed || !linkHost || !roomHost || !doc) return;
    const showLink = viewMode !== 'replication';
    const showRoom = viewMode === 'replication' || (viewMode === 'all' && hasRoomSnapshot);
    if (linkHost.style) linkHost.style.display = showLink ? 'flex' : 'none';
    if (simSec?.style) simSec.style.display = showLink ? 'flex' : 'none';
    if (roomHost.style) roomHost.style.display = showRoom || viewMode === 'all' ? 'flex' : 'none';

    if (showLink) {
      clearDomChildren(linkHost);
      const dotClass = snapshot.connectionState === 'connected' ? 'ft-net-dot ok' : (snapshot.connectionState.includes('connect') ? 'ft-net-dot warn' : 'ft-net-dot err');
      const rttClass = snapshot.rttMs >= 140 ? 'ft-net-kv err' : (snapshot.rttMs >= 60 ? 'ft-net-kv warn' : 'ft-net-kv ok');
      const avgRtt = rttHistory.length > 0 ? rttHistory.reduce((sum, v) => sum + v, 0) / rttHistory.length : snapshot.rttMs;
      const maxRtt = rttHistory.length > 0 ? Math.max(...rttHistory) : snapshot.rttMs;
      rttCanvas = el('canvas', { className: 'ft-net-canvas', width: 292, height: 68, dataset: { netRttCanvas: '1' } });
      linkHost.append(
        el('div', { className: 'ft-net-sec', dataset: { netSection: 'connection' } },
          el('div', { className: 'ft-net-conn' },
            el('span', { className: 'ft-net-pill', dataset: { netTransport: snapshot.transport } }, el('i', { className: dotClass }), `${snapshot.transport} · ${snapshot.connectionState}`),
            el('span', { className: 'ft-net-muted' }, `${snapshot.lobbyState} (${snapshot.peerCount} 人)`),
          ),
        ),
        el('div', { className: 'ft-net-sec', dataset: { netSection: 'rttChart' } },
          el('div', { className: 'ft-net-st' }, el('span', {}, 'RTT 延迟曲线'), el('span', { className: 'ft-net-muted' }, `均 ${avgRtt.toFixed(0)} / 峰 ${maxRtt.toFixed(0)} ms`)),
          rttCanvas,
        ),
        el('div', { className: 'ft-net-grid' },
          el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'rttMs' } }, el('span', { className: 'ft-net-kl' }, '实时 RTT'), el('span', { className: rttClass }, `${snapshot.rttMs.toFixed(1)} ms`)),
          el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'packetLossPct' } }, el('span', { className: 'ft-net-kl' }, '丢包率'), el('span', { className: snapshot.packetLossPct >= 3 ? 'ft-net-kv err' : 'ft-net-kv' }, `${snapshot.packetLossPct.toFixed(1)} %`)),
          el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'txKbps' } }, el('span', { className: 'ft-net-kl' }, '上行带宽'), el('span', { className: 'ft-net-kv' }, `${snapshot.txKbps.toFixed(1)} KB/s`)),
          el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'rxKbps' } }, el('span', { className: 'ft-net-kl' }, '下行带宽'), el('span', { className: 'ft-net-kv' }, `${snapshot.rxKbps.toFixed(1)} KB/s`)),
          el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'reconcileCount' } }, el('span', { className: 'ft-net-kl' }, 'CSP 回滚纠偏'), el('span', { className: 'ft-net-kv' }, `${snapshot.reconcileCount} 次`)),
          el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'pendingInputCount' } }, el('span', { className: 'ft-net-kl' }, '待确认输入'), el('span', { className: 'ft-net-kv' }, `${snapshot.pendingInputCount} (ack #${snapshot.lastAckSeq})`)),
        ),
      );
      drawRttSparkline();
    }

    if (showRoom) {
      renderFtRoomReplicationView({
        doc, host: roomHost, snapshot: roomSnapshot, roleFilter,
        onRoleFilterChange: (nextRole) => { roleFilter = nextRole; renderPanelContent(); },
      });
    } else if (viewMode === 'all') {
      clearDomChildren(roomHost);
      roomHost.appendChild(el('div', { className: 'ft-net-sec', dataset: { netSection: 'roomStandby' } },
        el('div', { className: 'ft-net-st' }, el('span', {}, 'UE 房间服复制待命'), el('span', { className: 'ft-net-muted' }, 'room-server-snapshot/v1')),
      ));
    }
  }

  function applySimProfile(profileId, emit = true) {
    const profile = FT_NET_SIM_PROFILES.find((item) => item.id === profileId) || FT_NET_SIM_PROFILES[0];
    activeSimId = profile.id;
    simGroup?.setValue(activeSimId);
    if (emit) { netChannel?.setSimulationProfile?.({ ...profile }); onSimProfileChange?.({ ...profile }); }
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
      onReset: () => { viewMode = 'all'; roleFilter = 'ALL'; viewGroup?.setValue('all'); applySimProfile('none', true); renderPanelContent(); },
      onClose: () => { openState = false; syncOpenClass(); onOpenChange?.(false); },
    });
    if (frame.root?.dataset) frame.root.dataset.ftNetworkInspectorPanel = '1';
    bodyWrap = el('div', { className: 'ft-net-body' });
    viewGroup = createFtSegmentedGroup({
      doc, fieldKey: 'netViewMode', value: viewMode, options: FT_NET_VIEW_MODES,
      onChange: (nextMode) => { viewMode = nextMode; renderPanelContent(); },
    });
    linkHost = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } });
    roomHost = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } });
    simGroup = createFtSegmentedGroup({
      doc, fieldKey: 'netSimProfile', value: activeSimId,
      options: FT_NET_SIM_PROFILES.map((p) => ({ value: p.id, label: p.label })),
      onChange: (nextId) => applySimProfile(nextId, true),
    });
    simSec = el('div', { className: 'ft-net-sec', dataset: { netSection: 'simulation' } },
      el('div', { className: 'ft-net-st' }, el('span', {}, '弱网延迟仿真压测'), el('span', { className: 'ft-net-muted' }, '一键注入')),
      simGroup.element,
    );
    bodyWrap.append(viewGroup.element, linkHost, simSec, roomHost);
    frame.body.appendChild(bodyWrap);
    unsubscribeTheme = subscribeFtUiTheme(() => { if (!disposed) drawRttSparkline(); });
    syncOpenClass();
    renderPanelContent();
  }

  function applyLinkTelemetry(raw) {
    snapshot = normalizeFtNetDebugSnapshot(raw);
    if (snapshot.rttHistoryMs && snapshot.rttHistoryMs.length > 0) {
      rttHistory.length = 0;
      rttHistory.push(...snapshot.rttHistoryMs.slice(-MAX_RTT_SAMPLES));
    } else {
      rttHistory.push(snapshot.rttMs);
      if (rttHistory.length > MAX_RTT_SAMPLES) rttHistory.shift();
    }
  }

  return {
    get root() { return frame?.root || null; },
    get frame() { return frame; },
    open() { if (disposed) return false; openState = true; syncOpenClass(); renderPanelContent(); onOpenChange?.(true); return true; },
    close() { if (disposed) return false; openState = false; syncOpenClass(); onOpenChange?.(false); return false; },
    toggle() { return openState ? this.close() : this.open(); },
    isOpen: () => openState,
    updateRoomServerSnapshot(next) {
      roomSnapshot = normalizeFtRoomServerSnapshot(next); hasRoomSnapshot = true;
      if (next && (next.rttMs !== undefined || next.pingMs !== undefined || Array.isArray(next.rttHistoryMs))) applyLinkTelemetry(next);
      renderPanelContent(); return roomSnapshot;
    },
    updateNetSnapshot(next) {
      const isPureRoom = next && (next.schema === FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA || next.$schema === FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA) && next.rttMs === undefined && !Array.isArray(next.rttHistoryMs);
      if (!isPureRoom) applyLinkTelemetry(next);
      if (hasFtRoomServerPayload(next)) { roomSnapshot = normalizeFtRoomServerSnapshot(next); hasRoomSnapshot = true; }
      renderPanelContent(); return isPureRoom ? roomSnapshot : snapshot;
    },
    updateSnapshot(next) { return this.updateNetSnapshot(next); },
    setViewMode(nextMode) { if (FT_NET_VIEW_MODES.some((m) => m.value === nextMode)) { viewMode = nextMode; viewGroup?.setValue(viewMode); renderPanelContent(); } return viewMode; },
    getViewMode: () => viewMode,
    setRoleFilter(nextRole) { roleFilter = String(nextRole || 'ALL'); renderPanelContent(); return roleFilter; },
    setSimProfile: (profileId) => applySimProfile(profileId, true),
    getSimProfile: () => ({ ...(FT_NET_SIM_PROFILES.find((p) => p.id === activeSimId) || FT_NET_SIM_PROFILES[0]) }),
    getRttHistory: () => [...rttHistory],
    getRoomServerSnapshot: () => roomSnapshot,
    getState: () => ({ open: openState, simProfileId: activeSimId, viewMode, roleFilter, hasRoomSnapshot, snapshot, roomSnapshot, rttSamples: rttHistory.length }),
    dispose() { if (disposed) return; disposed = true; unsubscribeTheme?.(); unsubscribeTheme = null; frame?.dispose?.(); frame = null; bodyWrap = null; linkHost = null; simSec = null; roomHost = null; rttCanvas = null; },
  };
}
