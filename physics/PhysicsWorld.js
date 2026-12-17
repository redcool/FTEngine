// PhysicsWorld.js — FTEngine 正式统一物理世界门面（Phase H1~H3 · v0.0.1.31）。
// 核心架构：
//   1. 合流 Phase A 统一空间底盘 scene-spatial/UnifiedSceneSpatialIndex：
//      - 静态世界（解析碰撞体 + 32B BLAS TriangleFlatBvh）走 TLAS Flat BVH 剪枝；
//      - 动态实体（角色/载具/可动物体）走 4m/16m/64m 三层 3D 空间哈希网格 O(1) 宽相，彻底废除旧版重复 8m 网格；
//   2. 提供全套 Scene Queries（raycast / sphereCast / capsuleCast / overlapSphere / overlapBox / closestPoint）
//      与 120km/h 高速 CCD（moveAndSlideCapsuleCcd / moveAndSlideObbCcd / sweepProjectile）；
//   3. 10 组 CollisionLayerMatrix + PhysicsMaterialRegistry + 60Hz FixedTimestepClock + ±100m 三连漂移 0 误差；
//   4. Phase H2~H3 子系统编排口（registerSubsystem / stepAll）：统一驱动 ForceFieldVolume / ClothSimulator /
//      SoftBodyMetaballSystem / PhysicalAnimationBlender / RagdollController / TriggerVolumeManager /
//      JointConstraints / SleepingBodyManager 与全局原点漂移联动；
//   5. 独立于 ft-editor/ 外（零 DOM、零 Three.js、零反向依赖），通过 attachPlugin/detachPlugin 支持
//      Plugins/rapier3d 按需 0 KB 热插拔（严禁静态导入 Plugins/）。

import {
  SPATIAL_ENTITY_CATEGORIES,
  createUnifiedSceneSpatialIndex,
} from '../core/scene-spatial/UnifiedSceneSpatialIndex.js';
import {
  COLLISION_LAYERS,
  createCollisionLayerMatrix,
  createFixedTimestepClock,
  createPhysicsMaterialRegistry,
} from '@ft/common/physics-core/PhysicsCoreContracts.js';
import {
  SHAPE_TYPES,
  add3,
  computeWorldAabbForShape,
  createAabbShape,
  createRay,
  intersectRayShape,
  length3,
  normalize3,
  scale3,
  sphereCastShape,
  sub3,
  translateShape,
} from '@ft/common/physics-core/CollisionShapes.js';
import {
  buildTriangleFlatBvh,
} from '@ft/common/physics-core/TriangleFlatBvh.js';
import {
  capsuleCastObstacles,
  closestPointOnObstacles,
  moveAndSlideContinuous,
  overlapBoxObstacles,
  overlapSphereObstacles,
  sphereCastObstacles,
  sweepProjectileRayCcd,
} from '@ft/common/physics-core/ContinuousCollisionSweeper.js';

const STATIC_TLAS_CHUNK_KEY = '__physics_static_tlas__';

