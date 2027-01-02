// FtPhysicalLensCameraComponent.js — 游戏级物理透镜相机组件（<=230L，保留小孔 CameraComponent 不动，零 DOM/Three/空 catch）。
// 支持小孔↔物理透镜无缝热切、临界阻尼 Rack Focus 自动追焦、光圈抖动时间累积联动与 4 大光学模态/局部透镜预设。

import { Component } from '@ft/common/scene-graph/index.js';
import { sanitizeFinite, clampScalar, clamp01 } from '../../core/NumericGuards.js';
import { createFtLensTemporalAccumController } from './FtLensTemporalAccumController.js';
import {
  FT_PHYSICAL_LENS_STATE_SCHEMA,
  FT_CAMERA_TYPES,
  FT_LENS_PROJECTION_MODELS,
  FT_LOCAL_LENS_MODES,
  FT_PHYSICAL_LENS_SENSOR_PRESETS,
  FT_PHYSICAL_LENS_PRESETS,
  buildDefaultLocalLensParams,
  evaluateThinLensCoC,
} from './FtPhysicalLensPresets.js';
import {
  readPoint3Into,
  applyPhysicalLensParamsPatch,
  syncPhysicalLensExternalBindings,
  buildPhysicalLensStateSnapshot,
} from './FtPhysicalLensBindingHelper.js';

export {
  FT_PHYSICAL_LENS_STATE_SCHEMA,
  FT_CAMERA_TYPES,
  FT_LENS_PROJECTION_MODELS,
  FT_LOCAL_LENS_MODES,
  FT_PHYSICAL_LENS_SENSOR_PRESETS,
  FT_PHYSICAL_LENS_PRESETS,
};

/** 游戏级物理透镜相机组件（小孔↔物理透镜热切、平滑 Rack Focus 追焦、光圈累积与局部光学透镜预设）。 */
export class FtPhysicalLensCameraComponent extends Component {
  constructor(options = {}) {
    super({ componentType: 'FtPhysicalLensCameraComponent', enabled: options.enabled !== false });
    this._cameraType = options.cameraType === FT_CAMERA_TYPES.PINHOLE ? FT_CAMERA_TYPES.PINHOLE : FT_CAMERA_TYPES.PHYSICAL_LENS;
    this._presetId = '50mm_anamorphic_cinema';
    this._params = {
      projectionModel: FT_LENS_PROJECTION_MODELS.PINHOLE, sensorPreset: 'super35',
      focalLengthMm: 50, fStop: 1.8, focusDistanceM: 8.0, apertureBlades: 7,
      anamorphicRatio: 2.0, catsEyeVignette: 0.48, chromaticAberration: 0.22,
      distortionK1: -0.06, paniniD: 0, fisheyeStrength: 0, accumTargetFrames: 8,
    };
    this._localLensMode = FT_LOCAL_LENS_MODES.NONE;
    this._localLens = buildDefaultLocalLensParams(FT_LOCAL_LENS_MODES.NONE);

    this._rackFocusTarget = null;
    this._rackFocusStaticPos = null;
    this._targetFocusDistanceM = this._params.focusDistanceM;
    this._focusVelocityMps = 0;
    this._rackSmoothTimeSec = clampScalar(sanitizeFinite(options.rackFocusSmoothTimeSeconds, 0.28), 0.02, 5.0);
    this._minFocusM = Math.max(0.1, sanitizeFinite(options.minFocusMeters, 0.25));
    this._maxFocusM = Math.max(this._minFocusM + 1, sanitizeFinite(options.maxFocusMeters, 500));

    this._pinholeCamera = options.pinholeCamera || null;
    this._lensCore = options.lensCore || null;
    this._accumController = createFtLensTemporalAccumController(options.temporalAccum || {});
    this._originShift = [0, 0, 0];
    this._scratchCamPos = [0, 0, 0];
    this._scratchTargetPos = [0, 0, 0];
    this._disposed = false;

    if (options.presetId && FT_PHYSICAL_LENS_PRESETS[options.presetId]) this.setPreset(options.presetId);
    if (options.lensParams) this.updateLensParams(options.lensParams);
    if (options.localLensMode) this.setLocalLensMode(options.localLensMode, options.localLensOverrides);
  }

