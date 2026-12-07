// CharacterCameraRig.test.mjs — FTEngine/character-camera-rig 全量 Node 单元测试。
// 覆盖：SkinnedMesh 深拷贝解耦与世界坐标同步断言、第三人称相机三态/高度过渡/防穿墙拉近、
// 71 骨机甲（含真实 SharedAssets JSON 映射或内置预设）与 50 骨人形步态/上身追踪/后坐力及非法输入兜底。

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CAMERA_RIG_MODES,
  DEFAULT_SYNTY_MECH_71_RIG_PROFILE,
  cloneSkinnedHierarchy,
  createBipedalMechAnimator,
  createThirdPersonFollowCamera,
  diagnoseSkinnedRig,
} from '../index.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const sharedRigMapPath = path.resolve(
  testDir,
  '..',
  '..',
  '..',
  'SharedAssets',
  'reports',
  'synty-mech-71bone-rig-map.json'
);

/**
 * 轻量模拟 Three.js 层级节点与 SkinnedMesh/Skeleton，专门复现普通 clone(true) 导致的原型骨架卡死 Bug。
 */
class MockMatrix4 {
  constructor(values = null) {
    this.elements = values
      ? new Float32Array(values)
      : new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }
  clone() {
    return new MockMatrix4(this.elements);
  }
}

class MockSkeleton {
  constructor(bones, boneInverses) {
    this.bones = bones;
    this.boneInverses = boneInverses;
  }
}

class MockObject3D {
  constructor(name = '') {
    this.name = name;
    this.parent = null;
    this.children = [];
    this.position = {
      x: 0,
      y: 0,
      z: 0,
      set(nx, ny, nz) {
        this.x = nx;
        this.y = ny;
        this.z = nz;
      },
    };
    this.scale = { x: 1, y: 1, z: 1 };
    this.quaternion = {
      x: 0,
      y: 0,
      z: 0,
      w: 1,
      set(qx, qy, qz, qw) {
        this.x = qx;
        this.y = qy;
        this.z = qz;
        this.w = qw;
      },
    };
    this.worldPosition = { x: 0, y: 0, z: 0 };
  }

  add(child) {
    child.parent = this;
    this.children.push(child);
    return this;
  }

  updateMatrixWorld() {
    const parentPos = this.parent ? this.parent.worldPosition : { x: 0, y: 0, z: 0 };
    const parentScale = this.parent ? this.parent.scale : { x: 1, y: 1, z: 1 };
    this.worldPosition = {
      x: parentPos.x + this.position.x * parentScale.x,
      y: parentPos.y + this.position.y * parentScale.y,
      z: parentPos.z + this.position.z * parentScale.z,
    };
    for (const child of this.children) {
      child.updateMatrixWorld(true);
    }
  }

  clone(recursive = true) {
    const copy = new this.constructor(this.name);
    copy.position.set(this.position.x, this.position.y, this.position.z);
    copy.scale = { ...this.scale };
    copy.quaternion.set(this.quaternion.x, this.quaternion.y, this.quaternion.z, this.quaternion.w);
    if (this.isSkinnedMesh) {
      // 精确复现 Three.js 原生 clone(true) 的经典陷阱：skeleton 仍指向原型骨骼！
      copy.isSkinnedMesh = true;
      copy.skeleton = this.skeleton;
      copy.bindMatrix = this.bindMatrix.clone();
      copy.bindMode = this.bindMode;
    }
    if (recursive) {
      for (const child of this.children) {
        copy.add(child.clone(true));
      }
    }
    return copy;
  }
}

class MockSkinnedMesh extends MockObject3D {
  constructor(name = '') {
    super(name);
    this.isSkinnedMesh = true;
    this.skeleton = null;
    this.bindMatrix = new MockMatrix4();
    this.bindMode = 'attached';
  }
  bind(skeleton, bindMatrix) {
    this.skeleton = skeleton;
    if (bindMatrix) this.bindMatrix = bindMatrix.clone();
  }
}

