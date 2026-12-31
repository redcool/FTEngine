// FtEngineMcpSceneAndObjectHandlers.js — FTEngine MCP 场景树 / 对象检视变换显隐 / 相机控制子处理器（FTEngine v0.7.1.0 · <=250L）。
// 严格位于 FTEngine/editor/ 内，--release 物理剥离 0 B。

import {
  OUTLINER_CATEGORIES,
  classifyOutlinerCategory,
  classifySceneNodeBadge,
  isOutlinerNodeVisible,
  setOutlinerNodeVisible,
} from './OutlinerCategoryClassifier.js';
import { extractObjectInspectionSnapshot } from './ObjectInspectionModel.js';
import {
  createPropertyEditUndoCommand,
  createTransformSnapshotUndoCommand,
  findSceneObjectByUuid,
  focusCameraOnTargetObject,
} from './WorkspaceUndoCommands.js';
import { createInstancedElementPickProxy } from './InstancedPickProxyHelper.js';
import { resolveEditorBackendAdapter } from './FtEditorBackendBridge.js';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function round3(n) {
  return Number((Number(n) || 0).toFixed(4));
}

export function readVec3(v, fallback = [0, 0, 0]) {
  if (!v) return [...fallback];
  return [round3(v.x ?? fallback[0]), round3(v.y ?? fallback[1]), round3(v.z ?? fallback[2])];
}

export function readRotDeg(r) {
  if (!r) return [0, 0, 0];
  return [round3((Number(r.x) || 0) * RAD_TO_DEG), round3((Number(r.y) || 0) * RAD_TO_DEG), round3((Number(r.z) || 0) * RAD_TO_DEG)];
}

function findSceneObject(scene, { uuid, name, instanceId }, backendDeps) {
  if (!scene) return null;
  let base = uuid ? findSceneObjectByUuid(scene, uuid) : null;
  if (!base && name) {
    const targetName = String(name);
    scene.traverse?.((obj) => {
      if (!base && obj && obj.name === targetName) base = obj;
    });
  }
  if (!base) return null;
  if (base.isInstancedMesh && Number.isInteger(instanceId) && instanceId >= 0) {
    return createInstancedElementPickProxy(base, instanceId, backendDeps);
  }
  return base;
}

function applyTransformSnapshot(obj, snap) {
  if (!obj) return;
  if (obj.position && Array.isArray(snap.position)) obj.position.set(snap.position[0], snap.position[1], snap.position[2]);
  if (obj.rotation && Array.isArray(snap.rotationDeg)) {
    obj.rotation.set(snap.rotationDeg[0] * DEG_TO_RAD, snap.rotationDeg[1] * DEG_TO_RAD, snap.rotationDeg[2] * DEG_TO_RAD);
  }
  if (obj.scale && Array.isArray(snap.scale)) obj.scale.set(snap.scale[0], snap.scale[1], snap.scale[2]);
  if (typeof obj.syncToInstancedMesh === 'function') obj.syncToInstancedMesh();
  if (typeof obj.updateMatrixWorld === 'function') obj.updateMatrixWorld(true);
}

