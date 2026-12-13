// MechRigProfilesAndMath.js — 71 骨机甲 / 50 骨人形 / 米制程序化骨架档案与纯数学四元数/层级变换内核（FTEngine v0.2.5.0 Phase L2B 拆解）。

export const MECH_COMBAT_ACTIONS = Object.freeze({
  ATTACK_LEFT_1: 'attack_left_1',
  ATTACK_LEFT_2: 'attack_left_2',
  ATTACK_LEFT_3: 'attack_left_3',
  ATTACK_RIGHT_1: 'attack_right_1',
  ATTACK_RIGHT_2: 'attack_right_2',
  ATTACK_RIGHT_3: 'attack_right_3',
  ATTACK_SHOULDER_CANNON: 'attack_shoulder_cannon',
  HIT_LIGHT: 'hit_light',
  HIT_HEAVY: 'hit_heavy',
  KNOCKDOWN_DEATH: 'knockdown_death',
  REVIVE_STANDUP: 'revive_standup',
  COMBAT_IDLE_STRESSED: 'combat_idle_stressed',
  USE_ITEM: 'use_item',
  GUARD_BRACE: 'guard_brace',
  EVADE_STEP: 'evade_step',
  VICTORY_POSE: 'victory_pose',
});

export const MECH_COMBAT_DURATIONS = Object.freeze({
  attack_left_1: 0.56,
  attack_left_2: 0.66,
  attack_left_3: 0.84,
  attack_right_1: 0.56,
  attack_right_2: 0.7,
  attack_right_3: 0.9,
  attack_shoulder_cannon: 1.05,
  hit_light: 0.36,
  hit_heavy: 0.65,
  knockdown_death: 0.9,
  revive_standup: 0.95,
  use_item: 0.85,
  guard_brace: 0.65,
  evade_step: 0.48,
  victory_pose: 1.2,
});

export const DEFAULT_SYNTY_MECH_71_RIG_PROFILE = Object.freeze({
  profileId: 'synty_mech_71',
  metersToBonePositionScale: 100,
  armLowerAngleRadians: 0.96,
  armElbowGuardAngleRadians: 0.42,
  slots: Object.freeze({
    root: 'Root',
    hips: 'Hips',
    spine1: 'Spine_01',
    spine2: 'Spine_02',
    chest: 'Spine_03',
    head: 'Head',
    leftUpperLeg: 'UpperLeg_L',
    rightUpperLeg: 'UpperLeg_R',
    leftLowerLeg: 'LowerLeg_L',
    rightLowerLeg: 'LowerLeg_R',
    leftFoot: 'Ankle_L',
    rightFoot: 'Ankle_R',
    leftUpperArm: 'Shoulder_L',
    rightUpperArm: 'Shoulder_R',
    leftLowerArm: 'Elbow_L',
    rightLowerArm: 'Elbow_R',
    leftHand: 'Hand_L',
    rightHand: 'Hand_R',
  }),
  axes: Object.freeze({
    hips: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'x', sign: 1 },
      rollRight: { localAxis: 'z', sign: 1 },
    }),
    spine1: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'z', sign: 1 },
    }),
    spine2: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'z', sign: -1 },
    }),
    chest: Object.freeze({
      yawLeft: { localAxis: 'x', sign: 1 },
      pitchForward: { localAxis: 'z', sign: -1 },
    }),
    head: Object.freeze({
      yawLeft: { localAxis: 'x', sign: 1 },
      pitchForward: { localAxis: 'z', sign: 1 },
    }),
    leftUpperLeg: Object.freeze({ swingForward: { localAxis: 'z', sign: -1 } }),
    rightUpperLeg: Object.freeze({ swingForward: { localAxis: 'z', sign: 1 } }),
    leftLowerLeg: Object.freeze({ bendBackward: { localAxis: 'x', sign: -1 } }),
    rightLowerLeg: Object.freeze({ bendBackward: { localAxis: 'x', sign: -1 } }),
    leftFoot: Object.freeze({ pitchToeUp: { localAxis: 'x', sign: 1 } }),
    rightFoot: Object.freeze({ pitchToeUp: { localAxis: 'x', sign: 1 } }),
    leftUpperArm: Object.freeze({
      lowerFromTPose: { localAxis: 'z', sign: -1 },
      pitchAfterLowered: { localAxis: 'y', sign: -1 },
    }),
    rightUpperArm: Object.freeze({
      lowerFromTPose: { localAxis: 'z', sign: 1 },
      pitchAfterLowered: { localAxis: 'y', sign: 1 },
    }),
    leftLowerArm: Object.freeze({ flexForward: { localAxis: 'x', sign: 1 } }),
    rightLowerArm: Object.freeze({ flexForward: { localAxis: 'x', sign: 1 } }),
  }),
});

