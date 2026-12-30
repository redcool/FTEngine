// FtContextMenu.js — FTEditor 唯一真源右键上下文菜单 + 全局禁原生右键 + 飞行/短按分流（<=268L · 0 Emoji · 16px SVG · --release 0 B）。
// 严格位于 FTEngine/editor/ 内：豁免文本输入框；拖拽 (>5px) 留给相机飞行，短按 (<=5px) 弹出菜单；100% 语义色与 16px SVG 图标，dispose 严守 +0/+0。

import { injectFtEditorTheme } from './FtEditorTheme.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';

const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

/** 判断事件目标是否为允许浏览器原生复制/粘贴右键菜单的文本编辑框。 */
export function isTextEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.isContentEditable === true || String(target.contentEditable || '').toLowerCase() === 'true') return true;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return !target.disabled;
  if (tag === 'INPUT') return !NON_TEXT_INPUT_TYPES.has(String(target.type || 'text').toLowerCase()) && !target.disabled;
  return false;
}

/** 安装全局浏览器原生右键菜单拦截器（豁免文本编辑框，dispose 100% 卸载零残留）。 */
export function installGlobalContextMenuBlocker({
  windowObj = typeof window !== 'undefined' ? window : null,
  docObj = typeof document !== 'undefined' ? document : null,
} = {}) {
  const host = windowObj && typeof windowObj.addEventListener === 'function' ? windowObj : docObj;
  let blockedCount = 0, disposed = false;
  const onContextMenu = (ev) => {
    if (disposed || !ev || isTextEditableTarget(ev.target)) return;
    ev.preventDefault?.();
    blockedCount += 1;
  };
  host?.addEventListener?.('contextmenu', onContextMenu);
  return {
    getBlockedCount: () => blockedCount,
    handleEvent: onContextMenu,
    dispose() { if (disposed) return; disposed = true; host?.removeEventListener?.('contextmenu', onContextMenu); },
  };
}

/** 按目标实体类型生成统一 Unity/UE 风格上下文操作菜单项（全部使用标准 SVG 图标名，0 Emoji）。 */
export function buildStandardEntityMenuItems(entity, actions = {}) {
  if (!entity || entity.kind === 'blank') {
    const items = [
      actions.onCreateDirectionalLight && { id: 'create_dir_light', icon: 'sun', label: '新建 DirectionalLight (主平行光)', shortcut: 'Sun', onClick: () => actions.onCreateDirectionalLight() },
      actions.onCreatePointLight && { id: 'create_point_light', icon: 'point', label: '新建 PointLight (点光源)', onClick: () => actions.onCreatePointLight() },
      actions.onCreateSpotLight && { id: 'create_spot_light', icon: 'spot', label: '新建 SpotLight (聚光灯)', onClick: () => actions.onCreateSpotLight() },
      actions.onCreateAudioSource && { id: 'create_audio', icon: 'audio', label: '新建 AudioSource (3D 声源)', onClick: () => actions.onCreateAudioSource() },
      actions.onCreateGiVolume && { id: 'create_givol', icon: 'volume', label: '新建 GiVolume (全局光体积)', onClick: () => actions.onCreateGiVolume() },
      { separator: true },
      actions.onToggleOutliner && { id: 'toggle_outliner', icon: 'sidebar', label: '显示/隐藏 场景大纲', shortcut: 'O', onClick: () => actions.onToggleOutliner() },
      actions.onToggleInspector && { id: 'toggle_inspector', icon: 'sliders', label: '显示/隐藏 属性检视器', shortcut: 'I', onClick: () => actions.onToggleInspector() },
      actions.onResetCamera && { id: 'reset_camera', icon: 'camera', label: '重置编辑相机视角', onClick: () => actions.onResetCamera() },
    ].filter(Boolean);
    return items.filter((it, idx, arr) => !it.separator || (idx > 0 && idx < arr.length - 1 && !arr[idx - 1].separator));
  }

  const list = [];
  if (actions.onFocus) list.push({ id: 'focus', icon: 'focus', label: '聚焦定位到对象', shortcut: 'F', onClick: () => actions.onFocus(entity) });
  if (actions.onInspect) list.push({ id: 'inspect', icon: 'edit', label: '在 Inspector 中检视属性', shortcut: 'I', onClick: () => actions.onInspect(entity) });

  if (entity.kind === 'mesh') {
    if (actions.onSetGizmoMode) {
      list.push(
        { separator: true },
        { id: 'gizmo_t', icon: 'move', label: '平移模式 (Translate)', shortcut: 'W', onClick: () => actions.onSetGizmoMode('translate', entity) },
        { id: 'gizmo_r', icon: 'rotate', label: '旋转模式 (Rotate)', shortcut: 'E', onClick: () => actions.onSetGizmoMode('rotate', entity) },
        { id: 'gizmo_s', icon: 'scale', label: '缩放模式 (Scale)', shortcut: 'R', onClick: () => actions.onSetGizmoMode('scale', entity) },
      );
    }
    if (actions.onMakeMirrorTest) list.push({ id: 'mirror_test', icon: 'spark', label: '一键湿滑镜面测试 (SSR)', onClick: () => actions.onMakeMirrorTest(entity) });
    if (actions.onToggleVisible) list.push({ id: 'toggle_vis', icon: entity.visible === false ? 'eye' : 'eye-off', label: entity.visible === false ? '显示对象' : '隐藏对象', onClick: () => actions.onToggleVisible(entity) });
  } else if (entity.kind === 'directional_light' || entity.kind === 'light') {
    if (actions.onToggleEnabled) list.push({ id: 'toggle_light_en', icon: 'sun', label: entity.enabled === false ? '启用光源' : '禁用光源', onClick: () => actions.onToggleEnabled(entity) });
    if (actions.onToggleShadow) list.push({ id: 'toggle_shadow', icon: 'sliders', label: entity.castShadow === false ? '开启实时阴影' : '关闭实时阴影', onClick: () => actions.onToggleShadow(entity) });
  } else if (entity.kind === 'audio') {
    if (actions.onPreviewAudio) list.push({ id: 'preview_audio', icon: 'play', label: '触发 3D 声源试听', onClick: () => actions.onPreviewAudio(entity) });
    if (actions.onToggleMute) list.push({ id: 'toggle_mute', icon: 'audio', label: entity.muted ? '取消静音' : '静音声源', onClick: () => actions.onToggleMute(entity) });
  } else if (entity.kind === 'camera' && actions.onToggleCameraPreview) {
    list.push({ id: 'toggle_pip', icon: 'camera', label: '切换相机画中画预览', onClick: () => actions.onToggleCameraPreview(entity) });
  } else if (entity.kind === 'gi_volume' && actions.onToggleEnabled) {
    list.push({ id: 'toggle_givol', icon: 'volume', label: entity.enabled === false ? '启用 GiVolume' : '禁用 GiVolume', onClick: () => actions.onToggleEnabled(entity) });
  }
  if (actions.onToggleLocked) list.push({ id: 'toggle_lock', icon: entity.locked ? 'unlock' : 'lock', label: entity.locked ? '解锁对象' : '锁定对象 (防误删/移)', onClick: () => actions.onToggleLocked(entity) });
  if (actions.onCopyCoords && Array.isArray(entity.position)) list.push({ id: 'copy_pos', icon: 'copy', label: '复制世界坐标', onClick: () => actions.onCopyCoords(entity) });
  if (actions.onDelete && entity.deletable !== false && !entity.locked) list.push({ separator: true }, { id: 'delete', icon: 'trash', label: '删除对象', shortcut: 'Del', danger: true, onClick: () => actions.onDelete(entity) });
  return list;
}

