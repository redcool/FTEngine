// SceneRenderTrackDispatcher.js — L3 统一三轨网格渲染调度器（FTEngine v0.8.1.0 · <=220L）。
// FTEngine 统一入口，底层按平台能力或手动下拉无缝切换 virtual_mesh(@ft/common/virtual-mesh) / ft_instance(@ft/common/ft-instance) / single_object。

import { createThreeFtInstanceRenderer } from '@ft/common/ft-instance/index.js';
import { createThreeVirtualMeshRenderer } from '@ft/common/virtual-mesh/index.js';
import { detectGpuDrivenBackendCapabilities } from '../meshlet/GpuDrivenShadersAndTSL.js';

export const SCENE_RENDER_TRACKS = Object.freeze({
  AUTO: 'auto',
  VIRTUAL_MESH: 'ft_nanite',
  FT_NANITE: 'ft_nanite',
  FT_INSTANCE: 'ft_instance',
  SINGLE_OBJECT: 'single_object',
});

/** 根据运行平台能力与资产规模自动路由最优渲染轨道（永远安全回退，绝不抛错）。 */
export function resolveAutoRenderTrack({
  env = globalThis,
  preferredTrack = SCENE_RENDER_TRACKS.AUTO,
  hasNaniteAsset = false,
  instanceCount = 1,
} = {}) {
  const pref = String(preferredTrack || 'auto').trim().toLowerCase();
  const caps = detectGpuDrivenBackendCapabilities(env);
  const webgpuReady = Boolean(caps.webgpuAvailable || caps.recommendedBackend === 'webgpu');

  if (pref === SCENE_RENDER_TRACKS.SINGLE_OBJECT) {
    return { track: SCENE_RENDER_TRACKS.SINGLE_OBJECT, reason: 'explicit_single_object', webgpuReady };
  }
  if (pref === SCENE_RENDER_TRACKS.FT_INSTANCE) {
    return { track: SCENE_RENDER_TRACKS.FT_INSTANCE, reason: 'explicit_ft_instance', webgpuReady };
  }
  if (pref === SCENE_RENDER_TRACKS.FT_NANITE || pref === 'virtual_mesh') {
    if (hasNaniteAsset) {
      return {
        track: SCENE_RENDER_TRACKS.FT_NANITE,
        reason: webgpuReady ? 'explicit_ft_nanite_webgpu' : 'explicit_ft_nanite_webgl2_compat',
        webgpuReady,
      };
    }
    return { track: SCENE_RENDER_TRACKS.FT_INSTANCE, reason: 'nanite_asset_missing_fallback_ft_instance', webgpuReady };
  }

  // AUTO 自动分级策略：WebGPU + Nanite 资产 -> ft_nanite；多实例(>=2) -> ft_instance；单物体 -> single_object
  if (webgpuReady && hasNaniteAsset) {
    return { track: SCENE_RENDER_TRACKS.FT_NANITE, reason: 'auto_webgpu_nanite', webgpuReady };
  }
  if (Number(instanceCount) >= 2) {
    return { track: SCENE_RENDER_TRACKS.FT_INSTANCE, reason: 'auto_ft_instance', webgpuReady };
  }
  return { track: SCENE_RENDER_TRACKS.SINGLE_OBJECT, reason: 'auto_single_object', webgpuReady };
}

/**
 * 创建统一三轨场景网格调度器（FTEngine 层统一入口，底层按平台或手动选项切换三轨，4 轮 +0/+0）。
 */
