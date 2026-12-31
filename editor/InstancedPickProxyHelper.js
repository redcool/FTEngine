// InstancedPickProxyHelper.js — InstancedMesh 自动包围球修复 + 单实例级 instanceId 拾取/独立高亮/Inspector 实时 setMatrixAt 写回纯核（FTEngine v0.6.5.0 · 决策 #91 模块 A · <= 210L）。
// 严格零 DOM，位于 FTEngine/editor/ 内，正式发包经 WebBundlePackager --release 物理剥离至 0 B；
// 根治 Three.js InstancedMesh 远离原点建筑因缺失/过期 boundingSphere 被 Raycaster 漏选，且点中后仅高亮编辑单栋独立实例而非整村大盒！

import { resolveEditorBackendAdapter } from './FtEditorBackendBridge.js';

/**
 * 射线拾取前自动补全场景内全部可见 InstancedMesh 的 boundingBox / boundingSphere（消除远离原点合批建筑穿透漏选）。
 */
export function prepareInstancedMeshesForRaycast(scene, isIgnoredFn = null) {
  if (!scene || typeof scene !== 'object') return 0;
  let updated = 0;
  const stack = [...(scene.children || [])];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || cur.visible === false || cur.userData?.ftEditorHelper === true) continue;
    if (cur.isInstancedMesh && (!isIgnoredFn || !isIgnoredFn(cur))) {
      const count = Number(cur.count) || 0;
      if (count > 0) {
        if (cur.geometry && !cur.geometry.boundingBox && typeof cur.geometry.computeBoundingBox === 'function') {
          cur.geometry.computeBoundingBox();
        }
        if (cur.geometry && !cur.geometry.boundingSphere && typeof cur.geometry.computeBoundingSphere === 'function') {
          cur.geometry.computeBoundingSphere();
        }
        const dirty = !cur.boundingBox || !cur.boundingSphere || cur.userData?.ftInstanceBoundsDirty === true || cur.instanceMatrix?.needsUpdate === true;
        if (dirty) {
          if (typeof cur.computeBoundingBox === 'function') cur.computeBoundingBox();
          if (typeof cur.computeBoundingSphere === 'function') cur.computeBoundingSphere();
          if (cur.userData) cur.userData.ftInstanceBoundsDirty = false;
          updated += 1;
        }
      }
    }
    if (Array.isArray(cur.children)) {
      for (let i = 0; i < cur.children.length; i += 1) stack.push(cur.children[i]);
    }
  }
  return updated;
}

/**
 * 计算单个 InstancedMesh 实例的世界空间精确 AABB（供 BoxHelper 仅高亮这一栋独立建筑，绝不框整村大盒！）。
 */
export function computeSingleInstanceWorldAabb(instancedMesh, instanceId, { backendAdapter = null, THREE = null } = {}) {
  const backend = resolveEditorBackendAdapter({ backendAdapter, THREE });
  const geo = instancedMesh?.geometry || null;
  if (geo && !geo.boundingBox && typeof geo.computeBoundingBox === 'function') geo.computeBoundingBox();
  const lMin = geo?.boundingBox?.min || { x: -0.5, y: -0.5, z: -0.5 };
  const lMax = geo?.boundingBox?.max || { x: 0.5, y: 0.5, z: 0.5 };

  const localMat = backend.math.createMat4();
  if (typeof instancedMesh?.getMatrixAt === 'function') instancedMesh.getMatrixAt(instanceId, localMat);
  const worldMat = backend.math.createMat4();
  if (instancedMesh?.matrixWorld && typeof worldMat.multiplyMatrices === 'function') {
    if (typeof instancedMesh.updateMatrixWorld === 'function') instancedMesh.updateMatrixWorld(false);
    worldMat.multiplyMatrices(instancedMesh.matrixWorld, localMat);
  } else {
    worldMat.elements.set(localMat.elements);
  }

  const e = worldMat.elements;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  const xs = [lMin.x, lMax.x], ys = [lMin.y, lMax.y], zs = [lMin.z, lMax.z];
  for (let ix = 0; ix < 2; ix += 1) {
    for (let iy = 0; iy < 2; iy += 1) {
      for (let iz = 0; iz < 2; iz += 1) {
        const x = xs[ix], y = ys[iy], z = zs[iz];
        const wx = e[0] * x + e[4] * y + e[8] * z + e[12];
        const wy = e[1] * x + e[5] * y + e[9] * z + e[13];
        const wz = e[2] * x + e[6] * y + e[10] * z + e[14];
        if (wx < min.x) min.x = wx; if (wx > max.x) max.x = wx;
        if (wy < min.y) min.y = wy; if (wy > max.y) max.y = wy;
        if (wz < min.z) min.z = wz; if (wz > max.z) max.z = wz;
      }
    }
  }
  return { min, max };
}

