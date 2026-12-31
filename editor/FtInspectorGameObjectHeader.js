// FtInspectorGameObjectHeader.js — Unity/UE 单一职责 Inspector 的固定 GameObject 头部卡 + 28px 可折叠 Component 卡 + Add Component 检索浮层（<=235L · 0 Emoji · 0 动态 HTML 拼接）。

import { createFtIcon, resolveEntityIconName } from './ui-core/FtIconRegistry.js';

const GO_HEADER_STYLE_ID = 'ft-inspector-go-header-style-v1';

export const FT_STANDARD_TAGS = Object.freeze([
  'Untagged', 'MainCamera', 'Player', 'Light', 'Environment', 'Audio', 'Volume', 'EditorOnly',
]);

export const FT_STANDARD_LAYERS = Object.freeze(Array.from({ length: 32 }, (_, idx) => {
  const names = { 0: 'Default', 1: 'TransparentFX', 2: 'Ignore Raycast', 4: 'Water', 5: 'UI', 8: 'Environment', 9: 'Lighting', 10: 'Volumetric' };
  return Object.freeze({ index: idx, label: `${idx}: ${names[idx] || `Layer ${idx}`}` });
}));

export const FT_ADDABLE_COMPONENTS = Object.freeze([
  Object.freeze({ type: 'FtLightComponent', label: 'Light (Directional / Point / Spot)', icon: 'point', category: 'Lighting' }),
  Object.freeze({ type: 'FtMeshRenderer', label: 'MeshRenderer', icon: 'mesh', category: 'Rendering' }),
  Object.freeze({ type: 'FtCameraComponent', label: 'Camera', icon: 'camera', category: 'Rendering' }),
  Object.freeze({ type: 'FtAudioSource', label: 'AudioSource (3D)', icon: 'audio', category: 'Audio' }),
  Object.freeze({ type: 'FtGiVolume', label: 'GiVolume (GI Probe)', icon: 'volume', category: 'Lighting' }),
  Object.freeze({ type: 'FtPostProcessVolume', label: 'PostProcessVolume', icon: 'post', category: 'Rendering' }),
  Object.freeze({ type: 'FtBoxCollider', label: 'BoxCollider', icon: 'bounds', category: 'Physics' }),
  Object.freeze({ type: 'FtScriptBehavior', label: 'ScriptBehavior', icon: 'code', category: 'Scripts' }),
]);

export function injectFtInspectorGameObjectStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function' || doc.getElementById?.(GO_HEADER_STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = GO_HEADER_STYLE_ID;
  st.textContent = [
    '.ft-insp-go{padding:8px 9px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.14));display:flex;flex-direction:column;gap:6px;flex-shrink:0;}',
    '.ft-insp-go-r1{display:flex;align-items:center;gap:6px;}.ft-insp-go-ico{color:var(--ft-accent-hi,#72A6B9);display:inline-flex;align-items:center;flex-shrink:0;}',
    '.ft-insp-go-name{flex:1;min-width:0;height:24px;padding:0 7px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font:600 11.6px system-ui,"Microsoft YaHei",sans-serif;outline:none;box-sizing:border-box;}',
    '.ft-insp-go-name:focus{border-color:var(--ft-accent-hi,#72A6B9);}.ft-insp-go-static{display:inline-flex;align-items:center;gap:3px;font-size:10.4px;color:var(--ft-text-2,#9A968D);white-space:nowrap;cursor:pointer;flex-shrink:0;}',
    '.ft-insp-go-r2{display:grid;grid-template-columns:1fr 1fr;gap:6px;}.ft-insp-go-field{display:grid;grid-template-columns:34px minmax(0,1fr);align-items:center;gap:4px;}',
    '.ft-insp-go-field label{font-size:10.4px;color:var(--ft-text-2,#9A968D);white-space:nowrap;}.ft-insp-sr{display:none;}',
    '.ft-insp-go-banner{padding:3px 7px;border-radius:4px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.12));color:var(--ft-text-2,#9A968D);font-size:10.3px;}',
    '.ft-insp-comp{border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));overflow:hidden;}',
    '.ft-insp-comp-h{height:28px;min-height:28px;padding:0 7px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));display:flex;align-items:center;justify-content:space-between;gap:5px;user-select:none;cursor:pointer;}',
    '.ft-insp-comp-hl{display:inline-flex;align-items:center;gap:5px;min-width:0;font-size:11.2px;font-weight:700;color:var(--ft-text-1,#DED9CE);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.ft-insp-comp-hr{display:inline-flex;align-items:center;gap:3px;flex-shrink:0;}.ft-insp-comp-body{padding:7px 8px;display:flex;flex-direction:column;gap:5px;}.ft-insp-comp.collapsed .ft-insp-comp-body{display:none;}',
    '.ft-insp-add-wrap{position:relative;padding:6px 0 4px;display:flex;flex-direction:column;gap:5px;}',
    '.ft-insp-add-btn{width:100%;height:28px;border-radius:5px;border:1px solid var(--ft-border-focus,rgba(90,143,163,.55));background:var(--ft-accent-bg,rgba(90,143,163,.2));color:var(--ft-text-1,#DED9CE);font:600 11.4px system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:5px;}',
    '.ft-insp-add-btn:hover{filter:brightness(1.12);}',
    '.ft-insp-add-pop{border-radius:6px;background:var(--ft-surface-menu,rgba(24,27,31,.98));border:1px solid var(--ft-border,rgba(222,217,206,.18));box-shadow:0 10px 24px rgba(0,0,0,.52);padding:6px;display:flex;flex-direction:column;gap:4px;}',
    '.ft-insp-add-list{display:flex;flex-direction:column;gap:2px;max-height:160px;overflow-y:auto;}',
    '.ft-insp-add-item{width:100%;height:24px;padding:0 7px;border:0;border-radius:4px;background:transparent;color:var(--ft-text-1,#DED9CE);font-size:11px;display:flex;align-items:center;justify-content:space-between;gap:6px;cursor:pointer;text-align:left;}',
    '.ft-insp-add-item:hover{background:var(--ft-accent-bg,rgba(90,143,163,.22));}.ft-insp-add-cat{font-size:9.8px;color:var(--ft-text-2,#9A968D);}',
    '.ft-insp-empty-card{margin:18px 8px;padding:18px 12px;border-radius:7px;background:var(--ft-bg-1,#17191C);border:1px dashed var(--ft-border,rgba(222,217,206,.18));display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center;color:var(--ft-text-2,#9A968D);}',
    '.ft-insp-empty-t{font-size:12px;font-weight:600;color:var(--ft-text-1,#DED9CE);}',
  ].join('\n');
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

const mk = (doc, tag, cls = '', txt = null) => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
};

