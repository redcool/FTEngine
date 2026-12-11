// MultiSceneWorldManager.js — 语义 + Chunk 混合多场景架构（world.manifest.json + FP64 精确世界坐标）。
// 核心能力：
//   1. 解析与管理 world.manifest.json：同时声明共享底座场景（terrain/lighting）、语义子场景（village_core/dungeon_east）与空间 Chunk（chunk_x_z）。
//   2. 支持多场景同时加载、单独显隐、切换当前激活编辑场景（Active Scene），新放置物体自动归属激活场景并支持按场景独立保存。
//   3. 全部世界坐标以 IEEE-754 FP64（JS 原生双精度 number）精确存储，并提供 Floating Origin 渲染空间投影，彻底消除大世界尺寸限制与抖动。

export const SUB_SCENE_KINDS = Object.freeze({
  BASE: 'base',
  SEMANTIC: 'semantic',
  CHUNK: 'chunk',
});

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function cloneEntityFp64(e, sceneId) {
  const pos = e.transform?.position || [0, 0, 0];
  const rot = e.transform?.rotation || [0, 0, 0];
  const scl = e.transform?.scale || [1, 1, 1];
  return {
    id: String(e.id),
    name: String(e.name || e.id),
    type: String(e.type || 'prop'),
    sceneId: String(sceneId),
    folderId: e.folderId ?? null,
    parentEntityId: e.parentEntityId ?? null,
    visible: e.visible !== false,
    locked: Boolean(e.locked),
    prefabId: e.prefabId ?? null,
    animationClipId: e.animationClipId ?? null,
    storyId: e.storyId ?? null,
    // IEEE-754 FP64 精确存储
    transform: {
      position: [sanitizeFinite(pos[0], 0), sanitizeFinite(pos[1], 0), sanitizeFinite(pos[2], 0)],
      rotation: [sanitizeFinite(rot[0], 0), sanitizeFinite(rot[1], 0), sanitizeFinite(rot[2], 0)],
      scale: [sanitizeFinite(scl[0], 1), sanitizeFinite(scl[1], 1), sanitizeFinite(scl[2], 1)],
    },
    components: e.components ? JSON.parse(JSON.stringify(e.components)) : {},
  };
}

/**
 * 校验 world.manifest.json 结构。
 */
