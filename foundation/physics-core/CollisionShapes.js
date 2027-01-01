// CollisionShapes.js — L0 纯数学碰撞形体、15 轴 SAT OBB、精确最近点、射线求交与真连续 SphereCast 汇总入口（<=180L）。
// 严守基础层铁律：零 DOM、零 Web3D 框架依赖、零跨模块导入；四大核心算子按单一职责收口于同目录 CollisionShapes* 子模块。

import { sanitizeCollisionFinite } from './CollisionShapesPrimitives.js';

export {
  SHAPE_TYPES,
  vec3,
  dot3,
  sub3,
  add3,
  scale3,
  cross3,
  length3,
  normalize3,
  createAabbShape,
  createAabbFromCenterHalfExtents,
  createObbShape,
  createCapsuleShape,
  createVerticalCapsule,
  createSphereShape,
  createRay,
  computeWorldAabbForShape,
  translateShape,
} from './CollisionShapesPrimitives.js';

export {
  closestPointOnSegment,
  closestPointOnAabb,
  closestPointOnObb,
  closestPointOnTriangle,
  closestPointOnShape,
  intersectRayAabb,
  intersectRayObb,
  intersectRaySphere,
  intersectRayCapsule,
  intersectRayShape,
} from './CollisionShapesClosestAndRay.js';

export {
  testAabbOverlapMtv,
  testObbOverlapMtv,
  testSphereVsSphereMtv,
  testSphereVsAabbMtv,
  testSphereVsObbMtv,
  testSphereVsCapsuleMtv,
  testCapsuleVsAabbMtv,
  testCapsuleVsObbMtv,
  testCapsuleVsCapsuleMtv,
  testShapeOverlapMtv,
} from './CollisionShapesOverlapMtv.js';

export {
  sphereCastTriangle,
  sphereCastAabb,
  sphereCastObb,
  sphereCastSphere,
  sphereCastCapsule,
  sphereCastShape,
} from './CollisionShapesSphereCast.js';

/**
 * 轻量空间哈希宽相（保留向后兼容接口；引擎运行期默认优先使用 scene-spatial 三层网格）。
 */
export function createSpatialHashGrid(cellSizeMeters = 8.0) {
  const cellSize = Math.max(0.5, sanitizeCollisionFinite(cellSizeMeters, 8.0));
  const invCellSize = 1 / cellSize;
  const cells = new Map();
  const itemToKeys = new Map();

  function hashKey(cx, cy, cz) {
    return `${cx},${cy},${cz}`;
  }

  function remove(id) {
    const keys = itemToKeys.get(id);
    if (!keys) return;
    for (let i = 0; i < keys.length; i += 1) {
      const bucket = cells.get(keys[i]);
      if (bucket) {
        bucket.delete(id);
        if (bucket.size === 0) cells.delete(keys[i]);
      }
    }
    itemToKeys.delete(id);
  }

  function upsert(id, aabb) {
    remove(id);
    const minCx = Math.floor(aabb.min.x * invCellSize);
    const maxCx = Math.floor(aabb.max.x * invCellSize);
    const minCy = Math.floor(aabb.min.y * invCellSize);
    const maxCy = Math.floor(aabb.max.y * invCellSize);
    const minCz = Math.floor(aabb.min.z * invCellSize);
    const maxCz = Math.floor(aabb.max.z * invCellSize);
    const keys = [];
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        for (let cz = minCz; cz <= maxCz; cz += 1) {
          const key = hashKey(cx, cy, cz);
          keys.push(key);
          let bucket = cells.get(key);
          if (!bucket) {
            bucket = new Set();
            cells.set(key, bucket);
          }
          bucket.add(id);
        }
      }
    }
    itemToKeys.set(id, keys);
  }

  function queryAabb(aabb) {
    const result = new Set();
    const minCx = Math.floor(aabb.min.x * invCellSize);
    const maxCx = Math.floor(aabb.max.x * invCellSize);
    const minCy = Math.floor(aabb.min.y * invCellSize);
    const maxCy = Math.floor(aabb.max.y * invCellSize);
    const minCz = Math.floor(aabb.min.z * invCellSize);
    const maxCz = Math.floor(aabb.max.z * invCellSize);
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        for (let cz = minCz; cz <= maxCz; cz += 1) {
          const bucket = cells.get(hashKey(cx, cy, cz));
          if (!bucket) continue;
          for (const id of bucket) result.add(id);
        }
      }
    }
    return result;
  }

  function clear() {
    cells.clear();
    itemToKeys.clear();
  }

  return {
    cellSize,
    upsert,
    remove,
    queryAabb,
    clear,
    get size() {
      return itemToKeys.size;
    },
  };
}
