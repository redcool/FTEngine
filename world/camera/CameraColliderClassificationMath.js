// CameraColliderClassificationMath.js — 4.1 实墙 vs 4.2 细小物分流与球体脱困纯算法子单元（FTEngine v0.5.1.0 · <= 180L）。
// 严守 SPEC-ENG-KISS-001：零 DOM、零 Three.js、零 GC 预分配，独立无头可测。

import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';

export const THIN_PROP_MAX_THICKNESS_METERS = 0.30;

/**
 * 判定命中碰撞体属于 4.1 大型实墙（阻塞相机外球体）还是 4.2 细小物（仅屏门透明不缩臂）。
 * 规则：
 *   1. userData.isStructuralWall === true（如 RPG 0.36m 外墙）严格归 4.1 collision；
 *   2. userData.cameraRole === 'dither' / isThinProp === true 或仅位于 CAMERA_DITHER 层归 4.2 dither；
 *   3. 未标 isStructuralWall 的细柱/细栏杆（双水平向 <= 0.30m，或高 <= 0.30m 且单水平向 <= 0.30m）自动归 4.2 dither。
 */
export function classifyCameraColliderRole(colliderRecord, hitRecord = null) {
  const userData = colliderRecord?.userData || hitRecord?.userData || null;
  if (
    userData?.isStructuralWall === true ||
    userData?.isDoorHeader === true ||
    userData?.isDoorLintel === true ||
    userData?.isFloor === true ||
    userData?.isRoof === true ||
    userData?.isCeiling === true ||
    userData?.cameraRole === 'collision'
  ) {
    return 'collision';
  }
  if (userData?.cameraRole === 'dither' || userData?.isThinProp === true) {
    return 'dither';
  }
  const layer = ((colliderRecord?.layerMask ?? hitRecord?.layer ?? COLLISION_LAYERS.CAMERA_COLLISION) >>> 0);
  const hasCollision = (layer & COLLISION_LAYERS.CAMERA_COLLISION) !== 0;
  const hasDither = (layer & COLLISION_LAYERS.CAMERA_DITHER) !== 0;
  if (!hasCollision && hasDither) return 'dither';

  const aabb = colliderRecord?.aabb;
  if (aabb && aabb.min && aabb.max) {
    const sx = Math.abs(aabb.max.x - aabb.min.x);
    const sy = Math.abs(aabb.max.y - aabb.min.y);
    const sz = Math.abs(aabb.max.z - aabb.min.z);
    const horizMax = Math.max(sx, sz);
    const horizMin = Math.min(sx, sz);
    if (horizMax <= THIN_PROP_MAX_THICKNESS_METERS) return 'dither';
    if (sy <= THIN_PROP_MAX_THICKNESS_METERS && horizMin <= THIN_PROP_MAX_THICKNESS_METERS) return 'dither';
  }
  return 'collision';
}

/**
 * 对 4.1 大型实墙执行过滤细小物与 t=0 面靠墙反侧墙面的连续球扫。
 */
export function castSolidCameraSphereHit(physicsWorld, collisionMask, origin, dir, radius, maxDist, outSkippedThinIds = null) {
  if (!physicsWorld || maxDist <= 1e-4) return null;
  const hits = typeof physicsWorld.sphereCastAll === 'function'
    ? physicsWorld.sphereCastAll(origin, dir, radius, maxDist, { layerMask: collisionMask, includeDynamic: false })
    : [];
  if (!hits || hits.length === 0) return null;

  const getRec = typeof physicsWorld.getStaticCollider === 'function'
    ? (id) => physicsWorld.getStaticCollider(id)
    : null;

  for (let i = 0; i < hits.length; i += 1) {
    const h = hits[i];
    const rec = getRec ? getRec(h.colliderId) : null;
    if (classifyCameraColliderRole(rec, h) === 'dither') {
      if (outSkippedThinIds && outSkippedThinIds.indexOf(h.colliderId) < 0) {
        outSkippedThinIds.push(h.colliderId);
      }
      continue;
    }
    // 面靠墙 t=0 反侧墙面过滤：法线与臂方向同向说明球体背离墙面离开，绝不反吸附
    if (h.distance <= 0.08 && h.normal) {
      const nd = dir.x * h.normal.x + dir.y * h.normal.y + dir.z * h.normal.z;
      if (nd > 0.05) continue;
    }
    return h;
  }
  return null;
}