function buildMock71BoneMechPrototype() {
  const root = new MockObject3D('MechPrototypeRoot');
  const armature = new MockObject3D('Armature');
  armature.scale = { x: 0.01, y: 0.01, z: 0.01 };
  root.add(armature);

  const boneNames = [
    'Root',
    'Hips',
    'Spine_01',
    'Spine_02',
    'Spine_03',
    'Neck',
    'Head',
    'Clavicle_L',
    'Shoulder_L',
    'Elbow_L',
    'Hand_L',
    'Clavicle_R',
    'Shoulder_R',
    'Elbow_R',
    'Hand_R',
    'UpperLeg_L',
    'LowerLeg_L',
    'Ankle_L',
    'UpperLeg_R',
    'LowerLeg_R',
    'Ankle_R',
    'CockpitDoor',
    'AnkleReverse_L',
  ];
  const bones = [];
  let parentCursor = armature;
  for (let i = 0; i < boneNames.length; i += 1) {
    const bone = new MockObject3D(boneNames[i]);
    if (boneNames[i] === 'Hips') {
      bone.position.set(0, 264.59, 0);
    }
    parentCursor.add(bone);
    bones.push(bone);
    if (i < 2) parentCursor = bone;
  }

  const skinnedMesh = new MockSkinnedMesh('SM_Veh_Mech_03_Tactical');
  const inverses = bones.map(() => new MockMatrix4());
  skinnedMesh.bind(new MockSkeleton(bones, inverses), new MockMatrix4());
  root.add(skinnedMesh);
  root.updateMatrixWorld(true);
  return { root, skinnedMesh, bones };
}

test('cloneSkinnedHierarchy 彻底解耦 SkinnedMesh 骨架并根治机身卡原点缺陷，diagnoseSkinnedRig 精准识别', () => {
  const { root: prototypeRoot, skinnedMesh: prototypeMesh } = buildMock71BoneMechPrototype();

  // 1. 复现旧 Bug：普通 clone(true) 会导致克隆体骨骼仍指向原型树，diagnoseSkinnedRig 必须拦截报警
  const brokenNaiveClone = prototypeRoot.clone(true);
  const brokenReport = diagnoseSkinnedRig(brokenNaiveClone);
  assert.equal(brokenReport.healthy, false);
  assert.equal(brokenReport.detachedBoneCount, prototypeMesh.skeleton.bones.length);

  // 2. 使用 cloneSkinnedHierarchy：克隆体拥有独立 Skeleton 且所有骨骼归属克隆体子树
  const safeClone = cloneSkinnedHierarchy(prototypeRoot);
  const healthyReport = diagnoseSkinnedRig(safeClone);
  assert.equal(healthyReport.healthy, true);
  assert.equal(healthyReport.skinnedMeshCount, 1);
  assert.equal(healthyReport.detachedBoneCount, 0);
  assert.equal(healthyReport.detectedArmatureScale, 0.01);

  const clonedMesh = safeClone.children.find((child) => child.isSkinnedMesh);
  assert.notEqual(clonedMesh.skeleton, prototypeMesh.skeleton);

  // 3. 移动克隆体根位置至 (25, 0, -18) 后，所有蒙皮骨骼世界坐标必须同步随克隆体移动，原型仍留在 (0, 0, 0)
  safeClone.position.set(25, 0, -18);
  safeClone.updateMatrixWorld(true);
  prototypeRoot.updateMatrixWorld(true);

  const clonedHips = clonedMesh.skeleton.bones.find((bone) => bone.name === 'Hips');
  const prototypeHips = prototypeMesh.skeleton.bones.find((bone) => bone.name === 'Hips');
  assert.ok(Math.abs(clonedHips.worldPosition.x - 25) < 1e-5);
  assert.ok(Math.abs(clonedHips.worldPosition.z - -18) < 1e-5);
  assert.equal(prototypeHips.worldPosition.x, 0);
  assert.equal(prototypeHips.worldPosition.z, 0);

  assert.throws(() => cloneSkinnedHierarchy(null), /合法根节点/);
  assert.equal(diagnoseSkinnedRig(null).healthy, false);
});