export const DEFAULT_SYNTY_HUMANOID_50_RIG_PROFILE = Object.freeze({
  profileId: 'synty_humanoid_50',
  metersToBonePositionScale: 100,
  armLowerAngleRadians: 1.36,
  armElbowGuardAngleRadians: 0.26,
  slots: Object.freeze({
    ...DEFAULT_SYNTY_MECH_71_RIG_PROFILE.slots,
    leftClavicle: 'Clavicle_L',
    rightClavicle: 'Clavicle_R',
  }),
  axes: Object.freeze({
    hips: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'x', sign: 1 },
      rollRight: { localAxis: 'z', sign: 1 },
    }),
    spine1: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'x', sign: 1 },
    }),
    spine2: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'x', sign: 1 },
    }),
    chest: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'x', sign: 1 },
    }),
    head: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'x', sign: 1 },
    }),
    leftUpperLeg: Object.freeze({ swingForward: { localAxis: 'x', sign: 1 } }),
    rightUpperLeg: Object.freeze({ swingForward: { localAxis: 'x', sign: 1 } }),
    leftLowerLeg: Object.freeze({ bendBackward: { localAxis: 'z', sign: 1 } }),
    rightLowerLeg: Object.freeze({ bendBackward: { localAxis: 'z', sign: -1 } }),
    leftFoot: Object.freeze({ pitchToeUp: { localAxis: 'x', sign: 1 } }),
    rightFoot: Object.freeze({ pitchToeUp: { localAxis: 'x', sign: 1 } }),
    leftUpperArm: Object.freeze({
      lowerFromTPose: { localAxis: 'z', sign: 1 },
      pitchAfterLowered: { localAxis: 'x', sign: -1 },
    }),
    rightUpperArm: Object.freeze({
      lowerFromTPose: { localAxis: 'z', sign: -1 },
      pitchAfterLowered: { localAxis: 'x', sign: 1 },
    }),
    leftLowerArm: Object.freeze({ flexForward: { localAxis: 'x', sign: -1 } }),
    rightLowerArm: Object.freeze({ flexForward: { localAxis: 'x', sign: -1 } }),
  }),
});

export const DEFAULT_METRIC_PROCEDURAL_RIG_PROFILE = Object.freeze({
  profileId: 'metric_procedural',
  metersToBonePositionScale: 1,
  armLowerAngleRadians: 0.0,
  armElbowGuardAngleRadians: 0.25,
  slots: DEFAULT_SYNTY_MECH_71_RIG_PROFILE.slots,
  axes: Object.freeze({
    hips: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'x', sign: 1 },
      rollRight: { localAxis: 'z', sign: -1 },
    }),
    spine1: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'x', sign: 1 },
    }),
    spine2: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'x', sign: 1 },
    }),
    chest: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'x', sign: 1 },
    }),
    head: Object.freeze({
      yawLeft: { localAxis: 'y', sign: 1 },
      pitchForward: { localAxis: 'x', sign: 1 },
    }),
    leftUpperLeg: Object.freeze({ swingForward: { localAxis: 'x', sign: -1 } }),
    rightUpperLeg: Object.freeze({ swingForward: { localAxis: 'x', sign: -1 } }),
    leftLowerLeg: Object.freeze({ bendBackward: { localAxis: 'x', sign: 1 } }),
    rightLowerLeg: Object.freeze({ bendBackward: { localAxis: 'x', sign: 1 } }),
    leftFoot: Object.freeze({ pitchToeUp: { localAxis: 'x', sign: -1 } }),
    rightFoot: Object.freeze({ pitchToeUp: { localAxis: 'x', sign: -1 } }),
    leftUpperArm: Object.freeze({
      lowerFromTPose: { localAxis: 'z', sign: 0 },
      pitchAfterLowered: { localAxis: 'x', sign: -1 },
    }),
    rightUpperArm: Object.freeze({
      lowerFromTPose: { localAxis: 'z', sign: 0 },
      pitchAfterLowered: { localAxis: 'x', sign: -1 },
    }),
    leftLowerArm: Object.freeze({ flexForward: { localAxis: 'x', sign: -1 } }),
    rightLowerArm: Object.freeze({ flexForward: { localAxis: 'x', sign: -1 } }),
  }),
});

