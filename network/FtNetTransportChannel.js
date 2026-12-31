// FtNetTransportChannel.js — L2 多人联机双模传输层（WebSocket / WebRTC DataChannel / 内存回环仿真 FtLoopbackNetPair）与遥测快照 ft.net.debug-snapshot/v1（<=280L）。

import {
  FT_NET_TRANSPORT_MODES, FT_NET_CHANNEL_STATES, FT_NET_FRAME_TYPES, FT_NET_DEBUG_SNAPSHOT_SCHEMA,
  FT_NET_FRAME_MAGIC, FT_NET_FRAME_HEADER_BYTES, finiteNumber, createDeterministicRandom,
  computeReconnectBackoffMs, encodeNetFrame, decodeNetFrame, createFtNetTelemetryTracker,
} from './FtNetFrameAndTelemetry.js';

export {
  FT_NET_TRANSPORT_MODES, FT_NET_CHANNEL_STATES, FT_NET_FRAME_TYPES, FT_NET_DEBUG_SNAPSHOT_SCHEMA,
  FT_NET_FRAME_MAGIC, FT_NET_FRAME_HEADER_BYTES, computeReconnectBackoffMs, encodeNetFrame, decodeNetFrame,
};

/** 创建统一双模网络传输通道（WebSocket 可靠有序 / WebRTC 不可靠无序 DataChannel / Loopback 仿真），含指数退避重连与遥测快照。 */
export function createFtNetTransportChannel({
  mode = FT_NET_TRANSPORT_MODES.WEBSOCKET,
  url = '',
  webSocketFactory = null,
  reliableDataChannel = null,
  unreliableDataChannel = null,
  peerConnection = null,
  loopbackHooks = null,
  nowProvider = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  autoReconnect = true,
  baseReconnectDelayMs = 250,
  maxReconnectDelayMs = 8000,
  maxReconnectAttempts = 8,
  rttWindowSize = 24,
  bandwidthWindowMs = 1000,
} = {}) {
  const protocol = Object.values(FT_NET_TRANSPORT_MODES).includes(mode) ? mode : FT_NET_TRANSPORT_MODES.WEBSOCKET;
  const maxRetries = Math.max(0, Math.trunc(finiteNumber(maxReconnectAttempts, 8)));
  const telemetry = createFtNetTelemetryTracker({ rttWindowSize, bandwidthWindowMs });

  let state = FT_NET_CHANNEL_STATES.DISCONNECTED;
  let socket = null, relChannel = reliableDataChannel || null, unrelChannel = unreliableDataChannel || null;
  let reconnectTimer = null, reconnectAttempt = 0, intentionalClose = false, disposed = false, nextSendSeq = 0;
  const messageListeners = new Set(), stateListeners = new Set();

  function setState(nextState) {
    if (state === nextState) return;
    state = nextState;
    for (const listener of stateListeners) listener(state);
  }

  function clearReconnectTimer() {
    if (reconnectTimer !== null) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  }

  function scheduleReconnect() {
    if (disposed || intentionalClose || !autoReconnect || protocol !== FT_NET_TRANSPORT_MODES.WEBSOCKET) return false;
    if (reconnectAttempt >= maxRetries) { setState(FT_NET_CHANNEL_STATES.CLOSED); return false; }
    const delayMs = computeReconnectBackoffMs(reconnectAttempt, baseReconnectDelayMs, maxReconnectDelayMs);
    reconnectAttempt += 1;
    setState(FT_NET_CHANNEL_STATES.RECONNECTING);
    clearReconnectTimer();
    reconnectTimer = setTimeout(() => { reconnectTimer = null; if (!disposed && !intentionalClose) connect(); }, delayMs);
    return true;
  }

  function sendRawFrame(frameBytes, reliable) {
    if (protocol === FT_NET_TRANSPORT_MODES.LOOPBACK) return Boolean(loopbackHooks?.transmit(frameBytes, reliable));
    if (protocol === FT_NET_TRANSPORT_MODES.WEBSOCKET) {
      if (!socket || state !== FT_NET_CHANNEL_STATES.CONNECTED) return false;
      socket.send(frameBytes);
      return true;
    }
    const targetChannel = reliable ? (relChannel || unrelChannel) : (unrelChannel || relChannel);
    if (!targetChannel || (targetChannel.readyState && targetChannel.readyState !== 'open')) return false;
    targetChannel.send(frameBytes);
    return true;
  }

  function handleIncomingRaw(rawBytes) {
    if (disposed || state !== FT_NET_CHANNEL_STATES.CONNECTED) return;
    const nowMs = finiteNumber(nowProvider(), 0);
    let frame;
    try { frame = decodeNetFrame(rawBytes); } catch (err) { telemetry.recordDecodeFailure(); return; }
    telemetry.recordReceivedRaw(frame.byteLength, nowMs);

    if (frame.frameType === FT_NET_FRAME_TYPES.PING) {
      sendRawFrame(encodeNetFrame({ frameType: FT_NET_FRAME_TYPES.PONG, packetSeq: frame.packetSeq, sentTimestampMs: frame.sentTimestampMs }), false);
      return;
    }
    if (frame.frameType === FT_NET_FRAME_TYPES.PONG) {
      telemetry.recordRtt(Math.max(0, nowMs - frame.sentTimestampMs));
      return;
    }
    telemetry.recordDataSeq(frame.packetSeq);
    const meta = { seq: frame.packetSeq, frameType: frame.frameType, sentTimestampMs: frame.sentTimestampMs, receivedAtMs: nowMs, reliable: frame.frameType === FT_NET_FRAME_TYPES.RELIABLE_DATA };
    for (const listener of messageListeners) listener(frame.payload, meta);
  }

  function bindRtcChannel(dataChannel) {
    if (!dataChannel) return;
    dataChannel.binaryType = 'arraybuffer';
    dataChannel.onopen = () => { reconnectAttempt = 0; setState(FT_NET_CHANNEL_STATES.CONNECTED); };
    dataChannel.onclose = () => { if (!disposed) setState(FT_NET_CHANNEL_STATES.CLOSED); };
    dataChannel.onmessage = (event) => handleIncomingRaw(event?.data ?? event);
  }

  function connect() {
    if (disposed) return false;
    intentionalClose = false;
    clearReconnectTimer();
    if (protocol === FT_NET_TRANSPORT_MODES.LOOPBACK) { setState(FT_NET_CHANNEL_STATES.CONNECTED); return true; }
    if (protocol === FT_NET_TRANSPORT_MODES.WEBRTC) {
      if (!unrelChannel && peerConnection?.createDataChannel) {
        unrelChannel = peerConnection.createDataChannel('ft-unreliable-state', { ordered: false, maxRetransmits: 0 });
      }
      if (!relChannel && peerConnection?.createDataChannel) {
        relChannel = peerConnection.createDataChannel('ft-reliable-control', { ordered: true });
      }
      bindRtcChannel(relChannel); bindRtcChannel(unrelChannel);
      const isOpen = (relChannel?.readyState === 'open') || (unrelChannel?.readyState === 'open');
      setState(isOpen ? FT_NET_CHANNEL_STATES.CONNECTED : FT_NET_CHANNEL_STATES.CONNECTING);
      return true;
    }
    setState(FT_NET_CHANNEL_STATES.CONNECTING);
    const factory = webSocketFactory || ((targetUrl) => new WebSocket(targetUrl));
    socket = factory(url);
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => { reconnectAttempt = 0; setState(FT_NET_CHANNEL_STATES.CONNECTED); };
    socket.onmessage = (event) => handleIncomingRaw(event?.data ?? event);
    socket.onclose = () => {
      socket = null;
      if (!intentionalClose && autoReconnect && !disposed) scheduleReconnect();
      else setState(FT_NET_CHANNEL_STATES.CLOSED);
    };
    return true;
  }

  function send(payload, { reliable = true, flags = 0 } = {}) {
    if (disposed || state !== FT_NET_CHANNEL_STATES.CONNECTED) return { sent: false, seq: 0 };
    const nowMs = finiteNumber(nowProvider(), 0);
    nextSendSeq += 1;
    const frameType = reliable ? FT_NET_FRAME_TYPES.RELIABLE_DATA : FT_NET_FRAME_TYPES.UNRELIABLE_STATE;
    const frameBytes = encodeNetFrame({ frameType, flags, packetSeq: nextSendSeq, sentTimestampMs: nowMs, payload });
    if (!sendRawFrame(frameBytes, Boolean(reliable))) return { sent: false, seq: nextSendSeq };
    telemetry.recordSent(frameBytes.byteLength, nowMs);
    return { sent: true, seq: nextSendSeq, byteLength: frameBytes.byteLength };
  }

  function sendPing() {
    if (disposed || state !== FT_NET_CHANNEL_STATES.CONNECTED) return false;
    const nowMs = finiteNumber(nowProvider(), 0);
    return sendRawFrame(encodeNetFrame({ frameType: FT_NET_FRAME_TYPES.PING, packetSeq: nextSendSeq, sentTimestampMs: nowMs }), false);
  }

  function disconnect() {
    intentionalClose = true;
    clearReconnectTimer();
    if (socket) { socket.close?.(); socket = null; }
    if (relChannel) relChannel.close?.();
    if (unrelChannel) unrelChannel.close?.();
    setState(FT_NET_CHANNEL_STATES.CLOSED);
  }

  function getNetTelemetrySnapshot(reconcilerStats = null) {
    const simulationProfile = loopbackHooks?.getProfile ? loopbackHooks.getProfile() : { latencyMs: 0, jitterMs: 0, packetLossPct: 0 };
    return telemetry.buildSnapshot({ protocol, connectionState: state, reconnectAttempt, simulationProfile, reconcilerStats, nowMs: finiteNumber(nowProvider(), 0) });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    disconnect();
    messageListeners.clear();
    stateListeners.clear();
  }

  return {
    protocol, connect, disconnect, send, sendPing, getNetTelemetrySnapshot, dispose,
    onMessage(handler) { messageListeners.add(handler); return () => messageListeners.delete(handler); },
    onStateChange(handler) { stateListeners.add(handler); return () => stateListeners.delete(handler); },
    getState: () => state,
    getUnreliableChannelConfig: () => (unrelChannel ? { ordered: unrelChannel.ordered ?? false, maxRetransmits: unrelChannel.maxRetransmits ?? 0 } : null),
    _deliverRawFromLoopback: handleIncomingRaw,
  };
}

