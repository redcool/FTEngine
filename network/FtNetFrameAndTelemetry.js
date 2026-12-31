// FtNetFrameAndTelemetry.js — L2 联机传输 12B 紧凑帧编解码、指数退避与滑窗 RTT/丢包/带宽遥测纯单元（0 DOM/Three · <=140L）。

export const FT_NET_TRANSPORT_MODES = Object.freeze({ WEBSOCKET: 'websocket', WEBRTC: 'webrtc', LOOPBACK: 'loopback' });
export const FT_NET_CHANNEL_STATES = Object.freeze({
  DISCONNECTED: 'disconnected', CONNECTING: 'connecting', CONNECTED: 'connected', RECONNECTING: 'reconnecting', CLOSED: 'closed',
});
export const FT_NET_FRAME_TYPES = Object.freeze({ RELIABLE_DATA: 0, UNRELIABLE_STATE: 1, PING: 2, PONG: 3 });
export const FT_NET_DEBUG_SNAPSHOT_SCHEMA = 'ft.net.debug-snapshot/v1';
export const FT_NET_FRAME_MAGIC = 0x464e; // 'FN'
export const FT_NET_FRAME_HEADER_BYTES = 12;

export function finiteNumber(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

export function createDeterministicRandom(seed = 20261231) {
  let state = (Math.trunc(finiteNumber(seed, 20261231)) >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export function normalizePayloadBytes(payload) {
  if (payload instanceof Uint8Array) return new Uint8Array(payload);
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload.slice(0));
  if (ArrayBuffer.isView(payload)) return new Uint8Array(payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength));
  if (typeof payload === 'string') return new TextEncoder().encode(payload);
  return new TextEncoder().encode(JSON.stringify(payload ?? null));
}

/** 计算指数退避重连等待毫秒数（封顶至 maxDelayMs）。 */
export function computeReconnectBackoffMs(attempt, baseDelayMs = 250, maxDelayMs = 8000) {
  const safeAttempt = Math.max(0, Math.trunc(finiteNumber(attempt, 0)));
  const safeBase = Math.max(20, finiteNumber(baseDelayMs, 250));
  const safeMax = Math.max(safeBase, finiteNumber(maxDelayMs, 8000));
  return Math.min(safeMax, Math.round(safeBase * Math.pow(2, Math.min(safeAttempt, 12))));
}

/** 编码 12B 紧凑网络封包头 + 负载。 */
export function encodeNetFrame({ frameType = FT_NET_FRAME_TYPES.RELIABLE_DATA, flags = 0, packetSeq = 0, sentTimestampMs = 0, payload = null } = {}) {
  const body = payload === null || payload === undefined ? new Uint8Array(0) : normalizePayloadBytes(payload);
  const buffer = new ArrayBuffer(FT_NET_FRAME_HEADER_BYTES + body.byteLength);
  const view = new DataView(buffer);
  view.setUint16(0, FT_NET_FRAME_MAGIC, true);
  view.setUint8(2, Math.trunc(finiteNumber(frameType, 0)) & 0xff);
  view.setUint8(3, Math.trunc(finiteNumber(flags, 0)) & 0xff);
  view.setUint32(4, Math.max(0, Math.trunc(finiteNumber(packetSeq, 0))) >>> 0, true);
  view.setUint32(8, Math.max(0, Math.trunc(finiteNumber(sentTimestampMs, 0))) >>> 0, true);
  const bytes = new Uint8Array(buffer);
  bytes.set(body, FT_NET_FRAME_HEADER_BYTES);
  return bytes;
}

/** 解码 12B 紧凑网络封包（校验魔数与帧头长度）。 */
export function decodeNetFrame(rawBytes) {
  const bytes = normalizePayloadBytes(rawBytes);
  if (bytes.byteLength < FT_NET_FRAME_HEADER_BYTES) throw new Error(`网络封包头截断: ${bytes.byteLength}B`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint16(0, true);
  if (magic !== FT_NET_FRAME_MAGIC) throw new Error(`无效网络封包魔数: 0x${magic.toString(16)}`);
  return {
    frameType: view.getUint8(2), flags: view.getUint8(3),
    packetSeq: view.getUint32(4, true), sentTimestampMs: view.getUint32(8, true),
    payload: bytes.subarray(FT_NET_FRAME_HEADER_BYTES), byteLength: bytes.byteLength,
  };
}

/** 创建滑窗 RTT/抖动、序差丢包与上下行带宽（KB/s）遥测统计器。 */
export function createFtNetTelemetryTracker({ rttWindowSize = 24, bandwidthWindowMs = 1000 } = {}) {
  const maxRttSamples = Math.max(4, Math.trunc(finiteNumber(rttWindowSize, 24)));
  const bwWindowMs = Math.max(200, finiteNumber(bandwidthWindowMs, 1000));
  const rttSamples = [], uplinkSamples = [], downlinkSamples = [];
  let smoothedRttMs = 0, smoothedJitterMs = 0, lastRttMs = 0;
  let highestRecvSeq = 0, expectedDataPackets = 0, receivedDataPackets = 0;
  let packetsSent = 0, packetsReceived = 0, packetsDropped = 0, bytesSent = 0, bytesReceived = 0;

  function pushBandwidth(bucket, byteCount, nowMs) {
    bucket.push({ timeMs: nowMs, bytes: byteCount });
    const cutoff = nowMs - bwWindowMs;
    while (bucket.length > 0 && bucket[0].timeMs < cutoff) bucket.shift();
  }
  function calcKbps(bucket, nowMs) {
    const cutoff = nowMs - bwWindowMs;
    while (bucket.length > 0 && bucket[0].timeMs < cutoff) bucket.shift();
    let total = 0;
    for (let i = 0; i < bucket.length; i += 1) total += bucket[i].bytes;
    return Number(((total / 1024) / (bwWindowMs / 1000)).toFixed(2));
  }

  return {
    recordSent(byteCount, nowMs) { packetsSent += 1; bytesSent += byteCount; pushBandwidth(uplinkSamples, byteCount, nowMs); },
    recordReceivedRaw(byteCount, nowMs) { packetsReceived += 1; bytesReceived += byteCount; pushBandwidth(downlinkSamples, byteCount, nowMs); },
    recordDecodeFailure() { packetsDropped += 1; },
    recordDataSeq(packetSeq) {
      receivedDataPackets += 1;
      if (packetSeq > highestRecvSeq) {
        const gap = Math.max(0, packetSeq - highestRecvSeq - 1);
        expectedDataPackets += 1 + gap;
        packetsDropped += gap;
        highestRecvSeq = packetSeq;
      } else {
        packetsDropped = Math.max(0, packetsDropped - 1);
        if (expectedDataPackets < receivedDataPackets) expectedDataPackets = receivedDataPackets;
      }
    },
    recordRtt(rttMs) {
      const cleanRtt = Math.max(0, finiteNumber(rttMs, 0));
      if (rttSamples.length > 0) {
        const delta = Math.abs(cleanRtt - lastRttMs);
        smoothedJitterMs = smoothedJitterMs === 0 ? delta : smoothedJitterMs * 0.8 + delta * 0.2;
        smoothedRttMs = smoothedRttMs * 0.75 + cleanRtt * 0.25;
      } else { smoothedRttMs = cleanRtt; }
      lastRttMs = cleanRtt;
      rttSamples.push(Number(cleanRtt.toFixed(2)));
      while (rttSamples.length > maxRttSamples) rttSamples.shift();
    },
    buildSnapshot({ protocol, connectionState, reconnectAttempt, simulationProfile, reconcilerStats, nowMs }) {
      const lossPct = expectedDataPackets > 0 ? Number(((Math.max(0, expectedDataPackets - receivedDataPackets) / expectedDataPackets) * 100).toFixed(2)) : 0;
      const txKbps = calcKbps(uplinkSamples, nowMs), rxKbps = calcKbps(downlinkSamples, nowMs);
      return {
        schema: FT_NET_DEBUG_SNAPSHOT_SCHEMA, protocol, transport: protocol, transportMode: protocol, connectionState,
        rttMs: Number(smoothedRttMs.toFixed(2)), jitterMs: Number(smoothedJitterMs.toFixed(2)), rttHistoryMs: [...rttSamples],
        packetLossPct: lossPct, txKbps, rxKbps, uplinkKbps: txKbps, downlinkKbps: rxKbps,
        packetsSent, packetsReceived, packetsDropped, bytesSent, bytesReceived, reconnectAttempt,
        reconcileCount: Number(reconcilerStats?.reconcileCount ?? reconcilerStats?.rollbackCount ?? 0),
        pendingInputCount: Number(reconcilerStats?.pendingInputCount ?? 0),
        lastAckSeq: Number(reconcilerStats?.lastAckSeq ?? 0),
        correctionErrorMeters: Number(reconcilerStats?.lastErrorMeters ?? 0),
        simulationProfile: { ...simulationProfile }, timestampMs: Math.round(nowMs),
      };
    },
  };
}
