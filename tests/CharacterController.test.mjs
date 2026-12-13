// CharacterController.test.mjs — FTEngine/character-controller & v0.0.1.7 魂系摄影机/控制器全量 Node 单元测试。
// 覆盖定量验收项：
//   1. RollVelocityCurve 分段速度曲线（t>=0.75 速度 < 15%，t>=0.86 归零无滑步）与负重档位位移积分。
//   2. SoulsCharacterController 10 态切换、0.18s 输入缓冲取消窗无缝衔接、翻滚无敌帧/精准闪避。
//   3. 梯子攀爬动作同步（上爬 playbackRate > 0、下爬 playbackRate < 0、停梯 playbackRate === 0 精准冻结、顶/底脱离与空中取消切 FALL）。
//   4. 联立 WalkableSurfaceResolver：平缓走坡不误切 FALL、走下高台离地 >0.35m 自动切 FALL、触地切 LAND 并触发分级跌落伤害回调。
//   5. groundObjectToFloorY 幂等贴地 + HandSocket 手心挂点校准 + 100m 原点漂移。
//   6. ThirdPersonFollowCamera 5 射线球体近似防穿墙（1 帧即时切入碰撞点角色侧 + 平滑恢复 + 近距隐身提示）+ attachThirdPersonCameraInput 滚轮缩放与右键零弹窗 + HumanoidAnimationClipPlayer 消费 animationIntent。

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attachThirdPersonCameraInput,
  createHumanoidAnimationClipPlayer,
  createThirdPersonFollowCamera,
  createWalkableSurfaceResolver,
} from '../animation/character-camera-rig/index.js';
import {
  DEFAULT_ROLL_VELOCITY_CURVE,
  FALL_SEVERITY_LEVELS,
  SOULS_CHARACTER_STATES,
  attachWeaponToHandSocket,
  createRollVelocityCurve,
  createSoulsCharacterController,
  evaluateRollSpeedMultiplier,
  evaluateRollVelocityMetersPerSec,
  groundObjectToFloorY,
  integrateRollDisplacementMeters,
  resolveHandSocketCalibration,
} from '../animation/character-controller/index.js';

test('RollVelocityCurve 前段满速爆发、后段 t>=0.75 衰减至 <15% 且 t>=0.86 完全归零根治起身滑步', () => {
  const startMult = evaluateRollSpeedMultiplier(0, DEFAULT_ROLL_VELOCITY_CURVE);
  const burstMult = evaluateRollSpeedMultiplier(0.3, DEFAULT_ROLL_VELOCITY_CURVE);
  const lateMult75 = evaluateRollSpeedMultiplier(0.75, DEFAULT_ROLL_VELOCITY_CURVE);
  const stopMult86 = evaluateRollSpeedMultiplier(0.86, DEFAULT_ROLL_VELOCITY_CURVE);
  const endMult = evaluateRollSpeedMultiplier(1.0, DEFAULT_ROLL_VELOCITY_CURVE);

  assert.ok(startMult >= 0.5 && startMult < 1.0, `起步倍率应具爆发力，实测 ${startMult}`);
  assert.equal(burstMult, 1.0, '翻滚核心滚动段必须满速 1.0 覆盖无敌帧');
  assert.ok(lateMult75 < 0.15, `t=0.75 时翻滚速度必须衰减至 <15%，实测 ${(lateMult75 * 100).toFixed(2)}%`);
  assert.equal(stopMult86, 0, 't=0.86 起身收脚段速度必须彻底归零');
  assert.equal(endMult, 0, '翻滚结束帧速度必须为 0');

  const peakSpeed = 8.2;
  const speedAt75 = evaluateRollVelocityMetersPerSec(0.75, peakSpeed, DEFAULT_ROLL_VELOCITY_CURVE);
  assert.ok(speedAt75 < peakSpeed * 0.15, `瞬时速度应 <15% 峰值，实测 ${speedAt75}`);

  const displacement = integrateRollDisplacementMeters(0.6, peakSpeed, DEFAULT_ROLL_VELOCITY_CURVE);
  assert.ok(
    displacement > 2.4 && displacement < 3.6,
    `中翻滚完整总位移应在魂系合理范围 [2.4m, 3.6m]，实测 ${displacement.toFixed(3)}m`
  );

  // 非法参数容错
  const safeCustom = createRollVelocityCurve({ burstEnd: 99, stopAt: -5, decayExponent: NaN });
  assert.ok(safeCustom.stopAt > safeCustom.burstEnd);
});

