// FtPrefabAsset.js — UE CDO 风格嵌套 Prefab 原型库、作用域隔离 UUID 内部引用重映射、稀疏差异覆写与 Revert/Apply 传播（L0 <=390L）。

import {
  FT_FIELD_TYPES,
  areFieldValuesEqual,
  cloneFieldValue,
  isForbiddenPropertyKey,
  normalizeGameplayTags,
  validateFieldValue,
} from './FtComponentSchema.js';
import { FtDataComponent } from './FtComponentRegistry.js';

function defaultUuid(prefix = 'go') {
  const rand = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  const ts = (Date.now() & 0xfffff).toString(16).padStart(5, '0');
  return `${prefix}_${ts}_${rand}`;
}

function makeOverrideKey(componentType, field) {
  return `${componentType}.${field}`;
}

function findNodeInPrefabTree(node, localNodeId) {
  if (!node) return null;
  if (node.localId === localNodeId) return node;
  const children = Array.isArray(node.children) ? node.children : [];
  for (let i = 0; i < children.length; i += 1) {
    const hit = findNodeInPrefabTree(children[i], localNodeId);
    if (hit) return hit;
  }
  return null;
}

function getCdoDefaultValue(prefab, localNodeId, componentType, field, registry) {
  const node = findNodeInPrefabTree(prefab?.root, localNodeId);
  const compDef = node?.components?.find?.((c) => c.type === componentType);
  if (compDef?.props && Object.prototype.hasOwnProperty.call(compDef.props, field)) {
    return cloneFieldValue(compDef.props[field]);
  }
  const spec = registry?.getSchema?.(componentType)?.fields?.[field];
  return spec ? cloneFieldValue(spec.default) : undefined;
}

