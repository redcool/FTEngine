// FtNetRoomReplicationView.js — UE 风格房间服权威状态同步视图与快照归一化器（<=280L · 0 innerHTML · 0 Emoji · 3 主题同步）。
// 消费 ft.net.room-server-snapshot/v1：房间服 Tick/在线数、NetRole 徽标、字段级 Delta 省流率、NetCullDistance 空间剔除与 RPC 日志。

import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

export const FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA = 'ft.net.room-server-snapshot/v1';

export const FT_NET_ROLE_META = Object.freeze({
  AUTHORITY: Object.freeze({ role: 'AUTHORITY', shortLabel: 'AUTH', label: '权威服务端', badgeClass: 'auth' }),
  AUTONOMOUS_PROXY: Object.freeze({ role: 'AUTONOMOUS_PROXY', shortLabel: 'AUTO', label: '自主代理', badgeClass: 'auto' }),
  SIMULATED_PROXY: Object.freeze({ role: 'SIMULATED_PROXY', shortLabel: 'SIM', label: '模拟代理', badgeClass: 'sim' }),
  NONE: Object.freeze({ role: 'NONE', shortLabel: 'NONE', label: '纯本地', badgeClass: 'none' }),
});

const ROLE_FILTER_OPTIONS = Object.freeze([
  Object.freeze({ id: 'ALL', label: '全部' }),
  Object.freeze({ id: 'AUTHORITY', label: 'AUTH' }),
  Object.freeze({ id: 'AUTONOMOUS_PROXY', label: 'AUTO' }),
  Object.freeze({ id: 'SIMULATED_PROXY', label: 'SIM' }),
]);

function toNonNeg(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : fallback;
}

export function normalizeFtNetRole(rawRole) {
  if (rawRole === 3) return 'AUTHORITY';
  if (rawRole === 2) return 'AUTONOMOUS_PROXY';
  if (rawRole === 1) return 'SIMULATED_PROXY';
  const token = String(rawRole ?? '').trim().replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase().replace(/[\s-]+/g, '_');
  if (token === 'AUTHORITY' || token === 'ROLE_AUTHORITY' || token === 'AUTH' || token === 'SERVER') return 'AUTHORITY';
  if (token === 'AUTONOMOUS_PROXY' || token === 'ROLE_AUTONOMOUS_PROXY' || token === 'AUTONOMOUS' || token === 'AUTO') return 'AUTONOMOUS_PROXY';
  if (token === 'SIMULATED_PROXY' || token === 'ROLE_SIMULATED_PROXY' || token === 'SIMULATED' || token === 'SIM') return 'SIMULATED_PROXY';
  return 'NONE';
}

function normalizeRpcKind(rawKind) {
  const token = String(rawKind ?? '').trim().toLowerCase();
  if (token.includes('multi') || token === 'mcast' || token === 'broadcast') return 'NetMulticast';
  if (token.includes('client') || token === 'cli') return 'Client';
  return 'Server';
}

export function hasFtRoomServerPayload(raw) {
  if (!raw || typeof raw !== 'object') return false;
  if (raw.schema === FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA || raw.$schema === FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA) return true;
  return Boolean(
    raw.roomServer || raw.replication || Array.isArray(raw.actors) || Array.isArray(raw.rpcLogs)
    || Array.isArray(raw.recentRpcs) || raw.deltaSavingsPct !== undefined || raw.culledActors !== undefined
    || raw.spatialCulledCount !== undefined || raw.serverTick !== undefined || raw.roleCounts,
  );
}

