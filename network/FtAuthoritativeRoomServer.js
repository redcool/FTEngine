// FtAuthoritativeRoomServer.js — 零依赖纯 JS UE 风格权威房间服务器（Node WebSocket 多人房 + 内存 Loopback 单人房、16B InputCommand、Delta 同步、RPC、中途加入与断线 1 帧重连 · <=300L）。

import { INPUT_COMMAND_BYTE_LENGTH, createInputCommand } from '../core/InputActionContract.js';
import { defaultFtPredictionStep } from './FtClientPredictionReconciler.js';
import { encodeInputCommand16B, decodeInputCommand16B, finiteOr } from './FtNetDeltaCodec.js';
import { FT_NET_ROLES, createFtNetReplicationGraph } from './FtNetReplicationGraph.js';
import { createFtNetRpcRouter } from './FtNetRpcRouter.js';
import { createFtNodeWebSocketServer } from './FtNodeWebSocketServer.js';

export { encodeInputCommand16B, decodeInputCommand16B };
export const FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA = 'ft.net.room-server-snapshot/v1';
export const FT_ROOM_WIRE_KINDS = Object.freeze({ DELTA_BINARY: 1, JSON_CONTROL: 2, INPUT_16B: 3 });

const TEXT_DECODER = new TextDecoder();
const TEXT_ENCODER = new TextEncoder();

function encodeWireEnvelope(kindByte, bodyBytes) {
  const out = new Uint8Array(1 + bodyBytes.byteLength);
  out[0] = kindByte & 0xff;
  out.set(bodyBytes, 1);
  return out;
}

function stripBinaryField(packet) {
  if (!packet || typeof packet !== 'object' || !('binary' in packet)) return packet;
  const { binary: _unused, ...rest } = packet;
  return rest;
}

