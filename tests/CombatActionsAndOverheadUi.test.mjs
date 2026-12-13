import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COMBAT_ACTION_STATES,
  LOCOMOTION_STATES,
  MECH_COMBAT_ACTIONS,
  createBipedalMechAnimator,
  createHumanoidAnimationClipPlayer,
  sanitizeAnimationClipForSkeleton,
  trimAnimationClipLoopWindow,
} from '../animation/character-camera-rig/index.js';
import {
  OVERHEAD_MODES,
  QUEST_MARKER_STATES,
  computeMiniStatusBars,
  projectWorldAnchorToScreen,
  resolveOverheadLayouts,
  resolveQuestMarkerMeta,
} from '../ui/world-overhead-ui/index.js';

function makeMockBone(name, pos = [0, 0, 0], children = []) {
  const node = {
    name,
    parent: null,
    position: {
      x: pos[0],
      y: pos[1],
      z: pos[2],
      set(x, y, z) { this.x = x; this.y = y; this.z = z; },
    },
    quaternion: {
      x: 0,
      y: 0,
      z: 0,
      w: 1,
      set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; },
    },
    scale: { x: 1, y: 1, z: 1 },
    children,
  };
  children.forEach((c) => { c.parent = node; });
  return node;
}

function createMock71BoneMechRig() {
  const handL = makeMockBone('Hand_L', [0, -35, 0]);
  const handR = makeMockBone('Hand_R', [0, -35, 0]);
  const elbowL = makeMockBone('Elbow_L', [0, -35, 0], [handL]);
  const elbowR = makeMockBone('Elbow_R', [0, -35, 0], [handR]);
  const shoulderL = makeMockBone('Shoulder_L', [42, 35, 0], [elbowL]);
  const shoulderR = makeMockBone('Shoulder_R', [-42, 35, 0], [elbowR]);
  const head = makeMockBone('Head', [0, 48, 0]);
  const cockpitDoor = makeMockBone('CockpitDoor', [0, 20, 22]);
  const chest = makeMockBone('Spine_03', [0, 25, 0], [head, cockpitDoor, shoulderL, shoulderR]);
  const spine2 = makeMockBone('Spine_02', [0, 22, 0], [chest]);
  const spine1 = makeMockBone('Spine_01', [0, 20, 0], [spine2]);

  const ankleL = makeMockBone('Ankle_L', [0, -45, 0]);
  const ankleR = makeMockBone('Ankle_R', [0, -45, 0]);
  const lowerLegL = makeMockBone('LowerLeg_L', [0, -48, 0], [ankleL]);
  const lowerLegR = makeMockBone('LowerLeg_R', [0, -48, 0], [ankleR]);
  const upperLegL = makeMockBone('UpperLeg_L', [22, -10, 0], [lowerLegL]);
  const upperLegR = makeMockBone('UpperLeg_R', [-22, -10, 0], [lowerLegR]);
  const hips = makeMockBone('Hips', [0, 110, 0], [spine1, upperLegL, upperLegR]);
  const root = makeMockBone('Root', [0, 0, 0], [hips]);
  return root;
}

function createMockThreeNamespace() {
  const actionsCreated = [];
  class MockAction {
    constructor(clip) {
      this.clip = clip;
      this.resetCalls = 0;
      this.playCalls = 0;
      this.loopMode = null;
      this.loopReps = null;
      this.clampWhenFinished = false;
      this.timeScale = 1;
      this.weight = 1;
    }
    setLoop(mode, reps) { this.loopMode = mode; this.loopReps = reps; return this; }
    reset() { this.resetCalls += 1; return this; }
    setEffectiveWeight(w) { this.weight = w; return this; }
    setEffectiveTimeScale(s) { this.timeScale = s; return this; }
    play() { this.playCalls += 1; return this; }
    crossFadeTo() { return this; }
    stop() { return this; }
  }
  class MockMixer {
    constructor() { this.updatedTotal = 0; }
    clipAction(clip) {
      const a = new MockAction(clip);
      actionsCreated.push(a);
      return a;
    }
    update(dt) { this.updatedTotal += dt; }
    stopAllAction() {}
    uncacheRoot() {}
  }
  return {
    LoopOnce: 2200,
    LoopRepeat: 2201,
    AnimationMixer: MockMixer,
    _actionsCreated: actionsCreated,
  };
}

