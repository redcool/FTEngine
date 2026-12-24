// FtStaticBatchChunkMerger.js — L0 零耦合按空间块多帧静默静态合批内核（FT-StaticBatch，<=210L）。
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

function transformNormal3(m, nx, ny, nz, out, o) {
  const rx = m[0] * nx + m[4] * ny + m[8]  * nz;
  const ry = m[1] * nx + m[5] * ny + m[9]  * nz;
  const rz = m[2] * nx + m[6] * ny + m[10] * nz;
  const inv = 1 / (Math.hypot(rx, ry, rz) || 1);
  out[o] = rx * inv; out[o + 1] = ry * inv; out[o + 2] = rz * inv;
}

/** 创建按空间块多帧静默静态合批核（FT-StaticBatch）。 */
export function createFtStaticBatchChunkMerger({ chunkSize = 64, cullDistance = 420 } = {}) {
  const safeChunk = Math.max(8, Number(chunkSize) || 64);
  const safeCullD = Math.max(16, Number(cullDistance) || 420);

  const pendingBuckets = new Map(); // key -> { key, cx, cz, materialKey, items[] }
  const mergedChunks = new Map();   // key -> { key, cx, cz, materialKey, positions, normals, uvs, indices, sphere:[x,y,z,r], sourceItemCount, visible }
  const pendingQueue = [];
  const frustumPlanes = new Float32Array(24);
  let totalSourceItems = 0;

  /**
   * 登记一个待静态合批的物体（同块同材质自动入桶，支持任意不同几何体合并）。
   */
  function addStaticMesh({
    positions,
    normals = null,
    uvs = null,
    indices = null,
    matrix16 = null,
    x = 0, y = 0, z = 0, scale = 1, rotY = 0,
    materialKey = 'default',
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
    const key = `${cx},${cz}|${String(materialKey)}`;
    let bucket = pendingBuckets.get(key);
    if (!bucket) {
      bucket = { key, cx, cz, materialKey: String(materialKey), items: [] };
      pendingBuckets.set(key, bucket);
      pendingQueue.push(key);
    }
    bucket.items.push({ positions, normals, uvs, indices, matrix16: m });
    totalSourceItems += 1;
    return key;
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
    const indices = totalVerts > 65535 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);

    let mnX = Infinity, mnY = Infinity, mnZ = Infinity;
    let mxX = -Infinity, mxY = -Infinity, mxZ = -Infinity;
    let vBase = 0, iBase = 0;

    for (let k = 0; k < bucket.items.length; k += 1) {
      const it = bucket.items[k];
      const vc = Math.floor(it.positions.length / 3);
      const m = it.matrix16;
      for (let v = 0; v < vc; v += 1) {
        const dst3 = (vBase + v) * 3;
        transformVertex3(m, it.positions[v * 3], it.positions[v * 3 + 1], it.positions[v * 3 + 2], positions, dst3);
        const px = positions[dst3], py = positions[dst3 + 1], pz = positions[dst3 + 2];
        if (px < mnX) mnX = px; if (px > mxX) mxX = px;
        if (py < mnY) mnY = py; if (py > mxY) mxY = py;
        if (pz < mnZ) mnZ = pz; if (pz > mxZ) mxZ = pz;
        if (it.normals && it.normals.length >= vc * 3) {
          transformNormal3(m, it.normals[v * 3], it.normals[v * 3 + 1], it.normals[v * 3 + 2], normals, dst3);
        } else {
          normals[dst3] = 0; normals[dst3 + 1] = 1; normals[dst3 + 2] = 0;
        }
        const dst2 = (vBase + v) * 2;
        if (it.uvs && it.uvs.length >= vc * 2) {
          uvs[dst2] = it.uvs[v * 2]; uvs[dst2 + 1] = it.uvs[v * 2 + 1];
        }
      }
      if (it.indices) {
        for (let t = 0; t < it.indices.length; t += 1) indices[iBase + t] = it.indices[t] + vBase;
        iBase += it.indices.length;
      } else {
        for (let t = 0; t < vc; t += 1) indices[iBase + t] = vBase + t;
        iBase += vc;
      }
      vBase += vc;
    }

    const sx = (mnX + mxX) * 0.5, sy = (mnY + mxY) * 0.5, sz = (mnZ + mxZ) * 0.5;
    const sr = Math.max(0.5, Math.hypot(mxX - sx, mxY - sy, mxZ - sz));
    return {
      key: bucket.key,
      cx: bucket.cx,
      cz: bucket.cz,
      materialKey: bucket.materialKey,
      positions,
      normals,
      uvs,
      indices,
      vertexCount: totalVerts,
      triCount: Math.floor(totalIdx / 3),
      sphere: [sx, sy, sz, sr],
      sourceItemCount: bucket.items.length,
      visible: true,
    };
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
    }
    for (const b of pendingBuckets.values()) {
      for (const it of b.items) { it.matrix16[12] += sx; it.matrix16[13] += sy; it.matrix16[14] += sz; }
    }
  }

  function clear() {
    pendingBuckets.clear();
    mergedChunks.clear();
    pendingQueue.length = 0;
    totalSourceItems = 0;
  }

  return {
    chunkSize: safeChunk,
    addStaticMesh,
    stepMergeBudget,
    flushAll,
    cullMergedChunks,
    applyOriginShift,
    clear,
    getMergedChunks: () => Array.from(mergedChunks.values()),
    getStats: () => ({
      chunkSize: safeChunk,
      totalSourceItems,
      pendingChunks: pendingQueue.length,
      mergedChunkCount: mergedChunks.size,
    }),
  };
}
