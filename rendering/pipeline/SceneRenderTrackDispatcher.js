// SceneRenderTrackDispatcher.js — L3 统一四轨网格渲染调度器（FTEngine v1.0.0 · <=260L）。
// FTEngine 统一入口，底层按平台能力或手动指定无缝切换 virtual_mesh / ft_instance / ft_static_batch / single_object 四轨。

import {
  createThreeFtInstanceRenderer,
  createThreeStaticBatchRenderer,
  extractFrustumPlanesInto,
} from '@ft/common/ft-instance/index.js';
import { createThreeVirtualMeshRenderer } from '@ft/common/virtual-mesh/index.js';
import { detectGpuDrivenBackendCapabilities } from '../meshlet/GpuDrivenShadersAndTSL.js';

export const SCENE_RENDER_TRACKS = Object.freeze({
  AUTO: 'auto',
  VIRTUAL_MESH: 'ft_nanite',
  FT_NANITE: 'ft_nanite',
  FT_INSTANCE: 'ft_instance',
  FT_STATIC_BATCH: 'ft_static_batch',
  SINGLE_OBJECT: 'single_object',
});

/** 根据运行平台能力与资产规模自动路由最优渲染轨道（兼容 hasVirtualMeshAsset / hasNaniteAsset 双键名，永远安全回退绝不抛错）。 */
export function resolveAutoRenderTrack({
  env = globalThis,
  preferredTrack = SCENE_RENDER_TRACKS.AUTO,
  hasVirtualMeshAsset = undefined,
  hasNaniteAsset = false,
  instanceCount = 1,
} = {}) {
  const rawPref = (preferredTrack && typeof preferredTrack === 'object' && typeof preferredTrack.track === 'string')
    ? preferredTrack.track
    : preferredTrack;
  const pref = String(rawPref || 'auto').trim().toLowerCase();
  const hasVm = Boolean(hasVirtualMeshAsset ?? hasNaniteAsset);
  const caps = detectGpuDrivenBackendCapabilities(env);
  const webgpuReady = Boolean(caps.webgpuAvailable || caps.recommendedBackend === 'webgpu');

  if (pref === SCENE_RENDER_TRACKS.SINGLE_OBJECT) return { track: SCENE_RENDER_TRACKS.SINGLE_OBJECT, reason: 'explicit_single_object', webgpuReady };
  if (pref === SCENE_RENDER_TRACKS.FT_STATIC_BATCH) return { track: SCENE_RENDER_TRACKS.FT_STATIC_BATCH, reason: 'explicit_ft_static_batch', webgpuReady };
  if (pref === SCENE_RENDER_TRACKS.FT_INSTANCE) return { track: SCENE_RENDER_TRACKS.FT_INSTANCE, reason: 'explicit_ft_instance', webgpuReady };
  if (pref === SCENE_RENDER_TRACKS.FT_NANITE || pref === 'virtual_mesh') {
    return hasVm
      ? { track: SCENE_RENDER_TRACKS.FT_NANITE, reason: webgpuReady ? 'explicit_ft_nanite_webgpu' : 'explicit_ft_nanite_webgl2_compat', webgpuReady }
      : { track: SCENE_RENDER_TRACKS.FT_INSTANCE, reason: 'nanite_asset_missing_fallback_ft_instance', webgpuReady };
  }
  if (webgpuReady && hasVm) return { track: SCENE_RENDER_TRACKS.FT_NANITE, reason: 'auto_webgpu_nanite', webgpuReady };
  if (Number(instanceCount) >= 2) return { track: SCENE_RENDER_TRACKS.FT_INSTANCE, reason: 'auto_ft_instance', webgpuReady };
  return { track: SCENE_RENDER_TRACKS.SINGLE_OBJECT, reason: 'auto_single_object', webgpuReady };
}

