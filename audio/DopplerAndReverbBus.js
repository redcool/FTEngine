// DopplerAndReverbBus.js — L2 空间音频多普勒频移、室内外混响区适配与切场 Ducking 总线快照（FTEngine v0.1.4.0 Stage R3C）。
// 严守 L0→L4 DAG：仅可单向引用 L1 core/scene-spatial/，零兄弟 L2 耦合、零 DOM。

import { AUDIO_BUS_IDS, DEFAULT_SPATIAL_AUDIO_BUDGET, REVERB_ZONE_PRESETS } from './AudioContracts.js';

function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clamp(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

function lerp(a, b, t) {
  return a + (b - a) * clamp(t, 0, 1);
}

/**
 * 经典物理多普勒频移算子（炮弹/肩炮/手雷高速飞越监听者）：
 *   接近时 pitchRatio > 1.0，远离时 pitchRatio < 1.0。
 */
export function computeDopplerPitchRatio({
  listenerPos = [0, 0, 0],
  listenerVel = [0, 0, 0],
  sourcePos = [0, 0, 10],
  sourceVel = [0, 0, 0],
  dopplerScale = DEFAULT_SPATIAL_AUDIO_BUDGET.dopplerScale,
  speedOfSound = DEFAULT_SPATIAL_AUDIO_BUDGET.speedOfSoundMetersPerSec,
  minPitch = 0.5,
  maxPitch = 2.0,
} = {}) {
  const lx = sanitizeFinite(listenerPos?.x ?? listenerPos?.[0], 0);
  const ly = sanitizeFinite(listenerPos?.y ?? listenerPos?.[1], 0);
  const lz = sanitizeFinite(listenerPos?.z ?? listenerPos?.[2], 0);
  const sx = sanitizeFinite(sourcePos?.x ?? sourcePos?.[0], 0);
  const sy = sanitizeFinite(sourcePos?.y ?? sourcePos?.[1], 0);
  const sz = sanitizeFinite(sourcePos?.z ?? sourcePos?.[2], 0);

  const lvx = sanitizeFinite(listenerVel?.x ?? listenerVel?.[0], 0);
  const lvy = sanitizeFinite(listenerVel?.y ?? listenerVel?.[1], 0);
  const lvz = sanitizeFinite(listenerVel?.z ?? listenerVel?.[2], 0);
  const svx = sanitizeFinite(sourceVel?.x ?? sourceVel?.[0], 0);
  const svy = sanitizeFinite(sourceVel?.y ?? sourceVel?.[1], 0);
  const svz = sanitizeFinite(sourceVel?.z ?? sourceVel?.[2], 0);

  // 从声源指向监听者的单位方向向量 u = normalize(L - S)
  const dx = lx - sx;
  const dy = ly - sy;
  const dz = lz - sz;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1e-4) return 1.0;

  const ux = dx / dist;
  const uy = dy / dist;
  const uz = dz / dist;

  // vs > 0 表示声源朝向监听者接近；vl > 0 表示监听者朝向声源接近
  const vs = svx * ux + svy * uy + svz * uz;
  const vl = -(lvx * ux + lvy * uy + lvz * uz);

  const c = Math.max(50, sanitizeFinite(speedOfSound, 343.0));
  const scale = Math.max(0, sanitizeFinite(dopplerScale, 1.0));
  const maxApproach = c * 0.85;
  const clampedVs = clamp(vs * scale, -maxApproach, maxApproach);
  const clampedVl = clamp(vl * scale, -maxApproach, maxApproach);

  const ratio = (c + clampedVl) / Math.max(1e-3, c - clampedVs);
  return Number(clamp(ratio, minPitch, maxPitch).toFixed(4));
}

/**
 * 创建多普勒频移处理器（可批量追踪飞越抛射体并直接回写至 SpatialAudioEngine）。
 */
export function createDopplerEffect({
  dopplerScale = DEFAULT_SPATIAL_AUDIO_BUDGET.dopplerScale,
  speedOfSound = DEFAULT_SPATIAL_AUDIO_BUDGET.speedOfSoundMetersPerSec,
  minPitch = 0.55,
  maxPitch = 1.9,
} = {}) {
  function evaluate(listenerPos, listenerVel, sourcePos, sourceVel) {
    return computeDopplerPitchRatio({
      listenerPos,
      listenerVel,
      sourcePos,
      sourceVel,
      dopplerScale,
      speedOfSound,
      minPitch,
      maxPitch,
    });
  }

  return {
    evaluate,
    getConfig: () => ({ dopplerScale, speedOfSound, minPitch, maxPitch }),
  };
}

/**
 * 室内外混响区适配器：联动 L1 core/ZonePortalGraph（或显式 zoneResolver）在室内暖灯工坊共振与室外风沙间平滑过渡。
 */
