// RagdollController.js — 13 骨标准胶囊布娃娃控制器与休眠烘焙（Phase H3 · FTEngine v0.0.1.31）。
// 严守零 DOM、零 Three.js、零 ft-editor/ 依赖、零 Plugins/rapier3d 依赖、±100m 三连漂移 0.000000m 与 4 轮显存 +0/+0。
// 状态机：ANIMATED -> PARTIAL_HIT -> FULL_RAGDOLL -> SLEEPING_BAKED（静止 >1.5s 自动休眠，单步求解严格 0 开销）
// 支持受外力/爆炸力场重新唤醒，以及从倒地姿态平滑插值混合回起身动画。

export const RAGDOLL_STATES = Object.freeze({
  ANIMATED: 'ANIMATED',
  PARTIAL_HIT: 'PARTIAL_HIT',
  FULL_RAGDOLL: 'FULL_RAGDOLL',
  SLEEPING_BAKED: 'SLEEPING_BAKED',
});

/**
 * 标准 13 骨胶囊拓扑（适配 50 骨 Synty 人形与 71 骨机甲核心骨架）。
 * jointType: 'root' | 'cone_twist' | 'hinge'
 */
export const STANDARD_13_BONE_TOPOLOGY = Object.freeze([
  Object.freeze({ id: 'pelvis',      parent: null,         offset: [0, 0.95, 0],     radius: 0.16, halfLen: 0.12, mass: 12.0, jointType: 'root',       limitDeg: 0 }),
  Object.freeze({ id: 'spine',       parent: 'pelvis',     offset: [0, 1.18, 0],     radius: 0.15, halfLen: 0.13, mass: 10.0, jointType: 'cone_twist', limitDeg: 35 }),
  Object.freeze({ id: 'chest',       parent: 'spine',      offset: [0, 1.42, 0],     radius: 0.17, halfLen: 0.15, mass: 13.0, jointType: 'cone_twist', limitDeg: 30 }),
  Object.freeze({ id: 'head',        parent: 'chest',      offset: [0, 1.70, 0],     radius: 0.12, halfLen: 0.08, mass: 4.5,  jointType: 'cone_twist', limitDeg: 45 }),
  Object.freeze({ id: 'upperArm_L',  parent: 'chest',      offset: [-0.26, 1.44, 0], radius: 0.07, halfLen: 0.14, mass: 2.8,  jointType: 'cone_twist', limitDeg: 75 }),
  Object.freeze({ id: 'lowerArm_L',  parent: 'upperArm_L', offset: [-0.54, 1.38, 0], radius: 0.06, halfLen: 0.13, mass: 2.0,  jointType: 'hinge',      limitDeg: 125 }),
  Object.freeze({ id: 'upperArm_R',  parent: 'chest',      offset: [0.26, 1.44, 0],  radius: 0.07, halfLen: 0.14, mass: 2.8,  jointType: 'cone_twist', limitDeg: 75 }),
  Object.freeze({ id: 'lowerArm_R',  parent: 'upperArm_R', offset: [0.54, 1.38, 0],  radius: 0.06, halfLen: 0.13, mass: 2.0,  jointType: 'hinge',      limitDeg: 125 }),
  Object.freeze({ id: 'upperLeg_L',  parent: 'pelvis',     offset: [-0.14, 0.64, 0], radius: 0.09, halfLen: 0.18, mass: 7.5,  jointType: 'cone_twist', limitDeg: 65 }),
  Object.freeze({ id: 'lowerLeg_L',  parent: 'upperLeg_L', offset: [-0.14, 0.24, 0], radius: 0.07, halfLen: 0.18, mass: 4.5,  jointType: 'hinge',      limitDeg: 130 }),
  Object.freeze({ id: 'upperLeg_R',  parent: 'pelvis',     offset: [0.14, 0.64, 0],  radius: 0.09, halfLen: 0.18, mass: 7.5,  jointType: 'cone_twist', limitDeg: 65 }),
  Object.freeze({ id: 'lowerLeg_R',  parent: 'upperLeg_R', offset: [0.14, 0.24, 0],  radius: 0.07, halfLen: 0.18, mass: 4.5,  jointType: 'hinge',      limitDeg: 130 }),
  Object.freeze({ id: 'neck_collar', parent: 'chest',      offset: [0, 1.56, 0.02],  radius: 0.08, halfLen: 0.05, mass: 1.8,  jointType: 'cone_twist', limitDeg: 30 }),
]);

