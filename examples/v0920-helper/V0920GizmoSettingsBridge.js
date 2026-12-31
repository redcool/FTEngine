// V0920GizmoSettingsBridge.js — v0920 Gizmos 设置数据存储与浮窗桥（ft.editor.gizmo-settings/v1 · 0 .innerHTML / 0 Emoji / <=220L · 决策 #170）。
// 自动优先挂载 editor 正式 FtGizmoSettingsStore / FtGizmoSettingsPanel；并发期无缝兜底 FtPanelFrame 32px 统一面板 + 工具栏 Gizmos|▾ + Shift+G。

import { createFtPanelFrame } from '../../editor/ui-core/FtPanelFrame.js';
import { createFtIcon } from '../../editor/ui-core/FtIconRegistry.js';

export const FT_GIZMO_SETTINGS_SCHEMA = 'ft.editor.gizmo-settings/v1';
export const FT_GIZMO_STORAGE_KEY = 'ft.editor.gizmoSettings.v1';
export const FT_GIZMO_CATEGORY_SPECS = Object.freeze([
  Object.freeze({ key: 'directionalLight', label: '平行光 (DirectionalLight)', icon: 'sun',    defaultColor: null }),
  Object.freeze({ key: 'pointLight',       label: '点光源 (PointLight)',       icon: 'point',  defaultColor: null }),
  Object.freeze({ key: 'spotLight',        label: '聚光灯 (SpotLight)',        icon: 'spot',   defaultColor: null }),
  Object.freeze({ key: 'camera',           label: '相机视锥 (Camera)',         icon: 'camera', defaultColor: '#72A6B9' }),
  Object.freeze({ key: 'audio',            label: '3D 声源范围 (AudioSource)', icon: 'audio',  defaultColor: '#5A9478' }),
  Object.freeze({ key: 'giVolume',         label: 'GI 探针体积 (GiVolume)',    icon: 'volume', defaultColor: '#C49B5C' }),
  Object.freeze({ key: 'selectionBounds',  label: '选中包围盒 (Selection)',    icon: 'cube',   defaultColor: null }),
  Object.freeze({ key: 'worldGrid',        label: '世界参考网格 (WorldGrid)',  icon: 'grid',   defaultColor: null }),
]);
const STYLE_ID = 'ft-v0920-gizmo-settings-style';
const clampNum = (v, lo, hi, fb) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : fb);

export function createDefaultV0920GizmoSettings() {
  const categories = {};
  for (const c of FT_GIZMO_CATEGORY_SPECS) categories[c.key] = { visible: true, colorOverride: c.defaultColor };
  return {
    $schema: FT_GIZMO_SETTINGS_SCHEMA, enabled: true, lineOpacity: 0.78, colorMode: 'original',
    customColor: '#72A6B9', lineWidthPx: 1.5, iconScale: 1.0, xrayThroughGeometry: true, showLabels: true, categories,
  };
}

export function normalizeV0920GizmoSettings(patch = {}, base = createDefaultV0920GizmoSettings()) {
  const out = { ...createDefaultV0920GizmoSettings(), ...(base || {}), categories: {} };
  const baseCats = base?.categories || {}, patchCats = patch?.categories && typeof patch.categories === 'object' ? patch.categories : {};
  for (const c of FT_GIZMO_CATEGORY_SPECS) {
    const bc = baseCats[c.key] || { visible: true, colorOverride: c.defaultColor };
    const pc = Object.prototype.hasOwnProperty.call(patchCats, c.key) ? patchCats[c.key] : null;
    out.categories[c.key] = {
      visible: pc && pc.visible !== undefined ? Boolean(pc.visible) : Boolean(bc.visible !== false),
      colorOverride: pc && pc.colorOverride !== undefined ? (pc.colorOverride ? String(pc.colorOverride) : null) : (bc.colorOverride ?? c.defaultColor),
    };
  }
  if (patch && typeof patch === 'object') {
    if (patch.enabled !== undefined) out.enabled = Boolean(patch.enabled);
    if (patch.lineOpacity !== undefined) out.lineOpacity = Number(clampNum(patch.lineOpacity, 0.05, 1.0, out.lineOpacity).toFixed(2));
    if (patch.colorMode !== undefined) out.colorMode = ['original', 'theme', 'custom'].includes(patch.colorMode) ? patch.colorMode : 'original';
    if (patch.customColor !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(patch.customColor))) out.customColor = String(patch.customColor);
    if (patch.lineWidthPx !== undefined) out.lineWidthPx = Number(clampNum(patch.lineWidthPx, 0.5, 4.0, out.lineWidthPx).toFixed(2));
    if (patch.iconScale !== undefined) out.iconScale = Number(clampNum(patch.iconScale, 0.5, 2.0, out.iconScale).toFixed(2));
    if (patch.xrayThroughGeometry !== undefined) out.xrayThroughGeometry = Boolean(patch.xrayThroughGeometry);
    if (patch.showLabels !== undefined) out.showLabels = Boolean(patch.showLabels);
  }
  return out;
}

