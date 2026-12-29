// PhaseM5ActionCombatAndInput.test.mjs — 决策 #73 Wave 2（FTEngine v0.5.5.0）全套专项回归单测：
//   TC-ACT-01~08：FTAT v2 双层压缩(>=75%) & 2-Texel Pos+Quat GLSL/WGSL + ActionGraph Schema 校验
//                + PressImmediateWithChargeUpgrade(0ms轻击起手->蓄力升档) + 全套派生动作
//                + 次动作自动切防御/瞄准 + T0~T3 受击与 T2 霸体反击 + 71骨机甲双肩炮并发(<=5/10槽,0额外纹理槽)
//                + 1,000帧 0 GC + 4轮 +0/+0；
//   TC-INP-01~07：FTEngine/input/ 零跨 L2 绝对单向静态导入守门 + 6层优先级栈与冲突守门
//                + PC drag/pointer_lock 无冲突路由 + Tap/Hold 与 Chord 消费防泄漏
//                + 触屏虚拟注入/手柄轮询/键位JSON导入导出 + blur/visibilitychange 全清与4轮解绑 + 1,000帧 0 GC；
//   M5-V0550-DOCS：23 份文档随码归仓 FTEngine/docs/ 0 断链 + v0.5.5.0 对齐 + <=450L & 0 空 catch。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSceneGraphWorld } from '@ft/common/scene-graph/index.js';
import {
  FLOATS_PER_BONE,
  FTAT_LAYOUT,
  createBoneTextureAtlas,
  decodeBoneTextureAtlasV2,
  encodeBoneTextureAtlasV2,
  writeColumnMajorMatrixToAtlas,
} from '@ft/common/anim-texture/index.js';

import {
  CharacterAnimationComponent,
  GLSL3_FTAT_V2_SKINNING_FRAG,
  GLSL3_FTAT_V2_SKINNING_VERT,
  HIT_REACT_TIERS,
  LayeredActionCombatComponent,
  SECONDARY_ACTION_MODES,
  WEAPON_STANCES,
  WGSL_FTAT_V2_SKINNING_SHADER,
  createMechDualCannonMoveSetProfile,
  createRangedAimMoveSetProfile,
  createSoulsMeleeMoveSetProfile,
  validateActionGraph,
} from '../animation/index.js';
import {
  INPUT_CONTEXT_PRIORITY,
  PlayerInputComponent,
  createDefaultWastelandInputContexts,
  validateActiveContextCollisions,
} from '../input/index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createTestAtlas(boneCount = 50, precision = 'float16', clipNames = ['Idle', 'Walk', 'Run', 'AttackLight1', 'AttackLight2', 'AttackLight3', 'ChargeLoop', 'AttackHeavy', 'GuardShield', 'GuardWeapon', 'AimRifle', 'GuardCounter', 'JumpAttack', 'SprintAttack', 'RollAttack', 'Backstab', 'CounterStrike', 'Riposte', 'GuardBreak', 'HitReactLight', 'HitReactHeavy', 'Knockdown', 'MicroFlinch', 'CannonRecoilL', 'CannonRecoilR']) {
  const framesPerClip = 8;
  const totalFrames = clipNames.length * framesPerClip;
  const boneNames = [];
  for (let b = 0; b < boneCount; b += 1) {
    if (b < 20) boneNames.push(`Leg_${b}`);
    else if (b === boneCount - 2) boneNames.push('Socket_ShoulderCannon_L');
    else if (b === boneCount - 1) boneNames.push('Socket_ShoulderCannon_R');
    else boneNames.push(`Spine_Arm_${b}`);
  }
  const clips = clipNames.map((name, i) => ({
    name,
    startFrame: i * framesPerClip,
    endFrame: (i + 1) * framesPerClip - 1,
    durationSeconds: framesPerClip / 30,
    sampleFrameRate: 30,
    isLooping: name === 'Idle' || name === 'Walk' || name === 'Run' || name === 'ChargeLoop',
  }));
  const floatData = new Float32Array(boneCount * totalFrames * FLOATS_PER_BONE);
  const m = new Float32Array(16);
  for (let f = 0; f < totalFrames; f += 1) {
    for (let b = 0; b < boneCount; b += 1) {
      const dynamic = b % 5 === 0 || b >= boneCount - 2;
      const a = dynamic ? Math.sin(f * 0.15 + b * 0.2) * 0.25 : 0;
      const c = Math.cos(a), s = Math.sin(a);
      m.fill(0);
      m[0] = c; m[1] = s; m[4] = -s; m[5] = c; m[10] = 1; m[15] = 1;
      m[12] = b * 0.01;
      m[13] = dynamic ? Math.sin(f * 0.12) * 0.04 : 0;
      writeColumnMajorMatrixToAtlas(floatData, boneCount, f, b, m);
    }
  }
  return createBoneTextureAtlas({ boneCount, totalFrames, sampleFrameRate: 30, precision, boneNames, clips, floatData });
}

