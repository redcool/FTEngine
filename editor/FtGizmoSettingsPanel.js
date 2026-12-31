// FtGizmoSettingsPanel.js — Unity/UE 风格 Gizmos 设置浮动面板（FtPanelFrame 32px [▾][↺][×] + FtUiControls + 8 类别显隐覆色 + Shift+G · <=290L）。
// 严格 0 动态 HTML 拼接 / 0 Emoji / 0 旧深蓝硬编码 / 4 轮挂载销毁 +0/+0 / --release 0 B 物理剥离。

import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import {
  createFtCollapsibleSection, createFtSliderRow, createFtToggleRow, createFtSegmentedGroup,
} from './ui-core/FtUiControls.js';
import {
  DEFAULT_FT_GIZMO_SETTINGS, FT_GIZMO_CATEGORY_SPECS, createFtGizmoSettingsStore, normalizeHexColor,
} from './FtGizmoSettingsStore.js';

const STYLE_ID = 'ft-gizmo-settings-panel-style-v1';

function injectGizmoPanelStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = [
    '.ft-pframe.ft-gzset-win{top:52px;right:108px;width:308px;max-height:calc(100vh - 80px);z-index:19250;display:none;}',
    '.ft-pframe.ft-gzset-win.open{display:flex;}',
    '.ft-gzset-body{padding:8px 9px;display:flex;flex-direction:column;gap:6px;overflow-y:auto;}',
    '.ft-gzset-mode-row{display:grid;grid-template-columns:62px minmax(0,1fr);align-items:center;gap:6px;}',
    '.ft-gzset-lbl{font-size:10.8px;color:var(--ft-text-2,#9A968D);white-space:nowrap;}',
    '.ft-gzset-custom{display:grid;grid-template-columns:62px 28px minmax(0,1fr) 20px;align-items:center;gap:5px;}',
    '.ft-gzset-swatch{width:24px;height:20px;padding:0;border:1px solid var(--ft-border,rgba(222,217,206,.2));border-radius:4px;background:transparent;cursor:pointer;}',
    '.ft-gzset-hex{height:22px;padding:0 6px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font:10.6px ui-monospace,Consolas,monospace;outline:none;box-sizing:border-box;width:100%;}',
    '.ft-gzset-hex:focus{border-color:var(--ft-accent-hi,#72A6B9);}',
    '.ft-gzset-cat{display:grid;grid-template-columns:16px 16px minmax(0,1fr) 24px 20px;align-items:center;gap:6px;min-height:24px;padding:2px 4px;border-radius:4px;}',
    '.ft-gzset-cat:hover{background:var(--ft-bg-2,#1D2024);}',
    '.ft-gzset-cat.is-off{opacity:.44;filter:saturate(.15);}',
    '.ft-gzset-cat-name{font-size:11px;color:var(--ft-text-1,#DED9CE);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.ft-gzset-cat-ico{color:var(--ft-accent-hi,#72A6B9);display:inline-flex;align-items:center;justify-content:center;}',
  ].join('\n');
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

const mk = (doc, tag, cls = '', txt = null) => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
};