export function resolveV0920GizmoCategoryStyle(settings, categoryKey, originalColor = '#E6B84C', themeAccentColor = '#72A6B9') {
  const s = settings || createDefaultV0920GizmoSettings(), cat = s.categories?.[categoryKey] || { visible: true, colorOverride: null };
  const color = cat.colorOverride || (s.colorMode === 'theme' ? themeAccentColor : (s.colorMode === 'custom' ? (s.customColor || themeAccentColor) : originalColor));
  return {
    visible: Boolean(s.enabled && cat.visible !== false), color, opacity: clampNum(s.lineOpacity, 0.05, 1.0, 0.78),
    lineWidthPx: clampNum(s.lineWidthPx, 0.5, 4.0, 1.5), iconScale: clampNum(s.iconScale, 0.5, 2.0, 1.0),
    xrayThroughGeometry: Boolean(s.xrayThroughGeometry), showLabels: Boolean(s.showLabels),
  };
}

/** 创建 Gizmos 设置 Store（优先复用 editor 正式 FtGizmoSettingsStore，无则运行同 Schema 零耦合本地 Store）。 */
export function createV0920GizmoSettingsStore({ externalFactory = null, storage = typeof localStorage !== 'undefined' ? localStorage : null } = {}) {
  if (typeof externalFactory === 'function') {
    try { return externalFactory({ storage }); } catch (err) { console.debug?.('[v0920-gizmo-store] fallback:', err?.message || err); }
  }
  let state = createDefaultV0920GizmoSettings(), version = 1;
  try { const saved = storage?.getItem?.(FT_GIZMO_STORAGE_KEY); if (saved) state = normalizeV0920GizmoSettings(JSON.parse(saved), state); } catch (err) { console.debug?.('[v0920-gizmo-store] read skip:', err?.message || err); }
  const subs = new Set(), getSettings = () => normalizeV0920GizmoSettings({}, state);
  const commit = () => {
    version += 1;
    try { storage?.setItem?.(FT_GIZMO_STORAGE_KEY, JSON.stringify(state)); } catch (err) { console.debug?.('[v0920-gizmo-store] write skip:', err?.message || err); }
    const snap = getSettings(); for (const fn of subs) fn(snap); return snap;
  };
  return {
    getSettings, getVersion: () => version,
    updateSettings(patch = {}) { state = normalizeV0920GizmoSettings(patch, state); return commit(); },
    setCategoryVisible(key, visible) { state = normalizeV0920GizmoSettings({ categories: { [key]: { visible: Boolean(visible) } } }, state); return commit(); },
    setCategoryColor(key, color) { state = normalizeV0920GizmoSettings({ categories: { [key]: { colorOverride: color || null } } }, state); return commit(); },
    resetDefaults() { state = createDefaultV0920GizmoSettings(); return commit(); },
    resolveCategoryStyle: (key, orig, theme) => resolveV0920GizmoCategoryStyle(state, key, orig, theme),
    subscribe(fn) { if (typeof fn === 'function') subs.add(fn); return () => subs.delete(fn); },
  };
}