test('TC-ACT-01: FTAT v2 双层压缩往返 (>=75% 传输体积缩减 + 2-Texel Pos+Quat) 与 GLSL3/WGSL 着色器封装', async () => {
  const atlas = createTestAtlas(50, 'float16', ['Idle', 'Walk', 'AttackLight1', 'AttackHeavy']);
  const encoded = await encodeBoneTextureAtlasV2(atlas, { precision: 'float16' });
  assert.equal(encoded.layout, FTAT_LAYOUT.POS_QUAT_2TEXEL);
  assert.ok(encoded.stats.savingsRatio >= 0.75, `期望 FTAT v2 传输压缩率 >= 75%，实得 ${(encoded.stats.savingsRatio * 100).toFixed(1)}%`);

  const decoded = await decodeBoneTextureAtlasV2(encoded.bytes);
  assert.equal(decoded.version, 2);
  assert.equal(decoded.layout, FTAT_LAYOUT.POS_QUAT_2TEXEL);
  assert.equal(decoded.texelsPerBone, 2);
  assert.equal(decoded.textureWidth, 50 * 2);

  assert.ok(GLSL3_FTAT_V2_SKINNING_VERT.includes('ftSampleBonePosQuat'));
  assert.ok(GLSL3_FTAT_V2_SKINNING_FRAG.includes('fragColor'));
  assert.ok(WGSL_FTAT_V2_SKINNING_SHADER.includes('ftSampleBonePosQuatWgsl'));
});

test('TC-ACT-02: ActionGraph 纯 JSON Schema 静态校验（拦截悬空态/非法相位/超10槽，三套内置预设全绿）', () => {
  assert.equal(validateActionGraph(createSoulsMeleeMoveSetProfile()).valid, true);
  assert.equal(validateActionGraph(createRangedAimMoveSetProfile()).valid, true);
  assert.equal(validateActionGraph(createMechDualCannonMoveSetProfile()).valid, true);

  const badGraph = createSoulsMeleeMoveSetProfile();
  badGraph.maxActiveBlendSlots = 12;
  badGraph.states.LightAttack1.nextComboState = 'MissingState999';
  badGraph.states.LightAttack1.phases.active = [0.8, 0.2];
  const res = validateActionGraph(badGraph);
  assert.equal(res.valid, false);
  assert.ok(res.errors.length >= 3);
});

test('TC-ACT-03: PressImmediateWithChargeUpgrade 0ms 轻击起手 + 按住无缝转蓄力释放 + allowChargeUpgrade 开关 + 独立重击键', () => {
  const inp = new PlayerInputComponent();
  const combat = new LayeredActionCombatComponent({ atlas: createTestAtlas(24) });

  // Frame 0 按下立即起手 LightAttack1（0ms 零等待延迟）
  let snap = inp.step(1 / 60, { pressedKeys: ['MouseLeft'] });
  let out = combat.stepWithInput(snap, 1 / 60);
  assert.equal(out.stateId, 'LightAttack1');
  assert.equal(out.inWindup, true);

  // 持续按住至 220ms 阈值 -> 安全前摇内无缝升档 HeavyChargeLoop
  for (let i = 0; i < 15; i += 1) {
    snap = inp.step(1 / 60, { pressedKeys: ['MouseLeft'] });
    out = combat.stepWithInput(snap, 1 / 60);
  }
  assert.equal(out.stateId, 'HeavyChargeLoop');
  assert.ok(out.chargeRatio > 0);

  // 松开左键 -> 触发 HeavyChargeRelease（带霸体相位）
  snap = inp.step(1 / 60, { pressedKeys: [] });
  out = combat.stepWithInput(snap, 1 / 60);
  assert.equal(out.stateId, 'HeavyChargeRelease');

  // 关闭 allowChargeUpgrade 时按住不转蓄力，独立 HeavyAttack 键直接触发 HeavyAttack
  const noUpgradeProfile = createSoulsMeleeMoveSetProfile({ allowChargeUpgrade: false });
  const combat2 = new LayeredActionCombatComponent({ profile: noUpgradeProfile, atlas: createTestAtlas(16) });
  const inp2 = new PlayerInputComponent();
  inp2.setAllowChargeUpgrade(false);
  snap = inp2.step(1 / 60, { pressedKeys: ['MouseLeft'] });
  out = combat2.stepWithInput(snap, 1 / 60);
  assert.equal(out.stateId, 'LightAttack1');
  for (let i = 0; i < 15; i += 1) {
    snap = inp2.step(1 / 60, { pressedKeys: ['MouseLeft'] });
    out = combat2.stepWithInput(snap, 1 / 60);
  }
  assert.notEqual(out.stateId, 'HeavyChargeLoop');

  // 独立 HeavyAttack（KeyK）直接出重击
  const combat3 = new LayeredActionCombatComponent({ atlas: createTestAtlas(16) });
  const inp3 = new PlayerInputComponent();
  snap = inp3.step(1 / 60, { pressedKeys: ['KeyK'] });
  out = combat3.stepWithInput(snap, 1 / 60);
  assert.equal(out.stateId, 'HeavyAttack');
});

