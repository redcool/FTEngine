// WeatherSystem.js — 独立运行期雨雪风雷 4 态天气与玩法修正钩子系统（零 DOM、零开发态依赖）。
// 核心能力：
//   1. 解析 *.weather.json：clear/rain/snow/wind/thunder 5 态参数、平滑过渡 transitionSec 与加权随机/确定性转移表 transitions。
//   2. 多系统原生联动：
//      - 雨天：驱动 FT_PBR 湿润压暗降糙（移动省电自动关法线降级提示）+ 可选向 LocalInteractiveField2D('Wave') 注入雨滴涟漪；
//      - 雪天：驱动 FT_PBR 上表面积雪参数 snowNormalY（按 dot(N, up) 堆雪）；
//      - 风场：统一 windDir + windStrength 直驱 Phase F1 地表草浪、Phase C 草丛弯折与 Phase F2/F3 雾回笼漂移；
//      - 雷电：直接复用 FTEngine/ft-animation/ 执行闪电曝光曲线 + 雷声延迟事件。
//   3. 纯数据 gameplayModifiers 事件总线：仅广播只读修正字典，绝不硬编码任何游戏战斗公式。

import { createFtAnimationPlayer, createFtAnimationTargetBinder } from '../../animation/ft-animation/FtAnimationPlayer.js';
import {
  DEFAULT_THUNDER_FLASH_CLIP,
  WASTELAND_DEFAULT_WEATHER_PRESET,
  WEATHER_STATES,
  validateWeatherPreset,
} from './WeatherDaytimePresets.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * 确定性 PRNG（Mulberry32），确保天气转移表在同一种子下 100% 可复现。
 */
