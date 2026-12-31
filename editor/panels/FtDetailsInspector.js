// FtDetailsInspector.js — FTEditor 3.0 统一细节属性检视器（搜索/Modified Only/Reset/多选批量原子编辑/LookDev 色球 · <=340L · 0 Emoji · --release 0 B）。

import { FT_FIELD_TYPES, FT_TRANSACTION_OPS, serializeWorld, deserializeWorld } from '../../foundation/scene-graph/index.js';
import { injectFtUiTokens } from '../ui-core/FtUiTokens.js';
import { createFtIcon } from '../ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from '../ui-core/FtSafeDom.js';
import { quatToEulerDeg, eulerDegToQuat } from '../FtSchemaInspectorPanel.js';
import { FT_MIXED_VALUE_LABEL, computeMultiSelectFieldState, extractMaterialLookDevParams, createMaterialLookDevCard } from './FtMaterialLookDevPreview.js';

export { FT_MIXED_VALUE_LABEL };
const STYLE_ID = 'ft-details-inspector-v3-style';
const DEFAULT_TF = Object.freeze({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const CSS = `.ft-det-root{display:flex;flex-direction:column;height:100%;background:var(--ft-surface,rgba(23,25,28,.95));color:var(--ft-text-1,#DED9CE);font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;border-left:1px solid var(--ft-border,rgba(222,217,206,.13));}.ft-det-hdr{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 10px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border,rgba(222,217,206,.13));font-weight:700;color:var(--ft-accent-hi,#72A6B9);}.ft-det-hdr-l,.ft-det-sec-l{display:inline-flex;align-items:center;gap:6px;min-width:0;}.ft-det-tools{display:flex;align-items:center;gap:5px;padding:6px 8px;background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));}.ft-det-search{flex:1;min-width:0;padding:4px 8px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.13));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-size:11.2px;outline:none;}.ft-det-search:focus{border-color:var(--ft-accent,#5A8FA3);}.ft-det-bar{display:flex;flex-wrap:wrap;gap:4px;padding:5px 8px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));}.ft-det-body{flex:1;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:7px;}.ft-det-sec{background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));border-radius:7px;padding:7px 8px;}.ft-det-sec-t{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;font-size:11.4px;font-weight:700;color:var(--ft-text-1,#DED9CE);}.ft-det-sec-r{display:inline-flex;align-items:center;gap:4px;flex-shrink:0;}.ft-det-row{display:grid;grid-template-columns:82px minmax(0,1fr);align-items:center;gap:5px;padding:3px 4px;border-radius:4px;margin-bottom:3px;}.ft-det-row.ft-gom-overridden,.ft-det-row.ft-det-modified{border-left:3px solid var(--ft-gold,#C49B5C);background:var(--ft-gold-bg,rgba(196,155,92,.14));padding-left:6px;}.ft-det-row.ft-det-mixed{border-left:3px dashed var(--ft-accent,#5A8FA3);background:var(--ft-accent-bg,rgba(90,143,163,.12));padding-left:6px;}.ft-det-row label{font-size:11px;color:var(--ft-text-2,#9A968D);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}.ft-det-ctrl{display:flex;align-items:center;gap:3px;min-width:0;}.ft-det-inp,.ft-det-sel{width:100%;min-width:0;padding:3px 5px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font:11px ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;}.ft-det-vec{display:grid;gap:3px;width:100%;}.ft-det-btn{display:inline-flex;align-items:center;gap:4px;padding:3px 6px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font-size:10.6px;font-weight:600;cursor:pointer;white-space:nowrap;flex-shrink:0;}.ft-det-btn:hover:not(:disabled){border-color:var(--ft-border-focus,rgba(90,143,163,.62));background:var(--ft-bg-4,#2D3238);}.ft-det-btn:disabled{opacity:.42;cursor:not-allowed;}.ft-det-btn.active{border-color:var(--ft-gold,#C49B5C);background:var(--ft-gold-bg,rgba(196,155,92,.2));color:var(--ft-gold,#C49B5C);}.ft-det-btn.play{border-color:rgba(90,148,120,.55);background:var(--ft-play-bg,rgba(90,148,120,.2));color:var(--ft-play-hi,#70AE90);}.ft-det-btn.warn{border-color:rgba(198,139,78,.55);background:rgba(198,139,78,.18);color:var(--ft-warn,#C68B4E);}.ft-det-btn.danger{border-color:rgba(182,91,82,.5);background:rgba(182,91,82,.18);color:var(--ft-danger,#B65B52);}.ft-det-ico-btn{width:22px;height:22px;padding:0;justify-content:center;}.ft-det-chip{padding:1px 6px;border-radius:999px;font:600 10px ui-monospace,Consolas,monospace;background:var(--ft-accent-bg,rgba(90,143,163,.18));border:1px solid var(--ft-border-focus,rgba(90,143,163,.5));color:var(--ft-accent-hi,#72A6B9);}.ft-det-mixed-tag{font:600 10px ui-monospace,Consolas,monospace;color:var(--ft-gold,#C49B5C);white-space:nowrap;flex-shrink:0;}.ft-det-meta{font-size:10.6px;color:var(--ft-text-2,#9A968D);display:flex;flex-wrap:wrap;gap:6px;}`;

function injectDetailsStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID; st.textContent = CSS;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

const isSeq = (x) => Array.isArray(x) || (ArrayBuffer.isView(x) && !(x instanceof DataView));

/** 深度比较当前字段值是否偏离默认值（支持数值容差、普通/类型化向量数组与基础类型）。 */
export function isFieldModifiedFromDefault(value, defaultValue) {
  if (value === defaultValue) return false;
  if (typeof value === 'number' && typeof defaultValue === 'number') return Math.abs(value - defaultValue) > 1e-4;
  if (isSeq(value) && isSeq(defaultValue)) {
    if (value.length !== defaultValue.length) return true;
    for (let i = 0; i < value.length; i += 1) if (isFieldModifiedFromDefault(value[i], defaultValue[i])) return true;
    return false;
  }
  return value == null && defaultValue == null ? false : JSON.stringify(value) !== JSON.stringify(defaultValue);
}

const isEditableInput = (t) => { const tag = String(t?.tagName || '').toUpperCase(); return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(t?.isContentEditable); };
const checkVisibleWhen = (ui, props) => { const c = ui?.visibleWhen; return !c?.field ? true : (c.op === 'neq' ? props?.[c.field] !== c.value : props?.[c.field] === c.value); };
function toHexColor(val) {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val)) return val.toLowerCase();
  if (isSeq(val) && val.length >= 3) {
    const c = (n) => Math.max(0, Math.min(255, Math.round((Number(n) || 0) * 255))).toString(16).padStart(2, '0');
    return `#${c(val[0])}${c(val[1])}${c(val[2])}`;
  }
  return '#ffffff';
}

