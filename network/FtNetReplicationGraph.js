// FtNetReplicationGraph.js — UE 风格复制图（FT_NET_ROLES + 字段级脏位 Delta 压缩 + NetCullDistance 空间相关性 + NetPriority 带宽预算调度 · 0 DOM/Three · <=260L）。

import { createAoiAndParallelWorldRouter } from './AoiAndParallelWorldRouter.js';
import {
  FT_NET_REPLICATION_MAGIC, FT_NET_REPLICATION_VERSION, PACKET_HEADER_BYTES, ACTOR_ENTRY_HEADER_BYTES,
  finiteOr, measurePropBytes, clonePropValue, isPropDirty,
  encodeReplicationDeltaBinary, decodeReplicationDeltaBinary,
} from './FtNetDeltaCodec.js';

export { FT_NET_REPLICATION_MAGIC, FT_NET_REPLICATION_VERSION };

export const FT_NET_ROLES = Object.freeze({
  NONE: 'None',
  SIMULATED_PROXY: 'SimulatedProxy',
  AUTONOMOUS_PROXY: 'AutonomousProxy',
  AUTHORITY: 'Authority',
});

export const DEFAULT_REPLICATED_CHARACTER_PROPS = Object.freeze([
  Object.freeze({ name: 'pos', type: 'vec3', epsilon: 0.01 }),
  Object.freeze({ name: 'yaw', type: 'i16', scale: 10000, epsilon: 0.005 }),
  Object.freeze({ name: 'hp', type: 'u16' }),
  Object.freeze({ name: 'maxHp', type: 'u16' }),
  Object.freeze({ name: 'shield', type: 'u16' }),
  Object.freeze({ name: 'animState', type: 'u8' }),
  Object.freeze({ name: 'gasTagsMask', type: 'u32' }),
  Object.freeze({ name: 'ammo', type: 'u16' }),
  Object.freeze({ name: 'teamId', type: 'u8' }),
  Object.freeze({ name: 'score', type: 'u32' }),
]);

export function resolveClientNetRole(actor, clientId) {
  if (!actor || actor.replicated === false) return FT_NET_ROLES.NONE;
  if (actor.ownerClientId && String(actor.ownerClientId) === String(clientId)) return FT_NET_ROLES.AUTONOMOUS_PROXY;
  return FT_NET_ROLES.SIMULATED_PROXY;
}

