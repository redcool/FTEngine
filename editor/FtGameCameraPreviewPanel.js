// FtGameCameraPreviewPanel.js — Unity SceneView 风格统一 FtPanelFrame 右下角 GameCamera 实时小窗预览（0 旧深蓝 · 0 Emoji · <=200L）。

import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';

const STYLE_ID = 'ft-camera-preview-panel-v2-style';

function ensureStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = [
    '.ft-pframe.ft-camprev-win{right:16px;bottom:46px;z-index:12500;display:none;}',
    '.ft-camprev-body{padding:6px;display:flex;flex-direction:column;gap:5px;}',
    '.ft-camprev-bar{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;}',
    '.ft-camprev-btn{padding:2px 7px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.18));background:var(--ft-bg-3,#24282D);color:var(--ft-text-2,#9A968D);font-size:10px;cursor:pointer;}',
    '.ft-camprev-btn.on{background:var(--ft-accent-bg,rgba(90,143,163,.24));border-color:var(--ft-border-focus,rgba(90,143,163,.66));color:var(--ft-text-1,#DED9CE);font-weight:600;}',
  ].join('\n');
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建右下角紧凑 GameCamera 实时预览浮窗（统一 FtPanelFrame 32px [▾][↺][×]）。 */
export function createFtGameCameraPreviewPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  windowManager = null,
  width = 320,
  height = 180,
  layerChips = null,
  onToggleLayer = null,
  onFocusCamera = null,
  onEnterPlay = null,
} = {}) {
  const safeW = Math.max(160, Math.min(640, Math.trunc(Number(width) || 320)));
  const safeH = Math.max(90, Math.min(360, Math.trunc(Number(height) || 180)));

  let frame = null, root = null, metaEl = null, canvas = null, ctx2d = null, pinBtn = null;
  let selectedCamera = null, visible = false, pinned = false, renderCount = 0;

  const chips = Array.isArray(layerChips) && layerChips.length
    ? layerChips
    : [{ index: 8, label: '环境' }, { index: 9, label: '角色' }, { index: 10, label: '动态物' }];
  const chipButtons = new Map();

  function refreshMeta() {
    if (!root) return;
    if (!selectedCamera) {
      frame?.setTitle?.('Camera Preview');
      if (metaEl) metaEl.textContent = '未选中相机';
      return;
    }
    const projText = selectedCamera.projection === 'orthographic'
      ? `正交 ±${(selectedCamera.orthoHalfHeight ?? 20).toFixed(1)}m`
      : `FOV ${Math.round(selectedCamera.fovDeg ?? 55)}°`;
    frame?.setTitle?.(`${selectedCamera.name || selectedCamera.id} Preview`);
    if (metaEl) metaEl.textContent = `${projText} · Mask 0x${(selectedCamera.cullingMask >>> 0).toString(16).padStart(8, '0')}`;
    const mask = selectedCamera.cullingMask >>> 0;
    for (const [idx, btn] of chipButtons.entries()) {
      const on = ((mask & ((1 << idx) >>> 0)) !== 0);
      btn.classList?.toggle?.('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function applyVisibility() {
    const show = Boolean(visible || (pinned && selectedCamera));
    if (root) root.style.display = show ? 'flex' : 'none';
  }

  if (container && typeof document !== 'undefined') {
    const doc = container.ownerDocument || document;
    ensureStyles(doc);
    frame = createFtPanelFrame({
      container, doc, panelId: 'ft_camera_preview', title: 'Camera Preview', icon: 'camera',
      className: 'ft-camprev-win', windowManager, resizable: false,
      onClose: () => { pinned = false; setVisible(false); },
    });
    root = frame.root;
    root.setAttribute('data-ft-camera-preview-panel', '1');
    root.style.width = `${safeW + 14}px`;

    const bodyWrap = doc.createElement('div'); bodyWrap.className = 'ft-camprev-body';
    const actBar = doc.createElement('div'); actBar.className = 'ft-camprev-bar';
    const mkBtn = (text, title, onClick) => {
      const b = doc.createElement('button'); b.type = 'button'; b.className = 'ft-camprev-btn';
      b.textContent = text; b.title = title;
      b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
      return b;
    };
    pinBtn = mkBtn('固定', '固定/取消固定预览窗', () => setPinned(!pinned));
    const playBtn = mkBtn('运行视角', '切到 GameCamera 运行视图', () => onEnterPlay?.(selectedCamera));
    actBar.append(pinBtn, playBtn);

    canvas = doc.createElement('canvas');
    canvas.width = safeW; canvas.height = safeH;
    canvas.style.cssText = `width:${safeW}px;height:${safeH}px;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.12));display:block;cursor:pointer;`;
    canvas.title = '双击聚焦到该相机视角';
    canvas.addEventListener('dblclick', () => { if (selectedCamera) onFocusCamera?.(selectedCamera); });
    ctx2d = canvas.getContext('2d');

    const footer = doc.createElement('div'); footer.className = 'ft-camprev-bar';
    metaEl = doc.createElement('span');
    metaEl.style.cssText = 'font-size:10px;color:var(--ft-text-2,#9A968D);font-family:ui-monospace,Consolas,monospace;';
    const layerBar = doc.createElement('div'); layerBar.style.cssText = 'display:flex;align-items:center;gap:4px;';
    for (const ch of chips) {
      const btn = mkBtn(ch.label, `切换 MainCamera CullingMask Layer #${ch.index} (${ch.label})`, () => {
        if (!selectedCamera) return;
        onToggleLayer?.(selectedCamera, ch.index);
        refreshMeta();
      });
      btn.classList?.add?.('on');
      chipButtons.set(ch.index, btn);
      layerBar.appendChild(btn);
    }
    footer.append(metaEl, layerBar);
    bodyWrap.append(actBar, canvas, footer);
    frame.body.appendChild(bodyWrap);
  }

  function setSelectedCamera(camOrNull) {
    selectedCamera = camOrNull || null;
    if (selectedCamera) visible = true; else if (!pinned) visible = false;
    refreshMeta(); applyVisibility();
  }
  function setVisible(flag) { visible = Boolean(flag); applyVisibility(); }
  function setPinned(flag) {
    pinned = Boolean(flag);
    if (pinBtn) { pinBtn.classList?.toggle?.('on', pinned); pinBtn.textContent = pinned ? '已固定' : '固定'; }
    applyVisibility();
  }
  function captureFromCanvas(sourceCanvas) {
    if (!ctx2d || !sourceCanvas) return false;
    ctx2d.clearRect(0, 0, safeW, safeH);
    ctx2d.drawImage(sourceCanvas, 0, 0, safeW, safeH);
    renderCount += 1; refreshMeta(); return true;
  }

  return {
    setSelectedCamera, getSelectedCamera: () => selectedCamera,
    setVisible, isVisible: () => Boolean(visible || (pinned && selectedCamera)),
    setPinned, isPinned: () => pinned, refreshMeta, captureFromCanvas,
    getPreviewCanvas: () => canvas, getRenderCount: () => renderCount,
    dispose() { frame?.dispose?.(); frame = null; root = null; canvas = null; ctx2d = null; selectedCamera = null; },
  };
}
