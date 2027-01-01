// ThreeFtInstanceAdapter.js — FT-Instance 轻量 Three.js InstancedMesh / FT-StaticBatch 挂载适配器（L0 foundation/ft-instance · <=290L）。
// 零跨模块 import、稳态零 GC 矩阵打包、支持 1 档或 3 档 LOD InstancedMesh 挂载与 4 轮 +0/+0 释放。

import { createFtInstanceBatchKernel } from './FtInstanceBatchKernel.js';
import { createFtStaticBatchChunkMerger } from './FtStaticBatchChunkMerger.js';

function packVisibleMatrices(srcMatrices, visibleIndices, visibleCount, dstArray) {
  for (let slot = 0; slot < visibleCount; slot += 1) {
    const srcOff = visibleIndices[slot] * 16;
    const dstOff = slot * 16;
    for (let k = 0; k < 16; k += 1) {
      dstArray[dstOff + k] = srcMatrices[srcOff + k];
    }
  }
}

function resolveInstanceBackend(backendAdapter, rendererNs) {
  const isDrv = (c) => Boolean(c && typeof c === 'object' && typeof c.capabilities === 'function' && c.math && typeof c.createInstancedMesh === 'function');
  const drv = isDrv(backendAdapter) ? backendAdapter : (isDrv(rendererNs) ? rendererNs : null);
  const ns = drv ? (typeof drv.getRawNamespace === 'function' ? drv.getRawNamespace() : null) : (rendererNs && typeof rendererNs === 'object' ? rendererNs : null);
  return {
    ok: Boolean(drv || ns),
    makeGroup: (name) => { const g = ns?.Group ? new ns.Group() : drv.createGroup(name); g.name = name; return g; },
    makeInstanced: (geo, mat, cap, name) => {
      const m = ns?.InstancedMesh ? new ns.InstancedMesh(geo, mat, cap) : drv.createInstancedMesh(geo, mat, cap, name);
      if (!m.instanceMatrix) m.instanceMatrix = { array: new Float32Array(cap * 16), needsUpdate: false };
      return m;
    },
    makeMat4: () => (ns?.Matrix4 ? new ns.Matrix4() : (drv?.math?.createMat4 ? drv.math.createMat4() : null)),
    makeGeo: () => (ns?.BufferGeometry ? new ns.BufferGeometry() : drv.createBufferGeometry()),
    makeAttr: (arr, itemSize) => (ns?.BufferAttribute ? new ns.BufferAttribute(arr, itemSize) : { array: arr, itemSize, count: Math.floor(arr.length / itemSize), needsUpdate: false }),
    makeMesh: (geo, mat, name) => (ns?.Mesh ? new ns.Mesh(geo, mat) : drv.createMesh(geo, mat, name)),
  };
}

