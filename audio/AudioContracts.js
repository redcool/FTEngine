// AudioContracts.js — L2 空间音频域契约（FTEngine v0.1.4.0 Stage R3C 完整落地）。

export const AUDIO_DOMAIN_STAGE = 'R3C_COMPLETE';

export const AUDIO_BUS_IDS = Object.freeze({
  MASTER: 'master',
  SFX: 'sfx',
  AMBIENT: 'ambient',
  VOICE: 'voice',
  MUSIC: 'music',
  UI: 'ui',
});

export const DEFAULT_SPATIAL_AUDIO_BUDGET = Object.freeze({
  maxActiveSpatialVoices: 16,
  minActiveSpatialVoices: 16,
  dopplerScale: 1.0,
  speedOfSoundMetersPerSec: 343.0,
  refDistanceMeters: 2.5,
  maxDistanceMeters: 80.0,
  rolloffFactor: 1.15,
});

export const REVERB_ZONE_PRESETS = Object.freeze({
  OUTDOOR_WASTELAND: Object.freeze({
    id: 'outdoor_wasteland',
    wetGain: 0.08,
    dryGain: 0.96,
    decaySeconds: 0.45,
    lowpassHz: 18500,
    preDelayMs: 6,
  }),
  INDOOR_WORKSHOP: Object.freeze({
    id: 'indoor_workshop',
    wetGain: 0.46,
    dryGain: 0.84,
    decaySeconds: 1.85,
    lowpassHz: 4800,
    preDelayMs: 18,
  }),
  CONCRETE_BUNKER: Object.freeze({
    id: 'concrete_bunker',
    wetGain: 0.62,
    dryGain: 0.78,
    decaySeconds: 2.6,
    lowpassHz: 3400,
    preDelayMs: 24,
  }),
});
