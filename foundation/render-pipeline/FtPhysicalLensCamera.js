// FtPhysicalLensCamera.js — L0 物理透镜相机核心状态机（保留小孔 FTCamera 100% 不动，独立提供 6 套电影预设 + 曲面投影 + 光圈累积，<=300L）。
// 严守 L0 零跨上级目录导入、零 DOM、零 Web3D 框架，输出标准 ft.camera.physical-lens/v1 数据契约并支持 4 轮创建/销毁 +0/+0。

import {
  FT_LENS_PROJECTION_MODELS,
  FT_SENSOR_FORMATS,
  clampLensScalar,
  computeApertureJitteredPose,
  computePhysicalFovDegrees,
  computeThinLensCoCDiameter,
  projectPointWithLensModel,
} from './FtPhysicalLensMath.js';

export const FT_PHYSICAL_LENS_SCHEMA = 'ft.camera.physical-lens/v1';

export const FT_LOCAL_LENS_MODES = Object.freeze({
  NONE: 'none',
  SNIPER_SCOPE: 'sniper_scope',
  CONVEX_MIRROR: 'convex_mirror',
});

function buildLensPreset(id, label, overrides) {
  return Object.freeze({
    id, label,
    sensorFormat: 'full_frame', focalLengthMm: 50, apertureFStop: 2.8, focusDistanceMeters: 6.0,
    projectionModel: FT_LENS_PROJECTION_MODELS.PINHOLE, paniniCompression: 0.0, anamorphicRatio: 1.0,
    bladeCount: 7, catsEyeVignette: 0.25, chromaticAberration: 0.12, distortionK1: 0.0,
    temporalEnabled: true, temporalSamples: 8, localLensMode: FT_LOCAL_LENS_MODES.NONE,
    localLensRadius: 0.4, scopeMagnification: 1.0,
    ...overrides,
  });
}

export const FT_PHYSICAL_LENS_PRESETS = Object.freeze({
  '24mm_wide_panini': buildLensPreset('24mm_wide_panini', '24mm 超广角 Panini 抗拉伸', {
    focalLengthMm: 24, apertureFStop: 5.6, focusDistanceMeters: 8.0,
    projectionModel: FT_LENS_PROJECTION_MODELS.PANINI, paniniCompression: 0.78, catsEyeVignette: 0.18, distortionK1: -0.02,
  }),
  '50mm_anamorphic_cinema': buildLensPreset('50mm_anamorphic_cinema', '50mm 变形宽银幕电影', {
    sensorFormat: 'super35', focalLengthMm: 50, apertureFStop: 2.0, anamorphicRatio: 2.0,
    catsEyeVignette: 0.42, chromaticAberration: 0.22, distortionK1: -0.04,
  }),
  '85mm_portrait_bokeh': buildLensPreset('85mm_portrait_bokeh', '85mm f/1.4 人像大光圈散景', {
    focalLengthMm: 85, apertureFStop: 1.4, focusDistanceMeters: 3.2, bladeCount: 9,
    catsEyeVignette: 0.35, chromaticAberration: 0.08, distortionK1: 0.01, temporalSamples: 16,
  }),
  '14mm_fisheye_dome': buildLensPreset('14mm_fisheye_dome', '14mm 穹顶等距鱼眼', {
    focalLengthMm: 14, apertureFStop: 4.0, focusDistanceMeters: 4.5,
    projectionModel: FT_LENS_PROJECTION_MODELS.FISHEYE, bladeCount: 6,
    catsEyeVignette: 0.50, chromaticAberration: 0.28, distortionK1: -0.35, temporalSamples: 4, localLensRadius: 0.45,
  }),
  sniper_scope_lens: buildLensPreset('sniper_scope_lens', '狙击镜局部光学透镜（Eyebox 视差黑圈）', {
    focalLengthMm: 135, apertureFStop: 2.8, focusDistanceMeters: 80.0, bladeCount: 8,
    catsEyeVignette: 0.55, chromaticAberration: 0.30, distortionK1: 0.14, temporalSamples: 4,
    localLensMode: FT_LOCAL_LENS_MODES.SNIPER_SCOPE, localLensRadius: 0.36, scopeMagnification: 4.0,
  }),
  convex_rear_mirror: buildLensPreset('convex_rear_mirror', '凸面广角后视镜透镜', {
    sensorFormat: 'aps_c', focalLengthMm: 18, apertureFStop: 8.0, focusDistanceMeters: 12.0,
    projectionModel: FT_LENS_PROJECTION_MODELS.CYLINDRICAL, bladeCount: 5,
    catsEyeVignette: 0.30, chromaticAberration: 0.10, distortionK1: -0.42, temporalEnabled: false, temporalSamples: 4,
    localLensMode: FT_LOCAL_LENS_MODES.CONVEX_MIRROR, localLensRadius: 0.42, scopeMagnification: 0.72,
  }),
});