/**
 * 为被射线命中的单个 InstancedMesh 实例构造轻量可编辑代理（InstancedElementPickProxy）：
 * - Inspector 拖动修改 position / rotation / scale 时实时 compose → setMatrixAt → instanceMatrix.needsUpdate = true → computeBoundingSphere()；
 * - BoxHelper 通过 userData.ftInstanceWorldAabb 仅精确框选这一栋独立建筑！
 */
export function createInstancedElementPickProxy(instancedMesh, instanceId, { backendAdapter = null, THREE = null } = {}) {
  const backendDeps = { backendAdapter, THREE };
  const backend = resolveEditorBackendAdapter(backendDeps);
  const localMat = backend.math.createMat4();
  if (typeof instancedMesh.getMatrixAt === 'function') instancedMesh.getMatrixAt(instanceId, localMat);

  const pos = backend.math.createVec3(0, 0, 0);
  const quat = backend.math.createQuat(0, 0, 0, 1);
  const scl = backend.math.createVec3(1, 1, 1);
  if (typeof localMat.decompose === 'function') localMat.decompose(pos, quat, scl);

  const rot = backend.math.createEuler(0, 0, 0, 'XYZ');
  if (typeof rot.setFromQuaternion === 'function' && backend.hasQuaternionSupport()) rot.setFromQuaternion(quat, 'XYZ');

  const ud = instancedMesh.userData || {};
  const meta = Array.isArray(ud.instanceMetadata) ? ud.instanceMetadata[instanceId] : null;
  const label = (Array.isArray(ud.instanceLabels) && ud.instanceLabels[instanceId]) ||
    meta?.name ||
    `${instancedMesh.name || 'InstancedBuilding'} #${instanceId}`;
  const worldAabb = computeSingleInstanceWorldAabb(instancedMesh, instanceId, backendDeps);
  const composeMat = backend.math.createMat4();

  if (!ud.__ftHiddenInstanceScales) ud.__ftHiddenInstanceScales = new Map();
  const hiddenScaleMap = ud.__ftHiddenInstanceScales;
  let proxyVisible = !hiddenScaleMap.has(instanceId) && instancedMesh.visible !== false;
  if (!proxyVisible && hiddenScaleMap.has(instanceId)) {
    const saved = hiddenScaleMap.get(instanceId);
    scl.x = saved[0]; scl.y = saved[1]; scl.z = saved[2];
  }
  const zeroScale = backend.math.createVec3(0, 0, 0);

  const proxy = {
    uuid: `${instancedMesh.uuid || instancedMesh.name || 'inst'}_inst_${instanceId}`,
    name: String(label),
    type: 'InstancedElementProxy',
    isInstancedElementProxy: true,
    get visible() { return proxyVisible; },
    set visible(nextVis) {
      const targetVis = Boolean(nextVis);
      if (proxyVisible === targetVis) return;
      proxyVisible = targetVis;
      if (!proxyVisible) {
        hiddenScaleMap.set(instanceId, [scl.x || 1, scl.y || 1, scl.z || 1]);
      } else {
        const saved = hiddenScaleMap.get(instanceId);
        if (saved) { scl.x = saved[0]; scl.y = saved[1]; scl.z = saved[2]; hiddenScaleMap.delete(instanceId); }
      }
      proxy.syncProxyToInstanceMatrix();
    },
    layers: instancedMesh.layers || { mask: 1 },
    position: pos,
    rotation: rot,
    scale: scl,
    geometry: instancedMesh.geometry || null,
    material: instancedMesh.material || null,
    castShadow: Boolean(instancedMesh.castShadow),
    receiveShadow: Boolean(instancedMesh.receiveShadow),
    userData: {
      ftIsInstanceProxy: true,
      ftInstancedMesh: instancedMesh,
      ftInstanceId: instanceId,
      ftInstanceWorldAabb: worldAabb,
      ftInstanceMetadata: meta || null,
      physicsColliderId: meta?.physicsColliderId || ud.instanceColliderIds?.[instanceId] || null,
      gameObject: meta?.gameObject || null,
    },
    syncProxyToInstanceMatrix() {
      if (typeof quat.setFromEuler === 'function') quat.setFromEuler(rot);
      const effScale = proxyVisible ? scl : zeroScale;
      if (typeof composeMat.compose === 'function') composeMat.compose(pos, quat, effScale);
      if (typeof instancedMesh.setMatrixAt === 'function') instancedMesh.setMatrixAt(instanceId, composeMat);
      if (instancedMesh.instanceMatrix) instancedMesh.instanceMatrix.needsUpdate = true;
      if (typeof instancedMesh.computeBoundingBox === 'function') instancedMesh.computeBoundingBox();
      if (typeof instancedMesh.computeBoundingSphere === 'function') instancedMesh.computeBoundingSphere();
      proxy.userData.ftInstanceWorldAabb = computeSingleInstanceWorldAabb(instancedMesh, instanceId, backendDeps);
      return proxy.userData.ftInstanceWorldAabb;
    },
    updateMatrixWorld() {
      proxy.syncProxyToInstanceMatrix();
    },
  };
  return proxy;
}