/** 创建 FTEditor 3.0 统一细节检视器（支持单选/多选混合态原子批量编辑、LookDev 色球预览、搜索、Modified Only 与 Reset 齿轮）。 */
export function createFtDetailsInspector({
  container = null, world, registry, prefabLibrary = null, bus,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  saveBridge = null, savePath = 'content/data/scenes/active-scene.json',
  onPlayStateChange = null, onExportJson = null, onImportJson = null,
} = {}) {
  if (!world || !registry || !bus) throw new Error('createFtDetailsInspector: 需要 world、registry 与 bus');
  let selectedIds = [], searchQuery = '', modifiedOnly = false, playSnapshotDoc = null, playSavedUndoDepth = 0, isPlaying = false, disposed = false, lastLookDev = { found: false };
  let root = null, bodyEl = null, searchInp = null, btnModOnly = null, btnPlay = null, btnUndo = null, btnRedo = null, historyBadge = null;

  const el = (tag, attrs, ...ch) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...ch);
  const ico = (name, size = 13) => createFtIcon(name, { doc, size });
  const getFieldDefault = (spec) => (spec?.ui && spec.ui.modifiedDefault !== undefined ? spec.ui.modifiedDefault : spec?.default);
  const resolveTargets = () => selectedIds.map((id) => world.findById(id)).filter((g) => g && !g.isDestroyed);
  const getCommonComponentTypes = (targets) => {
    if (!targets.length) return [];
    const firstTypes = targets[0].components.filter((c) => c && !c.isDestroyed).map((c) => c.componentType);
    return targets.length === 1 ? firstTypes : firstTypes.filter((t) => targets.every((g) => Boolean(g.getComponent?.(t))));
  };
  const matchesSearch = (compLabel, spec) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    const tags = Array.isArray(spec?.ui?.searchTags) ? spec.ui.searchTags.join(' ') : '';
    return `${compLabel || ''} ${spec?.name || ''} ${spec?.label || ''} ${spec?.ui?.group || ''} ${tags}`.toLowerCase().includes(q);
  };
  const isCompFieldModified = (go, comp, spec) => Boolean(go.prefabLink?.overrides && Object.prototype.hasOwnProperty.call(go.prefabLink.overrides, `${comp.componentType}.${spec.name}`)) || isFieldModifiedFromDefault(comp.props?.[spec.name], getFieldDefault(spec));

  function commitProperty(componentType, field, value) {
    const targets = resolveTargets();
    if (!targets.length) return { ok: false, code: 'NO_SELECTION' };
    const cloneVal = (v) => (isSeq(v) ? [...v] : v);
    if (targets.length === 1) {
      return bus.execute({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: targets[0].id, componentType, field, value: cloneVal(value) }, { source: 'human' });
    }
    return bus.execute({
      op: FT_TRANSACTION_OPS.BATCH, label: `Batch Set ${componentType}.${field} (${targets.length})`,
      commands: targets.map((g) => ({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: g.id, componentType, field, value: cloneVal(value) })),
    }, { source: 'human' });
  }

  function getVisibleFieldsSnapshot() {
    const targets = resolveTargets();
    if (!targets.length) return [];
    const out = [];
    for (const [field, defVal] of [['position', DEFAULT_TF.position], ['rotation', DEFAULT_TF.rotation], ['scale', DEFAULT_TF.scale]]) {
      const vals = targets.map((g) => [...(field === 'position' ? g.transform.localPosition : (field === 'rotation' ? g.transform.localRotation : g.transform.localScale))]);
      const agg = computeMultiSelectFieldState(vals, isFieldModifiedFromDefault);
      const mod = vals.some((v) => isFieldModifiedFromDefault(v, defVal));
      if (matchesSearch('Transform', { name: field, label: field }) && (!modifiedOnly || mod)) {
        out.push({ componentType: 'Transform', field, modified: mod, mixed: agg.mixed, displayValue: agg.mixed ? FT_MIXED_VALUE_LABEL : agg.value, value: agg.value });
      }
    }
    for (const compType of getCommonComponentTypes(targets)) {
      const schema = registry.getSchema(compType);
      const specs = (schema?.fields ? Object.values(schema.fields) : []).sort((a, b) => (Number(a?.ui?.order) || 0) - (Number(b?.ui?.order) || 0));
      for (const spec of specs) {
        if (!targets.every((g) => checkVisibleWhen(spec.ui, g.getComponent(compType)?.props))) continue;
        const vals = targets.map((g) => g.getComponent(compType)?.props?.[spec.name]);
        const agg = computeMultiSelectFieldState(vals, isFieldModifiedFromDefault);
        const mod = targets.some((g) => isCompFieldModified(g, g.getComponent(compType), spec));
        if (matchesSearch(schema?.label || compType, spec) && (!modifiedOnly || mod)) {
          out.push({ componentType: compType, field: spec.name, modified: mod, mixed: agg.mixed, displayValue: agg.mixed ? FT_MIXED_VALUE_LABEL : agg.value, value: agg.value });
        }
      }
    }
    return out;
  }

  function resetField(componentType, fieldName) {
    const targets = resolveTargets();
    if (!targets.length) return { ok: false, code: 'NO_SELECTION' };
    if (componentType === 'Transform') {
      const d = DEFAULT_TF[fieldName];
      return d ? commitProperty('Transform', fieldName, [...d]) : { ok: false, code: 'UNKNOWN_FIELD' };
    }
    if (targets.length === 1 && prefabLibrary && targets[0].prefabLink?.overrides && Object.prototype.hasOwnProperty.call(targets[0].prefabLink.overrides, `${componentType}.${fieldName}`)) {
      return bus.execute({ op: FT_TRANSACTION_OPS.REVERT_OVERRIDE, id: targets[0].id, componentType, field: fieldName }, { source: 'human' });
    }
    const spec = registry.getSchema(componentType)?.fields?.[fieldName];
    return spec ? commitProperty(componentType, fieldName, getFieldDefault(spec)) : { ok: false, code: 'UNKNOWN_FIELD' };
  }

  function resetComponent(componentType) {
    const targets = resolveTargets();
    if (!targets.length) return { ok: false, code: 'NO_SELECTION' };
    const cmds = [];
    if (componentType === 'Transform') {
      for (const g of targets) for (const [field, value] of [['position', [0, 0, 0]], ['rotation', [0, 0, 0, 1]], ['scale', [1, 1, 1]]]) {
        cmds.push({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: g.id, componentType: 'Transform', field, value: [...value] });
      }
      return bus.execute({ op: FT_TRANSACTION_OPS.BATCH, label: 'Reset Transform', commands: cmds }, { source: 'human' });
    }
    const schema = registry.getSchema(componentType);
    if (!schema?.fields) return { ok: false, code: 'UNKNOWN_COMPONENT' };
    for (const g of targets) for (const s of Object.values(schema.fields).filter((x) => !x.readonly)) {
      const defVal = getFieldDefault(s);
      cmds.push({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: g.id, componentType, field: s.name, value: isSeq(defVal) ? [...defVal] : defVal });
    }
    return bus.execute({ op: FT_TRANSACTION_OPS.BATCH, label: `Reset ${componentType}`, commands: cmds }, { source: 'human' });
  }

  function setPlayMode(nextPlay) {
    const flag = Boolean(nextPlay);
    if (flag === isPlaying) return isPlaying;
    if (flag) { playSnapshotDoc = serializeWorld(world, { registry, prefabLibrary }); playSavedUndoDepth = bus.getHistoryStats?.().undoDepth ?? 0; world.setEditMode(false); isPlaying = true; }
    else {
      isPlaying = false; world.setEditMode(true);
      if (playSnapshotDoc) { deserializeWorld(playSnapshotDoc, { world, registry, prefabLibrary, clearExisting: true }); playSnapshotDoc = null; }
      bus.truncateHistoryTo?.(playSavedUndoDepth);
      selectedIds = selectedIds.filter((id) => Boolean(world.findById(id)));
      if (!selectedIds.length && world.rootObjects[0]) selectedIds = [world.rootObjects[0].id];
    }
    onPlayStateChange?.(isPlaying); refresh(); return isPlaying;
  }

  async function exportSceneJson() {
    const snapshot = serializeWorld(world, { registry, prefabLibrary }), json = JSON.stringify(snapshot, null, 2);
    if (saveBridge?.saveJson) await saveBridge.saveJson(savePath, snapshot);
    else if (typeof onExportJson === 'function') onExportJson(json, snapshot);
    else if (doc && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' })), a = el('a', { href: url, download: `${world.worldName || 'scene'}.json` });
      doc.body?.appendChild?.(a); a?.click?.(); a?.remove?.(); URL.revokeObjectURL(url);
    }
    return json;
  }

  function importSceneJson(jsonOrDoc) {
    try {
      const parsed = typeof jsonOrDoc === 'string' ? JSON.parse(jsonOrDoc) : jsonOrDoc;
      deserializeWorld(parsed, { world, registry, prefabLibrary, clearExisting: true });
      bus.clearHistory(); selectedIds = world.rootObjects[0] ? [world.rootObjects[0].id] : []; onImportJson?.(parsed); refresh();
      return { ok: true, objectCount: world.objectCount };
    } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  }

  function buildControl(compType, spec, curVal, mixed) {
    const ctrl = el('div', { className: 'ft-det-ctrl' });
    const commit = (v) => commitProperty(compType, spec.name, v);
    const prec = Number.isInteger(spec?.ui?.precision) ? spec.ui.precision : 3;
    if (spec.type === FT_FIELD_TYPES.NUMBER) {
      const num = Number.isFinite(Number(curVal)) ? Number(curVal) : Number(spec.default || 0), step = String(spec.ui?.dragSpeed || spec.step || 0.05);
      if (spec.min !== null && spec.max !== null && (spec.max - spec.min) <= 1000000) {
        ctrl.append(
          el('input', { type: 'range', min: String(spec.min), max: String(spec.max), step, value: String(num), disabled: spec.readonly, style: 'flex:1 1 34px;min-width:34px;margin:0;', onChange: (e) => commit(Number(e.target.value)) }),
          el('input', { className: 'ft-det-inp', type: 'number', step, value: mixed ? '' : String(Number(num.toFixed(prec))), placeholder: mixed ? '—' : '', disabled: spec.readonly, style: 'flex:0 0 54px;width:54px;', onChange: (e) => commit(Number(e.target.value)) }),
        );
      } else ctrl.appendChild(el('input', { className: 'ft-det-inp', type: 'number', step, value: mixed ? '' : String(num), placeholder: mixed ? '—' : '', disabled: spec.readonly, onChange: (e) => commit(Number(e.target.value)) }));
    } else if (spec.type === FT_FIELD_TYPES.BOOLEAN) {
      ctrl.append(el('input', { type: 'checkbox', checked: !mixed && Boolean(curVal), disabled: spec.readonly, onChange: (e) => commit(Boolean(e.target.checked)) }), el('span', { className: mixed ? 'ft-det-mixed-tag' : 'ft-det-meta' }, mixed ? FT_MIXED_VALUE_LABEL : (curVal ? 'true' : 'false')));
    } else if (spec.type === FT_FIELD_TYPES.ENUM) {
      const opts = mixed ? [el('option', { value: '', selected: true }, FT_MIXED_VALUE_LABEL)] : [];
      for (const o of (spec.options || [])) opts.push(el('option', { value: o, selected: !mixed && o === String(curVal ?? '') }, o));
      ctrl.appendChild(el('select', { className: 'ft-det-sel', disabled: spec.readonly, onChange: (e) => { if (e.target.value) commit(e.target.value); } }, ...opts));
    } else if (spec.type === FT_FIELD_TYPES.VEC2 || spec.type === FT_FIELD_TYPES.VEC3) {
      const dim = spec.type === FT_FIELD_TYPES.VEC2 ? 2 : 3, arr = isSeq(curVal) ? curVal : (spec.default || new Array(dim).fill(0)), inputs = [];
      const grid = el('div', { className: 'ft-det-vec', style: `grid-template-columns:repeat(${dim},minmax(0,1fr));` });
      for (let i = 0; i < dim; i += 1) { const inp = el('input', { className: 'ft-det-inp', type: 'number', step: String(spec.step || 0.1), value: mixed ? '' : String(Number((Number(arr[i]) || 0).toFixed(2))), placeholder: mixed ? '—' : '', disabled: spec.readonly, onChange: () => commit(inputs.map((x, k) => (x.value === '' ? Number(arr[k]) || 0 : Number(x.value) || 0))) }); inputs.push(inp); grid.appendChild(inp); }
      ctrl.appendChild(grid);
    } else if (spec.type === FT_FIELD_TYPES.COLOR) {
      const hex = toHexColor(curVal);
      ctrl.append(el('input', { type: 'color', value: hex, disabled: spec.readonly, style: 'width:36px;height:22px;border:0;background:transparent;cursor:pointer;', onChange: (e) => commit(e.target.value) }), el('span', { className: mixed ? 'ft-det-mixed-tag' : 'ft-det-meta' }, mixed ? FT_MIXED_VALUE_LABEL : hex));
    } else if (spec.type === FT_FIELD_TYPES.OBJECT_REF) {
      const opts = [el('option', { value: '' }, mixed ? FT_MIXED_VALUE_LABEL : '(None)'), ...world.listAllGameObjects().filter((c) => !c.isDestroyed).map((c) => el('option', { value: c.id, selected: !mixed && c.id === curVal }, `${c.name} (${c.id})`))];
      ctrl.appendChild(el('select', { className: 'ft-det-sel', disabled: spec.readonly, onChange: (e) => commit(e.target.value || null) }, ...opts));
    } else if (spec.type === FT_FIELD_TYPES.TAGS) {
      ctrl.appendChild(el('input', { className: 'ft-det-inp', type: 'text', value: mixed ? '' : (Array.isArray(curVal) ? curVal.join(', ') : ''), placeholder: mixed ? FT_MIXED_VALUE_LABEL : '', disabled: spec.readonly, onChange: (e) => commit(e.target.value.split(',').map((s) => s.trim()).filter(Boolean)) }));
    } else ctrl.appendChild(el('input', { className: 'ft-det-inp', type: 'text', value: mixed ? '' : (curVal == null ? '' : String(curVal)), placeholder: mixed ? FT_MIXED_VALUE_LABEL : '', disabled: spec.readonly, onChange: (e) => commit(spec.type === FT_FIELD_TYPES.ASSET_REF && !e.target.value.trim() ? null : e.target.value) }));
    if (mixed && spec.type !== FT_FIELD_TYPES.BOOLEAN && spec.type !== FT_FIELD_TYPES.COLOR && spec.type !== FT_FIELD_TYPES.ENUM) ctrl.appendChild(el('span', { className: 'ft-det-mixed-tag', dataset: { detMixedBadge: '1' } }, FT_MIXED_VALUE_LABEL));
    return ctrl;
  }

  function refresh() {
    if (disposed || !bodyEl || !doc) return;
    const st = bus.getHistoryStats();
    if (historyBadge) historyBadge.textContent = `Undo ${st.undoDepth} · Redo ${st.redoDepth}`;
    if (btnUndo) btnUndo.disabled = !bus.canUndo();
    if (btnRedo) btnRedo.disabled = !bus.canRedo();
    if (btnPlay) { clearDomChildren(btnPlay); btnPlay.append(ico(isPlaying ? 'stop' : 'play', 12), doc.createTextNode(isPlaying ? '停止 Play' : 'Play')); btnPlay.className = `ft-det-btn${isPlaying ? ' warn' : ' play'}`; }
    if (btnModOnly) btnModOnly.className = `ft-det-btn${modifiedOnly ? ' active' : ''}`;
    clearDomChildren(bodyEl);
    const targets = resolveTargets();
    lastLookDev = extractMaterialLookDevParams(targets, isFieldModifiedFromDefault);
    if (!targets.length) { bodyEl.appendChild(el('div', { className: 'ft-det-sec' }, el('div', { className: 'ft-det-meta' }, '请在左侧大纲选择任意 FtGameObject（支持 Ctrl/Shift 多选批量编辑）。'))); return; }

    const multi = targets.length > 1, primary = targets[0];
    bodyEl.appendChild(el('div', { className: 'ft-det-sec', dataset: { detSelectionCount: String(targets.length) } },
      el('div', { className: 'ft-det-sec-t' }, el('span', null, multi ? `已多选 ${targets.length} 个对象` : primary.name), el('span', { className: 'ft-det-chip' }, multi ? '多选批量检视' : (primary.prefabLink?.prefabId ? `Prefab: ${primary.prefabLink.prefabId}` : 'FtGameObject'))),
      el('div', { className: 'ft-det-meta' }, ...(multi ? [el('span', null, targets.map((g) => g.name).slice(0, 4).join(' · ') + (targets.length > 4 ? ` +${targets.length - 4}` : ''))] : [el('span', null, `ID: ${primary.id}`), el('span', null, `Entity #${primary.entityId}`), el('span', null, primary.editorLocked ? 'Locked' : `Folder: ${primary.editorFolderPath || 'Root'}`)])),
    ));

    if (lastLookDev.found) { const ldCard = createMaterialLookDevCard({ doc, params: lastLookDev }); if (ldCard?.element) bodyEl.appendChild(ldCard.element); }

    const tfRows = [['Position', 'position', (g) => g.transform.localPosition, DEFAULT_TF.position, '0.25', null], ['Rotation (°)', 'rotation', (g) => quatToEulerDeg(g.transform.localRotation), [0, 0, 0], '5', (d) => eulerDegToQuat(d[0], d[1], d[2])], ['Scale', 'scale', (g) => g.transform.localScale, DEFAULT_TF.scale, '0.25', null]]
      .map(([label, field, getter, def, step, toPayload]) => {
        const vals = targets.map((g) => [...getter(g)]), agg = computeMultiSelectFieldState(vals, isFieldModifiedFromDefault);
        return { label, field, vals: agg.value, mixed: agg.mixed, mod: vals.some((v) => isFieldModifiedFromDefault(v, def)), step, toPayload };
      }).filter((r) => matchesSearch('Transform', { name: r.field, label: r.field }) && (!modifiedOnly || r.mod));
    if (tfRows.length) {
      const tfSec = el('div', { className: 'ft-det-sec' }, el('div', { className: 'ft-det-sec-t' }, el('span', { className: 'ft-det-sec-l' }, ico('move', 13), 'Transform (SoA)'), el('span', { className: 'ft-det-sec-r' }, el('button', { type: 'button', className: 'ft-det-btn ft-det-ico-btn', title: 'Reset Transform', dataset: { detResetComp: 'Transform' }, onClick: () => resetComponent('Transform') }, ico('refresh', 12)))));
      for (const r of tfRows) {
        const inputs = [], grid = el('div', { className: 'ft-det-vec', style: 'grid-template-columns:repeat(3,minmax(0,1fr));' });
        for (let i = 0; i < 3; i += 1) { const inp = el('input', { className: 'ft-det-inp', type: 'number', step: r.step, value: r.mixed ? '' : String(Number((Number(r.vals[i]) || 0).toFixed(2))), placeholder: r.mixed ? '—' : '', onChange: () => { const raw = inputs.map((x, k) => (x.value === '' ? Number(r.vals[k]) || 0 : Number(x.value) || 0)); commitProperty('Transform', r.field, r.toPayload ? r.toPayload(raw) : raw); } }); inputs.push(inp); grid.appendChild(inp); }
        const ctrl = el('div', { className: 'ft-det-ctrl' }, grid);
        if (r.mixed) ctrl.appendChild(el('span', { className: 'ft-det-mixed-tag', dataset: { detMixedBadge: '1' } }, FT_MIXED_VALUE_LABEL));
        if (r.mod) ctrl.appendChild(el('button', { type: 'button', className: 'ft-det-btn ft-det-ico-btn warn', title: `Reset ${r.label}`, dataset: { detResetField: `Transform.${r.field}` }, onClick: () => resetField('Transform', r.field) }, ico('undo', 12)));
        tfSec.appendChild(el('div', { className: `ft-det-row${r.mixed ? ' ft-det-mixed' : (r.mod ? ' ft-det-modified' : '')}`, dataset: { transformField: r.field, detMixed: r.mixed ? '1' : '0' } }, el('label', null, r.label), ctrl));
      }
      bodyEl.appendChild(tfSec);
    }

    for (const compType of getCommonComponentTypes(targets)) {
      const schema = registry.getSchema(compType);
      const specs = (schema?.fields ? Object.values(schema.fields) : []).filter((s) => targets.every((g) => checkVisibleWhen(s.ui, g.getComponent(compType)?.props)) && matchesSearch(schema?.label || compType, s) && (!modifiedOnly || targets.some((g) => isCompFieldModified(g, g.getComponent(compType), s)))).sort((a, b) => (Number(a?.ui?.order) || 0) - (Number(b?.ui?.order) || 0));
      if (!specs.length && (searchQuery || modifiedOnly)) continue;
      const secBtns = [el('button', { type: 'button', className: 'ft-det-btn ft-det-ico-btn', title: 'Reset Component to Default', dataset: { detResetComp: compType }, onClick: () => resetComponent(compType) }, ico('refresh', 12))];
      if (!multi) secBtns.push(el('button', { type: 'button', className: 'ft-det-btn ft-det-ico-btn danger', title: 'Remove Component', onClick: () => bus.execute({ op: FT_TRANSACTION_OPS.REMOVE_COMPONENT, id: primary.id, type: compType }, { source: 'human' }) }, ico('trash', 12)));
      const sec = el('div', { className: 'ft-det-sec' }, el('div', { className: 'ft-det-sec-t' }, el('span', { className: 'ft-det-sec-l' }, ico('sliders', 13), schema?.label || compType), el('span', { className: 'ft-det-sec-r' }, ...secBtns)));
      for (const spec of specs) {
        const ovKey = `${compType}.${spec.name}`, vals = targets.map((g) => g.getComponent(compType)?.props?.[spec.name]);
        const agg = computeMultiSelectFieldState(vals, isFieldModifiedFromDefault);
        const isOv = !multi && Boolean(primary.prefabLink?.overrides && Object.prototype.hasOwnProperty.call(primary.prefabLink.overrides, ovKey));
        const mod = isOv || targets.some((g) => isFieldModifiedFromDefault(g.getComponent(compType)?.props?.[spec.name], getFieldDefault(spec)));
        const ctrl = buildControl(compType, spec, agg.value, agg.mixed);
        if (mod && !spec.readonly) ctrl.appendChild(el('button', { type: 'button', className: 'ft-det-btn ft-det-ico-btn warn', title: isOv ? 'Revert Prefab Override' : 'Reset to Default', dataset: { detResetField: ovKey }, onClick: () => resetField(compType, spec.name) }, ico('undo', 12)));
        sec.appendChild(el('div', { className: `ft-det-row${agg.mixed ? ' ft-det-mixed' : (isOv ? ' ft-gom-overridden' : (mod ? ' ft-det-modified' : ''))}`, dataset: { fieldKey: ovKey, detMixed: agg.mixed ? '1' : '0' } }, el('label', { title: spec.ui?.tooltip || spec.desc || '' }, spec.ui?.unit ? `${spec.label || spec.name} (${spec.ui.unit})` : (spec.label || spec.name)), ctrl));
      }
      bodyEl.appendChild(sec);
    }

    if (!multi) {
      bodyEl.appendChild(el('div', { className: 'ft-det-sec' }, el('select', { className: 'ft-det-sel', onChange: (e) => { if (e.target.value) bus.execute({ op: FT_TRANSACTION_OPS.ADD_COMPONENT, id: primary.id, type: e.target.value }, { source: 'human' }); } },
        el('option', { value: '' }, '+ 添加已注册组件 / 脚本...'),
        ...registry.listSchemas().map((sc) => el('option', { value: sc.type }, `[${sc.category}] ${sc.label} (${sc.type})`)),
      )));
    }
  }

  const onKeyDown = (ev) => {
    if (disposed || isEditableInput(ev?.target) || !(ev?.ctrlKey || ev?.metaKey)) return;
    const key = String(ev.key || '').toLowerCase();
    if (key === 'z' && !ev.shiftKey) { ev.preventDefault?.(); bus.undo(); }
    else if (key === 'y' || (key === 'z' && ev.shiftKey)) { ev.preventDefault?.(); bus.redo(); }
  };

  if (container && doc) {
    injectDetailsStyles(doc);
    historyBadge = el('span', { className: 'ft-det-chip' }, 'Undo 0 · Redo 0');
    searchInp = el('input', { className: 'ft-det-search', type: 'search', placeholder: '搜索属性 / 组件 / 标签...', dataset: { detSearch: '1' }, onInput: (e) => { searchQuery = String(e.target.value || ''); refresh(); } });
    btnModOnly = el('button', { type: 'button', className: 'ft-det-btn', title: '仅显示偏离默认值的已修改字段', dataset: { detModifiedOnly: '1' }, onClick: () => { modifiedOnly = !modifiedOnly; refresh(); } }, ico('filter', 12), 'Modified');
    btnPlay = el('button', { type: 'button', className: 'ft-det-btn play', onClick: () => setPlayMode(!isPlaying) }, ico('play', 12), 'Play');
    btnUndo = el('button', { type: 'button', className: 'ft-det-btn', onClick: () => bus.undo() }, ico('undo', 12), '撤销');
    btnRedo = el('button', { type: 'button', className: 'ft-det-btn', onClick: () => bus.redo() }, ico('redo', 12), '重做');
    const fileInp = el('input', { type: 'file', accept: '.json,application/json', style: 'display:none;', onChange: (e) => { const f = e.target.files?.[0]; if (f) f.text().then((t) => importSceneJson(t)).catch((err) => console.debug?.('[FtDetailsInspector]', err)); e.target.value = ''; } });
    bodyEl = el('div', { className: 'ft-det-body' });
    root = el('div', { className: 'ft-det-root', dataset: { ftDetailsInspector: '1' } },
      el('div', { className: 'ft-det-hdr' }, el('span', { className: 'ft-det-hdr-l' }, ico('sliders', 14), 'Details Inspector'), historyBadge),
      el('div', { className: 'ft-det-tools' }, searchInp, btnModOnly),
      el('div', { className: 'ft-det-bar' }, btnPlay, btnUndo, btnRedo, el('button', { type: 'button', className: 'ft-det-btn', onClick: () => { exportSceneJson(); } }, ico('save', 12), '保存'), el('button', { type: 'button', className: 'ft-det-btn', onClick: () => fileInp.click?.() }, ico('folder', 12), '载入'), fileInp),
      bodyEl,
    );
    container.appendChild(root);
  }

  windowObject?.addEventListener?.('keydown', onKeyDown);
  const unsubTx = bus.onTransaction(() => refresh());
  refresh();

  function setSelection(idOrGoOrList) {
    const raw = Array.isArray(idOrGoOrList) ? idOrGoOrList : (idOrGoOrList ? [idOrGoOrList] : []);
    selectedIds = [...new Set(raw.map((x) => (typeof x === 'string' ? x : x?.id)).filter(Boolean))];
    refresh();
  }
  return {
    setSelection, setSelectedIds: setSelection, getSelectedId: () => selectedIds[0] || null, getSelectedIds: () => [...selectedIds],
    setFieldValue: (componentType, field, value) => commitProperty(componentType, field, value), getLookDevSnapshot: () => ({ ...lastLookDev }),
    setSearchQuery(q) { searchQuery = String(q || ''); if (searchInp) searchInp.value = searchQuery; refresh(); }, getSearchQuery: () => searchQuery,
    setModifiedOnly(flag) { modifiedOnly = Boolean(flag); refresh(); }, isModifiedOnly: () => modifiedOnly,
    resetField, resetComponent, getVisibleFieldsSnapshot, setPlayMode, isPlaying: () => isPlaying, exportSceneJson, importSceneJson, refresh,
    dispose() {
      if (disposed) return;
      disposed = true; unsubTx?.(); windowObject?.removeEventListener?.('keydown', onKeyDown);
      if (root) { if (typeof root.remove === 'function') root.remove(); else root.parentNode?.removeChild?.(root); }
      root = null; bodyEl = null; searchInp = null; btnModOnly = null; btnPlay = null; btnUndo = null; btnRedo = null;
    },
  };
}
