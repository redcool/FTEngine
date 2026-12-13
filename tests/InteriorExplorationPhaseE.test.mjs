// InteriorExplorationPhaseE.test.mjs — 大世界架构 Phase E（决策 #42 老头环模式真室内/洞穴/多层废楼引擎底座）量化验收单测。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  INTERIOR_SCALE_METRICS,
  validateInteriorScaleMetrics,
  applyCharacterFadeOpacity,
  createThirdPersonFollowCamera,
  createExplorerLanternLightRig,
} from '../animation/character-camera-rig/index.js';
import {
  HFF_CELL_BLOCKED,
  HFF_CELL_WALKABLE_DEFAULT,
  createHierarchicalFlowField,
  deserializeHierarchicalFlowField,
} from '../ai/index.js';

test('Phase E-1: ThirdPersonFollowCamera 狭小空间三件套（<1.8m轻过肩 / <0.9m渐隐复原 / 门框瞬切+滞回零抽搐）与 INTERIOR_SCALE_METRICS', () => {
  // 1. 全工作室室内空间尺度硬标准校验
  assert.ok(INTERIOR_SCALE_METRICS.standardRoomClearHeightMin >= 3.6);
  assert.ok(INTERIOR_SCALE_METRICS.mechHallClearHeightMin >= 5.5);
  assert.ok(INTERIOR_SCALE_METRICS.corridorWidthMin >= 2.8);
  assert.ok(INTERIOR_SCALE_METRICS.doorWidthMin >= 1.8 && INTERIOR_SCALE_METRICS.doorHeightMin >= 2.6);
  assert.ok(INTERIOR_SCALE_METRICS.stairHeadroomMin >= 3.2);

  const okCheck = validateInteriorScaleMetrics(
    { clearHeight: 4.0, corridorWidth: 3.2, doorWidth: 2.0, doorHeight: 2.8, stairWidth: 3.0, stairHeadroom: 3.4 },
    'standard_room'
  );
  assert.equal(okCheck.valid, true, '符合 §2.7 标准的废楼室内必须校验通过');

  const badCheck = validateInteriorScaleMetrics(
    { clearHeight: 2.4, corridorWidth: 1.5, doorWidth: 1.1, doorHeight: 2.0, stairHeadroom: 2.2 },
    'standard_room'
  );
  assert.equal(badCheck.valid, false);
  assert.equal(badCheck.violations.length, 5, '5 项违规尺度应全部检出');

  const mechHallBad = validateInteriorScaleMetrics({ clearHeight: 4.2 }, 'mech_hall');
  assert.equal(mechHallBad.valid, false, '机甲库净高 < 5.5m 必须被拦截');

  // 2. 狭小走廊 < 1.8m 轻过肩偏置 + 离开后平滑归零
  let wallHitDist = null;
  const cam = createThirdPersonFollowCamera({
    mountPreset: 'on_foot',
    initialYawRadians: 0,
    pullOutDelaySec: 0.12,
    pullOutRecoverSpeed: 6.0,
    wallCollisionResolver: () => (wallHitDist === null ? null : { hit: true, hitDistance: wallHitDist }),
  });

  // 室外开阔态：无过肩偏置、不透明
  let snap = cam.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
  assert.equal(snap.indoorShoulderBias.active, false);
  assert.equal(snap.indoorShoulderBias.x, 0);
  assert.equal(snap.playerFadeOpacity, 1.0);

  // 钻入狭小走廊：墙体逼近至 1.45m（碰撞后约 1.20m < 1.8m）
  wallHitDist = 1.45;
  for (let i = 0; i < 30; i += 1) {
    snap = cam.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
  }
  assert.ok(snap.currentDistance < 1.8, `应被压入狭小空间 (<1.8m)，实测 ${snap.currentDistance}`);
  assert.equal(snap.indoorShoulderBias.active, true, '狭小空间必须激活轻过肩偏置');
  assert.ok(snap.indoorShoulderBias.x > 0.12 && snap.indoorShoulderBias.x <= 0.33);
  assert.ok(snap.indoorShoulderBias.y > 0.04 && snap.indoorShoulderBias.y <= 0.13);
  assert.equal(snap.playerFadeOpacity, 1.0, '距主角 ~1.2m (>0.9m) 时主角应保持完全不透明');

  // 3. 极近距 < 0.9m 主角渐变半透明单调衰减 + applyCharacterFadeOpacity 复原校验
  const opacitySamples = [];
  const closeHitDists = [1.05, 0.95, 0.85, 0.7, 0.55];
  for (const hd of closeHitDists) {
    wallHitDist = hd;
    snap = cam.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
    opacitySamples.push({ dist: snap.currentDistance, opacity: snap.playerFadeOpacity });
  }
  // 单调不增且到达下限区间 [0.08..1.0]
  for (let i = 1; i < opacitySamples.length; i += 1) {
    assert.ok(
      opacitySamples[i].opacity <= opacitySamples[i - 1].opacity + 1e-6,
      `距离拉近时 playerFadeOpacity 必须单调衰减：${JSON.stringify(opacitySamples)}`
    );
  }
  assert.ok(
    opacitySamples[opacitySamples.length - 1].opacity >= 0.08 &&
      opacitySamples[opacitySamples.length - 1].opacity < 0.2,
    `极近距 0.35m 附近透明度应贴近 0.08，实测 ${opacitySamples[opacitySamples.length - 1].opacity}`
  );

  // 验证 applyCharacterFadeOpacity 应用与完全复原
  const mockMatA = { transparent: false, opacity: 1.0, depthWrite: true, userData: {}, needsUpdate: false };
  const mockMatB = { transparent: true, opacity: 0.8, depthWrite: false, userData: {}, needsUpdate: false };
  const mockHero = {
    children: [{ material: mockMatA }, { material: [mockMatA, mockMatB] }],
  };
  const fadeRes = applyCharacterFadeOpacity(mockHero, 0.25);
  assert.equal(fadeRes.affectedMaterials, 2);
  assert.equal(mockMatA.transparent, true);
  assert.equal(mockMatA.opacity, 0.25);
  assert.equal(mockMatA.depthWrite, false);
  assert.equal(mockMatB.opacity, 0.2);

  const restoreRes = applyCharacterFadeOpacity(mockHero, 1.0);
  assert.equal(restoreRes.restoredOpaque, true);
  assert.equal(mockMatA.transparent, false, '离开极近距后必须恢复原始不透明状态');
  assert.equal(mockMatA.opacity, 1.0);
  assert.equal(mockMatA.depthWrite, true);
  assert.equal(mockMatB.transparent, true);
  assert.equal(mockMatB.opacity, 0.8);

  // 4. 门框边缘反复进出：1 帧瞬切防穿墙 + 0.12s 滞回防抽搐 + 离开后平滑回弹归零偏置
  wallHitDist = null;
  for (let i = 0; i < 120; i += 1) {
    snap = cam.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
  }
  assert.ok(snap.currentDistance > 5.0);
  assert.equal(snap.indoorShoulderBias.active, false, '回到开阔空间后轻过肩偏置必须平滑归零');
  assert.equal(snap.indoorShoulderBias.x, 0);

  // 模拟擦过门框：1 帧遇阻（hit=1.6m -> allowed=1.35m），随后 4 帧（0.067s < 0.12s 滞回）放开，再遇阻
  wallHitDist = 1.6;
  snap = cam.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
  const snappedDist = snap.currentDistance;
  assert.ok(snappedDist <= 1.36, `遇阻必须 1 帧瞬切至墙内碰撞点，实测 ${snappedDist}`);

  wallHitDist = null;
  const distHistoryDuringHysteresis = [];
  for (let i = 0; i < 5; i += 1) {
    snap = cam.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
    distHistoryDuringHysteresis.push(snap.currentDistance);
  }
  assert.ok(
    Math.abs(distHistoryDuringHysteresis[distHistoryDuringHysteresis.length - 1] - snappedDist) < 1e-4,
    `在 0.12s 滞回窗口内镜头应稳定锁定不抽搐弹飞：${JSON.stringify(distHistoryDuringHysteresis)}`
  );

  // 彻底离开门框 1.2s 后，校验平滑单调回弹且无超调
  let prevD = snappedDist;
  let maxFrameJump = 0;
  for (let i = 0; i < 80; i += 1) {
    snap = cam.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
    const jump = snap.currentDistance - prevD;
    assert.ok(jump >= -1e-6, '回弹过程必须单调不抖动');
    if (jump > maxFrameJump) maxFrameJump = jump;
    prevD = snap.currentDistance;
  }
  assert.ok(maxFrameJump <= 6.0 / 60 + 1e-4, `回弹帧步长应严格受 pullOutRecoverSpeed 限速，实测 ${maxFrameJump}`);
  assert.ok(snap.currentDistance > 5.0, `完全离开门框后应平稳恢复默认臂长，实测 ${snap.currentDistance}`);
});

