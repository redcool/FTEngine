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

    const chainsOut = {};
    for (const [cid, rec] of boneChains.entries()) {
      chainsOut[cid] = rec.indices.map((idx) => chainSolver.getParticlePosition(idx));
    }

    return {
      chains: chainsOut,
      hitReactions: activeReactions,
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
    lastFootIk = null;
  }

  function getMemoryBytes() {
    return chainSolver.getGpuBufferBytes();
  }

  function dispose() {
    boneChains.clear();
    hitReactions.clear();
  }

  return {
    chainSolver,
    registerBoneChain,
    updateChainRoot,
    setCharacterCapsules,
    triggerHitReaction,
    step,
    solveBipedFootIk,
    applyOriginShift,
    reset,
    getMemoryBytes,
    getDiagnostics() {
      return {
        boneChainCount: boneChains.size,
        activeHitReactionCount: hitReactions.size,
        lastFootIk,
        memoryBytes: getMemoryBytes(),
      };
    },
    dispose,
  };
}
