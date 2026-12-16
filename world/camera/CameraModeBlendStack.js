// CameraModeBlendStack.js — FTEngine v0.5.8.0 L3 Lyra 式相机模式权重混合栈与俯仰曲线纯核心单元（<= 250L，0 DOM，0 Three.js，0 GC，0 空 catch）。
// 落实 DESIGN-ENG-FEEL-UE5-001 v1.1 + PM-FEEL #2/#5：
//   1. 统一抽象 5 态（exploration / sprint / aim_over_shoulder / lock_on / interior_tight）并用 Cubic EaseInOut 平滑过渡；
//   2. 俯仰角驱动曲线（Pitch -> ArmLength & PivotY）：仰视 Boss 压枢轴微延臂防地板遮挡，俯视抬枢轴增视野；
//   3. 输出非对称避障回弹参数（penetrationInSec <= 0.03s / penetrationOutSec 0.28~0.36s）供 CameraSphereColliderComponent 消费。

import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';
import { FEEL_PRESET_IDS, getFeelPresetCopy, normalizeFeelPresetInto } from '../../animation/locomotion-feel/LocomotionFeelPresets.js';

export const UE5_CAMERA_MODES = Object.freeze({
  EXPLORATION: 'exploration',
  SPRINT: 'sprint',
  AIM_OVER_SHOULDER: 'aim_over_shoulder',
  LOCK_ON: 'lock_on',
  INTERIOR_TIGHT: 'interior_tight',
});

export const DEFAULT_MODE_BLEND_SEC = 0.22;

function smoothstep01(t) {
  const x = clampScalar(t, 0, 1);
  return x * x * (3 - 2 * x);
}

export class CameraModeBlendStack {
  constructor(options = {}) {
    this._preset = getFeelPresetCopy(options.presetId || FEEL_PRESET_IDS.TACTICAL_LYRA);
    if (options.preset && typeof options.preset === 'object') {
      normalizeFeelPresetInto(options.preset, this._preset, this._preset.presetId);
    }
    this._blendDurationSec = Math.max(0.05, sanitizeFinite(options.blendDurationSec, DEFAULT_MODE_BLEND_SEC));
    this._currentMode = UE5_CAMERA_MODES.EXPLORATION;
    this._previousMode = UE5_CAMERA_MODES.EXPLORATION;
    this._blendElapsedSec = this._blendDurationSec;

    // 预分配临时模式目标槽与零 GC 输出槽
    this._fromSpec = { armDelta: 0, fovDelta: 0, shoulderX: 0, pivotY: 0 };
    this._toSpec = { armDelta: 0, fovDelta: 0, shoulderX: 0, pivotY: 0 };
    this.out = {
      presetId: this._preset.presetId,
      activeMode: this._currentMode,
      previousMode: this._previousMode,
      blendWeight: 1.0,
      armLengthDeltaMeters: 0,
      fovDeltaDegrees: 0,
      shoulderOffsetX: 0,
      pivotOffsetY: 0,
      pitchArmDeltaMeters: 0,
      pitchPivotOffsetY: 0,
      penetrationInSec: this._preset.penetrationInSec,
      penetrationOutSec: this._preset.penetrationOutSec,
    };
  }

  applyPreset(presetOrId) {
    if (typeof presetOrId === 'string') {
      normalizeFeelPresetInto(getFeelPresetCopy(presetOrId), this._preset, presetOrId);
    } else if (presetOrId && typeof presetOrId === 'object') {
      normalizeFeelPresetInto(presetOrId, this._preset, this._preset.presetId);
    }
    this.out.presetId = this._preset.presetId;
    this.out.penetrationInSec = this._preset.penetrationInSec;
    this.out.penetrationOutSec = this._preset.penetrationOutSec;
    return this._preset;
  }

  _resolveModeSpecInto(modeId, target) {
    const p = this._preset;
    target.armDelta = 0;
    target.fovDelta = 0;
    target.shoulderX = 0;
    target.pivotY = 0;

    if (modeId === UE5_CAMERA_MODES.SPRINT) {
      target.armDelta = p.sprintArmDeltaM;
      target.fovDelta = p.sprintFovDelta;
    } else if (modeId === UE5_CAMERA_MODES.AIM_OVER_SHOULDER) {
      target.armDelta = p.aimArmDeltaM;
      target.fovDelta = p.aimFovDelta;
      target.shoulderX = p.aimShoulderOffsetX;
      target.pivotY = 0.08;
    } else if (modeId === UE5_CAMERA_MODES.LOCK_ON) {
      target.armDelta = 0.35;
      target.fovDelta = 2.0;
      target.shoulderX = 0.22;
      target.pivotY = 0.06;
    } else if (modeId === UE5_CAMERA_MODES.INTERIOR_TIGHT) {
      target.armDelta = p.interiorArmDeltaM;
      target.fovDelta = 3.0;
      target.pivotY = -0.04;
    }
    return target;
  }

