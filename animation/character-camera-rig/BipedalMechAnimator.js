// BipedalMechAnimator.js — 71 骨双足机甲与 50 骨 Synty 低面人形通用程序化骨骼驱动构件。
// 核心设计：
//   1. 原生兼容 AssetDev 产出的 SharedAssets/reports/synty-mech-71bone-rig-map.json，并内置 71 骨机甲 / 50 骨人形 / 米制程序化三套完整轴向预设 + 骨名正则模糊匹配兜底。
//   2. 严禁直接覆写 bone.rotation.set(...)：初始化缓存 restQuaternion / restPosition，每帧严格按 restQuaternion * deltaQuaternion 叠加增量。
//   3. 自动适配 Armature 0.01 厘米空间（metersToBonePositionScale = 100），并支持外挂武器世界空间跟随同步（免疫百倍缩小陷阱）。
//   4. 内置 4 套核心程序化骨骼态：idle（呼吸/液压重心）、walk/run（真双足交替迈步+骨盆颠簸侧倾+反相摆臂）、torsoAim（上身独立炮塔追踪）、recoil（开火炮臂后坐力回弹）。

/**
 * 71 骨双足机甲与人形通用战斗动作通道常量（决策 #39）。
 */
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

const MECH_COMBAT_DURATIONS = Object.freeze({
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

/**
 * 71 骨 Synty 双足机甲（SM_Veh_Mech_01~06）实测骨骼轴向预设（对齐 synty-mech-71bone-rig-map.json）。
 */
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

/**
 * 50 骨 Synty 人形角色（Apocalypse 幸存者/村民 & MechPilot）实测骨骼轴向预设。
 */
export const DEFAULT_SYNTY_HUMANOID_50_RIG_PROFILE = Object.freeze({
  profileId: 'synty_humanoid_50',
  metersToBonePositionScale: 100,
  // 实测 SM_Chr_* 原始 T-Pose 约 86.6°，下拉 1.36 rad（~78°）使双臂自然贴近体侧（夹角 ≤ 12°），根治 A 姿势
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
    // SM_Chr_* 实测：localY 为手臂骨长轴（严禁绕 Y 摆臂），垂放后 localX 对齐世界左右轴，绕 X 才做前后自然摆臂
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

/**
 * 标准米制 Y-up 程序化双足骨架预设（用于 --no-commercial 无商业素材回退机甲与人形）。
 */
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
    // 右手系标准 +Z 正前、+Y 向上：大腿向前抬绕 -X，膝盖向后弯绕 +X，脚尖上抬绕 -X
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

/**
 * 跨引擎骨名正则兜底表（兼容 Synty、Mixamo、UE Mannequin、通用命名）。
 */
const SLOT_FALLBACK_PATTERNS = Object.freeze({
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

function clampScalar(value, minimumValue, maximumValue) {
  if (value < minimumValue) return minimumValue;
  if (value > maximumValue) return maximumValue;
  return value;
}

function sanitizeFinite(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function dampScalar(currentValue, targetValue, dampingLambda, deltaSeconds) {
  if (deltaSeconds <= 0 || dampingLambda <= 0) return currentValue;
  const factor = 1 - Math.exp(-dampingLambda * deltaSeconds);
  return currentValue + (targetValue - currentValue) * factor;
}

/**
 * 纯数学绕单主轴构造单位四元数（零 Three.js 依赖）。
 */
function createAxisAngleQuaternion(localAxis, angleRadians) {
  const halfAngle = angleRadians * 0.5;
  const sinHalf = Math.sin(halfAngle);
  const cosHalf = Math.cos(halfAngle);
  if (localAxis === 'x') return { x: sinHalf, y: 0, z: 0, w: cosHalf };
  if (localAxis === 'y') return { x: 0, y: sinHalf, z: 0, w: cosHalf };
  return { x: 0, y: 0, z: sinHalf, w: cosHalf };
}

/**
 * 纯数学四元数乘法 qA * qB。
 */
function multiplyQuaternions(firstQuat, secondQuat) {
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

function createVecAxisAngleQuaternion(axisX, axisY, axisZ, angleRadians) {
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

function invertUnitQuaternion(q) {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}

function normalizeQuaternionInPlace(q) {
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

function invertQuaternionInPlace(q) {
  normalizeQuaternionInPlace(q);
  q.x = -q.x;
  q.y = -q.y;
  q.z = -q.z;
  return q;
}

function multiplyQuaternionsInto(a, b, out) {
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

function copyQuaternionFields(dst, src) {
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

function copyVector3Fields(dst, src) {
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

function isDescendantOrSelf(node, ancestor) {
  let cursor = node;
  while (cursor) {
    if (cursor === ancestor) return true;
    cursor = cursor.parent || null;
  }
  return false;
}

function rotateVectorByQuaternion(q, v) {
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

function writeQuaternionToBone(bone, q) {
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

/**
 * 沿父链累积计算节点在模型根空间（不含 rootObject 自身世界旋转）下的绑定世界位置与世界四元数。
 */
function computeModelRestTransform(node, rootObject) {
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

/**
 * 将模型空间增量旋转 Q_model_delta 通过骨骼 modelRestQuaternion 逆变换精确映射到骨骼局部空间：
 *   Q_local = restQuaternion * (inv(modelRestQuaternion) * Q_model_delta * modelRestQuaternion)
 * 彻底免疫各模型不同的 FBX 骨骼局部轴向（根治 Synty 50 骨 A 姿势与原地拧臂缺陷）。
 */
function applyBoneModelSpaceDelta(boneBinding, modelSpaceDeltaQuat) {
  if (!boneBinding || !boneBinding.bone || !boneBinding.bone.quaternion) return;
  const invRestWorld = invertUnitQuaternion(boneBinding.modelRestQuaternion);
  const localDelta = multiplyQuaternions(
    multiplyQuaternions(invRestWorld, modelSpaceDeltaQuat),
    boneBinding.modelRestQuaternion
  );
  const finalQuat = multiplyQuaternions(boneBinding.restQuaternion, localDelta);
  writeQuaternionToBone(boneBinding.bone, finalQuat);
}

/**
 * 将增量旋转列表按右乘叠加到骨骼的 restQuaternion 上并写回 bone.quaternion。
 * @param {object} boneBinding - 含 bone 与 restQuaternion 的绑定记录。
 * @param {Array<{ axisSpec: { localAxis: string, sign: number } | undefined, angleRadians: number }>} rotationSteps - 增量旋转列表。
 */
function applyBoneLocalRotations(boneBinding, rotationSteps) {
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

function collectAllNodes(rootNode) {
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

/**
 * 将外部传入的 AssetDev 71 骨真源 JSON（synty-mech-71bone-rig-map.json）转换为驱动档案。
 * @param {object} rigMapJson - 71 骨映射 JSON 对象。
 * @param {'mech' | 'humanoid'} [archetype='mech'] - 目标骨架类型。
 * @returns {object} 标准化驱动档案。
 */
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
          // 强制保留修正后的前后摆臂局部轴（避免旧 JSON 中指向骨长轴的 y 覆盖导致只拧臂不摆臂）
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
      leftUpperLeg: {
        swingForward: extractRec('leftUpperLeg', 'swingForward', base.axes.leftUpperLeg.swingForward),
      },
      rightUpperLeg: {
        swingForward: extractRec('rightUpperLeg', 'swingForward', base.axes.rightUpperLeg.swingForward),
      },
      leftLowerLeg: {
        bendBackward: extractRec('leftLowerLeg', 'bendBackward', base.axes.leftLowerLeg.bendBackward),
      },
      rightLowerLeg: {
        bendBackward: extractRec('rightLowerLeg', 'bendBackward', base.axes.rightLowerLeg.bendBackward),
      },
      leftFoot: {
        pitchToeUp: extractRec('leftFoot', 'pitchToeUp', base.axes.leftFoot.pitchToeUp),
      },
      rightFoot: {
        pitchToeUp: extractRec('rightFoot', 'pitchToeUp', base.axes.rightFoot.pitchToeUp),
      },
      leftUpperArm: {
        lowerFromTPose: extractRec('leftUpperArm', 'lowerFromTPose', base.axes.leftUpperArm.lowerFromTPose),
        pitchAfterLowered: extractRec(
          'leftUpperArm',
          'pitchAfterLowered',
          base.axes.leftUpperArm.pitchAfterLowered
        ),
      },
      rightUpperArm: {
        lowerFromTPose: extractRec('rightUpperArm', 'lowerFromTPose', base.axes.rightUpperArm.lowerFromTPose),
        pitchAfterLowered: extractRec(
          'rightUpperArm',
          'pitchAfterLowered',
          base.axes.rightUpperArm.pitchAfterLowered
        ),
      },
      leftLowerArm: {
        flexForward: extractRec('leftLowerArm', 'flexForward', base.axes.leftLowerArm.flexForward),
      },
      rightLowerArm: {
        flexForward: extractRec('rightLowerArm', 'flexForward', base.axes.rightLowerArm.flexForward),
      },
    },
  };
}

/**
 * 自动识别节点子树属于 71 骨机甲、50 骨人形还是米制程序化骨架。
 */
function resolveRigProfile(allNodes, options) {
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
  if (hasCockpitOrReverseAnkle) {
    return DEFAULT_SYNTY_MECH_71_RIG_PROFILE;
  }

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

/**
 * 创建 71 骨双足机甲与低面人形通用程序化骨骼动画驱动器。
 * @param {object} rootObject - 角色/机甲根节点（须已由 cloneSkinnedHierarchy 完成骨架解耦）。
 * @param {{ rigMap?: object | null, rigPreset?: 'auto' | 'mech71' | 'humanoid50' | 'procedural', archetype?: 'mech' | 'humanoid', walkCycleFrequencyHz?: number, maxRunSpeedMetersPerSecond?: number, strideAmplitudeRadians?: number, hipBobMeters?: number, armLowerAngleRadians?: number }} [options] - 驱动参数。
 * @returns {object} BipedalMechAnimator 实例。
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

  // 解析全部逻辑槽位并缓存 restQuaternion / restPosition（严禁破坏原始绑定姿态）
  const boundSlots = {};
  const nodeByLowerName = new Map();
  for (const node of allNodes) {
    const name = String(node?.name || '');
    if (name && !nodeByLowerName.has(name.toLowerCase())) {
      nodeByLowerName.set(name.toLowerCase(), node);
    }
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
    if (matchedNode) {
      const rawQuat = matchedNode.quaternion || { x: 0, y: 0, z: 0, w: 1 };
      const rawPos = matchedNode.position || { x: 0, y: 0, z: 0 };
      const { modelRestPosition, modelRestQuaternion } = computeModelRestTransform(
        matchedNode,
        rootObject
      );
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
  }

  // 额外绑定锁骨槽位（可选，用于 50 骨人形松弛垂肩，进一步消除僵硬 A 姿势）
  for (const [clavicleSlot, regex] of [
    ['leftClavicle', /^(Clavicle_L|LeftShoulder|mixamorig:?LeftShoulder)$/i],
    ['rightClavicle', /^(Clavicle_R|RightShoulder|mixamorig:?RightShoulder)$/i],
  ]) {
    const clavNode =
      nodeByLowerName.get(String(profile.slots?.[clavicleSlot] || '').toLowerCase()) ||
      allNodes.find((n) => regex.test(String(n?.name || '')));
    if (clavNode && !boundSlots[clavicleSlot]) {
      const rawQuat = clavNode.quaternion || { x: 0, y: 0, z: 0, w: 1 };
      const rawPos = clavNode.position || { x: 0, y: 0, z: 0 };
      const { modelRestPosition, modelRestQuaternion } = computeModelRestTransform(
        clavNode,
        rootObject
      );
      boundSlots[clavicleSlot] = {
        slotKey: clavicleSlot,
        bone: clavNode,
        boneName: clavNode.name || clavicleSlot,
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
  }

  // 自动测量左右上肢绑定姿态（T-Pose / A-Pose / 垂臂），为世界空间投影摆臂计算精准垂放角（夹角 <= 12°）
  function measureArmRestGeometry(upperSlot, lowerSlot, handSlot) {
    const upper = boundSlots[upperSlot];
    const distal = boundSlots[handSlot] || boundSlots[lowerSlot];
    if (!upper || !distal) {
      return { hasSpatialGeometry: false, isTPoseLike: true, autoLowerAngle: armLowerAngle };
    }
    const dx = distal.modelRestPosition.x - upper.modelRestPosition.x;
    const dy = distal.modelRestPosition.y - upper.modelRestPosition.y;
    const dz = distal.modelRestPosition.z - upper.modelRestPosition.z;
    const span = Math.hypot(dx, dy, dz);
    if (span < 0.05) {
      return { hasSpatialGeometry: false, isTPoseLike: true, autoLowerAngle: armLowerAngle };
    }
    // 测量当前臂向量相对垂直向下 (-Y) 的张角：T-Pose ≈ 90°(1.57rad)，A-Pose ≈ 45°(0.79rad)
    const restSpreadFromDown = Math.atan2(Math.abs(dx), Math.max(0.001, -dy));
    const targetSideClearance = isHumanoidArchetype ? 0.16 : 0.34; // 人形自然贴身 ~9°，重装机甲留 ~19° 护甲间隙
    const autoLowerAngle = Math.max(0, restSpreadFromDown - targetSideClearance);
    return {
      hasSpatialGeometry: true,
      isTPoseLike: Math.abs(dx) > Math.abs(dy) * 0.65,
      autoLowerAngle,
    };
  }

  const leftArmGeo = measureArmRestGeometry('leftUpperArm', 'leftLowerArm', 'leftHand');
  const rightArmGeo = measureArmRestGeometry('rightUpperArm', 'rightLowerArm', 'rightHand');
  const useModelSpaceArmProjection =
    options.useModelSpaceArmProjection !== false &&
    (isHumanoidArchetype || (leftArmGeo.hasSpatialGeometry && rightArmGeo.hasSpatialGeometry));

  // 运行期动画状态
  let idleTimeSeconds = 0;
  let walkPhaseRadians = 0;
  let currentMoveBlend = 0;
  let targetTorsoYawRadians = 0;
  let currentTorsoYawRadians = 0;
  let targetTorsoPitchRadians = 0;
  let currentTorsoPitchRadians = 0;
  let hasAnimatedSinceRest = false;

  // 外挂武器挂点零 GC 复用缓存（首次传入 threeNamespace 时懒初始化）
  let weaponMountScratchNamespace = null;
  let weaponMountScratch = null;
  const weaponMountRestInvCache = new Map();

  function ensureWeaponMountScratch(threeNamespace) {
    if (!weaponMountScratch || weaponMountScratchNamespace !== threeNamespace) {
      weaponMountScratchNamespace = threeNamespace;
      weaponMountScratch = {
        worldPos: new threeNamespace.Vector3(),
        worldQuat: new threeNamespace.Quaternion(),
        parentWorldQuatInv: new threeNamespace.Quaternion(),
        localQuat: new threeNamespace.Quaternion(),
      };
    }
    return weaponMountScratch;
  }

  // 左右炮臂后坐力二阶阻尼弹簧状态
  const recoilState = {
    left: { value: 0, velocity: 0 },
    right: { value: 0, velocity: 0 },
    chestKick: { value: 0, velocity: 0 },
  };

  // 全套战斗动作通道与持续战斗架势状态（零破坏既有待机/行走驱动）
  const combatStance = {
    stressed: false,
    guarding: false,
    downed: false,
  };
  let activeCombatAction = null;

  function triggerCombatAction(actionType, actionOptions = {}) {
    const type = String(actionType || '');
    if (!Object.values(MECH_COMBAT_ACTIONS).includes(type)) return false;

    if (type === MECH_COMBAT_ACTIONS.COMBAT_IDLE_STRESSED) {
      combatStance.stressed = true;
      return true;
    }

    const isKnockdown = type === MECH_COMBAT_ACTIONS.KNOCKDOWN_DEATH;
    const isRevive = type === MECH_COMBAT_ACTIONS.REVIVE_STANDUP;
    const durationSec = Math.max(
      0.1,
      sanitizeFinite(actionOptions.durationSec, MECH_COMBAT_DURATIONS[type] || 0.65)
    );

    if (isKnockdown) combatStance.downed = true;
    if (isRevive) combatStance.downed = false;

    activeCombatAction = {
      type,
      elapsed: 0,
      durationSec,
      clampWhenFinished:
        actionOptions.clampWhenFinished !== undefined ? Boolean(actionOptions.clampWhenFinished) : isKnockdown,
      intensity: clampScalar(sanitizeFinite(actionOptions.intensity, 1.0), 0.3, 1.6),
      onComplete: typeof actionOptions.onComplete === 'function' ? actionOptions.onComplete : null,
      completedNotified: false,
    };

    if (type === MECH_COMBAT_ACTIONS.ATTACK_SHOULDER_CANNON) {
      triggerRecoil('both', 1.35 * activeCombatAction.intensity);
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_LEFT_2) {
      triggerRecoil('left', 1.0 * activeCombatAction.intensity);
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_RIGHT_2) {
      triggerRecoil('right', 1.15 * activeCombatAction.intensity);
    }
    return true;
  }

  function setCombatStance(patch = {}) {
    if (patch.stressed !== undefined) combatStance.stressed = Boolean(patch.stressed);
    if (patch.guarding !== undefined) combatStance.guarding = Boolean(patch.guarding);
    if (patch.downed !== undefined) {
      combatStance.downed = Boolean(patch.downed);
      if (!combatStance.downed && activeCombatAction?.type === MECH_COMBAT_ACTIONS.KNOCKDOWN_DEATH) {
        activeCombatAction = null;
      }
    }
    return { ...combatStance };
  }

  function evaluateCombatOverlay(deltaSeconds) {
    const out = {
      hipY: 0,
      hipX: 0,
      hipZ: 0,
      hipPitch: 0,
      hipRoll: 0,
      spineYaw: 0,
      spinePitch: 0,
      headPitch: 0,
      leftThigh: 0,
      rightThigh: 0,
      leftKnee: 0,
      rightKnee: 0,
      leftArmPitch: 0,
      rightArmPitch: 0,
      leftElbow: 0,
      rightElbow: 0,
    };

    // 1. 持续战斗架势叠加（残血/高热 HT>=80% 轻度颤抖、架盾防姿、持续倒机定格）
    if (combatStance.stressed) {
      const tremor = Math.sin(idleTimeSeconds * 16.0) * 0.035;
      out.hipY -= isHumanoidArchetype ? 0.04 : 0.09;
      out.spinePitch += 0.14 + tremor * 0.6;
      out.hipRoll += tremor;
      out.leftElbow += 0.22;
      out.rightElbow += 0.22;
    }
    if (combatStance.guarding) {
      out.hipY -= isHumanoidArchetype ? 0.08 : 0.16;
      out.spinePitch += 0.16;
      out.spineYaw -= 0.26;
      out.leftArmPitch += 0.92;
      out.leftElbow += 0.85;
      out.leftKnee += 0.28;
      out.rightKnee += 0.24;
    }

    if (!activeCombatAction) {
      if (combatStance.downed) {
        out.hipY -= isHumanoidArchetype ? 0.48 : 0.82;
        out.hipPitch += 0.68;
        out.spinePitch += 0.42;
        out.headPitch += 0.35;
        out.leftThigh += 0.72;
        out.rightThigh += 0.72;
        out.leftKnee += 1.38;
        out.rightKnee += 1.38;
        out.leftArmPitch -= 0.28;
        out.rightArmPitch -= 0.28;
      }
      return out;
    }

    activeCombatAction.elapsed += deltaSeconds;
    const rawT = activeCombatAction.elapsed / activeCombatAction.durationSec;
    const t = clampScalar(rawT, 0, 1);
    const k = activeCombatAction.intensity;
    const bell = Math.sin(t * Math.PI);
    const strike = t < 0.38 ? Math.sin((t / 0.38) * Math.PI * 0.5) : Math.cos(((t - 0.38) / 0.62) * Math.PI * 0.5);
    const smoothIn = t * t * (3 - 2 * t);
    const type = activeCombatAction.type;

    if (type === MECH_COMBAT_ACTIONS.ATTACK_LEFT_1) {
      // 左臂横扫
      out.spineYaw -= (0.45 * Math.sin(t * Math.PI * 2)) * k;
      out.leftArmPitch += (0.95 * bell) * k;
      out.leftElbow += (0.52 * bell) * k;
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_LEFT_2) {
      // 左臂抬炮点射
      out.leftArmPitch += (1.28 * strike) * k;
      out.leftElbow += (0.28 * strike) * k;
      out.spineYaw -= 0.22 * strike * k;
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_LEFT_3) {
      // 左臂重砸
      const slam = t < 0.45 ? 1.55 * (t / 0.45) : 1.55 - 1.9 * ((t - 0.45) / 0.55);
      out.leftArmPitch += slam * k;
      out.spinePitch += (t > 0.45 ? 0.34 * Math.sin(((t - 0.45) / 0.55) * Math.PI) : -0.18 * (t / 0.45)) * k;
      out.hipY -= (t > 0.45 ? 0.16 * Math.sin(((t - 0.45) / 0.55) * Math.PI) : 0) * k;
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_RIGHT_1) {
      // 右臂平劈
      out.spineYaw += (0.48 * Math.sin(t * Math.PI * 2)) * k;
      out.rightArmPitch += (1.02 * bell) * k;
      out.rightElbow += (0.48 * bell) * k;
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_RIGHT_2) {
      // 右臂主炮后坐
      out.rightArmPitch += (1.32 * strike) * k;
      out.rightElbow += (0.26 * strike) * k;
      out.spineYaw += 0.24 * strike * k;
      out.spinePitch -= 0.16 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_RIGHT_3) {
      // 右臂蓄力重击
      const heavy = t < 0.48 ? 1.65 * (t / 0.48) : 1.65 - 2.05 * ((t - 0.48) / 0.52);
      out.rightArmPitch += heavy * k;
      out.spineYaw += (t < 0.48 ? -0.35 : 0.42) * bell * k;
      out.spinePitch += (t > 0.48 ? 0.36 * Math.sin(((t - 0.48) / 0.52) * Math.PI) : -0.2) * k;
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_SHOULDER_CANNON) {
      // 全身微蹲扎马 + 双肩火炮齐射全身向后顿挫缓冲后坐力冲击
      const brace = Math.sin(t * Math.PI);
      const kick = t > 0.28 && t < 0.72 ? Math.sin(((t - 0.28) / 0.44) * Math.PI) : 0;
      out.hipY -= (isHumanoidArchetype ? 0.18 : 0.34) * brace * k;
      out.hipZ -= (isHumanoidArchetype ? 0.12 : 0.24) * kick * k;
      out.leftKnee += 0.56 * brace * k;
      out.rightKnee += 0.56 * brace * k;
      out.leftThigh += 0.34 * brace * k;
      out.rightThigh += 0.34 * brace * k;
      out.spinePitch += (0.18 * brace - 0.42 * kick) * k;
      out.leftArmPitch += (0.72 * brace - 0.36 * kick) * k;
      out.rightArmPitch += (0.72 * brace - 0.36 * kick) * k;
      out.leftElbow += 0.65 * brace * k;
      out.rightElbow += 0.65 * brace * k;
    } else if (type === MECH_COMBAT_ACTIONS.HIT_LIGHT) {
      // 0 伤/跳弹小幅缩肩硬抗
      out.spinePitch -= 0.16 * bell * k;
      out.hipRoll += 0.12 * bell * k;
      out.leftElbow += 0.3 * bell * k;
      out.rightElbow += 0.3 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.HIT_HEAVY) {
      // 重创/破部位大幅后仰踉跄
      out.hipY -= (isHumanoidArchetype ? 0.14 : 0.26) * bell * k;
      out.hipZ -= (isHumanoidArchetype ? 0.16 : 0.3) * bell * k;
      out.spinePitch -= 0.48 * bell * k;
      out.spineYaw += 0.38 * bell * k;
      out.headPitch -= 0.35 * bell * k;
      out.leftArmPitch += 0.45 * bell * k;
      out.rightArmPitch -= 0.35 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.KNOCKDOWN_DEATH) {
      // 双膝跪地 + 机身前倾 + 垂臂定格倒机
      out.hipY -= (isHumanoidArchetype ? 0.48 : 0.82) * smoothIn;
      out.hipPitch += 0.68 * smoothIn;
      out.spinePitch += 0.42 * smoothIn;
      out.headPitch += 0.35 * smoothIn;
      out.leftThigh += 0.72 * smoothIn;
      out.rightThigh += 0.72 * smoothIn;
      out.leftKnee += 1.38 * smoothIn;
      out.rightKnee += 1.38 * smoothIn;
      out.leftArmPitch -= 0.28 * smoothIn;
      out.rightArmPitch -= 0.28 * smoothIn;
    } else if (type === MECH_COMBAT_ACTIONS.REVIVE_STANDUP) {
      // 液压抬身从倒机态平滑重启归位
      const remain = 1 - smoothIn;
      out.hipY -= (isHumanoidArchetype ? 0.48 : 0.82) * remain;
      out.hipPitch += 0.68 * remain;
      out.spinePitch += 0.42 * remain;
      out.leftThigh += 0.72 * remain;
      out.rightThigh += 0.72 * remain;
      out.leftKnee += 1.38 * remain;
      out.rightKnee += 1.38 * remain;
    } else if (type === MECH_COMBAT_ACTIONS.USE_ITEM) {
      out.leftArmPitch += 0.86 * bell * k;
      out.leftElbow += 1.05 * bell * k;
      out.headPitch += 0.24 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.GUARD_BRACE) {
      out.hipY -= (isHumanoidArchetype ? 0.1 : 0.2) * bell * k;
      out.spinePitch += 0.2 * bell * k;
      out.spineYaw -= 0.32 * bell * k;
      out.leftArmPitch += 1.05 * bell * k;
      out.leftElbow += 0.92 * bell * k;
      out.leftKnee += 0.32 * bell * k;
      out.rightKnee += 0.28 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.EVADE_STEP) {
      out.hipX += (isHumanoidArchetype ? 0.38 : 0.55) * bell * k;
      out.hipRoll -= 0.22 * bell * k;
      out.leftKnee += 0.42 * bell * k;
      out.rightThigh -= 0.35 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.VICTORY_POSE) {
      out.rightArmPitch += 1.65 * bell * k;
      out.rightElbow += 0.35 * bell * k;
      out.spinePitch -= 0.16 * bell * k;
      out.headPitch -= 0.18 * bell * k;
    }

    if (rawT >= 1) {
      if (activeCombatAction.clampWhenFinished) {
        if (!activeCombatAction.completedNotified) {
          activeCombatAction.completedNotified = true;
          activeCombatAction.onComplete?.({ action: activeCombatAction.type, clamped: true });
        }
      } else {
        const doneAction = activeCombatAction;
        activeCombatAction = null;
        doneAction.onComplete?.({ action: doneAction.type, clamped: false });
      }
    }
    return out;
  }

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
   * 设置上身炮塔/胸甲独立追踪目标偏航角（相对下半身朝向，弧度，正值为向左转）。
   * @param {number} yawDeltaRadians - 水平偏航角（自动钳制到 [-1.15, 1.15]）。
   * @param {number} [pitchDeltaRadians=0] - 可选俯仰角（弧度，正值为低头/前倾）。
   */
  function setTorsoAim(yawDeltaRadians, pitchDeltaRadians = 0) {
    targetTorsoYawRadians = clampScalar(sanitizeFinite(yawDeltaRadians, 0), -1.15, 1.15);
    targetTorsoPitchRadians = clampScalar(sanitizeFinite(pitchDeltaRadians, 0), -0.45, 0.45);
  }

  /**
   * 触发炮臂开火后坐力脉冲与机身微仰震动。
   * @param {'left' | 'right' | 'both'} [armSide='right'] - 开火手臂侧。
   * @param {number} [impulse=1.0] - 后坐力强度（0.1 ~ 1.6）。
   */
  function triggerRecoil(armSide = 'right', impulse = 1.0) {
    const clampedImpulse = clampScalar(sanitizeFinite(impulse, 1.0), 0.05, 1.6);
    if (armSide === 'left' || armSide === 'both') {
      recoilState.left.velocity += clampedImpulse * 8.5;
    }
    if (armSide === 'right' || armSide === 'both') {
      recoilState.right.velocity += clampedImpulse * 8.5;
    }
    recoilState.chestKick.velocity += clampedImpulse * 4.2;
  }

  /**
   * 将所有受控骨骼恢复至初始绑定姿态（并清零步态与后坐力状态）。
   */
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
    activeCombatAction = null;
    combatStance.stressed = false;
    combatStance.guarding = false;
    combatStance.downed = false;
    hasAnimatedSinceRest = false;

    for (const binding of Object.values(boundSlots)) {
      applyBoneLocalRotations(binding, []);
      if (binding.bone.position) {
        if (typeof binding.bone.position.set === 'function') {
          binding.bone.position.set(
            binding.restPosition.x,
            binding.restPosition.y,
            binding.restPosition.z
          );
        } else {
          binding.bone.position.x = binding.restPosition.x;
          binding.bone.position.y = binding.restPosition.y;
          binding.bone.position.z = binding.restPosition.z;
        }
      }
    }
  }

  /**
   * 每帧推进骨骼程序化动画（同时无缝融合 idle + walk/run + torsoAim + recoil）。
   * @param {number} deltaSeconds - 帧步长（秒）。
   * @param {{ moveSpeed?: number, isMoving?: boolean, torsoAimYawRadians?: number, torsoAimPitchRadians?: number }} [inputState] - 当前运动与瞄准输入。
   * @returns {object} 本帧驱动诊断摘要。
   */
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

    // 推进步态相位：频率随速度自适应，静止时平滑驻留在双脚着地相
    const effectiveFrequency = baseWalkFrequency * (0.75 + 0.65 * Math.min(1.2, speedRatio));
    if (currentMoveBlend > 0.01) {
      walkPhaseRadians = (walkPhaseRadians + safeDelta * effectiveFrequency * Math.PI * 2) % (Math.PI * 2);
    }

    // 推进炮臂与胸甲后坐力阻尼弹簧 + 全套战斗动作通道
    stepSpring(recoilState.left, 165, 0.68, safeDelta);
    stepSpring(recoilState.right, 165, 0.68, safeDelta);
    stepSpring(recoilState.chestKick, 130, 0.72, safeDelta);
    const combat = evaluateCombatOverlay(safeDelta);

    const axes = profile.axes;
    const strideSin = Math.sin(walkPhaseRadians);
    const strideCos = Math.cos(walkPhaseRadians);
    const breathWave = Math.sin(idleTimeSeconds * (isHumanoidArchetype ? 2.4 : 1.7));

    // 1. 骨盆（Hips）：待机液压呼吸 + 行走双频上下颠簸 + 战斗动作重心沉降/侧滑/后坐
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

    const hipRollRadians = strideSin * 0.055 * currentMoveBlend + combat.hipRoll;
    const hipYawRadians = -strideSin * 0.08 * currentMoveBlend;
    const hipPitchRadians = 0.04 * currentMoveBlend + breathWave * 0.012 + combat.hipPitch;
    applyBoneLocalRotations(boundSlots.hips, [
      { axisSpec: axes.hips?.yawLeft, angleRadians: hipYawRadians },
      { axisSpec: axes.hips?.pitchForward, angleRadians: hipPitchRadians },
      { axisSpec: axes.hips?.rollRight, angleRadians: hipRollRadians },
    ]);

    // 2. 脊柱与胸甲炮塔（Spine_01 / Spine_02 / Spine_03 / Head）：独立上身追踪 + 行走反相自然微扭 + 开火/战斗叠加
    const chestRecoilPitch = -clampScalar(recoilState.chestKick.value, -0.35, 0.35) * 0.42;
    const walkCounterTwist = isHumanoidArchetype ? strideSin * 0.12 * currentMoveBlend : 0;
    const effectiveSpineYaw = currentTorsoYawRadians + walkCounterTwist + combat.spineYaw;
    const effectiveSpinePitch = currentTorsoPitchRadians + combat.spinePitch;
    applyBoneLocalRotations(boundSlots.spine1, [
      { axisSpec: axes.spine1?.yawLeft, angleRadians: effectiveSpineYaw * 0.25 },
      {
        axisSpec: axes.spine1?.pitchForward,
        angleRadians: effectiveSpinePitch * 0.25 + chestRecoilPitch * 0.35 + breathWave * 0.015,
      },
    ]);
    applyBoneLocalRotations(boundSlots.spine2, [
      { axisSpec: axes.spine2?.yawLeft, angleRadians: effectiveSpineYaw * 0.35 },
      {
        axisSpec: axes.spine2?.pitchForward,
        angleRadians: effectiveSpinePitch * 0.35 + chestRecoilPitch * 0.45,
      },
    ]);
    applyBoneLocalRotations(boundSlots.chest, [
      { axisSpec: axes.chest?.yawLeft, angleRadians: effectiveSpineYaw * 0.4 },
      {
        axisSpec: axes.chest?.pitchForward,
        angleRadians: effectiveSpinePitch * 0.4 + chestRecoilPitch * 0.55,
      },
    ]);
    applyBoneLocalRotations(boundSlots.head, [
      { axisSpec: axes.head?.yawLeft, angleRadians: currentTorsoYawRadians * 0.22 - walkCounterTwist * 0.35 },
      { axisSpec: axes.head?.pitchForward, angleRadians: currentTorsoPitchRadians * 0.2 + combat.headPitch },
    ]);

    // 3. 双腿交替真迈步 + 战斗扎马/跪地膝屈
    const leftThighAngle = strideSin * maxStrideRadians * currentMoveBlend + combat.leftThigh;
    const rightThighAngle = -strideSin * maxStrideRadians * currentMoveBlend + combat.rightThigh;
    const leftKneeBend = Math.max(0, strideCos * 0.72 + 0.14) * maxStrideRadians * 1.15 * currentMoveBlend + combat.leftKnee;
    const rightKneeBend = Math.max(0, -strideCos * 0.72 + 0.14) * maxStrideRadians * 1.15 * currentMoveBlend + combat.rightKnee;
    const leftFootPitch = (-leftThighAngle * 0.35 + leftKneeBend * 0.45) * currentMoveBlend;
    const rightFootPitch = (-rightThighAngle * 0.35 + rightKneeBend * 0.45) * currentMoveBlend;

    applyBoneLocalRotations(boundSlots.leftUpperLeg, [
      { axisSpec: axes.leftUpperLeg?.swingForward, angleRadians: leftThighAngle },
    ]);
    applyBoneLocalRotations(boundSlots.rightUpperLeg, [
      { axisSpec: axes.rightUpperLeg?.swingForward, angleRadians: rightThighAngle },
    ]);
    applyBoneLocalRotations(boundSlots.leftLowerLeg, [
      { axisSpec: axes.leftLowerLeg?.bendBackward, angleRadians: leftKneeBend },
    ]);
    applyBoneLocalRotations(boundSlots.rightLowerLeg, [
      { axisSpec: axes.rightLowerLeg?.bendBackward, angleRadians: rightKneeBend },
    ]);
    applyBoneLocalRotations(boundSlots.leftFoot, [
      { axisSpec: axes.leftFoot?.pitchToeUp, angleRadians: leftFootPitch },
    ]);
    applyBoneLocalRotations(boundSlots.rightFoot, [
      { axisSpec: axes.rightFoot?.pitchToeUp, angleRadians: rightFootPitch },
    ]);

    // 4. 双臂脱离 T/A-Pose 自然垂放 + 世界前后轴反相大幅摆臂 + 肘部动态屈伸 + 炮臂后坐力 + 战斗动作叠加
    const leftArmRecoil = clampScalar(recoilState.left.value, -0.45, 0.75);
    const rightArmRecoil = clampScalar(recoilState.right.value, -0.45, 0.75);
    const armSwingGain = isHumanoidArchetype ? 0.92 : 0.62;
    const leftArmSwing =
      -strideSin * maxStrideRadians * armSwingGain * currentMoveBlend - leftArmRecoil * 0.55 + combat.leftArmPitch;
    const rightArmSwing =
      strideSin * maxStrideRadians * armSwingGain * currentMoveBlend - rightArmRecoil * 0.55 + combat.rightArmPitch;

    if (useModelSpaceArmProjection && (leftArmGeo.hasSpatialGeometry || rightArmGeo.hasSpatialGeometry)) {
      // 锁骨轻微下沉松弛（消除僵硬端肩）
      if (isHumanoidArchetype && boundSlots.leftClavicle) {
        applyBoneModelSpaceDelta(
          boundSlots.leftClavicle,
          createVecAxisAngleQuaternion(0, 0, -1, 0.07)
        );
      }
      if (isHumanoidArchetype && boundSlots.rightClavicle) {
        applyBoneModelSpaceDelta(
          boundSlots.rightClavicle,
          createVecAxisAngleQuaternion(0, 0, 1, 0.07)
        );
      }

      // 模型空间复合旋转：先绕 ±Z 将双臂从 T/A-Pose 下放贴近体侧，再绕世界左右轴 (-X) 沿世界 +Z/-Z 前后自然摆臂！
      const leftDrop =
        options.armLowerAngleRadians !== undefined ? armLowerAngle : leftArmGeo.autoLowerAngle;
      const rightDrop =
        options.armLowerAngleRadians !== undefined ? armLowerAngle : rightArmGeo.autoLowerAngle;

      const leftLowerQuat = createVecAxisAngleQuaternion(0, 0, -1, leftDrop);
      const leftSwingQuat = createVecAxisAngleQuaternion(-1, 0, 0, leftArmSwing);
      applyBoneModelSpaceDelta(
        boundSlots.leftUpperArm,
        multiplyQuaternions(leftSwingQuat, leftLowerQuat)
      );

      const rightLowerQuat = createVecAxisAngleQuaternion(0, 0, 1, rightDrop);
      const rightSwingQuat = createVecAxisAngleQuaternion(-1, 0, 0, rightArmSwing);
      applyBoneModelSpaceDelta(
        boundSlots.rightUpperArm,
        multiplyQuaternions(rightSwingQuat, rightLowerQuat)
      );

      // 肘部自然微弯（待机 14°~16°；前摆时自然加大屈肘，后摆舒展）
      const leftElbowFlex =
        armElbowGuardAngle +
        Math.max(0, leftArmSwing) * 0.55 +
        Math.max(0, leftArmRecoil) * 0.35 +
        combat.leftElbow;
      const rightElbowFlex =
        armElbowGuardAngle +
        Math.max(0, rightArmSwing) * 0.55 +
        Math.max(0, rightArmRecoil) * 0.35 +
        combat.rightElbow;

      // 绑定态为 T-Pose 时，垂放后的向前屈肘轴对应垂放前模型空间的 -Y（左）与 +Y（右）；已垂臂模型则直接绕 -X
      const leftElbowDelta = leftArmGeo.isTPoseLike
        ? createVecAxisAngleQuaternion(0, -1, 0, leftElbowFlex)
        : createVecAxisAngleQuaternion(-1, 0, 0, leftElbowFlex);
      const rightElbowDelta = rightArmGeo.isTPoseLike
        ? createVecAxisAngleQuaternion(0, 1, 0, rightElbowFlex)
        : createVecAxisAngleQuaternion(-1, 0, 0, rightElbowFlex);

      applyBoneModelSpaceDelta(boundSlots.leftLowerArm, leftElbowDelta);
      applyBoneModelSpaceDelta(boundSlots.rightLowerArm, rightElbowDelta);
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
        {
          axisSpec: axes.leftLowerArm?.flexForward,
          angleRadians: armElbowGuardAngle + Math.max(0, leftArmRecoil) * 0.35 + combat.leftElbow,
        },
      ]);
      applyBoneLocalRotations(boundSlots.rightLowerArm, [
        {
          axisSpec: axes.rightLowerArm?.flexForward,
          angleRadians: armElbowGuardAngle + Math.max(0, rightArmRecoil) * 0.35 + combat.rightElbow,
        },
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
      activeCombatAction: activeCombatAction ? activeCombatAction.type : null,
      combatStance: { ...combatStance },
    };
  }

  function computeRestLocalQuatInvFromHierarchy(binding, referenceParent) {
    if (!referenceParent || referenceParent === rootObject) {
      return invertUnitQuaternion(binding.modelRestQuaternion);
    }
    if (isDescendantOrSelf(referenceParent, rootObject)) {
      const parentModelRest = computeModelRestTransform(referenceParent, rootObject);
      const parentModelRestInv = invertUnitQuaternion(parentModelRest.modelRestQuaternion);
      const boneRestInParent = multiplyQuaternions(parentModelRestInv, binding.modelRestQuaternion);
      return invertUnitQuaternion(boneRestInParent);
    }
    return null;
  }

  function storeWeaponMountRestInv(slotKey, x, y, z, w, parentRef, coordinateSpace) {
    let entry = weaponMountRestInvCache.get(slotKey);
    if (!entry) {
      entry = { x, y, z, w, parentRef, coordinateSpace };
      weaponMountRestInvCache.set(slotKey, entry);
    } else {
      entry.x = x;
      entry.y = y;
      entry.z = z;
      entry.w = w;
      entry.parentRef = parentRef;
      entry.coordinateSpace = coordinateSpace;
    }
    return entry;
  }

  /**
   * 显式捕获指定逻辑槽位骨骼在当前静息态下相对参考父容器的局部逆四元数（`restBoneLocalQuatInv`），
   * 并写入实例缓存供 `syncExternalWeaponMount(..., { compensateRestPose: true })` 零 GC 复用。
   * @param {string} slotKey - 逻辑槽位名（如 `'chest'` / `'rightHand'` / `'leftHand'`）。
   * @param {object} [referenceParent=rootObject] - 外挂武器容器的父节点（通常为机甲根节点 `rootObject`）。
   * @param {object} [threeNamespace] - Three.js 命名空间（传入时返回 `Quaternion` 快照，否则返回纯 `{x,y,z,w}`）。
   * @returns {object | null} 捕获得到的 `restBoneLocalQuatInv`，槽位不存在时返回 `null`。
   */
  function captureWeaponMountRestPose(slotKey, referenceParent = rootObject, threeNamespace = null) {
    const binding = boundSlots[slotKey];
    if (!binding) return null;

    const refParent = referenceParent === undefined ? rootObject : referenceParent;
    let invX = 0;
    let invY = 0;
    let invZ = 0;
    let invW = 1;

    if (threeNamespace && typeof binding.bone.getWorldQuaternion === 'function') {
      const scratch = ensureWeaponMountScratch(threeNamespace);
      binding.bone.getWorldQuaternion(scratch.worldQuat);
      if (refParent && typeof refParent.getWorldQuaternion === 'function') {
        refParent.getWorldQuaternion(scratch.parentWorldQuatInv);
        invertQuaternionInPlace(scratch.parentWorldQuatInv);
        multiplyQuaternionsInto(scratch.parentWorldQuatInv, scratch.worldQuat, scratch.localQuat);
      } else {
        copyQuaternionFields(scratch.localQuat, scratch.worldQuat);
      }
      invertQuaternionInPlace(scratch.localQuat);
      invX = scratch.localQuat.x;
      invY = scratch.localQuat.y;
      invZ = scratch.localQuat.z;
      invW = scratch.localQuat.w;
    } else {
      const hierarchyInv = computeRestLocalQuatInvFromHierarchy(binding, refParent);
      if (!hierarchyInv) return null;
      const len = Math.hypot(hierarchyInv.x, hierarchyInv.y, hierarchyInv.z, hierarchyInv.w) || 1;
      invX = hierarchyInv.x / len;
      invY = hierarchyInv.y / len;
      invZ = hierarchyInv.z / len;
      invW = hierarchyInv.w / len;
    }

    storeWeaponMountRestInv(slotKey, invX, invY, invZ, invW, refParent || null, 'parentLocal');

    if (threeNamespace && typeof threeNamespace.Quaternion === 'function') {
      const snapshot = new threeNamespace.Quaternion();
      if (typeof snapshot.set === 'function') {
        snapshot.set(invX, invY, invZ, invW);
      } else {
        snapshot.x = invX;
        snapshot.y = invY;
        snapshot.z = invZ;
        snapshot.w = invW;
      }
      return snapshot;
    }
    return { x: invX, y: invY, z: invZ, w: invW };
  }

  /**
   * 清空外挂武器挂点的静息逆四元数缓存（在外部挂点重新换父或重绑骨架时调用）。
   * @param {string} [slotKey] - 指定单个槽位名；省略时清空全部槽位缓存。
   */
  function clearWeaponMountRestPoseCache(slotKey) {
    if (slotKey === undefined) {
      weaponMountRestInvCache.clear();
    } else {
      weaponMountRestInvCache.delete(slotKey);
    }
  }

  /**
   * 将独立外挂武器节点（挂在 Armature 外部同级容器）按指定坐标系精确跟随到目标骨骼槽位，
   * 彻底免疫 Synty Armature 0.01 厘米缩放把武器缩小 100 倍的陷阱；
   * 默认在 `'parentLocal'` 空间同步位置与四元数（`parentWorldQuatInv * boneWorldQuat`），
   * 消除机甲根部转向时的双重旋转，并支持静息骨倾角抵消（`compensateRestPose`）与稳态零 GC 分配。
   * @param {string} slotKey - 逻辑槽位名（如 `'rightHand'` / `'leftHand'` / `'chest'`）。
   * @param {object} externalMountObject - 外部武器挂载容器（具有 `position` / `quaternion`）。
   * @param {object} threeNamespace - Three.js 命名空间（首次懒初始化并复用临时 `Vector3`/`Quaternion`）。
   * @param {{ coordinateSpace?: 'parentLocal' | 'world', compensateRestPose?: boolean, restBoneLocalQuatInv?: { x: number, y: number, z: number, w: number } | null }} [options] - 同步选项（完全向后兼容旧 3 参签名）。
   * @returns {boolean} 同步成功返回 `true`。
   */
  function syncExternalWeaponMount(slotKey, externalMountObject, threeNamespace, options = {}) {
    const binding = boundSlots[slotKey];
    if (!binding || !externalMountObject || !threeNamespace) return false;
    if (typeof binding.bone.getWorldPosition !== 'function') return false;

    const coordinateSpace = options?.coordinateSpace === 'world' ? 'world' : 'parentLocal';
    const compensateRestPose = Boolean(options?.compensateRestPose);
    const explicitRestInv = options?.restBoneLocalQuatInv || null;

    const scratch = ensureWeaponMountScratch(threeNamespace);
    const parent = externalMountObject.parent || null;

    binding.bone.getWorldPosition(scratch.worldPos);
    if (coordinateSpace === 'parentLocal' && parent && typeof parent.worldToLocal === 'function') {
      parent.worldToLocal(scratch.worldPos);
    }
    copyVector3Fields(externalMountObject.position, scratch.worldPos);

    if (externalMountObject.quaternion && typeof binding.bone.getWorldQuaternion === 'function') {
      binding.bone.getWorldQuaternion(scratch.worldQuat);

      if (coordinateSpace === 'parentLocal' && parent && typeof parent.getWorldQuaternion === 'function') {
        parent.getWorldQuaternion(scratch.parentWorldQuatInv);
        invertQuaternionInPlace(scratch.parentWorldQuatInv);
        multiplyQuaternionsInto(scratch.parentWorldQuatInv, scratch.worldQuat, scratch.localQuat);
      } else {
        copyQuaternionFields(scratch.localQuat, scratch.worldQuat);
      }

      if (explicitRestInv) {
        multiplyQuaternionsInto(scratch.localQuat, explicitRestInv, scratch.localQuat);
      } else if (compensateRestPose) {
        let cachedRestInv = weaponMountRestInvCache.get(slotKey);
        if (
          !cachedRestInv ||
          cachedRestInv.parentRef !== parent ||
          cachedRestInv.coordinateSpace !== coordinateSpace
        ) {
          let captured = null;
          if (hasAnimatedSinceRest && coordinateSpace === 'parentLocal') {
            captured = computeRestLocalQuatInvFromHierarchy(binding, parent);
          }
          if (captured) {
            const len = Math.hypot(captured.x, captured.y, captured.z, captured.w) || 1;
            cachedRestInv = storeWeaponMountRestInv(
              slotKey,
              captured.x / len,
              captured.y / len,
              captured.z / len,
              captured.w / len,
              parent,
              coordinateSpace
            );
          } else {
            // 直接基于当前静息局部四元数的共轭归一化值缓存（零额外堆对象）
            const lx = scratch.localQuat.x;
            const ly = scratch.localQuat.y;
            const lz = scratch.localQuat.z;
            const lw = scratch.localQuat.w;
            const len = Math.hypot(lx, ly, lz, lw) || 1;
            cachedRestInv = storeWeaponMountRestInv(
              slotKey,
              -lx / len,
              -ly / len,
              -lz / len,
              lw / len,
              parent,
              coordinateSpace
            );
          }
        }
        multiplyQuaternionsInto(scratch.localQuat, cachedRestInv, scratch.localQuat);
      }

      normalizeQuaternionInPlace(scratch.localQuat);
      copyQuaternionFields(externalMountObject.quaternion, scratch.localQuat);
    }

    return true;
  }

  return {
    profile,
    boundSlots,
    getBoundSlotNames: () => Object.keys(boundSlots),
    getBoneForSlot: (slotKey) => boundSlots[slotKey]?.bone || null,
    setTorsoAim,
    triggerRecoil,
    triggerCombatAction,
    setCombatStance,
    getCombatState: () => ({
      activeCombatAction: activeCombatAction ? activeCombatAction.type : null,
      combatStance: { ...combatStance },
    }),
    resetToRestPose,
    update,
    captureWeaponMountRestPose,
    clearWeaponMountRestPoseCache,
    syncExternalWeaponMount,
  };
}