export const SLOT_FALLBACK_PATTERNS = Object.freeze({
  root: [/^root$/i],
  hips: [/^hips$/i, /pelvis/i, /mixamorig:?hips/i],
  spine1: [/^spine_?0?1$/i, /^spine$/i, /mixamorig:?spine$/i],
  spine2: [/^spine_?0?2$/i, /mixamorig:?spine1$/i],
  chest: [/^spine_?0?3$/i, /upperchest/i, /chest/i, /mixamorig:?spine2$/i],
  head: [/^head$/i, /mixamorig:?head$/i],
  leftUpperLeg: [/^upperleg_l$/i, /leftupleg/i, /thigh_l/i, /leg_l_upper/i],
  rightUpperLeg: [/^upperleg_r$/i, /rightupleg/i, /thigh_r/i, /leg_r_upper/i],
  leftLowerLeg: [/^lowerleg_l$/i, /leftleg$/i, /calf_l/i, /shin_l/i, /knee_l/i],
  rightLowerLeg: [/^lowerleg_r$/i, /rightleg$/i, /calf_r/i, /shin_r/i, /knee_r/i],
  leftFoot: [/^ankle_l$/i, /leftfoot/i, /foot_l/i],
  rightFoot: [/^ankle_r$/i, /rightfoot/i, /foot_r/i],
  leftUpperArm: [/^shoulder_l$/i, /leftarm$/i, /upperarm_l/i],
  rightUpperArm: [/^shoulder_r$/i, /rightarm$/i, /upperarm_r/i],
  leftLowerArm: [/^elbow_l$/i, /leftforearm/i, /lowerarm_l/i, /forearm_l/i],
  rightLowerArm: [/^elbow_r$/i, /rightforearm/i, /lowerarm_r/i, /forearm_r/i],
  leftHand: [/^hand_l$/i, /lefthand/i, /wrist_l/i],
  rightHand: [/^hand_r$/i, /righthand/i, /wrist_r/i],
});

export function clampScalar(value, minimumValue, maximumValue) {
  if (value < minimumValue) return minimumValue;
  if (value > maximumValue) return maximumValue;
  return value;
}