/** 创建 UE 风格复制图（支持角色分级、字段级脏位 Delta 压缩、NetCullDistance 空间剔除与带宽预算优先级调度）。 */
export function createFtNetReplicationGraph({
  defaultNetCullDistance = 80,
  defaultBandwidthBudgetBytesPerSec = 16384,
  tickRateHz = 20,
  retransmitWindowTicks = 4,
} = {}) {
  const defaultCullDist = Math.max(5, finiteOr(defaultNetCullDistance, 80));
  const defaultBps = Math.max(256, finiteOr(defaultBandwidthBudgetBytesPerSec, 16384));
  const tickDt = 1 / Math.max(1, finiteOr(tickRateHz, 20));
  const retryTicks = Math.max(1, Math.trunc(finiteOr(retransmitWindowTicks, 4)));
  const aoiRouter = createAoiAndParallelWorldRouter({ nearRadiusMeters: Math.min(35, defaultCullDist * 0.5), midRadiusMeters: defaultCullDist });

  const classesByName = new Map(), classesById = new Map(), actors = new Map(), clients = new Map();
  let nextClassId = 1, totalFullEquivalentBytes = 0, totalDeltaBytesSent = 0;
  let lastTickCulledCount = 0, lastTickReplicatedCount = 0, lastTickDeferredCount = 0, lastTickBytesSent = 0;

  function registerReplicatedClass(className, propSchemas = []) {
    const cleanName = String(className || '').trim();
    if (!cleanName) throw new Error('registerReplicatedClass 需要有效 className');
    if (propSchemas.length > 31) throw new Error(`属性数量超上限(<=31): ${cleanName}`);
    const existing = classesByName.get(cleanName);
    const classId = existing ? existing.classId : nextClassId++;
    const normalized = propSchemas.map((schema, bitIndex) => ({
      name: String(schema.name), type: String(schema.type || 'f32'),
      epsilon: schema.epsilon, scale: schema.scale, condition: String(schema.condition || 'always'), bitMask: (1 << bitIndex) >>> 0,
    }));
    const fullMask = normalized.reduce((acc, s) => (acc | s.bitMask) >>> 0, 0);
    const record = { classId, className: cleanName, props: normalized, fullMask };
    classesByName.set(cleanName, record);
    classesById.set(classId, record);
    return record;
  }

  registerReplicatedClass('FtReplicatedCharacter', DEFAULT_REPLICATED_CHARACTER_PROPS);

  function registerActor({ netId, name = '', className = 'FtReplicatedCharacter', ownerClientId = null, netCullDistance = defaultCullDist, alwaysRelevant = false, netPriority = 1.0, replicated = true, props = {} } = {}) {
    const id = Math.max(1, Math.trunc(finiteOr(netId, 0))) >>> 0;
    const classSchema = classesByName.get(String(className));
    if (!classSchema) throw new Error(`未注册的复制类: ${className}`);
    const normalizedProps = {};
    for (const s of classSchema.props) normalizedProps[s.name] = clonePropValue(s, props[s.name]);
    const pos = Array.isArray(normalizedProps.pos) ? normalizedProps.pos : [finiteOr(props.x, 0), finiteOr(props.y, 0), finiteOr(props.z, 0)];
    const actor = {
      netId: id, name: String(name || `${classSchema.className}#${id}`), classId: classSchema.classId, className: classSchema.className, schema: classSchema,
      ownerClientId: ownerClientId ? String(ownerClientId) : null, role: FT_NET_ROLES.AUTHORITY,
      netCullDistance: Math.max(0, finiteOr(netCullDistance, defaultCullDist)), alwaysRelevant: Boolean(alwaysRelevant),
      netPriority: Math.max(0.1, finiteOr(netPriority, 1.0)), replicated: Boolean(replicated),
      x: pos[0], y: pos[1], z: pos[2], props: normalizedProps, lastDirtyTick: 0,
      lastDirtyFields: [], lastDeltaBytes: 0, lastCulled: false,
    };
    actors.set(id, actor);
    aoiRouter.upsertWorldEntity({ netId: id, x: actor.x, y: actor.y, z: actor.z });
    return actor;
  }

  function updateActorProps(netId, patch = {}, currentTick = 0) {
    const actor = actors.get(Math.trunc(finiteOr(netId, 0)) >>> 0);
    if (!actor) return false;
    const changedFields = [];
    for (const s of actor.schema.props) {
      if (patch[s.name] === undefined) continue;
      const nextVal = clonePropValue(s, patch[s.name]);
      if (isPropDirty(s, actor.props[s.name], nextVal)) { actor.props[s.name] = nextVal; changedFields.push(s.name); }
    }
    if (Array.isArray(actor.props.pos)) { actor.x = actor.props.pos[0]; actor.y = actor.props.pos[1]; actor.z = actor.props.pos[2]; }
    else if (patch.x !== undefined || patch.y !== undefined || patch.z !== undefined) {
      actor.x = finiteOr(patch.x, actor.x); actor.y = finiteOr(patch.y, actor.y); actor.z = finiteOr(patch.z, actor.z);
    }
    if (changedFields.length > 0) {
      actor.lastDirtyTick = currentTick;
      actor.lastDirtyFields = changedFields;
      aoiRouter.upsertWorldEntity({ netId: actor.netId, x: actor.x, y: actor.y, z: actor.z });
    }
    return changedFields.length > 0;
  }

  function removeActor(netId) {
    const id = Math.trunc(finiteOr(netId, 0)) >>> 0;
    aoiRouter.removeWorldEntity(id);
    for (const ledger of clients.values()) { ledger.ackedProps.delete(id); ledger.relevantActors.delete(id); ledger.lastSentTickByActor.delete(id); }
    return actors.delete(id);
  }

  function registerClient(clientId, { x = 0, y = 0, z = 0, bandwidthBudgetBytesPerSec = defaultBps } = {}) {
    const cid = String(clientId || '').trim();
    if (!cid) throw new Error('registerClient 需要有效 clientId');
    const bps = Math.max(256, finiteOr(bandwidthBudgetBytesPerSec, defaultBps));
    const ledger = {
      clientId: cid, x: finiteOr(x, 0), y: finiteOr(y, 0), z: finiteOr(z, 0),
      bandwidthBps: bps, budgetBytes: 0, packetSeq: 0, lastAckSeq: 0,
      relevantActors: new Set(), ackedProps: new Map(), pendingPackets: new Map(), lastSentTickByActor: new Map(),
      lastSentBytes: 0, lastCulledCount: 0, lastReplicatedCount: 0,
    };
    clients.set(cid, ledger);
    aoiRouter.joinWorld({ peerId: cid, x: ledger.x, y: ledger.y, z: ledger.z });
    return ledger;
  }

  function updateClientObserver(clientId, x, y, z) {
    const ledger = clients.get(String(clientId));
    if (!ledger) return false;
    ledger.x = finiteOr(x, ledger.x); ledger.y = finiteOr(y, ledger.y); ledger.z = finiteOr(z, ledger.z);
    aoiRouter.updatePeerPosition(ledger.clientId, ledger.x, ledger.y, ledger.z);
    return true;
  }

  function unregisterClient(clientId) { const cid = String(clientId); aoiRouter.leaveWorld(cid); return clients.delete(cid); }
  function forceFullSnapshot(clientId) {
    const ledger = clients.get(String(clientId));
    if (!ledger) return false;
    ledger.ackedProps.clear(); ledger.pendingPackets.clear(); ledger.relevantActors.clear(); ledger.lastSentTickByActor.clear();
    return true;
  }

  function ackClientPacket(clientId, ackSeq) {
    const ledger = clients.get(String(clientId));
    if (!ledger) return false;
    const cleanSeq = Math.max(0, Math.trunc(finiteOr(ackSeq, 0)));
    if (cleanSeq <= ledger.lastAckSeq) return false;
    ledger.lastAckSeq = cleanSeq;
    const exact = ledger.pendingPackets.get(cleanSeq);
    if (exact) {
      for (const entry of exact.entries) {
        let map = ledger.ackedProps.get(entry.netId);
        if (!map) { map = {}; ledger.ackedProps.set(entry.netId, map); }
        Object.assign(map, entry.props);
      }
    }
    for (const seq of Array.from(ledger.pendingPackets.keys())) {
      if (seq <= cleanSeq) ledger.pendingPackets.delete(seq);
    }
    return true;
  }

  function getRelevantClientIds(actorNetId) {
    const actor = actors.get(Math.trunc(finiteOr(actorNetId, 0)) >>> 0);
    if (!actor || !actor.replicated) return [];
    const result = [];
    for (const ledger of clients.values()) {
      if (actor.alwaysRelevant || actor.ownerClientId === ledger.clientId || actor.netCullDistance <= 0) { result.push(ledger.clientId); continue; }
      if (Math.hypot(actor.x - ledger.x, actor.y - ledger.y, actor.z - ledger.z) <= actor.netCullDistance) result.push(ledger.clientId);
    }
    return result;
  }

  function buildClientDeltaPacket(clientId, serverTick = 1, { ackInputSeq = 0, forceFull = false, autoAck = false, dtSeconds = tickDt } = {}) {
    const ledger = clients.get(String(clientId));
    if (!ledger) throw new Error(`未注册客户端: ${clientId}`);
    if (forceFull) forceFullSnapshot(clientId);
    const tickBudget = Math.max(64, ledger.bandwidthBps * Math.max(0.005, finiteOr(dtSeconds, tickDt)));
    ledger.budgetBytes = Math.min(tickBudget * 1.5, ledger.budgetBytes + tickBudget);

    const baselineRefMap = new Map();
    for (const [netId, acked] of ledger.ackedProps.entries()) baselineRefMap.set(netId, { ...acked });
    for (const [seq, pending] of ledger.pendingPackets.entries()) {
      if (serverTick - pending.serverTick > retryTicks) { ledger.pendingPackets.delete(seq); continue; }
      for (const item of pending.entries) {
        const cur = baselineRefMap.get(item.netId) || {};
        Object.assign(cur, item.props);
        baselineRefMap.set(item.netId, cur);
      }
    }

    const candidates = [], culledActorIds = [];
    let culledCount = 0, fullEquivBytes = PACKET_HEADER_BYTES;
    for (const actor of actors.values()) {
      if (!actor.replicated) continue;
      const isOwner = actor.ownerClientId === ledger.clientId;
      const dist = Math.hypot(actor.x - ledger.x, actor.y - ledger.y, actor.z - ledger.z);
      const relevant = actor.alwaysRelevant || isOwner || actor.netCullDistance <= 0 || dist <= actor.netCullDistance;
      if (!relevant) {
        culledCount += 1; actor.lastCulled = true; actor.lastDeltaBytes = 0;
        if (ledger.relevantActors.delete(actor.netId)) { ledger.ackedProps.delete(actor.netId); culledActorIds.push(actor.netId); }
        continue;
      }
      actor.lastCulled = false;
      const newlyEntered = !ledger.relevantActors.has(actor.netId);
      const refProps = newlyEntered ? null : baselineRefMap.get(actor.netId);
      const isFull = forceFull || newlyEntered || !refProps;
      let dirtyMask = 0, deltaPropsBytes = 0, fullActorBytes = ACTOR_ENTRY_HEADER_BYTES;
      const changedProps = {}, dirtyNames = [];
      for (const s of actor.schema.props) {
        const val = actor.props[s.name];
        const sz = measurePropBytes(s, val);
        fullActorBytes += sz;
        if (s.condition === 'owner_only' && !isOwner) continue;
        if (s.condition === 'skip_owner' && isOwner) continue;
        if (s.condition === 'initial_only' && !isFull) continue;
        if (isFull || isPropDirty(s, refProps?.[s.name], val)) {
          dirtyMask = (dirtyMask | s.bitMask) >>> 0; deltaPropsBytes += sz; changedProps[s.name] = clonePropValue(s, val); dirtyNames.push(s.name);
        }
      }
      fullEquivBytes += fullActorBytes;
      if (dirtyMask === 0) { actor.lastDeltaBytes = 0; continue; }
      const staleness = Math.max(1, serverTick - (ledger.lastSentTickByActor.get(actor.netId) ?? (serverTick - 1)));
      const score = actor.netPriority * staleness * (isOwner ? 2.0 : 1.0) * (isFull ? 1.5 : 1.0) * (1 / (1 + dist * 0.02));
      candidates.push({ actor, role: resolveClientNetRole(actor, ledger.clientId), isFull, dirtyMask, changedProps, dirtyNames, entryBytes: ACTOR_ENTRY_HEADER_BYTES + deltaPropsBytes, score });
    }

    candidates.sort((a, b) => b.score - a.score || a.actor.netId - b.actor.netId);
    const selected = [];
    let payloadBytes = PACKET_HEADER_BYTES + 2 + culledActorIds.length * 4;
    let deferredCount = 0;
    for (const item of candidates) {
      if (!forceFull && selected.length > 0 && payloadBytes + item.entryBytes > ledger.budgetBytes) { deferredCount += 1; continue; }
      selected.push(item); payloadBytes += item.entryBytes;
      item.actor.lastDeltaBytes = item.entryBytes; item.actor.lastDirtyFields = item.dirtyNames;
      ledger.relevantActors.add(item.actor.netId); ledger.lastSentTickByActor.set(item.actor.netId, serverTick);
    }

    const skippedEmpty = selected.length === 0 && culledActorIds.length === 0;
    const actualBytes = skippedEmpty ? 0 : payloadBytes;
    ledger.packetSeq += skippedEmpty ? 0 : 1;
    const packetSeq = ledger.packetSeq;
    ledger.budgetBytes = Math.max(0, ledger.budgetBytes - actualBytes);
    ledger.lastSentBytes = actualBytes; ledger.lastCulledCount = culledCount; ledger.lastReplicatedCount = selected.length;
    totalFullEquivalentBytes += fullEquivBytes; totalDeltaBytesSent += actualBytes;
    lastTickCulledCount = culledCount; lastTickReplicatedCount = selected.length; lastTickDeferredCount = deferredCount; lastTickBytesSent = actualBytes;

    let binary = new Uint8Array(0);
    if (!skippedEmpty) {
      binary = encodeReplicationDeltaBinary({ byteLength: actualBytes, forceFull, serverTick, packetSeq, ackInputSeq, selected, culledActorIds });
      ledger.pendingPackets.set(packetSeq, { serverTick, entries: selected.map((it) => ({ netId: it.actor.netId, props: it.changedProps })) });
      if (autoAck) ackClientPacket(clientId, packetSeq);
    }

    return {
      packetType: 'replication_delta', clientId: ledger.clientId, serverTick, packetSeq, ackInputSeq,
      isFullBaseline: Boolean(forceFull), skippedEmpty, byteLength: actualBytes, fullBaselineBytes: fullEquivBytes,
      culledCount, deferredCount, culledActorIds, binary,
      actors: selected.map((it) => ({ netId: it.actor.netId, className: it.actor.className, role: it.role, isFull: it.isFull, dirtyMask: it.dirtyMask, props: it.changedProps })),
    };
  }

  function getStats() {
    const savingsPct = totalFullEquivalentBytes > 0 ? Number((Math.max(0, 1 - totalDeltaBytesSent / totalFullEquivalentBytes) * 100).toFixed(2)) : 0;
    const budgetUsedKbps = Number(((lastTickBytesSent / tickDt) / 1024).toFixed(2));
    const budgetLimitKbps = Number((defaultBps / 1024).toFixed(2));
    return {
      totalActorCount: actors.size, totalActors: actors.size, clientCount: clients.size,
      totalFullEquivalentBytes, fullBytes: totalFullEquivalentBytes,
      totalDeltaBytesSent, deltaBytes: totalDeltaBytesSent, deltaSavingsPct: savingsPct,
      lastTickCulledCount, culledActors: lastTickCulledCount,
      lastTickReplicatedCount, replicatedActors: lastTickReplicatedCount,
      lastTickDeferredCount, defaultNetCullDistance: defaultCullDist, cullDistanceMeters: defaultCullDist,
      budgetUsedKbps, budgetLimitKbps,
    };
  }

  return {
    registerReplicatedClass, registerActor, updateActorProps, removeActor,
    registerClient, updateClientObserver, unregisterClient, forceFullSnapshot, ackClientPacket,
    getRelevantClientIds, buildClientDeltaPacket,
    decodeDeltaPacket: (rawBytes) => decodeReplicationDeltaBinary(rawBytes, classesById),
    getStats,
    getActor: (netId) => actors.get(Math.trunc(finiteOr(netId, 0)) >>> 0) || null,
    listActors: () => Array.from(actors.values()),
    listClients: () => Array.from(clients.values()),
    dispose() { actors.clear(); clients.clear(); aoiRouter.reset?.(); },
  };
}
