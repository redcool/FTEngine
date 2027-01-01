// ToneMapping.js — L2 渲染域三档电影级色调映射 + 零额外 Pass ColorGrading 256×16 Strip LUT 控制器（FTEngine v0.35.0.0 · <=320L）。
// 职责：作为薄编排器统一调度色调预设平滑过渡、256×16 LUT 按需缓存与热切，算子/着色器与 LUT 解包分别收口在 ToneMappingOperatorsAndShaders 与 ToneMappingLutToolkit。

import { clampDrsUv, computeDrsSubrectLayout } from '../common/DrsViewportAndUvMath.js';
import { GLSL300_COMMON_LUMA_SMOOTHSTEP_SNIPPET } from '../common/ShaderLibTools.js';
import {
  INTERIOR_MIN_AMBIENT_FLOOR_GUARD,
  TONE_MAP_OPERATORS,
  TONE_MAP_PRESETS,
  GLSL300_TONEMAPPING_SNIPPET,
  WGSL_TONEMAPPING_SNIPPET,
  clampUnitScalar,
  evaluateGtToneChannel,
  evaluateAcesFilmChannel,
  evaluateLottesChannel,
} from './ToneMappingOperatorsAndShaders.js';
import {
  COLOR_GRADING_LUT_SAMPLER_CONTRACT,
  COLOR_GRADING_LUT_PRESETS,
  generateProceduralStripLut256x16,
  evaluateStripLut256x16Rgb,
  resolveColorGradingLutResource,
  evaluateToneMapRgb,
} from './ToneMappingLutToolkit.js';

export {
  INTERIOR_MIN_AMBIENT_FLOOR_GUARD,
  COLOR_GRADING_LUT_SAMPLER_CONTRACT,
  COLOR_GRADING_LUT_PRESETS,
  TONE_MAP_OPERATORS,
  TONE_MAP_PRESETS,
  evaluateGtToneChannel,
  evaluateAcesFilmChannel,
  evaluateLottesChannel,
  generateProceduralStripLut256x16,
  evaluateStripLut256x16Rgb,
  resolveColorGradingLutResource,
  evaluateToneMapRgb,
  GLSL300_TONEMAPPING_SNIPPET,
  WGSL_TONEMAPPING_SNIPPET,
};

function cloneTonePreset(preset) {
  return {
    id: String(preset?.id || 'custom'),
    operator: Object.values(TONE_MAP_OPERATORS).includes(preset?.operator) ? preset.operator : TONE_MAP_OPERATORS.GT_TONE,
    exposure: Number.isFinite(Number(preset?.exposure)) ? Number(preset.exposure) : 1.06,
    contrast: Number.isFinite(Number(preset?.contrast)) ? Number(preset.contrast) : 1.02,
    warmthTint: Array.isArray(preset?.warmthTint) ? [...preset.warmthTint] : [1, 1, 1],
    saturation: Number.isFinite(Number(preset?.saturation)) ? Number(preset.saturation) : 1.0,
    interiorMinAmbientFloor: Math.max(
      INTERIOR_MIN_AMBIENT_FLOOR_GUARD,
      Number(preset?.interiorMinAmbientFloor) || INTERIOR_MIN_AMBIENT_FLOOR_GUARD
    ),
    lutPresetId: String(preset?.lutPresetId || 'neutral'),
  };
}

/**
 * 创建运行期色调映射 + 零额外 Pass ColorGrading 256×16 LUT 平滑过渡控制器。
 */