export function createAmbientReverbZoneAdapter({
  zonePortalGraph = null,
  zoneResolver = null,
  blendSpeedPerSec = 3.5,
  zonePresetMap = null,
} = {}) {
  const customMap = new Map(Object.entries(zonePresetMap || {}));
  const current = {
    presetId: REVERB_ZONE_PRESETS.OUTDOOR_WASTELAND.id,
    wetGain: REVERB_ZONE_PRESETS.OUTDOOR_WASTELAND.wetGain,
    dryGain: REVERB_ZONE_PRESETS.OUTDOOR_WASTELAND.dryGain,
    decaySeconds: REVERB_ZONE_PRESETS.OUTDOOR_WASTELAND.decaySeconds,
    lowpassHz: REVERB_ZONE_PRESETS.OUTDOOR_WASTELAND.lowpassHz,
    preDelayMs: REVERB_ZONE_PRESETS.OUTDOOR_WASTELAND.preDelayMs,
  };
  let targetPreset = REVERB_ZONE_PRESETS.OUTDOOR_WASTELAND;
  let lastZoneId = 'outdoor';

  function resolveZonePreset(zoneId, isInterior = false) {
    const key = String(zoneId || '');
    if (customMap.has(key)) return customMap.get(key);
    const lower = key.toLowerCase();
    if (lower.includes('bunker') || lower.includes('cave') || lower.includes('ruin')) {
      return REVERB_ZONE_PRESETS.CONCRETE_BUNKER;
    }
    if (isInterior || lower.includes('indoor') || lower.includes('workshop') || lower.includes('interior')) {
      return REVERB_ZONE_PRESETS.INDOOR_WORKSHOP;
    }
    return REVERB_ZONE_PRESETS.OUTDOOR_WASTELAND;
  }

  function update(listenerPos = [0, 0, 0], deltaSeconds = 1 / 60) {
    const lx = sanitizeFinite(listenerPos?.x ?? listenerPos?.[0], 0);
    const ly = sanitizeFinite(listenerPos?.y ?? listenerPos?.[1], 0);
    const lz = sanitizeFinite(listenerPos?.z ?? listenerPos?.[2], 0);

    let zoneId = 'outdoor';
    let isInterior = false;
    if (typeof zoneResolver === 'function') {
      const resolved = zoneResolver(lx, ly, lz);
      if (typeof resolved === 'string') {
        zoneId = resolved;
      } else if (resolved && typeof resolved === 'object') {
        zoneId = String(resolved.zoneId || resolved.id || 'outdoor');
        isInterior = Boolean(resolved.isInterior);
      }
    } else if (zonePortalGraph && typeof zonePortalGraph.evaluateVisibleZones === 'function') {
      const zRes = zonePortalGraph.evaluateVisibleZones({ x: lx, y: ly, z: lz });
      if (zRes) {
        zoneId = String(zRes.activeZoneId || 'outdoor');
        isInterior = zRes.activeZoneType === 'interior' || zRes.activeZoneType === 'underground';
      }
    } else if (zonePortalGraph && typeof zonePortalGraph.resolveCameraZoneId === 'function') {
      const zid = zonePortalGraph.resolveCameraZoneId({ x: lx, y: ly, z: lz });
      if (zid) {
        zoneId = String(zid);
        isInterior = zoneId !== 'exterior_world' && zoneId !== 'outdoor';
      }
    }

    lastZoneId = zoneId;
    targetPreset = resolveZonePreset(zoneId, isInterior);

    const dt = Math.max(0, Math.min(0.25, sanitizeFinite(deltaSeconds, 1 / 60)));
    const alpha = clamp(dt * Math.max(0.2, sanitizeFinite(blendSpeedPerSec, 3.5)), 0, 1);

    current.presetId = targetPreset.id;
    current.wetGain = Number(lerp(current.wetGain, targetPreset.wetGain, alpha).toFixed(4));
    current.dryGain = Number(lerp(current.dryGain, targetPreset.dryGain, alpha).toFixed(4));
    current.decaySeconds = Number(lerp(current.decaySeconds, targetPreset.decaySeconds, alpha).toFixed(4));
    current.lowpassHz = Number(lerp(current.lowpassHz, targetPreset.lowpassHz, alpha).toFixed(1));
    current.preDelayMs = Number(lerp(current.preDelayMs, targetPreset.preDelayMs, alpha).toFixed(2));

    return {
      zoneId: lastZoneId,
      targetPresetId: targetPreset.id,
      ...current,
    };
  }

  function getState() {
    return {
      zoneId: lastZoneId,
      targetPresetId: targetPreset.id,
      ...current,
    };
  }

  return {
    update,
    getState,
    setZonePreset(zoneId, preset) {
      customMap.set(String(zoneId), preset);
    },
  };
}

