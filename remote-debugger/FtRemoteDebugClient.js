// FtRemoteDebugClient.js — 零侵入轻量设备端远程调试探针（<=320L 且 <18KB，零 DOM/Three 强依赖，零外部 import，零每帧 GC）。
// 支持 URL `?ftDebugHost=...&ftDebugToken=...` 自动唤醒、WebSocket + 指数退避重连 + HTTP `/ingest` 降级、
// 无损拦截 console/onerror/unhandledrejection（环形缓冲防 OOM）、定时遥测推送、远程热调参/指令/场景树/Canvas 抓帧与 100% dispose 还原。

function resolveSearchParams(globalObj) {
  const rawSearch = String(globalObj?.location?.search || '');
  return rawSearch ? new URLSearchParams(rawSearch) : null;
}

function deriveHttpBaseFromWsUrl(wsUrl, globalObj) {
  const clean = String(wsUrl || '').trim();
  if (clean) {
    try {
      const u = new URL(clean);
      return `${u.protocol === 'wss:' ? 'https:' : 'http:'}//${u.host}/__ft_debug`;
    } catch (urlErr) {
      if (urlErr) { /* fallback */ }
    }
  }
  const origin = String(globalObj?.location?.origin || '');
  return origin && origin !== 'null' && /^https?:\/\//i.test(origin) ? `${origin}/__ft_debug` : '';
}

function deriveDefaultWsUrl(globalObj) {
  const loc = globalObj?.location;
  if (!loc || !loc.host || !/^https?:$/i.test(String(loc.protocol || ''))) return '';
  return `${loc.protocol === 'https:' ? 'wss:' : 'ws:'}//${loc.host}/__ft_debug_ws`;
}

function formatConsoleArg(arg) {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
  if (arg === undefined || arg === null) return String(arg);
  if (typeof arg === 'object') {
    try { return JSON.stringify(arg); }
    catch (serErr) { return serErr ? Object.prototype.toString.call(arg) : '[Object]'; }
  }
  return String(arg);
}

