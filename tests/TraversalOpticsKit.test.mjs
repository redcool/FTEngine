// TraversalOpticsKit.test.mjs — FTEngine/traversal-optics-kit 纯逻辑单元测试（零 DOM / 零 WebGL 依赖）。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SPOT_THREAT_TAGS,
  TRAVERSAL_STATES,
  computeAzimuthDegrees,
  computeZoomedFovDegrees,
  createLadderClimbAndRollController,
  createOpticsSpotterRig,
  estimateBallisticFlightSeconds,
} from '../animation/traversal-optics-kit/index.js';
import {
  ACTION_BITS,
  INPUT_COMMAND_BYTE_LENGTH,
  INPUT_SOURCE_TYPES,
  createEntityControlRouter,
  createGamepadInputSource,
  createInputCommand,
  createManualInputSource,
  createNetworkInputSource,
  createScriptedAiInputSource,
  hasActionBit,
  packInputCommandToBytes,
  unpackInputCommandFromBytes,
} from '../input/InputSourceAdapter.js';

test('LadderClimbAndRollController 支持梯子攀爬/速降、矮台翻越、精准翻滚无敌帧与 100m 原点漂移无断层', () => {
  const perfectDodges = [];
  const traversal = createLadderClimbAndRollController({
    onPerfectDodge: (event) => perfectDodges.push(event),
  });

  // 1. 注册钢骨村 B05 哨塔 3.56m 锈蚀铁梯
  traversal.registerLadder({
    id: 'steelbone_b05_ladder',
    basePos: { x: 12, y: 0, z: -8 },
    topPos: { x: 12, y: 3.56, z: -8 },
    facingYawRadians: 0,
    entryRadiusMeters: 1.4,
  });

  // 靠近底端通过统一 InputCommand 抓附攀爬
  const enteredSnap = traversal.update(
    0.016,
    { position: { x: 12.1, y: 0, z: -8.6 }, staminaBalance: 100 },
    createInputCommand({ actionBits: ACTION_BITS.INTERACT_CLIMB })
  );
  assert.equal(enteredSnap.state, TRAVERSAL_STATES.CLIMBING_LADDER);
  assert.equal(enteredSnap.activeLadderId, 'steelbone_b05_ladder');

  // 向上攀爬至半途
  let midSnap = enteredSnap;
  for (let i = 0; i < 15; i += 1) {
    midSnap = traversal.update(0.04, {}, createInputCommand({ moveZ: 1 }));
  }
  assert.equal(midSnap.state, TRAVERSAL_STATES.CLIMBING_LADDER);
  assert.ok(midSnap.position.y > 1.2 && midSnap.position.y < 3.4);
  assert.ok(midSnap.climbByte > 50 && midSnap.climbByte < 245);

  // 2. 攀爬中途触发 world-streaming 100m 整格原点漂移：位置、梯子与进度必须零断层平移
  const yBeforeShift = midSnap.position.y;
  const progressBeforeShift = midSnap.climbProgress;
  traversal.applyOriginShift(-100, 100);
  const afterShiftSnap = traversal.update(0.016, {}, createInputCommand({ moveZ: 0 }));
  assert.equal(afterShiftSnap.state, TRAVERSAL_STATES.CLIMBING_LADDER);
  assert.ok(Math.abs(afterShiftSnap.position.x - (12 - 100)) < 1e-4);
  assert.ok(Math.abs(afterShiftSnap.position.z - (-8 + 100)) < 1e-4);
  assert.ok(Math.abs(afterShiftSnap.position.y - yBeforeShift) < 1e-4);
  assert.ok(Math.abs(afterShiftSnap.climbProgress - progressBeforeShift) < 1e-4);

  // 继续登顶自动下梯落到平移后的 topExitPos
  let topSnap = afterShiftSnap;
  for (let i = 0; i < 60 && topSnap.state !== TRAVERSAL_STATES.GROUNDED; i += 1) {
    topSnap = traversal.update(0.04, {}, createInputCommand({ moveZ: 1 }));
  }
  assert.equal(topSnap.state, TRAVERSAL_STATES.GROUNDED);
  assert.equal(topSnap.dismountedEnd, 'top');
  assert.ok(Math.abs(topSnap.position.y - 3.56) < 1e-4);
  assert.ok(Math.abs(topSnap.position.x - (12 - 100)) < 1e-4);

  // 顶部重新抓附并启用速降到底端
  const reEnterTop = traversal.tryEnterLadder(topSnap.position);
  assert.equal(reEnterTop.entered, true);
  assert.equal(reEnterTop.end, 'top');
  let slideSnap = traversal.update(
    0.04,
    {},
    createInputCommand({ moveZ: -1, actionBits: ACTION_BITS.FAST_SLIDE })
  );
  assert.equal(slideSnap.state, TRAVERSAL_STATES.FAST_SLIDE);
  for (let i = 0; i < 40 && slideSnap.state !== TRAVERSAL_STATES.GROUNDED; i += 1) {
    slideSnap = traversal.update(
      0.04,
      {},
      createInputCommand({ moveZ: -1, actionBits: ACTION_BITS.FAST_SLIDE })
    );
  }
  assert.equal(slideSnap.state, TRAVERSAL_STATES.GROUNDED);
  assert.equal(slideSnap.dismountedEnd, 'bottom');
  assert.ok(Math.abs(slideSnap.position.y) < 1e-4);

  // 3. 矮台翻越（Mantle）：前半程高度先抬升过半，且同样兼容 applyOriginShift
  const mantleStart = traversal.tryStartMantle({
    startPos: { x: 0, y: 0, z: 0 },
    targetPos: { x: 0, y: 1.4, z: 1.1 },
    durationSeconds: 0.4,
  });
  assert.equal(mantleStart.started, true);
  let mantleMid = null;
  for (let i = 0; i < 4; i += 1) {
    mantleMid = traversal.update(0.04, {}, {});
  }
  assert.equal(mantleMid.state, TRAVERSAL_STATES.MANTLING);
  assert.ok(mantleMid.position.y > 0.9, '矮台翻越前半程应优先抬升高度防穿模');
  traversal.applyOriginShift(100, -100);
  let mantleEnd = mantleMid;
  for (let i = 0; i < 12; i += 1) {
    mantleEnd = traversal.update(0.04, {}, {});
  }
  assert.equal(mantleEnd.state, TRAVERSAL_STATES.GROUNDED);
  assert.ok(Math.abs(mantleEnd.position.x - 100) < 1e-4);
  assert.ok(Math.abs(mantleEnd.position.z - (-98.9)) < 1e-4);
  assert.ok(Math.abs(mantleEnd.position.y - 1.4) < 1e-4);

  // 4. 翻滚无敌帧与精准闪避（含精力不足拦截与同 attackId 去重）
  const deniedRoll = traversal.tryStartRoll({ directionXZ: { x: 1, z: 0 }, staminaBalance: 5 });
  assert.equal(deniedRoll.started, false);
  assert.equal(deniedRoll.reason, 'insufficient_stamina');

  const rollStarted = traversal.tryStartRoll({ directionXZ: { x: 1, z: 0 }, staminaBalance: 60 });
  assert.equal(rollStarted.started, true);
  assert.equal(rollStarted.staminaConsumed, 22);

  // 推进至无敌帧精准窗口内（0.10s）
  const rollMid = traversal.update(0.05, {}, {});
  const rollInIFrame = traversal.update(0.05, {}, {});
  assert.equal(rollMid.isInvulnerable, true);
  assert.equal(rollInIFrame.isInvulnerable, true);

  const dodgeHit1 = traversal.evaluateIncomingAttack({ attackId: 'hound_lunge_01', damage: 35 });
  const dodgeHit1Dup = traversal.evaluateIncomingAttack({ attackId: 'hound_lunge_01', damage: 35 });
  assert.equal(dodgeHit1.evaded, true);
  assert.equal(dodgeHit1.isPerfectDodge, true);
  assert.equal(dodgeHit1.staminaRefund, 10);
  assert.equal(dodgeHit1.damageTaken, 0);
  assert.equal(dodgeHit1Dup.evaded, true);
  assert.equal(dodgeHit1Dup.staminaRefund, 0, '同一次攻击不得重复返还精力');
  assert.equal(perfectDodges.length, 1);

  // 推进至翻滚结束进入地面态
  let afterRoll = rollInIFrame;
  for (let i = 0; i < 15; i += 1) {
    afterRoll = traversal.update(0.05, {}, {});
  }
  assert.equal(afterRoll.state, TRAVERSAL_STATES.GROUNDED);
  const directHit = traversal.evaluateIncomingAttack({ attackId: 'hound_bite_02', damage: 28 });
  assert.equal(directHit.evaded, false);
  assert.equal(directHit.damageTaken, 28);
});

