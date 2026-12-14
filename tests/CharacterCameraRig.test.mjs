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
  LOCOMOTION_STATES,
  applySharedMaterialPreservingDoubleSide,
  attachCameraOrbitInput,
  cloneSkinnedHierarchy,
  createBipedalMechAnimator,
  createHumanoidAnimationClipPlayer,
  createThirdPersonFollowCamera,
  createWalkableSurfaceResolver,
  diagnoseSkinnedRig,
  sanitizeAnimationClipForSkeleton,
} from '../animation/character-camera-rig/index.js';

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

test('ThirdPersonFollowCamera v0.0.1.5 修复 damping=0 零眩晕直随、主角中心锁定与阻挡物角色侧停靠', () => {
  const surfaceResolver = createWalkableSurfaceResolver({ baseGroundY: 0 });
  // 在角色背后 z = -2.2 处立一堵实心墙
  surfaceResolver.registerWallSegment({
    id: 'rear_blocker_wall',
    minX: -4,
    maxX: 4,
    minY: 0,
    maxY: 4,
    minZ: -2.6,
    maxZ: -2.2,
  });

  const cameraRig = createThirdPersonFollowCamera({
    mountPreset: 'on_foot',
    initialMode: CAMERA_RIG_MODES.EXPLORATION,
    initialYawRadians: 0,
    wallCollisionResolver: (pivot, desired) => surfaceResolver.raycastCameraObstacle(pivot, desired),
  });

  // 1. 默认 exploration 必须 followDamping=0 / orbitDamping=0 / shoulderOffset=0，单帧零滞后直随主角中心
  let snap = cameraRig.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
  assert.equal(snap.currentShoulderOffset, 0);
  assert.ok(Math.abs(snap.lookAtPosition.x - 0) < 1e-5);
  assert.ok(Math.abs(snap.lookAtPosition.y - 1.28) < 1e-5);
  assert.ok(Math.abs(snap.lookAtPosition.z - 0) < 1e-5);

  // 障碍墙在 z = -2.2，单帧即应停在阻挡物靠近主角的一侧（z > -2.2，零穿墙！）
  assert.equal(snap.isWallPullbackActive, true);
  assert.ok(
    snap.cameraPosition.z > -2.2 && snap.cameraPosition.z < 0,
    `遇墙必须立即停在阻挡物靠近主角一侧，实测 camZ=${snap.cameraPosition.z}`
  );

  // 2. 主角瞬移至 (10, 0, 12) 并立刻水平旋转 90°：单帧（1/60s）零滞后完全贴合，绝不因 damping=0 冻结！
  cameraRig.rotateByDelta(Math.PI * 0.5, 0.1);
  snap = cameraRig.update(1 / 60, { position: { x: 10, y: 0, z: 12 } });
  assert.ok(Math.abs(snap.lookAtPosition.x - 10) < 1e-5, 'damping=0 必须单帧直随主角 X 中心');
  assert.ok(Math.abs(snap.lookAtPosition.z - 12) < 1e-5, 'damping=0 必须单帧直随主角 Z 中心');
  assert.ok(Math.abs(snap.yawRadians - Math.PI * 0.5) < 1e-5, 'orbitDamping=0 必须单帧贴合目标偏航角');
  assert.equal(snap.isWallPullbackActive, false);
});

