// FtInMemorySceneStore.js — 全 7 类场景实体轻量内存真源与层次存储（<=120L，零 DOM/Three/空 catch）。

export const FT_SCENE_ENTITY_KINDS = Object.freeze([
  'mesh',
  'empty',
  'directional_light',
  'point_light',
  'spot_light',
  'audio',
  'gi_volume',
]);

export function clonePlainSnapshot(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') {
    try { return structuredClone(value); } catch (err) { void err; }
  }
  return JSON.parse(JSON.stringify(value));
}

/** 创建开箱即用的 7 类场景实体内存存储（内置父子层级查询、全光源 shadowColor 与无损恢复）。 */
export function createFtInMemorySceneStore() {
  const stores = new Map();
  for (const kind of FT_SCENE_ENTITY_KINDS) stores.set(kind, new Map());
  let seq = 1;

  function buildAdapter(kind) {
    const bucket = stores.get(kind);
    return {
      create(spec = {}) {
        const id = String(spec.id || `${kind}_${seq++}`);
        const isLight = kind === 'directional_light' || kind === 'point_light' || kind === 'spot_light';
        const record = {
          id,
          kind,
          label: String(spec.label || `${kind}_${id}`),
          parentId: spec.parentId !== undefined ? (spec.parentId === null ? null : String(spec.parentId)) : null,
          position: Array.isArray(spec.position) ? spec.position.slice(0, 3) : [0, 0, 0],
          rotationDeg: Array.isArray(spec.rotationDeg) ? spec.rotationDeg.slice(0, 3) : [0, 0, 0],
          scale: Array.isArray(spec.scale) ? spec.scale.slice(0, 3) : [1, 1, 1],
          components: Array.isArray(spec.components) ? clonePlainSnapshot(spec.components) : [],
          ...(isLight ? { shadowColor: Array.isArray(spec.shadowColor) ? spec.shadowColor.slice(0, 3) : [0, 0, 0] } : {}),
          ...clonePlainSnapshot(spec),
          id,
          kind,
        };
        bucket.set(id, record);
        return clonePlainSnapshot(record);
      },
      read(id) {
        const rec = bucket.get(String(id));
        return rec ? clonePlainSnapshot(rec) : null;
      },
      update(id, patch) {
        const rec = bucket.get(typeof id === 'string' ? id : String(id));
        if (!rec || !patch) return null;
        for (const k in patch) {
          if (k === 'id' || k === 'kind') continue;
          rec[k] = patch[k];
        }
        return rec;
      },
      remove(id) { return bucket.delete(String(id)); },
      restore(snapshot) {
        if (!snapshot || !snapshot.id) return null;
        const copy = clonePlainSnapshot(snapshot);
        bucket.set(String(copy.id), copy);
        return copy;
      },
    };
  }

  const adapters = {};
  for (const kind of FT_SCENE_ENTITY_KINDS) adapters[kind] = buildAdapter(kind);

  function findById(id) {
    const key = String(id);
    for (const kind of FT_SCENE_ENTITY_KINDS) {
      const rec = stores.get(kind).get(key);
      if (rec) return rec;
    }
    return null;
  }

  function getChildren(ref) {
    const parentId = String(ref?.id ?? '');
    const out = [];
    for (const kind of FT_SCENE_ENTITY_KINDS) {
      for (const rec of stores.get(kind).values()) {
        if (rec.parentId === parentId) out.push({ kind, id: rec.id, label: rec.label });
      }
    }
    return out;
  }

  function setParent(ref, nextParentId) {
    const rec = stores.get(ref.kind)?.get(String(ref.id));
    if (!rec) return false;
    rec.parentId = nextParentId === null || nextParentId === undefined ? null : String(nextParentId);
    return true;
  }

  return {
    adapters,
    getChildren,
    getParent: (ref) => findById(ref?.id)?.parentId ?? null,
    setParent,
    getEntity: (kind, id) => {
      const rec = stores.get(kind)?.get(String(id));
      return rec ? clonePlainSnapshot(rec) : null;
    },
    listEntities: (kind) => Array.from((stores.get(kind) || new Map()).values()).map(clonePlainSnapshot),
    countAll: () => {
      let total = 0;
      for (const bucket of stores.values()) total += bucket.size;
      return total;
    },
  };
}
