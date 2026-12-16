// LocomotionFeelPresets.js — FTEngine v0.5.8.0 L2 UE5 标杆双预设契约与热切管理器（<= 200L，0 DOM，0 Three.js，0 GC，0 空 catch）。
// 落实 DESIGN-ENG-FEEL-UE5-001 v1.1 + PM-FEEL #1/#5：原生内置 tactical_lyra & souls_weighty，0ms 无损热切与 JSON 序列化。

import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';

export const FEEL_PRESET_SCHEMA_VERSION = 1;
export const FEEL_PRESET_IDS = Object.freeze({ TACTICAL_LYRA: 'tactical_lyra', SOULS_WEIGHTY: 'souls_weighty' });

export const FEEL_PARAM_BOUNDS = Object.freeze({
  walkSpeedMps: [1.0, 5.0], runSpeedMps: [3.0, 9.0], sprintSpeedMps: [5.0, 14.0],
  maxAcceleration: [4.0, 60.0], groundFriction: [1.0, 20.0], brakingDeceleration: [4.0, 50.0],
  airControlFactor: [0.05, 0.75], pivotDurationSec: [0.04, 0.50], pivotMinSpeedRatio: [0.30, 0.90],
  rotationRateDegPerSec: [120, 1440], stepMeshSmoothTimeSec: [0.01, 0.25], maxVisualMeshOffsetM: [0.10, 0.45],
  camHorizLagSpeed: [0.0, 30.0], camVertLagSpeed: [0.0, 30.0], maxLagDistM: [0.0, 1.50], teleportSnapDistM: [1.5, 20.0],
  sprintFovDelta: [0.0, 14.0], aimFovDelta: [-25.0, 0.0], sprintArmDeltaM: [0.0, 1.5], aimArmDeltaM: [-3.5, 0.0],
  aimShoulderOffsetX: [-1.2, 1.2], interiorArmDeltaM: [-2.5, 0.0], penetrationInSec: [0.0, 0.03], penetrationOutSec: [0.08, 0.80],
  pitchArmScaleUp: [0.0, 1.2], pitchPivotDropUp: [0.0, 0.45], pitchPivotLiftDown: [0.0, 0.45],
  maxLeanAngleDeg: [0.0, 20.0], turnInPlaceThresholdDeg: [35.0, 110.0],
});

export const DEFAULT_FEEL_PRESETS = Object.freeze({
  [FEEL_PRESET_IDS.TACTICAL_LYRA]: Object.freeze({
    presetId: FEEL_PRESET_IDS.TACTICAL_LYRA, displayName: 'Tactical · Lyra 干脆跟手',
    walkSpeedMps: 2.4, runSpeedMps: 5.8, sprintSpeedMps: 8.6,
    maxAcceleration: 26.0, groundFriction: 8.5, brakingDeceleration: 22.0, airControlFactor: 0.35,
    pivotEnabled: true, pivotDurationSec: 0.14, pivotMinSpeedRatio: 0.60, rotationRateDegPerSec: 720,
    stepMeshSmoothTimeSec: 0.07, maxVisualMeshOffsetM: 0.45,
    camHorizLagSpeed: 14.0, camVertLagSpeed: 11.0, maxLagDistM: 0.35, teleportSnapDistM: 4.0,
    sprintFovDelta: 5.5, aimFovDelta: -12.0, sprintArmDeltaM: 0.42, aimArmDeltaM: -1.65, aimShoulderOffsetX: 0.58,
    interiorArmDeltaM: -1.15, penetrationInSec: 0.025, penetrationOutSec: 0.28,
    pitchArmScaleUp: 0.45, pitchPivotDropUp: 0.18, pitchPivotLiftDown: 0.14, maxLeanAngleDeg: 8.5, turnInPlaceThresholdDeg: 60.0,
  }),
  [FEEL_PRESET_IDS.SOULS_WEIGHTY]: Object.freeze({
    presetId: FEEL_PRESET_IDS.SOULS_WEIGHTY, displayName: 'Souls · Weighty 写实沉稳',
    walkSpeedMps: 2.1, runSpeedMps: 5.2, sprintSpeedMps: 7.8,
    maxAcceleration: 14.5, groundFriction: 5.2, brakingDeceleration: 12.0, airControlFactor: 0.25,
    pivotEnabled: true, pivotDurationSec: 0.24, pivotMinSpeedRatio: 0.58, rotationRateDegPerSec: 460,
    stepMeshSmoothTimeSec: 0.10, maxVisualMeshOffsetM: 0.45,
    camHorizLagSpeed: 9.5, camVertLagSpeed: 8.0, maxLagDistM: 0.55, teleportSnapDistM: 4.0,
    sprintFovDelta: 3.5, aimFovDelta: -9.0, sprintArmDeltaM: 0.30, aimArmDeltaM: -1.35, aimShoulderOffsetX: 0.50,
    interiorArmDeltaM: -1.00, penetrationInSec: 0.03, penetrationOutSec: 0.36,
    pitchArmScaleUp: 0.62, pitchPivotDropUp: 0.24, pitchPivotLiftDown: 0.16, maxLeanAngleDeg: 12.0, turnInPlaceThresholdDeg: 70.0,
  }),
});

