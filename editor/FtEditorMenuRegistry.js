// FtEditorMenuRegistry.js — FTEditor 顶层菜单栏数据注册中心（零 DOM / 零 Three.js / KISS 单一职责 · <=145L）。
// 统一管理 5 大简洁顶级菜单（文件 / 场景 / 渲染 / 工具 / 视图），任意编辑器面板或项目工具只需 1 行注册即可零耦合接入顶部 FT 菜单栏。

export const DEFAULT_EDITOR_MENU_GROUPS = Object.freeze([
  Object.freeze({ id: 'file', label: '文件', order: 10 }),
  Object.freeze({ id: 'scene', label: '场景', order: 20 }),
  Object.freeze({ id: 'rendering', label: '渲染', order: 30 }),
  Object.freeze({ id: 'tools', label: '工具', order: 40 }),
  Object.freeze({ id: 'view', label: '视图', order: 50 }),
]);

/** 创建 FTEditor 菜单项注册表（支持动态增删、勾选态同步、禁用态与变更订阅）。 */
export function createFtEditorMenuRegistry({ initialGroups = DEFAULT_EDITOR_MENU_GROUPS } = {}) {
  const groupsById = new Map();
  const itemsById = new Map();
  const changeListeners = new Set();
  let insertSequence = 0;

  function emitChange(reason, targetId = null) {
    const snapshot = listMenus();
    for (const listener of changeListeners) {
      listener({ reason, targetId, menus: snapshot });
    }
  }

  function registerGroup({ id, label, order = 100 } = {}) {
    const groupId = String(id || '').trim();
    if (!groupId) throw new Error('FtEditorMenuRegistry.registerGroup: missing non-empty id');
    groupsById.set(groupId, {
      id: groupId,
      label: String(label || groupId),
      order: Number.isFinite(Number(order)) ? Number(order) : 100,
    });
    emitChange('registerGroup', groupId);
    return groupId;
  }

  for (const group of initialGroups) {
    groupsById.set(group.id, { ...group });
  }

  function registerItem(groupId, {
    id,
    label,
    shortcut = '',
    order = 100,
    checked = null,
    enabled = true,
    separatorBefore = false,
    onAction = null,
    getChecked = null,
    getLabel = null,
    getEnabled = null,
  } = {}) {
    const normalizedGroupId = String(groupId || '').trim();
    const itemId = String(id || '').trim();
    if (!groupsById.has(normalizedGroupId)) {
      throw new Error(`FtEditorMenuRegistry.registerItem: unknown group "${normalizedGroupId}"`);
    }
    if (!itemId) throw new Error('FtEditorMenuRegistry.registerItem: missing non-empty id');
    const record = {
      id: itemId,
      groupId: normalizedGroupId,
      label: String(label || itemId),
      shortcut: String(shortcut || ''),
      order: Number.isFinite(Number(order)) ? Number(order) : 100,
      sequence: insertSequence++,
      checked: typeof checked === 'boolean' ? checked : null,
      enabled: Boolean(enabled),
      separatorBefore: Boolean(separatorBefore),
      onAction: typeof onAction === 'function' ? onAction : null,
      getChecked: typeof getChecked === 'function' ? getChecked : null,
      getLabel: typeof getLabel === 'function' ? getLabel : null,
      getEnabled: typeof getEnabled === 'function' ? getEnabled : null,
    };
    itemsById.set(itemId, record);
    emitChange('registerItem', itemId);
    return itemId;
  }

  function unregisterItem(itemId) {
    const removed = itemsById.delete(String(itemId || ''));
    if (removed) emitChange('unregisterItem', String(itemId));
    return removed;
  }

  function setItemChecked(itemId, isChecked) {
    const item = itemsById.get(String(itemId || ''));
    if (!item) return false;
    item.checked = typeof isChecked === 'boolean' ? isChecked : null;
    emitChange('setItemChecked', item.id);
    return true;
  }

  function setItemEnabled(itemId, isEnabled) {
    const item = itemsById.get(String(itemId || ''));
    if (!item) return false;
    item.enabled = Boolean(isEnabled);
    emitChange('setItemEnabled', item.id);
    return true;
  }

  function triggerItem(itemId) {
    const item = itemsById.get(String(itemId || ''));
    const isEnabled = item ? (item.getEnabled ? Boolean(item.getEnabled()) : item.enabled) : false;
    if (!item || !isEnabled) return false;
    const currentChecked = item.getChecked ? Boolean(item.getChecked()) : item.checked;
    item.onAction?.({ id: item.id, checked: currentChecked });
    emitChange('triggerItem', item.id);
    return true;
  }

  function listMenus() {
    const orderedGroups = [...groupsById.values()].sort((left, right) => left.order - right.order);
    return orderedGroups.map((group) => {
      const groupItems = [...itemsById.values()]
        .filter((item) => item.groupId === group.id)
        .sort((left, right) => (left.order - right.order) || (left.sequence - right.sequence))
        .map((item) => ({
          id: item.id,
          groupId: item.groupId,
          label: item.getLabel ? String(item.getLabel()) : item.label,
          shortcut: item.shortcut,
          checked: item.getChecked ? Boolean(item.getChecked()) : item.checked,
          enabled: item.getEnabled ? Boolean(item.getEnabled()) : item.enabled,
          separatorBefore: item.separatorBefore,
        }));
      return { id: group.id, label: group.label, order: group.order, items: groupItems };
    });
  }

  return {
    registerGroup,
    registerItem,
    unregisterItem,
    setItemChecked,
    setItemEnabled,
    triggerItem,
    getItem: (itemId) => itemsById.get(String(itemId || '')) || null,
    listMenus,
    onChange(listener) {
      if (typeof listener === 'function') changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    clear() {
      itemsById.clear();
      changeListeners.clear();
    },
  };
}
