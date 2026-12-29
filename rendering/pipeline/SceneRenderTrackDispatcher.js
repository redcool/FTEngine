// SceneRenderTrackDispatcher.js — L3 统一四轨网格渲染调度器（FTEngine v1.0.2 · <=260L）。
// FTEngine 统一入口，底层按平台能力或手动指定无缝切换 virtual_mesh / ft_instance / ft_static_batch / single_object (Unity SRP Batcher) 四轨。

import {
  createThreeFtInstanceRenderer,
  createThreeStaticBatchRenderer,
} from '@ft/common/ft-instance/index.js';
import { createThreeVirtualMeshRenderer } from '@ft/common/virtual-mesh/index.js';
import { detectGpuDrivenBackendCapabilities } from '../meshlet/GpuDrivenShadersAndTSL.js';
import { createFtSrpSingleObjectBatcher, FT_SRP_DEFAULT_ALIGN_BYTES } from './FtSrpSingleObjectBatcher.js';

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

/** 创建统一四轨场景网格调度器（VirtualMesh / FT-Instance / FT-StaticBatch / SingleObject SRP Batcher 四轨切换，4 轮 +0/+0）。 */
export function createSceneRenderTrackDispatcher({
  THREE, scene, geometries = [], materials = [], singleMaterial = null,
  maxInstances = 100000, lod0Distance = 45, lod1Distance = 120, cullDistance = 420, chunkSize = 64,
  naniteBackend = null, virtualMeshBackend = null, ftvmBuffer = null, ftvgBuffer = null,
  naniteAssetUrl = null, virtualMeshAssetUrl = null, naniteErrorThresholdPx = 1.5, virtualMeshErrorThresholdPx = null,
  device = null, gl = null, srpSlotAlignmentBytes = FT_SRP_DEFAULT_ALIGN_BYTES, onSrpUploadRange = null,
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
  let srpSingleBatcher = null, staticBatchAdapter = null, ftInstanceAdapter = null, ownedNaniteAdapter = null;
  let disposed = false;
  const instanceData = [];

  function normalizeInstanceList(list) {
    instanceData.length = 0;
    for (let i = 0; i < list.length; i += 1) {
      const it = list[i], m16 = it.matrix16 || null;
      instanceData.push({
        x: m16 ? (Number(m16[12]) || 0) : (Number(it.x) || 0),
        y: m16 ? (Number(m16[13]) || 0) : (Number(it.y) || 0),
        z: m16 ? (Number(m16[14]) || 0) : (Number(it.z) || 0),
        scale: Number(it.scale) || 1, rotY: Number(it.rotY) || 0, radius: Number(it.radius) || 1,
        matrix16: m16, itemId: it.itemId ?? i, geometry: it.geometry || null, geometryKey: it.geometryKey,
        material: it.material || null, materialKey: it.materialKey ?? '0', materialBindGroupKey: it.materialBindGroupKey,
        materialId: it.materialId ?? 0, shaderVariantKey: it.shaderVariantKey, variantIndex: it.variantIndex,
        r: it.r ?? 1, g: it.g ?? 1, b: it.b ?? 1, a: it.a ?? 1,
        roughness: it.roughness ?? 0.65, metallic: it.metallic ?? 0.05, castShadow: it.castShadow !== false,
        pbrParams8: it.pbrParams8 || null, visible: it.visible !== false,
      });
    }
  }

  function ensureSrpBatcher() {
    if (!srpSingleBatcher) {
      srpSingleBatcher = createFtSrpSingleObjectBatcher({
        THREE, scene, device, gl, onUploadRange: onSrpUploadRange,
        defaultGeometry: geometries[0], defaultMaterial: singleMaterial || materials[0],
        initialCapacity: Math.max(16, instanceData.length), slotAlignmentBytes: srpSlotAlignmentBytes,
        cullDistance, groupName: 'FT_SingleObjectTrack',
      });
    }
    return srpSingleBatcher;
  }

  function setInstances(list) {
    normalizeInstanceList(list);
    rebuildActiveTrack();
  }

  /** 增量同步实例（SINGLE_OBJECT SRP 轨道原地做脏槽比对与位图合并上传，静止槽 0 B 上传、0 Mesh 重建）。 */
  function syncInstances(list) {
    if (disposed) return 0;
    normalizeInstanceList(list);
    const hasVm = Boolean(vmBackend || vmBuf);
    const targetTrack = resolveAutoRenderTrack({
      env, preferredTrack: requestedTrack, hasVirtualMeshAsset: hasVm, hasNaniteAsset: hasVm, instanceCount: instanceData.length,
    }).track;
    if (targetTrack === SCENE_RENDER_TRACKS.SINGLE_OBJECT && activeTrack === SCENE_RENDER_TRACKS.SINGLE_OBJECT && srpSingleBatcher) {
      return srpSingleBatcher.syncObjects(instanceData);
    }
    rebuildActiveTrack();
    return instanceData.length;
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
    srpSingleBatcher?.applyOriginShift(sx, sy, sz);
  }

  function teardownTracks() {
    if (ftInstanceAdapter) { ftInstanceAdapter.dispose({ disposeGeometries: false, disposeMaterials: false }); ftInstanceAdapter = null; }
    if (ownedNaniteAdapter) { ownedNaniteAdapter.dispose({ disposeMaterial: false }); ownedNaniteAdapter = null; }
    if (srpSingleBatcher) { srpSingleBatcher.dispose(); srpSingleBatcher = null; }
    if (staticBatchAdapter) { staticBatchAdapter.dispose(); staticBatchAdapter = null; }
    vmBackend?.setVisible?.(false);
  }

  function rebuildActiveTrack() {
    if (disposed) return;
    const hasVm = Boolean(vmBackend || vmBuf);
    const nextTrack = resolveAutoRenderTrack({ env, preferredTrack: requestedTrack, hasVirtualMeshAsset: hasVm, hasNaniteAsset: hasVm, instanceCount: instanceData.length }).track;
    if (nextTrack === SCENE_RENDER_TRACKS.SINGLE_OBJECT && activeTrack === SCENE_RENDER_TRACKS.SINGLE_OBJECT && srpSingleBatcher) {
      srpSingleBatcher.setInstances(instanceData);
      return;
    }
    teardownTracks();
    activeTrack = nextTrack;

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

    ensureSrpBatcher().setInstances(instanceData);
  }

  function setItemVisible(itemId, visible) {
    if (disposed) return null;
    if (activeTrack === SCENE_RENDER_TRACKS.FT_STATIC_BATCH && staticBatchAdapter) return staticBatchAdapter.setItemVisible(itemId, visible);
    if (activeTrack === SCENE_RENDER_TRACKS.SINGLE_OBJECT && srpSingleBatcher) return srpSingleBatcher.setItemVisible(itemId, visible);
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
    return srpSingleBatcher ? srpSingleBatcher.update(camera, opts) : null;
  }

  function dispose() {
    if (disposed) return;
    disposed = true; teardownTracks(); instanceData.length = 0;
  }

  return {
    get activeTrack() { return activeTrack; }, get requestedTrack() { return requestedTrack; }, get instanceCount() { return instanceData.length; },
    get chunkSize() { return safeChunkSize; }, get staticBatchAdapter() { return staticBatchAdapter; }, get srpSingleBatcher() { return srpSingleBatcher; },
    setInstances, syncInstances, setItemVisible, applyOriginShift, setTrack, update, dispose,
  };
}
