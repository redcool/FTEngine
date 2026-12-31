// ObjectInspectorPanel.js — FTEditor 2.0 Unity 风格可折叠属性检视与实时编辑面板（含 X/Y/Z 拖拽微调 + FT_PBR 默认折叠，FTEngine v0.6.7.0 · <= 430L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 消费 ObjectInspectionModel 纯核，完整展示并实时双向编辑 Identity/Transform/Mesh/Material+FT_PBR/Animation/Physics Collider/Components。

import {
  extractObjectInspectionSnapshot,
  applyObjectInspectorEdit,
} from './ObjectInspectionModel.js';

export { extractObjectInspectionSnapshot, applyObjectInspectorEdit };

/**
 * 创建 Unity 风格独立右侧 Object Inspector 面板（全部区块支持折叠 + Transform X/Y/Z 标签拖拽微调）。
 */
export function createObjectInspectorPanel({
  documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  physicsWorld = null,
  pbrAdapter = null,
  initialVisible = false,
  topOffsetPx = 50,
  onApplyPropertyEdit = null,
  onPropertyChanged = null,
  onTogglePbrMode = null,
  onClose = null,
} = {}) {
  let visible = Boolean(initialVisible), selectedObject = null, rootEl = null, headerEl = null, bodyEl = null, titleEl = null;
  let mounted = false, disposed = false;
  // 默认展开 Identity / Transform，默认折叠 Material(FT_PBR) / Mesh / Collider 防属性刷屏
  const collapsedSections = new Set(['material', 'mesh', 'collider', 'animation']);
  const collapsedComponents = new Set();

  const INPUT_BASE_STYLE = {
    padding: '2px 5px', borderRadius: '4px', border: '1px solid rgba(148,163,184,0.3)',
    background: 'rgba(15,23,42,0.92)', color: '#f8fafc', fontSize: '10.4px', fontFamily: 'inherit',
  };

  function emitChange(field, value) {
    if (typeof onApplyPropertyEdit === 'function') {
      onApplyPropertyEdit(selectedObject, field, value);
      return;
    }
    applyObjectInspectorEdit(selectedObject, field, value, { physicsWorld });
    if (typeof onPropertyChanged === 'function') onPropertyChanged(selectedObject, field, value);
  }

  function renderCollapsibleSection(secKey, title, color, renderContent, { summaryText = '', rightEl = null } = {}) {
    const isCollapsed = collapsedSections.has(secKey);
    const card = documentObj.createElement('div');
    card.setAttribute('data-ft-inspector-section', secKey);
    card.setAttribute('data-ft-inspector-section-collapsed', isCollapsed ? '1' : '0');
    Object.assign(card.style, { marginTop: '6px', padding: '5px 7px', borderRadius: '6px', background: 'rgba(15, 23, 42, 0.72)', border: '1px solid rgba(148,163,184,0.22)' });
    const head = documentObj.createElement('div');
    head.setAttribute('data-ft-inspector-section-toggle', secKey); head.title = `点击展开/折叠「${title}」`;
    Object.assign(head.style, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '5px', cursor: 'pointer', userSelect: 'none', color, fontWeight: '700', fontSize: '10.6px' });
    const left = documentObj.createElement('span');
    left.textContent = `${isCollapsed ? '▸' : '▾'} ${title}${isCollapsed && summaryText ? ` · ${summaryText}` : ''}`;
    Object.assign(left.style, { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1' });
    head.appendChild(left); if (rightEl) head.appendChild(rightEl);
    head.addEventListener('click', (ev) => {
      if (ev?.target?.tagName === 'BUTTON') return;
      if (collapsedSections.has(secKey)) collapsedSections.delete(secKey); else collapsedSections.add(secKey);
      refresh();
    });
    card.appendChild(head);
    if (!isCollapsed) {
      const contentWrap = documentObj.createElement('div'); contentWrap.style.marginTop = '4px';
      const prevBody = bodyEl; bodyEl = contentWrap; renderContent(); bodyEl = prevBody;
      card.appendChild(contentWrap);
    }
    bodyEl.appendChild(card);
  }

  function addRow(labelText, controlEl) {
    const row = documentObj.createElement('div');
    Object.assign(row.style, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', marginTop: '3px' });
    const lab = documentObj.createElement('span');
    lab.textContent = labelText;
    Object.assign(lab.style, { color: '#94a3b8', fontSize: '10.4px', flexShrink: '0' });
    row.appendChild(lab);
    row.appendChild(controlEl);
    bodyEl.appendChild(row);
  }

  function attachScrubHandler(axisLabelEl, inputEl, field, step) {
    if (!windowObj || typeof axisLabelEl.addEventListener !== 'function') return;
    axisLabelEl.style.cursor = 'ew-resize'; axisLabelEl.style.userSelect = 'none';
    axisLabelEl.title = '按住左右拖拽实时微调数值（Unity Scrubbing）';
    axisLabelEl.addEventListener('pointerdown', (ev) => {
      if (!ev || (ev.button !== undefined && ev.button !== 0)) return;
      const startX = Number(ev.clientX) || 0, startVal = Number(inputEl.value) || 0, sens = Math.max(0.01, Number(step) || 0.1) * 0.25;
      const onMove = (mev) => { const nv = Number((startVal + ((Number(mev?.clientX) || 0) - startX) * sens).toFixed(2)); inputEl.value = nv.toFixed(2); emitChange(field, nv); };
      const onUp = () => { windowObj.removeEventListener?.('pointermove', onMove); windowObj.removeEventListener?.('pointerup', onUp); };
      windowObj.addEventListener?.('pointermove', onMove); windowObj.addEventListener?.('pointerup', onUp);
      ev.preventDefault?.();
    });
  }

  function addVec3Row(labelText, prefix, vals, step) {
    const wrap = documentObj.createElement('div');
    Object.assign(wrap.style, { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '3px', flex: '1', maxWidth: '214px' });
    const axes = ['x', 'y', 'z'], labels = ['X', 'Y', 'Z'], colors = ['#f87171', '#4ade80', '#60a5fa'];
    for (let i = 0; i < 3; i += 1) {
      const cell = documentObj.createElement('div'); Object.assign(cell.style, { display: 'flex', alignItems: 'center', gap: '2px' });
      const ax = documentObj.createElement('span'); ax.textContent = labels[i];
      Object.assign(ax.style, { color: colors[i], fontWeight: '700', fontSize: '9.6px', padding: '0 2px' });
      const inp = documentObj.createElement('input');
      inp.type = 'number'; inp.step = String(step); inp.value = Number(vals[i]).toFixed(2);
      inp.setAttribute('data-ft-inspector-field', `${prefix}.${axes[i]}`);
      Object.assign(inp.style, INPUT_BASE_STYLE, { width: '100%', minWidth: '0', boxSizing: 'border-box', color: '#f8fafc', padding: '2px 3px' });
      const syncAxis = () => { const v = Number(inp.value); if (Number.isFinite(v)) emitChange(`${prefix}.${axes[i]}`, v); };
      inp.addEventListener('input', syncAxis); inp.addEventListener('change', syncAxis);
      attachScrubHandler(ax, inp, `${prefix}.${axes[i]}`, step);
      cell.appendChild(ax); cell.appendChild(inp); wrap.appendChild(cell);
    }
    addRow(labelText, wrap);
  }

  function addSlider(labelText, field, value, min, max, step) {
    const box = documentObj.createElement('div');
    Object.assign(box.style, { display: 'flex', alignItems: 'center', gap: '5px', flex: '1', maxWidth: '198px' });
    const inp = documentObj.createElement('input');
    inp.type = 'range'; inp.min = String(min); inp.max = String(max); inp.step = String(step); inp.value = String(value);
    inp.style.flex = '1'; inp.setAttribute('data-ft-inspector-field', field);
    const valEl = documentObj.createElement('span');
    valEl.textContent = Number(value).toFixed(2);
    Object.assign(valEl.style, { width: '32px', textAlign: 'right', color: '#34d399', fontSize: '10.2px' });
    inp.addEventListener('input', () => { valEl.textContent = Number(inp.value).toFixed(2); emitChange(field, Number(inp.value)); });
    box.appendChild(inp); box.appendChild(valEl);
    addRow(labelText, box);
  }

  function addCheckbox(labelText, field, checked) {
    const cb = documentObj.createElement('input');
    cb.type = 'checkbox'; cb.checked = Boolean(checked);
    cb.setAttribute('data-ft-inspector-field', field);
    cb.addEventListener('change', () => emitChange(field, cb.checked));
    addRow(labelText, cb);
  }

  function addInfoRow(labelText, text, color = '#cbd5e1') {
    const sp = documentObj.createElement('span');
    sp.textContent = text;
    Object.assign(sp.style, { color, fontSize: '10.2px', textAlign: 'right' });
    addRow(labelText, sp);
  }

  function renderMaterialSection(matSnap) {
    const summary = `R:${Number(matSnap.roughness).toFixed(2)} M:${Number(matSnap.metalness).toFixed(2)}`;
    renderCollapsibleSection('material', `Material · ${matSnap.isFtPbr ? 'FT_PBR' : matSnap.type}`, '#34d399', () => {
      if (pbrAdapter || onTogglePbrMode) {
        const abBtn = documentObj.createElement('button');
        abBtn.type = 'button';
        const isStd = pbrAdapter?.diagnosticMode === 'standard';
        abBtn.textContent = isStd ? '切回 FT_PBR 主力' : 'AB 对比 Standard';
        abBtn.title = '一键切换 FT_PBR 与原生 MeshStandardMaterial 对比光照与质感';
        Object.assign(abBtn.style, {
          padding: '3px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10.2px',
          background: isStd ? 'rgba(245,158,11,0.22)' : 'rgba(52,211,153,0.18)',
          border: `1px solid ${isStd ? '#f59e0b' : '#34d399'}`, color: isStd ? '#fbbf24' : '#34d399',
        });
        abBtn.addEventListener('click', () => {
          const nextMode = pbrAdapter?.diagnosticMode === 'standard' ? 'ft_pbr' : 'standard';
          if (typeof onTogglePbrMode === 'function') onTogglePbrMode(nextMode);
          else if (pbrAdapter?.setPbrDiagnosticMode) pbrAdapter.setPbrDiagnosticMode(nextMode);
          refresh();
        });
        addRow('Shader Mode', abBtn);
      }
      const mkColor = (field, hex) => {
        const c = documentObj.createElement('input');
        c.type = 'color'; c.value = hex; c.setAttribute('data-ft-inspector-field', field);
        c.addEventListener('input', () => emitChange(field, c.value));
        return c;
      };
      addRow('Base Color', mkColor('mat.color', matSnap.colorHex));
      addSlider('Roughness', 'mat.roughness', matSnap.roughness, 0, 1, 0.02);
      addSlider('Metalness', 'mat.metalness', matSnap.metalness, 0, 1, 0.02);
      addRow('Emissive', mkColor('mat.emissive', matSnap.emissiveHex));

      const sideSel = documentObj.createElement('select');
      for (const [v, lbl] of [[0, 'FrontSide (0)'], [1, 'BackSide (1)'], [2, 'DoubleSide (2)']]) {
        const opt = documentObj.createElement('option');
        opt.value = String(v); opt.textContent = lbl;
        if (matSnap.side === v) opt.selected = true;
        sideSel.appendChild(opt);
      }
      Object.assign(sideSel.style, INPUT_BASE_STYLE);
      sideSel.addEventListener('change', () => emitChange('mat.side', Number(sideSel.value)));
      addRow('Face Side', sideSel);
      addCheckbox('Transparent', 'mat.transparent', matSnap.transparent);
      addSlider('Opacity', 'mat.opacity', matSnap.opacity, 0.05, 1, 0.05);

      if (matSnap.pbrUniforms) {
        const u = matSnap.pbrUniforms;
        addSlider('FT Rain Wet', 'pbr.rainWetness', u.rainWetness, 0, 1, 0.05);
        addSlider('FT Snow', 'pbr.snowAmount', u.snowAmount, 0, 1, 0.05);
        addSlider('FT Detail N', 'pbr.detailNormalStrength', u.detailNormalStrength, 0, 1, 0.05);
        addSlider('FT 4S SSS', 'pbr.sssStrength', u.sssStrength, 0, 1, 0.05);
        addSlider('FT Dither', 'pbr.ditherOpacity', u.ditherOpacity, 0.1, 1, 0.05);
      }
    }, { summaryText: summary });
  }

  function renderComponentCards(components) {
    if (!Array.isArray(components) || components.length === 0) return;
    renderCollapsibleSection('components', `GameObject Components (${components.length})`, '#fbbf24', () => {
      for (let i = 0; i < components.length; i += 1) {
        const comp = components[i];
        const cKey = `${comp.index}:${comp.componentType}`;
        const isCollapsed = collapsedComponents.has(cKey);
        const card = documentObj.createElement('div');
        card.setAttribute('data-ft-inspector-component', comp.componentType);
        Object.assign(card.style, { marginTop: '4px', padding: '4px 6px', borderRadius: '5px', background: 'rgba(15, 23, 42, 0.85)', border: '1px solid rgba(251, 191, 36, 0.25)' });
        const head = documentObj.createElement('div');
        Object.assign(head.style, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', cursor: 'pointer' });
        const titleBtn = documentObj.createElement('span');
        titleBtn.textContent = `${isCollapsed ? '▸' : '▾'} ${comp.name}`;
        Object.assign(titleBtn.style, { color: '#fde68a', fontWeight: '700', fontSize: '10.3px', flex: '1' });
        titleBtn.addEventListener('click', () => { if (collapsedComponents.has(cKey)) collapsedComponents.delete(cKey); else collapsedComponents.add(cKey); refresh(); });
        const enCb = documentObj.createElement('input');
        enCb.type = 'checkbox'; enCb.checked = comp.enabled; enCb.setAttribute('data-ft-inspector-field', `comp.${comp.index}.enabled`);
        enCb.addEventListener('change', () => emitChange(`comp.${comp.index}.enabled`, enCb.checked));
        head.appendChild(titleBtn); head.appendChild(enCb); card.appendChild(head);
        if (!isCollapsed) {
          const prevBody = bodyEl; bodyEl = card;
          for (let f = 0; f < comp.fields.length; f += 1) {
            const fld = comp.fields[f], fPath = `comp.${comp.index}.${fld.key}`;
            if (fld.kind === 'boolean') addCheckbox(fld.label, fPath, fld.value);
            else if (fld.kind === 'vec3') addVec3Row(fld.label, fPath, fld.value, 0.05);
            else if (fld.kind === 'color') {
              const c = documentObj.createElement('input'); c.type = 'color'; c.value = fld.value; c.setAttribute('data-ft-inspector-field', fPath);
              c.addEventListener('input', () => emitChange(fPath, c.value)); addRow(fld.label, c);
            } else {
              const inp = documentObj.createElement('input'); inp.type = fld.kind === 'number' ? 'number' : 'text';
              if (fld.kind === 'number') inp.step = '0.05';
              inp.value = fld.kind === 'number' ? Number(fld.value).toFixed(3).replace(/\.?0+$/, '') : String(fld.value);
              inp.setAttribute('data-ft-inspector-field', fPath);
              Object.assign(inp.style, INPUT_BASE_STYLE, { width: fld.kind === 'number' ? '92px' : '156px' });
              const applyVal = () => { const v = fld.kind === 'number' ? Number(inp.value) : inp.value; if (fld.kind !== 'number' || Number.isFinite(v)) emitChange(fPath, v); };
              inp.addEventListener('input', applyVal); inp.addEventListener('change', applyVal); addRow(fld.label, inp);
            }
          }
          bodyEl = prevBody;
        }
        bodyEl.appendChild(card);
      }
    });
  }

  function refresh() {
    const snap = extractObjectInspectionSnapshot(selectedObject, physicsWorld);
    if (!bodyEl || !documentObj) return snap;
    bodyEl.textContent = '';

    if (!snap) {
      if (titleEl) titleEl.textContent = 'Inspector · 未选中对象';
      const hint = documentObj.createElement('div');
      hint.textContent = '在左侧 Outliner 点击节点，或暂停后直接在 3D 视口点击任意物体即可检视与实时编辑属性。';
      Object.assign(hint.style, { color: '#94a3b8', padding: '10px 4px', lineHeight: '1.55', fontSize: '11px' });
      bodyEl.appendChild(hint);
      return null;
    }

    if (titleEl) titleEl.textContent = `Inspector · ${snap.identity.name}`;
    renderCollapsibleSection('identity', `Identity (${snap.identity.type})`, '#38bdf8', () => {
      const nameInp = documentObj.createElement('input');
      nameInp.type = 'text'; nameInp.value = snap.identity.name;
      nameInp.setAttribute('data-ft-inspector-field', 'name');
      Object.assign(nameInp.style, INPUT_BASE_STYLE, { flex: '1', maxWidth: '198px' });
      nameInp.addEventListener('input', () => emitChange('name', nameInp.value));
      addRow('Name', nameInp);
      addInfoRow('UUID', snap.identity.uuid.slice(0, 18), '#64748b');
      addCheckbox('Visible', 'visible', snap.identity.visible);
      const layerInp = documentObj.createElement('input');
      layerInp.type = 'number'; layerInp.value = String(snap.identity.layerMask);
      Object.assign(layerInp.style, INPUT_BASE_STYLE, { width: '76px' });
      layerInp.addEventListener('input', () => { const v = Number(layerInp.value); if (Number.isFinite(v)) emitChange('layerMask', v); });
      addRow('Layer Mask', layerInp);
    }, { summaryText: snap.identity.visible ? 'Visible' : 'Hidden' });

    const resetBtn = documentObj.createElement('button');
    resetBtn.type = 'button'; resetBtn.textContent = '↺'; resetBtn.title = '重置 Rotation=0 与 Scale=1';
    Object.assign(resetBtn.style, { border: '1px solid rgba(148,163,184,0.3)', background: 'rgba(30,41,59,0.85)', color: '#cbd5e1', borderRadius: '3px', cursor: 'pointer', fontSize: '9.5px', padding: '0 4px' });
    resetBtn.addEventListener('click', (ev) => {
      ev?.stopPropagation?.();
      for (const a of ['x', 'y', 'z']) { emitChange(`rotDeg.${a}`, 0); emitChange(`scale.${a}`, 1); }
      refresh();
    });
    renderCollapsibleSection('transform', 'Transform (拖 X/Y/Z 微调)', '#f59e0b', () => {
      addVec3Row('Position', 'pos', snap.transform.position, 0.1);
      addVec3Row('Rotation°', 'rotDeg', snap.transform.rotationDeg, 1);
      addVec3Row('Scale', 'scale', snap.transform.scale, 0.05);
    }, { rightEl: resetBtn });

    if (snap.mesh) {
      renderCollapsibleSection('mesh', 'Mesh & Shadows', '#60a5fa', () => {
        addInfoRow('Geometry', `${snap.mesh.geometryType} · V:${snap.mesh.vertices} · T:${snap.mesh.triangles}`);
        addCheckbox('Cast Shadow', 'castShadow', snap.mesh.castShadow);
        addCheckbox('Receive Shadow', 'receiveShadow', snap.mesh.receiveShadow);
      }, { summaryText: `T:${snap.mesh.triangles}` });
    }
    if (snap.material) renderMaterialSection(snap.material);
    if (snap.animation) {
      renderCollapsibleSection('animation', 'Animation & Skeleton', '#f472b6', () => {
        addInfoRow('Anim State', `${snap.animation.mode} · ${snap.animation.boneCount} bones · ${snap.animation.activeClip}`, '#f9a8d4');
      }, { summaryText: snap.animation.activeClip });
    }
    if (snap.collider) {
      renderCollapsibleSection('collider', `Physics Collider (${snap.collider.kind})`, '#22d3ee', () => {
        addInfoRow('Bounds', `${snap.collider.id} [${snap.collider.shapeType}] ${snap.collider.sizeText}`, '#67e8f9');
        addCheckbox('Collider Active', 'collider.enabled', snap.collider.enabled);
      }, { summaryText: snap.collider.shapeType });
    }
    if (snap.components && snap.components.length > 0) renderComponentCards(snap.components);
    return snap;
  }

  function setSectionCollapsed(secKey, flag) {
    if (flag) collapsedSections.add(String(secKey));
    else collapsedSections.delete(String(secKey));
    refresh();
    return Boolean(flag);
  }

  function setSelectedObject(obj) { selectedObject = obj || null; return refresh(); }
  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    if (rootEl) rootEl.style.display = visible ? 'flex' : 'none';
    if (visible) refresh();
    return visible;
  }

  function mount(container = null) {
    if (mounted || disposed || !documentObj) return false;
    const host = container || documentObj.body;
    if (!host) return false;

    rootEl = documentObj.createElement('aside');
    rootEl.setAttribute('data-ft-editor-inspector', '1');
    Object.assign(rootEl.style, {
      position: 'fixed', top: `${topOffsetPx}px`, right: '10px', zIndex: '9990',
      width: '318px', maxHeight: `calc(100vh - ${topOffsetPx + 14}px)`,
      display: visible ? 'flex' : 'none', flexDirection: 'column', borderRadius: '8px',
      background: 'rgba(11, 17, 29, 0.94)', border: '1px solid var(--ft-border-focus, rgba(90, 143, 163, 0.55))',
      color: '#e2e8f0', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
      boxShadow: '0 10px 28px rgba(0, 0, 0, 0.54)', overflow: 'hidden',
    });

    const header = documentObj.createElement('div');
    headerEl = header;
    header.title = '按住标题栏拖拽移动 · 双击折叠/展开（点击置顶）';
    Object.assign(header.style, {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px',
      padding: '6px 9px', background: 'rgba(15, 23, 42, 0.96)',
      borderBottom: '1px solid rgba(148,163,184,0.22)', fontSize: '11.2px', fontWeight: '700', color: 'var(--ft-accent-hi, #72A6B9)',
    });
    titleEl = documentObj.createElement('span');
    titleEl.textContent = 'Inspector · 未选中对象';
    Object.assign(titleEl.style, { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });

    const closeBtn = documentObj.createElement('button');
    closeBtn.type = 'button'; closeBtn.textContent = '✕'; closeBtn.title = '隐藏属性检视面板';
    Object.assign(closeBtn.style, { border: '1px solid rgba(148,163,184,0.28)', background: 'rgba(30,41,59,0.85)', color: '#cbd5e1', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', padding: '1px 5px' });
    closeBtn.addEventListener('click', () => { setVisible(false); if (onClose) onClose(); });
    header.appendChild(titleEl); header.appendChild(closeBtn); rootEl.appendChild(header);
    bodyEl = documentObj.createElement('div');
    Object.assign(bodyEl.style, { flex: '1', minHeight: '0', overflowY: 'auto', padding: '6px 10px 14px' });
    rootEl.appendChild(bodyEl); host.appendChild(rootEl); mounted = true; refresh(); return true;
  }

  function unmount() {
    if (!mounted) return;
    if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
    rootEl = null; headerEl = null; bodyEl = null; titleEl = null; mounted = false;
  }
  function dispose() { if (disposed) return; unmount(); selectedObject = null; disposed = true; }

  return {
    get mounted() { return mounted; }, get visible() { return visible; },
    get rootEl() { return rootEl; }, get headerEl() { return headerEl; }, get bodyEl() { return bodyEl; },
    get selectedObject() { return selectedObject; },
    isSectionCollapsed: (secKey) => collapsedSections.has(String(secKey)),
    setSectionCollapsed, setVisible, setSelectedObject, refresh, mount, unmount, dispose,
  };
}
