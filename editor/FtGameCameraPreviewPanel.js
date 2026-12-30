// FtGameCameraPreviewPanel.js — Unity SceneView 风格右下角 GameCamera 实时小窗预览（独立零件 · <=200L）。
// 当选中场景中的 MainCamera / 任意 GameCamera 时自动在右下角弹出（320×180 实时渲染帧 + Layer 剔除快捷切换 + 固定开关）。

/** 创建右下角紧凑 GameCamera 实时预览浮窗。 */
export function createFtGameCameraPreviewPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  width = 320,
  height = 180,
  layerChips = null, // [{ index, label }]
  onToggleLayer = null,
  onFocusCamera = null,
  onEnterPlay = null,
} = {}) {
  const safeW = Math.max(160, Math.min(640, Math.trunc(Number(width) || 320)));
  const safeH = Math.max(90, Math.min(360, Math.trunc(Number(height) || 180)));

  let root = null;
  let titleEl = null;
  let metaEl = null;
  let canvas = null;
  let ctx2d = null;
  let pinBtn = null;
  let layerBar = null;
  let selectedCamera = null;
  let visible = false;
  let pinned = false;
  let renderCount = 0;

  const chips = Array.isArray(layerChips) && layerChips.length
    ? layerChips
    : [
      { index: 8, label: '环境' },
      { index: 9, label: '角色' },
      { index: 10, label: '动态物' },
    ];
  const chipButtons = new Map();

  function refreshMeta() {
    if (!root) return;
    if (!selectedCamera) {
      if (titleEl) titleEl.textContent = 'Camera Preview';
      if (metaEl) metaEl.textContent = '未选中相机';
      return;
    }
    const projText = selectedCamera.projection === 'orthographic'
      ? `正交 ±${(selectedCamera.orthoHalfHeight ?? 20).toFixed(1)}m`
      : `FOV ${Math.round(selectedCamera.fovDeg ?? 55)}°`;
    if (titleEl) titleEl.textContent = `📷 ${selectedCamera.name || selectedCamera.id} Preview`;
    if (metaEl) metaEl.textContent = `${projText} · Mask 0x${(selectedCamera.cullingMask >>> 0).toString(16).padStart(8, '0')}`;
    const mask = selectedCamera.cullingMask >>> 0;
    for (const [idx, btn] of chipButtons.entries()) {
      const on = ((mask & ((1 << idx) >>> 0)) !== 0);
      btn.style.background = on ? 'rgba(14,165,233,0.38)' : 'rgba(30,41,59,0.72)';
      btn.style.borderColor = on ? 'rgba(56,189,248,0.85)' : 'rgba(100,116,139,0.45)';
      btn.style.color = on ? '#e0f2fe' : '#94a3b8';
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function applyVisibility() {
    const show = Boolean(visible || (pinned && selectedCamera));
    if (root) root.style.display = show ? 'flex' : 'none';
  }

  if (container && typeof document !== 'undefined') {
    root = document.createElement('div');
    root.setAttribute('data-ft-camera-preview-panel', '1');
    root.style.cssText = [
      'position:fixed;right:16px;bottom:46px;z-index:12500;display:none;flex-direction:column;',
      `width:${safeW + 12}px;padding:6px;border-radius:10px;`,
      'background:rgba(9,13,24,0.92);border:1px solid rgba(56,189,248,0.52);',
      'box-shadow:0 12px 32px rgba(2,6,23,0.68);backdrop-filter:blur(10px);',
      'font-family:system-ui,-apple-system,sans-serif;color:#e2e8f0;user-select:none;',
    ].join('');

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:5px;font-size:11px;';
    titleEl = document.createElement('span');
    titleEl.style.cssText = 'font-weight:700;color:#7dd3fc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    titleEl.textContent = 'Camera Preview';

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;align-items:center;gap:4px;';
    const mkBtn = (text, title, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.title = title;
      b.style.cssText = 'padding:1px 6px;border-radius:4px;border:1px solid rgba(148,163,184,0.35);background:rgba(30,41,59,0.85);color:#cbd5e1;font-size:10px;cursor:pointer;';
      b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
      return b;
    };
    pinBtn = mkBtn('📌', '固定/取消固定预览窗', () => setPinned(!pinned));
    const playBtn = mkBtn('▶', '切到 GameCamera 运行视图', () => onEnterPlay?.(selectedCamera));
    const closeBtn = mkBtn('×', '隐藏预览窗', () => { pinned = false; setVisible(false); });
    actions.append(pinBtn, playBtn, closeBtn);
    header.append(titleEl, actions);

    canvas = document.createElement('canvas');
    canvas.width = safeW;
    canvas.height = safeH;
    canvas.style.cssText = `width:${safeW}px;height:${safeH}px;border-radius:6px;background:#020617;border:1px solid rgba(148,163,184,0.28);display:block;cursor:pointer;`;
    canvas.title = '双击聚焦到该相机视角';
    canvas.addEventListener('dblclick', () => { if (selectedCamera) onFocusCamera?.(selectedCamera); });
    ctx2d = canvas.getContext('2d');

    const footer = document.createElement('div');
    footer.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:5px;flex-wrap:wrap;';
    metaEl = document.createElement('span');
    metaEl.style.cssText = 'font-size:10px;color:#94a3b8;font-family:ui-monospace,Consolas,monospace;';

    layerBar = document.createElement('div');
    layerBar.style.cssText = 'display:flex;align-items:center;gap:4px;';
    for (const ch of chips) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = ch.label;
      btn.title = `切换 MainCamera CullingMask Layer #${ch.index} (${ch.label})`;
      btn.style.cssText = 'padding:1px 6px;border-radius:4px;border:1px solid rgba(56,189,248,0.8);background:rgba(14,165,233,0.38);color:#e0f2fe;font-size:10px;cursor:pointer;';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!selectedCamera) return;
        onToggleLayer?.(selectedCamera, ch.index);
        refreshMeta();
      });
      chipButtons.set(ch.index, btn);
      layerBar.appendChild(btn);
    }
    footer.append(metaEl, layerBar);
    root.append(header, canvas, footer);
    container.appendChild(root);
  }

  function setSelectedCamera(camOrNull) {
    selectedCamera = camOrNull || null;
    if (selectedCamera) visible = true;
    else if (!pinned) visible = false;
    refreshMeta();
    applyVisibility();
  }

  function setVisible(flag) {
    visible = Boolean(flag);
    applyVisibility();
  }

  function setPinned(flag) {
    pinned = Boolean(flag);
    if (pinBtn) {
      pinBtn.style.background = pinned ? 'rgba(14,165,233,0.5)' : 'rgba(30,41,59,0.85)';
      pinBtn.style.borderColor = pinned ? '#38bdf8' : 'rgba(148,163,184,0.35)';
    }
    applyVisibility();
  }

  /** 将已渲染的源 Canvas（WebGPU/WebGL2）直接下采样绘制到预览画布，零 RT 重分配。 */
  function captureFromCanvas(sourceCanvas) {
    if (!ctx2d || !sourceCanvas) return false;
    ctx2d.clearRect(0, 0, safeW, safeH);
    ctx2d.drawImage(sourceCanvas, 0, 0, safeW, safeH);
    renderCount += 1;
    refreshMeta();
    return true;
  }

  function dispose() {
    root?.remove?.();
    root = null; canvas = null; ctx2d = null; selectedCamera = null;
  }

  return {
    setSelectedCamera,
    getSelectedCamera: () => selectedCamera,
    setVisible,
    isVisible: () => Boolean(visible || (pinned && selectedCamera)),
    setPinned,
    isPinned: () => pinned,
    refreshMeta,
    captureFromCanvas,
    getPreviewCanvas: () => canvas,
    getRenderCount: () => renderCount,
    dispose,
  };
}
