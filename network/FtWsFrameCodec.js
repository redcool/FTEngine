// FtWsFrameCodec.js — 零第三方依赖 RFC 6455 帧编解码与多帧分片续传重组状态机（<=140L，零 DOM/Three）。

export const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const DEFAULT_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const MAX_CONTROL_PAYLOAD_BYTES = 125;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export function encodeWsTextBytes(text) {
  return TEXT_ENCODER.encode(String(text));
}

export function encodeWsCloseCode(code = 1000) {
  return new Uint8Array([(code >> 8) & 0xff, code & 0xff]);
}

export function encodeWsServerFrame(payloadBytes, opcode = 0x01) {
  const body = payloadBytes instanceof Uint8Array ? payloadBytes : new Uint8Array(payloadBytes || 0);
  const len = body.byteLength;
  let header;
  if (len < 126) {
    header = new Uint8Array([0x80 | (opcode & 0x0f), len]);
  } else if (len < 65536) {
    header = new Uint8Array([0x80 | (opcode & 0x0f), 126, (len >> 8) & 0xff, len & 0xff]);
  } else {
    header = new Uint8Array([0x80 | (opcode & 0x0f), 127, 0, 0, 0, 0, (len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff]);
  }
  const out = new Uint8Array(header.byteLength + len);
  out.set(header, 0);
  out.set(body, header.byteLength);
  return out;
}

function concatBytes(left, right) {
  if (!left || left.byteLength === 0) return right instanceof Uint8Array ? new Uint8Array(right) : new Uint8Array(right || 0);
  const r = right instanceof Uint8Array ? right : new Uint8Array(right || 0);
  const merged = new Uint8Array(left.byteLength + r.byteLength);
  merged.set(left, 0);
  merged.set(r, left.byteLength);
  return merged;
}

function mergeChunks(chunks, totalBytes) {
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    out.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  return out;
}

/** 创建单连接 RFC 6455 帧解码与多帧分片重组解析器（支持穿插 Ping/Pong 控制帧与 OOM 载荷上限拦截）。 */
export function createWsConnectionParser({
  maxMessageBytes = DEFAULT_MAX_MESSAGE_BYTES,
  onMessage,
  onPing,
  onCloseFrame,
  onProtocolError,
  onFragmentReassembled,
}) {
  let pending = new Uint8Array(0);
  let fragOpcode = 0;
  let fragChunks = [];
  let fragTotalBytes = 0;
  let closed = false;

  function reset() {
    pending = new Uint8Array(0);
    fragOpcode = 0;
    fragChunks = [];
    fragTotalBytes = 0;
  }

  function push(chunk) {
    if (closed) return;
    pending = concatBytes(pending, chunk);
    while (!closed && pending.byteLength >= 2) {
      const fin = (pending[0] & 0x80) !== 0;
      const opcode = pending[0] & 0x0f;
      const masked = (pending[1] & 0x80) !== 0;
      let payloadLen = pending[1] & 0x7f;
      let offset = 2;
      if (payloadLen === 126) {
        if (pending.byteLength < 4) break;
        payloadLen = (pending[2] << 8) | pending[3];
        offset = 4;
      } else if (payloadLen === 127) {
        if (pending.byteLength < 10) break;
        const hi = ((pending[2] << 24) | (pending[3] << 16) | (pending[4] << 8) | pending[5]) >>> 0;
        const lo = ((pending[6] << 24) | (pending[7] << 16) | (pending[8] << 8) | pending[9]) >>> 0;
        payloadLen = hi * 4294967296 + lo;
        offset = 10;
      }

      const isControl = (opcode & 0x08) !== 0;
      if (isControl && (!fin || payloadLen > MAX_CONTROL_PAYLOAD_BYTES)) {
        closed = true; reset();
        onProtocolError?.(1002, 'invalid_control_frame', { opcode, payloadLen });
        return;
      }
      if (!isControl) {
        const projected = opcode === 0x00 ? fragTotalBytes + payloadLen : payloadLen;
        if (projected > maxMessageBytes) {
          closed = true; reset();
          onProtocolError?.(1009, 'payload_too_large', { attemptedBytes: projected, maxMessageBytes });
          return;
        }
      }

      const maskOffset = offset;
      const bodyOffset = masked ? offset + 4 : offset;
      const frameEnd = bodyOffset + payloadLen;
      if (pending.byteLength < frameEnd) break;

      const payload = new Uint8Array(payloadLen);
      if (masked) {
        for (let i = 0; i < payloadLen; i += 1) payload[i] = pending[bodyOffset + i] ^ pending[maskOffset + (i & 3)];
      } else {
        payload.set(pending.subarray(bodyOffset, frameEnd));
      }
      pending = pending.subarray(frameEnd);

      if (opcode === 0x08) { closed = true; reset(); onCloseFrame?.(); return; }
      if (opcode === 0x09) { onPing?.(payload); continue; }
      if (opcode === 0x0a) continue;

      if (opcode === 0x01 || opcode === 0x02) {
        if (fragOpcode !== 0) { closed = true; reset(); onProtocolError?.(1002, 'interleaved_data_frame', { opcode }); return; }
        if (fin) {
          onMessage?.(opcode === 0x02 ? payload : TEXT_DECODER.decode(payload), opcode === 0x02);
        } else {
          fragOpcode = opcode; fragChunks = [payload]; fragTotalBytes = payload.byteLength;
        }
      } else if (opcode === 0x00) {
        if (fragOpcode === 0) { closed = true; reset(); onProtocolError?.(1002, 'unexpected_continuation_frame'); return; }
        fragChunks.push(payload);
        fragTotalBytes += payload.byteLength;
        if (fin) {
          const isBinary = fragOpcode === 0x02;
          const merged = mergeChunks(fragChunks, fragTotalBytes);
          fragOpcode = 0; fragChunks = []; fragTotalBytes = 0;
          onFragmentReassembled?.();
          onMessage?.(isBinary ? merged : TEXT_DECODER.decode(merged), isBinary);
        }
      } else {
        closed = true; reset(); onProtocolError?.(1002, 'unsupported_opcode', { opcode }); return;
      }
    }
  }

  return { push, close: () => { closed = true; reset(); } };
}
