// BipedalMechWeaponMountV0201.test.mjs — 决策 #60 Wave 1 (FTEngine v0.2.0.1) 专项回归单测。
// 验证 BipedalMechAnimator.syncExternalWeaponMount：
//   1. 机体绕 Y 轴旋转 90° / 180° 时，默认 parentLocal 空间无双重旋转且世界朝向严格匹配骨骼；
//   2. compensateRestPose: true 对带 35° 固有静息倾角的 Spine_03 静息态严格输出局部单位四元数 (angleTo < 1e-5)，
//      施加 +15° 动态俯仰后精确跟踪 15°（含显式 captureWeaponMountRestPose、restBoneLocalQuatInv 覆盖及 update 后自动捕获）；
//   3. 连续 1,000 次调用稳态复用 scratch，Vector3 / Quaternion 堆分配严格为 0；
//   4. 显式 coordinateSpace: 'world' 向后兼容、无 .invert()/.multiply() 鸭子类型四元数兼容及 v0.2.0.1 版本对齐。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createBipedalMechAnimator } from '../animation/character-camera-rig/BipedalMechAnimator.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

function degToRad(deg) {
  return (deg * Math.PI) / 180;
}

function quatFromAxisAngle(ax, ay, az, rad) {
  const len = Math.hypot(ax, ay, az) || 1;
  const half = rad * 0.5;
  const s = Math.sin(half);
  return {
    x: (ax / len) * s,
    y: (ay / len) * s,
    z: (az / len) * s,
    w: Math.cos(half),
  };
}