export function createSceneRenderTrackDispatcher({
  THREE,
  scene,
  geometries = [],
  materials = [],
  singleMaterial = null,
  maxInstances = 100000,
  lod0Distance = 45,
  lod1Distance = 120,
  cullDistance = 420,
  naniteBackend = null,
  virtualMeshBackend = null,
  ftvmBuffer = null,
  ftvgBuffer = null,
  naniteAssetUrl = null,
  virtualMeshAssetUrl = null,
  naniteErrorThresholdPx = 1.5,
  virtualMeshErrorThresholdPx = null,
  preferredTrack = SCENE_RENDER_TRACKS.AUTO,
  env = globalThis,
} = {}) {
  if (!THREE || !scene || !geometries.length || !materials.length) {
    throw new Error('createSceneRenderTrackDispatcher requires THREE, scene, geometries[], materials[]');
  }
  const vmBackend = virtualMeshBackend || naniteBackend;
  const vmBuf = ftvmBuffer || ftvgBuffer;
  const vmUrl = virtualMeshAssetUrl || naniteAssetUrl;
  const vmErrPx = virtualMeshErrorThresholdPx ?? naniteErrorThresholdPx;

  let activeTrack = SCENE_RENDER_TRACKS.FT_INSTANCE;
  let requestedTrack = preferredTrack;
  let singleGroup = null;
  let singleMeshes = [];
  let ftInstanceAdapter = null;
  let ownedNaniteAdapter = null;
  let disposed = false;

  const instanceData = []; // { x, y, z, scale, radius }

  function setInstances(list) {
    instanceData.length = 0;
    for (let i = 0; i < list.length; i += 1) {
      const it = list[i];
      instanceData.push({
        x: Number(it.x) || 0, y: Number(it.y) || 0, z: Number(it.z) || 0,
        scale: Number(it.scale) || 1, rotY: Number(it.rotY) || 0,
        radius: Number(it.radius) || 1, matrix16: it.matrix16 || null,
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
    if (ftInstanceAdapter) ftInstanceAdapter.applyOriginShift(sx, sy, sz);
    if (ownedNaniteAdapter) ownedNaniteAdapter.applyOriginShift(sx, sy, sz);
    if (vmBackend) vmBackend.applyOriginShift?.(sx, sy, sz);
    for (let i = 0; i < singleMeshes.length; i += 1) {
      singleMeshes[i].position.x += sx; singleMeshes[i].position.y += sy; singleMeshes[i].position.z += sz;
    }
  }

  function teardownTracks() {
    if (ftInstanceAdapter) {
      ftInstanceAdapter.dispose({ disposeGeometries: false, disposeMaterials: false });
      ftInstanceAdapter = null;
    }
    if (ownedNaniteAdapter) {
      ownedNaniteAdapter.dispose({ disposeMaterial: false });
      ownedNaniteAdapter = null;
    }
    if (singleGroup) {
      if (singleGroup.parent) singleGroup.parent.remove(singleGroup);
      singleMeshes.length = 0;
      singleGroup = null;
    }
    vmBackend?.setVisible?.(false);
  }

  function rebuildActiveTrack() {
    if (disposed) return;
    teardownTracks();
    const hasNanite = Boolean(vmBackend || vmBuf);
    const resolved = resolveAutoRenderTrack({
      env,
      preferredTrack: requestedTrack,
      hasNaniteAsset: hasNanite,
      instanceCount: instanceData.length,
    });
    activeTrack = resolved.track;

    if (activeTrack === SCENE_RENDER_TRACKS.FT_NANITE && hasNanite) {
      if (vmBackend) {
        vmBackend.setVisible?.(true);
        vmBackend.syncInstances?.(instanceData);
      } else if (vmBuf) {
        ownedNaniteAdapter = createThreeVirtualMeshRenderer({
          THREE, scene, ftvmBuffer: vmBuf, assetUrl: vmUrl,
          material: materials[0],
          maxInstances: Math.max(maxInstances, instanceData.length, 1),
          cullDistance,
          errorThresholdPx: vmErrPx,
          name: 'FT_VirtualMeshTrack',
        });
        ownedNaniteAdapter.syncInstances(instanceData);
      }
      return;
    }

    if (activeTrack === SCENE_RENDER_TRACKS.FT_INSTANCE) {
      ftInstanceAdapter = createThreeFtInstanceRenderer({
        THREE, scene, geometries, materials,
        maxInstances: Math.max(maxInstances, instanceData.length, 1),
        lod0Distance, lod1Distance, cullDistance,
        name: 'FT_InstanceTrack',
      });
      for (let i = 0; i < instanceData.length; i += 1) {
        const d = instanceData[i];
        if (d.matrix16) {
          ftInstanceAdapter.kernel.setInstanceMatrix16(i, d.matrix16, d.radius);
        } else if (d.rotY) {
          const c = Math.cos(d.rotY) * d.scale, s = Math.sin(d.rotY) * d.scale;
          ftInstanceAdapter.kernel.setInstanceMatrix16(i, [c, 0, -s, 0, 0, d.scale, 0, 0, s, 0, c, 0, d.x, d.y, d.z, 1], d.radius);
        } else {
          ftInstanceAdapter.kernel.setInstanceTrs(i, d.x, d.y, d.z, d.scale, d.radius);
        }
      }
      return;
    }

    singleGroup = new THREE.Group();
    singleGroup.name = 'FT_SingleObjectTrack';
    const baseGeo = geometries[0];
    const baseMat = singleMaterial || materials[0];
    for (let i = 0; i < instanceData.length; i += 1) {
      const d = instanceData[i];
      const m = new THREE.Mesh(baseGeo, baseMat);
      m.position.set(d.x, d.y, d.z);
      m.scale.setScalar(d.scale);
      if (d.rotY && m.rotation) m.rotation.y = d.rotY;
      m.userData = { ftLodTier: 0 };
      singleGroup.add(m);
      singleMeshes.push(m);
    }
    scene.add(singleGroup);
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
    if (activeTrack === SCENE_RENDER_TRACKS.FT_INSTANCE && ftInstanceAdapter) {
      const stats = ftInstanceAdapter.update(camera, opts);
      return { track: activeTrack, ...(stats || {}) };
    }
    return {
      track: activeTrack,
      totalActive: singleMeshes.length,
      visibleTotal: singleMeshes.length,
      culledCount: 0,
      lodCounts: [singleMeshes.length, 0, 0],
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    teardownTracks();
    instanceData.length = 0;
  }

  return {
    get activeTrack() { return activeTrack; },
    get requestedTrack() { return requestedTrack; },
    get instanceCount() { return instanceData.length; },
    setInstances,
    applyOriginShift,
    setTrack,
    update,
    dispose,
  };
}
