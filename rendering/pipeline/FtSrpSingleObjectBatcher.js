// FtSrpSingleObjectBatcher.js — 对标并超越 Unity SRP Batcher 的异构单物体变体分桶 + 独立 Per-Material 池 + WebGPU Storage/firstInstance 批处理器（L3 · <=380L）。
// 铁律：1) (shaderVariantKey → materialBindGroupKey → geometryKey) 确定性分桶，FT_PBR 6 变体每桶仅 1 次 setPipeline；
//       2) WebGPU 默认 'storage_first_instance'：每活跃桶仅 1 setPipeline + 1 setBindGroup(0)，逐物 0 BindGroup，firstInstance=slot；
//       3) 独立 FtSrpPerMaterialBuffer + FtSrpPerObjectBuffer 持久化池，静止双 0 B 上传，完整保留 'dynamic_offset' 回退与 4 轮 +0/+0。

import { extractFrustumPlanesInto } from '@ft/common/ft-instance/index.js';
import { resolveRenderingBackend, makeBackendGroup, makeBackendMat4, makeBackendMesh } from '../../backend-adapter/index.js';
import { FT_PBR_VARIANT_CATALOG } from '../pbr/FtPbrVariantMatrix.js';
import { FT_SRP_PER_OBJECT_PAYLOAD_BYTES, FT_SRP_PER_OBJECT_PAYLOAD_FLOATS, FT_SRP_DEFAULT_ALIGN_BYTES, WGSL_FT_SRP_SINGLE_OBJECT_SHADER, numOrDefault, computeSrpNormalMatrix3x4Into, packSrpPbrSignature, createFtSrpPerObjectBuffer } from './FtSrpPerObjectBuffer.js';
import { FT_SRP_PER_MATERIAL_DEFAULT_BYTES, FT_SRP_PER_MATERIAL_MAX_BYTES, FT_SRP_FIELD_FLOATS, compileSrpMaterialSchema, createFtSrpPerMaterialBuffer } from './FtSrpPerMaterialBuffer.js';

export { FT_SRP_PER_OBJECT_PAYLOAD_BYTES, FT_SRP_PER_OBJECT_PAYLOAD_FLOATS, FT_SRP_DEFAULT_ALIGN_BYTES, WGSL_FT_SRP_SINGLE_OBJECT_SHADER, computeSrpNormalMatrix3x4Into, createFtSrpPerObjectBuffer, FT_SRP_PER_MATERIAL_DEFAULT_BYTES, FT_SRP_PER_MATERIAL_MAX_BYTES, FT_SRP_FIELD_FLOATS, compileSrpMaterialSchema, createFtSrpPerMaterialBuffer };

export const FT_SRP_BINDING_MODES = Object.freeze({ STORAGE_FIRST_INSTANCE: 'storage_first_instance', DYNAMIC_OFFSET: 'dynamic_offset' });
const FLAG_ACTIVE = 1, FLAG_USER_VISIBLE = 2, FLAG_CULLED_VISIBLE = 4;

export function resolveSrpShaderVariantKey(spec, fallbackVariantKey = FT_PBR_VARIANT_CATALOG[0].variantKey) {
  if (spec?.shaderVariantKey) return String(spec.shaderVariantKey);
  const mat = spec?.material, matVar = mat?.userData?.ftShaderVariantKey || mat?.ftVariantKey || mat?.variantKey;
  if (matVar) return String(matVar);
  if (Number.isInteger(spec?.variantIndex)) return FT_PBR_VARIANT_CATALOG[((spec.variantIndex % 6) + 6) % 6].variantKey;
  if (mat?.alphaTest > 0 || spec?.alphaCutout) return FT_PBR_VARIANT_CATALOG[1].variantKey;
  return fallbackVariantKey;
}