test('BipedalMechAnimator v0.0.1.5 根治 50 骨 Synty 人形 A 姿势：待机贴身垂臂且行走手腕世界 Z 摆幅 >= 0.25m', () => {
  // 真实前向运动学工具（含四元数旋转与 0.01 厘米缩放），优先直接读取本机 SM_Chr_Biker_Male_01.glb 验证
  function mulQ(a, b) {
    return {
      x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
      y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
      z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
      w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    };
  }
  function rotV(q, v) {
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
  function computeFkWorldPos(node, rootNode) {
    const chain = [];
    let cur = node;
    while (cur && cur !== rootNode) {
      chain.push(cur);
      cur = cur.parent;
    }
    let pos = { x: 0, y: 0, z: 0 };
    let quat = { x: 0, y: 0, z: 0, w: 1 };
    let scale = { x: 1, y: 1, z: 1 };
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const n = chain[i];
      const scaled = { x: n.position.x * scale.x, y: n.position.y * scale.y, z: n.position.z * scale.z };
      const r = rotV(quat, scaled);
      pos = { x: pos.x + r.x, y: pos.y + r.y, z: pos.z + r.z };
      quat = mulQ(quat, n.quaternion);
      scale = { x: scale.x * n.scale.x, y: scale.y * n.scale.y, z: scale.z * n.scale.z };
    }
    return pos;
  }

  const realChrGlbPath = path.resolve(
    testDir,
    '..',
    '..',
    '..',
    'SharedAssets',
    'glb',
    'characters',
    'SM_Chr_Biker_Male_01.glb'
  );

  let rootNode;
  if (existsSync(realChrGlbPath)) {
    const buf = readFileSync(realChrGlbPath);
    const gltf = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8'));
    const nodes = gltf.nodes.map((n, idx) => {
      const obj = new MockObject3D(n.name || `node_${idx}`);
      if (n.translation) obj.position.set(n.translation[0], n.translation[1], n.translation[2]);
      if (n.rotation) obj.quaternion.set(n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]);
      if (n.scale) obj.scale = { x: n.scale[0], y: n.scale[1], z: n.scale[2] };
      return obj;
    });
    const childSet = new Set();
    gltf.nodes.forEach((n, idx) => {
      (n.children || []).forEach((ci) => {
        nodes[idx].add(nodes[ci]);
        childSet.add(ci);
      });
    });
    rootNode = new MockObject3D('SM_Chr_Biker_Male_01_Root');
    nodes.forEach((obj, idx) => {
      if (!childSet.has(idx)) rootNode.add(obj);
    });
  } else {
    // 无商业资产时的同构 Synty 50 骨 T-Pose 兜底测试骨架（与 SM_Chr_* 坐标轴完全一致）
    rootNode = new MockObject3D('Synty50FallbackRoot');
    const arm = new MockObject3D('Armature');
    arm.scale = { x: 0.01, y: 0.01, z: 0.01 };
    rootNode.add(arm);
    const hips = new MockObject3D('Hips');
    hips.position.set(0, 88, 0);
    arm.add(hips);
    const s3 = new MockObject3D('Spine_03');
    s3.position.set(0, 46, 0);
    hips.add(s3);
    const shL = new MockObject3D('Shoulder_L');
    shL.position.set(19, 5, -4);
    const elL = new MockObject3D('Elbow_L');
    elL.position.set(34, -3, 0);
    const haL = new MockObject3D('Hand_L');
    haL.position.set(27, 0, 0);
    s3.add(shL); shL.add(elL); elL.add(haL);

    const shR = new MockObject3D('Shoulder_R');
    shR.position.set(-19, 5, -4);
    const elR = new MockObject3D('Elbow_R');
    elR.position.set(-34, -3, 0);
    const haR = new MockObject3D('Hand_R');
    haR.position.set(-27, 0, 0);
    s3.add(shR); shR.add(elR); elR.add(haR);
  }

  const animator = createBipedalMechAnimator(rootNode, { archetype: 'humanoid' });
  const handL = animator.getBoneForSlot('leftHand');
  const handR = animator.getBoneForSlot('rightHand');
  const shoulderL = animator.getBoneForSlot('leftUpperArm');
  assert.ok(handL && handR && shoulderL);

  // 1. 待机态断言：双臂自然贴近体侧（|X| < 0.36m，脱离体侧夹角 <= 15°，彻底告别 A 姿势！）
  animator.update(1 / 60, { moveSpeed: 0 });
  const idleHandL = computeFkWorldPos(handL, rootNode);
  const idleHandR = computeFkWorldPos(handR, rootNode);
  const idleShoulderL = computeFkWorldPos(shoulderL, rootNode);
  const armDropAngleDeg =
    (Math.atan2(Math.abs(idleHandL.x - idleShoulderL.x), Math.max(0.01, idleShoulderL.y - idleHandL.y)) *
      180) /
    Math.PI;

  assert.ok(
    Math.abs(idleHandL.x) < 0.36 && Math.abs(idleHandR.x) < 0.36,
    `待机双臂必须自然贴近体侧 (|X| < 0.36m)，实测 L=${idleHandL.x.toFixed(3)}m R=${idleHandR.x.toFixed(3)}m`
  );
  assert.ok(
    armDropAngleDeg <= 15.0,
    `待机手臂离体夹角必须 <= 15°（非 A 姿势），实测 ${armDropAngleDeg.toFixed(1)}°`
  );

  // 2. 行走态断言：采样完整步态周期，手腕世界坐标 Z 前后摆幅 >= 0.25m，且全程贴身 |X| < 0.36m
  let minZL = Infinity, maxZL = -Infinity;
  let minZR = Infinity, maxZR = -Infinity;
  let maxAbsX = 0;
  let counterPhaseSamples = 0;
  for (let i = 0; i < 90; i += 1) {
    animator.update(1 / 60, { moveSpeed: 4.5 });
    const posL = computeFkWorldPos(handL, rootNode);
    const posR = computeFkWorldPos(handR, rootNode);
    minZL = Math.min(minZL, posL.z);
    maxZL = Math.max(maxZL, posL.z);
    minZR = Math.min(minZR, posR.z);
    maxZR = Math.max(maxZR, posR.z);
    maxAbsX = Math.max(maxAbsX, Math.abs(posL.x), Math.abs(posR.x));
    if ((posL.z - idleHandL.z) * (posR.z - idleHandR.z) < -0.005) {
      counterPhaseSamples += 1;
    }
  }

  const swingAmpL = maxZL - minZL;
  const swingAmpR = maxZR - minZR;
  assert.ok(
    swingAmpL >= 0.25 && swingAmpR >= 0.25,
    `行走时左右手腕世界 Z 摆幅必须 >= 0.25m，实测 L=${swingAmpL.toFixed(3)}m R=${swingAmpR.toFixed(3)}m`
  );
  assert.ok(maxAbsX < 0.36, `行走全程双臂必须贴近体侧 (|X| < 0.36m)，实测最大 ${maxAbsX.toFixed(3)}m`);
  assert.ok(counterPhaseSamples > 15, '行走时左右臂必须沿世界前后轴反相摆动');
});

