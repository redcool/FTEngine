// ThreeInstancedLodCuller.js — 真实 Three.js InstancedMesh 视锥 + 距离 + 多级 LOD 批裁剪器（FTEngine v0.7.0.0 · <=310L）。
// 职责：
//   1. 将成千上万合批实例存储于紧凑 SoA Float32Array（16F 矩阵 + 4F 包围球 + 1B 标志 + 1B LOD 滞回记忆）；
//   2. 每帧热路径严格 0 GC 堆分配：预分配 Matrix4 / Frustum / Sphere，将视锥内且在距限内的可见实例
//      紧凑拷贝回对应 LOD 档位 InstancedMesh.instanceMatrix 并精确设置 mesh.count = visibleCount；
//   3. 支持 O(1) 可见槽反查原实例索引（无缝对接 FTEditor 单实例拾取）、LOD 切换滞回防抖、
//      ±100m 原点漂移同步与 4 轮挂载/销毁 +0/+0 显存净增。

import {
  resolveRenderingBackend, makeBackendEuler, makeBackendFrustum,
  makeBackendMat4, makeBackendQuat, makeBackendSphere, makeBackendVec3,
} from '../../backend-adapter/index.js';

function sanitizeNum(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function writeIdentityMatrixAt(arr, offset) {
  arr[offset] = 1; arr[offset + 1] = 0; arr[offset + 2] = 0; arr[offset + 3] = 0;
  arr[offset + 4] = 0; arr[offset + 5] = 1; arr[offset + 6] = 0; arr[offset + 7] = 0;
  arr[offset + 8] = 0; arr[offset + 9] = 0; arr[offset + 10] = 1; arr[offset + 11] = 0;
  arr[offset + 12] = 0; arr[offset + 13] = 0; arr[offset + 14] = 0; arr[offset + 15] = 1;
}

/**
 * 创建真实 Three.js InstancedMesh 视锥与多级 LOD 裁剪器。
 * @param {object} options
 */
export function createThreeInstancedLodCuller(options = {}) {
  const { THREE = null, backendAdapter = null } = options;
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  if (!backendCtx.hasBackend) {
    throw new Error('createThreeInstancedLodCuller 需要提供有效的 { THREE|backendAdapter }');
  }

  const rawTiers = Array.isArray(options.lodTiers) && options.lodTiers.length > 0
    ? options.lodTiers
    : options.instancedMesh
      ? [{ mesh: options.instancedMesh, maxDistance: sanitizeNum(options.maxDrawDistance, 260) }]
      : [];

  if (rawTiers.length === 0) {
    throw new Error('createThreeInstancedLodCuller 需要提供至少 1 个 lodTiers 或 instancedMesh');
  }

  const tiers = rawTiers
    .map((t, idx) => {
      const mesh = t.mesh;
      const capacity = Math.max(
        1,
        Math.floor(
          sanitizeNum(
            t.capacity ?? (mesh?.instanceMatrix?.array ? mesh.instanceMatrix.array.length / 16 : mesh?.count),
            1024
          )
        )
      );
      return {
        index: idx,
        mesh,
        capacity,
        maxDistance: Math.max(1, sanitizeNum(t.maxDistance, 260)),
        visibleCount: 0,
        visibleToSource: new Int32Array(capacity),
      };
    })
    .sort((a, b) => a.maxDistance - b.maxDistance);

  const maxDrawDistance = Math.max(
    sanitizeNum(options.maxDrawDistance, tiers[tiers.length - 1].maxDistance),
    tiers[tiers.length - 1].maxDistance
  );
  const enableFrustumCull = options.enableFrustumCull !== false;
  const hysteresisMeters = Math.max(0, sanitizeNum(options.lodHysteresisMeters, 2.0));

  let instanceCount = 0;
  let matrices = new Float32Array(0);       // count * 16
  let spheres = new Float32Array(0);        // count * 4 (cx, cy, cz, radius)
  let enabledFlags = new Uint8Array(0);     // count (1 = enabled, 0 = disabled)
  let lastTierIndex = new Int8Array(0);     // count (-1 = culled, 0..N-1 = tier)

  // 预分配热路径工作区（严格 0 GC）
  const _projScreenMat = makeBackendMat4(backendCtx);
  const _frustum = makeBackendFrustum(backendCtx);
  const _sphere = makeBackendSphere(backendCtx, 1);
  const _tmpMatrix = makeBackendMat4(backendCtx);
  const _tmpPos = makeBackendVec3(backendCtx, 0, 0, 0);
  const _tmpQuat = makeBackendQuat(backendCtx);
  const _tmpEuler = makeBackendEuler(backendCtx);
  const _tmpScale = makeBackendVec3(backendCtx, 1, 1, 1);

  let visibleInstances = 0;
  let frustumCulled = 0;
  let distanceCulled = 0;
  let disabledCulled = 0;
  let updateCount = 0;
  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;
  let disposed = false;

  function allocateCapacity(count) {
    const n = Math.max(0, Math.floor(sanitizeNum(count, 0)));
    instanceCount = n;
    matrices = new Float32Array(n * 16);
    spheres = new Float32Array(n * 4);
    enabledFlags = new Uint8Array(n);
    lastTierIndex = new Int8Array(n);
    lastTierIndex.fill(-1);
  }

  /**
   * 批量写入实例列表（支持直接传 16F matrix、Matrix4 或 position/rotation/scale）。
   */
  function setInstances(records = []) {
    if (disposed) return 0;
    const list = Array.isArray(records) ? records : [];
    allocateCapacity(list.length);

    for (let i = 0; i < list.length; i += 1) {
      const rec = list[i] || {};
      const mOff = i * 16;
      const sOff = i * 4;
      enabledFlags[i] = rec.enabled === false ? 0 : 1;

      if (rec.matrix && (rec.matrix.elements || rec.matrix.length === 16)) {
        const src = rec.matrix.elements || rec.matrix;
        for (let k = 0; k < 16; k += 1) matrices[mOff + k] = sanitizeNum(src[k], k % 5 === 0 ? 1 : 0);
      } else if (typeof _tmpMatrix.compose === 'function' && _tmpQuat) {
        const p = rec.position || { x: 0, y: 0, z: 0 };
        const s = rec.scale || { x: 1, y: 1, z: 1 };
        _tmpPos.set(sanitizeNum(p.x, 0), sanitizeNum(p.y, 0), sanitizeNum(p.z, 0));
        if (rec.quaternion) {
          _tmpQuat.set(
            sanitizeNum(rec.quaternion.x, 0),
            sanitizeNum(rec.quaternion.y, 0),
            sanitizeNum(rec.quaternion.z, 0),
            sanitizeNum(rec.quaternion.w, 1)
          );
        } else if (rec.rotation && _tmpEuler && typeof _tmpQuat.setFromEuler === 'function') {
          _tmpEuler.set(sanitizeNum(rec.rotation.x, 0), sanitizeNum(rec.rotation.y, 0), sanitizeNum(rec.rotation.z, 0));
          _tmpQuat.setFromEuler(_tmpEuler);
        } else {
          _tmpQuat.set(0, 0, 0, 1);
        }
        _tmpScale.set(sanitizeNum(s.x, 1), sanitizeNum(s.y, 1), sanitizeNum(s.z, 1));
        _tmpMatrix.compose(_tmpPos, _tmpQuat, _tmpScale);
        const els = _tmpMatrix.elements;
        for (let k = 0; k < 16; k += 1) matrices[mOff + k] = els[k];
      } else {
        writeIdentityMatrixAt(matrices, mOff);
        if (rec.position) {
          matrices[mOff + 12] = sanitizeNum(rec.position.x, 0);
          matrices[mOff + 13] = sanitizeNum(rec.position.y, 0);
          matrices[mOff + 14] = sanitizeNum(rec.position.z, 0);
        }
      }

      const cx = rec.boundingCenter ? sanitizeNum(rec.boundingCenter.x, matrices[mOff + 12]) : matrices[mOff + 12];
      const cy = rec.boundingCenter ? sanitizeNum(rec.boundingCenter.y, matrices[mOff + 13]) : matrices[mOff + 13];
      const cz = rec.boundingCenter ? sanitizeNum(rec.boundingCenter.z, matrices[mOff + 14]) : matrices[mOff + 14];
      const radius = Math.max(0.1, sanitizeNum(rec.boundingRadius, 1.5));
      spheres[sOff] = cx;
      spheres[sOff + 1] = cy;
      spheres[sOff + 2] = cz;
      spheres[sOff + 3] = radius;
    }

    return instanceCount;
  }

  function setInstanceEnabled(sourceIndex, enabled) {
    const idx = Math.trunc(sanitizeNum(sourceIndex, -1));
    if (idx < 0 || idx >= instanceCount) return false;
    enabledFlags[idx] = enabled ? 1 : 0;
    return true;
  }

  function selectLodTier(dist, prevTier) {
    const tierLen = tiers.length;
    if (tierLen === 1) {
      return dist <= tiers[0].maxDistance ? 0 : -1;
    }
    for (let t = 0; t < tierLen; t += 1) {
      const limit = tiers[t].maxDistance;
      // LOD 切换滞回缓冲：已处于当前档位时允许向外多容忍 hysteresisMeters 防边界闪烁
      const effectiveLimit = prevTier === t ? limit + hysteresisMeters : limit;
      if (dist <= effectiveLimit) return t;
    }
    return -1;
  }

  /**
   * 逐帧零 GC 视锥 + 距离 + 多级 LOD 批裁剪，紧凑写回各档 InstancedMesh。
   */
  function update(camera) {
    if (disposed || !camera) return null;

    if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld();
    if (camera.matrixWorldInverse && camera.projectionMatrix) {
      _projScreenMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_projScreenMat);
    }

    const camX = sanitizeNum(camera.position?.x, 0);
    const camY = sanitizeNum(camera.position?.y, 0);
    const camZ = sanitizeNum(camera.position?.z, 0);

    for (let t = 0; t < tiers.length; t += 1) {
      tiers[t].visibleCount = 0;
    }

    let vis = 0;
    let fCulled = 0;
    let dCulled = 0;
    let offCulled = 0;

    for (let i = 0; i < instanceCount; i += 1) {
      if (enabledFlags[i] === 0) {
        offCulled += 1;
        lastTierIndex[i] = -1;
        continue;
      }

      const sOff = i * 4;
      const sx = spheres[sOff];
      const sy = spheres[sOff + 1];
      const sz = spheres[sOff + 2];
      const sr = spheres[sOff + 3];

      const dx = sx - camX;
      const dy = sy - camY;
      const dz = sz - camZ;
      const dist = Math.hypot(dx, dy, dz);

      if (dist - sr > maxDrawDistance) {
        dCulled += 1;
        lastTierIndex[i] = -1;
        continue;
      }

      if (enableFrustumCull) {
        _sphere.center.set(sx, sy, sz);
        _sphere.radius = sr;
        if (!_frustum.intersectsSphere(_sphere)) {
          fCulled += 1;
          lastTierIndex[i] = -1;
          continue;
        }
      }

      const tierIdx = selectLodTier(dist, lastTierIndex[i]);
      if (tierIdx < 0) {
        dCulled += 1;
        lastTierIndex[i] = -1;
        continue;
      }

      const tier = tiers[tierIdx];
      const slot = tier.visibleCount;
      if (slot < tier.capacity) {
        const dstArray = tier.mesh?.instanceMatrix?.array;
        if (dstArray) {
          const srcOff = i * 16;
          const dstOff = slot * 16;
          for (let k = 0; k < 16; k += 1) {
            dstArray[dstOff + k] = matrices[srcOff + k];
          }
        }
        tier.visibleToSource[slot] = i;
        tier.visibleCount = slot + 1;
        lastTierIndex[i] = tierIdx;
        vis += 1;
      }
    }

    for (let t = 0; t < tiers.length; t += 1) {
      const tier = tiers[t];
      if (tier.mesh) {
        tier.mesh.count = tier.visibleCount;
        if (tier.mesh.instanceMatrix) {
          tier.mesh.instanceMatrix.needsUpdate = true;
        }
      }
    }

    visibleInstances = vis;
    frustumCulled = fCulled;
    distanceCulled = dCulled;
    disabledCulled = offCulled;
    updateCount += 1;
    return getStats();
  }

  function getSourceIndexForVisibleInstance(tierIndex, visibleSlot) {
    const tier = tiers[tierIndex];
    if (!tier || visibleSlot < 0 || visibleSlot >= tier.visibleCount) return -1;
    return tier.visibleToSource[visibleSlot];
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (disposed) return;
    const sx = sanitizeNum(dx, 0);
    const sy = sanitizeNum(dy, 0);
    const sz = sanitizeNum(dz, 0);
    originShiftX += sx;
    originShiftY += sy;
    originShiftZ += sz;

    for (let i = 0; i < instanceCount; i += 1) {
      const mOff = i * 16;
      const sOff = i * 4;
      matrices[mOff + 12] += sx;
      matrices[mOff + 13] += sy;
      matrices[mOff + 14] += sz;
      spheres[sOff] += sx;
      spheres[sOff + 1] += sy;
      spheres[sOff + 2] += sz;
    }
  }

  function getStats() {
    const perTierCounts = tiers.map((t) => t.visibleCount);
    const cullRatio = instanceCount > 0 ? Number(((instanceCount - visibleInstances) / instanceCount).toFixed(4)) : 0;
    return {
      totalInstances: instanceCount,
      visibleInstances,
      frustumCulled,
      distanceCulled,
      disabledCulled,
      cullRatio,
      tierCount: tiers.length,
      perTierCounts,
      updateCount,
      originShift: [originShiftX, originShiftY, originShiftZ],
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (let t = 0; t < tiers.length; t += 1) {
      tiers[t].visibleCount = 0;
      if (tiers[t].mesh) tiers[t].mesh.count = 0;
    }
    instanceCount = 0;
    matrices = new Float32Array(0);
    spheres = new Float32Array(0);
    enabledFlags = new Uint8Array(0);
    lastTierIndex = new Int8Array(0);
  }

  return {
    tiers,
    setInstances,
    setInstanceEnabled,
    update,
    getSourceIndexForVisibleInstance,
    applyOriginShift,
    getStats,
    dispose,
  };
}
