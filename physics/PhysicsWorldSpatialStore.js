// PhysicsWorldSpatialStore.js — PhysicsWorld 静态 TLAS/BLAS 碰撞体与动态 3 层空间网格存储及宽相候选查询模块（零 DOM/Three · <=235L）。

import { SPATIAL_ENTITY_CATEGORIES } from '../core/scene-spatial/UnifiedSceneSpatialIndex.js';
import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import {
  SHAPE_TYPES,
  computeWorldAabbForShape,
  createAabbShape,
  translateShape,
} from '@ft/common/physics-core/CollisionShapes.js';
import { buildTriangleFlatBvh } from '@ft/common/physics-core/TriangleFlatBvh.js';

export const STATIC_TLAS_CHUNK_KEY = '__physics_static_tlas__';

export function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function toVec3(v) {
  if (Array.isArray(v)) {
    return { x: sanitizeFinite(v[0], 0), y: sanitizeFinite(v[1], 0), z: sanitizeFinite(v[2], 0) };
  }
  return { x: sanitizeFinite(v?.x, 0), y: sanitizeFinite(v?.y, 0), z: sanitizeFinite(v?.z, 0) };
}

function aabbFromWorldBounds(bounds) {
  return createAabbShape(bounds.min, bounds.max);
}

function aabbIntersectsAabb(a, b) {
  return (
    a.min.x <= b.max.x && a.max.x >= b.min.x &&
    a.min.y <= b.max.y && a.max.y >= b.min.y &&
    a.min.z <= b.max.z && a.max.z >= b.min.z
  );
}

