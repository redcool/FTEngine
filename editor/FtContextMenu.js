// FtContextMenu.js — FTEditor 全局浏览器右键拦截 + 飞行/短按智能区分 + 全对象上下文菜单独立组件（<=280L · 0 innerHTML）。
// 严格位于 FTEngine/editor/ 内，--release 正式发包 0 B 物理剥离：
//   1. 全局禁止弹出浏览器默认右键菜单（自动豁免 <input>/<textarea>/contentEditable 文本输入框）；
//   2. 右键拖拽 (>dragThresholdPx) 100% 留给相机飞行，右键短按 (<=dragThresholdPx) 自动拾取并弹出上下文专属菜单；
//   3. 支持 3D 物体 / 主方向光 / 点聚光 / 相机 / 音频声源 / GiVolume / 空白视口与大纲节点，自动防屏幕四边溢出。

import { injectFtEditorTheme } from './FtEditorTheme.js';

const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

/** 判断事件目标是否为允许浏览器原生复制/粘贴右键菜单的文本编辑框。 */
export function isTextEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.isContentEditable === true || String(target.contentEditable || '').toLowerCase() === 'true') return true;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return !target.disabled;
  if (tag === 'INPUT') {
    const t = String(target.type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(t) && !target.disabled;
  }
  return false;
}

/** 安装全局浏览器原生右键菜单拦截器（豁免文本编辑框，dispose 100% 卸载零残留）。 */
export function installGlobalContextMenuBlocker({
  windowObj = typeof window !== 'undefined' ? window : null,
  docObj = typeof document !== 'undefined' ? document : null,
} = {}) {
  const host = windowObj && typeof windowObj.addEventListener === 'function' ? windowObj : docObj;
  let blockedCount = 0;
  let disposed = false;
  const onContextMenu = (ev) => {
    if (disposed || !ev) return;
    if (isTextEditableTarget(ev.target)) return;
    ev.preventDefault?.();
    blockedCount += 1;
  };
  host?.addEventListener?.('contextmenu', onContextMenu);
  return {
    getBlockedCount: () => blockedCount,
    handleEvent: onContextMenu,
    dispose() {
      if (disposed) return;
      disposed = true;
      host?.removeEventListener?.('contextmenu', onContextMenu);
    },
  };
}

/** 按目标实体类型生成统一 Unity/UE 风格上下文操作菜单项数组。 */
export function buildStandardEntityMenuItems(entity, actions = {}) {
  if (!entity || entity.kind === 'blank') {
    const items = [
      actions.onCreateDirectionalLight && { id: 'create_dir_light', label: '☀ 新建 DirectionalLight (主平行光)', shortcut: 'Sun', onClick: () => actions.onCreateDirectionalLight() },
      actions.onCreatePointLight && { id: 'create_point_light', label: '💡 新建 PointLight (点光源)', onClick: () => actions.onCreatePointLight() },
      actions.onCreateSpotLight && { id: 'create_spot_light', label: '🔦 新建 SpotLight (聚光灯)', onClick: () => actions.onCreateSpotLight() },
      actions.onCreateAudioSource && { id: 'create_audio', label: '🔊 新建 AudioSource (3D 声源)', onClick: () => actions.onCreateAudioSource() },
      actions.onCreateGiVolume && { id: 'create_givol', label: '📦 新建 GiVolume (全局光体积)', onClick: () => actions.onCreateGiVolume() },
      { separator: true },
      actions.onToggleOutliner && { id: 'toggle_outliner', label: '📋 显示/隐藏 场景大纲', shortcut: 'O', onClick: () => actions.onToggleOutliner() },
      actions.onToggleInspector && { id: 'toggle_inspector', label: '🎛 显示/隐藏 属性检视器', shortcut: 'I', onClick: () => actions.onToggleInspector() },
      actions.onResetCamera && { id: 'reset_camera', label: '🎥 重置编辑相机视角', onClick: () => actions.onResetCamera() },
    ].filter(Boolean);
    return items.filter((it, idx, arr) => !it.separator || (idx > 0 && idx < arr.length - 1 && !arr[idx - 1].separator));
  }

  const list = [];
  if (actions.onFocus) list.push({ id: 'focus', label: '🎯 聚焦定位到对象', shortcut: 'F', onClick: () => actions.onFocus(entity) });
  if (actions.onInspect) list.push({ id: 'inspect', label: '🔧 在 Inspector 中检视属性', shortcut: 'I', onClick: () => actions.onInspect(entity) });

  if (entity.kind === 'mesh') {
    if (actions.onSetGizmoMode) {
      list.push(
        { separator: true },
        { id: 'gizmo_t', label: '✥ 平移模式 (Translate)', shortcut: 'W', onClick: () => actions.onSetGizmoMode('translate', entity) },
        { id: 'gizmo_r', label: '↻ 旋转模式 (Rotate)', shortcut: 'E', onClick: () => actions.onSetGizmoMode('rotate', entity) },
        { id: 'gizmo_s', label: '⤢ 缩放模式 (Scale)', shortcut: 'R', onClick: () => actions.onSetGizmoMode('scale', entity) },
      );
    }
    if (actions.onMakeMirrorTest) list.push({ id: 'mirror_test', label: '🪞 一键湿滑镜面测试 (SSR)', onClick: () => actions.onMakeMirrorTest(entity) });
    if (actions.onToggleVisible) list.push({ id: 'toggle_vis', label: entity.visible === false ? '👁️ 显示对象' : '👁️ 隐藏对象', onClick: () => actions.onToggleVisible(entity) });
  } else if (entity.kind === 'directional_light' || entity.kind === 'light') {
    if (actions.onToggleEnabled) list.push({ id: 'toggle_light_en', label: entity.enabled === false ? '☀️ 启用光源' : '⚪ 禁用光源', onClick: () => actions.onToggleEnabled(entity) });
    if (actions.onToggleShadow) list.push({ id: 'toggle_shadow', label: entity.castShadow === false ? '🌑 开启实时阴影' : '🌑 关闭实时阴影', onClick: () => actions.onToggleShadow(entity) });
  } else if (entity.kind === 'audio') {
    if (actions.onPreviewAudio) list.push({ id: 'preview_audio', label: '▶️ 触发 3D 声源试听', onClick: () => actions.onPreviewAudio(entity) });
    if (actions.onToggleMute) list.push({ id: 'toggle_mute', label: entity.muted ? '🔊 取消静音' : '🔇 静音声源', onClick: () => actions.onToggleMute(entity) });
  } else if (entity.kind === 'camera' && actions.onToggleCameraPreview) {
    list.push({ id: 'toggle_pip', label: '🖼️ 切换相机画中画预览', onClick: () => actions.onToggleCameraPreview(entity) });
  } else if (entity.kind === 'gi_volume' && actions.onToggleEnabled) {
    list.push({ id: 'toggle_givol', label: entity.enabled === false ? '📦 启用 GiVolume' : '📦 禁用 GiVolume', onClick: () => actions.onToggleEnabled(entity) });
  }

  if (actions.onCopyCoords && Array.isArray(entity.position)) {
    list.push({ id: 'copy_pos', label: '📋 复制世界坐标', onClick: () => actions.onCopyCoords(entity) });
  }
  if (actions.onDelete && entity.deletable !== false) {
    list.push({ separator: true }, { id: 'delete', label: '🗑️ 删除对象', shortcut: 'Del', danger: true, onClick: () => actions.onDelete(entity) });
  }
  return list;
}

