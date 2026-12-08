// ContinuousCollisionSweeper.js — 高速子步连续碰撞检测（CCD）与穿甲弹跳弹反射角解算器。
// 职责：
//   1. 支持 120 km/h（33.33 m/s 抹杀者荒野越野）胶囊体/OBB 车体高速子步 CCD + 8 次二分精确 TOI + 切向滑动投影（Slide），
//      即使在低帧率大步长下撞击 0.25m 薄墙也严格零隧穿（Zero Tunneling）。
//   2. 支持 150~1200 m/s 高速炮弹/AP 穿甲弹连续射线扫掠防隧穿，精确输出入射角、掠射角、等效斜甲倍增系数与镜面跳弹反射向量，
//      无缝衔接军迷 RHAe 穿深计算与 W3 vfx-runtime 的 0 伤冷铁跳弹特效。

import {
  SHAPE_TYPES,
  add3,
  dot3,
  intersectRayShape,
  length3,
  normalize3,
  scale3,
  testShapeOverlapMtv,
  translateShape,
} from './CollisionShapes.js';

const RAD_TO_DEG = 180 / Math.PI;

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clampScalar(value, lo, hi) {
  if (value < lo) return lo;
  if (value > hi) return hi;
  return value;
}

/**
 * 在障碍物列表中测试给定移动形状的最深穿透命中。
 */
function findDeepestObstacleHit(movingShape, obstacles) {
  let deepest = null;
  for (let i = 0; i < obstacles.length; i += 1) {
    const obs = obstacles[i];
    const targetShape = obs.shape || obs;
    const res = testShapeOverlapMtv(movingShape, targetShape);
    if (res.collided && (!deepest || res.penetration > deepest.penetration)) {
      deepest = {
        ...res,
        obstacleId: obs.id ?? `obs_${i}`,
        obstacle: obs,
      };
    }
  }
  return deepest;
}

/**
 * 单段连续扫掠（子步防隧穿 + 二分搜索精确定位首次接触时间 TOI ∈ [0,1]）。
 * @param {object} movingShape - Capsule 或 OBB。
 * @param {{ x: number, y: number, z: number }} deltaMove - 本段位移向量。
 * @param {object[]} obstacles - 静态/动态障碍列表。
 * @param {{ maxStepMeters?: number, maxSubsteps?: number, binaryRefineSteps?: number, skinWidthMeters?: number }} [options]
 */
