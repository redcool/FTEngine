// FtEditorMenuRegistry.js — FTEditor 顶层菜单栏数据注册中心（零 DOM / 零 Three.js / 支持级联二级菜单 · <=180L）。
// 统一管理固定 6 大主菜单（文件 / 编辑 / 场景 / 渲染 / 工具 / 视图），并重导出 CANONICAL_FT_MENU_SPEC 与 populateCanonicalFtEditorMenu。

import {
  CANONICAL_FT_MENU_GROUPS, CANONICAL_FT_MENU_SPEC, CANONICAL_GAMEPLAY_TOOLS_SUBMENU,
  CANONICAL_HISTORY_SUBMENU, CANONICAL_LAYOUT_SUBMENU, CANONICAL_SPAWN_OBJECT_SUBMENU,
  CANONICAL_THEME_SUBMENU, CANONICAL_WINDOW_SUBMENU, populateCanonicalFtEditorMenu,
} from './FtCanonicalEditorMenu.js';

export {
  CANONICAL_FT_MENU_GROUPS, CANONICAL_FT_MENU_SPEC, CANONICAL_GAMEPLAY_TOOLS_SUBMENU,
  CANONICAL_HISTORY_SUBMENU, CANONICAL_LAYOUT_SUBMENU, CANONICAL_SPAWN_OBJECT_SUBMENU,
  CANONICAL_THEME_SUBMENU, CANONICAL_WINDOW_SUBMENU, populateCanonicalFtEditorMenu,
};
export const DEFAULT_EDITOR_MENU_GROUPS = CANONICAL_FT_MENU_GROUPS;

/** 创建 FTEditor 菜单项注册表（支持级联 children 子菜单、动态增删、勾选态同步、禁用态与变更订阅）。 */
export function createFtEditorMenuRegistry({ initialGroups = DEFAULT_EDITOR_MENU_GROUPS } = {}) {
  const groupsById = new Map();
  const itemsById = new Map();
  const allNodesById = new Map();
  const changeListeners = new Set();
  let insertSequence = 0;

  function emitChange(reason, targetId = null) {
    const snapshot = listMenus();
    for (const listener of changeListeners) listener({ reason, targetId, menus: snapshot });
  }

  function registerGroup({ id, label, order = 100 } = {}) {
    const groupId = String(id || '').trim();
    if (!groupId) throw new Error('FtEditorMenuRegistry.registerGroup: missing non-empty id');
    groupsById.set(groupId, { id: groupId, label: String(label || groupId), order: Number.isFinite(Number(order)) ? Number(order) : 100 });
    emitChange('registerGroup', groupId);
    return groupId;
  }

  for (const group of initialGroups) groupsById.set(group.id, { ...group });

  function buildRecord(groupId, spec, parentId = null) {
    const itemId = String(spec?.id || '').trim();
    if (!itemId) throw new Error('FtEditorMenuRegistry.registerItem: missing non-empty id');
    const children = Array.isArray(spec.children) && spec.children.length > 0
      ? spec.children.map((ch) => buildRecord(groupId, ch, itemId))
      : null;
    const rec = {
      id: itemId, groupId, parentId,
      label: String(spec.label || itemId),
      shortcut: String(spec.shortcut || ''),
      order: Number.isFinite(Number(spec.order)) ? Number(spec.order) : 100,
      sequence: insertSequence++,
      checked: typeof spec.checked === 'boolean' ? spec.checked : null,
      enabled: Boolean(spec.enabled ?? true),
      separatorBefore: Boolean(spec.separatorBefore),
      onAction: typeof spec.onAction === 'function' ? spec.onAction : null,
      getChecked: typeof spec.getChecked === 'function' ? spec.getChecked : null,
      getLabel: typeof spec.getLabel === 'function' ? spec.getLabel : null,
      getEnabled: typeof spec.getEnabled === 'function' ? spec.getEnabled : null,
      children,
    };
    allNodesById.set(itemId, rec);
    return rec;
  }

  function removeSubtreeIndex(rec) {
    if (!rec) return;
    allNodesById.delete(rec.id);
    if (rec.children) for (const ch of rec.children) removeSubtreeIndex(ch);
  }

  function registerItem(groupId, spec = {}) {
    const normalizedGroupId = String(groupId || '').trim();
    if (!groupsById.has(normalizedGroupId)) {
      throw new Error(`FtEditorMenuRegistry.registerItem: unknown group "${normalizedGroupId}"`);
    }
    const prev = itemsById.get(String(spec?.id || '').trim());
    if (prev) removeSubtreeIndex(prev);
    const record = buildRecord(normalizedGroupId, spec, null);
    itemsById.set(record.id, record);
    emitChange('registerItem', record.id);
    return record.id;
  }

  function unregisterItem(itemId) {
    const key = String(itemId || '');
    const existing = itemsById.get(key);
    const removed = itemsById.delete(key);
    if (removed) {
      removeSubtreeIndex(existing);
      emitChange('unregisterItem', key);
    }
    return removed;
  }

  function setItemChecked(itemId, isChecked) {
    const item = allNodesById.get(String(itemId || ''));
    if (!item) return false;
    item.checked = typeof isChecked === 'boolean' ? isChecked : null;
    emitChange('setItemChecked', item.id);
    return true;
  }

  function setItemEnabled(itemId, isEnabled) {
    const item = allNodesById.get(String(itemId || ''));
    if (!item) return false;
    item.enabled = Boolean(isEnabled);
    emitChange('setItemEnabled', item.id);
    return true;
  }

  function triggerItem(itemId) {
    const item = allNodesById.get(String(itemId || ''));
    const isEnabled = item ? (item.getEnabled ? Boolean(item.getEnabled()) : item.enabled) : false;
    if (!item || !isEnabled) return false;
    const currentChecked = item.getChecked ? Boolean(item.getChecked()) : item.checked;
    item.onAction?.({ id: item.id, checked: currentChecked, parentId: item.parentId });
    emitChange('triggerItem', item.id);
    return true;
  }

  function snapshotNode(item) {
    const children = item.children
      ? [...item.children].sort((a, b) => (a.order - b.order) || (a.sequence - b.sequence)).map(snapshotNode)
      : [];
    return {
      id: item.id, groupId: item.groupId, parentId: item.parentId,
      label: item.getLabel ? String(item.getLabel()) : item.label,
      shortcut: item.shortcut,
      checked: item.getChecked ? Boolean(item.getChecked()) : item.checked,
      enabled: item.getEnabled ? Boolean(item.getEnabled()) : item.enabled,
      separatorBefore: item.separatorBefore,
      children,
    };
  }

  function listMenus() {
    const orderedGroups = [...groupsById.values()].sort((left, right) => left.order - right.order);
    return orderedGroups.map((group) => {
      const groupItems = [...itemsById.values()]
        .filter((item) => item.groupId === group.id)
        .sort((left, right) => (left.order - right.order) || (left.sequence - right.sequence))
        .map(snapshotNode);
      return { id: group.id, label: group.label, order: group.order, items: groupItems };
    });
  }

  return {
    registerGroup, registerItem, unregisterItem, setItemChecked, setItemEnabled, triggerItem,
    getItem: (itemId) => allNodesById.get(String(itemId || '')) || null,
    listMenus,
    onChange(listener) {
      if (typeof listener === 'function') changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    clear() { itemsById.clear(); allNodesById.clear(); changeListeners.clear(); },
  };
}
