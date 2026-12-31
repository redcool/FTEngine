// Decision173NetworkTransportPredictionLobby.test.mjs — 决策 #173 Wave 1B 多人联机双模传输层 + CSP 预测回滚与延迟补偿 + 房间大厅专项单测（<=260L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_NET_TRANSPORT_MODES, FT_NET_CHANNEL_STATES, FT_NET_DEBUG_SNAPSHOT_SCHEMA,
  computeReconnectBackoffMs, encodeNetFrame, decodeNetFrame,
  createFtNetTransportChannel, createFtLoopbackNetPair, FtLoopbackNetPair,
  defaultFtPredictionStep, createFtClientPredictionReconciler, createFtLagCompensationHistory,
  FT_LOBBY_STATES, createFtLobbyMatchmaker,
} from '../network/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D173-01: 双模传输层(WebSocket退避重连 + WebRTC不可靠无序通道 + FtLoopbackNetPair 120ms RTT/10%丢包与 ft.net.debug-snapshot/v1)', () => {
  // 1. 紧凑二进制封包往返与损坏拦截
  const raw = encodeNetFrame({ frameType: 1, flags: 3, packetSeq: 42, sentTimestampMs: 12345, payload: new Uint8Array([9, 8, 7]) });
  const dec = decodeNetFrame(raw);
  assert.equal(dec.packetSeq, 42); assert.equal(dec.sentTimestampMs, 12345); assert.deepEqual([...dec.payload], [9, 8, 7]);
  assert.throws(() => decodeNetFrame(new Uint8Array([0, 1, 2])));

  // 2. 指数退避曲线 + WebSocket 断线重连状态流转
  assert.deepEqual([0, 1, 2, 3, 6].map((n) => computeReconnectBackoffMs(n, 250, 8000)), [250, 500, 1000, 2000, 8000]);
  const createdSockets = [];
  const wsChan = createFtNetTransportChannel({
    mode: FT_NET_TRANSPORT_MODES.WEBSOCKET, url: 'ws://localhost:9999',
    baseReconnectDelayMs: 50, maxReconnectDelayMs: 200, maxReconnectAttempts: 3,
    webSocketFactory: () => {
      const sock = { binaryType: '', sent: [], send(b) { this.sent.push(b); }, close() { this.closed = true; } };
      createdSockets.push(sock); return sock;
    },
  });
  wsChan.connect();
  assert.equal(wsChan.getState(), FT_NET_CHANNEL_STATES.CONNECTING);
  createdSockets[0].onopen();
  assert.equal(wsChan.getState(), FT_NET_CHANNEL_STATES.CONNECTED);
  assert.equal(wsChan.send('hello').sent, true);
  assert.equal(createdSockets[0].sent.length, 1);
  createdSockets[0].onclose(); // 非主动断开触发指数退避重连
  assert.equal(wsChan.getState(), FT_NET_CHANNEL_STATES.RECONNECTING);
  wsChan.dispose();
  assert.equal(wsChan.getState(), FT_NET_CHANNEL_STATES.CLOSED);

  // 3. WebRTC DataChannel 不可靠无序通道 (ordered:false, maxRetransmits:0)
  const rtcCreated = [];
  const mockPeerConn = {
    createDataChannel(label, opts) {
      const ch = { label, ordered: opts?.ordered, maxRetransmits: opts?.maxRetransmits, readyState: 'open', sent: [], send(b) { this.sent.push(b); }, close() { this.readyState = 'closed'; } };
      rtcCreated.push(ch); return ch;
    },
  };
  const rtcChan = createFtNetTransportChannel({ mode: FT_NET_TRANSPORT_MODES.WEBRTC, peerConnection: mockPeerConn });
  rtcChan.connect();
  assert.equal(rtcChan.getState(), FT_NET_CHANNEL_STATES.CONNECTED);
  assert.deepEqual(rtcChan.getUnreliableChannelConfig(), { ordered: false, maxRetransmits: 0 });
  rtcChan.send(new Uint8Array([1, 2]), { reliable: false });
  rtcChan.send(new Uint8Array([3, 4]), { reliable: true });
  assert.equal(rtcCreated.find((c) => c.ordered === false).sent.length, 1);
  assert.equal(rtcCreated.find((c) => c.ordered === true).sent.length, 1);
  rtcChan.dispose();

  // 4. FtLoopbackNetPair 120ms RTT + 10% 丢包遥测与 4 轮重建清理
  assert.equal(FtLoopbackNetPair, createFtLoopbackNetPair);
  for (let round = 0; round < 4; round += 1) {
    const pair = createFtLoopbackNetPair({ latencyMs: 60, jitterMs: 4, packetLossPct: 10, seed: 20261231 + round });
    pair.connectBoth();
    let recvCount = 0;
    pair.server.onMessage(() => { recvCount += 1; });
    for (let i = 0; i < 40; i += 1) {
      pair.client.send(new Uint8Array([i & 255, 1, 2, 3]), { reliable: false });
      if (i % 5 === 0) pair.client.sendPing();
      pair.stepMs(20);
    }
    pair.flushAll();
    const snap = pair.client.getNetTelemetrySnapshot({ reconcileCount: 7, pendingInputCount: 2 });
    assert.equal(snap.schema, FT_NET_DEBUG_SNAPSHOT_SCHEMA);
    assert.equal(snap.protocol, 'loopback');
    assert.equal(snap.connectionState, 'connected');
    assert.ok(snap.rttMs >= 100 && snap.rttMs <= 145, `120ms RTT 估算异常: ${snap.rttMs}`);
    assert.ok(snap.rttHistoryMs.length >= 4);
    assert.ok(pair.getLoopbackStats().droppedPackets >= 1 && recvCount < 40, '10% 丢包应真实丢弃部分数据包');
    assert.ok(snap.uplinkKbps > 0 && snap.reconcileCount === 7 && snap.pendingInputCount === 2);
    pair.dispose();
  }
});