  get cameraType() { return this._cameraType; }
  get presetId() { return this._presetId; }
  get temporalAccumController() { return this._accumController; }
  attachPinholeCamera(cameraComponent) { this._pinholeCamera = cameraComponent || null; return this; }
  bindLensCore(lensCore) { this._lensCore = lensCore || null; this._syncExternalBindings(); return this; }

  /** 无缝热切小孔相机与物理透镜相机（100% 保留原有 CameraComponent）。 */
  setCameraType(nextType) {
    this._cameraType = nextType === FT_CAMERA_TYPES.PINHOLE ? FT_CAMERA_TYPES.PINHOLE : FT_CAMERA_TYPES.PHYSICAL_LENS;
    if (this._cameraType === FT_CAMERA_TYPES.PINHOLE) this._accumController.reset('switch_to_pinhole');
    this._syncExternalBindings();
    return this._cameraType;
  }

  setPreset(presetId) {
    const spec = FT_PHYSICAL_LENS_PRESETS[presetId];
    if (!spec) throw new Error(`Unknown physical lens preset: ${String(presetId)}`);
    this._presetId = presetId;
    this.updateLensParams(spec);
    this.setLocalLensMode(spec.localLensMode || FT_LOCAL_LENS_MODES.NONE);
    if (spec.accumTargetFrames) this._accumController.setTargetFrames(spec.accumTargetFrames);
    this._syncExternalBindings();
    return this.getStateSnapshot();
  }

  updateLensParams(patch = {}) {
    const focusUpdated = applyPhysicalLensParamsPatch(this._params, patch, {
      minFocusM: this._minFocusM, maxFocusM: this._maxFocusM, accumController: this._accumController,
    });
    if (focusUpdated && !this._rackFocusTarget && !this._rackFocusStaticPos) {
      this._targetFocusDistanceM = this._params.focusDistanceM;
    }
    this._syncExternalBindings();
    return this;
  }

  /** 绑定 Rack Focus 电影追焦目标（支持静态坐标或动态 Actor 回调）。 */
  setFocusTarget(targetPosOrProvider, { smoothTimeSeconds = this._rackSmoothTimeSec } = {}) {
    this._rackSmoothTimeSec = clampScalar(sanitizeFinite(smoothTimeSeconds, this._rackSmoothTimeSec), 0.02, 5.0);
    if (typeof targetPosOrProvider === 'function') {
      this._rackFocusTarget = targetPosOrProvider; this._rackFocusStaticPos = null;
    } else if (targetPosOrProvider && readPoint3Into(targetPosOrProvider, this._scratchTargetPos)) {
      this._rackFocusTarget = null; this._rackFocusStaticPos = [...this._scratchTargetPos];
    } else {
      this._rackFocusTarget = null; this._rackFocusStaticPos = null;
    }
    return this;
  }

  setManualFocusDistance(distanceMeters, { immediate = false, smoothTimeSeconds = this._rackSmoothTimeSec } = {}) {
    this._rackFocusTarget = null; this._rackFocusStaticPos = null;
    this._rackSmoothTimeSec = clampScalar(sanitizeFinite(smoothTimeSeconds, this._rackSmoothTimeSec), 0.02, 5.0);
    this._targetFocusDistanceM = clampScalar(sanitizeFinite(distanceMeters, this._params.focusDistanceM), this._minFocusM, this._maxFocusM);
    if (immediate) { this._params.focusDistanceM = this._targetFocusDistanceM; this._focusVelocityMps = 0; }
    this._syncExternalBindings();
    return this;
  }

  setLocalLensMode(mode = FT_LOCAL_LENS_MODES.NONE, overrides = null) {
    const valid = Object.values(FT_LOCAL_LENS_MODES).includes(mode) ? mode : FT_LOCAL_LENS_MODES.NONE;
    this._localLensMode = valid;
    this._localLens = { ...buildDefaultLocalLensParams(valid), ...(overrides && typeof overrides === 'object' ? overrides : {}) };
    if (valid === FT_LOCAL_LENS_MODES.SNIPER_SCOPE) {
      this.updateSniperScopeEyebox(this._localLens.eyeboxOffsetX, this._localLens.eyeboxOffsetY, this._localLens.magnification);
    } else {
      this._syncExternalBindings();
    }
    return this._localLens;
  }

