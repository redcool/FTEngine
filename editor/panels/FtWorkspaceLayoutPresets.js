// FtWorkspaceLayoutPresets.js — FTEditor 3.0 三套商业级工作台布局预设与 localStorage 持久化（<=200L · 0 Emoji · 4轮 +0/+0 · --release 0 B）。

import { injectFtUiTokens } from '../ui-core/FtUiTokens.js';
import { createFtIcon } from '../ui-core/FtIconRegistry.js';
import { createDomEl } from '../ui-core/FtSafeDom.js';

export const FT_WORKSPACE_LAYOUT_STORAGE_KEY = 'ft.editor.layoutPreset';
export const FT_DEFAULT_LAYOUT_PRESET_ID = 'default';

export const FT_WORKSPACE_LAYOUT_PRESETS = Object.freeze({
  default: Object.freeze({
    id: 'default', label: '标准均衡 (Default)', shortLabel: '标准布局',
    description: '左大纲 + 中 3D 视口 + 右 Details 检视器',
    showLeft: true, showRight: true, showBottom: true, profilerOpen: false,
    gridColumns: '292px minmax(0, 1fr) 342px', viewportRatioHint: 0.62,
  }),
  wide_viewport: Object.freeze({
    id: 'wide_viewport', label: '宽屏专注 (90%+ 视口)', shortLabel: '宽屏专注',
    description: '自动折叠两侧栏与底栏，释放 90%+ 3D 视口净宽',
    showLeft: false, showRight: false, showBottom: false, profilerOpen: false,
    gridColumns: 'minmax(0, 1fr)', viewportRatioHint: 0.96,
  }),
  profiler_debug: Object.freeze({
    id: 'profiler_debug', label: '性能剖析 (Profiler)', shortLabel: '性能剖析',
    description: '聚焦视口 + 右侧属性与 SFC/SoA 性能剖析区',
    showLeft: false, showRight: true, showBottom: true, profilerOpen: true,
    gridColumns: 'minmax(0, 1fr) 342px', viewportRatioHint: 0.72,
  }),
});

export function resolveFtWorkspaceLayoutPresetId(raw) {
  const k = String(raw || '').trim();
  return Object.prototype.hasOwnProperty.call(FT_WORKSPACE_LAYOUT_PRESETS, k) ? k : FT_DEFAULT_LAYOUT_PRESET_ID;
}

export function listFtWorkspaceLayoutPresets() {
  return Object.values(FT_WORKSPACE_LAYOUT_PRESETS);
}

export function loadSavedWorkspaceLayoutPresetId(win = typeof window !== 'undefined' ? window : null) {
  try {
    const saved = win?.localStorage?.getItem?.(FT_WORKSPACE_LAYOUT_STORAGE_KEY);
    return resolveFtWorkspaceLayoutPresetId(saved);
  } catch (err) {
    console.debug?.('[FtWorkspaceLayoutPresets] read storage:', err?.message || err);
    return FT_DEFAULT_LAYOUT_PRESET_ID;
  }
}

/** 创建工作台布局预设管理器（支持 3 套预设热切、localStorage 持久化、顶栏紧凑下拉与 Ctrl+K 命令集成）。 */
export function createFtWorkspaceLayoutManager({
  doc = typeof document !== 'undefined' ? document : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  container = null,
  workspaceEl = null,
  leftPaneEl = null,
  rightPaneEl = null,
  bottomPaneEl = null,
  compact = true,
  initialPresetId = null,
  onApply = null,
} = {}) {
  let disposed = false;
  let activeId = initialPresetId ? resolveFtWorkspaceLayoutPresetId(initialPresetId) : loadSavedWorkspaceLayoutPresetId(windowObject);
  const listeners = new Set();
  let wrapEl = null, selectEl = null;

  function applyDomLayout(preset) {
    if (workspaceEl?.style) {
      workspaceEl.style.gridTemplateColumns = preset.gridColumns;
      if (workspaceEl.dataset) workspaceEl.dataset.ftLayoutPreset = preset.id;
    }
    if (leftPaneEl?.style) leftPaneEl.style.display = preset.showLeft ? '' : 'none';
    if (rightPaneEl?.style) rightPaneEl.style.display = preset.showRight ? '' : 'none';
    if (bottomPaneEl?.style) bottomPaneEl.style.display = preset.showBottom ? '' : 'none';
    if (doc?.documentElement?.dataset) doc.documentElement.dataset.ftLayoutPreset = preset.id;
    try { windowObject?.dispatchEvent?.(new Event('resize')); } catch (err) { console.debug?.('[FtWorkspaceLayoutPresets] resize:', err?.message || err); }
  }

  function applyPreset(presetId, { persist = true } = {}) {
    if (disposed) return FT_WORKSPACE_LAYOUT_PRESETS[activeId];
    const id = resolveFtWorkspaceLayoutPresetId(presetId);
    activeId = id;
    const preset = FT_WORKSPACE_LAYOUT_PRESETS[id];
    if (persist) {
      try { windowObject?.localStorage?.setItem?.(FT_WORKSPACE_LAYOUT_STORAGE_KEY, id); }
      catch (err) { console.debug?.('[FtWorkspaceLayoutPresets] persist:', err?.message || err); }
    }
    applyDomLayout(preset);
    if (selectEl && selectEl.value !== id) selectEl.value = id;
    onApply?.(preset);
    for (const fn of [...listeners]) {
      try { fn(preset); } catch (err) { console.debug?.('[FtWorkspaceLayoutPresets] listener:', err?.message || err); }
    }
    return preset;
  }

  const onSelectChange = () => applyPreset(selectEl?.value, { persist: true });

  if (container && doc && typeof doc.createElement === 'function') {
    injectFtUiTokens(doc);
    selectEl = createDomEl('select', {
      _doc: doc, className: 'ft-theme-sel', dataset: { ftLayoutSelect: '1' }, 'aria-label': '工作台布局预设',
    }, ...listFtWorkspaceLayoutPresets().map((p) => createDomEl('option', { _doc: doc, value: p.id, selected: p.id === activeId }, compact ? p.shortLabel : p.label)));
    selectEl.value = activeId;
    selectEl.addEventListener('change', onSelectChange);
    wrapEl = createDomEl('label', {
      _doc: doc, className: compact ? 'ft-theme-sel-wrap compact' : 'ft-theme-sel-wrap',
      dataset: { ftLayoutPresetSelector: '1' }, title: '切换工作台布局预设（持久化保存）',
    }, createFtIcon('layout', { doc, size: 13 }), selectEl);
    container.appendChild(wrapEl);
  }

  // 启动即应用持久化布局（不覆写存储）
  applyPreset(activeId, { persist: false });

  function buildLayoutPresetCommands() {
    return listFtWorkspaceLayoutPresets().map((p) => ({
      id: `layout.${p.id}`, category: '布局', icon: 'layout',
      title: `切换布局预设：${p.label}`,
      keywords: `layout preset ${p.id} ${p.shortLabel} 布局 预设`,
      run: () => applyPreset(p.id, { persist: true }),
    }));
  }

  return {
    element: wrapEl,
    selectEl,
    applyPreset,
    getActivePresetId: () => activeId,
    getActivePreset: () => FT_WORKSPACE_LAYOUT_PRESETS[activeId],
    subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    buildLayoutPresetCommands,
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      selectEl?.removeEventListener?.('change', onSelectChange);
      if (wrapEl) { if (typeof wrapEl.remove === 'function') wrapEl.remove(); else wrapEl.parentNode?.removeChild?.(wrapEl); }
      wrapEl = null; selectEl = null;
    },
  };
}