export function sweepShapeSingleSegment(movingShape, deltaMove, obstacles, options = {}) {
  const totalDist = length3(deltaMove);
  if (totalDist < 1e-7 || !Array.isArray(obstacles) || obstacles.length === 0) {
    return {
      hit: false,
      toi: 1.0,
      movedShape: translateShape(movingShape, deltaMove.x, deltaMove.y, deltaMove.z),
      traveledDelta: { ...deltaMove },
      remainingDelta: { x: 0, y: 0, z: 0 },
      normal: null,
      obstacleId: null,
      substepsExecuted: 0,
    };
  }

  // 根据形状最小特征尺寸与薄墙安全步长（默认 <= 0.12m）动态决定子步数，确保绝不跨过 0.25m 薄墙
  const shapeMinDim =
    movingShape.type === SHAPE_TYPES.CAPSULE
      ? movingShape.radius * 0.45
      : movingShape.type === SHAPE_TYPES.OBB
      ? Math.min(movingShape.halfExtents.x, movingShape.halfExtents.y, movingShape.halfExtents.z) * 0.45
      : 0.12;
  const maxStepMeters = Math.max(
    0.02,
    Math.min(sanitizeFinite(options.maxStepMeters, 0.12), Math.max(0.05, shapeMinDim))
  );
  const maxSubsteps = Math.max(8, Math.floor(sanitizeFinite(options.maxSubsteps, 96)));
  const binaryRefineSteps = clampScalar(Math.floor(sanitizeFinite(options.binaryRefineSteps, 8)), 2, 16);
  const skinWidthMeters = clampScalar(sanitizeFinite(options.skinWidthMeters, 0.002), 0, 0.05);

  const stepCount = clampScalar(Math.ceil(totalDist / maxStepMeters), 1, maxSubsteps);
  let prevT = 0;

  // 若起始位置已轻度嵌墙，先按 MTV 推离
  const initialHit = findDeepestObstacleHit(movingShape, obstacles);
  if (initialHit) {
    const depen = scale3(initialHit.normal, initialHit.penetration + skinWidthMeters);
    const fixedShape = translateShape(movingShape, depen.x, depen.y, depen.z);
    return {
      hit: true,
      toi: 0,
      movedShape: fixedShape,
      traveledDelta: depen,
      remainingDelta: { ...deltaMove },
      normal: initialHit.normal,
      obstacleId: initialHit.obstacleId,
      substepsExecuted: 1,
    };
  }

  for (let s = 1; s <= stepCount; s += 1) {
    const curT = s / stepCount;
    const candidateShape = translateShape(
      movingShape,
      deltaMove.x * curT,
      deltaMove.y * curT,
      deltaMove.z * curT
    );
    const hit = findDeepestObstacleHit(candidateShape, obstacles);
    if (hit) {
      // 在 [prevT, curT] 区间做二分精确收敛首次接触时间 TOI
      let lo = prevT;
      let hi = curT;
      let refinedHit = hit;
      for (let b = 0; b < binaryRefineSteps; b += 1) {
        const mid = (lo + hi) * 0.5;
        const midShape = translateShape(
          movingShape,
          deltaMove.x * mid,
          deltaMove.y * mid,
          deltaMove.z * mid
        );
        const midHit = findDeepestObstacleHit(midShape, obstacles);
        if (midHit) {
          hi = mid;
          refinedHit = midHit;
        } else {
          lo = mid;
        }
      }

      // 停在安全非穿透时刻 lo，并留出极小 skinWidth 避免下轮贴面自锁
      const safeT = Math.max(0, lo - skinWidthMeters / Math.max(totalDist, 1e-4));
      const traveledDelta = scale3(deltaMove, safeT);
      const remainingDelta = scale3(deltaMove, 1 - safeT);
      return {
        hit: true,
        toi: Number(safeT.toFixed(6)),
        movedShape: translateShape(movingShape, traveledDelta.x, traveledDelta.y, traveledDelta.z),
        traveledDelta,
        remainingDelta,
        normal: refinedHit.normal,
        obstacleId: refinedHit.obstacleId,
        substepsExecuted: s,
      };
    }
    prevT = curT;
  }

  return {
    hit: false,
    toi: 1.0,
    movedShape: translateShape(movingShape, deltaMove.x, deltaMove.y, deltaMove.z),
    traveledDelta: { ...deltaMove },
    remainingDelta: { x: 0, y: 0, z: 0 },
    normal: null,
    obstacleId: null,
    substepsExecuted: stepCount,
  };
}

/**
 * 连续碰撞检测 + 多轮切向滑动投影（Move & Slide CCD）：
 * 适用于 120km/h (33.33m/s) 越野载具 OBB 与高速翻滚/冲刺角色胶囊体。
 */
export function moveAndSlideContinuous(movingShape, velocityVec, deltaSeconds, obstacles, options = {}) {
  const dt = Math.max(0, sanitizeFinite(deltaSeconds, 1 / 60));
  const maxSlideIterations = clampScalar(
    Math.floor(sanitizeFinite(options.maxSlideIterations, 3)),
    1,
    6
  );
  const restitution = clampScalar(sanitizeFinite(options.restitution, 0), 0, 1);

  let currentShape = movingShape;
  let remainingDelta = scale3(velocityVec, dt);
  let outVelocity = { ...velocityVec };
  const contacts = [];
  let totalSubsteps = 0;

  for (let iter = 0; iter < maxSlideIterations; iter += 1) {
    if (length3(remainingDelta) < 1e-6) break;

    const seg = sweepShapeSingleSegment(currentShape, remainingDelta, obstacles, options);
    totalSubsteps += seg.substepsExecuted;
    currentShape = seg.movedShape;

    if (!seg.hit) {
      remainingDelta = { x: 0, y: 0, z: 0 };
      break;
    }

    contacts.push({
      obstacleId: seg.obstacleId,
      normal: seg.normal,
      toi: seg.toi,
    });

    // 将剩余位移与速度沿碰撞法线做切向滑动投影（支持可选弹性反弹 restitution）
    const vnRem = dot3(seg.remainingDelta, seg.normal);
    if (vnRem < 0) {
      remainingDelta = add3(seg.remainingDelta, scale3(seg.normal, -(1 + restitution) * vnRem));
    } else {
      remainingDelta = { x: 0, y: 0, z: 0 };
    }

    const vnVel = dot3(outVelocity, seg.normal);
    if (vnVel < 0) {
      outVelocity = add3(outVelocity, scale3(seg.normal, -(1 + restitution) * vnVel));
    }
  }

  return {
    shape: currentShape,
    velocity: outVelocity,
    collided: contacts.length > 0,
    contacts,
    totalSubsteps,
  };
}