test('HumanoidAnimationClipPlayer: 根治跑步 0.5s 循环顿挫（防重复 reset + trimStart/trimEnd 截死帧）与 16 种战斗状态流转', () => {
  const rig = createMock71BoneMechRig();
  const mockThree = createMockThreeNamespace();

  // 1. 构造含 0.5s 死帧拖尾的跑步剪辑（1.40s -> 截断至 [0.10, 0.90] = 0.80s 无缝循环）
  const rawRunClip = {
    name: 'run_forward',
    duration: 1.4,
    userData: { trimStart: 0.1, trimEnd: 0.9 },
    tracks: [
      {
        name: 'Hips.position',
        times: new Float32Array([0, 0.1, 0.5, 0.9, 1.4]),
        values: new Float32Array([0, 100, 0, 5, 104, 10, 15, 108, 20, 25, 104, 30, 25, 100, 30]),
      },
    ],
  };
  const sanitized = sanitizeAnimationClipForSkeleton(rawRunClip, rig);
  assert.equal(sanitized.trimmedLoopWindow, true);
  assert.ok(Math.abs(sanitized.clip.duration - 0.8) < 1e-5, '首尾死帧截断后时长应精确等于 0.80s');
  assert.equal(sanitized.clip.tracks[0].times[0], 0);
  assert.ok(Math.abs(sanitized.clip.tracks[0].times[sanitized.clip.tracks[0].times.length - 1] - 0.8) < 1e-5);

  // 直接验证 trimAnimationClipLoopWindow 支持 loopWindow 数组
  const clip2 = {
    name: 'walk',
    duration: 1.2,
    tracks: [{ name: 'Hips.position', times: new Float32Array([0, 0.6, 1.2]), values: new Float32Array([0, 0, 0, 0, 2, 0, 0, 0, 0]) }],
  };
  const trimRes = trimAnimationClipLoopWindow(clip2, { loopWindow: [0.2, 1.0] });
  assert.equal(trimRes.trimmed, true);
  assert.ok(Math.abs(clip2.duration - 0.8) < 1e-5);

  // 2. 持续跑步 180 帧：严禁重复 reset()，强制保持 THREE.LoopRepeat 连续播放
  const clips = {
    idle: { name: 'idle_standing', duration: 1.0, tracks: [] },
    combatIdle: { name: 'combat_idle', duration: 1.0, tracks: [] },
    combat_idle_stressed: { name: 'combat_idle_stressed', duration: 1.0, tracks: [] },
    run: rawRunClip,
  };
  for (const actionName of Object.values(COMBAT_ACTION_STATES)) {
    if (!clips[actionName]) {
      clips[actionName] = { name: actionName, duration: 0.4, tracks: [] };
    }
  }

  const player = createHumanoidAnimationClipPlayer(rig, {
    threeNamespace: mockThree,
    clips,
  });

  for (let f = 0; f < 180; f += 1) {
    player.update(1 / 60, { moveSpeed: 4.5, isMoving: true });
  }
  const runAction = mockThree._actionsCreated.find((a) => a.clip.name === 'run_forward');
  assert.equal(runAction.loopMode, mockThree.LoopRepeat);
  assert.equal(runAction.resetCalls, 1, '持续跑步 180 帧内严禁重复调用 reset() 造成卡顿');
  assert.equal(player.getSnapshot().loopResetCount, 1);

  // 3. 逐一验证 14 个一次性战斗动作播完平滑淡回 combatIdle，以及 knockdown_death 定格 + revive_standup 起身
  const oneShotList = [
    COMBAT_ACTION_STATES.ATTACK_LEFT_1,
    COMBAT_ACTION_STATES.ATTACK_LEFT_2,
    COMBAT_ACTION_STATES.ATTACK_LEFT_3,
    COMBAT_ACTION_STATES.ATTACK_RIGHT_1,
    COMBAT_ACTION_STATES.ATTACK_RIGHT_2,
    COMBAT_ACTION_STATES.ATTACK_RIGHT_3,
    COMBAT_ACTION_STATES.ATTACK_SHOULDER_CANNON,
    COMBAT_ACTION_STATES.HIT_LIGHT,
    COMBAT_ACTION_STATES.HIT_HEAVY,
    COMBAT_ACTION_STATES.USE_ITEM,
    COMBAT_ACTION_STATES.GUARD_BRACE,
    COMBAT_ACTION_STATES.EVADE_STEP,
    COMBAT_ACTION_STATES.VICTORY_POSE,
  ];
  for (const actionName of oneShotList) {
    let completed = false;
    assert.equal(
      player.playOneShotAction(actionName, {
        durationSec: 0.2,
        returnTo: LOCOMOTION_STATES.COMBAT_IDLE,
        onComplete: () => { completed = true; },
      }),
      true
    );
    assert.equal(player.getSnapshot().currentState, actionName);
    for (let i = 0; i < 6; i += 1) player.update(0.05);
    assert.equal(completed, true, `${actionName} 应在时长结束时触发完成回调`);
    assert.equal(player.getSnapshot().currentState, LOCOMOTION_STATES.COMBAT_IDLE);
  }

  // knockdown_death 必须稳定定格在倒地末帧，直到 revive_standup 起身恢复
  player.playOneShotAction(COMBAT_ACTION_STATES.KNOCKDOWN_DEATH, { durationSec: 0.25 });
  for (let i = 0; i < 12; i += 1) player.update(0.05);
  assert.equal(player.getSnapshot().isClampedDowned, true);
  assert.equal(player.getSnapshot().currentState, COMBAT_ACTION_STATES.KNOCKDOWN_DEATH);

  player.playOneShotAction(COMBAT_ACTION_STATES.REVIVE_STANDUP, {
    durationSec: 0.25,
    returnTo: LOCOMOTION_STATES.COMBAT_IDLE,
  });
  for (let i = 0; i < 8; i += 1) player.update(0.05);
  assert.equal(player.getSnapshot().isClampedDowned, false);
  assert.equal(player.getSnapshot().currentState, LOCOMOTION_STATES.COMBAT_IDLE);
});