test('TC-ACT-04: 全套魂系派生（三段连击终段硬直 / 跳劈 / 冲刺攻 / 翻滚攻 / 蹲伏背刺 / 防御反击 / 破防 / 处决）', () => {
  const atlas = createTestAtlas(16);
  const inp = new PlayerInputComponent();
  const combat = new LayeredActionCombatComponent({ atlas });

  // 1) 三段连击 Light1 -> Light2 -> Light3
  let snap = inp.step(1 / 60, { pressedKeys: ['MouseLeft'] });
  let out = combat.stepWithInput(snap, 1 / 60);
  assert.equal(out.stateId, 'LightAttack1');
  for (let i = 0; i < 20; i += 1) {
    snap = inp.step(1 / 60, { pressedKeys: [] });
    out = combat.stepWithInput(snap, 1 / 60);
  }
  assert.equal(out.inCancelWindow, true);
  snap = inp.step(1 / 60, { pressedKeys: ['MouseLeft'] });
  out = combat.stepWithInput(snap, 1 / 60);
  assert.equal(out.stateId, 'LightAttack2');

  for (let i = 0; i < 20; i += 1) {
    snap = inp.step(1 / 60, { pressedKeys: [] });
    out = combat.stepWithInput(snap, 1 / 60);
  }
  snap = inp.step(1 / 60, { pressedKeys: ['MouseLeft'] });
  out = combat.stepWithInput(snap, 1 / 60);
  assert.equal(out.stateId, 'LightAttack3');

  // 2) 跳劈 JumpHeavyAttack
  const cJump = new LayeredActionCombatComponent({ atlas });
  const iJump = new PlayerInputComponent();
  cJump.setAirborne(true);
  snap = iJump.step(1 / 60, { pressedKeys: ['MouseLeft'] });
  assert.equal(cJump.stepWithInput(snap, 1 / 60).stateId, 'JumpHeavyAttack');

  // 3) 冲刺攻击 SprintAttack
  const cSprint = new LayeredActionCombatComponent({ atlas });
  const iSprint = new PlayerInputComponent();
  for (let i = 0; i < 16; i += 1) {
    snap = iSprint.step(1 / 60, { pressedKeys: ['KeyW', 'Space'] });
    cSprint.stepWithInput(snap, 1 / 60);
  }
  assert.equal(snap.sprintActive, true);
  snap = iSprint.step(1 / 60, { pressedKeys: ['KeyW', 'Space', 'MouseLeft'] });
  assert.equal(cSprint.stepWithInput(snap, 1 / 60).stateId, 'SprintAttack');

  // 4) 蹲伏背刺 CrouchBackstab
  const cCrouch = new LayeredActionCombatComponent({ atlas });
  const iCrouch = new PlayerInputComponent();
  cCrouch.setCrouching(true);
  snap = iCrouch.step(1 / 60, { pressedKeys: ['MouseLeft'] });
  assert.equal(cCrouch.stepWithInput(snap, 1 / 60).stateId, 'CrouchBackstab');

  // 5) 防御反击 GuardCounter (0.35~0.50s 窗口) + 体力归零 GuardBreak + CriticalRiposte
  const cGuard = new LayeredActionCombatComponent({ atlas });
  const iGuard = new PlayerInputComponent();
  snap = iGuard.step(1 / 60, { pressedKeys: ['MouseRight'] });
  cGuard.stepWithInput(snap, 1 / 60);
  const blockRes = cGuard.notifyBlockImpact({ staminaAfter: 30 });
  assert.equal(blockRes.result, 'guard_counter_window_open');
  assert.ok(blockRes.windowSec >= 0.35 && blockRes.windowSec <= 0.5);
  snap = iGuard.step(1 / 60, { pressedKeys: ['MouseRight', 'MouseLeft'] });
  assert.equal(cGuard.stepWithInput(snap, 1 / 60).stateId, 'GuardCounter');

  const breakRes = cGuard.notifyBlockImpact({ staminaAfter: 0, forceBlock: true });
  assert.equal(breakRes.result, 'guard_break');
  assert.equal(cGuard.evaluator.currentState, 'GuardBreak');

  assert.equal(cGuard.triggerCriticalRiposte(), true);
  assert.equal(cGuard.evaluator.currentState, 'CriticalRiposte');
});

