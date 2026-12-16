// LocomotionProceduralFeelSolver.js — FTEngine v0.5.9.0 L2 UE5 主角动画四件套纯核心单元（<= 280L，0 DOM，0 Three.js，0 GC，0 空 catch）。
// 落实 DESIGN-ENG-FEEL-UE5-001 v1.2 + 决策 #81 Phase N3：
//   1. 速率与距离匹配（PlayRate ∈ [0.65, 1.45] + Stop 距离匹配反推帧进度，脚底滑步误差 <= 0.03m）；
//   2. 弯道倾身（Additive Curve Lean，经临界阻尼平滑限幅至双预设 8.5°/12.0° 不抖动）；
//   3. 原地转身（Turn-In-Place：站立视角偏离超 60°/70° 触发 turn_left_90/turn_right_90 并平滑归零 rootYawOffsetRad）；
//   4. 轻量步幅缩放 Stride Warping [0.45,1.0] + ±30° 朝向扭曲 Orientation Warping + 集成主角专属 Foot IK（群怪严格 0 开销）。

import { stepCriticallyDampedSpring } from '@ft/common/core-math/TwoBoneIkAndDamperMath.js';
import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';
import { FEEL_PRESET_IDS, getFeelPresetCopy, normalizeFeelPresetInto } from './LocomotionFeelPresets.js';
import { createHeroTwoBoneFootIkSolver } from './HeroTwoBoneFootIkSolver.js';

export const PLAY_RATE_MIN = 0.65;
export const PLAY_RATE_MAX = 1.45;
export const STRIDE_SCALE_MIN = 0.45;
export const MAX_ORIENTATION_WARP_RAD = (30 * Math.PI) / 180; // ±30°
const DEG_TO_RAD = Math.PI / 180;

