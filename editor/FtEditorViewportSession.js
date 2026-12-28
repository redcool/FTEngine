// FtEditorViewportSession.js — FTEditor 单窗口（GameView+Editor）/ 双窗口（独立 SceneView + GameView 多屏协同）与 Edit/Play 双态会话管理器（<=235L）。
// 零 Three.js 依赖、复用已有 DualWindowEditorBridge：
//   - 单窗口（single）：单显示器友好，支持一键切换 Edit(SceneCamera) ↔ Play(GameCamera) 与运行前快照自动保护/回滚；
//   - 双窗口（game_view ↔ scene_view）：多显示器友好，GameView 随时一键弹开独立 3D SceneView 窗口，两窗各自独立相机、各自可自由开关浮动面板且按角色独立持久化布局，通过 BroadcastChannel 毫秒级防回环双向同步变换/选中/光源/渲染状态！

import { createDualWindowEditorBridge, DUAL_EDITOR_ROLES } from './DualWindowEditorBridge.js';

export const VIEWPORT_ROLES = Object.freeze({
  SINGLE: 'single',
  GAME_VIEW: 'game_view',
  SCENE_VIEW: 'scene_view',
});

export const EDIT_PLAY_MODES = Object.freeze({
  EDIT: 'edit',
  PLAY: 'play',
});

export const VIEWPORT_SYNC_EVENTS = Object.freeze({
  TRANSFORM_SYNC: 'ft_viewport_transform_sync',
  SELECTION_SYNC: 'ft_viewport_selection_sync',
  LIGHTS_SYNC: 'ft_viewport_lights_sync',
  RENDER_STATE_SYNC: 'ft_viewport_render_state_sync',
  EDIT_PLAY_SYNC: 'ft_viewport_edit_play_sync',
  SCENE_VIEW_HELLO: 'ft_viewport_scene_view_hello',
  SCENE_VIEW_CLOSED: 'ft_viewport_scene_view_closed',
  FULL_STATE_SNAPSHOT: 'ft_viewport_full_state_snapshot',
});

/** 从 URL 查询参数解析当前浏览器窗口角色（默认 single，含 ?editorRole=scene_view 时自动进入独立 SceneView 视口）。 */
export function resolveViewportRoleFromSearch(searchString = '') {
  const query = new URLSearchParams(String(searchString || ''));
  const rawRole = String(query.get('editorRole') || '').toLowerCase().trim();
  if (rawRole === VIEWPORT_ROLES.SCENE_VIEW) return VIEWPORT_ROLES.SCENE_VIEW;
  if (rawRole === VIEWPORT_ROLES.GAME_VIEW) return VIEWPORT_ROLES.GAME_VIEW;
  return VIEWPORT_ROLES.SINGLE;
}

/** 构造弹出独立 SceneView 窗口的同源 URL（保留当前场景参数，仅附加 editorRole=scene_view 与同步频道）。 */
export function buildSceneViewPopupUrl(currentHref, channelName = 'ft-engine-viewport-sync-v1') {
  const url = new URL(String(currentHref || 'http://127.0.0.1/'));
  url.searchParams.set('editorRole', VIEWPORT_ROLES.SCENE_VIEW);
  url.searchParams.set('editorChannel', String(channelName));
  return url.toString();
}