/** 挂载 FT-Instance 到场景（支持 IFtWeb3dBackendDriver 与旧版 THREE，100K+ 实例 GPU 实例化 + 视锥/3 档 LOD 实时批裁剪）。 */
export function createThreeFtInstanceRenderer({
  THREE: rendererNs = null, backendAdapter = null, scene = null, geometries = [], materials = [],
  maxInstances = 100000, lod0Distance = 45, lod1Distance = 120, cullDistance = 420, name = 'FT_InstanceGroup',
} = {}) {
  const bk = resolveInstanceBackend(backendAdapter, rendererNs);
  if (!bk.ok || !Array.isArray(geometries) || geometries.length === 0 || !Array.isArray(materials) || materials.length === 0) {
    throw new Error('createThreeFtInstanceRenderer requires backendAdapter/THREE, geometries[], and materials[]');
  }

  const kernel = createFtInstanceBatchKernel({ maxInstances, lod0Distance, lod1Distance, cullDistance });
  const lodCount = Math.min(3, geometries.length);
  const singleBucket = lodCount === 1;
  const group = bk.makeGroup(name);

  const meshes = [];
  for (let l = 0; l < lodCount; l += 1) {
    const geo = geometries[l];
    const mat = materials[Math.min(l, materials.length - 1)];
    const mesh = bk.makeInstanced(geo, mat, kernel.capacity, `${name}_LOD${l}`);
    mesh.name = `${name}_LOD${l}`;
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.userData = { ftLodTier: l };
    group.add(mesh);
    meshes.push(mesh);
  }
  if (scene) scene.add(group);

  const vpMatScratch = bk.makeMat4();
  let lastCull = null;
  let disposed = false;

  function update(camera, { enableFrustum = true } = {}) {
    if (disposed || !camera) return lastCull;
    let vp16 = null;
    if (enableFrustum && typeof vpMatScratch?.multiplyMatrices === 'function' && camera.projectionMatrix && camera.matrixWorldInverse) {
      camera.updateMatrixWorld?.();
      vpMatScratch.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      vp16 = vpMatScratch.elements;
    }
    const cx = camera.position?.x || 0;
    const cy = camera.position?.y || 0;
    const cz = camera.position?.z || 0;
    lastCull = kernel.cull(vp16, cx, cy, cz, { enableFrustum, singleBucket });

    for (let l = 0; l < lodCount; l += 1) {
      const mesh = meshes[l];
      const visCount = lastCull.lodCounts[l];
      mesh.count = visCount;
      if (visCount > 0 && mesh.instanceMatrix?.array) {
        packVisibleMatrices(kernel.matrices, lastCull.lodLists[l], visCount, mesh.instanceMatrix.array);
        mesh.instanceMatrix.needsUpdate = true;
      }
    }
    return lastCull;
  }

  function setVisible(v) {
    group.visible = Boolean(v);
  }

  function applyOriginShift(dx, dy, dz) {
    if (!disposed) kernel.applyOriginShift(dx, dy, dz);
  }

  function setMaterials(nextMaterials) {
    if (!Array.isArray(nextMaterials) || nextMaterials.length === 0) return;
    for (let l = 0; l < meshes.length; l += 1) {
      meshes[l].material = nextMaterials[Math.min(l, nextMaterials.length - 1)];
    }
  }

  function dispose({ disposeGeometries = false, disposeMaterials = false } = {}) {
    if (disposed) return;
    disposed = true;
    if (group.parent) group.parent.remove(group);
    for (let l = 0; l < meshes.length; l += 1) {
      meshes[l].dispose?.();
      if (disposeGeometries) meshes[l].geometry?.dispose?.();
      if (disposeMaterials) meshes[l].material?.dispose?.();
    }
    meshes.length = 0;
    kernel.reset();
  }

  return {
    kernel,
    group,
    meshes,
    update,
    setVisible,
    setMaterials,
    applyOriginShift,
    getLastStats: () => lastCull,
    dispose,
  };
}

/**
 * 挂载按空间块多帧静默合批的 FT-StaticBatch 渲染器到 Three.js 场景（<=160L）：
 *   - 向后兼容单 `{ geometry, material }` 批注册，亦支持 `addStaticMesh` + `materialsMap` 异构多网格/多材质分桶合批；
 *   - 暴露 `setItemVisible(itemId, visible)` 并在 `update()` 中自动同步 `ch.indicesDirty`（`geometry.index.needsUpdate = true` + `setDrawRange`）；
 *   - 4 轮创建/销毁严格 +0/+0，不销毁外部传入材质。
 */