/** 创建 Gizmos 设置浮动面板（接入 FtPanelFrame 32px [▾][↺][×] 与 FtGizmoSettingsStore 实时同步）。 */
export function createFtGizmoSettingsPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  windowManager = null,
  panelId = 'ft_gizmo_settings',
  store = null,
  initiallyOpen = false,
  enableHotkeyShiftG = true,
  isCameraFlying = () => false,
  onOpenStateChange = null,
} = {}) {
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const ownedStore = !store;
  const activeStore = store || createFtGizmoSettingsStore({ windowObj });

  let isOpen = Boolean(initiallyOpen);
  let disposed = false;
  let frame = null, root = null, bodyWrap = null;
  let syncingFromStore = false;
  const rowDisposers = [];

  // 控件引用表（便于外部变更 store 时无重建 0ms 刷新 UI）
  let enabledCtl = null, opacityCtl = null, modeCtl = null, customRow = null, customColorInp = null, customHexInp = null, customRstBtn = null;
  let widthCtl = null, iconScaleCtl = null, xrayCtl = null, labelsCtl = null;
  const catRefs = new Map();

  function syncUiFromState(st) {
    if (!root || disposed) return;
    syncingFromStore = true;
    try {
      enabledCtl?.setChecked(st.enabled);
      opacityCtl?.setValue(st.lineOpacity);
      modeCtl?.setValue(st.colorMode);
      if (customRow?.style) customRow.style.display = st.colorMode === 'custom' ? '' : 'none';
      if (customColorInp) customColorInp.value = st.customColor;
      if (customHexInp) customHexInp.value = st.customColor;
      if (customRstBtn?.classList) {
        const mod = st.customColor.toUpperCase() !== DEFAULT_FT_GIZMO_SETTINGS.customColor;
        customRstBtn.classList.toggle?.('is-modified', mod);
      }
      widthCtl?.setValue(st.lineWidthPx);
      iconScaleCtl?.setValue(st.iconScale);
      xrayCtl?.setChecked(st.xrayThroughGeometry);
      labelsCtl?.setChecked(st.showLabels);

      for (const spec of FT_GIZMO_CATEGORY_SPECS) {
        const ref = catRefs.get(spec.id);
        const cState = st.categories[spec.id];
        if (!ref || !cState) continue;
        ref.chk.checked = Boolean(cState.visible);
        const off = !st.enabled || !cState.visible;
        ref.row.classList?.toggle?.('is-off', off);
        if (ref.row.dataset) ref.row.dataset.disabledGray = off ? '1' : '0';
        const defOvr = DEFAULT_FT_GIZMO_SETTINGS.categories?.[spec.id]?.colorOverride ?? null;
        const hasOvr = (cState.colorOverride || null) !== defOvr;
        ref.colInp.value = cState.colorOverride || spec.defaultColor;
        ref.rstBtn.classList?.toggle?.('is-modified', hasOvr);
      }
    } finally {
      syncingFromStore = false;
    }
  }

  function buildPanelUi() {
    injectGizmoPanelStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj, panelId, title: 'Gizmos 设置', icon: 'gizmo', shortcut: 'Shift+G',
      className: `ft-gzset-win${isOpen ? ' open' : ''}`, windowManager, minWidth: 280, minHeight: 240, maxWidth: 420,
      onClose: () => close(),
      onReset: () => activeStore.resetDefaults(),
    });
    root = frame.root;
    if (root.dataset) root.dataset.ftGizmoSettingsPanel = '1';
    bodyWrap = mk(doc, 'div', 'ft-gzset-body');
    const st = activeStore.getSettings();

    // 1. 全局显示与着色分组
    const globalSec = createFtCollapsibleSection({
      doc, title: '全局显示与着色', icon: 'sliders', defaultOpen: true,
      onReset: () => activeStore.resetDefaults(),
    });
    enabledCtl = createFtToggleRow({
      doc, label: '显示场景 Gizmos', checked: st.enabled, defaultValue: DEFAULT_FT_GIZMO_SETTINGS.enabled,
      fieldKey: 'gizmo.enabled', onChange: (v) => { if (!syncingFromStore) activeStore.updateSettings({ enabled: v }); },
    });
    opacityCtl = createFtSliderRow({
      doc, label: '线条透明度', value: st.lineOpacity, min: 0.05, max: 1.0, step: 0.01,
      defaultValue: DEFAULT_FT_GIZMO_SETTINGS.lineOpacity, fieldKey: 'gizmo.lineOpacity',
      onInput: (v) => { if (!syncingFromStore) activeStore.updateSettings({ lineOpacity: v }); },
    });
    rowDisposers.push(opacityCtl.dispose);

    const modeRow = mk(doc, 'div', 'ft-gzset-mode-row');
    modeRow.appendChild(mk(doc, 'span', 'ft-gzset-lbl', '配色模式'));
    modeCtl = createFtSegmentedGroup({
      doc, value: st.colorMode, fieldKey: 'gizmo.colorMode',
      options: [
        { value: 'original', label: '对象原色' },
        { value: 'theme', label: '主题统一' },
        { value: 'custom', label: '自定义' },
      ],
      onChange: (v) => { if (!syncingFromStore) activeStore.updateSettings({ colorMode: v }); },
    });
    modeRow.appendChild(modeCtl.element);

    customRow = mk(doc, 'div', 'ft-gzset-custom');
    if (customRow.dataset) customRow.dataset.ftGizmoCustomColorRow = '1';
    customRow.appendChild(mk(doc, 'span', 'ft-gzset-lbl', '自定义色'));
    customColorInp = Object.assign(mk(doc, 'input', 'ft-gzset-swatch'), { type: 'color', value: st.customColor });
    if (customColorInp.dataset) customColorInp.dataset.ftGizmoField = 'customColor';
    customHexInp = Object.assign(mk(doc, 'input', 'ft-gzset-hex'), { type: 'text', value: st.customColor });
    if (customHexInp.dataset) customHexInp.dataset.ftGizmoField = 'customColorHex';
    customRstBtn = Object.assign(mk(doc, 'button', 'ft-ctrl-rst', '↺'), { type: 'button', title: `恢复默认色 (${DEFAULT_FT_GIZMO_SETTINGS.customColor})` });
    customColorInp.addEventListener?.('input', () => {
      if (!syncingFromStore) activeStore.updateSettings({ customColor: normalizeHexColor(customColorInp.value) });
    });
    customHexInp.addEventListener?.('change', () => {
      if (!syncingFromStore) activeStore.updateSettings({ customColor: normalizeHexColor(customHexInp.value, st.customColor) });
    });
    customRstBtn.addEventListener?.('click', () => activeStore.updateSettings({ customColor: DEFAULT_FT_GIZMO_SETTINGS.customColor }));
    customRow.appendChild(customColorInp);
    customRow.appendChild(customHexInp);
    customRow.appendChild(customRstBtn);

    widthCtl = createFtSliderRow({
      doc, label: '线宽 px', value: st.lineWidthPx, min: 0.5, max: 4.0, step: 0.1,
      defaultValue: DEFAULT_FT_GIZMO_SETTINGS.lineWidthPx, fieldKey: 'gizmo.lineWidthPx',
      onInput: (v) => { if (!syncingFromStore) activeStore.updateSettings({ lineWidthPx: v }); },
    });
    iconScaleCtl = createFtSliderRow({
      doc, label: '图标缩放', value: st.iconScale, min: 0.5, max: 2.0, step: 0.05,
      defaultValue: DEFAULT_FT_GIZMO_SETTINGS.iconScale, fieldKey: 'gizmo.iconScale',
      onInput: (v) => { if (!syncingFromStore) activeStore.updateSettings({ iconScale: v }); },
    });
    rowDisposers.push(widthCtl.dispose, iconScaleCtl.dispose);

    xrayCtl = createFtToggleRow({
      doc, label: '穿透几何遮挡 (X-Ray)', checked: st.xrayThroughGeometry, defaultValue: DEFAULT_FT_GIZMO_SETTINGS.xrayThroughGeometry,
      fieldKey: 'gizmo.xrayThroughGeometry', onChange: (v) => { if (!syncingFromStore) activeStore.updateSettings({ xrayThroughGeometry: v }); },
    });
    labelsCtl = createFtToggleRow({
      doc, label: '显示 3D 名称标签', checked: st.showLabels, defaultValue: true,
      fieldKey: 'gizmo.showLabels', onChange: (v) => { if (!syncingFromStore) activeStore.updateSettings({ showLabels: v }); },
    });

    for (const n of [enabledCtl.row, opacityCtl.row, modeRow, customRow, widthCtl.row, iconScaleCtl.row, xrayCtl.row, labelsCtl.row]) {
      globalSec.body.appendChild(n);
    }

    // 2. 8 类别显隐与覆色分组
    const catSec = createFtCollapsibleSection({
      doc, title: '类别显隐与覆色', icon: 'eye', badge: `${FT_GIZMO_CATEGORY_SPECS.length} 项`, defaultOpen: true,
    });
    for (const spec of FT_GIZMO_CATEGORY_SPECS) {
      const cState = st.categories[spec.id];
      const row = mk(doc, 'div', 'ft-gzset-cat');
      if (row.dataset) row.dataset.ftGizmoCatRow = spec.id;
      const chk = Object.assign(mk(doc, 'input'), { type: 'checkbox', checked: Boolean(cState.visible) });
      if (chk.dataset) chk.dataset.ftGizmoCatVis = spec.id;
      chk.addEventListener?.('change', () => { if (!syncingFromStore) activeStore.setCategoryVisible(spec.id, Boolean(chk.checked)); });

      const icoWrap = mk(doc, 'span', 'ft-gzset-cat-ico');
      const ico = createFtIcon(spec.icon, { doc, size: 14 });
      if (ico) icoWrap.appendChild(ico);
      const nameEl = mk(doc, 'span', 'ft-gzset-cat-name', spec.label);

      const colInp = Object.assign(mk(doc, 'input', 'ft-gzset-swatch'), { type: 'color', value: cState.colorOverride || spec.defaultColor, title: `${spec.label} 独立覆色` });
      if (colInp.dataset) colInp.dataset.ftGizmoCatColor = spec.id;
      colInp.addEventListener?.('input', () => { if (!syncingFromStore) activeStore.setCategoryColor(spec.id, colInp.value); });

      const rstBtn = Object.assign(mk(doc, 'button', 'ft-ctrl-rst', '↺'), { type: 'button', title: `恢复 ${spec.label} 默认配色` });
      if (rstBtn.dataset) rstBtn.dataset.ftGizmoCatReset = spec.id;
      rstBtn.addEventListener?.('click', () => activeStore.setCategoryColor(spec.id, DEFAULT_FT_GIZMO_SETTINGS.categories?.[spec.id]?.colorOverride ?? null));

      row.appendChild(chk); row.appendChild(icoWrap); row.appendChild(nameEl); row.appendChild(colInp); row.appendChild(rstBtn);
      catSec.body.appendChild(row);
      catRefs.set(spec.id, { row, chk, colInp, rstBtn });
    }

    bodyWrap.appendChild(globalSec.section);
    bodyWrap.appendChild(catSec.section);
    frame.body.appendChild(bodyWrap);
    syncUiFromState(st);
  }

  function open() {
    if (disposed) return;
    isOpen = true;
    if (windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false);
    root?.classList?.add?.('open');
    windowManager?.bringToFront?.(panelId);
    syncUiFromState(activeStore.getSettings());
    onOpenStateChange?.(true);
  }
  function close() {
    if (disposed) return;
    isOpen = false;
    root?.classList?.remove?.('open');
    onOpenStateChange?.(false);
  }
  const toggle = () => (isOpen ? (close(), false) : (open(), true));

  function onKeyDown(ev) {
    if (disposed || !enableHotkeyShiftG || !ev?.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    if (String(ev.key || '').toLowerCase() !== 'g') return;
    const tag = String(ev.target?.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || isCameraFlying()) return;
    ev.preventDefault?.();
    toggle();
  }

  if (doc && container) buildPanelUi();
  const unsubStore = activeStore.subscribe((next) => syncUiFromState(next));
  if (enableHotkeyShiftG) windowObj?.addEventListener?.('keydown', onKeyDown);

  return {
    open, close, toggle,
    get store() { return activeStore; },
    get isOpen() { return isOpen; },
    get rootElement() { return root; },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubStore();
      if (enableHotkeyShiftG) windowObj?.removeEventListener?.('keydown', onKeyDown);
      for (const fn of rowDisposers.splice(0)) fn?.();
      catRefs.clear();
      frame?.dispose?.();
      if (ownedStore) activeStore.dispose();
      frame = null; root = null; bodyWrap = null;
    },
  };
}
