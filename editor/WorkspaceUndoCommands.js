// WorkspaceUndoCommands.js — FTEditor 场景内工作台撤销/重做命令构造器与快捷键判定纯核（FTEngine v0.6.6.0 · 决策 #100 · <= 180L）。
// 严格零 DOM，位于 FTEngine/editor/ 内，正式发包 0 B 物理剥离；
// 完整支持普通 Object3D、InstancedElementPickProxy（单实例 setMatrixAt 写回/恢复）、材质/PBR、显隐与分类批量显隐。

import {
  extractObjectInspectionSnapshot,
  applyObjectInspectorEdit,
  findLinkedCollider,
  toHexColor,
} from './ObjectInspectionModel.js';
import { isOutlinerNodeVisible, setOutlinerNodeVisible } from './OutlinerCategoryClassifier.js';
import { resolveEditorBackendAdapter } from './FtEditorBackendBridge.js';

const RAD_TO_DEG = 180 / Math.PI;

/**
 * 读取任意 Inspector 字段当前值（在修改前捕获 beforeValue，确保 100% 无损撤销）。
 */
export function readObjectInspectorFieldValue(obj, field, { physicsWorld = null } = {}) {
  if (!obj || typeof obj !== 'object') return undefined;
  const mat = Array.isArray(obj.material) ? obj.material[0] : (obj.material || null);
  if (field === 'name') return String(obj.name ?? '');
  if (field === 'visible') return isOutlinerNodeVisible(obj);
  if (field === 'layerMask') return Number(obj.layers?.mask ?? obj.layerMask ?? 1);
  if (field.startsWith('pos.') && obj.position) return Number(obj.position[field.slice(4)] ?? 0);
  if (field.startsWith('rotDeg.') && obj.rotation) return Number(obj.rotation[field.slice(7)] ?? 0) * RAD_TO_DEG;
  if (field.startsWith('scale.') && obj.scale) return Number(obj.scale[field.slice(6)] ?? 1);
  if (field === 'castShadow') return Boolean(obj.castShadow);
  if (field === 'receiveShadow') return Boolean(obj.receiveShadow);
  if (field === 'mat.color' && mat?.color) return toHexColor(mat.color);
  if (field === 'mat.emissive' && mat?.emissive) return toHexColor(mat.emissive, '#000000');
  if (field === 'mat.emissiveIntensity' && mat) return Number(mat.emissiveIntensity ?? 1);
  if (field === 'mat.roughness' && mat) return Number(mat.roughness ?? 0.5);
  if (field === 'mat.metalness' && mat) return Number(mat.metalness ?? 0);
  if (field === 'mat.side' && mat) return Number(mat.side ?? 0);
  if (field === 'mat.transparent' && mat) return Boolean(mat.transparent);
  if (field === 'mat.opacity' && mat) return Number(mat.opacity ?? 1);
  if (field.startsWith('pbr.') && mat?.userData?.ftPbrUniforms) {
    const uMap = {
      rainWetness: 'uFtRainWetness', snowAmount: 'uFtSnowAmount', detailNormalStrength: 'uFtDetailNormalStrength',
      sssStrength: 'uFtSssStrength', ditherOpacity: 'uFtDitherOpacity', interiorFloor: 'uFtInteriorFloor',
    };
    const uName = uMap[field.slice(4)];
    return uName && mat.userData.ftPbrUniforms[uName] ? Number(mat.userData.ftPbrUniforms[uName].value) : undefined;
  }
  if (field === 'collider.enabled') {
    const found = findLinkedCollider(obj, physicsWorld);
    return found?.record ? found.record.userData?.colliderDisabled !== true : undefined;
  }
  if (field.startsWith('comp.')) {
    const snap = extractObjectInspectionSnapshot(obj, physicsWorld);
    const rest = field.slice(5);
    const dot = rest.indexOf('.');
    if (dot <= 0 || !snap?.components) return undefined;
    const compIdx = Number(rest.slice(0, dot));
    const key = rest.slice(dot + 1);
    const comp = snap.components.find((c) => c.index === compIdx);
    if (!comp) return undefined;
    if (key === 'enabled') return Boolean(comp.enabled);
    const subAxis = key.endsWith('.x') || key.endsWith('.y') || key.endsWith('.z') ? key.slice(-1) : null;
    const baseKey = subAxis ? key.slice(0, -2) : key;
    const fld = comp.fields.find((f) => f.key === baseKey);
    if (!fld) return undefined;
    if (subAxis && Array.isArray(fld.value)) return Number(fld.value[subAxis === 'x' ? 0 : subAxis === 'y' ? 1 : 2] ?? 0);
    return fld.value;
  }
  return undefined;
}

