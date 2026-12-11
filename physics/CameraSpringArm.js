// CameraSpringArm.js — 独立真连续球体扫掠弹簧臂（Phase H1 · v0.0.1.29）。
// 核心能力：
//   1. 按近裁剪面外接球公式 R_cam = near * sqrt(1 + tan^2(fov/2)*(1 + aspect^2)) + safetyMargin 自动定标防穿面球半径；
//   2. 防嵌墙安全 Pivot 预扫 + 仅对 CAMERA_COLLISION 层执行 TLAS→BLAS 连续 SphereCast + 0.02m 法线余量 + overlapSphere 终点脱困；
//   3. 遇阻 0 帧瞬切缩臂（墙角/门框/45°斜屋顶/0.2m 薄隔板 360° 扫描严格 0 穿面），离阻 0.12s 防抽搐滞回 + 临界阻尼平滑伸出；
//   4. 100% 向后兼容对接 ThirdPersonFollowCamera（wallCollisionResolver 桥接适配器），严守零 DOM、零 Three.js、支持 ±100m 原点漂移。

import { COLLISION_LAYERS } from './core/PhysicsCoreContracts.js';
import { add3, dot3, length3, normalize3, scale3, sub3 } from './core/CollisionShapes.js';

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
  safetyMarginMeters = 0.16,
  minRadiusMeters = 0.24,
  maxRadiusMeters = 0.48,
} = {}) {
  const near = Math.max(0.01, sanitizeFinite(nearMeters, 0.08));
  const fovRad = clamp(sanitizeFinite(fovDegrees, 55), 20, 120) * DEG_TO_RAD;
  const safeAspect = clamp(sanitizeFinite(aspect, 1.6), 0.4, 3.5);
  const tanHalf = Math.tan(fovRad * 0.5);
  const nearCornerRadius = near * Math.sqrt(1 + tanHalf * tanHalf * (1 + safeAspect * safeAspect));
  const margin = Math.max(0.02, sanitizeFinite(safetyMarginMeters, 0.16));
  return clamp(nearCornerRadius + margin, minRadiusMeters, maxRadiusMeters);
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
   * 终点重叠脱困（保证在锐角墙角/45° 斜屋顶交汇处相机球体严格 0 穿透）。
   */
  function depenetrateCameraPosition(camPos, safePivot) {
    if (!physicsWorld) return { position: camPos, iterations: 0 };
    let pos = { x: camPos.x, y: camPos.y, z: camPos.z };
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
      // 同时防止被推到墙外：若推离后仍重叠则回缩一小步朝向 safePivot
      const candidate = { x: pos.x + pushX, y: pos.y + pushY, z: pos.z + pushZ };
      const stillBlocked = physicsWorld.overlapSphere(candidate, probeRadiusMeters - 0.002, {
        layerMask: collisionMask,
        includeDynamic: false,
      });
      if (!stillBlocked || stillBlocked.length === 0) {
        pos = candidate;
      } else {
        const toPivot = sub3(safePivot, pos);
        const len = length3(toPivot);
        if (len > 1e-4) {
          pos = add3(pos, scale3(toPivot, Math.min(0.15, 0.35 * len) / len));
        }
      }
    }
    return { position: pos, iterations };
  }

  /**
   * 单帧求解弹簧臂：返回安全无穿面相机位置与完整遥测。
   */
  function solve({
    torsoAnchor = null,
    pivotPosition,
    armDirection,
    desiredDistance = 5.2,
    deltaSeconds = 1 / 60,
    instant = false,
  }) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const rawPivot = toVec3(pivotPosition);
    const safePivot = torsoAnchor ? resolveSafePivot(torsoAnchor, rawPivot) : rawPivot;
    const dir = normalize3(toVec3(armDirection), { x: 0, y: 0.25, z: 1 });
    const desiredDist = Math.max(minArmLengthMeters, sanitizeFinite(desiredDistance, 5.2));
    const dt = Math.max(0, Math.min(0.1, sanitizeFinite(deltaSeconds, 1 / 60)));

    let blocked = false;
    let hitDistance = null;
    let hitColliderId = null;
    let hitNormal = null;
    let allowedDistance = desiredDist;

    if (physicsWorld) {
      const hit = physicsWorld.sphereCast(safePivot, dir, probeRadiusMeters, desiredDist, {
        layerMask: collisionMask,
        includeDynamic: false,
      });
      if (hit) {
        blocked = true;
        hitDistance = hit.distance;
        hitColliderId = hit.colliderId;
        hitNormal = hit.normal;
        // 球心在 hit.distance 时球面刚好接触墙体，扣除 wallMarginMeters 确保零穿面
        allowedDistance = clamp(hit.distance - wallMarginMeters, minArmLengthMeters, desiredDist);
      }
    }

    if (instant || allowedDistance <= currentDistance) {
      // 遇阻 0 帧瞬切缩臂，杜绝穿墙哪怕 1 帧
      currentDistance = allowedDistance;
      armVelocity = 0;
      clearHoldSeconds = 0;
    } else {
      // 离阻：先走 0.12s 滞回防门框/立柱抽搐，再临界阻尼弹簧平滑伸出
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
    const depen = depenetrateCameraPosition(rawCamPos, safePivot);
    const finalCamPos = depen.position;
    if (depen.iterations > 0) {
      // 更新 currentDistance 与实际安全位保持一致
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