test('OpticsSpotterRig 支持 1x/2.5x/5x 光学变焦、MIL-05 标定与 100m 原点漂移全局坐标不变性', () => {
  const spottedEvents = [];
  const optics = createOpticsSpotterRig({
    baseFovDegrees: 58,
    zoomLevels: [1, 2.5, 5],
    chunkSizeMeters: 100,
    initialWorldOriginChunk: { x: 0, z: 0 },
    onTargetSpotted: (record) => spottedEvents.push(record),
  });

  // 方位角约定核验：北(-Z)=0°, 东(+X)=90°, 南(+Z)=180°, 西(-X)=270°
  assert.ok(Math.abs(computeAzimuthDegrees(0, -10) - 0) < 1e-4);
  assert.ok(Math.abs(computeAzimuthDegrees(10, 0) - 90) < 1e-4);
  assert.ok(Math.abs(computeAzimuthDegrees(0, 10) - 180) < 1e-4);
  assert.ok(Math.abs(computeAzimuthDegrees(-10, 0) - 270) < 1e-4);

  // 注册东侧废墟张远一行 + 远景 MIL-05 巨炮阵地烟柱
  optics.registerSpottableTarget({
    targetId: 'zhang_yuan_party',
    label: '张远一行（三人）',
    position: { x: 120, y: 1.2, z: 0 },
    threatTag: SPOT_THREAT_TAGS.TRAVELER,
    radiusMeters: 2.2,
  });
  optics.registerSpottableTarget({
    targetId: 'mil05_artillery_plume',
    label: '东北天际异常烟柱（MIL-05）',
    position: { x: 640, y: 14, z: -640 },
    threatTag: SPOT_THREAT_TAGS.ARTILLERY_BATTERY,
    radiusMeters: 8.0,
  });

  // 开启望远镜并切换至 5x 变焦 + 验证 2P 左半屏裁剪边界
  optics.setActive(true);
  assert.equal(optics.setZoomIndex(2), 5);
  optics.setViewportBounds({ x: 0, y: 0, width: 0.5, height: 1 });

  let snap = null;
  for (let i = 0; i < 40; i += 1) {
    snap = optics.update(0.04, {
      observerPos: { x: 0, y: 4.9, z: 0 },
      observerForwardDir: { x: 1, y: -0.03, z: 0 },
    });
  }
  const expected5xFov = computeZoomedFovDegrees(58, 5);
  assert.ok(Math.abs(snap.currentFovDegrees - expected5xFov) < 0.2);
  assert.equal(snap.lookSensitivityScale, 0.2);
  assert.equal(snap.viewportBounds.width, 0.5);
  assert.equal(snap.reticleCandidate?.targetId, 'zhang_yuan_party');

  // 确认标定并校验标准化数据结构
  const spottedSnap = optics.update(0.016, {
    observerPos: { x: 0, y: 4.9, z: 0 },
    observerForwardDir: { x: 1, y: -0.03, z: 0 },
    spotTriggered: true,
  });
  assert.equal(spottedEvents.length, 1);
  const mark = spottedSnap.newlySpotted;
  assert.equal(mark.targetId, 'zhang_yuan_party');
  assert.ok(Math.abs(mark.azimuthDeg - 90) < 0.2);
  assert.ok(Math.abs(mark.distanceMeters - 120.06) < 0.2);
  assert.equal(mark.threatTag, SPOT_THREAT_TAGS.TRAVELER);
  assert.deepEqual(mark.worldChunk, { x: 1, z: 0 });
  assert.ok(Math.abs(mark.localPos.x - 20) < 0.01);

  // MIL-05 超视距炮弹落弹时间估算验证
  const ballistic = estimateBallisticFlightSeconds(905, 9.1);
  assert.ok(ballistic.flightSeconds > 4 && ballistic.flightSeconds < 15);
  assert.equal(ballistic.impactWarningSeconds, 3.5);

  // 触发 100m 整格原点漂移：本地渲染坐标平移 -100m，但重新标定得到的全局 chunk+localPos 必须完全不变
  optics.applyOriginShift(-100, 0);
  const shiftedSpot = optics.spotTargetById('zhang_yuan_party', { x: -100, y: 4.9, z: 0 });
  assert.ok(Math.abs(shiftedSpot.renderPos.x - 20) < 1e-4);
  assert.deepEqual(shiftedSpot.worldChunk, { x: 1, z: 0 });
  assert.ok(Math.abs(shiftedSpot.localPos.x - 20) < 1e-4);
  assert.ok(Math.abs(shiftedSpot.distanceMeters - mark.distanceMeters) < 0.01);
});