/**
 * 构造可自动合并的 Inspector 属性编辑命令（兼容 Object3D 与 InstancedElementPickProxy 单实例 setMatrixAt）。
 */
export function createPropertyEditUndoCommand({
  obj,
  field,
  beforeValue,
  afterValue,
  physicsWorld = null,
  onAfterApply = null,
  timestampMs,
}) {
  const objId = String(obj?.uuid || obj?.id || obj?.name || 'obj');
  const label = `${String(obj?.name || 'Object')} · ${field}`;
  const isMergeable =
    field.startsWith('pos.') || field.startsWith('rotDeg.') || field.startsWith('scale.') ||
    field.startsWith('mat.') || field.startsWith('pbr.') || field.startsWith('comp.');
  let latestValue = afterValue;

  return {
    label,
    mergeKey: isMergeable ? `prop:${objId}:${field}` : null,
    timestampMs,
    do() {
      applyObjectInspectorEdit(obj, field, latestValue, { physicsWorld });
      if (typeof onAfterApply === 'function') onAfterApply(obj, field, latestValue, 'do');
    },
    undo() {
      applyObjectInspectorEdit(obj, field, beforeValue, { physicsWorld });
      if (typeof onAfterApply === 'function') onAfterApply(obj, field, beforeValue, 'undo');
    },
    merge(nextCmd) {
      if (nextCmd && typeof nextCmd._getLatestValue === 'function') {
        latestValue = nextCmd._getLatestValue();
      }
    },
    _getLatestValue: () => latestValue,
  };
}

/**
 * 构造 Outliner 分类或批量显隐切换命令（逐节点保存原显隐状态，1 次撤销精准还原）。
 */
export function createBatchVisibilityUndoCommand({
  label = 'Toggle Visibility',
  nodes = [],
  nextVisible = true,
  onAfterApply = null,
  timestampMs,
}) {
  const records = [];
  for (let i = 0; i < nodes.length; i += 1) {
    if (!nodes[i]) continue;
    records.push({ node: nodes[i], prev: isOutlinerNodeVisible(nodes[i]) });
  }
  const targetVis = Boolean(nextVisible);
  return {
    label,
    mergeKey: null,
    timestampMs,
    do() {
      for (let i = 0; i < records.length; i += 1) setOutlinerNodeVisible(records[i].node, targetVis);
      if (typeof onAfterApply === 'function') onAfterApply(records, targetVis, 'do');
    },
    undo() {
      for (let i = records.length - 1; i >= 0; i -= 1) setOutlinerNodeVisible(records[i].node, records[i].prev);
      if (typeof onAfterApply === 'function') onAfterApply(records, null, 'undo');
    },
  };
}

/**
 * 判断当前键盘事件焦点是否处于文本输入控件（输入时不抢占浏览器原生文本撤销，blur 或滑块/视口焦点时 100% 响应场景撤销）。
 */
export function isTextEditingInputTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.isContentEditable === true) return true;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const t = String(target.type || 'text').toLowerCase();
    return t !== 'range' && t !== 'checkbox' && t !== 'radio' && t !== 'button' && t !== 'color';
  }
  return false;
}

/**
 * 匹配标准跨平台编辑器撤销/重做快捷键（Ctrl/Cmd+Z → undo；Ctrl+Y / Ctrl+Shift+Z / Cmd+Shift+Z → redo）。
 */
export function matchUndoRedoShortcut(ev) {
  if (!ev || ev.altKey) return null;
  const mod = Boolean(ev.ctrlKey || ev.metaKey);
  if (!mod) return null;
  const k = String(ev.key || '').toLowerCase();
  if (k === 'z') return ev.shiftKey ? 'redo' : 'undo';
  if (k === 'y' && !ev.shiftKey) return 'redo';
  return null;
}