test('WalkableSurfaceResolver 支持坡道 y(x,z) 平滑登顶、可进建筑门洞进屋、实墙阻挡与 100m 原点漂移', () => {
  const resolver = createWalkableSurfaceResolver({ baseGroundY: 0, characterHeightMeters: 1.75 });

  // 注册一座带南门洞 + 可登顶楼顶（y=3.2m）+ 西侧外挂坡道（0m -> 3.2m）的小建筑
  resolver.registerEnterableBuilding({
    id: 'outpost_house',
    zoneId: 'zone_outpost_interior',
    minX: -4,
    maxX: 4,
    minZ: -4,
    maxZ: 4,
    floorY: 0,
    wallHeight: 3.2,
    wallThickness: 0.35,
    roofTopY: 3.2,
    hasRoof: true,
    doorways: [{ wall: 'south', offsetMeters: 0, widthMeters: 2.2, heightMeters: 2.5 }],
    ramp: {
      id: 'west_roof_ramp',
      start: { x: -5.2, y: 0, z: 4.5 },
      end: { x: -5.2, y: 3.2, z: -2.0 },
      widthMeters: 2.4,
    },
  });
  // 衔接坡道顶部 (-5.2, 3.2, -2.0) 到楼顶 (-4, 3.2, -2.0) 的过渡小平台
  resolver.registerPlatform({
    id: 'ramp_landing_bridge',
    minX: -6.4,
    maxX: -3.8,
    minZ: -3.2,
    maxZ: -0.8,
    bottomY: 2.9,
    topY: 3.2,
  });

  // 1. 撞击东侧实心墙被精准阻挡（无法穿入 x < 4）
  const hitWall = resolver.resolveCharacterMove({ x: 5.0, y: 0, z: 0 }, { x: 2.0, y: 0, z: 0 }, 0.42);
  assert.ok(hitWall.position.x >= 4.4, `东侧实心墙应阻挡角色穿墙，实测 x=${hitWall.position.x}`);
  assert.ok(hitWall.collidedWallIds.length > 0);
  assert.equal(hitWall.isInsideBuilding, false);

  // 2. 从南侧开放门洞 (x=0, z=5.0 -> z=0.0) 顺畅走入室内
  const entered = resolver.resolveCharacterMove({ x: 0, y: 0, z: 5.0 }, { x: 0, y: 0, z: 0 }, 0.42);
  assert.equal(entered.isInsideBuilding, true);
  assert.equal(entered.insideZoneId, 'zone_outpost_interior');
  assert.ok(Math.abs(entered.position.z - 0) < 1e-3);

  // 3. 沿西侧坡道从 z=4.5 (y=0) 走到 z=-2.0 (y=3.2)，再踏上楼顶平台 (x=0, z=-2.0)
  let pos = { x: -5.2, y: 0, z: 4.8 };
  let midHeight = 0;
  for (let i = 1; i <= 20; i += 1) {
    const nextZ = 4.8 - (6.8 * i) / 20;
    const step = resolver.resolveCharacterMove(pos, { x: -5.2, y: pos.y, z: nextZ }, 0.42);
    pos = step.position;
    if (i === 10) midHeight = pos.y;
  }
  assert.ok(midHeight > 1.2 && midHeight < 2.2, `坡道中段高度应平滑插值，实测 ${midHeight}`);
  assert.ok(Math.abs(pos.y - 3.2) < 0.05, `坡道顶端必须抵达楼顶高度 3.2m，实测 ${pos.y}`);

  const onRoof = resolver.resolveCharacterMove(pos, { x: 0, y: pos.y, z: -2.0 }, 0.42);
  assert.equal(onRoof.surfaceType, 'platform');
  assert.ok(Math.abs(onRoof.position.y - 3.2) < 1e-3);
  assert.equal(onRoof.isInsideBuilding, false, '站在楼顶平台时不应误判为室内');

  // 4. 相机射线检测命中北侧实墙与屋顶楼板
  const wallRayHit = resolver.raycastCameraObstacle({ x: 0, y: 1.5, z: 0 }, { x: 0, y: 1.5, z: -8 });
  assert.ok(wallRayHit && wallRayHit.hit && wallRayHit.hitDistance < 4.1);

  // 5. 100m 整格原点漂移后门洞与坡道同样精确工作
  resolver.applyOriginShift(-100, 100);
  const shiftedEnter = resolver.resolveCharacterMove(
    { x: -100, y: 0, z: 105 },
    { x: -100, y: 0, z: 100 },
    0.42
  );
  assert.equal(shiftedEnter.isInsideBuilding, true);
  assert.equal(shiftedEnter.insideZoneId, 'zone_outpost_interior');
});