test('D173-02: 120ms RTT + 10% 丢包回环网络下 CSP 客户端预测平滑运行、权威回滚重演与精确收敛 (<1e-3)', () => {
  const pair = createFtLoopbackNetPair({ latencyMs: 60, jitterMs: 6, packetLossPct: 10, seed: 9527 });
  pair.connectBoth();
  const encoder = new TextEncoder(), decoder = new TextDecoder();

  // 权威物理步进（服务端在 x=12.0 设有一堵未知动态隐形护栏，真实诱发预测偏差与回滚）
  const serverStep = (st, inp, dt) => {
    const next = defaultFtPredictionStep(st, inp, dt);
    if (next.x > 12.0) { next.x = 12.0; next.vx = 0; }
    return next;
  };
  let serverState = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0 };
  let serverAckSeq = 0;
  const clientRec = createFtClientPredictionReconciler({
    initialState: serverState, simulateStep: defaultFtPredictionStep, reconcileThreshold: 0.05, visualSmoothingRate: 18.0,
  });

  pair.server.onMessage((payload) => {
    const packet = JSON.parse(decoder.decode(payload));
    // 顺序应用携带冗余历史未确认窗口的输入，真实抗 10% 丢包
    for (const cmd of packet.batch) {
      if (cmd.seq <= serverAckSeq) continue;
      serverState = serverStep(serverState, cmd.input, cmd.dt);
      serverAckSeq = cmd.seq;
    }
    pair.server.send(encoder.encode(JSON.stringify({ ackSeq: serverAckSeq, serverState })), { reliable: false });
  });

  pair.client.onMessage((payload) => {
    const ack = JSON.parse(decoder.decode(payload));
    clientRec.reconcileServerState(ack);
  });

  const sentWindow = [];
  const dt = 1 / 60;
  let maxVisualJump = 0;
  let prevRender = clientRec.getRenderState();

  // 推进 150 帧（2.5 秒）：前 110 帧向 +X/+Z 冲刺越过 x=12 触发服务器墙阻挡纠偏，后 40 帧停止移动等待权威收敛
  for (let tick = 0; tick < 150; tick += 1) {
    const moving = tick < 110;
    const pushed = clientRec.pushLocalInput({ moveX: moving ? 1 : 0, moveZ: moving ? 0.35 : 0, speed: 9.0, yaw: 0.3 }, dt, pair.getClockMs());
    sentWindow.push({ seq: pushed.seq, dt: pushed.dt, input: pushed.input });
    if (sentWindow.length > 8) sentWindow.shift();
    pair.client.send(encoder.encode(JSON.stringify({ batch: sentWindow })), { reliable: false });
    pair.stepMs(dt * 1000);
    clientRec.stepVisualSmoothing(dt);
    const curRender = clientRec.getRenderState();
    maxVisualJump = Math.max(maxVisualJump, Math.hypot(curRender.x - prevRender.x, curRender.z - prevRender.z));
    prevRender = curRender;
  }

  // 再无丢包补发末帧确认确保最终权威态完整抵达
  pair.setSimulationProfile({ packetLossPct: 0 });
  const tail = clientRec.pushLocalInput({ moveX: 0, moveZ: 0, speed: 0 }, dt, pair.getClockMs());
  pair.client.send(encoder.encode(JSON.stringify({ batch: [{ seq: tail.seq, dt: tail.dt, input: tail.input }] })), { reliable: true });
  pair.flushAll();
  for (let i = 0; i < 60; i += 1) clientRec.stepVisualSmoothing(dt);

  const finalClient = clientRec.getState();
  const finalRender = clientRec.getRenderState();
  const logicalErr = Math.hypot(finalClient.x - serverState.x, finalClient.y - serverState.y, finalClient.z - serverState.z);
  const renderErr = Math.hypot(finalRender.x - serverState.x, finalRender.z - serverState.z);
  const stats = clientRec.getReconcilerStats();

  assert.ok(pair.getLoopbackStats().droppedPackets >= 5, '120ms RTT + 10% 丢包期间应出现真实丢包');
  assert.ok(stats.rollbackCount >= 1, `应真实触发权威回滚重演: rollbackCount=${stats.rollbackCount}`);
  assert.equal(stats.pendingInputCount, 0, '权威末帧确认后待确认输入缓冲应清空');
  assert.ok(logicalErr < 1e-3, `最终逻辑坐标必须精确收敛至权威态 (<1e-3): err=${logicalErr}`);
  assert.ok(renderErr < 1e-3, `平滑后视觉坐标必须精确收敛 (<1e-3): err=${renderErr}`);
  assert.ok(maxVisualJump < 1.2, `视觉平滑应抑制单帧硬跳: maxVisualJump=${maxVisualJump}`);

  // 100m 大世界原点漂移对齐校验
  clientRec.applyOriginShift(100, 0, -100);
  assert.ok(Math.abs(clientRec.getState().x - (finalClient.x + 100)) < 1e-5);
  pair.dispose();
});

