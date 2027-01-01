// FtNodeWebSocketServer.js — 零第三方依赖 RFC 6455 Node.js WebSocket 服务端（支持多帧分片重组 + 穿插 Ping/Pong + 载荷防 OOM · <=165L）。

import {
  WS_GUID,
  DEFAULT_MAX_MESSAGE_BYTES,
  encodeWsTextBytes,
  encodeWsCloseCode,
  encodeWsServerFrame,
  createWsConnectionParser,
} from './FtWsFrameCodec.js';

/** 创建轻量纯 Node.js RFC 6455 WebSocket 服务端（仅在 start() 动态加载 node:http/node:crypto，浏览器 ESM 导入 0 报错）。 */
export function createFtNodeWebSocketServer({
  host = '127.0.0.1',
  port = 0,
  maxMessageBytes = DEFAULT_MAX_MESSAGE_BYTES,
  onConnection = null,
  onMessage = null,
  onClose = null,
  onProtocolError = null,
} = {}) {
  const payloadLimit = Math.max(64, Math.floor(Number.isFinite(Number(maxMessageBytes)) ? Number(maxMessageBytes) : DEFAULT_MAX_MESSAGE_BYTES));
  let httpServer = null;
  let boundPort = 0;
  let nextConnId = 1;
  let reassembledFragmentedMessages = 0;
  let oversizeRejectedCount = 0;
  let protocolErrorCount = 0;
  const connections = new Map();

  function attachSocket(socket) {
    const connId = `ws_${nextConnId++}`;
    let closed = false;
    let parser = null;

    const conn = {
      id: connId,
      sendText(text) {
        if (closed || socket.destroyed) return false;
        socket.write(encodeWsServerFrame(encodeWsTextBytes(text), 0x01));
        return true;
      },
      sendBinary(bytes) {
        if (closed || socket.destroyed) return false;
        socket.write(encodeWsServerFrame(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), 0x02));
        return true;
      },
      close(closeCode = 1000) {
        if (closed) return;
        closed = true;
        parser?.close();
        connections.delete(connId);
        if (!socket.destroyed) {
          try { socket.write(encodeWsServerFrame(encodeWsCloseCode(closeCode), 0x08)); } catch (err) { void err; }
          socket.destroy();
        }
        onClose?.(conn, closeCode);
      },
    };

    parser = createWsConnectionParser({
      maxMessageBytes: payloadLimit,
      onMessage: (payload, isBinary) => onMessage?.(conn, payload, isBinary),
      onPing: (payload) => { if (!closed && !socket.destroyed) socket.write(encodeWsServerFrame(payload, 0x0a)); },
      onCloseFrame: () => conn.close(1000),
      onFragmentReassembled: () => { reassembledFragmentedMessages += 1; },
      onProtocolError: (code, reason, detail = {}) => {
        if (code === 1009) oversizeRejectedCount += 1;
        else protocolErrorCount += 1;
        onProtocolError?.(conn, { code, reason, ...detail });
        conn.close(code);
      },
    });

    connections.set(connId, conn);
    socket.setNoDelay?.(true);
    socket.on('data', (chunk) => parser.push(chunk));
    socket.on('close', () => conn.close(1000));
    socket.on('error', () => conn.close(1006));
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
    for (const conn of Array.from(connections.values())) conn.close(1001);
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
    getStats: () => ({
      port: boundPort,
      connectionCount: connections.size,
      maxMessageBytes: payloadLimit,
      reassembledFragmentedMessages,
      oversizeRejectedCount,
      protocolErrorCount,
    }),
  };
}