test('SoulsCharacterController 翻滚末尾无滑步、无敌帧精准闪避与 0.18s 输入缓冲取消窗消费', () => {
  const perfectDodges = [];
  const ctrl = createSoulsCharacterController({
    rollWeightClass: 'medium',
    inputBufferSeconds: 0.18,
    onPerfectDodge: (evt) => perfectDodges.push(evt),
  });

  // 1. 触发翻滚，核验前半段高速 + 无敌帧精准闪避
  let snap = ctrl.update(1 / 60, { moveZ: 1, rollPressed: true, staminaBalance: 100 });
  assert.equal(snap.state, SOULS_CHARACTER_STATES.ROLL);
  assert.equal(snap.animationIntent.state, 'roll');
  assert.equal(snap.staminaConsumed, ctrl.config.rollStaminaCost);

  let earlyPeakSpeed = 0;
  let speedAtOrAfter75 = null;
  let checkedInvulnerable = false;

  for (let i = 0; i < 42; i += 1) {
    snap = ctrl.update(1 / 60, { staminaBalance: 100 });
    if (snap.state === SOULS_CHARACTER_STATES.ROLL) {
      if (snap.stateNormalizedTime >= 0.12 && snap.stateNormalizedTime <= 0.45) {
        earlyPeakSpeed = Math.max(earlyPeakSpeed, snap.horizontalSpeedMetersPerSec);
        if (!checkedInvulnerable && snap.isInvulnerable) {
          const dodge = ctrl.evaluateIncomingAttack({ attackId: 'boss_sweep_1', damage: 45 });
          assert.equal(dodge.evaded, true);
          assert.equal(dodge.isPerfectDodge, true);
          assert.equal(dodge.damageTaken, 0);
          checkedInvulnerable = true;
        }
      }
      if (snap.stateNormalizedTime >= 0.75 && speedAtOrAfter75 === null) {
        speedAtOrAfter75 = snap.horizontalSpeedMetersPerSec;
      }
    }
  }

  assert.equal(checkedInvulnerable, true, '翻滚核心段必须激活无敌帧并触发精准闪避');
  assert.equal(perfectDodges.length, 1);
  assert.ok(earlyPeakSpeed > 7.5, `前段爆发速度应接近峰值，实测 ${earlyPeakSpeed}`);
  assert.ok(
    speedAtOrAfter75 !== null && speedAtOrAfter75 < ctrl.config.rollPeakSpeedMetersPerSec * 0.15,
    `翻滚 t>=0.75 时水平速度必须 <15% 峰值杜绝滑步，实测 ${speedAtOrAfter75}`
  );
  assert.equal(snap.state, SOULS_CHARACTER_STATES.IDLE, '翻滚结束后应平滑回到 IDLE');

  // 2. 魂系输入缓冲验证：进入攻击后在取消窗之前按下翻滚键，应缓冲并在 t>=0.72 取消窗第 0 帧立即无缝切 ROLL
  snap = ctrl.update(1 / 60, { attackPressed: true, staminaBalance: 100 });
  assert.equal(snap.state, SOULS_CHARACTER_STATES.ATTACK);

  // 推进至攻击进度 ~65%（未到 0.72 取消窗），提前按下翻滚键写入 0.18s 输入缓冲
  for (let i = 0; i < 21; i += 1) {
    snap = ctrl.update(1 / 60, { staminaBalance: 100 });
  }
  assert.equal(snap.state, SOULS_CHARACTER_STATES.ATTACK);
  snap = ctrl.update(1 / 60, { rollPressed: true, moveX: 1, staminaBalance: 100 });
  assert.equal(snap.state, SOULS_CHARACTER_STATES.ATTACK, '未到取消窗时保持攻击态');
  assert.equal(snap.bufferedAction?.type, 'roll', '翻滚指令必须被 0.18s 输入缓冲捕获');

  // 不再按任何键，继续推进几帧进入取消窗 -> 自动消费缓冲切入 ROLL
  let transitionedToRoll = false;
  for (let i = 0; i < 8; i += 1) {
    snap = ctrl.update(1 / 60, { staminaBalance: 100 });
    if (snap.state === SOULS_CHARACTER_STATES.ROLL) {
      transitionedToRoll = true;
      break;
    }
  }
  assert.equal(transitionedToRoll, true, '进入取消窗后必须自动消费输入缓冲立刻触发翻滚');
});

