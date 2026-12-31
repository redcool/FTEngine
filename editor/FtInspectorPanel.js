// FtInspectorPanel.js — FTEditor 全对象通用浮动属性检视器（UE 风格无截断自由数值框 + ↺ 复原默认 · 0 innerHTML · 0 Emoji · <=360L）。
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
    .ft-insp-win{position:fixed;top:156px;right:14px;width:342px;max-height:calc(100vh - 172px);z-index:1650;
      display:none;flex-direction:column;background:var(--ft-surface,rgba(23,25,28,.96));color:var(--ft-text-1,#DED9CE);
      border:1px solid var(--ft-border,rgba(222,217,206,.16));border-radius:9px;box-shadow:0 14px 36px rgba(0,0,0,.62);
      backdrop-filter:blur(10px);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;overflow:hidden;}
    .ft-insp-win.open{display:flex;}
    .ft-insp-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;
      background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.14));user-select:none;}
    .ft-insp-title{font-weight:700;font-size:12.4px;color:var(--ft-accent-hi,#72A6B9);white-space:nowrap;}
    .ft-insp-body{padding:8px 10px;overflow-y:auto;display:flex;flex-direction:column;gap:7px;}
    .ft-insp-sec{background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));border-radius:7px;padding:7px 8px;}
    .ft-insp-sec-t{font-size:11px;font-weight:700;color:var(--ft-accent-hi,#72A6B9);margin:0 0 6px;display:flex;justify-content:space-between;align-items:center;}
    .ft-insp-row{display:grid;grid-template-columns:80px minmax(0,1fr) 58px 20px;align-items:center;gap:4px;margin-bottom:5px;}
    .ft-insp-row label{color:var(--ft-text-1,#DED9CE);font-size:10.8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .ft-insp-row input[type=range]{width:100%;accent-color:var(--ft-accent,#5A8FA3);margin:0;}
    .ft-insp-row .val{font:10.8px ui-monospace,Consolas,monospace;color:var(--ft-text-1,#DED9CE);text-align:right;overflow:hidden;text-overflow:ellipsis;}
    .ft-insp-num,.ft-insp-v3 input,.ft-insp-sel{width:100%;box-sizing:border-box;padding:2.5px 4px;border-radius:4px;
      border:1px solid var(--ft-border,rgba(222,217,206,.18));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);
      font:10.8px ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;}
    .ft-insp-num:focus,.ft-insp-v3 input:focus,.ft-insp-sel:focus{outline:none;border-color:var(--ft-accent-hi,#72A6B9);}
    .ft-insp-num{text-align:right;}
    .ft-insp-rst{width:20px;height:20px;padding:0;border-radius:4px;border:1px solid transparent;background:transparent;
      color:var(--ft-text-3,#6D6A63);font:700 12px/1 system-ui,sans-serif;cursor:pointer;opacity:.26;
      display:inline-flex;align-items:center;justify-content:center;transition:opacity .12s,color .12s,background .12s,border-color .12s;}
    .ft-insp-rst.is-modified{opacity:1;color:var(--ft-gold,#C49B5C);border-color:rgba(196,155,92,.48);background:var(--ft-gold-bg,rgba(196,155,92,.15));}
    .ft-insp-rst:hover{opacity:1;color:var(--ft-gold,#C49B5C);border-color:var(--ft-gold,#C49B5C);background:rgba(196,155,92,.24);}
    .ft-insp-v3{display:grid;grid-template-columns:36px repeat(3,minmax(0,1fr)) 20px;gap:4px;align-items:center;margin-bottom:4px;}
    .ft-insp-v3 span{font-size:10.8px;color:var(--ft-text-2,#9A968D);}
    .ft-insp-btns{display:flex;flex-wrap:wrap;gap:5px;margin-top:5px;}
    .ft-insp-btn{padding:4px 8px;border-radius:5px;border:1px solid var(--ft-border-focus,rgba(90,143,163,.5));
      background:var(--ft-accent-bg,rgba(90,143,163,.2));color:var(--ft-text-1,#DED9CE);font-size:11px;cursor:pointer;}
    .ft-insp-btn:hover{filter:brightness(1.14);}
    .ft-insp-btn.warn{border-color:rgba(196,155,92,.5);background:var(--ft-gold-bg,rgba(196,155,92,.16));color:var(--ft-gold,#C49B5C);}
    .ft-insp-meta{font-size:11px;color:var(--ft-text-2,#9A968D);display:flex;flex-wrap:wrap;gap:6px;line-height:1.45;}
    .ft-insp-chip{padding:1px 6px;border-radius:999px;background:var(--ft-accent-bg,rgba(90,143,163,.2));border:1px solid var(--ft-border-focus,rgba(90,143,163,.45));color:var(--ft-accent-hi,#72A6B9);font-size:10.5px;}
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

function setModifiedClass(btn, modified) {
  if (btn?.classList?.toggle) btn.classList.toggle('is-modified', modified);
  else if (btn?.classList) { if (modified) btn.classList.add?.('is-modified'); else btn.classList.remove?.('is-modified'); }
}

function formatNumericInput(val, step) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  const dec = Number(step) >= 1 ? (Number.isInteger(n) ? 0 : 2) : (Number(step) >= 0.1 ? 2 : 3);
  return String(Number(n.toFixed(dec)));
}

/** 创建 FTEditor 全对象通用属性检视器浮动窗口（UE 风格无截断自由输入 + ↺ 复原默认，100% Node 可测）。 */
export function createFtInspectorPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  windowManager = null, panelId = 'ft_inspector', configRegistry = null, postProcessAdapter = null,
  onOpenJsonConfig = null, initiallyOpen = false, listQuickTargets = () => [], onSelectQuickTarget = null,
  getMaterial = null, onMaterialChange = null, onResetMaterial = null, onEnableSsr = null,
  onTransformChange = null, onDirectionalLightChange = null, onCameraChange = null, onLightChange = null,
  onAudioChange = null, onGiVolumeChange = null, onFocusEntity = null, onDeleteEntity = null,
  onCreateDirectionalLight = null, onOpenStateChange = null,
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
    hdrEl.appendChild(el('span', 'ft-insp-title', '属性检视器 · Inspector (I)'));
    const btnClose = el('button', 'ft-insp-btn', '×');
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
        dragHandleEl: hdrEl, bodyEl, injectHeaderControls: true, minWidth: 286, minHeight: 220, maxWidth: 520,
      });
    }
  }

  const unsubCfg = configRegistry?.onChange ? configRegistry.onChange(() => {
    if (!disposed && !isInternalCfgEdit && isOpen && curSelection?.kind === 'postprocess') renderBody();
  }) : () => {};

  /** UE 风格参数行：常用范围滑块 + 无 min/max 硬截断自由数字框 + ↺ 复原默认按钮。 */
  function appendSlider(sec, label, value, min, max, step, onInput, fieldKey = '', defaultValue = undefined) {
    const row = el('div', 'ft-insp-row');
    const minN = Number(min), maxN = Number(max), vNum = Number(value ?? 0);
    const defVal = defaultValue !== undefined && Number.isFinite(Number(defaultValue)) ? Number(defaultValue) : vNum;
    const clampThumb = (n) => Math.min(maxN, Math.max(minN, n));
    const rng = Object.assign(el('input'), { type: 'range', min: String(minN), max: String(maxN), step: String(step), value: String(clampThumb(vNum)) });
    if (fieldKey) rng.dataset.ftInspField = fieldKey;
    const num = Object.assign(el('input', 'ft-insp-num'), { type: 'number', step: 'any', value: formatNumericInput(vNum, step), title: '自由输入任意数值（不受滑块范围限制）' });
    if (fieldKey) num.dataset.ftInspNumber = fieldKey;
    const resetBtn = Object.assign(el('button', 'ft-insp-rst', '↺'), { type: 'button', title: `恢复默认值 (${formatNumericInput(defVal, step)})` });
    if (fieldKey) { resetBtn.dataset.ftInspReset = fieldKey; resetBtn.dataset.ftInspDefault = String(defVal); }

    const applyVal = (n, { emit = true, syncNum = true } = {}) => {
      rng.value = String(clampThumb(n));
      if (syncNum) num.value = formatNumericInput(n, step);
      setModifiedClass(resetBtn, Math.abs(n - defVal) > 1e-4);
      if (emit) onInput?.(n);
    };
    setModifiedClass(resetBtn, Math.abs(vNum - defVal) > 1e-4);

    rng.addEventListener('input', () => { const n = Number(rng.value); if (Number.isFinite(n)) applyVal(n, { emit: true, syncNum: true }); });
    const onNumEdit = () => {
      const raw = String(num.value ?? '').trim();
      if (!raw || raw === '-' || raw === '+' || raw === '.' || raw === '-.') return;
      const n = Number(raw);
      if (Number.isFinite(n)) applyVal(n, { emit: true, syncNum: false });
    };
    num.addEventListener('input', onNumEdit); num.addEventListener('change', onNumEdit);
    resetBtn.addEventListener('click', () => applyVal(defVal, { emit: true, syncNum: true }));
    row.append(el('label', '', label), rng, num, resetBtn);
    sec.appendChild(row);
    return { rng, num, resetBtn, lbl: num, setValue: (v) => applyVal(Number(v), { emit: false, syncNum: true }) };
  }

  /** UE 风格三维向量行：无硬截断自由输入 X/Y/Z + ↺ 一键恢复默认向量。 */
  function appendVec3Row(sec, label, vec3, step, onChange, fieldKey = '', defaultVec3 = [0, 0, 0]) {
    const row = el('div', 'ft-insp-v3');
    const cur = [Number(vec3?.[0]) || 0, Number(vec3?.[1]) || 0, Number(vec3?.[2]) || 0];
    const def = Array.isArray(defaultVec3) ? [Number(defaultVec3[0]) || 0, Number(defaultVec3[1]) || 0, Number(defaultVec3[2]) || 0] : [0, 0, 0];
    row.appendChild(el('span', '', label));
    const inputs = cur.map((n, idx) => {
      const inp = Object.assign(el('input'), { type: 'number', step: String(step), value: formatNumericInput(n, step) });
      inp.dataset.axis = String(idx);
      if (fieldKey) inp.dataset.ftInspVec = `${fieldKey}.${idx}`;
      row.appendChild(inp);
      return inp;
    });
    const resetBtn = Object.assign(el('button', 'ft-insp-rst', '↺'), { type: 'button', title: `恢复默认 [${def.join(', ')}]` });
    if (fieldKey) resetBtn.dataset.ftInspReset = fieldKey;
    const syncReset = () => setModifiedClass(resetBtn, cur.some((v, i) => Math.abs(v - def[i]) > 1e-4));
    syncReset();

    inputs.forEach((inp, idx) => {
      const onEdit = () => {
        const raw = String(inp.value ?? '').trim();
        if (!raw || raw === '-' || raw === '+' || raw === '.' || raw === '-.') return;
        const n = Number(raw);
        if (!Number.isFinite(n)) return;
        cur[idx] = n; syncReset(); onChange?.([...cur]);
      };
      inp.addEventListener('input', onEdit); inp.addEventListener('change', onEdit);
    });
    resetBtn.addEventListener('click', () => {
      for (let i = 0; i < 3; i += 1) { cur[i] = def[i]; inputs[i].value = formatNumericInput(def[i], step); }
      syncReset(); onChange?.([...cur]);
    });
    row.appendChild(resetBtn);
    sec.appendChild(row);
    return { inputs, resetBtn };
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
      empty.appendChild(el('div', 'ft-insp-meta', '单击大纲或 3D 视口中的任意对象（主光 / 点聚光 / 声源 / GiVolume / 相机 / 后效 / 网格）即可检视与实时编辑全部属性；数字框支持自由输入突破滑块上下限，右侧 ↺ 一键复原默认值。'));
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