export function normalizeFtRoomServerSnapshot(raw = {}) {
  if (raw && typeof raw === 'object' && raw._ftRoomNormalized === true) return raw;
  const source = raw && typeof raw === 'object' ? raw : {};
  const room = source.roomServer && typeof source.roomServer === 'object' ? source.roomServer : {};
  const rep = source.replication && typeof source.replication === 'object' ? source.replication : {};
  const rpc = source.rpc && typeof source.rpc === 'object' ? source.rpc : {};
  const rawActors = Array.isArray(source.actors) ? source.actors : (Array.isArray(rep.actors) ? rep.actors : (Array.isArray(source.replicatedActorsList) ? source.replicatedActorsList : []));
  const tick = Math.round(toNonNeg(source.tick ?? source.serverTick ?? source.tickCount ?? room.tick ?? room.serverTick, 0));

  const actors = rawActors.slice(0, 64).map((entry, idx) => {
    const item = entry && typeof entry === 'object' ? entry : {};
    const dirtyFields = Array.isArray(item.dirtyFields) ? item.dirtyFields.map(String) : [];
    return {
      id: String(item.id ?? item.actorId ?? `actor_${idx}`),
      name: String(item.name ?? item.label ?? item.actorId ?? item.id ?? `Actor_${idx}`),
      className: String(item.className ?? item.type ?? 'ReplicatedActor'),
      netRole: normalizeFtNetRole(item.netRole ?? item.role),
      remoteRole: item.remoteRole ? normalizeFtNetRole(item.remoteRole) : '',
      ownerClientId: item.ownerClientId == null ? '' : String(item.ownerClientId),
      dirtyPropsCount: Math.round(toNonNeg(item.dirtyPropsCount ?? item.dirtyCount ?? dirtyFields.length, 0)),
      dirtyFields,
      lastDeltaBytes: Math.round(toNonNeg(item.lastDeltaBytes ?? item.deltaBytes ?? item.bytes, 0)),
      culled: Boolean(item.culled ?? item.isCulled),
      priority: toNonNeg(item.priority ?? item.netPriority, 1),
    };
  });

  const roleCounts = { AUTHORITY: 0, AUTONOMOUS_PROXY: 0, SIMULATED_PROXY: 0, NONE: 0 };
  if (actors.length > 0) {
    for (const actor of actors) roleCounts[actor.netRole] = (roleCounts[actor.netRole] || 0) + 1;
    if (roleCounts.AUTHORITY > 0 && roleCounts.AUTONOMOUS_PROXY === 0 && roleCounts.SIMULATED_PROXY === 0) {
      for (const actor of actors) {
        if (actor.remoteRole === 'AUTONOMOUS_PROXY' || actor.remoteRole === 'SIMULATED_PROXY') roleCounts[actor.remoteRole] += 1;
      }
    }
  } else {
    const rawCounts = source.roleCounts || rep.roleCounts || {};
    for (const [key, val] of Object.entries(rawCounts)) {
      const normalizedKey = normalizeFtNetRole(key);
      roleCounts[normalizedKey] += Math.round(toNonNeg(val, 0));
    }
  }

  const fullBytes = toNonNeg(rep.fullBytes ?? rep.rawBytes ?? rep.baselineBytes ?? source.fullBytes ?? source.uncompressedBytes, 0);
  const deltaBytes = toNonNeg(rep.deltaBytes ?? rep.sentBytes ?? rep.compressedBytes ?? source.deltaBytes, 0);
  const explicitSavings = rep.deltaSavingsPct ?? rep.savingsPct ?? source.deltaSavingsPct ?? source.deltaCompressionPct ?? source.bandwidthSavingsPct;
  const computedSavings = fullBytes > 0 ? ((fullBytes - deltaBytes) / fullBytes) * 100 : 0;
  const deltaSavingsPct = Math.min(100, Math.max(0, Number.isFinite(Number(explicitSavings)) ? Number(explicitSavings) : computedSavings));

  const totalActors = Math.round(toNonNeg(rep.totalActors ?? rep.actorCount ?? source.totalActors, actors.length || (roleCounts.AUTHORITY + roleCounts.AUTONOMOUS_PROXY + roleCounts.SIMULATED_PROXY + roleCounts.NONE)));
  const culledActors = Math.round(toNonNeg(rep.culledActors ?? rep.spatialCulledCount ?? rep.cullCount ?? source.culledActors ?? source.spatialCulledCount, actors.filter((a) => a.culled).length));
  const replicatedActors = Math.round(toNonNeg(rep.replicatedActors ?? rep.activeActors ?? rep.syncedActors ?? source.replicatedActors, Math.max(0, totalActors - culledActors)));

  const rawRpcList = Array.isArray(source.rpcLogs) ? source.rpcLogs : (Array.isArray(source.recentRpcs) ? source.recentRpcs : (Array.isArray(rpc.logs) ? rpc.logs : (Array.isArray(rpc.recent) ? rpc.recent : [])));
  const rpcLogs = rawRpcList.slice(-12).reverse().map((entry, idx) => {
    const item = entry && typeof entry === 'object' ? entry : {};
    const status = String(item.status ?? '').toLowerCase();
    const throttled = Boolean(item.throttled || status === 'throttled' || status === 'rate_limited');
    const allowed = item.allowed !== false && status !== 'denied' && status !== 'rejected' && !throttled;
    return {
      id: String(item.id ?? `rpc_${idx}`),
      kind: normalizeRpcKind(item.kind ?? item.type ?? item.direction),
      method: String(item.method ?? item.rpcName ?? item.name ?? 'UnnamedRpc'),
      actorId: String(item.actorId ?? item.targetId ?? '-'),
      senderId: String(item.senderId ?? item.clientId ?? 'server'),
      reliable: item.reliable !== false,
      allowed,
      throttled,
      tick: Math.round(toNonNeg(item.tick, tick)),
      reason: String(item.reason ?? ''),
    };
  });

  return {
    _ftRoomNormalized: true,
    schema: String(source.schema || source.$schema || FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA),
    roomId: String(source.roomId ?? room.roomId ?? room.id ?? 'ROOM_LOCAL'),
    serverMode: String(source.serverMode ?? source.mode ?? room.mode ?? source.transport ?? 'Loopback'),
    tick,
    tickRateHz: toNonNeg(source.tickRateHz ?? source.tickHz ?? room.tickRateHz ?? room.tickHz, 30),
    onlineClients: Math.round(toNonNeg(source.onlineClients ?? source.clientCount ?? source.connectedClients ?? room.onlineClients ?? (Array.isArray(source.clients) ? source.clients.length : undefined) ?? source.peerCount, 0)),
    maxClients: Math.round(toNonNeg(source.maxClients ?? room.maxClients ?? source.capacity, 8)),
    disconnectedGraceCount: Math.round(toNonNeg(source.disconnectedGraceCount ?? source.graceClients ?? room.disconnectedGraceCount, 0)),
    deltaSavingsPct,
    fullBytes,
    deltaBytes,
    totalActors,
    replicatedActors,
    culledActors,
    cullDistanceMeters: toNonNeg(rep.cullDistanceMeters ?? rep.netCullDistance ?? source.netCullDistance, 80),
    budgetUsedKbps: toNonNeg(rep.budgetUsedKbps ?? rep.usedBandwidthKbps ?? source.budgetUsedKbps, 0),
    budgetLimitKbps: toNonNeg(rep.budgetLimitKbps ?? rep.bandwidthBudgetKbps ?? source.budgetLimitKbps, 16),
    roleCounts,
    actors,
    rpcTotal: Math.round(toNonNeg(rpc.totalCount ?? source.rpcTotalCount ?? source.totalRpcs, rpcLogs.length)),
    rpcRejected: Math.round(toNonNeg(rpc.rejectedCount ?? rpc.deniedCount ?? source.rpcRejectedCount, rpcLogs.filter((r) => !r.allowed && !r.throttled).length)),
    rpcThrottled: Math.round(toNonNeg(rpc.throttledCount ?? source.rpcThrottledCount, rpcLogs.filter((r) => r.throttled).length)),
    rpcLogs,
  };
}