export function createThreeStaticBatchRenderer({
  THREE: rendererNs = null, backendAdapter = null, scene = null, geometry = null, material = null, materialsMap = null,
  chunkSize = 64, cullDistance = 420, crossMaterialMerge = false, autoCompact = undefined, compactThreshold = undefined, name = 'FT_StaticBatchTrack',
} = {}) {
  const bk = resolveInstanceBackend(backendAdapter, rendererNs);
  const group = bk.makeGroup(name);
  const merger = createFtStaticBatchChunkMerger({ chunkSize, cullDistance, crossMaterialMerge, autoCompact, compactThreshold });
  const chunkMeshes = new Map();
  const materialLookup = new Map();
  if (materialsMap instanceof Map) {
    for (const [k, mat] of materialsMap.entries()) materialLookup.set(String(k), mat);
  } else if (materialsMap && typeof materialsMap === 'object') {
    for (const [k, mat] of Object.entries(materialsMap)) materialLookup.set(String(k), mat);
  }
  if (material && !materialLookup.has('0')) materialLookup.set('0', material);
  const vpMat = bk.makeMat4();
  if (scene) scene.add(group);
  let disposed = false;

  function syncChunkGpu(ch, mesh) {
    if (!ch || !mesh) return;
    if (ch.indicesDirty) {
      if (mesh.geometry?.index) mesh.geometry.index.needsUpdate = true;
      mesh.geometry?.setDrawRange?.(0, ch.activeIndexCount);
      ch.indicesDirty = false;
    }
    mesh.visible = ch.visible && ch.visibleItemCount > 0;
  }

  /** 注册单个静态网格（支持异构 geometry 与独立 material/materialKey，自动按 64m 空间块 × 材质归桶）。 */
  function addStaticMesh({
    geometry: itemGeo = geometry,
    positions = null,
    normals = null,
    uvs = null,
    indices = null,
    matrix16 = null,
    x = 0, y = 0, z = 0, scale = 1, rotY = 0,
    material: itemMat = null,
    materialKey = '0',
    materialId = 0,
    itemId = null,
  } = {}) {
    if (disposed) return null;
    const posArr = positions || itemGeo?.attributes?.position?.array || null;
    if (!posArr) return null;
    const nrmArr = normals || itemGeo?.attributes?.normal?.array || null;
    const uvArr = uvs || itemGeo?.attributes?.uv?.array || null;
    const idxArr = indices || itemGeo?.index?.array || null;
    const mKey = String(materialKey ?? '0');
    if (itemMat) materialLookup.set(mKey, itemMat);
    return merger.addStaticMesh({
      positions: posArr, normals: nrmArr, uvs: uvArr, indices: idxArr,
      matrix16, x, y, z, scale, rotY, materialKey: mKey, materialId, itemId,
    });
  }

  function setInstances(list = []) {
    if (disposed) return [];
    for (const m of chunkMeshes.values()) { group.remove(m); m.geometry?.dispose?.(); }
    chunkMeshes.clear(); merger.clear();
    const ids = [];
    for (let i = 0; i < list.length; i += 1) {
      const d = list[i];
      const id = addStaticMesh({
        geometry: d.geometry || geometry,
        positions: d.positions || null,
        normals: d.normals || null,
        uvs: d.uvs || null,
        indices: d.indices || null,
        matrix16: d.matrix16 || null,
        x: d.x ?? 0, y: d.y ?? 0, z: d.z ?? 0,
        scale: d.scale ?? 1, rotY: d.rotY ?? 0,
        material: d.material || null,
        materialKey: d.materialKey ?? '0',
        materialId: d.materialId ?? 0,
        itemId: d.itemId ?? null,
      });
      if (id !== null) ids.push(id);
    }
    return ids;
  }

  /** O(1) 单物体显隐开关：同步写入索引退化/紧缩并立即标记 GPU IndexBuffer needsUpdate 与块级 mesh.visible！ */
  function setItemVisible(itemId, visible) {
    if (disposed) return null;
    const res = merger.setItemVisible(itemId, visible);
    if (res?.chunkKey && res.chunk) {
      const mesh = chunkMeshes.get(res.chunkKey);
      if (mesh) syncChunkGpu(res.chunk, mesh);
    }
    return res;
  }

  function update(camera, opts = {}) {
    if (disposed) return null;
    const built = merger.stepMergeBudget({ maxChunksPerFrame: opts.maxChunksPerFrame ?? 4, maxBudgetMs: opts.maxMergeBudgetMs ?? 2.5 });
    for (let i = 0; i < built.length; i += 1) {
      const ch = built[i];
      const g = bk.makeGeo();
      g.setAttribute('position', bk.makeAttr(ch.positions, 3));
      g.setAttribute('normal', bk.makeAttr(ch.normals, 3));
      g.setAttribute('uv', bk.makeAttr(ch.uvs, 2));
      g.setIndex(bk.makeAttr(ch.indices, 1));
      g.setDrawRange?.(0, ch.activeIndexCount);
      const chunkMat = materialLookup.get(ch.materialKey) || material || materialLookup.values().next().value || null;
      const mesh = bk.makeMesh(g, chunkMat, `${name}_${ch.key}`);
      mesh.name = `${name}_${ch.key}`; mesh.frustumCulled = false;
      mesh.userData = { ...(mesh.userData || {}), ftStaticChunkKey: ch.key, materialKey: ch.materialKey };
      group.add(mesh); chunkMeshes.set(ch.key, mesh);
      ch.indicesDirty = false;
    }
    let vp16 = null;
    if (typeof vpMat?.multiplyMatrices === 'function' && camera?.projectionMatrix && camera?.matrixWorldInverse) {
      camera.updateMatrixWorld?.(); vpMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); vp16 = vpMat.elements;
    }
    const cStat = merger.cullMergedChunks(vp16, camera?.position?.x || 0, camera?.position?.y || 0, camera?.position?.z || 0);
    for (const ch of merger.getMergedChunks()) {
      const m = chunkMeshes.get(ch.key);
      if (m) syncChunkGpu(ch, m);
    }
    return { ...cStat, pendingChunks: merger.getStats().pendingChunks };
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    merger.applyOriginShift(dx, dy, dz);
    group.position.x += Number(dx) || 0; group.position.y += Number(dy) || 0; group.position.z += Number(dz) || 0;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (group.parent) group.parent.remove(group);
    for (const m of chunkMeshes.values()) m.geometry?.dispose?.();
    chunkMeshes.clear(); materialLookup.clear(); merger.clear();
  }

  return { group, merger, chunkMeshes, addStaticMesh, setInstances, setItemVisible, update, applyOriginShift, dispose };
}
