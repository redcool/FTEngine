// PartialRagdollAndFootIk.js — 局部受击布娃娃平滑起身混合器与双足斜坡 IK 求解辅助（<=265L，零 DOM/Three）。

import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';

function sanitizeFinite(v, fallback = 0) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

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
  if (curveType === PARTIAL_RAGDOLL_CURVES.EASE_OUT_CUBIC) { const inv = 1 - t; return 1 - inv * inv * inv; }
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function clampVec3Speed(vec3, maxSpeed) {
  const limit = Math.max(0.01, sanitizeFinite(maxSpeed, 18));
  const vx = sanitizeFinite(vec3[0], 0), vy = sanitizeFinite(vec3[1], 0), vz = sanitizeFinite(vec3[2], 0);
  const mag = Math.hypot(vx, vy, vz);
  if (!Number.isFinite(mag) || mag <= limit) { vec3[0] = vx; vec3[1] = vy; vec3[2] = vz; return; }
  const scale = limit / mag;
  vec3[0] = vx * scale; vec3[1] = vy * scale; vec3[2] = vz * scale;
}

/** 创建局部布娃娃与平滑起身融合状态仓（严守指数阻尼零 NaN 护栏）。 */
export function createPartialRagdollStateStore() {
  const partialRagdolls = new Map();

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
      regionId: region.regionId, phase: region.phase,
      ragdollWeight: region.ragdollWeight, getUpProgress: region.getUpProgress, bones: bonesOut,
    };
  }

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
      const hs = 0.75 + (i / Math.max(1, safeBones.length - 1)) * 0.45;
      const linVel = [safeImp[0] * hs * 0.25, safeImp[1] * hs * 0.25, safeImp[2] * hs * 0.25];
      const angVel = [safeImp[2] * hs * 0.55, safeImp[0] * hs * 0.35, -safeImp[0] * hs * 0.55];
      clampVec3Speed(linVel, safeMaxLin);
      clampVec3Speed(angVel, safeMaxAng);
      bones.set(safeBones[i], {
        positionOffset: [0, 0, 0], velocity: linVel,
        angularOffset: [0, 0, 0], angularVelocity: angVel,
        snapshotOffset: [0, 0, 0], snapshotAngle: [0, 0, 0],
      });
    }

    partialRagdolls.set(key, {
      regionId: key, phase: PARTIAL_RAGDOLL_PHASES.RAGDOLL_ACTIVE,
      ragdollDuration: Math.max(0.05, sanitizeFinite(ragdollDurationSeconds, 0.42)),
      getUpDuration: Math.max(0.08, sanitizeFinite(getUpDurationSeconds, 0.55)),
      blendCurve, elapsedRagdoll: 0, elapsedGetUp: 0, ragdollWeight: 1.0, getUpProgress: 0.0,
      jointStiffness: clamp(sanitizeFinite(jointStiffness, 90), 5, 600),
      jointDamping: clamp(sanitizeFinite(jointDamping, 18), 1, 120),
      maxLinearSpeed: safeMaxLin, maxAngularSpeed: safeMaxAng,
      maxOffsetMeters: safeMaxOff, maxAngleRadians: safeMaxRad,
      gravityScale: clamp(sanitizeFinite(gravityScale, 0.75), 0, 2.5), bones,
    });
    return getPartialRagdollState(key);
  }

  function beginPartialRagdollGetUp(regionId = 'upper_body', overrideDurationSeconds = null) {
    const region = partialRagdolls.get(String(regionId || 'upper_body'));
    if (!region) return null;
    if (overrideDurationSeconds !== null && overrideDurationSeconds !== undefined && Number.isFinite(Number(overrideDurationSeconds))) {
      region.getUpDuration = Math.max(0.05, Number(overrideDurationSeconds));
    }
    if (region.phase === PARTIAL_RAGDOLL_PHASES.RAGDOLL_ACTIVE) snapshotRegionForGetUp(region);
    return getPartialRagdollState(region.regionId);
  }

  function blendRegionPoseWithAnimation(regionId = 'upper_body', animBonePoses = {}) {
    const region = partialRagdolls.get(String(regionId || 'upper_body'));
    const out = {};
    const keys = new Set(Object.keys(animBonePoses || {}));
    if (region) for (const boneId of region.bones.keys()) keys.add(boneId);
    for (const boneId of keys) {
      const anim = animBonePoses?.[boneId] || {};
      const bp = anim.position || [0, 0, 0], br = anim.rotation || [0, 0, 0];
      const bone = region?.bones.get(boneId);
      const w = region ? clamp(sanitizeFinite(region.ragdollWeight, 0), 0, 1) : 0;
      out[boneId] = {
        position: [
          sanitizeFinite(bp[0], 0) + (bone ? sanitizeFinite(bone.positionOffset[0], 0) * w : 0),
          sanitizeFinite(bp[1], 0) + (bone ? sanitizeFinite(bone.positionOffset[1], 0) * w : 0),
          sanitizeFinite(bp[2], 0) + (bone ? sanitizeFinite(bone.positionOffset[2], 0) * w : 0),
        ],
        rotation: [
          sanitizeFinite(br[0], 0) + (bone ? sanitizeFinite(bone.angularOffset[0], 0) * w : 0),
          sanitizeFinite(br[1], 0) + (bone ? sanitizeFinite(bone.angularOffset[1], 0) * w : 0),
          sanitizeFinite(br[2], 0) + (bone ? sanitizeFinite(bone.angularOffset[2], 0) * w : 0),
        ],
        ragdollWeight: w,
      };
    }
    return out;
  }

  function stepPartialRagdolls(dt) {
    const out = {};
    for (const [rId, region] of partialRagdolls.entries()) {
      const dampFactor = Math.exp(-region.jointDamping * dt);
      if (region.phase === PARTIAL_RAGDOLL_PHASES.RAGDOLL_ACTIVE) {
        region.elapsedRagdoll += dt;
        region.ragdollWeight = 1.0;
        for (const bone of region.bones.values()) {
          for (let axis = 0; axis < 3; axis += 1) {
            const gravAcc = axis === 1 ? -9.81 * region.gravityScale * 0.25 : 0;
            bone.velocity[axis] = (sanitizeFinite(bone.velocity[axis], 0) + (-region.jointStiffness * 0.25 * bone.positionOffset[axis] + gravAcc) * dt) * dampFactor;
            bone.angularVelocity[axis] = (sanitizeFinite(bone.angularVelocity[axis], 0) + (-region.jointStiffness * 0.35 * bone.angularOffset[axis]) * dt) * dampFactor;
          }
          clampVec3Speed(bone.velocity, region.maxLinearSpeed);
          clampVec3Speed(bone.angularVelocity, region.maxAngularSpeed);
          for (let axis = 0; axis < 3; axis += 1) {
            bone.positionOffset[axis] = clamp(sanitizeFinite(bone.positionOffset[axis], 0) + bone.velocity[axis] * dt, -region.maxOffsetMeters, region.maxOffsetMeters);
            bone.angularOffset[axis] = clamp(sanitizeFinite(bone.angularOffset[axis], 0) + bone.angularVelocity[axis] * dt, -region.maxAngleRadians, region.maxAngleRadians);
          }
        }
        if (region.elapsedRagdoll >= region.ragdollDuration) snapshotRegionForGetUp(region);
      } else if (region.phase === PARTIAL_RAGDOLL_PHASES.GET_UP_BLENDING) {
        region.elapsedGetUp += dt;
        const progress = clamp(region.elapsedGetUp / region.getUpDuration, 0, 1);
        region.getUpProgress = progress;
        region.ragdollWeight = clamp(1 - evaluateGetUpBlendCurve(progress, region.blendCurve), 0, 1);
        for (const bone of region.bones.values()) {
          for (let axis = 0; axis < 3; axis += 1) {
            bone.velocity[axis] *= dampFactor;
            bone.angularVelocity[axis] *= dampFactor;
            bone.positionOffset[axis] = clamp(bone.snapshotOffset[axis] * region.ragdollWeight, -region.maxOffsetMeters, region.maxOffsetMeters);
            bone.angularOffset[axis] = clamp(bone.snapshotAngle[axis] * region.ragdollWeight, -region.maxAngleRadians, region.maxAngleRadians);
          }
        }
        if (progress >= 1) { partialRagdolls.delete(rId); continue; }
      }
      out[rId] = getPartialRagdollState(rId);
    }
    return out;
  }

  return {
    triggerPartialRagdoll, beginPartialRagdollGetUp, getPartialRagdollState,
    blendRegionPoseWithAnimation, stepPartialRagdolls,
    clear: () => partialRagdolls.clear(),
    getSize: () => partialRagdolls.size,
  };
}

