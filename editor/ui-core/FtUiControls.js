// FtUiControls.js — UE5 Details 风格 5 大统一控件原语库（无截断自由输入+金亮 ↺ / Vec3 拖拽微调 / 30×16 拨动开关 / 单行分段<=4 / 28px 折叠组 · <=260L）。
// 严格 0 动态 HTML 拼接 / 0 Emoji / 0 硬编码旧深蓝 / --release 0 B 物理剥离。

import { injectFtUiTokens } from './FtUiTokens.js';
import { createFtIcon } from './FtIconRegistry.js';

export const FT_UI_CONTROLS_STYLE_ID = 'ft-ui-controls-v1-style';

function setMod(btn, modified) {
  if (!btn?.classList) return;
  if (typeof btn.classList.toggle === 'function') btn.classList.toggle('is-modified', Boolean(modified));
  else if (modified) btn.classList.add?.('is-modified');
  else btn.classList.remove?.('is-modified');
}

function fmtNum(val, step) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  const dec = Number(step) >= 1 ? (Number.isInteger(n) ? 0 : 2) : (Number(step) >= 0.1 ? 2 : 3);
  return String(Number(n.toFixed(dec)));
}

export function injectFtUiControlsStyles(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || typeof doc.createElement !== 'function') return null;
  injectFtUiTokens(doc);
  const existing = doc.getElementById?.(FT_UI_CONTROLS_STYLE_ID);
  if (existing) return existing;
  const mount = doc.head || doc.documentElement || null;
  if (!mount || typeof mount.appendChild !== 'function') return null;
  const st = doc.createElement('style');
  st.id = FT_UI_CONTROLS_STYLE_ID;
  st.textContent = [
    '.ft-ctrl-sec{border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));overflow:hidden;margin-bottom:6px;}',
    '.ft-ctrl-sec-hdr{height:28px;min-height:28px;padding:0 8px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));display:flex;align-items:center;justify-content:space-between;gap:6px;cursor:pointer;user-select:none;}',
    '.ft-ctrl-sec-hl{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:700;color:var(--ft-text-1,#DED9CE);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.ft-ctrl-sec-hr{display:inline-flex;align-items:center;gap:4px;flex-shrink:0;}.ft-ctrl-sec-tag{font:600 9.6px ui-monospace,Consolas,monospace;padding:1px 6px;border-radius:999px;background:var(--ft-accent-bg,rgba(90,143,163,.2));color:var(--ft-accent-hi,#72A6B9);white-space:nowrap;}',
    '.ft-ctrl-sec-body{padding:7px 8px;display:flex;flex-direction:column;gap:5px;}.ft-ctrl-sec.collapsed .ft-ctrl-sec-body{display:none;}',
    '.ft-ctrl-row{display:grid;grid-template-columns:80px minmax(0,1fr) 58px 20px;align-items:center;gap:4px;min-height:22px;}',
    '.ft-ctrl-row label{color:var(--ft-text-2,#9A968D);font-size:10.8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}.ft-ctrl-row input[type=range]{width:100%;accent-color:var(--ft-accent,#5A8FA3);margin:0;}',
    '.ft-ctrl-num,.ft-ctrl-sel{width:100%;height:22px;box-sizing:border-box;padding:0 5px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font:10.8px ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;outline:none;}',
    '.ft-ctrl-num{text-align:right;}.ft-ctrl-num:focus,.ft-ctrl-sel:focus{border-color:var(--ft-accent-hi,#72A6B9);}',
    '.ft-ctrl-rst{width:20px;height:20px;padding:0;border-radius:4px;border:1px solid transparent;background:transparent;color:var(--ft-text-3,#6D6A63);font:700 12px/1 system-ui,sans-serif;cursor:pointer;opacity:.26;display:inline-flex;align-items:center;justify-content:center;transition:opacity .12s,color .12s,background .12s,border-color .12s;}',
    '.ft-ctrl-rst.is-modified{opacity:1;color:var(--ft-gold,#C49B5C);border-color:rgba(196,155,92,.48);background:var(--ft-gold-bg,rgba(196,155,92,.15));}',
    '.ft-ctrl-rst:hover{opacity:1;color:var(--ft-gold,#C49B5C);border-color:var(--ft-gold,#C49B5C);background:rgba(196,155,92,.24);}',
    '.ft-ctrl-v3{display:grid;grid-template-columns:38px repeat(3,minmax(0,1fr)) 20px;align-items:center;gap:4px;min-height:22px;}.ft-ctrl-v3-lbl{font-size:10.8px;color:var(--ft-text-2,#9A968D);cursor:ew-resize;user-select:none;white-space:nowrap;}',
    '.ft-ctrl-v3-cell{position:relative;min-width:0;}.ft-ctrl-v3-cell i{position:absolute;left:0;top:3px;bottom:3px;width:2.5px;border-radius:2px;pointer-events:none;}.ft-ctrl-v3-cell input{padding-left:7px;}',
    '.ft-ctrl-tog{display:grid;grid-template-columns:minmax(0,1fr) 32px 20px;align-items:center;gap:6px;min-height:22px;}.ft-ctrl-tog-lbl{font-size:10.8px;color:var(--ft-text-1,#DED9CE);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.ft-ctrl-sw{width:30px;height:16px;border-radius:99px;border:1px solid var(--ft-border,rgba(222,217,206,.18));background:var(--ft-bg-0,#111214);position:relative;cursor:pointer;padding:0;transition:background .14s,border-color .14s;}',
    '.ft-ctrl-sw::after{content:"";position:absolute;top:2px;left:2px;width:10px;height:10px;border-radius:99px;background:var(--ft-text-2,#9A968D);transition:transform .14s,background .14s;}',
    '.ft-ctrl-sw.on{background:var(--ft-accent-bg,rgba(90,143,163,.24));border-color:var(--ft-accent-hi,#72A6B9);}.ft-ctrl-sw.on::after{transform:translateX(14px);background:var(--ft-accent-hi,#72A6B9);}',
    '.ft-ctrl-seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2px;padding:2px;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.14));}',
    '.ft-ctrl-seg-btn{height:22px;padding:0 5px;border-radius:3.5px;border:1px solid transparent;background:transparent;color:var(--ft-text-2,#9A968D);font-size:10.4px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;}',
    '.ft-ctrl-seg-btn.active{background:var(--ft-accent-bg,rgba(90,143,163,.24));border-color:var(--ft-border-focus,rgba(90,143,163,.62));color:var(--ft-text-1,#DED9CE);}',
  ].join('\n');
  mount.appendChild(st);
  return st;
}

