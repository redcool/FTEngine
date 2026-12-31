// FtImpactSurfaceAudioBridge.js — 物理撞击/脚步声学自动联动桥接器（严守 L2 零兄弟静态导入 · DI 注入 · <= 200L）。
// 职责：冲量->音量/低通截止频率/音高映射 + 空间/表面防机关枪爆音冷却 + DI 驱动 3D 音频与 AI 听觉警戒。

import { clampScalar, sanitizeFinite } from '../core/NumericGuards.js';

const DEFAULT_SURFACE_ACOUSTICS = Object.freeze({
  concrete: Object.freeze({ hardness: 0.86, baseToneHz: 210,  audioTag: 'surface_concrete', decalTag: 'decal_concrete_chip' }),
  sand:     Object.freeze({ hardness: 0.22, baseToneHz: 115,  audioTag: 'surface_sand',     decalTag: 'decal_sand_crater' }),
  metal:    Object.freeze({ hardness: 0.95, baseToneHz: 620,  audioTag: 'surface_metal',    decalTag: 'decal_metal_dent' }),
  wood:     Object.freeze({ hardness: 0.62, baseToneHz: 280,  audioTag: 'surface_wood',     decalTag: 'decal_wood_splinter' }),
  mud:      Object.freeze({ hardness: 0.14, baseToneHz: 95,   audioTag: 'surface_mud',      decalTag: 'decal_mud_splash' }),
  glass:    Object.freeze({ hardness: 0.96, baseToneHz: 1280, audioTag: 'surface_glass',    decalTag: 'decal_glass_shatter' }),
  flesh:    Object.freeze({ hardness: 0.28, baseToneHz: 130,  audioTag: 'surface_flesh',    decalTag: 'decal_flesh_hit' }),
  water:    Object.freeze({ hardness: 0.18, baseToneHz: 185,  audioTag: 'surface_water',    decalTag: 'decal_water_ripple' }),
});

function readWorldPos(raw) {
  if (Array.isArray(raw) || ArrayBuffer.isView(raw)) {
    return [sanitizeFinite(raw[0], 0), sanitizeFinite(raw[1], 0), sanitizeFinite(raw[2], 0)];
  }
  return [sanitizeFinite(raw?.x, 0), sanitizeFinite(raw?.y, 0), sanitizeFinite(raw?.z, 0)];
}

function normalizeSurfaceKey(raw) {
  const rawId = typeof raw === 'object' && raw ? (raw.id || raw.surfaceAudioTag || 'concrete') : raw;
  return String(rawId || 'concrete').trim().toLowerCase().replace(/^surface_/, '') || 'concrete';
}

/** 根据冲量与双表面声学硬度计算音量、低通截止频率、音高与等效 AI 听觉声压级。 */
export function computeImpactAcousticParams({
  impulse = 1.0, combinedHardness = 0.6, minImpulse = 0.35, maxImpulse = 25.0, eventType = 'impact',
} = {}) {
  const safeImpulse = Math.max(0, sanitizeFinite(impulse, 0));
  const safeMin = Math.max(0.01, sanitizeFinite(minImpulse, 0.35));
  const safeMax = Math.max(safeMin + 0.1, sanitizeFinite(maxImpulse, 25.0));
  const hardness = clampScalar(sanitizeFinite(combinedHardness, 0.6), 0, 1);
  const norm = clampScalar((safeImpulse - safeMin) / (safeMax - safeMin), 0, 1);
  const curve = Math.pow(norm, 0.72);
  const volume = Number(clampScalar(0.12 + curve * 0.88, 0, 1).toFixed(4));
  // 软材质（泥/沙/水）低通卷降更早，硬材质（金属/玻璃/混凝土）随撞击力度打开高频明亮度
  const minCutoff = 850 + hardness * 2400;
  const maxCutoff = 4200 + hardness * 14300;
  const lowpassHz = Math.round(minCutoff + (maxCutoff - minCutoff) * (0.25 + 0.75 * curve));
  const pitch = Number(clampScalar(0.86 + hardness * 0.18 + norm * 0.16, 0.75, 1.32).toFixed(4));
  const loudnessDb = Number(((eventType === 'footstep' ? 50 : 58) + curve * (eventType === 'footstep' ? 24 : 46) + hardness * 5).toFixed(2));
  const aiRadiusMeters = Number(clampScalar(8 + curve * 36 + hardness * 8, 6, 60).toFixed(2));
  return { normImpulse: Number(norm.toFixed(4)), volume, lowpassHz, pitch, loudnessDb, aiRadiusMeters };
}