/** 双足 IK 贴地求解：对左右脚调用 PhysicsWorld 短程 SphereCast/RayCast，计算脚踝贴坡旋转与骨盆下沉量。 */
export function solveBipedFootIkQuery({
  world = null,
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
    const origin = { x: footPos[0], y: footPos[1] + probeStartOffsetY, z: footPos[2] };
    const down = { x: 0, y: -1, z: 0 };
    let hit = null;
    if (world && typeof world.sphereCast === 'function') {
      hit = world.sphereCast(origin, down, footRadius, maxProbeDistance, { layerMask, includeDynamic: false });
    }
    if (!hit && world && typeof world.raycast === 'function') {
      hit = world.raycast(origin, down, maxProbeDistance, { layerMask, includeDynamic: false });
    }
    if (!hit) {
      return { grounded: false, targetY: footPos[1], deltaY: 0, normal: { x: 0, y: 1, z: 0 }, anklePitchRad: 0, ankleRollRad: 0 };
    }
    const n = hit.normal || { x: 0, y: 1, z: 0 };
    const ny = Math.max(0.2, n.y);
    return {
      grounded: true, targetY: hit.point.y, deltaY: hit.point.y - footPos[1], normal: n,
      anklePitchRad: Math.atan2(n.z, ny), ankleRollRad: -Math.atan2(n.x, ny),
    };
  };

  const left = queryFoot(leftFootPos);
  const right = queryFoot(rightFootPos);
  let pelvisOffsetY = 0;
  if (left.grounded && right.grounded) pelvisOffsetY = clamp(Math.min(left.deltaY, right.deltaY), -maxPelvisDrop, maxPelvisDrop);
  else if (left.grounded) pelvisOffsetY = clamp(left.deltaY, -maxPelvisDrop, maxPelvisDrop);
  else if (right.grounded) pelvisOffsetY = clamp(right.deltaY, -maxPelvisDrop, maxPelvisDrop);

  return {
    pelvisTargetY: pelvisY + pelvisOffsetY,
    pelvisOffsetY, left, right,
    heightDifferenceMeters: Math.abs(left.targetY - right.targetY),
  };
}