test('Phase E-2: HierarchicalFlowField 2.5D 多层 (sx, floorId, sz) 3 层废楼跨楼梯寻路 + 隔楼板 LOS + 100m 原点漂移 0 误差', () => {
  // 搭建 3 层废楼（4×4 扇区 × 8×8 格 × 2m = 64m×64m，3 层标高 0m / 4m / 8m）
  const hff = createHierarchicalFlowField({
    sectorCols: 4,
    sectorRows: 4,
    sectorCells: 8,
    cellSizeMeters: 2.0,
    floorCount: 3,
    floorHeightMeters: 4.0,
    maxCachedSectors: 32,
  });

  // 2F 与 3F 室外悬空区默认不可走，仅废楼占地 [10..42] × [10..42] 存在楼板
  hff.fillFloorCost(1, HFF_CELL_BLOCKED);
  hff.fillFloorCost(2, HFF_CELL_BLOCKED);
  hff.setFloorWalkableRectWorld(1, 10, 42, 10, 42, HFF_CELL_WALKABLE_DEFAULT);
  hff.setFloorWalkableRectWorld(2, 10, 42, 10, 42, HFF_CELL_WALKABLE_DEFAULT);

  // 1F 东侧修一堵内隔墙留门洞，增加绕障复杂度
  hff.setRectCostWorld(24, 26, 10, 32, HFF_CELL_BLOCKED, 0);

  // 注册 1F ↔ 2F 东楼梯（双向），2F ↔ 3F 西楼梯（双向），3F → 1F 中央塌陷口（单向跃落 + 开放天井）
  hff.registerVerticalPortal({
    id: 'stairs_1_2',
    type: 'stairs',
    from: { x: 37, z: 25, floorId: 0 },
    to: { x: 37, z: 29, floorId: 1 },
    bidirectional: true,
    traversalCost: 6.0,
  });
  hff.registerVerticalPortal({
    id: 'stairs_2_3',
    type: 'stairs',
    from: { x: 15, z: 25, floorId: 1 },
    to: { x: 15, z: 29, floorId: 2 },
    bidirectional: true,
    traversalCost: 6.0,
  });
  hff.registerVerticalPortal({
    id: 'collapse_drop_3_1',
    type: 'drop',
    from: { x: 29, z: 15, floorId: 2 },
    to: { x: 29, z: 15, floorId: 0 },
    bidirectional: false,
    traversalCost: 5.0,
    openShaft: true,
  });
  hff.buildPortalGraph();

  // 1. 宏观跨 3 层 A* 路径校验（从 1F (15, 15) 寻路至正上方 3F (15, 15)）
  const startPos1F = { x: 15, y: 0, z: 15, floorId: 0 };
  const goalPos3F = { x: 15, y: 8, z: 15, floorId: 2 };
  const macro = hff.findMacroPortalPath(startPos1F, goalPos3F);
  assert.equal(macro.found, true, '1F 到同 (x,z) 3F 必须通过双楼梯 Portal 连通');
  assert.deepEqual(
    macro.usedVerticalPortals.map((v) => v.specId),
    ['stairs_1_2', 'stairs_2_3'],
    '1F 上 3F 必须严格依次经过东楼梯与西楼梯，不得逆走单向塌陷口'
  );

  // 验证单向塌陷口支持 3F → 1F 快速跳落
  const dropMacro = hff.findMacroPortalPath({ x: 29, z: 15, floorId: 2 }, { x: 29, z: 15, floorId: 0 });
  assert.equal(dropMacro.found, true);
  assert.equal(dropMacro.usedVerticalPortals[0].specId, 'collapse_drop_3_1');

  // 2. 群怪从 1F 实际沿楼梯爬到 3F 追踪站在正上方的玩家
  const monsters = Array.from({ length: 12 }, (_, idx) => ({
    id: idx,
    x: 13 + (idx % 4) * 1.8,
    y: 0,
    z: 13 + Math.floor(idx / 4) * 1.8,
    floorId: 0,
    vx: 0,
    vz: 0,
    speed: 6.0,
  }));

  let totalVerticalTransitions = 0;
  for (let step = 0; step < 360; step += 1) {
    const res = hff.stepCrowd(monsters, goalPos3F, 0.08, { stopRadiusMeters: 1.5 });
    totalVerticalTransitions += res.verticalTransitions;
  }

  const reachedFloor3 = monsters.filter((m) => m.floorId === 2 && Math.abs(m.y - 8.0) < 1e-4).length;
  assert.equal(
    reachedFloor3,
    monsters.length,
    `全部 12 只 1F 群怪必须沿楼梯成功爬上 3F 标高 8m，实到 ${reachedFloor3}/${monsters.length}`
  );
  assert.ok(totalVerticalTransitions >= monsters.length * 2, '每只怪至少完成 1F->2F 与 2F->3F 两次跃层');

  // 3. 隔楼板 LOS 视线隔离校验
  assert.equal(
    hff.hasMultiFloorLineOfSight({ x: 18, z: 18, floorId: 0 }, { x: 18, z: 18, floorId: 1 }),
    false,
    '1F 怪与正上方 2F 玩家被实体楼板阻隔，LOS 必须返回 false（绝不穿板打人）'
  );
  assert.equal(
    hff.hasMultiFloorLineOfSight({ x: 18, z: 18, floorId: 0 }, { x: 18, z: 18, floorId: 2 }),
    false,
    '1F 与 3F 隔双层楼板，LOS 必须返回 false'
  );
  assert.equal(
    hff.hasMultiFloorLineOfSight({ x: 14, z: 14, floorId: 2 }, { x: 34, z: 14, floorId: 2 }),
    true,
    '3F 同层开阔大厅无墙阻挡，LOS 必须返回 true'
  );
  assert.equal(
    hff.hasMultiFloorLineOfSight({ x: 29, z: 15, floorId: 2 }, { x: 29, z: 15, floorId: 0 }),
    true,
    '透过标记 openShaft=true 的塌陷天井上下对望，LOS 应返回 true'
  );

  // 4. 100m 整格大世界原点漂移误差严格 0.000000m + 零拷贝序列化往返
  const beforeSample = hff.sampleDirection({ x: 15, z: 15, floorId: 0 }, goalPos3F);
  hff.applyOriginShift(-100, 0, 100);
  const afterSample = hff.sampleDirection(
    { x: 15 - 100, z: 15 + 100, floorId: 0 },
    { x: goalPos3F.x - 100, z: goalPos3F.z + 100, floorId: 2 }
  );
  const driftErr = Math.hypot(beforeSample.x - afterSample.x, beforeSample.z - afterSample.z);
  assert.equal(driftErr, 0, `100m 原点漂移后 2.5D 流向向量误差必须严格为 0，实测 ${driftErr}`);
  assert.equal(afterSample.reachable, true);
  assert.equal(
    hff.hasMultiFloorLineOfSight({ x: 18 - 100, z: 18 + 100, floorId: 0 }, { x: 18 - 100, z: 18 + 100, floorId: 1 }),
    false,
    '原点漂移后隔板 LOS 必须依然准确阻隔'
  );

  // 序列化往返保留 3 层与 VerticalPortal
  const serialized = hff.serialize({ cloneBuffers: true });
  const restored = deserializeHierarchicalFlowField(serialized);
  const restoredMacro = restored.findMacroPortalPath(
    { x: 15 - 100, z: 15 + 100, floorId: 0 },
    { x: goalPos3F.x - 100, z: goalPos3F.z + 100, floorId: 2 }
  );
  assert.equal(restoredMacro.found, true);
  assert.equal(restoredMacro.usedVerticalPortals.length, 2);
});