test('TC-ACT-05 & TC-ACT-06: 次动作按武器自动切防御/瞄准 + T0~T3 受击分级与 T2 霸体反击', () => {
  const atlas = createTestAtlas(16);
  const inp = new PlayerInputComponent();
  const combat = new LayeredActionCombatComponent({ atlas });

  // 单手+盾 -> guard_shield；双手持 -> guard_weapon；远程 -> ranged_aim
  let snap = inp.step(1 / 60, { pressedKeys: ['MouseRight'] });
  let out = combat.stepWithInput(snap, 1 / 60);
  assert.equal(out.secondaryMode, SECONDARY_ACTION_MODES.GUARD_SHIELD);
  assert.equal(out.guardActive, true);
  assert.equal(out.aimActive, false);

  combat.setWeaponStance(WEAPON_STANCES.MELEE_TWO_HAND);
  out = combat.stepWithInput(snap, 1 / 60);
  assert.equal(out.secondaryMode, SECONDARY_ACTION_MODES.GUARD_WEAPON);
  assert.equal(out.guardActive, true);

  combat.setWeaponStance(WEAPON_STANCES.RANGED_AIM);
  out = combat.stepWithInput(snap, 1 / 60);
  assert.equal(out.secondaryMode, SECONDARY_ACTION_MODES.RANGED_AIM);
  assert.equal(out.aimActive, true);
  assert.equal(out.guardActive, false);

  // T0 微颤不打断当前攻击；T2 重击开启尾部霸体反击窗 -> CounterAfterHit
  combat.setWeaponStance(WEAPON_STANCES.MELEE_ONE_HAND_SHIELD);
  snap = inp.step(1 / 60, { pressedKeys: ['MouseLeft'] });
  out = combat.stepWithInput(snap, 1 / 60);
  assert.equal(out.stateId, 'LightAttack1');
  const t0 = combat.triggerHitReaction(HIT_REACT_TIERS.T0_MICRO_FLINCH);
  assert.equal(t0.interrupted, false);
  assert.equal(combat.evaluator.currentState, 'LightAttack1');

  const t2 = combat.triggerHitReaction(HIT_REACT_TIERS.T2_HEAVY_KNOCKBACK);
  assert.equal(t2.interrupted, true);
  assert.equal(combat.evaluator.currentState, 'HitReactT2');

  // 推进至 T2 尾部 cancelWindow 后按 PrimaryAttack -> CounterAfterHit 且带短暂霸体
  for (let i = 0; i < 24; i += 1) {
    snap = inp.step(1 / 60, { pressedKeys: [] });
    out = combat.stepWithInput(snap, 1 / 60);
  }
  assert.equal(out.inCancelWindow, true);
  snap = inp.step(1 / 60, { pressedKeys: ['MouseLeft'] });
  out = combat.stepWithInput(snap, 1 / 60);
  assert.equal(out.stateId, 'CounterAfterHit');
  assert.equal(out.hasHyperArmor, true);

  // T3 击倒
  combat.triggerHitReaction(HIT_REACT_TIERS.T3_KNOCKDOWN);
  assert.equal(combat.evaluator.currentState, 'HitReactT3');
});

