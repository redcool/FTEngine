// TriangleFlatBvhQueries.js — 32B BLAS Flat BVH 固定栈零 GC 遍历内核（raycast / sphereCast / closestPoint / overlapSphere · <=315L）。
// 严守基础层铁律：零 DOM、零 Web3D 框架依赖、零跨模块导入，复用 runtime 预分配 Int32Array(64) 固定栈与顶点复用槽。

import {
  closestPointOnTriangle,
  cross3,
  normalize3,
  scale3,
  sphereCastTriangle,
  sub3,
} from './CollisionShapes.js';
import { TRIANGLE_BVH_NODE_STRIDE_FLOATS } from './TriangleFlatBvhBuilder.js';

export const TRIANGLE_BVH_MAX_STACK_DEPTH = 64;
const BVH_EPSILON = 1e-7;

function rayNodeAabbDist(nodeF32, off, ox, oy, oz, invDx, invDy, invDz, pad, maxDist) {
  const tx1 = (nodeF32[off] - pad - ox) * invDx, tx2 = (nodeF32[off + 4] + pad - ox) * invDx;
  let tmin = tx1 < tx2 ? tx1 : tx2;
  let tmax = tx1 > tx2 ? tx1 : tx2;

  const ty1 = (nodeF32[off + 1] - pad - oy) * invDy, ty2 = (nodeF32[off + 5] + pad - oy) * invDy;
  const tyMin = ty1 < ty2 ? ty1 : ty2, tyMax = ty1 > ty2 ? ty1 : ty2;
  if (tyMin > tmin) tmin = tyMin;
  if (tyMax < tmax) tmax = tyMax;

  const tz1 = (nodeF32[off + 2] - pad - oz) * invDz, tz2 = (nodeF32[off + 6] + pad - oz) * invDz;
  const tzMin = tz1 < tz2 ? tz1 : tz2, tzMax = tz1 > tz2 ? tz1 : tz2;
  if (tzMin > tmin) tmin = tzMin;
  if (tzMax < tmax) tmax = tzMax;

  return tmax >= 0 && tmin <= tmax && tmin <= maxDist ? (tmin > 0 ? tmin : 0) : Infinity;
}

function pointNodeAabbDistSq(nodeF32, off, px, py, pz) {
  const minX = nodeF32[off], minY = nodeF32[off + 1], minZ = nodeF32[off + 2];
  const maxX = nodeF32[off + 4], maxY = nodeF32[off + 5], maxZ = nodeF32[off + 6];
  const dx = px < minX ? minX - px : (px > maxX ? px - maxX : 0);
  const dy = py < minY ? minY - py : (py > maxY ? py - maxY : 0);
  const dz = pz < minZ ? minZ - pz : (pz > maxZ ? pz - maxZ : 0);
  return dx * dx + dy * dy + dz * dz;
}

function loadRuntimeTriangle(rt, triIndex) {
  const base = triIndex * 9, f = rt.triF32;
  rt.tmpA.x = f[base]; rt.tmpA.y = f[base + 1]; rt.tmpA.z = f[base + 2];
  rt.tmpB.x = f[base + 3]; rt.tmpB.y = f[base + 4]; rt.tmpB.z = f[base + 5];
  rt.tmpC.x = f[base + 6]; rt.tmpC.y = f[base + 7]; rt.tmpC.z = f[base + 8];
}

function safeInvDir(d) {
  return Math.abs(d) > 1e-10 ? 1 / d : (d >= 0 ? 1e12 : -1e12);
}

/**
 * 精确双面 Möller–Trumbore 射线求交（固定栈零 GC）。
 */