test('Phase E-3: ExplorerLanternLightRig 室内外平滑明暗过渡、呼吸微动、Three PointLight 绑定与 dispose 零泄漏', () => {
  const lantern = createExplorerLanternLightRig({
    initialZone: 'outdoor',
    outdoorIntensity: 0.0,
    indoorIntensity: 1.4,
    caveIntensity: 1.9,
    fadeInSpeed: 5.0,
    fadeOutSpeed: 6.0,
    breathAmplitude: 0.06,
  });

  const mockPointLight = {
    visible: true,
    intensity: 99,
    distance: 0,
    decay: 0,
    color: { r: 0, g: 0, b: 0, setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; } },
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
  };
  lantern.applyToThreePointLight(mockPointLight);

  // 1. 室外强光下自动休眠（0 开销）
  let st = lantern.update(1 / 60, { x: 10, y: 0, z: 20 }, 0);
  assert.equal(st.isActive, false);
  assert.equal(st.intensity, 0);
  assert.equal(mockPointLight.visible, false);

  // 2. 步入室内 Zone：平滑亮起，永不死黑
  lantern.setZoneContext({ isIndoor: true, ambientLuminance: 0.2 });
  const samples = [];
  for (let i = 0; i < 60; i += 1) {
    st = lantern.update(1 / 60, { x: 12, y: 4, z: 22 }, Math.PI * 0.25);
    samples.push(st.baseIntensity);
  }
  assert.equal(st.isActive, true);
  assert.equal(mockPointLight.visible, true);
  assert.ok(samples[samples.length - 1] > samples[0] && samples[samples.length - 1] > 1.3);
  assert.ok(Math.abs(mockPointLight.position.y - 5.45) < 1e-4, '补光点应跟随角色高度 4 + 1.45m');

  // 3. 切入洞穴并测试呼吸微动与 100m 原点漂移
  lantern.setZoneContext({ isCave: true, ambientLuminance: 0.05 });
  const breathReadings = [];
  for (let i = 0; i < 45; i += 1) {
    st = lantern.update(1 / 30, { x: 12, y: 0, z: 22 }, 0);
    breathReadings.push(st.intensity);
  }
  const minB = Math.min(...breathReadings.slice(20));
  const maxB = Math.max(...breathReadings.slice(20));
  assert.ok(maxB > minB, '洞穴模式应具备柔和呼吸微动');

  const beforeX = mockPointLight.position.x;
  lantern.applyOriginShift(-100, 0, 100);
  assert.ok(Math.abs(mockPointLight.position.x - (beforeX - 100)) < 1e-6);

  // 4. 回到室外自动熄灭 + dispose 零泄漏回收
  lantern.setZoneContext({ isIndoor: false, isCave: false });
  for (let i = 0; i < 90; i += 1) {
    st = lantern.update(1 / 30, { x: -88, y: 0, z: 122 }, 0);
  }
  assert.equal(st.isActive, false);
  assert.equal(mockPointLight.visible, false);

  lantern.dispose();
  assert.equal(lantern.getState().disposed, true);
  assert.equal(mockPointLight.intensity, 0);
});