export function sanitizeFinite(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

export function dampScalar(currentValue, targetValue, dampingLambda, deltaSeconds) {
  if (deltaSeconds <= 0 || dampingLambda <= 0) return currentValue;
  const factor = 1 - Math.exp(-dampingLambda * deltaSeconds);
  return currentValue + (targetValue - currentValue) * factor;
}

export function createAxisAngleQuaternion(localAxis, angleRadians) {
  const halfAngle = angleRadians * 0.5;
  const sinHalf = Math.sin(halfAngle);
  const cosHalf = Math.cos(halfAngle);
  if (localAxis === 'x') return { x: sinHalf, y: 0, z: 0, w: cosHalf };
  if (localAxis === 'y') return { x: 0, y: sinHalf, z: 0, w: cosHalf };
  return { x: 0, y: 0, z: sinHalf, w: cosHalf };
}

export function multiplyQuaternions(firstQuat, secondQuat) {
  return {
    x:
      firstQuat.w * secondQuat.x +
      firstQuat.x * secondQuat.w +
      firstQuat.y * secondQuat.z -
      firstQuat.z * secondQuat.y,
    y:
      firstQuat.w * secondQuat.y -
      firstQuat.x * secondQuat.z +
      firstQuat.y * secondQuat.w +
      firstQuat.z * secondQuat.x,
    z:
      firstQuat.w * secondQuat.z +
      firstQuat.x * secondQuat.y -
      firstQuat.y * secondQuat.x +
      firstQuat.z * secondQuat.w,
    w:
      firstQuat.w * secondQuat.w -
      firstQuat.x * secondQuat.x -
      firstQuat.y * secondQuat.y -
      firstQuat.z * secondQuat.z,
  };
}

export function createVecAxisAngleQuaternion(axisX, axisY, axisZ, angleRadians) {
  const len = Math.hypot(axisX, axisY, axisZ) || 1;
  const halfAngle = angleRadians * 0.5;
  const sinHalf = Math.sin(halfAngle);
  return {
    x: (axisX / len) * sinHalf,
    y: (axisY / len) * sinHalf,
    z: (axisZ / len) * sinHalf,
    w: Math.cos(halfAngle),
  };
}

export function invertUnitQuaternion(q) {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}

export function normalizeQuaternionInPlace(q) {
  const lenSq = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
  if (lenSq <= 1e-12) {
    q.x = 0;
    q.y = 0;
    q.z = 0;
    q.w = 1;
    return q;
  }
  const invLen = 1 / Math.sqrt(lenSq);
  q.x *= invLen;
  q.y *= invLen;
  q.z *= invLen;
  q.w *= invLen;
  return q;
}

export function invertQuaternionInPlace(q) {
  normalizeQuaternionInPlace(q);
  q.x = -q.x;
  q.y = -q.y;
  q.z = -q.z;
  return q;
}

export function multiplyQuaternionsInto(a, b, out) {
  const ax = a.x;
  const ay = a.y;
  const az = a.z;
  const aw = a.w;
  const bx = b.x;
  const by = b.y;
  const bz = b.z;
  const bw = b.w;
  out.x = aw * bx + ax * bw + ay * bz - az * by;
  out.y = aw * by - ax * bz + ay * bw + az * bx;
  out.z = aw * bz + ax * by - ay * bx + az * bw;
  out.w = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

export function copyQuaternionFields(dst, src) {
  if (!dst || !src) return dst;
  if (typeof dst.copy === 'function') {
    dst.copy(src);
  } else if (typeof dst.set === 'function') {
    dst.set(src.x, src.y, src.z, src.w);
  } else {
    dst.x = src.x;
    dst.y = src.y;
    dst.z = src.z;
    dst.w = src.w;
  }
  return dst;
}

export function copyVector3Fields(dst, src) {
  if (!dst || !src) return dst;
  if (typeof dst.copy === 'function') {
    dst.copy(src);
  } else if (typeof dst.set === 'function') {
    dst.set(src.x, src.y, src.z);
  } else {
    dst.x = src.x;
    dst.y = src.y;
    dst.z = src.z;
  }
  return dst;
}

export function isDescendantOrSelf(node, ancestor) {
  let cursor = node;
  while (cursor) {
    if (cursor === ancestor) return true;
    cursor = cursor.parent || null;
  }
  return false;
}

export function rotateVectorByQuaternion(q, v) {
  const ix = q.w * v.x + q.y * v.z - q.z * v.y;
  const iy = q.w * v.y + q.z * v.x - q.x * v.z;
  const iz = q.w * v.z + q.x * v.y - q.y * v.x;
  const iw = -q.x * v.x - q.y * v.y - q.z * v.z;
  return {
    x: ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    y: iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    z: iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
  };
}

export function writeQuaternionToBone(bone, q) {
  if (!bone || !bone.quaternion) return;
  const length = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  const qx = q.x / length;
  const qy = q.y / length;
  const qz = q.z / length;
  const qw = q.w / length;
  if (typeof bone.quaternion.set === 'function') {
    bone.quaternion.set(qx, qy, qz, qw);
  } else {
    bone.quaternion.x = qx;
    bone.quaternion.y = qy;
    bone.quaternion.z = qz;
    bone.quaternion.w = qw;
  }
}

export function computeModelRestTransform(node, rootObject) {
  const chain = [];
  let cursor = node;
  while (cursor && cursor !== rootObject) {
    chain.push(cursor);
    cursor = cursor.parent || null;
  }
  let quat = { x: 0, y: 0, z: 0, w: 1 };
  let pos = { x: 0, y: 0, z: 0 };
  let scale = { x: 1, y: 1, z: 1 };
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const cur = chain[i];
    const lp = cur.position || { x: 0, y: 0, z: 0 };
    const lq = cur.quaternion || { x: 0, y: 0, z: 0, w: 1 };
    const ls = cur.scale || { x: 1, y: 1, z: 1 };
    const scaled = {
      x: sanitizeFinite(lp.x, 0) * scale.x,
      y: sanitizeFinite(lp.y, 0) * scale.y,
      z: sanitizeFinite(lp.z, 0) * scale.z,
    };
    const rotated = rotateVectorByQuaternion(quat, scaled);
    pos = { x: pos.x + rotated.x, y: pos.y + rotated.y, z: pos.z + rotated.z };
    const rawQ = {
      x: sanitizeFinite(lq.x, 0),
      y: sanitizeFinite(lq.y, 0),
      z: sanitizeFinite(lq.z, 0),
      w: sanitizeFinite(lq.w, 1),
    };
    const qLen = Math.hypot(rawQ.x, rawQ.y, rawQ.z, rawQ.w) || 1;
    quat = multiplyQuaternions(quat, {
      x: rawQ.x / qLen,
      y: rawQ.y / qLen,
      z: rawQ.z / qLen,
      w: rawQ.w / qLen,
    });
    scale = {
      x: scale.x * sanitizeFinite(ls.x, 1),
      y: scale.y * sanitizeFinite(ls.y, 1),
      z: scale.z * sanitizeFinite(ls.z, 1),
    };
  }
  const finalLen = Math.hypot(quat.x, quat.y, quat.z, quat.w) || 1;
  return {
    modelRestPosition: pos,
    modelRestQuaternion: {
      x: quat.x / finalLen,
      y: quat.y / finalLen,
      z: quat.z / finalLen,
      w: quat.w / finalLen,
    },
  };
}

export function applyBoneModelSpaceDelta(boneBinding, modelSpaceDeltaQuat) {
  if (!boneBinding || !boneBinding.bone || !boneBinding.bone.quaternion) return;
  const invRestWorld = invertUnitQuaternion(boneBinding.modelRestQuaternion);
  const localDelta = multiplyQuaternions(
    multiplyQuaternions(invRestWorld, modelSpaceDeltaQuat),
    boneBinding.modelRestQuaternion
  );
  const finalQuat = multiplyQuaternions(boneBinding.restQuaternion, localDelta);
  writeQuaternionToBone(boneBinding.bone, finalQuat);
}

export function applyBoneLocalRotations(boneBinding, rotationSteps) {
  if (!boneBinding || !boneBinding.bone || !boneBinding.bone.quaternion) return;
  let resultQuat = { ...boneBinding.restQuaternion };
  for (const step of rotationSteps) {
    if (!step.axisSpec || !step.axisSpec.sign || Math.abs(step.angleRadians) < 1e-6) {
      continue;
    }
    const deltaQuat = createAxisAngleQuaternion(
      step.axisSpec.localAxis,
      step.angleRadians * step.axisSpec.sign
    );
    resultQuat = multiplyQuaternions(resultQuat, deltaQuat);
  }
  writeQuaternionToBone(boneBinding.bone, resultQuat);
}

export function collectAllNodes(rootNode) {
  const nodes = [];
  const stack = [rootNode];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    nodes.push(current);
    const children = Array.isArray(current.children) ? current.children : [];
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push(children[i]);
    }
  }
  return nodes;
}