/** 创建 FTEditor 全局右键上下文菜单控制器（纯 createElement + textContent，防屏幕四边溢出，dispose 零残留）。 */
export function createFtContextMenu({
  doc = typeof document !== 'undefined' ? document : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  parent = null,
  targetElement = null,
  dragThresholdPx = 5,
  blockNativeContextMenu = true,
  resolveContextItems = null,
  onOpenChange = null,
} = {}) {
  const hostParent = parent || doc?.body || null;
  if (doc) injectFtEditorTheme(doc);
  const blocker = blockNativeContextMenu ? installGlobalContextMenuBlocker({ windowObj, docObj: doc }) : null;
  let menuEl = null, isOpen = false, disposed = false, reqToken = 0, downState = null;

  function clearEl(node) { while (node && node.firstChild) node.removeChild(node.firstChild); }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    if (menuEl) { menuEl.style.display = 'none'; clearEl(menuEl); }
    onOpenChange?.(false);
  }

  function ensureMenuEl() {
    if (menuEl || !doc || !hostParent || typeof doc.createElement !== 'function') return menuEl;
    menuEl = doc.createElement('div');
    menuEl.className = 'ft-ctx-menu';
    menuEl.dataset.ftContextMenu = '1';
    menuEl.style.display = 'none';
    hostParent.appendChild(menuEl);
    return menuEl;
  }

  function clampPosition(clientX, clientY, itemCount) {
    const vw = Math.max(320, Number(windowObj?.innerWidth) || 1440);
    const vh = Math.max(240, Number(windowObj?.innerHeight) || 810);
    const rect = menuEl?.getBoundingClientRect?.();
    const mw = Math.max(180, Number(rect?.width) || 236);
    const mh = Math.max(48, Number(rect?.height) || (itemCount * 28 + 34));
    const x = Math.max(8, Math.min(vw - mw - 8, Math.round(Number(clientX) || 0)));
    const y = Math.max(8, Math.min(vh - mh - 8, Math.round(Number(clientY) || 0)));
    return [x, y];
  }

  function openWithItems(clientX, clientY, items = [], headerTitle = '') {
    if (disposed || !Array.isArray(items) || items.length === 0) { close(); return false; }
    const el = ensureMenuEl();
    if (!el) return false;
    clearEl(el);
    if (headerTitle) {
      const hdr = doc.createElement('div');
      hdr.className = 'ft-ctx-hdr';
      hdr.textContent = String(headerTitle);
      el.appendChild(hdr);
    }
    for (const item of items) {
      if (!item) continue;
      if (item.separator) {
        const sep = doc.createElement('div');
        sep.className = 'ft-ctx-sep';
        el.appendChild(sep);
        continue;
      }
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = `ft-ctx-item${item.danger ? ' danger' : ''}`;
      if (item.id) btn.dataset.ctxAction = String(item.id);
      btn.disabled = Boolean(item.disabled);
      const lbl = doc.createElement('span');
      lbl.textContent = String(item.label || item.id || '');
      btn.appendChild(lbl);
      if (item.shortcut) {
        const kbd = doc.createElement('span');
        kbd.className = 'ft-ctx-kbd';
        kbd.textContent = String(item.shortcut);
        btn.appendChild(kbd);
      }
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation?.();
        if (item.disabled) return;
        close();
        item.onClick?.(item);
      });
      el.appendChild(btn);
    }
    el.style.display = 'block';
    const [cx, cy] = clampPosition(clientX, clientY, items.length);
    el.style.left = `${cx}px`;
    el.style.top = `${cy}px`;
    isOpen = true;
    onOpenChange?.(true);
    return true;
  }

  async function openAt(clientX, clientY, context = {}) {
    if (disposed || typeof resolveContextItems !== 'function') return false;
    const myToken = ++reqToken;
    const res = await resolveContextItems({ clientX, clientY, ...context });
    if (disposed || myToken !== reqToken || !res) { close(); return false; }
    const items = Array.isArray(res) ? res : (res.items || []);
    const title = Array.isArray(res) ? '' : (res.title || '');
    return openWithItems(clientX, clientY, items, title);
  }

  const onPtrDown = (ev) => {
    if (disposed || !ev) return;
    if (menuEl && isOpen && typeof menuEl.contains === 'function' && menuEl.contains(ev.target)) return;
    if (isOpen) close();
    if (ev.button !== 2 || isTextEditableTarget(ev.target)) { downState = null; return; }
    downState = { x: Number(ev.clientX) || 0, y: Number(ev.clientY) || 0, moved: false, target: ev.target };
  };
  const onPtrMove = (ev) => {
    if (!downState || downState.moved) return;
    if (Math.hypot((Number(ev.clientX) || 0) - downState.x, (Number(ev.clientY) || 0) - downState.y) > dragThresholdPx) {
      downState.moved = true;
    }
  };
  const onPtrUp = (ev) => {
    if (!downState || ev?.button !== 2) return;
    const snap = downState; downState = null;
    if (disposed || snap.moved || isTextEditableTarget(ev.target)) return;
    const dist = Math.hypot((Number(ev.clientX) || 0) - snap.x, (Number(ev.clientY) || 0) - snap.y);
    if (dist <= dragThresholdPx) {
      openAt(Number(ev.clientX) || 0, Number(ev.clientY) || 0, { event: ev, target: ev.target || snap.target });
    }
  };
  const onKeyDown = (ev) => { if (isOpen && ev?.code === 'Escape') close(); };
  const onWheel = () => { if (isOpen) close(); };

  const autoBindPointer = typeof resolveContextItems === 'function';
  const listenTarget = autoBindPointer ? (targetElement || windowObj) : null;
  listenTarget?.addEventListener?.('pointerdown', onPtrDown);
  if (autoBindPointer) {
    windowObj?.addEventListener?.('pointermove', onPtrMove);
    windowObj?.addEventListener?.('pointerup', onPtrUp);
  }
  windowObj?.addEventListener?.('keydown', onKeyDown);
  windowObj?.addEventListener?.('wheel', onWheel, { passive: true });
  const onGlobalOutsideDown = (ev) => {
    if (isOpen && menuEl && typeof menuEl.contains === 'function' && !menuEl.contains(ev.target)) close();
  };
  const bindOutsideDown = Boolean(windowObj && (!autoBindPointer || (targetElement && targetElement !== windowObj)));
  if (bindOutsideDown) windowObj.addEventListener?.('pointerdown', onGlobalOutsideDown);

  return {
    openAt,
    openWithItems,
    close,
    classifyGesture: (dx, dy) => (Math.hypot(Number(dx) || 0, Number(dy) || 0) <= dragThresholdPx ? 'context_menu' : 'camera_fly'),
    getBlockedCount: () => blocker?.getBlockedCount() ?? 0,
    get isOpen() { return isOpen; },
    get menuElement() { return menuEl; },
    dispose() {
      if (disposed) return;
      disposed = true;
      close();
      blocker?.dispose();
      listenTarget?.removeEventListener?.('pointerdown', onPtrDown);
      if (autoBindPointer) {
        windowObj?.removeEventListener?.('pointermove', onPtrMove);
        windowObj?.removeEventListener?.('pointerup', onPtrUp);
      }
      windowObj?.removeEventListener?.('keydown', onKeyDown);
      windowObj?.removeEventListener?.('wheel', onWheel);
      if (bindOutsideDown) windowObj.removeEventListener?.('pointerdown', onGlobalOutsideDown);
      menuEl?.remove?.();
      menuEl = null;
    },
  };
}
