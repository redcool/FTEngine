// PhysicalAnimationBlender.js — 物理动画混合器（<=185L，零 DOM/Three/ft-editor 依赖）。
// 聚合次级骨骼 XPBD 链 + PD 弹簧受击混合 + 局部布娃娃平滑起身 + 双足斜坡 IK 贴地。

import { createXpbdParticleSolver } from '@ft/common/physics-core/XpbdParticleSolver.js';
import {
  PARTIAL_RAGDOLL_PHASES,
  PARTIAL_RAGDOLL_CURVES,
  evaluateGetUpBlendCurve,
  createPartialRagdollStateStore,
  solveBipedFootIkQuery,
} from './PartialRagdollAndFootIk.js';

export { PARTIAL_RAGDOLL_PHASES, PARTIAL_RAGDOLL_CURVES, evaluateGetUpBlendCurve };

function sanitizeFinite(v, fallback = 0) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

/** 创建物理动画混合器（次级骨骼 XPBD 链 + PD 弹簧受击混合 + 局部布娃娃起身 + 双足斜坡 IK 贴地）。 */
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

  const boneChains = new Map();
  const hitReactions = new Map();
  const partialStore = createPartialRagdollStateStore();
  let lastFootIk = null;

  /** 注册次级骨骼链（如披风、天线、背包挂件、机甲液压管）。 */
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
    const dx = direction[0] / dirLen, dy = direction[1] / dirLen, dz = direction[2] / dirLen;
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
      if (i > 0) chainSolver.addDistanceConstraint(indices[i - 1], idx, segmentLength, compliance);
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

  /** 触发局部受击物理脉冲（PD 弹簧追关键帧目标姿势，不打断主动作流畅度）。 */
  function triggerHitReaction({
    boneId = 'Spine2',
    impulse = [0, 0, -4.5],
    stiffness = 120.0,
    damping = 16.0,
    durationSeconds = 0.45,
  } = {}) {
    const id = String(boneId);
    let st = hitReactions.get(id);
    if (!st) {
      st = {
        boneId: id, offset: [0, 0, 0], velocity: [0, 0, 0],
        stiffness, damping, elapsed: 0,
        duration: Math.max(0.08, sanitizeFinite(durationSeconds, 0.45)), weight: 1.0,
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

  /** 推进次级骨骼链、PD 受击弹簧与局部布娃娃状态，返回实时物理偏移表。 */
  function step(deltaSeconds = 1 / 60) {
    const dt = Math.max(1 / 240, Math.min(0.05, sanitizeFinite(deltaSeconds, 1 / 60)));
    chainSolver.step(dt, 2);

    const activeReactions = {};
    for (const [id, st] of hitReactions.entries()) {
      st.elapsed += dt;
      for (let axis = 0; axis < 3; axis += 1) {
        const acc = -st.stiffness * st.offset[axis] - st.damping * st.velocity[axis];
        st.velocity[axis] += acc * dt;
        st.offset[axis] += st.velocity[axis] * dt;
      }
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

    const partialRagdollsOut = partialStore.stepPartialRagdolls(dt);
    const chainsOut = {};
    for (const [cid, rec] of boneChains.entries()) {
      chainsOut[cid] = rec.indices.map((idx) => chainSolver.getParticlePosition(idx));
    }
    return { chains: chainsOut, hitReactions: activeReactions, partialRagdolls: partialRagdollsOut };
  }

  function solveBipedFootIk(options = {}) {
    lastFootIk = solveBipedFootIkQuery({ world: physicsWorld, ...options });
    return lastFootIk;
  }

  function getMemoryBytes() { return chainSolver.getGpuBufferBytes(); }

  return {
    chainSolver,
    registerBoneChain,
    updateChainRoot,
    setCharacterCapsules: (capsules) => chainSolver.setCapsuleColliders(capsules),
    triggerHitReaction,
    triggerPartialRagdoll: partialStore.triggerPartialRagdoll,
    beginPartialRagdollGetUp: partialStore.beginPartialRagdollGetUp,
    getPartialRagdollState: partialStore.getPartialRagdollState,
    blendRegionPoseWithAnimation: partialStore.blendRegionPoseWithAnimation,
    step,
    solveBipedFootIk,
    applyOriginShift: (dx, dy, dz) => chainSolver.applyOriginShift(dx, dy, dz),
    reset: () => { hitReactions.clear(); partialStore.clear(); lastFootIk = null; },
    getMemoryBytes,
    getDiagnostics: () => ({
      boneChainCount: boneChains.size,
      activeHitReactionCount: hitReactions.size,
      activePartialRagdollCount: partialStore.getSize(),
      lastFootIk,
      memoryBytes: getMemoryBytes(),
    }),
    dispose: () => { boneChains.clear(); hitReactions.clear(); partialStore.clear(); },
  };
}