export function buildRigProfileFromRigMapJson(rigMapJson, archetype = 'mech') {
  if (!rigMapJson || typeof rigMapJson !== 'object') {
    return archetype === 'humanoid'
      ? DEFAULT_SYNTY_HUMANOID_50_RIG_PROFILE
      : DEFAULT_SYNTY_MECH_71_RIG_PROFILE;
  }

  if (archetype === 'humanoid' && rigMapJson.humanoid50BoneCompanion) {
    const companion = rigMapJson.humanoid50BoneCompanion;
    const keyAxes = companion.keyAxes || {};
    const pick = (slotKey, fallbackSpec) =>
      keyAxes[slotKey]
        ? { localAxis: keyAxes[slotKey].localAxis, sign: keyAxes[slotKey].sign }
        : fallbackSpec;

    const base = DEFAULT_SYNTY_HUMANOID_50_RIG_PROFILE;
    return {
      ...base,
      metersToBonePositionScale: sanitizeFinite(
        companion.metersToBonePositionScale,
        base.metersToBonePositionScale
      ),
      slots: { ...base.slots, ...(companion.slots || {}) },
      axes: {
        ...base.axes,
        hips: { ...base.axes.hips, yawLeft: pick('hips', base.axes.hips.yawLeft) },
        spine1: { ...base.axes.spine1, yawLeft: pick('spine1', base.axes.spine1.yawLeft) },
        spine2: { ...base.axes.spine2, yawLeft: pick('spine2', base.axes.spine2.yawLeft) },
        chest: { ...base.axes.chest, yawLeft: pick('chest', base.axes.chest.yawLeft) },
        leftUpperLeg: { swingForward: pick('leftUpperLeg', base.axes.leftUpperLeg.swingForward) },
        rightUpperLeg: { swingForward: pick('rightUpperLeg', base.axes.rightUpperLeg.swingForward) },
        leftLowerLeg: { bendBackward: pick('leftLowerLeg', base.axes.leftLowerLeg.bendBackward) },
        rightLowerLeg: { bendBackward: pick('rightLowerLeg', base.axes.rightLowerLeg.bendBackward) },
        leftUpperArm: {
          lowerFromTPose: pick('leftUpperArm', base.axes.leftUpperArm.lowerFromTPose),
          pitchAfterLowered: base.axes.leftUpperArm.pitchAfterLowered,
        },
        rightUpperArm: {
          lowerFromTPose: pick('rightUpperArm', base.axes.rightUpperArm.lowerFromTPose),
          pitchAfterLowered: base.axes.rightUpperArm.pitchAfterLowered,
        },
      },
    };
  }

  const base = DEFAULT_SYNTY_MECH_71_RIG_PROFILE;
  const boneAxes = rigMapJson.boneAxes || {};
  const extractRec = (slotKey, actionKey, fallback) => {
    const rec = boneAxes[slotKey]?.recommendedAxes?.[actionKey];
    return rec && rec.localAxis && Number.isFinite(rec.sign)
      ? { localAxis: rec.localAxis, sign: rec.sign }
      : fallback;
  };

  return {
    ...base,
    metersToBonePositionScale: sanitizeFinite(
      rigMapJson.coordinateSystem?.metersToBonePositionScale,
      base.metersToBonePositionScale
    ),
    slots: { ...base.slots, ...(rigMapJson.slots || {}) },
    axes: {
      hips: {
        yawLeft: extractRec('hips', 'yawLeft', base.axes.hips.yawLeft),
        pitchForward: extractRec('hips', 'pitchForward', base.axes.hips.pitchForward),
        rollRight: extractRec('hips', 'rollRight', base.axes.hips.rollRight),
      },
      spine1: {
        yawLeft: extractRec('spine1', 'yawLeft', base.axes.spine1.yawLeft),
        pitchForward: extractRec('spine1', 'pitchForward', base.axes.spine1.pitchForward),
      },
      spine2: {
        yawLeft: extractRec('spine2', 'yawLeft', base.axes.spine2.yawLeft),
        pitchForward: extractRec('spine2', 'pitchForward', base.axes.spine2.pitchForward),
      },
      chest: {
        yawLeft: extractRec('chest', 'yawLeft', base.axes.chest.yawLeft),
        pitchForward: extractRec('chest', 'pitchForward', base.axes.chest.pitchForward),
      },
      head: {
        yawLeft: extractRec('head', 'yawLeft', base.axes.head.yawLeft),
        pitchForward: extractRec('head', 'pitchForward', base.axes.head.pitchForward),
      },
      leftUpperLeg: { swingForward: extractRec('leftUpperLeg', 'swingForward', base.axes.leftUpperLeg.swingForward) },
      rightUpperLeg: { swingForward: extractRec('rightUpperLeg', 'swingForward', base.axes.rightUpperLeg.swingForward) },
      leftLowerLeg: { bendBackward: extractRec('leftLowerLeg', 'bendBackward', base.axes.leftLowerLeg.bendBackward) },
      rightLowerLeg: { bendBackward: extractRec('rightLowerLeg', 'bendBackward', base.axes.rightLowerLeg.bendBackward) },
      leftFoot: { pitchToeUp: extractRec('leftFoot', 'pitchToeUp', base.axes.leftFoot.pitchToeUp) },
      rightFoot: { pitchToeUp: extractRec('rightFoot', 'pitchToeUp', base.axes.rightFoot.pitchToeUp) },
      leftUpperArm: {
        lowerFromTPose: extractRec('leftUpperArm', 'lowerFromTPose', base.axes.leftUpperArm.lowerFromTPose),
        pitchAfterLowered: extractRec('leftUpperArm', 'pitchAfterLowered', base.axes.leftUpperArm.pitchAfterLowered),
      },
      rightUpperArm: {
        lowerFromTPose: extractRec('rightUpperArm', 'lowerFromTPose', base.axes.rightUpperArm.lowerFromTPose),
        pitchAfterLowered: extractRec('rightUpperArm', 'pitchAfterLowered', base.axes.rightUpperArm.pitchAfterLowered),
      },
      leftLowerArm: { flexForward: extractRec('leftLowerArm', 'flexForward', base.axes.leftLowerArm.flexForward) },
      rightLowerArm: { flexForward: extractRec('rightLowerArm', 'flexForward', base.axes.rightLowerArm.flexForward) },
    },
  };
}

