// FtEngineMcpBridgeHub.js — FTEngine MCP 本地 HTTP 长轮询控制桥接中心（严格绑定 127.0.0.1，零外部依赖，<=310L）。
// 职责：
//   1. 严格绑定 127.0.0.1（默认 45710，可用 FTENGINE_MCP_BRIDGE_PORT 覆写），仅放行本机 localhost/127.0.0.1 CORS；
//   2. 维护活跃浏览器会话注册表、待执行命令队列与挂起 Promise（即时唤醒长轮询，0 轮询延迟）；
//   3. 原子落盘受控目录 PNG 截图（严禁 .. 越界写盘，先写 .tmp 再 renameSync）。

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_PORT = 45710;
const MAX_BODY_BYTES = 20 * 1024 * 1024; // 支持 4K HD PNG Base64 传输
const SESSION_STALE_MS = 45000;

function isAllowedLocalOrigin(origin) {
  if (!origin || origin === 'null') return true;
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(String(origin));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('payload_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) { resolve({}); return; }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`invalid_json: ${err.message}`));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload, origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };
  if (origin && isAllowedLocalOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  } else {
    headers['Access-Control-Allow-Origin'] = '*';
  }
  headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
  headers['Access-Control-Allow-Headers'] = 'Content-Type';
  res.writeHead(statusCode, headers);
  res.end(JSON.stringify(payload));
}

/**
 * 创建本地 127.0.0.1 控制桥接服务端（连接 Node MCP Server 与浏览器 FtEngineMcpBridge）。
 */
export function createFtEngineMcpBridgeHub(options = {}) {
  const requestedPort = Number.isInteger(options.port) ? options.port : DEFAULT_PORT;
  const host = '127.0.0.1';
  const defaultScreenshotDir = path.resolve(
    options.screenshotOutputDir || path.join(process.cwd(), 'tmp', 'mcp-screenshots')
  );
  const allowedScreenshotRoots = [
    defaultScreenshotDir,
    ...(Array.isArray(options.allowedScreenshotRoots) ? options.allowedScreenshotRoots.map((r) => path.resolve(r)) : []),
  ];

  /** @type {Map<string, object>} */
  const sessions = new Map();
  /** @type {Map<string, { resolve: Function, reject: Function, timer: any, sessionId: string }>} */
  const pendingRequests = new Map();

  let server = null;
  let boundPort = requestedPort;
  let closed = false;

  function pruneStaleSessions() {
    const now = Date.now();
    for (const [sid, s] of sessions.entries()) {
      if (now - s.lastSeenMs > SESSION_STALE_MS && !s.pollWaiter) {
        sessions.delete(sid);
      }
    }
  }

  function flushPollWaiter(session) {
    if (!session || !session.pollWaiter || session.queue.length === 0) return;
    const waiter = session.pollWaiter;
    session.pollWaiter = null;
    clearTimeout(waiter.timer);
    const cmds = session.queue.splice(0, session.queue.length);
    sendJson(waiter.res, 200, { ok: true, commands: cmds }, waiter.origin);
  }

  function resolveSession(preferredSessionId = null) {
    pruneStaleSessions();
    if (preferredSessionId && sessions.has(preferredSessionId)) {
      return sessions.get(preferredSessionId);
    }
    let latest = null;
    for (const s of sessions.values()) {
      if (!latest || s.lastSeenMs > latest.lastSeenMs) latest = s;
    }
    return latest;
  }

  function getSessionsSummary() {
    pruneStaleSessions();
    return Array.from(sessions.values()).map((s) => ({
      sessionId: s.sessionId,
      sceneName: s.sceneName,
      engineVersion: s.engineVersion,
      url: s.url,
      connectedAtMs: s.connectedAtMs,
      lastSeenMs: s.lastSeenMs,
      polling: Boolean(s.pollWaiter),
    }));
  }

  /** 向活跃浏览器会话派发控制指令并异步等待执行回执。 */
  function dispatchToBrowser(toolName, args = {}, { sessionId = null, timeoutMs = 15000 } = {}) {
    if (closed) return Promise.reject(new Error('BRIDGE_CLOSED'));
    const target = resolveSession(sessionId);
    if (!target) {
      return Promise.reject(
        new Error(`NO_BROWSER_SESSION: No live FTEngine browser page connected to http://${host}:${boundPort}`)
      );
    }
    const requestId = `req_${crypto.randomBytes(6).toString('hex')}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(requestId);
        reject(new Error(`BRIDGE_TIMEOUT: Tool ${toolName} timed out after ${timeoutMs}ms`));
      }, Math.max(500, Number(timeoutMs) || 15000));

      pendingRequests.set(requestId, { resolve, reject, timer, sessionId: target.sessionId });
      target.queue.push({ requestId, tool: toolName, args });
      flushPollWaiter(target);
    });
  }

  function isPathInsideRoot(targetPath, rootDir) {
    const rel = path.relative(rootDir, targetPath);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  /** 将浏览器回传的 PNG Base64 DataURL 原子写入受控目录，严格禁止路径穿越。 */
  function saveScreenshotDataUrl(dataUrl, { filename = null, outputDir = null } = {}) {
    const str = String(dataUrl || '');
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(str);
    if (!m) throw new Error('INVALID_PNG_DATA_URL: expected data:image/png;base64,...');
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length < 32 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
      throw new Error('INVALID_PNG_HEADER: decoded buffer is not a valid PNG');
    }

    const baseDir = outputDir ? path.resolve(outputDir) : defaultScreenshotDir;
    const isAllowedDir =
      baseDir === defaultScreenshotDir ||
      allowedScreenshotRoots.some((r) => baseDir === r || isPathInsideRoot(baseDir, r));
    if (!isAllowedDir) {
      throw new Error(`FORBIDDEN_SCREENSHOT_DIR: ${baseDir} is outside allowed screenshot roots`);
    }

    const rawName = String(filename || `ftengine_mcp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.png`);
    const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_');
    const finalName = safeName.toLowerCase().endsWith('.png') ? safeName : `${safeName}.png`;
    fs.mkdirSync(baseDir, { recursive: true });

    const finalPath = path.join(baseDir, finalName);
    if (!isPathInsideRoot(finalPath, baseDir)) {
      throw new Error('FORBIDDEN_SCREENSHOT_PATH: path traversal blocked');
    }

    const tmpPath = `${finalPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, finalPath);

    return {
      filePath: finalPath.replace(/\\/g, '/'),
      bytes: buf.length,
      mimeType: 'image/png',
    };
  }

  async function handleHttpRequest(req, res) {
    const origin = req.headers.origin || '';
    if (origin && !isAllowedLocalOrigin(origin)) {
      sendJson(res, 403, { ok: false, error: 'forbidden_origin' }, origin);
      return;
    }
    if (req.method === 'OPTIONS') {
      sendJson(res, 204, {}, origin);
      return;
    }

    const parsedUrl = new URL(req.url || '/', `http://${host}:${boundPort}`);
    const pathname = parsedUrl.pathname;

    if (req.method === 'GET' && pathname === '/bridge/health') {
      sendJson(res, 200, { ok: true, host, port: boundPort, sessions: getSessionsSummary() }, origin);
      return;
    }

    if (req.method === 'POST' && pathname === '/bridge/register') {
      try {
        const body = await readJsonBody(req);
        const sid = String(body.sessionId || `sess_${crypto.randomBytes(5).toString('hex')}`);
        const prev = sessions.get(sid);
        const now = Date.now();
        sessions.set(sid, {
          sessionId: sid,
          sceneName: String(body.sceneName || 'UntitledScene'),
          engineVersion: String(body.engineVersion || 'unknown'),
          url: String(body.url || ''),
          connectedAtMs: prev ? prev.connectedAtMs : now,
          lastSeenMs: now,
          queue: prev ? prev.queue : [],
          pollWaiter: prev ? prev.pollWaiter : null,
        });
        sendJson(res, 200, { ok: true, sessionId: sid, port: boundPort }, origin);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, origin);
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/bridge/poll') {
      const sid = String(parsedUrl.searchParams.get('sessionId') || '');
      const session = sessions.get(sid);
      if (!session) {
        sendJson(res, 404, { ok: false, error: 'unknown_session' }, origin);
        return;
      }
      session.lastSeenMs = Date.now();
      if (session.queue.length > 0) {
        const cmds = session.queue.splice(0, session.queue.length);
        sendJson(res, 200, { ok: true, commands: cmds }, origin);
        return;
      }
      if (session.pollWaiter) {
        clearTimeout(session.pollWaiter.timer);
        sendJson(session.pollWaiter.res, 200, { ok: true, commands: [] }, session.pollWaiter.origin);
        session.pollWaiter = null;
      }
      const timeoutMs = Math.max(500, Math.min(25000, Number(parsedUrl.searchParams.get('timeoutMs')) || 12000));
      const timer = setTimeout(() => {
        if (session.pollWaiter?.res === res) {
          session.pollWaiter = null;
          sendJson(res, 200, { ok: true, commands: [] }, origin);
        }
      }, timeoutMs);
      session.pollWaiter = { res, timer, origin };
      req.on('close', () => {
        if (session.pollWaiter?.res === res) {
          clearTimeout(timer);
          session.pollWaiter = null;
        }
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/bridge/result') {
      try {
        const body = await readJsonBody(req);
        const rid = String(body.requestId || '');
        const pending = pendingRequests.get(rid);
        if (body.sessionId && sessions.has(body.sessionId)) {
          sessions.get(body.sessionId).lastSeenMs = Date.now();
        }
        if (pending) {
          pendingRequests.delete(rid);
          clearTimeout(pending.timer);
          if (body.ok) pending.resolve(body.result);
          else pending.reject(new Error(String(body.error || 'browser_execution_failed')));
        }
        sendJson(res, 200, { ok: true }, origin);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, origin);
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/bridge/unregister') {
      try {
        const body = await readJsonBody(req);
        const sid = String(body.sessionId || '');
        const s = sessions.get(sid);
        if (s?.pollWaiter) {
          clearTimeout(s.pollWaiter.timer);
          sendJson(s.pollWaiter.res, 200, { ok: true, commands: [] }, s.pollWaiter.origin);
        }
        sessions.delete(sid);
        sendJson(res, 200, { ok: true }, origin);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, origin);
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'not_found' }, origin);
  }

  function start() {
    return new Promise((resolve, reject) => {
      server = http.createServer((req, res) => {
        handleHttpRequest(req, res).catch((err) => {
          if (!res.headersSent) sendJson(res, 500, { ok: false, error: err.message }, '');
        });
      });
      server.once('error', reject);
      server.listen(requestedPort, host, () => {
        const addr = server.address();
        boundPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
        resolve({ host, port: boundPort });
      });
    });
  }

  function close() {
    if (closed) return Promise.resolve();
    closed = true;
    for (const [, p] of pendingRequests.entries()) {
      clearTimeout(p.timer);
      p.reject(new Error('BRIDGE_CLOSED'));
    }
    pendingRequests.clear();
    for (const s of sessions.values()) {
      if (s.pollWaiter) {
        clearTimeout(s.pollWaiter.timer);
        try { sendJson(s.pollWaiter.res, 200, { ok: true, commands: [] }, s.pollWaiter.origin); } catch (err) {
          if (typeof options.onError === 'function') options.onError(err);
        }
        s.pollWaiter = null;
      }
    }
    sessions.clear();
    return new Promise((resolve) => {
      if (!server) { resolve(); return; }
      server.close(() => resolve());
    });
  }

  return {
    start,
    close,
    dispatchToBrowser,
    saveScreenshotDataUrl,
    getSessionsSummary,
    getPort: () => boundPort,
    getHost: () => host,
    getDefaultScreenshotDir: () => defaultScreenshotDir,
  };
}