test('BipedalMechAnimator (71 骨机甲): 全部 16 套战斗动作通道骨骼非零响应、肩炮蹲姿后坐与倒机定格/起身归位', () => {
  const mechRoot = createMock71BoneMechRig();
  const anim = createBipedalMechAnimator(mechRoot, { rigPreset: 'mech71', archetype: 'mech' });

  const hipsBone = anim.getBoneForSlot('hips');
  const restHipY = hipsBone.position.y;

  // 逐一触发全部战斗动作，校验骨骼发生显著非零姿态响应并能正常结束归位
  const transientActions = [
    MECH_COMBAT_ACTIONS.ATTACK_LEFT_1,
    MECH_COMBAT_ACTIONS.ATTACK_LEFT_2,
    MECH_COMBAT_ACTIONS.ATTACK_LEFT_3,
    MECH_COMBAT_ACTIONS.ATTACK_RIGHT_1,
    MECH_COMBAT_ACTIONS.ATTACK_RIGHT_2,
    MECH_COMBAT_ACTIONS.ATTACK_RIGHT_3,
    MECH_COMBAT_ACTIONS.ATTACK_SHOULDER_CANNON,
    MECH_COMBAT_ACTIONS.HIT_LIGHT,
    MECH_COMBAT_ACTIONS.HIT_HEAVY,
    MECH_COMBAT_ACTIONS.USE_ITEM,
    MECH_COMBAT_ACTIONS.GUARD_BRACE,
    MECH_COMBAT_ACTIONS.EVADE_STEP,
    MECH_COMBAT_ACTIONS.VICTORY_POSE,
  ];

  for (const act of transientActions) {
    anim.resetToRestPose();
    assert.equal(anim.triggerCombatAction(act, { durationSec: 0.4 }), true);
    let maxQuatDelta = 0;
    let maxHipMove = 0;
    for (let i = 0; i < 10; i += 1) {
      anim.update(0.04, { moveSpeed: 0, isMoving: false });
      for (const slot of ['hips', 'spine1', 'chest', 'leftUpperArm', 'rightUpperArm', 'leftLowerLeg']) {
        const b = anim.getBoneForSlot(slot);
        const dq = Math.hypot(b.quaternion.x, b.quaternion.y, b.quaternion.z);
        if (dq > maxQuatDelta) maxQuatDelta = dq;
      }
      const hm = Math.hypot(hipsBone.position.x, hipsBone.position.y - restHipY, hipsBone.position.z);
      if (hm > maxHipMove) maxHipMove = hm;
    }
    assert.ok(maxQuatDelta > 0.05 || maxHipMove > 2.0, `71 骨机甲战斗动作 ${act} 必须产生显著骨骼位移/旋转`);
    // 播放完毕后自动归位
    for (let i = 0; i < 12; i += 1) anim.update(0.05, { moveSpeed: 0, isMoving: false });
    assert.equal(anim.getCombatState().activeCombatAction, null);
  }

  // 专项校验肩炮齐射：微蹲扎马（hipY 下沉 + 膝屈）与全身后坐力
  anim.resetToRestPose();
  anim.triggerCombatAction(MECH_COMBAT_ACTIONS.ATTACK_SHOULDER_CANNON, { durationSec: 1.0 });
  for (let i = 0; i < 10; i += 1) anim.update(0.05, { moveSpeed: 0, isMoving: false });
  assert.ok(hipsBone.position.y < restHipY - 10, '肩炮齐射期间 71 骨机甲骨盆应明显下蹲扎马');
  assert.ok(hipsBone.position.z < -5, '肩炮齐射应产生全身向后顿挫缓冲位移');

  // 专项校验倒机定格与液压重启起身
  anim.resetToRestPose();
  anim.triggerCombatAction(MECH_COMBAT_ACTIONS.KNOCKDOWN_DEATH, { durationSec: 0.5 });
  for (let i = 0; i < 20; i += 1) anim.update(0.05, { moveSpeed: 0, isMoving: false });
  assert.equal(anim.getCombatState().combatStance.downed, true);
  assert.ok(hipsBone.position.y < restHipY - 50, '倒机定格后骨盆必须低位跪地定格');

  anim.triggerCombatAction(MECH_COMBAT_ACTIONS.REVIVE_STANDUP, { durationSec: 0.5 });
  for (let i = 0; i < 15; i += 1) anim.update(0.05, { moveSpeed: 0, isMoving: false });
  assert.equal(anim.getCombatState().combatStance.downed, false);
  assert.ok(Math.abs(hipsBone.position.y - restHipY) < 8, '复活起身后骨盆应平滑恢复站立高度');

  // 残血/高热 stressed 架势
  anim.setCombatStance({ stressed: true });
  const stressedRes = anim.update(0.05, { moveSpeed: 0, isMoving: false });
  assert.equal(stressedRes.combatStance.stressed, true);
});

