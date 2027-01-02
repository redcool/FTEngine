// VirtualMeshDynamicInstancePool.js — 运行时 O(1) Sparse Free-List 动态实例池 + 脏区间局部 GPU 上传（零重建、零 GC，<=260L）。
// 职责：管理 [baseSlot .. baseSlot + capacity) 区间 64B VmInstanceTrs 实例槽、O(1) 增删、动静标志切换与脏区段 writeBuffer。

import { VM_INSTANCE_FLAG_DYNAMIC, VM_INSTANCE_STRIDE_BYTES, VM_INSTANCE_STRIDE_F32, packVmInstanceTrsInto } from './VmWgslCommon.js';

function quatToEulerXyz(qx, qy, qz, qw) {
  const sy = Math.max(-1, Math.min(1, 2 * (qx * qz + qw * qy)));
  const ry = Math.asin(sy);
  const rx = Math.abs(sy) < 0.99999
    ? Math.atan2(-2 * (qy * qz - qw * qx), 1 - 2 * (qx * qx + qy * qy))
    : Math.atan2(2 * (qy * qz + qw * qx), 1 - 2 * (qx * qx + qz * qz));
  const rz = Math.abs(sy) < 0.99999 ? Math.atan2(-2 * (qx * qy - qw * qz), 1 - 2 * (qy * qy + qz * qz)) : 0;
  return [rx, ry, rz];
}