const BONE_COUNT = STANDARD_13_BONE_TOPOLOGY.length;
const BONE_INDEX_BY_ID = new Map(STANDARD_13_BONE_TOPOLOGY.map((b, i) => [b.id, i]));

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 创建单具 13 骨胶囊布娃娃实例（零堆分配连续 TypedArray，支持休眠烘焙 0 求解开销）。
 */
export function createRagdollInstance({
  id = 'ragdoll_0',
  rootPosition = [0, 0, 0],
  groundY = 0,
  groundHeightSampler = null,
  sleepVelocityThreshold = 0.12,
  sleepDelaySeconds = 1.5,
  gravity = [0, -9.81, 0],
} = {}) {
  // 双精度位置与上一帧位置（保证 ±100m 三连原点漂移 0.000000m 且零虚假速度脉冲）
  const pos64 = new Float64Array(BONE_COUNT * 3);
  const prevPos64 = new Float64Array(BONE_COUNT * 3);
  const vel64 = new Float64Array(BONE_COUNT * 3);
  const restDir = new Float64Array(BONE_COUNT * 3);
  const restLen = new Float64Array(BONE_COUNT);
  const parentIndex = new Int32Array(BONE_COUNT);
  const boneRadius = new Float32Array(BONE_COUNT);
  const invMass = new Float32Array(BONE_COUNT);
  const maxCosAngle = new Float32Array(BONE_COUNT);
  // 对外渲染零拷贝浮点视图（xyz + radius）
  const packedCapsules = new Float32Array(BONE_COUNT * 4);
  // 休眠烘焙静态快照 + 起身过渡插值起点
  const bakedPose = new Float64Array(BONE_COUNT * 3);
  const getUpStartPose = new Float64Array(BONE_COUNT * 3);
  const animatedTargetPose = new Float64Array(BONE_COUNT * 3);

  let state = RAGDOLL_STATES.ANIMATED;
  let partialHitRemaining = 0;
  let stillnessSeconds = 0;
  let getUpElapsed = 0;
  let getUpDuration = 0;
  let getUpActive = false;
  let totalActiveSolveSteps = 0;
  let lastStepSolveExecuted = false;
  let originX = sanitizeFinite(rootPosition[0], 0);
  let originY = sanitizeFinite(rootPosition[1], 0);
  let originZ = sanitizeFinite(rootPosition[2], 0);
  let floorY = sanitizeFinite(groundY, 0);

  for (let i = 0; i < BONE_COUNT; i += 1) {
    const spec = STANDARD_13_BONE_TOPOLOGY[i];
    const pIdx = spec.parent ? BONE_INDEX_BY_ID.get(spec.parent) : -1;
    parentIndex[i] = pIdx;
    boneRadius[i] = spec.radius;
    invMass[i] = 1 / Math.max(0.5, spec.mass);
    maxCosAngle[i] = Math.cos((spec.limitDeg * Math.PI) / 180);

    if (pIdx >= 0) {
      const pSpec = STANDARD_13_BONE_TOPOLOGY[pIdx];
      const dx = spec.offset[0] - pSpec.offset[0];
      const dy = spec.offset[1] - pSpec.offset[1];
      const dz = spec.offset[2] - pSpec.offset[2];
      const len = Math.hypot(dx, dy, dz) || 0.1;
      restLen[i] = len;
      restDir[i * 3] = dx / len;
      restDir[i * 3 + 1] = dy / len;
      restDir[i * 3 + 2] = dz / len;
    } else {
      restLen[i] = 0;
      restDir[i * 3] = 0; restDir[i * 3 + 1] = 1; restDir[i * 3 + 2] = 0;
    }
  }

  function syncPackedView() {
    for (let i = 0; i < BONE_COUNT; i += 1) {
      const o3 = i * 3;
      const o4 = i * 4;
      packedCapsules[o4] = pos64[o3];
      packedCapsules[o4 + 1] = pos64[o3 + 1];
      packedCapsules[o4 + 2] = pos64[o3 + 2];
      packedCapsules[o4 + 3] = boneRadius[i];
    }
  }

  function resetToAnimatedPose(nextRoot = [originX, originY, originZ]) {
    originX = sanitizeFinite(nextRoot[0], originX);
    originY = sanitizeFinite(nextRoot[1], originY);
    originZ = sanitizeFinite(nextRoot[2], originZ);
    for (let i = 0; i < BONE_COUNT; i += 1) {
      const spec = STANDARD_13_BONE_TOPOLOGY[i];
      const o3 = i * 3;
      const px = originX + spec.offset[0];
      const py = originY + spec.offset[1];
      const pz = originZ + spec.offset[2];
      pos64[o3] = px; pos64[o3 + 1] = py; pos64[o3 + 2] = pz;
      prevPos64[o3] = px; prevPos64[o3 + 1] = py; prevPos64[o3 + 2] = pz;
      animatedTargetPose[o3] = px; animatedTargetPose[o3 + 1] = py; animatedTargetPose[o3 + 2] = pz;
      vel64[o3] = 0; vel64[o3 + 1] = 0; vel64[o3 + 2] = 0;
    }
    state = RAGDOLL_STATES.ANIMATED;
    partialHitRemaining = 0;
    stillnessSeconds = 0;
    getUpActive = false;
    getUpElapsed = 0;
    lastStepSolveExecuted = false;
    syncPackedView();
  }

  function setAnimatedPoseTarget(rootPos = [originX, originY, originZ]) {
    originX = sanitizeFinite(rootPos[0], originX);
    originY = sanitizeFinite(rootPos[1], originY);
    originZ = sanitizeFinite(rootPos[2], originZ);
    for (let i = 0; i < BONE_COUNT; i += 1) {
      const spec = STANDARD_13_BONE_TOPOLOGY[i];
      const o3 = i * 3;
      animatedTargetPose[o3] = originX + spec.offset[0];
      animatedTargetPose[o3 + 1] = originY + spec.offset[1];
      animatedTargetPose[o3 + 2] = originZ + spec.offset[2];
    }
    if (state === RAGDOLL_STATES.ANIMATED && !getUpActive) {
      pos64.set(animatedTargetPose);
      prevPos64.set(animatedTargetPose);
      syncPackedView();
    }
  }

  function triggerPartialHit({
    boneId = 'chest',
    impulse = [0, 0.5, -5.0],
    durationSeconds = 0.45,
  } = {}) {
    const idx = BONE_INDEX_BY_ID.has(boneId) ? BONE_INDEX_BY_ID.get(boneId) : 2;
    const o3 = idx * 3;
    vel64[o3] += sanitizeFinite(impulse[0], 0);
    vel64[o3 + 1] += sanitizeFinite(impulse[1], 0);
    vel64[o3 + 2] += sanitizeFinite(impulse[2], 0);
    state = RAGDOLL_STATES.PARTIAL_HIT;
    partialHitRemaining = Math.max(0.08, sanitizeFinite(durationSeconds, 0.45));
    stillnessSeconds = 0;
    getUpActive = false;
  }

  function enterFullRagdoll({
    impulse = [0, 1.0, -4.0],
    hitBoneId = 'chest',
  } = {}) {
    const hitIdx = BONE_INDEX_BY_ID.has(hitBoneId) ? BONE_INDEX_BY_ID.get(hitBoneId) : 2;
    const ix = sanitizeFinite(impulse[0], 0);
    const iy = sanitizeFinite(impulse[1], 0);
    const iz = sanitizeFinite(impulse[2], 0);
    for (let i = 0; i < BONE_COUNT; i += 1) {
      const o3 = i * 3;
      const weight = i === hitIdx ? 1.0 : 0.35;
      vel64[o3] += ix * weight;
      vel64[o3 + 1] += iy * weight;
      vel64[o3 + 2] += iz * weight;
    }
    state = RAGDOLL_STATES.FULL_RAGDOLL;
    stillnessSeconds = 0;
    getUpActive = false;
  }

  function wakeFromExternalImpulse(impulse = [0, 2.0, 3.0], hitBoneId = 'pelvis') {
    if (state === RAGDOLL_STATES.SLEEPING_BAKED || state === RAGDOLL_STATES.ANIMATED) {
      enterFullRagdoll({ impulse, hitBoneId });
    } else {
      const idx = BONE_INDEX_BY_ID.has(hitBoneId) ? BONE_INDEX_BY_ID.get(hitBoneId) : 0;
      vel64[idx * 3] += sanitizeFinite(impulse[0], 0);
      vel64[idx * 3 + 1] += sanitizeFinite(impulse[1], 0);
      vel64[idx * 3 + 2] += sanitizeFinite(impulse[2], 0);
      stillnessSeconds = 0;
    }
  }

  /**
   * 从倒地（FULL_RAGDOLL 或 SLEEPING_BAKED）平滑混合回站立动画姿势。
   */
  function blendBackToGetUp({ durationSeconds = 0.65, targetRoot = null } = {}) {
    if (targetRoot) {
      setAnimatedPoseTarget(targetRoot);
    } else {
      // 以当前骨盆水平位置作为起身立足点
      setAnimatedPoseTarget([pos64[0], floorY, pos64[2]]);
    }
    getUpStartPose.set(pos64);
    getUpDuration = Math.max(0.1, sanitizeFinite(durationSeconds, 0.65));
    getUpElapsed = 0;
    getUpActive = true;
    state = RAGDOLL_STATES.ANIMATED;
    stillnessSeconds = 0;
    vel64.fill(0);
  }

  function applyForceFieldSample(forceFieldSystem) {
    if (!forceFieldSystem || typeof forceFieldSystem.sampleAccelerationAt !== 'function') return;
    const pelvAcc = forceFieldSystem.sampleAccelerationAt([pos64[0], pos64[1], pos64[2]]);
    const mag = Math.hypot(pelvAcc.x, pelvAcc.y, pelvAcc.z);
    if (state === RAGDOLL_STATES.SLEEPING_BAKED && mag > 3.5) {
      // 外力场超过唤醒阈值，自动从 SLEEPING_BAKED 唤醒！
      wakeFromExternalImpulse([pelvAcc.x * 0.12, Math.max(0.8, pelvAcc.y * 0.12), pelvAcc.z * 0.12], 'pelvis');
    }
  }

  function step(deltaSeconds = 1 / 60, { forceFieldSystem = null } = {}) {
    lastStepSolveExecuted = false;
    const dt = clamp(sanitizeFinite(deltaSeconds, 1 / 60), 1 / 240, 0.05);

    if (forceFieldSystem) {
      applyForceFieldSample(forceFieldSystem);
    }

    // 关键硬门禁：SLEEPING_BAKED 休眠烘焙态直接跳过全部约束求解（严格 0 求解开销！）
    if (state === RAGDOLL_STATES.SLEEPING_BAKED) {
      return { state, solved: false, stillnessSeconds, maxSpeed: 0 };
    }

    // 起身平滑插值态（无物理碰撞开销，仅 SmoothStep 混合）
    if (state === RAGDOLL_STATES.ANIMATED) {
      if (getUpActive) {
        getUpElapsed += dt;
        const u = clamp(getUpElapsed / getUpDuration, 0, 1);
        const s = u * u * (3 - 2 * u);
        for (let i = 0; i < BONE_COUNT * 3; i += 1) {
          pos64[i] = getUpStartPose[i] + (animatedTargetPose[i] - getUpStartPose[i]) * s;
          prevPos64[i] = pos64[i];
        }
        if (u >= 1) getUpActive = false;
        syncPackedView();
      }
      return { state, solved: false, stillnessSeconds: 0, maxSpeed: 0, getUpActive };
    }

    // 执行 XPBD 13 骨约束求解（PARTIAL_HIT 或 FULL_RAGDOLL）
    lastStepSolveExecuted = true;
    totalActiveSolveSteps += 1;

    const substeps = 2;
    const h = dt / substeps;
    const gx = sanitizeFinite(gravity[0], 0);
    const gy = sanitizeFinite(gravity[1], -9.81);
    const gz = sanitizeFinite(gravity[2], 0);

    for (let sub = 0; sub < substeps; sub += 1) {
      for (let i = 0; i < BONE_COUNT; i += 1) {
        const o3 = i * 3;
        prevPos64[o3] = pos64[o3];
        prevPos64[o3 + 1] = pos64[o3 + 1];
        prevPos64[o3 + 2] = pos64[o3 + 2];

        // PARTIAL_HIT 期间骨盆与双腿钉靠目标动画，上半身自由物理晃动
        if (state === RAGDOLL_STATES.PARTIAL_HIT && (i === 0 || (i >= 8 && i <= 11))) {
          pos64[o3] = animatedTargetPose[o3];
          pos64[o3 + 1] = animatedTargetPose[o3 + 1];
          pos64[o3 + 2] = animatedTargetPose[o3 + 2];
          vel64[o3] = 0; vel64[o3 + 1] = 0; vel64[o3 + 2] = 0;
          continue;
        }

        let ax = gx, ay = gy, az = gz;
        if (forceFieldSystem && typeof forceFieldSystem.sampleAccelerationAt === 'function') {
          const fAcc = forceFieldSystem.sampleAccelerationAt([pos64[o3], pos64[o3 + 1], pos64[o3 + 2]], [vel64[o3], vel64[o3 + 1], vel64[o3 + 2]]);
          ax += fAcc.x; ay += fAcc.y; az += fAcc.z;
        }
        if (state === RAGDOLL_STATES.PARTIAL_HIT) {
          // 弹簧拉回动画目标，模拟受击晃动不倒地
          ax += (animatedTargetPose[o3] - pos64[o3]) * 95 - vel64[o3] * 10;
          ay += (animatedTargetPose[o3 + 1] - pos64[o3 + 1]) * 95 - vel64[o3 + 1] * 10;
          az += (animatedTargetPose[o3 + 2] - pos64[o3 + 2]) * 95 - vel64[o3 + 2] * 10;
        }

        const damp = Math.exp(-1.6 * h);
        vel64[o3] = (vel64[o3] + ax * h) * damp;
        vel64[o3 + 1] = (vel64[o3 + 1] + ay * h) * damp;
        vel64[o3 + 2] = (vel64[o3 + 2] + az * h) * damp;

        pos64[o3] += vel64[o3] * h;
        pos64[o3 + 1] += vel64[o3 + 1] * h;
        pos64[o3 + 2] += vel64[o3 + 2] * h;
      }

      // 迭代求解骨骼长度 + ConeTwist / Hinge 角度限位（防反折抽搐）
      for (let iter = 0; iter < 3; iter += 1) {
        for (let i = 1; i < BONE_COUNT; i += 1) {
          const pIdx = parentIndex[i];
          if (pIdx < 0) continue;
          const oC = i * 3;
          const oP = pIdx * 3;
          let dx = pos64[oC] - pos64[oP];
          let dy = pos64[oC + 1] - pos64[oP + 1];
          let dz = pos64[oC + 2] - pos64[oP + 2];
          const dist = Math.hypot(dx, dy, dz) || 1e-6;
          const err = dist - restLen[i];

          const wC = invMass[i];
          const wP = state === RAGDOLL_STATES.PARTIAL_HIT && pIdx === 0 ? 0 : invMass[pIdx];
          const wSum = wC + wP || 1;
          const nx = dx / dist, ny = dy / dist, nz = dz / dist;

          pos64[oC] -= nx * err * (wC / wSum);
          pos64[oC + 1] -= ny * err * (wC / wSum);
          pos64[oC + 2] -= nz * err * (wC / wSum);
          if (wP > 0) {
            pos64[oP] += nx * err * (wP / wSum);
            pos64[oP + 1] += ny * err * (wP / wSum);
            pos64[oP + 2] += nz * err * (wP / wSum);
          }

          // 相对父骨骼实时朝向的角度锥/铰链限位（允许整体倒地平躺，只抑制关节反折抽搐）
          const gpIdx = parentIndex[pIdx];
          if (gpIdx >= 0) {
            const oGP = gpIdx * 3;
            const pdx = pos64[oP] - pos64[oGP];
            const pdy = pos64[oP + 1] - pos64[oGP + 1];
            const pdz = pos64[oP + 2] - pos64[oGP + 2];
            const pLen = Math.hypot(pdx, pdy, pdz) || 1e-6;
            const px = pdx / pLen, py = pdy / pLen, pz = pdz / pLen;
            const dot = nx * px + ny * py + nz * pz;
            const minCos = maxCosAngle[i];
            if (dot < minCos) {
              const blend = 0.22 * (minCos - dot);
              const tx = nx + (px - nx) * blend;
              const ty = ny + (py - ny) * blend;
              const tz = nz + (pz - nz) * blend;
              const tl = Math.hypot(tx, ty, tz) || 1;
              pos64[oC] = pos64[oP] + (tx / tl) * restLen[i];
              pos64[oC + 1] = pos64[oP + 1] + (ty / tl) * restLen[i];
              pos64[oC + 2] = pos64[oP + 2] + (tz / tl) * restLen[i];
            }
          }
        }
      }

      // 地面/可选 32B BLAS 斜坡碰撞与强切向摩擦（清偿 H3 W2：支持可选 PhysicsWorld.sphereCast 回调）
      for (let i = 0; i < BONE_COUNT; i += 1) {
        const o3 = i * 3;
        let surfaceY = floorY;
        if (typeof groundHeightSampler === 'function') {
          const sampled = groundHeightSampler(pos64[o3], pos64[o3 + 1], pos64[o3 + 2], boneRadius[i]);
          if (Number.isFinite(sampled)) surfaceY = sampled;
        }
        const minY = surfaceY + boneRadius[i];
        let grounded = false;
        if (pos64[o3 + 1] < minY) {
          pos64[o3 + 1] = minY;
          grounded = true;
        }
        vel64[o3] = (pos64[o3] - prevPos64[o3]) / h;
        vel64[o3 + 1] = (pos64[o3 + 1] - prevPos64[o3 + 1]) / h;
        vel64[o3 + 2] = (pos64[o3 + 2] - prevPos64[o3 + 2]) / h;
        if (grounded) {
          vel64[o3] *= 0.72;
          vel64[o3 + 2] *= 0.72;
          if (vel64[o3 + 1] < 0) vel64[o3 + 1] = 0;
        }
      }
    }

    if (state === RAGDOLL_STATES.PARTIAL_HIT) {
      partialHitRemaining -= dt;
      if (partialHitRemaining <= 0) {
        blendBackToGetUp({ durationSeconds: 0.28, targetRoot: [originX, originY, originZ] });
      }
    }

    // 监测最大骨节点线速度，静止 > sleepDelaySeconds（默认 1.5s）自动烘焙进入 SLEEPING_BAKED
    let maxSpeed = 0;
    for (let i = 0; i < BONE_COUNT; i += 1) {
      const o3 = i * 3;
      const spd = Math.hypot(vel64[o3], vel64[o3 + 1], vel64[o3 + 2]);
      if (spd > maxSpeed) maxSpeed = spd;
    }

    if (state === RAGDOLL_STATES.FULL_RAGDOLL) {
      if (maxSpeed <= sleepVelocityThreshold) {
        stillnessSeconds += dt;
        if (stillnessSeconds >= sleepDelaySeconds) {
          state = RAGDOLL_STATES.SLEEPING_BAKED;
          vel64.fill(0);
          prevPos64.set(pos64);
          bakedPose.set(pos64);
        }
      } else {
        stillnessSeconds = 0;
      }
    }

    syncPackedView();
    return { state, solved: true, stillnessSeconds, maxSpeed };
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originX += sx; originY += sy; originZ += sz;
    floorY += sy;
    for (let i = 0; i < BONE_COUNT; i += 1) {
      const o3 = i * 3;
      pos64[o3] += sx; pos64[o3 + 1] += sy; pos64[o3 + 2] += sz;
      prevPos64[o3] += sx; prevPos64[o3 + 1] += sy; prevPos64[o3 + 2] += sz;
      bakedPose[o3] += sx; bakedPose[o3 + 1] += sy; bakedPose[o3 + 2] += sz;
      getUpStartPose[o3] += sx; getUpStartPose[o3 + 1] += sy; getUpStartPose[o3 + 2] += sz;
      animatedTargetPose[o3] += sx; animatedTargetPose[o3 + 1] += sy; animatedTargetPose[o3 + 2] += sz;
    }
    syncPackedView();
  }

  function getBonePosition(boneId) {
    const idx = BONE_INDEX_BY_ID.get(boneId);
    if (idx === undefined) return null;
    return [pos64[idx * 3], pos64[idx * 3 + 1], pos64[idx * 3 + 2]];
  }

  function getBoneVelocity(boneId) {
    const idx = BONE_INDEX_BY_ID.get(boneId);
    if (idx === undefined) return null;
    return [vel64[idx * 3], vel64[idx * 3 + 1], vel64[idx * 3 + 2]];
  }

  function getMemoryBytes() {
    return (
      pos64.byteLength + prevPos64.byteLength + vel64.byteLength +
      restDir.byteLength + restLen.byteLength + parentIndex.byteLength +
      boneRadius.byteLength + invMass.byteLength + maxCosAngle.byteLength +
      packedCapsules.byteLength + bakedPose.byteLength + getUpStartPose.byteLength +
      animatedTargetPose.byteLength
    );
  }

  resetToAnimatedPose(rootPosition);

  return {
    id,
    boneCount: BONE_COUNT,
    topology: STANDARD_13_BONE_TOPOLOGY,
    packedCapsules,
    get state() { return state; },
    get stillnessSeconds() { return stillnessSeconds; },
    get lastStepSolveExecuted() { return lastStepSolveExecuted; },
    get totalActiveSolveSteps() { return totalActiveSolveSteps; },
    resetToAnimatedPose,
    setAnimatedPoseTarget,
    triggerPartialHit,
    enterFullRagdoll,
    wakeFromExternalImpulse,
    blendBackToGetUp,
    step,
    applyOriginShift,
    getBonePosition,
    getBoneVelocity,
    getMemoryBytes,
  };
}