/** 创建零依赖确定性双向内存回环对 FtLoopbackNetPair（支持延迟 latencyMs、抖动 jitterMs 与丢包率 packetLossPct）。 */
export function createFtLoopbackNetPair({ latencyMs = 60, jitterMs = 0, packetLossPct = 0, seed = 20261231 } = {}) {
  const random = createDeterministicRandom(seed);
  const profile = {
    latencyMs: Math.max(0, finiteNumber(latencyMs, 60)),
    jitterMs: Math.max(0, finiteNumber(jitterMs, 0)),
    packetLossPct: Math.max(0, Math.min(100, finiteNumber(packetLossPct, 0))),
  };
  let simClockMs = 0, orderCounter = 0, droppedPackets = 0, transmittedPackets = 0;
  const inFlight = [];
  let clientChannel = null, serverChannel = null;

  function enqueuePacket(targetGetter, frameBytes, reliable) {
    transmittedPackets += 1;
    const isPingPong = frameBytes.byteLength >= 3 && (frameBytes[2] === FT_NET_FRAME_TYPES.PING || frameBytes[2] === FT_NET_FRAME_TYPES.PONG);
    if (!isPingPong && profile.packetLossPct > 0 && (random() * 100) < profile.packetLossPct) { droppedPackets += 1; return true; }
    const jitter = profile.jitterMs > 0 ? (random() * 2 - 1) * profile.jitterMs : 0;
    inFlight.push({ deliverAtMs: simClockMs + Math.max(0, profile.latencyMs + jitter), order: ++orderCounter, reliable, targetGetter, bytes: new Uint8Array(frameBytes) });
    return true;
  }

  clientChannel = createFtNetTransportChannel({
    mode: FT_NET_TRANSPORT_MODES.LOOPBACK, nowProvider: () => simClockMs,
    loopbackHooks: { transmit: (b, rel) => enqueuePacket(() => serverChannel, b, rel), getProfile: () => ({ ...profile }) },
  });
  serverChannel = createFtNetTransportChannel({
    mode: FT_NET_TRANSPORT_MODES.LOOPBACK, nowProvider: () => simClockMs,
    loopbackHooks: { transmit: (b, rel) => enqueuePacket(() => clientChannel, b, rel), getProfile: () => ({ ...profile }) },
  });

  function stepMs(deltaMs) {
    simClockMs += Math.max(0, finiteNumber(deltaMs, 0));
    inFlight.sort((a, b) => a.deliverAtMs - b.deliverAtMs || a.order - b.order);
    let delivered = 0;
    while (inFlight.length > 0 && inFlight[0].deliverAtMs <= simClockMs + 1e-6) {
      const item = inFlight.shift();
      item.targetGetter()._deliverRawFromLoopback(item.bytes);
      delivered += 1;
    }
    return delivered;
  }

  function flushAll(maxRounds = 16) {
    let totalDelivered = 0;
    const cap = Math.max(1, Math.trunc(finiteNumber(maxRounds, 16)));
    for (let round = 0; round < cap && inFlight.length > 0; round += 1) {
      let latest = simClockMs;
      for (let i = 0; i < inFlight.length; i += 1) if (inFlight[i].deliverAtMs > latest) latest = inFlight[i].deliverAtMs;
      totalDelivered += stepMs(Math.max(0, latest - simClockMs + 1));
    }
    return totalDelivered;
  }

  function setSimulationProfile(patch = {}) {
    if (patch.latencyMs !== undefined) profile.latencyMs = Math.max(0, finiteNumber(patch.latencyMs, profile.latencyMs));
    if (patch.jitterMs !== undefined) profile.jitterMs = Math.max(0, finiteNumber(patch.jitterMs, profile.jitterMs));
    if (patch.packetLossPct !== undefined) profile.packetLossPct = Math.max(0, Math.min(100, finiteNumber(patch.packetLossPct, profile.packetLossPct)));
    return { ...profile };
  }

  return {
    client: clientChannel, server: serverChannel, stepMs, flushAll, setSimulationProfile,
    connectBoth() { clientChannel.connect(); serverChannel.connect(); },
    getClockMs: () => simClockMs,
    getSimulationProfile: () => ({ ...profile }),
    getLoopbackStats: () => ({ transmittedPackets, droppedPackets, inFlightCount: inFlight.length, clockMs: simClockMs }),
    dispose() { inFlight.length = 0; clientChannel.dispose(); serverChannel.dispose(); },
  };
}

export const FtLoopbackNetPair = createFtLoopbackNetPair;
