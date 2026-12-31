// FtSceneSerializer.js — FtSceneDocument v1 100% 纯 JSON 双向无损序列化 + 两阶段跨对象 UUID 解析 + SchemaMigration（L0 <=230L）。

import { cloneFieldValue, normalizeGameplayTags } from './FtComponentSchema.js';
import { FtDataComponent } from './FtComponentRegistry.js';
import { SceneGraphWorld } from './SceneGraphWorld.js';

export const FT_SCENE_DOCUMENT_VERSION = 1;

/** 创建场景文档版本迁移注册表（支持从旧 schemaVersion 逐步无损升级）。 */
export function createFtSceneMigrationRegistry() {
  const migrations = new Map();
  return {
    registerMigration(fromVersion, migrateFn) {
      const v = Math.trunc(Number(fromVersion));
      if (!Number.isFinite(v) || v < 0 || typeof migrateFn !== 'function') {
        throw new Error('registerMigration: 需要非负整数 fromVersion 与 migrateFn');
      }
      migrations.set(v, migrateFn);
    },
    migrateDocument(doc) {
      let cur = cloneFieldValue(doc);
      const parseVer = (raw, fallback) => {
        const n = Number(raw);
        return raw !== null && raw !== undefined && raw !== '' && typeof raw !== 'boolean' && Number.isFinite(n)
          ? Math.trunc(n)
          : fallback;
      };
      let ver = parseVer(cur?.schemaVersion, 1);
      let guard = 0;
      while (ver < FT_SCENE_DOCUMENT_VERSION && migrations.has(ver) && guard < 32) {
        cur = migrations.get(ver)(cur);
        ver = parseVer(cur?.schemaVersion, ver + 1);
        guard += 1;
      }
      cur.schemaVersion = ver;
      return cur;
    },
  };
}

function serializeTransform(tf) {
  const p = tf.localPosition;
  const r = tf.localRotation;
  const s = tf.localScale;
  return {
    position: [p[0], p[1], p[2]],
    rotation: [r[0], r[1], r[2], r[3]],
    scale: [s[0], s[1], s[2]],
  };
}

function serializeSingleObject(go, { registry = null, parentIdOverride = undefined } = {}) {
  const parentId = parentIdOverride !== undefined
    ? parentIdOverride
    : (go.transform.parent?.gameObject ? go.transform.parent.gameObject.id : null);
  const components = [];
  for (let i = 0; i < go.components.length; i += 1) {
    const comp = go.components[i];
    if (!comp || comp.isDestroyed) continue;
    if (registry && typeof registry.serializeComponent === 'function') {
      components.push(registry.serializeComponent(comp));
    } else {
      const props = typeof comp.serializeProps === 'function' ? comp.serializeProps() : cloneFieldValue(comp.props || {});
      components.push({ type: comp.componentType, enabled: Boolean(comp.enabled), props });
    }
  }
  return {
    id: go.id,
    name: go.name,
    parentId,
    activeSelf: Boolean(go.activeSelf),
    tag: go.tag,
    tags: go.tags,
    layer: go.layer,
    isStatic: Boolean(go.isStatic),
    editorFolderPath: go.editorFolderPath || '',
    ...(go.editorLocked ? { editorLocked: true } : {}),
    transform: serializeTransform(go.transform),
    prefabLink: go.prefabLink ? cloneFieldValue(go.prefabLink) : null,
    components,
  };
}

/** 按拓扑顺序（父先于子）序列化单个 FtGameObject 及其整棵子树为纯 JSON 数组。 */
export function serializeGameObjectSubtree(rootGo, { registry = null, includeRootParentId = true } = {}) {
  const out = [];
  const visit = (go, isRoot) => {
    if (!go || go.isDestroyed) return;
    out.push(serializeSingleObject(go, { registry, parentIdOverride: isRoot && !includeRootParentId ? null : undefined }));
    const children = go.transform.children;
    for (let i = 0; i < children.length; i += 1) {
      if (children[i].gameObject) visit(children[i].gameObject, false);
    }
  };
  visit(rootGo, true);
  return out;
}

