// FolderOutlinerState.js — UE 风格零 Transform 虚拟文件夹大纲（Folder Outliner）。
// 核心架构契约：
//   1. Folder 仅为纯逻辑分组容器（Buildings/Props/Lights/NPCs/Audio/Volumes 等），绝不参与 3D Transform 矩阵继承！
//      将实体移入/移出/重排任意 Folder，绝对不会改变该实体的 localMatrix / worldMatrix / position / rotation / scale。
//   2. 与真实空间父子关系（parentEntityId）彻底解耦。
//   3. 支持搜索过滤、按类型筛选、可见性（眼睛，父文件夹隐藏级联生效）、锁定（防误选）、展开/折叠与 *.scene.json 完整持久化。

export const DEFAULT_UE_FOLDER_PRESETS = Object.freeze([
  'Buildings',
  'Props',
  'Lights',
  'NPCs',
  'Audio',
  'Volumes',
]);

function cloneTransform(t) {
  return {
    position: [Number(t?.position?.[0] ?? 0), Number(t?.position?.[1] ?? 0), Number(t?.position?.[2] ?? 0)],
    rotation: [Number(t?.rotation?.[0] ?? 0), Number(t?.rotation?.[1] ?? 0), Number(t?.rotation?.[2] ?? 0)],
    scale: [Number(t?.scale?.[0] ?? 1), Number(t?.scale?.[1] ?? 1), Number(t?.scale?.[2] ?? 1)],
  };
}

/**
 * 创建 UE 风格零 Transform 虚拟文件夹大纲状态机。
 */
