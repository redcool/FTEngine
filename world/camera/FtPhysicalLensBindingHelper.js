// FtPhysicalLensBindingHelper.js — 物理透镜相机参数修正、跨层 9 字段同步绑定与只读状态快照拼装助手（<=120L，零 DOM/Three/空 catch）。

import { sanitizeFinite, clampScalar, clamp01 } from '../../core/NumericGuards.js';
import { FT_LENS_ACCUM_MODES } from './FtLensTemporalAccumController.js';
import {
  FT_PHYSICAL_LENS_STATE_SCHEMA,
  FT_CAMERA_TYPES,
  FT_LENS_PROJECTION_MODELS,
  FT_LOCAL_LENS_MODES,
  FT_PHYSICAL_LENS_SENSOR_PRESETS,
  computeDerivedLensOptics,
} from './FtPhysicalLensPresets.js';

export function readPoint3Into(source, outVec3) {
  if (Array.isArray(source) && source.length >= 3) {
    outVec3[0] = sanitizeFinite(source[0], 0);
    outVec3[1] = sanitizeFinite(source[1], 0);
    outVec3[2] = sanitizeFinite(source[2], 0);
    return true;
  }
  if (source && typeof source === 'object') {
    outVec3[0] = sanitizeFinite(source.x, 0);
    outVec3[1] = sanitizeFinite(source.y, 0);
    outVec3[2] = sanitizeFinite(source.z, 0);
    return true;
  }
  return false;
}

/** 校验并原位更新物理透镜光学参数（同步更新光圈时间累积帧目标）。 */
export function applyPhysicalLensParamsPatch(params, patch, { minFocusM, maxFocusM, accumController }) {
  if (!patch || typeof patch !== 'object') return false;
  if (patch.projectionModel && Object.values(FT_LENS_PROJECTION_MODELS).includes(patch.projectionModel)) params.projectionModel = patch.projectionModel;
  if (patch.sensorPreset && FT_PHYSICAL_LENS_SENSOR_PRESETS[patch.sensorPreset]) params.sensorPreset = patch.sensorPreset;
  if (patch.focalLengthMm !== undefined) params.focalLengthMm = clampScalar(sanitizeFinite(patch.focalLengthMm, params.focalLengthMm), 8, 400);
  if (patch.fStop !== undefined) params.fStop = clampScalar(sanitizeFinite(patch.fStop, params.fStop), 0.95, 32);
  let focusUpdated = false;
  if (patch.focusDistanceM !== undefined) {
    params.focusDistanceM = clampScalar(sanitizeFinite(patch.focusDistanceM, params.focusDistanceM), minFocusM, maxFocusM);
    focusUpdated = true;
  }
  if (patch.apertureBlades !== undefined) params.apertureBlades = clampScalar(Math.trunc(sanitizeFinite(patch.apertureBlades, params.apertureBlades)), 5, 12);
  if (patch.anamorphicRatio !== undefined) params.anamorphicRatio = clampScalar(sanitizeFinite(patch.anamorphicRatio, params.anamorphicRatio), 1.0, 2.5);
  if (patch.catsEyeVignette !== undefined) params.catsEyeVignette = clamp01(sanitizeFinite(patch.catsEyeVignette, params.catsEyeVignette));
  if (patch.chromaticAberration !== undefined) params.chromaticAberration = clamp01(sanitizeFinite(patch.chromaticAberration, params.chromaticAberration));
  if (patch.distortionK1 !== undefined) params.distortionK1 = clampScalar(sanitizeFinite(patch.distortionK1, params.distortionK1), -0.8, 0.8);
  if (patch.paniniD !== undefined) params.paniniD = clamp01(sanitizeFinite(patch.paniniD, params.paniniD));
  if (patch.fisheyeStrength !== undefined) params.fisheyeStrength = clamp01(sanitizeFinite(patch.fisheyeStrength, params.fisheyeStrength));
  if (patch.accumTargetFrames !== undefined && accumController) {
    params.accumTargetFrames = accumController.setTargetFrames(patch.accumTargetFrames);
  }
  return focusUpdated;
}

