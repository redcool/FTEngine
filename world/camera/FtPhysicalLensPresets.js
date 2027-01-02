// FtPhysicalLensPresets.js — 游戏级物理透镜相机常量、传感器画幅、7 套工业/局部光学预设与薄透镜解析公式（<=120L，零 DOM/Three）。

import { sanitizeFinite } from '../../core/NumericGuards.js';

export const FT_PHYSICAL_LENS_STATE_SCHEMA = 'ft.camera.physical-lens-state/v1';

export const FT_CAMERA_TYPES = Object.freeze({
  PINHOLE: 'pinhole',
  PHYSICAL_LENS: 'physical_lens',
});

export const FT_LENS_PROJECTION_MODELS = Object.freeze({
  PINHOLE: 'pinhole',
  PANINI: 'panini',
  FISHEYE: 'fisheye',
  CYLINDRICAL: 'cylindrical',
});

export const FT_LOCAL_LENS_MODES = Object.freeze({
  NONE: 'none',
  SNIPER_SCOPE: 'sniper_scope',
  CONVEX_MIRROR: 'convex_mirror',
  CRYSTAL_BALL: 'crystal_ball',
});

export const FT_PHYSICAL_LENS_SENSOR_PRESETS = Object.freeze({
  full_frame: Object.freeze({ widthMm: 36.0, heightMm: 24.0 }),
  super35: Object.freeze({ widthMm: 24.89, heightMm: 18.66 }),
  imax: Object.freeze({ widthMm: 70.41, heightMm: 52.63 }),
});

/** 6 大工业级标准镜头预设（与渲染管线 FtPhysicalLensCamera 1:1 对齐）+ 魔法水晶球局部透镜预设。 */
export const FT_PHYSICAL_LENS_PRESETS = Object.freeze({
  '24mm_wide_panini': Object.freeze({
    projectionModel: 'panini', sensorPreset: 'full_frame', focalLengthMm: 24, fStop: 5.6, focusDistanceM: 12,
    apertureBlades: 7, anamorphicRatio: 1.0, catsEyeVignette: 0.15, chromaticAberration: 0.08,
    distortionK1: -0.04, paniniD: 0.72, fisheyeStrength: 0, accumTargetFrames: 4, localLensMode: 'none',
  }),
  '50mm_anamorphic_cinema': Object.freeze({
    projectionModel: 'pinhole', sensorPreset: 'super35', focalLengthMm: 50, fStop: 1.8, focusDistanceM: 8,
    apertureBlades: 7, anamorphicRatio: 2.0, catsEyeVignette: 0.48, chromaticAberration: 0.22,
    distortionK1: -0.06, paniniD: 0, fisheyeStrength: 0, accumTargetFrames: 8, localLensMode: 'none',
  }),
  '85mm_portrait_bokeh': Object.freeze({
    projectionModel: 'pinhole', sensorPreset: 'full_frame', focalLengthMm: 85, fStop: 1.4, focusDistanceM: 4.5,
    apertureBlades: 9, anamorphicRatio: 1.0, catsEyeVignette: 0.35, chromaticAberration: 0.12,
    distortionK1: 0.02, paniniD: 0, fisheyeStrength: 0, accumTargetFrames: 12, localLensMode: 'none',
  }),
  '14mm_fisheye_dome': Object.freeze({
    projectionModel: 'fisheye', sensorPreset: 'full_frame', focalLengthMm: 14, fStop: 4.0, focusDistanceM: 6,
    apertureBlades: 6, anamorphicRatio: 1.0, catsEyeVignette: 0.25, chromaticAberration: 0.28,
    distortionK1: -0.35, paniniD: 0, fisheyeStrength: 1.0, accumTargetFrames: 4, localLensMode: 'none',
  }),
  'sniper_scope_lens': Object.freeze({
    projectionModel: 'pinhole', sensorPreset: 'full_frame', focalLengthMm: 180, fStop: 2.8, focusDistanceM: 60,
    apertureBlades: 8, anamorphicRatio: 1.0, catsEyeVignette: 0.32, chromaticAberration: 0.14,
    distortionK1: 0.04, paniniD: 0, fisheyeStrength: 0, accumTargetFrames: 4, localLensMode: 'sniper_scope',
  }),
  'convex_rear_mirror': Object.freeze({
    projectionModel: 'cylindrical', sensorPreset: 'super35', focalLengthMm: 18, fStop: 8.0, focusDistanceM: 15,
    apertureBlades: 6, anamorphicRatio: 1.0, catsEyeVignette: 0.12, chromaticAberration: 0.05,
    distortionK1: -0.22, paniniD: 0, fisheyeStrength: 0, accumTargetFrames: 4, localLensMode: 'convex_mirror',
  }),
  'magic_crystal_ball': Object.freeze({
    projectionModel: 'fisheye', sensorPreset: 'full_frame', focalLengthMm: 28, fStop: 2.0, focusDistanceM: 2.5,
    apertureBlades: 9, anamorphicRatio: 1.0, catsEyeVignette: 0.28, chromaticAberration: 0.35,
    distortionK1: -0.45, paniniD: 0, fisheyeStrength: 0.85, accumTargetFrames: 8, localLensMode: 'crystal_ball',
  }),
});