test('TC-ACT-07 & TC-ACT-08: 71骨机甲双肩炮 L2 并发零打断 + 常规<=5/硬顶<=10槽/0额外纹理槽 + 1000帧0GC + 4轮+0/+0', async () => {
  const rawMechAtlas = createTestAtlas(71, 'float32');
  const enc = await encodeBoneTextureAtlasV2(rawMechAtlas, { precision: 'float32' });
  const v2Atlas = await decodeBoneTextureAtlasV2(enc.bytes);

  const world = createSceneGraphWorld();
  const obj = world.createGameObject('Mech71');
  const inp = obj.addComponent(new PlayerInputComponent());
  inp.setContextActive('MECH_PILOT', true);
  const anim = obj.addComponent(new CharacterAnimationComponent({ rigId: 'mech71', atlas: v2Atlas, precision: 'float32', maxSpanMeters: 6.8 }));
  const combat = obj.addComponent(new LayeredActionCombatComponent({
    profile: createMechDualCannonMoveSetProfile(),
    characterAnimation: anim,
    inputSnapshotProvider: () => inp.snapshot,
  }));

  // L0 行进 + L1 瞄准 + L2 左右双肩炮同时开火（Mouse4 + Mouse5）
  inp.step(1 / 60, { pressedKeys: ['KeyW', 'MouseRight', 'Mouse4', 'Mouse5'] });
  combat.update(1 / 60);
  const tel = combat.getTelemetry();
  assert.equal(tel.stateId, 'Locomotion');
  assert.equal(tel.aimActive, true);
  assert.equal(tel.activeAdditiveChannelCount, 2);
  assert.equal(tel.totalCannonFires, 2);
  assert.equal(tel.extraTextureSlotsUsed, 0);
  assert.equal(tel.ftatLayout, 'ftat_v2_pos_quat_2texel');
  assert.equal(tel.texelsPerBone, 2);
  assert.ok(tel.activeBlendSlots <= 5, `常规活跃混合槽位应 <= 5，实得 ${tel.activeBlendSlots}`);
  assert.ok(tel.activeBlendSlots <= 10);

  // 1,000 帧稳态零 GC 复用同一 telemetry / blendSlotBuffer / evaluator.out 引用
  const telRef = combat.getTelemetry();
  const bufRef = combat.getBlendSlotBuffer();
  const outRef = combat.evaluator.out;
  for (let i = 0; i < 1000; i += 1) {
    inp.step(1 / 60, { pressedKeys: ['KeyW', 'MouseRight'] });
    combat.update(1 / 60);
    assert.strictEqual(combat.getTelemetry(), telRef);
    assert.strictEqual(combat.getBlendSlotBuffer(), bufRef);
    assert.strictEqual(combat.evaluator.out, outRef);
  }

  // 4 轮创建/销毁 +0/+0
  for (let round = 0; round < 4; round += 1) {
    const tmp = new LayeredActionCombatComponent({ profile: createMechDualCannonMoveSetProfile(), atlas: v2Atlas });
    tmp.stepWithInput(inp.snapshot, 1 / 60);
    tmp.dispose();
    assert.equal(tmp.blendState, null);
  }
});

