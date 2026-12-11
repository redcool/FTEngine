// DayTimeSystem.js — 独立运行期昼夜曲线与多预设单激活控制器（零 DOM、零开发态依赖）。
// 核心架构契约：
//   1. 支持注册多套 *.daytime.json 预设，运行期严格保持单套激活，支持 setActivePreset(id, { transitionSec }) 平滑过渡。
//   2. 直接复用 Stage 1 独立运行期 FTEngine/ft-animation/（FtAnimationEvaluator）驱动 24h 太阳角/光色/环境光/SphereFog/Mie 散射。
//   3. 内置 6 大标准时段锚点（dawn/morning/noon/afternoon/dusk/night）与确定性 setTimeOfDay(0..24) / jumpToAnchor(id)。
//   4. 与 Phase C 静动分离 CSM 阴影原生协同：太阳角度变化未达 csmStaticUpdateAngleDeg（默认 3°）且未跨时段锚点时，
//      严禁触发静态 CSM 重绘（staticShadowDrawCalls === 0）！

import { normalizeAnimationClip } from '../../animation/ft-animation/FtAnimationClip.js';
import { createFtAnimationEvaluator } from '../../animation/ft-animation/FtAnimationEvaluator.js';
import {
  DAYTIME_ANCHORS,
  WASTELAND_DEFAULT_DAYTIME_PRESET,
  WASTELAND_TOXIC_DUSK_DAYTIME_PRESET,
  validateDayTimePreset,
} from './WeatherDaytimePresets.js';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function wrapHour24(h) {
  let m = sanitizeFinite(h, 12) % 24;
  if (m < 0) m += 24;
  return m;
}

function directionFromAzEl(azimuthDeg, elevationDeg, outDir) {
  const az = azimuthDeg * DEG_TO_RAD;
  const el = clamp(elevationDeg, 4, 88) * DEG_TO_RAD;
  const cosEl = Math.cos(el);
  outDir[0] = Math.cos(az) * cosEl;
  outDir[1] = Math.sin(el);
  outDir[2] = Math.sin(az) * cosEl;
  return outDir;
}

function angleBetweenVec3Deg(a, b) {
  const dot = clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1);
  return Math.acos(dot) * RAD_TO_DEG;
}

/**
 * 根据 24 小时时间戳解析当前归属的 6 大标准时段锚点 ID。
 */
export function resolveDayTimeAnchorId(hour24) {
  const h = wrapHour24(hour24);
  if (h >= 4.5 && h < 7.0) return 'dawn';
  if (h >= 7.0 && h < 11.0) return 'morning';
  if (h >= 11.0 && h < 14.5) return 'noon';
  if (h >= 14.5 && h < 17.25) return 'afternoon';
  if (h >= 17.25 && h < 19.75) return 'dusk';
  return 'night';
}

function createCompiledPreset(rawPreset) {
  const check = validateDayTimePreset(rawPreset);
  if (!check.valid) {
    throw new Error(`DayTimePreset 校验失败: ${check.errors.join('; ')}`);
  }
  const clip = normalizeAnimationClip(rawPreset.animationClip);
  const evaluator = createFtAnimationEvaluator(clip);
  return {
    daytimeId: rawPreset.daytimeId.trim(),
    name: String(rawPreset.name || rawPreset.daytimeId),
    cycleDurationSec: Math.max(10, sanitizeFinite(rawPreset.cycleDurationSec, 1200)),
    csmStaticUpdateAngleDeg: Math.max(0.5, sanitizeFinite(rawPreset.csmStaticUpdateAngleDeg, 3.0)),
    raw: JSON.parse(JSON.stringify(rawPreset)),
    clip,
    evaluator,
  };
}