/**
 * 多总线混音与圆桌硬需求「战斗切场 / 菜单 Ducking 总线快照栈（pushBusSnapshot / popBusSnapshot）」。
 */
export function createAudioBusMixer({ initialGains = {} } = {}) {
  const baseGains = {
    [AUDIO_BUS_IDS.MASTER]: clamp(sanitizeFinite(initialGains.master, 1.0), 0, 2.0),
    [AUDIO_BUS_IDS.SFX]: clamp(sanitizeFinite(initialGains.sfx, 1.0), 0, 2.0),
    [AUDIO_BUS_IDS.AMBIENT]: clamp(sanitizeFinite(initialGains.ambient, 0.85), 0, 2.0),
    [AUDIO_BUS_IDS.VOICE]: clamp(sanitizeFinite(initialGains.voice, 1.0), 0, 2.0),
    [AUDIO_BUS_IDS.MUSIC]: clamp(sanitizeFinite(initialGains.music, 0.8), 0, 2.0),
    [AUDIO_BUS_IDS.UI]: clamp(sanitizeFinite(initialGains.ui, 1.0), 0, 2.0),
  };

  const currentGains = { ...baseGains };
  /** @type {Array<{ id: string, multipliers: Record<string, number>, fadeSeconds: number }>} */
  const snapshotStack = [];

  function computeTargetGains() {
    const out = { ...baseGains };
    for (let i = 0; i < snapshotStack.length; i += 1) {
      const snap = snapshotStack[i];
      for (const [busId, mult] of Object.entries(snap.multipliers)) {
        if (busId in out) {
          out[busId] = clamp(out[busId] * clamp(sanitizeFinite(mult, 1.0), 0, 2.0), 0, 2.0);
        }
      }
    }
    return out;
  }

  function pushBusSnapshot(snapshotId, busMultipliers = {}, fadeSeconds = 0.25) {
    const id = String(snapshotId || `snapshot_${snapshotStack.length + 1}`);
    const existingIdx = snapshotStack.findIndex((s) => s.id === id);
    const entry = {
      id,
      multipliers: { ...busMultipliers },
      fadeSeconds: Math.max(0, sanitizeFinite(fadeSeconds, 0.25)),
    };
    if (existingIdx >= 0) {
      snapshotStack[existingIdx] = entry;
    } else {
      snapshotStack.push(entry);
    }
    if (entry.fadeSeconds === 0) {
      const target = computeTargetGains();
      for (const k of Object.keys(currentGains)) currentGains[k] = Number(target[k].toFixed(4));
    }
    return snapshotStack.length;
  }

  function popBusSnapshot(snapshotId = null, fadeSeconds = 0.25) {
    if (snapshotStack.length === 0) return null;
    let removed = null;
    if (snapshotId === null || snapshotId === undefined) {
      removed = snapshotStack.pop();
    } else {
      const idx = snapshotStack.findIndex((s) => s.id === String(snapshotId));
      if (idx >= 0) {
        removed = snapshotStack.splice(idx, 1)[0];
      }
    }
    const fade = Math.max(0, sanitizeFinite(fadeSeconds, 0.25));
    if (removed && fade === 0) {
      const target = computeTargetGains();
      for (const k of Object.keys(currentGains)) currentGains[k] = Number(target[k].toFixed(4));
    }
    return removed ? removed.id : null;
  }

  function update(deltaSeconds = 1 / 60) {
    const dt = Math.max(0, Math.min(0.5, sanitizeFinite(deltaSeconds, 1 / 60)));
    const targets = computeTargetGains();
    const topFade = snapshotStack.length > 0 ? snapshotStack[snapshotStack.length - 1].fadeSeconds : 0.25;
    const rate = topFade > 1e-4 ? clamp(dt / topFade, 0, 1) : 1.0;

    for (const busId of Object.keys(currentGains)) {
      currentGains[busId] = Number(lerp(currentGains[busId], targets[busId], rate).toFixed(4));
    }
    return { ...currentGains };
  }

  function getBusGain(busId) {
    const master = currentGains[AUDIO_BUS_IDS.MASTER] ?? 1.0;
    if (busId === AUDIO_BUS_IDS.MASTER) return master;
    return Number((master * (currentGains[busId] ?? 1.0)).toFixed(4));
  }

  function setBaseBusGain(busId, gain) {
    if (!(busId in baseGains)) return false;
    baseGains[busId] = clamp(sanitizeFinite(gain, 1.0), 0, 2.0);
    return true;
  }

  function getDiagnostics() {
    return {
      baseGains: { ...baseGains },
      currentGains: { ...currentGains },
      activeSnapshots: snapshotStack.map((s) => s.id),
      stackDepth: snapshotStack.length,
    };
  }

  return {
    pushBusSnapshot,
    popBusSnapshot,
    update,
    getBusGain,
    setBaseBusGain,
    getDiagnostics,
  };
}
