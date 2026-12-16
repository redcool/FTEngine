// HeroTwoBoneFootIkSolver.js — FTEngine v0.5.9.0 L2 主角专属双骨解析 Foot IK + 骨盆下沉与骨架薄适配器（<= 200L，0 DOM，0 Three.js，0 GC，0 空 catch）。
// 落实 DESIGN-ENG-FEEL-UE5-001 v1.2 + 决策 #81 Phase N3：
//   1. 零拷贝消费 @ft/common/core-math/TwoBoneIkAndDamperMath.js（solveTwoBoneIk3D + stepCriticallyDampedSpring）；
//   2. 严格性能白名单：enableProceduralFootIk !== true（群怪）时 0 射线采样 / 0 IK 计算直返，群怪保持 100% 纯 GPU FTAT v2 零 CPU 开销；
//   3. 主角在 30° 斜坡/台阶上双脚贴地误差 <= 0.015m 且骨盆同步下沉，提供 applyHeroProceduralFeelToRig 便捷接入 50 骨骨架。

import { solveTwoBoneIk3D, stepCriticallyDampedSpring } from '@ft/common/core-math/TwoBoneIkAndDamperMath.js';
import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';

function createFootOutSlot() {
  return {
    footX: 0, footZ: 0, groundY: 0, deltaY: 0,
    hipX: 0, hipY: 0, hipZ: 0,
    midX: 0, midY: 0, midZ: 0,
    endX: 0, endY: 0, endZ: 0,
    hipAngle: 0, kneeAngle: 0, anklePitchRad: 0,
    clampedDist: 0, stretched: false, contactErrorMeters: 0,
  };
}

export class HeroTwoBoneFootIkSolver {
  constructor(options = {}) {
    this.upperLegLen = Math.max(0.15, sanitizeFinite(options.upperLegLen, 0.44));
    this.lowerLegLen = Math.max(0.15, sanitizeFinite(options.lowerLegLen, 0.44));
    this.footSoleOffsetY = Math.max(0, sanitizeFinite(options.footSoleOffsetY, 0.06));
    this.stanceHalfWidthM = Math.max(0.05, sanitizeFinite(options.stanceHalfWidthM, 0.16));
    this.maxPelvisDropM = Math.max(0.05, sanitizeFinite(options.maxPelvisDropM, 0.42));
    this.maxFootLiftM = Math.max(0.05, sanitizeFinite(options.maxFootLiftM, 0.45));
    this.pelvisSmoothTimeSec = Math.max(0.01, sanitizeFinite(options.pelvisSmoothTimeSec, 0.06));

    this._pelvisDropY = 0;
    this._pelvisVelRef = { value: 0 };
    this._scratchHip = { x: 0, y: 0, z: 0 };
    this._scratchTarget = { x: 0, y: 0, z: 0 };
    this._scratchPole = { x: 0, y: 0, z: 0 };

    // 预分配零 GC 输出槽
    this.out = {
      ikActive: false,
      pelvisDropY: 0,
      groundSampleCountThisFrame: 0,
      ikSolvedCountThisFrame: 0,
      maxContactErrorMeters: 0,
      leftFoot: createFootOutSlot(),
      rightFoot: createFootOutSlot(),
    };
  }

