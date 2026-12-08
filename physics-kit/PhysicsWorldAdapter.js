// PhysicsWorldAdapter.js — 轻量纯 JS 物理世界门面（静态/动态体管理 + 宽相空间网格 + 100m 整格漂移 + 可选 Rapier WASM 插件挂载口）。
// 职责：
//   1. 统一管理静态建筑/护栏/薄墙（AABB / OBB / Capsule）与动态载具/角色实体，自动维护 SpatialHashGrid 宽相加速。
//   2. 对外提供 moveAndSlideCapsuleCcd / moveAndSlideObbCcd / raycast / sweepProjectile 统一高速 CCD 接口。
//   3. 原生支持 applyOriginShift(dx, dy, dz) 100m 整格漂移不变性，与 FTCommonTools/world-streaming 严丝合缝。
//   4. 预留可选 Rapier WASM 插件挂载口（attachRapierPlugin），默认零外部依赖纯 JS 即可 100% 满血运行。

import {
  SHAPE_TYPES,
  add3,
  computeWorldAabbForShape,
  createAabbShape,
  createRay,
  createSpatialHashGrid,
  intersectRayShape,
  scale3,
  translateShape,
} from './CollisionShapes.js';
import {
  moveAndSlideContinuous,
  sweepProjectileRayCcd,
} from './ContinuousCollisionSweeper.js';

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 校验外部可选 Rapier WASM 适配插件是否满足最小契约。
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
 * 创建轻量纯 JS 物理世界（可选挂接 Rapier WASM 增强后端）。
 * @param {{ spatialCellSizeMeters?: number, rapierPlugin?: object }} [options]
 */
