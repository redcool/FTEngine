// AudioContracts.js — L2 空间音频域 Stage R1 契约骨架（Stage R3C 补全多总线混音、Top-K 声部裁切、室内外混响与多普勒）。

export const AUDIO_DOMAIN_STAGE = 'R1_CONTRACT_SKELETON';

export const AUDIO_BUS_IDS = Object.freeze({
  MASTER: 'master',
  SFX: 'sfx',
  AMBIENT: 'ambient',
  VOICE: 'voice',
  MUSIC: 'music',
  UI: 'ui',
});

export const DEFAULT_SPATIAL_AUDIO_BUDGET = Object.freeze({
  maxActiveSpatialVoices: 24,
  minActiveSpatialVoices: 16,
  dopplerScale: 1.0,
  speedOfSoundMetersPerSec: 343.0,
});
