// PhysicsWorldSceneQueries.js — PhysicsWorld 场景查询（Raycast/SphereCast/CapsuleCast/Overlap/ClosestPoint）与 CCD 连续扫掠委托模块（零 DOM/Three · <=200L）。

import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import {
  add3,
  computeWorldAabbForShape,
  createAabbShape,
  createRay,
  intersectRayShape,
  normalize3,
  scale3,
  sphereCastShape,
} from '@ft/common/physics-core/CollisionShapes.js';
import {
  capsuleCastObstacles,
  closestPointOnObstacles,
  moveAndSlideContinuous,
  overlapBoxObstacles,
  overlapSphereObstacles,
  sphereCastObstacles,
  sweepProjectileRayCcd,
} from '@ft/common/physics-core/ContinuousCollisionSweeper.js';
import { sanitizeFinite, toVec3 } from './PhysicsWorldSpatialStore.js';

const SCRATCH_QUERY_AABB = createAabbShape({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });

function fillSweptAabb(ox, oy, oz, ex, ey, ez, pad) {
  SCRATCH_QUERY_AABB.min.x = (ox < ex ? ox : ex) - pad;
  SCRATCH_QUERY_AABB.min.y = (oy < ey ? oy : ey) - pad;
  SCRATCH_QUERY_AABB.min.z = (oz < ez ? oz : ez) - pad;
  SCRATCH_QUERY_AABB.max.x = (ox > ex ? ox : ex) + pad;
  SCRATCH_QUERY_AABB.max.y = (oy > ey ? oy : ey) + pad;
  SCRATCH_QUERY_AABB.max.z = (oz > ez ? oz : ez) + pad;
  return SCRATCH_QUERY_AABB;
}

function buildSweptAabb(origin, end, pad) {
  return fillSweptAabb(origin.x, origin.y, origin.z, end.x, end.y, end.z, pad);
}