export function createToneMappingController({
  initialPreset = TONE_MAP_PRESETS.STEEL_VILLAGE_DAWN,
  initialLutPresetId = null,
  lutIntensity = 0.9,
  lutEnabled = true,
} = {}) {
  let current = cloneTonePreset(initialPreset);
  let startState = cloneTonePreset(current);
  let targetState = cloneTonePreset(current);
  let transitionDuration = 0;
  let transitionElapsed = 0;
  let transitioning = false;

  // 256×16 ColorGrading Strip LUT 平滑过渡状态（默认 0.4s，0 额外 Pass / 0 额外 RT）
  let activeLutId = String(initialLutPresetId || current.lutPresetId || 'steelbone_morning');
  let targetLutId = activeLutId;
  let lutBlend = 1.0;
  let lutTransitionDuration = 0;
  let lutTransitionElapsed = 0;
  let lutTransitioning = false;
  const parsedLutIntensity = Number(lutIntensity);
  let activeLutIntensity = lutEnabled === false ? 0.0 : clampUnitScalar(Number.isFinite(parsedLutIntensity) ? parsedLutIntensity : 0.9);
  const lutCache = new Map();

  function getOrBuildProceduralLut(presetId) {
    const key = String(presetId || 'neutral');
    if (!lutCache.has(key)) {
      lutCache.set(key, generateProceduralStripLut256x16(key));
    }
    return lutCache.get(key);
  }

  // 仅当启用 LUT 且强度 > 0 时按需构建，lutEnabled: false 或 lutIntensity === 0 严格 0 VRAM
  if (activeLutIntensity > 1e-4) {
    getOrBuildProceduralLut(activeLutId);
  }

  function resolvePreset(presetOrId) {
    if (typeof presetOrId === 'string') {
      const matched = Object.values(TONE_MAP_PRESETS).find((preset) => preset.id === presetOrId);
      if (matched) return cloneTonePreset(matched);
    }
    return cloneTonePreset(presetOrId || current);
  }

  function transitionLutPreset(lutPresetId, durationSeconds = 0.4) {
    const found =
      Object.values(COLOR_GRADING_LUT_PRESETS).find((preset) => preset.id === lutPresetId) || COLOR_GRADING_LUT_PRESETS.NEUTRAL;
    getOrBuildProceduralLut(found.id);
    const parsedDur = Number(durationSeconds);
    const safeDuration = Math.max(0, Number.isFinite(parsedDur) ? parsedDur : 0.4);
    if (safeDuration <= 1e-4 || found.id === activeLutId) {
      activeLutId = found.id;
      targetLutId = found.id;
      current.lutPresetId = found.id;
      lutBlend = 1.0;
      lutTransitionDuration = 0;
      lutTransitionElapsed = 0;
      lutTransitioning = false;
      return getState();
    }
    targetLutId = found.id;
    lutTransitionDuration = safeDuration;
    lutTransitionElapsed = 0;
    lutBlend = 0.0;
    lutTransitioning = true;
    return getState();
  }

  function transitionToPreset(presetOrId, durationSeconds = 0.6) {
    const next = resolvePreset(presetOrId);
    const safeDuration = Math.max(0, Number(durationSeconds) || 0);
    if (next.lutPresetId && next.lutPresetId !== targetLutId) {
      transitionLutPreset(next.lutPresetId, Math.min(0.4, safeDuration));
    }
    if (safeDuration <= 1e-4) {
      current = next;
      startState = cloneTonePreset(next);
      targetState = cloneTonePreset(next);
      transitioning = false;
      transitionDuration = 0;
      transitionElapsed = 0;
      return getState();
    }
    startState = cloneTonePreset(current);
    targetState = next;
    transitionDuration = safeDuration;
    transitionElapsed = 0;
    transitioning = true;
    return getState();
  }

  function setLutIntensity(intensity) {
    const parsed = Number(intensity);
    activeLutIntensity = Number.isFinite(parsed) ? clampUnitScalar(parsed) : activeLutIntensity;
    return activeLutIntensity;
  }

  function setOperator(operator) {
    if (Object.values(TONE_MAP_OPERATORS).includes(operator)) {
      current.operator = operator;
      targetState.operator = operator;
    }
    return current.operator;
  }

  function setInteriorMinAmbientFloor(floorValue) {
    const clamped = Math.max(INTERIOR_MIN_AMBIENT_FLOOR_GUARD, Number(floorValue) || INTERIOR_MIN_AMBIENT_FLOOR_GUARD);
    current.interiorMinAmbientFloor = clamped;
    targetState.interiorMinAmbientFloor = clamped;
    return clamped;
  }

  function update(deltaSeconds = 1 / 60) {
    const safeDt = Math.max(0, Number(deltaSeconds) || 0);
    if (transitioning) {
      transitionElapsed = Math.min(transitionDuration, transitionElapsed + safeDt);
      const rawT = transitionDuration > 0 ? transitionElapsed / transitionDuration : 1;
      const smoothT = rawT * rawT * (3 - 2 * rawT);

      current.exposure = Number((startState.exposure + (targetState.exposure - startState.exposure) * smoothT).toFixed(5));
      current.contrast = Number((startState.contrast + (targetState.contrast - startState.contrast) * smoothT).toFixed(5));
      current.saturation = Number((startState.saturation + (targetState.saturation - startState.saturation) * smoothT).toFixed(5));
      current.interiorMinAmbientFloor = Number(
        Math.max(
          INTERIOR_MIN_AMBIENT_FLOOR_GUARD,
          startState.interiorMinAmbientFloor + (targetState.interiorMinAmbientFloor - startState.interiorMinAmbientFloor) * smoothT
        ).toFixed(5)
      );
      for (let channel = 0; channel < 3; channel += 1) {
        current.warmthTint[channel] = Number(
          (startState.warmthTint[channel] + (targetState.warmthTint[channel] - startState.warmthTint[channel]) * smoothT).toFixed(5)
        );
      }

      if (transitionElapsed >= transitionDuration) {
        current.id = targetState.id;
        current.operator = targetState.operator;
        transitioning = false;
      }
    }

    if (lutTransitioning) {
      lutTransitionElapsed = Math.min(lutTransitionDuration, lutTransitionElapsed + safeDt);
      const rawLutT = lutTransitionDuration > 0 ? lutTransitionElapsed / lutTransitionDuration : 1;
      lutBlend = Number((rawLutT * rawLutT * (3 - 2 * rawLutT)).toFixed(4));
      if (lutTransitionElapsed >= lutTransitionDuration) {
        activeLutId = targetLutId;
        current.lutPresetId = targetLutId;
        lutBlend = 1.0;
        lutTransitioning = false;
      }
    }
    return getState();
  }

  function getState() {
    let lutMemoryBytes = 0;
    for (const entry of lutCache.values()) {
      lutMemoryBytes += entry?.byteLength || 0;
    }
    return {
      ...current,
      warmthTint: [...current.warmthTint],
      transitioning,
      transitionProgress: transitionDuration > 0 ? Number((transitionElapsed / transitionDuration).toFixed(4)) : 1,
      colorGrading: {
        mergedIntoToneMappingPass: true,
        extraPasses: 0,
        extraRenderTargets: 0,
        lutEnabled: activeLutIntensity > 1e-4,
        lutMemoryBytes,
        activeLutId,
        targetLutId,
        lutBlend,
        lutTransitioning,
        lutIntensity: activeLutIntensity,
        sampler: { ...COLOR_GRADING_LUT_SAMPLER_CONTRACT },
      },
    };
  }

  function evaluateWithActiveLut(rgb, extra = {}) {
    const baseOptions = {
      operator: current.operator,
      exposure: current.exposure,
      warmthTint: current.warmthTint,
      interiorMinAmbientFloor: current.interiorMinAmbientFloor,
      ...extra,
    };
    const useLut = extra.applyLut !== false && activeLutIntensity > 1e-4;
    if (!useLut) return evaluateToneMapRgb(rgb, baseOptions);

    const colorA = evaluateToneMapRgb(rgb, { ...baseOptions, lutData: getOrBuildProceduralLut(activeLutId), lutIntensity: activeLutIntensity });
    if (!lutTransitioning || activeLutId === targetLutId) return colorA;
    const colorB = evaluateToneMapRgb(rgb, { ...baseOptions, lutData: getOrBuildProceduralLut(targetLutId), lutIntensity: activeLutIntensity });
    return [
      Number((colorA[0] + (colorB[0] - colorA[0]) * lutBlend).toFixed(5)),
      Number((colorA[1] + (colorB[1] - colorA[1]) * lutBlend).toFixed(5)),
      Number((colorA[2] + (colorB[2] - colorA[2]) * lutBlend).toFixed(5)),
    ];
  }

  return {
    transitionToPreset,
    transitionLutPreset,
    setLutIntensity,
    setOperator,
    setInteriorMinAmbientFloor,
    getActiveLutData: () => getOrBuildProceduralLut(activeLutId),
    getTargetLutData: () => getOrBuildProceduralLut(targetLutId),
    resolveLutResource: (presetId, opts) => resolveColorGradingLutResource(presetId || activeLutId, opts),
    update,
    evaluateRgb: evaluateWithActiveLut,
    getState,
    clampDrsUv,
    computeDrsSubrectLayout,
    shaders: {
      glsl300: `${GLSL300_COMMON_LUMA_SMOOTHSTEP_SNIPPET}\n${GLSL300_TONEMAPPING_SNIPPET}`,
      wgsl: WGSL_TONEMAPPING_SNIPPET,
    },
  };
}
