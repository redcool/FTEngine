// PhysicsKit.test.mjs — FTEngine/physics-kit（W4 轻量物理与 120km/h 高速 CCD）全量 Node 单元测试。
// 强断言覆盖：
//   1. 120 km/h（33.33 m/s）在 20fps 大步长（dt=0.05s，单帧 1.67m）撞击 0.25m 薄墙：胶囊体与战车 OBB 均严格零隧穿且贴墙滑行。
//   2. 旋转 OBB vs OBB（15 轴 SAT）与 Capsule vs 旋转 OBB 精确 MTV 分离（应用 MTV 后穿透严格归零）。
//   3. 200 m/s 高速穿甲弹连续射线扫掠命中 0.25m 薄墙零隧穿，且 75° 大倾角斜甲精确触发跳弹反射角与等效斜甲倍增。
//   4. PhysicsWorldAdapter + SpatialHashGrid 宽相查询 + applyOriginShift(-100, 0, 100) 100m 整格漂移不变性与 Rapier 插件契约校验。

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createAabbShape,
  createObbShape,
  createPhysicsWorldAdapter,
  createVerticalCapsule,
  dot3,
  moveAndSlideContinuous,
  sweepProjectileRayCcd,
  testCapsuleVsObbMtv,
  testObbOverlapMtv,
  translateShape,
} from '../physics/index.js';

test('120 km/h (33.33 m/s) 低帧大步长撞击 0.25m 薄墙：胶囊体与战车 OBB 均严格零隧穿且支持斜墙滑动', () => {
  // 0.25m 超薄混凝土防爆墙：位于 z ∈ [-0.125, +0.125]
  const thinWall = {
    id: 'thin_wall_025m',
    shape: createAabbShape({ x: -10, y: 0, z: -0.125 }, { x: 10, y: 3.5, z: 0.125 }),
  };

  // 1. 胶囊体（半径 0.42m）在 z = -1.2 处以 33.33 m/s 向 +Z 狂飙，单帧 dt = 0.05s（常规离散更新会瞬移至 z=+0.47 直接穿墙！）
  const fastCapsule = createVerticalCapsule({ x: 0, baseY: 0, z: -1.2, radius: 0.42, totalHeight: 1.75 });
  const capRes = moveAndSlideContinuous(
    fastCapsule,
    { x: 0, y: 0, z: 33.333 },
    0.05,
    [thinWall]
  );

  assert.equal(capRes.collided, true, '120km/h 高速胶囊体必须命中 0.25m 薄墙');
  assert.equal(capRes.contacts[0].obstacleId, 'thin_wall_025m');
  assert.ok(
    capRes.shape.start.z <= -0.125 - 0.42 + 0.01,
    `严禁隧穿 0.25m 薄墙！期望 z <= -0.535，实测 ${capRes.shape.start.z}`
  );
  assert.ok(
    capRes.totalSubsteps >= 4,
    `高速度大步长应自动启用子步细化并在撞墙子步提前精确截断，实测 ${capRes.totalSubsteps}`
  );

  // 2. 抹杀者越野战车 OBB（长 4.2m 宽 2.2m）以 120 km/h 斜撞薄墙：零隧穿且沿 X 切向流畅滑行
  const carObb = createObbShape({
    center: { x: 0, y: 0.9, z: -2.6 },
    halfExtents: { x: 1.1, y: 0.85, z: 2.1 },
    rotationY: 0,
  });
  const carRes = moveAndSlideContinuous(
    carObb,
    { x: 14.0, y: 0, z: 30.25 }, // 合速度 33.33 m/s (120 km/h)
    0.05,
    [thinWall]
  );
  assert.equal(carRes.collided, true);
  assert.ok(
    carRes.shape.center.z + carRes.shape.halfExtents.z <= -0.125 + 0.01,
    `120km/h 战车 OBB 车头严禁穿透薄墙，实测 frontZ=${carRes.shape.center.z + carRes.shape.halfExtents.z}`
  );
  assert.ok(carRes.shape.center.x > 0.2, `斜撞薄墙时应保留切向滑行位移，实测 x=${carRes.shape.center.x}`);
  assert.ok(Math.abs(carRes.velocity.z) < 1e-4, '法向速度分量在非弹性撞墙后应归零');
});

