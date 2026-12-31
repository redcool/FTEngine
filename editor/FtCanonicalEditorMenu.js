// FtCanonicalEditorMenu.js — FTEditor 跨页 100% 一致的固定 6 大主菜单与级联子菜单规格（零 DOM / 零 Three / <=160L / --release 0 B）。
// 铁律：绝不做按页面删减的自适应菜单！无回调项按原位保留并置灰（enabled: false），保持顶层 37 项固定契约跨页 100% 一致。

export const CANONICAL_FT_MENU_GROUPS = Object.freeze([
  Object.freeze({ id: 'file', label: '文件', order: 10 }),
  Object.freeze({ id: 'edit', label: '编辑', order: 20 }),
  Object.freeze({ id: 'scene', label: '场景', order: 30 }),
  Object.freeze({ id: 'rendering', label: '渲染', order: 40 }),
  Object.freeze({ id: 'tools', label: '工具', order: 50 }),
  Object.freeze({ id: 'view', label: '视图', order: 60 }),
]);

/** Unity / UE 对齐的标准「场景 → 新建物体 ▸」6 项级联二级菜单规格。 */
export const CANONICAL_SPAWN_OBJECT_SUBMENU = Object.freeze([
  Object.freeze({ id: 'scene_spawn_empty', label: '空物体 (Empty)', shortcut: '', order: 10 }),
  Object.freeze({ id: 'scene_spawn_cube', label: '立方体 (Cube)', shortcut: '', order: 20 }),
  Object.freeze({ id: 'scene_spawn_sphere', label: '球体 (Sphere)', shortcut: '', order: 30 }),
  Object.freeze({ id: 'scene_spawn_capsule', label: '胶囊体 (Capsule)', shortcut: '', order: 40 }),
  Object.freeze({ id: 'scene_spawn_cylinder', label: '圆柱体 (Cylinder)', shortcut: '', order: 50 }),
  Object.freeze({ id: 'scene_spawn_plane', label: '平面 (Plane)', shortcut: '', order: 60 }),
]);

/** 编辑 → 操作历史 ▸ 级联二级菜单（向后兼容 edit_history_panel / edit_clear_history 触发 ID）。 */
export const CANONICAL_HISTORY_SUBMENU = Object.freeze([
  Object.freeze({ id: 'edit_history_panel', label: '操作历史面板', shortcut: 'Ctrl+H', order: 10 }),
  Object.freeze({ id: 'edit_clear_history', label: '清空操作历史', shortcut: '', order: 20 }),
]);

/** 视图 → 工作区布局 ▸ 3 套预设级联二级菜单（向后兼容全部 view_layout_* 触发 ID）。 */
export const CANONICAL_LAYOUT_SUBMENU = Object.freeze([
  Object.freeze({ id: 'view_layout_default', label: '标准布局', shortcut: '', order: 10 }),
  Object.freeze({ id: 'view_layout_wide', label: '宽屏编辑', shortcut: '', order: 20 }),
  Object.freeze({ id: 'view_layout_profiler', label: '性能剖析布局', shortcut: '', order: 30 }),
]);

/** 视图 → 界面主题 ▸ 3 套护眼主题级联二级菜单（向后兼容全部 view_theme_* 触发 ID）。 */
export const CANONICAL_THEME_SUBMENU = Object.freeze([
  Object.freeze({ id: 'view_theme_song_dunhuang', label: '主题：玄墨天青（默认）', shortcut: '', order: 10 }),
  Object.freeze({ id: 'view_theme_studio_slate', label: '主题：极夜蓝', shortcut: '', order: 20 }),
  Object.freeze({ id: 'view_theme_celadon_mist', label: '主题：青岚素墨', shortcut: '', order: 30 }),
]);

/** 工具 → 玩法与存档调试 ▸ 级联二级菜单（GAS/存档迁移 + 任务对话与多语言调试器，保顶层 37 项契约）。 */
export const CANONICAL_GAMEPLAY_TOOLS_SUBMENU = Object.freeze([
  Object.freeze({ id: 'tools_gas_save_inspector', label: 'GAS 技能与多槽存档调试器', shortcut: '', order: 10 }),
  Object.freeze({ id: 'tools_quest_l10n_inspector', label: '任务对话与多语言 (i18n) 调试器', shortcut: '', order: 20 }),
]);

/** 视图 → 浮动窗口与双屏 ▸ 级联二级菜单（向后兼容全部浮动窗口与双屏触发 ID）。 */
export const CANONICAL_WINDOW_SUBMENU = Object.freeze([
  Object.freeze({ id: 'toggle_all_floating_windows', label: '显隐全部浮动窗口', shortcut: 'Tab', order: 10 }),
  Object.freeze({ id: 'reset_all_panel_layouts', label: '还原全部面板默认位置与尺寸', shortcut: '', order: 20 }),
  Object.freeze({ id: 'open_scene_view_window', label: '弹出独立 SceneView 窗口（双屏）', shortcut: '', order: 30 }),
]);

