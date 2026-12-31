// Decision176PhysicsMatrixMaterialAndRagdoll.test.mjs — 决策 #176 Wave 1B 碰撞矩阵/物理材质/撞击声学/局部布娃娃专项单测（<= 240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_MAX_COLLISION_LAYERS,
  FT_COLLISION_MATRIX_PRESETS,
  createFtCollisionLayerMatrix,
  FT_MATERIAL_COMBINE_MODES,
  FT_STANDARD_PHYSICS_MATERIALS,
  combinePhysicsScalar,
  createFtPhysicsMaterialLibrary,
  FtVehicleSuspensionSystem,
  PARTIAL_RAGDOLL_PHASES,
  PARTIAL_RAGDOLL_CURVES,
  evaluateGetUpBlendCurve,
  createPhysicalAnimationBlender,
} from '../physics/index.js';
import { createFtImpactSurfaceAudioBridge } from '../audio/FtImpactSurfaceAudioBridge.js';
import { createFtSoundCueLibrary } from '../audio/FtSoundCueLibrary.js';
import { createSpatialAudioEngine } from '../audio/SpatialAudioEngine.js';
import { FtAudioSourceSoaPool } from '../audio/FtAudioSourceSoaPool.js';
import { createFtAudioPerceptionBridge, FT_AI_ALERT_LEVELS } from '../ai/FtAudioPerceptionBridge.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D176-1: 32x32 FtCollisionLayerMatrix 对称位掩码、O(1) 按名/索引查询、预设与 JSON 往返修复', () => {
  const matrix = createFtCollisionLayerMatrix({ preset: FT_COLLISION_MATRIX_PRESETS.STANDARD_ACTION });
  assert.equal(matrix.getLayerNames().length, FT_MAX_COLLISION_LAYERS);
  assert.equal(matrix.shouldCollide('Player', 'Terrain'), true);
  assert.equal(matrix.shouldCollide('Projectile', 'Projectile'), false);
  assert.equal(matrix.shouldCollide('Ragdoll', 'Ragdoll'), false);
  assert.equal(matrix.shouldCollide('Debris', 'Player'), false);
  assert.equal(matrix.shouldCollide('CameraCollision', 'CameraDither'), false);

  matrix.setLayerName(16, 'Shield');
  matrix.setCollision('Shield', 'Projectile', true);
  matrix.setCollision('Shield', 'Player', false);
  assert.equal(matrix.shouldCollide('Shield', 'Projectile'), true);
  assert.equal(matrix.shouldCollide('Projectile', 'Shield'), true);
  assert.equal(matrix.shouldCollide('Player', 'Shield'), false);
  assert.equal(matrix.shouldCollideWithMask('Shield', matrix.getLayerBit('Projectile')), true);

  // 验证 32x32 全矩阵严格对称不变式
  for (let a = 0; a < 32; a += 1) {
    for (let b = 0; b < 32; b += 1) {
      assert.equal(matrix.shouldCollideByIndex(a, b), matrix.shouldCollideByIndex(b, a));
    }
  }

  // JSON 往返 + 故意注入非对称脏位自动修复
  const json = matrix.toJSON();
  json.masks[20] = (json.masks[20] | (1 << 21)) >>> 0;
  json.masks[21] = (json.masks[21] & ~(1 << 20)) >>> 0;
  const restored = createFtCollisionLayerMatrix({ initialState: json });
  assert.equal(restored.getLayerName(16), 'Shield');
  assert.equal(restored.shouldCollideByIndex(20, 21), restored.shouldCollideByIndex(21, 20));

  matrix.applyPreset(FT_COLLISION_MATRIX_PRESETS.WASTELAND_VEHICLE);
  assert.equal(matrix.shouldCollide('Debris', 'Vehicle'), false);
  assert.equal(matrix.shouldCollide('Vehicle', 'Terrain'), true);
});