function extractPresetSampleInto(compiled, hour24, dst) {
  const slots = compiled.evaluator.evaluateAt(hour24, 'loop');
  dst.elevationDeg = 45;
  dst.azimuthDeg = 160;
  dst.sunIntensity = 1.2;
  dst.exposure = 1.0;
  dst.isNightMoon = false;

  for (let i = 0; i < slots.length; i += 1) {
    const s = slots[i];
    switch (s.targetPath) {
      case 'sun.elevationDeg':
        dst.elevationDeg = s.scalar;
        break;
      case 'sun.azimuthDeg':
        dst.azimuthDeg = s.scalar;
        break;
      case 'sun.color':
        dst.sunColor[0] = s.vec3[0];
        dst.sunColor[1] = s.vec3[1];
        dst.sunColor[2] = s.vec3[2];
        break;
      case 'sun.intensity':
        dst.sunIntensity = s.scalar;
        break;
      case 'ambient.color':
        dst.ambientColor[0] = s.vec3[0];
        dst.ambientColor[1] = s.vec3[1];
        dst.ambientColor[2] = s.vec3[2];
        break;
      case 'fog.farColor':
        dst.fogFarColor[0] = s.vec3[0];
        dst.fogFarColor[1] = s.vec3[1];
        dst.fogFarColor[2] = s.vec3[2];
        break;
      case 'fog.mieColor':
        dst.fogMieColor[0] = s.vec3[0];
        dst.fogMieColor[1] = s.vec3[1];
        dst.fogMieColor[2] = s.vec3[2];
        break;
      case 'exposure':
        dst.exposure = s.scalar;
        break;
      case 'isNightMoon':
        dst.isNightMoon = s.bool;
        break;
      default:
        break;
    }
  }
  directionFromAzEl(dst.azimuthDeg, dst.elevationDeg, dst.sunDir);
  return dst;
}

function createReusableSampleStruct() {
  return {
    elevationDeg: 45,
    azimuthDeg: 160,
    sunDir: new Float64Array([0, 1, 0]),
    sunColor: new Float64Array([1, 1, 1]),
    sunIntensity: 1.2,
    ambientColor: new Float64Array([0.5, 0.55, 0.6]),
    fogFarColor: new Float64Array([0.4, 0.5, 0.6]),
    fogMieColor: new Float64Array([1.0, 0.85, 0.6]),
    exposure: 1.0,
    isNightMoon: false,
  };
}

/**
 * 创建独立运行期昼夜曲线系统（多预设注册、单套激活、复用 ft-animation/、Phase C CSM 0-DC 角度阈值保护）。
 */
