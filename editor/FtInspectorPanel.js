// FtInspectorPanel.js — FTEditor 全对象通用属性检视器（接入 FtPanelFrame 32px 窗头 + FtUiControls + 搜索/仅看已改 · 0 innerHTML · 0 Emoji · <=360L）。
// 零 WebGPU / 零 Three.js 强耦合：通过回调适配器与 FtConfigRegistry 双向同步，三参标准接入 EditorPanelWindowManager（--release 0 B 物理剥离）。

import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtSliderRow, createFtVec3Row } from './ui-core/FtUiControls.js';
import { renderPostProcessInspectorSection } from './FtPostProcessInspectorView.js';
import { renderInspectorEntitySections } from './FtInspectorEntityViews.js';

const STYLE_ID = 'ft-inspector-panel-style-v2';
const KIND_BADGE_LABELS = Object.freeze({
  postprocess: 'PostProcess', directional_light: 'DirectionalLight', directional_light_missing: 'NoMainLight',
  light: 'BoxLight', camera: 'Camera', audio: 'AudioSource', gi_volume: 'GiVolume', mesh: 'VirtualMesh',
});

function injectInspectorStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
  const mount = doc.head || doc.documentElement || null;
  if (!mount || typeof mount.appendChild !== 'function') return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
    .ft-pframe.ft-insp-win{top:156px;right:14px;width:342px;max-height:calc(100vh - 172px);z-index:1650;display:none;}
    .ft-pframe.ft-insp-win.open{display:flex;}
    .ft-insp-tools{display:flex;align-items:center;gap:5px;padding:6px 8px;background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));flex-shrink:0;}
    .ft-insp-search{flex:1;min-width:0;height:24px;padding:0 8px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-size:11px;outline:none;}
    .ft-insp-search:focus{border-color:var(--ft-accent-hi,#72A6B9);}
    .ft-insp-mod-btn{height:24px;padding:0 8px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-3,#24282D);color:var(--ft-text-2,#9A968D);font-size:10.4px;font-weight:600;cursor:pointer;white-space:nowrap;}
    .ft-insp-mod-btn.active{border-color:rgba(196,155,92,.55);background:var(--ft-gold-bg,rgba(196,155,92,.18));color:var(--ft-gold,#C49B5C);}
    .ft-insp-body{padding:8px 9px;overflow-y:auto;overflow-x:hidden;display:flex;flex-direction:column;gap:7px;flex:1;min-height:0;}
    .ft-insp-sec{background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));border-radius:6px;padding:7px 8px;}
    .ft-insp-sec-t{font-size:11px;font-weight:700;color:var(--ft-accent-hi,#72A6B9);margin:0 0 6px;display:flex;justify-content:space-between;align-items:center;}
    .ft-insp-row{display:grid;grid-template-columns:80px minmax(0,1fr) 58px 20px;align-items:center;gap:4px;margin-bottom:5px;}
    .ft-insp-row label{color:var(--ft-text-2,#9A968D);font-size:10.8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .ft-insp-row .val{font:10.6px ui-monospace,Consolas,monospace;color:var(--ft-text-1,#DED9CE);text-align:right;overflow:hidden;text-overflow:ellipsis;}
    .ft-insp-sel{width:100%;height:24px;box-sizing:border-box;padding:0 6px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font:11px system-ui,"Microsoft YaHei",sans-serif;outline:none;}
    .ft-insp-sel:focus{border-color:var(--ft-accent-hi,#72A6B9);}
    .ft-insp-rst{width:20px;height:20px;padding:0;border-radius:4px;border:1px solid transparent;background:transparent;color:var(--ft-text-3,#6D6A63);font:700 12px/1 system-ui,sans-serif;cursor:pointer;opacity:.26;display:inline-flex;align-items:center;justify-content:center;}
    .ft-insp-rst.is-modified{opacity:1;color:var(--ft-gold,#C49B5C);border-color:rgba(196,155,92,.48);background:var(--ft-gold-bg,rgba(196,155,92,.15));}
    .ft-insp-btns{display:flex;flex-wrap:wrap;gap:5px;margin-top:5px;}
    .ft-insp-btn{padding:4px 8px;border-radius:5px;border:1px solid var(--ft-border-focus,rgba(90,143,163,.5));background:var(--ft-accent-bg,rgba(90,143,163,.2));color:var(--ft-text-1,#DED9CE);font-size:11px;cursor:pointer;}
    .ft-insp-btn:hover{filter:brightness(1.14);}
    .ft-insp-btn.warn{border-color:rgba(196,155,92,.5);background:var(--ft-gold-bg,rgba(196,155,92,.16));color:var(--ft-gold,#C49B5C);}
    .ft-insp-meta{font-size:11px;color:var(--ft-text-2,#9A968D);display:flex;flex-wrap:wrap;gap:6px;line-height:1.45;}
    .ft-insp-chip{padding:1px 6px;border-radius:999px;background:var(--ft-accent-bg,rgba(90,143,163,.2));border:1px solid var(--ft-border-focus,rgba(90,143,163,.45));color:var(--ft-accent-hi,#72A6B9);font-size:10px;}`;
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

/** 创建 FTEditor 全对象通用属性检视器浮动窗口（统一 FtPanelFrame + FtUiControls + 搜索/仅看已改，100% Node 可测）。 */
export function createFtInspectorPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  windowManager = null, panelId = 'ft_inspector', configRegistry = null, postProcessAdapter = null,
  onOpenJsonConfig = null, initiallyOpen = false, listQuickTargets = () => [], onSelectQuickTarget = null,
  getMaterial = null, onMaterialChange = null, onResetMaterial = null, onEnableSsr = null,
  onTransformChange = null, onDirectionalLightChange = null, onCameraChange = null, onLightChange = null,
  onAudioChange = null, onGiVolumeChange = null, onFocusEntity = null, onDeleteEntity = null,
  onCreateDirectionalLight = null, onOpenStateChange = null,
} = {}) {
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const el = (tag, cls = '', txt = null) => mkEl(tag, cls, txt, doc);
  let isOpen = Boolean(initiallyOpen), filterQuery = '', modifiedOnly = false;
  let curSelection = null, frame = null, root = null, bodyEl = null, searchInp = null, modBtn = null;
  let isInternalCfgEdit = false, disposed = false;
  const rowDisposers = [];

  const clearRowDisposers = () => { for (const fn of rowDisposers.splice(0)) fn?.(); };
  const runGuardedCfgEdit = (fn) => { isInternalCfgEdit = true; try { fn(); } finally { isInternalCfgEdit = false; } };

  function applyRowFilter() {
    if (!bodyEl) return;
    const q = filterQuery.toLowerCase();
    const visit = (node) => {
      if (!node || !node.children) return;
      for (const ch of node.children) {
        if (ch.dataset?.ftCtrlRow) {
          const hay = String(ch.dataset.ftSearchText || '').toLowerCase();
          const matchQ = !q || hay.includes(q);
          const matchM = !modifiedOnly || ch.dataset.ftModified === '1';
          if (ch.style) ch.style.display = (matchQ && matchM) ? '' : 'none';
        } else {
          visit(ch);
        }
      }
    };
    visit(bodyEl);
  }

  if (container && doc) {
    injectInspectorStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj, panelId, title: '细节检视器 · Details', icon: 'sliders', shortcut: 'I',
      className: `ft-insp-win${isOpen ? ' open' : ''}`, windowManager, minWidth: 286, minHeight: 220, maxWidth: 520,
      onClose: () => close(),
    });
    root = frame.root;
    const tools = el('div', 'ft-insp-tools');
    searchInp = Object.assign(el('input', 'ft-insp-search'), { type: 'search', placeholder: '过滤属性名 / 标签...' });
    if (searchInp.dataset) searchInp.dataset.ftInspSearch = '1';
    searchInp.addEventListener('input', () => { filterQuery = String(searchInp.value || '').trim(); applyRowFilter(); });
    modBtn = Object.assign(el('button', 'ft-insp-mod-btn', '仅看已改'), { type: 'button', title: '仅显示已偏离默认值的参数' });
    if (modBtn.dataset) modBtn.dataset.ftInspModOnly = '1';
    modBtn.addEventListener('click', () => {
      modifiedOnly = !modifiedOnly;
      if (modBtn.classList?.toggle) modBtn.classList.toggle('active', modifiedOnly);
      applyRowFilter();
    });
    tools.append(searchInp, modBtn);
    bodyEl = el('div', 'ft-insp-body');
    root._bodyEl = bodyEl;
    frame.body.append(tools, bodyEl);
  }

  const unsubCfg = configRegistry?.onChange ? configRegistry.onChange(() => {
    if (!disposed && !isInternalCfgEdit && isOpen && curSelection?.kind === 'postprocess') renderBody();
  }) : () => {};

  function appendSlider(sec, label, value, min, max, step, onInput, fieldKey = '', defaultValue = undefined) {
    const ctl = createFtSliderRow({
      doc, label, value, min, max, step, defaultValue, fieldKey,
      onInput: (n) => { onInput?.(n); if (modifiedOnly) applyRowFilter(); },
    });
    rowDisposers.push(ctl.dispose);
    sec.appendChild(ctl.row);
    return ctl;
  }

  function appendVec3Row(sec, label, vec3, step, onChange, fieldKey = '', defaultVec3 = [0, 0, 0]) {
    const ctl = createFtVec3Row({
      doc, windowObj, label, value: vec3, step, defaultValue: defaultVec3, fieldKey,
      onChange: (v) => { onChange?.(v); if (modifiedOnly) applyRowFilter(); },
    });
    rowDisposers.push(ctl.dispose);
    sec.appendChild(ctl.row);
    return ctl;
  }

  const createSecHeader = (leftText, rightText = '', chip = false) => {
    const hdr = el('div', 'ft-insp-sec-t');
    hdr.append(el('span', '', leftText), el('span', chip ? 'ft-insp-chip' : '', rightText));
    return hdr;
  };
  const updateSelection = (patch) => { curSelection = { ...curSelection, ...patch }; return curSelection; };

  function renderBody() {
    if (!bodyEl || !doc || disposed) return;
    clearRowDisposers();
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
      empty.appendChild(el('div', 'ft-insp-meta', '单击大纲或 3D 视口中的任意对象即可检视与实时编辑全部属性；数字框支持自由输入突破滑块上下限，右侧 ↺ 一键复原默认值。'));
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
      applyRowFilter();
      return;
    }

    if (Array.isArray(curSelection.position)) {
      const trSec = el('div', 'ft-insp-sec');
      trSec.appendChild(createSecHeader('Transform', '自由输入 · ↺ 复原'));
      appendVec3Row(trSec, '位置', curSelection.position, 0.25, (pos) => { updateSelection({ position: pos }); onTransformChange?.(curSelection, { position: pos }); }, 'transform.position', curSelection.defaultPosition || [0, 0, 0]);
      if (Array.isArray(curSelection.rotationDeg)) {
        appendVec3Row(trSec, '旋转°', curSelection.rotationDeg, 1, (rot) => { updateSelection({ rotationDeg: rot }); onTransformChange?.(curSelection, { rotationDeg: rot }); }, 'transform.rotationDeg', curSelection.defaultRotationDeg || [0, 0, 0]);
      }
      if (curSelection.canScale !== false && Array.isArray(curSelection.scale)) {
        appendVec3Row(trSec, '缩放', curSelection.scale, 0.1, (sc) => { updateSelection({ scale: sc }); onTransformChange?.(curSelection, { scale: sc }); }, 'transform.scale', curSelection.defaultScale || [1, 1, 1]);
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
    applyRowFilter();
  }

  function open() {
    if (disposed) return;
    isOpen = true;
    if (windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false);
    root?.classList?.add('open');
    windowManager?.bringToFront?.(panelId);
    renderBody();
    onOpenStateChange?.(true);
  }
  function close() {
    if (disposed) return;
    isOpen = false;
    root?.classList?.remove('open');
    onOpenStateChange?.(false);
  }
  const toggle = () => (isOpen ? (close(), false) : (open(), true));
  function setSelection(sel) { curSelection = sel ? { ...sel } : null; if (isOpen) renderBody(); }

  return {
    open, close, toggle, setSelection,
    setFilter: (q) => { filterQuery = String(q || '').trim(); if (searchInp) searchInp.value = filterQuery; applyRowFilter(); },
    setModifiedOnly: (v) => { modifiedOnly = Boolean(v); if (modBtn?.classList?.toggle) modBtn.classList.toggle('active', modifiedOnly); applyRowFilter(); },
    refresh: () => { if (isOpen) renderBody(); },
    getSelection: () => (curSelection ? { ...curSelection } : null),
    get isOpen() { return isOpen; },
    get rootElement() { return root; },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearRowDisposers();
      unsubCfg();
      frame?.dispose?.();
      frame = null; root = null; bodyEl = null;
    },
  };
}