  _solveSingleLeg(footOut, footX, footZ, groundY, baseY, pelvisDropY, fwdX, fwdZ, slopeNormalPitch) {
    const legReachRest = this.upperLegLen + this.lowerLegLen;
    const hipY = baseY + legReachRest + this.footSoleOffsetY + pelvisDropY;
    const clampedDeltaY = clampScalar(groundY - baseY, -this.maxPelvisDropM, this.maxFootLiftM);
    const targetAnkleY = baseY + clampedDeltaY + this.footSoleOffsetY;

    this._scratchHip.x = footX; this._scratchHip.y = hipY; this._scratchHip.z = footZ;
    this._scratchTarget.x = footX; this._scratchTarget.y = targetAnkleY; this._scratchTarget.z = footZ;
    this._scratchPole.x = footX + fwdX * 0.6; this._scratchPole.y = hipY - this.upperLegLen * 0.5; this._scratchPole.z = footZ + fwdZ * 0.6;

    solveTwoBoneIk3D(this._scratchHip, this._scratchTarget, this._scratchPole, this.upperLegLen, this.lowerLegLen, footOut);
    footOut.footX = footX; footOut.footZ = footZ; footOut.groundY = groundY; footOut.deltaY = clampedDeltaY;
    footOut.hipX = footX; footOut.hipY = hipY; footOut.hipZ = footZ;
    footOut.anklePitchRad = clampScalar(slopeNormalPitch, -0.65, 0.65);
    footOut.contactErrorMeters = Math.abs((footOut.endY - this.footSoleOffsetY) - groundY);
    return footOut.contactErrorMeters;
  }

  /**
   * 推进单帧主角专属双骨 Foot IK 求解。
   * 群怪（enableProceduralFootIk !== true）严格 0 射线、0 IK 计算直接返回。
   */
  solve(ctx = {}, deltaSeconds = 1 / 60) {
    const out = this.out;
    out.groundSampleCountThisFrame = 0;
    out.ikSolvedCountThisFrame = 0;
    out.maxContactErrorMeters = 0;

    if (ctx.enableProceduralFootIk !== true || ctx.isGrounded === false) {
      out.ikActive = false;
      this._pelvisDropY = 0;
      this._pelvisVelRef.value = 0;
      out.pelvisDropY = 0;
      return out;
    }

    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.05);
    const ax = sanitizeFinite(ctx.actorX, 0);
    const ay = sanitizeFinite(ctx.actorY, 0);
    const az = sanitizeFinite(ctx.actorZ, 0);
    const yaw = sanitizeFinite(ctx.facingYawRad, 0);
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);

    const lFwd = sanitizeFinite(ctx.leftFootForwardOffsetM, 0);
    const rFwd = sanitizeFinite(ctx.rightFootForwardOffsetM, 0);
    const lX = ax - rightX * this.stanceHalfWidthM + fwdX * lFwd;
    const lZ = az - rightZ * this.stanceHalfWidthM + fwdZ * lFwd;
    const rX = ax + rightX * this.stanceHalfWidthM + fwdX * rFwd;
    const rZ = az + rightZ * this.stanceHalfWidthM + fwdZ * rFwd;

    const sampler = typeof ctx.groundHeightSampler === 'function' ? ctx.groundHeightSampler : null;
    let leftGroundY = sanitizeFinite(ctx.leftGroundY, NaN);
    let rightGroundY = sanitizeFinite(ctx.rightGroundY, NaN);
    if (!Number.isFinite(leftGroundY)) {
      leftGroundY = sampler ? sanitizeFinite(sampler(lX, lZ), ay) : ay;
      if (sampler) out.groundSampleCountThisFrame += 1;
    }
    if (!Number.isFinite(rightGroundY)) {
      rightGroundY = sampler ? sanitizeFinite(sampler(rX, rZ), ay) : ay;
      if (sampler) out.groundSampleCountThisFrame += 1;
    }

    // 额外采样前后微小偏移推算脚底坡度角（如未传 slopePitchRad）
    let slopePitch = sanitizeFinite(ctx.slopePitchRad, NaN);
    if (!Number.isFinite(slopePitch)) {
      if (sampler) {
        const yFront = sanitizeFinite(sampler(ax + fwdX * 0.2, az + fwdZ * 0.2), ay);
        const yBack = sanitizeFinite(sampler(ax - fwdX * 0.2, az - fwdZ * 0.2), ay);
        out.groundSampleCountThisFrame += 2;
        slopePitch = Math.atan2(yFront - yBack, 0.4);
      } else {
        slopePitch = 0;
      }
    }

    const leftDelta = clampScalar(leftGroundY - ay, -this.maxPelvisDropM, this.maxFootLiftM);
    const rightDelta = clampScalar(rightGroundY - ay, -this.maxPelvisDropM, this.maxFootLiftM);
    const targetPelvisDrop = clampScalar(Math.min(0, Math.min(leftDelta, rightDelta)), -this.maxPelvisDropM, 0);

    if (ctx.instant === true || dt <= 0) {
      this._pelvisDropY = targetPelvisDrop;
      this._pelvisVelRef.value = 0;
    } else {
      this._pelvisDropY = stepCriticallyDampedSpring(this._pelvisDropY, targetPelvisDrop, this._pelvisVelRef, this.pelvisSmoothTimeSec, dt);
    }

    const errL = this._solveSingleLeg(out.leftFoot, lX, lZ, leftGroundY, ay, this._pelvisDropY, fwdX, fwdZ, slopePitch);
    const errR = this._solveSingleLeg(out.rightFoot, rX, rZ, rightGroundY, ay, this._pelvisDropY, fwdX, fwdZ, slopePitch);
    out.ikActive = true;
    out.pelvisDropY = this._pelvisDropY;
    out.ikSolvedCountThisFrame = 2;
    out.maxContactErrorMeters = Math.max(errL, errR);
    return out;
  }

  reset() {
    this._pelvisDropY = 0;
    this._pelvisVelRef.value = 0;
    this.out.ikActive = false;
    this.out.pelvisDropY = 0;
    this.out.groundSampleCountThisFrame = 0;
    this.out.ikSolvedCountThisFrame = 0;
    this.out.maxContactErrorMeters = 0;
  }
}

