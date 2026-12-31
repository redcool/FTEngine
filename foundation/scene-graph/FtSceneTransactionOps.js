// FtSceneTransactionOps.js — FtSceneTransactionBus 的 11 类原子场景命令与可逆 Undo/Redo 实现单元（L0 零 DOM/Three，<=340L）。

import {
  cloneFieldValue,
  isForbiddenPropertyKey,
  normalizeGameplayTags,
  validateFieldValue,
} from './FtComponentSchema.js';
import { FtDataComponent } from './FtComponentRegistry.js';
import { restoreSubtreeIntoWorld, serializeGameObjectSubtree } from './FtSceneSerializer.js';

export const FT_TRANSACTION_OPS = Object.freeze({
  SPAWN: 'spawn',
  DESTROY: 'destroy',
  REPARENT: 'reparent',
  SET_ACTIVE: 'setActive',
  SET_EDITOR_LOCKED: 'setEditorLocked',
  SET_TAGS: 'setTags',
  ADD_COMPONENT: 'addComponent',
  REMOVE_COMPONENT: 'removeComponent',
  SET_PROPERTY: 'setProperty',
  INSTANTIATE_PREFAB: 'instantiatePrefab',
  REVERT_OVERRIDE: 'revertOverride',
  APPLY_OVERRIDE: 'applyOverride',
  BATCH: 'batch',
});

function readTransformSnapshot(tf) {
  const p = tf.localPosition;
  const r = tf.localRotation;
  const s = tf.localScale;
  return { position: [p[0], p[1], p[2]], rotation: [r[0], r[1], r[2], r[3]], scale: [s[0], s[1], s[2]] };
}

function writeTransformField(tf, field, val) {
  if (!Array.isArray(val)) return { ok: false, code: 'INVALID_TRANSFORM', message: `Transform.${field} 需要数值数组` };
  if (field === 'position' && val.length >= 3) { tf.setLocalPosition(val[0], val[1], val[2]); return { ok: true, value: [Number(val[0]), Number(val[1]), Number(val[2])] }; }
  if (field === 'rotation' && val.length >= 4) { tf.setLocalRotation(val[0], val[1], val[2], val[3]); return { ok: true, value: [Number(val[0]), Number(val[1]), Number(val[2]), Number(val[3])] }; }
  if (field === 'scale' && val.length >= 3) { tf.setLocalScale(val[0], val[1], val[2]); return { ok: true, value: [Number(val[0]), Number(val[1]), Number(val[2])] }; }
  return { ok: false, code: 'INVALID_TRANSFORM_FIELD', message: `未知或长度不足的 Transform 字段 "${field}"`, allowedValues: ['position', 'rotation', 'scale'] };
}

const checkLocked = (go, cmd) => (go.editorLocked && !cmd.force ? { ok: false, code: 'OBJECT_LOCKED', message: `对象 "${go.id}" 已锁定 (editorLocked=true)，禁止修改或删除` } : null);

