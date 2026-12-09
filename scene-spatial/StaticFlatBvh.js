// StaticFlatBvh.js — 区块级离线 SAH 线性化数组 BVH（32B/节点紧凑二进制布局 + 零拷贝 Worker 移交 + 100m 原点漂移 0 误差）。
// 内存布局（严格 32 字节 / 节点，兼顾 CPU 缓存局部性与 WebGPU StorageBuffer 对齐）：
//   word[0..2] (f32): minX, minY, minZ
//   word[3]    (u32): leftOrFirst（内部节点 = 左子节点索引且右子节点 = left + 1；叶节点 = 首个图元槽位）
//   word[4..6] (f32): maxX, maxY, maxZ
//   word[7]    (u32): count（0 = 内部节点；>0 = 叶节点图元数量）

export const FLAT_BVH_MAGIC = 0x56425446; // 'FTBV' (Little-Endian)
export const FLAT_BVH_VERSION = 1;
export const FLAT_BVH_NODE_BYTES = 32;
export const FLAT_BVH_NODE_WORDS = 8;

const SAH_BIN_COUNT = 12;
const DEFAULT_MAX_LEAF_SIZE = 4;

function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 从列主序 4x4 视图投影矩阵提取 6 个单位化视锥平面（格式：Float32Array(24) = [nx,ny,nz,d] × 6，法线指向视锥内部）。
 * 兼容 OpenGL/WebGL2 [-1,1] 与 WebGPU [0,1] 深度范围。
 */
export function extractFrustumPlanesFromMatrix(viewProjMat16, isZeroToOneDepth = false) {
  const m = viewProjMat16?.elements || viewProjMat16;
  const out = new Float32Array(24);
  if (!m || m.length < 16) return out;

  // Row vectors of column-major matrix
  const r00 = m[0], r01 = m[4], r02 = m[8],  r03 = m[12];
  const r10 = m[1], r11 = m[5], r12 = m[9],  r13 = m[13];
  const r20 = m[2], r21 = m[6], r22 = m[10], r23 = m[14];
  const r30 = m[3], r31 = m[7], r32 = m[11], r33 = m[15];

  const writePlane = (slot, nx, ny, nz, d) => {
    const len = Math.hypot(nx, ny, nz);
    const inv = len > 1e-8 ? 1 / len : 0;
    const base = slot * 4;
    out[base + 0] = nx * inv;
    out[base + 1] = ny * inv;
    out[base + 2] = nz * inv;
    out[base + 3] = d * inv;
  };

  // Left:   row3 + row0
  writePlane(0, r30 + r00, r31 + r01, r32 + r02, r33 + r03);
  // Right:  row3 - row0
  writePlane(1, r30 - r00, r31 - r01, r32 - r02, r33 - r03);
  // Bottom: row3 + row1
  writePlane(2, r30 + r10, r31 + r11, r32 + r12, r33 + r13);
  // Top:    row3 - row1
  writePlane(3, r30 - r10, r31 - r11, r32 - r12, r33 - r13);
  // Near:   WebGPU [0,1] -> row2; WebGL [-1,1] -> row3 + row2
  if (isZeroToOneDepth) {
    writePlane(4, r20, r21, r22, r23);
  } else {
    writePlane(4, r30 + r20, r31 + r21, r32 + r22, r33 + r23);
  }
  // Far:    row3 - row2
  writePlane(5, r30 - r20, r31 - r21, r32 - r22, r33 - r23);

  return out;
}

/**
 * 归一化视锥平面输入：支持 Float32Array(24) 或 [{ nx, ny, nz, d } | { a, b, c, d } | { normal, constant }] × 6。
 */
export function normalizeFrustumPlanes(planesInput, scratchOut = null) {
  if (planesInput instanceof Float32Array && planesInput.length >= 24) {
    return planesInput;
  }
  const out = scratchOut && scratchOut.length >= 24 ? scratchOut : new Float32Array(24);
  if (Array.isArray(planesInput) && planesInput.length >= 6) {
    if (typeof planesInput[0] === 'number' && planesInput.length >= 24) {
      for (let i = 0; i < 24; i += 1) out[i] = planesInput[i];
      return out;
    }
    for (let i = 0; i < 6; i += 1) {
      const p = planesInput[i];
      const base = i * 4;
      if (p?.normal) {
        out[base + 0] = sanitizeFinite(p.normal.x, 0);
        out[base + 1] = sanitizeFinite(p.normal.y, 0);
        out[base + 2] = sanitizeFinite(p.normal.z, 0);
        out[base + 3] = sanitizeFinite(p.constant ?? p.d, 0);
      } else {
        out[base + 0] = sanitizeFinite(p?.nx ?? p?.a ?? p?.[0], 0);
        out[base + 1] = sanitizeFinite(p?.ny ?? p?.b ?? p?.[1], 0);
        out[base + 2] = sanitizeFinite(p?.nz ?? p?.c ?? p?.[2], 0);
        out[base + 3] = sanitizeFinite(p?.d ?? p?.w ?? p?.[3], 0);
      }
    }
  }
  return out;
}