/** 创建物理世界场景查询与 CCD 连续碰撞推进服务。 */
export function createPhysicsWorldSceneQueries({ store, materialRegistry, getRapierPlugin, ensureNotDisposed }) {
  function moveAndSlideCapsuleCcd(capsuleShape, velocityVec, deltaSeconds, options = {}) {
    ensureNotDisposed();
    const candidates = store.queryCandidateStaticObstaclesForSweep(capsuleShape, velocityVec, deltaSeconds, options.layerMask ?? COLLISION_LAYERS.ALL);
    return moveAndSlideContinuous(capsuleShape, velocityVec, deltaSeconds, candidates, options);
  }

  function moveAndSlideObbCcd(obbShape, velocityVec, deltaSeconds, options = {}) {
    ensureNotDisposed();
    const candidates = store.queryCandidateStaticObstaclesForSweep(obbShape, velocityVec, deltaSeconds, options.layerMask ?? COLLISION_LAYERS.ALL);
    return moveAndSlideContinuous(obbShape, velocityVec, deltaSeconds, candidates, options);
  }

  function moveAndSlideBodyCcd(bodyShape, velocityVec, deltaSeconds, options = {}) {
    ensureNotDisposed();
    const candidates = store.queryCandidateStaticObstaclesForSweep(bodyShape, velocityVec, deltaSeconds, options.layerMask ?? COLLISION_LAYERS.ALL);
    return moveAndSlideContinuous(bodyShape, velocityVec, deltaSeconds, candidates, options);
  }

  function stepDynamicBodyCcd(bodyId, deltaSeconds, options = {}) {
    ensureNotDisposed();
    const rec = store.dynamicBodies.get(bodyId);
    if (!rec) throw new Error(`stepDynamicBodyCcd 未找到动态体: ${bodyId}`);
    const candidates = store.queryCandidateStaticObstaclesForSweep(rec.shape, rec.velocity, deltaSeconds, options.layerMask ?? COLLISION_LAYERS.ALL);
    const res = moveAndSlideContinuous(rec.shape, rec.velocity, deltaSeconds, candidates, options);
    rec.shape = res.shape;
    rec.velocity = res.velocity;
    store.syncDynamicToSpatialGrid(rec);
    return res;
  }

  function raycast(origin, direction, maxDistance = 500, options = {}) {
    ensureNotDisposed();
    const o = toVec3(origin);
    const d = normalize3(toVec3(direction), { x: 0, y: 0, z: -1 });
    const plugin = getRapierPlugin();
    if (plugin && options.preferPlugin !== false) {
      const pluginHit = plugin.raycast(o, d, maxDistance, options);
      if (pluginHit) return pluginHit;
    }

    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const end = add3(o, scale3(d, maxDistance));
    const candidates = store.collectCandidatesForAabb(buildSweptAabb(o, end, 0.05), mask, Boolean(options.includeDynamic), options.excludeId || null);
    const ray = createRay({ origin: o, direction: d, maxDistance });

    let closest = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const rec = candidates[i];
      const hit = rec.kind === 'blas'
        ? rec.blas.raycast(o, d, closest ? closest.distance : maxDistance)
        : intersectRayShape(ray, rec.shape);
      if (hit && (!closest || hit.distance < closest.distance)) {
        closest = {
          ...hit, id: rec.id, colliderId: rec.id, obstacleId: rec.id,
          layer: rec.layerMask, materialId: rec.materialId,
          material: materialRegistry.getMaterial(rec.materialId), userData: rec.userData,
        };
      }
    }
    return closest;
  }

  function sphereCast(origin, direction, radius = 0.3, maxDistance = 20, options = {}) {
    ensureNotDisposed();
    const o = toVec3(origin);
    const d = normalize3(toVec3(direction), { x: 0, y: 0, z: -1 });
    const r = Math.max(0.01, sanitizeFinite(radius, 0.3));
    const maxD = Math.max(0.001, sanitizeFinite(maxDistance, 20));
    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const candidates = store.collectCandidatesForAabb(fillSweptAabb(o.x, o.y, o.z, o.x + d.x * maxD, o.y + d.y * maxD, o.z + d.z * maxD, r + 0.05), mask, Boolean(options.includeDynamic), options.excludeId || null);
    const hit = sphereCastObstacles(o, d, r, maxD, candidates);
    if (!hit) return null;
    return { ...hit, colliderId: hit.obstacleId, material: materialRegistry.getMaterial(hit.materialId) };
  }

  function sphereCastAll(origin, direction, radius = 0.2, maxDistance = 20, options = {}) {
    ensureNotDisposed();
    const o = toVec3(origin);
    const d = normalize3(toVec3(direction), { x: 0, y: 0, z: -1 });
    const r = Math.max(0.01, sanitizeFinite(radius, 0.2));
    const maxD = Math.max(0.001, sanitizeFinite(maxDistance, 20));
    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const end = add3(o, scale3(d, maxD));
    const candidates = store.collectCandidatesForAabb(buildSweptAabb(o, end, r + 0.05), mask, options.includeDynamic !== false, options.excludeId || null);
    const hits = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const rec = candidates[i];
      const h = rec.kind === 'blas' ? rec.blas.sphereCast(o, d, r, maxD) : sphereCastShape(o, d, r, maxD, rec.shape);
      if (h) hits.push({ ...h, colliderId: rec.id, obstacleId: rec.id, layer: rec.layerMask, materialId: rec.materialId, userData: rec.userData });
    }
    hits.sort((a, b) => a.distance - b.distance);
    return hits;
  }

  function capsuleCast(capsuleShape, direction, maxDistance = 10, options = {}) {
    ensureNotDisposed();
    const d = normalize3(toVec3(direction), { x: 0, y: 0, z: -1 });
    const maxD = Math.max(0.001, sanitizeFinite(maxDistance, 10));
    const candidates = store.queryCandidateStaticObstaclesForSweep(capsuleShape, d, maxD, (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0);
    return capsuleCastObstacles(capsuleShape, d, maxD, candidates, options);
  }

  function overlapSphere(center, radius, options = {}) {
    ensureNotDisposed();
    const c = toVec3(center);
    const r = Math.max(0.01, sanitizeFinite(radius, 0.3));
    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const queryAabb = createAabbShape({ x: c.x - r - 0.02, y: c.y - r - 0.02, z: c.z - r - 0.02 }, { x: c.x + r + 0.02, y: c.y + r + 0.02, z: c.z + r + 0.02 });
    const candidates = store.collectCandidatesForAabb(queryAabb, mask, options.includeDynamic !== false, options.excludeId || null);
    return overlapSphereObstacles(c, r, candidates);
  }

  function overlapBox(boxShape, options = {}) {
    ensureNotDisposed();
    const aabb = computeWorldAabbForShape(boxShape);
    const candidates = store.collectCandidatesForAabb(aabb, (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0, options.includeDynamic !== false, options.excludeId || null);
    return overlapBoxObstacles(boxShape, candidates);
  }

  function closestPoint(point, maxRadius = 10, options = {}) {
    ensureNotDisposed();
    const p = toVec3(point);
    const r = Math.max(0.05, sanitizeFinite(maxRadius, 10));
    const candidates = store.collectCandidatesForAabb(fillSweptAabb(p.x, p.y, p.z, p.x, p.y, p.z, r), (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0, options.includeDynamic !== false, options.excludeId || null);
    return closestPointOnObstacles(p, r, candidates);
  }

  function sweepProjectile(origin, velocityVec, deltaSeconds, options = {}) {
    ensureNotDisposed();
    const o = toVec3(origin);
    const v = toVec3(velocityVec);
    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const end = add3(o, scale3(v, Math.max(0, Number(deltaSeconds) || 0)));
    const candidates = store.collectCandidatesForAabb(buildSweptAabb(o, end, 0.1), mask, options.includeDynamic !== false);
    return sweepProjectileRayCcd(o, v, deltaSeconds, candidates.filter((c) => c.kind === 'shape'), options);
  }

  return {
    moveAndSlideCapsuleCcd, moveAndSlideObbCcd, moveAndSlideBodyCcd, stepDynamicBodyCcd,
    raycast, sphereCast, sphereCastAll, capsuleCast, overlapSphere, overlapBox, closestPoint, sweepProjectile,
  };
}