function ensureGizmoPanelStyles(doc) {
  if (!doc?.head || doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style'); st.id = STYLE_ID;
  st.textContent = `#ft-gizmo-settings-panel{position:fixed;top:48px;right:12px;width:308px;z-index:var(--z-dock-panel,19550);display:none;}
#ft-gizmo-settings-panel.open{display:flex;}
.ft-gzp-body{padding:8px 10px;display:flex;flex-direction:column;gap:7px;font:11.2px/1.35 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;color:var(--ft-text-1,#DED9CE);}
.ft-gzp-row{display:flex;align-items:center;justify-content:space-between;gap:6px;}
.ft-gzp-seg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:3px;width:100%;}
.ft-gzp-seg button{padding:3px 4px;border-radius:4px;border:1px solid var(--ft-border-subtle,rgba(222,217,206,0.12));background:var(--ft-bg-3,#24282D);color:var(--ft-text-2,#9A968D);font-size:10.6px;cursor:pointer;}
.ft-gzp-seg button.active{background:var(--ft-accent-bg,rgba(90,143,163,0.22));border-color:var(--ft-accent,#5A8FA3);color:var(--ft-text-1,#DED9CE);font-weight:600;}
.ft-gzp-cat{display:grid;grid-template-columns:16px minmax(0,1fr) 24px 22px;align-items:center;gap:6px;padding:2px 0;}
.ft-gzp-cat-l{display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;}
.ft-gzp-mini{width:20px;height:20px;padding:0;border-radius:4px;border:1px solid var(--ft-border-subtle,rgba(222,217,206,0.12));background:transparent;color:var(--ft-text-2,#9A968D);cursor:pointer;}
.ft-gz-split{display:inline-flex;align-items:center;border-radius:5px;overflow:hidden;border:1px solid var(--ft-border,rgba(222,217,206,0.18));margin-left:2px;}
.ft-gz-split button{padding:3px 6px;border:0;background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font-size:10.8px;cursor:pointer;}
.ft-gz-split button.active{background:var(--ft-accent-bg,rgba(90,143,163,0.26));color:var(--ft-accent-hi,#72A6B9);font-weight:600;}
.ft-gz-split .ft-gz-split-drop{padding:3px 5px;border-left:1px solid var(--ft-border-subtle,rgba(222,217,206,0.14));}`;
  doc.head.appendChild(st);
}

/** 创建 Gizmos 设置浮窗 + 快捷键 Shift+G + 工具栏 Gizmos|▾ 挂载（优先直连 editor 正式 FtGizmoSettingsPanel）。 */
export function mountV0920GizmoSettingsPanel({
  store, doc = typeof document !== 'undefined' ? document : null, windowObj = typeof window !== 'undefined' ? window : null,
  container = null, windowManager = null, toolbarEl = null, externalPanelFactory = null, isHotkeyBlocked = () => false, onOpenChange = null,
} = {}) {
  const host = container || doc?.body || null;
  if (typeof externalPanelFactory === 'function') {
    try { return externalPanelFactory({ store, container: host, doc, windowObj, windowManager, initiallyOpen: false, isCameraFlying: isHotkeyBlocked, onOpenStateChange: onOpenChange, onOpenChange }); }
    catch (err) { console.debug?.('[v0920-gizmo-panel] fallback:', err?.message || err); }
  }
  if (!doc || !host || !store) return { isOpen: false, open() {}, close() {}, toggle() {}, dispose() {} };
  ensureGizmoPanelStyles(doc);
  let openState = false, disposed = false;
  const frame = createFtPanelFrame({
    container: host, doc, windowObj, windowManager, panelId: 'ft_gizmo_settings',
    title: 'Gizmos 设置', icon: 'sliders', shortcut: 'Shift+G', className: '',
    minWidth: 280, maxWidth: 360, onReset: () => store.resetDefaults(), onClose: () => setOpen(false),
  });
  frame.root.id = 'ft-gizmo-settings-panel'; frame.body.className = 'ft-gzp-body';
  const mk = (tag, cls = '', txt = '') => { const e = doc.createElement(tag); if (cls) e.className = cls; if (txt) e.textContent = txt; return e; };
  let splitWrap = null, splitMainBtn = null, splitDropBtn = null;
  if (toolbarEl && !toolbarEl.querySelector?.('.ft-gz-split, [data-ft-gizmo-split="1"], [data-ft-gizmos-split="1"]')) {
    splitWrap = mk('span', 'ft-gz-split'); splitWrap.dataset.ftGizmosSplit = '1';
    splitMainBtn = mk('button', '', 'Gizmos'); splitMainBtn.type = 'button'; splitMainBtn.title = '一键开关全部场景 Gizmos';
    splitDropBtn = mk('button', 'ft-gz-split-drop', '▾'); splitDropBtn.type = 'button'; splitDropBtn.title = '打开 / 收起 Gizmos 设置面板 (Shift+G)';
    splitMainBtn.addEventListener('click', () => store.updateSettings({ enabled: !store.getSettings().enabled }));
    splitDropBtn.addEventListener('click', () => toggle());
    splitWrap.append(splitMainBtn, splitDropBtn); toolbarEl.appendChild(splitWrap);
  }

  function renderBody(s) {
    while (frame.body.firstChild) frame.body.removeChild(frame.body.firstChild);
    splitMainBtn?.classList?.toggle('active', Boolean(s.enabled)); splitDropBtn?.classList?.toggle('active', openState);
    const addCheck = (lbl, chk, fn) => {
      const r = mk('label', 'ft-gzp-row'), cb = mk('input'); cb.type = 'checkbox'; cb.checked = Boolean(chk);
      cb.addEventListener('change', () => fn(cb.checked)); r.append(mk('span', '', lbl), cb); frame.body.appendChild(r);
    };
    const addRange = (lbl, val, min, max, step, fn) => {
      const r = mk('div', 'ft-gzp-row'), sp = mk('span', '', `${lbl}: ${Number(val).toFixed(2)}`), rng = mk('input');
      rng.type = 'range'; rng.min = String(min); rng.max = String(max); rng.step = String(step); rng.value = String(val); rng.style.width = '136px';
      rng.addEventListener('input', () => { sp.textContent = `${lbl}: ${Number(rng.value).toFixed(2)}`; fn(Number(rng.value)); });
      r.append(sp, rng); frame.body.appendChild(r);
    };
    addCheck('显示场景 Gizmos', s.enabled, (v) => store.updateSettings({ enabled: v }));
    addRange('透明度 Alpha', s.lineOpacity, 0.05, 1.0, 0.01, (v) => store.updateSettings({ lineOpacity: v }));
    const seg = mk('div', 'ft-gzp-seg');
    for (const [m, lbl] of [['original', '对象原色'], ['theme', '主题统一'], ['custom', '自定义']]) {
      const b = mk('button', s.colorMode === m ? 'active' : '', lbl); b.type = 'button';
      b.addEventListener('click', () => store.updateSettings({ colorMode: m })); seg.appendChild(b);
    }
    frame.body.appendChild(seg);
    if (s.colorMode === 'custom') {
      const cr = mk('div', 'ft-gzp-row'), ci = mk('input'); ci.type = 'color'; ci.value = s.customColor || '#72A6B9';
      ci.addEventListener('input', () => store.updateSettings({ customColor: ci.value })); cr.append(mk('span', '', '自定义主色'), ci); frame.body.appendChild(cr);
    }
    addRange('线宽 px', s.lineWidthPx, 0.5, 4.0, 0.1, (v) => store.updateSettings({ lineWidthPx: v }));
    addRange('图标缩放', s.iconScale, 0.5, 2.0, 0.05, (v) => store.updateSettings({ iconScale: v }));
    addCheck('穿透几何遮挡 (X-Ray)', s.xrayThroughGeometry, (v) => store.updateSettings({ xrayThroughGeometry: v }));
    addCheck('显示 3D 名称标签', s.showLabels, (v) => store.updateSettings({ showLabels: v }));
    for (const c of FT_GIZMO_CATEGORY_SPECS) {
      const cs = s.categories[c.key] || { visible: true, colorOverride: c.defaultColor }, row = mk('div', 'ft-gzp-cat');
      const cb = mk('input'); cb.type = 'checkbox'; cb.checked = cs.visible !== false;
      cb.addEventListener('change', () => store.setCategoryVisible(c.key, cb.checked));
      const left = mk('span', 'ft-gzp-cat-l'), ic = createFtIcon(c.icon, { doc, size: 13, color: 'var(--ft-text-2,#9A968D)' });
      if (ic) left.appendChild(ic); left.appendChild(mk('span', '', c.label));
      const col = mk('input'); col.type = 'color'; col.value = cs.colorOverride || s.customColor || '#72A6B9'; col.style.width = '22px';
      col.addEventListener('input', () => store.setCategoryColor(c.key, col.value));
      const rst = mk('button', 'ft-gzp-mini', '↺'); rst.type = 'button'; rst.title = '复原默认配色';
      rst.addEventListener('click', () => store.setCategoryColor(c.key, c.defaultColor));
      row.append(cb, left, col, rst); frame.body.appendChild(row);
    }
  }

  function setOpen(next) {
    if (disposed) return openState; openState = Boolean(next); frame.root.classList.toggle('open', openState);
    if (openState) { windowManager?.bringToFront?.('ft_gizmo_settings'); renderBody(store.getSettings()); }
    else splitDropBtn?.classList?.toggle('active', false);
    onOpenChange?.(openState); return openState;
  }
  const toggle = () => setOpen(!openState);
  const onKeyDown = (e) => {
    if (disposed || !e?.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.code !== 'KeyG') return;
    if (/INPUT|TEXTAREA|SELECT/.test(String(e.target?.tagName || '').toUpperCase()) || isHotkeyBlocked()) return;
    e.preventDefault?.(); toggle();
  };
  windowObj?.addEventListener?.('keydown', onKeyDown);
  const unsub = store.subscribe((snap) => { if (!disposed) renderBody(snap); });
  renderBody(store.getSettings());
  return {
    get isOpen() { return openState; }, rootElement: frame.root, open: () => setOpen(true), close: () => setOpen(false), toggle,
    dispose() { if (disposed) return; disposed = true; windowObj?.removeEventListener?.('keydown', onKeyDown); unsub?.(); splitWrap?.remove?.(); frame.dispose(); },
  };
}