function normalizeItemBounds(item) {
  if (item.min && item.max) {
    const minX = Math.min(sanitizeFinite(item.min.x), sanitizeFinite(item.max.x));
    const maxX = Math.max(sanitizeFinite(item.min.x), sanitizeFinite(item.max.x));
    const minY = Math.min(sanitizeFinite(item.min.y), sanitizeFinite(item.max.y));
    const maxY = Math.max(sanitizeFinite(item.min.y), sanitizeFinite(item.max.y));
    const minZ = Math.min(sanitizeFinite(item.min.z), sanitizeFinite(item.max.z));
    const maxZ = Math.max(sanitizeFinite(item.min.z), sanitizeFinite(item.max.z));
    return { minX, minY, minZ, maxX, maxY, maxZ };
  }
  if (item.center && item.halfExtents) {
    const cx = sanitizeFinite(item.center.x);
    const cy = sanitizeFinite(item.center.y);
    const cz = sanitizeFinite(item.center.z);
    const hx = Math.abs(sanitizeFinite(item.halfExtents.x, 0.5));
    const hy = Math.abs(sanitizeFinite(item.halfExtents.y, 0.5));
    const hz = Math.abs(sanitizeFinite(item.halfExtents.z, 0.5));
    return {
      minX: cx - hx, minY: cy - hy, minZ: cz - hz,
      maxX: cx + hx, maxY: cy + hy, maxZ: cz + hz,
    };
  }
  const minX = Math.min(sanitizeFinite(item.minX), sanitizeFinite(item.maxX));
  const maxX = Math.max(sanitizeFinite(item.minX), sanitizeFinite(item.maxX));
  const minY = Math.min(sanitizeFinite(item.minY), sanitizeFinite(item.maxY));
  const maxY = Math.max(sanitizeFinite(item.minY), sanitizeFinite(item.maxY));
  const minZ = Math.min(sanitizeFinite(item.minZ), sanitizeFinite(item.maxZ));
  const maxZ = Math.max(sanitizeFinite(item.minZ), sanitizeFinite(item.maxZ));
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function surfaceArea(minX, minY, minZ, maxX, maxY, maxZ) {
  const dx = Math.max(0, maxX - minX);
  const dy = Math.max(0, maxY - minY);
  const dz = Math.max(0, maxZ - minZ);
  return 2 * (dx * dy + dy * dz + dz * dx);
}

/**
 * 在已有二进制缓冲上封装运行时只读 Flat BVH 视图（供构建器与零拷贝反序列化共用）。
 */
function wrapFlatBvhBuffers({
  chunkKey = 'default',
  nodeCount,
  primitiveCount,
  nodeBuffer,
  primBoundsBuffer,
  primOrderBuffer,
  primLayerMasksBuffer,
  itemIds,
  itemZoneIds,
  originOffset = [0, 0, 0],
}) {
  const nodeFloats = new Float32Array(nodeBuffer, 0, nodeCount * FLAT_BVH_NODE_WORDS);
  const nodeU32s = new Uint32Array(nodeBuffer, 0, nodeCount * FLAT_BVH_NODE_WORDS);
  const primBounds = new Float32Array(primBoundsBuffer, 0, primitiveCount * 6);
  const primOrder = new Uint32Array(primOrderBuffer, 0, primitiveCount);
  const primLayerMasks = new Uint32Array(primLayerMasksBuffer, 0, primitiveCount);

  // FP64 原点漂移偏置，保证 applyOriginShift O(1) 且累计 100m 漂移 0.000000m 误差
  let originShiftX = sanitizeFinite(originOffset[0], 0);
  let originShiftY = sanitizeFinite(originOffset[1], 0);
  let originShiftZ = sanitizeFinite(originOffset[2], 0);

  // 零 GC 预分配遍历栈（深度 64 足够覆盖数亿级图元；子树快收使用独立栈杜绝覆盖）
  const stackNodes = new Int32Array(64);
  const collectStack = new Int32Array(64);
  const stackRayDist = new Float64Array(64);
  const localPlanes = new Float32Array(24);
  const planeScratch = new Float32Array(24);

  function transformPlanesToLocal(worldPlanes) {
    const p = normalizeFrustumPlanes(worldPlanes, planeScratch);
    const ox = originShiftX;
    const oy = originShiftY;
    const oz = originShiftZ;
    // worldPoint = localPoint + originShift -> n · (local + shift) + d = n · local + (d + n · shift)
    for (let i = 0; i < 6; i += 1) {
      const b = i * 4;
      const nx = p[b + 0];
      const ny = p[b + 1];
      const nz = p[b + 2];
      localPlanes[b + 0] = nx;
      localPlanes[b + 1] = ny;
      localPlanes[b + 2] = nz;
      localPlanes[b + 3] = p[b + 3] + nx * ox + ny * oy + nz * oz;
    }
    return localPlanes;
  }

  /**
   * 3 态视锥盒测试：0 = 完全在外部，1 = 相交，2 = 完全在内部（允许整棵子树跳过平面检测）。
   */
  function classifyAabbFrustum(planes, minX, minY, minZ, maxX, maxY, maxZ) {
    let allInside = true;
    for (let i = 0; i < 6; i += 1) {
      const b = i * 4;
      const nx = planes[b + 0];
      const ny = planes[b + 1];
      const nz = planes[b + 2];
      const d = planes[b + 3];

      // p-vertex（沿平面法线最正的角）
      const px = nx >= 0 ? maxX : minX;
      const py = ny >= 0 ? maxY : minY;
      const pz = nz >= 0 ? maxZ : minZ;
      if (nx * px + ny * py + nz * pz + d < 0) {
        return 0; // 完全在视锥外
      }

      if (allInside) {
        // n-vertex（沿平面法线最负的角）
        const qx = nx >= 0 ? minX : maxX;
        const qy = ny >= 0 ? minY : maxY;
        const qz = nz >= 0 ? minZ : maxZ;
        if (nx * qx + ny * qy + nz * qz + d < 0) {
          allInside = false;
        }
      }
    }
    return allInside ? 2 : 1;
  }

  /**
   * 快速整棵子树收集（当父节点已确认完全位于视锥内部时，免去所有子节点视锥平面判定）。
   */
  function collectSubtreePrimitives(rootNodeIdx, layerMask, allowedZoneSet, outIndices, stats) {
    let sp = 0;
    collectStack[sp++] = rootNodeIdx;
    while (sp > 0) {
      const idx = collectStack[--sp];
      const base = idx * FLAT_BVH_NODE_WORDS;
      const count = nodeU32s[base + 7];
      const leftOrFirst = nodeU32s[base + 3];
      if (count > 0) {
        const end = leftOrFirst + count;
        for (let i = leftOrFirst; i < end; i += 1) {
          if (layerMask !== 0xffffffff && (primLayerMasks[i] & layerMask) === 0) continue;
          const origIdx = primOrder[i];
          if (allowedZoneSet !== null && itemZoneIds) {
            const zId = itemZoneIds[origIdx];
            if (zId && !allowedZoneSet.has(zId)) continue;
          }
          outIndices.push(origIdx);
        }
      } else {
        stats.fastAcceptedNodes += 1;
        collectStack[sp++] = leftOrFirst + 1;
        collectStack[sp++] = leftOrFirst;
      }
    }
  }

  /**
   * 视锥体剪枝查询：返回可见原始图元索引数组（支持传入复用 outIndices 避免分配）。
   */
  function queryFrustum(frustumPlanes, options = {}) {
    const outIndices = Array.isArray(options.outIndices) ? options.outIndices : [];
    if (options.resetOut !== false && Array.isArray(options.outIndices)) {
      outIndices.length = 0;
    }
    const stats = {
      visitedNodes: 0,
      prunedNodes: 0,
      fastAcceptedNodes: 0,
      testedPrimitives: 0,
    };
    if (nodeCount === 0 || primitiveCount === 0) {
      return { indices: outIndices, stats };
    }

    const planes = transformPlanesToLocal(frustumPlanes);
    const layerMask = options.layerMask !== undefined ? options.layerMask >>> 0 : 0xffffffff;
    const allowedZoneSet = options.allowedZoneSet instanceof Set ? options.allowedZoneSet : null;

    let sp = 0;
    stackNodes[sp++] = 0;

    while (sp > 0) {
      const idx = stackNodes[--sp];
      const base = idx * FLAT_BVH_NODE_WORDS;
      stats.visitedNodes += 1;

      const status = classifyAabbFrustum(
        planes,
        nodeFloats[base + 0],
        nodeFloats[base + 1],
        nodeFloats[base + 2],
        nodeFloats[base + 4],
        nodeFloats[base + 5],
        nodeFloats[base + 6]
      );
      if (status === 0) {
        stats.prunedNodes += 1;
        continue;
      }

      const count = nodeU32s[base + 7];
      const leftOrFirst = nodeU32s[base + 3];

      if (status === 2) {
        // 完全位于视锥内部，直接整棵快速收纳
        if (count > 0) {
          const end = leftOrFirst + count;
          for (let i = leftOrFirst; i < end; i += 1) {
            if (layerMask !== 0xffffffff && (primLayerMasks[i] & layerMask) === 0) continue;
            const origIdx = primOrder[i];
            if (allowedZoneSet !== null && itemZoneIds) {
              const zId = itemZoneIds[origIdx];
              if (zId && !allowedZoneSet.has(zId)) continue;
            }
            outIndices.push(origIdx);
          }
        } else {
          stats.fastAcceptedNodes += 1;
          collectSubtreePrimitives(leftOrFirst, layerMask, allowedZoneSet, outIndices, stats);
          collectSubtreePrimitives(leftOrFirst + 1, layerMask, allowedZoneSet, outIndices, stats);
        }
        continue;
      }

      // status === 1: 节点与视锥相交
      if (count > 0) {
        const end = leftOrFirst + count;
        for (let i = leftOrFirst; i < end; i += 1) {
          if (layerMask !== 0xffffffff && (primLayerMasks[i] & layerMask) === 0) continue;
          stats.testedPrimitives += 1;
          const pb = i * 6;
          if (
            classifyAabbFrustum(
              planes,
              primBounds[pb + 0],
              primBounds[pb + 1],
              primBounds[pb + 2],
              primBounds[pb + 3],
              primBounds[pb + 4],
              primBounds[pb + 5]
            ) !== 0
          ) {
            const origIdx = primOrder[i];
            if (allowedZoneSet !== null && itemZoneIds) {
              const zId = itemZoneIds[origIdx];
              if (zId && !allowedZoneSet.has(zId)) continue;
            }
            outIndices.push(origIdx);
          }
        }
      } else {
        stackNodes[sp++] = leftOrFirst + 1;
        stackNodes[sp++] = leftOrFirst;
      }
    }

    return { indices: outIndices, stats };
  }

  /**
   * 3D AABB 范围查询（世界坐标输入）。
   */
  function queryAabb(minPos, maxPos, options = {}) {
    const outIndices = Array.isArray(options.outIndices) ? options.outIndices : [];
    if (options.resetOut !== false && Array.isArray(options.outIndices)) {
      outIndices.length = 0;
    }
    if (nodeCount === 0 || primitiveCount === 0) {
      return outIndices;
    }

    const qMinX = Math.min(minPos.x, maxPos.x) - originShiftX;
    const qMaxX = Math.max(minPos.x, maxPos.x) - originShiftX;
    const qMinY = Math.min(minPos.y, maxPos.y) - originShiftY;
    const qMaxY = Math.max(minPos.y, maxPos.y) - originShiftY;
    const qMinZ = Math.min(minPos.z, maxPos.z) - originShiftZ;
    const qMaxZ = Math.max(minPos.z, maxPos.z) - originShiftZ;
    const layerMask = options.layerMask !== undefined ? options.layerMask >>> 0 : 0xffffffff;

    let sp = 0;
    stackNodes[sp++] = 0;

    while (sp > 0) {
      const idx = stackNodes[--sp];
      const base = idx * FLAT_BVH_NODE_WORDS;
      if (
        nodeFloats[base + 4] < qMinX || nodeFloats[base + 0] > qMaxX ||
        nodeFloats[base + 5] < qMinY || nodeFloats[base + 1] > qMaxY ||
        nodeFloats[base + 6] < qMinZ || nodeFloats[base + 2] > qMaxZ
      ) {
        continue;
      }

      const count = nodeU32s[base + 7];
      const leftOrFirst = nodeU32s[base + 3];
      if (count > 0) {
        const end = leftOrFirst + count;
        for (let i = leftOrFirst; i < end; i += 1) {
          if (layerMask !== 0xffffffff && (primLayerMasks[i] & layerMask) === 0) continue;
          const pb = i * 6;
          if (
            primBounds[pb + 3] >= qMinX && primBounds[pb + 0] <= qMaxX &&
            primBounds[pb + 4] >= qMinY && primBounds[pb + 1] <= qMaxY &&
            primBounds[pb + 5] >= qMinZ && primBounds[pb + 2] <= qMaxZ
          ) {
            outIndices.push(primOrder[i]);
          }
        }
      } else {
        stackNodes[sp++] = leftOrFirst + 1;
        stackNodes[sp++] = leftOrFirst;
      }
    }

    return outIndices;
  }

  function intersectRayAabb(ox, oy, oz, invDx, invDy, invDz, minX, minY, minZ, maxX, maxY, maxZ, maxT) {
    let t1 = (minX - ox) * invDx;
    let t2 = (maxX - ox) * invDx;
    let tmin = t1 < t2 ? t1 : t2;
    let tmax = t1 > t2 ? t1 : t2;

    t1 = (minY - oy) * invDy;
    t2 = (maxY - oy) * invDy;
    const tymin = t1 < t2 ? t1 : t2;
    const tymax = t1 > t2 ? t1 : t2;
    if (tymin > tmin) tmin = tymin;
    if (tymax < tmax) tmax = tymax;

    t1 = (minZ - oz) * invDz;
    t2 = (maxZ - oz) * invDz;
    const tzmin = t1 < t2 ? t1 : t2;
    const tzmax = t1 > t2 ? t1 : t2;
    if (tzmin > tmin) tmin = tzmin;
    if (tzmax < tmax) tmax = tzmax;

    if (tmax < 0 || tmin > tmax || tmin > maxT) return -1;
    return tmin >= 0 ? tmin : 0;
  }

  /**
   * 近节点优先射线求交（Slab + 自动剪枝远子树）。
   */
  function raycast(origin, direction, maxDistance = 1000, options = {}) {
    if (nodeCount === 0 || primitiveCount === 0) {
      return { hit: false, distance: Infinity, index: -1, id: null, point: null, visitedNodes: 0 };
    }

    const dirLen = Math.hypot(direction.x, direction.y, direction.z);
    if (dirLen < 1e-8) {
      return { hit: false, distance: Infinity, index: -1, id: null, point: null, visitedNodes: 0 };
    }
    const dx = direction.x / dirLen;
    const dy = direction.y / dirLen;
    const dz = direction.z / dirLen;
    const invDx = Math.abs(dx) > 1e-12 ? 1 / dx : (dx >= 0 ? 1e12 : -1e12);
    const invDy = Math.abs(dy) > 1e-12 ? 1 / dy : (dy >= 0 ? 1e12 : -1e12);
    const invDz = Math.abs(dz) > 1e-12 ? 1 / dz : (dz >= 0 ? 1e12 : -1e12);

    const ox = origin.x - originShiftX;
    const oy = origin.y - originShiftY;
    const oz = origin.z - originShiftZ;
    const layerMask = options.layerMask !== undefined ? options.layerMask >>> 0 : 0xffffffff;
    const allowedZoneSet = options.allowedZoneSet instanceof Set ? options.allowedZoneSet : null;

    let bestT = Math.max(0, sanitizeFinite(maxDistance, 1000));
    let bestOrigIdx = -1;
    let visitedNodes = 0;

    const rootT = intersectRayAabb(
      ox, oy, oz, invDx, invDy, invDz,
      nodeFloats[0], nodeFloats[1], nodeFloats[2],
      nodeFloats[4], nodeFloats[5], nodeFloats[6],
      bestT
    );
    if (rootT < 0) {
      return { hit: false, distance: Infinity, index: -1, id: null, point: null, visitedNodes: 1 };
    }

    let sp = 0;
    stackNodes[sp] = 0;
    stackRayDist[sp] = rootT;
    sp += 1;

    while (sp > 0) {
      sp -= 1;
      const nodeT = stackRayDist[sp];
      if (nodeT > bestT) continue;

      const idx = stackNodes[sp];
      const base = idx * FLAT_BVH_NODE_WORDS;
      visitedNodes += 1;

      const count = nodeU32s[base + 7];
      const leftOrFirst = nodeU32s[base + 3];

      if (count > 0) {
        const end = leftOrFirst + count;
        for (let i = leftOrFirst; i < end; i += 1) {
          if (layerMask !== 0xffffffff && (primLayerMasks[i] & layerMask) === 0) continue;
          const origIdx = primOrder[i];
          if (allowedZoneSet !== null && itemZoneIds) {
            const zId = itemZoneIds[origIdx];
            if (zId && !allowedZoneSet.has(zId)) continue;
          }
          const pb = i * 6;
          const t = intersectRayAabb(
            ox, oy, oz, invDx, invDy, invDz,
            primBounds[pb + 0], primBounds[pb + 1], primBounds[pb + 2],
            primBounds[pb + 3], primBounds[pb + 4], primBounds[pb + 5],
            bestT
          );
          if (t >= 0 && t < bestT) {
            bestT = t;
            bestOrigIdx = origIdx;
          }
        }
      } else {
        const leftIdx = leftOrFirst;
        const rightIdx = leftOrFirst + 1;
        const lBase = leftIdx * FLAT_BVH_NODE_WORDS;
        const rBase = rightIdx * FLAT_BVH_NODE_WORDS;

        const tLeft = intersectRayAabb(
          ox, oy, oz, invDx, invDy, invDz,
          nodeFloats[lBase + 0], nodeFloats[lBase + 1], nodeFloats[lBase + 2],
          nodeFloats[lBase + 4], nodeFloats[lBase + 5], nodeFloats[lBase + 6],
          bestT
        );
        const tRight = intersectRayAabb(
          ox, oy, oz, invDx, invDy, invDz,
          nodeFloats[rBase + 0], nodeFloats[rBase + 1], nodeFloats[rBase + 2],
          nodeFloats[rBase + 4], nodeFloats[rBase + 5], nodeFloats[rBase + 6],
          bestT
        );

        if (tLeft >= 0 && tRight >= 0) {
          if (tLeft <= tRight) {
            stackNodes[sp] = rightIdx;
            stackRayDist[sp] = tRight;
            sp += 1;
            stackNodes[sp] = leftIdx;
            stackRayDist[sp] = tLeft;
            sp += 1;
          } else {
            stackNodes[sp] = leftIdx;
            stackRayDist[sp] = tLeft;
            sp += 1;
            stackNodes[sp] = rightIdx;
            stackRayDist[sp] = tRight;
            sp += 1;
          }
        } else if (tLeft >= 0) {
          stackNodes[sp] = leftIdx;
          stackRayDist[sp] = tLeft;
          sp += 1;
        } else if (tRight >= 0) {
          stackNodes[sp] = rightIdx;
          stackRayDist[sp] = tRight;
          sp += 1;
        }
      }
    }

    if (bestOrigIdx < 0) {
      return { hit: false, distance: Infinity, index: -1, id: null, point: null, visitedNodes };
    }

    return {
      hit: true,
      distance: bestT,
      index: bestOrigIdx,
      id: itemIds ? itemIds[bestOrigIdx] : String(bestOrigIdx),
      zoneId: itemZoneIds ? itemZoneIds[bestOrigIdx] : null,
      point: {
        x: origin.x + dx * bestT,
        y: origin.y + dy * bestT,
        z: origin.z + dz * bestT,
      },
      visitedNodes,
    };
  }

  /**
   * 100m 整格原点漂移（O(1) 精确双精度偏移更新，0.000000m 浮点累积误差）。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    originShiftX += sanitizeFinite(dx, 0);
    originShiftY += sanitizeFinite(dy, 0);
    originShiftZ += sanitizeFinite(dz, 0);
  }

  function getOriginOffset() {
    return { x: originShiftX, y: originShiftY, z: originShiftZ };
  }

  function getRootWorldBounds() {
    if (nodeCount === 0) return null;
    return {
      min: {
        x: nodeFloats[0] + originShiftX,
        y: nodeFloats[1] + originShiftY,
        z: nodeFloats[2] + originShiftZ,
      },
      max: {
        x: nodeFloats[4] + originShiftX,
        y: nodeFloats[5] + originShiftY,
        z: nodeFloats[6] + originShiftZ,
      },
    };
  }

  /**
   * 序列化为可零拷贝 Transferable 移交 Worker / WebGPU StorageBuffer 上传的紧凑数据包。
   */
  function serialize({ cloneBuffers = false } = {}) {
    const outNodeBuf = cloneBuffers ? nodeBuffer.slice(0) : nodeBuffer;
    const outBoundsBuf = cloneBuffers ? primBoundsBuffer.slice(0) : primBoundsBuffer;
    const outOrderBuf = cloneBuffers ? primOrderBuffer.slice(0) : primOrderBuffer;
    const outMaskBuf = cloneBuffers ? primLayerMasksBuffer.slice(0) : primLayerMasksBuffer;
    return {
      magic: FLAT_BVH_MAGIC,
      version: FLAT_BVH_VERSION,
      chunkKey,
      nodeByteStride: FLAT_BVH_NODE_BYTES,
      nodeCount,
      primitiveCount,
      originOffset: [originShiftX, originShiftY, originShiftZ],
      nodeBuffer: outNodeBuf,
      primBoundsBuffer: outBoundsBuf,
      primOrderBuffer: outOrderBuf,
      primLayerMasksBuffer: outMaskBuf,
      itemIds: itemIds ? itemIds.slice() : null,
      itemZoneIds: itemZoneIds ? itemZoneIds.slice() : null,
      transferables: [outNodeBuf, outBoundsBuf, outOrderBuf, outMaskBuf],
    };
  }

  function getStats() {
    return {
      chunkKey,
      nodeCount,
      primitiveCount,
      nodeByteStride: FLAT_BVH_NODE_BYTES,
      nodeBufferBytes: nodeBuffer.byteLength,
      totalBinaryBytes:
        nodeBuffer.byteLength +
        primBoundsBuffer.byteLength +
        primOrderBuffer.byteLength +
        primLayerMasksBuffer.byteLength,
    };
  }

  return {
    chunkKey,
    nodeCount,
    primitiveCount,
    nodeByteStride: FLAT_BVH_NODE_BYTES,
    nodeBuffer,
    nodeFloats,
    nodeU32s,
    primBounds,
    primOrder,
    primLayerMasks,
    itemIds,
    itemZoneIds,
    queryFrustum,
    queryAabb,
    raycast,
    applyOriginShift,
    getOriginOffset,
    getRootWorldBounds,
    serialize,
    getStats,
  };
}

/**
 * 离线/加载期构建区块级 SAH Flat BVH（严格 32B/节点紧凑二进制布局）。
 * @param {Array<object>} items - 静态物体列表（含 id、min/max 或 minX..maxZ 或 center/halfExtents、可选 layerMask/zoneId）。
 * @param {{ chunkKey?: string, maxLeafSize?: number }} [options]
 */
export function buildStaticFlatBvh(items = [], options = {}) {
  const chunkKey = String(options.chunkKey ?? 'default');
  const maxLeafSize = Math.max(1, Math.min(32, Math.floor(sanitizeFinite(options.maxLeafSize, DEFAULT_MAX_LEAF_SIZE))));
  const n = Array.isArray(items) ? items.length : 0;

  if (n === 0) {
    return wrapFlatBvhBuffers({
      chunkKey,
      nodeCount: 0,
      primitiveCount: 0,
      nodeBuffer: new ArrayBuffer(0),
      primBoundsBuffer: new ArrayBuffer(0),
      primOrderBuffer: new ArrayBuffer(0),
      primLayerMasksBuffer: new ArrayBuffer(0),
      itemIds: [],
      itemZoneIds: [],
    });
  }

  // 临时构建缓冲（平坦 TypedArray，零对象垃圾）
  const srcMinX = new Float32Array(n);
  const srcMinY = new Float32Array(n);
  const srcMinZ = new Float32Array(n);
  const srcMaxX = new Float32Array(n);
  const srcMaxY = new Float32Array(n);
  const srcMaxZ = new Float32Array(n);
  const srcCx = new Float32Array(n);
  const srcCy = new Float32Array(n);
  const srcCz = new Float32Array(n);
  const srcMasks = new Uint32Array(n);
  const itemIds = new Array(n);
  const itemZoneIds = new Array(n);
  const order = new Uint32Array(n);

  for (let i = 0; i < n; i += 1) {
    const it = items[i];
    const b = normalizeItemBounds(it);
    srcMinX[i] = b.minX;
    srcMinY[i] = b.minY;
    srcMinZ[i] = b.minZ;
    srcMaxX[i] = b.maxX;
    srcMaxY[i] = b.maxY;
    srcMaxZ[i] = b.maxZ;
    srcCx[i] = (b.minX + b.maxX) * 0.5;
    srcCy[i] = (b.minY + b.maxY) * 0.5;
    srcCz[i] = (b.minZ + b.maxZ) * 0.5;
    srcMasks[i] = (it.layerMask !== undefined ? it.layerMask : 0xffffffff) >>> 0;
    itemIds[i] = it.id !== undefined ? String(it.id) : `static_${i}`;
    itemZoneIds[i] = it.zoneId !== undefined && it.zoneId !== null ? String(it.zoneId) : null;
    order[i] = i;
  }

  // 二叉树最大节点数 2*n - 1（为保守起见多留 2 个槽位，构建完裁剪到精确大小）
  const maxNodes = Math.max(1, n * 2 + 1);
  const rawNodeBuffer = new ArrayBuffer(maxNodes * FLAT_BVH_NODE_BYTES);
  const nodeFloats = new Float32Array(rawNodeBuffer);
  const nodeU32s = new Uint32Array(rawNodeBuffer);
  let nextNodeIdx = 1; // 0 为根节点

  // SAH 分桶复用的工作数组
  const binCount = new Int32Array(SAH_BIN_COUNT);
  const binMinX = new Float32Array(SAH_BIN_COUNT);
  const binMinY = new Float32Array(SAH_BIN_COUNT);
  const binMinZ = new Float32Array(SAH_BIN_COUNT);
  const binMaxX = new Float32Array(SAH_BIN_COUNT);
  const binMaxY = new Float32Array(SAH_BIN_COUNT);
  const binMaxZ = new Float32Array(SAH_BIN_COUNT);
  const leftArea = new Float32Array(SAH_BIN_COUNT - 1);
  const leftCount = new Int32Array(SAH_BIN_COUNT - 1);

  // 迭代构建任务栈（避免递归爆栈）
  const taskNode = new Int32Array(128);
  const taskStart = new Int32Array(128);
  const taskCount = new Int32Array(128);
  let sp = 0;
  taskNode[sp] = 0;
  taskStart[sp] = 0;
  taskCount[sp] = n;
  sp += 1;

  while (sp > 0) {
    sp -= 1;
    const nodeIdx = taskNode[sp];
    const start = taskStart[sp];
    const count = taskCount[sp];
    const end = start + count;

    // 1. 计算节点精确包围盒与质心范围
    let bMinX = Infinity, bMinY = Infinity, bMinZ = Infinity;
    let bMaxX = -Infinity, bMaxY = -Infinity, bMaxZ = -Infinity;
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;

    for (let i = start; i < end; i += 1) {
      const p = order[i];
      if (srcMinX[p] < bMinX) bMinX = srcMinX[p];
      if (srcMinY[p] < bMinY) bMinY = srcMinY[p];
      if (srcMinZ[p] < bMinZ) bMinZ = srcMinZ[p];
      if (srcMaxX[p] > bMaxX) bMaxX = srcMaxX[p];
      if (srcMaxY[p] > bMaxY) bMaxY = srcMaxY[p];
      if (srcMaxZ[p] > bMaxZ) bMaxZ = srcMaxZ[p];

      const cx = srcCx[p], cy = srcCy[p], cz = srcCz[p];
      if (cx < cMinX) cMinX = cx;
      if (cx > cMaxX) cMaxX = cx;
      if (cy < cMinY) cMinY = cy;
      if (cy > cMaxY) cMaxY = cy;
      if (cz < cMinZ) cMinZ = cz;
      if (cz > cMaxZ) cMaxZ = cz;
    }

    const base = nodeIdx * FLAT_BVH_NODE_WORDS;
    nodeFloats[base + 0] = bMinX;
    nodeFloats[base + 1] = bMinY;
    nodeFloats[base + 2] = bMinZ;
    nodeFloats[base + 4] = bMaxX;
    nodeFloats[base + 5] = bMaxY;
    nodeFloats[base + 6] = bMaxZ;

    if (count <= maxLeafSize) {
      nodeU32s[base + 3] = start >>> 0;
      nodeU32s[base + 7] = count >>> 0;
      continue;
    }

    // 2. SAH Binned 三轴评估寻找最优分割平面
    const parentArea = surfaceArea(bMinX, bMinY, bMinZ, bMaxX, bMaxY, bMaxZ);
    let bestAxis = -1;
    let bestSplitPos = 0;
    let bestCost = count * parentArea; // 叶节点不切分的代价基准

    const cMins = [cMinX, cMinY, cMinZ];
    const cMaxs = [cMaxX, cMaxY, cMaxZ];
    const cArrs = [srcCx, srcCy, srcCz];

    for (let axis = 0; axis < 3; axis += 1) {
      const extent = cMaxs[axis] - cMins[axis];
      if (extent <= 1e-5) continue;

      binCount.fill(0);
      for (let b = 0; b < SAH_BIN_COUNT; b += 1) {
        binMinX[b] = Infinity; binMinY[b] = Infinity; binMinZ[b] = Infinity;
        binMaxX[b] = -Infinity; binMaxY[b] = -Infinity; binMaxZ[b] = -Infinity;
      }

      const scale = SAH_BIN_COUNT / extent;
      const cMin = cMins[axis];
      const cArr = cArrs[axis];

      for (let i = start; i < end; i += 1) {
        const p = order[i];
        let b = Math.floor((cArr[p] - cMin) * scale);
        if (b < 0) b = 0;
        else if (b >= SAH_BIN_COUNT) b = SAH_BIN_COUNT - 1;
        binCount[b] += 1;
        if (srcMinX[p] < binMinX[b]) binMinX[b] = srcMinX[p];
        if (srcMinY[p] < binMinY[b]) binMinY[b] = srcMinY[p];
        if (srcMinZ[p] < binMinZ[b]) binMinZ[b] = srcMinZ[p];
        if (srcMaxX[p] > binMaxX[b]) binMaxX[b] = srcMaxX[p];
        if (srcMaxY[p] > binMaxY[b]) binMaxY[b] = srcMaxY[p];
        if (srcMaxZ[p] > binMaxZ[b]) binMaxZ[b] = srcMaxZ[p];
      }

      // 前向扫描计算左侧表面积
      let lx0 = Infinity, ly0 = Infinity, lz0 = Infinity;
      let lx1 = -Infinity, ly1 = -Infinity, lz1 = -Infinity;
      let lCnt = 0;
      for (let b = 0; b < SAH_BIN_COUNT - 1; b += 1) {
        if (binCount[b] > 0) {
          lCnt += binCount[b];
          if (binMinX[b] < lx0) lx0 = binMinX[b];
          if (binMinY[b] < ly0) ly0 = binMinY[b];
          if (binMinZ[b] < lz0) lz0 = binMinZ[b];
          if (binMaxX[b] > lx1) lx1 = binMaxX[b];
          if (binMaxY[b] > ly1) ly1 = binMaxY[b];
          if (binMaxZ[b] > lz1) lz1 = binMaxZ[b];
        }
        leftCount[b] = lCnt;
        leftArea[b] = lCnt > 0 ? surfaceArea(lx0, ly0, lz0, lx1, ly1, lz1) : 0;
      }

      // 反向扫描计算右侧表面积与 SAH 代价
      let rx0 = Infinity, ry0 = Infinity, rz0 = Infinity;
      let rx1 = -Infinity, ry1 = -Infinity, rz1 = -Infinity;
      let rCnt = 0;
      for (let b = SAH_BIN_COUNT - 1; b >= 1; b -= 1) {
        if (binCount[b] > 0) {
          rCnt += binCount[b];
          if (binMinX[b] < rx0) rx0 = binMinX[b];
          if (binMinY[b] < ry0) ry0 = binMinY[b];
          if (binMinZ[b] < rz0) rz0 = binMinZ[b];
          if (binMaxX[b] > rx1) rx1 = binMaxX[b];
          if (binMaxY[b] > ry1) ry1 = binMaxY[b];
          if (binMaxZ[b] > rz1) rz1 = binMaxZ[b];
        }
        const splitIdx = b - 1;
        const lc = leftCount[splitIdx];
        if (lc === 0 || rCnt === 0) continue;
        const rArea = surfaceArea(rx0, ry0, rz0, rx1, ry1, rz1);
        const cost = 0.5 * parentArea + lc * leftArea[splitIdx] + rCnt * rArea;
        if (cost < bestCost) {
          bestCost = cost;
          bestAxis = axis;
          bestSplitPos = cMin + (b * extent) / SAH_BIN_COUNT;
        }
      }
    }

    // 3. 原地分区（若所有质心重合则中位对半切分，确保树高 O(log N)）
    let mid = start;
    if (bestAxis >= 0) {
      const cArr = cArrs[bestAxis];
      let i = start;
      let j = end - 1;
      while (i <= j) {
        if (cArr[order[i]] < bestSplitPos) {
          i += 1;
        } else {
          const tmp = order[i];
          order[i] = order[j];
          order[j] = tmp;
          j -= 1;
        }
      }
      mid = i;
    }

    if (mid <= start || mid >= end) {
      // 回退中位对半切分（只要 count > maxLeafSize 始终能合理建树）
      mid = start + (count >> 1);
      if (mid <= start || mid >= end) {
        nodeU32s[base + 3] = start >>> 0;
        nodeU32s[base + 7] = count >>> 0;
        continue;
      }
    }

    // 4. 连续分配一对兄弟节点 [leftIdx, leftIdx + 1]，使 leftOrFirst 直接指向左子且右子 = left + 1
    const leftIdx = nextNodeIdx;
    const rightIdx = nextNodeIdx + 1;
    nextNodeIdx += 2;

    nodeU32s[base + 3] = leftIdx >>> 0;
    nodeU32s[base + 7] = 0; // 0 表示内部节点

    taskNode[sp] = rightIdx;
    taskStart[sp] = mid;
    taskCount[sp] = end - mid;
    sp += 1;

    taskNode[sp] = leftIdx;
    taskStart[sp] = start;
    taskCount[sp] = mid - start;
    sp += 1;
  }

  // 裁剪节点缓冲至精确大小（每节点严格 32B）
  const finalNodeBuffer = rawNodeBuffer.slice(0, nextNodeIdx * FLAT_BVH_NODE_BYTES);

  // 按重排后的叶图元顺序打包紧凑图元 AABB 与 layerMask，极大提升查询缓存命中率
  const primBoundsBuffer = new ArrayBuffer(n * 6 * 4);
  const primBounds = new Float32Array(primBoundsBuffer);
  const primLayerMasksBuffer = new ArrayBuffer(n * 4);
  const primLayerMasks = new Uint32Array(primLayerMasksBuffer);

  for (let i = 0; i < n; i += 1) {
    const orig = order[i];
    const pb = i * 6;
    primBounds[pb + 0] = srcMinX[orig];
    primBounds[pb + 1] = srcMinY[orig];
    primBounds[pb + 2] = srcMinZ[orig];
    primBounds[pb + 3] = srcMaxX[orig];
    primBounds[pb + 4] = srcMaxY[orig];
    primBounds[pb + 5] = srcMaxZ[orig];
    primLayerMasks[i] = srcMasks[orig];
  }

  return wrapFlatBvhBuffers({
    chunkKey,
    nodeCount: nextNodeIdx,
    primitiveCount: n,
    nodeBuffer: finalNodeBuffer,
    primBoundsBuffer,
    primOrderBuffer: order.buffer,
    primLayerMasksBuffer,
    itemIds,
    itemZoneIds,
  });
}

/**
 * 从 serialize() 生成的二进制数据包零拷贝还原 StaticFlatBvh 实例（适用于 Web Worker 移交或离线文件直载）。
 */
export function deserializeStaticFlatBvh(payload) {
  if (!payload || payload.magic !== FLAT_BVH_MAGIC) {
    throw new Error(`非法 StaticFlatBvh 魔数：${String(payload?.magic)}`);
  }
  if (payload.version !== FLAT_BVH_VERSION) {
    throw new Error(`不支持的 StaticFlatBvh 版本：${String(payload.version)}`);
  }
  if (payload.nodeByteStride !== FLAT_BVH_NODE_BYTES) {
    throw new Error(`非法 FlatBVH 节点字节步幅：期望 ${FLAT_BVH_NODE_BYTES}，实得 ${payload.nodeByteStride}`);
  }
  if (payload.nodeBuffer.byteLength < payload.nodeCount * FLAT_BVH_NODE_BYTES) {
    throw new Error('StaticFlatBvh nodeBuffer 字节长度不足');
  }

  return wrapFlatBvhBuffers({
    chunkKey: payload.chunkKey,
    nodeCount: payload.nodeCount,
    primitiveCount: payload.primitiveCount,
    nodeBuffer: payload.nodeBuffer,
    primBoundsBuffer: payload.primBoundsBuffer,
    primOrderBuffer: payload.primOrderBuffer,
    primLayerMasksBuffer: payload.primLayerMasksBuffer,
    itemIds: payload.itemIds,
    itemZoneIds: payload.itemZoneIds,
    originOffset: payload.originOffset || [0, 0, 0],
  });
}
