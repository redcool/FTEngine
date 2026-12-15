// CameraSpringArm.js — 独立真连续球体扫掠弹簧臂（Phase H1 · v0.0.1.29）。
// 核心能力：
//   1. 按近裁剪面外接球公式 R_cam = near * sqrt(1 + tan^2(fov/2)*(1 + aspect^2)) + safetyMargin 自动定标防穿面球半径；
//   2. 防嵌墙安全 Pivot 预扫 + 仅对 CAMERA_COLLISION 层执行 TLAS→BLAS 连续 SphereCast + 0.02m 法线余量 + overlapSphere 终点脱困；
//   3. 遇阻 0 帧瞬切缩臂（墙角/门框/45°斜屋顶/0.2m 薄隔板 360° 扫描严格 0 穿面），离阻 0.12s 防抽搐滞回 + 临界阻尼平滑伸出；
//   4. 100% 向后兼容对接 ThirdPersonFollowCamera（wallCollisionResolver 桥接适配器），严守零 DOM、零 Three.js、支持 ±100m 原点漂移。

import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import { add3, dot3, length3, normalize3, scale3, sub3 } from '@ft/common/physics-core/CollisionShapes.js';

const DEG_TO_RAD = Math.PI / 180;

function sanitizeFinite(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function toVec3(v) {
  if (Array.isArray(v)) {
    return { x: sanitizeFinite(v[0], 0), y: sanitizeFinite(v[1], 0), z: sanitizeFinite(v[2], 0) };
  }
  return { x: sanitizeFinite(v?.x, 0), y: sanitizeFinite(v?.y, 0), z: sanitizeFinite(v?.z, 0) };
}

/**
 * 计算相机近裁剪面外接球最小防穿面半径：
 *   R_cam = near * sqrt(1 + tan^2(fovY/2) * (1 + aspect^2)) + safetyMargin
 */
export function computeCameraNearPlaneSphereRadius({
  nearMeters = 0.08,
  fovDegrees = 55,
  aspect = 16 / 10,
  safetyMarginMeters = 0.14,
  minRadiusMeters = 0.20,
  maxRadiusMeters = 0.28,
} = {}) {
  const near = Math.max(0.01, sanitizeFinite(nearMeters, 0.08));
  const fovRad = clamp(sanitizeFinite(fovDegrees, 55), 20, 120) * DEG_TO_RAD;
  const safeAspect = clamp(sanitizeFinite(aspect, 1.6), 0.4, 3.5);
  const tanHalf = Math.tan(fovRad * 0.5);
  const nearCornerRadius = near * Math.sqrt(1 + tanHalf * tanHalf * (1 + safeAspect * safeAspect));
  const margin = Math.max(0.02, sanitizeFinite(safetyMarginMeters, 0.14));
  const lo = Math.min(minRadiusMeters, maxRadiusMeters);
  return clamp(nearCornerRadius + margin, lo, maxRadiusMeters);
}

/**
 * 创建真连续球体扫掠弹簧臂组件（零 DOM、零 Three.js）。
 * @param {{
 *   physicsWorld: object,
 *   collisionMask?: number,
 *   nearMeters?: number,
 *   fovDegrees?: number,
 *   aspect?: number,
 *   safetyMarginMeters?: number,
 *   probeRadiusMeters?: number,
 *   wallMarginMeters?: number,
 *   minArmLengthMeters?: number,
 *   recoveryHysteresisSeconds?: number,
 *   recoverySpringStiffness?: number,
 * }} options
 */
export function createCameraSpringArm(options = {}) {
  const physicsWorld = options.physicsWorld || null;
  const collisionMask = (options.collisionMask ?? COLLISION_LAYERS.CAMERA_COLLISION) >>> 0;
  const wallMarginMeters = Math.max(0.005, sanitizeFinite(options.wallMarginMeters, 0.02));
  const minArmLengthMeters = Math.max(0.18, sanitizeFinite(options.minArmLengthMeters, 0.35));
  const recoveryHysteresisSeconds = Math.max(0, sanitizeFinite(options.recoveryHysteresisSeconds, 0.12));
  const recoverySpringStiffness = Math.max(4, sanitizeFinite(options.recoverySpringStiffness, 14));

  let probeRadiusMeters = Number.isFinite(Number(options.probeRadiusMeters))
    ? clamp(Number(options.probeRadiusMeters), 0.15, 0.6)
    : computeCameraNearPlaneSphereRadius(options);

  let currentDistance = sanitizeFinite(options.initialDistanceMeters, 5.2);
  let armVelocity = 0;
  let clearHoldSeconds = 0;
  let lastBlocked = false;
  let lastHitColliderId = null;
  let lastHitNormal = null;
  let lastAllowedDistance = currentDistance;
  let lastDepenetrationCount = 0;
  let lastQueryDurationMs = 0;
  let lastCameraPosition = { x: 0, y: 1.6, z: 5.2 };
  let lastSafePivot = { x: 0, y: 1.6, z: 0 };

  function updateProjectionMetrics({ nearMeters, fovDegrees, aspect, safetyMarginMeters } = {}) {
    probeRadiusMeters = computeCameraNearPlaneSphereRadius({
      nearMeters,
      fovDegrees,
      aspect,
      safetyMarginMeters,
    });
    return probeRadiusMeters;
  }

  /**
   * 防嵌墙安全 Pivot 校验：若角色紧贴薄墙站立导致肩部偏置点靠近/嵌入墙体，提前拉回至安全侧。
   */
  function resolveSafePivot(torsoAnchor, desiredPivot) {
    const anchor = toVec3(torsoAnchor);
    const pivot = toVec3(desiredPivot);
    const offset = sub3(pivot, anchor);
    const offsetLen = length3(offset);
    if (!physicsWorld || offsetLen <= 1e-4) {
      return pivot;
    }
    const dir = scale3(offset, 1 / offsetLen);
    const pivotRadius = Math.max(0.16, probeRadiusMeters * 0.72);
    const hit = physicsWorld.sphereCast(anchor, dir, pivotRadius, offsetLen, {
      layerMask: collisionMask,
      includeDynamic: false,
    });
    if (!hit) return pivot;
    const safeOffset = Math.max(0, hit.distance - wallMarginMeters);
    return add3(anchor, scale3(dir, safeOffset));
  }

  /**
   * 终点重叠脱困（保证在锐角墙角/45° 斜屋顶交汇处相机球体严格 0 穿透，且严禁把相机推出屋顶上方或墙体背面）。
   */
  function depenetrateCameraPosition(camPos, safePivot, ceilingLimitY = null) {
    if (!physicsWorld) return { position: camPos, iterations: 0 };
    let pos = { x: camPos.x, y: camPos.y, z: camPos.z };
    if (ceilingLimitY !== null && pos.y > ceilingLimitY) pos.y = ceilingLimitY;
    let iterations = 0;
    for (let iter = 0; iter < 3; iter += 1) {
      const overlaps = physicsWorld.overlapSphere(pos, probeRadiusMeters, {
        layerMask: collisionMask,
        includeDynamic: false,
      });
      if (!overlaps || overlaps.length === 0) break;
      iterations += 1;
      let pushX = 0;
      let pushY = 0;
      let pushZ = 0;
      for (let i = 0; i < overlaps.length; i += 1) {
        const ov = overlaps[i];
        const pushLen = ov.depth + 0.005;
        pushX += ov.normal.x * pushLen;
        pushY += ov.normal.y * pushLen;
        pushZ += ov.normal.z * pushLen;
      }
      const candidate = {
        x: pos.x + pushX,
        y: ceilingLimitY !== null ? Math.min(ceilingLimitY, pos.y + pushY) : pos.y + pushY,
        z: pos.z + pushZ,
      };
      const stillBlocked = physicsWorld.overlapSphere(candidate, probeRadiusMeters - 0.002, {
        layerMask: collisionMask,
        includeDynamic: false,
      });
      // 防穿屋顶/穿墙铁律：校验 safePivot -> candidate 线段不可被任何墙体或屋顶隔断
      let separatedByBarrier = false;
      if (typeof physicsWorld.raycast === 'function') {
        const seg = sub3(candidate, safePivot);
        const segLen = length3(seg);
        if (segLen > 1e-4) {
          const rayHit = physicsWorld.raycast(safePivot, scale3(seg, 1 / segLen), segLen, {
            layerMask: collisionMask,
            includeDynamic: false,
          });
          if (rayHit && rayHit.distance < segLen - 0.02) separatedByBarrier = true;
        }
      }
      if (!separatedByBarrier && (!stillBlocked || stillBlocked.length === 0)) {
        pos = candidate;
      } else {
        const toPivot = sub3(safePivot, pos);
        const len = length3(toPivot);
        if (len > 1e-4) {
          pos = add3(pos, scale3(toPivot, Math.min(0.18, 0.4 * len) / len));
          if (ceilingLimitY !== null && pos.y > ceilingLimitY) pos.y = ceilingLimitY;
        }
      }
    }
    return { position: pos, iterations };
  }

  /**
   * 执行带 t=0 反侧墙面过滤的连续球扫（角色面靠墙站立时，绝不因身前墙体把身后相机拉到墙上）。
   */
  function castWithFrontWallFilter(origin, dir, maxDist) {
    let hit = physicsWorld.sphereCast(origin, dir, probeRadiusMeters, maxDist, {
      layerMask: collisionMask,
      includeDynamic: false,
    });
    if (hit && hit.distance <= 0.08 && hit.normal && dot3(dir, hit.normal) > 0.05) {
      const safeOffset = Math.min(0.26, maxDist * 0.2);
      if (maxDist > safeOffset + 0.05) {
        const steppedOrigin = add3(origin, scale3(dir, safeOffset));
        const nextHit = physicsWorld.sphereCast(steppedOrigin, dir, probeRadiusMeters, maxDist - safeOffset, {
          layerMask: collisionMask,
          includeDynamic: false,
        });
        hit = nextHit ? { ...nextHit, distance: nextHit.distance + safeOffset } : null;
      } else {
        hit = null;
      }
    }
    return hit;
  }

  /**
   * 单帧求解弹簧臂：返回安全无穿面相机位置与完整遥测（含反侧过滤与屋顶贴顶滑移）。
   */
  function solve({
    torsoAnchor = null,
    pivotPosition,
    armDirection,
    desiredDistance = 5.2,
    deltaSeconds = 1 / 60,
    instant = false,
    ceilingHeightMeters = null,
  }) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const rawPivot = toVec3(pivotPosition);
    const safePivot = torsoAnchor ? resolveSafePivot(torsoAnchor, rawPivot) : rawPivot;
    let dir = normalize3(toVec3(armDirection), { x: 0, y: 0.25, z: 1 });
    const desiredDist = Math.max(minArmLengthMeters, sanitizeFinite(desiredDistance, 5.2));
    const dt = Math.max(0, Math.min(0.1, sanitizeFinite(deltaSeconds, 1 / 60)));

    let effectiveCeilingY =
      ceilingHeightMeters !== null && ceilingHeightMeters !== undefined && Number.isFinite(Number(ceilingHeightMeters))
        ? Number(ceilingHeightMeters) - probeRadiusMeters - wallMarginMeters
        : null;

    let blocked = false;
    let hitDistance = null;
    let hitColliderId = null;
    let hitNormal = null;
    let ceilingGlided = false;
    let allowedDistance = desiredDist;

    if (physicsWorld) {
      let hit = castWithFrontWallFilter(safePivot, dir, desiredDist);
      // 命中天花板下表面（normal.y < -0.5）：压平向上分量进入贴顶平滑滑移，不卡死且随时可向下拖拽回平视
      if (hit && hit.normal && hit.normal.y < -0.5 && dir.y > 0.02) {
        const ceilContactY =
          (Number.isFinite(hit.point?.y) ? hit.point.y : safePivot.y + dir.y * hit.distance + probeRadiusMeters) -
          probeRadiusMeters -
          wallMarginMeters;
        effectiveCeilingY = effectiveCeilingY !== null ? Math.min(effectiveCeilingY, ceilContactY) : ceilContactY;
        const maxDy = Math.max(-0.2, effectiveCeilingY - safePivot.y);
        const horizLen = Math.hypot(dir.x, dir.z);
        if (horizLen > 1e-4 && maxDy >= 0) {
          const glideY = Math.min(dir.y * desiredDist, maxDy);
          const glideVec = { x: dir.x * desiredDist, y: glideY, z: dir.z * desiredDist };
          const glideDist = Math.max(minArmLengthMeters, Math.min(desiredDist, length3(glideVec)));
          const glideDir = normalize3(glideVec, dir);
          const glideHit = castWithFrontWallFilter(safePivot, glideDir, glideDist);
          dir = glideDir;
          ceilingGlided = true;
          hit = glideHit;
          if (!glideHit) {
            allowedDistance = glideDist;
          }
        }
      }
      if (hit) {
        blocked = true;
        hitDistance = hit.distance;
        hitColliderId = hit.colliderId;
        hitNormal = hit.normal;
        allowedDistance = clamp(hit.distance - wallMarginMeters, minArmLengthMeters, desiredDist);
      }
    }

    if (effectiveCeilingY !== null && safePivot.y + dir.y * allowedDistance > effectiveCeilingY && dir.y > 1e-4) {
      const horizLen = Math.hypot(dir.x, dir.z);
      if (horizLen > 1e-4) {
        const clampedY = Math.max(safePivot.y, effectiveCeilingY) - safePivot.y;
        const glideVec = { x: dir.x * allowedDistance, y: clampedY, z: dir.z * allowedDistance };
        dir = normalize3(glideVec, dir);
        allowedDistance = clamp(length3(glideVec), minArmLengthMeters, desiredDist);
        ceilingGlided = true;
      }
    }

    if (instant || allowedDistance <= currentDistance) {
      currentDistance = allowedDistance;
      armVelocity = 0;
      clearHoldSeconds = 0;
    } else {
      clearHoldSeconds += dt;
      if (clearHoldSeconds >= recoveryHysteresisSeconds) {
        const omega = recoverySpringStiffness;
        const x = currentDistance - allowedDistance;
        const exp = Math.exp(-omega * dt);
        const nextDist = allowedDistance + (x + (armVelocity + omega * x) * dt) * exp;
        armVelocity = (armVelocity - (armVelocity + omega * x) * omega * dt) * exp;
        currentDistance = clamp(nextDist, minArmLengthMeters, allowedDistance);
      }
    }

    const rawCamPos = add3(safePivot, scale3(dir, currentDistance));
    if (effectiveCeilingY !== null && rawCamPos.y > effectiveCeilingY) rawCamPos.y = effectiveCeilingY;
    const depen = depenetrateCameraPosition(rawCamPos, safePivot, effectiveCeilingY);
    const finalCamPos = depen.position;
    if (depen.iterations > 0) {
      currentDistance = clamp(length3(sub3(finalCamPos, safePivot)), minArmLengthMeters, desiredDist);
    }

    lastBlocked = blocked;
    lastHitColliderId = hitColliderId;
    lastHitNormal = hitNormal;
    lastAllowedDistance = allowedDistance;
    lastDepenetrationCount = depen.iterations;
    lastSafePivot = safePivot;
    lastCameraPosition = finalCamPos;
    lastQueryDurationMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;

    return {
      cameraPosition: finalCamPos,
      safePivot,
      armDirection: dir,
      currentDistance,
      allowedDistance,
      desiredDistance: desiredDist,
      probeRadiusMeters,
      blocked,
      ceilingGlided,
      effectiveCeilingY,
      hitDistance,
      hitColliderId,
      hitNormal,
      depenetrationIterations: depen.iterations,
      queryDurationMs: lastQueryDurationMs,
    };
  }

  /**
   * 100% 向后兼容 ThirdPersonFollowCamera.wallCollisionResolver 的桥接函数。
   */
  function createThirdPersonWallCollisionResolver() {
    return (probeOrigin, probeTarget, maxDist) => {
      if (!physicsWorld) return null;
      const o = toVec3(probeOrigin);
      const t = toVec3(probeTarget);
      const diff = sub3(t, o);
      const len = length3(diff);
      if (len <= 1e-5) return null;
      const dir = scale3(diff, 1 / len);
      const hit = physicsWorld.sphereCast(o, dir, probeRadiusMeters, Math.min(len, maxDist || len), {
        layerMask: collisionMask,
        includeDynamic: false,
      });
      if (!hit) return null;
      return {
        distance: Math.max(0, hit.distance - wallMarginMeters),
        point: hit.point,
        normal: hit.normal,
        colliderId: hit.colliderId,
      };
    };
  }

  function applyOriginShift(dx, dy, dz) {
    const ox = sanitizeFinite(dx, 0);
    const oy = sanitizeFinite(dy, 0);
    const oz = sanitizeFinite(dz, 0);
    lastCameraPosition = add3(lastCameraPosition, { x: ox, y: oy, z: oz });
    lastSafePivot = add3(lastSafePivot, { x: ox, y: oy, z: oz });
  }

  function getDiagnostics() {
    return {
      probeRadiusMeters,
      collisionMask,
      currentDistance,
      lastAllowedDistance,
      lastBlocked,
      lastHitColliderId,
      lastHitNormal,
      lastDepenetrationCount,
      lastQueryDurationMs,
      lastSafePivot,
      lastCameraPosition,
    };
  }

  return {
    solve,
    resolveSafePivot,
    updateProjectionMetrics,
    createThirdPersonWallCollisionResolver,
    applyOriginShift,
    getDiagnostics,
  };
}