export function createFtImpactSurfaceAudioBridge({
  materialLibrary = null, soundCueLibrary = null, spatialAudioEngine = null, audioSourcePool = null,
  aiPerceptionBridge = null, nowMs = null, cooldownMs = 55, spatialCellMeters = 1.25,
  minImpulse = 0.35, maxImpulse = 25.0, aiAlertMinImpulse = 1.1, maxCooldownEntries = 256,
} = {}) {
  const clockFn = typeof nowMs === 'function' ? nowMs : () => Date.now();
  const minCooldownMs = Math.max(0, sanitizeFinite(cooldownMs, 55));
  const cellSize = Math.max(0.1, sanitizeFinite(spatialCellMeters, 1.25));
  const impulseFloor = Math.max(0.01, sanitizeFinite(minImpulse, 0.35));
  const impulseCeil = Math.max(impulseFloor + 0.1, sanitizeFinite(maxImpulse, 25.0));
  const aiMinImpulse = Math.max(0, sanitizeFinite(aiAlertMinImpulse, 1.1));
  const cooldownCap = Math.max(16, Math.trunc(sanitizeFinite(maxCooldownEntries, 256)));

  const cooldownByBucket = new Map();
  const reusablePairSlot = {};
  let eventSeq = 1, totalReceived = 0, totalPlayed = 0, totalCooldownBlocked = 0, totalBelowThreshold = 0, totalAiEventsEmitted = 0;
  let disposed = false;

  function resolveSurfacePair(surfaceA, surfaceB) {
    const keyA = normalizeSurfaceKey(surfaceA);
    const keyB = normalizeSurfaceKey(surfaceB ?? surfaceA);
    if (materialLibrary && typeof materialLibrary.resolvePairInteraction === 'function') {
      const pair = materialLibrary.resolvePairInteraction(keyA, keyB, reusablePairSlot);
      const fbB = DEFAULT_SURFACE_ACOUSTICS[keyB] || DEFAULT_SURFACE_ACOUSTICS.concrete;
      return {
        keyA: pair.materialIdA, keyB: pair.materialIdB, hardness: sanitizeFinite(pair.combinedAcousticHardness, fbB.hardness),
        surfaceTagA: pair.secondarySurfaceAudioTag, surfaceTagB: pair.primarySurfaceAudioTag,
        impactDecalTag: pair.impactDecalTag, baseToneHz: fbB.baseToneHz,
      };
    }
    const infoA = DEFAULT_SURFACE_ACOUSTICS[keyA] || DEFAULT_SURFACE_ACOUSTICS.concrete;
    const infoB = DEFAULT_SURFACE_ACOUSTICS[keyB] || DEFAULT_SURFACE_ACOUSTICS.concrete;
    return {
      keyA, keyB, hardness: (infoA.hardness + infoB.hardness) * 0.5,
      surfaceTagA: infoA.audioTag, surfaceTagB: infoB.audioTag, impactDecalTag: infoB.decalTag, baseToneHz: infoB.baseToneHz,
    };
  }

  function resolveCueId(eventType, keyA, keyB) {
    const candidates = eventType === 'footstep'
      ? [`footstep_${keyB}`, 'footstep_default']
      : [`impact_${keyA}_${keyB}`, `impact_${keyB}_${keyA}`, `impact_${keyB}`, 'impact_default'];
    if (soundCueLibrary && typeof soundCueLibrary.hasCue === 'function') {
      for (let i = 0; i < candidates.length; i += 1) if (soundCueLibrary.hasCue(candidates[i])) return candidates[i];
    }
    return candidates[eventType === 'footstep' ? 0 : 2];
  }

  function pruneCooldowns(now = clockFn()) {
    let pruned = 0;
    for (const [key, ts] of cooldownByBucket.entries()) {
      if (now - ts >= minCooldownMs * 2) { cooldownByBucket.delete(key); pruned += 1; }
    }
    return pruned;
  }

  function handleImpactEvent({
    surfaceA = 'concrete', surfaceB = null, impulse = 0, worldPos = [0, 0, 0],
    sourceId = null, eventType = 'impact', nowMs: explicitNowMs = null, bypassCooldown = false,
  } = {}) {
    if (disposed) return { played: false, reason: 'disposed' };
    totalReceived += 1;
    const safeImpulse = Math.max(0, sanitizeFinite(impulse, 0));
    if (safeImpulse < impulseFloor) { totalBelowThreshold += 1; return { played: false, reason: 'below_threshold', impulse: safeImpulse }; }

    const pos = readWorldPos(worldPos);
    const pair = resolveSurfacePair(surfaceA, surfaceB);
    const now = explicitNowMs !== null && explicitNowMs !== undefined && Number.isFinite(Number(explicitNowMs)) ? Number(explicitNowMs) : clockFn();
    const cellKey = `${eventType}:${pair.keyA}:${pair.keyB}:${Math.floor(pos[0] / cellSize)},${Math.floor(pos[1] / cellSize)},${Math.floor(pos[2] / cellSize)}`;

    if (!bypassCooldown && minCooldownMs > 0) {
      const prevTs = cooldownByBucket.get(cellKey);
      if (prevTs !== undefined && now - prevTs < minCooldownMs) {
        totalCooldownBlocked += 1;
        return { played: false, reason: 'cooldown', remainingCooldownMs: Math.max(0, minCooldownMs - (now - prevTs)), cueId: resolveCueId(eventType, pair.keyA, pair.keyB) };
      }
    }
    if (cooldownByBucket.size >= cooldownCap) pruneCooldowns(now);
    cooldownByBucket.set(cellKey, now);

    const acoustic = computeImpactAcousticParams({
      impulse: safeImpulse, combinedHardness: pair.hardness, minImpulse: impulseFloor, maxImpulse: impulseCeil, eventType,
    });
    const cueId = resolveCueId(eventType, pair.keyA, pair.keyB);
    const resolvedSourceId = String(sourceId || `${eventType}_${eventSeq++}`);

    let cueRes = null;
    if (soundCueLibrary && typeof soundCueLibrary.trigger === 'function' && soundCueLibrary.hasCue?.(cueId)) {
      cueRes = soundCueLibrary.trigger(cueId, { gainScale: acoustic.volume, pitchScale: acoustic.pitch, nowMs: now });
      if (cueRes && !cueRes.played) { totalCooldownBlocked += 1; return { played: false, reason: cueRes.reason || 'cue_blocked', cueId }; }
    }

    const finalVolume = cueRes ? clampScalar(cueRes.volume, 0, 2) : acoustic.volume;
    const finalPitch = cueRes ? clampScalar(cueRes.pitch, 0.25, 4) : acoustic.pitch;
    let spatialVoiceId = null;
    if (spatialAudioEngine && typeof spatialAudioEngine.playSpatialVoice === 'function') {
      const voice = spatialAudioEngine.playSpatialVoice({
        id: resolvedSourceId, x: pos[0], y: pos[1], z: pos[2], gain: finalVolume, pitch: finalPitch,
        priority: clampScalar(0.5 + acoustic.normImpulse, 0.5, 2.0), durationSeconds: 0.45,
        proceduralToneHz: clampScalar(pair.baseToneHz * finalPitch, 60, 2400),
      });
      spatialVoiceId = voice?.id || resolvedSourceId;
    }

    let soaEntityId = -1;
    if (audioSourcePool && typeof audioSourcePool.allocate === 'function') {
      const denseIdx = audioSourcePool.allocate({ position: pos, volume: finalVolume, pitch: finalPitch, lowpassHz: acoustic.lowpassHz, maxDist: acoustic.aiRadiusMeters });
      if (denseIdx >= 0 && typeof audioSourcePool.getEntityId === 'function') soaEntityId = audioSourcePool.getEntityId(denseIdx);
    }

    let aiNotified = false, aiReactionCount = 0;
    if (aiPerceptionBridge && typeof aiPerceptionBridge.emitAudioEvent === 'function' && (safeImpulse >= aiMinImpulse || eventType === 'footstep')) {
      const aiRes = aiPerceptionBridge.emitAudioEvent({
        sourceId: resolvedSourceId, category: eventType === 'footstep' ? 'footstep' : (pair.hardness >= 0.85 ? 'ricochet' : 'gunshot'),
        position: pos, loudnessDb: acoustic.loudnessDb, radiusMeters: acoustic.aiRadiusMeters,
      });
      aiNotified = Boolean(aiRes);
      aiReactionCount = Array.isArray(aiRes?.reactions) ? aiRes.reactions.length : 0;
      if (aiNotified) totalAiEventsEmitted += 1;
    }

    totalPlayed += 1;
    return {
      played: true, reason: 'ok', cueId, sourceId: resolvedSourceId, surfaceTagA: pair.surfaceTagA, surfaceTagB: pair.surfaceTagB,
      impactDecalTag: pair.impactDecalTag, volume: finalVolume, lowpassHz: acoustic.lowpassHz, pitch: finalPitch,
      loudnessDb: acoustic.loudnessDb, aiRadiusMeters: acoustic.aiRadiusMeters, voiceHandleId: cueRes?.voiceHandleId ?? null,
      spatialVoiceId, soaEntityId, aiNotified, aiReactionCount,
    };
  }

  function handleFootstepEvent({
    surface = 'concrete', speedMetersPerSec = 3.2, isRunning = false, isLanding = false,
    worldPos = [0, 0, 0], actorId = 'player', nowMs: explicitNowMs = null,
  } = {}) {
    const safeSpeed = Math.max(0.2, sanitizeFinite(speedMetersPerSec, 3.2));
    const equivalentImpulse = clampScalar(safeSpeed * (isRunning ? 0.85 : 0.45) + (isLanding ? 4.2 : 0), impulseFloor, impulseCeil);
    return handleImpactEvent({ surfaceA: 'flesh', surfaceB: surface, impulse: equivalentImpulse, worldPos, sourceId: `${actorId}_footstep`, eventType: 'footstep', nowMs: explicitNowMs });
  }

  return {
    handleImpactEvent, handleFootstepEvent, pruneCooldowns,
    getStats: () => ({ totalReceived, totalPlayed, totalCooldownBlocked, totalBelowThreshold, totalAiEventsEmitted, activeCooldownKeys: cooldownByBucket.size, disposed }),
    dispose() { disposed = true; cooldownByBucket.clear(); },
  };
}
