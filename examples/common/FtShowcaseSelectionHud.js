// FtShowcaseSelectionHud.js — 全景展示台统一选中物体轻量信息浮卡（纯 DOM textContent 零注入 · <=220L）。
// 选中物体后在画布右上方/右下方空余角浮现（绝不遮挡左侧参数 HUD 与底部控制条），支持一键 F 聚焦与 Esc 取消。

function fmtNum(v, digits = 2) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(digits) : '0.00';
}

function createInfoRow(doc, labelText) {
  const row = doc.createElement('div');
  row.style.cssText = 'display:flex;justify-content:space-between;gap:10px;padding:2px 0;border-bottom:1px dashed rgba(51,65,85,0.45);';
  const kEl = doc.createElement('span');
  kEl.style.cssText = 'color:#94a3b8;flex-shrink:0;';
  kEl.textContent = labelText;
  const vEl = doc.createElement('span');
  vEl.style.cssText = 'color:#f1f5f9;font-family:Consolas,monospace;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
  row.appendChild(kEl);
  row.appendChild(vEl);
  return { row, kEl, vEl };
}

/** 创建全景展示台统一选中物体信息浮卡。 */
export function createFtShowcaseSelectionHud({
  doc = typeof document !== 'undefined' ? document : null,
  parent = null,
  bottomPx = 54,
  rightPx = 14,
  topPx = null,
  onFocus = null,
  onClear = null,
} = {}) {
  const hostEl = parent || doc?.body || null;
  if (!doc || typeof doc.createElement !== 'function' || !hostEl) {
    return {
      update() {},
      isVisible: () => false,
      getElement: () => null,
      dispose() {},
    };
  }

  let disposed = false;
  let visible = false;
  const posMode = (doc.body && hostEl !== doc.body) ? 'absolute' : 'fixed';
  const vertRule = Number.isFinite(topPx) ? `top:${Number(topPx)}px;` : `bottom:${Math.max(8, Number(bottomPx) || 54)}px;`;

  const card = doc.createElement('div');
  card.dataset.ftShowcaseSelectionHud = '1';
  card.style.cssText = `position:${posMode};${vertRule}right:${Math.max(8, Number(rightPx) || 14)}px;z-index:1210;width:274px;max-width:calc(100vw - 28px);padding:10px 12px;border-radius:10px;background:rgba(10,16,30,0.9);border:1px solid rgba(56,189,248,0.45);box-shadow:0 10px 28px rgba(0,0,0,0.52);backdrop-filter:blur(8px);color:#e2e8f0;font:11.5px/1.45 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;display:none;pointer-events:auto;user-select:none;`;

  const head = doc.createElement('div');
  head.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:7px;';
  const trackBadge = doc.createElement('span');
  trackBadge.style.cssText = 'padding:1px 6px;border-radius:4px;background:rgba(14,165,233,0.22);border:1px solid rgba(56,189,248,0.5);color:#7dd3fc;font-size:10px;font-weight:700;flex-shrink:0;';
  const titleEl = doc.createElement('span');
  titleEl.dataset.ftSelTitle = '1';
  titleEl.style.cssText = 'font-size:12.5px;font-weight:700;color:#fde047;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;';
  head.appendChild(trackBadge);
  head.appendChild(titleEl);
  card.appendChild(head);

  const rowKind = createInfoRow(doc, '类型');
  const rowPos = createInfoRow(doc, '世界坐标');
  const rowRad = createInfoRow(doc, '包围半径');
  const rowMat = createInfoRow(doc, '材质 / 实例');
  card.appendChild(rowKind.row);
  card.appendChild(rowPos.row);
  card.appendChild(rowRad.row);
  card.appendChild(rowMat.row);

  const extraBox = doc.createElement('div');
  extraBox.dataset.ftSelExtra = '1';
  card.appendChild(extraBox);

  const actions = doc.createElement('div');
  actions.style.cssText = 'display:flex;gap:7px;margin-top:8px;';
  const btnFocus = doc.createElement('button');
  btnFocus.type = 'button';
  btnFocus.dataset.ftSelAction = 'focus';
  btnFocus.style.cssText = 'flex:1;padding:4px 8px;border-radius:6px;border:1px solid rgba(56,189,248,0.55);background:rgba(14,165,233,0.24);color:#e0f2fe;font-size:11px;font-weight:600;cursor:pointer;';
  btnFocus.textContent = '🎯 聚焦 (F)';
  const btnClear = doc.createElement('button');
  btnClear.type = 'button';
  btnClear.dataset.ftSelAction = 'clear';
  btnClear.style.cssText = 'padding:4px 9px;border-radius:6px;border:1px solid rgba(148,163,184,0.35);background:rgba(30,41,59,0.75);color:#cbd5e1;font-size:11px;cursor:pointer;';
  btnClear.textContent = '✕ 取消 (Esc)';

  const onFocusClick = (ev) => { ev?.stopPropagation?.(); onFocus?.(); };
  const onClearClick = (ev) => { ev?.stopPropagation?.(); onClear?.(); };
  btnFocus.addEventListener('click', onFocusClick);
  btnClear.addEventListener('click', onClearClick);
  actions.appendChild(btnFocus);
  actions.appendChild(btnClear);
  card.appendChild(actions);
  hostEl.appendChild(card);

  function clearChildren(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function update(sel) {
    if (disposed) return;
    if (!sel) {
      visible = false;
      card.style.display = 'none';
      return;
    }
    visible = true;
    card.style.display = 'block';
    trackBadge.textContent = String(sel.track || 'Scene');
    titleEl.textContent = String(sel.name || sel.id || '选中物体');
    rowKind.vEl.textContent = String(sel.kind || 'Mesh');
    const p = Array.isArray(sel.position) ? sel.position : [0, 0, 0];
    rowPos.vEl.textContent = `${fmtNum(p[0], 1)}, ${fmtNum(p[1], 1)}, ${fmtNum(p[2], 1)}`;
    rowRad.vEl.textContent = `${fmtNum(sel.radius, 2)} m`;
    const matParts = [];
    if (sel.material) matParts.push(String(sel.material));
    if (sel.instanceId !== null && sel.instanceId !== undefined) matParts.push(`#${sel.instanceId}`);
    if (matParts.length > 0) {
      rowMat.row.style.display = 'flex';
      rowMat.vEl.textContent = matParts.join(' · ');
    } else {
      rowMat.row.style.display = 'none';
    }

    clearChildren(extraBox);
    if (sel.extra && typeof sel.extra === 'object') {
      const entries = Object.entries(sel.extra).slice(0, 5);
      for (const [k, v] of entries) {
        if (v === undefined || v === null || v === '') continue;
        const r = createInfoRow(doc, String(k));
        r.vEl.textContent = String(v);
        extraBox.appendChild(r.row);
      }
    }
  }

  return {
    update,
    isVisible: () => visible,
    getElement: () => card,
    dispose() {
      if (disposed) return;
      disposed = true;
      visible = false;
      btnFocus.removeEventListener('click', onFocusClick);
      btnClear.removeEventListener('click', onClearClick);
      card.remove?.();
    },
  };
}
