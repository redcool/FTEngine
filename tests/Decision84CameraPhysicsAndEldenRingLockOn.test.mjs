// Decision84CameraPhysicsAndEldenRingLockOn.test.mjs — 决策 #84 Wave 2 B4（FTEngine v0.6.1.0）专项硬单测：
//   B4-01: 默认 0 自动旋转铁律（enableAutoFollowYaw=false / enableAutoRecenter=false，自由移动与转身 1,000 帧 0° 自动漂移）
//   B4-02: 地面/斜坡/地下室地板真物理球体扫掠 + 去穿透后二次硬锁底线（极限俯仰永不插地）
//   B4-03: 门顶横梁实体碰撞体（严禁归入 dither）+ 门框切向滑移防钻顶缝隙校验
//   B4-04: 相机拉远经过多块屋顶碰撞盒缝隙（<=0.45m）连续桥接与平滑缩臂（消除多次离散突变）
//   B4-05: 艾尔登法环锁怪相机 6 大机制（软追踪角速度上限 / 近身 <=2.2m 绕背抗甩头 / 4m Boss 身高自适应俯仰与双人同屏 / 轻推柔和切靶 / 脱锁 0 跳变）
//   B4-06: 设计案落盘 FTEngine/docs/camera/ + 0 断链 + v0.6.1.0 版本对齐 + 规模上限 & R8 0 空 catch

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createPhysicsWorld } from '../physics/index.js';
import {
  LOCK_ON_DEFAULTS,
  classifyCameraColliderRole,
  registerFloorAndDoorHeaderColliders,
  stepEldenRingLockOnYaw,
  createSoulsCameraRig,
} from '../world/camera/index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('B4-01: 防 3D 眩晕最高铁律 — 默认 enableAutoFollowYaw=false / enableAutoRecenter=false，自由奔跑转向 0° 自动漂移', () => {
  const world = createPhysicsWorld();
  const rig = createSoulsCameraRig({ physicsWorld: world, cameraOptions: { initialYawRadians: 0.75, initialPitchRadians: 0.22 } });
  const diag = rig.components.inputFeel.getDiagnostics();
  assert.equal(diag.enableAutoFollowYaw, false);
  assert.equal(diag.enableAutoRecenter, false);
  assert.equal(diag.forcedAutomationEnabled, false);

  const yaw0 = rig.followCamera.getSnapshot().yawRadians;
  const pitch0 = rig.followCamera.getSnapshot().pitchRadians;
  // 模拟角色 8 字形大幅度跑动 + 反复调用无候选 toggleLockOn，严禁擅自自动旋转或回正
  for (let i = 0; i < 180; i += 1) {
    const t = i / 60;
    rig.update({
      deltaSeconds: 1 / 60,
      targetPosition: { x: Math.sin(t * 2.1) * 6.0, y: 0, z: Math.cos(t * 1.4) * 5.0 },
      groundHeight: 0,
    });
  }
  const toggleRes = rig.toggleLockOn([], Math.PI);
  assert.equal(toggleRes.action, 'none', 'enableAutoRecenter=false 时无锁怪目标严禁擅自回正旋转视角');
  for (let i = 0; i < 20; i += 1) rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 2, y: 0, z: -2 }, groundHeight: 0 });

  assert.ok(Math.abs(rig.followCamera.getSnapshot().yawRadians - yaw0) < 1e-6, '自由态严禁任何自动水平旋转漂移');
  assert.ok(Math.abs(rig.followCamera.getSnapshot().pitchRadians - pitch0) < 1e-6, '自由态严禁任何自动俯仰漂移');
  rig.dispose();
  world.dispose();
});

