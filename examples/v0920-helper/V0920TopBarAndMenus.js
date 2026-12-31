// V0920TopBarAndMenus.js — v0920 单一 Flex 0 重叠顶栏与固定 6 大 FT 主菜单适配桥（<=110L · 决策 #163 Wave 2 直连单一真源）。
// 100% 直连 editor/FtCanonicalEditorMenu.js 导出的 populateCanonicalFtEditorMenu（无并发期兜底表，确保跨页菜单 100% 逐项相等）。

import { CANONICAL_FT_MENU_GROUPS, populateCanonicalFtEditorMenu } from '../../editor/FtCanonicalEditorMenu.js';

export const V0920_CANONICAL_MENU_GROUPS = CANONICAL_FT_MENU_GROUPS;

/** 将 v0920 动作句柄映射为 CANONICAL_FT_MENU_SPEC 标准 ID 字典（含原位保留的 5 项标准编辑器操作）。 */
export function buildCanonicalMenuHandlerMap(h = {}) {
  const wrap = (fn, getChecked, enabled) => {
    if (!fn) return null;
    const desc = { onAction: fn };
    if (getChecked) desc.getChecked = getChecked;
    if (typeof enabled === 'boolean') desc.enabled = enabled;
    return desc;
  };
  return {
    file_new_scene: wrap(h.newScene),
    file_save_json: wrap(h.saveJson),
    file_load_json: wrap(h.loadJson),
    file_publish_build_profiles: wrap(h.openPublish),
    edit_undo: wrap(h.undo),
    edit_redo: wrap(h.redo),
    edit_select_all: wrap(h.selectAll),
    edit_reset_transform: wrap(h.resetTransform),
    scene_spawn_object: wrap(h.createObject || h.createCube || (h.spawnPrimitive ? () => h.spawnPrimitive('cube') : null)),
    scene_spawn_empty: wrap(h.createEmpty || (h.spawnPrimitive ? () => h.spawnPrimitive('empty') : null)),
    scene_spawn_cube: wrap(h.createCube || (h.spawnPrimitive ? () => h.spawnPrimitive('cube') : null)),
    scene_spawn_sphere: wrap(h.createSphere || (h.spawnPrimitive ? () => h.spawnPrimitive('sphere') : null)),
    scene_spawn_capsule: wrap(h.createCapsule || (h.spawnPrimitive ? () => h.spawnPrimitive('capsule') : null)),
    scene_spawn_cylinder: wrap(h.createCylinder || (h.spawnPrimitive ? () => h.spawnPrimitive('cylinder') : null)),
    scene_spawn_plane: wrap(h.createPlane || (h.spawnPrimitive ? () => h.spawnPrimitive('plane') : null)),
    scene_spawn_dir_light: wrap(h.createDirectionalLight),
    scene_spawn_point_light: wrap(h.createPointLight),
    scene_spawn_spot_light: wrap(h.createSpotLight),
    scene_toggle_outliner: wrap(h.toggleOutliner, h.isOutlinerOpen),
    scene_toggle_inspector: wrap(h.toggleInspector, h.isInspectorOpen),
    toggle_edit_play: wrap(h.toggle_edit_play || h.toggleEditPlay, h.isPlayMode),
    rendering_sfc_profiler: wrap(h.toggleSfcProfiler, h.isSfcProfilerOpen),
    rendering_quick_statistics: wrap(h.toggleStatistics, h.isStatisticsOpen),
    rendering_light_gizmos: wrap(h.toggleLightGizmo, h.isLightGizmoOn),
    rendering_thermal_60hz: wrap(h.toggleThermal60Hz, h.isThermal60Hz),
    toggle_frame_debugger: wrap(h.toggle_frame_debugger || h.toggleFrameDebugger, h.isFrameDebuggerOpen),
    tools_json_config: wrap(h.toggleConfigEditor, h.isConfigEditorOpen),
    tools_command_palette: wrap(h.openCommandPalette),
    tools_content_drawer: wrap(h.toggleContentDrawer),
    tools_remote_debugger: wrap(h.openRemoteDebugger),
    view_layout_default: wrap(h.applyLayoutStandard),
    view_layout_wide: wrap(h.applyLayoutWide),
    view_layout_profiler: wrap(h.applyLayoutProfiler),
    view_theme_song_dunhuang: wrap(h.setThemeSong),
    view_theme_studio_slate: wrap(h.setThemeSlate),
    view_theme_celadon_mist: wrap(h.setThemeCeladon),
    view_shortcut_help: wrap(h.openShortcutHelp),
    view_gizmos_settings: wrap(h.toggleGizmoSettings, h.isGizmoSettingsOpen),
    view_gizmo_settings: wrap(h.toggleGizmoSettings, h.isGizmoSettingsOpen),
    view_orientation_gizmo_collapse: wrap(h.toggleOrientationGizmoCollapse, h.isOrientationGizmoCollapsed),
    open_gizmo_settings: wrap(h.toggleGizmoSettings, h.isGizmoSettingsOpen),
    toggle_gizmo_settings: wrap(h.toggleGizmoSettings, h.isGizmoSettingsOpen),
    toggle_all_floating_windows: wrap(h.toggle_all_floating_windows || h.toggleAllFloatingWindows, h.areFloatingWindowsVisible),
    reset_all_panel_layouts: wrap(h.reset_all_panel_layouts || h.resetPanelLayouts),
    open_scene_view_window: wrap(h.open_scene_view_window || h.openSceneViewWindow, null, h.canOpenSceneView),
  };
}