/** 1. UE5 滑块行：推荐滑块 + 无 min/max 硬截断自由数字框 + 偏离默认金亮 ↺。 */
export function createFtSliderRow({
  doc = typeof document !== 'undefined' ? document : null,
  label = '', value = 0, min = 0, max = 1, step = 0.01, defaultValue = undefined, fieldKey = '', onInput = null,
} = {}) {
  injectFtUiControlsStyles(doc);
  const minN = Number(min), maxN = Number(max), vNum = Number(value ?? 0);
  const defVal = defaultValue !== undefined && Number.isFinite(Number(defaultValue)) ? Number(defaultValue) : vNum;
  const clampThumb = (n) => Math.min(maxN, Math.max(minN, n));
  const row = doc.createElement('div'); row.className = 'ft-ctrl-row';
  if (row.dataset) { row.dataset.ftCtrlRow = 'slider'; row.dataset.ftSearchText = String(label || fieldKey).toLowerCase(); }
  const lbl = doc.createElement('label'); lbl.textContent = String(label);
  const rng = Object.assign(doc.createElement('input'), { type: 'range', min: String(minN), max: String(maxN), step: String(step), value: String(clampThumb(vNum)) });
  if (fieldKey && rng.dataset) rng.dataset.ftInspField = fieldKey;
  const num = Object.assign(doc.createElement('input'), { className: 'ft-ctrl-num', type: 'number', step: 'any', value: fmtNum(vNum, step), title: '自由输入任意数值（不受滑块范围限制）' });
  if (fieldKey && num.dataset) num.dataset.ftInspNumber = fieldKey;
  const resetBtn = Object.assign(doc.createElement('button'), { className: 'ft-ctrl-rst', type: 'button', textContent: '↺', title: `恢复默认值 (${fmtNum(defVal, step)})` });
  if (fieldKey && resetBtn.dataset) { resetBtn.dataset.ftInspReset = fieldKey; resetBtn.dataset.ftInspDefault = String(defVal); }

  let curVal = vNum;
  const syncMod = (v) => { const mod = Math.abs(v - defVal) > 1e-4; setMod(resetBtn, mod); if (row.dataset) row.dataset.ftModified = mod ? '1' : '0'; };
  const applyVal = (n, { emit = true, syncNum = true } = {}) => {
    curVal = n; rng.value = String(clampThumb(n)); if (syncNum) num.value = fmtNum(n, step);
    syncMod(n); if (emit) onInput?.(n);
  };
  syncMod(vNum);
  const onRng = () => { const n = Number(rng.value); if (Number.isFinite(n)) applyVal(n, { emit: true, syncNum: true }); };
  const onNum = () => {
    const raw = String(num.value ?? '').trim();
    if (!raw || /^[-+]?\.?$/.test(raw) || raw === '-.') return;
    const n = Number(raw); if (Number.isFinite(n)) applyVal(n, { emit: true, syncNum: false });
  };
  const onRst = () => applyVal(defVal, { emit: true, syncNum: true });
  rng.addEventListener?.('input', onRng); num.addEventListener?.('input', onNum);
  num.addEventListener?.('change', onNum); resetBtn.addEventListener?.('click', onRst);
  row.append(lbl, rng, num, resetBtn);
  return {
    row, rng, num, resetBtn, lbl: num,
    getValue: () => curVal, isModified: () => Math.abs(curVal - defVal) > 1e-4,
    setValue: (v) => applyVal(Number(v), { emit: false, syncNum: true }),
    dispose() { rng.removeEventListener?.('input', onRng); num.removeEventListener?.('input', onNum); num.removeEventListener?.('change', onNum); resetBtn.removeEventListener?.('click', onRst); },
  };
}