/** 构造 3D Gizmo 整体 Transform 原子撤销/重做命令（支持 Object3D 与 InstancedElementPickProxy）。 */
export function createTransformSnapshotUndoCommand({ obj, beforeTransform, afterTransform, mode = 'translate', applySnapshot, onAfterApply = null }) {
  const b = { position: [...beforeTransform.position], rotationDeg: [...beforeTransform.rotationDeg], scale: [...beforeTransform.scale] };
  const a = { position: [...afterTransform.position], rotationDeg: [...afterTransform.rotationDeg], scale: [...afterTransform.scale] };
  return {
    label: `${String(obj?.name || 'Object')} · Gizmo(${mode})`,
    mergeKey: null,
    do() { applySnapshot(obj, a); onAfterApply?.(obj, 'do'); },
    undo() { applySnapshot(obj, b); onAfterApply?.(obj, 'undo'); },
  };
}

/** 构造 Ctrl+D 场景节点复制撤销/重做命令（原物体偏移 +1.0m X，Undo 精确移除）。 */
export function createDuplicateObjectUndoCommand({ sourceObj, parent = null, onAfterApply = null }) {
  if (!sourceObj || sourceObj.isInstancedElementProxy || typeof sourceObj.clone !== 'function') return null;
  const host = parent || sourceObj.parent || null;
  if (!host || typeof host.add !== 'function') return null;
  const clone = sourceObj.clone(true);
  clone.name = `${sourceObj.name || 'Object'}_Copy`;
  if (clone.position) clone.position.x = (Number(clone.position.x) || 0) + 1.0;
  return {
    label: `复制 · ${clone.name}`,
    clone,
    mergeKey: null,
    do() { host.add(clone); onAfterApply?.(clone, 'do'); },
    undo() { host.remove?.(clone); onAfterApply?.(sourceObj, 'undo'); },
  };
}

/** 按 UUID/ID 遍历场景查找节点。 */
export function findSceneObjectByUuid(threeScene, uuid) {
  if (!uuid || !threeScene) return null;
  let found = null;
  const visit = (node) => {
    if (!node || found) return;
    if (String(node.uuid || node.id || '') === String(uuid)) { found = node; return; }
    const kids = node.children || [];
    for (let i = 0; i < kids.length; i += 1) visit(kids[i]);
  };
  visit(threeScene);
  return found;
}

/** 将相机聚焦至目标物体（支持跨 3D 驱动或旧版 THREE，优先使用 InstancedElementProxy 或碰撞体世界 AABB）。 */
export function focusCameraOnTargetObject(backendAdapterOrThree, threeCamera, target) {
  const backend = resolveEditorBackendAdapter(backendAdapterOrThree);
  if (!backend.hasBackend || !threeCamera || !target) return false;
  const proxyAabb = target.userData?.ftInstanceWorldAabb || target.userData?.ftColliderAabb || null;
  let center = null;
  let sizeLen = 0;
  if (proxyAabb) {
    center = backend.math.createVec3((proxyAabb.min.x + proxyAabb.max.x) * 0.5, (proxyAabb.min.y + proxyAabb.max.y) * 0.5, (proxyAabb.min.z + proxyAabb.max.z) * 0.5);
    sizeLen = Math.hypot(proxyAabb.max.x - proxyAabb.min.x, proxyAabb.max.y - proxyAabb.min.y, proxyAabb.max.z - proxyAabb.min.z);
  } else if (target.position) {
    const box = backend.computeObjectWorldBox(target);
    if (!box) return false;
    center = box.isEmpty() ? target.position.clone() : box.getCenter(backend.math.createVec3());
    const size = box.isEmpty() ? backend.math.createVec3(2, 2, 2) : box.getSize(backend.math.createVec3());
    sizeLen = size.length();
  }
  if (!center) return false;
  const offset = backend.math.createVec3(threeCamera.position.x, threeCamera.position.y, threeCamera.position.z).sub(center);
  if (offset.lengthSq() < 0.01) offset.set(1, 0.7, 1);
  offset.normalize().multiplyScalar(Math.max(3.2, sizeLen * 1.35));
  threeCamera.position.copy(center).add(offset);
  threeCamera.lookAt(center);
  return true;
}
