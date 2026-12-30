// FtInspectorPanel.js — FTEditor 全对象通用浮动属性检视器（主光 / 点聚光 / 相机 / 音频 / GiVolume / PostProcess / FT_PBR 网格 · 0 innerHTML · <=300L）。
// 零 WebGPU / 零 Three.js 强耦合：通过回调适配器与 FtConfigRegistry 双向同步，三参标准接入 EditorPanelWindowManager（--release 0 B 物理剥离）。

import { injectFtEditorTheme } from './FtEditorTheme.js';
import { renderPostProcessInspectorSection } from './FtPostProcessInspectorView.js';
import { renderInspectorEntitySections } from './FtInspectorEntityViews.js';

const STYLE_ID = 'ft-inspector-panel-style-v1';
const KIND_BADGE_LABELS = Object.freeze({
  postprocess: 'PostProcess',
  directional_light: 'DirectionalLight',
  directional_light_missing: 'NoMainLight',
  light: 'BoxLight',
  camera: 'Camera',
  audio: 'AudioSource',
  gi_volume: 'GiVolume',
  mesh: 'VirtualMesh',
});

function injectInspectorStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtEditorTheme(doc);
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
  const mount = doc.head || doc.documentElement || null;
  if (!mount || typeof mount.appendChild !== 'function') return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
    .ft-insp-win{position:fixed;top:156px;right:14px;width:332px;max-height:calc(100vh - 172px);z-index:1650;
      display:none;flex-direction:column;background:rgba(13,19,32,.96);color:#e2e8f0;
      border:1px solid rgba(148,163,184,.24);border-radius:9px;box-shadow:0 14px 36px rgba(0,0,0,.62);
      backdrop-filter:blur(10px);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;overflow:hidden;}
    .ft-insp-win.open{display:flex;}
    .ft-insp-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;
      background:#111829;border-bottom:1px solid rgba(148,163,184,.18);user-select:none;}
    .ft-insp-title{font-weight:700;font-size:12.4px;color:#7dd3fc;white-space:nowrap;}
    .ft-insp-body{padding:8px 10px;overflow-y:auto;display:flex;flex-direction:column;gap:7px;}
    .ft-insp-sec{background:rgba(18,26,43,.86);border:1px solid rgba(148,163,184,.16);border-radius:7px;padding:7px 8px;}
    .ft-insp-sec-t{font-size:11px;font-weight:700;color:#93c5fd;margin:0 0 6px;display:flex;justify-content:space-between;align-items:center;}
    .ft-insp-row{display:grid;grid-template-columns:86px minmax(0,1fr) 46px;align-items:center;gap:6px;margin-bottom:5px;}
    .ft-insp-row label{color:#cbd5e1;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .ft-insp-row input[type=range]{width:100%;accent-color:#4b77f5;margin:0;}
    .ft-insp-row .val{font:11px ui-monospace,Consolas,monospace;color:#f8fafc;text-align:right;}
    .ft-insp-v3{display:grid;grid-template-columns:38px repeat(3,minmax(0,1fr));gap:4px;align-items:center;margin-bottom:4px;}
    .ft-insp-v3 span{font-size:11px;color:#94a3b8;}
    .ft-insp-v3 input,.ft-insp-sel{width:100%;box-sizing:border-box;padding:3px 5px;border-radius:5px;
      border:1px solid rgba(148,163,184,.28);background:#0b111e;color:#f8fafc;font:11px ui-monospace,Consolas,monospace;}
    .ft-insp-btns{display:flex;flex-wrap:wrap;gap:5px;margin-top:5px;}
    .ft-insp-btn{padding:4px 8px;border-radius:5px;border:1px solid rgba(75,119,245,.45);
      background:rgba(75,119,245,.18);color:#e0f2fe;font-size:11px;cursor:pointer;}
    .ft-insp-btn:hover{background:rgba(75,119,245,.34);}
    .ft-insp-btn.warn{border-color:rgba(251,191,36,.45);background:rgba(245,158,11,.16);color:#fde68a;}
    .ft-insp-meta{font-size:11px;color:#94a3b8;display:flex;flex-wrap:wrap;gap:6px;line-height:1.45;}
    .ft-insp-chip{padding:1px 6px;border-radius:999px;background:rgba(75,119,245,.16);border:1px solid rgba(75,119,245,.38);color:#93c5fd;font-size:10.5px;}
  `;
  mount.appendChild(st);
}

export function escapeHtml(raw) {
  return String(raw ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function mkEl(tag, className = '', text = null, docRef = null) {
  const el = docRef.createElement(tag);
  if (className) el.className = className;
  if (text !== null && text !== undefined) el.textContent = String(text);
  return el;
}

/** 创建 FTEditor 全对象通用属性检视器浮动窗口（零渲染器耦合，100% Node 可测）。 */
export function createFtInspectorPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  windowManager = null,
  panelId = 'ft_inspector',
  configRegistry = null,
  postProcessAdapter = null,
  onOpenJsonConfig = null,
  initiallyOpen = false,
  listQuickTargets = () => [],
  onSelectQuickTarget = null,
  getMaterial = null,
  onMaterialChange = null,
  onResetMaterial = null,
  onEnableSsr = null,
  onTransformChange = null,
  onDirectionalLightChange = null,
  onCameraChange = null,
  onLightChange = null,
  onAudioChange = null,
  onGiVolumeChange = null,
  onFocusEntity = null,
  onDeleteEntity = null,
  onCreateDirectionalLight = null,
  onOpenStateChange = null,
} = {}) {
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const el = (tag, cls = '', txt = null) => mkEl(tag, cls, txt, doc);
  let isOpen = Boolean(initiallyOpen);
  let curSelection = null, root = null, hdrEl = null, bodyEl = null, unregWin = null;
  let isInternalCfgEdit = false, disposed = false;

  const runGuardedCfgEdit = (fn) => {
    isInternalCfgEdit = true;
    try { fn(); } finally { isInternalCfgEdit = false; }
  };

  if (container && doc) {
    injectInspectorStyles(doc);
    root = doc.createElement('div');
    root.className = `ft-insp-win${isOpen ? ' open' : ''}`;
    root.dataset.ftPanelId = panelId;
    hdrEl = el('div', 'ft-insp-hdr');
    hdrEl.appendChild(el('span', 'ft-insp-title', '🎛 属性检视器 · Inspector (I)'));
    const btnClose = el('button', 'ft-insp-btn', '✕');
    btnClose.style.padding = '1px 6px';
    btnClose.title = '收起检视器 (I)';
    btnClose.addEventListener('click', () => close());
    hdrEl.appendChild(btnClose);
    bodyEl = el('div', 'ft-insp-body');
    root._bodyEl = bodyEl;
    root.append(hdrEl, bodyEl);
    container.appendChild(root);
    if (windowManager && typeof windowManager.registerPanel === 'function') {
      unregWin = windowManager.registerPanel(panelId, root, {
        dragHandleEl: hdrEl, bodyEl, injectHeaderControls: true, minWidth: 280, minHeight: 220, maxWidth: 520,
      });
    }
  }

  const unsubCfg = configRegistry?.onChange ? configRegistry.onChange(() => {
    if (!disposed && !isInternalCfgEdit && isOpen && curSelection?.kind === 'postprocess') renderBody();
  }) : () => {};

  function appendSlider(sec, label, value, min, max, step, onInput, fieldKey = '') {
    const row = el('div', 'ft-insp-row');
    const vNum = Number(value ?? 0);
    const digits = Number(step) >= 1 ? 0 : 2;
    const rng = Object.assign(el('input'), { type: 'range', min: String(min), max: String(max), step: String(step), value: String(vNum) });
    if (fieldKey) rng.dataset.ftInspField = fieldKey;
    const valEl = el('span', 'val', vNum.toFixed(digits));
    rng.addEventListener('input', () => { const n = Number(rng.value); valEl.textContent = n.toFixed(digits); onInput?.(n); });
    row.append(el('label', '', label), rng, valEl);
    sec.appendChild(row);
    return { rng, lbl: valEl };
  }

  function appendVec3Row(sec, label, vec3, step, onChange) {
    const row = el('div', 'ft-insp-v3');
    const v = [Number(vec3?.[0]) || 0, Number(vec3?.[1]) || 0, Number(vec3?.[2]) || 0];
    row.appendChild(el('span', '', label));
    const inputs = v.map((n, idx) => {
      const inp = Object.assign(el('input'), { type: 'number', step: String(step), value: String(Number(n.toFixed(2))) });
      inp.dataset.axis = String(idx);
      row.appendChild(inp);
      return inp;
    });
    for (const inp of inputs) inp.addEventListener('change', () => onChange?.(inputs.map((x) => Number(x.value) || 0)));
    sec.appendChild(row);
  }

  const createSecHeader = (leftText, rightText = '', chip = false) => {
    const hdr = el('div', 'ft-insp-sec-t');
    hdr.append(el('span', '', leftText), el('span', chip ? 'ft-insp-chip' : '', rightText));
    return hdr;
  };
  const updateSelection = (patch) => { curSelection = { ...curSelection, ...patch }; return curSelection; };

  function renderBody() {
    if (!bodyEl || !doc || disposed) return;
    while (bodyEl.firstChild) bodyEl.removeChild(bodyEl.firstChild);

    const targets = listQuickTargets() || [];
    if (targets.length > 0) {
      const qSec = el('div', 'ft-insp-sec');
      qSec.appendChild(createSecHeader('场景对象快速选择', `${targets.length} 项`));
      const selEl = el('select', 'ft-insp-sel');
      const curKey = curSelection ? `${curSelection.kind}:${curSelection.id}` : '';
      selEl.appendChild(Object.assign(el('option', '', '-- 在 3D 视口/大纲或此处直选对象 --'), { value: '' }));
      for (const t of targets) {
        const k = `${t.kind}:${t.id}`;
        selEl.appendChild(Object.assign(el('option', '', t.label ?? t.id), { value: k, selected: k === curKey }));
      }
      selEl.addEventListener('change', () => {
        const found = targets.find((t) => `${t.kind}:${t.id}` === selEl.value);
        if (found) onSelectQuickTarget?.(found);
      });
      qSec.appendChild(selEl);
      bodyEl.appendChild(qSec);
    }

    if (!curSelection) {
      const empty = el('div', 'ft-insp-sec');
      empty.appendChild(el('div', 'ft-insp-meta', '单击大纲或 3D 视口中的任意对象（主光 / 点聚光 / 声源 / GiVolume / 相机 / 后效 / 网格）即可检视与实时编辑全部属性；双击大纲节点精确定位。'));
      bodyEl.appendChild(empty);
      return;
    }

    const infoSec = el('div', 'ft-insp-sec');
    const kindTag = KIND_BADGE_LABELS[curSelection.kind] || 'Entity';
    infoSec.appendChild(createSecHeader(curSelection.label || curSelection.id, kindTag, true));
    const metaEl = el('div', 'ft-insp-meta');
    metaEl.appendChild(el('span', '', `ID: ${curSelection.id}`));
    if (curSelection.meshName) metaEl.appendChild(el('span', '', `Asset: ${curSelection.meshName}`));
    if (curSelection.materialId != null) metaEl.appendChild(el('span', '', `Mat #${curSelection.materialId}`));
    infoSec.appendChild(metaEl);
    bodyEl.appendChild(infoSec);

    if (curSelection.kind === 'postprocess') {
      renderPostProcessInspectorSection({
        doc, bodyEl, selection: curSelection, configRegistry,
        adapter: postProcessAdapter, onOpenJsonConfig, onRefresh: () => renderBody(), runGuarded: runGuardedCfgEdit,
      });
      return;
    }

    if (Array.isArray(curSelection.position)) {
      const trSec = el('div', 'ft-insp-sec');
      trSec.appendChild(createSecHeader('Transform', '世界坐标'));
      appendVec3Row(trSec, '位置', curSelection.position, 0.25, (pos) => { updateSelection({ position: pos }); onTransformChange?.(curSelection, { position: pos }); });
      if (Array.isArray(curSelection.rotationDeg)) {
        appendVec3Row(trSec, '旋转°', curSelection.rotationDeg, 1, (rot) => { updateSelection({ rotationDeg: rot }); onTransformChange?.(curSelection, { rotationDeg: rot }); });
      }
      if (curSelection.canScale !== false && Array.isArray(curSelection.scale)) {
        appendVec3Row(trSec, '缩放', curSelection.scale, 0.1, (sc) => { updateSelection({ scale: sc }); onTransformChange?.(curSelection, { scale: sc }); });
      }
      bodyEl.appendChild(trSec);
    }

    renderInspectorEntitySections({
      el, bodyEl, selection: curSelection, updateSelection, createSecHeader, appendSlider, appendVec3Row, refresh: () => renderBody(),
      callbacks: {
        getMaterial, onMaterialChange, onResetMaterial, onEnableSsr,
        onDirectionalLightChange, onLightChange, onCameraChange, onAudioChange, onGiVolumeChange,
        onFocusEntity, onDeleteEntity, onCreateDirectionalLight,
      },
    });
  }

  function open() {
    if (disposed) return;
    isOpen = true;
    if (windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false);
    root?.classList.add('open');
    windowManager?.bringToFront?.(panelId);
    renderBody();
    onOpenStateChange?.(true);
  }
  function close() {
    if (disposed) return;
    isOpen = false;
    root?.classList.remove('open');
    onOpenStateChange?.(false);
  }
  const toggle = () => (isOpen ? (close(), false) : (open(), true));
  function setSelection(sel) { curSelection = sel ? { ...sel } : null; if (isOpen) renderBody(); }

  return {
    open, close, toggle, setSelection,
    refresh: () => { if (isOpen) renderBody(); },
    getSelection: () => (curSelection ? { ...curSelection } : null),
    get isOpen() { return isOpen; },
    get rootElement() { return root; },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubCfg();
      unregWin?.();
      windowManager?.unregisterPanel?.(panelId);
      root?.remove?.();
      root = null; bodyEl = null;
    },
  };
}
