// EditorContextMenu.js — FTEditor 暂停态自定义右键菜单（FTEngine v0.6.2.0 · 决策 #86 Wave 1A · <= 185L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 仅在 FTEditor 暂停态右键短按(<5px)弹出：聚焦物体(F) / 显隐 / 开关碰撞体线框 / 复制 Transform JSON / 切换 FT_PBR ↔ Standard；
// 4 轮打开/关闭/销毁严格 +0 DOM / +0 监听泄漏。

export const EDITOR_CONTEXT_MENU_ACTIONS = Object.freeze([
  Object.freeze({ id: 'focus', label: '🎯 聚焦选中物体 (F)' }),
  Object.freeze({ id: 'toggle_visible', label: '👁 切换节点显隐 (Visible)' }),
  Object.freeze({ id: 'toggle_colliders', label: '🧊 开关碰撞体线框 (Colliders)' }),
  Object.freeze({ id: 'copy_transform', label: '📋 复制 Transform JSON' }),
  Object.freeze({ id: 'toggle_pbr', label: '🎨 切换 FT_PBR ⇄ Standard' }),
]);

/**
 * 序列化物体 Transform 为规范 JSON 文本。
 */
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

/**
 * 创建 FTEditor 暂停态自定义右键菜单组件。
 */
export function createEditorContextMenu({
  documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  onAction = null,
} = {}) {
  let menuEl = null;
  let headerEl = null;
  let mounted = false;
  let open = false;
  let disposed = false;
  let activeTarget = null;
  let lastCopiedTransformJson = '';
  let lastPosition = { x: 0, y: 0 };

  function close() {
    if (!open) return false;
    open = false;
    if (menuEl) menuEl.style.display = 'none';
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

  function openAt(clientX, clientY, targetObject = null) {
    if (disposed) return false;
    activeTarget = targetObject || null;
    const vw = Number(windowObj?.innerWidth || 1280);
    const vh = Number(windowObj?.innerHeight || 800);
    const x = Math.max(8, Math.min(vw - 236, Math.round(Number(clientX) || 0)));
    const y = Math.max(8, Math.min(vh - 210, Math.round(Number(clientY) || 0)));
    lastPosition = { x, y };
    open = true;
    if (menuEl) {
      menuEl.style.left = `${x}px`;
      menuEl.style.top = `${y}px`;
      menuEl.style.display = 'block';
    }
    if (headerEl) {
      headerEl.textContent = `FTEditor · ${activeTarget?.name || 'Scene Viewport'}`;
    }
    return true;
  }

  const onWindowPointerDown = (ev) => {
    if (!open || !menuEl) return;
    if (ev?.target && typeof menuEl.contains === 'function' && menuEl.contains(ev.target)) return;
    close();
  };
  const onWindowKeyDown = (ev) => {
    if (open && ev?.code === 'Escape') close();
  };

  function mount(container = null) {
    if (mounted || disposed || !documentObj) return false;
    const host = container || documentObj.body;
    if (!host) return false;

    menuEl = documentObj.createElement('div');
    menuEl.setAttribute('data-ft-editor-context-menu', '1');
    Object.assign(menuEl.style, {
      position: 'fixed', left: '0px', top: '0px', zIndex: '9998', width: '224px',
      display: 'none', padding: '5px', borderRadius: '8px',
      background: 'rgba(11, 17, 29, 0.97)', border: '1px solid rgba(245, 158, 11, 0.58)',
      boxShadow: '0 12px 30px rgba(0, 0, 0, 0.62)',
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: '11px', color: '#e2e8f0',
    });

    headerEl = documentObj.createElement('div');
    headerEl.textContent = 'FTEditor · Context';
    Object.assign(headerEl.style, {
      padding: '4px 7px 5px', marginBottom: '4px', color: '#fbbf24', fontWeight: '700', fontSize: '10.4px',
      borderBottom: '1px solid rgba(148, 163, 184, 0.25)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
    });
    menuEl.appendChild(headerEl);

    for (let i = 0; i < EDITOR_CONTEXT_MENU_ACTIONS.length; i += 1) {
      const act = EDITOR_CONTEXT_MENU_ACTIONS[i];
      const btn = documentObj.createElement('button');
      btn.type = 'button';
      btn.textContent = act.label;
      btn.setAttribute('data-ft-context-action', act.id);
      Object.assign(btn.style, {
        display: 'block', width: '100%', textAlign: 'left', padding: '5px 8px', marginTop: '2px',
        borderRadius: '5px', border: '1px solid transparent', background: 'rgba(30, 41, 59, 0.55)',
        color: '#f1f5f9', cursor: 'pointer', fontFamily: 'inherit', fontSize: '10.6px',
      });
      btn.addEventListener('click', () => executeAction(act.id));
      menuEl.appendChild(btn);
    }

    host.appendChild(menuEl);
    if (windowObj && typeof windowObj.addEventListener === 'function') {
      windowObj.addEventListener('pointerdown', onWindowPointerDown);
      windowObj.addEventListener('keydown', onWindowKeyDown);
    }
    mounted = true;
    return true;
  }

  function unmount() {
    if (!mounted) return;
    close();
    if (windowObj && typeof windowObj.removeEventListener === 'function') {
      windowObj.removeEventListener('pointerdown', onWindowPointerDown);
      windowObj.removeEventListener('keydown', onWindowKeyDown);
    }
    if (menuEl && menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
    menuEl = null;
    headerEl = null;
    mounted = false;
  }

  function dispose() {
    if (disposed) return;
    unmount();
    activeTarget = null;
    disposed = true;
  }

  return {
    get mounted() { return mounted; },
    get open() { return open; },
    get activeTarget() { return activeTarget; },
    get lastCopiedTransformJson() { return lastCopiedTransformJson; },
    get lastPosition() { return { ...lastPosition }; },
    getItems: () => EDITOR_CONTEXT_MENU_ACTIONS,
    openAt, close, executeAction, mount, unmount, dispose,
  };
}