test('attachCameraOrbitInput v0.0.1.6 修复右键弹窗：requireRightButton=false 默认拦截 contextmenu', () => {
  const listeners = new Map();
  const mockDom = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const mockCamera = { rotateByDelta() {}, zoomByDelta() {} };

  // 默认 requireRightButton: false -> 必须阻止浏览器原生右键菜单弹出
  const handle = attachCameraOrbitInput(mockDom, mockCamera, { requireRightButton: false });
  let prevented = false;
  listeners.get('contextmenu')({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true, 'requireRightButton=false 时 contextmenu 必须调用 preventDefault()');
  handle.dispose();

  // 仅当显式传入 allowContextMenu: true 时才放行
  const allowHandle = attachCameraOrbitInput(mockDom, mockCamera, {
    requireRightButton: false,
    allowContextMenu: true,
  });
  let preventedWhenAllowed = false;
  listeners.get('contextmenu')({ preventDefault() { preventedWhenAllowed = true; } });
  assert.equal(preventedWhenAllowed, false);
  allowHandle.dispose();
});

test('HumanoidAnimationClipPlayer 骨名规范化、Root/Hips 水平根位移剥离、状态跨淡融合与无 Clip 优雅回退', () => {
  const root = new MockObject3D('HeroRoot');
  const arm = new MockObject3D('Armature');
  arm.scale = { x: 0.01, y: 0.01, z: 0.01 };
  root.add(arm);
  for (const name of ['Root', 'Hips', 'Spine_01', 'Spine_03', 'Thumb_01.001', 'UpperLeg_L', 'UpperLeg_R']) {
    const b = new MockObject3D(name);
    if (name === 'Hips') b.position.set(0, 87.6, 0);
    arm.add(b);
  }

  // 1. 验证骨名前缀剥离、Blender .001 别名重映射与 Hips 水平 X/Z 根位移剥离（保留 Y 轴自然起伏）
  const rawWalkClip = {
    name: 'walk_forward',
    duration: 1.1,
    tracks: [
      {
        name: 'mixamorig:Hips.position',
        times: new Float32Array([0, 0.5, 1.0]),
        values: new Float32Array([0, 85, 0, 12, 82, 48, 25, 85, 96]),
      },
      {
        name: 'Armature/Thumb_01_1.quaternion',
        times: new Float32Array([0, 1]),
        values: new Float32Array([0, 0, 0, 1, 0, 0.1, 0, 0.99]),
      },
    ],
  };
  const sanitized = sanitizeAnimationClipForSkeleton(rawWalkClip, root);
  assert.equal(sanitized.matchedTrackCount, 2);
  assert.equal(sanitized.strippedRootMotionTracks, 1);
  assert.equal(sanitized.clip.tracks[0].name, 'Hips.position');
  assert.equal(sanitized.clip.tracks[1].name, 'Thumb_01.001.quaternion');
  // 水平 X/Z 锁定在 0，垂直 Y 起伏 85 -> 82 -> 85 完整保留！
  assert.equal(sanitized.clip.tracks[0].values[3], 0);
  assert.equal(sanitized.clip.tracks[0].values[4], 82);
  assert.equal(sanitized.clip.tracks[0].values[5], 0);
  assert.equal(sanitized.clip.tracks[0].values[8], 0);

  // 2. Mock Three.js AnimationMixer 验证 idle -> walk -> run 平滑 crossFadeTo 与自适应 timeScale
  const fadeLog = [];
  let mixerStopped = false;
  let mixerUncached = false;
  class MockAction {
    constructor(clip) { this.clip = clip; this.timeScale = 1; this.weight = 1; this.playing = false; }
    reset() { return this; }
    setEffectiveWeight(w) { this.weight = w; return this; }
    setEffectiveTimeScale(s) { this.timeScale = s; return this; }
    play() { this.playing = true; return this; }
    crossFadeTo(target, duration) { fadeLog.push({ from: this.clip.name, to: target.clip.name, duration }); }
  }
  class MockAnimationMixer {
    constructor() { this.elapsed = 0; }
    clipAction(clip) { return new MockAction(clip); }
    update(dt) { this.elapsed += dt; }
    stopAllAction() { mixerStopped = true; }
    uncacheRoot() { mixerUncached = true; }
  }

  const manifestPath = path.resolve(
    testDir,
    '..',
    '..',
    '..',
    'SharedAssets',
    'animations',
    'synty-locomotion',
    'manifest.json'
  );
  const loadedManifest = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, 'utf8'))
    : null;

  const idleClip = { name: 'idle_standing', duration: 1.83, tracks: [{ name: 'Hips.quaternion', times: new Float32Array([0]), values: new Float32Array([0, 0, 0, 1]) }] };
  const runClip = { name: 'run_forward', duration: 0.76, tracks: [{ name: 'Hips.quaternion', times: new Float32Array([0]), values: new Float32Array([0, 0, 0, 1]) }] };

  const clipPlayer = createHumanoidAnimationClipPlayer(root, {
    clips: [idleClip, rawWalkClip, runClip],
    manifest: loadedManifest,
    threeNamespace: { AnimationMixer: MockAnimationMixer },
    crossFadeSeconds: 0.22,
  });

  assert.equal(clipPlayer.getMode(), 'clip');
  let snap = clipPlayer.update(0.016, { moveSpeed: 0 });
  assert.equal(snap.currentState, LOCOMOTION_STATES.IDLE);

  snap = clipPlayer.update(0.016, { moveSpeed: 2.6 });
  assert.equal(snap.currentState, LOCOMOTION_STATES.WALK);
  assert.ok(snap.timeScale > 1.0);

  snap = clipPlayer.update(0.016, { moveSpeed: 4.9 });
  assert.equal(snap.currentState, LOCOMOTION_STATES.RUN);
  assert.equal(fadeLog.length, 2);
  assert.equal(fadeLog[0].from, 'idle_standing');
  assert.equal(fadeLog[0].to, 'walk_forward');
  assert.equal(fadeLog[1].to, 'run_forward');

  clipPlayer.dispose();
  assert.equal(mixerStopped, true);
  assert.equal(mixerUncached, true);

  // 3. 无商业动画包（--no-commercial）无缝降级为 procedural_fallback
  const fallbackPlayer = createHumanoidAnimationClipPlayer(root, { clips: [] });
  assert.equal(fallbackPlayer.getMode(), 'procedural_fallback');
  const fbSnap = fallbackPlayer.update(0.016, { moveSpeed: 3.0 });
  assert.equal(fbSnap.mode, 'procedural_fallback');
  assert.equal(fbSnap.currentState, LOCOMOTION_STATES.WALK);
  fallbackPlayer.dispose();
});