test('旋转 OBB 15 轴 SAT 与 Capsule vs 旋转 OBB 精确 MTV 分离：应用 MTV 后严格无穿透', () => {
  // 两个旋转 35° 与 -20° 的相交 OBB
  const obbA = createObbShape({
    center: { x: 0, y: 1, z: 0 },
    halfExtents: { x: 1.2, y: 1.0, z: 0.8 },
    rotationY: (35 * Math.PI) / 180,
  });
  const obbB = createObbShape({
    center: { x: 1.5, y: 1, z: 0.2 },
    halfExtents: { x: 1.0, y: 1.0, z: 1.0 },
    rotationY: (-20 * Math.PI) / 180,
  });

  const hit = testObbOverlapMtv(obbA, obbB);
  assert.equal(hit.collided, true);
  assert.ok(hit.penetration > 0.1 && hit.penetration < 1.5);

  // 按 MTV + 极小容差推离 obbA 后，必须严格分离
  const separatedA = translateShape(
    obbA,
    hit.mtv.x + hit.normal.x * 1e-3,
    hit.mtv.y + hit.normal.y * 1e-3,
    hit.mtv.z + hit.normal.z * 1e-3
  );
  assert.equal(testObbOverlapMtv(separatedA, obbB).collided, false, '应用 SAT MTV 后 OBB 必须彻底分离');

  // Capsule 撞击 45° 旋转斜墙 OBB
  const tiltedWall = createObbShape({
    center: { x: 0, y: 1.5, z: 0 },
    halfExtents: { x: 3.0, y: 1.5, z: 0.25 },
    rotationY: Math.PI / 4,
  });
  const cap = createVerticalCapsule({ x: 0.35, baseY: 0, z: 0.35, radius: 0.42, totalHeight: 1.75 });
  const capHit = testCapsuleVsObbMtv(cap, tiltedWall);
  assert.equal(capHit.collided, true);
  const pushedCap = translateShape(
    cap,
    capHit.mtv.x + capHit.normal.x * 1e-3,
    capHit.mtv.y + capHit.normal.y * 1e-3,
    capHit.mtv.z + capHit.normal.z * 1e-3
  );
  assert.equal(testCapsuleVsObbMtv(pushedCap, tiltedWall).collided, false, '应用胶囊 MTV 后必须彻底脱离旋转 OBB');
});

test('200 m/s 高速穿甲弹连续扫掠命中 0.25m 薄墙零隧穿，且 75° 大倾角斜甲精确触发跳弹与等效斜甲倍增', () => {
  // 1. 垂直正击 0.25m 薄装甲板（200 m/s * 0.05s = 单帧 10m 扫掠）
  const verticalArmor = {
    id: 'armor_vertical',
    shape: createAabbShape({ x: -5, y: 0, z: 4.0 }, { x: 5, y: 3, z: 4.25 }),
  };
  const directHit = sweepProjectileRayCcd(
    { x: 0, y: 1.5, z: 0 },
    { x: 0, y: 0, z: 200 },
    0.05,
    [verticalArmor],
    { ricochetThresholdDeg: 70 }
  );
  assert.equal(directHit.hit, true, '200m/s 穿甲弹绝不能穿透 0.25m 薄墙');
  assert.equal(directHit.targetId, 'armor_vertical');
  assert.ok(Math.abs(directHit.hitDistance - 4.0) < 1e-4);
  assert.equal(directHit.isRicochet, false, '垂直正击入射角 0° 不应跳弹');
  assert.ok(Math.abs(directHit.incidenceAngleDeg) < 0.1);
  assert.ok(Math.abs(directHit.effectiveArmorMultiplier - 1.0) < 0.01);

  // 2. 75° 大倾角斜向擦击装甲板 -> 触发军迷跳弹 + 等效装甲 ~3.86x + 正确镜面反射向量
  const rad75 = (75 * Math.PI) / 180;
  const speed = 220;
  const vel = { x: Math.sin(rad75) * speed, y: 0, z: Math.cos(rad75) * speed };
  const ricochetHit = sweepProjectileRayCcd(
    { x: -10, y: 1.5, z: 2.0 },
    vel,
    0.06,
    [verticalArmor],
    { ricochetThresholdDeg: 70 }
  );
  assert.equal(ricochetHit.hit, true);
  assert.equal(ricochetHit.isRicochet, true, '75° 入射角必须触发跳弹');
  assert.ok(Math.abs(ricochetHit.incidenceAngleDeg - 75) < 0.2);
  assert.ok(ricochetHit.effectiveArmorMultiplier > 3.5, `75° 斜甲等效厚度应 >3.5x，实测 ${ricochetHit.effectiveArmorMultiplier}`);
  // 反射方向应朝向 -Z（背离墙面法线 (0,0,-1) 反向弹回）
  assert.ok(dot3(ricochetHit.ricochetDirection, ricochetHit.hitNormal) > 0.2);
});