const VALID_MODELS = new Set(Object.values(FT_LENS_PROJECTION_MODELS));
const VALID_LOCAL_MODES = new Set(Object.values(FT_LOCAL_LENS_MODES));

function normalizeVec3Array(v, fb) {
  return [
    Number.isFinite(Number(v?.[0] ?? v?.x)) ? Number(v?.[0] ?? v?.x) : fb[0],
    Number.isFinite(Number(v?.[1] ?? v?.y)) ? Number(v?.[1] ?? v?.y) : fb[1],
    Number.isFinite(Number(v?.[2] ?? v?.z)) ? Number(v?.[2] ?? v?.z) : fb[2],
  ];
}

/** 将物理透镜参数打包为 80B（20 floats，5×vec4）GPU Uniform 布局（WebGPU/WebGL2 双端同源）。 */
export function packPhysicalLensUniforms(snapshot, width = 1280, height = 720, outF32 = null) {
  const out = outF32 || new Float32Array(20);
  const o = snapshot?.optics || snapshot || {};
  const l = snapshot?.localLens || {};
  const modeCode = l.mode === FT_LOCAL_LENS_MODES.SNIPER_SCOPE ? 1 : (l.mode === FT_LOCAL_LENS_MODES.CONVEX_MIRROR ? 2 : 0);
  const projCode = o.projectionModel === FT_LENS_PROJECTION_MODELS.PANINI ? 1
    : (o.projectionModel === FT_LENS_PROJECTION_MODELS.FISHEYE ? 2
      : (o.projectionModel === FT_LENS_PROJECTION_MODELS.CYLINDRICAL ? 3 : 0));

  out[0] = Math.max(1, Number(width) || 1280); out[1] = Math.max(1, Number(height) || 720);
  out[2] = projCode; out[3] = modeCode;
  out[4] = clampLensScalar(o.focalLengthMm, 14, 200, 50); out[5] = clampLensScalar(o.apertureFStop, 1.2, 22.0, 2.0);
  out[6] = clampLensScalar(o.focusDistanceMeters, 0.15, 2000, 5.0); out[7] = clampLensScalar(o.sensorHeightMm, 6, 90, 24.0);
  out[8] = clampLensScalar(o.anamorphicRatio, 1.0, 2.5, 1.0); out[9] = Math.round(clampLensScalar(o.bladeCount, 5, 9, 7));
  out[10] = clampLensScalar(o.catsEyeVignette, 0.0, 1.0, 0.25); out[11] = clampLensScalar(o.paniniCompression, 0.0, 1.0, 0.0);
  out[12] = clampLensScalar(o.chromaticAberration, 0.0, 1.0, 0.1); out[13] = clampLensScalar(o.distortionK1, -0.6, 0.6, 0.0);
  out[14] = clampLensScalar(snapshot?.pose?.near, 0.02, 10, 0.1); out[15] = clampLensScalar(snapshot?.pose?.far, 10, 50000, 1000);
  out[16] = clampLensScalar(l.radius, 0.1, 0.95, 0.36); out[17] = clampLensScalar(l.eyeboxParallax?.[0], -0.5, 0.5, 0.0);
  out[18] = clampLensScalar(l.eyeboxParallax?.[1], -0.5, 0.5, 0.0); out[19] = clampLensScalar(l.magnification, 0.4, 12.0, 1.0);
  return out;
}

