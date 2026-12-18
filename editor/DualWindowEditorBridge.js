// DualWindowEditorBridge.js — 双屏双窗口实时同步桥与 Editor 独占 JSON 写回（FTEngine v0.6.2.0 · 决策 #86 Wave 1A · <= 245L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 支持同源 BroadcastChannel 毫秒级双向同步 + 可选跨端口本地开发服 SSE/POST 中继；
// 角色严格隔离：role='game' 仅读同步绝不写回磁盘 JSON，仅 role='editor' 开放 saveSceneJson (POST /api/editor/save-json)。

export const DUAL_EDITOR_ROLES = Object.freeze({
  GAME: 'game',
  EDITOR: 'editor',
});

export const DUAL_EDITOR_MSG_TYPES = Object.freeze({
  SELECT_OBJECT: 'select_object',
  FOCUS_OBJECT: 'focus_object',
  PROPERTY_EDIT: 'property_edit',
  TRANSPORT_STATE: 'transport_state',
  SCENE_SNAPSHOT: 'scene_snapshot',
  REQUEST_SNAPSHOT: 'request_snapshot',
  JSON_SAVED: 'json_saved',
  PING: 'ping',
  PONG: 'pong',
});

const SSE_NAMED_EVENTS = Object.freeze([...Object.values(DUAL_EDITOR_MSG_TYPES), 'sync']);

function appendClientQueryParams(baseUrl, clientId, role) {
  const sep = String(baseUrl).includes('?') ? '&' : '?';
  return `${baseUrl}${sep}clientId=${encodeURIComponent(clientId)}&role=${encodeURIComponent(role)}`;
}

let bridgeIdSeq = 0;

/**
 * 创建双屏双窗口编辑器实时同步桥。
 */