export function raycastTriangleFlatBvh(rt, origin, direction, maxDistance = 1000) {
  if (rt.nodeCount === 0 || rt.triangleCount === 0) return null;
  const dLen = Math.hypot(direction.x, direction.y, direction.z);
  if (dLen <= BVH_EPSILON) return null;
  const invLen = 1 / dLen;
  const dx = direction.x * invLen, dy = direction.y * invLen, dz = direction.z * invLen;
  const invDx = safeInvDir(dx), invDy = safeInvDir(dy), invDz = safeInvDir(dz);
  const ox = origin.x - rt.originOffsetX, oy = origin.y - rt.originOffsetY, oz = origin.z - rt.originOffsetZ;
  const { nodeF32, nodeI32, triF32, stack } = rt;

  let bestT = maxDistance, bestTri = -1, bestNx = 0, bestNy = 1, bestNz = 0;
  let sp = 0;
  stack[sp++] = 0;

  while (sp > 0) {
    const off = stack[--sp] * TRIANGLE_BVH_NODE_STRIDE_FLOATS;
    if (rayNodeAabbDist(nodeF32, off, ox, oy, oz, invDx, invDy, invDz, 0, bestT) > bestT) continue;

    const countOrNegRight = nodeI32[off + 7];
    if (countOrNegRight > 0) {
      const start = nodeI32[off + 3];
      for (let tIdx = start; tIdx < start + countOrNegRight; tIdx += 1) {
        const base = tIdx * 9;
        const ax = triF32[base], ay = triF32[base + 1], az = triF32[base + 2];
        const e1x = triF32[base + 3] - ax, e1y = triF32[base + 4] - ay, e1z = triF32[base + 5] - az;
        const e2x = triF32[base + 6] - ax, e2y = triF32[base + 7] - ay, e2z = triF32[base + 8] - az;
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) <= 1e-9) continue;
        const invDet = 1 / det;

        const tx = ox - ax, ty = oy - ay, tz = oz - az;
        const u = (tx * px + ty * py + tz * pz) * invDet;
        if (u < -1e-6 || u > 1 + 1e-6) continue;
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * invDet;
        if (v < -1e-6 || u + v > 1 + 1e-6) continue;

        const tHit = (e2x * qx + e2y * qy + e2z * qz) * invDet;
        if (tHit >= 0 && tHit < bestT) {
          bestT = tHit;
          bestTri = tIdx;
          let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
          const nLen = Math.hypot(nx, ny, nz) || 1;
          nx /= nLen; ny /= nLen; nz /= nLen;
          if (nx * dx + ny * dy + nz * dz > 0) { nx = -nx; ny = -ny; nz = -nz; }
          bestNx = nx; bestNy = ny; bestNz = nz;
        }
      }
    } else if (sp + 2 <= TRIANGLE_BVH_MAX_STACK_DEPTH) {
      stack[sp++] = -countOrNegRight;
      stack[sp++] = nodeI32[off + 3];
    }
  }

  if (bestTri < 0) return null;
  return {
    hit: true, meshId: rt.meshId, triangleIndex: bestTri, distance: bestT, fraction: bestT / maxDistance,
    point: { x: origin.x + dx * bestT, y: origin.y + dy * bestT, z: origin.z + dz * bestT },
    normal: { x: bestNx, y: bestNy, z: bestNz },
  };
}

/**
 * 真连续球体扫掠（SphereCast）：按半径膨胀节点 AABB 剪枝 + 近子优先压栈 + 三角面/边/顶点解析求交。
 */
