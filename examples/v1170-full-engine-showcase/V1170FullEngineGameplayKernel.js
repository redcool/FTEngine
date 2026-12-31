// V1170FullEngineGameplayKernel.js — v1170 商业单关全栈示范引擎内核（14 域实战合流 R6 [BATTLE_TESTED] · 0 DOM/Three · <= 240L）。
import { clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';
import {
  createFtKinematicCharacterController, createKccSweepFromColliders,
  createFtCollisionLayerMatrix, createFtPhysicsMaterialLibrary,
} from '../../physics/index.js';
import {
  createFtBlendTree1D, createFtBlendTree2D, createFtAnimLayerMask, createFtAnimNotifyTrack,
} from '../../animation/state-machine/index.js';
import { createFtSoundCueLibrary } from '../../audio/FtSoundCueLibrary.js';
import { createSpatialAudioEngine } from '../../audio/SpatialAudioEngine.js';
import { FtAudioSourceSoaPool } from '../../audio/FtAudioSourceSoaPool.js';
import { FtAudioOcclusionSolver } from '../../audio/FtAudioOcclusionAndReverb.js';
import { createFtImpactSurfaceAudioBridge } from '../../audio/FtImpactSurfaceAudioBridge.js';
import { createFtAiWorkerBatchScheduler } from '../../ai/FtAiWorkerBatchScheduler.js';
import { createFtAudioPerceptionBridge } from '../../ai/FtAudioPerceptionBridge.js';
import { createFtWorldPartitionStreamer } from '../../world/FtWorldPartitionStreamer.js';
import { createFtRuntimeObjectPool, FT_POOL_OVERFLOW_POLICIES } from '../../world/FtRuntimeObjectPool.js';
import { createFtSequencerPlayer, FT_SEQUENCER_PLAY_STATES } from '../../world/sequencer/index.js';
import { createFtCpuGpuFlameGraphExporter, FT_FLAME_CPU_THREADS } from '../../profiler/FtCpuGpuFlameGraphExporter.js';
import {
  V1170_BLEND_1D_SAMPLES, V1170_BLEND_2D_SAMPLES, createV1170InitialGuardSpecs,
  createV1170IntroSequence, createV1170LevelColliders, raycastV1170AcousticWall, resolveV1170SurfaceMaterial,
} from './V1170CapstoneLevelData.js';
import {
  V1170_STATE_SCHEMA, buildV1170ReadOnlySnapshot, captureV1170PieState, restoreV1170PieState,
} from './V1170SnapshotAndPieSerializer.js';
import { createV1170GameplaySystemsConvergence } from './V1170GameplaySystemsConvergence.js';

export { V1170_STATE_SCHEMA };

/** 创建 v1170 全栈示范单关玩法内核：实战贯通 KCC/动画/材质声学/AI穿墙警戒/世界分区/零GC池/Sequencer/火焰图/GAS/存档/对话任务/三语与 PIE 回滚。 */
export function createV1170FullEngineGameplayKernel({ autoPlayIntro = true, cellSizeM = 24, defaultLocale = 'zh-CN' } = {}) {
  const state = {
    simTimeSec: 0, frameIndex: 0, disposed: false,
    heroYawRad: Math.PI, heroHp: 100, heroMaxHp: 100, heroVelY: 0, attackCooldown: 0, attackTimer: 0,
    lastSpeedMps: 0, lastSurfaceId: 'sand', lastNotifyNames: [], footstepsPlayed: 0, impactsPlayed: 0, critCounter: 0,
    lastBlend1D: null, lastBlend2D: null,
  };
  const clockMs = () => state.simTimeSec * 1000;

  // 1) 物理：KCC + 32x32 碰撞矩阵 + 8 类物理材质库
  const collisionMatrix = createFtCollisionLayerMatrix({ preset: 'standard_action' });
  const materialLibrary = createFtPhysicsMaterialLibrary();
  const kcc = createFtKinematicCharacterController({
    position: [0, 0.02, 0], maxSlopeDeg: 48, stepHeight: 0.42, collideFn: createKccSweepFromColliders(createV1170LevelColliders()),
  });

  // 2) 动画：1D/2D BlendTree + 上半身攻击蒙版 + 脚步 AnimNotify 轨
  const blend1D = createFtBlendTree1D({ samples: V1170_BLEND_1D_SAMPLES, syncGroup: true });
  const blend2D = createFtBlendTree2D({ samples: V1170_BLEND_2D_SAMPLES, syncGroup: true });
  state.lastBlend1D = blend1D.evaluate(0, 0);
  state.lastBlend2D = blend2D.evaluate(0, 0, 0);
  const upperBodyMask = createFtAnimLayerMask({
    boneNames: ['Hips', 'Spine1', 'Spine2', 'Head', 'Arm_L', 'Arm_R'],
    parentIndices: [-1, 0, 1, 2, 2, 2], branchWeights: { Spine1: 1.0 },
  });
  const locomotionNotifies = createFtAnimNotifyTrack({
    notifies: [{ id: 'step_l', name: 'footstep_l', time: 0.24 }, { id: 'step_r', name: 'footstep_r', time: 0.74 }],
  });

  // 3) 音频 + 穿墙遮挡 + 材质声学桥 + AI 群集与听觉警戒
  const soundCues = createFtSoundCueLibrary({ nowMs: clockMs, rng: () => 0.45 });
  for (const tag of ['concrete', 'sand', 'metal', 'mud', 'water', 'flesh']) {
    soundCues.registerCue(`footstep_${tag}`, { variants: [`fs_${tag}_1`, `fs_${tag}_2`], cooldownMs: 0, maxVoices: 8 });
    soundCues.registerCue(`impact_${tag}`, { variants: [`imp_${tag}_1`, `imp_${tag}_2`], cooldownMs: 0, maxVoices: 8 });
  }
  const spatialAudio = createSpatialAudioEngine({ maxActiveVoices: 16 });
  const audioPool = new FtAudioSourceSoaPool({ initialCapacity: 32 });
  const occlusionSolver = new FtAudioOcclusionSolver({ raycastFn: raycastV1170AcousticWall, raycastIntervalSec: 0 });
  const aiPerception = createFtAudioPerceptionBridge({ occlusionSolver, suspiciousThreshold: 0.28, alertThreshold: 0.72, awarenessDecayPerSec: 0.08 });
  const surfaceAudioBridge = createFtImpactSurfaceAudioBridge({
    materialLibrary, soundCueLibrary: soundCues, spatialAudioEngine: spatialAudio, audioSourcePool: audioPool,
    aiPerceptionBridge: aiPerception, nowMs: clockMs, cooldownMs: 45, aiAlertMinImpulse: 0.8,
  });

  const crowd = createFtAiWorkerBatchScheduler({ maxAgents: 32, chunkSize: 16 });
  const guards = createV1170InitialGuardSpecs().map((spec) => {
    const slot = crowd.spawnAgent({ x: spec.x, z: spec.z, radius: 0.45, maxSpeed: 3.4, goalX: spec.goalX, goalZ: spec.goalZ });
    aiPerception.registerListener({ id: spec.id, position: [spec.x, spec.y, spec.z], hearingRangeMeters: spec.hearingRangeMeters });
    return { ...spec, slot, spawnX: spec.x, spawnZ: spec.z };
  });

  // 4) 世界分区流式 + 弹道/3D 暴击飘字零 GC 对象池 + 开场 Sequencer + 火焰图
  const worldPartition = createFtWorldPartitionStreamer({
    cellSizeM, loadRadiusCells: 1, unloadRadiusCells: 2, maxActivationsPerFrame: 4, maxUnloadsPerFrame: 4,
    loadCell: (desc) => ({ key: desc.key, propsCount: 12 }),
  });
  const activeProjectiles = [];
  const projectilePool = createFtRuntimeObjectPool({
    name: 'v1170_projectiles', initialCapacity: 12, maxCapacity: 32, overflowPolicy: FT_POOL_OVERFLOW_POLICIES.RECYCLE_OLDEST,
    create: (seq) => ({ id: `proj_${seq}`, active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ttl: 0, damage: 28 }),
    reset: (p) => { p.active = false; p.ttl = 0; },
  });
  const activeFloatingTexts = [];
  const floatingTextPool = createFtRuntimeObjectPool({
    name: 'v1170_floating_texts', initialCapacity: 16, maxCapacity: 48, overflowPolicy: FT_POOL_OVERFLOW_POLICIES.RECYCLE_OLDEST,
    create: (seq) => ({ id: `ft_${seq}`, text: '', value: 0, isCrit: false, x: 0, y: 0, z: 0, ageSec: 0, ttlSec: 1.2 }),
    reset: (f) => { f.text = ''; f.value = 0; f.isCrit = false; f.ageSec = 0; },
  });

  const sequencer = createFtSequencerPlayer(createV1170IntroSequence());
  if (autoPlayIntro) sequencer.play();
  const flameGraph = createFtCpuGpuFlameGraphExporter({ capacity: 1024 });
  const gameplaySystems = createV1170GameplaySystemsConvergence({
    defaultLocale, clockMs,
    onAbilityFired: (abilityId) => {
      kcc.getPositionInto(posTmp);
      if (abilityId === 'scorch_burst') spawnFloatingText(posTmp[0], posTmp[1] + 2.0, posTmp[2], 48, true);
    },
  });
  const posTmp = [0, 0, 0], agentTmp = {};

  const ctx = {
    state, kcc, collisionMatrix, materialLibrary, blend1D, blend2D, upperBodyMask,
    spatialAudio, audioPool, aiPerception, surfaceAudioBridge, crowd, guards,
    worldPartition, activeProjectiles, projectilePool, activeFloatingTexts, floatingTextPool,
    sequencer, flameGraph, gameplaySystems, posTmp,
  };

  function spawnFloatingText(x, y, z, value, isCrit) {
    const item = floatingTextPool.acquire();
    if (!item) return;
    item.x = x; item.y = y; item.z = z; item.value = value; item.isCrit = Boolean(isCrit);
    item.text = isCrit ? `CRIT ${value}!` : `-${value}`; item.ageSec = 0; item.ttlSec = 1.2;
    activeFloatingTexts.push(item);
  }

  function spawnHeroProjectile() {
    const p = projectilePool.acquire();
    if (!p) return;
    kcc.getPositionInto(posTmp);
    const fx = Math.sin(state.heroYawRad), fz = Math.cos(state.heroYawRad);
    p.active = true; p.x = posTmp[0] + fx * 0.6; p.y = posTmp[1] + 1.1; p.z = posTmp[2] + fz * 0.6;
    p.vx = fx * 22.0; p.vy = 0; p.vz = fz * 22.0; p.ttl = 1.4; p.damage = 34;
    activeProjectiles.push(p);
  }

  function step(dtSec = 1 / 60, input = {}) {
    if (state.disposed) return buildV1170ReadOnlySnapshot(ctx);
    const dt = clampScalar(sanitizeFinite(dtSec, 1 / 60), 1 / 240, 0.05);
    state.frameIndex += 1; state.simTimeSec += dt;
    flameGraph.beginFrame(state.frameIndex);

    flameGraph.beginCpuScope('Sequencer', 'world', FT_FLAME_CPU_THREADS.SCENE_UPDATE);
    if (input.skipIntro) sequencer.jumpToSkipPoint('skip_intro');
    if (input.sequencerScrubSec !== undefined && Number.isFinite(Number(input.sequencerScrubSec))) sequencer.seek(Number(input.sequencerScrubSec));
    else if (sequencer.getPlayState() === FT_SEQUENCER_PLAY_STATES.PLAYING) sequencer.update(dt);
    flameGraph.endCpuScope();

    flameGraph.beginCpuScope('Physics.KCC', 'physics', FT_FLAME_CPU_THREADS.PHYSICS);
    if (input.applyStunSec > 0) gameplaySystems.applyStun(input.applyStunSec);
    if (input.dash) gameplaySystems.activateAbility('dash_surge');
    if (input.castScorch) gameplaySystems.activateAbility('scorch_burst');
    if (typeof input.castAbility === 'string') gameplaySystems.activateAbility(input.castAbility);
    gameplaySystems.step(dt);
    state.heroHp = Math.round(gameplaySystems.gas.getAttributeValue('HP') ?? state.heroHp);
    const gasMoveSpeed = gameplaySystems.gas.getAttributeValue('MoveSpeed') ?? 7.0;
    const mx = sanitizeFinite(input.moveX, 0), mz = sanitizeFinite(input.moveZ, 0), moveLen = Math.hypot(mx, mz);
    const targetSpeed = moveLen > 1e-4 ? (input.sprint ? gasMoveSpeed : Math.min(4.2, gasMoveSpeed)) : 0;
    const vx = moveLen > 1e-4 ? (mx / moveLen) * targetSpeed : 0;
    const vz = moveLen > 1e-4 ? (mz / moveLen) * targetSpeed : 0;
    if (moveLen > 1e-4) state.heroYawRad = Math.atan2(vx, vz);
    state.heroVelY = kcc.getGroundState().isGrounded ? (input.jump ? 6.4 : -2.0) : Math.max(-24, state.heroVelY - 24 * dt);
    kcc.moveAndSlide([vx, state.heroVelY, vz], dt);
    kcc.getPositionInto(posTmp);
    state.lastSpeedMps = Math.hypot(vx, vz);
    state.lastSurfaceId = resolveV1170SurfaceMaterial(posTmp[0], posTmp[2]);
    spatialAudio.setListenerPose({ x: posTmp[0], y: posTmp[1] + 1.6, z: posTmp[2], forwardX: Math.sin(state.heroYawRad), forwardZ: Math.cos(state.heroYawRad) });
    flameGraph.endCpuScope();

    flameGraph.beginCpuScope('Animation.BlendTree', 'animation', FT_FLAME_CPU_THREADS.ANIMATION);
    const prevPhase = blend1D.getSyncPhase();
    state.lastBlend1D = blend1D.evaluate(state.lastSpeedMps, dt);
    state.lastBlend2D = blend2D.evaluate(moveLen > 1e-4 ? mx / moveLen : 0, moveLen > 1e-4 ? -mz / moveLen : 0, dt);
    state.lastNotifyNames = [];
    if (state.lastSpeedMps > 0.6 && kcc.getGroundState().isGrounded) {
      state.lastNotifyNames = locomotionNotifies.evaluate(prevPhase, state.lastBlend1D.syncPhase, {
        looping: true, dt,
        onNotify: () => {
          const r = surfaceAudioBridge.handleFootstepEvent({ surface: state.lastSurfaceId, speedMetersPerSec: state.lastSpeedMps, isRunning: Boolean(input.sprint), worldPos: posTmp, actorId: 'hero' });
          if (r.played) state.footstepsPlayed += 1;
        },
      }).triggeredNames;
    }
    state.attackCooldown = Math.max(0, state.attackCooldown - dt);
    state.attackTimer = Math.max(0, state.attackTimer - dt);
    if ((input.attack || input.fireProjectile) && state.attackCooldown <= 0) {
      state.attackCooldown = 0.28; state.attackTimer = 0.32;
      spawnHeroProjectile();
      const hitRes = surfaceAudioBridge.handleImpactEvent({ surfaceA: 'metal', surfaceB: state.lastSurfaceId, impulse: 14.5, worldPos: posTmp, sourceId: `hero_atk_${state.frameIndex}` });
      if (hitRes.played) state.impactsPlayed += 1;
    }
    flameGraph.endCpuScope();

    flameGraph.beginCpuScope('AI.CrowdAndCombat', 'ai', FT_FLAME_CPU_THREADS.AI);
    const canHitEnemy = collisionMatrix.shouldCollide('Projectile', 'Enemy');
    for (let i = activeProjectiles.length - 1; i >= 0; i -= 1) {
      const p = activeProjectiles[i];
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.ttl -= dt;
      let hit = p.ttl <= 0;
      if (!hit && canHitEnemy) {
        for (const g of guards) {
          if (g.hp <= 0) continue;
          const st = crowd.getAgentState(g.slot, agentTmp);
          if (st && Math.hypot(p.x - st.x, p.z - st.z) <= 1.25) {
            state.critCounter += 1;
            const isCrit = state.critCounter % 2 === 1;
            const dmg = isCrit ? Math.round(p.damage * 1.75) : p.damage;
            g.hp = Math.max(0, g.hp - dmg);
            gameplaySystems.notifyCombatProgress();
            spawnFloatingText(st.x, 2.1, st.z, dmg, isCrit);
            if (surfaceAudioBridge.handleImpactEvent({ surfaceA: 'metal', surfaceB: 'flesh', impulse: 16.0, worldPos: [st.x, 1.1, st.z], sourceId: `hit_${g.id}_${state.frameIndex}` }).played) state.impactsPlayed += 1;
            hit = true; break;
          }
        }
      }
      if (hit) { activeProjectiles.splice(i, 1); projectilePool.release(p); }
    }
    for (let i = activeFloatingTexts.length - 1; i >= 0; i -= 1) {
      const f = activeFloatingTexts[i];
      f.ageSec += dt; f.y += 1.1 * dt;
      if (f.ageSec >= f.ttlSec) { activeFloatingTexts.splice(i, 1); floatingTextPool.release(f); }
    }
    crowd.stepSync(dt);
    for (const g of guards) {
      const st = crowd.getAgentState(g.slot, agentTmp);
      if (st) { g.x = st.x; g.z = st.z; aiPerception.updateListenerPosition(g.id, [st.x, g.y, st.z]); }
    }
    aiPerception.stepDecay(dt);
    if (aiPerception.getAlertDistribution().Alerted > 0 || aiPerception.getAlertDistribution().Suspicious > 0) gameplaySystems.notifyCombatProgress();
    spatialAudio.update(dt);
    flameGraph.endCpuScope();

    flameGraph.beginCpuScope('WorldPartition.Stream', 'world', FT_FLAME_CPU_THREADS.SCENE_UPDATE);
    worldPartition.update({ position: posTmp, velocity: [vx, 0, vz] });
    flameGraph.endCpuScope();
    return buildV1170ReadOnlySnapshot(ctx);
  }

  function dispose() {
    if (state.disposed) return;
    state.disposed = true;
    while (activeProjectiles.length > 0) projectilePool.release(activeProjectiles.pop());
    while (activeFloatingTexts.length > 0) floatingTextPool.release(activeFloatingTexts.pop());
    projectilePool.dispose(); floatingTextPool.dispose(); worldPartition.dispose(); sequencer.dispose();
    crowd.dispose(); surfaceAudioBridge.dispose(); aiPerception.dispose(); audioPool.dispose();
    soundCues.dispose(); spatialAudio.dispose(); flameGraph.dispose(); gameplaySystems.dispose();
  }

  async function saveGameSlot(slotId = 'slot_1', meta = {}) {
    const res = await gameplaySystems.saveSlots.saveSlot(slotId, { locale: gameplaySystems.localization.getLocale(), kernelState: captureV1170PieState(ctx) }, { chapter: meta.chapter || 'v1170 峡谷哨站', playTimeSec: state.simTimeSec, label: meta.label || '' });
    gameplaySystems.setLastSaveResult(res);
    return res;
  }

  async function loadGameSlot(slotId = 'slot_1') {
    const res = await gameplaySystems.saveSlots.loadSlot(slotId);
    if (res.ok && res.data?.kernelState) restoreV1170PieState(ctx, res.data.kernelState, { restoreStorage: false });
    else if (res.ok && res.data?.locale) gameplaySystems.localization.setLocale(res.data.locale);
    gameplaySystems.setLastLoadResult(res);
    return res;
  }

  return {
    step, getSnapshot: () => buildV1170ReadOnlySnapshot(ctx),
    captureStateSnapshot: () => captureV1170PieState(ctx), restoreStateSnapshot: (snap) => restoreV1170PieState(ctx, snap),
    dispose, seekSequencer: (t) => sequencer.seek(t), skipIntro: () => sequencer.jumpToSkipPoint('skip_intro'),
    replayIntro: () => { sequencer.stop(); sequencer.play(); }, exportFlameGraphJson: (opts) => flameGraph.exportChromeTraceJson(opts),
    getCollisionMatrix: () => collisionMatrix, getMaterialLibrary: () => materialLibrary,
    activateAbility: (id, extra) => gameplaySystems.activateAbility(id, extra), applyStun: (sec) => gameplaySystems.applyStun(sec),
    startDialogue: (id = 'dlg_outpost_elder') => gameplaySystems.questDialogue.startDialogue(id),
    selectDialogueChoice: (choiceId) => gameplaySystems.questDialogue.selectDialogueChoice(choiceId),
    setLocale: (loc) => gameplaySystems.localization.setLocale(loc), getLocale: () => gameplaySystems.localization.getLocale(),
    translate: (key, params, opts) => gameplaySystems.localization.t(key, params, opts),
    saveGameSlot, loadGameSlot, corruptGameSlotForTest: (slotId, mode) => gameplaySystems.corruptSlotPrimary(slotId, mode),
    injectLegacyV1Save: (slotId, payload) => gameplaySystems.injectLegacyV1Save(slotId, payload),
    listSaveSlots: () => gameplaySystems.saveSlots.listSlotHeaders(),
    getGasSystem: () => gameplaySystems.gas, getQuestDialogueGraph: () => gameplaySystems.questDialogue,
    getLocalizationTable: () => gameplaySystems.localization, getSaveSlotManager: () => gameplaySystems.saveSlots,
    isDisposed: () => state.disposed,
  };
}
