// FtStaticBatchChunkMerger.js — L0 零耦合按空间块多帧静默静态合批内核（FT-StaticBatch，<=420L）。
// 职责：
//   - 将异构静止网格按 chunkSize(默认 64m) × materialKey 自动归桶；
//   - 支持多帧分片合并 stepMergeBudget({ maxChunksPerFrame, maxBudgetMs })，彻底杜绝进区瞬卡；
//   - 合并后按块级包围球执行 6 平面视锥+距离剔除，支持 ±100m 大世界原点漂移与零泄漏释放；
//   - 零 Three.js/DOM 静态依赖，WebGPU/WebGL2/Worker 全端通用！

import { extractFrustumPlanesInto } from './FtInstanceBatchKernel.js';

function transformVertex3(m, x, y, z, out, o) {
  out[o]     = m[0] * x + m[4] * y + m[8]  * z + m[12];
  out[o + 1] = m[1] * x + m[5] * y + m[9]  * z + m[13];
  out[o + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
}

function computeNormalMatrix3(m, out9) {
  // 上左 3×3 列向量 c0=(m0,m1,m2), c1=(m4,m5,m6), c2=(m8,m9,m10) 的伴随矩阵 cof(A) = det * (A^-1)^T
  const a00 = m[0], a10 = m[1], a20 = m[2];
  const a01 = m[4], a11 = m[5], a21 = m[6];
  const a02 = m[8], a12 = m[9], a22 = m[10];
  const c00 = a11 * a22 - a21 * a12;
  const c10 = a21 * a02 - a01 * a22;
  const c20 = a01 * a12 - a11 * a02;
  const c01 = a12 * a20 - a22 * a10;
  const c11 = a22 * a00 - a02 * a20;
  const c21 = a02 * a10 - a12 * a00;
  const c02 = a10 * a21 - a20 * a11;
  const c12 = a20 * a01 - a00 * a21;
  const c22 = a00 * a11 - a10 * a01;
  const det = a00 * c00 + a10 * c10 + a20 * c20;
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-12) {
    out9[0] = a00; out9[1] = a10; out9[2] = a20;
    out9[3] = a01; out9[4] = a11; out9[5] = a21;
    out9[6] = a02; out9[7] = a12; out9[8] = a22;
    return false;
  }
  const invDet = 1 / det;
  out9[0] = c00 * invDet; out9[1] = c10 * invDet; out9[2] = c20 * invDet;
  out9[3] = c01 * invDet; out9[4] = c11 * invDet; out9[5] = c21 * invDet;
  out9[6] = c02 * invDet; out9[7] = c12 * invDet; out9[8] = c22 * invDet;
  return true;
}

function transformNormalByMat3(nMat9, nx, ny, nz, out, o) {
  const rx = nMat9[0] * nx + nMat9[3] * ny + nMat9[6] * nz;
  const ry = nMat9[1] * nx + nMat9[4] * ny + nMat9[7] * nz;
  const rz = nMat9[2] * nx + nMat9[5] * ny + nMat9[8] * nz;
  const len = Math.hypot(rx, ry, rz);
  if (!Number.isFinite(len) || len <= 1e-8) {
    out[o] = 0; out[o + 1] = 1; out[o + 2] = 0;
    return;
  }
  const inv = 1 / len;
  out[o] = rx * inv; out[o + 1] = ry * inv; out[o + 2] = rz * inv;
}