export const CANONICAL_FT_MENU_SPEC = Object.freeze([
  // 1. 文件 (file)
  Object.freeze({ groupId: 'file', id: 'file_new_scene', label: '新建场景', shortcut: 'Ctrl+N', order: 10 }),
  Object.freeze({ groupId: 'file', id: 'file_save_json', label: '保存场景 JSON', shortcut: 'Ctrl+S', order: 20 }),
  Object.freeze({ groupId: 'file', id: 'file_load_json', label: '载入场景 JSON...', shortcut: 'Ctrl+O', order: 30 }),
  Object.freeze({ groupId: 'file', id: 'file_publish_build_profiles', label: '发布...', shortcut: 'Ctrl+Shift+B', order: 90, separatorBefore: true }),
  // 2. 编辑 (edit)
  Object.freeze({ groupId: 'edit', id: 'edit_undo', label: '撤销', shortcut: 'Ctrl+Z', order: 10 }),
  Object.freeze({ groupId: 'edit', id: 'edit_redo', label: '重做', shortcut: 'Ctrl+Y', order: 20 }),
  Object.freeze({ groupId: 'edit', id: 'edit_select_all', label: '多选全选', shortcut: 'Ctrl+A', order: 30, separatorBefore: true }),
  Object.freeze({ groupId: 'edit', id: 'edit_reset_transform', label: '重置选中变换', shortcut: '', order: 40 }),
  Object.freeze({ groupId: 'edit', id: 'edit_delete_selected', label: '删除选中物体 / 光源', shortcut: 'Delete', order: 50, separatorBefore: true }),
  Object.freeze({ groupId: 'edit', id: 'edit_history_menu', label: '操作历史', shortcut: '', order: 60, separatorBefore: true, children: CANONICAL_HISTORY_SUBMENU }),
  // 3. 场景 (scene)
  Object.freeze({ groupId: 'scene', id: 'scene_spawn_object', label: '新建物体', shortcut: '', order: 10, children: CANONICAL_SPAWN_OBJECT_SUBMENU }),
  Object.freeze({ groupId: 'scene', id: 'scene_spawn_dir_light', label: '新建平行光', shortcut: '', order: 20 }),
  Object.freeze({ groupId: 'scene', id: 'scene_spawn_point_light', label: '新建点光', shortcut: '', order: 30 }),
  Object.freeze({ groupId: 'scene', id: 'scene_spawn_spot_light', label: '新建聚光', shortcut: '', order: 40 }),
  Object.freeze({ groupId: 'scene', id: 'scene_toggle_outliner', label: '大纲面板', shortcut: 'O', order: 50, separatorBefore: true }),
  Object.freeze({ groupId: 'scene', id: 'scene_toggle_inspector', label: '检视器', shortcut: 'I', order: 60 }),
  Object.freeze({ groupId: 'scene', id: 'scene_prefab_stage', label: 'Prefab 隔离舞台编辑器', shortcut: '', order: 70, separatorBefore: true }),
  Object.freeze({ groupId: 'scene', id: 'toggle_edit_play', label: '切换编辑 / 运行态 (Edit / Play)', shortcut: '', order: 80, separatorBefore: true }),
  // 4. 渲染 (rendering)
  Object.freeze({ groupId: 'rendering', id: 'rendering_sfc_profiler', label: 'SFC 管线剖析', shortcut: 'F9', order: 10 }),
  Object.freeze({ groupId: 'rendering', id: 'rendering_quick_statistics', label: '性能统计 (Statistics)', shortcut: 'F11', order: 20 }),
  Object.freeze({ groupId: 'rendering', id: 'rendering_light_gizmos', label: '光源 Gizmo 开关', shortcut: '', order: 30 }),
  Object.freeze({ groupId: 'rendering', id: 'rendering_thermal_60hz', label: '护温 60Hz 切换', shortcut: '', order: 40, separatorBefore: true }),
  Object.freeze({ groupId: 'rendering', id: 'toggle_frame_debugger', label: '帧调试器 Frame Debugger', shortcut: 'F10', order: 80, separatorBefore: true }),
  // 5. 工具 (tools)
  Object.freeze({ groupId: 'tools', id: 'tools_json_config', label: 'JSON 配置', shortcut: 'F8', order: 10 }),
  Object.freeze({ groupId: 'tools', id: 'tools_command_palette', label: '命令面板', shortcut: 'Ctrl+K', order: 20 }),
  Object.freeze({ groupId: 'tools', id: 'tools_content_drawer', label: '内容抽屉', shortcut: 'Ctrl+Space', order: 30 }),
  Object.freeze({ groupId: 'tools', id: 'tools_ai_anim_debugger', label: 'AI & 动画调试器', shortcut: '', order: 40, separatorBefore: true }),
  Object.freeze({ groupId: 'tools', id: 'tools_network_inspector', label: '网络同步诊断面板', shortcut: '', order: 50 }),
  Object.freeze({ groupId: 'tools', id: 'tools_gameplay_debuggers', label: '玩法与存档调试', shortcut: '', order: 60, children: CANONICAL_GAMEPLAY_TOOLS_SUBMENU }),
  Object.freeze({ groupId: 'tools', id: 'tools_remote_debugger', label: '远程设备 Debugger...', shortcut: 'Ctrl+Shift+D', order: 90, separatorBefore: true }),
  // 6. 视图 (view)
  Object.freeze({ groupId: 'view', id: 'view_layout_menu', label: '工作区布局', shortcut: '', order: 10, children: CANONICAL_LAYOUT_SUBMENU }),
  Object.freeze({ groupId: 'view', id: 'view_theme_menu', label: '界面主题', shortcut: '', order: 40, separatorBefore: true, children: CANONICAL_THEME_SUBMENU }),
  Object.freeze({ groupId: 'view', id: 'view_gizmos_settings', label: 'Gizmos 设置...', shortcut: 'Shift+G', order: 50, separatorBefore: true }),
  Object.freeze({ groupId: 'view', id: 'view_orientation_gizmo_collapse', label: '收缩 / 展开相机视角球', shortcut: '', order: 55 }),
  Object.freeze({ groupId: 'view', id: 'view_timeline_sequencer', label: 'Timeline 多轨序列面板', shortcut: '', order: 60, separatorBefore: true }),
  Object.freeze({ groupId: 'view', id: 'view_shortcut_help', label: '快捷键速查', shortcut: 'Ctrl+/', order: 70, separatorBefore: true }),
  Object.freeze({ groupId: 'view', id: 'view_windows_menu', label: '浮动窗口与双屏', shortcut: '', order: 80, separatorBefore: true, children: CANONICAL_WINDOW_SUBMENU }),
]);

