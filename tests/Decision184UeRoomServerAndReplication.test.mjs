// Decision184UeRoomServerAndReplication.test.mjs — 决策 #184 Wave 1A UE 风格复制图 + 类型化 RPC + 权威房间服务器（Loopback 100ms+5%丢包 + 真 Node WebSocket）专项单测（<=240L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_NET_ROLES, resolveClientNetRole, createFtNetReplicationGraph,
  FT_NET_RPC_TYPES, createFtNetRpcRouter,
  FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA, FT_ROOM_WIRE_KINDS,
  encodeInputCommand16B, decodeInputCommand16B,
  createFtAuthoritativeRoomServer, createFtLoopbackNetPair,
} from '../network/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEXT_ENCODER = new TextEncoder();

function applyClientReplica(clientMap, decoded) {
  for (const actor of decoded.actors) {
    const cur = clientMap.get(actor.netId) || { netId: actor.netId, role: actor.role, props: {} };
    cur.role = actor.role; Object.assign(cur.props, actor.props); clientMap.set(actor.netId, cur);
  }
  for (const cid of decoded.culledActorIds) clientMap.delete(cid);
}

test('D184-01: 双客户端+1权威房间服在 100ms RTT + 5% 丢包下 Delta 省流 >=60%、NetCullDistance 剔除补全量与 16B InputCommand 权威步进', async () => {
  // 1. 16B InputCommand 二进制编解码往返校验
  const cmd16 = encodeInputCommand16B({ seq: 9, tick: 42, moveX: 0.75, moveZ: -0.5, aimYawRadians: 1.25, aimPitchRadians: -0.3, actionBits: (1 << 9) | (1 << 7) });
  assert.equal(cmd16.byteLength, 16);
  const dec16 = decodeInputCommand16B(cmd16);
  assert.equal(dec16.seq, 9); assert.equal(dec16.tick, 42);
  assert.ok(Math.abs(dec16.moveX - 0.75) < 0.02 && Math.abs(dec16.moveZ - (-0.5)) < 0.02);

  // 2. 搭建权威房 + 2 路弱网回环（50ms 单程 = 100ms RTT + 5% 丢包）+ 6 个静止环境实体 + 1 个可移动远距实体
  const room = createFtAuthoritativeRoomServer({ roomId: 'canyon_ws_01', tickRateHz: 20, defaultNetCullDistance: 60, bandwidthBudgetBytesPerSec: 16384 });
  const pairA = createFtLoopbackNetPair({ latencyMs: 50, jitterMs: 4, packetLossPct: 5, seed: 18401 });
  const pairB = createFtLoopbackNetPair({ latencyMs: 50, jitterMs: 4, packetLossPct: 5, seed: 18402 });
  pairA.connectBoth(); pairB.connectBoth();

  for (let i = 0; i < 6; i += 1) {
    room.spawnActor({ name: `Turret_${i}`, props: { pos: [5 + i * 3, 0, 5], hp: 100, ammo: 50 } });
  }
  const scoutActor = room.spawnActor({ name: 'FarScout', netCullDistance: 40, props: { pos: [120, 0, 0], hp: 85, score: 777 } });

  const replicaA = new Map(), replicaB = new Map();
  const bindClientRx = (pair, replicaMap) => pair.client.onMessage((wire) => {
    if (wire[0] === FT_ROOM_WIRE_KINDS.DELTA_BINARY) {
      const dec = room.replicationGraph.decodeDeltaPacket(wire.subarray(1));
      applyClientReplica(replicaMap, dec);
      const jsonBytes = TEXT_ENCODER.encode(JSON.stringify({ type: 'ack', packetSeq: dec.packetSeq }));
      const buf = new Uint8Array(1 + jsonBytes.byteLength);
      buf[0] = FT_ROOM_WIRE_KINDS.JSON_CONTROL; buf.set(jsonBytes, 1);
      pair.client.send(buf, { reliable: false });
    }
  });
  bindClientRx(pairA, replicaA); bindClientRx(pairB, replicaB);

  const joinA = room.joinClient({ clientId: 'player_A', spawnPos: [0, 0, 0], transportChannel: pairA.server });
  const joinB = room.joinClient({ clientId: 'player_B', spawnPos: [8, 0, 0], transportChannel: pairB.server });
  assert.equal(joinA.ok, true); assert.equal(joinB.ok, true);
  assert.equal(resolveClientNetRole(room.replicationGraph.getActor(joinA.actorNetId), 'player_A'), FT_NET_ROLES.AUTONOMOUS_PROXY);
  assert.equal(resolveClientNetRole(room.replicationGraph.getActor(joinA.actorNetId), 'player_B'), FT_NET_ROLES.SIMULATED_PROXY);
  assert.equal(resolveClientNetRole({ replicated: false }, 'player_A'), FT_NET_ROLES.NONE);

  // 推进 45 帧（2.25s）：player_A 持续上传 16B InputCommand 移动，player_B 仅间歇掉血，其余 6 台炮塔完全静止（0 B/帧）
  for (let tick = 1; tick <= 45; tick += 1) {
    const inp = encodeInputCommand16B({ seq: tick, tick, moveX: tick <= 30 ? 1 : 0, moveZ: 0, aimYawRadians: 0.4, actionBits: 1 << 9 });
    pairA.client.send(inp, { reliable: false });
    if (tick === 20) room.replicationGraph.updateActorProps(joinB.actorNetId, { hp: 72 }, tick);
    pairA.stepMs(50); pairB.stepMs(50);
    room.stepTick(tick * 50);
  }
  pairA.setSimulationProfile({ packetLossPct: 0 }); pairB.setSimulationProfile({ packetLossPct: 0 });
  for (let settle = 46; settle <= 54; settle += 1) { pairA.stepMs(50); pairB.stepMs(50); room.stepTick(settle * 50); }
  pairA.flushAll(); pairB.flushAll();

  const repStats = room.replicationGraph.getStats();
  assert.ok(repStats.deltaSavingsPct >= 60, `字段级 Delta 省流率必须 >= 60%，实际 ${repStats.deltaSavingsPct}%`);
  assert.ok(pairA.getLoopbackStats().droppedPackets + pairB.getLoopbackStats().droppedPackets >= 1, '应经历真实 5% 弱网丢包');
  assert.equal(replicaA.has(scoutActor.netId), false, '超出 NetCullDistance(40m) 的远距实体应对 player_A 剔除');
  assert.equal(replicaA.get(joinB.actorNetId)?.props.hp, 72, '5% 丢包下经未确认重传后应精确收敛至 hp=72');
  assert.equal(replicaA.get(joinA.actorNetId)?.role, FT_NET_ROLES.AUTONOMOUS_PROXY);
  assert.equal(replicaB.get(joinA.actorNetId)?.role, FT_NET_ROLES.SIMULATED_PROXY);
  assert.ok(replicaB.get(joinA.actorNetId)?.props.pos[0] > 5, 'player_A 权威移动应同步至 SimulatedProxy player_B');

  // 将远距侦察兵移入 player_A 的 40m NetCullDistance 范围 -> 即刻补全量快照！
  room.replicationGraph.updateActorProps(scoutActor.netId, { pos: [replicaA.get(joinA.actorNetId).props.pos[0] + 10, 0, 0] }, 55);
  room.stepTick(55 * 50); pairA.flushAll();
  assert.equal(replicaA.has(scoutActor.netId), true, '进入 NetCullDistance 后应立即补发完整状态');
  assert.equal(replicaA.get(scoutActor.netId)?.props.score, 777);

  // 带宽预算调度校验：极低预算下高优先级实体先发、低优先级延后不爆通道，且下一帧按 staleness 自动补发不饿死
  const tightGraph = createFtNetReplicationGraph({ defaultBandwidthBudgetBytesPerSec: 1600, tickRateHz: 20 });
  tightGraph.registerClient('c1', { x: 0, y: 0, z: 0, bandwidthBudgetBytesPerSec: 1600 });
  tightGraph.registerActor({ netId: 10, netPriority: 5.0, props: { pos: [1, 0, 0] } });
  tightGraph.registerActor({ netId: 11, netPriority: 0.5, props: { pos: [2, 0, 0] } });
  tightGraph.registerActor({ netId: 12, netPriority: 0.2, props: { pos: [3, 0, 0] } });
  const firstBudgetPkt = tightGraph.buildClientDeltaPacket('c1', 1, { autoAck: true });
  assert.equal(firstBudgetPkt.actors[0].netId, 10, '高 NetPriority 实体应优先占用带宽预算');
  assert.ok(firstBudgetPkt.deferredCount >= 1, '超出单帧带宽预算的低优实体应延后调度');
  const secondBudgetPkt = tightGraph.buildClientDeltaPacket('c1', 2, { autoAck: true });
  assert.ok(secondBudgetPkt.actors.some((a) => a.netId === 11), '延后实体应在下一帧随 staleness 提升补发');
  tightGraph.dispose();

  await room.dispose(); pairA.dispose(); pairB.dispose();
});