/** 创建 Unity/UE 固定置顶 GameObject 头部卡（Active 勾选 / 16px SVG / 可编辑名称 / Static / Tag / Layer）。 */
export function createFtGameObjectHeaderCard({
  doc, selection, onToggleActive = null, onRename = null, onToggleStatic = null, onChangeTag = null, onChangeLayer = null,
} = {}) {
  injectFtInspectorGameObjectStyles(doc);
  const card = mk(doc, 'div', 'ft-insp-go');
  if (card.dataset) card.dataset.ftInspectorGoHeader = '1';

  const activeSelf = selection.activeSelf !== undefined ? Boolean(selection.activeSelf)
    : (selection.enabled !== undefined ? Boolean(selection.enabled) : (selection.visible !== undefined ? Boolean(selection.visible) : !selection.muted));
  const rawName = String(selection.label ?? selection.name ?? selection.id ?? 'GameObject');

  const r1 = mk(doc, 'div', 'ft-insp-go-r1');
  const activeChk = Object.assign(mk(doc, 'input'), { type: 'checkbox', checked: activeSelf, title: '启用 / 禁用此 GameObject（同步大纲纯灰度）' });
  if (activeChk.dataset) activeChk.dataset.ftGoActive = '1';
  activeChk.addEventListener?.('change', () => onToggleActive?.(Boolean(activeChk.checked)));

  const icoWrap = mk(doc, 'span', 'ft-insp-go-ico');
  const icoKey = selection.kind === 'light'
    ? (selection.type === 'spot' || selection.lightType === 'spot' ? 'spot' : (selection.type === 'directional' ? 'sun' : 'point'))
    : resolveEntityIconName(selection.kind, { isPrefab: Boolean(selection.isPrefab) });
  const ico = createFtIcon(icoKey, { doc, size: 16 });
  if (ico) icoWrap.appendChild(ico);

  const nameInp = Object.assign(mk(doc, 'input', 'ft-insp-go-name'), { type: 'text', value: rawName, title: 'GameObject 名称' });
  if (nameInp.dataset) nameInp.dataset.ftGoName = '1';
  const nameMirror = mk(doc, 'span', 'ft-insp-sr', rawName);
  nameInp.addEventListener?.('change', () => {
    const next = String(nameInp.value || '').trim() || rawName;
    nameMirror.textContent = next;
    onRename?.(next);
  });

  const staticLbl = mk(doc, 'label', 'ft-insp-go-static');
  const staticChk = Object.assign(mk(doc, 'input'), { type: 'checkbox', checked: Boolean(selection.isStatic) });
  if (staticChk.dataset) staticChk.dataset.ftGoStatic = '1';
  staticChk.addEventListener?.('change', () => onToggleStatic?.(Boolean(staticChk.checked)));
  staticLbl.appendChild(staticChk); staticLbl.appendChild(mk(doc, 'span', '', 'Static'));
  r1.appendChild(activeChk); r1.appendChild(icoWrap); r1.appendChild(nameInp); r1.appendChild(nameMirror); r1.appendChild(staticLbl);
  card.appendChild(r1);

  const r2 = mk(doc, 'div', 'ft-insp-go-r2');
  const curTag = String(selection.tag || (Array.isArray(selection.tags) && selection.tags[0]) || 'Untagged');
  const tagBox = mk(doc, 'div', 'ft-insp-go-field');
  tagBox.appendChild(mk(doc, 'label', '', 'Tag'));
  const tagSel = mk(doc, 'select', 'ft-insp-sel');
  if (tagSel.dataset) tagSel.dataset.ftGoTag = '1';
  for (const t of (FT_STANDARD_TAGS.includes(curTag) ? FT_STANDARD_TAGS : [curTag, ...FT_STANDARD_TAGS])) {
    tagSel.appendChild(Object.assign(mk(doc, 'option', '', t), { value: t, selected: t === curTag }));
  }
  tagSel.addEventListener?.('change', () => onChangeTag?.(tagSel.value));
  tagBox.appendChild(tagSel);

  const curLayer = Number.isInteger(Number(selection.layer)) ? Math.max(0, Math.min(31, Number(selection.layer))) : 0;
  const layerBox = mk(doc, 'div', 'ft-insp-go-field');
  layerBox.appendChild(mk(doc, 'label', '', 'Layer'));
  const layerSel = mk(doc, 'select', 'ft-insp-sel');
  if (layerSel.dataset) layerSel.dataset.ftGoLayer = '1';
  for (const ly of FT_STANDARD_LAYERS) layerSel.appendChild(Object.assign(mk(doc, 'option', '', ly.label), { value: String(ly.index), selected: ly.index === curLayer }));
  layerSel.addEventListener?.('change', () => onChangeLayer?.(Number(layerSel.value)));
  layerBox.appendChild(layerSel);
  r2.appendChild(tagBox); r2.appendChild(layerBox);
  card.appendChild(r2);

  if (activeSelf && selection.activeInHierarchy === false) {
    const banner = mk(doc, 'div', 'ft-insp-go-banner', '父级节点已禁用，当前 GameObject 在场景中连带失效');
    if (banner.dataset) banner.dataset.ftGoInheritedDisabled = '1';
    card.appendChild(banner);
  }
  return { card, activeChk, nameInp, staticChk, tagSel, layerSel };
}