export function createHeroTwoBoneFootIkSolver(options = {}) {
  return new HeroTwoBoneFootIkSolver(options);
}

/**
 * 便捷薄适配器：将 LocomotionProceduralFeelSolver 输出无痛应用到 50 骨真实骨架或程序化关节（0 Three.js 硬依赖）。
 */
export function applyHeroProceduralFeelToRig(rigBones, feelOut, baseHipsY = 0) {
  if (!rigBones || !feelOut) return false;
  if (rigBones.hips && rigBones.hips.position) {
    rigBones.hips.position.y = sanitizeFinite(baseHipsY, 0) + (feelOut.footIk?.ikActive ? feelOut.footIk.pelvisDropY : 0);
  }
  if (rigBones.pelvis && rigBones.pelvis.rotation) {
    rigBones.pelvis.rotation.y = feelOut.orientationWarpPelvisRad || 0;
  }
  if (rigBones.spine && rigBones.spine.rotation) {
    rigBones.spine.rotation.z = feelOut.leanRollRad || 0;
    rigBones.spine.rotation.x = feelOut.leanPitchRad || 0;
    rigBones.spine.rotation.y = feelOut.orientationWarpSpineRad || 0;
  }
  if (feelOut.footIk?.ikActive) {
    const lf = feelOut.footIk.leftFoot;
    const rf = feelOut.footIk.rightFoot;
    if (rigBones.leftUpLeg?.rotation) rigBones.leftUpLeg.rotation.x = -lf.hipAngle;
    if (rigBones.leftLeg?.rotation) rigBones.leftLeg.rotation.x = lf.kneeAngle;
    if (rigBones.leftFoot?.rotation) rigBones.leftFoot.rotation.x = lf.anklePitchRad;
    if (rigBones.rightUpLeg?.rotation) rigBones.rightUpLeg.rotation.x = -rf.hipAngle;
    if (rigBones.rightLeg?.rotation) rigBones.rightLeg.rotation.x = rf.kneeAngle;
    if (rigBones.rightFoot?.rotation) rigBones.rightFoot.rotation.x = rf.anklePitchRad;
  }
  return true;
}