function resolveEntryFromMap(spec, map) {
  const raw = map[spec.id];
  const isFn = typeof raw === 'function';
  const isDesc = raw && typeof raw === 'object';
  const onAction = isFn ? raw : (isDesc && typeof raw.onAction === 'function' ? raw.onAction : null);
  const children = Array.isArray(spec.children) && spec.children.length > 0
    ? spec.children.map((ch) => resolveEntryFromMap(ch, map))
    : null;
  const anyChildEnabled = Boolean(children && children.some((c) => c.enabled));
  const hasCustomEnabled = isDesc && (typeof raw.enabled === 'boolean' || typeof raw.getEnabled === 'function');
  const enabled = hasCustomEnabled ? (raw.enabled ?? true) : Boolean(onAction || anyChildEnabled);
  return {
    id: spec.id,
    label: (isDesc && raw.label) || spec.label,
    shortcut: (isDesc && raw.shortcut !== undefined) ? raw.shortcut : (spec.shortcut || ''),
    order: spec.order ?? 100,
    separatorBefore: Boolean(spec.separatorBefore),
    checked: isDesc && typeof raw.checked === 'boolean' ? raw.checked : null,
    enabled,
    onAction,
    getChecked: isDesc && typeof raw.getChecked === 'function' ? raw.getChecked : null,
    getLabel: isDesc && typeof raw.getLabel === 'function' ? raw.getLabel : null,
    getEnabled: isDesc && typeof raw.getEnabled === 'function' ? raw.getEnabled : null,
    children,
  };
}

/** 按固定 6 大主菜单规格完整填充 menuRegistry（含级联子菜单）：未提供 handler 的条目原位保留并置灰，绝不删减。 */
export function populateCanonicalFtEditorMenu(menuRegistry, handlers = {}) {
  if (!menuRegistry || typeof menuRegistry.registerItem !== 'function') {
    throw new TypeError('populateCanonicalFtEditorMenu: missing valid menuRegistry');
  }
  const map = handlers && typeof handlers === 'object' ? handlers : {};
  for (const grp of CANONICAL_FT_MENU_GROUPS) menuRegistry.registerGroup?.(grp);
  let enabledCount = 0;
  let disabledCount = 0;
  for (const spec of CANONICAL_FT_MENU_SPEC) {
    const entry = resolveEntryFromMap(spec, map);
    if (entry.enabled) enabledCount += 1;
    else disabledCount += 1;
    menuRegistry.registerItem(spec.groupId, entry);
  }
  return { groupCount: CANONICAL_FT_MENU_GROUPS.length, itemCount: CANONICAL_FT_MENU_SPEC.length, enabledCount, disabledCount };
}