/** 创建 28px 统一可折叠 Component 组件卡（[▾][可选 ✓][13px SVG][组件名][徽章][↺][×]）。 */
export function createFtComponentCard({
  doc, title = 'Component', icon = 'sliders', badge = '', componentType = '', defaultOpen = true,
  enableable = false, enabled = true, onToggleEnabled = null, onReset = null, onRemove = null,
} = {}) {
  injectFtInspectorGameObjectStyles(doc);
  let open = Boolean(defaultOpen);
  const card = mk(doc, 'div', open ? 'ft-insp-comp' : 'ft-insp-comp collapsed');
  if (card.dataset) card.dataset.ftComponentCard = componentType || title;

  const hdr = mk(doc, 'div', 'ft-insp-comp-h');
  const hl = mk(doc, 'span', 'ft-insp-comp-hl');
  const chev = mk(doc, 'span', '', open ? '▾' : '▸');
  hl.appendChild(chev);
  if (enableable) {
    const chk = Object.assign(mk(doc, 'input'), { type: 'checkbox', checked: Boolean(enabled), title: `启用 / 禁用 ${title}` });
    chk.addEventListener?.('click', (ev) => ev?.stopPropagation?.());
    chk.addEventListener?.('change', () => onToggleEnabled?.(Boolean(chk.checked)));
    hl.appendChild(chk);
  }
  const ico = createFtIcon(icon, { doc, size: 13 });
  if (ico) hl.appendChild(ico);
  hl.appendChild(mk(doc, 'span', '', title));

  const hr = mk(doc, 'span', 'ft-insp-comp-hr');
  if (badge) hr.appendChild(mk(doc, 'span', 'ft-insp-chip', badge));
  if (typeof onReset === 'function') {
    const rb = Object.assign(mk(doc, 'button', 'ft-insp-rst is-modified', '↺'), { type: 'button', title: `恢复 ${title} 默认参数` });
    rb.addEventListener?.('click', (ev) => { ev?.stopPropagation?.(); onReset(); });
    hr.appendChild(rb);
  }
  if (typeof onRemove === 'function') {
    const rm = Object.assign(mk(doc, 'button', 'ft-insp-rst', '×'), { type: 'button', title: `移除 ${title} 组件` });
    rm.style.opacity = '0.7';
    rm.addEventListener?.('click', (ev) => { ev?.stopPropagation?.(); onRemove(); });
    hr.appendChild(rm);
  }
  hdr.appendChild(hl); hdr.appendChild(hr);
  const body = mk(doc, 'div', 'ft-insp-comp-body');
  hdr.addEventListener?.('click', () => { open = !open; chev.textContent = open ? '▾' : '▸'; card.classList?.toggle?.('collapsed', !open); });
  card.appendChild(hdr); card.appendChild(body);
  return { card, header: hdr, body, setOpen: (v) => { open = Boolean(v); chev.textContent = open ? '▾' : '▸'; card.classList?.toggle?.('collapsed', !open); } };
}

/** 创建底部通栏 `+ Add Component` 按钮与可搜索组件选择器浮层。 */
export function createFtAddComponentFooter({ doc, availableComponents = FT_ADDABLE_COMPONENTS, onAddComponent = null } = {}) {
  injectFtInspectorGameObjectStyles(doc);
  let popOpen = false, query = '';
  const wrap = mk(doc, 'div', 'ft-insp-add-wrap');
  const btn = mk(doc, 'button', 'ft-insp-add-btn');
  btn.type = 'button';
  if (btn.dataset) btn.dataset.ftAddComponentBtn = '1';
  const plusIco = createFtIcon('plus', { doc, size: 13 });
  if (plusIco) btn.appendChild(plusIco);
  btn.appendChild(mk(doc, 'span', '', 'Add Component'));

  const pop = mk(doc, 'div', 'ft-insp-add-pop');
  if (pop.dataset) pop.dataset.ftAddComponentPopover = '1';
  pop.style.display = 'none';
  const inp = Object.assign(mk(doc, 'input', 'ft-insp-search'), { type: 'search', placeholder: '搜索组件名称 / 分类...' });
  if (inp.dataset) inp.dataset.ftAddComponentSearch = '1';
  const list = mk(doc, 'div', 'ft-insp-add-list');

  function renderList() {
    while (list.firstChild) list.removeChild(list.firstChild);
    const q = query.toLowerCase();
    for (const spec of availableComponents.filter((c) => !q || c.label.toLowerCase().includes(q) || c.type.toLowerCase().includes(q) || c.category.toLowerCase().includes(q))) {
      const it = mk(doc, 'button', 'ft-insp-add-item');
      it.type = 'button';
      if (it.dataset) it.dataset.ftAddCompItem = spec.type;
      const lhs = mk(doc, 'span'); lhs.style.cssText = 'display:inline-flex;align-items:center;gap:5px;';
      const ic = createFtIcon(spec.icon, { doc, size: 13 });
      if (ic) lhs.appendChild(ic);
      lhs.appendChild(mk(doc, 'span', '', spec.label));
      it.appendChild(lhs); it.appendChild(mk(doc, 'span', 'ft-insp-add-cat', spec.category));
      it.addEventListener?.('click', () => { popOpen = false; pop.style.display = 'none'; onAddComponent?.(spec); });
      list.appendChild(it);
    }
  }
  inp.addEventListener?.('input', () => { query = String(inp.value || '').trim(); renderList(); });
  btn.addEventListener?.('click', () => { popOpen = !popOpen; pop.style.display = popOpen ? 'flex' : 'none'; if (popOpen) { query = ''; inp.value = ''; renderList(); } });
  pop.appendChild(inp); pop.appendChild(list);
  wrap.appendChild(btn); wrap.appendChild(pop);
  return { wrap, button: btn, popover: pop, isOpen: () => popOpen };
}