export function createDualWindowEditorBridge({
  role = DUAL_EDITOR_ROLES.GAME,
  channelName = 'ft-engine-dual-editor-v1',
  syncEndpoint = null,
  saveEndpoint = '/api/editor/save-json',
  BroadcastChannelCtor = typeof globalThis.BroadcastChannel === 'function' ? globalThis.BroadcastChannel : null,
  EventSourceCtor = typeof globalThis.EventSource === 'function' ? globalThis.EventSource : null,
  fetchImpl = typeof globalThis.fetch === 'function' ? (...args) => globalThis.fetch(...args) : null,
  saveHandler = null,
  onMessage = null,
  autoConnect = true,
} = {}) {
  const normalizedRole = role === DUAL_EDITOR_ROLES.EDITOR ? DUAL_EDITOR_ROLES.EDITOR : DUAL_EDITOR_ROLES.GAME;
  bridgeIdSeq += 1;
  const senderId = `${normalizedRole}_${bridgeIdSeq}_${Date.now().toString(36)}`;

  let channel = null;
  let eventSource = null;
  let sseListenerRef = null;
  let connected = false;
  let disposed = false;
  let sentCount = 0;
  let receivedCount = 0;
  let saveCount = 0;
  let lastSavedAtMs = 0;
  const listeners = new Set();
  if (typeof onMessage === 'function') listeners.add(onMessage);

  function dispatchIncoming(rawMsg) {
    if (disposed || !rawMsg || typeof rawMsg !== 'object') return;
    if (rawMsg.senderId && rawMsg.senderId === senderId) return;
    receivedCount += 1;
    if (rawMsg.type === DUAL_EDITOR_MSG_TYPES.PING) {
      send(DUAL_EDITOR_MSG_TYPES.PONG, { role: normalizedRole });
    }
    for (const fn of listeners) {
      fn(rawMsg);
    }
  }

  function connect() {
    if (connected || disposed) return false;
    if (typeof BroadcastChannelCtor === 'function') {
      try {
        channel = new BroadcastChannelCtor(channelName);
        channel.onmessage = (ev) => dispatchIncoming(ev?.data ?? ev);
      } catch (err) {
        console.warn('[DualWindowEditorBridge] BroadcastChannel init failed:', err?.message || err);
        channel = null;
      }
    }
    if (syncEndpoint && typeof EventSourceCtor === 'function') {
      try {
        const sseUrl = appendClientQueryParams(syncEndpoint, senderId, normalizedRole);
        eventSource = new EventSourceCtor(sseUrl);
        sseListenerRef = (ev) => {
          try {
            dispatchIncoming(JSON.parse(ev?.data));
          } catch (parseErr) {
            console.warn('[DualWindowEditorBridge] SSE payload parse error:', parseErr?.message || parseErr);
          }
        };
        eventSource.onmessage = sseListenerRef;
        if (typeof eventSource.addEventListener === 'function') {
          for (let i = 0; i < SSE_NAMED_EVENTS.length; i += 1) {
            eventSource.addEventListener(SSE_NAMED_EVENTS[i], sseListenerRef);
          }
        }
      } catch (err) {
        console.warn('[DualWindowEditorBridge] EventSource init failed:', err?.message || err);
        eventSource = null;
        sseListenerRef = null;
      }
    }
    connected = true;
    return true;
  }

  function send(type, payload = {}) {
    if (disposed) return null;
    const envelope = {
      type: String(type || ''),
      senderId,
      role: normalizedRole,
      timestampMs: Date.now(),
      payload,
    };
    sentCount += 1;
    if (channel && typeof channel.postMessage === 'function') {
      try {
        channel.postMessage(envelope);
      } catch (err) {
        console.warn('[DualWindowEditorBridge] postMessage failed:', err?.message || err);
      }
    }
    if (syncEndpoint && typeof fetchImpl === 'function') {
      Promise.resolve(
        fetchImpl(syncEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(envelope),
        }),
      ).catch((err) => {
        console.warn('[DualWindowEditorBridge] sync POST failed:', err?.message || err);
      });
    }
    return envelope;
  }

  function sendSelectObject(objectUuid, objectName = '', inspection = null) {
    return send(DUAL_EDITOR_MSG_TYPES.SELECT_OBJECT, {
      uuid: String(objectUuid || ''), name: String(objectName || ''),
      inspection: inspection && typeof inspection === 'object' ? inspection : null,
    });
  }

  function sendFocusObject(objectUuid, objectName = '', targetPos = null) {
    return send(DUAL_EDITOR_MSG_TYPES.FOCUS_OBJECT, {
      uuid: String(objectUuid || ''), name: String(objectName || ''),
      targetPos: targetPos ? { x: Number(targetPos.x) || 0, y: Number(targetPos.y) || 0, z: Number(targetPos.z) || 0 } : null,
    });
  }

  function sendPropertyEdit(objectUuid, field, value) {
    return send(DUAL_EDITOR_MSG_TYPES.PROPERTY_EDIT, { uuid: String(objectUuid || ''), field: String(field || ''), value });
  }

  function sendTransportState({ paused, simFrameCount = 0, stepRequested = false } = {}) {
    return send(DUAL_EDITOR_MSG_TYPES.TRANSPORT_STATE, { paused: Boolean(paused), simFrameCount: Number(simFrameCount) || 0, stepRequested: Boolean(stepRequested) });
  }
  function sendSceneSnapshot(snapshot) { return send(DUAL_EDITOR_MSG_TYPES.SCENE_SNAPSHOT, { snapshot }); }
  function requestSceneSnapshot() { return send(DUAL_EDITOR_MSG_TYPES.REQUEST_SNAPSHOT, {}); }

  /**
   * 写回项目 JSON：严格仅允许 role === 'editor' 执行，Game 窗口硬拒绝防竞态脏写！
   */
  async function saveSceneJson(jsonPayload, { path: targetPath = null, filePath = 'scene.json', endpoint = saveEndpoint } = {}) {
    if (disposed) return { ok: false, reason: 'bridge_disposed' };
    if (normalizedRole !== DUAL_EDITOR_ROLES.EDITOR) {
      return { ok: false, reason: 'writeback_forbidden_on_game_window', role: normalizedRole };
    }
    const normalizedPath = String(targetPath || filePath || 'scene.json');
    const bodyObj = { path: normalizedPath, filePath: normalizedPath, data: jsonPayload, savedAtMs: Date.now(), senderId };
    if (typeof saveHandler === 'function') {
      const res = await saveHandler(bodyObj);
      saveCount += 1;
      lastSavedAtMs = bodyObj.savedAtMs;
      send(DUAL_EDITOR_MSG_TYPES.JSON_SAVED, { path: normalizedPath, filePath: normalizedPath, savedAtMs: lastSavedAtMs });
      return { ok: true, mode: 'custom_handler', path: normalizedPath, filePath: normalizedPath, result: res };
    }
    if (typeof fetchImpl !== 'function') {
      return { ok: false, reason: 'no_fetch_transport' };
    }
    try {
      const resp = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyObj),
      });
      if (!resp || resp.ok === false) {
        return { ok: false, reason: 'http_error', status: Number(resp?.status || 0) };
      }
      saveCount += 1;
      lastSavedAtMs = bodyObj.savedAtMs;
      send(DUAL_EDITOR_MSG_TYPES.JSON_SAVED, { path: normalizedPath, filePath: normalizedPath, savedAtMs: lastSavedAtMs });
      return { ok: true, mode: 'http_post', endpoint, path: normalizedPath, filePath: normalizedPath, status: Number(resp.status || 200) };
    } catch (err) {
      console.warn('[DualWindowEditorBridge] saveSceneJson failed:', err?.message || err);
      return { ok: false, reason: 'network_error', error: err?.message || String(err) };
    }
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }
  function disconnect() {
    if (channel?.close) {
      try { channel.close(); } catch (err) { console.warn('[DualWindowEditorBridge] channel close error:', err?.message || err); }
    }
    if (eventSource) {
      if (sseListenerRef && typeof eventSource.removeEventListener === 'function') {
        for (let i = 0; i < SSE_NAMED_EVENTS.length; i += 1) eventSource.removeEventListener(SSE_NAMED_EVENTS[i], sseListenerRef);
      }
      eventSource.onmessage = null;
      if (eventSource.close) {
        try { eventSource.close(); } catch (err) { console.warn('[DualWindowEditorBridge] sse close error:', err?.message || err); }
      }
    }
    channel = null; eventSource = null; sseListenerRef = null; connected = false;
  }
  function dispose() { if (disposed) return; disposed = true; disconnect(); listeners.clear(); }

  if (autoConnect) connect();

  return {
    get role() { return normalizedRole; },
    get canWriteJson() { return normalizedRole === DUAL_EDITOR_ROLES.EDITOR; },
    get senderId() { return senderId; },
    get connected() { return connected; },
    get channelName() { return channelName; },
    connect, disconnect, send, subscribe,
    sendSelectObject, sendFocusObject, sendPropertyEdit, sendTransportState, sendSceneSnapshot, requestSceneSnapshot,
    saveSceneJson,
    getDiagnostics: () => ({
      role: normalizedRole, canWriteJson: normalizedRole === DUAL_EDITOR_ROLES.EDITOR,
      channelName, connected, hasBroadcastChannel: channel !== null, hasEventSource: eventSource !== null,
      sentCount, receivedCount, saveCount, lastSavedAtMs, disposed,
    }),
    dispose,
  };
}