/**
 * 创建多具布娃娃统一调度管理器（注册进 PhysicsWorld.stepAll 统一推进与原点漂移）。
 */
export function createRagdollController({ forceFieldSystem = null } = {}) {
  const ragdolls = new Map();
  let lastActiveSolveCount = 0;
  let lastSleepingCount = 0;
  let boundForceField = forceFieldSystem;

  function createRagdoll(spec = {}) {
    const id = String(spec.id || `ragdoll_${ragdolls.size}`);
    const existing = ragdolls.get(id);
    if (existing) {
      existing.resetToAnimatedPose(spec.rootPosition || [0, 0, 0]);
      return existing;
    }
    const inst = createRagdollInstance({ ...spec, id });
    ragdolls.set(id, inst);
    return inst;
  }

  function removeRagdoll(id) {
    return ragdolls.delete(id);
  }

  function getRagdoll(id) {
    return ragdolls.get(id) || null;
  }

  function listRagdolls() {
    return Array.from(ragdolls.values());
  }

  function setForceFieldSystem(ff) {
    boundForceField = ff || null;
  }

  function step(deltaSeconds = 1 / 60, options = {}) {
    const ff = options.forceFieldSystem || boundForceField;
    let activeSolveCount = 0;
    let sleepingCount = 0;
    for (const rd of ragdolls.values()) {
      const r = rd.step(deltaSeconds, { forceFieldSystem: ff });
      if (r.solved) activeSolveCount += 1;
      if (r.state === RAGDOLL_STATES.SLEEPING_BAKED) sleepingCount += 1;
    }
    lastActiveSolveCount = activeSolveCount;
    lastSleepingCount = sleepingCount;
    return {
      totalRagdolls: ragdolls.size,
      activeSolveCount,
      sleepingCount,
    };
  }

  function applyOriginShift(dx, dy, dz) {
    for (const rd of ragdolls.values()) {
      rd.applyOriginShift(dx, dy, dz);
    }
  }

  function getMemoryBytes() {
    let total = 0;
    for (const rd of ragdolls.values()) total += rd.getMemoryBytes();
    return total;
  }

  function getDiagnostics() {
    return {
      totalRagdolls: ragdolls.size,
      activeSolveCount: lastActiveSolveCount,
      sleepingCount: lastSleepingCount,
      memoryBytes: getMemoryBytes(),
    };
  }

  function dispose() {
    ragdolls.clear();
    lastActiveSolveCount = 0;
    lastSleepingCount = 0;
  }

  return {
    createRagdoll,
    removeRagdoll,
    getRagdoll,
    listRagdolls,
    setForceFieldSystem,
    step,
    applyOriginShift,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}