test('SoulsCharacterController 梯子攀爬动画同步：上爬正播、下爬倒播、停梯冻结 playbackRate=0 与空中松手切 FALL', () => {
  const ctrl = createSoulsCharacterController({
    initialPosition: { x: 0, y: 0, z: 0 },
  });
  ctrl.registerLadder({
    id: 'watchtower_ladder',
    basePos: { x: 0, y: 0, z: 0 },
    topPos: { x: 0, y: 4.0, z: 0 },
    facingYawRadians: 0,
  });

  // 1. 按交互键上梯
  let snap = ctrl.update(1 / 60, { interactPressed: true });
  assert.equal(snap.state, SOULS_CHARACTER_STATES.LADDER_CLIMB);
  assert.equal(snap.activeLadderId, 'watchtower_ladder');

  // 2. 向上攀爬 -> playbackRate > 0 且位置升高
  const yStart = snap.position.y;
  for (let i = 0; i < 25; i += 1) {
    snap = ctrl.update(1 / 60, { climbAxis: 1 });
  }
  assert.equal(snap.state, SOULS_CHARACTER_STATES.LADDER_CLIMB);
  assert.ok(snap.position.y > yStart + 0.5, '向上攀爬高度应明显上升');
  assert.ok(
    snap.animationIntent.playbackRate > 0.8,
    `向上攀爬应正播，实测 playbackRate=${snap.animationIntent.playbackRate}`
  );
  const phaseAfterClimbUp = snap.animationIntent.normalizedTime;

  // 3. 停在梯子上（无输入）-> playbackRate 必须严格为 0 且动画相位冻结不动
  snap = ctrl.update(1 / 60, { climbAxis: 0 });
  assert.equal(snap.state, SOULS_CHARACTER_STATES.LADDER_CLIMB);
  assert.equal(snap.animationIntent.playbackRate, 0, '停在梯子上必须冻结当前帧（playbackRate=0）');
  assert.equal(
    snap.animationIntent.normalizedTime,
    phaseAfterClimbUp,
    '停梯时动画归一化相位必须严格停留在当前横档帧'
  );

  // 4. 向下攀爬 -> playbackRate < 0（倒播）
  const yBeforeDown = snap.position.y;
  for (let i = 0; i < 12; i += 1) {
    snap = ctrl.update(1 / 60, { climbAxis: -1 });
  }
  assert.ok(snap.position.y < yBeforeDown - 0.2, '向下攀爬高度应降低');
  assert.ok(
    snap.animationIntent.playbackRate < -0.8,
    `向下攀爬应倒播，实测 playbackRate=${snap.animationIntent.playbackRate}`
  );

  // 5. 再爬高到离地 > 1.5m 后按取消/翻滚键松手 -> 自动切 FALL 进入真实下落
  for (let i = 0; i < 45; i += 1) {
    snap = ctrl.update(1 / 60, { climbAxis: 1 });
  }
  assert.ok(snap.position.y > 1.5);
  snap = ctrl.update(1 / 60, { rollPressed: true });
  assert.equal(snap.state, SOULS_CHARACTER_STATES.FALL, '半空松开梯子离地 >0.35m 必须切 FALL');
});