/**
 * 终点物理外球体多轮重叠脱困 + 强制视线连通校验（防锐角墙角/斜屋顶穿面，且严禁推出屋顶或墙背）。
 */
export function depenetrateCameraSphereInPlace({
  physicsWorld,
  collisionMask,
  radiusMeters,
  camPos,
  safePivot,
  ceilingLimitY = null,
  groundMinY = null,
  scratchCandidate,
  scratchDir,
}) {
  if (!physicsWorld || typeof physicsWorld.overlapSphere !== 'function') return 0;
  let iterations = 0;
  const getRec = typeof physicsWorld.getStaticCollider === 'function'
    ? (id) => physicsWorld.getStaticCollider(id)
    : null;

  for (let iter = 0; iter < 3; iter += 1) {
    const overlaps = physicsWorld.overlapSphere(camPos, radiusMeters, {
      layerMask: collisionMask,
      includeDynamic: false,
    });
    if (!overlaps || overlaps.length === 0) break;

    let pushX = 0;
    let pushY = 0;
    let pushZ = 0;
    let solidCount = 0;
    for (let i = 0; i < overlaps.length; i += 1) {
      const ov = overlaps[i];
      const rec = getRec ? getRec(ov.colliderId || ov.obstacleId) : null;
      if (classifyCameraColliderRole(rec, ov) === 'dither') continue;
      solidCount += 1;
      const pushLen = ov.depth + 0.005;
      const isHeader = Boolean(rec?.userData?.isDoorHeader || rec?.userData?.isDoorLintel);
      const ny = isHeader && ov.normal.y > 0 ? -Math.abs(ov.normal.y) : ov.normal.y;
      pushX += ov.normal.x * pushLen;
      pushY += ny * pushLen;
      pushZ += ov.normal.z * pushLen;
    }
    if (solidCount === 0) break;
    iterations += 1;

    scratchCandidate.x = camPos.x + pushX;
    let candY = camPos.y + pushY;
    if (ceilingLimitY !== null) candY = Math.min(ceilingLimitY, candY);
    if (groundMinY !== null) candY = Math.max(groundMinY, candY);
    scratchCandidate.y = candY;
    scratchCandidate.z = camPos.z + pushZ;

    let separated = false;
    const sx = scratchCandidate.x - safePivot.x;
    const sy = scratchCandidate.y - safePivot.y;
    const sz = scratchCandidate.z - safePivot.z;
    const segLen = Math.hypot(sx, sy, sz);
    if (segLen > 1e-4) {
      scratchDir.x = sx / segLen;
      scratchDir.y = sy / segLen;
      scratchDir.z = sz / segLen;
      const sightHit = castSolidCameraSphereHit(physicsWorld, collisionMask, safePivot, scratchDir, 0.04, Math.max(0.01, segLen - 0.02), null);
      if (sightHit) separated = true;
    }

    if (!separated) {
      camPos.x = scratchCandidate.x;
      camPos.y = scratchCandidate.y;
      camPos.z = scratchCandidate.z;
    } else {
      const px = safePivot.x - camPos.x;
      const py = safePivot.y - camPos.y;
      const pz = safePivot.z - camPos.z;
      const pLen = Math.hypot(px, py, pz);
      if (pLen > 1e-4) {
        const step = Math.min(0.18, 0.45 * pLen) / pLen;
        camPos.x += px * step;
        camPos.y += py * step;
        camPos.z += pz * step;
        if (ceilingLimitY !== null && camPos.y > ceilingLimitY) camPos.y = ceilingLimitY;
        if (groundMinY !== null && camPos.y < groundMinY) camPos.y = groundMinY;
      }
    }
  }
  return iterations;
}