/** 2. UE5 三维向量行：无硬截断 X/Y/Z 自由输入 + 标签拖拽微调（Alt 0.1× / Shift 10×）+ 金亮 ↺。 */
export function createFtVec3Row({
  doc = typeof document !== 'undefined' ? document : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  label = '', value = [0, 0, 0], step = 0.1, defaultValue = [0, 0, 0], fieldKey = '', onChange = null,
} = {}) {
  injectFtUiControlsStyles(doc);
  const cur = [Number(value?.[0]) || 0, Number(value?.[1]) || 0, Number(value?.[2]) || 0];
  const def = Array.isArray(defaultValue) ? [Number(defaultValue[0]) || 0, Number(defaultValue[1]) || 0, Number(defaultValue[2]) || 0] : [0, 0, 0];
  const axisColors = ['var(--ft-danger,#B65B52)', 'var(--ft-play,#5A9478)', 'var(--ft-accent,#5A8FA3)'];
  const row = doc.createElement('div'); row.className = 'ft-ctrl-v3';
  if (row.dataset) { row.dataset.ftCtrlRow = 'vec3'; row.dataset.ftSearchText = String(label || fieldKey).toLowerCase(); }
  const lbl = Object.assign(doc.createElement('span'), { className: 'ft-ctrl-v3-lbl', textContent: String(label), title: '按住左右拖拽整体微调（Alt 0.1× / Shift 10×）' });
  row.appendChild(lbl);

  const resetBtn = Object.assign(doc.createElement('button'), { className: 'ft-ctrl-rst', type: 'button', textContent: '↺', title: `恢复默认 [${def.join(', ')}]` });
  if (fieldKey && resetBtn.dataset) resetBtn.dataset.ftInspReset = fieldKey;
  const syncMod = () => { const mod = cur.some((v, i) => Math.abs(v - def[i]) > 1e-4); setMod(resetBtn, mod); if (row.dataset) row.dataset.ftModified = mod ? '1' : '0'; };
  const inputs = cur.map((n, idx) => {
    const cell = doc.createElement('div'); cell.className = 'ft-ctrl-v3-cell';
    const bar = doc.createElement('i'); bar.style.background = axisColors[idx];
    const inp = Object.assign(doc.createElement('input'), { className: 'ft-ctrl-num', type: 'number', step: String(step), value: fmtNum(n, step) });
    if (inp.dataset) { inp.dataset.axis = String(idx); if (fieldKey) inp.dataset.ftInspVec = `${fieldKey}.${idx}`; }
    const onEdit = () => {
      const raw = String(inp.value ?? '').trim();
      if (!raw || /^[-+]?\.?$/.test(raw) || raw === '-.') return;
      const num = Number(raw); if (!Number.isFinite(num)) return;
      cur[idx] = num; syncMod(); onChange?.([...cur]);
    };
    inp.addEventListener?.('input', onEdit); inp.addEventListener?.('change', onEdit);
    cell.append(bar, inp); row.appendChild(cell); return inp;
  });

  let scrubbing = false, scrubStartX = 0, scrubBase = [0, 0, 0];
  const onLblDown = (ev) => { if (ev?.button !== undefined && ev.button !== 0) return; scrubbing = true; scrubStartX = Number(ev?.clientX) || 0; scrubBase = [...cur]; ev?.preventDefault?.(); };
  const onWinMove = (ev) => {
    if (!scrubbing || !ev) return;
    const mult = ev.altKey ? 0.1 : (ev.shiftKey ? 10 : 1);
    const delta = ((Number(ev.clientX) || 0) - scrubStartX) * Number(step || 0.1) * 0.25 * mult;
    for (let i = 0; i < 3; i += 1) { cur[i] = Number((scrubBase[i] + delta).toFixed(3)); inputs[i].value = fmtNum(cur[i], step); }
    syncMod(); onChange?.([...cur]);
  };
  const onWinUp = () => { scrubbing = false; };
  lbl.addEventListener?.('pointerdown', onLblDown);
  windowObj?.addEventListener?.('pointermove', onWinMove);
  windowObj?.addEventListener?.('pointerup', onWinUp);
  resetBtn.addEventListener?.('click', () => { for (let i = 0; i < 3; i += 1) { cur[i] = def[i]; inputs[i].value = fmtNum(def[i], step); } syncMod(); onChange?.([...cur]); });
  syncMod(); row.appendChild(resetBtn);
  return {
    row, inputs, resetBtn, getValue: () => [...cur],
    dispose() { lbl.removeEventListener?.('pointerdown', onLblDown); windowObj?.removeEventListener?.('pointermove', onWinMove); windowObj?.removeEventListener?.('pointerup', onWinUp); },
  };
}