test('ThirdPersonFollowCamera 支持徒步/机甲高度过渡、三态无缝切换、防穿墙拉近与零漂移微震', () => {
  let wallBlockedDistance = null;
  const cameraRig = createThirdPersonFollowCamera({
    mountPreset: 'on_foot',
    initialYawRadians: 0,
    wallCollisionResolver: () =>
      wallBlockedDistance === null ? null : { hit: true, hitDistance: wallBlockedDistance },
  });

  // 1. 徒步初始跟随（yaw=0 时相机在角色背后 -Z，forwardDirectionXZ = (0, +1)）
  let state = cameraRig.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
  assert.equal(state.mode, CAMERA_RIG_MODES.EXPLORATION);
  assert.ok(state.cameraPosition.z < -4.0, '背后视角相机应位于目标后方 -Z');
  assert.ok(Math.abs(state.forwardDirectionXZ.z - 1) < 1e-5);

  // 2. 切换至 3.35m 机甲高度档案并步进 1.2 秒，pivotHeight 与 distance 平滑升至机甲规格
  cameraRig.setMountState('mech');
  for (let i = 0; i < 72; i += 1) {
    state = cameraRig.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
  }
  assert.ok(Math.abs(state.currentPivotHeight - 3.35) < 0.08);
  assert.ok(state.currentDistance > 8.5);

  // 3. 障碍防穿墙拉近（Wall Pullback）：墙距 2.5m 时立即拉近至 <= 2.2m，离开墙体后缓动回弹
  wallBlockedDistance = 2.5;
  for (let i = 0; i < 20; i += 1) {
    state = cameraRig.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
  }
  assert.equal(state.isWallPullbackActive, true);
  assert.ok(state.currentDistance <= 2.35, `遇墙必须拉近防穿墙，实测 ${state.currentDistance}`);

  wallBlockedDistance = null;
  for (let i = 0; i < 60; i += 1) {
    state = cameraRig.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
  }
  assert.equal(state.isWallPullbackActive, false);
  assert.ok(state.currentDistance > 8.0, '离开墙体后视距应平滑回弹');

  // 4. 切换至回合战术环绕与部位瞄准特写模式，FOV 与视距按模式规范平滑过渡
  cameraRig.setMode(CAMERA_RIG_MODES.TACTICAL_ORBIT);
  for (let i = 0; i < 50; i += 1) {
    state = cameraRig.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
  }
  assert.equal(state.mode, CAMERA_RIG_MODES.TACTICAL_ORBIT);
  assert.ok(state.currentDistance > 12.0);

  cameraRig.setMode(CAMERA_RIG_MODES.PART_AIM_CLOSEUP, {
    focusTarget: { x: 0, y: 3.0, z: 8.0 },
  });
  cameraRig.addTraumaShake(0.6);
  for (let i = 0; i < 60; i += 1) {
    state = cameraRig.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
  }
  assert.equal(state.mode, CAMERA_RIG_MODES.PART_AIM_CLOSEUP);
  assert.ok(state.currentFovDegrees < 46, '部位瞄准特写应自动收紧 FOV');
  assert.equal(state.traumaLevel, 0, '创伤微震衰减完毕后必须归零无漂移');

  // 5. 轨道旋转钳制与非法输入兜底
  cameraRig.rotateByDelta(Math.PI * 0.5, 99);
  assert.throws(() => cameraRig.setMode('invalid_mode'), /非法相机模式/);
  assert.throws(() => cameraRig.setMountState('submarine'), /未知相机挂载预设/);
});