export function sphereCastTriangleFlatBvh(rt, origin, direction, radius = 0.3, maxDistance = 20) {
  if (rt.nodeCount === 0 || rt.triangleCount === 0) return null;
  const dLen = Math.hypot(direction.x, direction.y, direction.z);
  if (dLen <= BVH_EPSILON) return null;
  const invLen = 1 / dLen;
  const dx = direction.x * invLen, dy = direction.y * invLen, dz = direction.z * invLen;
  const invDx = safeInvDir(dx), invDy = safeInvDir(dy), invDz = safeInvDir(dz);
  const r = Math.max(BVH_EPSILON, radius);
  const ox = origin.x - rt.originOffsetX, oy = origin.y - rt.originOffsetY, oz = origin.z - rt.originOffsetZ;
  rt.tmpOrigin.x = ox; rt.tmpOrigin.y = oy; rt.tmpOrigin.z = oz;
  rt.tmpDir.x = dx; rt.tmpDir.y = dy; rt.tmpDir.z = dz;
  const { nodeF32, nodeI32, stack } = rt;

  let bestDist = maxDistance, bestHit = null, bestTri = -1, visitedNodes = 0, testedTriangles = 0;
  let sp = 0;
  stack[sp++] = 0;

  while (sp > 0) {
    visitedNodes += 1;
    const off = stack[--sp] * TRIANGLE_BVH_NODE_STRIDE_FLOATS;
    if (rayNodeAabbDist(nodeF32, off, ox, oy, oz, invDx, invDy, invDz, r, bestDist) > bestDist) continue;

    const countOrNegRight = nodeI32[off + 7];
    if (countOrNegRight > 0) {
      const start = nodeI32[off + 3];
      for (let tIdx = start; tIdx < start + countOrNegRight; tIdx += 1) {
        testedTriangles += 1;
        loadRuntimeTriangle(rt, tIdx);
        const hit = sphereCastTriangle(rt.tmpOrigin, rt.tmpDir, r, bestDist, rt.tmpA, rt.tmpB, rt.tmpC);
        if (hit && hit.distance <= bestDist && (!bestHit || hit.distance < bestDist)) {
          bestDist = hit.distance; bestHit = hit; bestTri = tIdx;
        }
      }
    } else {
      const leftChild = nodeI32[off + 3], rightChild = -countOrNegRight;
      const tL = rayNodeAabbDist(nodeF32, leftChild * TRIANGLE_BVH_NODE_STRIDE_FLOATS, ox, oy, oz, invDx, invDy, invDz, r, bestDist);
      const tR = rayNodeAabbDist(nodeF32, rightChild * TRIANGLE_BVH_NODE_STRIDE_FLOATS, ox, oy, oz, invDx, invDy, invDz, r, bestDist);
      if (tL <= tR) {
        if (tR <= bestDist && sp < TRIANGLE_BVH_MAX_STACK_DEPTH) stack[sp++] = rightChild;
        if (tL <= bestDist && sp < TRIANGLE_BVH_MAX_STACK_DEPTH) stack[sp++] = leftChild;
      } else {
        if (tL <= bestDist && sp < TRIANGLE_BVH_MAX_STACK_DEPTH) stack[sp++] = leftChild;
        if (tR <= bestDist && sp < TRIANGLE_BVH_MAX_STACK_DEPTH) stack[sp++] = rightChild;
      }
    }
  }

  if (!bestHit) return null;
  return {
    ...bestHit,
    point: { x: bestHit.point.x + rt.originOffsetX, y: bestHit.point.y + rt.originOffsetY, z: bestHit.point.z + rt.originOffsetZ },
    meshId: rt.meshId, triangleIndex: bestTri, fraction: bestHit.distance / maxDistance, visitedNodes, testedTriangles,
  };
}

/**
 * 距离剪枝最近点查询（ClosestPoint，用于穿透深度检测与脱困）。
 */
export function closestPointTriangleFlatBvh(rt, point, maxRadius = Infinity) {
  if (rt.nodeCount === 0 || rt.triangleCount === 0) return null;
  const px = point.x - rt.originOffsetX, py = point.y - rt.originOffsetY, pz = point.z - rt.originOffsetZ;
  rt.tmpPoint.x = px; rt.tmpPoint.y = py; rt.tmpPoint.z = pz;
  const { nodeF32, nodeI32, stack } = rt;

  let bestDistSq = Number.isFinite(maxRadius) ? maxRadius * maxRadius : Infinity;
  let bestPt = null, bestTri = -1, sp = 0;
  stack[sp++] = 0;

  while (sp > 0) {
    const off = stack[--sp] * TRIANGLE_BVH_NODE_STRIDE_FLOATS;
    if (pointNodeAabbDistSq(nodeF32, off, px, py, pz) > bestDistSq) continue;

    const countOrNegRight = nodeI32[off + 7];
    if (countOrNegRight > 0) {
      const start = nodeI32[off + 3];
      for (let tIdx = start; tIdx < start + countOrNegRight; tIdx += 1) {
        loadRuntimeTriangle(rt, tIdx);
        const cp = closestPointOnTriangle(rt.tmpPoint, rt.tmpA, rt.tmpB, rt.tmpC);
        const dx = px - cp.x, dy = py - cp.y, dz = pz - cp.z;
        const triDistSq = dx * dx + dy * dy + dz * dz;
        if (triDistSq < bestDistSq) { bestDistSq = triDistSq; bestPt = cp; bestTri = tIdx; }
      }
    } else {
      const leftChild = nodeI32[off + 3], rightChild = -countOrNegRight;
      const dL = pointNodeAabbDistSq(nodeF32, leftChild * TRIANGLE_BVH_NODE_STRIDE_FLOATS, px, py, pz);
      const dR = pointNodeAabbDistSq(nodeF32, rightChild * TRIANGLE_BVH_NODE_STRIDE_FLOATS, px, py, pz);
      if (dL <= dR) {
        if (dR <= bestDistSq && sp < TRIANGLE_BVH_MAX_STACK_DEPTH) stack[sp++] = rightChild;
        if (dL <= bestDistSq && sp < TRIANGLE_BVH_MAX_STACK_DEPTH) stack[sp++] = leftChild;
      } else {
        if (dL <= bestDistSq && sp < TRIANGLE_BVH_MAX_STACK_DEPTH) stack[sp++] = leftChild;
        if (dR <= bestDistSq && sp < TRIANGLE_BVH_MAX_STACK_DEPTH) stack[sp++] = rightChild;
      }
    }
  }

  if (!bestPt || bestTri < 0) return null;
  const distance = Math.sqrt(bestDistSq);
  loadRuntimeTriangle(rt, bestTri);
  const normal = distance > 1e-6
    ? { x: (px - bestPt.x) / distance, y: (py - bestPt.y) / distance, z: (pz - bestPt.z) / distance }
    : normalize3(cross3(sub3(rt.tmpB, rt.tmpA), sub3(rt.tmpC, rt.tmpA)));
  return {
    hit: true, meshId: rt.meshId, triangleIndex: bestTri, distance,
    point: { x: bestPt.x + rt.originOffsetX, y: bestPt.y + rt.originOffsetY, z: bestPt.z + rt.originOffsetZ },
    normal,
  };
}

