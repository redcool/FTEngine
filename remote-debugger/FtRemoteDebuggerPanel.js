// FtRemoteDebuggerPanel.js — 开发机专业 5 标签远程设备调试工作台（<=360L，纯 textContent / Canvas 2D，0 innerHTML）。
// 顶部设备栏（在线设备切换、本地离线 SVG 二维码接入弹窗、暂停/恢复、诊断 JSON 导出）+ 5 标签（Profiler / Console / Hierarchy / Live Tuning / Capture）。

import { renderQrSvg } from '@ft/common/cross-platform-shell/FtQrSvgGenerator.js';
import { createFtProfilerChartView } from './FtProfilerChartView.js';
import { createFtRemoteDebuggerTabs } from './FtRemoteDebuggerTabs.js';
import { injectFtEditorTheme } from '../editor/FtEditorTheme.js';
const TAB_DEFS = Object.freeze([
  { id: 'profiler', label: '📊 Profiler' }, { id: 'console', label: '📜 Console' },
  { id: 'hierarchy', label: '🌳 Hierarchy' }, { id: 'tuning', label: '🎛️ Live Tuning' }, { id: 'capture', label: '📸 Capture' },
]);

function el(doc, tag, css = '', text = '') {
  const n = doc.createElement(tag);
  if (css) n.style.cssText = css;
  if (text !== '') n.textContent = text;
  return n;
}