export function createDayTimeSystem({
  presets = [WASTELAND_DEFAULT_DAYTIME_PRESET, WASTELAND_TOXIC_DUSK_DAYTIME_PRESET],
  activePresetId = 'wasteland_default',
  initialHour = 12.5,
  autoAdvance = false,
  csmShadowSystem = null,
  onCsmStaticRefresh = null,
} = {}) {
  const presetMap = new Map();
  for (const p of presets) {
    const compiled = createCompiledPreset(p);
    presetMap.set(compiled.daytimeId, compiled);
  }
  if (presetMap.size === 0) {
    const fallback = createCompiledPreset(WASTELAND_DEFAULT_DAYTIME_PRESET);
    presetMap.set(fallback.daytimeId, fallback);
  }

  let activePreset = presetMap.get(activePresetId) || presetMap.values().next().value;
  let prevPreset = null;
  let blendElapsed = 0;
  let blendDuration = 0;

  let currentHour = wrapHour24(initialHour);
  let playing = Boolean(autoAdvance);
  let timeScale = 1.0;

  // 预分配零 GC 复用采样缓冲
  const sampleCurr = createReusableSampleStruct();
  const samplePrev = createReusableSampleStruct();
  const sampleOut = createReusableSampleStruct();

  // Phase C 静动分离 CSM 阴影角度阈值跟踪（未达阈值严格 staticShadowDrawCalls === 0）
  const lastBakedSunDir = new Float64Array([0, 1, 0]);
  let hasInitialBakedCsm = false;
  let lastBakedAnchorId = resolveDayTimeAnchorId(currentHour);
  let lastAngleDeltaDeg = 0;
  let staticCsmRefreshCount = 0;
  let lastFrameStaticShadowDrawCalls = 0;
  let lastCsmRefreshReason = 'none';
  let csmRefreshListener = typeof onCsmStaticRefresh === 'function' ? onCsmStaticRefresh : null;
  let disposed = false;

  function registerPreset(rawPreset) {
    const compiled = createCompiledPreset(rawPreset);
    presetMap.set(compiled.daytimeId, compiled);
    return compiled.daytimeId;
  }

  function setActivePreset(daytimeId, { transitionSec = 0 } = {}) {
    const next = presetMap.get(String(daytimeId));
    if (!next) throw new Error(`未注册的昼夜预设: ${daytimeId}`);
    if (next.daytimeId === activePreset.daytimeId) return activePreset.daytimeId;
    const dur = Math.max(0, sanitizeFinite(transitionSec, 0));
    if (dur > 0.01) {
      prevPreset = activePreset;
      blendDuration = dur;
      blendElapsed = 0;
    } else {
      prevPreset = null;
      blendDuration = 0;
      blendElapsed = 0;
    }
    activePreset = next;
    evaluateNow('preset_changed');
    return activePreset.daytimeId;
  }

  function evaluateNow(explicitReason = null) {
    extractPresetSampleInto(activePreset, currentHour, sampleCurr);
    if (prevPreset && blendDuration > 0) {
      const alpha = clamp(blendElapsed / blendDuration, 0, 1);
      extractPresetSampleInto(prevPreset, currentHour, samplePrev);
      const lerp = (a, b) => a + (b - a) * alpha;
      sampleOut.elevationDeg = lerp(samplePrev.elevationDeg, sampleCurr.elevationDeg);
      sampleOut.azimuthDeg = lerp(samplePrev.azimuthDeg, sampleCurr.azimuthDeg);
      sampleOut.sunIntensity = lerp(samplePrev.sunIntensity, sampleCurr.sunIntensity);
      sampleOut.exposure = lerp(samplePrev.exposure, sampleCurr.exposure);
      sampleOut.isNightMoon = alpha >= 0.5 ? sampleCurr.isNightMoon : samplePrev.isNightMoon;
      for (let i = 0; i < 3; i += 1) {
        sampleOut.sunColor[i] = lerp(samplePrev.sunColor[i], sampleCurr.sunColor[i]);
        sampleOut.ambientColor[i] = lerp(samplePrev.ambientColor[i], sampleCurr.ambientColor[i]);
        sampleOut.fogFarColor[i] = lerp(samplePrev.fogFarColor[i], sampleCurr.fogFarColor[i]);
        sampleOut.fogMieColor[i] = lerp(samplePrev.fogMieColor[i], sampleCurr.fogMieColor[i]);
      }
      directionFromAzEl(sampleOut.azimuthDeg, sampleOut.elevationDeg, sampleOut.sunDir);
      if (alpha >= 1) {
        prevPreset = null;
        blendDuration = 0;
      }
    } else {
      sampleOut.elevationDeg = sampleCurr.elevationDeg;
      sampleOut.azimuthDeg = sampleCurr.azimuthDeg;
      sampleOut.sunIntensity = sampleCurr.sunIntensity;
      sampleOut.exposure = sampleCurr.exposure;
      sampleOut.isNightMoon = sampleCurr.isNightMoon;
      sampleOut.sunDir.set(sampleCurr.sunDir);
      sampleOut.sunColor.set(sampleCurr.sunColor);
      sampleOut.ambientColor.set(sampleCurr.ambientColor);
      sampleOut.fogFarColor.set(sampleCurr.fogFarColor);
      sampleOut.fogMieColor.set(sampleCurr.fogMieColor);
    }

    const currAnchor = resolveDayTimeAnchorId(currentHour);
    const thresholdDeg = activePreset.csmStaticUpdateAngleDeg;
    const angleDelta = hasInitialBakedCsm ? angleBetweenVec3Deg(lastBakedSunDir, sampleOut.sunDir) : 999;
    lastAngleDeltaDeg = hasInitialBakedCsm ? Number(angleDelta.toFixed(4)) : 0;

    let refreshReason = 'none';
    if (!hasInitialBakedCsm) {
      refreshReason = 'initial_bake';
    } else if (explicitReason === 'preset_changed') {
      refreshReason = 'preset_changed';
    } else if (currAnchor !== lastBakedAnchorId) {
      refreshReason = 'anchor_changed';
    } else if (angleDelta >= thresholdDeg) {
      refreshReason = 'sun_angle_threshold';
    }

    if (refreshReason !== 'none') {
      hasInitialBakedCsm = true;
      lastBakedSunDir.set(sampleOut.sunDir);
      lastBakedAnchorId = currAnchor;
      staticCsmRefreshCount += 1;
      lastFrameStaticShadowDrawCalls = 1;
      lastCsmRefreshReason = refreshReason;

      if (csmShadowSystem && typeof csmShadowSystem.setSunDirection === 'function') {
        csmShadowSystem.setSunDirection({
          x: sampleOut.sunDir[0],
          y: sampleOut.sunDir[1],
          z: sampleOut.sunDir[2],
        });
      }
      if (csmRefreshListener) {
        csmRefreshListener({
          reason: refreshReason,
          angleDeltaDeg: lastAngleDeltaDeg,
          thresholdDeg,
          anchorId: currAnchor,
          hour: currentHour,
        });
      }
    } else {
      // 太阳角度未达阈值且未跨时段锚点：静态 CSM 严格 0 DrawCall！
      lastFrameStaticShadowDrawCalls = 0;
      lastCsmRefreshReason = 'none';
    }

    return getFrameState();
  }

  function setTimeOfDay(hours0to24) {
    currentHour = wrapHour24(hours0to24);
    return evaluateNow();
  }

  function jumpToAnchor(anchorId) {
    const anchor = DAYTIME_ANCHORS[String(anchorId).toLowerCase()];
    if (!anchor) throw new Error(`未知昼夜时段锚点: ${anchorId}`);
    return setTimeOfDay(anchor.hour);
  }

  function update(dtSec = 1 / 60) {
    if (disposed) return getFrameState();
    const dt = Math.max(0, Math.min(0.25, sanitizeFinite(dtSec, 0)));
    if (prevPreset && blendDuration > 0) {
      blendElapsed += dt;
    }
    if (playing && dt > 0) {
      const hoursPerSec = (24.0 / activePreset.cycleDurationSec) * timeScale;
      currentHour = wrapHour24(currentHour + hoursPerSec * dt);
    }
    return evaluateNow();
  }

  function setCsmStaticUpdateAngleDeg(deg) {
    activePreset.csmStaticUpdateAngleDeg = Math.max(0.5, sanitizeFinite(deg, 3.0));
    activePreset.raw.csmStaticUpdateAngleDeg = activePreset.csmStaticUpdateAngleDeg;
  }

  function setAutoAdvance(flag) {
    playing = Boolean(flag);
  }

  function setTimeScale(scale) {
    timeScale = Math.max(0, sanitizeFinite(scale, 1.0));
  }

  function getFrameState() {
    const anchorId = resolveDayTimeAnchorId(currentHour);
    return {
      activePresetId: activePreset.daytimeId,
      activePresetName: activePreset.name,
      hour: Number(currentHour.toFixed(4)),
      anchorId,
      anchorLabel: DAYTIME_ANCHORS[anchorId]?.label || anchorId,
      elevationDeg: Number(sampleOut.elevationDeg.toFixed(3)),
      azimuthDeg: Number(sampleOut.azimuthDeg.toFixed(3)),
      sunDir: [sampleOut.sunDir[0], sampleOut.sunDir[1], sampleOut.sunDir[2]],
      sunColor: [sampleOut.sunColor[0], sampleOut.sunColor[1], sampleOut.sunColor[2]],
      sunIntensity: Number(sampleOut.sunIntensity.toFixed(4)),
      ambientColor: [sampleOut.ambientColor[0], sampleOut.ambientColor[1], sampleOut.ambientColor[2]],
      fogFarColor: [sampleOut.fogFarColor[0], sampleOut.fogFarColor[1], sampleOut.fogFarColor[2]],
      fogMieColor: [sampleOut.fogMieColor[0], sampleOut.fogMieColor[1], sampleOut.fogMieColor[2]],
      exposure: Number(sampleOut.exposure.toFixed(4)),
      isNightMoon: sampleOut.isNightMoon,
      csmStaticUpdateAngleDeg: activePreset.csmStaticUpdateAngleDeg,
      sunAngleDeltaSinceBakeDeg: lastAngleDeltaDeg,
      staticShadowDrawCalls: lastFrameStaticShadowDrawCalls,
      csmRefreshReason: lastCsmRefreshReason,
    };
  }

  function exportActivePresetJson() {
    return JSON.stringify(activePreset.raw, null, 2);
  }

  function listPresets() {
    return [...presetMap.values()].map((p) => ({
      daytimeId: p.daytimeId,
      name: p.name,
      csmStaticUpdateAngleDeg: p.csmStaticUpdateAngleDeg,
      isActive: p.daytimeId === activePreset.daytimeId,
    }));
  }

  function getDiagnostics() {
    return {
      activePresetId: activePreset.daytimeId,
      registeredPresetCount: presetMap.size,
      activePresetCount: 1, // 严格单套激活
      currentHour: Number(currentHour.toFixed(3)),
      anchorId: resolveDayTimeAnchorId(currentHour),
      csmStaticUpdateAngleDeg: activePreset.csmStaticUpdateAngleDeg,
      sunAngleDeltaSinceBakeDeg: lastAngleDeltaDeg,
      staticShadowDrawCalls: lastFrameStaticShadowDrawCalls,
      staticCsmRefreshCount,
      evaluatorRuntimeAllocations: activePreset.evaluator.getDiagnostics().runtimeAllocations,
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    playing = false;
    csmRefreshListener = null;
  }

  // 初始化首帧烘焙
  evaluateNow('initial_bake');

  return {
    registerPreset,
    setActivePreset,
    listPresets,
    setTimeOfDay,
    jumpToAnchor,
    update,
    setCsmStaticUpdateAngleDeg,
    setAutoAdvance,
    setTimeScale,
    getFrameState,
    exportActivePresetJson,
    getDiagnostics,
    dispose,
  };
}