export function validateWorldManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['manifest 必须为对象'] };
  }
  if (typeof manifest.worldId !== 'string' || !manifest.worldId.trim()) {
    errors.push('缺少有效 worldId');
  }
  if (!Array.isArray(manifest.subScenes) || manifest.subScenes.length === 0) {
    errors.push('subScenes 必须为非空数组');
  } else {
    const seen = new Set();
    for (let i = 0; i < manifest.subScenes.length; i += 1) {
      const s = manifest.subScenes[i];
      if (!s || typeof s.id !== 'string' || !s.id.trim()) {
        errors.push(`subScenes[${i}] 缺少 id`);
        continue;
      }
      if (seen.has(s.id)) errors.push(`重复的子场景 id: ${s.id}`);
      seen.add(s.id);
      if (typeof s.path !== 'string' || !s.path.endsWith('.scene.json')) {
        errors.push(`subScenes[${i}] path 必须以 .scene.json 结尾`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * 将 FP64 世界坐标重定位到当前渲染原点（Floating Origin），供 Three.js FP32 顶点/矩阵安全渲染。
 */
export function projectFp64ToRenderSpace(worldPos, floatingOrigin = { x: 0, y: 0, z: 0 }) {
  const ox = sanitizeFinite(floatingOrigin.x ?? floatingOrigin[0], 0);
  const oy = sanitizeFinite(floatingOrigin.y ?? floatingOrigin[1], 0);
  const oz = sanitizeFinite(floatingOrigin.z ?? floatingOrigin[2], 0);
  const wx = sanitizeFinite(worldPos.x ?? worldPos[0], 0);
  const wy = sanitizeFinite(worldPos.y ?? worldPos[1], 0);
  const wz = sanitizeFinite(worldPos.z ?? worldPos[2], 0);
  return [wx - ox, wy - oy, wz - oz];
}

/**
 * 创建多场景世界管理器（支持 world.manifest.json、语义+Chunk 混合加载、独立显隐、Active Scene 切换与独立保存）。
 */
export function createMultiSceneWorldManager({ manifest = null } = {}) {
  let worldManifest = null;
  const loadedScenes = new Map(); // sceneId -> { meta, visible, dirty, folders, entities: Map<id, entity> }
  let activeSceneId = null;
  const floatingOrigin = { x: 0, y: 0, z: 0 };

  function loadManifest(rawManifest, sceneDataLookup = {}) {
    const check = validateWorldManifest(rawManifest);
    if (!check.valid) {
      throw new Error(`world.manifest.json 校验失败: ${check.errors.join('; ')}`);
    }
    worldManifest = {
      version: Math.max(1, Math.floor(sanitizeFinite(rawManifest.version, 1))),
      worldId: rawManifest.worldId.trim(),
      name: String(rawManifest.name || rawManifest.worldId),
      chunkSizeMeters: Math.max(32, sanitizeFinite(rawManifest.chunkSizeMeters, 200)),
      subScenes: rawManifest.subScenes.map((s) => ({
        id: s.id.trim(),
        name: String(s.name || s.id),
        kind: Object.values(SUB_SCENE_KINDS).includes(s.kind) ? s.kind : SUB_SCENE_KINDS.SEMANTIC,
        path: s.path.trim(),
        chunkCoord: Array.isArray(s.chunkCoord) ? [Number(s.chunkCoord[0]) || 0, Number(s.chunkCoord[1]) || 0] : null,
        activeByDefault: s.activeByDefault !== false,
      })),
    };

    loadedScenes.clear();
    activeSceneId = null;

    for (const meta of worldManifest.subScenes) {
      if (meta.activeByDefault || sceneDataLookup[meta.id]) {
        mountSubScene(meta, sceneDataLookup[meta.id] || {});
      }
    }
    if (!activeSceneId && loadedScenes.size > 0) {
      activeSceneId = loadedScenes.keys().next().value;
    }
    return getWorldSummary();
  }

  function mountSubScene(meta, sceneData = {}) {
    const entityMap = new Map();
    const rawEntities = Array.isArray(sceneData.entities) ? sceneData.entities : [];
    for (const e of rawEntities) {
      const cloned = cloneEntityFp64(e, meta.id);
      entityMap.set(cloned.id, cloned);
    }
    const folders = Array.isArray(sceneData.folders)
      ? sceneData.folders.map((f) => ({ ...f }))
      : [];
    loadedScenes.set(meta.id, {
      meta: { ...meta },
      visible: true,
      dirty: false,
      folders,
      entities: entityMap,
    });
    if (!activeSceneId) activeSceneId = meta.id;
    return loadedScenes.get(meta.id);
  }

  function unloadSubScene(sceneId) {
    const id = String(sceneId);
    const deleted = loadedScenes.delete(id);
    if (activeSceneId === id) {
      activeSceneId = loadedScenes.size > 0 ? loadedScenes.keys().next().value : null;
    }
    return deleted;
  }

  function setActiveScene(sceneId) {
    const id = String(sceneId);
    if (!loadedScenes.has(id)) {
      throw new Error(`无法激活未加载的子场景: ${id}`);
    }
    activeSceneId = id;
    return activeSceneId;
  }

  function setSceneVisible(sceneId, visible) {
    const sc = loadedScenes.get(String(sceneId));
    if (sc) sc.visible = Boolean(visible);
  }

  /**
   * 在当前激活场景放置实体（自动归属 activeSceneId，保持 IEEE-754 FP64 世界坐标）。
   */
  function addEntityToActiveScene(entitySpec) {
    if (!activeSceneId || !loadedScenes.has(activeSceneId)) {
      throw new Error('没有已激活的子场景，无法放置实体');
    }
    const sc = loadedScenes.get(activeSceneId);
    const ent = cloneEntityFp64(entitySpec, activeSceneId);
    sc.entities.set(ent.id, ent);
    sc.dirty = true;
    return ent;
  }

  function updateEntity(entityId, patch = {}) {
    const found = findEntity(entityId);
    if (!found) return null;
    const { entity, scene } = found;
    if (patch.name !== undefined) entity.name = String(patch.name);
    if (patch.folderId !== undefined) entity.folderId = patch.folderId;
    if (patch.visible !== undefined) entity.visible = Boolean(patch.visible);
    if (patch.locked !== undefined) entity.locked = Boolean(patch.locked);
    if (patch.transform) {
      if (Array.isArray(patch.transform.position)) {
        entity.transform.position = [
          sanitizeFinite(patch.transform.position[0], entity.transform.position[0]),
          sanitizeFinite(patch.transform.position[1], entity.transform.position[1]),
          sanitizeFinite(patch.transform.position[2], entity.transform.position[2]),
        ];
      }
      if (Array.isArray(patch.transform.rotation)) {
        entity.transform.rotation = [
          sanitizeFinite(patch.transform.rotation[0], entity.transform.rotation[0]),
          sanitizeFinite(patch.transform.rotation[1], entity.transform.rotation[1]),
          sanitizeFinite(patch.transform.rotation[2], entity.transform.rotation[2]),
        ];
      }
      if (Array.isArray(patch.transform.scale)) {
        entity.transform.scale = [
          sanitizeFinite(patch.transform.scale[0], entity.transform.scale[0]),
          sanitizeFinite(patch.transform.scale[1], entity.transform.scale[1]),
          sanitizeFinite(patch.transform.scale[2], entity.transform.scale[2]),
        ];
      }
    }
    if (patch.components && typeof patch.components === 'object') {
      entity.components = {
        ...entity.components,
        ...JSON.parse(JSON.stringify(patch.components)),
      };
    }
    scene.dirty = true;
    return entity;
  }

  function findEntity(entityId) {
    const id = String(entityId);
    for (const scene of loadedScenes.values()) {
      if (scene.entities.has(id)) {
        return { entity: scene.entities.get(id), scene };
      }
    }
    return null;
  }

  function getAllEntities({ onlyVisibleScenes = false } = {}) {
    const out = [];
    for (const sc of loadedScenes.values()) {
      if (onlyVisibleScenes && !sc.visible) continue;
      for (const ent of sc.entities.values()) out.push(ent);
    }
    return out;
  }

  function setFloatingOrigin(x, y, z) {
    floatingOrigin.x = sanitizeFinite(x, 0);
    floatingOrigin.y = sanitizeFinite(y, 0);
    floatingOrigin.z = sanitizeFinite(z, 0);
  }

  function getEntityRenderPosition(entityId) {
    const found = findEntity(entityId);
    if (!found) return null;
    return projectFp64ToRenderSpace(found.entity.transform.position, floatingOrigin);
  }

  /**
   * 按子场景独立导出标准 *.scene.json 对象（不影响其他子场景）。
   */
  function exportSceneObject(sceneId, externalFolders = null) {
    const sc = loadedScenes.get(String(sceneId));
    if (!sc) throw new Error(`子场景未加载: ${sceneId}`);
    return {
      schemaVersion: 2,
      sceneId: sc.meta.id,
      name: sc.meta.name,
      kind: sc.meta.kind,
      path: sc.meta.path,
      coordinatePrecision: 'IEEE-754-FP64',
      folders: Array.isArray(externalFolders) ? externalFolders : sc.folders,
      entities: [...sc.entities.values()].map((e) => cloneEntityFp64(e, sc.meta.id)),
    };
  }

  function markSceneSaved(sceneId) {
    const sc = loadedScenes.get(String(sceneId));
    if (sc) sc.dirty = false;
  }

  function getWorldSummary() {
    const scenes = [...loadedScenes.values()].map((sc) => ({
      id: sc.meta.id,
      name: sc.meta.name,
      kind: sc.meta.kind,
      path: sc.meta.path,
      visible: sc.visible,
      dirty: sc.dirty,
      isActive: sc.meta.id === activeSceneId,
      entityCount: sc.entities.size,
    }));
    return {
      worldId: worldManifest?.worldId || null,
      chunkSizeMeters: worldManifest?.chunkSizeMeters || 200,
      activeSceneId,
      floatingOrigin: { ...floatingOrigin },
      loadedSceneCount: scenes.length,
      totalEntityCount: scenes.reduce((acc, s) => acc + s.entityCount, 0),
      scenes,
    };
  }

  if (manifest) {
    loadManifest(manifest);
  }

  return {
    get manifest() {
      return worldManifest;
    },
    get activeSceneId() {
      return activeSceneId;
    },
    loadedScenes,
    loadManifest,
    mountSubScene,
    unloadSubScene,
    setActiveScene,
    setSceneVisible,
    addEntityToActiveScene,
    updateEntity,
    findEntity,
    getAllEntities,
    setFloatingOrigin,
    getEntityRenderPosition,
    exportSceneObject,
    markSceneSaved,
    getWorldSummary,
  };
}