export function getFtNetReplicationStyles() {
  return [
    '.ft-pframe.ft-net-win{top:52px;right:356px;width:332px;max-height:calc(100vh - 96px);z-index:var(--z-dock-panel,400);display:none;user-select:none;}',
    '.ft-pframe.ft-net-win.open{display:flex;}',
    '.ft-net-body{padding:8px 9px;display:flex;flex-direction:column;gap:7px;overflow-y:auto;}',
    '.ft-net-sec{padding:7px 8px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));display:flex;flex-direction:column;gap:5px;}',
    '.ft-net-st{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10.2px;font-weight:700;color:var(--ft-gold,#C49B5C);letter-spacing:.25px;}',
    '.ft-net-conn{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--ft-text-1,#DED9CE);}',
    '.ft-net-pill{display:inline-flex;align-items:center;gap:5px;padding:2px 7px;border-radius:99px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.14));font:600 10px ui-monospace,Consolas,monospace;max-width:65%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.ft-net-dot{width:7px;height:7px;border-radius:99px;background:var(--ft-text-3,#6D6A63);display:inline-block;flex-shrink:0;}',
    '.ft-net-dot.ok{background:var(--ft-play,#5A9478);}.ft-net-dot.warn{background:var(--ft-gold,#C49B5C);}.ft-net-dot.err{background:var(--ft-danger,#B65B52);}',
    '.ft-net-grid{display:grid;grid-template-columns:1fr 1fr;gap:5px;}',
    '.ft-net-kpi{padding:5px 7px;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));display:flex;flex-direction:column;gap:1px;}',
    '.ft-net-kl{font-size:9.8px;color:var(--ft-text-2,#9A968D);}.ft-net-kv{font:600 11.2px ui-monospace,Consolas,monospace;color:var(--ft-text-1,#DED9CE);font-variant-numeric:tabular-nums;}',
    '.ft-net-kv.ok{color:var(--ft-play-hi,#70AE90);}.ft-net-kv.warn{color:var(--ft-gold,#C49B5C);}.ft-net-kv.err{color:var(--ft-danger,#B65B52);}',
    '.ft-net-canvas{width:100%;height:68px;display:block;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));}',
    '.ft-net-muted{font-size:10px;color:var(--ft-text-2,#9A968D);}',
    '.ft-net-bar-track{height:6px;width:100%;border-radius:99px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));overflow:hidden;}',
    '.ft-net-bar-fill{height:100%;border-radius:99px;background:var(--ft-play,#5A9478);transition:width 140ms ease;}',
    '.ft-net-bar-fill.warn{background:var(--ft-gold,#C49B5C);}.ft-net-bar-fill.low{background:var(--ft-text-3,#6D6A63);}',
    '.ft-net-chips{display:flex;align-items:center;gap:4px;flex-wrap:wrap;}',
    '.ft-net-chip{padding:1px 6px;border-radius:4px;font:600 9.6px ui-monospace,Consolas,monospace;border:1px solid var(--ft-border-subtle,rgba(222,217,206,.14));background:var(--ft-bg-0,#111214);color:var(--ft-text-2,#9A968D);cursor:pointer;}',
    '.ft-net-chip.active{background:var(--ft-accent-bg,rgba(78,136,154,.18));color:var(--ft-accent-hi,#86B9C9);border-color:var(--ft-accent,#4E889A);}',
    '.ft-net-list{display:flex;flex-direction:column;gap:4px;max-height:112px;overflow-y:auto;padding-right:2px;}',
    '.ft-net-row{display:flex;align-items:center;justify-content:space-between;gap:5px;padding:4px 6px;border-radius:4px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));font-size:10.2px;min-width:0;}',
    '.ft-net-row.culled{opacity:.58;}',
    '.ft-net-row-main{display:flex;align-items:center;gap:5px;min-width:0;flex:1;overflow:hidden;}',
    '.ft-net-row-name{color:var(--ft-text-1,#DED9CE);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.ft-net-row-meta{font:500 9.6px ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);white-space:nowrap;}',
    '.ft-net-badge{display:inline-flex;align-items:center;padding:1px 5px;border-radius:3px;font:700 9px ui-monospace,Consolas,monospace;letter-spacing:.2px;flex-shrink:0;border:1px solid transparent;}',
    '.ft-net-badge.auth{color:var(--ft-gold,#C49B5C);background:var(--ft-bg-2,#1E2126);border-color:var(--ft-gold,#C49B5C);}',
    '.ft-net-badge.auto{color:var(--ft-accent-hi,#86B9C9);background:var(--ft-accent-bg,rgba(78,136,154,.18));border-color:var(--ft-accent,#4E889A);}',
    '.ft-net-badge.sim{color:var(--ft-play-hi,#70AE90);background:var(--ft-bg-2,#1E2126);border-color:var(--ft-play,#5A9478);}',
    '.ft-net-badge.none{color:var(--ft-text-3,#6D6A63);background:var(--ft-bg-1,#17191C);border-color:var(--ft-border-subtle,rgba(222,217,206,.12));}',
    '.ft-net-badge.err{color:var(--ft-danger,#B65B52);background:var(--ft-bg-2,#1E2126);border-color:var(--ft-danger,#B65B52);}',
  ].join('\n');
}

