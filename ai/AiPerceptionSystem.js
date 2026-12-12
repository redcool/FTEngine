// AiPerceptionSystem.js — L2 AI 域多感官感知记忆系统（FTEngine v0.1.3.0 Stage R3B）。
// 圆桌 M-20261211-001 硬防呆：
//   1. 对外状态严格仅输出纯枚举 'unaware' | 'suspicious' | 'alert' | 'searching'，严禁硬编码黄色 UI 符号（视觉展示归 ui/world-overhead-ui）；
//   2. 原生支持 safeZoneGuard(x, z) 安全区边界拦截钩子，巡逻追击与 LKP 搜查严格止步于安全区（如钢骨村 r=42m 东门隔离墙）之外；
//   3. 零静态 import physics/，视线遮挡检测统一经 core/IPhysicsQueryContract.js 回调 DI 注入；
//   4. 原生支持浓雾视野削弱、枪声/手雷/0 伤重甲跳弹听觉传播与 ±100m 三连原点漂移 0.000000m 误差。

import { createPhysicsQueryContract } from '../core/IPhysicsQueryContract.js';
import {
  AI_DEBUG_PERCEPTION_STATE_CODES,
  AI_DEBUG_SOUND_CATEGORY_CODES,
} from '../core/AiDebugSnapshotContract.js';

export const AI_PERCEPTION_STATES = Object.freeze({
  UNAWARE: 'unaware',
  SUSPICIOUS: 'suspicious',
  ALERT: 'alert',
  SEARCHING: 'searching',
});

