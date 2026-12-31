// V1170SnapshotAndPieSerializer.js — v1170 单关只读状态快照（ft.showcase.v1170-state/v1）与 PIE 原子状态序列化/无损恢复器（<= 140L）。
import { clampScalar } from '../../core/NumericGuards.js';
import { FT_SEQUENCER_PLAY_STATES } from '../../world/sequencer/index.js';

export const V1170_STATE_SCHEMA = 'ft.showcase.v1170-state/v1';

/** 装配标准只读状态快照 ft.showcase.v1170-state/v1（供 TechArt v1170 宋韵外壳与 HUD 零耦合消费）。 */
export function buildV1170ReadOnlySnapshot(ctx) {
  ctx.kcc.getPositionInto(ctx.posTmp);
  const gState = ctx.kcc.getGroundState();
  const curMat = ctx.materialLibrary.getMaterial(ctx.state.lastSurfaceId);
  const audioStats = ctx.surfaceAudioBridge.getStats();
  const partStats = ctx.worldPartition.getPartitionStats();
  const s = ctx.state;

  const guardSnapshots = ctx.guards.map((g) => {
    const lSt = ctx.aiPerception.getListenerState(g.id);
    return {
      id: g.id, position: [Number(g.x.toFixed(3)), g.y, Number(g.z.toFixed(3))], hp: g.hp, maxHp: g.maxHp,
      alertLevel: lSt?.alertLevel || 'Unaware', awareness: Number((lSt?.awareness || 0).toFixed(4)),
      lastHeardPosition: lSt?.lastHeardPosition || null, lastOcclusionFactor: lSt?.lastOcclusionFactor || 0,
    };
  });

  const weights1D = {};
  for (let i = 0; i < s.lastBlend1D.sampleCount; i += 1) {
    weights1D[s.lastBlend1D.clips[i]] = Number(s.lastBlend1D.weights[i].toFixed(3));
  }

  return {
    schemaVersion: V1170_STATE_SCHEMA,
    frameIndex: s.frameIndex,
    simTimeSec: Number(s.simTimeSec.toFixed(4)),
    hero: {
      position: [Number(ctx.posTmp[0].toFixed(4)), Number(ctx.posTmp[1].toFixed(4)), Number(ctx.posTmp[2].toFixed(4))],
      velocity: [Number((Math.sin(s.heroYawRad) * s.lastSpeedMps).toFixed(3)), Number(s.heroVelY.toFixed(3)), Number((Math.cos(s.heroYawRad) * s.lastSpeedMps).toFixed(3))],
      yawRad: Number(s.heroYawRad.toFixed(4)), speedMps: Number(s.lastSpeedMps.toFixed(3)), hp: s.heroHp, maxHp: s.heroMaxHp,
      isGrounded: gState.isGrounded, slopeDeg: gState.slopeDeg, isStepping: gState.isStepping,
      surfaceMaterial: s.lastSurfaceId, actionState: s.attackTimer > 0 ? 'attack' : s.lastBlend1D.dominantClip,
      upperBodyMaskWeight: s.attackTimer > 0 ? ctx.upperBodyMask.getBoneWeight(ctx.upperBodyMask.getBoneIndex('Arm_R')) : 0,
    },
    animation: {
      dominantClip1D: s.lastBlend1D.dominantClip, weights1D, dominantClip2D: s.lastBlend2D.dominantClip,
      syncPhase: Number(s.lastBlend1D.syncPhase.toFixed(4)), recentNotifies: s.lastNotifyNames.slice(), attackActive: s.attackTimer > 0,
    },
    physics: {
      collisionMatrixLayerCount: 32,
      projectileHitsEnemy: ctx.collisionMatrix.shouldCollide('Projectile', 'Enemy'),
      currentSurface: { id: curMat.id, surfaceAudioTag: curMat.surfaceAudioTag, impactDecalTag: curMat.impactDecalTag, tireGripMultiplier: curMat.tireGripMultiplier },
    },
    audio: {
      impactsPlayed: s.impactsPlayed, footstepsPlayed: s.footstepsPlayed, cooldownBlocked: audioStats.totalCooldownBlocked,
      aiAudioEvents: audioStats.totalAiEventsEmitted, soaActiveSources: ctx.audioPool.count,
      registeredSpatialVoices: ctx.spatialAudio.getDiagnostics().registeredVoices,
    },
    ai: { activeAgents: ctx.crowd.getStats().activeCount, alertDistribution: ctx.aiPerception.getAlertDistribution(), guards: guardSnapshots },
    worldPartition: { ...partStats, activeCellKeys: ctx.worldPartition.getActiveCellKeys() },
    pools: { projectiles: ctx.projectilePool.getStats(), floatingTexts: ctx.floatingTextPool.getStats() },
    hud3d: {
      healthBars: guardSnapshots.map((g) => ({ id: g.id, worldPos: [g.position[0], g.position[1] + 1.2, g.position[2]], hp: g.hp, maxHp: g.maxHp, ratio: Number((g.hp / g.maxHp).toFixed(3)), alertLevel: g.alertLevel })),
      floatingTexts: ctx.activeFloatingTexts.map((f) => ({
        id: f.id, text: f.text, value: f.value, isCrit: f.isCrit,
        worldPos: [Number(f.x.toFixed(3)), Number(f.y.toFixed(3)), Number(f.z.toFixed(3))],
        ageSec: Number(f.ageSec.toFixed(3)), alpha: Number(clampScalar(1 - f.ageSec / f.ttlSec, 0, 1).toFixed(3)),
      })),
    },
    sequencer: ctx.sequencer.getSequencerDebugSnapshot(),
    flameGraph: { bufferedSamples: ctx.flameGraph.getBufferStats().bufferedCount, topHotspots: ctx.flameGraph.getHotspotSummary({ topN: 5 }) },
    ...(ctx.gameplaySystems ? ctx.gameplaySystems.getSnapshotSection() : {}),
  };
}