/** 创建按空间块多帧静默静态合批核（FT-StaticBatch：支持跨材质 1-DC、O(1) 单物显隐、惰性索引紧缩与单体射线拾取）。 */
export function createFtStaticBatchChunkMerger({
  chunkSize = 64,
  cullDistance = 420,
  crossMaterialMerge = false,
  autoCompact = undefined,
  compactThreshold = undefined,
} = {}) {
  const safeChunk = Math.max(8, Number(chunkSize) || 64);
  const safeCullD = Math.max(16, Number(cullDistance) || 420);
  const enableAutoCompact = autoCompact === true || (autoCompact !== false && compactThreshold !== undefined);
  const safeCompactRatio = Math.max(0.1, Math.min(0.95, Number(compactThreshold) || 0.35));

  const pendingBuckets = new Map(); // key -> { key, cx, cz, materialKey, items[] }
  const mergedChunks = new Map();   // key -> { key, cx, cz, materialKey, positions, normals, uvs, materialIds, indices, sourceIndices, activeIndexCount, itemRanges, indicesDirty, sphere:[x,y,z,r], sourceItemCount, visibleItemCount, visible }
  const itemRegistry = new Map();   // itemId -> { chunkKey, visible, indexOffset, indexCount, sphere:[x,y,z,r] }
  const pendingQueue = [];
  const frustumPlanes = new Float32Array(24);
  let totalSourceItems = 0;
  let compactionCount = 0;
  let nextItemId = 1;

  /**
   * 登记一个待静态合批的物体（同块同材质自动入桶；启用 crossMaterialMerge 时同块多材质共用顶点 materialId 压至严格 1 DC！）。
   */
  function addStaticMesh({
    positions,
    normals = null,
    uvs = null,
    indices = null,
    matrix16 = null,
    x = 0, y = 0, z = 0, scale = 1, rotY = 0,
    materialKey = 'default',
    materialId = 0,
    itemId = null,
  }) {
    if (!positions || positions.length < 9) return null;
    let m = matrix16;
    if (!m) {
      const c = Math.cos(rotY) * scale, s = Math.sin(rotY) * scale;
      m = new Float32Array([c, 0, -s, 0, 0, scale, 0, 0, s, 0, c, 0, x, y, z, 1]);
    }
    const wx = m[12], wz = m[14];
    const cx = Math.floor(wx / safeChunk);
    const cz = Math.floor(wz / safeChunk);
    const bucketMat = crossMaterialMerge ? '__cross_mat__' : String(materialKey);
    const key = `${cx},${cz}|${bucketMat}`;
    const id = itemId !== null && itemId !== undefined ? itemId : nextItemId++;
    let bucket = pendingBuckets.get(key);
    if (!bucket) {
      bucket = { key, cx, cz, materialKey: bucketMat, items: [] };
      pendingBuckets.set(key, bucket);
      pendingQueue.push(key);
    }
    const matIdx = Math.max(0, Math.min(255, Math.trunc(Number(materialId) || 0)));
    bucket.items.push({ id, positions, normals, uvs, indices, matrix16: m, materialId: matIdx, visible: true });
    itemRegistry.set(id, { chunkKey: key, visible: true, indexOffset: 0, indexCount: 0, merged: false, sphere: [m[12], m[13], m[14], 1], materialId: matIdx });
    totalSourceItems += 1;
    return id;
  }

  function mergeOneBucket(bucket) {
    let totalVerts = 0, totalIdx = 0;
    for (let i = 0; i < bucket.items.length; i += 1) {
      const it = bucket.items[i];
      const vc = Math.floor(it.positions.length / 3);
      totalVerts += vc;
      totalIdx += it.indices ? it.indices.length : vc;
    }
    const positions = new Float32Array(totalVerts * 3);
    const normals = new Float32Array(totalVerts * 3);
    const uvs = new Float32Array(totalVerts * 2);
    const materialIds = new Uint8Array(totalVerts);
    const sourceIndices = totalVerts > 65535 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);
    const indices = totalVerts > 65535 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);
    const itemRanges = new Map();

    let mnX = Infinity, mnY = Infinity, mnZ = Infinity;
    let mxX = -Infinity, mxY = -Infinity, mxZ = -Infinity;
    let vBase = 0, iBase = 0;
    let visibleItemCount = 0;

    const nMatScratch = new Float32Array(9);
    for (let k = 0; k < bucket.items.length; k += 1) {
      const it = bucket.items[k];
      const vc = Math.floor(it.positions.length / 3);
      const m = it.matrix16;
      computeNormalMatrix3(m, nMatScratch);
      const reg = itemRegistry.get(it.id);
      const isVis = reg ? reg.visible : it.visible !== false;
      if (isVis) visibleItemCount += 1;
      let imnX = Infinity, imnY = Infinity, imnZ = Infinity;
      let imxX = -Infinity, imxY = -Infinity, imxZ = -Infinity;
      for (let v = 0; v < vc; v += 1) {
        const dst3 = (vBase + v) * 3;
        transformVertex3(m, it.positions[v * 3], it.positions[v * 3 + 1], it.positions[v * 3 + 2], positions, dst3);
        const px = positions[dst3], py = positions[dst3 + 1], pz = positions[dst3 + 2];
        if (px < mnX) mnX = px; if (px > mxX) mxX = px;
        if (py < mnY) mnY = py; if (py > mxY) mxY = py;
        if (pz < mnZ) mnZ = pz; if (pz > mxZ) mxZ = pz;
        if (px < imnX) imnX = px; if (px > imxX) imxX = px;
        if (py < imnY) imnY = py; if (py > imxY) imxY = py;
        if (pz < imnZ) imnZ = pz; if (pz > imxZ) imxZ = pz;
        if (it.normals && it.normals.length >= vc * 3) {
          transformNormalByMat3(nMatScratch, it.normals[v * 3], it.normals[v * 3 + 1], it.normals[v * 3 + 2], normals, dst3);
        } else {
          normals[dst3] = 0; normals[dst3 + 1] = 1; normals[dst3 + 2] = 0;
        }
        const dst2 = (vBase + v) * 2;
        if (it.uvs && it.uvs.length >= vc * 2) {
          uvs[dst2] = it.uvs[v * 2]; uvs[dst2 + 1] = it.uvs[v * 2 + 1];
        }
        materialIds[vBase + v] = it.materialId || 0;
      }
      const icx = (imnX + imxX) * 0.5, icy = (imnY + imxY) * 0.5, icz = (imnZ + imxZ) * 0.5;
      const icr = Math.max(0.25, Math.hypot(imxX - icx, imxY - icy, imxZ - icz));
      const itemSphere = [icx, icy, icz, icr];
      const startOff = iBase;
      const cnt = it.indices ? it.indices.length : vc;
      if (it.indices) {
        for (let t = 0; t < cnt; t += 1) {
          const idxVal = it.indices[t] + vBase;
          sourceIndices[iBase + t] = idxVal;
          indices[iBase + t] = isVis ? idxVal : 0;
        }
      } else {
        for (let t = 0; t < cnt; t += 1) {
          const idxVal = vBase + t;
          sourceIndices[iBase + t] = idxVal;
          indices[iBase + t] = isVis ? idxVal : 0;
        }
      }
      iBase += cnt;
      vBase += vc;
      itemRanges.set(it.id, { id: it.id, indexOffset: startOff, indexCount: cnt, visible: isVis, sphere: itemSphere, materialId: it.materialId || 0 });
      if (reg) { reg.indexOffset = startOff; reg.indexCount = cnt; reg.merged = true; reg.sphere = itemSphere; }
    }

    const sx = (mnX + mxX) * 0.5, sy = (mnY + mxY) * 0.5, sz = (mnZ + mxZ) * 0.5;
    const sr = Math.max(0.5, Math.hypot(mxX - sx, mxY - sy, mxZ - sz));
    return {
      key: bucket.key,
      cx: bucket.cx,
      cz: bucket.cz,
      materialKey: bucket.materialKey,
      crossMaterial: crossMaterialMerge,
      positions,
      normals,
      uvs,
      materialIds,
      indices,
      sourceIndices,
      activeIndexCount: totalIdx,
      compacted: false,
      itemRanges,
      indicesDirty: false,
      vertexCount: totalVerts,
      triCount: Math.floor(totalIdx / 3),
      sphere: [sx, sy, sz, sr],
      sourceItemCount: bucket.items.length,
      visibleItemCount,
      visible: visibleItemCount > 0,
    };
  }

  /** 惰性索引紧缩：把所有可见物体的有效索引紧缩到 0..activeIndexCount，配合 drawRange 消除大量退化三角空转！ */
  function compactChunkIndices(chunkKey) {
    const ch = mergedChunks.get(chunkKey);
    if (!ch) return 0;
    let cursor = 0;
    for (const r of ch.itemRanges.values()) {
      if (!r.visible) continue;
      const end = r.indexOffset + r.indexCount;
      for (let i = r.indexOffset; i < end; i += 1) ch.indices[cursor++] = ch.sourceIndices[i];
    }
    ch.activeIndexCount = cursor;
    ch.compacted = true;
    ch.indicesDirty = true;
    compactionCount += 1;
    return cursor;
  }

  /**
   * 独创单物体 O(1) 索引段遮罩开关 + 达阈值自动惰性紧缩（不拆 SubMesh、不增 DC、不重建 VB！）。
   */
  function setItemVisible(itemId, visible) {
    const reg = itemRegistry.get(itemId);
    if (!reg) return null;
    const nextVis = Boolean(visible);
    if (reg.visible === nextVis) return { changed: false, chunkKey: reg.chunkKey, visible: nextVis };
    reg.visible = nextVis;
    const ch = mergedChunks.get(reg.chunkKey);
    if (!ch) return { changed: true, chunkKey: reg.chunkKey, visible: nextVis, pending: true };
    const r = ch.itemRanges.get(itemId);
    if (!r) return null;
    r.visible = nextVis;
    if (nextVis) ch.visibleItemCount += 1;
    else ch.visibleItemCount = Math.max(0, ch.visibleItemCount - 1);

    const hiddenRatio = ch.sourceItemCount > 0 ? (1 - ch.visibleItemCount / ch.sourceItemCount) : 0;
    if ((enableAutoCompact && hiddenRatio >= safeCompactRatio) || ch.compacted) {
      compactChunkIndices(ch.key);
    } else {
      const end = r.indexOffset + r.indexCount;
      if (nextVis) {
        for (let i = r.indexOffset; i < end; i += 1) ch.indices[i] = ch.sourceIndices[i];
      } else {
        ch.indices.fill(0, r.indexOffset, end);
      }
      ch.activeIndexCount = ch.sourceIndices.length;
      ch.indicesDirty = true;
    }
    ch.visible = ch.visibleItemCount > 0;
    return { changed: true, chunkKey: ch.key, chunk: ch, visible: nextVis, visibleItemCount: ch.visibleItemCount, activeIndexCount: ch.activeIndexCount, compacted: ch.compacted };
  }

  /** 射线拾取已合批静态块内的单个物体（块包围球粗筛 → 单体包围球精筛，供可破坏静态场景与编辑器点选！）。 */
  function pickStaticItemByRay(origin3, dir3, maxDist = 300) {
    const ox = Number(origin3?.[0]) || 0, oy = Number(origin3?.[1]) || 0, oz = Number(origin3?.[2]) || 0;
    const dl = Math.hypot(dir3?.[0] || 0, dir3?.[1] || 0, dir3?.[2] || 0) || 1;
    const dx = (dir3?.[0] || 0) / dl, dy = (dir3?.[1] || 0) / dl, dz = (dir3?.[2] || 0) / dl;
    let bestT = maxDist, bestHit = null;
    const raySphere = (sx, sy, sz, sr) => {
      const mx = ox - sx, my = oy - sy, mz = oz - sz;
      const b = mx * dx + my * dy + mz * dz;
      const c = mx * mx + my * my + mz * mz - sr * sr;
      if (c > 0 && b > 0) return -1;
      const disc = b * b - c;
      if (disc < 0) return -1;
      return Math.max(0, -b - Math.sqrt(disc));
    };
    for (const ch of mergedChunks.values()) {
      if (!ch.visible) continue;
      const ct = raySphere(ch.sphere[0], ch.sphere[1], ch.sphere[2], ch.sphere[3]);
      if (ct < 0 || ct > bestT) continue;
      for (const r of ch.itemRanges.values()) {
        if (!r.visible) continue;
        const it = raySphere(r.sphere[0], r.sphere[1], r.sphere[2], r.sphere[3]);
        if (it >= 0 && it < bestT) {
          bestT = it;
          bestHit = { itemId: r.id, chunkKey: ch.key, distance: it, sphere: r.sphere, materialId: r.materialId };
        }
      }
    }
    return bestHit;
  }

  /** 多帧分片静默合批：每帧严格遵守块数与毫秒预算，返回本帧新合并完成的块数组。 */
  function stepMergeBudget({ maxChunksPerFrame = 2, maxBudgetMs = 2.5 } = {}) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const limit = Math.max(1, Math.trunc(maxChunksPerFrame));
    const newlyMerged = [];
    while (pendingQueue.length > 0 && newlyMerged.length < limit) {
      const key = pendingQueue.shift();
      const bucket = pendingBuckets.get(key);
      pendingBuckets.delete(key);
      if (!bucket || bucket.items.length === 0) continue;
      const chunk = mergeOneBucket(bucket);
      mergedChunks.set(key, chunk);
      newlyMerged.push(chunk);
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      if (elapsed >= maxBudgetMs) break;
    }
    return newlyMerged;
  }

  /** 一次性同步合完全部待合并块（初始化加载期使用）。 */
  function flushAll() {
    const out = [];
    while (pendingQueue.length > 0) out.push(...stepMergeBudget({ maxChunksPerFrame: 64, maxBudgetMs: 1e6 }));
    return out;
  }

  /** 块级 6 平面视锥 + 距离剔除（零 GC，直接更新 chunk.visible）。 */
  function cullMergedChunks(vp16, camX, camY, camZ) {
    if (vp16) extractFrustumPlanesInto(vp16, frustumPlanes);
    let visibleChunks = 0, culledChunks = 0, visibleTris = 0;
    for (const ch of mergedChunks.values()) {
      const [sx, sy, sz, sr] = ch.sphere;
      const dx = sx - camX, dy = sy - camY, dz = sz - camZ;
      const maxD = safeCullD + sr;
      let vis = (dx * dx + dy * dy + dz * dz) <= maxD * maxD;
      if (vis && vp16) {
        for (let p = 0; p < 6; p += 1) {
          const o = p * 4;
          if (frustumPlanes[o] * sx + frustumPlanes[o + 1] * sy + frustumPlanes[o + 2] * sz + frustumPlanes[o + 3] < -sr) {
            vis = false; break;
          }
        }
      }
      ch.visible = vis;
      if (vis) { visibleChunks += 1; visibleTris += ch.triCount; }
      else culledChunks += 1;
    }
    return { visibleChunks, culledChunks, totalChunks: mergedChunks.size, visibleTris };
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = Number(dx) || 0, sy = Number(dy) || 0, sz = Number(dz) || 0;
    for (const ch of mergedChunks.values()) {
      ch.sphere[0] += sx; ch.sphere[1] += sy; ch.sphere[2] += sz;
      for (const r of ch.itemRanges.values()) { r.sphere[0] += sx; r.sphere[1] += sy; r.sphere[2] += sz; }
    }
    for (const b of pendingBuckets.values()) {
      for (const it of b.items) { it.matrix16[12] += sx; it.matrix16[13] += sy; it.matrix16[14] += sz; }
    }
  }

  function clear() {
    pendingBuckets.clear();
    mergedChunks.clear();
    itemRegistry.clear();
    pendingQueue.length = 0;
    totalSourceItems = 0;
    nextItemId = 1;
  }

  return {
    chunkSize: safeChunk,
    crossMaterialMerge,
    addStaticMesh,
    setItemVisible,
    compactChunkIndices,
    pickStaticItemByRay,
    isItemVisible: (id) => Boolean(itemRegistry.get(id)?.visible),
    getItemRecord: (id) => itemRegistry.get(id) || null,
    stepMergeBudget,
    flushAll,
    cullMergedChunks,
    applyOriginShift,
    clear,
    getMergedChunks: () => Array.from(mergedChunks.values()),
    getStats: () => {
      let visibleItems = 0, activeChunks = 0;
      for (const ch of mergedChunks.values()) {
        visibleItems += ch.visibleItemCount;
        if (ch.activeIndexCount > 0) activeChunks += 1;
      }
      return {
        chunkSize: safeChunk,
        totalSourceItems,
        visibleItems,
        pendingChunks: pendingQueue.length,
        mergedChunkCount: mergedChunks.size,
        activeChunks,
        compactionCount,
      };
    },
  };
}
