// WeatherDaytimePresets.js — 独立运行期昼夜与天气内置声明式 JSON 预设与静态校验器（零 DOM、零开发态依赖）。

import {
  FT_ANIMATION_INTERPOLATIONS,
  FT_ANIMATION_LOOP_MODES,
  FT_ANIMATION_VALUE_TYPES,
  validateAnimationClip,
} from '../../animation/ft-animation/FtAnimationClip.js';

export const DAYTIME_ANCHORS = Object.freeze({
  dawn: Object.freeze({ id: 'dawn', label: '黎明', hour: 5.5 }),
  morning: Object.freeze({ id: 'morning', label: '上午', hour: 8.5 }),
  noon: Object.freeze({ id: 'noon', label: '正午', hour: 12.5 }),
  afternoon: Object.freeze({ id: 'afternoon', label: '下午', hour: 15.5 }),
  dusk: Object.freeze({ id: 'dusk', label: '黄昏', hour: 18.25 }),
  night: Object.freeze({ id: 'night', label: '深夜', hour: 22.5 }),
});

export const WEATHER_STATES = Object.freeze({
  CLEAR: 'clear',
  RAIN: 'rain',
  SNOW: 'snow',
  WIND: 'wind',
  THUNDER: 'thunder',
});

/**
 * 默认废土钢骨村 24h 昼夜预设（直接以标准 ft-animation 轨道驱动，零重复造轮子）。
 */
export const WASTELAND_DEFAULT_DAYTIME_PRESET = Object.freeze({
  schemaVersion: 1,
  daytimeId: 'wasteland_default',
  name: '废土常态 24h',
  cycleDurationSec: 1200,
  csmStaticUpdateAngleDeg: 3.0,
  anchors: ['dawn', 'morning', 'noon', 'afternoon', 'dusk', 'night'],
  animationClip: {
    version: 1,
    animId: 'daytime_wasteland_default',
    duration: 24.0,
    loopMode: FT_ANIMATION_LOOP_MODES.LOOP,
    tracks: [
      {
        id: 'tr_sun_elev',
        targetPath: 'sun.elevationDeg',
        valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [
          { time: 0.0, value: 42 },
          { time: 5.5, value: 14 },
          { time: 8.5, value: 38 },
          { time: 12.5, value: 68 },
          { time: 15.5, value: 44 },
          { time: 18.25, value: 12 },
          { time: 20.5, value: 36 },
          { time: 24.0, value: 42 },
        ],
      },
      {
        id: 'tr_sun_azim',
        targetPath: 'sun.azimuthDeg',
        valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [
          { time: 0.0, value: 210 },
          { time: 5.5, value: 78 },
          { time: 8.5, value: 112 },
          { time: 12.5, value: 175 },
          { time: 15.5, value: 238 },
          { time: 18.25, value: 276 },
          { time: 22.5, value: 210 },
          { time: 24.0, value: 210 },
        ],
      },
      {
        id: 'tr_sun_color',
        targetPath: 'sun.color',
        valueType: FT_ANIMATION_VALUE_TYPES.COLOR,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [
          { time: 0.0, value: '#6b86bf' },
          { time: 5.5, value: '#ffb074' },
          { time: 8.5, value: '#ffebd0' },
          { time: 12.5, value: '#fffaf0' },
          { time: 15.5, value: '#ffe0b4' },
          { time: 18.25, value: '#f97f48' },
          { time: 20.5, value: '#6d88c4' },
          { time: 24.0, value: '#6b86bf' },
        ],
      },
      {
        id: 'tr_sun_int',
        targetPath: 'sun.intensity',
        valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [
          { time: 0.0, value: 0.42 },
          { time: 5.5, value: 0.88 },
          { time: 8.5, value: 1.25 },
          { time: 12.5, value: 1.48 },
          { time: 15.5, value: 1.28 },
          { time: 18.25, value: 0.92 },
          { time: 20.5, value: 0.45 },
          { time: 24.0, value: 0.42 },
        ],
      },
      {
        id: 'tr_amb_color',
        targetPath: 'ambient.color',
        valueType: FT_ANIMATION_VALUE_TYPES.COLOR,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [
          { time: 0.0, value: '#26344d' },
          { time: 5.5, value: '#6a5b58' },
          { time: 12.5, value: '#94a6b8' },
          { time: 18.25, value: '#6b4d47' },
          { time: 21.0, value: '#25334a' },
          { time: 24.0, value: '#26344d' },
        ],
      },
      {
        id: 'tr_fog_far',
        targetPath: 'fog.farColor',
        valueType: FT_ANIMATION_VALUE_TYPES.COLOR,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [
          { time: 0.0, value: '#141e30' },
          { time: 5.5, value: '#8f6d64' },
          { time: 12.5, value: '#6d87a4' },
          { time: 18.25, value: '#8c5a4a' },
          { time: 21.0, value: '#162133' },
          { time: 24.0, value: '#141e30' },
        ],
      },
      {
        id: 'tr_fog_mie',
        targetPath: 'fog.mieColor',
        valueType: FT_ANIMATION_VALUE_TYPES.COLOR,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [
          { time: 0.0, value: '#546b94' },
          { time: 5.5, value: '#ffb066' },
          { time: 12.5, value: '#f8e6bd' },
          { time: 18.25, value: '#ff8a3d' },
          { time: 21.0, value: '#546b94' },
          { time: 24.0, value: '#546b94' },
        ],
      },
      {
        id: 'tr_exposure',
        targetPath: 'exposure',
        valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [
          { time: 0.0, value: 0.86 },
          { time: 6.0, value: 0.98 },
          { time: 12.5, value: 1.08 },
          { time: 18.25, value: 1.0 },
          { time: 21.0, value: 0.86 },
          { time: 24.0, value: 0.86 },
        ],
      },
      {
        id: 'tr_is_moon',
        targetPath: 'isNightMoon',
        valueType: FT_ANIMATION_VALUE_TYPES.BOOL,
        interpolation: FT_ANIMATION_INTERPOLATIONS.STEP,
        keyframes: [
          { time: 0.0, value: true },
          { time: 5.5, value: false },
          { time: 19.75, value: true },
        ],
      },
    ],
    events: [
      { time: 5.5, name: 'anchor_dawn' },
      { time: 12.5, name: 'anchor_noon' },
      { time: 18.25, name: 'anchor_dusk' },
      { time: 22.5, name: 'anchor_night' },
    ],
  },
});

