// FtSceneGraphRenderBridge.js — L3 类 ECS 扁平 SoA → 四轨渲染直桥（零 OOP 散射直读 world.ecs 连续数组，<=320L）。
// 核心铁律：
//   1. 每帧通过 world.ecs.query(['Transform', 'FtMeshRenderer']) 与 FtLightComponent / FtRenderTrackBridgeComponent 线性直读 16B 对齐 TypedArray；
//   2. 严禁每帧 OOP 散射遍历对象/组件，热路径零临时数组/对象分配；
//   3. 严禁反向导入 L4 editor/ 或 mcp/，100% 保留于 --release 运行期包并支持 4 轮重建/销毁 +0/+0。

import { rgb01ToHex } from '../../foundation/scene-graph/FtEcsComponentPool.js';

function copyMat16(src, offset, dst) {
  for (let i = 0; i < 16; i += 1) dst[i] = src[offset + i];
}

function hashStringFnv1a(h, str) {
  let out = Math.imul(h ^ (str.length >>> 0), 16777619) >>> 0;
  for (let i = 0; i < str.length; i += 1) out = Math.imul(out ^ str.charCodeAt(i), 16777619) >>> 0;
  return out;
}

function estimateBoundingRadiusFromScale(sx, sy, sz) {
  const m = Math.max(Math.abs(sx) || 1, Math.abs(sy) || 1, Math.abs(sz) || 1);
  return Math.max(0.25, m * 0.8660254);
}

/**
 * 创建 L3 场景图 SoA → 四轨渲染直桥：
 * 支持直连 SceneRenderTrackDispatcher（FT-VM / FT-Instance / FT-StaticBatch / SingleObject）以及自定义 onMeshEntry / onLightEntry 消费端。
 */