test('D176-2: FtPhysicsMaterialLibrary 8 大材质结合模式、零 GC 槽、声学/贴花标签与载具抓地直连', () => {
  const lib = createFtPhysicsMaterialLibrary();
  const required = ['concrete', 'sand', 'metal', 'wood', 'mud', 'glass', 'flesh', 'water'];
  assert.equal(Object.keys(FT_STANDARD_PHYSICS_MATERIALS).length, 8);
  for (const id of required) {
    const mat = lib.getMaterial(id);
    assert.equal(mat.id, id);
    assert.ok(mat.surfaceAudioTag.startsWith('surface_'));
    assert.ok(mat.impactDecalTag.startsWith('decal_'));
    assert.ok(mat.tireGripMultiplier > 0);
  }

  // 4 种结合算法精确断言
  assert.ok(Math.abs(combinePhysicsScalar(0.8, 0.4, FT_MATERIAL_COMBINE_MODES.AVERAGE) - 0.6) < 1e-9);
  assert.equal(combinePhysicsScalar(0.8, 0.4, FT_MATERIAL_COMBINE_MODES.MIN), 0.4);
  assert.equal(combinePhysicsScalar(0.8, 0.4, FT_MATERIAL_COMBINE_MODES.MAX), 0.8);
  assert.ok(Math.abs(combinePhysicsScalar(0.8, 0.5, FT_MATERIAL_COMBINE_MODES.MULTIPLY) - 0.4) < 1e-6);

  // PhysX 优先级：metal(restitutionCombine=max) vs sand(min) -> max; water(multiply) vs concrete(average) -> multiply
  const outSlot = {};
  const pairMetalSand = lib.resolvePairInteraction('metal', 'sand', outSlot);
  assert.equal(pairMetalSand, outSlot, '必须原地复用 outSlot 实现零 GC');
  assert.equal(pairMetalSand.restitutionCombine, 'max');
  assert.equal(pairMetalSand.restitution, lib.getMaterial('metal').restitution);
  assert.equal(pairMetalSand.frictionCombine, 'min');

  const pairWaterConcrete = lib.resolvePairInteraction('water', 'concrete', outSlot);
  assert.equal(pairWaterConcrete.frictionCombine, 'multiply');

  // 载具轮廓直连 FtVehicleSuspensionSystem 验证（混凝土抓地显著高于泥地）
  const concreteProfile = lib.toVehicleSurfaceProfile('concrete');
  const mudProfile = lib.toVehicleSurfaceProfile('mud');
  assert.ok(concreteProfile.grip > mudProfile.grip * 2);
  const vehSys = new FtVehicleSuspensionSystem({ capacity: 4 });
  const vId = vehSys.addVehicle({ position: [0, 0.8, 0] });
  vehSys.stepVehicles(1 / 60);
  assert.equal(vehSys.hasVehicle(vId), true);
  assert.ok(Number.isFinite(vehSys.posY[0]));
});

test('D176-3: FtImpactSurfaceAudioBridge 冲量->音量/滤波映射、防爆音冷却、3D 音频与 AI 听觉联动', () => {
  let simTimeMs = 1000;
  const matLib = createFtPhysicsMaterialLibrary();
  const cueLib = createFtSoundCueLibrary({ nowMs: () => simTimeMs, rng: () => 0.5 });
  cueLib.registerCue('impact_metal', { variants: ['metal_a', 'metal_b'], cooldownMs: 0, maxVoices: 8 });
  cueLib.registerCue('impact_mud', { variants: ['mud_a', 'mud_b'], cooldownMs: 0, maxVoices: 8 });
  cueLib.registerCue('footstep_metal', { variants: ['step_m1', 'step_m2'], cooldownMs: 0, maxVoices: 8 });

  const spatialAudio = createSpatialAudioEngine({ maxActiveVoices: 16 });
  const soaPool = new FtAudioSourceSoaPool({ initialCapacity: 16 });
  const aiBridge = createFtAudioPerceptionBridge();
  aiBridge.registerListener({ id: 'guard_1', position: [6, 0, 0], hearingRangeMeters: 40 });

  const bridge = createFtImpactSurfaceAudioBridge({
    materialLibrary: matLib, soundCueLibrary: cueLib, spatialAudioEngine: spatialAudio,
    audioSourcePool: soaPool, aiPerceptionBridge: aiBridge, nowMs: () => simTimeMs, cooldownMs: 60,
  });

  // 1) 微颤抖动低于阈值直接忽略
  const tiny = bridge.handleImpactEvent({ surfaceA: 'metal', surfaceB: 'concrete', impulse: 0.12, worldPos: [0, 0, 0] });
  assert.equal(tiny.played, false);
  assert.equal(tiny.reason, 'below_threshold');

  // 2) 重撞击金属 > 轻撞击金属，且同冲量金属低通截止频率显著高于泥地
  const softMetal = bridge.handleImpactEvent({ surfaceA: 'metal', surfaceB: 'metal', impulse: 1.5, worldPos: [0, 0, 0] });
  simTimeMs += 80;
  const heavyMetal = bridge.handleImpactEvent({ surfaceA: 'metal', surfaceB: 'metal', impulse: 18.0, worldPos: [0, 0, 0] });
  const heavyMud = bridge.handleImpactEvent({ surfaceA: 'mud', surfaceB: 'mud', impulse: 18.0, worldPos: [3, 0, 0] });
  assert.equal(softMetal.played, true);
  assert.equal(heavyMetal.played, true);
  assert.equal(heavyMud.played, true);
  assert.ok(heavyMetal.volume > softMetal.volume);
  assert.ok(heavyMetal.lowpassHz > softMetal.lowpassHz);
  assert.ok(heavyMetal.lowpassHz > heavyMud.lowpassHz * 1.8, '硬质金属应比软泥拥有显著更高低通截止频率');
  assert.ok(heavyMetal.aiNotified && heavyMetal.aiReactionCount === 1);
  assert.ok(spatialAudio.getDiagnostics().registeredVoices >= 3);
  assert.ok(soaPool.count >= 3);
  assert.notEqual(aiBridge.getListenerState('guard_1').alertLevel, FT_AI_ALERT_LEVELS.UNAWARE);

  // 3) 冷却窗口内连发撞击必须拦截防机关枪爆音，超窗后恢复放行
  simTimeMs += 20;
  const blocked = bridge.handleImpactEvent({ surfaceA: 'metal', surfaceB: 'metal', impulse: 15.0, worldPos: [0.1, 0, 0.1] });
  assert.equal(blocked.played, false);
  assert.equal(blocked.reason, 'cooldown');
  simTimeMs += 50;
  const allowedAfter = bridge.handleImpactEvent({ surfaceA: 'metal', surfaceB: 'metal', impulse: 15.0, worldPos: [0.1, 0, 0.1] });
  assert.equal(allowedAfter.played, true);

  // 4) 角色脚步事件直连
  simTimeMs += 100;
  const stepEv = bridge.handleFootstepEvent({ surface: 'metal', speedMetersPerSec: 5.5, isRunning: true, worldPos: [1, 0, 0] });
  assert.equal(stepEv.played, true);
  assert.equal(stepEv.cueId, 'footstep_metal');

  bridge.dispose(); aiBridge.dispose(); soaPool.dispose(); cueLib.dispose(); spatialAudio.dispose();
});