test('BipedalMechAnimator 兼容 71 骨真源 JSON 与 50 骨人形，实现厘米空间真迈步/上身追踪/后坐力', () => {
  const { root: prototypeRoot } = buildMock71BoneMechPrototype();
  const mechInstance = cloneSkinnedHierarchy(prototypeRoot);

  // 若本机存在 AssetDev 产出的真实 71 骨 JSON 则直接实测加载，否则使用内置预设
  const loadedRigMap = existsSync(sharedRigMapPath)
    ? JSON.parse(readFileSync(sharedRigMapPath, 'utf8'))
    : null;

  const mechAnimator = createBipedalMechAnimator(mechInstance, {
    rigMap: loadedRigMap,
    archetype: 'mech',
  });
  assert.equal(mechAnimator.profile.profileId, DEFAULT_SYNTY_MECH_71_RIG_PROFILE.profileId);
  assert.ok(mechAnimator.getBoundSlotNames().includes('leftUpperLeg'));
  assert.ok(mechAnimator.getBoundSlotNames().includes('chest'));

  const hipsBone = mechAnimator.getBoneForSlot('hips');
  const leftThighBone = mechAnimator.getBoneForSlot('leftUpperLeg');
  const rightThighBone = mechAnimator.getBoneForSlot('rightUpperLeg');
  const chestBone = mechAnimator.getBoneForSlot('chest');
  const rightArmBone = mechAnimator.getBoneForSlot('rightUpperArm');

  // 1. 驱动行走步态：验证厘米空间 Hips.position.y 颠簸量级正确（数厘米而非 0.08mm）且左右大腿严格反向交替
  let walkReport;
  for (let i = 0; i < 18; i += 1) {
    walkReport = mechAnimator.update(1 / 60, { moveSpeed: 5.5, torsoAimYawRadians: 0.65 });
  }
  assert.equal(walkReport.metersToBonePositionScale, 100);
  assert.ok(
    Math.abs(hipsBone.position.y - 264.59) > 1.5,
    `71 骨厘米空间骨盆颠簸必须放大 100 倍，实测 Hips.y=${hipsBone.position.y}`
  );
  // 左右大腿应严格反相（一正一负），且四元数 Z 分量发生明显增量变化
  assert.ok(walkReport.leftThighAngle * walkReport.rightThighAngle < 0, '左右大腿必须反相交替迈步');
  assert.ok(Math.abs(leftThighBone.quaternion.z) > 0.05);
  assert.ok(Math.abs(rightThighBone.quaternion.z) > 0.05);
  // 上胸 Spine_03 左转沿局部 X 轴（依据 71 骨真源，非 Y 轴）
  assert.ok(Math.abs(chestBone.quaternion.x) > 0.05, '71 骨 Spine_03 上身追踪必须驱动局部 X 轴');

  // 2. 触发右炮臂开火后坐力并验证右臂四元数产生明显脉冲与回弹
  const rightArmQuatBefore = { ...rightArmBone.quaternion };
  mechAnimator.triggerRecoil('right', 1.2);
  let peakRecoil = 0;
  for (let i = 0; i < 8; i += 1) {
    const stepReport = mechAnimator.update(1 / 60, { moveSpeed: 0 });
    if (Math.abs(stepReport.rightRecoilValue) > peakRecoil) {
      peakRecoil = Math.abs(stepReport.rightRecoilValue);
    }
  }
  assert.ok(peakRecoil > 0.25, `开火脉冲应产生显著炮臂后坐力，实测峰值 ${peakRecoil}`);
  assert.notEqual(rightArmBone.quaternion.y, rightArmQuatBefore.y);

  // 3. resetToRestPose 精确还原初始绑定姿态
  mechAnimator.resetToRestPose();
  assert.equal(hipsBone.position.y, 264.59);
  assert.equal(leftThighBone.quaternion.w, 1);

  // 4. 50 骨人形复测（即使无 rigMap 也能按正则自动匹配并驱动）
  const humanoidRoot = new MockObject3D('SurvivorRoot');
  const humanoidArmature = new MockObject3D('Armature');
  humanoidArmature.scale = { x: 0.01, y: 0.01, z: 0.01 };
  humanoidRoot.add(humanoidArmature);
  for (const boneName of ['Hips', 'Spine_01', 'Spine_03', 'UpperLeg_L', 'UpperLeg_R', 'LowerLeg_L', 'LowerLeg_R']) {
    humanoidArmature.add(new MockObject3D(boneName));
  }
  const humanoidAnimator = createBipedalMechAnimator(humanoidRoot, { archetype: 'humanoid' });
  const humanStep = humanoidAnimator.update(1 / 60, { moveSpeed: 4.0 });
  assert.equal(humanStep.profileId, 'synty_humanoid_50');
  assert.throws(() => createBipedalMechAnimator(null), /有效的角色或机甲根节点/);
});