test('SoulsCharacterController 联立 WalkableSurfaceResolver：下坡贴地不闪烁、离台 >0.35m 自动切 FALL、触地切 LAND 与跌落伤害', () => {
  const resolver = createWalkableSurfaceResolver({ baseGroundY: 0 });
  // 注册 3.2m 高平台 + 衔接坡道
  resolver.registerPlatform({
    id: 'roof_deck',
    minX: -3,
    maxX: 3,
    minZ: -3,
    maxZ: 3,
    bottomY: 2.9,
    topY: 3.2,
  });
  resolver.registerRamp({
    id: 'roof_ramp',
    start: { x: 0, y: 0, z: 9.0 },
    end: { x: 0, y: 3.2, z: 3.0 },
    widthMeters: 2.4,
  });

  const fallImpacts = [];
  const ctrl = createSoulsCharacterController({
    surfaceResolver: resolver,
    initialPosition: { x: 0, y: 3.2, z: 3.0 },
    onFallImpact: (evt) => fallImpacts.push(evt),
  });

  // 1. 沿坡道向下走（向 +Z）-> 始终贴地行走，绝不误触发 FALL
  let snap;
  for (let i = 0; i < 20; i += 1) {
    snap = ctrl.update(1 / 60, { moveZ: 1 });
    assert.notEqual(snap.state, SOULS_CHARACTER_STATES.FALL, '沿正常坡道下走绝不能误触发 FALL');
  }
  assert.ok(snap.position.y < 3.0 && snap.position.y > 1.5, `坡道行走高度应连续下降，实测 y=${snap.position.y}`);

  // 2. 传送回楼顶边缘 (x=2.7, y=3.2, z=0) 向 +X 走出平台 -> 离地高度 3.2m > 0.35m 自动切 FALL
  ctrl.setPosition({ x: 2.7, y: 3.2, z: 0 });
  let enteredFall = false;
  let enteredLand = false;

  for (let i = 0; i < 120; i += 1) {
    snap = ctrl.update(1 / 60, { worldMoveDirXZ: { x: 1, z: 0 }, sprintHeld: true });
    if (snap.state === SOULS_CHARACTER_STATES.FALL) enteredFall = true;
    if (snap.state === SOULS_CHARACTER_STATES.LAND) {
      enteredLand = true;
      break;
    }
  }

  assert.equal(enteredFall, true, '走下 3.2m 楼顶离地 >0.35m 后必须自动切入 FALL 态');
  assert.equal(enteredLand, true, '触地后必须切入 LAND 缓冲态');
  assert.equal(fallImpacts.length, 1, '触地必须触发 onFallImpact 回调');
  assert.equal(fallImpacts[0].severity, FALL_SEVERITY_LEVELS.MEDIUM, '3.2m 跌落应判定为 medium 等级');
  assert.ok(fallImpacts[0].damageRatio > 0 && fallImpacts[0].damageRatio <= 0.25);
  assert.equal(snap.position.y, 0);

  // 3. 10m 致命高空跌落 -> 触地直接切 DEAD 且 damageRatio = 1.0
  ctrl.revive({ x: 8, y: 10.0, z: 0 });
  for (let i = 0; i < 140; i += 1) {
    snap = ctrl.update(1 / 60, {});
    if (snap.state === SOULS_CHARACTER_STATES.DEAD) break;
  }
  assert.equal(snap.state, SOULS_CHARACTER_STATES.DEAD, '超过 fatalFallHeightMeters 触地必须直接切 DEAD');
  assert.equal(fallImpacts[fallImpacts.length - 1].severity, FALL_SEVERITY_LEVELS.FATAL);
  assert.equal(fallImpacts[fallImpacts.length - 1].damageRatio, 1.0);
});