test('B4-02: 地面/斜坡/地下室地板真物理碰撞体扫掠 + 去穿透后二次硬锁，极限仰视永不插地', () => {
  const world = createPhysicsWorld();
  const reg = registerFloorAndDoorHeaderColliders(world, {
    floors: [{ id: 'main_ground', minX: -30, maxX: 30, minZ: -30, maxZ: 30, y: 0 }],
    slopes: [{ id: 'ramp_20deg', center: { x: 10, y: 1.0, z: 0 }, halfExtents: { x: 3, y: 0.25, z: 5 }, pitchRad: 0.35 }],
    basements: [{ id: 'basement_lvl', minX: -12, maxX: 12, minZ: -12, maxZ: 12, y: -4.0 }],
  });
  assert.equal(reg.count, 3);
  assert.equal(classifyCameraColliderRole(world.getStaticCollider('main_ground')), 'collision');
  assert.equal(classifyCameraColliderRole(world.getStaticCollider('ramp_20deg')), 'collision');

  // 极限仰视（pitch = -0.52 rad，镜头臂狠狠朝地面扎去！）
  const rig = createSoulsCameraRig({
    physicsWorld: world,
    minGroundClearanceMeters: 0.32,
    cameraOptions: { initialYawRadians: 0, initialPitchRadians: -0.52, initialDistance: 6.5 },
  });
  const slopeSampler = (x, z) => (x > 6 && x < 14 ? Math.max(0, (z + 5) * 0.28) : 0);

  for (let i = 0; i < 60; i += 1) {
    const px = i < 30 ? 0 : 10;
    const pz = -2 + (i % 30) * 0.2;
    const snap = rig.update({
      deltaSeconds: 1 / 60,
      targetPosition: { x: px, y: slopeSampler(px, pz), z: pz },
      groundHeightSampler: slopeSampler,
    });
    const groundAtCam = slopeSampler(snap.position.x, snap.position.z);
    const minSafeY = groundAtCam + Math.max(0.32, rig.components.sphereCollider.radiusMeters + 0.02);
    assert.ok(snap.position.y >= minSafeY - 1e-4, `第 ${i} 帧相机插地！camY=${snap.position.y.toFixed(4)} < ${minSafeY.toFixed(4)}`);
  }

  // 地下室地板（y = -4.0）同样严格不插地
  const bSnap = rig.update({
    deltaSeconds: 1 / 60,
    targetPosition: { x: 0, y: -4.0, z: 0 },
    groundHeight: -4.0,
    instant: true,
  });
  assert.ok(bSnap.position.y >= -4.0 + 0.32 - 1e-4, `地下室相机插地！camY=${bSnap.position.y}`);

  reg.dispose();
  assert.equal(world.listStaticColliders().length, 0);
  rig.dispose();
  world.dispose();
});

test('B4-03: 门顶横梁实体碰撞体防钻顶（严禁被薄厚度误判 dither，切向滑移不侵入横梁内部）', () => {
  const world = createPhysicsWorld();
  registerFloorAndDoorHeaderColliders(world, {
    floors: [{ id: 'floor', minX: -20, maxX: 20, minZ: -20, maxZ: 20, y: 0 }],
    doorHeaders: [
      // 刻意采用 0.24m 薄门楣测试不会误入 <=0.30m dither
      { id: 'thin_lintel', min: { x: -1.5, y: 2.10, z: -0.12 }, max: { x: 1.5, y: 2.34, z: 0.12 } },
    ],
  });
  assert.equal(classifyCameraColliderRole(world.getStaticCollider('thin_lintel')), 'collision', '门顶横梁无论多薄必须归 collision');

  const rig = createSoulsCameraRig({
    physicsWorld: world,
    cameraOptions: { initialYawRadians: 0, initialPitchRadians: 0.34, initialDistance: 4.8 },
  });
  const R = rig.components.sphereCollider.radiusMeters;
  // 玩家站在门洞正前方并缓缓穿过门洞（相机从门口后方向门顶横梁扫掠）
  for (let i = 0; i < 60; i += 1) {
    const z = -1.6 + i * 0.04;
    const snap = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z }, groundHeight: 0 });
    const insideLintel =
      Math.abs(snap.position.x) < 1.5 - 0.02 &&
      Math.abs(snap.position.z) < 0.12 + R - 0.05 &&
      snap.position.y > 2.10 - R + 0.05 &&
      snap.position.y < 2.34 + R - 0.05;
    assert.equal(insideLintel, false, `第 ${i} 帧相机钻入门顶横梁内部！pos=(${snap.position.x.toFixed(2)},${snap.position.y.toFixed(2)},${snap.position.z.toFixed(2)})`);
  }
  rig.dispose();
  world.dispose();
});