/** 创建零依赖权威房间服务器（统一支持 Node.js WebSocket 多人房与内存 Loopback 单人/弱网仿真房）。 */
export function createFtAuthoritativeRoomServer({
  roomId = 'room_default',
  tickRateHz = 20,
  maxClients = 8,
  defaultNetCullDistance = 80,
  bandwidthBudgetBytesPerSec = 16384,
  reconnectGraceMs = 15000,
  retransmitWindowTicks = 4,
  maxMoveSpeed = 10.0,
  simulateActorStep = defaultFtPredictionStep,
  tokenSeed = 18401,
} = {}) {
  const hz = Math.max(20, Math.min(60, Math.trunc(finiteOr(tickRateHz, 20))));
  const fixedDt = 1 / hz;
  const maxClientCap = Math.max(1, Math.min(32, Math.trunc(finiteOr(maxClients, 8))));
  const graceMs = Math.max(500, finiteOr(reconnectGraceMs, 15000));
  const speedCap = Math.max(1, finiteOr(maxMoveSpeed, 10.0));

  const replicationGraph = createFtNetReplicationGraph({
    defaultNetCullDistance, defaultBandwidthBudgetBytesPerSec: bandwidthBudgetBytesPerSec,
    tickRateHz: hz, retransmitWindowTicks,
  });

  const sessions = new Map(), wsConnToClient = new Map();
  let nextActorNetId = 1, serverTick = 0, serverTimeMs = 0, tickAccumulatorSec = 0;
  let tokenCounter = Math.max(1, Math.trunc(finiteOr(tokenSeed, 18401)));
  let wsServer = null, tickTimer = null, disposed = false;

  const emitToClient = (session, packet, { reliable = true } = {}) => {
    if (!session || !session.connected) return false;
    if (typeof session.sendPacket === 'function') { session.sendPacket(packet, { reliable }); return true; }
    const isBinaryDelta = packet.binary && packet.binary.byteLength > 0 && packet.packetType === 'replication_delta';
    if (session.transportChannel) {
      const wire = isBinaryDelta
        ? encodeWireEnvelope(FT_ROOM_WIRE_KINDS.DELTA_BINARY, packet.binary)
        : encodeWireEnvelope(FT_ROOM_WIRE_KINDS.JSON_CONTROL, TEXT_ENCODER.encode(JSON.stringify(stripBinaryField(packet))));
      session.transportChannel.send(wire, { reliable });
      return true;
    }
    if (session.wsConn) {
      if (isBinaryDelta) session.wsConn.sendBinary(encodeWireEnvelope(FT_ROOM_WIRE_KINDS.DELTA_BINARY, packet.binary));
      else session.wsConn.sendText(JSON.stringify(stripBinaryField(packet)));
      return true;
    }
    return false;
  };

  const rpcRouter = createFtNetRpcRouter({
    getActor: (netId) => replicationGraph.getActor(netId),
    getRelevantClientIds: (netId) => replicationGraph.getRelevantClientIds(netId),
    getServerTick: () => serverTick,
    onEmitRpcPacket: (recipients, packet) => {
      for (const cid of recipients) emitToClient(sessions.get(cid), packet, { reliable: packet.reliable });
    },
  });

  function issueToken(clientId) {
    tokenCounter = (Math.imul(tokenCounter, 1664525) + 1013904223) >>> 0;
    return `ft_room_${roomId}_${clientId}_${tokenCounter.toString(16)}`;
  }

  function spawnActor({ name = '', className = 'FtReplicatedCharacter', ownerClientId = null, netCullDistance = defaultNetCullDistance, alwaysRelevant = false, netPriority = 1.0, props = {} } = {}) {
    const netId = nextActorNetId++;
    const initialProps = { pos: [0, 0, 0], yaw: 0, hp: 100, maxHp: 100, shield: 50, animState: 0, gasTagsMask: 0, ammo: 30, teamId: 1, score: 0, ...props };
    return replicationGraph.registerActor({ netId, name, className, ownerClientId, netCullDistance, alwaysRelevant, netPriority, props: initialProps });
  }

  function bindSessionTransport(session, transportChannel, wsConn) {
    if (transportChannel) {
      session.unsubTransport?.();
      session.transportChannel = transportChannel;
      session.unsubTransport = transportChannel.onMessage?.((payload) => handleWireMessage(session.clientId, payload, true)) || null;
    }
    if (wsConn) {
      session.wsConn = wsConn;
      wsConnToClient.set(wsConn.id, session.clientId);
    }
  }

  function joinClient({ clientId, displayName = '', spawnPos = [0, 0, 0], reconnectToken = null, sendPacket = null, transportChannel = null, wsConn = null, spawnActorForClient = true, nowMs = serverTimeMs } = {}) {
    if (disposed) return { ok: false, reason: 'disposed' };
    const cid = String(clientId || '').trim();
    if (!cid) return { ok: false, reason: 'invalid_client_id' };

    const existing = sessions.get(cid);
    if (existing) {
      if (!existing.connected) {
        if (!reconnectToken || reconnectToken !== existing.reconnectToken) return { ok: false, reason: 'invalid_reconnect_token' };
        if (existing.disconnectedAtMs !== null && (finiteOr(nowMs, serverTimeMs) - existing.disconnectedAtMs) > graceMs) {
          sessions.delete(cid);
          return { ok: false, reason: 'reconnect_grace_expired' };
        }
        existing.connected = true;
        existing.disconnectedAtMs = null;
        if (sendPacket) existing.sendPacket = sendPacket;
        bindSessionTransport(existing, transportChannel, wsConn);
        const actor = existing.actorNetId ? replicationGraph.getActor(existing.actorNetId) : null;
        if (actor) replicationGraph.updateClientObserver(cid, actor.x, actor.y, actor.z);
        const fullPacket = replicationGraph.buildClientDeltaPacket(cid, Math.max(1, serverTick), { ackInputSeq: existing.lastInputSeq, forceFull: true });
        emitToClient(existing, fullPacket, { reliable: true });
        return { ok: true, reconnected: true, clientId: cid, actorNetId: existing.actorNetId, reconnectToken: existing.reconnectToken, fullSnapshotPacket: fullPacket };
      }
      return { ok: true, reconnected: false, alreadyConnected: true, clientId: cid, actorNetId: existing.actorNetId, reconnectToken: existing.reconnectToken };
    }

    if (sessions.size >= maxClientCap) return { ok: false, reason: 'room_full', maxClients: maxClientCap };
    const token = issueToken(cid);
    const actor = spawnActorForClient ? spawnActor({ name: displayName || cid, ownerClientId: cid, props: { pos: spawnPos } }) : null;
    replicationGraph.registerClient(cid, { x: spawnPos[0] ?? 0, y: spawnPos[1] ?? 0, z: spawnPos[2] ?? 0 });
    const session = {
      clientId: cid, displayName: String(displayName || cid), reconnectToken: token, connected: true, disconnectedAtMs: null,
      actorNetId: actor ? actor.netId : null, lastInputSeq: 0, inputQueue: [], sendPacket, transportChannel: null, wsConn: null, unsubTransport: null,
    };
    bindSessionTransport(session, transportChannel, wsConn);
    sessions.set(cid, session);
    const fullPacket = replicationGraph.buildClientDeltaPacket(cid, Math.max(1, serverTick), { ackInputSeq: 0, forceFull: true });
    emitToClient(session, fullPacket, { reliable: true });
    return { ok: true, reconnected: false, lateJoin: serverTick > 0, clientId: cid, actorNetId: session.actorNetId, reconnectToken: token, fullSnapshotPacket: fullPacket };
  }

  function disconnectClient(clientId, nowMs = serverTimeMs) {
    const session = sessions.get(String(clientId || ''));
    if (!session) return false;
    session.connected = false;
    session.disconnectedAtMs = finiteOr(nowMs, serverTimeMs);
    if (session.wsConn) { wsConnToClient.delete(session.wsConn.id); session.wsConn = null; }
    session.unsubTransport?.(); session.unsubTransport = null;
    return true;
  }

  function submitInputCommand(clientId, rawInput) {
    const session = sessions.get(String(clientId || ''));
    if (!session || !session.connected) return false;
    const cmd = rawInput instanceof Uint8Array ? decodeInputCommand16B(rawInput) : createInputCommand(rawInput);
    if (cmd.seq > 0 && cmd.seq <= session.lastInputSeq) return false;
    session.inputQueue.push(cmd);
    if (session.inputQueue.length > 32) session.inputQueue.shift();
    return true;
  }

  function handleWireMessage(clientId, payload, isBinary) {
    if (isBinary) {
      const bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
      if (bytes.byteLength === INPUT_COMMAND_BYTE_LENGTH) { submitInputCommand(clientId, bytes); return; }
      if (bytes.byteLength >= 1 + INPUT_COMMAND_BYTE_LENGTH && bytes[0] === FT_ROOM_WIRE_KINDS.INPUT_16B) { submitInputCommand(clientId, bytes.subarray(1)); return; }
      if (bytes.byteLength > 1 && bytes[0] === FT_ROOM_WIRE_KINDS.JSON_CONTROL) { payload = TEXT_DECODER.decode(bytes.subarray(1)); } else return;
    }
    let msg;
    try { msg = typeof payload === 'string' ? JSON.parse(payload) : payload; } catch (err) { void err; return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ack') replicationGraph.ackClientPacket(clientId, msg.packetSeq);
    else if (msg.type === 'input') submitInputCommand(clientId, msg.command || msg);
    else if (msg.type === 'rpc') rpcRouter.invokeServerRpc({ rpcName: msg.rpcName, actorNetId: msg.actorNetId, senderClientId: clientId, args: msg.args, nowMs: serverTimeMs });
  }

  function stepTick(explicitNowMs = null, { autoAck = false } = {}) {
    if (disposed) return null;
    serverTick += 1;
    serverTimeMs = explicitNowMs !== null ? finiteOr(explicitNowMs, serverTimeMs + fixedDt * 1000) : Math.round((serverTimeMs + fixedDt * 1000) * 1000) / 1000;

    for (const [cid, session] of Array.from(sessions.entries())) {
      if (!session.connected && session.disconnectedAtMs !== null && (serverTimeMs - session.disconnectedAtMs) > graceMs) {
        if (session.actorNetId) replicationGraph.removeActor(session.actorNetId);
        replicationGraph.unregisterClient(cid);
        sessions.delete(cid);
        continue;
      }
      if (!session.connected || !session.actorNetId) continue;
      const actor = replicationGraph.getActor(session.actorNetId);
      if (!actor) continue;
      while (session.inputQueue.length > 0) {
        const cmd = session.inputQueue.shift();
        if (cmd.seq > session.lastInputSeq) session.lastInputSeq = cmd.seq;
        const speed = Math.min(speedCap, (cmd.actionBits & (1 << 9)) ? speedCap : speedCap * 0.6);
        const stepped = simulateActorStep({ x: actor.x, y: actor.y, z: actor.z, vx: 0, vy: 0, vz: 0, yaw: actor.props.yaw }, { moveX: cmd.moveX, moveZ: cmd.moveZ, speed, yaw: cmd.aimYawRadians }, fixedDt);
        replicationGraph.updateActorProps(actor.netId, { pos: [stepped.x, stepped.y, stepped.z], yaw: stepped.yaw }, serverTick);
        replicationGraph.updateClientObserver(cid, stepped.x, stepped.y, stepped.z);
      }
    }

    const packetsByClient = new Map();
    for (const session of sessions.values()) {
      if (!session.connected) continue;
      const pkt = replicationGraph.buildClientDeltaPacket(session.clientId, serverTick, { ackInputSeq: session.lastInputSeq, autoAck, dtSeconds: fixedDt });
      packetsByClient.set(session.clientId, pkt);
      if (!pkt.skippedEmpty) emitToClient(session, pkt, { reliable: false });
    }
    return { serverTick, serverTimeMs, packetsByClient };
  }

  function stepAccumulated(deltaSeconds, nowMs = null) {
    tickAccumulatorSec += Math.max(0, finiteOr(deltaSeconds, 0));
    let ticksRun = 0;
    while (tickAccumulatorSec >= fixedDt - 1e-6 && ticksRun < 8) { tickAccumulatorSec -= fixedDt; stepTick(nowMs); ticksRun += 1; }
    return ticksRun;
  }

  async function startWebSocketServer({ host = '127.0.0.1', port = 0, startLoop = false } = {}) {
    if (wsServer) return { host, port: wsServer.getPort(), url: `ws://${host}:${wsServer.getPort()}` };
    wsServer = createFtNodeWebSocketServer({
      host, port,
      onMessage: (conn, payload, isBinary) => {
        const boundCid = wsConnToClient.get(conn.id);
        if (!boundCid && !isBinary) {
          let msg;
          try { msg = JSON.parse(payload); } catch (err) { void err; return; }
          if (msg?.type === 'join') {
            const joined = joinClient({ clientId: msg.clientId, displayName: msg.displayName, spawnPos: msg.spawnPos, reconnectToken: msg.reconnectToken, wsConn: conn });
            conn.sendText(JSON.stringify({ packetType: 'join_ack', ...stripBinaryField(joined), fullSnapshotPacket: undefined }));
          }
          return;
        }
        if (boundCid) handleWireMessage(boundCid, payload, isBinary);
      },
      onClose: (conn) => { const cid = wsConnToClient.get(conn.id); if (cid) disconnectClient(cid, serverTimeMs); },
    });
    const info = await wsServer.start();
    if (startLoop) tickTimer = setInterval(() => stepTick(), Math.round(fixedDt * 1000));
    return info;
  }

  function getRoomServerSnapshot() {
    const rep = replicationGraph.getStats(), rpcStats = rpcRouter.getRpcStats(), ledgers = replicationGraph.listClients();
    const clientList = Array.from(sessions.values()).map((s) => {
      const l = ledgers.find((item) => item.clientId === s.clientId);
      return { clientId: s.clientId, connected: s.connected, actorNetId: s.actorNetId, lastAckSeq: l?.lastAckSeq ?? 0, lastInputSeq: s.lastInputSeq, lastSentBytes: l?.lastSentBytes ?? 0, culledCount: l?.lastCulledCount ?? 0, replicatedCount: l?.lastReplicatedCount ?? 0 };
    });
    const connectedCount = clientList.filter((c) => c.connected).length;
    const maxCulled = clientList.reduce((acc, c) => Math.max(acc, c.culledCount), rep.culledActors);
    const actorsList = replicationGraph.listActors().map((a) => ({
      id: `actor_${a.netId}`, netId: a.netId, name: a.name || `${a.className}#${a.netId}`, className: a.className,
      ownerClientId: a.ownerClientId, role: FT_NET_ROLES.AUTHORITY, netRole: FT_NET_ROLES.AUTHORITY,
      remoteRole: a.ownerClientId ? FT_NET_ROLES.AUTONOMOUS_PROXY : FT_NET_ROLES.SIMULATED_PROXY,
      x: Number(a.x.toFixed(2)), y: Number(a.y.toFixed(2)), z: Number(a.z.toFixed(2)), hp: a.props.hp ?? 0,
      dirtyPropsCount: a.lastDirtyFields?.length ?? 0, dirtyFields: [...(a.lastDirtyFields || [])],
      lastDeltaBytes: a.lastDeltaBytes ?? 0, culled: Boolean(a.lastCulled), netCullDistance: a.netCullDistance, priority: a.netPriority, netPriority: a.netPriority,
    }));
    const transportMode = wsServer ? 'websocket' : 'loopback';
    return {
      schema: FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA, roomId, transport: transportMode, serverMode: transportMode,
      connectionState: wsServer || connectedCount > 0 ? 'connected' : 'disconnected', lobbyState: connectedCount > 0 ? 'InMatch' : 'Waiting',
      tick: serverTick, tickRateHz: hz, serverTick, serverTimeMs, peerCount: connectedCount, onlineClients: connectedCount,
      connectedClients: connectedCount, disconnectedGraceCount: clientList.length - connectedCount, maxClients: maxClientCap,
      deltaSavingsPct: rep.deltaSavingsPct, fullBytes: rep.fullBytes, deltaBytes: rep.deltaBytes,
      deltaBytesSent: rep.totalDeltaBytesSent, fullBaselineBytes: rep.totalFullEquivalentBytes,
      culledActors: maxCulled, culledActorCount: maxCulled, replicatedActors: rep.replicatedActors, replicatedActorCount: rep.lastTickReplicatedCount,
      totalActors: rep.totalActors, totalActorCount: rep.totalActorCount, budgetUsedKbps: rep.budgetUsedKbps, budgetLimitKbps: rep.budgetLimitKbps,
      replication: { ...rep, culledActors: maxCulled }, actors: actorsList, clients: clientList, rpc: rpcStats, rpcStats, rpcLogs: rpcRouter.getRecentRpcLogs(24),
    };
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    if (tickTimer !== null) { clearInterval(tickTimer); tickTimer = null; }
    for (const session of sessions.values()) session.unsubTransport?.();
    sessions.clear(); wsConnToClient.clear();
    if (wsServer) { const srv = wsServer; wsServer = null; await srv.stop(); }
    rpcRouter.dispose(); replicationGraph.dispose();
  }

  return {
    roomId, tickRateHz: hz, fixedDt, replicationGraph, rpcRouter,
    spawnActor, joinClient, disconnectClient, submitInputCommand, stepTick, stepAccumulated,
    ackClientPacket: (cid, seq) => replicationGraph.ackClientPacket(cid, seq),
    startWebSocketServer, getRoomServerSnapshot, dispose,
    getServerTick: () => serverTick,
  };
}
