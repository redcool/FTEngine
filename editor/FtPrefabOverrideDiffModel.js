// FtPrefabOverrideDiffModel.js — 3 层嵌套 Prefab 属性级 Diff 与原子可撤销 Apply/Revert 纯核（<=220L · 0 DOM · 0 Three · --release 0 B）。
import { areFieldValuesEqual, cloneFieldValue } from '../foundation/scene-graph/FtComponentSchema.js';
import { FtDataComponent } from '../foundation/scene-graph/FtComponentRegistry.js';

export const FT_PREFAB_OVERRIDE_KINDS = Object.freeze({ MODIFIED_PROPERTY: 'modified_property', ADDED_COMPONENT: 'added_component', REMOVED_COMPONENT: 'removed_component' });

function findCdoNode(node, localNodeId) {
  if (!node) return null;
  if (node.localId === localNodeId) return node;
  for (const child of node.children || []) { const hit = findCdoNode(child, localNodeId); if (hit) return hit; }
  return null;
}

function collectSubtreeObjects(rootGameObject, outList = []) {
  if (!rootGameObject || rootGameObject.isDestroyed) return outList;
  outList.push(rootGameObject);
  for (const childTf of rootGameObject.transform?.children || []) { if (childTf?.gameObject) collectSubtreeObjects(childTf.gameObject, outList); }
  return outList;
}

/** 向上回溯构建嵌套 Prefab 隔离舞台面包屑链（支持 3 层及以上嵌套 Prefab）。 */
export function buildPrefabBreadcrumbTrail({ rootGameObject = null, focusedGameObject = null, prefabLibrary = null, mainSceneLabel = '主场景' } = {}) {
  const trail = [{ kind: 'scene', id: '__main_scene__', prefabId: null, label: String(mainSceneLabel), depth: 0, gameObjectId: null }];
  const target = focusedGameObject || rootGameObject;
  if (!target) return trail;
  const chain = [];
  const visited = new Set();
  for (let cur = target; cur && !visited.has(cur.id); cur = cur.transform?.parent?.gameObject || null) {
    visited.add(cur.id);
    const prefabId = cur.prefabLink?.prefabId;
    if (prefabId && (chain.length === 0 || chain[chain.length - 1].prefabId !== prefabId)) {
      chain.push({ kind: 'prefab', id: `${prefabId}@${cur.id}`, prefabId, label: prefabLibrary?.getPrefab?.(prefabId)?.label || prefabId, gameObjectId: cur.id });
    }
    if (rootGameObject && cur.id === rootGameObject.id) break;
  }
  chain.reverse().forEach((item, index) => trail.push({ ...item, depth: index + 1 }));
  return trail;
}

function serializeCompProps(component, registry) {
  return registry ? registry.serializeComponent(component).props : cloneFieldValue(component.props || {});
}

function readCdoPropValue(cdoComponent, field, schema) {
  if (cdoComponent?.props && Object.prototype.hasOwnProperty.call(cdoComponent.props, field)) return cloneFieldValue(cdoComponent.props[field]);
  return schema?.fields?.[field] ? cloneFieldValue(schema.fields[field].default) : undefined;
}

/** 计算任意 Prefab 实例子树（支持 3 层嵌套子 Prefab）相对各自源 CDO 的精准 Diff 清单。 */
export function computeNestedPrefabOverrideDiff({ rootGameObject, prefabLibrary, registry = null } = {}) {
  if (!rootGameObject || !prefabLibrary) return [];
  const overrides = [];
  for (const gameObject of collectSubtreeObjects(rootGameObject, [])) {
    const link = gameObject.prefabLink;
    const asset = link?.prefabId ? prefabLibrary.getPrefab(link.prefabId) : null;
    const cdoNode = findCdoNode(asset?.root, link?.localNodeId || 'root');
    if (!asset || !cdoNode) continue;

    const prefabChain = buildPrefabBreadcrumbTrail({ rootGameObject, focusedGameObject: gameObject, prefabLibrary })
      .filter((item) => item.kind === 'prefab').map((item) => item.prefabId);
    const baseMeta = {
      gameObjectId: gameObject.id, gameObjectName: gameObject.name, prefabId: asset.prefabId,
      prefabLabel: asset.label || asset.prefabId, localNodeId: cdoNode.localId,
      nestingDepth: Math.max(0, prefabChain.length - 1), prefabChain,
    };
    const cdoByType = new Map((cdoNode.components || []).map((comp) => [comp.type, comp]));
    const liveByType = new Map((gameObject.components || []).filter((c) => c && !c.isDestroyed).map((c) => [c.componentType, c]));

    for (const [compType, liveComp] of liveByType.entries()) {
      const cdoComp = cdoByType.get(compType);
      const liveProps = serializeCompProps(liveComp, registry);
      if (!cdoComp) {
        overrides.push({
          ...baseMeta, overrideId: `${gameObject.id}::${compType}::__added__`, kind: FT_PREFAB_OVERRIDE_KINDS.ADDED_COMPONENT,
          componentType: compType, field: null, cdoValue: null, instanceValue: { type: compType, enabled: Boolean(liveComp.enabled), props: liveProps },
        });
        continue;
      }
      const schema = registry?.getSchema?.(compType) || null;
      for (const field of new Set([...Object.keys(cdoComp.props || {}), ...Object.keys(liveProps || {})])) {
        const cdoValue = readCdoPropValue(cdoComp, field, schema);
        const instanceValue = cloneFieldValue(liveProps[field]);
        if (!areFieldValuesEqual(cdoValue, instanceValue)) {
          overrides.push({
            ...baseMeta, overrideId: `${gameObject.id}::${compType}::${field}`, kind: FT_PREFAB_OVERRIDE_KINDS.MODIFIED_PROPERTY,
            componentType: compType, field, cdoValue, instanceValue,
          });
        }
      }
    }
    for (const [compType, cdoComp] of cdoByType.entries()) {
      if (!liveByType.has(compType)) {
        overrides.push({
          ...baseMeta, overrideId: `${gameObject.id}::${compType}::__removed__`, kind: FT_PREFAB_OVERRIDE_KINDS.REMOVED_COMPONENT,
          componentType: compType, field: null, cdoValue: cloneFieldValue(cdoComp), instanceValue: null,
        });
      }
    }
  }
  return overrides;
}