/** 创建对标并超越 Unity SRP Batcher 的异构单物体渲染器（变体分桶 + Per-Object/Per-Material 双持久化池 + StorageBuffer firstInstance）。 */
export function createFtSrpSingleObjectBatcher(opts = {}) {
  const {
    THREE = null, backendAdapter = null, scene = null, device = null, gl = null, onUploadRange = null, onMaterialUploadRange = null,
    perMaterialBuffer = null, materialSlotBytes = FT_SRP_PER_MATERIAL_DEFAULT_BYTES, initialMaterialCapacity = 64,
    defaultBindingMode = FT_SRP_BINDING_MODES.STORAGE_FIRST_INSTANCE, defaultGeometry = null, defaultMaterial = null,
    initialCapacity = 64, slotAlignmentBytes = FT_SRP_DEFAULT_ALIGN_BYTES, cullDistance = 420, baseRenderOrder = 0, groupName = 'FT_SingleObjectTrack',
  } = opts;
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  const perObjBuf = createFtSrpPerObjectBuffer({ device, gl, onUploadRange, initialCapacity, slotAlignmentBytes });
  const ownsPerMatBuf = !perMaterialBuffer;
  const perMatBuf = perMaterialBuffer || createFtSrpPerMaterialBuffer({
    device, gl, onUploadRange: onMaterialUploadRange, initialCapacity: initialMaterialCapacity, slotBytes: materialSlotBytes, lazyGpuAlloc: true,
  });
  const slotStrideBytes = perObjBuf.slotStrideBytes;
  let slotFlagsU8 = new Uint8Array(perObjBuf.capacity), slotSeenEpochU32 = new Uint32Array(perObjBuf.capacity);
  const slotRecords = new Array(perObjBuf.capacity).fill(null);
  const idToSlot = new Map(), geoIdMap = new WeakMap(), matIdMap = new WeakMap();
  const buckets = [], activeSortScratch = [], dynOffScratch = [0];
  let nextWeakSeq = 1, regSeq = 0, syncEpoch = 0, activeCount = 0, bucketsDirty = true, flushedInUpdate = false, disposed = false;

  const group = makeBackendGroup(backendCtx, groupName);
  if (group) scene?.add?.(group);
  const vpMatScratch = backendCtx.hasBackend ? makeBackendMat4(backendCtx) : null;
  const frustumScratch = new Float32Array(24), mat16Scratch = new Float32Array(16);
  const frameStatsOut = {
    track: 'single_object', bindingMode: defaultBindingMode, totalActive: 0, visibleTotal: 0, culledCount: 0, drawCalls: 0,
    pipelineSwitches: 0, bindGroupSwitches: 0, perObjectBindGroupCalls: 0, dirtyUploadBytes: 0, dirtyRangeCount: 0,
    perMaterialDirtyUploadBytes: 0, perMaterialDirtyRangeCount: 0, materialSlotCount: 0,
    bucketCount: 0, slotStrideBytes, capacity: perObjBuf.capacity, lodCounts: [0, 0, 0],
  };

  function syncLocalArraysCapacity() {
    const cap = perObjBuf.capacity;
    if (slotFlagsU8.length >= cap) return;
    const nf = new Uint8Array(cap); nf.set(slotFlagsU8); slotFlagsU8 = nf;
    const ns = new Uint32Array(cap); ns.set(slotSeenEpochU32); slotSeenEpochU32 = ns;
    while (slotRecords.length < cap) slotRecords.push(null);
    frameStatsOut.capacity = cap;
  }

  function resolveObjKey(obj, prefix, map, explicitKey) {
    if (explicitKey !== undefined && explicitKey !== null) return String(explicitKey);
    if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return `${prefix}:default`;
    if (obj.uuid) return String(obj.uuid);
    if (obj.id !== undefined) return `${prefix}:${obj.id}`;
    let k = map.get(obj); if (!k) { k = `${prefix}:${nextWeakSeq++}`; map.set(obj, k); }
    return k;
  }

  function resolveMaterialSlotForSpec(spec, fallbackSlot = 0) {
    if (spec?.materialSlot !== undefined && spec?.materialSlot !== null) return Math.max(0, Math.trunc(Number(spec.materialSlot) || 0)) >>> 0;
    const key = spec?.materialId ?? spec?.materialKey ?? spec?.materialBindGroupKey;
    if (key !== undefined && key !== null) { const found = perMatBuf.getMaterialSlot(key); if (found >= 0) return found >>> 0; }
    return fallbackSlot >>> 0;
  }

  function syncThreeMeshTransform(mesh, m16, spec) {
    if (!mesh || !m16) return;
    if (spec?.matrix16 && vpMatScratch?.fromArray && typeof vpMatScratch.decompose === 'function' && mesh.quaternion && mesh.scale) {
      vpMatScratch.fromArray(m16); vpMatScratch.decompose(mesh.position, mesh.quaternion, mesh.scale); return;
    }
    mesh.position?.set?.(m16[12], m16[13], m16[14]);
    if (spec?.scale !== undefined || spec?.matrix16) mesh.scale?.setScalar?.(numOrDefault(spec?.scale, Math.hypot(m16[0], m16[1], m16[2]) || 1));
    if (!spec?.matrix16 && spec?.rotY !== undefined && mesh.rotation) mesh.rotation.y = numOrDefault(spec.rotY, 0);
  }

  function registerObject(spec = {}) {
    if (disposed) return -1;
    const itemId = spec.itemId ?? `srp_${regSeq}`;
    if (idToSlot.has(itemId)) { updateObject(itemId, spec); return idToSlot.get(itemId); }
    const slot = perObjBuf.allocSlot(slotFlagsU8); syncLocalArraysCapacity();
    const geo = spec.geometry || defaultGeometry, mat = spec.material || defaultMaterial;
    const variantKey = resolveSrpShaderVariantKey({ ...spec, material: mat });
    const matBgKey = resolveObjKey(mat, 'mat', matIdMap, spec.materialBindGroupKey ?? spec.materialKey ?? spec.materialId);
    const geoKey = resolveObjKey(geo, 'geo', geoIdMap, spec.geometryKey);
    const materialSlot = resolveMaterialSlotForSpec(spec, 0);
    const mesh = group ? makeBackendMesh(backendCtx, geo, mat) : null;
    if (mesh) {
      mesh.visible = spec.visible !== false;
      mesh.userData = { ftLodTier: 0, ftItemId: itemId, ftSrpSlot: slot, ftSrpMaterialSlot: materialSlot, ftShaderVariantKey: variantKey };
      group.add(mesh);
    }
    slotRecords[slot] = { slot, itemId, shaderVariantKey: variantKey, materialBindGroupKey: matBgKey, materialSlot, geometryKey: geoKey, geometry: geo, material: mat, mesh, seq: regSeq++ };
    slotFlagsU8[slot] = FLAG_ACTIVE | (spec.visible === false ? 0 : (FLAG_USER_VISIBLE | FLAG_CULLED_VISIBLE));
    idToSlot.set(itemId, slot); activeCount += 1;
    const wRes = perObjBuf.writeSlot(slot, { ...spec, materialSlot }, true);
    syncThreeMeshTransform(mesh, wRes.m16, spec); bucketsDirty = true;
    return slot;
  }

  function updateObject(itemId, patch = {}) {
    const slot = idToSlot.get(itemId);
    if (slot === undefined || !(slotFlagsU8[slot] & FLAG_ACTIVE)) return false;
    const rec = slotRecords[slot];
    const hasKeyPatch = patch.geometry !== undefined || patch.material !== undefined || patch.shaderVariantKey !== undefined || patch.variantIndex !== undefined
      || patch.materialKey !== undefined || patch.materialBindGroupKey !== undefined || patch.materialId !== undefined || patch.geometryKey !== undefined || patch.alphaCutout !== undefined;
    let keyChanged = false;
    if (hasKeyPatch) {
      if (patch.geometry) { rec.geometry = patch.geometry; if (rec.mesh) rec.mesh.geometry = patch.geometry; }
      if (patch.material) { rec.material = patch.material; if (rec.mesh) rec.mesh.material = patch.material; }
      const nextVar = (patch.shaderVariantKey !== undefined || patch.variantIndex !== undefined || patch.material !== undefined || patch.alphaCutout !== undefined)
        ? resolveSrpShaderVariantKey({ ...rec, ...patch, material: rec.material }) : rec.shaderVariantKey;
      const nextMatBg = (patch.materialBindGroupKey !== undefined || patch.materialKey !== undefined || patch.materialId !== undefined || patch.material !== undefined)
        ? resolveObjKey(rec.material, 'mat', matIdMap, patch.materialBindGroupKey ?? patch.materialKey ?? patch.materialId) : rec.materialBindGroupKey;
      const nextGeo = (patch.geometryKey !== undefined || patch.geometry !== undefined) ? resolveObjKey(rec.geometry, 'geo', geoIdMap, patch.geometryKey) : rec.geometryKey;
      if (nextVar !== rec.shaderVariantKey || nextMatBg !== rec.materialBindGroupKey || nextGeo !== rec.geometryKey) {
        rec.shaderVariantKey = nextVar; rec.materialBindGroupKey = nextMatBg; rec.geometryKey = nextGeo;
        if (rec.mesh?.userData) rec.mesh.userData.ftShaderVariantKey = nextVar;
        bucketsDirty = true; keyChanged = true;
      }
    }
    const nextMatSlot = (patch.materialSlot !== undefined || patch.materialId !== undefined || patch.materialKey !== undefined) ? resolveMaterialSlotForSpec(patch, rec.materialSlot) : rec.materialSlot;
    const matSlotChanged = nextMatSlot !== rec.materialSlot;
    if (matSlotChanged) { rec.materialSlot = nextMatSlot; if (rec.mesh?.userData) rec.mesh.userData.ftSrpMaterialSlot = nextMatSlot; }
    if (patch.visible !== undefined) setItemVisible(itemId, patch.visible);
    const wRes = perObjBuf.writeSlot(slot, matSlotChanged ? { ...patch, materialSlot: nextMatSlot } : patch, false);
    if (wRes.matChanged) syncThreeMeshTransform(rec.mesh, wRes.m16, patch);
    return keyChanged || matSlotChanged || wRes.matChanged || wRes.pbrChanged;
  }

  function removeObject(itemId) {
    const slot = idToSlot.get(itemId);
    if (slot === undefined) return false;
    if (slotRecords[slot]?.mesh && group) group.remove(slotRecords[slot].mesh);
    slotRecords[slot] = null; slotFlagsU8[slot] = 0; idToSlot.delete(itemId);
    perObjBuf.freeSlot(slot); activeCount = Math.max(0, activeCount - 1); bucketsDirty = true; return true;
  }

  function clearAllObjects() {
    for (let s = 0; s < perObjBuf.highWaterSlot; s += 1) { if (slotRecords[s]?.mesh && group) group.remove(slotRecords[s].mesh); slotRecords[s] = null; slotFlagsU8[s] = 0; }
    idToSlot.clear(); buckets.length = 0; perObjBuf.clear(); activeCount = 0; regSeq = 0; bucketsDirty = true;
  }

  function setInstances(list = []) {
    clearAllObjects();
    if (perObjBuf.ensureCapacity(Math.max(8, list.length), slotFlagsU8)) syncLocalArraysCapacity();
    for (let i = 0; i < list.length; i += 1) registerObject(list[i]?.itemId !== undefined ? list[i] : { ...list[i], itemId: i });
    rebuildBuckets();
  }

  function sweepUnseenSlots() {
    let removed = 0;
    for (let s = 0; s < perObjBuf.highWaterSlot; s += 1) { if ((slotFlagsU8[s] & FLAG_ACTIVE) && slotSeenEpochU32[s] !== syncEpoch) { removeObject(slotRecords[s].itemId); removed += 1; } }
    return removed;
  }

  function syncObjects(list = []) {
    if (disposed) return 0;
    syncEpoch = (syncEpoch + 1) >>> 0 || 1;
    let changedSlots = 0;
    for (let i = 0; i < list.length; i += 1) {
      const it = list[i], id = it.itemId ?? i, existing = idToSlot.get(id);
      if (existing === undefined) { const s = registerObject(it.itemId !== undefined ? it : { ...it, itemId: id }); if (s >= 0) { slotSeenEpochU32[s] = syncEpoch; changedSlots += 1; } }
      else { slotSeenEpochU32[existing] = syncEpoch; if (updateObject(id, it)) changedSlots += 1; }
    }
    return changedSlots + sweepUnseenSlots();
  }

  /** 零 OOP 散射直连 SceneGraphWorld (FtEcsComponentPool + TransformSoAStore) 增量灌入，静止实体 0 B 上传！ */
  function syncFromEcsWorld(world, { resolveVariantKey = null, resolveGeometry = null, resolveMaterial = null, skipInactive = true } = {}) {
    if (disposed || !world?.ecs || !world?.transformStore) return 0;
    world.flushTransforms();
    const tf = world.transformStore, meshPool = world.ecs.getPool('FtMeshRenderer');
    const worldMatArr = tf.getFieldArray('worldMatrix'), worldScaleArr = tf.getFieldArray('worldScale'), worldRevArr = tf.getFieldArray('worldRevision');
    syncEpoch = (syncEpoch + 1) >>> 0 || 1;
    let changed = 0;
    if (meshPool && meshPool.count > 0) {
      const matIdArr = meshPool.getFieldArray('materialId'), colorArr = meshPool.getFieldArray('color');
      const roughArr = meshPool.getFieldArray('roughness'), metalArr = meshPool.getFieldArray('metallic'), shadowArr = meshPool.getFieldArray('castShadow');
      world.ecs.query(['Transform', 'FtMeshRenderer'], (entityId, denseIdx) => {
        const go = world.findByEntityId(entityId);
        if (skipInactive && go && !go.activeInHierarchy) return;
        const td = denseIdx[0], md = denseIdx[1], mOff = td * 16, pOff = td * 3, cOff = md * 3;
        const rev = (worldRevArr[td] >>> 0) || 1, matId = Math.trunc(matIdArr[md] || 0);
        const r = colorArr[cOff], g = colorArr[cOff + 1], b = colorArr[cOff + 2], rough = roughArr[md], metal = metalArr[md], shd = shadowArr[md] !== 0 ? 1 : 0;
        const sig = (packSrpPbrSignature(r, g, b, 1, rough, metal, shd) ^ Math.imul(matId + 1, 2654435761)) >>> 0 || 1;
        const matSlot = Math.max(0, perMatBuf.getMaterialSlot(String(matId)));
        let slot = idToSlot.get(entityId);
        if (slot === undefined) {
          for (let k = 0; k < 16; k += 1) mat16Scratch[k] = worldMatArr[mOff + k];
          const geo = resolveGeometry ? resolveGeometry(entityId, matId, go) : defaultGeometry, mat = resolveMaterial ? resolveMaterial(entityId, matId, go) : defaultMaterial;
          const varKey = resolveVariantKey ? resolveVariantKey(entityId, matId, go) : FT_PBR_VARIANT_CATALOG[((matId % 6) + 6) % 6].variantKey;
          slot = registerObject({ itemId: entityId, matrix16: mat16Scratch, r, g, b, roughness: rough, metallic: metal, castShadow: shd !== 0, geometry: geo, material: mat, materialKey: String(matId), materialSlot: matSlot, shaderVariantKey: varKey });
          slotRecords[slot].ecsMatId = matId; perObjBuf.getWorldRevView()[slot] = rev; perObjBuf.getPbrSigView()[slot] = sig; slotSeenEpochU32[slot] = syncEpoch; changed += 1;
          return;
        }
        slotSeenEpochU32[slot] = syncEpoch;
        const rec = slotRecords[slot];
        if (rec && rec.ecsMatId !== matId) {
          rec.ecsMatId = matId; rec.materialBindGroupKey = String(matId); rec.materialSlot = matSlot;
          rec.shaderVariantKey = resolveVariantKey ? resolveVariantKey(entityId, matId, go) : FT_PBR_VARIANT_CATALOG[((matId % 6) + 6) % 6].variantKey;
          if (resolveMaterial) { rec.material = resolveMaterial(entityId, matId, go); if (rec.mesh) rec.mesh.material = rec.material; }
          bucketsDirty = true; changed += 1;
        }
        const ms = Math.max(Math.abs(worldScaleArr[pOff]) || 1, Math.abs(worldScaleArr[pOff + 1]) || 1, Math.abs(worldScaleArr[pOff + 2]) || 1);
        const wRes = perObjBuf.writeSlotFromSoA(slot, worldMatArr, mOff, ms, rev, r, g, b, rough, metal, shd, sig, matSlot);
        if (wRes.matChanged) syncThreeMeshTransform(slotRecords[slot]?.mesh, wRes.m16, { matrix16: wRes.m16, scale: ms });
        if (wRes.matChanged || wRes.pbrChanged) changed += 1;
      });
    }
    return changed + sweepUnseenSlots();
  }

  function rebuildBuckets() {
    buckets.length = 0; activeSortScratch.length = 0;
    const hw = perObjBuf.highWaterSlot;
    for (let s = 0; s < hw; s += 1) { if ((slotFlagsU8[s] & FLAG_ACTIVE) && slotRecords[s]) activeSortScratch.push(slotRecords[s]); }
    activeSortScratch.sort((a, b) => (a.shaderVariantKey < b.shaderVariantKey ? -1 : (a.shaderVariantKey > b.shaderVariantKey ? 1 : 0))
      || (a.materialBindGroupKey < b.materialBindGroupKey ? -1 : (a.materialBindGroupKey > b.materialBindGroupKey ? 1 : 0))
      || (a.geometryKey < b.geometryKey ? -1 : (a.geometryKey > b.geometryKey ? 1 : 0)) || (a.seq - b.seq));
    let curBucket = null;
    if (group && Array.isArray(group.children)) group.children.length = 0;
    for (let i = 0; i < activeSortScratch.length; i += 1) {
      const rec = activeSortScratch[i];
      if (!curBucket || curBucket.shaderVariantKey !== rec.shaderVariantKey) { curBucket = { shaderVariantKey: rec.shaderVariantKey, slots: [] }; buckets.push(curBucket); }
      curBucket.slots.push(rec.slot);
      if (rec.mesh) { rec.mesh.renderOrder = baseRenderOrder + i; if (group && Array.isArray(group.children)) group.children.push(rec.mesh); }
    }
    bucketsDirty = false;
  }

  function setItemVisible(itemId, visible) {
    if (disposed) return null;
    const slot = idToSlot.get(itemId);
    if (slot === undefined || !(slotFlagsU8[slot] & FLAG_ACTIVE)) return null;
    const nextVis = Boolean(visible);
    if (nextVis) slotFlagsU8[slot] |= (FLAG_USER_VISIBLE | FLAG_CULLED_VISIBLE);
    else slotFlagsU8[slot] &= ~(FLAG_USER_VISIBLE | FLAG_CULLED_VISIBLE);
    if (slotRecords[slot]?.mesh) slotRecords[slot].mesh.visible = nextVis;
    return { changed: true, itemId, visible: nextVis };
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    const sx = numOrDefault(dx, 0), sy = numOrDefault(dy, 0), sz = numOrDefault(dz, 0);
    perObjBuf.shiftActiveSlots(slotFlagsU8, sx, sy, sz);
    for (let s = 0; s < perObjBuf.highWaterSlot; s += 1) {
      const m = (slotFlagsU8[s] & FLAG_ACTIVE) ? slotRecords[s]?.mesh : null;
      if (m?.position) { m.position.x += sx; m.position.y += sy; m.position.z += sz; }
    }
  }

  function update(camera = null, opts = {}) {
    if (disposed) return null;
    if (bucketsDirty) rebuildBuckets();
    perObjBuf.flushDirtyRanges(); perMatBuf.flushDirtyRanges(); flushedInUpdate = true;
    const boundsF32 = perObjBuf.getBoundsView();
    let hasFrustum = false;
    if (opts.enableFrustum !== false && typeof vpMatScratch?.multiplyMatrices === 'function' && camera?.projectionMatrix && camera?.matrixWorldInverse) {
      camera.updateMatrixWorld?.(); vpMatScratch.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      extractFrustumPlanesInto(vpMatScratch.elements, frustumScratch); hasFrustum = true;
    }
    const hasCamPos = Boolean(camera?.position), cx = camera?.position?.x || 0, cy = camera?.position?.y || 0, cz = camera?.position?.z || 0;
    let visCount = 0, pipeSwitches = 0, bgSwitches = 0;
    for (let b = 0; b < buckets.length; b += 1) {
      const slots = buckets[b].slots; let bucketActive = false, lastBgKey = null;
      for (let i = 0; i < slots.length; i += 1) {
        const s = slots[i], rec = slotRecords[s];
        if (!(slotFlagsU8[s] & FLAG_USER_VISIBLE)) { slotFlagsU8[s] &= ~FLAG_CULLED_VISIBLE; if (rec.mesh) rec.mesh.visible = false; continue; }
        let vis = true;
        if (hasCamPos) {
          const bOff = s * 4, px = boundsF32[bOff], py = boundsF32[bOff + 1], pz = boundsF32[bOff + 2], r = boundsF32[bOff + 3];
          const dx = px - cx, dy = py - cy, dz = pz - cz, lim = cullDistance + r;
          vis = (dx * dx + dy * dy + dz * dz) <= lim * lim;
          if (vis && hasFrustum) {
            for (let p = 0; p < 6; p += 1) { const o = p * 4; if (frustumScratch[o] * px + frustumScratch[o + 1] * py + frustumScratch[o + 2] * pz + frustumScratch[o + 3] < -r) { vis = false; break; } }
          }
        }
        if (vis) {
          slotFlagsU8[s] |= FLAG_CULLED_VISIBLE; visCount += 1;
          if (!bucketActive) { bucketActive = true; pipeSwitches += 1; }
          if (rec.materialBindGroupKey !== lastBgKey) { lastBgKey = rec.materialBindGroupKey; bgSwitches += 1; }
        } else slotFlagsU8[s] &= ~FLAG_CULLED_VISIBLE;
        if (rec.mesh) rec.mesh.visible = vis;
      }
    }
    frameStatsOut.bindingMode = defaultBindingMode; frameStatsOut.totalActive = activeCount; frameStatsOut.visibleTotal = visCount;
    frameStatsOut.culledCount = Math.max(0, activeCount - visCount); frameStatsOut.drawCalls = visCount;
    frameStatsOut.pipelineSwitches = pipeSwitches; frameStatsOut.bindGroupSwitches = bgSwitches; frameStatsOut.perObjectBindGroupCalls = 0;
    frameStatsOut.dirtyUploadBytes = perObjBuf.lastDirtyUploadBytes; frameStatsOut.dirtyRangeCount = perObjBuf.lastDirtyRangeCount;
    frameStatsOut.perMaterialDirtyUploadBytes = perMatBuf.lastDirtyUploadBytes; frameStatsOut.perMaterialDirtyRangeCount = perMatBuf.lastDirtyRangeCount;
    frameStatsOut.materialSlotCount = perMatBuf.activeCount; frameStatsOut.bucketCount = buckets.length; frameStatsOut.capacity = perObjBuf.capacity; frameStatsOut.lodCounts[0] = visCount;
    return frameStatsOut;
  }

  /** 原生 WebGPU SRP 编码：默认 'storage_first_instance'（每活跃桶 1 setPipeline + 1 setBindGroup(0)，逐物 0 BindGroup，firstInstance=slot），兼容 'dynamic_offset'。 */
  function encodeWebGpuPass(renderPass, { perFrameBindGroup = null, storageBindGroup = null, resolvePipeline = null, resolveMaterialBindGroup = null, bindingMode = null, useDynamicOffset = undefined } = {}) {
    if (disposed || !renderPass) return frameStatsOut;
    if (bucketsDirty) rebuildBuckets();
    if (!flushedInUpdate || perObjBuf.hasAnyDirty) perObjBuf.flushDirtyRanges();
    if (!flushedInUpdate || perMatBuf.hasAnyDirty) perMatBuf.flushDirtyRanges();
    flushedInUpdate = false;
    const effMode = bindingMode || (useDynamicOffset === true ? FT_SRP_BINDING_MODES.DYNAMIC_OFFSET : defaultBindingMode);
    const isDynamic = effMode === FT_SRP_BINDING_MODES.DYNAMIC_OFFSET, group0Bg = storageBindGroup || perFrameBindGroup;
    let draws = 0, pipeSw = 0, bgSw = 0, perObjBgCalls = 0;
    for (let b = 0; b < buckets.length; b += 1) {
      const bkt = buckets[b], slots = bkt.slots; let boundPipe = false, lastBgKey = null, lastGeoKey = null;
      for (let i = 0; i < slots.length; i += 1) {
        const s = slots[i];
        if ((slotFlagsU8[s] & (FLAG_USER_VISIBLE | FLAG_CULLED_VISIBLE)) !== (FLAG_USER_VISIBLE | FLAG_CULLED_VISIBLE)) continue;
        const rec = slotRecords[s];
        if (!boundPipe) {
          const pipe = resolvePipeline ? resolvePipeline(bkt.shaderVariantKey, rec) : rec.material?.pipeline;
          if (pipe) renderPass.setPipeline(pipe);
          pipeSw += 1; boundPipe = true;
          if (!isDynamic && group0Bg) renderPass.setBindGroup(0, group0Bg);
        }
        if (isDynamic && group0Bg) { dynOffScratch[0] = s * slotStrideBytes; renderPass.setBindGroup(0, group0Bg, dynOffScratch); perObjBgCalls += 1; }
        if (rec.materialBindGroupKey !== lastBgKey) {
          lastBgKey = rec.materialBindGroupKey; bgSw += 1;
          const mBg = resolveMaterialBindGroup ? resolveMaterialBindGroup(rec.materialBindGroupKey, rec) : rec.material?.bindGroup;
          if (mBg) renderPass.setBindGroup(1, mBg);
        }
        if (rec.geometryKey !== lastGeoKey) {
          lastGeoKey = rec.geometryKey;
          if (rec.geometry?.vertexBuffer) renderPass.setVertexBuffer(0, rec.geometry.vertexBuffer);
          if (rec.geometry?.indexBuffer) renderPass.setIndexBuffer(rec.geometry.indexBuffer, rec.geometry.indexFormat || 'uint16');
        }
        const firstInst = isDynamic ? 0 : s, idxCnt = rec.geometry?.indexCount ?? rec.geometry?.index?.count ?? 0;
        if (idxCnt > 0) renderPass.drawIndexed(idxCnt, 1, 0, 0, firstInst);
        else renderPass.draw(rec.geometry?.vertexCount ?? rec.geometry?.attributes?.position?.count ?? 36, 1, 0, firstInst);
        draws += 1;
      }
    }
    frameStatsOut.bindingMode = effMode; frameStatsOut.drawCalls = draws; frameStatsOut.pipelineSwitches = pipeSw;
    frameStatsOut.bindGroupSwitches = bgSw; frameStatsOut.perObjectBindGroupCalls = perObjBgCalls;
    frameStatsOut.dirtyUploadBytes = perObjBuf.lastDirtyUploadBytes; frameStatsOut.dirtyRangeCount = perObjBuf.lastDirtyRangeCount;
    frameStatsOut.perMaterialDirtyUploadBytes = perMatBuf.lastDirtyUploadBytes; frameStatsOut.perMaterialDirtyRangeCount = perMatBuf.lastDirtyRangeCount;
    frameStatsOut.materialSlotCount = perMatBuf.activeCount;
    return frameStatsOut;
  }

  return {
    registerObject, updateObject, removeObject, setInstances, syncObjects, syncFromEcsWorld, setItemVisible, applyOriginShift,
    registerMaterial: (id, cfg) => perMatBuf.registerMaterial(id, cfg), updateMaterial: (id, cfg) => perMatBuf.updateMaterial(id, cfg),
    setMaterialParam: (id, f, v) => perMatBuf.setMaterialParam(id, f, v), getMaterialParam: (id, f) => perMatBuf.getMaterialParam(id, f),
    removeMaterial: (id) => perMatBuf.removeMaterial(id), flushDirtyRanges: () => perObjBuf.flushDirtyRanges(), flushMaterialDirtyRanges: () => perMatBuf.flushDirtyRanges(),
    update, encodeWebGpuPass, get group() { return group; }, get activeCount() { return activeCount; }, get slotStrideBytes() { return slotStrideBytes; },
    get perObjectBuffer() { return perObjBuf; }, get perMaterialBuffer() { return perMatBuf; },
    getSlotIndex: (id) => idToSlot.get(id) ?? -1, getSlotByteOffset: (s) => s * slotStrideBytes, getMaterialSlot: (id) => perMatBuf.getMaterialSlot(id),
    getPerObjectBufferView: () => perObjBuf.getFloat32View(), getPerMaterialBufferView: () => perMatBuf.getFloat32View(),
    getGpuBuffer: () => perObjBuf.getGpuBuffer(), getMaterialGpuBuffer: () => perMatBuf.getGpuBuffer(), getWebGl2Ubo: () => perObjBuf.getWebGl2Ubo(),
    getBuckets: () => { if (bucketsDirty) rebuildBuckets(); return buckets.map((b) => ({ shaderVariantKey: b.shaderVariantKey, count: b.slots.length })); },
    getStats: () => ({ ...frameStatsOut, totalUploadedBytes: perObjBuf.totalUploadedBytes, totalMaterialUploadedBytes: perMatBuf.totalUploadedBytes, freeSlotCount: perObjBuf.freeSlotCount, highWaterSlot: perObjBuf.highWaterSlot, disposed }),
    dispose() { if (disposed) return; disposed = true; clearAllObjects(); if (group) group.parent?.remove?.(group); perObjBuf.dispose(); if (ownsPerMatBuf) perMatBuf.dispose(); },
  };
}