test('InputSourceAdapter 与 EntityControlRouter 实现四源统一解耦、16B 二进制往返、2P 防抢控与 0.35s 切角冷却', () => {
  // 1. 16B 二进制 InputCommand 编解码往返精度校验
  const originalCmd = createInputCommand({
    seq: 4201,
    tick: 98765,
    moveX: -0.75,
    moveZ: 0.5,
    aimYawRadians: 1.234,
    aimPitchRadians: -0.456,
    actionBits: ACTION_BITS.ROLL | ACTION_BITS.SPOT_MARK | ACTION_BITS.OPTICS_ZOOM,
    sourceType: INPUT_SOURCE_TYPES.MANUAL_KEYBOARD_MOUSE,
    slotId: 'player_0',
  });
  const packedBytes = packInputCommandToBytes(originalCmd);
  assert.equal(packedBytes.byteLength, INPUT_COMMAND_BYTE_LENGTH);
  const unpackedCmd = unpackInputCommandFromBytes(packedBytes);
  assert.equal(unpackedCmd.seq, 4201);
  assert.equal(unpackedCmd.tick, 98765);
  assert.ok(Math.abs(unpackedCmd.moveX - originalCmd.moveX) < 0.02);
  assert.ok(Math.abs(unpackedCmd.moveZ - originalCmd.moveZ) < 0.02);
  assert.ok(Math.abs(unpackedCmd.aimYawRadians - originalCmd.aimYawRadians) < 0.002);
  assert.ok(Math.abs(unpackedCmd.aimPitchRadians - originalCmd.aimPitchRadians) < 0.002);
  assert.equal(hasActionBit(unpackedCmd, ACTION_BITS.ROLL), true);
  assert.equal(hasActionBit(unpackedCmd, ACTION_BITS.SPOT_MARK), true);
  assert.equal(hasActionBit(unpackedCmd, ACTION_BITS.OPTICS_ZOOM), true);
  assert.equal(hasActionBit(unpackedCmd, ACTION_BITS.ATTACK_HEAVY), false);

  // 2. 四类输入源统一接入 EntityControlRouter（模拟 1P 键鼠 + 2P 手柄 + 协战 AI + 远端网络）
  const router = createEntityControlRouter({ switchCooldownSeconds: 0.35 });
  const manualP1 = createManualInputSource({ id: 'p1_kbm', slotId: 'player_0' });
  const gamepadP2 = createGamepadInputSource({ id: 'p2_pad', slotId: 'player_1', deadzone: 0.2 });
  const netPeer = createNetworkInputSource({ id: 'net_p3', slotId: 'net_peer_2', maxStaleTicks: 3 });
  const aiLinChuan = createScriptedAiInputSource(() => ({ moveZ: 0.4, actionBits: ACTION_BITS.SPRINT }), {
    id: 'ai_linchuan',
  });
  const aiAoSen = createScriptedAiInputSource(() => ({ moveX: -0.5 }), { id: 'ai_aosen' });
  const aiWangMeng = createScriptedAiInputSource(() => ({ moveZ: 0.2 }), { id: 'ai_wangmeng' });

  router.registerEntity('lin_chuan', { fallbackAiSource: aiLinChuan });
  router.registerEntity('ao_sen', { fallbackAiSource: aiAoSen });
  router.registerEntity('wang_meng', { fallbackAiSource: aiWangMeng });

  router.bindSlotToSource('player_0', manualP1);
  router.bindSlotToSource('player_1', gamepadP2);
  router.bindSlotToSource('net_peer_2', netPeer);

  assert.equal(router.assignSlotToEntity('player_0', 'lin_chuan', { nowSeconds: 0, force: true }).ok, true);
  assert.equal(router.assignSlotToEntity('player_1', 'ao_sen', { nowSeconds: 0, force: true }).ok, true);
  assert.equal(router.assignSlotToEntity('net_peer_2', 'wang_meng', { nowSeconds: 0, force: true }).ok, true);

  // 2P 严禁抢控 1P 当前操控的林川
  const stealAttempt = router.assignSlotToEntity('player_1', 'lin_chuan', { nowSeconds: 1.0 });
  assert.equal(stealAttempt.ok, false);
  assert.equal(stealAttempt.reason, 'ENTITY_OCCUPIED_BY_OTHER_SLOT');

  // 1P 切角冷却保护（0.1s < 0.35s 应拒绝；0.5s 应允许且原主角自动回落协战 AI）
  router.releaseSlot('net_peer_2');
  const tooFastSwitch = router.assignSlotToEntity('player_0', 'wang_meng', { nowSeconds: 0.1 });
  assert.equal(tooFastSwitch.ok, false);
  assert.equal(tooFastSwitch.reason, 'SWITCH_COOLDOWN');

  const validSwitch = router.assignSlotToEntity('player_0', 'wang_meng', { nowSeconds: 0.5 });
  assert.equal(validSwitch.ok, true);
  assert.equal(validSwitch.previousEntityId, 'lin_chuan');

  // 林川已自动回落到协战 AI 控制
  const linChuanCmd = router.sampleEntityCommand('lin_chuan', { tick: 10 });
  assert.equal(linChuanCmd.sourceType, INPUT_SOURCE_TYPES.SQUAD_AI);
  assert.ok(Math.abs(linChuanCmd.moveZ - 0.4) < 1e-4);

  // 校验 1P 失焦清空防卡键
  manualP1.setMoveAxis(1, 1);
  manualP1.triggerOneShotAction(ACTION_BITS.ROLL);
  manualP1.clearAll();
  const clearedCmd = router.sampleEntityCommand('wang_meng', { tick: 11 });
  assert.equal(clearedCmd.moveX, 0);
  assert.equal(clearedCmd.moveZ, 0);
  assert.equal(clearedCmd.actionBits, 0);

  // 校验 2P 手柄死区过滤与边沿触发
  gamepadP2.updateFromGamepadSnapshot({
    connected: true,
    axes: [0.1, -0.8, 0, 0],
    buttons: [{ pressed: true }, { pressed: false }, { pressed: false }],
  });
  const padCmd = router.sampleEntityCommand('ao_sen', { tick: 12 });
  assert.equal(padCmd.sourceType, INPUT_SOURCE_TYPES.MANUAL_GAMEPAD);
  assert.equal(padCmd.moveX, 0, '死区内微小抖动应归零');
  assert.ok(padCmd.moveZ > 0.7);
  assert.equal(hasActionBit(padCmd, ACTION_BITS.ROLL), true);

  // 校验网络输入源直接消费 16B 二进制帧 + 断流自动归零保护
  assert.equal(router.assignSlotToEntity('net_peer_2', 'lin_chuan', { nowSeconds: 1.0, force: true }).ok, true);
  assert.equal(netPeer.pushRemoteCommand(packedBytes), true);
  const netCmd = router.sampleEntityCommand('lin_chuan', { tick: 98765 });
  assert.equal(netCmd.sourceType, INPUT_SOURCE_TYPES.NETWORK_REMOTE);
  assert.equal(hasActionBit(netCmd, ACTION_BITS.SPOT_MARK), true);

  // 连续断流超过 maxStaleTicks 自动归零防角色失控冲出悬崖
  let staleCmd = netCmd;
  for (let i = 0; i < 5; i += 1) {
    staleCmd = router.sampleEntityCommand('lin_chuan', { tick: 98766 + i });
  }
  assert.equal(staleCmd.moveX, 0);
  assert.equal(staleCmd.moveZ, 0);
  assert.equal(staleCmd.actionBits, 0);
});