  /** 更新狙击镜 Eyebox 视差黑圈与双渲染 PiP 放大倍率。 */
  updateSniperScopeEyebox(offsetX = 0, offsetY = 0, magnification = this._localLens.magnification || 8.0) {
    if (this._localLensMode !== FT_LOCAL_LENS_MODES.SNIPER_SCOPE) this.setLocalLensMode(FT_LOCAL_LENS_MODES.SNIPER_SCOPE);
    const ox = clampScalar(sanitizeFinite(offsetX, 0), -1, 1), oy = clampScalar(sanitizeFinite(offsetY, 0), -1, 1);
    const mag = clampScalar(sanitizeFinite(magnification, 8.0), 1.5, 24.0);
    const blackout = clamp01(Math.hypot(ox, oy) * (0.65 + 0.35 * this._localLens.eyeboxVignetteHardness));
    this._localLens.eyeboxOffsetX = ox; this._localLens.eyeboxOffsetY = oy; this._localLens.magnification = mag;
    this._localLens.eyeboxBlackoutFactor = blackout;
    this._localLens.innerClearRadiusNdc = Math.max(0.04, this._localLens.lensRadiusNdc * (1 - 0.72 * blackout));
    this._syncExternalBindings();
    return this._localLens;
  }

  evaluateCircleOfConfusion(subjectDistanceMeters) {
    return evaluateThinLensCoC(this._params, this._cameraType, subjectDistanceMeters);
  }

  update(deltaSeconds = 1 / 60, frameContext = {}) {
    if (this._disposed) return this.getStateSnapshot();
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 1 / 240, 0.25);
    const camSrc = frameContext.cameraPosition || this._pinholeCamera?.poseSnapshot?.position || null;
    if (camSrc && readPoint3Into(camSrc, this._scratchCamPos)) {
      const rawTarget = this._rackFocusTarget ? this._rackFocusTarget() : this._rackFocusStaticPos;
      if (rawTarget && readPoint3Into(rawTarget, this._scratchTargetPos)) {
        const dist = Math.hypot(
          this._scratchTargetPos[0] - this._scratchCamPos[0],
          this._scratchTargetPos[1] - this._scratchCamPos[1],
          this._scratchTargetPos[2] - this._scratchCamPos[2]
        );
        this._targetFocusDistanceM = clampScalar(dist, this._minFocusM, this._maxFocusM);
      }
    }
    const omega = 2 / this._rackSmoothTimeSec, x = omega * dt;
    const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = this._params.focusDistanceM - this._targetFocusDistanceM;
    const temp = (this._focusVelocityMps + omega * change) * dt;
    this._focusVelocityMps = (this._focusVelocityMps - omega * temp) * exp;
    this._params.focusDistanceM = clampScalar(this._targetFocusDistanceM + (change + temp) * exp, this._minFocusM, this._maxFocusM);

    this._accumController.step({ ...frameContext, deltaSeconds: dt, cameraType: this._cameraType });
    this._syncExternalBindings();
    return this.getStateSnapshot();
  }

  _syncExternalBindings() {
    syncPhysicalLensExternalBindings({
      pinholeCamera: this._pinholeCamera, lensCore: this._lensCore, params: this._params,
      localLens: this._localLens, cameraType: this._cameraType, localLensMode: this._localLensMode,
    });
  }

  applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0), sy = sanitizeFinite(dy, 0), sz = sanitizeFinite(dz, 0);
    this._originShift[0] += sx; this._originShift[1] += sy; this._originShift[2] += sz;
    if (this._rackFocusStaticPos) { this._rackFocusStaticPos[0] += sx; this._rackFocusStaticPos[1] += sy; this._rackFocusStaticPos[2] += sz; }
    this._accumController.applyOriginShift(sx, sy, sz);
  }

  getStateSnapshot() {
    return buildPhysicalLensStateSnapshot({
      cameraType: this._cameraType, presetId: this._presetId, params: this._params,
      localLensMode: this._localLensMode, localLens: this._localLens,
      accumState: this._accumController.getState(), targetFocusDistanceM: this._targetFocusDistanceM,
      focusVelocityMps: this._focusVelocityMps,
      hasRackTarget: Boolean(this._rackFocusTarget || this._rackFocusStaticPos),
      originShift: this._originShift, disposed: this._disposed,
    });
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._rackFocusTarget = null; this._rackFocusStaticPos = null;
    this._pinholeCamera = null; this._lensCore = null;
    this._accumController.dispose();
  }

  onDestroy() { this.dispose(); }
}

export function createFtPhysicalLensCameraComponent(options = {}) {
  return new FtPhysicalLensCameraComponent(options);
}