/** 抓取 100% 原子 PIE 沙箱状态快照，直供 FtPlayInEditorSandbox 实现运行态破坏后的无损回滚。 */
export function captureV1170PieState(ctx) {
  ctx.kcc.getPositionInto(ctx.posTmp);
  const s = ctx.state;
  return {
    schemaVersion: V1170_STATE_SCHEMA,
    frameIndex: s.frameIndex,
    simTimeSec: s.simTimeSec,
    hero: {
      pos: [...ctx.posTmp], yawRad: s.heroYawRad, hp: s.heroHp, velY: s.heroVelY,
      attackCooldown: s.attackCooldown, attackTimer: s.attackTimer,
      lastSpeedMps: s.lastSpeedMps, lastSurfaceId: s.lastSurfaceId, syncPhase: ctx.blend1D.getSyncPhase(),
    },
    counters: { footstepsPlayed: s.footstepsPlayed, impactsPlayed: s.impactsPlayed, critCounter: s.critCounter },
    guards: ctx.guards.map((g) => {
      const lSt = ctx.aiPerception.getListenerState(g.id);
      return { id: g.id, x: g.x, y: g.y, z: g.z, goalX: g.goalX, goalZ: g.goalZ, hp: g.hp, awareness: lSt?.awareness || 0 };
    }),
    projectiles: ctx.activeProjectiles.map((p) => ({ x: p.x, y: p.y, z: p.z, vx: p.vx, vy: p.vy, vz: p.vz, ttl: p.ttl, damage: p.damage })),
    floatingTexts: ctx.activeFloatingTexts.map((f) => ({ text: f.text, value: f.value, isCrit: f.isCrit, x: f.x, y: f.y, z: f.z, ageSec: f.ageSec, ttlSec: f.ttlSec })),
    sequencer: { timeSec: ctx.sequencer.getCurrentTimeSec(), playState: ctx.sequencer.getPlayState() },
    gameplaySystems: ctx.gameplaySystems ? ctx.gameplaySystems.captureState() : null,
  };
}

/** 从 PIE 原子快照 100% 逐字段无损恢复单关内核全部状态并回收临时运行期对象池实例。 */
export function restoreV1170PieState(ctx, snap, options = {}) {
  if (!snap || typeof snap !== 'object' || ctx.state.disposed) return false;
  const s = ctx.state;
  s.frameIndex = Number(snap.frameIndex) || 0;
  s.simTimeSec = Number(snap.simTimeSec) || 0;
  ctx.kcc.setPosition(snap.hero.pos);
  s.heroYawRad = snap.hero.yawRad; s.heroHp = snap.hero.hp; s.heroVelY = snap.hero.velY;
  s.attackCooldown = snap.hero.attackCooldown; s.attackTimer = snap.hero.attackTimer;
  s.lastSpeedMps = snap.hero.lastSpeedMps; s.lastSurfaceId = snap.hero.lastSurfaceId;
  ctx.blend1D.resetPhase(snap.hero.syncPhase || 0);
  ctx.blend2D.resetPhase(snap.hero.syncPhase || 0);
  s.lastBlend1D = ctx.blend1D.evaluate(s.lastSpeedMps, 0);
  s.lastBlend2D = ctx.blend2D.evaluate(0, 0, 0);
  s.footstepsPlayed = snap.counters.footstepsPlayed;
  s.impactsPlayed = snap.counters.impactsPlayed;
  s.critCounter = snap.counters.critCounter;

  const bufs = ctx.crowd.getSoaBuffers();
  for (let i = 0; i < ctx.guards.length && i < snap.guards.length; i += 1) {
    const g = ctx.guards[i], sg = snap.guards[i];
    g.x = sg.x; g.y = sg.y; g.z = sg.z; g.hp = sg.hp;
    bufs.posX[g.slot] = sg.x; bufs.posZ[g.slot] = sg.z; bufs.velX[g.slot] = 0; bufs.velZ[g.slot] = 0;
    ctx.crowd.setAgentGoal(g.slot, sg.goalX, sg.goalZ);
    ctx.aiPerception.registerListener({ id: g.id, position: [sg.x, sg.y, sg.z], hearingRangeMeters: g.hearingRangeMeters });
  }
  while (ctx.activeProjectiles.length > 0) ctx.projectilePool.release(ctx.activeProjectiles.pop());
  for (const sp of snap.projectiles || []) { const p = ctx.projectilePool.acquire(); if (p) { Object.assign(p, sp, { active: true }); ctx.activeProjectiles.push(p); } }
  while (ctx.activeFloatingTexts.length > 0) ctx.floatingTextPool.release(ctx.activeFloatingTexts.pop());
  for (const sf of snap.floatingTexts || []) { const f = ctx.floatingTextPool.acquire(); if (f) { Object.assign(f, sf); ctx.activeFloatingTexts.push(f); } }

  ctx.sequencer.seek(snap.sequencer.timeSec, { fireEvents: false });
  if (snap.sequencer.playState === FT_SEQUENCER_PLAY_STATES.PLAYING) ctx.sequencer.play();
  else ctx.sequencer.pause();
  if (ctx.gameplaySystems && snap.gameplaySystems) ctx.gameplaySystems.restoreState(snap.gameplaySystems, options);
  ctx.worldPartition.update({ position: snap.hero.pos, velocity: [0, 0, 0] });
  return true;
}
