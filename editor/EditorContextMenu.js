// EditorContextMenu.js — 向后兼容薄代理（决策 #153 2 套右键菜单 → 1 套唯一真源 FtContextMenu.js 收口 · <=120L · 0 Emoji · --release 0 B）。
// 全部 DOM 渲染、防屏幕四边溢出与生命周期清理统一委托 FtContextMenu.js，100% 保持历史接口与 4 轮 +0/+0 兼容。

import { createFtContextMenu } from './FtContextMenu.js';

export const EDITOR_CONTEXT_MENU_ACTIONS = Object.freeze([
  Object.freeze({ id: 'focus', icon: 'focus', label: '聚焦选中物体 (F)', shortcut: 'F' }),
  Object.freeze({ id: 'toggle_visible', icon: 'eye', label: '切换节点显隐 (Visible)' }),
  Object.freeze({ id: 'toggle_colliders', icon: 'volume', label: '开关碰撞体线框 (Colliders)' }),
  Object.freeze({ id: 'copy_transform', icon: 'copy', label: '复制 Transform JSON' }),
  Object.freeze({ id: 'toggle_pbr', icon: 'palette', label: '切换 FT_PBR / Standard' }),
]);

/** 序列化物体 Transform 为规范 JSON 文本。 */
export function formatObjectTransformJson(obj) {
  if (!obj) return JSON.stringify({ name: null, position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] }, null, 2);
  const radToDeg = 180 / Math.PI;
  const p = obj.position || { x: 0, y: 0, z: 0 };
  const r = obj.rotation || { x: 0, y: 0, z: 0 };
  const s = obj.scale || { x: 1, y: 1, z: 1 };
  return JSON.stringify({
    name: String(obj.name || obj.id || 'Unnamed'),
    position: [Number((p.x || 0).toFixed(3)), Number((p.y || 0).toFixed(3)), Number((p.z || 0).toFixed(3))],
    rotationDeg: [Number(((r.x || 0) * radToDeg).toFixed(2)), Number(((r.y || 0) * radToDeg).toFixed(2)), Number(((r.z || 0) * radToDeg).toFixed(2))],
    scale: [Number((s.x ?? 1).toFixed(3)), Number((s.y ?? 1).toFixed(3)), Number((s.z ?? 1).toFixed(3))],
  }, null, 2);
}

/** 创建暂停态上下文菜单兼容代理（内部复用唯一真源 FtContextMenu）。 */
export function createEditorContextMenu({
  documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  onAction = null,
} = {}) {
  let coreMenu = null;
  let mounted = false;
  let disposed = false;
  let activeTarget = null;
  let lastCopiedTransformJson = '';
  let lastPosition = { x: 0, y: 0 };

  function close() {
    if (!coreMenu?.isOpen) return false;
    coreMenu.close();
    return true;
  }

  function executeAction(actionId) {
    if (disposed) return { ok: false, actionId };
    let payload = null;
    if (actionId === 'copy_transform') {
      lastCopiedTransformJson = formatObjectTransformJson(activeTarget);
      payload = lastCopiedTransformJson;
      const clip = windowObj?.navigator?.clipboard;
      if (clip && typeof clip.writeText === 'function') {
        Promise.resolve(clip.writeText(lastCopiedTransformJson)).catch((err) => {
          console.warn('[EditorContextMenu] clipboard write rejected:', err?.message || err);
        });
      }
    }
    if (typeof onAction === 'function') onAction(actionId, activeTarget, payload);
    close();
    return { ok: true, actionId, target: activeTarget, payload };
  }

  function mount(container = null) {
    if (mounted || disposed || !documentObj) return false;
    const host = container || documentObj.body;
    if (!host) return false;
    coreMenu = createFtContextMenu({
      doc: documentObj,
      windowObj,
      parent: host,
      blockNativeContextMenu: false,
    });
    mounted = true;
    return true;
  }

  function openAt(clientX, clientY, targetObject = null) {
    if (disposed) return false;
    activeTarget = targetObject || null;
    lastPosition = { x: Math.round(Number(clientX) || 0), y: Math.round(Number(clientY) || 0) };
    if (!coreMenu) mount();
    if (!coreMenu) return false;
    const items = EDITOR_CONTEXT_MENU_ACTIONS.map((a) => ({
      id: a.id, icon: a.icon, label: a.label, shortcut: a.shortcut || '',
      onClick: () => executeAction(a.id),
    }));
    const ok = coreMenu.openWithItems(lastPosition.x, lastPosition.y, items, `FTEditor · ${activeTarget?.name || 'Scene Viewport'}`);
    if (coreMenu.menuElement?.setAttribute) coreMenu.menuElement.setAttribute('data-ft-editor-context-menu', '1');
    return ok;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    mounted = false;
    activeTarget = null;
    coreMenu?.dispose();
    coreMenu = null;
  }

  return {
    mount,
    openAt,
    close,
    executeAction,
    getItems: () => EDITOR_CONTEXT_MENU_ACTIONS.map((a) => ({ ...a })),
    get open() { return Boolean(coreMenu?.isOpen); },
    get mounted() { return mounted; },
    get lastCopiedTransformJson() { return lastCopiedTransformJson; },
    get lastPosition() { return { ...lastPosition }; },
    dispose,
  };
}