/**
 * 球体重叠脱困查询（返回穿透最深的推离 MTV 与多面平均推离向量）。
 */
export function overlapSphereTriangleFlatBvh(rt, center, radius) {
  if (rt.nodeCount === 0 || rt.triangleCount === 0) return null;
  const r = Math.max(BVH_EPSILON, radius), rSq = r * r;
  const px = center.x - rt.originOffsetX, py = center.y - rt.originOffsetY, pz = center.z - rt.originOffsetZ;
  rt.tmpPoint.x = px; rt.tmpPoint.y = py; rt.tmpPoint.z = pz;
  const { nodeF32, nodeI32, stack } = rt;

  let deepestDepth = 0, bestNormal = { x: 0, y: 1, z: 0 }, bestContact = null;
  let pushX = 0, pushY = 0, pushZ = 0, contactCount = 0, sp = 0;
  stack[sp++] = 0;

  while (sp > 0) {
    const off = stack[--sp] * TRIANGLE_BVH_NODE_STRIDE_FLOATS;
    if (pointNodeAabbDistSq(nodeF32, off, px, py, pz) > rSq) continue;

    const countOrNegRight = nodeI32[off + 7];
    if (countOrNegRight > 0) {
      const start = nodeI32[off + 3];
      for (let tIdx = start; tIdx < start + countOrNegRight; tIdx += 1) {
        loadRuntimeTriangle(rt, tIdx);
        const cp = closestPointOnTriangle(rt.tmpPoint, rt.tmpA, rt.tmpB, rt.tmpC);
        const dx = px - cp.x, dy = py - cp.y, dz = pz - cp.z;
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq < rSq) {
          const dist = Math.sqrt(distSq), depth = r - dist;
          let nx, ny, nz;
          if (dist > 1e-6) { nx = dx / dist; ny = dy / dist; nz = dz / dist; }
          else { const fn = normalize3(cross3(sub3(rt.tmpB, rt.tmpA), sub3(rt.tmpC, rt.tmpA))); nx = fn.x; ny = fn.y; nz = fn.z; }
          contactCount += 1;
          pushX += nx * depth; pushY += ny * depth; pushZ += nz * depth;
          if (depth > deepestDepth) { deepestDepth = depth; bestNormal = { x: nx, y: ny, z: nz }; bestContact = cp; }
        }
      }
    } else if (sp + 2 <= TRIANGLE_BVH_MAX_STACK_DEPTH) {
      stack[sp++] = -countOrNegRight;
      stack[sp++] = nodeI32[off + 3];
    }
  }

  if (contactCount === 0) return null;
  return {
    hit: true, meshId: rt.meshId, contactCount, depth: deepestDepth, normal: bestNormal,
    contactPoint: bestContact ? { x: bestContact.x + rt.originOffsetX, y: bestContact.y + rt.originOffsetY, z: bestContact.z + rt.originOffsetZ } : null,
    mtv: scale3(bestNormal, deepestDepth),
    accumulatedPush: { x: pushX / contactCount, y: pushY / contactCount, z: pushZ / contactCount },
  };
}
