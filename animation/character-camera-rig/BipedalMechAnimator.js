// BipedalMechAnimator.js — 71 骨双足机甲与 50 骨 Synty 低面人形通用程序化骨骼驱动主控器（FTEngine v0.2.5.0 Phase L2B 拆解重构）。
// 正交拆解：
//   - MechRigProfilesAndMath.js：71/50/米制骨架档案 + 纯数学四元数/层级变换；
//   - MechCombatActionOverlay.js：16 套战斗动作通道与持续架势零 GC 求解器；
//   - MechWeaponMountSync.js：外挂武器父局部四元数 + 静息倾角抵消 + 稳态零 GC 同步器。

import {
  DEFAULT_METRIC_PROCEDURAL_RIG_PROFILE,
  DEFAULT_SYNTY_HUMANOID_50_RIG_PROFILE,
  DEFAULT_SYNTY_MECH_71_RIG_PROFILE,
  MECH_COMBAT_ACTIONS,
  SLOT_FALLBACK_PATTERNS,
  applyBoneLocalRotations,
  applyBoneModelSpaceDelta,
  buildRigProfileFromRigMapJson,
  clampScalar,
  collectAllNodes,
  computeModelRestTransform,
  createVecAxisAngleQuaternion,
  dampScalar,
  multiplyQuaternions,
  resolveRigProfile,
  sanitizeFinite,
} from './MechRigProfilesAndMath.js';
import { createMechCombatActionOverlay } from './MechCombatActionOverlay.js';
import { createMechWeaponMountSync } from './MechWeaponMountSync.js';

export {
  MECH_COMBAT_ACTIONS,
  DEFAULT_SYNTY_MECH_71_RIG_PROFILE,
  DEFAULT_SYNTY_HUMANOID_50_RIG_PROFILE,
  DEFAULT_METRIC_PROCEDURAL_RIG_PROFILE,
  buildRigProfileFromRigMapJson,
};

function stepSpring(state, stiffness, dampingRatio, deltaSeconds) {
  if (Math.abs(state.value) < 1e-4 && Math.abs(state.velocity) < 1e-4) {
    state.value = 0;
    state.velocity = 0;
    return;
  }
  const damping = 2 * dampingRatio * Math.sqrt(stiffness);
  const accel = -state.value * stiffness - state.velocity * damping;
  state.velocity += accel * deltaSeconds;
  state.value += state.velocity * deltaSeconds;
}

/**
 * 创建 71 骨双足机甲与低面人形通用程序化骨骼动画驱动器。
 */