/** 创建运行时动态实例池（零 GPU/DOM 静态依赖，100% 可独立单测，同时支持任意显式/动态实例的 Transform 读取、动静标志与 64B 局部写入）。 */
export function createVirtualMeshDynamicInstancePool({ instData, baseSlot = 0, capacity = 0, meshCount = 1, defaultMaterialCount = 8 } = {}) {
  const safeCap = Math.max(0, Math.trunc(capacity));
  const safeMeshes = Math.max(1, Math.trunc(meshCount));
  const f32 = new Float32Array(instData);
  const u32 = new Uint32Array(instData);

  // 初始化 Free-List（栈顶弹出即 O(1) 分配，越低槽位优先以收紧脏区间）
  const freeStack = new Int32Array(safeCap);
  let freeTop = safeCap;
  for (let i = 0; i < safeCap; i += 1) freeStack[i] = safeCap - 1 - i;
  const activeFlags = new Uint8Array(safeCap);
  const specs = new Array(safeCap);

  let activeCount = 0, dirtyMin = Infinity, dirtyMax = -1, flushCount = 0, lastUploadedBytes = 0;

  function markDirty(globalSlot) {
    if (globalSlot < dirtyMin) dirtyMin = globalSlot;
    if (globalSlot > dirtyMax) dirtyMax = globalSlot;
  }

  /** 动态生成一个实例，返回全局 slot 句柄（默认带 DYNAMIC 位，池满返回 -1）。 */
  function spawnInstance(spec = {}) {
    if (freeTop <= 0) return -1;
    freeTop -= 1;
    const localSlot = freeStack[freeTop], globalSlot = baseSlot + localSlot;
    activeFlags[localSlot] = 1; activeCount += 1;
    const meshId = ((Math.trunc(Number(spec.assetIndex ?? spec.meshId) || 0) % safeMeshes) + safeMeshes) % safeMeshes;
    const isStaticExplicit = spec.isStatic === true && spec.isDynamic !== true;
    const merged = { ...spec, assetIndex: meshId, isStatic: isStaticExplicit, isDynamic: !isStaticExplicit };
    specs[localSlot] = merged;
    packVmInstanceTrsInto(merged, meshId, meshId % defaultMaterialCount, f32, u32, globalSlot);
    markDirty(globalSlot);
    return globalSlot;
  }

  /** 销毁动态实例：仅将 boundScale (posAndScale.w) 归零，GPU Pass 0 与 CSM 1 周期跳过，零管线重建！ */
  function despawnInstance(globalSlot) {
    const localSlot = Math.trunc(globalSlot) - baseSlot;
    if (localSlot < 0 || localSlot >= safeCap || activeFlags[localSlot] === 0) return false;
    activeFlags[localSlot] = 0; specs[localSlot] = null; activeCount -= 1;
    const o = globalSlot * VM_INSTANCE_STRIDE_F32;
    f32[o + 3] = 0.0; f32[o + 11] = -1.0;
    freeStack[freeTop] = localSlot; freeTop += 1;
    markDirty(globalSlot);
    return true;
  }

  /** 局部增量更新实例 Transform / 材质 / 动画行 / 风场标志（同步 position↔x,y,z 并互斥清理旋转表示）。 */
  function updateInstanceTransform(globalSlot, patch = {}) {
    const localSlot = Math.trunc(globalSlot) - baseSlot;
    if (localSlot < 0 || localSlot >= safeCap || activeFlags[localSlot] === 0) return false;
    const prev = specs[localSlot] || {};
    const next = { ...prev, ...patch };
    if ((Array.isArray(patch.position) || ArrayBuffer.isView(patch.position)) && patch.position.length >= 3) {
      const px = Number(patch.position[0]) || 0, py = Number(patch.position[1]) || 0, pz = Number(patch.position[2]) || 0;
      next.x = px; next.y = py; next.z = pz; next.position = [px, py, pz];
    } else if (patch.x !== undefined || patch.y !== undefined || patch.z !== undefined) {
      const px = Number(patch.x ?? prev.x ?? prev.position?.[0]) || 0;
      const py = Number(patch.y ?? prev.y ?? prev.position?.[1]) || 0;
      const pz = Number(patch.z ?? prev.z ?? prev.position?.[2]) || 0;
      next.x = px; next.y = py; next.z = pz; next.position = [px, py, pz];
    }
    if ((Array.isArray(patch.quaternion) || ArrayBuffer.isView(patch.quaternion)) && patch.quaternion.length >= 4) {
      delete next.rotation; delete next.rotY; delete next.rotationY;
    } else if ((Array.isArray(patch.rotation) || ArrayBuffer.isView(patch.rotation)) && patch.rotation.length >= 3) {
      delete next.quaternion; delete next.rotY; delete next.rotationY;
    } else if (patch.rotY !== undefined || patch.rotationY !== undefined) {
      delete next.quaternion; delete next.rotation;
    }
    const meshId = ((Math.trunc(Number(next.assetIndex ?? next.meshId) || 0) % safeMeshes) + safeMeshes) % safeMeshes;
    next.assetIndex = meshId; specs[localSlot] = next;
    packVmInstanceTrsInto(next, meshId, meshId % defaultMaterialCount, f32, u32, globalSlot);
    markDirty(globalSlot);
    return true;
  }

  /** 极速单字段更新骨骼动画行（供每帧千人同屏动画驱动，零对象分配）。 */
  function updateInstanceAnimRow(globalSlot, animRow) {
    const localSlot = Math.trunc(globalSlot) - baseSlot;
    if (localSlot < 0 || localSlot >= safeCap || activeFlags[localSlot] === 0) return false;
    const o = globalSlot * VM_INSTANCE_STRIDE_F32;
    const r = Number.isFinite(animRow) ? animRow : -1.0;
    if (f32[o + 11] === r) return true;
    f32[o + 11] = r;
    if (r >= 0) u32[o + 14] |= 1; else u32[o + 14] &= ~1;
    markDirty(globalSlot);
    return true;
  }

  /** 对全部活跃动态实例应用原点漂移，保证万米大世界零抖动。 */
  function applyOriginShift(dx, dy, dz) {
    if (activeCount <= 0) return;
    for (let i = 0; i < safeCap; i += 1) {
      if (!activeFlags[i]) continue;
      const g = baseSlot + i, o = g * VM_INSTANCE_STRIDE_F32;
      f32[o] += dx; f32[o + 1] += dy; f32[o + 2] += dz;
      if (specs[i]) {
        specs[i].x = f32[o]; specs[i].y = f32[o + 1]; specs[i].z = f32[o + 2];
        if (specs[i].position) specs[i].position = [f32[o], f32[o + 1], f32[o + 2]];
      }
      markDirty(g);
    }
  }

  /** 仅将 [dirtyMin..dirtyMax] 脏区段一次性增量写入 GPU instanceGpu，无改动时严格 0 拷贝。 */
  function flushToGpu(device, instanceGpu) {
    if (dirtyMax < dirtyMin || !device || !instanceGpu) { lastUploadedBytes = 0; return 0; }
    const byteOffset = dirtyMin * VM_INSTANCE_STRIDE_BYTES;
    const byteLength = (dirtyMax - dirtyMin + 1) * VM_INSTANCE_STRIDE_BYTES;
    device.queue.writeBuffer(instanceGpu, byteOffset, new Uint8Array(instData, byteOffset, byteLength));
    dirtyMin = Infinity; dirtyMax = -1; flushCount += 1; lastUploadedBytes = byteLength;
    return byteLength;
  }

  function getActiveSlots() {
    const out = [];
    for (let i = 0; i < safeCap; i += 1) if (activeFlags[i]) out.push(baseSlot + i);
    return out;
  }

  function clearAll() {
    let removed = 0;
    for (let i = 0; i < safeCap; i += 1) if (activeFlags[i] && despawnInstance(baseSlot + i)) removed += 1;
    return removed;
  }

  function getAnyInstanceTransform(instanceId, explicitInstCount = baseSlot + safeCap) {
    const idx = Math.trunc(Number(instanceId));
    if (!Number.isFinite(idx) || idx < 0 || idx >= explicitInstCount) return null;
    const o = idx * VM_INSTANCE_STRIDE_F32;
    if (f32[o + 3] <= 0.0001) return null;
    return {
      instanceId: idx,
      position: [f32[o], f32[o + 1], f32[o + 2]],
      rotation: quatToEulerXyz(f32[o + 4], f32[o + 5], f32[o + 6], f32[o + 7]),
      quat: [f32[o + 4], f32[o + 5], f32[o + 6], f32[o + 7]],
      scale: [f32[o + 8], f32[o + 9], f32[o + 10]],
      animRow: f32[o + 11], meshId: u32[o + 12], materialId: u32[o + 13], flags: u32[o + 14], userId: u32[o + 15],
      isDynamic: idx >= baseSlot && idx < baseSlot + safeCap,
      isStatic: (u32[o + 14] & VM_INSTANCE_FLAG_DYNAMIC) === 0,
    };
  }

  /** 切换任意实例的静态/动态阴影标志位（同步写 flags bit 3 并即时刷新 64B GPU 槽位）。 */
  function setInstanceStaticFlag(instanceId, isStatic, device = null, instanceGpu = null, explicitInstCount = baseSlot + safeCap) {
    const idx = Math.trunc(Number(instanceId));
    if (!Number.isFinite(idx) || idx < 0 || idx >= explicitInstCount) return false;
    const o = idx * VM_INSTANCE_STRIDE_F32;
    if (f32[o + 3] <= 0.0001) return false;
    const wantStatic = Boolean(isStatic);
    if (wantStatic) u32[o + 14] &= ~VM_INSTANCE_FLAG_DYNAMIC;
    else u32[o + 14] |= VM_INSTANCE_FLAG_DYNAMIC;
    const localSlot = idx - baseSlot;
    if (localSlot >= 0 && localSlot < safeCap && specs[localSlot]) {
      specs[localSlot].isStatic = wantStatic; specs[localSlot].isDynamic = !wantStatic;
    }
    if (device && instanceGpu) {
      const byteOff = idx * VM_INSTANCE_STRIDE_BYTES;
      device.queue.writeBuffer(instanceGpu, byteOff, new Uint8Array(instData, byteOff, VM_INSTANCE_STRIDE_BYTES));
    } else if (localSlot >= 0 && localSlot < safeCap) {
      markDirty(idx);
    }
    return true;
  }

  function updateAnyInstanceTransform(device, instanceGpu, instanceId, patch = {}, explicitInstCount = baseSlot + safeCap) {
    const idx = Math.trunc(Number(instanceId));
    if (!Number.isFinite(idx) || idx < 0 || idx >= explicitInstCount) return false;
    if (idx >= baseSlot && idx < baseSlot + safeCap) {
      const updated = updateInstanceTransform(idx, patch);
      if (updated && device && instanceGpu) flushToGpu(device, instanceGpu);
      return updated;
    }
    const cur = getAnyInstanceTransform(idx, explicitInstCount);
    if (!cur) return false;
    packVmInstanceTrsInto({
      position: patch.position ?? cur.position, rotation: patch.rotation ?? cur.rotation, scale: patch.scale ?? cur.scale,
      materialId: patch.materialId ?? cur.materialId, animRow: patch.animRow ?? cur.animRow,
      flags: cur.flags, isStatic: patch.isStatic, isDynamic: patch.isDynamic,
      windSway: (cur.flags & 4) !== 0, alphaTest: (cur.flags & 2) !== 0, userId: cur.userId,
    }, cur.meshId, cur.materialId, f32, u32, idx);
    if (device && instanceGpu) {
      const byteOff = idx * VM_INSTANCE_STRIDE_BYTES;
      device.queue.writeBuffer(instanceGpu, byteOff, new Uint8Array(instData, byteOff, VM_INSTANCE_STRIDE_BYTES));
    }
    return true;
  }

  return {
    baseSlot, capacity: safeCap, spawnInstance, despawnInstance, updateInstanceTransform, updateInstanceAnimRow,
    setInstanceStaticFlag, getAnyInstanceTransform, updateAnyInstanceTransform, applyOriginShift, flushToGpu,
    getActiveSlots, clearAll,
    getStats: () => ({ baseSlot, capacity: safeCap, activeCount, freeCount: freeTop, flushCount, lastUploadedBytes, hasPendingDirty: dirtyMax >= dirtyMin }),
  };
}