/** 将 L3 组件参数零耦合同步至可选绑定的小孔 CameraComponent 与 L0 FtPhysicalLensCamera（完整保留 9 处字段映射）。 */
export function syncPhysicalLensExternalBindings({
  pinholeCamera, lensCore, params, localLens, cameraType, localLensMode,
}) {
  const { verticalFovDeg } = computeDerivedLensOptics(params);
  if (pinholeCamera && typeof pinholeCamera.setProjection === 'function') {
    pinholeCamera.setProjection({ fovDegrees: clampScalar(verticalFovDeg, 20, 110) });
  }
  if (lensCore && typeof lensCore.updateParams === 'function') {
    const isPhys = cameraType === FT_CAMERA_TYPES.PHYSICAL_LENS;
    lensCore.updateParams({
      ...params,
      cameraType,
      sensorFormat: params.sensorPreset,
      apertureFStop: params.fStop,
      focusDistanceMeters: params.focusDistanceM,
      projectionModel: isPhys ? params.projectionModel : FT_LENS_PROJECTION_MODELS.PINHOLE,
      paniniCompression: params.paniniD,
      bladeCount: params.apertureBlades,
      temporalSamples: params.accumTargetFrames,
      localLensMode: isPhys ? localLensMode : FT_LOCAL_LENS_MODES.NONE,
      ...(localLens?.lensRadiusNdc >= 0.1 ? { localLensRadius: localLens.lensRadiusNdc } : {}),
      ...(Number.isFinite(localLens?.eyeboxOffsetX) || Number.isFinite(localLens?.eyeboxOffsetY)
        ? { eyeboxParallax: [localLens.eyeboxOffsetX || 0, localLens.eyeboxOffsetY || 0] } : {}),
      ...(Number.isFinite(localLens?.magnification) ? { scopeMagnification: localLens.magnification } : {}),
    });
  }
}

/** 生成标准只读物理透镜状态快照 ft.camera.physical-lens-state/v1。 */
export function buildPhysicalLensStateSnapshot({
  cameraType, presetId, params, localLensMode, localLens, accumState,
  targetFocusDistanceM, focusVelocityMps, hasRackTarget, originShift, disposed,
}) {
  const { sensor, verticalFovDeg, horizontalFovDeg, apertureRadiusM, hyperfocalDistanceM } = computeDerivedLensOptics(params);
  const isPhysical = cameraType === FT_CAMERA_TYPES.PHYSICAL_LENS;
  const effScale = isPhysical && accumState.mode === FT_LENS_ACCUM_MODES.TEMPORAL_STOCHASTIC ? apertureRadiusM : 0;
  return Object.freeze({
    schema: FT_PHYSICAL_LENS_STATE_SCHEMA,
    cameraType, presetId,
    projectionModel: isPhysical ? params.projectionModel : FT_LENS_PROJECTION_MODELS.PINHOLE,
    sensorPreset: params.sensorPreset, sensorWidthMm: sensor.widthMm, sensorHeightMm: sensor.heightMm,
    focalLengthMm: params.focalLengthMm, fStop: params.fStop,
    focusDistanceM: params.focusDistanceM, targetFocusDistanceM,
    rackFocusActive: Boolean(hasRackTarget || Math.abs(params.focusDistanceM - targetFocusDistanceM) > 1e-3),
    rackFocusVelocityMps: focusVelocityMps,
    verticalFovDeg, horizontalFovDeg, apertureRadiusM, hyperfocalDistanceM,
    apertureBlades: params.apertureBlades, anamorphicRatio: params.anamorphicRatio,
    catsEyeVignette: params.catsEyeVignette, chromaticAberration: params.chromaticAberration,
    distortionK1: params.distortionK1, paniniD: params.paniniD, fisheyeStrength: params.fisheyeStrength,
    localLensMode: isPhysical ? localLensMode : FT_LOCAL_LENS_MODES.NONE,
    localLens: Object.freeze({ ...localLens }),
    temporalAccum: Object.freeze({
      ...accumState,
      apertureOffsetMeters: [accumState.jitterDisk[0] * effScale, accumState.jitterDisk[1] * effScale],
    }),
    originShift: [originShift[0], originShift[1], originShift[2]],
    disposed,
  });
}