test('D184-02: 类型化 RPC（Server 所有权越权拦截/限流 + Client 定向 + NetMulticast AOI 广播）与断线重连 1 帧恢复', async () => {
  const room = createFtAuthoritativeRoomServer({ roomId: 'rpc_recon_room', tickRateHz: 20, defaultNetCullDistance: 40, reconnectGraceMs: 10000 });
  const inboxA = [], inboxB = [], inboxC = [];
  const joinA = room.joinClient({ clientId: 'alice', spawnPos: [0, 0, 0], sendPacket: (p) => inboxA.push(p) });
  const joinB = room.joinClient({ clientId: 'bob', spawnPos: [10, 0, 0], sendPacket: (p) => inboxB.push(p) });
  const joinC = room.joinClient({ clientId: 'far_charlie', spawnPos: [120, 0, 0], sendPacket: (p) => inboxC.push(p) });

  let firedCount = 0;
  room.rpcRouter.registerRpc('ServerFireWeapon', {
    type: FT_NET_RPC_TYPES.SERVER, reliable: true, maxCallsPerSecond: 2, burst: 2,
    handler: ({ actor, args }) => { firedCount += 1; room.replicationGraph.updateActorProps(actor.netId, { ammo: Math.max(0, actor.props.ammo - 1) }); return { shot: args.target }; },
  });
  room.rpcRouter.registerRpc('ClientPickupToast', { type: FT_NET_RPC_TYPES.CLIENT, reliable: true });
  room.rpcRouter.registerRpc('MulticastExplosionFx', { type: FT_NET_RPC_TYPES.NET_MULTICAST, reliable: false });

  // 1. 合法 Owner 调用通过，冒充他人 actorNetId 的越权 Server RPC 必须被拦截！
  const okFire = room.rpcRouter.invokeServerRpc({ rpcName: 'ServerFireWeapon', actorNetId: joinA.actorNetId, senderClientId: 'alice', args: { target: 'crate' }, nowMs: 1000 });
  assert.equal(okFire.ok, true); assert.equal(firedCount, 1);
  const stolenFire = room.rpcRouter.invokeServerRpc({ rpcName: 'ServerFireWeapon', actorNetId: joinA.actorNetId, senderClientId: 'bob', args: { target: 'cheat' }, nowMs: 1010 });
  assert.equal(stolenFire.ok, false); assert.equal(stolenFire.reason, 'unauthorized_not_owner');

  // 2. 防刷屏限流：连续爆发超出 burst=2 被限流拦截
  assert.equal(room.rpcRouter.invokeServerRpc({ rpcName: 'ServerFireWeapon', actorNetId: joinA.actorNetId, senderClientId: 'alice', nowMs: 1020 }).ok, true);
  const throttled = room.rpcRouter.invokeServerRpc({ rpcName: 'ServerFireWeapon', actorNetId: joinA.actorNetId, senderClientId: 'alice', nowMs: 1030 });
  assert.equal(throttled.ok, false); assert.equal(throttled.reason, 'rate_limited');

  // 3. Client RPC 仅发拥有者 alice；NetMulticast 仅向 40m AOI 内的 alice/bob 广播（120m 外 far_charlie 不收）
  inboxA.length = 0; inboxB.length = 0; inboxC.length = 0;
  room.rpcRouter.invokeClientRpc({ rpcName: 'ClientPickupToast', actorNetId: joinA.actorNetId, args: { item: 'medkit' }, nowMs: 1050 });
  assert.equal(inboxA.filter((p) => p.rpcName === 'ClientPickupToast').length, 1);
  assert.equal(inboxB.filter((p) => p.rpcName === 'ClientPickupToast').length, 0);

  const mcast = room.rpcRouter.invokeMulticastRpc({ rpcName: 'MulticastExplosionFx', actorNetId: joinA.actorNetId, args: { radius: 8 }, nowMs: 1060 });
  assert.equal(mcast.packet.reliable, false);
  assert.deepEqual([...mcast.recipients].sort(), ['alice', 'bob']);
  assert.equal(inboxC.filter((p) => p.rpcName === 'MulticastExplosionFx').length, 0);

  // 4. 断线 3 秒后持令牌重连 -> 1 帧全量恢复权威状态（含期间发生的 hp/score 变化）；错误令牌拒绝
  room.disconnectClient('bob', 2000);
  room.replicationGraph.updateActorProps(joinA.actorNetId, { hp: 55, score: 999 }, 10);
  room.stepTick(3000);
  assert.equal(room.joinClient({ clientId: 'bob', reconnectToken: 'wrong_token', nowMs: 5000 }).ok, false);

  const inboxBReconnect = [];
  const recon = room.joinClient({ clientId: 'bob', reconnectToken: joinB.reconnectToken, sendPacket: (p) => inboxBReconnect.push(p), nowMs: 5000 });
  assert.equal(recon.ok, true); assert.equal(recon.reconnected, true); assert.equal(recon.actorNetId, joinB.actorNetId);
  assert.equal(inboxBReconnect.length, 1, '断线重连应在 1 帧内收到全量基线快照');
  assert.equal(inboxBReconnect[0].isFullBaseline, true);
  const aliceSnap = inboxBReconnect[0].actors.find((a) => a.netId === joinA.actorNetId);
  assert.equal(aliceSnap.props.hp, 55); assert.equal(aliceSnap.props.score, 999);

  // 5. 只读遥测 ft.net.room-server-snapshot/v1 契约校验
  const snap = room.getRoomServerSnapshot();
  assert.equal(snap.schema, FT_NET_ROOM_SERVER_SNAPSHOT_SCHEMA);
  assert.equal(snap.onlineClients, 3); assert.ok(snap.rpcStats.unauthorizedBlockedCount >= 1 && snap.rpcStats.rateLimitedCount >= 1);
  assert.ok(snap.rpcLogs.length >= 4 && snap.actors.length === 3);
  await room.dispose();
});