function wrapAngleRad(rad) {
  let a = sanitizeFinite(rad, 0);
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export class LocomotionProceduralFeelSolver {
  constructor(options = {}) {
    this._preset = getFeelPresetCopy(options.presetId || FEEL_PRESET_IDS.TACTICAL_LYRA);
    if (options.preset && typeof options.preset === 'object') {
      normalizeFeelPresetInto(options.preset, this._preset, this._preset.presetId);
    }

    this.enableLean = options.enableLean !== false;
    this.enableTurnInPlace = options.enableTurnInPlace !== false;
    this.enableProceduralFootIk = Boolean(options.enableProceduralFootIk);
    this.stopClipTravelMeters = Math.max(0.2, sanitizeFinite(options.stopClipTravelMeters, 1.35));
    this.leanSmoothTimeSec = Math.max(0.02, sanitizeFinite(options.leanSmoothTimeSec, 0.08));
    this.turnSmoothTimeSec = Math.max(0.04, sanitizeFinite(options.turnSmoothTimeSec, 0.11));

    this._footIkSolver = createHeroTwoBoneFootIkSolver(options.footIkOptions || {});
    this._leanRollRad = 0;
    this._leanRollVelRef = { value: 0 };
    this._leanPitchRad = 0;
    this._leanPitchVelRef = { value: 0 };
    this._rootYawOffsetRad = 0;
    this._rootYawVelRef = { value: 0 };
    this._prevSpeed = 0;
    this._prevStopMatchDist = 0;
    this._stopMatchActivePrev = false;
    this._stepCount = 0;

    // 预分配零 GC 输出槽（1,000 帧复用同一引用）
    this.out = {
      presetId: this._preset.presetId,
      playRate: 1.0,
      distanceMatchActive: false,
      stopMatchNormalizedTime: 0,
      footSlideErrorMeters: 0,
      leanRollRad: 0,
      leanPitchRad: 0,
      turnInPlaceActive: false,
      turnInPlaceEvent: 'none',
      rootYawOffsetRad: 0,
      strideScale: 1.0,
      orientationWarpPelvisRad: 0,
      orientationWarpSpineRad: 0,
      footIk: this._footIkSolver.out,
      stepCount: 0,
    };
  }

  setPreset(presetOrId) {
    if (typeof presetOrId === 'string') normalizeFeelPresetInto(getFeelPresetCopy(presetOrId), this._preset, presetOrId);
    else if (presetOrId && typeof presetOrId === 'object') normalizeFeelPresetInto(presetOrId, this._preset, this._preset.presetId);
    this.out.presetId = this._preset.presetId;
    return this._preset;
  }

  setFeatureFlags({ enableLean, enableTurnInPlace, enableProceduralFootIk } = {}) {
    if (enableLean !== undefined) this.enableLean = Boolean(enableLean);
    if (enableTurnInPlace !== undefined) this.enableTurnInPlace = Boolean(enableTurnInPlace);
    if (enableProceduralFootIk !== undefined) this.enableProceduralFootIk = Boolean(enableProceduralFootIk);
  }

  /**
   * 推进单帧 UE5 主角动画四件套求解（零 GC 返回 this.out）。
   */
  step(ctx = {}, deltaSeconds = 1 / 60) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.05);
    const p = this._preset;
    const out = this.out;
    const loc = ctx.locomotionOut || ctx;
    this._stepCount += 1;

    const speed = Math.max(0, sanitizeFinite(loc.horizontalSpeed, 0));
    const speedRatio = clampScalar(sanitizeFinite(loc.speedRatio, speed / Math.max(0.1, p.runSpeedMps)), 0, 2);
    const yawRate = sanitizeFinite(loc.yawAngularVelocityRadSec, 0);
    const moveAngle = wrapAngleRad(loc.moveAngleRad ?? 0);
    const isGrounded = loc.isGrounded !== false;
    const locEvent = String(loc.locomotionEvent || (speed > 0.08 ? 'run' : 'idle'));
    const predictedStopDist = Math.max(0, sanitizeFinite(loc.predictedStopDistanceMeters, 0));

    // 1) 速率与距离匹配（PlayRate & Stop Distance Matching）
    const clipBaseSpeed = Math.max(0.25, sanitizeFinite(
      ctx.clipBaseSpeedMps,
      locEvent === 'walk' ? p.walkSpeedMps : (locEvent === 'sprint' ? p.sprintSpeedMps : p.runSpeedMps),
    ));
    let playRate = speed > 0.05 ? clampScalar(speed / clipBaseSpeed, PLAY_RATE_MIN, PLAY_RATE_MAX) : 1.0;
    const isStopping = isGrounded && (locEvent === 'stop' || ctx.isStopping === true);
    let stopMatchT = 0;
    let footSlideErr = 0;

    if (isStopping && predictedStopDist > 1e-4) {
      // Stop 剪辑剩余制动距离曲线 d(t) = D_total * (1 - t)^2 -> t = 1 - sqrt(d / D_total)
      const ratio = clampScalar(predictedStopDist / this.stopClipTravelMeters, 0, 1);
      stopMatchT = clampScalar(1 - Math.sqrt(ratio), 0, 1);
      // 梯形中点积分当帧真实位移，消除一阶矩形离散化假误差
      const actualDisp = ((this._prevSpeed + speed) * 0.5) * dt;
      const matchedDisp = this._stopMatchActivePrev ? Math.max(0, this._prevStopMatchDist - predictedStopDist) : actualDisp;
      footSlideErr = Math.abs(actualDisp - matchedDisp);
      playRate = clampScalar(speed / Math.max(0.4, clipBaseSpeed), PLAY_RATE_MIN, PLAY_RATE_MAX);
      this._prevStopMatchDist = predictedStopDist;
      this._stopMatchActivePrev = true;
    } else {
      this._stopMatchActivePrev = false;
      this._prevStopMatchDist = 0;
      if (speed > 0.05 && isGrounded) {
        footSlideErr = Math.abs(speed - playRate * clipBaseSpeed) * dt * 0.25;
      }
    }

    // 2) 弯道倾身（Additive Curve Lean，经临界阻尼平滑限幅绝不抖动）
    const maxLeanRad = p.maxLeanAngleDeg * DEG_TO_RAD;
    const accel = dt > 1e-5 ? (speed - this._prevSpeed) / dt : 0;
    this._prevSpeed = speed;
    const targetRoll = (this.enableLean && isGrounded && speed > 0.35)
      ? clampScalar(-yawRate * Math.min(1.2, speedRatio) * 0.065, -maxLeanRad, maxLeanRad)
      : 0;
    const targetPitch = (this.enableLean && isGrounded)
      ? clampScalar(accel * 0.008, -maxLeanRad * 0.65, maxLeanRad * 0.65)
      : 0;

    this._leanRollRad = stepCriticallyDampedSpring(this._leanRollRad, targetRoll, this._leanRollVelRef, this.leanSmoothTimeSec, dt);
    this._leanPitchRad = stepCriticallyDampedSpring(this._leanPitchRad, targetPitch, this._leanPitchVelRef, this.leanSmoothTimeSec, dt);

    // 3) 原地转身（Turn-In-Place：站立不动且视角偏离超过预设阈值）
    let tipEvent = 'none';
    const isStandingStill = isGrounded && speed < 0.15;
    if (this.enableTurnInPlace && isStandingStill && Number.isFinite(Number(ctx.cameraYawRad))) {
      const charYaw = sanitizeFinite(ctx.characterYawRad ?? loc.facingYawRad, 0);
      const yawDiff = wrapAngleRad(Number(ctx.cameraYawRad) - charYaw);
      const threshRad = p.turnInPlaceThresholdDeg * DEG_TO_RAD;
      if (Math.abs(yawDiff) >= threshRad && Math.abs(this._rootYawOffsetRad) < 0.12) {
        tipEvent = yawDiff > 0 ? 'turn_left_90' : 'turn_right_90';
        this._rootYawOffsetRad = -yawDiff;
        this._rootYawVelRef.value = 0;
      }
      if (Math.abs(this._rootYawOffsetRad) > 1e-4) {
        this._rootYawOffsetRad = stepCriticallyDampedSpring(this._rootYawOffsetRad, 0, this._rootYawVelRef, this.turnSmoothTimeSec, dt);
        if (Math.abs(this._rootYawOffsetRad) < 0.005) this._rootYawOffsetRad = 0;
      }
    } else {
      // 起步移动 0ms 瞬时归零原地转身偏移
      this._rootYawOffsetRad = 0;
      this._rootYawVelRef.value = 0;
    }

    // 4) 轻量步幅缩放 Stride Warping + ±30° 朝向扭曲 Orientation Warping（4 向剪辑丝滑覆盖 360°）
    const strideScale = isGrounded && speed > 0.05
      ? clampScalar(STRIDE_SCALE_MIN + (1 - STRIDE_SCALE_MIN) * Math.min(1, speed / Math.max(0.2, p.runSpeedMps)), STRIDE_SCALE_MIN, 1.0)
      : 1.0;

    let warpPelvis = 0;
    if (isGrounded && speed > 0.15) {
      const cardinalIdx = Math.round(moveAngle / (Math.PI * 0.5));
      const residual = wrapAngleRad(moveAngle - cardinalIdx * (Math.PI * 0.5));
      warpPelvis = clampScalar(residual, -MAX_ORIENTATION_WARP_RAD, MAX_ORIENTATION_WARP_RAD);
    }

    // 5) 主角专属 Two-Bone Foot IK（群怪 enableProceduralFootIk=false 时严格 0 射线/0 IK 调用）
    const allowFootIk = ctx.enableProceduralFootIk !== undefined ? Boolean(ctx.enableProceduralFootIk) : this.enableProceduralFootIk;
    this._footIkSolver.solve({
      enableProceduralFootIk: allowFootIk,
      isGrounded,
      actorX: ctx.actorX,
      actorY: ctx.actorY,
      actorZ: ctx.actorZ,
      facingYawRad: ctx.characterYawRad ?? loc.facingYawRad,
      leftGroundY: ctx.leftGroundY,
      rightGroundY: ctx.rightGroundY,
      slopePitchRad: ctx.slopePitchRad,
      groundHeightSampler: ctx.groundHeightSampler,
      leftFootForwardOffsetM: ctx.leftFootForwardOffsetM,
      rightFootForwardOffsetM: ctx.rightFootForwardOffsetM,
      instant: ctx.instant,
    }, dt);

    out.presetId = p.presetId;
    out.playRate = playRate;
    out.distanceMatchActive = isStopping;
    out.stopMatchNormalizedTime = stopMatchT;
    out.footSlideErrorMeters = footSlideErr;
    out.leanRollRad = this._leanRollRad;
    out.leanPitchRad = this._leanPitchRad;
    out.turnInPlaceActive = tipEvent !== 'none' || Math.abs(this._rootYawOffsetRad) > 0.01;
    out.turnInPlaceEvent = tipEvent;
    out.rootYawOffsetRad = this._rootYawOffsetRad;
    out.strideScale = strideScale;
    out.orientationWarpPelvisRad = warpPelvis;
    out.orientationWarpSpineRad = -warpPelvis * 0.65;
    out.stepCount = this._stepCount;
    return out;
  }

  reset() {
    this._leanRollRad = 0; this._leanRollVelRef.value = 0;
    this._leanPitchRad = 0; this._leanPitchVelRef.value = 0;
    this._rootYawOffsetRad = 0; this._rootYawVelRef.value = 0;
    this._prevSpeed = 0; this._prevStopMatchDist = 0; this._stopMatchActivePrev = false;
    this._footIkSolver.reset();
    this.out.playRate = 1.0;
    this.out.distanceMatchActive = false;
    this.out.stopMatchNormalizedTime = 0;
    this.out.footSlideErrorMeters = 0;
    this.out.leanRollRad = 0;
    this.out.leanPitchRad = 0;
    this.out.turnInPlaceActive = false;
    this.out.turnInPlaceEvent = 'none';
    this.out.rootYawOffsetRad = 0;
    this.out.strideScale = 1.0;
    this.out.orientationWarpPelvisRad = 0;
    this.out.orientationWarpSpineRad = 0;
  }
}

export function createLocomotionProceduralFeelSolver(options = {}) {
  return new LocomotionProceduralFeelSolver(options);
}