/** 创建场景树、对象检视/可撤销变换/显隐与相机位姿控制处理器集合。 */
export function createMcpSceneAndObjectHandlers({ backendAdapter = null, THREE = null, scene, camera, unityWorkspace, physicsWorld, sceneName, triggerRender }) {
  const backendDeps = { backendAdapter, THREE };
  const backend = resolveEditorBackendAdapter(backendDeps);
  const getCommandStack = () => unityWorkspace?.commandStack || null;

  function handleSceneTree(args = {}) {
    if (!scene) return { sceneName: 'None', totalNodes: 0, categories: [] };
    const filterCat = args.category ? String(args.category).toLowerCase() : null;
    const search = args.search ? String(args.search).toLowerCase().trim() : '';
    const limit = Math.max(1, Math.min(500, Math.floor(Number(args.limit) || 120)));

    const buckets = new Map();
    for (const c of OUTLINER_CATEGORIES) buckets.set(c.key, { key: c.key, label: c.label, count: 0, nodes: [] });

    let totalNodes = 0;
    let emitted = 0;
    scene.traverse?.((node) => {
      if (!node || node === scene || node.userData?.ftEditorHelper === true) return;
      const catKey = classifyOutlinerCategory(node);
      if (filterCat && catKey !== filterCat) return;
      const nodeName = String(node.name || node.type || 'Unnamed');
      if (search && !nodeName.toLowerCase().includes(search)) return;
      totalNodes += 1;
      const bucket = buckets.get(catKey) || buckets.get('other');
      bucket.count += 1;
      if (emitted < limit) {
        const badge = classifySceneNodeBadge(node);
        bucket.nodes.push({
          uuid: String(node.uuid || ''),
          name: nodeName,
          type: String(node.type || badge.tag),
          tag: badge.tag,
          visible: isOutlinerNodeVisible(node),
          position: readVec3(node.position),
          instanceCount: node.isInstancedMesh ? Number(node.count || 0) : undefined,
        });
        emitted += 1;
      }
    });

    const categories = Array.from(buckets.values()).filter((b) => b.count > 0 || (filterCat && b.key === filterCat));
    return {
      sceneName: String(sceneName || scene.name || 'ActiveScene'),
      totalNodes,
      returnedNodes: emitted,
      truncated: totalNodes > emitted,
      categories,
    };
  }

  function handleObjectInspect(args = {}) {
    const obj = findSceneObject(scene, args, backendDeps);
    if (!obj) throw new Error(`OBJECT_NOT_FOUND: ${args.name || args.uuid}`);
    const snap = extractObjectInspectionSnapshot(obj, physicsWorld || null);
    let bounds = null;
    if (backend.hasBackend && !obj.isInstancedElementProxy) {
      const box = backend.computeObjectWorldBox(obj);
      if (box && !box.isEmpty?.()) bounds = { min: readVec3(box.min), max: readVec3(box.max) };
    } else if (obj.userData?.ftInstanceWorldAabb) {
      const a = obj.userData.ftInstanceWorldAabb;
      bounds = { min: readVec3(a.min), max: readVec3(a.max) };
    }
    return {
      uuid: String(obj.uuid || ''),
      name: String(obj.name || ''),
      type: String(obj.type || (obj.isInstancedElementProxy ? 'InstancedElementProxy' : 'Object3D')),
      category: classifyOutlinerCategory(obj),
      visible: isOutlinerNodeVisible(obj),
      position: readVec3(obj.position),
      rotationDeg: readRotDeg(obj.rotation),
      scale: readVec3(obj.scale, [1, 1, 1]),
      bounds,
      instanceCount: obj.isInstancedMesh ? Number(obj.count || 0) : undefined,
      instanceId: obj.isInstancedElementProxy ? obj.instanceId : undefined,
      inspection: snap,
    };
  }

  function handleObjectTransform(args = {}) {
    const obj = findSceneObject(scene, args, backendDeps);
    if (!obj) throw new Error(`OBJECT_NOT_FOUND: ${args.name || args.uuid}`);
    const before = { position: readVec3(obj.position), rotationDeg: readRotDeg(obj.rotation), scale: readVec3(obj.scale, [1, 1, 1]) };
    const after = {
      position: Array.isArray(args.position) ? args.position.map(Number) : [...before.position],
      rotationDeg: Array.isArray(args.rotationDeg) ? args.rotationDeg.map(Number) : [...before.rotationDeg],
      scale: Array.isArray(args.scale) ? args.scale.map(Number) : [...before.scale],
    };

    const stack = getCommandStack();
    const cmd = createTransformSnapshotUndoCommand({
      obj,
      beforeTransform: before,
      afterTransform: after,
      mode: 'mcp_transform',
      applySnapshot: applyTransformSnapshot,
      onAfterApply: () => {
        unityWorkspace?.refreshInspector?.();
        triggerRender();
      },
    });
    if (stack && typeof stack.execute === 'function') stack.execute(cmd);
    else cmd.do();

    return {
      uuid: String(obj.uuid || ''),
      name: String(obj.name || ''),
      before,
      after: { position: readVec3(obj.position), rotationDeg: readRotDeg(obj.rotation), scale: readVec3(obj.scale, [1, 1, 1]) },
      recordedUndo: Boolean(stack),
      undoCount: stack?.getUndoCount?.() ?? 0,
    };
  }

  function handleObjectSetVisibility(args = {}) {
    const obj = findSceneObject(scene, args, backendDeps);
    if (!obj) throw new Error(`OBJECT_NOT_FOUND: ${args.name || args.uuid}`);
    const beforeValue = isOutlinerNodeVisible(obj);
    const afterValue = Boolean(args.visible);
    const stack = getCommandStack();
    if (stack && typeof stack.execute === 'function') {
      stack.execute(createPropertyEditUndoCommand({
        obj,
        field: 'visible',
        beforeValue,
        afterValue,
        onAfterApply: () => {
          unityWorkspace?.refreshOutliner?.();
          unityWorkspace?.refreshInspector?.();
          triggerRender();
        },
      }));
    } else {
      setOutlinerNodeVisible(obj, afterValue);
      triggerRender();
    }
    return { uuid: String(obj.uuid || ''), name: String(obj.name || ''), beforeVisible: beforeValue, visible: isOutlinerNodeVisible(obj), recordedUndo: Boolean(stack) };
  }

  function handleCameraGet() {
    if (!camera) throw new Error('NO_ACTIVE_CAMERA');
    let dir = [0, 0, -1];
    if (typeof camera.getWorldDirection === 'function' && backend.hasBackend) {
      dir = readVec3(camera.getWorldDirection(backend.math.createVec3()));
    }
    return {
      position: readVec3(camera.position),
      direction: dir,
      fov: round3(camera.fov ?? 60),
      near: round3(camera.near ?? 0.1),
      far: round3(camera.far ?? 1000),
      aspect: round3(camera.aspect ?? 1.7778),
    };
  }

  function handleCameraSetPose(args = {}) {
    if (!camera) throw new Error('NO_ACTIVE_CAMERA');
    camera.position.set(args.position[0], args.position[1], args.position[2]);
    if (Array.isArray(args.target) && typeof camera.lookAt === 'function') {
      camera.lookAt(args.target[0], args.target[1], args.target[2]);
    }
    if (typeof args.fov === 'number' && 'fov' in camera) {
      camera.fov = args.fov;
      camera.updateProjectionMatrix?.();
    }
    camera.updateMatrixWorld?.(true);
    triggerRender();
    return handleCameraGet();
  }

  function handleCameraFocusObject(args = {}) {
    if (!camera) throw new Error('NO_ACTIVE_CAMERA');
    const obj = findSceneObject(scene, args, backendDeps);
    if (!obj) throw new Error(`OBJECT_NOT_FOUND: ${args.name || args.uuid}`);
    if (!focusCameraOnTargetObject(backendAdapter || THREE, camera, obj) && obj.position) {
      camera.lookAt?.(obj.position.x, obj.position.y, obj.position.z);
    }
    camera.updateMatrixWorld?.(true);
    triggerRender();
    return { focused: true, targetName: String(obj.name || ''), camera: handleCameraGet() };
  }

  return {
    'ftengine.scene.tree': handleSceneTree,
    'ftengine.object.inspect': handleObjectInspect,
    'ftengine.object.transform': handleObjectTransform,
    'ftengine.object.set_visibility': handleObjectSetVisibility,
    'ftengine.camera.get': handleCameraGet,
    'ftengine.camera.set_pose': handleCameraSetPose,
    'ftengine.camera.focus_object': handleCameraFocusObject,
  };
}