export function buildDefaultLocalLensParams(mode) {
  if (mode === FT_LOCAL_LENS_MODES.SNIPER_SCOPE) {
    return {
      kind: 'sniper_scope', dualRenderPip: true, magnification: 8.0, pipRenderScale: 0.75,
      lensRadiusNdc: 0.38, eyeboxReliefMm: 85, eyeboxOffsetX: 0, eyeboxOffsetY: 0,
      eyeboxVignetteHardness: 0.85, eyeboxBlackoutFactor: 0, innerClearRadiusNdc: 0.38, reticleScale: 1.0,
    };
  }
  if (mode === FT_LOCAL_LENS_MODES.CONVEX_MIRROR) {
    return {
      kind: 'convex_mirror', curvatureRadiusM: 1.25, horizontalFovDeg: 135,
      flipHorizontal: true, mirrorEdgeDistortion: 0.42, lensRadiusNdc: 0.32,
    };
  }
  if (mode === FT_LOCAL_LENS_MODES.CRYSTAL_BALL) {
    return {
      kind: 'crystal_ball', ior: 1.52, refractionStrength: 0.78,
      sphericalInversion: true, fresnelRimStrength: 0.65, lensRadiusNdc: 0.28,
    };
  }
  return { kind: 'none', lensRadiusNdc: 0 };
}

export function computeDerivedLensOptics(params) {
  const sensor = FT_PHYSICAL_LENS_SENSOR_PRESETS[params.sensorPreset] || FT_PHYSICAL_LENS_SENSOR_PRESETS.full_frame;
  const verticalFovDeg = (2 * Math.atan(sensor.heightMm / (2 * params.focalLengthMm)) * 180) / Math.PI;
  const horizontalFovDeg = (2 * Math.atan((sensor.widthMm * params.anamorphicRatio) / (2 * params.focalLengthMm)) * 180) / Math.PI;
  const apertureRadiusM = (params.focalLengthMm / (2 * params.fStop)) * 0.001;
  const hyperfocalDistanceM = ((params.focalLengthMm * params.focalLengthMm) / (params.fStop * 0.03) + params.focalLengthMm) * 0.001;
  return { sensor, verticalFovDeg, horizontalFovDeg, apertureRadiusM, hyperfocalDistanceM };
}

export function evaluateThinLensCoC(params, cameraType, subjectDistanceMeters) {
  if (cameraType === FT_CAMERA_TYPES.PINHOLE) return { cocMm: 0, cocNormalized: 0 };
  const sensor = FT_PHYSICAL_LENS_SENSOR_PRESETS[params.sensorPreset] || FT_PHYSICAL_LENS_SENSOR_PRESETS.full_frame;
  const fMm = params.focalLengthMm;
  const focusMm = Math.max(fMm + 1, params.focusDistanceM * 1000);
  const subjMm = Math.max(10, sanitizeFinite(subjectDistanceMeters, params.focusDistanceM) * 1000);
  const cocMm = (fMm / params.fStop) * (fMm / (focusMm - fMm)) * (Math.abs(subjMm - focusMm) / subjMm);
  return { cocMm, cocNormalized: cocMm / sensor.heightMm };
}
