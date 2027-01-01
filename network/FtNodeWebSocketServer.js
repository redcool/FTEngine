// FtNodeWebSocketServer.js — 零第三方依赖 RFC 6455 Node.js WebSocket 服务端（仅在 start() 动态加载 node:http/node:crypto，浏览器 ESM 导入 0 报错 · <=175L）。

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function encodeWsServerFrame(payloadBytes, opcode = 0x01) {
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

/** 创建轻量纯 Node.js RFC 6455 WebSocket 服务端（支持文本/二进制帧、客户端掩码解包、Ping/Pong 与零泄漏停服）。 */
export function createFtNodeWebSocketServer({
  host = '127.0.0.1',
  port = 0,
  onConnection = null,
  onMessage = null,
  onClose = null,
} = {}) {
  let httpServer = null;
  let boundPort = 0;
  let nextConnId = 1;
  const connections = new Map();

  function attachSocket(socket) {
    const connId = `ws_${nextConnId++}`;
    let pending = new Uint8Array(0);
    let closed = false;

    const conn = {
      id: connId,
      sendText(text) {
        if (closed || socket.destroyed) return false;
        socket.write(encodeWsServerFrame(TEXT_ENCODER.encode(String(text)), 0x01));
        return true;
      },
      sendBinary(bytes) {
        if (closed || socket.destroyed) return false;
        socket.write(encodeWsServerFrame(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), 0x02));
        return true;
      },
      close() {
        if (closed) return;
        closed = true;
        connections.delete(connId);
        if (!socket.destroyed) {
          try { socket.write(encodeWsServerFrame(new Uint8Array(0), 0x08)); } catch (err) { void err; }
          socket.destroy();
        }
        onClose?.(conn);
      },
    };
    connections.set(connId, conn);
    socket.setNoDelay?.(true);

    socket.on('data', (chunk) => {
      pending = concatBytes(pending, chunk);
      while (pending.byteLength >= 2) {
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

        if (opcode === 0x08) { conn.close(); return; }
        if (opcode === 0x09) { if (!socket.destroyed) socket.write(encodeWsServerFrame(payload, 0x0a)); continue; }
        if (opcode === 0x0a) continue;
        if (opcode === 0x01) onMessage?.(conn, TEXT_DECODER.decode(payload), false);
        else if (opcode === 0x02) onMessage?.(conn, payload, true);
      }
    });

    socket.on('close', () => conn.close());
    socket.on('error', () => conn.close());
    onConnection?.(conn);
  }

  async function start() {
    if (httpServer) return { host, port: boundPort, url: `ws://${host}:${boundPort}` };
    const httpSpec = ['node', 'http'].join(':');
    const cryptoSpec = ['node', 'crypto'].join(':');
    const [{ default: http }, { default: crypto }] = await Promise.all([import(httpSpec), import(cryptoSpec)]);

    httpServer = http.createServer((req, res) => {
      res.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Upgrade Required: WebSocket');
    });

    httpServer.on('upgrade', (req, socket) => {
      const key = String(req.headers['sec-websocket-key'] || '');
      if (!key) { socket.destroy(); return; }
      const accept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
      socket.write([
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '', '',
      ].join('\r\n'));
      attachSocket(socket);
    });

    await new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, host, () => {
        httpServer.off('error', reject);
        const addr = httpServer.address();
        boundPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve();
      });
    });

    return { host, port: boundPort, url: `ws://${host}:${boundPort}` };
  }

  async function stop() {
    for (const conn of Array.from(connections.values())) conn.close();
    connections.clear();
    if (!httpServer) return;
    const srv = httpServer;
    httpServer = null;
    boundPort = 0;
    await new Promise((resolve) => srv.close(() => resolve()));
  }

  return {
    start, stop,
    getPort: () => boundPort,
    getConnectionCount: () => connections.size,
  };
}
