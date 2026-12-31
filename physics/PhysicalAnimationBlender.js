// PhysicalAnimationBlender.js — 物理动画混合器（Phase H2 · v0.0.1.30，零 DOM、零 ft-editor 依赖）。
// 三大核心能力：
//   1. 次级骨骼物理链（Secondary Bone Chain）：用 XPBD 1D 粒子链驱动披风/头发/天线/液压管 + 角色胶囊防穿身；
//   2. 受击物理混合（Hit Reaction）：以关键帧骨骼姿态为 PD 弹簧目标，受击注入部位冲量脉冲并按时间权重平滑衰减回原动画；
//   3. 双足 IK 贴地（Biped Foot IK）：对左右脚调用 PhysicsWorld 短程 SphereCast/RayCast，计算脚踝贴坡俯仰/横滚角与骨盆下沉量，消除斜坡/楼梯悬空脚。

import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import { createXpbdParticleSolver } from '@ft/common/physics-core/XpbdParticleSolver.js';

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export const PARTIAL_RAGDOLL_PHASES = Object.freeze({
  INACTIVE: 'inactive',
  RAGDOLL_ACTIVE: 'ragdoll_active',
  GET_UP_BLENDING: 'get_up_blending',
});

export const PARTIAL_RAGDOLL_CURVES = Object.freeze({
  SMOOTHSTEP: 'smoothstep',
  SMOOTHERSTEP: 'smootherstep',
  EASE_OUT_CUBIC: 'ease_out_cubic',
  LINEAR: 'linear',
});