test('applySharedMaterialPreservingDoubleSide 保留 DoubleSide 防破面且不破坏 FrontSide 网格并缓存复用', () => {
  const mockThree = { FrontSide: 0, DoubleSide: 2 };
  let baseCloneCount = 0;
  const sharedAtlasMaterial = {
    name: 'SharedAtlasMat',
    side: mockThree.FrontSide,
    clone() {
      baseCloneCount += 1;
      return { ...this, name: `${this.name}_DoubleSide`, needsUpdate: false };
    },
  };

  const charRoot = new MockObject3D('CharacterWithCape');
  const bodyMesh = new MockSkinnedMesh('BodyMesh');
  bodyMesh.material = { side: mockThree.FrontSide };
  const capeMesh = new MockSkinnedMesh('CapeMesh');
  capeMesh.material = { side: mockThree.DoubleSide };
  const collarMesh = new MockSkinnedMesh('CollarMesh');
  collarMesh.material = { side: mockThree.DoubleSide };
  charRoot.add(bodyMesh);
  charRoot.add(capeMesh);
  charRoot.add(collarMesh);

  const report = applySharedMaterialPreservingDoubleSide(charRoot, sharedAtlasMaterial, mockThree);
  assert.equal(report.totalMeshCount, 3);
  assert.equal(report.frontSidedMeshCount, 1);
  assert.equal(report.doubleSidedMeshCount, 2);

  // FrontSide 网格保持原共享材质不被污染
  assert.equal(bodyMesh.material, sharedAtlasMaterial);
  assert.equal(bodyMesh.material.side, mockThree.FrontSide);
  // 两个 DoubleSide 网格均保留 DoubleSide，且共享同一份缓存派生材质（baseMaterial 仅 clone 1 次，零显存暴涨）
  assert.equal(capeMesh.material.side, mockThree.DoubleSide);
  assert.equal(collarMesh.material.side, mockThree.DoubleSide);
  assert.equal(capeMesh.material, collarMesh.material);
  assert.equal(baseCloneCount, 1);
});