/** 创建独立 L0 物理透镜相机核（与原小孔 FTCamera 平行共存，零侵入）。 */
export function createFtPhysicalLensCamera({ id = 'ft_physical_lens_camera', preset = '24mm_wide_panini', params = null, pose = null } = {}) {
  const basePreset = FT_PHYSICAL_LENS_PRESETS[preset] || FT_PHYSICAL_LENS_PRESETS['24mm_wide_panini'];
  let activePresetId = basePreset.id;
  let disposed = false, activeFrameIndex = 0, temporalHistoryCount = 0;
  const listeners = new Set();

  const state = {
    sensorFormat: basePreset.sensorFormat, focalLengthMm: basePreset.focalLengthMm,
    apertureFStop: basePreset.apertureFStop, focusDistanceMeters: basePreset.focusDistanceMeters,
    projectionModel: basePreset.projectionModel, paniniCompression: basePreset.paniniCompression,
    anamorphicRatio: basePreset.anamorphicRatio, bladeCount: basePreset.bladeCount,
    catsEyeVignette: basePreset.catsEyeVignette, chromaticAberration: basePreset.chromaticAberration,
    distortionK1: basePreset.distortionK1, temporalEnabled: basePreset.temporalEnabled,
    temporalSamples: basePreset.temporalSamples, localLensMode: basePreset.localLensMode,
    localLensRadius: basePreset.localLensRadius, localLensCenter: [0.5, 0.5],
    eyeboxParallax: [0.0, 0.0], scopeMagnification: basePreset.scopeMagnification,
  };

  const curPose = {
    position: normalizeVec3Array(pose?.position, [0, 1.7, 5]),
    forward: normalizeVec3Array(pose?.forward, [0, 0, -1]),
    up: normalizeVec3Array(pose?.up, [0, 1, 0]),
    aspect: clampLensScalar(pose?.aspect, 0.3, 4.0, 16 / 9),
    near: clampLensScalar(pose?.near, 0.02, 10, 0.1),
    far: clampLensScalar(pose?.far, 10, 50000, 1000),
  };

  function emit(reason) {
    if (disposed || listeners.size === 0) return;
    const snap = getSnapshot();
    for (const fn of listeners) fn({ reason, snapshot: snap });
  }

  function applyPatch(patch, keepPresetId = false) {
    if (disposed || !patch || typeof patch !== 'object') return getSnapshot();
    if (!keepPresetId) activePresetId = 'custom';
    if (patch.sensorFormat && (FT_SENSOR_FORMATS[patch.sensorFormat] || typeof patch.sensorFormat === 'object')) state.sensorFormat = patch.sensorFormat;
    if (patch.focalLengthMm !== undefined) state.focalLengthMm = clampLensScalar(patch.focalLengthMm, 14, 200, state.focalLengthMm);
    if (patch.apertureFStop !== undefined) state.apertureFStop = clampLensScalar(patch.apertureFStop, 1.2, 22.0, state.apertureFStop);
    if (patch.focusDistanceMeters !== undefined) state.focusDistanceMeters = clampLensScalar(patch.focusDistanceMeters, 0.15, 2000, state.focusDistanceMeters);
    if (patch.projectionModel && VALID_MODELS.has(patch.projectionModel)) state.projectionModel = patch.projectionModel;
    if (patch.paniniCompression !== undefined) state.paniniCompression = clampLensScalar(patch.paniniCompression, 0, 1, state.paniniCompression);
    if (patch.anamorphicRatio !== undefined) state.anamorphicRatio = clampLensScalar(patch.anamorphicRatio, 1.0, 2.5, state.anamorphicRatio);
    if (patch.bladeCount !== undefined) state.bladeCount = Math.round(clampLensScalar(patch.bladeCount, 5, 9, state.bladeCount));
    if (patch.catsEyeVignette !== undefined) state.catsEyeVignette = clampLensScalar(patch.catsEyeVignette, 0, 1, state.catsEyeVignette);
    if (patch.chromaticAberration !== undefined) state.chromaticAberration = clampLensScalar(patch.chromaticAberration, 0, 1, state.chromaticAberration);
    if (patch.distortionK1 !== undefined) state.distortionK1 = clampLensScalar(patch.distortionK1, -0.6, 0.6, state.distortionK1);
    if (patch.temporalEnabled !== undefined) state.temporalEnabled = Boolean(patch.temporalEnabled);
    if (patch.temporalSamples !== undefined) state.temporalSamples = Math.round(clampLensScalar(patch.temporalSamples, 1, 16, state.temporalSamples));
    if (patch.localLensMode && VALID_LOCAL_MODES.has(patch.localLensMode)) state.localLensMode = patch.localLensMode;
    if (patch.localLensRadius !== undefined) state.localLensRadius = clampLensScalar(patch.localLensRadius, 0.1, 0.95, state.localLensRadius);
    if (Array.isArray(patch.localLensCenter) && patch.localLensCenter.length >= 2) {
      state.localLensCenter = [clampLensScalar(patch.localLensCenter[0], 0.05, 0.95, 0.5), clampLensScalar(patch.localLensCenter[1], 0.05, 0.95, 0.5)];
    }
    if (Array.isArray(patch.eyeboxParallax) && patch.eyeboxParallax.length >= 2) {
      state.eyeboxParallax = [clampLensScalar(patch.eyeboxParallax[0], -0.5, 0.5, 0), clampLensScalar(patch.eyeboxParallax[1], -0.5, 0.5, 0)];
    }
    if (patch.scopeMagnification !== undefined) state.scopeMagnification = clampLensScalar(patch.scopeMagnification, 0.4, 12.0, state.scopeMagnification);
    temporalHistoryCount = 0;
    emit('params_updated');
    return getSnapshot();
  }

  if (params && typeof params === 'object') applyPatch(params, false);

  function setPreset(presetId) {
    const next = FT_PHYSICAL_LENS_PRESETS[String(presetId || '')];
    if (!next) throw new Error(`未知物理透镜预设: ${presetId}`);
    activePresetId = next.id;
    applyPatch(next, true);
    state.eyeboxParallax = [0, 0];
    state.localLensCenter = [0.5, 0.5];
    emit('preset_changed');
    return getSnapshot();
  }

  function setPose(nextPose = {}) {
    if (disposed || !nextPose || typeof nextPose !== 'object') return curPose;
    if (nextPose.position) curPose.position = normalizeVec3Array(nextPose.position, curPose.position);
    if (nextPose.forward) curPose.forward = normalizeVec3Array(nextPose.forward, curPose.forward);
    if (nextPose.up) curPose.up = normalizeVec3Array(nextPose.up, curPose.up);
    if (nextPose.aspect !== undefined) curPose.aspect = clampLensScalar(nextPose.aspect, 0.3, 4.0, curPose.aspect);
    if (nextPose.near !== undefined) curPose.near = clampLensScalar(nextPose.near, 0.02, 10, curPose.near);
    if (nextPose.far !== undefined) curPose.far = clampLensScalar(nextPose.far, 10, 50000, curPose.far);
    temporalHistoryCount = 0;
    return { ...curPose, position: [...curPose.position], forward: [...curPose.forward], up: [...curPose.up] };
  }

  function evaluateCoC(depthMeters) {
    return computeThinLensCoCDiameter({
      depthMeters, focusDistanceMeters: state.focusDistanceMeters,
      focalLengthMm: state.focalLengthMm, apertureFStop: state.apertureFStop, sensorFormat: state.sensorFormat,
    });
  }

  function projectViewPoint(viewPos) {
    return projectPointWithLensModel(viewPos, {
      focalLengthMm: state.focalLengthMm, sensorFormat: state.sensorFormat,
      aspect: curPose.aspect, near: curPose.near, projectionModel: state.projectionModel, paniniCompression: state.paniniCompression,
    });
  }

  function computeFrameJitterPose(frameIndex = activeFrameIndex, overridePose = null) {
    activeFrameIndex = Math.trunc(Number(frameIndex) || 0);
    temporalHistoryCount = Math.min(state.temporalSamples, temporalHistoryCount + 1);
    return computeApertureJitteredPose(overridePose || curPose, state, activeFrameIndex);
  }

  function getSnapshot() {
    const fov = computePhysicalFovDegrees({ focalLengthMm: state.focalLengthMm, sensorFormat: state.sensorFormat, aspect: curPose.aspect });
    const cocRef = evaluateCoC(state.focusDistanceMeters * 2.0);
    return {
      schema: FT_PHYSICAL_LENS_SCHEMA, cameraType: 'FTPhysicalLensCamera', id: String(id), presetId: activePresetId,
      optics: {
        sensorFormat: typeof state.sensorFormat === 'string' ? state.sensorFormat : 'custom',
        sensorWidthMm: fov.sensorWidthMm, sensorHeightMm: fov.sensorHeightMm,
        focalLengthMm: state.focalLengthMm, apertureFStop: state.apertureFStop,
        focusDistanceMeters: state.focusDistanceMeters, vFovDeg: fov.vFovDeg, hFovDeg: fov.hFovDeg,
        hyperfocalMeters: cocRef.hyperfocalMeters, projectionModel: state.projectionModel,
        paniniCompression: state.paniniCompression, anamorphicRatio: state.anamorphicRatio,
        bladeCount: state.bladeCount, catsEyeVignette: state.catsEyeVignette,
        chromaticAberration: state.chromaticAberration, distortionK1: state.distortionK1,
      },
      temporal: { enabled: state.temporalEnabled, samples: state.temporalSamples, activeFrameIndex, accumulatedFrames: temporalHistoryCount },
      localLens: { mode: state.localLensMode, radius: state.localLensRadius, center: [...state.localLensCenter], eyeboxParallax: [...state.eyeboxParallax], magnification: state.scopeMagnification },
      pose: { position: [...curPose.position], forward: [...curPose.forward], up: [...curPose.up], aspect: curPose.aspect, near: curPose.near, far: curPose.far },
      disposed,
    };
  }

  return {
    id: String(id), setPreset, updateParams: (patch) => applyPatch(patch, false), setPose,
    evaluateCoC, projectViewPoint, computeFrameJitterPose,
    packUniformsFloat32: (width, height, outF32 = null) => packPhysicalLensUniforms(getSnapshot(), width, height, outF32),
    getSnapshot,
    onChange(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() { if (disposed) return; disposed = true; listeners.clear(); temporalHistoryCount = 0; },
  };
}

/** 面向对象薄构造壳（同时支持 new FTPhysicalLensCamera(...) 与函数式 createFtPhysicalLensCamera(...)）。 */
export class FTPhysicalLensCamera {
  constructor(options = {}) { Object.assign(this, createFtPhysicalLensCamera(options)); }
}