/** 按固定 6 大主菜单规格完整填充 menuRegistry（100% 直连 populateCanonicalFtEditorMenu 单一真源）。 */
export function populateV0920CanonicalMenu(menuRegistry, handlers = {}, externalPopulateFn = null) {
  if (!menuRegistry || typeof menuRegistry.registerItem !== 'function') {
    throw new TypeError('populateV0920CanonicalMenu: invalid menuRegistry');
  }
  const canonicalHandlers = buildCanonicalMenuHandlerMap(handlers);
  const fn = typeof externalPopulateFn === 'function' ? externalPopulateFn : populateCanonicalFtEditorMenu;
  const res = fn(menuRegistry, canonicalHandlers);
  return { usedExternalCanonical: typeof externalPopulateFn === 'function', groupCount: menuRegistry.listMenus().length, ...res };
}

/** 同步顶栏展开态样式（保证 FT 展开 6 菜单与快捷栏 0 px² 重叠，并让次级快捷胶囊优雅避让右侧 Gizmo 工具条）。 */
export function bindTopBarOverlapGuard({ topBarEl, topMenuBar, windowObj = typeof window !== 'undefined' ? window : null } = {}) {
  if (!topBarEl || !topMenuBar) return { sync() {}, dispose() {} };
  const sync = () => {
    const expanded = Boolean(topMenuBar.getState?.()?.isExpanded);
    topBarEl.classList.toggle('ft-menu-expanded', expanded);
  };
  const origExpand = topMenuBar.expandMenuBar;
  const origCollapse = topMenuBar.collapseMenuBar;
  const origToggle = topMenuBar.toggleMenuBar;
  if (typeof origExpand === 'function') topMenuBar.expandMenuBar = (...a) => { const r = origExpand.apply(topMenuBar, a); sync(); return r; };
  if (typeof origCollapse === 'function') topMenuBar.collapseMenuBar = (...a) => { const r = origCollapse.apply(topMenuBar, a); sync(); return r; };
  if (typeof origToggle === 'function') topMenuBar.toggleMenuBar = (...a) => { const r = origToggle.apply(topMenuBar, a); sync(); return r; };
  const onAnyClick = () => setTimeout(sync, 0);
  const onKey = (ev) => {
    if (ev?.altKey && String(ev.key || '').toLowerCase() === 'm') setTimeout(sync, 0);
    else if (ev?.key === 'Escape') setTimeout(sync, 0);
  };
  windowObj?.addEventListener?.('click', onAnyClick);
  windowObj?.addEventListener?.('keydown', onKey);
  sync();
  return {
    sync,
    dispose() {
      if (origExpand) topMenuBar.expandMenuBar = origExpand;
      if (origCollapse) topMenuBar.collapseMenuBar = origCollapse;
      if (origToggle) topMenuBar.toggleMenuBar = origToggle;
      windowObj?.removeEventListener?.('click', onAnyClick);
      windowObj?.removeEventListener?.('keydown', onKey);
    },
  };
}