export const AI_SOUND_CATEGORIES = Object.freeze({
  FOOTSTEP: 'footstep',
  GUNSHOT: 'gunshot',
  GRENADE: 'grenade',
  RICOCHET_ZERO_DMG: 'ricochet_zero_dmg',
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 创建多感官感知与记忆系统（零 DOM、零物理静态依赖、零 UI 图标硬编码）。
 */
export function createAiPerceptionSystem({
  physicsQuery = null,
  safeZoneGuard = null,
  fogVisibilityResolver = null,
  defaultSightRangeMeters = 24.0,
  defaultFovRadians = (110 * Math.PI) / 180,
  defaultHearingRangeMeters = 28.0,
  suspiciousThreshold = 0.35,
  alertThreshold = 0.85,
  searchDurationSeconds = 5.0,
  suspicionDecayPerSec = 0.25,
} = {}) {
  const phys = createPhysicsQueryContract(physicsQuery);
  /** @type {Map<string, any>} */
  const agents = new Map();
  /** @type {Array<{ x: number, y: number, z: number, radiusMeters: number, loudness: number, category: string, sourceId: string }>} */
  const pendingSounds = [];

  let safeZoneBlockedCount = 0;
  let originShift = [0, 0, 0];
  let disposed = false;

  function registerAgent({
    id,
    x = 0,
    y = 0,
    z = 0,
    facingX = 0,
    facingZ = 1,
    sightRangeMeters = defaultSightRangeMeters,
    fovRadians = defaultFovRadians,
    hearingRangeMeters = defaultHearingRangeMeters,
  } = {}) {
    if (disposed) return null;
    const key = String(id || `ai_${agents.size + 1}`);
    const len = Math.hypot(facingX, facingZ) || 1;
    const rec = {
      id: key,
      x: sanitizeFinite(x, 0),
      y: sanitizeFinite(y, 0),
      z: sanitizeFinite(z, 0),
      facingX: sanitizeFinite(facingX, 0) / len,
      facingZ: sanitizeFinite(facingZ, 1) / len,
      sightRangeMeters: Math.max(1, sanitizeFinite(sightRangeMeters, defaultSightRangeMeters)),
      fovCosHalf: Math.cos(clamp(sanitizeFinite(fovRadians, defaultFovRadians), 0.2, Math.PI * 2) * 0.5),
      hearingRangeMeters: Math.max(1, sanitizeFinite(hearingRangeMeters, defaultHearingRangeMeters)),
      state: AI_PERCEPTION_STATES.UNAWARE,
      awareness: 0,
      lastKnownPosition: null,
      searchRemainingSec: 0,
      lastStimulusType: null,
      blockedBySafeZone: false,
    };
    agents.set(key, rec);
    return rec;
  }

  function unregisterAgent(id) {
    return agents.delete(String(id));
  }

  function updateAgentPose(id, { x, y, z, facingX, facingZ } = {}) {
    const rec = agents.get(String(id));
    if (!rec) return false;
    if (x !== undefined) rec.x = sanitizeFinite(x, rec.x);
    if (y !== undefined) rec.y = sanitizeFinite(y, rec.y);
    if (z !== undefined) rec.z = sanitizeFinite(z, rec.z);
    if (facingX !== undefined || facingZ !== undefined) {
      const fx = sanitizeFinite(facingX, rec.facingX);
      const fz = sanitizeFinite(facingZ, rec.facingZ);
      const len = Math.hypot(fx, fz) || 1;
      rec.facingX = fx / len;
      rec.facingZ = fz / len;
    }
    return true;
  }

  /**
   * 广播听觉波纹（枪声 / 手雷 / 0 伤重甲跳弹巨响 / 脚步声）。
   */
  function emitSoundEvent({
    x = 0,
    y = 0,
    z = 0,
    radiusMeters = 26,
    loudness = 1.0,
    category = AI_SOUND_CATEGORIES.GUNSHOT,
    sourceId = 'unknown',
  } = {}) {
    if (disposed) return;
    pendingSounds.push({
      x: sanitizeFinite(x, 0),
      y: sanitizeFinite(y, 0),
      z: sanitizeFinite(z, 0),
      radiusMeters: Math.max(1, sanitizeFinite(radiusMeters, 26)),
      loudness: clamp(sanitizeFinite(loudness, 1.0), 0.1, 3.0),
      category: String(category || AI_SOUND_CATEGORIES.GUNSHOT),
      sourceId: String(sourceId || 'unknown'),
    });
  }

  function isPointInSafeZone(x, z) {
    if (typeof safeZoneGuard !== 'function') return false;
    return Boolean(safeZoneGuard(x, z));
  }

  function resolveFogScale(x, z, explicitFogScale) {
    if (Number.isFinite(Number(explicitFogScale))) {
      return clamp(Number(explicitFogScale), 0.12, 1.0);
    }
    if (typeof fogVisibilityResolver === 'function') {
      return clamp(Number(fogVisibilityResolver(x, z)), 0.12, 1.0);
    }
    return 1.0;
  }

  /**
   * 步进所有已注册 AI 的视觉、听觉与 LKP 记忆状态机。
   */
  function update(deltaSeconds = 1 / 60, { targets = [], fogVisibilityScale = null } = {}) {
    if (disposed) return [];
    const dt = Math.max(0, Math.min(0.25, sanitizeFinite(deltaSeconds, 1 / 60)));
    const soundsThisStep = pendingSounds.splice(0, pendingSounds.length);
    const results = [];

    for (const rec of agents.values()) {
      rec.blockedBySafeZone = false;
      let sawTarget = false;
      let heardSound = false;
      let stimulusPos = null;
      let stimulusGain = 0;
      let stimulusKind = null;

      // 1. 视觉锥探测（受浓雾能见度系数削弱 + 经 L1 物理契约检测视线遮挡 + 安全区拦截）
      for (let t = 0; t < targets.length; t += 1) {
        const tgt = targets[t];
        if (!tgt) continue;
        const tx = sanitizeFinite(tgt.x ?? tgt[0], 0);
        const ty = sanitizeFinite(tgt.y ?? tgt[1], 1.2);
        const tz = sanitizeFinite(tgt.z ?? tgt[2], 0);

        // 安全区守卫：目标进入安全区（如钢骨村 r=42m 东门内）立即阻止索敌与追击
        if (isPointInSafeZone(tx, tz)) {
          rec.blockedBySafeZone = true;
          safeZoneBlockedCount += 1;
          continue;
        }

        const dx = tx - rec.x;
        const dz = tz - rec.z;
        const dist = Math.hypot(dx, dz);
        const fogScale = resolveFogScale(tx, tz, fogVisibilityScale);
        const effRange = rec.sightRangeMeters * fogScale;
        if (dist > effRange) continue;

        if (dist > 0.25) {
          const dot = (dx * rec.facingX + dz * rec.facingZ) / dist;
          if (dot < rec.fovCosHalf) continue;
        }

        const losClear = phys.hasLineOfSight([rec.x, rec.y + 1.5, rec.z], [tx, ty, tz]);
        if (!losClear) continue;

        const proximityFactor = 1.0 - (dist / Math.max(1, effRange)) * 0.55;
        const gain = (1.6 * proximityFactor * fogScale) * Math.max(dt, 1 / 60);
        if (gain > stimulusGain) {
          sawTarget = true;
          stimulusGain = gain;
          stimulusPos = { x: tx, y: ty, z: tz };
          stimulusKind = 'vision';
        }
      }

      // 2. 听觉波纹探测（枪声/手雷/0 伤重甲跳弹巨响，同样尊重安全区守卫）
      for (let s = 0; s < soundsThisStep.length; s += 1) {
        const snd = soundsThisStep[s];
        const dx = snd.x - rec.x;
        const dz = snd.z - rec.z;
        const dist = Math.hypot(dx, dz);
        const effHear = Math.min(rec.hearingRangeMeters, snd.radiusMeters);
        if (dist > effHear) continue;

        if (isPointInSafeZone(snd.x, snd.z)) {
          rec.blockedBySafeZone = true;
          safeZoneBlockedCount += 1;
          continue;
        }

        const atten = (1.0 - dist / Math.max(1, effHear)) * snd.loudness;
        const soundBoost = snd.category === AI_SOUND_CATEGORIES.RICOCHET_ZERO_DMG
          ? 0.65 * atten
          : snd.category === AI_SOUND_CATEGORIES.GRENADE
            ? 0.95 * atten
            : 0.55 * atten;
        if (soundBoost > stimulusGain) {
          heardSound = true;
          stimulusGain = soundBoost;
          stimulusPos = { x: snd.x, y: snd.y, z: snd.z };
          stimulusKind = `sound:${snd.category}`;
        }
      }

      // 3. 状态机流转（严格纯枚举输出，绝不含任何 UI 图标字符）
      if (sawTarget || heardSound) {
        rec.awareness = clamp(rec.awareness + stimulusGain, 0, 1);
        rec.lastKnownPosition = stimulusPos;
        rec.lastStimulusType = stimulusKind;
        rec.searchRemainingSec = searchDurationSeconds;
        if (rec.awareness >= alertThreshold) {
          rec.state = AI_PERCEPTION_STATES.ALERT;
        } else if (rec.awareness >= suspiciousThreshold) {
          rec.state = AI_PERCEPTION_STATES.SUSPICIOUS;
        }
      } else {
        // 若旧 LKP 落入安全区，直接清除防越界搜查
        if (rec.lastKnownPosition && isPointInSafeZone(rec.lastKnownPosition.x, rec.lastKnownPosition.z)) {
          rec.lastKnownPosition = null;
          rec.blockedBySafeZone = true;
          safeZoneBlockedCount += 1;
        }

        if (rec.state === AI_PERCEPTION_STATES.ALERT) {
          rec.state = rec.lastKnownPosition ? AI_PERCEPTION_STATES.SEARCHING : AI_PERCEPTION_STATES.UNAWARE;
          rec.searchRemainingSec = rec.lastKnownPosition ? searchDurationSeconds : 0;
        } else if (rec.state === AI_PERCEPTION_STATES.SEARCHING) {
          rec.searchRemainingSec = Math.max(0, rec.searchRemainingSec - dt);
          rec.awareness = clamp(rec.awareness - suspicionDecayPerSec * dt, 0, 1);
          if (rec.searchRemainingSec <= 0 || !rec.lastKnownPosition) {
            rec.state = AI_PERCEPTION_STATES.UNAWARE;
            rec.awareness = 0;
            rec.lastKnownPosition = null;
          }
        } else if (rec.state === AI_PERCEPTION_STATES.SUSPICIOUS) {
          rec.awareness = clamp(rec.awareness - suspicionDecayPerSec * dt, 0, 1);
          if (rec.awareness < suspiciousThreshold * 0.5) {
            rec.state = AI_PERCEPTION_STATES.UNAWARE;
            rec.awareness = 0;
            rec.lastKnownPosition = null;
          }
        }
      }

      results.push({
        id: rec.id,
        state: rec.state,
        awareness: Number(rec.awareness.toFixed(4)),
        lastKnownPosition: rec.lastKnownPosition ? { ...rec.lastKnownPosition } : null,
        searchRemainingSec: Number(rec.searchRemainingSec.toFixed(3)),
        lastStimulusType: rec.lastStimulusType,
        blockedBySafeZone: rec.blockedBySafeZone,
      });
    }

    return results;
  }

  function getAgentPerception(id) {
    const rec = agents.get(String(id));
    if (!rec) return null;
    return {
      id: rec.id,
      state: rec.state,
      awareness: Number(rec.awareness.toFixed(4)),
      lastKnownPosition: rec.lastKnownPosition ? { ...rec.lastKnownPosition } : null,
      searchRemainingSec: Number(rec.searchRemainingSec.toFixed(3)),
      lastStimulusType: rec.lastStimulusType,
      blockedBySafeZone: rec.blockedBySafeZone,
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShift[0] += sx;
    originShift[1] += sy;
    originShift[2] += sz;
    for (const rec of agents.values()) {
      rec.x += sx;
      rec.y += sy;
      rec.z += sz;
      if (rec.lastKnownPosition) {
        rec.lastKnownPosition.x += sx;
        rec.lastKnownPosition.y += sy;
        rec.lastKnownPosition.z += sz;
      }
    }
    for (let i = 0; i < pendingSounds.length; i += 1) {
      pendingSounds[i].x += sx;
      pendingSounds[i].y += sy;
      pendingSounds[i].z += sz;
    }
  }

  function getDiagnostics() {
    let alertCount = 0;
    let suspiciousCount = 0;
    let searchingCount = 0;
    for (const rec of agents.values()) {
      if (rec.state === AI_PERCEPTION_STATES.ALERT) alertCount += 1;
      else if (rec.state === AI_PERCEPTION_STATES.SUSPICIOUS) suspiciousCount += 1;
      else if (rec.state === AI_PERCEPTION_STATES.SEARCHING) searchingCount += 1;
    }
    return {
      agentCount: agents.size,
      alertCount,
      suspiciousCount,
      searchingCount,
      safeZoneBlockedCount,
      originShift: [...originShift],
      disposed,
    };
  }

  function exportDebugSnapshot(snapshotBuffer, { safeZoneDescriptors = null } = {}) {
    if (!snapshotBuffer || !snapshotBuffer.debugEnabled || disposed) return 0;
    let written = 0;
    for (const rec of agents.values()) {
      const fogVis = typeof fogVisibilityResolver === 'function' ? clamp(Number(fogVisibilityResolver(rec)), 0.1, 1.0) : 1.0;
      const stateCode = AI_DEBUG_PERCEPTION_STATE_CODES[rec.state] ?? 0;
      const hasLkp = Boolean(rec.lastKnownPosition);
      if (snapshotBuffer.pushPerceptionCone(
        rec.x, rec.y, rec.z,
        rec.facingX, rec.facingZ,
        rec.sightRangeMeters * fogVis,
        rec.fovCosHalf,
        stateCode,
        rec.awareness,
        hasLkp,
        hasLkp ? rec.lastKnownPosition.x : 0,
        hasLkp ? rec.lastKnownPosition.z : 0
      )) {
        written += 1;
      }
    }
    for (let i = 0; i < pendingSounds.length; i += 1) {
      const s = pendingSounds[i];
      const catCode = AI_DEBUG_SOUND_CATEGORY_CODES[s.category] ?? 0;
      if (snapshotBuffer.pushSoundRipple(s.x, s.y, s.z, s.radiusMeters, s.loudness, catCode, 0)) {
        written += 1;
      }
    }
    if (Array.isArray(safeZoneDescriptors)) {
      for (let i = 0; i < safeZoneDescriptors.length; i += 1) {
        const z = safeZoneDescriptors[i];
        if (!z) continue;
        if (snapshotBuffer.pushSafeZone(
          sanitizeFinite(z.centerX, 0),
          sanitizeFinite(z.centerZ, 0),
          Math.max(1, sanitizeFinite(z.radius, 10)),
          sanitizeFinite(z.minY, 0),
          sanitizeFinite(z.maxY, 4),
          safeZoneBlockedCount
        )) {
          written += 1;
        }
      }
    }
    return written;
  }

  function dispose() {
    disposed = true;
    agents.clear();
    pendingSounds.length = 0;
  }

  return {
    registerAgent,
    unregisterAgent,
    updateAgentPose,
    emitSoundEvent,
    update,
    getAgentPerception,
    applyOriginShift,
    exportDebugSnapshot,
    getDiagnostics,
    dispose,
  };
}