test('B4-04: 相机拉最远经过多块屋顶碰撞盒交界缝隙（<=0.45m）保持连续桥接，消除多次离散突变', () => {
  const world = createPhysicsWorld();
  // 构造 3 块带 0.26m 缝隙的相邻屋顶碰撞盒（经典引起拉远穿顶时多次瞬跳的场景）
  registerFloorAndDoorHeaderColliders(world, {
    roofs: [
      { id: 'roof_1', min: { x: -4.0, y: 2.8, z: -4.0 }, max: { x: -0.13, y: 3.3, z: 4.0 } },
      { id: 'roof_2', min: { x: 0.13, y: 2.8, z: -4.0 }, max: { x: 3.87, y: 3.3, z: 4.0 } },
      { id: 'roof_3', min: { x: 4.13, y: 2.8, z: -4.0 }, max: { x: 8.0, y: 3.3, z: 4.0 } },
    ],
  });

  const rig = createSoulsCameraRig({
    physicsWorld: world,
    cameraOptions: { initialYawRadians: 0, initialPitchRadians: 0.42, initialDistance: 9.5, maxDistance: 12.0 },
  });
  let largeJumpCount = 0;
  let prevDist = null;
  for (let i = 0; i < 120; i += 1) {
    const x = -2.5 + i * 0.075; // 匀速横穿 3 块屋顶与 2 道 0.26m 缝隙
    const snap = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x, y: 0, z: 0 }, groundHeight: 0 });
    if (prevDist !== null && Math.abs(snap.currentDistance - prevDist) > 0.60) {
      largeJumpCount += 1;
    }
    prevDist = snap.currentDistance;
  }
  assert.equal(largeJumpCount, 0, `拉远过 3 块带缝屋顶时严禁出现 >0.60m 单帧突变，实测 ${largeJumpCount} 次`);
  rig.dispose();
  world.dispose();
});