test('groundObjectToFloorY 幂等贴地杜绝 NPC 漂浮 + HandSocket 武器手心挂点校准 + 100m 原点漂移', () => {
  // 1. 模拟脚底原点偏移 +0.18m（悬空 NPC）
  const npcMesh = {
    name: 'NPC_Villager',
    position: { x: 4, y: 1.5, z: -2 },
    scale: { x: 1, y: 1, z: 1 },
    children: [
      {
        name: 'BodyMesh',
        position: { x: 0, y: 0.18, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        geometry: { boundingBox: { min: { y: 0 }, max: { y: 1.72 } } },
        children: [],
      },
    ],
  };

  const firstGround = groundObjectToFloorY(npcMesh, 0.5);
  assert.ok(Math.abs(firstGround.groundedMinY - 0.5) < 1e-5);
  assert.ok(Math.abs(npcMesh.position.y - 0.32) < 1e-5, '须精确补偿局部 +0.18m 悬空偏移');

  // 幂等性校验：重复调用 appliedDeltaY 必须为 0
  const secondGround = groundObjectToFloorY(npcMesh, 0.5);
  assert.equal(secondGround.appliedDeltaY, 0, '重复调用 groundObjectToFloorY 必须 100% 幂等');

  // 2. 武器手心挂点查找与局部校准
  const handRight = {
    name: 'Hand_R',
    children: [],
    add(child) {
      this.children.push(child);
    },
  };
  const characterRoot = { name: 'HeroRoot', children: [{ name: 'Arm_R', children: [handRight] }] };
  const sword = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } };
  const attached = attachWeaponToHandSocket(characterRoot, sword, {
    handSide: 'right',
    weaponCategory: 'melee_one_hand',
  });
  const preset = resolveHandSocketCalibration('right', 'melee_one_hand');
  assert.equal(attached.attached, true);
  assert.equal(attached.boneName, 'Hand_R');
  assert.equal(handRight.children[0], sword);
  assert.equal(sword.position.y, preset.position.y);

  // 3. 100m 原点漂移同步
  const ctrl = createSoulsCharacterController({ initialPosition: { x: 120, y: 0, z: -80 } });
  ctrl.registerLadder({
    id: 'shift_ladder',
    basePos: { x: 120, y: 0, z: -80 },
    topPos: { x: 120, y: 4, z: -80 },
  });
  ctrl.applyOriginShift(-100, 100);
  const shifted = ctrl.getSnapshot();
  assert.equal(shifted.position.x, 20);
  assert.equal(shifted.position.z, 20);
  const ladders = ctrl.ladderController.getLadders();
  assert.equal(ladders[0].basePos.x, 20);
  assert.equal(ladders[0].basePos.z, 20);
});