function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function toVec3(v) {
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

/**
 * 校验外部可选 Rapier WASM 插件是否满足最小契约。
 */
export function validateRapierPluginAdapter(plugin) {
  const errors = [];
  if (!plugin || typeof plugin !== 'object') {
    return { valid: false, errors: ['Rapier 插件必须是非空对象'] };
  }
  if (typeof plugin.name !== 'string' || !plugin.name.trim()) {
    errors.push('Rapier 插件缺少非空字符串 name');
  }
  for (const fnName of ['raycast', 'applyOriginShift', 'dispose']) {
    if (typeof plugin[fnName] !== 'function') {
      errors.push(`Rapier 插件缺少必须方法 ${fnName}()`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * 创建 FTEngine 正式统一物理世界（合流 UnifiedSceneSpatialIndex 动静双宽相，零重复 8m 网格）。
 */
export function createPhysicsWorld(options = {}) {
  const ownsSpatialIndex = !options.spatialIndex;
  const spatialIndex = options.spatialIndex || createUnifiedSceneSpatialIndex(options.spatialIndexOptions || {});
  const layerMatrix = options.layerMatrix || createCollisionLayerMatrix(options.layerMatrixOptions);
  const materialRegistry = options.materialRegistry || createPhysicsMaterialRegistry();
  const clock = options.clock || createFixedTimestepClock(options.clockOptions);

  const staticColliders = new Map(); // id -> { id, kind: 'shape'|'blas', shape?, blas?, aabb, layer, layerMask, materialId, userData }
  const dynamicBodies = new Map();   // id -> { id, shape, velocity, aabb, layer, layerMask, materialId, userData }
  const subsystems = new Map();      // name -> { name, instance, owned, order }
  const staticIdByTlasIndex = [];
  let staticTlasDirty = false;
  let staticTlasRebuildCount = 0;

  let rapierPlugin = null;
  let disposed = false;
  let totalOriginShiftX = 0;
  let totalOriginShiftY = 0;
  let totalOriginShiftZ = 0;

  if (options.rapierPlugin) {
    attachRapierPlugin(options.rapierPlugin);
  }

  function ensureNotDisposed() {
    if (disposed) throw new Error('PhysicsWorld 已销毁，不可继续调用');
  }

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
        id: rec.id,
        itemIndex: idx,
        min: { x: b.min.x, y: b.min.y, z: b.min.z },
        max: { x: b.max.x, y: b.max.y, z: b.max.z },
        layerMask: rec.layerMask,
      });
    }

    if (items.length === 0) {
      spatialIndex.unregisterStaticChunk(STATIC_TLAS_CHUNK_KEY);
    } else {
      spatialIndex.registerStaticChunk(STATIC_TLAS_CHUNK_KEY, items, { isExteriorChunk: true });
    }
    staticTlasRebuildCount += 1;
  }

  function syncDynamicToSpatialGrid(rec) {
    const aabb = computeWorldAabbForShape(rec.shape);
    rec.aabb = aabb;
    const cx = (aabb.min.x + aabb.max.x) * 0.5;
    const cy = (aabb.min.y + aabb.max.y) * 0.5;
    const cz = (aabb.min.z + aabb.max.z) * 0.5;
    const radius = Math.max(
      0.15,
      Math.hypot(aabb.max.x - aabb.min.x, aabb.max.y - aabb.min.y, aabb.max.z - aabb.min.z) * 0.5
    );
    spatialIndex.upsertDynamicEntity({
      id: rec.id,
      x: cx,
      y: cy,
      z: cz,
      radius,
      categories: SPATIAL_ENTITY_CATEGORIES.PHYSICS,
      userData: rec,
    });
  }

  function attachRapierPlugin(plugin) {
    ensureNotDisposed();
    const check = validateRapierPluginAdapter(plugin);
    if (!check.valid) {
      throw new Error(`非法 Rapier 插件：${check.errors.join('；')}`);
    }
    rapierPlugin = plugin;
    return { attached: true, backend: `rapier:${plugin.name}` };
  }

  function detachRapierPlugin() {
    if (rapierPlugin && typeof rapierPlugin.dispose === 'function') {
      rapierPlugin.dispose();
    }
    rapierPlugin = null;
    return { detached: true, backend: 'pure-js-unified-spatial' };
  }

  function attachPlugin(plugin) {
    return attachRapierPlugin(plugin);
  }

  function detachPlugin() {
    return detachRapierPlugin();
  }

  function getAttachedPlugin() {
    return rapierPlugin;
  }

  function addStaticCollider({
    id,
    shape,
    layer = COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.CAMERA_COLLISION,
    layerMask = undefined,
    materialId = 'concrete',
    userData = null,
  }) {
    ensureNotDisposed();
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('addStaticCollider 需要非空字符串 id');
    }
    if (!shape || !Object.values(SHAPE_TYPES).includes(shape.type)) {
      throw new Error(`addStaticCollider 收到非法 shape: ${String(shape?.type)}`);
    }
    const cleanId = id.trim();
    const aabb = computeWorldAabbForShape(shape);
    const resolvedMask = (layerMask !== undefined ? layerMask : layer) >>> 0;
    const record = {
      id: cleanId,
      kind: 'shape',
      shape,
      blas: null,
      aabb,
      layer: resolvedMask,
      layerMask: resolvedMask,
      materialId: String(materialId || 'concrete'),
      userData,
    };
    staticColliders.set(cleanId, record);
    staticTlasDirty = true;
    return record;
  }

  /**
   * 注册静态复杂三角网格（32B BLAS TriangleFlatBvh），自动挂入 TLAS Flat BVH 宽相！
   */
  function addStaticTriangleMesh({
    id,
    positions = null,
    indices = null,
    blas = null,
    layer = COLLISION_LAYERS.STATIC_WORLD | COLLISION_LAYERS.CAMERA_COLLISION,
    layerMask = undefined,
    materialId = 'concrete',
    maxLeafSize = 4,
    userData = null,
  }) {
    ensureNotDisposed();
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('addStaticTriangleMesh 需要非空字符串 id');
    }
    const cleanId = id.trim();
    const blasInstance = blas || buildTriangleFlatBvh(positions, indices, { meshId: cleanId, maxLeafSize });
    const aabb = aabbFromWorldBounds(blasInstance.getWorldBounds());
    const resolvedMask = (layerMask !== undefined ? layerMask : layer) >>> 0;
    const record = {
      id: cleanId,
      kind: 'blas',
      shape: null,
      blas: blasInstance,
      aabb,
      layer: resolvedMask,
      layerMask: resolvedMask,
      materialId: String(materialId || 'concrete'),
      userData,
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

  function addDynamicBody({
    id,
    shape,
    velocity = { x: 0, y: 0, z: 0 },
    layer = COLLISION_LAYERS.CHARACTER,
    layerMask = undefined,
    materialId = 'default',
    userData = null,
  }) {
    ensureNotDisposed();
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('addDynamicBody 需要非空字符串 id');
    }
    const cleanId = id.trim();
    const resolvedMask = (layerMask !== undefined ? layerMask : layer) >>> 0;
    const record = {
      id: cleanId,
      kind: 'shape',
      shape,
      blas: null,
      aabb: computeWorldAabbForShape(shape),
      velocity: {
        x: sanitizeFinite(velocity.x, 0),
        y: sanitizeFinite(velocity.y, 0),
        z: sanitizeFinite(velocity.z, 0),
      },
      layer: resolvedMask,
      layerMask: resolvedMask,
      materialId: String(materialId || 'default'),
      userData,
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

    // 1. 静态宽相：经 UnifiedSceneSpatialIndex 32B TLAS Flat BVH 剪枝
    const broadRes = spatialIndex.queryPhysicsBroadphase(
      { min: queryAabb.min, max: queryAabb.max },
      { layerMask: mask }
    );

    const seenStatic = new Set();
    for (let i = 0; i < broadRes.staticHits.length; i += 1) {
      const h = broadRes.staticHits[i];
      if (h.chunkKey !== STATIC_TLAS_CHUNK_KEY) continue;
      const recId = h.id || staticIdByTlasIndex[h.index];
      if (!recId || recId === excludeId || seenStatic.has(recId)) continue;
      seenStatic.add(recId);
      const rec = staticColliders.get(recId);
      if (rec && ((rec.layerMask & mask) >>> 0) !== 0) {
        list.push(rec);
      }
    }

    // 2. 动态宽相：经 UnifiedSceneSpatialIndex 4m/16m/64m 三层空间网格 O(1) 查询
    if (includeDynamic) {
      for (let i = 0; i < broadRes.dynamicHits.length; i += 1) {
        const dHit = broadRes.dynamicHits[i];
        const rec = dynamicBodies.get(dHit.id);
        if (!rec || rec.id === excludeId) continue;
        if (((rec.layerMask & mask) >>> 0) === 0) continue;
        if (aabbIntersectsAabb(rec.aabb, queryAabb)) {
          list.push(rec);
        }
      }
    }

    return list;
  }

  function queryCandidateStaticObstaclesForSweep(movingShape, velocityVec, dt, layerMask = COLLISION_LAYERS.ALL) {
    const startAabb = computeWorldAabbForShape(movingShape);
    const endShape = translateShape(
      movingShape,
      velocityVec.x * dt,
      velocityVec.y * dt,
      velocityVec.z * dt
    );
    const endAabb = computeWorldAabbForShape(endShape);
    const sweepAabb = createAabbShape(
      {
        x: Math.min(startAabb.min.x, endAabb.min.x) - 0.1,
        y: Math.min(startAabb.min.y, endAabb.min.y) - 0.1,
        z: Math.min(startAabb.min.z, endAabb.min.z) - 0.1,
      },
      {
        x: Math.max(startAabb.max.x, endAabb.max.x) + 0.1,
        y: Math.max(startAabb.max.y, endAabb.max.y) + 0.1,
        z: Math.max(startAabb.max.z, endAabb.max.z) + 0.1,
      }
    );
    return collectCandidatesForAabb(sweepAabb, layerMask, false).filter((r) => r.kind === 'shape');
  }

  function moveAndSlideCapsuleCcd(capsuleShape, velocityVec, deltaSeconds, options = {}) {
    ensureNotDisposed();
    const mask = options.layerMask ?? COLLISION_LAYERS.ALL;
    const candidates = queryCandidateStaticObstaclesForSweep(capsuleShape, velocityVec, deltaSeconds, mask);
    return moveAndSlideContinuous(capsuleShape, velocityVec, deltaSeconds, candidates, options);
  }

  function moveAndSlideObbCcd(obbShape, velocityVec, deltaSeconds, options = {}) {
    ensureNotDisposed();
    const mask = options.layerMask ?? COLLISION_LAYERS.ALL;
    const candidates = queryCandidateStaticObstaclesForSweep(obbShape, velocityVec, deltaSeconds, mask);
    return moveAndSlideContinuous(obbShape, velocityVec, deltaSeconds, candidates, options);
  }

  /**
   * 统一刚体（Capsule / OBB / AABB）连续防穿墙推进（向后兼容既有 physics-kit API）。
   */
  function moveAndSlideBodyCcd(bodyShape, velocityVec, deltaSeconds, options = {}) {
    ensureNotDisposed();
    const mask = options.layerMask ?? COLLISION_LAYERS.ALL;
    const candidates = queryCandidateStaticObstaclesForSweep(bodyShape, velocityVec, deltaSeconds, mask);
    return moveAndSlideContinuous(bodyShape, velocityVec, deltaSeconds, candidates, options);
  }

  function raycast(origin, direction, maxDistance = 500, options = {}) {
    ensureNotDisposed();
    const o = toVec3(origin);
    const d = normalize3(toVec3(direction), { x: 0, y: 0, z: -1 });
    if (rapierPlugin && options.preferPlugin !== false) {
      const pluginHit = rapierPlugin.raycast(o, d, maxDistance, options);
      if (pluginHit) return pluginHit;
    }

    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const includeDynamic = Boolean(options.includeDynamic);
    const end = add3(o, scale3(d, maxDistance));
    const rayAabb = createAabbShape(
      { x: Math.min(o.x, end.x) - 0.05, y: Math.min(o.y, end.y) - 0.05, z: Math.min(o.z, end.z) - 0.05 },
      { x: Math.max(o.x, end.x) + 0.05, y: Math.max(o.y, end.y) + 0.05, z: Math.max(o.z, end.z) + 0.05 }
    );
    const candidates = collectCandidatesForAabb(rayAabb, mask, includeDynamic, options.excludeId || null);

    const ray = createRay({ origin: o, direction: d, maxDistance });
    let closest = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const rec = candidates[i];
      const hit = rec.kind === 'blas'
        ? rec.blas.raycast(o, d, closest ? closest.distance : maxDistance)
        : intersectRayShape(ray, rec.shape);
      if (hit && (!closest || hit.distance < closest.distance)) {
        closest = {
          ...hit,
          id: rec.id,
          colliderId: rec.id,
          obstacleId: rec.id,
          layer: rec.layerMask,
          materialId: rec.materialId,
          material: materialRegistry.getMaterial(rec.materialId),
          userData: rec.userData,
        };
      }
    }
    return closest;
  }

  /**
   * 两级 TLAS → BLAS 真连续球体扫掠（SphereCast，专供 CameraSpringArm 与角色检测）。
   */
  function sphereCast(origin, direction, radius = 0.3, maxDistance = 20, options = {}) {
    ensureNotDisposed();
    const o = toVec3(origin);
    const d = normalize3(toVec3(direction), { x: 0, y: 0, z: -1 });
    const r = Math.max(0.01, sanitizeFinite(radius, 0.3));
    const maxD = Math.max(0.001, sanitizeFinite(maxDistance, 20));
    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const includeDynamic = Boolean(options.includeDynamic);

    const end = add3(o, scale3(d, maxD));
    const sweepAabb = createAabbShape(
      {
        x: Math.min(o.x, end.x) - r - 0.05,
        y: Math.min(o.y, end.y) - r - 0.05,
        z: Math.min(o.z, end.z) - r - 0.05,
      },
      {
        x: Math.max(o.x, end.x) + r + 0.05,
        y: Math.max(o.y, end.y) + r + 0.05,
        z: Math.max(o.z, end.z) + r + 0.05,
      }
    );

    const candidates = collectCandidatesForAabb(sweepAabb, mask, includeDynamic, options.excludeId || null);
    const hit = sphereCastObstacles(o, d, r, maxD, candidates);
    if (!hit) return null;
    return {
      ...hit,
      colliderId: hit.obstacleId,
      material: materialRegistry.getMaterial(hit.materialId),
    };
  }

  /**
   * 多目标球体扫掠（返回所有命中的实体列表，专供 CameraOcclusionDitherController 识别路径上全部小障碍物）。
   */
  function sphereCastAll(origin, direction, radius = 0.2, maxDistance = 20, options = {}) {
    ensureNotDisposed();
    const o = toVec3(origin);
    const d = normalize3(toVec3(direction), { x: 0, y: 0, z: -1 });
    const r = Math.max(0.01, sanitizeFinite(radius, 0.2));
    const maxD = Math.max(0.001, sanitizeFinite(maxDistance, 20));
    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const includeDynamic = options.includeDynamic !== false;

    const end = add3(o, scale3(d, maxD));
    const sweepAabb = createAabbShape(
      {
        x: Math.min(o.x, end.x) - r - 0.05,
        y: Math.min(o.y, end.y) - r - 0.05,
        z: Math.min(o.z, end.z) - r - 0.05,
      },
      {
        x: Math.max(o.x, end.x) + r + 0.05,
        y: Math.max(o.y, end.y) + r + 0.05,
        z: Math.max(o.z, end.z) + r + 0.05,
      }
    );
    const candidates = collectCandidatesForAabb(sweepAabb, mask, includeDynamic, options.excludeId || null);
    const hits = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const rec = candidates[i];
      const h = rec.kind === 'blas'
        ? rec.blas.sphereCast(o, d, r, maxD)
        : sphereCastShape(o, d, r, maxD, rec.shape);
      if (h) {
        hits.push({
          ...h,
          colliderId: rec.id,
          obstacleId: rec.id,
          layer: rec.layerMask,
          materialId: rec.materialId,
          userData: rec.userData,
        });
      }
    }
    hits.sort((a, b) => a.distance - b.distance);
    return hits;
  }

  function capsuleCast(capsuleShape, direction, maxDistance = 10, options = {}) {
    ensureNotDisposed();
    const d = normalize3(toVec3(direction), { x: 0, y: 0, z: -1 });
    const maxD = Math.max(0.001, sanitizeFinite(maxDistance, 10));
    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const candidates = queryCandidateStaticObstaclesForSweep(capsuleShape, d, maxD, mask);
    return capsuleCastObstacles(capsuleShape, d, maxD, candidates, options);
  }

  function overlapSphere(center, radius, options = {}) {
    ensureNotDisposed();
    const c = toVec3(center);
    const r = Math.max(0.01, sanitizeFinite(radius, 0.3));
    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const includeDynamic = options.includeDynamic !== false;
    const queryAabb = createAabbShape(
      { x: c.x - r - 0.02, y: c.y - r - 0.02, z: c.z - r - 0.02 },
      { x: c.x + r + 0.02, y: c.y + r + 0.02, z: c.z + r + 0.02 }
    );
    const candidates = collectCandidatesForAabb(queryAabb, mask, includeDynamic, options.excludeId || null);
    return overlapSphereObstacles(c, r, candidates);
  }

  function overlapBox(boxShape, options = {}) {
    ensureNotDisposed();
    const aabb = computeWorldAabbForShape(boxShape);
    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const includeDynamic = options.includeDynamic !== false;
    const candidates = collectCandidatesForAabb(aabb, mask, includeDynamic, options.excludeId || null);
    return overlapBoxObstacles(boxShape, candidates);
  }

  function closestPoint(point, maxRadius = 10, options = {}) {
    ensureNotDisposed();
    const p = toVec3(point);
    const r = Math.max(0.05, sanitizeFinite(maxRadius, 10));
    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const includeDynamic = options.includeDynamic !== false;
    const queryAabb = createAabbShape(
      { x: p.x - r, y: p.y - r, z: p.z - r },
      { x: p.x + r, y: p.y + r, z: p.z + r }
    );
    const candidates = collectCandidatesForAabb(queryAabb, mask, includeDynamic, options.excludeId || null);
    return closestPointOnObstacles(p, r, candidates);
  }

  function sweepProjectile(origin, velocityVec, deltaSeconds, options = {}) {
    ensureNotDisposed();
    const o = toVec3(origin);
    const v = toVec3(velocityVec);
    const mask = (options.layerMask ?? COLLISION_LAYERS.ALL) >>> 0;
    const end = add3(o, scale3(v, Math.max(0, Number(deltaSeconds) || 0)));
    const aabb = createAabbShape(
      { x: Math.min(o.x, end.x) - 0.1, y: Math.min(o.y, end.y) - 0.1, z: Math.min(o.z, end.z) - 0.1 },
      { x: Math.max(o.x, end.x) + 0.1, y: Math.max(o.y, end.y) + 0.1, z: Math.max(o.z, end.z) + 0.1 }
    );
    const candidates = collectCandidatesForAabb(aabb, mask, options.includeDynamic !== false);
    const shapeTargets = candidates.filter((c) => c.kind === 'shape');
    return sweepProjectileRayCcd(o, v, deltaSeconds, shapeTargets, options);
  }

  function stepDynamicBodyCcd(bodyId, deltaSeconds, options = {}) {
    ensureNotDisposed();
    const rec = dynamicBodies.get(bodyId);
    if (!rec) {
      throw new Error(`stepDynamicBodyCcd 未找到动态体: ${bodyId}`);
    }
    const mask = options.layerMask ?? COLLISION_LAYERS.ALL;
    const candidates = queryCandidateStaticObstaclesForSweep(rec.shape, rec.velocity, deltaSeconds, mask);
    const res = moveAndSlideContinuous(rec.shape, rec.velocity, deltaSeconds, candidates, options);
    rec.shape = res.shape;
    rec.velocity = res.velocity;
    syncDynamicToSpatialGrid(rec);
    return res;
  }

  function registerSubsystem(name, instance, regOptions = {}) {
    ensureNotDisposed();
    if (typeof name !== 'string' || !name.trim()) {
      throw new Error('registerSubsystem 需要非空字符串 name');
    }
    if (!instance || typeof instance !== 'object') {
      throw new Error(`registerSubsystem(${name}) 需要非空子系统对象`);
    }
    const cleanName = name.trim();
    const entry = {
      name: cleanName,
      instance,
      owned: Boolean(regOptions.owned),
      order: sanitizeFinite(regOptions.order, subsystems.size),
    };
    subsystems.set(cleanName, entry);
    return entry;
  }

  function unregisterSubsystem(name) {
    ensureNotDisposed();
    return subsystems.delete(name);
  }

  function getSubsystem(name) {
    return subsystems.get(name)?.instance || null;
  }

  function stepFixed(frameDeltaSeconds, onFixedStep = null) {
    ensureNotDisposed();
    return clock.step(frameDeltaSeconds, onFixedStep);
  }

  /**
   * 固定步长统一编排所有已注册 Phase H2 物理子系统（力场 -> XPBD 粒子/布料/柔体 -> 物理动画）。
   */
  function stepAll(frameDeltaSeconds, stepOptions = {}) {
    ensureNotDisposed();
    const ordered = Array.from(subsystems.values()).sort((a, b) => a.order - b.order);
    let lastSubsystemResult = {};
    const clockResult = clock.step(frameDeltaSeconds, (fixedDt, stepIndex) => {
      const stepContext = { ...stepOptions, fixedDt, stepIndex };
      for (let i = 0; i < ordered.length; i += 1) {
        const { name, instance } = ordered[i];
        if (typeof instance.step === 'function') {
          lastSubsystemResult[name] = instance.step(fixedDt, stepContext);
        } else if (typeof instance.update === 'function') {
          lastSubsystemResult[name] = instance.update(fixedDt, stepContext);
        }
      }
      if (rapierPlugin && typeof rapierPlugin.step === 'function') {
        lastSubsystemResult.__plugin = rapierPlugin.step(fixedDt);
      }
      if (typeof stepOptions.onFixedStep === 'function') {
        stepOptions.onFixedStep(fixedDt, stepIndex, lastSubsystemResult);
      }
    });
    return {
      ...clockResult,
      subsystemCount: ordered.length,
      subsystems: lastSubsystemResult,
    };
  }

  /**
   * 100m 整格大世界原点漂移同步（TLAS + BLAS + 动态 3 层网格全链路零误差）。
   */
  function applyOriginShift(dx, dy, dz) {
    ensureNotDisposed();
    const ox = sanitizeFinite(dx, 0);
    const oy = sanitizeFinite(dy, 0);
    const oz = sanitizeFinite(dz, 0);
    if (ox === 0 && oy === 0 && oz === 0) return;

    totalOriginShiftX += ox;
    totalOriginShiftY += oy;
    totalOriginShiftZ += oz;

    for (const rec of staticColliders.values()) {
      if (rec.kind === 'blas') {
        rec.blas.applyOriginShift(ox, oy, oz);
        rec.aabb = aabbFromWorldBounds(rec.blas.getWorldBounds());
      } else {
        rec.shape = translateShape(rec.shape, ox, oy, oz);
        rec.aabb = computeWorldAabbForShape(rec.shape);
      }
    }

    for (const rec of dynamicBodies.values()) {
      rec.shape = translateShape(rec.shape, ox, oy, oz);
      rec.aabb = computeWorldAabbForShape(rec.shape);
    }

    if (ownsSpatialIndex) {
      spatialIndex.applyOriginShift(ox, oy, oz);
    } else {
      staticTlasDirty = true;
    }

    if (rapierPlugin) {
      rapierPlugin.applyOriginShift(ox, oy, oz);
    }

    for (const entry of subsystems.values()) {
      if (typeof entry.instance.applyOriginShift === 'function') {
        entry.instance.applyOriginShift(ox, oy, oz);
      }
    }
  }

  function getStats() {
    ensureStaticTlasReady();
    let blasCount = 0;
    let blasTriangles = 0;
    for (const rec of staticColliders.values()) {
      if (rec.kind === 'blas') {
        blasCount += 1;
        blasTriangles += rec.blas.triangleCount;
      }
    }
    return {
      backend: rapierPlugin ? `rapier:${rapierPlugin.name}` : 'pure-js-unified-spatial',
      broadphaseMode: 'UnifiedSceneSpatialIndex(TLAS_FlatBVH+MultiScaleGrid_4m_16m_64m)',
      broadphase: {
        mode: 'UnifiedSceneSpatialIndex',
        activeCellCount: staticColliders.size + dynamicBodies.size,
      },
      legacyDuplicateGridRetired: true,
      staticCount: staticColliders.size,
      staticBlasMeshCount: blasCount,
      staticBlasTriangleCount: blasTriangles,
      staticTlasRebuildCount,
      dynamicCount: dynamicBodies.size,
      registeredSubsystems: Array.from(subsystems.keys()),
      totalOriginShift: [totalOriginShiftX, totalOriginShiftY, totalOriginShiftZ],
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    detachRapierPlugin();
    for (const id of dynamicBodies.keys()) {
      spatialIndex.removeDynamicEntity(id);
    }
    spatialIndex.unregisterStaticChunk(STATIC_TLAS_CHUNK_KEY);
    for (const entry of subsystems.values()) {
      if (entry.owned && typeof entry.instance.dispose === 'function') {
        entry.instance.dispose();
      }
    }
    subsystems.clear();
    staticColliders.clear();
    dynamicBodies.clear();
    staticIdByTlasIndex.length = 0;
    disposed = true;
  }

  return {
    spatialIndex,
    layerMatrix,
    materialRegistry,
    clock,
    attachRapierPlugin,
    detachRapierPlugin,
    attachPlugin,
    detachPlugin,
    getAttachedPlugin,
    registerSubsystem,
    unregisterSubsystem,
    getSubsystem,
    addStaticCollider,
    addStaticTriangleMesh,
    getStaticCollider: (id) => staticColliders.get(id) || null,
    listStaticColliders: () => Array.from(staticColliders.values()),
    removeStaticCollider,
    addDynamicBody,
    listDynamicBodies: () => Array.from(dynamicBodies.values()),
    removeDynamicBody,
    moveAndSlideCapsuleCcd,
    moveAndSlideObbCcd,
    moveAndSlideBodyCcd,
    stepDynamicBodyCcd,
    raycast,
    sphereCast,
    sphereCastAll,
    capsuleCast,
    overlapSphere,
    overlapBox,
    closestPoint,
    sweepProjectile,
    stepFixed,
    stepAll,
    applyOriginShift,
    getStats,
    getDiagnostics: getStats,
    dispose,
  };
}

// 向后兼容别名：无缝承接既有 W4 physics-kit/createPhysicsWorldAdapter 调用。
export function createPhysicsWorldAdapter(options = {}) { return createPhysicsWorld(options); }