/** 创建 FTEditor 全局右键上下文菜单控制器（纯 DOM + 16px SVG 图标，防四边溢出，dispose +0/+0）。 */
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
  if (doc) injectFtEditorTheme(doc, { win: windowObj });
  const blocker = blockNativeContextMenu ? installGlobalContextMenuBlocker({ windowObj, docObj: doc }) : null;
  let menuEl = null, isOpen = false, disposed = false, reqToken = 0, downState = null;

  const clearEl = (node) => { while (node && node.firstChild) node.removeChild(node.firstChild); };

  function close() {
    if (!isOpen) return;
    isOpen = false;
    if (menuEl) { if (menuEl.style) menuEl.style.display = 'none'; clearEl(menuEl); }
    onOpenChange?.(false);
  }

  function ensureMenuEl() {
    if (menuEl || !doc || !hostParent || typeof doc.createElement !== 'function') return menuEl;
    menuEl = doc.createElement('div');
    menuEl.className = 'ft-ctx-menu';
    if (menuEl.dataset) menuEl.dataset.ftContextMenu = '1';
    else menuEl.setAttribute?.('data-ft-context-menu', '1');
    if (menuEl.style) menuEl.style.display = 'none';
    hostParent.appendChild(menuEl);
    return menuEl;
  }

  function clampPosition(clientX, clientY, itemCount) {
    const vw = Math.max(320, Number(windowObj?.innerWidth) || 1440);
    const vh = Math.max(240, Number(windowObj?.innerHeight) || 810);
    const rect = menuEl?.getBoundingClientRect?.();
    const mw = Math.max(180, Number(rect?.width) || 236);
    const mh = Math.max(48, Number(rect?.height) || (itemCount * 28 + 34));
    return [Math.max(8, Math.min(vw - mw - 8, Math.round(Number(clientX) || 0))), Math.max(8, Math.min(vh - mh - 8, Math.round(Number(clientY) || 0)))];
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
      if (item.separator) { const sep = doc.createElement('div'); sep.className = 'ft-ctx-sep'; el.appendChild(sep); continue; }
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = `ft-ctx-item${item.danger ? ' danger' : ''}`;
      if (item.id && btn.dataset) btn.dataset.ctxAction = String(item.id);
      else if (item.id) btn.setAttribute?.('data-ctx-action', String(item.id));
      btn.disabled = Boolean(item.disabled);
      const left = doc.createElement('span');
      if (left.style) left.style.cssText = 'display:inline-flex;align-items:center;gap:7px;min-width:0;';
      if (item.icon) { const ico = createFtIcon(item.icon, { doc, size: 13 }); if (ico) left.appendChild(ico); }
      const lbl = doc.createElement('span');
      lbl.textContent = String(item.label || item.id || '');
      left.appendChild(lbl);
      btn.appendChild(left);
      if (item.shortcut) {
        const kbd = doc.createElement('span');
        kbd.className = 'ft-ctx-kbd';
        kbd.textContent = String(item.shortcut);
        btn.appendChild(kbd);
      }
      btn.addEventListener('click', (ev) => { ev.stopPropagation?.(); if (item.disabled) return; close(); item.onClick?.(item); });
      el.appendChild(btn);
    }
    if (el.style) el.style.display = 'block';
    const [cx, cy] = clampPosition(clientX, clientY, items.length);
    if (el.style) { el.style.left = `${cx}px`; el.style.top = `${cy}px`; }
    isOpen = true;
    onOpenChange?.(true);
    return true;
  }

  async function openAt(clientX, clientY, context = {}) {
    if (disposed || typeof resolveContextItems !== 'function') return false;
    const myToken = ++reqToken;
    const res = await resolveContextItems({ clientX, clientY, ...context });
    if (disposed || myToken !== reqToken || !res) { close(); return false; }
    return openWithItems(clientX, clientY, Array.isArray(res) ? res : (res.items || []), Array.isArray(res) ? '' : (res.title || ''));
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
    if (Math.hypot((Number(ev.clientX) || 0) - downState.x, (Number(ev.clientY) || 0) - downState.y) > dragThresholdPx) downState.moved = true;
  };
  const onPtrUp = (ev) => {
    if (!downState || ev?.button !== 2) return;
    const snap = downState; downState = null;
    if (disposed || snap.moved || isTextEditableTarget(ev.target)) return;
    if (Math.hypot((Number(ev.clientX) || 0) - snap.x, (Number(ev.clientY) || 0) - snap.y) <= dragThresholdPx) {
      openAt(Number(ev.clientX) || 0, Number(ev.clientY) || 0, { event: ev, target: ev.target || snap.target });
    }
  };
  const onKeyDown = (ev) => { if (isOpen && ev?.code === 'Escape') close(); };
  const onWheel = () => { if (isOpen) close(); };
  const autoBindPointer = typeof resolveContextItems === 'function';
  const listenTarget = autoBindPointer ? (targetElement || windowObj) : null;
  listenTarget?.addEventListener?.('pointerdown', onPtrDown);
  if (autoBindPointer) { windowObj?.addEventListener?.('pointermove', onPtrMove); windowObj?.addEventListener?.('pointerup', onPtrUp); }
  windowObj?.addEventListener?.('keydown', onKeyDown);
  windowObj?.addEventListener?.('wheel', onWheel, { passive: true });
  const onGlobalOutsideDown = (ev) => { if (isOpen && menuEl && typeof menuEl.contains === 'function' && !menuEl.contains(ev.target)) close(); };
  const bindOutsideDown = Boolean(windowObj && (!autoBindPointer || (targetElement && targetElement !== windowObj)));
  if (bindOutsideDown) windowObj.addEventListener?.('pointerdown', onGlobalOutsideDown);

  return {
    openAt, openWithItems, close,
    classifyGesture: (dx, dy) => (Math.hypot(Number(dx) || 0, Number(dy) || 0) <= dragThresholdPx ? 'context_menu' : 'camera_fly'),
    getBlockedCount: () => blocker?.getBlockedCount() ?? 0,
    get isOpen() { return isOpen; },
    get menuElement() { return menuEl; },
    dispose() {
      if (disposed) return;
      disposed = true;
      close(); blocker?.dispose();
      listenTarget?.removeEventListener?.('pointerdown', onPtrDown);
      if (autoBindPointer) { windowObj?.removeEventListener?.('pointermove', onPtrMove); windowObj?.removeEventListener?.('pointerup', onPtrUp); }
      windowObj?.removeEventListener?.('keydown', onKeyDown);
      windowObj?.removeEventListener?.('wheel', onWheel);
      if (bindOutsideDown) windowObj.removeEventListener?.('pointerdown', onGlobalOutsideDown);
      if (menuEl) {
        if (typeof menuEl.remove === 'function') menuEl.remove();
        else if (menuEl.parentNode?.removeChild) menuEl.parentNode.removeChild(menuEl);
        else hostParent?.removeChild?.(menuEl);
        menuEl = null;
      }
    },
  };
}