/** 创建 CDO Prefab 原型资产库（支持嵌套 Prefab 展开、内部 objectRef UUID 重映射、覆写继承与 Revert/Apply）。 */
export function createFtPrefabLibrary({ registry = null, idGenerator = null } = {}) {
  const prefabs = new Map();
  let autoSeq = 1;
  const nextId = () => (typeof idGenerator === 'function' ? String(idGenerator()) : defaultUuid(`go_${autoSeq++}`));

  function registerPrefab(rawAsset) {
    if (!rawAsset || typeof rawAsset !== 'object') throw new Error('registerPrefab: 无效 Prefab 对象');
    const prefabId = String(rawAsset.prefabId || rawAsset.id || '').trim();
    if (!prefabId || isForbiddenPropertyKey(prefabId)) throw new Error('registerPrefab: 需要合法 prefabId');
    if (!rawAsset.root || typeof rawAsset.root !== 'object') throw new Error(`registerPrefab("${prefabId}"): 缺少 root 节点`);
    const asset = {
      prefabId,
      version: Math.max(1, Math.trunc(Number(rawAsset.version) || 1)),
      label: String(rawAsset.label || prefabId),
      root: cloneFieldValue(rawAsset.root),
    };
    if (!asset.root.localId) asset.root.localId = 'root';
    prefabs.set(prefabId, asset);
    return asset;
  }

  function getPrefab(prefabId) { return prefabs.get(String(prefabId || '')) || null; }
  function hasPrefab(prefabId) { return prefabs.has(String(prefabId || '')); }
  function removePrefab(prefabId) { return prefabs.delete(String(prefabId || '')); }
  function listPrefabs() { return [...prefabs.values()].map((p) => ({ prefabId: p.prefabId, version: p.version, label: p.label })); }

  function exportPrefabs() {
    const out = {};
    for (const [id, asset] of prefabs.entries()) out[id] = cloneFieldValue(asset);
    return out;
  }

  function importPrefabs(mapObj = {}) {
    if (!mapObj || typeof mapObj !== 'object') return 0;
    let count = 0;
    for (const [id, asset] of Object.entries(mapObj)) {
      if (isForbiddenPropertyKey(id) || !asset) continue;
      registerPrefab({ ...asset, prefabId: asset.prefabId || id });
      count += 1;
    }
    return count;
  }

  /** 从运行期 FtGameObject 子树提取纯 JSON Prefab CDO（自动把子树内部 objectRef 归一化为 localId）。 */
  function createPrefabFromGameObject(prefabId, rootGo, { version = 1, label = '' } = {}) {
    if (!rootGo || rootGo.isDestroyed) throw new Error('createPrefabFromGameObject: 需要有效未销毁的 rootGo');
    const goIdToLocal = new Map();
    let idx = 0;
    const collectIds = (go) => {
      goIdToLocal.set(go.id, idx === 0 ? 'root' : `n_${idx}`);
      idx += 1;
      for (const ch of go.transform.children) if (ch.gameObject) collectIds(ch.gameObject);
    };
    collectIds(rootGo);

    const buildNode = (go) => {
      const localId = goIdToLocal.get(go.id);
      const p = go.transform.localPosition;
      const r = go.transform.localRotation;
      const s = go.transform.localScale;
      const components = [];
      for (const comp of go.components) {
        if (!comp || comp.isDestroyed) continue;
        const schema = registry?.getSchema?.(comp.componentType) || null;
        const props = registry ? registry.serializeComponent(comp).props : cloneFieldValue(comp.props || {});
        if (schema?.fields) {
          for (const [fKey, spec] of Object.entries(schema.fields)) {
            if (spec.type === FT_FIELD_TYPES.OBJECT_REF && typeof props[fKey] === 'string' && goIdToLocal.has(props[fKey])) {
              props[fKey] = goIdToLocal.get(props[fKey]);
            }
          }
        }
        components.push({ type: comp.componentType, enabled: Boolean(comp.enabled), props });
      }
      const children = [];
      for (const ch of go.transform.children) if (ch.gameObject) children.push(buildNode(ch.gameObject));
      return {
        localId,
        name: go.name,
        activeSelf: Boolean(go.activeSelf),
        tag: go.tag,
        tags: go.tags,
        layer: go.layer,
        editorFolderPath: go.editorFolderPath || '',
        transform: { position: [p[0], p[1], p[2]], rotation: [r[0], r[1], r[2], r[3]], scale: [s[0], s[1], s[2]] },
        components,
        children,
      };
    };

    return registerPrefab({ prefabId, version, label: label || rootGo.name, root: buildNode(rootGo) });
  }

  /** 实例化 Prefab（支持嵌套子 Prefab、自动重映射子树内部 objectRef UUID、注入稀疏覆写）。 */
  function instantiatePrefab(world, prefabId, {
    parentId = null,
    transform = null,
    overrides = null,
    name = null,
    editorFolderPath = null,
  } = {}) {
    const asset = prefabs.get(String(prefabId || ''));
    if (!asset) {
      return { ok: false, code: 'UNKNOWN_PREFAB', message: `未注册的 Prefab "${prefabId}"`, allowedValues: [...prefabs.keys()] };
    }
    const rootScopeMap = new Map();
    const createdNodes = [];

    const expandNode = (nodeSpec, parentGo, ownerPrefab, isRoot, depth = 0, scopeMap = rootScopeMap, outerLocalId = null) => {
      if (depth > 16) throw new Error('instantiatePrefab: 检测到嵌套 Prefab 循环引用');
      // 嵌套子 Prefab 使用独立局部 scopeMap，绝不覆盖外层同名的 "root" 键
      if (nodeSpec.nestedPrefabId && prefabs.has(nodeSpec.nestedPrefabId)) {
        const subAsset = prefabs.get(nodeSpec.nestedPrefabId);
        const mergedRoot = cloneFieldValue(subAsset.root);
        if (nodeSpec.name) mergedRoot.name = nodeSpec.name;
        if (nodeSpec.transform) mergedRoot.transform = cloneFieldValue(nodeSpec.transform);
        const childScopeMap = new Map();
        const nestedRootGo = expandNode(mergedRoot, parentGo, subAsset, false, depth + 1, childScopeMap, nodeSpec.localId || null);
        if (nodeSpec.localId) scopeMap.set(String(nodeSpec.localId), nestedRootGo.id);
        return nestedRootGo;
      }
      const localId = String(nodeSpec.localId || `n_${createdNodes.length}`);
      const goId = nextId();
      scopeMap.set(localId, goId);
      const baseTf = nodeSpec.transform || {};
      const effTf = isRoot && transform ? {
        position: transform.position ?? baseTf.position ?? [0, 0, 0],
        rotation: transform.rotation ?? baseTf.rotation ?? [0, 0, 0, 1],
        scale: transform.scale ?? baseTf.scale ?? [1, 1, 1],
      } : baseTf;

      const go = world.createGameObject({
        id: goId,
        name: isRoot && name ? String(name) : String(nodeSpec.name || localId),
        parent: parentGo,
        activeSelf: nodeSpec.activeSelf !== false,
        tag: String(nodeSpec.tag || 'Untagged'),
        tags: normalizeGameplayTags(nodeSpec.tags),
        layer: Number.isInteger(nodeSpec.layer) ? nodeSpec.layer : 0,
        editorFolderPath: isRoot && editorFolderPath !== null ? String(editorFolderPath) : String(nodeSpec.editorFolderPath || ''),
        position: effTf.position || [0, 0, 0],
        rotation: effTf.rotation || [0, 0, 0, 1],
        scale: effTf.scale || [1, 1, 1],
        prefabLink: {
          prefabId: ownerPrefab.prefabId,
          prefabVersion: ownerPrefab.version,
          localNodeId: localId,
          overrides: {},
          addedComponents: [],
          removedComponents: [],
        },
      });
      createdNodes.push({ go, nodeSpec, localId, outerLocalId, ownerPrefab, isRoot, scopeMap });
      const children = Array.isArray(nodeSpec.children) ? nodeSpec.children : [];
      for (let i = 0; i < children.length; i += 1) expandNode(children[i], go, ownerPrefab, false, depth + 1, scopeMap, null);
      return go;
    };

    const parentGo = parentId ? world.findById(parentId) : null;
    const rootGo = expandNode(asset.root, parentGo, asset, true, 0, rootScopeMap, null);

    // Phase B：挂载组件并将各 Prefab 作用域内 objectRef localId 自动重映射为对应新实例 UUID
    for (let i = 0; i < createdNodes.length; i += 1) {
      const { go, nodeSpec, localId, outerLocalId, isRoot, scopeMap } = createdNodes[i];
      const comps = Array.isArray(nodeSpec.components) ? nodeSpec.components : [];
      for (let c = 0; c < comps.length; c += 1) {
        const cd = comps[c];
        if (!cd?.type) continue;
        const props = cloneFieldValue(cd.props || {});
        const schema = registry?.getSchema?.(cd.type) || null;
        if (schema?.fields) {
          for (const [fKey, spec] of Object.entries(schema.fields)) {
            if (spec.type === FT_FIELD_TYPES.OBJECT_REF && typeof props[fKey] === 'string' && scopeMap.has(props[fKey])) {
              props[fKey] = scopeMap.get(props[fKey]);
            }
          }
        }
        // 应用外部 overrides（支持 "Comp.field" 作用于根节点或 "localId:Comp.field"）
        if (overrides && typeof overrides === 'object') {
          for (const [ovKey, ovVal] of Object.entries(overrides)) {
            if (isForbiddenPropertyKey(ovKey)) continue;
            const prefix = `${localId}:`;
            const outerPrefix = outerLocalId ? `${outerLocalId}:` : null;
            let targetKey = null;
            if (ovKey.startsWith(prefix)) targetKey = ovKey.slice(prefix.length);
            else if (outerPrefix && ovKey.startsWith(outerPrefix)) targetKey = ovKey.slice(outerPrefix.length);
            else if (isRoot && !ovKey.includes(':')) targetKey = ovKey;
            if (!targetKey) continue;
            const dotIdx = targetKey.indexOf('.');
            if (dotIdx <= 0) continue;
            const ovComp = targetKey.slice(0, dotIdx);
            const ovField = targetKey.slice(dotIdx + 1);
            if (ovComp === cd.type && !isForbiddenPropertyKey(ovField)) {
              props[ovField] = cloneFieldValue(ovVal);
              go.prefabLink.overrides[makeOverrideKey(cd.type, ovField)] = cloneFieldValue(ovVal);
            }
          }
        }
        let inst = null;
        if (registry && registry.has(cd.type)) {
          const res = registry.instantiate(cd.type, props, { enabled: cd.enabled !== false, ignoreReadonly: true });
          if (res.ok) inst = res.component;
        }
        if (!inst) inst = new FtDataComponent({ componentType: cd.type, enabled: cd.enabled !== false, props });
        go.addComponent(inst);
      }
    }
    world.flushTransforms();
    return { ok: true, root: rootGo, instances: createdNodes.map((n) => n.go), idMap: Object.fromEntries(rootScopeMap.entries()) };
  }

  /** 记录或清除 Prefab 实例单字段覆写增量（若值回到 CDO 默认则自动清理覆写标记）。 */
  function recordPropertyOverride(go, componentType, field, value) {
    if (!go?.prefabLink) return false;
    const prefab = prefabs.get(go.prefabLink.prefabId);
    const key = makeOverrideKey(componentType, field);
    if (!go.prefabLink.overrides) go.prefabLink.overrides = {};
    const cdoDefault = prefab ? getCdoDefaultValue(prefab, go.prefabLink.localNodeId, componentType, field, registry) : undefined;
    if (prefab && areFieldValuesEqual(value, cdoDefault)) {
      delete go.prefabLink.overrides[key];
      return false;
    }
    go.prefabLink.overrides[key] = cloneFieldValue(value);
    return true;
  }

  /** 单字段 Revert：将实例属性恢复为 Prefab CDO 默认值并移除覆写标记。 */
  function revertOverride(go, componentType, field) {
    if (!go?.prefabLink) return { ok: false, code: 'NOT_PREFAB_INSTANCE', message: `对象 "${go?.id}" 不是 Prefab 实例` };
    const prefab = prefabs.get(go.prefabLink.prefabId);
    if (!prefab) return { ok: false, code: 'UNKNOWN_PREFAB', message: `Prefab "${go.prefabLink.prefabId}" 不存在` };
    const comp = go.getComponent(componentType);
    if (!comp) return { ok: false, code: 'COMPONENT_NOT_FOUND', message: `组件 "${componentType}" 不存在` };
    const schema = registry?.getSchema?.(componentType) || null;
    const prevValue = cloneFieldValue(comp.props?.[field]);
    const cdoVal = getCdoDefaultValue(prefab, go.prefabLink.localNodeId, componentType, field, registry);
    if (typeof comp.setProp === 'function') comp.setProp(field, cdoVal, schema);
    else if (comp.props) comp.props[field] = cloneFieldValue(cdoVal);
    if (go.prefabLink.overrides) delete go.prefabLink.overrides[makeOverrideKey(componentType, field)];
    return { ok: true, prevValue, nextValue: cloneFieldValue(cdoVal) };
  }

  /** 更新 Prefab CDO 属性并自动广播至 world 内所有未覆写该字段的同源实例（支持继承默认值的无损回退）。 */
  function updatePrefabCdoProperty(world, prefabId, localNodeId, componentType, field, value, { removeExplicitProp = false } = {}) {
    const prefab = prefabs.get(String(prefabId || ''));
    if (!prefab) return { ok: false, code: 'UNKNOWN_PREFAB', message: `Prefab "${prefabId}" 不存在` };
    const schema = registry?.getSchema?.(componentType) || null;
    const node = findNodeInPrefabTree(prefab.root, localNodeId || 'root');
    if (!node) return { ok: false, code: 'NODE_NOT_FOUND', message: `Prefab 节点 "${localNodeId}" 不存在` };
    let compDef = (node.components || []).find((c) => c.type === componentType);
    if (!compDef) {
      if (!Array.isArray(node.components)) node.components = [];
      compDef = { type: componentType, enabled: true, props: {} };
      node.components.push(compDef);
    }
    if (!compDef.props || typeof compDef.props !== 'object') compDef.props = {};
    const hadExplicitProp = Object.prototype.hasOwnProperty.call(compDef.props, field);
    const prevCdoValue = hadExplicitProp
      ? cloneFieldValue(compDef.props[field])
      : getCdoDefaultValue(prefab, node.localId, componentType, field, registry);

    let nextVal;
    if (removeExplicitProp) {
      delete compDef.props[field];
      nextVal = getCdoDefaultValue(prefab, node.localId, componentType, field, registry);
    } else {
      nextVal = cloneFieldValue(value);
      if (schema?.fields?.[field]) {
        const check = validateFieldValue(schema.fields[field], value);
        if (!check.ok) return check;
        nextVal = check.value;
      }
      compDef.props[field] = cloneFieldValue(nextVal);
    }
    prefab.version += 1;

    const ovKey = makeOverrideKey(componentType, field);
    const updatedInstances = [];
    if (world) {
      for (const go of world.listAllGameObjects()) {
        if (!go.prefabLink || go.prefabLink.prefabId !== prefab.prefabId || go.prefabLink.localNodeId !== node.localId) continue;
        if (go.prefabLink.overrides && Object.prototype.hasOwnProperty.call(go.prefabLink.overrides, ovKey)) continue;
        const comp = go.getComponent(componentType);
        if (!comp) continue;
        const prevInstVal = cloneFieldValue(comp.props?.[field]);
        if (typeof comp.setProp === 'function') comp.setProp(field, nextVal, schema);
        else if (comp.props) comp.props[field] = cloneFieldValue(nextVal);
        go.prefabLink.prefabVersion = prefab.version;
        updatedInstances.push({ id: go.id, prevValue: prevInstVal });
      }
    }
    return {
      ok: true,
      prefabId: prefab.prefabId,
      localNodeId: node.localId,
      hadExplicitProp,
      prevCdoValue,
      nextCdoValue: cloneFieldValue(nextVal),
      updatedInstances,
    };
  }

  /** 将实例上的单字段覆写写回 Prefab CDO 并自动传播至全场其他未覆写实例。 */
  function applyOverrideToPrefab(world, go, componentType, field) {
    if (!go?.prefabLink) return { ok: false, code: 'NOT_PREFAB_INSTANCE', message: `对象 "${go?.id}" 不是 Prefab 实例` };
    const comp = go.getComponent(componentType);
    if (!comp) return { ok: false, code: 'COMPONENT_NOT_FOUND', message: `组件 "${componentType}" 不存在` };
    const val = cloneFieldValue(comp.props?.[field]);
    const ovKey = makeOverrideKey(componentType, field);
    const res = updatePrefabCdoProperty(world, go.prefabLink.prefabId, go.prefabLink.localNodeId, componentType, field, val);
    if (!res.ok) return res;
    if (go.prefabLink.overrides) delete go.prefabLink.overrides[ovKey];
    go.prefabLink.prefabVersion = prefabs.get(go.prefabLink.prefabId)?.version || go.prefabLink.prefabVersion;
    return res;
  }

  return {
    registerPrefab,
    getPrefab,
    hasPrefab,
    removePrefab,
    listPrefabs,
    exportPrefabs,
    importPrefabs,
    createPrefabFromGameObject,
    instantiatePrefab,
    recordPropertyOverride,
    revertOverride,
    updatePrefabCdoProperty,
    applyOverrideToPrefab,
  };
}