test('PhysicsWorldAdapter 宽相空间网格、applyOriginShift 100m 漂移不变性与可选 Rapier 插件挂接', () => {
  const world = createPhysicsWorldAdapter({ spatialCellSizeMeters: 8 });
  world.addStaticCollider({
    id: 'bunker_wall',
    shape: createObbShape({
      center: { x: 120, y: 1.5, z: -80 },
      halfExtents: { x: 4, y: 1.5, z: 0.15 },
      rotationY: 0,
    }),
  });
  world.addDynamicBody({
    id: 'marauder_buggy',
    shape: createObbShape({
      center: { x: 120, y: 0.9, z: -83.5 },
      halfExtents: { x: 1.1, y: 0.85, z: 1.8 },
    }),
    velocity: { x: 0, y: 0, z: 33.33 }, // 120 km/h
  });

  // 1. 漂移前射线精准命中
  const hitBefore = world.raycast({ x: 120, y: 1.5, z: -90 }, { x: 0, y: 0, z: 1 }, 30);
  assert.equal(hitBefore.hit, true);
  assert.equal(hitBefore.id, 'bunker_wall');
  assert.ok(Math.abs(hitBefore.distance - 9.85) < 1e-3);

  // 2. 执行 100m 整格原点漂移 (-100, 0, +100) 后，宽相与 CCD 物理结果严格 100% 不变！
  world.applyOriginShift(-100, 0, 100);
  const hitAfter = world.raycast({ x: 20, y: 1.5, z: 10 }, { x: 0, y: 0, z: 1 }, 30);
  assert.equal(hitAfter.hit, true, '100m 漂移后宽相网格必须同步重建不漏检');
  assert.equal(hitAfter.id, 'bunker_wall');
  assert.ok(Math.abs(hitAfter.distance - hitBefore.distance) < 1e-4, '100m 漂移前后命中距离必须严格不变');

  // 漂移后推进 120 km/h 抹杀者战车 CCD 碰撞 0.3m 薄墙仍零隧穿
  const stepRes = world.stepDynamicBodyCcd('marauder_buggy', 0.08);
  assert.equal(stepRes.collided, true);
  assert.ok(stepRes.shape.center.z + stepRes.shape.halfExtents.z <= 20 - 0.15 + 0.01);

  // 3. 预留 Rapier WASM 插件契约校验与委派
  let shiftedInPlugin = false;
  let disposedPlugin = false;
  world.attachRapierPlugin({
    name: 'mock-rapier-wasm',
    raycast: () => ({ hit: true, id: 'rapier_hit', distance: 5.5 }),
    applyOriginShift: () => { shiftedInPlugin = true; },
    dispose: () => { disposedPlugin = true; },
  });
  assert.equal(world.getStats().backend, 'rapier:mock-rapier-wasm');
  assert.equal(world.raycast({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 20).id, 'rapier_hit');
  world.applyOriginShift(100, 0, 0);
  assert.equal(shiftedInPlugin, true);

  world.dispose();
  assert.equal(disposedPlugin, true);
  assert.equal(world.getStats().disposed, true);
});