/**
 * 高速炮弹 / AP 穿甲弹连续射线扫掠 CCD（150~1200 m/s 严禁穿透 0.25m 薄墙），
 * 精确输出命中点、法线、入射角、等效斜甲倍增系数与镜面跳弹反射方向。
 * @param {{ x: number, y: number, z: number }} origin - 本帧起点。
 * @param {{ x: number, y: number, z: number }} velocityVec - 弹丸速度向量（m/s）。
 * @param {number} deltaSeconds - 帧步长（秒）。
 * @param {object[]} targets - 静态墙体/敌方装甲碰撞体数组。
 * @param {{ ricochetThresholdDeg?: number, ricochetSpeedRetention?: number }} [options]
 */
export function sweepProjectileRayCcd(origin, velocityVec, deltaSeconds, targets, options = {}) {
  const dt = Math.max(0, sanitizeFinite(deltaSeconds, 1 / 60));
  const speed = length3(velocityVec);
  const travelDistance = speed * dt;
  const ricochetThresholdDeg = clampScalar(sanitizeFinite(options.ricochetThresholdDeg, 70), 20, 89);
  const ricochetSpeedRetention = clampScalar(
    sanitizeFinite(options.ricochetSpeedRetention, 0.55),
    0.1,
    1.0
  );

  if (travelDistance < 1e-6 || !Array.isArray(targets) || targets.length === 0) {
    return {
      hit: false,
      endPosition: add3(origin, scale3(velocityVec, dt)),
      traveledDistance: travelDistance,
    };
  }

  const dir = scale3(velocityVec, 1 / speed);
  const ray = { origin, direction: dir, maxDistance: travelDistance };

  let closest = null;
  for (let i = 0; i < targets.length; i += 1) {
    const tgt = targets[i];
    const shape = tgt.shape || tgt;
    const hit = intersectRayShape(ray, shape);
    if (hit.hit && (!closest || hit.distance < closest.distance)) {
      closest = {
        ...hit,
        targetId: tgt.id ?? `target_${i}`,
        target: tgt,
      };
    }
  }

  if (!closest) {
    return {
      hit: false,
      endPosition: add3(origin, scale3(dir, travelDistance)),
      traveledDistance: travelDistance,
    };
  }

  // 计算法线入射角（0° = 垂直命中，接近 90° = 极斜擦过）
  const cosIncidence = clampScalar(-dot3(dir, closest.normal), 0, 1);
  const incidenceAngleDeg = Math.acos(cosIncidence) * RAD_TO_DEG;
  const grazingAngleDeg = 90 - incidenceAngleDeg;

  // 镜面反射向量：R = D - 2 * dot(D, N) * N
  const dDotN = dot3(dir, closest.normal);
  const ricochetDirection = normalize3(add3(dir, scale3(closest.normal, -2 * dDotN)));
  const isRicochet = incidenceAngleDeg >= ricochetThresholdDeg;
  const effectiveArmorMultiplier = Number((1 / Math.max(cosIncidence, 0.15)).toFixed(4));

  return {
    hit: true,
    targetId: closest.targetId,
    toi: Number((closest.distance / travelDistance).toFixed(6)),
    hitDistance: Number(closest.distance.toFixed(6)),
    hitPoint: closest.point,
    hitNormal: closest.normal,
    incidenceAngleDeg: Number(incidenceAngleDeg.toFixed(3)),
    grazingAngleDeg: Number(grazingAngleDeg.toFixed(3)),
    effectiveArmorMultiplier,
    isRicochet,
    ricochetDirection,
    ricochetVelocity: scale3(ricochetDirection, speed * ricochetSpeedRetention),
    endPosition: closest.point,
  };
}
