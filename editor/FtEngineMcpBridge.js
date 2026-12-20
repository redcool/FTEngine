// FtEngineMcpBridge.js — 浏览器运行期 FTEngine MCP 轻量化桥接客户端（FTEngine v0.7.1.0 · 决策 #109 · <=210L）。
// 架构红线：
//   1. 严格位于 FTEngine/editor/ 内，--release 生产构建经 WebBundlePackager 物理剥离 0 B；
//   2. 仅在非发布态且显式启用（enableMcpBridge / ?ftmcp=1 / ?ftmcpPort=...）时激活，绝不污染正常游玩帧率；
//   3. 通过本地 127.0.0.1 长轮询桥接对接 FTEngine/mcp/cli.mjs，离线自动指数退避零报错刷屏，dispose 严格 4 轮 +0/+0。

import { createFtEngineMcpHandlers } from './FtEngineMcpHandlers.js';

const DEFAULT_BRIDGE_PORT = 45710;

function parseMcpUrlParams(locationObj) {
  if (!locationObj?.search) return { requestedByUrl: false, port: DEFAULT_BRIDGE_PORT };
  try {
    const sp = new URLSearchParams(String(locationObj.search));
    const flag = sp.get('ftmcp');
    const portStr = sp.get('ftmcpPort');
    const parsedPort = portStr ? Number(portStr) : DEFAULT_BRIDGE_PORT;
    const validPort = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : DEFAULT_BRIDGE_PORT;
    return {
      requestedByUrl: flag === '1' || flag === 'true' || Boolean(portStr),
      port: validPort,
    };
  } catch (err) {
    return { requestedByUrl: false, port: DEFAULT_BRIDGE_PORT, parseError: err.message };
  }
}

/**
 * 创建并启动浏览器端 FTEngine MCP 实时运行期桥接客户端。
 */
export function createFtEngineMcpBridge(options = {}) {
  const isRelease = options.isRelease === true || (typeof globalThis !== 'undefined' && globalThis.__FT_RELEASE_BUNDLE__ === true);
  if (isRelease) {
    return {
      enabled: false,
      connected: false,
      sessionId: null,
      executeLocal: () => { throw new Error('MCP_STRIPPED_IN_RELEASE'); },
      dispose: () => {},
    };
  }

  const winObj = options.windowObj ?? (typeof globalThis.window !== 'undefined' ? globalThis.window : null);
  const locationObj = options.locationObj ?? winObj?.location ?? null;
  const fetchFn = typeof options.fetchFn === 'function' ? options.fetchFn : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);

  const urlCfg = parseMcpUrlParams(locationObj);
  const port = Number.isInteger(options.port) && options.port > 0 ? options.port : urlCfg.port;
  const bridgeBaseUrl = String(options.bridgeUrl || `http://127.0.0.1:${port}`).replace(/\/+$/, '');
  const autoConnect = options.autoConnect !== false && Boolean(fetchFn);

  const logBuffer = [];
  const maxLogEntries = Math.max(20, Number(options.maxLogEntries) || 120);
  const origConsoleWarn = winObj?.console?.warn || null;
  const origConsoleError = winObj?.console?.error || null;
  let consoleHooked = false;

  function pushLog(level, args) {
    const msg = Array.from(args || []).map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
    logBuffer.push({ level, message: msg, timestampMs: Date.now() });
    if (logBuffer.length > maxLogEntries) logBuffer.shift();
  }

  if (options.captureConsole !== false && winObj?.console && !options.unityWorkspace?.consolePanel) {
    consoleHooked = true;
    winObj.console.warn = (...args) => { pushLog('warn', args); origConsoleWarn?.apply(winObj.console, args); };
    winObj.console.error = (...args) => { pushLog('error', args); origConsoleError?.apply(winObj.console, args); };
  }

  const handlers = createFtEngineMcpHandlers({ ...options, logBuffer });

  let sessionId = String(options.sessionId || `ft_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`);
  let connected = false;
  let disposed = false;
  let pollController = null;
  let retryTimer = null;
  let retryDelayMs = 800;

  async function postJson(endpoint, payload, signal = undefined) {
    if (!fetchFn) return null;
    const res = await fetchFn(`${bridgeBaseUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) throw new Error(`HTTP_${res.status}`);
    return res.json();
  }

  async function registerSession(signal) {
    const reg = await postJson('/bridge/register', {
      sessionId,
      sceneName: String(options.sceneName || options.scene?.name || 'ActiveScene'),
      engineVersion: String(options.engineVersion || '0.7.1.0'),
      url: String(locationObj?.href || ''),
    }, signal);
    if (reg?.sessionId) sessionId = String(reg.sessionId);
    connected = true;
    retryDelayMs = 800;
  }

  async function executeAndReply(cmd) {
    const requestId = cmd.requestId;
    try {
      const result = await handlers.execute(cmd.tool, cmd.args || {});
      await postJson('/bridge/result', { requestId, sessionId, ok: true, result });
    } catch (err) {
      await postJson('/bridge/result', { requestId, sessionId, ok: false, error: err?.message || String(err) });
    }
  }

  async function pollLoop() {
    while (!disposed && fetchFn) {
      pollController = typeof AbortController === 'function' ? new AbortController() : null;
      const signal = pollController?.signal;
      try {
        if (!connected) {
          await registerSession(signal);
        }
        const res = await fetchFn(
          `${bridgeBaseUrl}/bridge/poll?sessionId=${encodeURIComponent(sessionId)}&timeoutMs=12000`,
          { method: 'GET', signal }
        );
        if (res.status === 404) {
          connected = false;
          continue;
        }
        if (!res.ok) throw new Error(`POLL_HTTP_${res.status}`);
        const data = await res.json();
        const commands = Array.isArray(data?.commands) ? data.commands : [];
        for (let i = 0; i < commands.length; i += 1) {
          if (disposed) break;
          await executeAndReply(commands[i]);
        }
      } catch (err) {
        if (disposed || err?.name === 'AbortError') break;
        connected = false;
        await new Promise((resolve) => {
          retryTimer = setTimeout(resolve, retryDelayMs);
        });
        retryTimer = null;
        retryDelayMs = Math.min(5000, Math.round(retryDelayMs * 1.5));
      }
    }
  }

  if (autoConnect) {
    pollLoop();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (pollController) {
      try { pollController.abort(); } catch (err) { pushLog('warn', [err?.message]); }
      pollController = null;
    }
    if (connected && fetchFn) {
      fetchFn(`${bridgeBaseUrl}/bridge/unregister`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
        keepalive: true,
      }).catch((err) => { pushLog('warn', [err?.message]); });
    }
    connected = false;
    if (consoleHooked && winObj?.console) {
      if (origConsoleWarn) winObj.console.warn = origConsoleWarn;
      if (origConsoleError) winObj.console.error = origConsoleError;
      consoleHooked = false;
    }
    if (winObj && winObj.__ftMcpBridge === api) {
      delete winObj.__ftMcpBridge;
    }
  }

  const api = {
    enabled: true,
    bridgeBaseUrl,
    get connected() { return connected; },
    get sessionId() { return sessionId; },
    executeLocal: (toolName, args = {}) => handlers.execute(toolName, args),
    dispose,
  };

  if (winObj) winObj.__ftMcpBridge = api;
  return api;
}

export function shouldAutoEnableMcpBridge(options = {}) {
  if (options.enableMcpBridge === true) return true;
  if (options.enableMcpBridge === false) return false;
  const loc = options.locationObj ?? (typeof globalThis.location !== 'undefined' ? globalThis.location : null);
  return parseMcpUrlParams(loc).requestedByUrl;
}
