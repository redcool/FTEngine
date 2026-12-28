// FtInspectorPanel.js — FTEditor 通用浮动属性检视器（Transform + FT_PBR 材质 Roughness/Metallic/Color/AO/Dust/Emissive + Camera + Light，独立零件 · <=350L）。
// 零 WebGPU / 零 Three.js 强耦合：通过回调适配器驱动任意渲染器，接入 EditorPanelWindowManager（拖拽/缩放/折叠/布局持久化），支持实时调低地表 Roughness 立即触发 Hi-Z SSR 反射。

const STYLE_ID = 'ft-inspector-panel-style-v1';

function injectInspectorStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const st = document.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
    .ft-insp-win{position:fixed;top:156px;right:14px;width:328px;max-height:calc(100vh - 172px);z-index:1650;
      display:none;flex-direction:column;background:rgba(10,16,28,.95);color:#e2e8f0;
      border:1px solid rgba(56,189,248,.42);border-radius:10px;box-shadow:0 12px 34px rgba(0,0,0,.55);
      backdrop-filter:blur(10px);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;overflow:hidden;}
    .ft-insp-win.open{display:flex;}
    .ft-insp-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;
      background:rgba(15,23,42,.96);border-bottom:1px solid rgba(56,189,248,.24);user-select:none;}
    .ft-insp-title{font-weight:700;font-size:12.5px;color:#38bdf8;white-space:nowrap;}
    .ft-insp-body{padding:9px 10px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;}
    .ft-insp-sec{background:rgba(15,23,42,.72);border:1px solid rgba(148,163,184,.2);border-radius:7px;padding:7px 8px;}
    .ft-insp-sec-t{font-size:11px;font-weight:700;color:#93c5fd;margin:0 0 6px;display:flex;justify-content:space-between;align-items:center;}
    .ft-insp-row{display:grid;grid-template-columns:86px minmax(0,1fr) 44px;align-items:center;gap:6px;margin-bottom:5px;}
    .ft-insp-row label{color:#cbd5e1;font-size:11px;}
    .ft-insp-row input[type=range]{width:100%;accent-color:#38bdf8;margin:0;}
    .ft-insp-row .val{font:11px ui-monospace,Consolas,monospace;color:#f8fafc;text-align:right;}
    .ft-insp-v3{display:grid;grid-template-columns:36px repeat(3,minmax(0,1fr));gap:4px;align-items:center;margin-bottom:4px;}
    .ft-insp-v3 span{font-size:11px;color:#94a3b8;}
    .ft-insp-v3 input,.ft-insp-sel{width:100%;box-sizing:border-box;padding:3px 5px;border-radius:5px;
      border:1px solid rgba(148,163,184,.32);background:#0f172a;color:#f8fafc;font:11px ui-monospace,Consolas,monospace;}
    .ft-insp-btns{display:flex;flex-wrap:wrap;gap:5px;margin-top:4px;}
    .ft-insp-btn{padding:4px 8px;border-radius:5px;border:1px solid rgba(56,189,248,.45);
      background:rgba(14,165,233,.16);color:#e0f2fe;font-size:11px;cursor:pointer;}
    .ft-insp-btn:hover{background:rgba(14,165,233,.32);}
    .ft-insp-btn.warn{border-color:rgba(251,191,36,.45);background:rgba(245,158,11,.16);color:#fde68a;}
    .ft-insp-meta{font-size:11px;color:#94a3b8;display:flex;flex-wrap:wrap;gap:6px;}
    .ft-insp-chip{padding:1px 6px;border-radius:999px;background:rgba(56,189,248,.14);border:1px solid rgba(56,189,248,.32);color:#7dd3fc;font-size:10.5px;}
  `;
  document.head.appendChild(st);
}

export function escapeHtml(raw) {
  return String(raw ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function mkEl(tag, className = '', text = null) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== null && text !== undefined) el.textContent = String(text);
  return el;
}

function rgb01ToHex(rgb) {
  const c = (v) => Math.max(0, Math.min(255, Math.round((Number(v) || 0) * 255))).toString(16).padStart(2, '0');
  return `#${c(rgb?.[0])}${c(rgb?.[1])}${c(rgb?.[2])}`;
}

function hexToRgb01(hex) {
  const s = String(hex || '#ffffff').replace('#', '');
  if (s.length !== 6) return [1, 1, 1];
  return [parseInt(s.slice(0, 2), 16) / 255, parseInt(s.slice(2, 4), 16) / 255, parseInt(s.slice(4, 6), 16) / 255];
}

/** 创建 FTEditor 通用属性检视器浮动窗口（零渲染器耦合，100% Node 可测）。 */
export function createFtInspectorPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  windowManager = null,
  initiallyOpen = false,
  listQuickTargets = () => [],
  onSelectQuickTarget = null,
  getMaterial = null,
  onMaterialChange = null,
  onResetMaterial = null,
  onEnableSsr = null,
  onTransformChange = null,
  onCameraChange = null,
  onLightChange = null,
  onOpenStateChange = null,
} = {}) {
  let isOpen = Boolean(initiallyOpen);
  let curSelection = null;
  let root = null;
  let bodyEl = null;
  let winHandle = null;
  let disposed = false;

  if (container && typeof document !== 'undefined') {
    injectInspectorStyles();
    root = document.createElement('div');
    root.className = `ft-insp-win${isOpen ? ' open' : ''}`;
    root.dataset.ftPanelId = 'ft_inspector';
    root.innerHTML = `<div class="ft-insp-hdr"><span class="ft-insp-title">🎛 属性检视器 · Inspector</span></div><div class="ft-insp-body"></div>`;
    bodyEl = root.querySelector('.ft-insp-body');
    container.appendChild(root);
    if (windowManager) {
      winHandle = windowManager.registerPanel({
        id: 'ft_inspector',
        title: '属性检视器 Inspector',
        panelEl: root,
        headerEl: root.querySelector('.ft-insp-hdr'),
        bodyEl,
        injectHeaderControls: true,
        minWidth: 280,
        minHeight: 220,
        maxWidth: 520,
        onClose: () => close(),
      });
    }
  }

  function appendSlider(sec, label, value, min, max, step, onInput) {
    const row = mkEl('div', 'ft-insp-row');
    const vNum = Number(value ?? 0);
    const rng = Object.assign(mkEl('input'), { type: 'range', min: String(min), max: String(max), step: String(step), value: String(vNum) });
    const valEl = mkEl('span', 'val', vNum.toFixed(2));
    rng.addEventListener('input', () => { const n = Number(rng.value); valEl.textContent = n.toFixed(2); onInput?.(n); });
    row.append(mkEl('label', '', label), rng, valEl);
    sec.appendChild(row);
    return { rng, lbl: valEl };
  }

  function appendVec3Row(sec, label, vec3, step, onChange) {
    const row = mkEl('div', 'ft-insp-v3');
    const v = [Number(vec3?.[0]) || 0, Number(vec3?.[1]) || 0, Number(vec3?.[2]) || 0];
    row.appendChild(mkEl('span', '', label));
    const inputs = v.map((n, idx) => {
      const inp = Object.assign(mkEl('input'), { type: 'number', step: String(step), value: String(Number(n.toFixed(2))) });
      inp.dataset.axis = String(idx);
      row.appendChild(inp);
      return inp;
    });
    for (const inp of inputs) inp.addEventListener('change', () => onChange?.(inputs.map((el) => Number(el.value) || 0)));
    sec.appendChild(row);
  }

  function createSecHeader(leftText, rightText = '', chip = false) {
    const hdr = mkEl('div', 'ft-insp-sec-t');
    hdr.append(mkEl('span', '', leftText), mkEl('span', chip ? 'ft-insp-chip' : '', rightText));
    return hdr;
  }

  function renderBody() {
    if (!bodyEl || disposed) return;
    bodyEl.innerHTML = '';

    // 1. 场景对象快选栏（未点选物体时也能 1 键选中 Terrain / 雕像 / MainCamera）
    const targets = listQuickTargets() || [];
    if (targets.length > 0) {
      const qSec = mkEl('div', 'ft-insp-sec');
      qSec.appendChild(createSecHeader('场景对象快速选择', `${targets.length} 项`));
      const selEl = mkEl('select', 'ft-insp-sel');
      const curKey = curSelection ? `${curSelection.kind}:${curSelection.id}` : '';
      selEl.appendChild(Object.assign(mkEl('option', '', '-- 点击 3D 视口或在此直选对象 --'), { value: '' }));
      for (const t of targets) {
        const k = `${t.kind}:${t.id}`;
        const opt = Object.assign(mkEl('option', '', t.label ?? t.id), { value: k, selected: k === curKey });
        selEl.appendChild(opt);
      }
      selEl.addEventListener('change', () => {
        const found = targets.find((t) => `${t.kind}:${t.id}` === selEl.value);
        if (found) onSelectQuickTarget?.(found);
      });
      qSec.appendChild(selEl);
      bodyEl.appendChild(qSec);
    }

    if (!curSelection) {
      const empty = mkEl('div', 'ft-insp-sec');
      empty.appendChild(mkEl('div', 'ft-insp-meta', '请在 3D 视口左键点选任意物体（如 Terrain 地表 / 雕像 / 光源 / MainCamera），或在上方下拉框直接选取以检视与调节 PBR 材质参数。'));
      bodyEl.appendChild(empty);
      return;
    }

    // 2. 对象头信息（严格 textContent 零 innerHTML 注入）
    const infoSec = mkEl('div', 'ft-insp-sec');
    const kindTag = curSelection.kind === 'camera' ? 'Camera' : (curSelection.kind === 'light' ? 'Light' : 'VirtualMesh');
    infoSec.appendChild(createSecHeader(curSelection.label || curSelection.id, kindTag, true));
    const metaEl = mkEl('div', 'ft-insp-meta');
    metaEl.appendChild(mkEl('span', '', `ID: ${curSelection.id}`));
    if (curSelection.meshName) metaEl.appendChild(mkEl('span', '', `Asset: ${curSelection.meshName}`));
    if (curSelection.materialId != null) metaEl.appendChild(mkEl('span', '', `Mat #${curSelection.materialId}`));
    infoSec.appendChild(metaEl);
    bodyEl.appendChild(infoSec);

    // 3. Transform 组件
    if (Array.isArray(curSelection.position)) {
      const trSec = mkEl('div', 'ft-insp-sec');
      trSec.appendChild(createSecHeader('Transform', '世界坐标'));
      appendVec3Row(trSec, '位置', curSelection.position, 0.25, (pos) => { curSelection = { ...curSelection, position: pos }; onTransformChange?.(curSelection, { position: pos }); });
      if (Array.isArray(curSelection.rotationDeg)) {
        appendVec3Row(trSec, '旋转°', curSelection.rotationDeg, 1, (rot) => { curSelection = { ...curSelection, rotationDeg: rot }; onTransformChange?.(curSelection, { rotationDeg: rot }); });
      }
      if (curSelection.canScale !== false && Array.isArray(curSelection.scale)) {
        appendVec3Row(trSec, '缩放', curSelection.scale, 0.1, (sc) => { curSelection = { ...curSelection, scale: sc }; onTransformChange?.(curSelection, { scale: sc }); });
      }
      bodyEl.appendChild(trSec);
    }

    // 4. FT_PBR 材质组件（核心：实时调 Roughness 触发 SSR 镜面反射）
    if (curSelection.kind === 'mesh' && curSelection.materialId != null && typeof getMaterial === 'function') {
      const mat = getMaterial(curSelection.materialId);
      if (mat) {
        const mSec = mkEl('div', 'ft-insp-sec');
        mSec.appendChild(createSecHeader('Material · FT_PBR', `#${mat.id} ${mat.name || ''}`));
        const roughCtl = appendSlider(mSec, 'Roughness 粗糙', mat.roughness ?? 0.75, 0.02, 1.0, 0.01, (v) => onMaterialChange?.(mat.id, { roughness: v }));
        const metalCtl = appendSlider(mSec, 'Metallic 金属', mat.metallic ?? 0.0, 0.0, 1.0, 0.01, (v) => onMaterialChange?.(mat.id, { metallic: v }));
        appendSlider(mSec, 'AO 遮蔽强度', mat.ao ?? 0.9, 0.0, 1.0, 0.02, (v) => onMaterialChange?.(mat.id, { ao: v }));
        const dustCtl = appendSlider(mSec, 'Dust 顶部落灰', mat.dust ?? 0.0, 0.0, 0.6, 0.01, (v) => onMaterialChange?.(mat.id, { dust: v }));
        appendSlider(mSec, 'Emissive 发光', mat.emissiveStr ?? 0.0, 0.0, 4.0, 0.05, (v) => onMaterialChange?.(mat.id, { emissiveStr: v, emissive: mat.emissiveStr > 0 ? mat.emissive : [1.0, 0.72, 0.35] }));
        const colRow = mkEl('div', 'ft-insp-row');
        const hexCol = rgb01ToHex(mat.albedo);
        const colInp = Object.assign(mkEl('input'), { type: 'color', value: hexCol });
        colInp.style.cssText = 'width:100%;height:22px;border:none;background:transparent;cursor:pointer;';
        const colLbl = mkEl('span', 'val', hexCol);
        colInp.addEventListener('input', () => { colLbl.textContent = colInp.value; onMaterialChange?.(mat.id, { albedo: hexToRgb01(colInp.value) }); });
        colRow.append(mkEl('label', '', 'BaseColor 底色'), colInp, colLbl);
        mSec.appendChild(colRow);

        const btnRow = mkEl('div', 'ft-insp-btns');
        const btnMirror = mkEl('button', 'ft-insp-btn', '🪞 湿滑镜面 (R=0.06 · 开SSR)');
        btnMirror.addEventListener('click', () => {
          onMaterialChange?.(mat.id, { roughness: 0.06, metallic: 0.12, dust: 0.0 });
          onEnableSsr?.();
          roughCtl.rng.value = '0.06'; roughCtl.lbl.textContent = '0.06';
          metalCtl.rng.value = '0.12'; metalCtl.lbl.textContent = '0.12';
          dustCtl.rng.value = '0.00'; dustCtl.lbl.textContent = '0.00';
        });
        const btnReset = mkEl('button', 'ft-insp-btn warn', '↩ 恢复材质默认');
        btnReset.addEventListener('click', () => { onResetMaterial?.(mat.id); renderBody(); });
        btnRow.append(btnMirror, btnReset);
        mSec.appendChild(btnRow);
        bodyEl.appendChild(mSec);
      }
    }

    // 5. Camera / Light 组件
    if (curSelection.kind === 'camera') {
      const cSec = mkEl('div', 'ft-insp-sec');
      cSec.appendChild(createSecHeader('Camera 相机组件', curSelection.projection || 'perspective'));
      appendSlider(cSec, 'FOV 视场角°', curSelection.fovDeg ?? 54, 20, 110, 1, (v) => { curSelection = { ...curSelection, fovDeg: v }; onCameraChange?.(curSelection.id, { fovDeg: v }); });
      bodyEl.appendChild(cSec);
    }
    if (curSelection.kind === 'light') {
      const lSec = mkEl('div', 'ft-insp-sec');
      lSec.appendChild(createSecHeader('Light 光源组件', curSelection.lightType || 'point'));
      appendSlider(lSec, 'Intensity 强度', curSelection.intensity ?? 8.5, 0.5, 40.0, 0.5, (v) => { curSelection = { ...curSelection, intensity: v }; onLightChange?.(curSelection.id, { intensity: v }); });
      appendSlider(lSec, 'Radius 半径m', curSelection.baseRadius ?? 20, 2.0, 100.0, 0.5, (v) => { curSelection = { ...curSelection, baseRadius: v }; onLightChange?.(curSelection.id, { radius: v }); });
      bodyEl.appendChild(lSec);
    }
  }

  function open() {
    if (disposed) return;
    isOpen = true;
    root?.classList.add('open');
    winHandle?.setHidden?.(false);
    winHandle?.bringToFront?.();
    renderBody();
    onOpenStateChange?.(true);
  }

  function close() {
    if (disposed) return;
    isOpen = false;
    root?.classList.remove('open');
    onOpenStateChange?.(false);
  }

  function toggle() {
    if (isOpen) close(); else open();
    return isOpen;
  }

  function setSelection(sel) {
    curSelection = sel ? { ...sel } : null;
    if (isOpen) renderBody();
  }

  return {
    open,
    close,
    toggle,
    setSelection,
    refresh: () => { if (isOpen) renderBody(); },
    getSelection: () => (curSelection ? { ...curSelection } : null),
    get isOpen() { return isOpen; },
    dispose() {
      if (disposed) return;
      disposed = true;
      winHandle?.dispose?.();
      root?.remove?.();
      root = null; bodyEl = null;
    },
  };
}