/** 评估起身平滑恢复曲线，保证起止一阶导连续无硬切抽搐。 */
export function evaluateGetUpBlendCurve(progress01, curveType = PARTIAL_RAGDOLL_CURVES.SMOOTHERSTEP) {
  const t = clamp(sanitizeFinite(progress01, 0), 0, 1);
  if (curveType === PARTIAL_RAGDOLL_CURVES.LINEAR) return t;
  if (curveType === PARTIAL_RAGDOLL_CURVES.SMOOTHSTEP) return t * t * (3 - 2 * t);
  if (curveType === PARTIAL_RAGDOLL_CURVES.EASE_OUT_CUBIC) {
    const inv = 1 - t;
    return 1 - inv * inv * inv;
  }
  // 默认 Ken Perlin 5 次 smootherstep（起止速度和加速度均为 0，根治起身瞬跳）
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function clampVec3Speed(vec3, maxSpeed) {
  const limit = Math.max(0.01, sanitizeFinite(maxSpeed, 18));
  const vx = sanitizeFinite(vec3[0], 0);
  const vy = sanitizeFinite(vec3[1], 0);
  const vz = sanitizeFinite(vec3[2], 0);
  const mag = Math.hypot(vx, vy, vz);
  if (!Number.isFinite(mag) || mag <= limit) {
    vec3[0] = vx; vec3[1] = vy; vec3[2] = vz;
    return;
  }
  const scale = limit / mag;
  vec3[0] = vx * scale;
  vec3[1] = vy * scale;
  vec3[2] = vz * scale;
}

/**
 * 创建物理动画混合器（次级骨骼 XPBD 链 + PD 弹簧受击混合 + 双足斜坡 IK 贴地）。
 */
export function createPhysicalAnimationBlender({
  maxChainParticles = 128,
  groundY = 0,
  physicsWorld = null,
} = {}) {
  const chainSolver = createXpbdParticleSolver({
    maxParticles: maxChainParticles,
    substeps: 2,
    gravity: [0, -9.81, 0],
    groundY,
    enableParticleCollisions: false,
  });

  const boneChains = new Map(); // chainId -> { chainId, rootBoneId, indices, segmentLength }
  // boneId -> { offset: [x,y,z], velocity: [x,y,z], stiffness, damping, elapsed, duration, weight }
  const hitReactions = new Map();
  // regionId -> 受击局部布娃娃与平滑起身恢复状态（严守零 NaN 关节阻尼护栏）
  const partialRagdolls = new Map();
  let lastFootIk = null;

  /**
   * 注册次级骨骼链（如披风、天线、背包挂件、机甲液压管）。
   */
  function registerBoneChain({
    chainId = `chain_${boneChains.size}`,
    rootPosition = [0, 1.5, -0.2],
    direction = [0, -1, 0],
    segmentCount = 5,
    segmentLength = 0.22,
    particleRadius = 0.06,
    compliance = 0.0002,
  } = {}) {
    const dirLen = Math.hypot(direction[0], direction[1], direction[2]) || 1;
    const dx = direction[0] / dirLen;
    const dy = direction[1] / dirLen;
    const dz = direction[2] / dirLen;
    const count = Math.max(2, Math.min(24, Math.floor(segmentCount)));
    const indices = [];

    for (let i = 0; i < count; i += 1) {
      const idx = chainSolver.addParticle({
        x: rootPosition[0] + dx * segmentLength * i,
        y: rootPosition[1] + dy * segmentLength * i,
        z: rootPosition[2] + dz * segmentLength * i,
        invMass: i === 0 ? 0 : 1.0,
        radius: particleRadius,
        damping: 0.18,
        phaseId: 300 + boneChains.size,
      });
      indices.push(idx);
      if (i > 0) {
        chainSolver.addDistanceConstraint(indices[i - 1], idx, segmentLength, compliance);
      }
    }

    const rec = { chainId, indices, segmentLength };
    boneChains.set(chainId, rec);
    return rec;
  }

  function updateChainRoot(chainId, rootPos) {
    const rec = boneChains.get(chainId);
    if (!rec) return;
    chainSolver.setParticlePosition(rec.indices[0], rootPos[0], rootPos[1], rootPos[2], true);
  }

  function setCharacterCapsules(capsules) {
    chainSolver.setCapsuleColliders(capsules);
  }

  /**
   * 触发局部受击物理脉冲（PD 弹簧追关键帧目标姿势，不打断主动作流畅度）。
   */
  function triggerHitReaction({
    boneId = 'Spine2',
    impulse = [0, 0, -4.5], // 局部受击角/位移速度脉冲
    stiffness = 120.0,
    damping = 16.0,
    durationSeconds = 0.45,
  } = {}) {
    const id = String(boneId);
    let st = hitReactions.get(id);
    if (!st) {
      st = {
        boneId: id,
        offset: [0, 0, 0],
        velocity: [0, 0, 0],
        stiffness,
        damping,
        elapsed: 0,
        duration: Math.max(0.08, sanitizeFinite(durationSeconds, 0.45)),
        weight: 1.0,
      };
      hitReactions.set(id, st);
    }
    st.velocity[0] += sanitizeFinite(impulse[0], 0);
    st.velocity[1] += sanitizeFinite(impulse[1], 0);
    st.velocity[2] += sanitizeFinite(impulse[2], 0);
    st.stiffness = Math.max(10, sanitizeFinite(stiffness, 120));
    st.damping = Math.max(2, sanitizeFinite(damping, 16));
    st.elapsed = 0;
    st.duration = Math.max(0.08, sanitizeFinite(durationSeconds, 0.45));
    st.weight = 1.0;
    return st;
  }

  /**
   * 触发受击局部布娃娃（Hit-Reaction Partial Ragdoll），随后按指定曲线平滑过渡回主动画（Get-Up Blend）。
   */
  function triggerPartialRagdoll({
    regionId = 'upper_body',
    boneIds = ['Spine1', 'Spine2', 'Head', 'UpperArm_L', 'UpperArm_R'],
    impulse = [0, -1.2, -5.0],
    ragdollDurationSeconds = 0.42,
    getUpDurationSeconds = 0.55,
    blendCurve = PARTIAL_RAGDOLL_CURVES.SMOOTHERSTEP,
    jointStiffness = 90.0,
    jointDamping = 18.0,
    maxLinearSpeed = 16.0,
    maxAngularSpeed = 14.0,
    maxOffsetMeters = 0.85,
    maxAngleRadians = 1.35,
    gravityScale = 0.75,
  } = {}) {
    const key = String(regionId || 'upper_body');
    const safeBones = Array.isArray(boneIds) && boneIds.length > 0 ? boneIds.map((b) => String(b)) : ['Spine2'];
    const safeMaxLin = clamp(sanitizeFinite(maxLinearSpeed, 16), 0.5, 60);
    const safeMaxAng = clamp(sanitizeFinite(maxAngularSpeed, 14), 0.5, 40);
    const safeMaxOff = clamp(sanitizeFinite(maxOffsetMeters, 0.85), 0.05, 3.0);
    const safeMaxRad = clamp(sanitizeFinite(maxAngleRadians, 1.35), 0.1, Math.PI);
    const safeImp = [
      clamp(sanitizeFinite(impulse?.[0], 0), -safeMaxLin, safeMaxLin),
      clamp(sanitizeFinite(impulse?.[1], 0), -safeMaxLin, safeMaxLin),
      clamp(sanitizeFinite(impulse?.[2], 0), -safeMaxLin, safeMaxLin),
    ];

    const bones = new Map();
    for (let i = 0; i < safeBones.length; i += 1) {
      // 末端骨骼获得更高角速度响应，形成自然甩动层次
      const hierarchyScale = 0.75 + (i / Math.max(1, safeBones.length - 1)) * 0.45;
      const linVel = [safeImp[0] * hierarchyScale * 0.25, safeImp[1] * hierarchyScale * 0.25, safeImp[2] * hierarchyScale * 0.25];
      const angVel = [safeImp[2] * hierarchyScale * 0.55, safeImp[0] * hierarchyScale * 0.35, -safeImp[0] * hierarchyScale * 0.55];
      clampVec3Speed(linVel, safeMaxLin);
      clampVec3Speed(angVel, safeMaxAng);
      bones.set(safeBones[i], {
        positionOffset: [0, 0, 0],
        velocity: linVel,
        angularOffset: [0, 0, 0],
        angularVelocity: angVel,
        snapshotOffset: [0, 0, 0],
        snapshotAngle: [0, 0, 0],
      });
    }

    const region = {
      regionId: key,
      phase: PARTIAL_RAGDOLL_PHASES.RAGDOLL_ACTIVE,
      ragdollDuration: Math.max(0.05, sanitizeFinite(ragdollDurationSeconds, 0.42)),
      getUpDuration: Math.max(0.08, sanitizeFinite(getUpDurationSeconds, 0.55)),
      blendCurve,
      elapsedRagdoll: 0,
      elapsedGetUp: 0,
      ragdollWeight: 1.0,
      getUpProgress: 0.0,
      jointStiffness: clamp(sanitizeFinite(jointStiffness, 90), 5, 600),
      jointDamping: clamp(sanitizeFinite(jointDamping, 18), 1, 120),
      maxLinearSpeed: safeMaxLin,
      maxAngularSpeed: safeMaxAng,
      maxOffsetMeters: safeMaxOff,
      maxAngleRadians: safeMaxRad,
      gravityScale: clamp(sanitizeFinite(gravityScale, 0.75), 0, 2.5),
      bones,
    };
    partialRagdolls.set(key, region);
    return getPartialRagdollState(key);
  }

  function snapshotRegionForGetUp(region) {
    region.phase = PARTIAL_RAGDOLL_PHASES.GET_UP_BLENDING;
    region.elapsedGetUp = 0;
    region.getUpProgress = 0;
    for (const bone of region.bones.values()) {
      bone.snapshotOffset[0] = bone.positionOffset[0];
      bone.snapshotOffset[1] = bone.positionOffset[1];
      bone.snapshotOffset[2] = bone.positionOffset[2];
      bone.snapshotAngle[0] = bone.angularOffset[0];
      bone.snapshotAngle[1] = bone.angularOffset[1];
      bone.snapshotAngle[2] = bone.angularOffset[2];
    }
  }

  /** 显式触发局部布娃娃提前进入平滑起身融合阶段。 */
  function beginPartialRagdollGetUp(regionId = 'upper_body', overrideDurationSeconds = null) {
    const region = partialRagdolls.get(String(regionId || 'upper_body'));
    if (!region) return null;
    if (overrideDurationSeconds !== null && overrideDurationSeconds !== undefined && Number.isFinite(Number(overrideDurationSeconds))) {
      region.getUpDuration = Math.max(0.05, Number(overrideDurationSeconds));
    }
    if (region.phase === PARTIAL_RAGDOLL_PHASES.RAGDOLL_ACTIVE) {
      snapshotRegionForGetUp(region);
    }
    return getPartialRagdollState(region.regionId);
  }

  function getPartialRagdollState(regionId = 'upper_body') {
    const region = partialRagdolls.get(String(regionId || 'upper_body'));
    if (!region) {
      return { regionId: String(regionId || 'upper_body'), phase: PARTIAL_RAGDOLL_PHASES.INACTIVE, ragdollWeight: 0, getUpProgress: 1, bones: {} };
    }
    const bonesOut = {};
    for (const [bId, b] of region.bones.entries()) {
      bonesOut[bId] = {
        positionOffset: [b.positionOffset[0], b.positionOffset[1], b.positionOffset[2]],
        angularOffset: [b.angularOffset[0], b.angularOffset[1], b.angularOffset[2]],
      };
    }
    return {
      regionId: region.regionId,
      phase: region.phase,
      ragdollWeight: region.ragdollWeight,
      getUpProgress: region.getUpProgress,
      bones: bonesOut,
    };
  }

  /** 将当前局部布娃娃姿态按 ragdollWeight 叠加至关键帧动画目标姿态（保证零 NaN 有限输出）。 */
  function blendRegionPoseWithAnimation(regionId = 'upper_body', animBonePoses = {}) {
    const region = partialRagdolls.get(String(regionId || 'upper_body'));
    const out = {};
    const keys = new Set(Object.keys(animBonePoses || {}));
    if (region) {
      for (const boneId of region.bones.keys()) keys.add(boneId);
    }
    for (const boneId of keys) {
      const anim = animBonePoses?.[boneId] || {};
      const basePos = anim.position || [0, 0, 0];
      const baseRot = anim.rotation || [0, 0, 0];
      const bone = region?.bones.get(boneId);
      const w = region ? clamp(sanitizeFinite(region.ragdollWeight, 0), 0, 1) : 0;
      out[boneId] = {
        position: [
          sanitizeFinite(basePos[0], 0) + (bone ? sanitizeFinite(bone.positionOffset[0], 0) * w : 0),
          sanitizeFinite(basePos[1], 0) + (bone ? sanitizeFinite(bone.positionOffset[1], 0) * w : 0),
          sanitizeFinite(basePos[2], 0) + (bone ? sanitizeFinite(bone.positionOffset[2], 0) * w : 0),
        ],
        rotation: [
          sanitizeFinite(baseRot[0], 0) + (bone ? sanitizeFinite(bone.angularOffset[0], 0) * w : 0),
          sanitizeFinite(baseRot[1], 0) + (bone ? sanitizeFinite(bone.angularOffset[1], 0) * w : 0),
          sanitizeFinite(baseRot[2], 0) + (bone ? sanitizeFinite(bone.angularOffset[2], 0) * w : 0),
        ],
        ragdollWeight: w,
      };
    }
    return out;
  }

  /**
   * 推进次级骨骼链与 PD 受击弹簧衰减，返回叠加至目标关键帧的实时物理偏移表。
   */
  function step(deltaSeconds = 1 / 60) {
    const dt = Math.max(1 / 240, Math.min(0.05, sanitizeFinite(deltaSeconds, 1 / 60)));
    chainSolver.step(dt, 2);

    const activeReactions = {};
    for (const [id, st] of hitReactions.entries()) {
      st.elapsed += dt;
      // 显式半隐式 PD 弹簧：a = -k * x - c * v，拉回 0（即原关键帧目标姿态）
      for (let axis = 0; axis < 3; axis += 1) {
        const acc = -st.stiffness * st.offset[axis] - st.damping * st.velocity[axis];
        st.velocity[axis] += acc * dt;
        st.offset[axis] += st.velocity[axis] * dt;
      }
      // 随时间平滑衰减物理混合权重，确保平稳归零回动画
      const t = clamp(st.elapsed / st.duration, 0, 1);
      st.weight = 1 - t * t * (3 - 2 * t);

      const mag = Math.hypot(st.offset[0], st.offset[1], st.offset[2]) * st.weight;
      if (t >= 1 && mag < 1e-4) {
        hitReactions.delete(id);
      } else {
        activeReactions[id] = {
          blendedOffset: [st.offset[0] * st.weight, st.offset[1] * st.weight, st.offset[2] * st.weight],
          weight: st.weight,
          magnitude: mag,
        };
      }
    }

    const partialRagdollsOut = {};
    for (const [rId, region] of partialRagdolls.entries()) {
      // 指数阻尼因子 e^(-c*dt) 在任意大阻尼/步长下均严格收敛于 (0,1]，从数学上杜绝关节发散与 NaN
      const dampFactor = Math.exp(-region.jointDamping * dt);
      if (region.phase === PARTIAL_RAGDOLL_PHASES.RAGDOLL_ACTIVE) {
        region.elapsedRagdoll += dt;
        region.ragdollWeight = 1.0;
        for (const bone of region.bones.values()) {
          for (let axis = 0; axis < 3; axis += 1) {
            const gravAcc = axis === 1 ? -9.81 * region.gravityScale * 0.25 : 0;
            const linAcc = -region.jointStiffness * 0.25 * bone.positionOffset[axis] + gravAcc;
            bone.velocity[axis] = (sanitizeFinite(bone.velocity[axis], 0) + linAcc * dt) * dampFactor;
            const angAcc = -region.jointStiffness * 0.35 * bone.angularOffset[axis];
            bone.angularVelocity[axis] = (sanitizeFinite(bone.angularVelocity[axis], 0) + angAcc * dt) * dampFactor;
          }
          clampVec3Speed(bone.velocity, region.maxLinearSpeed);
          clampVec3Speed(bone.angularVelocity, region.maxAngularSpeed);
          for (let axis = 0; axis < 3; axis += 1) {
            bone.positionOffset[axis] = clamp(sanitizeFinite(bone.positionOffset[axis], 0) + bone.velocity[axis] * dt, -region.maxOffsetMeters, region.maxOffsetMeters);
            bone.angularOffset[axis] = clamp(sanitizeFinite(bone.angularOffset[axis], 0) + bone.angularVelocity[axis] * dt, -region.maxAngleRadians, region.maxAngleRadians);
          }
        }
        if (region.elapsedRagdoll >= region.ragdollDuration) {
          snapshotRegionForGetUp(region);
        }
      } else if (region.phase === PARTIAL_RAGDOLL_PHASES.GET_UP_BLENDING) {
        region.elapsedGetUp += dt;
        const progress = clamp(region.elapsedGetUp / region.getUpDuration, 0, 1);
        region.getUpProgress = progress;
        const curved = evaluateGetUpBlendCurve(progress, region.blendCurve);
        region.ragdollWeight = clamp(1 - curved, 0, 1);
        for (const bone of region.bones.values()) {
          for (let axis = 0; axis < 3; axis += 1) {
            bone.velocity[axis] *= dampFactor;
            bone.angularVelocity[axis] *= dampFactor;
            bone.positionOffset[axis] = clamp(bone.snapshotOffset[axis] * region.ragdollWeight, -region.maxOffsetMeters, region.maxOffsetMeters);
            bone.angularOffset[axis] = clamp(bone.snapshotAngle[axis] * region.ragdollWeight, -region.maxAngleRadians, region.maxAngleRadians);
          }
        }
        if (progress >= 1) {
          partialRagdolls.delete(rId);
          continue;
        }
      }
      partialRagdollsOut[rId] = getPartialRagdollState(rId);
    }

    const chainsOut = {};
    for (const [cid, rec] of boneChains.entries()) {
      chainsOut[cid] = rec.indices.map((idx) => chainSolver.getParticlePosition(idx));
    }

    return {
      chains: chainsOut,
      hitReactions: activeReactions,
      partialRagdolls: partialRagdollsOut,
    };
  }

  /**
   * 双足 IK 贴地求解：对左右脚调用 PhysicsWorld 短程 SphereCast/RayCast，计算脚踝贴坡旋转与骨盆下沉量。
   */
  function solveBipedFootIk({
    world = physicsWorld,
    pelvisY = 0.95,
    leftFootPos = [-0.18, 0.0, 0.0],
    rightFootPos = [0.18, 0.0, 0.0],
    probeStartOffsetY = 0.65,
    maxProbeDistance = 1.45,
    footRadius = 0.08,
    maxPelvisDrop = 0.45,
    layerMask = COLLISION_LAYERS.STATIC_WORLD,
  } = {}) {
    const queryFoot = (footPos) => {
      const origin = {
        x: footPos[0],
        y: footPos[1] + probeStartOffsetY,
        z: footPos[2],
      };
      const down = { x: 0, y: -1, z: 0 };
      let hit = null;
      if (world && typeof world.sphereCast === 'function') {
        hit = world.sphereCast(origin, down, footRadius, maxProbeDistance, {
          layerMask,
          includeDynamic: false,
        });
      }
      if (!hit && world && typeof world.raycast === 'function') {
        hit = world.raycast(origin, down, maxProbeDistance, { layerMask, includeDynamic: false });
      }
      if (!hit) {
        return {
          grounded: false,
          targetY: footPos[1],
          deltaY: 0,
          normal: { x: 0, y: 1, z: 0 },
          anklePitchRad: 0,
          ankleRollRad: 0,
        };
      }
      const n = hit.normal || { x: 0, y: 1, z: 0 };
      const ny = Math.max(0.2, n.y);
      const anklePitchRad = Math.atan2(n.z, ny);
      const ankleRollRad = -Math.atan2(n.x, ny);
      return {
        grounded: true,
        targetY: hit.point.y,
        deltaY: hit.point.y - footPos[1],
        normal: n,
        anklePitchRad,
        ankleRollRad,
      };
    };

    const left = queryFoot(leftFootPos);
    const right = queryFoot(rightFootPos);

    // 骨盆下沉量 = 两脚中更低落点相对基准高度的下沉值（限幅防止过度蹲伏）
    let pelvisOffsetY = 0;
    if (left.grounded && right.grounded) {
      const minDelta = Math.min(left.deltaY, right.deltaY);
      pelvisOffsetY = clamp(minDelta, -maxPelvisDrop, maxPelvisDrop);
    } else if (left.grounded) {
      pelvisOffsetY = clamp(left.deltaY, -maxPelvisDrop, maxPelvisDrop);
    } else if (right.grounded) {
      pelvisOffsetY = clamp(right.deltaY, -maxPelvisDrop, maxPelvisDrop);
    }

    lastFootIk = {
      pelvisTargetY: pelvisY + pelvisOffsetY,
      pelvisOffsetY,
      left,
      right,
      heightDifferenceMeters: Math.abs(left.targetY - right.targetY),
    };
    return lastFootIk;
  }

  function applyOriginShift(dx, dy, dz) {
    chainSolver.applyOriginShift(dx, dy, dz);
  }

  function reset() {
    hitReactions.clear();
    partialRagdolls.clear();
    lastFootIk = null;
  }

  function getMemoryBytes() {
    return chainSolver.getGpuBufferBytes();
  }

  function dispose() {
    boneChains.clear();
    hitReactions.clear();
    partialRagdolls.clear();
  }

  return {
    chainSolver,
    registerBoneChain,
    updateChainRoot,
    setCharacterCapsules,
    triggerHitReaction,
    triggerPartialRagdoll,
    beginPartialRagdollGetUp,
    getPartialRagdollState,
    blendRegionPoseWithAnimation,
    step,
    solveBipedFootIk,
    applyOriginShift,
    reset,
    getMemoryBytes,
    getDiagnostics() {
      return {
        boneChainCount: boneChains.size,
        activeHitReactionCount: hitReactions.size,
        activePartialRagdollCount: partialRagdolls.size,
        lastFootIk,
        memoryBytes: getMemoryBytes(),
      };
    },
    dispose,
  };
}