/** 创建 FTEditor 单/双窗口视口会话与 Edit/Play 态协调器。 */
export function createFtEditorViewportSession({
  role = null,
  windowObject = typeof window !== 'undefined' ? window : null,
  channelName = null,
  BroadcastChannelCtor = typeof globalThis.BroadcastChannel === 'function' ? globalThis.BroadcastChannel : null,
  initialMode = EDIT_PLAY_MODES.EDIT,
  onCaptureEditSnapshot = null,
  onRestoreEditSnapshot = null,
  onEditPlayModeChange = null,
  onRemoteTransform = null,
  onRemoteSelection = null,
  onRemoteLights = null,
  onRemoteRenderState = null,
  onProvideFullSnapshot = null,
  onApplyFullSnapshot = null,
  onPeerStateChange = null,
} = {}) {
  const search = windowObject?.location?.search || '';
  const query = new URLSearchParams(search);
  let activeRole = role || resolveViewportRoleFromSearch(search);
  const resolvedChannel = String(channelName || query.get('editorChannel') || 'ft-engine-viewport-sync-v1');
  let editPlayMode = initialMode === EDIT_PLAY_MODES.PLAY ? EDIT_PLAY_MODES.PLAY : EDIT_PLAY_MODES.EDIT;
  let savedEditSnapshot = null;
  let peerConnected = false;
  let popupWindowRef = null;
  let disposed = false;
  const modeListeners = new Set();

  const bridgeRole = activeRole === VIEWPORT_ROLES.SCENE_VIEW ? DUAL_EDITOR_ROLES.EDITOR : DUAL_EDITOR_ROLES.GAME;
  const bridge = createDualWindowEditorBridge({
    role: bridgeRole,
    channelName: resolvedChannel,
    BroadcastChannelCtor,
    autoConnect: true,
  });

  function setEditPlayMode(nextMode, { restoreSnapshotOnEdit = true, broadcast = true } = {}) {
    const normalized = nextMode === EDIT_PLAY_MODES.PLAY ? EDIT_PLAY_MODES.PLAY : EDIT_PLAY_MODES.EDIT;
    if (normalized === editPlayMode) return editPlayMode;
    if (normalized === EDIT_PLAY_MODES.PLAY) {
      savedEditSnapshot = onCaptureEditSnapshot ? onCaptureEditSnapshot() : null;
    } else if (restoreSnapshotOnEdit && savedEditSnapshot !== null) {
      onRestoreEditSnapshot?.(savedEditSnapshot);
    }
    editPlayMode = normalized;
    onEditPlayModeChange?.(editPlayMode, { hasSnapshot: savedEditSnapshot !== null });
    for (const listener of modeListeners) listener({ mode: editPlayMode, hasSnapshot: savedEditSnapshot !== null });
    if (broadcast) bridge.send(VIEWPORT_SYNC_EVENTS.EDIT_PLAY_SYNC, { mode: editPlayMode });
    return editPlayMode;
  }

  function toggleEditPlayMode(options = {}) {
    return setEditPlayMode(editPlayMode === EDIT_PLAY_MODES.EDIT ? EDIT_PLAY_MODES.PLAY : EDIT_PLAY_MODES.EDIT, options);
  }

  /** 在多显示器模式下从 GameView 随时一键弹开独立 3D SceneView 浏览器窗口。 */
  function openSceneViewWindow({ features = 'width=1360,height=860,menubar=no,toolbar=no' } = {}) {
    if (disposed || !windowObject || typeof windowObject.open !== 'function') return null;
    const popupUrl = buildSceneViewPopupUrl(windowObject.location?.href, resolvedChannel);
    popupWindowRef = windowObject.open(popupUrl, `ft_scene_view_${resolvedChannel}`, features);
    if (activeRole === VIEWPORT_ROLES.SINGLE) {
      activeRole = VIEWPORT_ROLES.GAME_VIEW;
      onPeerStateChange?.({ role: activeRole, peerConnected });
    }
    return popupWindowRef;
  }

  const unsubscribeBridge = bridge.subscribe((message) => {
    if (disposed || !message?.type) return;
    const payload = message.payload || {};
    if (message.type === VIEWPORT_SYNC_EVENTS.SCENE_VIEW_HELLO) {
      peerConnected = true;
      if (activeRole === VIEWPORT_ROLES.SINGLE) activeRole = VIEWPORT_ROLES.GAME_VIEW;
      onPeerStateChange?.({ role: activeRole, peerConnected });
      const fullSnapshot = onProvideFullSnapshot?.();
      if (fullSnapshot) bridge.send(VIEWPORT_SYNC_EVENTS.FULL_STATE_SNAPSHOT, { snapshot: fullSnapshot, mode: editPlayMode });
    } else if (message.type === VIEWPORT_SYNC_EVENTS.SCENE_VIEW_CLOSED) {
      peerConnected = false;
      if (activeRole === VIEWPORT_ROLES.GAME_VIEW) activeRole = VIEWPORT_ROLES.SINGLE;
      onPeerStateChange?.({ role: activeRole, peerConnected });
    } else if (message.type === VIEWPORT_SYNC_EVENTS.FULL_STATE_SNAPSHOT) {
      peerConnected = true;
      onPeerStateChange?.({ role: activeRole, peerConnected });
      if (payload.snapshot) onApplyFullSnapshot?.(payload.snapshot);
      if (payload.mode) setEditPlayMode(payload.mode, { restoreSnapshotOnEdit: false, broadcast: false });
    } else if (message.type === VIEWPORT_SYNC_EVENTS.TRANSFORM_SYNC) {
      onRemoteTransform?.(payload);
    } else if (message.type === VIEWPORT_SYNC_EVENTS.SELECTION_SYNC) {
      onRemoteSelection?.(payload);
    } else if (message.type === VIEWPORT_SYNC_EVENTS.LIGHTS_SYNC) {
      onRemoteLights?.(payload.lights || []);
    } else if (message.type === VIEWPORT_SYNC_EVENTS.RENDER_STATE_SYNC) {
      onRemoteRenderState?.(payload);
    } else if (message.type === VIEWPORT_SYNC_EVENTS.EDIT_PLAY_SYNC) {
      if (payload.mode) setEditPlayMode(payload.mode, { restoreSnapshotOnEdit: false, broadcast: false });
    }
  });

  function handleBeforeUnload() {
    if (activeRole === VIEWPORT_ROLES.SCENE_VIEW) {
      bridge.send(VIEWPORT_SYNC_EVENTS.SCENE_VIEW_CLOSED, {});
    }
  }

  if (windowObject && typeof windowObject.addEventListener === 'function') {
    windowObject.addEventListener('beforeunload', handleBeforeUnload);
  }
  if (activeRole === VIEWPORT_ROLES.SCENE_VIEW) {
    bridge.send(VIEWPORT_SYNC_EVENTS.SCENE_VIEW_HELLO, { role: activeRole });
  }

  return {
    get role() { return activeRole; },
    get editPlayMode() { return editPlayMode; },
    get peerConnected() { return peerConnected; },
    get channelName() { return resolvedChannel; },
    get layoutStorageKey() { return `ft_editor_panel_layout_${activeRole}_v1`; },
    isSceneViewWindow: () => activeRole === VIEWPORT_ROLES.SCENE_VIEW,
    isPlayMode: () => editPlayMode === EDIT_PLAY_MODES.PLAY,
    setEditPlayMode,
    toggleEditPlayMode,
    onModeChange: (listener) => {
      if (typeof listener !== 'function') return () => {};
      modeListeners.add(listener);
      return () => modeListeners.delete(listener);
    },
    openSceneViewWindow,
    syncTransform: (payload) => bridge.send(VIEWPORT_SYNC_EVENTS.TRANSFORM_SYNC, payload),
    syncSelection: (payload) => bridge.send(VIEWPORT_SYNC_EVENTS.SELECTION_SYNC, payload),
    syncLights: (lights) => bridge.send(VIEWPORT_SYNC_EVENTS.LIGHTS_SYNC, { lights }),
    syncRenderState: (patch) => bridge.send(VIEWPORT_SYNC_EVENTS.RENDER_STATE_SYNC, patch),
    announceSceneViewReady: () => bridge.send(VIEWPORT_SYNC_EVENTS.SCENE_VIEW_HELLO, { role: activeRole }),
    notifySceneViewClosed: () => bridge.send(VIEWPORT_SYNC_EVENTS.SCENE_VIEW_CLOSED, {}),
    dispose() {
      if (disposed) return;
      disposed = true;
      handleBeforeUnload();
      if (windowObject && typeof windowObject.removeEventListener === 'function') {
        windowObject.removeEventListener('beforeunload', handleBeforeUnload);
      }
      unsubscribeBridge();
      modeListeners.clear();
      bridge.dispose();
    },
  };
}