/**
 * 第二套废土辐射尘霾昼夜预设（用于验证多预设单激活平滑切换）。
 */
export const WASTELAND_TOXIC_DUSK_DAYTIME_PRESET = Object.freeze({
  schemaVersion: 1,
  daytimeId: 'wasteland_toxic_dusk',
  name: '赤红毒尘昼夜',
  cycleDurationSec: 960,
  csmStaticUpdateAngleDeg: 3.0,
  anchors: ['dawn', 'morning', 'noon', 'afternoon', 'dusk', 'night'],
  animationClip: {
    version: 1,
    animId: 'daytime_wasteland_toxic',
    duration: 24.0,
    loopMode: FT_ANIMATION_LOOP_MODES.LOOP,
    tracks: [
      ...WASTELAND_DEFAULT_DAYTIME_PRESET.animationClip.tracks.filter(
        (t) => t.targetPath !== 'sun.color' && t.targetPath !== 'fog.farColor' && t.targetPath !== 'fog.mieColor'
      ),
      {
        id: 'tr_toxic_sun',
        targetPath: 'sun.color',
        valueType: FT_ANIMATION_VALUE_TYPES.COLOR,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [
          { time: 0.0, value: '#4a6b5c' },
          { time: 12.5, value: '#d9c47e' },
          { time: 18.25, value: '#d96a38' },
          { time: 24.0, value: '#4a6b5c' },
        ],
      },
      {
        id: 'tr_toxic_fog',
        targetPath: 'fog.farColor',
        valueType: FT_ANIMATION_VALUE_TYPES.COLOR,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [
          { time: 0.0, value: '#1a2b24' },
          { time: 12.5, value: '#5c6e4e' },
          { time: 18.25, value: '#6e4736' },
          { time: 24.0, value: '#1a2b24' },
        ],
      },
      {
        id: 'tr_toxic_mie',
        targetPath: 'fog.mieColor',
        valueType: FT_ANIMATION_VALUE_TYPES.COLOR,
        interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
        keyframes: [
          { time: 0.0, value: '#4c7058' },
          { time: 12.5, value: '#c9bd6e' },
          { time: 18.25, value: '#e67c3e' },
          { time: 24.0, value: '#4c7058' },
        ],
      },
    ],
    events: [],
  },
});