function detachComponentByType(gameObject, componentType) { const c = gameObject?.getComponent?.(componentType); return c ? Boolean(gameObject.removeComponent(c)) : false; }

function attachComponentFromDef(gameObject, compDef, registry) {
  if (!gameObject || !compDef?.type || gameObject.getComponent(compDef.type)) return false;
  const props = cloneFieldValue(compDef.props || {});
  const inst = registry?.has?.(compDef.type) ? registry.instantiate(compDef.type, props, { enabled: compDef.enabled !== false, ignoreReadonly: true }).component : null;
  gameObject.addComponent(inst || new FtDataComponent({ componentType: compDef.type, enabled: compDef.enabled !== false, props }));
  return true;
}

function buildAtomicOverrideOperation(entry, mode, { world, prefabLibrary, registry }) {
  const targetGo = world?.findById?.(entry.gameObjectId);
  const asset = prefabLibrary?.getPrefab?.(entry.prefabId);
  const cdoNode = findCdoNode(asset?.root, entry.localNodeId);
  if (!targetGo || !asset || !cdoNode) return null;
  const isApply = mode === 'apply';

  if (entry.kind === FT_PREFAB_OVERRIDE_KINDS.MODIFIED_PROPERTY) {
    const schema = registry?.getSchema?.(entry.componentType) || null;
    const ovKey = `${entry.componentType}.${entry.field}`;
    const prevValue = cloneFieldValue(entry.instanceValue);
    const writeProp = (go, val) => {
      const comp = go?.getComponent?.(entry.componentType);
      if (comp) { if (typeof comp.setProp === 'function') comp.setProp(entry.field, val, schema); else if (comp.props) comp.props[entry.field] = cloneFieldValue(val); }
    };
    const markOverride = (go, val) => { if (go?.prefabLink) { go.prefabLink.overrides = go.prefabLink.overrides || {}; go.prefabLink.overrides[ovKey] = cloneFieldValue(val); } };
    if (!isApply) {
      const nextValue = cloneFieldValue(entry.cdoValue);
      return {
        execute: () => { writeProp(targetGo, nextValue); if (targetGo.prefabLink?.overrides) delete targetGo.prefabLink.overrides[ovKey]; },
        undo: () => { writeProp(targetGo, prevValue); markOverride(targetGo, prevValue); },
      };
    }
    let applied = null;
    return {
      execute: () => { applied = prefabLibrary.applyOverrideToPrefab(world, targetGo, entry.componentType, entry.field); },
      undo: () => {
        if (!applied?.ok) return;
        prefabLibrary.updatePrefabCdoProperty(world, entry.prefabId, entry.localNodeId, entry.componentType, entry.field, applied.prevCdoValue, { removeExplicitProp: !applied.hadExplicitProp });
        for (const inst of applied.updatedInstances || []) writeProp(world.findById(inst.id), inst.prevValue);
        writeProp(targetGo, prevValue); markOverride(targetGo, prevValue);
      },
    };
  }

  const listSiblings = () => (world.listAllGameObjects?.() || []).filter((go) => go && !go.isDestroyed && go.id !== targetGo.id && go.prefabLink?.prefabId === entry.prefabId && go.prefabLink?.localNodeId === entry.localNodeId);
  const compDef = cloneFieldValue(entry.kind === FT_PREFAB_OVERRIDE_KINDS.ADDED_COMPONENT ? entry.instanceValue : entry.cdoValue);
  const isAdd = entry.kind === FT_PREFAB_OVERRIDE_KINDS.ADDED_COMPONENT;
  if (!isApply) {
    return isAdd
      ? { execute: () => detachComponentByType(targetGo, entry.componentType), undo: () => attachComponentFromDef(targetGo, compDef, registry) }
      : { execute: () => attachComponentFromDef(targetGo, compDef, registry), undo: () => detachComponentByType(targetGo, entry.componentType) };
  }
  let siblingState = [];
  return {
    execute: () => {
      cdoNode.components = Array.isArray(cdoNode.components) ? cdoNode.components : [];
      if (isAdd) {
        if (!cdoNode.components.some((c) => c.type === entry.componentType)) cdoNode.components.push(cloneFieldValue(compDef));
        siblingState = listSiblings().filter((sib) => attachComponentFromDef(sib, compDef, registry)).map((sib) => ({ id: sib.id }));
      } else {
        cdoNode.components = cdoNode.components.filter((c) => c.type !== entry.componentType);
        siblingState = [];
        for (const sib of listSiblings()) {
          const comp = sib.getComponent(entry.componentType);
          if (comp) { siblingState.push({ id: sib.id, def: { type: entry.componentType, enabled: Boolean(comp.enabled), props: serializeCompProps(comp, registry) } }); sib.removeComponent(comp); }
        }
      }
      asset.version += 1;
    },
    undo: () => {
      cdoNode.components = Array.isArray(cdoNode.components) ? cdoNode.components : [];
      if (isAdd) {
        cdoNode.components = cdoNode.components.filter((c) => c.type !== entry.componentType);
        for (const item of siblingState) detachComponentByType(world.findById(item.id), entry.componentType);
      } else {
        if (!cdoNode.components.some((c) => c.type === entry.componentType)) cdoNode.components.push(cloneFieldValue(compDef));
        for (const item of siblingState) attachComponentFromDef(world.findById(item.id), item.def, registry);
      }
      asset.version = Math.max(1, asset.version - 1);
    },
  };
}