test('D173-03: 服务端延迟补偿（Lag Compensation）历史状态精确回溯命中判定与最大回溯防作弊钳位', () => {
  const lagHistory = createFtLagCompensationHistory({ maxSnapshots: 64, maxRewindMs: 250 });
  // 目标沿 +X 以 10 m/s 疾跑：t=1000ms 时位于 x=10.0；t=1120ms(收到120ms RTT开火包时刻) 已跑到 x=11.2
  for (let t = 500; t <= 1120; t += 20) {
    lagHistory.recordSnapshot(t, [{ entityId: 'boss_target', x: (t / 1000) * 10, y: 1.0, z: 0, radius: 0.45 }]);
  }
  // 不做延迟补偿（按当前 t=1120ms 判定）：射向 x=10.0 必然判空
  const naiveHit = lagHistory.evaluateRewoundRayHit({
    rayOrigin: [10.0, 1.0, 10.0], rayDirection: [0, 0, -1], targetEntityId: 'boss_target', targetServerTimeMs: 1120,
  });
  assert.equal(naiveHit.hit, false);

  // 开启延迟补偿（回溯到客户端开火观测时刻 t=1000ms）：精准命中且回溯坐标误差 < 1e-4！
  const compHit = lagHistory.evaluateRewoundRayHit({
    rayOrigin: [10.0, 1.0, 10.0], rayDirection: [0, 0, -1], targetEntityId: 'boss_target', targetServerTimeMs: 1000,
  });
  assert.equal(compHit.hit, true);
  assert.equal(compHit.clamped, false);
  assert.ok(Math.abs(compHit.rewoundPose.x - 10.0) < 1e-4);

  // 恶意超大回溯请求（试图回溯 600ms > maxRewindMs 250ms）必须被防作弊钳位至 1120-250=870ms
  const clampedPose = lagHistory.rewindEntityPose('boss_target', 520);
  assert.equal(clampedPose.clamped, true);
  assert.equal(clampedPose.queryTimeMs, 870);
});