test('TC-INP-01: 绝对单向静态导入守门（FTEngine/input/ 严禁 import animation/world/physics/rendering/editor）', () => {
  const inputDir = path.join(ENGINE_ROOT, 'input');
  const forbidden = /\bfrom\s+['"][^'"]*(?:\/animation\/|\/world\/|\/physics\/|\/physics-gpu\/|\/rendering\/|\/editor\/|\.\.\/(?:animation|world|physics|physics-gpu|rendering|editor))[^'"]*['"]/;
  const files = fs.readdirSync(inputDir).filter((f) => f.endsWith('.js') || f.endsWith('.mjs'));
  assert.ok(files.includes('PlayerInputComponent.js'));
  for (const f of files) {
    const src = fs.readFileSync(path.join(inputDir, f), 'utf8');
    assert.equal(forbidden.test(src), false, `FTEngine/input/${f} 违反绝对单向数据流红线（禁止反向依赖上层域）`);
  }
});

test('TC-INP-02~07: 6层优先级栈 + PC drag/pointer_lock + Tap/Hold/Chord + 触屏/手柄/JSON + blur清键4轮解绑 + 1000帧0GC', () => {
  const inp = new PlayerInputComponent({ pointerLockMode: true });
  assert.equal(INPUT_CONTEXT_PRIORITY.UI_MODAL, 300);
  assert.equal(INPUT_CONTEXT_PRIORITY.ON_FOOT_COMBAT, 100);
  assert.equal(inp.validateCurrentStack().valid, true);

  // PC drag 模式自动挂载 CAMERA_DRAG_OVERLAY（消费 MouseRight，避免与 SecondaryAction 撞键）
  const dragCheck = inp.setPointerLockMode(false);
  assert.equal(dragCheck.valid, true);
  let snap = inp.step(1 / 60, { pressedKeys: ['MouseRight'] });
  assert.equal(snap.actions.CameraOrbitDrag, true);
  assert.equal(snap.actions.SecondaryAction, false);
  snap = inp.step(1 / 60, { pressedKeys: ['KeyL'] });
  assert.equal(snap.actions.SecondaryAction, true);

  // 切回 pointer_lock + 开启 MECH_PILOT -> ShiftLeft+MouseLeft 触发 ShoulderCannonLeft 且绝不泄漏 PrimaryAttack
  inp.setPointerLockMode(true);
  inp.setContextActive('MECH_PILOT', true);
  assert.equal(inp.validateCurrentStack().valid, true);
  snap = inp.step(1 / 60, { pressedKeys: ['ShiftLeft', 'MouseLeft'] });
  assert.equal(snap.actions.ShoulderCannonLeft, true);
  assert.equal(snap.actions.PrimaryAttack, false);

  // Space Tap -> 翻滚；长按 >=220ms -> 冲刺
  inp.resetAll();
  inp.step(0.05, { pressedKeys: ['Space'] });
  snap = inp.step(0.05, { pressedKeys: [] });
  assert.equal(snap.dodgeRollTriggered, true);
  assert.equal(snap.sprintActive, false);
  for (let i = 0; i < 16; i += 1) snap = inp.step(1 / 60, { pressedKeys: ['Space'] });
  assert.equal(snap.sprintActive, true);

  // UI_MODAL(300) 阻断所有下层与触屏虚拟战斗键
  inp.injectVirtualAxis('Move', 0.8, 0.5);
  inp.injectVirtualButton('PrimaryAttack', true);
  inp.setContextActive('UI_MODAL', true);
  snap = inp.step(1 / 60, { pressedKeys: ['KeyW', 'MouseLeft'] });
  assert.equal(snap.move.x, 0);
  assert.equal(snap.actions.PrimaryAttack, false);
  inp.setContextActive('UI_MODAL', false);

  // JSON 导入导出往返 + 冲突检出
  const json = inp.exportBindingsJson();
  assert.equal(inp.importBindingsJson(json).valid, true);
  const badCol = validateActiveContextCollisions([
    { id: 'A', priority: 100, bindings: { Foo: ['KeyX'], Bar: ['KeyX'] }, consumeKeys: [] },
  ]);
  assert.equal(badCol.valid, false);
  assert.equal(badCol.collisions.length, 1);

  // 模拟 DOM 4 轮 attach/detach + blur 瞬间清键（监听器严格 +0/+0）
  const listenerCounts = new Map();
  const fakeDoc = {
    hidden: false,
    addEventListener(type, fn) { listenerCounts.set(`doc:${type}`, (listenerCounts.get(`doc:${type}`) || 0) + 1); },
    removeEventListener(type, fn) { listenerCounts.set(`doc:${type}`, (listenerCounts.get(`doc:${type}`) || 0) - 1); },
  };
  const fakeWin = {
    document: fakeDoc,
    handlers: new Map(),
    addEventListener(type, fn) {
      this.handlers.set(type, fn);
      listenerCounts.set(`win:${type}`, (listenerCounts.get(`win:${type}`) || 0) + 1);
    },
    removeEventListener(type, fn) {
      this.handlers.delete(type);
      listenerCounts.set(`win:${type}`, (listenerCounts.get(`win:${type}`) || 0) - 1);
    },
  };
  for (let r = 0; r < 4; r += 1) {
    assert.equal(inp.attach(fakeWin, fakeWin), true);
    fakeWin.handlers.get('keydown')({ code: 'KeyW' });
    inp.step(1 / 60);
    assert.ok(inp.snapshot.move.y > 0);
    fakeWin.handlers.get('blur')();
    assert.equal(inp.snapshot.move.y, 0);
    assert.equal(inp.detach(), true);
  }
  for (const [k, v] of listenerCounts.entries()) {
    assert.equal(v, 0, `4 轮 attach/detach 后事件监听器 ${k} 泄漏数必须为 0，实得 ${v}`);
  }

  // 1,000 帧零 GC 引用不变性
  const snapRef = inp.snapshot;
  const telRef = inp.getTelemetry();
  for (let i = 0; i < 1000; i += 1) {
    const s = inp.step(1 / 60, { pressedKeys: ['KeyW'] });
    assert.strictEqual(s, snapRef);
    assert.strictEqual(inp.getTelemetry(), telRef);
  }
});

test('TC-INP-08: ENG-V055-01 亚帧快按锁存(keydown+keyup/mousedown+mouseup 0吞键 0粘键 blur瞬清 1000次0GC) + R2 拆垫片直消 L0 单一真源', () => {
  // 1) 静态验证 R2：PlayerInputComponent.js 已彻底拆除临时垫片 buildEngineDefaultInputContexts，直消 L0 FTCommonTools v0.1.3.1 真源
  const playerInputSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'input/PlayerInputComponent.js'), 'utf8');
  assert.equal(playerInputSrc.includes('buildEngineDefaultInputContexts'), false, 'R2: 必须彻底拆除 buildEngineDefaultInputContexts 临时垫片');
  const l0Contexts = createDefaultWastelandInputContexts();
  const mechCtx = l0Contexts.find((c) => c.id === 'MECH_PILOT');
  assert.ok(mechCtx && mechCtx.consumeKeys.includes('GamepadRT'), 'L0 FTCommonTools v0.1.3.1 MECH_PILOT 必须原生消费 GamepadRT');

  // 2) 使用真实 EventTarget 模拟浏览器 DOM 事件
  const fakeDoc = new EventTarget();
  fakeDoc.hidden = false;
  const fakeWin = new EventTarget();
  fakeWin.document = fakeDoc;

  const inp = new PlayerInputComponent({ pointerLockMode: true });
  inp.setContextActive('MECH_PILOT', true);
  assert.equal(inp.validateCurrentStack().collisions.length, 0, 'MECH_PILOT + ON_FOOT_COMBAT 组合必须 0 冲突');
  inp.setContextActive('MECH_PILOT', false);
  assert.equal(inp.attach(fakeWin, fakeWin), true);

  // 先建立一帧空闲基线（将 activeDevice 切为 touch 验证快按可正确切回 keyboard_mouse）
  inp.injectVirtualAxis('Move', 0.5, 0);
  inp.step(1 / 60);
  inp.injectVirtualAxis('Move', 0, 0);
  inp.step(1 / 60);

  // 亚帧同帧触发 keydown('KeyE')+keyup('KeyE') 与 mousedown(0)+mouseup(0)
  const mkKeyEv = (type, code) => Object.assign(new Event(type), { code });
  const mkMouseEv = (type, button) => Object.assign(new Event(type), { button });
  fakeWin.dispatchEvent(mkKeyEv('keydown', 'KeyE'));
  fakeWin.dispatchEvent(mkKeyEv('keyup', 'KeyE'));
  fakeWin.dispatchEvent(mkMouseEv('mousedown', 0));
  fakeWin.dispatchEvent(mkMouseEv('mouseup', 0));

  // 帧 1：100% 捕获 Interact & PrimaryAttack，activeDevice 切为 keyboard_mouse
  const snap1 = inp.step(1 / 60);
  const interactEdge1 = inp.stack.triggerProcessor.edgeStates.get('Interact');
  assert.equal(snap1.actions.Interact, true, '帧 1 必须捕获亚帧快按 KeyE -> Interact');
  assert.equal(interactEdge1.pressedThisFrame, true, '帧 1 Interact.pressedThisFrame 必须为 true');
  assert.equal(snap1.actions.PrimaryAttack, true, '帧 1 必须捕获亚帧快按 MouseLeft -> PrimaryAttack');
  assert.equal(snap1.primaryAttack.pressedThisFrame, true, '帧 1 PrimaryAttack.pressedThisFrame 必须为 true');
  assert.equal(snap1.primaryAttack.lightAttackTriggered, true, '帧 1 0ms 轻攻必须立即触发');
  assert.equal(snap1.activeDevice, 'keyboard_mouse');

  // 帧 2：自动自然释放（0 粘键）
  const snap2 = inp.step(1 / 60);
  const interactEdge2 = inp.stack.triggerProcessor.edgeStates.get('Interact');
  assert.equal(snap2.actions.Interact, false, '帧 2 Interact 必须自动释放，严禁粘键');
  assert.equal(interactEdge2.releasedThisFrame, true, '帧 2 Interact.releasedThisFrame 必须为 true');
  assert.equal(interactEdge2.active, false);
  assert.equal(snap2.actions.PrimaryAttack, false, '帧 2 PrimaryAttack 必须自动释放，严禁粘键');
  assert.equal(snap2.primaryAttack.pressedThisFrame, false);

  // 亚帧 Space Tap：帧 1 锁存按下 -> 帧 2 自然松手触发 dodgeRollTriggered
  fakeWin.dispatchEvent(mkKeyEv('keydown', 'Space'));
  fakeWin.dispatchEvent(mkKeyEv('keyup', 'Space'));
  inp.step(1 / 60);
  const snapDodge = inp.step(1 / 60);
  assert.equal(snapDodge.dodgeRollTriggered, true, '亚帧 Space 快按必须在次帧准确触发翻滚');

  // 失焦 blur 瞬间清空锁存：快按后立即 blur 再 step 绝不误触发
  fakeWin.dispatchEvent(mkKeyEv('keydown', 'KeyE'));
  fakeWin.dispatchEvent(mkKeyEv('keyup', 'KeyE'));
  fakeWin.dispatchEvent(mkMouseEv('mousedown', 0));
  fakeWin.dispatchEvent(mkMouseEv('mouseup', 0));
  inp.handleWindowBlur();
  const snapAfterBlur = inp.step(1 / 60);
  assert.equal(snapAfterBlur.actions.Interact, false, 'blur 清空锁存后不得误触发 Interact');
  assert.equal(snapAfterBlur.actions.PrimaryAttack, false, 'blur 清空锁存后不得误触发 PrimaryAttack');

  // 1,000 次亚帧快按稳态零 GC（复用同一 _latchedPressedKeys / snapshot / telemetry）
  const latchRef = inp._latchedPressedKeys;
  const snapRef = inp.snapshot;
  const telRef = inp.getTelemetry();
  for (let i = 0; i < 1000; i += 1) {
    fakeWin.dispatchEvent(mkKeyEv('keydown', 'KeyE'));
    fakeWin.dispatchEvent(mkKeyEv('keyup', 'KeyE'));
    const s = inp.step(1 / 60);
    assert.strictEqual(s, snapRef);
    assert.strictEqual(inp._latchedPressedKeys, latchRef);
    assert.strictEqual(inp.getTelemetry(), telRef);
    assert.equal(s.actions.Interact, true);
    inp.step(1 / 60);
    assert.equal(s.actions.Interact, false);
  }
  inp.detach();
});