test('D184-03: 真实 Node.js WebSocket 多人房间联调（中途加入 + 16B 输入同步 + 4 轮 +0/+0 + 行预算与卫生门禁）', async () => {
  // 1. 启动零依赖真实 Node.js WebSocket 权威房间服，以原生 WebSocket 接连 2 名客户端并验证中途加入与二进制 Delta 同步
  const room = createFtAuthoritativeRoomServer({ roomId: 'real_ws_room', tickRateHz: 20 });
  const { url } = await room.startWebSocketServer({ host: '127.0.0.1', port: 0, startLoop: false });

  const openWsClient = (clientId, spawnPos) => new Promise((resolve, reject) => {
    const ws = new globalThis.WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const state = new Map();
    let joinAck = null;
    ws.onopen = () => ws.send(JSON.stringify({ type: 'join', clientId, spawnPos }));
    ws.onerror = reject;
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const msg = JSON.parse(ev.data);
        if (msg.packetType === 'join_ack') { joinAck = msg; if (state.size > 0) resolve({ ws, state, joinAck }); }
      } else {
        const wire = new Uint8Array(ev.data);
        if (wire[0] === FT_ROOM_WIRE_KINDS.DELTA_BINARY) {
          const dec = room.replicationGraph.decodeDeltaPacket(wire.subarray(1));
          applyClientReplica(state, dec);
          ws.send(JSON.stringify({ type: 'ack', packetSeq: dec.packetSeq }));
          if (joinAck) resolve({ ws, state, joinAck });
        }
      }
    };
  });

  const cli1 = await openWsClient('ws_p1', [0, 0, 0]);
  cli1.ws.send(encodeInputCommand16B({ seq: 1, tick: 1, moveX: 1, moveZ: 0, aimYawRadians: 0.5, actionBits: 1 << 9 }));
  await new Promise((r) => setTimeout(r, 40));
  room.stepTick();
  // 中途加入（serverTick > 0）的 ws_p2 立即获得完整基线（含 ws_p1 已移动坐标）
  const cli2 = await openWsClient('ws_p2', [4, 0, 0]);
  assert.equal(cli2.joinAck.lateJoin, true);
  assert.ok(cli2.state.get(cli1.joinAck.actorNetId)?.props.pos[0] > 0.1, '真 WebSocket 中途加入应 1 帧同步在线玩家最新位置');
  cli1.ws.close(); cli2.ws.close();
  await new Promise((r) => setTimeout(r, 30));
  await room.dispose();

  // 2. 4 轮创建/销毁 +0/+0 幂等清理验证
  for (let round = 0; round < 4; round += 1) {
    const r = createFtAuthoritativeRoomServer({ roomId: `cycle_${round}`, tickRateHz: 30 });
    const j = r.joinClient({ clientId: 'solo', spawnPos: [0, 0, 0], sendPacket: () => {} });
    r.submitInputCommand('solo', encodeInputCommand16B({ seq: 1, tick: 1, moveX: 1, moveZ: 0 }));
    r.stepAccumulated(0.05);
    assert.equal(r.getRoomServerSnapshot().onlineClients, 1); assert.ok(j.actorNetId >= 1);
    await r.dispose();
    assert.equal(r.getRoomServerSnapshot().onlineClients, 0); assert.equal(r.getRoomServerSnapshot().totalActorCount, 0);
  }

  // 3. 文件行预算、零 DOM/Three、0 空 catch、0 盘符、0 Emoji 卫生守门
  const budgets = [
    ['network/FtNetDeltaCodec.js', 165], ['network/FtNetReplicationGraph.js', 300],
    ['network/FtNetRpcRouter.js', 240], ['network/FtNodeWebSocketServer.js', 180],
    ['network/FtAuthoritativeRoomServer.js', 310], ['tests/Decision184UeRoomServerAndReplication.test.mjs', 240],
  ];
  for (const [rel, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= maxLines, `${rel} 行数超标: ${src.split(/\r?\n/).length} > ${maxLines}`);
    if (rel.startsWith('network/')) assert.equal(/\b(?:document|window|THREE)\b/.test(src), false, `${rel} 严禁引用 DOM/Three`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 存在空 catch`);
    assert.equal(/(?:^|[^\w-])(?:[A-Za-z]:\\|file:\/\/\/[A-Za-z]:)/i.test(src), false, `${rel} 存在硬编码盘符`);
    assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(src), false, `${rel} 存在 Emoji`);
  }
});