/** 3. UE5 统一拨动开关行（30×16 pill switch + 金亮 ↺）。 */
export function createFtToggleRow({
  doc = typeof document !== 'undefined' ? document : null,
  label = '', checked = false, defaultValue = undefined, fieldKey = '', onChange = null,
} = {}) {
  injectFtUiControlsStyles(doc);
  let cur = Boolean(checked);
  const def = defaultValue !== undefined ? Boolean(defaultValue) : cur;
  const row = doc.createElement('div'); row.className = 'ft-ctrl-tog';
  if (row.dataset) { row.dataset.ftCtrlRow = 'toggle'; row.dataset.ftSearchText = String(label || fieldKey).toLowerCase(); }
  const lbl = Object.assign(doc.createElement('span'), { className: 'ft-ctrl-tog-lbl', textContent: String(label) });
  const sw = Object.assign(doc.createElement('button'), { className: cur ? 'ft-ctrl-sw on' : 'ft-ctrl-sw', type: 'button', title: String(label) });
  sw.setAttribute?.('role', 'switch'); sw.setAttribute?.('aria-checked', String(cur));
  if (fieldKey && sw.dataset) sw.dataset.ftInspField = fieldKey;
  const resetBtn = Object.assign(doc.createElement('button'), { className: 'ft-ctrl-rst', type: 'button', textContent: '↺', title: `恢复默认 (${def ? '开' : '关'})` });
  if (fieldKey && resetBtn.dataset) resetBtn.dataset.ftInspReset = fieldKey;
  const sync = (val, emit = false) => {
    cur = Boolean(val);
    if (sw.classList?.toggle) sw.classList.toggle('on', cur); else sw.className = cur ? 'ft-ctrl-sw on' : 'ft-ctrl-sw';
    sw.setAttribute?.('aria-checked', String(cur));
    const mod = cur !== def; setMod(resetBtn, mod); if (row.dataset) row.dataset.ftModified = mod ? '1' : '0';
    if (emit) onChange?.(cur);
  };
  sw.addEventListener?.('click', () => sync(!cur, true));
  resetBtn.addEventListener?.('click', () => sync(def, true));
  sync(cur, false); row.append(lbl, sw, resetBtn);
  return { row, toggleEl: sw, resetBtn, getChecked: () => cur, setChecked: (v) => sync(v, false) };
}