export function createBipedalMechAnimator(rootObject, options = {}) {
  if (!rootObject || typeof rootObject !== 'object') {
    throw new Error('createBipedalMechAnimator 需要传入有效的角色或机甲根节点');
  }

  const allNodes = collectAllNodes(rootObject);
  const profile = resolveRigProfile(allNodes, options);
  const isHumanoidArchetype =
    options.archetype === 'humanoid' || profile.profileId === 'synty_humanoid_50';

  const metersToBonePositionScale = sanitizeFinite(
    options.metersToBonePositionScale,
    profile.metersToBonePositionScale
  );
  const maxRunSpeed = Math.max(0.5, sanitizeFinite(options.maxRunSpeedMetersPerSecond, isHumanoidArchetype ? 5.5 : 7.5));
  const baseWalkFrequency = Math.max(0.4, sanitizeFinite(options.walkCycleFrequencyHz, isHumanoidArchetype ? 1.85 : 1.15));
  const maxStrideRadians = clampScalar(sanitizeFinite(options.strideAmplitudeRadians, isHumanoidArchetype ? 0.62 : 0.48), 0.1, 1.1);
  const hipBobMeters = clampScalar(sanitizeFinite(options.hipBobMeters, isHumanoidArchetype ? 0.045 : 0.11), 0, 0.35);
  const armLowerAngle = sanitizeFinite(options.armLowerAngleRadians, profile.armLowerAngleRadians);
  const armElbowGuardAngle = sanitizeFinite(options.armElbowGuardAngleRadians, profile.armElbowGuardAngleRadians);

  const boundSlots = {};
  const nodeByLowerName = new Map();
  for (const node of allNodes) {
    const name = String(node?.name || '');
    if (name && !nodeByLowerName.has(name.toLowerCase())) {
      nodeByLowerName.set(name.toLowerCase(), node);
    }
  }

  function bindNodeToSlot(slotKey, matchedNode) {
    const rawQuat = matchedNode.quaternion || { x: 0, y: 0, z: 0, w: 1 };
    const rawPos = matchedNode.position || { x: 0, y: 0, z: 0 };
    const { modelRestPosition, modelRestQuaternion } = computeModelRestTransform(matchedNode, rootObject);
    boundSlots[slotKey] = {
      slotKey,
      bone: matchedNode,
      boneName: matchedNode.name || slotKey,
      restQuaternion: {
        x: sanitizeFinite(rawQuat.x, 0),
        y: sanitizeFinite(rawQuat.y, 0),
        z: sanitizeFinite(rawQuat.z, 0),
        w: sanitizeFinite(rawQuat.w, 1),
      },
      restPosition: {
        x: sanitizeFinite(rawPos.x, 0),
        y: sanitizeFinite(rawPos.y, 0),
        z: sanitizeFinite(rawPos.z, 0),
      },
      modelRestPosition,
      modelRestQuaternion,
    };
  }

  for (const slotKey of Object.keys(SLOT_FALLBACK_PATTERNS)) {
    const preferredName = profile.slots?.[slotKey];
    let matchedNode = preferredName ? nodeByLowerName.get(String(preferredName).toLowerCase()) : null;
    if (!matchedNode) {
      const patterns = SLOT_FALLBACK_PATTERNS[slotKey];
      matchedNode = allNodes.find((node) => {
        const name = String(node?.name || '');
        return patterns.some((regex) => regex.test(name));
      });
    }
    if (matchedNode) bindNodeToSlot(slotKey, matchedNode);
  }

  for (const [clavicleSlot, regex] of [
    ['leftClavicle', /^(Clavicle_L|LeftShoulder|mixamorig:?LeftShoulder)$/i],
    ['rightClavicle', /^(Clavicle_R|RightShoulder|mixamorig:?RightShoulder)$/i],
  ]) {
    const clavNode =
      nodeByLowerName.get(String(profile.slots?.[clavicleSlot] || '').toLowerCase()) ||
      allNodes.find((n) => regex.test(String(n?.name || '')));
    if (clavNode && !boundSlots[clavicleSlot]) {
      bindNodeToSlot(clavicleSlot, clavNode);
    }
  }

  function measureArmRestGeometry(upperSlot, lowerSlot, handSlot) {
    const upper = boundSlots[upperSlot];
    const distal = boundSlots[handSlot] || boundSlots[lowerSlot];
    if (!upper || !distal) {
      return { hasSpatialGeometry: false, isTPoseLike: true, autoLowerAngle: armLowerAngle };
    }
    const dx = distal.modelRestPosition.x - upper.modelRestPosition.x;
    const dy = distal.modelRestPosition.y - upper.modelRestPosition.y;
    const dz = distal.modelRestPosition.z - upper.modelRestPosition.z;
    if (Math.hypot(dx, dy, dz) < 0.05) {
      return { hasSpatialGeometry: false, isTPoseLike: true, autoLowerAngle: armLowerAngle };
    }
    const restSpreadFromDown = Math.atan2(Math.abs(dx), Math.max(0.001, -dy));
    const targetSideClearance = isHumanoidArchetype ? 0.16 : 0.34;
    return {
      hasSpatialGeometry: true,
      isTPoseLike: Math.abs(dx) > Math.abs(dy) * 0.65,
      autoLowerAngle: Math.max(0, restSpreadFromDown - targetSideClearance),
    };
  }

  const leftArmGeo = measureArmRestGeometry('leftUpperArm', 'leftLowerArm', 'leftHand');
  const rightArmGeo = measureArmRestGeometry('rightUpperArm', 'rightLowerArm', 'rightHand');
  const useModelSpaceArmProjection =
    options.useModelSpaceArmProjection !== false &&
    (isHumanoidArchetype || (leftArmGeo.hasSpatialGeometry && rightArmGeo.hasSpatialGeometry));

  let idleTimeSeconds = 0;
  let walkPhaseRadians = 0;
  let currentMoveBlend = 0;
  let targetTorsoYawRadians = 0;
  let currentTorsoYawRadians = 0;
  let targetTorsoPitchRadians = 0;
  let currentTorsoPitchRadians = 0;
  let hasAnimatedSinceRest = false;

  const recoilState = {
    left: { value: 0, velocity: 0 },
    right: { value: 0, velocity: 0 },
    chestKick: { value: 0, velocity: 0 },
  };

  function setTorsoAim(yawDeltaRadians, pitchDeltaRadians = 0) {
    targetTorsoYawRadians = clampScalar(sanitizeFinite(yawDeltaRadians, 0), -1.15, 1.15);
    targetTorsoPitchRadians = clampScalar(sanitizeFinite(pitchDeltaRadians, 0), -0.45, 0.45);
  }

  function triggerRecoil(armSide = 'right', impulse = 1.0) {
    const clampedImpulse = clampScalar(sanitizeFinite(impulse, 1.0), 0.05, 1.6);
    if (armSide === 'left' || armSide === 'both') recoilState.left.velocity += clampedImpulse * 8.5;
    if (armSide === 'right' || armSide === 'both') recoilState.right.velocity += clampedImpulse * 8.5;
    recoilState.chestKick.velocity += clampedImpulse * 4.2;
  }

  const combatOverlay = createMechCombatActionOverlay({
    isHumanoidArchetype,
    onTriggerRecoil: triggerRecoil,
  });
  const weaponMountSync = createMechWeaponMountSync({
    rootObject,
    boundSlots,
    getHasAnimatedSinceRest: () => hasAnimatedSinceRest,
  });

  function resetToRestPose() {
    walkPhaseRadians = 0;
    currentMoveBlend = 0;
    targetTorsoYawRadians = 0;
    currentTorsoYawRadians = 0;
    targetTorsoPitchRadians = 0;
    currentTorsoPitchRadians = 0;
    recoilState.left.value = 0;
    recoilState.left.velocity = 0;
    recoilState.right.value = 0;
    recoilState.right.velocity = 0;
    recoilState.chestKick.value = 0;
    recoilState.chestKick.velocity = 0;
    combatOverlay.reset();
    hasAnimatedSinceRest = false;

    for (const binding of Object.values(boundSlots)) {
      applyBoneLocalRotations(binding, []);
      if (binding.bone.position) {
        if (typeof binding.bone.position.set === 'function') {
          binding.bone.position.set(binding.restPosition.x, binding.restPosition.y, binding.restPosition.z);
        } else {
          binding.bone.position.x = binding.restPosition.x;
          binding.bone.position.y = binding.restPosition.y;
          binding.bone.position.z = binding.restPosition.z;
        }
      }
    }
  }

  function update(deltaSeconds, inputState = {}) {
    hasAnimatedSinceRest = true;
    const safeDelta = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.05);
    idleTimeSeconds += safeDelta;

    const rawSpeed = Math.max(0, sanitizeFinite(inputState.moveSpeed, 0));
    const speedRatio = clampScalar(rawSpeed / maxRunSpeed, 0, 1.35);
    const desiredMoveBlend =
      inputState.isMoving === false ? 0 : clampScalar(speedRatio > 0.02 ? Math.max(0.28, speedRatio) : 0, 0, 1);

    currentMoveBlend = dampScalar(currentMoveBlend, desiredMoveBlend, 10.0, safeDelta);

    if (inputState.torsoAimYawRadians !== undefined) {
      setTorsoAim(inputState.torsoAimYawRadians, inputState.torsoAimPitchRadians ?? targetTorsoPitchRadians);
    }
    currentTorsoYawRadians = dampScalar(currentTorsoYawRadians, targetTorsoYawRadians, 11.0, safeDelta);
    currentTorsoPitchRadians = dampScalar(currentTorsoPitchRadians, targetTorsoPitchRadians, 11.0, safeDelta);

    const effectiveFrequency = baseWalkFrequency * (0.75 + 0.65 * Math.min(1.2, speedRatio));
    if (currentMoveBlend > 0.01) {
      walkPhaseRadians = (walkPhaseRadians + safeDelta * effectiveFrequency * Math.PI * 2) % (Math.PI * 2);
    }

    stepSpring(recoilState.left, 165, 0.68, safeDelta);
    stepSpring(recoilState.right, 165, 0.68, safeDelta);
    stepSpring(recoilState.chestKick, 130, 0.72, safeDelta);
    const combat = combatOverlay.evaluateCombatOverlay(safeDelta, idleTimeSeconds);

    const axes = profile.axes;
    const strideSin = Math.sin(walkPhaseRadians);
    const strideCos = Math.cos(walkPhaseRadians);
    const breathWave = Math.sin(idleTimeSeconds * (isHumanoidArchetype ? 2.4 : 1.7));

    // 1. 骨盆（Hips）
    const idleBobMeters = breathWave * (isHumanoidArchetype ? 0.012 : 0.032) * (1 - currentMoveBlend * 0.5);
    const walkBobMeters = Math.abs(strideSin) * hipBobMeters * currentMoveBlend;
    const totalHipDeltaY = (idleBobMeters + walkBobMeters + combat.hipY) * metersToBonePositionScale;
    const totalHipDeltaX = combat.hipX * metersToBonePositionScale;
    const totalHipDeltaZ = combat.hipZ * metersToBonePositionScale;

    if (boundSlots.hips && boundSlots.hips.bone.position) {
      const restPos = boundSlots.hips.restPosition;
      const nextX = restPos.x + totalHipDeltaX;
      const nextY = restPos.y + totalHipDeltaY;
      const nextZ = restPos.z + totalHipDeltaZ;
      if (typeof boundSlots.hips.bone.position.set === 'function') {
        boundSlots.hips.bone.position.set(nextX, nextY, nextZ);
      } else {
        boundSlots.hips.bone.position.x = nextX;
        boundSlots.hips.bone.position.y = nextY;
        boundSlots.hips.bone.position.z = nextZ;
      }
    }

    applyBoneLocalRotations(boundSlots.hips, [
      { axisSpec: axes.hips?.yawLeft, angleRadians: -strideSin * 0.08 * currentMoveBlend },
      { axisSpec: axes.hips?.pitchForward, angleRadians: 0.04 * currentMoveBlend + breathWave * 0.012 + combat.hipPitch },
      { axisSpec: axes.hips?.rollRight, angleRadians: strideSin * 0.055 * currentMoveBlend + combat.hipRoll },
    ]);

    // 2. 脊柱与胸甲炮塔
    const chestRecoilPitch = -clampScalar(recoilState.chestKick.value, -0.35, 0.35) * 0.42;
    const walkCounterTwist = isHumanoidArchetype ? strideSin * 0.12 * currentMoveBlend : 0;
    const effectiveSpineYaw = currentTorsoYawRadians + walkCounterTwist + combat.spineYaw;
    const effectiveSpinePitch = currentTorsoPitchRadians + combat.spinePitch;
    applyBoneLocalRotations(boundSlots.spine1, [
      { axisSpec: axes.spine1?.yawLeft, angleRadians: effectiveSpineYaw * 0.25 },
      { axisSpec: axes.spine1?.pitchForward, angleRadians: effectiveSpinePitch * 0.25 + chestRecoilPitch * 0.35 + breathWave * 0.015 },
    ]);
    applyBoneLocalRotations(boundSlots.spine2, [
      { axisSpec: axes.spine2?.yawLeft, angleRadians: effectiveSpineYaw * 0.35 },
      { axisSpec: axes.spine2?.pitchForward, angleRadians: effectiveSpinePitch * 0.35 + chestRecoilPitch * 0.45 },
    ]);
    applyBoneLocalRotations(boundSlots.chest, [
      { axisSpec: axes.chest?.yawLeft, angleRadians: effectiveSpineYaw * 0.4 },
      { axisSpec: axes.chest?.pitchForward, angleRadians: effectiveSpinePitch * 0.4 + chestRecoilPitch * 0.55 },
    ]);
    applyBoneLocalRotations(boundSlots.head, [
      { axisSpec: axes.head?.yawLeft, angleRadians: currentTorsoYawRadians * 0.22 - walkCounterTwist * 0.35 },
      { axisSpec: axes.head?.pitchForward, angleRadians: currentTorsoPitchRadians * 0.2 + combat.headPitch },
    ]);

    // 3. 双腿交替真迈步
    const leftThighAngle = strideSin * maxStrideRadians * currentMoveBlend + combat.leftThigh;
    const rightThighAngle = -strideSin * maxStrideRadians * currentMoveBlend + combat.rightThigh;
    const leftKneeBend = Math.max(0, strideCos * 0.72 + 0.14) * maxStrideRadians * 1.15 * currentMoveBlend + combat.leftKnee;
    const rightKneeBend = Math.max(0, -strideCos * 0.72 + 0.14) * maxStrideRadians * 1.15 * currentMoveBlend + combat.rightKnee;
    const leftFootPitch = (-leftThighAngle * 0.35 + leftKneeBend * 0.45) * currentMoveBlend;
    const rightFootPitch = (-rightThighAngle * 0.35 + rightKneeBend * 0.45) * currentMoveBlend;

    applyBoneLocalRotations(boundSlots.leftUpperLeg, [{ axisSpec: axes.leftUpperLeg?.swingForward, angleRadians: leftThighAngle }]);
    applyBoneLocalRotations(boundSlots.rightUpperLeg, [{ axisSpec: axes.rightUpperLeg?.swingForward, angleRadians: rightThighAngle }]);
    applyBoneLocalRotations(boundSlots.leftLowerLeg, [{ axisSpec: axes.leftLowerLeg?.bendBackward, angleRadians: leftKneeBend }]);
    applyBoneLocalRotations(boundSlots.rightLowerLeg, [{ axisSpec: axes.rightLowerLeg?.bendBackward, angleRadians: rightKneeBend }]);
    applyBoneLocalRotations(boundSlots.leftFoot, [{ axisSpec: axes.leftFoot?.pitchToeUp, angleRadians: leftFootPitch }]);
    applyBoneLocalRotations(boundSlots.rightFoot, [{ axisSpec: axes.rightFoot?.pitchToeUp, angleRadians: rightFootPitch }]);

    // 4. 双臂垂放与反相摆臂
    const leftArmRecoil = clampScalar(recoilState.left.value, -0.45, 0.75);
    const rightArmRecoil = clampScalar(recoilState.right.value, -0.45, 0.75);
    const armSwingGain = isHumanoidArchetype ? 0.92 : 0.62;
    const leftArmSwing = -strideSin * maxStrideRadians * armSwingGain * currentMoveBlend - leftArmRecoil * 0.55 + combat.leftArmPitch;
    const rightArmSwing = strideSin * maxStrideRadians * armSwingGain * currentMoveBlend - rightArmRecoil * 0.55 + combat.rightArmPitch;

    if (useModelSpaceArmProjection && (leftArmGeo.hasSpatialGeometry || rightArmGeo.hasSpatialGeometry)) {
      if (isHumanoidArchetype && boundSlots.leftClavicle) {
        applyBoneModelSpaceDelta(boundSlots.leftClavicle, createVecAxisAngleQuaternion(0, 0, -1, 0.07));
      }
      if (isHumanoidArchetype && boundSlots.rightClavicle) {
        applyBoneModelSpaceDelta(boundSlots.rightClavicle, createVecAxisAngleQuaternion(0, 0, 1, 0.07));
      }

      const leftDrop = options.armLowerAngleRadians !== undefined ? armLowerAngle : leftArmGeo.autoLowerAngle;
      const rightDrop = options.armLowerAngleRadians !== undefined ? armLowerAngle : rightArmGeo.autoLowerAngle;

      applyBoneModelSpaceDelta(
        boundSlots.leftUpperArm,
        multiplyQuaternions(createVecAxisAngleQuaternion(-1, 0, 0, leftArmSwing), createVecAxisAngleQuaternion(0, 0, -1, leftDrop))
      );
      applyBoneModelSpaceDelta(
        boundSlots.rightUpperArm,
        multiplyQuaternions(createVecAxisAngleQuaternion(-1, 0, 0, rightArmSwing), createVecAxisAngleQuaternion(0, 0, 1, rightDrop))
      );

      const leftElbowFlex = armElbowGuardAngle + Math.max(0, leftArmSwing) * 0.55 + Math.max(0, leftArmRecoil) * 0.35 + combat.leftElbow;
      const rightElbowFlex = armElbowGuardAngle + Math.max(0, rightArmSwing) * 0.55 + Math.max(0, rightArmRecoil) * 0.35 + combat.rightElbow;

      applyBoneModelSpaceDelta(
        boundSlots.leftLowerArm,
        leftArmGeo.isTPoseLike
          ? createVecAxisAngleQuaternion(0, -1, 0, leftElbowFlex)
          : createVecAxisAngleQuaternion(-1, 0, 0, leftElbowFlex)
      );
      applyBoneModelSpaceDelta(
        boundSlots.rightLowerArm,
        rightArmGeo.isTPoseLike
          ? createVecAxisAngleQuaternion(0, 1, 0, rightElbowFlex)
          : createVecAxisAngleQuaternion(-1, 0, 0, rightElbowFlex)
      );
    } else {
      applyBoneLocalRotations(boundSlots.leftUpperArm, [
        { axisSpec: axes.leftUpperArm?.lowerFromTPose, angleRadians: armLowerAngle },
        { axisSpec: axes.leftUpperArm?.pitchAfterLowered, angleRadians: leftArmSwing },
      ]);
      applyBoneLocalRotations(boundSlots.rightUpperArm, [
        { axisSpec: axes.rightUpperArm?.lowerFromTPose, angleRadians: armLowerAngle },
        { axisSpec: axes.rightUpperArm?.pitchAfterLowered, angleRadians: rightArmSwing },
      ]);
      applyBoneLocalRotations(boundSlots.leftLowerArm, [
        { axisSpec: axes.leftLowerArm?.flexForward, angleRadians: armElbowGuardAngle + Math.max(0, leftArmRecoil) * 0.35 + combat.leftElbow },
      ]);
      applyBoneLocalRotations(boundSlots.rightLowerArm, [
        { axisSpec: axes.rightLowerArm?.flexForward, angleRadians: armElbowGuardAngle + Math.max(0, rightArmRecoil) * 0.35 + combat.rightElbow },
      ]);
    }

    return {
      profileId: profile.profileId,
      metersToBonePositionScale,
      boundSlotCount: Object.keys(boundSlots).length,
      currentMoveBlend,
      walkPhaseRadians,
      hipDeltaYLocal: totalHipDeltaY,
      leftThighAngle,
      rightThighAngle,
      leftKneeBend,
      rightKneeBend,
      currentTorsoYawRadians,
      leftRecoilValue: leftArmRecoil,
      rightRecoilValue: rightArmRecoil,
      activeCombatAction: combatOverlay.getActiveActionType(),
      combatStance: combatOverlay.getStanceSnapshot(),
    };
  }

  return {
    profile,
    boundSlots,
    getBoundSlotNames: () => Object.keys(boundSlots),
    getBoneForSlot: (slotKey) => boundSlots[slotKey]?.bone || null,
    setTorsoAim,
    triggerRecoil,
    triggerCombatAction: combatOverlay.triggerCombatAction,
    setCombatStance: combatOverlay.setCombatStance,
    getCombatState: combatOverlay.getCombatState,
    resetToRestPose,
    update,
    captureWeaponMountRestPose: weaponMountSync.captureWeaponMountRestPose,
    clearWeaponMountRestPoseCache: weaponMountSync.clearWeaponMountRestPoseCache,
    syncExternalWeaponMount: weaponMountSync.syncExternalWeaponMount,
  };
}
