// MechWeaponMountSync.js — 外挂武器挂点父局部四元数、静息倾角抵消与稳态零 GC 同步器（FTEngine v0.2.5.0 Phase L2B 拆解，100% 保持 v0.2.0.1 契约）。

import { resolveSystemsBackendAdapter } from '../../core/FtBackendAdapterBridge.js';
import {
  computeModelRestTransform,
  copyQuaternionFields,
  copyVector3Fields,
  invertQuaternionInPlace,
  invertUnitQuaternion,
  isDescendantOrSelf,
  multiplyQuaternions,
  multiplyQuaternionsInto,
  normalizeQuaternionInPlace,
} from './MechRigProfilesAndMath.js';

export function createMechWeaponMountSync({ rootObject, boundSlots, getHasAnimatedSinceRest }) {
  let weaponMountScratchSource = null;
  let weaponMountScratch = null;
  const weaponMountRestInvCache = new Map();

  function ensureWeaponMountScratch(backendAdapterOrThree) {
    if (!weaponMountScratch || weaponMountScratchSource !== backendAdapterOrThree) {
      weaponMountScratchSource = backendAdapterOrThree;
      const adapter = resolveSystemsBackendAdapter(backendAdapterOrThree);
      weaponMountScratch = {
        worldPos: adapter.math.createVec3(),
        worldQuat: adapter.math.createQuat(),
        parentWorldQuatInv: adapter.math.createQuat(),
        localQuat: adapter.math.createQuat(),
      };
    }
    return weaponMountScratch;
  }

  function computeRestLocalQuatInvFromHierarchy(binding, referenceParent) {
    if (!referenceParent || referenceParent === rootObject) {
      return invertUnitQuaternion(binding.modelRestQuaternion);
    }
    if (isDescendantOrSelf(referenceParent, rootObject)) {
      const parentModelRest = computeModelRestTransform(referenceParent, rootObject);
      const parentModelRestInv = invertUnitQuaternion(parentModelRest.modelRestQuaternion);
      const boneRestInParent = multiplyQuaternions(parentModelRestInv, binding.modelRestQuaternion);
      return invertUnitQuaternion(boneRestInParent);
    }
    return null;
  }

  function storeWeaponMountRestInv(slotKey, x, y, z, w, parentRef, coordinateSpace) {
    let entry = weaponMountRestInvCache.get(slotKey);
    if (!entry) {
      entry = { x, y, z, w, parentRef, coordinateSpace };
      weaponMountRestInvCache.set(slotKey, entry);
    } else {
      entry.x = x;
      entry.y = y;
      entry.z = z;
      entry.w = w;
      entry.parentRef = parentRef;
      entry.coordinateSpace = coordinateSpace;
    }
    return entry;
  }

  function captureWeaponMountRestPose(slotKey, referenceParent = rootObject, backendAdapterOrThree = null) {
    const binding = boundSlots[slotKey];
    if (!binding) return null;

    const refParent = referenceParent === undefined ? rootObject : referenceParent;
    const adapter = resolveSystemsBackendAdapter(backendAdapterOrThree);
    let invX = 0;
    let invY = 0;
    let invZ = 0;
    let invW = 1;

    if (adapter && typeof binding.bone.getWorldQuaternion === 'function') {
      const scratch = ensureWeaponMountScratch(backendAdapterOrThree);
      binding.bone.getWorldQuaternion(scratch.worldQuat);
      if (refParent && typeof refParent.getWorldQuaternion === 'function') {
        refParent.getWorldQuaternion(scratch.parentWorldQuatInv);
        invertQuaternionInPlace(scratch.parentWorldQuatInv);
        multiplyQuaternionsInto(scratch.parentWorldQuatInv, scratch.worldQuat, scratch.localQuat);
      } else {
        copyQuaternionFields(scratch.localQuat, scratch.worldQuat);
      }
      invertQuaternionInPlace(scratch.localQuat);
      invX = scratch.localQuat.x;
      invY = scratch.localQuat.y;
      invZ = scratch.localQuat.z;
      invW = scratch.localQuat.w;
    } else {
      const hierarchyInv = computeRestLocalQuatInvFromHierarchy(binding, refParent);
      if (!hierarchyInv) return null;
      const len = Math.hypot(hierarchyInv.x, hierarchyInv.y, hierarchyInv.z, hierarchyInv.w) || 1;
      invX = hierarchyInv.x / len;
      invY = hierarchyInv.y / len;
      invZ = hierarchyInv.z / len;
      invW = hierarchyInv.w / len;
    }

    storeWeaponMountRestInv(slotKey, invX, invY, invZ, invW, refParent || null, 'parentLocal');

    if (adapter) {
      const snapshot = adapter.math.createQuat();
      if (typeof snapshot.set === 'function') {
        snapshot.set(invX, invY, invZ, invW);
      } else {
        snapshot.x = invX;
        snapshot.y = invY;
        snapshot.z = invZ;
        snapshot.w = invW;
      }
      return snapshot;
    }
    return { x: invX, y: invY, z: invZ, w: invW };
  }

  function clearWeaponMountRestPoseCache(slotKey) {
    if (slotKey === undefined) {
      weaponMountRestInvCache.clear();
    } else {
      weaponMountRestInvCache.delete(slotKey);
    }
  }

  function syncExternalWeaponMount(slotKey, externalMountObject, backendAdapterOrThree, options = {}) {
    const binding = boundSlots[slotKey];
    const resolvedSource = options?.backendAdapter || backendAdapterOrThree;
    if (!binding || !externalMountObject || !resolvedSource) return false;
    if (typeof binding.bone.getWorldPosition !== 'function') return false;

    const coordinateSpace = options?.coordinateSpace === 'world' ? 'world' : 'parentLocal';
    const compensateRestPose = Boolean(options?.compensateRestPose);
    const explicitRestInv = options?.restBoneLocalQuatInv || null;

    const scratch = ensureWeaponMountScratch(resolvedSource);
    const parent = externalMountObject.parent || null;

    binding.bone.getWorldPosition(scratch.worldPos);
    if (coordinateSpace === 'parentLocal' && parent && typeof parent.worldToLocal === 'function') {
      parent.worldToLocal(scratch.worldPos);
    }
    copyVector3Fields(externalMountObject.position, scratch.worldPos);

    if (externalMountObject.quaternion && typeof binding.bone.getWorldQuaternion === 'function') {
      binding.bone.getWorldQuaternion(scratch.worldQuat);

      if (coordinateSpace === 'parentLocal' && parent && typeof parent.getWorldQuaternion === 'function') {
        parent.getWorldQuaternion(scratch.parentWorldQuatInv);
        invertQuaternionInPlace(scratch.parentWorldQuatInv);
        multiplyQuaternionsInto(scratch.parentWorldQuatInv, scratch.worldQuat, scratch.localQuat);
      } else {
        copyQuaternionFields(scratch.localQuat, scratch.worldQuat);
      }

      if (explicitRestInv) {
        multiplyQuaternionsInto(scratch.localQuat, explicitRestInv, scratch.localQuat);
      } else if (compensateRestPose) {
        let cachedRestInv = weaponMountRestInvCache.get(slotKey);
        if (
          !cachedRestInv ||
          cachedRestInv.parentRef !== parent ||
          cachedRestInv.coordinateSpace !== coordinateSpace
        ) {
          let captured = null;
          if (getHasAnimatedSinceRest() && coordinateSpace === 'parentLocal') {
            captured = computeRestLocalQuatInvFromHierarchy(binding, parent);
          }
          if (captured) {
            const len = Math.hypot(captured.x, captured.y, captured.z, captured.w) || 1;
            cachedRestInv = storeWeaponMountRestInv(
              slotKey,
              captured.x / len,
              captured.y / len,
              captured.z / len,
              captured.w / len,
              parent,
              coordinateSpace
            );
          } else {
            const lx = scratch.localQuat.x;
            const ly = scratch.localQuat.y;
            const lz = scratch.localQuat.z;
            const lw = scratch.localQuat.w;
            const len = Math.hypot(lx, ly, lz, lw) || 1;
            cachedRestInv = storeWeaponMountRestInv(
              slotKey,
              -lx / len,
              -ly / len,
              -lz / len,
              lw / len,
              parent,
              coordinateSpace
            );
          }
        }
        multiplyQuaternionsInto(scratch.localQuat, cachedRestInv, scratch.localQuat);
      }

      normalizeQuaternionInPlace(scratch.localQuat);
      copyQuaternionFields(externalMountObject.quaternion, scratch.localQuat);
    }

    return true;
  }

  return {
    captureWeaponMountRestPose,
    clearWeaponMountRestPoseCache,
    syncExternalWeaponMount,
  };
}
