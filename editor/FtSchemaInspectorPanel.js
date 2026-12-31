// FtSchemaInspectorPanel.js — L4 零硬编码 UProperty Schema 自动属性检视器（Euler Rotation + 58px 数值框 + Prefab 蓝条 + Edit/Play + JSON 保存载入 + Ctrl+Z/Y，<=420L）。
// 严格零 innerHTML：全部内容经 createElement + textContent + replaceChildren 安全构造，所有写入统一经 FtSceneTransactionBus，--release 0 B 物理剥离。

import { FT_FIELD_TYPES, FT_TRANSACTION_OPS, serializeWorld, deserializeWorld } from '../foundation/scene-graph/index.js';
import { injectFtEditorTheme } from './FtEditorTheme.js';

const STYLE_ID = 'ft-gom-inspector-style-v1';
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function injectSchemaInspectorStyles() {
  if (typeof document === 'undefined') return;
  injectFtEditorTheme(document);
  if (document.getElementById(STYLE_ID)) return;
  const st = document.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-sinsp-root{display:flex;flex-direction:column;height:100%;background:rgba(10,16,28,.94);color:#e2e8f0;font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;border-left:1px solid rgba(56,189,248,.28);}
.ft-sinsp-hdr{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:8px 10px;background:rgba(15,23,42,.96);border-bottom:1px solid rgba(56,189,248,.22);font-weight:700;color:#72A6B9;}
.ft-sinsp-bar{display:flex;flex-wrap:wrap;gap:4px;padding:6px 8px;border-bottom:1px solid rgba(148,163,184,.16);}
.ft-sinsp-body{flex:1;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:8px;}
.ft-sinsp-sec{background:rgba(15,23,42,.74);border:1px solid rgba(148,163,184,.2);border-radius:7px;padding:7px 8px;}
.ft-sinsp-sec-t{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;font-size:11.5px;font-weight:700;color:#93c5fd;}
.ft-sinsp-row{display:grid;grid-template-columns:76px minmax(0,1fr);align-items:center;gap:5px;padding:3px 4px;border-radius:4px;margin-bottom:3px;}
.ft-sinsp-row.ft-gom-overridden{border-left:3px solid #72A6B9;background:rgba(56,189,248,.10);padding-left:6px;}
.ft-sinsp-row label{font-size:11px;color:#cbd5e1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.ft-sinsp-ctrl{display:flex;align-items:center;gap:3px;min-width:0;overflow:hidden;}
.ft-sinsp-inp,.ft-sinsp-sel{width:100%;min-width:0;padding:3px 4px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.18));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font:11px ui-monospace,Consolas,monospace;box-sizing:border-box;}
.ft-sinsp-vec{display:grid;gap:3px;width:100%;}
.ft-sinsp-btn{padding:2px 5px;border-radius:4px;border:1px solid rgba(56,189,248,.45);background:rgba(14,165,233,.16);color:#e0f2fe;font-size:10.5px;cursor:pointer;white-space:nowrap;flex-shrink:0;}
.ft-sinsp-btn:hover{background:rgba(14,165,233,.32);}
.ft-sinsp-btn.play{border-color:rgba(74,222,128,.5);background:rgba(34,197,94,.2);color:#bbf7d0;}
.ft-sinsp-btn.warn{border-color:rgba(251,191,36,.5);background:rgba(245,158,11,.18);color:#fde68a;}
.ft-sinsp-btn.danger{border-color:rgba(248,113,113,.45);background:rgba(239,68,68,.16);color:#fecaca;}
.ft-sinsp-chip{padding:1px 6px;border-radius:999px;font-size:10px;background:rgba(56,189,248,.15);border:1px solid rgba(56,189,248,.35);color:#7dd3fc;}
.ft-sinsp-meta{font-size:11px;color:#94a3b8;display:flex;flex-wrap:wrap;gap:6px;}`;
  document.head.appendChild(st);
}

function mkEl(tag, className = '', text = null) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== null && text !== undefined) el.textContent = String(text);
  return el;
}

function isInputFocused(target) {
  const tag = String(target?.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target?.isContentEditable);
}

function toHexColor(val) {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val)) return val.toLowerCase();
  if (Array.isArray(val) && val.length >= 3) {
    const c = (n) => Math.max(0, Math.min(255, Math.round((Number(n) || 0) * 255))).toString(16).padStart(2, '0');
    return `#${c(val[0])}${c(val[1])}${c(val[2])}`;
  }
  return '#ffffff';
}

/** 将四元数 [x,y,z,w] 转换为标准 XYZ 顺序 Euler 角度 [rxDeg, ryDeg, rzDeg]。 */
export function quatToEulerDeg(q) {
  const x = Number(q?.[0]) || 0, y = Number(q?.[1]) || 0, z = Number(q?.[2]) || 0, w = Number(q?.[3] ?? 1);
  const m11 = 1 - 2 * (y * y + z * z), m12 = 2 * (x * y - z * w), m13 = 2 * (x * z + y * w);
  const m22 = 1 - 2 * (x * x + z * z), m23 = 2 * (y * z - x * w);
  const m32 = 2 * (y * z + x * w), m33 = 1 - 2 * (x * x + y * y);
  const ry = Math.asin(Math.max(-1, Math.min(1, m13)));
  const rx = Math.abs(m13) < 0.9999999 ? Math.atan2(-m23, m33) : Math.atan2(m32, m22);
  const rz = Math.abs(m13) < 0.9999999 ? Math.atan2(-m12, m11) : 0;
  return [rx * RAD_TO_DEG, ry * RAD_TO_DEG, rz * RAD_TO_DEG];
}

/** 将标准 XYZ 顺序 Euler 角度 (deg) 转换为单位四元数 [x,y,z,w]。 */
export function eulerDegToQuat(rxDeg, ryDeg, rzDeg) {
  const hx = (Number(rxDeg) || 0) * DEG_TO_RAD * 0.5;
  const hy = (Number(ryDeg) || 0) * DEG_TO_RAD * 0.5;
  const hz = (Number(rzDeg) || 0) * DEG_TO_RAD * 0.5;
  const cx = Math.cos(hx), sx = Math.sin(hx), cy = Math.cos(hy), sy = Math.sin(hy), cz = Math.cos(hz), sz = Math.sin(hz);
  const qx = sx * cy * cz + cx * sy * sz, qy = cx * sy * cz - sx * cy * sz;
  const qz = cx * cy * sz + sx * sy * cz, qw = cx * cy * cz - sx * sy * sz;
  const len = Math.hypot(qx, qy, qz, qw) || 1;
  return [qx / len, qy / len, qz / len, qw / len];
}

/** 创建 100% 由 FtComponentRegistry Schema 自动驱动的属性检视器面板。 */
export function createFtSchemaInspectorPanel({
  container = null,
  world,
  registry,
  prefabLibrary = null,
  bus,
  windowObject = typeof window !== 'undefined' ? window : null,
  saveBridge = null,
  savePath = 'content/data/scenes/active-scene.json',
  onPlayStateChange = null,
  onExportJson = null,
  onImportJson = null,
} = {}) {
  if (!world || !registry || !bus) throw new Error('createFtSchemaInspectorPanel: 需要 world、registry 与 bus');
  let selectedId = null, playSnapshotDoc = null, playSavedUndoDepth = 0, isPlaying = false, disposed = false;
  let root = null, bodyEl = null, btnPlay = null, btnUndo = null, btnRedo = null, historyBadge = null;

  function setPlayMode(nextPlay) {
    const flag = Boolean(nextPlay);
    if (flag === isPlaying) return isPlaying;
    if (flag) {
      playSnapshotDoc = serializeWorld(world, { registry, prefabLibrary });
      playSavedUndoDepth = bus.getHistoryStats?.().undoDepth ?? 0;
      world.setEditMode(false);
      isPlaying = true;
    } else {
      isPlaying = false;
      world.setEditMode(true);
      if (playSnapshotDoc) {
        deserializeWorld(playSnapshotDoc, { world, registry, prefabLibrary, clearExisting: true });
        playSnapshotDoc = null;
      }
      bus.truncateHistoryTo?.(playSavedUndoDepth);
      if (selectedId && !world.findById(selectedId)) selectedId = world.rootObjects[0]?.id || null;
    }
    onPlayStateChange?.(isPlaying);
    refresh();
    return isPlaying;
  }

  async function exportSceneJson() {
    const doc = serializeWorld(world, { registry, prefabLibrary });
    const json = JSON.stringify(doc, null, 2);
    if (saveBridge && typeof saveBridge.saveJson === 'function') {
      await saveBridge.saveJson(savePath, doc);
    } else if (typeof onExportJson === 'function') {
      onExportJson(json, doc);
    } else if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const a = Object.assign(mkEl('a'), { href: url, download: `${world.worldName || 'scene'}.json` });
      document.body?.appendChild?.(a);
      a.click?.();
      a.remove?.();
      URL.revokeObjectURL(url);
    }
    return json;
  }

  function importSceneJson(jsonOrDoc) {
    try {
      const doc = typeof jsonOrDoc === 'string' ? JSON.parse(jsonOrDoc) : jsonOrDoc;
      deserializeWorld(doc, { world, registry, prefabLibrary, clearExisting: true });
      bus.clearHistory();
      selectedId = world.rootObjects[0]?.id || null;
      onImportJson?.(doc);
      refresh();
      return { ok: true, objectCount: world.objectCount };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  function updateToolbarState() {
    const st = bus.getHistoryStats();
    if (historyBadge) historyBadge.textContent = `Undo ${st.undoDepth} · Redo ${st.redoDepth}`;
    if (btnUndo) btnUndo.disabled = !bus.canUndo();
    if (btnRedo) btnRedo.disabled = !bus.canRedo();
    if (btnPlay) {
      btnPlay.textContent = isPlaying ? '⏹ 停止 Play' : '▶ Play';
      btnPlay.className = `ft-sinsp-btn${isPlaying ? ' warn' : ' play'}`;
    }
  }

  function buildFieldControl(go, compType, spec, curVal) {
    const ctrl = mkEl('div', 'ft-sinsp-ctrl');
    const commit = (val) => bus.execute({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: go.id, componentType: compType, field: spec.name, value: val }, { source: 'human' });

    if (spec.type === FT_FIELD_TYPES.NUMBER) {
      const num = Number.isFinite(Number(curVal)) ? Number(curVal) : Number(spec.default || 0);
      if (spec.min !== null && spec.max !== null && (spec.max - spec.min) <= 1000000) {
        const rng = Object.assign(mkEl('input'), { type: 'range', min: String(spec.min), max: String(spec.max), step: String(spec.step || 0.05), value: String(num), disabled: spec.readonly });
        rng.style.cssText = 'flex:1 1 36px;min-width:36px;margin:0;';
        const numBox = Object.assign(mkEl('input', 'ft-sinsp-inp'), { type: 'number', step: String(spec.step || 0.05), value: String(Number(num.toFixed(3))), disabled: spec.readonly });
        numBox.style.cssText = 'flex:0 0 58px;width:58px;';
        rng.addEventListener('change', () => commit(Number(rng.value)));
        numBox.addEventListener('change', () => commit(Number(numBox.value)));
        ctrl.append(rng, numBox);
      } else {
        const numBox = Object.assign(mkEl('input', 'ft-sinsp-inp'), { type: 'number', step: String(spec.step || 0.1), value: String(num), disabled: spec.readonly });
        numBox.addEventListener('change', () => commit(Number(numBox.value)));
        ctrl.appendChild(numBox);
      }
    } else if (spec.type === FT_FIELD_TYPES.BOOLEAN) {
      const cb = Object.assign(mkEl('input'), { type: 'checkbox', checked: Boolean(curVal), disabled: spec.readonly });
      cb.addEventListener('change', () => commit(Boolean(cb.checked)));
      ctrl.append(cb, mkEl('span', 'ft-sinsp-meta', curVal ? 'true' : 'false'));
    } else if (spec.type === FT_FIELD_TYPES.ENUM) {
      const sel = Object.assign(mkEl('select', 'ft-sinsp-sel'), { disabled: spec.readonly });
      for (const optVal of (spec.options || [])) sel.appendChild(Object.assign(mkEl('option', '', optVal), { value: optVal, selected: optVal === String(curVal ?? '') }));
      sel.addEventListener('change', () => commit(sel.value));
      ctrl.appendChild(sel);
    } else if (spec.type === FT_FIELD_TYPES.VEC2 || spec.type === FT_FIELD_TYPES.VEC3) {
      const dim = spec.type === FT_FIELD_TYPES.VEC2 ? 2 : 3;
      const arr = Array.isArray(curVal) ? curVal : (spec.default || new Array(dim).fill(0));
      const grid = mkEl('div', 'ft-sinsp-vec');
      grid.style.gridTemplateColumns = `repeat(${dim}, minmax(0, 1fr))`;
      const inputs = [];
      for (let i = 0; i < dim; i += 1) {
        const inp = Object.assign(mkEl('input', 'ft-sinsp-inp'), { type: 'number', step: String(spec.step || 0.1), value: String(Number((Number(arr[i]) || 0).toFixed(2))), disabled: spec.readonly });
        inputs.push(inp);
        grid.appendChild(inp);
      }
      for (const inp of inputs) inp.addEventListener('change', () => commit(inputs.map((el) => Number(el.value) || 0)));
      ctrl.appendChild(grid);
    } else if (spec.type === FT_FIELD_TYPES.COLOR) {
      const hex = toHexColor(curVal);
      const col = Object.assign(mkEl('input'), { type: 'color', value: hex, disabled: spec.readonly });
      col.style.cssText = 'width:40px;height:22px;border:none;background:transparent;cursor:pointer;';
      col.addEventListener('change', () => commit(col.value));
      ctrl.append(col, mkEl('span', 'ft-sinsp-meta', hex));
    } else if (spec.type === FT_FIELD_TYPES.OBJECT_REF) {
      const sel = Object.assign(mkEl('select', 'ft-sinsp-sel'), { disabled: spec.readonly });
      sel.appendChild(Object.assign(mkEl('option', '', '(None)'), { value: '' }));
      for (const candidate of world.listAllGameObjects()) {
        if (!candidate.isDestroyed) sel.appendChild(Object.assign(mkEl('option', '', `${candidate.name} (${candidate.id})`), { value: candidate.id, selected: candidate.id === curVal }));
      }
      sel.addEventListener('change', () => commit(sel.value || null));
      ctrl.appendChild(sel);
    } else if (spec.type === FT_FIELD_TYPES.TAGS) {
      const inp = Object.assign(mkEl('input', 'ft-sinsp-inp'), { type: 'text', value: Array.isArray(curVal) ? curVal.join(', ') : '', disabled: spec.readonly });
      inp.addEventListener('change', () => commit(inp.value.split(',').map((s) => s.trim()).filter(Boolean)));
      ctrl.appendChild(inp);
    } else {
      const inp = Object.assign(mkEl('input', 'ft-sinsp-inp'), { type: 'text', value: curVal === null || curVal === undefined ? '' : String(curVal), disabled: spec.readonly });
      inp.addEventListener('change', () => commit(spec.type === FT_FIELD_TYPES.ASSET_REF && !inp.value.trim() ? null : inp.value));
      ctrl.appendChild(inp);
    }
    return ctrl;
  }

  function appendTransformSection(go) {
    const sec = mkEl('div', 'ft-sinsp-sec');
    const hdr = mkEl('div', 'ft-sinsp-sec-t');
    hdr.append(mkEl('span', '', '📐 Transform (SoA)'), mkEl('span', 'ft-sinsp-chip', 'Required'));
    sec.appendChild(hdr);
    const addVec3 = (label, field, vals, step, toPayload) => {
      const row = mkEl('div', 'ft-sinsp-row');
      row.dataset.transformField = field;
      row.appendChild(mkEl('label', '', label));
      const grid = mkEl('div', 'ft-sinsp-vec');
      grid.style.gridTemplateColumns = 'repeat(3, minmax(0, 1fr))';
      const inputs = [0, 1, 2].map((i) => {
        const inp = Object.assign(mkEl('input', 'ft-sinsp-inp'), { type: 'number', step, value: String(Number(vals[i].toFixed(2))) });
        grid.appendChild(inp);
        return inp;
      });
      for (const inp of inputs) {
        inp.addEventListener('change', () => {
          const raw = inputs.map((el) => Number(el.value) || 0);
          bus.execute({ op: FT_TRANSACTION_OPS.SET_PROPERTY, id: go.id, componentType: 'Transform', field, value: toPayload ? toPayload(raw) : raw }, { source: 'human' });
        });
      }
      row.appendChild(grid);
      sec.appendChild(row);
    };
    addVec3('Position', 'position', go.transform.localPosition, '0.25', null);
    addVec3('Rotation (°)', 'rotation', quatToEulerDeg(go.transform.localRotation), '5', (d) => eulerDegToQuat(d[0], d[1], d[2]));
    addVec3('Scale', 'scale', go.transform.localScale, '0.25', null);
    bodyEl.appendChild(sec);
  }

  function refresh() {
    if (disposed || !bodyEl) return;
    updateToolbarState();
    bodyEl.replaceChildren();
    const go = selectedId ? world.findById(selectedId) : null;
    if (!go || go.isDestroyed) {
      const empty = mkEl('div', 'ft-sinsp-sec');
      empty.appendChild(mkEl('div', 'ft-sinsp-meta', '请在左侧大纲树选择任意 FtGameObject，检视并自动生成其全部 UProperty Schema 组件面板。'));
      bodyEl.appendChild(empty);
      return;
    }

    const headSec = mkEl('div', 'ft-sinsp-sec');
    const headTitle = mkEl('div', 'ft-sinsp-sec-t');
    headTitle.append(mkEl('span', '', go.name), mkEl('span', 'ft-sinsp-chip', go.prefabLink?.prefabId ? `Prefab: ${go.prefabLink.prefabId}` : 'FtGameObject'));
    headSec.appendChild(headTitle);
    const meta = mkEl('div', 'ft-sinsp-meta');
    meta.append(mkEl('span', '', `ID: ${go.id}`), mkEl('span', '', `Entity #${go.entityId}`), mkEl('span', '', `Folder: ${go.editorFolderPath || 'Scene Root'}`));
    headSec.appendChild(meta);
    const tagRow = mkEl('div', 'ft-sinsp-row');
    tagRow.appendChild(mkEl('label', '', 'GameplayTags'));
    const tagInp = Object.assign(mkEl('input', 'ft-sinsp-inp'), { type: 'text', value: go.tags.join(', '), placeholder: 'Unit.Defense.Turret' });
    tagInp.addEventListener('change', () => bus.execute({ op: FT_TRANSACTION_OPS.SET_TAGS, id: go.id, tags: tagInp.value.split(',').map((s) => s.trim()).filter(Boolean) }, { source: 'human' }));
    tagRow.appendChild(tagInp);
    headSec.appendChild(tagRow);
    bodyEl.appendChild(headSec);

    appendTransformSection(go);

    for (const comp of go.components) {
      if (!comp || comp.isDestroyed) continue;
      const schema = registry.getSchema(comp.componentType);
      const sec = mkEl('div', 'ft-sinsp-sec');
      const secHdr = mkEl('div', 'ft-sinsp-sec-t');
      const btnRem = mkEl('button', 'ft-sinsp-btn danger', '✕ 移除');
      btnRem.addEventListener('click', () => bus.execute({ op: FT_TRANSACTION_OPS.REMOVE_COMPONENT, id: go.id, type: comp.componentType }, { source: 'human' }));
      secHdr.append(mkEl('span', '', `🧩 ${schema?.label || comp.componentType}`), btnRem);
      sec.appendChild(secHdr);
      for (const spec of (schema?.fields ? Object.values(schema.fields) : [])) {
        const ovKey = `${comp.componentType}.${spec.name}`;
        const isOverridden = Boolean(go.prefabLink?.overrides && Object.prototype.hasOwnProperty.call(go.prefabLink.overrides, ovKey));
        const row = mkEl('div', `ft-sinsp-row${isOverridden ? ' ft-gom-overridden' : ''}`);
        row.dataset.fieldKey = ovKey;
        const lbl = mkEl('label', '', spec.label || spec.name);
        if (spec.desc) lbl.title = spec.desc;
        row.appendChild(lbl);
        const ctrl = buildFieldControl(go, comp.componentType, spec, comp.props?.[spec.name]);
        if (isOverridden && prefabLibrary) {
          const btnRev = mkEl('button', 'ft-sinsp-btn warn', '↩');
          btnRev.title = 'Revert 到 Prefab CDO 默认值';
          btnRev.addEventListener('click', () => bus.execute({ op: FT_TRANSACTION_OPS.REVERT_OVERRIDE, id: go.id, componentType: comp.componentType, field: spec.name }, { source: 'human' }));
          const btnApp = mkEl('button', 'ft-sinsp-btn', '⬆');
          btnApp.title = 'Apply 覆写回 Prefab 原型并传播全场';
          btnApp.addEventListener('click', () => bus.execute({ op: FT_TRANSACTION_OPS.APPLY_OVERRIDE, id: go.id, componentType: comp.componentType, field: spec.name }, { source: 'human' }));
          ctrl.append(btnRev, btnApp);
        }
        row.appendChild(ctrl);
        sec.appendChild(row);
      }
      bodyEl.appendChild(sec);
    }

    const addSec = mkEl('div', 'ft-sinsp-sec');
    const addCtrl = mkEl('div', 'ft-sinsp-ctrl');
    const addSel = mkEl('select', 'ft-sinsp-sel');
    addSel.appendChild(Object.assign(mkEl('option', '', '+ 添加已注册组件 / 脚本...'), { value: '' }));
    for (const sc of registry.listSchemas()) addSel.appendChild(Object.assign(mkEl('option', '', `[${sc.category}] ${sc.label} (${sc.type})`), { value: sc.type }));
    addSel.addEventListener('change', () => { if (addSel.value) bus.execute({ op: FT_TRANSACTION_OPS.ADD_COMPONENT, id: go.id, type: addSel.value }, { source: 'human' }); });
    addCtrl.appendChild(addSel);
    addSec.appendChild(addCtrl);
    bodyEl.appendChild(addSec);
  }

  const onKeyDown = (ev) => {
    if (disposed || isInputFocused(ev?.target) || !(ev?.ctrlKey || ev?.metaKey)) return;
    const key = String(ev.key || '').toLowerCase();
    if (key === 'z' && !ev.shiftKey) { ev.preventDefault?.(); bus.undo(); }
    else if (key === 'y' || (key === 'z' && ev.shiftKey)) { ev.preventDefault?.(); bus.redo(); }
  };

  if (container && typeof document !== 'undefined') {
    injectSchemaInspectorStyles();
    root = mkEl('div', 'ft-sinsp-root');
    const hdr = mkEl('div', 'ft-sinsp-hdr');
    historyBadge = mkEl('span', 'ft-sinsp-chip', 'Undo 0 · Redo 0');
    hdr.append(mkEl('span', '', '🎛 Schema Inspector'), historyBadge);

    const bar = mkEl('div', 'ft-sinsp-bar');
    btnPlay = mkEl('button', 'ft-sinsp-btn play', '▶ Play');
    btnPlay.addEventListener('click', () => setPlayMode(!isPlaying));
    btnUndo = mkEl('button', 'ft-sinsp-btn', '↶ 撤销');
    btnUndo.addEventListener('click', () => bus.undo());
    btnRedo = mkEl('button', 'ft-sinsp-btn', '↷ 重做');
    btnRedo.addEventListener('click', () => bus.redo());
    const btnSave = mkEl('button', 'ft-sinsp-btn', '💾 保存 JSON');
    btnSave.addEventListener('click', () => { exportSceneJson(); });
    const btnLoad = mkEl('button', 'ft-sinsp-btn', '📥 载入 JSON');
    const fileInp = Object.assign(mkEl('input'), { type: 'file', accept: '.json,application/json' });
    fileInp.style.cssText = 'display:none;';
    fileInp.addEventListener('change', () => {
      const file = fileInp.files?.[0];
      if (!file) return;
      file.text().then((txt) => importSceneJson(txt)).catch((err) => { console.debug?.('[FtSchemaInspectorPanel] load json:', err?.message || err); });
      fileInp.value = '';
    });
    btnLoad.addEventListener('click', () => fileInp.click?.());
    bar.append(btnPlay, btnUndo, btnRedo, btnSave, btnLoad, fileInp);

    bodyEl = mkEl('div', 'ft-sinsp-body');
    root.append(hdr, bar, bodyEl);
    container.appendChild(root);
  }

  windowObject?.addEventListener?.('keydown', onKeyDown);
  const unsubTx = bus.onTransaction(() => refresh());
  refresh();

  return {
    setSelection(idOrGo) { selectedId = typeof idOrGo === 'string' ? idOrGo : (idOrGo?.id || null); refresh(); },
    getSelectedId: () => selectedId,
    setPlayMode,
    isPlaying: () => isPlaying,
    exportSceneJson,
    importSceneJson,
    refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubTx?.();
      windowObject?.removeEventListener?.('keydown', onKeyDown);
      root?.remove?.();
      root = null; bodyEl = null; btnPlay = null; btnUndo = null; btnRedo = null;
    },
  };
}
