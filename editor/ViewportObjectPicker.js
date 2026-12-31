// ViewportObjectPicker.js — 暂停/编辑态 3D 视口精准点选拾取与碰撞体射线拾取（FTEngine v0.6.3.0 · 决策 #87 B3 · <= 235L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 自动过滤天空盒/雾盒/透明辅助片/超大地界盒，直选具体建筑/角色/道具；Col 模式下支持直接点选物理碰撞体并在 Inspector 检视。

import {
  isNonSelectableEnvironmentNode,
  resolveSemanticPickTarget,
  resolveInstancedOrSemanticPickTarget,
  prepareInstancedMeshesForRaycast,
  pickPhysicsColliderAlongRay,
} from './ViewportPickFilterAndColliderRay.js';
import { resolveEditorBackendAdapter } from './FtEditorBackendBridge.js';

export { isNonSelectableEnvironmentNode, resolveSemanticPickTarget, resolveInstancedOrSemanticPickTarget, prepareInstancedMeshesForRaycast, pickPhysicsColliderAlongRay };

/**
 * 创建 3D 视口鼠标 Raycaster 物体拾取器与 3D 选中高亮框。
 */
export function createViewportObjectPicker({
  backendAdapter = null,
  THREE = null,
  scene = null,
  camera = null,
  canvas = null,
  physicsWorld = null,
  extraColliders = null,
  isPickingAllowed = () => true,
  isCollidersPickable = () => false,
  highlightColor = 0xf59e0b,
  dragThresholdPx = 5,
  onSelectObject = null,
} = {}) {
  const backendDeps = { backendAdapter, THREE };
  const backend = resolveEditorBackendAdapter(backendDeps);
  const raycaster = backend.createRaycaster();
  const ndcVec = backend.math.createVec2();
  const dragLimitSq = Math.max(4, Number(dragThresholdPx) * Number(dragThresholdPx));

  let selectedObject = null;
  let boxHelper = null;
  let colliderProxyBox = null;
  let attached = false;
  let disposed = false;
  let downX = 0;
  let downY = 0;
  let trackingPointer = false;

  function ensureBoxHelper(target) {
    if (!backend.hasBackend || !scene || disposed) return;
    if (!target) {
      if (boxHelper) boxHelper.visible = false;
      return;
    }
    let boxTarget = target;
    const proxyAabb = target.userData?.ftInstanceWorldAabb || target.userData?.ftColliderAabb || null;
    if (proxyAabb) {
      const bb = proxyAabb;
      if (!colliderProxyBox) {
        colliderProxyBox = backend.createUnitBoxMesh();
        if (colliderProxyBox) {
          colliderProxyBox.visible = false;
          colliderProxyBox.userData = { ftEditorHelper: true, ftNonPickable: true, ftSkipPbrConvert: true };
        }
      }
      if (colliderProxyBox) {
        colliderProxyBox.position.set((bb.min.x + bb.max.x) * 0.5, (bb.min.y + bb.max.y) * 0.5, (bb.min.z + bb.max.z) * 0.5);
        colliderProxyBox.scale.set(
          Math.max(0.06, bb.max.x - bb.min.x),
          Math.max(0.06, bb.max.y - bb.min.y),
          Math.max(0.06, bb.max.z - bb.min.z),
        );
        colliderProxyBox.updateMatrixWorld?.(true);
        boxTarget = colliderProxyBox;
      }
    }
    if (!boxHelper) {
      boxHelper = backend.createBoxHelper(boxTarget, highlightColor);
      if (!boxHelper) return;
      boxHelper.name = '__FtEditorSelectionBoxHelper__';
      boxHelper.renderOrder = 998;
      boxHelper.userData = { ftEditorHelper: true, ftSkipPbrConvert: true };
      if (boxHelper.material) {
        boxHelper.material.depthTest = false;
        boxHelper.material.transparent = true;
        boxHelper.material.opacity = 0.95;
        boxHelper.material.userData = { ftEditorHelper: true, ftSkipPbrConvert: true };
      }
      scene.add(boxHelper);
    } else if (typeof boxHelper.setFromObject === 'function') {
      boxHelper.setFromObject(boxTarget);
    }
    boxHelper.visible = true;
  }

  function updateHighlight() {
    if (disposed || !boxHelper) return;
    if (!selectedObject || selectedObject.visible === false) {
      boxHelper.visible = false;
      return;
    }
    if (selectedObject.userData?.ftInstanceWorldAabb || selectedObject.userData?.ftColliderAabb) {
      ensureBoxHelper(selectedObject);
      return;
    }
    if (typeof boxHelper.setFromObject === 'function') boxHelper.setFromObject(selectedObject);
    else if (typeof boxHelper.update === 'function') boxHelper.update();
    boxHelper.visible = true;
  }

  function setSelectedObject(obj, { notify = false } = {}) {
    selectedObject = obj || null;
    ensureBoxHelper(selectedObject);
    if (notify && typeof onSelectObject === 'function') onSelectObject(selectedObject);
    return selectedObject;
  }

  function pickAtNdc(ndcX, ndcY) {
    if (disposed || !scene || !camera || !raycaster) return null;
    ndcVec.set(Number(ndcX) || 0, Number(ndcY) || 0);
    raycaster.setFromCamera(ndcVec, camera);

    // 0. 射线前自动补全全部可见 InstancedMesh 的 boundingBox / boundingSphere（彻底根治远离原点合批建筑漏选）
    prepareInstancedMeshesForRaycast(scene, isNonSelectableEnvironmentNode);

    // 1. 常规与 InstancedMesh 单实例级 3D 网格拾取（跳过天空盒/雾盒/透明片/巨型边界盒）
    let meshPick = null;
    const hits = raycaster.intersectObjects(scene.children || [], true);
    for (let i = 0; i < hits.length; i += 1) {
      const hitObj = hits[i]?.object;
      if (!hitObj || isNonSelectableEnvironmentNode(hitObj)) continue;
      if (!hitObj.isMesh && !hitObj.isSkinnedMesh && !hitObj.isInstancedMesh && !hitObj.isSprite) continue;
      const target = resolveInstancedOrSemanticPickTarget(hits[i], backendDeps);
      meshPick = {
        object: target, hitObject: hitObj,
        instanceId: Number.isInteger(hits[i].instanceId) ? hits[i].instanceId : null,
        distance: hits[i].distance, point: hits[i].point || null, isColliderPick: false,
      };
      break;
    }

    // 2. Col 模式下同步对 PhysicsWorld 静态/动态碰撞体执行精准射线求交
    let colPick = null;
    const allowCol = typeof isCollidersPickable === 'function' ? isCollidersPickable() : Boolean(isCollidersPickable);
    if (allowCol && (physicsWorld || extraColliders) && raycaster.ray?.origin && raycaster.ray?.direction) {
      colPick = pickPhysicsColliderAlongRay(raycaster.ray.origin, raycaster.ray.direction, { physicsWorld, extraColliders, scene });
    }

    let chosen = meshPick;
    if (colPick && (!meshPick || colPick.distance <= meshPick.distance + 0.25)) {
      chosen = colPick;
    }
    if (!chosen) return null;
    setSelectedObject(chosen.object, { notify: true });
    return chosen;
  }

  function pickAtClientPoint(clientX, clientY) {
    if (!canvas || typeof canvas.getBoundingClientRect !== 'function') return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1);
    return pickAtNdc(ndcX, ndcY);
  }

  function onPointerDown(ev) {
    if (disposed || !ev || ev.button !== 0 || ev.altKey) return;
    if (typeof isPickingAllowed === 'function' && !isPickingAllowed()) return;
    trackingPointer = true;
    downX = Number(ev.clientX) || 0;
    downY = Number(ev.clientY) || 0;
  }

  function onPointerUp(ev) {
    if (!trackingPointer) return;
    trackingPointer = false;
    if (disposed || !ev || ev.button !== 0 || ev.altKey) return;
    if (typeof isPickingAllowed === 'function' && !isPickingAllowed()) return;
    const dx = (Number(ev.clientX) || 0) - downX;
    const dy = (Number(ev.clientY) || 0) - downY;
    if (dx * dx + dy * dy > dragLimitSq) return;
    pickAtClientPoint(ev.clientX, ev.clientY);
  }

  function attach() {
    if (attached || disposed || !canvas || typeof canvas.addEventListener !== 'function') return false;
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointerup', onPointerUp);
    attached = true;
    return true;
  }

  function detach() {
    if (!attached) return;
    if (canvas && typeof canvas.removeEventListener === 'function') {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
    }
    attached = false;
    trackingPointer = false;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    detach();
    if (boxHelper && scene && typeof scene.remove === 'function') scene.remove(boxHelper);
    if (boxHelper?.geometry) backend.disposeResource(boxHelper.geometry);
    if (boxHelper?.material) backend.disposeResource(boxHelper.material);
    if (colliderProxyBox?.geometry) backend.disposeResource(colliderProxyBox.geometry);
    boxHelper = null;
    colliderProxyBox = null;
    selectedObject = null;
  }

  attach();

  return {
    get attached() { return attached; },
    get selectedObject() { return selectedObject; },
    get boxHelper() { return boxHelper; },
    attach, detach, setSelectedObject, updateHighlight, pickAtNdc, pickAtClientPoint, dispose,
  };
}