test('M5-V0550-DOCS: 23 份文档随码归仓 FTEngine/docs/ 0 断链 + >=v0.5.5.1 对齐 + 新增源码 <=450L & 0 空 catch', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(/^0\.(?:5\.[5-9]|(?:[6-9]|[1-9]\d+)\.\d+)\.\d+$/.test(pkg.version), `pkg.version 应 >= 0.5.5.0，实得 ${pkg.version}`);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const docsRoot = path.join(ENGINE_ROOT, 'docs');
  for (const rel of [
    'animation/魂系分层动作混合与BoneTexture压缩技术设计案.md',
    'input/统一输入映射上下文与触发器系统设计案.md',
  ]) {
    assert.equal(fs.existsSync(path.join(docsRoot, rel)), true, `FTEngine/docs 缺少新归仓文档: ${rel}`);
  }

  const docsReadme = fs.readFileSync(path.join(docsRoot, 'README.md'), 'utf8');
  const linkRe = /\]\(\.\/([^)]+\.md)\)/g;
  let m;
  let linkCount = 0;
  while ((m = linkRe.exec(docsReadme)) !== null) {
    linkCount += 1;
    assert.equal(fs.existsSync(path.join(docsRoot, m[1])), true, `docs/README.md 断链: ./${m[1]}`);
  }
  assert.ok(linkCount >= 23, `docs/README.md 必须完整索引全部 >=23 份已归仓文档，实得 ${linkCount}`);

  for (const rel of [
    'input/PlayerInputComponent.js',
    'animation/action-combat/ActionGraphSchema.js',
    'animation/action-combat/ActionPhaseAndComboEvaluator.js',
    'animation/action-combat/FtatV2SkinningShaders.js',
    'animation/action-combat/LayeredActionCombatComponent.js',
  ]) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lc = txt.split(/\r?\n/).length;
    assert.ok(lc <= 450, `${rel} 行数 ${lc} 超出 450L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch {}`);
  }
});