export function resolveFeelPresetId(idOrAlias) {
  const raw = String(idOrAlias || '').trim().toLowerCase();
  if (raw === 'souls' || raw === 'weighty' || raw === FEEL_PRESET_IDS.SOULS_WEIGHTY) return FEEL_PRESET_IDS.SOULS_WEIGHTY;
  return FEEL_PRESET_IDS.TACTICAL_LYRA;
}

export function normalizeFeelPresetInto(raw, targetOut, fallbackId = FEEL_PRESET_IDS.TACTICAL_LYRA) {
  const baseId = resolveFeelPresetId(raw?.presetId || fallbackId);
  const base = DEFAULT_FEEL_PRESETS[baseId];
  const src = raw && typeof raw === 'object' ? raw : base;
  const out = targetOut || {};
  out.presetId = baseId;
  out.displayName = typeof src.displayName === 'string' && src.displayName.trim() ? src.displayName.trim() : base.displayName;
  out.pivotEnabled = src.pivotEnabled !== undefined ? Boolean(src.pivotEnabled) : base.pivotEnabled;
  for (const key in FEEL_PARAM_BOUNDS) {
    const [minV, maxV] = FEEL_PARAM_BOUNDS[key];
    out[key] = clampScalar(sanitizeFinite(src[key], base[key]), minV, maxV);
  }
  return out;
}

export function getFeelPresetCopy(presetId = FEEL_PRESET_IDS.TACTICAL_LYRA) {
  const id = resolveFeelPresetId(presetId);
  return normalizeFeelPresetInto(DEFAULT_FEEL_PRESETS[id], {}, id);
}

export function createLocomotionFeelPresetStore(initialPreset = FEEL_PRESET_IDS.TACTICAL_LYRA) {
  const active = {};
  const listeners = new Set();
  if (typeof initialPreset === 'string') {
    normalizeFeelPresetInto(DEFAULT_FEEL_PRESETS[resolveFeelPresetId(initialPreset)], active, initialPreset);
  } else {
    normalizeFeelPresetInto(initialPreset, active, FEEL_PRESET_IDS.TACTICAL_LYRA);
  }

  function emitChange() {
    for (const fn of listeners) fn(active);
  }

  function setPreset(idOrConfig) {
    if (typeof idOrConfig === 'string') {
      const id = resolveFeelPresetId(idOrConfig);
      normalizeFeelPresetInto(DEFAULT_FEEL_PRESETS[id], active, id);
    } else if (idOrConfig && typeof idOrConfig === 'object') {
      normalizeFeelPresetInto(idOrConfig, active, active.presetId);
    }
    emitChange();
    return active;
  }

  function patchParams(partial = {}) {
    if (!partial || typeof partial !== 'object') return active;
    if (partial.pivotEnabled !== undefined) active.pivotEnabled = Boolean(partial.pivotEnabled);
    for (const key in FEEL_PARAM_BOUNDS) {
      if (partial[key] !== undefined) {
        const [minV, maxV] = FEEL_PARAM_BOUNDS[key];
        active[key] = clampScalar(sanitizeFinite(partial[key], active[key]), minV, maxV);
      }
    }
    emitChange();
    return active;
  }

  function exportJson() {
    return JSON.stringify({ schemaVersion: FEEL_PRESET_SCHEMA_VERSION, preset: active }, null, 2);
  }

  function importJson(jsonInput) {
    const parsed = typeof jsonInput === 'string' ? JSON.parse(jsonInput) : jsonInput;
    if (!parsed || typeof parsed !== 'object') throw new Error('Invalid feel preset JSON payload');
    const payload = parsed.preset && typeof parsed.preset === 'object' ? parsed.preset : parsed;
    return setPreset(payload);
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return {
    getActivePreset: () => active,
    getPresetId: () => active.presetId,
    setPreset,
    patchParams,
    exportJson,
    importJson,
    subscribe,
    listPresetIds: () => [FEEL_PRESET_IDS.TACTICAL_LYRA, FEEL_PRESET_IDS.SOULS_WEIGHTY],
  };
}