test('D173-04: 房间大厅状态机(1~8人上限/准备倒计时/房主掉线顺位迁移/断线令牌恢复) + 行预算与代码卫生门禁', () => {
  const events = [];
  const lobby = createFtLobbyMatchmaker({ maxPlayers: 3, minPlayersToStart: 2, countdownSeconds: 2.0, reconnectGraceMs: 10000 });
  const unsub = lobby.onEvent((ev) => events.push(ev));

  assert.equal(lobby.getState(), FT_LOBBY_STATES.IDLE);
  const cRes = lobby.createRoom({ roomId: 'canyon_01', hostPlayerId: 'p1', displayName: 'HostA' });
  assert.equal(cRes.ok, true); assert.equal(lobby.getState(), FT_LOBBY_STATES.WAITING);
  const j2 = lobby.joinRoom({ roomId: 'canyon_01', playerId: 'p2', displayName: 'ScoutB' });
  const j3 = lobby.joinRoom({ roomId: 'canyon_01', playerId: 'p3', displayName: 'TankC' });
  assert.equal(j2.ok, true); assert.equal(j3.ok, true);
  // 满员拦截（测试 3 人房 & 8 人封顶）
  assert.equal(lobby.joinRoom({ roomId: 'canyon_01', playerId: 'p4' }).reason, 'room_full');
  assert.equal(createFtLobbyMatchmaker({ maxPlayers: 99 }).getRoomSnapshot().maxPlayers, 8);

  // 全员准备触发 Starting 倒计时 -> 中途取消退回 Waiting -> 再次全员就绪倒计时完毕进入 InMatch
  lobby.setPlayerReady('p1', true); lobby.setPlayerReady('p2', true); lobby.setPlayerReady('p3', true);
  assert.equal(lobby.getState(), FT_LOBBY_STATES.STARTING);
  lobby.setPlayerReady('p3', false);
  assert.equal(lobby.getState(), FT_LOBBY_STATES.WAITING);
  lobby.setPlayerReady('p3', true);
  lobby.tick(1.0, 1000); assert.equal(lobby.getState(), FT_LOBBY_STATES.STARTING);
  lobby.tick(1.1, 2100); assert.equal(lobby.getState(), FT_LOBBY_STATES.IN_MATCH);

  // 房主 p1 掉线 -> 自动按入房顺位迁移至 p2；伪造令牌被拒，正确令牌宽限期内恢复
  const dc1 = lobby.markPlayerDisconnected('p1', 3000);
  assert.equal(dc1.hostMigrated, true); assert.equal(dc1.newHostId, 'p2');
  assert.ok(events.some((e) => e.type === 'host_migrated' && e.previousHostId === 'p1' && e.newHostId === 'p2'));
  assert.equal(lobby.reconnectPlayer({ playerId: 'p1', reconnectToken: 'forged', nowMs: 4000 }).reason, 'invalid_reconnect_token');
  assert.equal(lobby.reconnectPlayer({ playerId: 'p1', reconnectToken: cRes.reconnectToken, nowMs: 5000 }).ok, true);
  assert.equal(lobby.getHostPlayerId(), 'p2', '原房主重连后不抢夺已稳定迁移的新房主');

  // 全部掉线进入 Reconnecting -> 令牌恢复回到 InMatch；超时令牌拒绝
  lobby.markPlayerDisconnected('p2', 6000);
  assert.equal(lobby.getHostPlayerId(), 'p1'); // p1 joinOrder=1 < p3 joinOrder=3
  lobby.markPlayerDisconnected('p1', 6100);
  lobby.markPlayerDisconnected('p3', 6200);
  assert.equal(lobby.getState(), FT_LOBBY_STATES.RECONNECTING);
  assert.equal(lobby.reconnectPlayer({ playerId: 'p2', reconnectToken: j2.reconnectToken, nowMs: 25000 }).reason, 'reconnect_grace_expired');
  assert.equal(lobby.reconnectPlayer({ playerId: 'p3', reconnectToken: j3.reconnectToken, nowMs: 7000 }).ok, true);
  assert.equal(lobby.getState(), FT_LOBBY_STATES.IN_MATCH);
  unsub(); lobby.dispose();

  // 行预算、零 DOM/Three、0 空 catch、0 盘符、0 动态 HTML 门禁
  const budgets = [
    ['network/FtNetFrameAndTelemetry.js', 140], ['network/FtNetTransportChannel.js', 280],
    ['network/FtClientPredictionReconciler.js', 280], ['network/FtLobbyMatchmaker.js', 240],
    ['tests/Decision173NetworkTransportPredictionLobby.test.mjs', 260],
  ];
  const driveRe = new RegExp('(?:^|[\\s(\'"`])[A-Za-z]:[\\\\/]'), htmlRe = new RegExp('\\.inner' + 'HTML\\b');
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= cap, `${rel} 行数 ${src.split(/\r?\n/).length} 超出预算 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 含硬编码盘符`);
    const noC = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(htmlRe.test(noC), false, `${rel} 含动态 innerHTML`);
    if (rel.startsWith('network/')) assert.equal(/\bfrom\s+['"]three['"]|\bdocument\./.test(noC), false, `${rel} 违禁引用 DOM/Three`);
  }
});