function clearChildren(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** 创建并挂载 5 标签远程设备 Debugger 面板。 */
export function createFtRemoteDebuggerPanel(options = {}) {
  const doc = options.doc || options.container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc) throw new Error('createFtRemoteDebuggerPanel 需要有效的 document 对象');
  injectFtEditorTheme(doc);
  const globalObj = options.globalObject || (typeof globalThis !== 'undefined' ? globalThis : {});
  const WsCtor = options.WebSocketImpl !== undefined ? options.WebSocketImpl : globalObj.WebSocket;
  const fetchFn = options.fetchImpl !== undefined ? options.fetchImpl : (typeof globalObj.fetch === 'function' ? globalObj.fetch.bind(globalObj) : null);

  let wsUrl = String(options.wsUrl || '').trim();
  if (!wsUrl && globalObj.location?.host && /^https?:$/i.test(String(globalObj.location.protocol || ''))) {
    wsUrl = `${globalObj.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${globalObj.location.host}/__ft_debug_ws`;
  }
  const apiBase = String(options.apiBaseUrl || '').replace(/\/+$/, '');
  let sessionToken = String(options.sessionToken || '').trim();
  let primaryLanIp = '127.0.0.1';
  let activeTabId = String(options.initialTab || 'profiler');
  let selectedDeviceId = '';
  let paused = false;
  let disposed = false;
  let hostWs = null;
  let reconnectTimer = null;
  let cmdCounter = 0;

  const devicesById = new Map();
  let latestHierarchy = null;
  let latestCapture = null;

  const panel = el(
    doc,
    'div',
    'display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#0f172a;border:1px solid #26364d;border-radius:10px;overflow:hidden;color:#e2e8f0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 16px 40px rgba(0,0,0,0.45);position:relative;'
  );
  panel.dataset.ftRemoteDebuggerPanel = '1';

  // 顶部设备状态与控制栏
  const topBar = el(doc, 'div', 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:9px 12px;background:#131f33;border-bottom:1px solid #24364d;');
  const leftGroup = el(doc, 'div', 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;');
  const statusDot = el(doc, 'span', 'display:inline-block;width:9px;height:9px;border-radius:50%;background:#64748b;');
  leftGroup.appendChild(statusDot);
  leftGroup.appendChild(el(doc, 'span', 'font-weight:700;font-size:13.5px;color:#f8fafc;', '📡 Remote Device Debugger'));

  const deviceSelect = el(doc, 'select', 'background:#09101b;color:#38bdf8;border:1px solid #334155;border-radius:5px;padding:4px 8px;font-size:12px;min-width:210px;');
  deviceSelect.addEventListener('change', () => {
    selectedDeviceId = deviceSelect.value;
    updateHeaderStatus();
  });
  leftGroup.appendChild(deviceSelect);

  const rightGroup = el(doc, 'div', 'display:flex;align-items:center;gap:6px;');
  const qrBtn = el(doc, 'button', 'background:#1e293b;color:#38bdf8;border:1px solid #38bdf8;border-radius:5px;padding:4px 9px;font-size:11.5px;cursor:pointer;', '📱 扫码接入设备');
  const pauseBtn = el(doc, 'button', 'background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:5px;padding:4px 9px;font-size:11.5px;cursor:pointer;', '⏸ 暂停');
  const exportBtn = el(doc, 'button', 'background:#1e293b;color:#34d399;border:1px solid #334155;border-radius:5px;padding:4px 9px;font-size:11.5px;cursor:pointer;', '💾 导出诊断 JSON');
  rightGroup.appendChild(qrBtn);
  rightGroup.appendChild(pauseBtn);
  rightGroup.appendChild(exportBtn);
  if (typeof options.onClose === 'function') {
    const closeB = el(doc, 'button', 'background:transparent;color:#94a3b8;border:1px solid #334155;border-radius:5px;padding:3px 8px;cursor:pointer;', '✕');
    closeB.addEventListener('click', () => options.onClose());
    rightGroup.appendChild(closeB);
  }
  topBar.appendChild(leftGroup);
  topBar.appendChild(rightGroup);

  // 扫码接入悬浮弹窗
  const qrModal = el(doc, 'div', 'display:none;position:absolute;top:48px;right:14px;z-index:30;width:270px;background:#111c2d;border:1px solid #38bdf8;border-radius:10px;padding:12px;box-shadow:0 16px 36px rgba(0,0,0,0.65);flex-direction:column;align-items:center;gap:8px;');
  qrModal.appendChild(el(doc, 'div', 'font-weight:700;font-size:12.5px;color:#f8fafc;', '📱 手机 / 真机扫码直连调试台'));
  const qrModalImg = el(doc, 'img', 'width:156px;height:156px;background:#ffffff;border-radius:6px;padding:2px;');
  qrModalImg.alt = 'Remote Debugger Join QR';
  const qrModalUrl = el(doc, 'div', 'font-family:monospace;font-size:10.5px;color:#94a3b8;word-break:break-all;text-align:center;');
  const qrCloseBtn = el(doc, 'button', 'background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:4px;padding:3px 12px;font-size:11px;cursor:pointer;', '关闭');
  qrCloseBtn.addEventListener('click', () => { qrModal.style.display = 'none'; });
  qrModal.appendChild(qrModalImg);
  qrModal.appendChild(qrModalUrl);
  qrModal.appendChild(qrCloseBtn);

  // 5 标签切换栏
  const tabBar = el(doc, 'div', 'display:flex;gap:4px;padding:6px 12px 0;background:#0b1322;border-bottom:1px solid #1e293b;');
  const tabButtons = {};
  for (const t of TAB_DEFS) {
    const b = el(doc, 'button', 'padding:7px 12px;border:none;border-bottom:2px solid transparent;background:transparent;color:#94a3b8;font-weight:600;font-size:12px;cursor:pointer;', t.label);
    b.dataset.tabId = t.id;
    b.addEventListener('click', () => switchTab(t.id));
    tabButtons[t.id] = b;
    tabBar.appendChild(b);
  }

  const contentArea = el(doc, 'div', 'flex:1;min-height:0;overflow-y:auto;padding:10px 12px;background:#0f172a;');

  const profilerView = createFtProfilerChartView({ doc });
  const subTabs = createFtRemoteDebuggerTabs({
    doc,
    sendCommand: (action, args) => sendCommandToSelected(action, args),
  });
  const tabViews = {
    profiler: profilerView.element,
    ...subTabs.views,
  };

  panel.appendChild(topBar);
  panel.appendChild(qrModal);
  panel.appendChild(tabBar);
  panel.appendChild(contentArea);

  function switchTab(tabId) {
    if (!tabViews[tabId]) return;
    activeTabId = tabId;
    for (const [id, btn] of Object.entries(tabButtons)) {
      const active = id === tabId;
      btn.style.color = active ? '#38bdf8' : '#94a3b8';
      btn.style.borderBottomColor = active ? '#38bdf8' : 'transparent';
    }
    clearChildren(contentArea);
    contentArea.appendChild(tabViews[tabId]);
  }

  function refreshJoinQr() {
    const port = globalObj.location?.port || '4181';
    const hostPart = primaryLanIp && primaryLanIp !== '127.0.0.1' ? `${primaryLanIp}:${port}` : (globalObj.location?.host || `127.0.0.1:${port}`);
    const pagePath = options.targetScenePath || globalObj.location?.pathname || '/examples/v1140-build-and-remote-debugger-demo.html';
    const wsTarget = `ws://${hostPart}/__ft_debug_ws`;
    const tokPart = sessionToken ? `&ftDebugToken=${encodeURIComponent(sessionToken)}` : '';
    const joinUrl = `http://${hostPart}${pagePath}?ftDebugHost=${encodeURIComponent(wsTarget)}${tokPart}`;
    qrModalUrl.textContent = joinUrl;
    try {
      qrModalImg.src = renderQrSvg(joinUrl, { ecc: 'M', pixelSize: 200 }).dataUri;
    } catch (qrErr) {
      qrModalUrl.textContent = `${joinUrl} (${qrErr.message})`;
    }
    return joinUrl;
  }

  qrBtn.addEventListener('click', () => {
    refreshJoinQr();
    qrModal.style.display = qrModal.style.display === 'none' ? 'flex' : 'none';
  });
  pauseBtn.addEventListener('click', () => {
    paused = !paused;
    pauseBtn.textContent = paused ? '▶ 恢复' : '⏸ 暂停';
    pauseBtn.style.color = paused ? '#fbbf24' : '#cbd5e1';
  });

  function exportDiagnosticReport() {
    const bundle = {
      exportedAt: new Date().toISOString(),
      selectedDeviceId,
      device: devicesById.get(selectedDeviceId) || null,
      allDevices: Array.from(devicesById.values()),
      metricsHistory: profilerView.getSamples(),
      consoleLogs: subTabs.getLogs(),
      latestHierarchy,
      latestCaptureMeta: latestCapture ? { hasImage: Boolean(latestCapture.imageDataUrl), rhi: latestCapture.rhi, metrics: latestCapture.metrics } : null,
    };
    const json = JSON.stringify(bundle, null, 2);
    options.onExportDiagnostics?.(json, bundle);
    subTabs.pushLog({ level: 'log', message: `[Diagnostics] 已导出完整真机诊断 JSON（${json.length} bytes）` });
    return bundle;
  }
  exportBtn.addEventListener('click', exportDiagnosticReport);

  function formatDevOption(dev) {
    const info = dev.info || {};
    const mark = dev.status === 'online' ? '🟢' : '⚪';
    const resTag = info.resolution ? `${info.resolution} · ` : '';
    const fpsTag = Number.isFinite(Number(dev.lastMetrics?.fps)) ? `${Math.round(dev.lastMetrics.fps)} FPS · ` : '';
    return `${mark} ${info.name || dev.deviceId} (${info.gpu || 'GPU'} · ${resTag}${fpsTag}${dev.status})`;
  }

  function updateHeaderStatus() {
    clearChildren(deviceSelect);
    const list = Array.from(devicesById.values());
    if (list.length === 0) {
      const opt = el(doc, 'option', '', '等待真机或本地探针接入...');
      opt.value = '';
      deviceSelect.appendChild(opt);
      statusDot.style.background = '#64748b';
      return;
    }
    if (!selectedDeviceId || !devicesById.has(selectedDeviceId)) {
      selectedDeviceId = (list.find((d) => d.status === 'online') || list[0]).deviceId;
    }
    for (const dev of list) {
      const opt = el(doc, 'option', '', formatDevOption(dev));
      opt.value = dev.deviceId;
      opt.selected = dev.deviceId === selectedDeviceId;
      deviceSelect.appendChild(opt);
    }
    const cur = devicesById.get(selectedDeviceId);
    statusDot.style.background = cur?.status === 'online' ? '#34d399' : '#f59e0b';
  }

  function sendCommandToSelected(action, args = {}) {
    if (!selectedDeviceId) return false;
    const commandId = `hcmd_${++cmdCounter}`;
    const env = {
      type: 'send_command',
      targetDeviceId: selectedDeviceId,
      sessionToken,
      ts: Date.now(),
      payload: { commandId, action, args },
    };
    if (hostWs && hostWs.readyState === 1) {
      hostWs.send(JSON.stringify(env));
      return commandId;
    }
    if (fetchFn) {
      fetchFn(`${apiBase}/__ft_debug/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(sessionToken ? { 'X-Ft-Debug-Token': sessionToken } : {}) },
        body: JSON.stringify(env),
      }).catch((err) => { if (err) { /* ignore offline */ } });
      return commandId;
    }
    return false;
  }

  function ingestHubEnvelope(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'device_list') {
      devicesById.clear();
      for (const d of msg.payload?.devices || []) devicesById.set(d.deviceId, d);
      for (const l of msg.payload?.recentLogs || []) subTabs.pushLog(l);
      updateHeaderStatus();
      return;
    }
    if (msg.type === 'device_online' && msg.payload) {
      devicesById.set(msg.deviceId, msg.payload);
      updateHeaderStatus();
      return;
    }
    if (msg.type === 'device_offline' && devicesById.has(msg.deviceId)) {
      devicesById.get(msg.deviceId).status = 'offline';
      updateHeaderStatus();
      return;
    }
    if (msg.type === 'metrics' && msg.deviceId && devicesById.has(msg.deviceId)) {
      const dev = devicesById.get(msg.deviceId);
      dev.lastMetrics = msg.payload;
      const opt = Array.from(deviceSelect.options || []).find((o) => o.value === msg.deviceId);
      if (opt) opt.textContent = formatDevOption(dev);
    }
    if (selectedDeviceId && msg.deviceId && msg.deviceId !== selectedDeviceId) return;
    if (msg.type === 'metrics' && !paused) profilerView.pushSample(msg.payload);
    else if (msg.type === 'console' && !paused) {
      subTabs.pushLog(msg.payload);
      const errCnt = subTabs.getLogs().filter((l) => l.level === 'error').length;
      if (tabButtons.console) tabButtons.console.textContent = errCnt > 0 ? `📜 Console (${errCnt} Err)` : '📜 Console';
    } else if (msg.type === 'hierarchy_snapshot') { latestHierarchy = msg.payload; subTabs.updateHierarchy(msg.payload); }
    else if (msg.type === 'capture_frame') { latestCapture = msg.payload; subTabs.updateCapture(msg.payload, msg.ts); }
    else if (msg.type === 'command_result') {
      const p = msg.payload || {};
      if (p.action === 'console_exec' || !p.ok) subTabs.pushLog({ level: p.ok ? 'log' : 'error', message: `[Device Reply] ${p.ok ? p.result : p.error}` });
    }
  }

  async function bootstrapHubInfo() {
    if (!fetchFn) return;
    try {
      const [infoRes, devRes] = await Promise.all([
        fetchFn(`${apiBase}/__ft_debug/info`),
        fetchFn(`${apiBase}/__ft_build/devices`).catch(() => null),
      ]);
      if (infoRes && infoRes.ok) {
        const info = await infoRes.json();
        if (info.sessionToken && !sessionToken) sessionToken = info.sessionToken;
      }
      if (devRes && devRes.ok) {
        const d = await devRes.json();
        if (d.lan?.primaryIp) primaryLanIp = d.lan.primaryIp;
      }
    } catch (bootErr) {
      if (bootErr) { /* standalone mode */ }
    }
  }

  function connectHostWs() {
    if (disposed || !wsUrl || typeof WsCtor !== 'function') return;
    const fullUrl = sessionToken ? `${wsUrl}${wsUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(sessionToken)}` : wsUrl;
    const sock = new WsCtor(fullUrl);
    hostWs = sock;
    const onOpen = () => {
      if (disposed || hostWs !== sock) return;
      sock.send(JSON.stringify({ type: 'host_subscribe', sessionToken, ts: Date.now(), payload: {} }));
    };
    const onMsg = (ev) => {
      if (typeof ev?.data !== 'string') return;
      try { ingestHubEnvelope(JSON.parse(ev.data)); }
      catch (e) { if (e) { /* skip malformed */ } }
    };
    const onClose = () => {
      if (disposed || hostWs !== sock) return;
      hostWs = null;
      if (options.autoReconnect !== false) {
        reconnectTimer = setTimeout(() => { reconnectTimer = null; connectHostWs(); }, 1500);
        if (typeof reconnectTimer?.unref === 'function') reconnectTimer.unref();
      }
    };
    if (typeof sock.addEventListener === 'function') {
      sock.addEventListener('open', onOpen);
      sock.addEventListener('message', onMsg);
      sock.addEventListener('close', onClose);
      sock.addEventListener('error', onClose);
    } else {
      sock.onopen = onOpen;
      sock.onmessage = onMsg;
      sock.onclose = onClose;
      sock.onerror = onClose;
    }
  }

  switchTab(activeTabId);
  updateHeaderStatus();
  if (options.container) options.container.appendChild(panel);
  if (options.autoConnect !== false) {
    bootstrapHubInfo().finally(() => { if (!disposed) connectHostWs(); });
  }

  return {
    element: panel, profilerView, switchTab,
    getActiveTab: () => activeTabId,
    getSelectedDeviceId: () => selectedDeviceId,
    selectDevice(id) { selectedDeviceId = id; updateHeaderStatus(); },
    sendCommand: sendCommandToSelected,
    ingestHubEnvelope, refreshJoinQr, exportDiagnosticReport,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (hostWs) { try { hostWs.close(); } catch (e) { if (e) { /* noop */ } } hostWs = null; }
      profilerView.dispose(); panel.remove(); devicesById.clear();
    },
  };
}
