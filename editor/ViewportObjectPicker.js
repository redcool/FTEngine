// ViewportObjectPicker.js — 暂停/编辑态 3D 视口鼠标 Raycaster 点选拾取与高亮包围盒（FTEngine v0.6.0.0 · 决策 #84 B1 · <= 230L）。
// 严格位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 支持暂停后直接点击 3D 画布精准拾取场景物体，自动跳过编辑器辅助线框/不可见节点，渲染 3D 高亮 BoxHelper 并双向同步 Outliner & Inspector。

function isEditorHelperOrHidden(obj) {
  let cur = obj;
  while (cur) {
    if (cur.visible === false) return true;
    if (cur.userData?.ftEditorHelper === true || cur.userData?.ftNonPickable === true) return true;
    cur = cur.parent || null;
  }
  return false;
}

function resolvePickTarget(hitObj) {
  let cur = hitObj;
  while (cur) {
    if (cur.userData?.ftPickTarget && typeof cur.userData.ftPickTarget === 'object') {
      return cur.userData.ftPickTarget;
    }
    cur = cur.parent || null;
  }
  return hitObj;
}

/**
 * 创建 3D 视口鼠标 Raycaster 物体拾取器与 3D 选中高亮框。
 */
export function createViewportObjectPicker({
  THREE = null,
  scene = null,
  camera = null,
  canvas = null,
  isPickingAllowed = () => true,
  highlightColor = 0xf59e0b,
  dragThresholdPx = 5,
  onSelectObject = null,
} = {}) {
  const raycaster = THREE?.Raycaster ? new THREE.Raycaster() : null;
  const ndcVec = THREE?.Vector2 ? new THREE.Vector2() : { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } };
  const dragLimitSq = Math.max(4, Number(dragThresholdPx) * Number(dragThresholdPx));

  let selectedObject = null;
  let boxHelper = null;
  let attached = false;
  let disposed = false;
  let downX = 0;
  let downY = 0;
  let trackingPointer = false;

  function ensureBoxHelper(target) {
    if (!THREE?.BoxHelper || !scene || disposed) return;
    if (!target) {
      if (boxHelper) boxHelper.visible = false;
      return;
    }
    if (!boxHelper) {
      boxHelper = new THREE.BoxHelper(target, highlightColor);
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
      boxHelper.setFromObject(target);
    }
    boxHelper.visible = true;
  }

  function updateHighlight() {
    if (disposed || !boxHelper) return;
    if (!selectedObject || selectedObject.visible === false) {
      boxHelper.visible = false;
      return;
    }
    if (typeof boxHelper.setFromObject === 'function') {
      boxHelper.setFromObject(selectedObject);
    } else if (typeof boxHelper.update === 'function') {
      boxHelper.update();
    }
    boxHelper.visible = true;
  }

  function setSelectedObject(obj, { notify = false } = {}) {
    selectedObject = obj || null;
    ensureBoxHelper(selectedObject);
    if (notify && typeof onSelectObject === 'function') {
      onSelectObject(selectedObject);
    }
    return selectedObject;
  }

  function pickAtNdc(ndcX, ndcY) {
    if (disposed || !scene || !camera || !raycaster) return null;
    ndcVec.set(Number(ndcX) || 0, Number(ndcY) || 0);
    raycaster.setFromCamera(ndcVec, camera);
    const hits = raycaster.intersectObjects(scene.children || [], true);
    for (let i = 0; i < hits.length; i += 1) {
      const hitObj = hits[i]?.object;
      if (!hitObj) continue;
      if (isEditorHelperOrHidden(hitObj)) continue;
      if (!hitObj.isMesh && !hitObj.isSkinnedMesh && !hitObj.isInstancedMesh && !hitObj.isSprite) continue;
      const target = resolvePickTarget(hitObj);
      setSelectedObject(target, { notify: true });
      return {
        object: target,
        hitObject: hitObj,
        distance: hits[i].distance,
        point: hits[i].point || null,
      };
    }
    return null;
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
    if (disposed || !ev || ev.button !== 0) return;
    if (typeof isPickingAllowed === 'function' && !isPickingAllowed()) return;
    trackingPointer = true;
    downX = Number(ev.clientX) || 0;
    downY = Number(ev.clientY) || 0;
  }

  function onPointerUp(ev) {
    if (!trackingPointer) return;
    trackingPointer = false;
    if (disposed || !ev || ev.button !== 0) return;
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
    if (boxHelper?.geometry && typeof boxHelper.geometry.dispose === 'function') boxHelper.geometry.dispose();
    if (boxHelper?.material && typeof boxHelper.material.dispose === 'function') boxHelper.material.dispose();
    boxHelper = null;
    selectedObject = null;
  }

  attach();

  return {
    get attached() { return attached; },
    get selectedObject() { return selectedObject; },
    get boxHelper() { return boxHelper; },
    attach,
    detach,
    setSelectedObject,
    updateHighlight,
    pickAtNdc,
    pickAtClientPoint,
    dispose,
  };
}