test('D176-4: PhysicalAnimationBlender 受击局部布娃娃->平滑起身恢复、极端输入 0 NaN 与代码纪律守门', () => {
  assert.equal(evaluateGetUpBlendCurve(0, PARTIAL_RAGDOLL_CURVES.SMOOTHERSTEP), 0);
  assert.equal(evaluateGetUpBlendCurve(1, PARTIAL_RAGDOLL_CURVES.SMOOTHERSTEP), 1);
  assert.ok(evaluateGetUpBlendCurve(0.5, PARTIAL_RAGDOLL_CURVES.SMOOTHERSTEP) === 0.5);

  const blender = createPhysicalAnimationBlender();
  const initState = blender.triggerPartialRagdoll({
    regionId: 'upper_body', boneIds: ['Spine1', 'Spine2', 'Head'],
    impulse: [2.5, -1.0, -7.5], ragdollDurationSeconds: 0.2, getUpDurationSeconds: 0.3,
  });
  assert.equal(initState.phase, PARTIAL_RAGDOLL_PHASES.RAGDOLL_ACTIVE);
  assert.equal(initState.ragdollWeight, 1.0);

  let sawGetUp = false;
  let prevWeight = 1.0;
  for (let i = 0; i < 45; i += 1) {
    const frame = blender.step(1 / 60);
    const st = frame.partialRagdolls.upper_body;
    if (st && st.phase === PARTIAL_RAGDOLL_PHASES.GET_UP_BLENDING) {
      sawGetUp = true;
      assert.ok(st.ragdollWeight <= prevWeight + 1e-6, '起身恢复权重必须单调平滑递减');
      prevWeight = st.ragdollWeight;
      const blended = blender.blendRegionPoseWithAnimation('upper_body', { Spine2: { position: [0, 1.2, 0], rotation: [0, 0, 0] } });
      assert.ok(blended.Spine2.position.every(Number.isFinite));
      assert.ok(blended.Spine2.rotation.every(Number.isFinite));
    }
  }
  assert.equal(sawGetUp, true);
  assert.equal(blender.getDiagnostics().activePartialRagdollCount, 0, '起身完成后须自动回收局部布娃娃状态');

  // 极端恶劣输入 0 NaN 关节阻尼护栏压力测试
  blender.triggerPartialRagdoll({
    regionId: 'stress', boneIds: ['Head', 'Arm_L'],
    impulse: [1e9, NaN, -Infinity], jointStiffness: 99999, jointDamping: NaN,
    ragdollDurationSeconds: 0.15, getUpDurationSeconds: 0.15,
  });
  for (let i = 0; i < 30; i += 1) {
    const out = blender.step(i === 5 ? NaN : 0.05);
    const reg = out.partialRagdolls.stress;
    if (!reg) continue;
    assert.ok(Number.isFinite(reg.ragdollWeight));
    for (const b of Object.values(reg.bones)) {
      assert.ok(b.positionOffset.every(Number.isFinite));
      assert.ok(b.angularOffset.every(Number.isFinite));
    }
  }
  blender.dispose();

  // 行数与工程纪律守门 + 严禁 L2 音频层静态导入 physics/ai
  const checks = [
    ['physics/FtCollisionLayerMatrix.js', 200],
    ['physics/FtPhysicsMaterialLibrary.js', 220],
    ['audio/FtImpactSurfaceAudioBridge.js', 200],
    ['tests/Decision176PhysicsMatrixMaterialAndRagdoll.test.mjs', 240],
  ];
  for (const [rel, cap] of checks) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}`);
    assert.equal(/\.innerHTML\s*=/.test(src), false);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false);
    assert.equal(/[A-Za-z]:\\/.test(src), false);
  }
  const bridgeSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'audio/FtImpactSurfaceAudioBridge.js'), 'utf8');
  assert.equal(/from\s+['"]\.\.\/(physics|ai)\//.test(bridgeSrc), false, 'L2 audio 模块严禁静态导入兄弟 L2 域');
});
