// FtNetRpcRouter.js — UE 风格类型化 RPC 路由（Server 所有权鉴权 + Client 定向 + NetMulticast AOI 广播 + reliable/unreliable + 防刷屏限流 · <=200L）。

export const FT_NET_RPC_TYPES = Object.freeze({
  SERVER: 'Server',
  CLIENT: 'Client',
  NET_MULTICAST: 'NetMulticast',
});

export const FT_NET_RPC_RELIABILITY = Object.freeze({
  RELIABLE: 'reliable',
  UNRELIABLE: 'unreliable',
});

const finiteOr = (value, fallback = 0) => { const n = Number(value); return Number.isFinite(n) ? n : fallback; };

/** 创建 UE 风格类型化 RPC 路由器（零 DOM/Three、零第三方依赖，日志与 FtNetworkInspectorPanel 1:1 对齐）。 */
export function createFtNetRpcRouter({
  getActor = null,
  getRelevantClientIds = null,
  onEmitRpcPacket = null,
  getServerTick = null,
  maxLogEntries = 48,
  defaultMaxCallsPerSecond = 20,
  defaultBurst = 6,
} = {}) {
  const maxLogs = Math.max(8, Math.min(256, Math.trunc(finiteOr(maxLogEntries, 48))));
  const defaultRate = Math.max(1, finiteOr(defaultMaxCallsPerSecond, 20));
  const defaultCap = Math.max(1, finiteOr(defaultBurst, 6));

  const registry = new Map(), rateBuckets = new Map(), rpcLogs = [];
  let rpcSeq = 0, totalCalls = 0, acceptedCalls = 0, unauthorizedBlockedCount = 0, rateLimitedCount = 0;
  let serverRpcCount = 0, clientRpcCount = 0, multicastRpcCount = 0;

  function appendLog({ rpcName, rpcType, actorNetId, senderClientId, recipients, reliable, status, reason, nowMs }) {
    const seq = ++rpcSeq;
    const throttled = status === 'rate_limited';
    const allowed = status === 'ok';
    rpcLogs.push({
      id: `rpc_${seq}`, seq, kind: rpcType, rpcType, method: rpcName, rpcName,
      actorId: String(actorNetId ?? '-'), actorNetId, senderId: senderClientId, senderClientId,
      recipients: [...recipients], reliable: Boolean(reliable), allowed, throttled, status, reason,
      tick: typeof getServerTick === 'function' ? getServerTick() : 0, timestampMs: Math.round(finiteOr(nowMs, 0)),
    });
    while (rpcLogs.length > maxLogs) rpcLogs.shift();
    return seq;
  }

  function consumeRateToken(clientId, rpcName, maxCallsPerSecond, burst, nowMs) {
    const key = `${clientId}::${rpcName}`;
    const rate = Math.max(1, finiteOr(maxCallsPerSecond, defaultRate));
    const capacity = Math.max(1, finiteOr(burst, defaultCap));
    let bucket = rateBuckets.get(key);
    if (!bucket) { bucket = { tokens: capacity, lastRefillMs: nowMs }; rateBuckets.set(key, bucket); }
    else {
      bucket.tokens = Math.min(capacity, bucket.tokens + Math.max(0, (nowMs - bucket.lastRefillMs) / 1000) * rate);
      bucket.lastRefillMs = nowMs;
    }
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  function registerRpc(rpcName, { type = FT_NET_RPC_TYPES.SERVER, reliable = true, maxCallsPerSecond = defaultRate, burst = defaultCap, handler = null, validateArgs = null } = {}) {
    const cleanName = String(rpcName || '').trim();
    if (!cleanName) throw new Error('registerRpc 需要有效 rpcName');
    const normalizedType = Object.values(FT_NET_RPC_TYPES).includes(type) ? type : FT_NET_RPC_TYPES.SERVER;
    const spec = {
      rpcName: cleanName, type: normalizedType, reliable: Boolean(reliable),
      reliability: reliable ? FT_NET_RPC_RELIABILITY.RELIABLE : FT_NET_RPC_RELIABILITY.UNRELIABLE,
      maxCallsPerSecond: Math.max(1, finiteOr(maxCallsPerSecond, defaultRate)),
      burst: Math.max(1, finiteOr(burst, defaultCap)),
      handler: typeof handler === 'function' ? handler : null,
      validateArgs: typeof validateArgs === 'function' ? validateArgs : null,
    };
    registry.set(cleanName, spec);
    return spec;
  }

  function invokeServerRpc({ rpcName, actorNetId, senderClientId, args = {}, nowMs = Date.now() } = {}) {
    totalCalls += 1; serverRpcCount += 1;
    const cleanName = String(rpcName || ''), sender = String(senderClientId || '');
    const spec = registry.get(cleanName);
    if (!spec || spec.type !== FT_NET_RPC_TYPES.SERVER) {
      appendLog({ rpcName: cleanName, rpcType: FT_NET_RPC_TYPES.SERVER, actorNetId, senderClientId: sender, recipients: ['server'], reliable: true, status: 'denied', reason: 'unknown_server_rpc', nowMs });
      return { ok: false, reason: 'unknown_server_rpc' };
    }
    if (!consumeRateToken(sender, cleanName, spec.maxCallsPerSecond, spec.burst, finiteOr(nowMs, 0))) {
      rateLimitedCount += 1;
      appendLog({ rpcName: cleanName, rpcType: spec.type, actorNetId, senderClientId: sender, recipients: ['server'], reliable: spec.reliable, status: 'rate_limited', reason: 'rate_limited', nowMs });
      return { ok: false, reason: 'rate_limited' };
    }
    const actor = typeof getActor === 'function' ? getActor(actorNetId) : null;
    if (!actor || !actor.ownerClientId || String(actor.ownerClientId) !== sender) {
      unauthorizedBlockedCount += 1;
      appendLog({ rpcName: cleanName, rpcType: spec.type, actorNetId, senderClientId: sender, recipients: ['server'], reliable: spec.reliable, status: 'denied', reason: 'unauthorized_not_owner', nowMs });
      return { ok: false, reason: 'unauthorized_not_owner', ownerClientId: actor?.ownerClientId ?? null, senderClientId: sender };
    }
    if (spec.validateArgs && spec.validateArgs(args) === false) {
      appendLog({ rpcName: cleanName, rpcType: spec.type, actorNetId, senderClientId: sender, recipients: ['server'], reliable: spec.reliable, status: 'denied', reason: 'invalid_args', nowMs });
      return { ok: false, reason: 'invalid_args' };
    }
    acceptedCalls += 1;
    const result = spec.handler ? spec.handler({ actor, actorNetId, senderClientId: sender, args, nowMs }) : undefined;
    const seq = appendLog({ rpcName: cleanName, rpcType: spec.type, actorNetId, senderClientId: sender, recipients: ['server'], reliable: spec.reliable, status: 'ok', reason: '', nowMs });
    return { ok: true, seq, result, reliable: spec.reliable };
  }

  function invokeClientRpc({ rpcName, actorNetId, targetClientId = null, args = {}, nowMs = Date.now() } = {}) {
    totalCalls += 1; clientRpcCount += 1;
    const cleanName = String(rpcName || ''), spec = registry.get(cleanName);
    if (!spec || spec.type !== FT_NET_RPC_TYPES.CLIENT) return { ok: false, reason: 'unknown_client_rpc' };
    const actor = typeof getActor === 'function' ? getActor(actorNetId) : null;
    const recipient = targetClientId ? String(targetClientId) : (actor?.ownerClientId ? String(actor.ownerClientId) : '');
    if (!recipient) return { ok: false, reason: 'missing_target_client' };
    acceptedCalls += 1;
    const seq = appendLog({ rpcName: cleanName, rpcType: spec.type, actorNetId, senderClientId: 'server', recipients: [recipient], reliable: spec.reliable, status: 'ok', reason: '', nowMs });
    const packet = { packetType: 'rpc', seq, rpcType: FT_NET_RPC_TYPES.CLIENT, rpcName: cleanName, actorNetId, reliable: spec.reliable, args, sentAtMs: Math.round(nowMs) };
    onEmitRpcPacket?.([recipient], packet);
    return { ok: true, seq, recipients: [recipient], packet };
  }

  function invokeMulticastRpc({ rpcName, actorNetId, args = {}, nowMs = Date.now(), explicitRecipients = null } = {}) {
    totalCalls += 1; multicastRpcCount += 1;
    const cleanName = String(rpcName || ''), spec = registry.get(cleanName);
    if (!spec || spec.type !== FT_NET_RPC_TYPES.NET_MULTICAST) return { ok: false, reason: 'unknown_multicast_rpc' };
    const recipients = Array.isArray(explicitRecipients)
      ? explicitRecipients.map(String)
      : (typeof getRelevantClientIds === 'function' ? getRelevantClientIds(actorNetId) : []);
    acceptedCalls += 1;
    const seq = appendLog({ rpcName: cleanName, rpcType: spec.type, actorNetId, senderClientId: 'server', recipients, reliable: spec.reliable, status: 'ok', reason: '', nowMs });
    const packet = { packetType: 'rpc', seq, rpcType: FT_NET_RPC_TYPES.NET_MULTICAST, rpcName: cleanName, actorNetId, reliable: spec.reliable, args, sentAtMs: Math.round(nowMs) };
    if (recipients.length > 0) onEmitRpcPacket?.(recipients, packet);
    return { ok: true, seq, recipients, packet };
  }

  function dispatchIncomingRpc(packet, localClientId = '') {
    if (!packet || packet.packetType !== 'rpc') return { ok: false, reason: 'not_rpc_packet' };
    const spec = registry.get(String(packet.rpcName || ''));
    if (!spec) return { ok: false, reason: 'unregistered_rpc' };
    const result = spec.handler ? spec.handler({ actorNetId: packet.actorNetId, localClientId, args: packet.args, packet }) : undefined;
    return { ok: true, rpcName: spec.rpcName, rpcType: packet.rpcType, result };
  }

  function getRpcStats() {
    return {
      registeredCount: registry.size, totalCalls, totalCount: totalCalls, acceptedCalls,
      unauthorizedBlockedCount, rejectedCount: unauthorizedBlockedCount,
      rateLimitedCount, throttledCount: rateLimitedCount,
      serverRpcCount, clientRpcCount, multicastRpcCount,
    };
  }

  return {
    registerRpc, invokeServerRpc, invokeClientRpc, invokeMulticastRpc, dispatchIncomingRpc, getRpcStats,
    getRecentRpcLogs: (limit = 20) => rpcLogs.slice(-Math.max(1, Math.trunc(finiteOr(limit, 20)))).map((e) => ({ ...e, recipients: [...e.recipients] })),
    resetRateLimits: () => rateBuckets.clear(),
    dispose() { registry.clear(); rateBuckets.clear(); rpcLogs.length = 0; },
  };
}