/** 创建支持 3 层嵌套 Prefab Diff 与原子事务级 Apply/Revert + Undo/Redo 的控制器。 */
export function createFtPrefabOverrideController({ world, prefabLibrary, registry = null, maxHistory = 100, onChange = null } = {}) {
  const undoStack = [], redoStack = [];
  const historyLimit = Math.max(1, Math.trunc(Number(maxHistory) || 100));
  const commit = (label, steps) => {
    if (!steps.length) return { ok: true, count: 0 };
    steps.forEach((step) => step.execute());
    undoStack.push({ label, undo: () => { for (let i = steps.length - 1; i >= 0; i -= 1) steps[i].undo(); }, redo: () => steps.forEach((s) => s.execute()) });
    if (undoStack.length > historyLimit) undoStack.shift();
    redoStack.length = 0; onChange?.({ kind: 'execute', label, count: steps.length });
    return { ok: true, count: steps.length, label };
  };
  const runSingle = (entry, mode) => { const step = entry ? buildAtomicOverrideOperation(entry, mode, { world, prefabLibrary, registry }) : null; return step ? commit(`${mode}:${entry.overrideId}`, [step]) : { ok: false, count: 0 }; };
  const runAll = (rootGo, mode) => commit(`${mode}_all:${rootGo?.id || 'root'}`, computeNestedPrefabOverrideDiff({ rootGameObject: rootGo, prefabLibrary, registry }).map((e) => buildAtomicOverrideOperation(e, mode, { world, prefabLibrary, registry })).filter(Boolean));

  return {
    computeDiff: (rootGameObject) => computeNestedPrefabOverrideDiff({ rootGameObject, prefabLibrary, registry }),
    buildBreadcrumbs: (rootGameObject, focusedGameObject = null, mainSceneLabel = '主场景') => buildPrefabBreadcrumbTrail({ rootGameObject, focusedGameObject, prefabLibrary, mainSceneLabel }),
    applyPropertyOverride: (entry) => runSingle(entry, 'apply'),
    revertPropertyOverride: (entry) => runSingle(entry, 'revert'),
    applyAllOverrides: (rootGameObject) => runAll(rootGameObject, 'apply'),
    revertAllOverrides: (rootGameObject) => runAll(rootGameObject, 'revert'),
    undo() { const cmd = undoStack.pop(); if (!cmd) return { ok: false }; cmd.undo(); redoStack.push(cmd); onChange?.({ kind: 'undo', label: cmd.label }); return { ok: true, label: cmd.label }; },
    redo() { const cmd = redoStack.pop(); if (!cmd) return { ok: false }; cmd.redo(); undoStack.push(cmd); onChange?.({ kind: 'redo', label: cmd.label }); return { ok: true, label: cmd.label }; },
    canUndo: () => undoStack.length > 0, canRedo: () => redoStack.length > 0,
    getHistoryDepth: () => ({ undoDepth: undoStack.length, redoDepth: redoStack.length }),
  };
}