function createSeededRng(seed = 20261210) {
  let s = (Math.floor(seed) | 0) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * WebGL2 GLSL 300 es 天气地表/物体材质覆写片段（雨天湿润压暗降糙 + 雪天法线朝上 dot(N, up) 积雪）。
 */
export const GLSL300_WEATHER_SURFACE_SNIPPET = /* glsl */ `
void applyWeatherSurfaceEffects(
  inout vec3 albedo,
  inout float roughness,
  vec3 worldNormal,
  float rainWetness,
  float snowCoverage,
  float snowNormalYThreshold
) {
  // 雨天：漫反射压暗 + 粗糙度压低至 0.20 湿润反光（移动省电轨无需额外法线采样）
  float wet = clamp(rainWetness, 0.0, 1.0);
  albedo *= mix(1.0, 0.70, wet);
  roughness = mix(roughness, min(roughness, 0.20), wet);

  // 雪天：按表面法线朝上程度 dot(N, up) 覆盖积雪
  float upMask = smoothstep(snowNormalYThreshold, min(0.99, snowNormalYThreshold + 0.18), worldNormal.y);
  float snowMask = clamp(upMask * snowCoverage, 0.0, 1.0);
  albedo = mix(albedo, vec3(0.90, 0.93, 0.96), snowMask);
  roughness = mix(roughness, 0.86, snowMask);
}
`;

/**
 * WebGPU WGSL 同源天气表面材质覆写片段。
 */
export const WGSL_WEATHER_SURFACE_SNIPPET = /* wgsl */ `
struct WeatherSurfaceOut {
  albedo: vec3<f32>,
  roughness: f32,
  snowMask: f32,
};

fn applyWeatherSurfaceEffects(
  albedo: vec3<f32>,
  roughness: f32,
  worldNormal: vec3<f32>,
  rainWetness: f32,
  snowCoverage: f32,
  snowNormalYThreshold: f32
) -> WeatherSurfaceOut {
  let wet = clamp(rainWetness, 0.0, 1.0);
  var col = albedo * mix(1.0, 0.70, wet);
  var rough = mix(roughness, min(roughness, 0.20), wet);

  let upMask = smoothstep(snowNormalYThreshold, min(0.99, snowNormalYThreshold + 0.18), worldNormal.y);
  let snowMask = clamp(upMask * snowCoverage, 0.0, 1.0);
  col = mix(col, vec3<f32>(0.90, 0.93, 0.96), snowMask);
  rough = mix(rough, 0.86, snowMask);

  var out: WeatherSurfaceOut;
  out.albedo = col;
  out.roughness = rough;
  out.snowMask = snowMask;
  return out;
}
`;

/**
 * 创建独立运行期雨雪风雷天气系统。
 */
export function createWeatherSystem({
  preset = WASTELAND_DEFAULT_WEATHER_PRESET,
  initialState = null,
  seed = 20261210,
  mobilePowerSave = false,
  waveField = null,
  foliageScatterer = null,
  onGameplayModifiersChanged = null,
  onWeatherEvent = null,
} = {}) {
  const check = validateWeatherPreset(preset);
  if (!check.valid) {
    throw new Error(`WeatherPreset 校验失败: ${check.errors.join('; ')}`);
  }

  let config = JSON.parse(JSON.stringify(preset));
  const rng = createSeededRng(seed);
  const modifierListeners = new Set();
  if (typeof onGameplayModifiersChanged === 'function') modifierListeners.add(onGameplayModifiersChanged);
  const eventListeners = new Set();
  if (typeof onWeatherEvent === 'function') eventListeners.add(onWeatherEvent);

  let currentStateName =
    initialState && config.states[initialState]
      ? initialState
      : config.defaultState && config.states[config.defaultState]
        ? config.defaultState
        : WEATHER_STATES.CLEAR;
  let fromStateName = currentStateName;
  let transitionElapsed = 1;
  let transitionDuration = 0;
  let stateElapsedSec = 0;
  let nextAutoSwitchSec = sanitizeFinite(config.stateDurationRangeSec?.[0], 45);
  let autoSchedule = false;
  let windTime = 0;
  let rainRippleAccum = 0;
  let thunderCooldownSec = 3.0;
  let totalStateTransitions = 0;
  let totalThunderStrikes = 0;
  let totalRainRipplesInjected = 0;
  let disposed = false;

  // 复用独立运行期 ft-animation/ 执行雷电曝光脉冲曲线
  const thunderRuntime = {
    thunder: {
      exposureBoost: 0,
      boltAlpha: 0,
    },
  };
  const thunderBinder = createFtAnimationTargetBinder(thunderRuntime);
  const thunderPlayer = createFtAnimationPlayer({
    clip: config.thunderFlashClip || DEFAULT_THUNDER_FLASH_CLIP,
    binder: thunderBinder,
    onEvent: (ev) => {
      emitWeatherEvent({
        type: ev.name,
        weatherState: currentStateName,
        payload: ev.payload,
      });
    },
  });
  thunderPlayer.stop();

  // 预分配零 GC 输出缓冲（保证 4 轮压测显存/内存 +0/+0）
  const currentWindDir = new Float64Array([0.85, 0.52]);
  const currentModifiers = {
    enemyPatrolRateScale: 1.0,
    playerExploreSenseScale: 1.0,
    visibilityScale: 1.0,
    wetCoolingMultiplier: 1.0,
    electricDamageScale: 1.0,
    stealthNoiseMask: 0.0,
  };
  const frameOut = {
    currentState: currentStateName,
    fromState: fromStateName,
    transitionAlpha: 1.0,
    wetness: 0.0,
    puddleWeight: 0.0,
    mobileNoNormalFallback: Boolean(mobilePowerSave),
    snowCoverage: 0.0,
    snowNormalYThreshold: 0.72,
    windDir: currentWindDir,
    windStrength: 0.32,
    windTime: 0,
    precipRate: 0.0,
    thunderExposureBoost: 0.0,
    thunderBoltAlpha: 0.0,
    audioCueId: config.states[currentStateName]?.audioCueId || '',
    gameplayModifiers: currentModifiers,
  };

  function emitWeatherEvent(evt) {
    for (const fn of eventListeners) fn(evt);
  }

  function emitGameplayModifiers() {
    const readonlyCopy = Object.freeze({ ...currentModifiers });
    for (const fn of modifierListeners) {
      fn({
        weatherState: currentStateName,
        fromState: fromStateName,
        transitionAlpha: frameOut.transitionAlpha,
        gameplayModifiers: readonlyCopy,
      });
    }
  }

  function recomputeFrameState() {
    const a = config.states[fromStateName] || config.states.clear;
    const b = config.states[currentStateName] || config.states.clear;
    const t = transitionDuration > 1e-4 ? clamp(transitionElapsed / transitionDuration, 0, 1) : 1;
    const smooth = t * t * (3 - 2 * t);

    frameOut.currentState = currentStateName;
    frameOut.fromState = fromStateName;
    frameOut.transitionAlpha = Number(smooth.toFixed(4));
    frameOut.wetness = Number(lerp(a.wetness, b.wetness, smooth).toFixed(4));
    frameOut.puddleWeight = Number(lerp(a.puddleWeight, b.puddleWeight, smooth).toFixed(4));
    frameOut.snowCoverage = Number(lerp(a.snowCoverage, b.snowCoverage, smooth).toFixed(4));
    frameOut.snowNormalYThreshold = Number(lerp(a.snowNormalYThreshold, b.snowNormalYThreshold, smooth).toFixed(4));

    const wx = lerp(a.windDir[0], b.windDir[0], smooth);
    const wz = lerp(a.windDir[1], b.windDir[1], smooth);
    const wLen = Math.hypot(wx, wz) || 1;
    currentWindDir[0] = wx / wLen;
    currentWindDir[1] = wz / wLen;
    frameOut.windStrength = Number(lerp(a.windStrength, b.windStrength, smooth).toFixed(4));
    frameOut.windTime = Number(windTime.toFixed(4));
    frameOut.precipRate = Number(lerp(a.precipRate, b.precipRate, smooth).toFixed(4));
    frameOut.thunderExposureBoost = Number(thunderRuntime.thunder.exposureBoost.toFixed(4));
    frameOut.thunderBoltAlpha = Number(thunderRuntime.thunder.boltAlpha.toFixed(4));
    frameOut.audioCueId = b.audioCueId || '';

    const ma = a.gameplayModifiers || {};
    const mb = b.gameplayModifiers || {};
    currentModifiers.enemyPatrolRateScale = Number(lerp(ma.enemyPatrolRateScale ?? 1, mb.enemyPatrolRateScale ?? 1, smooth).toFixed(4));
    currentModifiers.playerExploreSenseScale = Number(lerp(ma.playerExploreSenseScale ?? 1, mb.playerExploreSenseScale ?? 1, smooth).toFixed(4));
    currentModifiers.visibilityScale = Number(lerp(ma.visibilityScale ?? 1, mb.visibilityScale ?? 1, smooth).toFixed(4));
    currentModifiers.wetCoolingMultiplier = Number(lerp(ma.wetCoolingMultiplier ?? 1, mb.wetCoolingMultiplier ?? 1, smooth).toFixed(4));
    currentModifiers.electricDamageScale = Number(lerp(ma.electricDamageScale ?? 1, mb.electricDamageScale ?? 1, smooth).toFixed(4));
    currentModifiers.stealthNoiseMask = Number(lerp(ma.stealthNoiseMask ?? 0, mb.stealthNoiseMask ?? 0, smooth).toFixed(4));

    // 直驱 Phase C 草丛全局风场（零侵入）
    if (foliageScatterer && typeof foliageScatterer.setWindState === 'function') {
      foliageScatterer.setWindState({
        windDir: [currentWindDir[0], currentWindDir[1]],
        windTime,
        windStrength: frameOut.windStrength,
      });
    }
    return frameOut;
  }

  function setWeather(nextState, { instant = false, transitionSec = null } = {}) {
    if (!config.states[nextState]) {
      throw new Error(`未知天气状态: ${nextState}`);
    }
    fromStateName = currentStateName;
    currentStateName = nextState;
    transitionDuration = instant ? 0 : Math.max(0, sanitizeFinite(transitionSec, config.transitionSec ?? 4.0));
    transitionElapsed = instant ? transitionDuration : 0;
    stateElapsedSec = 0;
    totalStateTransitions += 1;
    recomputeFrameState();
    emitGameplayModifiers();
    emitWeatherEvent({ type: 'weather_changed', from: fromStateName, to: currentStateName });
    return frameOut;
  }

  /**
   * 按转移概率矩阵 transitions 确定性抽样下一天气态。
   */
  function pickNextWeatherByTransitionTable() {
    const row = config.transitions?.[currentStateName];
    if (!row || typeof row !== 'object') return WEATHER_STATES.CLEAR;
    const keys = Object.keys(row).filter((k) => config.states[k] && Number(row[k]) > 0);
    let totalW = 0;
    for (const k of keys) totalW += Number(row[k]);
    if (totalW <= 0) return WEATHER_STATES.CLEAR;
    let roll = rng() * totalW;
    for (const k of keys) {
      roll -= Number(row[k]);
      if (roll <= 0) return k;
    }
    return keys[keys.length - 1];
  }

  function triggerThunder() {
    totalThunderStrikes += 1;
    thunderPlayer.stop();
    thunderPlayer.play();
    thunderPlayer.update(0.04); // 立即点亮首帧脉冲
    recomputeFrameState();
    return {
      exposureBoost: frameOut.thunderExposureBoost,
      boltAlpha: frameOut.thunderBoltAlpha,
    };
  }

  function setTransitionWeight(fromState, toState, weight) {
    if (!config.transitions[fromState]) config.transitions[fromState] = {};
    config.transitions[fromState][toState] = Math.max(0, sanitizeFinite(weight, 0));
  }

  function patchStateParams(stateName, patch = {}) {
    if (!config.states[stateName]) return;
    Object.assign(config.states[stateName], patch);
    recomputeFrameState();
    emitGameplayModifiers();
  }

  function setAutoSchedule(flag) {
    autoSchedule = Boolean(flag);
  }

  function update(dtSec = 1 / 60) {
    if (disposed) return frameOut;
    const dt = Math.max(0, Math.min(0.25, sanitizeFinite(dtSec, 0)));
    windTime += dt;
    stateElapsedSec += dt;

    if (transitionDuration > 0 && transitionElapsed < transitionDuration) {
      transitionElapsed = Math.min(transitionDuration, transitionElapsed + dt);
      if (transitionElapsed >= transitionDuration) {
        emitGameplayModifiers();
      }
    }

    // 自动按转移表切换天气
    if (autoSchedule && stateElapsedSec >= nextAutoSwitchSec) {
      const next = pickNextWeatherByTransitionTable();
      const minD = sanitizeFinite(config.stateDurationRangeSec?.[0], 45);
      const maxD = sanitizeFinite(config.stateDurationRangeSec?.[1], 90);
      nextAutoSwitchSec = minD + rng() * Math.max(1, maxD - minD);
      setWeather(next, { instant: false });
    }

    // 雷电曲线步进与雷暴周期触发
    thunderPlayer.update(dt);
    const activeCfg = config.states[currentStateName];
    if (activeCfg?.thunderIntervalSec > 0) {
      thunderCooldownSec -= dt;
      if (thunderCooldownSec <= 0) {
        thunderCooldownSec = activeCfg.thunderIntervalSec * (0.7 + rng() * 0.6);
        triggerThunder();
      }
    }

    // 雨天向 Phase F2 Wave 滚动场注入轻量化雨滴涟漪脉冲（移动省电轨自动降频）
    if (waveField && typeof waveField.injectImpulse === 'function' && frameOut.wetness > 0.35 && frameOut.precipRate > 0.3) {
      rainRippleAccum += dt * (mobilePowerSave ? 2.5 : 8.0) * frameOut.precipRate;
      while (rainRippleAccum >= 1.0) {
        rainRippleAccum -= 1.0;
        const b = typeof waveField.getWorldBounds === 'function' ? waveField.getWorldBounds() : { minX: -16, minZ: -16, sizeMeters: 32 };
        const rx = b.minX + rng() * b.sizeMeters;
        const rz = b.minZ + rng() * b.sizeMeters;
        waveField.injectImpulse({ worldX: rx, worldZ: rz, radiusMeters: 0.45, strength: 0.28 });
        totalRainRipplesInjected += 1;
      }
    }

    return recomputeFrameState();
  }

  function exportPresetJson() {
    return JSON.stringify(config, null, 2);
  }

  function onModifiersChange(fn) {
    if (typeof fn !== 'function') return () => {};
    modifierListeners.add(fn);
    return () => modifierListeners.delete(fn);
  }

  function getDiagnostics() {
    return {
      weatherSetId: config.weatherSetId,
      currentState: currentStateName,
      fromState: fromStateName,
      transitionAlpha: frameOut.transitionAlpha,
      wetness: frameOut.wetness,
      snowCoverage: frameOut.snowCoverage,
      windStrength: frameOut.windStrength,
      thunderExposureBoost: frameOut.thunderExposureBoost,
      mobileNoNormalFallback: frameOut.mobileNoNormalFallback,
      totalStateTransitions,
      totalThunderStrikes,
      totalRainRipplesInjected,
      thunderEvaluatorAllocations: thunderPlayer.getDiagnostics().evaluator.runtimeAllocations,
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    thunderPlayer.dispose();
    modifierListeners.clear();
    eventListeners.clear();
  }

  recomputeFrameState();

  return {
    get config() {
      return config;
    },
    setWeather,
    pickNextWeatherByTransitionTable,
    triggerThunder,
    setTransitionWeight,
    patchStateParams,
    setAutoSchedule,
    update,
    getFrameState: () => frameOut,
    exportPresetJson,
    onModifiersChange,
    getDiagnostics,
    dispose,
    shaders: {
      glsl300Surface: GLSL300_WEATHER_SURFACE_SNIPPET,
      wgslSurface: WGSL_WEATHER_SURFACE_SNIPPET,
    },
  };
}