/** 创建物理世界动静碰撞体存储与宽相查询器（合流 UnifiedSceneSpatialIndex）。 */
export function createPhysicsWorldSpatialStore({ spatialIndex, ownsSpatialIndex, ensureNotDisposed }) {
  const staticColliders = new Map();
  const dynamicBodies = new Map();
  const staticIdByTlasIndex = [];
  const scratchSeenStatic = new Set();
  const scratchQueryBounds = { min: null, max: null };
  const scratchQueryOpts = { layerMask: 0 };
  let staticTlasDirty = false;
  let staticTlasRebuildCount = 0;

  function ensureStaticTlasReady() {
    if (!staticTlasDirty) return;
    staticTlasDirty = false;
    staticIdByTlasIndex.length = 0;

    const items = [];
    for (const rec of staticColliders.values()) {
      const idx = staticIdByTlasIndex.length;
      staticIdByTlasIndex.push(rec.id);
      const b = rec.kind === 'blas' ? rec.blas.getWorldBounds() : rec.aabb;
      items.push({
        id: rec.id, itemIndex: idx,
        min: { x: b.min.x, y: b.min.y, z: b.min.z },
        max: { x: b.max.x, y: b.max.y, z: b.max.z },
        layerMask: rec.layerMask,
      });
    }

    if (items.length === 0) spatialIndex.unregisterStaticChunk(STATIC_TLAS_CHUNK_KEY);
    else spatialIndex.registerStaticChunk(STATIC_TLAS_CHUNK_KEY, items, { isExteriorChunk: true });
    staticTlasRebuildCount += 1;
  }

  function syncDynamicToSpatialGrid(rec) {
    const aabb = computeWorldAabbForShape(rec.shape);
    rec.aabb = aabb;
    const cx = (aabb.min.x + aabb.max.x) * 0.5;
    const cy = (aabb.min.y + aabb.max.y) * 0.5;
    const cz = (aabb.min.z + aabb.max.z) * 0.5;
    const radius = Math.max(0.15, Math.hypot(aabb.max.x - aabb.min.x, aabb.max.y - aabb.min.y, aabb.max.z - aabb.min.z) * 0.5);
    spatialIndex.upsertDynamicEntity({
      id: rec.id, x: cx, y: cy, z: cz, radius,
      categories: SPATIAL_ENTITY_CATEGORIES.PHYSICS, userData: rec,
    });
  }

  function addStaticCollider({ id, shape, layer = COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.CAMERA_COLLISION, layerMask = undefined, materialId = 'concrete', userData = null }) {
    ensureNotDisposed();
    if (typeof id !== 'string' || !id.trim()) throw new Error('addStaticCollider 需要非空字符串 id');
    if (!shape || !Object.values(SHAPE_TYPES).includes(shape.type)) throw new Error(`addStaticCollider 收到非法 shape: ${String(shape?.type)}`);
    const cleanId = id.trim();
    const resolvedMask = (layerMask !== undefined ? layerMask : layer) >>> 0;
    const record = {
      id: cleanId, kind: 'shape', shape, blas: null, aabb: computeWorldAabbForShape(shape),
      layer: resolvedMask, layerMask: resolvedMask, materialId: String(materialId || 'concrete'), userData,
    };
    staticColliders.set(cleanId, record);
    staticTlasDirty = true;
    return record;
  }

  function addStaticTriangleMesh({ id, positions = null, indices = null, blas = null, layer = COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.CAMERA_COLLISION, layerMask = undefined, materialId = 'concrete', maxLeafSize = 4, userData = null }) {
    ensureNotDisposed();
    if (typeof id !== 'string' || !id.trim()) throw new Error('addStaticTriangleMesh 需要非空字符串 id');
    const cleanId = id.trim();
    const blasInstance = blas || buildTriangleFlatBvh(positions, indices, { meshId: cleanId, maxLeafSize });
    const resolvedMask = (layerMask !== undefined ? layerMask : layer) >>> 0;
    const record = {
      id: cleanId, kind: 'blas', shape: null, blas: blasInstance, aabb: aabbFromWorldBounds(blasInstance.getWorldBounds()),
      layer: resolvedMask, layerMask: resolvedMask, materialId: String(materialId || 'concrete'), userData,
    };
    staticColliders.set(cleanId, record);
    staticTlasDirty = true;
    return record;
  }

  function removeStaticCollider(id) {
    ensureNotDisposed();
    const deleted = staticColliders.delete(id);
    if (deleted) staticTlasDirty = true;
    return deleted;
  }

  function addDynamicBody({ id, shape, velocity = { x: 0, y: 0, z: 0 }, layer = COLLISION_LAYERS.CHARACTER, layerMask = undefined, materialId = 'default', userData = null }) {
    ensureNotDisposed();
    if (typeof id !== 'string' || !id.trim()) throw new Error('addDynamicBody 需要非空字符串 id');
    const cleanId = id.trim();
    const resolvedMask = (layerMask !== undefined ? layerMask : layer) >>> 0;
    const record = {
      id: cleanId, kind: 'shape', shape, blas: null, aabb: computeWorldAabbForShape(shape),
      velocity: { x: sanitizeFinite(velocity.x, 0), y: sanitizeFinite(velocity.y, 0), z: sanitizeFinite(velocity.z, 0) },
      layer: resolvedMask, layerMask: resolvedMask, materialId: String(materialId || 'default'), userData,
    };
    dynamicBodies.set(cleanId, record);
    syncDynamicToSpatialGrid(record);
    return record;
  }

  function removeDynamicBody(id) {
    ensureNotDisposed();
    spatialIndex.removeDynamicEntity(id);
    return dynamicBodies.delete(id);
  }

  function collectCandidatesForAabb(queryAabb, queryMask = COLLISION_LAYERS.ALL, includeDynamic = true, excludeId = null) {
    ensureStaticTlasReady();
    const mask = queryMask >>> 0;
    const list = [];
    scratchQueryBounds.min = queryAabb.min; scratchQueryBounds.max = queryAabb.max;
    scratchQueryOpts.layerMask = mask;
    const broadRes = spatialIndex.queryPhysicsBroadphase(scratchQueryBounds, scratchQueryOpts);

    const staticHits = broadRes.staticHits;
    const sLen = staticHits.length;
    if (sLen === 1) {
      const h = staticHits[0];
      if (h.chunkKey === STATIC_TLAS_CHUNK_KEY) {
        const recId = h.id || staticIdByTlasIndex[h.index];
        if (recId && recId !== excludeId) {
          const rec = staticColliders.get(recId);
          if (rec && ((rec.layerMask & mask) >>> 0) !== 0) list.push(rec);
        }
      }
    } else if (sLen > 1) {
      scratchSeenStatic.clear();
      for (let i = 0; i < sLen; i += 1) {
        const h = staticHits[i];
        if (h.chunkKey !== STATIC_TLAS_CHUNK_KEY) continue;
        const recId = h.id || staticIdByTlasIndex[h.index];
        if (!recId || recId === excludeId || scratchSeenStatic.has(recId)) continue;
        scratchSeenStatic.add(recId);
        const rec = staticColliders.get(recId);
        if (rec && ((rec.layerMask & mask) >>> 0) !== 0) list.push(rec);
      }
    }

    if (includeDynamic) {
      const dynHits = broadRes.dynamicHits;
      for (let i = 0; i < dynHits.length; i += 1) {
        const rec = dynamicBodies.get(dynHits[i].id);
        if (!rec || rec.id === excludeId || ((rec.layerMask & mask) >>> 0) === 0) continue;
        if (aabbIntersectsAabb(rec.aabb, queryAabb)) list.push(rec);
      }
    }
    return list;
  }

  function queryCandidateStaticObstaclesForSweep(movingShape, velocityVec, dt, layerMask = COLLISION_LAYERS.ALL) {
    const startAabb = computeWorldAabbForShape(movingShape);
    const endAabb = computeWorldAabbForShape(translateShape(movingShape, velocityVec.x * dt, velocityVec.y * dt, velocityVec.z * dt));
    const sweepAabb = createAabbShape(
      { x: Math.min(startAabb.min.x, endAabb.min.x) - 0.1, y: Math.min(startAabb.min.y, endAabb.min.y) - 0.1, z: Math.min(startAabb.min.z, endAabb.min.z) - 0.1 },
      { x: Math.max(startAabb.max.x, endAabb.max.x) + 0.1, y: Math.max(startAabb.max.y, endAabb.max.y) + 0.1, z: Math.max(startAabb.max.z, endAabb.max.z) + 0.1 }
    );
    return collectCandidatesForAabb(sweepAabb, layerMask, false).filter((r) => r.kind === 'shape');
  }

  function applyOriginShiftToBodies(ox, oy, oz) {
    for (const rec of staticColliders.values()) {
      if (rec.kind === 'blas') { rec.blas.applyOriginShift(ox, oy, oz); rec.aabb = aabbFromWorldBounds(rec.blas.getWorldBounds()); }
      else { rec.shape = translateShape(rec.shape, ox, oy, oz); rec.aabb = computeWorldAabbForShape(rec.shape); }
    }
    for (const rec of dynamicBodies.values()) {
      rec.shape = translateShape(rec.shape, ox, oy, oz); rec.aabb = computeWorldAabbForShape(rec.shape);
    }
    if (ownsSpatialIndex) spatialIndex.applyOriginShift(ox, oy, oz);
    else staticTlasDirty = true;
  }

  function getSpatialStats() {
    ensureStaticTlasReady();
    let blasCount = 0, blasTriangles = 0;
    for (const rec of staticColliders.values()) {
      if (rec.kind === 'blas') { blasCount += 1; blasTriangles += rec.blas.triangleCount; }
    }
    return { staticCount: staticColliders.size, staticBlasMeshCount: blasCount, staticBlasTriangleCount: blasTriangles, staticTlasRebuildCount, dynamicCount: dynamicBodies.size };
  }

  function disposeStore() {
    for (const id of dynamicBodies.keys()) spatialIndex.removeDynamicEntity(id);
    spatialIndex.unregisterStaticChunk(STATIC_TLAS_CHUNK_KEY);
    staticColliders.clear(); dynamicBodies.clear(); staticIdByTlasIndex.length = 0;
  }

  return {
    staticColliders, dynamicBodies, ensureStaticTlasReady, syncDynamicToSpatialGrid,
    addStaticCollider, addStaticTriangleMesh, removeStaticCollider,
    addDynamicBody, removeDynamicBody, collectCandidatesForAabb,
    queryCandidateStaticObstaclesForSweep, applyOriginShiftToBodies, getSpatialStats, disposeStore,
  };
}