/**
 * 雷电曝光瞬闪 ft-animation 曲线（直接复用 Stage 1 运行期时间轴，零额外动画代码）。
 */
export const DEFAULT_THUNDER_FLASH_CLIP = Object.freeze({
  version: 1,
  animId: 'thunder_flash_pulse',
  duration: 0.85,
  loopMode: FT_ANIMATION_LOOP_MODES.ONCE,
  tracks: [
    {
      id: 'tr_thunder_exp',
      targetPath: 'thunder.exposureBoost',
      valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
      interpolation: FT_ANIMATION_INTERPOLATIONS.LINEAR,
      keyframes: [
        { time: 0.0, value: 0.0 },
        { time: 0.04, value: 1.65 },
        { time: 0.14, value: 0.25 },
        { time: 0.22, value: 1.20 },
        { time: 0.45, value: 0.12 },
        { time: 0.85, value: 0.0 },
      ],
    },
    {
      id: 'tr_thunder_bolt',
      targetPath: 'thunder.boltAlpha',
      valueType: FT_ANIMATION_VALUE_TYPES.NUMBER,
      interpolation: FT_ANIMATION_INTERPOLATIONS.STEP,
      keyframes: [
        { time: 0.0, value: 0.0 },
        { time: 0.03, value: 1.0 },
        { time: 0.16, value: 0.35 },
        { time: 0.24, value: 0.9 },
        { time: 0.38, value: 0.0 },
      ],
    },
  ],
  events: [
    { time: 0.04, name: 'lightning_strike', payload: { intensity: 1.65 } },
    { time: 0.55, name: 'thunder_clap_audio', payload: { delaySec: 0.51 } },
  ],
});

/**
 * 默认废土雨雪风雷天气配置（含转移表 + 渲染参数 + 纯数据 gameplayModifiers）。
 */