/** 创建统一四轨场景网格调度器（VirtualMesh / FT-Instance / FT-StaticBatch / SingleObject 四轨切换，4 轮 +0/+0）。 */
export function createSceneRenderTrackDispatcher({
  THREE, scene, geometries = [], materials = [], singleMaterial = null,
  maxInstances = 100000, lod0Distance = 45, lod1Distance = 120, cullDistance = 420, chunkSize = 64,
  naniteBackend = null, virtualMeshBackend = null, ftvmBuffer = null, ftvgBuffer = null,
  naniteAssetUrl = null, virtualMeshAssetUrl = null, naniteErrorThresholdPx = 1.5, virtualMeshErrorThresholdPx = null,
  preferredTrack = SCENE_RENDER_TRACKS.AUTO, env = globalThis,
} = {}) {
  if (!THREE || !scene || !geometries.length || !materials.length) {
    throw new Error('createSceneRenderTrackDispatcher requires THREE, scene, geometries[], materials[]');
  }
  const vmBackend = virtualMeshBackend || naniteBackend;
  const vmBuf = ftvmBuffer || ftvgBuffer;
  const vmUrl = virtualMeshAssetUrl || naniteAssetUrl;
  const vmErrPx = virtualMeshErrorThresholdPx ?? naniteErrorThresholdPx;
  const safeChunkSize = Math.max(8, Number(chunkSize) || 64);

  let activeTrack = SCENE_RENDER_TRACKS.FT_INSTANCE;
  let requestedTrack = (preferredTrack && typeof preferredTrack === 'object' && typeof preferredTrack.track === 'string')
    ? preferredTrack.track : preferredTrack;
  let singleGroup = null, singleMeshes = [];
  let staticBatchAdapter = null, ftInstanceAdapter = null, ownedNaniteAdapter = null;
  let disposed = false;
  const vpMatScratch = typeof THREE.Matrix4 === 'function' ? new THREE.Matrix4() : null;
  const frustumScratch = new Float32Array(24);
  const singleHiddenIds = new Set();
  const instanceData = [];

  function setInstances(list) {
    instanceData.length = 0; singleHiddenIds.clear();
    for (let i = 0; i < list.length; i += 1) {
      const it = list[i], m16 = it.matrix16 || null;
      instanceData.push({
        x: m16 ? (Number(m16[12]) || 0) : (Number(it.x) || 0),
        y: m16 ? (Number(m16[13]) || 0) : (Number(it.y) || 0),
        z: m16 ? (Number(m16[14]) || 0) : (Number(it.z) || 0),
        scale: Number(it.scale) || 1, rotY: Number(it.rotY) || 0, radius: Number(it.radius) || 1,
        matrix16: m16, itemId: it.itemId ?? i, geometry: it.geometry || null,
        material: it.material || null, materialKey: it.materialKey ?? '0', materialId: it.materialId ?? 0,
      });
    }
    rebuildActiveTrack();
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    const sx = Number(dx) || 0, sy = Number(dy) || 0, sz = Number(dz) || 0;
    for (let i = 0; i < instanceData.length; i += 1) {
      const d = instanceData[i];
      d.x += sx; d.y += sy; d.z += sz;
      if (d.matrix16) { d.matrix16[12] += sx; d.matrix16[13] += sy; d.matrix16[14] += sz; }
    }
    ftInstanceAdapter?.applyOriginShift(sx, sy, sz);
    ownedNaniteAdapter?.applyOriginShift(sx, sy, sz);
    vmBackend?.applyOriginShift?.(sx, sy, sz);
    staticBatchAdapter?.applyOriginShift(sx, sy, sz);
    for (let i = 0; i < singleMeshes.length; i += 1) {
      singleMeshes[i].position.x += sx; singleMeshes[i].position.y += sy; singleMeshes[i].position.z += sz;
    }
  }

  function teardownTracks() {
    if (ftInstanceAdapter) { ftInstanceAdapter.dispose({ disposeGeometries: false, disposeMaterials: false }); ftInstanceAdapter = null; }
    if (ownedNaniteAdapter) { ownedNaniteAdapter.dispose({ disposeMaterial: false }); ownedNaniteAdapter = null; }
    if (singleGroup) { singleGroup.parent?.remove(singleGroup); singleMeshes.length = 0; singleGroup = null; }
    if (staticBatchAdapter) { staticBatchAdapter.dispose(); staticBatchAdapter = null; }
    vmBackend?.setVisible?.(false);
  }

  function rebuildActiveTrack() {
    if (disposed) return;
    teardownTracks();
    const hasVm = Boolean(vmBackend || vmBuf);
    activeTrack = resolveAutoRenderTrack({ env, preferredTrack: requestedTrack, hasVirtualMeshAsset: hasVm, hasNaniteAsset: hasVm, instanceCount: instanceData.length }).track;

    if (activeTrack === SCENE_RENDER_TRACKS.FT_NANITE && hasVm) {
      if (vmBackend) { vmBackend.setVisible?.(true); vmBackend.syncInstances?.(instanceData); }
      else if (vmBuf) {
        ownedNaniteAdapter = createThreeVirtualMeshRenderer({
          THREE, scene, ftvmBuffer: vmBuf, assetUrl: vmUrl, material: materials[0],
          maxInstances: Math.max(maxInstances, instanceData.length, 1), cullDistance, errorThresholdPx: vmErrPx, name: 'FT_VirtualMeshTrack',
        });
        ownedNaniteAdapter.syncInstances(instanceData);
      }
      return;
    }
    if (activeTrack === SCENE_RENDER_TRACKS.FT_INSTANCE) {
      ftInstanceAdapter = createThreeFtInstanceRenderer({
        THREE, scene, geometries, materials, maxInstances: Math.max(maxInstances, instanceData.length, 1),
        lod0Distance, lod1Distance, cullDistance, name: 'FT_InstanceTrack',
      });
      for (let i = 0; i < instanceData.length; i += 1) {
        const d = instanceData[i];
        if (d.matrix16) ftInstanceAdapter.kernel.setInstanceMatrix16(i, d.matrix16, d.radius);
        else if (d.rotY) {
          const c = Math.cos(d.rotY) * d.scale, s = Math.sin(d.rotY) * d.scale;
          ftInstanceAdapter.kernel.setInstanceMatrix16(i, [c, 0, -s, 0, 0, d.scale, 0, 0, s, 0, c, 0, d.x, d.y, d.z, 1], d.radius);
        } else ftInstanceAdapter.kernel.setInstanceTrs(i, d.x, d.y, d.z, d.scale, d.radius);
      }
      return;
    }
    if (activeTrack === SCENE_RENDER_TRACKS.FT_STATIC_BATCH) {
      staticBatchAdapter = createThreeStaticBatchRenderer({ THREE, scene, geometry: geometries[0], material: singleMaterial || materials[0], chunkSize: safeChunkSize, cullDistance });
      staticBatchAdapter.setInstances(instanceData);
      return;
    }

    singleGroup = new THREE.Group();
    singleGroup.name = 'FT_SingleObjectTrack';
    const baseGeo = geometries[0], baseMat = singleMaterial || materials[0];
    for (let i = 0; i < instanceData.length; i += 1) {
      const d = instanceData[i];
      const m = new THREE.Mesh(d.geometry || baseGeo, d.material || baseMat);
      if (d.matrix16) {
        if (vpMatScratch?.fromArray && typeof vpMatScratch.decompose === 'function' && m.quaternion && m.scale) {
          vpMatScratch.fromArray(d.matrix16);
          vpMatScratch.decompose(m.position, m.quaternion, m.scale);
        } else {
          m.position.set(d.matrix16[12], d.matrix16[13], d.matrix16[14]);
          m.scale.setScalar(d.scale);
        }
      } else {
        m.position.set(d.x, d.y, d.z); m.scale.setScalar(d.scale);
        if (d.rotY && m.rotation) m.rotation.y = d.rotY;
      }
      m.userData = { ftLodTier: 0, ftItemId: d.itemId };
      singleGroup.add(m); singleMeshes.push(m);
    }
    scene.add(singleGroup);
  }

  function setItemVisible(itemId, visible) {
    if (disposed) return null;
    if (activeTrack === SCENE_RENDER_TRACKS.FT_STATIC_BATCH && staticBatchAdapter) return staticBatchAdapter.setItemVisible(itemId, visible);
    if (activeTrack === SCENE_RENDER_TRACKS.SINGLE_OBJECT) {
      const nextVis = Boolean(visible);
      if (nextVis) singleHiddenIds.delete(itemId); else singleHiddenIds.add(itemId);
      for (let i = 0; i < singleMeshes.length; i += 1) {
        if (instanceData[i]?.itemId === itemId || i === itemId) { singleMeshes[i].visible = nextVis; return { changed: true, itemId, visible: nextVis }; }
      }
    }
    return null;
  }

  function setTrack(nextTrack) {
    requestedTrack = nextTrack || SCENE_RENDER_TRACKS.AUTO;
    rebuildActiveTrack();
    return activeTrack;
  }

  function update(camera, opts = {}) {
    if (disposed) return null;
    if (activeTrack === SCENE_RENDER_TRACKS.FT_NANITE) {
      const target = vmBackend || ownedNaniteAdapter;
      if (target) return target.update?.(camera, opts) || { track: activeTrack, visibleTotal: instanceData.length };
    }
    if (activeTrack === SCENE_RENDER_TRACKS.FT_INSTANCE && ftInstanceAdapter) return { track: activeTrack, ...(ftInstanceAdapter.update(camera, opts) || {}) };
    if (activeTrack === SCENE_RENDER_TRACKS.FT_STATIC_BATCH && staticBatchAdapter) {
      const cStat = staticBatchAdapter.update(camera, opts);
      return { track: activeTrack, totalActive: instanceData.length, visibleTotal: cStat?.visibleChunks || 0, culledCount: cStat?.culledChunks || 0, pendingChunks: cStat?.pendingChunks || 0, lodCounts: [cStat?.visibleChunks || 0, 0, 0] };
    }
    let visCount = 0, vp16 = null;
    if (vpMatScratch && camera?.projectionMatrix && camera?.matrixWorldInverse) {
      camera.updateMatrixWorld?.(); vpMatScratch.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      vp16 = vpMatScratch.elements; extractFrustumPlanesInto(vp16, frustumScratch);
    }
    const cx = camera?.position?.x || 0, cy = camera?.position?.y || 0, cz = camera?.position?.z || 0;
    for (let i = 0; i < singleMeshes.length; i += 1) {
      const m = singleMeshes[i], d = instanceData[i];
      if (singleHiddenIds.has(d?.itemId) || singleHiddenIds.has(i)) { m.visible = false; continue; }
      const r = (d?.radius || 1) * (d?.scale || 1);
      const dx = m.position.x - cx, dy = m.position.y - cy, dz = m.position.z - cz;
      let vis = (dx * dx + dy * dy + dz * dz) <= (cullDistance + r) * (cullDistance + r);
      if (vis && vp16) {
        for (let p = 0; p < 6; p += 1) {
          const o = p * 4;
          if (frustumScratch[o] * m.position.x + frustumScratch[o + 1] * m.position.y + frustumScratch[o + 2] * m.position.z + frustumScratch[o + 3] < -r) { vis = false; break; }
        }
      }
      m.visible = vis; if (vis) visCount += 1;
    }
    return { track: activeTrack, totalActive: singleMeshes.length, visibleTotal: visCount, culledCount: Math.max(0, singleMeshes.length - visCount), lodCounts: [visCount, 0, 0] };
  }

  function dispose() {
    if (disposed) return;
    disposed = true; teardownTracks(); instanceData.length = 0;
  }

  return {
    get activeTrack() { return activeTrack; }, get requestedTrack() { return requestedTrack; }, get instanceCount() { return instanceData.length; },
    get chunkSize() { return safeChunkSize; }, get staticBatchAdapter() { return staticBatchAdapter; },
    setInstances, setItemVisible, applyOriginShift, setTrack, update, dispose,
  };
}