export function createPhysicsWorldAdapter(options = {}) {
  const broadphase = createSpatialHashGrid(options.spatialCellSizeMeters ?? 8.0);
  const staticColliders = new Map(); // id -> { id, shape, aabb, layerMask, userData }
  const dynamicBodies = new Map();   // id -> { id, shape, velocity, layerMask, userData }
  let rapierPlugin = null;
  let disposed = false;

  if (options.rapierPlugin) {
    attachRapierPlugin(options.rapierPlugin);
  }

  function ensureNotDisposed() {
    if (disposed) throw new Error('PhysicsWorldAdapter 已销毁，不可继续调用');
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
  }

  function addStaticCollider({ id, shape, layerMask = 0xffffffff, userData = null }) {
    ensureNotDisposed();
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('addStaticCollider 需要非空字符串 id');
    }
    if (!shape || !Object.values(SHAPE_TYPES).includes(shape.type)) {
      throw new Error(`addStaticCollider 收到非法 shape: ${String(shape?.type)}`);
    }
    const cleanId = id.trim();
    const aabb = computeWorldAabbForShape(shape);
    const record = { id: cleanId, shape, aabb, layerMask: layerMask >>> 0, userData };
    staticColliders.set(cleanId, record);
    broadphase.upsert(cleanId, aabb);
    return record;
  }

  function removeStaticCollider(id) {
    ensureNotDisposed();
    broadphase.remove(id);
    return staticColliders.delete(id);
  }

  function addDynamicBody({ id, shape, velocity = { x: 0, y: 0, z: 0 }, layerMask = 0xffffffff, userData = null }) {
    ensureNotDisposed();
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('addDynamicBody 需要非空字符串 id');
    }
    const cleanId = id.trim();
    const record = {
      id: cleanId,
      shape,
      velocity: {
        x: sanitizeFinite(velocity.x, 0),
        y: sanitizeFinite(velocity.y, 0),
        z: sanitizeFinite(velocity.z, 0),
      },
      layerMask: layerMask >>> 0,
      userData,
    };
    dynamicBodies.set(cleanId, record);
    return record;
  }

  function removeDynamicBody(id) {
    ensureNotDisposed();
    return dynamicBodies.delete(id);
  }

  function queryCandidateStaticObstaclesForSweep(movingShape, velocityVec, dt, layerMask = 0xffffffff) {
    const startAabb = computeWorldAabbForShape(movingShape);
    const endShape = translateShape(
      movingShape,
      velocityVec.x * dt,
      velocityVec.y * dt,
      velocityVec.z * dt
    );
    const endAabb = computeWorldAabbForShape(endShape);
    const sweptAabb = createAabbShape(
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

    const candidateIds = broadphase.queryAabb(sweptAabb);
    const list = [];
    for (const cid of candidateIds) {
      const rec = staticColliders.get(cid);
      if (rec && (rec.layerMask & layerMask) !== 0) {
        list.push(rec);
      }
    }
    return list;
  }

  /**
   * 胶囊体/OBB 高速子步连续移动并贴墙滑行（自动利用宽相空间网格过滤候选静态体）。
   */
  function moveAndSlideBodyCcd(movingShape, velocityVec, deltaSeconds, optionsMove = {}) {
    ensureNotDisposed();
    const dt = Math.max(0, sanitizeFinite(deltaSeconds, 1 / 60));
    const layerMask = (optionsMove.layerMask ?? 0xffffffff) >>> 0;
    const candidates = queryCandidateStaticObstaclesForSweep(movingShape, velocityVec, dt, layerMask);
    return moveAndSlideContinuous(movingShape, velocityVec, dt, candidates, optionsMove);
  }

  /**
   * 推进已登记的动态体一帧高速 CCD 移动，自动回写最新 shape 与 velocity。
   */
  function stepDynamicBodyCcd(bodyId, deltaSeconds, optionsMove = {}) {
    ensureNotDisposed();
    const body = dynamicBodies.get(bodyId);
    if (!body) throw new Error(`未找到动态物理体: ${String(bodyId)}`);
    const res = moveAndSlideBodyCcd(body.shape, body.velocity, deltaSeconds, {
      ...optionsMove,
      layerMask: optionsMove.layerMask ?? body.layerMask,
    });
    body.shape = res.shape;
    body.velocity = res.velocity;
    return res;
  }

  /**
   * 世界空间射线检测（优先委派可选 Rapier 插件，默认走宽相空间网格 + 精确解析求交）。
   */
  function raycast(origin, direction, maxDistance = 1000, optionsRay = {}) {
    ensureNotDisposed();
    const ray = createRay({ origin, direction, maxDistance });
    if (rapierPlugin) {
      return rapierPlugin.raycast(ray, optionsRay);
    }

    const layerMask = (optionsRay.layerMask ?? 0xffffffff) >>> 0;
    const includeDynamic = Boolean(optionsRay.includeDynamic);
    const candidateIds = broadphase.queryRay(ray);

    let best = null;
    for (const cid of candidateIds) {
      const rec = staticColliders.get(cid);
      if (!rec || (rec.layerMask & layerMask) === 0) continue;
      const hit = intersectRayShape(ray, rec.shape);
      if (hit.hit && (!best || hit.distance < best.distance)) {
        best = { ...hit, id: rec.id, isDynamic: false, userData: rec.userData };
      }
    }

    if (includeDynamic) {
      for (const body of dynamicBodies.values()) {
        if ((body.layerMask & layerMask) === 0) continue;
        const hit = intersectRayShape(ray, body.shape);
        if (hit.hit && (!best || hit.distance < best.distance)) {
          best = { ...hit, id: body.id, isDynamic: true, userData: body.userData };
        }
      }
    }

    return best || { hit: false };
  }

  /**
   * 高速弹丸/AP 穿甲弹连续防隧穿扫掠（自动宽相过滤 + 跳弹法线反射角与等效斜甲输出）。
   */
  function sweepProjectile(origin, velocityVec, deltaSeconds, optionsProj = {}) {
    ensureNotDisposed();
    const dt = Math.max(0, sanitizeFinite(deltaSeconds, 1 / 60));
    const layerMask = (optionsProj.layerMask ?? 0xffffffff) >>> 0;
    const endPt = add3(origin, scale3(velocityVec, dt));
    const rayBox = createAabbShape(
      {
        x: Math.min(origin.x, endPt.x) - 0.1,
        y: Math.min(origin.y, endPt.y) - 0.1,
        z: Math.min(origin.z, endPt.z) - 0.1,
      },
      {
        x: Math.max(origin.x, endPt.x) + 0.1,
        y: Math.max(origin.y, endPt.y) + 0.1,
        z: Math.max(origin.z, endPt.z) + 0.1,
      }
    );

    const targets = [];
    for (const cid of broadphase.queryAabb(rayBox)) {
      const rec = staticColliders.get(cid);
      if (rec && (rec.layerMask & layerMask) !== 0) targets.push(rec);
    }
    if (optionsProj.includeDynamic !== false) {
      for (const body of dynamicBodies.values()) {
        if ((body.layerMask & layerMask) !== 0) targets.push(body);
      }
    }

    return sweepProjectileRayCcd(origin, velocityVec, dt, targets, optionsProj);
  }

  /**
   * 同步 world-streaming 100m 整格原点漂移：平移全部静态体、动态体、宽相空间网格与可选 Rapier 插件。
   */
  function applyOriginShift(deltaX, deltaY = 0, deltaZ = 0) {
    ensureNotDisposed();
    const dx = sanitizeFinite(deltaX, 0);
    const dy = sanitizeFinite(deltaY, 0);
    const dz = sanitizeFinite(deltaZ, 0);
    if (dx === 0 && dy === 0 && dz === 0) return;

    for (const rec of staticColliders.values()) {
      rec.shape = translateShape(rec.shape, dx, dy, dz);
      rec.aabb = computeWorldAabbForShape(rec.shape);
    }
    for (const body of dynamicBodies.values()) {
      body.shape = translateShape(body.shape, dx, dy, dz);
    }
    broadphase.applyOriginShift(dx, dy, dz);
    if (rapierPlugin) {
      rapierPlugin.applyOriginShift(dx, dy, dz);
    }
  }

  function getStats() {
    return {
      backend: rapierPlugin ? `rapier:${rapierPlugin.name}` : 'pure-js-ccd',
      staticColliderCount: staticColliders.size,
      dynamicBodyCount: dynamicBodies.size,
      broadphase: broadphase.getStats(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    detachRapierPlugin();
    staticColliders.clear();
    dynamicBodies.clear();
    broadphase.clear();
  }

  return {
    addStaticCollider,
    removeStaticCollider,
    addDynamicBody,
    removeDynamicBody,
    moveAndSlideBodyCcd,
    stepDynamicBodyCcd,
    raycast,
    sweepProjectile,
    applyOriginShift,
    attachRapierPlugin,
    detachRapierPlugin,
    getStats,
    dispose,
  };
}