  setMode(nextMode, options = {}) {
    const valid = Object.values(UE5_CAMERA_MODES).includes(nextMode) ? nextMode : UE5_CAMERA_MODES.EXPLORATION;
    if (valid === this._currentMode && !options.instant) return this._currentMode;

    // 从当前已混合出的实时值起步，确保中途连切模式 100% 连续无跳变
    this._fromSpec.armDelta = this.out.armLengthDeltaMeters - this.out.pitchArmDeltaMeters;
    this._fromSpec.fovDelta = this.out.fovDeltaDegrees;
    this._fromSpec.shoulderX = this.out.shoulderOffsetX;
    this._fromSpec.pivotY = this.out.pivotOffsetY - this.out.pitchPivotOffsetY;

    this._previousMode = this._currentMode;
    this._currentMode = valid;
    this._blendDurationSec = Math.max(0.05, sanitizeFinite(options.blendDurationSec, DEFAULT_MODE_BLEND_SEC));
    this._blendElapsedSec = options.instant ? this._blendDurationSec : 0;
    return this._currentMode;
  }

  getActiveMode() {
    return this._currentMode;
  }

  /**
   * 推进单帧模式混合与俯仰曲线求值（严格零 GC 返回 this.out）。
   * pitchRad：枢轴指向相机的俯仰角（仰视高大 Boss 时相机压低 pitchRad < 0；俯视战场时相机抬高 pitchRad > 0）。
   */
  step({
    deltaSeconds = 1 / 60,
    desiredMode = null,
    pitchRad = 0,
    isInterior = false,
    isLockedOn = false,
    instant = false,
  } = {}) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.05);

    // 若调用方未显式强制模式，则按环境/锁定优先级自动推导（interior_tight / lock_on / exploration）
    let resolvedMode = this._currentMode;
    if (desiredMode && Object.values(UE5_CAMERA_MODES).includes(desiredMode)) {
      resolvedMode = desiredMode;
    } else if (isInterior && this._currentMode === UE5_CAMERA_MODES.EXPLORATION) {
      resolvedMode = UE5_CAMERA_MODES.INTERIOR_TIGHT;
    } else if (isLockedOn && this._currentMode === UE5_CAMERA_MODES.EXPLORATION) {
      resolvedMode = UE5_CAMERA_MODES.LOCK_ON;
    }

    if (resolvedMode !== this._currentMode) {
      this.setMode(resolvedMode, { instant });
    }

    if (instant) {
      this._blendElapsedSec = this._blendDurationSec;
    } else if (this._blendElapsedSec < this._blendDurationSec) {
      this._blendElapsedSec = Math.min(this._blendDurationSec, this._blendElapsedSec + dt);
    }

    const rawT = this._blendDurationSec > 1e-4 ? this._blendElapsedSec / this._blendDurationSec : 1;
    const w = smoothstep01(rawT);
    const toSpec = this._resolveModeSpecInto(this._currentMode, this._toSpec);

    const modeArm = this._fromSpec.armDelta + (toSpec.armDelta - this._fromSpec.armDelta) * w;
    const modeFov = this._fromSpec.fovDelta + (toSpec.fovDelta - this._fromSpec.fovDelta) * w;
    const modeShoulderX = this._fromSpec.shoulderX + (toSpec.shoulderX - this._fromSpec.shoulderX) * w;
    const modePivotY = this._fromSpec.pivotY + (toSpec.pivotY - this._fromSpec.pivotY) * w;

    // 俯仰角驱动曲线（Pitch -> ArmLength & PivotY）
    const p = this._preset;
    const pitch = sanitizeFinite(pitchRad, 0);
    let pitchArmDelta = 0;
    let pitchPivotY = 0;
    if (pitch < -0.05) {
      // 仰视高大 Boss：平滑压低枢轴并微延臂长防止地面遮挡
      const upT = smoothstep01((-pitch - 0.05) / 0.70);
      pitchArmDelta = upT * p.pitchArmScaleUp;
      pitchPivotY = -upT * p.pitchPivotDropUp;
    } else if (pitch > 0.20) {
      // 俯视地面战场：平滑微抬枢轴提升视野可读性
      const downT = smoothstep01((pitch - 0.20) / 0.70);
      pitchPivotY = downT * p.pitchPivotLiftDown;
    }

    const out = this.out;
    out.presetId = p.presetId;
    out.activeMode = this._currentMode;
    out.previousMode = this._previousMode;
    out.blendWeight = w;
    out.armLengthDeltaMeters = modeArm + pitchArmDelta;
    out.fovDeltaDegrees = modeFov;
    out.shoulderOffsetX = modeShoulderX;
    out.pivotOffsetY = modePivotY + pitchPivotY;
    out.pitchArmDeltaMeters = pitchArmDelta;
    out.pitchPivotOffsetY = pitchPivotY;
    out.penetrationInSec = p.penetrationInSec;
    out.penetrationOutSec = p.penetrationOutSec;
    return out;
  }
}

export function createCameraModeBlendStack(options = {}) {
  return new CameraModeBlendStack(options);
}

/**
 * 将 CameraModeBlendStack 的越肩偏移与枢轴 Y 偏置零 GC 应用到 pivot / lookAt。
 */
export function applyCameraModeOffsetsInto(modeOut, armDir, pivotOut, lookAtOut) {
  if (!modeOut) return;
  const rx = armDir.z;
  const rz = -armDir.x;
  const rLen = Math.hypot(rx, rz);
  if (rLen > 1e-4 && modeOut.shoulderOffsetX !== 0) {
    const sx = (rx / rLen) * modeOut.shoulderOffsetX;
    const sz = (rz / rLen) * modeOut.shoulderOffsetX;
    pivotOut.x += sx; pivotOut.z += sz;
    lookAtOut.x += sx; lookAtOut.z += sz;
  }
  pivotOut.y += modeOut.pivotOffsetY;
  lookAtOut.y += modeOut.pivotOffsetY;
}