export function resolveRigProfile(allNodes, options) {
  if (options.rigMap) {
    const archetype = options.archetype === 'humanoid' ? 'humanoid' : 'mech';
    return buildRigProfileFromRigMapJson(options.rigMap, archetype);
  }
  if (options.rigPreset === 'mech71') return DEFAULT_SYNTY_MECH_71_RIG_PROFILE;
  if (options.rigPreset === 'humanoid50') return DEFAULT_SYNTY_HUMANOID_50_RIG_PROFILE;
  if (options.rigPreset === 'procedural') return DEFAULT_METRIC_PROCEDURAL_RIG_PROFILE;

  const hasCockpitOrReverseAnkle = allNodes.some((node) =>
    /^(CockpitDoor|AnkleReverse_L|Exhaust_c_01)$/i.test(String(node?.name || ''))
  );
  if (hasCockpitOrReverseAnkle) return DEFAULT_SYNTY_MECH_71_RIG_PROFILE;

  const hasCentimeterArmature = allNodes.some((node) => {
    const scale = node?.scale;
    return (
      scale &&
      Math.abs(scale.x - 0.01) < 0.002 &&
      Math.abs(scale.y - 0.01) < 0.002 &&
      Math.abs(scale.z - 0.01) < 0.002
    );
  });
  if (hasCentimeterArmature) {
    return options.archetype === 'mech'
      ? DEFAULT_SYNTY_MECH_71_RIG_PROFILE
      : DEFAULT_SYNTY_HUMANOID_50_RIG_PROFILE;
  }

  return DEFAULT_METRIC_PROCEDURAL_RIG_PROFILE;
}