export function createFolderOutlinerState({ initialFolders = null, initialEntities = [] } = {}) {
  const folders = new Map();
  const entities = new Map();
  let folderSeq = 0;

  let searchQuery = '';
  let typeFilter = 'all';

  function createFolder({ id = null, name = 'NewFolder', parentFolderId = null, visible = true, locked = false, expanded = true } = {}) {
    const fid = id ? String(id) : `folder_${++folderSeq}`;
    if (parentFolderId && !folders.has(parentFolderId)) {
      throw new Error(`父文件夹不存在: ${parentFolderId}`);
    }
    const node = {
      id: fid,
      kind: 'folder',
      name: String(name || 'Folder'),
      parentFolderId: parentFolderId ? String(parentFolderId) : null,
      visible: visible !== false,
      locked: Boolean(locked),
      expanded: expanded !== false,
      // 显式标明：零 Transform，不参与场景矩阵
      affectsTransform: false,
    };
    folders.set(fid, node);
    return node;
  }

  function ensureDefaultFolders() {
    for (const presetName of DEFAULT_UE_FOLDER_PRESETS) {
      const id = `folder_${presetName.toLowerCase()}`;
      if (!folders.has(id)) {
        createFolder({ id, name: presetName, parentFolderId: null, visible: true, locked: false, expanded: true });
      }
    }
  }

  if (Array.isArray(initialFolders)) {
    for (const f of initialFolders) createFolder(f);
  } else {
    ensureDefaultFolders();
  }

  function registerEntity(spec) {
    if (!spec || !spec.id) throw new Error('registerEntity 需要有效的 id');
    const id = String(spec.id);
    const folderId = spec.folderId && folders.has(spec.folderId) ? String(spec.folderId) : null;
    const entry = {
      id,
      kind: 'entity',
      name: String(spec.name || id),
      type: String(spec.type || 'prop'),
      sceneId: String(spec.sceneId || 'default'),
      folderId,
      parentEntityId: spec.parentEntityId ? String(spec.parentEntityId) : null,
      visible: spec.visible !== false,
      locked: Boolean(spec.locked),
      transform: cloneTransform(spec.transform),
      components: spec.components ? JSON.parse(JSON.stringify(spec.components)) : {},
      prefabId: spec.prefabId ?? null,
      animationClipId: spec.animationClipId ?? null,
      storyId: spec.storyId ?? null,
    };
    entities.set(id, entry);
    return entry;
  }

  for (const e of initialEntities) registerEntity(e);

  function removeEntity(entityId) {
    return entities.delete(String(entityId));
  }

  function removeFolder(folderId, { moveChildrenToParent = true } = {}) {
    const f = folders.get(String(folderId));
    if (!f) return false;
    const targetParent = moveChildrenToParent ? f.parentFolderId : null;
    for (const childF of folders.values()) {
      if (childF.parentFolderId === f.id) childF.parentFolderId = targetParent;
    }
    for (const ent of entities.values()) {
      if (ent.folderId === f.id) ent.folderId = targetParent;
    }
    return folders.delete(f.id);
  }

  /**
   * 移动实体进出虚拟文件夹：严格保证 100% 不触碰实体 transform / parentEntityId！
   */
  function moveEntityToFolder(entityId, targetFolderId = null) {
    const ent = entities.get(String(entityId));
    if (!ent) throw new Error(`实体不存在: ${entityId}`);
    if (targetFolderId !== null && !folders.has(String(targetFolderId))) {
      throw new Error(`目标文件夹不存在: ${targetFolderId}`);
    }
    ent.folderId = targetFolderId !== null ? String(targetFolderId) : null;
    return ent;
  }

  function isFolderEffectivelyVisible(folderId) {
    let cur = folderId ? folders.get(folderId) : null;
    const guard = new Set();
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      if (!cur.visible) return false;
      cur = cur.parentFolderId ? folders.get(cur.parentFolderId) : null;
    }
    return true;
  }

  function isFolderEffectivelyLocked(folderId) {
    let cur = folderId ? folders.get(folderId) : null;
    const guard = new Set();
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      if (cur.locked) return true;
      cur = cur.parentFolderId ? folders.get(cur.parentFolderId) : null;
    }
    return false;
  }

  function isEntityEffectivelyVisible(entityId) {
    const ent = entities.get(String(entityId));
    if (!ent || !ent.visible) return false;
    return isFolderEffectivelyVisible(ent.folderId);
  }

  function isEntityEffectivelyLocked(entityId) {
    const ent = entities.get(String(entityId));
    if (!ent) return true;
    if (ent.locked) return true;
    return isFolderEffectivelyLocked(ent.folderId);
  }

  function canSelectEntity(entityId) {
    const ent = entities.get(String(entityId));
    if (!ent) return false;
    return !isEntityEffectivelyLocked(entityId) && isEntityEffectivelyVisible(entityId);
  }

  function setFolderVisible(folderId, visible) {
    const f = folders.get(String(folderId));
    if (f) f.visible = Boolean(visible);
  }

  function setFolderLocked(folderId, locked) {
    const f = folders.get(String(folderId));
    if (f) f.locked = Boolean(locked);
  }

  function setFolderExpanded(folderId, expanded) {
    const f = folders.get(String(folderId));
    if (f) f.expanded = Boolean(expanded);
  }

  function setEntityVisible(entityId, visible) {
    const e = entities.get(String(entityId));
    if (e) e.visible = Boolean(visible);
  }

  function setEntityLocked(entityId, locked) {
    const e = entities.get(String(entityId));
    if (e) e.locked = Boolean(locked);
  }

  function setFilter({ search, type } = {}) {
    if (search !== undefined) searchQuery = String(search || '').trim().toLowerCase();
    if (type !== undefined) typeFilter = String(type || 'all').trim().toLowerCase();
  }

  function matchesEntityFilter(ent) {
    if (typeFilter && typeFilter !== 'all' && ent.type.toLowerCase() !== typeFilter) return false;
    if (searchQuery) {
      const hay = `${ent.name} ${ent.id} ${ent.type} ${ent.sceneId}`.toLowerCase();
      if (!hay.includes(searchQuery)) return false;
    }
    return true;
  }

  /**
   * 扁平化输出用于 UI 渲染的树状行列表（自动尊重展开/折叠、搜索与类型过滤）。
   */
  function getFlattenedRows() {
    const rows = [];
    const filterActive = Boolean(searchQuery || (typeFilter && typeFilter !== 'all'));

    const collectFolder = (parentId, depth) => {
      for (const f of folders.values()) {
        if (f.parentFolderId !== parentId) continue;
        const childEntities = [];
        for (const ent of entities.values()) {
          if (ent.folderId === f.id && matchesEntityFilter(ent)) childEntities.push(ent);
        }
        const subFolders = [...folders.values()].filter((sf) => sf.parentFolderId === f.id);
        if (filterActive && childEntities.length === 0 && subFolders.length === 0) continue;

        rows.push({
          rowKind: 'folder',
          depth,
          id: f.id,
          name: f.name,
          visible: f.visible,
          effectiveVisible: isFolderEffectivelyVisible(f.id),
          locked: f.locked,
          effectiveLocked: isFolderEffectivelyLocked(f.id),
          expanded: filterActive ? true : f.expanded,
          childCount: childEntities.length,
        });

        if (filterActive || f.expanded) {
          collectFolder(f.id, depth + 1);
          for (const ent of childEntities) {
            rows.push({
              rowKind: 'entity',
              depth: depth + 1,
              id: ent.id,
              name: ent.name,
              type: ent.type,
              sceneId: ent.sceneId,
              folderId: ent.folderId,
              visible: ent.visible,
              effectiveVisible: isEntityEffectivelyVisible(ent.id),
              locked: ent.locked,
              effectiveLocked: isEntityEffectivelyLocked(ent.id),
            });
          }
        }
      }
    };

    collectFolder(null, 0);

    // 未归属任何文件夹的顶层实体
    for (const ent of entities.values()) {
      if (ent.folderId !== null) continue;
      if (!matchesEntityFilter(ent)) continue;
      rows.push({
        rowKind: 'entity',
        depth: 0,
        id: ent.id,
        name: ent.name,
        type: ent.type,
        sceneId: ent.sceneId,
        folderId: null,
        visible: ent.visible,
        effectiveVisible: isEntityEffectivelyVisible(ent.id),
        locked: ent.locked,
        effectiveLocked: isEntityEffectivelyLocked(ent.id),
      });
    }

    return rows;
  }

  function serializeForScene(sceneId = null) {
    const outFolders = [...folders.values()].map((f) => ({
      id: f.id,
      name: f.name,
      parentFolderId: f.parentFolderId,
      visible: f.visible,
      locked: f.locked,
      expanded: f.expanded,
    }));
    const outEntities = [...entities.values()]
      .filter((e) => !sceneId || e.sceneId === sceneId)
      .map((e) => ({
        id: e.id,
        name: e.name,
        type: e.type,
        sceneId: e.sceneId,
        folderId: e.folderId,
        parentEntityId: e.parentEntityId,
        visible: e.visible,
        locked: e.locked,
        transform: cloneTransform(e.transform),
        prefabId: e.prefabId,
        animationClipId: e.animationClipId,
        storyId: e.storyId,
        components: JSON.parse(JSON.stringify(e.components)),
      }));
    return { folders: outFolders, entities: outEntities };
  }

  function loadFromSceneData(sceneData = {}) {
    if (Array.isArray(sceneData.folders)) {
      for (const f of sceneData.folders) {
        if (!folders.has(f.id)) createFolder(f);
      }
    }
    if (Array.isArray(sceneData.entities)) {
      for (const e of sceneData.entities) registerEntity(e);
    }
  }

  return {
    folders,
    entities,
    createFolder,
    removeFolder,
    registerEntity,
    removeEntity,
    moveEntityToFolder,
    isFolderEffectivelyVisible,
    isFolderEffectivelyLocked,
    isEntityEffectivelyVisible,
    isEntityEffectivelyLocked,
    canSelectEntity,
    setFolderVisible,
    setFolderLocked,
    setFolderExpanded,
    setEntityVisible,
    setEntityLocked,
    setFilter,
    getFlattenedRows,
    serializeForScene,
    loadFromSceneData,
  };
}