/** 挂载设备端轻量远程调试探针。 */
export function attachFtRemoteDebugClient(options = {}) {
  const globalObj = options.globalObject || (typeof globalThis !== 'undefined' ? globalThis : {});
  const params = resolveSearchParams(globalObj);
  const wsUrl = String((params && params.get('ftDebugHost')) || options.hubUrl || options.hostUrl || deriveDefaultWsUrl(globalObj) || '').trim();
  const httpBaseUrl = String(options.httpFallbackUrl || deriveHttpBaseFromWsUrl(wsUrl, globalObj)).replace(/\/+$/, '');
  const sessionToken = String((params && params.get('ftDebugToken')) || options.token || '').trim();
  const deviceId = String((params && params.get('ftDebugDevice')) || options.deviceId || `dev_${Math.random().toString(36).slice(2, 8)}`);

  const WsCtor = options.WebSocketImpl !== undefined ? options.WebSocketImpl : globalObj.WebSocket;
  const fetchFn = options.fetchImpl !== undefined ? options.fetchImpl : (typeof globalObj.fetch === 'function' ? globalObj.fetch.bind(globalObj) : null);
  const targetConsole = options.consoleObject || globalObj.console || null;
  const metricsIntervalMs = Math.max(100, Number(options.metricsIntervalMs) || 500);
  const maxBufferedLogs = Math.max(16, Math.min(500, Number(options.maxBufferedLogs) || 120));
  const baseBackoffMs = Math.max(100, Number(options.baseBackoffMs) || 600);
  const maxBackoffMs = Math.max(baseBackoffMs, Number(options.maxBackoffMs) || 12000);

  const reusableMetrics = {
    fps: 0, frameMs: 0, drawCalls: 0, triangles: 0, vramMb: 0, heapMb: 0,
    thermalPacing: 'vsync_60', passCount: 0, perPassMs: null,
  };
  const logRing = [];
  let ws = null, connected = false, transport = 'idle', reconnectAttempt = 0;
  let reconnectTimer = null, metricsTimer = null, disposed = false, inConsoleHook = false;

  function buildDeviceHelloPayload() {
    const nav = globalObj.navigator || {}, scr = globalObj.screen || {};
    const w = globalObj.innerWidth || scr.width || 1280, h = globalObj.innerHeight || scr.height || 720;
    return {
      name: String(options.deviceName || options.appName || nav.platform || deviceId),
      appName: String(options.appName || 'FTEngine App'),
      scene: String(options.sceneName || globalObj.location?.pathname?.split('/').pop() || 'active_scene'),
      ua: String(nav.userAgent || 'NodeProbe'),
      platform: String(options.platform || nav.platform || 'web'),
      gpu: String(options.gpuRenderer || 'WebGPU / WebGL2'),
      resolution: `${w}x${h}`,
      dpr: Number((Number(globalObj.devicePixelRatio) || 1).toFixed(2)),
      version: String(options.version || '0.36.0.0'),
      url: String(globalObj.location?.href || ''),
    };
  }

  function sendEnvelope(type, payload) {
    if (disposed) return false;
    const env = { type, deviceId, sessionToken, ts: Date.now(), payload };
    if (ws && connected && ws.readyState === 1) {
      try { ws.send(JSON.stringify(env)); return true; }
      catch (wsErr) { if (wsErr) connected = false; }
    }
    if (httpBaseUrl && fetchFn) {
      transport = 'http';
      fetchFn(`${httpBaseUrl}/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(sessionToken ? { 'X-Ft-Debug-Token': sessionToken } : {}) },
        body: JSON.stringify(env),
      })
        .then((r) => (r && r.ok ? r.json() : null))
        .then((body) => { if (Array.isArray(body?.commands)) for (const c of body.commands) handleIncomingEnvelope(c); })
        .catch((httpErr) => { if (httpErr) { /* offline quiet */ } });
      return true;
    }
    return false;
  }

  function flushBufferedLogs() {
    while (logRing.length > 0 && (connected || (httpBaseUrl && fetchFn))) sendEnvelope('console', logRing.shift());
  }

  function collectMetricsSnapshot() {
    if (typeof options.getMetrics === 'function') {
      const custom = options.getMetrics(reusableMetrics);
      if (custom && custom !== reusableMetrics && typeof custom === 'object') Object.assign(reusableMetrics, custom);
    }
    const perfMem = globalObj.performance?.memory;
    if (perfMem && Number.isFinite(perfMem.usedJSHeapSize) && !reusableMetrics.heapMb) {
      reusableMetrics.heapMb = Number((perfMem.usedJSHeapSize / (1024 * 1024)).toFixed(2));
    }
    return reusableMetrics;
  }

  async function executeRemoteCommand(cmdPayload = {}) {
    const commandId = String(cmdPayload.commandId || '');
    const action = String(cmdPayload.action || 'custom');
    const args = cmdPayload.args !== undefined ? cmdPayload.args : cmdPayload;
    try {
      if (action === 'config_patch' || action === 'live_tuning') {
        const applied = typeof options.applyConfigPatch === 'function'
          ? await options.applyConfigPatch(args)
          : (options.configRegistry && args?.domain && args?.path ? options.configRegistry.setParam(args.domain, args.path, args.value) : null);
        sendEnvelope('command_result', { commandId, action, ok: true, result: applied ?? args });
      } else if (action === 'console_exec') {
        const cmdText = String(args?.command ?? args ?? '').trim();
        const out = typeof options.onConsoleCommand === 'function' ? await options.onConsoleCommand(cmdText, args) : `ACK: ${cmdText}`;
        sendEnvelope('command_result', { commandId, action, ok: true, result: String(out ?? 'OK') });
      } else if (action === 'request_hierarchy') {
        const tree = typeof options.getHierarchy === 'function' ? await options.getHierarchy(args) : { nodes: [], soaPools: [] };
        sendEnvelope('hierarchy_snapshot', tree);
        sendEnvelope('command_result', { commandId, action, ok: true, result: 'hierarchy_sent' });
      } else if (action === 'set_node_visible' || action === 'inspect_node') {
        const res = typeof options.onHierarchyAction === 'function' ? await options.onHierarchyAction(action, args) : null;
        if (typeof options.getHierarchy === 'function') sendEnvelope('hierarchy_snapshot', await options.getHierarchy(args));
        sendEnvelope('command_result', { commandId, action, ok: true, result: res ?? 'updated' });
      } else if (action === 'request_capture') {
        let cap = typeof options.captureCanvas === 'function' ? await options.captureCanvas(args) : null;
        if (!cap && options.canvas && typeof options.canvas.toDataURL === 'function') {
          cap = { imageDataUrl: options.canvas.toDataURL('image/jpeg', Math.max(0.2, Math.min(0.95, Number(args?.quality) || 0.78))) };
        }
        const mSnap = collectMetricsSnapshot();
        const frameData = typeof cap === 'string'
          ? { commandId, imageDataUrl: cap, metrics: { ...mSnap } }
          : { commandId, imageDataUrl: cap?.imageDataUrl || '', rhi: cap?.rhi || null, metrics: { ...mSnap, ...(cap?.metrics || {}) } };
        sendEnvelope('capture_frame', frameData);
        sendEnvelope('command_result', { commandId, action, ok: true, result: 'capture_sent' });
      } else if (action === 'reload') {
        sendEnvelope('command_result', { commandId, action, ok: true, result: 'reloading' });
        if (typeof options.onReload === 'function') options.onReload();
        else globalObj.location?.reload?.();
      } else {
        const customRes = typeof options.onCustomCommand === 'function' ? await options.onCustomCommand(action, args) : null;
        sendEnvelope('command_result', { commandId, action, ok: true, result: customRes });
      }
    } catch (cmdErr) {
      sendEnvelope('command_result', { commandId, action, ok: false, error: String(cmdErr?.message || cmdErr) });
    }
  }

  function handleIncomingEnvelope(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'command') executeRemoteCommand(msg.payload || {});
    else if (msg.type === 'hello_ack') options.onConnected?.(msg.payload);
  }

  function scheduleReconnect() {
    if (disposed || reconnectTimer || options.autoReconnect === false) return;
    const delay = Math.min(maxBackoffMs, baseBackoffMs * Math.pow(2, Math.min(6, reconnectAttempt++)));
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connectTransport(); }, delay);
    if (typeof reconnectTimer?.unref === 'function') reconnectTimer.unref();
  }

  function connectTransport() {
    if (disposed) return;
    if (wsUrl && typeof WsCtor === 'function') {
      try {
        const fullWsUrl = sessionToken ? `${wsUrl}${wsUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(sessionToken)}` : wsUrl;
        const sock = new WsCtor(fullWsUrl);
        ws = sock;
        const onOpen = () => {
          if (disposed || ws !== sock) return;
          connected = true; transport = 'ws'; reconnectAttempt = 0;
          sendEnvelope('hello', buildDeviceHelloPayload());
          flushBufferedLogs();
        };
        const onMsg = (ev) => {
          if (typeof ev?.data !== 'string' || !ev.data) return;
          try { handleIncomingEnvelope(JSON.parse(ev.data)); }
          catch (parseErr) { if (parseErr) { /* ignore malformed */ } }
        };
        const onCloseOrErr = () => {
          if (ws !== sock) return;
          connected = false; ws = null; scheduleReconnect();
        };
        if (typeof sock.addEventListener === 'function') {
          sock.addEventListener('open', onOpen); sock.addEventListener('message', onMsg);
          sock.addEventListener('close', onCloseOrErr); sock.addEventListener('error', onCloseOrErr);
        } else {
          sock.onopen = onOpen; sock.onmessage = onMsg; sock.onclose = onCloseOrErr; sock.onerror = onCloseOrErr;
        }
        return;
      } catch (ctorErr) {
        if (ctorErr) connected = false;
      }
    }
    if (httpBaseUrl && fetchFn) {
      transport = 'http';
      sendEnvelope('hello', buildDeviceHelloPayload());
      flushBufferedLogs();
    }
  }

  const savedConsole = {};
  if (options.interceptConsole !== false && targetConsole) {
    for (const level of ['log', 'warn', 'error']) {
      if (typeof targetConsole[level] !== 'function') continue;
      savedConsole[level] = targetConsole[level];
      targetConsole[level] = (...args) => {
        savedConsole[level].apply(targetConsole, args);
        if (disposed || inConsoleHook) return;
        inConsoleHook = true;
        try {
          const errArg = args.find((a) => a instanceof Error);
          let stackStr = errArg?.stack ? String(errArg.stack) : '';
          if (!stackStr && level === 'error') {
            const rawStack = String(new Error().stack || '');
            stackStr = rawStack.split('\n').filter((_, i) => i !== 1).join('\n');
          }
          const item = {
            level, message: args.map(formatConsoleArg).join(' ').slice(0, 2000),
            stack: stackStr.slice(0, 2000), count: 1,
          };
          if (connected) sendEnvelope('console', item);
          else { logRing.push(item); if (logRing.length > maxBufferedLogs) logRing.shift(); }
        } finally {
          inConsoleHook = false;
        }
      };
    }
  }

  const onWindowError = (ev) => {
    if (!disposed) sendEnvelope('console', { level: 'error', message: String(ev?.message || ev?.error?.message || 'Uncaught Error'), stack: String(ev?.error?.stack || ''), count: 1 });
  };
  const onUnhandledRejection = (ev) => {
    if (disposed) return;
    const r = ev?.reason;
    sendEnvelope('console', { level: 'error', message: r instanceof Error ? `${r.name}: ${r.message}` : `UnhandledRejection: ${formatConsoleArg(r)}`, stack: String(r?.stack || ''), count: 1 });
  };
  if (typeof globalObj.addEventListener === 'function') {
    globalObj.addEventListener('error', onWindowError);
    globalObj.addEventListener('unhandledrejection', onUnhandledRejection);
  }

  if (options.autoStart !== false) {
    connectTransport();
    metricsTimer = setInterval(() => {
      if (!disposed && (connected || (transport === 'http' && httpBaseUrl && fetchFn))) sendEnvelope('metrics', collectMetricsSnapshot());
    }, metricsIntervalMs);
    if (typeof metricsTimer?.unref === 'function') metricsTimer.unref();
  }

  const clientApi = {
    deviceId, wsUrl, httpBaseUrl,
    isConnected: () => connected,
    getTransport: () => transport,
    pushMetricsNow: () => sendEnvelope('metrics', collectMetricsSnapshot()),
    pushHierarchyNow: async () => sendEnvelope('hierarchy_snapshot', typeof options.getHierarchy === 'function' ? await options.getHierarchy() : { nodes: [], soaPools: [] }),
    sendLog: (level, message, stack = '') => sendEnvelope('console', { level, message: String(message), stack, count: 1 }),
    connect: connectTransport,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (metricsTimer) { clearInterval(metricsTimer); metricsTimer = null; }
      for (const [lvl, origFn] of Object.entries(savedConsole)) targetConsole[lvl] = origFn;
      if (typeof globalObj.removeEventListener === 'function') {
        globalObj.removeEventListener('error', onWindowError);
        globalObj.removeEventListener('unhandledrejection', onUnhandledRejection);
      }
      if (ws) { try { ws.close(); } catch (closeErr) { if (closeErr) { /* noop */ } } ws = null; }
      connected = false;
      logRing.length = 0;
      if (globalObj.__FT_REMOTE_DEBUG_CLIENT__ === clientApi) delete globalObj.__FT_REMOTE_DEBUG_CLIENT__;
    },
  };
  globalObj.__FT_REMOTE_DEBUG_CLIENT__ = clientApi;
  return clientApi;
}