test('ThirdPersonFollowCamera v0.0.1.7 5射线球体近似防穿墙1帧切入 + 滚轮缩放记忆与右键零弹窗 + HumanoidAnimationClipPlayer 消费 animationIntent', () => {
  // 1. 构造一面贴近相机右侧擦边的窄柱障碍：仅当 5 射线球体近似开启时才会被右偏移探针命中！
  const resolver = createWalkableSurfaceResolver({ baseGroundY: 0 });
  resolver.registerWallSegment({
    id: 'edge_pillar',
    minX: -0.35,
    maxX: -0.05, // 中心射线在 x=0 不会撞到，但 +right 偏移 (-0.22) 会精准撞到！
    minY: 0,
    maxY: 4,
    minZ: -2.4,
    maxZ: -2.0,
  });

  const cam = createThirdPersonFollowCamera({
    mountPreset: 'on_foot',
    initialYawRadians: 0,
    initialPitchRadians: 0.1,
    wallCollisionResolver: (origin, target) => resolver.raycastCameraObstacle(origin, target),
  });

  // 单帧即必须切入碰撞点角色侧（pullInDamping = 0 零穿墙帧）
  let snap = cam.update(1 / 60, { position: { x: 0, y: 0, z: 0 } });
  assert.equal(snap.isWallPullbackActive, true, '5 射线球体近似必须命中擦边墙角');
  assert.ok(
    snap.currentDistance <= 1.9,
    `单帧必须立即切入阻挡物靠近主角一侧（2.0 - 0.25 ≈ 1.75m），实测 ${snap.currentDistance}`
  );

  // 角色移开障碍后平滑恢复到 desiredDistance
  for (let i = 0; i < 45; i += 1) {
    snap = cam.update(1 / 60, { position: { x: 5, y: 0, z: 0 } });
  }
  assert.equal(snap.isWallPullbackActive, false);
  assert.ok(snap.currentDistance > 4.6, `离开遮挡后应平滑恢复至期望视距，实测 ${snap.currentDistance}`);

  // 2. attachThirdPersonCameraInput 滚轮缩放记忆 desiredDistance + 限幅 [2.2, 12.0] + 右键零弹窗
  const listeners = new Map();
  const mockDom = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const inputHandle = attachThirdPersonCameraInput(mockDom, cam, { zoomSensitivity: 0.01 });

  let wheelPrevented = false;
  listeners.get('wheel')({ deltaY: 300, preventDefault() { wheelPrevented = true; } });
  assert.equal(wheelPrevented, true);
  assert.ok(Math.abs(cam.getDesiredDistance() - 8.2) < 1e-4, '滚轮外滚应将 desiredDistance 拉远至 8.2m');

  // 极限拉近与拉远限幅
  listeners.get('wheel')({ deltaY: -5000, preventDefault() {} });
  assert.equal(cam.getDesiredDistance(), 2.2, '滚轮拉近下限应为 2.2m');
  listeners.get('wheel')({ deltaY: 5000, preventDefault() {} });
  assert.equal(cam.getDesiredDistance(), 12.0, '滚轮拉远上限应为 12.0m');

  let ctxPrevented = false;
  listeners.get('contextmenu')({ preventDefault() { ctxPrevented = true; } });
  assert.equal(ctxPrevented, true, '默认必须拦截右键菜单弹窗');
  inputHandle.dispose();

  // 3. 极限近距 (<0.85m) 输出主角隐身提示防穿模
  cam.setWallCollisionResolver(() => ({ hit: true, hitDistance: 0.8 }));
  snap = cam.update(1 / 60, { position: { x: 5, y: 0, z: 0 } });
  assert.ok(snap.currentDistance < 0.85);
  assert.equal(snap.shouldHideCharacter, true, '距离 < 0.85m 必须触发 shouldHideCharacter 提示');
  assert.equal(snap.characterOpacityHint, 0);

  // 4. HumanoidAnimationClipPlayer 直接消费 animationIntent（支持梯子冻结 playbackRate=0 与下爬倒播 -1）
  const mockAction = {
    timeScale: 1,
    reset() {},
    setEffectiveWeight() {},
    setEffectiveTimeScale(v) { this.timeScale = v; },
    play() {},
    crossFadeTo() {},
    stop() {},
  };
  const mockThree = {
    AnimationMixer: class {
      clipAction() { return mockAction; }
      update() {}
      stopAllAction() {}
      uncacheRoot() {}
    },
  };
  const animPlayer = createHumanoidAnimationClipPlayer(
    { name: 'Root', children: [] },
    {
      threeNamespace: mockThree,
      clips: {
        idle: { name: 'idle', duration: 1, tracks: [] },
        ladder_climb: { name: 'ladder_climb', duration: 1, tracks: [] },
      },
    }
  );
  const pauseSnap = animPlayer.update(1 / 60, {
    animationIntent: { state: 'ladder_climb', playbackRate: 0, blendSeconds: 0.1, moveSpeed: 0 },
  });
  assert.equal(pauseSnap.currentState, 'ladder_climb');
  assert.equal(pauseSnap.timeScale, 0, '停梯时 HumanoidAnimationClipPlayer timeScale 必须冻结为 0');

  const downSnap = animPlayer.update(1 / 60, {
    animationIntent: { state: 'ladder_climb', playbackRate: -1.0, blendSeconds: 0.1, moveSpeed: 2.35 },
  });
  assert.equal(downSnap.timeScale, -1, '下梯时 timeScale 必须支持负值倒放');
  animPlayer.dispose();
});