export const WASTELAND_DEFAULT_WEATHER_PRESET = Object.freeze({
  schemaVersion: 1,
  weatherSetId: 'wasteland_weather',
  name: '废土钢骨谷天气配置',
  transitionSec: 4.0,
  stateDurationRangeSec: [45, 90],
  defaultState: WEATHER_STATES.CLEAR,
  thunderFlashClip: DEFAULT_THUNDER_FLASH_CLIP,
  transitions: {
    clear: { clear: 0.45, wind: 0.30, rain: 0.18, snow: 0.05, thunder: 0.02 },
    wind: { clear: 0.35, wind: 0.25, rain: 0.25, snow: 0.10, thunder: 0.05 },
    rain: { clear: 0.25, wind: 0.15, rain: 0.30, thunder: 0.25, snow: 0.05 },
    snow: { clear: 0.30, wind: 0.25, snow: 0.40, rain: 0.05, thunder: 0.0 },
    thunder: { rain: 0.55, wind: 0.25, clear: 0.15, thunder: 0.05, snow: 0.0 },
  },
  states: {
    clear: {
      label: '晴天（基态）',
      wetness: 0.0,
      puddleWeight: 0.0,
      snowCoverage: 0.0,
      snowNormalYThreshold: 0.72,
      windDir: [0.85, 0.52],
      windStrength: 0.32,
      precipRate: 0.0,
      thunderIntervalSec: 0,
      audioCueId: 'amb_wasteland_breeze',
      gameplayModifiers: {
        enemyPatrolRateScale: 1.0,
        playerExploreSenseScale: 1.0,
        visibilityScale: 1.0,
        wetCoolingMultiplier: 1.0,
        electricDamageScale: 1.0,
        stealthNoiseMask: 0.0,
      },
    },
    rain: {
      label: '废土阵雨',
      wetness: 0.88,
      puddleWeight: 0.72,
      snowCoverage: 0.0,
      snowNormalYThreshold: 0.72,
      windDir: [0.78, 0.62],
      windStrength: 0.58,
      precipRate: 0.85,
      thunderIntervalSec: 0,
      audioCueId: 'amb_wasteland_rain',
      gameplayModifiers: {
        enemyPatrolRateScale: 0.65,
        playerExploreSenseScale: 1.25,
        visibilityScale: 0.82,
        wetCoolingMultiplier: 1.35,
        electricDamageScale: 1.20,
        stealthNoiseMask: 0.35,
      },
    },
    snow: {
      label: '核冬降雪',
      wetness: 0.12,
      puddleWeight: 0.0,
      snowCoverage: 0.90,
      snowNormalYThreshold: 0.58,
      windDir: [-0.60, 0.80],
      windStrength: 0.48,
      precipRate: 0.75,
      thunderIntervalSec: 0,
      audioCueId: 'amb_wasteland_snow',
      gameplayModifiers: {
        enemyPatrolRateScale: 0.72,
        playerExploreSenseScale: 1.15,
        visibilityScale: 0.76,
        wetCoolingMultiplier: 1.25,
        electricDamageScale: 1.0,
        stealthNoiseMask: 0.25,
      },
    },
    wind: {
      label: '荒野劲风',
      wetness: 0.0,
      puddleWeight: 0.0,
      snowCoverage: 0.0,
      snowNormalYThreshold: 0.72,
      windDir: [0.96, 0.28],
      windStrength: 1.45,
      precipRate: 0.35,
      thunderIntervalSec: 0,
      audioCueId: 'amb_wasteland_gale',
      gameplayModifiers: {
        enemyPatrolRateScale: 0.85,
        playerExploreSenseScale: 1.10,
        visibilityScale: 0.86,
        wetCoolingMultiplier: 1.10,
        electricDamageScale: 1.0,
        stealthNoiseMask: 0.40,
      },
    },
    thunder: {
      label: '电离雷暴',
      wetness: 1.0,
      puddleWeight: 0.92,
      snowCoverage: 0.0,
      snowNormalYThreshold: 0.72,
      windDir: [0.90, -0.44],
      windStrength: 1.35,
      precipRate: 1.0,
      thunderIntervalSec: 6.5,
      audioCueId: 'amb_wasteland_thunderstorm',
      gameplayModifiers: {
        enemyPatrolRateScale: 0.52,
        playerExploreSenseScale: 1.35,
        visibilityScale: 0.68,
        wetCoolingMultiplier: 1.45,
        electricDamageScale: 1.35,
        stealthNoiseMask: 0.55,
      },
    },
  },
});

export function validateDayTimePreset(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object') return { valid: false, errors: ['daytime preset 必须为对象'] };
  if (typeof raw.daytimeId !== 'string' || !raw.daytimeId.trim()) errors.push('缺少 daytimeId');
  const clipCheck = validateAnimationClip(raw.animationClip);
  if (!clipCheck.valid) errors.push(`animationClip 校验失败: ${clipCheck.errors.join(', ')}`);
  return { valid: errors.length === 0, errors };
}

export function validateWeatherPreset(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object') return { valid: false, errors: ['weather preset 必须为对象'] };
  if (typeof raw.weatherSetId !== 'string' || !raw.weatherSetId.trim()) errors.push('缺少 weatherSetId');
  if (!raw.states || typeof raw.states !== 'object') errors.push('缺少 states 字典');
  else {
    for (const k of Object.values(WEATHER_STATES)) {
      if (!raw.states[k]) errors.push(`states 缺少标准天气态: ${k}`);
    }
  }
  return { valid: errors.length === 0, errors };
}