/** 4. UE5 单行分段控件（<=4 项严格单行等分零折行；>4 项自动切单行下拉）。 */
export function createFtSegmentedGroup({
  doc = typeof document !== 'undefined' ? document : null,
  options = [], value = '', fieldKey = '', maxInline = 4, onChange = null,
} = {}) {
  injectFtUiControlsStyles(doc);
  const norm = (Array.isArray(options) ? options : []).map((o) => (typeof o === 'string' ? { value: o, label: o } : { value: String(o.value), label: String(o.label ?? o.value) }));
  let cur = String(value ?? norm[0]?.value ?? '');
  if (norm.length > Math.max(1, maxInline)) {
    const sel = doc.createElement('select'); sel.className = 'ft-ctrl-sel';
    if (sel.dataset) { sel.dataset.ftSegmentedMode = 'select'; if (fieldKey) sel.dataset.ftInspField = fieldKey; }
    for (const o of norm) sel.appendChild(Object.assign(doc.createElement('option'), { value: o.value, textContent: o.label, selected: o.value === cur }));
    sel.addEventListener?.('change', () => { cur = sel.value; onChange?.(cur); });
    return { element: sel, mode: 'select', getValue: () => cur, setValue: (v) => { cur = String(v); sel.value = cur; } };
  }
  const wrap = doc.createElement('div'); wrap.className = 'ft-ctrl-seg';
  if (wrap.dataset) { wrap.dataset.ftSegmentedMode = 'segmented'; if (fieldKey) wrap.dataset.ftInspField = fieldKey; }
  const btns = norm.map((o) => {
    const b = Object.assign(doc.createElement('button'), { type: 'button', className: o.value === cur ? 'ft-ctrl-seg-btn active' : 'ft-ctrl-seg-btn', textContent: o.label });
    if (b.dataset) b.dataset.segValue = o.value;
    b.addEventListener?.('click', () => {
      cur = o.value;
      for (const x of btns) { const on = x.dataset?.segValue === cur; if (x.classList?.toggle) x.classList.toggle('active', on); else x.className = on ? 'ft-ctrl-seg-btn active' : 'ft-ctrl-seg-btn'; }
      onChange?.(cur);
    });
    wrap.appendChild(b); return b;
  });
  return {
    element: wrap, mode: 'segmented', getValue: () => cur,
    setValue: (v) => { cur = String(v); for (const x of btns) { const on = x.dataset?.segValue === cur; if (x.classList?.toggle) x.classList.toggle('active', on); else x.className = on ? 'ft-ctrl-seg-btn active' : 'ft-ctrl-seg-btn'; } },
  };
}

/** 5. UE5 统一 28px 可折叠分组卡片（支持 13px SVG 图标、状态徽章与整组 ↺ 重置）。 */
export function createFtCollapsibleSection({
  doc = typeof document !== 'undefined' ? document : null,
  title = '', icon = '', badge = '', defaultOpen = true, onReset = null,
} = {}) {
  injectFtUiControlsStyles(doc);
  let open = Boolean(defaultOpen);
  const sec = doc.createElement('div'); sec.className = open ? 'ft-ctrl-sec' : 'ft-ctrl-sec collapsed';
  if (sec.dataset) sec.dataset.ftCollapsibleSection = '1';
  const hdr = doc.createElement('div'); hdr.className = 'ft-ctrl-sec-hdr';
  const hl = doc.createElement('span'); hl.className = 'ft-ctrl-sec-hl';
  const chev = Object.assign(doc.createElement('span'), { textContent: open ? '▾' : '▸' });
  hl.appendChild(chev);
  if (icon) { const ic = createFtIcon(icon, { doc, size: 13 }); if (ic) hl.appendChild(ic); }
  hl.appendChild(Object.assign(doc.createElement('span'), { textContent: String(title) }));
  const hr = doc.createElement('span'); hr.className = 'ft-ctrl-sec-hr';
  if (badge) hr.appendChild(Object.assign(doc.createElement('span'), { className: 'ft-ctrl-sec-tag', textContent: String(badge) }));
  if (typeof onReset === 'function') {
    const rb = Object.assign(doc.createElement('button'), { type: 'button', className: 'ft-ctrl-rst is-modified', textContent: '↺', title: '重置本组全部参数' });
    rb.addEventListener?.('click', (ev) => { ev.stopPropagation?.(); onReset(); }); hr.appendChild(rb);
  }
  hdr.append(hl, hr);
  const body = doc.createElement('div'); body.className = 'ft-ctrl-sec-body';
  const setOpen = (v) => {
    open = Boolean(v); chev.textContent = open ? '▾' : '▸';
    if (sec.classList?.toggle) sec.classList.toggle('collapsed', !open); else sec.className = open ? 'ft-ctrl-sec' : 'ft-ctrl-sec collapsed';
  };
  hdr.addEventListener?.('click', () => setOpen(!open));
  sec.append(hdr, body);
  return { section: sec, header: hdr, body, setOpen, isOpen: () => open };
}