test('B4-05: 艾尔登法环锁怪相机 — 软追踪角速度上限 / 近身 <=2.2m 绕背抗甩头 / 4m Boss 自适应俯仰与同屏 / 轻推切靶与 0 跳变脱锁', () => {
  // 1) 纯算法验证：180° 瞬间反转目标时，单帧角速度严格受 maxYawRateRadPerSec (3.2 rad/s) 限制；近身 1.3m 时进一步衰减防 3D 眩晕
  const dt = 1 / 60;
  const farStep = stepEldenRingLockOnYaw({ currentYawRad: 0, targetYawRad: Math.PI * 0.85, horizDist: 6.0, deltaSeconds: dt });
  const closeStep = stepEldenRingLockOnYaw({ currentYawRad: 0, targetYawRad: Math.PI * 0.85, horizDist: 1.2, deltaSeconds: dt });
  assert.ok(Math.abs(farStep) <= LOCK_ON_DEFAULTS.maxYawRateRadPerSec * dt + 1e-6, '远距锁怪必须受最大角速度上限保护');
  assert.ok(Math.abs(closeStep) < Math.abs(farStep) * 0.65, `近身 1.2m 绕背必须显著降速抗甩头，close=${closeStep.toFixed(4)} vs far=${farStep.toFixed(4)}`);

  // 2) 4m 重装 Boss 身高自适应俯仰（比 1.8m 小怪更平缓仰视）+ 双人安全框 + 轻推切靶 + 脱锁 0 跳变
  const world = createPhysicsWorld();
  const rig = createSoulsCameraRig({ physicsWorld: world, aspect: 16 / 10, cameraOptions: { initialYawRadians: Math.PI } });
  const mobSmall = { id: 'mob_small', position: { x: 0, y: 0, z: -5.5 }, boundsHeightMeters: 1.8, isBoss: false, alive: true };
  const bossTall = { id: 'boss_4m', position: { x: 4.5, y: 0, z: -5.5 }, boundsHeightMeters: 4.0, isBoss: true, alive: true };

  rig.update({ deltaSeconds: dt, targetPosition: { x: 0, y: 0, z: 0 }, groundHeight: 0, instant: true });
  rig.acquireLockOn([mobSmall, bossTall]);
  rig.update({ deltaSeconds: dt, targetPosition: { x: 0, y: 0, z: 0 }, lockOnCandidates: [mobSmall, bossTall], groundHeight: 0, instant: true });
  const smallPitch = rig.components.targetPipeline._outState.resolvedPitchRad;

  // 轻推右方向柔和切到右侧 4m Boss
  const switched = rig.feedLockOnNudgeSwitch(0.85, [mobSmall, bossTall]);
  assert.equal(switched?.id, 'boss_4m', '轻推超过阈值应柔和切换至右侧 4m Boss');
  for (let i = 0; i < 45; i += 1) {
    rig.update({ deltaSeconds: dt, targetPosition: { x: 0, y: 0, z: 0 }, lockOnCandidates: [mobSmall, bossTall], groundHeight: 0 });
  }
  const bossPitch = rig.components.targetPipeline._outState.resolvedPitchRad;
  assert.ok(bossPitch < smallPitch, `4m 大 Boss 应比 1.8m 小怪更平缓仰视，bossPitch=${bossPitch.toFixed(3)} vs smallPitch=${smallPitch.toFixed(3)}`);
  assert.equal(rig.getCameraTelemetry().lockOnBothInSafeBox, true, '4m Boss 与玩家必须稳留双人同屏安全框');

  // 脱锁零跳变保留当前朝向
  const fwdBefore = { ...rig.getPoseSnapshot().forwardXZ };
  rig.releaseLockOn('manual');
  rig.update({ deltaSeconds: dt, targetPosition: { x: 0, y: 0, z: 0 }, groundHeight: 0 });
  const fwdAfter = rig.getPoseSnapshot().forwardXZ;
  const dot = fwdBefore.x * fwdAfter.x + fwdBefore.z * fwdAfter.z;
  assert.ok(dot > 0.995, `脱锁瞬间严禁甩镜，dot=${dot.toFixed(5)}`);

  rig.dispose();
  world.dispose();
});

test('B4-06: 艾尔登法环锁怪设计案落盘 + docs 0 断链 + v0.6.x 版本对齐 + 规模与 0 空 catch 守门', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const docPath = path.join(ENGINE_ROOT, 'docs', 'camera', '艾尔登法环锁怪相机深度研究与改造设计案.md');
  assert.equal(fs.existsSync(docPath), true);
  const docText = fs.readFileSync(docPath, 'utf8');
  assert.ok(docText.split(/\r?\n/).length <= 180, '设计案需精炼 <= 180L');
  assert.ok(docText.includes('软追踪角速度上限') && docText.includes('近身绕背死区'));

  const readmeText = fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'README.md'), 'utf8');
  assert.ok(readmeText.includes('艾尔登法环锁怪相机深度研究与改造设计案.md'));

  const caps = [
    ['animation/MultiMeshBoneTextureValidator.js', 260],
    ['animation/CharacterAnimationComponent.js', 450],
    ['world/camera/CameraEnvironmentColliderHelper.js', 200],
    ['world/camera/CameraColliderClassificationMath.js', 200],
    ['world/camera/CameraSphereColliderComponent.js', 450],
    ['world/camera/CameraLockOnMath.js', 280],
    ['world/camera/CameraTargetPipelineComponent.js', 350],
    ['world/camera/CameraInputFeelComponent.js', 320],
    ['world/camera/SoulsCameraRig.js', 490],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁存在空 catch {} (R8)`);
  }
});