export function createFtSceneGraphRenderBridge({
  world,
  dispatcher = null,
  onMeshEntry = null,
  onLightEntry = null,
  onTrackBridgeEntry = null,
  onFrameEnd = null,
  resolveGeometry = null,
  resolveMaterial = null,
  resolveVariantKey = null,
  skipInactive = true,
} = {}) {
  if (!world || !world.ecs || !world.transformStore) {
    throw new Error('createFtSceneGraphRenderBridge: 需要具备 ecs 与 transformStore 的 SceneGraphWorld');
  }

  let disposed = false;
  let syncCount = 0;
  let lastMeshCount = 0;
  let lastLightCount = 0;
  let lastTrackBridgeCount = 0;
  let lastDispatcherHash = -1;
  let dirtyFlag = true;

  // 预分配复用实例槽位与 16 元矩阵缓冲（稳态 0 GC）
  const entryPool = [];
  const activeEntries = [];
  let lightHexR = 1; let lightHexG = 1; let lightHexB = 1;
  const lightScratch = {
    entityId: -1, x: 0, y: 0, z: 0, lightTypeIndex: 0, lightType: 'point',
    r: 1, g: 1, b: 1, colorHex: '#ffffff', intensity: 0, radius: 20, castShadow: false,
  };
  const bridgeScratch = {
    entityId: -1, x: 0, y: 0, z: 0, trackIndex: 0, track: 'auto', assetRef: null, instanceCount: 1, cullingMask: 4294967295,
  };

  function acquireEntrySlot(slotIndex) {
    while (entryPool.length <= slotIndex) {
      entryPool.push({
        entityId: -1, itemId: -1, x: 0, y: 0, z: 0, scale: 1, rotY: 0, radius: 1,
        matrix16: new Float32Array(16), materialId: 0, materialKey: '0', shaderVariantKey: undefined, variantIndex: 0,
        r: 1, g: 1, b: 1, _hexR: 1, _hexG: 1, _hexB: 1, colorHex: '#ffffff',
        roughness: 0.65, metallic: 0.05, castShadow: true, assetUrl: null, active: true, geometry: null, material: null,
      });
    }
    return entryPool[slotIndex];
  }

  function markDirty() { dirtyFlag = true; }

  /**
   * 线性同步本帧 SoA 变换/网格/灯光/四轨桥接数据（0 OOP 散射）。
   * 若传入 camera 且已绑定 dispatcher，则自动驱动 dispatcher.update(camera, opts)。
   */
  function sync(camera = null, { force = false, updateOpts = undefined } = {}) {
    if (disposed) return null;
    world.flushTransforms();

    const tfStore = world.transformStore;
    const worldMatArr = tfStore.getFieldArray('worldMatrix');
    const worldPosArr = tfStore.getFieldArray('worldPosition');
    const worldScaleArr = tfStore.getFieldArray('worldScale');
    const worldRevArr = tfStore.getFieldArray('worldRevision');

    let meshSlot = 0;
    let hash = 2166136261 >>> 0;
    activeEntries.length = 0;

    const meshPool = world.ecs.getPool('FtMeshRenderer');
    if (meshPool && meshPool.count > 0) {
      const matIdArr = meshPool.getFieldArray('materialId');
      const colorArr = meshPool.getFieldArray('color');
      const roughArr = meshPool.getFieldArray('roughness');
      const metalArr = meshPool.getFieldArray('metallic');
      const shadowArr = meshPool.getFieldArray('castShadow');
      const assetArr = meshPool.getFieldArray('assetUrl');

      world.ecs.query(['Transform', 'FtMeshRenderer'], (entityId, denseIndices) => {
        const go = world.findByEntityId(entityId);
        const isActive = go ? Boolean(go.activeInHierarchy) : true;
        if (skipInactive && !isActive) return;

        const td = denseIndices[0];
        const md = denseIndices[1];
        const slot = acquireEntrySlot(meshSlot++);
        const mOff = td * 16;
        const pOff = td * 3;
        const cOff = md * 3;

        copyMat16(worldMatArr, mOff, slot.matrix16);
        slot.entityId = entityId;
        slot.itemId = entityId;
        slot.x = worldPosArr[pOff];
        slot.y = worldPosArr[pOff + 1];
        slot.z = worldPosArr[pOff + 2];
        const sx = worldScaleArr[pOff];
        const sy = worldScaleArr[pOff + 1];
        const sz = worldScaleArr[pOff + 2];
        slot.scale = Math.max(Math.abs(sx) || 1, Math.abs(sy) || 1, Math.abs(sz) || 1);
        slot.radius = estimateBoundingRadiusFromScale(sx, sy, sz);
        const nextMatId = Math.trunc(matIdArr[md] || 0);
        if (nextMatId !== slot.materialId) { slot.materialId = nextMatId; slot.materialKey = String(nextMatId); }
        slot.variantIndex = nextMatId;
        slot.shaderVariantKey = resolveVariantKey ? resolveVariantKey(slot, go) : undefined;
        const nr = colorArr[cOff]; const ng = colorArr[cOff + 1]; const nb = colorArr[cOff + 2];
        slot.r = nr; slot.g = ng; slot.b = nb;
        if (nr !== slot._hexR || ng !== slot._hexG || nb !== slot._hexB) {
          slot._hexR = nr; slot._hexG = ng; slot._hexB = nb;
          slot.colorHex = rgb01ToHex(nr, ng, nb);
        }
        slot.roughness = roughArr[md];
        slot.metallic = metalArr[md];
        slot.castShadow = shadowArr[md] !== 0;
        slot.assetUrl = assetArr[md] ?? null;
        slot.active = isActive;
        slot.geometry = resolveGeometry ? resolveGeometry(slot, go) : null;
        slot.material = resolveMaterial ? resolveMaterial(slot, go) : null;

        activeEntries.push(slot);

        // 轻量 FNV-1a 脏签名（实体号 + 世界矩阵版本 + 材质号 + 颜色/粗糙度/金属度/阴影/资产路径）
        hash = Math.imul(hash ^ (entityId >>> 0), 16777619) >>> 0;
        hash = Math.imul(hash ^ (worldRevArr[td] >>> 0), 16777619) >>> 0;
        hash = Math.imul(hash ^ (slot.materialId >>> 0), 16777619) >>> 0;
        hash = Math.imul(hash ^ Math.round(slot.roughness * 1000), 16777619) >>> 0;
        hash = Math.imul(hash ^ Math.round(nr * 1000), 16777619) >>> 0;
        hash = Math.imul(hash ^ Math.round(ng * 1000), 16777619) >>> 0;
        hash = Math.imul(hash ^ Math.round(nb * 1000), 16777619) >>> 0;
        hash = Math.imul(hash ^ Math.round(slot.metallic * 1000), 16777619) >>> 0;
        hash = Math.imul(hash ^ (slot.castShadow ? 1 : 0), 16777619) >>> 0;
        if (slot.assetUrl) hash = hashStringFnv1a(hash, slot.assetUrl);

        if (onMeshEntry) onMeshEntry(slot, entityId, td, md);
      });
    }

    let lightCount = 0;
    const lightPool = world.ecs.getPool('FtLightComponent');
    if (lightPool && lightPool.count > 0) {
      const lTypeArr = lightPool.getFieldArray('lightType');
      const lColorArr = lightPool.getFieldArray('color');
      const lIntArr = lightPool.getFieldArray('intensity');
      const lRadArr = lightPool.getFieldArray('radius');
      const lShdArr = lightPool.getFieldArray('castShadow');
      const lightTypeOptions = lightPool.schema?.fields?.lightType?.options || ['point', 'spot', 'directional'];

      world.ecs.query(['Transform', 'FtLightComponent'], (entityId, denseIndices) => {
        const go = world.findByEntityId(entityId);
        if (skipInactive && go && !go.activeInHierarchy) return;
        const td = denseIndices[0];
        const ld = denseIndices[1];
        const pOff = td * 3;
        const cOff = ld * 3;
        lightScratch.entityId = entityId;
        lightScratch.x = worldPosArr[pOff];
        lightScratch.y = worldPosArr[pOff + 1];
        lightScratch.z = worldPosArr[pOff + 2];
        lightScratch.lightTypeIndex = lTypeArr[ld];
        lightScratch.lightType = lightTypeOptions[lTypeArr[ld]] || 'point';
        const lr = lColorArr[cOff]; const lg = lColorArr[cOff + 1]; const lb = lColorArr[cOff + 2];
        lightScratch.r = lr; lightScratch.g = lg; lightScratch.b = lb;
        if (lr !== lightHexR || lg !== lightHexG || lb !== lightHexB) {
          lightHexR = lr; lightHexG = lg; lightHexB = lb;
          lightScratch.colorHex = rgb01ToHex(lr, lg, lb);
        }
        lightScratch.intensity = lIntArr[ld];
        lightScratch.radius = lRadArr[ld];
        lightScratch.castShadow = lShdArr[ld] !== 0;
        lightCount += 1;
        if (onLightEntry) onLightEntry(lightScratch, entityId, td, ld);
      });
    }

    let trackBridgeCount = 0;
    const trackPool = world.ecs.getPool('FtRenderTrackBridgeComponent');
    if (trackPool && trackPool.count > 0) {
      const tIdxArr = trackPool.getFieldArray('track');
      const tCntArr = trackPool.getFieldArray('instanceCount');
      const tMaskArr = trackPool.getFieldArray('cullingMask');
      const tAssetArr = trackPool.getFieldArray('assetRef');
      const trackOptions = trackPool.schema?.fields?.track?.options || ['auto', 'ft_vm', 'ft_instance', 'ft_static_batch', 'single_object'];

      world.ecs.query(['Transform', 'FtRenderTrackBridgeComponent'], (entityId, denseIndices) => {
        const go = world.findByEntityId(entityId);
        if (skipInactive && go && !go.activeInHierarchy) return;
        const td = denseIndices[0];
        const bd = denseIndices[1];
        const pOff = td * 3;
        bridgeScratch.entityId = entityId;
        bridgeScratch.x = worldPosArr[pOff];
        bridgeScratch.y = worldPosArr[pOff + 1];
        bridgeScratch.z = worldPosArr[pOff + 2];
        bridgeScratch.trackIndex = tIdxArr[bd];
        bridgeScratch.track = trackOptions[tIdxArr[bd]] || 'auto';
        bridgeScratch.assetRef = tAssetArr[bd] ?? null;
        bridgeScratch.instanceCount = Math.trunc(tCntArr[bd] || 1);
        bridgeScratch.cullingMask = tMaskArr[bd] >>> 0;
        trackBridgeCount += 1;
        if (onTrackBridgeEntry) onTrackBridgeEntry(bridgeScratch, entityId, td, bd);
      });
    }

    let dispatcherUpdated = false;
    if (dispatcher && (force || dirtyFlag || hash !== lastDispatcherHash || meshSlot !== lastMeshCount)) {
      if (lastDispatcherHash !== -1 && !force && typeof dispatcher.syncInstances === 'function') {
        dispatcher.syncInstances(activeEntries);
      } else {
        dispatcher.setInstances(activeEntries);
      }
      lastDispatcherHash = hash;
      dirtyFlag = false;
      dispatcherUpdated = true;
    }

    const trackStats = (dispatcher && camera) ? dispatcher.update(camera, updateOpts) : null;
    lastMeshCount = meshSlot;
    lastLightCount = lightCount;
    lastTrackBridgeCount = trackBridgeCount;
    syncCount += 1;

    if (onFrameEnd) onFrameEnd({ meshCount: meshSlot, lightCount, trackBridgeCount, dispatcherUpdated });
    return {
      meshCount: meshSlot,
      lightCount,
      trackBridgeCount,
      transformCount: tfStore.count,
      dispatcherUpdated,
      trackStats,
    };
  }

  /** 原点漂移协同：默认同步漂移 SceneGraphWorld 与绑定四轨调度器（防双倍偏移可传 shiftWorld: false）。 */
  function applyOriginShift(dx, dy, dz, { shiftWorld = true } = {}) {
    if (disposed) return;
    if (shiftWorld) world.applyOriginShift(dx, dy, dz);
    dispatcher?.applyOriginShift?.(dx, dy, dz);
    dirtyFlag = true;
  }

  function getStats() {
    return {
      meshCount: world.ecs.getPool('FtMeshRenderer')?.count || 0,
      lightCount: world.ecs.getPool('FtLightComponent')?.count || 0,
      trackBridgeCount: world.ecs.getPool('FtRenderTrackBridgeComponent')?.count || 0,
      transformCount: world.transformStore.count,
      lastSyncedMeshCount: lastMeshCount,
      lastSyncedLightCount: lastLightCount,
      lastSyncedTrackBridgeCount: lastTrackBridgeCount,
      syncCount,
      dispatcherTrack: dispatcher?.activeTrack || null,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    activeEntries.length = 0;
    entryPool.length = 0;
    lastMeshCount = 0;
    lastLightCount = 0;
    lastTrackBridgeCount = 0;
    lastDispatcherHash = -1;
  }

  return {
    sync,
    markDirty,
    applyOriginShift,
    getActiveEntries: () => activeEntries,
    getStats,
    dispose,
  };
}