/** 两阶段无损恢复序列化对象子树至 world（Phase A 建全树与 UUID；Phase B 挂组件保任意跨对象 objectRef 解析）。 */
export function restoreSubtreeIntoWorld(world, serializedObjects = [], { registry = null, parentIdOverride = undefined } = {}) {
  const list = Array.isArray(serializedObjects) ? serializedObjects : [];
  const created = [];
  const byId = new Map();

  // Phase A：创建全部 FtGameObject、恢复 Transform 与基础元数据
  for (let i = 0; i < list.length; i += 1) {
    const rec = list[i];
    if (!rec || !rec.id) continue;
    const tf = rec.transform || {};
    const go = world.createGameObject({
      id: String(rec.id),
      name: String(rec.name ?? rec.id),
      activeSelf: rec.activeSelf !== false,
      tag: String(rec.tag || 'Untagged'),
      tags: normalizeGameplayTags(rec.tags),
      layer: Number.isFinite(Number(rec.layer)) ? Math.max(0, Math.min(31, Math.trunc(Number(rec.layer)))) : 0,
      isStatic: Boolean(rec.isStatic),
      editorFolderPath: String(rec.editorFolderPath || ''),
      editorLocked: Boolean(rec.editorLocked),
      prefabLink: rec.prefabLink ? cloneFieldValue(rec.prefabLink) : null,
      position: Array.isArray(tf.position) ? tf.position : [0, 0, 0],
      rotation: Array.isArray(tf.rotation) ? tf.rotation : [0, 0, 0, 1],
      scale: Array.isArray(tf.scale) ? tf.scale : [1, 1, 1],
    });
    created.push({ go, rec });
    byId.set(go.id, go);
  }

  // Phase A2：建立父子关系（允许 objects[] 任意乱序）
  for (let i = 0; i < created.length; i += 1) {
    const { go, rec } = created[i];
    const targetParentId = i === 0 && parentIdOverride !== undefined ? parentIdOverride : rec.parentId;
    if (targetParentId) {
      const parentGo = byId.get(targetParentId) || world.findById(targetParentId);
      if (parentGo && parentGo !== go) {
        go.transform.setParent(parentGo.transform, false);
      }
    }
  }

  // Phase B：挂载全部组件与序列化字段（此时全树 UUID 已就位，跨对象 objectRef 100% 合法）
  for (let i = 0; i < created.length; i += 1) {
    const { go, rec } = created[i];
    const comps = Array.isArray(rec.components) ? rec.components : [];
    for (let c = 0; c < comps.length; c += 1) {
      const cd = comps[c];
      if (!cd || !cd.type) continue;
      let compInstance = null;
      if (registry && registry.has(cd.type)) {
        const res = registry.instantiate(cd.type, cd.props || {}, { enabled: cd.enabled !== false, ignoreReadonly: true });
        if (res.ok) compInstance = res.component;
      }
      if (!compInstance) {
        compInstance = new FtDataComponent({
          componentType: String(cd.type),
          enabled: cd.enabled !== false,
          props: cloneFieldValue(cd.props || {}),
        });
      }
      go.addComponent(compInstance);
    }
  }

  world.flushTransforms();
  return created.map((item) => item.go);
}

/** 将整个 SceneGraphWorld 无损序列化为 FtSceneDocument v1 纯 JSON 对象。 */
export function serializeWorld(world, { registry = null, prefabLibrary = null } = {}) {
  const objects = [];
  const roots = world.rootObjects;
  for (let i = 0; i < roots.length; i += 1) {
    objects.push(...serializeGameObjectSubtree(roots[i], { registry, includeRootParentId: true }));
  }
  const prefabs = prefabLibrary && typeof prefabLibrary.exportPrefabs === 'function'
    ? prefabLibrary.exportPrefabs()
    : {};
  return {
    schemaVersion: FT_SCENE_DOCUMENT_VERSION,
    worldName: world.worldName || 'FtSceneGraphWorld',
    prefabs,
    objects,
  };
}

/** 将 FtSceneDocument v1 纯 JSON 反序列化还原至目标 SceneGraphWorld（100% 双向无损往返）。 */
export function deserializeWorld(doc, {
  world = null,
  registry = null,
  prefabLibrary = null,
  migrations = null,
  clearExisting = true,
} = {}) {
  if (!doc || typeof doc !== 'object') throw new Error('deserializeWorld: 需要有效的 FtSceneDocument 对象');
  const migrated = migrations ? migrations.migrateDocument(doc) : doc;
  const targetWorld = world || new SceneGraphWorld({ worldName: migrated.worldName || 'FtSceneGraphWorld' });
  if (migrated.worldName) targetWorld.worldName = String(migrated.worldName);

  if (clearExisting) {
    while (targetWorld.rootObjects.length > 0) {
      targetWorld.rootObjects[targetWorld.rootObjects.length - 1].destroy();
    }
  }
  if (prefabLibrary && migrated.prefabs && typeof migrated.prefabs === 'object') {
    prefabLibrary.importPrefabs(migrated.prefabs);
  }
  restoreSubtreeIntoWorld(targetWorld, migrated.objects || [], { registry });
  return targetWorld;
}