function quatMultiply(a, b) {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

function quatConjugate(q) {
  const len = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  return { x: -q.x / len, y: -q.y / len, z: -q.z / len, w: q.w / len };
}

function quatRotateVec(q, v) {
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

function quatAngleBetween(a, b) {
  const la = Math.hypot(a.x, a.y, a.z, a.w) || 1;
  const lb = Math.hypot(b.x, b.y, b.z, b.w) || 1;
  const dot = Math.abs(
    (a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w) / (la * lb)
  );
  return 2 * Math.acos(Math.min(1, Math.max(-1, dot)));
}

function createCountingThreeNamespace() {
  const stats = {
    vector3Created: 0,
    quaternionCreated: 0,
    reset() {
      this.vector3Created = 0;
      this.quaternionCreated = 0;
    },
  };

  class MockVector3 {
    constructor(x = 0, y = 0, z = 0) {
      stats.vector3Created += 1;
      this.x = x;
      this.y = y;
      this.z = z;
    }
    set(x, y, z) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
    copy(v) {
      this.x = v.x;
      this.y = v.y;
      this.z = v.z;
      return this;
    }
    clone() {
      return new MockVector3(this.x, this.y, this.z);
    }
  }

  class MockQuaternion {
    constructor(x = 0, y = 0, z = 0, w = 1) {
      stats.quaternionCreated += 1;
      this.x = x;
      this.y = y;
      this.z = z;
      this.w = w;
    }
    set(x, y, z, w) {
      this.x = x;
      this.y = y;
      this.z = z;
      this.w = w;
      return this;
    }
    copy(q) {
      this.x = q.x;
      this.y = q.y;
      this.z = q.z;
      this.w = q.w;
      return this;
    }
    invert() {
      const c = quatConjugate(this);
      this.x = c.x;
      this.y = c.y;
      this.z = c.z;
      this.w = c.w;
      return this;
    }
    multiply(q) {
      const m = quatMultiply(this, q);
      this.x = m.x;
      this.y = m.y;
      this.z = m.z;
      this.w = m.w;
      return this;
    }
    clone() {
      return new MockQuaternion(this.x, this.y, this.z, this.w);
    }
    angleTo(other) {
      return quatAngleBetween(this, other);
    }
  }

  return {
    stats,
    THREE: {
      Vector3: MockVector3,
      Quaternion: MockQuaternion,
    },
  };
}

class SceneNode {
  constructor(name, { position = [0, 0, 0], quaternion = [0, 0, 0, 1], scale = [1, 1, 1] } = {}) {
    this.name = name;
    this.parent = null;
    this.children = [];
    this.position = {
      x: position[0],
      y: position[1],
      z: position[2],
      set(x, y, z) {
        this.x = x;
        this.y = y;
        this.z = z;
        return this;
      },
      copy(v) {
        this.x = v.x;
        this.y = v.y;
        this.z = v.z;
        return this;
      },
    };
    this.quaternion = {
      x: quaternion[0],
      y: quaternion[1],
      z: quaternion[2],
      w: quaternion[3],
      set(x, y, z, w) {
        this.x = x;
        this.y = y;
        this.z = z;
        this.w = w;
        return this;
      },
      copy(q) {
        this.x = q.x;
        this.y = q.y;
        this.z = q.z;
        this.w = q.w;
        return this;
      },
    };
    this.scale = { x: scale[0], y: scale[1], z: scale[2] };
  }

  add(child) {
    child.parent = this;
    this.children.push(child);
    return this;
  }

  _computeWorldTransform() {
    const chain = [];
    let cur = this;
    while (cur) {
      chain.push(cur);
      cur = cur.parent;
    }
    let pos = { x: 0, y: 0, z: 0 };
    let quat = { x: 0, y: 0, z: 0, w: 1 };
    let scale = { x: 1, y: 1, z: 1 };
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const node = chain[i];
      const scaled = {
        x: node.position.x * scale.x,
        y: node.position.y * scale.y,
        z: node.position.z * scale.z,
      };
      const rotated = quatRotateVec(quat, scaled);
      pos = { x: pos.x + rotated.x, y: pos.y + rotated.y, z: pos.z + rotated.z };
      const len = Math.hypot(node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w) || 1;
      quat = quatMultiply(quat, {
        x: node.quaternion.x / len,
        y: node.quaternion.y / len,
        z: node.quaternion.z / len,
        w: node.quaternion.w / len,
      });
      scale = {
        x: scale.x * node.scale.x,
        y: scale.y * node.scale.y,
        z: scale.z * node.scale.z,
      };
    }
    return { pos, quat, scale };
  }

  getWorldPosition(target) {
    const { pos } = this._computeWorldTransform();
    target.set(pos.x, pos.y, pos.z);
    return target;
  }

  getWorldQuaternion(target) {
    const { quat } = this._computeWorldTransform();
    target.set(quat.x, quat.y, quat.z, quat.w);
    return target;
  }

  worldToLocal(vec) {
    const { pos, quat, scale } = this._computeWorldTransform();
    const rel = { x: vec.x - pos.x, y: vec.y - pos.y, z: vec.z - pos.z };
    const invQ = quatConjugate(quat);
    const unrot = quatRotateVec(invQ, rel);
    vec.set(
      unrot.x / (scale.x || 1),
      unrot.y / (scale.y || 1),
      unrot.z / (scale.z || 1)
    );
    return vec;
  }
}

function buildSynty71MechFixture({ spine03RestTiltDeg = 35 } = {}) {
  const mechRoot = new SceneNode('Dongfeng07_MechRoot');
  const armature = new SceneNode('Armature', { scale: [0.01, 0.01, 0.01] });
  const hips = new SceneNode('Hips', { position: [0, 120, 0] });
  const spine01 = new SceneNode('Spine_01', { position: [0, 35, 0] });
  const spine02 = new SceneNode('Spine_02', { position: [0, 35, 0] });
  const restTiltQ = quatFromAxisAngle(1, 0, 0, degToRad(spine03RestTiltDeg));
  const spine03 = new SceneNode('Spine_03', {
    position: [0, 40, 12],
    quaternion: [restTiltQ.x, restTiltQ.y, restTiltQ.z, restTiltQ.w],
  });
  const rightHand = new SceneNode('Hand_R', {
    position: [65, -20, 18],
    quaternion: [0, 0, 0, 1],
  });

  mechRoot.add(armature);
  armature.add(hips);
  hips.add(spine01);
  spine01.add(spine02);
  spine02.add(spine03);
  spine03.add(rightHand);

  const shoulderCannonMount = new SceneNode('ShoulderCannonMount');
  mechRoot.add(shoulderCannonMount);

  return { mechRoot, armature, hips, spine01, spine02, spine03, rightHand, shoulderCannonMount };
}

test('v0.2.0.1-1: 机体绕 Y 轴旋转 90° 与 180° 时 parentLocal 挂点零双重旋转且世界朝向严格匹配骨骼', () => {
  const { THREE } = createCountingThreeNamespace();
  const { mechRoot, spine03, shoulderCannonMount } = buildSynty71MechFixture({ spine03RestTiltDeg: 22 });
  const animator = createBipedalMechAnimator(mechRoot, { archetype: 'mech' });

  for (const yawDeg of [90, 180, -135]) {
    const rootYawQ = quatFromAxisAngle(0, 1, 0, degToRad(yawDeg));
    mechRoot.position.set(14.5, 1.2, -8.25);
    mechRoot.quaternion.set(rootYawQ.x, rootYawQ.y, rootYawQ.z, rootYawQ.w);

    // 默认 3 参向后兼容签名，默认使用 coordinateSpace: 'parentLocal'
    const ok = animator.syncExternalWeaponMount('chest', shoulderCannonMount, THREE);
    assert.equal(ok, true);

    const boneWorldPos = spine03.getWorldPosition(new THREE.Vector3());
    const mountWorldPos = shoulderCannonMount.getWorldPosition(new THREE.Vector3());
    assert.ok(Math.abs(mountWorldPos.x - boneWorldPos.x) < 1e-5, `yaw=${yawDeg} X 位置漂移`);
    assert.ok(Math.abs(mountWorldPos.y - boneWorldPos.y) < 1e-5, `yaw=${yawDeg} Y 位置漂移`);
    assert.ok(Math.abs(mountWorldPos.z - boneWorldPos.z) < 1e-5, `yaw=${yawDeg} Z 位置漂移`);

    const boneWorldQuat = spine03.getWorldQuaternion(new THREE.Quaternion());
    const mountWorldQuat = shoulderCannonMount.getWorldQuaternion(new THREE.Quaternion());
    const worldAngleError = quatAngleBetween(mountWorldQuat, boneWorldQuat);
    assert.ok(
      worldAngleError < 1e-5,
      `yaw=${yawDeg} 世界朝向误差应 < 1e-5 rad（防双重旋转），实得 ${worldAngleError}`
    );

    // 确认局部四元数只包含骨骼相对根的 22° 倾角，不含 mechRoot 的 yawDeg
    const expectedLocalQ = quatFromAxisAngle(1, 0, 0, degToRad(22));
    const localAngleError = quatAngleBetween(shoulderCannonMount.quaternion, expectedLocalQ);
    assert.ok(
      localAngleError < 1e-5,
      `yaw=${yawDeg} 父局部四元数不应混入根旋转，实得误差 ${localAngleError}`
    );
  }
});

test('v0.2.0.1-2: compensateRestPose: true 消除 35° Spine_03 静息倾角（静息单位四元数 <1e-5）并精确跟踪 +15° 动态俯仰', () => {
  const { THREE } = createCountingThreeNamespace();
  const { mechRoot, spine03, shoulderCannonMount } = buildSynty71MechFixture({ spine03RestTiltDeg: 35 });
  const animator = createBipedalMechAnimator(mechRoot, { archetype: 'mech' });

  // 即使机体已转向 90°，静息态也应严格归零为单位四元数
  const rootYaw90 = quatFromAxisAngle(0, 1, 0, degToRad(90));
  mechRoot.quaternion.set(rootYaw90.x, rootYaw90.y, rootYaw90.z, rootYaw90.w);

  const okRest = animator.syncExternalWeaponMount('chest', shoulderCannonMount, THREE, {
    coordinateSpace: 'parentLocal',
    compensateRestPose: true,
  });
  assert.equal(okRest, true);

  const identity = { x: 0, y: 0, z: 0, w: 1 };
  const restErr = quatAngleBetween(shoulderCannonMount.quaternion, identity);
  assert.ok(restErr < 1e-5, `静息态抵消后应严格为单位四元数 (<1e-5)，实得 ${restErr}`);

  // 施加 +15° 绕 X 轴动态俯仰（总骨骼倾角 = 35° + 15° = 50°）
  const tilted50 = quatFromAxisAngle(1, 0, 0, degToRad(50));
  spine03.quaternion.set(tilted50.x, tilted50.y, tilted50.z, tilted50.w);

  animator.syncExternalWeaponMount('chest', shoulderCannonMount, THREE, {
    coordinateSpace: 'parentLocal',
    compensateRestPose: true,
  });

  const expectedPitch15 = quatFromAxisAngle(1, 0, 0, degToRad(15));
  const dynamicErr = quatAngleBetween(shoulderCannonMount.quaternion, expectedPitch15);
  assert.ok(
    dynamicErr < 1e-5,
    `施加 +15° 动态俯仰后应精确跟踪 15° (<1e-5)，实得误差 ${dynamicErr}`
  );

  // 验证显式 captureWeaponMountRestPose 与外部 restBoneLocalQuatInv 覆盖
  animator.resetToRestPose();
  animator.clearWeaponMountRestPoseCache();
  const capturedInv = animator.captureWeaponMountRestPose('chest', mechRoot, THREE);
  assert.ok(capturedInv && typeof capturedInv.w === 'number', 'captureWeaponMountRestPose 应返回有效四元数');

  spine03.quaternion.set(tilted50.x, tilted50.y, tilted50.z, tilted50.w);
  animator.syncExternalWeaponMount('chest', shoulderCannonMount, THREE, {
    coordinateSpace: 'parentLocal',
    restBoneLocalQuatInv: capturedInv,
  });
  assert.ok(
    quatAngleBetween(shoulderCannonMount.quaternion, expectedPitch15) < 1e-5,
    '显式 restBoneLocalQuatInv 覆盖应同样精确输出 15°'
  );

  // 验证即便先调用了 update() 改变了骨骼姿态，首次 compensateRestPose: true 也能从构造期静息态精确反推（不被首帧动画污染）
  const fixtureAfterUpdate = buildSynty71MechFixture({ spine03RestTiltDeg: 35 });
  const animator2 = createBipedalMechAnimator(fixtureAfterUpdate.mechRoot, { archetype: 'mech' });
  animator2.update(1 / 60, { moveSpeed: 0, torsoAimYawRadians: 0.35 });
  // 在动画已偏转的帧里首次触发 compensateRestPose: true 自动捕获
  animator2.syncExternalWeaponMount('chest', fixtureAfterUpdate.shoulderCannonMount, THREE, {
    coordinateSpace: 'parentLocal',
    compensateRestPose: true,
  });
  // 随后回到静息态并施加 +15° 俯仰：若缓存未被首帧动画污染，静息态必为单位四元数且 +15° 误差必 < 1e-5
  animator2.resetToRestPose();
  animator2.syncExternalWeaponMount('chest', fixtureAfterUpdate.shoulderCannonMount, THREE, {
    coordinateSpace: 'parentLocal',
    compensateRestPose: true,
  });
  assert.ok(
    quatAngleBetween(fixtureAfterUpdate.shoulderCannonMount.quaternion, identity) < 1e-5,
    'update() 后首次自动捕获不应被动画帧污染，回到静息态应严格为单位四元数'
  );
  const dynamic15FromRest = quatFromAxisAngle(1, 0, 0, degToRad(50));
  fixtureAfterUpdate.spine03.quaternion.set(
    dynamic15FromRest.x,
    dynamic15FromRest.y,
    dynamic15FromRest.z,
    dynamic15FromRest.w
  );
  animator2.syncExternalWeaponMount('chest', fixtureAfterUpdate.shoulderCannonMount, THREE, {
    coordinateSpace: 'parentLocal',
    compensateRestPose: true,
  });
  const errAfterUpdate = quatAngleBetween(fixtureAfterUpdate.shoulderCannonMount.quaternion, expectedPitch15);
  assert.ok(
    errAfterUpdate < 1e-5,
    `update() 后首次自动捕获仍应基于构造期静息态反推 15°，实得误差 ${errAfterUpdate}`
  );
});

test('v0.2.0.1-3: 连续调用 1,000 次 syncExternalWeaponMount 稳态复用 scratch 严格 0 次 Vector3/Quaternion 堆分配', () => {
  const { THREE, stats } = createCountingThreeNamespace();
  const { mechRoot, shoulderCannonMount } = buildSynty71MechFixture({ spine03RestTiltDeg: 35 });
  const animator = createBipedalMechAnimator(mechRoot, { archetype: 'mech' });

  // 首次预热（初始化懒缓存 scratch 与静息逆四元数缓存）
  assert.equal(
    animator.syncExternalWeaponMount('chest', shoulderCannonMount, THREE, {
      coordinateSpace: 'parentLocal',
      compensateRestPose: true,
    }),
    true
  );
  assert.ok(stats.vector3Created > 0 && stats.quaternionCreated > 0, '预热调用应懒初始化内部 scratch');

  // 清零计数器，连续 1,000 次跨帧同步
  stats.reset();
  for (let i = 0; i < 1000; i += 1) {
    const yawQ = quatFromAxisAngle(0, 1, 0, (i * 0.01) % (Math.PI * 2));
    mechRoot.quaternion.set(yawQ.x, yawQ.y, yawQ.z, yawQ.w);
    const ok = animator.syncExternalWeaponMount('chest', shoulderCannonMount, THREE, {
      coordinateSpace: 'parentLocal',
      compensateRestPose: true,
    });
    assert.equal(ok, true);
  }

  assert.equal(stats.vector3Created, 0, `1000 次调用不应新建 Vector3，实得 ${stats.vector3Created}`);
  assert.equal(stats.quaternionCreated, 0, `1000 次调用不应新建 Quaternion，实得 ${stats.quaternionCreated}`);
});

test('v0.2.0.1-4: 显式 world 模式向后兼容、极简鸭子类型 Quaternion 兼容与 v0.2.0.1 版本对齐', () => {
  const { THREE } = createCountingThreeNamespace();
  const { mechRoot, spine03, shoulderCannonMount } = buildSynty71MechFixture({ spine03RestTiltDeg: 30 });
  const animator = createBipedalMechAnimator(mechRoot, { archetype: 'mech' });

  const rootYaw90 = quatFromAxisAngle(0, 1, 0, degToRad(90));
  mechRoot.position.set(10, 2, -5);
  mechRoot.quaternion.set(rootYaw90.x, rootYaw90.y, rootYaw90.z, rootYaw90.w);

  // 显式 'world' 模式：直接输出世界位置与世界四元数（不折算回 parentLocal）
  const okWorld = animator.syncExternalWeaponMount('chest', shoulderCannonMount, THREE, {
    coordinateSpace: 'world',
  });
  assert.equal(okWorld, true);

  const expectedWorldPos = spine03.getWorldPosition(new THREE.Vector3());
  const expectedWorldQuat = spine03.getWorldQuaternion(new THREE.Quaternion());
  assert.ok(Math.abs(shoulderCannonMount.position.x - expectedWorldPos.x) < 1e-5);
  assert.ok(Math.abs(shoulderCannonMount.position.y - expectedWorldPos.y) < 1e-5);
  assert.ok(Math.abs(shoulderCannonMount.position.z - expectedWorldPos.z) < 1e-5);
  assert.ok(quatAngleBetween(shoulderCannonMount.quaternion, expectedWorldQuat) < 1e-5);

  // 极简鸭子类型 Quaternion（仅含 set/copy，不含 invert/multiply，兼容 character-camera-rig-demo.html）
  class MinimalDemoVector3 {
    constructor(x = 0, y = 0, z = 0) {
      this.x = x;
      this.y = y;
      this.z = z;
    }
    set(x, y, z) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
    copy(v) {
      this.x = v.x;
      this.y = v.y;
      this.z = v.z;
      return this;
    }
  }
  class MinimalDemoQuaternion {
    constructor(x = 0, y = 0, z = 0, w = 1) {
      this.x = x;
      this.y = y;
      this.z = z;
      this.w = w;
    }
    set(x, y, z, w) {
      this.x = x;
      this.y = y;
      this.z = z;
      this.w = w;
      return this;
    }
    copy(q) {
      this.x = q.x;
      this.y = q.y;
      this.z = q.z;
      this.w = q.w;
      return this;
    }
  }
  const minimalNs = { Vector3: MinimalDemoVector3, Quaternion: MinimalDemoQuaternion };
  const okMinimal = animator.syncExternalWeaponMount('chest', shoulderCannonMount, minimalNs, {
    coordinateSpace: 'parentLocal',
    compensateRestPose: true,
  });
  assert.equal(okMinimal, true);
  assert.ok(quatAngleBetween(shoulderCannonMount.quaternion, { x: 0, y: 0, z: 0, w: 1 }) < 1e-5);

  // 版本号校验：package.json 与 FtWorldRenderPipeline 均 >= 0.2.0.1 且一致
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[2-9]|[1-9]\d+)\.\d+\.\d+$/);
  const pipeline = createFtWorldRenderPipeline({ enableShadows: false });
  assert.equal(pipeline.getDiagnostics().pipelineVersion, pkg.version);
  pipeline.dispose();
});