/** 执行单条非 batch 原子事务命令，返回结果与精确可逆 undo/redo 闭包。 */
export function applyPrimitiveTransactionOp(cmd, { world, registry, prefabLibrary }) {
  if (!cmd || typeof cmd !== 'object') return { ok: false, code: 'INVALID_COMMAND', message: '命令必须为对象' };
  const op = String(cmd.op || '');

  if (op === FT_TRANSACTION_OPS.SPAWN) {
    if (cmd.id && world.findById(cmd.id)) return { ok: false, code: 'DUPLICATE_ID', message: `对象 ID "${cmd.id}" 已存在` };
    const parentGo = cmd.parentId ? world.findById(cmd.parentId) : null;
    if (cmd.parentId && !parentGo) return { ok: false, code: 'PARENT_NOT_FOUND', message: `父节点 "${cmd.parentId}" 不存在` };
    const initComps = Array.isArray(cmd.components) ? cmd.components : [];
    if (initComps.length > 0 && !registry) {
      return { ok: false, code: 'NO_REGISTRY', message: '事务总线未绑定 FtComponentRegistry，无法挂载 SPAWN 初始组件' };
    }
    const tf = cmd.transform || {};
    const go = world.createGameObject({
      id: cmd.id || undefined,
      name: cmd.name || cmd.id || 'GameObject',
      parent: parentGo,
      activeSelf: cmd.activeSelf !== false,
      tag: cmd.tag || 'Untagged',
      tags: normalizeGameplayTags(cmd.tags),
      layer: Number.isFinite(Number(cmd.layer)) ? Math.max(0, Math.min(31, Math.trunc(Number(cmd.layer)))) : 0,
      isStatic: Boolean(cmd.isStatic),
      editorFolderPath: cmd.editorFolderPath || '',
      editorLocked: Boolean(cmd.editorLocked),
      position: tf.position || [0, 0, 0],
      rotation: tf.rotation || [0, 0, 0, 1],
      scale: tf.scale || [1, 1, 1],
    });
    for (let i = 0; i < initComps.length; i += 1) {
      const cSpec = initComps[i];
      if (!cSpec?.type) { go.destroy(); return { ok: false, code: 'INVALID_COMPONENT_SPEC', message: `components[${i}] 缺少合法 type` }; }
      const ins = registry.instantiate(cSpec.type, cSpec.props || {}, { enabled: cSpec.enabled !== false });
      if (!ins.ok) { go.destroy(); return ins; }
      registry.ensureRequiredComponents(go, cSpec.type);
      go.addComponent(ins.component);
    }
    world.flushTransforms();
    const spawnedId = go.id;
    return {
      ok: true,
      result: { id: spawnedId, name: go.name },
      affectedIds: [spawnedId],
      undo: () => { world.findById(spawnedId)?.destroy(); },
      redo: () => applyPrimitiveTransactionOp({ ...cmd, id: spawnedId }, { world, registry, prefabLibrary }),
    };
  }

  if (op === FT_TRANSACTION_OPS.DESTROY) {
    const go = world.findById(cmd.id);
    if (!go) return { ok: false, code: 'OBJECT_NOT_FOUND', message: `对象 "${cmd.id}" 不存在` };
    const lk = checkLocked(go, cmd); if (lk) return lk;
    const snapshot = serializeGameObjectSubtree(go, { registry, includeRootParentId: true });
    const affectedIds = snapshot.map((o) => o.id);
    const targetId = go.id;
    go.destroy();
    return {
      ok: true,
      result: { destroyedIds: affectedIds },
      affectedIds,
      undo: () => { restoreSubtreeIntoWorld(world, snapshot, { registry }); },
      redo: () => { world.findById(targetId)?.destroy(); },
    };
  }

  if (op === FT_TRANSACTION_OPS.REPARENT) {
    const go = world.findById(cmd.id);
    if (!go) return { ok: false, code: 'OBJECT_NOT_FOUND', message: `对象 "${cmd.id}" 不存在` };
    const lk = checkLocked(go, cmd); if (lk) return lk;
    const newParent = cmd.newParentId ? world.findById(cmd.newParentId) : null;
    if (cmd.newParentId && !newParent) return { ok: false, code: 'PARENT_NOT_FOUND', message: `父节点 "${cmd.newParentId}" 不存在` };
    const oldParentId = go.transform.parent?.gameObject?.id || null;
    const prevTf = readTransformSnapshot(go.transform);
    try {
      go.transform.setParent(newParent ? newParent.transform : null, Boolean(cmd.worldPositionStays));
    } catch (err) {
      return { ok: false, code: 'INVALID_REPARENT', message: String(err?.message || err) };
    }
    world.flushTransforms();
    const nextTf = readTransformSnapshot(go.transform);
    const restorePose = (parentId, tfSnap) => {
      const cur = world.findById(cmd.id);
      if (!cur) return;
      const pGo = parentId ? world.findById(parentId) : null;
      cur.transform.setParent(pGo ? pGo.transform : null, false);
      cur.transform.setLocalPosition(...tfSnap.position);
      cur.transform.setLocalRotation(...tfSnap.rotation);
      cur.transform.setLocalScale(...tfSnap.scale);
      world.flushTransforms();
    };
    return {
      ok: true,
      result: { id: go.id, parentId: cmd.newParentId || null },
      affectedIds: [go.id],
      undo: () => restorePose(oldParentId, prevTf),
      redo: () => restorePose(cmd.newParentId || null, nextTf),
    };
  }

  if (op === FT_TRANSACTION_OPS.SET_ACTIVE) {
    const go = world.findById(cmd.id);
    if (!go) return { ok: false, code: 'OBJECT_NOT_FOUND', message: `对象 "${cmd.id}" 不存在` };
    const prev = go.activeSelf, next = Boolean(cmd.activeSelf);
    go.setActive(next);
    return { ok: true, result: { id: go.id, activeSelf: next }, affectedIds: [go.id], undo: () => world.findById(cmd.id)?.setActive(prev), redo: () => world.findById(cmd.id)?.setActive(next) };
  }
  if (op === FT_TRANSACTION_OPS.SET_EDITOR_LOCKED) {
    const go = world.findById(cmd.id);
    if (!go) return { ok: false, code: 'OBJECT_NOT_FOUND', message: `对象 "${cmd.id}" 不存在` };
    const prev = go.editorLocked, next = Boolean(cmd.editorLocked);
    go.setEditorLocked(next);
    return { ok: true, result: { id: go.id, editorLocked: next }, affectedIds: [go.id], undo: () => world.findById(cmd.id)?.setEditorLocked(prev), redo: () => world.findById(cmd.id)?.setEditorLocked(next) };
  }
  if (op === FT_TRANSACTION_OPS.SET_TAGS) {
    const go = world.findById(cmd.id);
    if (!go) return { ok: false, code: 'OBJECT_NOT_FOUND', message: `对象 "${cmd.id}" 不存在` };
    const prevTags = go.tags, nextTags = normalizeGameplayTags(cmd.tags);
    go.setTags(nextTags);
    return { ok: true, result: { id: go.id, tags: nextTags }, affectedIds: [go.id], undo: () => world.findById(cmd.id)?.setTags(prevTags), redo: () => world.findById(cmd.id)?.setTags(nextTags) };
  }

  if (op === FT_TRANSACTION_OPS.ADD_COMPONENT) {
    const go = world.findById(cmd.id);
    if (!go) return { ok: false, code: 'OBJECT_NOT_FOUND', message: `对象 "${cmd.id}" 不存在` };
    if (!registry) return { ok: false, code: 'NO_REGISTRY', message: '事务总线未绑定 FtComponentRegistry' };
    const res = registry.instantiate(cmd.type, cmd.props || {}, { enabled: cmd.enabled !== false });
    if (!res.ok) return res;
    const autoAdded = registry.ensureRequiredComponents(go, cmd.type);
    go.addComponent(res.component);
    let addedInstances = [...autoAdded, res.component];
    return {
      ok: true,
      result: { id: go.id, type: res.component.componentType, autoAdded: autoAdded.map((c) => c.componentType) },
      affectedIds: [go.id],
      undo: () => {
        const cur = world.findById(cmd.id);
        if (!cur) return;
        for (let i = addedInstances.length - 1; i >= 0; i -= 1) {
          const inst = addedInstances[i];
          if (cur.components.includes(inst)) cur.removeComponent(inst);
          else {
            const byType = [...cur.components].reverse().find((c) => c && !c.isDestroyed && c.componentType === inst.componentType);
            if (byType) cur.removeComponent(byType);
          }
        }
        addedInstances = [];
      },
      redo: () => {
        const cur = world.findById(cmd.id);
        if (!cur) return;
        const r = registry.instantiate(cmd.type, cmd.props || {}, { enabled: cmd.enabled !== false });
        if (!r.ok) return;
        const reAuto = registry.ensureRequiredComponents(cur, cmd.type);
        cur.addComponent(r.component);
        addedInstances = [...reAuto, r.component];
      },
    };
  }

  if (op === FT_TRANSACTION_OPS.REMOVE_COMPONENT) {
    const go = world.findById(cmd.id);
    if (!go) return { ok: false, code: 'OBJECT_NOT_FOUND', message: `对象 "${cmd.id}" 不存在` };
    const comp = go.getComponent(cmd.type);
    if (!comp) return { ok: false, code: 'COMPONENT_NOT_FOUND', message: `对象 "${cmd.id}" 上不存在组件 "${cmd.type}"` };
    const saved = registry ? registry.serializeComponent(comp) : { type: comp.componentType, enabled: comp.enabled, props: cloneFieldValue(comp.props || {}) };
    go.removeComponent(comp);
    return {
      ok: true,
      result: { id: go.id, removedType: saved.type },
      affectedIds: [go.id],
      undo: () => {
        const cur = world.findById(cmd.id);
        if (!cur) return;
        if (registry && registry.has(saved.type)) {
          const r = registry.instantiate(saved.type, saved.props, { enabled: saved.enabled, ignoreReadonly: true });
          if (r.ok) { cur.addComponent(r.component); return; }
        }
        cur.addComponent(new FtDataComponent({ componentType: saved.type, enabled: saved.enabled, props: saved.props }));
      },
      redo: () => { const cur = world.findById(cmd.id); const c = cur?.getComponent(saved.type); if (c) cur.removeComponent(c); },
    };
  }

  if (op === FT_TRANSACTION_OPS.SET_PROPERTY) {
    const go = world.findById(cmd.id);
    if (!go) return { ok: false, code: 'OBJECT_NOT_FOUND', message: `对象 "${cmd.id}" 不存在` };
    const lk = checkLocked(go, cmd); if (lk) return lk;
    const field = String(cmd.field || '');
    if (isForbiddenPropertyKey(field)) return { ok: false, code: 'FORBIDDEN_KEY', message: `禁止非法字段 "${field}"` };
    if (cmd.componentType === 'Transform') {
      const prevVal = readTransformSnapshot(go.transform)[field];
      const applied = writeTransformField(go.transform, field, cmd.value);
      if (!applied.ok) return applied;
      world.flushTransforms();
      return {
        ok: true,
        result: { id: go.id, componentType: 'Transform', field, value: applied.value },
        affectedIds: [go.id],
        undo: () => { const cur = world.findById(cmd.id); if (cur) { writeTransformField(cur.transform, field, prevVal); world.flushTransforms(); } },
        redo: () => { const cur = world.findById(cmd.id); if (cur) { writeTransformField(cur.transform, field, applied.value); world.flushTransforms(); } },
      };
    }
    const comp = go.getComponent(cmd.componentType);
    if (!comp) return { ok: false, code: 'COMPONENT_NOT_FOUND', message: `对象 "${cmd.id}" 上不存在组件 "${cmd.componentType}"` };
    const schema = registry?.getSchema?.(cmd.componentType) || null;
    let nextVal = cloneFieldValue(cmd.value);
    if (schema) {
      const spec = schema.fields[field];
      if (!spec) return { ok: false, code: 'UNKNOWN_FIELD', message: `组件 "${cmd.componentType}" 不存在字段 "${field}"`, allowedValues: Object.keys(schema.fields) };
      if (spec.readonly) return { ok: false, code: 'READONLY_FIELD', message: `字段 "${field}" 为只读` };
      const check = validateFieldValue(spec, cmd.value);
      if (!check.ok) return check;
      nextVal = check.value;
    }
    const prevVal = cloneFieldValue(comp.props?.[field]);
    const prevLink = go.prefabLink ? cloneFieldValue(go.prefabLink) : null;
    if (typeof comp.setProp === 'function') comp.setProp(field, nextVal, schema);
    else if (comp.props) comp.props[field] = cloneFieldValue(nextVal);
    if (prefabLibrary && go.prefabLink) prefabLibrary.recordPropertyOverride(go, cmd.componentType, field, nextVal);
    const writeVal = (v, restoreLink) => {
      const cur = world.findById(cmd.id);
      const c = cur?.getComponent(cmd.componentType);
      if (!c) return;
      if (typeof c.setProp === 'function') c.setProp(field, v, schema);
      else if (c.props) c.props[field] = cloneFieldValue(v);
      if (restoreLink) cur.prefabLink = prevLink ? cloneFieldValue(prevLink) : null;
      else if (prefabLibrary && cur?.prefabLink) prefabLibrary.recordPropertyOverride(cur, cmd.componentType, field, v);
    };
    return { ok: true, result: { id: go.id, componentType: cmd.componentType, field, value: cloneFieldValue(nextVal) }, affectedIds: [go.id], undo: () => writeVal(prevVal, true), redo: () => writeVal(nextVal, false) };
  }

  if (op === FT_TRANSACTION_OPS.INSTANTIATE_PREFAB) {
    if (!prefabLibrary) return { ok: false, code: 'NO_PREFAB_LIBRARY', message: '事务总线未绑定 FtPrefabLibrary' };
    const res = prefabLibrary.instantiatePrefab(world, cmd.prefabId, { parentId: cmd.parentId || null, transform: cmd.transform || null, overrides: cmd.overrides || null, name: cmd.name || null, editorFolderPath: cmd.editorFolderPath ?? null });
    if (!res.ok) return res;
    const rootId = res.root.id;
    const snapshot = serializeGameObjectSubtree(res.root, { registry, includeRootParentId: true });
    const affectedIds = snapshot.map((o) => o.id);
    return { ok: true, result: { rootId, instanceIds: affectedIds, idMap: res.idMap }, affectedIds, undo: () => { world.findById(rootId)?.destroy(); }, redo: () => { restoreSubtreeIntoWorld(world, snapshot, { registry }); } };
  }

  if (op === FT_TRANSACTION_OPS.REVERT_OVERRIDE) {
    if (!prefabLibrary) return { ok: false, code: 'NO_PREFAB_LIBRARY', message: '事务总线未绑定 FtPrefabLibrary' };
    const go = world.findById(cmd.id);
    if (!go) return { ok: false, code: 'OBJECT_NOT_FOUND', message: `对象 "${cmd.id}" 不存在` };
    const prevLink = go.prefabLink ? cloneFieldValue(go.prefabLink) : null;
    const res = prefabLibrary.revertOverride(go, cmd.componentType, cmd.field);
    if (!res.ok) return res;
    const schema = registry?.getSchema?.(cmd.componentType) || null;
    return {
      ok: true,
      result: { id: go.id, componentType: cmd.componentType, field: cmd.field, value: res.nextValue },
      affectedIds: [go.id],
      undo: () => {
        const cur = world.findById(cmd.id);
        const c = cur?.getComponent(cmd.componentType);
        if (c) { if (typeof c.setProp === 'function') c.setProp(cmd.field, res.prevValue, schema); else if (c.props) c.props[cmd.field] = cloneFieldValue(res.prevValue); }
        if (cur) cur.prefabLink = prevLink ? cloneFieldValue(prevLink) : null;
      },
      redo: () => { const cur = world.findById(cmd.id); if (cur) prefabLibrary.revertOverride(cur, cmd.componentType, cmd.field); },
    };
  }

  if (op === FT_TRANSACTION_OPS.APPLY_OVERRIDE) {
    if (!prefabLibrary) return { ok: false, code: 'NO_PREFAB_LIBRARY', message: '事务总线未绑定 FtPrefabLibrary' };
    const go = world.findById(cmd.id);
    if (!go) return { ok: false, code: 'OBJECT_NOT_FOUND', message: `对象 "${cmd.id}" 不存在` };
    const prevLink = go.prefabLink ? cloneFieldValue(go.prefabLink) : null;
    const res = prefabLibrary.applyOverrideToPrefab(world, go, cmd.componentType, cmd.field);
    if (!res.ok) return res;
    const affectedIds = [go.id, ...res.updatedInstances.map((u) => u.id)];
    return {
      ok: true,
      result: { prefabId: res.prefabId, value: res.nextCdoValue, propagatedCount: res.updatedInstances.length },
      affectedIds,
      undo: () => {
        const cur = world.findById(cmd.id);
        if (cur) cur.prefabLink = prevLink ? cloneFieldValue(prevLink) : null;
        prefabLibrary.updatePrefabCdoProperty(
          world,
          res.prefabId,
          res.localNodeId,
          cmd.componentType,
          cmd.field,
          res.prevCdoValue,
          { removeExplicitProp: !res.hadExplicitProp },
        );
      },
      redo: () => { const cur = world.findById(cmd.id); if (cur) prefabLibrary.applyOverrideToPrefab(world, cur, cmd.componentType, cmd.field); },
    };
  }

  return { ok: false, code: 'UNKNOWN_OP', message: `不支持的事务命令 "${op}"`, allowedValues: Object.values(FT_TRANSACTION_OPS) };
}