export function renderFtRoomReplicationView({ doc, host, snapshot, roleFilter = 'ALL', onRoleFilterChange = null } = {}) {
  if (!doc || !host) return;
  clearDomChildren(host);
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);
  const data = normalizeFtRoomServerSnapshot(snapshot);

  const roomMeta = `${data.serverMode} · ${data.roomId}`;
  const onlineLabel = data.disconnectedGraceCount > 0
    ? `在线 ${data.onlineClients}/${data.maxClients} · 宽限 ${data.disconnectedGraceCount}`
    : `在线 ${data.onlineClients}/${data.maxClients}`;
  const roomSec = el('div', { className: 'ft-net-sec', dataset: { netSection: 'roomServer' } },
    el('div', { className: 'ft-net-st' }, el('span', {}, 'UE 房间服权威同步'), el('span', { className: 'ft-net-muted', dataset: { netRoomTick: '1' } }, `Tick #${data.tick} · ${data.tickRateHz} Hz`)),
    el('div', { className: 'ft-net-conn' },
      el('span', { className: 'ft-net-pill', dataset: { netRoomMode: data.serverMode } }, el('i', { className: data.onlineClients > 0 ? 'ft-net-dot ok' : 'ft-net-dot warn' }), roomMeta),
      el('span', { className: 'ft-net-muted', dataset: { netRoomOnline: '1' } }, onlineLabel),
    ),
  );

  const barCls = data.deltaSavingsPct >= 60 ? 'ft-net-bar-fill' : (data.deltaSavingsPct >= 30 ? 'ft-net-bar-fill warn' : 'ft-net-bar-fill low');
  const cullPct = data.totalActors > 0 ? ((data.culledActors / data.totalActors) * 100).toFixed(0) : '0';
  const deltaSec = el('div', { className: 'ft-net-sec', dataset: { netSection: 'deltaRelevancy' } },
    el('div', { className: 'ft-net-st' },
      el('span', {}, '字段级 Delta 省流'),
      el('span', { className: data.deltaSavingsPct >= 60 ? 'ft-net-kv ok' : 'ft-net-kv warn', dataset: { netDeltaSavings: '1' } }, `${data.deltaSavingsPct.toFixed(1)} %`),
    ),
    el('div', { className: 'ft-net-bar-track' }, el('div', { className: barCls, style: { width: `${data.deltaSavingsPct.toFixed(1)}%` }, dataset: { netDeltaBar: '1' } })),
    el('div', { className: 'ft-net-grid' },
      el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'spatialCull' } }, el('span', { className: 'ft-net-kl' }, `NetCull (${data.cullDistanceMeters}m)`), el('span', { className: 'ft-net-kv' }, `剔除 ${data.culledActors}/${data.totalActors} (${cullPct}%)`)),
      el('div', { className: 'ft-net-kpi', dataset: { netMetric: 'bandwidthBudget' } }, el('span', { className: 'ft-net-kl' }, '带宽预算'), el('span', { className: data.budgetUsedKbps > data.budgetLimitKbps ? 'ft-net-kv err' : 'ft-net-kv' }, `${data.budgetUsedKbps.toFixed(1)}/${data.budgetLimitKbps.toFixed(1)} KB/s`)),
    ),
  );

  const filterBar = el('div', { className: 'ft-net-chips', dataset: { netRoleFilters: '1' } }, ...ROLE_FILTER_OPTIONS.map((opt) => {
    const btn = el('button', { type: 'button', className: roleFilter === opt.id ? 'ft-net-chip active' : 'ft-net-chip', dataset: { netRoleFilter: opt.id } }, opt.label);
    btn.addEventListener('click', () => onRoleFilterChange?.(opt.id));
    return btn;
  }));
  const visibleActors = roleFilter === 'ALL' ? data.actors : data.actors.filter((a) => a.netRole === roleFilter || a.remoteRole === roleFilter);
  const actorRows = visibleActors.length > 0 ? visibleActors.map((actor) => {
    const meta = FT_NET_ROLE_META[actor.netRole] || FT_NET_ROLE_META.NONE;
    const remoteMeta = actor.remoteRole && actor.remoteRole !== actor.netRole ? FT_NET_ROLE_META[actor.remoteRole] : null;
    const rightMeta = actor.culled ? 'CULLED' : `${actor.dirtyPropsCount}脏 · ${actor.lastDeltaBytes}B`;
    return el('div', { className: actor.culled ? 'ft-net-row culled' : 'ft-net-row', dataset: { netActorId: actor.id, netActorRole: actor.netRole, netRemoteRole: actor.remoteRole || '' } },
      el('div', { className: 'ft-net-row-main' },
        el('span', { className: `ft-net-badge ${meta.badgeClass}`, title: meta.label }, meta.shortLabel),
        ...(remoteMeta ? [el('span', { className: `ft-net-badge ${remoteMeta.badgeClass}`, title: `远端 ${remoteMeta.label}` }, remoteMeta.shortLabel)] : []),
        el('span', { className: 'ft-net-row-name', title: `${actor.name} (${actor.className})` }, actor.name),
      ),
      el('span', { className: 'ft-net-row-meta' }, rightMeta),
    );
  }) : [el('div', { className: 'ft-net-muted' }, '当前筛选下无复制 Actor')];

  const actorSec = el('div', { className: 'ft-net-sec', dataset: { netSection: 'actorRoles' } },
    el('div', { className: 'ft-net-st' },
      el('span', {}, `复制 Actor (${data.replicatedActors}/${data.totalActors})`),
      el('span', { className: 'ft-net-muted' }, `AUTH ${data.roleCounts.AUTHORITY} · AUTO ${data.roleCounts.AUTONOMOUS_PROXY} · SIM ${data.roleCounts.SIMULATED_PROXY}`),
    ),
    filterBar,
    el('div', { className: 'ft-net-list', dataset: { netActorList: '1' } }, ...actorRows),
  );

  const rpcRows = data.rpcLogs.length > 0 ? data.rpcLogs.map((entry) => {
    const kindCode = entry.kind === 'NetMulticast' ? 'MCAST' : (entry.kind === 'Client' ? 'CLI' : 'SRV');
    const kindCls = entry.kind === 'NetMulticast' ? 'sim' : (entry.kind === 'Client' ? 'auto' : 'auth');
    const stateLabel = entry.throttled ? 'LIMIT' : (entry.allowed ? (entry.reliable ? 'REL' : 'UNREL') : 'DENIED');
    const stateCls = entry.allowed ? 'none' : 'err';
    return el('div', { className: 'ft-net-row', dataset: { netRpcKind: entry.kind, netRpcAllowed: entry.allowed ? '1' : '0' } },
      el('div', { className: 'ft-net-row-main' },
        el('span', { className: `ft-net-badge ${kindCls}` }, kindCode),
        el('span', { className: 'ft-net-row-name', title: `${entry.method} @ ${entry.actorId} (${entry.senderId})` }, `${entry.method} · ${entry.actorId}`),
      ),
      el('span', { className: `ft-net-badge ${stateCls}` }, stateLabel),
    );
  }) : [el('div', { className: 'ft-net-muted' }, '暂无 RPC 调用记录')];

  const rpcAlertText = data.rpcRejected > 0 || data.rpcThrottled > 0
    ? `拦截 ${data.rpcRejected} · 限流 ${data.rpcThrottled}`
    : `累计 ${data.rpcTotal} 次`;
  const rpcSec = el('div', { className: 'ft-net-sec', dataset: { netSection: 'rpcLog' } },
    el('div', { className: 'ft-net-st' },
      el('span', {}, '类型化 RPC 日志'),
      el('span', { className: data.rpcRejected > 0 ? 'ft-net-kv err' : 'ft-net-muted', dataset: { netRpcSummary: '1' } }, rpcAlertText),
    ),
    el('div', { className: 'ft-net-list', dataset: { netRpcList: '1' } }, ...rpcRows),
  );

  host.append(roomSec, deltaSec, actorSec, rpcSec);
}