test('WorldOverheadAnchorProjector: 3D→2D 投影、背面剔除、距离淡隐、防重叠、?/! 映射与 HP-EN-HT 过热状态', () => {
  // 简单透视视图投影矩阵（相机位于 (0, 2, 10) 朝向 -Z，fov=60°, aspect=1280/800）
  const fovRad = (60 * Math.PI) / 180;
  const f = 1 / Math.tan(fovRad * 0.5);
  const aspect = 1280 / 800;
  const near = 0.1;
  const far = 100;
  const nf = 1 / (near - far);
  const proj = [
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ];
  // 相机在 (0, 2, 10) 朝 -Z：View 平移矩阵 T(-0, -2, -10)
  const view = [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, -2, -10, 1,
  ];
  const viewProj = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      viewProj[c * 4 + r] =
        proj[r] * view[c * 4] +
        proj[4 + r] * view[c * 4 + 1] +
        proj[8 + r] * view[c * 4 + 2] +
        proj[12 + r] * view[c * 4 + 3];
    }
  }

  const camOpts = {
    viewProjMatrix: viewProj,
    cameraPos: { x: 0, y: 2, z: 10 },
    cameraForward: { x: 0, y: 0, z: -1 },
    viewportWidth: 1280,
    viewportHeight: 800,
    fadeStartMeters: 15,
    fadeEndMeters: 30,
  };

  // 1. 正前方中心角色精确投影至 (640, 400)
  const front = projectWorldAnchorToScreen({
    ...camOpts,
    worldPos: { x: 0, y: 0, z: 0 },
    headHeightMeters: 2.0,
  });
  assert.equal(front.visible, true);
  assert.equal(front.behindCamera, false);
  assert.ok(Math.abs(front.screenX - 640) < 1.0);
  assert.ok(Math.abs(front.screenY - 400) < 1.0);
  assert.equal(front.opacity, 1);

  // 2. 相机背后角色必须严格剔除
  const behind = projectWorldAnchorToScreen({
    ...camOpts,
    worldPos: { x: 0, y: 0, z: 15 },
    headHeightMeters: 2.0,
  });
  assert.equal(behind.visible, false);
  assert.equal(behind.behindCamera, true);
  assert.equal(behind.opacity, 0);

  // 3. 距离平滑淡隐（22.5m 处正好位于 [15, 30] 中点 -> opacity ≈ 0.5；35m 超限隐藏）
  const midFade = projectWorldAnchorToScreen({
    ...camOpts,
    worldPos: { x: 0, y: 0, z: -12.5 },
    headHeightMeters: 2.0,
  });
  assert.equal(midFade.visible, true);
  assert.ok(Math.abs(midFade.opacity - 0.5) < 0.05);

  const tooFar = projectWorldAnchorToScreen({
    ...camOpts,
    worldPos: { x: 0, y: 0, z: -26 },
    headHeightMeters: 2.0,
  });
  assert.equal(tooFar.visible, false);

  // 4. 任务 ? / ! 映射与迷你 HP-EN-HT 过热判定
  assert.equal(resolveQuestMarkerMeta(QUEST_MARKER_STATES.AVAILABLE).symbol, '?');
  assert.equal(resolveQuestMarkerMeta(QUEST_MARKER_STATES.TURNIN).symbol, '!');
  assert.equal(resolveQuestMarkerMeta(QUEST_MARKER_STATES.NONE), null);

  const hotBars = computeMiniStatusBars({ hpRatio: 0.22, enRatio: 0.65, htRatio: 0.86 });
  assert.equal(hotBars.isOverheated, true);
  assert.equal(hotBars.isCriticalHp, true);
  assert.equal(hotBars.htPercent, 86);

  const coolBars = computeMiniStatusBars({ hpRatio: 0.9, enRatio: 0.8, htRatio: 0.4 });
  assert.equal(coolBars.isOverheated, false);
  assert.equal(coolBars.isCriticalHp, false);

  // 5. 批量布局防重叠垂直微偏移
  const layouts = resolveOverheadLayouts(
    [
      { id: 'unit_front', mode: OVERHEAD_MODES.COMBAT, name: '林川', worldPos: { x: 0, y: 0, z: 1 }, headHeightMeters: 2.0, isActiveTurn: true, hpRatio: 0.8, enRatio: 0.7, htRatio: 0.85 },
      { id: 'npc_behind_same_x', mode: OVERHEAD_MODES.NPC, name: '周村长', worldPos: { x: 0.05, y: 0, z: -1 }, headHeightMeters: 2.0, questState: QUEST_MARKER_STATES.AVAILABLE },
    ],
    camOpts
  );
  assert.equal(layouts.length, 2);
  assert.ok(Math.abs(layouts[0].screenY - layouts[1].screenY) >= 34, '重叠标牌必须自动垂直避让分离');
});
